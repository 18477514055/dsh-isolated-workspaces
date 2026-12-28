import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import React from 'react'
import Renderer from 'react-test-renderer'
import { safeRemoveDir } from '../lib/fs-utils.js'
import {
  MONITOR_DOMAINS,
  monitorQueue,
  recordMonitorResolution,
} from '../lib/monitor-queue.js'

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-monitor-200-'))
  t.after(() => safeRemoveDir(home))
  return home
}

const flush = () => new Promise(resolve => setTimeout(resolve, 15))

function emptyRegistry() {
  return { getEventHistory: () => [], list: () => [] }
}

test('six domains: pinned first, otherwise first-seen descending, heartbeat stable and persisted', async t => {
  const home = tempHome(t)
  let now = 1000
  let events = [
    {
      id: 'b-block', category: 'runtime', severity: 'danger', spaceId: 'ws-a', spaceName: 'Alpha',
      title: '空间「Alpha」上次运行异常退出', detail: '退出码 1',
      actions: [{ id: 'retry-start', label: '重新启动空间', style: 'primary' }],
    },
    {
      id: 'c-approval', category: 'schedule', severity: 'info', spaceId: 'ws-a', spaceName: 'Alpha',
      title: '空间「Alpha」有 1 个启用的定时任务，但未开启长期常驻', detail: '定时任务：巡检',
      actions: [{ id: 'enable-keepalive', label: '为该空间开启长期常驻', style: 'primary' }],
    },
  ]
  const ctx = { mainHome: home, events, registry: emptyRegistry(), now: () => now }
  const first = await monitorQueue(ctx)
  assert.deepEqual(MONITOR_DOMAINS, ['runtime', 'modules', 'mcp', 'models', 'data', 'tasks'])
  assert.deepEqual(first.domains.map(row => row.id), MONITOR_DOMAINS)
  assert.deepEqual(first.queue.map(item => [item.id, item.firstSeen]), [['b-block', 1000], ['c-approval', 1000]])

  now = 2000
  events = [...events, {
    id: 'a-later', category: 'subscription-data', severity: 'warning', spaceId: 'ws-a', spaceName: 'Alpha',
    title: '空间「Alpha」· 无法检查订阅', detail: '请到空间详情核对',
  }]
  ctx.events = events
  const second = await monitorQueue(ctx)
  assert.deepEqual(second.queue.map(item => item.id), ['a-later', 'b-block', 'c-approval'])
  assert.deepEqual(second.counts, { total: 3, fault: 2, approval: 1, conflict: 0, blocking: 1, pinned: 0 })
  assert.equal(second.queue.find(item => item.id === 'a-later').blocking, false, 'ordinary check failure is not mislabelled blocking')
  assert.equal(second.queue.find(item => item.id === 'b-block').domain, 'runtime')

  // Repeated heartbeats must not change firstSeen or order.
  now = 3000
  const heartbeat = await monitorQueue(ctx)
  assert.deepEqual(heartbeat.queue.map(item => [item.id, item.firstSeen]), second.queue.map(item => [item.id, item.firstSeen]))

  const pinned = await monitorQueue(ctx, { method: 'POST', body: { action: 'pin', id: 'c-approval' } })
  assert.equal(pinned.ok, true)
  assert.equal(pinned.queue[0].id, 'c-approval')
  assert.equal(pinned.queue[0].pinned, true)
  assert.equal(pinned.queue[0].firstSeen, 1000)
  assert.equal(pinned.counts.pinned, 1)
  // Reopen: the manual pin survives without turning into a new incident.
  const reopened = await monitorQueue({ ...ctx, events })
  assert.equal(reopened.queue[0].id, 'c-approval')
  assert.equal(reopened.queue[0].pinned, true)

  const unpinned = await monitorQueue(ctx, { method: 'POST', body: { action: 'unpin', id: 'c-approval' } })
  assert.deepEqual(unpinned.queue.map(item => item.id), ['a-later', 'b-block', 'c-approval'])
  assert.equal(unpinned.counts.pinned, 0)
})

