/**
 * task-68: pool release archive, idle-gated switching, source-uninstall
 * retention, legacy state recovery, hidden-source behaviour, reference-only
 * credential capture and honest `scoped` advertisement.
 *
 * Every fixture lives in a fresh realpath'd mkdtemp directory and is removed
 * only through safeRemoveDir. No real profile, registry or network is touched.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createResourceCenter, resourceCenterStateFile } from '../lib/resource-center.js'
import { resourceId, KIND_MODES, normalizeModes } from '../lib/resource-inventory.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { monitorReleases } from '../lib/release-monitor.js'

test('release monitor: stale idle flags, active main, unknown work and activity changes hold; idle resident releases',async t=>{
  const f=makeHome(t), id='pool:skill:idle-switch'
  let main=true, work={busy:false,unknown:true}, probes=0
  const hostManager={getStatus:()=>({state:'keepalive',pid:4,busy:false}),async inspectSpaceActivity(){probes++;return work}}
  const env={registry:f.registry,mainHome:f.root,hostManager,mainBusy:async()=>main}
  const center=createResourceCenter(env), monitor=monitorReleases(env)
  t.after(()=>monitor.dispose())
  await monitor.check(); assert.equal(probes,0)
  assert.equal(center.apply({action:'publish',resource:{kind:'skill',name:'idle-switch',version:'1'}}).ok,true)
  for(const targetId of ['main','ws-b'])assert.equal(center.apply({action:'bind',id,targetId,mode:'shared'}).ok,true)
  assert.equal(center.apply({action:'update',id,version:'2'}).deferred,true)
  const old=center.internal.pendingReferences().revision
  await monitor.check(); main=false; await monitor.check()
  work={busy:true}; await monitor.check(); assert.equal(center.get(id).version,'1')
  assert.equal(center.settle({main:false,'ws-b':false},old+1).code,'state-changed')
  work={busy:false,unknown:false,scheduledTasks:[{enabled:true}]}
  assert.equal((await monitor.check()).settled.length,1)
  assert.equal(center.get(id).version,'2'); assert.equal(probes,4)
  await monitor.check(); assert.equal(probes,4)
})

const S = {
  apiKey: 'APIKEY_SECRET_main_998877',
  bearer: 'Bearer BEARER_SECRET_main_6655',
  arg: 'MAIN_ARG_SECRET_4242',
  spaceToken: 'SPACE_TOKEN_SECRET_2222',
  spaceArg: 'SPACE_ARG_SECRET_3131',
  explicitToken: 'EXPLICIT_TOKEN_SECRET_7777',
}

function write(root, rel, data) {
  const file = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return file
}

function mainPatch(includeMcp = true) {
  if (!includeMcp) return '# main MCP removed by fixture\n'
  return [
    '- insert:',
    '    - id: mcp-server-main-mcp',
    "      name: '@deepseek-ai/dsh-mcp-manager/server'",
    '      config:',
    '        serverName: main-mcp',
    '        transport: stdio',
    '        command: node',
    '        args:',
    `          - ${JSON.stringify(S.arg)}`,
    '        env:',
    `          API_KEY: ${JSON.stringify(S.apiKey)}`,
    '- id: mcp-server-main-mcp',
    '  config:',
    '    headers:',
    `      Authorization: ${JSON.stringify(S.bearer)}`,
    '',
  ].join('\n')
}

function spacePatch() {
  return [
    '- insert:',
    '    - id: mcp-server-space-mcp',
    "      name: '@deepseek-ai/dsh-mcp-manager/server'",
    '      config:',
    '        serverName: space-mcp',
    '        transport: stdio',
    '        command: node',
    '        args:',
    `          - ${JSON.stringify(S.spaceArg)}`,
    '        env:',
    `          SPACE_TOKEN: ${JSON.stringify(S.spaceToken)}`,
    '',
  ].join('\n')
}

function makeHome(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-next-versions-')))
  t.after(() => {
    try { safeRemoveDir(root) } catch (error) { console.error('cleanup failed', error); process.exitCode = 1 }
  })
  // Main desktop profile: one plugin, one MCP row, one enabled local tool.
  write(root, 'profiles/desktop/package.json', {
    name: 'fixture-desktop', private: true,
    dependencies: { 'main-plugin': '1.0.0' },
    dsh: { profile: { bundles: ['main-plugin'] } },
  })
  write(root, 'profiles/desktop/node_modules/main-plugin/package.json', {
    name: 'main-plugin', version: '1.0.0', description: 'Main fixture plugin',
  })
  write(root, 'profiles/desktop/cordis.patch.yml', mainPatch(true))
  write(root, 'plugin-data/dsh-isolated-workspaces/tools/main_tool.mjs', '// fixture local tool\nexport default {}\n')

  // Normal workspace ws-a: its own skill and its own MCP server.
  write(root, 'workspaces/ws-a/profiles/web/package.json', { name: 'ws-a-profile', private: true, dependencies: {}, dsh: { profile: { bundles: [] } } })
  write(root, 'workspaces/ws-a/profiles/web/cordis.patch.yml', spacePatch())
  write(root, 'workspaces/ws-a/skills/space-skill/SKILL.md', '---\nname: space-skill\ndescription: Workspace A own skill\n---\nfixture body\n')
  fs.mkdirSync(path.join(root, 'workspaces', 'ws-b'), { recursive: true })

  const records = [
    { id: 'ws-a', name: 'Workspace A', archived: false, isolationMode: 'normal', plugins: [], allowedGroups: [], allowedSkills: [], allowedLocalTools: [], models: { allowed: [], customProviders: [] } },
    { id: 'ws-b', name: 'Workspace B', archived: false, isolationMode: 'normal', plugins: [], allowedGroups: [], allowedSkills: [], allowedLocalTools: [], models: { allowed: [], customProviders: [] } },
  ]
  const registry = {
    records,
    get(id) { return records.find(record => record.id === id) || null },
    list({ includeArchived = true } = {}) { return records.filter(record => includeArchived || !record.archived) },
    getMainEnabledLocalTools() { return ['main_tool'] },
  }
  const center = createResourceCenter({ registry, mainHome: root })
  return { root, registry, center, stateFile: resourceCenterStateFile(root) }
}

// ---------------------------------------------------------------------------
// 1. Honest tiers: scoped is only advertised for plugins.

test('scoped tier is only advertised for plugins; tool/model/preset/mcp/skill/prompt reject it', t => {
  const f = makeHome(t)
  for (const kind of ['mcp', 'skill', 'tool', 'model', 'preset', 'prompt']) {
    assert.deepEqual([...KIND_MODES[kind]], ['shared', 'independent'], `${kind} modes`)
    assert.deepEqual(normalizeModes(kind, ['scoped', 'shared', 'bogus', 'independent']), ['shared', 'independent'], `${kind} normalize drops scoped`)
  }
  // Plugin keeps scoped for catalog compatibility after explicit confirmation.
  assert.deepEqual([...KIND_MODES.plugin], ['shared', 'scoped', 'independent'])

  const rows = f.center.list({ human: true })
  for (const row of rows) {
    if (row.kind !== 'plugin') assert.equal(row.modes.includes('scoped'), false, `${row.id} must not claim scoped`)
  }
  const toolRow = rows.find(row => row.kind === 'tool' && row.name === 'main_tool')
  assert.ok(toolRow, 'fixture tool listed')
  let res = f.center.apply({ action: 'bind', id: toolRow.id, targetId: 'ws-a', mode: 'scoped', confirmed: true })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'unsupported-mode')
  assert.deepEqual(res.modes, ['shared', 'independent'])

  const pluginRow = rows.find(row => row.kind === 'plugin' && row.name === 'main-plugin')
  res = f.center.apply({ action: 'bind', id: pluginRow.id, targetId: 'ws-a', mode: 'scoped' })
  assert.equal(res.ok, true)
  assert.ok(res.row.bindings.some(binding => binding.spaceId === 'ws-a' && binding.mode === 'scoped' && binding.status === 'active'))
})

// ---------------------------------------------------------------------------
// 2. Credentials: automatic capture is reference-only.

test('publish stores only a credential reference; host-internal reads resolve live; uninstall retains the pool copy', t => {
  const f = makeHome(t)
  const mainMcpId = resourceId('main', 'mcp', 'main-mcp')
  let res = f.center.apply({ action: 'publish', id: mainMcpId })
  assert.equal(res.ok, true)
  const poolId = res.id
  assert.equal(poolId, 'pool:mcp:main-mcp')

  // Durable state must not contain any plaintext credential from the source.
  const diskText = fs.readFileSync(f.stateFile, 'utf8')
  for (const secret of [S.apiKey, S.bearer.replace('Bearer ', ''), S.arg]) {
    assert.equal(diskText.includes(secret), false, `state file must not persist ${secret}`)
  }
  const saved = JSON.parse(diskText).entries[poolId]
  assert.equal(saved.payload.config, undefined, 'no automatic raw config copy stored')
  assert.equal(saved.payload.configRef.kind, 'mcp-config')
  assert.equal(saved.payload.configRef.sourceId, 'main')
  assert.equal(saved.payload.configRef.rowId, mainMcpId)

  // Host-internal readers still see the live config, resolved in memory.
  const cfg = f.center.internal.mcpConfig({ id: poolId })
  assert.equal(cfg.ok, true)
  assert.equal(cfg.config.command, 'node')
  assert.equal(cfg.config.env.API_KEY, S.apiKey)
  assert.equal(cfg.config.headers.Authorization, S.bearer)
  const internalEntry = f.center.internal.getPoolEntry(poolId)
  assert.equal(internalEntry.payload.config.env.API_KEY, S.apiKey)
  assert.equal(internalEntry.payload.configRef.rowId, mainMcpId)
  assert.equal(internalEntry.originStatus, 'live')

  // Public projections never carry raw configs or secrets.
  const pub = JSON.stringify(f.center.list({ human: true }))
  for (const secret of [S.apiKey, S.bearer.replace('Bearer ', ''), S.arg, 'configRef']) assert.equal(pub.includes(secret), false, `public listing hides ${secret}`)

  // Uninstall the main MCP source: the catalogued pool entry is retained, but
  // the reference no longer resolves and nothing plaintext was kept.
  write(f.root, 'profiles/desktop/cordis.patch.yml', mainPatch(false))
  assert.equal(f.center.get(mainMcpId), null, 'uninstalled source row gone')
  const kept = f.center.get(poolId, { human: true })
  assert.ok(kept && kept.sourceId === 'pool' && kept.name === 'main-mcp', 'pool copy retained after source uninstall')
  assert.equal(f.center.internal.getPoolEntry(poolId).originStatus, 'retained')
  const gone = f.center.internal.mcpConfig({ id: poolId })
  assert.equal(gone.ok, false)
  assert.equal(gone.code, 'CONFIG_UNAVAILABLE')
  assert.equal(fs.readFileSync(f.stateFile, 'utf8').includes(S.apiKey), false, 'still no plaintext after uninstall')

  // Explicit host-supplied raw config stays an explicit, internal-only choice
  // (catalog compatibility); lists never see it.
  const explicit = f.center.apply({
    action: 'publish',
    resource: { kind: 'mcp', name: 'explicit-mcp', version: '1.0.0', mcpConfig: { command: 'node', env: { TOKEN: S.explicitToken } } },
  })
  assert.equal(explicit.ok, true)
  assert.equal(JSON.stringify(f.center.list({ human: true })).includes(S.explicitToken), false)
  assert.equal(f.center.internal.mcpConfig({ id: explicit.id }).config.env.TOKEN, S.explicitToken)
})

// ---------------------------------------------------------------------------
// 3. Release archive basics + persistence.

test('update archives the previous release, persists across instances, and no-ops when unchanged', t => {
  const f = makeHome(t)
  const id = 'pool:skill:versioned-skill'
  let res = f.center.apply({
    action: 'publish',
    resource: { kind: 'skill', name: 'versioned-skill', version: '1.0.0', description: 'v1 release', payload: { manifest: { entry: 'v1.js' } } },
  })
  assert.equal(res.ok, true)
  res = f.center.apply({ action: 'update', id, version: '2.0.0', description: 'v2 release', payload: { manifest: { entry: 'v2.js' } } })
  assert.equal(res.ok, true)
  assert.equal(res.deferred, false)
  assert.equal(res.switched, true)
  assert.equal(res.fromVersion, '1.0.0')
  assert.equal(res.toVersion, '2.0.0')
  assert.equal(res.archivedRelease.version, '1.0.0')
  assert.equal(res.row.version, '2.0.0')
  assert.equal(res.row.description, 'v2 release')

  const fresh = createResourceCenter({ registry: f.registry, mainHome: f.root })
  const info = fresh.internal.versions(id)
  assert.equal(info.ok, true)
  assert.equal(info.version, '2.0.0')
  assert.equal(info.archived.length, 1)
  assert.equal(info.archived[0].version, '1.0.0')
  assert.equal(info.archived[0].archiveId, res.archivedRelease.archiveId)
  const entry = fresh.internal.getPoolEntry(id)
  assert.deepEqual(entry.payload, { manifest: { entry: 'v2.js' } })
  assert.equal(entry.description, 'v2 release')

  const noop = fresh.apply({ action: 'update', id, version: '2.0.0' })
  assert.equal(noop.ok, true)
  assert.equal(noop.unchanged, true)
  assert.equal(noop.deferred, false)
  assert.equal(fresh.internal.getPoolEntry(id).versions.length, 1)

  const missing = fresh.apply({ action: 'update', id: 'pool:skill:missing', version: '9.9.9' })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'not-found')
  const sourceEdit = fresh.apply({ action: 'update', id: resourceId('main', 'plugin', 'main-plugin'), version: '9.9.9' })
  assert.equal(sourceEdit.ok, false)
  assert.equal(sourceEdit.code, 'forbidden')
  const badUpdate = fresh.apply({ action: 'update', id, version: '' })
  assert.equal(badUpdate.ok, false)
  assert.equal(badUpdate.code, 'invalid-argument')
})

// ---------------------------------------------------------------------------
// 4. Busy/idle gating with persistence.

test('a busy referencing workspace defers the switch; pending survives restart, coalesces and settles when idle', t => {
  const f = makeHome(t)
  const activity = { main: false, 'ws-a': true, 'ws-b': false }
  const center = createResourceCenter({ registry: f.registry, mainHome: f.root, activity: target => activity[target] })
  const id = 'pool:skill:busy-skill'
  center.apply({ action: 'publish', resource: { kind: 'skill', name: 'busy-skill', version: '1.0.0', description: 'v1' } })
  let res = center.apply({ action: 'bind', id, targetId: 'ws-a', mode: 'shared' })
  assert.equal(res.ok, true)

  res = center.apply({ action: 'update', id, version: '2.0.0', description: 'v2' })
  assert.equal(res.ok, true)
  assert.equal(res.deferred, true)
  assert.equal(res.reason, 'busy')
  assert.deepEqual(res.busyWith, ['ws-a'])
  assert.equal(res.pending.version, '2.0.0')
  assert.equal(center.get(id).version, '1.0.0')
  assert.equal(center.get(id).description, 'v1')

  // Persisted pending survives a new center instance.
  const fresh = createResourceCenter({ registry: f.registry, mainHome: f.root, activity: target => activity[target] })
  assert.equal(fresh.internal.versions(id).pendingUpdate.version, '2.0.0')
  assert.equal(fresh.internal.versions(id).version, '1.0.0')
  const refs = fresh.internal.references(id)
  assert.equal(refs.ok, true)
  assert.deepEqual(refs.busy, ['ws-a'])
  assert.equal(refs.hold, true)

  // Still busy: trusted settle with explicit facts does not switch.
  let out = fresh.settle({ 'ws-a': true })
  assert.equal(out.ok, true)
  assert.equal(out.settled.length, 0)
  assert.equal(out.deferred.length, 1)
  assert.equal(out.deferred[0].reason, 'busy')

  // A newer update coalesces into the pending target; nothing switches yet.
  res = fresh.apply({ action: 'update', id, version: '3.0.0', description: 'v3' })
  assert.equal(res.deferred, true)
  assert.equal(res.pending.version, '3.0.0')
  assert.equal(fresh.get(id).version, '1.0.0')

  // Workspace goes idle: `apply({action:'settle'})` uses the configured probe.
  activity['ws-a'] = false
  out = fresh.apply({ action: 'settle' })
  assert.equal(out.ok, true)
  assert.equal(out.settled.length, 1)
  assert.equal(out.settled[0].id, id)
  assert.equal(out.settled[0].fromVersion, '1.0.0')
  assert.equal(out.settled[0].toVersion, '3.0.0')
  const row = fresh.get(id)
  assert.equal(row.version, '3.0.0')
  assert.equal(row.description, 'v3')
  assert.equal(row.bindings.find(binding => binding.spaceId === 'ws-a').status, 'active')
  // v2 never became active: only v1 is archived.
  let info = fresh.internal.versions(id)
  assert.equal(info.pendingUpdate, null)
  assert.equal(info.archived.length, 1)
  assert.equal(info.archived[0].version, '1.0.0')

  // Pending update can be cancelled while waiting.
  activity['ws-a'] = true
  res = fresh.apply({ action: 'update', id, version: '4.0.0' })
  assert.equal(res.deferred, true)
  const cancelled = fresh.apply({ action: 'cancelUpdate', id })
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.pending.version, '4.0.0')
  assert.equal(fresh.internal.versions(id).pendingUpdate, null)
  assert.equal(fresh.get(id).version, '3.0.0')
  assert.equal(fresh.apply({ action: 'cancelUpdate', id }).code, 'not-found')
})

// ---------------------------------------------------------------------------
// 5. Which references block; unknown activity; hostManager probe.

test('independent copies and disabled bindings never block; unknown activity holds unless opted out; hostManager.busy gates', t => {
  const activity = { main: false, 'ws-a': true, 'ws-b': true }
  const f = makeHome(t)
  const center = createResourceCenter({ registry: f.registry, mainHome: f.root, activity: target => activity[target] })

  // Independent binding = separate copy, not a runtime user of this release.
  const indie = 'pool:skill:indie-skill'
  center.apply({ action: 'publish', resource: { kind: 'skill', name: 'indie-skill', version: '1.0.0' } })
  center.apply({ action: 'bind', id: indie, targetId: 'ws-a', mode: 'independent' })
  let res = center.apply({ action: 'update', id: indie, version: '2.0.0' })
  assert.equal(res.deferred, false)
  assert.equal(res.switched, true)
  assert.equal(center.get(indie).version, '2.0.0')

  // Disabled shared binding is not doing work.
  const disabled = 'pool:skill:disabled-ref-skill'
  center.apply({ action: 'publish', resource: { kind: 'skill', name: 'disabled-ref-skill', version: '1.0.0' } })
  center.apply({ action: 'bind', id: disabled, targetId: 'ws-a', mode: 'shared' })
  const pausedRes = center.apply({ action: 'enable', id: disabled, targetId: 'ws-a', enabled: false })
  assert.equal(pausedRes.ok, true)
  res = center.apply({ action: 'update', id: disabled, version: '2.0.0' })
  assert.equal(res.deferred, false)
  assert.equal(center.get(disabled).version, '2.0.0')

  // No probe at all: an unobservable target is not proven idle -> holds.
  const f2 = makeHome(t)
  const plainCenter = f2.center
  const unknownId = 'pool:skill:unknown-skill'
  plainCenter.apply({ action: 'publish', resource: { kind: 'skill', name: 'unknown-skill', version: '1.0.0' } })
  plainCenter.apply({ action: 'bind', id: unknownId, targetId: 'ws-b', mode: 'shared' })
  res = plainCenter.apply({ action: 'update', id: unknownId, version: '2.0.0' })
  assert.equal(res.deferred, true)
  assert.equal(res.reason, 'activity-unknown')
  assert.deepEqual(res.unknownWith, ['ws-b'])
  assert.equal(plainCenter.apply({ action: 'settle' }).settled.length, 0)
  assert.equal(plainCenter.get(unknownId).version, '1.0.0')
  // Trusted facts settle it.
  const settled = plainCenter.settle({ 'ws-b': false })
  assert.equal(settled.settled.length, 1)
  assert.equal(plainCenter.get(unknownId).version, '2.0.0')

  // Optimistic opt-out lets unknown through.
  const optimistic = createResourceCenter({ registry: f2.registry, mainHome: f2.root, holdOnUnknownActivity: false })
  const optimisticId = 'pool:skill:optimistic-skill'
  optimistic.apply({ action: 'publish', resource: { kind: 'skill', name: 'optimistic-skill', version: '1.0.0' } })
  optimistic.apply({ action: 'bind', id: optimisticId, targetId: 'ws-b', mode: 'shared' })
  res = optimistic.apply({ action: 'update', id: optimisticId, version: '2.0.0' })
  assert.equal(res.deferred, false)
  assert.equal(optimistic.get(optimisticId).version, '2.0.0')

  // hostManager.getStatus(spaceId).busy gates and then releases.
  const f3 = makeHome(t)
  const status = { 'ws-b': { busy: true } }
  const hostManager = { getStatus(id) { return { busy: !!(status[id] && status[id].busy) } } }
  const hmCenter = createResourceCenter({ registry: f3.registry, mainHome: f3.root, hostManager })
  const hmId = 'pool:skill:hm-skill'
  hmCenter.apply({ action: 'publish', resource: { kind: 'skill', name: 'hm-skill', version: '1.0.0' } })
  hmCenter.apply({ action: 'bind', id: hmId, targetId: 'ws-b', mode: 'shared' })
  res = hmCenter.apply({ action: 'update', id: hmId, version: '2.0.0' })
  assert.equal(res.deferred, true)
  assert.equal(res.reason, 'busy')
  assert.deepEqual(res.busyWith, ['ws-b'])
  status['ws-b'].busy = false
  const out = hmCenter.settle()
  assert.equal(out.settled.length, 1)
  assert.equal(hmCenter.get(hmId).version, '2.0.0')
})

// ---------------------------------------------------------------------------
// 6. Republishing a newer source release is idle-gated; retention; restore.

test('a newer source version is held while the referencing workspace is busy, then archived and restorable after source uninstall', t => {
  const f = makeHome(t)
  const activity = { main: false, 'ws-a': true }
  const center = createResourceCenter({ registry: f.registry, mainHome: f.root, activity: target => activity[target] })
  const srcId = resourceId('main', 'plugin', 'main-plugin')
  let res = center.apply({ action: 'publish', id: srcId })
  assert.equal(res.ok, true)
  const poolId = res.id
  assert.equal(poolId, 'pool:plugin:main-plugin')
  assert.equal(res.row.version, '1.0.0')
  res = center.apply({ action: 'bind', id: poolId, targetId: 'ws-a', mode: 'shared' })
  assert.equal(res.ok, true)
  assert.equal(res.row.bindings.find(binding => binding.spaceId === 'ws-a').status, 'active')

  // Main upgrades the plugin to 2.0.0 while ws-a is still working.
  write(f.root, 'profiles/desktop/node_modules/main-plugin/package.json', { name: 'main-plugin', version: '2.0.0', description: 'Main fixture plugin v2' })
  assert.equal(center.get(srcId).version, '2.0.0')
  res = center.apply({ action: 'publish', id: srcId, description: 'Release 2' })
  assert.equal(res.ok, true)
  assert.equal(res.deferred, true)
  assert.equal(res.reason, 'busy')
  assert.equal(res.pending.version, '2.0.0')
  assert.equal(center.get(poolId).version, '1.0.0')
  assert.equal(center.get(poolId).description, 'Main fixture plugin', 'old release metadata stays while deferred')
  assert.equal(center.internal.versions(poolId).pendingUpdate.version, '2.0.0')

  // Idle after a restart: settle switches all users together and archives v1.
  activity['ws-a'] = false
  const fresh = createResourceCenter({ registry: f.registry, mainHome: f.root, activity: target => activity[target] })
  const out = fresh.settle()
  assert.equal(out.settled.length, 1)
  assert.equal(out.settled[0].id, poolId)
  assert.equal(out.settled[0].toVersion, '2.0.0')
  assert.equal(fresh.get(poolId).version, '2.0.0')
  assert.equal(fresh.get(poolId).description, 'Release 2')
  let info = fresh.internal.versions(poolId)
  assert.equal(info.archived.length, 1)
  assert.equal(info.archived[0].version, '1.0.0')
  const v1ArchiveId = info.archived[0].archiveId

  // Re-publishing the same version is not a switch and applies immediately.
  res = fresh.apply({ action: 'publish', id: srcId })
  assert.equal(res.ok, true)
  assert.equal(res.deferred, undefined)
  assert.equal(fresh.get(poolId).version, '2.0.0')
  assert.equal(fresh.internal.versions(poolId).archived.length, 1, 'same-version publish adds no archive')

  // Uninstall the main plugin completely.
  write(f.root, 'profiles/desktop/package.json', { name: 'fixture-desktop', private: true, dependencies: {}, dsh: { profile: { bundles: [] } } })
  fs.rmSync(path.join(f.root, 'profiles', 'desktop', 'node_modules', 'main-plugin'), { recursive: true, force: true })
  assert.equal(fresh.get(srcId), null, 'source row gone after uninstall')
  const kept = fresh.get(poolId, { human: true })
  assert.ok(kept && kept.sourceId === 'pool' && kept.name === 'main-plugin' && kept.version === '2.0.0', 'pool release retained after source uninstall')
  assert.equal(fresh.internal.versions(poolId).originStatus, 'retained')
  assert.equal(fresh.internal.getPoolEntry(poolId).originStatus, 'retained')

  // Restore the archived v1 release (old description/state) after uninstall.
  res = fresh.apply({ action: 'restoreVersion', id: poolId, archiveId: v1ArchiveId })
  assert.equal(res.ok, true)
  assert.equal(res.deferred, false)
  assert.equal(res.fromVersion, '2.0.0')
  assert.equal(res.toVersion, '1.0.0')
  assert.equal(fresh.get(poolId).version, '1.0.0')
  assert.equal(fresh.get(poolId).description, 'Main fixture plugin')
  info = fresh.internal.versions(poolId)
  assert.equal(info.archived.length, 1)
  assert.equal(info.archived[0].version, '2.0.0')
})

// ---------------------------------------------------------------------------
// 7. restoreVersion / deleteVersion reference checks and full state restore.

test('restore and delete enforce active references and restore complete archived state', t => {
  const f = makeHome(t)
  const activity = { main: false, 'ws-a': true }
  const center = createResourceCenter({ registry: f.registry, mainHome: f.root, activity: target => activity[target] })
  const id = 'pool:skill:archive-skill'
  center.apply({
    action: 'publish',
    resource: { kind: 'skill', name: 'archive-skill', version: '1.0.0', description: 'first', payload: { manifest: { entry: 'v1.js', keep: true } } },
  })
  activity['ws-a'] = false
  let res = center.apply({ action: 'update', id, version: '2.0.0', description: 'second', payload: { manifest: { entry: 'v2.js' } }, digest: 'digest-v2', snapshotId: 'snap-v2' })
  assert.equal(res.deferred, false)
  res = center.apply({ action: 'update', id, version: '3.0.0', description: 'third', payload: { manifest: { entry: 'v3.js' } } })
  assert.equal(res.deferred, false)
  let info = center.internal.versions(id)
  assert.deepEqual(info.archived.map(item => item.version), ['1.0.0', '2.0.0'])
  const arcV1 = info.archived[0]
  const arcV2 = info.archived[1]
  const entryV2 = center.internal.getPoolEntry(id)
  assert.equal(entryV2.version, '3.0.0')
  assert.equal(entryV2.digest, 'digest-v2', 'v3 update keeps unspecified digest metadata')

  res = center.apply({ action: 'bind', id, targetId: 'ws-a', mode: 'shared' })
  assert.equal(res.ok, true)
  activity['ws-a'] = true

  // Restore to v1 is deferred while ws-a is busy.
  res = center.apply({ action: 'restoreVersion', id, archiveId: arcV1.archiveId })
  assert.equal(res.ok, true)
  assert.equal(res.deferred, true)
  assert.equal(res.reason, 'busy')
  assert.equal(res.pending.kind, 'restore')
  assert.equal(res.pending.archiveId, arcV1.archiveId)
  assert.equal(center.get(id).version, '3.0.0')

  // Cannot delete the archived release a pending restore depends on.
  let del = center.apply({ action: 'deleteVersion', id, archiveId: arcV1.archiveId })
  assert.equal(del.ok, false)
  assert.equal(del.code, 'in-use')
  assert.ok(del.migration && Array.isArray(del.migration.versions))
  assert.equal(del.pending.archiveId, arcV1.archiveId)

  // Cannot delete the active release while it is referenced: lists users and migration entries.
  del = center.apply({ action: 'deleteVersion', id, version: '3.0.0' })
  assert.equal(del.ok, false)
  assert.equal(del.code, 'in-use')
  assert.equal(del.users.length, 1)
  assert.equal(del.users[0].spaceId, 'ws-a')
  assert.equal(del.users[0].status, 'active')
  assert.ok(del.migration.versions.some(item => item.version === '1.0.0'))
  assert.ok(del.migration.actions.includes('restoreVersion'))

  // remove carries the same users + migration detail and keeps the legacy bindings key.
  const rem = center.apply({ action: 'remove', id })
  assert.equal(rem.ok, false)
  assert.equal(rem.code, 'in-use')
  assert.equal(rem.bindings.length, 1)
  assert.equal(rem.users.length, 1)
  assert.ok(rem.migration && rem.migration.current === '3.0.0')

  // An archived release nobody targets can be deleted.
  del = center.apply({ action: 'deleteVersion', id, archiveId: arcV2.archiveId })
  assert.equal(del.ok, true)
  assert.equal(del.deleted.version, '2.0.0')
  assert.equal(del.deleted.archiveId, arcV2.archiveId)
  info = center.internal.versions(id)
  assert.deepEqual(info.archived.map(item => item.version), ['1.0.0'])

  // Idle: the pending restore swaps state in full and archives the replaced release.
  activity['ws-a'] = false
  const out = center.settle()
  assert.equal(out.settled.length, 1)
  assert.equal(out.settled[0].kind, 'restore')
  assert.equal(out.settled[0].toVersion, '1.0.0')
  const row = center.get(id)
  assert.equal(row.version, '1.0.0')
  assert.equal(row.description, 'first')
  assert.equal(row.bindings.find(binding => binding.spaceId === 'ws-a').status, 'active')
  const restoredEntry = center.internal.getPoolEntry(id)
  assert.deepEqual(restoredEntry.payload, { manifest: { entry: 'v1.js', keep: true } })
  assert.equal(restoredEntry.digest, undefined)
  assert.equal(restoredEntry.snapshotId, undefined)
  info = center.internal.versions(id)
  assert.deepEqual(info.archived.map(item => item.version), ['3.0.0'])

  // Deleting the active release is blocked while referenced.
  del = center.apply({ action: 'deleteVersion', id, version: '1.0.0' })
  assert.equal(del.ok, false)
  assert.equal(del.code, 'in-use')

  // Unbind; deleting the active release now promotes the only archived release.
  center.apply({ action: 'unbind', id, targetId: 'ws-a' })
  del = center.apply({ action: 'deleteVersion', id, version: '1.0.0' })
  assert.equal(del.ok, true)
  assert.equal(del.deleted.version, '1.0.0')
  assert.equal(del.promoted.version, '3.0.0')
  assert.equal(center.get(id).version, '3.0.0')
  assert.equal(center.get(id).description, 'third')
  assert.equal(center.internal.versions(id).archived.length, 0)

  // With no archive left, deleting the unreferenced active release removes the entry.
  del = center.apply({ action: 'deleteVersion', id, version: '3.0.0' })
  assert.equal(del.ok, true)
  assert.equal(del.removedEntry, true)
  assert.equal(center.get(id), null)

  const notFound = center.apply({ action: 'deleteVersion', id: 'pool:skill:missing', archiveId: 'arc-x' })
  assert.equal(notFound.ok, false)
  assert.equal(notFound.code, 'not-found')
  // Unknown archiveId on an existing entry never silently targets the active release.
  center.apply({ action: 'publish', resource: { kind: 'skill', name: 'kept-skill', version: '1.0.0' } })
  const badArchive = center.apply({ action: 'deleteVersion', id: 'pool:skill:kept-skill', archiveId: 'arc-does-not-exist' })
  assert.equal(badArchive.ok, false)
  assert.equal(badArchive.code, 'not-found')
  assert.equal(center.get('pool:skill:kept-skill').version, '1.0.0')
  const badRestore = center.apply({ action: 'restoreVersion', id: 'pool:skill:kept-skill', version: '0.0.1' })
  assert.equal(badRestore.ok, false)
  assert.equal(badRestore.code, 'not-found')
})

// ---------------------------------------------------------------------------
// 8. Legacy state recovery + plaintext auto-config migration.

test('legacy state files load untouched, auto-copied plaintext migrates to a reference on write, and old releases restore', t => {
  const f = makeHome(t)
  const mainMcpId = resourceId('main', 'mcp', 'main-mcp')
  const legacy = {
    version: 1,
    revision: 7,
    updatedAt: '2026-01-01T00:00:00.000Z',
    entries: {
      'pool:mcp:legacy-mcp': {
        id: 'pool:mcp:legacy-mcp', kind: 'mcp', name: 'main-mcp', version: '1.0.0', description: 'legacy copy',
        visibility: 'public', enabled: true, modes: ['shared', 'independent'],
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        payload: { origin: { sourceId: 'main', id: mainMcpId }, config: { command: 'node', env: { API_KEY: S.apiKey } } },
      },
      'pool:skill:legacy-skill': {
        id: 'pool:skill:legacy-skill', kind: 'skill', name: 'legacy-skill', version: '0.9.0', description: 'old flat entry',
        visibility: 'public', enabled: true, modes: ['shared', 'independent'],
      },
    },
    overrides: {}, bindings: {}, sourceState: {},
  }
  fs.mkdirSync(path.dirname(f.stateFile), { recursive: true })
  fs.writeFileSync(f.stateFile, `${JSON.stringify(legacy, null, 2)}\n`, 'utf8')

  // Old flat entries remain readable with the new fields defaulted.
  assert.equal(f.center.get('pool:skill:legacy-skill').version, '0.9.0')
  let info = f.center.internal.versions('pool:skill:legacy-skill')
  assert.equal(info.ok, true)
  assert.deepEqual(info.archived, [])
  assert.equal(info.pendingUpdate, null)
  // Legacy auto-copied config still resolves for host-internal readers while source lives.
  assert.equal(f.center.internal.mcpConfig({ id: 'pool:mcp:legacy-mcp' }).ok, true)

  // Any write migrates the legacy entry: reference only, no plaintext in the file.
  const res = f.center.apply({ action: 'visibility', id: 'pool:skill:legacy-skill', visibility: 'public' })
  assert.equal(res.ok, true)
  const disk = fs.readFileSync(f.stateFile, 'utf8')
  assert.equal(disk.includes(S.apiKey), false, 'legacy plaintext auto config scrubbed on write')
  const saved = JSON.parse(disk)
  const migrated = saved.entries['pool:mcp:legacy-mcp']
  assert.equal(migrated.payload.config, undefined)
  assert.equal(migrated.payload.configRef.rowId, mainMcpId)
  assert.equal(migrated.payload.configRef.sourceId, 'main')
  assert.equal(migrated.payload.migratedFromAutoConfig, true)
  assert.ok(Array.isArray(migrated.versions))
  // Still resolves through the reference after migration.
  const cfg = f.center.internal.mcpConfig({ id: 'pool:mcp:legacy-mcp' })
  assert.equal(cfg.ok, true)
  assert.equal(cfg.config.env.API_KEY, S.apiKey)

  // Update + restore works on a migrated legacy entry too.
  let update = f.center.apply({ action: 'update', id: 'pool:skill:legacy-skill', version: '1.0.0', description: 'new' })
  assert.equal(update.ok, true)
  assert.equal(update.deferred, false)
  info = f.center.internal.versions('pool:skill:legacy-skill')
  assert.equal(info.archived[0].version, '0.9.0')
  const restore = f.center.apply({ action: 'restoreVersion', id: 'pool:skill:legacy-skill', version: '0.9.0' })
  assert.equal(restore.ok, true)
  assert.equal(f.center.get('pool:skill:legacy-skill').version, '0.9.0')
  assert.equal(f.center.get('pool:skill:legacy-skill').description, 'old flat entry')
})

// ---------------------------------------------------------------------------
// 9. Hidden inbound/source behaviour.

test('hidden workspace as source pauses direct supply and blocks credential reads; pool copies stay anonymous; hidden target concealed', t => {
  const f = makeHome(t)
  const spaceSkill = resourceId('ws-a', 'skill', 'space-skill')
  const spaceMcp = resourceId('ws-a', 'mcp', 'space-mcp')
  let res = f.center.apply({ action: 'publish', id: spaceSkill })
  assert.equal(res.ok, true)
  const poolSkill = res.id
  assert.equal(res.row.visibility, 'public')
  res = f.center.apply({ action: 'publish', id: spaceMcp })
  assert.equal(res.ok, true)
  const poolMcp = res.id

  // ws-a shares its own skill outward, ws-b consumes both pool entries.
  res = f.center.apply({ action: 'bind', id: spaceSkill, targetId: 'ws-b', mode: 'shared' })
  assert.equal(res.ok, true)
  assert.equal(res.row.bindings.find(binding => binding.spaceId === 'ws-b').status, 'active')
  res = f.center.apply({ action: 'bind', id: poolSkill, targetId: 'ws-b', mode: 'shared' })
  assert.equal(res.ok, true)
  res = f.center.apply({ action: 'bind', id: poolMcp, targetId: 'ws-b', mode: 'shared' })
  assert.equal(res.ok, true)
  assert.equal(res.row.bindings.find(binding => binding.spaceId === 'ws-b').status, 'active')
  // Main plugin is bound to ws-a (ws-a is a consumer here).
  const mainPlugin = resourceId('main', 'plugin', 'main-plugin')
  res = f.center.apply({ action: 'bind', id: mainPlugin, targetId: 'ws-a', mode: 'shared' })
  assert.equal(res.ok, true)
  assert.equal(f.center.internal.mcpConfig({ id: poolMcp }).ok, true)

  // ws-a turns hidden.
  f.registry.get('ws-a').instancePolicy = { inbound: 'hidden' }

  // Other AI: ws-a inventory gone; published pool entries remain, anonymous.
  const ai = f.center.list({ viewerId: 'main', human: false })
  assert.equal(ai.some(row => row.sourceId === 'ws-a'), false, 'hidden source inventory absent for other AI')
  assert.equal(f.center.get(spaceSkill), null)
  const aiPoolSkill = ai.find(row => row.id === poolSkill)
  const aiPoolMcp = ai.find(row => row.id === poolMcp)
  assert.ok(aiPoolSkill && aiPoolSkill.sourceId === 'pool', 'published pool copy remains anonymously visible')
  assert.ok(aiPoolMcp && aiPoolMcp.sourceId === 'pool', 'published pool MCP remains anonymously visible')
  assert.equal(JSON.stringify(aiPoolMcp).includes('ws-a'), false, 'public pool row never reveals hidden origin')
  assert.equal(JSON.stringify(aiPoolSkill).includes('ws-a'), false, 'public pool skill row never reveals hidden origin')
  const aiMain = ai.find(row => row.id === mainPlugin)
  assert.equal(aiMain.bindings.some(binding => binding.spaceId === 'ws-a'), false, 'hidden target concealed from other AI bindings')

  // The hidden workspace itself still sees its rows and its outbound usage.
  const self = f.center.list({ viewerId: 'ws-a', human: false })
  assert.ok(self.some(row => row.id === spaceSkill), 'hidden workspace sees own inventory')
  assert.equal(self.find(row => row.id === mainPlugin).bindings.find(binding => binding.spaceId === 'ws-a').status, 'active')

  // Human management keeps full visibility, but direct supply from the hidden source is paused.
  const human = f.center.list({ human: true })
  const humanSkill = human.find(row => row.id === spaceSkill)
  assert.ok(humanSkill && humanSkill.enabled === true)
  const skillBinding = humanSkill.bindings.find(binding => binding.spaceId === 'ws-b')
  assert.ok(skillBinding && skillBinding.enabled === true && skillBinding.status === 'paused', 'hidden source pauses direct-supply binding')
  const mcpBinding = human.find(row => row.id === poolMcp).bindings.find(binding => binding.spaceId === 'ws-b')
  assert.ok(mcpBinding && mcpBinding.status === 'paused', 'pool MCP whose credential reference tracks the hidden source pauses')
  // Pool skill copy has no live dependency on ws-a: anonymous and still usable.
  const poolSkillBinding = human.find(row => row.id === poolSkill).bindings.find(binding => binding.spaceId === 'ws-b')
  assert.ok(poolSkillBinding && poolSkillBinding.status === 'active', 'already published pool copy without live reference stays usable')
  // Hidden workspace as consumer is unaffected for humans.
  assert.equal(human.find(row => row.id === mainPlugin).bindings.find(binding => binding.spaceId === 'ws-a').status, 'active')

  // Internal binding decisions agree with the projected statuses.
  let decision = f.center.internal.bindingDecision({ id: spaceSkill, spaceId: 'ws-b' })
  assert.equal(decision.status, 'paused')
  assert.equal(decision.sourceHidden, true)
  decision = f.center.internal.bindingDecision({ id: poolMcp, spaceId: 'ws-b' })
  assert.equal(decision.status, 'paused')
  decision = f.center.internal.bindingDecision({ id: mainPlugin, spaceId: 'ws-a' })
  assert.equal(decision.status, 'active')

  // Credential reads depending on the hidden source are refused and nothing is materialised.
  const hiddenCfg = f.center.internal.mcpConfig({ id: poolMcp })
  assert.equal(hiddenCfg.ok, false)
  assert.equal(hiddenCfg.code, 'SOURCE_HIDDEN')
  assert.equal(f.center.internal.getPoolEntry(poolMcp).payload.config, undefined)

  // No plaintext credential ever reached the state file or public listings.
  const disk = fs.readFileSync(f.stateFile, 'utf8')
  const humanJson = JSON.stringify(human)
  for (const secret of [S.spaceToken, S.spaceArg]) {
    assert.equal(disk.includes(secret), false, `state file hides ${secret}`)
    assert.equal(humanJson.includes(secret), false, `human listing hides ${secret}`)
  }

  // Unhide: direct supply and credential resolution become truthful again.
  f.registry.get('ws-a').instancePolicy = { inbound: 'open' }
  const again = f.center.list({ human: true })
  assert.equal(again.find(row => row.id === spaceSkill).bindings.find(binding => binding.spaceId === 'ws-b').status, 'active')
  assert.equal(again.find(row => row.id === poolMcp).bindings.find(binding => binding.spaceId === 'ws-b').status, 'active')
  assert.equal(f.center.internal.mcpConfig({ id: poolMcp }).ok, true)
})

// ---------------------------------------------------------------------------
// 10. A pending update never switches silently onto a missing credential
//     reference; once the source is back, any apply call advances it.

test('pending update with an unavailable credential reference stays blocked, never loses the old release, and advances after the source returns', t => {
  const f = makeHome(t)
  const activity = { main: false, 'ws-a': true }
  const center = createResourceCenter({ registry: f.registry, mainHome: f.root, activity: target => activity[target] })
  const mainMcpId = resourceId('main', 'mcp', 'main-mcp')
  const id = 'pool:mcp:main-mcp'
  let res = center.apply({ action: 'publish', id: mainMcpId })
  assert.equal(res.ok, true)
  res = center.apply({ action: 'bind', id, targetId: 'ws-a', mode: 'shared' })
  assert.equal(res.ok, true)
  const ref = { kind: 'mcp-config', sourceId: 'main', rowId: mainMcpId, name: 'main-mcp' }
  res = center.apply({ action: 'update', id, version: '2.0.0', payload: { origin: { sourceId: 'main', id: mainMcpId }, configRef: ref } })
  assert.equal(res.ok, true)
  assert.equal(res.deferred, true)
  assert.equal(center.get(id).version, '')

  // Source disappears while the update is pending.
  write(f.root, 'profiles/desktop/cordis.patch.yml', mainPatch(false))
  activity['ws-a'] = false
  let out = center.settle()
  assert.equal(out.settled.length, 0)
  assert.equal(out.deferred.length, 1)
  assert.equal(out.deferred[0].blocked, 'source-unavailable')
  assert.equal(center.get(id).version, '', 'old release kept; no silent switch without resolvable credentials')
  assert.equal(center.internal.versions(id).pendingUpdate.version, '2.0.0')
  assert.equal(center.internal.mcpConfig({ id }).ok, false)
  assert.equal(fs.readFileSync(f.stateFile, 'utf8').includes(S.apiKey), false, 'no plaintext stored while blocked')

  // Source returns; the next ordinary apply advances the pending switch.
  write(f.root, 'profiles/desktop/cordis.patch.yml', mainPatch(true))
  const vis = center.apply({ action: 'visibility', id, visibility: 'public' })
  assert.equal(vis.ok, true)
  assert.ok(Array.isArray(vis.settledUpdates) && vis.settledUpdates.length === 1)
  assert.equal(vis.settledUpdates[0].id, id)
  assert.equal(vis.settledUpdates[0].toVersion, '2.0.0')
  assert.equal(center.get(id).version, '2.0.0')
  const cfg = center.internal.mcpConfig({ id })
  assert.equal(cfg.ok, true)
  assert.equal(cfg.config.env.API_KEY, S.apiKey)
  assert.equal(fs.readFileSync(f.stateFile, 'utf8').includes(S.apiKey), false, 'still reference-only on disk')
})
