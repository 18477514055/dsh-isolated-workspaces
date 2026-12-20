import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import test from 'node:test'
import {importCorePackage} from '../lib/paths.js'
import {createModule} from '../lib/studio/presets.js'
import React from 'react'
import renderer from 'react-test-renderer'
import Panel from '../lib/studio/presets.client.js'

const ui = { source:'ui', sessionId:'one' }
const basic = { name:'审稿', base:'standard', prompt:'请注明出处。', groups:{'builtin:shell':'off'}, tools:{grep:'lazy'}, skills:['review'] }
function temp(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-presets-'))
  t.after(() => fs.rmSync(home, { recursive:true, force:true }))
  return home
}
async function publish(mod, args = {recipe:basic}) {
  const {token,revision} = await mod.dispatch({action:'preview', ...args},ui)
  return mod.dispatch({action:'publish', revision, token, ...args},ui)
}

function setup(t, home = temp(t), advanced = true) {
  const events = new Map(), hooks = new Set(), roster = new Map([['standard',{id:'standard',plugins:[{name:'official'}]}]])
  const data = { advanced, denied:[], hidden:[], allowed:['*'], invalid:false, acquired:0, released:0 }
  const names = ['skill','read','grep','pwsh','workspace_inspect','mcp__db__fetch']
  const agents = ['one','two'].map(id=>({id,session:{id},ctx:{preset:'standard'},masks:new Set()}))
  const emit = (name,...args)=>[...(events.get(name)||[])].map(fn=>fn(...args))
  const tools = {
    names:()=>({known:new Set(names)}),
    getAll: agent=>names.filter(n=>![...(agent?.masks || [])].some(s=>s.includes(n))).map(name=>({name,description:'test',parameters:{type:'object'}})),
    guard(fn){hooks.add(fn);return ()=>hooks.delete(fn)},
    restrict(){throw Error('unexpected global restriction')},
  }
  for(const a of agents) a.ctx.tools={...tools,restrict({deny}){
    a.masks.add(deny);emit('tools/change');return ()=>{a.masks.delete(deny);emit('tools/change')}
  }}
  const reg = {
    list:async()=>[...roster.values()],resolve:async id=>roster.get(id),composedPreset:ctx=>ctx.preset,
    readDocument:async id=>({content:JSON.stringify(roster.get(id).plugins)}),
    acquireScope:async id=>{assert.ok(roster.has(id));data.acquired++;return {key:{},[Symbol.asyncDispose]:async()=>{data.released++}}},
    register:async item=>{assert.ok(!roster.has(item.id));roster.set(item.id,{...item,broken:data.invalid});return async()=>{roster.delete(item.id)}},
  }
  const env={ctx:{agentPresets:reg,tools,agents:{get:id=>agents.find(a=>a.id===id),list:()=>agents},
    skills:{list:async()=>[{name:'review'},{name:'unlisted'}]},
    on(key,cb){if(!events.has(key)) events.set(key,new Set());const set=events.get(key);set.add(cb);return ()=>set.delete(cb)}},
    isAdvanced:()=>data.advanced,spaceHome:home, getSpaceRecord:()=>({allowedGroups:data.allowed}),
    skillsGuard:{allows:n=>n==='review'}, toolGate:{computeDenySet:()=>new Set(data.denied),getL3ForSession:sid=>({hiddenTools:sid==='one'?data.hidden:[]})}}
  const mod=createModule(env)
  t.after(()=>mod.dispose())
  return {data,reg,roster,mod,agents,events,env,emit,hooks,names,visible:a=>tools.getAll(a).map(d=>d.name),
    select(a,id){a.ctx.preset=id;emit('agent-preset/selected',a.id,id)},
    guard(a,name,args){return [...hooks].map(fn=>fn({name,arguments:args,agent:a})).find(Boolean)},
    assemble:async a=>(await emit('system-prompt/assemble',{}, {scope:a},async()=>({contexts:[]}))[0])?.contexts || []}
}

