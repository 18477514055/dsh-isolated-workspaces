/**
 * task-64 connector side effects: real temp homes, real generator/profile-control
 * file edits, real stdio MCP SDK probe, no real profile or business process.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { connectorAction } from '../lib/connector-actions.js'
import { createCenterActions } from '../lib/center-actions.js'
import { createResourceCenter } from '../lib/resource-center.js'
import {
  collectMainConfiguredMcpServers,
  readSpaceDirectMcpServers,
  changeDirectMcp,
} from '../lib/generator.js'
import { resolveDshInstall, getYamlModule } from '../lib/paths.js'
import { createRecoveryStore } from '../lib/center-mcp.js'

const ANCHOR = resolveDshInstall({}).installAnchor || null

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function mkdir(dir) { fs.mkdirSync(dir, { recursive: true }) }

function mcpRow(name, command, args, extra = '') {
  const lines = [
    `    - id: mcp-server-${name}`,
    "      name: '@deepseek-ai/dsh-mcp-manager/server'",
    '      config:',
    `        serverName: ${name}`,
    '        transport: stdio',
    `        command: ${JSON.stringify(command)}`,
    '        args:',
    ...args.map(arg => `          - ${JSON.stringify(arg)}`),
  ]
  if (extra) lines.push(extra)
  return lines.join('\n')
}

async function makeFixture(t) {
  assert.ok(ANCHOR, '本机 DSH 安装锚点必须存在 / local DSH install anchor required')
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hall-next-connector-')))
  t.after(() => safeRemoveDir(root))
  const exec = process.execPath
  const fixtureScript = path.join(root, 'fixture-mcp.mjs')
  const definitions = ['echo', 'other'].map(name => ({ name, inputSchema: { type: 'object', properties: {} } }))
  const response = req => {
    if (req.id == null) return null
    const result = req.method === 'initialize'
      ? { protocolVersion: req.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : req.method === 'tools/list' ? { tools: definitions } : { content: [{ type: 'text', text: 'ok' }] }
    return { jsonrpc: '2.0', id: req.id, result }
  }
  write(fixtureScript, [
    "import {createInterface} from 'node:readline'",
    `const definitions=${JSON.stringify(definitions)}`,
    `const response=${response.toString()}`,
    "for await (const line of createInterface({input:process.stdin})) { const out=response(JSON.parse(line)); if(out) console.log(JSON.stringify(out)) }",
  ].join('\n'))

  // Main desktop profile with a simple row and a realistic env/cwd row.
  write(path.join(root, 'profiles', 'desktop', 'package.json'), {
    name: 'fixture-desktop', private: true, dependencies: {},
    dsh: { profile: { bundles: [] } },
  })
  const mainPatch = [
    '- insert:',
    mcpRow('alpha', exec, [fixtureScript, '--alpha']),
    mcpRow('complex', exec, [fixtureScript, '--complex'], `        env:\n          API_TOKEN: "TOKEN_SHOULD_STAY_PRIVATE_12345"\n        cwd: ${JSON.stringify(root)}`),
    '',
  ].join('\n')
  write(path.join(root, 'profiles', 'desktop', 'cordis.patch.yml'), mainPatch)

  const spaceNames = ['ws-src', 'ws-target', 'ws-iso']
  for (const id of spaceNames) {
    mkdir(path.join(root, 'workspaces', id, 'profiles', 'web'))
    write(path.join(root, 'workspaces', id, 'profiles', 'web', 'package.json'), {
      name: `fixture-${id}`, private: true, dependencies: {}, dsh: { profile: { bundles: [] } },
    })
    write(path.join(root, 'workspaces', id, 'profiles', 'web', 'manifest.json'), {
      spaceId: id, bundles: [], managedBundles: [], managedWhitelistMcpServers: [], mirroredMainMcpServers: [],
    })
  }
  const srcPatch = [
    '- insert:',
    mcpRow('srcspace', exec, [fixtureScript, '--space'], `        env:\n          SPACE_TOKEN: "SPACE_SECRET_SHOULD_STAY_PRIVATE_67890"`),
    '',
  ].join('\n')
  write(path.join(root, 'workspaces', 'ws-src', 'profiles', 'web', 'cordis.patch.yml'), srcPatch)
  write(path.join(root, 'workspaces', 'ws-target', 'profiles', 'web', 'cordis.patch.yml'), '[]\n')
  write(path.join(root, 'workspaces', 'ws-iso', 'profiles', 'web', 'cordis.patch.yml'), '[]\n')

  const records = [
    { id: 'ws-src', name: 'Source', primaryDir: root, extraDirs: [], isolationMode: 'normal', archived: false, allowedGroups: ['mcp:srcspace'], plugins: [], models: { allowed: [] } },
    { id: 'ws-target', name: 'Target', primaryDir: root, extraDirs: [], isolationMode: 'normal', archived: false, allowedGroups: [], plugins: [], models: { allowed: [] } },
    { id: 'ws-iso', name: 'Isolated', primaryDir: root, extraDirs: [], isolationMode: 'isolated', archived: false, allowedGroups: [], plugins: [], models: { allowed: [] } },
  ]
  const control = { failUpdateOnce: false, failUpdate: false, updateCalls: 0, reloadCalls: [], failReload: false }
  const registry = {
    mainHome: root,
    get(id) { return records.find(record => record.id === id) || null },
    list({ includeArchived = true } = {}) { return records.filter(record => includeArchived || !record.archived).map(record => record) },
    update(id, patch) {
      const index = records.findIndex(record => record.id === id)
      if (index < 0) throw new Error('missing')
      control.updateCalls++
      if (control.failUpdate || control.failUpdateOnce) {
        control.failUpdateOnce = false
        throw new Error('injected registry failure')
      }
      const next = { ...records[index], ...patch, id, updatedAt: new Date().toISOString() }
      records[index] = next
      write(path.join(root, 'workspaces', id, 'workspace.json'), next)
      return next
    },
  }
  const instances = new Map()
  instances.set('ws-src', { state: 'stopped', isolationMode: 'normal', safeMode: false })
  instances.set('ws-target', { state: 'stopped', isolationMode: 'normal', safeMode: false })
  instances.set('ws-iso', { state: 'stopped', isolationMode: 'isolated', safeMode: false })
  const hostManager = {
    instances,
    async reload(id) {
      control.reloadCalls.push(id)
      if (control.failReload) throw new Error('busy')
      const current = instances.get(id)
      if (current) instances.set(id, { ...current, state: 'running' })
      return { ok: true, id }
    },
  }
  const center = createResourceCenter({ registry, mainHome: root, installAnchor: ANCHOR, hostManager })
  const env = { registry, mainHome: root, hostManager, installAnchor: ANCHOR, ctx: null, mcpClient: null, policy: null, center }
  const ownFile = path.join(root, 'plugin-data', 'dsh-isolated-workspaces', 'connector-bindings.json')
  return { root, exec, fixtureScript, registry, control, instances, hostManager, center, env, ownFile }
}

function centerRow(fx, sourceId, name) {
  const row = fx.center.list({ human: true }).find(item => item.kind === 'mcp' && item.sourceId === sourceId && item.name === name)
  assert.ok(row, `center row ${sourceId}:${name}`)
  return row
}

function spaceRows(fx, id) {
  return readSpaceDirectMcpServers({ mainHome: fx.root, spaceId: id, installAnchor: ANCHOR, includeDisabled: true })
}

test('shared bindings map to allowedGroups, bindings pause/resume, official source toggles are live both ways', async t => {
  const fx = await makeFixture(t)
  const alpha = centerRow(fx, 'main', 'alpha')
  assert.equal(alpha.enabled, true)

  let applied = fx.center.apply({ action: 'bind', id: alpha.id, targetId: 'ws-target', mode: 'shared' })
  assert.equal(applied.ok, true)
  let res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'ws-target', mode: 'shared' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.changed, true)
  assert.equal(res.effect, 'shared-allowed-groups')
  assert.ok(fx.registry.get('ws-target').allowedGroups.includes('mcp:alpha'))
  assert.equal(Object.hasOwn(spaceRows(fx, 'ws-target'), 'alpha'), false, 'shared does not create an official direct row')

  // Idempotent repeat.
  applied = fx.center.apply({ action: 'bind', id: alpha.id, targetId: 'ws-target', mode: 'shared' })
  res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'ws-target', mode: 'shared' })
  assert.equal(res.ok, true)
  assert.equal(res.changed, false)
  assert.equal(fx.registry.get('ws-target').allowedGroups.filter(group => group === 'mcp:alpha').length, 1)

  // Binding pause/resume affects the actual local allowlist.
  applied = fx.center.apply({ action: 'enable', id: alpha.id, targetId: 'ws-target', enabled: false })
  res = await connectorAction(fx.env, { action: 'enable', row: applied.row, targetId: 'ws-target', mode: 'shared', enabled: false })
  assert.equal(res.ok, true)
  assert.equal(res.changed, true)
  assert.equal(fx.registry.get('ws-target').allowedGroups.includes('mcp:alpha'), false)
  applied = fx.center.apply({ action: 'enable', id: alpha.id, targetId: 'ws-target', enabled: true })
  res = await connectorAction(fx.env, { action: 'enable', row: applied.row, targetId: 'ws-target', mode: 'shared', enabled: true })
  assert.equal(res.ok, true)
  assert.equal(res.changed, true)
  assert.ok(fx.registry.get('ws-target').allowedGroups.includes('mcp:alpha'))

  const old = fx.center.get(alpha.id, { human: true })
  applied = fx.center.apply({ action: 'unbind', id: alpha.id, targetId: 'ws-target' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'unbind', row: old, targetId: 'ws-target', mode: 'shared' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.changed, true)
  assert.equal(fx.registry.get('ws-target').allowedGroups.includes('mcp:alpha'), false)

  // Main source: simple row through profile-control.
  res = await connectorAction(fx.env, { action: 'enable', row: centerRow(fx, 'main', 'alpha'), enabled: false })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.effect, 'main-official')
  assert.equal(res.changed, true)
  assert.equal(collectMainConfiguredMcpServers(fx.root, ANCHOR, { forSharing: true }).find(row => row.server === 'alpha').mainDisabled, true)
  assert.equal(fx.center.get(alpha.id, { human: true }).enabled, false, 'official main toggle is reflected by center inventory')
  res = await connectorAction(fx.env, { action: 'enable', row: centerRow(fx, 'main', 'alpha'), enabled: true })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(collectMainConfiguredMcpServers(fx.root, ANCHOR, { forSharing: true }).find(row => row.server === 'alpha').mainDisabled, false)
  assert.equal(fx.center.get(alpha.id, { human: true }).enabled, true)

  // Complex main row (env + cwd): profile-control refuses it, the official top-level disabled override works.
  res = await connectorAction(fx.env, { action: 'enable', row: centerRow(fx, 'main', 'complex'), enabled: false })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.changed, true)
  let complex = collectMainConfiguredMcpServers(fx.root, ANCHOR, { forSharing: true }).find(row => row.server === 'complex')
  assert.equal(complex.mainDisabled, true)
  assert.equal(complex.config.env.API_TOKEN, 'TOKEN_SHOULD_STAY_PRIVATE_12345')
  assert.equal(complex.config.cwd, fx.root)
  assert.equal(centerRow(fx, 'main', 'complex').enabled, false)
  res = await connectorAction(fx.env, { action: 'enable', row: centerRow(fx, 'main', 'complex'), enabled: true })
  assert.equal(res.ok, true, JSON.stringify(res))
  complex = collectMainConfiguredMcpServers(fx.root, ANCHOR, { forSharing: true }).find(row => row.server === 'complex')
  assert.equal(complex.mainDisabled, false)
  assert.equal(centerRow(fx, 'main', 'complex').enabled, true)
  const publicJson = JSON.stringify(await connectorAction(fx.env, { action: 'enable', row: centerRow(fx, 'main', 'complex'), enabled: true }))
  assert.equal(publicJson.includes('TOKEN_SHOULD_STAY_PRIVATE_12345'), false)

  // Workspace source: toggles its real official row and is reflected by inventory without touching center state.
  const src = centerRow(fx, 'ws-src', 'srcspace')
  res = await connectorAction(fx.env, { action: 'enable', row: src, enabled: false })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.effect, 'space-official')
  assert.equal(res.changed, true)
  assert.equal(spaceRows(fx, 'ws-src').srcspace.disabled, true)
  assert.equal(spaceRows(fx, 'ws-src').srcspace.env.SPACE_TOKEN, 'SPACE_SECRET_SHOULD_STAY_PRIVATE_67890')
  assert.equal(fx.registry.get('ws-src').allowedGroups.includes('mcp:srcspace'), false)
  assert.equal(centerRow(fx, 'ws-src', 'srcspace').enabled, false)
  res = await connectorAction(fx.env, { action: 'enable', row: centerRow(fx, 'ws-src', 'srcspace'), enabled: true })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(spaceRows(fx, 'ws-src').srcspace.disabled, false)
  assert.ok(fx.registry.get('ws-src').allowedGroups.includes('mcp:srcspace'))
  assert.equal(centerRow(fx, 'ws-src', 'srcspace').enabled, true)
  res = await connectorAction(fx.env, { action: 'enable', row: centerRow(fx, 'ws-src', 'srcspace'), enabled: true })
  assert.equal(res.ok, true)
  assert.equal(res.changed, false)

  // Pool row has no official source to write; it is honestly state-only.
  const pool = fx.center.apply({
    action: 'publish',
    resource: { kind: 'mcp', name: 'pool-state', mcpConfig: { serverName: 'pool-state', transport: 'stdio', command: fx.exec, args: [fx.fixtureScript] } },
  })
  assert.equal(pool.ok, true)
  res = await connectorAction(fx.env, { action: 'enable', row: pool.row, enabled: false })
  assert.equal(res.ok, true)
  assert.equal(res.changed, false)
  assert.equal(res.effect, 'pool-source-state-only')
})

test('independent import/unbind works for workspace and main, rejects scoped/incompatible, and preserves edited copies', async t => {
  const fx = await makeFixture(t)
  const alpha = centerRow(fx, 'main', 'alpha')

  // Unsupported tier before any write.
  let res = await connectorAction(fx.env, { action: 'bind', row: alpha, targetId: 'ws-target', mode: 'scoped', confirmed: true })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'UNSUPPORTED_MODE')
  assert.equal(fx.registry.get('ws-target').allowedGroups.length, 0)
  assert.deepEqual(spaceRows(fx, 'ws-target'), {})

  // Neither a confirmation nor an enable request may bypass isolation.
  for (const confirmed of [false,true]) {
    res = await connectorAction(fx.env, { action: 'bind', row: alpha, targetId: 'ws-iso', mode: 'shared', confirmed })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'UNSUPPORTED_MODE')
  }
  res=await connectorAction(fx.env,{action:'enable',row:alpha,targetId:'ws-iso',mode:'shared',enabled:true,confirmed:true})
  assert.equal(res.code,'UNSUPPORTED_MODE')
  assert.deepEqual(spaceRows(fx,'ws-iso'),{})
  assert.equal(fx.registry.get('ws-iso').allowedGroups.includes('mcp:alpha'), false)

  // Independent import into an isolated workspace copies config into its real official connector.
  let applied = fx.center.apply({ action: 'bind', id: alpha.id, targetId: 'ws-iso', mode: 'independent' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'ws-iso', mode: 'independent' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.changed, true)
  assert.equal(res.effect, 'space-independent-imported')
  let copied = spaceRows(fx, 'ws-iso').alpha
  assert.ok(copied)
  assert.equal(copied.disabled, false)
  assert.equal(copied.command, fx.exec)
  assert.deepEqual(copied.args, [fx.fixtureScript, '--alpha'])
  assert.ok(fx.registry.get('ws-iso').allowedGroups.includes('mcp:alpha'))
  const ledgerText = fs.readFileSync(fx.ownFile, 'utf8')
  assert.equal(ledgerText.includes(fx.fixtureScript), false, 'ownership ledger stores no config or path')
  assert.equal(ledgerText.includes('TOKEN_SHOULD_STAY_PRIVATE'), false)

  // Idempotent repeat, including the center-actions ordering (center.apply first).
  applied = fx.center.apply({ action: 'bind', id: alpha.id, targetId: 'ws-iso', mode: 'independent' })
  res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'ws-iso', mode: 'independent' })
  assert.equal(res.ok, true)
  assert.equal(res.changed, false)

  // Pausing/resuming an independent binding disables/enables the official row.
  applied = fx.center.apply({ action: 'enable', id: alpha.id, targetId: 'ws-iso', enabled: false })
  res = await connectorAction(fx.env, { action: 'enable', row: applied.row, targetId: 'ws-iso', mode: 'independent', enabled: false })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(spaceRows(fx, 'ws-iso').alpha.disabled, true)
  assert.equal(fx.registry.get('ws-iso').allowedGroups.includes('mcp:alpha'), false)
  applied = fx.center.apply({ action: 'enable', id: alpha.id, targetId: 'ws-iso', enabled: true })
  res = await connectorAction(fx.env, { action: 'enable', row: applied.row, targetId: 'ws-iso', mode: 'independent', enabled: true })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(spaceRows(fx, 'ws-iso').alpha.disabled, false)
  assert.ok(fx.registry.get('ws-iso').allowedGroups.includes('mcp:alpha'))

  // Unbind removes the imported official row and local allowlist entry.
  let old = fx.center.get(alpha.id, { human: true })
  applied = fx.center.apply({ action: 'unbind', id: alpha.id, targetId: 'ws-iso' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'unbind', row: old, targetId: 'ws-iso', mode: 'independent' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.changed, true)
  assert.equal(res.effect, 'space-independent-removed')
  assert.equal(Object.hasOwn(spaceRows(fx, 'ws-iso'), 'alpha'), false)
  assert.equal(fx.registry.get('ws-iso').allowedGroups.includes('mcp:alpha'), false)

  // Rebind, manually modify the target copy: unbind must preserve user edits and the allowlist entry.
  applied = fx.center.apply({ action: 'bind', id: alpha.id, targetId: 'ws-iso', mode: 'independent' })
  res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'ws-iso', mode: 'independent' })
  assert.equal(res.ok, true, JSON.stringify(res))
  const edited = { ...spaceRows(fx, 'ws-iso').alpha, args: [fx.fixtureScript, '--user-edited'] }
  delete edited.disabled
  changeDirectMcp({ mainHome: fx.root, spaceId: 'ws-iso', name: 'alpha', yaml: getYamlModule(ANCHOR), config: edited })
  old = fx.center.get(alpha.id, { human: true })
  applied = fx.center.apply({ action: 'unbind', id: alpha.id, targetId: 'ws-iso' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'unbind', row: old, targetId: 'ws-iso', mode: 'independent' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.preserved, true)
  assert.equal(res.effect, 'independent-modified-preserved')
  assert.deepEqual(spaceRows(fx, 'ws-iso').alpha.args, [fx.fixtureScript, '--user-edited'])
  assert.ok(fx.registry.get('ws-iso').allowedGroups.includes('mcp:alpha'), 'edited local connector keeps its allowlist')

  // Independent pool import into main uses profile-control and removes cleanly.
  const pool = fx.center.apply({
    action: 'publish',
    resource: {
      kind: 'mcp', name: 'pool-alpha', version: '1.0.0',
      mcpConfig: { serverName: 'pool-alpha', transport: 'stdio', command: fx.exec, args: [fx.fixtureScript, '--pool'] },
    },
  })
  assert.equal(pool.ok, true)
  applied = fx.center.apply({ action: 'bind', id: pool.id, targetId: 'main', mode: 'independent' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'main', mode: 'independent' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.changed, true)
  assert.equal(res.effect, 'main-independent-imported')
  let mainPool = collectMainConfiguredMcpServers(fx.root, ANCHOR, { forSharing: false }).find(row => row.server === 'pool-alpha')
  assert.ok(mainPool && mainPool.mainDisabled === false)
  assert.equal(mainPool.config.command, fx.exec)
  assert.deepEqual(mainPool.config.args, [fx.fixtureScript, '--pool'])
  applied = fx.center.apply({ action: 'bind', id: pool.id, targetId: 'main', mode: 'independent' })
  res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'main', mode: 'independent' })
  assert.equal(res.ok, true)
  assert.equal(res.changed, false)
  old = fx.center.get(pool.id, { human: true })
  applied = fx.center.apply({ action: 'unbind', id: pool.id, targetId: 'main' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'unbind', row: old, targetId: 'main', mode: 'independent' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.changed, true)
  assert.equal(res.effect, 'main-independent-removed')
  assert.equal(collectMainConfiguredMcpServers(fx.root, ANCHOR, { forSharing: false }).some(row => row.server === 'pool-alpha'), false)

  // Main rejects copying env/headers/cwd instead of stripping them or faking success.
  const complexPool = fx.center.apply({
    action: 'publish',
    resource: {
      kind: 'mcp', name: 'complex-copy', version: '1.0.0',
      mcpConfig: {
        serverName: 'complex-copy', transport: 'stdio', command: fx.exec, args: [fx.fixtureScript],
        env: { SECRET_TOKEN: 'DO_NOT_LEAK_OR_STRIP_123' }, cwd: fx.root,
      },
    },
  })
  assert.equal(complexPool.ok, true)
  applied = fx.center.apply({ action: 'bind', id: complexPool.id, targetId: 'main', mode: 'independent' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'main', mode: 'independent' })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'UNSUPPORTED_CONFIG')
  assert.equal(JSON.stringify(res).includes('DO_NOT_LEAK_OR_STRIP_123'), false)
  assert.equal(collectMainConfiguredMcpServers(fx.root, ANCHOR, { forSharing: false }).some(row => row.server === 'complex-copy'), false)

  // A grant to use a public resource must not copy credentials into another profile.
  applied = fx.center.apply({ action: 'bind', id: complexPool.id, targetId: 'ws-target', mode: 'independent' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'ws-target', mode: 'independent' })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'UNSUPPORTED_CONFIG')
  assert.equal(JSON.stringify(res).includes('DO_NOT_LEAK_OR_STRIP_123'), false)
  assert.equal(Object.hasOwn(spaceRows(fx, 'ws-target'),'complex-copy'),false)
  const guarded = createCenterActions(fx.env)
  const blocked = await guarded.run({action:'bind',id:'main:mcp:complex',targetId:'ws-iso',mode:'independent',confirmed:true},{human:true,hall:true,id:'main'})
  assert.equal(blocked.ok,false)
  assert.equal(Object.hasOwn(spaceRows(fx,'ws-iso'),'complex'),false)
  assert.equal(JSON.stringify(blocked).includes('TOKEN_SHOULD_STAY_PRIVATE'),false)

  // If the target version previously sat in the main-mirror manifest, an
  // independent copy detaches that mirror marker, appears as its own local
  // resource, and restores the marker if the untouched import is unbound.
  const mirrorPool = fx.center.apply({
    action: 'publish',
    resource: {
      kind: 'mcp', name: 'mirrorcopy', version: '1.0.0',
      mcpConfig: { serverName: 'mirrorcopy', transport: 'stdio', command: fx.exec, args: [fx.fixtureScript] },
    },
  })
  assert.equal(mirrorPool.ok, true)
  const manifestPath = path.join(fx.root, 'workspaces', 'ws-target', 'profiles', 'web', 'manifest.json')
  let manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  manifest.mirroredMainMcpServers = ['mirrorcopy']
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
  applied = fx.center.apply({ action: 'bind', id: mirrorPool.id, targetId: 'ws-target', mode: 'independent' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'ws-target', mode: 'independent' })
  assert.equal(res.ok, true, JSON.stringify(res))
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  assert.equal(manifest.mirroredMainMcpServers.includes('mirrorcopy'), false)
  assert.ok(fx.center.list({ human: true }).some(row => row.kind === 'mcp' && row.sourceId === 'ws-target' && row.name === 'mirrorcopy'))
  old = fx.center.get(mirrorPool.id, { human: true })
  applied = fx.center.apply({ action: 'unbind', id: mirrorPool.id, targetId: 'ws-target' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'unbind', row: old, targetId: 'ws-target', mode: 'independent' })
  assert.equal(res.ok, true, JSON.stringify(res))
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  assert.ok(manifest.mirroredMainMcpServers.includes('mirrorcopy'), 'mirror marker restored after untouched import removal')
  assert.equal(Object.hasOwn(spaceRows(fx, 'ws-target'), 'mirrorcopy'), false)

  // Registry failure during group update rolls the official import back completely.
  fx.control.failUpdateOnce = true
  applied = fx.center.apply({ action: 'bind', id: pool.id, targetId: 'ws-target', mode: 'independent' })
  assert.equal(applied.ok, true)
  res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'ws-target', mode: 'independent' })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'UNAVAILABLE')
  assert.equal(Object.hasOwn(spaceRows(fx, 'ws-target'), 'pool-alpha'), false, 'official row rolled back after allowlist failure')
  assert.equal(fx.registry.get('ws-target').allowedGroups.includes('mcp:pool-alpha'), false)
  const ledger = JSON.parse(fs.readFileSync(fx.ownFile, 'utf8'))
  assert.equal(Object.keys(ledger.bindings).some(key => key.includes('pool-alpha') && key.includes('ws-target')), false)
})

test('test action performs a real stdio MCP handshake/listTools and reports failures honestly', async t => {
  const fx = await makeFixture(t)
  const alpha = centerRow(fx, 'main', 'alpha')
  let res = await connectorAction(fx.env, { action: 'test', row: alpha })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.connected, true)
  assert.equal(res.toolCount, 2)
  assert.equal(res.changed, false)
  assert.equal(res.effect, 'mcp-probe')

  // Pool row probes its raw host-internal config through the same real SDK path.
  const pool = fx.center.apply({
    action: 'publish',
    resource: { kind: 'mcp', name: 'pool-probe', mcpConfig: { serverName: 'pool-probe', transport: 'stdio', command: fx.exec, args: [fx.fixtureScript] } },
  })
  assert.equal(pool.ok, true)
  res = await connectorAction(fx.env, { action: 'test', row: pool.row })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.toolCount, 2)

  // A disabled source fails before probing, without leaking anything.
  const src = centerRow(fx, 'ws-src', 'srcspace')
  await connectorAction(fx.env, { action: 'enable', row: src, enabled: false })
  res = await connectorAction(fx.env, { action: 'test', row: { ...src, enabled: true } })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'UNAVAILABLE')
  assert.equal(JSON.stringify(res).includes('SPACE_SECRET_SHOULD_STAY_PRIVATE_67890'), false)

  // Real spawn failure is an explicit test failure, not a fabricated success.
  changeDirectMcp({
    mainHome: fx.root, spaceId: 'ws-src', name: 'broken', yaml: getYamlModule(ANCHOR),
    config: { serverName: 'broken', transport: 'stdio', command: 'definitely-missing-connector-binary-xyz', args: [], startupTimeoutMs: 1500 },
  })
  const broken = centerRow(fx, 'ws-src', 'broken')
  res = await connectorAction(fx.env, { action: 'test', row: broken })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'TEST_FAILED')
  assert.match(res.error, /连接测试失败/)
})

test('reconnect proves reachability without reloading a running instance; only live recovery clears gates', async t => {
  const fx = await makeFixture(t)
  const alpha = centerRow(fx, 'main', 'alpha')
  let applied = fx.center.apply({ action: 'bind', id: alpha.id, targetId: 'ws-target', mode: 'shared' })
  let res = await connectorAction(fx.env, { action: 'bind', row: applied.row, targetId: 'ws-target', mode: 'shared' })
  assert.equal(res.ok, true, JSON.stringify(res))
  fx.instances.set('ws-target', { state: 'running', isolationMode: 'normal', safeMode: false })

  const recovery = createRecoveryStore({ mainHome: fx.root })
  recovery.setHold({ spaceId: 'ws-target', sourceId: 'main', server: 'alpha', rowId: alpha.id, reason: 'DISABLED' })
  recovery.setReconnect({ spaceId: 'ws-target', sourceId: 'main', server: 'alpha', rowId: alpha.id })
  const row = fx.center.get(alpha.id, { human: true })
  res = await connectorAction(fx.env, { action: 'reconnect', row })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.reachable, true)
  assert.equal(res.toolCount, 2)
  assert.deepEqual(res.reconnected, [])
  assert.deepEqual(fx.control.reloadCalls, [])
  assert.equal(res.manualReloadRequired, true)
  let fresh = createRecoveryStore({ mainHome: fx.root })
  assert.ok(fresh.getHold('ws-target', 'main', 'alpha'))
  assert.ok(fresh.getReconnect('ws-target', 'main', 'alpha'))

  // Even a broken reload implementation must never be invoked by reconnect.
  fresh.setHold({ spaceId: 'ws-target', sourceId: 'main', server: 'alpha', rowId: alpha.id, reason: 'DISABLED' })
  fx.control.failReload = true
  res = await connectorAction(fx.env, { action: 'reconnect', row: fx.center.get(alpha.id, { human: true }) })
  assert.equal(res.autoReload, false)
  assert.deepEqual(fx.control.reloadCalls, [])
  assert.equal(res.status,'manual')
  fresh = createRecoveryStore({ mainHome: fx.root })
  assert.ok(fresh.getHold('ws-target', 'main', 'alpha'), 'hold restored after failed reload')
  fx.control.failReload = false

  // A stopped target is skipped truthfully; the probe still proves source reachability.
  const reloadsBeforeStopped = fx.control.reloadCalls.length
  fx.instances.set('ws-target', { state: 'stopped', isolationMode: 'normal', safeMode: false })
  res = await connectorAction(fx.env, { action: 'reconnect', row: fx.center.get(alpha.id, { human: true }) })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.reconnected, [])
  assert.ok(res.skipped.some(item => item.targetId === 'ws-target'))
  assert.equal(fx.control.reloadCalls.length, reloadsBeforeStopped, 'stopped workspace is not reloaded')

  // With a live shared proxy, reconnect uses its authenticated recovery route
  // (the running service caches gates in memory, so file edits alone are insufficient).
  let received = null
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      received = { method: req.method, url: req.url, id: req.headers['x-workspace-id'], token: req.headers['x-workspace-token'], body: JSON.parse(body || '{}') }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, server: 'alpha', state: 'online' }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  fx.hostManager.getMcpProxyUrl = () => `http://127.0.0.1:${server.address().port}`
  fx.instances.set('ws-target', { state: 'running', isolationMode: 'normal', safeMode: false, mcpProxyToken: 'fixture-proxy-token' })
  fresh.setHold({ spaceId: 'ws-target', sourceId: 'main', server: 'alpha', rowId: alpha.id, reason: 'DISABLED' })
  fx.control.reloadCalls.length = 0
  res = await connectorAction(fx.env, { action: 'reconnect', row: fx.center.get(alpha.id, { human: true }) })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(res.reconnected, ['ws-target'])
  assert.deepEqual(received, {
    method: 'POST', url: '/connector/recover', id: 'ws-target', token: 'fixture-proxy-token', body: { server: 'alpha' },
  })
})

test('center-actions integration keeps catalog state and official connector effects together', async t => {
  const fx = await makeFixture(t)
  const actions = createCenterActions(fx.env)
  const actor = { id: 'main', human: true, hall: true, delegated: false }
  let listed = actions.list(actor)
  assert.equal(listed.ok, true)
  let alpha = listed.rows.find(row => row.kind === 'mcp' && row.sourceId === 'main' && row.name === 'alpha')
  assert.ok(alpha)

  let res = await actions.run({ action: 'bind', id: alpha.id, targetId: 'ws-target', mode: 'shared', confirmed: true }, actor)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.ok(fx.registry.get('ws-target').allowedGroups.includes('mcp:alpha'))
  assert.ok(res.row.bindings.some(binding => binding.spaceId === 'ws-target' && binding.mode === 'shared'))

  // Test through center-actions uses the real probe and reports success.
  res = await actions.run({ action: 'test', id: alpha.id }, actor)
  assert.equal(res.ok, true, JSON.stringify(res))

  // Reconnect through center-actions with the binding active.
  fx.instances.set('ws-target', { state: 'running', isolationMode: 'normal', safeMode: false })
  res = await actions.run({ action: 'reconnect', id: alpha.id }, actor)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.deepEqual(fx.control.reloadCalls, [])
  assert.equal(res.manualReloadRequired,true)

  // Independent bind through center-actions writes target official connector and allows tools.
  res = await actions.run({ action: 'bind', id: alpha.id, targetId: 'ws-iso', mode: 'independent' }, actor)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(spaceRows(fx, 'ws-iso').alpha.disabled, false)
  assert.ok(fx.registry.get('ws-iso').allowedGroups.includes('mcp:alpha'))

  // Source row disable/enable through center-actions updates actual desktop file.
  res = await actions.run({ action: 'enable', id: alpha.id, enabled: false }, actor)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(collectMainConfiguredMcpServers(fx.root, ANCHOR, { forSharing: true }).find(row => row.name === 'alpha' || row.server === 'alpha').mainDisabled, true)
  res = await actions.run({ action: 'enable', id: alpha.id, enabled: true }, actor)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(collectMainConfiguredMcpServers(fx.root, ANCHOR, { forSharing: true }).find(row => row.server === 'alpha').mainDisabled, false)

  // Unbind through center-actions removes the imported official row and allowlist.
  res = await actions.run({ action: 'unbind', id: alpha.id, targetId: 'ws-iso', mode: 'independent', confirmed: true }, actor)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(Object.hasOwn(spaceRows(fx, 'ws-iso'), 'alpha'), false)
  assert.equal(fx.registry.get('ws-iso').allowedGroups.includes('mcp:alpha'), false)
  res = await actions.run({ action: 'unbind', id: alpha.id, targetId: 'ws-target', mode: 'shared', confirmed: true }, actor)
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(fx.registry.get('ws-target').allowedGroups.includes('mcp:alpha'), false)
})
