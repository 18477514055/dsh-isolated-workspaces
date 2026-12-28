import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRoles, roleEvents } from '../lib/roles.js'
import { resolveWorkspaceEvent } from '../lib/events-center.js'
import { installContextEngine } from '../lib/context-engine.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { companionInventory } from '../lib/companion.js'
import { installWorkspaceManagementTools } from '../lib/workspace-tools.js'
import { handleSpaceDelegateRoute } from '../lib/space-delegate.js'
import { installToolGateBridge } from '../lib/tool-gate-bridge.js'

function setup(t) {
  const mainHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-roles-'))
  t.after(() => fs.rmSync(mainHome, { recursive: true, force: true }))
  const [a,b] = ['ws-aaaa1111','ws-bbbb2222'].map((id,i) => ({ id, name:id, primaryDir:mainHome, allowedGroups:[], allowedSkills:[],
    experienceMode:'studio',isolationMode:i?'isolated':'normal', models:{defaultModel:'one/X',allowed:['one/X','two/X','three/Y']} }))
  const dismissed = new Set()
  const registry = { get:id=>[a,b].find(r=>r.id===id), list:()=>[a,b], update(id,patch){Object.assign(this.get(id),patch)},
    getDismissedEventIds:()=>[...dismissed], dismissEvent:id=>dismissed.add(id) }
  const main = createRoles({ mainHome, registry })
  function space(record) {
    const policy = { spaceId:record.id, mainHome, spaceHome:resolveSpaceHome(mainHome,record.id), getSpaceRecord:()=>record,
      updateSpaceRecord:patch=>Object.assign(record,patch) }
    const agents = Object.fromEntries(['s1','s2'].map(k=>[k,{ session:{id:k}, status:'idle', preset:'minimal', model:{current(){return this.val}} }]))
    const svc = { get:id=>agents[id], turnBoundaryOf:()=>({openTurnStartSeq:null}) }
    const ctx = { get:name=>name==='agents'?svc:null }
    const presets = { async readSessionPresetState(id){return {current:agents[id]?.preset,defaultId:'standard',presets:[{id:'standard',name:'标准'}]}},
      async switchSessionPreset(id,p){if(p==='broken')return {ok:false,error:'broken'}; agents[id].preset=p;return {ok:true}} }
    const toolGate = {buildTriStateView:()=>({groups:[{groupId:'builtin:shell',connected:true,l3Enabled:true}]})}
    return { ...createRoles({ mainHome, policy, ctx, presets, toolGate }), agents, policy }
  }
  return {main,mainHome,registry,a,b,A:space(a),B:space(b),space}
}
const create = (main,ids,extra={})=>main.dispatch({action:'save',revision:0,role:{name:'编辑',prompt:'通用',spaceIds:ids,modelPreference:'two/X',presetId:'standard',...extra}})

