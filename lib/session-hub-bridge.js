// Space-local, observation-only bridge. The independent plugin owns clients,
// routes, migration, registration and shutdown. No shadow provider or imports.
import path from 'node:path'
import { readJsonSafe,readTextSafe } from './fs-utils.js'
import { getYamlModule } from './paths.js'
import { companionStatus,syncCompanionData } from './companion.js'

// Still used by the standalone preset bridge. A generic name lookup must never
// become a second, unauthenticated path to a companion identity.
export function isSpacePluginEnabled(ctx,home,name) {
  if (!ctx || !home || !path.isAbsolute(home)) return false
  if (['dsh-session-axis','dsh-session-hub','dsh-ledger-memory'].includes(name)) {
    const row=companionStatus(ctx,home,name==='dsh-ledger-memory'?'ledger':'hub')
    return row.id===name && row.status==='ready'
  }
  const enabled = r=>r?.disabled!==true && r?.enabled!==false && r?.config?.enabled!==false
  const live = f=>f?.uid!==null && !(f?.state>=3)
  let loader
  try { loader=ctx.get?.('loader',false) } catch { /* optional */ }
  if (!loader && Object.hasOwn(ctx,'loader')) loader=ctx.loader
  if (typeof loader?.entries==='function') {
    const rows=[...loader.entries()].filter(e=>(e?.options?.name ?? e?.name)===name)
    if (rows.length) return rows.some(e=>enabled(e) && enabled(e.options) && live(e.fiber))
  } else {
    for (const runtime of ctx.registry?.values?.() || []) {
      if (runtime.name===name && Array.from(runtime.fibers || []).some(live)) return true
    }
  }
  const dir=path.join(home,'profiles','web')
  const bundles=readJsonSafe(path.join(dir,'package.json'),null)?.dsh?.profile?.bundles
  const byId=new Map((Array.isArray(bundles)?bundles:[]).map(x=>[x,{name:x}]))
  const text=readTextSafe(path.join(dir,'cordis.patch.yml'))
  if (text) {
    const doc=getYamlModule()?.parseDocument(text,{logLevel:'silent'})
    const rows=doc && !doc.errors.length ? doc.toJS({maxAliasCount:50}) : []
    for (const row of Array.isArray(rows)?rows:[]) {
      for (const item of Array.isArray(row?.insert)?row.insert:[]) if (item?.name) byId.set(item.id||item.name,item)
      const old=byId.get(row?.id)
      if (old) byId.set(row.id,{...old,...row,config:{...old.config,...row.config}})
    }
  }
  return [...byId.values()].some(row=>row.name===name && enabled(row))
}

export const normalizeHubSelection = value => ['external','builtin','auto'].includes(value) ? 'external' : 'off'

const watchers = new WeakMap()
export function installSessionHub({ctx,mainHome,spaceHome,profile='web',safeMode=false,selection:raw}) {
  const selection=safeMode?'off':normalizeHubSelection(raw)
  const owner=ctx && (typeof ctx==='object' || typeof ctx==='function') ? ctx : null
  if (owner) watchers.get(owner)?.dispose()
  let closed=false, timer, shared='off'
  const current=()=>closed || selection==='off' ? {status:'off',id:null,version:null} : companionStatus(ctx,spaceHome,'hub',profile)
  function reconcile() {
    const {id,status}=current()
    if (status!=='ready') { shared=status;return }
    const next=syncCompanionData(mainHome,spaceHome,{enabled:[{kind:'hub',id}]})
    if (next.status!==shared && ['error','conflict'].includes(next.status)) {
      try { ctx?.logger?.warn?.('[workspaces] 中枢共享设置需复核 / Check shared Session Axis settings: %s',next.status) } catch {}
    }
    shared=next.status
  }
  const handle={
    selection,ready:Promise.resolve(),
    get mode(){return closed?'off':selection}, get provider(){return this.mode},
    get status(){return current().status},get id(){return current().id},get version(){return current().version},
    get sharing(){return shared},snapshot(){return {...current(),mode:this.mode,provider:this.provider,sharing:shared}},
    dispose(){
      if (!closed) {
        closed=true;clearInterval(timer);shared='off'
        if (owner && watchers.get(owner)===handle) watchers.delete(owner)
      }
      return Promise.resolve()
    },
  }
  if (owner && selection==='external' && profile==='web' && mainHome && spaceHome && mainHome!==spaceHome) {
    watchers.set(owner,handle)
    reconcile()
    timer=setInterval(reconcile,10000);timer.unref?.()
  }
  return handle
}
