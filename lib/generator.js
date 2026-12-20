/**
 * 工作空间配置生成器（MVP 第一块核心）。
 *
 * 职责：
 * 将一份空间记录（WorkspaceRecord）+ 主界面 profile 状态，幂等生成为可直接启动的
 * `<spaceHome>/profiles/web/{package.json, cordis.patch.yml, pnpm-workspace.yaml, manifest.json}`。
 *
 * 严格落实全部 P0 探针实测铁律：
 * 1. 空间统一基于 `web` profile 模板（@deepseek-ai/dsh-base + @deepseek-ai/dsh-web-app + dsh-workspaces）；
 * 2. 插件白名单真卸载：dsh.profile.bundles = 核心包 ∪ (主 profile 插件 ∩ space.plugins)；
 * 3. 安全模式（safeMode: true）：仅保留核心包 + dsh-workspaces，禁用全部第三方插件；
 * 4. 凭据覆写 `- id: credentials` 为 `dsh-workspaces/credentials-ro`（主 home 只读 + spaceHome 局部 Web 鉴权）；
 * 5. 多根沙箱零补丁：覆写 `- id: sandbox-policy` 写入 `additionalWritableRoots`（全部经 realpathSync.native 规范化），
 *    并禁用 `id: sandbox` 挂载 `dsh-workspaces/sandbox`；
 * 6. 三处原生 MCP 清零：剔除主 profile 中 `@deepseek-ai/dsh-mcp-client`、`mcp-manager` 置 `disabled: true`、
 *    从 bundles 剔除 `dsh-mcp-connector`；
 * 7. 防 `~/.agents` 穿透：创建 `<spaceHome>/.agents` 并覆写 `skill-filesystem` 路径；
 * 8. 幂等标记块保留用户手改 + 每次生成前自动保存快照支持一键回滚（Q63）。
 */

import fs from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { WorkspaceCredentialsProvider, snapshotCredentialsFromMain } from './credentials-ro.js'
import {
  ensureDir,
  safeRemoveDir,
  readJsonSafe,
  readTextSafe,
  shortHash,
  writeFileAtomic,
  writeJsonAtomic,
} from './fs-utils.js'
import { ensureSelfLink } from './hall/self-link.js'
import { syncSpaceLocalToolsCopies } from './local-tools-loader.js'
import {
  PLUGIN_ROOT,
  canonicalizeDirectory,
  getYamlModule,
  resolveDshInstall,
  resolveSpaceAgentsHome,
  resolveSpaceHome,
  resolveSpaceSnapshotsDir,
} from './paths.js'
import { normalizeIsolationMode, normalizeIsolationOptions, normalizeIsolatedPorts, WorkspaceRegistry } from './registry.js'
import { syncSpaceSkillsDirectory, WORKSPACE_MANAGEMENT_TOOLS } from './workspace-skill.js'

/** 通过主 Host HTTP 桥接从属模式共享数据的插件（严禁同时挂 Junction 双进程直写磁盘，Q79/Q81） */
export const BRIDGE_MANAGED_PLUGINS = new Set([
  'dsh-opencode-pool',
])

/** 隔离模式已知需要避让端口冲突的插件声明（自动分配持久化独立端口并改写关联本地代理 baseURL） */
export const KNOWN_PORT_PLUGINS = Object.freeze({
  'dsh-opencode-pool': Object.freeze({
    defaultPort: 18765,
    basePort: 18800,
    cordisId: 'dsh-opencode-pool',
    configPortKey: 'port',
    proxyUrlRegex: /http:\/\/(?:127\.0\.0\.1|localhost):18765\b/gi,
  }),
})

/** 物理复制第三方插件时跳过的开发/构建杂项目录 */
const PLUGIN_COPY_SKIP_NAMES = new Set([
  '.git',
  '_backup',
  'tests',
  'test',
  '__tests__',
  'node_modules',
  '.DS_Store',
  '.github',
  '.vscode',
])

/**
 * 隔离模式下为已知端口型插件（如 `dsh-opencode-pool`）分配持久化不冲突端口（18800+）。
 * @param {{ space: object, bundles?: string[], allSpaces?: object[] }} opts
 * @returns {{ ports: Record<string, number>, changed: boolean }}
 */
export function allocateIsolatedPluginPorts({ space, bundles = null, allSpaces = [] }) {
  const existing = normalizeIsolatedPorts(space?.isolatedPorts)
  if (space?.isolationMode !== 'isolated') {
    return { ports: existing, changed: false }
  }
  const isoOpts = normalizeIsolationOptions(space?.isolationOptions)
  if (!isoOpts.smartConflictAvoidance) {
    return { ports: existing, changed: false }
  }
  const enabledSet = new Set(Array.isArray(bundles) ? bundles : (Array.isArray(space?.plugins) ? space.plugins : []))
  const usedByOthers = new Set()
  for (const s of Array.isArray(allSpaces) ? allSpaces : []) {
    if (!s || s.id === space.id) continue
    for (const p of Object.values(normalizeIsolatedPorts(s.isolatedPorts))) {
      usedByOthers.add(p)
    }
  }
  const next = { ...existing }
  let changed = false
  for (const [pkgName, spec] of Object.entries(KNOWN_PORT_PLUGINS)) {
    if (!enabledSet.has(pkgName)) continue
    const cur = next[pkgName]
    if (Number.isInteger(cur) && cur >= 1024 && cur <= 65535 && cur !== spec.defaultPort && !usedByOthers.has(cur)) {
      usedByOthers.add(cur)
      continue
    }
    let candidate = spec.basePort
    while (usedByOthers.has(candidate) || candidate === spec.defaultPort) {
      candidate++
    }
    next[pkgName] = candidate
    usedByOthers.add(candidate)
    changed = true
  }
  return { ports: next, changed }
}

/**
 * 隔离模式下对已知会撞目录锁的浏览器型 MCP（如 `playwright`）改写独立 `--user-data-dir` 至 `$spaceHome/mcp-profiles/<server>`。
 * @param {string} serverName
 * @param {object} cfg
 * @param {{ spaceHome: string }} opts
 * @returns {{ config: object, rewritten: boolean, profileDir?: string }}
 */
export function rewriteIsolatedMcpConfig(serverName, cfg, { spaceHome }) {
  if (!cfg || typeof cfg !== 'object' || !spaceHome) {
    return { config: cfg, rewritten: false }
  }
  const cloned = JSON.parse(JSON.stringify(cfg))
  const args = Array.isArray(cloned.args) ? cloned.args.map((a) => String(a)) : null
  const cmdStr = String(cloned.command || '')
  const joinedArgs = args ? args.join(' ') : ''
  const looksLikeBrowserMcp = /(?:playwright|puppeteer|chrome-devtools|browser)/i.test(String(serverName || ''))
    || /(?:playwright|puppeteer|chrome-devtools)/i.test(`${cmdStr} ${joinedArgs}`)
    || (args ? args.some((a) => /^--user-data-dir(?:=|$)/i.test(a)) : false)

  if (!looksLikeBrowserMcp || !args) {
    return { config: cloned, rewritten: false }
  }

  const safeName = String(serverName || 'mcp').replace(/[^a-zA-Z0-9._-]/g, '_')
  const mcpProfileDir = path.join(path.resolve(spaceHome), 'mcp-profiles', safeName)
  ensureDir(mcpProfileDir)

  let foundFlag = false
  const nextArgs = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (/^--user-data-dir=/i.test(a)) {
      nextArgs.push(`--user-data-dir=${mcpProfileDir}`)
      foundFlag = true
    } else if (/^--user-data-dir$/i.test(a)) {
      nextArgs.push('--user-data-dir')
      if (i + 1 < args.length) i++
      nextArgs.push(mcpProfileDir)
      foundFlag = true
    } else {
      nextArgs.push(a)
    }
  }
  if (!foundFlag && !args.some((a) => a === '--isolated')) {
    nextArgs.push('--user-data-dir', mcpProfileDir)
  }
  cloned.args = nextArgs
  return { config: cloned, rewritten: true, profileDir: mcpProfileDir }
}

/**
 * 递归复制插件目录内容（跳过 `.git` / `_backup` / `tests` / `node_modules` 与符号链接）。
 */
function copyPluginDirFiltered(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return 0
  ensureDir(destDir)
  let files = 0
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (PLUGIN_COPY_SKIP_NAMES.has(ent.name)) continue
    const src = path.join(srcDir, ent.name)
    const dst = path.join(destDir, ent.name)
    try {
      const st = fs.lstatSync(src)
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        files += copyPluginDirFiltered(src, dst)
      } else if (st.isFile()) {
        fs.copyFileSync(src, dst)
        files++
      }
    } catch {}
  }
  return files
}

function removeLinkOrDirSafe(targetPath) {
  if (!fs.existsSync(targetPath)) {
    try {
      const st = fs.lstatSync(targetPath)
      if (st.isSymbolicLink()) fs.unlinkSync(targetPath)
    } catch {}
    return
  }
  const st = fs.lstatSync(targetPath)
  if (st.isSymbolicLink()) {
    try { fs.unlinkSync(targetPath) } catch { fs.rmdirSync(targetPath) }
  } else {
    safeRemoveDir(targetPath)
  }
}

/**
 * 在隔离模式下将单个第三方插件及其非 `@deepseek-ai/*` 外部依赖物理复制进空间 profile 目录（免疫主界面升级/卸载）。
 * - 插件本体落盘至 `<profileDir>/isolated-plugins/<pkgName>`；
 * - `<profileDir>/node_modules/<pkgName>` 指向该物理副本；
 * - 递归收集非 `@deepseek-ai/*` 外部依赖并物理复制进 `<profileDir>/node_modules/<dep>`。
 * - 若副本已存在且 `forceRefresh` 为 false，则保留原副本不被主界面覆盖！
 */
export function copyPluginPackageIsolated({ pkgName, srcPkgDir, mainNodeModules, profileDir, forceRefresh = false }) {
  if (!validPluginName(pkgName) || !srcPkgDir || !fs.existsSync(srcPkgDir)) {
    return { ok: false, copied: false, preserved: false, depsCopied: [], targetDir: null }
  }
  const realSrc = fs.realpathSync.native(srcPkgDir)
  const isolatedRoot = path.join(profileDir, 'isolated-plugins')
  const targetDir = path.join(isolatedRoot, ...pkgName.split('/'))
  const spaceNodeModules = path.join(profileDir, 'node_modules')
  const moduleEntry = path.join(spaceNodeModules, ...pkgName.split('/'))
  ensureDir(path.dirname(targetDir))
  ensureDir(path.dirname(moduleEntry))

  let copied = false
  let preserved = false
  if (fs.existsSync(targetDir) && !isLink(targetDir) && !forceRefresh) {
    preserved = true
  } else {
    removeLinkOrDirSafe(targetDir)
    copyPluginDirFiltered(realSrc, targetDir)
    copied = true
  }

  // 递归复制非 @deepseek-ai/* 外部依赖进空间 node_modules（100% 离线自包含、免跑 pnpm）
  const depsCopied = []
  const visitedDeps = new Set([pkgName])
  const queue = [{ pkgDir: realSrc, pkgJson: readJsonSafe(path.join(realSrc, 'package.json'), null) }]

  while (queue.length > 0) {
    const cur = queue.shift()
    const depMap = {
      ...(cur.pkgJson?.dependencies && typeof cur.pkgJson.dependencies === 'object' ? cur.pkgJson.dependencies : {}),
      ...(cur.pkgJson?.optionalDependencies && typeof cur.pkgJson.optionalDependencies === 'object' ? cur.pkgJson.optionalDependencies : {}),
    }
    for (const depName of Object.keys(depMap)) {
      if (!validPluginName(depName) || depName.startsWith('@deepseek-ai/') || visitedDeps.has(depName)) continue
      visitedDeps.add(depName)
      const candidates = [
        path.join(cur.pkgDir, 'node_modules', ...depName.split('/')),
        ...(mainNodeModules ? [path.join(mainNodeModules, ...depName.split('/'))] : []),
      ]
      let depSrc = null
      for (const c of candidates) {
        if (fs.existsSync(c)) {
          try { depSrc = fs.realpathSync.native(c); break } catch {}
        }
      }
      if (!depSrc) continue
      const depDest = path.join(spaceNodeModules, ...depName.split('/'))
      ensureDir(path.dirname(depDest))
      if (!fs.existsSync(depDest) || isLink(depDest) || forceRefresh) {
        removeLinkOrDirSafe(depDest)
        copyPluginDirFiltered(depSrc, depDest)
        depsCopied.push(depName)
      }
      queue.push({ pkgDir: depSrc, pkgJson: readJsonSafe(path.join(depSrc, 'package.json'), null) })
    }
  }

  // 让空间 node_modules/<pkgName> 指向空间自有的 isolated-plugins/<pkgName>（绝不指向主界面！）
  try {
    let needLink = true
    if (fs.existsSync(moduleEntry) || isLink(moduleEntry)) {
      if (isLink(moduleEntry)) {
        try {
          const curTarget = path.resolve(path.dirname(moduleEntry), fs.readlinkSync(moduleEntry))
          if (!path.relative(curTarget, targetDir)) needLink = false
        } catch {}
      }
      if (needLink) removeLinkOrDirSafe(moduleEntry)
    }
    if (needLink) {
      fs.symlinkSync(targetDir, moduleEntry, process.platform === 'win32' ? 'junction' : 'dir')
    }
  } catch {
    // 平台禁止目录符号链接时直接物理复制到 node_modules 兜底
    removeLinkOrDirSafe(moduleEntry)
    copyPluginDirFiltered(targetDir, moduleEntry)
  }

  return {
    ok: true,
    copied,
    preserved,
    depsCopied,
    targetDir,
    depSpec: `file:./isolated-plugins/${pkgName}`,
  }
}

/**
 * 清理隔离空间中所有指向主界面 `plugin-data` 的实时 Junction；可选先将其数据物理快照拷贝至本空间。
 * 绝不删除主界面源文件！
 */
export function detachSharedPluginDataJunctions({ mainHome, spaceHome, copyBeforeDetach = false }) {
  if (!mainHome || !spaceHome) return { detached: [], copied: [] }
  const mainDataRoot = path.join(path.resolve(mainHome), 'plugin-data')
  const spaceDataRoot = path.join(path.resolve(spaceHome), 'plugin-data')
  if (!fs.existsSync(spaceDataRoot) || isLink(spaceDataRoot)) return { detached: [], copied: [] }

  const detached = []
  const copied = []
  try {
    for (const ent of fs.readdirSync(spaceDataRoot, { withFileTypes: true })) {
      const abs = path.join(spaceDataRoot, ent.name)
      try {
        const st = fs.lstatSync(abs)
        if (!st.isSymbolicLink()) continue
        const target = path.resolve(spaceDataRoot, fs.readlinkSync(abs))
        const mainPkgDir = path.join(mainDataRoot, ent.name)
        if (!path.relative(mainPkgDir, target)) {
          fs.unlinkSync(abs)
          detached.push(ent.name)
          if (copyBeforeDetach && fs.existsSync(mainPkgDir) && !isLink(mainPkgDir)) {
            copyDirContentsSafe(mainPkgDir, abs)
            copied.push(ent.name)
          }
        }
      } catch {}
    }
  } catch {}
  return { detached, copied }
}

// 只允许包名或 @scope/name，避免把模板里的路径当成 node_modules 子目录。
function validPluginName(name) {
  return typeof name === 'string' && /^(?:@[a-z0-9_-][a-z0-9._-]*\/)?[a-z0-9-][a-z0-9._-]*$/i.test(name)
}

function isLink(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true
}

/**
 * 同步工作空间的通用 plugin-data 共享 Junction（Q81）。
 * - 仅对用户在 `sharedPluginData` 中显式勾选且不属于桥接托管的插件创建指向 `<mainHome>/plugin-data/<pkg>` 的 Junction；
 * - 取消勾选时仅摘除指向 mainHome 的符号链接/Junction，绝不触碰真实目录与主界面文件。
 */
export function syncSharedPluginDataJunctions({ mainHome, spaceHome, sharedPluginData = [] }) {
  if (!mainHome || !spaceHome) return { linked: [], unlinked: [] }
  const mainDataRoot = path.join(path.resolve(mainHome), 'plugin-data')
  const spaceDataRoot = path.join(path.resolve(spaceHome), 'plugin-data')
  if (!path.relative(mainDataRoot, spaceDataRoot) || isLink(spaceDataRoot)) return { linked: [], unlinked: [] }
  ensureDir(spaceDataRoot)

  const wantSet = new Set(
    (Array.isArray(sharedPluginData) ? sharedPluginData : [])
      .map((x) => String(x || '').trim())
      .filter((x) => x && x !== 'dsh-isolated-workspaces' && x !== 'dsh-workspaces' && !BRIDGE_MANAGED_PLUGINS.has(x) && !x.includes('/') && !x.includes('\\') && !x.includes('..')),
  )

  const unlinked = []
  const linked = []

  try {
    for (const ent of fs.readdirSync(spaceDataRoot, { withFileTypes: true })) {
      const abs = path.join(spaceDataRoot, ent.name)
      try {
        const st = fs.lstatSync(abs)
        if (!st.isSymbolicLink()) continue
        const target = path.resolve(spaceDataRoot, fs.readlinkSync(abs))
        if (!path.relative(path.join(mainDataRoot, ent.name), target) && !wantSet.has(ent.name)) {
          fs.unlinkSync(abs)
          unlinked.push(ent.name)
        }
      } catch {}
    }
  } catch {}

  for (const pkgName of wantSet) {
    const src = path.join(mainDataRoot, pkgName)
    const dest = path.join(spaceDataRoot, pkgName)
    ensureDir(src)
    try {
      if (fs.existsSync(dest)) {
        const st = fs.lstatSync(dest)
        if (st.isSymbolicLink()) {
          const cur = path.resolve(spaceDataRoot, fs.readlinkSync(dest))
          if (path.relative(cur, src)) continue // 不接管其他程序或用户建立的同名联接
          linked.push(pkgName)
        }
      } else {
        fs.symlinkSync(src, dest, 'junction')
        linked.push(pkgName)
      }
    } catch {}
  }

  return { linked, unlinked }
}

/**
 * 将「工作空间管理」6 个常驻工具及已启用轻量工具写入空间 Tool Gate 的 `catalog.json`（Q74），
 * 并保留主界面已有的其他插件工具映射。
 */
export function syncSpaceGateCatalog(mainHome, spaceHome, space) {
  try {
    const isIsolated = space?.isolationMode === 'isolated'
    const inheritPlugins = Boolean(space?.isolationOptions?.inheritPluginConfigsOnCreate)
    const mainGateCatalog = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate', 'catalog.json')
    const spaceGateDir = path.join(path.resolve(spaceHome), 'plugin-data', 'dsh-int-tool-visibility-gate')
    const spaceGateCatalog = path.join(spaceGateDir, 'catalog.json')
    const existingSpaceCat = readJsonSafe(spaceGateCatalog, null)
    // 隔离模式默认留白不写入主界面插件数据（Q11），仅在已有空间 catalog 或允许继承时才写入/清理
    if (isIsolated && !inheritPlugins && !existingSpaceCat) {
      return
    }
    const base = existingSpaceCat
      || (!isIsolated || inheritPlugins ? readJsonSafe(mainGateCatalog, null) : null)
      || { version: 1, plugins: {}, unmatched: { policy: 'show-in-ungrouped' } }

    const pluginsMap = base.plugins && typeof base.plugins === 'object' ? { ...base.plugins } : {}
    // 严禁将非 MCP 的本插件工具编成 plugin:* 分组，否则套用 Tool Gate MCP 白名单模板后会集体不可见；
    // 主动清理旧版残留条目，确保全部插件工具留在 ungrouped 始终可见。
    delete pluginsMap['dsh-isolated-workspaces']
    delete pluginsMap['dsh-isolated-workspaces-orchestrator']
    delete pluginsMap['dsh-isolated-workspaces-local-tools']
    delete pluginsMap['dsh-workspaces']
    delete pluginsMap['dsh-workspaces-local-tools']

    ensureDir(spaceGateDir)
    writeJsonAtomic(spaceGateCatalog, {
      version: base.version || 1,
      ...base,
      plugins: pluginsMap,
      unmatched: base.unmatched || { policy: 'show-in-ungrouped' },
    })
  } catch {
    // 忽略分组映射同步异常
  }
}

const MANAGED_START = '# <<< dsh-workspaces:managed:start >>>'
const MANAGED_END = '# <<< dsh-workspaces:managed:end >>>'
const APP_SETTINGS_START = '# <<< dsh-workspaces:app-settings:start >>>'
const APP_SETTINGS_END = '# <<< dsh-workspaces:app-settings:end >>>'
const PLUGIN_CONFIGS_START = '# <<< dsh-workspaces:plugin-configs:start >>>'
const PLUGIN_CONFIGS_END = '# <<< dsh-workspaces:plugin-configs:end >>>'

function extractTaggedBlock(rawText, startTag, endTag) {
  const s = rawText.indexOf(startTag)
  const e = rawText.indexOf(endTag)
  if (s === -1 || e === -1 || e <= s) {
    return { block: '', rest: rawText }
  }
  return {
    block: rawText.slice(s, e + endTag.length).trim(),
    rest: `${rawText.slice(0, s)}\n${rawText.slice(e + endTag.length)}`.trim(),
  }
}

