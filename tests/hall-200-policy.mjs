import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { newPolicy, policyOf, policyPatch } from '../lib/instance-policy.js'
import { evaluateAccess, guardedExecution, markDelegated, trustedMainExecution, listHandoffs } from '../lib/access-control.js'
import { installPeerClient, createPeerDispatcher } from '../lib/peer-control.js'
import { peerImpact, peerExtraPlan, peerResult } from '../lib/peer-policy.js'

function fixture(t) {
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws200-policy-'))
  t.after(()=>fs.rmSync(mainHome,{recursive:true,force:true}))
  const dir=path.join(mainHome,'plugin-data','dsh-isolated-workspaces')
  fs.mkdirSync(dir,{recursive:true})
  const spaces={}
  const put=(id,raw={},isolationMode='normal')=>{
    spaces[id]={id,name:id,isolationMode,instancePolicy:newPolicy(raw,isolationMode)}
    fs.writeFileSync(path.join(dir,'registry.json'),JSON.stringify({spaces}))
  }
  put('ws-a',{},'isolated');put('ws-b');put('ws-c')
  const registry={get:id=>spaces[id] || null,list:()=>Object.values(spaces)}
  const opts=(sourceId,tool,args,extra={})=>({registry,mainHome,sourceId,sessionId:'s1',tool,args,...extra})
  const check=(...a)=>evaluateAccess(opts(...a))
  return {mainHome,dir,spaces,put,registry,opts,check}
}
const ok=data=>({ok:true,text:'ok',data:JSON.stringify({ok:true,...data})})

test('normal and isolated defaults; unchanged legacy choices and companion intent',()=>{
  const normal=newPolicy(), isolated=newPolicy({},'isolated')
  assert.equal(normal.outbound,'manage'); assert.equal(normal.inbound,'open'); assert.equal(normal.showStatus,true)
  assert.deepEqual(isolated.outboundActions,normal.outboundActions)
  assert.equal(isolated.inbound,'hidden');assert.equal(isolated.showStatus,false)
  assert.deepEqual(isolated.inboundActions,{collab:false,settings:false})
  const old={id:'ws-old',isolationMode:'isolated',instancePolicy:{outbound:'collab',inbound:'open',features:{hub:'auto',ledger:'builtin',gate:'auto',preset:'builtin'}}}
  const p=policyOf(old)
  assert.equal(p.inboundOrigin,'legacy');assert.equal(p.inbound,'open');assert.equal(p.showStatus,true)
  assert.deepEqual(p.outboundActions,{collab:true,spaces:false,main:true,pool:true})
  assert.equal(p.features.hub,'external');assert.equal(p.features.ledger,'external');assert.equal(p.features.gate,'auto');assert.equal(p.features.preset,'builtin')
  assert.equal(policyOf({...old,instancePolicy:{...old.instancePolicy,inboundOrigin:'default'}}).inbound,'hidden')
  assert.equal(policyOf({...old,instancePolicy:{...old.instancePolicy,inboundOrigin:'manual'}}).inbound,'open')
  assert.equal(policyPatch({id:'main'},{features:{roles:true}}).instancePolicy.features.roles,false)
  assert.equal(policyOf({id:'ws-old',experienceMode:'studio'}).features.roles,true)
})

test('each tier resets only its own mask; toggles never resurrect disabled actions',()=>{
  const record={id:'ws-a',instancePolicy:newPolicy({outboundActions:{main:false},inbound:'protected',showStatus:false,features:{flows:true}})}
  const collab=policyPatch(record,{outbound:'collab'}).instancePolicy
  assert.deepEqual(collab.outboundActions,{main:true,pool:true,collab:true,spaces:false})
  assert.equal(collab.showStatus,false);assert.equal(collab.inbound,'protected');assert.equal(collab.features.flows,true)
  const b=policyPatch({...record,instancePolicy:collab},{inbound:'open'}).instancePolicy
  assert.deepEqual(b.inboundActions,{settings:true,collab:true});assert.equal(b.showStatus,false)
  assert.deepEqual(b.outboundActions,collab.outboundActions)
  const c=policyPatch(record,{outbound:'self',outboundActions:record.instancePolicy.outboundActions}).instancePolicy
  assert.ok(Object.values(c.outboundActions).every(v=>v===false))
  assert.equal(policyPatch(record,{features:{roles:true}}).instancePolicy.outboundActions.main,false)
  assert.equal(newPolicy({outbound:'typo',inbound:'typo'}).outboundActions.main,false)
})

