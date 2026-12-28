import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { moduleAlerts, moduleView, startModuleHealth } from '../lib/module-health.js'
import { AXIS,HUB,installFixture } from './companion-fixture.mjs'

const symbol = Symbol.for('dsh.moduleHealth.v1')
const folder = '.dshws-module-health-v1'
const file = home => path.join(home, folder, 'snapshot.json')
const row = (state, code, key = 'prompts') => ({ key, state, code })
const report = (...modules) => ({ version: '2.4.0', modules })
const owner = name => ({options:{name},fiber:{uid:1,state:2}})
const prompt = view => view.modules.find(m => m.key === 'prompts')
const issue = row('error', 'legacy_link'), ready = row('ready', 'ok'), unknown = row('unknown', 'unknown')
const link = (target, dest) => fs.symlinkSync(target, dest, process.platform === 'win32' ? 'junction' : 'dir')

function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dshws-195-health-')))
  const home = path.join(root, 'main'), space = path.join(home, 'workspaces', 'demo')
  fs.mkdirSync(space, { recursive: true })
  const old = globalThis[symbol], map = globalThis[symbol] = new Map(), stops = []
  t.after(() => {
    for (const stop of stops) stop()
    if (old === undefined) delete globalThis[symbol]
    else globalThis[symbol] = old
    fs.rmSync(root, { recursive: true, force: true })
  })
  for(const [at,kind,profile,id] of [[home,'axis','desktop',AXIS],[space,'hub','web',HUB]]) {
    installFixture(at,kind,profile)
    fs.writeFileSync(path.join(at,'profiles',profile,'package.json'),JSON.stringify({dsh:{profile:{bundles:[id]}}}))
  }
  const status = { state: 'running', pid: process.pid, startedAt: Date.now() - 1 }
  const env = { mainHome: home,
    registry: { list: () => [{ id: 'demo', name: 'Demo' }, { id: '../bad' }, { id: 'gone', archived: true }, { id: 'main' }] },
    hostManager: { getStatus: () => status } }
  function start(at = home, opts = {}) {
    const profile=at===home?'desktop':'web',row=owner(at===home?AXIS:HUB)
    const ctx={get:key=>key==='loader'?{entries:()=>[row]}:null}
    const stop = startModuleHealth({ home: at,profile,ctx,...opts })
    stops.push(stop)
    return stop
  }
  return { root, home, space, map, status, env, start }
}

test('verified native reporter arrives late; explicit off never probes and legacy observes live changes only', t => {
  const { home, map, env, start } = fixture(t)
  let mode = 'external', status = 'ready'
  const stop = start(home, { getHub: () => ({ mode, status }) })
  const view = () => moduleView(env)
  assert.equal(view().stale, false)
  assert.equal(view().modules.length, 8)
  assert.ok(view().modules.every(m => m.state === 'unknown'))
  assert.deepEqual(moduleAlerts(env), [])
  mode = 'off'; status = 'legacy'
  map.set(home, () => report(issue))
  stop.sample()
  assert.deepEqual(prompt(view()), issue)
  assert.equal(view().version, '2.4.0')
  status = 'off'
  let calls=0
  map.set(home, () => {calls++;return report(ready)})
  stop.sample();assert.equal(calls,0)
  assert.deepEqual(prompt(view()),row('disabled','disabled'))
  assert.equal(view().history[0].recoveredAt,null)
  mode='external';status='ready'
  stop.sample()
  assert.equal(calls,1)
  assert.deepEqual(prompt(view()), ready)
  map.set(home,()=>({version:'2.3.0',modules:[issue]}))
  stop.sample();assert.deepEqual(prompt(view()),unknown)
  map.delete(home)
  stop.sample()
  assert.deepEqual(prompt(view()), unknown)
  map.set(home, () => { throw Error('DO_NOT_COPY') })
  stop.sample()
  assert.deepEqual(prompt(view()), unknown)
  assert.equal(view().version, '')
  stop(); stop.sample()
  assert.equal(view().stale, true)
  assert.deepEqual(view().modules, [])
})

