/**
 * task-78：池自有 MCP 的同进程实例隔离协议（允许显式 scoped 的极小内核路径）。
 *
 * 仅用临时夹具：真实 SDK 用例由主线限额运行；本文件自身不触碰真实安装/档案/台账。
 * 覆盖：能力门槛、同 PID 多消费者不同身份/配置、每次重读可信 bindingDecision、
 * 调用参数不能伪造协议 _meta、未声明服务拒绝注册与调用。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createSharedServices } from '../lib/hall/services.js'
import { createFallbackPool } from '../lib/hall/services-pool.js'
import { resolveConnectorPlan } from '../lib/center-mcp.js'
import { runtimeDirectory, dial } from '../lib/hall/owner-channel.js'
import { changeDirectMcp, readSpaceDirectMcpServers } from '../lib/generator.js'
import { getYamlModule } from '../lib/paths.js'

const PREFIX = '/dsh-isolated-workspaces/mcp-proxy'

const cleanup = new WeakMap()
function defer(t,close) { cleanup.get(t).push(close) }
function mkTmp(t, prefix) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix))
  // node:test's after hooks are FIFO. Windows cannot remove a live child's cwd.
  // Drain sockets and SDK transports first, even on an assertion or wait failure.
  const stack=[()=>safeRemoveDir(root)]
  cleanup.set(t,stack)
  t.after(async()=>{
    const errors=[]
    for (const close of stack.reverse()) try {await close()} catch (e) {errors.push(e)}
    cleanup.delete(t)
    if (errors.length) throw new AggregateError(errors,'Scoped SDK fixture cleanup failed')
  })
  return root
}

async function serve(t, handler) {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  defer(t,()=>new Promise((resolve,reject)=>{
    server.close(error=>error?reject(error):resolve())
    server.closeAllConnections()
  }))
  return `http://127.0.0.1:${server.address().port}`
}

async function waitFor(fn, timeout = 8000, step = 30) {
  const end = Date.now() + timeout
  let last
  for (;;) {
    try { last = await fn(); if (last) return last } catch (error) { last = error }
    if (Date.now() > end) throw new Error(`waitFor timeout; last=${last?.message || last}`)
    await delay(step)
  }
}

function exited(pid) {
  try { process.kill(pid, 0); return false } catch (error) { return error.code === 'ESRCH' }
}

function fakeSdk(state) {
  class Client {
    constructor() { this.closed = false }
    async connect() { state.open++ }
    getServerCapabilities() { return state.capabilities }
    async listTools() {
      return { tools: [{ name: 'echo', description: 'fake echo', inputSchema: { type: 'object', properties: {} } }] }
    }
    async callTool(request) {
      state.calls.push(request)
      return { content: [{ type: 'text', text: 'ok' }] }
    }
    async close() { state.close++ }
  }
  return {
    Client,
    StdioClientTransport: class { constructor(options) { Object.assign(this, options) } },
    StreamableHTTPClientTransport: class { constructor(url, options) { this.url = url; this.options = options } },
    scrubbedParentEnv: () => ({}),
  }
}

const row = (name, sourceId, bindings, extra = {}) => ({
  id: `${sourceId}:mcp:${encodeURIComponent(name)}`, kind: 'mcp', name, sourceId, version: '', visibility: 'public',
  enabled: true, modes: ['shared', 'scoped', 'independent'], bindings, ...extra,
})
const bind = (spaceId, extra = {}) => ({ spaceId, mode: 'shared', enabled: true, status: 'active', ...extra })

function makeCenter(state, configs, scopeConfigs) {
  return {
    state,
    list({ human } = {}) {
      if (human !== true) return []
      return state.rows.map(item => ({ ...item, bindings: (item.bindings || []).map(binding => ({ ...binding })) }))
    },
    get(id) { return state.rows.find(item => item.id === id) || null },
    internal: {
      mcpConfig({ id, name }) {
        const config = configs[id] ?? configs[name]
        return config ? { ok: true, config: structuredClone(config) } : { ok: false, error: 'not found' }
      },
      bindingDecision({ id, spaceId }) {
        const item = state.rows.find(entry => entry.id === id)
        const binding = (item?.bindings || []).find(entry => entry.spaceId === spaceId)
        if (!binding) return { ok: true, rowId: id, spaceId, state: 'none' }
        return {
          ok: true, rowId: id, spaceId, state: 'explicit', explicit: true, mode: binding.mode,
          enabled: binding.enabled !== false, status: binding.status ?? 'active',
          scopeConfig: structuredClone(scopeConfigs?.get(spaceId) ?? {}),
        }
      },
    },
  }
}

function makeRegistry(mainHome, spaces) {
  const map = new Map(spaces.map(item => [item.id, {
    archived: false, safeMode: false, allowedGroups: [], plugins: [], ...item,
  }]))
  return {
    mainHome, map,
    get: id => map.get(id) || null,
    list: ({ includeArchived = false } = {}) => [...map.values()].filter(item => includeArchived || !item.archived),
    update: (id, patch) => { const next = { ...map.get(id), ...patch }; map.set(id, next); return next },
  }
}

function makeHost(registry) {
  const hostManager = new EventEmitter()
  hostManager.instances = new Map([...registry.map.values()].map(space => [space.id, {
    spaceId: space.id, state: 'running', isolationMode: space.isolationMode || 'normal', safeMode: false,
    mcpProxyToken: `tok-${space.id}`,
  }]))
  hostManager.verifyMcpProxyToken = (id, token) => hostManager.instances.get(id)?.mcpProxyToken === token
  hostManager.reload = async () => {}
  return hostManager
}

async function openConsumer(t,dir, id) {
  const channel = await dial(dir, `consumer-${id}`)
  defer(t,()=>new Promise(resolve=>{
    if (channel.socket.closed) return resolve()
    channel.socket.once('close',resolve)
    channel.socket.destroy()
  }))
  let seq = 0
  const waiters = new Map()
  channel.on('message', msg => {
    const waiter = waiters.get(msg.seq)
    if (waiter) { waiters.delete(msg.seq); waiter.done(msg) }
  })
  channel.on('close',()=>{
    for (const waiter of waiters.values()) waiter.fail(new Error(`consumer ${id} closed`))
    waiters.clear()
  })
  const request = (op, payload = {}, timeoutMs = 8000) => new Promise((resolve, reject) => {
    if (channel.socket.destroyed) return reject(new Error(`consumer ${id} is closed`))
    const current = ++seq
    const timer = setTimeout(() => { waiters.delete(current); reject(new Error(`consumer ${id} request timeout`)) }, timeoutMs)
    waiters.set(current, {done:msg=>{clearTimeout(timer);resolve(msg)},fail:err=>{clearTimeout(timer);reject(err)}})
    try { channel.send({ seq: current, op, ...payload }) } catch (error) { clearTimeout(timer); waiters.delete(current); reject(error) }
  })
  return { channel, request }
}

async function assertIndependentOnly(consumer,server) {
  for (const [op,args] of [['catalog',{direct:[]}],['call',{name:`mcp__${server}__echo`,arguments:{note:'must-not-run'},scope:{instanceId:'main',config:{tenant:'spoof'}}}]]) {
    const denied=await consumer.request(op,args)
    assert.equal(denied.ok,false);assert.equal(denied.code,'DENIED')
    assert.equal((denied.tools||[]).length,0)
    assert.equal(Object.hasOwn(denied,'value'),false)
  }
}

function fixtureSource({ declareScope, callsFile }) {
  return [
    "import fs from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    `const declareScope = ${declareScope ? 'true' : 'false'}`,
    `const callsFile = ${JSON.stringify(callsFile)}`,
    `const definitions = ${JSON.stringify([{
      name: 'echo', description: 'scoped fixture echo',
      inputSchema: { type: 'object', properties: { note: { type: 'string' }, _meta: { type: 'object' } } },
    }])}`,
    'function response(req) {',
    '  if (req.id == null) return null',
    '  let result',
    "  if (req.method === 'initialize') {",
    "    fs.appendFileSync(callsFile+'.pids',String(process.pid)+'\\n')",
    '    const capabilities = { tools: {} }',
    "    if (declareScope) capabilities.experimental = { 'dsh/instance-scope': { version: 1 } }",
    "    result = { protocolVersion: req.params?.protocolVersion || '2024-11-05', capabilities, serverInfo: { name: 'scope-fixture', version: '1' } }",
    "  } else if (req.method === 'tools/list') { result = { tools: definitions } }",
    "  else if (req.method === 'tools/call') {",
    "    fs.appendFileSync(callsFile, 'call\\n')",
    '    const payload = { pid: process.pid, note: req.params?.arguments?.note ?? null, meta: req.params?._meta ?? null, argumentMeta: req.params?.arguments?._meta ?? null }',
    '    result = { content: [{ type: \'text\', text: JSON.stringify(payload) }] }',
    '  } else { result = {} }',
    "  return { jsonrpc: '2.0', id: req.id, result }",
    '}',
    "for await (const line of createInterface({ input: process.stdin })) {",
    '  let out = null',
    '  try { out = response(JSON.parse(line)) } catch {}',
    '  if (out) console.log(JSON.stringify(out))',
    '}',
  ].join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────

test('resolveConnectorPlan：scoped 只对池自有且 modes 声明的 MCP 放行；暂停的 scoped 不伪装可用', () => {
  const rows = [
    row('poolgood', 'pool', [bind('ws-a', { mode: 'scoped' })]),
    row('poolpaused', 'pool', [bind('ws-a', { mode: 'scoped', enabled: false, status: 'paused' })]),
    row('poolunmarked', 'pool', [bind('ws-a', { mode: 'scoped' })], { modes: ['shared', 'independent'] }),
    row('mainmarked', 'main', [bind('ws-a', { mode: 'scoped' })], { modes: ['shared', 'scoped'] }),
    row('spacemarked', 'ws-b', [bind('ws-a', { mode: 'scoped' })], { modes: ['shared', 'scoped'] }),
  ]
  const plan = resolveConnectorPlan({
    rows, mainRows: [], spaceId: 'ws-a', space: { id: 'ws-a', allowedGroups: [] }, direct: {},
  })
  const by = new Map(plan.candidates.map(item => [item.server, item]))
  assert.equal(by.get('poolgood').mode, 'scoped')
  assert.equal(by.get('poolgood').preBlocked, undefined)
  assert.equal(by.get('poolpaused').mode, 'scoped')
  assert.equal(by.get('poolpaused').preBlocked, 'BINDING_PAUSED')
  for (const name of ['poolunmarked', 'mainmarked', 'spacemarked']) {
    assert.equal(by.get(name).preBlocked, 'SCOPED_UNSUPPORTED', `${name} 不得进入 scoped`)
  }
})

test('pool.call：_meta 仅来自可信 scope；未声明/撤回或非池来源拒绝且不调用', async t => {
  const mainHome = mkTmp(t, 'hall-next-scoped-pool-')
  const state = {
    open: 0, close: 0, calls: [],
    capabilities: { experimental: { 'dsh/instance-scope': { version: 1 } } },
  }
  const pool = createFallbackPool({ installAnchor: null, mainHome, load: () => fakeSdk(state) })
  defer(t,() => pool.dispose())
  const signal = new AbortController().signal
  const entry = pool.acquire({ sourceId: 'pool', server: 'demo', config: { transport: 'stdio', command: 'fake' } }, 'ws-one')
  await entry.ready
  assert.equal(entry.code, null)
  assert.equal(entry.scopeDeclared, true)

  let out = await pool.call(entry, 'mcp__demo__echo', { note: 'plain' }, signal, 1000)
  assert.equal(out.content[0].text, 'ok')
  let sent = state.calls[0]
  assert.equal(sent._meta, undefined)
  assert.equal(sent.arguments.note, 'plain')

  const spoof = { 'dsh/instance-scope': { version: 1, instanceId: 'evil', config: { tenant: 'evil' } } }
  await pool.call(entry, 'mcp__demo__echo', { note: 'scoped', _meta: spoof }, signal, 1000,
    { instanceId: 'ws-one', config: { tenant: 'one', mode: 'fast' } })
  sent = state.calls[1]
  assert.equal(sent.arguments.note, 'scoped')
  assert.equal(sent.arguments._meta['dsh/instance-scope'].instanceId, 'evil', '用户参数里的 _meta 只能留在 arguments 内')
  const meta = sent._meta['dsh/instance-scope']
  assert.equal(meta.version, 1)
  assert.equal(meta.instanceId, 'ws-one')
  assert.equal(meta.config.tenant, 'one')
  assert.equal(meta.config.mode, 'fast')

  await assert.rejects(
    pool.call(entry, 'mcp__demo__echo', {}, signal, 1000, { instanceId: 'ws-one', config: { path: '../escape' } }),
    error => error.code === 'CONFIG_INVALID',
  )
  state.capabilities = {}
  await assert.rejects(
    pool.call(entry, 'mcp__demo__echo', {}, signal, 1000, { instanceId: 'ws-one', config: {} }),
    error => error.code === 'SCOPED_UNSUPPORTED',
  )
  assert.equal(state.calls.length, 2, '被拒调用不能落到 SDK')

  state.capabilities = { experimental: { 'dsh/instance-scope': { version: 1 } } }
  const legacy = pool.acquire({ server: 'legacy', config: { transport: 'stdio', command: 'fake2' } }, 'ws-one')
  await legacy.ready
  assert.equal(legacy.scopeDeclared, true)
  await assert.rejects(
    pool.call(legacy, 'mcp__legacy__echo', {}, signal, 1000, { instanceId: 'main', config: {} }),
    error => error.code === 'SCOPED_UNSUPPORTED',
  )
  assert.equal(state.calls.length, 2, '非 sourceId=pool 的连接永不接受 scoped meta')
})

test('真实 SDK：普通与主端 scoped 共用 PID，逐次复核绑定和撤权；隔离拒绝共享并另起独立进程', async t => {
  let anchor = null
  try {
    const { resolveDshInstall } = await import('../lib/paths.js')
    anchor = resolveDshInstall().installAnchor
  } catch {}
  if (!anchor) { t.skip('未找到本机 DSH 安装锚点，跳过真实 SDK 用例'); return }

  const mainHome = mkTmp(t, 'hall-next-scoped-real-')
  const callsFile = path.join(mainHome, 'declared-calls.log')
  const fixturePath = path.join(mainHome, 'scope-fixture.mjs')
  fs.writeFileSync(fixturePath, fixtureSource({ declareScope: true, callsFile }), 'utf8')

  const NORMAL = 'ws-normal1'
  const ISO = 'ws-isolated1'
  const item = row('scopeok', 'pool', [
    bind('main', { mode: 'scoped' }),
    bind(NORMAL, { mode: 'scoped' }),
    bind(ISO, { mode: 'scoped' }),
  ])
  const state = { rows: [item] }
  const config = { transport: 'stdio', command: process.execPath, args: [fixturePath], cwd: mainHome }
  const scopeConfigs = new Map([
    ['main', { tenant: 'main-t', profile: 'main-p' }],
    [NORMAL, { tenant: 'normal-t', profile: 'normal-p' }],
    [ISO, { tenant: 'isolated-t', profile: 'isolated-p' }],
  ])
  const registry = makeRegistry(mainHome, [
    { id: NORMAL, allowedGroups: ['mcp:*'] },
    { id: ISO, isolationMode: 'isolated', allowedGroups: ['mcp:*'] },
  ])
  const hostManager = makeHost(registry)
  const center = makeCenter(state, { [item.id]: config }, scopeConfigs)
  const services = createSharedServices({
    registry, hostManager, installAnchor: anchor, getMainProxyUrl: () => '', center,
  })
  defer(t,()=>services.dispose())
  await services._consumerGateway().startPromise
  const base = (await serve(t, services.handler)) + PREFIX
  const request = async (route, body, { id = NORMAL, token = `tok-${id}` } = {}) => {
    const response = await fetch(base + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-workspace-id': id, 'x-workspace-token': token, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: response.status, data: await response.json() }
  }

  let normalCatalog = null
  await waitFor(async () => {
    const response = await request('/catalog')
    normalCatalog = response.data
    return response.status === 200 && response.data.tools?.some(tool => tool.name === 'mcp__scopeok__echo')
  }, 12000)
  const normalConnector = (normalCatalog.services?.connectors || []).find(conn => conn.server === 'scopeok')
  assert.equal(normalConnector.mode, 'scoped')
  assert.equal(normalConnector.state, 'online')
  assert.equal(normalConnector.host, 'owner-pool')
  assert.equal(JSON.stringify(normalCatalog).includes('normal-t'), false, '公共目录不得披露 scoped 配置')

  const dir = runtimeDirectory(mainHome)
  const main = await openConsumer(t,dir, 'main')
  const iso = await openConsumer(t,dir, ISO)
  await waitFor(async () => {
    const data = await main.request('catalog', { direct: [] })
    return data.ok === true && data.tools?.some(tool => tool.name === 'mcp__scopeok__echo')
  }, 12000)
  // Deliberately retain the stale scoped binding and a valid-looking token.
  // Neither the consumer socket nor the normal proxy may use them for ISO.
  await assertIndependentOnly(iso,'scopeok')
  for (const [route,body] of [['/catalog',null],['/call',{name:'mcp__scopeok__echo',arguments:{}}]]) {
    const denied=await request(route,body,{id:ISO})
    assert.equal(denied.status,401);assert.equal(denied.data.code,'DENIED')
  }
  assert.equal(fs.existsSync(callsFile),false,'隔离请求不得到达共享 SDK')

  const spoof = { 'dsh/instance-scope': { version: 1, instanceId: 'spoof', config: { tenant: 'evil' } } }
  const normalCall = await request('/call', {
    name: 'mcp__scopeok__echo', arguments: { note: 'normal', _meta: spoof },
    scope: { instanceId: 'spoof', config: { tenant: 'evil' } }, scopeConfig: { tenant: 'evil' }, instanceId: 'spoof',
  })
  assert.equal(normalCall.status, 200)
  assert.equal(normalCall.data.ok, true)
  let payload = JSON.parse(normalCall.data.value.content[0].text)
  assert.equal(payload.note, 'normal')
  assert.equal(payload.meta['dsh/instance-scope'].version, 1)
  assert.equal(payload.meta['dsh/instance-scope'].instanceId, NORMAL)
  assert.equal(payload.meta['dsh/instance-scope'].config.tenant, 'normal-t')
  assert.equal(payload.meta['dsh/instance-scope'].config.profile, 'normal-p')
  assert.equal(payload.argumentMeta['dsh/instance-scope'].instanceId, 'spoof')
  const pid = payload.pid
  assert.ok(Number.isInteger(pid) && pid > 0 && pid !== process.pid)

  const mainCall = await main.request('call', {
    name: 'mcp__scopeok__echo', arguments: { note: 'main', _meta: spoof },
    scope: { instanceId: 'spoof', config: { tenant: 'evil' } }, scopeConfig: { tenant: 'evil' }, instanceId: 'spoof',
  })
  assert.equal(mainCall.ok, true)
  payload = JSON.parse(mainCall.value.content[0].text)
  assert.equal(payload.meta['dsh/instance-scope'].instanceId, 'main')
  assert.equal(payload.meta['dsh/instance-scope'].config.tenant, 'main-t')
  assert.equal(payload.meta['dsh/instance-scope'].config.profile, 'main-p')
  assert.equal(payload.pid, pid, '主端与正常空间共享同一个 owner 池 MCP 进程')

  // Launch the isolated connector from its own on-disk official configuration,
  // with a distinct SDK transport and fixture, rather than faking a different PID.
  const isoHome=path.join(mainHome,'workspaces',ISO),profile=path.join(isoHome,'profiles','web')
  const independentFile=path.join(isoHome,'independent.log'),localScript=path.join(isoHome,'fixture.mjs')
  fs.mkdirSync(profile,{recursive:true})
  fs.writeFileSync(path.join(profile,'cordis.patch.yml'),'[]\n')
  fs.writeFileSync(localScript,fixtureSource({declareScope:false,callsFile:independentFile}))
  changeDirectMcp({mainHome,spaceId:ISO,name:'scopeok',yaml:getYamlModule(anchor),config:{serverName:'scopeok',transport:'stdio',command:process.execPath,args:[localScript]}})
  const localConfig=readSpaceDirectMcpServers({mainHome,spaceId:ISO,installAnchor:anchor}).scopeok
  assert.deepEqual(localConfig.args,[localScript])
  const independent=createFallbackPool({mainHome:isoHome,installAnchor:anchor})
  defer(t,()=>independent.dispose())
  const entry=independent.acquire({sourceId:ISO,server:'scopeok',config:localConfig},ISO)
  await entry.ready;assert.equal(entry.code,null)
  const localCall=async()=>JSON.parse((await independent.call(entry,'mcp__scopeok__echo',{note:'local'},AbortSignal.timeout(5000),5000)).content[0].text)
  const separate=await localCall()
  assert.equal(separate.note,'local');assert.equal(separate.meta?.['dsh/instance-scope'],undefined)
  assert.ok(Number.isInteger(separate.pid) && separate.pid>0 && separate.pid!==pid && separate.pid!==process.pid)

  // 绑定配置变化在下一次调用立即生效，无需重启或换进程；旧配置不缓存。
  scopeConfigs.set(NORMAL, { tenant: 'normal-next', profile: 'normal-q' })
  const nextCall = await request('/call', { name: 'mcp__scopeok__echo', arguments: { note: 'next' } })
  assert.equal(nextCall.status, 200)
  payload = JSON.parse(nextCall.data.value.content[0].text)
  assert.equal(payload.meta['dsh/instance-scope'].instanceId, NORMAL)
  assert.equal(payload.meta['dsh/instance-scope'].config.tenant, 'normal-next')
  assert.equal(payload.meta['dsh/instance-scope'].config.profile, 'normal-q')
  assert.equal(payload.pid, pid)
  const grant=item.bindings.find(b=>b.spaceId===NORMAL)
  grant.enabled=false;grant.status='paused'
  const revoked=await request('/call',{name:'mcp__scopeok__echo',arguments:{note:'revoked'}})
  assert.equal(revoked.status,503);assert.equal(revoked.data.code,'MANUAL_RECOVERY_REQUIRED')
  const after=await main.request('call',{name:'mcp__scopeok__echo',arguments:{note:'still-main'}})
  assert.equal(after.ok,true)
  const still=JSON.parse(after.value.content[0].text)
  assert.equal(still.pid,pid);assert.equal(still.meta['dsh/instance-scope'].instanceId,'main')
  const lines = fs.readFileSync(callsFile, 'utf8').trim().split(/\r?\n/)
  assert.equal(lines.length, 4, '仅普通/主端的四次授权调用进入真实共享 SDK')

  await services.dispose()
  await waitFor(() => exited(pid), 8000)
  assert.equal(exited(pid), true, '释放后真实 MCP 子进程退出')
  assert.equal((await localCall()).pid,separate.pid,'关闭共享池不影响隔离直连')
  assert.equal(fs.readFileSync(independentFile,'utf8').trim().split(/\r?\n/).length,2)
  await independent.dispose();await waitFor(()=>exited(separate.pid))
})

test('真实 SDK：未声明 dsh/instance-scope 的池 MCP 拒绝 scoped，不注册工具也不触发 tools/call', async t => {
  let anchor = null
  try {
    const { resolveDshInstall } = await import('../lib/paths.js')
    anchor = resolveDshInstall().installAnchor
  } catch {}
  if (!anchor) { t.skip('未找到本机 DSH 安装锚点，跳过真实 SDK 用例'); return }

  const mainHome = mkTmp(t, 'hall-next-scoped-nodecl-')
  const callsFile = path.join(mainHome, 'must-not-call.log')
  const fixturePath = path.join(mainHome, 'scope-fixture.mjs')
  fs.writeFileSync(fixturePath, fixtureSource({ declareScope: false, callsFile }), 'utf8')
  const NORMAL = 'ws-normal2'
  const ISO = 'ws-isolated2'
  const item = row('nodecl', 'pool', [
    bind('main', { mode: 'scoped' }),
    bind(NORMAL, { mode: 'scoped' }),
    bind(ISO, { mode: 'scoped' }),
  ])
  const state = { rows: [item] }
  const config = { transport: 'stdio', command: process.execPath, args: [fixturePath], cwd: mainHome }
  const scopeConfigs = new Map([
    ['main', { tenant: 'main-x' }],
    [NORMAL, { tenant: 'normal-x' }],
    [ISO, { tenant: 'isolated-x' }],
  ])
  const registry = makeRegistry(mainHome, [
    { id: NORMAL, allowedGroups: ['mcp:*'] },
    { id: ISO, isolationMode: 'isolated', allowedGroups: ['mcp:*'] },
  ])
  const hostManager = makeHost(registry)
  const center = makeCenter(state, { [item.id]: config }, scopeConfigs)
  const services = createSharedServices({
    registry, hostManager, installAnchor: anchor, getMainProxyUrl: () => '', center,
  })
  defer(t,()=>services.dispose())
  await services._consumerGateway().startPromise
  const base = (await serve(t, services.handler)) + PREFIX
  const request = async (route, body) => {
    const response = await fetch(base + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-workspace-id': NORMAL, 'x-workspace-token': `tok-${NORMAL}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: response.status, data: await response.json() }
  }

  let normal = null
  await waitFor(async () => {
    const response = await request('/catalog')
    normal = response.data
    const connector = (response.data.services?.connectors || []).find(conn => conn.server === 'nodecl')
    return connector?.code === 'SCOPED_UNSUPPORTED' && connector?.state === 'unsupported'
  }, 12000)
  assert.equal((normal.tools || []).some(tool => tool.server === 'nodecl'), false, '未声明服务不注册工具')
  const denied = await request('/call', { name: 'mcp__nodecl__echo', arguments: { note: 'should-not-run' } })
  assert.equal(denied.status, 503)
  assert.equal(denied.data.code, 'SCOPED_UNSUPPORTED')

  const dir = runtimeDirectory(mainHome)
  const main = await openConsumer(t,dir, 'main')
  const iso = await openConsumer(t,dir, ISO)
  let mainDenied = null
  await waitFor(async () => {
    mainDenied = await main.request('catalog', { direct: [] })
    const connector = (mainDenied.connectors || []).find(conn => conn.server === 'nodecl')
    return connector?.code === 'SCOPED_UNSUPPORTED' && connector?.state === 'unsupported'
  }, 12000)
  assert.equal((mainDenied.tools || []).length, 0)
  let call = await main.request('call', { name: 'mcp__nodecl__echo', arguments: {}, scopeConfig: { tenant: 'evil' } })
  assert.equal(call.ok, false)
  assert.equal(call.code, 'SCOPED_UNSUPPORTED')

  await assertIndependentOnly(iso,'nodecl')
  assert.equal(fs.existsSync(callsFile), false, '拒绝路径不能触发真实 SDK tools/call')
  const pids=fs.readFileSync(callsFile+'.pids','utf8').trim().split(/\r?\n/).map(Number)
  assert.ok(pids.length>0 && pids.every(x=>Number.isInteger(x) && x>0 && x!==process.pid),'未声明服务确实经过真实 SDK 握手')
  await services.dispose()
  await waitFor(()=>pids.every(exited))
})