test('shared MCP outage is one source incident with all affected instances, also when locally filtered', async t => {
  const home = tempHome(t)
  const raw = ['ws-a', 'ws-b', 'ws-c'].map((id, index) => ({
    id: `main-mcp-offline:${id}:github`, category: 'mcp', severity: 'warning', spaceId: id, spaceName: `Space ${index + 1}`,
    payload: { serverName: 'github' },
    title: `共享 MCP「github」在主界面未启用，但空间「Space ${index + 1}」已勾选它`,
    actions: [
      { id: 'convert-mcp-direct', label: '转为本空间独立直连', style: 'primary' },
      { id: 'dismiss', label: '忽略', style: 'ghost' },
    ],
  }))
  // Same raw sample again must not count twice.
  const ctx = {
    mainHome: home, events: [...raw, raw[0]], now: 5000,
    registry: { ...emptyRegistry(), list: () => [1, 2, 3].map(i => ({ id: `ws-${'abc'[i - 1]}`, name: `Space ${i}` })) },
  }
  const all = await monitorQueue(ctx)
  assert.equal(all.queue.length, 1)
  assert.equal(all.counts.total, 1)
  assert.equal(all.counts.fault, 1)
  assert.equal(all.counts.blocking, 1)
  const incident = all.queue[0]
  assert.equal(incident.id, 'mcp:github')
  assert.equal(incident.domain, 'mcp')
  assert.equal(incident.kind, 'fault')
  assert.deepEqual(incident.affected.map(row => row.id), ['ws-a', 'ws-b', 'ws-c'])
  assert.equal(incident.members.length, 3)
  assert.match(incident.title, /影响 3 个空间/)

  const local = await monitorQueue({ ...ctx, events: raw }, { spaceId: 'ws-b' })
  assert.equal(local.queue.length, 1)
  assert.equal(local.queue[0].id, 'mcp:github')
  assert.deepEqual(local.queue[0].affected.map(row => row.id), ['ws-a', 'ws-b', 'ws-c'], 'local view can still trace all members of the same source')
  assert.equal(local.domains.find(row => row.id === 'mcp').total, 1)
  assert.ok(local.queue[0].members.some(member => member.spaceId === 'ws-b'))
  assert.equal(local.queue[0].members.find(member => member.spaceId === 'ws-b').eventSpaceId, 'ws-b')

  const outside = await monitorQueue({ ...ctx, events: raw }, { spaceId: 'ws-z' })
  assert.equal(outside.queue.length, 0)
  assert.equal(outside.counts.total, 0)
})

