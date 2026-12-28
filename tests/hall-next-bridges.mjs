// node tests/hall-next-bridges.mjs
// task-66 增强提供者选择：ledger / hub / preset / gate 四个网桥。
// 全部使用临时目录（realpath + mkdtemp）与内存假宿主；不访问真实档案、不启动真实 Host、不联网。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { newPolicy, policyOf } from '../lib/instance-policy.js'
import { detectLedgerManifest, mountSpaceLedgerBridge, normalizeLedgerSelection } from '../lib/ledger-bridge.js'
import { installSessionHub, isSpacePluginEnabled, normalizeHubSelection } from '../lib/session-hub-bridge.js'
import { EXTERNAL_PRESET_SWAP_PLUGIN, installPresetSwapBridge, normalizePresetSelection } from '../lib/preset-swap-bridge.js'
import { gateCapabilities, installToolGateBridge, normalizeGateSelection } from '../lib/tool-gate-bridge.js'
import { installFixture, AXIS } from './companion-fixture.mjs'

const HUB = 'dsh-session-hub'
const LEDGER = 'dsh-ledger-memory'
const GATE = 'dsh-int-tool-visibility-gate'

function tmp(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix)))
  t.after(() => safeRemoveDir(dir))
  return dir
}
function put(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

test('策略映射：新空间四项默认 off，旧版配套意向只映射到外置', () => {
  const fresh = newPolicy()
  assert.deepEqual([fresh.features.gate, fresh.features.ledger, fresh.features.hub, fresh.features.preset], ['off', 'off', 'off', 'off'])
  assert.equal(fresh.legacy, false)
  const old = policyOf({ id: 'ws-legacy', primaryDir: '/x' })
  assert.equal(old.legacy, true)
  assert.deepEqual([old.features.gate, old.features.ledger, old.features.hub, old.features.preset], ['auto', 'external', 'external', 'auto'])
  assert.equal(normalizeLedgerSelection('weird'), 'off')
  assert.equal(normalizeLedgerSelection(undefined), 'off')
  assert.equal(normalizeHubSelection(null), 'off')
  assert.equal(normalizePresetSelection('on'), 'auto')
  assert.equal(normalizeGateSelection(1), 'auto')
  assert.equal(normalizeGateSelection(0), 'auto')
})

/* ────────────────────────── 1. 项目台账 ledger-bridge ────────────────────────── */

function ledgerFixture(t) {
  const mainHome = tmp(t, 'next-ledger-')
  const spaceId = 'ws-test'
  const primaryDir = path.join(mainHome, 'project')
  const spaceHome = path.join(mainHome, 'workspaces', spaceId)
  fs.mkdirSync(primaryDir, { recursive: true })
  fs.mkdirSync(spaceHome, { recursive: true })
  const space = { id: spaceId, primaryDir, ledger: { autoInit: false }, plugins: [] }
  const profile = path.join(spaceHome, 'profiles', 'web')
  const setBundles = (bundles) => put(path.join(profile, 'package.json'), { dsh: { profile: { bundles } } })
  setBundles([])
  const mount = (extra = {}) => mountSpaceLedgerBridge({ ctx: { get: () => null }, spaceHome, getSpaceRecord: () => space, ...extra })
  return { mainHome, spaceId, primaryDir, spaceHome, space, profile, setBundles, mount }
}

test('ledger off：不探测、不挂载、不初始化、不写数据；外置插件原样保留', async (t) => {
  const f = ledgerFixture(t)
  f.space.ledger = { autoInit: true } // 若 off 仍初始化，会立刻在 primaryDir 落盘
  f.setBundles([LEDGER])
  f.space.plugins = [LEDGER]
  const before = fs.readFileSync(path.join(f.profile, 'package.json'), 'utf8')
  let probes = 0
  const ctx = { get() { probes++; throw Error('off must not probe') } }
  const res = await f.mount({ ctx, selection: 'off' })
  assert.equal(res.mode, 'off')
  assert.equal(res.provider, 'off')
  assert.equal(res.status, 'off')
  assert.equal(res.selection, 'off')
  assert.equal(res.version, null)
  assert.equal(typeof res.dispose, 'function')
  assert.equal(probes,0)
  res.dispose()
  assert.equal(probes, 0)
  assert.equal(detectLedgerManifest(f.primaryDir).exists, false, 'off 不得创建台账')
  assert.equal(fs.readFileSync(path.join(f.profile, 'package.json'), 'utf8'), before, '官方插件清单不得被改写')
  assert.equal(fs.existsSync(path.join(f.spaceHome, 'plugin-data')), false)
})

test('ledger 旧版沿用：auto 仅观察可信提供者，缺省及未知值不激活', async (t) => {
  const f = ledgerFixture(t)
  f.setBundles([LEDGER])
  const ext = await f.mount()
  assert.equal(ext.mode, 'off')
  assert.equal(ext.selection, 'off')
  assert.equal(ext.status, 'off')
  ext.dispose()
  assert.equal((await f.mount({ selection: 'auto' })).mode, 'external')
  assert.equal((await f.mount({ selection: 'weird' })).mode, 'off')
  assert.equal((await f.mount({ safeMode: true })).mode, 'safe-mode')
  f.setBundles([])
  const again = await f.mount({ selection: 'auto' })
  assert.equal(again.status,'missing')
  assert.equal(again.resolveProjectRoot,undefined)
  again.dispose()
})

test('ledger 旧 builtin 不再挂载第二个引擎；声明、待启动和失败分开', async (t) => {
  const f = ledgerFixture(t)
  f.setBundles([LEDGER])
  f.space.plugins = [LEDGER]
  const before = fs.readFileSync(path.join(f.profile, 'package.json'), 'utf8')
  const res = await f.mount({ selection: 'builtin' })
  assert.equal(res.mode, 'external')
  assert.equal(res.selection, 'external')
  assert.equal(res.status, 'missing')
  installFixture(f.spaceHome,'ledger')
  assert.equal(res.status, 'pending')
  const broken = await f.mount({selection:'builtin',ctx:{get:()=>({entries:()=>[{name:LEDGER,fiber:{uid:1,state:3}}]})}})
  assert.equal(broken.status,'error');broken.dispose()
  res.dispose()
  assert.equal(fs.readFileSync(path.join(f.profile, 'package.json'), 'utf8'), before, '不得为消冲突而关掉官方外置插件')
  f.plugins = undefined
  f.setBundles([])
  f.space.plugins = []
  const clean = await f.mount({ selection: 'builtin' })
  assert.equal(clean.status, 'missing')
  assert.equal(clean.available,false)
  clean.dispose()
})

test('ledger 显式 external：缺失报 missing、被禁用报 disabled，绝不回落内置也不初始化数据', async (t) => {
  const f = ledgerFixture(t)
  f.space.ledger = { autoInit: true }
  f.setBundles([])
  const missing = await f.mount({ selection: 'external' })
  assert.equal(missing.mode, 'external')
  assert.equal(missing.provider, 'external')
  assert.equal(missing.status, 'missing')
  assert.equal(missing.available, false)
  assert.equal(missing.version, null)
  assert.equal(detectLedgerManifest(f.primaryDir).exists, false, '外置缺失也不得代写数据')
  missing.dispose()
  // 外置出现在空间清单但加载行被禁用 → disabled
  f.space.plugins = [LEDGER]
  f.setBundles([LEDGER]);installFixture(f.spaceHome,'ledger')
  const disabled = await f.mount({
    selection: 'external',
    ctx: { get: key => key === 'loader' ? { entries: () => [{ options: { name: LEDGER }, disabled: true }] } : null },
  })
  assert.equal(disabled.mode, 'external')
  assert.equal(disabled.status, 'disabled')
  assert.equal(disabled.available, false)
  disabled.dispose()
  // 外置真的启用 → ready
  f.space.plugins = []
  f.setBundles([LEDGER])
  const ready = await f.mount({ selection: 'external',ctx:{get:()=>({entries:()=>[{name:LEDGER,fiber:{uid:1,state:2}}]})} })
  assert.equal(ready.mode, 'external')
  assert.equal(ready.provider, 'external')
  assert.equal(ready.status, 'ready')
  assert.equal(ready.available, true)
  assert.equal(detectLedgerManifest(f.primaryDir).exists, false, '外置接管时不代其初始化')
  assert.deepEqual(fs.readdirSync(f.primaryDir),[])
  ready.dispose()
})

/* ────────────────────────── 2. 会话中枢 session-hub-bridge ────────────────────────── */

class HubContext {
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
    this.pluginCalls++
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

function hubFixture(t, label = 'space') {
  const main = tmp(t, 'next-hub-')
  const spaceHome = path.join(main, 'workspaces', label)
  const profile = path.join(spaceHome, 'profiles', 'web')
  const root = path.join(spaceHome, 'plugin-data', HUB)
  const setBundles = (bundles = []) => {
    put(path.join(profile, 'package.json'),{dsh:{profile:{bundles}}})
    ctx.provide('loader',{entries:()=>bundles.map(name=>({name,fiber:{uid:1,state:2}}))})
  }
  const routes = new Map(), tools = new Map(), sections = new Map(), ctx = new HubContext()
  setBundles([])
  installFixture(spaceHome,'hub')
  put(path.join(profile, 'manifest.json'), { plugins: [HUB] })
  ctx.pluginCalls = 0
  const add = (map, key, value) => {
    assert(!map.has(key), `duplicate registration ${key}`)
    map.set(key, value)
    return () => map.delete(key)
  }
  ctx.provide('webServer', { register: route => add(routes, route.path ?? route.prefix, route) })
  ctx.provide('tools', { register: tool => add(tools, tool.name, tool), get: name => tools.get(name), getAll: () => [], schemas: () => [] })
  ctx.provide('subagents', {})
  ctx.provide('systemPrompt', { section: section => add(sections, section.name, section) })
  // 指错家：任何越界写入/迁移都会在断言里暴露。
  ctx.provide('dshHomePath', (...parts) => path.join(main, ...parts))
  ctx.provide('profileContext', { home: main })
  const handles = []
  const start = (extra = {}) => { const h = installSessionHub({ ctx, spaceHome, ...extra }); handles.push(h); return h }
  t.after(async () => {
    for (const h of handles.reverse()) { try { await h.dispose() } catch {} }
  })
  return { ctx, main, spaceHome, profile, root, routes, tools, sections, setBundles, start }
}

test('hub off：不启动、零路由零工具、不建数据；不处置原生 fiber', async (t) => {
  const f = hubFixture(t)
  f.setBundles([HUB])
  assert.equal(isSpacePluginEnabled(f.ctx, f.spaceHome, HUB), true)
  const off = f.start({ selection: 'off' })
  assert.equal(off.mode, 'off'); assert.equal(off.status, 'off'); assert.equal(off.provider, 'off'); assert.equal(off.selection, 'off')
  await off.ready
  assert.equal(f.ctx.pluginCalls, 0)
  assert.equal(f.routes.size + f.tools.size + f.sections.size, 0)
  assert.equal(fs.existsSync(f.root), false)
  assert.equal(isSpacePluginEnabled(f.ctx, f.spaceHome, HUB), true, '官方外置插件照常启用')
  // 旧版 safeMode 行为不变
  const safe = f.start({ safeMode: true })
  assert.equal(safe.mode, 'off'); assert.equal(safe.status, 'off')
  await safe.ready
  assert.equal(f.ctx.pluginCalls, 0)
  const observer = f.start({selection:'external'})
  assert.equal(observer.status,'ready')
  await observer.dispose()
  const offAgain = installSessionHub({ ctx: f.ctx, spaceHome: f.spaceHome, selection: 'off' })
  await offAgain.ready
  assert.equal(offAgain.mode, 'off')
  assert.equal(observer.mode, 'off')
  assert.equal(f.routes.size + f.tools.size + f.sections.size, 0)
  assert.equal(f.ctx.pluginCalls, 0, 'off 自身绝不新起插件')
})

test('hub 旧 builtin：仅真实双外置报 conflict 且不改官方清单', async (t) => {
  const f = hubFixture(t)
  const solo = f.start({ selection: 'builtin' })
  assert.equal(solo.mode, 'external'); assert.equal(solo.selection, 'external')
  await solo.ready
  assert.equal(solo.status, 'missing'); assert.equal(solo.provider, 'external')
  assert.equal(f.ctx.pluginCalls,0)
  await solo.dispose()
  assert.equal(f.routes.size + f.tools.size + f.sections.size, 0)
  installFixture(f.spaceHome,'axis');f.setBundles([HUB,AXIS])
  const before = fs.readFileSync(path.join(f.profile, 'package.json'), 'utf8')
  const both = f.start({ selection: 'builtin' })
  assert.equal(both.selection, 'external')
  assert.equal(both.mode, 'external')
  await both.ready
  assert.equal(both.status, 'conflict')
  assert.equal(both.provider, 'external')
  assert.equal(f.routes.size + f.tools.size + f.sections.size, 0, '外置拥有同名入口时不得双挂')
  f.ctx.provide('loader',{entries:()=>[{name:HUB,fiber:{state:2,uid:1}},{name:AXIS,disabled:true}]})
  const automatic = f.start({ selection: 'auto' })
  await automatic.ready
  assert.equal(automatic.status, 'ready')
  assert.equal(automatic.selection, 'external')
  assert.equal(f.routes.size + f.tools.size + f.sections.size, 0)
  await automatic.dispose()
  assert.equal(isSpacePluginEnabled(f.ctx, f.spaceHome, HUB), true)
  assert.equal(fs.readFileSync(path.join(f.profile, 'package.json'), 'utf8'), before)
  await both.dispose()
  assert.equal(f.routes.size + f.tools.size + f.sections.size, 0)
})

test('hub 显式 external：缺失报 missing、不回落内置；出现即 ready；auto 仍旧版外置优先', async (t) => {
  const f = hubFixture(t)
  const missing = f.start({ selection: 'external' })
  assert.equal(missing.mode, 'external'); assert.equal(missing.provider, 'external'); assert.equal(missing.selection, 'external')
  assert.equal(missing.status, 'missing')
  await missing.ready
  assert.equal(f.ctx.pluginCalls, 0)
  assert.equal(f.routes.size + f.tools.size + f.sections.size, 0)
  assert.equal(fs.existsSync(f.root), false)
  f.setBundles([HUB])
  assert.equal(missing.status, 'ready', '外置出现后状态实时变为 ready')
  assert.equal(isSpacePluginEnabled(f.ctx, f.spaceHome, HUB), true)
  f.setBundles([])
  assert.equal(missing.status, 'missing')
  assert.equal(f.ctx.pluginCalls, 0, '外部消失也不悄悄启动内置')
  await missing.dispose()
  // 已知旧选择仅映射到外置，缺省或损坏值不借机启用。
  f.setBundles([HUB])
  for (const extra of [{}, { selection: 'auto' }, { selection: 'unknown' }]) {
    const legacy = f.start(extra)
    const active=extra.selection==='auto'
    assert.equal(legacy.mode,active?'external':'off');assert.equal(legacy.status,active?'ready':'off')
    assert.equal(legacy.selection,legacy.mode)
    await legacy.ready
    await legacy.dispose()
  }
  assert.equal(f.routes.size + f.tools.size + f.sections.size, 0)
  f.setBundles([])
  const fallback = f.start()
  assert.equal(fallback.mode, 'off')
  await fallback.ready
  assert.equal(fallback.status, 'off')
  assert.equal(f.routes.size,0)
  await fallback.dispose()
})

/* ────────────────────────── 3. 预设切换 preset-swap-bridge ────────────────────────── */

function presetFixture(t, { external = false } = {}) {
  const main = tmp(t, 'next-preset-')
  const spaceHome = path.join(main, 'workspaces', 'ws')
  const profile = path.join(spaceHome, 'profiles', 'web')
  const setExternal = (on) => put(path.join(profile, 'package.json'), { dsh: { profile: { bundles: on ? [EXTERNAL_PRESET_SWAP_PLUGIN] : [] } } })
  setExternal(external)
  const touched = []
  const applied = []
  const persisted = []
  const reg = {
    list: async () => { touched.push('list'); return [{ id: 'minimal' }, { id: 'standard' }] },
    compositionInventory: async () => [],
    defaultId: 'standard',
    config: { selectedDefault: { set(v) { applied.push(v); touched.push('set-default') } } },
  }
  const ctx = {
    get agentPresets() { touched.push('agentPresets.getter'); return reg },
    get(key) { touched.push(`get:${key}`); return undefined },
  }
  const install = (extra = {}) => installPresetSwapBridge({ ctx, spaceHome, persistDefaultPreset: (id) => { persisted.push(id) }, ...extra })
  return { main, spaceHome, profile, setExternal, touched, applied, persisted, ctx, install }
}

test('preset off：不探测服务、不改默认、不持久化，全部操作明确返回 feature-off', async (t) => {
  const f = presetFixture(t, { external: true })
  const before = fs.readFileSync(path.join(f.profile, 'package.json'), 'utf8')
  const bridge = f.install({ selection: 'off' })
  assert.equal(bridge.status, 'off'); assert.equal(bridge.provider, 'off'); assert.equal(bridge.engineMode, 'off')
  assert.equal(bridge.externalSwapDetected, false); assert.equal(bridge.unavailable, true); assert.equal(bridge.selection, 'off')
  for (const res of [
    await bridge.listPresetsDetailed(), await bridge.getPresetDetail('minimal'), await bridge.readSessionPresetState('s1'),
    await bridge.switchSessionPreset('s1', 'minimal'), await bridge.setSpaceDefaultPreset('minimal'),
  ]) {
    assert.equal(res.ok, false); assert.equal(res.code, 'feature-off'); assert.equal(res.status, 'off')
    assert.deepEqual(res.presets, [])
  }
  bridge.dispose()
  assert.deepEqual(f.touched, [], 'off 不得触碰任何服务')
  assert.deepEqual(f.applied, []); assert.deepEqual(f.persisted, [])
  assert.equal(fs.readFileSync(path.join(f.profile, 'package.json'), 'utf8'), before)
})

test('preset 显式 builtin：照常使用内置引擎；外置同在报 conflict 且不冒称已外置', async (t) => {
  const f = presetFixture(t, { external: false })
  const solo = f.install({ selection: 'builtin' })
  assert.equal(solo.status, 'ready'); assert.equal(solo.provider, 'builtin'); assert.equal(solo.engineMode, 'builtin-fallback')
  assert.equal(solo.externalSwapDetected, false)
  const listed = await solo.listPresetsDetailed()
  assert.equal(listed.ok, true); assert.deepEqual(listed.presets.map(p => p.id), ['minimal', 'standard'])
  assert.equal(listed.selection, 'builtin'); assert.equal(listed.engineMode, 'builtin-fallback')
  const def = await solo.setSpaceDefaultPreset('minimal')
  assert.equal(def.ok, true); assert.equal(def.liveApplied, true); assert.equal(def.persisted, true)
  assert.deepEqual(f.applied, ['minimal']); assert.deepEqual(f.persisted, ['minimal'])
  solo.dispose()
  // 外置存在但显式选内置
  f.setExternal(true)
  const both = f.install({ selection: 'builtin' })
  assert.equal(both.status, 'conflict'); assert.equal(both.provider, 'builtin'); assert.equal(both.engineMode, 'builtin-fallback')
  assert.equal(both.externalSwapDetected, false, '不让前端误以为外置按钮已由外置插件提供')
  assert.equal(both.externalAlsoDetected, true)
  assert.equal((await both.listPresetsDetailed()).ok, true)
  both.dispose()
})

test('preset 显式 external：启用时交还外置；缺失报 external-missing 绝不回落内置', async (t) => {
  const f = presetFixture(t, { external: false })
  const bridge = f.install({ selection: 'external' })
  assert.equal(bridge.status, 'missing'); assert.equal(bridge.provider, 'external'); assert.equal(bridge.engineMode, 'external-missing')
  assert.equal(bridge.externalSwapDetected, false); assert.equal(bridge.unavailable, true)
  for (const res of [
    await bridge.listPresetsDetailed(), await bridge.getPresetDetail('minimal'), await bridge.readSessionPresetState('s1'),
    await bridge.switchSessionPreset('s1', 'minimal'), await bridge.setSpaceDefaultPreset('minimal'),
  ]) {
    assert.equal(res.ok, false); assert.equal(res.code, 'external-missing'); assert.equal(res.status, 'missing')
  }
  // 探测外置是否启用会走官方 loader 查询（get:loader），但绝不进入内置引擎读取 agentPresets/写默认。
  assert.deepEqual(f.touched.filter(x => /agentPresets|^list$|set-default/.test(x)), [], '外置缺失时不落入内置引擎读取 agentPresets')
  assert.deepEqual(f.applied, []); assert.deepEqual(f.persisted, [])
  bridge.dispose()
  // 外置插件已启用
  f.setExternal(true)
  const ready = f.install({ selection: 'external' })
  assert.equal(ready.status, 'ready'); assert.equal(ready.provider, 'external'); assert.equal(ready.engineMode, 'external-plugin')
  assert.equal(ready.externalSwapDetected, true); assert.equal(ready.unavailable, false)
  const listed = await ready.listPresetsDetailed()
  assert.equal(listed.ok, true); assert.equal(listed.engineMode, 'external-plugin'); assert.equal(listed.externalSwapDetected, true)
  const def = await ready.setSpaceDefaultPreset('minimal')
  assert.equal(def.ok, true); assert.equal(def.persisted, true)
  ready.dispose()
})

test('preset 旧版沿用：缺省/auto/未知在无外置时走 builtin-fallback，有外置时走 external-plugin', async (t) => {
  const f = presetFixture(t, { external: false })
  for (const extra of [{}, { selection: 'auto' }, { selection: 'weird' }]) {
    const legacy = f.install(extra)
    assert.equal(legacy.externalSwapDetected, false)
    assert.equal(legacy.engineMode, 'builtin-fallback')
    assert.equal(legacy.status, 'ready'); assert.equal(legacy.selection, 'auto'); assert.equal(legacy.unavailable, false)
    const listed = await legacy.listPresetsDetailed()
    assert.equal(listed.ok, true); assert.equal(listed.engineMode, 'builtin-fallback')
    legacy.dispose()
  }
  f.setExternal(true)
  const ext = f.install()
  assert.equal(ext.externalSwapDetected, true); assert.equal(ext.engineMode, 'external-plugin'); assert.equal(ext.status, 'ready')
  const listed = await ext.listPresetsDetailed()
  assert.equal(listed.ok, true); assert.equal(listed.externalSwapDetected, true)
  ext.dispose()
})

/* ────────────────────────── 4. 工具门控 tool-gate-bridge ────────────────────────── */

function gateFixture(t, { selection, plugins = [], allowedGroups = ['tool:web_search', 'plugin:*'], seedL3 = false } = {}) {
  const spaceHome = tmp(t, 'next-gate-')
  const rec = { plugins: [...plugins], allowedGroups: allowedGroups === null ? null : [...allowedGroups] }
  const l3StatePath = path.join(spaceHome, 'plugin-data', 'dsh-workspaces', 'l3-state.json')
  if (seedL3) put(l3StatePath, { version: 1, bySession: { s: { hiddenGroups: ['builtin:core'], hiddenTools: ['web_search', 'read_image'] } } })
  const global = ['web_search', 'web_fetch', 'cua_run_code', 'read_image', 'ledger_read']
  const agents = new Map(), bus = new EventEmitter()
  const tools = {
    names(a) {
      const restrictable = new Set([...global, ...(a?.inherited || [])])
      return { restrictable, known: new Set([...restrictable, ...(a?.own || [])]) }
    },
    visible(a) { return new Map([...this.names(a).known].map(name => [name, {}])) },
    getAll(a) { return global.map(name => ({ name })) },
  }
  const services = {
    tools,
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    agentPresets: { composedPreset: () => 'standard' },
  }
  const ctx = { get: k => services[k], on(k, fn) { bus.on(k, fn); return () => bus.off(k, fn) } }
  const opts = { ctx, spaceHome, getSpaceRecord: () => rec }
  if (selection !== undefined) opts.selection = selection
  const gate = installToolGateBridge(opts)
  const view = (a) => gate.buildTriStateView('s', a, { localOnly: true, inventory: { all: new Set(global) } })
  function create(id) {
    const layers = new Set()
    const a = {
      status: 'idle', inherited: global, own: [], layers, external: new Set(),
      session: { id, header: { id } },
      ctx: { tools: { restrict({ deny }) { assert.ok(!deny.includes('run_code')); layers.add(deny); return () => layers.delete(deny) } } },
    }
    agents.set(id, a); bus.emit('agent/created', { agent: a })
    return a
  }
  t.after(() => {
    gate.dispose()
    assert.equal(agents.get('s')?.layers.size ?? 0, 0, 'dispose 必须释放 restrict')
  })
  return { spaceHome, rec, l3StatePath, gate, bus, create, ctx, view }
}

test('gate off：只保留 L2 基础边界；忽略并保留旧 L3 状态文件、不写不刷新', (t) => {
  const f = gateFixture(t, { selection: 'off', plugins: [GATE], seedL3: true })
  const before = fs.readFileSync(f.l3StatePath, 'utf8')
  assert.equal(f.gate.selection, 'off'); assert.equal(f.gate.provider, 'off'); assert.equal(f.gate.status, 'off')
  assert.equal(f.gate.engineMode, 'l2-only'); assert.equal(f.gate.builtinL3Active, false); assert.equal(f.gate.l2Enforced, true)
  assert.equal(f.gate.externalGateDetected, false, '不接管就不声称由外置叠加层接管')
  const a = f.create('s')
  assert.deepEqual(f.gate.getL3ForSession('s'), { hiddenGroups: [], hiddenTools: [], lazyGroups: [], lazyTools: [] })
  const deny = f.gate.computeDenySet('s', a)
  // L2 仍在：builtin:core 只放过 tool:web_search；plugin:* 放过 ledger_read
  assert.deepEqual([...deny].sort(), ['cua_run_code', 'read_image', 'web_fetch'])
  assert.ok(a.layers.size === 1)
  assert.equal(f.gate.setL3ForSession('s', { hiddenTools: ['web_search'] }), null)
  assert.equal(fs.readFileSync(f.l3StatePath, 'utf8'), before, 'off 不得改写已有 L3 状态（更不删除）')
  const v = f.view(a)
  assert.equal(v.engineMode, 'l2-only'); assert.equal(v.status, 'off'); assert.equal(v.builtinL3Active, false)
  const core = v.groups.find(g => g.groupId === 'builtin:core')
  assert.deepEqual(core.l2AllowedTools, ['web_search'])
  assert.deepEqual(core.l3EnabledTools, ['web_search'], '旧 hiddenTools 在 off 下不生效')
  assert.equal(JSON.stringify(v), JSON.stringify(f.view(a)))
})

test('gate off：L2 关闭（allowedGroups=null）时 deny 为空；无 L3 状态文件时也不创建', (t) => {
  const f = gateFixture(t, { selection: 'off', allowedGroups: null })
  const a = f.create('s')
  assert.equal(f.gate.computeDenySet('s', a).size, 0)
  assert.equal(a.layers.size, 0)
  assert.equal(f.gate.setL3ForSession('s', { hiddenGroups: ['builtin:core'] }), null)
  assert.equal(fs.existsSync(f.l3StatePath), false, 'off 不创建 L3 状态文件')
})

test('gate 显式 builtin：内置 L3 生效；与外部插件同在报 conflict；旧 L2 天花板不变', (t) => {
  const f = gateFixture(t, { selection: 'builtin', plugins: [GATE] })
  assert.equal(f.gate.status, 'conflict'); assert.equal(f.gate.provider, 'builtin')
  assert.equal(f.gate.engineMode, 'builtin-l2-l3'); assert.equal(f.gate.externalGateDetected, false)
  assert.equal(f.gate.builtinL3Active, true)
  const a = f.create('s')
  const saved = f.gate.setL3ForSession('s', { hiddenTools: ['web_search'] })
  assert.deepEqual(saved.hiddenTools, ['web_search'])
  const deny = f.gate.computeDenySet('s', a)
  assert.deepEqual([...deny].sort(), ['cua_run_code', 'read_image', 'web_fetch', 'web_search'])
  assert.equal(f.gate.getL3ForSession('s').hiddenTools[0], 'web_search')
  const core = f.view(a).groups.find(g => g.groupId === 'builtin:core')
  assert.deepEqual(core.l2AllowedTools, ['web_search'])
  assert.deepEqual(core.l3EnabledTools, [])
  // 清理：session 的 restrict 由 dispose 释放；文件留在临时目录
})

test('gate 显式 external：缺失报 missing 且绝不启用内置 L3；存在时交给外置叠加层', (t) => {
  const missing = gateFixture(t, { selection: 'external', plugins: [], seedL3: true })
  const before = fs.readFileSync(missing.l3StatePath, 'utf8')
  assert.equal(missing.gate.status, 'missing'); assert.equal(missing.gate.provider, 'external')
  assert.equal(missing.gate.engineMode, 'external-missing'); assert.equal(missing.gate.externalGateDetected, false)
  assert.equal(missing.gate.builtinL3Active, false); assert.equal(missing.gate.l2Enforced, true)
  const a = missing.create('s')
  const deny = missing.gate.computeDenySet('s', a)
  assert.deepEqual([...deny].sort(), ['cua_run_code', 'read_image', 'web_fetch'], '基础 L2 保留，旧内置 L3 不生效')
  assert.equal(missing.gate.setL3ForSession('s', { hiddenTools: ['web_fetch'] }), null)
  assert.equal(fs.readFileSync(missing.l3StatePath, 'utf8'), before)
  const vMissing = missing.view(a)
  assert.equal(vMissing.engineMode, 'external-missing'); assert.equal(vMissing.status, 'missing')
  assert.deepEqual(vMissing.groups.find(g => g.groupId === 'builtin:core').l3EnabledTools, ['web_search'])
  void vMissing
})

test('gate 显式 external 且外置启用：ready，由外置叠加层负责 L3；旧版 auto 仍是双叠加', (t) => {
  const ext = gateFixture(t, { selection: 'external', plugins: [GATE], seedL3: true })
  assert.equal(ext.gate.status, 'ready'); assert.equal(ext.gate.provider, 'external')
  assert.equal(ext.gate.engineMode, 'external-overlay'); assert.equal(ext.gate.externalGateDetected, true)
  assert.equal(ext.gate.builtinL3Active, false)
  const a = ext.create('s')
  const denyExt = ext.gate.computeDenySet('s', a)
  assert.deepEqual([...denyExt].sort(), ['cua_run_code', 'read_image', 'web_fetch'], '内置 L3 让位给外置，不重复裁决')
  assert.equal(ext.gate.setL3ForSession('s', { hiddenTools: ['web_fetch'] }), null)
  const vExt = gateCapabilities(ext.ctx, ext.gate, 's')
  // 旧版 auto：同一份配置、同一份已存 L3 状态 → 双叠加，web_search/read_image 被内置 L3 拒绝
  const legacy = gateFixture(t, { plugins: [GATE], seedL3: true })
  assert.equal(legacy.gate.selection, 'auto'); assert.equal(legacy.gate.status, 'ready'); assert.equal(legacy.gate.provider, 'builtin')
  assert.equal(legacy.gate.engineMode, 'external-overlay'); assert.equal(legacy.gate.externalGateDetected, true)
  assert.equal(legacy.gate.builtinL3Active, true)
  const b = legacy.create('s')
  const denyLegacy = legacy.gate.computeDenySet('s', b)
  assert.deepEqual([...denyLegacy].sort(), ['cua_run_code', 'read_image', 'web_fetch', 'web_search'])
  assert.deepEqual(legacy.gate.getL3ForSession('s').hiddenTools, ['web_search', 'read_image'])
  const vLegacy = legacy.view(b)
  assert.equal(vLegacy.engineMode, 'external-overlay')
  assert.deepEqual(vLegacy.groups.find(g => g.groupId === 'builtin:core').l3EnabledTools, [])
  assert.ok(vExt && vExt.groups)
})

test('gate 旧版沿用：缺省/auto/未知在外置缺席时即 builtin-l2-l3 且 L3 可写可生效', (t) => {
  for (const selection of [undefined, 'auto', 'weird']) {
    const f = gateFixture(t, { ...(selection === undefined ? {} : { selection }), plugins: [] })
    assert.equal(f.gate.selection, 'auto')
    assert.equal(f.gate.status, 'ready'); assert.equal(f.gate.provider, 'builtin')
    assert.equal(f.gate.engineMode, 'builtin-l2-l3'); assert.equal(f.gate.externalGateDetected, false)
    assert.equal(f.gate.builtinL3Active, true)
    const a = f.create('s')
    f.gate.setL3ForSession('s', { hiddenTools: ['web_search'] })
    assert.ok(f.gate.computeDenySet('s', a).has('web_search'))
    f.gate.dispose()
  }
})