/** 可从主界面同步进空间的 App 通用设置条目 ID（兜底列表；凡官方 @deepseek-ai/* 通用设置均会自动放行） */
const INHERITABLE_APP_SETTING_IDS = new Set([
  'ui-theme',
  'locale',
  'shortcuts',
  'ui-shortcuts',
  'ui-chat',
  'ui-conversation',
  'ui-settings',
  'ui-settings-account',
  'ui-settings-general',
  'ui-settings-shell',
  'ui-settings-agent-loop',
  'ui-settings-subagent',
  'ui-settings-web-search',
  'ui-settings-session-log',
  'ui-sidebar-documentpreview',
  'ui-sidebar-files',
  'ui-action-cards',
  'ui-agent-preset',
  'ui-permission',
  'permission',
  'approval',
  'agent-loop',
  'agent-preset-registry',
  'session-log-deepseek',
  'compaction-basic',
  'tool-result-pruner',
  'pwsh-sandbox',
  'bash-sandbox',
  'web',
  'web-search-deepseek',
  'tool-subagent',
  'tool-subagent-fork',
  'tool-subagent-control',
  'ui-cua',
])

/** 绝对不从主界面继承的隔离托管条目 ID（由工作空间托管块独占管理） */
const NEVER_INHERIT_SETTING_IDS = new Set([
  'credentials',
  'workspaces-credentials',
  'sandbox',
  'sandbox-policy',
  'workspaces-sandbox',
  'mcp-manager',
  'mcp-connector',
  'skill-filesystem',
  'llm-pi-ai',
  'llm-deepseek',
  'agent-default-model',
  'subagent-model-selection-settings',
  'speech-to-text-sensevoice',
  'plugin-market',
  'dsh-workspaces',
  'dsh-isolated-workspaces',
])

/**
 * 判断一条主界面 `cordis.patch.yml` 条目是否属于可同步进空间的官方通用设置项。
 * 采用「黑名单排隔离项 + 官方包/设置前缀自动覆盖」策略，避免官方新增设置页时漏同步。
 */
function isInheritableOfficialSettingEntry(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') return false
  const id = entry.id.trim()
  if (!id || id.startsWith('mcp') || NEVER_INHERIT_SETTING_IDS.has(id)) return false
  if (INHERITABLE_APP_SETTING_IDS.has(id)) return true
  if (typeof entry.name === 'string' && entry.name.startsWith('@deepseek-ai/')) return true
  if (/^(ui-|tool-|session-log-|agent-loop|agent-preset|compaction-|pwsh-|bash-)/.test(id)) return true
  return false
}

/**
 * 读取桌面端 `locale-cache` 中保存的语言码（当主界面 `cordis.patch.yml` 未显式写入 `locale` 条目时作兜底）。
 * @returns {string | null}
 */
function readDesktopCachedLocale() {
  const candidates = []
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, '@deepseek-ai', 'dsh-desktop', 'desktop', 'locale-cache'))
  }
  candidates.push(path.join(os.homedir(), 'AppData', 'Roaming', '@deepseek-ai', 'dsh-desktop', 'desktop', 'locale-cache'))
  for (const p of candidates) {
    const raw = readTextSafe(p)
    if (!raw) continue
    const code = raw.trim()
    if (/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(code)) {
      // 官方 locale 偏好支持 zh / en 等 BCP-47 标识，将 zh-CN 规范到 zh 以与菜单项一致
      return code.toLowerCase().startsWith('zh') ? 'zh' : code
    }
  }
  return null
}

/**
 * 尝试从空间现有 `cordis.patch.yml`（托管块之外）解析用户/同步已设置的 `permission.defaultPreset`，
 * 以便让托管块里的 `sandbox-policy.mode` 与 `approval.policy` 默认回退值与之对齐，
 * 避免 `defaultPreset: danger-full-access` 同步后仍被硬编码 `'workspace-write'` 拖回工作区修改模式。
 * @param {string | undefined} existingYaml
 * @param {string | null} installAnchor
 * @returns {{ preset: string, sandbox: string, approval: string } | null}
 */
function readSpacePermissionDefaults(existingYaml, installAnchor) {
  if (!existingYaml || !existingYaml.trim()) return null
  let outside = existingYaml
  const mStart = existingYaml.indexOf(MANAGED_START)
  const mEnd = existingYaml.indexOf(MANAGED_END)
  if (mStart !== -1 && mEnd !== -1 && mEnd > mStart) {
    outside = `${existingYaml.slice(0, mStart)}\n${existingYaml.slice(mEnd + MANAGED_END.length)}`
  }
  if (!outside.includes('permission')) return null

  const fallbackTable = {
    'read-only': { sandbox: 'read-only', approval: 'ask' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
  }

  let parsed = null
  try {
    const yamlMod = getYamlModule(installAnchor)
    if (yamlMod && typeof yamlMod.parse === 'function') {
      parsed = yamlMod.parse(outside, { logLevel: 'silent' })
    }
  } catch {
    parsed = null
  }

  if (Array.isArray(parsed)) {
    let lastPerm = null
    for (const entry of parsed) {
      if (entry && typeof entry === 'object' && entry.id === 'permission' && entry.config && typeof entry.config === 'object') {
        lastPerm = entry.config
      }
    }
    const defPreset = typeof lastPerm?.defaultPreset === 'string' ? lastPerm.defaultPreset.trim() : ''
    if (defPreset) {
      const customSpec = lastPerm?.presets && typeof lastPerm.presets === 'object' ? lastPerm.presets[defPreset] : null
      const spec = (customSpec && typeof customSpec.sandbox === 'string' && typeof customSpec.approval === 'string')
        ? { sandbox: customSpec.sandbox, approval: customSpec.approval }
        : fallbackTable[defPreset]
      if (spec) return { preset: defPreset, sandbox: spec.sandbox, approval: spec.approval }
    }
    return null
  }

  // 无 yaml 依赖时的轻量正则兜底（仅识别标准预设名）
  const m = outside.match(/defaultPreset:\s*['"]?(read-only|workspace-write|danger-full-access)['"]?/)
  if (m && fallbackTable[m[1]]) {
    return { preset: m[1], ...fallbackTable[m[1]] }
  }
  return null
}

/**
 * 读取主界面 `profiles/desktop/cordis.patch.yml` 中的 App 通用设置（可选同时包含白名单插件配置）。
 * 隔离模式下默认 `includePlugins: false`（Q11/Q12），第三方插件配置改由独立「从主界面同步插件配置」按需拉取。
 */
export function readMainAppSettingsYaml({ mainHome, allowedPlugins = [], includePlugins = true, installAnchor = null }) {
  const mainPatchPath = path.join(path.resolve(mainHome), 'profiles', 'desktop', 'cordis.patch.yml')
  const raw = readSettingFile(mainHome, mainPatchPath)?.toString('utf8')
  if (!raw || !raw.trim()) return { yamlBlock: '', ids: [], entries: [] }

  const yamlMod = getYamlModule(installAnchor)
  const { doc, rows: parsed } = parseSettingRows(raw, yamlMod)

  const pluginSet = new Set(Array.isArray(allowedPlugins) ? allowedPlugins : [])
  const pickedById = new Map()

  for (const [idx, entry] of parsed.entries()) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') continue
    const id = entry.id.trim()
    if (!id || id.startsWith('mcp') || NEVER_INHERIT_SETTING_IDS.has(id)) continue
    if (entry.disabled === true) continue
    if (!entry.config || typeof entry.config !== 'object' || Object.keys(entry.config).length === 0) continue

    const isCustomAgentPresetRow = entry.name === '@deepseek-ai/dsh-agent-preset'
    const isAppSetting = isInheritableOfficialSettingEntry(entry)
    const isWhitelistedPlugin = includePlugins && (pluginSet.has(id) || (typeof entry.name === 'string' && pluginSet.has(entry.name)))
    if (!isAppSetting && !isWhitelistedPlugin) continue

    // 自定义 Agent 预设声明行需保留 name 以在空间中注册，其余条目只保留 id + config 避免 name mismatch
    const config = doc.contents.items[idx].get('config', true)
    pickedById.set(id, doc.createNode({ id, ...(isCustomAgentPresetRow ? { name: entry.name } : {}), config }))
  }

  // 若主界面未在 cordis.patch.yml 中显式写入 locale，则从桌面端 locale-cache 兜底同步界面语言
  if (!pickedById.has('locale')) {
    const cachedLocale = readDesktopCachedLocale()
    if (cachedLocale) {
      pickedById.set('locale', doc.createNode({ id: 'locale', config: { preference: cachedLocale } }))
    }
  }

  if (!pickedById.size) return { yamlBlock: '', ids: [], entries: [] }

  const dumped = yamlMod.stringify([...pickedById.values()], { lineWidth: 0 }).trimEnd()
  const { rows: entries } = parseSettingRows(dumped, yamlMod)
  const yamlBlock = [
    APP_SETTINGS_START,
    includePlugins
      ? '# 从主界面继承的 App 通用设置与白名单插件配置（可在本空间左下角官方「应用设置」中独立修改，绝不影响主界面）'
      : '# 从主界面继承的官方 App 通用设置（隔离模式不自动夹带第三方插件配置，绝不影响主界面）',
    dumped,
    APP_SETTINGS_END,
  ].join('\n')

  return { yamlBlock, ids: entries.map((e) => e.id), entries }
}

// 只解析、不执行 !!js。用原始序列项的范围做局部替换，避免整表 parse → stringify
// 使条件变成普通字符串、改变块外顺序，或在损坏的 YAML 上进行破坏性重写。
function parseSettingRows(text, yaml) {
  if (!yaml?.parseDocument) throw new Error('无法加载内置 yaml 模块')
  const doc = yaml.parseDocument(text, { keepSourceTokens: true, logLevel: 'silent' })
  if (doc.errors.length || (doc.contents && !yaml.isSeq(doc.contents))) throw new Error('App 设置 YAML 格式无效')
  return { doc, rows: doc.toJS() || [] }
}

function settingRanges(text) {
  const ranges = []
  for (const [start, end] of [[MANAGED_START, MANAGED_END], [PLUGIN_CONFIGS_START, PLUGIN_CONFIGS_END], [APP_SETTINGS_START, APP_SETTINGS_END]]) {
    const starts = [...text.matchAll(new RegExp(`^${start}[ \\t]*$`, 'gm'))]
    const ends = [...text.matchAll(new RegExp(`^${end}[ \\t]*$`, 'gm'))]
    if (!starts.length && !ends.length) continue
    const a = starts[0]?.index
    const b = ends[0]?.index
    if (starts.length !== 1 || ends.length !== 1 || b < a ||
        ranges.some(r => a < r.end && b > r.start)) throw new Error('App 设置块标记不完整或重复')
    ranges.push({ start: a, end: b, tag: start })
  }
  return ranges
}

function parseSettingBlocks(text, yaml) {
  const ranges = settingRanges(text)
  // YAML 会把块边界注释附着到上一个嵌套节点。解析时等长遮蔽，避免移动设置时连标记一起移动。
  const masked = text.replace(/^# <<< dsh-workspaces:(managed|plugin-configs|app-settings):(start|end) >>>[ \t]*$/gm, s => ' '.repeat(s.length))
  return { ...parseSettingRows(masked, yaml), ranges }
}

function settingRowSpan(seq, i, ranges) {
  const dash = seq.srcToken.items[i].start.find(t => t.type === 'seq-item-ind')
  if (!dash) throw new Error('无法定位设置条目')
  const boundaries = ranges.flatMap(r => [r.start, r.end]).filter(n => n > dash.offset)
  return [dash.offset - dash.indent, Math.min(seq.items[i].range[2], ...boundaries), dash.indent]
}

function localSettingRows(text, yaml) {
  const { doc, rows, ranges } = parseSettingBlocks(text, yaml)
  const local = []
  for (const [i, row] of rows.entries()) {
    if (typeof row?.id !== 'string' || Array.isArray(row.insert)) continue
    const node = doc.contents.items[i]
    if (ranges.some(r => r.tag !== APP_SETTINGS_START && r.start < node.range[0] && node.range[0] < r.end)) continue
    local.push({ id: row.id.trim(), row, node, i })
  }
  return { doc, local, ranges }
}

function mergeAppSettings(existing, yaml, incoming) {
  const { doc, local, ranges } = localSettingRows(existing, yaml)
  const updates = new Map(incoming.map(node => [node.get('id'), node]))
  const merged = new Map()
  const edits = []
  const combine = (id, node) => {
    if (!yaml.isMap(node)) throw new Error('不能合并引用形式的设置条目')
    const target = merged.get(id) || doc.createNode({ id })
    for (const pair of node.items) {
      const key = pair.key.value
      if (key === 'id') continue
      if (key === 'config' && target.has(key)) {
        const cfg = target.get(key, true)
        if (!yaml.isMap(cfg) || !yaml.isMap(pair.value)) throw new Error('设置 config 必须是映射')
        for (const field of pair.value.items) cfg.set(field.key, field.value)
      } else target.set(pair.key, pair.value)
    }
    merged.set(id, target)
  }
  for (const { id, node, i } of local) {
    if (!updates.has(id)) continue
    combine(id, node)
    if (!doc.contents.flow) edits.push(settingRowSpan(doc.contents, i, ranges))
  }
  for (const [id, node] of updates) combine(id, node)
  let text = existing
  if (doc.contents?.flow) {
    if (ranges.length) throw new Error('不支持混合托管块和行内设置序列')
    const removed = new Set(local.filter(r => updates.has(r.id)).map(r => r.i))
    doc.contents.items = doc.contents.items.filter((_, i) => !removed.has(i))
    doc.contents.flow = false
    text = doc.contents.items.length ? doc.toString() : ''
  } else {
    for (const [a, b] of edits.reverse()) text = text.slice(0, a) + text.slice(b)
  }
  const body = yaml.stringify([...merged.values()], { lineWidth: 0 })
  const end = settingRanges(text).find(r => r.tag === APP_SETTINGS_START)?.end
  text = end === undefined ? `${text}\n${APP_SETTINGS_START}\n${body}${APP_SETTINGS_END}\n` : text.slice(0, end) + body + text.slice(end)
  const permissionDefaults = readSpacePermissionDefaults(text, null)
  if (updates.has('permission')) {
    const managed = extractTaggedBlock(text, MANAGED_START, MANAGED_END).block
    if (managed) text = text.replace(managed, () => alignManagedBlockPermission(managed, permissionDefaults))
  }
  const updated = localSettingRows(text, yaml).local
  const configs = new Map(updated.map(({ id, row }) => [id, row.config]))
  if ([...updates.keys()].some(id => !configs.has(id))) throw new Error('设置写入校验失败')
  return { text, configs, permissionDefaults }
}

/**
 * 递归复制目录内容（安全跳过符号链接，用于同步主界面 `.agent-presets` 到空间）。
 */
function copyDirContentsSafe(srcDir, destDir) {
  if (!fs.existsSync(srcDir) || isLink(srcDir) || isLink(destDir)) return 0
  ensureDir(destDir)
  let copied = 0
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, ent.name)
    const dst = path.join(destDir, ent.name)
    try {
      const st = fs.lstatSync(src)
      if (st.isSymbolicLink() || isLink(dst)) continue
      if (st.isDirectory()) {
        copied += copyDirContentsSafe(src, dst)
      } else if (st.isFile()) {
        fs.copyFileSync(src, dst)
        copied++
      }
    } catch {}
  }
  return copied
}

/**
 * 根据目标权限预设同步刷新托管块内的 `sandbox-policy` 与 `approval` 默认回退值（不触碰其他托管项）。
 * @param {string} managedText 现有托管块文本
 * @param {{ sandbox: string, approval: string } | null} permDefaults
 * @returns {string}
 */
function alignManagedBlockPermission(managedText, permDefaults) {
  if (!managedText) return managedText
  const targetSandbox = permDefaults?.sandbox || 'workspace-write'
  const targetApproval = permDefaults?.approval || 'ask'
  // 1. 刷新 sandbox-policy 的 mode 回退默认值
  let out = managedText.replace(
    /mode:\s*!!js\s*"process\.env\.DSH_PERMISSION_MODE\s*\?\?\s*'[^']+'\"/,
    `mode: !!js "process.env.DSH_PERMISSION_MODE ?? '${targetSandbox}'"`,
  )
  // 2. 清理托管块内既有的 approval 覆写段，再按需补写
  out = out.replace(/\n\n- id: approval\n  config:\n    policy:[^\n]*/g, '')
  if (targetApproval !== 'ask') {
    const approvalBlock = `\n\n- id: approval\n  config:\n    policy: !!js "(process.env.DSH_PERMISSION_MODE ?? '${targetSandbox}') === 'danger-full-access' ? 'never' : '${targetApproval}'"`
    const anchor = '\n\n# 3. 禁用官方单根 sandbox-local'
    if (out.includes(anchor)) {
      out = out.replace(anchor, `${approvalBlock}${anchor}`)
    }
  }
  return out
}

/**
 * 显式将主界面最新的 App 通用设置（普通模式含白名单插件配置；隔离模式默认不含第三方插件配置）与 `.agent-presets` 同步到指定空间。
 */
export function syncAppSettingsFromMain({ space, mainHome, includePlugins = null, installAnchor = null }) {
  if (!space || !space.id) throw new Error('缺少空间记录')
  const spaceHome = resolveSpaceHome(mainHome, space.id)

  const shouldIncludePlugins = includePlugins !== null
    ? Boolean(includePlugins)
    : space.isolationMode !== 'isolated'

  const inherited = readMainAppSettingsYaml({
    mainHome,
    allowedPlugins: space.plugins || [],
    includePlugins: shouldIncludePlugins,
    installAnchor,
  })
  return changeAppSettings(spaceHome, existing => {
    const yaml = getYamlModule(installAnchor)
    const text = inherited.yamlBlock
      ? mergeAppSettings(existing, yaml, parseSettingRows(inherited.yamlBlock, yaml).doc.contents.items).text
      : undefined
    const presets = collectPresetChanges(spaceHome, { mainHome })
    return { text, presets, result: { ok: true, count: inherited.ids.length, ids: inherited.ids,
      includePlugins: shouldIncludePlugins, presetsCopied: presets.length } }
  })
}

/**
 * 列出主界面中可手动同步进指定空间的第三方/可选插件配置与 `plugin-data` 摘要（Q12 弹窗勾选源）。
 */
export function listSyncableMainPluginConfigs({ mainHome, space, installAnchor = null }) {
  const absMain = path.resolve(mainHome || '')
  const mainPatchPath = path.join(absMain, 'profiles', 'desktop', 'cordis.patch.yml')
  const mainDataRoot = path.join(absMain, 'plugin-data')
  const raw = readTextSafe(mainPatchPath)

  const cordisConfigByPkg = new Map()
  try {
    const yamlMod = getYamlModule(installAnchor)
    if (raw && yamlMod?.parse) {
      const parsed = yamlMod.parse(raw)
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') continue
          const id = entry.id.trim()
          if (!id || id.startsWith('mcp') || NEVER_INHERIT_SETTING_IDS.has(id)) continue
          if (entry.disabled === true || isInheritableOfficialSettingEntry(entry)) continue
          if (!entry.config || typeof entry.config !== 'object' || Object.keys(entry.config).length === 0) continue
          const pkgKey = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : id
          cordisConfigByPkg.set(id, { id, pkgKey, config: entry.config })
          if (pkgKey !== id) cordisConfigByPkg.set(pkgKey, { id, pkgKey, config: entry.config })
        }
      }
    }
  } catch {}

  const catalog = collectAllPluginsCatalog(absMain, installAnchor)
  const metaById = new Map(catalog.map((p) => [p.id, p]))
  const candidateSet = new Set(Array.isArray(space?.plugins) ? space.plugins : [])
  const isolatedPorts = normalizeIsolatedPorts(space?.isolatedPorts)

  const items = []
  for (const pkgId of [...candidateSet].sort()) {
    if (!pkgId || pkgId === 'dsh-isolated-workspaces' || pkgId === 'dsh-workspaces') continue
    const cordisHit = cordisConfigByPkg.get(pkgId) || null
    const dataDir = path.join(mainDataRoot, pkgId)
    let hasPluginData = false
    let pluginDataFiles = 0
    try {
      if (fs.existsSync(dataDir) && !isLink(dataDir) && fs.statSync(dataDir).isDirectory()) {
        const ents = fs.readdirSync(dataDir)
        pluginDataFiles = ents.length
        hasPluginData = ents.length > 0
      }
    } catch {}
    const meta = metaById.get(pkgId)
    items.push({
      id: pkgId,
      title: meta?.title || pkgId,
      description: meta?.description || '',
      hasCordisConfig: Boolean(cordisHit),
      cordisEntryId: cordisHit?.id || null,
      hasPluginData,
      pluginDataFiles,
      assignedPort: isolatedPorts[pkgId] || null,
    })
  }
  return items
}

/**
 * 按需将主界面指定插件的 `cordis.patch.yml` 配置项和/或 `plugin-data/<pkg>` 目录快照同步到空间（Q12）。
 * 同步时自动保护本空间已分配的防冲突独立端口（如 `dsh-opencode-pool` 绝不被主界面 `18765` 覆写），绝不修改主界面。
 */
