import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import React from 'react'
import renderer from 'react-test-renderer'
import { TeamBoardStore } from '../lib/team-board.js'
import { createRoleLibrary } from '../lib/role-library.js'
import { policyOf, newPolicy } from '../lib/instance-policy.js'
import { handleSpaceDelegateRoute } from '../lib/space-delegate.js'
import { createModule } from '../lib/studio/teams.js'
import Panel from '../lib/studio/teams.client.js'

const ui = {source:'ui'}, ai = {source:'ai',sessionId:'origin'}
const work = (id,patch={}) => ({id, spaceId:'ws-a', instruction:'Check excerpts', ...patch})
const review = (id,spaceId) => work(id,{kind:'review',spaceId})
const plan = () => ({ material:'The source', steps:[review('a','ws-a'),review('b','ws-b'),
  work('c',{kind:'summary',instruction:'Synthesize',after:['a','b'],share:['b']})] })
const confirm = (r,action,props={}) => ({action,id:r.id,revision:r.revision,confirm:true,...props})

function fixture(t) {
  const mainHome = fs.mkdtempSync(path.join(os.tmpdir(),'ws-teams-'))
  t.after(()=>fs.rmSync(mainHome,{recursive:true,force:true}))
  const records = ['ws-a','ws-b','classic'].map(id=>({ id,name:id,experienceMode:id==='classic'?'classic':'studio',
    models:{defaultModel:'p/m',allowed:['p/m','q/m']}}))
  const registry = { get:id=>records.find(x=>x.id===id),list:()=>records }
  const board = new TeamBoardStore(mainHome), lib = createRoleLibrary({mainHome,registry})
  const role = lib.save({action:'save',revision:0,role:{name:'Editor',prompt:'Check the draft',modelPreference:'q/m'}}).role
  const calls = [], replies = new Map()
  const env = { mainHome, registry, teamBoard:board, hostManager:{getStatus:()=>({state:'running'})},
    isAdvanced:id=>!!registry.get(id) && !registry.get(id).archived,
    async callSpaceInternalDelegate({spaceId,subroute,body}) {
      calls.push({spaceId,subroute,body})
      if (subroute==='capabilities') {
        const rolesEnabled=policyOf(registry.get(spaceId)).features.roles
        return {ok:true,spaceId,supportsAgentTeams:true,models:['p/m','q/m'].map(key=>({key,reasoningEfforts:[{id:'high'}]})),
          rolesEnabled,roles:rolesEnabled?[{id:role.id,name:role.name,prompt:role.prompt,references:'private',supplement:spaceId+' notes'}]:[]}
      }
      if (subroute==='tool-gate') return {ok:true,groups:[{groupId:'builtin:core',tools:['read']}]}
      if (subroute==='status') return { ok:true,spaceId,sessionId:body.sessionId,status:'idle',reply:`result-${body.sessionId}`,
        recentMessages:[{text:'prior chat'}],...replies.get(body.sessionId) }
      assert.equal(subroute,'run')
      if (body.sessionId) return {ok:true,spaceId,sessionId:body.sessionId,afterSeq:10,createdNew:false}
      const [provider,model] = body.model.split('/')
      return {ok:true,spaceId,createdNew:true,sessionId:`sid-${calls.length}`,afterSeq:1,roleApplied:{roleId:body.roleId,version:role.version,temporary:true},
        modelApplied:{selected:{provider,model}}, controlsApplied:{permissionPreset:body.permissionPreset,teamMode:body.teamMode},toolGateApplied:{hiddenGroups:body.disabledToolGroups}}
    } }
  const mod = createModule(env), send = (a,c=ui)=>mod.dispatch(a,c), runs = ()=>calls.filter(c=>c.subroute==='run').map(c=>c.body)
  const propose = (steps,extra={})=>send({action:'propose',plan:{steps,...extra}})
  return {env,send,lib,board,role,records,calls,runs,replies,propose,mod}
}

