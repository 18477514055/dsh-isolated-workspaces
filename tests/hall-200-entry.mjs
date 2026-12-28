import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, on } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { finishAttention, installAttention, readAttention } from '../lib/attention.js'

globalThis.IS_REACT_ACT_ENVIRONMENT=true
const idle={working:0,waiting:0,unread:0,failed:0}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
function folder(t){
  const root=mkdtempSync(join(tmpdir(),'dshws-entry-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}
function host(t,root,{pending=[],agents=[]}={}){
  const events=new EventEmitter(), feed=new EventEmitter()
  const services={agents:{list:()=>agents},typertGateway:{getPendingRemoteEvents:()=>pending},
    sessionStatus:{async *follow(signal){
      const changes=on(feed,'record',{signal})
      yield {type:'baseline',items:[]}
      for await(const [state] of changes)yield {type:'changed',state}
    }}}
  const close=installAttention({get:name=>services[name],on(name,fn){events.on(name,fn);return ()=>events.off(name,fn)}},root)
  t.after(close)
  return {events,close,read:()=>readAttention(root),
    turn:(id,kind,turn=1,origin)=>events.emit('session/event',{id,header:{origin}},{type:'turn/end',data:{turn,reason:{kind,reason:{kind:'user'},error:{message:'private-error-detail'}}}}),
    mark:(sessionId,completedTurn,readTurn,manualUnread=false)=>feed.emit('record',{sessionId,completedTurn,readTurn,manualUnread})}
}
test('official feed: count sessions not cards, keep four colors, stop is not a fault and old acknowledgements cannot erase newer results',async t=>{
  const root=folder(t), pending=['approval/request','user-questions/request'].map(event=>({event,agentId:'question'}))
  const h=host(t,root,{pending,agents:[{id:'question',status:'running'},{id:'writing',status:'running'}]})
  await tick()
  h.turn('private-session','completed',2);h.turn('failure','error');h.turn('stopped','aborted');h.turn('child','completed',1,'subagent')
  h.mark('private-session',1,1);h.mark('stopped',1,0);h.mark('child',1,0)
  await tick()
  assert.deepEqual(h.read(),{working:1,waiting:1,unread:1,failed:1})
  assert.equal(h.close.opened('private-session'),false)
  h.mark('failure',1,1);await tick()
  assert.deepEqual(h.read(),{working:1,waiting:1,unread:1,failed:0})
  h.mark('private-session',2,2);await tick()
  assert.equal(h.read().unread,0)
  h.mark('private-session',2,2,true);await tick()
  assert.equal(h.read().unread,1)
  h.close()
  assert.equal(h.events.listenerCount('session/event'),0)
  assert.deepEqual(h.read(),{...idle,unread:1})
  const [filename]=readdirSync(root)
  assert.doesNotMatch(readFileSync(join(root,filename),'utf8'),/private-error-detail|private-session|question|writing/)
})
test('restart: empty host baseline retains only unread marks, opening one never opens others, no cold boot or writes from reads',async t=>{
  const root=folder(t)
  assert.equal(readAttention(root),null);assert.deepEqual(readdirSync(root),[])
  const a=host(t,root)
  a.turn('one','completed');a.turn('two','interrupted');a.turn('three','error');a.close()
  const b=host(t,root)
  await tick()
  assert.deepEqual(b.read(),{...idle,unread:1,failed:2})
  assert.equal(b.close.opened('two'),true);assert.equal(b.close.opened('two'),false)
  assert.deepEqual(b.read(),{...idle,unread:1,failed:1})
  b.turn('one','error',2)
  assert.equal(b.close.opened('one'),false)
  assert.deepEqual(b.read(),{...idle,failed:2})
  b.close()
  writeFileSync(join(root,readdirSync(root)[0]),'{')
  assert.equal(readAttention(root),null)
})

test('confirmed exit: interrupted live sessions become red once, proactive stop is not an accident',t=>{
  for(const crashed of [false,true]){
    const root=folder(t), h=host(t,root,{agents:[{id:'work',status:'running'}]})
    h.turn('done','completed')
    // Simulate the owner observing an abrupt process exit with no disposer.
    assert.deepEqual(readAttention(root),{...idle,working:1,unread:1})
    assert.equal(finishAttention(root,crashed),true)
    assert.deepEqual(readAttention(root),{...idle,failed:crashed?1:0,unread:1})
    assert.equal(finishAttention(root,true),false)
  }
})

const client=readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
const req=createRequire(import.meta.url)
function load({shell,document,localStorage}={}){
  let factory
  const requests=[]
  const spaces=[{id:'ws-a',name:'Map',runtime:{state:'running',busy:true}},{id:'ws-b',name:'Book',runtime:{state:'stopped'}},{id:'ws-c',name:'Archive',archived:true}]
  const counts={main:idle,'ws-a':{...idle,waiting:2,unread:1,working:1,failed:1},'ws-b':{...idle,waiting:1}}
  const window={__ModuleLoader__:{load:m=>{factory=m.factory}},dshHallShell:shell,localStorage,addEventListener(){},removeEventListener(){}}
  const sandbox={window,console,document,navigator:{language:'zh-CN'},clearTimeout,setTimeout:(...args)=>setTimeout(...args).unref(),
    fetch:async (url,init)=>{
      const route=url.replace('/dsh-isolated-workspaces','')
      requests.push([route,init?.body&&JSON.parse(init.body)])
      if(route==='/spaces')return Response.json({spaces})
      if(route==='/attention')return Response.json({counts})
      if(route==='/spaces/stop')return Response.json({ok:false,blocked:true,reason:'busy',activity:{busy:true}})
      if(route==='/monitor-queue?summary=1')return Response.json({ok:true,queue:[{kind:'fault',targetId:'ws-a',title:'Disk'},{kind:'approval',targetId:'ws-b'}]})
      return Response.json({ok:true,templates:[],events:[],history:[]})
    }}
  runInNewContext(client.replace(/return \{\s+name: PLUGIN_ID,/,'return { store, WorkspaceHallMain, LaunchBar, EntryReview, goHall, entryBack, followEntryView,'),sandbox)
  const api=factory(req)
  api.store.set({mode:'main',lang:'zh',spaces})
  return {...api,requests,spaces}
}
async function mount(t,Component,props){
  let tree
  await act(async()=>{tree=create(React.createElement(Component,props))})
  t.after(()=>act(async()=>{tree.unmount()}))
  const find=props=>tree.root.findByProps(props)
  const all=props=>tree.root.findAllByProps(props)
  const click=async props=>{
    const button=find(props)
    assert.ok(!button.props.disabled)
    await act(async()=>{await button.props.onClick()})
  }
  return {tree,find,all,click,ids:()=>tree.root.findAll(n=>!!n.props['data-entry-id']).map(n=>n.props['data-entry-id'])}
}
test('one row per instance, multi-workspace pick, single direct launch, two remembered layouts and no duplicate main',async t=>{
  const saved=new Map(),opens=[]
  const f=load({shell:{kind:'hall',main:async()=>({state:'running'}),openSpace:async id=>{opens.push(id)}},
    localStorage:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)}})
  const ui=await mount(t,f.WorkspaceHallMain)
  assert.deepEqual(ui.ids(),['main','ws-a','ws-b'])
  assert.equal(ui.all({'data-hall-role':'manage'}).length,1)
  assert.equal(ui.all({'data-entry-chooser':true}).length,0)
  assert.equal(ui.all({'data-entry-issue':'ws-a'}).length,1)
  assert.equal(ui.all({'data-entry-issue':'ws-b'}).length,0)
  assert.equal(ui.find({'data-entry-id':'ws-a'}).props.onClick,undefined)
  await ui.click({'data-entry-fold':true});assert.deepEqual(ui.ids(),['main'])
  await ui.click({'data-entry-summary':'waiting'});assert.deepEqual(opens,[])
  assert.equal(ui.find({'data-entry-pick':'ws-a'}).children.join(''),'Map 2')
  await ui.click({'data-entry-pick':'ws-b'})
  await ui.click({'data-entry-summary':'unread'});assert.deepEqual(opens,['ws-b','ws-a'])
  assert.ok(!f.requests.some(([path])=>path==='/attention/open'))
  await ui.click({'data-entry-layout':true});await ui.click({'data-entry-chooser':true})
  assert.deepEqual(ui.ids(),['ws-a','ws-b'])
  await ui.click({'data-entry-back':true});await ui.click({'data-entry-layout':true})
  assert.deepEqual(ui.ids(),['main'])
  assert.equal(JSON.parse(saved.get('dshws.layout.v2')).collapsed,true)
})
test('switcher does not restart busy work or force stop; guest asks the trusted hall for review',async t=>{
  const f=load()
  const ui=await mount(t,f.LaunchBar,{side:true,popup:true})
  await ui.click({'data-entry-reload':'ws-a'})
  assert.ok(!f.requests.some(([path])=>path==='/spaces/reload'))
  await ui.click({'data-entry-stop':'ws-a'})
  assert.deepEqual(f.requests.filter(([path])=>path==='/spaces/stop'),[['/spaces/stop',{id:'ws-a',force:false,immediate:true}]])
  assert.equal(f.store.state.busyConfirm.spaceId,'ws-a')
  const commands=[]
  const guest=load({shell:{kind:'space',main:async()=>({state:'running'}),list:async()=>[{id:'ws-a',name:'Map',state:'running'}],requestLifecycle:async(...args)=>{commands.push(args);return {ok:true,review:true}}}})
  guest.store.set({mode:'space',spaceInfo:{spaceId:'ws-x'}})
  const g=await mount(t,guest.LaunchBar,{side:true,popup:true})
  await g.click({'data-entry-stop':'ws-a'})
  assert.deepEqual(commands,[['ws-a','stop']])
  assert.ok(!guest.requests.some(([route])=>route==='/spaces/stop'))
})
test('only focused, opened main-view binding acknowledges a carried reminder; routes restore filters',async()=>{
  const document={visibilityState:'hidden',hasFocus:()=>true}
  const f=load({document})
  let check,openState='loading'
  const binding={session:{getSnapshot:()=>({openState}),subscribe:fn=>{check=fn;return ()=>{check=null}}}}
  const sessions={list:{getSnapshot:()=>({byId:{a:{id:'a',retainedBy:{mainView:1}}}}),subscribe:()=>()=>{}},binding:()=>binding}
  const release=f.followEntryView({get:()=>sessions})
  document.visibilityState='visible';check();assert.deepEqual(f.requests,[])
  openState='open';check();await tick();check();release()
  assert.deepEqual(f.requests.filter(([r])=>r==='/attention/open'),[['/attention/open',{sessionId:'a'}]])
  assert.equal(check,null)
  f.store.set({hallSubView:'events',monitorSpaceId:'ws-b',monitorSelection:{kind:'fault'}})
  f.goHall('details',{selectedDetailId:'ws-a'});f.entryBack()
  assert.equal(f.store.state.monitorSpaceId,'ws-b');assert.equal(f.store.state.monitorSelection.kind,'fault')
})
