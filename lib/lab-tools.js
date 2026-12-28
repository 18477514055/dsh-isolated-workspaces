/**
 * 实验室 AI 工具桥接与按需专业组发现（`lib/lab-tools.js`）。
 *
 * 覆盖 Q10–Q15、Q47、Q50、Q75–Q77：
 * - 普通对话默认只注册 1 个极简入口 `workspaces_lab`（含 5 行分类说明，低常驻上下文开销）；
 * - 支持 5 种按需发现：`discover`（中英文搜索/翻页目录）、`scenario`（按场景拿步骤）、`gap_check`（查实验室缺口）、
 *   `load_group`（默认按专业组展开，支持点名批量加载）、`unload_group`（任务切换/主动回收）；
 * - 不依赖 Axis：宿主支持动态工具表时自动注册/卸载具名专业工具 `lab_*`；无 Axis 或不支持动态工具表的模型
 *   直接通过 `workspaces_lab({ action: "invoke", tool, input })` 调用，三条路径共用真实会话与空间权限判断；
 * - 100% 向后兼容 `ws-201` 既有动作（`list`/`create`/`inspect`/`start`/`stop`/`restart`/`verify`/`report`/`compare`/
 *   `snapshot`/`restore`/`archive`/`files`/`read`/`write`/`edit`/`remove`/`session`）。
 */
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { currentExecution, isDelegated } from './access-control.js'
import { canManageLabs, policyOf } from './instance-policy.js'
import { STANDARD_LOCAL_TOOL_OUTPUT } from './local-tools-loader.js'
import { isValidSpaceId } from './paths.js'
import { nativeApproval } from './profile-control.js'
import {
  LAB_GROUPS,
  LAB_TOOLS_CATALOG,
  buildCompactEntryDescription,
  checkLabGaps,
  discoverCatalog,
  getScenarioGuide,
  getToolByName,
  measureToolDefsCost,
  resolveToolsToExpand,
} from './lab-catalog.js'

const name = 'workspaces_lab'

const byAction = new Map(LAB_TOOLS_CATALOG.map(item => [item.action, item]))
const groupIds = new Set(LAB_GROUPS.map(group => group.id))
const discovery = {
  discover: ['query', 'group', 'offset', 'limit', 'tool'], scenario: ['intent'], gap_check: ['id'],
  load_group: ['groups', 'names'], unload_group: ['groups', 'names', 'all'], invoke: ['tool', 'input'],
}
const sessionFields = { create: ['model'], status: ['sessionId'], send: ['sessionId', 'prompt'], abort: ['sessionId'] }
// Retain legacy top-level calls even on strict hosts. Publish each key only once;
// action-specific required lists, enums and documentation are fetched on demand.
const shortcuts = {}
for (const { parameters } of byAction.values()) {
  for (const [key, field] of Object.entries(parameters.properties)) {
    shortcuts[key] = field.type === 'object' ? { type: 'object', additionalProperties: true }
      : field.type === 'array' ? { type: 'array', items: { type: field.items.type } } : { type: field.type }
  }
}
const entryParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: { type: 'string', enum: [...Object.keys(discovery), ...byAction.keys()] },
    query: { type: 'string' }, group: { type: 'string' }, tool: { type: 'string' }, intent: { type: 'string' },
    groups: { type: 'array', items: { type: 'string' } }, names: { type: 'array', items: { type: 'string' } },
    all: { type: 'boolean' }, ...shortcuts,
  },
}

const denied = '需要有管理权限的普通发起对话 / Direct management session required'
const changed = '来源或回执已失效，请核对实验状态，不要自动重试 / Check lab state before retrying'
const failure = error => ({ ok: false, text: error, error })
const invalid = () => failure('LAB_INVALID: 实验参数无效，请核对该动作的字段 / Invalid lab arguments')
function result(value) {
  const data = JSON.stringify(value)
  return { ok: true, text: data, data }
}
const own = (o, k) => Object.hasOwn(o, k)
const object = v => v && typeof v === 'object' && !Array.isArray(v)
const label = (v, max) => typeof v === 'string' && !!v.trim() && v.length <= max && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(v)
const hash = s => createHash('sha256').update(s).digest('hex')
const labId = s => typeof s === 'string' && /^lab-[0-9a-f]{16}$/.test(s)
const labSessionId = s => typeof s === 'string' && /^(?:session-)?[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(s)
const fileHash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)

