/** 普通空间的临时共享连接。只接受主端已启用的配置，绝不接受 RPC 传入的命令或地址。 */
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { getAnchorRequire } from '../paths.js'

const reasons = {
  SDK_UNAVAILABLE: '本机未找到兼容的 DSH MCP 客户端',
  HOST_REQUIRED: '当前连接需要主端的授权、模板解析或按需加载器',
  CONFIG_INVALID: '连接配置不符合本机 MCP 客户端要求',
  START_FAILED: '临时连接未建立或工具列表读取失败',
  START_TIMEOUT: '建立临时连接超时',
  CLOSED: '临时连接已断开',
  STARTING: '正在连接临时服务',
  DISABLED: '主端配置已停用',
  MISSING: '未找到可移交的主端连接配置',
  NO_TOOLS: '没有返回已授权的工具',
}
export function serviceFact(server, code) {
  return { server, code, reason: `${server}：${reasons[code] || reasons.START_FAILED}` }
}

// 与 DSH 0.3.0-rc.4 dsh-mcp-client/src/tools.ts 的 publicToolName 对齐。
function publicName(server, name) {
  const full = `mcp__${server}__${name}`
  const normalized = full.replace(/[^A-Za-z0-9_-]/g, '_')
  if (normalized === full && full.length <= 64) return full
  const suffix = createHash('sha256').update(`${server}\0${name}`).digest('hex').slice(0, 12)
  return `${normalized.slice(0, 51)}_${suffix}`
}

function unsupported({ server, config: cfg }) {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(server) || server.includes('__') || server.endsWith('_')) return 'CONFIG_INVALID'
  if (cfg.oauth || (cfg.toolLoading && cfg.toolLoading !== 'eager') || /\$\{/.test(JSON.stringify(cfg))) return 'HOST_REQUIRED'
  if (cfg.transport === 'stdio') {
    if (typeof cfg.command !== 'string' || !cfg.command.trim() || (cfg.cwd && !path.isAbsolute(cfg.cwd))) return 'CONFIG_INVALID'
    if (cfg.args && (!Array.isArray(cfg.args) || cfg.args.some(x => typeof x !== 'string'))) return 'CONFIG_INVALID'
    if (Object.keys(cfg.env || {}).some(k => /^DSH_/i.test(k))) return 'HOST_REQUIRED'
  } else if (cfg.transport === 'streamable-http') {
    let url
    try { url = new URL(cfg.url) } catch { return 'CONFIG_INVALID' }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return 'CONFIG_INVALID'
  } else return 'CONFIG_INVALID'
  return null
}

async function loadSdk(installAnchor) {
  const req = createRequire(getAnchorRequire(installAnchor).resolve('@deepseek-ai/dsh-mcp-client'))
  const load = spec => import(pathToFileURL(req.resolve(spec)).href)
  const [client, stdio, subprocess] = await Promise.all([
    load('@modelcontextprotocol/client'), load('@modelcontextprotocol/client/stdio'), load('@deepseek-ai/dsh-subprocess'),
  ])
  const sdk = { ...client.default, ...client, ...stdio.default, ...stdio, ...subprocess.default, ...subprocess }
  for (const key of ['Client', 'StdioClientTransport', 'StreamableHTTPClientTransport', 'scrubbedParentEnv']) {
    if (typeof sdk[key] !== 'function') throw new Error('SDK_UNAVAILABLE')
  }
  return sdk
}

