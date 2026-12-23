// Offline: fake Host/desktop and synthetic update packages only. Never invoke Electron.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { SpaceHostManager, readSpaceScheduledTasks } from '../lib/host-manager.js'
import { OwnerManager } from '../lib/hall/owner-manager.js'
import { createDesktop } from '../lib/hall/desktop.js'
import { NAME, digest } from '../lib/hall/updates-package.js'

const id='ws-life', options={regenerate:false}, tick=()=>new Promise(resolve=>setImmediate(resolve))
function home(t) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'hall-life-'))
  t.after(()=>safeRemoveDir(root))
  return root
}
function fixture(t,Manager=SpaceHostManager) {
  const mainHome=home(t), space={id,primaryDir:mainHome}, children=[]
  const registry={mainHome,get:()=>space,list:()=>[space]}
  const m=new Manager({registry,executablePath:process.execPath,bootTimeoutMs:800})
  m.install.dshBinPath=import.meta.filename
  m.spawnChild=()=>{
    const c=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,stdout:new EventEmitter(),stderr:new EventEmitter(),signals:[]})
    c.kill=signal=>{c.signals.push(signal);return true}
    c.exit=()=>{c.exitCode=0;c.emit('exit',0,null)}
    c.ready=()=>c.stdout.emit('data','dsh web: http://127.0.0.1:21415/?token=fixture\n')
    children.push(c);return c
  }
  t.after(()=>{for(const c of children)if(c.exitCode===null)c.exit()})
  return {m,children,space,mainHome}
}

test('synchronous spawn failure clears starting and accepts a clean retry',async t=>{
  const {m,children}=fixture(t), spawn=m.spawnChild
  m.spawnChild=()=>{throw Error('spawn failed')}
  await assert.rejects(m.start(id,options),/spawn failed/)
  assert.equal(m.getStatus(id).state,'crashed');assert.equal(m.getStatus(id).terminationReason,'spawn-error')
  assert.equal(m.instances.get(id).startPromise,null);assert.equal(m.instances.get(id).mcpProxyToken,'')
  m.spawnChild=spawn
  const start=m.start(id,options);await tick();children[0].ready();assert.equal((await start).state,'running')
})

test('stop coalesces, ignores late readiness and never labels cancellation a crash',async t=>{
  const {m,children}=fixture(t)
  const start=m.start(id,options), c=children[0], ended=start.then(v=>v.state,e=>e.message)
  const a=m.stop(id), b=m.stop(id)
  c.ready();const during=m.getStatus(id);c.exit();await Promise.all([a,b])
  assert.equal(during.state,'stopping');assert.equal(during.launchUrl,null)
  assert.deepEqual(c.signals,['SIGTERM']);assert.match(await ended,/停止/)
  assert.equal(m.getStatus(id).state,'stopped')
})

test('background keepalive sweep never replaces or hides an already open safe Host',async t=>{
  const {m,space}=fixture(t);space.keepAlive=true
  m.instances.set(id,{spaceId:id,state:'running',safeMode:true})
  let starts=0;m.start=async()=>{starts++}
  await m.startKeepAliveSpaces()
  assert.equal(starts,0);assert.equal(m.getStatus(id).state,'running')
})

test('a reload cannot transfer an idle check to a freshly started instance',async t=>{
  const {m}=fixture(t)
  let stopped=false
  m.stop=async()=>{stopped=true};m.start=async()=>({state:'running'})
  const reload=m.reload(id)
  m.instances.set(id,{spaceId:id,state:'running',busy:true})
  await assert.rejects(reload,/空闲/);assert.equal(stopped,false)
})

test('a late tab close cannot stop a reopened Host or its replacement',async t=>{
  for(const replace of [false,true]){
    const {m}=fixture(t), inst={spaceId:id,state:'running',safeMode:false}
    m.instances.set(id,inst)
    const gate=Promise.withResolvers();m.inspectSpaceActivity=()=>gate.promise
    const close=m.closeTab(id,{immediate:true})
    if(replace)m.instances.set(id,{...inst})
    await m.start(id);gate.resolve({hasBlockingWork:false,scheduledTasks:[],activeJobs:[]})
    assert.equal((await close).blocked,true);assert.equal(m.getStatus(id).state,'running')
  }
})

test('older idle probe cannot erase newer busy or approve a replaced Host',async t=>{
  const {m}=fixture(t), inst={spaceId:id,state:'running',origin:'http://127.0.0.1:21415'}
  m.instances.set(id,inst)
  let gate=Promise.withResolvers(), calls=0
  const activity=busy=>Response.json({ok:true,busy,activeTurns:busy?1:0,activeJobs:[]})
  t.mock.method(globalThis,'fetch',()=>++calls===2?activity(true):gate.promise)
  const old=m.inspectSpaceActivity(id)
  assert.ok((await m.inspectSpaceActivity(id)).busy)
  gate.resolve(activity(false));assert.ok((await old).hasBlockingWork);assert.ok(m.getStatus(id).busy)
  gate=Promise.withResolvers();const later=m.inspectSpaceActivity(id)
  m.instances.set(id,{...inst,remoteBusy:false});gate.resolve(activity(false))
  assert.ok((await later).unknown)
})

