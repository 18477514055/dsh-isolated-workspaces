// 平级实例边界回归（task-75）：委托标记耐久、锁/损坏失败关闭、Q47、Q115、
// 裸 UUID 隐身泄漏、聚合过滤与执行中途隐身切断回传。
// 所有夹具在 realpath 后的临时目录内，清理只用 safeRemoveDir；不触碰真实 DSH。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { newPolicy } from '../lib/instance-policy.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import {
  guardedExecution, evaluateAccess, isDelegated, delegationRecord, markDelegated,
  recordHandoff, listHandoffs, scrubPayload,
} from '../lib/access-control.js'
import { handleSpaceDelegateRoute } from '../lib/space-delegate.js'
import { historyAsync } from '../lib/session-history.js'

function tempHome(t, prefix = 'next-boundaries-') {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix))
  t.after(() => safeRemoveDir(dir))
  return dir
}

function buildSpaces(t) {
  const mainHome = tempHome(t)
  const primaryDir = path.join(mainHome, 'projects', 'demo')
  fs.mkdirSync(primaryDir, { recursive: true })
  const registry = new WorkspaceRegistry({ mainHome })
  const mk = (id, policy) => {
    if (policy) registry.create({ id, name: id, primaryDir, instancePolicy: newPolicy(policy), creationMode: 'quick' })
    else registry.create({ id, name: id, primaryDir })
  }
  mk('ws-open', { outbound: 'collab', inbound: 'open' })
  mk('ws-prot', { outbound: 'collab', inbound: 'protected' })
  mk('ws-hid', { outbound: 'collab', inbound: 'hidden' })
  mk('ws-mgr', { outbound: 'manage', inbound: 'open' })
  mk('ws-self', { outbound: 'self', inbound: 'open' })
  mk('ws-team', { outbound: 'collab', inbound: 'open' })
  mk('ws-legacy', null)
  return { mainHome, primaryDir, registry }
}

const storeDir = mainHome => path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces')
const decorFile = (mainHome, spaceId) => path.join(storeDir(mainHome), `delegations-${spaceId}.json`)
const OK = (payload = {}) => ({
  ok: true,
  text: 'stub',
  data: JSON.stringify({ ok: true, summary: 'stub', ...payload }),
})
function spyResult() {
  const calls = []
  return { calls, execute: async () => { calls.push(1); return OK() } }
}
function resultFrom(page, summary = 'stub') {
  const payload = { ok: true, summary, ...page }
  return { ok: true, text: `${summary}\n\n${JSON.stringify(payload, null, 2)}`, data: JSON.stringify(payload) }
}