export function syncPluginConfigsFromMain({
  mainHome,
  space,
  pluginIds = [],
  syncCordisConfig = true,
  syncPluginData = true,
  installAnchor = null,
}) {
  if (!space || !space.id) throw new Error('缺少空间记录')
  const absMain = path.resolve(mainHome)
  const spaceHome = resolveSpaceHome(absMain, space.id)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  ensureDir(profileDir)
  saveProfileSnapshot(spaceHome, profileDir)

  const selectedList = [...new Set(
    (Array.isArray(pluginIds) && pluginIds.length > 0 ? pluginIds : (space.plugins || []))
      .map((x) => String(x || '').trim())
      .filter((x) => x && x !== 'dsh-isolated-workspaces' && x !== 'dsh-workspaces' && !x.includes('..') && !x.includes('/') && !x.includes('\\')),
  )]
  const selectedSet = new Set(selectedList)
  const isolatedPorts = normalizeIsolatedPorts(space.isolatedPorts)
  const isIsolated = space.isolationMode === 'isolated'
  const smartAvoid = normalizeIsolationOptions(space.isolationOptions).smartConflictAvoidance !== false

  const syncedCordisIds = []
  const preservedIsolatedPorts = {}

  if (syncCordisConfig && selectedSet.size > 0) {
    const installInfo = resolveDshInstall({ installAnchor })
    const yamlMod = getYamlModule(installInfo.installAnchor)
    if (yamlMod?.parse && yamlMod?.stringify) {
      const mainPatchPath = path.join(absMain, 'profiles', 'desktop', 'cordis.patch.yml')
      const mainRaw = readTextSafe(mainPatchPath)
      let mainParsed = []
      try {
        const p = mainRaw ? yamlMod.parse(mainRaw) : null
        if (Array.isArray(p)) mainParsed = p
      } catch {}

      const pickedEntries = new Map()
      for (const entry of mainParsed) {
        if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') continue
        const id = entry.id.trim()
        if (!id || id.startsWith('mcp') || NEVER_INHERIT_SETTING_IDS.has(id) || entry.disabled === true) continue
        if (isInheritableOfficialSettingEntry(entry)) continue
        if (!entry.config || typeof entry.config !== 'object' || Object.keys(entry.config).length === 0) continue
        const matchPkg = selectedSet.has(id) ? id : (typeof entry.name === 'string' && selectedSet.has(entry.name) ? entry.name : null)
        if (!matchPkg) continue

        const clonedCfg = JSON.parse(JSON.stringify(entry.config))
        // 防冲突端口保护：若本空间为该插件分配了隔离独立端口，强制改写为本空间端口而非主界面端口
        const portSpec = KNOWN_PORT_PLUGINS[matchPkg]
        if (isIsolated && smartAvoid && portSpec && isolatedPorts[matchPkg]) {
          clonedCfg[portSpec.configPortKey] = isolatedPorts[matchPkg]
          preservedIsolatedPorts[matchPkg] = isolatedPorts[matchPkg]
        }
        pickedEntries.set(id, { id, config: clonedCfg })
      }

      if (pickedEntries.size > 0) {
        const existing = readTextSafe(patchPath) || ''
        const { block: managedOnly, rest: afterManaged } = extractTaggedBlock(existing, MANAGED_START, MANAGED_END)
        const { block: appSettingsBlock, rest: afterApp } = extractTaggedBlock(afterManaged, APP_SETTINGS_START, APP_SETTINGS_END)
        const { block: prevPluginBlock, rest: outsideRaw } = extractTaggedBlock(afterApp, PLUGIN_CONFIGS_START, PLUGIN_CONFIGS_END)

        // 与之前已同步的其他插件配置做按 id 合并（避免单选同步插件 A 把之前同步过的插件 B 洗掉）
        const mergedMap = new Map()
        if (prevPluginBlock) {
          const inner = prevPluginBlock
            .replace(PLUGIN_CONFIGS_START, '')
            .replace(PLUGIN_CONFIGS_END, '')
            .trim()
          try {
            const prevArr = yamlMod.parse(inner)
            if (Array.isArray(prevArr)) {
              for (const e of prevArr) {
                if (e && typeof e === 'object' && typeof e.id === 'string') {
                  mergedMap.set(e.id.trim(), e)
                }
              }
            }
          } catch {}
        }
        for (const [id, entry] of pickedEntries.entries()) {
          mergedMap.set(id, entry)
          syncedCordisIds.push(id)
        }

        const nextPluginBlock = [
          PLUGIN_CONFIGS_START,
          '# 手动从主界面同步的第三方/可选插件配置（隔离端口已自动保护，绝不影响主界面）',
          yamlMod.stringify([...mergedMap.values()]).trimEnd(),
          PLUGIN_CONFIGS_END,
        ].join('\n')

        const nextText = [managedOnly, outsideRaw, nextPluginBlock, appSettingsBlock].filter(Boolean).join('\n\n') + '\n'
        writeFileAtomic(patchPath, nextText)
      }
    }
  }

  const syncedDataIds = []
  let filesCopied = 0
  if (syncPluginData && selectedSet.size > 0) {
    const mainDataRoot = path.join(absMain, 'plugin-data')
    const spaceDataRoot = path.join(spaceHome, 'plugin-data')
    ensureDir(spaceDataRoot)
    for (const pkgId of selectedList) {
      const srcDir = path.join(mainDataRoot, pkgId)
      const dstDir = path.join(spaceDataRoot, pkgId)
      if (!fs.existsSync(srcDir) || isLink(srcDir)) continue
      try {
        if (!fs.statSync(srcDir).isDirectory()) continue
        // 若目标是旧实时 Junction，先安全解绑再物理拷贝，绝不穿透写入主界面！
        if (isLink(dstDir)) {
          fs.unlinkSync(dstDir)
        }
        const n = copyDirContentsSafe(srcDir, dstDir)
        filesCopied += n
        syncedDataIds.push(pkgId)
      } catch {}
    }
  }

  return {
    ok: true,
    selectedPlugins: selectedList,
    syncedCordisIds,
    syncedDataIds,
    filesCopied,
    preservedIsolatedPorts,
  }
}

/**
 * 将指定空间的 App 设置重置为干净默认（仅保留工作空间托管块，清除外部 App 设置覆写，改前自动留快照）。
 */
export function resetSpaceAppSettings({ space, mainHome }) {
  if (!space || !space.id) throw new Error('缺少空间记录')
  const spaceHome = resolveSpaceHome(mainHome, space.id)
  return changeAppSettings(spaceHome, existing => {
    const { block } = extractTaggedBlock(existing, MANAGED_START, MANAGED_END)
    return { text: block ? alignManagedBlockPermission(block, null) + '\n' : undefined,
      result: { ok: true, reset: Boolean(block) } }
  })
}

/**
 * 读取指定空间当前生效的非托管官方 App 设置条目（如 permission / locale / ui-theme / compaction-basic 等）。
 */
export function readSpaceAppSettingsEntries({ mainHome, spaceId, installAnchor = null }) {
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const patchPath = path.join(spaceHome, 'profiles', 'web', 'cordis.patch.yml')
  const existing = readSettingFile(mainHome, patchPath)?.toString('utf8') || ''
  if (!existing.trim()) return { entries: [], permissionDefaults: null }
  const installInfo = resolveDshInstall({ installAnchor })
  const yamlMod = getYamlModule(installInfo.installAnchor)
  if (!yamlMod?.parse) return { entries: [], permissionDefaults: null }

  const merged = new Map()
  for (const { id, row } of localSettingRows(existing, yamlMod).local) {
    if (!id.startsWith('mcp-server-')) merged.set(id, { id, config: { ...merged.get(id)?.config, ...row.config } })
  }
  return {
    entries: [...merged.values()],
    permissionDefaults: readSpacePermissionDefaults(existing, installInfo.installAnchor),
  }
}

/**
 * 直接写入/更新指定空间的一条官方 App 设置项（如 `permission`、`locale`、`ui-theme`、`compaction-basic`），
 * 自动拍快照、绝不修改隔离托管黑名单项，并在改动 `permission` 时自动联动托管块 `sandbox-policy` 与 `approval`！
 */
export function patchSpaceAppSetting({ mainHome, spaceId, settingId, config: settingConfig, installAnchor = null }) {
  const id = String(settingId || '').trim()
  if (!id || id.startsWith('mcp') || NEVER_INHERIT_SETTING_IDS.has(id)) {
    throw new Error(`不允许直接覆写隔离托管项或非法设置 ID: "${id}"`)
  }
  if (!settingConfig || typeof settingConfig !== 'object' || Array.isArray(settingConfig)) {
    throw new Error('settingConfig 必须为配置对象')
  }
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const installInfo = resolveDshInstall({ installAnchor })
  const yamlMod = getYamlModule(installInfo.installAnchor)
  if (!yamlMod?.Document) throw new Error('无法加载内置 yaml 模块')
  return changeAppSettings(spaceHome, existing => {
    const incoming = new yamlMod.Document({ id, config: settingConfig }).contents
    const { text, configs, permissionDefaults } = mergeAppSettings(existing, yamlMod, [incoming])
    const config = configs.get(id)
    return { text, result: { ok: true, settingId: id, config, permissionDefaults } }
  })
}

const MAX_PRESET_FILE_BYTES = 512 * 1024
const MAX_PRESET_TOTAL_BYTES = 2 * 1024 * 1024

/**
 * 捕获指定空间的独立 App 设置（托管块之外的全部 cordis.patch.yml 片段）与 `.agent-presets` 文本快照，
 * 用于「将已有空间完整存为模板」（全维度 1:1 复刻）。
 * @param {{ mainHome: string, spaceId: string }} opts
 * @returns {{ cordisOutsideYaml: string, agentPresets: Record<string, string>, presetFileCount: number }}
 */
export function captureSpaceAppSettings({ mainHome, spaceId }) {
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const patchPath = path.join(spaceHome, 'profiles', 'web', 'cordis.patch.yml')
  let cordisOutsideYaml = ''

  const rawPatch = readSettingFile(mainHome, patchPath)?.toString('utf8')
  if (rawPatch && rawPatch.trim()) {
    const mStart = rawPatch.indexOf(MANAGED_START)
    const mEnd = rawPatch.indexOf(MANAGED_END)
    if (mStart !== -1 && mEnd !== -1 && mEnd > mStart) {
      const before = rawPatch.slice(0, mStart).trim()
      const after = rawPatch.slice(mEnd + MANAGED_END.length).trim()
      cordisOutsideYaml = [before, after].filter(Boolean).join('\n\n')
    } else {
      cordisOutsideYaml = rawPatch.trim()
    }
  }

  // 安全读取空间内 `.agent-presets` 文本文件（跳过符号链接与超大二进制）
  const presetsRoot = path.join(spaceHome, '.agent-presets')
  const agentPresets = {}
  let totalBytes = 0
  let presetFileCount = 0

  if (fs.existsSync(presetsRoot) && !isLink(presetsRoot)) {
    const walk = (curDir) => {
      for (const ent of fs.readdirSync(curDir, { withFileTypes: true })) {
        const abs = path.join(curDir, ent.name)
        try {
          const st = fs.lstatSync(abs)
          if (st.isSymbolicLink()) continue
          if (st.isDirectory()) {
            walk(abs)
          } else if (st.isFile() && st.nlink === 1 && st.size <= MAX_PRESET_FILE_BYTES && totalBytes + st.size <= MAX_PRESET_TOTAL_BYTES) {
            const buf = fs.readFileSync(abs)
            // 跳过含 NUL 字节的二进制文件
            if (buf.includes(0)) continue
            const rel = path.relative(presetsRoot, abs).replace(/\\/g, '/')
            agentPresets[rel] = buf.toString('utf8')
            totalBytes += buf.length
            presetFileCount++
          }
        } catch {
          // 忽略单个文件读取异常
        }
      }
    }
    try { walk(presetsRoot) } catch {}
  }

  // 捕获空间独占插件、独立直连 MCP 与空间局部凭据键名（凭据仅留脱敏键名提示，绝不写入值！Q12）
  const exclusivePlugins = readSpaceExclusivePlugins({ mainHome, spaceId })
  const directMcpServers = Object.keys(readSpaceDirectMcpServers({ mainHome, spaceId, installAnchor: null }))
  let localCredentialKeys = []
  try {
    const localCredRaw = readTextSafe(path.join(spaceHome, '.credentials.local.yaml'))
    if (localCredRaw) {
      const refBlock = localCredRaw.match(/refs:\s*\n((?:\s{2,}[A-Za-z_][A-Za-z0-9_]*:.*\n?)*)/)
      if (refBlock) {
        localCredentialKeys = refBlock[1]
          .split(/\r?\n/)
          .map((l) => l.match(/^\s+([A-Za-z_][A-Za-z0-9_]*):/)?.[1])
          .filter(Boolean)
      }
    }
  } catch {}

  return {
    cordisOutsideYaml,
    agentPresets,
    presetFileCount,
    exclusivePlugins,
    directMcpServers,
    localCredentialKeys,
  }
}

/**
 * 将模板中保存的独立 App 设置（cordisOutsideYaml）与 `.agent-presets` 快照还原到目标空间。
 * 严格保留新空间的托管块不变，并对所有相对路径做防穿越校验。
 * @param {{ mainHome: string, spaceId: string, appSettings?: { cordisOutsideYaml?: string, agentPresets?: Record<string, string> } }} opts
 */
export function applyTemplateAppSettings({ mainHome, spaceId, appSettings }) {
  if (!appSettings || typeof appSettings !== 'object') {
    return { appliedYaml: false, presetsRestored: 0 }
  }
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const outsideYaml = typeof appSettings.cordisOutsideYaml === 'string' ? appSettings.cordisOutsideYaml.trim() : ''
  const saved = changeAppSettings(spaceHome, existing => {
    let text
    if (outsideYaml && fs.existsSync(patchPath)) {
      const rawManaged = extractTaggedBlock(existing, MANAGED_START, MANAGED_END).block || existing.trimEnd()
      const permDefaults = readSpacePermissionDefaults(outsideYaml, null)
      text = `${alignManagedBlockPermission(rawManaged, permDefaults)}\n\n${outsideYaml}\n`
      parseSettingRows(text, getYamlModule(null))
    }
    const presets = collectPresetChanges(spaceHome, { template: appSettings.agentPresets })
    return { text, presets, result: { appliedYaml: text !== undefined, presetsRestored: presets.length } }
  })

  // 还原模板中的空间独占插件清单到新空间 profiles/web/package.json（本地 link: 同步建立 junction，npm 标记待安装）
  let exclusivePluginsRestored = 0
  const tplExclusive = Array.isArray(appSettings.exclusivePlugins) ? appSettings.exclusivePlugins : []
  if (tplExclusive.length > 0) {
    const pkgPath = path.join(profileDir, 'package.json')
    const curPkg = readJsonSafe(pkgPath, null)
    if (curPkg && typeof curPkg === 'object') {
      curPkg.dependencies = curPkg.dependencies && typeof curPkg.dependencies === 'object' ? curPkg.dependencies : {}
      curPkg.dsh = curPkg.dsh && typeof curPkg.dsh === 'object' ? curPkg.dsh : {}
      curPkg.dsh.profile = curPkg.dsh.profile && typeof curPkg.dsh.profile === 'object' ? curPkg.dsh.profile : { bundles: [] }
      if (!Array.isArray(curPkg.dsh.profile.bundles)) curPkg.dsh.profile.bundles = []
      const nmDir = path.join(profileDir, 'node_modules')
      ensureDir(nmDir)
      for (const ep of tplExclusive) {
        if (!ep || typeof ep.name !== 'string' || !ep.name.trim()) continue
        const pName = ep.name.trim()
        if (!validPluginName(pName) || CORE_WEB_BUNDLES.includes(pName) || DEFAULT_OPEN_OFFICIAL_BUNDLES.includes(pName)
          || DESKTOP_ONLY_BUNDLES.has(pName) || pName === 'dsh-isolated-workspaces' || pName === 'dsh-workspaces') continue
        if (ep.spec && typeof ep.spec === 'string') {
          curPkg.dependencies[pName] = ep.spec
          if (ep.spec.startsWith('link:')) {
            const targetDir = ep.spec.slice(5)
            const destDir = path.join(nmDir, ...pName.split('/'))
            try {
              if (!isLink(nmDir) && !isLink(path.dirname(destDir)) && fs.existsSync(targetDir) && !fs.existsSync(destDir)) {
                ensureDir(path.dirname(destDir))
                fs.symlinkSync(fs.realpathSync.native(targetDir), destDir, 'junction')
              }
            } catch {}
          }
        }
        if (ep.enabled !== false && !curPkg.dsh.profile.bundles.includes(pName)) {
          curPkg.dsh.profile.bundles.push(pName)
        }
        exclusivePluginsRestored++
      }
      writeJsonAtomic(pkgPath, curPkg)
    }
  }

  return { ...saved, exclusivePluginsRestored }
}

/** 空间 web profile 必需的核心官方 bundle */
const CORE_WEB_BUNDLES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
]

/** 近似独立 DSH 模式默认放开的官方侧栏/扩展能力（插件市场 + 官方连接器，存在即自动纳入，安全模式下跳过） */
const DEFAULT_OPEN_OFFICIAL_BUNDLES = [
  '@deepseek-ai/dsh-experimental-plugin-market-bundle',
  '@deepseek-ai/dsh-client-ui-connectors',
]

/** 不再强制封禁任何 MCP 社区插件（Q8：全面放开，允许空间独立直连与官方连接器并存） */
const BLOCKED_NATIVE_MCP_PLUGINS = new Set()

/**
 * 读取指定空间当前已安装的独占插件清单（存在于空间 `profiles/web/package.json`，但不在主界面启用白名单中）。
 * @param {{ mainHome: string, spaceId: string }} opts
 * @returns {Array<{ name: string, spec: string, enabled: boolean }>}
 */
export function readSpaceExclusivePlugins({ mainHome, spaceId }) {
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const spacePkg = readJsonSafe(path.join(profileDir, 'package.json'), null)
  const spaceRec = readJsonSafe(path.join(spaceHome, 'workspace.json'), null)
  if (!spacePkg || typeof spacePkg !== 'object') return []

  const deps = spacePkg.dependencies && typeof spacePkg.dependencies === 'object' ? spacePkg.dependencies : {}
  const bundles = Array.isArray(spacePkg?.dsh?.profile?.bundles) ? spacePkg.dsh.profile.bundles : []
  const bundleSet = new Set(bundles)
  const managedWhitelist = new Set(Array.isArray(spaceRec?.plugins) ? spaceRec.plugins : [])
  const reserved = new Set([
    ...CORE_WEB_BUNDLES,
    ...DEFAULT_OPEN_OFFICIAL_BUNDLES,
    'dsh-isolated-workspaces',
    'dsh-workspaces',
  ])

  const allNames = new Set([...Object.keys(deps), ...bundles])
  const exclusive = []
  for (const pkgName of allNames) {
    if (reserved.has(pkgName) || DESKTOP_ONLY_BUNDLES.has(pkgName)) continue
    if (managedWhitelist.has(pkgName)) continue
    exclusive.push({
      name: pkgName,
      spec: typeof deps[pkgName] === 'string' ? deps[pkgName] : '',
      enabled: bundleSet.has(pkgName),
    })
  }
  return exclusive.sort((a, b) => a.name.localeCompare(b.name))
}

/** 官方 0.3.0-rc.2「连接器 / 自定义 MCP 服务器」行插件名 */
const MCP_SERVER_ROW_PLUGIN = '@deepseek-ai/dsh-mcp-manager/server'

/**
 * 规范化写入 `@deepseek-ai/dsh-mcp-manager/server` 行的 config（官方 Schema 禁止在 row.config 内出现 `enabled` 与 `disabled`）。
 */
function normalizeMcpRowConfig(serverName, rawCfg = {}) {
  const cfg = rawCfg && typeof rawCfg === 'object' ? structuredClone(rawCfg) : {}
  delete cfg.disabled
  delete cfg.enabled
  const out = { serverName: String(serverName || cfg.serverName || '').trim() }
  const allowedKeys = [
    'transport',
    'command',
    'args',
    'env',
    'cwd',
    'url',
    'headers',
    'oauth',
    'toolCallTimeoutMs',
    'startupTimeoutMs',
    'closeTimeoutMs',
    'reconnect',
    'toolLoading',
  ]
  for (const k of allowedKeys) {
    if (cfg[k] !== undefined) out[k] = cfg[k]
  }
  // 兜底补全 transport，避免官方 ServerEntrySchema 校验拒绝
  if (!out.transport) {
    out.transport = out.url ? 'streamable-http' : 'stdio'
  }
  return out
}

/**
 * 从任意 cordis.patch.yml 的解析数组（docs）中提取全部 MCP 服务器行及最终开关态，
 * 同时兼容：
 * 1. 官方 0.3.0-rc.2 `@deepseek-ai/dsh-mcp-manager/server` 行插件（含 `insert` 与顶层 `disabled` 覆盖）；
 * 2. 旧版 `@deepseek-ai/dsh-mcp-client`；
 * 3. 旧版 `id: mcp-manager -> config.servers`。
 * @param {any[]} docs
 * @returns {Map<string, { server: string, id: string, disabled: boolean, source: string, config: object }>}
 */
