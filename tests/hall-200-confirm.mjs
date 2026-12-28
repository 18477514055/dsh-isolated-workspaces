import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {prepareMainProfile} from '../lib/main-profile.js'
import {nativeApproval,executeProfile,executeUpdateBatch} from '../lib/profile-control.js'
import {guardedExecution,markDelegated} from '../lib/access-control.js'
import {peerExtraPlan} from '../lib/peer-policy.js'

function fixture(t) {
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws200-confirm-'))
  t.after(()=>fs.rmSync(mainHome,{recursive:true,force:true}))
  const dir=path.join(mainHome,'profiles','desktop'), storage=path.join(mainHome,'plugin-data','dsh-isolated-workspaces')
  fs.mkdirSync(dir,{recursive:true});fs.mkdirSync(storage,{recursive:true})
  const file=path.join(dir,'cordis.patch.yml'), registry=path.join(storage,'registry.json'), pool=path.join(storage,'resource-center.json')
  const original='- id: locale\n  config: { preference: en }\n'
  fs.writeFileSync(file,original)
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({dsh:{profile:{bundles:[]}}}))
  const spaces={'ws-internal':{id:'ws-internal',allowedGroups:['mcp:probe']}}
  fs.writeFileSync(registry,JSON.stringify({spaces}))
  fs.writeFileSync(pool,JSON.stringify({version:1,entries:{'pool:mcp:linked':{kind:'mcp',id:'pool:mcp:linked',payload:{configRef:{rowId:'main:mcp:probe'}}}},bindings:{'pool:mcp:linked':{'ws-internal':{mode:'shared',enabled:true}}}}))
  const state={requests:[],pass:'allowed-once'}
  const exec={agent:{session:{header:{id:'s1'}}},callId:'call1'}
  const ctx={get:key=>key==='approval'?{request:async r=>{state.requests.push(r);state.review?.();return state.pass}}:undefined}
  const env={mainHome,ctx,registry:{get:id=>spaces[id],list:()=>Object.values(spaces)}}
  const profile={kind:'mcp',name:'probe',action:'install',serverConfig:{command:'node',args:['demo.mjs']}}
  const run=p=>{
    const args={spaceId:'main',action:'main_profile',profile:p}
    return guardedExecution({...env,tool:'workspaces_app_settings',sourceId:'main',sessionId:'s1',directMain:true,args,
      execute:()=>executeProfile(env,args,exec)})
  }
  return {mainHome,dir,file,registry,pool,original,state,exec,env,profile,run}
}

test('main display preferences need no extra prompt; exact MCP impact is reviewed once and backed up',async t=>{
  const {run,state,exec,profile,dir,file}=fixture(t)
  const local=await run({kind:'setting',name:'locale',action:'update',settingConfig:{preference:'zh'}})
  assert.equal(local.ok,true,local.error);assert.equal(state.requests.length,0)
  const before=fs.readFileSync(file,'utf8')
  state.review=()=>assert.equal(fs.readFileSync(file,'utf8'),before)
  const result=await run(profile)
  assert.equal(result.ok,true,result.error); assert.equal(state.requests.length,1)
  const review=state.requests[0]
  assert.equal(review.agent,exec.agent);assert.equal(review.callId,exec.callId)
  assert.match(review.reason,/Groups: 1/);assert.match(review.reason,/Bindings: 1/);assert.match(review.reason,/References: 1/)
  assert.doesNotMatch(review.reason,/ws-internal/)
  const receipt=JSON.parse(result.data)
  assert.match(receipt.revision,/^[a-f0-9]{64}$/);assert.ok(review.reason.includes(receipt.revision))
  assert.equal(fs.readFileSync(path.join(dir,receipt.backupId),'utf8'),before)
  assert.equal(receipt.needsReload,true)
})

test('invalid dependency metadata blocks before prompting; same-count edits while reviewing invalidate the plan',async t=>{
  const {run,profile,state,pool,registry,original,file}=fixture(t)
  state.review=()=>fs.writeFileSync(registry,JSON.stringify({spaces:{'ws-new':{allowedGroups:['mcp:probe']}}}))
  assert.equal((await run(profile)).ok,false);assert.equal(state.requests.length,1)
  fs.writeFileSync(pool,'{')
  assert.equal((await run(profile)).ok,false);assert.equal(state.requests.length,1)
  assert.equal(fs.readFileSync(file,'utf8'),original)
})

