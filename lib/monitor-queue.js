// Workspace 2.0 monitoring queue.
//
// This module owns the *monitoring* view of existing evidence. It never starts
// hosts, runs diagnostics, repairs configuration, or turns ordinary chat
// activity into an incident. `scanWorkspaceEvents` remains the collector;
// module health, runtime samples and resource updates stay in their own files.
//
// Persistence is intentionally small: first-seen timestamps, manual pins,
// suppressed member keys, and resolution outcomes. No logs or payloads are
// copied to this file.

import fs from 'node:fs'
import path from 'node:path'
import { readJsonSafe, shortHash, writeJsonAtomic } from './fs-utils.js'
import { collectMonitorTools } from './monitor-tools.js'

export const MONITOR_DOMAINS = Object.freeze([
  'runtime', 'modules', 'mcp', 'models', 'data', 'tasks',
])

const DOMAIN_SET = new Set(MONITOR_DOMAINS)
const KIND_SET = new Set(['fault', 'approval', 'conflict'])
const SEVERITY_SET = new Set(['danger', 'warning', 'info'])
const OUTCOME_SET = new Set(['action-success', 'dismissed', 'verified-recovery'])
const HISTORY_LIMIT = 200
const INCIDENT_LIMIT = 1000
const STATE_MAX_BYTES = 1024 * 1024
const STATE_NAME = 'monitor-queue.json'

const text = (value, max = 400) => typeof value === 'string' ? value.slice(0, max) : ''
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value)
const positiveInt = value => Number.isSafeInteger(value) && value > 0
const arrayOfStrings = (value, max = 64) => Array.isArray(value)
  ? [...new Set(value.filter(item => typeof item === 'string' && item).map(item => item.slice(0, 2048)))].slice(0, max)
  : []

function clock(ctx) {
  const candidate = typeof ctx?.now === 'function' ? ctx.now() : ctx?.now
  return Number.isFinite(candidate) && candidate > 0 ? Math.floor(candidate) : Date.now()
}

function statePath(mainHome) {
  if (typeof mainHome !== 'string' || !mainHome || !path.isAbsolute(mainHome)) {
    throw Error('Invalid main home')
  }
  const root = path.resolve(mainHome)
  const pluginParent = path.join(root, 'plugin-data')
  const dir = path.join(pluginParent, 'dsh-isolated-workspaces')
  for (const target of [pluginParent, dir]) {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false })
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw Error('Unsafe monitor directory')
  }
  const file = path.join(dir, STATE_NAME)
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > STATE_MAX_BYTES)) {
    throw Error('Unsafe monitor state')
  }
  return file
}

function emptyState() {
  return { schema: 1, incidents: [], history: [] }
}

function cleanSnap(value) {
  const snap = plain(value) ? value : {}
  return {
    incidentId: text(snap.incidentId, 2048),
    category: text(snap.category, 64),
    domain: DOMAIN_SET.has(snap.domain) ? snap.domain : 'tasks',
    kind: KIND_SET.has(snap.kind) ? snap.kind : 'fault',
    blocking: snap.blocking === true,
    targetId: text(snap.targetId, 128) || null,
    targetName: text(snap.targetName, 240),
    titleZh: text(snap.titleZh, 400),
    titleEn: text(snap.titleEn, 500),
    sourceId: text(snap.sourceId, 512),
    moduleKey: text(snap.moduleKey, 64),
    moduleCode: text(snap.moduleCode, 64),
  }
}

function cleanHistory(value) {
  if (!plain(value)) return null
  const outcome = OUTCOME_SET.has(value.outcome) ? value.outcome : null
  const at = positiveInt(value.at) ? value.at : null
  if (!outcome || !at) return null
  const snap = cleanSnap(value)
  return {
    id: text(value.id, 128) || `mh-${at}-${shortHash(JSON.stringify([snap.incidentId, outcome, at]), 8)}`,
    key: text(value.key, 2048),
    eventId: text(value.eventId, 2048),
    incidentId: snap.incidentId,
    outcome,
    at,
    actionId: text(value.actionId, 128),
    actionLabel: text(value.actionLabel, 240),
    message: text(value.message, 600),
    needsReload: value.needsReload === true,
    verified: outcome === 'verified-recovery' || value.verified === true,
    spaceId: text(value.spaceId, 128) || null,
    spaceName: text(value.spaceName, 240),
    domain: snap.domain,
    kind: snap.kind,
    titleZh: snap.titleZh,
    titleEn: snap.titleEn,
  }
}

function readState(mainHome) {
  const file = statePath(mainHome)
  const raw = readJsonSafe(file, null)
  if (!plain(raw) || raw.schema !== 1) return emptyState()
  const incidents = []
  for (const item of Array.isArray(raw.incidents) ? raw.incidents : []) {
    if (!plain(item)) continue
    const key = text(item.key, 2048)
    const firstSeen = positiveInt(item.firstSeen) ? item.firstSeen : null
    if (!key || !firstSeen) continue
    incidents.push({
      key,
      firstSeen,
      pinned: item.pinned === true,
      pinAt: positiveInt(item.pinAt) ? item.pinAt : null,
      suppressed: arrayOfStrings(item.suppressed),
      memberKeys: arrayOfStrings(item.memberKeys),
      snap: cleanSnap(item.snap),
    })
    if (incidents.length >= INCIDENT_LIMIT) break
  }
  const history = []
  for (const item of Array.isArray(raw.history) ? raw.history : []) {
    const clean = cleanHistory(item)
    if (clean) history.push(clean)
  }
  return { schema: 1, incidents, history: history.slice(-HISTORY_LIMIT) }
}

