// Native desktop selection, loading and health are different facts. Only
// temporary profiles and real SRI-verified companion packages are used here.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { newPolicy,policyOf } from '../lib/instance-policy.js'
import { installMainEnhancements } from '../lib/main-enhancements.js'
import { readMainCompanions,saveMainCompanions } from '../lib/companion-settings.js'
import { installFixture,AXIS,HUB,LEDGER } from './companion-fixture.mjs'

const gate='dsh-int-tool-visibility-gate',preset='dsh-agent-preset-swap'
const row=name=>({options:{name},fiber:{uid:1,state:2}})
function put(file,data){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(data))}
function fixture(t,features,legacy=false){
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'ws-main-external-')))
  const mainHome=path.join(root,'home'),project=path.join(root,'project'),desktop=path.join(mainHome,'profiles','desktop')
  const file=path.join(desktop,'package.json'),saved=path.join(mainHome,'plugin-data','dsh-isolated-workspaces','main-instance.json')
  for(const dir of [mainHome,project])fs.mkdirSync(dir)
  const rec={id:'main',name:'Main',primaryDir:project,extraDirs:[],context:{},...(legacy?{}:{instancePolicy:newPolicy({features})})}
  const log={probe:0,register:0,plugin:0,dispose:0,prompt:0,restrict:0},listeners=new Map(),entries=[]
  const tools={visible:()=>['read','write','pwsh','apply_patch','mcp__server__tool'],names:()=>({known:tools.visible(),restrictable:tools.visible()}),
    getAll:()=>tools.visible(),register(){log.register++;return ()=>{}},restrict(){log.restrict++;return ()=>{}}}
  const ctx={tools,loader:{entries:()=>entries},get(k){if(k==='loader'){log.probe++;return this.loader}return k==='tools'?tools:null},
    on(name,fn){const set=listeners.get(name)??new Set();listeners.set(name,set);set.add(fn);return ()=>{set.delete(fn);if(!set.size)listeners.delete(name)}},
    inject(){return ()=>{}},plugin(){log.plugin++;throw Error('A workspace adapter cannot own desktop plugins')},logger:{warn(){},info(){}}}
  const dispose=()=>log.dispose++,prompt=()=>{log.prompt++;return 'delegated only'},roles={prompt,dispatch(){return {ok:true}},dispose}
  const studio={dispose,dispatch(){throw Error('not called')}},contextEngine={isContextEnabled:()=>policyOf(rec).features.context,dispose}
  const adapters=[]
  t.after(async()=>{try{for(const a of adapters)await a.dispose()}finally{fs.rmSync(root,{recursive:true,force:true})}})
  const install=(overrides={})=>{
    const adapter=installMainEnhancements({ctx,mainHome,roles,studio,contextEngine,getRecord:()=>rec,...overrides})
    adapters.push(adapter);return adapter
  }
  const profile=(bundles,dependencies=Object.fromEntries(bundles.map(k=>[k,'*'])))=>put(file,{dependencies,dsh:{profile:{bundles}}})
  const add=key=>installFixture(mainHome,key,'desktop')
  function noOwnership(){
    assert.equal(log.register,0);assert.equal(log.plugin,0);assert.equal(log.dispose,0);assert.equal(log.prompt,0)
    assert.equal(roles.prompt,prompt,'do not modify the hall role manager')
    assert.deepEqual(fs.readdirSync(project),[])
    for(const leaf of ['.dsh-ledger.json','.ledger-memory.json','LEDGER.md','JOURNAL.md']) assert.ok(!fs.existsSync(path.join(mainHome,leaf)))
  }
  return {mainHome,root,project,desktop,file,saved,rec,ctx,roles,log,listeners,entries,install,profile,add,noOwnership}
}

