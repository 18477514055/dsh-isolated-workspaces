import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { resolveDshInstall } from '../lib/paths.js'
import { createSharedServices } from '../lib/hall/services.js'
import { createMcpProxyClient } from '../lib/mcp-proxy-client.js'
import { mountMcpProxyServer } from '../lib/mcp-proxy-server.js'
import { addDirectMcpToSpace, readSpaceDirectMcpServers } from '../lib/generator.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { SpaceHostManager } from '../lib/host-manager.js'

const prefix = '/dsh-isolated-workspaces/mcp-proxy'
const tool = 'mcp__demo__echo'
const token = 'fixture-space'
const installAnchor = resolveDshInstall().installAnchor
const row = (server, extra, disabled = false) => ({ id: `mcp-server-${server}`, name: '@deepseek-ai/dsh-mcp-manager/server', disabled, config: { serverName: server, transport: 'stdio', command: process.execPath, ...extra } })
const definitions = ['echo', 'other'].map(name => ({ name, inputSchema: { type: 'object', properties: {} } }))
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data), 'utf8')
}
async function server(t, handler) {
  const httpServer = http.createServer(handler)
  await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve))
  const close = () => { httpServer.closeAllConnections(); httpServer.close() }
  t.after(close)
  return { url: `http://127.0.0.1:${httpServer.address().port}`, close }
}
function fakeSdk(counts) {
  class Client {
    async connect(transport) { counts.open++; if (transport.args?.includes('broken')) throw new Error('redact-me') }
    async listTools() { return { tools: definitions } }
    async callTool({ name }) { counts.call++; return { content: [{ type: 'text', text: `fallback:${name}` }] } }
    async close() { counts.close++ }
  }
  return { Client, StdioClientTransport: class { constructor(options) { Object.assign(this, options) } }, scrubbedParentEnv: () => ({}) }
}
async function fixture(t, { sdk = true, startMain = false, rows = [row('demo', { env: { PRIVATE: 'redact-me' } })] } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hall-services-'))
  const patch = path.join(home, 'profiles', 'desktop', 'cordis.patch.yml')
  const webPatch = path.join(home, 'workspaces', 'ws-a', 'profiles', 'web', 'cordis.patch.yml')
  write(patch, rows)
  const registry = new WorkspaceRegistry({ mainHome: home })
  const space = registry.create({ id: 'ws-a', name: 'demo', primaryDir: home, plugins: ['dsh-opencode-pool'], allowedGroups: ['mcp:demo'] })
  const inst = { state: 'running', isolationMode: 'normal', mcpProxyToken: token }
  const instances = new Map([[space.id, inst]])
  const hostManager = new SpaceHostManager({ registry })
  hostManager.instances = instances
  const reloads = []
  hostManager.reload = async (...args) => { reloads.push(args) }
  const counts = { open: 0, close: 0, call: 0, main: 0 }
  let route, started, origin
  const pending = new Promise(resolve => { started = resolve })
  const ctx = { get(key) {
    if (key === 'webServer') return { register(item) { route = item } }
    if (key === 'tools') return {
      visible: () => [{ name: tool }],
      async execute({ calls, signal }) {
        counts.main++
        if (calls[0].arguments.hold) {
          started()
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        }
        return { results: [{ result: { value: { content: [{ type: 'text', text: 'main' }] } } }] }
      },
    }
  } }
  mountMcpProxyServer({ ctx, registry, hostManager, prefix })
  const main = async () => { origin = (await server(t, route.handler)).url + prefix }
  if (startMain) await main()
  const services = createSharedServices({ registry, hostManager, installAnchor,
    getMainProxyUrl: () => origin, loadSdk: sdk === true ? () => fakeSdk(counts) : sdk || undefined })
  const owner = await server(t, services.handler)
  const url = owner.url + prefix
  const request = async (suffix, body, id = space.id, key = token) => {
    const res = await fetch(url + suffix, { headers: { 'x-workspace-id': id, 'x-workspace-token': key },
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) })
    return { status: res.status, data: await res.json() }
  }
  const tools = new Map()
  const client = createMcpProxyClient({ ctx: { tools: {
    register(def) { assert(!tools.has(def.name)); tools.set(def.name, def); return () => tools.delete(def.name) },
    visible() { return tools },
  } }, getSpaceRecord: () => registry.get(space.id), spaceId: space.id, primaryDir: home, proxyUrl: url, proxyToken: token, syncIntervalMs: 0 })
  t.after(async () => { client.dispose(); await services.dispose(); fs.rmSync(home, { recursive: true, force: true }) })
  return { registry, counts, client, inst, request, patch, webPatch, tools, pending, home, instances, reloads,
    main: async () => { await main(); services.mainChanged() }, change(next) { origin = next; services.mainChanged() } }
}