function writeState(mainHome, state) {
  const file = statePath(mainHome)
  const payload = {
    schema: 1,
    incidents: state.incidents.slice(0, INCIDENT_LIMIT),
    history: state.history.slice(-HISTORY_LIMIT),
  }
  if (Buffer.byteLength(JSON.stringify(payload)) > STATE_MAX_BYTES) throw Error('Monitor state too large')
  writeJsonAtomic(file, payload)
}

function severityOf(value) {
  return SEVERITY_SET.has(value) ? value : 'info'
}

function classify(evt, category, payload, title, detail) {
  let domain = 'tasks'
  let kind = 'approval'
  let blocking = false
  let cause = null
  switch (category) {
    case 'main-runtime':
    case 'runtime':
      domain = 'runtime'; kind = 'fault'; blocking = true
      break
    case 'module-health':
      domain = 'modules'
      kind = payload.code === 'legacy_active' ? 'conflict' : 'fault'
      blocking = true
      cause = payload.code === 'legacy_link' ? 'legacy-link' : null
      break
    case 'plugin':
    case 'exclusive-plugin':
      domain = 'modules'; kind = 'approval'
      break
    case 'mcp':
      domain = 'mcp'; kind = 'fault'; blocking = true
      break
    case 'tool':
      domain = DOMAIN_SET.has(evt.monitorDomain) ? evt.monitorDomain : 'modules'
      kind = 'fault'
      break
    case 'directory':
      domain = 'data'; kind = 'fault'; blocking = true
      break
    case 'settings-subscription':
      domain = 'models'
      kind = (title + ' ' + detail).includes('订阅冲突') ? 'conflict' : 'approval'
      cause = kind === 'conflict' ? 'subscription-conflict' : null
      break
    case 'subscription-data':
      domain = 'models'; kind = 'fault'
      break
    case 'role':
      domain = 'tasks'; kind = 'approval'
      break
    case 'role-data':
      domain = 'tasks'; kind = 'fault'
      break
    case 'schedule':
      domain = 'tasks'; kind = 'approval'
      break
    default:
      domain = DOMAIN_SET.has(evt.monitorDomain) ? evt.monitorDomain : 'tasks'
      kind = KIND_SET.has(evt.monitorKind) ? evt.monitorKind : (severityOf(evt.severity) === 'info' ? 'approval' : 'fault')
  }
  if (typeof evt.blocking === 'boolean') blocking = evt.blocking
  return { domain, kind, blocking, cause }
}

function englishCopy(n) {
  const sp = n.spaceId === 'main' ? 'Main' : n.spaceName || n.spaceId || 'Workspace'
  const p = n.payload || {}
  switch (n.category) {
    case 'main-runtime':
      if (n.eventId.startsWith('main-profile-corrupt')) return {
        title: 'Main app profile is damaged',
        detail: 'profiles/desktop/package.json cannot be read. Workspaces in the Hall remain usable. Restore a profile backup from Main App Rescue.',
        impact: 'The main app profile cannot be loaded reliably.',
      }
      return {
        title: `Main app failed to start or run [${p.code || 'MAIN_START'}]`,
        detail: 'The independent Hall and workspaces remain usable. Inspect crash logs, disable a suspect plugin, or restore a backup in Main App Rescue before retrying.',
        impact: 'The main app is not running normally; workspaces remain usable.',
      }
    case 'runtime':
      return {
        title: `${sp} stopped unexpectedly`,
        detail: 'The workspace exited unexpectedly. Retry starting it or restore the previous snapshot. The raw error remains in diagnostics.',
        impact: `Workspace "${sp}" is unavailable; related tasks may be interrupted.`,
      }
    case 'module-health': {
      const keyLabels = {
        gate: 'Tool gate', prompts: 'Prompts', presets: 'Presets', router: 'Router',
        context: 'Context', search: 'Search', tags: 'Tags', singleEntry: 'Single entry',
        workspaces: 'Workspaces', plugins: 'Plugins',
      }
      return {
        title: `${sp} · ${keyLabels[p.key] || 'Session hub'} [${p.code || 'unknown'}]`,
        detail: p.code === 'legacy_link'
          ? 'The legacy data directory contains a link, so migration is paused. Verify the source in Module health.'
          : 'Check the live module state and recovery history in Module health.',
        impact: `A module or capability in "${sp}" is unavailable or needs attention.`,
      }
    }
    case 'plugin': {
      const pkg = p.pkgName || 'unknown'
      return {
        title: `${sp} still uses "${pkg}", which the main app removed`,
        detail: 'Remove it from this workspace allowlist or keep it as a workspace-only copy. Other workspaces are not changed.',
        impact: `The workspace still references a plugin the main app no longer includes.`,
      }
    }
    case 'exclusive-plugin': {
      const pkg = p.pkgName || 'unknown'
      return {
        title: `${sp} installed workspace-only plugin "${pkg}"`,
        detail: 'It currently applies only to this workspace. Confirm that it should stay here or remove it.',
        impact: 'Workspace-only addition; the main app is unchanged.',
      }
    }
    case 'mcp': {
      const server = p.serverName || 'MCP'
      return {
        title: `Shared MCP "${server}" is unavailable for ${sp}`,
        detail: 'The shared connection selected by this workspace is unavailable. Convert it to a workspace-only direct connection or remove it from this workspace.',
        impact: `MCP tools from "${server}" are unavailable in "${sp}".`,
      }
    }
    case 'directory':
      return {
        title: `${sp} has missing bound directories`,
        detail: 'One or more bound directories cannot be accessed. Relocate them in Workspace Details.',
        impact: `Bound directories for "${sp}" are unavailable.`,
      }
    case 'schedule':
      return {
        title: `${sp} has enabled scheduled tasks but keep-alive is off`,
        detail: 'If the window closes, scheduled tasks may not run. Enable keep-alive for this workspace or leave it off.',
        impact: 'Scheduled tasks may not run after the window is closed.',
      }
    case 'role':
      return {
        title: `${sp} · Role conflict request`,
        detail: `Requested tool groups: ${Array.isArray(p.groups) ? p.groups.join(', ') : ''}`,
        impact: 'A role requests additional tool groups for this workspace.',
      }
    case 'settings-subscription':
      return {
        title: `${sp} · Settings subscription needs review`,
        detail: n.kind === 'conflict'
          ? 'The main, local and previous values are preserved as separate choices. Choose a value; reload the workspace after applying.'
          : 'Review the requested settings change and approve or reject it. Reload the workspace after applying.',
        impact: n.kind === 'conflict'
          ? 'A subscribed setting has conflicting values; nothing was overwritten automatically.'
          : 'A settings subscription change is waiting for a decision.',
      }
    case 'subscription-data':
      return {
        title: `${sp} · Subscription check failed`,
        detail: 'The subscription state could not be inspected. Review settings and the profile; nothing was overwritten automatically.',
        impact: 'Subscription state could not be verified.',
      }
    case 'role-data':
      return {
        title: `${sp} · Role request could not be read`,
        detail: 'Review the workspace configuration. No request was approved or rejected automatically.',
        impact: 'Role requests could not be verified.',
      }
    case 'tool':
      return { title: n.title, detail: n.detail, impact: `A tool is unavailable in ${sp}.` }
    default:
      return { title: n.title, detail: n.detail, impact: n.impactZh || '' }
  }
}

