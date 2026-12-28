/**
 * 1.7 共享连接器服务（task-59）专项验收：真实临时数据目录 + 临时回环 HTTP，不动真实安装/档案。
 * 覆盖：center 绑定解析（main / 空间来源 / 池自有来源）、主动关来源→断开→手动恢复、
 * 同名直连暂停且关闭直连不自动切回、来源退出接管与重新上线可重连、scoped 拒绝、
 * owner 池多来源键与单航班、客户端状态/恢复、真实 SDK stdio 运行。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createSharedServices, isRealRegistry } from '../lib/hall/services.js'
import { createFallbackPool, poolEntryKey, serviceReason } from '../lib/hall/services-pool.js'
import { createMcpProxyClient } from '../lib/mcp-proxy-client.js'
import {
  resolveConnectorPlan, createRecoveryStore, capturePoolSource, readPoolStore, captureSourceSnapshot,
  resolvePoolConfig, readSpaceMcpConfig, legacySelected,
} from '../lib/center-mcp.js'

const PREFIX = '/dsh-isolated-workspaces/mcp-proxy'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
}
async function serve(t, handler) {
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  return `http://127.0.0.1:${server.address().port}`
}

function fakeSdk(counts, definitions = ['echo', 'other']) {
  class Client {
    constructor() { this.closed = false }
    async connect(transport) { counts.open++; this.transport = transport; counts.connects.push(transport.command || 'http') }
    async listTools() { return { tools: definitions.map(name => ({ name, inputSchema: { type: 'object', properties: {} } })) } }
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

function makeCenter(rows, configs = {}) {
  const state = { rows, applied: [] }
  return {
    state,
    list({ human } = {}) {
      if (human !== true) return []
      return state.rows.map(r => ({ ...r, bindings: (r.bindings || []).map(b => ({ ...b })) }))
    },
    get: id => state.rows.find(r => r.id === id) || null,
    apply(input) {
      state.applied.push(input)
      if (input.action === 'enable' && input.targetId) {
        const row = state.rows.find(r => r.id === input.id)
        const binding = row?.bindings?.find(b => b.spaceId === input.targetId)
        if (!binding) return { ok: false, code: 'not-found', error: 'binding not found' }
        binding.enabled = input.enabled !== false
        binding.status = binding.enabled ? 'active' : 'paused'
        return { ok: true }
      }
      return { ok: false, error: 'unsupported' }
    },
    internal: {
      mcpConfig({ id, name }) {
        const config = configs[id] ?? configs[name]
        return config ? { ok: true, config: structuredClone(config) } : { ok: false, error: 'not found' }
      },
    },
  }
}

async function makeFixture(t, { rows = [], mainRows = [], spacePatches = {}, spaces = [], sdk = true, loadSdk = null, installAnchor = null } = {}) {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hall-next-mcp-'))
  t.after(() => safeRemoveDir(mainHome))
  if (mainRows.length) write(path.join(mainHome, 'profiles', 'desktop', 'cordis.patch.yml'), mainRows)
  for (const [id, patch] of Object.entries(spacePatches)) write(path.join(mainHome, 'workspaces', id, 'profiles', 'web', 'cordis.patch.yml'), patch)
  const map = new Map(spaces.map(s => [s.id, { allowedGroups: [], plugins: [], isolationMode: 'normal', ...s }]))
  const registry = {
    mainHome,
    get: id => map.get(id) || null,
    list: () => [...map.values()],
    update: (id, patch) => { const next = { ...map.get(id), ...patch }; map.set(id, next); return next },
  }
  const instances = new Map(spaces.map(s => [s.id, { state: 'running', isolationMode: 'normal', safeMode: false, mcpProxyToken: `tok-${s.id}` }]))
  const hostManager = new EventEmitter()
  hostManager.instances = instances
  hostManager.verifyMcpProxyToken = (id, token) => instances.get(id)?.mcpProxyToken === token
  hostManager.reload = async () => {}
  const center = makeCenter(rows)
  const counts = { open: 0, close: 0, call: 0, connects: [] }
  const effectiveLoad = loadSdk || (sdk === false ? undefined : () => fakeSdk(counts))
  let origin = ''
  const services = createSharedServices({ registry, hostManager, installAnchor, getMainProxyUrl: () => origin, ...(effectiveLoad ? { loadSdk: effectiveLoad } : {}), center })
  const owner = (await serve(t, services.handler)) + PREFIX
  t.after(() => services.dispose())
  const request = async (route, body, { id = 'ws-a', token = `tok-${id}`, extra = {}, base = owner } = {}) => {
    const res = await fetch(base + route, {
      headers: { 'x-workspace-id': id, 'x-workspace-token': token, ...extra },
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, data: await res.json() }
  }
  return { mainHome, registry, map, instances, hostManager, center, counts, services, owner, request,
    setOrigin: next => { origin = next; services.mainChanged() } }
}

const centerRow = (name, sourceId, bindings, extra = {}) => ({
  id: `${sourceId}:mcp:${encodeURIComponent(name)}`, kind: 'mcp', name, sourceId, version: '', visibility: 'public',
  enabled: true, modes: ['shared', 'independent'], bindings, ...extra,
})
const bind = (spaceId, extra = {}) => ({ spaceId, mode: 'shared', enabled: true, status: 'active', ...extra })
const patchRow = (server, extra = {}, disabled = false) => ({
  id: `mcp-server-${server}`, name: '@deepseek-ai/dsh-mcp-manager/server', ...(disabled ? { disabled: true } : {}),
  config: { serverName: server, transport: 'stdio', command: `cmd-${server}`, ...extra },
})

// ─────────────────────────────────────────────────────────────────────────────

test('resolveConnectorPlan: 只认 active shared 绑定；旧白名单仅补未提及的服务器；scoped/冲突/独立档', () => {
  const mainRows = ['demo', 'legacyonly', 'paused1', 'off1', 'scoped1', 'indie', 'dup'].map(server => ({ server, id: `mcp-server-${server}`, config: { command: 'x' }, mainDisabled: false }))
  const rows = [
    centerRow('demo', 'main', [bind('ws-a')]),
    centerRow('paused1', 'main', [bind('ws-a', { enabled: false, status: 'paused' })]),
    centerRow('off1', 'ws-b', [bind('ws-a', { enabled: true, status: 'offline' })]),
    centerRow('scoped1', 'main', [bind('ws-a', { mode: 'scoped' })]),
    centerRow('indie', 'main', [bind('ws-a', { mode: 'independent' })]),
    centerRow('dup', 'ws-b', [bind('ws-a')]),
    centerRow('dup', 'pool', [bind('ws-a')]),
    centerRow('other', 'ws-b', [bind('ws-zzz')]), // 别的空间的绑定不得泄露给 ws-a
  ]
  const space = { id: 'ws-a', allowedGroups: ['mcp:*', 'tool:mcp__legacyonly__echo'], isolationMode: 'normal' }
  const plan = resolveConnectorPlan({ rows, mainRows, spaceId: 'ws-a', space, direct: {} })
  const by = new Map(plan.candidates.map(c => [c.server, c]))
  assert.equal(by.get('demo').origin, 'center')
  assert.equal(by.get('demo').sourceId, 'main')
  assert.equal(by.get('paused1').preBlocked, 'BINDING_PAUSED')
  assert.equal(by.get('off1').preBlocked, 'SOURCE_OFF')
  assert.equal(by.get('scoped1').preBlocked, 'SCOPED_UNSUPPORTED')
  assert.equal(by.get('dup').conflict.length, 2)
  assert.equal(by.has('indie'), false, 'independent 由空间自己的副本承接，不走共享服务')
  assert.ok(plan.mentions.has('indie'), '独立档仍然压过旧白名单补回')
  // legacyonly 未被任何绑定提及 → 旧白名单（含 tool: 单工具授权）补回为 legacy 主端共享
  assert.equal(by.get('legacyonly').origin, 'legacy')
  assert.equal(by.has('other'), false)
  assert.equal(legacySelected(space, 'unknown-server'), true, 'mcp:* 通配')
  assert.equal(legacySelected({ allowedGroups: ['mcp:demo'] }, 'unknown-server'), false)
  assert.equal(legacySelected({ allowedGroups: ['mcp:demo'] }, 'demo'), true)
  // 没有任何 center 行（旧测试/未启用资源中心）：全部走旧白名单
  const legacy = resolveConnectorPlan({ rows: [], mainRows, spaceId: 'ws-a', space, direct: { demo: {} } })
  const legacyBy = new Map(legacy.candidates.map(c => [c.server, c]))
  assert.equal(legacyBy.get('demo'), undefined, '旧行为：有直连时静默让位')
  assert.equal(legacyBy.get('legacyonly').origin, 'legacy')
  assert.equal(legacy.mentions.size, 0)
  // 资源中心显式解绑（tombstone）抑制旧白名单补回
  const suppressed = resolveConnectorPlan({ rows: [], mainRows, spaceId: 'ws-a', space: { id: 'ws-a', allowedGroups: ['mcp:legacyonly'] }, direct: {}, isLegacySuppressed: server => server === 'legacyonly' })
  assert.equal(suppressed.candidates.some(c => c.server === 'legacyonly'), false)
})

test('center-mcp 存储：池快照 0600、内部优先、恢复闸门与重连标记', t => {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hall-next-mcp-store-'))
  t.after(() => safeRemoveDir(mainHome))
  const config = { transport: 'stdio', command: 'cmd-snapshot', env: { SECRET_TOKEN: 'fixture-only-not-real' } }
  assert.equal(capturePoolSource({ mainHome, id: 'pool:mcp:poolmcp', name: 'poolmcp', config, capturedFrom: 'main' }).ok, true)
  const store = readPoolStore({ mainHome })
  assert.deepEqual(store.pool['pool:mcp:poolmcp'].config, config)
  const file = path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'mcp-pool-sources.json')
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  // center.internal.mcpConfig 优先于本地快照
  const internalConfig = { transport: 'stdio', command: 'cmd-internal' }
  const center = makeCenter([], { 'pool:mcp:poolmcp': internalConfig })
  assert.deepEqual(resolvePoolConfig({ row: { id: 'pool:mcp:poolmcp', name: 'poolmcp' }, center, store }).config, internalConfig)
  // 内部接口没有时退回本地快照；两者都没有 → MISSING
  assert.deepEqual(resolvePoolConfig({ row: { id: 'pool:mcp:poolmcp', name: 'poolmcp' }, center: makeCenter([]), store }).config, config)
  const modern=makeCenter([])
  modern.internal.linkedMcp=()=>({ok:false})
  for(const code of ['DISABLED','SOURCE_HIDDEN','CONFIG_UNAVAILABLE']){
    modern.internal.mcpConfig=()=>({ok:false,code})
    assert.deepEqual(resolvePoolConfig({row:{id:'pool:mcp:poolmcp',name:'poolmcp'},center:modern,store}),{ok:false,code})
  }
  assert.equal(resolvePoolConfig({row:{id:'pool:mcp:other',name:'poolmcp'},center:makeCenter([]),store}).ok,false)
  assert.equal(resolvePoolConfig({ row: { id: 'pool:mcp:none', name: 'none' }, center: makeCenter([]), store }).code, 'MISSING')
  // 来源配置快照只在变化时写入
  assert.equal(captureSourceSnapshot({ mainHome, sourceId: 'ws-b', name: 'shared1', config }).ok, true)
  assert.equal(captureSourceSnapshot({ mainHome, sourceId: 'ws-b', name: 'shared1', config }).unchanged, true)
  // 恢复闸门持久化
  const recovery = createRecoveryStore({ mainHome })
  assert.equal(recovery.setHold({ spaceId: 'ws-a', sourceId: 'ws-b', server: 'shared1', rowId: 'ws-b:mcp:shared1', reason: 'direct' }), true)
  assert.equal(recovery.setHold({ spaceId: 'ws-a', sourceId: 'ws-b', server: 'shared1', rowId: 'ws-b:mcp:shared1', reason: 'direct' }), false)
  assert.equal(recovery.getHold('ws-a', 'ws-b', 'shared1').reason, 'direct')
  const reloaded = createRecoveryStore({ mainHome })
  assert.equal(reloaded.getHold('ws-a', 'ws-b', 'shared1').reason, 'direct')
  assert.equal(reloaded.pruneHolds('ws-a', new Set(['ws-a\u0000ws-b\u0000shared1'])), false)
  assert.equal(reloaded.pruneHolds('ws-a', new Set()), true)
  assert.equal(reloaded.getHold('ws-a', 'ws-b', 'shared1'), null)
  assert.equal(reloaded.setReconnect({ spaceId: 'ws-a', sourceId: 'ws-b', server: 'shared1' }), true)
  assert.equal(reloaded.setReconnect({ spaceId: 'ws-a', sourceId: 'ws-b', server: 'shared1' }), false)
  assert.ok(reloaded.getReconnect('ws-a', 'ws-b', 'shared1'))
  assert.equal(reloaded.clearReconnect('ws-a', 'ws-b', 'shared1'), true)
  // isRealRegistry 只承认真实类，桩对象不触发动态导入
  assert.equal(isRealRegistry({ mainHome, get() {}, list() {}, update() {} }), false)
})

test('owner 绑定：空间来源 + 池自有来源 → 主动关来源断开通知 → 手动恢复；退出接管/重新上线可重连；scoped/冲突/隐身', async t => {
  const poolConfig = { transport: 'stdio', command: 'cmd-pool-only' }
  const rows = [
    centerRow('shared1', 'ws-b', [bind('ws-a'), bind('ws-c')]),
    centerRow('poolmcp', 'pool', [bind('ws-a'), bind('ws-c')]),
    centerRow('scoped1', 'main', [bind('ws-a', { mode: 'scoped' })]),
    centerRow('conflict', 'ws-b', [bind('ws-a')]),
    centerRow('conflict', 'pool', [bind('ws-a')]),
    centerRow('indie', 'ws-b', [bind('ws-a', { mode: 'independent' })]),
  ]
  const spaces = [
    { id: 'ws-a', allowedGroups: ['mcp:*'] },
    { id: 'ws-b' },
    { id: 'ws-c', allowedGroups: ['mcp:*'] },
  ]
  const spacePatches = {
    'ws-b': [patchRow('shared1'), patchRow('conflict'), patchRow('indie')],
  }
  const f = await makeFixture(t, { rows, spacePatches, spaces })
  capturePoolSource({ mainHome: f.mainHome, id: 'pool:mcp:poolmcp', name: 'poolmcp', config: poolConfig })
  capturePoolSource({ mainHome: f.mainHome, id: 'pool:mcp:conflict', name: 'conflict', config: { transport: 'stdio', command: 'cmd-conflict-pool' } })

  // 1) 目录：空间来源与池自有来源都由 owner 池按来源配置建立连接，工具只来自授权绑定
  let r = await f.request('/catalog')
  assert.equal(r.status, 200)
  let names = r.data.tools.map(x => x.name).sort()
  assert.deepEqual(names, ['mcp__poolmcp__echo', 'mcp__poolmcp__other', 'mcp__shared1__echo', 'mcp__shared1__other'])
  const conn = server => r.data.services.connectors.find(c => c.server === server)
  assert.equal(conn('shared1').state, 'online')
  assert.equal(conn('shared1').sourceId, 'ws-b')
  assert.equal(conn('shared1').host, 'owner-pool')
  assert.equal(conn('poolmcp').state, 'online')
  assert.equal(conn('poolmcp').sourceId, 'pool')
  assert.equal(conn('scoped1').state, 'unsupported')
  assert.equal(conn('scoped1').code, 'SCOPED_UNSUPPORTED')
  assert.equal(conn('conflict').state, 'conflict')
  assert.equal(conn('conflict').code, 'NAME_CONFLICT')
  assert.equal(conn('indie'), undefined)
  assert(!JSON.stringify(r.data).includes('cmd-pool-only'), '原始配置/命令不得进入目录')
  assert(!JSON.stringify(r.data).includes('cmd-shared1'))
  assert.equal(f.counts.open, 2, '两个来源各一条连接；scoped/冲突/独立不建连')
  // 第二个使用者共享同一条池连接（同一 sourceId+server 单航班），不重复起进程
  const rC = await f.request('/catalog', null, { id: 'ws-c' })
  assert.equal(rC.status, 200)
  assert.deepEqual(rC.data.tools.map(x => x.name).sort(), names)
  assert.equal(f.counts.open, 2)
  // 2) 调用分别落到各自来源配置
  let call = await f.request('/call', { name: 'mcp__shared1__echo', arguments: { x: 1 } })
  assert.equal(call.status, 200)
  assert.equal(call.data.value.content[0].text, 'cmd-shared1:echo:{"x":1}')
  call = await f.request('/call', { name: 'mcp__poolmcp__echo' })
  assert.equal(call.data.value.content[0].text, 'cmd-pool-only:echo:{}')
  assert.equal((await f.request('/call', { name: 'mcp__scoped1__echo' })).data.code, 'SCOPED_UNSUPPORTED')
  assert.equal((await f.request('/call', { name: 'mcp__conflict__echo' })).status, 409)
  assert.equal((await f.request('/call', { name: 'mcp__indie__echo' })).status, 503)

  // 3) 来源空间宿主退出 → 资源中心池接管继续服务（不打断）；重新上线 → 可重新连接，不自动切走
  f.instances.get('ws-b').state = 'stopped'
  r = await f.request('/catalog')
  assert.equal(conn('shared1').state, 'takeover')
  assert.equal(conn('shared1').takeover, true)
  call = await f.request('/call', { name: 'mcp__shared1__echo' })
  assert.equal(call.status, 200)
  assert.equal(call.data.value.content[0].text, 'cmd-shared1:echo:{}')
  f.instances.get('ws-b').state = 'running'
  r = await f.request('/catalog')
  assert.equal(conn('shared1').reconnectAvailable, true)
  assert.equal(conn('shared1').recoverable, true)
  let rec = await f.request('/connector/recover', { server: 'shared1' })
  assert.equal(rec.status, 200)
  assert.equal(rec.data.ok, true)
  r = await f.request('/catalog')
  assert.equal(conn('shared1').reconnectAvailable, false)

  // 4) 主动关来源（行停用）→ 依赖者立即离线并带通知，调用被拒；重新开启后保持 manual，需主动恢复
  const sharedRow = rows.find(x => x.id === 'ws-b:mcp:shared1')
  sharedRow.enabled = false
  r = await f.request('/catalog')
  assert.equal(conn('shared1').state, 'off')
  assert.equal(conn('shared1').code, 'SOURCE_OFF')
  assert.equal(conn('shared1').notify, true)
  assert(!r.data.tools.some(x => x.name.startsWith('mcp__shared1__')))
  assert(r.data.services.notices.some(c => c.server === 'shared1' && c.code === 'SOURCE_OFF'))
  call = await f.request('/call', { name: 'mcp__shared1__echo' })
  assert.equal(call.status, 503)
  assert.equal(call.data.code, 'SOURCE_OFF')
  sharedRow.enabled = true
  r = await f.request('/catalog')
  assert.equal(conn('shared1').state, 'manual', '来源重开不得自动恢复')
  assert.equal(conn('shared1').code, 'MANUAL_RECOVERY_REQUIRED')
  assert.equal(conn('shared1').recoverable, true)
  assert(!r.data.tools.some(x => x.name.startsWith('mcp__shared1__')))
  call = await f.request('/call', { name: 'mcp__shared1__echo' })
  assert.equal(call.status, 503)
  assert.equal(call.data.code, 'MANUAL_RECOVERY_REQUIRED')
  rec = await f.request('/connector/recover', { server: 'shared1' })
  assert.equal(rec.data.ok, true)
  r = await f.request('/catalog')
  assert.equal(conn('shared1').state, 'online')
  assert(r.data.tools.some(x => x.name === 'mcp__shared1__echo'))
  assert.equal((await f.request('/call', { name: 'mcp__shared1__echo' })).status, 200)

  // 5) 空间隐身：直供连接暂停（绑定仍 active 也算不可用）
  f.map.get('ws-b').instancePolicy = { outbound: 'collab', inbound: 'hidden', features: {} }
  r = await f.request('/catalog')
  assert.equal(conn('shared1').state, 'off')
  assert.equal(conn('shared1').code, 'SOURCE_HIDDEN')
  call = await f.request('/call', { name: 'mcp__shared1__echo' })
  assert.equal(call.status, 503)
  delete f.map.get('ws-b').instancePolicy
  await f.request('/connector/recover', { server: 'shared1' })
  r = await f.request('/catalog')
  assert.equal(conn('shared1').state, 'online')

  // 6) 资源中心已暂停的绑定（来源重开后）：owner 不自动恢复；手动恢复通过 center.apply enable 解除
  const poolRow = rows.find(x => x.id === 'pool:mcp:poolmcp')
  poolRow.bindings[0] = { spaceId: 'ws-a', mode: 'shared', enabled: false, status: 'paused' }
  r = await f.request('/catalog')
  assert.equal(conn('poolmcp').state, 'manual')
  assert.equal(conn('poolmcp').blockedBy, 'binding')
  assert.equal(conn('poolmcp').recoverable, true)
  assert(!r.data.tools.some(x => x.name.startsWith('mcp__poolmcp__')))
  const beforeApply = f.center.state.applied.length
  rec = await f.request('/connector/recover', { server: 'poolmcp' })
  assert.equal(rec.data.ok, true)
  assert.equal(f.center.state.applied.length, beforeApply + 1)
  assert.deepEqual(f.center.state.applied.at(-1), { action: 'enable', id: 'pool:mcp:poolmcp', targetId: 'ws-a', enabled: true })
  r = await f.request('/catalog')
  assert.equal(conn('poolmcp').state, 'online')
  assert(r.data.tools.some(x => x.name === 'mcp__poolmcp__echo'))
  // 绑定 offline（来源仍关）：手动恢复不得绕过，也不调用 center.apply
  poolRow.bindings[0] = { spaceId: 'ws-a', mode: 'shared', enabled: false, status: 'offline' }
  r = await f.request('/catalog')
  assert.equal(conn('poolmcp').state, 'off')
  assert.equal(conn('poolmcp').recoverable, false)
  const appliedBefore = f.center.state.applied.length
  rec = await f.request('/connector/recover', { server: 'poolmcp' })
  assert.equal(rec.data.ok, true)
  assert.equal(f.center.state.applied.length, appliedBefore)
  assert.equal((await f.request('/catalog')).data.services.connectors.find(c => c.server === 'poolmcp').state, 'off')
  // 垃圾请求校验
  assert.equal((await f.request('/connector/recover', { server: '../bad' })).status, 400)
  assert.equal((await f.request('/connector/recover', {}, { id: 'ws-a', token: 'bad' })).status, 401)
})

test('同名直连暂停（持久直连）→ 关闭直连不自动切回 → 手动恢复；运行时直连提示仅瞬时让位', async t => {
  const rows = [centerRow('shared1', 'ws-b', [bind('ws-a')])]
  const spaces = [{ id: 'ws-a', allowedGroups: ['mcp:*'] }, { id: 'ws-b' }]
  const f = await makeFixture(t, { rows, spaces, spacePatches: { 'ws-b': [patchRow('shared1')] } })
  const conn = r => r.data.services.connectors.find(c => c.server === 'shared1')

  // 无直连：在线
  let r = await f.request('/catalog')
  assert.equal(conn(r).state, 'online')
  assert(r.data.tools.some(x => x.name === 'mcp__shared1__echo'))

  // 写入同名官方直连（持久）→ 共享暂停（不建池连接），调用 409 DIRECT
  write(path.join(f.mainHome, 'workspaces', 'ws-a', 'profiles', 'web', 'cordis.patch.yml'), [patchRow('shared1')])
  r = await f.request('/catalog')
  assert.equal(conn(r).state, 'paused')
  assert.equal(conn(r).code, 'DIRECT_PAUSED')
  assert.equal(conn(r).blockedBy, 'direct')
  assert(!r.data.tools.some(x => x.name.startsWith('mcp__shared1__')))
  let call = await f.request('/call', { name: 'mcp__shared1__echo' })
  assert.equal(call.status, 409)
  assert.equal(call.data.code, 'DIRECT')

  // 关闭直连（撤下行）→ 不自动切回，进入 manual，工具仍不注册；直到使用者主动恢复
  write(path.join(f.mainHome, 'workspaces', 'ws-a', 'profiles', 'web', 'cordis.patch.yml'), [])
  r = await f.request('/catalog')
  assert.equal(conn(r).state, 'manual')
  assert.equal(conn(r).code, 'MANUAL_RECOVERY_REQUIRED')
  assert.equal(conn(r).blockedBy, 'direct')
  assert.equal(conn(r).recoverable, true)
  assert(!r.data.tools.some(x => x.name.startsWith('mcp__shared1__')))
  call = await f.request('/call', { name: 'mcp__shared1__echo' })
  assert.equal(call.status, 503)
  assert.equal(call.data.code, 'MANUAL_RECOVERY_REQUIRED')
  const rec = await f.request('/connector/recover', { server: 'shared1' })
  assert.equal(rec.data.ok, true)
  r = await f.request('/catalog')
  assert.equal(conn(r).state, 'online')
  assert.equal((await f.request('/call', { name: 'mcp__shared1__echo' })).status, 200)

  // 运行时直连提示（x-workspace-direct）：瞬时暂停，不形成持久闸门，提示消失即恢复
  r = await f.request('/catalog', null, { extra: { 'x-workspace-direct': 'shared1' } })
  assert.equal(conn(r).state, 'paused')
  assert.equal(conn(r).recoverable, false)
  assert(!r.data.tools.some(x => x.name.startsWith('mcp__shared1__')))
  r = await f.request('/catalog')
  assert.equal(conn(r).state, 'online', '运行时提示消失后旧行为自动恢复共享')
  assert(r.data.tools.some(x => x.name === 'mcp__shared1__echo'))
})

test('main 来源：主端在线转发 → 主端退出由 owner 池接管 → 主端回来自动回主端；主端行停用需手动恢复；卸载后仍可托管快照', async t => {
  const mainRows = [patchRow('m2', { transport: 'http', url: 'http://127.0.0.1:9/mcp' })]
  mainRows[0].config.transport = 'streamable-http'
  mainRows[0].config.url = 'http://127.0.0.1:9/mcp'
  delete mainRows[0].config.command
  const rows = [centerRow('m2', 'main', [bind('ws-a')])]
  const spaces = [{ id: 'ws-a', allowedGroups: ['mcp:*'] }]
  const f = await makeFixture(t, { rows, mainRows, spaces })
  // 假主端代理：/catalog、/call
  let mainCalls = 0
  const mainUrl = (await serve(t, async (req, res) => {
    const u = new URL(req.url, 'http://x')
    const route = u.pathname.slice(PREFIX.length)
    res.writeHead(200, { 'content-type': 'application/json' })
    if (route === '/catalog') {
      return res.end(JSON.stringify({ ok: true, spaceId: 'ws-a', generatedAt: new Date().toISOString(),
        servers: [{ server: 'm2', groupId: 'mcp:m2', connected: true, toolCount: 1 }],
        tools: [{ name: 'mcp__m2__ping', server: 'm2', rawName: 'ping', groupId: 'mcp:m2', parameters: { type: 'object', properties: {} } }] }))
    }
    if (route === '/call') { mainCalls++; return res.end(JSON.stringify({ ok: true, value: { content: [{ type: 'text', text: 'main:m2' }] } })) }
    res.end(JSON.stringify({ ok: false }))
  })) + PREFIX
  const conn = r => r.data.services.connectors.find(c => c.server === 'm2')

  f.setOrigin(mainUrl)
  let r = await f.request('/catalog')
  assert.equal(r.data.services.source, 'main')
  assert.equal(conn(r).state, 'online')
  assert.equal(conn(r).host, 'main')
  assert.deepEqual(r.data.tools.map(x => x.name), ['mcp__m2__ping'])
  let call = await f.request('/call', { name: 'mcp__m2__ping' })
  assert.equal(call.data.value.content[0].text, 'main:m2')
  assert.equal(mainCalls, 1)
  assert.equal(f.counts.open, 0, '主端在线时不另起池连接')

  // 主端退出（应用级）：owner 池按主端配置接管，目录继续可用
  f.setOrigin('')
  r = await f.request('/catalog')
  assert.equal(r.data.services.source, 'owner')
  assert.equal(conn(r).state, 'takeover')
  assert.equal(conn(r).host, 'owner-pool')
  assert.equal(conn(r).takeover, true)
  assert.deepEqual(r.data.tools.map(x => x.name).sort(), ['mcp__m2__echo', 'mcp__m2__other'])
  call = await f.request('/call', { name: 'mcp__m2__echo' })
  assert.equal(call.status, 200)
  assert.equal(call.data.value.content[0].text, 'http:echo:{}')
  assert.equal(f.counts.open, 1)

  // 主端回来：新调用立即回主端（1.6 兼容行为）
  f.setOrigin(mainUrl)
  r = await f.request('/catalog')
  assert.equal(conn(r).state, 'online')
  assert.equal(conn(r).host, 'main')
  call = await f.request('/call', { name: 'mcp__m2__ping' })
  assert.equal(call.data.value.content[0].text, 'main:m2')
  assert.equal(mainCalls, 2)

  // 主端行主动停用（官方来源关闭）→ 断开；重新开启 → manual，手动恢复后在线
  write(path.join(f.mainHome, 'profiles', 'desktop', 'cordis.patch.yml'), [{ ...patchRow('m2'), disabled: true }])
  r = await f.request('/catalog')
  assert.equal(conn(r).state, 'off')
  assert.equal(conn(r).code, 'DISABLED')
  assert.equal(conn(r).notify, true)
  call = await f.request('/call', { name: 'mcp__m2__ping' })
  assert.equal(call.status, 503)
  assert.equal(call.data.code, 'DISABLED')
  write(path.join(f.mainHome, 'profiles', 'desktop', 'cordis.patch.yml'), [mainRows[0]])
  r = await f.request('/catalog')
  assert.equal(conn(r).state, 'manual')
  assert.equal(conn(r).code, 'MANUAL_RECOVERY_REQUIRED')
  assert.equal((await f.request('/connector/recover', { server: 'm2' })).data.ok, true)
  r = await f.request('/catalog')
  assert.equal(conn(r).state, 'online')
  assert.equal(conn(r).host, 'main')

  // 主端卸载该 MCP（配置消失）但已被资源中心收录：按最近可用配置快照由 owner 池托管，不假装主端仍在提供
  write(path.join(f.mainHome, 'profiles', 'desktop', 'cordis.patch.yml'), [])
  r = await f.request('/catalog')
  assert.equal(conn(r).state, 'takeover')
  assert.equal(conn(r).host, 'owner-pool')
  assert.deepEqual(r.data.tools.map(x => x.name).sort(), ['mcp__m2__echo', 'mcp__m2__other'])
  assert(!r.data.tools.some(x => x.name === 'mcp__m2__ping'), '主端卸载后不得继续把主端旧目录当作可用')
  call = await f.request('/call', { name: 'mcp__m2__echo' })
  assert.equal(call.status, 200)
  assert.equal(call.data.value.content[0].text, 'http:echo:{}')
})

test('pool 多来源：同 server 名不同来源各自单航班、租约按键释放；legacy 调用缺省 main', async t => {
  const counts = { open: 0, close: 0, call: 0, connects: [] }
  const pool = createFallbackPool({ installAnchor: null, mainHome: os.tmpdir(), load: () => fakeSdk(counts) })
  t.after(() => pool.dispose())
  const a = pool.acquire({ sourceId: 'ws-b', server: 'demo', config: { transport: 'stdio', command: 'cmd-b' } }, 'ws-a')
  const b = pool.acquire({ sourceId: 'pool', server: 'demo', config: { transport: 'stdio', command: 'cmd-pool' } }, 'ws-a')
  const legacy = pool.acquire({ server: 'demo', config: { transport: 'stdio', command: 'cmd-main' } }, 'ws-a')
  await Promise.all([a.ready, b.ready, legacy.ready])
  assert.equal(counts.open, 3)
  assert.equal(new Set([a.key, b.key, legacy.key]).size, 3)
  assert.equal(poolEntryKey('main', 'demo'), legacy.key)
  const na = [...a.tools.keys()][0]
  assert.equal((await pool.call(a, na, {}, new AbortController().signal)).content[0].text, 'cmd-b:echo:{}')
  assert.equal((await pool.call(b, na, {}, new AbortController().signal)).content[0].text, 'cmd-pool:echo:{}')
  assert.equal((await pool.call(legacy, na, {}, new AbortController().signal)).content[0].text, 'cmd-main:echo:{}')
  // 只保留 ws-b 来源：其他两来源的 ws-a 租约释放并关闭
  pool.release('ws-a', new Set([a.key]))
  await delay(20)
  assert.equal(counts.close, 2)
  assert.equal(counts.open, 3)
  // 即使同 server 名相同，不同来源的租约互不影响；legacy 以 server 名集合释放仍只匹配 main
  const c = pool.acquire({ sourceId: 'pool', server: 'demo', config: { transport: 'stdio', command: 'cmd-pool' } }, 'ws-b')
  await c.ready
  pool.release('ws-a', new Set(['demo']))
  await delay(20)
  assert.equal(a.abort.signal.aborted, true)
  // 兼容旧 release(serverName) 只保留 main 来源的条目
  const m2 = pool.acquire({ server: 'other', config: { transport: 'stdio', command: 'cmd-other' } }, 'ws-a')
  await m2.ready
  pool.release('ws-a', new Set(['other']))
  await delay(20)
  assert.equal(m2.abort.signal.aborted, false)
})

test('客户端：connector 状态驱动注册/路由/调用拦截；被动断开立即报错并刷新；主动恢复后重新注册', async t => {
  const state = { mode: 'online', reason: null, code: null, httpStatus: 200, callMode: 'ok', recoverCalls: 0 }
  const proxy = (await serve(t, async (req, res) => {
    const u = new URL(req.url, 'http://x')
    if (u.pathname === PREFIX + '/catalog') {
      if (state.httpStatus !== 200) { res.writeHead(state.httpStatus, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'denied' })) }
      const online = state.mode === 'online' || state.mode === 'takeover'
      const connectors = [{ server: 'demo', sourceId: 'ws-b', rowId: 'ws-b:mcp:demo', origin: 'center', mode: 'shared', state: state.mode,
        code: state.code, host: online ? 'owner-pool' : null, takeover: state.mode === 'takeover', reconnectAvailable: false,
        recoverable: state.mode === 'manual', notify: !online, reason: state.reason }]
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ ok: true, spaceId: 'ws-a', generatedAt: new Date().toISOString(),
        servers: [{ server: 'demo', groupId: 'mcp:demo', connected: online, toolCount: online ? 1 : 0 }],
        tools: online ? [{ name: 'mcp__demo__echo', server: 'demo', rawName: 'echo', groupId: 'mcp:demo', parameters: { type: 'object', properties: {} } }] : [],
        services: { source: 'owner', connectors } }))
    }
    if (u.pathname === PREFIX + '/connector/recover' && req.method === 'POST') {
      state.recoverCalls++
      Object.assign(state, { mode: 'online', code: null, reason: null })
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, server: 'demo', state: 'online' }))
    }
    if (u.pathname === PREFIX + '/call' && req.method === 'POST') {
      if (state.callMode === 'SOURCE_OFF') {
        res.writeHead(503, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ ok: false, code: 'SOURCE_OFF', error: 'demo：来源已关闭，依赖者已断开；重新开启后需手动恢复' }))
      }
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, value: { content: [{ type: 'text', text: 'client-ok' }] } }))
    }
    res.writeHead(404); res.end('{}')
  })) + PREFIX

  const registered = new Map(), localTools = new Set(), events = [], space = { allowedGroups: ['mcp:demo'] }
  const ctx = {
    tools: {
      register(def) { registered.set(def.name, def); return () => registered.delete(def.name) },
      visible: () => [...registered.keys(), ...localTools].map(name => ({ definition: { name } })),
    },
  }
  const client = createMcpProxyClient({ ctx, spaceId: 'ws-a', getSpaceRecord: () => space, proxyUrl: proxy, proxyToken: 'fixture', syncIntervalMs: 0,
    onConnectorEvent: event => events.push(event) })
  t.after(() => client.dispose())
  client.start()
  let res = await client.syncCatalog()
  assert.equal(res.ok, true)
  assert.deepEqual([...registered.keys()], ['mcp__demo__echo'])
  assert.deepEqual(client.getRoutes(), [{ server: 'demo', route: 'owner', toolCount: 1 }])
  assert.equal(client.getConnectors()[0].state, 'online')
  const staleDef = registered.get('mcp__demo__echo')

  // 来源关闭 → 目录撤销工具；旧定义调用被拦截；事件通知
  Object.assign(state, { mode: 'off', code: 'SOURCE_OFF', reason: 'demo：来源已关闭，依赖者已断开；重新开启后需手动恢复' })
  res = await client.syncCatalog()
  assert.equal(res.ok, true)
  assert.equal(registered.size, 0)
  assert.deepEqual(client.getRoutes(), [{ server: 'demo', route: 'offline', toolCount: 0 }])
  assert.equal(events.at(-1).type, 'connector-disconnected')
  await assert.rejects(staleDef.execute({}), /来源已关闭/)

  // 来源重开但需手动恢复 → manual 路由；恢复后自动重新拉取目录并注册
  Object.assign(state, { mode: 'manual', code: 'MANUAL_RECOVERY_REQUIRED', reason: 'demo：连接已暂停，需手动恢复' })
  await client.syncCatalog()
  assert.equal(registered.size, 0)
  assert.deepEqual(client.getRoutes(), [{ server: 'demo', route: 'manual', toolCount: 0 }])
  assert.equal(events.at(-1).type, 'connector-needs-recovery')
  assert.equal(client.getConnectors()[0].recoverable, true)
  const recovered = await client.recoverConnector('demo')
  assert.equal(recovered.ok, true)
  assert.equal(state.recoverCalls, 1)
  assert.deepEqual([...registered.keys()], ['mcp__demo__echo'])
  assert.equal(events.at(-1).type, 'connector-restored')

  // 同名直连 → paused 路由（直连工具优先）
  Object.assign(state, { mode: 'paused', code: 'DIRECT_PAUSED', reason: 'demo：本空间已同名直连，共享连接暂停' })
  await client.syncCatalog()
  assert.deepEqual(client.getRoutes(), [{ server: 'demo', route: 'paused', toolCount: 0 }])
  localTools.add('mcp__demo__direct')
  assert.equal((await client.syncCatalog()).ok, true)
  assert.equal(client.getRoutes()[0].route, 'direct')
  localTools.clear()
  Object.assign(state, { mode: 'online', code: null, reason: null })
  await client.syncCatalog()
  assert.deepEqual([...registered.keys()], ['mcp__demo__echo'])

  // 调用时才发现来源刚被关闭（owner 返回 SOURCE_OFF）：报错、本地标记并触发刷新
  const liveDef = registered.get('mcp__demo__echo')
  state.callMode = 'SOURCE_OFF'
  Object.assign(state, { mode: 'off', code: 'SOURCE_OFF', reason: 'demo：来源已关闭，依赖者已断开；重新开启后需手动恢复' })
  await assert.rejects(liveDef.execute({}), /来源已关闭/)
  await delay(30)
  await client.syncCatalog()
  assert.equal(client.getConnectors()[0].state, 'off')
  assert.equal(registered.size, 0)
  state.callMode = 'ok'
  await client.recoverConnector('demo')
  assert.deepEqual([...registered.keys()], ['mcp__demo__echo'])

  // 401：令牌失效清空目录与连接器状态
  state.httpStatus = 401
  res = await client.syncCatalog()
  assert.equal(res.ok, false)
  assert.equal(registered.size, 0)
  assert.deepEqual(client.getConnectors(), [])
})

test('动态导入：桩 registry 不加载 createResourceCenter；真实 registry 首次请求时才加载（模块未就绪则保持旧路径）', async t => {
  // 桩 registry：center 未注入时完全走旧路径，也不调用 createCenter
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hall-next-mcp-stub-'))
  t.after(() => safeRemoveDir(mainHome))
  write(path.join(mainHome, 'profiles', 'desktop', 'cordis.patch.yml'), [patchRow('demo')])
  const counts = { open: 0, close: 0, call: 0, connects: [] }
  const registry = { mainHome, get: () => ({ id: 'ws-a', allowedGroups: ['mcp:demo'], isolationMode: 'normal' }) }
  const hostManager = { verifyMcpProxyToken: () => true, instances: new Map([['ws-a', { state: 'running', isolationMode: 'normal', mcpProxyToken: 't' }]]) }
  let centerFactoryCalls = 0
  const services = createSharedServices({ registry, hostManager, getMainProxyUrl: () => '', loadSdk: () => fakeSdk(counts), createCenter: async () => { centerFactoryCalls++; throw new Error('桩 registry 不应触发 createCenter') } })
  t.after(() => services.dispose())
  // 注意：显式传 createCenter 时 isRealRegistry 仍会拦截桩 registry
  const base = (await serve(t, services.handler)) + PREFIX
  const res = await fetch(base + '/catalog', { headers: { 'x-workspace-id': 'ws-a', 'x-workspace-token': 't' } })
  const data = await res.json()
  assert.equal(res.status, 200)
  assert.equal(data.tools.length, 2)
  assert.equal(centerFactoryCalls, 0)
  assert.equal(services._center(), null)

  // 真实 registry + 真实 resource-center（由 task-55 交付）；模块缺席或依赖未就绪时明确跳过
  const rcPath = path.join(ROOT, 'lib', 'resource-center.js')
  if (!fs.existsSync(rcPath)) { t.diagnostic('resource-center.js 未交付，跳过真实 registry 动态加载用例'); return }
  let WorkspaceRegistry, resourceCenterMod
  try {
    ({ WorkspaceRegistry } = await import('../lib/registry.js'))
    resourceCenterMod = await import('../lib/resource-center.js')
  } catch (error) {
    t.diagnostic(`registry/resource-center 依赖暂未就绪，跳过：${error?.code || error?.message}`)
    return
  }
  const home2 = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hall-next-mcp-real-'))
  t.after(() => safeRemoveDir(home2))
  write(path.join(home2, 'profiles', 'desktop', 'cordis.patch.yml'), [patchRow('demo')])
  const realRegistry = new WorkspaceRegistry({ mainHome: home2 })
  // 空间记录需要真实生成器写出 profile；此处仅验证 center 在首次请求时被动态创建并读到资源中心状态文件
  const rec = realRegistry.create({ id: 'ws-a', name: 'demo', primaryDir: home2, allowedGroups: ['mcp:demo'] })
  assert.equal(rec.id, 'ws-a')
  const realInstances = new Map([['ws-a', { state: 'running', isolationMode: 'normal', mcpProxyToken: 't' }]])
  const hm = { verifyMcpProxyToken: () => true, instances: realInstances }
  const counts2 = { open: 0, close: 0, call: 0, connects: [] }
  const realServices = createSharedServices({ registry: realRegistry, hostManager: hm, installAnchor: null, getMainProxyUrl: () => '', loadSdk: () => fakeSdk(counts2) })
  t.after(() => realServices.dispose())
  assert.equal(realServices._center(), null, '创建时不加载')
  const realBase = (await serve(t, realServices.handler)) + PREFIX
  const res2 = await fetch(realBase + '/catalog', { headers: { 'x-workspace-id': 'ws-a', 'x-workspace-token': 't' } })
  assert.equal(res2.status, 200)
  assert.ok(realServices._center(), '首次请求后已动态加载 createResourceCenter')
  assert.equal(typeof resourceCenterMod.createResourceCenter, 'function')
})

test('真实 SDK：空间来源的 stdio 子进程经 owner 池列工具、调用；来源关闭后释放子进程', async t => {
  let anchor = null
  try {
    const { resolveDshInstall } = await import('../lib/paths.js')
    anchor = resolveDshInstall().installAnchor
  } catch {}
  if (!anchor) { t.skip('未找到本机 DSH 安装锚点，跳过真实 SDK 用例'); return }
  const definitions = ['echo', 'other'].map(name => ({ name, inputSchema: { type: 'object', properties: {} } }))
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hall-next-mcp-sdk-'))
  t.after(() => safeRemoveDir(mainHome))
  const fixturePath = path.join(mainHome, 'fixture.mjs')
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
  const rows = [centerRow('demo', 'ws-b', [bind('ws-a')])]
  const spaces = [{ id: 'ws-a', allowedGroups: ['mcp:*'] }, { id: 'ws-b' }]
  const realRow = patchRow('demo', { args: [fixturePath], cwd: mainHome })
  realRow.config.command = process.execPath
  const spacePatches = { 'ws-b': [realRow] }
  const f = await makeFixture(t, { rows, spaces, spacePatches, sdk: false, installAnchor: anchor })
  let catalog
  for (let i = 0; i < 40; i++) {
    catalog = (await f.request('/catalog')).data
    if (!catalog.services.unavailable.some(item => item.code === 'STARTING')) break
    await delay(30)
  }
  assert.deepEqual(catalog.services.unavailable, [])
  assert.equal(catalog.tools.length, 2)
  const conn = catalog.services.connectors.find(c => c.server === 'demo')
  assert.equal(conn.state, 'online')
  assert.equal(conn.sourceId, 'ws-b')
  const call = await f.request('/call', { name: 'mcp__demo__echo' })
  assert.equal(call.status, 200)
  const pid = Number(call.data.value.content[0].text)
  assert.ok(Number.isInteger(pid) && pid > 0 && pid !== process.pid)
  // 来源主动关闭 → 目录离线 → 租约释放 → 子进程被回收
  rows[0].enabled = false
  const off = (await f.request('/catalog')).data
  assert.equal(off.services.connectors.find(c => c.server === 'demo').state, 'off')
  const exited = () => { try { process.kill(pid, 0); return false } catch { return true } }
  for (let i = 0; i < 60 && !exited(); i++) await delay(30)
  assert(exited(), '池连接应在最后一个使用者释放后关闭子进程')
})