test('RRULE schedules are recognized, inactive and ended entries do not block stop',t=>{
  const {mainHome}=fixture(t),dir=path.join(resolveSpaceHome(mainHome,id),'storages')
  fs.mkdirSync(dir,{recursive:true})
  const enabled={rrule:'FREQ=DAILY',active:true,scheduledAt:'2030-01-01T00:00:00Z'}
  fs.writeFileSync(path.join(dir,'schedule.json'),JSON.stringify({tables:{tasks:{enabled,
    paused:{...enabled,prompt:'test',active:false}, ended:{...enabled,prompt:'test',status:'ended'}}}}))
  assert.deepEqual(readSpaceScheduledTasks(mainHome,id),[{id:'enabled',title:'enabled',cron:enabled.rrule,nextRunAt:enabled.scheduledAt}])
})

test('adopted Host exit clears remote busy as well as the previous launch address',t=>{
  const {m}=fixture(t,OwnerManager), channel=new EventEmitter()
  const pid=99999999, kill=process.kill
  t.mock.method(process,'kill',(target,signal)=>{if(target===pid&&signal===0)throw Object.assign(Error(),{code:'ESRCH'});return kill(target,signal)})
  m.adopt(channel,{spaceId:id,pid,generation:'fixture',startedAt:Date.now(),launchUrl:'http://127.0.0.1:21415/?token=fixture'})
  m.instances.get(id).remoteBusy=true;channel.emit('close')
  assert.equal(m.getStatus(id).state,'crashed');assert.equal(m.getStatus(id).busy,false);assert.equal(m.getStatus(id).origin,null)
})

test('standalone reconnect reads safe mode before open; current idle overrides previous remote busy',async t=>{
  const {startHall}=await import('../lib/hall/standalone.js')
  const mainHome=home(t);let online=false, mode, busy=true
  const service=await startHall({mainHome,onMain:()=>{}},async({registry})=>{
    const project=path.join(mainHome,'project');fs.mkdirSync(project)
    registry.create({id,name:'Life',primaryDir:project,ledger:{autoInit:false}})
    const hostManager=new SpaceHostManager({registry,executablePath:process.execPath})
    hostManager.getStatus=()=>online?{state:'running',safeMode:true,busy}:{state:'starting',busy:true}
    hostManager.start=async(_,opts)=>{mode=opts.safeMode;return {state:'running'}}
    hostManager.inspectSpaceActivity=async()=>{busy=false;return {busy:false}}
    return {hostManager,ensure:async()=>{online=true},close(){},setMainProxyUrl(){}}
  })
  t.after(()=>service.close())
  await service.open(id);assert.equal(mode,true)
  assert.equal((await service.list({inspect:true}))[0].busy,false)
})

test('desktop announces main focus, retains the previous workspace, and ignores retired renderer events',async t=>{
  const views=[];let handle, main, facts, port=20001
  class Contents extends EventEmitter {
    messages=[]
    send(event,value){this.messages.push([event,value])}
    isDestroyed(){return !!this.closed}
    close(){this.closed=true}
    setWindowOpenHandler(){} focus(){}
    invoke(...args){return handle({sender:this,senderFrame:this.mainFrame},...args)}
    async loadURL(url){this.mainFrame={url,origin:new URL(url).origin};if(url.endsWith('#once'))await this.invoke('ready')}
    getURL(){return this.mainFrame.url}
  }
  class View {
    constructor(){this.webContents=new Contents();views.push(this.webContents)}
    setBounds(){}setVisible(){}
  }
  class Window extends EventEmitter {
    contentView={addChildView(){},removeChildView(){}}
    isDestroyed(){return false} isMinimized(){return false} isVisible(){return this.visible}
    show(){this.visible=true} hide(){this.visible=false} focus(){} destroy(){} setTitle(){} getContentSize(){return [1024,768]}
  }
  const native={mainHome:home(t),facts:()=>facts,mainWindow:()=>main,primary:()=>main,
    BrowserWindow:Window,WebContentsView:View,ipcMain:{handle:(_,fn)=>{handle=fn},removeHandler(){}},
    busy:()=>false,blocked:()=>false,mandatory:()=>false,locale:()=> 'en',relabel(){},onFocus(){},sessionEnd(){},
    session:{fromPartition:()=>({setPermissionCheckHandler(){},setPermissionRequestHandler(){}})},
    async start(){main=new Window();main.show();facts={pid:99,origin:'http://127.0.0.1:20000'}}}
  const row=()=>({id,state:'running',origin:'http://127.0.0.1:'+port})
  const d=createDesktop(native,async()=>({origin:'http://127.0.0.1:20002',url:'http://127.0.0.1:20002/#once',
    async list(){return [row()]},async open(){return {...row(),launchUrl:row().origin+'/?token=fixture'}},mainChanged(){},close(){}}))
  t.after(()=>d.close(false));await d.boot();const [hall]=views
  await hall.invoke('open',id);const old=views.at(-1)
  await hall.invoke('main','start')
  assert.deepEqual(await hall.invoke('tabs'),{ok:true,activeId:'main',openIds:[id]})
  assert.deepEqual(hall.messages.filter(([event])=>event.endsWith(':active-changed')).at(-1),['dsh-workspaces:active-changed','main'])
  port=20003;await hall.invoke('open',id);const next=views.at(-1)
  assert.notEqual(old,next);old.emit('render-process-gone');assert.equal(next.isDestroyed(),false)
  await hall.invoke('close',id)
  assert.equal(hall.messages.filter(([event])=>event.endsWith(':active-changed')).at(-1)[1],'main')
})

