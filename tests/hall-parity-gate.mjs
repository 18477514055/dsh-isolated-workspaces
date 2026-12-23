import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { EventEmitter } from 'node:events'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { gateCapabilities, groupIdOfTool, installToolGateBridge, listGateSessions, toolFamily } from '../lib/tool-gate-bridge.js'

// Mimic the three distinct views of dsh-tools: inherited restrictions never
// mask an agent's own registrations; PTC declares a single program entry.
function fixture(t) {
  const spaceHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'parity-gate-'))
  const rec = { plugins: ['dsh-int-tool-visibility-gate'], allowedGroups: ['tool:web_search', 'plugin:*', 'deny:plugin:dsh-ledger-memory'] }
  const global = ['ledger_read', 'survey', 'mcp__test__query']
  const agents = new Map(), bus = new EventEmitter()
  let secretReads = 0, fallbackReads = 0
  const privateField = () => { secretReads++; throw Error('do not read private fields') }
  const tools = {
    names(a) {
      const restrictable = new Set([...global, ...(a?.inherited || [])])
      return { restrictable, known: new Set([...restrictable, ...(a?.own || [])]) }
    },
    visible(a) {
      return new Map([...this.names(a).known].filter(name => !a || a.own.includes(name) ||
        (!a.external.has(name) && ![...a.layers].some(layer => layer.includes(name))))
        .map(name => [name, { get definition() { return privateField() } }]))
    },
    getAll(a) {
      return (a?.mode === 'ptc' ? ['run_code'] : [...this.visible(a).keys()])
        .map(name => ({ name, get description() { return privateField() } }))
    },
  }
  const services = {
    tools, agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    agentPresets: { composedPreset: ctx => ctx.agent.mode, presetForSession: () => 'outdated' },
  }
  const ctx = { get: k => services[k], on(k, fn) { bus.on(k, fn); return () => bus.off(k, fn) } }
  const gate = installToolGateBridge({ ctx, spaceHome, getSpaceRecord: () => rec,
    getMcpCatalog() { fallbackReads++; throw Error('shared MCP lookup forbidden') },
    getFallbackConfiguredMcps() { fallbackReads++ } })
  function create(id, mode, inherited, own) {
    const layers = new Set()
    const a = { mode, inherited, own, layers, status: 'idle', external: new Set(['survey']),
      session: { id, header: { id, get title() { return privateField() } }, get events() { return privateField() } },
      ctx: { tools: { restrict({ deny }) {
        assert.ok(!deny.includes('run_code')); layers.add(deny); return () => layers.delete(deny)
      } } },
    }
    a.ctx.agent = a
    agents.set(id, a); bus.emit('agent/created', { agent: a })
    return a
  }
  const standard = create('s', 'standard', ['web_search', 'web_fetch', 'terminal_open'], ['cua_run_code'])
  const ptc = create('p', 'ptc', ['web_search', 'read_image'], ['cua'])
  t.after(() => {
    gate.dispose(); safeRemoveDir(spaceHome)
    assert.equal(standard.layers.size + ptc.layers.size, 0)
    assert.equal(secretReads + fallbackReads, 0)
  })
  return { ctx, tools, services, gate, standard, ptc, bus, rec, view: sid => gateCapabilities(ctx, gate, sid) }
}

test('standard: actual visibility, direct declarations, own registrations and per-tool exceptions are distinct', t => {
  const { ctx, gate, view, standard, rec } = fixture(t)
  const prior = structuredClone(rec)
  assert.deepEqual(listGateSessions(ctx), [{ id: 's', preset: 'standard' }, { id: 'p', preset: 'ptc' }])
  const v = view('s'), core = v.groups.find(g => g.groupId === 'builtin:core')
  assert.equal(v.scope, 'agent'); assert.equal(v.preset, 'standard'); assert.equal(v.limited, undefined)
  assert.deepEqual(v.own, ['cua_run_code']); assert.deepEqual(v.visible, ['web_search', 'cua_run_code'])
  assert.deepEqual(v.declared, v.visible); assert.deepEqual(core.visibleTools, v.visible)
  assert.equal(core.l2Allowed, false); assert.deepEqual(core.l2AllowedTools, ['web_search'])
  assert.deepEqual(core.l3EnabledTools, ['web_search']); assert.deepEqual(core.ownTools, v.own)
  assert.ok(v.known.includes('survey') && !v.visible.includes('survey')) // external overlay
  assert.ok(!v.known.includes('read_image') && !v.visible.includes('ledger_read'))
  assert.equal(standard.layers.size, 1); assert.deepEqual(rec, prior)
  const tri = gate.buildTriStateView('s', undefined, { localOnly: true })
  assert.ok(tri.groups.some(g => g.tools.includes('cua_run_code')))
})

test('PTC: run_code is a root declaration only; a program does not imply a computer binding', t => {
  const { view, ptc, gate, bus } = fixture(t)
  const v = view('p')
  assert.deepEqual(v.visible, ['web_search', 'cua']); assert.deepEqual(v.own, ['cua'])
  assert.deepEqual(v.declared, ['run_code']); assert.equal(v.preset, 'ptc')
  assert.ok(!v.known.includes('run_code') && !v.known.includes('cua_run_code'))
  const core = v.groups.find(g => g.groupId === 'builtin:core')
  assert.deepEqual(core.declaredTools, ['run_code']); assert.ok(!core.l3EnabledTools.includes('run_code'))
  assert.ok(!gate.computeDenySet('p', ptc).has('run_code'))
  ptc.own = []; bus.emit('tools/change')
  assert.deepEqual(view('p').declared, ['run_code']); assert.deepEqual(view('p').visible, ['web_search'])
})

