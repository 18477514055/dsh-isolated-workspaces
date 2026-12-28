import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { importCorePackage, resolveDshInstall } from '../lib/paths.js'
import { installLabTools, consumeLabRequest, labRequestDigest } from '../lib/lab-tools.js'
import { LAB_TOOLS_CATALOG, LAB_GROUPS, checkLabGaps, measureToolDefsCost } from '../lib/lab-catalog.js'

const id = 'lab-1234567890abcdef'
const lab = { id, target: 'kernel', projectDir: 'fixture-project', buildState: 'ready', purpose: 'repair',
  composition: { used: ['fixture'] }, handoff: { usageNotes: 'read the report', deliverables: ['project/out.txt'] },
  snapshots: [{ id: 'snap-1234567890abcdef' }], lastRun: { passed: false, checks: [{ name: 'fixture', ok: false }] } }
const receipt = reply => { assert.equal(reply.ok, true, reply.error); return JSON.parse(reply.data) }
const delegate = { action: 'task', id, input: { prompt: 'private input', taskId: 'case1', extra: { version: 1 } } }
const invoke = (tool, input) => ({ action: 'invoke', tool, input })
const taskArgs = () => ({ id, input: structuredClone(delegate.input) })
const load = { action: 'load_group', groups: ['run_observe'] }
const unload = { action: 'unload_group', all: true }
function tmp(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lab-scope-'))
  fs.mkdirSync(path.join(dir, 'plugin-data/dsh-isolated-workspaces'), { recursive: true })
  t.after(() => safeRemoveDir(dir))
  return dir
}
const call = agent => ({ agent, sessionId: agent.id, callId: 'lab-invocation', signal: new AbortController().signal })
function registry() {
  const defs = new Map()
  return { defs, register(spec) {
    if (defs.has(spec.name)) throw Error('duplicate')
    defs.set(spec.name, spec)
    return () => defs.delete(spec.name)
  } }
}
function fixture(t, peer = false) {
  const mainHome = tmp(t), listeners = new Map(), agents = new Map(), tools = registry()
  const make = key => {
    const agent = { id: key, session: { id: key, header: { id: key } }, ctx: { tools: registry() } }
    agents.set(key, agent)
    return agent
  }
  const a = make('agent-a'), b = make('agent-b')
  const record = { id: 'ws-src', instancePolicy: { outbound: 'manage' } }
  const policy = peer ? { mainHome, spaceId: record.id, getSpaceRecord: () => record } : undefined
  const f = { a, b, agents, listeners, mainHome, tools, calls: [], reviews: [], record, make }
  const services = { tools, agents, approval: { async request(q) { f.reviews.push(q); f.review?.(); return f.decision ?? 'allowed-once' } } }
  const ctx = { get: k => services[k], on(k, fn) { listeners.set(k, fn); return () => listeners.delete(k) } }
  f.dispose = installLabTools({ ctx, mainHome, policy, getRoles: () => ({ getRolePolicy: sid => f.deniedRole === sid }),
    onEntry: spec => { f.entry = spec }, dispatch: async (args, actor) => {
      f.calls.push({ args, actor })
      if (peer) {
        f.proof = { ...actor, digest: labRequestDigest(args, actor) }
        f.consumed = consumeLabRequest(f.proof)
      }
      return f.answer ?? { ok: true, lab, task: { ok: true, result: 42 }, queue: { processed: [{ ok: true }] },
        comparison: { compared: false, matches: null, probes: {} }, private: 'not public' }
    } })
  assert.equal(f.entry, tools.defs.get('workspaces_lab'))
  f.run = (args, agent = a) => f.entry.execute(args, call(agent))
  t.after(f.dispose)
  return f
}

