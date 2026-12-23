import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { installModelGuard, isModelAllowed } from '../lib/model-guard.js'
import * as privacy from '../lib/discovery-privacy.js'
import { createMcpProxyClient } from '../lib/mcp-proxy-client.js'
import { collectMainMcpCatalog, mountMcpProxyServer } from '../lib/mcp-proxy-server.js'
import { createSharedServices } from '../lib/hall/services.js'
import { createFallbackPool } from '../lib/hall/services-pool.js'

test('discovery: only a stored endpoint can reuse a saved credential; errors never reflect inputs', () => {
  const saved = { id: 'my-demo', api: 'anthropic-messages', baseURL: 'https://example.test/v1/', apiKeyEnv: 'SPACE_LLM_MY_DEMO_API_KEY' }
  const input = { providers: [saved], providerId: saved.id }
  for (const suffix of ['?', '#', '?PRIVATE', '#PRIVATE', '/?PRIVATE', '\\']) {
    assert.equal(privacy.mayReuseKey(saved, saved.baseURL + suffix), false, suffix)
  }
  assert.equal(privacy.mayReuseKey(saved, 'https://example.test/v1'), true)
  const resolve = opts => privacy.resolveProviderEndpoint({ ...input, ...opts })
  assert.deepEqual(resolve({}), { baseURL: saved.baseURL, api: saved.api, apiKeyEnv: saved.apiKeyEnv, providerId: saved.id, reuseKey: true })
  const baseURL = 'https://other.test/v2'
  for (const save of [true, false]) {
    assert.throws(() => resolve({ baseURL, save }), /Endpoint changed/)
    assert.equal(resolve({ baseURL, save, hasNewKey: true }).reuseKey, false)
    assert.throws(() => resolve({ baseURL: 'https://PRIVATE@example.test/', save, hasNewKey: true }), err => !err.message.includes('PRIVATE'))
  }
  assert.throws(() => resolve({ providerId: 'my_demo', baseURL, save: true }), /conflict/i)
  assert.equal(resolve({ providerId: 'unknown', baseURL }).reuseKey, false)
  assert.equal(resolve({ baseURL: saved.baseURL, apiKeyEnv: 'OTHER' }).apiKeyEnv, saved.apiKeyEnv)
  assert.doesNotMatch(privacy.discoveryFailure({ name: 'TimeoutError', message: 'PRIVATE' }), /PRIVATE/)
})

test('discovery: HTTP protocol variants, redacted echoes, redirects, error bodies, invalid and oversized listings', async t => {
  const received = [], key = 'PRIVATE_FIXTURE'
  const url = await serve(t, (req, res) => {
    received.push([req.url.slice(prefix.length), req.headers.authorization, req.headers['x-api-key'], req.headers['x-goog-api-key']])
    if (req.url.includes('/redirect/')) return res.writeHead(307, { location: '/sink' }).end()
    if (req.url.includes('/fail/')) return res.writeHead(401).end(key)
    if (req.url.includes('/big/')) return res.end('x'.repeat(4 * 1024 * 1024 + 1))
    if (req.url.includes('/bad/')) return res.end(JSON.stringify({ error: key }))
    if (req.url.includes('pageSize')) return res.end(JSON.stringify({ models: [
      { name: 'models/chat', inputTokenLimit: 55 }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] },
    ] }))
    res.end(JSON.stringify({ data: [{ id: 'vendor/model', name: key, limit: { output: 250 }, secret: key }, { id: key }, { id: 'vendor/model' }] }))
  })
  const get = (suffix, api) => privacy.discoverProviderModels({ baseURL: url + suffix, api, apiKey: key })
  for (const api of ['anthropic-messages', 'openai-completions', 'openai-responses']) {
    const result = await get('/v1/', api)
    assert.deepEqual(result.models, [{ id: 'vendor/model', name: 'vendor/model', maxTokens: 250 }])
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
  }
  assert.deepEqual((await get('/v1', 'google-generative-ai')).models, [{ id: 'chat', name: 'chat', contextWindow: 55 }])
  assert.deepEqual(received[0], ['/v1/models?limit=1000', undefined, key, undefined])
  assert.deepEqual(received[1], ['/v1/models', `Bearer ${key}`, undefined, undefined])
  assert.deepEqual(received[3], ['/v1/models?pageSize=1000', undefined, undefined, key])
  for (const path of ['/redirect', '/bad', '/big', '/fail']) {
    await assert.rejects(get(path, 'google-generative-ai'), err => !err.message.includes(key) && !err.message.includes(url))
  }
  assert.equal(received.length, 8)
})

