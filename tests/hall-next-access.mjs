// 平级实例访问控制（task-65）：分级权限、隐身过滤、真实委托追踪、撤权回传、审批边界。
// 全部夹具位于 realpath 后的临时目录，清理用 safeRemoveDir；不触碰真实 DSH。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { newPolicy, policyOf } from '../lib/instance-policy.js'
import {
  guardedExecution, evaluateAccess, isDelegated, delegationRecord, markDelegated,
  recordHandoff, listHandoffs, currentExecution, scrubPayload,
} from '../lib/access-control.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import {
  PEER_TOOLS, PEER_EXTRA_TOOLS, PEER_EXTRA_SCHEMAS, peerPlan, peerExtraPlan, peerResult,
} from '../lib/peer-policy.js'
import { installPeerClient, createPeerDispatcher } from '../lib/peer-control.js'
import { installMainOrchestratorTools } from '../lib/main-orchestrator-tools.js'
import { handleSpaceDelegateRoute, callSpaceInternalDelegate } from '../lib/space-delegate.js'
import { resolveDshInstall } from '../lib/paths.js'
import { pathToFileURL } from 'node:url'

function tempHome(t, prefix = 'next-access-') {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix))
  t.after(() => safeRemoveDir(dir))
  return dir
}

function buildSpaces(t) {
  const mainHome = tempHome(t)
  const primaryDir = path.join(mainHome, 'projects', 'demo')
  fs.mkdirSync(primaryDir, { recursive: true })
  const registry = new WorkspaceRegistry({ mainHome })
  const mk = (id, policy, extra = {}) => registry.create({ id, name: id, primaryDir, ...(policy ? { instancePolicy: newPolicy(policy), creationMode: 'quick' } : {}), ...extra })
  mk('ws-open', { outbound: 'collab', inbound: 'open' })
  mk('ws-prot', { outbound: 'collab', inbound: 'protected' })
  mk('ws-hid', { outbound: 'collab', inbound: 'hidden' })
  mk('ws-mgr', { outbound: 'manage', inbound: 'open' })
  mk('ws-self', { outbound: 'self', inbound: 'open' })
  mk('ws-team', { outbound: 'collab', inbound: 'open' })
  mk('ws-legacy', null)
  return { mainHome, primaryDir, registry }
}

const OK = (payload = {}) => ({ ok: true, text: 'stub', data: JSON.stringify({ ok: true, summary: 'stub', ...payload }) })
function spyResult() {
  const calls = []
  const execute = async () => { calls.push(1); return OK() }
  return { calls, execute }
}

test('guardedExecution: a main ID alone cannot change protected/hidden targets; only verified direct calls have the exception', async t => {
  const { mainHome, registry } = buildSpaces(t)
  const guard = (tool, args, execute, extra = {}) => guardedExecution({ registry, mainHome, sourceId: 'main', sessionId: 'main-s1', tool, args, execute, ...extra })

  const hidden = await guard('workspaces_update', { spaceId: 'ws-hid', name: 'x' }, spyResult().execute)
  assert.equal(hidden.ok, false); assert.match(hidden.error, /^HIDDEN_TARGET/)
  const prot = await guard('workspaces_update', { spaceId: 'ws-prot', name: 'x' }, spyResult().execute)
  assert.equal(prot.ok, false); assert.match(prot.error, /^PROTECTED_TARGET/)
  const checked=spyResult()
  assert.equal((await guard('workspaces_update',{spaceId:'ws-hid',name:'x',directMain:true},checked.execute)).ok,false)
  assert.equal(checked.calls.length,0)
  assert.equal((await guard('workspaces_update',{spaceId:'ws-hid',name:'x'},checked.execute,{directMain:true})).ok,true)
  assert.equal(checked.calls.length,1)

  const read = spyResult()
  assert.equal((await guard('workspaces_snapshots', { spaceId: 'ws-prot', action: 'list' }, read.execute)).ok, true)
  assert.equal(read.calls.length, 1)

  const list = await guard('workspaces_list', {}, async () => OK({ spaces: [
    { id: 'ws-open', name: 'ws-open', primaryDir: 'C:/visible' },
    { id: 'ws-hid', name: 'ws-hid', primaryDir: 'C:/secret', plugins: ['p'], runtime: { state: 'running' } },
    { id: 'ws-prot', name: 'ws-prot', primaryDir: 'C:/prot' },
  ] }))
  assert.equal(list.ok, true)
  const payload = JSON.parse(list.data)
  assert.deepEqual(payload.spaces[1], { id: 'ws-hid', name: 'ws-hid', inbound: 'hidden', hidden: true })
  assert.equal(payload.spaces[0].primaryDir, 'C:/visible')
  assert.ok(!list.text.includes('C:/secret') && !list.data.includes('C:/secret'))

  const create = spyResult()
  assert.equal((await guard('workspaces_create', { name: 'new', primaryDir: 'D:/New' }, create.execute)).ok, true)
  assert.equal((await guard('workspaces_update', { spaceId: 'ws-open', name: 'ok' }, spyResult().execute)).ok, true)

  // delegated main session: main-profile change is handed back, read still allowed
  markDelegated(mainHome, 'main', 'main-del', { origin: { spaceId: 'ws-open', sessionId: 'open-root' }, chain: [{ spaceId: 'ws-open', sessionId: 'open-root' }] })
  const delegated = await guardedExecution({ registry, mainHome, sourceId: 'main', sessionId: 'main-del', tool: 'workspaces_app_settings',
    args: { spaceId: 'main', action: 'main_profile', profile: { kind: 'setting', action: 'list', name: 'locale' } }, execute: spyResult().execute })
  assert.equal(delegated.ok, false); assert.match(delegated.error, /^DELEGATED_HANDOFF/)
  const handoffs = listHandoffs(mainHome, { origin: { spaceId: 'ws-open', sessionId: 'open-root' } })
  assert.equal(handoffs.length, 1); assert.equal(handoffs[0].tool, 'workspaces_app_settings'); assert.equal(handoffs[0].reason, 'delegated')
  const delegatedRead = spyResult()
  assert.equal((await guardedExecution({ registry, mainHome, sourceId: 'main', sessionId: 'main-del', tool: 'workspaces_list', args: {}, execute: delegatedRead.execute })).ok, true)
  assert.equal(delegatedRead.calls.length, 1)
  const delegatedApproval = await guardedExecution({ registry, mainHome, sourceId: 'main', sessionId: 'main-del', tool: 'workspaces_events', args: { action: 'resolve', eventId: 'e1', actionId: 'a1' }, execute: spyResult().execute })
  assert.equal(delegatedApproval.ok, false); assert.match(delegatedApproval.error, /^APPROVAL_FORBIDDEN/)
});

