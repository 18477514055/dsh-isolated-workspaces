import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createOnlineStore, digestVersion } from '../lib/online-store.js'

const kind = 'skill', name = 'demo'
const plan = (version, extra={}) => ({kind,name,source:'author/demo',path:'folder',version,description:'Demo',ref:'main',...extra})
const request = (action,p,extra={}) => ({kind:p?.kind || kind,name:p?.name || name,action,plan:p,...extra})
function fixture(t,spaceId='one',parent) {
  const mainHome = parent || fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws-online-store-'))
  if (!parent) t.after(()=>safeRemoveDir(mainHome))
  const spaceHome = path.join(mainHome,'workspaces',spaceId), root = path.join(spaceHome,'online-assets')
  const versions = path.join(root,'versions'), file = path.join(root,'state.json')
  fs.mkdirSync(spaceHome,{recursive:true})
  const rec = {id:spaceId}, policy = {mainHome,spaceHome,spaceId,getSpaceRecord:()=>rec}, env = {policy}
  const log = [], dirs = {}, control = {}, live = path.join(spaceHome,'registered')
  const active = () => fs.existsSync(live) ? fs.readFileSync(live,'utf8') : null
  const hooks = {
    async stage(p,d,ctx) {
      assert.deepEqual(fs.readdirSync(d),[]); assert.equal(path.dirname(d),versions)
      dirs[p.version] = d; log.push('stage '+p.version)
      fs.writeFileSync(path.join(d,'asset'),p.version)
      await control.stage?.(p,d,ctx)
    },
    async activate(p,d,ctx) {
      log.push('activate '+p.version+(ctx.recovering?' undo':''))
      assert.equal(fs.readFileSync(path.join(d,'asset'),'utf8'),p.version)
      if (ctx.recovering && active() === p.version) return
      assert.equal(active(),null)
      await control.activate?.(p,d,ctx)
      fs.writeFileSync(live,p.version,{flag:'wx'})
    },
    async deactivate(p,d,ctx) {
      log.push('deactivate '+p.version+(ctx.recovering?' undo':''))
      if (ctx.recovering && !active()) return
      assert.equal(active(),p.version)
      await control.deactivate?.(p,d,ctx)
      fs.unlinkSync(live)
    },
    async status(p) { return active() === p.version ? 'loaded' : 'error' },
  }
  const open = () => createOnlineStore(env,hooks), store = open()
  return {env,mainHome,spaceHome,root,versions,file,rec,policy,live,active,dirs,control,log,open,store,hooks}
}

test('read-only inventory, cold restart, update/rollback, disable, enable and one-previous retention',async t=>{
  const f = fixture(t), {store,log,dirs,active} = f
  assert.deepEqual(store.names(kind),[]); assert.equal(store.get(kind,name),null)
  assert.deepEqual(await store.list(kind),[]); assert.equal(fs.existsSync(f.root),false)
  const v1 = plan('v1',{args:['not-public'],files:[{sha:'abc'}]}), v2 = plan('v2')
  const added = await store.change(request('install',v1,{expectedPlan:null}))
  assert.equal(added.items[0].state,'loaded'); assert.equal(added.needsReload,false)
  assert.doesNotMatch(JSON.stringify(added),/not-public|files|abc|versions/)
  const current = store.get(kind,name); assert.deepEqual(current.plan,v1); current.plan.files[0].sha = 'x'
  assert.deepEqual(store.get(kind,name).plan,v1)
  store.dispose(); assert.throws(()=>store.get(kind,name))
  const cold = f.open(), change = (a,p,more)=>cold.change(request(a,p,more))
  assert.deepEqual(cold.names(kind),[name])
  await change('update',v2,{expectedPlan:v1})
  assert.deepEqual(log,['stage v1','activate v1','stage v2','deactivate v1','activate v2'])
  assert.deepEqual(cold.get(kind,name),{plan:v2,enabled:true,previous:'v1'})
  await change('rollback'); assert.equal(active(),'v1'); assert.equal(cold.get(kind,name).previous,'v2')
  await change('disable'); assert.equal(active(),null)
  const disabled = await change('update',plan('v3')); assert.equal(disabled.items[0].state,'disabled')
  assert.equal(active(),null); assert.ok(!fs.existsSync(dirs.v2)); assert.equal(fs.readdirSync(f.versions).length,2)
  await change('rollback'); assert.equal(active(),null)
  await change('enable'); assert.equal(active(),'v1')
  const foreign = path.join(f.versions,'d771c9b3-3d7a-42fc-aecc-6bab4e5b9552'); fs.mkdirSync(foreign)
  assert.deepEqual((await change('remove')).items,[]); assert.equal(active(),null)
  assert.deepEqual(fs.readdirSync(f.versions),[path.basename(foreign)])
})

