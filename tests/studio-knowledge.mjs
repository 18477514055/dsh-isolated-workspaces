import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { installContextEngine } from '../lib/context-engine.js'
import { createModule } from '../lib/studio/knowledge.js'
import React from 'react'
import { create, act } from 'react-test-renderer'
import Panel from '../lib/studio/knowledge.client.js'

const block = (id,text=id)=>({id,text,enabled:true})
function rig(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'ws-knowledge-'))
  const root = path.join(home,'project'); fs.mkdirSync(root)
  const rec = {id:'space-a', primaryDir:root, context:{spacePrompt:'Keep',mandatoryBlocks:[block('large','X'.repeat(400)),block('small')]}}
  const hooks = {}, services = {}, calls = [], agent = {session:{id:'session-A',header:{id:'session-A'}}}
  const env = {ctx:{get:k=>services[k],on:(k,f)=>{hooks[k]=f;return ()=>delete hooks[k]}}, getSpaceRecord:()=>rec,
    spaceHome:home,spaceId:rec.id, roles:{getRolePolicy:()=>({id:'role-a'})}, isAdvanced:()=>true,toolGate:{computeDenySet:()=>new Set()}}
  services.agents = {get:id=>id===agent.session.id?agent:undefined}
  services.tools = {get:name=>({name}),execute:async ({calls:[call]})=>{
    if(call.name==='ledger_status')return {results:[{callId:call.id,result:{isError:false,value:{ok:true,initialized:true,projectRoot:services.ledgerRoot||root}}}]}
    const arg = JSON.parse(call.arguments); calls.push({name:call.name,...arg})
    return {results:[{callId:call.id,result:{isError:false,value:{ok:true,id:'E1',proposalId:'p-123',events:[
      {seq:1,type:'user/message',text:'public\napi_key=fixture'}, {seq:2,type:'assistant/message',text:'private'}]}}}]}
  }}
  let mod
  const engine = env.contextEngine = installContextEngine({...env,primaryDir:root,getKnowledge:()=>mod})
  engine.saveSessionContext('session-A',{customBlocks:[block('personal')]})
  mod = createModule(env)
  t.after(()=>{engine.dispose();mod.dispose();fs.rmSync(home,{recursive:true,force:true})})
  const ui = {source:'ui',sessionId:'session-A'}, ai = {source:'ai',sessionId:'session-A',agent}
  const send = (args={},caller=ui)=>mod.dispatch(args,caller)
  const save = async patch=>{ const {config,revision}=await send(); return send({action:'save',revision,config:{...config,enabled:true,...patch}}) }
  async function step(turn,text='',sid='session-A') {
    const signal = new AbortController().signal, session={header:{id:sid}}
    const assembly = {sections:[{name:'core',text:'base'}],contexts:[{name:'host',text:'pinned'}]}
    await hooks['system-prompt/assemble'](assembly,{session,signal},async()=>assembly)
    const messages = [{role:'user',source:{kind:'user'},content:[{type:'text',text}]}]
    await hooks['agent/pre-step']({agent:{session},messages,turn,signal},async()=>({kind:'enter',messages}))
    return assembly.contexts.map(x=>x.text)
  }
  return {send,save,step,env,root,ui,ai,hooks,services,calls,agent,home,mod}
}

test('role references project only on the outgoing request and never displace workspace material',async t=>{
  const {root,save,mod}=rig(t)
  fs.writeFileSync(path.join(root,'common.md'),'lookup general-only')
  fs.writeFileSync(path.join(root,'role.md'),'lookup scoped-only')
  await save({references:[{path:'role.md',roleId:'role-a',keyword:'lookup'},{path:'common.md',keyword:'lookup'}],budget:{total:0,tools:0,history:0,output:0,knowledge:300}})
  let temporary
  const result=mod.prepare('session-A',[],{turn:1,messages:[{role:'user',source:{kind:'user'},content:[{type:'text',text:'lookup'}]}]},text=>{temporary=text})
  assert.match(JSON.stringify(result),/general-only/); assert.doesNotMatch(JSON.stringify(result),/scoped-only/)
  assert.match(temporary,/scoped-only/);assert.doesNotMatch(temporary,/general-only/)
})

test('initially off; custom slots respect priority, reservations, user keyword, next-turn exclusion, rollback', async t=>{
  const {send,save,step,env}=rig(t)
  assert.equal((await send()).config.enabled,false)
  const base = await step(1)
  const rules = [{id:'session-block:personal',sessionId:'session-A',mode:'condition',keyword:'draft'},{id:'space-block:small',mode:'always'}]
  await save({rules,budget:{total:50,history:20,knowledge:10,output:5,tools:10}})
  const next = await step(2,'DRAFT')
  assert.deepEqual(next.slice(-2),['personal','small']); assert.ok(next.includes('Keep') && next.includes('pinned') && !next.includes('X'.repeat(400)))
  assert.equal((await send({action:'preview',query:'draft'})).view.customLimit,5)
  assert.equal((await send()).view.rows.at(-1).reason,'budget')
  await send({action:'once',id:'space-block:small',mode:'exclude',revision:1})
  assert.ok(!(await step(3)).includes('small')); assert.ok(!(await step(3)).includes('small'))
  assert.ok((await step(4)).includes('small')); assert.ok(!(await step(4)).includes('personal'))
  assert.deepEqual((await step(5,'draft','session-B')).slice(-1),['small'])
  env.isAdvanced=()=>false
  assert.deepEqual(await step(6),base); await assert.rejects(send())
  env.isAdvanced=()=>true; await save({enabled:false});assert.deepEqual(await step(7),base)
})

