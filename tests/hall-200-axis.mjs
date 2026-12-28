import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { companionPins } from '../lib/companion-pins.js'
import { activeHubId,companionInventory,companionPlan,companionStatus,syncCompanionData,verifiedCompanion } from '../lib/companion.js'
import { installSessionHub } from '../lib/session-hub-bridge.js'
import { mountSpaceLedgerBridge,ensureSpaceLedgerInitialized,readSpaceLedgerSummary,resolveSpaceLedgerRoot } from '../lib/ledger-bridge.js'
import { installMainEnhancements } from '../lib/main-enhancements.js'
import { startModuleHealth } from '../lib/module-health.js'
import { promptRecovery } from '../lib/prompt-recovery.js'
import { sharedProjection,portableData,portableValue,pluginSources } from '../lib/plugin-settings.js'

const {axis,hub,ledger}=companionPins
const dir = file=>fs.mkdirSync(file,{recursive:true})
const put = (file,data)=>{dir(path.dirname(file));fs.writeFileSync(file,Buffer.isBuffer(data) || typeof data==='string' ? data : JSON.stringify(data))}
const get = file=>JSON.parse(fs.readFileSync(file,'utf8'))
const profile = (home,kind='web')=>path.join(home,'profiles',kind)
const pkg = (home,id,kind)=>path.join(profile(home,kind),'node_modules',id)
const data = (home,id,rel='')=>path.join(home,'plugin-data',id,rel)
const setProfile = (home,ids,kind='web',deps={},bundles=ids)=>put(path.join(profile(home,kind),'package.json'),{
  dependencies:{...Object.fromEntries(ids.map(id=>[id,'*'])),...deps},dsh:{profile:{bundles}},
})
function fixture(t) {
  const main=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws200-axis-')), home=path.join(main,'workspaces','ss')
  dir(home)
  t.after(()=>fs.rmSync(main,{recursive:true,force:true}))
  const rows=[]
  const ctx={get:key=>key==='loader'?{entries:()=>rows}:undefined,plugin(){throw Error('must not register another plugin')}}
  const space={id:'ss',primaryDir:path.join(main,'absent'),isolationMode:'normal',ledger:{autoInit:true},instancePolicy:{features:{hub:'external',ledger:'external'}}}
  return {main,home,space,ctx,rows}
}
const running = name=>({options:{name},fiber:{uid:1,state:2}})

test('missing companions: no downloads, project lookup, init, role prompts or alternate providers',async t=>{
  const {main,home,space,ctx}=fixture(t)
  const found=companionInventory(main)
  assert.equal(found.hub.reason,'missing');assert.equal(found.ledger.available,false)
  assert.equal(found.hub.id,axis.id); assert.match(found.hub.repository,/dsh-session-axis$/)
  assert.deepEqual(companionPlan(main,space).enabled,[])
  for(const selection of ['off','builtin','auto','external']) {
    const h=installSessionHub({ctx,spaceHome:home,selection})
    const l=await mountSpaceLedgerBridge({ctx,spaceHome:home,selection,getSpaceRecord:()=>space})
    for(const handle of [h,l]) {
      assert.equal(handle.status,selection==='off'?'off':'missing')
      await handle.dispose();assert.equal(handle.status,'off')
    }
  }
  assert.equal(ensureSpaceLedgerInitialized(space).ok,false)
  assert.equal(resolveSpaceLedgerRoot(space),null);assert.equal(readSpaceLedgerSummary(space).preview,'')
  assert.equal(fs.existsSync(space.primaryDir),false)
  assert.equal(fs.existsSync(path.join(home,'plugin-data')),false)
  const roles={prompt:()=> 'delegated only'},prompt=roles.prompt
  const mainAdapter=installMainEnhancements({mainHome:main,ctx,roles,getRecord:()=>({id:'main',instancePolicy:{features:{roles:true,preferences:true,hub:'external',ledger:'external'}}})})
  await Promise.resolve()
  assert.equal(mainAdapter.getRolePrompt('sid'),'');assert.equal(mainAdapter.status().features.roles,false)
  assert.equal(mainAdapter.status().hub.status,'missing');assert.equal(mainAdapter.status().ledger.status,'missing')
  assert.equal(roles.prompt,prompt);await mainAdapter.dispose()
})

