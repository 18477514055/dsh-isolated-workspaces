// node --test tests/hall-next-main.mjs
// task-72 主端增强启停：全部使用临时目录与内存假宿主；不访问真实档案、不启动真实 Host、不联网。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { newPolicy, policyOf } from '../lib/instance-policy.js'
import { installMainEnhancements } from '../lib/main-enhancements.js'

const EXTERNALS = ['dsh-int-tool-visibility-gate', 'dsh-ledger-memory', 'dsh-session-hub', 'dsh-agent-preset-swap']

function tmp(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix)))
  t.after(() => safeRemoveDir(dir))
  return dir
}
function put(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
function filesIn(dir) {
  const out = []
  const walk = d => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name)
      if (ent.isSymbolicLink()) out.push(`L:${path.relative(dir, full)}`)
      else if (ent.isDirectory()) walk(full)
      else out.push(path.relative(dir, full).split(path.sep).join('/'))
    }
  }
  walk(dir)
  return out.sort()
}
async function waitFor(predicate, timeout = 8000) {
  const started = Date.now()
  for (;;) {
    if (await predicate()) return
    if (Date.now() - started > timeout) throw Error('waitFor timeout')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

class FakeCtx {
  constructor() {
    this.services = new Map()
    this.listeners = new Map()
    this.logger = { warn() {}, info() {}, debug() {}, error() {} }
    this.pluginCalls = 0
    this.fiberDisposed = 0
    this.toolRegisters = []
    this.loaderGets = 0
    this.loader = null
    this.restrictCalls = []
    const ctx = this
    this.tools = {
      visible: () => ['read', 'write', 'pwsh', 'apply_patch', 'mcp__server__tool'],
      names: () => ({
        known: ['read', 'write', 'pwsh', 'apply_patch', 'mcp__server__tool'],
        restrictable: ['read', 'write', 'pwsh', 'apply_patch', 'mcp__server__tool'],
      }),
      getAll: () => ['read', 'write', 'pwsh', 'apply_patch', 'mcp__server__tool'],
      register: tool => { ctx.toolRegisters.push(tool?.name || 'unnamed'); return () => {} },
      restrict: patch => { ctx.restrictCalls.push(patch); return () => {} },
    }
    this.services.set('tools', this.tools)
  }
  get(name) {
    if (name === 'loader') { this.loaderGets++; return this.loader }
    return this.services.get(name) ?? null
  }
  provide(name, value) { this.services.set(name, value) }
  on(event, fn) {
    const set = this.listeners.get(event) ?? new Set()
    this.listeners.set(event, set)
    set.add(fn)
    return () => { set.delete(fn); if (!set.size) this.listeners.delete(event) }
  }
  emit(event, payload) { for (const fn of [...(this.listeners.get(event) ?? [])]) fn(payload) }
  inject() { return () => {} }
  plugin() {
    this.pluginCalls++
    const fiber = { state: 2, uid: this.pluginCalls }
    fiber.dispose = async () => { this.fiberDisposed++; fiber.uid = null; fiber.state = 4 }
    // Never resolve with the fiber itself: it is thenable and would recurse.
    fiber.then = (ok, no) => Promise.resolve().then(() => ok?.(undefined), no)
    fiber.catch = () => fiber
    return fiber
  }
}

function fixture(t, { legacy = false, features = {}, extra = {} } = {}) {
  const root = tmp(t, 'next-main-')
  const mainHome = path.join(root, 'home')
  const project = path.join(root, 'project')
  fs.mkdirSync(mainHome, { recursive: true })
  fs.mkdirSync(project, { recursive: true })
  const rec = { id: 'main', name: 'Main', primaryDir: project, extraDirs: [], context: {}, ...extra }
  if (!legacy) rec.instancePolicy = newPolicy({ features })
  const ctx = new FakeCtx()
  const calls = { roleDispose: 0, engineDispose: 0, studioDispose: 0, studioDispatch: 0 }
  const roles = {
    prompt(id, terms) { return `ROLE-BODY:${id}:${terms}` },
    dispatch() { return { ok: true } },
    dispose() { calls.roleDispose++ },
  }
  const studio = {
    dispatch() { calls.studioDispatch++; return { ok: true } },
    status: () => ({ active: true, loaded: [] }),
    dispose() { calls.studioDispose++ },
  }
  const contextEngine = { isContextEnabled: () => policyOf(rec).features.context === true, dispose() { calls.engineDispose++ } }
  const install = (override = {}) => installMainEnhancements({
    ctx, mainHome, registry: {}, installAnchor: path.join(root, 'anchor'), roles, studio, contextEngine,
    getRecord: () => rec, ...override,
  })
  return { root, mainHome, project, rec, ctx, roles, studio, contextEngine, calls, install }
}
function setFeatures(rec, features) { rec.instancePolicy = newPolicy({ features }) }

test('legacy main record（无 instancePolicy）：不挂任何增强、不探测、不写文件、dispose 安全', async t => {
  const f = fixture(t, { legacy: true })
  f.ctx.loader = { entries: () => EXTERNALS.map(name => ({ options: { name } })) }
  const origPrompt = f.roles.prompt
  const enh = f.install()
  const st = enh.status()
  assert.equal(st.legacy, true)
  assert.equal(st.ok, true)
  assert.equal(st.mode, 'main')
  assert.equal(st.applied, null)
  for (const key of ['gate', 'ledger', 'hub', 'preset']) {
    assert.equal(st[key].attached, false, key)
    assert.equal(st[key].status, 'legacy', key)
    assert.equal(st.installed[key], false, key)
    assert.equal(enh.handles[key], null, key)
  }
  assert.equal(st.installed.roles, undefined)
  assert.equal(st.roles.status, 'legacy')
  assert.equal(f.ctx.pluginCalls, 0)
  assert.equal(f.ctx.loaderGets, 0, '旧版不得探测外置插件')
  assert.equal(f.ctx.listeners.size, 0)
  assert.deepEqual(filesIn(f.root), [], '安装不得创建任何文件')
  assert.equal(f.roles.prompt, origPrompt, '旧版不得改写 roles.prompt')
  assert.equal(enh.rolePrompt('s', 'x'), '')
  await enh.dispose()
  await enh.dispose()
  assert.equal(enh.status().disposed, true)
  assert.equal(f.calls.roleDispose + f.calls.engineDispose + f.calls.studioDispose + f.calls.studioDispatch, 0)
  assert.equal(f.roles.prompt('s', 'x'), 'ROLE-BODY:s:x')
})

test('非旧版全 off：不挂任何桥、不探测外置、角色投影被关闭、无文件写入', async t => {
  const f = fixture(t, { features: {} })
  f.ctx.loader = { entries: () => EXTERNALS.map(name => ({ options: { name } })) }
  const origPrompt = f.roles.prompt
  const enh = f.install()
  const st = enh.status()
  assert.equal(st.legacy, false)
  assert.equal(st.features.guide, true)
  for (const key of ['context', 'roles', 'knowledge', 'flows', 'preferences']) assert.equal(st.features[key], false, key)
  for (const key of ['gate', 'ledger', 'hub', 'preset']) {
    assert.equal(st[key].selection, 'off', key)
    assert.equal(st[key].provider, 'off', key)
    assert.equal(st[key].status, 'off', key)
    assert.equal(st[key].attached, false, key)
    assert.equal(enh.handles[key], null, key)
  }
  assert.equal(st.installed.gate + st.installed.ledger + st.installed.hub + st.installed.preset, 0)
  assert.equal(f.ctx.loaderGets, 0, 'off 不得探测外置')
  assert.equal(f.ctx.pluginCalls, 0)
  assert.equal(f.ctx.listeners.size, 0)
  assert.equal(f.ctx.toolRegisters.length, 0)
  assert.deepEqual(filesIn(f.root), [])
  assert.equal(st.context.engine, true)
  assert.equal(st.context.enabled, false)
  assert.equal(st.context.readOnly, true)
  assert.equal(st.context.status, 'read-only')
  assert.equal(st.roles.enabled, false)
  assert.equal(st.roles.status, 'off')
  assert.equal(st.roles.promptGated, true)
  assert.equal(st.preferences.available, true)
  assert.equal(st.guide.status, 'on')
  assert.equal(enh.rolePrompt('s', 'x'), '')
  assert.equal(f.roles.prompt('s', 'x'), '', '角色关闭时 prompt 守卫返回空')
  await enh.dispose()
  assert.equal(f.roles.prompt, origPrompt, 'dispose 还原 prompt')
  assert.equal(f.calls.roleDispose + f.calls.engineDispose + f.calls.studioDispose, 0, '提供者生命周期归 lead')
})

test('显式 builtin 且外置已启用（desktop bundle）：如实 conflict，不重复挂载、不写文件', async t => {
  const f = fixture(t, { features: { gate: 'builtin', ledger: 'builtin', hub: 'builtin', preset: 'builtin', context: true, roles: true } })
  put(path.join(f.mainHome, 'profiles', 'desktop', 'package.json'), { dsh: { profile: { bundles: EXTERNALS } } })
  const before = filesIn(f.root)
  const prevHome = process.env.DSH_HOME
  const envHome = tmp(t, 'next-main-env-')
  process.env.DSH_HOME = envHome
  try {
    const enh = f.install()
    await new Promise(resolve => setTimeout(resolve, 60))
    const st = enh.status()
    for (const key of ['gate', 'ledger', 'hub', 'preset']) {
      assert.equal(st[key].selection, 'builtin', key)
      assert.equal(st[key].provider, 'builtin', key)
      assert.equal(st[key].status, 'conflict', key)
      assert.equal(st[key].attached, false, key)
      assert.equal(st[key].externalAlsoInstalled, true, key)
      assert.equal(enh.handles[key], null, key)
    }
    assert.equal(f.ctx.pluginCalls, 0, '不得启动内置 hub')
    assert.equal(f.ctx.listeners.size, 0, '不得安装 gate 钩子')
    assert.equal(f.ctx.toolRegisters.length, 0, '不得挂载内置台账工具')
    assert.deepEqual(filesIn(f.root), before, '冲突时应零写入')
    assert.deepEqual(filesIn(envHome), [])
    assert.equal(process.env.DSH_HOME, envHome, 'DSH_HOME 必须还原')
    assert.equal(st.context.enabled, true)
    assert.equal(st.context.status, 'active')
    assert.equal(st.roles.enabled, true)
    assert.equal(st.roles.status, 'ready')
    assert.equal(enh.rolePrompt('s', 'x'), 'ROLE-BODY:s:x')
    await enh.dispose()
    assert.equal(st.needsReload, false)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
})

test('loader 活跃行同样判定外置冲突；禁用行覆盖 bundle 后 builtin 可挂', async t => {
  // 1) loader 活跃 → conflict
  const f1 = fixture(t, { features: { gate: 'builtin', ledger: 'builtin', hub: 'builtin', preset: 'builtin' } })
  f1.ctx.loader = { entries: () => EXTERNALS.map(name => ({ options: { name }, fiber: { uid: 7, state: 2 } })) }
  const e1 = f1.install()
  await new Promise(resolve => setTimeout(resolve, 40))
  for (const key of ['gate', 'ledger', 'hub', 'preset']) {
    assert.equal(e1.status()[key].status, 'conflict', key)
    assert.equal(e1.status()[key].attached, false, key)
  }
  assert.equal(f1.ctx.pluginCalls, 0)
  assert.equal(f1.ctx.loaderGets, 1, '同一次安装只探测一次')
  await e1.dispose()

  // 2) bundle 列了外置，但 loader 行被禁用 → 视为无外置，显式 builtin 挂载 preset
  const f2 = fixture(t, { features: { preset: 'builtin' } })
  put(path.join(f2.mainHome, 'profiles', 'desktop', 'package.json'), { dsh: { profile: { bundles: ['dsh-agent-preset-swap'] } } })
  f2.ctx.loader = { entries: () => [{ options: { name: 'dsh-agent-preset-swap' }, disabled: true }] }
  const e2 = f2.install()
  const st2 = e2.status()
  assert.equal(st2.preset.provider, 'builtin')
  assert.equal(st2.preset.status, 'ready')
  assert.equal(st2.preset.attached, true)
  assert.ok(e2.handles.preset)
  await e2.dispose()
})

test('auto 优先后外置、external 缺失不回落：均不挂内置', async t => {
  const loaderEntries = EXTERNALS.map(name => ({ options: { name }, fiber: { uid: 3, state: 2 } }))

  // auto + 外置存在
  const fa = fixture(t, { features: { gate: 'auto', ledger: 'auto', hub: 'auto', preset: 'auto' } })
  fa.ctx.loader = { entries: () => loaderEntries }
  const ea = fa.install()
  await new Promise(resolve => setTimeout(resolve, 40))
  for (const key of ['gate', 'ledger', 'hub', 'preset']) {
    assert.equal(ea.status()[key].selection, 'auto', key)
    assert.equal(ea.status()[key].provider, 'external', key)
    assert.equal(ea.status()[key].status, 'ready', key)
    assert.equal(ea.status()[key].attached, false, key)
  }
  assert.equal(fa.ctx.pluginCalls, 0)
  assert.equal(fa.ctx.listeners.size, 0)
  await ea.dispose()

  // external + 缺失
  const fm = fixture(t, { features: { gate: 'external', ledger: 'external', hub: 'external', preset: 'external' } })
  const em = fm.install()
  await new Promise(resolve => setTimeout(resolve, 40))
  for (const key of ['gate', 'ledger', 'hub', 'preset']) {
    assert.equal(em.status()[key].provider, 'external', key)
    assert.equal(em.status()[key].status, 'missing', key)
    assert.equal(em.status()[key].attached, false, key)
    assert.equal(em.handles[key], null, key)
  }
  assert.equal(fm.ctx.pluginCalls, 0)
  assert.equal(fm.ctx.toolRegisters.length, 0)
  assert.deepEqual(filesIn(fm.project), [])
  await em.dispose()

  // external + 存在
  const fr = fixture(t, { features: { gate: 'external', ledger: 'external', hub: 'external', preset: 'external' } })
  fr.ctx.loader = { entries: () => loaderEntries }
  const er = fr.install()
  for (const key of ['gate', 'ledger', 'hub', 'preset']) {
    assert.equal(er.status()[key].status, 'ready', key)
    assert.equal(er.status()[key].attached, false, key)
  }
  await er.dispose()
})

test('无外置时显式 builtin 挂 gate/hub/preset：官方工具边界不被窄化，dispose 全释放', async t => {
  const f = fixture(t, { features: { gate: 'builtin', hub: 'builtin', preset: 'builtin' } })
  // 即使主端记录被塞入空间白名单字段，也不得传给门控桥（main 没有 L2 白名单）。
  f.rec.allowedGroups = []
  f.rec.allowedLocalTools = ['pwsh']
  const enh = f.install()
  await enh.handles.hub.ready
  const st = enh.status()

  assert.equal(st.gate.attached, true)
  assert.equal(st.gate.provider, 'builtin')
  assert.equal(st.gate.status, 'ready')
  assert.equal(st.gate.selection, 'builtin')
  assert.equal(st.gate.engineMode, 'builtin-l2-l3')
  assert.ok(f.ctx.listeners.size > 0, 'gate 应挂事件钩子')

  const restricted = []
  const agent = {
    status: 'idle',
    session: { header: { id: 's-main' } },
    ctx: { get: name => name === 'tools' ? { restrict: patch => { restricted.push(patch); return () => {} } } : null },
  }
  f.ctx.emit('agent/created', { agent })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(restricted, [], '空 L3 + 无空间白名单不得 restrict 官方工具')
  assert.equal(enh.handles.gate.computeDenySet('s-main', agent).size, 0)

  assert.equal(st.hub.attached, true)
  assert.equal(st.hub.mode, 'builtin')
  assert.equal(st.hub.provider, 'builtin')
  assert.equal(st.hub.status, 'ready')
  assert.equal(f.ctx.pluginCalls, 1)

  assert.equal(st.preset.attached, true)
  assert.equal(st.preset.provider, 'builtin')
  assert.equal(st.preset.status, 'ready')
  assert.equal(typeof enh.handles.preset.switchSessionPreset, 'function')
  assert.equal(typeof enh.handles.preset.setSpaceDefaultPreset, 'function')
  assert.equal(st.guide.attached, false)

  assert.deepEqual(filesIn(f.mainHome), [], 'gate/hub/preset 安装不得写主端文件')
  assert.deepEqual(filesIn(f.project), [], '主端不得把 cwd/项目当业务根写文件')

  await enh.dispose()
  assert.equal(f.ctx.fiberDisposed, 1, '内置 hub fiber 必须释放')
  assert.equal(f.ctx.listeners.size, 0, 'gate 钩子必须卸载')
  const after = enh.status()
  assert.equal(after.disposed, true)
  assert.equal(after.installed.gate + after.installed.hub + after.installed.preset, 0)
  await enh.dispose()
  assert.equal(f.ctx.fiberDisposed, 1, '重复 dispose 幂等')
})

test('无外置时显式 builtin 挂内置台账：不按 autoInit/primaryDir/cwd 创建项目台账', async t => {
  const f = fixture(t, { features: { ledger: 'builtin' } })
  f.rec.ledger = { autoInit: true, mode: 'shared-primary' } // 恶意/遗留字段必须被忽略
  const prevHome = process.env.DSH_HOME
  const envHome = tmp(t, 'next-main-env-')
  process.env.DSH_HOME = envHome
  try {
    const enh = f.install()
    await waitFor(() => enh.status().ledger.status !== 'pending')
    const st = enh.status()
    assert.equal(st.ledger.attached, true)
    assert.equal(st.ledger.provider, 'builtin')
    assert.equal(st.ledger.status, 'ready')
    assert.equal(st.ledger.mode, 'builtin-vendor')
    assert.ok(st.ledger.vendorVersion)
    assert.equal(st.ledger.externalAlsoInstalled, false)
    assert.ok(f.ctx.toolRegisters.length > 0, '内置台账应注册工具')
    assert.ok(f.ctx.listeners.size > 0, '内置台账应挂载钩子')

    assert.deepEqual(filesIn(f.project), [], '主端台账不得在项目/工作目录落盘')
    for (const name of ['.dsh-ledger.json', '.ledger-memory.json', 'LEDGER.md', 'JOURNAL.md']) {
      assert.equal(fs.existsSync(path.join(f.project, name)), false, name)
      assert.equal(fs.existsSync(path.join(f.mainHome, name)), false, `mainHome/${name}`)
      assert.equal(fs.existsSync(path.join(process.cwd(), name)), false, `cwd/${name}`)
    }
    assert.equal(process.env.DSH_HOME, envHome, '挂载结束后还原 DSH_HOME')
    assert.deepEqual(filesIn(envHome), [], '不得写入外部 DSH_HOME')
    // 能力清单等运行数据只允许落在 mainHome/plugin-data 之下。
    for (const rel of filesIn(f.mainHome)) assert.ok(rel.startsWith('plugin-data/'), `unexpected mainHome write: ${rel}`)

    await enh.dispose()
    assert.equal(enh.status().ledger.attached, false)
    assert.equal(enh.status().installed.ledger, false)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
})

test('context/roles/preferences/knowledge/flows 状态如实、热开关守卫生效、提供者不被 dispose', async t => {
  const f = fixture(t, { features: { context: true, roles: true, preferences: true, knowledge: true, flows: true, guide: true } })
  const origPrompt = f.roles.prompt
  const enh = f.install()
  let st = enh.status()
  assert.equal(st.legacy, false)
  assert.equal(st.features.guide, true)
  assert.equal(st.context.enabled, true)
  assert.equal(st.context.readOnly, false)
  assert.equal(st.context.status, 'active')
  assert.equal(st.context.attached, true)
  assert.equal(st.roles.enabled, true)
  assert.equal(st.roles.attached, true)
  assert.equal(st.roles.status, 'ready')
  assert.equal(st.roles.promptGated, true)
  assert.equal(st.preferences.enabled, true)
  assert.equal(st.preferences.status, 'enabled')
  assert.equal(st.preferences.available, true)
  assert.equal(st.knowledge.enabled, true)
  assert.equal(st.flows.enabled, true)
  assert.equal(st.workbench.provided, true)
  assert.equal(st.workbench.enabled, true)
  assert.equal(st.needsReload, false)
  assert.equal(typeof enh.handles.preset, 'object') // null
  assert.equal(enh.handles.preset, null)
  assert.equal(enh.rolePrompt('s1', 'hi'), 'ROLE-BODY:s1:hi')
  assert.equal(f.roles.prompt('s1', 'hi'), 'ROLE-BODY:s1:hi')

  // 热切：保存新策略后无需重装，roles/context 立即按新值守卫；桥接选择变化标 needsReload。
  f.rec.instancePolicy = newPolicy({ features: { context: false, roles: false, preferences: false, knowledge: false, flows: false, guide: false } })
  st = enh.status()
  assert.equal(st.needsReload, true)
  assert.equal(st.context.enabled, false)
  assert.equal(st.context.readOnly, true)
  assert.equal(st.context.status, 'read-only')
  assert.equal(st.roles.enabled, false)
  assert.equal(st.roles.attached, false)
  assert.equal(st.roles.status, 'off')
  assert.equal(st.preferences.enabled, false)
  assert.equal(st.guide.status, 'off')
  assert.equal(enh.rolePrompt('s1', 'hi'), '')
  assert.equal(f.roles.prompt('s1', 'hi'), '')

  setFeatures(f.rec, { context: false, roles: true, knowledge: true })
  st = enh.status()
  assert.equal(st.context.enabled, false)
  assert.equal(st.roles.enabled, true)
  assert.equal(st.roles.attached, true)
  assert.equal(enh.rolePrompt('s1', 'hi'), 'ROLE-BODY:s1:hi')
  assert.equal(st.needsReload, true, 'roles 等变化仍标记需重载（工作台侧）')
  assert.equal(st.guide.attached, false)

  await enh.dispose()
  assert.equal(f.roles.prompt, origPrompt)
  assert.equal(f.calls.roleDispose + f.calls.engineDispose + f.calls.studioDispose + f.calls.studioDispatch, 0)
  assert.equal(f.contextEngine.isContextEnabled(), false, 'contextEngine 归 lead 所有，不被本模块销毁')
  assert.equal(f.roles.prompt('s1', 'hi'), 'ROLE-BODY:s1:hi')
})

test('无 getRecord 时从 main-instance.json 读取；非法选择值回落 off；错误记录只读且不挂载', async t => {
  const f = fixture(t, { legacy: true })
  // 临时主档案：只写主端插件数据目录下的配方，不触碰真实档案。
  put(path.join(f.mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'main-instance.json'), {
    instancePolicy: newPolicy({ features: { gate: 'on', ledger: 'weird', hub: 1, preset: null, roles: true, preferences: true } }),
    context: {},
  })
  const enh = installMainEnhancements({ ctx: f.ctx, mainHome: f.mainHome, registry: {}, installAnchor: '', roles: f.roles, studio: f.studio, contextEngine: f.contextEngine })
  const st = enh.status()
  assert.equal(st.legacy, false)
  for (const key of ['gate', 'ledger', 'hub', 'preset']) {
    assert.equal(st.features[key], 'off', key)
    assert.equal(st[key].status, 'off', key)
    assert.equal(st[key].attached, false, key)
  }
  assert.equal(f.ctx.pluginCalls, 0)
  assert.equal(f.ctx.loaderGets, 0)
  assert.equal(st.roles.enabled, true)
  assert.equal(st.roles.attached, true)
  assert.equal(st.preferences.enabled, true)
  await enh.dispose()

  // getRecord 抛错：不挂载任何东西，status 如实报告错误。
  const f2 = fixture(t, { features: { gate: 'builtin', roles: true } })
  const e2 = f2.install({ getRecord: () => { throw Error('read failed') } })
  const s2 = e2.status()
  assert.equal(s2.legacy, true)
  assert.equal(s2.readFailed, true)
  assert.ok(s2.errors.some(e => e.feature === 'record'))
  assert.equal(s2.gate.attached, false)
  assert.equal(f2.ctx.pluginCalls, 0)
  await e2.dispose()
})