test('independent role switch, archived targets, remote delegation settings and role visibility', async t=>{
  const {send,env,records,calls,board,role,propose} = fixture(t)
  assert.deepEqual((await send({})).spaces.map(s=>s.id),['ws-a','ws-b','classic'])
  await assert.rejects(send({},{}),/身份/)
  await assert.rejects(send({action:'catalog',spaceId:'ghost'}),/未归档/)
  board.updateSpaceSettings('ws-b',{mode:'custom',allowDelegation:false})
  await assert.rejects(propose(plan().steps,{material:'abc'}),/团队板/)
  records[0].archived = true
  await assert.rejects(propose([work('a')]),/未归档/)
  records[0].archived = false
  board.updateSpaceSettings('ws-b',{mode:'inherit'})
  assert.equal(calls.length,0)
  assert.deepEqual((await send({action:'catalog',spaceId:'classic'})).roles,[])
  const draft=await propose([work('a',{spaceId:'classic',roleId:role.id})])
  assert.match(draft.assignments[0].roleNotice,/无角色/)
  const running=await send(confirm(draft,'start'))
  assert.match(running.entries[0].note,/无角色/)
  assert.equal(Object.hasOwn(calls.find(x=>x.subroute==='run').body,'roleId'),false)
  records[2].instancePolicy=newPolicy({features:{roles:true}})
  const catalog=await send({action:'catalog',spaceId:'classic'})
  assert.equal(catalog.roles[0].id,role.id);assert.equal(catalog.roles[0].supplement,'classic notes')
  assert.doesNotMatch(JSON.stringify(catalog.roles),/private|ws-a notes/)
  await assert.rejects(propose([work('a',{roleId:'deleted-role',spaceId:'ws-b'})]),/不可用/)
  env.hostManager.getStatus=()=>({state:'sleeping'})
  await assert.rejects(propose([work('a')]),/启动/)
})

test('precise model identity, no role-based model, user before conditions, exact ordered fallback only',async t=>{
  const {records,propose,role,runs} = fixture(t)
  const assign = async (step,extra)=> (await propose([work('a',{roleId:role.id,...step})],extra)).assignments[0]
  assert.equal((await assign()).source,'space')
  const routes = [{when:'long',from:'p/m',to:'q/m',threshold:3}]
  const long = {material:'abcde'}
  assert.equal((await assign({routes,material:true},long)).selected,'q/m')
  assert.equal((await assign({routes,material:true,model:'p/m'},long)).selected,'p/m')
  for (const when of ['budget','offline','imageRef']) assert.equal((await assign({routes:[{...routes[0],when}],material:true},
    {...long,budget:3,offline:true,imageRef:true})).selected,'q/m')
  records[0].models.defaultModel = ''
  await assert.rejects(assign(),/默认模型/)
  records[0].models.allowed = ['q/m']
  await assert.rejects(assign({model:'p/m'}),/路由/)
  await assert.rejects(assign({model:'m'}),/provider/)
  await assert.rejects(assign({model:'q/m',reasoningEffort:'bad'}),/思考强度/)
  const res = await assign({model:'p/m',routes:['x/m','q/m'].map(to=>({when:'unavailable',from:'p/m',to}))})
  assert.equal(res.selected,'q/m');assert.equal(res.fallback,true);assert.equal(runs().length,0)
})

test('no sharing by dependency, no loops or oversubscription, blind review cannot consume inputs', async t=>{
  const {propose,calls} = fixture(t)
  const first = work('a'), second = work('b',{after:['a']})
  for (const [steps,params] of [ [[first,first]], [[first],{concurrency:5}], [[first,second],{maxDepth:1}],
    [[work('a',{after:['b']}),second]], [[first,work('b',{share:['a']})]], [[first,{...second,kind:'review'}]],
    [[review('a','ws-a')]], [[first,work('b',{kind:'summary'})]], [[first],{material:'password=abc'}] ]) {
    await assert.rejects(propose(steps,params))
  }
  assert.equal(calls.length,0)
})

