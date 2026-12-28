import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {pathToFileURL} from 'node:url'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {resolveDshInstall} from '../lib/paths.js'
import {installPeerClient, createPeerDispatcher} from '../lib/peer-control.js'
import {installMainOrchestratorTools} from '../lib/main-orchestrator-tools.js'
import {WorkspaceRegistry} from '../lib/registry.js'
import {SpaceHostManager} from '../lib/host-manager.js'
import {PEER_TOOLS} from '../lib/peer-policy.js'

function fixture(t){
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'peer-dispatch-'))
  const registry=new WorkspaceRegistry({mainHome}), hostManager=new SpaceHostManager({registry})
  const spaceId='ws-src', policy={mainHome,spaceId,getSpaceRecord:()=>registry.get(spaceId)}
  for(const id of [spaceId,'ws-dst']) registry.create({id,name:id,primaryDir:mainHome,ledger:{autoInit:false}})
  const desktop=path.join(mainHome,'profiles','desktop');fs.mkdirSync(desktop,{recursive:true})
  const state={role:false,approve:()=>true,pass:'rejected',prompts:0,hallPrompts:0}
  const exec={agent:{session:{header:{id:'session-test'}}},callId:'call-test'}
  const approval={request:async q=>{
    assert.equal(q.agent,exec.agent);assert.equal(q.callId,exec.callId)
    assert.equal(q.reason,q.displayReason.zh);assert.equal(q.reason,q.displayReason.en)
    if(q.toolName==='workspaces_app_settings') return state.pass
    assert.equal(q.toolName,'workspaces_update');assert.match(q.reason,/ws-dst/)
    state.prompts++;return await state.approve(q.reason)===true?'allowed-once':'rejected'
  }}
  const specs=new Map(),capture={register(s){specs.set(s.name,s);return ()=>specs.delete(s.name)}}
  const ctx={tools:capture,get:k=>k==='approval'?approval:undefined}
  const env={mainHome,registry,hostManager,ctx,config:{}}
  const direct=new Map(),main=installMainOrchestratorTools({...env,capture:{register:s=>{direct.set(s.name,s)}}})
  const hall=createPeerDispatcher({...env,verifySource:(id,body)=>id===spaceId && client.check(body)})
  const client=installPeerClient({ctx,policy,getRoles:()=>({getRolePolicy:()=>state.role}),transport:(_,request)=>{
    state.replay=()=>hall.dispatch({sourceId:spaceId,request,approve:async()=>{state.hallPrompts++;return false}})
    return state.replay()
  }})
  t.after(()=>{client.dispose();hall.dispose();main.dispose();safeRemoveDir(mainHome)})
  t.after(()=>assert.equal(state.hallPrompts,0))
  return {state,registry,specs,desktop,exec,client,direct,mainHome}
}

test('peer tools follow official schemas, local approval and cross-space scope are distinct',async t=>{
  const {specs,state,exec,direct,desktop}=fixture(t)
  assert.deepEqual(new Set(specs.keys()),new Set(PEER_TOOLS))
  const {installAnchor}=resolveDshInstall()
  const url=installAnchor && new URL('node_modules/@deepseek-ai/dsh-tools/lib/index.js',pathToFileURL(installAnchor))
  if(url && fs.existsSync(url)) {
    const dsh=await import(url.href)
    for(const s of specs.values()) { dsh.assertObjectJsonSchema(s.parameters,s.name);dsh.assertSupportedJsonSchema(s.parameters,s.name) }
  } else assert.notEqual(process.env.DSH_WS_REQUIRE_SCHEMA,'1')
  const args={action:'main_profile',spaceId:'main',profile:{kind:'mcp',name:'probe',action:'install',serverConfig:{command:'node',args:['--version']}}}
  const patch=path.join(desktop,'cordis.patch.yml'), run=input=>direct.get('workspaces_app_settings').execute(input,exec)
  assert.equal((await run(args)).ok,false);assert.equal(fs.existsSync(patch),false)
  state.pass='allowed-once';assert.equal((await run({...args,spaceId:'ws-dst'})).ok,false)
  assert.equal((await run({...args,confirmed:true})).ok,false);assert.equal(fs.existsSync(patch),false)
  assert.equal((await run(args)).ok,true);assert.ok(fs.existsSync(patch));assert.equal(state.prompts,0)
  const info=await specs.get('workspaces_list').execute({spaceId:'main'},exec)
  assert.equal(JSON.parse(info.data).mainTarget.automaticSync,false)
})

test('reject replay, bound role, role change and target change during human review',async t=>{
  const {state,registry,specs,exec}=fixture(t)
  const run=()=>specs.get('workspaces_update').execute({spaceId:'ws-dst',name:'Renamed',keepAlive:true},exec)
  const ordinary=await specs.get('workspaces_update').execute({spaceId:'ws-dst',name:'Original'},exec)
  assert.equal(ordinary.ok,true);assert.equal(registry.get('ws-dst').name,'Original');assert.equal(state.prompts,0)
  state.role=true;assert.equal((await run()).ok,false);assert.equal(state.prompts,0)
  state.role=false;state.approve=()=>{state.role=true;return true};assert.equal((await run()).ok,false)
  assert.equal(registry.get('ws-dst').name,'Original');assert.equal(registry.get('ws-dst').keepAlive,false);state.role=false
  state.approve=()=>{registry.update('ws-dst',{name:'Changed'});return true};assert.equal((await run()).ok,false)
  assert.equal(registry.get('ws-dst').name,'Changed');assert.equal(registry.get('ws-dst').keepAlive,false)
  state.approve=()=>true;assert.equal((await run()).ok,true);assert.equal(registry.get('ws-dst').name,'Renamed')
  assert.equal((await state.replay()).ok,false);assert.equal(state.prompts,3)
  assert.equal(registry.get('ws-dst').keepAlive,true)
})

test('main history is opt-in, private fields stay out of peer responses',async t=>{
  const {specs,exec,mainHome}=fixture(t), dir=path.join(mainHome,'sessions','test','session-main')
  fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(path.join(dir,'session.v4.jsonl'),JSON.stringify({type:'user/message',seq:13,data:{source:{kind:'user'},content:'hello token=synthetic_value'}}))
  const read=opts=>specs.get('workspaces_sessions').execute({action:'read',sessionId:'session-main',...opts},exec)
  assert.equal((await read({})).error,'NOT_FOUND')
  const r=await read({spaceId:'main'});assert.equal(r.ok,true);assert.match(r.text,/hello/);assert.doesNotMatch(JSON.stringify(r),/synthetic_value/)
})
