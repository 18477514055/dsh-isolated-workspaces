// node tests/host-audit.mjs — 仅临时目录、内存路由；不监听端口、不拉起 DSH。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { apply, name } from '../lib/index.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-audit-'))
  const disposers = []
  t.after(() => {
    for (const dispose of disposers.reverse()) dispose()
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^dsh-host-audit-[a-z0-9]+$/i)
    fs.rmSync(root, { recursive: true, force: true })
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
  function mount(mode) {
    const routes = new Map()
    const ctx = {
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
    async function call(route, body, expectedStatus = 200) {
      const proxy = route === '/reload-self'
      const prefix = `/${name}` + (proxy ? '/mcp-proxy' : '')
      const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
      req.url = prefix + route
      req.method = body ? 'POST' : 'GET'
      req.socket = { remoteAddress: '127.0.0.1' }
      req.headers = { 'x-workspace-id': id, 'x-workspace-token': 'fixture' }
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
