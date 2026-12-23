import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import * as yaml from 'yaml'
import { prepareMainProfile } from '../lib/main-profile.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { collectMainConfiguredMcpServers } from '../lib/generator.js'

const read = file => fs.readFileSync(file, 'utf8')
const hidden = 'DO_NOT_ECHO_fixture'
const plugin = '@deepseek-ai/dsh-mcp-manager/server'
const python = { command: 'C:\\Local Tools\\python.exe', args: ['-I','-X','utf8','-m','civ_mcp','serve'] }
const row = name => ({ id:`mcp-server-${name}`,name:plugin,config:{serverName:name,command:'node',args:['server.mjs'],transport:'stdio'} })
const remote = { url:'http://127.0.0.1:8123/mcp' }
const unrelated = `# untouched\r\n- id: external\r\n  config: { apiKey: !!js "${hidden}" } # keep\r\n`
function fixture(t, raw = unrelated) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws-desktop-profile-'))
  t.after(() => safeRemoveDir(root))
  const mainHome = path.join(root,'home'), dir = path.join(mainHome,'profiles','desktop')
  fs.mkdirSync(dir,{recursive:true})
  const file = path.join(dir,'cordis.patch.yml'), extra = path.join(mainHome,'cordis.patch.yml')
  if (raw !== null) fs.writeFileSync(file,raw)
  const installAnchor = path.join(dir,'package.json')
  fs.writeFileSync(installAnchor,JSON.stringify({dsh:{profile:{bundles:[]}}}))
  const prepare = args => prepareMainProfile({ mainHome, installAnchor },args)
  const mcp = (action, name = 'civ_mcp',serverConfig) => prepare({kind:'mcp',action,name,serverConfig})
  const setting = (name, settingConfig) => prepare({kind:'setting',action:'update',name,settingConfig})
  const servers = () => collectMainConfiguredMcpServers(mainHome,installAnchor)
  return { root, mainHome, dir, file, extra, installAnchor, prepare, mcp, setting, servers }
}
const clean = value => assert.ok(!String(JSON.stringify(value)).includes(hidden))
async function denied(promise) {
  await assert.rejects(promise, e => { clean(e.message); return true })
}

test('read-only preview freezes exact stdio arguments; backup, generator round-trip and no space writes', async t => {
  const {root,mainHome,dir,file,mcp,servers} = fixture(t)
  const sentinel = path.join(mainHome,'spaces','ws-demo','profiles','web','cordis.patch.yml')
  fs.mkdirSync(path.dirname(sentinel),{recursive:true}); fs.writeFileSync(sentinel,'[]\n')
  const before = fs.readdirSync(dir), args = structuredClone(python)
  const preview = await mcp('install','civ_mcp',args)
  assert.equal(preview.write,true); assert.match(preview.summary,/Desktop only/)
  for (const part of ['python.exe',...args.args]) assert.ok(preview.summary.includes(part))
  clean(preview); args.args.push('changed-after-approval')
  assert.equal(read(file),unrelated); assert.deepEqual(fs.readdirSync(dir),before)
  const result = await preview.apply(); clean(result); assert.equal(result.needsReload,true)
  assert.equal(read(path.join(dir,result.backupId)),unrelated)
  assert.ok(read(file).startsWith(unrelated)); assert.equal(read(sentinel),'[]\n')
  assert.deepEqual(fs.readdirSync(root),['home'])
  assert.deepEqual(servers()[0].config,{serverName:'civ_mcp',transport:'stdio',...python})
  assert.equal(servers()[0].mainDisabled,false)
  await denied(preview.apply()); await denied(mcp('install','CIV_MCP',remote))
  const list = await mcp('list'); assert.equal(list.write,false)
  const saved = await list.apply(); clean(saved); assert.doesNotMatch(JSON.stringify(saved),/python\.exe/)
  assert.deepEqual(saved.items,[{name:'civ_mcp',transport:'stdio',disabled:false}])
  await (await mcp('disable')).apply(); assert.equal(servers()[0].mainDisabled,true)
  const update = await mcp('update','civ_mcp',remote); assert.ok(update.summary.includes(remote.url))
  await update.apply(); assert.equal(servers()[0].mainDisabled,true)
  assert.deepEqual(servers()[0].config,{serverName:'civ_mcp',transport:'streamable-http',...remote})
  await (await mcp('enable')).apply(); assert.equal(servers()[0].mainDisabled,false)
  await (await mcp('remove')).apply(); assert.deepEqual(servers(),[]); assert.equal(read(file),unrelated)
  await denied(mcp('update','civ_mcp',python))
})