test('R10: Agent ownership, id reuse, rollback, idle, revocation and disposal never affect peers', async t => {
  const f = fixture(t), { a, b, run } = f
  const first = receipt(await run(load))
  assert.equal(first.loaded.length, LAB_TOOLS_CATALOG.filter(x => x.group === 'run_observe').length)
  assert.equal(receipt(await run(load)).activeDynamicCount, first.loaded.length)
  assert.equal(f.tools.defs.size, 1)
  assert.equal(b.ctx.tools.defs.size, 0)
  assert.deepEqual(receipt(await run(unload, b)).unloaded, [])
  const spec = a.ctx.tools.defs.get('lab_run_task')
  assert.equal((await spec.execute(taskArgs(), call(b))).ok, false)
  receipt(await run(load, b))
  assert.equal((await spec.execute(taskArgs(), call(b))).ok, false)
  f.deniedRole = a.id
  assert.equal((await spec.execute(taskArgs(), call(a))).ok, false)
  assert.equal(a.ctx.tools.defs.size, 0); assert.equal(b.ctx.tools.defs.size, first.loaded.length)
  f.deniedRole = null
  receipt(await run(load))
  assert.equal((await spec.execute(taskArgs(), call(a))).ok, false, 'a prior registration cannot be revived')
  f.listeners.get('agent/status')({ agent: a, status: 'idle' })
  assert.equal(a.ctx.tools.defs.size, 0)
  a.ctx.tools.defs.set('lab_env_read', { name: 'other owner' })
  assert.equal((await run({ action: 'load_group', groups: ['build_env'] })).ok, false)
  assert.deepEqual([...a.ctx.tools.defs.keys()], ['lab_env_read'])
  f.listeners.get('agent/disposed')({ agent: b })
  assert.equal(b.ctx.tools.defs.size, 0)
  assert.equal((await run(load, b)).ok, false)
  const resumed = f.make(b.id)
  const scoped = resumed.ctx.tools
  resumed.ctx = { get: key => key === 'tools' ? scoped : undefined, get tools() { throw Error('not injected') } }
  receipt(await run(load, resumed))
  assert.equal(scoped.defs.size, first.loaded.length)
  f.dispose(); f.dispose()
  assert.equal(scoped.defs.size, 0); assert.equal(f.listeners.size, 0); assert.equal(f.tools.defs.size, 0)
  assert.equal(f.calls.length, 0); assert.equal(f.reviews.length, 0)
})

test('shared validation rejects malformed or substituted actions before approval or dispatch', async t => {
  const f = fixture(t)
  receipt(await f.run({ action: 'load_group', groups: LAB_GROUPS.map(g => g.id) }))
  const dynamic = f.a.ctx.tools.defs
  for (const bad of [
    { action: 'discover', limit: '1' }, { action: 'discover', group: 'missing' }, { action: 'load_group', groups: 'deliver' },
    { action: 'load_group', names: ['unknown'] }, { action: 'unload_group', all: 'true' }, { action: 'scenario', intent: {} },
    { action: 'task', id, input: { prompt: '  ' } }, { action: 'task', id, input: { prompt: 'hi', actor: {} } },
    { action: 'task', id, input: { prompt: 'hi', taskId: '../bad' } }, { action: 'queue', id, human: true },
    { action: 'create', kind: 'external' }, { action: 'create', kind: 'blank', target: 'main' },
    { action: 'create', target: 'main', profileSettings: ['credentials'] }, { action: 'attach', name: 'p', externalPath: '../p' },
    { action: 'set_handoff', id, lifecycle: 'other' }, { action: 'set_handoff', id, composition: { used: [], modified: 1 } },
    { action: 'cleanup', id, cleanupMode: 'delete', preview: true }, { action: 'cleanup', id, cleanupMode: 'set_retention', ttlHours: -1, confirmed: true },
    { action: 'cleanup', id, cleanupMode: 'keep_deliverables', keepPaths: ['../out'] }, { action: 'retry_build', id },
    { action: 'package_cli', id, cliName: 'nul' }, { action: 'package_cli', id, cliName: 'ok', argsSpec: [{ name: '--bad' }] },
    { action: 'import_cli', id, srcDir: '.' }, { action: 'export_cli', id, cliName: 'ok', destDir: '../dir' },
    { action: 'export_to_space', id, targetSpaceId: 'ws-src', artifacts: ['locale'], apply: true },
    { action: 'export_to_space', id, targetSpaceId: 'ws-src', artifacts: ['oauth'] },
    { action: 'lock', id, lockAction: 'other' }, { action: 'logs', id, tail: 401 },
  ]) {
    assert.equal((await f.run(bad)).ok, false, bad.action)
    const { action, ...input } = bad, tool = LAB_TOOLS_CATALOG.find(x => x.action === action)?.name
    if (!tool) continue
    assert.equal((await f.run(invoke(tool, input))).ok, false, tool)
    assert.equal((await dynamic.get(tool).execute(input, call(f.a))).ok, false, tool)
  }
  for (const value of [{ action: 'start', id }, { action: 'list' }, { action: 'invoke', tool: 'lab_discover_list' }, [], null]) {
    assert.equal((await f.run(invoke('lab_discover_list', value))).ok, false)
    assert.equal((await dynamic.get('lab_discover_list').execute(value, call(f.a))).ok, false)
  }
  assert.equal(f.reviews.length, 0); assert.equal(f.calls.length, 0)
})

