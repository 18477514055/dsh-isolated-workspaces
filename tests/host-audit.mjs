// node tests/host-audit.mjs — 仅临时目录、内存路由；不监听端口、不拉起 DSH。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { apply, name } from '../lib/index.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { WORKSPACE_MANAGEMENT_TOOLS } from '../lib/workspace-skill.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { scanWorkspaceEvents, resolveWorkspaceEvent } from '../lib/events-center.js'
import { SpaceHostManager } from '../lib/host-manager.js'

function fixture(t) {
  const temp = fs.realpathSync.native(os.tmpdir())
  const root = fs.mkdtempSync(path.join(temp, 'dsh-host-audit-'))
  const disposers = []
  t.after(() => {
    for (const dispose of disposers.reverse()) dispose()
    assert.equal(path.dirname(root), temp)
    assert.match(path.basename(root), /^dsh-host-audit-[a-z0-9]+$/i)
    safeRemoveDir(root)
  })
  const dirs = ['primary', 'extra1', 'extra2', 'relocated'].map(item => {
    const dir = path.join(root, item)
    fs.mkdirSync(dir)
    // 与 lib/paths.js canonicalizeDirectory 的 fs.realpathSync.native 保持同一口径：
    // GitHub Windows runner 的临时目录同时存在 8.3 短名（RUNNER~1）与长名，非 native 版本会返回短名。
    return fs.realpathSync.native(dir)
  })
  const mainHome = path.join(root, 'main')
  const registry = new WorkspaceRegistry({ mainHome })
  const space = registry.create({
    name: 'test', primaryDir: dirs[0], models: { defaultParams: { temperature: 0.4 } },
    env: { A: '1', B: '2' }, ledger: { autoInit: false }, plugins: ['dsh-ledger-memory'],
  })
  const id = space.id
  function mount(mode, tools) {
    const routes = new Map()
    const ctx = {
      tools,
      profileContext: { home: mainHome },
      get(key) { return this[key] },
      provide(key, value) { this[key] = value },
      webServer: { register({ path, handler }) { routes.set(path, handler) } },
    }
    const dispose = apply(ctx, {
      mode, mainHome, spaceHome: resolveSpaceHome(mainHome, id), spaceId: id,
      primaryDir: space.primaryDir, extraDirs: [], spaceName: space.name,
      installAnchor: path.join(root, 'mock', 'package.json'),
    })
    disposers.push(dispose)
    async function call(route, body, expectedStatus = 200, headers={}) {
      const proxy = route === '/reload-self'
      const prefix = `/${name}` + (proxy ? '/mcp-proxy' : '')
      const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
      req.url = prefix + route
      req.method = body ? 'POST' : 'GET'
      req.socket = { remoteAddress: '127.0.0.1' }
      req.headers = { 'x-workspace-id': id, 'x-workspace-token': 'fixture', 'content-type':'application/json', ...headers }
      let result, status
      await routes.get(prefix)(req, {
        writeHead(code) { status = code }, end(raw) { result = JSON.parse(raw) },
      })
      assert.equal(status, expectedStatus, result?.error)
      assert.equal(result?.ok, expectedStatus === 200)
      return result
    }
    return { call, ctx, manager: ctx.workspacesManager?.hostManager }
  }
  return { id, dirs, registry, mount }
}

test('空间 Host 注入在线服务，八个管理工具与共享主端隔离', t => {
  const { mount } = fixture(t)
  const names = new Set()
  const tools = { register(spec) { names.add(spec.name); return ()=>names.delete(spec.name) } }
  mount('main',tools)
  assert.ok(!names.has('workspace_online_extensions'))
  mount('space',tools)
  assert.ok(names.has('workspace_online_extensions'))
  for (const key of WORKSPACE_MANAGEMENT_TOOLS) assert.ok(names.has(key),key)
})

test('活动探测覆盖第零序号回合、会话任务及重复的无主任务', async t => {
  const { ctx, call } = fixture(t).mount('space')
  ctx.agents = { list: () => [{ id: 'a', session: {} }, { id: 'b', session: {} }], turnBoundaryOf: () => ({ openTurnStartSeq: 0 }) }
  ctx.jobs = { list: id => [{ id: 'global', status: 'running' }, { id, status: id === 'b' ? 'stopping' : 'completed' }] }
  const data = await call('/activity')
  assert.equal(data.activeTurns, 2)
  assert.deepEqual(data.activeJobs.map(j => j.id), ['global', 'b'])
  assert.equal(data.busy, true)
})

