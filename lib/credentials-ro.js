/**
 * 双层只读凭据映射插件（`dsh-workspaces/credentials-ro`）。
 *
 * 依据 P0-02 实测结论设计：
 * 1. 绝不使用 Windows Symlink（官方 writeFileAtomic 的 rename 会把 symlink 覆写为普通文件）。
 * 2. 底层只读层（主 home `.credentials.yaml`）：
 *    - 仅无锁读取 + 目录级 fs.watch 热同步，绝不向主 home 写入或加锁；
 *    - `resolve(ref)` 优先主 home refs，回退 process.env；
 *    - `describe(ref)` 与全局 `describeRecord(key)` 固定返回 `writable: false`（官方前端原生支持只读展示）；
 *    - `set` / `unset` / 非白名单 `modifyRecord` / `deleteRecord` 一律硬拒绝，保护主 home 凭据与账号登录态。
 * 3. 空间局部可写层（`$spaceHome/.credentials.local.yaml`）：
 *    - 仅对空间自身 Web Host 启动与浏览器登录必需的系统前缀（`client-connection/`、`host-authentication-token/`、
 *      `client-remote-connection/`）放行读写，原子写落盘至空间私有文件。
 */

import fs from 'node:fs'
import path from 'node:path'
import { ensureDir, readTextSafe, writeFileAtomic } from './fs-utils.js'
import { getAnchorRequire, resolveDshInstall } from './paths.js'

export const name = 'dsh-workspaces-credentials-ro'

/** 允许在空间私有 `.credentials.local.yaml` 中读写的系统鉴权记录前缀白名单 */
const LOCAL_WRITABLE_RECORD_PREFIXES = [
  'client-connection/',
  'host-authentication-token/',
  'client-remote-connection/',
]

/**
 * 判断某个 record key 是否属于空间局部可写白名单。
 * @param {string} key `<scope>/<id>`
 * @returns {boolean}
 */
