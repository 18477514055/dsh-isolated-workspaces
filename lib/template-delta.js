/** Local attachment changes only. Never install a provider, switch a source,
 * regenerate a whole profile or import template settings on an existing target. */
import { createHash, randomUUID } from 'node:crypto'
import { templateBindings, templateOrigin } from './registry.js'
import { resourceId } from './resource-inventory.js'
import { createResourceCenter } from './resource-center.js'
import { createCenterActions } from './center-actions.js'
import { policyOf } from './instance-policy.js'
import { companionInventory } from './companion.js'
import { mcpInFlight } from './mcp-proxy-server.js'

const pending = new Map(), running = new Set()
const switches = new Set(['plugin','skill','mcp','tool'])
const list = input => Array.isArray(input) ? input : []
const fingerprint = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const stale = () => new Error('预览已变化或失效，请重新核对 / Preview changed or expired. Review again.')

function references(tpl) {
  const refs = [...templateBindings(tpl.poolBindings), ...templateBindings(tpl.mainBindings, 'main')]
  const names = new Set(refs.map(r => r.id.slice(r.id.indexOf(':') + 1)))
  // Legacy lists are positive selections, never a list of everything to keep.
  // A pool-owned alias in such a list must not become a second Main binding.
  function main(kind, name) {
    if (typeof name !== 'string' || !name || name === '*' || name.startsWith('deny:')) return
    const id = resourceId('main',kind,name)
    if (names.has(id.slice(5))) return
    names.add(id.slice(5))
    refs.push({id, enabled:true})
  }
  for (const name of list(tpl.plugins)) main('plugin',name)
  for (const name of list(tpl.allowedSkills)) if (name !== 'computer-use') main('skill',name)
  for (const name of list(tpl.allowedLocalTools)) main('tool',name)
  for (const name of list(tpl.models?.allowed)) main('model',name)
  for (const group of list(tpl.allowedGroups)) if (typeof group === 'string' && group.startsWith('mcp:')) main('mcp',group.slice(4))
  return refs
}

function plan({space,tpl,rows,inventory,originOf,count}) {
  const result = { added:[], enabled:[], disabled:[], skipped:[], kept:[], calls:[] }
  const lookup = new Map(rows.map(row => [row.id,row]))
  const bound = new Map()
  for (const row of rows) {
    const b = list(row.bindings).find(b => b.spaceId === space.id)
    if (b) bound.set(row.id,b)
  }
  const refs = references(tpl), seen = new Set(refs.map(r => r.id))
  const reserved = new Set(['dsh-ledger-memory','dsh-session-axis','dsh-isolated-workspaces','dsh-workspaces',inventory.hub?.id,inventory.ledger?.id])
  for (const ref of refs) {
    const {id,enabled} = ref
    const row = lookup.get(id), b = bound.get(id)
    const item = {id, name:row?.name || id, kind:row?.kind || id.split(':')[1], enabled}
    const skip = reason => result.skipped.push({...item,reason})
    if (!row || row.visibility !== 'public') { skip('unavailable'); continue }
    if (row.sourceId !== id.split(':')[0] || (ref.origin && ref.origin !== originOf(id))) { skip('different_origin'); continue }
    if (row.kind === 'plugin' && reserved.has(row.name)) { skip('managed_switch'); continue }
    if (row.kind === 'skill' && row.name === 'computer-use') { skip('managed_switch'); continue }
    const mode = b?.mode || (space.isolationMode === 'isolated' ? 'independent' : ref.mode || (row.modes.includes('shared') ? 'shared' : 'independent'))
    item.mode = mode
    if (b && (b.enabled === enabled || !switches.has(row.kind))) { result.kept.push({...item,enabled:b.enabled}); continue }
    if (!b && row.kind === 'model' && (!space.models?.allowed?.length || space.models.allowed.includes(row.name))) { result.kept.push(item); continue }
    if (!b && rows.some(r => r.id !== id && r.kind === row.kind && r.name === row.name &&
      (bound.has(r.id) || r.sourceId === space.id || seen.has(r.id)))) { skip('different_origin'); continue }
    if (enabled && !row.enabled && b?.mode !== 'independent') { skip('source_off'); continue }
    if ((!b && !row.modes.includes(mode)) || (enabled && space.isolationMode === 'isolated' && mode !== 'independent')) { skip('unsupported_mode'); continue }
    if (!b) result.added.push(item)
    else if (enabled) result.enabled.push(item)
    else {
      result.disabled.push(item)
      if (row.kind === 'mcp') {
        const inFlight = count(id)
        if (!Number.isSafeInteger(inFlight) || inFlight < 0) throw Error('无法核实在途调用 / Unknown active calls')
        if (inFlight) result.calls.push({id,name:row.name,inFlight})
      }
    }
  }
  for (const [id,b] of bound) if (!seen.has(id)) {
    const row = lookup.get(id)
    result.kept.push({id,name:row.name,kind:row.kind,enabled:b.enabled,mode:b.mode})
  }
  const current = policyOf(space).features
  for (const key of ['hub','ledger']) {
    const value = tpl.instancePolicy?.features?.[key]
    const item = {id:'feature:'+key,name:inventory[key]?.id || key,kind:'feature',enabled:current[key] !== 'off'}
    if (!['external','off','auto','builtin'].includes(value) || (Array.isArray(tpl.companionKeys) && !tpl.companionKeys.includes(key))) {
      result.kept.push(item); continue
    }
    item.enabled = value !== 'off'
    if (!inventory[key]?.available) result.skipped.push({...item,reason:'not_installed'})
    else if ((current[key] !== 'off') === item.enabled) result.kept.push(item)
    else result[item.enabled ? 'enabled' : 'disabled'].push(item)
  }
  return result
}