test('three internal task paths need no prompt, retain proof replay protection and revocation', async t => {
  const f = fixture(t, true)
  receipt(await f.run(load))
  const spec = f.a.ctx.tools.defs.get('lab_run_task')
  const raw = taskArgs()
  for (const submit of [() => spec.execute(raw, call(f.a)), () => f.run(delegate), () => f.run(invoke('lab_run_task', taskArgs()))]) {
    const out = receipt(await submit())
    assert.deepEqual(out.task, { ok: true, result: 42 }); assert.equal(out.private, undefined)
    assert.equal(f.consumed, true); assert.equal(consumeLabRequest(f.proof), false)
    assert.deepEqual(f.calls.at(-1).args, delegate)
    assert.equal(f.proof.digest,labRequestDigest(delegate,f.proof))
  }
  assert.equal(f.reviews.length, 0); assert.equal(f.calls.length, 3)
  f.listeners.get('agent/status')({ agent: f.a, status: 'idle' })
  assert.equal((await spec.execute(taskArgs(), call(f.a))).ok, false)
  f.record.instancePolicy.labsEnabled = false
  assert.equal((await f.run(delegate)).ok, false)
  assert.equal(f.calls.length, 3)
})

test('static discovery, transition previews and execution preserve receipts and per-action review', async t => {
  const f = fixture(t)
  delete f.a.ctx
  const fallback = receipt(await f.run(load))
  assert.deepEqual(fallback.loaded, []); assert.equal(fallback.fallback, 'invoke'); assert.equal(f.tools.defs.size, 1)
  assert.deepEqual(receipt(await f.run({ action: 'discover', tool: 'lab_run_task' })).parameters.required, ['id', 'input'])
  for (const query of ['我要把默认文件工具换成自写实现', 'replace default file tool']) {
    assert.ok(receipt(await f.run({ action: 'discover', query })).tools.some(x => x.name === 'lab_env_write'))
  }
  assert.match(receipt(await f.run({ action: 'scenario', intent: 'from-kernel' })).steps.join(' '), /lab-kernel.json.*createProject.*lab_run_task/)
  const entries = [], offsetArgs = { action: 'discover', limit: 4 }
  do {
    const page = receipt(await f.run(offsetArgs)); entries.push(...page.tools.map(x => x.name)); offsetArgs.offset = page.nextOffset
  } while (offsetArgs.offset != null)
  assert.deepEqual(entries, LAB_TOOLS_CATALOG.map(x => x.name))
  const transfer = { action: 'export_to_space', id, targetSpaceId: 'ws-dest', artifacts: ['locale'] }
  const keep = { action: 'cleanup', id, cleanupMode: 'keep_deliverables', keepPaths: ['project/out.txt'] }
  f.answer = { ok: true, lab, preview: true, keepPaths: keep.keepPaths, removePaths: ['project/tmp'], cliNames: ['sample'], preflight: { compatible: true } }
  assert.equal(receipt(await f.run(transfer)).preflight.compatible, true)
  assert.deepEqual(receipt(await f.run({ ...keep, preview: true })).removePaths, ['project/tmp'])
  assert.equal(f.reviews.length, 0)
  f.answer = { ok: true, lab, task: { result: 42 }, queue: { processed: [] }, cli: { cliName: 'sample' }, portable: { files: 2 }, packagePath: 'manual', sha256: '0'.repeat(64) }
  for (const [request, key] of [
    [invoke('lab_run_task', taskArgs()), 'task'], [{ action: 'queue', id }, 'queue'], [{ action: 'retry_build', id, confirmed: true }, 'lab'],
    [{ action: 'create', target: 'main', profileSettings: ['locale'] }, 'lab'], [{ action: 'set_handoff', id, lifecycle: 'resident' }, 'lab'],
    [{ action: 'package_cli', id, cliName: 'sample', argsSpec: [{ name: 'input' }] }, 'cli'],
    [{ action: 'export_cli', id, cliName: 'sample', destDir: f.mainHome }, 'portable'],
    [{ action: 'import_cli', id, srcDir: f.mainHome, registerShort: false }, 'cli'],
    [{ ...transfer, apply: true, confirmed: true }, 'packagePath'], [{ ...keep, confirmed: true }, 'lab'],
  ]) {
    const before = f.reviews.length, answer = receipt(await f.run(request))
    assert.equal(f.reviews.length, before + Number(['export_cli','export_to_space','cleanup'].includes(request.action))); assert.ok(answer[key]); assert.equal(answer.lab.projectDir, lab.projectDir)
  }
  f.tools.checkGuards = exec => exec.name === 'lab_run_task' ? { reason: 'off' } : undefined
  assert.equal((await f.run(invoke('lab_run_task', taskArgs()))).ok, false)
})

