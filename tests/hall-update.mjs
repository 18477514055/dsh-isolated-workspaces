// Fully isolated profiles only. No real DSH, installer, credentials or registry.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { spawnSync } from 'node:child_process'
import React from 'react'
import Renderer from 'react-test-renderer'
import { NAME, digest, compare, version, unpack } from '../lib/hall/updates-package.js'
import Panel from '../lib/hall/updates.client.js'
import {safeRemoveDir} from '../lib/fs-utils.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const ui = { source: 'ui' }
const published = JSON.parse(fs.readFileSync(path.join(here, '../package.json')))
function bundle(v, options = {}) {
  const entries = {
    'package.json': JSON.stringify({ ...published, version: v, ...options }),
    'lib/fs-utils.js': fs.readFileSync(path.join(here,'../lib/fs-utils.js')),
    'lib/index.js': "import {createUpdates} from './hall/updates.js'; if (!createUpdates({mainHome:process.argv[2]}).ready()) process.exitCode=12",
    'lib/client.js': 'export default {}', 'lib/hall/standalone.js': 'export const startHall=()=>{}',
    'cordis.patch.yml': '- insert: []',
  }
  for (const name of ['updates-package.js', 'updates.js', 'updates.client.js']) {
    entries['lib/hall/' + name] = fs.readFileSync(path.join(here, '../lib/hall', name))
  }
  return entries
}
function tar(entries, type = '0') {
  const blocks = []
  for (const [name, content] of Object.entries(entries)) {
    const bytes = Buffer.from(content), header = Buffer.alloc(512)
    header.write('package/' + name); header.write(bytes.length.toString(8).padStart(11, '0'), 124)
    header.fill(32, 148, 156); header.write(type, 156); header.write('ustar', 257)
    const sum = header.reduce((n, b) => n + b, 0)
    header.write(sum.toString(8).padStart(6, '0'), 148)
    blocks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
function registry(v, data) {
  return { name: NAME, 'dist-tags': { latest: v }, versions: { [v]: { name: NAME, version: v,
    dist: { integrity: digest(data), tarball: 'https://invalid.example/ignored' } } } }
}

async function fixture(t, { mode = 'flat', restart, options = {}, sourceVersion = '2.0.0' } = {}) {
  const home = fs.mkdtempSync(path.join(here, '.hall-update-'))
  t.after(() => safeRemoveDir(home))
  const profile = path.join(home, 'profiles/desktop'), modules = path.join(profile, 'node_modules')
  const entry = path.join(modules, NAME), manifest = path.join(profile, 'package.json')
  const local = '1.6.0-rc.1'
  const old = mode === 'pnpm' ? path.join(modules, '.pnpm', `${NAME}@${local}_peer`, 'node_modules', NAME)
    : mode === 'flat' ? entry : path.join(home, 'dev')
  fs.mkdirSync(modules, { recursive: true })
  for (const [name, content] of Object.entries(bundle(local))) {
    const f = path.join(old, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content)
  }
  if (old !== entry) fs.symlinkSync(old, entry, 'junction')
  if (mode === 'pnpm') fs.writeFileSync(path.join(modules, '.modules.yaml'), 'layoutVersion: 5')
  const initial = JSON.stringify({ dsh: { profile: { bundles: [NAME] } }, dependencies: { [NAME]: mode === 'link' ? 'link:dev' : local, other: '1.0.0' } }, null, 2) + '\n'
  fs.writeFileSync(manifest, initial)
  const data = tar(bundle(sourceVersion, options))
  const f = { home, profile, entry, old, manifest, initial, modules, calls: [], restarts: [], data, doc: registry(sourceVersion, data) }
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    f.calls.push(url)
    assert.equal(req.redirect, 'error'); assert.equal(req.credentials, 'omit')
    assert.deepEqual(Object.keys(req.headers), ['accept'])
    if (f.respond) return f.respond(url)
    return new Response(url.endsWith('.tgz') ? f.data : JSON.stringify(f.doc))
  })
  const { createUpdates } = await import(pathToFileURL(path.join(entry, 'lib/hall/updates.js')))
  const restartMain = async () => {
    const v = JSON.parse(fs.readFileSync(path.join(entry, 'package.json'))).version
    f.restarts.push(v)
    if (restart) {
      const result = restart(v, f)
      if (result) return result
    }
    // A fresh process actually loads the plugin fixture and emits its ready() receipt.
    const result = spawnSync(process.execPath, ['lib/index.js', home], { cwd: entry, encoding: 'utf8', timeout: 8000,
      env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {} })
    f.stderr = result.stderr
    assert.equal(result.status, 0, result.stderr || String(result.error)); assert.equal(result.stderr, '')
    return { ok: true, state: 'running', pid: result.pid }
  }
  f.api = createUpdates({ isStandalone: true, mainHome: home, restartMain })
  f.main = createUpdates({ mainHome: home, restartMain })
  f.check = args => f.api.dispatch({ action: 'check', ...args }, ui)
  f.install = async (plan, args) => f.api.dispatch({ action: 'install', confirm: true, token: (plan || await f.check()).token, ...args }, ui)
  return f
}