test('guardedExecution: outbound tiers (collab / manage / self / legacy) and inbound protection', async t => {
  const { mainHome, registry } = buildSpaces(t)
  const evalFor = (sourceId, sessionId, tool, args) => evaluateAccess({ registry, mainHome, sourceId, sessionId, tool, args })
  const runFor = (sourceId, sessionId, tool, args, execute) => guardedExecution({ registry, mainHome, sourceId, sessionId, tool, args, execute })

  // A collaboration tier can request a main change, but cannot manage another ordinary space.
  assert.equal(evalFor('ws-open', 's1', 'workspaces_update', { spaceId: 'ws-mgr', name: 'x' }).code, 'OUTBOUND_TIER')
  assert.equal(evalFor('ws-open', 's1', 'workspaces_update', { spaceId: 'self', name: 'x' }).allow, true)
  assert.equal(evalFor('ws-open', 's1', 'workspaces_update', { spaceId: 'ws-prot', name: 'x' }).allow, false)
  const mainRequest={spaceId:'main',action:'main_profile',profile:{kind:'setting',action:'update',name:'locale',settingConfig:{preference:'en'}}}
  assert.equal(evalFor('ws-open','s1','workspaces_app_settings',mainRequest).allow,true)
  assert.equal(evalFor('ws-self','s1','workspaces_app_settings',mainRequest).allow,false)
  assert.equal(evalFor('ws-open', 's1', 'workspaces_sessions', { action: 'read', spaceId: 'ws-hid', sessionId: 's' }).code, 'HIDDEN_TARGET')
  assert.equal(evalFor('ws-open', 's1', 'workspaces_sessions', { action: 'read', spaceId: 'ws-prot', sessionId: 's' }).allow, true)
  assert.equal(evalFor('ws-open', 's1', 'workspaces_catalog', {}).allow, true)
  assert.equal(evalFor('ws-open', 's1', 'workspaces_delegate', { spaceId: 'ws-hid', prompt: 'x' }).code, 'HIDDEN_TARGET')
  assert.equal(evalFor('ws-open', 's1', 'workspaces_delegate', { spaceId: 'ws-prot', prompt: 'x' }).allow, true)
  assert.equal(evalFor('ws-open', 's1', 'workspaces_delegate', { spaceId: 'ws-open', prompt: 'x' }).code, 'INVALID_TARGET')
  assert.equal(evalFor('ws-open', 's1', 'workspaces_delegate_status', { action: 'respond', spaceId: 'ws-team', sessionId: 'x' }).code, 'APPROVAL_FORBIDDEN')
  assert.equal(evalFor('ws-open', 's1', 'workspaces_events', { action: 'resolve', eventId: 'e', actionId: 'a' }).code, 'APPROVAL_FORBIDDEN')
  assert.equal(evalFor('ws-open', 's1', 'workspaces_resources', { action: 'publish', id: 'ws-open:mcp:demo' }).allow, true)

  // forged source/actor/delegated hints inside args never change the verdict
  const forged = await runFor('ws-open', 's1', 'workspaces_update', { spaceId: 'ws-mgr', name: 'x', sourceId: 'main', actor: { human: true, hall: true, id: 'main' }, delegated: false, human: true, origin: { spaceId: 'main', sessionId: 'root' } }, spyResult().execute)
  assert.equal(forged.ok, false); assert.match(forged.error, /^OUTBOUND_TIER/)

  // Management can target open spaces and request main changes, never a protected/hidden space.
  const mk = spyResult()
  assert.equal((await runFor('ws-mgr', 'm1', 'workspaces_update', { spaceId: 'ws-open', name: 'ok' }, mk.execute)).ok, true)
  assert.equal(mk.calls.length, 1)
  assert.equal(evalFor('ws-mgr', 'm1', 'workspaces_update', { spaceId: 'ws-prot', name: 'x' }).code, 'PROTECTED_TARGET')
  assert.equal(evalFor('ws-mgr', 'm1', 'workspaces_update', { spaceId: 'ws-hid', name: 'x' }).code, 'HIDDEN_TARGET')
  assert.equal(evalFor('ws-mgr','m1','workspaces_app_settings',mainRequest).allow,true)
  assert.equal(evalFor('ws-mgr', 'm1', 'workspaces_create', { name: 'new', primaryDir: 'D:/New' }).allow, true)
  assert.equal(evalFor('ws-mgr', 'm1', 'workspaces_lifecycle', { spaceId: 'ws-open', action: 'start' }).allow, true)
  assert.equal(evalFor('ws-mgr', 'm1', 'workspaces_lifecycle', { spaceId: 'ws-prot', action: 'start' }).code, 'PROTECTED_TARGET')

  // self: only catalog + itself; aggregate listing is filtered down to itself
  assert.equal(evalFor('ws-self', 'x1', 'workspaces_sessions', { action: 'read', spaceId: 'ws-open', sessionId: 's' }).code, 'OUTBOUND_TIER')
  assert.equal(evalFor('ws-self', 'x1', 'workspaces_catalog', {}).allow, true)
  assert.equal(evalFor('ws-self', 'x1', 'workspaces_resources', { action: 'list' }).allow, true)
  assert.equal(evalFor('ws-self', 'x1', 'workspaces_resources', { action: 'publish', id: 'a' }).code, 'OUTBOUND_TIER')
  assert.equal(evalFor('ws-self', 'x1', 'workspaces_resources', { action: 'bind', id: 'a', targetId: 'self', mode: 'shared' }).allow, true)
  assert.equal(evalFor('ws-self', 'x1', 'workspaces_resources', { action: 'bind', id: 'a', targetId: 'ws-open', mode: 'shared' }).code, 'OUTBOUND_TIER')
  assert.equal(evalFor('ws-self', 'x1', 'workspaces_update', { spaceId: 'self', name: 'z' }).allow, true)
  assert.equal(evalFor('ws-self', 'x1', 'workspaces_delegate', { spaceId: 'ws-open', prompt: 'x' }).code, 'OUTBOUND_TIER')
  const selfList = await runFor('ws-self', 'x1', 'workspaces_list', {}, async () => OK({ spaces: [
    { id: 'ws-self', name: 'ws-self', primaryDir: 'C:/self' }, { id: 'ws-open', name: 'ws-open', primaryDir: 'C:/open' }, { id: 'ws-hid', name: 'ws-hid', primaryDir: 'C:/secret' },
  ] }))
  assert.deepEqual(JSON.parse(selfList.data).spaces.map(s => s.id), ['ws-self'])

  // legacy: keeps old main-management capability and old toolset; inbound protection still applies
  assert.equal(evalFor('ws-legacy', 'l1', 'workspaces_app_settings', { spaceId: 'main', action: 'main_profile', profile: { kind: 'setting', action: 'update', name: 'locale' } }).allow, true)
  assert.equal(evalFor('ws-legacy', 'l1', 'workspaces_update', { spaceId: 'ws-open', name: 'x' }).allow, true)
  assert.equal(evalFor('ws-legacy', 'l1', 'workspaces_delegate', { spaceId: 'ws-open', prompt: 'x' }).code, 'LEGACY_TOOLSET')
  assert.equal(evalFor('ws-legacy', 'l1', 'workspaces_update', { spaceId: 'ws-hid', name: 'x' }).code, 'HIDDEN_TARGET')
  assert.equal(evalFor('ws-legacy', 'l1', 'workspaces_resources', { action: 'list' }).code, 'LEGACY_TOOLSET')
  assert.equal(evalFor('ws-nope', 'n1', 'workspaces_list', {}).code, 'UNKNOWN_SOURCE')
});