test('a completed action is not a verified recovery; only new evidence re-alerts and live recovery is distinct', async t => {
  const home = tempHome(t)
  const crash = {
    id: 'space-crashed:ws-a:abc123', evidenceRevision: '10', category: 'runtime', severity: 'danger',
    spaceId: 'ws-a', spaceName: 'Alpha', title: '空间「Alpha」上次运行异常退出', detail: '退出码 1',
    actions: [{ id: 'retry-start', label: '重新启动空间', style: 'primary' }],
  }
  const ctx = { mainHome: home, events: [crash], registry: emptyRegistry(), now: 10000 }
  const first = await monitorQueue(ctx)
  assert.equal(first.queue.length, 1)
  assert.equal(first.queue[0].firstSeen, 10000)
  const firstId = first.queue[0].id

  const note = recordMonitorResolution({
    mainHome: home, event: crash, eventId: crash.id, spaceId: 'ws-a',
    actionId: 'retry-start', actionLabel: '重新启动空间',
    result: { ok: true, needsReload: true, message: '已重新启动空间' },
  })
  assert.equal(note.outcome, 'action-success')
  assert.equal(note.verified, false)
  assert.equal(note.needsReload, true)

  // The old process may still show the same failure evidence; it must not
  // reappear, and the action must not be relabelled as verified recovery.
  ctx.now = 11000
  const hidden = await monitorQueue(ctx)
  assert.equal(hidden.queue.length, 0)
  assert.equal(hidden.counts.total, 0)
  assert.equal(hidden.outcomes[0].outcome, 'action-success')
  assert.equal(hidden.outcomes[0].verified, false)
  assert.equal(hidden.outcomes[0].needsReload, true)
  assert.ok(!hidden.outcomes.some(item => item.outcome === 'verified-recovery'))

  // A new failed start gets a new evidence revision and alerts again.
  const nextCrash = { ...crash, evidenceRevision: '20' }
  ctx.events = [nextCrash]
  ctx.now = 12000
  const recurring = await monitorQueue(ctx)
  assert.equal(recurring.queue.length, 1)
  assert.notEqual(recurring.queue[0].id, firstId)
  assert.equal(recurring.queue[0].firstSeen, 12000)
  assert.ok(recurring.outcomes.some(item => item.outcome === 'action-success' && item.eventId === crash.id))

  recordMonitorResolution({
    mainHome: home, event: nextCrash, eventId: nextCrash.id, spaceId: 'ws-a',
    actionId: 'retry-start', actionLabel: '重新启动空间',
    result: { ok: true, message: '已重新启动空间' },
  })
  // Once the source disappears and a running host confirms it, history gains
  // a separate verified-recovery record.
  ctx.events = []
  ctx.hostManager = { getStatus: id => ({ state: id === 'ws-a' ? 'running' : 'stopped' }) }
  ctx.now = 13000
  const verified = await monitorQueue(ctx)
  assert.equal(verified.queue.length, 0)
  assert.equal(verified.outcomes[0].outcome, 'verified-recovery')
  assert.equal(verified.outcomes[0].verified, true)
  assert.equal(verified.outcomes[0].eventId, '')
  assert.equal(verified.outcomes.filter(item => item.outcome === 'action-success').length, 2)

  // A successful dismiss is not a repair either.
  const approval = {
    id: 'schedule-keepalive:ws-b:1', category: 'schedule', severity: 'info', spaceId: 'ws-b', spaceName: 'Beta',
    title: '空间「Beta」有 1 个启用的定时任务，但未开启长期常驻', actions: [{ id: 'dismiss', label: '暂不开启' }],
  }
  ctx.events = [approval]
  ctx.now = 14000
  await monitorQueue(ctx)
  const dismissed = recordMonitorResolution({
    mainHome: home, event: approval, eventId: approval.id, spaceId: 'ws-b',
    actionId: 'dismiss', actionLabel: '暂不开启', result: { ok: true, message: '已标记为已处理/忽略' },
  })
  assert.equal(dismissed.outcome, 'dismissed')
  assert.equal(dismissed.verified, false)
})

test('tool availability separates intentional restriction from connection faults and never counts restriction as a fault', async t => {
  const home = tempHome(t)
  const ctx = {
    mainHome: home, events: [], registry: emptyRegistry(), now: 20000,
    toolAvailability: [
      { name: 'shell', instanceId: 'main', state: 'disabled', reason: '关闭于本空间' },
      { name: 'mcp__github__search', instanceId: 'ws-a', instanceName: 'Alpha', state: 'disconnected', fault: true, reason: 'offline' },
      { name: 'read', instanceId: 'ws-a', available: true },
    ],
  }
  const view = await monitorQueue(ctx)
  assert.equal(view.ok, true)
  assert.equal(view.tools.counts.available, 1)
  assert.equal(view.tools.counts.restricted, 1)
  assert.equal(view.tools.counts.faults, 1)
  assert.equal(view.tools.items.find(row => row.name === 'shell').fault, false)
  assert.equal(view.tools.items.find(row => row.name === 'shell').intentional, true)
  assert.equal(view.tools.items.find(row => row.name === 'mcp__github__search').fault, true)
  assert.equal(view.queue.length, 0, 'tool diagnostics do not fabricate pending incidents')
  assert.equal(view.tools.items.find(row => row.name === 'shell').instanceId, 'main')
  const scoped = await monitorQueue(ctx, { spaceId: 'ws-a' })
  assert.deepEqual(scoped.tools.items.map(row => row.name).sort(), ['mcp__github__search', 'read'])
})

test('module-health rows are rebuilt from allowlisted labels and never echo injected raw text', async t => {
  const home = tempHome(t)
  const view = await monitorQueue({
    mainHome: home, now: 25000, registry: emptyRegistry(),
    events: [{
      id: 'module-health:ws-a:prompts:legacy_link:99', category: 'module-health', severity: 'danger',
      spaceId: 'ws-a', spaceName: 'Alpha', payload: { key: 'prompts', code: 'legacy_link' },
      title: 'PRIVATE_RAW_TITLE', detail: 'PRIVATE_RAW_DETAIL',
      actions: [{ id: 'dismiss', label: '忽略', style: 'ghost' }],
    }],
  })
  assert.equal(view.queue.length, 1)
  assert.equal(view.queue[0].domain, 'modules')
  assert.equal(view.queue[0].kind, 'fault')
  assert.equal(view.queue[0].blocking, true)
  assert.equal(view.queue[0].cause, 'legacy-link')
  assert.match(view.queue[0].title, /提示词面板/)
  assert.match(view.queue[0].titleEn, /Prompts/)
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE_RAW/)
  assert.deepEqual(view.queue[0].members[0].actions, [{ id: 'dismiss', label: '忽略', style: 'ghost' }])
})