test('desktop multi-insert, disabled overrides and guarded legacy collisions', async t => {
  const first = row('a'), second = row('b')
  const {file,mcp,servers,mainHome,installAnchor} = fixture(t,yaml.stringify([{insert:[first,second]},{id:first.id,disabled:true}]))
  assert.equal(servers()[0].mainDisabled,true)
  await (await mcp('enable','a')).apply(); assert.equal(servers()[0].mainDisabled,false)
  await (await mcp('remove','a')).apply(); assert.deepEqual(yaml.parse(read(file)),[{insert:[second]}])
  for (const docs of [ [{insert:[first,first]}], [{id:'mcp-manager',config:{servers:{A:{command:'node'}}}}],
    [{insert:[{...first,id:'another-id'}]}], [{id:first.id,disabled:true}], [{insert:[first]},{id:first.id,config:{command:'other'}}] ]) {
    const raw = yaml.stringify(docs); fs.writeFileSync(file,raw)
    await denied(mcp('install','a',python)); await denied(mcp('update','a',python)); assert.equal(read(file),raw)
  }
  fs.writeFileSync(file,'[]\n'); fs.writeFileSync(installAnchor,JSON.stringify({dsh:{profile:{bundles:['dsh-mcp-connector']}}}))
  fs.mkdirSync(path.join(mainHome,'storages')); fs.writeFileSync(path.join(mainHome,'storages','mcp_connector.json'),JSON.stringify({tables:{connections:{'json-a':{}}}}))
  await denied(mcp('install','a',remote))
})

test('empty or missing patch and flow-style document remain readable on last removal', async t => {
  for (const source of [null, '', '[]\n', '[{id: locale, config: {preference: en}}]\n']) {
    const {file,dir,mcp,servers} = fixture(t,source)
    const preview = await mcp('install','test',remote)
    if (source === null) assert.equal(fs.existsSync(file),false)
    const {backupId} = await preview.apply()
    if (source !== null) assert.equal(read(path.join(dir,backupId)),source)
    else assert.equal(backupId,null)
    assert.equal(servers()[0].config.url,remote.url)
    await (await mcp('remove','test')).apply(); assert.deepEqual(yaml.parse(read(file)),yaml.parse(source || '[]'))
  }
})

test('official and existing plugin preferences merge without disclosing sibling settings', async t => {
  const raw = unrelated + '- id: ui-theme\r\n  config: {mode: light, other: 12}\r\n- id: demo-plug-x\r\n  config: {flag: false, display: {height: 42}, private: true}\r\n'
  const {file,prepare,setting} = fixture(t,raw)
  const list = await prepare({kind:'setting',action:'list'}); clean(await list.apply()); assert.equal(list.write,false)
  const patch = await setting('ui-theme',{mode:'dark',fontSize:16}); clean(patch); assert.match(patch.summary,/dark/)
  assert.equal(read(file),raw); await patch.apply()
  await (await setting('locale',{preference:'zh'})).apply()
  await (await setting('demo-plug-x',{flag:true,display:{width:28}})).apply()
  const rows = yaml.parse(read(file),{logLevel:'silent'})
  assert.deepEqual(rows[1].config,{mode:'dark',other:12,fontSize:16})
  assert.deepEqual(rows[2].config,{flag:true,display:{height:42,width:28},private:true})
  assert.deepEqual(rows[3],{id:'locale',config:{preference:'zh'}}); assert.ok(read(file).startsWith(unrelated))
})

