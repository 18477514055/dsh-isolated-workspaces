import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {createModule} from '../lib/studio/flows.js'
import React from 'react'
import Renderer, {act} from 'react-test-renderer'
import Panel from '../lib/studio/flows.client.js'

const ui = {source:'ui',sessionId:'s'}
const simple = {name:'整理',fields:[{key:'q',label:'查询',type:'text',required:true}], nodes:[{id:'start',op:'value',from:'input.q'}]}
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'studio-flows-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const agent = {session:{header:{id:'s'}}}, calls=[], deny = new Set(), rec = {models:{allowed:['a/m']}}
  const services = {
    agents:{get:s=>s==='s'?agent:undefined},
    tools:{get:(name,a)=>a===agent?{name}:undefined, execute:async batch=>{
      calls.push(batch); const {id} = batch.calls[0]
      return {results:[{callId:id,result:{isError:false,value:{results:[{title:'Z',url:'z'},{title:'A',url:'a'},{title:'A2',url:'a'}]}}}]}
    }}
  }
  const env = {spaceHome:home,ctx:{get:k=>services[k]}, isAdvanced:()=>true, toolGate:{computeDenySet:()=>deny},getSpaceRecord:()=>rec}
  const module = createModule(env), ai = {source:'ai',agent,sessionId:'s'}
  return {env,home,services,agent,ai,deny,calls,rec,go:(args={},caller=ui)=>module.dispatch(args,caller)}
}
const resume = (run,extra={})=>({action:'resume',id:run.id,revision:run.revision,...extra})
const pipeline = {...simple,nodes:[{id:'links',op:'search',from:'input.q'}, {id:'dedup',op:'unique',from:'links.results',params:{by:'url'}},
  {id:'sorted',op:'sort',params:{by:'title'}},{id:'picked',op:'pick',params:{fields:['title']}}, {id:'first',op:'slice',params:{limit:1}},
  {id:'text',op:'format',params:{as:'markdown'}}]}
