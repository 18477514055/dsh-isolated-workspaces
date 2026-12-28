import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { setTimeout as delay } from 'node:timers/promises'
import { installSessionHub,isSpacePluginEnabled } from '../lib/session-hub-bridge.js'
import { activeHubId,verifiedCompanion } from '../lib/companion.js'
import { AXIS,HUB,installFixture,fixtureText } from './companion-fixture.mjs'

const legacy=['dsh-int-tool-visibility-gate','dsh-prompt-palette','dsh-agent-preset-swap','dsh-int-model-router','dsh-int-model-search']
const keys=['gate','prompts','presets','router','search','tags','context']
function put(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value))}

// Only Cordis services are simulated here. The registered code, routes, persistence,
// migration, client and shutdown belong to the unmodified, verified distribution.
class Context {
  services=new Map();listeners=new Map()
  provide(name,value){this.services.set(name,value)}
  get(name){return this.services.get(name)}
  on(event,fn){const list=this.listeners.get(event)??new Set();this.listeners.set(event,list);list.add(fn);return ()=>list.delete(fn)}
  emit(event,value){for(const fn of this.listeners.get(event)??[]) fn(value)}
  plugin(plugin){
    const child=Object.create(this)
    for(const key of plugin.inject??[]){assert.ok(this.services.has(key),key);child[key]=this.services.get(key)}
    const fiber={runtime:{name:plugin.name},state:1,uid:1}
    const load=Promise.resolve().then(()=>plugin.apply(child)).then(off=>{fiber.state=2;return off},err=>{fiber.state=3;throw err})
    let closing
    fiber.dispose=()=>closing??=load.then(off=>off?.()).finally(()=>{fiber.uid=null;fiber.state=4})
    fiber.then=(yes,no)=>load.then(()=>yes(),no)
    return fiber
  }
}
function fixture(t,Host=Context,label='space') {
  const main=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'axis-host-')),spaceHome=path.join(main,'workspaces',label)
  const profile=path.join(spaceHome,'profiles/web'),root=path.join(spaceHome,'plugin-data',AXIS)
  const ctx=new Host(),routes=new Map(),tools=new Map(),sections=new Map(),rows=[]
  const setBundles=(bundles=[])=>put(path.join(profile,'package.json'),{dependencies:{[AXIS]:'2.4.0'},dsh:{profile:{bundles}}})
  setBundles([AXIS]);const dir=installFixture(spaceHome)
  const add=(map,key,value)=>{assert(!map.has(key),`duplicate ${key}`);map.set(key,value);return ()=>map.delete(key)}
  ctx.provide('loader',{entries:()=>rows})
  ctx.provide('webServer',{register:r=>add(routes,r.path??r.prefix,r)})
  ctx.provide('tools',{register:t=>add(tools,t.name,t),get:name=>tools.get(name),getAll:()=>[],schemas:()=>[]})
  ctx.provide('systemPrompt',{section:s=>add(sections,s.name,s)})
  ctx.provide('subagents',{})
  ctx.provide('dshHomePath',(...parts)=>path.join(spaceHome,...parts));ctx.provide('profileContext',{home:spaceHome})
  const handle=installSessionHub({ctx,spaceHome,selection:'external'})
  let fiber
  async function start(){
    assert.equal(verifiedCompanion(spaceHome,AXIS),true)
    const plugin=await import(pathToFileURL(path.join(dir,'lib/index.js')).href)
    fiber=ctx.plugin({name:plugin.name,inject:plugin.inject,apply:child=>plugin.apply(child,{})})
    rows.push({options:{name:AXIS},fiber});await fiber
    assert.equal(handle.status,'ready');assert.equal(handle.id,AXIS)
  }
  async function stop(){if(fiber){await fiber.dispose();rows.splice(rows.findIndex(row=>row.fiber===fiber),1);fiber=null}}
  async function api(suffix,body){
    const url=`/${AXIS}/${suffix}`,req={url,method:body?'POST':'GET',headers:{'content-type':'application/json'},async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(body))}}
    let status,out
    assert.ok(routes.has(url),url)
    await routes.get(url).handler(req,{writeHead:s=>{status=s},end:text=>{out=JSON.parse(text)}})
    assert.equal(status,200,JSON.stringify(out));return out
  }
  t.after(async()=>{try{await stop();await handle.dispose();await ctx.fiber?.dispose()}finally{fs.rmSync(main,{recursive:true,force:true})}})
  return {main,spaceHome,profile,root,ctx,routes,tools,sections,handle,start,stop,api,rows,setBundles}
}
for(const label of ['normal','isolated'])test(`${label}: profile, effective loader and trusted owner remain separate`,async t=>{
  const f=fixture(t,Context,label), check=()=>isSpacePluginEnabled(f.ctx,f.spaceHome,AXIS)
  assert.equal(check(),false);assert.equal(activeHubId(f.spaceHome),null)
  const row={options:{name:AXIS},disabled:true,fiber:{uid:1,state:2}}
  f.rows.push(row);assert.equal(check(),false)
  row.disabled=false;assert.equal(check(),true);row.fiber.state=3;assert.equal(f.handle.status,'error')
  row.fiber.state=4;assert.equal(check(),false)
  f.ctx.plugin=()=>assert.fail('no shadow provider')
  const safe=installSessionHub({ctx:f.ctx,spaceHome:f.spaceHome,safeMode:true,selection:'external'})
  assert.equal(safe.status,'off');assert.ok(!fs.existsSync(f.root));await safe.dispose()
})
async function exercise(t,Host){
  const f=fixture(t,Host),fav=path.join(legacy[4],'favorites.json'),items=[{p:'local',m:'test'}]
  put(path.join(f.main,'plugin-data',fav),{items:[{p:'desktop',m:'forbidden'}]})
  put(path.join(f.spaceHome,'plugin-data',fav),{items})
  await f.start()
  const state=await f.api('state');assert.deepEqual(state.errors,{})
  assert.deepEqual(state.features,{...Object.fromEntries(keys.map(k=>[k,true])),singleEntry:false})
  assert.equal((await f.api('settings',{key:'singleEntry',enabled:true})).features.singleEntry,true)
  assert.deepEqual((await f.api('favorites.json')).items,items)
  assert.equal(fs.existsSync(path.join(f.main,'plugin-data',AXIS)),false)
  const count=f.routes.size;assert.ok(count>7);assert.ok(!f.tools.has('delegate'))
  assert.ok(f.routes.has(`/${AXIS}-router/diag.json`))
  for(const enabled of [false,true]){
    for(const key of keys){const s=await f.api('settings',{key,enabled});assert.equal(s.features[key],enabled);assert.deepEqual(s.errors,{})}
    assert.equal(f.routes.size,enabled?count:5)
  }
  await f.stop();assert.equal(f.handle.status,'disabled');assert.equal(f.routes.size+f.tools.size+f.sections.size,0)
  await f.start();assert.equal((await f.api('state')).report.copied,0)
  assert.equal((await f.api('state')).features.singleEntry,true);assert.equal(f.routes.size,count)
  await Promise.all([f.handle.dispose(),f.handle.dispose()]);assert.equal(f.routes.size,count,'workspace cannot dispose native provider')
  await f.stop();assert.equal(f.routes.size,0)
}
test('independent Axis: real modules, migration, restart and shutdown',t=>exercise(t,Context))
if(process.env.DSH_TEST_CORDIS){
  const native=await import(pathToFileURL(process.env.DSH_TEST_CORDIS).href)
  test('native Cordis: external fibers, routes and restart',t=>exercise(t,native.Context))
}
test('legacy module ownership defers registration until an actual loader change',async t=>{
  const f=fixture(t);f.setBundles([...legacy,AXIS]);const old=legacy.map(name=>({options:{name},disabled:false}))
  f.rows.push(...old);await f.start()
  assert.deepEqual(Object.keys((await f.api('state')).conflicts).sort(),keys.filter(k=>k!=='context').sort())
  assert.ok(!f.routes.has(`/${AXIS}-router/diag.json`))
  for(const row of old)row.disabled=true
  f.ctx.emit('internal/plugin',{runtime:{name:legacy[0]},uid:null})
  for(let i=0;i<40 && !f.routes.has(`/${AXIS}-router/diag.json`);i++)await delay(25)
  assert.deepEqual((await f.api('state')).conflicts,{});assert.ok(f.routes.has(`/${AXIS}-router/diag.json`))
})
test('no provider and third-party old name never mount a private replacement',async t=>{
  const f=fixture(t);f.setBundles([HUB]);put(path.join(f.profile,'node_modules',HUB,'package.json'),{name:HUB,version:'0.1.0'})
  f.rows.push({name:HUB,fiber:{uid:1,state:2}})
  // First observe a trusted but disabled installation, then an actually absent
  // provider. setBundles alone intentionally retains the Axis dependency.
  assert.equal(f.handle.id,AXIS);assert.equal(f.handle.status,'disabled')
  fs.renameSync(path.join(f.profile,'node_modules',AXIS),path.join(f.main,'removed-axis'))
  assert.equal(f.handle.id,null);assert.equal(f.handle.status,'unverified')
  assert.equal(f.routes.size,0);assert.ok(!fs.existsSync(f.root))
})
for(const [key,id] of [['hub',HUB],['axis',AXIS]])test(`${id} exposes one classic factory, no duplicate after native reload`,()=>{
  const source=fixtureText(key,'lib/client.js'),entries=[],modules={}
  const window={__ModuleLoader__:{modules,load:e=>{entries.push(e);modules[e.id]=e}}}
  runInNewContext(source,{window});runInNewContext(source,{window})
  assert.equal(entries.length,1);assert.equal(entries[0].id,id)
  const mod=entries[0].factory(()=>({}));assert.deepEqual([...mod.inject],['slots']);assert.equal(typeof mod.apply,'function')
})
