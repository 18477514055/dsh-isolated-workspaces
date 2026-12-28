import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { monitorQueue } from '../lib/monitor-queue.js'
import {
  collectMonitorTools,
  inspectLocalToolStatus,
  spaceToolStatus,
  toolCounts,
} from '../lib/monitor-tools.js'

function fakeTools(visible, declared, known = declared) {
  return {
    visible: () => new Set(visible),
    getAll: () => new Set(declared),
    names: () => ({ known: new Set(known) }),
  }
}

test('space-local diagnostics use live inventory and gate policy, with only fixed redacted reasons', async () => {
  const tools = fakeTools(['read'], ['read', 'hidden_tool', 'shell'])
  const ctx = { get: name => name === 'tools' ? tools : undefined }
  const groups = [
    {
      groupId: 'builtin:core', kind: 'builtin', connected: true, l2Allowed: true, l3Enabled: true,
      tools: ['read', 'hidden_tool'], l2AllowedTools: ['read', 'hidden_tool'], l3EnabledTools: ['read'],
    },
    {
      groupId: 'builtin:shell', kind: 'builtin', connected: true, l2Allowed: false, l3Enabled: false,
      tools: ['shell'], l2AllowedTools: [], l3EnabledTools: [],
    },
    {
      groupId: 'mcp:github', kind: 'mcp', connected: false, server: 'github', l2Allowed: true,
      tools: [], disconnectedReason: 'PRIVATE_PROXY_ERROR 共享 MCP 代理暂未连通（请重载空间）',
    },
    {
      groupId: 'mcp:isolated', kind: 'mcp', connected: false, server: 'isolated', l2Allowed: true,
      tools: [], disconnectedReason: '隔离模式未直连 PRIVATE_ISOLATED',
    },
    {
      groupId: 'mcp:mainoff', kind: 'mcp', connected: false, server: 'mainoff', l2Allowed: true,
      tools: [], disconnectedReason: '主界面已禁用 PRIVATE_OFF',
    },
  ]
  const toolGate = { buildTriStateView: () => ({ groups }) }
  const record = {
    name: '实验室',
    allowedGroups: ['builtin:core', 'mcp:github', 'mcp:isolated', 'mcp:mainoff', 'tool:web_search'],
  }
  const view = await inspectLocalToolStatus({
    ctx, toolGate, record, instanceId: 'ws-a', instanceName: '实验室', now: 1700000000000,
  })
  assert.equal(view.ok, true)
  assert.equal(view.instanceId, 'ws-a')
  assert.equal(view.complete, true)
  assert.equal(view.items.length, 7)
  const row = name => view.items.find(item => item.name === name)
  assert.equal(row('read').state, 'available')
  assert.equal(row('read').fault, false)
  assert.equal(row('hidden_tool').reasonCode, 'policy-disabled')
  assert.equal(row('hidden_tool').intentional, true)
  assert.equal(row('hidden_tool').fault, false)
  assert.equal(row('shell').reasonCode, 'workspace-disabled')
  assert.equal(row('shell').intentional, true)
  assert.equal(row('web_search').reasonCode, 'allowed-but-missing')
  assert.equal(row('web_search').fault, true)
  assert.equal(row('MCP · github').reasonCode, 'mcp-proxy-unavailable')
  assert.equal(row('MCP · github').fault, true)
  assert.equal(row('MCP · isolated').reasonCode, 'mcp-isolated')
  assert.equal(row('MCP · isolated').fault, false)
  assert.equal(row('MCP · isolated').intentional, true)
  assert.equal(row('MCP · mainoff').reasonCode, 'mcp-source-off')
  assert.equal(row('MCP · mainoff').fault, false)
  assert.deepEqual(toolCounts(view.items), { total: 7, available: 1, restricted: 4, faults: 2, unknown: 0 })
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE|请重载空间|代理暂未连通/)

  const viaRoute = await spaceToolStatus({
    ctx, toolGate, policy: { spaceId: 'ws-a', getSpaceRecord: () => record },
  })
  assert.equal(viaRoute.ok, true)
  assert.equal(viaRoute.instanceId, 'ws-a')
  assert.deepEqual(viaRoute.items.map(item => item.reasonCode), view.items.map(item => item.reasonCode))
  assert.doesNotMatch(JSON.stringify(viaRoute), /PRIVATE|请重载空间|代理暂未连通/)
})

