/**
 * task-79: pool-owned MCP scoped publishing (real SDK capability handshake),
 * per-binding scopeConfig storage, and connector authorization/revocation.
 *
 * All state lives in a fresh realpath'd mkdtemp directory and is removed with
 * safeRemoveDir. No production profile, ledger, or running DSH is touched.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveDshInstall } from '../lib/paths.js'
import { createResourceCenter, resourceCenterStateFile } from '../lib/resource-center.js'
import { createCenterActions } from '../lib/center-actions.js'
import { connectorAction } from '../lib/connector-actions.js'

let ANCHOR = null
try { ANCHOR = resolveDshInstall({}).installAnchor || null } catch { ANCHOR = null }

function mkTmp(t, prefix) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix))
  t.after(() => safeRemoveDir(root))
  return root
}

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data, 'utf8')
}

function fixtureSource(logFile) {
  return [
    "import fs from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    `const logFile = ${JSON.stringify(logFile)}`,
    'function response(req) {',
    '  if (req.id == null) return null',
    "  const mode = process.argv[2] || 'undeclared'",
    '  let result',
    "  if (req.method === 'initialize') {",
    '    const capabilities = { tools: {} }',
    "    if (mode === 'declared') capabilities.experimental = { 'dsh/instance-scope': { version: 1 } }",
    "    else if (mode === 'wrong-version') capabilities.experimental = { 'dsh/instance-scope': { version: 2 } }",
    "    fs.appendFileSync(logFile, mode + '\\n')",
    "    result = { protocolVersion: req.params?.protocolVersion || '2024-11-05', capabilities, serverInfo: { name: 'scope-bind-fixture', version: '1' } }",
    "  } else if (req.method === 'tools/list') {",
    "    result = { tools: [{ name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: {} } }] }",
    '  } else {',
    '    result = {}',
    '  }',
    "  return { jsonrpc: '2.0', id: req.id, result }",
    '}',
    "for await (const line of createInterface({ input: process.stdin })) {",
    '  let out = null',
    '  try { out = response(JSON.parse(line)) } catch {}',
    '  if (out) console.log(JSON.stringify(out))',
    '}',
  ].join('\n')
}

function makeRegistry() {
  const records = [
    { id: 'ws-normal', name: 'Normal', isolationMode: 'normal', archived: false, allowedGroups: [], plugins: [], models: { allowed: [] } },
    { id: 'ws-second', name: 'Second', isolationMode: 'normal', archived: false, allowedGroups: [], plugins: [], models: { allowed: [] } },
    { id: 'ws-iso', name: 'Isolated', isolationMode: 'isolated', archived: false, allowedGroups: [], plugins: [], models: { allowed: [] } },
  ]
  return {
    list({ includeArchived = true } = {}) { return records.filter(record => includeArchived || !record.archived) },
    get(id) { return records.find(record => record.id === id) || null },
    update(id, patch) {
      const index = records.findIndex(record => record.id === id)
      if (index < 0) throw new Error('missing workspace')
      records[index] = { ...records[index], ...patch, id }
      return records[index]
    },
  }
}

test('池自有 MCP scoped：仅真声明可发布，scopeConfig 仅存绑定且增删授权不降级', async t => {
  if (!ANCHOR) { t.skip('未找到本机 DSH 安装锚点；真实 SDK 用例跳过'); return }
  const root = mkTmp(t, 'hall-next-scope-bind-')
  const fixture = path.join(root, 'scope-bind-fixture.mjs')
  const logFile = path.join(root, 'probe.log')
  write(fixture, fixtureSource(logFile))

  const registry = makeRegistry()
  const center = createResourceCenter({ registry, mainHome: root, installAnchor: ANCHOR })
  const actions = createCenterActions({ registry, mainHome: root, installAnchor: ANCHOR, center })
  const connectorEnv = { registry, mainHome: root, installAnchor: ANCHOR, center }
  const ACTOR = { id: 'main', human: true, hall: true, delegated: false }
  const publish = (name, mode, extra = {}, confirmed = true) => actions.run({
    action: 'publish', confirmed,
    resource: { kind: 'mcp', name, mcpConfig: { command: process.execPath, args: [fixture, mode] }, ...extra },
  }, ACTOR)

  // 1. Ordinary unmarked MCP: no probe, no scoped advertisement, scoped bind rejected.
  let res = await publish('plain-mcp', 'declared')
  assert.equal(res.ok, true, res.error || JSON.stringify(res))
  assert.deepEqual(res.row.modes, ['shared', 'independent'], 'unmarked MCP keeps only shared/independent')
  assert.equal(Object.hasOwn(res.row, 'scopedProtocol'), false, 'verification marker is never public')
  assert.equal(fs.existsSync(logFile), false, 'ordinary publish must not run the scoped probe')
  let bind = await actions.run({ action: 'bind', id: res.id, targetId: 'ws-normal', mode: 'scoped', confirmed: true }, ACTOR)
  assert.equal(bind.ok, false)
  assert.equal(bind.code, 'unsupported-mode')
  assert.equal(registry.get('ws-normal').allowedGroups.length, 0)

  // 2. Explicit request with wrong version / no declaration is rejected by the live SDK probe.
  res = await publish('wrong-ver', 'wrong-version', { scopedProtocol: true })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'unsupported-mode')
  assert.match(res.error || '', /shared.*independent/)
  assert.equal(center.get('pool:mcp:wrong-ver', { human: true }), null, 'unverified entry is not persisted')
  res = await publish('undeclared-scope', 'undeclared', { scopedProtocol: true })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'unsupported-mode')
  assert.equal(center.get('pool:mcp:undeclared-scope', { human: true }), null)
  let logLines = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/)
  assert.equal(logLines.includes('wrong-version'), true, 'wrong version reached real initialize handshake')
  assert.equal(logLines.includes('undeclared'), true, 'missing declaration reached real initialize handshake')

  // Explicit means boolean true, confirmed by a human in the hall.
  res = await publish('bad-flag', 'declared', { scopedProtocol: 'yes' })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'invalid-argument')
  res = await publish('no-confirm', 'declared', { scopedProtocol: true }, false)
  assert.equal(res.ok, false)
  assert.equal(res.code, 'invalid-argument')
  assert.equal(center.get('pool:mcp:no-confirm', { human: true }), null)
  assert.deepEqual(fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/), logLines, 'rejected requests never probed')

  // 3. Raw/source/modes claims in the persistence API or connector API cannot forge proof.
  const forged = center.apply({
    action: 'publish',
    resource: {
      kind: 'mcp', name: 'forged-raw', version: '1.0.0', source: 'declared', scopedProtocol: true,
      modes: ['shared', 'scoped', 'independent'],
      raw: { serverName: 'forged-raw', transport: 'stdio', command: process.execPath, args: [fixture, 'declared'] },
      mcpConfig: { serverName: 'forged-raw', transport: 'stdio', command: process.execPath, args: [fixture, 'declared'] },
    },
  })
  assert.equal(forged.ok, true, forged.error)
  assert.equal(forged.row.modes.includes('scoped'), false, 'direct publish cannot forge scoped via raw/source/modes')
  let cr = await connectorAction(connectorEnv, {
    action: 'bind', row: { ...forged.row, modes: ['shared', 'scoped', 'independent'], raw: { declared: true } },
    targetId: 'ws-second', mode: 'scoped', confirmed: true,
  })
  assert.equal(cr.ok, false)
  assert.equal(cr.code, 'UNSUPPORTED_MODE')
  cr = await connectorAction(connectorEnv, {
    action: 'bind',
    row: { id: 'pool:mcp:ghost', kind: 'mcp', name: 'ghost', sourceId: 'pool', modes: ['shared', 'scoped'], enabled: true, visibility: 'public' },
    targetId: 'ws-second', mode: 'scoped', confirmed: true,
  })
  assert.equal(cr.ok, false)
  assert.equal(cr.code, 'UNSUPPORTED_MODE')
  assert.equal(registry.get('ws-second').allowedGroups.length, 0, 'rejected forgery grants no workspace group')

  // 4. Declared v1 passes; only now does the public row advertise scoped.
  const good = await publish('scoped-mcp', 'declared', { scopedProtocol: true })
  assert.equal(good.ok, true, good.error || JSON.stringify(good))
  const id = good.id
  assert.equal(id, 'pool:mcp:scoped-mcp')
  assert.deepEqual(good.row.modes, ['shared', 'scoped', 'independent'])
  assert.equal(Object.hasOwn(good.row, 'scopedProtocol'), false)
  logLines = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/)
  assert.equal(logLines.filter(line => line === 'declared').length, 1, 'one explicit successful SDK handshake')

  // 5. Scoped bind adds the same local authorization as shared, but reports scoped explicitly.
  const cfgA = { tenant: 'tenant-alpha', region: 'us-east-1', retries: 2, dryRun: true, nullable: null }
  let b = await actions.run({ action: 'bind', id, targetId: 'ws-normal', mode: 'scoped', scopeConfig: cfgA }, ACTOR)
  assert.equal(b.ok, true, b.error || JSON.stringify(b))
  assert.equal(b.mode, 'scoped')
  assert.equal(b.effect, 'scoped-allowed-groups')
  assert.equal(b.row.bindings.find(item => item.spaceId === 'ws-normal').mode, 'scoped')
  assert.equal(registry.get('ws-normal').allowedGroups.includes('mcp:scoped-mcp'), true)
  b = await actions.run({ action: 'bind', id, targetId: 'ws-second', mode: 'scoped', scopeConfig: { tenant: 'tenant-beta', profile: 'beta-profile' } }, ACTOR)
  assert.equal(b.ok, true, b.error || JSON.stringify(b))
  assert.equal(b.mode, 'scoped')
  assert.equal(registry.get('ws-second').allowedGroups.includes('mcp:scoped-mcp'), true)

  let bm = await actions.run({ action: 'bind', id, targetId: 'main', mode: 'scoped' }, ACTOR)
  assert.equal(bm.ok, true, bm.error || JSON.stringify(bm))
  assert.equal(bm.mode, 'scoped')
  assert.equal(bm.status, 'pending')
  assert.equal(bm.effect, 'scoped-main-pending-client')
  assert.equal(bm.awaitingClient, 'scoped-consumer')

  const bi = await actions.run({ action: 'bind', id, targetId: 'ws-iso', mode: 'scoped', confirmed: true, scopeConfig: { tenant: 'tenant-iso' } }, ACTOR)
  assert.equal(bi.ok, true, bi.error || JSON.stringify(bi))
  assert.equal(bi.mode, 'scoped')
  assert.equal(bi.status, 'pending')
  assert.equal(bi.effect, 'scoped-isolated-pending-client')
  assert.equal(registry.get('ws-iso').allowedGroups.includes('mcp:scoped-mcp'), true)

  let d = center.internal.bindingDecision({ id, spaceId: 'ws-normal' })
  assert.equal(d.ok, true)
  assert.equal(d.state, 'explicit')
  assert.equal(d.mode, 'scoped')
  assert.equal(d.enabled, true)
  assert.equal(d.status, 'active')
  assert.equal(d.scopeConfig.tenant, 'tenant-alpha')
  assert.equal(d.scopeConfig.region, 'us-east-1')
  assert.equal(d.scopeConfig.retries, 2)
  assert.equal(d.scopeConfig.dryRun, true)
  assert.equal(d.scopeConfig.nullable, null)
  let db = center.internal.bindingDecision({ id, spaceId: 'ws-second' })
  assert.equal(db.scopeConfig.tenant, 'tenant-beta')
  let dm = center.internal.bindingDecision({ id, spaceId: 'main' })
  assert.equal(dm.ok, true)
  assert.equal(dm.mode, 'scoped')
  assert.equal(Object.hasOwn(dm, 'scopeConfig'), false, 'omitted optional config stays absent')
  let di = center.internal.bindingDecision({ id, spaceId: 'ws-iso' })
  assert.equal(di.mode, 'scoped')
  assert.equal(di.scopeConfig.tenant, 'tenant-iso')

  // 6. Invalid scope dictionaries are rejected without changing the stored binding.
  const badConfigs = [
    ['nested', { tenant: { inner: 'x' } }],
    ['array', { tenant: ['x'] }],
    ['secret key', { apiKey: 'plainvalue' }],
    ['secret value', { tenant: ['sk', 'live', 'THISISSECRET123456'].join('-') }],
    ['windows path', { tenant: 'C:\\Users\\private\\secret' }],
    ['unix path', { tenant: '/etc/passwd' }],
    ['traversal', { tenant: '../escape' }],
    ['too many keys', Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`field${i}`, 'v']))],
    ['too long', { tenant: 'a'.repeat(129) }],
    ['spaced value', { tenant: 'hello world' }],
    ['bad key', { 'bad key': 'v' }],
  ]
  for (const [label, cfg] of badConfigs) {
    const rejected = await actions.run({ action: 'bind', id, targetId: 'ws-normal', mode: 'scoped', scopeConfig: cfg }, ACTOR)
    assert.equal(rejected.ok, false, `scopeConfig should reject ${label}`)
    assert.equal(rejected.code, 'invalid-argument', `scopeConfig ${label} code`)
  }
  d = center.internal.bindingDecision({ id, spaceId: 'ws-normal' })
  assert.equal(d.scopeConfig.tenant, 'tenant-alpha', 'invalid updates leave the previous binding config untouched')
  assert.equal(registry.get('ws-normal').allowedGroups.includes('mcp:scoped-mcp'), true)

  // 7. Public rows/actions never disclose any per-binding config.
  const publicRow = center.list({ viewerId: 'ws-normal', human: false }).find(row => row.id === id)
  const publicText = JSON.stringify(publicRow)
  const actionText = JSON.stringify(actions.list(ACTOR))
  for (const hidden of ['scopeConfig', 'tenant-alpha', 'tenant-beta', 'tenant-iso', 'region']) {
    assert.equal(publicText.includes(hidden), false, `public center row must not disclose ${hidden}`)
    assert.equal(actionText.includes(hidden), false, `actions.list must not disclose ${hidden}`)
  }
  for (const binding of publicRow.bindings) {
    for (const key of Object.keys(binding)) assert.equal(['spaceId', 'mode', 'enabled', 'status'].includes(key), true, `public binding key ${key}`)
  }

  // 8. Disable/resume keeps only this binding's config and updates the grant.
  let off = await actions.run({ action: 'enable', id, targetId: 'ws-normal', enabled: false }, ACTOR)
  assert.equal(off.ok, true, off.error || JSON.stringify(off))
  assert.equal(off.mode, 'scoped')
  assert.equal(off.effect, 'scoped-allowed-groups')
  assert.equal(registry.get('ws-normal').allowedGroups.includes('mcp:scoped-mcp'), false)
  let paused = center.internal.bindingDecision({ id, spaceId: 'ws-normal' })
  assert.equal(paused.enabled, false)
  assert.equal(paused.status, 'paused')
  assert.equal(paused.scopeConfig.tenant, 'tenant-alpha')
  let on = await actions.run({ action: 'enable', id, targetId: 'ws-normal', enabled: true }, ACTOR)
  assert.equal(on.ok, true, on.error || JSON.stringify(on))
  assert.equal(on.mode, 'scoped')
  assert.equal(on.effect, 'scoped-allowed-groups')
  assert.equal(registry.get('ws-normal').allowedGroups.includes('mcp:scoped-mcp'), true)
  d = center.internal.bindingDecision({ id, spaceId: 'ws-normal' })
  assert.equal(d.status, 'active')
  assert.equal(d.scopeConfig.region, 'us-east-1')

  // Updating this binding's config is local to it; another target keeps its own values.
  const updated = await actions.run({ action: 'bind', id, targetId: 'ws-normal', mode: 'scoped', scopeConfig: { tenant: 'tenant-alpha-2' } }, ACTOR)
  assert.equal(updated.ok, true, updated.error || JSON.stringify(updated))
  assert.equal(updated.changed, true)
  assert.equal(updated.mode, 'scoped')
  d = center.internal.bindingDecision({ id, spaceId: 'ws-normal' })
  assert.equal(d.scopeConfig.tenant, 'tenant-alpha-2')
  assert.equal(center.internal.bindingDecision({ id, spaceId: 'ws-second' }).scopeConfig.tenant, 'tenant-beta')
  assert.equal(JSON.stringify(actions.list(ACTOR)).includes('tenant-alpha-2'), false)

  // 9. Unbind removes the grant and tombstone drops this binding's config.
  const ub = await actions.run({ action: 'unbind', id, targetId: 'ws-normal' }, ACTOR)
  assert.equal(ub.ok, true, ub.error || JSON.stringify(ub))
  assert.equal(ub.mode, 'scoped')
  assert.equal(ub.effect, 'scoped-allowed-groups')
  assert.equal(registry.get('ws-normal').allowedGroups.includes('mcp:scoped-mcp'), false)
  const removed = center.internal.bindingDecision({ id, spaceId: 'ws-normal' })
  assert.equal(removed.state, 'removed')
  assert.equal(Object.hasOwn(removed, 'scopeConfig'), false)
  assert.equal(registry.get('ws-second').allowedGroups.includes('mcp:scoped-mcp'), true, 'other scoped binding remains authorized')

  // 10. On-disk storage is per binding; public rows never carry it.
  const disk = JSON.parse(fs.readFileSync(resourceCenterStateFile(root), 'utf8'))
  const stored = disk.entries[id]
  assert.equal(stored.scopedProtocol, true)
  const bindings = disk.bindings[id]
  assert.equal(bindings['ws-second'].scopeConfig.tenant, 'tenant-beta')
  assert.equal(bindings['ws-second'].scopeConfig.profile, 'beta-profile')
  assert.equal(bindings['ws-iso'].scopeConfig.tenant, 'tenant-iso')
  assert.equal(Object.hasOwn(bindings.main, 'scopeConfig'), false)
  assert.equal(Object.hasOwn(bindings['ws-normal'], 'scopeConfig'), false)
  assert.equal(Object.hasOwn(disk.entries, 'pool:mcp:wrong-ver'), false)
  assert.equal(Object.hasOwn(disk.entries, 'pool:mcp:undeclared-scope'), false)
  const finalPublic = JSON.stringify(center.list({ viewerId: 'main', human: false }))
  for (const hidden of ['tenant-alpha', 'tenant-alpha-2', 'tenant-beta', 'tenant-iso', 'scopeConfig']) {
    assert.equal(finalPublic.includes(hidden), false, `final public listing must not disclose ${hidden}`)
  }

  // 11. Changing a verified release's config clears proof until a new handshake.
  const released = center.apply({
    action: 'update', id, version: '1.1.0',
    payload: { mcpConfig: { serverName: 'scoped-mcp', transport: 'stdio', command: process.execPath, args: [fixture, 'declared'] } },
  })
  assert.equal(released.ok, true, released.error || JSON.stringify(released))
  const afterUpdate = center.get(id, { human: true })
  assert.equal(afterUpdate.modes.includes('scoped'), false, 'changed release config requires a fresh verification')
})
