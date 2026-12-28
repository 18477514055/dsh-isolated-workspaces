// Runs in the owning Host only. RPC carries no configuration, tool names,
// credentials, exception text or rows returned by the official editor.
import { setTimeout as delay } from 'node:timers/promises'
import { pluginGroup } from './resource-inventory.js'

function service(ctx, key) {
  try { return ctx?.get?.(key, false) || ctx?.[key] } catch { return null }
}

async function readRow(editor, id, name) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5000)
  try {
    for await (const list of editor.watchServers(controller.signal)) {
      if (!list.available || !list.revision) break
      const matches = list.servers.filter(row => row.id === id || row.name === name)
      if (matches.length !== 1 || matches[0].id !== id || matches[0].name !== name) break
      return { revision: list.revision, state: matches[0].state }
    }
    throw new Error('row unavailable')
  } finally { clearTimeout(timeout); controller.abort() }
}

async function officialBundle(ctx, name, enabled) {
  if (typeof enabled !== 'boolean' || typeof name !== 'string' || !/^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,99}$/.test(name) ||
      pluginGroup(name) === 'builtin' || ['dsh-isolated-workspaces', 'dsh-workspaces'].includes(name)) return { ok: false }
  const manager = service(ctx, 'pluginManager')
  if (!manager?.listBundles || !manager?.setBundleEnabled) return { ok: false, unavailable: true }
  const status = async () => {
    const matches = (await manager.listBundles({ names: [name] })).filter(item => item.name === name)
    if (matches.length !== 1 || matches[0].readOnlyReason || matches[0].availability === 'missing') throw new Error('not manageable')
    return matches[0].enabled
  }
  let before
  try {
    before = await status()
    if (typeof before !== 'boolean') return { ok: false }
    if (before === enabled) return { ok: true, enabled, changed: false }
    const result = await manager.setBundleEnabled(name, enabled)
    if (['applied', 'restart-required'].includes(result?.application) && await status() === enabled) {
      return { ok: true, enabled, changed: true, needsReload: result.application === 'restart-required' }
    }
  } catch { /* same compensation for failed and thrown manager operations */ }
  if (typeof before === 'boolean') {
    try {
      if (await status() !== before) await manager.setBundleEnabled(name, before)
      if (await status() !== before) return { ok: false, rollbackFailed: true }
    } catch { return { ok: false, rollbackFailed: true } }
  }
  return { ok: false }
}

export async function officialMcp(ctx, request) {
  const { action, id, name, enabled } = request || {}
  if (action === 'bundle-status') {
    const {names} = request
    if (!Array.isArray(names) || !names.length || names.length>256 || !names.every(n=>typeof n==='string' && /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(n) && n.length<=214)) return {ok:false}
    try {
      const bundles=await service(ctx,'pluginManager').listBundles({names})
      return {ok:true,items:bundles.filter(b=>names.includes(b.name)).map(b=>({
        name:b.name, status:b.error || b.availability==='missing' ? 'failed' : !b.enabled ? 'disabled' :
          !b.rows?.length ? 'unknown' : b.rows.every(row=>row.entryId) ? 'registered' : b.rows.some(row=>row.entryId) ? 'partial' : 'unregistered'
      }))}
    } catch {return {ok:false}}
  }
  if (action === 'bundle') return await officialBundle(ctx, name, enabled)
  if (!['enable', 'reconnect', 'remove'].includes(action) || typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(id) ||
      typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(name) || (action === 'enable' && typeof enabled !== 'boolean')) return { ok: false }
  const editor = service(ctx, 'connectors')
  if (!editor?.watchServers) return { ok: false, unavailable: true }
  try {
    const row = await readRow(editor, id, name)
    if (action === 'remove') {
      if (typeof editor.removeServer !== 'function') return { ok: false, unavailable: true }
      try { await editor.removeServer(id, row.revision) }
      catch (e) { return { ok: false, uncertain: e?.code !== 'connectors/conflict' } }
      return { ok: true, changed: true, removed: true }
    }
    if (action === 'enable') {
      const before = row.state !== 'off'
      if (before === enabled) return { ok: true, changed: false, enabled }
      try {
        await editor.setServerEnabled(id, enabled, row.revision)
        const after = await readRow(editor, id, name)
        if (after.state !== (enabled ? 'on' : 'off')) throw new Error('switch failed')
        return { ok: true, changed: true, enabled }
      } catch (error) {
        // The official service may report a load failure *after* committing
        // the new switch. A revision conflict, however, belongs to another user.
        if (error?.code === 'connectors/conflict') return { ok: false }
        try {
          const current = await readRow(editor, id, name)
          if ((current.state !== 'off') !== before) await editor.setServerEnabled(id, before, current.revision)
          if (((await readRow(editor, id, name)).state !== 'off') === before) return { ok: false }
        } catch {}
        return { ok: false, rollbackFailed: true }
      }
    }
    const manager = service(ctx, 'mcpManager')
    const server = () => manager.list().find(r => r.name === name && r.configured === true)
    if (row.state === 'off' || !manager?.restart || !server()) return { ok: false }
    await manager.restart(name)
    const deadline = Date.now() + 12000
    do {
      const status = server()?.status
      if (status?.state === 'connected') return { ok: true, state: 'online', toolCount: status.toolCount || 0 }
      if (!['connecting', 'reconnecting'].includes(status?.state)) break
      await delay(100)
    } while (Date.now() < deadline)
  } catch { /* never expose a manager exception */ }
  return { ok: false }
}

// An absent Host can use the offline profile path. Never replay a failed or
// indeterminate live request by changing the profile behind its back.
export async function dispatchOfficial(env, sourceId, request) {
  try {
    if (sourceId === (env.policy?.spaceId || 'main') && service(env.ctx, request.action === 'bundle' ? 'pluginManager' : 'connectors')) return await officialMcp(env.ctx, request)
    const manager = env.hostManager
    if (sourceId === 'main') {
      if (!manager?.officialMcp) return null
      const result = await manager.officialMcp(request)
      return result?.offline === true ? null : (result || { ok: false })
    }
    const inst = manager?.instances?.get(sourceId)
    if (!inst || ['stopped', 'crashed'].includes(inst.state)) return null
    const rec = env.registry.get(sourceId)
    if (!rec || rec.archived || rec.safeMode || inst.safeMode || inst.controlPlaneScope === 'minimal' ||
        rec.isolationOptions?.controlPlaneScope === 'minimal' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(inst.origin) ||
        (inst.launchUrl && !inst.launchUrl.startsWith(inst.origin + '/?token='))) return { ok: false }
    const { callSpaceInternalDelegate } = await import('./space-delegate.js')
    return await callSpaceInternalDelegate({ hostManager: manager, spaceId: sourceId, subroute: 'official-mcp', body: request, timeoutMs: 30000 })
  } catch { return { ok: false, uncertain: true } }
}