test('delegation store: >800 markers are never evicted; lock timeout or corrupt store refuses to write', async t => {
  const { mainHome, registry } = buildSpaces(t)
  fs.mkdirSync(storeDir(mainHome), { recursive: true })

  // 820 tracked sessions: the oldest must still be a delegated session (no eviction).
  for (let i = 0; i < 820; i++) {
    const saved = markDelegated(mainHome, 'ws-team', `s-${i}`, { origin: { spaceId: 'main', sessionId: 'root-all' } })
    assert.ok(saved, `mark ${i}`)
  }
  assert.equal(isDelegated(mainHome, 'ws-team', 's-0'), true)
  assert.equal(isDelegated(mainHome, 'ws-team', 's-819'), true)
  assert.equal(delegationRecord(mainHome, 'ws-team', 's-0').origin.sessionId, 'root-all')
  const oldest = evaluateAccess({
    registry, mainHome, sourceId: 'ws-team', sessionId: 's-0',
    tool: 'workspaces_update', args: { spaceId: 'ws-open', name: 'x' },
  })
  assert.equal(oldest.allow, false)
  assert.match(oldest.error, /^DELEGATED_HANDOFF/)

  // Lock unavailable: a fresh lock directory blocks the writer; file stays byte-identical.
  const openFile = decorFile(mainHome, 'ws-open')
  const initialDoc = JSON.stringify({
    version: 1, spaceId: 'ws-open', updatedAt: 'x',
    sessions: { 's-keep': { sessionId: 's-keep', spaceId: 'ws-open', delegated: true, origin: { spaceId: 'main', sessionId: 'root-keep' }, chain: [{ spaceId: 'main', sessionId: 'root-keep' }], depth: 1, via: 'internal-delegate', firstAt: 'x', updatedAt: 'x' } },
  }, null, 2) + '\n'
  fs.writeFileSync(openFile, initialDoc, 'utf8')
  const lockDir = `${openFile}.lock`
  fs.mkdirSync(lockDir)
  t.after(() => { try { fs.rmdirSync(lockDir) } catch {} })
  const beforeMtime = fs.statSync(openFile).mtimeMs
  assert.equal(markDelegated(mainHome, 'ws-open', 's-late', { origin: { spaceId: 'main', sessionId: 'root-late' } }), null)
  assert.equal(fs.readFileSync(openFile, 'utf8'), initialDoc)
  assert.equal(fs.statSync(openFile).mtimeMs, beforeMtime)
  assert.equal(fs.existsSync(`${openFile}.lock.lock`), false)
  fs.rmdirSync(lockDir)

  // Same lock rule for the handoff journal.
  const handoffs = path.join(storeDir(mainHome), 'handoffs.json')
  const handoffDoc = JSON.stringify({ version: 1, items: [], updatedAt: 'x' }, null, 2) + '\n'
  fs.writeFileSync(handoffs, handoffDoc, 'utf8')
  const handoffLock = `${handoffs}.lock`
  fs.mkdirSync(handoffLock)
  t.after(() => { try { fs.rmdirSync(handoffLock) } catch {} })
  assert.equal(recordHandoff(mainHome, { origin: { spaceId: 'main', sessionId: 'r' }, from: { spaceId: 'ws-open', sessionId: 's' }, tool: 'workspaces_update', action: '' }), null)
  assert.equal(fs.readFileSync(handoffs, 'utf8'), handoffDoc)
  fs.rmdirSync(handoffLock)

  // Corrupt delegation store: no reset/overwrite on write; reads fail closed as delegated.
  const mgrFile = decorFile(mainHome, 'ws-mgr')
  const corruptText = '{"version":1,"spaceId":"ws-mgr","sessions":[BROKEN'
  fs.writeFileSync(mgrFile, corruptText, 'utf8')
  assert.equal(markDelegated(mainHome, 'ws-mgr', 's-after-corrupt', { origin: { spaceId: 'main', sessionId: 'r' } }), null)
  assert.equal(fs.readFileSync(mgrFile, 'utf8'), corruptText)
  assert.equal(isDelegated(mainHome, 'ws-mgr', 'any-session'), true)
  assert.equal(delegationRecord(mainHome, 'ws-mgr', 'any-session').corrupt, true)
  const blocked = evaluateAccess({
    registry, mainHome, sourceId: 'ws-mgr', sessionId: 'ordinary-local',
    tool: 'workspaces_app_settings',
    args: { spaceId: 'main', action: 'main_profile', profile: { kind: 'setting', action: 'update', name: 'locale', settingConfig: { mode: 'dark' } } },
  })
  assert.equal(blocked.allow, false)
  assert.match(blocked.error, /^DELEGATED_HANDOFF/)

  // Corrupt handoff journal also refuses writes instead of replacing it.
  fs.writeFileSync(handoffs, '{broken', 'utf8')
  assert.equal(recordHandoff(mainHome, { origin: { spaceId: 'main', sessionId: 'r' }, from: { spaceId: 'ws-open', sessionId: 's' }, tool: 'x' }), null)
  assert.equal(fs.readFileSync(handoffs, 'utf8'), '{broken')
  assert.deepEqual(listHandoffs(mainHome), [])
})