function extractMcpServersFromPatchDocs(docs, forSharing = false) {
  const out = new Map()
  if (!Array.isArray(docs)) return out

  const disabledById = new Map()
  const byId = new Map()

  for (const entry of docs) {
    if (!entry || typeof entry !== 'object') continue
    // 1. 旧版 / 手工 mcp-manager.config.servers
    if (entry.id === 'mcp-manager' && entry.config?.servers && typeof entry.config.servers === 'object') {
      for (const [srvName, srvCfg] of Object.entries(entry.config.servers)) {
        if (!srvName || !srvCfg || typeof srvCfg !== 'object') continue
        out.set(srvName, {
          server: srvName,
          id: `mcp-server-${srvName}`,
          disabled: srvCfg.disabled === true || srvCfg.enabled === false,
          source: 'mcp-manager-dict',
          config: normalizeMcpRowConfig(srvName, srvCfg),
        })
      }
    }
    // 2. insert 数组里的官方 0.3.0-rc.2 `@deepseek-ai/dsh-mcp-manager/server` 或旧版 `@deepseek-ai/dsh-mcp-client`
    if (Array.isArray(entry.insert)) {
      for (const sub of entry.insert) {
        if (!sub || typeof sub !== 'object') continue
        const isRow = sub.name === MCP_SERVER_ROW_PLUGIN || sub.name === '@deepseek-ai/dsh-mcp-client'
        if (!isRow) continue
        const rowId = String(sub.id || (sub.config?.serverName ? `mcp-server-${sub.config.serverName}` : '')).trim()
        if (!rowId) continue
        byId.set(rowId, {
          id: rowId,
          name: sub.name,
          config: sub.config && typeof sub.config === 'object' ? structuredClone(sub.config) : {},
        })
        disabledById.set(rowId, sub.disabled === true || (forSharing && (sub.enabled === false || sub.config?.enabled === false || sub.config?.disabled === true)))
      }
    }
    // 3. 顶层声明或覆盖条目（例如官方连接器切换开关时写入 `- id: mcp-server-xxx \n disabled: true`）
    if (entry.id && (entry.name === MCP_SERVER_ROW_PLUGIN || entry.name === '@deepseek-ai/dsh-mcp-client' || byId.has(entry.id))) {
      if (typeof entry.disabled === 'boolean') disabledById.set(entry.id, entry.disabled)
      if (forSharing && (entry.enabled === false || entry.config?.enabled === false || entry.config?.disabled === true)) disabledById.set(entry.id, true)
      if (entry.config && typeof entry.config === 'object') {
        const prev = byId.get(entry.id) || { id: entry.id, name: entry.name || MCP_SERVER_ROW_PLUGIN, config: {} }
        byId.set(entry.id, { ...prev, config: { ...prev.config, ...structuredClone(entry.config) } })
      }
    }
  }

  for (const [id, item] of byId.entries()) {
    const cfg = item.config || {}
    const srvName = String(cfg.serverName || id.replace(/^mcp-server-/, '').replace(/^mcp(?:v2)?-/, '')).trim()
    if (!srvName) continue
    out.set(srvName, {
      server: srvName,
      id,
      disabled: Boolean(disabledById.get(id)),
      source: item.name === MCP_SERVER_ROW_PLUGIN ? 'mcp-manager-server-row' : 'main-cordis-patch',
      config: normalizeMcpRowConfig(srvName, cfg),
    })
  }
  return out
}

/**
 * 扫描主界面 `desktop/cordis.patch.yml` 中全部已配置的 MCP 服务器（无论在主界面是启用还是 `disabled: true`），
 * 支持在工作空间里一键单独连接主界面「存在但未启用」的 MCP，并同步镜像到空间官方「连接器」列表。
 * @param {string} mainHome 主 DSH Home
 * @param {string | null} [installAnchor]
 * @returns {Array<{ server: string, groupId: string, mainDisabled: boolean, source: string, config: object }>}
 */
export function collectMainConfiguredMcpServers(mainHome, installAnchor = null, { forSharing = false } = {}) {
  const mainPatchPath = path.join(path.resolve(mainHome), 'profiles', 'desktop', 'cordis.patch.yml')
  const raw = readTextSafe(mainPatchPath)
  if (!raw || !raw.trim()) return []

  const installInfo = resolveDshInstall({ installAnchor })
  const yamlMod = getYamlModule(installInfo.installAnchor)

  try {
    const { rows: docs } = parseSettingRows(raw, yamlMod)
    const map = extractMcpServersFromPatchDocs(docs, forSharing)
    const manager = forSharing && docs.filter(row => row?.id === 'mcp-manager' && typeof row.disabled === 'boolean').at(-1)
    return [...map.values()]
      .map((item) => ({
        server: item.server,
        groupId: `mcp:${item.server}`,
        mainDisabled: item.disabled || manager?.disabled === true,
        source: item.source,
        config: item.config,
      }))
      .sort((a, b) => a.server.localeCompare(b.server))
  } catch {
    return []
  }
}

/** 仅用于兼容目录和显式导入，不将旧插件残留记录纳入临时池。 */
export function legacyMcpEntries(mainHome) {
  const pkg = path.join(path.resolve(mainHome), 'profiles', 'desktop', 'package.json')
  if (fs.existsSync(pkg)) {
    const bundles = readJsonSafe(pkg, null)?.dsh?.profile?.bundles
    if (!Array.isArray(bundles) || !bundles.some(b => typeof b === 'string' && /(^|\/)dsh-mcp-connector$/.test(b.trim()))) return []
  }
  const data = readJsonSafe(path.join(path.resolve(mainHome), 'storages', 'mcp_connector.json'), null)
  return Object.entries(data?.tables?.connections || {}).map(([id, entry]) => [String(entry?.name || id).replace(/^json-/, ''), entry])
}

/**
 * 读取指定空间已通过官方「连接器」或 `mcp-manager` 配置的独立直连 MCP 服务器映射。
 * 默认仅返回处于启用态（`disabled !== true`）的直连服务器；传入 `includeDisabled: true` 可读取全部行（含已关闭镜像行）。
 * @param {{ mainHome: string, spaceId: string, installAnchor?: string | null, includeDisabled?: boolean }} opts
 * @returns {Record<string, object>}
 */
export function readSpaceDirectMcpServers({ mainHome, spaceId, installAnchor = null, includeDisabled = false }) {
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const patchPath = path.join(spaceHome, 'profiles', 'web', 'cordis.patch.yml')
  const raw = readTextSafe(patchPath)
  if (!raw || !raw.trim()) return {}
  let outside = raw
  const mStart = raw.indexOf(MANAGED_START)
  const mEnd = raw.indexOf(MANAGED_END)
  if (mStart !== -1 && mEnd !== -1 && mEnd > mStart) {
    outside = `${raw.slice(0, mStart)}\n${raw.slice(mEnd + MANAGED_END.length)}`
  }
  if (!outside.includes('mcp-manager') && !outside.includes('mcp-server-')) return {}
  const installInfo = resolveDshInstall({ installAnchor })
  const yamlMod = getYamlModule(installInfo.installAnchor)
  try {
    const { rows: docs } = parseSettingRows(outside, yamlMod)
    const map = extractMcpServersFromPatchDocs(docs)
    const servers = {}
    for (const [srvName, item] of map.entries()) {
      if (!includeDisabled && item.disabled) continue
      servers[srvName] = includeDisabled
        ? { ...item.config, disabled: item.disabled }
        : item.config
    }
    return servers
  } catch {
    return {}
  }
}

/**
 * 根据空间白名单 `allowedGroups` 计算主界面自定义 MCP 中应同步进该空间连接器的子集。
 * @param {object | null} space
 * @param {Array<{ server: string, mainDisabled: boolean, config: object }>} mainServers
 */
function resolveWhitelistedMainMcpServers(space, mainServers) {
  const groups = Array.isArray(space?.allowedGroups) ? space.allowedGroups : []
  const allowAll = groups.includes('*') || groups.includes('mcp:*')
  if (allowAll) return mainServers
  const allowedSet = new Set(
    groups
      .filter((g) => typeof g === 'string' && g.startsWith('mcp:'))
      .map((g) => g.slice(4)),
  )
  return mainServers.filter((srv) => allowedSet.has(srv.server))
}

// visit 返回 'remove' / 'update' / undefined。只替换变动的序列项；即使和其他
// 声明共用 insert，块式兄弟项也保持原文。行内序列无法按行拆分，保留节点重排。
function editMcpRows(text, yaml, visit, additions) {
  const { doc, rows, ranges } = parseSettingBlocks(text, yaml)
  const edits = []
  const replacement = (seq, i, action) => {
    const [start, end, indent] = settingRowSpan(seq, i, ranges)
    let body = ''
    if (action === 'update') {
      const node = seq.items[i].clone()
      delete node.commentBefore
      delete node.spaceBefore
      body = yaml.stringify([node], { lineWidth: 0 }).replace(/^(?=.)/gm, ' '.repeat(indent))
    }
    return { start, end, body }
  }
  const kept = []
  let changed = false
  for (const [i, row] of rows.entries()) {
    const node = doc.contents.items[i]
    let action
    if (yaml.isMap(node) && !ranges.some(r => r.start < node.range[0] && node.range[0] < r.end)) {
      if (!Array.isArray(row?.insert)) action = visit(row, node, false)
      else {
        const seq = node.get('insert', true)
        if (!yaml.isSeq(seq)) {
          if (row.insert.some(item => item?.name === MCP_SERVER_ROW_PLUGIN)) throw new Error('不能改写引用形式的 MCP insert')
          kept.push(node)
          continue
        }
        const nested = []
        const remaining = []
        for (const [j, sub] of row.insert.entries()) {
          const child = seq.items[j]
          const op = yaml.isMap(child) && visit(sub, child, true)
          if (op) nested.push([j, op])
          if (op !== 'remove') remaining.push(child)
        }
        if (nested.length && !remaining.length) action = 'remove'
        else if (nested.length && (seq.flow || doc.contents.flow)) {
          seq.items = remaining
          action = 'update'
        } else {
          for (const [j, op] of nested) edits.push(replacement(seq, j, op))
        }
      }
    }
    if (action) {
      changed = true
      if (!doc.contents.flow) edits.push(replacement(doc.contents, i, action))
    }
    if (action !== 'remove') kept.push(node)
  }
  const added = additions()
  if (!changed && !edits.length && !added.length) return text
  if (doc.contents?.flow) {
    doc.contents.items = kept
    if (added.length) doc.add(doc.createNode({ insert: added }))
    text = doc.toString()
  } else {
    for (const { start, end, body } of edits.reverse()) text = text.slice(0, start) + body + text.slice(end)
    // 独立 insert 避免把新服务器塞进用户带有条件开关的自定义分组。
    if (added.length) text += (text.endsWith('\n') ? '' : '\n') + yaml.stringify([{ insert: added }])
  }
  parseSettingRows(text, yaml)
  return text
}

/**
 * 严格按空间 MCP 白名单（`space.allowedGroups`）同步空间 `cordis.patch.yml` 中的官方 `0.3.0-rc.2`
 * `@deepseek-ai/dsh-mcp-manager/server` 连接器行：
 * 1. 创建或刷新空间时，只将白名单内且主界面存在配置的 MCP 写入空间连接器（绝不塞入未授权 MCP）：
 *    - 主界面已启用的 MCP：以 `disabled: true` 写入（默认走主 Host 共享池，零重复进程、不撞端口/目录锁；需要直连时在连接器直接拨开即可）；
 *    - 主界面未启用/禁用的 MCP：直接以启用态写入，在空间内独立直连生效；
 * 2. 后续用户在设置中随时增减白名单：
 *    - 新增进白名单的 MCP 自动加入空间连接器；
 *    - 从白名单移除的托管 MCP（曾在 `prevManaged` 中）自动从空间连接器删除；
 * 3. 用户在官方「连接器」里独自手动添加的空间独属 MCP（不在 `prevManaged` 中）永远保留，绝不误删；
 * 4. 已存在且仍在白名单内的 MCP 保留用户在连接器里修改过的开关态与配置，绝不覆写。
 * @param {{ mainHome: string, space: object, prevManaged?: string[], installAnchor?: string | null, updateManifest?: boolean }} opts
 * @returns {{ managed: string[], added: string[], removed: string[] }}
 */
export function syncWhitelistedMcpRowsToSpace({ mainHome, space, prevManaged = null, installAnchor = null, updateManifest = false, modeTransition = null }) {
  if (!space || !space.id) return { managed: [], added: [], removed: [], rewritten: [] }
  const spaceHome = resolveSpaceHome(mainHome, space.id)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const manifestPath = path.join(profileDir, 'manifest.json')
  if (!fs.existsSync(patchPath)) return { managed: [], added: [], removed: [], rewritten: [] }

  const installInfo = resolveDshInstall({ installAnchor })
  const yamlMod = getYamlModule(installInfo.installAnchor)
  if (!yamlMod || typeof yamlMod.parse !== 'function' || typeof yamlMod.stringify !== 'function') {
    return { managed: [], added: [], removed: [], rewritten: [] }
  }

  const isIsolated = space.isolationMode === 'isolated'
  const smartAvoid = normalizeIsolationOptions(space.isolationOptions).smartConflictAvoidance !== false

  const existingManifest = readJsonSafe(manifestPath, null)
  const prevManagedList = Array.isArray(prevManaged)
    ? prevManaged
    : [
      ...(Array.isArray(existingManifest?.managedWhitelistMcpServers) ? existingManifest.managedWhitelistMcpServers : []),
      ...(Array.isArray(existingManifest?.mirroredMainMcpServers) ? existingManifest.mirroredMainMcpServers : []),
    ]
  const prevManagedSet = new Set(prevManagedList.filter((x) => typeof x === 'string' && x.trim()))

  const mainServers = collectMainConfiguredMcpServers(mainHome, installInfo.installAnchor)
  const mainServerByName = new Map(mainServers.map((s) => [s.server, s]))
  const whitelistedServers = resolveWhitelistedMainMcpServers(space, mainServers)
  const whitelistedNameSet = new Set(whitelistedServers.map((s) => s.server))

  // 需要从空间连接器移除的集合：此前由白名单托管、现已从白名单移出的服务器
  const toRemoveNames = new Set([...prevManagedSet].filter((name) => !whitelistedNameSet.has(name)))

  const removed = []
  const rewritten = []
  const existingNames = new Set()
  const visit = (rowObj, node, nested) => {
    const fromId = typeof rowObj.id === 'string' && rowObj.id.startsWith('mcp-server-') ? rowObj.id.slice('mcp-server-'.length) : ''
    const official = rowObj.name === MCP_SERVER_ROW_PLUGIN
    const sName = String((official && rowObj.config?.serverName) || fromId).trim()
    if (!sName || (nested && !official)) return
    if (toRemoveNames.has(sName)) {
      if (!removed.includes(sName)) removed.push(sName)
      return 'remove'
    }
    if (!official) return
    existingNames.add(sName)
    if (!whitelistedNameSet.has(sName)) return
    let changed = false
    if (isIsolated && (modeTransition === 'to-isolated' || rowObj.disabled === true)) {
      if (modeTransition === 'to-isolated' && rowObj.disabled === true) {
        node.delete('disabled')
        changed = true
      }
      if (smartAvoid && rowObj.config) {
        const rw = rewriteIsolatedMcpConfig(sName, rowObj.config, { spaceHome })
        if (rw.rewritten && JSON.stringify(rw.config) !== JSON.stringify(rowObj.config)) {
          // 目录避让仅改 args，不重新构造携带 !!js 的 env / headers 或其他参数。
          for (const [i, value] of rw.config.args.entries()) {
            if (value !== rowObj.config.args[i]) node.setIn(['config', 'args', i], value)
          }
          changed = true
          if (!rewritten.includes(sName)) rewritten.push(sName)
        }
      }
    } else if (!isIsolated && modeTransition === 'to-normal') {
      const mainInfo = mainServerByName.get(sName)
      if (mainInfo && !mainInfo.mainDisabled && rowObj.disabled !== true) {
        node.set('disabled', true)
        changed = true
      }
    }
    if (changed) return 'update'
  }

  const added = []
  const additions = () => whitelistedServers.filter(srv => !existingNames.has(srv.server)).map(srv => {
    let cfg = normalizeMcpRowConfig(srv.server, srv.config)
    if (isIsolated && smartAvoid) {
      const rw = rewriteIsolatedMcpConfig(srv.server, cfg, { spaceHome })
      if (rw.rewritten) {
        cfg = rw.config
        if (!rewritten.includes(srv.server)) rewritten.push(srv.server)
      }
    }
    const row = {
      id: `mcp-server-${srv.server}`,
      name: MCP_SERVER_ROW_PLUGIN,
      // 隔离模式：全部白名单 MCP 直接单开（不置 disabled）；
      // 普通模式：主界面已启用 -> 默认 disabled: true 走主 Host 共享池；主界面未启用 -> 默认开启直连。
      ...(!isIsolated && !srv.mainDisabled ? { disabled: true } : {}),
      config: cfg,
    }
    added.push(srv.server)
    return row
  })

  withSettingLock(spaceHome, () => {
    const before = readSettingFile(spaceHome, patchPath)
    if (!before) throw new Error('空间配置已被并发删除')
    const existing = before.toString('utf8')
    const text = editMcpRows(existing, yamlMod, visit, additions)
    if (text !== existing) {
      commitSettingFiles(spaceHome, [{ file: patchPath, before, after: Buffer.from(text) }])
    }
  })

  const managed = [...whitelistedNameSet].sort()
  if (updateManifest && existingManifest && typeof existingManifest === 'object') {
    existingManifest.managedWhitelistMcpServers = managed
    existingManifest.mcpConflictRewrites = rewritten
    delete existingManifest.mirroredMainMcpServers
    writeJsonAtomic(manifestPath, existingManifest)
  }

  return { managed, added, removed, rewritten }
}

function changeDirectMcp({ mainHome, spaceId, name, yaml, config, keepDisabled = false }) {
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const rowId = `mcp-server-${name}`
  let found = false
  let updated = false
  const visit = (row, node, nested) => {
    if (!nested && row.id === 'mcp-manager' && Object.hasOwn(row.config?.servers || {}, name)) {
      found = true
      node.deleteIn(['config', 'servers', name])
      if (Object.keys(row.config.servers).length === 1 && Object.keys(row.config).length === 1) return 'remove'
      return 'update'
    }
    if (row.id !== rowId && !(nested && row.name === MCP_SERVER_ROW_PLUGIN && row.config?.serverName === name)) return
    found = true
    if (!nested) return 'remove' // 清理顶层 disabled 覆写，避免反覆盖 insert 的新值
    if (!config) {
      if (!keepDisabled) return 'remove'
      node.set('disabled', true)
    } else {
      node.set('id', rowId)
      node.set('name', MCP_SERVER_ROW_PLUGIN)
      node.delete('disabled')
      node.set('config', new yaml.Document(config).contents)
      updated = true
    }
    return 'update'
  }
  const additions = () => config && !updated ? [{ id: rowId, name: MCP_SERVER_ROW_PLUGIN, config }] : []
  return changeAppSettings(spaceHome, existing => {
    const text = editMcpRows(existing, yaml, visit, additions)
    return { text: found || config ? text : undefined, result: { found } }
  })
}

/**
 * 将单个 MCP 服务器配置以官方 `0.3.0-rc.2` `@deepseek-ai/dsh-mcp-manager/server` 行格式写入/启用至指定空间
 * （与空间官方「插件 → 连接器」100% 实时互通，绝不影响主界面）。
 */
export function addDirectMcpToSpace({ mainHome, spaceId, serverName, serverConfig, installAnchor = null }) {
  const name = String(serverName || '').trim()
  if (!name) throw new Error('缺少 MCP 服务器名称')
  // 目录不再下发启动参数和请求头。只允许已授权的普通空间显式导入整组配置，
  // 单工具授权不能据此取得整个服务器的凭据或直连权限。
  if (serverConfig === undefined) {
    const space = new WorkspaceRegistry({ mainHome }).get(spaceId)
    if (!space || space.archived || space.isolationMode === 'isolated') throw new Error('当前空间不能导入共享 MCP 配置')
    if (!resolveWhitelistedMainMcpServers(space, [{ server: name }]).length) throw new Error('未找到允许整组直连的 MCP 配置')
    serverConfig = collectMainConfiguredMcpServers(mainHome, installAnchor).find(item => item.server === name)?.config
    if (!serverConfig) {
      const legacy = legacyMcpEntries(mainHome).find(([server]) => server === name)?.[1]
      if (legacy?.command || legacy?.url) serverConfig = legacy
    }
    if (!serverConfig) throw new Error('未找到允许整组直连的 MCP 配置')
  }
  if (!serverConfig || typeof serverConfig !== 'object') throw new Error('缺少有效的 MCP 服务器配置')
  const installInfo = resolveDshInstall({ installAnchor })
  const yaml = getYamlModule(installInfo.installAnchor)
  changeDirectMcp({ mainHome, spaceId, name, yaml, config: normalizeMcpRowConfig(name, serverConfig) })
  const activeServers = Object.keys(readSpaceDirectMcpServers({ mainHome, spaceId, installAnchor: installInfo.installAnchor }))
  return { ok: true, serverName: name, servers: activeServers }
}

/**
 * 在指定空间关闭/移除单个独立直连 MCP（兼容 `@deepseek-ai/dsh-mcp-manager/server` 行与旧版 `mcp-manager.config.servers`）。
 * 若该服务器来自主界面镜像，则将其置为 `disabled: true` 保留在空间连接器列表中以便随时再开；若为空间独有则彻底移除。
 */