test('monitor UI loads authoritative queue, pins, filters history, lists resource updates separately and reports rollback failure honestly', async t => {
  const calls = []
  const queueData = {
    ok: true, generatedAt: '2026-12-28T01:00:00.000Z', scope: null,
    instances: [{ id: 'main', name: 'Main' }, { id: 'ws-a', name: 'Alpha' }],
    counts: { total: 2, fault: 1, approval: 1, conflict: 0, blocking: 1, pinned: 0 },
    domains: [
      { id: 'runtime', total: 1, fault: 1, approval: 0, conflict: 0, blocking: 1 },
      { id: 'modules', total: 0, fault: 0, approval: 0, conflict: 0, blocking: 0 },
      { id: 'mcp', total: 0, fault: 0, approval: 0, conflict: 0, blocking: 0 },
      { id: 'models', total: 0, fault: 0, approval: 0, conflict: 0, blocking: 0 },
      { id: 'data', total: 0, fault: 0, approval: 0, conflict: 0, blocking: 0 },
      { id: 'tasks', total: 1, fault: 0, approval: 1, conflict: 0, blocking: 0 },
    ],
    queue: [
      {
        id: 'runtime:fault-1', domain: 'runtime', kind: 'fault', blocking: true, pinned: false, firstSeen: 1766880000000, lastSeen: 1766880100000,
        targetId: 'ws-a', targetName: 'Alpha', affected: [{ id: 'ws-a', name: 'Alpha' }],
        title: '空间「Alpha」上次运行异常退出', titleEn: 'Alpha stopped unexpectedly', detail: '退出码 1', detailEn: 'Exit code 1',
        impactZh: '空间「Alpha」不可用，相关任务可能中断。', impactEn: 'Workspace "Alpha" is unavailable.', cause: null,
        severity: 'danger', sourceCategory: 'runtime', diagnostic: { view: 'runtime', spaceId: 'ws-a' }, grouped: false,
        members: [{
          eventId: 'space-crashed:ws-a:abc123', eventSpaceId: 'ws-a', spaceId: 'ws-a', spaceName: 'Alpha', category: 'runtime', severity: 'danger',
          title: '空间「Alpha」上次运行异常退出', titleEn: 'Alpha stopped unexpectedly', detail: '退出码 1', detailEn: 'Exit code 1',
          actions: [{ id: 'retry-start', label: '重新启动空间', style: 'primary' }], payload: {},
        }],
      },
      {
        id: 'schedule-keepalive:ws-a:1', domain: 'tasks', kind: 'approval', blocking: false, pinned: false, firstSeen: 1766880001000, lastSeen: 1766880100000,
        targetId: 'ws-a', targetName: 'Alpha', affected: [{ id: 'ws-a', name: 'Alpha' }],
        title: '空间「Alpha」有 1 个启用的定时任务，但未开启长期常驻', titleEn: 'Alpha has enabled scheduled tasks but keep-alive is off',
        detail: '定时任务：巡检', detailEn: 'Scheduled task: inspection', impactZh: '关闭窗口后可能无法执行。', impactEn: 'May not run after closing.', cause: null,
        severity: 'info', sourceCategory: 'schedule', diagnostic: { view: 'details', spaceId: 'ws-a' }, grouped: false,
        members: [{
          eventId: 'schedule-keepalive:ws-a:1', eventSpaceId: 'ws-a', spaceId: 'ws-a', spaceName: 'Alpha', category: 'schedule', severity: 'info',
          title: '空间「Alpha」有 1 个启用的定时任务，但未开启长期常驻', titleEn: 'Alpha has enabled scheduled tasks but keep-alive is off',
          detail: '定时任务：巡检', detailEn: 'Scheduled task: inspection',
          actions: [{ id: 'dismiss', label: '暂不开启', style: 'ghost' }], payload: {},
        }],
      },
    ],
    history: [],
    operations: [
      {
        id: 'op-create', eventId: 'workspace-created:ws-new', spaceId: 'ws-new', spaceName: 'New Lab',
        category: 'workspace-created', severity: 'warning', title: '已创建空间「New Lab」', actionId: 'create-workspace', actionLabel: '创建空间',
        message: '空间已创建；未启动；模型待配置；缺失资源：Example', at: '2026-12-28T01:00:00.000Z',
      },
      {
        id: 'op-act', eventId: 'space-crashed:ws-a:abc123', spaceId: 'ws-a', spaceName: 'Alpha',
        category: 'runtime', severity: 'danger', title: '空间「Alpha」上次运行异常退出', actionId: 'retry-start', actionLabel: '重新启动空间',
        message: '已重新启动空间', at: '2026-12-28T00:59:00.000Z',
      },
    ],
    outcomes: [
      {
        id: 'out-1', eventId: 'space-crashed:ws-a:abc123', key: 'space-crashed:ws-a:abc123', outcome: 'action-success', actionId: 'retry-start',
        actionLabel: '重新启动空间', message: '已重新启动空间', at: 1766880002000, needsReload: false, verified: false, spaceId: 'ws-a', spaceName: 'Alpha',
        kind: 'fault', domain: 'runtime', titleZh: '空间「Alpha」上次运行异常退出', titleEn: 'Alpha stopped unexpectedly',
      },
      {
        id: 'out-2', eventId: '', key: 'dir-missing:ws-a:xyz', incidentId: 'dir-missing:ws-a:xyz', outcome: 'verified-recovery', actionId: 'verified-recovery',
        actionLabel: '已验证恢复', message: '新证据确认该事项已恢复。', at: 1766880003000, verified: true, spaceId: 'ws-a', spaceName: 'Alpha',
        kind: 'fault', domain: 'data', titleZh: '目录绑定恢复', titleEn: 'Directory binding recovered',
      },
    ],
    tools: { ok: true, items: [], counts: { total: 0, available: 0, restricted: 0, faults: 0, unknown: 0 } },
    doctor: { reports: [] },
  }
  const updateRow = {
    key: 'upd-1', id: 'pool:pool:plugin:example', name: 'example-plugin', kind: 'plugin', sourceId: 'pool',
    at: 1766880004000, from: '1.0.0', to: '1.1.0', auto: false, canRollback: true, operation: 'update', ok: true,
  }
  let factory, view
  const act = Renderer.act
  const script = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  runInNewContext(script.replace(/return \{\s+name: PLUGIN_ID,/, 'return { store, EventsCenterView,'), {
    window: { __ModuleLoader__: { load(m) { factory = m.factory } }, confirm() { return true } },
    console, clearTimeout,
    setTimeout: (...args) => setTimeout(...args).unref(),
    Blob,
    document: { createElement: () => ({ click() {} }) },
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    async fetch(url, init = {}) {
      const route = String(url)
      const method = init.method || 'GET'
      let body = null
      try { body = init.body ? JSON.parse(init.body) : null } catch { body = null }
      if (route.includes('/monitor-queue')) {
        calls.push({ path: '/monitor-queue', method, body })
        if (method === 'POST') {
          const next = JSON.parse(JSON.stringify(queueData))
          for (const item of next.queue) if (item.id === body?.id) item.pinned = true
          next.counts.pinned = 1
          return Response.json(next)
        }
        return Response.json(queueData)
      }
      if (route.includes('/pool-updates')) {
        calls.push({ path: '/pool-updates', method, body })
        if (body?.action === 'list') return Response.json({ ok: true, history: [updateRow], running: false })
        if (body?.action === 'rollback') return Response.json({ ok: false, error: 'Rollback verification failed' }, { status: 409 })
        return Response.json({ ok: false, error: 'unexpected action' }, { status: 400 })
      }
      if (route.includes('/events')) return Response.json({ ok: true, events: [], history: [] })
      return Response.json({ ok: false, error: 'unexpected route' })
    },
  })
  const { store, EventsCenterView } = factory(createRequire(import.meta.url))
  store.set({ lang: 'en', events: [], eventHistory: [] })
  await act(async () => { view = Renderer.create(React.createElement(EventsCenterView, {})) })
  t.after(async () => act(async () => view.unmount()))
  await act(async () => { await flush() })

  assert.ok(calls.some(call => call.path === '/monitor-queue' && call.method === 'GET'))
  assert.equal(view.root.findAllByProps({ 'data-monitor-domain': 'runtime' }).length, 1)
  assert.equal(view.root.findAllByProps({ 'data-monitor-item': 'runtime:fault-1' }).length, 1)
  const pin = view.root.findByProps({ 'data-monitor-pin': 'runtime:fault-1' })
  await act(async () => { pin.props.onClick(); await flush() })
  assert.ok(calls.some(call => call.path === '/monitor-queue' && call.method === 'POST' && call.body?.action === 'pin' && call.body?.id === 'runtime:fault-1'))
  assert.equal(view.root.findByProps({ 'data-monitor-pin': 'runtime:fault-1' }).props['aria-pressed'], true)

  const runtimeDomain = view.root.findByProps({ 'data-monitor-domain': 'runtime' })
  await act(async () => { runtimeDomain.props.onClick() })
  assert.equal(store.state.monitorSelection?.domain, 'runtime')
  assert.equal(view.root.findAllByProps({ 'data-monitor-item': 'schedule-keepalive:ws-a:1' }).length, 0)
  const clearDomain = view.root.findByProps({ 'data-monitor-domain': 'runtime' })
  await act(async () => { clearDomain.props.onClick() })
  assert.equal(store.state.monitorSelection?.domain, '')
  assert.equal(view.root.findAllByProps({ 'data-monitor-item': 'schedule-keepalive:ws-a:1' }).length, 1)

  const tab = view.root.findByProps({ 'data-monitor-tab': 'history' })
  await act(async () => { tab.props.onClick(); await flush() })
  assert.ok(calls.some(call => call.path === '/pool-updates' && call.body?.action === 'list'))
  assert.equal(view.root.findAllByProps({ 'data-monitor-updates': true }).length, 1)
  assert.equal(view.root.findAllByProps({ 'data-update-key': 'upd-1' }).length, 1)
  assert.equal(view.root.findAllByProps({ 'data-history-row': 'out-2' }).length, 1)
  assert.match(JSON.stringify(view.toJSON()), /Verified recovery/)
  assert.match(JSON.stringify(view.toJSON()), /Action succeeded/)

  const updatesFilter = view.root.findByProps({ 'data-history-filter': 'updates' })
  await act(async () => { updatesFilter.props.onClick() })
  assert.equal(view.root.findAllByProps({ 'data-monitor-updates': true }).length, 1)
  assert.equal(view.root.findAllByProps({ 'data-monitor-operations': true }).length, 0)
  assert.equal(store.state.monitorSelection?.historyFilter, 'updates')
  const updateOnly = view.root.findByProps({ 'data-update-filter': 'update' })
  await act(async () => { updateOnly.props.onClick() })
  assert.equal(store.state.monitorSelection?.updateFilter, 'update')

  const rollback = view.root.findByProps({ 'data-update-rollback': 'upd-1' })
  await act(async () => { rollback.props.onClick(); await flush() })
  assert.ok(calls.some(call => call.path === '/pool-updates' && call.body?.action === 'rollback' && call.body?.key === 'upd-1' && call.body?.confirmed === true))
  assert.equal(store.state.toast?.kind, 'error')
  assert.match(store.state.toast?.msg || '', /Rollback verification failed/)
  assert.doesNotMatch(store.state.toast?.msg || '', /Rolled back to the previous version/)

  const creationFilter = view.root.findByProps({ 'data-history-filter': 'creation' })
  await act(async () => { creationFilter.props.onClick() })
  assert.equal(view.root.findAllByProps({ 'data-monitor-updates': true }).length, 0)
  assert.equal(view.root.findAllByProps({ 'data-history-row': 'op-create' }).length, 1)
  assert.equal(view.root.findByProps({ 'data-history-row': 'op-create' }).props['data-history-type'], 'creation')
  assert.equal(store.state.monitorSelection?.historyFilter, 'creation')
})