test('Q47 & Q115: manage local session may request main changes; delegated self-management stays local, cross/public/main still handed back', async t => {
  const { mainHome, registry } = buildSpaces(t)
  const evalFor = (sourceId, sessionId, tool, args) => evaluateAccess({ registry, mainHome, sourceId, sessionId, tool, args })
  const mainProfileUpdate = {
    spaceId: 'main', action: 'main_profile',
    profile: { kind: 'setting', action: 'update', name: 'locale', settingConfig: { mode: 'dark' } },
  }

  // Q47: ordinary (non-delegated) local session with manage tier may apply to change main.
  const localManage = evalFor('ws-mgr', 'local-ordinary', 'workspaces_app_settings', mainProfileUpdate)
  assert.equal(localManage.allow, true)
  assert.equal(localManage.write, true)
  assert.equal(localManage.delegated, false)
  // collab / self tiers still cannot touch main.
  for (const source of ['ws-open', 'ws-self']) {
    const denied = evalFor(source, 'local-ordinary', 'workspaces_app_settings', mainProfileUpdate)
    assert.equal(denied.allow, false, source)
    assert.match(denied.error, /^MAIN_LOCAL_ONLY/, source)
  }

  markDelegated(mainHome, 'ws-mgr', 'delegated-mgr', {
    origin: { spaceId: 'main', sessionId: 'root-main' },
    chain: [{ spaceId: 'main', sessionId: 'root-main' }],
  })
  // Q47: a delegated session can never change main, even in a manage-tier workspace.
  const delegatedMain = await guardedExecution({
    registry, mainHome, sourceId: 'ws-mgr', sessionId: 'delegated-mgr',
    tool: 'workspaces_app_settings', args: mainProfileUpdate, execute: spyResult().execute,
  })
  assert.equal(delegatedMain.ok, false)
  assert.match(delegatedMain.error, /^DELEGATED_HANDOFF/)

  // Q115: delegated session saving its own settings is local self-management.
  const selfUpdate = spyResult()
  const localSelf = await guardedExecution({
    registry, mainHome, sourceId: 'ws-mgr', sessionId: 'delegated-mgr',
    tool: 'workspaces_update', args: { spaceId: 'self', name: 'OwnSettings' }, execute: selfUpdate.execute,
  })
  assert.equal(localSelf.ok, true, localSelf.error)
  assert.equal(selfUpdate.calls.length, 1)
  const ctxSelf = spyResult()
  const localContext = await guardedExecution({
    registry, mainHome, sourceId: 'ws-mgr', sessionId: 'delegated-mgr',
    tool: 'workspaces_context', args: { spaceId: 'self', action: 'save_space', spacePrompt: 'own' }, execute: ctxSelf.execute,
  })
  assert.equal(localContext.ok, true, localContext.error)
  assert.equal(ctxSelf.calls.length, 1)
  // self-targeted resource attach/unbind/enable are local; tests stay read-only.
  const selfBind = spyResult()
  const localBind = await guardedExecution({
    registry, mainHome, sourceId: 'ws-mgr', sessionId: 'delegated-mgr',
    tool: 'workspaces_resources', args: { action: 'bind', id: 'r1', targetId: 'self', mode: 'shared' }, execute: selfBind.execute,
  })
  assert.equal(localBind.ok, true, localBind.error)
  assert.equal(selfBind.calls.length, 1)

  // Cross-instance management and explicit public-pool changes are still handed back.
  const cross = await guardedExecution({
    registry, mainHome, sourceId: 'ws-mgr', sessionId: 'delegated-mgr',
    tool: 'workspaces_update', args: { spaceId: 'ws-open', name: 'Other' }, execute: spyResult().execute,
  })
  assert.equal(cross.ok, false)
  assert.match(cross.error, /^DELEGATED_HANDOFF/)
  for (const args of [
    { action: 'publish', id: 'r1', visibility: 'public' },
    { action: 'visibility', id: 'r1', visibility: 'public' },
    { action: 'enable', id: 'r1', enabled: true },
    { action: 'bind', id: 'r1', targetId: 'ws-open', mode: 'shared' },
  ]) {
    const pub = await guardedExecution({
      registry, mainHome, sourceId: 'ws-mgr', sessionId: 'delegated-mgr',
      tool: 'workspaces_resources', args, execute: spyResult().execute,
    })
    assert.equal(pub.ok, false, JSON.stringify(args))
    assert.match(pub.error, /^DELEGATED_HANDOFF/, JSON.stringify(args))
  }
  // Self-local operations produced no handoff entries; only main/cross/public did.
  const handoffs = listHandoffs(mainHome, { origin: { spaceId: 'main', sessionId: 'root-main' } })
  assert.ok(handoffs.length >= 6)
  assert.ok(!handoffs.some(h => h.tool === 'workspaces_update' && h.targets.includes('ws-mgr')))
  // Approval is still forbidden to delegated sessions.
  const approval = await guardedExecution({
    registry, mainHome, sourceId: 'ws-mgr', sessionId: 'delegated-mgr',
    tool: 'workspaces_delegate_status', args: { action: 'respond', spaceId: 'ws-open', sessionId: 's' }, execute: spyResult().execute,
  })
  assert.equal(approval.ok, false)
  assert.match(approval.error, /^APPROVAL_FORBIDDEN/)
})

