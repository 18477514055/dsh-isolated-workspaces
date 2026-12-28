// Read-only, redacted tool availability for the Monitoring Center.
//
// Two entry points share one closed vocabulary:
//   inspectLocalToolStatus() / spaceToolStatus(): run inside the target Host.
//   collectMonitorTools(): run by the Hall/main controller and query only
//     instances that are already running. It never starts or wakes a target,
//     never reads session files/messages, and never returns raw error text.

const MAX_ROWS = 500
const MAX_TARGETS = 64
const DEFAULT_TIMEOUT_MS = 3500
const SNAPSHOT_MAX_AGE_MS = 120000
const SPACE_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/
const IDENT_RE = /^[\p{L}\p{N}_.:/@+~ ·()\[\]-]{1,180}$/u

// reasonCode is the only input accepted from a target or a snapshot. State,
// booleans and the localized reason are always rebuilt from this table.
const REASONS = Object.freeze({
  'available': {
    zh: '在当前运行目录中可见。', en: 'Visible in the current runtime catalog.',
    state: 'available', available: true, fault: false, intentional: false,
  },
  'workspace-disabled': {
    zh: '本空间白名单未开启该工具或工具组。', en: 'Disabled by this workspace whitelist.',
    state: 'restricted', available: false, fault: false, intentional: true,
  },
  'policy-disabled': {
    zh: '当前实例的门控策略已关闭该工具或工具组。', en: 'Disabled by the current instance gate policy.',
    state: 'restricted', available: false, fault: false, intentional: true,
  },
  'mcp-source-off': {
    zh: '主界面未启用或主动关闭了这条共享连接。', en: 'The shared connection is not enabled or is intentionally off in the main app.',
    state: 'restricted', available: false, fault: false, intentional: true,
  },
  'mcp-isolated': {
    zh: '隔离模式不接入这条共享连接。', en: 'Isolated mode does not attach this shared connection.',
    state: 'restricted', available: false, fault: false, intentional: true,
  },
  'mcp-proxy-unavailable': {
    zh: '已选用该共享 MCP，但代理当前未连通。', en: 'The selected shared MCP proxy is currently unavailable.',
    state: 'disconnected', available: false, fault: true, intentional: false,
  },
  'mcp-disconnected': {
    zh: '已选用该 MCP，但它当前未连接。', en: 'The selected MCP is currently disconnected.',
    state: 'disconnected', available: false, fault: true, intentional: false,
  },
  'allowed-but-missing': {
    zh: '白名单明确允许，但运行目录中未注册该工具。', en: 'Explicitly allowed but not registered in the runtime catalog.',
    state: 'missing', available: false, fault: true, intentional: false,
  },
  'runtime-not-visible': {
    zh: '未出现在当前可见工具列表；可能被预设或运行时过滤，原因未确认。',
    en: 'Not listed in the current visible catalog; it may be filtered by a preset or runtime. Cause not confirmed.',
    state: 'unknown', available: false, fault: false, intentional: false,
  },
  'runtime-catalog-unavailable': {
    zh: '未能读取当前实例的工具目录。', en: 'The current instance tool catalog could not be read.',
    state: 'unknown', available: false, fault: false, intentional: false,
  },
  'target-not-running': {
    zh: '目标未运行，未查询，也未唤醒。', en: 'Target is not running; it was not queried or started.',
    state: 'not-running', available: false, fault: false, intentional: false,
  },
  'target-unreachable': {
    zh: '目标正在运行，但诊断通道未返回结果。', en: 'Target is running, but its diagnostic channel returned no result.',
    state: 'unknown', available: false, fault: false, intentional: false,
  },
  'target-invalid': {
    zh: '目标标识无效，未查询。', en: 'Invalid target identifier; not queried.',
    state: 'unknown', available: false, fault: false, intentional: false,
  },
  'target-incomplete': {
    zh: '已查询，但部分工具可见性未核实。', en: 'Queried, but some tool visibility could not be verified.',
    state: 'unknown', available: false, fault: false, intentional: false,
  },
  'snapshot-unavailable': {
    zh: '尚未收到主界面的运行工具快照。', en: 'No live main-app tool snapshot is available yet.',
    state: 'unknown', available: false, fault: false, intentional: false,
  },
  'snapshot-stale': {
    zh: '主界面工具快照已过期，未当作当前状态。', en: 'The main-app tool snapshot is stale and was not treated as current.',
    state: 'unknown', available: false, fault: false, intentional: false,
  },
})