function chineseImpact(n) {
  const sp = n.spaceName || n.spaceId || '当前实例'
  const p = n.payload || {}
  switch (n.category) {
    case 'main-runtime':
      return n.eventId.startsWith('main-profile-corrupt')
        ? '主界面配置档案无法可靠读取。'
        : '主界面未能正常运行；独立大厅与各工作空间仍可使用。'
    case 'runtime': return `空间「${sp}」不可用，相关任务可能中断。`
    case 'module-health': return `空间「${sp}」的某项模块或能力不可用，需关注。`
    case 'plugin': return `空间仍引用主界面已移除的插件「${p.pkgName || 'unknown'}」。`
    case 'exclusive-plugin': return '仅在本空间新增，主界面未受影响。'
    case 'mcp': return `空间「${sp}」无法使用共享 MCP「${p.serverName || 'MCP'}」提供的工具。`
    case 'directory': return `空间「${sp}」的绑定目录无法访问。`
    case 'schedule': return '关闭窗口后，已启用的定时任务可能无法执行。'
    case 'role': return `角色请求为空间「${sp}」增加工具组。`
    case 'settings-subscription': return n.kind === 'conflict'
      ? '订阅设置存在主端、本地与上次值冲突；未自动覆盖。'
      : '订阅设置变更等待批准或拒绝。'
    case 'subscription-data': return '订阅状态无法核验。'
    case 'role-data': return '角色请求无法核验。'
    case 'tool': return `空间「${sp}」中有工具不可用。`
    default: return n.impactZh || ''
  }
}

function diagnosticFor(n) {
  switch (n.category) {
    case 'main-runtime': return { view: 'rescue', spaceId: 'main' }
    case 'runtime': return { view: 'runtime', spaceId: n.spaceId || 'main' }
    case 'module-health': return { view: 'modules', spaceId: n.spaceId || 'main' }
    case 'tool': return { view: 'tools', spaceId: n.spaceId || 'main' }
    case 'mcp': return n.spaceId ? { view: 'details', spaceId: n.spaceId } : null
    case 'plugin':
    case 'exclusive-plugin':
    case 'directory':
    case 'role':
    case 'settings-subscription':
    case 'subscription-data':
    case 'role-data':
    case 'schedule':
      return n.spaceId ? { view: 'details', spaceId: n.spaceId } : null
    default:
      return n.spaceId === 'main' ? { view: 'rescue', spaceId: 'main' }
        : n.spaceId ? { view: 'details', spaceId: n.spaceId } : null
  }
}

