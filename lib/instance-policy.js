// Tiers prefill an action mask. Never infer a grant from the tier alone.
const own = (o,k) => Object.hasOwn(o,k)
const object = value => !!value && typeof value === 'object' && !Array.isArray(value)
const choices = (value, allowed, fallback) => allowed.includes(value) ? value : fallback
const bool = (value, fallback) => typeof value === 'boolean' ? value : fallback
const providers = ['off','builtin','external','auto']
const outbound = ['self','collab','manage'], inbound = ['hidden','protected','open']
const outDefaults = tier => ({main:tier!=='self',pool:tier!=='self',spaces:tier==='manage',collab:tier!=='self'})
const inDefaults = tier => ({collab:tier!=='hidden',settings:tier==='open'})
function narrow(defaults, overrides) {
  if (overrides === undefined) return defaults
  for (const k of Object.keys(defaults)) {
    defaults[k] = defaults[k] && object(overrides) && (!own(overrides,k) || overrides[k] === true)
  }
  return defaults
}
function featuresOf(raw) {
  const f = object(raw) ? raw : {}
  const features = { guide: bool(f.guide,true) }
  for (const key of ['context','roles','preferences','knowledge','flows']) features[key] = bool(f[key],false)
  for (const key of ['gate','preset']) features[key] = choices(f[key],providers,'off')
  // This stores intent, not availability. Resolving a companion never downloads it.
  for (const key of ['ledger','hub']) features[key] = ['builtin','auto','external'].includes(f[key]) ? 'external' : 'off'
  return features
}
export function newPolicy(raw = {}, isolationMode = 'normal') {
  const src = object(raw) ? raw : {outbound:'self',inbound:'hidden',showStatus:false}
  const isolated = isolationMode === 'isolated'
  const out = own(src,'outbound') ? choices(src.outbound,outbound,'self') : 'manage'
  const explicit = ['inbound','inboundActions','showStatus'].some(k=>own(src,k))
  const inboundOrigin = choices(src.inboundOrigin,['default','manual','legacy'],explicit ? 'manual' : 'default')
  const reset = inboundOrigin === 'default'
  const inc = reset || !own(src,'inbound') ? (isolated ? 'hidden' : 'open') : choices(src.inbound,inbound,'hidden')
  const showStatus = reset ? !isolated : (own(src,'showStatus') ? src.showStatus === true : !isolated && inc!=='hidden')
  const labsEnabled = own(src, 'labsEnabled') ? src.labsEnabled === true : undefined
  return {outbound:out,inbound:inc,showStatus,inboundOrigin,
    outboundActions:narrow(outDefaults(out),src.outboundActions),
    inboundActions:narrow(inDefaults(inc),reset ? undefined : src.inboundActions),
    ...(labsEnabled === false ? { labsEnabled: false } : {}),
    features:featuresOf(src.features),legacy:false}
}
export function canManageLabs(record) {
  if (!record || record.id === 'main') return true
  const p = policyOf(record)
  return p.outboundActions.spaces === true && p.labsEnabled !== false
}
export function policyOf(record) {
  const main = record?.id === 'main', mode = record?.isolationMode
  const raw = record?.instancePolicy
  if (raw != null) {
    if (main) return newPolicy({features:{...raw.features,roles:false,preferences:false}})
    if (!object(raw)) return newPolicy(null,mode)
    // Pre-2.0 records have no provenance. Preserve the old value, including an
    // isolated workspace that used to accept inbound requests. Equality isn't proof.
    const inc = own(raw,'inbound') ? raw.inbound : 'open'
    return newPolicy({outbound:'collab',inbound:inc,showStatus:inc==='protected'||inc==='open',
      inboundOrigin:'legacy',...raw},mode)
  }
  const studio = record?.experienceMode === 'studio'
  const enabled = key => studio && !record?.studioDisabled?.includes(key)
  const auto = main ? 'off' : 'auto'
  return {...newPolicy({outbound:'manage',inbound:'open',inboundOrigin:'legacy',showStatus:true,
    features:{guide:true,context:!main,gate:auto,ledger:auto,hub:auto,preset:auto,roles:studio&&!main,preferences:studio,
      knowledge:enabled('knowledge'),flows:enabled('flows')}},mode),legacy:true}
}
export function policyPatch(record, patch = {}) {
  if (!object(patch)) throw Error('实例策略无效 / Invalid instance policy')
  const prev=policyOf(record), main=record.id==='main'
  const outChanged = own(patch,'outbound') && patch.outbound!==prev.outbound
  const inChanged = own(patch,'inbound') && patch.inbound!==prev.inbound
  const merge = (key,changed) => {
    if (own(patch,key) && !object(patch[key])) throw Error('权限项无效 / Invalid action mask')
    return {...(changed ? {} : prev[key]),...patch[key]}
  }
  const inboundActions = merge('inboundActions',inChanged)
  const edited = inChanged || (own(patch,'showStatus') && patch.showStatus!==prev.showStatus) ||
    Object.keys(prev.inboundActions).some(k=>inboundActions[k]!==prev.inboundActions[k])
  const inboundOrigin = edited || patch.inboundOrigin==='manual' ? 'manual' : prev.inboundOrigin
  const features = {...prev.features,...patch.features}
  const labsPatch = own(patch, 'labsEnabled') ? { labsEnabled: patch.labsEnabled === true } : (prev.labsEnabled === false ? { labsEnabled: false } : {})
  const next = main ? newPolicy({features:{...features,roles:false,preferences:false}}) : newPolicy({...prev,...patch,...labsPatch,features,inboundOrigin,
    outboundActions:merge('outboundActions',outChanged),inboundActions},record.isolationMode)
  // Compatibility projection for older clients, never a dependency of a switch.
  const studio=next.features.roles||next.features.flows||next.features.knowledge||next.features.preferences
  const disabled=new Set(record.studioDisabled||[])
  for(const k of ['flows','knowledge']) next.features[k]?disabled.delete(k):disabled.add(k)
  return {instancePolicy:next, experienceMode:studio?'studio':'classic',studioDisabled:[...disabled]}
}
