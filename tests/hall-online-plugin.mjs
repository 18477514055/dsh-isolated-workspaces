import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { importCorePackage, resolveDshInstall } from '../lib/paths.js'
import { generateSpaceProfile, readSpaceExclusivePlugins, removeSpaceExclusivePlugin, captureSpaceAppSettings,
  saveProfileSnapshot, rollbackLastProfileSnapshot } from '../lib/generator.js'
import { activatePlugin, deactivatePlugin, pluginStatus, validateOnlinePlugin } from '../lib/online-plugin.js'
import { createOnlineStore } from '../lib/online-store.js'

const {installAnchor} = resolveDshInstall()
const official = installAnchor && await importCorePackage(installAnchor,'@deepseek-ai/dsh-app-boot')
const name = '@fixture/dsh-ui-demo'
const read = p=>fs.readFileSync(p,'utf8')
const stat = p=>fs.lstatSync(p,{throwIfNoEntry:false})
function put(p,v) {
  fs.mkdirSync(path.dirname(p),{recursive:true})
  fs.writeFileSync(p,typeof v==='string'?v:JSON.stringify(v))
}
function fixture(t,isolationMode='normal') {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'online-plugin-'))
  t.after(()=>safeRemoveDir(root))
  const mainHome = path.join(root,'main'), primaryDir = path.join(root,'project')
  const desktop = path.join(mainHome,'profiles/desktop/package.json')
  put(desktop,{dependencies:{shared:'1'},dsh:{profile:{bundles:['shared']}}})
  fs.mkdirSync(primaryDir)
  const registry = new WorkspaceRegistry({mainHome})
  const space = registry.create({name:'online-test',primaryDir,plugins:[],isolationMode,isolationOptions:{initialCredentialsSnapshot:false}})
  const spaceId = space.id, spaceHome = path.join(mainHome,'workspaces',spaceId), profile = path.join(spaceHome,'profiles/web')
  const file = path.join(profile,'package.json'), link = path.join(profile,'node_modules',name)
  const policy = {mainHome,spaceHome,spaceId,primaryDir,getSpaceRecord:()=>space}
  const live = [], env = {policy,config:{installAnchor},ctx:{loader:{entries:()=>live}}}
  function boot(safeMode=false,opts={}) {
    const out = generateSpaceProfile({mainHome,space,installAnchor,createSnapshot:false,safeMode,...opts})
    policy.safeMode = safeMode
    return out
  }
  boot()
  const doc = ()=>JSON.parse(read(file))
  const now = doc(); now.dependencies.manual='1'; now.dsh.profile.bundles.push('manual'); put(file,now)
  function stage(n=name,v='1.0.0',overrides={},dir=path.join(spaceHome,'online-assets','versions',randomUUID())) {
    const packageDir = path.join(dir,'node_modules',n)
    put(path.join(dir,'node_modules','fixture-lib','package.json'),{name:'fixture-lib',version:'1.0.0',type:'module',main:'index.js'})
    put(path.join(dir,'node_modules','fixture-lib','index.js'),`export default 'only-in-version-${v}'`)
    put(path.join(packageDir,'package.json'),{name:n,version:v,type:'module',main:'lib/index.js',
      exports:{'.':{import:'./lib/index.js',default:'./lib/index.js'},'./client':{default:'./lib/ui.js'}},
      dependencies:{'fixture-lib':'1.0.0'},dsh:{bundle:{patch:['./cordis.patch.yml','extra.yml']},
        client:{platform:'web',immediately:false,inject:['@deepseek-ai/dsh-client-ui-slots']}},...overrides})
    put(path.join(packageDir,'lib/index.js'),"import dep from 'fixture-lib';export function apply(ctx){ctx.loaded=dep}")
    put(path.join(packageDir,'lib/ui.js'),"export const title='fixture-client'")
    put(path.join(packageDir,'cordis.patch.yml'),`- insert:\n    - id: fixture-entry\n      name: '${n}'\n`)
    put(path.join(packageDir,'extra.yml'),'[]\n')
    return {kind:'plugin',name:n,version:v,dir,packageDir}
  }
  return {env,root,mainHome,spaceId,spaceHome,profile,file,link,space,desktop,boot,doc,stage,live}
}

