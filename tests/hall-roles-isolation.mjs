import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createRoles, roleEvents } from '../lib/roles.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { installModelGuard } from '../lib/model-guard.js'
import { installToolGateBridge } from '../lib/tool-gate-bridge.js'

async function fixture(t, extra = {}) {
  const mainHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hall-roles-'))
  const cwd = fs.mkdtempSync(path.join(mainHome,'work-'))
  fs.writeFileSync(path.join(cwd,'draft.md'),'untouched')
  const rec = {id:'ws-a', name:'A', experienceMode:'studio', isolationMode:'isolated', allowedGroups:['builtin:filesystem','builtin:skills'],
    allowedSkills:[], primaryDir:mainHome, models:{allowed:['p/editor','p/current']}}
  const other = {...rec, id:'ws-b'}
  const registry = {list:()=>[rec,other],get:id=>registry.list().find(r=>r.id===id)}
  const main = createRoles({mainHome,registry})
  const policy = {spaceId:rec.id,spaceHome:resolveSpaceHome(mainHome,rec.id),getSpaceRecord:()=>rec}
  const calls = [], agents = new Map(), bus = new EventEmitter()
  for (const id of ['old','blank','fresh','explicit']) {
    const session = {id,header:{id,cwd:mainHome},append(...args){calls.push(['append',...args])}}
    Object.defineProperty(session,'events',{get(){assert.fail('do not read session history')}})
    agents.set(id,{session,status:'idle',model:{current(){return this.value},select(model){calls.push([id,model]);this.value=model}}})
  }
  const tools = {visible:()=>new Map()}
  const workingDirectory = {get:session=>session.id==='old'?cwd:''}
  const ctx = {get:k=>({agents,tools,workingDirectory})[k],on(k,f){bus.on(k,f);return ()=>bus.off(k,f)}}
  const presets = {readSessionPresetState:()=>({current:'manual',defaultId:'standard'}),
    switchSessionPreset(id,preset){calls.push([id,preset]);return {ok:true}}}
  const toolGate = installToolGateBridge({ctx,mainHome,...policy})
  const space = createRoles({mainHome,ctx,policy,toolGate,presets})
  const guard = installModelGuard({ctx,...policy})
  t.after(()=>{guard.dispose();space.dispose();toolGate.dispose();fs.rmSync(mainHome,{recursive:true,force:true})})
  const created = await main.dispatch({action:'create',role:{name:'编辑',prompt:'保留口吻',presetId:'minimal',modelPreference:'p/editor',
    routes:[{from:'p/retired',to:'p/editor'}],requiredGroups:rec.allowedGroups,allSpaces:false,spaceIds:[rec.id],...extra}})
  const select = (roleId=created.roleId) => space.dispatch({action:'select',roleId,sessionId:'old',fresh:true})
  const current = async () => (await space.dispatch({sessionId:'old'})).session
  return {mainHome,cwd,main,space,agents,rec,calls,roleId:created.roleId,select,current,bus,tools,workingDirectory,policy,toolGate}
}

test('existing bindings are prompt-only, including reselect, pause, resume and removal; fresh choices still work',async t=>{
  const {space,select,current,calls,agents,bus,rec,cwd,roleId} = await fixture(t)
  const agent = agents.get('old'), config = structuredClone(rec)
  const run = () => bus.emit('agent/status',{agent,status:'running'})
  await select(); run()
  assert.equal((await current()).role.modelPreference,undefined);assert.equal(agent.model.value,undefined)
  assert.match(space.prompt('old'),/保留口吻/)
  assert.equal(space.prompt('blank'),'')
  agent.model.value = {provider:'p',model:'retired'}
  await select();run()
  assert.equal(agent.model.value.model,'retired');assert.equal((await current()).role.routes,undefined)
  assert.throws(()=>bus.emit('llm/stream',Object.freeze({sessionId:'old',...agent.model.value}),()=>assert.fail('should block')), /空间模型策略/)
  agent.model.value = {provider:'p',model:'current'}
  rec.instancePolicy={features:{roles:false}};run()
  assert.equal(space.prompt('old'),'')
  delete rec.instancePolicy;run()
  assert.match(space.prompt('old'),/保留口吻/)
  await select('');run()
  assert.equal(space.prompt('old'),'')
  assert.deepEqual(rec,config);assert.deepEqual(calls,[])
  assert.deepEqual(fs.readdirSync(cwd),['draft.md']);assert.equal(fs.readFileSync(path.join(cwd,'draft.md'),'utf8'),'untouched')
  await space.select('explicit',roleId,{fresh:true,agentPreset:'manual',model:'p/current'})
  assert.deepEqual(calls,[])
  await space.select('fresh',roleId,{fresh:true})
  assert.deepEqual(calls,[]);assert.match(space.prompt('fresh'),/保留口吻/)
})