test('dashboard: list / preview / run, scoped wire call and no model',async t=>{
  const {go,env,calls,agent,ai}=fixture(t)
  const {item}=await go({action:'save',data:pipeline,revision:0})
  const {id,version}=item, inputs={q:'test'}
  assert.deepEqual((await go()).flows,[item]); assert.equal((await go()).tools[0].available,true)
  assert.deepEqual((await go({action:'preview',id,inputs})).dependencies,['web_search']); assert.equal(calls.length,0)
  await assert.rejects(go({action:'run',id,inputs,version:2}),/版本/)
  const {run}=await go({action:'run',id,version,inputs})
  assert.equal(run.status,'done'); assert.equal(run.output,'- title: A'); assert.equal(run.trace.length,6)
  assert.equal(calls[0].agent,agent); assert.deepEqual(JSON.parse(calls[0].calls[0].arguments),{queries:['test']})
  assert.equal((await createModule(env).dispatch({},ui)).runs[0].id,run.id)
  await assert.rejects(go({action:'read',id:run.id,node:'links'},ai),/不属于/)
  const r = await go({action:'run',id,inputs},ai); assert.equal(r.run.output,run.output)
  await assert.rejects(go({action:'inspect',id:r.run.id},{source:'ui',sessionId:'another'}),/不属于/)
})
test('retry only failed step, gate rechecked, agent scope enforced, no automatic replay',async t=>{
  const {go,deny,calls,services,ai}=fixture(t)
  const data={...simple,nodes:[simple.nodes[0],{id:'look',op:'search'}]}
  const {run}=await go({action:'trial',data,inputs:{q:'q'},step:true},ai)
  assert.equal(run.reason,'step'); deny.add('web_search')
  const failed=(await go(resume(run),ai)).run
  assert.equal(failed.status,'failed'); assert.equal(failed.cursor,1); assert.equal(calls.length,0)
  deny.clear(); services.tools.get=()=>null
  const rejected=(await go({...resume(failed),action:'retry'})).run; assert.equal(rejected.status,'failed'); assert.equal(calls.length,0)
  services.tools.get=name=>({name}); const args={...resume(rejected),action:'retry'}
  const settled=await Promise.allSettled([go(args),go(args)])
  assert.equal(settled.filter(x=>x.status==='fulfilled').length,1); assert.equal(calls.length,1)
  assert.equal((await go({action:'inspect',id:run.id})).run.status,'done')
})
test('permission failure, malformed or sensitive results are not echoed or persisted',async t=>{
  const {go,services,home}=fixture(t)
  for (const v of [{isError:true,error:{message:'private-test'}},{isError:false,value:{password:'private-test'}},{isError:false,value:'Bearer private-test'}]) {
    services.tools.execute=async b=>({results:[{callId:b.calls[0].id,result:v}]})
    const {run}=await go({action:'trial',data:pipeline,inputs:{q:'q'}})
    assert.equal(run.status,'failed'); assert.doesNotMatch(JSON.stringify(run),/private-test/)
    assert.doesNotMatch(fs.readFileSync(path.join(home,'studio','flows',run.id+'.json'),'utf8'),/private-test/)
  }
  await assert.rejects(go({action:'trial',data:pipeline,inputs:{q:'api_key=private-test'}}),/凭据/)
})
test('branch, filter, map with bounded parallelism, pause, human input and read-back',async t=>{
  const {go,ai,env}=fixture(t)
  const data={name:'flow',fields:[],nodes:[{id:'a',op:'value',params:{literal:['A','AB','C']}},
    {id:'b',op:'filter',params:{contains:'A'}},{id:'c',op:'slice',each:true,parallel:2,params:{limit:1}},
    {id:'skip',op:'search',when:{path:'c.0',equals:'no'}},{id:'check',op:'pause',from:'c'}, {id:'finish',op:'value'}]}
  const {run}=await go({action:'trial',data},ai)
  assert.equal(run.status,'paused'); assert.equal(run.review,undefined); assert.equal(run.trace[3].skipped,true)
  assert.deepEqual((await go({action:'inspect',id:run.id})).run.review,['A','A'])
  await assert.rejects(go(resume(run,{confirm:true}),ai),/用户/)
  const answer='X'.repeat(15000), {run:done}=await createModule(env).dispatch(resume(run,{confirm:true,answer}),ui)
  assert.equal(done.output.total,15002)
  const raw = await Promise.all([0,8192].map(offset=>go({action:'read',id:run.id,node:'finish',offset})))
  assert.equal(JSON.parse(raw.map(x=>x.text).join('')),answer)
})
test('model pauses before every send; exact provider and no reasoning or tool projection',async t=>{
  const {go,services,ai}=fixture(t); const requests=[]
  services.llm={resolveModelInfo:async (provider,id)=>({provider,id}),async *stream(req){
    requests.push(req); yield {type:'reasoning-delta',text:'private'}; yield {type:'text-delta',text:'ok'};yield {type:'finish',reason:{kind:'stop'}}
  }}
  const model = key=>({action:'trial',data:{...simple,nodes:[{id:'ask',op:'model',from:'input.q',params:{model:key,prompt:'review'}}]},inputs:{q:'test'}})
  const {run}=await go(model('a/m'),ai); assert.equal(run.reason,'model')
  await assert.rejects(go(resume(run,{confirm:true}),ai),/用户/)
  const denied=await go(resume((await go(model('b/m'))).run,{confirm:true})); assert.equal(denied.run.status,'failed'); assert.equal(requests.length,0)
  const result=await go(resume(run,{confirm:true})); assert.equal(result.run.output,'ok'); assert.equal(requests.length,1)
  assert.deepEqual(requests[0].tools,[]); assert.equal(requests[0].provider,'a'); assert.equal(requests[0].sessionId,'s')
})
test('current session selection, editable skill and manual lifecycle with optimistic revisions',async t=>{
  const {go,services,ai}=fixture(t)
  services.sessionController={state:async()=>({state:{cursor:10}}),events:async()=>({output:{records:[
    {event:{type:'user/message',seq:1,data:{source:{kind:'user'},content:'question'}}},
    {event:{type:'user/message',seq:4,data:{source:{kind:'plugin'},content:'internal reminder'}}},
    {event:{type:'user/message',seq:5,data:{content:'unknown origin'}}},
    {event:{type:'assistant/message',seq:2,data:{message:{role:'assistant',content:[{type:'text',text:'answer'},{type:'reasoning',text:'skip'}]}}}},
    {event:{type:'user/message',seq:3,data:{source:{kind:'user'},content:'password=hidden'}}}]}})}
  await assert.rejects(go({action:'messages'},ai),/圈选/)
  const fragments=(await go({action:'messages'})).messages.map(x=>x.text); assert.deepEqual(fragments,['question','answer'])
  const {draft}=await go({action:'extract',name:'skill',fragments}); assert.equal((await go()).revision,0)
  const {item}=await go({action:'save',kind:'skill',revision:0,data:draft},ai); const id=item.id
  assert.equal(item.status,'draft')
  await assert.rejects(go({action:'save',kind:'skill',id,revision:0,data:draft}),/版本/)
  await go({action:'save',id,kind:'skill',revision:1,version:1,data:{...draft,steps:'edit'}})
  assert.equal((await go({action:'compare',id,version:1})).diff[0].field,'steps')
  await assert.rejects(go({action:'status',id,status:'enabled',revision:2},ai),/手动/)
  await go({action:'rollback',id,version:1,revision:2}); assert.equal((await go({action:'get',id})).data.steps,draft.steps)
  for (const [i,status] of ['enabled','disabled','archived','draft'].entries()) {
    assert.equal((await go({action:'status',id,revision:3+i,status})).item.status,status)
  }
  const flow=(await go({action:'extract',kind:'flow',name:'flow',fragments})).draft
  assert.equal((await go({action:'trial',data:flow,inputs:{material:'test'}})).run.reason,'review')
  const fresh = await go({action:'save',revision:(await go()).revision,data:simple},ai)
  assert.equal(fresh.item.status,'draft')
})
test('no executable scripts, cycles, prototype traversal, link escape, bad form or classic-mode access',async t=>{
  const {go,env,home}=fixture(t)
  for (const node of [{op:'eval'},{op:'tool',params:{name:'pwsh'}},{op:'value',from:'node'},{op:'value',from:'input.q.constructor'},{op:'value',params:{script:'bad'}}]) {
    await assert.rejects(go({action:'save',revision:0,data:{...simple,nodes:[{id:'node',...node}]}}))
  }
  for (const inputs of [{},{q:5},{q:'',x:1},{q:'a'.repeat(32769)}]) await assert.rejects(go({action:'trial',data:simple,inputs}))
  await assert.rejects(go({action:'inspect',id:'../library'}))
  env.isAdvanced=()=>false; await assert.rejects(go(),/未启用/); env.isAdvanced=()=>true
  const outside=fs.mkdtempSync(path.join(os.tmpdir(),'flows-out-'));t.after(()=>fs.rmSync(outside,{recursive:true,force:true}))
  fs.renameSync(path.join(home,'studio'),path.join(home,'temp'));fs.symlinkSync(outside,path.join(home,'studio'),'junction')
  await assert.rejects(go({action:'save',revision:0,data:simple}),/拒绝链接/); assert.deepEqual(fs.readdirSync(outside),[])
})