/** Convert one collector event into the stable, bounded shape used internally. */
function normalizeRaw(raw, now) {
  const evt = plain(raw) ? raw : {}
  const id = typeof evt.id === 'string' && evt.id.trim() ? evt.id.trim().slice(0, 2048) : ''
  if (!id) return null
  const revision = evt.evidenceRevision == null ? '' : String(evt.evidenceRevision)
  const storageKey = revision ? `${id}@${shortHash(revision, 10)}` : id
  const category = text(evt.category, 64) || 'general'
  const payload = plain(evt.payload) ? evt.payload : {}
  const rawSpace = typeof evt.spaceId === 'string' && evt.spaceId ? evt.spaceId.slice(0, 128) : null
  const spaceId = rawSpace || (category === 'main-runtime' ? 'main' : null)
  const spaceName = text(evt.spaceName, 240) || spaceId || ''
  let title = text(evt.title, 400) || id
  let detail = text(evt.detail, 1200)
  if (category === 'module-health') {
    const zhKeys = {
      gate: '工具门控', prompts: '提示词面板', router: '模型路由', presets: '预设',
      context: '上下文', tags: '分类与收藏', search: '模型搜索', singleEntry: '单入口',
      workspaces: '工作空间', plugins: '插件',
    }
    const zhCodes = {
      ok: '已就绪', disabled: '已停用', starting: '正在启动', legacy_active: '旧插件仍在运行',
      storage: '存储异常', config: '配置异常', legacy_link: '旧目录是联接，未直接导入',
      legacy_invalid: '旧数据格式无效', legacy_read: '读取旧数据失败', legacy_receipt: '旧数据导入凭证异常',
      legacy_partial: '旧数据仅部分导入', start_failed: '启动失败', unknown: '未检测到有效信息',
    }
    const stamp = (text(payload.code, 64) || 'unknown')
    title = `${spaceId === 'main' ? '主界面' : spaceName || '实例'} · ${zhKeys[payload.key] || '会话中枢'}`
    detail = zhCodes[stamp] || '请在模块健康页查看运行状态与历史。'
  }
  const actions = (Array.isArray(evt.actions) ? evt.actions : []).slice(0, 16).flatMap(action => {
    if (!plain(action) || typeof action.id !== 'string' || !action.id) return []
    return [{
      id: action.id.slice(0, 128),
      label: text(action.label, 320) || action.id.slice(0, 128),
      style: ['primary', 'danger', 'ghost'].includes(action.style) ? action.style : 'ghost',
    }]
  })
  const cls = classify(evt, category, payload, title, detail)
  const serverName = category === 'mcp' ? text(payload.serverName, 240) : ''
  const groupId = category === 'mcp' && serverName ? `mcp:${serverName}` : null
  const member = {
    eventId: id,
    storageKey,
    groupId,
    category,
    severity: severityOf(evt.severity),
    spaceId,
    eventSpaceId: rawSpace,
    spaceName,
    payload,
    actions,
    domain: cls.domain,
    kind: cls.kind,
    blocking: cls.blocking,
    cause: cls.cause,
    sourceId: category === 'mcp' ? serverName : text(payload.key, 256),
    moduleKey: category === 'module-health' ? text(payload.key, 64) : '',
    moduleCode: category === 'module-health' ? text(payload.code, 64) : '',
    title,
    titleEn: '',
    detail,
    detailEn: '',
    impactZh: '',
    impactEn: '',
    diagnostic: null,
  }
  const en = englishCopy(member)
  member.titleEn = text(en.title, 500)
  member.detailEn = text(en.detail, 1200)
  member.impactEn = text(en.impact, 600)
  member.impactZh = text(chineseImpact(member), 600)
  member.diagnostic = diagnosticFor(member)
  return member
}

function snapOfMember(m, now) {
  return {
    incidentId: m.eventId,
    category: m.category,
    domain: m.domain,
    kind: m.kind,
    blocking: m.blocking,
    targetId: m.spaceId,
    targetName: m.spaceName,
    titleZh: m.title,
    titleEn: m.titleEn,
    sourceId: m.sourceId,
    moduleKey: m.moduleKey,
    moduleCode: m.moduleCode,
    firstSeen: now,
  }
}

function describeMcpGroup(serverName, members) {
  const names = []
  const affected = []
  for (const m of members) {
    const id = m.spaceId || 'main'
    if (affected.some(item => item.id === id)) continue
    affected.push({ id, name: m.spaceName || id })
    names.push(m.spaceName || id)
  }
  const count = affected.length
  return {
    title: count > 1
      ? `共享 MCP「${serverName}」不可用，影响 ${count} 个空间`
      : `共享 MCP「${serverName}」不可用`,
    titleEn: count > 1
      ? `Shared MCP "${serverName}" is unavailable; affects ${count} workspaces`
      : `Shared MCP "${serverName}" is unavailable`,
    detail: `主界面共享连接当前未接入或未启用。已选用该连接的空间：${names.join('、')}。`,
    detailEn: `The shared connection is not currently available from the main app. Workspaces that selected it: ${names.join(', ')}.`,
    impactZh: `共享连接不可用；受影响实例：${names.join('、')}。`,
    impactEn: `The shared connection is unavailable; affected instances: ${names.join(', ')}.`,
    affected,
    cause: null,
    diagnostic: affected.length ? { view: 'details', spaceId: affected[0].id } : null,
  }
}

function makeGroup(key, members, now) {
  if (members[0].category === 'mcp' && members[0].groupId) {
    const first = members[0]
    const serverName = first.payload.serverName || first.groupId.slice(4)
    const meta = describeMcpGroup(serverName, members)
    return {
      key,
      grouped: true,
      category: 'mcp',
      domain: 'mcp',
      kind: 'fault',
      blocking: true,
      members,
      snap: {
        incidentId: key,
        category: 'mcp',
        domain: 'mcp',
        kind: 'fault',
        blocking: true,
        targetId: null,
        targetName: serverName,
        titleZh: meta.title,
        titleEn: meta.titleEn,
        sourceId: `mcp:${serverName}`,
        moduleKey: '',
        moduleCode: '',
        firstSeen: now,
      },
      mcp: meta,
    }
  }
  const m = members[0]
  return {
    key,
    grouped: false,
    category: m.category,
    domain: m.domain,
    kind: m.kind,
    blocking: m.blocking,
    members,
    snap: snapOfMember(m, now),
  }
}

