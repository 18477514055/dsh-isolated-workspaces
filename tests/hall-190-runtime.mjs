import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveDshInstall } from '../lib/paths.js'
import { createResourceCenter } from '../lib/resource-center.js'
import { createCenterActions } from '../lib/center-actions.js'
import { reconnectOwn } from '../lib/connector-actions.js'
import { createSharedServices } from '../lib/hall/services.js'
import { collectMainConfiguredMcpServers, readSpaceDirectMcpServers } from '../lib/generator.js'

const hall = { id: 'main', hall: true, human: true }
const installAnchor = resolveDshInstall({}).installAnchor
const mainId = 'main:mcp:sample', poolId = 'pool:mcp:sample', sourceId = 'ws-source:mcp:sample'
const rows = (name, command, disabled = false) => [
  '- insert:', `    - id: mcp-server-${name}`, "      name: '@deepseek-ai/dsh-mcp-manager/server'",
  `      disabled: ${disabled}`, '      config:', `        serverName: ${name}`, '        transport: stdio',
  `        command: ${command}`, '        args: []', '',
].join('\n')

async function fixture(t) {
  const mainHome = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hall190rt-')))
  const profile = path.join(mainHome, 'profiles', 'desktop')
  const patch = path.join(profile, 'cordis.patch.yml'), manifest = path.join(profile, 'package.json')
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(patch, rows('sample', 'desktop'))
  const bundle = enabled => fs.writeFileSync(manifest, JSON.stringify({ dependencies: { 'fixture-addon': '1.0.0' }, dsh: { profile: { bundles: enabled ? ['fixture-addon'] : [] } } }))
  bundle(true)
  const records = new Map()
  for (const id of ['ws-source', 'ws-target', 'ws-copy']) {
    const dir = path.join(mainHome, 'workspaces', id, 'profiles', 'web')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), '{"dsh":{"profile":{"bundles":[]}}}')
    fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), id === 'ws-source' ? rows('sample', 'workspace') : '[]\n')
    const rec = { id, name: id, primaryDir: mainHome, isolationMode: 'normal', archived: false, allowedGroups: [], plugins: [] }
    records.set(id, rec)
    fs.writeFileSync(path.join(mainHome, 'workspaces', id, 'workspace.json'), JSON.stringify(rec))
  }
  const registry = { mainHome, get: id => records.get(id), list: () => [...records.values()], update(id, change) { return Object.assign(records.get(id), change) } }
  const instances = new Map([['ws-target', { state: 'running', isolationMode: 'normal', mcpProxyToken: 'fixture' }]])
  const hostManager = { instances, verifyMcpProxyToken: id => id === 'ws-target' }
  const center = createResourceCenter({ mainHome, registry, installAnchor, hostManager })
  const state = { restarts: 0, toggles: 0, failSwitch: false, refused: false, opens: 0, closes: 0, failConnection: false }
  const enabled = () => collectMainConfiguredMcpServers(mainHome, installAnchor).find(r => r.server === 'sample')?.mainDisabled === false
  const workspaceEnabled = id => readSpaceDirectMcpServers({ mainHome, spaceId: id, installAnchor, includeDisabled: true }).sample?.disabled === false
  const bundleEnabled = () => JSON.parse(fs.readFileSync(manifest, 'utf8')).dsh.profile.bundles.includes('fixture-addon')
  const ctx = {
    connectors: {
      async *watchServers() { yield { available: true, revision: 'r' + state.toggles, servers: [{ id: 'mcp-server-sample', name: 'sample', state: enabled() ? 'on' : 'off' }] } },
      async setServerEnabled(id, value, revision) {
        if (id !== 'mcp-server-sample' || revision !== 'r' + state.toggles) throw new Error('wrong row')
        state.toggles++
        fs.writeFileSync(patch, rows('sample', 'desktop', !value))
        if (state.failSwitch) { state.failSwitch = false; throw new Error('load refused') }
      },
    },
    mcpManager: {
      list: () => [{ name: 'sample', configured: true, status: { state: 'connected', toolCount: 3 } }],
      async restart(name) { if (name === 'sample') state.restarts++ },
    },
    pluginManager: {
      listBundles: async () => [{ name: 'fixture-addon', enabled: bundleEnabled(), availability: 'profile' }],
      async setBundleEnabled(name, value) {
        if (name !== 'fixture-addon') throw new Error('wrong bundle')
        bundle(value)
        return { application: state.refused ? 'failed' : 'applied' }
      },
    },
  }
  const actions = createCenterActions({ mainHome, registry, center, hostManager, installAnchor, ctx })
  const services = createSharedServices({ registry, hostManager, installAnchor, center, getMainProxyUrl: () => '', loadSdk: async () => ({
    scrubbedParentEnv: () => ({}), StdioClientTransport: class {},
    Client: class {
      async connect() { state.opens++; if (state.failConnection) throw new Error('closed') }
      async listTools() { return { tools: [{ name: 'ping', inputSchema: { type: 'object', properties: {} } }] } }
      async close() { state.closes++ }
    },
  }) })
  hostManager.recoverConnector = services.recoverConnector
  await services._consumerGateway()?.startPromise
  t.after(async () => { await services.dispose(); safeRemoveDir(mainHome) })
  const get = id => center.get(id, { human: true })
  const run = (body, actor = hall) => actions.run(body, actor)
  const publish = async id => assert.equal((await run({ action: 'publish', id, confirmed: true })).ok, true)
  const toggle = (id, value) => run({ action: 'enable', id, enabled: value, confirmed: true })
  return { state, actions, enabled, workspaceEnabled, bundleEnabled, patch, center, get, run, publish, toggle, registry, services, ctx }
}