test('main Host diagnostics report observed runtime visibility and never echo raw MCP errors', async () => {
  const tools = fakeTools(['read', 'mcp__ok__search'], ['read', 'mcp__ok__search', 'hidden'])
  const ctx = { get: name => name === 'tools' ? tools : undefined }
  const view = await inspectLocalToolStatus({
    ctx, instanceId: 'main', instanceName: 'Main', now: 1700000000000,
    mcpCatalog: {
      servers: [
        { server: 'ok', connected: true },
        { server: 'off-main', connected: false, mainDisabled: true, reason: '主界面已禁用 PRIVATE_SERVER' },
        { server: 'unknown', connected: false, reason: '主界面未接入' },
        { server: 'broken', connected: false, error: 'PRIVATE_RAW_ERROR', reason: 'PRIVATE_REMOTE_TEXT' },
      ],
      unavailable: [
        { server: 'svcOff', code: 'SOURCE_OFF', reason: 'PRIVATE_UNAVAILABLE_REASON' },
        { server: 'svcFail', code: 'START_FAILED', reason: 'PRIVATE_START_FAILURE' },
      ],
    },
  })
  assert.equal(view.ok, true)
  assert.equal(view.instanceId, 'main')
  assert.equal(view.complete, true)
  const row = name => view.items.find(item => item.name === name)
  assert.equal(row('read').reasonCode, 'available')
  assert.equal(row('mcp__ok__search').reasonCode, 'available')
  assert.equal(row('hidden').reasonCode, 'runtime-not-visible')
  assert.equal(row('hidden').fault, false, 'unknown visibility is not turned into a fault')
  assert.equal(row('MCP · off-main').reasonCode, 'mcp-source-off')
  assert.equal(row('MCP · off-main').intentional, true)
  assert.equal(row('MCP · unknown').reasonCode, 'mcp-source-off')
  assert.equal(row('MCP · broken').reasonCode, 'mcp-proxy-unavailable')
  assert.equal(row('MCP · broken').fault, true)
  assert.equal(row('MCP · svcOff').reasonCode, 'mcp-source-off')
  assert.equal(row('MCP · svcFail').reasonCode, 'mcp-proxy-unavailable')
  assert.equal(row('MCP · svcFail').fault, true)
  assert.equal(view.items.some(item => item.name === 'MCP · ok'), false, 'connected MCP tools are represented by their real tool rows')
  assert.deepEqual(toolCounts(view.items), { total: 8, available: 2, restricted: 3, faults: 2, unknown: 1 })
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE/)
})

test('aggregation queries only running or keepalive targets, never wakes stopped ones, and rebuilds remote flags from closed reasons', async () => {
  const now = 1700000000000
  const states = { 'ws-run': 'running', 'ws-keep': 'keepalive', 'ws-stop': 'stopped', 'ws-start': 'starting' }
  let starts = 0
  const env = {
    mainStatus: { state: 'running' },
    hall: {
      mainStatus: { state: 'running' },
      live: {
        toolStatus: {
          ok: true, instanceId: 'main', complete: true, sampledAt: now, generatedAt: new Date(now).toISOString(),
          items: [{ name: 'read', group: 'builtin:core', reasonCode: 'available', fault: true, reason: 'PRIVATE_SNAPSHOT' }],
        },
      },
    },
    registry: {
      list: () => [
        { id: 'ws-run', name: '运行空间' }, { id: 'ws-keep', name: '常驻空间' },
        { id: 'ws-stop', name: '停止空间' }, { id: 'ws-start', name: '启动中空间' },
      ],
    },
    hostManager: {
      getStatus: id => ({ state: states[id] || 'unknown' }),
      start: () => { starts++; throw Error('must never start a target') },
    },
  }
  const queried = []
  const querySpaceTools = async (id, timeoutMs) => {
    queried.push(id)
    assert.equal(timeoutMs, 3500)
    if (id === 'ws-run') return {
      ok: true, instanceId: id, complete: false, generatedAt: new Date(now).toISOString(),
      items: [
        { name: 'shell', group: 'builtin:shell', reasonCode: 'workspace-disabled', reason: 'PRIVATE_REMOTE_REASON', fault: true, intentional: false, available: true },
        { name: 'ghost', reasonCode: 'unknown-code-PRIVATE', fault: true },
      ],
    }
    return {
      ok: true, instanceId: id, complete: true, generatedAt: new Date(now).toISOString(),
      items: [{ name: 'mcp__x__y', group: 'mcp:x', reasonCode: 'mcp-proxy-unavailable', intentional: true }],
    }
  }
  const all = await collectMonitorTools(env, { now, querySpaceTools })
  assert.equal(all.ok, true)
  assert.deepEqual(queried, ['ws-run', 'ws-keep'])
  assert.equal(starts, 0)
  assert.deepEqual(all.targets.map(t => [t.id, t.queried, t.reasonCode || '']), [
    ['main', true, ''],
    ['ws-run', true, 'target-incomplete'],
    ['ws-keep', true, ''],
    ['ws-stop', false, 'target-not-running'],
    ['ws-start', false, 'target-not-running'],
  ])
  const row = name => all.items.find(item => item.name === name)
  assert.equal(row('read').fault, false)
  assert.equal(row('read').state, 'available')
  assert.equal(row('shell').state, 'restricted')
  assert.equal(row('shell').intentional, true)
  assert.equal(row('shell').fault, false, 'remote self-reported flags are ignored')
  assert.equal(row('shell').available, false)
  assert.equal(row('mcp__x__y').fault, true)
  assert.equal(row('mcp__x__y').intentional, false)
  assert.equal(row('ghost'), undefined)
  assert.deepEqual(all.counts, { total: 3, available: 1, restricted: 1, faults: 1, unknown: 0 })
  assert.doesNotMatch(JSON.stringify(all), /PRIVATE|PRIVATE_REMOTE|PRIVATE_SNAPSHOT/)

  queried.length = 0
  const scoped = await collectMonitorTools(env, { now, scope: 'ws-keep', querySpaceTools })
  assert.deepEqual(queried, ['ws-keep'])
  assert.deepEqual(scoped.items.map(item => item.name), ['mcp__x__y'])
  assert.deepEqual(scoped.targets.map(t => [t.id, t.queried]), [['ws-keep', true]])

  const stale = await collectMonitorTools(env, { now: now + 121000, scope: 'main', querySpaceTools })
  assert.equal(stale.items.length, 0)
  assert.equal(stale.targets[0].queried, false)
  assert.equal(stale.targets[0].reasonCode, 'snapshot-stale')
  assert.equal(starts, 0)

  const stopped = await collectMonitorTools({
    ...env, hall: { ...env.hall, mainStatus: { state: 'stopped' } },
  }, { now, scope: 'main', querySpaceTools })
  assert.equal(stopped.items.length, 0)
  assert.equal(stopped.targets[0].reasonCode, 'target-not-running')
  assert.equal(starts, 0)
})