function buildGroups(rawEvents, now) {
  const normalized = []
  for (const raw of Array.isArray(rawEvents) ? rawEvents : []) {
    const member = normalizeRaw(raw, now)
    if (member) normalized.push(member)
  }
  const groups = new Map()
  for (const member of normalized) {
    const key = member.groupId || member.storageKey
    let group = groups.get(key)
    if (!group) {
      group = { key, members: [], seen: new Set() }
      groups.set(key, group)
    }
    // A repeated collector sample is the same member; never count it twice.
    if (!group.seen.has(member.storageKey)) {
      group.seen.add(member.storageKey)
      group.members.push(member)
    }
  }
  const result = new Map()
  for (const [key, group] of groups) result.set(key, makeGroup(key, group.members, now))
  return result
}

function publicMember(m) {
  return {
    eventId: m.eventId,
    storageKey: m.storageKey,
    category: m.category,
    severity: m.severity,
    spaceId: m.spaceId,
    eventSpaceId: m.eventSpaceId,
    spaceName: m.spaceName,
    title: m.title,
    titleEn: m.titleEn,
    detail: m.detail,
    detailEn: m.detailEn,
    actions: m.actions,
    payload: m.payload,
    diagnostic: m.diagnostic,
  }
}

function affectedOf(members) {
  const rows = []
  for (const m of members) {
    if (!m.spaceId) continue
    if (rows.some(row => row.id === m.spaceId)) continue
    rows.push({ id: m.spaceId, name: m.spaceName || m.spaceId })
  }
  return rows
}

function incidentView(group, activeMembers, stored, now) {
  if (group.category === 'mcp' && group.grouped) {
    const serverName = group.snap.targetName
    const meta = describeMcpGroup(serverName, activeMembers)
    return {
      id: group.key,
      domain: 'mcp',
      kind: 'fault',
      blocking: true,
      pinned: stored.pinned === true,
      firstSeen: stored.firstSeen,
      lastSeen: now,
      targetId: null,
      targetName: serverName,
      affected: meta.affected,
      title: meta.title,
      titleEn: meta.titleEn,
      detail: meta.detail,
      detailEn: meta.detailEn,
      impactZh: meta.impactZh,
      impactEn: meta.impactEn,
      cause: null,
      severity: 'danger',
      sourceCategory: 'mcp',
      diagnostic: meta.diagnostic,
      grouped: true,
      members: activeMembers.map(publicMember),
    }
  }
  const m = activeMembers[0]
  return {
    id: group.key,
    domain: m.domain,
    kind: m.kind,
    blocking: m.blocking,
    pinned: stored.pinned === true,
    firstSeen: stored.firstSeen,
    lastSeen: now,
    targetId: m.spaceId,
    targetName: m.spaceName || m.spaceId || '',
    affected: affectedOf([m]),
    title: m.title,
    titleEn: m.titleEn,
    detail: m.detail,
    detailEn: m.detailEn,
    impactZh: m.impactZh,
    impactEn: m.impactEn,
    cause: m.cause,
    severity: m.severity,
    sourceCategory: m.category,
    diagnostic: m.diagnostic,
    grouped: false,
    members: [publicMember(m)],
  }
}

async function collectRaw(ctx) {
  if (typeof ctx.collectEvents === 'function') {
    const result = await ctx.collectEvents()
    return Array.isArray(result) ? result : Array.isArray(result?.events) ? result.events : []
  }
  if (Array.isArray(ctx.events)) return ctx.events
  const { scanWorkspaceEvents } = await import('./events-center.js')
  return scanWorkspaceEvents(ctx).events
}

async function mcpConnected(ctx, serverName) {
  let servers = []
  try {
    if (Array.isArray(ctx.mcpCatalog?.servers)) servers = ctx.mcpCatalog.servers
    else if (typeof ctx.collectMcpCatalog === 'function') servers = (await ctx.collectMcpCatalog())?.servers || []
  } catch { return false }
  return servers.some(item => item && item.server === serverName && item.connected === true)
}