test('reject secrets, malformed YAML, protected names, script interpolation and unsafe plugin fields', async t => {
  const raw = '- id: demo\n  config: {mode: small}\n- id: permission\n  config: {}\n'
  const {file,mcp,setting,prepare} = fixture(t,raw)
  for (const input of [ {command:'node',args:['--api-key',hidden]}, {command:'node',args:[`--password=${hidden}`]},
    {command:'node',args:['${process.env.X}']}, {command:'node',env:{KEY:hidden}}, {command:'node',args:[null]},
    {command:'node',url:remote.url}, {url:`http://user:${hidden}@localhost/mcp`}, {url:`https://x/?token=${hidden}`},
    {url:`https://x/#${hidden}`}, {url:'file:///etc/demo'}, {url:remote.url,headers:{Authorization:hidden}}, {...python,disabled:true} ]) await denied(mcp('install','civ',input))
  for (const id of ['constructor','__proto__','a_','../a','a\nb','abc__d','a'.repeat(33)]) await denied(mcp('install',id,remote))
  for (const id of ['permission','sandbox','approval','dsh-isolated-workspaces','credentials','mcp-manager','fake']) await denied(setting(id,{mode:'dark'}))
  for (const value of [{password:hidden},{display:{secret:hidden}},{enabled:true},{mode:'${x}'},{mode:`Bearer ${hidden}`},JSON.parse('{"__proto__":{"polluted":true}}')]) await denied(setting('demo',value))
  await denied(setting('ui-theme',{fontSize:-1})); await denied(setting('locale',{preference:'invalid'}))
  await denied(prepare({kind:'setting',action:'remove',name:'demo'})); assert.equal(read(file),raw)
  for (const bad of [`- id: [${hidden}\n`,'- id: demo\n  id: other\n', '- id: demo\n  config: &x {}\n- id: duplicate\n  config: *x\n',Buffer.from([0xff])]) {
    fs.writeFileSync(file,bad); await denied(mcp('install','civ',python)); assert.deepEqual(fs.readFileSync(file),Buffer.from(bad))
  }
})

test('reject concurrent edits and home overrides, including between backup and rename', async t => {
  const {file,extra,dir,setting,mcp} = fixture(t)
  const plan = await mcp('install','civ',remote), next = await setting('locale',{preference:'en'})
  await next.apply(); const current = read(file); await denied(plan.apply()); assert.equal(read(file),current)
  const later = await setting('locale',{preference:'zh'})
  fs.writeFileSync(extra,'- id: locale\n  config: {preference: fr}\n'); await denied(later.apply()); await denied(setting('locale',{preference:'zh'}))
  const raced = await mcp('install','civ',python), write = fs.writeFileSync
  const mock = t.mock.method(fs,'writeFileSync',function (...args) {
    write(...args)
    if (typeof args[1] === 'string' && args[1].includes('civ_mcp')) write(file,'[]\n')
  })
  try { await denied(raced.apply()) } finally { mock.mock.restore() }
  assert.equal(read(file),'[]\n'); assert.ok(!fs.readdirSync(dir).some(s => /\.tmp$|\.lock$/.test(s)))
})

test('links and hardlinks are blocked, including an ancestor replaced after preview', async t => {
  const {file,root,dir,mcp} = fixture(t)
  const outside = path.join(root,'other'); fs.mkdirSync(outside)
  const dest = path.join(outside,'cordis.patch.yml'); fs.writeFileSync(dest,unrelated)
  fs.unlinkSync(file); fs.linkSync(dest,file); await denied(mcp('install','civ',python)); fs.unlinkSync(file)
  fs.writeFileSync(file,unrelated); const plan = await mcp('install','civ',python)
  fs.renameSync(dir,dir+'.old'); fs.symlinkSync(outside,dir,process.platform === 'win32' ? 'junction' : 'dir')
  await denied(plan.apply()); await denied(mcp('list')); assert.equal(read(dest),unrelated)
  assert.deepEqual(fs.readdirSync(outside),['cordis.patch.yml'])
})

