import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRoles} from '../lib/roles.js'
import {handleSpaceDelegateRoute} from '../lib/space-delegate.js'
import {dispatchRoleTool} from '../lib/hall/role-tools.js'
import {resolveSpaceHome,workspacesDataRoot} from '../lib/paths.js'

function fixture(t) {
  const mainHome=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-hall-role-'))
  t.after(()=>fs.rmSync(mainHome,{recursive:true,force:true}))
  const rows=['ws-a','ws-b','ws-c','ws-d'].map((id,i)=>({id,name:id,experienceMode:i===2?'classic':'studio',
    allowedGroups:['builtin:core'],allowedSkills:['read'],models:{allowed:['p/model']},archived:i===3}))
  const [a,b,c,d]=rows, registry={list:()=>rows,get:id=>rows.find(x=>x.id===id)}
  const main=createRoles({mainHome,registry})
  const hooks=new Map(),agents=new Map(),called=[]
  const startup=async(id,header={},source='startup')=>{
    const agent={id,status:'idle',session:{id,header:{...header,id}},preset:header.agentPreset || 'standard',model:{current:()=>({provider:'p',model:'model'})}}
    agents.set(id,agent)
    await hooks.get('agent/created')?.({agent,source})
    return {sessionId:id}
  }
  const commands={
    async create(req){await Promise.resolve();return startup(req.id,{isSeeded:false,agentPreset:req.agentPreset || 'standard'})},
    async fork(req){await Promise.resolve();return startup(req.id,{isSeeded:true})},
  }
  const original=commands.fork
  const ctx={get:k=>({agents,sessionController:{commands}}[k]),on:(k,f)=>{hooks.set(k,f);return ()=>hooks.delete(k)}}
  const policy={spaceHome:resolveSpaceHome(mainHome,a.id),spaceId:a.id,getSpaceRecord:()=>a}
  const presets={readSessionPresetState:id=>({current:agents.get(id)?.preset,defaultId:'standard',presets:[{id:'minimal'},{id:'standard'}]}),
    switchSessionPreset:(id,p)=>{called.push([id,p]);agents.get(id).preset=p;return {ok:true}}}
  const local=createRoles({mainHome,policy,ctx,presets})
  t.after(()=>local.dispose())
  const ai=(action,rolePlan,revision)=>dispatchRoleTool({roles:main,action,args:{rolePlan,revision},caller:{source:'ai'}})
  return {mainHome,main,ai,a,b,c,d,local,agents,commands,startup,original,hooks,called,policy}
}

test('pre-upgrade schema, enriched wizard, partial assignment, permissions, list projection',async t=>{
  const {mainHome,main,a,b,c,d,ai,local}=fixture(t)
  const root=workspacesDataRoot(mainHome);fs.mkdirSync(root,{recursive:true})
  fs.writeFileSync(path.join(root,'personal-roles.json'),JSON.stringify({schema:1,revision:7,roles:[],disabled:[b.id]}))
  const r={name:'分析',description:'核验',behavior:'比较',expertise:'金融',outputStyle:'证据',examples:'案例',experience:'本体经验',references:'资料',
    reasoningEffort:'medium',budget:'1000',avatar:'研',method:'交叉验证',skills:['read','missing'],requiredGroups:['builtin:shell'],tools:['missing'],
    flows:['unavailable'],modelPreference:'unknown/model',routes:[{from:'unknown/model',to:'p/model'}],presetDraft:'附加指令',
    spaceIds:[a.id,b.id,c.id,d.id,'missing'],overrides:{[a.id]:{prompt:'仅甲'},[b.id]:{prompt:'仅乙'}}}
  const draft=await ai('draft',{role:r})
  assert.match(draft.prompt,/本体经验/);assert.match(draft.prompt,/交叉验证/);assert.equal((await main.dispatch()).revision,7)
  assert.equal(draft.recipe.base,'standard');assert.equal(draft.recipe.tools.missing,'resident');assert.equal(draft.recipe.prompt,r.presetDraft)
  const result=await ai('create',{role:r,defaultSpaceIds:[a.id,c.id]})
  assert.deepEqual(result.role.spaceIds,[a.id]);assert.equal(result.revision,8)
  for (const id of [a.id,b.id,c.id,d.id,'missing']) assert.ok(result.pending.some(x=>x.spaceId===id),id)
  assert.deepEqual(a.allowedGroups,['builtin:core']);assert.equal(c.experienceMode,'classic')
  const data=await local.dispatch()
  assert.equal(data.spaces[0].defaultRoleId,result.roleId);assert.equal(data.spaces.length,1)
  assert(!JSON.stringify(data).includes('仅乙'));assert(!data.teams && !data.drafts && !data.archivedRoles)
  await assert.rejects(local.dispatch({action:'save',role:{name:'非法'},team:{},revision:8}),/大厅/)
  await assert.rejects(local.dispatch({action:'archive',roleId:result.roleId,revision:8}),/大厅/)
  await assert.rejects(ai('assign',{roleId:result.roleId,spaceIds:[a.id]},7),/刷新/)
  await assert.rejects(ai('roster',{spaceId:c.id,defaultRoleId:result.roleId},8),/简洁/)
  assert.equal((await main.dispatch()).revision,8)
})

