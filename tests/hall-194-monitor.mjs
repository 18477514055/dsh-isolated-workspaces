import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {createDoctor} from '../lib/hall/doctor.js'
import {recorder,recordSpaceFailure,startRuntimeMonitor,runtimeView} from '../lib/runtime-monitor.js'

function fixture(t) {
  const mainHome=fs.mkdtempSync(path.join(os.tmpdir(),'ws-flight-'))
  t.after(()=>safeRemoveDir(mainHome))
  const id='ws-aa00bb11',space=path.join(mainHome,'workspaces',id)
  fs.mkdirSync(space,{recursive:true})
  const env={mainHome,registry:{list:()=>[{id,name:'Lab',privateKey:'NEVER'}]},hostManager:{getStatus:()=>({state:'running'})}}
  const view=(key='main')=>runtimeView(env,key)
  return {id,space,mainHome,env,view}
}
test('main and space sample while the hall is closed; session counts without payloads, disposable',async t=>{
  const {id,space,mainHome,view}=fixture(t), hooks=new Map()
  const stop=startRuntimeMonitor({on(k,f){hooks.set(k,f);return ()=>hooks.delete(k)}},mainHome)
  const end=startRuntimeMonitor({},space); t.after(()=>{stop();end()})
  assert.ok(view(id).points[0].heapLimit>0)
  const fire=hooks.get('session/event')
  for(const type of ['tool/call','tool/result','turn/end','step/end']) fire({}, {type,data:{message:{isError:true,content:'NEVER'},reason:{kind:'error'}}})
  hooks.get('mcp-manager/status')('NEVER')
  await wait(10100)
  const p=view().points.at(-1)
  assert.deepEqual([p.events,p.tools,p.turns,p.steps,p.errors,p.mcpChanges],[4,1,1,1,2,1])
  assert.ok(p.rss>0&&p.heapUsed>0&&p.totalRam>0&&p.freeRam>=0&&p.cpuPct!==null&&p.eluPct!==null&&p.lagMs>=0)
  assert.equal(view(id).points.at(-1).events,0)
  assert.ok(!JSON.stringify(view()).includes('NEVER')); assert.equal(view().stale,false)
  stop();end();assert.equal(hooks.size,0)
})
test('bounded ring, torn write, same-process remount, PID rollover and previous run',t=>{
  const {mainHome,view}=fixture(t), write=recorder(mainHome), now=Date.now()
  for(let i=0;i<730;i++)write({at:now+i,pid:process.pid+1,uptimeSec:i,heapUsed:i})
  const a=view();assert.equal(a.points.length,720);assert.equal(a.points[0].heapUsed,10);assert.equal(a.points.at(-1).heapUsed,729)
  const file=path.join(mainHome,'.dshws-monitor-v1','current')
  assert.equal(fs.statSync(file).size,720*512)
  fs.truncateSync(file,720*512-1);assert.equal(view().points.length,719)
  recorder(mainHome)({at:Date.now(),pid:process.pid,uptimeSec:4})
  recorder(mainHome)({at:Date.now(),pid:process.pid,uptimeSec:5})
  assert.equal(view().previous.length,719);assert.equal(view().points.length,2)
})
test('empty / stale / stopped / archived / traversal and corrupt registry are distinct',t=>{
  const {mainHome,env,view}=fixture(t)
  assert.equal(view().points.length,0);assert.equal(view().stale,true)
  assert.equal(view('../').ok,false);assert.equal(view('ws-12340000').ok,false)
  const w=recorder(mainHome);w({at:Date.now()-40000,pid:3});assert.equal(view().stale,true)
  w({at:Date.now(),pid:3});env.hall={mainStatus:{state:'stopped'}};env.registry.list=()=>{throw Error('offline')}
  assert.equal(view().stale,true);assert.equal(view().points.length,2);assert.equal(view().instances.length,1)
})
test('doctor exposes bounded numeric history, not the registry or raw logs',async t=>{
  const {mainHome,env}=fixture(t),write=recorder(mainHome)
  for(let i=0;i<8;i++)write({at:Date.now()+i,pid:123,uptimeSec:i})
  const doctor=createDoctor({...env,externalOwner:true});t.after(()=>doctor.dispose())
  const view=await doctor.dispatch({action:'runtime',spaceId:'main'})
  assert.equal(view.points.length,6);assert.equal(view.points.at(-1).uptimeSec,7)
  assert.ok(!JSON.stringify(view).includes('NEVER'))
  assert.deepEqual((await doctor.dispatch({action:'events',spaceId:'main'})).events,[])
})
test('no follow or overwrite of foreign files, including hard links',t=>{
  const {mainHome,view}=fixture(t), dir=path.join(mainHome,'.dshws-monitor-v1'), file=path.join(dir,'current')
  fs.mkdirSync(dir);const foreign=path.join(mainHome,'other');fs.writeFileSync(foreign,'NEVER')
  fs.linkSync(foreign,file);assert.throws(()=>recorder(mainHome));assert.deepEqual(view().points,[])
  assert.equal(fs.readFileSync(foreign,'utf8'),'NEVER');fs.unlinkSync(file);fs.rmdirSync(dir)
  fs.symlinkSync(mainHome,dir,'junction');try{assert.throws(()=>recorder(mainHome));assert.deepEqual(view().points,[])}finally{fs.unlinkSync(dir)}
})
test('historical failures survive recovery and expose only fixed categories and time',t=>{
  const {env,mainHome,space,id,view}=fixture(t), at=new Date().toISOString()
  const dir=path.join(mainHome,'plugin-data','dsh-isolated-workspaces');fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(path.join(dir,'main-last-failure.json'),JSON.stringify({stage:'host',at,summary:'NEVER',detail:'REA missing\nFATAL ERROR: CALL_AND_RETRY_LAST Allocation failed - JavaScript heap out of memory'}))
  assert.equal(view().failure.kind,'oom');assert.equal(view().failure.at,at);assert.ok(!JSON.stringify(view()).includes('NEVER'))
  recordSpaceFailure(space,['NEVER','FATAL ERROR: abort'],134);assert.equal(view(id).failure.kind,'fatal');assert.equal(view(id).failure.exitCode,134)
  assert.ok(!JSON.stringify(view(id)).includes('NEVER'));env.hall={mainStatus:{state:'running'}};assert.equal(view().failure.kind,'oom')
})