test('主端共享 → 旧请求中断不重发 → owner 按需接手 → 不同端口恢复主池，重复通知无重复进程', async t => {
  const f = await fixture(t, { startMain: true })
  const sync = async () => assert.equal((await f.client.syncCatalog()).ok, true)
  const echo = async () => (await f.tools.get(tool).execute({})).content[0].text
  await sync()
  assert.equal(f.client.getConnectionState().services.source, 'main')
  assert(!JSON.stringify(f.client.getCatalog()).includes('redact-me'))
  assert.equal(await echo(), 'main')
  assert.equal(f.counts.open, 0)
  const interrupted = assert.rejects(f.tools.get(tool).execute({ hold: true }), /中断.*未自动重发/)
  await f.pending
  f.change(''); f.change('')
  await interrupted
  await sync()
  assert.equal(f.counts.call, 0)
  assert.equal(f.counts.main, 2)
  assert.equal(await echo(), 'fallback:echo')
  assert.equal(f.client.getConnectionState().services.source, 'owner')
  assert.equal(f.counts.open, 1)
  await f.main(); await sync()
  assert.equal(await echo(), 'main')
  assert.equal(f.counts.close, 1)
  assert.equal(f.counts.open, 1)
  assert.deepEqual([...f.tools.keys()], [tool])
  assert.equal((await f.request('/catalog', null, 'ws-a', 'wrong')).status, 401)
  f.change('https://invalid.example' + prefix)
  assert.equal((await f.request('/catalog')).data.code, 'INVALID_MAIN_ORIGIN')
})

test('冷启共享，工具级权限、撤权、隔离/安全模式、同名直连与并发单航班', async t => {
  const f = await fixture(t)
  f.registry.update('ws-a', { allowedGroups: [`tool:${tool}`] })
  f.inst.state = 'keepalive'
  const { data } = await f.request('/catalog')
  assert.deepEqual(data.tools.map(item => item.name), [tool])
  assert.equal((await f.request('/call', { name: 'mcp__demo__other' })).status, 403)
  f.registry.create({ id: 'ws-b', primaryDir: f.home, name: 'second', allowedGroups: ['mcp:demo'] })
  f.instances.set('ws-b', { ...f.inst, mcpProxyToken: 'b' })
  const all = await Promise.all([f.request('/catalog', null, 'ws-b', 'b'), f.request('/catalog'), f.request('/catalog')])
  assert.equal(all[0].data.tools.length, 2)
  assert.equal(f.counts.open, 1)
  assert.equal((await f.request('/call', { name: tool })).status, 200)
  assert.throws(() => addDirectMcpToSpace({ mainHome: f.home, spaceId: 'ws-a', serverName: 'demo' }), /允许整组/)
  f.registry.update('ws-a', { allowedGroups: [] })
  assert.equal((await f.request('/call', { name: tool })).status, 403)
  f.registry.update('ws-a', { allowedGroups: ['mcp:demo'] })
  addDirectMcpToSpace({ mainHome: f.home, spaceId: 'ws-a', serverName: 'demo' })
  assert.ok(readSpaceDirectMcpServers({ mainHome: f.home, spaceId: 'ws-a' }).demo)
  assert.equal((await f.request('/catalog')).data.tools.length, 0)
  assert.equal((await f.request('/call', { name: tool })).status, 409)
  f.inst.safeMode = true
  assert.equal((await f.request('/catalog')).status, 401)
  assert.equal((await f.request('/reload-self', { safeMode: false, id: 'ws-b' })).status, 200)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.reloads, [['ws-a']])
  assert.equal((await f.request('/call', { name: tool, reloadSelf: true })).status, 401)
  f.inst.safeMode = false
  f.inst.isolationMode = 'isolated'
  assert.equal((await f.request('/catalog')).status, 401)
  assert.equal((await f.request('/reload-self', {})).status, 401)
  assert.equal(f.counts.call, 1)
})