test('scope, identity, expectedPlan, source, version types and cross-space copies',async t=>{
  const a = fixture(t), b = fixture(t,'two',a.mainHome), v = plan('v1')
  await a.store.change(request('install',v)); assert.deepEqual(b.store.names(kind),[])
  for (const action of ['update','rollback','enable','disable','remove']) {
    await assert.rejects(a.store.change(request(action,action==='update'?plan('v2'):undefined,{expectedPlan:plan('stale')})),/refresh/)
  }
  for (const extra of [{source:'author/other'},{path:'elsewhere'},{transport:'http'}]) {
    await assert.rejects(a.store.change(request('update',plan('v2',extra))),/source/)
  }
  await assert.rejects(a.store.change(request('install',plan('v2',{name:'Demo'}))),/name/)
  await assert.rejects(a.store.change(request('install',plan('v2',{name:'../x'}))))
  await assert.rejects(a.store.change(request('update',plan('v2'),{name:'different'})))
  assert.equal(a.log.length,2)
  a.policy.safeMode=true;await assert.rejects(a.store.change(request('remove')),/Safe mode/);a.policy.safeMode=false
  a.rec.archived=true;assert.throws(()=>a.store.names(kind));a.rec.archived=false
  a.policy.spaceHome=b.spaceHome;await assert.rejects(a.store.change(request('remove')));a.policy.spaceHome=a.spaceHome
  fs.mkdirSync(b.versions,{recursive:true});fs.copyFileSync(a.file,b.file)
  assert.throws(()=>b.store.names(kind));await assert.rejects(b.store.change(request('remove')))
  assert.equal(a.active(),'v1');assert.equal(b.active(),null)
  fs.writeFileSync(b.file,'{bad');await assert.rejects(b.store.list(kind));assert.throws(()=>b.store.get(kind,name))
  assert.equal(fs.readFileSync(b.file,'utf8'),'{bad')
})

test('workspace lock spans instances and awaits but not other spaces, and rechecks identity after stage',async t=>{
  const a = fixture(t), b = fixture(t,'two',a.mainHome)
  const p = plan('1.0.0',{kind:'plugin',name:'@org/pkg',source:'@org/pkg',bins:['example']})
  const seen = []
  a.control.stage = async ()=>{
    await assert.rejects(a.open().change(request('install',p)),/in progress/)
    seen.push((await b.store.change(request('install',p))).needsReload)
  }
  const result = await a.store.change(request('install',p))
  assert.deepEqual(seen,[true]);assert.equal(result.needsReload,true)
  assert.equal(a.active(),p.version);assert.equal(b.active(),p.version)
  a.control.stage=()=>{a.rec.id='two'}
  await assert.rejects(a.store.change(request('update',{...p,version:'2.0.0'})))
  assert.equal(a.active(),p.version);assert.equal(b.active(),p.version)
})

test('credential-free remote MCP can stage an empty tree; local-only paths and other scopes are rejected',async t=>{
  const f = fixture(t)
  const remote = {kind:'mcp',name:'docs',version:'remote',source:'https://example.org/mcp',transport:'streamable-http',needsReload:true}
  f.hooks.stage=async(_,d)=>assert.deepEqual(fs.readdirSync(d),[])
  f.hooks.activate=async p=>fs.writeFileSync(f.live,p.version,{flag:'wx'})
  for (const source of ['https://user:password@example.org/mcp','https://example.org/mcp?secret=1','C:\\private','/tmp/private']) {
    await assert.rejects(f.store.change(request('install',{...remote,source})))
  }
  await assert.rejects(f.store.change(request('install',remote,{scope:'main'})))
  assert.equal(fs.existsSync(f.root),false)
  const result = await f.store.change(request('install',remote))
  assert.equal(result.items[0].state,'loaded');assert.ok(result.needsReload)
  assert.deepEqual((await f.store.change({kind:'mcp',name:'docs',action:'remove'})).items,[])
})

