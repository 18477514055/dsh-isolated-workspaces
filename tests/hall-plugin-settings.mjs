import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { safeRemoveDir } from '../lib/fs-utils.js'
import {installFixture,AXIS as hub} from './companion-fixture.mjs'
import { listSyncableMainPluginConfigs, syncPluginConfigsFromMain, rollbackSpaceSnapshot,
  syncSharedPluginDataJunctions, detachSharedPluginDataJunctions, inspectPluginSharing } from '../lib/generator.js'

const router='dsh-int-model-router', palette='dsh-prompt-palette', demo='@example/hello'
const routes=hub+'/router/routes.json', prompts=hub+'/prompts/prompts.json'
const tpl=(id,name)=>({id,name,allowedSubagents:null,taskRoutes:[],allowSelfSubagent:true})
function setup(t,mode='normal') {
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws-plugins-'))
  t.after(()=>safeRemoveDir(mainHome))
  const space={id:'ws-data',plugins:[demo],isolationMode:mode},spaceHome=path.join(mainHome,'workspaces',space.id)
  const file=(home,rel)=>path.join(home,'plugin-data',rel)
  function put(f,v){fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))}
  const src=(rel,v)=>put(file(mainHome,rel),v),dst=(rel,v)=>put(file(spaceHome,rel),v)
  const profile=(home,ids)=>put(path.join(home,'profiles',home===mainHome?'desktop':'web','package.json'),{dsh:{profile:{bundles:ids}}})
  const local=rel=>file(spaceHome,rel),read=rel=>JSON.parse(fs.readFileSync(local(rel)))
  const settings=path.join(spaceHome,'profiles/web/cordis.patch.yml')
  const sync=(pluginIds,other={})=>syncPluginConfigsFromMain({mainHome,space,pluginIds,...other})
  const list=()=>listSyncableMainPluginConfigs({mainHome,space})
  const rollback=id=>rollbackSpaceSnapshot(mainHome,space.id,id)
  installFixture(mainHome,'axis','desktop');installFixture(spaceHome)
  profile(mainHome,[hub,demo]);profile(spaceHome,[hub,demo]);put(settings,'[]\n')
  return {mainHome,spaceHome,space,put,src,dst,profile,settings,local,read,sync,list,rollback}
}

for(const mode of ['normal','isolated']) test(mode+' · template-only sync preserves bindings, defaults, local IDs and undo',t=>{
  const f=setup(t,mode)
  const original={version:1,templates:{a:tpl('a','Local'),b:tpl('b','Same')},sessions:{mine:{sample:true}},defaultTemplateId:'a'}
  f.dst(routes,original)
  f.src(routes,{version:1,templates:{c:tpl('c','Same'),d:tpl('d','New')},sessions:{other:{sample:true}},defaultTemplateId:'d'})
  f.src(router+'/routes.json',{templates:{stale:tpl('stale','Do not import')}})
  f.src(prompts,{items:[{n:1,text:'Only in main'}]})
  f.space.sharedPluginData=[hub]
  const item=f.list().find(x=>x.id===router)
  assert.equal(item.shared,false);assert.ok(item.viaHub && item.hasPluginData)
  const r=f.sync([router]);assert.equal(r.filesCopied,1);assert.ok(r.snapshotId)
  assert.equal(fs.existsSync(f.local(prompts)),false)
  assert.deepEqual(Object.keys(f.read(routes).templates),['a','b','d'])
  assert.deepEqual(f.read(routes).sessions,original.sessions);assert.equal(f.read(routes).defaultTemplateId,'a')
  assert.equal(f.sync([router]).changed,false)
  assert.ok(f.rollback(r.snapshotId).ok);assert.deepEqual(f.read(routes),original)
})

test('standalone to hub, hub to standalone, single selection, repeat and prompt collision',t=>{
  const f=setup(t)
  f.profile(f.mainHome,[palette,hub]);f.profile(f.spaceHome,[hub,router])
  f.src(prompts,{items:[{n:1,text:'old copy'}]})
  f.src(palette+'/prompts.json',{items:[{n:1,text:'Desktop'},{n:3,text:'Local'}]})
  f.dst(prompts,{version:1,nextId:2,items:[{n:1,text:'Local'}]})
  f.src(routes,{templates:{d:tpl('d','Example')},sessions:{untouched:{}}})
  f.src(hub+'/gate/state.json',{sessions:{untouched:{}}})
  f.src(hub+'/gate/templates.json',{templates:{dev:{name:'Dev',groups:['ungrouped']}}})
  f.src(hub+'/picker/favorites.json',[{p:'sample',m:'test'}])
  assert.equal(f.sync().filesCopied,4)
  assert.deepEqual(f.read(prompts).items,[{n:1,text:'Local'},{n:2,text:'Desktop'}]);assert.equal(f.read(prompts).nextId,3)
  assert.equal(f.read(router+'/routes.json').templates.d.name,'Example')
  assert.deepEqual(f.read(router+'/routes.json').sessions,{})
  assert.ok(!fs.existsSync(f.local(hub+'/gate/state.json')));assert.equal(f.sync().changed,false)
})

