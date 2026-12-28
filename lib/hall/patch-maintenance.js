// Local, authenticated settings UI only. The client supplies neither paths,
// executable names nor patch data. A review ticket is bound to this Hall.
import nodeFs from 'node:fs'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { Worker, workerData, parentPort } from 'node:worker_threads'
import { checkDesktopPatchStatus, defaultDesktopPaths, digest, readPatchPlan, sha256File, readAsarEntryUtf8 } from './patch-health.js'
import { REVISION } from './desktop-patch.js'

const fs=process.versions.electron ? createRequire(import.meta.url)('original-fs') : nodeFs
const pkg='dsh-isolated-workspaces'
const root=path.resolve(fileURLToPath(new URL('../../',import.meta.url)))
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false})
const real=file=>fs.realpathSync.native(file)
const assert=(ok,code='PATCH_CHANGED')=>{if(!ok)throw Object.assign(Error(code),{code})}
const fail=code=>({ok:false,code})
const known=['PATCH_CHANGED','PATCH_BUSY','PATCH_INACTIVE','PATCH_FAILED','PATCH_UNSUPPORTED']
const version=read(path.join(root,'package.json')).version

function binding(home, expectedVersion){
  const profile=path.join(home,'profiles','desktop'), manifest=path.join(profile,'package.json')
  const entry=path.join(profile,'node_modules',pkg)
  assert(!stat(path.join(profile,'.hall-update.lock')),'PATCH_BUSY')
  const bundles=read(manifest)?.dsh?.profile?.bundles
  assert(Array.isArray(bundles) && [pkg,'@deepseek-ai/dsh-desktop-host'].every(k=>bundles.includes(k)),'PATCH_INACTIVE')
  const doc=read(path.join(entry,'package.json'))
  assert(doc.name===pkg && doc.version===expectedVersion && version===expectedVersion && real(entry)===real(root),'PATCH_INACTIVE')
  return digest(JSON.stringify([real(entry),version,sha256File(manifest),sha256File(path.join(entry,'package.json'))]))
}

function stamp(plan, identity, exeHash){
  return digest(JSON.stringify([identity,exeHash,plan.target.targetPath,plan.target.mode,plan.backupDir,plan.packageSha256,
    plan.revision,plan.files.map(f=>f.current),plan.generated.map(digest),plan.stateText?digest(plan.stateText):null]))
}