async function verifyRecovery(ctx, old) {
  const snap = old.snap || {}
  try {
    if (snap.category === 'main-runtime') {
      const state = (ctx.mainStatus || ctx.hall?.mainStatus)?.state
      if (String(snap.incidentId).startsWith('main-profile-corrupt:')) {
        if (typeof ctx.profileHealthy === 'boolean') return ctx.profileHealthy
        const { inspectMainRescue } = await import('./main-rescue.js')
        const mainStatus = ctx.mainStatus || ctx.hall?.mainStatus || { state: 'unknown' }
        if (!ctx.mainHome) return false
        return inspectMainRescue({ mainHome: ctx.mainHome, mainStatus }).profileHealth?.ok === true
      }
      return state === 'running'
    }
    if (snap.category === 'runtime' && snap.targetId && ctx.hostManager?.getStatus) {
      const state = ctx.hostManager.getStatus(snap.targetId)?.state
      return state === 'running' || state === 'keepalive'
    }
    if (snap.category === 'mcp') {
      const serverName = String(snap.sourceId || '').startsWith('mcp:') ? snap.sourceId.slice(4) : ''
      return serverName ? mcpConnected(ctx, serverName) : false
    }
    if (snap.category === 'directory' && snap.targetId && ctx.registry?.get) {
      const space = ctx.registry.get(snap.targetId)
      if (!space) return false
      const dirs = [space.primaryDir, ...(Array.isArray(space.extraDirs) ? space.extraDirs : [])].filter(Boolean)
      return dirs.length > 0 && dirs.every(dir => fs.existsSync(dir))
    }
    if (snap.category === 'module-health' && snap.targetId) {
      let view
      if (typeof ctx.moduleView === 'function') view = await ctx.moduleView(snap.targetId)
      else {
        const { moduleView } = await import('./module-health.js')
        view = moduleView(ctx, snap.targetId)
      }
      const marker = String(snap.incidentId || '').split(':').at(-1)
      const firstAt = /^\d+$/.test(marker || '') ? Number(marker) : null
      return view?.ok === true && view.stale !== true && Array.isArray(view.history) &&
        view.history.some(row => row.key === snap.moduleKey && row.code === snap.moduleCode &&
          (firstAt === null || row.firstAt === firstAt) && positiveInt(row.recoveredAt))
    }
  } catch { return false }
  return false
}

function noteHistory(state, old, entry, now) {
  const snap = cleanSnap(old.snap)
  const clean = cleanHistory({
    ...entry,
    key: old.key,
    incidentId: snap.incidentId || old.key,
    at: now,
    spaceName: entry.spaceName || snap.targetName,
    domain: snap.domain,
    kind: snap.kind,
    titleZh: snap.titleZh,
    titleEn: snap.titleEn,
  })
  if (!clean) return
  clean.id = `mh-${now}-${shortHash([old.key, clean.outcome, state.history.length, clean.actionId].join('|'), 8)}`
  state.history.push(clean)
  if (state.history.length > HISTORY_LIMIT) state.history.splice(0, state.history.length - HISTORY_LIMIT)
}

function filterScope(args) {
  const raw = args?.spaceId ?? args?.query?.spaceId ?? ''
  if (typeof raw !== 'string') return ''
  const value = raw.trim()
  return /^(main|[a-z0-9][a-z0-9_-]{1,63})$/.test(value) ? value : ''
}

async function toolInventory(ctx, scope) {
  // The real source is the live Host catalog / already-running target's
  // authenticated internal endpoint. Explicit plugin callers may still inject
  // a custom fact list for tests or an additional diagnostic producer.
  if (!Array.isArray(ctx.toolAvailability) && typeof ctx.collectToolAvailability !== 'function') {
    try {
      return await collectMonitorTools(ctx, { scope, now: clock(ctx) })
    } catch {
      return {
        ok: true, generatedAt: new Date(clock(ctx)).toISOString(), items: [], targets: [],
        counts: { total: 0, available: 0, restricted: 0, faults: 0, unknown: 0 },
      }
    }
  }
  let source = ctx.toolAvailability
  try {
    if (typeof ctx.collectToolAvailability === 'function') source = await ctx.collectToolAvailability()
  } catch { source = null }
  let rows = Array.isArray(source) ? source : Array.isArray(source?.items) ? source.items : Array.isArray(source?.tools) ? source.tools : []
  rows = (Array.isArray(rows) ? rows : []).slice(0, 200).flatMap((row, index) => {
    if (!plain(row)) return []
    const name = text(row.name || row.tool || row.server, 200) || `tool-${index + 1}`
    const instanceId = text(row.instanceId || row.spaceId, 64) || 'main'
    const rawState = text(row.state || row.status, 32).toLowerCase()
    const intentional = row.intentional === true || ['disabled', 'off', 'restricted', 'blocked', 'policy', 'policy-off', 'not-requested', 'closed', 'paused'].includes(rawState)
    const available = row.available === true || ['available', 'ready', 'enabled', 'online', 'connected'].includes(rawState)
    let fault = typeof row.fault === 'boolean'
      ? row.fault && !intentional && !available
      : !available && !intentional && ['disconnected', 'offline', 'error', 'missing', 'unavailable', 'conflict', 'unsupported', 'failed', 'expired'].includes(rawState)
    if (available) fault = false
    const state = available ? 'available' : intentional ? 'restricted' : fault ? (rawState || 'unavailable') : 'unknown'
    return [{
      id: text(row.id, 300) || `${instanceId}:${name}`,
      name,
      instanceId,
      instanceName: text(row.instanceName || row.spaceName, 120),
      available,
      state,
      fault,
      intentional,
      reason: text(row.reason, 500),
      reasonEn: text(row.reasonEn, 500),
    }]
  })
  if (scope) rows = rows.filter(row => row.instanceId === scope)
  return {
    ok: true,
    items: rows,
    counts: {
      total: rows.length,
      available: rows.filter(row => row.available).length,
      restricted: rows.filter(row => row.intentional).length,
      faults: rows.filter(row => row.fault).length,
      unknown: rows.filter(row => !row.available && !row.intentional && !row.fault).length,
    },
  }
}