test('strict SemVer, stable by default and no downgrade', async t => {
  assert.equal(version('1.0.0-01'), null); assert.equal(version('01.0.0'), null)
  assert.equal(compare('1.0.0-rc.10', '1.0.0-rc.2'), 1)
  assert.equal(compare('1.0.0-rc.10', '1.0.0'), -1)
  assert.equal(compare('1.0.0+abc', '1.0.0+def'), 0)
  const f = await fixture(t, { sourceVersion: '1.4.0' })
  Object.assign(f.doc.versions, registry('1.6.0-rc.10', f.data).versions)
  const check = await f.check()
  assert.equal(check.available, false); assert.equal(check.target, '1.4.0'); assert.equal(check.token, undefined)
  assert.equal((await f.check({ prerelease: true })).target, '1.6.0-rc.10')
})

test('pnpm marker with missing locks: refuse activation without changing any files', async t => {
  const f = await fixture(t,{mode:'pnpm'})
  assert.match((await f.api.dispatch({action:'status'},ui)).blocked,/pnpm/)
  const plan=await f.check()
  assert.equal(plan.token,undefined)
  assert.equal(fs.readFileSync(f.manifest,'utf8'),f.initial)
  assert.equal(fs.realpathSync(f.entry),fs.realpathSync(f.old))
  assert.deepEqual(f.restarts,[])
})

test('verified flat installation: fresh Node main receipt, old entry and other dependencies preserved', async t => {
  const f = await fixture(t)
  const status = await f.api.dispatch({ action: 'status' }, ui)
  assert.equal(status.local, '1.6.0-rc.1'); assert.equal(f.calls.length, 0); assert.equal(status.blocked, null)
  const plan = await f.check()
  const result = await f.install(plan, { registry: 'https://unsafe.example', target: '8.8.8', path: '..' })
  assert.equal(result.last.outcome, 'installed', JSON.stringify(result) + f.stderr)
  assert.equal(result.local, '2.0.0'); assert.deepEqual(f.restarts, ['2.0.0']); assert.equal(f.stderr, '')
  const backup = path.join(f.modules, '.hall-backup-' + result.last.backupId)
  assert.equal(JSON.parse(fs.readFileSync(path.join(backup, 'package.json'))).version, '1.6.0-rc.1')
  assert.equal(fs.readFileSync(f.manifest, 'utf8'), f.initial.replace('1.6.0-rc.1', '2.0.0'))
  assert.deepEqual(f.calls, [`https://registry.npmjs.org/${NAME}`, `https://registry.npmjs.org/${NAME}/-/${NAME}-2.0.0.tgz`])
  await assert.rejects(f.install(plan), /重新检查/)
})

test('failed flat main activation rolls back declaration and plugin, verifies old host', async t => {
  const f = await fixture(t, { restart: v => v === '2.0.0' ? { ok: false } : null })
  const result = await f.install()
  assert.equal(result.last.outcome, 'rolledBack', JSON.stringify(result) + f.stderr)
  assert.equal(result.last.restarted, true); assert.deepEqual(f.restarts, ['2.0.0', '1.6.0-rc.1'])
  assert.equal(fs.readFileSync(f.manifest, 'utf8'), f.initial)
  assert.equal(fs.realpathSync(f.entry), fs.realpathSync(f.old))
  assert.ok(!fs.readdirSync(f.modules).some(name => name.startsWith('.hall-')))
})