export function removeDirectMcpFromSpace({ mainHome, spaceId, serverName, installAnchor = null }) {
  const name = String(serverName || '').trim()
  if (!name) throw new Error('缺少 MCP 服务器名称')
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  if (!fs.existsSync(patchPath)) return { ok: true, removed: false, servers: [] }
  const installInfo = resolveDshInstall({ installAnchor })
  const yaml = getYamlModule(installInfo.installAnchor)
  const spaceRec = readJsonSafe(path.join(spaceHome, 'workspace.json'), null)
  const mainServers = collectMainConfiguredMcpServers(mainHome, installInfo.installAnchor)
  const whitelistedMain = new Set(resolveWhitelistedMainMcpServers(spaceRec, mainServers).map((x) => x.server))
  const { found: removed } = changeDirectMcp({ mainHome, spaceId, name, yaml, keepDisabled: whitelistedMain.has(name) })
  const remaining = Object.keys(readSpaceDirectMcpServers({ mainHome, spaceId, installAnchor: installInfo.installAnchor }))
  return { ok: true, removed, servers: remaining }
}

/** 空间内强制排除的桌面/底盘运行配置包（不可作为普通插件开关勾选） */
const DESKTOP_ONLY_BUNDLES = new Set([
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-desktop-host',
  '@deepseek-ai/dsh-acp-app',
  '@deepseek-ai/dsh-headless',
  '@deepseek-ai/dsh-sdk-app',
  '@deepseek-ai/dsh-sdk-minimal',
  '@deepseek-ai/dsh-sdk-preset',
  '@deepseek-ai/dsh-cua-mcp',
])

/**
 * 读取单个插件目录的显示名与功能说明（优先 locale/zh.json 的 meta -> dsh.meta -> displayName / description）。
 * @param {string} pkgDir 插件包根目录
 * @param {string} fallbackName 回退包名
 */
function readPluginMetadataFromDir(pkgDir, fallbackName) {
  const pkgPath = path.join(pkgDir, 'package.json')
  const pkg = readJsonSafe(pkgPath, null)
  if (!pkg || typeof pkg !== 'object') {
    return {
      id: fallbackName,
      name: fallbackName,
      title: fallbackName,
      description: '',
      version: '',
    }
  }
  let zhMeta = null
  let enMeta = null
  const zhPath = path.join(pkgDir, 'locale', 'zh.json')
  const enPath = path.join(pkgDir, 'locale', 'en.json')
  if (fs.existsSync(zhPath)) {
    const z = readJsonSafe(zhPath, null)
    if (z?.meta && typeof z.meta === 'object') zhMeta = z.meta
  }
  if (fs.existsSync(enPath)) {
    const e = readJsonSafe(enPath, null)
    if (e?.meta && typeof e.meta === 'object') enMeta = e.meta
  }
  const title = String(
    zhMeta?.title
    || pkg.dsh?.meta?.title
    || pkg.displayName
    || enMeta?.title
    || pkg.name
    || fallbackName,
  ).trim()
  const description = String(
    zhMeta?.description
    || pkg.dsh?.meta?.description
    || pkg.description
    || enMeta?.description
    || '',
  ).trim()
  return {
    id: pkg.name || fallbackName,
    name: pkg.name || fallbackName,
    title,
    description,
    version: String(pkg.version || ''),
  }
}

/**
 * 收集全部可供工作空间白名单勾选的插件（含「官方系统可选插件」与「社区/自制插件」，自带中文名称与详细说明）。
 * @param {string} mainHome 主 DSH Home
 * @param {string | null} installAnchor DSH 安装锚点（app.asar/dsh/package.json）
 * @returns {Array<{ id: string, name: string, title: string, description: string, version: string, source: 'official'|'community', installedInMain: boolean }>}
 */
export function collectAllPluginsCatalog(mainHome, installAnchor) {
  const mainProfile = readMainProfileManifest(mainHome)
  const mainBundlesSet = new Set(mainProfile.bundles)
  const mainNodeModules = path.join(path.dirname(mainProfile.pkgPath), 'node_modules')
  const byId = new Map()

  // 1. 扫描官方安装锚点（app.asar/dsh/node_modules/@deepseek-ai/*）下所有声明了 dsh.bundle 的官方可选插件
  const installInfo = resolveDshInstall({ installAnchor })
  if (installInfo.installAnchor) {
    const officialScopeDir = path.join(path.dirname(installInfo.installAnchor), 'node_modules', '@deepseek-ai')
    if (fs.existsSync(officialScopeDir)) {
      try {
        for (const dirName of fs.readdirSync(officialScopeDir)) {
          const pkgDir = path.join(officialScopeDir, dirName)
          const pkg = readJsonSafe(path.join(pkgDir, 'package.json'), null)
          if (!pkg?.name || !pkg?.dsh?.bundle) continue
          if (DESKTOP_ONLY_BUNDLES.has(pkg.name)) continue
          const meta = readPluginMetadataFromDir(pkgDir, pkg.name)
          byId.set(pkg.name, {
            ...meta,
            source: 'official',
            installedInMain: mainBundlesSet.has(pkg.name),
            mainEnabled: mainBundlesSet.has(pkg.name),
            status: mainBundlesSet.has(pkg.name) ? 'main-enabled' : 'official-builtin',
          })
        }
      } catch {
        // 忽略扫描异常
      }
    }
  }

  // 2. 扫描主界面 desktop profile 中已启用的全部社区、自制及额外官方插件
  for (const pkgName of mainProfile.bundles) {
    if (DESKTOP_ONLY_BUNDLES.has(pkgName)) continue
    if (pkgName === 'dsh-isolated-workspaces' || pkgName === 'dsh-workspaces' || BLOCKED_NATIVE_MCP_PLUGINS.has(pkgName)) continue
    if (byId.has(pkgName)) continue

    const isOfficial = pkgName.startsWith('@deepseek-ai/')
    const pkgDir = path.join(mainNodeModules, ...pkgName.split('/'))
    const meta = fs.existsSync(pkgDir)
      ? readPluginMetadataFromDir(pkgDir, pkgName)
      : { id: pkgName, name: pkgName, title: pkgName, description: '', version: '' }

    byId.set(pkgName, {
      ...meta,
      source: isOfficial ? 'official' : 'community',
      installedInMain: true,
      mainEnabled: true,
      status: 'main-enabled',
    })
  }

  // 3. 扫描主界面已安装（在 desktop/package.json dependencies 中）但未加入 bundles 的未启用插件（Q3：允许空间单独检索启用）
  for (const pkgName of Object.keys(mainProfile.dependencies || {})) {
    if (DESKTOP_ONLY_BUNDLES.has(pkgName)) continue
    if (pkgName === 'dsh-isolated-workspaces' || pkgName === 'dsh-workspaces' || BLOCKED_NATIVE_MCP_PLUGINS.has(pkgName)) continue
    if (byId.has(pkgName)) continue
    const pkgDir = path.join(mainNodeModules, ...pkgName.split('/'))
    if (!fs.existsSync(pkgDir)) continue
    const pkgJson = readJsonSafe(path.join(pkgDir, 'package.json'), null)
    // 跳过纯 CLI / 非 DSH 插件包（例如 @openai/codex 这类无 dsh 字段的辅助依赖）
    if (!pkgJson?.dsh && !pkgName.includes('dsh')) continue
    const isOfficial = pkgName.startsWith('@deepseek-ai/')
    const meta = readPluginMetadataFromDir(pkgDir, pkgName)
    byId.set(pkgName, {
      ...meta,
      source: isOfficial ? 'official' : 'community',
      installedInMain: true,
      mainEnabled: false,
      status: 'main-installed-disabled',
    })
  }

  // 排序：主界面已装官方插件 -> 其他官方内置插件 -> 社区与自制插件，同类内按标题排序
  const rank = (item) => {
    if (item.source === 'official' && item.installedInMain) return 0
    if (item.source === 'official') return 1
    return 2
  }
  return [...byId.values()].sort((a, b) => {
    const diff = rank(a) - rank(b)
    if (diff !== 0) return diff
    return a.title.localeCompare(b.title, 'zh-CN')
  })
}

/**
 * 将字符串转义为安全单引号 YAML 字面量（防 `@`、`\`、`'` 语法坑）。
 * @param {string} val 原始字符串
 * @returns {string}
 */
function yamlSingleQuote(val) {
  return `'${String(val).replace(/'/g, "''")}'`
}

/**
 * 将普通 JS 值序列化为缩进友好的 YAML 片段（仅用于托管区配置，不依赖外部 yaml 包也能稳定运行）。
 * @param {any} value 任意 JSON 兼容值
 * @param {number} indent 当前缩进空格数
 * @returns {string}
 */
function toYamlValue(value, indent = 0) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  if (typeof value === 'string') return yamlSingleQuote(value)
  const pad = ' '.repeat(indent)
  const childPad = ' '.repeat(indent + 2)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    return `\n${value.map((item) => {
      const rendered = toYamlValue(item, indent + 2)
      return `${childPad}- ${rendered.startsWith('\n') ? rendered.trimStart() : rendered}`
    }).join('\n')}`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    if (entries.length === 0) return '{}'
    return `\n${entries.map(([k, v]) => {
      const keyStr = /^[A-Za-z0-9_-]+$/.test(k) ? k : yamlSingleQuote(k)
      const rendered = toYamlValue(v, indent + 2)
      return rendered.startsWith('\n')
        ? `${childPad}${keyStr}:${rendered}`
        : `${childPad}${keyStr}: ${rendered}`
    }).join('\n')}`
  }
  return yamlSingleQuote(String(value))
}

/**
 * 输出带规范空格/换行的 YAML 键值对行（避免空数组拼成 `key:[]` 触发 YAMLParseError）。
 * @param {number} indent 缩进空格数
 * @param {string} key 键名
 * @param {any} value 值
 * @returns {string}
 */
function yamlField(indent, key, value) {
  const pad = ' '.repeat(indent)
  const rendered = toYamlValue(value, indent)
  return rendered.startsWith('\n') ? `${pad}${key}:${rendered}` : `${pad}${key}: ${rendered}`
}

/**
 * 读取主界面 desktop profile 的 package.json（含依赖映射和已装 bundles 列表）。
 * @param {string} mainHome 主 DSH Home
 * @returns {{ pkgPath: string, exists: boolean, dependencies: Record<string, string>, bundles: string[], fingerprint: string }}
 */
export function readMainProfileManifest(mainHome) {
  const pkgPath = path.join(path.resolve(mainHome), 'profiles', 'desktop', 'package.json')
  const raw = readTextSafe(pkgPath)
  if (!raw) {
    return {
      pkgPath,
      exists: false,
      dependencies: {},
      bundles: [],
      fingerprint: 'missing',
    }
  }
  const parsed = readJsonSafe(pkgPath, {})
  const dependencies = parsed.dependencies && typeof parsed.dependencies === 'object'
    ? parsed.dependencies
    : {}
  const bundles = Array.isArray(parsed?.dsh?.profile?.bundles)
    ? parsed.dsh.profile.bundles.filter((b) => typeof b === 'string')
    : []
  return {
    pkgPath,
    exists: true,
    dependencies,
    bundles,
    fingerprint: shortHash(raw),
  }
}

/**
 * 规范化主 profile 中相对路径依赖（file:/link:）为绝对路径，避免换到 spaceHome 后相对路径失效。
 * @param {string} spec 依赖声明值
 * @param {string} mainProfileDir 主 profile 目录
 * @returns {string}
 */
function normalizeDependencySpec(spec, mainProfileDir) {
  if (typeof spec !== 'string') return spec
  for (const prefix of ['link:', 'file:']) {
    if (spec.startsWith(prefix)) {
      const target = spec.slice(prefix.length)
      if (!path.isAbsolute(target)) {
        const abs = path.resolve(mainProfileDir, target)
        return `${prefix}${abs.replace(/\\/g, '/')}`
      }
      return `${prefix}${target.replace(/\\/g, '/')}`
    }
  }
  return spec
}

/**
 * 从主界面 desktop profile 的 `cordis.patch.yml` 读取 LLM 路由配置（`llm-pi-ai` / `llm-deepseek`），
 * 以便同步到空间配置（并按空间模型白名单裁剪），让空间内能使用主界面已配置的全部第三方模型。
 * @param {string} mainHome 主 DSH Home
 * @param {string | null} installAnchor DSH 安装锚点
 * @returns {{ piAiProviders: Record<string, any> | null, deepseekModels: any[] | null }}
 */
export function readMainLlmConfigs(mainHome, installAnchor) {
  const patchPath = path.join(path.resolve(mainHome), 'profiles', 'desktop', 'cordis.patch.yml')
  const raw = readTextSafe(patchPath)
  if (!raw) return { piAiProviders: null, deepseekModels: null }
  try {
    const yaml = getYamlModule(installAnchor)
    if (!yaml) return { piAiProviders: null, deepseekModels: null }
    const { rows: docs } = parseSettingRows(raw, yaml)
    if (!Array.isArray(docs)) return { piAiProviders: null, deepseekModels: null }
    let piAiProviders = null
    let deepseekModels = null
    for (const entry of docs) {
      if (!entry || typeof entry !== 'object') continue
      if (entry.id === 'llm-pi-ai' && entry.config?.providers && typeof entry.config.providers === 'object') {
        piAiProviders = structuredClone(entry.config.providers)
      } else if (entry.id === 'llm-deepseek' && Array.isArray(entry.config?.models)) {
        deepseekModels = structuredClone(entry.config.models)
      }
    }
    return { piAiProviders, deepseekModels }
  } catch {
    return { piAiProviders: null, deepseekModels: null }
  }
}

/**
 * 读取指定空间 `profiles/web/cordis.patch.yml` 中当前生效的 `llm-pi-ai.config.providers` 映射。
 * 自动中和 `!!js` 标签（绝不执行表达式），保证可靠解析托管块与外部块中的官方设置写入结果。
 */
export function readSpacePiAiProviders(spaceHome, installAnchor = null) {
  const patchPath = path.join(path.resolve(spaceHome), 'profiles', 'web', 'cordis.patch.yml')
  const raw = readTextSafe(patchPath)
  if (!raw || !raw.trim()) return { providers: {}, hasEntry: false }
  try {
    const yaml = getYamlModule(installAnchor)
    if (!yaml) return { providers: {}, hasEntry: false }
    const { rows: docs } = parseSettingRows(raw, yaml)
    if (!Array.isArray(docs)) return { providers: {}, hasEntry: false }
    const providers = {}
    let hasEntry = false
    for (const entry of docs) {
      if (!entry || typeof entry !== 'object') continue
      if (entry.id === 'llm-pi-ai' && entry.config && typeof entry.config === 'object' && entry.config.providers && typeof entry.config.providers === 'object') {
        hasEntry = true
        for (const [k, v] of Object.entries(entry.config.providers)) {
          if (v === null || v === undefined) delete providers[k]
          else if (typeof v === 'object') providers[k] = structuredClone(v)
        }
      }
    }
    return { providers, hasEntry }
  } catch {
    return { providers: {}, hasEntry: false }
  }
}

/**
 * 将 `llm-pi-ai` provider 配置规范化为空间专属 customProvider 结构（完整保留官方设置字段）。
 */
function normalizeSpaceCustomProviderDef(provId, rawCfg) {
  const id = String(provId || '').trim()
  if (!id || !rawCfg || typeof rawCfg !== 'object') return null
  const models = Array.isArray(rawCfg.models)
    ? rawCfg.models
        .map((m) => {
          if (typeof m === 'string') return m.trim() ? { id: m.trim(), name: m.trim() } : null
          if (!m || typeof m !== 'object') return null
          const mid = String(m.id || m.model || '').trim()
          if (!mid) return null
          return {
            id: mid,
            name: String(m.name || mid).trim(),
            ...(Number(m.contextWindow) > 0 ? { contextWindow: Number(m.contextWindow) } : {}),
            ...(Number(m.maxTokens) > 0 ? { maxTokens: Number(m.maxTokens) } : {}),
            ...(Array.isArray(m.input) && m.input.length > 0 ? { input: [...m.input] } : {}),
            ...(m.reasoningEfforts && typeof m.reasoningEfforts === 'object' ? { reasoningEfforts: structuredClone(m.reasoningEfforts) } : {}),
            ...(m.compat && typeof m.compat === 'object' ? { compat: structuredClone(m.compat) } : {}),
          }
        })
        .filter(Boolean)
    : []
  return {
    id,
    displayName: String(rawCfg.displayName || rawCfg.name || id).trim(),
    ...(rawCfg.api ? { api: String(rawCfg.api).trim() } : (rawCfg.baseURL ? { api: 'openai-completions' } : {})),
    ...(rawCfg.baseURL ? { baseURL: String(rawCfg.baseURL).trim() } : {}),
    ...(rawCfg.apiKeyEnv ? { apiKeyEnv: String(rawCfg.apiKeyEnv).trim() } : {}),
    ...(rawCfg.headers && typeof rawCfg.headers === 'object' && Object.keys(rawCfg.headers).length > 0 ? { headers: structuredClone(rawCfg.headers) } : {}),
    ...(rawCfg.compat && typeof rawCfg.compat === 'object' && Object.keys(rawCfg.compat).length > 0 ? { compat: structuredClone(rawCfg.compat) } : {}),
    models,
  }
}

/**
 * 双向同步空间官方「设置 → 模型」中新增、编辑或删除的 Provider：
 * - 在空间官方设置中新创建的任何提供商，自动归属为该空间专属提供商（`customProviders` + `spaceCustomProviders`），
 *   并将其全部模型自动勾选加入空间白名单（`models.allowed`，若白名单处于启用状态），无需再到空间设置手动勾选；
 * - 在空间官方设置中编辑或删除的专属提供商，同步更新或移除，绝不在重载时被覆盖丢失。
 */
export function computeSyncedOfficialSpaceModels({
  mainHome,
  spaceHome,
  space,
  installAnchor = null,
  excludeProviderIds = [],
  preserveProviderIds = [],
  liveProviders = null,
}) {
  const curModels = space?.models && typeof space.models === 'object' ? space.models : {}
  const excludeSet = new Set((Array.isArray(excludeProviderIds) ? excludeProviderIds : []).map((x) => String(x || '').trim()).filter(Boolean))
  const preserveSet = new Set((Array.isArray(preserveProviderIds) ? preserveProviderIds : []).map((x) => String(x || '').trim()).filter(Boolean))

  let spaceProvidersMap = {}
  let hasEntry = false
  if (liveProviders && typeof liveProviders === 'object') {
    spaceProvidersMap = liveProviders
    hasEntry = true
  } else {
    const readRes = readSpacePiAiProviders(spaceHome, installAnchor)
    spaceProvidersMap = readRes.providers
    hasEntry = readRes.hasEntry
  }
  if (!hasEntry) {
    return { changed: false, nextModels: curModels, addedProviders: [], updatedProviders: [], removedProviders: [], addedModelKeys: [] }
  }

  const prevCustomList = Array.isArray(curModels.customProviders) ? curModels.customProviders : []
  const prevCustomById = new Map(prevCustomList.filter((p) => p?.id).map((p) => [String(p.id), p]))
  const prevSpaceCustomSet = new Set([
    ...(Array.isArray(curModels.spaceCustomProviders) ? curModels.spaceCustomProviders : []),
    ...prevCustomById.keys(),
  ].map((x) => String(x || '').trim()).filter(Boolean))

  const prevAllowed = Array.isArray(curModels.allowed) ? [...curModels.allowed] : []
  const manifest = readJsonSafe(path.join(path.resolve(spaceHome), 'profiles', 'web', 'manifest.json'), null)
  const mainLlm = mainHome ? readMainLlmConfigs(mainHome, installAnchor) : { piAiProviders: null }
  const mainPiAiIds = Object.keys(mainLlm.piAiProviders || {})

  let mainSyncedSet = new Set()
  if (Array.isArray(manifest?.syncedMainPiAiProviders)) {
    mainSyncedSet = new Set(manifest.syncedMainPiAiProviders.filter((id) => !prevSpaceCustomSet.has(id)))
  } else if (prevAllowed.length > 0) {
    for (const mid of mainPiAiIds) {
      if (!prevSpaceCustomSet.has(mid) && prevAllowed.some((a) => String(a).startsWith(`${mid}/`))) {
        mainSyncedSet.add(mid)
      }
    }
  } else {
    for (const mid of mainPiAiIds) {
      if (!prevSpaceCustomSet.has(mid)) mainSyncedSet.add(mid)
    }
  }

  const nextCustomById = new Map()
  const nextSpaceCustomSet = new Set()
  const nextAllowed = [...prevAllowed]
  const addedProviders = []
  const updatedProviders = []
  const removedProviders = []
  const addedModelKeys = []

  // 1. 扫描空间当前存在的 llm-pi-ai 提供商
  for (const [provId, rawCfg] of Object.entries(spaceProvidersMap)) {
    if (!provId || excludeSet.has(provId)) continue
    if (preserveSet.has(provId)) {
      const regDef = prevCustomById.get(provId)
      if (regDef) {
        nextCustomById.set(provId, regDef)
        nextSpaceCustomSet.add(provId)
      }
      continue
    }
    if (mainSyncedSet.has(provId) && !prevSpaceCustomSet.has(provId)) continue

    const normalized = normalizeSpaceCustomProviderDef(provId, rawCfg)
    if (!normalized) continue
    nextCustomById.set(provId, normalized)
    nextSpaceCustomSet.add(provId)

    const prevDef = prevCustomById.get(provId)
    if (!prevDef) {
      addedProviders.push(provId)
      if (nextAllowed.length > 0) {
        for (const m of normalized.models) {
          const key = `${provId}/${m.id}`
          if (!nextAllowed.includes(key)) {
            nextAllowed.push(key)
            addedModelKeys.push(key)
          }
        }
      }
    } else {
      const prevModelIds = new Set((prevDef.models || []).map((m) => String(m?.id || '')))
      if (JSON.stringify(prevDef) !== JSON.stringify(normalized)) {
        updatedProviders.push(provId)
      }
      if (nextAllowed.length > 0) {
        for (const m of normalized.models) {
          if (!prevModelIds.has(m.id)) {
            const key = `${provId}/${m.id}`
            if (!nextAllowed.includes(key)) {
              nextAllowed.push(key)
              addedModelKeys.push(key)
            }
          }
        }
      }
    }
  }

  // 2. 检测在空间官方「设置 → 模型」中被删除的旧专属提供商；
  //    对于刚通过空间设置 / AI 工具新增进注册表、尚未写盘的提供商（不在上次 manifest.syncedCustomPiAiProviders 中或在 preserveSet 中），
  //    必须完整保留，绝不能误判为已被官方设置删除！
  const prevSyncedCustomSet = Array.isArray(manifest?.syncedCustomPiAiProviders)
    ? new Set(manifest.syncedCustomPiAiProviders.map((x) => String(x || '').trim()).filter(Boolean))
    : null
  for (const oldId of prevSpaceCustomSet) {
    if (excludeSet.has(oldId)) continue
    if (preserveSet.has(oldId)) {
      const regDef = prevCustomById.get(oldId)
      if (regDef) {
        nextCustomById.set(oldId, regDef)
        nextSpaceCustomSet.add(oldId)
      }
      continue
    }
    if (!Object.prototype.hasOwnProperty.call(spaceProvidersMap, oldId)) {
      if (prevSyncedCustomSet && !prevSyncedCustomSet.has(oldId)) {
        const regDef = prevCustomById.get(oldId)
        if (regDef) {
          nextCustomById.set(oldId, regDef)
          nextSpaceCustomSet.add(oldId)
        }
        continue
      }
      removedProviders.push(oldId)
    }
  }

  const filteredAllowed = removedProviders.length > 0
    ? nextAllowed.filter((k) => !removedProviders.some((rid) => String(k).startsWith(`${rid}/`)))
    : nextAllowed

  const nextCustomList = [...nextCustomById.values()]
  const nextSpaceCustomList = [...nextSpaceCustomSet]
  const changed = addedProviders.length > 0
    || updatedProviders.length > 0
    || removedProviders.length > 0
    || addedModelKeys.length > 0
    || JSON.stringify(prevCustomList) !== JSON.stringify(nextCustomList)
    || JSON.stringify([...prevSpaceCustomSet].sort()) !== JSON.stringify([...nextSpaceCustomList].sort())

  const nextModels = {
    ...curModels,
    allowed: filteredAllowed,
    customProviders: nextCustomList,
    spaceCustomProviders: nextSpaceCustomList,
  }
  return { changed, nextModels, addedProviders, updatedProviders, removedProviders, addedModelKeys }
}