for (const mode of ['normal','isolated']) test(`${mode}: scoped bundle, version-local dependency, web entry, cold boot, safe mode and snapshots`,async t=>{
  const {env,spaceHome,mainHome,spaceId,profile,file,link,space,desktop,boot,doc,stage,live}=fixture(t,mode)
  const a=stage(), prior=read(desktop)
  assert.equal(await pluginStatus(env,a),'error')
  saveProfileSnapshot(spaceHome,profile)
  await validateOnlinePlugin(env,a)
  await activatePlugin(env,a); await activatePlugin(env,a)
  assert.equal(await pluginStatus(env,a),'saved')
  assert.equal(doc().dsh.profile.bundles.filter(n=>n===name).length,1)
  assert.ok(!path.relative(fs.realpathSync.native(link),a.packageDir))
  assert.ok(!path.relative(path.resolve(profile,doc().dependencies[name].slice(5)),a.packageDir))
  assert.equal(read(desktop),prior); assert.deepEqual(space.plugins,[])
  assert.ok(!readSpaceExclusivePlugins({mainHome,spaceId}).some(x=>x.name===name))
  assert.deepEqual(captureSpaceAppSettings({mainHome,spaceId}).exclusivePlugins.map(x=>x.name),['manual'])
  assert.ok(rollbackLastProfileSnapshot(mainHome,spaceId).ok)
  const req=createRequire(file), ctx={}
  ;(await import(pathToFileURL(req.resolve(name)))).apply(ctx)
  assert.equal(ctx.loaded,'only-in-version-1.0.0')
  assert.equal((await import(pathToFileURL(req.resolve(`${name}/client`)))).title,'fixture-client')
  if (official) {
    const out=official.loadProfileDirectory('dsh',profile,installAnchor,{userLayer:false})
    const layer=out.layers.find(l=>l.packageName===name)
    assert.equal(layer?.patches[0]?.insert[0].name,name)
    assert.equal(layer.patchPaths.length,2)
    const resolution=await official.createRuntimeResolution({profile:out,installAnchor,home:spaceHome})
    assert.ok(resolution.localPackageNames.includes(name))
    assert.ok(resolution.linkedRoots.some(r=>r.name===name && !path.relative(r.realPath,a.packageDir)))
  }
  live.push({options:{name},fiber:{state:2,uid:12}})
  assert.equal(await pluginStatus(env,a),'loaded')
  for (const safe of [false,true,true,false]) {
    const out=boot(safe,{removePlugins:[name,name.toUpperCase()],forceRefreshAssets:true})
    assert.equal(out.bundles.includes(name),!safe)
    assert.equal(out.bundles.includes('manual'),!safe)
    assert.equal(await pluginStatus(env,a),safe?'disabled':'loaded')
    assert.equal(!!doc().dependencies[name],!safe)
    assert.ok(!out.manifest.managedBundles.includes(name))
    if (safe) await assert.rejects(deactivatePlugin(env,a),/Safe mode/)
  }
  assert.throws(()=>removeSpaceExclusivePlugin({mainHome,spaceId,pluginName:name.toUpperCase()}))
  saveProfileSnapshot(spaceHome,profile)
  await deactivatePlugin(env,a); await deactivatePlugin(env,a)
  assert.ok(!stat(link)); assert.ok(stat(a.packageDir).isDirectory())
  assert.equal(await pluginStatus(env,a),'error')
  assert.ok(rollbackLastProfileSnapshot(mainHome,spaceId).ok)
  assert.ok(!boot().bundles.includes(name))
  assert.equal(read(desktop),prior)
})