export function isLocalWritableRecordKey(key) {
  if (typeof key !== 'string') return false
  return LOCAL_WRITABLE_RECORD_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/**
 * 与官方 `dsh-credentials-local` 保持一致的凭据脱敏预览函数。
 * @param {string} value 原始凭据值
 * @returns {string}
 */
function maskCredential(value) {
  const chars = Array.from(String(value))
  const providerEnd = chars.findIndex((c) => c === '-' || c === '_') + 1
  const hidden = chars.length - providerEnd - 5 - 4
  if (hidden < 8) return '•'.repeat(chars.length)
  return `${chars.slice(0, providerEnd + 5).join('')}${'•'.repeat(hidden)}${chars.slice(-4).join('')}`
}

/**
 * 加载内核随包分发的 `yaml` 模块（同步 via createRequire，无需在插件中安装依赖）。
 * @param {string | null} installAnchor 安装锚点
 * @returns {{ parse: Function, stringify: Function }}
 */
function loadYamlLib(installAnchor) {
  const req = getAnchorRequire(installAnchor)
  const mod = req('yaml')
  return {
    parse: mod.parse || mod.default?.parse,
    stringify: mod.stringify || mod.default?.stringify,
  }
}

/**
 * 安全解析 `.credentials.yaml` 文档，抽取 `refs` 与 `records` 映射。
 * @param {string | undefined} rawText 原始 YAML 文本
 * @param {{ parse: Function }} yamlLib YAML 解析器
 * @returns {{ refs: Map<string, string>, records: Map<string, object> }}
 */
function parseCredentialsDocument(rawText, yamlLib) {
  const refs = new Map()
  const records = new Map()
  if (!rawText || rawText.trim().length === 0) {
    return { refs, records }
  }
  const doc = yamlLib.parse(rawText)
  if (!doc || typeof doc !== 'object') {
    return { refs, records }
  }
  if (doc.refs && typeof doc.refs === 'object') {
    for (const [k, v] of Object.entries(doc.refs)) {
      if (typeof v === 'string' && v.length > 0) {
        refs.set(k, v)
      }
    }
  }
  if (doc.records && typeof doc.records === 'object') {
    for (const [k, v] of Object.entries(doc.records)) {
      if (v && typeof v === 'object' && typeof v.kind === 'string') {
        records.set(k, v)
      }
    }
  }
  return { refs, records }
}

/**
 * 序列化空间私有 `.credentials.local.yaml`（仅持久化局部可写 records）。
 * @param {Map<string, object>} records 局部记录映射
 * @param {{ stringify: Function }} yamlLib YAML 序列化器
 * @returns {string}
 */
function serializeLocalCredentials(records, yamlLib) {
  const obj = { version: 1 }
  if (records.size > 0) {
    const recObj = {}
    for (const [k, v] of [...records.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      recObj[k] = v
    }
    obj.records = recObj
  }
  return yamlLib.stringify(obj)
}

/**
 * 双层只读凭据提供者核心实现（兼容 `ctx.credentials` 全部接口）。
 */
export class WorkspaceCredentialsProvider {
  /**
   * @param {object} ctx Cordis Context
   * @param {object} config 插件配置 `{ mainPath, localPath, watch?, debounceMs?, installAnchor? }`
   */
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.mainPath = path.resolve(config.mainPath || '')
    this.localPath = path.resolve(config.localPath || '')
    this.watchEnabled = config.watch !== false
    this.debounceMs = typeof config.debounceMs === 'number' && config.debounceMs >= 0 ? config.debounceMs : 100

    const installInfo = resolveDshInstall({ ctx, installAnchor: config.installAnchor })
    this.yamlLib = loadYamlLib(installInfo.installAnchor)

    /** 主 home 只读快照 */
    this.mainText = undefined
    this.mainRefs = new Map()
    this.mainRecords = new Map()

    /** 空间局部可写快照 */
    this.localRecords = new Map()
    /** 空间局部写入串行链，防同进程并发覆盖 */
    this.localWriteChain = Promise.resolve()

    this.watcher = null
    this.debounceTimer = null
    this.closed = false

    // 同步首载，保证服务一经提供立即可解析 API Key 与已有 Web 鉴权记录
    this.reloadMainSync(false)
    this.reloadLocalSync()
  }

  /**
   * 同步无锁读取主 home `.credentials.yaml` 并按需派发变更事件。
   * @param {boolean} emitEvents 是否派发变更通知
   */
  reloadMainSync(emitEvents = true) {
    const text = readTextSafe(this.mainPath)
    if (text === this.mainText) return
    let parsed
    try {
      parsed = parseCredentialsDocument(text, this.yamlLib)
    } catch (err) {
      // 瞬态读取或主文件损坏时保留上一份完好内存快照，不崩空间进程
      this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] 主凭据解析失败，保留旧快照: %s', err?.message || err)
      return
    }
    const prevRefs = this.mainRefs
    const prevRecords = this.mainRecords
    this.mainText = text
    this.mainRefs = parsed.refs
    this.mainRecords = parsed.records

    if (!emitEvents) return
    const allRefs = new Set([...prevRefs.keys(), ...this.mainRefs.keys()])
    for (const ref of allRefs) {
      if (prevRefs.get(ref) !== this.mainRefs.get(ref)) {
        this.fanOut('credentials/reference-updated', ref)
      }
    }
    const allRecords = new Set([...prevRecords.keys(), ...this.mainRecords.keys()])
    for (const key of allRecords) {
      if (isLocalWritableRecordKey(key)) continue
      const a = prevRecords.get(key)
      const b = this.mainRecords.get(key)
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        this.fanOut('credentials/record-updated', key)
      }
    }
  }

  /**
   * 同步读取空间局部 `.credentials.local.yaml`。
   */
  reloadLocalSync() {
    const text = readTextSafe(this.localPath)
    try {
      const parsed = parseCredentialsDocument(text, this.yamlLib)
      this.localRecords = new Map()
      for (const [k, v] of parsed.records.entries()) {
        if (isLocalWritableRecordKey(k)) {
          this.localRecords.set(k, v)
        }
      }
    } catch (err) {
      this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] 空间局部凭据解析失败: %s', err?.message || err)
    }
  }

  /**
   * 启动主 home 目录监听，实现主界面改 Key 后空间实时热生效（Q31）。
   */
  startWatch() {
    if (!this.watchEnabled || this.closed || !this.mainPath) return
    const mainDir = path.dirname(this.mainPath)
    const targetName = path.basename(this.mainPath).toLowerCase()
    try {
      if (!fs.existsSync(mainDir)) return
      this.watcher = fs.watch(mainDir, { persistent: false }, (_eventType, filename) => {
        if (this.closed) return
        if (filename && String(filename).toLowerCase() !== targetName) return
        if (this.debounceTimer) clearTimeout(this.debounceTimer)
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = null
          if (!this.closed) this.reloadMainSync(true)
        }, this.debounceMs)
      })
      this.watcher.on('error', (err) => {
        if (!this.closed) {
          this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] watcher error: %s', err?.message || err)
        }
      })
    } catch (err) {
      this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] 启动主凭据监听失败: %s', err?.message || err)
    }
  }

  /**
   * 释放监听与定时器。
   */
  dispose() {
    this.closed = true
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.watcher) {
      try {
        this.watcher.close()
      } catch {
        // 忽略关闭异常
      }
      this.watcher = null
    }
  }

  /**
   * 遵循官方 CredentialProvider 的隔离式事件分发契约。
   * @param {'credentials/reference-updated' | 'credentials/record-updated'} event 事件名
   * @param {string} subject 变更键名
   */
  fanOut(event, subject) {
    try {
      const listeners = this.ctx?.events?.dispatch?.('emit', [event, subject])
      if (!Array.isArray(listeners)) return
      for (const listener of listeners) {
        try {
          const ret = listener(subject)
          if (ret != null && typeof ret.then === 'function') {
            Promise.resolve(ret).catch((err) => {
              this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] listener failed (%s): %s', event, err?.message || err)
            })
          }
        } catch (err) {
          this.ctx?.logger?.warn?.('[dsh-workspaces/credentials-ro] listener failed (%s): %s', event, err?.message || err)
        }
      }
    } catch {
      // 忽略无 events 的独立测试上下文
    }
  }

  /** @param {string} ref */
  async resolve(ref) {
    const stored = this.mainRefs.get(ref)
    if (stored !== undefined) {
      return { value: stored, source: 'file' }
    }
    const envVal = process.env[ref]
    if (typeof envVal === 'string' && envVal.length > 0) {
      return { value: envVal, source: 'env' }
    }
    return undefined
  }

  /** @param {string} ref */
  async describe(ref) {
    const stored = this.mainRefs.get(ref)
    if (stored !== undefined) {
      return {
        configured: true,
        source: 'file',
        writable: false,
        masked: maskCredential(stored),
      }
    }
    const envVal = process.env[ref]
    if (typeof envVal === 'string' && envVal.length > 0) {
      return {
        configured: true,
        source: 'env',
        writable: false,
      }
    }
    return {
      configured: false,
      writable: false,
    }
  }

  /** 硬拒绝空间内改写 API Key */
  async set(ref) {
    throw new Error(`工作空间凭据为只读映射，禁止写入 "${ref}"；请在主界面全局设置中修改 API Key。`)
  }

  /** 硬拒绝空间内删除 API Key */
  async unset(ref) {
    throw new Error(`工作空间凭据为只读映射，禁止清除 "${ref}"；请在主界面全局设置中修改 API Key。`)
  }

  /** @param {string} key */
  async readRecord(key) {
    if (isLocalWritableRecordKey(key)) {
      const rec = this.localRecords.get(key)
      return rec === undefined ? undefined : structuredClone(rec)
    }
    const rec = this.mainRecords.get(key)
    return rec === undefined ? undefined : structuredClone(rec)
  }

  /** @param {string} key */
  async describeRecord(key) {
    if (isLocalWritableRecordKey(key)) {
      const rec = this.localRecords.get(key)
      return rec === undefined
        ? { configured: false, writable: true }
        : { configured: true, kind: rec.kind, writable: true }
    }
    const rec = this.mainRecords.get(key)
    return rec === undefined
      ? { configured: false, writable: false }
      : { configured: true, kind: rec.kind, writable: false }
  }

  async listRecords() {
    const out = []
    const seen = new Set()
    for (const [key, rec] of this.localRecords.entries()) {
      seen.add(key)
      out.push({ key, kind: rec.kind })
    }
    for (const [key, rec] of this.mainRecords.entries()) {
      if (isLocalWritableRecordKey(key) || seen.has(key)) continue
      out.push({ key, kind: rec.kind })
    }
    return out
  }

  /**
   * 仅放行空间局部 Web 鉴权前缀的原子修改，其余全局记录硬拒绝。
   * @param {string} key
   * @param {(current: any) => Promise<any>} mutate
   */
  async modifyRecord(key, mutate) {
    if (!isLocalWritableRecordKey(key)) {
      throw new Error(`工作空间凭据为只读映射，禁止修改全局凭据记录 "${key}"；请在主界面操作账号或授权。`)
    }
    let result
    const task = this.localWriteChain.then(async () => {
      if (this.closed) throw new Error('credentials-ro: provider is closed')
      const current = this.localRecords.get(key)
      const next = await mutate(current === undefined ? undefined : structuredClone(current))
      if (next === undefined) {
        result = current === undefined ? undefined : structuredClone(current)
        return
      }
      this.localRecords.set(key, structuredClone(next))
      ensureDir(path.dirname(this.localPath))
      writeFileAtomic(this.localPath, serializeLocalCredentials(this.localRecords, this.yamlLib))
      result = structuredClone(next)
      this.fanOut('credentials/record-updated', key)
    })
    this.localWriteChain = task.catch(() => {})
    await task
    return result
  }

  /**
   * 仅放行空间局部 Web 鉴权前缀的删除，其余全局记录硬拒绝。
   * @param {string} key
   */
  async deleteRecord(key) {
    if (!isLocalWritableRecordKey(key)) {
      throw new Error(`工作空间凭据为只读映射，禁止删除全局凭据记录 "${key}"；请在主界面操作账号或授权。`)
    }
    const task = this.localWriteChain.then(async () => {
      if (this.closed) return
      if (!this.localRecords.has(key)) return
      this.localRecords.delete(key)
      ensureDir(path.dirname(this.localPath))
      writeFileAtomic(this.localPath, serializeLocalCredentials(this.localRecords, this.yamlLib))
      this.fanOut('credentials/record-updated', key)
    })
    this.localWriteChain = task.catch(() => {})
    await task
  }
}

/**
 * Cordis 插件入口：同步注册 `ctx.credentials` 服务。
 * @param {object} ctx Cordis Context
 * @param {object} config 插件配置
 */
export function apply(ctx, config = {}) {
  const provider = new WorkspaceCredentialsProvider(ctx, config)
  ctx.provide('credentials', provider)
  provider.startWatch()
  ctx.logger?.info?.(
    '[dsh-workspaces/credentials-ro] 双层只读凭据代理已启动 (main=%s, local=%s)',
    provider.mainPath,
    provider.localPath,
  )
  return () => {
    provider.dispose()
  }
}

export default { name, apply }
