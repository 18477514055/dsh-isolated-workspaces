/**
 * 工具三层门控双轨融合模块（L1 全局接入 -> L2 空间白名单 -> L3 对话选择）。
 *
 * 严格落实 Q18/Q23–Q25/Q59/Q61 与 P0-04 源码实锤：
 * 1. 生效公式：deny(session) = L3.deny ∪ (allGroups − space.allowedGroups)；
 * 2. 两道闸独立（插件加载闸 vs 工具可见闸），允许「插件已加载但工具组被禁」的合法中间态；
 * 3. 外置优先、内置兜底（Q61）：
 *    - 因为内核 ToolLayer.admits() 对多个 restrict() 取交集，L2 空间天花板永远由本模块直接通过
 *      `agent.ctx.tools.restrict({ deny })` 强制硬拒，与外置 `dsh-int-tool-visibility-gate` 无缝叠加；
 *    - 未检测到外置门控插件时，自动启用本模块内置 L3 对话级状态管理（并读取 `vendor/tool-gate` 分组规范）；
 * 4. P0-04 精确时序防崩：
 *    - 切换 restrict 采用「先装新、再拆旧」实现零空隙原子替换；
 *    - 当 `agent.status === 'running'` 且本次变更包含收紧（新增 deny）时，绝不打断当步流式 tool-call，
 *      而是排队到 `session/event` 的 `step/end` 或 `agent/status === 'idle'` 时立即刷新！
 * 5. 分层模板联动（Q59）：支持只读读取主 home 已有工具门控插件的 `templates.json` 作为新空间 L2 初值。
 */

import fs from 'node:fs'
import path from 'node:path'
import { lossless, readJsonSafe, writeJsonAtomic } from './fs-utils.js'
import { parseMcpToolName } from './mcp-proxy-server.js'
import { WORKSPACE_MANAGEMENT_TOOLS } from './workspace-skill.js'

/** 永不被 L2 误杀的最小内置核心工具与工作空间管理常驻工具（保障自我认知、工具描述与空间调整随时可用，Q74） */
const ALWAYS_ALLOWED_BUILTIN_TOOLS = new Set([
  'describe_tool',
  ...WORKSPACE_MANAGEMENT_TOOLS,
])

/**
 * 推导任意工具名所属的分组 ID（与 dsh-int-tool-visibility-gate 分组语义对齐）。
 * - `mcp__<server>__<tool>` -> `mcp:<server>`
 * - `ledger_*`              -> `plugin:dsh-ledger-memory`
 * - 其余按 catalog 映射或归入 `builtin:<prefix>`
 * @param {string} toolName 工具名
 * @param {Record<string, string>} [toolToGroupMap] 外部目录映射表
 * @returns {string}
 */
export function groupIdOfTool(toolName, toolToGroupMap = {}) {
  if (typeof toolName !== 'string') return 'unknown'
  const mcp = parseMcpToolName(toolName)
  if (mcp) return mcp.groupId
  if (toolToGroupMap[toolName]) return toolToGroupMap[toolName]
  if (WORKSPACE_MANAGEMENT_TOOLS.includes(toolName)) return 'plugin:dsh-isolated-workspaces'
  if (/^ledger_/i.test(toolName)) return 'plugin:dsh-ledger-memory'
  if (/^(read|write|edit|multi_?edit|apply_?patch|str_replace|glob|grep|list_?dir|find_?by_?name|find_?files|fs_|file_)/i.test(toolName)) {
    return 'builtin:filesystem'
  }
  if (/^(pwsh|powershell|bash|shell|terminal|exec|run_command|command_status|send_command_input)/i.test(toolName)) {
    return 'builtin:shell'
  }
  if (/^(subagent|spawn_agent|list_agents|send_message|wait_agent|close_agent|interrupt_agent|team_task_|list_subagent_models)/i.test(toolName)) {
    return 'builtin:subagent'
  }
  if (/^(skill|use_skill|load_skill)/i.test(toolName)) {
    return 'builtin:skills'
  }
  return 'builtin:core'
}