test('官方来源和发布引用联动，独立副本不变 / linked switch, independent copy preserved', async t => {
  const f = await fixture(t)
  await f.publish(mainId)
  assert.equal((await f.run({ action: 'bind', id: poolId, targetId: 'ws-copy', mode: 'independent' })).ok, true)
  assert.equal(f.workspaceEnabled('ws-copy'), true)
  assert.equal((await f.run({ action: 'bind', id: poolId, targetId: 'ws-target', mode: 'shared' })).ok, true)
  assert.equal((await f.toggle(poolId, false)).ok, true)
  assert.equal(f.enabled(), false)
  assert.equal(f.get(mainId).enabled, false)
  assert.equal(f.workspaceEnabled('ws-source'), true)
  assert.equal(f.workspaceEnabled('ws-copy'), true)
  assert.equal(f.get(poolId).bindings.find(b => b.spaceId === 'ws-copy').enabled, true)
  assert.equal((await f.toggle(mainId, true)).ok, true)
  assert.equal(f.get(poolId).enabled, true)
  assert.equal(f.get(poolId).bindings.find(b => b.spaceId === 'ws-target').status, 'paused')
  assert.equal(f.state.toggles, 2)
  const result = await f.run({ action: 'reconnect', id: poolId })
  assert.equal(result.ok, true)
  assert.equal(result.reconnected?.[0], 'ws-target')
  assert.equal(result.resumed?.length, 1)
  assert.equal(f.state.opens, 1)
  assert.equal((await f.run({ action: 'reconnect', id: poolId })).ok, true)
  assert.equal(f.state.opens, 2)
  assert.equal(f.state.closes, 1)
  assert.equal(f.workspaceEnabled('ws-copy'), true)
})

test('官方写后失败回退，撤销联动，不改同名来源 / compensate failed live switch', async t => {
  const f = await fixture(t)
  await f.publish(mainId)
  f.state.failSwitch = true
  assert.equal((await f.toggle(poolId, false)).ok, false)
  assert.equal(f.state.toggles, 2)
  assert.equal(f.enabled(), true)
  assert.equal(f.get(poolId).enabled, true)
  fs.writeFileSync(f.patch, rows('sample', 'replacement'))
  assert.equal((await f.toggle(poolId, false)).ok, false)
  assert.equal(f.state.toggles, 2)
  assert.equal(f.enabled(), true)
  assert.equal((await f.run({ action: 'enable', id: mainId, enabled: false }, { id: 'ws-source', human: true })).ok, false)
})