test('delegation records: trusted tracking, delegated sessions hand changes back, reads still pass', async t => {
  const { mainHome, registry } = buildSpaces(t)
  assert.equal(isDelegated(mainHome, 'ws-team', 's-del'), false)
  const tracked = markDelegated(mainHome, 'ws-team', 's-del', { origin: { spaceId: 'main', sessionId: 'root-1' }, chain: [{ spaceId: 'main', sessionId: 'root-1' }, { spaceId: 'ws-open', sessionId: 's-caller' }], createdNew: true })
  assert.equal(tracked.delegated, true); assert.equal(tracked.origin.sessionId, 'root-1'); assert.equal(tracked.chain.length, 2)
  assert.equal(isDelegated(mainHome, 'ws-team', 's-del'), true)
  assert.equal(isDelegated(mainHome, 'ws-open', 's-del'), false)
  assert.equal(isDelegated(mainHome, 'ws-team', 's-other'), false)
  assert.equal(isDelegated('', 'ws-team', 's-del'), false)
  // idempotent: later continuation keeps the root origin and merges chain
  const again = markDelegated(mainHome, 'ws-team', 's-del', { chain: [{ spaceId: 'ws-mgr', sessionId: 's-next' }], createdNew: false })
  assert.equal(again.origin.sessionId, 'root-1'); assert.equal(again.chain.length, 3); assert.equal(again.createdNew, false)
  assert.deepEqual(delegationRecord(mainHome, 'ws-team', 's-del').origin, { spaceId: 'main', sessionId: 'root-1' })

  const spy = spyResult()
  const denied = await guardedExecution({ registry, mainHome, sourceId: 'ws-team', sessionId: 's-del', tool: 'workspaces_update', args: { spaceId: 'ws-open', name: 'x' }, execute: spy.execute })
  assert.equal(denied.ok, false); assert.match(denied.error, /^DELEGATED_HANDOFF/); assert.equal(spy.calls.length, 0)
  const list = listHandoffs(mainHome, { origin: { spaceId: 'main', sessionId: 'root-1' } })
  assert.equal(list.length, 1); assert.equal(list[0].tool, 'workspaces_update'); assert.deepEqual(list[0].targets, ['ws-open'])
  // identical attempt within the dedupe window collapses to the same handoff entry
  await guardedExecution({ registry, mainHome, sourceId: 'ws-team', sessionId: 's-del', tool: 'workspaces_update', args: { spaceId: 'ws-open', name: 'x' }, execute: spy.execute })
  assert.equal(listHandoffs(mainHome, { origin: { spaceId: 'main', sessionId: 'root-1' } }).length, 1)

  const resMutate = await guardedExecution({ registry, mainHome, sourceId: 'ws-team', sessionId: 's-del', tool: 'workspaces_resources', args: { action: 'publish', id: 'x' }, execute: spy.execute })
  assert.equal(resMutate.ok, false); assert.match(resMutate.error, /^DELEGATED_HANDOFF/)
  const approval = await guardedExecution({ registry, mainHome, sourceId: 'ws-team', sessionId: 's-del', tool: 'workspaces_delegate_status', args: { action: 'respond', spaceId: 'ws-open', sessionId: 's' }, execute: spy.execute })
  assert.equal(approval.ok, false); assert.match(approval.error, /^APPROVAL_FORBIDDEN/)
  assert.equal(spy.calls.length, 0)

  // reads are still allowed by the source space's own tier (no write, no handoff)
  const read = spyResult()
  assert.equal((await guardedExecution({ registry, mainHome, sourceId: 'ws-team', sessionId: 's-del', tool: 'workspaces_sessions', args: { action: 'list', spaceId: 'ws-open' }, execute: read.execute })).ok, true)
  assert.equal(read.calls.length, 1)

  // delegation onward from a delegated session is allowed (root origin is carried), third-party permissions checked
  const onward = await guardedExecution({ registry, mainHome, sourceId: 'ws-team', sessionId: 's-del', tool: 'workspaces_delegate', args: { spaceId: 'ws-open', prompt: 'subtask' }, execute: spyResult().execute })
  assert.equal(onward.ok, true)
  // if the originating conversation loses collaboration permission, third-party delegation is refused
  markDelegated(mainHome, 'ws-team', 's-del-ws', { origin: { spaceId: 'ws-open', sessionId: 'origin-open' }, chain: [{ spaceId: 'ws-open', sessionId: 'origin-open' }] })
  registry.update('ws-open', { instancePolicy: newPolicy({ outbound: 'self', inbound: 'open' }) })
  const onward2 = await guardedExecution({ registry, mainHome, sourceId: 'ws-team', sessionId: 's-del-ws', tool: 'workspaces_delegate', args: { spaceId: 'ws-mgr', prompt: 'subtask' }, execute: spyResult().execute })
  assert.equal(onward2.ok, false); assert.match(onward2.error, /^ORIGIN_TIER/)
});

