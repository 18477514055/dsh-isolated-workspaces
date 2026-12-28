import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveDshInstall } from '../lib/paths.js'
import { markDelegated, runWithExecution } from '../lib/access-control.js'
import { installLabTools, consumeLabRequest, labRequestDigest } from '../lib/lab-tools.js'

const id='lab-1234567890abcdef', sessionId='11111111-2222-3333-4444-555555555555'
const hash='1'.repeat(64), snapshotId='snap-1234567890abcdef'
const lab={id,name:'test',state:'stopped',target:'clean',plugins:[],snapshots:[],host:{pid:42,private:'omitted'}}
const success={ok:true,lab,labs:[lab],entries:[],session:{sessionId,status:'idle',seq:1,lastEvent:null}}
const list={action:'list'}, start={action:'start',id}
const write={action:'write',id,path:'project/sample.js',text:'fixture content',expectedHash:'missing'}
const session={action:'session',id,sessionId,sessionAction:'status'}

function fixture(t,space=false) {
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'lab-tools-'))
  fs.mkdirSync(path.join(mainHome,'plugin-data','dsh-isolated-workspaces'),{recursive:true})
  const sourceId=space?'ws-src':'main', sid='session-source'
  const record={id:sourceId,isolationOptions:{controlPlaneScope:'full'},instancePolicy:{outbound:'manage'}}
  const policy=space ? {spaceId:sourceId,mainHome,controlPlaneScope:'full',safeMode:false,getSpaceRecord:()=>record} : undefined
  const agent={session:{id:sid,header:{id:sid}}}, controller=new AbortController()
  const exec={agent,sessionId:sid,callId:'lab-call',signal:controller.signal}
  const state={active:agent,role:null,pass:'allowed-once',reviews:[],calls:[],checks:[],off:0}
  const services={
    tools:{register(spec){state.spec=spec;return ()=>{state.off++}}},
    agents:{get:key=>key===sid ? state.active : null},
    approval:{request:async q=>{state.reviews.push(q);state.review?.();return state.pass}},
  }
  const dispose=installLabTools({ctx:{get:k=>services[k]},mainHome,policy,
    ...(space?{getRoles:()=>({getRolePolicy:()=>state.role})}:{}),
    dispatch:async (args,actor)=>{
      state.calls.push({args,actor})
      if (space) {
        const {sourceId,sessionId,requestId}=actor
        const proof={sourceId,sessionId,requestId,digest:labRequestDigest(args,actor)}
        state.proof=proof
        state.beforeCheck?.(proof)
        if (!state.skipCheck) state.checks.push(consumeLabRequest(proof))
      }
      state.after?.()
      return state.answer??success
    },
  })
  t.after(()=>{dispose();safeRemoveDir(mainHome)})
  const invoke=(input,call=exec)=>state.spec.execute(input,call)
  return {state,exec,services,controller,invoke,mainHome,sid,sourceId,policy,record,dispose}
}

test('standalone tool has an official object schema, no actor or window controls, and a working disposer',async t=>{
  const {state,invoke,dispose}=fixture(t), {spec}=state
  assert.equal(spec.name,'workspaces_lab')
  assert.equal(spec.parameters.additionalProperties,false)
  assert.deepEqual(spec.parameters.required,['action'])
  assert.equal(spec.parameters.properties.action.enum.includes('open'),false)
  for (const key of ['human','actor','requestId','sourceId','approved','cwd','permissionPreset']) assert.ok(!Object.hasOwn(spec.parameters.properties,key))
  const {installAnchor}=resolveDshInstall()
  const url=installAnchor && new URL('node_modules/@deepseek-ai/dsh-tools/lib/index.js',pathToFileURL(installAnchor))
  if (url && fs.existsSync(url)) {
    const api=await import(url.href)
    assert.throws(()=>api.assertSupportedJsonSchema({type:'array',items:{type:'invalid'}},'invalid'))
    api.assertObjectJsonSchema(spec.parameters,spec.name)
    api.assertSupportedJsonSchema(spec.parameters,spec.name)
    api.assertSupportedJsonSchema(spec.output.schema,spec.name+'.output')
  } else {
    assert.notEqual(process.env.DSH_WS_REQUIRE_SCHEMA,'1','Missing official dsh-tools schema validator')
    t.diagnostic('No local desktop validator; offline checks only')
  }
  const answer=await invoke(list)
  assert.equal(answer.ok,true)
  assert.equal(spec.output.render(list,answer)[0].text,answer.data)
  dispose();dispose();assert.equal(state.off,1)
  assert.equal((await invoke(list)).ok,false);assert.equal(state.calls.length,1)
})

