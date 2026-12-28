import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { parse } from 'yaml'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { registerPluginIntoMainDesktop } from '../lib/workspace-tools.js'
import { planDesktopLinks } from '../lib/desktop-links.js'
import { prepareMainExtension } from '../lib/main-extension.js'

const j = path.join, read = f => fs.readFileSync(f,'utf8'), stat = f => fs.lstatSync(f,{throwIfNoEntry:false})
const spec = dir => 'link:'+dir.replaceAll('\\','/')
const put = (file,body) => {
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,typeof body === 'string' ? body : JSON.stringify(body))
}
const rows = f => parse(read(f)).importers['.'].dependencies
const unrelated = "      untouched:\r\n        specifier: '1'  # retain this\r\n        version: 1.0.0\r\n"
function fixture(t,name = '@scope/dsh-example') {
  const home = fs.mkdtempSync(j(fs.realpathSync.native(os.tmpdir()),'desktop-links-'))
  t.after(() => safeRemoveDir(home))
  const profile = j(home,'profiles','desktop'), manifest = j(profile,'package.json'), modules = j(profile,'node_modules')
  const link = j(modules,name), locks = [j(profile,'pnpm-lock.yaml'),j(modules,'.pnpm','lock.yaml')]
  put(manifest,'{ "dependencies": {"untouched" : "1"}, "dsh":{"profile":{"bundles":[]}} }\r\n')
  locks.forEach((file,i) => put(file,`# ${i}\r\nlockfileVersion: '9.0'\r\nimporters:\r\n  .:\r\n    dependencies:\r\n${unrelated}packages: {}\r\nsnapshots: {}\r\n`))
  const source = (folder,version) => {
    const dir = j(home,'local-plugins',folder)
    put(j(dir,'package.json'), {name,version})
    return dir
  }
  const first = source('old','1.0.0'), next = source('new # name','2.0.0')
  const register = pluginDir => registerPluginIntoMainDesktop({mainHome:home,pkgName:name,pluginDir})
  const snapshot = () => [manifest,...locks].map(read)
  return {home,profile,manifest,modules,link,locks,first,next,name,register,snapshot}
}

test('registration moves a scoped package and edits only its own importer in both locks', t => {
  const {register,first,next,link,name,locks,manifest,snapshot} = fixture(t)
  for (const dir of [first,next]) {
    assert.equal(register(dir).linkedTo,dir)
    assert.equal(fs.realpathSync.native(link),dir)
    const pkg = JSON.parse(read(manifest))
    assert.equal(pkg.dependencies[name],spec(dir)); assert.deepEqual(pkg.dsh.profile.bundles,[name])
    assert.ok(read(manifest).includes('"untouched" : "1"'))
    locks.forEach((file,i) => {
      assert.deepEqual(rows(file)[name],{specifier:spec(dir),version:spec(dir)})
      assert.ok(read(file).startsWith(`# ${i}\r\n`)); assert.ok(read(file).includes(unrelated))
    })
    const before = snapshot(); register(dir); assert.deepEqual(snapshot(),before)
  }
  safeRemoveDir(first)
  assert.equal(JSON.parse(read(j(link,'package.json'))).version,'2.0.0')
})

test('reject real entry, busy profile, missing/invalid locks and incorrect package identity', t => {
  const {register,profile,first,link,locks,snapshot} = fixture(t)
  const before = snapshot()
  put(j(link,'keep'),'user'); assert.throws(() => register(first)); assert.equal(read(j(link,'keep')),'user')
  safeRemoveDir(link)
  for (const filename of ['lock','.hall-update.lock']) {
    const file = j(profile,filename); put(file,'999999\n')
    assert.throws(() => register(first)); assert.equal(read(file),'999999\n'); fs.unlinkSync(file)
  }
  put(j(first,'package.json'),{name:'other',version:'1.0.0'})
  assert.throws(() => register(first)); assert.deepEqual(snapshot(),before); assert.ok(!stat(link))
  fs.unlinkSync(locks[1]); assert.throws(() => register(first),/preflight/)
  put(locks[1],'bad: ['); assert.throws(() => register(first),/preflight/)
  assert.equal(read(locks[0]),before[1]); assert.ok(!stat(link))
})