test('official runtime compatibility, invalid bundle and core names fail before registration',async t=>{
  const {env,file,stage,link}=fixture(t)
  const before=read(file)
  for (const n of ['manual','shared','dsh-isolated-workspaces','@deepseek-ai/dsh-web-app','fs','approval','constructor']) {
    await assert.rejects(activatePlugin(env,stage(n)))
  }
  for (const overrides of [{engines:{dsh:'>=9999.0.0'}},{peerDependencies:{'@deepseek-ai/dsh-example':'^9999.0.0'}},
    {dsh:{bundle:{patch:'./cordis.patch.yml',platforms:['invalid']}}},{dsh:{}},{dsh:{bundle:{patch:'../other.yml'}}},
    {exports:{'.':'./lib/index.js'}},{exports:{'.':'./lib/index.js','./client':'../../elsewhere.js'}},
    {dsh:{bundle:{patch:'extra.yml'},client:{platform:'web',inject:['@deepseek-ai/dsh-client-runtime']}}}]) {
    await assert.rejects(activatePlugin(env,stage(name,'1.0.0',overrides)),e=>e.message.includes(' / ') && !e.message.includes(file))
  }
  for (const patch of ['- id: approval\n  config: {}','- insert:\n    - id: approval\n      name: other','- insert: {','[]']) {
    const a=stage();put(path.join(a.packageDir,'cordis.patch.yml'),patch)
    await assert.rejects(activatePlugin(env,a))
  }
  assert.equal(read(file),before); assert.ok(!stat(link))
  if (official) {
    const a=stage(name,'1.2.3',{engines:{dsh:`=${official.getDshRuntimeVersion()}`},peerDependencies:{'@deepseek-ai/dsh-example':'^9999.0.0'}})
    await activatePlugin(env,a); assert.equal(await pluginStatus(env,a),'saved')
  }
})

test('existing and substituted junctions, linked scope, foreign path and tampered dependency remain untouched',async t=>{
  const {env,root,file,stage,link,boot}=fixture(t), a=stage(), outside=path.join(root,'outside')
  const sentinel=path.join(outside,'keep');put(sentinel,'untouched')
  const before=read(file)
  await assert.rejects(activatePlugin(env,{...a,packageDir:outside}))
  fs.symlinkSync(outside,path.dirname(link),'junction')
  await assert.rejects(activatePlugin(env,a));fs.unlinkSync(path.dirname(link))
  fs.mkdirSync(path.dirname(link));fs.symlinkSync(outside,link,'junction')
  await assert.rejects(activatePlugin(env,a));await assert.rejects(deactivatePlugin(env,a))
  assert.equal(read(file),before);assert.ok(stat(link).isSymbolicLink());fs.unlinkSync(link)
  await activatePlugin(env,a);const registered=read(file)
  fs.unlinkSync(link);fs.symlinkSync(outside,link,'junction')
  await assert.rejects(deactivatePlugin(env,a));await assert.rejects(activatePlugin(env,a))
  assert.equal(await pluginStatus(env,a),'error');assert.throws(()=>boot());assert.equal(read(file),registered)
  fs.unlinkSync(link);fs.symlinkSync(a.packageDir,link,'junction')
  put(path.join(a.dir,'node_modules/fixture-lib/index.js'),'throw Error()')
  assert.equal(await pluginStatus(env,a),'error');assert.throws(()=>boot())
  assert.ok(!boot(true).bundles.includes(name));assert.equal(read(sentinel),'untouched')
})

