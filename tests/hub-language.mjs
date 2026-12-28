import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { runInNewContext } from 'node:vm'
import React from 'react'
import renderer from 'react-test-renderer'
import { fixtureText,AXIS,HUB } from './companion-fixture.mjs'

// The external owner supplies the classic factory and locale resources. No
// private client, injected translations or workspace-local language patch.
const {act,create}=renderer
class Element extends EventTarget {
  style={};dataset={};children=[];isConnected=true
  append(...nodes){this.children.push(...nodes)}
  appendChild(node){this.append(node)}
  remove(){this.isConnected=false}
  contains(node){return this.children.includes(node)}
  matches(){return false}
  querySelector(){return null}
  querySelectorAll(){return []}
  setAttribute(name,v){this[name]=v}
  getAttribute(name){return this[name]??null}
  removeAttribute(name){delete this[name]}
  focus(){}
  getBoundingClientRect(){return {top:600,bottom:640,right:800,left:760,width:40,height:40}}
}
async function fixture(t,key,id,language){
  const modules={},slots=new Map(),calls=[]
  const window=Object.assign(new EventTarget(),{__ModuleLoader__:{modules,load:e=>{modules[e.id]=e}},innerWidth:1280,innerHeight:800})
  const document=Object.assign(new Element(),{head:new Element(),body:new Element(),documentElement:new Element(),createElement:()=>new Element(),getElementById:()=>null})
  const settings={ok:true,features:{gate:true,prompts:true,presets:true,router:true,context:true,search:true,tags:true,singleEntry:false},errors:{},conflicts:{},report:{copied:2,errors:0,modules:{gate:{status:'imported',copied:2}}}}
  const fetch=async (url,init={})=>{
    calls.push({url,init})
    if(url===`/${id}/settings`){const {key,enabled}=JSON.parse(init.body);settings.features={...settings.features,[key]:enabled}}
    const data=[`/${id}/state`,`/${id}/settings`].includes(url)?settings:{ok:true,sessionId:'demo',groups:[],totalTools:0,items:[],templates:[],session:{},presets:[],effective:{taskRoutes:[]}}
    return {ok:true,json:async()=>data,text:async()=>JSON.stringify(data)}
  }
  const globals={document,window,navigator:{language},fetch,console,setTimeout,clearTimeout,AbortController,AbortSignal,
    localStorage:{getItem:()=>null,setItem(){}},MutationObserver:class{observe(){}disconnect(){}},ResizeObserver:class{observe(){}disconnect(){}}}
  runInNewContext(fixtureText(key,'lib/client.js'),globals)
  assert.deepEqual(Object.keys(modules),[id]);const plugin=modules[id].factory(name=>name==='react'?React:{createPortal:v=>v})
  const ctx={slots:{register(meta,component){assert.ok(!slots.has(meta.id));slots.set(meta.id,{meta,component});return ()=>slots.delete(meta.id)},inject:(_,register)=>register()},
    effect:fn=>fn(),locale:{register:()=>()=>{}},plugin(mod){const off=mod.apply(ctx);return {dispose:()=>off?.()}}}
  const dispose=plugin.apply(ctx);let view
  t.after(async()=>{await act(async()=>view?.unmount());await dispose();assert.equal(slots.size,0);assert.equal(getEventListeners(window,'focus').length,0)})
  await new Promise(r=>setImmediate(r))
  assert.equal(slots.size,2);assert.equal(slots.get(id).meta.name,'settings.section');assert.ok(slots.has(id+'-bar'))
  await act(async()=>{view=create(React.createElement(React.Fragment,null,...[...slots.values()].map(({meta,component})=>React.createElement(component,{key:meta.id,sessionId:'demo'}))),{createNodeMock:()=>new Element()})})
  return {slots,calls,settings,window,view,dump:()=>JSON.stringify(view.toJSON())}
}
for(const [key,id] of [['axis',AXIS],['hub',HUB]]) test(`${id}: native bilingual metadata, one settings section and one toolbar`,async t=>{
  const zh=JSON.parse(fixtureText(key,'locale/zh.json')).meta,en=JSON.parse(fixtureText(key,'locale/en.json')).meta
  assert.equal(zh.title,'会话中枢');assert.equal(en.title,key==='axis'?'Session Axis':'Session Hub')
  const {view,calls,dump,slots,window}=await fixture(t,key,id,'en-US')
  assert.equal(slots.get(id).meta.label,zh.title)
  assert.equal(view.root.findAllByProps({role:'switch'}).length,8)
  for(const label of ['会话工具','工具可见性门控','提示词面板','预设切换器','本对话上下文','子代理模型路由','模型搜索','分类标签与收藏']) assert.ok(dump().includes(label),label)
  const before=calls.length
  window.dispatchEvent(Object.assign(new Event('dsh-workspaces-language'),{detail:'zh'}))
  assert.equal(calls.length,before,'the workspace cannot force a private rerender or overwrite native state')
  await act(async()=>view.root.findAllByProps({role:'switch'}).at(-1).props.onClick())
  const launch=view.root.findByProps({className:'sh-launch'});assert.equal(launch.props.title,'会话中枢')
  await act(async()=>launch.props.onClick({detail:1}))
  assert.equal(launch.props['aria-expanded'],true);assert.equal(view.root.findAllByProps({role:'menuitem'}).length,5)
  assert.deepEqual(JSON.parse(calls.find(c=>c.url===`/${id}/settings`).init.body),{key:'singleEntry',enabled:true})
  assert.ok(calls.every(c=>c.url.startsWith('/'+id)))
})
test('Axis preserves legacy conflict, storage errors and exact settings payload',async t=>{
  const {view,calls,settings,dump}=await fixture(t,'axis',AXIS,'zh-CN')
  settings.conflicts.gate='旧插件 example 正在运行。停用旧插件并重载后自动接管。'
  settings.errors.tags='模块启动失败，请检查宿主日志。'
  await act(async()=>view.root.findAllByProps({role:'switch'})[0].props.onClick())
  assert.deepEqual(JSON.parse(calls.find(c=>c.url===`/${AXIS}/settings`).init.body),{key:'gate',enabled:false})
  assert.match(dump(),/旧插件 example/);assert.match(dump(),/模块启动失败/);assert.match(dump(),/已保存工具可见性门控偏好/)
})