const hasReason = code => typeof code === 'string' && Object.hasOwn(REASONS, code)
const nowOf = value => Number.isFinite(value) && value > 0 ? Math.floor(value) : Date.now()
const isoOf = value => new Date(value).toISOString()

function safeLabel(value, max = 180) {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
  return IDENT_RE.test(clean) ? clean : ''
}

function service(ctx, name) {
  try { const svc = ctx?.get?.(name); if (svc) return svc } catch {}
  try { return ctx?.[name] } catch { return undefined }
}

function namesOf(entries) {
  if (!entries?.[Symbol.iterator] || typeof entries === 'string') return null
  const names = new Set()
  try {
    for (const item of entries) {
      const name = typeof item === 'string' ? item : Array.isArray(item) ? item[0] : item?.name || item?.definition?.name
      if (typeof name === 'string' && name.trim()) names.add(name.trim().slice(0, 180))
    }
  } catch { return null }
  return names
}

// Same read-only inventory surfaces used by the tool gate. No agent/session is
// passed, so this reads only the current instance's live catalog.
function readInventory(ctx) {
  const tools = service(ctx, 'tools')
  let visible = null, known = null, declared = null
  if (tools) {
    try { visible = namesOf(tools.visible?.()) } catch {}
    try {
      const catalog = tools.names?.()
      known = namesOf(catalog?.known ?? catalog)
    } catch {}
    try { declared = namesOf(tools.getAll?.()) } catch {}
  }
  const all = new Set([...(visible || []), ...(known || []), ...(declared || [])])
  return { readable: !!(visible || known || declared), visible, known, declared, all }
}

function rowFor(instanceId, instanceName, nameValue, groupValue, reasonCode) {
  const name = safeLabel(nameValue)
  const code = hasReason(reasonCode) ? reasonCode : 'runtime-not-visible'
  if (!name) return null
  const def = REASONS[code]
  const group = safeLabel(groupValue) || (name.startsWith('MCP · ') ? 'mcp' : '')
  return {
    id: `${instanceId}:${name}`,
    name,
    instanceId,
    instanceName: safeLabel(instanceName, 180) || instanceId,
    group,
    state: def.state,
    available: def.available,
    fault: def.fault,
    intentional: def.intentional,
    reasonCode: code,
    reason: def.zh,
    reasonEn: def.en,
  }
}

function targetFor(id, name, state, queried, reasonCode = '', sampledAt = null) {
  const def = hasReason(reasonCode) ? REASONS[reasonCode] : null
  return {
    id,
    name: safeLabel(name) || id,
    state: typeof state === 'string' && state ? state.slice(0, 32) : 'unknown',
    queried: queried === true,
    ...(sampledAt ? { sampledAt } : {}),
    ...(def ? { reasonCode, reason: def.zh, reasonEn: def.en } : {}),
  }
}

function mcpReason(raw) {
  const value = typeof raw === 'string' ? raw : ''
  if (/隔离模式/.test(value)) return 'mcp-isolated'
  if (/主界面已禁用|全局已禁用|主动关闭|已停用|disabled/i.test(value)) return 'mcp-source-off'
  return 'mcp-proxy-unavailable'
}

function dedupeRows(rows) {
  const map = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.id !== 'string' || map.has(row.id)) continue
    map.set(row.id, row)
  }
  const rank = row => row.fault ? 0 : row.intentional ? 1 : row.available ? 3 : 2
  return [...map.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, MAX_ROWS)
}

export function toolCounts(rows) {
  const list = Array.isArray(rows) ? rows : []
  return {
    total: list.length,
    available: list.filter(row => row?.available === true).length,
    restricted: list.filter(row => row?.intentional === true && row?.fault !== true).length,
    faults: list.filter(row => row?.fault === true).length,
    unknown: list.filter(row => row && row.available !== true && row.intentional !== true && row.fault !== true).length,
  }
}