test('AI proposal, UI confirmation, independent sessions, explicit anonymous synthesis, board CAS and owner-only release',async t=>{
  const {send,board,runs,role} = fixture(t)
  const input = plan(); input.steps[0].roleId = role.id
  const draft = await send({action:'propose',plan:input,sessionId:'x',source:'ui'},ai)
  await assert.rejects(send(confirm(draft,'start'),ai),/确认/)
  await assert.rejects(send({action:'get',id:draft.id},{...ai,sessionId:'other'}))
  assert.equal(board.listTasks().length,0)
  let r = await send(confirm(draft,'start'))
  assert.equal(r.active,2); assert.notEqual(r.entries[0].sessionId,r.entries[1].sessionId)
  assert.deepEqual(board.getTask(r.entries[2].taskId).blockedBy,r.entries.slice(0,2).map(e=>e.taskId))
  assert.equal(runs()[0].roleId,role.id)
  for (const body of runs()) {
    assert.ok(!body.sessionId && !body.forkFromSessionId && !body.contextBlocks)
    assert.equal(body.permissionPreset,'read-only'); assert.equal(body.teamMode,false)
    assert.ok(body.disabledToolGroups.includes('builtin:subagent')); assert.equal(body.saveModelAsDefault,false)
    assert.match(body.prompt,/The source/);assert.doesNotMatch(body.prompt,/ws-[ab]|Editor/)
  }
  await assert.rejects(send(confirm(r,'advance')),/并发/)
  r = await send({action:'refresh',id:r.id})
  assert.equal(r.done,2);assert.ok(r.entries[2].ready)
  assert.equal((await send({action:'get',id:r.id},ai)).entries[0].output,undefined)
  r = await send(confirm(r,'advance'))
  const prompt = runs()[2].prompt
  assert.ok(prompt.includes(r.entries[1].output) && !prompt.includes(r.entries[0].output))
  assert.doesNotMatch(prompt,/The source|prior chat|ws-[ab]|Editor/)
  r = await send({action:'refresh',id:r.id});assert.equal(r.done,3)
  assert.equal(board.listTasks({status:'completed'}).length,3)
  await send(confirm(r,'release'))
  const released = await send({action:'get',id:r.id},ai)
  assert.equal(released.entries[2].output,r.entries[2].output)
  assert.ok(!released.plan && !released.entries[2].sessionId)
})

test('running and input-required hold slots; status cursor remains anchored; no automated approval, no re-selection on steer', async t=>{
  const {send,runs,replies,propose,calls} = fixture(t)
  let r = await send(confirm(await propose([work('a'),work('b')],{concurrency:1}),'start'))
  const sessionId = r.entries[0].sessionId
  r = await send(confirm(r,'steer',{stepId:'a',message:'refine'}))
  assert.deepEqual(runs()[1],{mode:'async',sessionId,prompt:'refine',deliveryMode:'steer'})
  replies.set(sessionId,{status:'input-required',pendingInputDetails:[{type:'approval/request'}],afterSeq:100,reply:'intermediate'})
  r = await send({action:'refresh',id:r.id}); assert.equal(r.entries[0].state,'input')
  assert.ok(!r.entries[0].output);assert.equal(r.active,1)
  replies.clear();r = await send({action:'refresh',id:r.id})
  assert.deepEqual(calls.filter(x=>x.subroute==='status').map(x=>x.body.afterSeq),[10,10])
  assert.equal(r.done,1); assert.equal(runs().length,2)
  r = await send(confirm(r,'advance'));assert.equal(r.active,1)
  assert.ok(!calls.some(x=>x.subroute==='respond'))
})