test('presets isolate agents, keep L2/L3 and skill limits, refresh dynamic tools, release on classic',async t=>{
  const f=setup(t), [a,b]=f.agents
  f.data.allowed=['builtin:filesystem','builtin:shell','builtin:skills']
  const {id}=await publish(f.mod)
  assert.deepEqual(f.roster.get(id).plugins,[{name:'official'}]); f.select(a,id)
  assert.deepEqual(f.visible(a),['skill','read','workspace_inspect']);assert.deepEqual(f.visible(b),f.names)
  assert.match((await f.assemble(a))[0].text,/请注明出处。.*grep/s);assert.deepEqual(await f.assemble(b),[])
  assert.ok(f.guard(a,'skill',{name:'unlisted'}));assert.equal(f.guard(a,'skill',{name:'review'}),undefined)
  assert.equal(f.guard(a,'skill',{name:'dsh-workspace-guide'}),undefined)
  await assert.rejects(f.mod.dispatch({action:'load',names:['grep'],sessionId:'one'},{source:'ai',agent:b}))
  await assert.rejects(f.mod.dispatch({action:'load',names:['pwsh']},ui))
  assert.deepEqual((await f.mod.dispatch({action:'load',names:['grep']},{source:'ai',agent:a})).visible,['grep'])
  f.data.hidden=['grep'];f.emit('workspace/changed');assert.ok(!f.visible(a).includes('grep'))
  await assert.rejects(f.mod.dispatch({action:'load',names:['grep']},ui))
  f.names.push('bash');f.emit('tools/change');assert.ok(!f.visible(a).includes('bash'))
  f.emit('tools/result',{agent:a,name:'read'})
  const view=await f.mod.dispatch({action:'preview',id,recipe:basic},ui)
  assert.equal(view.tools.find(t=>t.name==='read').calls,1);assert.deepEqual(view.skills,['review'])
  assert.equal(view.tools.find(t=>t.name==='grep').reason,'session')
  f.select(a,'standard');assert.deepEqual(f.visible(a),f.names);f.select(a,id)
  f.data.advanced=false;await f.mod.syncMode();assert.deepEqual(f.visible(a),f.names);assert.equal(f.hooks.size,0)
  assert.ok(f.roster.has(id));assert.deepEqual(await f.assemble(a),[]);await assert.rejects(f.mod.dispatch({action:'list'}))
  f.data.advanced=true;await f.mod.syncMode();assert.equal(f.guard(a,'pwsh')!=null,true)
  await f.mod.dispose();assert.equal(f.roster.size,1);assert.equal(a.masks.size,0);assert.equal(f.hooks.size,0)
  assert.ok([...f.events.values()].every(s=>s.size===0))
})

test('budget pins, review fence, proposals, rollback, busy, restart, independent homes',async t=>{
  const home=temp(t), f=setup(t,home), other=setup(t)
  const draft={...basic,budget:1,pins:['read']}, args={action:'preview',recipe:draft}
  const view=await f.mod.dispatch(args,ui)
  assert.equal(view.overBudget,true);assert.equal(view.tools.find(t=>t.name==='read').mode,'resident')
  assert.equal(view.tools.find(t=>t.name==='skill').mode,'lazy')
  const save={...args,action:'publish',token:view.token,revision:view.revision}
  await assert.rejects(f.mod.dispatch(save,{source:'ai'}),/review required/)
  const {proposalId}=await f.mod.dispatch({...args,revision:0,action:'propose'},{source:'ai'})
  assert.equal(f.roster.size,1);await assert.rejects(f.mod.dispatch(save,ui),/conflict/)
  const {id}=await publish(f.mod,{recipe:draft,proposalId})
  assert.equal((await f.mod.dispatch({action:'read',id})).recipe.prompt,'')
  assert.equal((await f.mod.dispatch({action:'list'})).proposals.length,0)
  f.select(f.agents[0],id);f.agents[0].status='running'
  await assert.rejects(publish(f.mod,{id,recipe:basic}),/idle/);f.agents[0].status='idle'
  await publish(f.mod,{id,recipe:basic});assert.equal((await f.mod.dispatch({action:'read',id},ui)).recipe.budget,0)
  const rollback=await publish(f.mod,{id,version:1});assert.equal(rollback.version,3)
  assert.equal((await f.mod.dispatch({action:'read',id},ui)).recipe.budget,1)
  assert.equal((await other.mod.dispatch({action:'summary'})).count,0)
  await f.mod.dispose();const restored=setup(t,home,false);await restored.mod.ready
  assert.ok(restored.roster.has(id));assert.equal(restored.hooks.size,0)
  restored.data.advanced=true;await restored.mod.syncMode();assert.equal((await restored.mod.dispatch({action:'summary'})).registered,1)
  assert.ok(f.data.acquired>0);assert.equal(f.data.released,f.data.acquired)
})

