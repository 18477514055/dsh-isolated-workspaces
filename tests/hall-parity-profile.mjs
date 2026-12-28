import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse } from 'yaml'
import { WorkspaceRegistry } from '../lib/registry.js'
import { createIsolationPlans } from '../lib/isolation-plan.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { applyTemplateConfigurationToSpace, applyTemplateAppSettings, collectMainConfiguredMcpServers, computeSyncedOfficialSpaceModels,
  generateSpaceProfile, listSpaceSnapshots, migrateSpaceIsolationMode, patchSpaceAppSetting, getSpaceProviderKeyStatuses, setSpaceProviderApiKey,
  readSpaceDirectMcpServers, resetSpaceAppSettings, rollbackSpaceSnapshot, saveProfileSnapshot,
  syncAppSettingsFromMain, syncPluginConfigsFromMain } from '../lib/generator.js'

const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data))
}
const read = file => fs.readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))
function setup(t, extra = {}) {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ws-parity-p-'))
  t.after(() => safeRemoveDir(mainHome))
  const desktop = path.join(mainHome, 'profiles/desktop'), primaryDir = path.join(mainHome,'project')
  const installAnchor = path.join(mainHome,'package.json'), source = path.join(desktop,'cordis.patch.yml')
  put(installAnchor, {}); fs.mkdirSync(primaryDir)
  put(path.join(desktop,'package.json'), {dependencies:{demo:'1'},dsh:{profile:{bundles:['demo']}}})
  put(path.join(desktop,'node_modules/demo/package.json'),{name:'demo',version:'1.0.0',main:'index.js'})
  put(path.join(desktop,'node_modules/demo/index.js'),'module.exports = {}\n')
  put(source, '- id: locale\n  config: {preference: en}\n')
  const registry = new WorkspaceRegistry({mainHome})
  const space = registry.create({name:'fixture',primaryDir,plugins:['demo'],isolationOptions:{initialCredentialsSnapshot:false},...extra})
  const spaceId = space.id, home = path.join(mainHome,'workspaces',spaceId), profile = path.join(home,'profiles/web')
  const files = ['package.json','cordis.patch.yml','manifest.json'].map(file=>path.join(profile,file))
  const [pkg,patch,manifest] = files
  const opts = {mainHome,space,spaceId,installAnchor}
  const boot = (safeMode=false)=>generateSpaceProfile({...opts,safeMode,createSnapshot:false})
  boot()
  return {mainHome,source,registry,space,home,profile,files,pkg,patch,manifest,opts,boot}
}

test('registry distinguishes missing/corrupt, rejects stale saves and inherited keys', t=>{
  const {registry,space}=setup(t)
  const stale=registry.load();registry.rename(space.id,'fresh')
  assert.throws(()=>registry.save(stale));assert.equal(registry.get(space.id).name,'fresh')
  assert.equal(registry.get('constructor'),null)
  assert.throws(()=>registry.applyTemplateToSpace(space.id,'constructor'))
  for(const bad of ['{','null','[]','{"spaces":[]}', '{"spaces":{"bad":null}}']) {
    put(registry.filePath,bad)
    assert.throws(()=>registry.setMainEnabledLocalTools(['x']));assert.equal(read(registry.filePath),bad)
  }
})

test('malformed inputs never trigger first-generation overwrite, snapshot rotation or migration', t=>{
  const {files,boot,source,opts,home}=setup(t,{sharedPluginData:['demo']})
  for(const [file,bad] of [[files[0],'{'],[files[0],'{"dependencies":[]}'],[files[1],'- id: ['],[files[1],'# <<< dsh-workspaces:managed:start >>>\n'],[files[2],'null'],[path.join(path.dirname(source),'package.json'),'[']]) {
    const original=read(file);put(file,bad);const before=files.map(read)
    for (const run of [boot,()=>boot(true),()=>migrateSpaceIsolationMode({...opts,toMode:'isolated'})]) {
      assert.throws(()=>run());assert.deepEqual(files.map(read),before)
      assert.ok(fs.lstatSync(path.join(home,'plugin-data/demo')).isSymbolicLink())
      assert.deepEqual(listSpaceSnapshots(opts.mainHome,opts.spaceId),[])
    }
    put(file,original)
  }
})

test('package extensions and explicitly disabled selected plugins survive normal and safe boot',t=>{
  const {pkg,boot}=setup(t), current=json(pkg)
  current.extraField='kept';current.dsh.profile.other={local:true}
  current.dsh.profile.bundles=current.dsh.profile.bundles.filter(x=>x!=='demo');put(pkg,current)
  for(const safe of [false,true,true,false]) {
    boot(safe);const doc=json(pkg)
    assert.equal(doc.extraField,'kept');assert.equal(doc.dsh.profile.other.local,true)
    assert.ok(!doc.dsh.profile.bundles.includes('demo'))
  }
  const restored=json(pkg);restored.dsh.profile.bundles.push('demo');put(pkg,restored)
  boot();assert.ok(json(pkg).dsh.profile.bundles.includes('demo'))
})