test('copy, assign, scoped roster order, defaults, archive/restore and pinned old versions',async t=>{
  const {a,b,ai,local,commands}=fixture(t)
  const original=await ai('create',{role:{name:'One',prompt:'old',spaceIds:[a.id],overrides:{[a.id]:{prompt:'override'}}},defaultSpaceIds:[a.id]})
  await commands.create({id:'bound'})
  const copy=await ai('copy',{roleId:original.roleId},1)
  assert.deepEqual(copy.role.spaceIds,[]);assert.deepEqual(copy.role.overrides,{})
  await ai('assign',{roleId:copy.roleId,spaceIds:[a.id,b.id]},2)
  await ai('roster',{spaceId:a.id,defaultRoleId:original.roleId,roleOrder:[copy.roleId,original.roleId]},3)
  assert.deepEqual((await local.dispatch()).roles.map(r=>r.id),[copy.roleId,original.roleId])
  await ai('archive',{roleId:original.roleId},4)
  const list=await local.dispatch({sessionId:'bound'})
  assert(list.session.withdrawn);assert.match(local.prompt('bound'),/override/);assert.equal(list.spaces[0].defaultRoleId,'')
  await commands.create({id:'empty'});assert.equal(local.prompt('empty'),'')
  await ai('restore',{roleId:original.roleId},5)
  assert.equal((await local.dispatch()).spaces[0].defaultRoleId,'')
  await ai('roster',{spaceId:a.id,defaultRoleId:original.roleId},6)
  await ai('assign',{roleId:original.roleId,spaceIds:[]},7)
  assert.equal((await local.dispatch()).spaces[0].defaultRoleId,'')
})

test('native startup, explicit no role and preset, overlapping delegation, resume, fork, pause, dispose',async t=>{
  const {a,ai,local,commands,agents,startup,original,hooks,called}=fixture(t)
  const {roleId}=await ai('create',{role:{name:'One',prompt:'v1',presetId:'minimal'},defaultSpaceIds:[a.id]})
  await Promise.all([commands.create({id:'one'}),commands.create({id:'manual',agentPreset:'standard'}),
    local.withoutAuto(()=>commands.create({id:'explicit'})),startup('resume',{},'resume'),startup('sub',{origin:'subagent'}),startup('unresolved',{isSeeded:true})])
  assert.deepEqual(called,[['one','minimal']]);assert.match(local.prompt('one'),/v1/);assert.match(local.prompt('manual'),/v1/)
  for(const id of ['resume','explicit','sub','unresolved']) assert.equal(local.prompt(id),'')
  await hooks.get('agent/created')({source:'startup',agent:agents.get('explicit')});assert.equal(local.prompt('explicit'),'')
  await local.select('explicit','');assert.equal(await local.applyDefault('explicit'),null)
  await ai('edit',{role:{id:roleId,prompt:'v2'}},1)
  await Promise.all([commands.fork({sessionId:'one',id:'two'}),commands.fork({sessionId:'explicit',id:'none'})])
  assert.match(local.prompt('two'),/v1/);assert.equal(local.prompt('none'),'')
  await commands.create({id:'new'});assert.match(local.prompt('new'),/v2/)
  a.experienceMode='classic';assert.equal(local.prompt('two'),'');assert.equal(local.getRolePolicy('one'),null)
  await commands.create({id:'simple'});await commands.fork({sessionId:'two',id:'paused'})
  assert.equal((await local.dispatch()).enabled,false)
  a.experienceMode='studio';assert.match(local.prompt('paused'),/v1/);assert.equal(local.prompt('simple'),'')
  local.dispose();assert.equal(commands.fork,original);assert.equal(hooks.size,0)
})