function relative(p) {
  return label(p, 768) && !/[\\:<>|?*"]/.test(p) && p.split('/').every(part => part && !/[ .]$/.test(part))
}

// The same validation runs for direct, invoke and registered calls. Do not rely
// on provider-side schema checks: some local callers invoke execute() directly.
function jsonValue(value, depth = 0, seen = new Set()) {
  if (depth > 16) return false
  if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return true
  if (typeof value === 'string') return !value.includes('\0')
  if (!value || typeof value !== 'object' || seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) return value.length <= 1024 && Object.keys(value).length === value.length && value.every(v => jsonValue(v, depth + 1, seen))
  return Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length <= 256 &&
    Object.entries(value).every(([key, v]) => label(key, 128) && !['__proto__', 'constructor', 'prototype'].includes(key) && jsonValue(v, depth + 1, seen))
}

function matchesSchema(value, schema) {
  if (schema.enum && !schema.enum.includes(value)) return false
  if (schema.type === 'integer') return Number.isSafeInteger(value)
  if (schema.type === 'array') return Array.isArray(value) && value.every(v => matchesSchema(v, schema.items))
  if (schema.type !== 'object') return typeof value === schema.type
  const fields = schema.properties || {}
  return object(value) && (schema.required || []).every(k => own(value, k)) && Object.keys(value).every(k =>
    own(fields, k) ? matchesSchema(value[k], fields[k]) : schema.additionalProperties === true)
}

function validDiscovery(a) {
  if (!Object.keys(a).every(k => k === 'action' || (discovery[a.action].includes(k) && matchesSchema(a[k], entryParameters.properties[k])))) return false
  if (a.action === 'invoke') return !!getToolByName(a.tool) && (!own(a, 'input') || !own(a.input, 'action'))
  if (a.action === 'gap_check') return labId(a.id)
  if (a.action === 'scenario') return !own(a, 'intent') || label(a.intent, 80)
  if (a.action === 'discover') {
    if (own(a, 'tool')) return !!getToolByName(a.tool) && Object.keys(a).length === 2
    return (!own(a, 'query') || a.query.length <= 256) && (!own(a, 'group') || groupIds.has(a.group)) &&
      (!own(a, 'offset') || a.offset >= 0) && (!own(a, 'limit') || (a.limit > 0 && a.limit <= 50))
  }
  const groups = a.groups || [], names = a.names || []
  if (a.all) return !own(a, 'groups') && !own(a, 'names')
  return groups.length + names.length > 0 && groups.length <= groupIds.size && names.length <= byAction.size &&
    groups.every(g => groupIds.has(g)) && names.every(n => !!getToolByName(n))
}

function validArgs(a) {
  if (!object(a) || !jsonValue(a) || typeof a.action !== 'string') return false
  const { action, ...fields } = a
  if (own(discovery, action)) return validDiscovery(a)
  const item = byAction.get(action)
  if (!item || !matchesSchema(fields, item.parameters) || (own(a, 'id') && !labId(a.id))) return false
  if (own(a, 'name') && !label(a.name, 80)) return false
  if (own(a, 'purpose') && a.purpose.length > 320) return false
  for (const k of ['externalPath', 'destDir', 'srcDir']) {
    if (own(a, k) && (!label(a[k], 4096) || !path.isAbsolute(a[k]) || /^(?:\\\\|\/\/)/.test(a[k]) || a[k].split(/[\\/]/).includes('..'))) return false
  }
  for (const k of ['deliverables', 'keepPaths', 'includePaths', 'profileSettings', 'artifacts']) {
    if (own(a, k) && (a[k].length > 32 || new Set(a[k]).size !== a[k].length || !a[k].every(relative))) return false
  }
  if (action === 'task') {
    const { prompt, taskId } = a.input
    if (!prompt.trim() || prompt.length > 16000 || Buffer.byteLength(JSON.stringify(a.input)) > 65536) return false
    if (taskId != null && (!label(taskId, 128) || !/^[\w-][\w.:-]*$/.test(taskId))) return false
    if (['actor', 'human', 'requestId', 'sourceId', 'approved', 'permissionPreset', 'appIdentity'].some(k => own(a.input, k))) return false
  }
  if (action === 'session') {
    const allowed = ['id', 'sessionAction', ...sessionFields[a.sessionAction]]
    if (Object.keys(fields).some(k => !allowed.includes(k))) return false
    if (a.sessionAction !== 'create' && !labSessionId(a.sessionId)) return false
    if (a.sessionAction === 'send' && (typeof a.prompt !== 'string' || !a.prompt.trim() || a.prompt.length > 16000 || a.prompt.includes('\0'))) return false
    if (own(a, 'model') && (!label(a.model, 256) || !/^[\w.-]+\/[\w.-]+(?:[/:][\w.-]+)*$/.test(a.model))) return false
  }
  if (action === 'create') {
    if (own(a, 'target') && (!isValidSpaceId(a.target) || a.target === 'external')) return false
    const kind = a.kind ?? (['blank', 'kernel'].includes(a.target) ? a.target : 'replica')
    if (kind !== 'replica' && ((a.target && a.target !== kind) || a.includeWorkspace || a.sessionBridge || a.plugins?.length)) return false
    if (kind === 'replica' && ['blank', 'kernel'].includes(a.target)) return false
    if (a.profileSettings?.length && (!a.target || ['clean', 'blank', 'kernel'].includes(a.target))) return false
    if (own(a, 'plugins')) {
      const p = a.plugins
      if (!Array.isArray(p) || p.length > 8 || new Set(p).size !== p.length || ((a.target ?? 'clean') === 'clean' && p.length)) return false
      for (const id of p) if (!label(id, 160) || !/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/.test(id)) return false
    }
  }
  if (action === 'export_to_space' && (!isValidSpaceId(a.targetSpaceId) || a.targetSpaceId === 'main' ||
      (a.apply ? !a.artifacts?.length || a.confirmed !== true : a.confirmed === true))) return false
  if (action === 'set_handoff') {
    if (Object.keys(fields).length === 1 || a.usageNotes?.length > 16000) return false
    if (a.composition && (Buffer.byteLength(JSON.stringify(a.composition)) > 32768 || !Object.keys(a.composition).length ||
        !Object.values(a.composition).every(values => values.every(v => label(v, 320))))) return false
  }
  if (own(a, 'cliName') && (!/^[a-z][a-z0-9_-]{1,47}$/.test(a.cliName) || /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(a.cliName))) return false
  if (action === 'package_cli') {
    if (a.description?.length > 240 || /[\x00-\x1f]/.test(a.description || '') || (own(a, 'entryScript') && (!relative(a.entryScript) || !/\.[cm]?js$/i.test(a.entryScript)))) return false
    if (a.argsSpec && (a.argsSpec.length > 64 || new Set(a.argsSpec.map(s => s.name)).size !== a.argsSpec.length ||
        !a.argsSpec.every(s => /^[a-zA-Z][\w-]{0,63}$/.test(s.name) && !(s.description?.length > 320) && !/[\x00-\x1f]/.test(s.description || '')))) return false
  }
  if (action === 'cleanup') {
    const preservable = ['release_runtime', 'keep_deliverables'].includes(a.cleanupMode)
    if (a.preview && (!preservable || a.confirmed)) return false
    if (!preservable && a.confirmed !== true) return false
    if (own(a, 'keepPaths') && a.cleanupMode !== 'keep_deliverables') return false
    if (a.cleanupMode === 'set_retention' ? !(a.ttlHours >= 1 && a.ttlHours <= 2160) : own(a, 'ttlHours')) return false
  }
  if (own(a, 'tail') && !(a.tail >= 1 && a.tail <= 400)) return false
  if (['restore', 'archive', 'remove', 'retry_build', 'recover_process'].includes(action) && a.confirmed !== true) return false
  if (action === 'restore' && !(typeof a.snapshotId === 'string' && /^snap-[a-f0-9]{16}$/.test(a.snapshotId))) return false
  if (own(a, 'offset') && !(Number.isSafeInteger(a.offset) && a.offset >= 0 && a.offset <= (action === 'read' ? 8388608 : 120000))) return false
  if (own(a, 'limit') && !(Number.isSafeInteger(a.limit) && a.limit >= 1 && a.limit <= 65536)) return false
  if (own(a, 'path') && (!relative(a.path) || !/^(?:desktop\/resources\/app|home\/profiles\/desktop|project)(?:\/|$)/.test(a.path))) return false
  if (action === 'edit' && (typeof a.find !== 'string' || !a.find)) return false
  if (['write', 'edit'].includes(action) && (typeof a.text !== 'string' || Buffer.byteLength(a.text) + Buffer.byteLength(a.find || '') > 1048576)) return false
  return !['write', 'edit', 'remove'].includes(action) || fileHash(a.expectedHash) || (action === 'write' && a.expectedHash === 'missing')
}

function spaceAccess(policy, sourceId, target) {
  if (!policy) return sourceId === 'main'
  if (!isValidSpaceId(sourceId) || sourceId === 'main' || policy.spaceId !== sourceId || policy.safeMode ||
      (policy.controlPlaneScope ?? 'full') !== 'full' || (process.env.DSH_WORKSPACES_CONTROL_SCOPE ?? 'full') !== 'full') return false
  const record = policy.getSpaceRecord()
  if (record?.id !== sourceId || record.archived || (record.isolationOptions?.controlPlaneScope ?? 'full') !== 'full') return false
  if (!canManageLabs(record)) return false
  const permit = policyOf(record).outboundActions
  return !target || ['clean', 'blank', 'kernel', 'external'].includes(target) || (target === 'main' ? permit.main : target === sourceId)
}

function active(ctx, exec, caller) {
  const { agent, session, sessionId, callId, signal } = caller
  const header = session?.header
  if (!label(sessionId, 160) || !/^[A-Za-z0-9._:-]+$/.test(sessionId) || own(Object.prototype, sessionId) ||
      !label(callId, 512) || exec.agent !== agent || agent.session !== session || exec.callId !== callId || exec.signal !== signal ||
      signal?.aborted || !header || (header.id != null && header.id !== sessionId) || (session.id != null && session.id !== sessionId) ||
      (exec.sessionId != null && exec.sessionId !== sessionId) || header.parentSessionId || currentExecution()) return false
  if ([header.origin, exec.origin, exec.source?.kind].some(origin => origin != null &&
      (typeof origin !== 'string' || /subagent|schedul|automat|delegat/i.test(origin)))) return false
  const agents = ctx.get?.('agents') || ctx.agents
  return typeof agents?.get === 'function' ? agents.get(sessionId) === agent : agents?.list?.()?.includes(agent) === true
}

// Only registered direct DSH callers reach this path. External applications
// use lab-auth.js, not the tool registry. Keep host confirmation for operations
// that publish outside the lab or permanently discard its managed data.
function requiresHostReview(args) {
  return args.action==='export_cli' || (args.action==='export_to_space' && args.apply===true) ||
    (['package_cli','import_cli'].includes(args.action) && args.registerShort===true) ||
    (args.action==='cleanup' && !args.preview && ['delete','keep_deliverables'].includes(args.cleanupMode))
}
function review(args, actor) {
  const { text, prompt, find, input, ...meta } = args
  if (find) meta.findSHA256 = hash(find)
  for (const key of ['usageNotes', 'composition', 'argsSpec']) {
    if (!own(meta, key)) continue
    const json = JSON.stringify(meta[key])
    meta[key] = { utf8Bytes: Buffer.byteLength(json), sha256: hash(json) }
  }
  const body = text ?? prompt ?? (input && JSON.stringify(input))
  if (body != null) Object.assign(meta, { utf8Bytes: Buffer.byteLength(body), contentSHA256: hash(body) })
  return [
    `${actor.sourceId} · ${name}`,
    '仅作用于该实验室，不是虚拟机，默认禁止改造主界面自身。启动可执行副本内代码，发送模型请求可能产生费用。',
    'Lab scope only, not a VM. Main app modification is denied by default.',
    JSON.stringify(meta), `SHA-256: ${labRequestDigest(args, actor)}`,
  ].join('\n')
}

const pending = new Map()
export function labRequestDigest(args, { sourceId, sessionId, requestId }) {
  return hash(JSON.stringify([sourceId, sessionId, requestId, args]))
}
export function consumeLabRequest(payload) {
  const row = pending.get(payload?.requestId)
  if (!row || row.sourceId !== payload.sourceId || row.sessionId !== payload.sessionId || row.digest !== payload.digest) return false
  pending.delete(payload.requestId)
  try {
    row.consumed = Date.now() <= row.expires && row.can() === true
    return row.consumed
  } catch { return false }
}

function pick(row, keys) {
  const out = {}
  for (const k of keys.split(' ')) if (own(row, k) && (row[k] === null || ['string', 'number', 'boolean'].includes(typeof row[k]))) out[k] = row[k]
  return out
}
const strings = list => (Array.isArray(list) ? list.filter(s => typeof s === 'string') : [])
const errorCode = code => typeof code === 'string' && /^LAB_[A-Z0-9_]{1,48}$/.test(code)

function describeLab(row) {
  if (!labId(row.id)) throw Error('lab')
  const lab = pick(row, 'id name kind ownership externalPath projectDir buildState runtimeReleasedAt deliverablesOnly accessMode purpose target includeWorkspace sessionBridge lifecycle state pid humanOpen hasInteractiveUi createdAt archived version bytes edits origin')
  if (errorCode(row.lastError)) lab.lastError = row.lastError
  lab.plugins = strings(row.plugins)
  if (row.profileSettings) lab.profileSettings = strings(row.profileSettings)
  if (row.retention) lab.retention = pick(row.retention, 'ttlHours expiresAt protectRunningAndUncommitted')
  lab.snapshots = (row.snapshots ?? []).map(s => pick(s, 'id createdAt files bytes skipped'))
  if (row.handoff) lab.handoff = row.handoff
  if (row.composition) lab.composition = row.composition
  if (row.writeLock) lab.writeLock = row.writeLock
  if (row.cliEntries) lab.cliEntries = row.cliEntries
  if (row.lastRun) lab.lastRun = projectRun(row.lastRun)
  return lab
}

function projectComparison(c) {
  if (!object(c)) return null
  const probes = {}
  for (const [k, pair] of Object.entries(c.probes || {}).slice(0, 96)) {
    if (!/^(?:workspace\/|lib\/|dsh\/|plugins\/|package\.json)[\w@./-]*$/.test(k) && !/^settings\/(?:locale|ui-theme|ui-conversation)$/.test(k)) continue
    const project = v => {
      if (k.startsWith('settings/')) return typeof v === 'string' ? hash(v) : null
      if (k.startsWith('plugins/') && k.endsWith('/version')) return label(v, 128) && /^[\w.+-]+$/.test(v) ? v : null
      return fileHash(v) ? v : null
    }
    probes[k] = { reference: project(pair?.reference), copy: project(pair?.copy) }
  }
  const compared = c.compared !== false && typeof c.matches === 'boolean' && (c.compared === true || Object.keys(probes).length > 0)
  const scope = c.scope && { ...pick(c.scope, 'source'), profileSettings: strings(c.scope.profileSettings), plugins: strings(c.scope.plugins), excluded: strings(c.scope.excluded) }
  return { ...pick(c, 'version at'), scope, compared, matches: compared ? c.matches : null, differences: strings(c.differences), limitations: strings(c.limitations), probes }
}

function projectRun(row) {
  if (!object(row)) return null
  const out = { ...pick(row, 'passed at scope version edits instanceId modelSource'), checks: Array.isArray(row.checks) ? row.checks.map(c => pick(c, 'name ok')) : [] }
  if (row.manifest) out.manifest = row.manifest
  if (row.comparison) out.comparison = projectComparison(row.comparison)
  return out
}

function projectResult(args, value) {
  if (value?.ok !== true) {
    const code = errorCode(value?.code) ? value.code : 'LAB_FAILED'
    return failure(`${code}: 实验操作未完成，请核对状态 / Check lab state`)
  }
  const out = { ok: true }
  if (args.action === 'list') out.labs = value.labs.map(describeLab)
  else if (args.action === 'kernel_info') Object.assign(out, pick(value, 'runtimeVersion officialDesktopPresent'), {
    startingPoints: strings(value.startingPoints), replaceableServices: strings(value.replaceableServices),
  })
  else if (args.action === 'cleanup' && value.deleted) Object.assign(out, pick(value, 'deleted cleanupMode id externalPreserved'))
  else {
    if (!value.lab || (args.id && value.lab.id !== args.id)) return failure(changed)
    out.lab = describeLab(value.lab)
    if (['verify', 'report'].includes(args.action)) out.run = value.run ? projectRun(value.run) : null
    if (['inspect', 'compare', 'report'].includes(args.action) && value.comparison) out.comparison = projectComparison(value.comparison)
    if (args.action === 'archive' || args.action === 'unarchive') out.archived = value.archived === true
    if (args.action === 'session') {
      if (!labSessionId(value.session?.sessionId) || (args.sessionId && args.sessionId !== value.session.sessionId)) return failure(changed)
      out.session = pick(value.session, 'sessionId status seq lastEvent')
    }
    if (args.action === 'files') out.entries = (value.entries || []).map(entry => pick(entry, 'path type bytes'))
    if (args.action === 'logs') out.logs = strings(value.logs)
    const fields = {
      files: 'path offset nextOffset', read: 'path bytes hash text nextOffset', edit: 'path bytes hash',
      write: 'path bytes hash', remove: 'path bytes hash', snapshot: 'snapshotId createdAt files bytes skipped',
      restore: 'snapshotId backupId restored removed skipped', lock: 'released takenOver',
      recover_process: 'recovered killedPid', cleanup: 'cleanupMode archived released deliverablesOnly preview bytes entries compressedBytes pendingCleanup keptDir',
      export_to_space: 'packagePath sha256 applied',
    }[args.action]
    if (fields) Object.assign(out, pick(value, fields))
    const extra = {
      task: ['task'], queue: ['queue'], package_cli: ['cli'], import_cli: ['cli'], export_cli: ['portable'],
      export_to_space: ['preflight'], lock: ['writeLock'], cleanup: ['retention', 'keepPaths', 'removePaths', 'cliNames', 'deliverables'],
    }[args.action] || []
    for (const k of ['manifest', ...extra]) {
      if (own(value, k) && value[k] !== undefined) out[k] = value[k]
    }
  }
  return result(out)
}

export function installLabTools({ ctx, policy, mainHome = policy?.mainHome, dispatch, getRoles, onEntry }) {
  const sourceId = policy ? policy.spaceId : 'main'
  const tools = ctx.get?.('tools') || ctx.tools
  let closed = false
  const owned = new Set()
  // Session ids can be reused by a resumed Agent. Keep registration identity and
  // disposers on the exact Agent; never use the host registry for an expansion.
  const scopes = new Map()
  const retired = new WeakSet()

  function unloadDynamic(agent, { groups = [], names = [], all = false } = { all: true }) {
    const records = scopes.get(agent)
    const removed = []
    if (!records) return removed
    for (const [tName, rec] of [...records.entries()]) {
      const hit = all || names.includes(tName) || (rec.group && groups.includes(rec.group))
      if (!hit) continue
      records.delete(tName) // invalidate captured execute() before touching the registry
      try { rec.dispose() } catch { rec.failed = true; records.set(tName, rec); continue }
      removed.push(tName)
    }
    if (!records.size) scopes.delete(agent)
    return removed
  }

  function changeTools(agent, args, can) {
    const response = fields => {
      const active = [...(scopes.get(agent)?.values() || [])]
      if (active.some(r => r.failed)) return failure('LAB_UNREGISTER: 回收未完成，请核对工具表')
      const contextCost = measureToolDefsCost([entrySpec, ...active.map(v => v.spec)])
      return result({ ok: true, ...fields, activeDynamicCount: active.length, contextCost, costBasis: 'local-schema-json', modelTokens: null })
    }
    if (args.action === 'unload_group') return response({ unloaded: unloadDynamic(agent, args) })
    // Cordis child fibers may have no direct `tools` injection. Context.get
    // still resolves the service bound to this exact scoped receiver.
    let scoped
    try { scoped = agent.ctx?.get?.('tools') ?? agent.ctx?.tools } catch { scoped = null }
    const supported = scoped && agent.ctx !== ctx && scoped !== tools && typeof scoped.register === 'function'
    const items = resolveToolsToExpand(args)
    if (!supported) return response({ loaded: [], fallback: 'invoke', tools: items.map(({ name, parameters }) => ({ name, parameters })) })
    const records = scopes.get(agent) || new Map(), added = []
    scopes.set(agent, records)
    try {
      for (const item of items) {
        if (records.has(item.name)) continue
        const bound = (exec) => exec?.agent === agent && scopes.get(agent)?.get(item.name)?.spec === spec && !records.get(item.name)?.failed
        const spec = {
          name: item.name, description: `[Lab/${item.group}] ${item.summaryZh} / ${item.summaryEn}`,
          parameters: structuredClone(item.parameters), output: STANDARD_LOCAL_TOOL_OUTPUT,
          execute: (raw, exec) => bound(exec) ? executeMapped(raw, exec, item, bound) : Promise.resolve(failure(denied)),
        }
        const dispose = scoped.register(spec)
        if (typeof dispose !== 'function') throw Error('LAB_REGISTER')
        records.set(item.name, { group: item.group, spec, dispose })
        added.push(item.name)
        if (scopes.get(agent) !== records || !can()) {
          if (records.delete(item.name)) dispose()
          throw Error('LAB_REGISTER')
        }
      }
    } catch {
      unloadDynamic(agent, { names: added })
      return failure('LAB_REGISTER: 本组未能展开，请用 discover 指定 tool 查参数后 invoke')
    }
    return response({ loaded: items.map(item => item.name) })
  }

  async function executeMapped(raw, exec, dynamic, bound) {
    let args, gap = false
    try {
      args = structuredClone(raw)
      if (dynamic) {
        if (!object(args) || own(args, 'action')) return invalid()
        args = { action: dynamic.action, ...args }
      }
      if (!validArgs(args)) return invalid()
      if (args.action === 'invoke') {
        args = { action: getToolByName(args.tool).action, ...args.input }
        if (!validArgs(args)) return invalid()
      } else if (args.action === 'gap_check') {
        gap = true
        args = { action: 'inspect', id: args.id }
      }
    } catch { return invalid() }
    let ticket
    try {
      const session = exec?.agent?.session
      const sessionId = session?.id || session?.header?.id
      const caller = { sessionId, session, agent: exec?.agent, callId: exec?.callId, signal: exec?.signal }
      const agent = caller.agent
      const item = byAction.get(args.action)
      const can = () => {
        if (!agent || closed || retired.has(agent) || !mainHome || (policy?.mainHome && mainHome !== policy.mainHome) ||
            !active(ctx, exec, caller) || (bound && !bound(exec))) return false
        try {
          const roles = getRoles?.()
          if (!spaceAccess(policy, sourceId) || isDelegated(mainHome, sourceId, sessionId) ||
              ((policy || getRoles) && (typeof roles?.getRolePolicy !== 'function' || roles.getRolePolicy(sessionId))) ||
              (tools.registered && tools.registered(name, agent) !== entrySpec)) {
            unloadDynamic(agent)
            return false
          }
          if (!spaceAccess(policy, sourceId, args.target) || (policy && args.targetSpaceId && args.targetSpaceId !== sourceId)) return false
          if (tools.checkGuards) {
            if (tools.checkGuards({ ...exec, name, arguments: structuredClone(args) })) { unloadDynamic(agent); return false }
            const { action, ...params } = args
            if (item && tools.checkGuards({ ...exec, name: item.name, arguments: structuredClone(params) })) return false
          }
          return true
        } catch { unloadDynamic(agent); return false }
      }
      if (!can()) return failure(denied)
      if (args.action === 'discover') return result(discoverCatalog(args))
      if (args.action === 'scenario') return result(getScenarioGuide(args.intent))
      if (args.action === 'load_group' || args.action === 'unload_group') return changeTools(agent, args, can)

      const actor = { sourceId, sessionId, human: false, ...(policy ? { requestId: randomUUID() } : {}) }
      if (requiresHostReview(args)) {
        if (!await nativeApproval(ctx, exec, review(args, actor), name)) return failure('未获本次批准，未执行 / Not approved')
        if (!can()) return failure(denied)
      }
      if (policy) {
        ticket = { ...actor, digest: labRequestDigest(args, actor), can, consumed: false, expires: Date.now() + 120000 }
        pending.set(actor.requestId, ticket)
        owned.add(actor.requestId)
      }
      const value = await dispatch(structuredClone(args), actor)
      if (!can() || (ticket && !ticket.consumed && value?.ok === true)) return failure(changed)
      if (policy && value?.ok === true && (args.action === 'list' || value.lab)) {
        const rows = args.action === 'list' ? value.labs : [value.lab]
        for (const row of rows) if (row?.target && !spaceAccess(policy, sourceId, row.target)) return failure(changed)
      }
      if (value?.ok === false && ['create', 'retry_build'].includes(args.action) && value.lab?.buildState === 'failed' &&
          (!ticket || ticket.consumed) && labId(value.lab.id) && (!args.id || value.lab.id === args.id) && spaceAccess(policy, sourceId, value.lab.target)) {
        const code = errorCode(value.code) ? value.code : 'LAB_BUILD'
        return failure(`${code}: ${value.lab.id} 构建失败，登记已保留；用 inspect、logs 核对后再 retry_build`)
      }
      if (gap && value?.ok === true) {
        if (value.lab?.id !== args.id) return failure(changed)
        return result(checkLabGaps(value.lab, value.comparison))
      }
      return projectResult(args, value)
    } catch { return failure(changed) }
    finally { if (ticket) { pending.delete(ticket.requestId); owned.delete(ticket.requestId) } }
  }

  const entrySpec = {
    name,
    description: buildCompactEntryDescription(),
    parameters: structuredClone(entryParameters),
    output: STANDARD_LOCAL_TOOL_OUTPUT,
    execute: (raw, exec) => executeMapped(raw, exec),
  }
  const off = tools.register(entrySpec)
  try { onEntry?.(entrySpec) } catch (error) {
    closed = true
    if (typeof off === 'function') off()
    throw error
  }
  const listeners = []
  if (typeof ctx.on === 'function') {
    listeners.push(ctx.on('agent/disposed', e => {
      const agent = e?.agent || e
      if (agent && typeof agent === 'object') { retired.add(agent); unloadDynamic(agent) }
    }))
    listeners.push(ctx.on('agent/status', (e, status) => {
      if ((e?.status ?? status) === 'idle') unloadDynamic(e?.agent || e)
    }))
  }

  return () => {
    if (closed) return
    closed = true
    for (const undo of listeners) if (typeof undo === 'function') undo()
    for (const agent of [...scopes.keys()]) unloadDynamic(agent)
    scopes.clear()
    for (const id of owned) pending.delete(id)
    owned.clear()
    if (typeof off === 'function') off()
  }
}