test('count current observations, never report an old incident as live or call loss of contact a recovery', t => {
  const { home, map, env, start } = fixture(t)
  map.set(home, () => report(issue))
  const stop = start()
  const first = moduleView(env).at
  stop.sample()
  const second = moduleView(env)
  assert.deepEqual(second.history, [{ key: 'prompts', code: 'legacy_link', firstAt: first, lastAt: second.at, count: 2, recoveredAt: null }])
  assert.deepEqual(moduleAlerts(env), [{ id: 'main', name: 'main', key: 'prompts', code: 'legacy_link', firstAt: first }])
  for (const m of [unknown, row('pending', 'starting'), row('disabled', 'disabled')]) {
    map.set(home, () => report(m)); stop.sample()
    assert.deepEqual(moduleAlerts(env), [])
    assert.equal(moduleView(env).history[0].recoveredAt, null)
  }
  map.set(home, () => report(ready)); stop.sample()
  const recovered = moduleView(env)
  assert.equal(recovered.history[0].recoveredAt, recovered.at)
  assert.equal(recovered.history[0].lastAt, second.at)
  map.set(home, () => report(issue))
  const replacement = start()
  stop(); stop.sample()
  assert.equal(moduleView(env).history.length, 2)
  assert.equal(moduleView(env).history[0].count, 1)
  assert.equal(moduleAlerts(env).length, 1)
  replacement()
  assert.deepEqual(moduleAlerts(env), [])
  assert.equal(moduleView(env).history.length, 2)
})

test('main and space share one schema, not data; hall without PID uses its launch fence', t => {
  const { home, space, env, status, map, start } = fixture(t)
  const conflict = row('conflict', 'legacy_active', 'gate')
  map.set(home, () => report(issue))
  map.set(space, () => ({...report(ready,conflict),version:'2.3.0'}))
  start(); start(space)
  const main = moduleView(env), demo = moduleView(env, 'demo')
  assert.equal(main.version,'2.4.0');assert.equal(demo.version,'2.3.0')
  assert.deepEqual(main.instances, [{ id: 'main', name: 'main', state: 'running', busy:false, issues: 1 },
    { id: 'demo', name: 'Demo', state: 'running', busy:false, issues: 1 }])
  assert.deepEqual(prompt(main), issue)
  assert.deepEqual(prompt(demo), ready)
  assert.deepEqual(moduleAlerts(env).map(a => [a.id, a.key]), [['main', 'prompts'], ['demo', 'gate']])
  for (const id of ['../bad', 'gone', 'other', '']) assert.deepEqual(moduleView(env, id), { ok: false, error: 'Unknown instance' })
  const hall = { mainStatus: { state: 'running', startedAt: main.at } }
  const remote = { ...env, hall }
  assert.equal(moduleView(remote).stale, false)
  hall.mainStatus.startedAt++
  assert.equal(moduleView(remote).stale, true)
  assert.deepEqual(moduleView(remote).modules, [])
  assert.deepEqual(moduleView(remote).history, main.history)
  hall.mainStatus = { state: 'running' }
  assert.equal(moduleView(remote).stale, true)
  hall.mainStatus = { state: 'stopped', startedAt: main.at }
  assert.equal(moduleAlerts(remote).length, 1)
  status.state = 'keepalive'
  assert.equal(moduleView(remote, 'demo').stale, false)
  status.pid++
  assert.deepEqual(moduleAlerts(remote), [])
  status.pid = null
  assert.deepEqual(moduleAlerts(remote), [])
  status.pid = process.pid; status.startedAt = demo.at + 1
  assert.deepEqual(moduleAlerts(remote), [])
  status.startedAt = demo.at
  for (const state of ['stopped', 'starting', 'stopping', 'crashed', 'unknown']) {
    status.state = state
    assert.deepEqual(moduleAlerts(remote), [])
    assert.equal(moduleView(remote, 'demo').stale, true)
  }
})

test('freshness requires the current process, non-future sample and a running Host', t => {
  const { home, env, map, start } = fixture(t)
  map.set(home, () => report(issue))
  start()
  const saved = JSON.parse(fs.readFileSync(file(home)))
  for (const patch of [{ pid: process.pid + 1 }, { origin: saved.origin - 1 }, { active: false },
    { at: Date.now() + 60000 }, { at: Date.now() - 60000, origin: Date.now() - 120000 }]) {
    fs.writeFileSync(file(home), JSON.stringify({ ...saved, ...patch }))
    assert.equal(moduleView(env).stale, true)
    assert.deepEqual(moduleAlerts(env), [])
  }
  fs.writeFileSync(file(home), JSON.stringify({ ...saved, at: Date.now() - 60000, origin: Date.now() - 120000 }))
  assert.equal(moduleView({ ...env, hall: { mainStatus: { state: 'running', startedAt: Date.now() - 120000 } } }).stale, true)
  for (const body of ['{', 'x'.repeat(32769)]) {
    fs.writeFileSync(file(home), body)
    assert.deepEqual(moduleView(env).history, [])
    assert.deepEqual(moduleAlerts(env), [])
  }
})