test('all 8 management masks × 3 inbound tiers; collaboration is a single independent action',t=>{
  const {put,check}=fixture(t)
  for(let bits=0;bits<8;bits++) for(const inbound of ['hidden','protected','open']) {
    const actions={main:!!(bits&1),pool:!!(bits&2),spaces:!!(bits&4)}
    put('ws-a',{outboundActions:actions},'isolated');put('ws-b',{inbound})
    const allowed=(tool,args)=>check('ws-a',tool,args).allow
    assert.equal(allowed('workspaces_update',{spaceId:'ws-b',name:'X'}),actions.spaces && inbound==='open')
    assert.equal(allowed('workspaces_app_settings',{action:'main_profile',spaceId:'main',profile:{action:'update'}}),actions.main)
    assert.equal(allowed('workspaces_pool_install',{action:'remove',id:'pool:tool:demo'}),actions.pool)
    assert.equal(allowed('workspaces_resources',{action:'publish',id:'demo'}),actions.pool)
    assert.equal(allowed('workspaces_sessions',{action:'read',spaceId:'ws-b'}),inbound!=='hidden')
    for(const extra of [{},{sessionId:'existing'}]) assert.equal(allowed('workspaces_delegate',{spaceId:'ws-b',prompt:'test',...extra}),inbound!=='hidden')
    assert.equal(allowed('workspaces_delegate',{spaceId:'main',prompt:'test'}),false)
    assert.equal(check('ws-b','workspaces_sessions',{action:'read',spaceId:'ws-a'}).allow,false)
  }
  put('ws-a',{outboundActions:{collab:false}})
  assert.equal(check('ws-a','workspaces_delegate',{spaceId:'ws-b'}).allow,false)
  assert.equal(check('ws-a','workspaces_sessions',{action:'read',spaceId:'ws-b'}).allow,false)
  put('ws-a',{outbound:'self'})
  assert.equal(check('ws-a','workspaces_resources',{action:'bind',id:'pool:skill:demo',targetId:'self',mode:'independent'}).allow,true)
})

test('status visibility is independent of collaboration; revocation applies to in-flight responses',async t=>{
  const {put,opts,check}=fixture(t)
  put('ws-a',{inbound:'hidden',showStatus:true});put('ws-c',{inbound:'open',showStatus:false})
  const run=()=>guardedExecution({...opts('ws-b','workspaces_list',{}),execute:()=>ok({spaces:['ws-a','ws-c'].map(id=>({id,name:id,primaryDir:'private',runtime:{state:'running',pid:222},modelCount:3}))})})
  const [a,c]=JSON.parse((await run()).data).spaces
  assert.equal(a.runtime.state,'running'); assert.equal(a.runtime.pid,undefined); assert.equal(a.primaryDir,undefined)
  assert.equal(c.runtime,undefined);assert.equal(c.modelCount,undefined)
  assert.equal(check('ws-b','workspaces_sessions',{action:'read',spaceId:'ws-a'}).allow,false)
  assert.equal(check('ws-b','workspaces_sessions',{action:'read',spaceId:'ws-c'}).allow,true)
  const result=await guardedExecution({...opts('ws-b','workspaces_sessions',{spaceId:'ws-c',action:'read'}),execute(){put('ws-c',{inbound:'hidden'});return ok({spaceId:'ws-c',recentMessages:[{text:'private'}]})}})
  assert.equal(result.ok,false);assert.doesNotMatch(JSON.stringify(result),/private/)
})

test('main exception needs trusted direct evidence; delegation never inherits it or authorizes changes',async t=>{
  const {mainHome,opts,check,dir}=fixture(t)
  const args={spaceId:'ws-a',directMain:true,human:true,approved:true}
  assert.equal(check('main','workspaces_update',args).allow,false)
  assert.equal(check('ws-b','workspaces_update',args,{directMain:true}).allow,false)
  assert.equal(check('main','workspaces_update',args,{sessionId:undefined,directMain:true}).allow,false)
  assert.equal(check('main','workspaces_delegate',{spaceId:'ws-a',prompt:'test'},{directMain:true}).allow,true)
  let direct=false
  const result=await guardedExecution({...opts('main','workspaces_update',args,{directMain:true}),execute(){direct=trustedMainExecution();return ok({})}})
  assert.equal(result.ok,true);assert.equal(direct,true);assert.equal(trustedMainExecution(),false)
  const origin={spaceId:'main',sessionId:'root'}
  assert.ok(markDelegated(mainHome,'ws-b','s1',{origin}))
  assert.equal(check('ws-b','workspaces_sessions',{spaceId:'ws-a',action:'read'}).allow,false)
  assert.equal(check('ws-b','workspaces_pool_install',{action:'update',confirmed:true}).code,'DELEGATED_HANDOFF')
  assert.equal(listHandoffs(mainHome,{origin}).length,1)
  assert.equal(check('ws-b','workspaces_main_lifecycle',{action:'restart'}).code,'DELEGATED_HANDOFF')
  assert.equal(check('ws-b','workspaces_delegate_status',{action:'respond',userApproved:true}).code,'APPROVAL_FORBIDDEN')
  fs.writeFileSync(path.join(dir,'delegations-ws-b.json'),'{')
  assert.equal(check('ws-b','workspaces_delegate',{spaceId:'ws-c'}).allow,false)
  assert.equal(check('ws-b','workspaces_update',{spaceId:'self'}).allow,false)
})

