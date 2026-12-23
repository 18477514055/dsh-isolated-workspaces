import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { prepareMainExtension } from '../lib/main-extension.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { loadLocalToolModule } from '../lib/local-tools-loader.js'
import { readMainProfileManifest } from '../lib/generator.js'
import { WorkspaceRegistry } from '../lib/registry.js'

const read = p => fs.readFileSync(p,'utf8')
function put(p,data) {
  fs.mkdirSync(path.dirname(p),{recursive:true})
  fs.writeFileSync(p,typeof data === 'string' ? data : JSON.stringify(data))
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'hall-main-ext-'))
  t.after(() => safeRemoveDir(root))
  const home = path.join(root,'main'), profile = path.join(home,'profiles','desktop'), pkg = path.join(profile,'package.json')
  const reg = path.join(home,'plugin-data','dsh-isolated-workspaces','registry.json')
  const prepare = (kind,action,name,fields={}) => prepareMainExtension({mainHome:home},{kind,action,name,...fields})
  const call = async (...args) => (await prepare(...args)).apply()
  fs.mkdirSync(home)
  return {home,root,pkg,reg,profile,prepare,call,backup:r => read(path.join(home,'safety','main-extensions',r.backupId,'before.json'))}
}
const skill = name => `---\nname: ${name}\ndescription: test skill\n---\nPrivate test body.\n`
const code = name => `export default {name:'${name}',async execute(){return {ok:true}}}`
const plugin = name => ({
  'package.json':JSON.stringify({name,version:'1.0.0',type:'module',main:'lib/index.js',dsh:{bundle:{patch:'./cordis.patch.yml'}}}),
  'lib/index.js':`export function apply(ctx){ctx.registered=true}`,
  'cordis.patch.yml':`- insert:\n    - id: ${name}\n      name: ${name}\n`,
})
const manifest = {dependencies:{other:'1'},dsh:{profile:{bundles:['other']}}}

test('skill: pure preview, single use, drift protection, verified backup and no implicit space changes',async t => {
  const {home,prepare,call,backup} = fixture(t), name = 'example-skill', content = skill(name)
  const file = path.join(home,'skills',name,'SKILL.md')
  const p = await prepare('skill','install',name,{content})
  assert.equal(p.write,true); assert.match(p.summary,/SHA-256: - → [a-f0-9]{64}/)
  assert.ok(!p.summary.includes('Private test body')); assert.deepEqual(fs.readdirSync(home),[])
  const result = await p.apply(); assert.equal(read(file),content); assert.equal(JSON.parse(backup(result)).source,null)
  await assert.rejects(p.apply())
  const listing = await prepare('skill','list'); assert.equal(listing.write,false)
  assert.deepEqual((await listing.apply()).items,[{name}])
  const change = () => prepare('skill','update',name,{content:content+'new'})
  const stale = await change(); put(file,content+'editor'); await assert.rejects(stale.apply()); assert.equal(read(file),content+'editor')
  const updated = await (await change()).apply(); assert.equal(JSON.parse(backup(updated)).source,content+'editor')
  assert.equal(read(file),content+'new'); assert.ok(!fs.existsSync(path.join(home,'workspaces')))
  const extra = path.join(path.dirname(file),'extra.txt'); put(extra,'retained'); await assert.rejects(call('skill','remove',name))
  assert.equal(read(extra),'retained'); fs.unlinkSync(extra); await call('skill','remove',name); assert.ok(!fs.existsSync(file))
})

