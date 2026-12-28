// An instance has no project root. Only the independent ledger can resolve the
// current conversation's cwd, lock and permissions. These compatibility exports
// deliberately do no filesystem I/O, including legacy autoInit callers.
import { companionStatus } from './companion.js'

export const normalizeLedgerSelection = value => ['external','auto','builtin'].includes(value) ? 'external' : 'off'
export function resolveSpaceLedgerRoot() { return null }
export function detectLedgerManifest() { return { exists:false,unavailable:true,manifestPath:null,manifestFile:null,manifest:null } }
export function ensureSpaceLedgerInitialized() {
  return { ok:false, action:'external-only', reason:'use-session-ledger', error:'请在当前对话中使用外置项目台账 / Use the ledger in the current session' }
}
export function readSpaceLedgerSummary() {
  return { initialized:false,unavailable:true,mode:'external',reason:'use-session-ledger',preview:'',updatedAt:null,
    activeLines:0,decisionsCount:0,goalsCount:0,lessonsCount:0 }
}

export async function mountSpaceLedgerBridge({ctx,spaceHome,profile='web',selection:raw,safeMode=false}={}) {
  const selection=safeMode?'off':normalizeLedgerSelection(raw)
  let closed=false
  const current=()=>closed || selection==='off'
    ? {status:safeMode?'safe-mode':'off',id:null,version:null}
    : companionStatus(ctx,spaceHome,'ledger',profile)
  return {
    selection,get mode(){return safeMode?'safe-mode':this.provider},get provider(){return closed?'off':selection},
    get status(){return current().status},get available(){return this.status==='ready'},
    get id(){return current().id},get version(){return current().version},
    snapshot(){return {...current(),mode:this.mode,provider:this.provider}}, dispose(){closed=true},
  }
}
