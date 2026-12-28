import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { parse, parseDocument, stringify } from 'yaml'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createResourceFollow } from '../lib/resource-follow.js'
import { createResourceCenter, resourceCenterStateFile } from '../lib/resource-center.js'
import { poolPluginSpec } from '../lib/pool-plugin.js'
import { writePoolPackages } from '../lib/pool-store.js'

const name = 'dsh-demo-colors', setting = 'dsh-color-options'
const mainId = `main:plugin:${name}`, poolId = `pool:plugin:${name}`
const hall = {id:'main',human:true,hall:true}
const view = {id:'space-a',human:true,hall:false}
const json = (file, v) => fs.writeFileSync(file,JSON.stringify(v))
function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'follow-')))
  t.after(() => safeRemoveDir(root))
  const mainHome = path.join(root,'home')
  const dir = id => id === 'main' ? path.join(mainHome,'profiles','desktop') : path.join(mainHome,'workspaces',id,'profiles','web')
  const file = id => path.join(dir(id),'cordis.patch.yml')
  const read = id => fs.readFileSync(file(id),'utf8')
  const config = id => Object.assign({}, ...parse(read(id)).filter(r => r.id === setting).map(r => r.config))
  const edit = (id, values) => {
    const doc = parseDocument(read(id))
    const row = doc.contents.items.filter(r => r.get('id') === setting).at(-1)
    for (const [k,v] of Object.entries(values)) {
      if (v === undefined) row.deleteIn(['config',k])
      else row.setIn(['config',k],doc.createNode(v))
    }
    fs.writeFileSync(file(id),doc.toString())
  }
  const spaces = [], registry = {list:() => spaces.filter(s => !s.archived)}
  const main = path.join(dir('main'),'node_modules',name), pool = path.join(root,'pool-dev')
  function bundle(real) {
    fs.mkdirSync(real,{recursive:true})
    json(path.join(real,'package.json'),{name,version:'1.0.0',dsh:{bundle:{patch:'./cordis.patch.yml'}}})
    fs.writeFileSync(path.join(real,'cordis.patch.yml'),stringify([{insert:[{name,id:setting}]}]))
  }
  bundle(main);bundle(pool)
  const add = (id, color, source = 'main', options = {}) => {
    const mod = path.join(dir(id),'node_modules',name)
    const pkg = {dependencies:{[name]:'1.0.0'},dsh:{profile:{bundles:[name]}}}
    fs.mkdirSync(path.dirname(mod),{recursive:true})
    if (id !== 'main') {
      spaces.push({id,plugins:source === 'pool' ? [] : [name],isolationMode:'normal',...options})
      if (source === 'copy') bundle(mod)
      else fs.symlinkSync(source === 'pool' ? pool : main, mod,process.platform === 'win32' ? 'junction' : 'dir')
      if (source === 'pool') {
        pkg.dependencies[name] = poolPluginSpec(pool)
        pkg.dshPoolPlugins = {[name]:{poolId,devLink:true,targetPath:pool,version:'1.0.0'}}
      }
    }
    json(path.join(dir(id),'package.json'),pkg)
    const managed = id === 'main' ? '' : '# <<< dsh-workspaces:managed:start >>>\n- id: dsh-isolated-workspaces\n  config: { mode: space }\n# <<< dsh-workspaces:managed:end >>>\n'
    const extra = '- id: dsh-unrelated\n  config: { label: keep } # untouched\n'
    const config = { ...(color ? {color} : {}), apiKey:`local-${id}`, rules:{permission:id}, port:10000 + spaces.length, enabled:true }
    fs.writeFileSync(file(id),managed + extra + stringify([{id:setting,config}]))
  }
  add('main','red'); add('space-a'); add('space-b')
  const center = createResourceCenter({mainHome,registry})
  const centerFile = resourceCenterStateFile(mainHome)
  fs.mkdirSync(path.dirname(centerFile),{recursive:true})
  const stateFile = path.join(path.dirname(centerFile),'resource-follow.json')
  const create = () => createResourceFollow({mainHome,registry,center})
  const mountPool = () => {
    add('pool-a','blue','pool');add('pool-b',null,'pool')
    const vid = randomUUID()
    writePoolPackages(mainHome,{versions:{[vid]:{versionId:vid,entryId:poolId,name,kind:'plugin',packageName:name,version:'1.0.0',devLink:true,targetPath:pool}}})
    const entry = {id:poolId,name,kind:'plugin',version:'1.0.0',visibility:'public',managedBy:'pool-install',payload:{devLink:true,devLinkId:vid}}
    json(centerFile,{version:1,revision:1,entries:{[poolId]:entry},bindings:{[poolId]:{'pool-a':{mode:'shared',enabled:true},'pool-b':{mode:'shared',enabled:true}}}})
  }
  return {create,add,read,file,edit,config,spaces,mountPool,stateFile,centerFile}
}