for(const legacy of [true,false])test(`legacy=${legacy}: absent native selection is inert even with forged loader rows`,async t=>{
  const f=fixture(t,{},legacy)
  f.entries.push(...[gate,preset,HUB,AXIS,LEDGER].map(row))
  const enh=f.install(),s=enh.status()
  assert.equal(s.legacy,legacy);assert.equal(s.mode,'main');assert.equal(s.ok,true);assert.equal(s.needsReload,false)
  if(legacy)assert.equal(s.applied,null)
  for(const key of ['gate','hub','ledger','preset']){
    assert.equal(s[key].attached,false);assert.equal(s[key].status,legacy?'legacy':'off');assert.equal(s.installed[key],false)
    assert.equal(s[key].selection,'off');assert.equal(enh.handles[key],null)
  }
  assert.equal(s.roles.enabled,false);assert.equal(s.preferences.available,false);assert.equal(s.roles.available,false)
  assert.equal(enh.getRolePrompt('s','x'),'');assert.equal(enh.rolePrompt('s','x'),'');assert.equal(s.guide.enabled,true)
  assert.equal(s.context.readOnly,true);assert.equal(s.context.status,legacy?'legacy':'read-only')
  assert.equal(f.log.probe,0);assert.equal(f.listeners.size,0);assert.deepEqual(fs.readdirSync(f.mainHome),[])
  await enh.dispose();await enh.dispose();assert.equal(enh.status().disposed,true);f.noOwnership()
})

test('desktop native providers override stale off without policy writes; web and same-name third party do not count',async t=>{
  const f=fixture(t,{gate:'builtin',preset:'builtin',hub:'off',ledger:'off',context:true,roles:true})
  f.add('axis');f.add('ledger');f.profile([gate,preset,AXIS,HUB,LEDGER])
  put(path.join(f.desktop,'node_modules',HUB,'package.json'),{name:HUB,version:'0.1.0'})
  f.entries.push(...[gate,preset,AXIS,HUB,LEDGER].map(row))
  const before=fs.readFileSync(f.file),enh=f.install();await Promise.resolve()
  const s=enh.status()
  assert.deepEqual(s.features,readMainCompanions(f.mainHome,policyOf(f.rec)).features)
  for(const key of ['gate','preset']){
    assert.equal(s[key].selection,'builtin');assert.equal(s[key].status,'conflict');assert.equal(s[key].externalAlsoInstalled,true)
    assert.equal(s[key].attached,false);assert.equal(enh.handles[key],null)
  }
  for(const [key,id] of [['hub',AXIS],['ledger',LEDGER]]){
    assert.equal(s.applied[key],'external');assert.equal(s[key].id,id);assert.equal(s[key].status,'ready')
    assert.equal(s[key].provider,'external');assert.equal(s.installed[key],true)
  }
  assert.deepEqual(enh.hubStatus(),s.hub);assert.equal(s.needsReload,false)
  assert.equal(s.context.status,'active');assert.equal(s.roles.enabled,false);assert.equal(enh.rolePrompt('s'), '')
  assert.equal(f.listeners.size,0);assert.deepEqual(fs.readFileSync(f.file),before);assert.ok(!fs.existsSync(f.saved))
  await enh.dispose();assert.equal(enh.hubStatus().status,'disposed');f.noOwnership()
})

test('legacy policy observes verified running native owners but never creates a second provider',async t=>{
  const f=fixture(t,{},true);f.add('hub');f.profile([HUB]);f.entries.push(row(HUB))
  const enh=f.install();assert.equal(enh.status().legacy,true);assert.equal(enh.status().applied,null)
  assert.equal(enh.hubStatus().id,HUB);assert.equal(enh.hubStatus().status,'ready');assert.equal(enh.status().features.hub,'external')
  assert.equal(enh.status().needsReload,false);assert.equal(f.listeners.size,0)
  const prev=readMainCompanions(f.mainHome,policyOf(f.rec))
  saveMainCompanions(f.mainHome,prev,{features:{hub:'off'}},()=>true)
  assert.equal(enh.status().needsReload,true);assert.equal(enh.features.hub,'off')
  assert.equal(enh.hubStatus().status,'ready','native owner remains live until unload')
  f.entries.length=0;assert.equal(enh.hubStatus().status,'disabled');f.noOwnership()
})