test('hidden boundary: bare-UUID read, aggregate rows/maps, and mid-execution hiding never return hidden content', async t => {
  const { mainHome, registry } = buildSpaces(t)
  const put = (spaceId, sid, content) => {
    const dir = path.join(mainHome, 'workspaces', spaceId, 'sessions', 'test', sid)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'session.v4.jsonl'),
      JSON.stringify({ type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content } }) + '\n')
  }
  const hiddenUuid = '11111111-1111-4111-8111-111111111111'
  const openUuid = '22222222-2222-4222-8222-222222222222'
  put('ws-hid', hiddenUuid, 'HIDDEN_CANARY_UUID')
  put('ws-open', openUuid, 'OPEN_CANARY_UUID')
  const spaces = registry.list({ includeArchived: false }).map(({ id, name }) => ({ id, name }))

  // The real disk reader resolves the bare UUID to the hidden workspace...
  const hiddenPage = await historyAsync({ mainHome, spaces, action: 'read', sessionId: hiddenUuid })
  assert.equal(hiddenPage.spaceId, 'ws-hid')
  assert.match(JSON.stringify(hiddenPage.recentMessages), /HIDDEN_CANARY_UUID/)
  // ...but guardedExecution cuts the whole read response instead of leaking top-level fields.
  const readRes = await guardedExecution({
    registry, mainHome, sourceId: 'ws-open', sessionId: 'local-s', tool: 'workspaces_sessions',
    args: { action: 'read', sessionId: hiddenUuid },
    execute: async () => resultFrom(hiddenPage, '已读取会话'),
  })
  assert.equal(readRes.ok, false)
  assert.equal(readRes.code, 'HIDDEN_TARGET')
  assert.ok(!JSON.stringify(readRes).includes('HIDDEN_CANARY_UUID'))
  assert.ok(!JSON.stringify(readRes).includes(hiddenUuid))

  // Direct scrubPayload also wipes the single-target read payload in place.
  const directRead = { ok: true, summary: 'x', spaceId: 'ws-hid', spaceName: 'ws-hid', recentMessages: [{ role: 'user', text: 'HIDDEN_CANARY_DIRECT' }], title: 'secret' }
  scrubPayload('workspaces_sessions', directRead, { hiddenIds: new Set(['ws-hid']), sourceId: 'ws-open' })
  assert.equal(directRead.ok, false)
  assert.equal(directRead.code, 'HIDDEN_TARGET')
  assert.ok(!JSON.stringify(directRead).includes('HIDDEN_CANARY_DIRECT'))
  assert.ok(!('recentMessages' in directRead) && !('title' in directRead))

  // Aggregate search drops hidden sessions and warnings, keeps visible ones.
  const searchPage = await historyAsync({ mainHome, spaces, action: 'search', query: 'CANARY' })
  assert.ok(searchPage.sessions.some(s => s.spaceId === 'ws-hid'))
  const searchRes = await guardedExecution({
    registry, mainHome, sourceId: 'ws-open', sessionId: 'local-s', tool: 'workspaces_sessions',
    args: { action: 'search', query: 'CANARY' },
    execute: async () => resultFrom(searchPage, '跨空间会话'),
  })
  assert.equal(searchRes.ok, true, searchRes.error)
  const parsedSearch = JSON.parse(searchRes.data)
  assert.deepEqual(parsedSearch.sessions.map(s => s.spaceId), ['ws-open'])
  assert.ok(!searchRes.text.includes('HIDDEN_CANARY') && !searchRes.data.includes('HIDDEN_CANARY'))
  assert.ok(!searchRes.text.includes(hiddenUuid) && !searchRes.data.includes(hiddenUuid))

  // Aggregates keyed by space id must not expose hidden per-space settings.
  const settingsRes = await guardedExecution({
    registry, mainHome, sourceId: 'ws-open', sessionId: 'local-s', tool: 'workspaces_team_tasks',
    args: { action: 'settings_get' },
    execute: async () => OK({
      settings: { global: { autoStart: true }, perSpace: { 'ws-hid': { mode: 'custom' }, 'ws-open': { mode: 'custom' } } },
      effectiveForSpace: { mode: 'custom' },
    }),
  })
  assert.equal(settingsRes.ok, true, settingsRes.error)
  const parsedSettings = JSON.parse(settingsRes.data)
  assert.deepEqual(Object.keys(parsedSettings.settings.perSpace), ['ws-open'])
  assert.ok(!settingsRes.text.includes('ws-hid') && !settingsRes.data.includes('ws-hid'))

  // Delegate roster aggregate omits hidden targets.
  const rosterRes = await guardedExecution({
    registry, mainHome, sourceId: 'main', sessionId: 'main-s', tool: 'workspaces_delegate_status',
    args: { action: 'roster' },
    execute: async () => OK({ roster: [
      { alias: 'hidden-a', spaceId: 'ws-hid', sessionId: 'x' },
      { alias: 'open-b', spaceId: 'ws-open', sessionId: 'y' },
    ] }),
  })
  assert.equal(rosterRes.ok, true, rosterRes.error)
  assert.deepEqual(JSON.parse(rosterRes.data).roster.map(x => x.alias), ['open-b'])
  assert.ok(!rosterRes.text.includes('ws-hid'))

  // Mid-execution hiding of an explicit target cuts the return even if execute succeeded.
  const midTarget = await guardedExecution({
    registry, mainHome, sourceId: 'main', sessionId: 'main-s', tool: 'workspaces_update',
    args: { spaceId: 'ws-open', name: 'x' },
    execute: async () => {
      registry.update('ws-open', { instancePolicy: newPolicy({ outbound: 'collab', inbound: 'hidden' }) })
      return OK({ secret: 'MID_TARGET_CANARY' })
    },
  })
  assert.equal(midTarget.ok, false)
  assert.equal(midTarget.code, 'HIDDEN_TARGET')
  assert.ok(!JSON.stringify(midTarget).includes('MID_TARGET_CANARY'))

  // Mid-execution hiding during an aggregate list re-scrubs with the fresh hidden set.
  const midList = await guardedExecution({
    registry, mainHome, sourceId: 'main', sessionId: 'main-s', tool: 'workspaces_list',
    args: {},
    execute: async () => OK({ spaces: [
      { id: 'ws-open', name: 'ws-open', primaryDir: 'C:/MID_SECRET_PATH', runtime: { state: 'running' } },
      { id: 'ws-mgr', name: 'ws-mgr', primaryDir: 'C:/visible' },
    ] }),
  })
  assert.equal(midList.ok, true, midList.error)
  const midPayload = JSON.parse(midList.data)
  const hiddenStub = midPayload.spaces.find(s => s.id === 'ws-open')
  assert.deepEqual(hiddenStub, { id: 'ws-open', name: 'ws-open', inbound: 'hidden', hidden: true })
  assert.ok(midPayload.spaces.some(s => s.id === 'ws-mgr'))
  assert.ok(!midList.text.includes('MID_SECRET_PATH') && !midList.data.includes('MID_SECRET_PATH'))
})