test('failed activation, omitted token, secret, non-built-in and symlink fail closed',async t=>{
  const home=temp(t), f=setup(t,home);f.data.invalid=true
  await assert.rejects(publish(f.mod),/registration failed/);assert.equal(f.roster.size,1)
  assert.equal((await f.mod.dispatch({action:'summary'})).revision,0)
  await assert.rejects(f.mod.dispatch({action:'publish',recipe:basic,revision:0},ui),/Preview again/)
  for(const extra of [{base:'../../a'},{prompt:'password=example'},{tools:{constructor:'off'}},{tools:{read:'wrong'}}]){
    await assert.rejects(f.mod.dispatch({action:'propose',recipe:{...basic,...extra},revision:0}))
  }
  const outside=temp(t);fs.symlinkSync(outside,path.join(home,'studio'),process.platform==='win32'?'junction':'dir')
  await assert.rejects(f.mod.dispatch({action:'propose',recipe:basic,revision:0}),/Invalid preset path/)
  assert.deepEqual(fs.readdirSync(outside),[])
})

test('preview changes are fenced by base declaration and tool evidence; simultaneous updates never overwrite',async t=>{
  const f=setup(t),args={recipe:basic,revision:0}
  const review=await f.mod.dispatch({...args,action:'preview'},ui)
  const save={...args,action:'publish',token:review.token}
  f.names.push('newTool');await assert.rejects(f.mod.dispatch(save,ui),/Preview again/);f.names.pop()
  f.roster.get('standard').plugins.push({name:'persona',config:{includeRuntimeContext:false}})
  await assert.rejects(f.mod.dispatch(save,ui),/Preview again/);await assert.rejects(publish(f.mod),/disables runtime context/)
  f.roster.get('standard').plugins.pop()
  const results=await Promise.allSettled([f.mod.dispatch(save,ui),f.mod.dispatch(save,ui)])
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected'])
  assert.equal((await f.mod.dispatch({action:'summary'})).registered,1)
})

test('React UI publishes, edits, restores, and reviews AI drafts via module API',async t=>{
  const f=setup(t), {act,create}=renderer
  let view
  await act(async()=>{view=create(React.createElement(Panel,{React,h:React.createElement,api:a=>f.mod.dispatch(a,ui),lang:'en',sessionId:'one'}));await f.mod.ready})
  t.after(()=>act(async()=>view.unmount()))
  const change=(props,value)=>act(async()=>view.root.findByProps(props).props.onChange({target:{value}}))
  const click=label=>act(async()=>{
    const b=view.root.findAllByType('button').find(x=>x.children.includes(label));assert.ok(b,label);assert.equal(b.props.disabled,false);await b.props.onClick()
  })
  await change({name:'preset-name'},'Desk');await change({'aria-label':'grep'},'lazy')
  await click('Preview changes');await click('Publish')
  const {entries}=await f.mod.dispatch({action:'list'});assert.equal(entries[0].name,'Desk')
  await change({name:'preset-prompt'},'Draft');await click('Preview changes');await click('Publish')
  await change({'aria-label':'version'},'1');await click('Preview changes');await click('Restore as new version')
  assert.equal((await f.mod.dispatch({action:'read',id:entries[0].id},ui)).recipe.prompt,'')
  await f.mod.dispatch({action:'propose',recipe:basic,revision:3});await click('Reload');await click('Review draft')
  assert.equal(view.root.findByProps({name:'preset-prompt'}).props.value,basic.prompt)
})