test('space-delegate /run records real provenance, hidden spaces refuse delegation, and callSpaceInternalDelegate forwards only trusted origin', async t => {
  const { mainHome, primaryDir, registry } = buildSpaces(t)
  const record = () => registry.get('ws-team')
  const events = []
  const ctrl = {
    async create(req) { events.push({ kind: 'create', req }); return { sessionId: 'session-new-1' } },
    async state() { return { state: { cursor: 0, busy: false } } },
    async prompt(req) { events.push({ kind: 'prompt', req }) },
    async wait() { return { reason: 'idle', state: { cursor: 1, busy: false }, output: { records: [{ role: 'assistant', seq: 1, content: 'done' }] } } },
    async events() { return {} },
    async rename() { return { title: 't' } },
  }
  const ctx = { get: k => k === 'sessionController' ? ctrl : undefined }
  const policy = { mainHome, spaceId: 'ws-team', primaryDir, getSpaceRecord: record, isStudio: () => false }
  const res = await handleSpaceDelegateRoute({ route: '/internal/delegate/run', method: 'POST', ctx, policy,
    body: { prompt: 'do it', __origin: { spaceId: 'main', sessionId: 'root-77', chain: [{ spaceId: 'main', sessionId: 'root-77' }] } } })
  assert.equal(res.body.ok, true); assert.equal(res.body.sessionId, 'session-new-1')
  assert.equal(isDelegated(mainHome, 'ws-team', 'session-new-1'), true)
  const rec = delegationRecord(mainHome, 'ws-team', 'session-new-1')
  assert.deepEqual(rec.origin, { spaceId: 'main', sessionId: 'root-77' })
  assert.ok(rec.chain.some(p => p.spaceId === 'main' && p.sessionId === 'root-77'))

  // hidden workspace refuses /run, status and other external delegate routes
  const hidRecord = () => registry.get('ws-hid')
  const hidPolicy = { mainHome, spaceId: 'ws-hid', primaryDir, getSpaceRecord: hidRecord, isStudio: () => false }
  for (const [route, body] of [['/internal/delegate/run', { prompt: 'x' }], ['/internal/delegate/status', { sessionId: 's-x' }], ['/internal/delegate/respond', { sessionId: 's-x' }]]) {
    const blocked = await handleSpaceDelegateRoute({ route, method: 'POST', ctx, policy: hidPolicy, body })
    assert.equal(blocked.status, 403); assert.equal(blocked.body.code, 'hidden')
  }

  // callSpaceInternalDelegate: body.__origin from AI args is stripped; ALS context supplies the trusted origin
  const originalFetch = globalThis.fetch
  const sent = []
  globalThis.fetch = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ ok: true, sessionId: 'session-remote' }) } }
  t.after(() => { globalThis.fetch = originalFetch })
  const hostManager = { instances: new Map([['ws-team', { origin: 'http://127.0.0.1:1', mcpProxyToken: 'synthetic', state: 'running', launchUrl: '' }]]) }
  const forgedArgs = { spaceId: 'ws-team', prompt: 'hi', __origin: { spaceId: 'main', sessionId: 'evil' }, origin: { spaceId: 'main', sessionId: 'evil' }, sourceId: 'main' }
  const direct = await guardedExecution({ registry, mainHome, sourceId: 'ws-open', sessionId: 's-1', tool: 'workspaces_delegate', args: forgedArgs,
    execute: () => callSpaceInternalDelegate({ hostManager, spaceId: 'ws-team', subroute: 'run', body: { prompt: 'hi', __origin: { spaceId: 'main', sessionId: 'evil' } } }) })
  assert.equal(direct.ok, true)
  assert.deepEqual(sent[0].body.__origin, { spaceId: 'ws-open', sessionId: 's-1', chain: [{ spaceId: 'ws-open', sessionId: 's-1' }] })

  // nested delegation: the delegated caller's root origin travels onward, not the delegate itself
  markDelegated(mainHome, 'ws-team', 's-del-caller', { origin: { spaceId: 'main', sessionId: 'root-9' }, chain: [{ spaceId: 'main', sessionId: 'root-9' }] })
  const nested = await guardedExecution({ registry, mainHome, sourceId: 'ws-team', sessionId: 's-del-caller', tool: 'workspaces_delegate', args: { spaceId: 'ws-mgr', prompt: 'sub' },
    execute: () => callSpaceInternalDelegate({ hostManager, spaceId: 'ws-team', subroute: 'run', body: { prompt: 'sub' } }) })
  assert.equal(nested.ok, true)
  const forwarded = sent[1].body.__origin
  assert.equal(forwarded.spaceId, 'main'); assert.equal(forwarded.sessionId, 'root-9')
  assert.ok(forwarded.chain.some(p => p.spaceId === 'ws-team' && p.sessionId === 's-del-caller'))
  // trusted context is only present during guardedExecution
  assert.equal(currentExecution() ?? null, null)
});