test('full and migration import only portable data; same-mode rollback succeeds, cross-mode restore is rejected',async t=>{
  const {mainHome,home,opts,registry,manifest}=setup(t,{sharedPluginData:['demo']})
  const src=path.join(mainHome,'plugin-data/demo'), dest=path.join(home,'plugin-data/demo')
  const map={'settings.json':{ui:{font:14}},'config.json':{oauth:{access_token:'fixture'}},'preferences.json':{providerApiKey:'fixture'},'accounts.json':{private:true},'logs/history.txt':'private'}
  for(const [rel,data] of Object.entries(map))put(path.join(src,rel),data)
  const plans=createIsolationPlans({mainHome,registry,installAnchor:opts.installAnchor,hostManager:new SpaceHostManager({registry})})
  t.after(()=>plans.dispose())
  const actor={id:'main',human:true,hall:true},spaceId=opts.spaceId
  const review=await plans.run({action:'preview',spaceId,isolationMode:'isolated'},actor)
  assert.equal(review.state,'preview',review.error)
  assert.ok(fs.lstatSync(dest).isSymbolicLink())
  const mig=await plans.run({action:'commit',spaceId,planId:review.planId,accounts:[]},actor)
  assert.equal(mig.state,'done',mig.reason||mig.error)
  const space=registry.get(spaceId)
  assert.equal(space.isolationMode,'isolated');assert.equal(json(manifest).isolationMode,space.isolationMode)
  assert.equal(fs.lstatSync(dest).isSymbolicLink(),false)
  assert.deepEqual(json(path.join(dest,'settings.json')),map['settings.json'])
  assert.deepEqual(fs.readdirSync(dest),['settings.json'])
  put(path.join(dest,'settings.json'),{ui:{local:true,font:12}})
  const sync=syncPluginConfigsFromMain({...opts,space,mode:'full',pluginIds:['demo']})
  assert.equal(sync.mode,'settings');assert.equal(sync.requestedMode,'full')
  assert.deepEqual(fs.readdirSync(dest),['settings.json'])
  assert.deepEqual(json(path.join(dest,'settings.json')),{ui:{local:true,font:14}})
  const blocked=rollbackSpaceSnapshot(mainHome,spaceId,mig.snapshot)
  assert.equal(blocked.ok,false);assert.match(blocked.reason,/另一运行模式|Switch modes/)
  assert.equal(json(manifest).isolationMode,'isolated')
  assert.deepEqual(json(path.join(dest,'settings.json')),{ui:{local:true,font:14}})
  const rollback=rollbackSpaceSnapshot(mainHome,spaceId,sync.snapshotId)
  assert.equal(rollback.ok,true,rollback.reason)
  assert.equal(rollback.restoredFrom,sync.snapshotId)
  assert.deepEqual(json(path.join(dest,'settings.json')),{ui:{local:true,font:12}})
  assert.deepEqual(json(path.join(src,'config.json')),map['config.json'])
})

test('snapshots verify all profile hashes before restoring a single byte, including settings-only',t=>{
  const {mainHome,home,profile,files,opts}=setup(t)
  for(const snap of [saveProfileSnapshot(home,profile),path.join(home,'.snapshots',patchSpaceAppSetting({...opts,settingId:'locale',config:{preference:'en'}}).snapshotId)]) {
    const before=files.map(read)
    put(path.join(snap,'package.json'),'{"tamper":true}')
    assert.equal(rollbackSpaceSnapshot(mainHome,opts.spaceId,path.basename(snap)).ok,false)
    assert.deepEqual(files.map(read),before)
  }
})

test('delta never imports template YAML; new-profile restore rejects malformed YAML; private MCP survives app reset',async t=>{
  const {mainHome,registry,space,opts,files,patch}=setup(t)
  fs.appendFileSync(patch,'\n- id: mcp-manager\n  config: { servers: { mine: {command: mine} } }\n- id: locale\n  config: {preference: de}\n- id: demo\n  config: {private: yes}\n')
  const bad=registry.saveTemplate('bad',{plugins:[],isolationMode:'isolated',appSettings:{cordisOutsideYaml:'- id: ['}})
  const before=files.map(read)
  assert.throws(()=>applyTemplateAppSettings({...opts,appSettings:bad.appSettings}))
  const request={...opts,registry,templateName:'bad',applyAppSettings:true}
  const preview=await applyTemplateConfigurationToSpace(request)
  assert.equal(preview.preview,true);assert.ok(preview.previewToken)
  assert.deepEqual(files.map(read),before)
  const applied=await applyTemplateConfigurationToSpace({...request,previewToken:preview.previewToken})
  assert.equal(applied.preview,false);assert.equal(applied.modeMigrated,false);assert.equal(applied.appSettingsApplied,false)
  assert.deepEqual(applied.space.plugins,['demo'])
  assert.deepEqual(registry.get(space.id),space);assert.deepEqual(files.map(read),before)
  resetSpaceAppSettings({mainHome,space})
  assert.equal(readSpaceDirectMcpServers(opts).mine.command,'mine');assert.doesNotMatch(read(patch),/id: locale/)
  assert.match(read(patch),/private: yes/)
})

