import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { EventEmitter } from 'node:events'
import { randomBytes } from 'node:crypto'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { hallRuntime, name } from '../lib/index.js'
import { startHall } from '../lib/hall/standalone.js'
import { createDesktop } from '../lib/hall/desktop.js'
import { saveHallSettings } from '../lib/hall/settings.js'
import { callPeer, controlMain } from '../lib/hall/link.js'

const request = {tool:'workspace_example',args:{value:'测试值'},sessionId:'session-a',requestId:'one'}
const detail = '目标：ws-b\n操作：修改测试项'
const freshToken = () => randomBytes(24).toString('hex')

// Real HTTP, discovery, authenticated envelopes, desktop approval and shutdown;
// no Electron, running Host, business handlers or installed profile required.
async function fixture(t, {dialog=true,handler=true}={}) {
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'dsh-peer-link-'))
  const saved = new Map(['DSH_HALL_TOKEN','DSH_WORKSPACES_CONTROL_SCOPE'].map(k=>[k,process.env[k]]))
  let desktop
  t.after(async()=>{
    try { await desktop?.close(true) } finally {
      for (const [k,v] of saved) if (v===undefined) delete process.env[k]; else process.env[k]=v
      safeRemoveDir(mainHome)
    }
  })
  saveHallSettings(mainHome,{startup:'main',revision:0})
  const id = 'ws-a', rec = {id,isolationOptions:{controlPlaneScope:'full'}}
  const inst = {spaceId:id,controlPlaneScope:'full',state:'running',safeMode:false,startedAt:1234,
    origin:'http://127.0.0.1:1234',pid:44,mcpProxyToken:freshToken()}
  process.env.DSH_HALL_TOKEN=inst.mcpProxyToken
  process.env.DSH_WORKSPACES_CONTROL_SCOPE='full'
  const hostManager={instances:new Map([[id,inst]]),online:true}
  const policy={spaceId:id,mainHome,safeMode:false,getSpaceRecord:()=>structuredClone(rec)}
  const f={rec,inst,policy,hostManager,prompts:[],calls:[],writes:0,decide:()=>({response:1})}
  const connect=async({registry})=>{
    registry.get=key=>key===id?rec:null
    registry.list=()=>[]
    return {hostManager,close(){},setMainProxyUrl(){}}
  }
  function apply(ctx,config) {
    if (handler) config[hallRuntime].peer=async({sourceId,request,approve})=>{
      f.calls.push({sourceId,request})
      if (f.fail) throw Error('private-stack-token')
      if (!await approve(f.detail ?? detail)) return {ok:false,error:'declined'}
      f.twice=await approve(detail)
      f.writes++
      return {ok:true,text:'done',data:{sourceId}}
    }
    return ctx.webServer.register({path:`/${name}`,auth:'required',handler:(_req,res)=>res.end()})
  }
  const native={mainHome, busy:()=>false,blocked:()=>!!f.blocked,mandatory:()=>false,locale:()=>'zh-CN',
    mainWindow(){},primary(){},facts:()=>({pid:33}),async start(){},relabel(){},onFocus(){},sessionEnd(){},
    dialog:dialog?{async showMessageBox(...args){f.prompts.push(args.at(-1));return f.decide()}}:{},
    ipcMain:{handle(){},removeHandler(){}},
    BrowserWindow:class extends EventEmitter {
      isDestroyed(){return false} isVisible(){return false} hide(){} destroy(){}
    },
  }
  desktop=createDesktop(native,async options=>f.hall=await startHall(options,connect,apply))
  await desktop.boot()
  f.send=(value=request)=>callPeer(policy,value)
  return f
}

test('peer: actual source, encrypted payload, one explicit approval per operation; old RPC unchanged',async t=>{
  const f=await fixture(t), original=globalThis.fetch
  let wire
  t.mock.method(globalThis,'fetch',(url,init)=>{wire=init;return original(url,init)})
  const spoof={...request,sourceId:'ws-fake',approve:true,userApproved:true}
  const result=await f.send(spoof)
  assert.deepEqual(result,{ok:true,text:'done',data:{sourceId:'ws-a'}})
  assert.deepEqual(f.calls,[{sourceId:'ws-a',request:spoof}])
  assert.equal(f.twice,false)
  assert.equal(f.prompts.length,1)
  const prompt=f.prompts[0]
  assert.match(prompt.message,/ws-a/);assert.doesNotMatch(prompt.message,/ws-fake/)
  assert.equal(prompt.detail,detail);assert.deepEqual(prompt.buttons,['拒绝','允许一次'])
  assert.equal(prompt.defaultId,0);assert.equal(prompt.cancelId,0)
  assert.ok(!wire.body.includes(f.inst.mcpProxyToken));assert.doesNotMatch(wire.body,/测试值|workspace_example|session-a/)
  const post=(route,options=wire)=>original(f.hall.origin+route,options)
  assert.equal((await post('/__peer')).status,403)
  assert.equal((await post('/__peer',{...wire,headers:{...wire.headers,origin:f.hall.origin}})).status,403)
  assert.ok(!(await post('/__main')).ok)
  assert.equal(f.writes,1);assert.equal(f.calls.length,1)
  f.decide=()=>({response:0})
  assert.equal((await f.send(spoof)).ok,false)
  assert.equal(f.writes,1);assert.equal(f.prompts.length,2)
  assert.equal((await controlMain(f.policy,'status')).state,'running')
  assert.ok(!(await post('/__peer')).ok)
})

