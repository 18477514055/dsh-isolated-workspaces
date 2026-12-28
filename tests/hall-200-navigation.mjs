// No Electron process: connect the production preload, desktop handler, and
// mounted hall event listener in memory. No official patch or profile needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import React from 'react'
import {createDesktop} from '../lib/hall/desktop.js'

const bridge=readFileSync(new URL('../lib/hall/preload-bridge.cjs',import.meta.url),'utf8')
const client=readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
function attach(wc,kind){
  const target=new EventTarget(), activation={isActive:true}, events=new EventEmitter()
  const electron={contextBridge:{exposeInMainWorld(name,api){target[name]=api}},
    ipcRenderer:Object.assign(events,{invoke:(channel,...args)=>wc.invoke(...args)})}
  wc.send=(channel,value)=>events.emit(channel,{},value)
  runInNewContext(bridge,{require:()=>electron,process:{isMainFrame:true,argv:['--dsh-hall-view='+kind]},
    navigator:{userActivation:activation},window:target,CustomEvent})
  let factory
  target.__ModuleLoader__={load:m=>{factory=m.factory}}
  const dom={createRoot:()=>({render(){},unmount(){}})}
  runInNewContext(client.replace(/return \{\s+name: PLUGIN_ID,/,'return {store,openHallView,'),{
    window:target,document:{getElementById:()=>({})},fetch:async url=>Response.json(url.endsWith('/spaces')?{ok:true,spaces:[]}:{ok:true}),
    setTimeout:(...args)=>setTimeout(...args).unref(),clearTimeout,console,
  })
  const api=factory(name=>name==='react'?React:dom)
  api.store.set({mode:kind==='space'?'space':'main'})
  return {api,activation,shell:target.dshHallShell}
}
async function fixture(t){
  let handle
  const views=[],origin='http://127.0.0.1:10711',rows=['ws-first','ws-next'].map((id,i)=>({id,name:id,state:'running',origin:'http://127.0.0.1:'+(10712+i)}))
  class Contents extends EventEmitter {
    async loadURL(url){this.mainFrame={url,origin:new URL(url).origin};if(url.startsWith(origin+'/'))await this.invoke('ready')}
    invoke(...args){return handle({sender:this,senderFrame:this.mainFrame},...args)}
    getURL(){return this.mainFrame.url}
    send(){} focus(){} setWindowOpenHandler(){} close(){this.closed=true} isDestroyed(){return !!this.closed}
  }
  class View {
    constructor(){this.webContents=new Contents();views.push(this.webContents)}
    setVisible(){} setBounds(){}
  }
  class Win extends EventEmitter {
    contentView={addChildView(){},removeChildView(){}}
    show(){this.visible=true} hide(){this.visible=false} focus(){} setTitle(){} destroy(){this.closed=true}
    isVisible(){return this.visible} isDestroyed(){return !!this.closed} isMinimized(){return false} getContentSize(){return [1200,900]}
  }
  const native={BrowserWindow:Win,WebContentsView:View,ipcMain:{handle(k,f){handle=f},removeHandler(){}},
    session:{fromPartition:()=>({setPermissionCheckHandler(){},setPermissionRequestHandler(){}})},
    locale:()=> 'zh-CN',busy:()=>false,blocked:()=>false,mandatory:()=>false,mainWindow(){},facts(){},primary(){},
    onFocus(){},relabel(){},sessionEnd(){},start(){assert.fail('navigation started Main')},stop(){assert.fail('navigation stopped Main')}}
  const desktop=createDesktop(native,async()=>({origin,freshUrl:()=>origin+'/#fixture',close(){},mainChanged(){},
    list:async()=>rows,open:async id=>{const row=rows.find(s=>s.id===id);return {...row,launchUrl:row.origin+'/?token=fixture'}}}))
  t.after(()=>desktop.close(true));await desktop.boot()
  const hall=attach(views[0],'hall'), release=hall.api.mountHall({})
  t.after(release)
  await hall.shell.openSpace(rows[0].id)
  return {hall,guest:attach(views[1],'space'),wc:views[1],rows}
}

test('current workspace opens only its own Overview or Tools, not an arbitrary destination',async t=>{
  const {hall,guest}=await fixture(t)
  const state=()=>hall.api.store.state
  guest.api.store.set({monitorFocus:'tools',monitorSpaceId:'ws-next',sidebarWidth:243})
  await guest.api.openHallView('events')
  assert.equal(state().hallSubView,'events');assert.equal(state().monitorFocus,'tools')
  assert.equal(state().monitorSpaceId,'ws-first');assert.equal(state().hallOwner,'ws-first')
  assert.equal(state().hallSidebar,false)
  await guest.shell.showHall({monitorFocus:'overview',spaceId:'ws-next',subView:'settings',lifecycle:{id:'ws-next',action:'stop'}})
  assert.equal(state().monitorFocus,'overview');assert.equal(state().monitorSpaceId,'ws-first');assert.equal(state().entryLifecycle,null)
  await guest.api.openHallView('home');assert.equal(state().hallSubView,'home')
})
test('activation, foreground, sender identity and narrow values are required by the navigation channel',async t=>{
  const {hall,guest,wc}=await fixture(t)
  guest.activation.isActive=false
  await assert.rejects(guest.shell.showHall({monitorFocus:'tools'}))
  guest.activation.isActive=true
  await assert.rejects(guest.shell.showHall({monitorFocus:'history'}))
  await assert.rejects(wc.invoke('hall',200,{monitorFocus:'overview',spaceId:'ws-next'}))
  await assert.rejects(wc.invoke('hall',{width:200},'tools'))
  await assert.rejects(wc.invoke('hall',200,'settings'))
  await assert.rejects(hall.shell.showHall({monitorFocus:'overview'}))
  await hall.shell.openSpace('ws-next')
  await assert.rejects(guest.shell.showHall({monitorFocus:'overview'}))
  assert.equal(hall.api.store.state.hallSubView,'home')
})
test('guest lifecycle requests route to review without dispatching an operation',async t=>{
  const {hall,guest,rows}=await fixture(t)
  rows[1].busy=true
  await assert.rejects(guest.shell.requestLifecycle('ws-next','reload'),/SPACE_BUSY/)
  await assert.rejects(guest.shell.requestLifecycle('ws-next','force'))
  assert.equal((await guest.shell.requestLifecycle('ws-next','stop')).review,true)
  assert.deepEqual(hall.api.store.state.entryLifecycle,{id:'ws-next',action:'stop'})
  assert.equal(rows[1].state,'running')
})

test('late restored language refreshes native sidebar snapshots without unmounting panels or leaving duplicate seats',async()=>{
  let factory,lang='zh'
  const window=Object.assign(new EventTarget(),{CustomEvent,localStorage:{getItem:()=>lang},__ModuleLoader__:{load:m=>{factory=m.factory}}})
  const document=Object.assign(new EventTarget(),{getElementById:()=>({}),documentElement:{setAttribute(){},removeAttribute(){}}})
  const panels=new Map(),labels=new Map(), registrations=[]
  const ctx={get(){},slots:{inject:(name,fn)=>fn(),register(options,component){
    const {name,id,key}=options
    if(name==='main'){panels.set(key,component);return ()=>panels.delete(key)}
    if(name!=='sidebar.panellist')return ()=>{}
    assert.equal(labels.has(id),false)
    labels.set(id,options.label());registrations.push(id)
    return async()=>{await Promise.resolve();labels.delete(id)}
  }}}
  runInNewContext(client,{window,document,console,fetch:async url=>Response.json(url.endsWith('/health')?{ok:true,mode:'space'}:{ok:true}),setTimeout,clearTimeout})
  const dispose=factory(name=>name==='react'?React:{}).apply(ctx)
  const key='dsh-workspaces-space-settings'
  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  function switchLang(next){lang=next;window.dispatchEvent(Object.assign(new Event('storage'),{key:'dsh-workspaces/lang'}))}
  await settle()
  const initial=panels.get(key)
  assert.ok(initial);assert.equal(labels.get(key),'空间设置')
  switchLang('en');await settle()
  assert.equal(labels.get(key),'Workspace Settings');assert.equal(labels.get('dsh-workspaces-hall'),'Workspaces')
  assert.equal(labels.size,2);assert.equal(panels.get(key),initial)
  switchLang('zh');switchLang('en');await settle()
  assert.equal(labels.get(key),'Workspace Settings');assert.equal(labels.size,2)
  await dispose();const count=registrations.length
  switchLang('zh');await settle();assert.equal(labels.size,0);assert.equal(registrations.length,count)
})
