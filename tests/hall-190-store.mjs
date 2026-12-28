import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WorkspaceRegistry } from '../lib/registry.js'
import { generateSpaceProfile } from '../lib/generator.js'
import { resolveDshInstall } from '../lib/paths.js'
import { createCenterActions } from '../lib/center-actions.js'
import { createResourceCenter, resourceCenterStateFile } from '../lib/resource-center.js'
import { createPoolInstaller } from '../lib/pool-installer.js'
import { gcUnusedPoolVersions, stagePoolPackageVersion, releasePoolCandidate, getPoolPackageEntry,
  readPoolPackages, versionDirOf, withPoolPackageLock } from '../lib/pool-store.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const name = 'dsh-store-fixture', id = `pool:plugin:${name}`
const read = file => JSON.parse(fs.readFileSync(file,'utf8'))
const write = (file,doc) => fs.writeFileSync(file,JSON.stringify(doc))
const human = {id:'main',human:true,hall:true}
function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'pool-190-')))
  t.after(()=>safeRemoveDir(root))
  const mainHome = path.join(root,'main'), project = path.join(root,'project'), localPath = path.join(root,'plugin')
  const desktop = path.join(mainHome,'profiles','desktop')
  for (const d of [desktop,project,localPath]) fs.mkdirSync(d,{recursive:true})
  write(path.join(desktop,'package.json'),{name:'dsh-profile-desktop',private:true,dependencies:{},
    dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}})
  fs.writeFileSync(path.join(desktop,'cordis.patch.yml'),'[]\n')
  const registry = new WorkspaceRegistry({mainHome})
  const space = registry.create({name:'Store fixture',primaryDir:project,isolationMode:'normal',instancePolicy:{outbound:'collab',inbound:'open'}})
  const targetId = space.id, installAnchor = resolveDshInstall({}).installAnchor || null
  const profile = path.join(mainHome,'workspaces',targetId,'profiles','web')
  const link = path.join(profile,'node_modules',name)
  const pkg = () => read(path.join(profile,'package.json'))
  const rebuild = () => generateSpaceProfile({mainHome,installAnchor,space:registry.get(targetId)})
  rebuild()
  const activity = {[targetId]:false}
  const env = {mainHome,registry,installAnchor,activity}
  const center = createResourceCenter(env)
  const installer = createPoolInstaller({...env,center})
  const actions = createCenterActions({...env,center})
  const bind = async () => {
    const result = await actions.run({action:'bind',id,targetId,mode:'shared',confirmed:true},human)
    assert.equal(result.ok,true,result.code)
  }
  const writePlugin = (dir,v,patchId=name) => {
    write(path.join(dir,'package.json'),{name,version:`${v}.0.0`,type:'module',main:'./index.js',
      exports:{'.':'./index.js'},dsh:{bundle:{patch:'./cordis.patch.yml'}}})
    fs.writeFileSync(path.join(dir,'index.js'),`export const name='${name}'; export function apply(){}; export const value=${v}\n`)
    fs.writeFileSync(path.join(dir,'cordis.patch.yml'),`- insert:\n    - id: ${patchId}\n      name: ${name}\n`)
  }
  const install = (v,patchId=name,mode='copy') => {
    writePlugin(localPath,v,patchId)
    return installer.importLocal({kind:'plugin',mode,localPath})
  }
  // A 1.9 home may already have a pending immutable release at upgrade time.
  // Use real staged bytes and the actual package-index transaction, not a
  // mocked settle() or an assumption that a busy 2.0 reader creates a queue.
  const legacyQueue = async v => {
    const version=`${v}.0.0`
    const staged=await stagePoolPackageVersion({mainHome,entryId:id,kind:'plugin',name,version,
      sourceMeta:{sourceType:'local-copy',patchIds:[name]},stageFn(dir){
        const root=path.join(dir,'node_modules',name)
        fs.mkdirSync(root,{recursive:true});writePlugin(root,v)
      }})
    assert.equal(center.internal.transaction({mutate(state){
      const current=state.entries[id]
      current.pendingUpdate={kind:'update',version,fromVersion:current.version,requestedAt:new Date().toISOString(),
        digest:staged.hash,lineage:current.lineage,payload:{sourceMeta:staged.sourceMeta,
          poolPackage:{kind:'plugin',source:'local-copy',versionId:staged.versionId,packageName:name,hash:staged.hash}}}
    }}).ok,true)
    assert.equal(createResourceCenter(env).internal.versions(id).pendingUpdate.version,version)
    return staged
  }
  const actual = (v,vid) => {
    // New center, new profile, physical target and bytes. Do not trust the action response.
    assert.equal(createResourceCenter(env).internal.getPoolEntry(id)?.version,`${v}.0.0`)
    assert.equal(getPoolPackageEntry(mainHome,id)?.currentVersionId,vid)
    rebuild()
    assert.equal(pkg().dshPoolPlugins?.[name]?.versionId,vid)
    assert.equal(fs.lstatSync(link).isSymbolicLink(),true)
    assert.equal(path.relative(fs.realpathSync.native(link),path.join(versionDirOf(mainHome,vid),'node_modules',name)),'')
    assert.equal(read(path.join(link,'package.json')).version,`${v}.0.0`)
    assert.equal(fs.readFileSync(path.join(link,'index.js'),'utf8').endsWith(`value=${v}\n`),true)
  }
  const versions = () => Object.keys(readPoolPackages(mainHome).versions).length
  return {...env,center,installer,targetId,link,pkg,rebuild,bind,install,legacyQueue,actual,versions}
}