// Opt in with an SDK installation anchor only. No desktop connection, model, workspace profile or session store.
const anchor = process.env.STUDIO_PRESET_TEST_ANCHOR
test('real Cordis registry: conditional declaration, native roster, mounted tool visibility and cleanup', {skip:!anchor}, async t => {
  const load = n => importCorePackage(anchor, '@deepseek-ai/'+n)
  const [{Context}, {Loader}, {AgentPresetRegistry}, {ToolsService}, native, {createScope}, {parseEntryYaml}] =
    await Promise.all(['cordis','cordis-plugin-loader','dsh-agent-preset-registry','dsh-tools','dsh-tool-registry-native','dsh-scope','cordis-plugin-include'].map(load))
  const ctx = new Context(), agents = new Map(), home = temp(t)
  ctx.provide('sessionProjections', { register:async () => ({stateOf:()=>null}) })
  ctx.provide('agents', { get: id => agents.get(id), list: () => [...agents.values()] })
  ctx.provide('systemPrompt', { tools() {} })
  await ctx.plugin(Loader, { baseUrl:pathToFileURL(anchor).href }).await()
  await ctx.plugin(ToolsService).await()
  await ctx.plugin(native).await()
  await ctx.plugin(AgentPresetRegistry, { default:'standard' }).await()
  try {
    const reg = ctx.agentPresets
    const tool = name => ({name, description:'test', parameters:{type:'object',properties:{}}, output:{schema:{type:'string'},render:()=>[]}, async execute(){ return 'ok' }})
    ctx.loader.builtins['studio-fixture'] = { inject:['tools'], apply(scope) { scope.tools.register(tool('pwsh')) } }
    const plugins = parseEntryYaml('- id: disabled-sample\n  name: fake-studio-missing\n  disabled: !!js "1 === 1"\n- id: sample\n  name: cordis:studio-fixture\n')
    const undo = await reg.register({id:'standard',plugins})
    assert.equal((await reg.resolve('standard')).broken,undefined)
    for (const name of ['read','grep']) ctx.tools.register(tool(name))
    assert.equal(ctx.tools.get('pwsh'),undefined)
    const env = {ctx, spaceHome:home, installAnchor:anchor, isAdvanced:()=>true}
    const mod = createModule(env)
    const {id} = await publish(mod)
    assert.match((await reg.readDocument(id)).content,/!!js/)
    assert.equal((await reg.remoteExportList()).presets.find(p => p.id === id)?.name,'审稿')
    const agent = { id:'one', session:{id:'one'} }, scope = createScope(ctx,agent)
    agent.ctx = scope.ctx; agents.set(agent.id, agent)
    await scope.ctx.fiber.await()
    await reg.mount(agent.ctx,id); ctx.emit('agent/created',{agent})
    const visible = () => ctx.tools.getAll(agent).map(d=>d.name).sort()
    assert.deepEqual(visible(),['read'])
    assert.ok(ctx.tools.checkGuards({agent,name:'pwsh'}))
    assert.ok(ctx.tools.checkGuards({agent,name:'skill',arguments:{name:'other'}}))
    assert.equal(ctx.tools.checkGuards({agent,name:'skill',arguments:{name:'review'}}),undefined)
    await mod.dispatch({action:'load',names:['grep']},{source:'ai',agent})
    assert.deepEqual(visible(),['grep','read'])
    await reg.recompose(agent.ctx,'standard')
    assert.deepEqual(visible(),['grep','pwsh','read'])
    await scope.dispose(); agents.clear(); await mod.dispose()
    assert.deepEqual((await reg.list()).map(p=>p.id),['standard'])
    const classic = createModule({...env,isAdvanced:()=>false});await classic.ready
    const cold = {id:'resumed',session:{id:'resumed'}}, resumed = createScope(ctx,cold)
    cold.ctx=resumed.ctx;await cold.ctx.fiber.await();await reg.mount(cold.ctx,id)
    assert.deepEqual(ctx.tools.getAll(cold).map(d=>d.name).sort(),['grep','pwsh','read'])
    assert.equal(ctx.tools.checkGuards({agent:cold,name:'pwsh'}),undefined)
    await resumed.dispose();await classic.dispose()
    await undo()
  } finally { await ctx.fiber.dispose() }
})