test('延迟关闭复查新任务，重开后迟到的探测不得终止进程', async t => {
  const { id, mount } = fixture(t)
  const { manager } = mount('main')
  const inst = { spaceId: id, state: 'running', safeMode: false, busy: false }
  manager.instances.set(id, inst)
  manager.keepAliveMs = 10
  let stops = 0, probes = 0
  manager.stop = async () => { stops++ }
  function deferred() {
    const d = {}
    d.promise = new Promise((resolve, reject) => Object.assign(d, { resolve, reject }))
    return d
  }
  const pending = deferred()
  const started = deferred()
  manager.inspectSpaceActivity = async () => {
    if (++probes === 3) { started.resolve(); return pending.promise }
    return { hasBlockingWork: probes === 2 }
  }
  const timeout = setTimeout(() => started.reject(new Error('缺少二次复查')), 1500)
  t.after(() => { clearTimeout(timeout); clearTimeout(inst.keepAliveTimer); manager.instances.clear() })
  await manager.closeTab(id)
  await started.promise
  await manager.start(id)
  pending.resolve({ hasBlockingWork: false })
  await tick()
  assert.equal(stops, 0)
  assert.equal(inst.state, 'running')
})

test('忙碌时禁止通过重载、模式切换、归档或删除间接停机', async t => {
  const { id, mount, registry } = fixture(t)
  const { manager, call } = mount('main')
  manager.instances.set(id, { state: 'running', busy: true, safeMode: false })
  await assert.rejects(manager.reload(id), /空闲/)
  await assert.rejects(manager.start(id, { safeMode: true }), /空闲/)
  await call('/spaces/archive', { id, archived: true }, 500)
  await call('/spaces/delete', { id }, 500)
  assert.equal(registry.get(id).archived, false)
  assert.equal(manager.getStatus(id).state, 'running')
})

test('上下文重置要求明确作用域与有效对话 ID', async t => {
  const { mount } = fixture(t)
  const { call } = mount('space')
  for (const body of [{}, { scope: 'all' }, { scope: 'session' }, { scope: 'session', sessionId: 1 }, { scope: 'session', sessionId: '  ' }]) {
    await call('/context/reset', body, 400)
  }
  await call('/context/reset', { scope: 'session', sessionId: 'test' })
  await call('/context/reset', { scope: 'space' })
})

test('轻量轮询只返回标识和运行态，不统计磁盘或校验目录', async t => {
  const { id, mount } = fixture(t)
  const { call, manager } = mount('main')
  manager.registry.measureSpaceDisk = manager.registry.checkDirectories = () => assert.fail('触发了全量扫描')
  const { spaces } = await call('/spaces?runtime=1')
  assert.deepEqual(spaces, [{ id, name: 'test', archived: false, runtime: manager.getStatus(id) }])
})

test('保存白名单保留模型参数，显式清空仍然生效', async t => {
  const { id, registry, mount } = fixture(t)
  const { call } = mount('space')
  const models = { allowed: ['a/b'], defaultModel: 'a/b', allowSubagentOtherModels: false, subagentAllowedModels: [] }
  await call('/space-settings',{patch:{models}},403,{'sec-fetch-site':'cross-site'})
  await call('/space-settings',{patch:{models}},403,{'content-type':'text/plain'})
  const saved = await call('/space-settings', { patch: { models } })
  assert.equal(saved.needsReload, false)
  assert.deepEqual(registry.get(id).models.defaultParams, { temperature: 0.4 })
  const cleared = registry.update(id, { models: { defaultParams: {} } })
  assert.deepEqual(cleared.models, { ...models, defaultParams: {} })
})

test('连续追加目录不丢项；待重载差异跨保存保留，恢复启动值后消失', async t => {
  const { dirs, mount } = fixture(t)
  const { call } = mount('space')
  const save = patch => call('/space-settings', { patch })
  assert.equal((await save({ env: { B: '2', A: '1' } })).needsReload, false)
  for (const dir of dirs.slice(1, 3)) {
    const info = await call('/space-info')
    const saved = await save({ extraDirs: info.extraDirs.concat(dir) })
    assert.deepEqual(saved.reloadReasons, ['extraDirs'])
  }
  assert.deepEqual((await call('/space-info')).extraDirs, dirs.slice(1, 3))
  assert.equal((await save({ extraDirs: [] })).needsReload, false)
  assert.deepEqual((await save({ env: {} })).reloadReasons, ['env'])
  assert.equal((await save({ name: 'renamed' })).needsReload, true)
  const info = await call('/space-info')
  assert.equal(info.spaceName, 'renamed')
  assert.deepEqual(info.reloadReasons, ['env'])
  assert.equal((await save({ env: { A: '1', B: '2' } })).needsReload, false)
})