test('policy and role revisions rechecked before send; board edits never overwritten', async t=>{
  const {lib,role,send,runs,board,records,propose} = fixture(t)
  const draft = await propose([work('a',{roleId:role.id})])
  lib.save({action:'override',spaceId:'ws-a',roleId:role.id,revision:1,patch:{prompt:'change'}})
  await assert.rejects(send(confirm(draft,'start')),/已改变/)
  assert.equal(runs().length,0); assert.equal(board.listTasks().length,0)
  let r = await send(confirm(await propose([work('a'),work('b',{after:['a']})]),'start'))
  const id = r.entries[0].taskId
  board.updateTask(id,{status:'blocked',resultSummary:'human'})
  r = await send({action:'refresh',id:r.id})
  assert.equal(board.getTask(id).resultSummary,'human');assert.ok(!r.entries[1].ready)
  records[0].instancePolicy=newPolicy({features:{roles:false}})
  assert.deepEqual((await send({action:'catalog',spaceId:'ws-a'})).roles,[])
  assert.equal((await send({action:'refresh',id:draft.id})).started,false)
  await send({action:'refresh',id:r.id})
  records[0].archived=true
  await assert.rejects(send({action:'refresh',id:r.id}))
  assert.equal(runs().length,1)
})

test('draft isolated from caller mutation; no duplicate start or credential-like output handed off', async t=>{
  const {send,runs,board,replies} = fixture(t)
  const input = plan(), draft = await send({action:'propose',plan:input})
  draft.plan.steps[0].instruction = input.material = 'mutated'
  const first = send(confirm(draft,'start'))
  await assert.rejects(send(confirm(draft,'start')),/更新/)
  let r = await first
  await assert.rejects(send(confirm(draft,'start')),/确认/)
  assert.doesNotMatch(runs()[0].prompt,/mutated/)
  replies.set(r.entries[1].sessionId,{reply:'password=fixture'})
  r = await send({action:'refresh',id:r.id})
  assert.equal(r.entries[1].state,'blocked'); assert.ok(!r.entries[2].ready)
  assert.doesNotMatch(JSON.stringify(board.listTasks()),/password|result-sid|The source/)
  assert.doesNotMatch(JSON.stringify(r),/password/)
  await assert.rejects(send(confirm(r,'advance')),/就绪/)
  assert.equal(runs().length,2)
})

test('refuse linked team storage and missing destination record before dispatch', async t=>{
  const {send,board,env} = fixture(t)
  const result = await handleSpaceDelegateRoute({route:'/internal/delegate/capabilities',method:'POST',body:{},policy:{getSpaceRecord:()=>null},ctx:{}})
  assert.equal(result.status,403);assert.equal(result.body.ok,false)
  board.createTask({subject:'fixture'})
  fs.linkSync(board.filePath,path.join(env.mainHome,'duplicate'))
  await assert.rejects(send({action:'list'}),/链接/)
})

test('unknown send is never retried; global cap includes existing team reservations', async t=>{
  const {send,env,board} = fixture(t)
  let sent=0
  const call = env.callSpaceInternalDelegate
  const mod = createModule({...env,callSpaceInternalDelegate:async opts=>{
    if (opts.subroute==='run') { sent++; throw Error('transport error') }
    return call(opts)
  }})
  const draft = await mod.dispatch({action:'propose',plan:{concurrency:4,steps:['a','b','c','d','e'].map(id=>work(id))}},ui)
  const r = await mod.dispatch(confirm(draft,'start'),ui)
  assert.equal(r.active,4); assert.equal(sent,4);assert.ok(r.entries.slice(0,4).every(e=>e.state==='uncertain'))
  await assert.rejects(mod.dispatch(confirm(r,'advance'),ui),/并发/)
  const other = await send({action:'propose',plan:plan()})
  await assert.rejects(send(confirm(other,'start')),/并发/)
  assert.equal(board.listTasks({status:'in_progress'}).length,4)
  assert.equal(sent,4);mod.dispose()
})