test('failed profile writes undo both registration and withdrawal, retaining the version and unrelated files',async t=>{
  const {env,stage,file,link}=fixture(t), a=stage(), before=read(file), rename=fs.renameSync
  async function fail(fn) {
    fs.renameSync=(a,b)=>{if(b===file)throw Error('failure with a private path '+file);return rename(a,b)}
    try {await assert.rejects(fn(env,a),e=>!e.message.includes(file))} finally {fs.renameSync=rename}
  }
  await fail(activatePlugin);assert.equal(read(file),before);assert.ok(!stat(link))
  await activatePlugin(env,a);const installed=read(file)
  await fail(deactivatePlugin);assert.equal(read(file),installed);assert.equal(await pluginStatus(env,a),'saved')
  assert.ok(stat(a.packageDir).isDirectory())
})

test('manual insertions and active host IDs cannot be shadowed by unrelated bundles',async t=>{
  const {env,stage,file,profile,link,live}=fixture(t), a=stage(), before=read(file)
  const patch=path.join(profile,'cordis.patch.yml'), original=read(patch)
  put(patch,original+`\n- insert:\n    - id: custom\n      name: '${name}'\n`)
  await assert.rejects(activatePlugin(env,a),/already in use/)
  put(patch,original);live.push({options:{id:'fixture-entry',name:'other-plugin'}})
  await assert.rejects(activatePlugin(env,a),/already in use/)
  assert.equal(read(file),before);assert.ok(!stat(link))
})

test('isolated refresh cannot replace a private plugin through a transitive dependency or later selection',async t=>{
  const {env,stage,space,desktop,boot,link,mainHome}=fixture(t,'isolated'), a=stage()
  await activatePlugin(env,a)
  const modules=path.join(path.dirname(desktop),'node_modules')
  put(path.join(modules,'shared/package.json'),{name:'shared',version:'1.0.0',dependencies:{[name]:'9.0.0'}})
  put(path.join(modules,name,'package.json'),{name,version:'9.0.0'})
  put(desktop,{dependencies:{shared:'1',[name]:'9'},dsh:{profile:{bundles:['shared',name]}}})
  space.plugins=['shared',name];space.sharedPluginData=[name]
  const out=boot(false,{forceRefreshAssets:true,removePlugins:[name]})
  assert.ok(out.bundles.includes(name));assert.ok(!out.manifest.managedBundles.includes(name))
  assert.ok(!path.relative(fs.realpathSync.native(link),a.packageDir));assert.ok(!stat(path.join(mainHome,'plugin-data',name)))
  assert.equal(await pluginStatus(env,a),'saved')
})

test('version store integration: update, snapshot, rollback, disable, enable and remove',async t=>{
  const {env,stage,spaceHome,mainHome,spaceId,profile,link,boot,doc,live}=fixture(t)
  const asset=(p,dir)=>({...p,dir,packageDir:path.join(dir,'node_modules',p.name)})
  const store=createOnlineStore(env,{
    stage:async(p,dir)=>validateOnlinePlugin(env,stage(p.name,p.version,{},dir)),
    activate:(p,dir)=>activatePlugin(env,asset(p,dir)),deactivate:(p,dir)=>deactivatePlugin(env,asset(p,dir)),status:(p,dir)=>pluginStatus(env,asset(p,dir)),
  })
  t.after(()=>store.dispose())
  const change=(action,v)=>store.change({kind:'plugin',action,name,...(v && {plan:{kind:'plugin',name,source:name,version:v}})})
  await change('install','1.0.0');saveProfileSnapshot(spaceHome,profile)
  live.push({options:{name},fiber:{state:2,uid:3}})
  assert.equal((await change('update','2.0.0')).items[0].state,'saved')
  assert.ok(rollbackLastProfileSnapshot(mainHome,spaceId).ok);boot()
  assert.equal(doc().dshOnlinePlugins[name].version,'2.0.0')
  await change('rollback');assert.equal(doc().dshOnlinePlugins[name].version,'1.0.0')
  await change('disable');assert.ok(!stat(link));assert.ok(!boot().bundles.includes(name))
  await change('enable');assert.ok(stat(link).isSymbolicLink())
  await change('remove');assert.ok(!stat(link));assert.deepEqual(await store.list('plugin'),[])
})
