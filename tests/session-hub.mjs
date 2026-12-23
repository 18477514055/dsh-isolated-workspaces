import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { installSessionHub, isSpacePluginEnabled } from '../lib/session-hub-bridge.js'

const HUB = 'dsh-session-hub'
const legacy = ['dsh-int-tool-visibility-gate', 'dsh-prompt-palette', 'dsh-agent-preset-swap', 'dsh-int-model-router', 'dsh-int-model-search']
const keys = ['gate', 'prompts', 'presets', 'router', 'search', 'tags']
function put(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

// In-memory host for checkouts where the optional Cordis runtime is not installed.
// Provide DSH_TEST_CORDIS=<absolute path to cordis/lib/index.js> to test native fibers too.
class Context {
  root = this
  services = new Map()
  listeners = new Map()
  provide(name, value) { this.services.set(name, value) }
  get(name) { return this.services.get(name) }
  on(event, listener) {
    const list = this.listeners.get(event) ?? new Set()
    this.listeners.set(event, list)
    list.add(listener)
    return () => list.delete(listener)
  }
  emit(event, value) { for (const fn of this.listeners.get(event) ?? []) fn(value) }
  plugin(plugin) {
    const child = Object.create(this)
    for (const key of plugin.inject ?? []) {
      assert(this.services.has(key), `missing ${key}`)
      child[key] = this.services.get(key)
    }
    const fiber = { runtime: { name: plugin.name }, state: 1, uid: 1 }
    const load = Promise.resolve().then(() => plugin.apply(child)).then(off => { fiber.state = 2; return off })
    let closing
    fiber.dispose = () => closing ??= load.then(off => off?.()).finally(() => { fiber.uid = null; fiber.state = 4 })
    fiber.then = (yes, no) => load.then(() => yes(), no)
    return fiber
  }
}

function fixture(t, Host = Context, label = 'space') {
  const main = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-offline-')))
  const spaceHome = path.join(main, 'workspaces', label)
  const profile = path.join(spaceHome, 'profiles', 'web')
  const root = path.join(spaceHome, 'plugin-data', HUB)
  const setBundles = (bundles = []) => put(path.join(profile, 'package.json'), {
    dependencies: { [HUB]: '1.0.0' }, dsh: { profile: { bundles } },
  })
  setBundles()
  put(path.join(main, 'profiles', 'desktop', 'package.json'), { dsh: { profile: { bundles: [HUB] } } })
  put(path.join(profile, 'node_modules', HUB, 'package.json'), { name: HUB })
  put(path.join(profile, 'manifest.json'), { plugins: [HUB], isolationMode: label })
  const routes = new Map(), tools = new Map(), sections = new Map(), ctx = new Host()
  const add = (map, key, value) => {
    assert(!map.has(key), `duplicate registration ${key}`)
    map.set(key, value)
    return () => map.delete(key)
  }
  ctx.provide('webServer', { register: route => add(routes, route.path ?? route.prefix, route) })
  ctx.provide('tools', { register: tool => add(tools, tool.name, tool), get: name => tools.get(name), getAll: () => [], schemas: () => [] })
  ctx.provide('subagents', {})
  ctx.provide('systemPrompt', { section: section => add(sections, section.name, section) })
  // Deliberately point at the wrong home: neither writes nor migrations may escape.
  ctx.provide('dshHomePath', (...parts) => path.join(main, ...parts))
  ctx.provide('profileContext', { home: main })
  async function api(suffix, payload) {
    const url = `/${HUB}/${suffix}`
    const request = {
      url, method: payload ? 'POST' : 'GET', headers: { 'content-type': 'application/json' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload)) },
    }
    let status, data
    await routes.get(url).handler(request, { writeHead: value => { status = value }, end: text => { data = JSON.parse(text) } })
    assert.equal(status, 200, JSON.stringify(data))
    return data
  }
  let handle
  const start = safeMode => handle = installSessionHub({ ctx, spaceHome, safeMode })
  t.after(async () => {
    try { await handle?.dispose(); await ctx.fiber?.dispose() } finally { fs.rmSync(main, { recursive: true, force: true }) }
  })
  return { ctx, main, spaceHome, profile, root, routes, tools, sections, setBundles, start, api }
}

