import { createHash, randomUUID } from 'node:crypto'
import { isSensitiveText, resourceId, scanInventory } from './resource-inventory.js'
import { mcpSourceIdentity } from './mcp-rename-identity.js'
import { getSecretSummary } from './pool-secrets.js'
import { assertOAuthUrl, getOAuthStatus } from './pool-oauth.js'
import { lineageForCommand, lineageForHttp } from './pool-lineage.js'

class RenameError extends Error {
  constructor(code, message) { super(message); this.code = code }
}
const fail = (code, message) => { throw new RenameError(code, message) }
const invalid = () => fail('invalid-argument', '请选择有效的名称、候选或无凭据配置 / Select a valid name, candidate or credential-free configuration')
const stale = () => fail('state-changed', '配置或接入已变化，请重新预览 / Configuration or attachments changed; preview again')
const conflict = () => fail('conflict', '名称、来源或接入冲突，未合并 / Conflicting name, source or attachment; nothing merged')
const independent = () => fail('independent', '独立副本仍沿用原名，请保留池名仅更新来源，或先解除该独立副本 / Keep the pool name and update the source only, or detach the independent copy first')
const protectedEndpoint = () => fail('protected-endpoint', '不同端点不能沿用凭据或作用域。请先清除凭据、撤销授权并检查接入 / Credentials or scope cannot follow a different endpoint. Clear secrets, revoke OAuth and review attachments first')
const valid = name => typeof name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(name) &&
  !name.includes('__') && !name.endsWith('_') && !Object.hasOwn(Object.prototype, name) && !isSensitiveText(name)
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const configOf = p => p?.mcpConfig ?? p?.serverConfig ?? p?.config ?? p?.raw
const identity = config => mcpSourceIdentity(config).mcpIdentity
const compare = (a, b) => !a?.endpoint ? 'unknown' : a.endpoint === b?.endpoint ? 'exact' :
  a.similar && a.similar === b?.similar ? 'similar' : 'different'
const active = binding => binding && !binding.removed
const sortMatches = list => list.sort((a, b) => a.match.localeCompare(b.match) || a.name.localeCompare(b.name))

function sourceAvailable(state, scan, row) {
  const space = scan.spaces.find(s => s.id === row.sourceId)
  if (row.sourceId !== 'main' && (!space || space.instancePolicy?.inbound === 'hidden')) return false
  const override = state.overrides[row.id]
  const config = scan.rawById[row.id]?.config
  return row.enabled && !override?.sourceOff && state.sourceState[row.sourceId]?.enabled !== false &&
    (override?.visibility || row.defaultVisibility) === 'public' && !!identity(config) &&
    (config.serverName === undefined || config.serverName === row.name)
}