test('wrong PID and failed old-host restart do not report verified recovery', async t => {
  const f = await fixture(t, { restart: (v, f) => {
    if (v !== '2.0.0') throw new Error('secret-message')
    const lock = path.join(f.profile, '.hall-update.lock')
    const challenge = JSON.parse(fs.readFileSync(path.join(lock, 'challenge.json')))
    fs.writeFileSync(path.join(lock, challenge.id), JSON.stringify({ version: v, pid: 32 }))
    return { ok: true, state: 'running', pid: 31 }
  } })
  const result = await f.install()
  assert.equal(result.last.outcome, 'restartFailed'); assert.doesNotMatch(JSON.stringify(result), /secret-message/)
  assert.equal(fs.readFileSync(f.manifest, 'utf8'), f.initial)
})

test('a damaged replacement is quarantined, not silently accepted or deleted', async t => {
  const f = await fixture(t, { restart: (v, f) => {
    if (v === '2.0.0') fs.appendFileSync(path.join(f.entry, 'lib/client.js'), '// changed')
  } })
  const result = await f.install()
  assert.equal(result.last.outcome, 'rolledBack')
  assert.deepEqual(f.restarts, ['2.0.0', '1.6.0-rc.1'])
  const quarantine = path.join(f.modules, '.hall-stage-' + result.last.backupId)
  assert.match(fs.readFileSync(path.join(quarantine, 'lib/client.js'), 'utf8'), /changed/)
  assert.equal(fs.readFileSync(f.manifest, 'utf8'), f.initial)
})

test('busy staging directory: bounded retry, single restart, and rollback on sustained failure',async t=>{
  const f=await fixture(t)
  const rename=fs.renameSync
  let busy=0
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (path.basename(from).startsWith('.hall-stage-') && to===f.entry && ++busy<3) throw Object.assign(Error(),{code:'EPERM'})
    return rename(from,to)
  })
  assert.equal((await f.install()).last.outcome,'installed')
  assert.equal(busy,3);assert.deepEqual(f.restarts,['2.0.0'])
})

test('permanently busy stage restores original entry without starting the replacement',async t=>{
  const f=await fixture(t),rename=fs.renameSync
  t.mock.method(fs,'renameSync',(from,to)=>{
    if(path.basename(from).startsWith('.hall-stage-') && to===f.entry) throw Object.assign(Error(),{code:'EBUSY'})
    return rename(from,to)
  })
  assert.equal((await f.install()).last.outcome,'rolledBack')
  assert.equal(fs.readFileSync(f.manifest,'utf8'),f.initial);assert.deepEqual(f.restarts,[])
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.entry,'package.json'))).version,'1.6.0-rc.1')
})

test('the actual hall plugin entry reaches ready in an isolated fresh Node host', async t => {
  let stderr, result
  const f = await fixture(t, { restart: (v, f) => {
    if (v !== '2.0.0') return
    const program = [
      "import { apply } from './lib/index.js'",
      'const ctx = { get(k) { return this[k] }, provide(k,v) { this[k]=v },',
      '  profileContext: {home: process.env.DSH_HOME}, webServer:{register(){return ()=>{}}},',
      '  tools:{register(){return ()=>{}}}, systemPrompt:{section(){return ()=>{}}},',
      '  logger:{warn:console.warn,error:console.error}}',
      "const dispose = apply(ctx, {mode: 'main'})",
      'await new Promise(resolve => setImmediate(resolve))',
      'await dispose()',
    ].join('\n')
    result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { cwd: f.entry, encoding: 'utf8', timeout: 8000,
      env: { HOME: f.home, USERPROFILE: f.home, LOCALAPPDATA: f.home, DSH_HOME: f.home, TEMP: f.home, TMP: f.home,
        ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) } })
    stderr = result.stderr
    return { ok: result.status === 0, state: 'running', pid: result.pid }
  } })
  // Use trusted checked-in modules only; no scripts from the registry are executed here.
  const payload = bundle('2.0.0')
  for (const dir of ['lib', 'vendor', 'locale']) {
    const abs = path.join(here, '..', dir)
    for (const p of fs.readdirSync(abs, { recursive: true })) {
      const item = path.join(abs, p), stat = fs.lstatSync(item)
      assert.equal(stat.isSymbolicLink(), false)
      if (stat.isFile()) payload[dir + '/' + p.split(path.sep).join('/')] = fs.readFileSync(item)
    }
  }
  f.data = tar(payload); f.doc = registry('2.0.0', f.data)
  const outcome = await f.install()
  assert.equal(result?.status, 0, stderr || String(result?.error || JSON.stringify(outcome)))
  assert.equal(stderr, '')
  assert.equal(outcome.last.outcome, 'installed', JSON.stringify(outcome))
})