test('回滚与旧队列只读取已提交目录 / immutable switches, historical queue, real junctions and bytes',async t=>{
  const {mainHome,center,installer,targetId,activity,install,bind,legacyQueue,actual,versions,link} = fixture(t)
  const one = await install(1)
  await bind()
  actual(1,one.versionId)
  const two = await install(2)
  actual(2,two.versionId)
  assert.equal(installer.rollback({id}).restored,true)
  actual(1,one.versionId)
  assert.equal(center.internal.getPoolEntry(id).lineage.scheme,'local-plugin')
  // Emulate a 1.8 rollback that lost the lineage key.
  const file = resourceCenterStateFile(mainHome), old = read(file)
  delete old.entries[id].lineage
  write(file,old)
  const three = await install(3)
  actual(3,three.versionId)
  await assert.rejects(install(4,'different-patch'),e=>e.code==='LINEAGE_CONFLICT')
  actual(3,three.versionId)
  activity[targetId] = true
  const four = await legacyQueue(4)
  actual(3,three.versionId)
  gcUnusedPoolVersions(mainHome)
  assert.equal(versions(),3)
  activity[targetId] = false // cancellation must win the race with opportunistic settlement
  assert.equal(center.apply({action:'cancelUpdate',id}).cancelled,true)
  actual(3,three.versionId)
  assert.equal(fs.existsSync(versionDirOf(mainHome,four.versionId)),false)
  activity[targetId] = true
  const five = await legacyQueue(5)
  actual(3,three.versionId)
  assert.equal(center.settle({[targetId]:false}).settled.length,1)
  actual(5,five.versionId)
  assert.equal(versions(),2)
  // A busy reader keeps the old link until its own next refresh. The pool
  // pointer and verified rollback slot can advance without disturbing it.
  assert.deepEqual(center.internal.references(id).busy,[targetId])
  assert.equal(installer.rollback({id}).restored,true)
  assert.equal(read(path.join(link,'package.json')).version,'5.0.0')
  assert.equal(center.internal.getPoolEntry(id).version,'3.0.0')
  assert.equal(center.settle({[targetId]:false}).settled.length,0)
  actual(3,three.versionId)
  const six=await install(6)
  assert.equal(six.deferred,false)
  assert.equal(read(path.join(link,'package.json')).version,'3.0.0')
  actual(6,six.versionId)
})

test('并发暂存与回收 / stage lease protects both sides of await, orphan cleanup stays local',async t=>{
  const {mainHome,install,versions} = fixture(t)
  const one = await install(1)
  let resume
  const waiting = new Promise(r=>{resume=r})
  let started
  const startedPromise = new Promise(r=>{started=r})
  const candidate = stagePoolPackageVersion({mainHome,entryId:id,name,kind:'plugin',version:'2.0.0',stageFn:async dir=>{
    fs.writeFileSync(path.join(dir,'probe'),'part')
    started(dir)
    await waiting
    fs.appendFileSync(path.join(dir,'probe'),'2')
  }})
  const dir = await Promise.race([startedPromise,candidate])
  try {
    assert.equal(gcUnusedPoolVersions(mainHome).removed.length,0)
    assert.equal(fs.existsSync(dir),true)
  } finally { resume() }
  const staged = await candidate
  assert.equal(gcUnusedPoolVersions(mainHome).removed.length,0)
  assert.equal(fs.readFileSync(path.join(dir,'probe'),'utf8'),'part2')
  assert.equal(getPoolPackageEntry(mainHome,id).currentVersionId,one.versionId)
  releasePoolCandidate(mainHome,staged.versionId)
  assert.equal(fs.existsSync(dir),false)
  assert.equal(versions(),1)
  await assert.rejects(stagePoolPackageVersion({mainHome,entryId:id,name,kind:'plugin',version:'3.0.0',
    stageFn(){throw new Error('fixture-fail')}}),/fixture-fail/)
  assert.equal(versions(),1)
})

