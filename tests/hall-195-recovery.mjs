import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promptRecovery } from '../lib/prompt-recovery.js'
import {installFixture} from './companion-fixture.mjs'

const old = 'dsh-prompt-palette', hub = 'dsh-session-hub'
const prompt = '  synthetic-recovery-195\r\n  第二行  '
const time = '2026-01-02T03:04:05.000Z'
const sample = { version:1, nextId:22, items:[
  { n:9, text:prompt, createdAt:time, updatedAt:time },
  { n:2, text:prompt, createdAt:time, updatedAt:time },
] }
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive:true })
  fs.writeFileSync(file,typeof value === 'string' ? value : JSON.stringify(value))
}
const load = file => JSON.parse(fs.readFileSync(file,'utf8'))
function fixture(t) {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'w195-'))
  t.after(() => fs.rmSync(mainHome, { recursive:true, force:true }))
  const space = { id:'civ-vi', isolationMode:'normal', sharedPluginData:[old], plugins:[] }
  const home = path.join(mainHome,'workspaces',space.id), profile = path.join(home,'profiles','web')
  const data = path.join(home,'plugin-data'), root = path.join(data,hub), link = path.join(data,old)
  const src = path.join(mainHome,'plugin-data',old,'prompts.json')
  const dst = path.join(root,'prompts','prompts.json'), done = path.join(root,'.inherit-v1','prompts.prompts.json.done')
  const audit = path.join(mainHome,'plugin-data','dsh-isolated-workspaces','prompt-recovery',space.id)
  const mirror = path.join(home,'workspace.json'), pkg = path.join(profile,'package.json'), patch = path.join(profile,'cordis.patch.yml')
  write(mirror,space)
  installFixture(home,'hub')
  write(pkg,{ dsh:{ profile:{ bundles:[hub] } }, dependencies:{ [hub]:'2.3.0', [old]:'1.0.0' } })
  write(src,sample)
  fs.mkdirSync(root,{ recursive:true }) // initialization belongs to the provider
  fs.symlinkSync(path.dirname(src),link,'junction')
  function call(action = 'preview',fingerprint) {
    const response = promptRecovery({ mainHome,space,action,fingerprint })
    assert.doesNotMatch(JSON.stringify(response), /synthetic-recovery-195|w195-|prompts\.json|invalid-private/)
    assert.match(response.reason,/^[a-z_]+$/)
    return response
  }
  return { mainHome,space,home,data,root,link,src,dst,done,audit,mirror,pkg,patch,call }
}

test('preview has no writes; confirmation publishes only the old prompts, never the linked directory', t => {
  const f = fixture(t)
  write(path.join(path.dirname(f.src),'history.json'),'invalid-private')
  const preview = f.call()
  assert.equal(preview.status,'available')
  assert.equal(preview.count,2)
  assert.match(preview.fingerprint,/^[a-f0-9]{64}$/)
  assert.deepEqual(f.call(),preview)
  assert.equal(f.call('apply').ok,false)
  assert.equal(f.call('apply','0'.repeat(64)).ok,false)
  assert.equal(f.call('unknown',preview.fingerprint).ok,false)
  assert.deepEqual(fs.readdirSync(f.root),[])
  assert.equal(fs.existsSync(f.audit),false)
  const applied = f.call('apply',preview.fingerprint)
  assert.equal(applied.status,'applied')
  assert.equal(applied.canUndo,true)
  assert.notEqual(applied.fingerprint,preview.fingerprint)
  assert.deepEqual(load(f.dst),sample)
  assert.deepEqual(fs.readFileSync(f.dst),fs.readFileSync(f.src))
  assert.equal(fs.statSync(f.dst).nlink,1)
  assert.equal(fs.lstatSync(f.link).isSymbolicLink(),true)
  assert.deepEqual(fs.readdirSync(path.dirname(f.dst)),['prompts.json'])
  assert.equal(fs.existsSync(f.done),false)
  assert.equal(f.call('apply',preview.fingerprint).ok,false)
  assert.equal(f.call('rollback',preview.fingerprint).ok,false)
  write(f.src,'invalid-private') // undo is independent of later changes to the source
  assert.equal(f.call().fingerprint,applied.fingerprint)
  assert.equal(f.call('rollback',applied.fingerprint).status,'restored')
  assert.equal(fs.existsSync(f.dst),false)
  assert.equal(fs.readFileSync(f.src,'utf8'),'invalid-private')
  assert.equal(f.call('rollback',applied.fingerprint).ok,false)
  const audit = fs.readdirSync(f.audit).sort().map(k => load(path.join(f.audit,k)))
  assert.deepEqual(audit.map(r => [r.phase,r.before]),[['prepare','absent'],['rollback','owned']])
  assert.equal(audit[1].previous,audit[0].checksum)
  assert.doesNotMatch(JSON.stringify(audit), /synthetic-recovery-195|w195-|prompts\.json|invalid-private/)
})