test('tool: never execute source on preview or save; registry toggles preserve unrelated areas and exclude them from backups',async t => {
  const {home,prepare,call,reg,backup} = fixture(t), name = 'example_tool'
  const file = path.join(path.dirname(reg),'tools',name+'.mjs')
  const source = `throw Error('not executed');\n`+code(name)
  const p = await prepare('local_tool','install',name,{code:source})
  assert.deepEqual(fs.readdirSync(home),[]); assert.ok(!p.summary.includes('not executed'))
  await p.apply(); assert.equal(read(file),source)
  await assert.rejects(call('local_tool','update',name,{code:code(name)+' invalid !'})); assert.equal(read(file),source)
  const updated = await call('local_tool','update',name,{code:code(name)})
  assert.equal(JSON.parse(backup(updated)).source,source)
  assert.deepEqual(await (await loadLocalToolModule(file)).execute(),{ok:true})
  const doc = {version:1,spaces:{demo:{primaryDir:home,env:{TEST:'not-for-output'}}},custom:1}
  put(reg,doc)
  const on = await call('local_tool','enable',name)
  assert.ok(!backup(on).includes('not-for-output')); assert.deepEqual(JSON.parse(read(reg)),{...doc,mainEnabledLocalTools:[name]})
  assert.deepEqual(new WorkspaceRegistry({mainHome:home}).getMainEnabledLocalTools(),[name])
  assert.deepEqual((await call('local_tool','list')).items,[{name,enabled:true}])
  await assert.rejects(call('local_tool','remove',name))
  await call('local_tool','disable',name); assert.deepEqual(JSON.parse(read(reg)),{...doc,mainEnabledLocalTools:[]})
  await call('local_tool','remove',name); assert.ok(!fs.existsSync(file))
})

test('plugin: three-file managed package resolves, enables, disables, rejects external edits and withdraws',async t => {
  const {home,profile,prepare,call,pkg,backup} = fixture(t), name = 'dsh-main-example', files = plugin(name)
  put(pkg,manifest)
  const p = await prepare('plugin','install',name,{files}); files['lib/index.js'] = `throw Error('mutated')`
  assert.deepEqual(fs.readdirSync(profile),['package.json']); assert.ok(!p.summary.includes('ctx.registered'))
  const result = await p.apply(); assert.equal(JSON.parse(backup(result)).manifest,JSON.stringify(manifest))
  const mod = await import(pathToFileURL(createRequire(pkg).resolve(name))), ctx = {}; mod.apply(ctx); assert.ok(ctx.registered)
  assert.deepEqual(readMainProfileManifest(home).bundles,['other',name]); assert.ok(!fs.existsSync(path.join(home,'workspaces')))
  await assert.rejects(call('plugin','install',name,{files:plugin(name)}))
  await call('plugin','disable',name); assert.deepEqual(readMainProfileManifest(home).bundles,['other'])
  await call('plugin','enable',name); assert.ok((await call('plugin','list')).items.find(i => i.name === name).enabled)
  const codePath = path.join(profile,'private-plugins',name,'lib','index.js'), source = read(codePath)
  const remove = await prepare('plugin','remove',name); put(codePath,source+'\n'); await assert.rejects(remove.apply())
  assert.equal(read(codePath),source+'\n'); put(codePath,source)
  const removed = await call('plugin','remove',name); assert.deepEqual(JSON.parse(backup(removed)).files,plugin(name))
  assert.deepEqual(JSON.parse(read(pkg)),manifest); assert.ok(!fs.lstatSync(path.join(profile,'node_modules',name),{throwIfNoEntry:false}))
})

test('reject traversal, package collisions, core names, malformed input and secret-shaped data',async t => {
  const {pkg,prepare,call,profile} = fixture(t), name = 'dsh-local-demo'
  put(pkg,manifest)
  for (const id of ['../bad','computer-use','dsh-workspace-architect','aux','x:evil']) await assert.rejects(prepare('skill','install',id,{content:skill(id)}))
  for (const id of ['workspace_test','pwsh','../bad','con','spacejs_test','glob','apply_patch','session_event_read']) await assert.rejects(prepare('local_tool','install',id,{code:code(id)}))
  for (const id of ['dsh-isolated-workspaces','@deepseek-ai/core','../bad','other']) await assert.rejects(prepare('plugin','install',id,{files:plugin(id)}))
  for (const patch of [{'../x':'x'},{'cordis.patch.yml':'- remove: other'},{'package.json':'{"scripts":{}}'}]) {
    await assert.rejects(call('plugin','install',name,{files:{...plugin(name),...patch}}))
  }
  await assert.rejects(prepare('skill','install','test',{content:skill('test')+'password=not-for-output'}),err => !err.message.includes('not-for-output'))
  put(path.join(profile,'node_modules',name,'keep'),'user')
  await assert.rejects(call('plugin','install',name,{files:plugin(name)})); assert.equal(read(path.join(profile,'node_modules',name,'keep')),'user')
  assert.deepEqual(JSON.parse(read(pkg)),manifest)
})