for (const mode of ['link', 'unknown']) test(`never write through ${mode} junction even if registry has newer version`, async t => {
  const f = await fixture(t, { mode })
  const check = await f.check()
  assert.equal(check.local, '1.6.0-rc.1'); assert.equal(check.target, '2.0.0')
  assert.equal(check.kind, 'protected'); assert.ok(check.blocked); assert.equal(check.token, undefined)
  await assert.rejects(f.install(check), /重新检查/)
  assert.equal(f.calls.length, 1); assert.ok(fs.lstatSync(f.entry).isSymbolicLink()); assert.equal(f.restarts.length, 0)
})

test('no AI spoofing, embedded install, replay, missing confirmation, or stale plans', async t => {
  const f = await fixture(t)
  await assert.rejects(f.api.dispatch({ action: 'check', source: 'ui' }, { source: 'ai' }), /大厅/)
  assert.equal(f.calls.length, 0)
  assert.equal((await f.main.dispatch({ action: 'check' }, ui)).token, undefined)
  const check = await f.check()
  await assert.rejects(f.install(check, { confirm: false }), /重新检查/)
  await assert.rejects(f.install(check), /重新检查/)
  const latest = await f.check()
  fs.appendFileSync(f.manifest, '\n')
  assert.equal((await f.install(latest)).last.outcome, 'failed')
  assert.equal(fs.readFileSync(f.manifest, 'utf8'), f.initial + '\n'); assert.equal(f.restarts.length, 0)
})

test('fallback mirrors cross-check before applying; network messages do not leak', async t => {
  const f = await fixture(t)
  f.respond = url => {
    if (url.includes('registry.npmjs.org')) throw new Error('untrusted-credential')
    return new Response(url.endsWith('.tgz') ? f.data : JSON.stringify(f.doc))
  }
  const plan = await f.check()
  assert.equal(plan.source, 'npmmirror'); assert.doesNotMatch(JSON.stringify(plan), /untrusted-credential/)
  assert.equal((await f.install(plan)).last.outcome, 'installed')
  assert.ok(f.calls[2].startsWith('https://mirrors.cloud.tencent.com/npm/'))
})

test('all sources offline: no fabricated latest, no writes', async t => {
  const f = await fixture(t)
  f.respond = () => { throw new Error('offline') }
  await assert.rejects(f.check(), /npm: .*npmmirror: .*tencent:/)
  assert.equal(f.calls.length, 3); assert.equal(fs.readFileSync(f.manifest, 'utf8'), f.initial)
})

test('mirror disagreement blocks download; closing mid-download cancels before any write', async t => {
  const f = await fixture(t)
  const check = await f.check({ source: 'npmmirror' })
  f.respond = () => new Response(JSON.stringify(registry('2.0.0', Buffer.from('different'))))
  assert.match((await f.install(check)).last.error, /不一致/)
  assert.ok(!f.calls.some(url => url.endsWith('.tgz')))
  delete f.respond
  const plan = await f.check()
  f.respond = () => { f.api.dispose(); return new Response(f.data) }
  assert.match((await f.install(plan)).last.error, /取消/)
  assert.equal(f.restarts.length, 0); assert.equal(fs.readFileSync(f.manifest, 'utf8'), f.initial)
})