for (const restarted of [false,true]) test(`one-shot bootstrap, rollback and explicit redo; hub restarted=${restarted}`, t => {
  const f = fixture(t)
  const initial = f.call(), applied = f.call('bootstrap')
  assert.equal(applied.status,'applied')
  if (restarted) write(f.done,'')
  assert.equal(f.call('bootstrap').status,'existing')
  assert.equal(f.call().canUndo,true)
  const rollback = f.call('rollback',applied.fingerprint)
  assert.equal(rollback.status,'restored')
  assert.equal(rollback.reason,restarted ? 'restored_done_kept' : 'restored')
  assert.equal(fs.existsSync(f.done),restarted)
  assert.equal(fs.existsSync(f.dst),false)
  assert.equal(f.call('bootstrap').status,'existing')
  assert.equal(f.call('apply',initial.fingerprint).ok,false)
  const next = f.call()
  assert.equal(next.reason,'manual_only')
  assert.equal(f.call('apply',next.fingerprint).status,'applied')
  assert.equal(f.call('rollback',applied.fingerprint).ok,false)
  assert.deepEqual(load(f.dst),sample)
  fs.unlinkSync(f.dst)
  assert.equal(f.call('bootstrap').status,'existing')
  assert.equal(fs.existsSync(f.dst),false)
})

test('an unrelated hub receipt, local store, or user edit never becomes ours', t => {
  const f = fixture(t), fp = f.call().fingerprint
  write(f.done,'')
  assert.equal(f.call().reason,'hub_receipt')
  assert.equal(f.call('apply',fp).ok,false)
  assert.equal(f.call('bootstrap').status,'existing')
  fs.unlinkSync(f.done)
  write(f.dst,'invalid-private')
  assert.equal(f.call().canUndo,false)
  assert.equal(f.call('bootstrap').status,'existing')
  assert.equal(fs.readFileSync(f.dst,'utf8'),'invalid-private')
  fs.unlinkSync(f.dst)
  const applied = f.call('bootstrap')
  assert.equal(applied.status,'applied')
  fs.renameSync(f.dst,f.dst+'.previous')
  fs.copyFileSync(f.dst+'.previous',f.dst)
  assert.equal(f.call('rollback',applied.fingerprint).ok,false,'even an identical replacement belongs to its new owner')
  write(f.dst,'local user edit')
  assert.equal(f.call().canUndo,false)
  assert.equal(f.call('rollback',applied.fingerprint).ok,false)
  assert.equal(fs.readFileSync(f.dst,'utf8'),'local user edit')
})

