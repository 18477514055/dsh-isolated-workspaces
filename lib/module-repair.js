import { promptRecovery } from './prompt-recovery.js'
import { assertNoResident } from './studio/portable-guard.js'
import { isValidSpaceId } from './paths.js'
import { assertNoOwnedHost } from './host-manager.js'

function target(registry,id) {
  if (!isValidSpaceId(id) || id==='main') return null
  const sp=registry.get(id)
  return sp && sp.id===id && !sp.archived ? sp : null
}

export function previewRecovery({mainHome,registry,hostManager},id) {
  try {
    const space=target(registry,id)
    if(!space) return null
    const result=promptRecovery({mainHome,space,action:'preview'})
    if(!result?.ok || (result.status!=='available' && !result.canUndo)) return null
    const status=hostManager.getStatus(id)
    return {...result,busy:!!(status.busy||status.safeMode) || !['running','keepalive','stopped','crashed'].includes(status.state)}
  } catch { return null }
}

// Only the local authenticated Hall handles this request, never a doctor tool.
export async function moduleRepairRequest({mainHome,registry,hostManager},body) {
  const {id,action,fingerprint}=body??{}
  const refused={ok:false,code:'RECHECK'}
  if(!['apply','rollback'].includes(action)||typeof fingerprint!=='string'||!fingerprint||fingerprint.length>256||!target(registry,id))return refused
  const before=hostManager.getStatus(id)
  if(before.busy||before.safeMode)return refused
  if (['running','keepalive'].includes(before.state)) {
    if(action==='rollback')return refused
    const work=await hostManager.inspectSpaceActivity(id)
    if(!work||work.unknown||work.busy||work.activeTurns||work.activeJobs?.length)return refused
  } else if(!['stopped','crashed'].includes(before.state)||before.pid)return refused
  const space=target(registry,id), after=hostManager.getStatus(id)
  if(!space||after.busy||after.safeMode||after.pid!==before.pid||after.startedAt!==before.startedAt||before.state!==after.state)return refused
  assertNoResident(mainHome,id)
  if (['stopped','crashed'].includes(after.state)) assertNoOwnedHost(mainHome,id)
  return promptRecovery({mainHome,space,action,fingerprint})
}