test('one library, separate overrides and visible roles; stale writes fail and edits never leak', async t=>{
  const {main,A,B,a,b}=setup(t)
  const {roleId}=await create(main,[a.id,b.id])
  await A.dispatch({action:'override',revision:1,roleId,patch:{prompt:'only A'}})
  await assert.rejects(B.dispatch({action:'override',revision:1,roleId,patch:{prompt:'stale'}}),/刷新/)
  await assert.rejects(A.dispatch({action:'override',revision:2,spaceId:b.id,roleId,patch:{prompt:'invalid'}}),/其他空间/)
  await assert.rejects(A.dispatch({action:'save',revision:2,role:{id:roleId,name:'illegal'}}),/大厅/)
  await assert.rejects(A.dispatch({action:'save',revision:2,role:{name:'A2',prompt:'local'}}),/大厅/)
  await main.dispatch({action:'create',revision:2,role:{name:'A2',prompt:'local',allSpaces:false,spaceIds:[a.id]}})
  assert.equal((await A.dispatch()).roles.length,2)
  const data=await B.dispatch(); assert.equal(data.roles.length,1); assert(!JSON.stringify(data).includes('only A'))
  assert.equal((await A.dispatch({action:'preview',roleId})).role.supplement,'only A')
  assert.equal((await main.dispatch()).roles[0].prompt,'通用')
  await A.dispatch({action:'override',revision:3,roleId,patch:{}})
  assert.equal((await A.dispatch({action:'preview',roleId})).role.prompt,'通用')
  assert.equal((await A.dispatch({action:'preview',roleId})).role.supplement,'')
})
test('role import dry run retains suggestions only and cannot change scope, grants or revision',async t=>{
  const {main,A,a,b}=setup(t)
  const role={name:'Review',prompt:'Verify',skills:['unknown'],requiredGroups:['plugin:missing'],presetId:'other',modelPreference:'unknown/X'}
  await assert.rejects(A.dispatch({action:'check-import',role,spaceIds:[b.id]}),/大厅/)
  const {rows,prompt}=await main.dispatch({action:'check-import',role,spaceIds:[b.id]})
  assert.deepEqual(rows,[]);assert.match(prompt,/可选技能建议：unknown/);assert.doesNotMatch(prompt,/plugin:missing|other|unknown\/X/)
  assert.equal((await main.dispatch()).revision,0);assert.deepEqual(a.allowedGroups,[])
})
test('no model or preset changes, live versions, withdrawal, pause and restart',async t=>{
  const {main,A,B,a,b,space}=setup(t)
  const {roleId,role}=await create(main,[a.id,b.id])
  assert.equal(Object.hasOwn((await A.dispatch({action:'preview',roleId})).role,'modelPreference'),false)
  A.agents.s1.model.val={provider:'three',model:'Y'}
  await A.select('s1',roleId); await B.select('s1',roleId)
  const get=async()=> (await A.dispatch({action:'list',sessionId:'s1'})).session
  assert.deepEqual(A.agents.s1.model.val,{provider:'three',model:'Y'}); assert.equal(A.agents.s1.preset,'minimal')
  await B.select('s2',roleId,{fresh:true}); assert.equal(B.agents.s2.preset,'minimal')
  assert.equal((await get()).role.presetId,undefined)
  assert.equal(A.prompt('s2'),''); assert.match(space(a).prompt('session-s1'),/通用/)
  await main.dispatch({action:'save',revision:1,role:{...role,prompt:'updated'}})
  assert.equal((await get()).version,2);assert.match(A.prompt('s1'),/updated/)
  await A.dispatch({action:'enable',enabled:false,revision:2});assert.equal(A.prompt('s1'),'');assert.match(B.prompt('s1'),/updated/)
  await A.dispatch({action:'enable',enabled:true,revision:2});assert.match(A.prompt('s1'),/updated/)
  await main.dispatch({action:'assign',roleId,revision:2,spaceIds:[a.id]})
  assert.equal((await B.dispatch({sessionId:'s1'})).withdrawn,true)
  await assert.rejects(B.select('s2',roleId),/不可见/);assert.equal(B.prompt('s1'),'')
  A.agents.s1.status='running';await assert.rejects(A.select('s1',roleId),/忙碌/)
  A.agents.s1.status='idle';await A.select('s1',roleId);assert.match(A.prompt('s1'),/updated/);assert.equal(A.agents.s1.preset,'minimal')
  await A.select('s1','');assert.equal(A.prompt('s1'),'');assert.equal(A.getRolePolicy('s1'),null)
})
test('retired role requests, including old or forged approvals, cannot grant access',async t=>{
  const {main,A,a,mainHome,registry}=setup(t)
  const {roleId}=await create(main,[a.id],{requiredGroups:['builtin:shell','mcp:missing']})
  await A.select('s1',roleId);assert.doesNotMatch(A.prompt('s1'),/builtin:shell|mcp:missing/)
  await assert.rejects(A.dispatch({action:'request',sessionId:'s1'}),/不再要求资源/)
  const eventId=`role:${a.id}:legacy`
  const event={mainHome,registry,spaceId:a.id,eventId,actionId:'approve-role-groups',payload:{additions:['*']}}
  assert.equal(roleEvents(mainHome,a).length,0);assert.deepEqual(a.allowedGroups,[])
  await assert.rejects(resolveWorkspaceEvent(event),/审批中心/)
  for(const groups of [['*'],['builtin:shell'],[]]) await assert.rejects(resolveWorkspaceEvent({...event,fromApprovalCenter:true,payload:{groups}}),/不再申请/)
  assert.deepEqual(a.allowedGroups,[])
  await A.select('s1','');assert.deepEqual(roleEvents(mainHome,a),[])
})
test('real context engine includes role + per-session override, excludes another conversation',async t=>{
  const {main,A,a}=setup(t);const {roleId}=await create(main,[a.id]);await A.select('s1',roleId)
  const hooks = {}; const ctx={on(k,fn){hooks[k]=fn;return ()=>{}}}
  const engine=installContextEngine({...A.policy,primaryDir:a.primaryDir,ctx,getRolePrompt:A.prompt});t.after(()=>engine.dispose())
  engine.saveSessionContext('s1',{sessionPrompt:'manual'})
  const get=async id=>(await hooks['system-prompt/assemble']({contexts:[],sections:[]},{session:{id}})).contexts
  const list=await get('s1');assert(!list.some(c=>c.name==='dsh-workspaces:role'||c.text.includes('通用')));assert(list.some(c=>c.text==='manual'))
  const signal=new AbortController().signal
  const user=Object.freeze({id:'input',role:'user',source:{kind:'user'},content:[{type:'text',text:'test'}]})
  const prior=Object.freeze({id:'old',role:'assistant',content:[]})
  const step=await engine.handlePreStep({sessionId:'s1',signal,turn:1,messages:[user]})
  assert.deepEqual(step.messages,[user])
  const request=Object.freeze({sessionId:'s1',signal,messages:Object.freeze([prior,user])})
  const llm={stream(req){return hooks['llm/stream'].call(this,req,()=>req)}}
  const sent=llm.stream(request)
  assert.equal(sent.messages[0],prior);assert.match(sent.messages[1].content[0].text,/通用/);assert.equal(sent.messages[2],user)
  assert.deepEqual(request.messages,[prior,user]);assert.equal(llm.stream({...request,sessionId:'s2'}).messages,request.messages)
  assert.equal(llm.stream({...request,purpose:'title'}).messages,request.messages)
  assert(!(await get('s2')).some(c=>c.name==='dsh-workspaces:role'))
  assert(engine.previewContext('s1').blocks.some(b=>b.sourceId==='workspace:role'))
})
test('role catalog and local selection work without an installed external hub, without bootstrapping one',async t=>{
  const {mainHome,main,A,a}=setup(t)
  assert.equal(companionInventory(mainHome).hub.available,false)
  const {roleId}=await create(main,[a.id]);await A.select('s1',roleId)
  assert.match(A.prompt('s1'),/通用/)
  assert.equal(companionInventory(mainHome).hub.available,false)
  assert.equal(fs.existsSync(path.join(mainHome,'profiles')),false)
})