test('R11: failed, stale and unchecked projects are not verified; no comparison is not a match', async t => {
  const f = fixture(t)
  const failed = receipt(await f.run({ action: 'gap_check', id }))
  assert.equal(failed.documentationComplete, true); assert.equal(failed.canContinue, true)
  assert.equal(failed.readyForHandoff, false); assert.equal(failed.verification, 'failed')
  assert.equal(failed.compared, false); assert.equal(failed.matches, null)
  assert.equal(receipt(await f.run({ action: 'compare', id })).comparison.matches, null)
  const lastRun = { passed: true, checks: [{ name: 'fixture', ok: true }], edits: 1 }
  assert.equal(checkLabGaps({ ...lab, lastRun, edits: 2 }).verification, 'stale')
  assert.equal(checkLabGaps({ ...lab, lastRun: { passed: true, checks: [] } }).verificationPassed, false)
  const passed = checkLabGaps({ ...lab, lastRun }, { compared: true, matches: false })
  assert.equal(passed.verificationPassed, true); assert.equal(passed.matches, false)
  f.answer = { ok: true, lab: { ...lab, id: 'lab-aaaaaaaaaaaaaaaa' } }
  assert.equal((await f.run({ action: 'gap_check', id })).ok, false)
})

// Real Cordis registry, native root and Agent lifecycle; session inputs are in-memory
// fixtures. No desktop launch, paid request, plugin profile or external network.
test('R10: installed DSH native declarations in two Agent scopes, with separate metering', async t => {
  const { installAnchor } = resolveDshInstall()
  if (!installAnchor) {
    assert.notEqual(process.env.DSH_WS_REQUIRE_SCHEMA, '1', 'DSH SDK is required')
    return t.skip('no local DSH SDK')
  }
  const mainHome = tmp(t), loadApi = n => importCorePackage(installAnchor, '@deepseek-ai/' + n)
  const [{ Context }, { AgentRegistry }, { ToolsService }, native, { createScope }] = await Promise.all(
    ['cordis', 'dsh-agent', 'dsh-tools', 'dsh-tool-registry-native', 'dsh-scope'].map(loadApi))
  const ctx = new Context(), live = []
  let dispose
  try {
    ctx.provide('sessionProjections', { register: async () => ({ stateOf: () => null }) })
    ctx.provide('systemPrompt', { tools() {} })
    await ctx.plugin(AgentRegistry).await(); await ctx.plugin(ToolsService).await(); await ctx.plugin(native).await()
    const make = async id => {
      const agent = { id, session: { id, header: { id } } }, scope = createScope(ctx, agent)
      agent.ctx = scope.ctx; await scope.ctx.fiber.await()
      const detach = ctx.agents.enter(agent)
      live.push({ scope, detach }); await ctx.agents.announce(agent, 'startup')
      return agent
    }
    const a = await make('agent-a'), b = await make('agent-b')
    const defs = agent => ctx.tools.getAll(agent).filter(x => x.name === 'workspaces_lab' || x.name.startsWith('lab_'))
    const cost = agent => measureToolDefsCost(defs(agent)).utf8Bytes
    const disabled = cost(a)
    dispose = installLabTools({ ctx, mainHome, dispatch: async () => ({ ok: true, labs: [] }) })
    const entry = ctx.tools.registered('workspaces_lab', a), compact = cost(a)
    assert.equal(disabled, 0); assert.equal(defs(a).length, 1); assert.equal(cost(b), compact)
    const catalog = await entry.execute({ action: 'discover', group: 'run_observe' }, call(a))
    const reply = await entry.execute(load, call(a)), expanded = cost(a)
    assert.ok(receipt(reply).loaded.includes('lab_run_task')); assert.ok(expanded > compact); assert.equal(cost(b), compact)
    assert.deepEqual(receipt(await entry.execute(unload, call(b))).unloaded, []); assert.equal(cost(a), expanded)
    receipt(await entry.execute(load, call(b)))
    assert.equal(cost(b), expanded)
    receipt(await entry.execute(unload, call(a)))
    const recycled = cost(a); assert.equal(recycled, compact); assert.equal(cost(b), expanded)
    live[1].detach(); assert.equal(cost(b), compact)
    receipt(await entry.execute({ action: 'load_group', groups: LAB_GROUPS.map(g => g.id) }, call(a)))
    assert.equal(defs(a).length, LAB_TOOLS_CATALOG.length + 1)
    dispose(); assert.equal(cost(a), 0)
    t.diagnostic(JSON.stringify({ nativeDefinitionBytes: { disabled, compact, expanded, recycled },
      entryDescriptionBytesIncluded: Buffer.byteLength(entry.description), directoryReceiptBytes: Buffer.byteLength(catalog.data),
      loadReceiptBytes: Buffer.byteLength(reply.data), modelTokens: null }))
  } finally {
    dispose?.()
    for (const { detach, scope } of live) { detach(); await scope.dispose() }
    await ctx.fiber.dispose()
  }
})