test('intervening grants, linked ancestors, hard links and linked backup paths fail closed',async t => {
  const {root,home,reg,prepare,call} = fixture(t), name = 'guard-test', out = path.join(root,'outside')
  const file = path.join(home,'skills',name,'SKILL.md'), content = skill(name)
  fs.mkdirSync(out); put(file,content)
  const stage = () => prepare('skill','update',name,{content:content+'v2'})
  const p = await stage(); put(reg,{spaces:{one:{allowedSkills:[name]}}}); await assert.rejects(p.apply()); await assert.rejects(stage())
  fs.unlinkSync(reg); const q = await stage(); fs.linkSync(file,path.join(out,'old')); await assert.rejects(q.apply())
  fs.unlinkSync(path.join(out,'old')); const r = await stage(); fs.symlinkSync(out,path.join(home,'safety'),'junction'); await assert.rejects(r.apply())
  assert.equal(read(file),content); assert.deepEqual(fs.readdirSync(out),[])
  fs.symlinkSync(out,path.join(path.dirname(reg),'tools'),'junction')
  await assert.rejects(call('local_tool','install','guard_tool',{code:code('guard_tool')})); assert.deepEqual(fs.readdirSync(out),[])
})

test('injected registration failure rolls back both plugin publishing and withdrawal, including the junction', async t => {
  const {pkg,profile,call} = fixture(t), name = 'dsh-main-rollback', files = plugin(name)
  put(pkg,manifest)
  const target = path.join(profile,'private-plugins',name), link = path.join(profile,'node_modules',name)
  const failCommit = async action => {
    const rename = fs.renameSync
    let hit = false
    try {
      fs.renameSync = function(a,b) {
        if (b === pkg) { hit = true; throw Error('simulated registration failure') }
        return rename(a,b)
      }
      await assert.rejects(call('plugin',action,name,{files}))
    } finally { fs.renameSync = rename }
    assert.ok(hit)
  }
  await failCommit('install')
  assert.equal(read(pkg),JSON.stringify(manifest)); assert.ok(!fs.lstatSync(link,{throwIfNoEntry:false})); assert.ok(!fs.existsSync(target))
  await call('plugin','install',name,{files}); const before = read(pkg)
  await failCommit('remove')
  assert.equal(read(pkg),before); assert.equal(fs.realpathSync.native(link),target)
  assert.equal(read(path.join(target,'lib','index.js')),files['lib/index.js'])
  await call('plugin','remove',name)
})

test('stale registry and forged plugin junction cannot redirect approved changes',async t => {
  const {pkg,profile,prepare,call,root,reg} = fixture(t), name = 'dsh-local-fixture'
  put(pkg,manifest); await call('plugin','install',name,{files:plugin(name)})
  const disable = await prepare('plugin','disable',name), link = path.join(profile,'node_modules',name)
  const outside = path.join(root,'outside'); put(path.join(outside,'keep'),'user')
  fs.unlinkSync(link); fs.symlinkSync(outside,link,'junction')
  await assert.rejects(disable.apply()); assert.equal(read(path.join(outside,'keep')),'user')
  const tool = 'trusted_tool'; await call('local_tool','install',tool,{code:code(tool)})
  const enable = await prepare('local_tool','enable',tool)
  put(reg,{spaces:{},mainEnabledLocalTools:['unrelated']}); const before = read(reg)
  await assert.rejects(enable.apply()); assert.equal(read(reg),before)
})
