/**
 * 1.7 主端 / 隔离显式共享受限消费端（task-70）专项验收。
 * 只在 fs.realpathSync.native(os.tmpdir()) 的 mkdtemp 目录与独立回环/命名管道上实测：
 * 不改真实安装、档案或业务 DSH。真实 SDK 用例在本机存在 DSH 安装锚点时运行，
 * 用临时 fixture 启动非空 stdio MCP 子进程验证注册、调用、共享单进程与真实回收。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createSharedServices } from '../lib/hall/services.js'
import { runtimeDirectory, dial, listen } from '../lib/hall/owner-channel.js'
import { attachConsumerGateway, installSharedConsumer, consumerRole } from '../lib/shared-consumer.js'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
void HERE

function mkTmp(t, prefix) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix))
  t.after(() => safeRemoveDir(root))
  return root
}
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
}
async function waitFor(fn, timeout = 8000, step = 25) {
  const end = Date.now() + timeout
  let last
  for (;;) {
    try { last = await fn(); if (last) return last } catch (e) { last = e }
    if (Date.now() > end) throw new Error(`waitFor timeout; last=${last?.message || last}`)
    await delay(step)
  }
}
function exited(pid) {
  try { process.kill(pid, 0); return false } catch (e) { return e.code === 'ESRCH' }
}

// ── 假 SDK：仅验证网关授权、租约与启停，不启动真实进程 ─────────────────────────
function fakeSdk(counts) {
  class Client {
    constructor() { this.closed = false }
    async connect(transport) { counts.open++; this.transport = transport; counts.connects.push(transport.command || 'http') }
    async listTools() { return { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: {} } }] } }
    async callTool({ name, arguments: args }) {
      counts.call++
      return { content: [{ type: 'text', text: `${this.transport?.command || 'http'}:${name}:${JSON.stringify(args || {})}` }] }
    }
    async close() { counts.close++ }
  }
  return {
    Client,
    StdioClientTransport: class { constructor(o) { Object.assign(this, o) } },
    StreamableHTTPClientTransport: class { constructor(url, options) { this.url = url; this.options = options } },
    scrubbedParentEnv: () => ({}),
  }
}

function makeCenter(state) {
  return {
    state,
    list({ human } = {}) {
      if (human !== true) return []
      return state.rows.map(r => ({ ...r, bindings: (r.bindings || []).map(b => ({ ...b })) }))
    },
    get: id => state.rows.find(r => r.id === id) || null,
    internal: {
      mcpConfig({ id, name }) {
        const config = state.configs[id] ?? state.configs[name]
        return config ? { ok: true, config: structuredClone(config) } : { ok: false, error: 'not found' }
      },
    },
  }
}
const row = (name, sourceId, bindings, extra = {}) => ({
  id: `${sourceId}:mcp:${encodeURIComponent(name)}`, kind: 'mcp', name, sourceId, version: '', visibility: 'public',
  enabled: true, modes: ['shared', 'independent', 'scoped'], bindings, ...extra,
})
const bind = (spaceId, extra = {}) => ({ spaceId, mode: 'shared', enabled: true, status: 'active', ...extra })

function makeRegistry(mainHome, spaces) {
  const map = new Map(spaces.map(s => [s.id, { archived: false, safeMode: false, allowedGroups: [], plugins: [], ...s }]))
  return {
    mainHome, map,
    get: id => map.get(id) || null,
    list: ({ includeArchived = false } = {}) => [...map.values()].filter(s => includeArchived || !s.archived),
    update: (id, patch) => { const next = { ...map.get(id), ...patch }; map.set(id, next); return next },
  }
}
function makeHost(registry, extra = {}) {
  const hm = new EventEmitter()
  hm.instances = new Map([...registry.map.values()].map(s => [s.id, {
    spaceId: s.id, state: 'running', isolationMode: s.isolationMode || 'normal', safeMode: false, mcpProxyToken: `tok-${s.id}`,
  }]))
  hm.verifyMcpProxyToken = (id, token) => hm.instances.get(id)?.mcpProxyToken === token
  hm.reload = async () => {}
  Object.assign(hm, extra)
  return hm
}

async function openConsumer(dir, id) {
  const channel = await dial(dir, `consumer-${id}`)
  let seq = 0
  const waiters = new Map()
  channel.on('message', msg => {
    const waiter = waiters.get(msg.seq)
    if (waiter) { waiters.delete(msg.seq); waiter(msg) }
  })
  const request = (op, payload = {}, timeoutMs = 8000) => new Promise((resolve, reject) => {
    const s = ++seq
    const timer = setTimeout(() => { waiters.delete(s); reject(new Error(`consumer ${id} request timeout`)) }, timeoutMs)
    waiters.set(s, msg => { clearTimeout(timer); resolve(msg) })
    channel.send({ seq: s, op, ...payload })
  })
  return { channel, request, close: () => { try { channel.socket.destroy() } catch {} } }
}

function makeToolsCtx() {
  const defs = new Map()
  const service = {
    register(def) {
      defs.set(def.name, def)
      return () => { if (defs.get(def.name) === def) defs.delete(def.name) }
    },
    visible() { return [...defs.values()] },
    getAll() { return new Map(defs) },
    async execute() { throw new Error('not used in this fixture') },
  }
  const ctx = {
    tools: service,
    get: key => (key === 'tools' ? service : null),
    provide() {},
    logger: { warn() {}, info() {} },
  }
  return { ctx, defs, service }
}

// ─────────────────────────────────────────────────────────────────────────────

test('consumerRole 与 owner-channel 角色白名单：只接受 consumer-<main|合法空间ID>', async t => {
  assert.equal(consumerRole('main'), 'consumer-main')
  assert.equal(consumerRole('ws-abcd1234'), 'consumer-ws-abcd1234')
  assert.throws(() => consumerRole('Bad!'), /名称无效/)
  assert.throws(() => consumerRole('../x'), /名称无效/)
  const mainHome = mkTmp(t, 'hall-next-consumer-role-')
  const dir = runtimeDirectory(mainHome)
  await assert.rejects(dial(dir, 'consumer-Bad'), /管理通道名称无效/)
  await assert.rejects(dial(dir, 'consumer-'), /管理通道名称无效/)
  // 新角色走同一受保护握手：旁听/伪造不能建立通道；合法监听可被 dial 连接。
  let got = null
  const server = await listen(dir, 'consumer-main', channel => { got = channel })
  t.after(() => server.close())
  const ch = await dial(dir, 'consumer-main')
  await waitFor(() => got)
  assert.ok(got && ch && !ch.socket.destroyed)
  ch.socket.destroy()
})

test('受限网关：普通空间端点拒绝；隔离与主端只认真实显式 shared 绑定、公开并且直连优先', async t => {
  const mainHome = mkTmp(t, 'hall-next-consumer-gw-')
  const ISO = 'ws-iso00001', NORMAL = 'ws-norm0001'
  const registry = makeRegistry(mainHome, [
    { id: ISO, isolationMode: 'isolated', allowedGroups: ['mcp:legacy'] },
    { id: NORMAL, isolationMode: 'normal' },
  ])
  const hostManager = makeHost(registry)
  const state = {
    rows: [
      row('demo', 'pool', [bind('main')]),
      row('legacy', 'main', []),
      row('pausedx', 'pool', [bind(ISO, { enabled: false, status: 'paused' })]),
    ],
    configs: {
      'pool:mcp:demo': { transport: 'stdio', command: 'fake-demo', args: ['--token', 'fixture-secret-value'], env: { FIXTURE_SECRET: 'fixture-secret-value' } },
      'pool:mcp:pausedx': { transport: 'stdio', command: 'fake-paused' },
    },
  }
  const center = makeCenter(state)
  const counts = { open: 0, close: 0, call: 0, connects: [] }
  const services = createSharedServices({
    registry, hostManager, installAnchor: null, getMainProxyUrl: () => '', loadSdk: () => fakeSdk(counts), center,
  })
  t.after(async () => { try { await services.dispose() } catch {} })
  const gateway = services._consumerGateway()
  assert.equal(gateway?.enabled, true, '网关在 owner services 内启用')
  await gateway.startPromise
  const dir = runtimeDirectory(mainHome)

  // 主端：显式绑定 → 在线；调用成功；同名直连提示 → 暂停且不暴露工具
  const main = await openConsumer(dir, 'main')
  t.after(() => main.close())
  let res = await main.request('catalog', { direct: [] })
  assert.equal(res.ok, true)
  assert.equal(res.spaceId, 'main')
  assert.deepEqual(res.tools.map(x => x.name), ['mcp__demo__echo'])
  assert.equal(res.connectors.find(c => c.server === 'demo').state, 'online')
  assert.equal(res.connectors.find(c => c.server === 'demo').host, 'owner-pool')
  assert.equal(JSON.stringify(res).includes('fixture-secret-value'), false, '目录与连接器响应不得泄漏原始配置/凭据')
  assert.equal(JSON.stringify(res).includes('fake-demo'), false)
  assert.equal(counts.open, 1)
  const call = await main.request('call', { name: 'mcp__demo__echo', arguments: { x: 1 } })
  assert.equal(call.ok, true)
  assert.equal(call.value.content[0].text, 'fake-demo:echo:{"x":1}')
  const direct = await main.request('catalog', { direct: ['demo'] })
  assert.equal(direct.tools.length, 0)
  assert.equal(direct.connectors.find(c => c.server === 'demo').state, 'paused')
  assert.equal(direct.connectors.find(c => c.server === 'demo').code, 'DIRECT_PAUSED')
  const again = await main.request('catalog', { direct: [] })
  assert.equal(again.tools.length, 1)
  const missing = await main.request('call', { name: 'mcp__nope__x' })
  assert.equal(missing.ok, false)
  assert.ok(['MISSING', 'UNAVAILABLE'].includes(missing.code), `unexpected ${missing.code}`)

  // 普通空间：即使有那个端点也不允许接入受限消费端
  const normal = await openConsumer(dir, NORMAL)
  t.after(() => normal.close())
  const denied = await normal.request('catalog')
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'DENIED')

  // 隔离空间：旧 allowedGroups 的 legacy 不生效（no legacy fallback）；暂停绑定报告 blocked
  const iso = await openConsumer(dir, ISO)
  t.after(() => iso.close())
  res = await iso.request('catalog', { direct: [] })
  assert.equal(res.ok, true)
  assert.deepEqual(res.tools, [])
  assert.equal(res.connectors.some(c => c.server === 'legacy'), false, '不得把旧白名单当共享绑定')
  const paused = res.connectors.find(c => c.server === 'pausedx')
  assert.equal(paused.code, 'BINDING_PAUSED')
  assert.equal(paused.state, 'manual')

  // 逐项加入：私有 / 来源停用 / scoped / 重名冲突 一律不提供工具
  state.rows.push(row('priv', 'pool', [bind(ISO)], { visibility: 'private' }))
  state.configs['pool:mcp:priv'] = { transport: 'stdio', command: 'fake-priv' }
  state.rows.push(row('rowoff', 'pool', [bind(ISO)], { enabled: false }))
  state.configs['pool:mcp:rowoff'] = { transport: 'stdio', command: 'fake-rowoff' }
  state.rows.push(row('scopedrow', 'pool', [bind(ISO, { mode: 'scoped' })]))
  state.rows.push(row('dupx', 'pool', [bind(ISO)]), row('dupx', 'main', [bind(ISO)]))
  res = await iso.request('catalog', { direct: [] })
  const by = name => res.connectors.find(c => c.server === name)
  assert.equal(by('priv').code, 'SOURCE_PRIVATE')
  assert.equal(by('priv').state, 'off')
  assert.equal(by('rowoff').state, 'off')
  assert.equal(by('scopedrow').code, 'SCOPED_UNSUPPORTED')
  assert.equal(by('scopedrow').state, 'unsupported')
  assert.equal(by('dupx').code, 'NAME_CONFLICT')
  assert.equal(by('dupx').state, 'conflict')
  assert.deepEqual(res.tools, [])

  // 授权生效 → 工具出现并可调用；撤销 → 工具消失、租约释放、假连接关闭
  state.rows.push(row('okrow', 'pool', [bind(ISO)]))
  state.configs['pool:mcp:okrow'] = { transport: 'stdio', command: 'fake-ok' }
  res = await iso.request('catalog', { direct: [] })
  assert.deepEqual(res.tools.map(t => t.name), ['mcp__okrow__echo'])
  assert.ok(['online', 'takeover'].includes(res.connectors.find(c => c.server === 'okrow').state))
  const isoCall = await iso.request('call', { name: 'mcp__okrow__echo', arguments: {} })
  assert.equal(isoCall.ok, true)
  const closeBefore = counts.close
  const okRow = state.rows.find(r => r.name === 'okrow')
  okRow.bindings[0].enabled = false
  res = await iso.request('catalog', { direct: [] })
  assert.deepEqual(res.tools, [])
  assert.equal(res.connectors.find(c => c.server === 'okrow').code, 'BINDING_PAUSED')
  await waitFor(() => counts.close > closeBefore)
  assert.ok(counts.close > closeBefore, '撤销绑定后 owner 池关闭假连接（真实回收）')

  // 关闭隔离端点连接 → 主端之后也撤销 demo → 主端连接断开释放租约
  main.close()
  await waitFor(() => counts.close >= counts.open)
  assert.ok(counts.close >= counts.open)
})

test('网关不另起连接池：同一 pool 条目被主端与隔离共享，主端同名官方直连时暂停', async t => {
  const mainHome = mkTmp(t, 'hall-next-consumer-share-')
  const ISO = 'ws-iso00002'
  // 主端已启用同名官方直连 demo → 主端消费必须 DIRECT_PAUSED，且不得 spawn 任何子进程
  write(path.join(mainHome, 'profiles', 'desktop', 'cordis.patch.yml'), [
    { id: 'mcp-server-demo', name: '@deepseek-ai/dsh-mcp-manager/server', config: { serverName: 'demo', transport: 'stdio', command: 'main-direct' } },
  ])
  const registry = makeRegistry(mainHome, [{ id: ISO, isolationMode: 'isolated', allowedGroups: ['mcp:demo'] }])
  const hostManager = makeHost(registry)
  const state = {
    rows: [row('demo', 'pool', [bind('main'), bind(ISO)])],
    configs: { 'pool:mcp:demo': { transport: 'stdio', command: 'fake-shared' } },
  }
  const center = makeCenter(state)
  const counts = { open: 0, close: 0, call: 0, connects: [] }
  const services = createSharedServices({ registry, hostManager, installAnchor: null, getMainProxyUrl: () => '', loadSdk: () => fakeSdk(counts), center })
  t.after(async () => { try { await services.dispose() } catch {} })
  await services._consumerGateway().startPromise
  const dir = runtimeDirectory(mainHome)
  const main = await openConsumer(dir, 'main')
  t.after(() => main.close())
  let res = await main.request('catalog', { direct: [] })
  assert.equal(res.tools.length, 0)
  assert.equal(res.connectors.find(c => c.server === 'demo').code, 'DIRECT_PAUSED')
  assert.equal(counts.open, 0, '同名官方直连存在时不启动共享子进程')

  // 隔离端没有直连：同一 pool 条目正常在线并启动一次假连接
  const iso = await openConsumer(dir, ISO)
  t.after(() => iso.close())
  res = await iso.request('catalog', { direct: [] })
  assert.deepEqual(res.tools.map(t => t.name), ['mcp__demo__echo'])
  assert.equal(counts.open, 1)
  // 主端带同名直连提示也仍暂停（file direct 已足够）
  res = await main.request('catalog', { direct: ['demo'] })
  assert.equal(res.connectors.find(c => c.server === 'demo').code, 'DIRECT_PAUSED')
  assert.equal(counts.open, 1)
})

test('受限网关：来源隐身/缺失与自身来源不提供工具，也不为它们启动任何连接', async t => {
  const mainHome = mkTmp(t, 'hall-next-consumer-src-')
  const ISO = 'ws-iso00004', SRC = 'ws-src00004'
  const registry = makeRegistry(mainHome, [
    { id: ISO, isolationMode: 'isolated' },
    { id: SRC, isolationMode: 'normal', instancePolicy: { inbound: 'hidden' } },
  ])
  const hostManager = makeHost(registry)
  const state = {
    rows: [
      row('hide', SRC, [bind(ISO)]),
      row('gone', 'ws-deadbeef', [bind(ISO)]),
      row('own', ISO, [bind(ISO)]),
    ],
    configs: {
      'ws-src00004:mcp:hide': { transport: 'stdio', command: 'must-not-run' },
    },
  }
  const center = makeCenter(state)
  const counts = { open: 0, close: 0, call: 0, connects: [] }
  const services = createSharedServices({ registry, hostManager, installAnchor: null, getMainProxyUrl: () => '', loadSdk: () => fakeSdk(counts), center })
  t.after(async () => { try { await services.dispose() } catch {} })
  await services._consumerGateway().startPromise
  const iso = await openConsumer(runtimeDirectory(mainHome), ISO)
  t.after(() => iso.close())
  const res = await iso.request('catalog', { direct: [] })
  assert.equal(res.ok, true)
  assert.deepEqual(res.tools, [])
  const by = name => res.connectors.find(c => c.server === name)
  assert.equal(by('hide').code, 'SOURCE_HIDDEN')
  assert.equal(by('hide').state, 'off')
  assert.equal(by('gone').code, 'SOURCE_GONE')
  assert.equal(by('own'), undefined, '自身来源不是可绑定来源')
  assert.equal(counts.open, 0)
})

test('installSharedConsumer 只为主端或隔离空间安装；普通空间与缺失参数返回 disabled 且不建通道', async t => {
  const mainHome = mkTmp(t, 'hall-next-consumer-guard-')
  const registry = makeRegistry(mainHome, [{ id: 'ws-norm0002', isolationMode: 'normal' }])
  const tools = makeToolsCtx()
  const normal = installSharedConsumer({ ctx: tools.ctx, registry, mainHome, spaceId: 'ws-norm0002', policy: { getSpaceRecord: () => registry.get('ws-norm0002') } })
  assert.equal(normal.disabled, true)
  assert.equal(normal.reason, 'not-isolated')
  assert.equal(normal.getState().status, 'disabled')
  assert.deepEqual(normal.getRegisteredToolNames(), [])
  normal.dispose()
  const missing = installSharedConsumer({ ctx: tools.ctx, registry, mainHome: '', spaceId: 'main' })
  assert.equal(missing.disabled, true)
  assert.equal(missing.reason, 'no-main-home')
  missing.dispose()
  const bad = installSharedConsumer({ ctx: tools.ctx, registry, mainHome, spaceId: 'Bad!' })
  assert.equal(bad.disabled, true)
  assert.equal(bad.reason, 'invalid-space')
  bad.dispose()
  assert.equal(tools.defs.size, 0)
  // owner 不在线：主端安装不抛错、不注册任何工具，状态如实报告断开；dispose 可回收
  const offline = installSharedConsumer({ ctx: tools.ctx, registry, mainHome, spaceId: 'main', syncIntervalMs: 60 })
  await waitFor(() => offline.getState().status === 'disconnected' && offline.getState().lastError, 3000)
  assert.equal(offline.getState().connected, false)
  assert.deepEqual(offline.getRegisteredToolNames(), [])
  offline.dispose()
  assert.equal(offline.getState().status, 'stopped')
})

test('真实 SDK：非空 stdio MCP 子进程经受限通道服务主端与隔离空间，同进程共享、撤销与停止真实回收', async t => {
  let anchor = null
  try {
    const { resolveDshInstall } = await import('../lib/paths.js')
    anchor = resolveDshInstall().installAnchor
  } catch {}
  if (!anchor) { t.skip('未找到本机 DSH 安装锚点，跳过真实 SDK 用例'); return }

  const mainHome = mkTmp(t, 'hall-next-consumer-real-')
  const ISO = 'ws-iso00003'
  const isoHome = path.join(mainHome, 'workspaces', ISO)
  fs.mkdirSync(isoHome, { recursive: true })
  const fixturePath = path.join(mainHome, 'fixture.mjs')
  const definitions = ['echo', 'other'].map(name => ({ name, description: `fixture ${name}`, inputSchema: { type: 'object', properties: { note: { type: 'string' } } } }))
  const response = req => {
    if (req.id == null) return null
    const result = req.method === 'initialize'
      ? { protocolVersion: req.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : req.method === 'tools/list' ? { tools: definitions }
        : { content: [{ type: 'text', text: String(process.pid) }] }
    return { jsonrpc: '2.0', id: req.id, result }
  }
  fs.writeFileSync(fixturePath, [
    "import {createInterface} from 'node:readline'",
    `const definitions=${JSON.stringify(definitions)}`,
    `const response=${response.toString()}`,
    "for await (const line of createInterface({input:process.stdin})) { const out=response(JSON.parse(line)); if(out) console.log(JSON.stringify(out)) }",
  ].join('\n'))

  const registry = makeRegistry(mainHome, [{ id: ISO, isolationMode: 'isolated', allowedGroups: ['mcp:demo'] }])
  const hostManager = makeHost(registry)
  const state = {
    rows: [row('demo', 'pool', [bind('main'), bind(ISO)])],
    configs: { 'pool:mcp:demo': { transport: 'stdio', command: process.execPath, args: [fixturePath], cwd: mainHome } },
  }
  const center = makeCenter(state)
  const services = createSharedServices({ registry, hostManager, installAnchor: anchor, getMainProxyUrl: () => '', center })
  let mainConsumer = null, isoConsumer = null
  t.after(async () => {
    try { mainConsumer?.dispose() } catch {}
    try { isoConsumer?.dispose() } catch {}
    try { await services.dispose() } catch {}
    await delay(80)
  })
  await services._consumerGateway().startPromise

  const main = makeToolsCtx()
  mainConsumer = installSharedConsumer({
    ctx: main.ctx, registry, mainHome, installAnchor: anchor, hostManager,
    spaceId: 'main', spaceHome: mainHome, syncIntervalMs: 60,
  })
  await waitFor(() => main.defs.size === 2, 12000)
  const names = [...main.defs.keys()].sort()
  assert.deepEqual(names, ['mcp__demo__echo', 'mcp__demo__other'])
  for (const def of main.defs.values()) {
    assert.equal(def.output?.schema?.type, 'object', '工具必须带 output.schema')
    assert.equal(typeof def.output?.render, 'function', '工具必须带 output.render')
  }
  const first = await main.defs.get('mcp__demo__echo').execute({ note: 'main' }, {})
  const pidMain = Number(first.content[0].text)
  assert.ok(Number.isInteger(pidMain) && pidMain > 0 && pidMain !== process.pid, '必须是真实独立 MCP 子进程')
  assert.equal(exited(pidMain), false)
  const rendered = main.defs.get('mcp__demo__echo').output.render({}, first)
  assert.deepEqual(rendered, [{ type: 'text', text: String(pidMain) }])
  let st = mainConsumer.getState()
  assert.equal(st.connected, true)
  assert.equal(st.status, 'online')
  assert.equal(st.connectors.find(c => c.server === 'demo')?.state, 'online')
  assert.equal(st.connectors.find(c => c.server === 'demo')?.host, 'owner-pool')

  // 隔离空间显式安装：同一 pool 条目被复用，不应出现第二个 MCP 子进程
  const iso = makeToolsCtx()
  isoConsumer = installSharedConsumer({
    ctx: iso.ctx, registry, mainHome, installAnchor: anchor, hostManager, policy: { getSpaceRecord: () => registry.get(ISO), spaceId: ISO, spaceHome: isoHome },
    spaceId: ISO, spaceHome: isoHome, syncIntervalMs: 60,
  })
  await waitFor(() => iso.defs.size === 2, 12000)
  const isoFirst = await iso.defs.get('mcp__demo__echo').execute({}, {})
  const pidIso = Number(isoFirst.content[0].text)
  assert.equal(pidIso, pidMain, '主端与隔离消费者共享同一个 owner 池连接/子进程')

  // 只撤销隔离绑定：隔离立即撤销工具；主端仍有工具且同一子进程存活
  const bindingIso = state.rows[0].bindings.find(b => b.spaceId === ISO)
  bindingIso.enabled = false
  bindingIso.status = 'paused'
  await waitFor(() => iso.defs.size === 0, 8000)
  assert.equal(isoConsumer.getState().connectors.find(c => c.server === 'demo')?.code, 'BINDING_PAUSED')
  const still = await main.defs.get('mcp__demo__echo').execute({}, {})
  assert.equal(Number(still.content[0].text), pidMain)
  assert.equal(exited(pidMain), false)

  // 再撤销主端绑定：工具撤销；最后租约释放 → 真实 MCP 子进程退出
  const bindingMain = state.rows[0].bindings.find(b => b.spaceId === 'main')
  bindingMain.enabled = false
  bindingMain.status = 'paused'
  await waitFor(() => main.defs.size === 0, 8000)
  await waitFor(() => exited(pidMain), 8000)
  assert.equal(exited(pidMain), true)

  // 重新启用主端绑定 → 重新启动（新真实进程）；stop() 撤销工具并回收；start() 再恢复
  bindingMain.enabled = true
  bindingMain.status = 'active'
  await waitFor(() => main.defs.size === 2, 12000)
  const second = await main.defs.get('mcp__demo__other').execute({}, {})
  const pid2 = Number(second.content[0].text)
  assert.ok(Number.isInteger(pid2) && pid2 > 0 && !exited(pid2))
  mainConsumer.stop()
  assert.deepEqual(mainConsumer.getRegisteredToolNames(), [])
  assert.equal(main.defs.size, 0)
  await waitFor(() => exited(pid2), 8000)
  assert.equal(exited(pid2), true)
  mainConsumer.start()
  await waitFor(() => main.defs.size === 2, 12000)
  const third = await main.defs.get('mcp__demo__echo').execute({}, {})
  const pid3 = Number(third.content[0].text)
  assert.ok(Number.isInteger(pid3) && pid3 > 0 && !exited(pid3))
  mainConsumer.dispose()
  await waitFor(() => exited(pid3), 8000)
  assert.equal(exited(pid3), true)
  assert.equal(mainConsumer.getState().registered, 0)
  isoConsumer.dispose()
  // 关闭后不再收到目录，静态快照为空
  assert.deepEqual(mainConsumer.getCatalog().tools, [])
})