test('引用落后多个版本仍受保护 / GC keeps the profile target but exposes one rollback only',async t=>{
  const {mainHome,center,installer,install,bind,actual,versions} = fixture(t)
  const one = await install(1)
  await bind()
  const two = await install(2), three = await install(3), four = await install(4)
  assert.equal(versions(),3)
  assert.equal(fs.existsSync(versionDirOf(mainHome,one.versionId)),true)
  assert.equal(fs.existsSync(versionDirOf(mainHome,two.versionId)),false)
  assert.equal(center.internal.versions(id).archived.length,1)
  actual(4,four.versionId)
  gcUnusedPoolVersions(mainHome)
  assert.equal(versions(),2)
  assert.equal(fs.existsSync(versionDirOf(mainHome,one.versionId)),false)
  assert.equal(installer.rollback({id}).restored,true)
  actual(3,three.versionId)
})

test('失败原子性 / package lock conflict and corrupt queued release never advance pointers',async t=>{
  const {mainHome,center,activity,targetId,install,bind,actual,legacyQueue} = fixture(t)
  const one = await install(1)
  await bind()
  activity[targetId] = true
  const two = await legacyQueue(2)
  const idle = {[targetId]:false}
  const locked=withPoolPackageLock(mainHome,()=>center.settle(idle))
  assert.equal(locked.ok,false);assert.equal(locked.code,'busy')
  actual(1,one.versionId)
  fs.appendFileSync(path.join(versionDirOf(mainHome,two.versionId),'node_modules',name,'index.js'),'//tamper')
  const corrupt=center.settle(idle)
  assert.equal(corrupt.ok,false);assert.equal(corrupt.code,'POOL_VERSION_TAMPERED')
  actual(1,one.versionId)
  assert.equal(center.apply({action:'cancelUpdate',id}).ok,true)
  actual(1,one.versionId)
  const revision = center.internal.snapshot().revision
  assert.equal(center.internal.transaction({expectedRevision:revision-1,mutate(){throw Error('stale')}}).code,'state-changed')
  assert.throws(()=>center.internal.transaction({expectedRevision:revision,mutate(state){delete state.entries[id]; throw Error('abort')}}),/abort/)
  actual(1,one.versionId)
})

test('归档保留有效引用 / frozen binding blocks removal until unarchived and detached',async t=>{
  const {registry,center,installer,targetId,install,bind,actual} = fixture(t)
  await install(1)
  await bind()
  registry.setArchived(targetId,true)
  assert.equal(center.apply({action:'purgeTarget',targetId}).ok,false)
  assert.throws(()=>installer.remove({id}),e=>e.code==='in-use' && e.extra.bindings[0]?.archived && e.message.includes(targetId))
  const two = await install(2)
  assert.equal(registry.setArchived(targetId,false).poolRecovery.needsRebind.length,0)
  actual(2,two.versionId)
})

for (const scenario of ['retained','removed','replaced']) test(`1.8 旧归档 / legacy orphan ${scenario}`, async t=>{
  const {registry,center,installer,targetId,link,pkg,rebuild,install,bind,actual} = fixture(t)
  const one = await install(1)
  await bind()
  registry.setArchived(targetId,true)
  center.internal.transaction({mutate(state){delete state.bindings[id]}})
  if (scenario !== 'retained') installer.remove({id})
  if (scenario === 'replaced') await install(1,'other-source')
  const {poolRecovery} = registry.setArchived(targetId,false)
  if (scenario === 'retained') {
    assert.equal(poolRecovery.restored.length,1)
    actual(1,one.versionId)
    assert.equal(center.internal.bindingDecision({id,spaceId:targetId}).state,'explicit')
  } else {
    assert.equal(poolRecovery.needsRebind.length,1)
    assert.equal(poolRecovery.needsRebind[0].poolId,id)
    rebuild()
    assert.equal(Boolean(pkg().dshPoolPlugins?.[name]),false)
    assert.equal(Boolean(fs.lstatSync(link,{throwIfNoEntry:false})),false)
  }
})