test('panel controls drive the real local API: map, validation, trial, resume, save, version and skill',async t=>{
  const {go}=fixture(t); let root
  const props={React,h:React.createElement,lang:'zh',sessionId:'s',api:args=>go(JSON.parse(JSON.stringify(args)))}
  await act(async()=>{root=Renderer.create(React.createElement(Panel,props))})
  const el=(type,label)=>{
    const hit=root.root.findAllByType(type).find(x=>x.children[0]===label)
    assert.ok(hit,`not found ${label} ${root.root.findAllByProps({role:'alert'}).map(x=>x.children)}`)
    return hit
  }
  const click=async label=>act(async()=>el('button',label).props.onClick())
  const fill=async (label,value,kind='input')=>act(async()=>el('label',label).findByType(kind).props.onChange({target:{value}}))
  await click('节点连线'); assert.equal(root.root.findAllByType('path').length,4)
  await click('只校验'); assert.equal((await go()).runs.length,0)
  await click('试走一步'); assert.equal((await go()).runs[0].status,'paused')
  await click('继续'); assert.equal((await go()).runs[0].status,'done')
  await click('保存并启用'); assert.equal((await go()).flows.length,1)
  await click('运行已保存版'); assert.equal((await go()).runs[0].version,1)
  await fill('名称 *','第二版'); await click('保存新版本'); await click('与当前版本比较')
  await click('恢复为新版本'); assert.equal((await go()).flows[0].version,3)
  await fill('草稿名','文字技能'); await fill('或粘贴脱敏片段，空行分隔','one\n\ntwo','textarea')
  await click('提炼技能'); await click('保存草稿'); await click('启用'); await click('确认')
  assert.equal((await go()).skills[0].name,'文字技能')
  assert.equal(root.root.findAllByProps({role:'alert'}).length,0)
  await act(async()=>{root.update(React.createElement(Panel,{...props,lang:'en',sessionId:'other'}))})
  await click('Advanced JSON'); await click('Apply to editor'); await click('Trial run')
  assert.equal(root.root.findAllByProps({role:'alert'}).length,0)
  await act(async()=>root.unmount())
})