test('pnpm 只读包文件可为硬链接，配置文件仍禁止多链接写入', t=>{
  const f=fixture(t),dir=path.dirname(f.file('main'))
  for(const rel of ['package.json','cordis.patch.yml']) {
    fs.linkSync(path.join(dir,'node_modules',name,rel),path.join(dir,'copy-'+rel))
  }
  const service=f.create()
  assert.equal(service.scan().rows.find(v=>v.targetId==='space-a').mode,'main')
  f.edit('space-a',{size:11})
  assert.equal(service.scan().changed,2)
  assert.equal(f.config('main').size,11)
  fs.linkSync(f.file('space-b'),path.join(dir,'untrusted-copy'))
  const original=f.read('space-b')
  f.edit('space-a',{size:12})
  assert.equal(service.scan().rows.find(v=>v.targetId==='space-b').status,'blocked')
  assert.equal(f.read('space-b')===original,true)
  assert.equal(f.config('main').size,12)
})

test('官方配置双向变更 / real profile edits, independent fields, no echo and no credentials', t => {
  const f = fixture(t), service = f.create()
  assert.equal(service.run({action:'list'},view).rows.length,1)
  assert.equal(fs.existsSync(f.stateFile),false)
  const initial = ['main','space-a','space-b'].map(f.read)
  const enrolled = service.scan()
  assert.equal(enrolled.changed,0)
  assert.equal(enrolled.rows[0].status,'conflict')
  assert.equal(f.create().scan().changed,0)
  for (const [i,id] of ['main','space-a','space-b'].entries()) assert.ok(f.read(id) === initial[i])
  f.edit('main',{color:'violet'})
  assert.equal(service.scan().changed,2)
  assert.equal(f.config('space-a').color,'violet')
  assert.equal(f.config('space-b').port,10002)
  assert.ok(f.read('space-b').includes('config: { label: keep } # untouched'))
  f.edit('space-a',{color:'green',size:2,apiKey:'private-marker',rules:{permission:'private-marker'},port:4321})
  f.edit('space-b',{theme:{hue:14}})
  const result = service.scan()
  assert.equal(result.ok,true)
  for (const id of ['main','space-a','space-b']) {
    const c = f.config(id)
    assert.equal(c.color,'green');assert.equal(c.size,2);assert.equal(c.theme.hue,14)
    if (id !== 'space-a') assert.equal(f.read(id).includes('private-marker'),false)
  }
  assert.equal(f.config('main').port,10000)
  const meta = fs.readFileSync(f.stateFile,'utf8')
  assert.equal(/private-marker|green|local-main/.test(meta+JSON.stringify(result)),false)
  const before = fs.statSync(f.file('main')).ino
  assert.equal(f.create().scan().changed,0)
  assert.equal(fs.statSync(f.file('main')).ino,before)
  f.edit('main',{size:undefined})
  const restarted = f.create()
  try { assert.equal(restarted.start().ok,true) } finally { restarted.dispose() }
  assert.equal(Object.hasOwn(f.config('space-b'),'size'),false)
})

