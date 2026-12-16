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
import os from 'node:os'
import path from 'node:path'
import { WorkspaceCredentialsProvider } from './credentials-ro.js'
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
    const mainGateCatalog = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate', 'catalog.json')
    const spaceGateDir = path.join(path.resolve(spaceHome), 'plugin-data', 'dsh-int-tool-visibility-gate')
    const spaceGateCatalog = path.join(spaceGateDir, 'catalog.json')
    const base = readJsonSafe(spaceGateCatalog, null)
      || readJsonSafe(mainGateCatalog, null)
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
    const req = getAnchorRequire(installAnchor)
    const yamlMod = req ? req('yaml') : null
    if (yamlMod && typeof yamlMod.parse === 'function') {
      parsed = yamlMod.parse(outside)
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
 * 读取主界面 `profiles/desktop/cordis.patch.yml` 中的 App 通用设置与本空间白名单插件配置，
 * 用于新空间首次自动继承或用户点击「从主界面同步 App 设置」时同步到空间独立配置中。
 */
export function readMainAppSettingsYaml({ mainHome, allowedPlugins = [], installAnchor = null }) {
  const mainPatchPath = path.join(path.resolve(mainHome), 'profiles', 'desktop', 'cordis.patch.yml')
  const raw = readTextSafe(mainPatchPath)
  if (!raw || !raw.trim()) return { yamlBlock: '', ids: [], entries: [] }

  const req = getAnchorRequire(installAnchor)
  let yamlMod = null
  try {
    yamlMod = req ? req('yaml') : null
  } catch {
    yamlMod = null
  }
  if (!yamlMod || typeof yamlMod.parse !== 'function' || typeof yamlMod.stringify !== 'function') {
    return { yamlBlock: '', ids: [], entries: [] }
  }

  let parsed = null
  try {
    parsed = yamlMod.parse(raw)
  } catch {
    return { yamlBlock: '', ids: [], entries: [] }
  }
  if (!Array.isArray(parsed)) return { yamlBlock: '', ids: [], entries: [] }

  const pluginSet = new Set(Array.isArray(allowedPlugins) ? allowedPlugins : [])
  const pickedById = new Map()

  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') continue
    const id = entry.id.trim()
    if (!id || id.startsWith('mcp') || NEVER_INHERIT_SETTING_IDS.has(id)) continue
    if (entry.disabled === true) continue
    if (!entry.config || typeof entry.config !== 'object' || Object.keys(entry.config).length === 0) continue

    const isAppSetting = isInheritableOfficialSettingEntry(entry)
    const isWhitelistedPlugin = pluginSet.has(id) || (typeof entry.name === 'string' && pluginSet.has(entry.name))
    if (!isAppSetting && !isWhitelistedPlugin) continue

    // 只保留 id + config（不携带 name，避免与不同 profile 已有条目触发 name mismatch）
    pickedById.set(id, { id, config: entry.config })
  }

  // 若主界面未在 cordis.patch.yml 中显式写入 locale，则从桌面端 locale-cache 兜底同步界面语言
  if (!pickedById.has('locale')) {
    const cachedLocale = readDesktopCachedLocale()
    if (cachedLocale) {
      pickedById.set('locale', { id: 'locale', config: { preference: cachedLocale } })
    }
  }

  const entries = [...pickedById.values()]
  if (entries.length === 0) return { yamlBlock: '', ids: [], entries: [] }

  const dumped = yamlMod.stringify(entries).trimEnd()
  const yamlBlock = [
    APP_SETTINGS_START,
    '# 从主界面继承的 App 通用设置与白名单插件配置（可在本空间左下角官方「应用设置」中独立修改，绝不影响主界面）',
    dumped,
    APP_SETTINGS_END,
  ].join('\n')

  return { yamlBlock, ids: entries.map((e) => e.id), entries }
}

/**
 * 过滤托管块与同步块外部残余 YAML 中的重复设置条目，防止用户在空间曾改过的尾部旧条目把刚同步的值反覆盖。
 */