test('display name, repository, version, live row, JSON and health map are not package provenance',t=>{
  const {main,home,space,ctx,rows}=fixture(t)
  for(const [root,kind] of [[main,'desktop'],[home,'web']]) {
    setProfile(root,[hub.id,axis.id,ledger.id],kind)
    for(const pin of [hub,axis,ledger]) {
      put(path.join(pkg(root,pin.id,kind),'package.json'),{name:pin.id,version:pin.version,repository:`18477514055/${pin.id}`})
      put(path.join(pkg(root,pin.id,kind),'lib/index.js'),"throw Error('must not execute')")
    }
    put(data(root,hub.id,'prompts/prompts.json'),{items:[{n:1,text:'not ours'}]})
  }
  rows.push(...[hub.id,axis.id,ledger.id].map(running))
  const inv=companionInventory(main)
  assert.equal(inv.hub.reason,'unverified');assert.equal(inv.ledger.reason,'unverified')
  const plan=companionPlan(main,space)
  assert.ok(!plan.managed.includes(hub.id));assert.deepEqual(plan.enabled,[])
  assert.equal(activeHubId(home),null);assert.equal(companionStatus(ctx,home,'hub').status,'unverified')
  const targets={active:new Set([hub.id])}
  const sources=pluginSources({mainHome:main,spaceHome:home,space,source:targets,target:targets,safe:()=>true,read:()=>assert.fail('read untrusted data')})
  assert.equal(sources.get('dsh-prompt-palette').files.length,0)
  const key=Symbol.for('dsh.moduleHealth.v1'), prev=globalThis[key]
  let calls=0
  globalThis[key]=new Map([[home,()=>{calls++;return {version:axis.version,modules:[]}}]])
  const stop=startModuleHealth({ctx,home})
  try {stop.sample();assert.equal(calls,0)} finally {stop(); if(prev===undefined) delete globalThis[key];else globalThis[key]=prev}
  assert.equal(promptRecovery({mainHome:main,space:{...space,sharedPluginData:['dsh-prompt-palette']}}).status,'unavailable')
})

test('portable settings project only general fields, preserving local sessions and rejecting malformed routes',()=>{
  const t={name:'review',taskRoutes:[{task:'review',provider:'p',model:'m'}]}
  const doc={templates:{t},defaultTemplateId:'t',sessions:{private:{disabled:true}}}
  assert.deepEqual(sharedProjection('router',doc),{templates:{t},defaultTemplateId:'t'})
  assert.deepEqual(portableData('router',doc),{templates:{t},defaultTemplateId:'t'})
  assert.throws(()=>sharedProjection('router',{...doc,defaultTemplateId:'missing'}))
  assert.throws(()=>sharedProjection('router',{templates:{t:{...t,mainModelNote:'private'}}}))
  assert.throws(()=>sharedProjection('router',{templates:{t:{...t,taskRoutes:[{}]}}}))
  assert.deepEqual(sharedProjection('picker',{items:[{p:'p',m:'m',account:'hidden'}]}),{items:[{p:'p',m:'m'}]})
  assert.equal(portableValue(sharedProjection('prompts',{items:[{n:1,text:'Bearer secret-value'}]})),false)
  assert.throws(()=>sharedProjection('context',{sessions:{}}))
})

// Release verification adds the locally staged upstream archives as test cases.
// They are never runtime dependencies and no code is imported from the archives.
const archive=pin=>process.env.DSH_COMPANION_FIXTURES
  ? path.join(process.env.DSH_COMPANION_FIXTURES,`${pin.id}-${pin.version}.tgz`)
  : new URL(`../.test-fixtures/${pin.id}-${pin.version}.tgz`,import.meta.url)