async function doctorSummary(ctx) {
  let rows = Array.isArray(ctx.doctorReports) ? ctx.doctorReports : null
  if (!rows) {
    try {
      const { listDoctorReports } = await import('./space-doctor.js')
      rows = listDoctorReports(ctx.mainHome, { limit: 20 })
    } catch { rows = [] }
  }
  return (Array.isArray(rows) ? rows : []).slice(0, 20).flatMap(row => {
    if (!plain(row)) return []
    return [{
      reportId: text(row.reportId, 128),
      checkedAt: text(row.checkedAt, 64),
      scopeLabel: text(row.scopeLabel, 240),
      scopeSpaceId: text(row.scopeSpaceId, 128) || null,
      overallHealth: text(row.overallHealth, 32) || 'unknown',
      checkedCount: Number.isFinite(row.checkedCount) ? row.checkedCount : null,
      totalErrors: Number.isFinite(row.totalErrors) ? row.totalErrors : null,
      totalWarnings: Number.isFinite(row.totalWarnings) ? row.totalWarnings : null,
      unchecked: Number.isFinite(row.unchecked) ? row.unchecked : null,
    }]
  })
}

/**
 * GET snapshot (default), or POST {action:'pin'|'unpin', id[, spaceId]}.
 * `ctx` is the existing events/runtime environment: mainHome, registry,
 * hostManager, hall, mcpCatalog, installAnchor, mainStatus, mainFailure.
 * Tests/tools may inject `events` or `collectEvents` instead of disk sources.
 */
export async function monitorQueue(ctx = {}, args = {}) {
  try {
    if (!ctx || typeof ctx !== 'object') return { ok: false, error: '监测队列不可用 / Monitor queue unavailable' }
    const method = String(args?.method || (args?.action ? 'POST' : 'GET')).toUpperCase()
    if (method === 'POST') {
      const body = plain(args.body) ? args.body : args
      const action = typeof body.action === 'string' ? body.action : ''
      const id = typeof body.id === 'string' ? body.id.slice(0, 2048) : ''
      if (!['pin', 'unpin'].includes(action) || !id) {
        return { ok: false, error: '仅支持置顶或取消置顶现有事项 / Only pin and unpin are supported.' }
      }
      const state = readState(ctx.mainHome)
      const incident = state.incidents.find(item => item.key === id)
      if (!incident) return { ok: false, error: '事项已变化，请刷新后重试 / The item changed; refresh and retry.' }
      const pinned = action === 'pin'
      if (incident.pinned !== pinned) {
        incident.pinned = pinned
        incident.pinAt = pinned ? clock(ctx) : null
        writeState(ctx.mainHome, state)
      }
      const scoped = Object.hasOwn(body, 'spaceId') ? body.spaceId : args.spaceId
      return await monitorQueue(ctx, { spaceId: scoped })
    }
    return await readMonitorQueue(ctx, args || {})
  } catch {
    return { ok: false, error: '监测状态暂不可用，请检查本地监测数据 / Monitor state unavailable; check its local data.' }
  }
}