test('peer: full 1 MiB UTF-8 request passes, one extra byte fails before dispatch',async t=>{
  const f=await fixture(t), body=structuredClone(request)
  body.args.value+='x'.repeat(1024*1024-Buffer.byteLength(JSON.stringify(body)))
  assert.equal((await f.send(body)).ok,true)
  assert.deepEqual(f.calls[0].request,body)
  body.args.value+='x'
  assert.match((await f.send(body)).error,/1 MiB/)
  assert.equal(f.writes,1)
})

test('peer: both endpoints require a live full-scope unsuspended launch',async t=>{
  const f=await fixture(t)
  for (const [obj,key,value] of [[f.policy,'safeMode',true],[f.policy,'controlPlaneScope','minimal'],[f.rec,'archived',true],
    [process.env,'DSH_WORKSPACES_CONTROL_SCOPE','minimal'],[f.rec.isolationOptions,'controlPlaneScope','minimal'],
    [f.inst,'controlPlaneScope','minimal'],[f.inst,'safeMode',true],[f.inst,'state','stopping'],
    [f.hostManager,'online',false],[process.env,'DSH_HALL_TOKEN',freshToken()]]) {
    const previous=obj[key];obj[key]=value
    assert.equal((await f.send()).ok,false,key)
    obj[key]=previous
  }
  assert.equal(f.prompts.length,0);assert.equal(f.calls.length,0)
  f.inst.state='keepalive';assert.equal((await f.send()).ok,true)
  delete f.rec.isolationOptions
  assert.equal((await f.send()).ok,true)
  delete f.inst.controlPlaneScope
  assert.equal((await f.send()).ok,false)
})

test('peer: prompt detail is bounded and never silently truncated; concurrent prompts are not pooled',async t=>{
  const f=await fixture(t)
  for (const value of ['\x00hidden','misleading\u202eabc',' ','文'.repeat(2049)]) {
    f.detail=value
    assert.equal((await f.send()).ok,false)
  }
  assert.equal(f.prompts.length,0)
  f.detail='文'.repeat(2048)
  let start, finish
  const opened=new Promise(resolve=>{start=resolve})
  const decision=new Promise(resolve=>{finish=resolve})
  f.decide=()=>{start();return decision}
  const first=f.send()
  await Promise.race([opened,first.then(()=>{throw Error('expected prompt')})])
  try { assert.equal((await f.send()).ok,false) } finally { finish({response:1}) }
  assert.equal((await first).ok,true);assert.equal(f.prompts.length,1)
  assert.equal(f.prompts[0].detail,f.detail);assert.equal(f.writes,1)
})

test('peer: approved but stale/restarted/downgraded source never dispatches',async t=>{
  const f=await fixture(t), launch=structuredClone(f.inst)
  for (const mutate of [()=>f.inst.startedAt++,()=>f.inst.pid++,()=>f.inst.mcpProxyToken=freshToken(),
    ()=>f.inst.safeMode=true,()=>f.inst.state='stopping',()=>f.rec.archived=true,
    ()=>f.inst.controlPlaneScope='minimal',()=>f.rec.isolationOptions.controlPlaneScope='minimal',
    ()=>f.hostManager.instances.set(f.rec.id,{...f.inst})]) {
    f.decide=()=>{mutate();return {response:1}}
    assert.match((await f.send()).error,/失效/)
    Object.assign(f.inst,launch);f.rec.archived=false;f.rec.isolationOptions.controlPlaneScope='full'
    f.hostManager.instances.set(f.rec.id,f.inst)
  }
  assert.equal(f.writes,0)
})

test('peer: no approval on exceptions, dismissal, update, or malformed native response; no internal error details',async t=>{
  const f=await fixture(t)
  for (const decide of [()=>{throw Error('private-stack-token')},()=>({response:'1'}),()=>null,
    ()=>({response:-1}),()=>{f.blocked=true;return {response:1}}]) {
    f.decide=decide
    const result=await f.send()
    assert.equal(result.ok,false);assert.doesNotMatch(result.error,/private-stack-token/)
  }
  f.fail=true
  assert.doesNotMatch((await f.send()).error,/private-stack-token/)
  assert.equal(f.writes,0)
})

for (const key of ['dialog','handler']) test(`peer: unavailable ${key} fails closed before dispatch`,async t=>{
  const f=await fixture(t,{[key]:false})
  assert.match((await f.send()).error,/审批通道/)
  assert.equal(f.calls.length,0);assert.equal(f.writes,0)
})
