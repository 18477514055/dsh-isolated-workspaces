import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {previewRecovery,moduleRepairRequest} from '../lib/module-repair.js'
import {priorPromptShare} from '../lib/prompt-recovery.js'
import {startModuleHealth,moduleAlerts} from '../lib/module-health.js'
import {createDoctor} from '../lib/hall/doctor.js'
import {installFixture,HUB} from './companion-fixture.mjs'

function setup(t){
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'modules-'))
  t.after(()=>fs.rmSync(mainHome,{recursive:true,force:true}))
  const id='ws-example',hub='dsh-session-hub',old='dsh-prompt-palette'
  const space={id,isolationMode:'normal',sharedPluginData:[hub,old]},home=path.join(mainHome,'workspaces',id)
  const src=path.join(mainHome,'plugin-data',old),data=path.join(home,'plugin-data'),dst=path.join(data,hub,'prompts/prompts.json')
  const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value))}
  put(path.join(home,'workspace.json'),space);put(path.join(home,'profiles/web/package.json'),{dsh:{profile:{bundles:[hub]}}})
  installFixture(home,'hub')
  put(path.join(src,'prompts.json'),{items:[{n:1,text:'only-for-test'}]})
  put(path.join(data,hub,'config.json'),{features:{prompts:true}})
  assert.equal(priorPromptShare(mainHome,space),null)
  fs.symlinkSync(src,path.join(data,old),'junction');assert.ok(priorPromptShare(mainHome,space))
  const status={state:'keepalive',pid:process.pid,startedAt:Math.floor(performance.timeOrigin)}
  const env={externalOwner:true,mainHome,registry:{get:k=>k===id?space:null,list:()=>[space]},hostManager:{getStatus:()=>({...status}),inspectSpaceActivity:async()=>({busy:false})}}
  return {env,id,status,dst,home,put,call:(action,fingerprint)=>moduleRepairRequest(env,{id,action,fingerprint})}
}

test('repair requires an idle, stable Host and current preview; only stopped unowned targets can roll back',async t=>{
  const {env,id,status,dst,put,call}=setup(t)
  assert.equal(previewRecovery(env,'main'),null)
  const {fingerprint}=previewRecovery(env,id)
  assert.equal((await moduleRepairRequest(env,{id:'main',action:'apply',fingerprint})).ok,false)
  assert.equal((await call('bootstrap',fingerprint)).ok,false)
  const idle=env.hostManager.inspectSpaceActivity
  for (const state of [{unknown:true},{activeTurns:1},{busy:true},{activeJobs:['test']}]){
    env.hostManager.inspectSpaceActivity=async()=>state;assert.equal((await call('apply',fingerprint)).ok,false)
  }
  env.hostManager.inspectSpaceActivity=async()=>{status.startedAt++;return {busy:false}}
  assert.equal((await call('apply',fingerprint)).ok,false)
  env.hostManager.inspectSpaceActivity=idle
  assert.equal((await call('apply','expired')).ok,false);assert.ok(!fs.existsSync(dst))
  const result=await call('apply',fingerprint);assert.equal(result.status,'applied');assert.ok(fs.existsSync(dst))
  assert.equal((await call('rollback',result.fingerprint)).ok,false)
  Object.assign(status,{state:'stopped',pid:null});const file=path.join(env.mainHome,'.workspace-runtime',`space-${id}.json`)
  put(file,{pid:process.pid});await assert.rejects(call('rollback',result.fingerprint));assert.ok(fs.existsSync(dst));fs.unlinkSync(file)
  assert.equal((await call('rollback',result.fingerprint)).status,'restored');assert.ok(!fs.existsSync(dst))
})

test('doctor and alerts agree on keepalive, recovery, stale PID and redaction',async t=>{
  const {env,id,status,home}=setup(t),providers=globalThis[Symbol.for('dsh.moduleHealth.v1')]??=new Map()
  let fixed=false
  providers.set(home,()=>({version:'2.3.0',modules:[{key:'prompts',state:fixed?'ready':'error',code:fixed?'ok':'legacy_link',extra:'only-for-test'}]}))
  const ctx={get:key=>key==='loader'?{entries:()=>[{options:{name:HUB},fiber:{uid:1,state:2}}]}:null}
  const stop=startModuleHealth({home,ctx}),doctor=createDoctor(env)
  t.after(()=>{stop();providers.delete(home);doctor.dispose()})
  const view=()=>doctor.dispatch({action:'modules',spaceId:id,limit:1})
  const v=await view();assert.equal(v.stale,false);assert.equal(v.history[0].code,'legacy_link')
  assert.doesNotMatch(JSON.stringify(v),/only-for-test|fingerprint|repair/);assert.equal(moduleAlerts(env).length,1)
  fixed=true;stop.sample();assert.ok((await view()).history[0].recoveredAt);assert.equal(moduleAlerts(env).length,0)
  status.pid++;assert.equal((await view()).stale,true)
})