test('model: full identities remain scoped; explicit restrictions apply to private models and stale defaults', async t => {
  assert.equal(isModelAllowed(['a/m'], 'b', 'a/m'), false)
  assert.equal(isModelAllowed(['a/m'], 'a', 'a/m'), false)
  assert.equal(isModelAllowed(['a/a/m'], 'a', 'a/m'), true)
  assert.equal(isModelAllowed(['a/m'], '', 'a/m'), false)
  assert.equal(isModelAllowed(['m'], 'b', 'm'), true)
  const events = new EventEmitter()
  const lookups = []
  const llm = { listModels: async id => { lookups.push(id); return [{ id: 'a/m' }, { id: 'm' }, { id: 'other' }] }, listProviders: () => ['a', 'b', 'c'] }
  const subagentModelSelection = { allowedRoutes: () => [{ provider: 'c', model: 'z' }] }
  const ctx = { get: key => ({ llm, subagentModelSelection })[key], on(name, fn) { events.on(name, fn); return () => events.off(name, fn) } }
  const models = { allowed: ['a/m'], defaultModel: 'b/m', spaceCustomProviders: ['b'], allowSubagentOtherModels: true, subagentAllowedModels: ['b/a/m'] }
  let record = { models }
  const guard = installModelGuard({ ctx, getSpaceRecord: () => record })
  t.after(() => guard.dispose())
  assert.deepEqual(llm.listProviders(), ['a', 'b'])
  assert.deepEqual(await llm.listModels('b'), [])
  assert.deepEqual(await llm.listModels('a'), [{ id: 'm' }])
  assert.deepEqual(lookups, ['a'])
  assert.equal(subagentModelSelection.allowedRoutes(), undefined)
  const [stream] = events.listeners('llm/stream')
  const frozen = Object.freeze({ provider: 'b', model: 'm', purpose: 'session-title' })
  const runtime = { stream: req => [req.provider, req.model] }
  assert.deepEqual(stream.call(runtime, frozen, assert.fail), ['a', 'm'])
  assert.throws(() => stream.call(runtime, Object.freeze({ provider: 'b', model: 'm' }), assert.fail), /策略/)
  record = null
  assert.throws(() => stream({ provider: 'a', model: 'm' }, assert.fail), /策略/)
  assert.deepEqual(await llm.listModels('b'), [])
})

const prefix = '/dsh-isolated-workspaces/mcp-proxy'
const name = 'mcp__demo__echo'
const headers = { 'x-workspace-id': 'ws-a', 'x-workspace-token': 'fixture' }
async function serve(t, handler) {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  return `http://127.0.0.1:${server.address().port}${prefix}`
}
async function setup(t) {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'parity-service-'))
  t.after(() => safeRemoveDir(mainHome))
  const row = { id: 'mcp-server-demo', name: '@deepseek-ai/dsh-mcp-manager/server', config: { serverName: 'demo', command: 'fixture', transport: 'stdio' } }
  function connection(active) {
    const dir = path.join(mainHome, 'workspaces', 'ws-a', 'profiles', 'web')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), JSON.stringify([{ ...row, disabled: !active }]))
  }
  const record = { id: 'ws-a', allowedGroups: [`tool:${name}`], plugins: [] }
  const registry = { mainHome, get: () => record }
  const hostManager = { verifyMcpProxyToken: (id, token) => id === 'ws-a' && token === 'fixture' }
  let handler, calls = 0
  const tools = { visible: () => new Map([[name, { definition: { name } }], ['mcp__demo__other', { definition: { name: 'mcp__demo__other', description: 'PRIVATE' } }]]),
    execute: async () => { calls++; return [{ value: { content: [] } }] } }
  const ctx = { get: key => key === 'tools' ? tools : { register: def => { handler = def.handler } } }
  mountMcpProxyServer({ ctx, registry, hostManager, prefix })
  const main = await serve(t, handler)
  const services = createSharedServices({ registry, hostManager, getMainProxyUrl: () => main })
  t.after(() => services.dispose())
  const owner = await serve(t, services.handler)
  const request = async (base, route, body, extra) => {
    const response = await fetch(base + route, { headers: { ...headers, ...extra }, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) })
    return { status: response.status, data: await response.json() }
  }
  return { main, owner, request, record, connection, ctx, tools, mainHome, calls: () => calls }
}

test('main and owner: scope schemas, recheck direct connection on calls, return to sharing after removal', async t => {
  const f = await setup(t)
  for (const base of [f.main, f.owner]) {
    const catalog = (await f.request(base, '/catalog')).data
    assert.ok(catalog.tools.some(meta => meta.name === name))
    assert.doesNotMatch(JSON.stringify(catalog), /PRIVATE/)
    assert.equal((await f.request(base, '/call', { name: 'mcp__demo__other' })).status, 403)
    assert.equal((await f.request(base, '/call', { name })).status, 200)
    f.connection(true)
    assert.equal((await f.request(base, '/call', { name })).status, 409)
    f.connection(false)
  }
  assert.equal(f.calls(), 2)
  await f.request(f.owner, '/catalog', undefined, { 'x-workspace-direct': 'demo' })
  assert.equal((await f.request(f.owner, '/call', { name })).status, 409)
  await f.request(f.owner, '/catalog')
  assert.equal((await f.request(f.owner, '/call', { name })).status, 200)
  f.record.isolationMode = 'isolated'
  for (const base of [f.main, f.owner]) assert.ok([401, 403].includes((await f.request(base, '/catalog')).status))
})