/**
 * 将 `provider/model` 字符串转换为官方 `AllowedModelRoute` 对象（`{ provider, model }`）。
 * @param {string} raw
 * @returns {{ provider: string, model: string } | null}
 */
function toAllowedModelRoute(raw) {
  const str = String(raw || '').trim()
  const idx = str.indexOf('/')
  if (idx <= 0 || idx === str.length - 1) return null
  return { provider: str.slice(0, idx), model: str.slice(idx + 1) }
}

/**
 * 生成空间 profile 托管段 YAML 内容。
 * @param {object} params 生成参数
 * @returns {string}
 */
function buildManagedYamlBlock(params) {
  const {
    space,
    mainHome,
    spaceHome,
    primaryCanonical,
    extraCanonical,
    safeMode,
    mcpProxyUrl,
    mcpProxyToken,
    installAnchor,
    permissionDefaults,
    bundles = [],
    isolatedPorts = {},
  } = params
  const isIsolated = space?.isolationMode === 'isolated'
  const isoOpts = normalizeIsolationOptions(space?.isolationOptions)
  const isolatedLocalOnly = isIsolated && isoOpts.credentialsPolicy !== 'layered-ro'
  const smartAvoid = isIsolated && isoOpts.smartConflictAvoidance !== false
  const defaultSandboxMode = permissionDefaults?.sandbox || 'workspace-write'
  const defaultApprovalPolicy = permissionDefaults?.approval || 'ask'

  const mainCredPath = path.join(path.resolve(mainHome), '.credentials.yaml')
  const localCredPath = path.join(path.resolve(spaceHome), '.credentials.local.yaml')
  const agentsHome = resolveSpaceAgentsHome(spaceHome)
  const allowedModels = Array.isArray(space?.models?.allowed) ? space.models.allowed : []
  const defaultModel = space?.models?.defaultModel || allowedModels[0] || null
  const defaultReasoning = space?.models?.defaultParams?.reasoningEffort || null
  const allowSubagentOtherModels = Boolean(space?.models?.allowSubagentOtherModels)
  const subagentRawList = Array.isArray(space?.models?.subagentAllowedModels) && space.models.subagentAllowedModels.length > 0
    ? space.models.subagentAllowedModels
    : allowedModels
  // 官方 AllowedModelRouteSchema 严格要求 { provider, model } 对象数组且无重复
  const subagentRoutes = []
  const seenRouteKeys = new Set()
  for (const item of subagentRawList) {
    const route = toAllowedModelRoute(item)
    if (!route) continue
    // 子代理候选必须落在空间模型白名单内（若空间白名单非空）
    if (allowedModels.length > 0 && !allowedModels.includes(`${route.provider}/${route.model}`) && !allowedModels.includes(route.model)) {
      continue
    }
    const rk = `${route.provider}\0${route.model}`
    if (seenRouteKeys.has(rk)) continue
    seenRouteKeys.add(rk)
    subagentRoutes.push(route)
  }
  const mainLlm = readMainLlmConfigs(mainHome, installAnchor)

  const lines = [
    MANAGED_START,
    `# 自动由 dsh-isolated-workspaces 生成（spaceId=${space.id}, isolationMode=${isIsolated ? 'isolated' : 'normal'}, safeMode=${Boolean(safeMode)}）`,
    '# 警告：标记块内由生成器托管；如需手工覆盖，请写在标记块外部。',
    '',
    isolatedLocalOnly
      ? '# 1. 隔离模式极致断连凭据：运行期彻底不读、不监听主 home .credentials.yaml，仅使用本空间私有 .credentials.local.yaml'
      : '# 1. 禁用官方单层 credentials，挂载双层只读凭据映射：主 home .credentials.yaml 只读热同步，仅本空间 Web 鉴权写入 localPath',
    '- id: credentials',
    '  disabled: true',
    '',
    '- insert:',
    '    - id: workspaces-credentials',
    `      name: ${yamlSingleQuote('dsh-isolated-workspaces/credentials-ro')}`,
    '      config:',
    `        mainPath: ${yamlSingleQuote(isolatedLocalOnly ? '' : mainCredPath)}`,
    `        localPath: ${yamlSingleQuote(localCredPath)}`,
    `        isolatedLocalOnly: ${isolatedLocalOnly ? 'true' : 'false'}`,
    `        watch: ${isolatedLocalOnly ? 'false' : 'true'}`,
    `        installAnchor: ${yamlSingleQuote(installAnchor || '')}`,
    '',
    '# 2. 原生多根沙箱策略（全部目录均已 realpathSync.native 规范化，默认权限与空间 permission.defaultPreset 联动对齐）',
    '- id: sandbox-policy',
    '  config:',
    `    mode: !!js "process.env.DSH_PERMISSION_MODE ?? '${defaultSandboxMode}'"`,
    `    workspaceRoot: ${yamlSingleQuote(primaryCanonical)}`,
    yamlField(4, 'additionalWritableRoots', extraCanonical),
    ...(defaultApprovalPolicy !== 'ask'
      ? [
          '',
          '- id: approval',
          '  config:',
          `    policy: !!js "(process.env.DSH_PERMISSION_MODE ?? '${defaultSandboxMode}') === 'danger-full-access' ? 'never' : '${defaultApprovalPolicy}'"`,
        ]
      : []),
    '',
    '# 3. 禁用官方单根 sandbox-local，挂载零补丁多根沙箱提供者（Windows 多 SID WRITE_RESTRICTED）',
    '- id: sandbox',
    '  disabled: true',
    '',
    '- insert:',
    '    - id: workspaces-sandbox',
    `      name: ${yamlSingleQuote('dsh-isolated-workspaces/sandbox')}`,
    '      config:',
    `        spaceId: ${yamlSingleQuote(space.id)}`,
    `        installAnchor: ${yamlSingleQuote(installAnchor || '')}`,
    ...(safeMode
      ? [
          '',
          '# 4. 安全模式：暂停空间直连 MCP',
          '- id: mcp-manager',
          '  config:',
          '    servers: {}',
        ]
      : [
          '',
          '# 4. 保留空间独立 mcp-manager（全面支持官方连接器 dsh-client-ui-connectors 与空间直连 MCP，并与主 Host 共享池并存）',
        ]),
    '',
    '# 5. 封堵 ~/.agents 穿透（P0-04 发现）：强制 skill-filesystem 隔离到 spaceHome/.agents',
    '- id: skill-filesystem',
    '  config:',
    `    agentsHome: ${yamlSingleQuote(agentsHome)}`,
  ]

  // 6. 同步主界面 LLM Provider 路由配置到空间 + 合并空间专属自定义 Provider（隔离模式开启智能避让时自动改写本地端口代理 baseURL）
  const rewriteProviderBaseUrl = (provCfg) => {
    if (!smartAvoid || !provCfg || typeof provCfg !== 'object' || typeof provCfg.baseURL !== 'string') return provCfg
    let nextUrl = provCfg.baseURL
    for (const [pkgName, spec] of Object.entries(KNOWN_PORT_PLUGINS)) {
      const assigned = isolatedPorts?.[pkgName]
      if (!assigned || !bundles.includes(pkgName)) continue
      if (spec.proxyUrlRegex.test(nextUrl)) {
        spec.proxyUrlRegex.lastIndex = 0
        nextUrl = nextUrl.replace(spec.proxyUrlRegex, `http://127.0.0.1:${assigned}`)
      }
      spec.proxyUrlRegex.lastIndex = 0
    }
    return nextUrl !== provCfg.baseURL ? { ...provCfg, baseURL: nextUrl } : provCfg
  }

  const mergedPiAiProviders = {}
  const syncedMainPiAiProviders = []
  if (mainLlm.piAiProviders && Object.keys(mainLlm.piAiProviders).length > 0) {
    for (const [provId, provCfg] of Object.entries(mainLlm.piAiProviders)) {
      if (!provCfg || typeof provCfg !== 'object') continue
      if (allowedModels.length === 0) {
        mergedPiAiProviders[provId] = rewriteProviderBaseUrl(provCfg)
        syncedMainPiAiProviders.push(provId)
        continue
      }
      const origModels = Array.isArray(provCfg.models) ? provCfg.models : []
      const keptModels = origModels.filter((m) => {
        const mid = typeof m === 'string' ? m : (m?.id || m?.model || m?.name || '')
        return allowedModels.includes(`${provId}/${mid}`) || allowedModels.includes(mid)
      })
      const hasDirectMatch = allowedModels.some((x) => x.startsWith(`${provId}/`))
      if (keptModels.length > 0 || (origModels.length === 0 && hasDirectMatch)) {
        mergedPiAiProviders[provId] = rewriteProviderBaseUrl(origModels.length > 0 ? { ...provCfg, models: keptModels } : provCfg)
        syncedMainPiAiProviders.push(provId)
      }
    }
  }
  const spaceCustomProviderDefs = Array.isArray(space?.models?.customProviders) ? space.models.customProviders : []
  for (const cp of spaceCustomProviderDefs) {
    if (!cp || !cp.id) continue
    const serialized = {
      displayName: cp.displayName || cp.id,
      ...(cp.apiKeyEnv ? { apiKeyEnv: cp.apiKeyEnv } : {}),
      ...(cp.api ? { api: cp.api } : (cp.baseURL ? { api: 'openai-completions' } : {})),
      ...(cp.baseURL ? { baseURL: cp.baseURL } : {}),
      ...(cp.headers && typeof cp.headers === 'object' && Object.keys(cp.headers).length > 0 ? { headers: cp.headers } : {}),
      ...(cp.compat && typeof cp.compat === 'object' && Object.keys(cp.compat).length > 0 ? { compat: cp.compat } : {}),
    }
    if (Array.isArray(cp.models) && cp.models.length > 0) {
      serialized.models = cp.models.map((m) => ({
        id: m.id,
        name: m.name || m.id,
        ...(Number(m.contextWindow) > 0 ? { contextWindow: Number(m.contextWindow) } : {}),
        ...(Number(m.maxTokens) > 0 ? { maxTokens: Number(m.maxTokens) } : {}),
        ...(Array.isArray(m.input) && m.input.length > 0 ? { input: m.input } : {}),
        ...(m.reasoningEfforts && typeof m.reasoningEfforts === 'object' ? { reasoningEfforts: m.reasoningEfforts } : {}),
        ...(m.compat && typeof m.compat === 'object' ? { compat: m.compat } : {}),
      }))
    } else if (cp.baseURL) {
      serialized.models = []
    }
    mergedPiAiProviders[cp.id] = serialized
  }
  if (typeof params.onSyncedMainProviders === 'function') {
    params.onSyncedMainProviders(syncedMainPiAiProviders)
  }
  if (Object.keys(mergedPiAiProviders).length > 0) {
    lines.push(
      '',
      '# 6. 同步主界面白名单第三方 LLM Provider 与本空间专属自定义 Provider 路由',
      '- id: llm-pi-ai',
      '  config:',
      yamlField(4, 'providers', mergedPiAiProviders),
    )
  }

  // 7. 若配置了空间默认模型，对齐 agent-default-model；并严格按官方 AllowedModelRouteSchema 配置子代理选模策略
  if (defaultModel) {
    const parsedDef = toAllowedModelRoute(defaultModel)
    lines.push(
      '',
      '# 7. 对齐空间默认模型与子代理白名单（配合运行时 6 层模型防线 + llm/stream 兜底拦截）',
      '- id: agent-default-model',
      '  config:',
      ...(parsedDef ? [`    provider: ${yamlSingleQuote(parsedDef.provider)}`, `    model: ${yamlSingleQuote(parsedDef.model)}`] : [`    model: ${yamlSingleQuote(defaultModel)}`]),
      ...(defaultReasoning ? [`    reasoningEffort: ${yamlSingleQuote(defaultReasoning)}`] : []),
    )
  }

  // 子代理选模策略：勾选「允许使用自己以外的子代理模型」且有合法白名单路由时启用，否则关闭（继承主对话模型）
  if (allowSubagentOtherModels && subagentRoutes.length > 0) {
    lines.push(
      '',
      '- id: subagent-model-selection-settings',
      '  config:',
      '    enabled: true',
      yamlField(4, 'allowedModels', subagentRoutes),
    )
  } else {
    lines.push(
      '',
      '- id: subagent-model-selection-settings',
      '  config:',
      '    enabled: false',
      '    allowedModels: []',
    )
  }

  // 若空间启用了官方语音输入插件，复用主 home 已下载的本地 SenseVoice 模型目录，避免每个空间重复下载
  if (!safeMode && Array.isArray(space.plugins) && space.plugins.includes('@deepseek-ai/dsh-experimental-voice-input-bundle')) {
    const sharedSenseVoiceDir = path.join(path.resolve(mainHome), 'speech-to-text', 'sensevoice')
    lines.push(
      '',
      '# 7.5 共享主界面已下载的本地 SenseVoice 语音识别模型目录',
      '- id: speech-to-text-sensevoice',
      '  config:',
      `    dataRoot: ${yamlSingleQuote(sharedSenseVoiceDir)}`,
    )
  }

  // 7.6 隔离模式防端口冲突保底配置（仅对已启用且开启智能避让的端口型插件写入独立端口，不写入其他任何主界面插件配置，Q11）
  if (!safeMode && smartAvoid) {
    for (const [pkgName, spec] of Object.entries(KNOWN_PORT_PLUGINS)) {
      const assigned = isolatedPorts?.[pkgName]
      if (!assigned || !bundles.includes(pkgName)) continue
      lines.push(
        '',
        `# 7.6 隔离模式智能防端口冲突：为 ${pkgName} 分配空间独立端口（原默认 ${spec.defaultPort}）`,
        `- id: ${yamlSingleQuote(spec.cordisId)}`,
        '  config:',
        `    ${spec.configPortKey}: ${assigned}`,
      )
    }
  }

  // 8. 空间侧 dsh-workspaces 插件运行参数（隔离模式不传业务 mcpProxyUrl，彻底零共享业务进程）
  lines.push(
    '',
    '# 8. 注入 dsh-isolated-workspaces 空间态运行参数',
    '- id: dsh-isolated-workspaces',
    '  config:',
    "    mode: 'space'",
    `    isolationMode: ${yamlSingleQuote(isIsolated ? 'isolated' : 'normal')}`,
    `    controlPlaneScope: ${yamlSingleQuote(isoOpts.controlPlaneScope)}`,
    `    spaceId: ${yamlSingleQuote(space.id)}`,
    `    spaceName: ${yamlSingleQuote(space.name)}`,
    `    mainHome: ${yamlSingleQuote(path.resolve(mainHome))}`,
    `    spaceHome: ${yamlSingleQuote(path.resolve(spaceHome))}`,
    `    primaryDir: ${yamlSingleQuote(primaryCanonical)}`,
    yamlField(4, 'extraDirs', extraCanonical),
    `    safeMode: ${safeMode ? 'true' : 'false'}`,
    `    mcpProxyUrl: ${yamlSingleQuote(isIsolated ? '' : (mcpProxyUrl || ''))}`,
    `    mcpProxyToken: ${yamlSingleQuote(mcpProxyToken || '')}`,
    `    installAnchor: ${yamlSingleQuote(installAnchor || '')}`,
    MANAGED_END,
  )

  return `${lines.join('\n')}\n`
}

/**
 * 将新托管块幂等合并到已有 `cordis.patch.yml`（保留用户在标记块外部手写的自定义内容）。
 * @param {string | undefined} existingYaml 现有文件内容
 * @param {string} managedBlock 新托管块内容
 * @returns {string}
 */
function mergeManagedYaml(existingYaml, managedBlock) {
  if (!existingYaml || existingYaml.trim().length === 0) {
    return managedBlock
  }
  const startIdx = existingYaml.indexOf(MANAGED_START)
  const endIdx = existingYaml.indexOf(MANAGED_END)
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existingYaml.slice(0, startIdx).trimEnd()
    const after = existingYaml.slice(endIdx + MANAGED_END.length).trimStart()
    const parts = []
    if (before.length > 0) parts.push(before)
    parts.push(managedBlock.trimEnd())
    if (after.length > 0) parts.push(after)
    return `${parts.join('\n\n')}\n`
  }
  // 首次托管：若旧文件仅为空数组模板 `[]` 或注释，则直接替换；否则保留到托管块之后
  const stripped = existingYaml.replace(/^\s*#.*$/gm, '').trim()
  if (stripped === '' || stripped === '[]') {
    return managedBlock
  }
  return `${managedBlock}\n${existingYaml.trimStart()}`
}

/**
 * 为指定工作空间保存或删除专属自定义模型 Provider 的 API 密钥（仅原子写入空间私有 `.credentials.local.yaml`，
 * 主界面 `.credentials.yaml` 100% 零改动）。
 */
export async function setSpaceProviderApiKey({ mainHome, spaceId, apiKeyEnv, apiKey, installAnchor = null }) {
  const keyName = String(apiKeyEnv || '').trim()
  if (!keyName) return { ok: false, reason: '缺少 apiKeyEnv 名称' }
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const mainCredPath = path.join(path.resolve(mainHome), '.credentials.yaml')
  const localCredPath = path.join(spaceHome, '.credentials.local.yaml')
  const installInfo = resolveDshInstall({ installAnchor })
  const cred = new WorkspaceCredentialsProvider(null, {
    mainPath: mainCredPath,
    localPath: localCredPath,
    watch: false,
    installAnchor: installInfo.installAnchor,
  })
  if (apiKey === null) {
    await cred.unset(keyName)
    return { ok: true, keyName, action: 'unset' }
  }
  const cleanVal = String(apiKey || '').trim()
  if (!cleanVal) return { ok: true, keyName, action: 'unchanged' }
  await cred.set(keyName, cleanVal)
  return { ok: true, keyName, action: 'set' }
}

/**
 * 批量检测某空间自定义 Provider 的本地凭据是否已配置（绝不回显明文密钥）。
 */