test('space-delegate: hiding the workspace while a delegated run is in flight cuts the returned reply', async t => {
  const { mainHome, primaryDir, registry } = buildSpaces(t)
  const events = []
  const setHidden = () => registry.update('ws-team', { instancePolicy: newPolicy({ outbound: 'collab', inbound: 'hidden' }) })
  const ctrl = {
    async create() { events.push('create'); return { sessionId: 'session-mid-hide' } },
    async rename() { events.push('rename'); return { title: 't' } },
    async state() { events.push('state'); return { state: { cursor: 0, busy: false } } },
    async prompt() { events.push('prompt') },
    async wait() {
      events.push('wait')
      setHidden() // Q50: admin flips hidden while the delegated task is executing
      return { reason: 'idle', state: { cursor: 1, busy: false }, output: { records: [{ role: 'assistant', seq: 1, content: 'HIDDEN_REPLY_CANARY' }] } }
    },
    async events() { return {} },
  }
  const ctx = { get: k => k === 'sessionController' ? ctrl : undefined }
  const policy = { mainHome, spaceId: 'ws-team', primaryDir, getSpaceRecord: () => registry.get('ws-team'), isStudio: () => false }
  const res = await handleSpaceDelegateRoute({
    route: '/internal/delegate/run', method: 'POST', ctx, policy,
    body: { prompt: 'do work', __origin: { spaceId: 'main', sessionId: 'root-mid', chain: [{ spaceId: 'main', sessionId: 'root-mid' }] } },
  })
  assert.equal(res.status, 403)
  assert.equal(res.body.code, 'hidden')
  assert.ok(!JSON.stringify(res.body).includes('HIDDEN_REPLY_CANARY'))
  assert.ok(events.includes('prompt') && events.includes('wait'), 'internal work still ran')

  // New external reads while hidden are refused immediately (status/respond).
  const status = await handleSpaceDelegateRoute({ route: '/internal/delegate/status', method: 'POST', ctx, policy, body: { sessionId: 'session-mid-hide' } })
  assert.equal(status.status, 403)
  assert.equal(status.body.code, 'hidden')
  assert.ok(!JSON.stringify(status.body).includes('HIDDEN_REPLY_CANARY'))

  // Hiding during prompt (async path) also suppresses the receipt.
  registry.update('ws-team', { instancePolicy: newPolicy({ outbound: 'collab', inbound: 'open' }) })
  const ctrlAsync = {
    ...ctrl,
    async prompt() { events.push('prompt-async'); setHidden() },
  }
  const asyncRes = await handleSpaceDelegateRoute({
    route: '/internal/delegate/run', method: 'POST',
    ctx: { get: k => k === 'sessionController' ? ctrlAsync : undefined }, policy,
    body: { prompt: 'async work', mode: 'async' },
  })
  assert.equal(asyncRes.status, 403)
  assert.equal(asyncRes.body.code, 'hidden')
  assert.ok(!('sessionId' in asyncRes.body) && !JSON.stringify(asyncRes.body).includes('HIDDEN_REPLY_CANARY'))
})
