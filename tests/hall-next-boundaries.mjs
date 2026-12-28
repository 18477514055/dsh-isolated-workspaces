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
import { TeamBoardStore } from '../lib/team-board.js'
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

test('Q115, Q153 & Q159: local collaboration and management can request main changes; self-only, revoked and delegated cannot', async t => {
  const { mainHome, registry } = buildSpaces(t)
  const evalFor = (sourceId, sessionId, tool, args) => evaluateAccess({ registry, mainHome, sourceId, sessionId, tool, args })
  const mainProfileUpdate = {
    spaceId: 'main', action: 'main_profile',
    profile: { kind: 'setting', action: 'update', name: 'locale', settingConfig: { preference: 'en' } },
  }

  // Q47: ordinary (non-delegated) local session with manage tier may apply to change main.
  const localManage = evalFor('ws-mgr', 'local-ordinary', 'workspaces_app_settings', mainProfileUpdate)
  assert.equal(localManage.allow, true)
  assert.equal(localManage.write, true)
  assert.equal(localManage.delegated, false)
  // Collaboration may apply to change main, not an ordinary workspace. The
  // individual main switch and self-only tier still deny before any callback.
  const localCollab=evalFor('ws-open','local-ordinary','workspaces_app_settings',mainProfileUpdate)
  assert.equal(localCollab.allow,true);assert.equal(localCollab.write,true);assert.equal(localCollab.delegated,false)
  assert.equal(evalFor('ws-open','local-ordinary','workspaces_update',{spaceId:'ws-team',name:'change'}).allow,false)
  registry.update('ws-open',{instancePolicy:{outboundActions:{main:false}}})
  for (const source of ['ws-open', 'ws-self']) {
    const denied = evalFor(source, 'local-ordinary', 'workspaces_app_settings', mainProfileUpdate)
    assert.equal(denied.allow, false, source)
    assert.match(denied.error, /^MAIN_LOCAL_ONLY/, source)
    const spy=spyResult()
    const res=await guardedExecution({registry,mainHome,sourceId:source,sessionId:'local-ordinary',
      tool:'workspaces_app_settings',args:{...mainProfileUpdate,userApproved:true,directMain:true},execute:spy.execute})
    assert.equal(res.ok,false);assert.equal(spy.calls.length,0)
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

test('delegated local preferences do not authorize tool grants, policy changes or updates to another conversation',async t=>{
  const {mainHome,registry}=buildSpaces(t)
  const origin={spaceId:'ws-open',sessionId:'origin'}
  assert.ok(markDelegated(mainHome,'ws-team','worker',{origin}))
  const ctx={mainHome,registry,sourceId:'ws-team',sessionId:'worker'}
  const own=spyResult()
  const result=await guardedExecution({...ctx,tool:'workspaces_sessions',args:{spaceId:'self',sessionId:'worker',action:'rename',title:'Draft'},execute:own.execute})
  assert.equal(result.ok,true);assert.equal(own.calls.length,1)
  for(const [tool,args] of [
    ['workspaces_sessions',{sessionId:'other',action:'rename',title:'Other'}],
    ['workspaces_sessions',{sessionId:'worker',action:'configure',permissionPreset:'workspace-write'}],
    ['workspaces_update',{instancePolicy:{outbound:'manage'}}],
    ['workspaces_update',{addGroups:['builtin:shell']}],
    ['workspaces_update',{name:'Draft',isolationOptions:{controlPlaneScope:'full'}}],
    ['workspaces_app_settings',{action:'sync_batch',spaceIds:['self','ws-open']}],
    ['workspaces_app_settings',{action:'patch_space_setting',settingId:'permission',settingConfig:{}}],
    ['workspaces_tool_gate',{action:'set_l3',sessionId:'worker',l3:{reset:true}}],
    ['workspaces_context',{action:'save_session',sessionId:'other',sessionPrompt:'unrelated'}],
  ]) {
    const spy=spyResult()
    const denied=await guardedExecution({...ctx,tool,args:{spaceId:'self',...args},execute:spy.execute})
    assert.equal(denied.code,'DELEGATED_HANDOFF',tool);assert.equal(spy.calls.length,0)
  }
})

test('self-only scope cuts whole foreign or unowned history receipts, preserves local search and handles mid-flight downgrade',async t=>{
  const {mainHome,registry}=buildSpaces(t)
  const ctx={mainHome,registry,sourceId:'ws-self',sessionId:'source',tool:'workspaces_sessions'}
  const foreign={spaceId:'ws-open',sessionId:'foreign-uuid',title:'private-title',cwd:'/private-path',recentMessages:[{text:'private-body'}]}
  const own={spaceId:'ws-self',sessionId:'own-uuid',title:'local-title',recentMessages:[{text:'local-body'}]}
  const read=(result,extra={})=>guardedExecution({...ctx,args:{action:'read',sessionId:'foreign-uuid'},execute:()=>result,...extra})
  for(const bad of [resultFrom(foreign,'private-summary'),resultFrom({...foreign,spaceId:undefined}),{ok:true,text:'private-body',data:'malformed'}]) {
    const denied=await read(bad)
    assert.equal(denied.ok,false);assert.equal(denied.code,'HIDDEN_TARGET')
    assert.doesNotMatch(JSON.stringify(denied),/private-|foreign-uuid|ws-open/)
  }
  const good=await read(resultFrom(own),{args:{action:'read',sessionId:own.sessionId}})
  assert.equal(good.ok,true);assert.match(good.text,/local-body/)
  const failed=await read({ok:false,error:'AMBIGUOUS_ID ws-open private-path',data:JSON.stringify(foreign)})
  assert.equal(failed.error,'AMBIGUOUS_ID');assert.doesNotMatch(JSON.stringify(failed),/private-|foreign-uuid|ws-open/)
  const thrown=await read(null,{execute(){throw Error('private-title')}})
  assert.equal(thrown.ok,false);assert.doesNotMatch(JSON.stringify(thrown),/private-title/)
  const aggregate=await guardedExecution({...ctx,args:{action:'search',query:'body'},execute:()=>resultFrom({sessions:[own,foreign,{title:'private-orphan'}],warnings:[{spaceId:'ws-open',code:'private-warning'}],nextCursor:'private-cursor'},'private-summary')})
  assert.equal(aggregate.ok,true);assert.deepEqual(JSON.parse(aggregate.data).sessions,[own])
  assert.doesNotMatch(JSON.stringify(aggregate),/private-|foreign-uuid|ws-open/)
  const revoked=await read(null,{sourceId:'ws-prot',execute:()=>{
    registry.update('ws-prot',{instancePolicy:{outbound:'self'}})
    return resultFrom(foreign)
  }})
  assert.equal(revoked.ok,false);assert.doesNotMatch(JSON.stringify(revoked),/private-|foreign-uuid/)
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
  const openPage=await historyAsync({mainHome,spaces,action:'read',sessionId:openUuid})
  assert.equal(openPage.spaceId,'ws-open')
  const allowed=await guardedExecution({registry,mainHome,sourceId:'ws-prot',sessionId:'local-s',tool:'workspaces_sessions',
    args:{action:'read',sessionId:openUuid},execute:()=>resultFrom(openPage)})
  assert.equal(allowed.ok,true,allowed.error)
  assert.match(allowed.text,/OPEN_CANARY_UUID/);assert.match(allowed.data,/OPEN_CANARY_UUID/)
  assert.doesNotMatch(JSON.stringify(allowed),/HIDDEN_CANARY_UUID/)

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

  // A plain main ID is not proof of a human-initiated request. Both the
  // persisted alias binding and the delegation owner must match the current
  // session. An owned but hidden destination is still suppressed.
  const board=new TeamBoardStore(mainHome)
  const owner={spaceId:'main',sessionId:'main-s'}
  for(const [alias,spaceId,sessionId,origin] of [
    ['hidden-a','ws-hid','x',owner],['open-b','ws-open','y',owner],
    ['foreign-c','ws-open','z',{spaceId:'main',sessionId:'someone-else'}],
  ]) {
    assert.ok(markDelegated(mainHome,spaceId,sessionId,{origin}))
    board.upsertAlias({alias,spaceId,sessionId,lastReplySnippet:alias==='open-b'?'OPEN_ROSTER':'PRIVATE_ROSTER'})
  }
  const rows=board.listAliases()
  assert.equal(rows.length,3)
  const rosterRes = await guardedExecution({
    registry, mainHome, sourceId: 'main', sessionId: 'main-s', tool: 'workspaces_delegate_status',
    args: { action: 'roster' },
    execute: async () => resultFrom({roster:[...rows,
      {alias:'foreign-c',spaceId:'ws-open',sessionId:'y',lastReplySnippet:'MISMATCHED_ROSTER'},
      {alias:'not-registered',spaceId:'ws-open',sessionId:'y',lastReplySnippet:'UNKNOWN_ROSTER'},
    ]}),
  })
  assert.equal(rosterRes.ok, true, rosterRes.error)
  assert.deepEqual(JSON.parse(rosterRes.data).roster.map(x => x.alias), ['open-b'])
  for(const output of [rosterRes.data,rosterRes.text]) {
    assert.match(output,/OPEN_ROSTER/)
    assert.doesNotMatch(output,/ws-hid|hidden-a|foreign-c|PRIVATE_ROSTER|MISMATCHED_ROSTER|UNKNOWN_ROSTER/)
  }
  const other=await guardedExecution({registry,mainHome,sourceId:'main',sessionId:'unrelated',tool:'workspaces_delegate_status',
    args:{action:'roster',directMain:true},execute:()=>resultFrom({roster:rows})})
  assert.equal(other.ok,true);assert.deepEqual(JSON.parse(other.data).roster,[])
  assert.doesNotMatch(JSON.stringify(other),/OPEN_ROSTER|PRIVATE_ROSTER/)
  const direct=await guardedExecution({registry,mainHome,sourceId:'main',sessionId:'main-s',directMain:true,tool:'workspaces_delegate_status',
    args:{action:'roster'},execute:()=>resultFrom({roster:rows})})
  assert.equal(direct.ok,true);assert.deepEqual(JSON.parse(direct.data).roster.map(r=>r.alias).sort(),['foreign-c','hidden-a','open-b'])
  const changedAlias=await guardedExecution({registry,mainHome,sourceId:'main',sessionId:'main-s',tool:'workspaces_delegate_status',
    args:{action:'roster'},execute:()=>{
      board.upsertAlias({alias:'open-b',spaceId:'ws-open',sessionId:'z',expectedBinding:{spaceId:'ws-open',sessionId:'y'}})
      return resultFrom({roster:rows})
    }})
  assert.equal(changedAlias.ok,true);assert.deepEqual(JSON.parse(changedAlias.data).roster,[])
  assert.doesNotMatch(JSON.stringify(changedAlias),/OPEN_ROSTER|PRIVATE_ROSTER/)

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
  registry.update('ws-open',{instancePolicy:newPolicy({outbound:'collab',inbound:'open'})})
  const midList = await guardedExecution({
    registry, mainHome, sourceId: 'main', sessionId: 'main-s', tool: 'workspaces_list',
    args: {},
    execute: async () => {
      registry.update('ws-open',{instancePolicy:newPolicy({outbound:'collab',inbound:'hidden'})})
      return resultFrom({ spaces: [
        { id: 'ws-open', name: 'ws-open', primaryDir: 'C:/MID_SECRET_PATH', runtime: { state: 'running' } },
        { id: 'ws-mgr', name: 'ws-mgr', primaryDir: 'C:/visible' },
      ] })
    },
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
