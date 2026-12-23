import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { privatePlugin } from '../lib/private-plugin.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { generateSpaceProfile, captureSpaceAppSettings, rollbackLastProfileSnapshot, readSpaceExclusivePlugins, removeSpaceExclusivePlugin } from '../lib/generator.js'

const read = p=>fs.readFileSync(p,'utf8')
function put(p,data) {
  fs.mkdirSync(path.dirname(p),{recursive:true})
  fs.writeFileSync(p,typeof data==='string'?data:JSON.stringify(data))
}
const name = 'dsh-space-demo'
const contents = (id=name)=>({
  'package.json': JSON.stringify({name:id,type:'module',version:'1.0.0',main:'lib/index.js',dsh:{bundle:{patch:'./cordis.patch.yml'}}}),
  'cordis.patch.yml':`- insert:\n    - id: ${id}\n      name: ${id}\n`,
  'lib/index.js':"export function apply(ctx) { ctx.observed = 'private-run' }",
})
function fixture(t,isolationMode='normal') {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'assets-plugin-'))
  t.after(()=>safeRemoveDir(root))
  const mainHome = path.join(root,'main'), primaryDir = path.join(root,'project'), extra = path.join(root,'extra')
  const installAnchor = path.join(root,'package.json'), desktop = path.join(mainHome,'profiles/desktop/package.json')
  put(installAnchor,{});put(desktop,{dependencies:{shared:'1'},dsh:{profile:{bundles:['shared']}}})
  fs.mkdirSync(primaryDir);fs.mkdirSync(extra)
  const registry = new WorkspaceRegistry({mainHome})
  const space = registry.create({name:'asset-test',primaryDir,extraDirs:[extra],plugins:[],isolationMode,isolationOptions:{initialCredentialsSnapshot:false}})
  const spaceId = space.id, spaceHome = path.join(mainHome,'workspaces',spaceId), profile = path.join(spaceHome,'profiles/web')
  const pkg = path.join(profile,'package.json'), target = path.join(profile,'private-plugins',name), link = path.join(profile,'node_modules',name)
  const policy = {mainHome,spaceHome,spaceId,primaryDir,extraDirs:[extra],getSpaceRecord:()=>space}
  const call = (action='list',opts={})=>privatePlugin({policy,config:{installAnchor}},{kind:'plugin',action,name,...opts})
  const boot = (safeMode=false,opts={})=>{
    const res = generateSpaceProfile({mainHome,space,installAnchor,createSnapshot:false,safeMode,...opts})
    policy.safeMode = safeMode
    return res
  }
  boot()
  const doc = ()=>JSON.parse(read(pkg))
  const now = doc(); now.dependencies.official='1';now.dsh.profile.bundles.push('official');put(pkg,now)
  return {root,mainHome,spaceId,desktop,profile,pkg,target,link,space,extra,primaryDir,call,boot,doc}
}
for (const mode of ['normal','isolated']) test(`${mode}: durable private bundle, real module resolution, safe suspension and withdrawal`,async t=>{
  const {mainHome,spaceId,desktop,pkg,target,link,space,call,boot,doc} = fixture(t,mode)
  const prior = read(desktop), allowed = [...space.plugins]
  const result = await call('install',{files:contents()})
  assert.equal(result.needsReload,true);assert.equal(result.items[0].removable,true)
  assert.ok(!JSON.stringify(result).includes('private-run'))
  assert.ok(!JSON.stringify(result).includes(mainHome))
  assert.ok(readSpaceExclusivePlugins({mainHome,spaceId}).some(x=>x.name===name))
  assert.deepEqual(captureSpaceAppSettings({mainHome,spaceId}).exclusivePlugins.map(x=>x.name),['official'])
  for (const safe of [false,true,true,false]) {
    const out = boot(safe)
    assert.equal(out.bundles.includes(name),!safe)
    assert.equal((await call()).items[0].state,safe?'disabled':'saved')
    assert.equal(doc().dsh.profile.bundles.includes('official'),!safe)
  }
  const plugin = await import(pathToFileURL(createRequire(pkg).resolve(name)))
  const ctx = {};plugin.apply(ctx);assert.equal(ctx.observed,'private-run')
  assert.equal(read(desktop),prior);assert.deepEqual(space.plugins,allowed)
  assert.equal(fs.existsSync(path.join(path.dirname(desktop),'node_modules',name)),false)
  assert.throws(()=>removeSpaceExclusivePlugin({mainHome,spaceId,pluginName:name}))
  boot(true)
  const removed = await call('remove'); assert.deepEqual(removed.items,[]);assert.ok(removed.needsReload)
  assert.ok(!fs.existsSync(target));assert.ok(!fs.lstatSync(link,{throwIfNoEntry:false}))
  assert.ok(rollbackLastProfileSnapshot(mainHome,spaceId).ok)
  for (const safe of [true,false,false]) assert.ok(!boot(safe).bundles.includes(name))
  assert.equal(doc().dependencies.official,'1')
})