function appendMainMcpCatalog(map, instanceId, instanceName, mcpCatalog) {
  if (!mcpCatalog || typeof mcpCatalog !== 'object') return
  const add = (server, code) => {
    const id = safeLabel(server)
    if (!id) return
    const name = `MCP · ${id}`
    const key = `${instanceId}:${name}`
    if (map.has(key)) return
    const row = rowFor(instanceId, instanceName, name, `mcp:${id}`, code)
    if (row) map.set(key, row)
  }
  for (const item of Array.isArray(mcpCatalog.servers) ? mcpCatalog.servers.slice(0, 200) : []) {
    if (!item || item.connected === true || typeof item.server !== 'string') continue
    const raw = typeof item.reason === 'string' ? item.reason : ''
    if (item.mainDisabled === true || /已禁用|已停用|主动关闭|未启用|未接入/.test(raw)) add(item.server, 'mcp-source-off')
    else if (item.error || item.code) add(item.server, 'mcp-proxy-unavailable')
  }
  for (const item of Array.isArray(mcpCatalog.unavailable) ? mcpCatalog.unavailable.slice(0, 200) : []) {
    if (!item || typeof item.server !== 'string') continue
    const intentional = ['SOURCE_OFF', 'PAUSED', 'DISABLED', 'OFF', 'POLICY', 'MANUAL_OFF'].includes(item.code) ||
      /已禁用|已停用|主动关闭/.test(String(item.reason || ''))
    add(item.server, intentional ? 'mcp-source-off' : 'mcp-proxy-unavailable')
  }
}

/**
 * Inspect the Host this code is running in. Pure reads: tools registry, gate
 * state and the current space record only. No sessionId is accepted, so no
 * transcript, history file or live-agent message/content is consulted.
 */
export async function inspectLocalToolStatus({
  ctx, toolGate = null, record = null, mcpCatalog = null,
  instanceId = 'main', instanceName = 'Main', now = Date.now(),
} = {}) {
  const id = instanceId === 'main' ? 'main' : safeLabel(instanceId, 64)
  if (!id || (id !== 'main' && !SPACE_RE.test(id))) throw Error('Invalid tool-status instance')
  const stamp = nowOf(now)
  const rows = new Map()
  const inventory = readInventory(ctx)
  let complete = false
  let cap = null, full = null, gateApi = null

  if (toolGate && typeof toolGate.buildTriStateView === 'function') {
    try {
      gateApi = await import('./tool-gate-bridge.js')
      cap = await gateApi.gateCapabilities(ctx, toolGate, '')
      try { full = toolGate.buildTriStateView('', undefined, { localOnly: false }) } catch {}
    } catch { cap = null }
  }

  if (cap) {
    const visible = new Set(Array.isArray(cap.visible) ? cap.visible : [])
    const known = new Set(Array.isArray(cap.known) ? cap.known : [])
    const declared = new Set(Array.isArray(cap.declared) ? cap.declared : [])
    const own = new Set(Array.isArray(cap.own) ? cap.own : [])
    const allNames = new Set([...visible, ...known, ...declared, ...own])
    const groups = Array.isArray(cap.groups) ? cap.groups.slice() : []
    const byGroup = new Map(groups.map(g => [g.groupId, g]))
    const fullGroups = Array.isArray(full?.groups) ? full.groups : []
    for (const g of fullGroups) {
      if (!g || typeof g.groupId !== 'string') continue
      const local=byGroup.get(g.groupId)
      if (local && local.kind==='mcp' && local.connected===false && g.connected===false) {
        // gateCapabilities projects only permission flags. Read the reason from
        // the full group, but return only a local closed reason code.
        local.disconnectedReason=g.disconnectedReason
        local.server=g.server
      }
      if (!local) {
        // Disconnected MCPs have no registered tools, so the inventory-backed
        // view cannot include them. The full tri-state view still knows them.
        if (g.kind === 'mcp' && g.connected === false && g.l2Allowed === true) {
          groups.push(g); byGroup.set(g.groupId, g)
        }
      }
    }
    const byName = new Map()
    for (const g of groups) {
      if (!Array.isArray(g.tools)) continue
      for (const name of g.tools) {
        allNames.add(name)
        if (!byName.has(name)) byName.set(name, g)
      }
    }
    for (const name of allNames) {
      const safe = safeLabel(name)
      if (!safe) continue
      const g = byName.get(name) || null
      const l2Tool = g && Array.isArray(g.l2AllowedTools) ? g.l2AllowedTools.includes(name) : g?.l2Allowed !== false
      const l3Tool = g && Array.isArray(g.l3EnabledTools) ? g.l3EnabledTools.includes(name) : g?.l3Enabled !== false
      let code
      if (!l2Tool) code = 'workspace-disabled'
      else if (g?.kind === 'mcp' && g.connected === false) code = mcpReason(g.disconnectedReason)
      else if (!l3Tool) code = 'policy-disabled'
      else if (visible.has(name)) code = 'available'
      else code = 'runtime-not-visible'
      const row = rowFor(id, instanceName, safe, g?.groupId, code)
      if (row) rows.set(row.id, row)
    }
    // A selected shared MCP that has not produced any tool yet is still a real
    // (missing) tool group. Only list it when this workspace selected it.
    for (const g of groups) {
      if (!g || g.kind !== 'mcp' || g.connected !== false || g.l2Allowed !== true) continue
      if (Array.isArray(g.tools) && g.tools.length > 0) continue
      const server = safeLabel(g.server || String(g.groupId || '').replace(/^mcp:/, ''))
      if (!server) continue
      const name = `MCP · ${server}`
      const row = rowFor(id, instanceName, name, g.groupId, mcpReason(g.disconnectedReason))
      if (row) rows.set(row.id, row)
    }
    const allowed = Array.isArray(record?.allowedGroups) ? record.allowedGroups : []
    for (const entry of allowed.slice(0, 500)) {
      if (typeof entry !== 'string' || !entry.startsWith('tool:')) continue
      const name = safeLabel(entry.slice(5))
      if (!name || allNames.has(name)) continue
      const row = rowFor(id, instanceName, name, 'tool', 'allowed-but-missing')
      if (row) rows.set(row.id, row)
    }
    const limited = typeof cap.limited === 'string' ? cap.limited : ''
    complete = inventory.readable && !/未能读取|Unavailable:|门控不可用|gate unavailable/i.test(limited)
  } else {
    // Main Host / a Host without the workspace gate: report only observed
    // runtime visibility. No policy reason is invented.
    const visible = inventory.visible
    for (const name of inventory.all) {
      const safe = safeLabel(name)
      if (!safe) continue
      const code = visible?.has(name) ? 'available' : 'runtime-not-visible'
      const row = rowFor(id, instanceName, safe, '', code)
      if (row) rows.set(row.id, row)
    }
    complete = inventory.readable && !!visible
  }

  if (id === 'main') appendMainMcpCatalog(rows, id, instanceName, mcpCatalog)
  const items = dedupeRows([...rows.values()])
  return {
    ok: true,
    instanceId: id,
    instanceName: safeLabel(instanceName) || id,
    generatedAt: isoOf(stamp),
    sampledAt: stamp,
    complete,
    items,
  }
}