/**
 * 读取主 home 已有 `dsh-int-tool-visibility-gate` 的模板清单（Q59 分层联动，只读不破坏原文件）。
 * @param {string} mainHome 主 DSH Home
 * @returns {Array<{ name: string, source: string, hiddenGroups: string[], hiddenTools: string[], lazyGroups: string[] }>}
 */
export function readExternalToolGateTemplates(mainHome) {
  const candidates = [
    path.join(path.resolve(mainHome), 'plugin-data', 'dsh-session-hub', 'gate', 'templates.json'),
    path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate', 'templates.json'),
    path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate', 'state.json'),
  ]
  const out = []
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue
    const doc = readJsonSafe(file, null)
    if (!doc || typeof doc !== 'object') continue
    const tplMap = doc.templates && typeof doc.templates === 'object' ? doc.templates : (file.endsWith('templates.json') ? doc : null)
    if (!tplMap || typeof tplMap !== 'object') continue
    for (const [key, entry] of Object.entries(tplMap)) {
      if (!entry || typeof entry !== 'object' || key === 'version') continue
      const displayName = String(entry.name || key).trim()
      if (!displayName || out.some((x) => x.name === displayName)) continue
      // 会话中枢及新版门控的 groups 是允许名单，不是旧的 hidden。
      const hiddenGroups = Array.isArray(entry.hiddenGroups) ? entry.hiddenGroups : (Array.isArray(entry.hidden) ? entry.hidden : [])
      out.push({
        id: entry.id || key,
        name: displayName,
        source: file.includes(`${path.sep}dsh-session-hub${path.sep}`) ? 'dsh-session-hub' : 'dsh-int-tool-visibility-gate',
        hiddenGroups,
        allowedGroups: Array.isArray(entry.groups) ? entry.groups : null,
        hiddenTools: Array.isArray(entry.hiddenTools) ? entry.hiddenTools : (Array.isArray(entry.tools) ? entry.tools : []),
        lazyGroups: Array.isArray(entry.lazyGroups) ? entry.lazyGroups : (Array.isArray(entry.lazy) ? entry.lazy : []),
      })
    }
  }
  return out
}

/**
 * 读取主 home 已有工具门控插件的 catalog.json（用于将非 MCP 工具精准归组到插件包名）。
 * @param {string} mainHome 主 DSH Home
 * @returns {Record<string, string>} toolName -> `plugin:<pkgName>`
 */
export function loadExternalToolGroupMap(mainHome) {
  const map = {}
  if (!mainHome) return map
  const catalogPath = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate', 'catalog.json')
  const doc = readJsonSafe(path.join(path.resolve(mainHome), 'plugin-data', 'dsh-session-hub', 'gate', 'catalog.json'), null) ?? readJsonSafe(catalogPath, null)
  if (!doc || typeof doc !== 'object') return map
  for (const [pkg, entry] of Object.entries(doc.plugins || {})) {
    for (const name of Array.isArray(entry?.tools) ? entry.tools : []) {
      if (typeof name === 'string' && !WORKSPACE_MANAGEMENT_TOOLS.includes(name) && !Object.hasOwn(map, name)) map[name] = `plugin:${pkg}`
    }
  }
  const entries = doc.tools || doc.byTool || doc
  if (entries && typeof entries === 'object') {
    for (const [toolName, info] of Object.entries(entries)) {
      if (typeof info === 'string') {
        map[toolName] = info.startsWith('plugin:') || info.startsWith('mcp:') ? info : `plugin:${info}`
      } else if (info && typeof info === 'object' && typeof info.group === 'string') {
        map[toolName] = info.group
      } else if (info && typeof info === 'object' && typeof info.plugin === 'string') {
        map[toolName] = `plugin:${info.plugin}`
      }
    }
  }
  return map
}

/**
 * 在空间 Host 中安装三层工具门控桥接器（L2 空间天花板 + 外置优先/内置兜底 L3）。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {string} opts.mainHome 主 DSH Home
 * @param {string} opts.spaceHome 空间 Home
 * @param {() => object | null} opts.getSpaceRecord 读取最新空间配置
 * @param {() => object} [opts.getMcpCatalog] 读取共享 MCP 代理拉回的全量目录（含全局未接入项）
 */