test('production transport and delegate route with fake fetch, controller and model catalog only', async t=>{
  const {env} = fixture(t);delete env.callSpaceInternalDelegate
  const id='ws-a', requests=[]
  env.hostManager.instances = new Map([[id,{origin:'http://mock.invalid',state:'running',mcpProxyToken:'test-only'}]])
  let selected
  const services = { llm:{listProviders:()=>['p'],listModels:()=>['m'],resolveModelInfo:()=>({provider:'p',id:'m'})},
    sessionController:{create:()=>({sessionId:'fake-id'}),state:()=>({state:{seq:requests.length,messages:requests.length?[{role:'assistant',text:'fake output',seq:1}]:[]}}),
      prompt:input=>requests.push(input)}, agents:{get:()=>({model:{select:x=>{selected=x},current:()=>selected}})},
    permissionPresets:{catalog:()=>[],setPreset:({preset})=>({currentValue:preset})} }
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    assert.equal(init.headers['x-workspace-token'],'test-only')
    const result = await handleSpaceDelegateRoute({route:new URL(url).pathname.replace('/dsh-isolated-workspaces',''),method:init.method,
      body:JSON.parse(init.body),policy:{spaceId:id,primaryDir:env.mainHome,getSpaceRecord:()=>env.registry.get(id)},ctx:{get:k=>services[k]},
      roles:{applyDefault:async()=>{throw Error('review must not select the default role')}},
      toolGate:{buildTriStateView:()=>({groups:[{groupId:'builtin:subagent',tools:['subagent']}]}),setL3ForSession:(_,v)=>v}})
    return Response.json(result.body,{status:result.status})
  })
  const mod = createModule(env), draft = await mod.dispatch({action:'propose',plan:{steps:[work('a')]}},ui)
  const r = await mod.dispatch(confirm(draft,'start'),ui)
  assert.equal(r.entries[0].state,'running');assert.equal(requests.length,1); assert.deepEqual(selected,{provider:'p',model:'m'})
  assert.equal((await mod.dispatch({action:'refresh',id:r.id},ui)).entries[0].output,'fake output')
})

test('React panel shows AI proposals, two-step UI confirmation, anonymized results, reveal and handoff',async t=>{
  const {send,runs} = fixture(t)
  const draft = await send({action:'propose',plan:plan()},ai)
  let tree
  const {act,create}=renderer
  await act(async()=>{tree=create(React.createElement(Panel,{React,h:React.createElement,api:a=>send(a),lang:'en'}))})
  const click = name=>act(async()=>{tree.root.findAllByType('button').find(b=>b.children[0]===name).props.onClick()})
  await act(async()=>{tree.root.findAllByType('select')[0].props.onChange({target:{value:draft.id}})})
  await click('Send first batch'); assert.equal(runs().length,0)
  await click('Confirm');assert.equal(runs().length,2)
  await click('Refresh status'); assert.match(JSON.stringify(tree.toJSON()),/result-sid/)
  assert.doesNotMatch(JSON.stringify(tree.toJSON()),/ws-b/)
  await act(async()=>{tree.root.findByProps({type:'checkbox'}).props.onChange({target:{checked:true}})})
  assert.match(JSON.stringify(tree.toJSON()),/ws-b/)
  await click('Send next batch'); await click('Confirm'); assert.equal(runs().length,3)
  tree.unmount()
})

test('manual form selects precise model and role, then dismisses without any run',async t=>{
  const {send,role,runs} = fixture(t)
  const {act,create}=renderer
  let tree
  await act(async()=>{tree=create(React.createElement(Panel,{React,h:React.createElement,api:a=>send(a),lang:'zh'}))})
  const set = (kind,n,value)=>act(async()=>{tree.root.findAllByType(kind)[n].props.onChange({target:{value}})})
  const click = name=>act(async()=>{tree.root.findAllByType('button').find(b=>b.children[0]===name).props.onClick()})
  await set('textarea',0,'材料')
  await set('select',1,'ws-a'); await set('select',2,role.id); await set('select',3,'q/m')
  await set('select',5,'ws-b');await set('textarea',1,'评审甲');await set('textarea',2,'评审乙')
  await click('核对分工')
  const result = await send({action:'get',id:(await send({})).runs[0].id})
  assert.equal(result.assignments[0].selected,'q/m');assert.equal(result.assignments[0].roleName,'Editor')
  await click('关闭提案');await click('确认');assert.equal((await send({})).runs.length,0)
  assert.equal(runs().length,0);tree.unmount()
})