test('loader-disabled standalone preset releases ownership; old web or space lists cannot override main',async t=>{
  const f=fixture(t,{preset:'builtin',gate:'builtin'});f.profile([preset])
  f.rec.plugins=[gate]
  put(path.join(f.mainHome,'profiles','web','package.json'),{dsh:{profile:{bundles:[gate]}}})
  f.entries.push({...row(preset),disabled:true})
  const enh=f.install(),s=enh.status()
  assert.equal(s.preset.provider,'builtin');assert.equal(s.preset.status,'ready');assert.ok(s.preset.attached)
  assert.equal(s.gate.provider,'builtin');assert.equal(s.gate.status,'ready');assert.ok(s.gate.attached)
  assert.ok(f.listeners.size>0);await enh.dispose();assert.equal(f.listeners.size,0);f.noOwnership()
})

test('late native activation changes status without a shadow provider or mutating boot settings',async t=>{
  const f=fixture(t,{});f.profile([])
  const enh=f.install();assert.equal(enh.hubStatus().status,'off')
  f.add('axis');f.profile([],{[AXIS]:'2.4.0'});assert.equal(enh.status().needsReload,false)
  f.profile([AXIS]);assert.equal(enh.status().needsReload,true)
  assert.equal(enh.status().installed.hub,false,'a bundle is not a running plugin')
  fs.mkdirSync(path.join(f.mainHome,'plugin-data',AXIS),{recursive:true});f.entries.push(row(AXIS))
  assert.equal(enh.hubStatus().status,'ready');assert.equal(enh.status().hub.id,AXIS)
  assert.equal(enh.status().applied.hub,'off');assert.equal(enh.handles.hub,null)
  await enh.dispose();f.noOwnership()
})

for(const selection of ['auto','external','builtin'])test(`${selection}: genuine providers, loading transitions, dual-generation conflict and tamper`,async t=>{
  const f=fixture(t,{gate:'auto',preset:'auto',ledger:selection,hub:selection})
  for(const key of ['axis','hub','ledger'])f.add(key)
  f.profile([gate,preset,LEDGER,AXIS,HUB]);const a=row(AXIS),b=row(HUB),l=row(LEDGER)
  f.entries.push(row(gate),row(preset),a,b,l);b.disabled=true
  const enh=f.install();await Promise.resolve();const initial=enh.status()
  for(const key of ['gate','preset','hub','ledger']){
    assert.equal(initial[key].provider,'external');assert.equal(initial[key].status,'ready')
    assert.equal(initial[key].selection,['gate','preset'].includes(key)?'auto':'external')
  }
  b.disabled=false;assert.equal(enh.hubStatus().status,'conflict');assert.equal(enh.hubStatus().attached,false)
  b.disabled=true;a.fiber.state=1;assert.equal(enh.hubStatus().status,'pending')
  a.fiber.state=3;assert.equal(enh.hubStatus().status,'error')
  a.disabled=true;l.options.config={enabled:false};assert.equal(enh.hubStatus().status,'disabled');assert.equal(enh.status().ledger.status,'disabled')
  b.disabled=false;assert.equal(enh.hubStatus().id,HUB)
  put(path.join(f.desktop,'node_modules',HUB,'lib/client.js'),'modified')
  assert.equal(enh.hubStatus().status,'disabled');assert.equal(enh.hubStatus().id,AXIS)
  f.noOwnership();await enh.dispose();assert.equal(f.listeners.size,0)
})

test('missing external providers never become active, fall back or initialize legacy project data',async t=>{
  const f=fixture(t,{gate:'external',ledger:'external',hub:'external',preset:'external'})
  f.rec.ledger={autoInit:true,mode:'shared-primary'}
  const before=process.env.DSH_HOME
  const enh=f.install();await Promise.resolve();const s=enh.status()
  for(const key of ['gate','ledger','hub','preset']){
    assert.equal(s[key].provider,'external');assert.equal(s[key].status,'missing');assert.equal(s[key].attached,false)
  }
  assert.equal(s.features.hub,'off');assert.equal(s.features.ledger,'off');assert.equal(s.needsReload,false)
  assert.equal(enh.handles.ledger.resolveProjectRoot,undefined);assert.equal(f.listeners.size,0)
  assert.deepEqual(fs.readdirSync(f.mainHome),[]);assert.equal(process.env.DSH_HOME,before)
  await enh.dispose();f.noOwnership()
})