test('failed atomic rename leaves original and exact backup, with no diagnostic leak', async t => {
  const {dir,file,mcp} = fixture(t), plan = await mcp('install','civ',remote)
  const mock = t.mock.method(fs,'renameSync',() => {throw Error(hidden)})
  try { await denied(plan.apply()) } finally { mock.mock.restore() }
  const files = fs.readdirSync(dir)
  assert.equal(read(file),unrelated); assert.ok(!files.some(f => /\.tmp$|\.lock$/.test(f)))
  assert.equal(read(path.join(dir,files.find(f=>f.endsWith('.bak')))),unrelated)
})

test('post-rename verification failure recovers own replacement, not concurrent work', async t => {
  for (const competing of [false,true]) {
    const {file,mcp} = fixture(t)
    const plan = await mcp('install','civ',python)
    const readFile = fs.readFileSync, rename = fs.renameSync
    let inject = false, count = 0
    const renameMock = t.mock.method(fs,'renameSync',(from,to) => {
      rename(from,to)
      if (to === file && ++count === 1) inject = true
    })
    const readMock = t.mock.method(fs,'readFileSync',(target,...rest) => {
      if (inject && target === file) {
        inject = false
        if (competing) fs.writeFileSync(file,'[]\n')
        throw Error(hidden)
      }
      return readFile(target,...rest)
    })
    try { await denied(plan.apply()) } finally { readMock.mock.restore(); renameMock.mock.restore() }
    assert.equal(read(file),competing ? '[]\n' : unrelated)
    assert.equal(count,competing ? 1 : 2)
  }
})

test('partial backup failure never publishes, and lock, temporary and partial files are cleared', async t => {
  const {dir,file,mcp} = fixture(t), plan = await mcp('install','civ',remote)
  const write = fs.writeFileSync, initial = fs.readdirSync(dir)
  const mock = t.mock.method(fs,'writeFileSync',(fd,body) => {write(fd,body.slice(0,7)); throw Error(hidden)})
  try { await denied(plan.apply()) } finally { mock.mock.restore() }
  assert.equal(read(file),unrelated); assert.deepEqual(fs.readdirSync(dir),initial)
})

test('computed values and protected rows cannot be reinterpreted as literal config', async t => {
  const {file,setting,mcp,installAnchor} = fixture(t,'- id: ui-theme\n  config: { mode: !!js "light" }\n')
  await denied(setting('ui-theme',{mode:'dark'}))
  const original = row('a')
  fs.writeFileSync(file,yaml.stringify([{insert:[original]}]).replace('command: node','command: !!js "node"'))
  await denied(mcp('update','a',remote))
  const withSecret = row('b'); withSecret.config.env = { API_KEY:hidden }
  fs.writeFileSync(file,yaml.stringify([{insert:[withSecret]}])); await denied(mcp('enable','b')); clean(await (await mcp('list')).apply())
  const plan = await mcp('install','civ',python)
  fs.writeFileSync(installAnchor,'{}'); await denied(plan.apply())
})

test('existing lock prevents writes; repeated enable is a no-op with no backup', async t => {
  const {dir,file,mcp} = fixture(t,yaml.stringify([{insert:[row('civ')]}]))
  const before = read(file), initial = fs.readdirSync(dir)
  const plan = await mcp('disable','civ')
  const lock = path.join(dir,'.main-profile.lock'); fs.mkdirSync(lock)
  await denied(plan.apply()); assert.ok(fs.existsSync(lock)); fs.rmdirSync(lock)
  const result = await (await mcp('enable','civ')).apply()
  assert.equal(result.changed,false); assert.equal(result.backupId,null); assert.equal(result.needsReload,false)
  assert.equal(read(file),before); assert.deepEqual(fs.readdirSync(dir),initial)
})