function describe(state, scan, id) {
  const pool = Object.values(state.entries).filter(e => e.kind === 'mcp')
  const sources = scan.rows.filter(r => r.kind === 'mcp')
  const entry = pool.find(e => e.id === id)
  const row = entry || sources.find(r => r.id === id)
  if (!row || !valid(row.name)) fail('not-found', '未找到可更新的 MCP / No updatable MCP found')
  const p = entry?.payload, ref = p?.configRef
  const result = { id, name: row.name, type: entry ? 'pool' : 'source', candidates: [], edit: '' }
  if (entry && !ref) {
    const cfg = configOf(p)
    if (!p?.devLink && !entry.devLink && !entry.originSourceId) {
      if (p?.poolPackage || cfg?.command) result.edit = 'args'
      else if (cfg?.url) result.edit = 'url'
    }
    return result
  }
  if (entry) {
    result.type = 'reference'
    result.source = entry.originSourceId
    result.previous = valid(ref.name) ? ref.name : row.name
    const live = sources.some(r => r.id === ref.rowId)
    for (const source of sources) {
      if (source.sourceId !== ref.sourceId || (live && source.id !== ref.rowId) || !valid(source.name) || !sourceAvailable(state, scan, source)) continue
      const match = compare(ref.mcpIdentity, identity(scan.rawById[source.id].config))
      if (match !== 'different') result.candidates.push({ id: source.id, name: source.name, match })
    }
  } else {
    // The old official row has disappeared. Offer only orphaned records owned
    // by this source. An allowlist with no owner is a manual hint, not a match.
    if (!sourceAvailable(state, scan, row)) fail('unavailable', '来源不可用、未公开或已停用 / Source unavailable, private or disabled')
    const prefix = `${row.sourceId}:mcp:`
    const oldIds = new Set([...Object.keys(state.bindings), ...Object.keys(state.overrides)])
    if (row.sourceId === 'main') for (const space of scan.spaces) {
      if (space.isolationMode === 'isolated') continue
      for (const g of space.allowedGroups || []) if (g.startsWith('mcp:') && valid(g.slice(4))) {
        const name = g.slice(4)
        if (![...pool, ...sources].some(other => other.name.toLowerCase() === name.toLowerCase())) oldIds.add(prefix + name)
      }
    }
    const current = identity(scan.rawById[id].config)
    for (const oldId of oldIds) {
      if (!oldId.startsWith(prefix) || !valid(oldId.slice(prefix.length))) continue
      if (oldId !== id && sources.some(r => r.id === oldId)) continue
      const bindings = Object.values(state.bindings[oldId] || {}).filter(active)
      const hints = bindings.map(b => b.mcpIdentity).filter(Boolean)
      if (oldId === id && (!hints.length || hints.every(h => compare(h, current) === 'exact'))) continue
      if (new Set(hints.map(h => h.endpoint)).size > 1) continue
      const match = compare(hints[0], current)
      if (match !== 'different') result.candidates.push({ id: oldId, name: oldId.slice(prefix.length), match })
    }
  }
  sortMatches(result.candidates)
  return result
}

function checkChange(env, entry, bindings) {
  const secrets = getSecretSummary(env.mainHome, entry.id)
  const grant = getOAuthStatus(env.mainHome, entry.id)
  const p = entry.payload, cfg = configOf(p)
  if (secrets.error || secrets.count || !['missing', 'disabled'].includes(grant.status) ||
      p?.oauth || cfg?.oauth || cfg?.env || cfg?.headers || entry.scopedProtocol ||
      Object.values(bindings).some(b => active(b) && b.mode === 'scoped')) protectedEndpoint()
}

function updateDefinition(env, entry, bindings, input, edit) {
  const p = entry.payload, cfg = configOf(p)
  const current = p.poolPackage || cfg
  const next = { ...current }
  if (edit === 'url' && typeof input.url === 'string' && !Object.hasOwn(input, 'args')) {
    let url
    try { url = assertOAuthUrl(input.url) } catch { invalid() }
    if (url.search || url.hash || input.url.length > 2048 || isSensitiveText(input.url)) invalid()
    next.url = url.href
  } else if (edit === 'args' && Array.isArray(input.args) && !Object.hasOwn(input, 'url')) {
    if (input.args.length > 64 || input.args.some(a => typeof a !== 'string' || a.length > 2048 || /[\x00-\x1f]|token|password|secret|api[-_]?key|authorization|cookie|bearer/i.test(a) || isSensitiveText(a))) invalid()
    next.args = input.args
  } else invalid()
  if (hash(next) === hash(current)) return false
  checkChange(env, entry, bindings)
  if (p.poolPackage) p.poolPackage = next
  else {
    if (!identity(current) || compare(identity(current), identity(next)) === 'different') conflict()
    entry.lineage = next.url ? lineageForHttp(next) : lineageForCommand(next)
    Object.assign(current, next)
  }
  return true
}