test('大厅迁移提示区分运行与停止，子空间同步读取新主目录', async t => {
  const { id, dirs, mount } = fixture(t)
  const { call, manager } = mount('main')
  const child = mount('space')
  assert.equal((await call('/spaces/update', { id, patch: { env: {} } })).needsReload, false)
  manager.instances.set(id, { state: 'keepalive', stderrTail: [] })
  const moved = await call('/spaces/relocate', { id, relocation: { primaryDir: dirs[3] } })
  assert.deepEqual(moved.reloadReasons, ['primaryDir'])
  const info = await child.call('/space-info')
  assert.equal(info.primaryDir, dirs[3])
  assert.deepEqual(info.reloadReasons, ['primaryDir', 'env'])
})

test('大厅和代理重载继承停止前的模式，显式 true/false 均可覆盖', async t => {
  const { id, mount } = fixture(t)
  const { call, manager } = mount('main')
  const started = []
  manager.stop = async sid => manager.instances.delete(sid)
  manager.start = async (sid, opts) => {
    started.push(opts)
    manager.instances.set(sid, { safeMode: opts.safeMode, mcpProxyToken: 'fixture', stderrTail: [] })
    return opts
  }
  for (const [body, expected] of [[{ id }, false], [{ id, safeMode: true }, true], [{ id }, true], [{ id, safeMode: false }, false], [{ id, safeMode: true }, true]]) {
    const { runtime } = await call('/spaces/reload', body)
    assert.deepEqual(runtime, { safeMode: expected, regenerate: true })
  }
  await call('/reload-self', {})
  await tick()
  assert.equal(started.length, 6)
  assert.equal(started.at(-1).safeMode, true)
})

// ── 伪子进程夹具：不真正拉起 DSH，只验证 SpaceHostManager 的启动/停止/超时/重载状态机 ──
function fakeChild() {
  const child = new EventEmitter()
  child.exitCode = null
  child.signalCode = null
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kills = []
  child.kill = (sig) => {
    child.kills.push(sig)
    if (sig === 'SIGTERM') {
      // 模拟 DSH 子进程忽略/不响应 SIGTERM（Windows 常见），需要管理器升级为强杀
      return true
    }
    child.exitCode = 1
    child.signalCode = sig
    child.emit('exit', 1, sig)
    return true
  }
  return child
}

function hostFixture(t, opts = {}) {
  const { id, registry } = fixture(t)
  const hm = new SpaceHostManager({ registry, keepAliveMs: 0, bootTimeoutMs: opts.bootTimeoutMs ?? 60 })
  hm.install = { executablePath: process.execPath, dshBinPath: import.meta.filename, installAnchor: null, runtimeBinDir: null }
  const children = []
  hm.spawnChild = () => { const c = fakeChild(); children.push(c); return c }
  hm.inspectSpaceActivity = async () => ({ unknown: false, busy: false, activeTurns: 0, activeJobs: [], scheduledTasks: [], hasBlockingWork: false })
  t.after(() => hm.instances.clear())
  return { id, registry, hm, children }
}

test('正常就绪：带尾随换行与末尾无换行两种输出都能识别；停止走 SIGTERM→等待 exit；重载可成功拉起新实例', async t => {
  const { id, hm, children } = hostFixture(t)
  // 场景 A：就绪行是 stdout 末尾且没有尾随换行/空格（旧正则会漏配 → 30s 后 SIGKILL 并误报「意外退出」）
  const p1 = hm.start(id, { regenerate: false })
  const c1 = children[0]
  c1.stdout.emit('data', Buffer.from('boot log...\ndsh web: http://127.0.0.1:61681/?token=abc123'))
  const st = await p1
  assert.equal(st.state, 'running')
  assert.equal(st.port, 61681)
  assert.equal(st.origin, 'http://127.0.0.1:61681')
  // 停止：模拟子进程收到 SIGTERM 后正常退出
  c1.kill = (sig) => { c1.kills.push(sig); c1.exitCode = 0; c1.signalCode = null; setImmediate(() => c1.emit('exit', 0, null)); return true }
  const r = await hm.stop(id, { force: false })
  assert.deepEqual(r, { ok: true, state: 'stopped' })
  assert.deepEqual(c1.kills, ['SIGTERM'])
  assert.equal(hm.getStatus(id).state, 'stopped')
})

