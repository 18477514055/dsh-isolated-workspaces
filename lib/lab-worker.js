// This worker always runs the controller's code, never imports from the specimen.
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {parentPort,workerData} from 'node:worker_threads'
import {buildLab,selectionProbes} from './lab-runtime.js'
import {installLabSession} from './lab-session.js'
import {labFiles} from './lab-files.js'
import {PLUGIN_ROOT} from './paths.js'

function fingerprint(root,relative) {
  if(!root || !path.isAbsolute(root)) return null
  let file=root
  try {
    for(const part of ['',...relative.split('/')]) {
      file=path.join(file,part)
      const s=fs.lstatSync(file)
      if(s.isSymbolicLink() || (!s.isDirectory() && (!s.isFile() || s.size>64*1024*1024 || s.nlink!==1)))return null
    }
    if(path.relative(file,fs.realpathSync.native(file)))return null
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {return null}
}
function measure(job) {
  const {dir,installAnchor,includeWorkspace=true,sourceProfile}=job
  const work=path.join(dir,'work'), desktop=path.join(work,'desktop/resources/app')
  const original=installAnchor && path.resolve(installAnchor,'../..')
  const profile=path.join(work,'home/profiles/desktop')
  const sample=(a,b,keys)=>Object.fromEntries(keys.map(k=>[k,{reference:fingerprint(a,k),copy:fingerprint(b,k)}]))
  const probes=sample(original,desktop,['package.json','lib/main.js','lib/preload-app.cjs','dsh/package.json','dsh/node_modules/@deepseek-ai/dsh/lib/bin.js',
    ...['dsh-app-boot','dsh-desktop-host','dsh-tools','dsh-agent-preset'].map(name=>'dsh/node_modules/@deepseek-ai/'+name+'/lib/index.js')])
  if(includeWorkspace) Object.assign(probes,Object.fromEntries(Object.entries(sample(PLUGIN_ROOT,path.join(profile,'node_modules/dsh-isolated-workspaces'),
    ['package.json','lib/index.js','lib/client.js','lib/generator.js','lib/host-manager.js','lib/hall/settings.js'])).map(([k,v])=>['workspace/'+k,v])))
  const selected=selectionProbes(job,fingerprint)
  Object.assign(probes,selected.probes)
  // The replica has a new package manifest; unrelated personal settings are
  // deliberately outside the comparison and must not cause incidental drift.
  return {probes,profile:sample(sourceProfile,profile,['package.json']),scope:selected.scope}
}
async function execute(job) {
  const {dir,args}=job
  if(args.action==='create') {
    // Registration and failed builds belong to the manager. Keep the stable
    // directory, metadata and any partial material available for recovery.
    const result=await buildLab(job)
    if(job.sessionBridge)await installLabSession({dir})
    return {ok:true,result,baseline:measure(job)}
  }
  if(args.action==='compare')return {ok:true,current:measure(job)}
  return labFiles({dir,args})
}
if(parentPort && workerData?.labJob===true)execute(workerData).then(r=>parentPort.postMessage(r),e=>{
  const code=/^(LAB_[A-Z0-9_]{1,48}|ENOSPC|EPERM|EACCES|ENOENT|ENAMETOOLONG)$/.test(e?.code)?e.code:'LAB_WORKER'
  parentPort.postMessage({ok:false,code,error:'实验副本操作未完成 / Laboratory operation failed: '+code})
})