test('rc.4 role-bound management calls cannot write to the space, even with misleading session scope',async t=>{
  const {main,A,a}=setup(t);const {roleId}=await create(main,[a.id]);await A.select('s1',roleId)
  const tools=new Map(),ctx={get:k=>k==='tools'?{register:tool=>tools.set(tool.name,tool)}:undefined}
  const reg=installWorkspaceManagementTools({ctx,policy:A.policy,getRoles:()=>A,secretVault:{}});t.after(()=>reg.dispose())
  for (const [tool,args] of [['workspace_whitelist',{target:'plugins',action:'add'}],['workspace_context',{action:'set_space_prompt',scope:'session'}],['workspace_dirs',{action:'add'}]]) {
    const result=await tools.get(tool).execute(args,{agent:A.agents.s1})
    assert.match(result.error,/角色不能直接/)
  }
  await assert.rejects(A.dispatch({action:'select',sessionId:'s1',roleId,revision:0}),/重新预览/)
})

test('rc.4 remote question frames expose request data without exposing another session',async t=>{
  const {A}=setup(t);const request={questions:[{id:'ledger-first-turn'}]}
  const gateway={pendingRemoteEvents:new Map(['s1','s2'].map(id=>[id,{id,frame:{agentId:id,event:'user-questions/request',request}}]))}
  const ctrl={state:async()=>({pendingInput:['question'],seq:10})}
  const ctx={get:key=>({sessionController:ctrl,typertGateway:gateway})[key]}
  const response=await handleSpaceDelegateRoute({route:'/internal/delegate/status',method:'POST',body:{sessionId:'s1'},ctx,policy:A.policy})
  assert.equal(response.body.pendingInputDetails.length,1)
  assert.deepEqual(response.body.pendingInputDetails[0].payload,request)
})

test('rc.4 scoped agent events apply and release space tool restrictions',t=>{
  const {A,mainHome}=setup(t);const hooks={},denied=[]
  const ctx={get:key=>key==='tools'?{visible:()=>new Map([['Read',{}],['workspace_inspect',{}]])}:null,on:(key,fn)=>{hooks[key]=fn}}
  const gate=installToolGateBridge({ctx,mainHome,...A.policy});t.after(()=>gate.dispose())
  const agent={session:{id:'s1'},ctx:{get:()=>({restrict:({deny})=>{denied.push(...deny);return ()=>{denied.length=0}}})}}
  hooks['agent/created']({agent});assert.deepEqual(denied,['Read'])
  hooks['agent/disposed']({agent});assert.deepEqual(denied,[])
})