// Only invoked by the settings worker or temporary desktop fixtures.
export async function maintainDesktop(options, expectedVersion, expectedStamp){
  const opts={...options,maintenance:true}
  const home=opts.mainHome
  const visible=status=>Object.fromEntries(['state','layout','version','revision','details','suggestion'].map(k=>[k,status[k]]))
  try {
    const current=checkDesktopPatchStatus(opts)
    const result={ok:true,patch:{...visible(current),pluginVersion:version,targetRevision:String(REVISION)}}
    if(current.state!=='missing' && !(current.state==='outdated' && current.needsUpgrade)) {
      if(expectedStamp) return fail('PATCH_CHANGED')
      return result
    }
    let identity,plan,exe,exeHash
    try {
      identity=binding(home,expectedVersion)
      plan=readPatchPlan(opts)
      const target=plan.target.targetPath
      exe=path.join(path.dirname(path.dirname(target)),'DeepSeek Harness.exe')
      for (const file of [home,exe,target,...plan.files.map(f=>f.dest)]) assert(real(file)===file)
      assert(plan.files.every(f=>stat(f.dest)?.nlink===1))
      if(plan.stateText) assert(plan.files.every(f=>stat(f.backup)?.isFile()),'PATCH_FAILED')
      assert(path.isAbsolute(home) && current.version,'PATCH_UNSUPPORTED')
      exeHash=sha256File(exe)
    } catch(e){
      const blocked=known.includes(e.code)?e.code:'PATCH_INACTIVE'
      if (expectedStamp) return fail(blocked)
      result.patch.blocked=blocked
      return result
    }
    const fingerprint=stamp(plan,identity,exeHash)
    if (!expectedStamp) return {...result,fingerprint}
    assert(expectedStamp===fingerprint)
    const {applyDesktopPatch}=await import('../../tools/patch-desktop.mjs')
    const installed=applyDesktopPatch({...opts,
      reviewPlan(fresh){assert(stamp(fresh,identity,exeHash)===expectedStamp)},
      beforeCommit(){
        assert(binding(home,expectedVersion)===identity && sha256File(exe)===exeHash)
        assert(plan.files.every(f=>real(f.dest)===f.dest && sha256File(f.dest)===f.current))
        if (!opts.appDir && !opts.asarPath) {
          const d=defaultDesktopPaths()
          assert(plan.target.mode==='asar' ? !stat(path.join(d.unpackedAppDir,'lib/main.js')) : !stat(d.asarPath))
        }
      },
      verifyCommit(state){
        // This runs before the engine discards its inverse transaction.
        assert(binding(home,expectedVersion)===identity)
        const packed=plan.target.mode==='asar'
        for(const [i,rel] of ['lib/main.js','lib/preload-app.cjs'].entries()) {
          const text=packed?readAsarEntryUtf8(plan.target.targetPath,rel):fs.readFileSync(plan.files[i].dest,'utf8')
          assert(text===plan.generated[i],'PATCH_FAILED')
        }
        assert(read(plan.stateFile).patchRevision===state.patchRevision,'PATCH_FAILED')
        for (const f of plan.files) assert(sha256File(f.backup)===f.originalSha256,'PATCH_FAILED')
      },
    })
    assert(installed.ok && !installed.alreadyPatched)
    const after=checkDesktopPatchStatus(opts)
    assert(after.state==='ready','PATCH_FAILED')
    return {ok:true,patch:{...visible(after),pluginVersion:version,targetRevision:String(REVISION),restartRequired:true}}
  } catch(e) { return fail(known.includes(e.code)?e.code:'PATCH_FAILED') }
}

if(parentPort && workerData?.maintenanceWorker===import.meta.url){
  const result=await maintainDesktop(workerData.options,workerData.version,workerData.expected)
  parentPort.postMessage(result)
}

function run(options,expected){
  return new Promise(resolve=>{
    const worker=new Worker(new URL(import.meta.url),{execArgv:[],workerData:{maintenanceWorker:import.meta.url,options,version,expected}})
    // Never terminate a worker mid-transaction.
    const timer=expected?null:setTimeout(()=>{resolve(fail('PATCH_FAILED'));void worker.terminate()},30000)
    worker.once('message',resolve)
    worker.once('error',()=>resolve(fail('PATCH_FAILED')))
    worker.once('exit',()=>{clearTimeout(timer);resolve(fail('PATCH_FAILED'))})
  }).catch(()=>fail('PATCH_FAILED'))
}

export function createPatchMaintenance(mainHome, dispatch=run){
  const tickets=new Map()
  let busy=false,applied=''
  return {
    async inspect(session){
      const {ok,patch,fingerprint}=await dispatch({mainHome})
      if(!ok) return {state:'unknown',blocked:'PATCH_FAILED'}
      if(patch.state==='ready' && applied===patch.version) patch.restartRequired=true
      if(fingerprint && session && !busy){
        const ticket=randomUUID()
        while(tickets.size>=12)tickets.delete(tickets.keys().next().value)
        tickets.set(ticket,{session,fingerprint,expires:Date.now()+5*60*1000})
        patch.ticket=ticket
      }
      return patch
    },
    async apply(body,session){
      if(!session || body?.action!=='applyDesktopPatch' || body.confirmed!==true || typeof body.ticket!=='string' ||
          Object.keys(body).length!==3) return fail('PATCH_INVALID')
      if(busy)return fail('PATCH_BUSY')
      const prior=tickets.get(body.ticket)
      if(!prior || prior.session!==session || prior.expires<=Date.now())return fail('PATCH_CHANGED')
      tickets.clear();busy=true
      try {
        const result=await dispatch({mainHome},prior.fingerprint)
        if(result.ok && result.patch?.state==='ready' && result.patch.restartRequired===true){applied=result.patch.version;return result}
        return fail(result.ok?'PATCH_FAILED':result.code)
      } finally {busy=false}
    },
  }
}