test('分歧不覆盖 / conflict resolution checks human authority, viewer scope and revision', t => {
  const f = fixture(t), svc = f.create()
  f.edit('space-a',{color:'different'})
  const first = svc.scan()
  assert.equal(first.rows[0].status,'conflict')
  assert.equal(first.changed,0)
  assert.equal(f.config('space-a').color,'different')
  const mine = svc.run({action:'list'},view)
  assert.equal(mine.rows[0].conflictIds.length,0)
  assert.equal(mine.revision,undefined)
  const resolve = {action:'resolve',id:mainId,targetId:'main',revision:first.revision,confirmed:true}
  assert.equal(svc.run(resolve,view).ok,false)
  assert.equal(svc.run(resolve,{...hall,delegated:true}).ok,false)
  assert.equal(svc.run({...resolve,confirmed:false},hall).ok,false)
  assert.equal(svc.run(resolve,hall).ok,true)
  assert.equal(f.config('space-a').color,'red')
  f.edit('space-a',{color:'purple'});f.edit('space-b',{color:'gold'})
  const conflict = f.create().scan()
  assert.equal(conflict.rows[0].status,'conflict')
  assert.equal(f.config('main').color,'red')
  f.edit('space-b',{color:'white'})
  assert.equal(svc.run({...resolve,revision:conflict.revision},hall).code,'conflict')
  const now = svc.run({action:'list'},hall)
  assert.equal(svc.run({...resolve,revision:now.revision,targetId:'space-b'},hall).ok,true)
  assert.equal(f.config('main').color,'white')
  assert.equal(f.config('space-a').color,'white')
})

test('本地选择持久 / same-name pool and main use different real mounts, local opt-out persists', t => {
  const f = fixture(t)
  f.mountPool()
  const svc = f.create()
  assert.equal(svc.scan().changed,0)
  assert.equal(f.config('pool-b').color,undefined)
  f.edit('pool-a',{color:'teal'});f.edit('main',{color:'pink'})
  const first = svc.scan()
  assert.equal(f.config('pool-b').color,'teal')
  assert.equal(f.config('space-a').color,'pink')
  const set = {action:'set',id:mainId,targetId:'space-a',confirmed:true,revision:first.revision,mode:'local'}
  assert.equal(svc.run({...set,mode:'pool'},hall).ok,false)
  assert.equal(svc.run(set,hall).ok,true)
  f.edit('space-a',{color:'own'});f.edit('pool-b',{color:'orange'});f.edit('main',{color:'black'})
  const result = f.create().scan()
  assert.equal(result.rows.find(v => v.targetId === 'space-a').mode,'local')
  assert.equal(f.config('space-a').color,'own')
  assert.equal(f.config('space-b').color,'black')
  assert.equal(f.config('pool-a').color,'orange')
  assert.equal(svc.run({...set,mode:'main',revision:result.revision},hall).ok,true)
  assert.equal(f.config('space-a').color,'black')
  assert.equal(f.config('pool-a').color,'orange')
})

test('隔离和损坏保护 / independent, protected, paused, linked config and corrupt state fail closed', t => {
  const f = fixture(t), svc = f.create()
  f.add('iso','iso','main',{isolationMode:'isolated'})
  f.add('copy','copy','copy')
  f.add('locked','locked','main',{instancePolicy:{inbound:'protected'}})
  f.add('paused','paused')
  json(f.centerFile,{version:1,bindings:{[mainId]:{paused:{enabled:false,mode:'shared'}}}})
  assert.equal(svc.scan().changed,0)
  f.edit('main',{color:'rose'})
  assert.equal(svc.scan().changed,2)
  for (const id of ['iso','copy','locked','paused']) assert.equal(f.config(id).color,id)
  fs.linkSync(f.file('space-a'),f.file('space-a')+'.linked')
  f.edit('main',{color:'blue'})
  assert.equal(svc.scan().changed,1)
  assert.equal(f.config('space-a').color,'rose')
  assert.equal(f.config('space-b').color,'blue')
  fs.writeFileSync(f.stateFile,'{')
  f.edit('main',{color:'purple'})
  assert.equal(svc.scan().ok,false)
  assert.equal(f.config('space-b').color,'blue')
})

test('自动监测 / timer propagates only a newly edited field, preserving historical differences', async t => {
  const f = fixture(t), service = f.create()
  f.edit('space-a',{color:'historical'})
  fs.writeFileSync(f.file('space-b'),'[]\n')
  try {
    assert.equal(service.start().changed,0)
    assert.equal(f.config('main').color,'red')
    f.edit('space-a',{size:17})
    await delay(2300) // No explicit scan or list between the edit and verification.
    assert.equal(f.config('main').size,17)
    assert.equal(f.config('space-b').size,17)
    assert.equal(f.config('main').color,'red')
    assert.equal(f.config('space-a').color,'historical')
    assert.equal(f.config('space-b').color,undefined)
  } finally { service.dispose() }
})