test('direct DSH owner can create, customize, run and verify without an approval service',async t=>{
  const {state,services,sid,invoke}=fixture(t)
  delete services.approval
  for (const request of [list,{action:'inspect',id},{action:'report',id},{action:'compare',id},
    {action:'files',id,offset:200},{action:'read',id,path:'desktop/resources/app/file.js'},session]) {
    const response=await invoke(request)
    assert.equal(response.ok,true,JSON.stringify(request))
    assert.deepEqual(state.calls.at(-1).actor,{sourceId:'main',sessionId:sid,human:false})
  }
  assert.equal(state.reviews.length,0)
  for (const request of [{action:'create',name:'lab',target:'main',plugins:['@some/demo'],sessionBridge:true},
    start,{action:'stop',id},{action:'restart',id},{action:'verify',id},{action:'snapshot',id},
    {action:'restore',id,snapshotId,confirmed:true},{action:'archive',id,confirmed:true},write,
    {action:'remove',id,path:'project/sample.js',expectedHash:hash,confirmed:true},
    {action:'session',sessionAction:'create',id,model:'provider/example'},
    {...session,sessionAction:'send',prompt:'fixture content'},{...session,sessionAction:'abort'}]) {
    const before=state.reviews.length, count=state.calls.length
    const answer=await invoke(request)
    assert.equal(answer.ok,true,JSON.stringify(request))
    assert.equal(state.reviews.length,before);assert.equal(state.calls.length,count+1)
    assert.deepEqual(state.calls.at(-1).actor,{sourceId:'main',sessionId:sid,human:false})
    assert.deepEqual(state.calls.at(-1).args,request)
  }
})

test('invalid input fails before approval and dispatch, including impersonation and action smuggling',async t=>{
  const {state,invoke}=fixture(t)
  for (const input of [null,[],{action:'open',id},{action:'__proto__'},{action:'toString'},
    {...list,human:true},{...list,actor:{}},{...start,sessionAction:'status'},{...start,approved:true},
    {...start,sourceId:'main'},{...start,requestId:'other'},{...start,id:'../lab-test'},
    {action:'create',plugins:['demo']},{action:'create',target:'main',plugins:['../demo']},
    {action:'create',name:'a'.repeat(81)},{action:'create',sessionBridge:1},{action:'archive',id},
    {action:'restore',id,snapshotId,confirmed:false},{action:'files',id,offset:-1},
    {...write,expectedHash:''},{...write,path:'project/../original'},{...write,path:'project/sample\u202e.js'},
    {...write,text:'一'.repeat(350000)},{action:'remove',id,path:write.path,expectedHash:'missing',confirmed:true},
    {...session,sessionId:'x'},{...session,permissionPreset:'other'},{...session,prompt:'write'},
    {...session,sessionAction:'send',prompt:' '},{...session,sessionAction:'send',prompt:'a'.repeat(16001)}]) {
    assert.equal((await invoke(input)).ok,false)
  }
  assert.equal(state.reviews.length,0);assert.equal(state.calls.length,0)
})

test('ordinary live owner only: identity, origin, abort, nested execution and persisted delegation apply also to reads',async t=>{
  const {state,exec,invoke,mainHome,sourceId,sid}=fixture(t), header=exec.agent.session.header
  for (const call of [{},{...exec,callId:''},{...exec,sessionId:'wrong'},
    {...exec,source:{kind:'schedule'}},{...exec,signal:AbortSignal.abort()},
    {...exec,agent:structuredClone(exec.agent)}]) assert.equal((await invoke(list,call)).ok,false)
  for (const origin of ['subagent','schedule','scheduled','automation','delegated']) {
    header.origin=origin;assert.equal((await invoke(list)).ok,false)
  }
  delete header.origin;header.parentSessionId='other';assert.equal((await invoke(list)).ok,false)
  delete header.parentSessionId;header.id='other';assert.equal((await invoke(list)).ok,false)
  header.id=sid;assert.equal((await runWithExecution({delegated:true},()=>invoke(start))).ok,false)
  assert.ok(markDelegated(mainHome,sourceId,sid,{origin:{spaceId:'ws-other',sessionId:'sender'}}))
  assert.equal((await invoke(list)).ok,false);assert.equal(state.calls.length,0);assert.equal(state.reviews.length,0)
})

test('confirmed is not approval; no service, denial, broad grants and identity drift all fail closed',async t=>{
  const {state,services,invoke,controller}=fixture(t)
  const erase={action:'cleanup',cleanupMode:'delete',id,confirmed:true}
  for (const pass of ['rejected','allowed-always',true,null]) {
    state.pass=pass
    assert.equal((await invoke(erase)).ok,false)
    assert.match(state.reviews.at(-1).reason,/SHA-256: [a-f0-9]{64}$/)
  }
  state.pass='allowed-once';const approval=services.approval;delete services.approval
  assert.equal((await invoke(erase)).ok,false);services.approval=approval
  const active=state.active;state.review=()=>{state.active=structuredClone(active)}
  assert.equal((await invoke(erase)).ok,false);state.active=active
  state.review=()=>controller.abort();assert.equal((await invoke(erase)).ok,false)
  assert.equal(state.calls.length,0)
})