test('team plans validate graph, assignments and revisions; AI drafts cannot change the requested action',async t=>{
  const {main,ai,a,b}=fixture(t)
  const first=await ai('save-draft',{action:'create',templateId:'editor'})
  assert.equal((await main.dispatch()).roles.length,0)
  const member={id:'a',spaceId:a.id,roleId:'$new',duty:'检查',delegateTo:['b']}
  const team={name:'Team',leader:'a',members:[member,{...member,id:'b',spaceId:b.id,delegateTo:[]}],mode:'parallel',handoff:'facts',summary:'lead'}
  const made=await ai('create',{draftId:first.draftId,role:{spaceIds:[a.id,b.id]},team},1)
  assert.equal(made.team.members[1].roleId,made.roleId);assert.deepEqual((await main.dispatch()).drafts,[])
  const cycle=structuredClone(made.team);cycle.members[1].delegateTo=['a']
  await assert.rejects(ai('save-team',{team:cycle},2),/环/)
  await assert.rejects(ai('save-team',{team:{...made.team,leader:'x'}},2),/负责人/)
  await ai('save-team',{team:{...made.team,mode:'sequential'}},2)
  assert.equal((await main.dispatch()).teams[0].mode,'sequential')
  await ai('delete-team',{teamId:made.teamId},3)
  assert.deepEqual((await main.dispatch()).teams,[])
})

test('unsafe links and credential-like fields are rejected; interrupted default is visible',async t=>{
  const {mainHome,local,ai,a,policy,commands}=fixture(t)
  await assert.rejects(ai('create',{role:{name:'One',experience:'password: mock-value'}}),/凭据/)
  await ai('create',{role:{name:'One'},defaultSpaceIds:[a.id]})
  const other=path.join(mainHome,'redirected');fs.mkdirSync(other)
  fs.mkdirSync(policy.spaceHome,{recursive:true})
  const link=path.join(policy.spaceHome,'role-bindings')
  fs.symlinkSync(other,link,process.platform==='win32'?'junction':'dir')
  await commands.create({id:'test'})
  assert.deepEqual(fs.readdirSync(other),[])
  fs.unlinkSync(link)
  const info=await local.dispatch({sessionId:'test'})
  assert.match(info.roleNotice,/未完成/);assert.equal(info.session,null)
  assert.equal(info.revision,1)
})

test('delegation route suppresses native selection before explicit choices, skip and both fork paths',async t=>{
  const {local,commands,agents,policy,a,ai,called}=fixture(t)
  let sequence=0
  const sent=[]
  const ctx={agents,sessionController:{create:req=>commands.create({...req,id:`id${++sequence}`}),
    fork:req=>commands.fork({...req,id:`id${++sequence}`}),state:()=>({cursor:1}),prompt:({sessionId})=>sent.push(local.prompt(sessionId))}}
  const run=async (body,operation='run')=>{
    const result=await handleSpaceDelegateRoute({route:'/internal/delegate/'+operation,method:'POST',body:{mode:'async',prompt:'stub',...body},ctx,policy,roles:local})
    assert.equal(result.body.ok,true,result.body.error);return result.body
  }
  const {roleId}=await ai('create',{role:{name:'One',prompt:'v1',presetId:'minimal'},defaultSpaceIds:[a.id]})
  const original=await run({});assert.equal(original.roleApplied.roleId,roleId)
  await run({roleId:''});await run({skipDefaultRole:true})
  assert.deepEqual(called,[[original.sessionId,'minimal']]);assert.deepEqual(sent.slice(-2),['',''])
  await ai('create',{role:{name:'Two',prompt:'v2'},defaultSpaceIds:[a.id]})
  await run({sessionId:original.sessionId});assert.match(sent.at(-1),/v1/)
  await run({forkFromSessionId:original.sessionId});assert.match(sent.at(-1),/v1/)
  const branch=await run({action:'fork',sessionId:original.sessionId},'session-op')
  assert.match(local.prompt(branch.sessionId),/v1/)
  await run({});assert.match(sent.at(-1),/v2/)
})