test('scoped package, data-only and YAML-only; rejects empty/foreign ids; detects protected records',t=>{
  const f=setup(t)
  f.put(path.join(f.mainHome,'profiles/desktop/cordis.patch.yml'),'- id: example\n  name: "@example/hello"\n  config: { color: blue }\n')
  f.src(demo+'/settings.json',{color:'blue'});f.src(demo+'/config.json',{apiKey:'sensitive fixture'})
  f.src(demo+'/sessions.json',{private:true});f.dst(demo+'/settings.json',{local:true})
  const selected=f.list().find(x=>x.id===demo)
  assert.ok(selected.hasCordisConfig);assert.deepEqual(selected.dataLabels,['settings.json']);assert.ok(selected.skipped.includes('protected'))
  for(const ids of [[],['../bad'],['not-active'],[demo,'dsh-isolated-workspaces']]) assert.throws(()=>f.sync(ids))
  const yaml=f.sync([demo],{syncPluginData:false});assert.deepEqual(yaml.syncedCordisIds,['example']);assert.deepEqual(f.read(demo+'/settings.json'),{local:true})
  const raw=fs.readFileSync(f.settings,'utf8');assert.match(raw,/color: blue/)
  const r=f.sync([demo],{syncCordisConfig:false});assert.deepEqual(f.read(demo+'/settings.json'),{local:true,color:'blue'})
  assert.equal(fs.readFileSync(f.settings,'utf8'),raw);assert.equal(fs.existsSync(f.local(demo+'/config.json')),false)
  assert.equal(fs.existsSync(f.local(demo+'/sessions.json')),false)
  f.dst(demo+'/settings.json',{edited:true});assert.equal(f.rollback(r.snapshotId).ok,false);assert.deepEqual(f.read(demo+'/settings.json'),{edited:true})
})

test('all candidates are planned before commit; invalid target aborts without partial writes',t=>{
  const f=setup(t);f.src(prompts,{items:[{n:1,text:'Sample'}]});f.src(routes,{templates:{x:tpl('x','Sample')}});f.dst(prompts,'not valid JSON')
  assert.throws(()=>f.sync([router,palette]),/目标插件数据/);assert.equal(fs.existsSync(f.local(routes)),false)
  assert.equal(fs.readFileSync(f.local(prompts),'utf8'),'not valid JSON')
})

test('real sharing distinguishes private vs linked; scoped unlink and isolation protect the source',t=>{
  const f=setup(t);f.dst(routes,{sessions:{mine:{}}});f.src(demo+'/settings.json',{n:1})
  const input={mainHome:f.mainHome,spaceHome:f.spaceHome,sharedPluginData:[demo,hub]}
  const status=syncSharedPluginDataJunctions(input)
  assert.deepEqual(status.linked,[demo]);assert.deepEqual(status.blocked,[{id:hub,reason:'private'}]);assert.deepEqual(inspectPluginSharing(input).linked,[demo])
  assert.equal(f.list().find(x=>x.id===demo).shared,true);assert.equal(f.sync([demo]).changed,false)
  assert.ok(fs.lstatSync(f.local(demo)).isSymbolicLink());assert.deepEqual(f.read(demo+'/settings.json'),{n:1})
  assert.deepEqual(syncSharedPluginDataJunctions({...input,sharedPluginData:[]}).unlinked,[demo]);assert.equal(fs.existsSync(f.local(demo)),false)
  syncSharedPluginDataJunctions(input);assert.deepEqual(detachSharedPluginDataJunctions({...input,copyBeforeDetach:true}).detached,[demo])
  assert.equal(fs.lstatSync(f.local(demo)).isSymbolicLink(),false);assert.deepEqual(f.read(demo+'/settings.json'),{n:1})
})
