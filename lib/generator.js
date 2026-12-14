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
import path from 'node:path'
import {
  ensureDir,
  readJsonSafe,
  readTextSafe,
  shortHash,
  writeFileAtomic,
  writeJsonAtomic,
} from './fs-utils.js'
import {
  PLUGIN_ROOT,
  canonicalizeDirectory,
  getAnchorRequire,
  resolveDshInstall,
  resolveSpaceAgentsHome,
  resolveSpaceHome,
  resolveSpaceSnapshotsDir,
} from './paths.js'
import { syncSpaceSkillsDirectory, WORKSPACE_MANAGEMENT_TOOLS } from './workspace-skill.js'

/** 通过主 Host HTTP 桥接从属模式共享数据的插件（严禁同时挂 Junction 双进程直写磁盘，Q79/Q81） */
export const BRIDGE_MANAGED_PLUGINS = new Set([
  'dsh-opencode-pool',
])

/**
 * 同步工作空间的通用 plugin-data 共享 Junction（Q81）。
 * - 仅对用户在 `sharedPluginData` 中显式勾选且不属于桥接托管的插件创建指向 `<mainHome>/plugin-data/<pkg>` 的 Junction；
 * - 取消勾选时仅摘除指向 mainHome 的符号链接/Junction，绝不触碰真实目录与主界面文件。
 */