/** Authenticated internal endpoint body for /internal/delegate/tool-status. */
export async function spaceToolStatus({ ctx, policy, toolGate } = {}) {
  let id = null
  try {
    const record = policy?.getSpaceRecord?.()
    id = policy?.spaceId
    if (!record || typeof id !== 'string' || !SPACE_RE.test(id)) {
      return { ok: false, instanceId: null, complete: false, items: [] }
    }
    return await inspectLocalToolStatus({
      ctx, toolGate, record,
      instanceId: id, instanceName: typeof record.name === 'string' ? record.name : id,
    })
  } catch {
    return { ok: false, instanceId: id && SPACE_RE.test(id) ? id : null, complete: false, items: [] }
  }
}

function snapshotTime(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null
  if (Number.isFinite(snapshot.sampledAt) && snapshot.sampledAt > 0) return snapshot.sampledAt
  const parsed = Date.parse(snapshot.generatedAt || '')
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

async function defaultSpaceQuery(env, spaceId, timeoutMs) {
  const { callSpaceInternalDelegate } = await import('./space-delegate.js')
  return callSpaceInternalDelegate({
    hostManager: env.hostManager,
    spaceId,
    subroute: 'tool-status',
    body: {},
    method: 'POST',
    timeoutMs,
  })
}

/**
 * Aggregate real tool availability for the requested instance(s). Main reads
 * the local catalog in the main Host or a fresh pushed snapshot in the
 * standalone Hall. Spaces are queried only when already running/keepalive.
 */
export async function collectMonitorTools(env = {}, options = {}) {
  const stamp = nowOf(options.now)
  const scope = typeof options.scope === 'string' ? options.scope.trim() : ''
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Math.min(10000, Math.max(500, Math.floor(options.timeoutMs))) : DEFAULT_TIMEOUT_MS
  const querySpace = typeof options.querySpaceTools === 'function'
    ? options.querySpaceTools : ((spaceId, ms) => defaultSpaceQuery(env, spaceId, ms))
  const items = new Map()
  const targets = []
  const addRows = (source, instanceId, instanceName) => {
    const list = Array.isArray(source) ? source.slice(0, MAX_ROWS) : []
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || typeof raw.reasonCode !== 'string' || !hasReason(raw.reasonCode)) continue
      const row = rowFor(instanceId, instanceName, raw.name, raw.group, raw.reasonCode)
      if (row && !items.has(row.id)) items.set(row.id, row)
    }
  }
  const wanted = id => !scope || scope === id
  const mainState = env.hall?.mainStatus?.state || env.mainStatus?.state || (env.hall ? 'unknown' : 'running')

  if (wanted('main')) {
    if (!env.hall) {
      try {
        const local = await inspectLocalToolStatus({
          ctx: env.ctx, toolGate: env.toolGate || null, mcpCatalog: env.mcpCatalog || null,
          instanceId: 'main', instanceName: 'Main', now: stamp,
        })
        addRows(local.items, 'main', 'Main')
        targets.push(targetFor('main', 'Main', mainState, true, local.complete === false ? 'target-incomplete' : '', local.generatedAt))
      } catch {
        targets.push(targetFor('main', 'Main', mainState, false, 'target-unreachable'))
      }
    } else if (!['running', 'keepalive'].includes(mainState)) {
      targets.push(targetFor('main', 'Main', mainState, false, 'target-not-running'))
    } else {
      const snapshot = env.hall?.live?.toolStatus
      const sampled = snapshotTime(snapshot)
      if (!snapshot || !sampled) {
        targets.push(targetFor('main', 'Main', mainState, false, 'snapshot-unavailable'))
      } else if (sampled - stamp > 300000 || stamp - sampled > SNAPSHOT_MAX_AGE_MS) {
        targets.push(targetFor('main', 'Main', mainState, false, 'snapshot-stale', isoOf(sampled)))
      } else {
        addRows(snapshot.items, 'main', 'Main')
        targets.push(targetFor('main', 'Main', mainState, true, snapshot.complete === false ? 'target-incomplete' : '', isoOf(sampled)))
      }
    }
  }

  let spaces = []
  try { spaces = env.registry?.list?.({ includeArchived: false }) || [] } catch {}
  const selected = []
  for (const sp of spaces) {
    if (selected.length >= MAX_TARGETS - 1) break
    const id = typeof sp?.id === 'string' ? sp.id : ''
    if (!SPACE_RE.test(id) || id === 'main' || !wanted(id)) continue
    selected.push({ id, name: safeLabel(sp?.name) || id })
  }
  if (scope && scope !== 'main' && !SPACE_RE.test(scope)) {
    if (!targets.some(t => t.id === scope)) targets.push(targetFor('invalid', 'Invalid', 'unknown', false, 'target-invalid'))
  }
  const spaceResults = new Array(selected.length)
  await Promise.all(selected.map(async (sp, index) => {
    let state = 'unknown'
    try { state = env.hostManager?.getStatus?.(sp.id)?.state || 'unknown' } catch {}
    if (!['running', 'keepalive'].includes(state)) {
      spaceResults[index] = targetFor(sp.id, sp.name, state, false, 'target-not-running')
      return
    }
    try {
      const data = await querySpace(sp.id, timeoutMs)
      if (!data || data.ok !== true || data.instanceId !== sp.id) throw Error('Invalid tool-status response')
      addRows(data.items, sp.id, sp.name)
      const at = snapshotTime(data)
      spaceResults[index] = targetFor(sp.id, sp.name, state, true, data.complete === false ? 'target-incomplete' : '', at ? isoOf(at) : null)
    } catch {
      spaceResults[index] = targetFor(sp.id, sp.name, state, false, 'target-unreachable')
    }
  }))
  targets.push(...spaceResults.filter(Boolean))
  const list = dedupeRows([...items.values()])
  return {
    ok: true,
    generatedAt: isoOf(stamp),
    items: list,
    counts: toolCounts(list),
    targets,
  }
}