function extract(pin,dest) {
  const bytes=fs.readFileSync(archive(pin))
  assert.equal('sha512-'+createHash('sha512').update(bytes).digest('base64'),pin.integrity)
  const tar=gunzipSync(bytes,{maxOutputLength:32*1024*1024}), files=new Set(Object.keys(pin.files))
  for(let pos=0;pos+512<=tar.length && tar[pos];) {
    const name=tar.toString('utf8',pos,pos+100).split('\0')[0]
    assert.match(name,/^package\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/)
    const rel=name.slice(8)
    assert.ok(files.delete(rel));assert.ok([0,48].includes(tar[pos+156]))
    const n=parseInt(tar.toString('ascii',pos+124,pos+136),8);pos+=512
    assert.ok(Number.isSafeInteger(n) && n>=0 && pos+n<=tar.length)
    put(path.join(dest,rel),tar.subarray(pos,pos+n));pos+=Math.ceil(n/512)*512
  }
  assert.equal(files.size,0)
}
for(const pin of [hub,axis,ledger]) if(fs.existsSync(archive(pin))) test(`${pin.id} ${pin.version}: verified release, disabled main, hot load, failure, tamper`,t=>{
  const {main,home,ctx,rows,space}=fixture(t),kind=pin===ledger?'ledger':'hub'
  const src=pkg(main,pin.id,'desktop')
  setProfile(main,[pin.id],'desktop',{},[]);extract(pin,src)
  assert.equal(companionInventory(main)[kind].available,true)
  assert.equal(companionPlan(main,{...space,instancePolicy:{features:{}}}).enabled.length,0)
  assert.equal(companionPlan(main,{...space,instancePolicy:null}).enabled.length,0)
  assert.equal(companionPlan(main,space,{safeMode:true}).enabled.length,0)
  for (const isolationMode of ['normal','isolated']) assert.equal(companionPlan(main,{...space,isolationMode}).enabled[0].source,fs.realpathSync.native(src))
  setProfile(home,[pin.id]);dir(path.dirname(pkg(home,pin.id)));fs.symlinkSync(src,pkg(home,pin.id),'junction')
  const state=()=>companionStatus(ctx,home,kind).status
  assert.equal(state(),'disabled');rows.push(running(pin.id));assert.equal(state(),'ready')
  rows[0].fiber.state=3;assert.equal(state(),'error');rows[0].fiber.state=0;assert.equal(state(),'pending')
  rows[0].fiber.state=2;rows[0].disabled=true;assert.equal(state(),'disabled')
  rows[0].disabled=false;assert.equal(state(),'ready')
  put(path.join(src,'lib/index.js'),'changed');assert.equal(state(),'unverified')
  assert.equal(verifiedCompanion(main,pin.id,'desktop'),false)
})

if (fs.existsSync(archive(axis)) && fs.existsSync(archive(hub))) {
  test('two trusted active generations conflict; an unrelated namesake is not an owner',t=>{
    const {home,rows,ctx}=fixture(t)
    setProfile(home,[hub.id,axis.id]);for(const pin of [hub,axis])extract(pin,pkg(home,pin.id))
    rows.push(running(hub.id),running(axis.id))
    const h=installSessionHub({ctx,spaceHome:home,selection:'external'})
    assert.equal(h.status,'conflict');rows[0].disabled=true;assert.equal(h.id,axis.id)
    rows[0].disabled=false;put(path.join(pkg(home,hub.id),'package.json'),{name:hub.id,version:'0.1.0'})
    assert.equal(h.id,axis.id);assert.equal(h.status,'ready');h.dispose()
  })
  test('broken desktop junction: require both matching backup trees and the original pinned lock',t=>{
    const {main,home,space}=fixture(t)
    const id=hub.id,spec='file:'+path.join(main,`${id}-${hub.version}.tgz`).replaceAll('\\','/')
    const root=path.join(main,'safety','dsh-backup',`session-axis-${hub.version}-to-${axis.version}-1800000000000-deadbeef`)
    setProfile(main,[axis.id],'desktop');extract(axis,pkg(main,axis.id,'desktop'))
    setProfile(home,[id],'web',{[id]:spec});dir(path.dirname(pkg(home,id)))
    const prev=pkg(main,id,'desktop');extract(hub,prev);dir(root)
    fs.symlinkSync(prev,pkg(home,id),'junction');fs.renameSync(prev,path.join(root,'original-package'))
    const before=path.join(root,'before');extract(hub,path.join(before,'node_modules',id))
    put(path.join(before,'package.json'),get(path.join(profile(home),'package.json')))
    put(data(home,id,'prompts/prompts.json'),{items:[]})
    assert.ok(companionPlan(main,space).blocked.some(e=>e.reason==='unknown-legacy-data'))
    put(path.join(before,'pnpm-lock.yaml'),`packages:\n  ${id}@${spec}:\n    resolution: {integrity: ${hub.integrity}, tarball: ${spec}}\n`)
    const plan=companionPlan(main,{...space,instancePolicy:null})
    assert.equal(plan.enabled[0].id,axis.id);assert.ok(plan.managed.includes(id))
    assert.ok(!fs.existsSync(data(home,axis.id)))
    put(path.join(root,'original-package/lib/client.js'),'changed')
    assert.ok(!companionPlan(main,space).enabled.length)
  })
}