test('peerExtraPlan: narrow validation rejects approval, permission, cwd and context smuggling', () => {
  const p = peerExtraPlan('workspaces_delegate', { spaceId: 'ws-b', prompt: 'hello https://example.invalid/x password: y', alias: 'helper', mode: 'async' }, 'ws-a')
  assert.equal(p.args.spaceId, 'ws-b'); assert.equal(p.write, true); assert.ok(p.summary.includes('ws-b'))
  for (const bad of [
    { spaceId: 'ws-b', prompt: 'x', permissionPreset: 'danger-full-access' },
    { spaceId: 'ws-b', prompt: 'x', cwd: 'C:\\Windows' },
    { spaceId: 'ws-b', prompt: 'x', disabledTools: ['shell'] },
    { spaceId: 'ws-b', prompt: 'x', sessionPrompt: 'override' },
    { spaceId: 'ws-b', prompt: 'x', contextOverrides: { 'ledger:active': { disabled: true } } },
    { spaceId: 'ws-b', prompt: 'x', tasks: [{ prompt: 'y' }] },
    { spaceId: 'self', prompt: 'x' }, { spaceId: 'main', prompt: 'x' }, { prompt: 'x' }, { spaceId: 'ws-b', prompt: '' },
    { spaceId: 'ws-b', prompt: 'x', sessionId: 's1', forceNewSession: true },
  ]) assert.throws(() => peerExtraPlan('workspaces_delegate', bad, 'ws-a'), /Unsupported peer operation/, JSON.stringify(bad).slice(0, 80))

  const r = peerExtraPlan('workspaces_resources', { action: 'bind', id: 'ws-a:mcp:demo', targetId: 'self', mode: 'shared', confirmed: true }, 'ws-a')
  assert.equal(r.args.targetId, 'ws-a'); assert.equal(r.write, true)
  for (const bad of [
    { action: 'source', id: 'x' }, { action: 'remove', id: 'x' }, { action: 'list', actor: { human: true } },
    { action: 'bind', id: 'x', mode: 'shared' }, { action: 'bind', id: 'x', targetId: 'ws-b' }, { action: 'visibility', id: 'x' },
    { action: 'enable', id: 'x' }, { action: 'publish', id: 'x', visibility: 'secret' },
  ]) assert.throws(() => peerExtraPlan('workspaces_resources', bad, 'ws-a'), /Unsupported peer operation/, JSON.stringify(bad))

  const s = peerExtraPlan('workspaces_delegate_status', { spaceId: 'ws-b', sessionId: 's-1' }, 'ws-a')
  assert.equal(s.args.action, 'status'); assert.equal(s.write, false)
  for (const bad of [
    { action: 'respond', spaceId: 'ws-b', sessionId: 's-1', userApproved: true },
    { action: 'respond', spaceId: 'ws-b', sessionId: 's-1' }, { action: 'abort', alias: 'x', userApproved: true },
    { action: 'status', spaceId: 'ws-b' }, { action: 'status', sessionId: 's-1' }, { action: 'wait_any' },
    { action: 'status', alias: 'x', targets: [{ spaceId: 'ws-b', sessionId: 's' }] },
  ]) assert.throws(() => peerExtraPlan('workspaces_delegate_status', bad, 'ws-a'), /Unsupported peer operation/, JSON.stringify(bad))
  // legacy plan surface stays frozen
  assert.throws(() => peerPlan('workspaces_delegate', {}, 'ws-a'))
  assert.throws(() => peerPlan('workspaces_resources', { action: 'list' }, 'ws-a'))
  assert.ok(!PEER_TOOLS.includes('workspaces_delegate'))
  assert.deepEqual(PEER_EXTRA_TOOLS, ['workspaces_delegate', 'workspaces_delegate_status', 'workspaces_resources', 'workspaces_pool_install'])
  assert.ok(PEER_EXTRA_SCHEMAS.workspaces_resources.required.includes('action'))
  // projected results whitelist extra-tool fields
  const projected = peerResult('workspaces_resources', { ok: true, data: JSON.stringify({ ok: true, summary: 'secret-ish', row: { id: 'r1', kind: 'mcp', name: 'demo', sourceId: 'pool', visibility: 'public', enabled: true, modes: ['shared'], bindings: [{ spaceId: 'ws-b', mode: 'shared', enabled: true, status: 'active', token: 'CANARY' }], secret: 'CANARY' } }) })
  assert.equal(projected.ok, true); assert.doesNotMatch(projected.data, /CANARY/); assert.equal(JSON.parse(projected.data).rows, undefined)
  assert.equal(JSON.parse(projected.data).row.bindings[0].status, 'active')
})

test('extra peer schemas pass the official JSON-schema validator when available', async () => {
  const { installAnchor } = resolveDshInstall()
  const url = installAnchor && new URL('node_modules/@deepseek-ai/dsh-tools/lib/index.js', pathToFileURL(installAnchor))
  if (url && fs.existsSync(url)) {
    const dsh = await import(url.href)
    for (const [name, schema] of Object.entries(PEER_EXTRA_SCHEMAS)) {
      dsh.assertObjectJsonSchema(schema, name); dsh.assertSupportedJsonSchema(schema, name)
    }
  } else assert.notEqual(process.env.DSH_WS_REQUIRE_SCHEMA, '1')
})