test('failure creating the new junction, writing either lock or publishing the manifest restores original bytes and link', t => {
  const {register,profile,first,next,manifest,link,locks,snapshot} = fixture(t)
  register(first)
  const before = snapshot(), inode = stat(link).ino
  for (const file of [link,...locks,manifest]) {
    const method = file === link ? 'symlinkSync' : 'renameSync', orig = fs[method]
    let hits = 0
    fs[method] = (source,dest,...args) => {
      if (dest === file && ++hits === 1) {
        assert.equal(read(j(profile,'lock')),`${process.pid}\n`)
        throw Error('injected failure')
      }
      return orig(source,dest,...args)
    }
    try { assert.throws(() => register(next),/injected failure/) } finally { fs[method] = orig }
    assert.equal(hits,1); assert.deepEqual(snapshot(),before)
    assert.equal(stat(link).ino,inode); assert.equal(fs.realpathSync.native(link),first)
    assert.ok(!stat(j(profile,'lock')))
  }
})

test('approval drift and rollback do not overwrite a concurrent editor', t => {
  const {home,register,link,first,next,name,manifest,locks,snapshot} = fixture(t)
  register(first)
  const [before,a,b] = snapshot(), pkg = JSON.parse(before)
  pkg.dependencies[name] = spec(next)
  const plan = () => planDesktopLinks({home,before,pkg,names:[name]})
  const p = plan(); put(locks[1],b+'# editor\n')
  assert.throws(() => p.commit()); assert.deepEqual(snapshot(),[before,a,b+'# editor\n'])
  put(locks[1],b)
  assert.throws(() => plan().commit({verify(){ put(locks[0],a+'# new edit\n') }}),/rollback conflict/)
  assert.deepEqual(snapshot(),[before,a+'# new edit\n',b]); assert.equal(fs.realpathSync.native(link),first)
})

test('first and last link in empty flow/block importers, lock drift on either side and redirected scope', t => {
  const {home,register,link,modules,first,next,name,manifest,locks,snapshot} = fixture(t)
  put(manifest,{dependencies:{},dsh:{profile:{bundles:[]}}})
  put(locks[0],"lockfileVersion: '9.0'\nimporters:\n  .: {}\npackages: {}\n")
  put(locks[1],"lockfileVersion: '9.0'\nimporters:\n  .:\n    devDependencies: {}\npackages: {}\n")
  register(first)
  for (const file of locks) {
    const original = read(file)
    put(file,original.replace('link:', 'link:stale/'))
    const stale = snapshot(); assert.throws(() => register(next)); assert.deepEqual(snapshot(),stale)
    assert.equal(fs.realpathSync.native(link),first); put(file,original)
  }
  const before = read(manifest), pkg = JSON.parse(before)
  delete pkg.dependencies[name]; pkg.dsh.profile.bundles = []
  planDesktopLinks({home,before,pkg,names:[name]}).commit()
  for (const file of locks) { assert.deepEqual(rows(file),{}); assert.ok(read(file).endsWith('packages: {}\n')) }
  const scope = j(modules,'@scope'), outside = j(home,'outside')
  fs.rmdirSync(scope); fs.mkdirSync(outside); fs.symlinkSync(outside,scope,'junction')
  assert.throws(() => register(next)); assert.deepEqual(fs.readdirSync(outside),[])
})

test('failed post-write verification restores the original manifest, both locks and junction', t => {
  const {register,link,first,next,snapshot} = fixture(t)
  register(first)
  const before = snapshot()
  put(j(next,'package.json'),{name:'@scope/dsh-example',version:'not-semver'})
  assert.throws(() => register(next),/package_version/)
  assert.deepEqual(snapshot(),before); assert.equal(fs.realpathSync.native(link),first)
})