test('space must have full management, optional main privilege and no role; revocation in review prevents dispatch',async t=>{
  const {state,invoke,policy,record,sourceId}=fixture(t,true)
  const blocked=async()=>assert.equal((await invoke(list)).ok,false)
  policy.safeMode=true;await blocked();policy.safeMode=false
  policy.controlPlaneScope='minimal';await blocked();policy.controlPlaneScope='full'
  record.isolationOptions.controlPlaneScope='minimal';await blocked();record.isolationOptions.controlPlaneScope='full'
  record.archived=true;await blocked();record.archived=false
  record.instancePolicy.outbound='collab';await blocked();record.instancePolicy.outbound='manage'
  record.instancePolicy.outboundActions={spaces:false};await blocked()
  record.instancePolicy.outboundActions={main:false};state.role={id:'role'};await blocked();state.role=null
  for (const target of ['main','ws-other']) assert.equal((await invoke({action:'create',target})).ok,false)
  assert.equal(state.reviews.length,0);assert.equal(state.calls.length,0)
  assert.equal((await invoke({action:'create',target:sourceId,plugins:['demo']})).ok,true)
  assert.equal((await invoke({action:'create'})).ok,true)
  assert.equal(state.reviews.length,0)
  state.review=()=>{record.instancePolicy.outboundActions.spaces=false}
  assert.equal((await invoke({action:'cleanup',cleanupMode:'delete',id,confirmed:true})).ok,false);assert.equal(state.calls.length,2)
  record.instancePolicy.outboundActions={spaces:true,main:true}
  state.answer={ok:true,labs:[{...lab,target:'main'}]}
  state.after=()=>{record.instancePolicy.outboundActions.main=false}
  assert.equal((await invoke(list)).ok,false)
})

test('space callback commits exactly the reviewed copy, once; mismatches, stale calls and unchecked success fail',async t=>{
  const {state,invoke,sourceId,sid}=fixture(t,true)
  const request={...write}, replies=[]
  state.beforeCheck=p=>{
    request.text='mutated after dispatch'
    for (const key of ['digest','sessionId','sourceId','requestId']) replies.push(consumeLabRequest({...p,[key]:'invalid'}))
    replies.push(consumeLabRequest({...p,digest:labRequestDigest(request,p)}))
  }
  assert.equal((await invoke(request)).ok,true)
  assert.deepEqual(replies,[false,false,false,false,false]);assert.deepEqual(state.checks,[true])
  assert.equal(state.proof.sourceId,sourceId);assert.equal(state.proof.sessionId,sid)
  assert.equal(state.calls[0].actor.human,false);assert.deepEqual(state.calls[0].args,write)
  assert.equal(state.reviews.length,0);assert.equal(labRequestDigest(write,state.proof),state.proof.digest)
  assert.equal(consumeLabRequest(state.proof),false)
  state.beforeCheck=null;state.skipCheck=true
  assert.equal((await invoke(list)).ok,false);assert.equal(consumeLabRequest(state.proof),false)
  state.skipCheck=false;state.beforeCheck=()=>{state.role={id:'changed'}}
  assert.equal((await invoke(list)).ok,false);assert.deepEqual(state.checks,[true,false])
  state.role=null;assert.equal(consumeLabRequest(state.proof),false)
  state.beforeCheck=null;state.after=()=>{state.role={id:'changed'}}
  assert.equal((await invoke(list)).ok,false);assert.deepEqual(state.checks,[true,false,true])
})

test('only public data and bounded error codes enter the output; raw exceptions and handles stay private',async t=>{
  const {state,invoke}=fixture(t)
  state.answer={ok:true,lab,session:{...success.session,private:'omitted'},log:'omitted',token:'omitted'}
  const r=await invoke(session)
  assert.deepEqual(JSON.parse(r.data).session,success.session);assert.doesNotMatch(JSON.stringify(r),/omitted/)
  state.answer={ok:false,code:'LAB_FILE_CONFLICT',error:'omitted'}
  const conflict=await invoke(write)
  assert.match(conflict.error,/LAB_FILE_CONFLICT/);assert.doesNotMatch(JSON.stringify(conflict),/omitted/)
  state.after=()=>{throw Error('omitted')}
  const failed=await invoke(list)
  assert.equal(failed.ok,false);assert.doesNotMatch(JSON.stringify(failed),/omitted/)
})