test('空间来源优先，不误改主端；主端官方重连 / exact workspace origin and official restart', async t => {
  const f = await fixture(t)
  await f.publish(sourceId)
  assert.equal((await f.toggle(poolId, false)).ok, true)
  assert.equal(f.workspaceEnabled('ws-source'), false)
  assert.equal(f.enabled(), true)
  assert.equal(f.state.toggles, 0)
  const out = await f.run({ action: 'reconnect', id: mainId })
  assert.equal(out.ok, true)
  assert.equal(out.toolCount, 3)
  assert.equal(f.state.restarts, 1)
})

test('独立池连接实际重建、失败补偿、重试绕过冷却 / fresh lease and retry after failure', async t => {
  const f = await fixture(t)
  const id = 'pool:mcp:separate'
  assert.equal(f.center.apply({ action: 'publish', resource: { kind: 'mcp', name: 'separate', mcpConfig: { transport: 'stdio', command: 'fixture' } } }).ok, true)
  assert.equal((await f.run({ action: 'bind', id, targetId: 'ws-target', mode: 'shared' })).ok, true)
  assert.equal((await f.run({ action:'bind', id, targetId:'ws-copy', mode:'shared' })).ok,true)
  assert.equal((await f.run({ action:'enable', id, targetId:'ws-copy', enabled:false })).ok,true)
  assert.equal((await f.toggle(id, false)).ok, true)
  assert.equal((await f.toggle(id, true)).ok, true)
  f.state.failConnection = true
  assert.equal((await f.run({ action: 'reconnect', id })).ok, false)
  const attachment = target => f.get(id).bindings.find(b=>b.spaceId===target)
  assert.equal(attachment('ws-target').enabled,false)
  assert.equal(f.center.internal.snapshot().bindings[id]['ws-target'].pausedBySource,true)
  assert.equal(attachment('ws-copy').enabled,false)
  assert.equal(f.registry.get('ws-target').allowedGroups.includes('mcp:separate'), false)
  f.state.failConnection = false
  const result = await f.run({ action: 'reconnect', id })
  assert.equal(result.ok,true,result.error)
  assert.deepEqual(result.resumed,['ws-target'])
  assert.equal(attachment('ws-target').status,'active')
  assert.equal(attachment('ws-copy').enabled,false)
  assert.equal(result.status, 'online')
  assert.equal(result.toolCount, 1)
  assert.equal(f.state.opens, 2)
  assert.equal(f.state.toggles, 0)
  const wrong = await f.services.recoverConnector({ targetId: 'ws-target', server: 'separate', rowId: id, sourceId: 'main', refresh: true })
  assert.equal(wrong.ok, false)
  assert.equal(f.state.opens, 2)
  const own = await reconnectOwn({ service: f.actions, actor: { id: 'ws-target', human: true }, body: { action: 'reconnect', id },
    client: { recoverConnector: (server, ref) => f.services.recoverConnector({ ...ref, server, targetId: 'ws-target', refresh: true }) } })
  assert.equal(own.ok, true)
  assert.equal(f.state.opens, 3)
})

test('官方插件管理器拒绝及离线均不伪报 / bundle manager receipts and rollback', async t => {
  const f = await fixture(t), id = 'main:plugin:fixture-addon'
  assert.equal((await f.toggle(id, false)).ok, true)
  assert.equal(f.bundleEnabled(), false)
  assert.equal((await f.toggle(id, true)).ok, true)
  assert.equal(f.bundleEnabled(), true)
  f.state.refused = true
  assert.equal((await f.toggle(id, false)).ok, false)
  assert.equal(f.get(id).enabled, true)
  assert.equal(f.bundleEnabled(), true)
  delete f.ctx.pluginManager
  assert.equal((await f.toggle(id, false)).ok, false)
  assert.equal(f.get(id).enabled, true)
})