// Work on snapshots only. The exact same plan is reconstructed under the
// center lock, including source/config and registry drift, before saving.
function plan(env, state, input) {
  const scan = scanInventory(env)
  const info = describe(state, scan, input.id)
  const entry = state.entries[info.id]
  const candidate = info.candidates.find(c => c.id === input.candidateId)
  if ((input.candidateId && !candidate) || (!entry && !candidate)) invalid()
  const oldId = entry ? entry.id : candidate.id
  const oldName = entry ? info.name : candidate.name
  const newName = entry ? input.newName ?? oldName : info.name
  if (!valid(newName) || (entry?.managedBy === 'pool-install' && newName.length > 32)) invalid()
  const rename = oldName !== newName
  const bindings = state.bindings[oldId] || {}
  const touched = Object.keys(bindings).filter(k => active(bindings[k]))
  const targets = new Set(touched)
  const source = scan.rows.find(r => r.id === (entry ? candidate?.id : input.id))
  const sourceConfig = source && scan.rawById[source.id]?.config
  const stamp = new Date().toISOString()
  let update = false
  if (entry?.pendingUpdate) fail('pending', '请先处理排队中的版本 / Resolve the queued version first')
  if (rename && touched.some(k => bindings[k].mode === 'independent')) independent()
  if (rename && entry && Object.values(state.entries).some(e => e.id !== oldId && e.kind === 'mcp' &&
      (e.name.toLowerCase() === newName.toLowerCase() || e.id.toLowerCase() === resourceId('pool', 'mcp', newName).toLowerCase()))) conflict()
  if (entry) {
    if (candidate) {
      const p = entry.payload, ref = p.configRef
      if (configOf(p) || p.explicitConfig || p.poolPackage || p.devLink || entry.originSourceId !== ref.sourceId || entry.originRowId !== ref.rowId ||
          ref.kind !== 'mcp-config' || p.origin?.id !== ref.rowId || p.origin?.sourceId !== ref.sourceId) conflict()
      if (candidate.match !== 'exact') checkChange(env, entry, bindings)
      if (Object.values(state.entries).some(e => e.id !== entry.id && e.payload?.configRef?.rowId === source.id)) conflict()
      entry.originRowId = source.id
      entry.originSourceId = source.sourceId
      p.origin = { id: source.id, sourceId: source.sourceId }
      p.configRef = { kind: 'mcp-config', sourceId: source.sourceId, rowId: source.id, name: source.name, ...mcpSourceIdentity(sourceConfig) }
      update = true
    }
    if (input.args !== undefined || input.url !== undefined) update = updateDefinition(env, entry, bindings, input, info.edit)
    if (!rename && !update) invalid()
    entry.name = newName
    entry.updatedAt = stamp
    // Rename active and historical definitions, never the reference to the
    // official server. Rollback should not reintroduce an old tool namespace.
    if (rename) for (const release of [entry, ...(entry.versions || [])]) {
      const cfg = configOf(release.payload)
      if (cfg && typeof cfg === 'object') cfg.serverName = newName
    }
  } else {
    if (input.newName || input.args !== undefined || input.url !== undefined) invalid()
    if (rename) {
      if (state.bindings[input.id] || state.overrides[input.id]) conflict()
      if (state.bindings[oldId]) { state.bindings[input.id] = bindings; delete state.bindings[oldId] }
      if (state.overrides[oldId]) { state.overrides[input.id] = state.overrides[oldId]; delete state.overrides[oldId] }
    }
    for (const target of touched) Object.assign(bindings[target], mcpSourceIdentity(sourceConfig), { updatedAt: stamp })
    update = true
  }

  // Only replace exact group tokens. A wildcard must never expand to a new
  // explicit permission, nor may a local/direct server be silently displaced.
  const doc = env.registry.load()
  const changes = []
  const oldGroup = `mcp:${oldName}`, newGroup = `mcp:${newName}`
  const others = [...scan.rows, ...Object.values(state.entries)].filter(r => r.kind === 'mcp' && r.id !== oldId && r.id !== input.id)
  if (rename && source?.sourceId === 'main' && !entry && !others.some(o => o.name === oldName)) {
    for (const rec of Object.values(doc.spaces)) if (!rec.archived && rec.isolationMode !== 'isolated' && !bindings[rec.id] && rec.allowedGroups.includes(oldGroup)) targets.add(rec.id)
  }
  if (rename) for (const target of targets) {
    if (bindings[target]?.enabled === false) continue
    const rec = target === 'main' ? null : doc.spaces[target]
    if (target !== 'main' && (!rec || rec.archived)) conflict()
    const used = (o, name) => o.name.toLowerCase() === name.toLowerCase() &&
      (o.sourceId === target || active(state.bindings[o.id]?.[target]))
    if (others.some(o => used(o, newName))) conflict()
    if (!rec || !rec.allowedGroups.includes(oldGroup)) continue
    if (rec.allowedGroups.includes(`deny:${newGroup}`) || others.some(o => used(o, oldName))) conflict()
    const before = rec.allowedGroups
    const after = [...new Set(before.map(g => g === oldGroup ? newGroup : g))]
    changes.push({ target, before, after })
  }
  const summary = { id: input.id, oldName, newName, updated: update, targets: [...targets].sort(), groups: changes.length,
    ...(candidate ? { candidate: candidate.name, match: candidate.match } : {}) }
  const policies = Object.values(doc.spaces).map(r => [r.id, r.archived, r.isolationMode, r.allowedGroups])
  return { summary, doc, changes, fingerprint: hash([summary, sourceConfig, policies, changes]) }
}