export function installToolGateBridge(opts) {
  const { ctx, mainHome, spaceHome, getSpaceRecord, getMcpCatalog, getFallbackConfiguredMcps } = opts
  const l3StatePath = path.join(path.resolve(spaceHome), 'plugin-data', 'dsh-workspaces', 'l3-state.json')
  const toolToGroupMap = loadExternalToolGroupMap(spaceHome)

  /** 检测当前空间 Host 是否已装外部 `dsh-int-tool-visibility-gate`（外置优先，Q61） */
  let externalGateDetected = false
  try {
    const rec = getSpaceRecord?.()
    if (Array.isArray(rec?.plugins) && rec.plugins.includes('dsh-int-tool-visibility-gate')) {
      externalGateDetected = true
    }
  } catch {
    externalGateDetected = false
  }

  /** @type {Map<object, { dispose: (() => void) | null, denySet: Set<string>, pendingTighten: boolean, sessionId: string }>} */
  const agentStates = new Map()
  const disposers = []
  let reenterGuard = false

  /** 读取空间内置 L3 状态文件（按 sessionId 存储） */
  function readL3Store() {
    const doc = readJsonSafe(l3StatePath, null)
    if (!doc || typeof doc !== 'object' || !doc.bySession) {
      return { version: 1, bySession: {} }
    }
    return doc
  }

  function getL3ForSession(sessionId) {
    if (!sessionId) return { hiddenGroups: [], hiddenTools: [], lazyGroups: [], lazyTools: [] }
    const store = readL3Store()
    const s = store.bySession[String(sessionId)]
    return {
      hiddenGroups: Array.isArray(s?.hiddenGroups) ? s.hiddenGroups : [],
      hiddenTools: Array.isArray(s?.hiddenTools) ? s.hiddenTools : [],
      lazyGroups: Array.isArray(s?.lazyGroups) ? s.lazyGroups : [],
      lazyTools: Array.isArray(s?.lazyTools) ? s.lazyTools : [],
    }
  }

  /**
   * 兼容两种单对话 L3 写入形态：
   * 1. 结构化清单：`{ hiddenGroups / disabledGroups, hiddenTools / disabledTools, lazyGroups, lazyTools, reset }`；
   * 2. 布尔开关映射：`{ "mcp:context7": false, "builtin:shell": true, "tool:Bash": false }`（`false` = 禁用，`true` = 恢复启用）。
   */
  function normalizeL3Patch(nextL3, prev) {
    const base = nextL3?.reset === true
      ? { hiddenGroups: [], hiddenTools: [], lazyGroups: [], lazyTools: [] }
      : {
          hiddenGroups: [...(prev?.hiddenGroups || [])],
          hiddenTools: [...(prev?.hiddenTools || [])],
          lazyGroups: [...(prev?.lazyGroups || [])],
          lazyTools: [...(prev?.lazyTools || [])],
        }
    if (!nextL3 || typeof nextL3 !== 'object') return base

    const hiddenGroupSet = new Set(base.hiddenGroups)
    // 与运行时匹配规则一致：忽略工具名大小写，保留首次写入的显示名。
    const hiddenTools = new Map()
    function setToolHidden(name, hidden) {
      const key = name.toLowerCase()
      if (!hidden) hiddenTools.delete(key)
      else if (!hiddenTools.has(key)) hiddenTools.set(key, name)
    }

    const rawHiddenGroups = Array.isArray(nextL3.hiddenGroups)
      ? nextL3.hiddenGroups
      : (Array.isArray(nextL3.disabledGroups) ? nextL3.disabledGroups : null)
    const rawHiddenTools = Array.isArray(nextL3.hiddenTools)
      ? nextL3.hiddenTools
      : (Array.isArray(nextL3.disabledTools) ? nextL3.disabledTools : null)

    if (rawHiddenGroups !== null) {
      hiddenGroupSet.clear()
      for (const g of rawHiddenGroups) {
        const s = String(g || '').trim()
        if (s) hiddenGroupSet.add(s)
      }
    }
    for (const t of rawHiddenTools ?? base.hiddenTools) {
      const s = String(t || '').trim()
      if (s) setToolHidden(s, true)
    }

    // 兼容布尔映射写法（如 { "mcp:context7": false, "tool:PowerShell": false, "builtin:shell": true }）
    const knownMetaKeys = new Set(['hiddenGroups', 'disabledGroups', 'hiddenTools', 'disabledTools', 'lazyGroups', 'lazyTools', 'reset', 'updatedAt', 'forceNow'])
    for (const [k, v] of Object.entries(nextL3)) {
      if (knownMetaKeys.has(k) || typeof v !== 'boolean') continue
      const key = String(k).trim()
      if (!key) continue
      const isGroupKey = key.startsWith('mcp:') || key.startsWith('builtin:') || key.startsWith('plugin:')
      if (key.startsWith('tool:')) {
        const tn = key.slice('tool:'.length).trim()
        if (tn) setToolHidden(tn, !v)
      } else if (isGroupKey) {
        if (v === false) hiddenGroupSet.add(key)
        else hiddenGroupSet.delete(key)
      } else {
        // 裸工具名（如 "PowerShell": false）
        setToolHidden(key, !v)
      }
    }

    const lazyGroups = Array.isArray(nextL3.lazyGroups)
      ? [...new Set(nextL3.lazyGroups.map((x) => String(x || '').trim()).filter(Boolean))]
      : base.lazyGroups
    const lazyTools = Array.isArray(nextL3.lazyTools)
      ? [...new Set(nextL3.lazyTools.map((x) => String(x || '').trim()).filter(Boolean))]
      : base.lazyTools

    return {
      hiddenGroups: [...hiddenGroupSet],
      hiddenTools: [...hiddenTools.values()],
      lazyGroups,
      lazyTools,
    }
  }

  function setL3ForSession(sessionId, nextL3, optsSet = {}) {
    const sid = String(sessionId || '').trim()
    if (!sid) throw new Error('sessionId 不能为空')
    const store = readL3Store()
    const prev = store.bySession[sid] || null
    const normalized = normalizeL3Patch(nextL3, prev)
    store.bySession[sid] = {
      ...normalized,
      updatedAt: new Date().toISOString(),
    }
    writeJsonAtomic(l3StatePath, store)
    refreshAllAgents('l3-updated', Boolean(optsSet.forceNow || nextL3?.forceNow))
    return store.bySession[sid]
  }

  /** Unscoped visible() can be empty or partial. names(scope).known also
   * includes inherited declarations before filtering; never use a filtered
   * list alone when replacing an existing deny set. */
  function listAllToolNames(agent) {
    const toolsSvc = ctx?.get?.('tools') || ctx?.tools
    const names = new Set()
    function collect(entries) {
      if (!entries?.[Symbol.iterator]) return
      for (const item of entries) {
        const n = typeof item === 'string' ? item : Array.isArray(item) ? item[0] : item?.definition?.name || item?.name
        if (typeof n === 'string' && n && n !== 'run_code') names.add(n)
      }
    }
    // Each API is optional and independently fallible during Host startup.
    try { collect(toolsSvc?.visible?.(agent)) } catch {}
    try {
      const catalog = toolsSvc?.names?.(agent)
      collect(catalog?.known ?? catalog)
    } catch {}
    try { collect(toolsSvc?.getAll?.(agent)) } catch {}
    return [...names]
  }

  /**
   * 计算指定会话的完整 `deny` 工具集合：
   * `deny(session) = L3.deny ∪ (allToolsOutsideL2)`。
   * 注意：当 `space.allowedGroups` 为 `null`（未启用白名单）时不拦截；若为数组（哪怕为空），严格按白名单放行！
   */
  function computeDenySet(sessionId) {
    const rec = getSpaceRecord?.()
    const allowedGroups = Array.isArray(rec?.allowedGroups) ? rec.allowedGroups : null
    const allTools = listAllToolNames()
    const deny = new Set()

    // 1. L2 空间白名单硬天花板
    if (allowedGroups !== null) {
      const allowAll = allowedGroups.includes('*')
      const allowAllMcp = allowedGroups.includes('mcp:*')
      const allowAllBuiltin = allowedGroups.includes('builtin:*')
      const allowSet = new Set(allowedGroups)

      const allowedLocalSet = new Set(Array.isArray(rec?.allowedLocalTools) ? rec.allowedLocalTools : [])
      for (const toolName of allTools) {
        if (ALWAYS_ALLOWED_BUILTIN_TOOLS.has(toolName)) continue
        if (allowedLocalSet.has(toolName)) continue
        const gid = groupIdOfTool(toolName, toolToGroupMap)
        const isMcp = gid.startsWith('mcp:')
        const isBuiltin = gid.startsWith('builtin:')
        const allowed = allowAll
          || (isMcp && allowAllMcp)
          || (isBuiltin && allowAllBuiltin)
          || allowSet.has(gid)
          || allowSet.has(`tool:${toolName}`)
          || allowSet.has(toolName)
        if (!allowed) {
          deny.add(toolName)
        }
      }
    }

    // 2. 单对话 L3 工具收紧（无论是否安装外置门控插件，只要对本会话显式写入了 L3 禁用表即通过内核交集 restrict 生效；
    //    外置插件自管的规则仍与之取交集叠加，未显式配置 L3 时为空集合、零干扰）
    if (sessionId) {
      const l3 = getL3ForSession(sessionId)
      if (l3.hiddenGroups.length > 0 || l3.hiddenTools.length > 0) {
        const hiddenGroupSet = new Set(l3.hiddenGroups)
        const hiddenToolSet = new Set(l3.hiddenTools)
        const hiddenToolLowerSet = new Set(l3.hiddenTools.map((t) => String(t).toLowerCase()))
        for (const toolName of allTools) {
          if (ALWAYS_ALLOWED_BUILTIN_TOOLS.has(toolName)) continue
          const gid = groupIdOfTool(toolName, toolToGroupMap)
          if (hiddenGroupSet.has(gid) || hiddenToolSet.has(toolName) || hiddenToolLowerSet.has(toolName.toLowerCase())) {
            deny.add(toolName)
          }
        }
      }
    }

    return deny
  }

  /** 判断 nextSet 相比 prevSet 是否包含「收紧（新增了禁调工具）」 */
  function isTightening(prevSet, nextSet) {
    for (const item of nextSet) {
      if (!prevSet.has(item)) return true
    }
    return false
  }

  function setsEqual(a, b) {
    if (a.size !== b.size) return false
    for (const item of a) if (!b.has(item)) return false
    return true
  }

  /**
   * 将计算出的 denySet 原子安装到单个 agent（先装新再拆旧，保证零空隙）。
   * 若 `agent.status === 'running'` 且存在收紧，则推迟到 `step/end` 或 `idle` 刷新（P0-04）。
   */
  function syncAgentRestriction(agent, optsSync = {}) {
    const toolsLayer = agent?.ctx?.get?.('tools') || agent?.ctx?.tools
    if (!toolsLayer || typeof toolsLayer.restrict !== 'function') return { applied: false, reason: 'no_restrict_api' }

    const sid = String(agent?.session?.header?.id || agent?.session?.id || '')
    let state = agentStates.get(agent)
    if (!state) {
      state = { dispose: null, denySet: new Set(), pendingTighten: false, sessionId: sid }
      agentStates.set(agent, state)
    }

    const nextDeny = computeDenySet(sid)
    if (setsEqual(state.denySet, nextDeny) && state.dispose !== null) {
      state.pendingTighten = false
      return { applied: false, reason: 'unchanged', denyCount: nextDeny.size }
    }

    const tightening = isTightening(state.denySet, nextDeny)
    const isRunning = agent.status === 'running'
    if (isRunning && tightening && !optsSync.forceNow) {
      state.pendingTighten = true
      return { applied: false, queued: true, reason: 'deferred_until_step_end' }
    }

    // 原子替换：先装新 restrict，再卸载旧 restrict（零空隙防越权窗口）
    reenterGuard = true
    try {
      const nextDispose = nextDeny.size > 0
        ? toolsLayer.restrict({ deny: [...nextDeny] })
        : null
      const prevDispose = state.dispose
      state.dispose = typeof nextDispose === 'function' ? nextDispose : null
      state.denySet = nextDeny
      state.pendingTighten = false
      if (typeof prevDispose === 'function') {
        try { prevDispose() } catch {}
      }
      return { applied: true, denyCount: nextDeny.size }
    } finally {
      reenterGuard = false
    }
  }

  /** 对当前所有活跃 agent 刷新门控 */
  function refreshAllAgents(_reason = 'manual', forceNow = false) {
    if (reenterGuard) return
    for (const agent of [...agentStates.keys()]) {
      syncAgentRestriction(agent, { forceNow })
    }
  }

  /**
   * 构造 L2/L3 面板三态视图数据（可用已选 / 可用未选 / 全局未接入置灰，Q25）。
   * @param {string} [sessionId]
   */
  function buildTriStateView(sessionId, agent) {
    const rec = getSpaceRecord?.()
    const allowedSet = new Set(Array.isArray(rec?.allowedGroups) ? rec.allowedGroups : [])
    const allTools = listAllToolNames(agent)
    const groupsMap = new Map()

    // 1. 当前空间实际已加载的工具组（含本地插件、内置工具、以及已接入的共享 MCP）
    for (const toolName of allTools) {
      const gid = groupIdOfTool(toolName, toolToGroupMap)
      const cur = groupsMap.get(gid) || {
        groupId: gid,
        kind: gid.startsWith('mcp:') ? 'mcp' : (gid.startsWith('plugin:') ? 'plugin' : 'builtin'),
        connected: true,
        tools: [],
      }
      cur.tools.push(toolName)
      groupsMap.set(gid, cur)
    }

    // 2. 补齐主 Host 共享目录中已接入/未接入的 MCP 服务器（三态置灰，Q25）
    const mcpCat = typeof getMcpCatalog === 'function' ? getMcpCatalog() : null
    const isIsolated = rec?.isolationMode === 'isolated'
    const proxyCatalogReady = Boolean(mcpCat && Array.isArray(mcpCat.servers) && mcpCat.servers.length > 0)
    if (proxyCatalogReady) {
      for (const srv of mcpCat.servers) {
        if (!srv?.groupId) continue
        if (!groupsMap.has(srv.groupId)) {
          groupsMap.set(srv.groupId, {
            groupId: srv.groupId,
            server: srv.server || srv.groupId.slice(4),
            kind: 'mcp',
            connected: Boolean(srv.connected),
            tools: [],
            catalogToolCount: Number(srv.toolCount || 0),
            disconnectedReason: srv.connected ? null : (srv.reason || '全局未接入'),
          })
        } else {
          const existing = groupsMap.get(srv.groupId)
          if (!existing.server && srv.server) existing.server = srv.server
        }
      }
    } else if (typeof getFallbackConfiguredMcps === 'function') {
      // 兜底：若共享池暂未连通（或隔离模式不启共享池），仍从主界面配置与空间已选白名单补齐 MCP 清单，绝不整表消失
      try {
        const configured = getFallbackConfiguredMcps() || []
        for (const item of configured) {
          const gid = item?.groupId || (item?.server ? `mcp:${item.server}` : '')
          if (!gid || groupsMap.has(gid)) continue
          groupsMap.set(gid, {
            groupId: gid,
            server: item.server || gid.slice(4),
            kind: 'mcp',
            connected: false,
            tools: [],
            disconnectedReason: isIsolated
              ? '隔离模式未直连（可在下方一键导入直连）'
              : (item.mainDisabled ? '主界面已禁用（可在下方独立直连）' : '共享 MCP 代理暂未连通（请重载空间）'),
          })
        }
      } catch {}
    }

    // 2.5 确保空间 allowedGroups 中已显式勾选的 mcp:* 永远可见（避免已选却看不见）
    for (const gid of allowedSet) {
      if (typeof gid !== 'string' || !gid.startsWith('mcp:') || groupsMap.has(gid)) continue
      groupsMap.set(gid, {
        groupId: gid,
        server: gid.slice(4),
        kind: 'mcp',
        connected: false,
        tools: [],
        disconnectedReason: isIsolated ? '隔离模式未直连' : '共享 MCP 代理暂未连通（请重载空间）',
      })
    }

    const l3 = sessionId ? getL3ForSession(sessionId) : { hiddenGroups: [], hiddenTools: [], lazyGroups: [], lazyTools: [] }
    const l3HiddenSet = new Set(l3.hiddenGroups)

    const groups = [...groupsMap.values()]
      .sort((a, b) => a.groupId.localeCompare(b.groupId))
      .map((g) => {
        const allowAll = !Array.isArray(rec?.allowedGroups) || allowedSet.has('*')
          || (g.kind === 'mcp' && allowedSet.has('mcp:*'))
          || (g.kind === 'builtin' && allowedSet.has('builtin:*'))
        const isPermanentWorkspaceGroup = g.groupId === 'plugin:dsh-isolated-workspaces'
        const l2Allowed = allowAll || isPermanentWorkspaceGroup || allowedSet.has(g.groupId)
        const triState = !g.connected
          ? 'disconnected'
          : (l2Allowed ? 'enabled' : 'available')
        return {
          ...g,
          toolCount: g.tools.length > 0 ? g.tools.length : Number(g.catalogToolCount || 0),
          l2Allowed,
          triState,
          l3Enabled: l2Allowed && !l3HiddenSet.has(g.groupId),
          // 显式标出「两道闸中间态」：插件/工具已装进空间但被 L2 禁用（Q23）
          intermediateDisabled: g.connected && !l2Allowed && g.tools.length > 0,
        }
      })

    return lossless({
      externalGateDetected,
      engineMode: externalGateDetected ? 'external-overlay' : 'builtin-l2-l3',
      proxyCatalogReady,
      groups,
      l3,
    })
  }

  // 挂载内核事件钩子
  if (typeof ctx?.on === 'function') {
    const offCreated = ctx.on('agent/created', (event) => {
      syncAgentRestriction(event.agent || event, { forceNow: true })
    })
    if (typeof offCreated === 'function') disposers.push(offCreated)

    const offDisposed = ctx.on('agent/disposed', (event) => {
      const agent = event.agent || event
      const st = agentStates.get(agent)
      if (st?.dispose) {
        try { st.dispose() } catch {}
      }
      agentStates.delete(agent)
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)

    // P0-04 关键时序：step/end（当前步工具全结、下一步 capture 尚未执行）刷新待收紧队列
    const offSessionEvent = ctx.on('session/event', (session, event) => {
      const eventType = event?.type || session?.event?.type || session?.type
      if (eventType !== 'step/end') return
      const sid = String(session?.header?.id || session?.session?.id || session?.id || '')
      for (const [agent, st] of agentStates.entries()) {
        if (st.pendingTighten && (!sid || st.sessionId === sid)) {
          syncAgentRestriction(agent, { forceNow: true })
        }
      }
    })
    if (typeof offSessionEvent === 'function') disposers.push(offSessionEvent)

    const offStatus = ctx.on('agent/status', (payload, status) => {
      const agent = payload.agent || payload
      status = payload.agent ? payload.status : status
      const st = agentStates.get(agent)
      if (st?.pendingTighten && (status === 'idle' || agent?.status === 'idle')) {
        syncAgentRestriction(agent, { forceNow: true })
      }
    })
    if (typeof offStatus === 'function') disposers.push(offStatus)

    const offToolsChange = ctx.on('tools/change', () => {
      if (!reenterGuard) refreshAllAgents('tools/change')
    })
    if (typeof offToolsChange === 'function') disposers.push(offToolsChange)

    const offWsChanged = ctx.on('workspace/changed', () => {
      refreshAllAgents('workspace/changed')
    })
    if (typeof offWsChanged === 'function') disposers.push(offWsChanged)
  }

  function dispose() {
    for (const off of disposers.reverse()) {
      try { off() } catch {}
    }
    for (const st of agentStates.values()) {
      if (st.dispose) {
        try { st.dispose() } catch {}
      }
    }
    agentStates.clear()
  }

  return {
    externalGateDetected,
    computeDenySet,
    syncAgentRestriction,
    refreshAllAgents,
    getL3ForSession,
    setL3ForSession,
    buildTriStateView,
    dispose,
  }
}