export function syncSharedPluginDataJunctions({ mainHome, spaceHome, sharedPluginData = [] }) {
  if (!mainHome || !spaceHome) return { linked: [], unlinked: [] }
  const mainDataRoot = path.join(path.resolve(mainHome), 'plugin-data')
  const spaceDataRoot = path.join(path.resolve(spaceHome), 'plugin-data')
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
        const target = path.resolve(fs.readlinkSync(abs))
        if (target.toLowerCase().startsWith(mainDataRoot.toLowerCase()) && !wantSet.has(ent.name)) {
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
          const cur = path.resolve(fs.readlinkSync(dest))
          if (cur.toLowerCase() !== src.toLowerCase()) {
            fs.unlinkSync(dest)
            fs.symlinkSync(src, dest, 'junction')
          }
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
    const mainGateCatalog = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate', 'catalog.json')
    const spaceGateDir = path.join(path.resolve(spaceHome), 'plugin-data', 'dsh-int-tool-visibility-gate')
    const spaceGateCatalog = path.join(spaceGateDir, 'catalog.json')
    const base = readJsonSafe(spaceGateCatalog, null)
      || readJsonSafe(mainGateCatalog, null)
      || { version: 1, plugins: {}, unmatched: { policy: 'show-in-ungrouped' } }

    const pluginsMap = base.plugins && typeof base.plugins === 'object' ? { ...base.plugins } : {}
    pluginsMap['dsh-isolated-workspaces'] = {
      label: '工作空间管理',
      tools: [...WORKSPACE_MANAGEMENT_TOOLS],
    }
    delete pluginsMap['dsh-workspaces']
    const localTools = Array.isArray(space?.allowedLocalTools) ? [...space.allowedLocalTools] : []
    if (localTools.length > 0) {
      pluginsMap['dsh-isolated-workspaces-local-tools'] = {
        label: '工作空间轻量工具',
        tools: localTools,
      }
    } else {
      delete pluginsMap['dsh-isolated-workspaces-local-tools']
    }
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

/** 可从主界面同步进空间的 App 通用设置条目 ID（主题/字号/语言/快捷键/聊天交互/权限预设/终端/子代理等） */
const INHERITABLE_APP_SETTING_IDS = new Set([
  'ui-theme',
  'locale',
  'shortcuts',
  'ui-shortcuts',
  'ui-chat',
  'ui-conversation',
  'ui-settings',
  'ui-settings-general',
  'ui-settings-shell',
  'ui-settings-agent-loop',
  'ui-settings-subagent',
  'ui-settings-web-search',
  'ui-settings-session-log',
  'ui-agent-preset',
  'ui-permission',
  'permission',
  'pwsh-sandbox',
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
  'ui-settings-account',
  'dsh-workspaces',
  'dsh-isolated-workspaces',
])

/**
 * 读取主界面 `profiles/desktop/cordis.patch.yml` 中的 App 通用设置与本空间白名单插件配置，
 * 用于新空间首次自动继承或用户点击「从主界面同步 App 设置」时同步到空间独立配置中。
 */
export function readMainAppSettingsYaml({ mainHome, allowedPlugins = [], installAnchor = null }) {
  const mainPatchPath = path.join(path.resolve(mainHome), 'profiles', 'desktop', 'cordis.patch.yml')
  const raw = readTextSafe(mainPatchPath)
  if (!raw || !raw.trim()) return { yamlBlock: '', ids: [] }

  const req = getAnchorRequire(installAnchor)
  let yamlMod = null
  try {
    yamlMod = req ? req('yaml') : null
  } catch {
    yamlMod = null
  }
  if (!yamlMod || typeof yamlMod.parse !== 'function' || typeof yamlMod.stringify !== 'function') {
    return { yamlBlock: '', ids: [] }
  }

  let parsed = null
  try {
    parsed = yamlMod.parse(raw)
  } catch {
    return { yamlBlock: '', ids: [] }
  }
  if (!Array.isArray(parsed)) return { yamlBlock: '', ids: [] }

  const pluginSet = new Set(Array.isArray(allowedPlugins) ? allowedPlugins : [])
  const pickedById = new Map()

  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') continue
    const id = entry.id.trim()
    if (!id || id.startsWith('mcp') || NEVER_INHERIT_SETTING_IDS.has(id)) continue
    if (entry.disabled === true) continue
    if (!entry.config || typeof entry.config !== 'object' || Object.keys(entry.config).length === 0) continue

    const isAppSetting = INHERITABLE_APP_SETTING_IDS.has(id)
    const isWhitelistedPlugin = pluginSet.has(id) || (typeof entry.name === 'string' && pluginSet.has(entry.name))
    if (!isAppSetting && !isWhitelistedPlugin) continue

    // 只保留 id + config（不携带 name，避免与不同 profile 已有条目触发 name mismatch）
    pickedById.set(id, { id, config: entry.config })
  }

  const entries = [...pickedById.values()]
  if (entries.length === 0) return { yamlBlock: '', ids: [] }

  const dumped = yamlMod.stringify(entries).trimEnd()
  const yamlBlock = [
    APP_SETTINGS_START,
    '# 从主界面继承的 App 通用设置与白名单插件配置（可在本空间左下角官方「应用设置」中独立修改，绝不影响主界面）',
    dumped,
    APP_SETTINGS_END,
  ].join('\n')

  return { yamlBlock, ids: entries.map((e) => e.id) }
}

/**
 * 递归复制目录内容（安全跳过符号链接，用于同步主界面 `.agent-presets` 到空间）。
 */
function copyDirContentsSafe(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return 0
  ensureDir(destDir)
  let copied = 0
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, ent.name)
    const dst = path.join(destDir, ent.name)
    try {
      const st = fs.lstatSync(src)
      if (st.isSymbolicLink()) continue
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
 * 显式将主界面最新的 App 通用设置、白名单插件配置与 `.agent-presets` 同步到指定空间（保留工作空间托管块不变）。
 */
export function syncAppSettingsFromMain({ space, mainHome, installAnchor = null }) {
  if (!space || !space.id) throw new Error('缺少空间记录')
  const spaceHome = resolveSpaceHome(mainHome, space.id)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  ensureDir(profileDir)
  saveProfileSnapshot(spaceHome, profileDir)

  const inherited = readMainAppSettingsYaml({
    mainHome,
    allowedPlugins: space.plugins || [],
    installAnchor,
  })
  const existing = readTextSafe(patchPath) || ''

  if (inherited.yamlBlock) {
    let nextText
    const aStart = existing.indexOf(APP_SETTINGS_START)
    const aEnd = existing.indexOf(APP_SETTINGS_END)
    if (aStart !== -1 && aEnd !== -1 && aEnd > aStart) {
      const before = existing.slice(0, aStart).trimEnd()
      const after = existing.slice(aEnd + APP_SETTINGS_END.length).trimStart()
      nextText = [before, inherited.yamlBlock, after].filter(Boolean).join('\n\n') + '\n'
    } else {
      // 保留托管块并写入最新同步的 App 设置块（避免与旧手工条目重复 id 冲突）
      const mStart = existing.indexOf(MANAGED_START)
      const mEnd = existing.indexOf(MANAGED_END)
      const managedOnly = (mStart !== -1 && mEnd !== -1 && mEnd > mStart)
        ? existing.slice(mStart, mEnd + MANAGED_END.length).trimEnd()
        : existing.trimEnd()
      nextText = [managedOnly, inherited.yamlBlock].filter(Boolean).join('\n\n') + '\n'
    }
    writeFileAtomic(patchPath, nextText)
  }

  // 同步主界面 .agent-presets（Agent 预设文件），让空间里的 Agent 预设与主界面一致
  const presetsCopied = copyDirContentsSafe(
    path.join(path.resolve(mainHome), '.agent-presets'),
    path.join(spaceHome, '.agent-presets'),
  )

  return { ok: true, count: inherited.ids.length, ids: inherited.ids, presetsCopied }
}

/**
 * 将指定空间的 App 设置重置为干净默认（仅保留工作空间托管块，清除外部 App 设置覆写，改前自动留快照）。
 */
export function resetSpaceAppSettings({ space, mainHome }) {
  if (!space || !space.id) throw new Error('缺少空间记录')
  const spaceHome = resolveSpaceHome(mainHome, space.id)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  if (!fs.existsSync(patchPath)) return { ok: true, reset: false }
  saveProfileSnapshot(spaceHome, profileDir)
  const existing = readTextSafe(patchPath) || ''
  const mStart = existing.indexOf(MANAGED_START)
  const mEnd = existing.indexOf(MANAGED_END)
  if (mStart !== -1 && mEnd !== -1 && mEnd > mStart) {
    const managedOnly = existing.slice(mStart, mEnd + MANAGED_END.length).trimEnd() + '\n'
    writeFileAtomic(patchPath, managedOnly)
    return { ok: true, reset: true }
  }
  return { ok: true, reset: false }
}

/** 空间 web profile 必需的核心官方 bundle */
const CORE_WEB_BUNDLES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
]

/** 空间内强制禁止作为原生连接器挂载的 MCP 社区包（改由主 host 共享 MCP 池统一代理） */
const BLOCKED_NATIVE_MCP_PLUGINS = new Set([
  'dsh-mcp-connector',
])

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
          })
        }
      } catch {
        // 忽略扫描异常
      }
    }
  }

  // 2. 扫描主界面 desktop profile 中安装的全部社区、自制及额外官方插件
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
  if (!raw || !installAnchor) {
    return { piAiProviders: null, deepseekModels: null }
  }
  try {
    const yaml = getAnchorRequire(installAnchor)('yaml')
    const parse = yaml.parse || yaml.default?.parse
    const docs = parse(raw)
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
  } = params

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
    `# 自动由 dsh-isolated-workspaces 生成（spaceId=${space.id}, safeMode=${Boolean(safeMode)}）`,
    '# 警告：标记块内由生成器托管；如需手工覆盖，请写在标记块外部。',
    '',
    '# 1. 禁用官方单层 credentials，挂载双层只读凭据映射：主 home .credentials.yaml 只读热同步，仅本空间 Web 鉴权写入 localPath',
    '- id: credentials',
    '  disabled: true',
    '',
    '- insert:',
    '    - id: workspaces-credentials',
    `      name: ${yamlSingleQuote('dsh-isolated-workspaces/credentials-ro')}`,
    '      config:',
    `        mainPath: ${yamlSingleQuote(mainCredPath)}`,
    `        localPath: ${yamlSingleQuote(localCredPath)}`,
    '        watch: true',
    `        installAnchor: ${yamlSingleQuote(installAnchor || '')}`,
    '',
    '# 2. 原生多根沙箱策略（全部目录均已 realpathSync.native 规范化）',
    '- id: sandbox-policy',
    '  config:',
    "    mode: !!js \"process.env.DSH_PERMISSION_MODE ?? 'workspace-write'\"",
    `    workspaceRoot: ${yamlSingleQuote(primaryCanonical)}`,
    yamlField(4, 'additionalWritableRoots', extraCanonical),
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
    '',
    '# 4. 三处原生 MCP 清零（保持 mcp-manager 服务就绪避免 mcp-account pending，但将 servers 置空不启任何原生 MCP）',
    '- id: mcp-manager',
    '  config:',
    '    servers: {}',
    '',
    '# 5. 封堵 ~/.agents 穿透（P0-04 发现）：强制 skill-filesystem 隔离到 spaceHome/.agents',
    '- id: skill-filesystem',
    '  config:',
    `    agentsHome: ${yamlSingleQuote(agentsHome)}`,
  ]

  // 6. 同步主界面 LLM Provider 路由配置到空间（若配置了模型白名单则仅保留白名单涉及的 provider/model）
  if (mainLlm.piAiProviders && Object.keys(mainLlm.piAiProviders).length > 0) {
    const filteredProviders = {}
    for (const [provId, provCfg] of Object.entries(mainLlm.piAiProviders)) {
      if (!provCfg || typeof provCfg !== 'object') continue
      if (allowedModels.length === 0) {
        filteredProviders[provId] = provCfg
        continue
      }
      const origModels = Array.isArray(provCfg.models) ? provCfg.models : []
      const keptModels = origModels.filter((m) => {
        const mid = typeof m === 'string' ? m : (m?.id || m?.model || m?.name || '')
        return allowedModels.includes(`${provId}/${mid}`) || allowedModels.includes(mid)
      })
      const hasDirectMatch = allowedModels.some((x) => x.startsWith(`${provId}/`))
      if (keptModels.length > 0 || (origModels.length === 0 && hasDirectMatch)) {
        filteredProviders[provId] = origModels.length > 0 ? { ...provCfg, models: keptModels } : provCfg
      }
    }
    if (Object.keys(filteredProviders).length > 0) {
      lines.push(
        '',
        '# 6. 同步主界面已配置的第三方 LLM Provider 路由（已按空间白名单裁剪）',
        '- id: llm-pi-ai',
        '  config:',
        yamlField(4, 'providers', filteredProviders),
      )
    }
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

  // 8. 空间侧 dsh-workspaces 插件运行参数（注入 spaceId、主 home、共享 MCP 代理地址与只读令牌）
  lines.push(
    '',
    '# 8. 注入 dsh-isolated-workspaces 空间态运行参数',
    '- id: dsh-isolated-workspaces',
    '  config:',
    "    mode: 'space'",
    `    spaceId: ${yamlSingleQuote(space.id)}`,
    `    spaceName: ${yamlSingleQuote(space.name)}`,
    `    mainHome: ${yamlSingleQuote(path.resolve(mainHome))}`,
    `    spaceHome: ${yamlSingleQuote(path.resolve(spaceHome))}`,
    `    primaryDir: ${yamlSingleQuote(primaryCanonical)}`,
    yamlField(4, 'extraDirs', extraCanonical),
    `    safeMode: ${safeMode ? 'true' : 'false'}`,
    `    mcpProxyUrl: ${yamlSingleQuote(mcpProxyUrl || '')}`,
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
 * 在覆盖配置前，对当前空间 profile 拍一份快照，供坏插件崩空间时一键回滚（Q63）。
 * 最多保留最近 10 份快照。
 * @param {string} spaceHome 空间 home 目录
 * @param {string} profileDir 空间 profile 目录
 * @returns {string | null} 新快照目录路径（若首次生成无旧文件则返回 null）
 */
export function saveProfileSnapshot(spaceHome, profileDir) {
  const pkgFile = path.join(profileDir, 'package.json')
  const patchFile = path.join(profileDir, 'cordis.patch.yml')
  if (!fs.existsSync(pkgFile) && !fs.existsSync(patchFile)) {
    return null
  }
  const snapRoot = resolveSpaceSnapshotsDir(spaceHome)
  ensureDir(snapRoot)
  const snapId = `snap-${Date.now()}-${shortHash(`${Math.random()}`, 6)}`
  const snapDir = path.join(snapRoot, snapId)
  ensureDir(snapDir)
  for (const fname of ['package.json', 'cordis.patch.yml', 'manifest.json']) {
    const src = path.join(profileDir, fname)
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(snapDir, fname))
    }
  }
  // 清理超过 10 份的旧快照
  try {
    const dirs = fs.readdirSync(snapRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('snap-'))
      .map((d) => d.name)
      .sort()
    while (dirs.length > 10) {
      const oldest = dirs.shift()
      if (oldest) fs.rmSync(path.join(snapRoot, oldest), { recursive: true, force: true })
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
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const snapRoot = resolveSpaceSnapshotsDir(spaceHome)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  if (!fs.existsSync(snapRoot)) {
    return { ok: false, reason: '没有可回滚的历史配置快照' }
  }
  const dirs = fs.readdirSync(snapRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('snap-'))
    .map((d) => d.name)
    .sort()
  if (dirs.length === 0) {
    return { ok: false, reason: '快照目录为空' }
  }
  const latest = dirs[dirs.length - 1]
  const snapDir = path.join(snapRoot, latest)
  ensureDir(profileDir)
  for (const fname of ['package.json', 'cordis.patch.yml', 'manifest.json']) {
    const src = path.join(snapDir, fname)
    if (fs.existsSync(src)) {
      writeFileAtomic(path.join(profileDir, fname), fs.readFileSync(src, 'utf8'))
    }
  }
  return { ok: true, restoredFrom: latest }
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
  } = opts

  if (!space || !space.id) {
    throw new Error('generateSpaceProfile: 缺少有效的空间记录')
  }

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
  ensureDir(profileDir)
  ensureDir(agentsHome)

  // 1. 生成前拍快照（供崩空间回滚）
  const snapshotDir = createSnapshot ? saveProfileSnapshot(spaceHome, profileDir) : null

  // 2. 解析主 profile 与本插件路径
  const mainProfile = readMainProfileManifest(mainHome)
  const mainProfileDir = path.dirname(mainProfile.pkgPath)
  const installInfo = resolveDshInstall({ installAnchor: opts.installAnchor })

  // 3. 计算最终白名单 bundles 与 dependencies（真卸载语义）
  const bundles = [...CORE_WEB_BUNDLES]
  const dependencies = {}
  const skippedPlugins = []

  // 总是挂载本插件 dsh-isolated-workspaces（负责空间侧凭据只读代理、多根沙箱、共享 MCP 客户端、两层上下文、UI）
  const selfLink = `link:${PLUGIN_ROOT.replace(/\\/g, '/')}`
  dependencies['dsh-isolated-workspaces'] = selfLink
  bundles.push('dsh-isolated-workspaces')

  if (!safeMode) {
    const whitelist = new Set(space.plugins || [])
    const officialCatalog = collectAllPluginsCatalog(mainHome, installInfo.installAnchor)
    const officialAvailable = new Set(officialCatalog.filter((p) => p.source === 'official').map((p) => p.id))
    const availableInMain = new Set(mainProfile.bundles)

    // 先保留主界面中已有顺序的已选插件，再追加用户额外勾选的官方内置可选插件（由安装锚点零开销解析）
    const orderedCandidates = [
      ...mainProfile.bundles,
      ...[...whitelist].filter((pkgName) => !availableInMain.has(pkgName) && officialAvailable.has(pkgName)),
    ]

    for (const pkgName of orderedCandidates) {
      if (CORE_WEB_BUNDLES.includes(pkgName)) continue
      if (DESKTOP_ONLY_BUNDLES.has(pkgName)) continue
      if (pkgName === 'dsh-isolated-workspaces' || pkgName === 'dsh-workspaces') continue
      if (BLOCKED_NATIVE_MCP_PLUGINS.has(pkgName)) continue
      if (!whitelist.has(pkgName)) continue
      if (bundles.includes(pkgName)) continue

      bundles.push(pkgName)
      if (mainProfile.dependencies[pkgName]) {
        dependencies[pkgName] = normalizeDependencySpec(mainProfile.dependencies[pkgName], mainProfileDir)
      }
    }
    // 记录白名单里选中、但既不在主 profile 也不是官方内置可选包的插件（用于主界面变动标灰提示，Q38）
    for (const pkgName of whitelist) {
      if (
        !CORE_WEB_BUNDLES.includes(pkgName)
        && !DESKTOP_ONLY_BUNDLES.has(pkgName)
        && pkgName !== 'dsh-isolated-workspaces'
        && pkgName !== 'dsh-workspaces'
        && !BLOCKED_NATIVE_MCP_PLUGINS.has(pkgName)
        && !availableInMain.has(pkgName)
        && !officialAvailable.has(pkgName)
      ) {
        skippedPlugins.push(pkgName)
      }
    }
  }

  // 4. 写入 package.json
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

  // 5. 写入 pnpm-workspace.yaml（仅不存在时创建，同官方约定）
  const pnpmWorkspacePath = path.join(profileDir, 'pnpm-workspace.yaml')
  if (!fs.existsSync(pnpmWorkspacePath)) {
    writeFileAtomic(pnpmWorkspacePath, 'nodeLinker: hoisted\nautoInstallPeers: false\n')
  }

  // 6. 建立本插件 node_modules 联接，确保无需额外跑 pnpm 即可直接解析 dsh-isolated-workspaces 与其子导出
  const nodeModulesDir = path.join(profileDir, 'node_modules')
  ensureDir(nodeModulesDir)
  const selfModuleLink = path.join(nodeModulesDir, 'dsh-isolated-workspaces')
  try {
    if (fs.existsSync(selfModuleLink)) {
      const st = fs.lstatSync(selfModuleLink)
      if (st.isSymbolicLink()) {
        const curTarget = fs.readlinkSync(selfModuleLink)
        if (path.resolve(curTarget) !== path.resolve(PLUGIN_ROOT)) {
          fs.rmSync(selfModuleLink, { recursive: true, force: true })
          fs.symlinkSync(PLUGIN_ROOT, selfModuleLink, 'junction')
        }
      }
    } else {
      fs.symlinkSync(PLUGIN_ROOT, selfModuleLink, 'junction')
    }
  } catch (err) {
    throw new Error(`无法在空间 profile 建立 dsh-isolated-workspaces junction 联接: ${err?.message || err}`)
  }

  // 为已放行且主 profile node_modules 中存在的插件建立轻量 junction（避免每开一个空间都重跑 pnpm install）
  const mainNodeModules = path.join(mainProfileDir, 'node_modules')
  for (const pkgName of bundles) {
    if (pkgName.startsWith('@deepseek-ai/') || pkgName === 'dsh-isolated-workspaces' || pkgName === 'dsh-workspaces') continue
    const srcPkgDir = path.join(mainNodeModules, ...pkgName.split('/'))
    if (!fs.existsSync(srcPkgDir)) continue
    const destPkgDir = path.join(nodeModulesDir, ...pkgName.split('/'))
    ensureDir(path.dirname(destPkgDir))
    try {
      if (!fs.existsSync(destPkgDir)) {
        const realSrc = fs.realpathSync.native(srcPkgDir)
        fs.symlinkSync(realSrc, destPkgDir, 'junction')
      }
    } catch {
      // 个别插件链接失败留待 pnpm 兜底，不阻断核心生成
    }
  }

  // 7. 幂等生成 cordis.patch.yml（每空间默认保持干净独立的 App 设置，绝不静默覆盖；仅当用户主动点击同步按钮时才从主界面同步）
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const existingPatch = readTextSafe(patchPath)
  const managedYaml = buildManagedYamlBlock({
    space,
    mainHome,
    spaceHome,
    primaryCanonical: primaryCheck.canonical,
    extraCanonical,
    safeMode,
    mcpProxyUrl,
    mcpProxyToken,
    installAnchor: installInfo.installAnchor,
  })
  writeFileAtomic(patchPath, mergeManagedYaml(existingPatch, managedYaml))

  // 8. 同步工具可见性门控分组表 catalog.json（含「工作空间管理」6 工具与轻量工具组）、
  //    必载技能 dsh-workspace-guide + 白名单技能目录，以及用户勾选的共享 plugin-data Junction
  syncSpaceGateCatalog(mainHome, spaceHome, space)
  syncSpaceSkillsDirectory({ mainHome, spaceHome, space })
  if (!safeMode) {
    syncSharedPluginDataJunctions({ mainHome, spaceHome, sharedPluginData: space.sharedPluginData || [] })
  }

  // 9. 写入生成器元数据清单（用于检测主 profile 变更与状态自检）
  const manifest = {
    version: 1,
    spaceId: space.id,
    generatedAt: new Date().toISOString(),
    safeMode: Boolean(safeMode),
    mainProfileFingerprint: mainProfile.fingerprint,
    primaryCanonical: primaryCheck.canonical,
    extraCanonical,
    bundles,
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
  }
}