// Tiny ustar fixture, no network, package manager or actual restart.
function pack(entries) {
  const blocks=[]
  for(const [key,body] of Object.entries(entries)) {
    const data=Buffer.from(body), head=Buffer.alloc(512)
    head.write('package/'+key);head.write(data.length.toString(8),124);head.fill(32,148,156);head.write('0',156);head.write('ustar',257)
    head.write(head.reduce((sum,b)=>sum+b,0).toString(8).padStart(6,'0')+'\0',148)
    blocks.push(head,data,Buffer.alloc((512-data.length%512)%512))
  }
  return gzipSync(Buffer.concat([...blocks,Buffer.alloc(1024)]))
}
async function updateFixture(t) {
  const mainHome=home(t),profile=path.join(mainHome,'profiles/desktop'),entry=path.join(profile,'node_modules',NAME)
  const manifest=version=>JSON.stringify({name:NAME,version,type:'module',main:'lib/index.js',exports:{'.':'./lib/index.js','./client':'./lib/client.js'},dsh:{bundle:{patch:'./cordis.patch.yml'},client:{platform:'web'}}})
  const files={'package.json':manifest('1.0.0'),'lib/index.js':'// fixture','lib/client.js':'// fixture','lib/hall/standalone.js':'// fixture','lib/hall/updates.client.js':'// fixture','cordis.patch.yml':'[]'}
  for(const key of ['lib/fs-utils.js','lib/hall/updates.js','lib/hall/updates-package.js'])files[key]=fs.readFileSync(new URL('../'+key,import.meta.url))
  for(const [key,body] of Object.entries(files)){const p=path.join(entry,key);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,body)}
  fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({dependencies:{[NAME]:'1.0.0'},dsh:{profile:{bundles:[NAME]}}}))
  const data=pack({...files,'package.json':manifest('2.0.0')}), row={name:NAME,version:'2.0.0',dist:{integrity:digest(data)}}
  t.mock.method(globalThis,'fetch',async url=>url.endsWith('.tgz')?new Response(data):Response.json({name:NAME,versions:{'2.0.0':row}}))
  const {createUpdates}=await import(pathToFileURL(path.join(entry,'lib/hall/updates.js')))
  let count=0
  const client=path.join(entry,'lib/client.js'),lock=path.join(profile,'.hall-update.lock')
  const api=createUpdates({mainHome,isStandalone:true,async restartMain(){
    if(++count===1)return {ok:false}
    const challenge=JSON.parse(fs.readFileSync(path.join(lock,'challenge.json')))
    fs.writeFileSync(path.join(lock,challenge.id),JSON.stringify({version:challenge.version,pid:123}))
    fs.appendFileSync(client,'// concurrent edit')
    return {ok:true,state:'running',pid:123}
  }})
  const ui={source:'ui'},plan=await api.dispatch({action:'check'},ui)
  assert.ok(plan.token)
  return {client,lock,install:()=>api.dispatch({action:'install',confirm:true,token:plan.token},ui),count:()=>count}
}
test('check-to-install local edits invalidate the reviewed update',async t=>{
  const f=await updateFixture(t);fs.appendFileSync(f.client,'// local')
  assert.equal((await f.install()).last.outcome,'failed');assert.equal(f.count(),0)
  assert.equal(fs.readFileSync(f.client,'utf8'),'// fixture// local');assert.ok(!fs.existsSync(f.lock))
})
test('rollback with valid receipt but mutated old files does not report verified success',async t=>{
  const f=await updateFixture(t);const result=await f.install()
  assert.equal(f.count(),2);assert.equal(result.last.outcome,'recoveryRequired');assert.ok(fs.existsSync(f.lock))
  assert.match(fs.readFileSync(f.client,'utf8'),/concurrent edit/)
})
