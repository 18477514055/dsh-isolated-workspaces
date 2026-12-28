import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createLabManager} from '../lib/lab.js'
import {withLabMutex} from '../lib/lab-mutex.js'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {installLabTools} from '../lib/lab-tools.js'
import {installMainOrchestratorTools} from '../lib/main-orchestrator-tools.js'
import {WorkspaceRegistry} from '../lib/registry.js'
const user={sourceId:'main',human:true}
const execFileAsync=promisify(execFile)
function setup(t){
 const home=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'lab-manager203-'))
 const registry=new WorkspaceRegistry({mainHome:home})
 const a=createLabManager({mainHome:home,registry}),b=createLabManager({mainHome:home,registry})
 const run=async(action,id,params={},m=a)=>{const r=await m.run({action,id,...params},user);assert.equal(r.ok,true,`${action}: ${r.code}`);return r}
 t.after(async()=>{try{
  for(const item of (await a.run({action:'list'},user)).labs||[]){if(item.state==='running')await run('stop',item.id)}
 }finally{await a.dispose();await b.dispose();safeRemoveDir(home)}})
 return {home,registry,a,b,run}
}
test('OS mutex excludes the same actor in another process; release permits the next transaction',async t=>{
 const {home}=setup(t)
 const url=new URL('../lib/lab-mutex.js',import.meta.url).href
 const other=async()=>{const {stdout,stderr}=await execFileAsync(process.execPath,['--input-type=module','-e',`import {withLabMutex} from ${JSON.stringify(url)};console.log(await withLabMutex(process.argv[1],()=> 'entered').catch(e=>e.code))`,home],{windowsHide:true,timeout:8000});assert.equal(stderr,'');return stdout.trim()}
 await withLabMutex(home,async()=>assert.equal(await other(),'LAB_WRITE_LOCKED'))
 assert.equal(await other(),'entered')
})
test('public manager rejects a broken project, validates the loaded version, and never starts it twice',async t=>{
 const {a,b,run}=setup(t);const {lab:{id}}=await run('create',null,{kind:'kernel'})
 const file='project/lab-kernel.json',cfg=await run('read',id,{path:file})
 const bad=await run('write',id,{path:file,text:'{bad json',expectedHash:cfg.hash})
 assert.equal(bad.lab.writeLock,null)
 assert.equal((await a.run({action:'start',id},user)).code,'LAB_PROJECT_CONFIG')
 assert.equal((await run('inspect',id)).lab.state,'crashed')
 await run('write',id,{path:file,text:cfg.text,expectedHash:bad.hash})
 const started=await run('start',id);assert.notEqual(started.lab.pid,process.pid)
 const same=await run('start',id,{},b);assert.equal(same.lab.pid,started.lab.pid)
 const sample=await run('task',id,{input:{prompt:'sample'}},b)
 assert.equal(sample.task.result.toolResults[0].result.count,6)
 const verified=await run('verify',id,{},b)
 assert.equal(verified.run.passed,true);assert.equal(verified.run.evidence.toolCalls,1)
 assert.equal(verified.run.projectInstanceId,started.manifest.instanceId)
 assert.equal(verified.run.instanceId,started.manifest.instanceId)
 assert.equal((await b.run({action:'cleanup',id,cleanupMode:'archive',confirmed:true},user)).code,'LAB_STOP_FIRST')
 await run('stop',id,{},b);assert.equal((await run('inspect',id)).lab.state,'stopped')
 const src=await run('read',id,{path:'project/lab-entry.mjs'})
 await run('write',id,{path:src.path,expectedHash:src.hash,text:src.text.replace('count === 5','count === 700')})
 await run('start',id);assert.equal((await run('verify',id)).run.passed,false)
})
test('separate CLI invocations share a resident boot with a later hall, not fixture mocks of the manager',async t=>{
 const {home,run}=setup(t)
 const cli=new URL('../tools/lab-cli.mjs',import.meta.url).href
 const source=`import {runLabCli} from ${JSON.stringify(cli)};const result=await runLabCli([...JSON.parse(process.argv[1]),'--main-home',process.argv[2]],{appIdentity:{verified:false},prompter:()=>true});console.log(JSON.stringify(result))`
 const call=async(...args)=>{const {stdout,stderr}=await execFileAsync(process.execPath,['--input-type=module','-e',source,JSON.stringify(args),home],{timeout:25000,windowsHide:true});assert.equal(stderr,'');const res=JSON.parse(stdout);assert.equal(res.ok,true,res.error);return res}
 const {lab:{id}}=await call('create','--name','Runtime demo','--kind','kernel')
 const {lab}=await call('start',id);assert.equal(lab.state,'running')
 assert.equal((await call('inspect',id)).lab.pid,lab.pid)
 assert.equal((await run('inspect',id)).lab.pid,lab.pid)
 assert.equal((await call('verify',id)).run.passed,true)
 assert.equal((await call('stop',id)).lab.state,'stopped')
})
test('handoff keeps the named bytes; expiration archives, not deletes, and protects edits',async t=>{
 const {a,run}=setup(t)
 const make=async()=>(await run('create',null,{kind:'blank'})).lab
 const lab=await make(),idle=await make(),file='project/out.txt'
 await run('write',lab.id,{path:file,text:'deliver',expectedHash:'missing'})
 await run('set_handoff',lab.id,{deliverables:[file]})
 for(const l of [idle,lab]){
  await run('cleanup',l.id,{cleanupMode:'set_retention',ttlHours:1,confirmed:true})
  const f=path.resolve(l.projectDir,'../../meta.json'),meta=JSON.parse(fs.readFileSync(f));meta.retention.expiresAt=new Date(0).toISOString();fs.writeFileSync(f,JSON.stringify(meta))
 }
 await a.collectExpired();assert.equal((await run('list')).labs.length,1)
 assert.equal((await run('inspect',idle.id)).lab.state,'archived');await run('unarchive',idle.id)
 await run('lock',lab.id,{lockAction:'acquire'})
 const other={sourceId:'main',human:false,sessionId:'second'}
 assert.equal((await a.run({action:'read',id:lab.id,path:file},other)).text,'deliver')
 await run('lock',lab.id,{lockAction:'release'})
 const plan=await run('cleanup',lab.id,{cleanupMode:'keep_deliverables',preview:true});assert.deepEqual(plan.keepPaths,[file])
 const r=await run('cleanup',lab.id,{cleanupMode:'keep_deliverables',keepPaths:plan.keepPaths,confirmed:true})
 assert.equal(fs.readFileSync(path.join(r.keptDir,file),'utf8'),'deliver');assert.ok(!fs.existsSync(lab.projectDir))
 assert.equal((await a.run({action:'start',id:lab.id},user)).ok,false)
})
test('direct synchronous delegation uses the scoped lab entry without another prompt',async t=>{
 const {a,home,registry,run}=setup(t);const {lab:{id}}=await run('create',null,{kind:'kernel'});await run('start',id)
 const specs=new Map(),session={id:'direct-203',header:{id:'direct-203'}},agent={session};let n=0,entry
 const tools={register(s){specs.set(s.name,s);return ()=>specs.delete(s.name)},get:k=>specs.get(k),registered:k=>specs.get(k)}
 const ctx={tools,agents:{get:()=>agent},approval:{request:async()=>{n++;return 'allowed-once'}}};ctx.get=k=>ctx[k]
 const undo=installLabTools({ctx,mainHome:home,dispatch:(v,actor)=>a.run(v,actor),onEntry:s=>{entry=s}});t.after(undo)
 const orch=installMainOrchestratorTools({ctx,mainHome:home,registry,hostManager:{},delegateLab:(id,prompt,e)=>entry.execute({action:'task',id,input:{prompt}},e)});t.after(()=>orch.dispose())
 const call=() => specs.get('workspaces_delegate').execute({spaceId:id,prompt:'count me'},{agent,callId:'review-delegate',signal:new AbortController().signal})
 const answer=await call();assert.equal(answer.ok,true,answer.error);assert.equal(n,0);assert.equal(JSON.parse(answer.data).task.result.toolResults[0].result.count,8)
 specs.delete('workspaces_lab');assert.equal((await call()).ok,false);assert.equal(n,0)
})