function stripOverlappingEntriesFromYaml(extraYaml, syncedIds, installAnchor) {
  const trimmed = String(extraYaml || '').trim()
  if (!trimmed) return ''
  const req = getAnchorRequire(installAnchor)
  let yamlMod = null
  try {
    yamlMod = req ? req('yaml') : null
  } catch {
    yamlMod = null
  }
  if (!yamlMod || typeof yamlMod.parse !== 'function' || typeof yamlMod.stringify !== 'function') {
    return ''
  }
  try {
    const parsed = yamlMod.parse(trimmed)
    if (!Array.isArray(parsed)) return ''
    const syncedSet = new Set(syncedIds || [])
    const kept = parsed.filter((entry) => {
      if (!entry || typeof entry !== 'object') return false
      if (typeof entry.id === 'string') {
        const id = entry.id.trim()
        // 已在本次同步里的条目，或官方通用设置项（主界面可能已恢复默认）一律交由最新同步块接管
        if (syncedSet.has(id) || isInheritableOfficialSettingEntry(entry)) return false
      }
      return true
    })
    return kept.length > 0 ? yamlMod.stringify(kept).trimEnd() : ''
  } catch {
    return ''
  }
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
    const mStart = existing.indexOf(MANAGED_START)
    const mEnd = existing.indexOf(MANAGED_END)
    const managedOnly = (mStart !== -1 && mEnd !== -1 && mEnd > mStart)
      ? existing.slice(mStart, mEnd + MANAGED_END.length).trimEnd()
      : ''

    // 提取托管块与旧同步块之外的自定义残余 YAML，剔除与本次同步重叠的旧设置条目防止尾部条目反覆盖
    let outsideRaw = (mStart !== -1 && mEnd !== -1 && mEnd > mStart)
      ? `${existing.slice(0, mStart)}\n${existing.slice(mEnd + MANAGED_END.length)}`
      : existing
    const aStart = outsideRaw.indexOf(APP_SETTINGS_START)
    const aEnd = outsideRaw.indexOf(APP_SETTINGS_END)
    if (aStart !== -1 && aEnd !== -1 && aEnd > aStart) {
      outsideRaw = `${outsideRaw.slice(0, aStart)}\n${outsideRaw.slice(aEnd + APP_SETTINGS_END.length)}`
    }
    const keptCustomYaml = stripOverlappingEntriesFromYaml(outsideRaw, inherited.ids, installAnchor)

    // 若同步后的 permission 变更了 defaultPreset，同步更新托管块中的 sandbox-policy 与 approval 默认回退模式
    const permDefaults = readSpacePermissionDefaults(inherited.yamlBlock, installAnchor)
    const finalManaged = alignManagedBlockPermission(managedOnly, permDefaults)

    const nextText = [finalManaged, keptCustomYaml, inherited.yamlBlock].filter(Boolean).join('\n\n') + '\n'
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
    const managedOnly = alignManagedBlockPermission(
      existing.slice(mStart, mEnd + MANAGED_END.length).trimEnd(),
      null,
    ) + '\n'
    writeFileAtomic(patchPath, managedOnly)
    return { ok: true, reset: true }
  }
  return { ok: true, reset: false }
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

  const rawPatch = readTextSafe(patchPath)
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
          } else if (st.isFile() && st.size <= MAX_PRESET_FILE_BYTES && totalBytes + st.size <= MAX_PRESET_TOTAL_BYTES) {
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
  let appliedYaml = false

  const outsideYaml = typeof appSettings.cordisOutsideYaml === 'string' ? appSettings.cordisOutsideYaml.trim() : ''
  if (outsideYaml && fs.existsSync(patchPath)) {
    const existing = readTextSafe(patchPath) || ''
    const mStart = existing.indexOf(MANAGED_START)
    const mEnd = existing.indexOf(MANAGED_END)
    const rawManaged = (mStart !== -1 && mEnd !== -1 && mEnd > mStart)
      ? existing.slice(mStart, mEnd + MANAGED_END.length).trimEnd()
      : existing.trimEnd()
    const permDefaults = readSpacePermissionDefaults(outsideYaml, null)
    const managedOnly = alignManagedBlockPermission(rawManaged, permDefaults)
    writeFileAtomic(patchPath, `${managedOnly}\n\n${outsideYaml}\n`)
    appliedYaml = true
  }

  let presetsRestored = 0
  const presets = appSettings.agentPresets && typeof appSettings.agentPresets === 'object' ? appSettings.agentPresets : null
  if (presets && !isLink(path.join(spaceHome, '.agent-presets'))) {
    const presetsRoot = path.join(spaceHome, '.agent-presets')
    ensureDir(presetsRoot)
    let totalBytes = 0
    for (const [relPath, text] of Object.entries(presets)) {
      if (typeof text !== 'string' || text.includes('\0')) continue
      const size = Buffer.byteLength(text)
      if (size > MAX_PRESET_FILE_BYTES || totalBytes + size > MAX_PRESET_TOTAL_BYTES) continue
      const parts = relPath.split(/[/\\]/)
      if (parts.some((part) => !part || part === '.' || part === '..' || /[:\0]/.test(part))) continue
      try {
        let absTarget = presetsRoot
        let linked = false
        for (const part of parts) {
          absTarget = path.join(absTarget, part)
          if (isLink(absTarget)) { linked = true; break }
        }
        if (linked) continue
        ensureDir(path.dirname(absTarget))
        writeFileAtomic(absTarget, text)
        totalBytes += size
        presetsRestored++
      } catch {}
    }
  }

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

  return { appliedYaml, presetsRestored, exclusivePluginsRestored }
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
function extractMcpServersFromPatchDocs(docs) {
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
        disabledById.set(rowId, sub.disabled === true)
      }
    }
    // 3. 顶层声明或覆盖条目（例如官方连接器切换开关时写入 `- id: mcp-server-xxx \n disabled: true`）
    if (entry.id && (entry.name === MCP_SERVER_ROW_PLUGIN || entry.name === '@deepseek-ai/dsh-mcp-client' || byId.has(entry.id))) {
      if (typeof entry.disabled === 'boolean') disabledById.set(entry.id, entry.disabled)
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
export function collectMainConfiguredMcpServers(mainHome, installAnchor = null) {
  const mainPatchPath = path.join(path.resolve(mainHome), 'profiles', 'desktop', 'cordis.patch.yml')
  const raw = readTextSafe(mainPatchPath)
  if (!raw || !raw.trim()) return []

  const installInfo = resolveDshInstall({ installAnchor })
  let yamlMod = null
  try {
    const req = getAnchorRequire(installInfo.installAnchor)
    yamlMod = req ? req('yaml') : null
  } catch {}
  if (!yamlMod || typeof yamlMod.parse !== 'function') return []

  try {
    const docs = yamlMod.parse(raw)
    const map = extractMcpServersFromPatchDocs(docs)
    return [...map.values()]
      .map((item) => ({
        server: item.server,
        groupId: `mcp:${item.server}`,
        mainDisabled: item.disabled,
        source: item.source,
        config: item.config,
      }))
      .sort((a, b) => a.server.localeCompare(b.server))
  } catch {
    return []
  }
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
  let yamlMod = null
  try {
    const req = getAnchorRequire(installInfo.installAnchor)
    yamlMod = req ? req('yaml') : null
  } catch {}
  if (!yamlMod || typeof yamlMod.parse !== 'function') return {}
  try {
    const docs = yamlMod.parse(outside)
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
export function syncWhitelistedMcpRowsToSpace({ mainHome, space, prevManaged = null, installAnchor = null, updateManifest = false }) {
  if (!space || !space.id) return { managed: [], added: [], removed: [] }
  const spaceHome = resolveSpaceHome(mainHome, space.id)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const manifestPath = path.join(profileDir, 'manifest.json')
  if (!fs.existsSync(patchPath)) return { managed: [], added: [], removed: [] }

  const installInfo = resolveDshInstall({ installAnchor })
  let yamlMod = null
  try {
    const req = getAnchorRequire(installInfo.installAnchor)
    yamlMod = req ? req('yaml') : null
  } catch {}
  if (!yamlMod || typeof yamlMod.parse !== 'function' || typeof yamlMod.stringify !== 'function') {
    return { managed: [], added: [], removed: [] }
  }

  const existingManifest = readJsonSafe(manifestPath, null)
  const prevManagedList = Array.isArray(prevManaged)
    ? prevManaged
    : [
      ...(Array.isArray(existingManifest?.managedWhitelistMcpServers) ? existingManifest.managedWhitelistMcpServers : []),
      ...(Array.isArray(existingManifest?.mirroredMainMcpServers) ? existingManifest.mirroredMainMcpServers : []),
    ]
  const prevManagedSet = new Set(prevManagedList.filter((x) => typeof x === 'string' && x.trim()))

  const mainServers = collectMainConfiguredMcpServers(mainHome, installInfo.installAnchor)
  const whitelistedServers = resolveWhitelistedMainMcpServers(space, mainServers)
  const whitelistedNameSet = new Set(whitelistedServers.map((s) => s.server))

  // 需要从空间连接器移除的集合：此前由白名单托管、现已从白名单移出的服务器
  const toRemoveNames = new Set([...prevManagedSet].filter((name) => !whitelistedNameSet.has(name)))

  const existing = readTextSafe(patchPath) || ''
  const mStart = existing.indexOf(MANAGED_START)
  const mEnd = existing.indexOf(MANAGED_END)
  const managedOnly = (mStart !== -1 && mEnd !== -1 && mEnd > mStart)
    ? existing.slice(mStart, mEnd + MANAGED_END.length).trimEnd()
    : ''
  const outsideRaw = (mStart !== -1 && mEnd !== -1 && mEnd > mStart)
    ? `${existing.slice(0, mStart)}\n${existing.slice(mEnd + MANAGED_END.length)}`.trim()
    : existing.trim()

  // 保留 APP_SETTINGS 注释块不受 stringify 破坏（只改外部非 APP_SETTINGS 区域中的 MCP 行）
  const aStart = outsideRaw.indexOf(APP_SETTINGS_START)
  const aEnd = outsideRaw.indexOf(APP_SETTINGS_END)
  const appSettingsBlock = (aStart !== -1 && aEnd !== -1 && aEnd > aStart)
    ? outsideRaw.slice(aStart, aEnd + APP_SETTINGS_END.length).trim()
    : ''
  const extraRaw = (aStart !== -1 && aEnd !== -1 && aEnd > aStart)
    ? `${outsideRaw.slice(0, aStart)}\n${outsideRaw.slice(aEnd + APP_SETTINGS_END.length)}`.trim()
    : outsideRaw

  let extraDocs = []
  if (extraRaw) {
    try {
      const p = yamlMod.parse(extraRaw)
      if (Array.isArray(p)) extraDocs = p
    } catch {}
  }

  const removed = []
  const existingNames = new Set()

  // 1. 移除已退出白名单的托管 MCP 行，同时收集保留下来的所有现有 MCP 行名（含空间独属 MCP）
  extraDocs = extraDocs.filter((entry) => {
    if (!entry || typeof entry !== 'object') return false
    if (entry.id && !Array.isArray(entry.insert)) {
      const srvFromId = String(entry.id).startsWith('mcp-server-') ? String(entry.id).slice('mcp-server-'.length) : null
      if (srvFromId && toRemoveNames.has(srvFromId)) {
        if (!removed.includes(srvFromId)) removed.push(srvFromId)
        return false
      }
      if (entry.name === MCP_SERVER_ROW_PLUGIN) {
        const sName = String(entry.config?.serverName || srvFromId || '').trim()
        if (sName) existingNames.add(sName)
      }
    }
    if (Array.isArray(entry.insert)) {
      const nextInsert = []
      for (const sub of entry.insert) {
        if (sub && sub.name === MCP_SERVER_ROW_PLUGIN) {
          const sName = String(sub.config?.serverName || (String(sub.id || '').startsWith('mcp-server-') ? String(sub.id).slice('mcp-server-'.length) : '')).trim()
          if (sName && toRemoveNames.has(sName)) {
            if (!removed.includes(sName)) removed.push(sName)
            continue
          }
          if (sName) existingNames.add(sName)
        }
        nextInsert.push(sub)
      }
      entry.insert = nextInsert
      if (entry.insert.length === 0) return false
    }
    return true
  })

  // 2. 将白名单新增且空间尚未存在的 MCP 写入空间连接器
  const rowsToAdd = []
  const added = []
  for (const srv of whitelistedServers) {
    if (existingNames.has(srv.server)) continue
    const row = {
      id: `mcp-server-${srv.server}`,
      name: MCP_SERVER_ROW_PLUGIN,
      // 主界面已启用 -> 默认 disabled: true 走主 Host 共享池（省进程不撞锁，拨开即可切空间直连）；
      // 主界面已禁用/未启用 -> 默认开启，直接在本空间独立直连生效！
      ...(srv.mainDisabled ? {} : { disabled: true }),
      config: normalizeMcpRowConfig(srv.server, srv.config),
    }
    rowsToAdd.push(row)
    added.push(srv.server)
  }

  if (rowsToAdd.length > 0) {
    const existingInsert = extraDocs.find((e) => Array.isArray(e?.insert) && e.insert.some((s) => s?.name === MCP_SERVER_ROW_PLUGIN))
    if (existingInsert) {
      existingInsert.insert.push(...rowsToAdd)
    } else {
      extraDocs.push({ insert: rowsToAdd })
    }
  }

  if (added.length > 0 || removed.length > 0) {
    const nextExtra = extraDocs.length > 0 ? yamlMod.stringify(extraDocs).trimEnd() : ''
    const nextText = [managedOnly, appSettingsBlock, nextExtra].filter(Boolean).join('\n\n') + '\n'
    writeFileAtomic(patchPath, nextText)
  }

  const managed = [...whitelistedNameSet].sort()
  if (updateManifest && existingManifest && typeof existingManifest === 'object') {
    existingManifest.managedWhitelistMcpServers = managed
    delete existingManifest.mirroredMainMcpServers
    writeJsonAtomic(manifestPath, existingManifest)
  }

  return { managed, added, removed }
}

/**
 * 将单个 MCP 服务器配置以官方 `0.3.0-rc.2` `@deepseek-ai/dsh-mcp-manager/server` 行格式写入/启用至指定空间
 * （与空间官方「插件 → 连接器」100% 实时互通，绝不影响主界面）。
 */
export function addDirectMcpToSpace({ mainHome, spaceId, serverName, serverConfig, installAnchor = null }) {
  const name = String(serverName || '').trim()
  if (!name) throw new Error('缺少 MCP 服务器名称')
  if (!serverConfig || typeof serverConfig !== 'object') throw new Error('缺少有效的 MCP 服务器配置')
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  ensureDir(profileDir)
  saveProfileSnapshot(spaceHome, profileDir)

  const installInfo = resolveDshInstall({ installAnchor })
  const req = getAnchorRequire(installInfo.installAnchor)
  const yamlMod = req ? req('yaml') : null
  if (!yamlMod || typeof yamlMod.parse !== 'function' || typeof yamlMod.stringify !== 'function') {
    throw new Error('无法加载内置 yaml 模块')
  }

  const existing = readTextSafe(patchPath) || ''
  const mStart = existing.indexOf(MANAGED_START)
  const mEnd = existing.indexOf(MANAGED_END)
  const managedOnly = (mStart !== -1 && mEnd !== -1 && mEnd > mStart)
    ? existing.slice(mStart, mEnd + MANAGED_END.length).trimEnd()
    : ''
  const outsideRaw = (mStart !== -1 && mEnd !== -1 && mEnd > mStart)
    ? `${existing.slice(0, mStart)}\n${existing.slice(mEnd + MANAGED_END.length)}`.trim()
    : existing.trim()

  const rowId = `mcp-server-${name}`
  const cleanCfg = normalizeMcpRowConfig(name, serverConfig)
  let outsideDocs = []
  if (outsideRaw) {
    try {
      const p = yamlMod.parse(outsideRaw)
      if (Array.isArray(p)) outsideDocs = p
    } catch {}
  }

  // 清除旧版 mcp-manager.config.servers 中同名项，避免官方 mcpManager.register 报同名冲突
  for (const entry of outsideDocs) {
    if (entry && entry.id === 'mcp-manager' && entry.config?.servers && Object.prototype.hasOwnProperty.call(entry.config.servers, name)) {
      delete entry.config.servers[name]
    }
  }
  // 清除任何顶层针对该 rowId 的 disabled 覆盖项，并在现有 insert 行中原地更新并启用
  let updatedExisting = false
  outsideDocs = outsideDocs.filter((entry) => {
    if (!entry || typeof entry !== 'object') return false
    if (entry.id === 'mcp-manager' && entry.config?.servers && Object.keys(entry.config.servers).length === 0) return false
    if (entry.id === rowId && !Array.isArray(entry.insert)) return false
    if (Array.isArray(entry.insert)) {
      for (const sub of entry.insert) {
        if (sub && (sub.id === rowId || (sub.name === MCP_SERVER_ROW_PLUGIN && sub.config?.serverName === name))) {
          sub.id = rowId
          sub.name = MCP_SERVER_ROW_PLUGIN
          delete sub.disabled
          sub.config = cleanCfg
          updatedExisting = true
        }
      }
    }
    return true
  })

  if (!updatedExisting) {
    const existingInsert = outsideDocs.find((e) => Array.isArray(e?.insert) && e.insert.some((s) => s?.name === MCP_SERVER_ROW_PLUGIN))
    const newRow = { id: rowId, name: MCP_SERVER_ROW_PLUGIN, config: cleanCfg }
    if (existingInsert) {
      existingInsert.insert.push(newRow)
    } else {
      outsideDocs.push({ insert: [newRow] })
    }
  }

  const nextOutside = yamlMod.stringify(outsideDocs).trimEnd()
  const nextText = [managedOnly, nextOutside].filter(Boolean).join('\n\n') + '\n'
  writeFileAtomic(patchPath, nextText)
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
  saveProfileSnapshot(spaceHome, profileDir)

  const installInfo = resolveDshInstall({ installAnchor })
  const req = getAnchorRequire(installInfo.installAnchor)
  const yamlMod = req ? req('yaml') : null
  if (!yamlMod || typeof yamlMod.parse !== 'function' || typeof yamlMod.stringify !== 'function') {
    throw new Error('无法加载内置 yaml 模块')
  }

  const existing = readTextSafe(patchPath) || ''
  const mStart = existing.indexOf(MANAGED_START)
  const mEnd = existing.indexOf(MANAGED_END)
  const managedOnly = (mStart !== -1 && mEnd !== -1 && mEnd > mStart)
    ? existing.slice(mStart, mEnd + MANAGED_END.length).trimEnd()
    : ''
  const outsideRaw = (mStart !== -1 && mEnd !== -1 && mEnd > mStart)
    ? `${existing.slice(0, mStart)}\n${existing.slice(mEnd + MANAGED_END.length)}`.trim()
    : existing.trim()

  let outsideDocs = []
  try {
    const p = yamlMod.parse(outsideRaw)
    if (Array.isArray(p)) outsideDocs = p
  } catch {}

  const rowId = `mcp-server-${name}`
  const spaceRec = readJsonSafe(path.join(spaceHome, 'workspace.json'), null)
  const mainServers = collectMainConfiguredMcpServers(mainHome, installInfo.installAnchor)
  const whitelistedMain = new Set(resolveWhitelistedMainMcpServers(spaceRec, mainServers).map((x) => x.server))
  const keepAsDisabledRow = whitelistedMain.has(name)
  let removed = false

  outsideDocs = outsideDocs.filter((entry) => {
    if (!entry || typeof entry !== 'object') return false
    if (entry.id === 'mcp-manager' && entry.config?.servers && Object.prototype.hasOwnProperty.call(entry.config.servers, name)) {
      delete entry.config.servers[name]
      removed = true
      if (Object.keys(entry.config.servers).length === 0) return false
    }
    if (entry.id === rowId && !Array.isArray(entry.insert)) {
      removed = true
      return false
    }
    if (Array.isArray(entry.insert)) {
      const nextInsert = []
      for (const sub of entry.insert) {
        if (sub && (sub.id === rowId || (sub.name === MCP_SERVER_ROW_PLUGIN && sub.config?.serverName === name))) {
          removed = true
          if (keepAsDisabledRow) {
            nextInsert.push({ ...sub, disabled: true })
          }
          continue
        }
        nextInsert.push(sub)
      }
      entry.insert = nextInsert
      if (entry.insert.length === 0) return false
    }
    return true
  })

  const nextOutside = outsideDocs.length > 0 ? yamlMod.stringify(outsideDocs).trimEnd() : ''
  const nextText = [managedOnly, nextOutside].filter(Boolean).join('\n\n') + '\n'
  writeFileAtomic(patchPath, nextText)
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
    permissionDefaults,
  } = params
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

  // 6. 同步主界面 LLM Provider 路由配置到空间 + 合并空间专属自定义 Provider（在「空间设置 → 模型」内收口管理）
  const mergedPiAiProviders = {}
  if (mainLlm.piAiProviders && Object.keys(mainLlm.piAiProviders).length > 0) {
    for (const [provId, provCfg] of Object.entries(mainLlm.piAiProviders)) {
      if (!provCfg || typeof provCfg !== 'object') continue
      if (allowedModels.length === 0) {
        mergedPiAiProviders[provId] = provCfg
        continue
      }
      const origModels = Array.isArray(provCfg.models) ? provCfg.models : []
      const keptModels = origModels.filter((m) => {
        const mid = typeof m === 'string' ? m : (m?.id || m?.model || m?.name || '')
        return allowedModels.includes(`${provId}/${mid}`) || allowedModels.includes(mid)
      })
      const hasDirectMatch = allowedModels.some((x) => x.startsWith(`${provId}/`))
      if (keptModels.length > 0 || (origModels.length === 0 && hasDirectMatch)) {
        mergedPiAiProviders[provId] = origModels.length > 0 ? { ...provCfg, models: keptModels } : provCfg
      }
    }
  }
  const spaceCustomProviderDefs = Array.isArray(space?.models?.customProviders) ? space.models.customProviders : []
  for (const cp of spaceCustomProviderDefs) {
    if (!cp || !cp.id || !cp.baseURL) continue
    mergedPiAiProviders[cp.id] = {
      displayName: cp.displayName || cp.id,
      api: cp.api || 'openai-completions',
      baseURL: cp.baseURL,
      ...(cp.apiKeyEnv ? { apiKeyEnv: cp.apiKeyEnv } : {}),
      models: Array.isArray(cp.models) && cp.models.length > 0
        ? cp.models.map((m) => ({
            id: m.id,
            name: m.name || m.id,
            contextWindow: Number(m.contextWindow) || 128000,
            maxTokens: Number(m.maxTokens) || 16384,
            input: Array.isArray(m.input) && m.input.length > 0 ? m.input : ['text', 'image'],
          }))
        : [],
    }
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
      out[clean] = Boolean(cred.get(clean))
    }
  } catch {
    for (const k of keyNames || []) {
      const clean = String(k || '').trim()
      if (clean) out[clean] = false
    }
  }
  return out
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
    removePlugins = [],
  } = opts
  const forceRemoveSet = new Set(Array.isArray(removePlugins) ? removePlugins.filter((x) => typeof x === 'string' && x.trim()) : [])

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

  // 3. 计算最终 bundles 与 dependencies（支持主界面复用 + 空间独占插件双向合并保护，Q4 + Q8）
  const bundles = [...CORE_WEB_BUNDLES]
  const dependencies = {}
  const skippedPlugins = []
  const exclusivePlugins = []

  // 回读空间已有 package.json 与上次生成的 manifest，精准保留用户在空间官方「插件 / 插件市场」新安装的独占插件（绝不洗掉！）
  const existingSpacePkg = readJsonSafe(path.join(profileDir, 'package.json'), null)
  const prevManifest = readJsonSafe(path.join(profileDir, 'manifest.json'), null)
  const prevManagedBundles = new Set(Array.isArray(prevManifest?.managedBundles) ? prevManifest.managedBundles : (Array.isArray(prevManifest?.bundles) ? prevManifest.bundles : []))
  const existingSpaceDeps = existingSpacePkg?.dependencies && typeof existingSpacePkg.dependencies === 'object' ? existingSpacePkg.dependencies : {}
  const existingSpaceBundles = Array.isArray(existingSpacePkg?.dsh?.profile?.bundles) ? existingSpacePkg.dsh.profile.bundles : []
  const existingSpaceBundleSet = new Set(existingSpaceBundles)

  // 总是挂载本插件 dsh-isolated-workspaces（负责空间侧分层凭据、多根沙箱、共享 MCP 双轨客户端、两层上下文、UI）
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
      // 显式要求移除的插件直接彻底剔除
      if (forceRemoveSet.has(pkgName)) continue
      // 若此前在 managedBundles 里（由空间白名单托管）但现在已被用户从 space.plugins 取消勾选或移除，
      // 无论主界面是否仍保留该依赖，都必须彻底移除，绝不误转为「空间独占插件」！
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

  // 清理已移除插件在空间 node_modules 中残留的联接或副本（仅摘除链接本身，绝不穿透删除源目录）
  for (const removedPkg of forceRemoveSet) {
    if (!validPluginName(removedPkg) || bundles.includes(removedPkg) || removedPkg.startsWith('@deepseek-ai/')) continue
    const targetDir = path.join(nodeModulesDir, ...removedPkg.split('/'))
    try {
      if (isLink(nodeModulesDir) || isLink(path.dirname(targetDir))) continue
      if (fs.existsSync(targetDir)) {
        const st = fs.lstatSync(targetDir)
        if (st.isSymbolicLink()) {
          try {
            fs.unlinkSync(targetDir)
          } catch {
            fs.rmdirSync(targetDir)
          }
        } else {
          fs.rmSync(targetDir, { recursive: true, force: true })
        }
      }
    } catch {
      // 忽略单个残留清理异常，不阻断 profile 生成
    }
  }

  // 为已放行且主 profile node_modules 中存在的插件建立轻量 junction（避免每开一个空间都重跑 pnpm install）
  const mainNodeModules = path.join(mainProfileDir, 'node_modules')
  for (const pkgName of bundles) {
    if (!validPluginName(pkgName) || pkgName.startsWith('@deepseek-ai/') || pkgName === 'dsh-isolated-workspaces' || pkgName === 'dsh-workspaces') continue
    const srcPkgDir = path.join(mainNodeModules, ...pkgName.split('/'))
    if (!fs.existsSync(srcPkgDir)) continue
    const destPkgDir = path.join(nodeModulesDir, ...pkgName.split('/'))
    if (isLink(nodeModulesDir) || isLink(path.dirname(destPkgDir))) continue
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
  const permissionDefaults = readSpacePermissionDefaults(existingPatch, installInfo.installAnchor)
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
    permissionDefaults,
  })
  writeFileAtomic(patchPath, mergeManagedYaml(existingPatch, managedYaml))

  // 7b. 严格按当前空间 MCP 白名单初始化/同步空间官方「连接器」自定义 MCP 行（同时保留空间手动添加的独属 MCP）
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
    })
    : { managed: prevManagedMcp }

  // 8. 同步工具可见性门控分组表 catalog.json（含「工作空间管理」6 工具与轻量工具组）、
  //    必载技能 dsh-workspace-guide + 白名单技能目录，以及用户勾选的共享 plugin-data Junction
  syncSpaceGateCatalog(mainHome, spaceHome, space)
  syncSpaceSkillsDirectory({ mainHome, spaceHome, space })
  if (!safeMode) {
    syncSharedPluginDataJunctions({ mainHome, spaceHome, sharedPluginData: space.sharedPluginData || [] })
  }

  // 9. 写入生成器元数据清单（用于检测主 profile 变更、空间独占插件、白名单托管 MCP 与状态自检）
  const manifest = {
    version: 2,
    spaceId: space.id,
    generatedAt: new Date().toISOString(),
    safeMode: Boolean(safeMode),
    mainProfileFingerprint: mainProfile.fingerprint,
    primaryCanonical: primaryCheck.canonical,
    extraCanonical,
    bundles,
    managedBundles,
    exclusivePlugins,
    managedWhitelistMcpServers: mcpSyncRes.managed,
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