test('managed main plugin approval covers the lock pair; disabling preserves pins and removal removes both', async t => {
  const {home,profile,link,name,locks} = fixture(t,'dsh-main-example')
  const files = {
    'package.json':JSON.stringify({name,version:'1.0.0',type:'module',main:'lib/index.js',dsh:{bundle:{patch:'./cordis.patch.yml'}}}),
    'lib/index.js':'export function apply() {}',
    'cordis.patch.yml':`- insert:\n    - id: ${name}\n      name: ${name}\n`,
  }
  const prepare = action => prepareMainExtension({mainHome:home},{kind:'plugin',name,action,files})
  const call = async action => (await prepare(action)).apply()
  const stale = await prepare('install'); fs.appendFileSync(locks[1],'# edited\n')
  await assert.rejects(stale.apply()); assert.ok(!stat(link))
  await call('install'); const pinned = locks.map(read)
  for (const file of locks) assert.deepEqual(rows(file)[name],{specifier:`link:./private-plugins/${name}`,version:`link:private-plugins/${name}`})
  await call('disable'); await call('enable'); assert.deepEqual(locks.map(read),pinned)
  await call('remove'); assert.ok(!stat(link)); assert.ok(!stat(j(profile,'private-plugins',name)))
  for (const file of locks) { assert.equal(rows(file)[name],undefined); assert.ok(read(file).includes(unrelated)) }
})

test('development installer dry-run, legacy migration and uninstall run only in a disposable tree', t => {
  const {home,profile,link,name,locks,snapshot,manifest,modules} = fixture(t,'dsh-isolated-workspaces')
  const dir = j(home,'project'), script = 'tools/install-to-desktop.mjs', legacy = 'dsh-workspaces'
  for (const file of [script,'lib/desktop-links.js','lib/desktop-health.js','lib/fs-utils.js','lib/hall/updates-package.js']) {
    put(j(dir,file),read(new URL('../'+file,import.meta.url)))
  }
  const yaml = path.dirname(createRequire(import.meta.url).resolve('yaml/package.json'))
  fs.mkdirSync(j(dir,'node_modules')); fs.symlinkSync(yaml,j(dir,'node_modules','yaml'),'junction')
  put(j(dir,'package.json'),{name,type:'module',version:'1.0.0',dsh:{bundle:{patch:'./cordis.patch.yml'},client:{platform:'web'}}})
  put(j(dir,'cordis.patch.yml'),'- insert: []')
  put(j(dir,'lib/index.js'),`export const name = '${name}'`); put(j(dir,'lib/client.js'),`export default {id: '${name}'}`)
  for (const file of ['credentials-ro','sandbox-provider','multi-root-runner']) put(j(dir,'lib',file+'.js'),'export {}')
  put(manifest,{dependencies:{[legacy]:spec(dir)},dsh:{profile:{bundles:[legacy]}}})
  for (const file of locks) put(file,`lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      ${legacy}:\n        specifier: ${spec(dir)}\n        version: ${spec(dir)}\n`)
  const old = j(modules,legacy); fs.symlinkSync(dir,old,'junction')
  const run = (...args) => {
    const r = spawnSync(process.execPath,[script,'--home',home,...args],{cwd:dir,encoding:'utf8',windowsHide:true,timeout:20000})
    assert.equal(r.status,0,r.stderr); return JSON.parse(r.stdout)
  }
  const initial = snapshot(); assert.ok(run('--dry-run').dryRun); assert.deepEqual(snapshot(),initial); assert.ok(!stat(j(dir,'_backup')))
  const result = run(); assert.equal(result.ok,true); assert.equal(result.lockBackups.length,2)
  assert.deepEqual([result.backupPath,...result.lockBackups].map(read),initial)
  assert.equal(fs.realpathSync.native(link),dir); assert.ok(!stat(old))
  for (const file of locks) { assert.equal(rows(file)[legacy],undefined); assert.equal(rows(file)[name].specifier,spec(dir)) }
  assert.ok(run('--uninstall').ok); assert.ok(!stat(link)); assert.ok(stat(j(dir,'package.json')))
  for (const file of locks) assert.deepEqual(rows(file),{})
  assert.ok(!stat(j(profile,'lock')))
})