test('gate and preset only: main ignores space whitelists, never mounts missing hub or initializes a ledger',async t=>{
  const f=fixture(t,{gate:'builtin',preset:'builtin',hub:'builtin',ledger:'builtin'})
  f.rec.allowedGroups=[];f.rec.allowedLocalTools=['pwsh'];f.rec.ledger={autoInit:true}
  const enh=f.install();await Promise.resolve();const s=enh.status()
  assert.equal(s.gate.engineMode,'builtin-l2-l3');assert.ok(s.gate.attached && s.preset.attached)
  assert.equal(typeof enh.handles.preset.switchSessionPreset,'function');assert.equal(typeof enh.handles.preset.setSpaceDefaultPreset,'function')
  const agent={status:'idle',session:{header:{id:'s-main'}},ctx:{get:k=>f.ctx.get(k)}}
  for(const fn of f.listeners.get('agent/created')||[])fn({agent})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(enh.handles.gate.computeDenySet('s-main',agent).size,0);assert.equal(f.log.restrict,0)
  assert.equal(s.hub.status,'missing');assert.equal(s.ledger.status,'missing')
  assert.deepEqual(fs.readdirSync(f.mainHome),[]);assert.ok(f.listeners.size>0)
  await enh.dispose();await enh.dispose();assert.equal(f.listeners.size,0);f.noOwnership()
})

test('context and studio stay independent of main role suppression; dispatch manager never patched',async t=>{
  const f=fixture(t,{context:true,roles:true,preferences:true,knowledge:true,flows:true,guide:true})
  const enh=f.install(),s=enh.status()
  assert.equal(s.context.enabled,true);assert.equal(s.context.readOnly,false);assert.equal(s.context.attached,true)
  assert.equal(s.knowledge.enabled,true);assert.equal(s.flows.enabled,true);assert.equal(s.workbench.enabled,true)
  assert.equal(s.workbench.provided,true);assert.equal(s.needsReload,false)
  for(const k of ['roles','preferences']){assert.equal(s.features[k],false);assert.equal(s[k].available,false);assert.equal(s[k].enabled,false);assert.equal(s[k].attached,false)}
  assert.equal(enh.getRolePrompt('sid','terms'),'')
  f.rec.instancePolicy=newPolicy({features:{context:false,roles:false,preferences:false,guide:false}})
  const changed=enh.status();assert.equal(changed.needsReload,true);assert.equal(changed.guide.status,'off')
  assert.equal(changed.context.status,'read-only');assert.equal(changed.workbench.enabled,false)
  f.rec.instancePolicy=newPolicy({features:{roles:true,preferences:true}})
  assert.equal(enh.rolePrompt('s1','x'),'');assert.equal(enh.status().roles.attached,false)
  await enh.dispose();f.noOwnership();assert.equal(f.roles.prompt('s1','x'),'delegated only')
})

test('disk-only policy, invalid values, stale activation request, read errors and early dispose stay non-authoritative',async t=>{
  const f=fixture(t,{},true)
  put(f.saved,{instancePolicy:{features:{gate:'on',ledger:'weird',hub:1,preset:null,roles:true,preferences:true}}})
  const enh=f.install({getRecord:undefined}),s=enh.status()
  assert.equal(s.legacy,false)
  for(const key of ['gate','hub','ledger','preset']){assert.equal(s.features[key],'off');assert.equal(s[key].status,'off')}
  assert.equal(enh.rolePrompt('s','x'),'');assert.equal(f.log.probe,0);await enh.dispose();f.noOwnership()
  const bad=f.install({getRecord:()=>{throw Error('read failed')}}),failure=bad.status()
  assert.equal(failure.readFailed,true);assert.equal(failure.legacy,true);assert.equal(failure.gate.attached,false)
  assert.ok(failure.errors.some(e=>e.feature==='record'));await bad.dispose()
  f.add('ledger');f.profile([],{[LEDGER]:'1.10.0'});f.rec.instancePolicy=newPolicy({features:{ledger:'external'}})
  const pending=f.install();assert.equal(pending.features.ledger,'off')
  await Promise.all([pending.dispose(),pending.dispose()]);assert.equal(pending.status().installed.ledger,false)
  assert.equal(pending.status().ledger.status,'disposed');f.noOwnership()
})