test('故障隔离：停用、缺配置、OAuth、初始化拒绝、模型端口及主端插件桥分别报告，无泄漏', async t => {
  const f = await fixture(t, { rows: [row('demo'), row('off', {}, true), row('oauth', { oauth: {} }), row('bad', { args: ['broken'] })] })
  f.registry.update('ws-a', { allowedGroups: ['mcp:*', 'mcp:missing'] })
  let requests = 0
  const model = await server(t, (req, res) => { requests++; res.end() })
  write(f.webPatch, [{ id: 'llm-pi-ai', config: { providers: { test: { baseURL: model.url + '/redact-me' } } } }])
  const { data } = await f.request('/catalog')
  assert.equal(data.services.modelProxies[0].tcp, 'connected')
  assert.deepEqual(data.services.unavailable.map(fact => fact.code).sort(), ['DISABLED', 'HOST_REQUIRED', 'MISSING', 'START_FAILED'])
  assert.equal(data.services.bridges[0].state, 'main_offline')
  assert.equal((await f.request('/plugin-bridge/opencode-pool/state.json')).data.code, 'MAIN_OFFLINE')
  assert.equal((await f.request('/plugin-bridge/other/state.json')).status, 403)
  assert.equal(requests, 0)
  assert(!JSON.stringify(data).includes('redact-me'))
  assert.equal(data.tools.length, 2)
  assert.equal(f.counts.open, 2)
  assert.equal((await f.request('/call', { name: tool })).status, 200)
  model.close()
  assert.equal((await f.request('/catalog')).data.services.modelProxies[0].tcp, 'refused')
  assert.equal(f.counts.open, 2)
})

test('缺少内核 SDK 不影响目录和主端恢复', async t => {
  const f = await fixture(t, { sdk: () => { throw new Error('redact-me') } })
  assert.equal((await f.request('/catalog')).data.services.unavailable[0].code, 'SDK_UNAVAILABLE')
  await f.main()
  assert.equal((await f.request('/catalog')).data.services.source, 'main')
})

test('配置禁用不迁移，插件桥随主端恢复；未选插件与隔离注册记录始终拒绝', async t => {
  const f = await fixture(t, { rows: [{ id: 'mcp-manager', disabled: true }, row('demo')] })
  assert.equal((await f.request('/catalog')).data.services.unavailable[0].code, 'DISABLED')
  assert.equal(f.counts.open, 0)
  const previous = globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__
  t.after(() => {
    if (previous) globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__ = previous
    else delete globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__
  })
  globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__ = new Map([
    ['opencode-pool', ({ subPath, spaceId }) => ({ body: { ok: true, subPath, spaceId } })],
  ])
  const bridge = '/plugin-bridge/opencode-pool/state.json'
  assert.equal((await f.request(bridge)).status, 503)
  await f.main()
  assert.deepEqual((await f.request(bridge)).data, { ok: true, subPath: '/state.json', spaceId: 'ws-a' })
  f.change('')
  assert.equal((await f.request(bridge)).status, 503)
  await f.main()
  assert.equal((await f.request(bridge)).status, 200)
  f.registry.update('ws-a', { plugins: [] })
  assert.equal((await f.request(bridge)).status, 403)
  f.registry.update('ws-a', { isolationMode: 'isolated' })
  assert.equal((await f.request('/catalog')).status, 401)
  assert.throws(() => addDirectMcpToSpace({ mainHome: f.home, spaceId: 'ws-a', serverName: 'demo' }), /不能导入/)
})