test('typed defaults, stale flow resume, linked file and space isolation',async t=>{
  const {go,home}=fixture(t), other=fixture(t)
  const fields=[['number',42],['select','A'],['boolean',false],['text','text'],['json',[42]]].map(([type,v],i)=>({
    key:`v${i}`,label:type,type,default:v,required:true,...(i===1?{options:['A','B']}:{})
  }))
  const data={...simple,fields,nodes:[{id:'a',op:'value'},{id:'b',op:'value'}]}
  const {item}=await go({action:'save',revision:0,data})
  assert.deepEqual((await go({action:'preview',id:item.id})).inputs,{v0:42,v1:'A',v2:false,v3:'text',v4:[42]})
  await assert.rejects(go({action:'run',id:item.id,inputs:{v1:'bad'}}),/选项/)
  const {run}=await go({action:'run',id:item.id,step:true})
  await go({action:'save',revision:1,id:item.id,version:1,data})
  await assert.rejects(go(resume(run)),/版本/);assert.equal((await other.go()).flows.length,0)
  const file=path.join(home,'studio','flows','library.json')
  fs.linkSync(file,path.join(home,'aliased.json'))
  await assert.rejects(go(),/链接/)
})

test('AI cannot borrow a session by id; mid-loop disable stops the next external call',async t=>{
  const {go,services,calls}=fixture(t)
  for (const caller of [{sessionId:'s'},{source:'ai',sessionId:'s'},{source:'ai',agent:{session:{id:'s'}}}]) {
    const {run}=await go({action:'trial',data:pipeline,inputs:{q:'test'},source:'ui'},caller)
    assert.equal(run.status,'failed')
  }
  assert.equal(calls.length,0)
  const data={name:'batch',fields:[],nodes:[{id:'source',op:'value',params:{literal:['a','b']}},{id:'query',op:'search',each:true}]}
  const {item}=await go({action:'save',data,revision:0})
  services.tools.execute=async b=>{
    calls.push(b);await go({action:'status',id:item.id,status:'disabled',revision:1})
    return {results:[{callId:b.calls[0].id,result:{isError:false,value:JSON.stringify({authors:['A']})}}]}
  }
  const {run}=await go({action:'run',id:item.id});assert.equal(calls.length,1);assert.match(run.error,/停用/)
})

test('cancelled requests stop before the next node; revoked tools also gate AI read-back',async t=>{
  const {go,services,deny,calls,ai}=fixture(t)
  const complete=await go({action:'trial',data:pipeline,inputs:{q:'test'}},ai)
  deny.add('web_search'); await assert.rejects(go({action:'read',id:complete.run.id,node:'links'},ai),/禁用/); deny.clear()
  const controller = new AbortController(), original=services.tools.execute
  services.tools.execute=b=>{controller.abort();return original(b)}
  await assert.rejects(go({action:'trial',data:pipeline,inputs:{q:'test'}},{...ai,signal:controller.signal}),/取消/)
  assert.equal(calls.length,2); assert.equal(calls[1].signal.aborted,true)
  assert.ok((await go()).runs.some(x=>x.status==='failed' && x.cursor===0))
})