export function createFallbackPool({ installAnchor, mainHome, load = loadSdk }) {
  const entries = new Map()
  const closing = new Set()
  let sdkPromise, disposed = false

  function close(entry) {
    if (entries.get(entry.server) === entry) entries.delete(entry.server)
    if (entry.abort.signal.aborted) return
    entry.abort.abort()
    if (entry.client) {
      const pending = Promise.resolve().then(() => entry.client.close()).catch(() => {}).finally(() => closing.delete(pending))
      closing.add(pending)
    }
  }

  async function connect(entry, cfg) {
    const timeout = AbortSignal.timeout(Math.max(100, Math.min(Number(cfg.startupTimeoutMs) || 10000, 30000)))
    const signal = AbortSignal.any([entry.abort.signal, timeout])
    try {
      let sdk
      try { sdk = await (sdkPromise ??= load(installAnchor)) } catch { sdkPromise = undefined; entry.code = 'SDK_UNAVAILABLE'; return }
      signal.throwIfAborted()
      const transport = cfg.transport === 'stdio'
        ? new sdk.StdioClientTransport({ command: cfg.command, args: cfg.args || [], cwd: cfg.cwd || mainHome,
          env: { ...sdk.scrubbedParentEnv(), ...cfg.env }, stderr: 'ignore' })
        : new sdk.StreamableHTTPClientTransport(new URL(cfg.url), {
          requestInit: { headers: cfg.headers, redirect: 'error' },
          fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
        })
      const client = entry.client = new sdk.Client({ name: 'dsh-workspace-owner', version: '1' })
      client.onclose = () => { if (entry.code === null) entry.code = 'CLOSED' }
      await client.connect(transport, { signal })
      signal.throwIfAborted()
      const response = await client.listTools(undefined, { signal, cacheMode: 'refresh' })
      signal.throwIfAborted()
      for (const tool of response.tools) {
        if (tool.execution?.taskSupport === 'required' || typeof tool.name !== 'string' || !tool.name) continue
        const name = publicName(entry.server, tool.name)
        if (entry.tools.has(name)) throw new Error('duplicate')
        entry.tools.set(name, { definition: tool, meta: {
          name, rawName: tool.name, server: entry.server, groupId: `mcp:${entry.server}`,
          description: tool.description || '', parameters: tool.inputSchema || { type: 'object', properties: {} },
        } })
      }
      entry.code = null
    } catch {
      entry.code = timeout.aborted ? 'START_TIMEOUT' : 'START_FAILED'
      if (entry.client && !entry.abort.signal.aborted) {
        try { await entry.client.close() } catch {}
        entry.client = null
      }
    }
  }

  // 单个服务单航班；失败短暂冷却，其他连接不等它。每次重新读配置后检查签名。
  function acquire(row, spaceId) {
    if (disposed) throw new Error('disposed')
    const { server, config } = row
    const code = row.mainDisabled ? 'DISABLED' : unsupported(row)
    const signature = createHash('sha256').update(JSON.stringify(config)).digest('hex')
    let entry = entries.get(server)
    const now = Date.now()
    if (entry && (code || entry.signature !== signature || (entry.code && entry.code !== 'STARTING' && now - entry.started > 30000))) {
      close(entry)
      entry = null
    }
    if (code) return { code }
    if (!entry) {
      entry = { server, signature, started: now, code: 'STARTING', abort: new AbortController(), tools: new Map(), leases: new Map(), busy: 0 }
      entries.set(server, entry)
      entry.ready = connect(entry, config)
    }
    entry.leases.set(spaceId, now)
    return entry
  }

  async function call(entry, name, args, signal, timeoutMs) {
    const tool = entry.tools.get(name)?.definition
    if (!tool || entry.code || entry.abort.signal.aborted) throw new Error('unavailable')
    entry.busy++
    try {
      return await entry.client.callTool({ name: tool.name, arguments: args }, {
        signal: AbortSignal.any([signal, entry.abort.signal]), toolDefinition: tool,
        timeout: Math.max(100, Math.min(Number(timeoutMs) || 60000, 600000)),
      })
    } finally {
      entry.busy--
      if (!entry.busy && !entry.leases.size) close(entry)
    }
  }

  function release(spaceId, keep = new Set()) {
    for (const entry of entries.values()) {
      if (!keep.has(entry.server)) entry.leases.delete(spaceId)
      if (!entry.busy && !entry.leases.size) close(entry)
    }
  }
  const sweep = setInterval(() => {
    for (const entry of entries.values()) {
      for (const [id, last] of entry.leases) if (Date.now() - last > 60000) entry.leases.delete(id)
      if (!entry.busy && !entry.leases.size) close(entry)
    }
  }, 15000)
  sweep.unref?.()
  // 主端恢复时新请求走主池；仍在执行的临时调用按原超时完成。所有者退出才强制终止它们。
  function reset({ drain = false } = {}) {
    for (const entry of entries.values()) {
      entry.leases.clear()
      if (!drain || !entry.busy) close(entry)
    }
  }
  async function dispose() {
    disposed = true
    clearInterval(sweep)
    reset()
    await Promise.allSettled([...closing])
  }
  return { acquire, call, release, reset, dispose }
}