test('authorization and effective profile are checked before opening the palette', t => {
  const f = fixture(t), fp = f.call().fingerprint
  const opened = [], open = fs.openSync
  t.mock.method(fs,'openSync',function (file,...args) { opened.push(file); return open(file,...args) })
  const reject = () => {
    opened.length = 0
    assert.equal(f.call().status,'unavailable')
    assert.equal(f.call('apply',fp).ok,false)
    assert.equal(f.call('bootstrap').status,'unavailable')
    assert.equal(opened.some(p => String(p).endsWith('prompts.json')),false)
    assert.equal(fs.existsSync(f.dst),false)
    assert.equal(fs.existsSync(f.audit),false)
  }
  for (const change of [{ isolationMode:'isolated' },{ archived:true },{ sharedPluginData:[] },{instancePolicy:{features:{hub:'off'}}}]) {
    write(f.mirror,{ ...f.space,...change }); reject()
  }
  write(f.mirror,f.space)
  for (const id of ['main','../bad','bad/target']) {
    assert.equal(promptRecovery({ mainHome:f.mainHome,space:{ ...f.space,id },action:'bootstrap' }).status,'unavailable')
  }
  f.space.sharedPluginData = []; reject(); f.space.sharedPluginData = [old]
  const pkg = load(f.pkg)
  for (const bundles of [[old,hub],[old],[]]) { write(f.pkg,{ dsh:{ profile:{ bundles } } }); reject() }
  write(f.pkg,{ ...pkg,dshPrivatePlugins:{ [old]:{} } }); reject()
  write(f.pkg,pkg)
  for (const patch of [`- id: ${hub}\n  disabled: true`, `- id: ${hub}\n  config: { dataDir: elsewhere }`,
    `- insert:\n    - name: ${old}`, '- id: dsh-isolated-workspaces\n  config: { safeMode: true }', 'broken: [']) {
    write(f.patch,patch); reject()
  }
  write(f.patch,`- id: ${hub}\n  config: { enabled: true }`)
  write(path.join(f.root,'config.json'),{ schemaVersion:1, features:{ prompts:false } }); reject()
  write(path.join(f.root,'config.json'),{ schemaVersion:1, features:{ prompts:true } })
  assert.equal(f.call().status,'available')
  assert.equal(f.call('apply',fp).ok,false,'profile changed after preview')
})

test('Civ VI: both share boxes checked, but only the legacy palette is a junction', t => {
  const f = fixture(t)
  f.space.sharedPluginData = [old,hub]
  write(f.mirror,f.space)
  fs.rmdirSync(f.root)
  assert.equal(f.call('bootstrap').reason,'hub_inactive')
  assert.equal(fs.existsSync(f.root),false)
  const remoteHub = path.join(f.mainHome,'plugin-data',hub)
  fs.mkdirSync(remoteHub)
  fs.symlinkSync(remoteHub,f.root,'junction')
  assert.equal(f.call('bootstrap').status,'unavailable')
  assert.deepEqual(fs.readdirSync(remoteHub),[])
  fs.unlinkSync(f.root)
  fs.mkdirSync(f.root)
  assert.equal(f.call().status,'available')
  assert.equal(f.call('bootstrap').status,'applied')
  assert.deepEqual(load(f.dst),sample)
  assert.deepEqual(fs.readdirSync(remoteHub),[])
})

test('no traversal of private, misdirected, indirect or hard-linked legacy sources', t => {
  const f = fixture(t)
  const reject = () => {
    assert.equal(f.call('bootstrap').status,'unavailable')
    assert.equal(fs.existsSync(f.dst),false)
  }
  fs.unlinkSync(f.link)
  write(path.join(f.link,'prompts.json'),sample); reject()
  const other = path.join(f.mainHome,'elsewhere')
  fs.renameSync(f.link,other)
  fs.symlinkSync(other,f.link,'junction'); reject()
  fs.unlinkSync(f.link)
  fs.symlinkSync(path.dirname(f.src),f.link,'junction')
  fs.linkSync(f.src,path.join(other,'hard.json')); reject()
  fs.unlinkSync(path.join(other,'hard.json'))
  fs.renameSync(path.dirname(f.src),other+'-saved')
  fs.symlinkSync(other,path.dirname(f.src),'junction'); reject()
})