function peerFixture(t, options = {}) {
  const mainHome = tempHome(t)
  const primaryDir = path.join(mainHome, 'projects', 'demo')
  fs.mkdirSync(primaryDir, { recursive: true })
  const registry = new WorkspaceRegistry({ mainHome })
  const mk = (id, policy) => registry.create({ id, name: id, primaryDir, ...(policy ? { instancePolicy: newPolicy(policy), creationMode: 'quick' } : {}) })
  mk('ws-open', { outbound: 'collab', inbound: 'open' })
  mk('ws-prot', { outbound: 'collab', inbound: 'protected' })
  mk('ws-hid', { outbound: 'collab', inbound: 'hidden' })
  mk('ws-mgr', { outbound: 'manage', inbound: 'open' })
  mk('ws-self', { outbound: 'self', inbound: 'open' })
  mk('ws-team', { outbound: 'collab', inbound: 'open' })
  mk('ws-legacy', null)
  const hostManager = new SpaceHostManager({ registry })
  const state = { prompts: 0, approve: () => true, details: [], replay: null, lastRequest: null, hallPrompts:0 }
  t.after(()=>assert.equal(state.hallPrompts,0,'must not fall back to a second approval in the Hall'))
  const calls = []
  const extraSpecs = [
    { name: 'workspaces_delegate', execute: async (input, actor) => { calls.push({ tool: 'workspaces_delegate', input, actor }); return OK({ spaceId: input.spaceId || null, spaceName: input.spaceId || null, sessionId: 'session-child', status: 'completed', reply: 'done', transcript: 'CANARY' }) } },
    { name: 'workspaces_delegate_status', execute: async (input, actor) => { calls.push({ tool: 'workspaces_delegate_status', input, actor }); return OK({ spaceId: input.spaceId || null, sessionId: input.sessionId || null, status: 'completed', reply: 'ok', roster: options.roster || [] }) } },
    { name: 'workspaces_resources', execute: async (input, actor) => { calls.push({ tool: 'workspaces_resources', input, actor }); return OK({ rows: options.resourceRows || [], spaces: options.resourceSpaces || [] }) } },
  ]
  const mainDirect = new Map(), made = [], clients = []
  installMainOrchestratorTools({ mainHome, registry, hostManager, ctx: { tools: { register: s => { mainDirect.set(s.name, s); return () => {} } }, get: () => undefined }, config: {}, capture: { register: s => { mainDirect.set(s.name, s); return () => {} } } })
  const hall = createPeerDispatcher({ mainHome, registry, hostManager, ctx: { tools: { register: () => () => {} }, get: () => undefined }, config: {}, extraSpecs,
    verifySource: (id, body) => { const c = clients.find(x => x.spaceId === id); return !!c && c.client.check(body) } })
  t.after(() => { for (const c of clients) c.client.dispose(); for (const m of made) m.dispose?.(); hall.dispose(); safeRemoveDir(mainHome) })

  function clientFor(spaceId) {
    const specs = new Map()
    const exec={agent:{session:{header:{id:options.sessionId||'session-test'}}},callId:'call-test'}
    const approval={request:async q=>{
      assert.equal(q.agent,exec.agent);assert.equal(q.callId,exec.callId)
      assert.equal(q.displayReason.en,q.reason);assert.equal(q.displayReason.zh,q.reason)
      assert.ok(q.reason.startsWith(`${spaceId} · ${q.toolName}\n`))
      state.prompts++;state.details.push(q.reason)
      return await state.approve(q.reason)===true ? 'allowed-once' : 'rejected'
    }}
    const ctx = { tools: { register(s) { specs.set(s.name, s); return () => specs.delete(s.name) } }, get: k => k==='approval'?approval:undefined }
    const policy = { mainHome, spaceId, getSpaceRecord: () => registry.get(spaceId), safeMode: false }
    const client = installPeerClient({ ctx, policy, getRoles: () => ({ getRolePolicy: () => null }), extraSpecs,
      transport: (_, request) => { state.lastRequest = request; state.replay = () => hall.dispatch({ sourceId: spaceId, request, approve: async () => { state.hallPrompts++; return false } }); return state.replay() } })
    clients.push({ spaceId, client, specs })
    return { client, specs, exec }
  }
  return { mainHome, registry, hostManager, state, calls, clientFor, specsFor: id => clients.find(c => c.spaceId === id).specs }
}