test('主端重开不等待也不打断 owner 内仍在运行的工具；新调用立即共享', async t => {
  const counts = { open: 0, close: 0, call: 0 }
  const sdk = fakeSdk(counts)
  let started, release
  const busy = new Promise(resolve => { started = resolve })
  const finish = new Promise(resolve => { release = resolve })
  sdk.Client = class extends sdk.Client {
    async callTool(...args) { started(); await finish; return super.callTool(...args) }
  }
  const f = await fixture(t, { sdk: () => sdk })
  await f.client.syncCatalog()
  const old = f.tools.get(tool).execute({})
  await busy
  await f.main()
  assert.equal((await f.tools.get(tool).execute({})).content[0].text, 'main')
  assert.equal(counts.close, 0)
  release()
  assert.equal((await old).content[0].text, 'fallback:echo')
  assert.equal(counts.close, 1)
  assert.equal(counts.call, 1)
})

test('运行态直连优先，过期令牌清空代理工具；禁止重定向带出空间令牌', async t => {
  const f = await fixture(t)
  const local = 'mcp__demo__local'
  f.tools.set(local, { name: local })
  await f.client.syncCatalog()
  assert.equal(f.counts.open, 0)
  assert.deepEqual([...f.tools.keys()], [local])
  f.tools.delete(local)
  await f.client.syncCatalog()
  assert.equal(f.tools.size, 2)
  let leaked = false
  const sink = await server(t, (req, res) => { leaked = true; res.end() })
  const redirect = await server(t, (req, res) => { res.writeHead(307, { location: sink.url }); res.end() })
  f.change(redirect.url + prefix)
  assert.equal((await f.request('/catalog')).status, 503)
  assert.equal(leaked, false)
  f.inst.mcpProxyToken = 'changed'
  assert.equal((await f.client.syncCatalog()).ok, false)
  assert.equal(f.tools.size, 0)
})

test('DSH 内置 SDK：真实 stdio 子进程列工具、调用、回收，真实回环 Streamable HTTP', { skip: !installAnchor }, async t => {
  const f = await fixture(t, { sdk: false, rows: [] })
  const fixturePath = path.join(f.home, 'fixture.mjs')
  const response = req => {
    if (req.id == null) return null
    const result = req.method === 'initialize'
      ? { protocolVersion: req.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : req.method === 'tools/list' ? { tools: definitions } : { content: [{ type: 'text', text: String(process.pid) }] }
    return { jsonrpc: '2.0', id: req.id, result }
  }
  fs.writeFileSync(fixturePath, [
    "import {createInterface} from 'node:readline'",
    `const definitions=${JSON.stringify(definitions)}`,
    `const response=${response.toString()}`,
    "for await (const line of createInterface({input:process.stdin})) { const out=response(JSON.parse(line)); if(out) console.log(JSON.stringify(out)) }",
  ].join('\n'))
  const endpoint = await server(t, async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405); return res.end() }
    let body = ''
    for await (const chunk of req) body += chunk
    const out = response(JSON.parse(body))
    res.writeHead(out ? 200 : 202, { 'Content-Type': 'application/json' })
    res.end(out ? JSON.stringify(out) : '')
  })
  write(f.patch, [row('demo', { args: [fixturePath], cwd: f.home }), row('http', { transport: 'streamable-http', url: endpoint.url })])
  f.registry.update('ws-a', { allowedGroups: ['mcp:*'] })
  let catalog
  for (let i = 0; i < 25; i++) {
    catalog = (await f.request('/catalog')).data
    if (!catalog.services.unavailable.some(item => item.code === 'STARTING')) break
    await delay(30)
  }
  assert.deepEqual(catalog.services.unavailable, [])
  assert.equal(catalog.tools.length, 4)
  const pid = Number((await f.request('/call', { name: tool })).data.value.content[0].text)
  assert.ok(Number.isInteger(pid) && pid > 0 && pid !== process.pid)
  assert.equal((await f.request('/call', { name: 'mcp__http__other' })).data.value.content[0].text, String(process.pid))
  await f.main()
  const exited = () => { try { process.kill(pid, 0); return false } catch { return true } }
  for (let i = 0; i < 50 && !exited(); i++) await delay(30)
  assert(exited(), '临时 stdio 连接应随主端恢复自动释放')
})