export function getSpaceProviderKeyStatuses({ mainHome, spaceId, keyNames = [], installAnchor = null }) {
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const mainCredPath = path.join(path.resolve(mainHome), '.credentials.yaml')
  const localCredPath = path.join(spaceHome, '.credentials.local.yaml')
  const installInfo = resolveDshInstall({ installAnchor })
  const out = {}
  try {
    const cred = new WorkspaceCredentialsProvider(null, {
      mainPath: mainCredPath,
      localPath: localCredPath,
      watch: false,
      installAnchor: installInfo.installAnchor,
    })
    for (const k of keyNames || []) {
      const clean = String(k || '').trim()
      if (!clean) continue
      out[clean] = Boolean(cred.localRefs?.has?.(clean) || cred.mainRefs?.has?.(clean) || (typeof process.env[clean] === 'string' && process.env[clean].length > 0))
    }
    cred.dispose()
  } catch {
    for (const k of keyNames || []) {
      const clean = String(k || '').trim()
      if (clean) out[clean] = false
    }
  }
  return out
}

// 配置与预设均只允许真实目录/普通文件。不能仅检查末端，父目录也可能是 Junction。
function settingPathSafe(root, file) {
  const rel = path.relative(root, file)
  if (path.isAbsolute(rel) || rel.split(path.sep).includes('..') || isLink(root)) return false
  let cur = root
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part)
    if (isLink(cur)) return false
  }
  return true
}

function readSettingFile(root, file) {
  if (!settingPathSafe(root, file)) throw new Error('配置或快照路径包含链接')
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return null
  if (!st.isFile() || st.nlink !== 1) throw new Error('配置或快照不是独立普通文件')
  return fs.readFileSync(file)
}

function presetPath(spaceHome, rel) {
  if (typeof rel !== 'string' || rel.split('/').some(p => !p || p === '.' || p === '..' || /[:\\\0]/.test(p))) {
    throw new Error('预设路径无效')
  }
  return path.join(spaceHome, '.agent-presets', rel)
}

function collectPresetChanges(spaceHome, { mainHome, template }) {
  const changes = []
  const add = (rel, data) => {
    if (data === null) throw new Error('源预设已被并发移除，请重新同步')
    const file = presetPath(spaceHome, rel)
    if (!settingPathSafe(spaceHome, file)) return
    changes.push({ rel, file, before: readSettingFile(spaceHome, file), after: data })
  }
  if (mainHome) {
    const walk = dir => {
      if (!settingPathSafe(mainHome, dir) || !fs.existsSync(dir)) return
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const src = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(src)
        else if (entry.isFile() && fs.lstatSync(src).nlink === 1) {
          add(path.relative(root, src).split(path.sep).join('/'), readSettingFile(mainHome, src))
        }
      }
    }
    const root = path.join(mainHome, '.agent-presets')
    walk(root)
  } else if (template && typeof template === 'object' && !Array.isArray(template)) {
    let total = 0
    for (const [name, value] of Object.entries(template)) {
      if (typeof value !== 'string' || value.includes('\0')) continue
      const rel = name.replace(/\\/g, '/')
      if (rel.split('/').some(p => !p || p === '.' || p === '..' || /[:\0]/.test(p))) continue
      const size = Buffer.byteLength(value)
      if (size > MAX_PRESET_FILE_BYTES || total + size > MAX_PRESET_TOTAL_BYTES) continue
      add(rel, Buffer.from(value))
      total += size
    }
  }
  return changes
}

// 互斥跨进程的设置修改、快照发布和回滚。非协作写入者另在提交前按内容复核。
function withSettingLock(spaceHome, fn) {
  const root = path.dirname(path.dirname(spaceHome))
  if (!settingPathSafe(root, spaceHome)) throw new Error('空间目录包含链接')
  ensureDir(spaceHome)
  const lock = path.join(spaceHome, '.app-settings.lock')
  const wait = new Int32Array(new SharedArrayBuffer(4))
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break } catch (err) {
      if (err.code !== 'EEXIST') throw err
      if (i >= 100) throw new Error('空间设置正在写入，请稍后重试或检查遗留锁 .app-settings.lock')
      Atomics.wait(wait, 0, 0, 20)
    }
  }
  try { return fn() } finally { fs.rmdirSync(lock) }
}

function fileDigest(data) {
  return data === null ? null : createHash('sha256').update(data).digest('hex')
}

// 每项提交前复查路径和前值；单文件同目录原子替换，后续失败时只撤回自己仍拥有的写入。
function commitSettingFiles(spaceHome, changes) {
  const check = ({ file, before }) => {
    if (fileDigest(readSettingFile(spaceHome, file)) !== fileDigest(before)) throw new Error('空间设置已被并发修改，请重新读取')
  }
  const write = (file, data) => data === null ? fs.unlinkSync(file) : writeFileAtomic(file, data)
  const done = []
  try {
    for (const change of changes) {
      check(change)
      if (fileDigest(change.before) === fileDigest(change.after)) continue
      write(change.file, change.after)
      done.push(change)
    }
  } catch (err) {
    const errors = [err]
    for (const { file, before, after } of done.reverse()) {
      try { check({ file, before: after }); write(file, before) } catch (e) { errors.push(e) }
    }
    if (errors.length > 1) throw new AggregateError(errors, '设置写入失败且未完全还原，请核对快照')
    throw err
  }
}

function changeAppSettings(spaceHome, plan) {
  return withSettingLock(spaceHome, () => {
    const profileDir = path.join(spaceHome, 'profiles', 'web')
    const file = path.join(profileDir, 'cordis.patch.yml')
    const before = readSettingFile(spaceHome, file)
    const { text, presets = [], result } = plan(before?.toString('utf8') || '')
    if (text === undefined && !presets.length) return result
    const patch = text === undefined ? null : { file, before, after: Buffer.from(text) }
    const snapshot = writeProfileSnapshot(spaceHome, profileDir, presets, patch)
    commitSettingFiles(spaceHome, patch ? [...presets, patch] : presets)
    return { ...result, snapshotId: snapshot && path.basename(snapshot) }
  })
}

const PROFILE_FILES = ['package.json', 'cordis.patch.yml', 'manifest.json']
const PRESET_INDEX = 'preset-changes.json'

/**
 * 在覆盖配置前，对当前空间 profile 拍一份快照，供坏插件崩空间时一键回滚（Q63）。
 * 最多保留最近 10 份快照。
 * @param {string} spaceHome 空间 home 目录
 * @param {string} profileDir 空间 profile 目录
 * @returns {string | null} 新快照目录路径（若首次生成无旧文件则返回 null）
 */
export function saveProfileSnapshot(spaceHome, profileDir) {
  return withSettingLock(spaceHome, () => writeProfileSnapshot(spaceHome, profileDir))
}

function writeProfileSnapshot(spaceHome, profileDir, presets = [], patch = null) {
  const files = PROFILE_FILES.map(name => [name, name === 'cordis.patch.yml' && patch
    ? patch.before : readSettingFile(spaceHome, path.join(profileDir, name))])
  if (!patch && !presets.length && files.every(([, data]) => data === null)) return null
  const snapRoot = resolveSpaceSnapshotsDir(spaceHome)
  if (isLink(snapRoot)) throw new Error('快照目录包含链接')
  ensureDir(snapRoot)
  // 同毫秒内的连续保存也必须按提交顺序排列，不能靠随机后缀决定“最近”。
  const previous = fs.readdirSync(snapRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && /^snap-\d{13}-[a-f0-9]{6}(?:-p1)?$/.test(d.name))
    .map(d => d.name).sort()
  const stamp = Math.max(Date.now(), Number(previous.at(-1)?.split('-')[1] || 0) + 1)
  const hasIndex = presets.length > 0 || patch?.before === null
  const snapId = `snap-${stamp}-${shortHash(`${Math.random()}`, 6)}${hasIndex ? '-p1' : ''}`
  const snapDir = path.join(snapRoot, snapId)
  const staging = fs.mkdtempSync(path.join(snapRoot, '.saving-'))
  try {
    for (const [name, data] of files) {
      if (data !== null) fs.writeFileSync(path.join(staging, name), data, { flag: 'wx' })
    }
    // 只记录本次操作触及的目标；二进制原样保存，新增项只在仍等于本次写入时删除。
    if (hasIndex) {
      const items = presets.filter(p => !p.before?.equals(p.after)).map(({ rel, before, after }, i) => {
        if (before !== null) fs.writeFileSync(path.join(staging, `preset-${i}`), before, { flag: 'wx' })
        return { rel, before: fileDigest(before), after: fileDigest(after) }
      })
      const profile = Object.fromEntries(files.map(([name, data]) => [name, fileDigest(data)]))
      writeJsonAtomic(path.join(staging, PRESET_INDEX), { version: 1, items, profile,
        ...(patch?.before === null ? { createdPatch: fileDigest(patch.after) } : {}) })
    }
    fs.renameSync(staging, snapDir)
  } catch (err) {
    safeRemoveDir(staging)
    throw err
  }
  // 清理超过 10 份的旧快照
  try {
    for (const name of previous.slice(0, -9)) {
      const oldest = path.join(snapRoot, name)
      if (settingPathSafe(spaceHome, oldest)) safeRemoveDir(oldest)
    }
  } catch {
    // 忽略快照清理异常
  }
  return snapDir
}

/**
 * 一键回滚空间 profile 到最近一份可用快照（Q63 强自愈）。
 * @param {string} mainHome 主 DSH Home
 * @param {string} spaceId 空间 ID
 * @returns {{ ok: true, restoredFrom: string } | { ok: false, reason: string }}
 */
export function rollbackLastProfileSnapshot(mainHome, spaceId) {
  return restoreProfileSnapshot(mainHome, spaceId, null)
}

/**
 * 列出指定空间全部可回滚的历史配置快照（倒序：最新在前）。
 */
export function listSpaceSnapshots(mainHome, spaceId) {
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const snapRoot = resolveSpaceSnapshotsDir(spaceHome)
  if (!settingPathSafe(mainHome, snapRoot) || !fs.existsSync(snapRoot)) return []
  const items = []
  try {
    for (const ent of fs.readdirSync(snapRoot, { withFileTypes: true })) {
      if (!ent.isDirectory() || !ent.name.startsWith('snap-')) continue
      const dir = path.join(snapRoot, ent.name)
      let mtime = null
      try { mtime = fs.statSync(dir).mtime.toISOString() } catch {}
      const files = [...PROFILE_FILES, PRESET_INDEX].filter(f => fs.lstatSync(path.join(dir, f), { throwIfNoEntry: false })?.isFile())
      items.push({ snapshotId: ent.name, createdAt: mtime, files })
    }
  } catch {}
  return items.sort((a, b) => b.snapshotId.localeCompare(a.snapshotId))
}

/**
 * 将空间 profile 回滚到指定快照 ID（防目录穿越校验）。
 */
export function rollbackSpaceSnapshot(mainHome, spaceId, snapshotId) {
  const cleanId = String(snapshotId || '').trim()
  if (!cleanId || !/^snap-[a-z0-9_-]+$/i.test(cleanId)) {
    return { ok: false, reason: `非法的快照 ID: ${snapshotId}` }
  }
  return restoreProfileSnapshot(mainHome, spaceId, cleanId)
}

function restoreProfileSnapshot(mainHome, spaceId, snapshotId) {
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  try {
    return withSettingLock(spaceHome, () => {
      const cleanId = snapshotId ?? listSpaceSnapshots(mainHome, spaceId)[0]?.snapshotId
      if (!cleanId || !/^snap-[a-z0-9_-]+$/i.test(cleanId)) throw new Error('没有可回滚的历史配置快照')
      const snapDir = path.join(resolveSpaceSnapshotsDir(spaceHome), cleanId)
      if (!settingPathSafe(spaceHome, snapDir) || !fs.existsSync(snapDir)) throw new Error(`未找到安全配置快照: ${cleanId}`)
      const changes = []
      const raw = readSettingFile(spaceHome, path.join(snapDir, PRESET_INDEX))
      if (!raw && cleanId.endsWith('-p1')) throw new Error('预设快照清单缺失')
      const index = raw ? JSON.parse(raw) : null
      if (raw) {
        if (index?.version !== 1 || !Array.isArray(index.items)) throw new Error('预设快照清单无效')
        for (const [i, item] of index.items.entries()) {
          const file = presetPath(spaceHome, item.rel)
          const before = readSettingFile(spaceHome, file)
          const after = readSettingFile(spaceHome, path.join(snapDir, `preset-${i}`))
          if (fileDigest(after) !== item.before) throw new Error('预设快照不完整')
          if (fileDigest(before) === item.before) continue
          if (before !== null && fileDigest(before) !== item.after) throw new Error('预设在同步后已被修改，未执行回滚')
          changes.push({ file, before, after })
        }
        if (index.createdPatch) {
          const file = path.join(profileDir, 'cordis.patch.yml')
          const before = readSettingFile(spaceHome, file)
          if (before && fileDigest(before) !== index.createdPatch) throw new Error('新增配置已被修改，未执行回滚')
          if (before) changes.push({ file, before, after: null })
        }
      }
      for (const name of PROFILE_FILES) {
        const after = readSettingFile(spaceHome, path.join(snapDir, name))
        if (index && fileDigest(after) !== index.profile?.[name]) throw new Error('配置快照不完整')
        if (after === null) continue
        const file = path.join(profileDir, name)
        changes.push({ file, before: readSettingFile(spaceHome, file), after })
      }
      if (!raw && !changes.length) throw new Error('快照为空')
      commitSettingFiles(spaceHome, changes)
      return { ok: true, restoredFrom: cleanId }
    })
  } catch (err) {
    return { ok: false, reason: err.message }
  }
}

/**
 * 从指定工作空间彻底移除一个空间独占插件（从 package.json、node_modules 与 isolated-plugins 清除，绝不触碰主界面）。
 */
export function removeSpaceExclusivePlugin({ mainHome, spaceId, pluginName }) {
  const pkgName = String(pluginName || '').trim()
  if (!validPluginName(pkgName) || pkgName === 'dsh-isolated-workspaces' || pkgName === 'dsh-workspaces') {
    throw new Error(`不允许移除非法或核心底座插件: ${pluginName}`)
  }
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const pkgPath = path.join(profileDir, 'package.json')
  saveProfileSnapshot(spaceHome, profileDir)

  const pkg = readJsonSafe(pkgPath, null)
  let removedFromPkg = false
  if (pkg && typeof pkg === 'object') {
    if (pkg.dependencies && Object.prototype.hasOwnProperty.call(pkg.dependencies, pkgName)) {
      delete pkg.dependencies[pkgName]
      removedFromPkg = true
    }
    if (Array.isArray(pkg.dsh?.profile?.bundles) && pkg.dsh.profile.bundles.includes(pkgName)) {
      pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((b) => b !== pkgName)
      removedFromPkg = true
    }
    if (removedFromPkg) writeJsonAtomic(pkgPath, pkg)
  }

  for (const dir of [
    path.join(profileDir, 'node_modules', ...pkgName.split('/')),
    path.join(profileDir, 'isolated-plugins', ...pkgName.split('/')),
  ]) {
    try {
      if (!isLink(path.dirname(dir)) && (fs.existsSync(dir) || isLink(dir))) {
        removeLinkOrDirSafe(dir)
      }
    } catch {}
  }

  return { ok: true, pluginName: pkgName, removedFromPkg }
}

/**
 * 为指定工作空间生成（或增量刷新）可启动的 `web` profile 目录。
 *
 * @param {object} opts
 * @param {object} opts.space 空间记录（来自 WorkspaceRegistry）
 * @param {string} opts.mainHome 主 DSH Home 路径
 * @param {boolean} [opts.safeMode=false] 是否生成安全模式配置（禁用全部第三方插件）
 * @param {string} [opts.mcpProxyUrl=''] 主 host 共享 MCP 代理 URL
 * @param {string} [opts.mcpProxyToken=''] 空间访问共享 MCP 代理的临时令牌
 * @param {string} [opts.installAnchor] 显式指定 DSH installAnchor
 * @param {boolean} [opts.createSnapshot=true] 覆盖前是否自动拍快照
 * @returns {{ spaceHome: string, profileDir: string, bundles: string[], primaryCanonical: string, extraCanonical: string[], snapshotDir: string | null, manifest: object }}
 */