test('native approval requires a live identity, an exact one-use answer and unchanged session',async t=>{
  const {env,exec,state,run,profile,file,original,mainHome}=fixture(t)
  assert.equal(await nativeApproval(env.ctx,{},'review'),false)
  assert.equal(await nativeApproval(env.ctx,exec,'misleading\u202e'),false)
  assert.equal(state.requests.length,0)
  state.pass='allowed-always';assert.equal((await run(profile)).ok,false)
  state.pass='allowed-once';state.review=()=>{exec.agent.session.header.id='changed'}
  assert.equal((await run(profile)).ok,false)
  exec.agent.session.header.id='s1';state.review=()=>markDelegated(mainHome,'main','s1',{origin:{spaceId:'ws-internal',sessionId:'other'}})
  assert.equal((await run(profile)).ok,false)
  assert.equal(fs.readFileSync(file,'utf8'),original)
})

test('post-write dependency change rolls back exactly; a concurrent replacement is not overwritten',async t=>{
  const {env,profile,registry,file,original}=fixture(t)
  const ren=fs.renameSync
  for(const competing of [false,true]) {
    const plan=await prepareMainProfile(env,profile)
    let first=true
    const mock=t.mock.method(fs,'renameSync',(a,b)=>{
      ren(a,b)
      if(b===file && first) {
        first=false;fs.writeFileSync(registry,JSON.stringify({spaces:{},stamp:String(competing)}))
        if(competing) fs.writeFileSync(file,'[]\n')
      }
    })
    try { await assert.rejects(plan.apply(),competing?/Restore unverified/:/restored and verified/) } finally { mock.mock.restore() }
    assert.equal(fs.readFileSync(file,'utf8'),competing?'[]\n':original)
    await assert.rejects(plan.apply())
  }
})

function batch(t) {
  const f=fixture(t), calls=[], ids=['pool:plugin:one','pool:skill:two','pool:mcp:three']
  const item=id=>({ok:true,id,kind:id.split(':')[1],name:id.split(':')[2],current:'1.0.0',latest:'2.0.0',available:true,token:`ticket-${id}`,proof:`proof-${id}`})
  const key=token=>token.slice(7)
  f.env.installer={
    async previewManagedUpdate(id,ctx){assert.equal(ctx.sessionId,'s1');calls.push('preview:'+id);return item(id)},
    validateManagedUpdate({token}){const id=key(token);calls.push('validate:'+id);return {...item(id),...(id===f.state.changed?{latest:'3.0.0'}:{})}},
    async updateManaged({token}){const id=key(token);calls.push('apply:'+id);if(id===f.state.fail) throw Error('private');return {...item(id),deferred:id===ids[1]}},
  }
  f.env.center={internal:{references:id=>({ok:true,references:id===ids[2]?[]:[{spaceId:'private'}],hold:id===ids[1],busy:[],unknown:id===ids[1]?['private']:[]})}}
  return {...f,calls,ids,runBatch:()=>executeUpdateBatch(f.env,ids,f.exec)}
}

test('batch preflight, one review and validation barriers precede the first publish',async t=>{
  const {state,ids,calls,runBatch}=batch(t)
  state.review=()=>assert.deepEqual(calls,ids.map(id=>'preview:'+id))
  const result=await runBatch();assert.equal(result.ok,true,result.error)
  assert.equal(state.requests.length,1);const detail=state.requests[0].reason
  for(const word of ['ready','wait','reload',...ids]) assert.ok(detail.includes(word))
  assert.doesNotMatch(detail+result.data,/ticket-|proof-|private/)
  assert.deepEqual(calls,[...ids.map(id=>'preview:'+id),...ids.map(id=>'validate:'+id),...ids.flatMap(id=>['validate:'+id,'apply:'+id])])
  assert.deepEqual(JSON.parse(result.data).items.map(r=>r.status),['reload','waiting','updated'])
  assert.throws(()=>peerExtraPlan('workspaces_pool_install',{action:'batch_update',ids:[ids[0],ids[0]]},'ws-a'))
  assert.throws(()=>peerExtraPlan('workspaces_pool_install',{action:'batch_update',ids,confirmed:true},'ws-a'))
})

test('one changed version stops the entire batch before any writes; partial failures report only observed outcomes',async t=>{
  const {state,ids,calls,runBatch}=batch(t)
  state.changed=ids[2];assert.equal((await runBatch()).ok,false);assert.equal(calls.some(s=>s.startsWith('apply:')),false)
  state.changed=null;state.fail=ids[1]
  const result=await runBatch();assert.equal(result.ok,false)
  assert.deepEqual(JSON.parse(result.data).items.map(r=>r.status),['reload','unverified','not-started'])
  assert.equal(calls.includes('apply:'+ids[2]),false)
  assert.doesNotMatch(result.text,/private|ticket-|proof-/)
})