test('demand, stale saves, space separation, AI boundaries and masked previews',async t=>{
  const {send,save,step,ai}=rig(t)
  const old=await send(); assert.ok(!JSON.stringify(old).includes('X'.repeat(100)))
  await save({rules:[{id:'space-block:small',mode:'demand'}]})
  assert.ok(!(await step(1)).includes('small'))
  await send({action:'once',mode:'include',id:'space-block:small',revision:1})
  assert.ok((await step(2)).includes('small'))
  await assert.rejects(send({action:'save',config:old.config,revision:0}),/Revision/)
  await assert.rejects(send({action:'list',sessionId:'session-B'},ai))
  await assert.rejects(send({action:'save',config:old.config,revision:1},ai))
  await assert.rejects(send({spaceId:'space-b'}))
  await assert.rejects(save({budget:{history:100,knowledge:0,tools:0,total:20,output:0}}))
  assert.equal((await send({action:'summary'})).ruleCount,1)
})

test('only bound, current-role, non-linked references; on-demand retrieval and actual keyword injection',async t=>{
  const {send,save,step,root,home,env,ai}=rig(t)
  const docs = path.join(root,'docs'); fs.mkdirSync(docs)
  fs.writeFileSync(path.join(docs,'terms.md'),'term: short definition\nterm password=hidden\nterm sk-testsecret\nterm {{secret}}')
  fs.writeFileSync(path.join(home,'escape.txt'),'term: leak')
  fs.linkSync(path.join(home,'escape.txt'),path.join(docs,'hard.txt'))
  fs.symlinkSync(home,path.join(root,'nested'),'junction')
  for (const bad of ['nested/escape.txt','../escape.txt','docs/hard.txt','docs/../terms.txt','.env','a:b.txt']) {
    await assert.rejects(save({references:[{path:bad}]}))
  }
  await save({references:[{path:'docs',roleId:'role-a',keyword:'term'}],budget:{total:0,tools:0,history:0,output:0,knowledge:120}})
  const res=await send({action:'search',query:'term'},ai)
  assert.equal(res.hits.length,1); assert.equal(res.hits[0].line,1); assert.doesNotMatch(JSON.stringify(res),/hidden|testsecret|leak/)
  assert.ok(!(await step(1,'other')).join('').includes('short definition'))
  assert.match((await step(2,'term')).at(-1),/short definition/)
  env.roles.getRolePolicy=()=>({id:'role-b'})
  assert.deepEqual((await send({action:'search',query:'term'},ai)).hits,[])
  assert.ok(!(await step(3,'term')).join('').includes('short definition'))
})

test('actual stream watcher detects equal-length changes without revealing text; ignores auxiliary calls',async t=>{
  const {send,save,hooks,step}=rig(t)
  await save({}); await step(1)
  for(const text of ['alpha','omega','other']) {
    const req=Object.freeze({sessionId:'session-A',purpose:text==='other'?'compaction':undefined,messages:[{role:'user',content:[{type:'text',text},{type:'reasoning',text:'never'}]}]})
    assert.equal(hooks['llm/stream'](req,()=>req),req)
  }
  const {requests}=await send(); assert.equal(requests.length,2)
  const diff=await send({action:'compare',before:requests[0].id,after:requests[1].id})
  assert.equal(diff.groups[0].status,'changed');assert.equal(diff.groups[0].beforeCount,1)
  assert.doesNotMatch(JSON.stringify(diff),/alpha|omega|never|hash/)
  assert.equal(diff.actualUsage,null)
})

test('draft review CAS; no auto-write, no self-approval, no double execution; principles need second approval',async t=>{
  const {send,ai,calls,env}=rig(t)
  const draft={action:'propose',kind:'experience',title:'Rule',text:'Prefer short tests',source:'file:1',revision:0}
  await assert.rejects(send({...draft,text:'password=test'},ai))
  const p=await send(draft,ai); assert.equal(calls.length,0)
  const review={action:'review',id:p.id,decision:'approve',confirm:true,revision:p.revision}
  await assert.rejects(send({...review,source:'ui'},ai))
  env.toolGate.computeDenySet=()=>new Set(['ledger_lessons']);await assert.rejects(send(review))
  env.toolGate.computeDenySet=()=>new Set()
  const pair=await Promise.allSettled([send(review),send(review)])
  assert.equal(pair.filter(x=>x.status==='fulfilled').length,1); assert.equal(calls.length,1); assert.equal(calls[0].name,'ledger_lessons')
  const q=await send({...draft,kind:'principle',revision:(await send()).revision})
  const result=await send({...review,id:q.id,revision:q.revision})
  assert.equal(result.status,'pending-ledger-authorization'); assert.equal(calls[1].name,'ledger_propose_principle')
  assert.equal((await send()).pending.length,0)
})