test('strict field filtering on collection and read; only confirmed enabled loader failures count', t => {
  const { home, env, map, start } = fixture(t)
  const secret = 'DO_NOT_COPY', failures = [{ label: secret, message: secret }]
  const entries = [{ options: { disabled: true }, fiber: { state: 3 } }, { fiber: { state: 1 } },owner(AXIS)]
  const ctx = { get: name => name === 'loader' ? { entries: () => entries } : null }
  let version=secret
  map.set(home, () => ({ version, modules: [{ ...issue, detail: secret }, row('error', secret, 'search'),
    row('ready', secret, 'context'), row('error', 'storage', secret), row('error', 'storage', 'plugins')] }))
  const stop = start(home, { failures, ctx })
  assert.ok(!fs.readFileSync(file(home),'utf8').includes(secret))
  assert.deepEqual(moduleAlerts(env).map(a=>a.key),['workspaces'])
  version='2.4.0';stop.sample()
  assert.deepEqual(moduleAlerts(env).map(a => a.key), ['prompts', 'search', 'workspaces'])
  assert.equal(moduleView(env).modules.find(m => m.key === 'context').state, 'unknown')
  entries.push({ name: secret, fiber: { state: 3, error: secret } }, { fiber: { state: 3 } })
  stop.sample()
  assert.equal(moduleAlerts(env).filter(a => a.key === 'plugins').length, 1)
  assert.ok(!fs.readFileSync(file(home), 'utf8').includes(secret))
  const raw = JSON.parse(fs.readFileSync(file(home)))
  raw.version = secret
  raw.history[0].detail = secret
  raw.history.push({ ...raw.history[0], key: secret })
  raw.modules.push(row('error', secret, secret))
  fs.writeFileSync(file(home), JSON.stringify(raw))
  assert.ok(!JSON.stringify([moduleView(env), moduleAlerts(env)]).includes(secret))
  failures.length = 0
  entries.splice(1, 4, owner(AXIS))
  stop.sample()
  assert.ok(moduleView(env).history.filter(h => ['plugins', 'workspaces'].includes(h.key)).every(h => h.recoveredAt))
})

test('bounded persistence and redacted failures tolerate rejected files and directory links', t => {
  const { root, home, env, map, start } = fixture(t)
  let current = issue
  map.set(home, () => report(current))
  const stop = start()
  for (let i = 0; i < 100; i++) {
    current = ready; stop.sample()
    current = issue; stop.sample()
  }
  assert.equal(moduleView(env).history.length, 96)
  assert.ok(fs.statSync(file(home)).size <= 32768)
  assert.equal(fs.existsSync(path.join(home, 'plugin-data')), false)
  const other = path.join(root, 'other')
  fs.linkSync(file(home), other)
  const before = fs.readFileSync(other)
  current = ready
  stop.sample(); stop()
  assert.equal(moduleView(env).stale, true)
  assert.deepEqual(fs.readFileSync(other), before)
  fs.unlinkSync(file(home))
  fs.rmdirSync(path.join(home, folder))
  const dest = path.join(root, 'isolated')
  fs.mkdirSync(dest)
  link(dest, path.join(home, folder))
  start()()
  assert.deepEqual(fs.readdirSync(dest), [])
  assert.deepEqual(moduleAlerts(env), [])
  assert.deepEqual(moduleAlerts({ ...env, mainHome: home + path.sep + '..' + path.sep + 'main' }), [])
  const alias = path.join(root, 'alias')
  link(home, alias)
  start(path.join(alias, 'workspaces', 'demo'))()
  assert.equal(fs.existsSync(path.join(home, 'workspaces', 'demo', folder)), false)
  for (const bad of [undefined, 'relative', home + path.sep + '..' + path.sep + 'main']) {
    const close = startModuleHealth({ home: bad })
    assert.doesNotThrow(() => { close.sample(); close() })
  }
})