if(fs.existsSync(archive(axis))) test('sharing follows independent initialization; subsequent edits, receipts, sessions and concurrent changes',t=>{
  const {main,home,space}=fixture(t),id=axis.id
  setProfile(main,[id],'desktop',{},[]);setProfile(home,[id])
  extract(axis,pkg(main,id,'desktop'));extract(axis,pkg(home,id))
  const a=rel=>data(main,id,rel),b=rel=>data(home,id,rel)
  const router='router/routes.json',fav='picker/favorites.json'
  put(a(router),{version:1,sessions:{A:{}},templates:{a:{name:'first'}}});put(a(fav),{items:[{p:'p',m:'m'}]})
  const plan=companionPlan(main,space),sync=()=>syncCompanionData(main,home,plan)
  assert.equal(sync().status,'pending');assert.ok(!fs.existsSync(b('')))
  dir(b(''));assert.equal(sync().status,'ready');assert.deepEqual(get(b(router)).sessions,{})
  put(b(router),{...get(b(router)),sessions:{B:{}},templates:{a:{name:'second'}}})
  assert.equal(sync().status,'ready');assert.equal(get(a(router)).templates.a.name,'second');assert.deepEqual(get(a(router)).sessions,{A:{}})
  put(a(fav),{items:[]});put(b(fav),{items:[{p:'changed',m:'m'}]})
  assert.deepEqual(sync().conflicts,['picker']);assert.deepEqual(get(a(fav)).items,[])
  put(b('.inherit-v1/prompts.prompts.json.done'),'');put(a('prompts/prompts.json'),{items:[{n:1,text:'removed'}]})
  assert.ok(sync().conflicts.includes('prompts'));assert.ok(!fs.existsSync(b('prompts/prompts.json')))
})

if(fs.existsSync(archive(axis))) test('two spaces can share favorites before desktop ever starts; consumption never revives an old seed',t=>{
  const {main,home,space}=fixture(t),id=axis.id,other=path.join(main,'workspaces','tt')
  setProfile(main,[id],'desktop',{},[]);extract(axis,pkg(main,id,'desktop'))
  for(const dest of [home,other]) {
    setProfile(dest,[id]);extract(axis,pkg(dest,id));dir(data(dest,id))
  }
  const file=root=>data(root,id,'picker/favorites.json'),items=[{p:'p',m:'one'}]
  put(file(home),{items});put(data(home,id,'context/sessions/sid.json'),{private:true})
  const sync=dest=>syncCompanionData(main,dest,companionPlan(main,{...space,id:path.basename(dest)}))
  assert.equal(sync(home).status,'ready');assert.equal(sync(other).status,'ready')
  assert.deepEqual(get(file(other)).items,items);assert.ok(!fs.existsSync(data(other,id,'context')))
  assert.ok(!fs.existsSync(data(main,id)))
  dir(data(main,id));assert.equal(sync(home).status,'ready');assert.deepEqual(get(file(main)).items,items)
  fs.unlinkSync(file(main));assert.ok(sync(other).conflicts.includes('picker'));assert.ok(!fs.existsSync(file(main)))
})

if(fs.existsSync(archive(axis))) test('prompt recovery follows only this Axis generation, including undo and prior deletion receipt',t=>{
  const {main,home,space}=fixture(t),id=axis.id,old='dsh-prompt-palette'
  setProfile(home,[id]);extract(axis,pkg(home,id));dir(data(home,id))
  space.sharedPluginData=[old];put(path.join(home,'workspace.json'),space)
  put(data(main,old,'prompts.json'),{items:[{n:1,text:'public example'}]})
  fs.symlinkSync(data(main,old),data(home,old),'junction')
  const run=(action,fingerprint)=>promptRecovery({mainHome:main,space,action,fingerprint})
  const preview=run('preview');assert.equal(preview.providerId,id);assert.equal(preview.status,'available')
  const applied=run('apply',preview.fingerprint);assert.equal(applied.status,'applied')
  assert.ok(!fs.existsSync(data(home,hub.id)));assert.ok(applied.canUndo)
  assert.equal(run('rollback',applied.fingerprint).status,'restored')
  put(data(home,id,'.inherit-v1/prompts.prompts.json.done'),'')
  assert.equal(run('preview').reason,'hub_receipt')
  assert.ok(!fs.existsSync(data(home,id,'prompts/prompts.json')))
})