for (const label of ['normal', 'isolated']) test(`${label}: only final web profile and composed loader select the owner`, async t => {
  const f = fixture(t, Context, label)
  const check = () => isSpacePluginEnabled(f.ctx, f.spaceHome, HUB)
  assert.equal(check(), false) // desktop, stale record, dependency & orphan package all present
  f.setBundles([HUB])
  assert.equal(check(), true)
  const patch = path.join(f.profile, 'cordis.patch.yml')
  put(patch, `- id: ${HUB}\n  disabled: true\n`)
  assert.equal(check(), false)
  put(patch, `- id: ${HUB}\n  disabled: true\n- id: ${HUB}\n  disabled: false\n`)
  assert.equal(check(), true)
  const rows = [{ options: { name: HUB }, disabled: true }]
  f.ctx.provide('loader', { entries: () => rows.values() })
  assert.equal(check(), false)
  f.setBundles([])
  rows.push({ options: { name: HUB, config: { enabled: false } } })
  assert.equal(check(), false)
  rows[1].options.config.enabled = true
  assert.equal(check(), true)
  let calls = 0
  f.ctx.plugin = () => { calls++; throw Error('must not mount') }
  const external = f.start()
  assert.equal(external.mode, 'external')
  await external.ready
  const safe = f.start(true)
  assert.equal(safe.mode, 'off')
  await safe.ready
  assert.equal(calls, 0)
  assert.equal(fs.existsSync(f.root), false)
})

async function exercise(t, Host) {
  const f = fixture(t, Host)
  const fav = path.join(legacy[4], 'favorites.json')
  put(path.join(f.main, 'plugin-data', fav), { items: [{ p: 'desktop', m: 'forbidden' }] })
  const items = [{ p: 'local', m: 'test' }]
  put(path.join(f.spaceHome, 'plugin-data', fav), { items })
  const h = f.start()
  assert.equal(h.mode, 'builtin')
  assert.equal(h, f.start())
  await h.ready
  assert.equal(h.status, 'ready')
  const state = await f.api('state')
  assert.deepEqual(state.errors, {})
  assert.deepEqual(state.features, { ...Object.fromEntries(keys.map(k => [k, true])), singleEntry: false })
  assert.equal((await f.api('settings', { key: 'singleEntry', enabled: true })).features.singleEntry, true)
  assert.deepEqual((await f.api('favorites.json')).items, items)
  assert.equal(fs.existsSync(path.join(f.main, 'plugin-data', HUB)), false)
  assert(f.tools.has('delegate'))
  assert(f.tools.size >= 2)
  assert.equal(f.sections.size, 1)
  const size = f.routes.size
  assert(size > 7)
  for (const enabled of [false, true]) {
    for (const key of keys) {
      const result = await f.api('settings', { key, enabled })
      assert.equal(result.features[key], enabled)
      assert.deepEqual(result.errors, {})
    }
    assert.equal(f.tools.has('delegate'), enabled)
    assert.equal(f.routes.size, enabled ? size : 4)
  }
  await Promise.all([h.dispose(), h.dispose()])
  assert.equal(f.routes.size + f.tools.size + f.sections.size, 0)
  const again = f.start()
  await again.ready
  assert.equal((await f.api('state')).report.copied, 0)
  assert.equal((await f.api('state')).features.singleEntry, true)
  assert.equal(f.routes.size, size)
  await again.dispose()
}
test('real vendor: six modules and single entry, local migration, restart and disposal', t => exercise(t, Context))
let cordis = process.env.DSH_TEST_CORDIS
if (!cordis) try { cordis = import.meta.resolve('@deepseek-ai/cordis') } catch { /* optional peer */ }
if (cordis) {
  const native = await import(path.isAbsolute(cordis) ? pathToFileURL(cordis) : cordis)
  test('native Cordis: injections, fibers, live routes and clean restart', t => exercise(t, native.Context))
  test('native Cordis: host-owned child, external handoff and parent cleanup', async t => {
    const f = fixture(t, native.Context)
    let handle
    const owner = f.ctx.plugin({ name: 'fixture-workspace', inject: ['webServer', 'tools'], apply(ctx) {
      handle = installSessionHub({ ctx, spaceHome: f.spaceHome })
      return () => handle.dispose()
    } })
    await owner
    await handle.ready
    assert.equal(handle.status, 'ready')
    const count = f.routes.size
    assert(count > 7)
    const external = f.ctx.plugin({ name: HUB, apply() {} })
    await external
    await handle.ready
    assert.equal(handle.mode, 'external')
    assert.equal(f.routes.size, 0)
    await external.dispose()
    await tick()
    await handle.ready
    assert.equal(handle.mode, 'builtin')
    assert.equal(f.routes.size, count)
    await owner.dispose()
    assert.equal(handle.mode, 'off')
    assert.equal(f.routes.size + f.tools.size + f.sections.size, 0)
  })
}

