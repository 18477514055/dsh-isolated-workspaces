import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { DEFAULT_GROUPS } from '../lib/group-policy.js'
import { createStudio } from '../lib/studio/runtime.js'
import { createModule as dashboard } from '../lib/studio/dashboard.js'
import { pack, plan, restore, rollback } from '../lib/studio/portable-archive.js'
import { portableRoot } from '../lib/studio/portable-guard.js'
import { profile, patch } from '../lib/studio/subscriptions-profile.js'
import { TeamBoardStore } from '../lib/team-board.js'

function home(t) {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'hall-parity-studio-'))
  t.after(()=>safeRemoveDir(tmp))
  const mainHome = path.join(tmp,'main'), primaryDir = path.join(tmp,'project')
  for (const p of [mainHome,primaryDir]) fs.mkdirSync(p)
  return {mainHome,primaryDir}
}
const sessionId = 'session-one', agent = {session:{id:sessionId,eventAt:()=>({type:'user/message',data:{source:{kind:'user'}}})},ctx:{}}
const ui = {source:'ui',sessionId}, ai = {source:'ai',sessionId,agent}
const flow = {name:'Sample',fields:[],nodes:[{id:'a',op:'value',params:{literal:'demo'}}]}
async function local(t) {
  const {mainHome:spaceHome,primaryDir} = home(t)
  const record = {id:'alpha',primaryDir,experienceMode:'studio',studioDisabled:[]}
  const policy = {isStudio:key=>record.experienceMode==='studio' && !record.studioDisabled.includes(key)}
  const calls = [], deny = new Set()
  const ctx = {agents:{get:id=>id===sessionId?agent:null},tools:{
    names:()=>({known:new Set(['web_search'])}),getAll:()=>[{name:'web_search'}],get:name=>({name}),
    execute:async ({calls:[call]})=>{
      calls.push(call.name)
      return {results:[{callId:call.id,result:{isError:false,value:{ok:true,events:[]}}}]}
    }},agentPresets:{acquireScope:async()=>({key:{},async [Symbol.asyncDispose](){}}),
      composedPreset:()=> 'standard',readDocument:async()=>({content:'[]'})}}
  const gate={computeDenySet:(sid,a)=>sid===sessionId && a===agent ? new Set(deny) : new Set(),
    buildTriStateView:(_sid,a)=>({groups:a===agent ? [{groupId:'plugin:search',tools:['web_search']}] : []})}
  const mod=createStudio({policy,ctx,toolGate:gate,spaceHome,spaceId:record.id,getSpaceRecord:()=>record})
  t.after(()=>mod.dispose()); await mod.ready
  return {record,mod,calls,deny,ctx,go:(key,args,who=ai)=>mod.dispatch(key,args,who)}
}

test('disabled child, classic parent and disposed workbench block dispatch and assets',async t=>{
  const {go,record,mod}=await local(t)
  const asset=key=>mod.serve({method:'GET'},{writeHead(){},end:()=>200},`/studio/${key}.mjs`,null,(_,code)=>code)
  for (const key of ['knowledge','presets','flows','dashboard']) {
    assert.ok((await go(key,{action:'describe'})).ok)
    record.studioDisabled=[key]
    await assert.rejects(go(key,{action:'describe'})); assert.equal(await asset(key),403)
    assert.equal(mod.module(key),undefined); record.studioDisabled=[]
  }
  record.studioDisabled=['flows']
  const panel=await go('dashboard',{action:'list'})
  assert.deepEqual(panel.unavailable,['flows']); assert.deepEqual(panel.flows,[])
  record.experienceMode='classic'; await assert.rejects(go('knowledge',{}))
  record.experienceMode='studio'; await mod.dispose(); assert.equal(await asset('dashboard'),403)
})

test('presets: pinned tools still inherit the concrete agent policy in preview',async t=>{
  const {go,deny}=await local(t); deny.add('web_search')
  const recipe={name:'Review',base:'standard',pins:['web_search']}
  const {tools:[item]}=await go('presets',{action:'preview',recipe})
  assert.equal(item.reason,'gate'); assert.equal(item.group,'plugin:search')
})

test('flows: scoped deny blocks execution and AI read-back after revocation',async t=>{
  const {go,calls,deny}=await local(t)
  const query={action:'trial',data:{...flow,nodes:[...flow.nodes,{id:'b',op:'search'}]}}
  deny.add('web_search')
  assert.equal((await go('flows',query)).run.status,'failed'); assert.deepEqual(calls,[])
  deny.clear(); const {run}=await go('flows',query); assert.equal(run.status,'done')
  deny.add('web_search'); await assert.rejects(go('flows',{action:'read',id:run.id,node:'b'}))
  assert.deepEqual(calls,['web_search'])
})

test('flows: unbound main callers cannot share an empty session history',async t=>{
  const {go}=await local(t)
  const unbound={source:'ai'}
  await assert.rejects(go('flows',{action:'trial',data:flow,sessionId,source:'ui'},unbound))
  assert.deepEqual((await go('flows',{action:'list'},unbound)).runs,[])
  assert.ok((await go('flows',{action:'preview',data:flow},unbound)).ok)
})

test('flows: a search revoked while in flight cannot feed a later step or the caller',async t=>{
  const {go,ctx,deny}=await local(t)
  ctx.tools.execute=async ({calls:[call]})=>{
    deny.add(call.name)
    return {results:[{callId:call.id,result:{isError:false,value:'revoked-output'}}]}
  }
  const data={...flow,nodes:[...flow.nodes,{id:'b',op:'search'},{id:'c',op:'value'}]}
  const {run}=await go('flows',{action:'trial',data})
  assert.equal(run.status,'failed');assert.equal(run.cursor,1);assert.doesNotMatch(JSON.stringify(run),/revoked-output/)
})