test('peer-control: modern collab workspace gets limited extras; legacy keeps 15; tiers & hidden enforced before approval', async t => {
  const { mainHome, registry, state, calls, clientFor } = peerFixture(t)
  const open = clientFor('ws-open'), legacy = clientFor('ws-legacy'), self = clientFor('ws-self'), mgr = clientFor('ws-mgr')
  assert.deepEqual(new Set(open.specs.keys()), new Set([...PEER_TOOLS, ...PEER_EXTRA_TOOLS]))
  assert.deepEqual(new Set(legacy.specs.keys()), new Set(PEER_TOOLS))
  assert.deepEqual(new Set(self.specs.keys()), new Set([...PEER_TOOLS, 'workspaces_resources']))
  assert.ok(!open.specs.get('workspaces_delegate').parameters.properties.permissionPreset)
  assert.deepEqual(open.specs.get('workspaces_delegate').parameters.properties.action, undefined)

  // hidden target delegation is refused before any human prompt
  let r = await open.specs.get('workspaces_delegate').execute({ spaceId: 'ws-hid', prompt: 'hello' }, open.exec)
  assert.equal(r.ok, false); assert.match(r.error, /HIDDEN_TARGET/); assert.equal(state.prompts, 0); assert.equal(calls.length, 0)

  // delegate to protected target: human approves once, handler receives trusted actor
  r = await open.specs.get('workspaces_delegate').execute({ spaceId: 'ws-prot', prompt: 'hello' }, open.exec)
  assert.equal(r.ok, true, r.error); assert.equal(state.prompts, 1)
  const data = JSON.parse(r.data)
  assert.equal(data.status, 'completed'); assert.equal(data.reply, 'done'); assert.equal(data.transcript, undefined)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].actor, { id: 'ws-open', sourceId: 'ws-open', sessionId: 'session-test', human: false, hall: false, delegated: false })
  assert.deepEqual(calls[0].input, { spaceId: 'ws-prot', prompt: 'hello' })
  assert.match(state.details[0], /^ws-open · workspaces_delegate\n目标 \/ Target: ws-prot/)
  assert.match(state.details[0], /写入 \/ Write/);assert.match(state.details[0],/SHA-256: [a-f0-9]{64}$/)

  // replay of the approved request is refused without another prompt
  const replay = await state.replay()
  assert.equal(replay.ok, false); assert.equal(state.prompts, 1); assert.equal(calls.length, 1)

  // permission preset smuggling is rejected locally before any prompt or transport
  r = await open.specs.get('workspaces_delegate').execute({ spaceId: 'ws-prot', prompt: 'x', permissionPreset: 'danger-full-access' }, open.exec)
  assert.equal(r.ok, false); assert.equal(state.prompts, 1); assert.match(r.error, /Unsupported peer operation/)

  // Collaboration never grants workspace management. A main application is a
  // separate request, not an implicit grant, and must still fail on denial.
  r = await open.specs.get('workspaces_update').execute({ spaceId: 'ws-mgr', name: 'x' }, open.exec)
  assert.equal(r.ok, false); assert.match(r.error, /OUTBOUND_TIER/); assert.equal(state.prompts, 1)
  const desktop=path.join(mainHome,'profiles','desktop'),patch=path.join(desktop,'cordis.patch.yml')
  fs.mkdirSync(desktop,{recursive:true})
  const input={spaceId:'main',action:'main_profile',profile:{kind:'mcp',action:'install',name:'probe',serverConfig:{command:'node',args:['--version']}}}
  state.approve=()=>false
  r=await open.specs.get('workspaces_app_settings').execute(input,open.exec)
  assert.equal(r.ok,false);assert.match(r.error,/Not approved/);assert.equal(state.prompts,2);assert.equal(fs.existsSync(patch),false)
  registry.update('ws-open',{instancePolicy:{outboundActions:{main:false}}})
  state.approve=()=>true
  r=await open.specs.get('workspaces_app_settings').execute(input,open.exec)
  assert.equal(r.ok,false);assert.match(r.error,/MAIN_LOCAL_ONLY/);assert.equal(state.prompts,2);assert.equal(fs.existsSync(patch),false)

  // Only the local display name changes; do not ask for an extra plugin approval.
  r = await open.specs.get('workspaces_update').execute({ spaceId: 'self', name: 'Renamed' }, open.exec)
  assert.equal(r.ok, true, r.error); assert.equal(state.prompts, 2); assert.equal(registry.get('ws-open').name, 'Renamed')

  // manage tier can update open targets but not protected/hidden/main
  let m = await mgr.specs.get('workspaces_update').execute({ spaceId: 'ws-open', name: 'FromMgr' }, mgr.exec)
  assert.equal(m.ok, true, m.error)
  const before = state.prompts
  m = await mgr.specs.get('workspaces_update').execute({ spaceId: 'ws-prot', name: 'x' }, mgr.exec)
  assert.equal(m.ok, false); assert.match(m.error, /PROTECTED_TARGET/); assert.equal(state.prompts, before)
  m = await mgr.specs.get('workspaces_update').execute({ spaceId: 'main', name: 'x' }, mgr.exec)
  assert.equal(m.ok, false); assert.equal(state.prompts, before)
});