export function createMcpRename(env) {
  const tickets = new Map()
  const center = env.center.internal
  function run(body, actor) {
    try {
      if (actor?.id !== 'main' || actor.hall !== true || actor.human !== true || actor.delegated !== false) {
        fail('forbidden', '仅限大厅人工操作 / Human hall access required')
      }
      if (!body || typeof body.id !== 'string') invalid()
      for (const [key, t] of tickets) if (t.expires <= Date.now()) tickets.delete(key)
      if (body.action === 'inspect') return { ok: true, ...describe(center.snapshot(), scanInventory(env), body.id) }
      if (body.action === 'preview') {
        if (Object.keys(body).some(k => !['action', 'id', 'newName', 'candidateId', 'url', 'args'].includes(k))) invalid()
        const input = structuredClone(body), state = center.snapshot()
        const p = plan(env, state, input)
        const token = randomUUID()
        if (tickets.size >= 64) tickets.delete(tickets.keys().next().value)
        tickets.set(token, { input, revision: state.revision, fingerprint: p.fingerprint, expires: Date.now() + 120000 })
        return { ok: true, ...p.summary, token }
      }
      if (body.action !== 'apply' || body.confirmed !== true || Object.keys(body).some(k => !['action', 'id', 'confirmed', 'token'].includes(k))) invalid()
      const ticket = tickets.get(body.token)
      tickets.delete(body.token)
      if (!ticket || body.id !== ticket.input.id) stale()
      let undo
      try {
        const result = center.transaction({ expectedRevision: ticket.revision, mutate(state) {
          const p = plan(env, state, ticket.input)
          if (p.fingerprint !== ticket.fingerprint) stale()
          if (p.changes.length) {
            const saveGroups = field => {
              for (const change of p.changes) p.doc.spaces[change.target].allowedGroups = change[field]
              env.registry.save(p.doc) // same revision-tracked document for rollback
            }
            const mirrors = []
            saveGroups('after')
            undo = () => {
              saveGroups('before')
              for (const id of mirrors) env.registry.writeSpaceMirror(p.doc.spaces[id])
            }
            for (const { target } of p.changes) {
              env.registry.writeSpaceMirror(p.doc.spaces[target])
              mirrors.push(target)
            }
          }
          return p.summary
        } })
        if (!result.ok) stale()
        return { ok: true, ...result.result, revision: result.revision, needsReload: true }
      } catch (error) {
        try { undo?.() } catch { fail('rollback-failed', '恢复工作空间白名单失败，请检查接入 / Could not restore workspace allowlists; inspect attachments') }
        throw error
      }
    } catch (e) {
      return e instanceof RenameError ? { ok: false, code: e.code, error: e.message }
        : { ok: false, code: 'unavailable', error: '读取或保存失败，请刷新后重试 / Read or save failed; refresh and try again' }
    }
  }
  return { run }
}