export function generateSpaceProfile(opts) {
  const {
    space,
    mainHome,
    safeMode = false,
    mcpProxyUrl = '',
    mcpProxyToken = '',
    createSnapshot = true,
    removePlugins = [],
    forceRefreshAssets = false,
    modeTransition = null,
    allSpaces = [],
    forceSnapshotCredentials = false,
  } = opts
  const forceRemoveSet = new Set(Array.isArray(removePlugins) ? removePlugins.filter((x) => typeof x === 'string' && x.trim()) : [])

  if (!space || !space.id) {
    throw new Error('generateSpaceProfile: 缺少有效的空间记录')
  }

  const isIsolated = normalizeIsolationMode(space.isolationMode) === 'isolated'
  const isoOpts = normalizeIsolationOptions(space.isolationOptions)
  const usePhysicalCopy = isIsolated && isoOpts.physicalCopyAssets !== false

  const primaryCheck = canonicalizeDirectory(space.primaryDir)
  if (!primaryCheck.ok) {
    throw new Error(`主目录校验失败（生成中止）：${primaryCheck.reason}`)
  }
  const extraCanonical = []
  for (const dir of space.extraDirs || []) {
    const check = canonicalizeDirectory(dir)
    if (!check.ok) {
      throw new Error(`附加目录校验失败（生成中止）：${check.reason}`)
    }
    if (check.canonical !== primaryCheck.canonical && !extraCanonical.includes(check.canonical)) {
      extraCanonical.push(check.canonical)
    }
  }

  const spaceHome = resolveSpaceHome(mainHome, space.id)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const agentsHome = resolveSpaceAgentsHome(spaceHome)
  const nodeModulesDir = path.join(profileDir, 'node_modules')
  if (!settingPathSafe(mainHome, nodeModulesDir)) {
    throw new Error(`无法在空间 profile 建立 dsh-isolated-workspaces junction 联接: 上级路径包含链接 ${nodeModulesDir}`)
  }
  ensureDir(profileDir)
  ensureDir(agentsHome)

  // 1. 生成前拍快照（供崩空间回滚）
  const snapshotDir = createSnapshot ? saveProfileSnapshot(spaceHome, profileDir) : null

  // 2. 解析主 profile 与本插件路径
  const mainProfile = readMainProfileManifest(mainHome)
  const mainProfileDir = path.dirname(mainProfile.pkgPath)
  const installInfo = resolveDshInstall({ installAnchor: opts.installAnchor })

  // 3. 计算最终 bundles 与 dependencies（支持主界面复用 + 空间独占插件双向合并保护，Q4 + Q8）
  const bundles = [...CORE_WEB_BUNDLES]
  const dependencies = {}
  const skippedPlugins = []
  const exclusivePlugins = []

  // 回读空间已有 package.json 与上次生成的 manifest，精准保留用户在空间官方「插件 / 插件市场」新安装的独占插件（绝不洗掉！）
  const existingSpacePkg = readJsonSafe(path.join(profileDir, 'package.json'), null)
  const prevManifest = readJsonSafe(path.join(profileDir, 'manifest.json'), null)
  const isFirstGenerate = !existingSpacePkg && !prevManifest
  const prevManagedBundles = new Set(Array.isArray(prevManifest?.managedBundles) ? prevManifest.managedBundles : (Array.isArray(prevManifest?.bundles) ? prevManifest.bundles : []))
  const existingSpaceDeps = existingSpacePkg?.dependencies && typeof existingSpacePkg.dependencies === 'object' ? existingSpacePkg.dependencies : {}
  const existingSpaceBundles = Array.isArray(existingSpacePkg?.dsh?.profile?.bundles) ? existingSpacePkg.dsh.profile.bundles : []
  const existingSpaceBundleSet = new Set(existingSpaceBundles)

  // 总是挂载本插件 dsh-isolated-workspaces（Q9：底盘始终随主插件同步，确保隔离核心与控制面兼容）
  const selfLink = `link:${PLUGIN_ROOT.replace(/\\/g, '/')}`
  dependencies['dsh-isolated-workspaces'] = selfLink
  bundles.push('dsh-isolated-workspaces')

  const managedBundles = [...bundles]

  if (!safeMode) {
    const whitelist = new Set(space.plugins || [])
    const officialCatalog = collectAllPluginsCatalog(mainHome, installInfo.installAnchor)
    const officialAvailable = new Set(officialCatalog.filter((p) => p.source === 'official').map((p) => p.id))
    const availableInMain = new Set([
      ...mainProfile.bundles,
      ...Object.keys(mainProfile.dependencies || {}),
    ])

    // 3a. 默认放开官方「插件市场」与官方「连接器」（除非用户在空间官方插件页显式关掉）
    for (const defOfficial of DEFAULT_OPEN_OFFICIAL_BUNDLES) {
      if (!officialAvailable.has(defOfficial)) continue
      const userExplicitlyRemoved = existingSpacePkg && prevManagedBundles.has(defOfficial) && !existingSpaceBundleSet.has(defOfficial)
      if (!userExplicitlyRemoved && !bundles.includes(defOfficial)) {
        bundles.push(defOfficial)
        managedBundles.push(defOfficial)
      }
    }

    // 3b. 保留主界面已有顺序的已选插件 + 额外勾选的主界面未启用插件 / 官方内置可选插件
    const orderedCandidates = [
      ...mainProfile.bundles,
      ...[...whitelist].filter((pkgName) => !mainProfile.bundles.includes(pkgName) && (availableInMain.has(pkgName) || officialAvailable.has(pkgName))),
    ]

    for (const pkgName of orderedCandidates) {
      if (CORE_WEB_BUNDLES.includes(pkgName)) continue
      if (DESKTOP_ONLY_BUNDLES.has(pkgName)) continue
      if (pkgName === 'dsh-isolated-workspaces' || pkgName === 'dsh-workspaces') continue
      if (BLOCKED_NATIVE_MCP_PLUGINS.has(pkgName)) continue
      if (!whitelist.has(pkgName)) continue
      if (bundles.includes(pkgName)) continue

      bundles.push(pkgName)
      managedBundles.push(pkgName)
      if (mainProfile.dependencies[pkgName]) {
        dependencies[pkgName] = normalizeDependencySpec(mainProfile.dependencies[pkgName], mainProfileDir)
      }
    }

    // 3c. 双向合并：保留用户在空间官方「插件 / 插件市场」单独安装或启用的空间独占插件（Q4：重载绝不洗掉！）
    const allExistingSpacePkgs = new Set([...Object.keys(existingSpaceDeps), ...existingSpaceBundles])
    for (const pkgName of allExistingSpacePkgs) {
      if (CORE_WEB_BUNDLES.includes(pkgName)) continue
      if (DESKTOP_ONLY_BUNDLES.has(pkgName)) continue
      if (pkgName === 'dsh-isolated-workspaces' || pkgName === 'dsh-workspaces') continue
      if (DEFAULT_OPEN_OFFICIAL_BUNDLES.includes(pkgName)) continue
      if (bundles.includes(pkgName)) continue
      if (forceRemoveSet.has(pkgName)) continue
      if (prevManagedBundles.has(pkgName) && !whitelist.has(pkgName)) {
        forceRemoveSet.add(pkgName)
        continue
      }
      if (existingSpaceDeps[pkgName]) {
        dependencies[pkgName] = existingSpaceDeps[pkgName]
      }
      if (existingSpaceBundleSet.has(pkgName)) {
        bundles.push(pkgName)
      }
      exclusivePlugins.push({
        name: pkgName,
        spec: existingSpaceDeps[pkgName] || '',
        enabled: existingSpaceBundleSet.has(pkgName),
      })
    }

    // 记录白名单里选中、但既不在主 profile 也不是官方内置可选包、也不在空间独占依赖里的插件（供审批中心与标灰提示）
    for (const pkgName of whitelist) {
      if (
        !CORE_WEB_BUNDLES.includes(pkgName)
        && !DESKTOP_ONLY_BUNDLES.has(pkgName)
        && pkgName !== 'dsh-isolated-workspaces'
        && pkgName !== 'dsh-workspaces'
        && !BLOCKED_NATIVE_MCP_PLUGINS.has(pkgName)
        && !availableInMain.has(pkgName)
        && !officialAvailable.has(pkgName)
        && !existingSpaceDeps[pkgName]
      ) {
        skippedPlugins.push(pkgName)
      }
    }
  }

  // 3.5. 隔离模式端口避让分配（优先复用 space.isolatedPorts，必要时自动分配 18800+ 不冲突端口）
  const portAlloc = allocateIsolatedPluginPorts({ space, bundles, allSpaces })
  const effectiveIsolatedPorts = portAlloc.ports

  // 4. 建立本插件 node_modules 联接并处理第三方插件（物理复制 或 轻量 Junction）
  const selfModuleLink = path.join(nodeModulesDir, 'dsh-isolated-workspaces')
  try {
    ensureDir(nodeModulesDir)
    ensureSelfLink(selfModuleLink, PLUGIN_ROOT)
  } catch (err) {
    throw new Error(`无法在空间 profile 建立 dsh-isolated-workspaces junction 联接: ${err?.message || err}`, { cause: err })
  }

  // 清理已移除插件在空间 node_modules 与 isolated-plugins 中残留的联接或副本（仅摘除链接本身，绝不穿透删除源目录）
  const isolatedPluginsDir = path.join(profileDir, 'isolated-plugins')
  for (const removedPkg of forceRemoveSet) {
    if (!validPluginName(removedPkg) || bundles.includes(removedPkg) || removedPkg.startsWith('@deepseek-ai/')) continue
    for (const targetDir of [
      path.join(nodeModulesDir, ...removedPkg.split('/')),
      path.join(isolatedPluginsDir, ...removedPkg.split('/')),
    ]) {
      try {
        if (isLink(path.dirname(targetDir))) continue
        if (fs.existsSync(targetDir) || isLink(targetDir)) {
          removeLinkOrDirSafe(targetDir)
        }
      } catch {}
    }
  }

  const mainNodeModules = path.join(mainProfileDir, 'node_modules')
  const physicalCopyPlugins = []
  for (const pkgName of bundles) {
    if (!validPluginName(pkgName) || pkgName.startsWith('@deepseek-ai/') || pkgName === 'dsh-isolated-workspaces' || pkgName === 'dsh-workspaces') continue
    const srcPkgDir = path.join(mainNodeModules, ...pkgName.split('/'))
    const destPkgDir = path.join(nodeModulesDir, ...pkgName.split('/'))
    if (isLink(nodeModulesDir) || isLink(path.dirname(destPkgDir))) continue

    if (usePhysicalCopy) {
      const existingIsolatedDir = path.join(isolatedPluginsDir, ...pkgName.split('/'))
      if (fs.existsSync(srcPkgDir)) {
        const res = copyPluginPackageIsolated({
          pkgName,
          srcPkgDir,
          mainNodeModules,
          profileDir,
          forceRefresh: forceRefreshAssets,
        })
        if (res.ok) {
          dependencies[pkgName] = res.depSpec
          physicalCopyPlugins.push({
            name: pkgName,
            copied: res.copied,
            preserved: res.preserved,
            depsCopied: res.depsCopied,
          })
        }
      } else if (fs.existsSync(existingIsolatedDir) && !isLink(existingIsolatedDir)) {
        // 主界面已卸载该插件，但隔离空间仍保有物理副本——继续自包含运行（Q8 免疫主界面卸载！）
        dependencies[pkgName] = `file:./isolated-plugins/${pkgName}`
        physicalCopyPlugins.push({ name: pkgName, copied: false, preserved: true, depsCopied: [] })
      }
    } else {
      if (!fs.existsSync(srcPkgDir)) continue
      ensureDir(path.dirname(destPkgDir))
      try {
        const realSrc = fs.realpathSync.native(srcPkgDir)
        if (fs.existsSync(destPkgDir) || isLink(destPkgDir)) {
          // 从隔离模式物理副本切回普通模式时，替换为指向主 profile node_modules 的轻量 Junction
          if (isLink(destPkgDir)) {
            const cur = path.resolve(path.dirname(destPkgDir), fs.readlinkSync(destPkgDir))
            if (path.relative(cur, realSrc) && !path.relative(isolatedPluginsDir, cur).startsWith('..')) {
              fs.unlinkSync(destPkgDir)
              fs.symlinkSync(realSrc, destPkgDir, 'junction')
            }
          }
        } else {
          fs.symlinkSync(realSrc, destPkgDir, 'junction')
        }
      } catch {
        // 个别插件链接失败留待 pnpm 兜底，不阻断核心生成
      }
    }
  }

  // 5. 写入 package.json（确保物理复制模式下 dependencies 已更新为 file:./isolated-plugins/<pkg>）
  const pkgJson = {
    name: `dsh-workspace-profile-${space.id}`,
    private: true,
    type: 'module',
    dependencies,
    dsh: {
      profile: {
        bundles,
      },
    },
  }
  writeJsonAtomic(path.join(profileDir, 'package.json'), pkgJson)

  // 6. 写入 pnpm-workspace.yaml（仅不存在时创建，同官方约定）
  const pnpmWorkspacePath = path.join(profileDir, 'pnpm-workspace.yaml')
  if (!fs.existsSync(pnpmWorkspacePath)) {
    writeFileAtomic(pnpmWorkspacePath, 'nodeLinker: hoisted\nautoInstallPeers: false\n')
  }

  // 6.5. 隔离模式首次生成（或强制拍快照时），按高级选项决定是否拍一次主界面凭据快照
  let initialCredSnapshot = null
  const localCredPath = path.join(spaceHome, '.credentials.local.yaml')
  const mainCredPath = path.join(path.resolve(mainHome), '.credentials.yaml')
  if (isIsolated && isoOpts.initialCredentialsSnapshot !== false && (forceSnapshotCredentials || (isFirstGenerate && !fs.existsSync(localCredPath)))) {
    try {
      initialCredSnapshot = snapshotCredentialsFromMain({
        mainPath: mainCredPath,
        localPath: localCredPath,
        mode: 'merge',
        installAnchor: installInfo.installAnchor,
      })
    } catch {}
  }

  // 7. 幂等生成 cordis.patch.yml（每空间默认保持干净独立的 App 设置，隔离模式默认不写主界面第三方插件配置）
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const existingPatch = readTextSafe(patchPath)
  // 重载/重新生成前自动回读空间官方「设置 → 模型」中新建或编辑的专属提供商，绝不覆盖丢失！
  let effectiveSpace = space
  let officialProvidersSynced = null
  if (existingPatch && !safeMode) {
    try {
      const synced = computeSyncedOfficialSpaceModels({
        mainHome,
        spaceHome,
        space,
        installAnchor: installInfo.installAnchor,
        excludeProviderIds: opts.removeCustomProviders || [],
        preserveProviderIds: opts.preserveCustomProviders || [],
      })
      if (synced.changed) {
        effectiveSpace = { ...space, models: synced.nextModels }
        officialProvidersSynced = synced
      }
    } catch {}
  }

  let syncedMainPiAiProviders = []
  const permissionDefaults = readSpacePermissionDefaults(existingPatch, installInfo.installAnchor)
  const managedYaml = buildManagedYamlBlock({
    space: effectiveSpace,
    mainHome,
    spaceHome,
    primaryCanonical: primaryCheck.canonical,
    extraCanonical,
    safeMode,
    mcpProxyUrl: isIsolated ? '' : mcpProxyUrl,
    mcpProxyToken,
    installAnchor: installInfo.installAnchor,
    permissionDefaults,
    bundles,
    isolatedPorts: effectiveIsolatedPorts,
    onSyncedMainProviders: (list) => { syncedMainPiAiProviders = list },
  })
  writeFileAtomic(patchPath, mergeManagedYaml(existingPatch, managedYaml))

  // 7b. 严格按当前空间 MCP 白名单初始化/同步空间官方「连接器」自定义 MCP 行（隔离模式全直连 + 智能防冲突覆写）
  const prevManagedMcp = [
    ...(Array.isArray(prevManifest?.managedWhitelistMcpServers) ? prevManifest.managedWhitelistMcpServers : []),
    ...(Array.isArray(prevManifest?.mirroredMainMcpServers) ? prevManifest.mirroredMainMcpServers : []),
  ]
  const mcpSyncRes = !safeMode
    ? syncWhitelistedMcpRowsToSpace({
      mainHome,
      space,
      prevManaged: prevManagedMcp,
      installAnchor: installInfo.installAnchor,
      modeTransition,
    })
    : { managed: prevManagedMcp, rewritten: [] }

  // 7c. 隔离模式仅当用户显式在高级选项开启「创建时继承主界面插件配置/plugin-data」且首次生成时，才执行一次性同步（Q11/Q13）
  if (!safeMode && isIsolated && isFirstGenerate && isoOpts.inheritPluginConfigsOnCreate === true && (space.plugins || []).length > 0) {
    try {
      syncPluginConfigsFromMain({
        mainHome,
        space: { ...space, isolatedPorts: effectiveIsolatedPorts },
        pluginIds: space.plugins || [],
        syncCordisConfig: true,
        syncPluginData: true,
        installAnchor: installInfo.installAnchor,
      })
    } catch {}
  }

  // 8. 同步工具可见性门控、必载技能 + 白名单技能（隔离物理复制 vs 普通软链）、轻量工具副本与 plugin-data Junction
  syncSpaceGateCatalog(mainHome, spaceHome, space)
  const skillSyncRes = syncSpaceSkillsDirectory({
    mainHome,
    spaceHome,
    space,
    physicalCopy: usePhysicalCopy,
    forceRefresh: forceRefreshAssets,
  })
  const localToolsCopyRes = usePhysicalCopy
    ? syncSpaceLocalToolsCopies({
      mainHome,
      spaceHome,
      allowedLocalTools: space.allowedLocalTools || [],
      forceRefresh: forceRefreshAssets,
    })
    : null

  if (!safeMode) {
    if (isIsolated) {
      // 隔离模式严禁挂载指向主界面的实时 sharedPluginData Junction
      detachSharedPluginDataJunctions({ mainHome, spaceHome, copyBeforeDetach: false })
    } else {
      syncSharedPluginDataJunctions({ mainHome, spaceHome, sharedPluginData: space.sharedPluginData || [] })
    }
  }

  // 9. 写入生成器元数据清单（用于检测主 profile 变更、隔离模式资产形态、防冲突改写与状态自检）
  const manifest = {
    version: 3,
    spaceId: space.id,
    generatedAt: new Date().toISOString(),
    safeMode: Boolean(safeMode),
    isolationMode: isIsolated ? 'isolated' : 'normal',
    isolationOptions: isoOpts,
    isolatedPorts: effectiveIsolatedPorts,
    physicalCopyPlugins: physicalCopyPlugins.map((p) => p.name),
    mcpConflictRewrites: mcpSyncRes.rewritten || [],
    skillsSyncMode: skillSyncRes.mode,
    localToolsPhysicalDir: localToolsCopyRes?.dir || null,
    mainProfileFingerprint: mainProfile.fingerprint,
    primaryCanonical: primaryCheck.canonical,
    extraCanonical,
    bundles,
    managedBundles,
    exclusivePlugins,
    managedWhitelistMcpServers: mcpSyncRes.managed,
    syncedMainPiAiProviders,
    syncedCustomPiAiProviders: (Array.isArray(effectiveSpace?.models?.customProviders) ? effectiveSpace.models.customProviders : []).map((p) => p?.id).filter(Boolean),
    skippedPlugins,
    agentsHome,
  }
  writeJsonAtomic(path.join(profileDir, 'manifest.json'), manifest)

  return {
    spaceHome,
    profileDir,
    bundles,
    primaryCanonical: primaryCheck.canonical,
    extraCanonical,
    snapshotDir,
    manifest,
    isolatedPorts: effectiveIsolatedPorts,
    isolatedPortsChanged: portAlloc.changed,
    officialProvidersSynced,
    initialCredSnapshot,
    physicalCopyPlugins,
    mcpConflictRewrites: mcpSyncRes.rewritten || [],
  }
}

/**
 * 主动从主界面刷新隔离空间的物理插件副本、物理 Skills 副本与轻量 JS 工具副本（Q9）。
 */
export function refreshIsolatedAssetsFromMain({ mainHome, space, allSpaces = [], installAnchor = null }) {
  if (!space || !space.id) throw new Error('缺少空间记录')
  const gen = generateSpaceProfile({
    space,
    mainHome,
    safeMode: false,
    createSnapshot: true,
    forceRefreshAssets: true,
    allSpaces,
    installAnchor,
  })
  return {
    ok: true,
    spaceId: space.id,
    refreshedPlugins: gen.physicalCopyPlugins || [],
    skillsSyncMode: gen.manifest?.skillsSyncMode || 'physical-copy',
    localToolsDir: gen.manifest?.localToolsPhysicalDir || null,
    snapshotDir: gen.snapshotDir,
  }
}

/**
 * 在「普通模式 ⇄ 隔离模式」之间执行平滑无损迁移（Q6 + Q7）：
 * - 普通 → 隔离：自动解绑并物理拷贝原 sharedPluginData Junction 数据、按高级选项拍增量凭据快照、分配防冲突端口、将托管白名单 MCP 转为直连并套用防冲突覆写、物理复制插件/Skills/轻量工具；
 * - 隔离 → 普通：恢复共享 MCP 池与分层凭据，同时完整保留本空间所有私有 Key 与本地 plugin-data。
 */
export function migrateSpaceIsolationMode({
  mainHome,
  space,
  fromMode = 'normal',
  toMode = 'isolated',
  allSpaces = [],
  installAnchor = null,
  removePlugins = [],
  mcpProxyUrl = '',
  mcpProxyToken = '',
  createSnapshot = true,
}) {
  if (!space || !space.id) throw new Error('缺少空间记录')
  const prev = normalizeIsolationMode(fromMode)
  const next = normalizeIsolationMode(toMode)
  const spaceHome = resolveSpaceHome(mainHome, space.id)
  const isoOpts = normalizeIsolationOptions(space.isolationOptions)
  const nextSpace = { ...space, isolationMode: next, isolationOptions: isoOpts }

  let detachedSharedData = { detached: [], copied: [] }
  let credentialSnapshot = null
  let modeTransition = null

  if (prev === 'normal' && next === 'isolated') {
    modeTransition = 'to-isolated'
    // 1. 原 sharedPluginData 实时 Junction 先物理拷贝进空间本地再解绑，确保零数据丢失
    detachedSharedData = detachSharedPluginDataJunctions({
      mainHome,
      spaceHome,
      copyBeforeDetach: true,
    })
    // 2. 自动对主界面凭据执行一次增量智能合并快照（保留本空间已有私有 Key）
    if (isoOpts.initialCredentialsSnapshot !== false) {
      try {
        credentialSnapshot = snapshotCredentialsFromMain({
          mainPath: path.join(path.resolve(mainHome), '.credentials.yaml'),
          localPath: path.join(spaceHome, '.credentials.local.yaml'),
          mode: 'merge',
          installAnchor,
        })
      } catch {}
    }
  } else if (prev === 'isolated' && next === 'normal') {
    modeTransition = 'to-normal'
  }

  const gen = generateSpaceProfile({
    space: nextSpace,
    mainHome,
    safeMode: false,
    mcpProxyUrl: next === 'isolated' ? '' : mcpProxyUrl,
    mcpProxyToken,
    createSnapshot,
    modeTransition,
    removePlugins,
    allSpaces,
    installAnchor,
  })

  return {
    ok: true,
    fromMode: prev,
    toMode: next,
    detachedSharedData,
    credentialSnapshot,
    bundles: gen.bundles,
    isolatedPorts: gen.isolatedPorts,
    isolatedPortsChanged: gen.isolatedPortsChanged,
    mcpConflictRewrites: gen.mcpConflictRewrites,
    physicalCopyPlugins: gen.physicalCopyPlugins,
    snapshotDir: gen.snapshotDir,
  }
}

/**
 * 用指定工作空间模板完整覆盖已有工作空间的全部 12 维配置与独立 App 设置（保留目录、历史会话与项目台账，改前自动拍快照）。
 */
export function applyTemplateConfigurationToSpace({
  mainHome,
  registry,
  spaceId,
  templateName,
  applyAppSettings = true,
  installAnchor = null,
  mcpProxyUrl = '',
  mcpProxyToken = '',
}) {
  if (!registry || !spaceId || !templateName) {
    throw new Error('缺少 registry / spaceId / templateName')
  }
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  ensureDir(profileDir)
  const snapshotDir = withSettingLock(spaceHome, () => {
    const template = applyAppSettings !== false && registry.getTemplate?.(templateName)?.appSettings?.agentPresets
    return writeProfileSnapshot(spaceHome, profileDir, template ? collectPresetChanges(spaceHome, { template }) : [])
  })

  const applied = registry.applyTemplateToSpace(spaceId, templateName)
  let updated = applied.space
  const prevMode = normalizeIsolationMode(applied.previous?.isolationMode)
  const nextMode = normalizeIsolationMode(updated.isolationMode)
  const allSpaces = registry.list({ includeArchived: true })

  let genRes = null
  const modeMigrated = prevMode !== nextMode
  if (modeMigrated) {
    genRes = migrateSpaceIsolationMode({
      mainHome,
      space: updated,
      fromMode: prevMode,
      toMode: nextMode,
      allSpaces,
      installAnchor,
      removePlugins: applied.removedPlugins,
      mcpProxyUrl,
      mcpProxyToken,
      createSnapshot: false, // 前面已拍快照
    })
  } else {
    genRes = generateSpaceProfile({
      space: updated,
      mainHome,
      safeMode: false,
      mcpProxyUrl: nextMode === 'isolated' ? '' : mcpProxyUrl,
      mcpProxyToken,
      createSnapshot: false,
      removePlugins: applied.removedPlugins,
      allSpaces,
      installAnchor,
    })
  }

  if (genRes?.isolatedPortsChanged && genRes.isolatedPorts) {
    updated = registry.update(updated.id, { isolatedPorts: genRes.isolatedPorts })
  }

  let appSettingsApplied = false
  if (applyAppSettings !== false && applied.template?.appSettings) {
    try {
      applyTemplateAppSettings({
        mainHome,
        spaceId: updated.id,
        appSettings: applied.template.appSettings,
      })
      appSettingsApplied = true
    } catch {}
  }

  return {
    ok: true,
    space: updated,
    previous: applied.previous,
    templateName: applied.template.name,
    removedPlugins: applied.removedPlugins,
    modeMigrated,
    fromMode: prevMode,
    toMode: nextMode,
    appSettingsApplied,
    snapshotDir,
    bundlesCount: Array.isArray(genRes?.bundles) ? genRes.bundles.length : 0,
  }
}