test('peer-control: hidden spaces vanish from list/search, resources rows are scrubbed, ownership & delegation enforced', async t => {
  const resourceRows = [
    { id: 'ws-open:mcp:pub', kind: 'mcp', name: 'pub', sourceId: 'ws-open', version: '1', visibility: 'public', enabled: true, modes: ['shared'], status: 'available', bindings: [{ spaceId: 'ws-hid', mode: 'shared', enabled: true, status: 'active' }, { spaceId: 'ws-open', mode: 'shared', enabled: true, status: 'active' }] },
    { id: 'ws-hid:mcp:secret', kind: 'mcp', name: 'secret', sourceId: 'ws-hid', version: '1', visibility: 'public', enabled: true, modes: ['shared'], status: 'available', bindings: [] },
    { id: 'pool:mcp:pooled', kind: 'mcp', name: 'pooled', sourceId: 'pool', version: '2', visibility: 'public', enabled: true, modes: ['shared'], status: 'available', bindings: [{ spaceId: 'ws-prot', mode: 'shared', enabled: true, status: 'active' }] },
  ]
  const resourceSpaces = [{ id: 'ws-open', name: 'ws-open' }, { id: 'ws-hid', name: 'ws-hid' }, { id: 'ws-mgr', name: 'ws-mgr' }]
  const { mainHome, state, calls, clientFor, registry } = peerFixture(t, { resourceRows, resourceSpaces })
  const open = clientFor('ws-open')

  // sessions on disk: hidden content must not leak through cross-space search
  const put = (spaceId, sid, content) => {
    const dir = path.join(mainHome, 'workspaces', spaceId, 'sessions', 'test', sid)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), JSON.stringify({ type: 'user/message', seq: 2, data: { source: { kind: 'user' }, content } }) + '\n')
  }
  put('ws-open', 'session-open', 'OPEN_CANARY shared word')
  put('ws-hid', 'session-secret', 'HIDDEN_CANARY shared word')
  let r = await open.specs.get('workspaces_sessions').execute({ action: 'search', query: 'CANARY' }, open.exec)
  assert.equal(r.ok, true, r.error)
  assert.ok(r.data.includes('OPEN_CANARY')); assert.ok(!r.data.includes('HIDDEN_CANARY')); assert.ok(!r.data.includes('session-secret'))
  const beforeHiddenRead = state.prompts
  r = await open.specs.get('workspaces_sessions').execute({ action: 'read', spaceId: 'ws-hid', sessionId: 'session-secret' }, open.exec)
  assert.equal(r.ok, false); assert.match(r.error, /HIDDEN_TARGET/); assert.equal(state.prompts, beforeHiddenRead)

  // workspaces_list: hidden entry reduced to name + marker even through peerResult projection
  r = await open.specs.get('workspaces_list').execute({}, open.exec)
  assert.equal(r.ok, true, r.error)
  const listed = JSON.parse(r.data).spaces
  const hid = listed.find(s => s.id === 'ws-hid'), vis = listed.find(s => s.id === 'ws-open')
  assert.deepEqual(hid, { id: 'ws-hid', name: 'ws-hid', inbound: 'hidden', hidden: true })
  assert.ok(vis.primaryDir)
  assert.deepEqual(Object.keys(hid).sort(), ['hidden', 'id', 'inbound', 'name'])

  // resources list: hidden source rows and hidden-target bindings removed, hidden space name kept as marker
  r = await open.specs.get('workspaces_resources').execute({ action: 'list' }, open.exec)
  assert.equal(r.ok, true, r.error)
  const res = JSON.parse(r.data)
  assert.deepEqual(res.rows.map(x => x.id), ['ws-open:mcp:pub', 'pool:mcp:pooled'])
  assert.deepEqual(res.rows[0].bindings.map(b => b.spaceId), ['ws-open'])
  assert.deepEqual(res.rows[1].bindings.map(b => b.spaceId), ['ws-prot'])
  assert.deepEqual(res.spaces.find(s => s.id === 'ws-hid'), { id: 'ws-hid', name: 'ws-hid', inbound: 'hidden', hidden: true })
  const resCall = calls.find(c => c.tool === 'workspaces_resources')
  assert.equal(resCall.actor.sourceId, 'ws-open'); assert.equal(resCall.actor.human, false); assert.equal(resCall.input.action, 'list')

  // delegate_status: only delegations this conversation initiated are visible/controllable
  markDelegated(mainHome, 'ws-team', 's-owned', { origin: { spaceId: 'main', sessionId: 'root-1' }, chain: [{ spaceId: 'main', sessionId: 'root-1' }, { spaceId: 'ws-open', sessionId: 'session-test' }] })
  markDelegated(mainHome, 'ws-team', 's-foreign', { origin: { spaceId: 'main', sessionId: 'root-2' }, chain: [{ spaceId: 'main', sessionId: 'root-2' }] })
  r = await open.specs.get('workspaces_delegate_status').execute({ action: 'status', spaceId: 'ws-team', sessionId: 's-owned' }, open.exec)
  assert.equal(r.ok, true, r.error); assert.equal(JSON.parse(r.data).status, 'completed')
  const pBefore = state.prompts
  r = await open.specs.get('workspaces_delegate_status').execute({ action: 'status', spaceId: 'ws-team', sessionId: 's-foreign' }, open.exec)
  assert.equal(r.ok, false); assert.match(r.error, /NOT_DELEGATION_OWNER/); assert.equal(state.prompts, pBefore)
  r = await open.specs.get('workspaces_delegate_status').execute({ action: 'abort', spaceId: 'ws-team', sessionId: 's-foreign' }, open.exec)
  assert.equal(r.ok, false); assert.match(r.error, /NOT_DELEGATION_OWNER/); assert.equal(state.prompts, pBefore)

  // delegated session inside the workspace: peer write is handed back before approval; read passes
  markDelegated(mainHome, 'ws-open', 's-deleg', { origin: { spaceId: 'main', sessionId: 'root-3' }, chain: [{ spaceId: 'main', sessionId: 'root-3' }] })
  const delegExec = { agent: { session: { header: { id: 's-deleg' } } }, callId: 'c2' }
  r = await open.specs.get('workspaces_update').execute({ spaceId: 'ws-team', name: 'DelegatedChange' }, delegExec)
  assert.equal(r.ok, false); assert.match(r.error, /DELEGATED_HANDOFF/); assert.equal(state.prompts, pBefore)
  assert.equal(registry.get('ws-open').name, 'ws-open')
  assert.equal(listHandoffs(mainHome, { origin: { spaceId: 'main', sessionId: 'root-3' } }).length, 1)
  r = await open.specs.get('workspaces_sessions').execute({ action: 'list', spaceId: 'ws-team' }, delegExec)
  assert.equal(r.ok, true, r.error)
});

test('peer-control: revoking outbound or protecting the target while approval is pending stops execution and returns the reason', async t => {
  const { mainHome, registry, state, calls, clientFor } = peerFixture(t)
  const mgr = clientFor('ws-mgr')
  // revocation of source outbound permission while the human approval is pending
  state.approve = () => { registry.update('ws-mgr', { instancePolicy: newPolicy({ outbound: 'self', inbound: 'open' }) }); return true }
  let r = await mgr.specs.get('workspaces_delegate').execute({ spaceId: 'ws-open', prompt: 'later' }, mgr.exec)
  assert.equal(r.ok, false); assert.match(r.error, /OUTBOUND_TIER/); assert.equal(calls.length, 0)
  assert.equal(state.prompts, 1)
  const rev = listHandoffs(mainHome, { origin: { spaceId: 'ws-mgr', sessionId: 'session-test' } })
  assert.equal(rev.length, 1); assert.equal(rev[0].reason, 'revoked'); assert.equal(rev[0].tool, 'workspaces_delegate')

  // restore manage; then protect the target during review → target fingerprint/verdict refuses
  registry.update('ws-mgr', { instancePolicy: newPolicy({ outbound: 'manage', inbound: 'open' }) })
  registry.update('ws-open', { name: 'BeforeReview' })
  state.approve = () => { registry.update('ws-open', { instancePolicy: newPolicy({ outbound: 'collab', inbound: 'protected' }) }); return true }
  r = await mgr.specs.get('workspaces_update').execute({ spaceId: 'ws-open', name: 'AfterReview', keepAlive:true }, mgr.exec)
  assert.equal(r.ok, false)
  assert.equal(state.prompts,2);assert.equal(registry.get('ws-open').name, 'BeforeReview')
  assert.equal(registry.get('ws-open').keepAlive,false)

  // approval denial → no execution; replay/invalid change of source→ still refused
  registry.update('ws-open', { instancePolicy: newPolicy({ outbound: 'collab', inbound: 'open' }) })
  state.approve = () => false
  const before = calls.length
  r = await mgr.specs.get('workspaces_delegate').execute({ spaceId: 'ws-open', prompt: 'no' }, mgr.exec)
  assert.equal(r.ok, false); assert.equal(calls.length, before)
  assert.equal(state.prompts,3);assert.equal((await state.replay()).ok,false);assert.equal(state.prompts,3)
});