test('a rejected or mismatched target response becomes a bounded, redacted target note only', async () => {
  const now = 1700000000000
  const env = {
    mainStatus: { state: 'running' },
    registry: { list: () => [{ id: 'ws-a', name: 'A' }, { id: 'ws-b', name: 'B' }] },
    hostManager: { getStatus: id => ({ state: id === 'ws-a' ? 'running' : 'keepalive' }) },
  }
  const view = await collectMonitorTools(env, {
    now, scope: 'ws-a', querySpaceTools: async () => { throw Error('PRIVATE_STACK_AND_TOKEN') },
  })
  assert.equal(view.ok, true)
  assert.deepEqual(view.items, [])
  assert.deepEqual(view.targets.map(t => [t.id, t.queried, t.reasonCode]), [['ws-a', false, 'target-unreachable']])
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE/)

  const wrong = await collectMonitorTools(env, {
    now, scope: 'ws-b', querySpaceTools: async () => ({ ok: true, instanceId: 'ws-a', items: [{ name: 'read', reasonCode: 'available' }] }),
  })
  assert.equal(wrong.items.length, 0, 'a reply for another instance is rejected')
  assert.equal(wrong.targets[0].reasonCode, 'target-unreachable')
})

test('monitorQueue returns the sanitized live tool section for an instance-scoped GET', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-tool-status-'))
  t.after(() => safeRemoveDir(home))
  const now = 1700000000000
  const view = await monitorQueue({
    mainHome: home, now, collectEvents: () => [], registry: { getEventHistory: () => [], list: () => [] },
    mainStatus: { state: 'running' },
    hall: {
      mainStatus: { state: 'running' },
      live: {
        toolStatus: {
          ok: true, instanceId: 'main', complete: true, sampledAt: now, generatedAt: new Date(now).toISOString(),
          items: [
            { name: 'read', group: 'builtin:core', reasonCode: 'available' },
            { name: 'MCP · broken', group: 'mcp:broken', reasonCode: 'mcp-proxy-unavailable', reason: 'PRIVATE_REMOTE_ERROR', fault: false },
          ],
        },
      },
    },
  }, { spaceId: 'main' })
  assert.equal(view.ok, true)
  assert.equal(view.tools.ok, true)
  assert.deepEqual(view.tools.counts, { total: 2, available: 1, restricted: 0, faults: 1, unknown: 0 })
  assert.deepEqual(view.tools.targets.map(row => [row.id, row.queried, row.reasonCode || '']), [['main', true, '']])
  assert.equal(view.tools.items.find(row => row.name === 'MCP · broken').fault, true)
  assert.doesNotMatch(JSON.stringify(view.tools), /PRIVATE/)
})