test('originating host reviews one exact high-impact plan; no Hall double prompt, implicit approval or replay',async t=>{
  const {registry,mainHome,put}=fixture(t)
  const sourceId='ws-b', state={writes:0,requests:[],pass:'allowed-once',role:false}
  const spec={name:'workspaces_resources',parameters:{type:'object',properties:{}},execute(args){state.writes++;return ok(args)}}
  const ctx={tools:{register:()=>()=>{}},get:key=>key==='approval'?{request:async row=>{state.requests.push(row);state.change?.();return state.pass}}:undefined}
  const policy={spaceId:sourceId,mainHome,getSpaceRecord:()=>registry.get(sourceId)}
  const env={registry,mainHome,ctx,config:{},hostManager:{instances:new Map()},extraSpecs:[spec]}
  const dispatcher=createPeerDispatcher({...env,verifySource:(id,body)=>id===sourceId && client.check(body)})
  const client=installPeerClient({ctx,policy,getRoles:()=>({getRolePolicy:()=>state.role}),extraSpecs:[spec],transport:(_,request)=>{
    state.repeat=()=>dispatcher.dispatch({sourceId,request,approve:()=>assert.fail('second approval')})
    return state.repeat()
  }})
  t.after(()=>{client.dispose();dispatcher.dispose()})
  const exec={agent:{session:{header:{id:'s1'}}},callId:'test-id'}
  const run=(args={action:'publish',id:'ws-b:skill:demo',confirmed:true})=>client.invoke('workspaces_resources',args,exec)
  assert.equal((await run({action:'list'})).ok,true);assert.equal(state.requests.length,0)
  assert.equal((await run()).ok,true);assert.equal(state.requests.length,1);assert.equal(state.requests[0].agent,exec.agent)
  assert.match(state.requests[0].reason,/ws-b:skill:demo/);assert.equal((await state.repeat()).ok,false)
  assert.equal(state.writes,2);assert.equal(state.requests.length,1)
  state.pass='allowed-always';assert.equal((await run()).ok,false);assert.equal(state.writes,2)
  state.pass='allowed-once';state.change=()=>put(sourceId,{outboundActions:{pool:false}})
  assert.equal((await run()).ok,false);assert.equal(state.writes,2)
  assert.equal((await run()).ok,false);assert.equal(state.requests.length,3)
})

test('impact and public projections do not expose private metadata',()=>{
  assert.equal(peerImpact('workspaces_update',{spaceId:'ws-a',name:'Title'},true).level,'ordinary')
  assert.equal(peerImpact('workspaces_update',{spaceId:'ws-a',name:'Title',autoReload:true},true).confirm,true)
  assert.equal(peerImpact('workspaces_app_settings',{action:'main_profile',profile:{kind:'mcp',action:'update'}},true).confirm,true)
  const plan=peerExtraPlan('workspaces_pool_install',{action:'set_mcp_secrets',id:'pool:mcp:demo',envSecretHandles:{KEY:'sec_test12345'}},'ws-a')
  assert.doesNotMatch(plan.summary,/sec_test12345/)
  assert.throws(()=>peerExtraPlan('workspaces_pool_install',{action:'remove',approved:true},'ws-a'))
  const roles=[{id:'r',name:'Role',prompt:'Plan',supplement:'This workspace',overrides:{other:'private'}}]
  const project=enabled=>JSON.parse(peerResult('workspaces_sessions',ok({rolesEnabled:enabled,roles})).data)
  assert.equal(project(false).roles,undefined); assert.equal(project(true).roles[0].supplement,'This workspace')
  assert.equal(project(true).roles[0].overrides,undefined)
})

test('compiled policy editor is controlled, keyboard-native, bilingual and preserves unrelated changes',()=>{
  const code=fs.readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
  const begin=code.indexOf('function policyFieldsValue('), end=code.indexOf('function InstancePolicyPanel(',begin)
  assert.ok(begin>=0 && end>begin,'compiled PolicyFields fragment missing')
  for(const lang of [0,1]) {
    const h=(type,props,...children)=>({type,props:props || {},children:children.flat()})
    const {PolicyFields,policyFieldsValue}=vm.runInNewContext(code.slice(begin,end)+'\n;({PolicyFields,policyFieldsValue})',{h,roleText:(...choices)=>choices[lang],CompanionFields:()=>null})
    const start=newPolicy({},'isolated')
    assert.deepEqual(JSON.parse(JSON.stringify(policyFieldsValue(null,'isolated'))),start)
    let next
    const render=value=>PolicyFields({value,isolationMode:'isolated',onChange:p=>{next=p}})
    const nodes=node=>!node || typeof node!=='object'?[]:[node,...node.children.flatMap(nodes)]
    const tree=render(start);assert.equal(next,undefined)
    const find=(root,key,val)=>nodes(root).find(n=>n.props[key]===val)
    const toggle=find(tree,'data-policy-action','outbound-main')
    assert.equal(toggle.type,'input');toggle.props.onChange({target:{checked:false}})
    assert.equal(next.outboundActions.main,false);assert.equal(start.outboundActions.main,true)
    assert.ok(find(render(next),'data-customized','outbound'))
    const button=find(render(next),'data-value','protected')
    assert.equal(button.type,'button');button.props.onClick();assert.equal(next.inbound,'protected')
    assert.equal(next.showStatus,false);assert.equal(next.outboundActions.main,false)
    assert.equal(find(PolicyFields({main:true,value:start}),'data-feature','roles'),undefined)
  }
})
