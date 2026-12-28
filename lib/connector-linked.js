// Resolve a live publication by its persisted reference. The pool entry ID is
// stable across renames; neither that ID nor the display name proves origin.
import { mcpSourceIdentity } from './mcp-rename-identity.js'

function origin(entry, scan) {
  const p = entry.payload || {}
  if (entry.managedBy === 'pool-install' || p.explicitConfig || p.poolPackage || p.devLink ||
      [p.config, p.mcpConfig, p.serverConfig, p.raw].some(v => v !== undefined)) return null
  const ref = p.configRef
  if (!ref) return null
  if (ref.kind !== 'mcp-config' || !ref.sourceId || ref.sourceId === 'pool' || !ref.name ||
      entry.originSourceId !== ref.sourceId || entry.originRowId !== ref.rowId ||
      p.origin?.id !== ref.rowId || p.origin?.sourceId !== ref.sourceId) return false
  const row = scan.rows.find(r => r.id === ref.rowId && r.kind === 'mcp' && r.sourceId === ref.sourceId && r.name === ref.name)
  const cfg = scan.rawById?.[ref.rowId]?.config
  if (!row || !cfg || (cfg.serverName !== undefined && cfg.serverName !== row.name)) return false
  if (ref.mcpIdentity?.endpoint && ref.mcpIdentity.endpoint !== mcpSourceIdentity(cfg)?.mcpIdentity?.endpoint) return false
  return row
}

export function linkedEnabled(state, scan, id) {
  const entry = state.entries[id]
  if (entry?.kind !== 'mcp') return true
  const row = origin(entry, scan)
  return row === null || (!!row && row.enabled === true && state.sourceState[row.sourceId]?.enabled !== false && state.overrides[row.id]?.sourceOff !== true)
}

export function linkedMcp(state, scan, id) {
  const entry = state.entries[id]
  const row = entry?.kind === 'mcp' ? origin(entry, scan) : scan.rows.find(r => r.id === id && r.kind === 'mcp')
  if (row === null) return { ok: true, ids: [id], sourceId: 'pool', originRowId: null, revision: state.revision }
  if (!row) return { ok: false, code: 'source-changed', error: '官方来源已变化或失效，请重新核对引用 / Official source changed or unavailable; review the reference' }
  const ids = [row.id]
  for (const e of Object.values(state.entries)) {
    if (e.kind === 'mcp' && e.payload?.configRef?.rowId === row.id && origin(e, scan)?.id === row.id) ids.push(e.id)
  }
  return { ok: true, ids: ids.sort(), sourceId: row.sourceId, originRowId: row.id, revision: state.revision }
}

export function applyLinkedEnable(input, ctx) {
  const { id, enabled } = input
  const link = linkedMcp(ctx.state, ctx.scan, id)
  if (!link.ok) throw new ctx.Problem(link.code, link.error)
  if (input.linkedRevision !== undefined && (input.linkedRevision !== ctx.state.revision ||
      JSON.stringify(input.linkedIds) !== JSON.stringify(link.ids))) {
    throw new ctx.Problem('state-changed', '关联资源已变化，请刷新重试 / Linked resources changed; refresh before retrying')
  }
  if (enabled && link.originRowId && ctx.state.sourceState[link.sourceId]?.enabled === false) {
    throw new ctx.Problem('source-disabled', '请先启用来源总开关 / Enable the source switch first')
  }
  const ts = new Date().toISOString()
  for (const key of link.ids) {
    const item = ctx.rowMap.get(key) || { ...ctx.state.entries[key], sourceId: 'pool' }
    ctx.toggleSingleSource(input, ctx, item, enabled, ts)
  }
  return { out: { ok: true, action: 'enable', id, enabled, linkedIds: link.ids }, rowId: id, changed: true }
}
