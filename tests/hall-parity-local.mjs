// Temporary fixture data only. No desktop dialog, ACL changes, real credentials or live Host.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { isUnderReal } from '../lib/paths.js'
import { WorkspaceCredentialsProvider, snapshotCredentialsFromMain } from '../lib/credentials-ro.js'
import { createSecretVault, shredFileSafe } from '../lib/secret-vault.js'
import { MultiRootSandboxProvider } from '../lib/sandbox-provider.js'
import { installLocalToolsLoader, resolveLocalToolsDir, syncSpaceLocalToolsCopies, saveLocalToolSource } from '../lib/local-tools-loader.js'

function root(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ws-parity-local-'))
  t.after(() => safeRemoveDir(dir))
  return dir
}
function write(file, text) {
  fs.mkdirSync(path.dirname(file), {recursive:true})
  fs.writeFileSync(file, text)
}
function setup(t) {
  const dir = root(t), localPath = path.join(dir,'local.yaml'), mainPath = path.join(dir,'main.yaml')
  const opts = {mainPath,localPath,watch:false}
  const providers = [], warnings = []
  t.after(()=>providers.forEach(p=>p.dispose()))
  const provider = (extra={})=>{
    const p = new WorkspaceCredentialsProvider({logger:{warn:(...a)=>warnings.push(a)}},{...opts,...extra})
    providers.push(p);return p
  }
  return {dir,provider,warnings,...opts}
}
test('physical boundary: allow new descendants, reject redirected or dangling parents', t=>{
  const dir=root(t), inside=path.join(dir,'inside'), outside=path.join(dir,'sibling')
  fs.mkdirSync(inside);fs.mkdirSync(outside)
  assert.ok(isUnderReal(inside,path.join(inside,'future','node')))
  const link=path.join(inside,'linked');fs.symlinkSync(outside,link,'junction')
  assert.equal(isUnderReal(inside,path.join(link,'child')),false)
  fs.rmdirSync(outside)
  assert.equal(isUnderReal(inside,path.join(link,'child')),false)
  assert.ok(isUnderReal(inside,path.join(inside,'..local')))
})
test('credential edits preserve other writers and strict-mode hidden records',async t=>{
  const f=setup(t),a=f.provider(),b=f.provider()
  await a.set('PARITY_A','fixture');await b.set('PARITY_B','fixture')
  assert.equal(f.provider().getSummary().localRefKeys.length,2)
  await b.modifyRecord('app/test',async()=>({kind:'fixture'}))
  const c=f.provider({strictReadOnly:true})
  assert.equal(await c.readRecord('app/test'),undefined)
  await c.modifyRecord('client-connection/test',async()=>({kind:'fixture'}))
  assert.equal((await f.provider().listRecords()).length,2)
  assert.equal(fs.existsSync(f.mainPath),false)
})
test('failed write leaves the previous in-memory snapshot intact',async t=>{
  const f=setup(t),p=f.provider()
  await p.set('PARITY_A','fixture')
  t.mock.method(fs,'renameSync',()=>{throw Error('mock write failure')})
  await assert.rejects(p.unset('PARITY_A'))
  assert.equal(p.getSummary().localRefKeys.length,1)
  await assert.rejects(p.set('PARITY_B','fixture'))
  assert.deepEqual(p.getSummary().localRefKeys,['PARITY_A'])
})
test('credential interface works through a host service proxy',async t=>{
  const f=setup(t),service=new Proxy(f.provider(),{})
  await service.set('PARITY_A','fixture')
  assert.equal(service.getSummary().localRefKeys.length,1)
})
test('proxying isolated credentials through an alias of the space root is rejected',async t=>{
  const f=setup(t), base=path.join(f.dir,'area'), alias=path.join(f.dir,'alternate')
  fs.mkdirSync(base);fs.symlinkSync(base,alias,'junction')
  const localPath=path.join(alias,'sub','local.yaml')
  const p=f.provider({localPath,isolatedLocalOnly:true})
  await assert.rejects(p.set('PARITY_A','fixture'))
  assert.equal(fs.existsSync(path.join(base,'sub')),false)
})
test('malformed document stays untouched; diagnostics never echo YAML source',async t=>{
  const f=setup(t), raw='refs: [fixture_invalid_source\n'
  write(f.mainPath,raw);write(f.localPath,raw)
  const p=f.provider()
  assert.doesNotMatch(JSON.stringify(f.warnings),/fixture_invalid_source/)
  await assert.rejects(p.set('PARITY_A','fixture'),e=>!String(e).includes('fixture_invalid_source'))
  assert.throws(()=>snapshotCredentialsFromMain(f),e=>!String(e).includes('fixture_invalid_source'))
  assert.ok(fs.readFileSync(f.localPath,'utf8')===raw)
})
test('snapshot rejects ambiguous or unreadable paths instead of losing local data',async t=>{
  const f=setup(t);write(f.localPath,'version: 1\nrefs: { PARITY_A: fixture }\n')
  fs.mkdirSync(f.mainPath)
  assert.throws(()=>snapshotCredentialsFromMain({...f,mode:'overwrite'}))
  assert.throws(()=>snapshotCredentialsFromMain({...f,mainPath:f.localPath}))
  assert.ok(f.provider({isolatedLocalOnly:true}).localRefs.has('PARITY_A'))
})
test('truncated source cannot clear a private snapshot on overwrite',t=>{
  const f=setup(t);write(f.localPath,'version: 1\nrefs: { PARITY_A: fixture }\n');write(f.mainPath,'')
  assert.throws(()=>snapshotCredentialsFromMain({...f,mode:'overwrite'}))
  assert.ok(f.provider({isolatedLocalOnly:true}).localRefs.has('PARITY_A'))
})
test('async record mutation cannot overwrite a newer edit or commit after disposal',async t=>{
  const f=setup(t),a=f.provider(),b=f.provider()
  await assert.rejects(a.modifyRecord('app/test',async()=>{
    await b.set('PARITY_A','fixture');return {kind:'fixture'}
  }))
  assert.ok(f.provider().localRefs.has('PARITY_A'))
  await assert.rejects(a.modifyRecord('app/test',async()=>{a.dispose();return {kind:'fixture'}}))
  assert.equal((await f.provider().listRecords()).length,0)
})
test('vault disposal or cancellation during prompt never publishes a handle',async t=>{
  for(const cancel of [true,false]) {
    const baseDir=root(t), signal=new AbortController(), gate=Promise.withResolvers()
    const v=createSecretVault({baseDir,promptProvider:async({outputFilePath})=>{
      await gate.promise;write(outputFilePath,'fixture');return {canceled:false}
    }})
    t.after(()=>v.dispose())
    const result=v.promptSecret({signal:signal.signal}).catch(()=>null)
    if(cancel)signal.abort();else v.dispose()
    gate.resolve();assert.ok(!(await result)?.secretHandle)
    assert.equal(fs.readdirSync(baseDir).length,0);assert.equal(v.listActiveSecrets().length,0)
  }
})
test('vault rejects linked roots and multi-link files; unlink failure is not reported as success',async t=>{
  const dir=root(t),target=path.join(dir,'target'),link=path.join(dir,'alias')
  fs.mkdirSync(target);fs.symlinkSync(target,link,'junction')
  const v=createSecretVault({baseDir:link,promptProvider:async()=>({canceled:true})});t.after(()=>v.dispose())
  await assert.rejects(v.promptSecret())
  const a=path.join(dir,'a'),b=path.join(dir,'b');write(a,'fixture');fs.linkSync(a,b)
  assert.equal(shredFileSafe(b),false);assert.equal(fs.statSync(a).size,7)
  fs.unlinkSync(b)
  const unlink=t.mock.method(fs,'unlinkSync',()=>{throw Error('busy')})
  try {assert.equal(shredFileSafe(a),false)} finally {unlink.mock.restore()}
})
test('sandbox releases abandoned allocations and refuses cached capabilities after disposal',t=>{
  const dir=root(t), p=new MultiRootSandboxProvider(null), sandboxMod={SandboxPreparationError:Error}
  t.after(()=>p.dispose());t.mock.method(os,'tmpdir',()=>dir)
  const aclMod={tempWriteSid(){throw Error('mock sid failure')}}
  assert.throws(()=>p.ensureTempCapability('s',dir,sandboxMod,aclMod))
  assert.deepEqual(fs.readdirSync(dir),[])
  let disposed=0
  Object.assign(aclMod,{tempWriteSid:()=> 'mock',AclWriteGrant:{create:()=>({add(){},dispose(){disposed++}})}})
  const first=p.ensureTempCapability('s',dir,sandboxMod,aclMod)
  fs.rmdirSync(first.dir)
  const next=p.ensureTempCapability('s',dir,sandboxMod,aclMod)
  assert.ok(fs.existsSync(next.dir));assert.equal(disposed,1)
  p.dispose();assert.equal(disposed,2)
  assert.throws(()=>p.ensureTempCapability('s',dir,sandboxMod,aclMod))
})
test('sandbox cancellation after deferred core load does not reach the backend',async t=>{
  const dir=root(t), p=new MultiRootSandboxProvider(null), abort=new AbortController()
  p.loadCore=async()=>{abort.abort();return {localMod:{LocalSandboxProvider:class {confine(){return {}}}}}}
  t.after(()=>p.dispose())
  await assert.rejects(p.confine(['noop'],{mode:'read-only',workspaceRoot:dir},abort.signal),{name:'AbortError'})
})
test('runner rejects ambiguous read-only declaration before loading any native packages',t=>{
  const dir=root(t), runner=fileURLToPath(new URL('../lib/multi-root-runner.js',import.meta.url))
  const child=spawnSync(process.execPath,[runner,'--workspace',dir,'--temp',dir,'--mode','read-only','--writable-dir',dir,'--','noop'],
    {cwd:dir,encoding:'utf8',env:process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{}})
  assert.equal(child.status,127);assert.match(child.stderr,/windows-acl-run: read-only/)
})
test('managed tool copies only remove unchanged files that were copied by this loader',t=>{
  const mainHome=root(t),spaceHome=path.join(mainHome,'space'),dir=path.join(spaceHome,'local-tools')
  const marker=path.join(dir,'.managed-local-tools.json'), sibling=path.join(spaceHome,'sibling.mjs')
  write(marker,JSON.stringify({copied:['../sibling']}));write(sibling,'fixture')
  write(path.join(dir,'mine.mjs'),'original')
  for(const name of ['alpha','beta'])write(path.join(resolveLocalToolsDir(mainHome),name+'.mjs'),'fixture')
  const sync=allowedLocalTools=>syncSpaceLocalToolsCopies({mainHome,spaceHome,allowedLocalTools})
  sync(['mine','alpha','beta']);assert.ok(fs.existsSync(sibling))
  write(path.join(dir,'alpha.mjs'),'edited');sync([])
  assert.deepEqual(fs.readdirSync(dir).sort(),['alpha.mjs','mine.mjs'])
})
test('linked local tool directory cannot redirect a save',async t=>{
  const mainHome=root(t),dir=resolveLocalToolsDir(mainHome),sibling=path.join(mainHome,'other')
  fs.mkdirSync(path.dirname(dir),{recursive:true});fs.mkdirSync(sibling);fs.symlinkSync(sibling,dir,'junction')
  await assert.rejects(saveLocalToolSource(mainHome,{name:'fixture',code:'export function execute(){}'}))
  assert.deepEqual(fs.readdirSync(sibling),[])
})
function loader(t) {
  const dir=root(t),tools=new Map(),state={names:[],dir}
  const instance=installLocalToolsLoader({mainHome:dir, getToolsDir:()=>state.dir,getEnabledNames:()=>state.names,
    ctx:{tools:{register(spec){tools.set(spec.name,spec);return ()=>tools.delete(spec.name)}}}})
  t.after(()=>instance.dispose())
  return {instance,state,tools,dir}
}
test('loader rejects differently named exports and clears diagnostics after removal',async t=>{
  const {instance,state,tools,dir}=loader(t)
  write(path.join(dir,'sample.mjs'),"export const name='other';export function execute(){}")
  state.names=['sample'];await instance.sync();assert.equal(tools.size,0);assert.ok(instance.getErrors().sample)
  state.names=[];await instance.sync();assert.deepEqual(instance.getErrors(),{})
})
test('switch at identical mtime loads from new directory and retires stale calls',async t=>{
  const {instance,state,tools,dir}=loader(t)
  const second=path.join(dir,'copy');state.names=['sample']
  for(const [folder,text] of [[dir,'one'],[second,'two']]) {
    const file=path.join(folder,'sample.mjs');write(file,`export function execute(){return '${text}'}`);fs.utimesSync(file,100,100)
  }
  await instance.sync();const old=tools.get('sample');assert.equal((await old.execute()).text,'one')
  state.dir=second;await instance.sync();assert.equal((await tools.get('sample').execute()).text,'two')
  assert.equal((await old.execute()).ok,false)
})
test('late imports cannot resurrect a disabled or disposed tool',async t=>{
  for(const dispose of [false,true]) {
    const {instance,state,tools,dir}=loader(t)
    write(path.join(dir,'sample.mjs'),'await new Promise(r=>setImmediate(r));export function execute(){}')
    state.names=['sample'];const loading=instance.sync()
    if(dispose)instance.dispose();else{state.names=[];await instance.sync()}
    await loading;assert.equal(tools.size,0)
  }
})