test('install rollback disables without orphaning; later shared names and refresh cannot replace private code',async t=>{
  const {mainHome,spaceId,desktop,space,target,call,boot} = fixture(t,'isolated')
  await call('install',{files:contents()})
  put(desktop,{dependencies:{[name]:'2'},dsh:{profile:{bundles:[name]}}})
  put(path.join(path.dirname(desktop),'node_modules',name,'package.json'),{name,version:'2.0.0'})
  space.plugins=[name]
  const out = boot(false,{forceRefreshAssets:true,removePlugins:[name]})
  assert.ok(out.bundles.includes(name));assert.ok(!out.manifest.managedBundles.includes(name))
  assert.equal(read(path.join(target,'lib/index.js')),contents()['lib/index.js'])
  assert.ok(rollbackLastProfileSnapshot(mainHome,spaceId).ok)
  assert.equal((await call()).items[0].state,'disabled')
  assert.ok(!boot().bundles.includes(name))
  await call('remove')
})

test('directory import reads exact project files only; no external links or string files shortcuts',async t=>{
  const {root,extra,call,target,primaryDir,boot} = fixture(t)
  const src = path.join(extra,'src'), outside = path.join(root,'external')
  for (const [key,data] of Object.entries(contents())) {put(path.join(src,key),data);put(path.join(outside,key),data)}
  fs.symlinkSync(outside,path.join(primaryDir,'escape'),'junction')
  for (const opts of [{dir:outside},{files:outside},{dir:'escape'},{dir:'../external'}]) await assert.rejects(call('install',opts))
  fs.linkSync(path.join(outside,'package.json'),path.join(src,'hard'))
  await assert.rejects(call('install',{dir:src}));fs.unlinkSync(path.join(src,'hard'))
  fs.symlinkSync(outside,path.join(src,'nested'),'junction')
  await assert.rejects(call('install',{dir:src}));fs.unlinkSync(path.join(src,'nested'))
  await call('install',{dir:src})
  put(path.join(src,'lib/index.js'),'changed'); assert.ok(boot().bundles.includes(name))
  assert.equal(read(path.join(target,'lib/index.js')),contents()['lib/index.js'])
  await call('remove');assert.equal(read(path.join(src,'lib/index.js')),'changed')
})

test('invalid plugin, collisions, corrupt profile and damaged payload fail closed',async t=>{
  const {pkg,target,call,boot} = fixture(t)
  const before = read(pkg)
  for (const id of ['shared','official','dsh-isolated-workspaces','..','CON','@scope/name','constructor','fs','credentials']) {
    await assert.rejects(call('install',{name:id,files:contents(id)})); await assert.rejects(call('remove',{name:id}))
  }
  for (const extra of [{'../file':'test'},{'lib\\escape':'test'},{'lib/index.js':'export {'},{'package.json':'{'},{'cordis.patch.yml':'- id: bad'},{'node_modules/x':'test'},{'x':'a'.repeat(1048576)}]) {
    await assert.rejects(call('install',{files:{...contents(),...extra}}))
  }
  assert.equal(read(pkg),before);assert.equal(fs.existsSync(target),false)
  put(pkg,'{');await assert.rejects(call('install',{files:contents()}));assert.equal(read(pkg),'{');put(pkg,before)
  boot(true);await assert.rejects(call('install',{files:contents()}));boot()
  await call('install',{files:contents()});await assert.rejects(call('install',{replace:true,files:contents()}))
  put(path.join(target,'lib/index.js'),'tampered')
  assert.equal((await call()).items[0].state,'error');await assert.rejects(call('remove'));assert.throws(()=>boot());assert.ok(!boot(true).bundles.includes(name))
})

test('a late main data share does not mount or write the private plugin directory, malformed ownership blocks mutation',async t=>{
  const {space,mainHome,spaceId,call,boot,doc,pkg} = fixture(t)
  await call('install',{files:contents()})
  space.sharedPluginData=[name]
  boot()
  assert.ok(!fs.existsSync(path.join(mainHome,'plugin-data',name)))
  assert.ok(!fs.lstatSync(path.join(mainHome,'workspaces',spaceId,'plugin-data',name),{throwIfNoEntry:false}))
  const damaged = doc();damaged.dshPrivatePlugins[name]='corrupted';put(pkg,damaged)
  await assert.rejects(call('remove'));assert.deepEqual(doc(),damaged)
})

test('junction substitution and failed manifest commit cannot delete other directories or damage registrations',async t=>{
  const {root,profile,pkg,call,target,link} = fixture(t), before = read(pkg)
  const other = path.join(root,'external'), protect = path.join(other,'untouched')
  put(protect,'kept');fs.symlinkSync(other,path.dirname(target),'junction')
  await assert.rejects(call('install',{files:contents()}));fs.unlinkSync(path.dirname(target))
  const rename = fs.renameSync
  const fail = async action=>{
    fs.renameSync=(a,b)=>{if(b===pkg)throw Error('injected commit failure');return rename(a,b)}
    try {await assert.rejects(call(action,{files:contents()}))} finally {fs.renameSync=rename}
  }
  await fail('install');assert.equal(read(pkg),before);assert.ok(!fs.existsSync(target));assert.ok(!fs.lstatSync(link,{throwIfNoEntry:false}))
  await call('install',{files:contents()});const installed = read(pkg)
  await fail('remove');assert.equal(read(pkg),installed);assert.ok((await call()).items[0].removable)
  fs.unlinkSync(link);fs.symlinkSync(other,link,'junction')
  await assert.rejects(call('remove'));assert.equal(read(protect),'kept');assert.ok(fs.existsSync(path.join(profile,'private-plugins',name)))
})