test('empty builtin registration is not a disconnection; explicit L2/L3 remain authoritative, no empty approvals',async t=>{
  const {mainHome,space,select,current,rec,tools,toolGate,policy,agents} = await fixture(t)
  const request = () => space.dispatch({action:'request',sessionId:'old'})
  await select()
  assert.equal((await current()).role.requiredGroups,undefined)
  assert.doesNotMatch(space.prompt('old'),/role_request/)
  toolGate.setL3ForSession('old',{hiddenGroups:['builtin:skills']})
  assert.deepEqual(toolGate.buildTriStateView('old',agents.get('old')).l3.hiddenGroups,['builtin:skills'])
  assert.match(space.prompt('old'),/保留口吻/);await assert.rejects(request(),/不再要求资源/)
  toolGate.setL3ForSession('old',{reset:true});rec.allowedGroups=['builtin:skills']
  assert.match(space.prompt('old'),/保留口吻/)
  await assert.rejects(request(),/不再要求资源/)
  assert.equal(fs.existsSync(path.join(policy.spaceHome,'role-bindings','requests.json')),false)
  tools.visible=()=>{throw Error('no root')}
  tools.names=agent=>({known:new Set(agent===agents.get('old')?['Read']:[])})
  tools.getAll=()=>[{name:'Skill'},{name:'run_code'}]
  const tri = toolGate.buildTriStateView('old',agents.get('old'))
  assert.deepEqual(tri.groups.map(g=>g.groupId),['builtin:filesystem','builtin:skills'])
  assert.equal(tri.groups.find(g=>g.groupId==='builtin:filesystem').l2Allowed,false)
  assert.equal((await current()).additions,undefined)
  await assert.rejects(request(),/不再要求资源/)
  const file=path.join(policy.spaceHome,'role-bindings','requests.json')
  const book={schema:1,items:[{id:'role:ws-a:legacy',sessionId:'old',additions:['builtin:filesystem']},{sessionId:'../bad'},{additions:[]}]}
  fs.writeFileSync(file,JSON.stringify(book))
  assert.deepEqual(roleEvents(mainHome,rec),[]);assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),book)
  assert.deepEqual(rec.allowedGroups,['builtin:skills'])
  rec.allowedGroups=['builtin:*']
  assert.deepEqual(roleEvents(mainHome,rec),[])
  toolGate.setL3ForSession('old',{hiddenTools:['READ']})
  assert.ok(toolGate.buildTriStateView('old',agents.get('old')).l3.hiddenTools.some(n=>n.toLowerCase()==='read'))
  await assert.rejects(request(),/不再要求资源/)
})

test('missing MCP and tool do not affect selection; only named skill suggestions are exposed',async t=>{
  const {space,select,current} = await fixture(t,{requiredGroups:['mcp:missing'],skills:['unavailable'],tools:['unknown']})
  await select()
  assert.deepEqual((await current()).role.skills,['unavailable'])
  assert.match(space.prompt('old'),/可选技能建议：unavailable/);assert.doesNotMatch(space.prompt('old'),/role_request|mcp:missing|unknown/)
  await assert.rejects(space.dispatch({sessionId:'old',action:'request'}),/不再要求资源/)
})

test('the main library and the space agree on a mounted skill declaration without changing the allowlist',async t=>{
  const {main,space,roleId,policy,rec} = await fixture(t)
  const folder=path.join(policy.spaceHome,'skills','chinese-longnovel-skill')
  fs.mkdirSync(folder,{recursive:true})
  fs.writeFileSync(path.join(folder,'SKILL.md'),'---\nname: my-novel\ndescription: sample\n---\n')
  rec.allowedSkills=['chinese-longnovel-skill']
  const changed = await main.dispatch({action:'edit',revision:1,role:{id:roleId,skills:['my-novel']}})
  assert.deepEqual(changed.pending,[])
  const preview={action:'preview',spaceId:rec.id,roleId}
  assert.deepEqual((await main.dispatch(preview)).conflicts,[])
  assert.deepEqual((await space.dispatch(preview)).conflicts,[])
  assert.deepEqual(rec.allowedSkills,['chinese-longnovel-skill'])
  rec.allowedSkills=[]
  assert.deepEqual((await main.dispatch(preview)).role.skills,['my-novel'])
  assert.deepEqual((await space.dispatch(preview)).conflicts,[]);assert.deepEqual(rec.allowedSkills,[])
})

test('preferences follow live cwd and current terms only; cannot cross a binding, space, workspace or withdrawal',async t=>{
  const {main,space,roleId,select,cwd,mainHome,workingDirectory} = await fixture(t)
  const root = preferencePlan => main.dispatch({action:'preferences',roleId,preferencePlan})
  const local = (preferencePlan,extra={}) => space.dispatch({action:'preferences',sessionId:'old',preferencePlan,...extra})
  const entry={kind:'preference',text:'短句优先',spaceId:'ws-a',workspace:cwd,triggers:['润色']}
  await assert.rejects(local({op:'list'}),/当前会话角色/)
  await assert.rejects(root({op:'preview',spaceId:'ws-b'}),/不可用/)
  await assert.rejects(root({op:'save',revision:0,entry:{...entry,spaceId:'ws-b'}}),/不可用/)
  await select()
  await assert.rejects(local({op:'list'},{roleId:'other'}),/当前会话角色/)
  await assert.rejects(local({op:'save',revision:0,entry:{...entry,status:'confirmed'}}),/候选/)
  await assert.rejects(local({op:'preview',workspace:mainHome}),/工作区/)
  const proposed=await local({op:'save',revision:0,entry})
  assert.deepEqual(proposed.entries,[])
  const candidate=(await root({op:'list'})).entries[0];assert.equal(candidate.spaceId,'ws-a')
  assert.doesNotMatch(space.prompt('old','润色'),/短句优先/)
  await root({op:'save',revision:1,entry:{...candidate,status:'confirmed'}})
  assert.match(space.prompt('old','润色'),/短句优先/)
  assert.doesNotMatch(space.prompt('old'),/短句优先/)
  workingDirectory.get=()=>mainHome
  assert.doesNotMatch(space.prompt('old','润色'),/短句优先/)
  assert.equal((await local({op:'list'})).entries.length,0)
  workingDirectory.get=()=>cwd
  await main.dispatch({action:'assign',revision:1,roleId,spaceIds:[]})
  await assert.rejects(local({op:'list'}),/当前会话角色/)
  assert.doesNotMatch(space.prompt('old','润色'),/短句优先/)
  assert.equal(space.prompt('old'),'')
})