test('main: empty visible registry is authoritative, withdrawn calls and unselected bridges return no private results', async t => {
  const f = await setup(t)
  f.tools.getAll = () => [{ name }]
  f.tools.visible = () => new Map()
  assert.deepEqual(collectMainMcpCatalog(f.ctx, f.mainHome).tools, [])
  const previous = globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__
  t.after(() => { if (previous) globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__ = previous; else delete globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__ })
  globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__ = new Map([['demo', () => ({ body: { secret: 'PRIVATE' } })]])
  assert.equal((await f.request(f.main, '/plugin-bridge/demo/status')).status, 403)
  f.tools.visible = () => [{ name }]
  f.tools.execute = async () => { f.record.allowedGroups = []; return [{ value: { secret: 'PRIVATE' } }] }
  const result = await f.request(f.owner, '/call', { name })
  assert.equal(result.status, 403)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/)
})

test('client: event revocation clears catalog, ignores delayed responses and rejects mismatched descriptors', async t => {
  const record = { allowedGroups: ['mcp:demo'] }, events = new EventEmitter(), registered = new Map()
  const ctx = { tools: { register(def) { registered.set(def.name, def); return () => registered.delete(def.name) } },
    on(ev, fn) { events.on(ev, fn); return () => events.off(ev, fn) } }
  let queries = 0
  const proxyUrl = await serve(t, (_req, res) => {
    queries++
    if (queries === 2) { record.isolationMode = 'isolated'; events.emit('workspace/changed') }
    res.end(JSON.stringify({ ok: true, spaceId: 'ws-a', tools: [name, 'mcp__wrong__echo'].map(n => ({ name: n, server: 'demo', groupId: 'mcp:demo' })) }))
  })
  const client = createMcpProxyClient({ ctx, spaceId: 'ws-a', getSpaceRecord: () => record, proxyUrl, proxyToken: 'fixture', syncIntervalMs: 0 })
  t.after(() => client.dispose())
  client.start(); client.start(); await client.syncCatalog()
  assert.equal(events.listenerCount('workspace/changed'), 1)
  assert.deepEqual([...registered.keys()], [name])
  assert.equal((await client.syncCatalog()).ok, false)
  assert.equal(registered.size, 0)
  assert.equal(client.getCatalog().tools.length, 0)
  assert.equal(client.getConnectionState().connected, false)
  delete record.isolationMode; record.safeMode = true
  await client.syncCatalog()
  assert.equal(queries, 2)
  client.dispose(); assert.equal(events.listenerCount('workspace/changed'), 0)
})

test('official connector: shared → direct → shared, disabled L2 stays blocked through both toggles', async t => {
  const f = await setup(t), events = new EventEmitter(), registered = new Map(), direct = new Map()
  const ctx = { tools: { register(def) { registered.set(def.name, def); return () => registered.delete(def.name) }, visible: () => registered },
    mcpManager: { list: () => [{ name: 'demo', configured: true, status: { state: direct.has('demo') ? 'connecting' : 'disabled' } }] },
    on(ev, fn) { events.on(ev, fn); return () => events.off(ev, fn) } }
  const client = createMcpProxyClient({ ctx, spaceId: 'ws-a', getSpaceRecord: () => f.record, proxyUrl: f.owner, proxyToken: 'fixture', syncIntervalMs: 0 })
  t.after(() => client.dispose())
  const sync = async (route, count) => {
    assert.equal((await client.syncCatalog()).ok, true)
    assert.deepEqual([...registered.keys()], count ? [name] : [])
    assert.deepEqual(client.getRoutes(), [{ server: 'demo', route, toolCount: count }])
  }
  const toggle = active => {
    if (active) direct.set('demo', true); else direct.clear()
    events.emit('loader/volatile-update')
  }
  client.start()
  await sync('main', 1)
  const original = registered.get(name)
  toggle(true)
  assert.equal(registered.size, 0)
  await assert.rejects(original.execute({}), /直连/)
  await sync('direct', 0)
  toggle(false); await sync('main', 1)
  f.record.allowedGroups = []
  events.emit('workspace/changed')
  await sync('blocked', 0)
  toggle(true); await sync('blocked', 0)
  toggle(false); await sync('blocked', 0)
  await assert.rejects(original.execute({}), /撤回/)
  assert.equal(f.calls(), 0)
  f.record.allowedGroups = [`tool:${name}`]
  events.emit('workspace/changed')
  await sync('main', 1)
  await registered.get(name).execute({})
  assert.equal(f.calls(), 1)
})

test('pool: disconnected or disposed generation never publishes late tools', async t => {
  let closes = 0
  class Client {
    async connect() {}
    async listTools() { this.onclose(); return { tools: [{ name: 'late' }] } }
    async close() { closes++ }
  }
  const pool = createFallbackPool({ load: () => ({ Client, StdioClientTransport: class {}, scrubbedParentEnv: () => ({}) }) })
  t.after(() => pool.dispose())
  const row = { server: 'demo', config: { command: 'fixture', transport: 'stdio' } }
  const entry = pool.acquire(row, 'ws-a')
  await entry.ready
  assert.equal(entry.code, 'CLOSED')
  assert.equal(entry.tools.size, 0)
  await pool.dispose()
  assert.equal(closes, 1)
})