export async function applyTemplateDelta(options = {}) {
  const {registry, mainHome, spaceId, templateName, previewToken, actor = {id:'main'}} = options
  if (!registry || !mainHome || !spaceId || !templateName) throw Error('缺少目标或模板 / Missing target or template')
  const space = registry.get(spaceId), tpl = registry.getTemplate(templateName)
  if (!space || space.archived || !tpl) throw Error('空间或模板不可用 / Workspace or template unavailable')
  if ((actor.id !== 'main' && actor.id !== spaceId) || (actor.delegated && actor.id !== spaceId)) throw Error('目标不匹配 / Target mismatch')
  const center = options.center || createResourceCenter(options)
  const inventory = (options.inventory || companionInventory)(mainHome)
  const rows = center.list({viewerId:actor.id,human:actor.human === true})
  const count = id => {
    const row = rows.find(x=>x.id===id)
    const local = row?.bindings?.some(b=>b.spaceId===spaceId && b.mode==='independent')
    return (options.countCalls || mcpInFlight)({mainHome,targetId:spaceId,id:local ? resourceId(spaceId,'mcp',row.name) : id})
  }
  // Avoid materializing connector credentials or resolving runtime package paths on preview.
  const entries = center.internal.snapshot().entries || {}
  const originOf = id => templateOrigin(entries[id])
  const delta = plan({space,tpl,rows,inventory,originOf,count})
  const key = JSON.stringify([mainHome,spaceId])
  const origins = [...delta.added,...delta.enabled,...delta.disabled].map(x=>originOf(x.id))
  const stamp = fingerprint([key,templateName,actor.id,!!actor.human,!!actor.delegated,!!actor.hall,space,tpl,delta,origins])
  const now = Date.now()
  for (const [id,p] of pending) if (p.until <= now) pending.delete(id)
  if (options.preview === true || !previewToken) {
    while (pending.size >= 256) pending.delete(pending.keys().next().value)
    const token = randomUUID()
    pending.set(token,{stamp,until:now+5*60*1000})
    return {ok:true,preview:true,spaceId,templateName,previewToken:token,...delta}
  }
  const saved = pending.get(previewToken)
  pending.delete(previewToken)
  if (saved?.stamp !== stamp || running.has(key)) throw stale()
  if (delta.calls.length && !(options.interrupt === true && options.humanConfirmed === true && actor.human === true && !actor.delegated)) {
    throw Error('需要人工确认中断本空间的调用 / A person must confirm interruption in this workspace')
  }
  const actions = options.actions || createCenterActions({...options,center})
  const run = body => actions.run({...body,targetId:spaceId,confirmed:true},actor)
  running.add(key)
  const undo = []
  try {
    const features = {}
    let needsReload = false
    // Delay interruptions until other bindings have succeeded. The resource
    // owner rechecks in-flight activity immediately before each mutation.
    for (const item of [...delta.added,...delta.enabled,...delta.disabled]) {
      const {id,enabled,mode} = item
      if (item.kind === 'feature') { features[id.slice(8)] = enabled ? 'external' : 'off'; continue }
      const add = delta.added.includes(item)
      const calls = delta.calls.find(c => c.id === id)?.inFlight || 0
      if (!enabled && !add && item.kind === 'mcp' && count(id) !== calls) throw stale()
      const body = add ? {action:'bind',id,mode,...(!enabled ? {enabled:false} : {})}
        : {action:'enable',id,enabled,...(calls ? {interrupt:true} : {})}
      const result = await run(body)
      if (result?.ok !== true) throw Error(result?.error || result?.code || '接入失败 / Attachment failed')
      if (result.changed !== false) undo.push(add ? {action:'unbind',id} : {action:'enable',id,enabled:!enabled})
      needsReload ||= !!result.needsReload
    }
    if (Object.keys(features).length) {
      const available = (options.inventory || companionInventory)(mainHome)
      if (Object.keys(features).some(k=>!available[k]?.available)) throw stale()
      registry.update(spaceId,{instancePolicy:{features}})
      needsReload = true
    }
    return {ok:true,preview:false,spaceId,templateName,...delta,space:registry.get(spaceId),needsReload,
      modeMigrated:false,fromMode:space.isolationMode,toMode:space.isolationMode,removedPlugins:[],appSettingsApplied:false}
  } catch (error) {
    const failed = []
    for (const body of undo.reverse()) {
      try { if (!(await run(body))?.ok) failed.push(body.id) }
      catch { failed.push(body.id) }
    }
    if (failed.length) throw Error(`部分资源回退失败 / Partial rollback: ${failed.join(', ')}`,{cause:error})
    throw error
  } finally { running.delete(key) }
}