test('inactive, missing and mismatched sessions show global inventory, never another agent or a default preset', t => {
  const { view, ctx, services } = fixture(t)
  services.agents.get = () => services.agents.list()[0]
  for (const sid of [undefined, '', 'gone']) {
    const v = view(sid)
    assert.equal(v.scope, 'global'); assert.equal(v.preset, null); assert.match(v.limited, /全局.*global/)
    assert.deepEqual(v.own, []); assert.deepEqual(v.declared, ['ledger_read', 'survey', 'mcp__test__query'])
    assert.ok(!JSON.stringify(v).includes('cua'))
  }
  services.agents = null; assert.deepEqual(listGateSessions(ctx), [])
})

test('failed visibility and missing restrictable do not fabricate availability or own names, or expose errors', t => {
  const { tools, view } = fixture(t)
  tools.visible = () => { throw Error('private detail') }
  tools.names = () => ({ known: new Set(['web_search', 'cua']) })
  const v = view('p')
  assert.equal(v.scope, 'agent'); assert.deepEqual(v.visible, []); assert.deepEqual(v.own, [])
  assert.deepEqual(v.declared, ['run_code']); assert.deepEqual(v.known, ['web_search', 'cua'])
  assert.match(v.limited, /visible.*restrictable/); assert.doesNotMatch(JSON.stringify(v), /private detail/)
  assert.ok(v.groups.every(g => !g.visibleTools.length))
})

test('preset fallback and a missing workspace bridge preserve only the observed names and a limitation', t => {
  const { ctx, services, standard } = fixture(t)
  services.agentPresets.composedPreset = () => { throw Error('unloaded') }
  services.agentPresets.presetForSession = () => 'chosen'
  assert.equal(listGateSessions(ctx)[0].preset, 'chosen')
  services.agentPresets = null; standard.session.header.agentPreset = 'header-only'
  const v = gateCapabilities(ctx, null, 's')
  assert.equal(v.preset, 'header-only'); assert.deepEqual(v.groups, [])
  assert.match(v.limited, /gate unavailable/); assert.ok(v.visible.includes('web_search'))
  assert.equal(gateCapabilities(ctx, null, 'p').preset, null)
})

test('policy and displayed per-tool decisions agree for local exceptions, disabled plugin and mandatory tools', t => {
  const { gate, standard, rec, bus, view } = fixture(t)
  standard.inherited.push('workspace_inspect', 'describe_tool', 'custom_local')
  rec.allowedGroups.push('tool:ledger_read'); rec.allowedLocalTools = ['custom_local']
  bus.emit('tools/change')
  const permitted = () => view('s').groups.flatMap(g => g.l3EnabledTools)
  assert.ok(!permitted().includes('ledger_read') && permitted().includes('custom_local'))
  gate.setL3ForSession('s', { hiddenGroups: ['builtin:core'], hiddenTools: ['workspace_inspect', 'describe_tool'] })
  assert.deepEqual(new Set(permitted()), new Set(['workspace_inspect', 'describe_tool']))
  const deny = gate.computeDenySet('s')
  assert.deepEqual(deny, gate.computeDenySet('s', standard))
  assert.deepEqual(deny, new Set(view('s').known.filter(name => !permitted().includes(name))))
})

test('manual L3, group ceiling, external gate and running-agent timing remain independent across sessions', t => {
  const { gate, view, standard, bus, rec } = fixture(t)
  standard.status = 'running'
  gate.setL3ForSession('s', { 'tool:WEB_SEARCH': false, forceNow: true })
  assert.ok(view('s').visible.includes('web_search')) // pending, not yet applied
  assert.deepEqual(view('s').groups.find(g => g.groupId === 'builtin:core').l3EnabledTools, [])
  bus.emit('session/event', { id: 'p' }, { type: 'step/end' })
  assert.ok(view('s').visible.includes('web_search'))
  bus.emit('session/event', standard.session, { type: 'step/end' })
  assert.deepEqual(view('s').visible, ['cua_run_code']); assert.ok(view('p').visible.includes('web_search'))
  standard.status = 'idle'
  gate.setL3ForSession('s', { 'tool:web_search': true, 'builtin:core': false })
  assert.deepEqual(view('s').visible, ['cua_run_code'])
  gate.setL3ForSession('s', { reset: true }); assert.ok(view('s').visible.includes('web_search'))
  rec.allowedGroups = []; bus.emit('workspace/changed')
  assert.deepEqual(view('s').visible, ['cua_run_code']) // own tool: cannot claim that restrict hid it
  rec.allowedGroups = null; bus.emit('workspace/changed')
  assert.ok(view('s').visible.includes('web_fetch') && !view('s').visible.includes('survey'))
})

test('display families do not reclassify any existing authorization group', () => {
  const samples = {
    web: ['web_search', 'web_fetch'], computer: ['cua_run_code', 'cua'], image: ['read_image', 'codex_image_generate'],
    office: ['univer_sheet_create', 'document_render', 'load_workspace_dependencies'], history: ['session_trace', 'session_event_read'],
    terminal: ['PowerShell', 'terminal_open', 'user_terminal_list'], agent: ['subagent_fork', 'team_task_list', 'send_message'],
    other: ['run_code', 'ledger_read', 'mcp__web__web_search', 'custom_extension'],
  }
  for (const [family, names] of Object.entries(samples)) for (const name of names) assert.equal(toolFamily(name), family, name)
  assert.equal(groupIdOfTool('read_image'), 'builtin:filesystem')
  assert.equal(groupIdOfTool('user_terminal_list'), 'builtin:core')
  assert.equal(groupIdOfTool('terminal_open'), 'builtin:shell')
  assert.equal(groupIdOfTool('web_search'), 'builtin:core')
  assert.equal(groupIdOfTool('mcp__web__web_search'), 'mcp:web')
})