test('重载：停止旧实例（SIGTERM 不退出时 4s 后 SIGKILL）并等待真实退出后再启动新实例，旧实例停止过程不再阻断重载', async t => {
  const { id, hm, children } = hostFixture(t, { bootTimeoutMs: 10_000 })
  const p1 = hm.start(id, { regenerate: false })
  children[0].stdout.emit('data', Buffer.from('dsh web: http://127.0.0.1:61682/?token=t1\n'))
  await p1
  // 旧进程对 SIGTERM 不响应，只有 SIGKILL 才退
  const reloadP = hm.reload(id, { safeMode: false })
  // 等旧进程 4s 后升级强杀，再等新实例被 spawn
  const deadline = Date.now() + 8000
  while (children.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
  assert.equal(children.length, 2, '重载应创建新子进程')
  assert.deepEqual(children[0].kills, ['SIGTERM', 'SIGKILL'])
  assert.equal(hm.getStatus(id).state, 'starting', '旧实例退出前不得提前启动新实例')
  children[1].stdout.emit('data', Buffer.from('dsh web: http://127.0.0.1:61683/?token=t2\n'))
  const st2 = await reloadP
  assert.equal(st2.state, 'running')
  assert.equal(st2.port, 61683)
  hm.instances.clear()
})

test('启动超时：SIGKILL 后保持「启动超时」而非被 exit 回调改写为「意外退出 signal=SIGKILL」', async t => {
  const { id, hm, children } = hostFixture(t)
  const p = hm.start(id, { regenerate: false })
  await assert.rejects(p, /启动超时/)
  // 等 exit 回调落地
  await tick()
  const st = hm.getStatus(id)
  assert.equal(st.state, 'crashed')
  assert.match(st.lastError, /启动超时/)
  assert.doesNotMatch(st.lastError, /意外退出/)
  assert.equal(st.terminationReason, 'boot-timeout')
  assert.deepEqual(children[0].kills, ['SIGKILL'])
})

test('审批中心：崩溃告警提供「重新启动空间」并可执行；管理器为空时不虚构崩溃事件', async t => {
  const { id, registry, hm, children } = hostFixture(t)
  const before = scanWorkspaceEvents({ mainHome: registry.mainHome, registry, hostManager: hm, mcpCatalog: { servers: [] } })
  assert.equal(before.events.some((e) => e.category === 'runtime'), false, '未运行过的空间不应报崩溃')
  // 模拟一次启动超时留下的 crashed 状态
  const p = hm.start(id, { regenerate: false })
  await assert.rejects(p, /启动超时/)
  await tick()
  const ev = scanWorkspaceEvents({ mainHome: registry.mainHome, registry, hostManager: hm, mcpCatalog: { servers: [] } }).events.find((e) => e.category === 'runtime')
  assert.ok(ev, '崩溃后应生成运行态告警事件')
  assert.ok(ev.actions.some((a) => a.id === 'retry-start'), '崩溃告警应提供「重新启动空间」')
  // 点「重新启动空间」：重新 spawn 一个实例并等它就绪
  const retryP = resolveWorkspaceEvent({ eventId: ev.id, actionId: 'retry-start', spaceId: id, registry, hostManager: hm, mainHome: registry.mainHome })
  // 等新子进程被 spawn（generateSpaceProfile 可能耗时数十毫秒）
  const spawnDeadline = Date.now() + 5000
  while (children.length < 2 && Date.now() < spawnDeadline) await new Promise((r) => setTimeout(r, 10))
  assert.equal(children.length, 2, 'retry-start 应 spawn 新的子进程')
  const c2 = children[1]
  c2.stdout.emit('data', Buffer.from('dsh web: http://127.0.0.1:61684/?token=t3\n'))
  const res = await retryP
  assert.equal(res.ok, true, res.error)
  assert.equal(hm.getStatus(id).state, 'running')
  assert.equal(hm.getStatus(id).port, 61684)
  const after = scanWorkspaceEvents({ mainHome: registry.mainHome, registry, hostManager: hm, mcpCatalog: { servers: [] } })
  assert.equal(after.events.some((e) => e.category === 'runtime'), false, '重新启动成功后崩溃事件应消失')
  hm.instances.clear()
})