test('all five legacy owners defer migration and registration; disabled rows release ownership', async t => {
  const f = fixture(t)
  f.setBundles(legacy)
  const rows = legacy.map(name => ({ options: { name }, disabled: false }))
  f.ctx.provide('loader', { entries: () => rows })
  await f.start().ready
  const initial = await f.api('state')
  assert.deepEqual(Object.keys(initial.conflicts).sort(), keys.slice().sort())
  assert.equal(f.routes.size, 4)
  assert.equal(f.tools.size, 0)
  rows.forEach(row => { row.disabled = true })
  assert.deepEqual((await f.api('state')).conflicts, {})
  assert(f.tools.has('delegate'))
})

test('external handoff, removal, safe mode and cancellation leave no duplicate routes', async t => {
  const f = fixture(t)
  const rows = []
  f.ctx.provide('loader', { entries: () => rows })
  const h = f.start()
  await h.ready
  const count = f.routes.size
  const fiber = { runtime: { name: HUB }, uid: 1 }
  rows.push({ options: { name: HUB }, fiber })
  f.ctx.emit('internal/plugin', fiber)
  await h.ready
  assert.equal(h.mode, 'external')
  assert.equal(f.routes.size + f.tools.size, 0)
  rows.pop()
  fiber.uid = null
  f.ctx.emit('internal/plugin', fiber)
  await tick()
  await h.ready
  assert.equal(h.mode, 'builtin')
  assert.equal(f.routes.size, count)
  await f.start(true).ready
  assert.equal(f.routes.size + f.tools.size, 0)
  await f.start().dispose()
  assert.equal(f.routes.size + f.tools.size, 0)
})

test('plugin startup failure is observable without unhandled rejections', async t => {
  const f = fixture(t)
  f.ctx.plugin = () => { throw Error('fixture failure') }
  const h = f.start()
  await h.ready
  assert.equal(h.mode, 'error')
  assert.equal(h.status, 'error')
})

test('single classic client exposes one isolated factory with native slots', () => {
  const source = fs.readFileSync(new URL('../vendor/session-hub/lib/client.js', import.meta.url), 'utf8')
  const entries = []
  runInNewContext(source, { window: { __ModuleLoader__: { load: e => entries.push(e) } } })
  assert.equal(entries.length, 1)
  assert.equal(entries[0].id, HUB)
  const plugin = entries[0].factory(() => ({}))
  assert.deepEqual([...plugin.inject], ['slots'])
  assert.equal(typeof plugin.apply, 'function')
})