test('default sync leaves permissions, CUA, web and private plugin settings untouched',t=>{
  const {source,opts,patch}=setup(t)
  put(source,read(source)+'- id: permission\n  config: {defaultPreset: danger-full-access}\n- id: approval\n  config: {policy: never}\n- id: ui-cua\n  config: {enabled: true}\n- id: web\n  config: {port: 9876}\n- id: demo\n  config: {apiKey: fixture}\n- id: subagent\n  config: {maxDepth: 2, maxActiveSubagents: 3, unrelated: 4}\n')
  assert.deepEqual(syncAppSettingsFromMain(opts).ids,['locale','subagent'])
  assert.doesNotMatch(read(patch),/unrelated:|port: 9876|ui-cua|danger-full-access|apiKey: fixture/)
  assert.ok(syncAppSettingsFromMain({...opts,includePermission:true}).ids.includes('permission'))
})

test('provider-scoped IDs never match slash-containing bare names or defaults; a deleted last model does not grant all',t=>{
  const {source,patch,boot,space,opts,home}=setup(t,{models:{allowed:['p/m'],defaultModel:'q/p/m',allowSubagentOtherModels:true,subagentAllowedModels:['q/p/m']}})
  put(source,'- id: llm-pi-ai\n  config: {providers: {q: {models: [{id: p/m}]}, p: {models: [{id: m}]}}}\n')
  boot();const rows=parse(read(patch),{logLevel:'silent'}), cfg=id=>rows.find(x=>x.id===id).config
  assert.equal(cfg('agent-default-model').provider,'p');assert.equal(cfg('subagent-model-selection-settings').enabled,false)
  assert.deepEqual(Object.keys(cfg('llm-pi-ai').providers),['p'])
  for (const invalid of ['- id: [','','# truncated']) {
    put(source,invalid)
    assert.deepEqual(boot().manifest.syncedMainPiAiProviders,['p'])
  }
  space.models.allowed=['other/x']
  assert.deepEqual(boot().manifest.syncedMainPiAiProviders,[])
  space.models.allowed=['p/m']
  space.models.customProviders=[{id:'p',models:[{id:'m'}]}]
  const synced=computeSyncedOfficialSpaceModels({...opts,spaceHome:home,liveProviders:{}})
  assert.deepEqual(synced.nextModels.allowed,['p/m'])
})

test('disabled MCP manager and special server names are reflected in effective catalogs',t=>{
  const {source,patch,opts}=setup(t)
  const rows='- id: mcp-manager\n  config: {enabled: false, servers: {__proto__: {command: mock}}}\n'
  put(source,rows);fs.appendFileSync(patch,rows)
  assert.equal(collectMainConfiguredMcpServers(opts.mainHome,opts.installAnchor,{forSharing:true})[0].mainDisabled,true)
  assert.deepEqual(readSpaceDirectMcpServers(opts),{})
  const all=readSpaceDirectMcpServers({...opts,includeDisabled:true})
  assert.ok(Object.hasOwn(all,'__proto__'));assert.equal(all.__proto__.disabled,true)
})

test('private provider status ignores main profile and ambient process environment',async t=>{
  const {opts,mainHome}=setup(t,{isolationMode:'isolated'})
  const apiKeyEnv='PARITY_PROVIDER_FIXTURE', main=path.join(mainHome,'.credentials.yaml')
  const prev=process.env[apiKeyEnv]
  t.after(()=>{if(prev===undefined)delete process.env[apiKeyEnv];else process.env[apiKeyEnv]=prev})
  process.env[apiKeyEnv]='ambient-fixture'
  put(main,`version: 1\nrefs:\n  ${apiKeyEnv}: main-fixture\n`)
  const before=read(main), status=()=>getSpaceProviderKeyStatuses({...opts,keyNames:[apiKeyEnv]})[apiKeyEnv]
  assert.equal(status(),false)
  await setSpaceProviderApiKey({...opts,apiKeyEnv,apiKey:'local-fixture'});assert.equal(status(),true)
  await setSpaceProviderApiKey({...opts,apiKeyEnv,apiKey:null});assert.equal(status(),false)
  assert.equal(read(main),before)
})

for(const isolationMode of ['normal','isolated']) test(`${isolationMode}: explicit Connector switches survive repeated regeneration`,t=>{
  const {source,patch,boot,opts}=setup(t,{isolationMode,allowedGroups:['mcp:demo']})
  put(source,'- insert:\n    - id: mcp-server-demo\n      name: "@deepseek-ai/dsh-mcp-manager/server"\n      config: {serverName: demo, command: desktop}\n')
  const on=()=>!!readSpaceDirectMcpServers(opts).demo
  boot();assert.equal(on(),isolationMode==='isolated')
  for (const disabled of [false,true,false]) {
    fs.appendFileSync(patch,`\n- id: mcp-server-demo\n  disabled: ${disabled}\n`)
    assert.equal(on(),!disabled)
    for(const safe of [false,true,false,false]) { boot(safe);if(!safe)assert.equal(on(),!disabled) }
  }
})