for (const which of ['root','prompts','marks','audit','profile','home']) test(`reject redirected ${which} directory`, t => {
  const f = fixture(t), fp = f.call().fingerprint
  const dir = { root:f.root, prompts:path.dirname(f.dst), marks:path.dirname(f.done), audit:f.audit,
    profile:path.dirname(f.pkg), home:f.home }[which]
  const other = path.join(f.mainHome,'elsewhere')
  fs.mkdirSync(dir,{ recursive:true })
  fs.renameSync(dir,other)
  fs.symlinkSync(other,dir,'junction')
  const before = fs.readdirSync(other)
  assert.equal(f.call('apply',fp).ok,false)
  assert.equal(f.call('bootstrap').status,'unavailable')
  assert.deepEqual(fs.readdirSync(other),before)
})

test('validate the entire document; no partial imports or unsafe sidecars', t => {
  const f = fixture(t), initial = f.call()
  for (const bad of [ 'invalid-private', { items:[] }, { ...sample,sessions:[] }, { ...sample,nextId:2 },
    { items:[{ n:1,text:'ok' },{ n:1,text:'duplicate' }] }, { items:[{ n:1,text:'token=invalid-private' }] },
    { items:[{ n:0,text:'bad id' }] }, { items:[{ n:1,text:'x'.repeat(20001) }] },
    { items:Array.from({ length:501 }, (_,n) => ({ n:n+1,text:'ok' })) } ]) {
    write(f.src,bad)
    assert.equal(f.call('bootstrap').status,'unavailable')
    assert.equal(fs.existsSync(f.dst),false)
  }
  write(f.src,{ items:[{n:3,text:'changed'}] })
  assert.equal(f.call('apply',initial.fingerprint).ok,false)
  write(f.done,'not empty')
  assert.equal(f.call().status,'unavailable')
  fs.unlinkSync(f.done)
  write(f.dst+'.tmp','save in progress')
  assert.equal(f.call('bootstrap').status,'unavailable')
  assert.equal(fs.existsSync(f.dst),false)
})

test('concurrent publish never clobbers a new local store; the before-image is already durable', t => {
  const f = fixture(t), fp = f.call().fingerprint, link = fs.linkSync
  let observed = false
  t.mock.method(fs,'linkSync',function (src,dst) {
    if (dst === f.dst) {
      observed = load(path.join(f.audit,'000001.json')).before === 'absent'
      write(dst,'concurrent save')
    }
    return link(src,dst)
  })
  assert.equal(f.call('apply',fp).ok,false)
  assert.equal(observed,true)
  assert.equal(fs.readFileSync(f.dst,'utf8'),'concurrent save')
  assert.equal(f.call().canUndo,false)
})

test('a save racing withdrawal is put back, not deleted', t => {
  const f = fixture(t), applied = f.call('bootstrap'), rename = fs.renameSync
  assert.equal(applied.status,'applied')
  t.mock.method(fs,'renameSync',function (src,dst) {
    if (src === f.dst) write(src,'racing edit')
    return rename(src,dst)
  })
  assert.equal(f.call('rollback',applied.fingerprint).ok,false)
  assert.equal(fs.readFileSync(f.dst,'utf8'),'racing edit')
  assert.equal(f.call().canUndo,false)
})

test('a damaged journal, replaced done file or linked destination disallows withdrawal/replay', t => {
  const f = fixture(t), applied = f.call('bootstrap')
  assert.equal(applied.status,'applied')
  const record = path.join(f.audit,'000001.json'), saved = load(record)
  write(record,{ ...saved,count:99 })
  assert.equal(f.call('rollback',applied.fingerprint).ok,false)
  assert.deepEqual(load(f.dst),sample)
  write(record,saved)
  fs.linkSync(f.dst,f.dst+'.hard')
  assert.equal(f.call('rollback',applied.fingerprint).ok,false)
  fs.unlinkSync(f.dst+'.hard')
  write(f.done,'')
  assert.equal(f.call('rollback',applied.fingerprint).status,'restored')
  const redo = f.call()
  assert.equal(redo.status,'available')
  fs.renameSync(f.done,f.done+'.previous')
  write(f.done,'')
  assert.equal(f.call().status,'existing')
  assert.equal(f.call('apply',redo.fingerprint).ok,false)
  assert.equal(fs.existsSync(f.dst),false)
})