async function readMonitorQueue(ctx, args) {
  const mainHome = ctx.mainHome
  const now = clock(ctx)
  const state = readState(mainHome)
  const raw = await collectRaw(ctx)
  const groups = buildGroups(raw, now)
  const oldByKey = new Map(state.incidents.map(item => [item.key, item]))
  const next = []
  let dirty = false

  for (const group of groups.values()) {
    const old = oldByKey.get(group.key)
    const memberKeys = group.members.map(member => member.storageKey)
    const oldSuppressed = Array.isArray(old?.suppressed) ? old.suppressed : []
    const suppressed = oldSuppressed.filter(key => memberKeys.includes(key))
    const oldMembers = Array.isArray(old?.memberKeys) ? old.memberKeys : []
    let firstSeen = positiveInt(old?.firstSeen) ? old.firstSeen : now
    let pinned = old?.pinned === true
    let pinAt = positiveInt(old?.pinAt) ? old.pinAt : null
    const oldActive = oldMembers.filter(key => !oldSuppressed.includes(key))
    const added = memberKeys.filter(key => !oldMembers.includes(key))
    // A wholly handled incident returns only after meaningful new evidence
    // (another affected member or a new evidence revision).
    if (old && oldActive.length === 0 && oldSuppressed.length > 0 && added.length > 0) {
      firstSeen = now
      pinned = false
      pinAt = null
    }
    const snap = cleanSnap({ ...group.snap, firstSeen })
    // firstSeen is persisted on the record, not inside the bounded snapshot.
    delete snap.firstSeen
    const record = { key: group.key, firstSeen, pinned, pinAt, suppressed, memberKeys, snap }
    next.push(record)
    if (JSON.stringify(record) !== JSON.stringify(old)) dirty = true
  }
  next.sort((a, b) => a.key.localeCompare(b.key))
  for (const old of state.incidents) {
    if (groups.has(old.key)) continue
    dirty = true
    if (await verifyRecovery(ctx, old)) {
      noteHistory(state, old, {
        outcome: 'verified-recovery',
        actionId: 'verified-recovery',
        actionLabel: '已验证恢复',
        message: '新证据确认该事项已恢复。',
        verified: true,
      }, now)
    }
  }
  if (dirty) {
    state.incidents = next.slice(0, INCIDENT_LIMIT)
    writeState(mainHome, state)
  }
  const records = new Map((dirty ? state.incidents : next).map(item => [item.key, item]))

  const allItems = []
  for (const group of groups.values()) {
    const record = records.get(group.key)
    if (!record) continue
    const suppressed = new Set(record.suppressed)
    const activeMembers = group.members.filter(member => !suppressed.has(member.storageKey))
    if (!activeMembers.length) continue
    allItems.push(incidentView(group, activeMembers, record, now))
  }
  const scope = filterScope(args)
  const visible = scope
    ? allItems.filter(item => item.affected.some(affected => affected.id === scope))
    : allItems
  visible.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) ||
    (b.firstSeen - a.firstSeen) || a.id.localeCompare(b.id))

  const domains = MONITOR_DOMAINS.map(id => ({ id, total: 0, fault: 0, approval: 0, conflict: 0, blocking: 0 }))
  const domainMap = new Map(domains.map(row => [row.id, row]))
  const counts = { total: visible.length, fault: 0, approval: 0, conflict: 0, blocking: 0, pinned: 0 }
  for (const item of visible) {
    const row = domainMap.get(item.domain)
    if (row) {
      row.total++
      row[item.kind]++
      if (item.blocking) row.blocking++
    }
    counts[item.kind]++
    if (item.blocking) counts.blocking++
    if (item.pinned) counts.pinned++
  }

  let operations = []
  try {
    operations = typeof ctx.registry?.getEventHistory === 'function'
      ? ctx.registry.getEventHistory(200)
      : Array.isArray(ctx.operations) ? ctx.operations : []
  } catch { operations = [] }
  let instances = [{ id: 'main', name: 'Main' }]
  try {
    if (ctx.registry?.list) {
      instances.push(...ctx.registry.list({ includeArchived: false }).filter(sp => sp && typeof sp.id === 'string').map(sp => ({
        id: sp.id, name: text(sp.name, 240) || sp.id,
      })))
    } else if (Array.isArray(ctx.instances)) instances = ctx.instances.map(row => ({ id: text(row.id, 128), name: text(row.name, 240) || text(row.id, 128) })).filter(row => row.id)
  } catch { /* The queue remains readable if the registry is damaged. */ }

  return {
    ok: true,
    generatedAt: new Date(now).toISOString(),
    scope: scope ? { spaceId: scope, name: instances.find(row => row.id === scope)?.name || scope } : null,
    instances,
    counts,
    domains,
    queue: visible,
    history: operations,
    operations,
    outcomes: state.history.slice().reverse(),
    ...(ctx.summaryOnly ? {} : {tools:await toolInventory(ctx,scope)}),
    doctor: { reports: await doctorSummary(ctx) },
  }
}

/**
 * Called by events-center after a real user action succeeded. It records only
 * the outcome and suppresses the same observed member until it disappears or
 * new evidence arrives. It never marks an action as verified recovery.
 */
export function recordMonitorResolution({
  mainHome, event, eventId, spaceId, actionId, actionLabel, result,
} = {}) {
  try {
    if (!mainHome || typeof mainHome !== 'string') return null
    if (!plain(result) || result.ok === false) return null
    const now = Date.now()
    const id = typeof eventId === 'string' && eventId ? eventId : typeof event?.id === 'string' ? event.id : ''
    const raw = plain(event) && typeof event.id === 'string'
      ? event
      : { id, category: 'general', spaceId: typeof spaceId === 'string' ? spaceId : null, title: id || '操作' }
    const member = normalizeRaw(raw, now)
    if (!member) return null
    const state = readState(mainHome)
    const key = member.groupId || member.storageKey
    let incident = state.incidents.find(item => item.key === key)
    if (!incident) {
      const snap = snapOfMember(member, now)
      delete snap.firstSeen
      incident = {
        key,
        firstSeen: now,
        pinned: false,
        pinAt: null,
        suppressed: [],
        memberKeys: [],
        snap: cleanSnap(snap),
      }
      state.incidents.push(incident)
    }
    if (!incident.memberKeys.includes(member.storageKey)) incident.memberKeys.push(member.storageKey)
    if (!incident.suppressed.includes(member.storageKey)) incident.suppressed.push(member.storageKey)
    const action = typeof actionId === 'string' ? actionId : ''
    const label = typeof actionLabel === 'string' && actionLabel
      ? actionLabel
      : raw.actions?.find?.(item => item?.id === action)?.label || action
    const outcome = action === 'dismiss' ? 'dismissed' : 'action-success'
    const entry = cleanHistory({
      id: `mh-${now}-${shortHash([key, member.storageKey, action, state.history.length].join('|'), 8)}`,
      key,
      eventId: member.eventId,
      incidentId: incident.snap.incidentId || key,
      outcome,
      at: now,
      actionId: action,
      actionLabel: label,
      message: text(result.message, 600) || (outcome === 'dismissed' ? '已忽略此事项。' : '操作成功，等待后续证据核验。'),
      needsReload: result.needsReload === true,
      verified: false,
      spaceId: member.spaceId,
      spaceName: member.spaceName || incident.snap.targetName,
      domain: incident.snap.domain || member.domain,
      kind: incident.snap.kind || member.kind,
      titleZh: incident.snap.titleZh || member.title,
      titleEn: incident.snap.titleEn || member.titleEn,
    })
    if (entry) {
      state.history.push(entry)
      if (state.history.length > HISTORY_LIMIT) state.history.splice(0, state.history.length - HISTORY_LIMIT)
    }
    writeState(mainHome, state)
    return entry
  } catch { return null }
}