test('all hook failures compensate only completed effects and never leak paths, contents or arguments',async t=>{
  const f=fixture(t), {store,control,log,active} = f
  const fail = ()=>{throw Error(f.spaceHome+' secret')}
  await store.change(request('install',plan('1')))
  for (const method of ['stage','deactivate','activate']) {
    control[method]=p=>{if(p.version!=='1'||method==='deactivate') fail()}
    await assert.rejects(store.change(request('update',plan('2'))),e=>!e.message.includes('secret')&&!e.message.includes(f.mainHome))
    delete control[method]
    assert.equal(active(),'1'); assert.equal(store.get(kind,name).plan.version,'1')
    assert.equal(fs.readdirSync(f.versions).length,1)
  }
  assert.equal(log.at(-1),'activate 1 undo');assert.ok(!log.includes('deactivate 2 undo'))
  const c = new AbortController()
  control.activate=p=>{if(p.version==='2')c.abort()}
  await assert.rejects(store.change(request('update',plan('2')),{signal:c.signal}),/cancelled/)
  assert.deepEqual(log.slice(-2),['deactivate 2 undo','activate 1 undo']); assert.equal(active(),'1')
  const b = fixture(t); fs.writeFileSync(b.live,'manual')
  await assert.rejects(b.store.change(request('install',plan('1'))))
  assert.deepEqual(b.log,['stage 1','activate 1']);assert.equal(b.active(),'manual')
})

test('commit rename failure restores old registration and leaves original version operable',async t=>{
  const f = fixture(t), {store,active} = f
  await store.change(request('install',plan('1')))
  const rename = fs.renameSync
  let failed = false
  try {
    fs.renameSync=(a,b)=>{
      if (!failed && b === f.file && active()==='2') {failed=true;throw Error('simulated disk error')}
      return rename(a,b)
    }
    await assert.rejects(store.change(request('update',plan('2'))))
  } finally {fs.renameSync=rename}
  assert.ok(failed);assert.equal(active(),'1');assert.deepEqual(store.get(kind,name),{plan:plan('1'),enabled:true})
  assert.equal((await store.change(request('remove'))).items.length,0)
})

test('persistent commit failure still compensates and stale journal does not undo an already restored registration',async t=>{
  const f=fixture(t);await f.store.change(request('install',plan('1')))
  const rename = fs.renameSync
  let broken=false
  try {
    fs.renameSync=(a,b)=>{
      if (b === f.file && (broken || f.active()==='2')) {broken=true;throw Error('out of space')}
      return rename(a,b)
    }
    await assert.rejects(f.store.change(request('update',plan('2'))),/Interrupted/)
  } finally {fs.renameSync=rename}
  assert.ok(broken);assert.equal(f.active(),'1');assert.equal((await f.store.list(kind))[0].state,'error')
  f.log.length=0
  await assert.rejects(f.open().change(request('enable')),/Previous state restored/)
  assert.deepEqual(f.log,[]);assert.equal(f.active(),'1');assert.equal(fs.readdirSync(f.versions).length,1)
})

test('failed compensation keeps journal and both versions until an explicit successful retry',async t=>{
  const f=fixture(t);await f.store.change(request('install',plan('1')))
  f.control.activate=()=>{throw Error('cannot load')}
  await assert.rejects(f.store.change(request('update',plan('2'))),/Interrupted/)
  assert.equal(f.active(),null);assert.equal(fs.readdirSync(f.versions).length,2)
  assert.equal((await f.open().list(kind))[0].state,'error')
  delete f.control.activate
  await assert.rejects(f.open().change(request('disable')),/Previous state restored/)
  assert.equal(f.active(),'1');assert.equal(fs.readdirSync(f.versions).length,1)
})