test('knowledge: no ledger execution for agent-only denial',async t=>{
  const {go,calls,deny}=await local(t); deny.add('ledger_recall')
  const request={action:'recall',from:1,to:1}
  await assert.rejects(go('knowledge',request),/Ledger tool unavailable/); assert.deepEqual(calls,[])
  deny.clear(); assert.deepEqual((await go('knowledge',request)).events,[])
})

test('knowledge: disabled scheduler and removed bindings do not consult saved sources in preview',async t=>{
  const {go,record}=await local(t)
  fs.writeFileSync(path.join(record.primaryDir,'index.md'),'hello world')
  const {config}=await go('knowledge',{},ui); config.references=[{path:'index.md',keyword:'hello'}];config.budget.knowledge=256
  await go('knowledge',{action:'save',config,revision:0},ui)
  const check=async patch=>(await go('knowledge',{action:'preview',query:'hello',...patch},ui)).view.matches
  assert.equal(await check(),0)
  config.enabled=true;await go('knowledge',{action:'save',config,revision:1},ui)
  assert.equal(await check(),1); assert.equal(await check({config:{...config,references:[]}}),0)
})

test('dashboard: discard a submodule response after disable, preserve the remaining panels',async t=>{
  const {mainHome}=home(t)
  const children={flows:{dispatch:async()=>{delete children.flows;return {ok:true,flows:[{id:'stale'}]}}},
    knowledge:{dispatch:async()=>({ok:true,enabled:true})},presets:{dispatch:async()=>({ok:true,count:1})}}
  const mod=dashboard({spaceHome:mainHome,spaceId:'alpha',module:k=>children[k],isAdvanced:()=>true})
  const result=await mod.dispatch({action:'list'},ui)
  assert.deepEqual(result.flows,[]);assert.deepEqual(result.unavailable,['flows']);assert.equal(result.presets.count,1)
})

test('teams: cancelled caller never posts a proposal to the hall bridge',async t=>{
  let sent=0
  const studio=createStudio({externalOwner:true,bridge:async()=>{sent++;return {ok:true}}}); t.after(()=>studio.dispose())
  await assert.rejects(studio.dispatch('teams',{action:'propose'},{...ai,signal:AbortSignal.abort()}),{name:'AbortError'})
  assert.equal(sent,0)
})

test('teams: a partial L3 receipt stays uncertain, never forwards a result',async t=>{
  const {createModule:teams}=await import('../lib/studio/teams.js')
  const {mainHome}=home(t),record={id:'alpha',name:'A',experienceMode:'classic',models:{defaultModel:'p/m'}}
  const board=new TeamBoardStore(mainHome)
  const mod=teams({mainHome,teamBoard:board,registry:{get:()=>record},hostManager:{getStatus:()=>({state:'running'})},isAdvanced:()=>true,
    callSpaceInternalDelegate:async({subroute})=>{
      if (subroute==='capabilities') return {ok:true,models:[{key:'p/m'}]}
      if (subroute==='tool-gate') return {ok:true,groups:[{groupId:'plugin:search',tools:['web_search']}]}
      assert.equal(subroute,'run')
      return {ok:true,createdNew:true,sessionId:'step',afterSeq:0,modelApplied:{selected:'p/m'},
        controlsApplied:{permissionPreset:'read-only'},toolGateApplied:{hiddenGroups:['builtin:subagent'],hiddenTools:[]}}
    }})
  const draft=await mod.dispatch({action:'propose',plan:{steps:[{id:'a',spaceId:'alpha',instruction:'Review'}]}},ai)
  const started=await mod.dispatch({action:'start',id:draft.id,revision:draft.revision,confirm:true},ui)
  assert.equal(started.entries[0].state,'uncertain');assert.equal(started.active,1)
  await assert.rejects(mod.dispatch({action:'release',id:draft.id,revision:started.revision,confirm:true},ui))
})

test('subscriptions: disabled parent row is rejected; copy and undo preserve unrelated settings',()=>{
  const before='- id: locale\n  disabled: true\n  config: {preference: en}\n- id: ui-theme\n  config: {mode: light, other: 12}\n'
  const source=profile(before)
  assert.ok(source.rejected.has('locale.preference'))
  assert.throws(()=>patch(source,new Map([['locale.preference','fr']])))
  const changed=patch(source,new Map([['ui-theme.mode','dark']]))
  assert.equal(patch(profile(changed),new Map([['ui-theme.mode','light']])),before.replace('light','"light"'))
})

test('portable: default group wildcard and unconstrained default model round-trip as inert text only',t=>{
  const {mainHome,primaryDir}=home(t)
  const space={id:'alpha',primaryDir,allowedGroups:[...DEFAULT_GROUPS,'deny:plugin:excluded','mcp:*','builtin:*'],
    allowedSkills:['*'],models:{allowed:[],defaultModel:'p/m'}}
  const sections=['config'], archive=pack(mainHome,space,{sections}), original=JSON.parse(archive.entries[0].body)
  assert.deepEqual(original.groups,space.allowedGroups); assert.equal(original.defaultModel,'p/m')
  const root=portableRoot(mainHome,space.id), proposal=plan(mainHome,space,archive,sections,0)
  const saved=restore(root,proposal);assert.equal(fs.existsSync(saved.dir),true)
  rollback(mainHome,space,root,saved.id,true);assert.equal(fs.existsSync(saved.dir),false)
  for (const invalid of [{allowedGroups:['plugin:foo*']},{plugins:['*']},{models:{allowed:['p/x'],defaultModel:'p/m'}},
    {models:{allowed:[],defaultModel:'../bad'}}]) assert.throws(()=>pack(mainHome,{...space,...invalid},{sections}))
})