test('recall limits to user messages without reasoning; storage junction rejected', async t=>{
  const {send,home,root,calls,agent}=rig(t)
  agent.session.eventAt=seq=>({type:seq===1?'user/message':'assistant/message',data:{source:{kind:'user'}}})
  const r=await send({action:'recall',from:1,to:5})
  assert.equal(r.events.length,1); assert.doesNotMatch(JSON.stringify(r),/fixture|private/); assert.deepEqual(calls[0].seqs,[1]);assert.equal(calls[0].reasoning,false)
  await assert.rejects(send({action:'recall',from:1,to:2000}))
  fs.symlinkSync(root,path.join(home,'studio'),'junction'); await assert.rejects(send(),/Unsafe path/)
})

test('React manual workflow: enable, priority, estimate, save, human review, EN session switch',async t=>{
  const {send,calls,step,ui} = rig(t)
  const h = React.createElement
  const props = {h,React,sessionId:ui.sessionId,lang:'zh',spaceId:'space-a',api:args=>send(args,{source:'ui',sessionId:args.sessionId})}
  let renderer
  await act(async()=>{ renderer=create(h(Panel,props)) })
  const click = async (text,n=0)=>act(async()=>{
    const b=renderer.root.findAllByType('button').filter(x=>x.children[0]===text)[n]
    assert.ok(b && !b.props.disabled,text);await b.props.onClick()
  })
  const text = ()=>JSON.stringify(renderer.toJSON())
  assert.doesNotMatch(text(),/X{50}/)
  await act(async()=>renderer.root.findByProps({type:'checkbox'}).props.onChange({target:{checked:true}}))
  await click('下移');await click('预估');await click('保存到本空间')
  assert.equal((await send()).config.enabled,true);assert.equal((await step(1)).at(-3),'small')
  await send({action:'propose',kind:'experience',text:'Prefer short tests',title:'Rule',source:'file:1',revision:1})
  await click('刷新');await click('登记经验'); assert.equal(calls.length,0)
  await click('确认交给台账'); assert.equal(calls.length,1);assert.match(text(),/台账已登记/)
  await act(async()=>renderer.update(h(Panel,{...props,lang:'en',sessionId:'session-B'})))
  assert.match(text(),/Custom block budget/);assert.doesNotMatch(text(),/personal|台账已登记/)
  await act(async()=>renderer.unmount())
})

test('moving the primary root suspends lookup and invalidates old ledger drafts',async t=>{
  const {send,env,save,root,home,services}=rig(t)
  fs.writeFileSync(path.join(root,'terms.txt'),'topic: initial')
  await save({references:[{path:'terms.txt'}]})
  const p=await send({action:'propose',revision:1,title:'Test',text:'Use examples',source:'example:4',kind:'principle'})
  const moved=path.join(home,'moved'); fs.mkdirSync(moved); fs.writeFileSync(path.join(moved,'terms.txt'),'topic: new')
  env.getSpaceRecord().primaryDir=moved
  services.ledgerRoot=moved
  const state=await send(); assert.equal(state.relocated,true)
  assert.deepEqual((await send({action:'search',query:'topic'})).hits,[])
  await assert.rejects(send({action:'review',id:p.id,decision:'approve',confirm:true,revision:p.revision}),/Ledger moved/)
  await send({action:'save',config:state.config,rebind:true,revision:p.revision})
  assert.equal((await send({action:'search',query:'topic'})).hits[0].excerpt,'topic: new')
})

test('ambiguous ledger execution is never retried automatically',async t=>{
  const {services,send}=rig(t)
  let attempts=0
  const execute=services.tools.execute
  services.tools.execute=async batch=>{if(batch.calls[0].name==='ledger_status')return execute(batch);attempts++;throw Error('private-service-message')}
  const p=await send({action:'propose',revision:0,title:'Test',text:'Use examples',source:'example:4',kind:'experience'})
  const args={action:'review',id:p.id,decision:'approve',confirm:true,revision:p.revision}
  await assert.rejects(send(args),e=>/Check the ledger/.test(e.message)&&!e.message.includes('private-service-message'))
  const {revision,pending}=await send();assert.equal(pending[0].submitted,true)
  await assert.rejects(send({...args,revision}),/previous submission/);assert.equal(attempts,1)
  await send({...args,revision,decision:'reject'});assert.equal((await send()).pending.length,0)
})