test('tree integrity rejects edits, additional files, symlinks, hard links, replaced version and root',async t=>{
  const a = fixture(t), b = fixture(t,'two',a.mainHome), {store,dirs} = a
  await store.change(request('install',plan('1')));await store.change(request('update',plan('2')))
  const first = path.join(dirs['1'],'asset'), second = path.join(dirs['2'],'asset')
  const before = digestVersion(dirs['1'])
  fs.writeFileSync(first,'x');assert.notEqual(digestVersion(dirs['1']),before)
  await assert.rejects(store.change(request('rollback')),/changed/);assert.equal(a.active(),'2')
  fs.writeFileSync(first,'1');fs.mkdirSync(path.join(dirs['1'],'empty'))
  await assert.rejects(store.change(request('remove')),/changed/);assert.ok(fs.existsSync(first))
  fs.rmdirSync(path.join(dirs['1'],'empty'))
  const outside = path.join(b.spaceHome,'saved');fs.writeFileSync(outside,'2')
  fs.unlinkSync(second);fs.linkSync(outside,second)
  assert.equal((await store.list(kind))[0].state,'error');await assert.rejects(store.change(request('remove')))
  fs.unlinkSync(second);fs.writeFileSync(second,'2')
  const junction = path.join(dirs['2'],'external')
  fs.symlinkSync(b.spaceHome,junction,'junction');await assert.rejects(store.change(request('disable')))
  assert.equal(fs.readFileSync(outside,'utf8'),'2');fs.unlinkSync(junction)
  fs.renameSync(dirs['2'],dirs['2']+'.bak');fs.mkdirSync(dirs['2']);fs.writeFileSync(second,'2')
  await assert.rejects(store.change(request('remove')));assert.equal(a.active(),'2')
  fs.symlinkSync(a.root,b.root,'junction');assert.throws(()=>b.store.names(kind));await assert.rejects(b.store.change(request('install',plan('3'))))
  assert.equal(fs.readFileSync(outside,'utf8'),'2')
})

test('staging rejects embedded junctions without deleting their targets',async t=>{
  const a = fixture(t), b = fixture(t,'two',a.mainHome)
  fs.writeFileSync(b.live,'manual')
  a.control.stage=(_,d)=>fs.symlinkSync(b.spaceHome,path.join(d,'link'),'junction')
  await assert.rejects(a.store.change(request('install',plan('1'))),/changed/)
  assert.equal(b.active(),'manual');assert.deepEqual(fs.readdirSync(a.versions),[])
})

// Stop a separate Node process after its hook has changed the external
// registration, before it can commit or run a finally block. No fixture edits
// to the registry, lock, checksums or pid are required to emulate a crash.
function crash(f,phase,action) {
  const script = `
    import fs from 'node:fs'; import {createOnlineStore} from ${JSON.stringify(new URL('../lib/online-store.js',import.meta.url).href)};
    const policy = ${JSON.stringify(f.policy)}; policy.getSpaceRecord=()=>({id:policy.spaceId});
    const live = ${JSON.stringify(f.live)};
    await createOnlineStore({policy},{
      async stage(p,d){fs.writeFileSync(d+'/asset',p.version)},
      async deactivate(){fs.unlinkSync(live); if (${JSON.stringify(phase)}==='detach')process.exit(85)},
      async activate(p){fs.writeFileSync(live,p.version); process.exit(85)}
    }).change(${JSON.stringify(request(action,plan('2')))});
  `
  const result = spawnSync(process.execPath,['--input-type=module','-e',script],{stdio:'inherit',timeout:15000})
  assert.ifError(result.error);assert.equal(result.status,85)
}
test('process death during first install: read-only error row, remove explicitly recovers',async t=>{
  const f = fixture(t);crash(f,'attach','install')
  const store = f.open()
  assert.deepEqual(store.names(kind),[name]);assert.equal(store.get(kind,name).enabled,false)
  assert.equal((await store.list(kind))[0].state,'error');assert.deepEqual(f.log,[]);assert.equal(f.active(),'2')
  await assert.rejects(store.change(request('install',plan('3',{name:'unrelated'}))),/Interrupted/)
  assert.deepEqual(f.log,[]);assert.equal(f.active(),'2')
  const result = await store.change(request('remove',undefined,{expectedPlan:plan('2')}))
  assert.deepEqual(result.items,[]); assert.equal(f.active(),null);assert.deepEqual(fs.readdirSync(f.versions),[])
})
test('process death on each side of the switch: old version recovered only on same-asset retry',async t=>{
  for (const phase of ['detach','attach']) {
    const f=fixture(t);await f.store.change(request('install',plan('1')));crash(f,phase,'update')
    const store=f.open();assert.equal((await store.list(kind))[0].state,'error')
    assert.equal(f.active(),phase==='detach'?null:'2')
    await assert.rejects(store.change(request('update',plan('2'))),/Previous state restored/)
    assert.equal(f.active(),'1');assert.equal((await store.list(kind))[0].state,'loaded')
    assert.equal(fs.readdirSync(f.versions).length,1)
    await store.change(request('update',plan('2')));assert.equal(f.active(),'2')
  }
})