test('installation stops on an existing lock or a new junction after confirmation', async t => {
  const f = await fixture(t)
  const lock = path.join(f.profile, '.hall-update.lock')
  const first = await f.check(); fs.mkdirSync(lock)
  await assert.rejects(f.install(first), /变更/)
  assert.equal((await f.check()).token, undefined)
  fs.rmdirSync(lock)
  const second = await f.check()
  const dev = path.join(f.home, 'source')
  f.respond = () => {
    fs.renameSync(f.entry, dev); fs.symlinkSync(dev, f.entry, 'junction')
    return new Response(f.data)
  }
  assert.equal((await f.install(second)).last.outcome, 'failed')
  assert.equal(fs.realpathSync(f.entry), fs.realpathSync(dev)); assert.equal(f.restarts.length, 0)
  assert.equal(fs.readFileSync(f.manifest, 'utf8'), f.initial)
})

test('private HTTPS requires exact local trust and a pinned digest', async t => {
  const f = await fixture(t)
  const registry = 'https://repo.example/npm'
  for (const url of ['http://repo.example', 'https://user:password@repo.example', registry + '?secret', registry + '/../', registry]) {
    await assert.rejects(f.check({ source: 'private', registry: url }), /授权|HTTPS/)
  }
  assert.equal(f.calls.length, 0)
  const policy = path.join(f.profile, 'hall-update-sources.json')
  fs.writeFileSync(policy, JSON.stringify([{ registry }]))
  assert.equal((await f.check({ source: 'private', registry })).token, undefined)
  fs.writeFileSync(policy, JSON.stringify([{ registry, integrity: { '2.0.0': digest(f.data) } }]))
  assert.equal((await f.install(await f.check({ source: 'private', registry }))).last.outcome, 'installed')
  assert.ok(f.calls.every(url => url.startsWith(registry + '/' + NAME)))
})

test('untrusted archive paths, links, duplicates, checksum and truncation rejected', async () => {
  for (const bad of ['../outside.js', 'lib/../up.js', 'lib/con.js', 'lib/e.js:stream', 'lib/node_modules/foo.js', 'lib/a\\x.js', '/bad']) {
    await assert.rejects(unpack(tar({ [bad]: '...' })))
  }
  await assert.rejects(unpack(tar({ 'lib/index.js': '...' }, '2')))
  await assert.rejects(unpack(tar({ 'lib/index.js': '...', 'lib/INDEX.js': 'x' })))
  await assert.rejects(unpack(gzipSync(Buffer.alloc(512, 32))))
  await assert.rejects(unpack(tar({ 'lib/index.js': '...' }).subarray(0, 50)))
})

test('tampered download, wrong package, lifecycle hooks and dependency changes never restart', async t => {
  const f = await fixture(t)
  f.data = Buffer.from('tampered')
  assert.match((await f.install()).last.error, /SHA-512/)
  for (const opts of [{ name: 'foreign' }, { scripts: { preinstall: 'not executed' } }, { dependencies: { unexpected: '*' } }]) {
    f.data = tar(bundle('2.0.0', opts)); f.doc = registry('2.0.0', f.data)
    assert.equal((await f.install()).last.outcome, 'failed')
  }
  assert.equal(f.restarts.length, 0); assert.equal(fs.readFileSync(f.manifest, 'utf8'), f.initial)
})

test('React panel: mount does not check remotely; explicit impact confirmation before install', async () => {
  const calls = []
  const api = async args => {
    calls.push(args)
    if (args.action === 'status') return { local: '1.0.0' }
    if (args.action === 'check') return { local: '1.0.0', target: '2.0.0', available: true, token: 'single', source: 'npm' }
    return { local: '2.0.0', last: { outcome: 'installed' } }
  }
  let panel
  await Renderer.act(async () => { panel = Renderer.create(React.createElement(Panel, { React, h: React.createElement, api })) })
  assert.deepEqual(calls, [{ action: 'status' }])
  const button = name => panel.root.findAllByType('button').find(item => item.children.includes(name))
  await Renderer.act(async () => { await button('检查更新').props.onClick() })
  assert.equal(button('安装并重启主端').props.disabled, true)
  await Renderer.act(async () => { panel.root.findByType('input').props.onChange({ target: { checked: true } }) })
  assert.equal(button('安装并重启主端').props.disabled, false)
  await Renderer.act(async () => { await button('安装并重启主端').props.onClick() })
  assert.deepEqual(calls.at(-1), { action: 'install', token: 'single', confirm: true })
  assert.match(JSON.stringify(panel.toJSON()), /主端已加载新版本/)
  panel.unmount()
})
