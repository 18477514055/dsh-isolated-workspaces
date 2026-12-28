// Offline React interaction tests for the Resource Center fragment.
// The fragment is evaluated exactly as the client factory will use it:
// React, h and roleText in scope, no module system, no globals.
//
// The fake server mirrors the shapes and state transitions of the shipped
// lib/resource-center.js backend (rows use status available/offline; bindings
// use active/paused/offline; bind always enables; pool removal needs no active
// bindings; source toggles use sourceId + enabled).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { tokenizer } from 'acorn'

const h = React.createElement
const client=readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
const SOURCE=client.slice(client.indexOf('function ResourceCenterPanel(props)'),client.indexOf('/* Legacy explicit shared-plugin migration panel'))
const HAN = /\p{Script=Han}/u
const ROUTE = '/resource-center'

function clone(value) { return JSON.parse(JSON.stringify(value)) }
function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
function buildPanel(langRef) {
  const factory = new Function('React', 'h', 'roleText', SOURCE + '\nreturn ResourceCenterPanel;')
  return factory(React, h, (zh, en) => langRef.lang === 'en' ? en : zh)
}
function nodeText(node) {
  if (typeof node === 'string') return node
  if (!node || !node.children) return ''
  return node.children.map(nodeText).join(' ')
}
function optionValues(select) { return select.findAllByType('option').map(o => o.props.value) }

function syncRowStatus(row) {
  row.enabled = row.enabled === true
  row.status = row.enabled ? 'available' : 'offline'
  for (const binding of row.bindings || []) {
    const on = binding.enabled === true
    binding.enabled = on
    binding.status = binding.mode==='independent' ? (on?'active':'paused') : on ? (row.enabled ? 'active' : 'offline') : (row.enabled ? 'paused' : 'offline')
  }
}

// Deterministic test double for lib/resource-center.js plus route actions used
// by the UI tests. It never runs outside this process.
function localApply(rows, body) {
  const next = rows.map(row => Object.assign(clone(row), {
    bindings: Array.isArray(row.bindings) ? row.bindings.map(b => Object.assign({}, b)) : [],
  }))
  if (body.action === 'publish') {
    let entry = null
    if (body.resource) {
      const r = body.resource
      entry = {
        id: 'pool:' + r.kind + ':' + r.name, kind: r.kind, name: r.name, version: r.version,
        visibility: r.visibility === 'public' ? 'public' : 'private', enabled: true,
        modes: r.kind === 'mcp' && r.scopedProtocol === true ? ['shared', 'scoped', 'independent'] : ['shared', 'independent'],
        sourceId: 'pool', status: 'available', bindings: [],
      }
      if (r.description) entry.description = r.description
    } else if (body.id) {
      const src = next.find(row => String(row.id) === String(body.id))
      if (!src) return next
      entry = {
        id: 'pool:' + src.kind + ':' + src.name, kind: src.kind, name: src.name, version: src.version,
        visibility: src.visibility === 'public' ? 'public' : 'private', enabled: true,
        modes: clone(src.modes || ['shared', 'scoped', 'independent']), sourceId: 'pool', status: 'available', bindings: [],
      }
      if (src.description) entry.description = src.description
    }
    if (!entry) return next
    const index = next.findIndex(row => String(row.id) === entry.id)
    if (index >= 0) next[index] = entry
    else next.push(entry)
    return next
  }
  if (body.action === 'source' && !body.id) {
    for (const row of next) {
      if (row.sourceId === body.sourceId) {
        row.enabled = body.enabled === true
        syncRowStatus(row)
      }
    }
    return next
  }
  const index = next.findIndex(row => String(row.id) === String(body.id))
  if (index === -1) return next
  const row = next[index]
  if (body.action === 'bind') {
    const i = row.bindings.findIndex(b => String(b.spaceId) === String(body.targetId))
    const binding = { spaceId: String(body.targetId), mode: body.mode, enabled: true, status: 'active' }
    if (i >= 0) row.bindings[i] = binding
    else row.bindings.push(binding)
    syncRowStatus(row)
  } else if (body.action === 'unbind') {
    row.bindings = row.bindings.filter(b => String(b.spaceId) !== String(body.targetId))
    syncRowStatus(row)
  } else if (body.action === 'enable') {
    if (body.targetId !== undefined) {
      const b = row.bindings.find(item => String(item.spaceId) === String(body.targetId))
      if (b) b.enabled = body.enabled === true
    } else {
      row.enabled = body.enabled === true
      if (!row.enabled) for (const binding of row.bindings) if (binding.mode!=='independent') binding.enabled = false
    }
    syncRowStatus(row)
  } else if (body.action === 'visibility') {
    row.visibility = body.visibility
  } else if (body.action === 'source') {
    row.enabled = body.enabled === true
    syncRowStatus(row)
  } else if (body.action === 'remove' || body.action === 'remove-all') {
    next.splice(index, 1)
  }
  return next
}

function makeServer(initialRows, spaces) {
  const state = { rows: clone(initialRows || []), spaces: clone(spaces || []), onGet: null, onPost: null }
  const calls = []
  async function request(route, body) {
    assert.equal(route, ROUTE)
    if (body === undefined) {
      calls.push({ route })
      if (state.onGet) {
        const answer = state.onGet(calls)
        return await answer
      }
      return { ok: true, rows: clone(state.rows), spaces: clone(state.spaces) }
    }
    calls.push({ route, body: clone(body) })
    const res = await (state.onPost ? state.onPost(body, calls) : { ok: true })
    if (res && typeof res === 'object') {
      const clean = Object.assign({}, res)
      const apply = clean.apply !== false
      delete clean.apply
      if (clean.ok === true && apply) state.rows = localApply(state.rows, body)
      return clean
    }
    return res
  }
  return {
    request, calls, state,
    gets: () => calls.filter(c => c.body === undefined),
    postCalls: () => calls.filter(c => c.body !== undefined).map(c => c.body),
    trace: () => calls.map(c => c.body === undefined ? 'GET' : 'POST:' + c.body.action),
  }
}

async function mount(t, options = {}) {
  const server = options.server || makeServer(options.rows || [], options.spaces || [])
  if (options.onPost) server.state.onPost = options.onPost
  if (options.onGet) server.state.onGet = options.onGet
  const langRef = { lang: options.lang || 'en' }
  const Panel = buildPanel(langRef)
  const base = { request: server.request, spaceId: options.spaceId || '' }
  if (options.propsSpaces !== undefined) base.spaces = options.propsSpaces
  else if (options.spaces !== undefined) base.spaces = options.spaces
  let view = null
  const render = () => React.createElement(Panel, base)
  await act(async () => { view = create(render()) })
  t.after(async () => {
    if (!view) return
    const old = view
    view = null
    await act(async () => { old.unmount() })
  })

  const host = (tag, attr, value) => view.root.findAll(n => n.type === tag && n.props && (attr === undefined || n.props[attr] === value))[0]
  const all = props => view.root.findAll(n => n.props && Object.keys(props).every(k => n.props[k] === props[k]))
  const button = (action, opts = {}) => view.root.findAll(n => n.type === 'button' &&
    n.props['data-rc-action'] === action &&
    (opts.id === undefined || n.props['data-rc-id'] === String(opts.id)) &&
    (opts.target === undefined || n.props['data-rc-target'] === String(opts.target)) &&
    (opts.source === undefined || n.props['data-rc-source'] === String(opts.source)) &&
    (opts.enabled === undefined || n.props['data-rc-enabled'] === String(opts.enabled)))[0]

  async function click(action, opts = {}, detail = 1) {
    const node = button(action, opts)
    assert.ok(node, 'Missing button: ' + action + ' ' + JSON.stringify(opts))
    assert.equal(node.props.disabled, false, 'Button should be enabled: ' + action)
    await act(async () => { await node.props.onClick({ detail }) })
  }
  async function startClick(action, opts = {}) {
    const node = button(action, opts)
    assert.ok(node, 'Missing button: ' + action + ' ' + JSON.stringify(opts))
    assert.equal(node.props.disabled, false, 'Button should be enabled: ' + action)
    node.props.onClick({ detail: 1 })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
  async function inputValue(tag, attr, value, next) {
    const node = host(tag, attr, value)
    assert.ok(node, 'Missing ' + tag + ' [' + attr + '=' + value + ']')
    assert.ok(!node.props.disabled, tag + ' should be enabled: ' + attr)
    await act(async () => { node.props.onChange({ target: { value: next } }) })
  }
  async function chooseMode(mode) {
    const node = host('input', 'data-rc-mode-input', mode)
    assert.ok(node, 'Missing mode input: ' + mode)
    assert.equal(node.props.disabled, false, 'Mode should be enabled: ' + mode)
    await act(async () => { node.props.onChange({ target: { checked: true } }) })
  }
  async function chooseView(key) {
    const node = host('button', 'data-rc-view', key)
    assert.ok(node, 'Missing view: ' + key)
    assert.equal(node.props.disabled, false)
    await act(async () => { await node.props.onClick() })
  }
  async function setLang(code) {
    langRef.lang = code
    await act(async () => { view.update(render()) })
  }
  async function settle() {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
  const article = id => host('article', 'data-rc-row', String(id))
  const rowIds = () => view.root.findAll(n => n.type === 'article' && n.props['data-rc-row'] !== undefined).map(n => n.props['data-rc-row'])
  const rowText = id => { const node = article(id); assert.ok(node, 'Missing row: ' + id); return nodeText(node) }
  const rowNode = (id, role) => {
    const node = article(id)
    assert.ok(node, 'Missing row: ' + id)
    const found = node.findAll(n => n.props && n.props['data-rc-role'] === role)[0]
    assert.ok(found, 'Missing role ' + role + ' in row ' + id)
    return found
  }
  const rowRole = (id, role) => nodeText(rowNode(id, role))
  const bindingText = (id, target) => {
    assert.ok(article(id), 'Missing row: ' + id)
    const node = article(id).findAllByProps({'data-rc-binding':String(target)})[0]
    assert.ok(node, 'Missing binding ' + target + ' in row ' + id)
    return nodeText(node)
  }
  const feedback = kind => view.root.findAll(n => n.type === 'div' && n.props['data-rc-feedback'] === kind)[0]
  const confirmNode = anchor => host('div', 'data-rc-confirm', String(anchor))
  const editorNode = id => host('div', 'data-rc-editor', String(id))
  const el = () => view.root.findAll(n => n.props && n.props['data-rc-root'] === true)[0]

  return {
    server, view, base, host, all, button, click, startClick, inputValue, chooseMode, chooseView,
    setLang, settle, article, rowIds, rowText, rowNode, rowRole, bindingText, feedback, confirmNode, editorNode, el,
    text: () => nodeText(view.root),
    async setProps(partial) { Object.assign(base, partial); await act(async () => { view.update(render()) }) },
    async unmount() { const old = view; view = null; await act(async () => { old.unmount() }) },
  }
}

const SPACES = [{ id: 'work', name: 'Work' }, { id: 'lab', name: 'Lab' }]
const ALPHA = {
  id: 'main:plugin:alpha', kind: 'plugin', name: 'alpha-plugin', sourceId: 'main', version: '1.0.0',
  visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available', bindings: [],
}
const POOL_GAMMA = {
  id: 'pool:plugin:gamma-plugin', kind: 'plugin', name: 'gamma-plugin', sourceId: 'pool', version: '1.0.0',
  visibility: 'public', enabled: true, modes: ['shared', 'scoped'], status: 'available',
  bindings: [{ spaceId: 'work', mode: 'scoped', enabled: true, status: 'active' }],
}

test('three views, separate state badges, filters, source grouping and bilingual labels', async t => {
  const rows = [
    { id: 'main:plugin:alpha', kind: 'plugin', name: 'alpha-plugin', sourceId: 'main', version: '1.2.3', visibility: 'public', enabled: true, description: 'Shared plugin', modes: ['shared', 'scoped', 'independent'], status: 'available', bindings: [] },
    { id: 'main:mcp:gamma', kind: 'mcp', name: 'gamma-mcp', sourceId: 'main', version: '2.0.0', visibility: 'private', enabled: false, description: 'Private connector', modes: ['shared', 'scoped'], status: 'offline', bindings: [{ spaceId: 'work', mode: 'scoped', enabled: true, status: 'paused' }] },
    { id: 'work:skill:notes', kind: 'skill', name: 'notes', sourceId: 'work', version: '0.1.0', visibility: 'private', enabled: true, description: 'Work notes', modes: ['scoped', 'independent'], bindings: [] },
    { id: 'pool:model:small', kind: 'model', name: 'small-model', sourceId: 'pool', version: '1.0.0', visibility: 'public', enabled: true, description: 'Pool model', modes: ['shared'], status: 'degraded', bindings: [{ spaceId: 'main', mode: 'shared', enabled: false, status: { label: 'Quota paused', online: false } }] },
  ]
  const app = await mount(t, { rows, spaces: SPACES, propsSpaces: SPACES })
  assert.equal(app.server.gets().length, 1)
  assert.equal(app.server.calls[0].route, ROUTE)
  assert.equal(app.server.calls[0].body, undefined, 'GET must not send a body argument')
  assert.equal(app.el().props['data-view'],'pool')
  assert.deepEqual(app.rowIds(),[ALPHA.id])
  await app.chooseView('all')
  assert.deepEqual(app.rowIds(), rows.map(r => r.id))
  assert.equal(app.el().props['data-view'], 'all')
  assert.equal(nodeText(app.host('button', 'data-rc-view', 'all')), 'All resources (4)')
  assert.equal(nodeText(app.host('button', 'data-rc-view', 'pool')), 'Public pool (2)')
  assert.equal(nodeText(app.host('button', 'data-rc-view', 'spaces')), 'Instance resources (3)')
  assert.equal(app.host('button', 'data-rc-view', 'all').props['aria-pressed'], true)

  assert.equal(app.rowRole('main:plugin:alpha', 'kind'), 'Plugin')
  assert.equal(app.rowRole('main:plugin:alpha', 'visibility'), 'Public')
  assert.equal(app.rowRole('main:plugin:alpha', 'enabled'), 'Enabled')
  assert.equal(app.rowRole('main:plugin:alpha', 'status'), 'Available')
  assert.match(app.rowText('main:plugin:alpha'), /Source: Main/)
  assert.match(app.rowText('main:plugin:alpha'), /1\.2\.3/)
  assert.equal(app.rowRole('main:mcp:gamma', 'visibility'), 'Private')
  assert.equal(app.rowRole('main:mcp:gamma', 'enabled'), 'Disabled')
  assert.equal(app.rowRole('main:mcp:gamma', 'status'), 'Offline')
  assert.match(app.bindingText('main:mcp:gamma', 'work'), /Legacy scoped \(unverified\)/)
  assert.match(app.bindingText('main:mcp:gamma', 'work'), /Unverified/)
  assert.match(app.bindingText('main:mcp:gamma', 'work'), /Enabled/)
  assert.match(app.bindingText('main:mcp:gamma', 'work'), /Paused/)
  assert.equal(app.rowRole('work:skill:notes', 'status'), 'Status not reported', 'missing status is not shown as available')
  assert.equal(app.rowRole('pool:model:small', 'status'), 'Degraded')
  assert.match(app.bindingText('pool:model:small', 'main'), /Quota paused/)
  assert.match(app.bindingText('pool:model:small', 'main'), /Disabled/)
  assert.match(app.text(), /Public does not mean attached; enabled does not mean online/)
  assert.doesNotMatch(app.text(), HAN, 'English view must not contain Chinese UI text')

  await app.setLang('zh')
  assert.match(app.text(), /全部资源 \(4\)/)
  assert.match(app.text(), /公共池 \(2\)/)
  assert.match(app.text(), /各实例资源 \(3\)/)
  assert.match(app.text(), /大厅视图/)
  assert.match(app.text(), /状态未报告/)
  assert.match(app.text(), /可用/)
  assert.match(app.text(), /已暂停/)
  assert.match(app.text(), /已接入实例/)
  assert.doesNotMatch(app.text(), /All resources|Public pool|Instance resources|Status not reported|Available|Paused/)
  await app.setLang('en')
  assert.doesNotMatch(app.text(), HAN)

  await app.chooseView('pool')
  assert.deepEqual(app.rowIds(), ['main:plugin:alpha'])
  assert.match(nodeText(app.host('button','data-origin-filter','local')),/Local \(1\)/)
  await act(async()=>app.host('button','data-pool-kind','model').props.onClick())
  assert.deepEqual(app.rowIds(), ['pool:model:small'])
  assert.equal(app.host('button', 'data-rc-view', 'pool').props['aria-pressed'], true)
  assert.equal(app.host('button', 'data-rc-view', 'all').props['aria-pressed'], false)
  assert.deepEqual(optionValues(app.host('select', 'data-rc-filter', 'source')), ['all', 'pool', 'main', 'work', 'lab'])

  await app.chooseView('spaces')
  assert.deepEqual(app.rowIds(), ['main:plugin:alpha', 'main:mcp:gamma', 'work:skill:notes'])
  const groups = app.view.root.findAll(n => n.type === 'section' && n.props.className === 'rc-group')
  assert.deepEqual(groups.map(g => g.props['data-rc-group']), ['main', 'work'])
  assert.match(app.text(), /Main · 2 items/)
  assert.match(app.text(), /Work · 1 items/)
  assert.ok(!optionValues(app.host('select', 'data-rc-filter', 'source')).includes('pool'))
  await app.inputValue('select', 'data-rc-filter', 'source', 'work')
  assert.deepEqual(app.rowIds(), ['work:skill:notes'])
  await app.click('clear-filters')
  assert.deepEqual(app.rowIds(), ['main:plugin:alpha', 'main:mcp:gamma', 'work:skill:notes'])
  assert.equal(app.host('select', 'data-rc-filter', 'source').props.value, 'all')

  await app.chooseView('all')
  assert.deepEqual(app.rowIds(), ['main:plugin:alpha', 'main:mcp:gamma', 'work:skill:notes', 'pool:model:small'])
  await app.inputValue('select', 'data-rc-filter', 'source', 'pool')
  assert.deepEqual(app.rowIds(), ['pool:model:small'])
  await app.inputValue('select', 'data-rc-filter', 'kind', 'plugin')
  assert.deepEqual(app.rowIds(), [])
  assert.match(app.text(), /No resources match these filters/)
  await app.click('clear-filters')
  assert.deepEqual(app.rowIds(), ['main:plugin:alpha', 'main:mcp:gamma', 'work:skill:notes', 'pool:model:small'])

  await app.inputValue('input', 'data-rc-search', true, '  GAMMA ')
  assert.deepEqual(app.rowIds(), ['main:mcp:gamma'])
  await app.click('clear-filters')
  await app.inputValue('input', 'data-rc-search', true, 'zzz-not-found')
  assert.match(app.text(), /No resources match these filters/)
  await app.click('clear-filters')

  await app.inputValue('select', 'data-rc-filter', 'kind', 'skill')
  assert.deepEqual(app.rowIds(), ['work:skill:notes'])
  await app.inputValue('select', 'data-rc-filter', 'source', 'main')
  assert.deepEqual(app.rowIds(), [])
  await app.click('clear-filters')
  assert.deepEqual(app.rowIds(), ['main:plugin:alpha', 'main:mcp:gamma', 'work:skill:notes', 'pool:model:small'])
  assert.equal(app.server.gets().length, 1, 'Filtering and view changes never refetch')
  assert.equal(app.server.postCalls().length, 0)
})

test('attach in a workspace: honest plugin compatibility tiers, independent default, shared confirm and edit keeps target', async t => {
  const rows = [clone(ALPHA)]
  const spaces = SPACES.concat([{ id: 'retired', name: 'Retired', archived: true }])
  const app = await mount(t, { rows, spaces, propsSpaces: spaces, spaceId: 'work' })
  assert.match(app.text(), /Current workspace: Work/)
  assert.doesNotMatch(app.text(), /Hall view/)
  assert.equal(app.button('visibility', { id: ALPHA.id }), undefined, 'main rows cannot be made private')
  assert.match(app.rowNode(ALPHA.id, 'visibility').props.title || '', /Main resources are always shared/)
  assert.equal(app.button('publish-to-pool', { id: ALPHA.id }),undefined, 'a workspace cannot publish main resources')

  await app.click('open-bind', { id: ALPHA.id })
  assert.ok(app.editorNode(ALPHA.id))
  assert.match(nodeText(app.editorNode(ALPHA.id)), /Attach resource: alpha-plugin/)
  const target = app.host('select', 'data-rc-editor-target', ALPHA.id)
  assert.equal(target.props.value, 'work', 'current workspace is the default target')
  assert.deepEqual(optionValues(target), ['work'], 'workspace UI only offers its own target')
  assert.match(nodeText(target), /Work · This workspace/)
  const scopedInput = app.host('input', 'data-rc-mode-input', 'scoped')
  assert.equal(scopedInput.props.disabled, true, 'plugin scoped is never offered as true in-runtime isolation')
  assert.equal(scopedInput.props.checked, false)
  assert.match(app.host('label', 'data-rc-mode-option', 'scoped').props.title, /compatibility imports loaded by the target instance/)
  assert.equal(app.host('label', 'data-rc-mode-option', 'shared').findAllByType('strong')[0].props.children, 'Compatibility import (target allowlist)')
  assert.equal(app.host('input', 'data-rc-mode-input', 'independent').props.checked, true, 'real separate copy is preferred over whitelist compatibility')
  assert.equal(app.host('input', 'data-rc-mode-input', 'shared').props.checked, false)
  assert.equal(app.host('input', 'data-rc-mode-input', 'shared').props.disabled, false)
  assert.equal(app.host('input', 'data-rc-editor-enabled', ALPHA.id), undefined, 'bind enables the attachment; no fake enable checkbox')
  const impact = nodeText(app.host('div', 'data-rc-impact', ALPHA.id))
  assert.match(impact, /Authorization and impact/)
  assert.match(impact, /Impact: only the separate copy in "Work"/)
  assert.match(impact, /Saving an attachment enables it/)
  assert.equal(app.host('textarea', 'data-rc-scope-config', ALPHA.id), undefined, 'no scope JSON field for a plugin')

  let reply = () => ({ ok: true, message: 'Attached alpha-plugin to Work', needsReload: true })
  app.server.state.onPost = body => reply(body)
  await app.click('submit-bind', { id: ALPHA.id })
  assert.deepEqual(app.server.postCalls()[0], { action: 'bind', id: ALPHA.id, targetId: 'work', mode: 'independent', confirmed: true })
  assert.equal(Object.hasOwn(app.server.postCalls()[0], 'enabled'), false, 'backend bind enables the attachment itself')
  assert.equal(Object.hasOwn(app.server.postCalls()[0], 'scopeConfig'), false)
  assert.deepEqual(app.server.trace(), ['GET', 'POST:bind', 'GET'])
  assert.ok(app.feedback('status'))
  assert.match(nodeText(app.feedback('status')), /Attached alpha-plugin to Work/)
  assert.doesNotMatch(nodeText(app.feedback('status')), /reload/i)
  assert.equal(app.feedback('status').props['data-rc-needs-reload'], 'true')
  assert.equal(app.editorNode(ALPHA.id), undefined)
  assert.ok(app.host('div', 'data-rc-binding', 'work'))
  assert.match(app.bindingText(ALPHA.id, 'work'), /Separate copy/)
  assert.match(app.bindingText(ALPHA.id, 'work'), /Enabled/)
  assert.match(app.bindingText(ALPHA.id, 'work'), /Active/)
  assert.equal(app.rowRole(ALPHA.id, 'status'), 'Available')

  await app.setProps({spaceId:''})
  assert.ok(app.button('publish-to-pool',{id:ALPHA.id}),'the Hall can publish Main resources')
  await app.click('open-bind', { id: ALPHA.id })
  assert.equal(app.host('select', 'data-rc-editor-target', ALPHA.id).props.value, 'work')
  assert.deepEqual(optionValues(app.host('select','data-rc-editor-target',ALPHA.id)),['work','lab'])
  assert.equal(app.host('input', 'data-rc-mode-input', 'independent').props.checked, true)
  await app.inputValue('select', 'data-rc-editor-target', ALPHA.id, 'lab')
  assert.equal(app.host('input', 'data-rc-mode-input', 'independent').props.checked, true)
  assert.match(nodeText(app.host('div', 'data-rc-impact', ALPHA.id)), /only the separate copy in "Lab"/)
  await app.chooseMode('shared')
  const compatImpact = nodeText(app.host('div', 'data-rc-impact', ALPHA.id))
  assert.match(compatImpact, /target instance allowlist of "Lab"/)
  assert.match(compatImpact, /not same-runtime full sharing/)
  assert.doesNotMatch(compatImpact, /other instance\(s\) are already attached|\bWork\b/)
  assert.ok(app.host('div', 'data-rc-mode-warning', ALPHA.id))
  assert.match(nodeText(app.host('div', 'data-rc-mode-warning', ALPHA.id)), /Compatibility import warning/)
  await app.click('submit-bind', { id: ALPHA.id })
  assert.equal(app.server.postCalls().length, 1, 'compatibility import must wait for its own confirmation')
  assert.ok(app.confirmNode(ALPHA.id))
  const compatConfirm = nodeText(app.confirmNode(ALPHA.id))
  assert.match(compatConfirm, /Compatibility import: attach plugin "alpha-plugin" to "Lab"/)
  assert.match(compatConfirm, /not same-runtime full sharing or isolated configuration/)
  assert.ok(app.editorNode(ALPHA.id))

  const gate = deferred()
  app.server.state.onPost = () => gate.promise
  const confirmBtn = app.button('confirm', { id: ALPHA.id })
  await app.startClick('confirm', { id: ALPHA.id })
  assert.equal(app.server.postCalls().length, 2)
  assert.equal(app.server.postCalls()[1].action, 'bind')
  assert.equal(app.button('confirm', { id: ALPHA.id }).props.disabled, true)
  assert.equal(app.button('submit-bind', { id: ALPHA.id }).props.disabled, true)
  assert.equal(app.button('refresh').props.disabled, true)
  assert.equal(app.button('test', { id: ALPHA.id }), undefined, 'non-MCP rows expose no connector test control')
  assert.equal(app.button('reconnect', { id: ALPHA.id }), undefined, 'non-MCP rows expose no reconnect control')
  assert.equal(app.host('div', 'data-rc-binding', 'lab'), undefined, 'no optimistic binding before server + GET')
  confirmBtn.props.onClick({ detail: 2 })
  assert.equal(app.server.postCalls().length, 2, 'in-flight confirmation is single-flight')
  gate.resolve({ ok: true, message: 'Compatibility import saved for Lab', needsReload: false })
  await app.settle()
  assert.deepEqual(app.server.postCalls()[1], { action: 'bind', id: ALPHA.id, targetId: 'lab', mode: 'shared', confirmed: true })
  assert.equal(Object.hasOwn(app.server.postCalls()[1], 'enabled'), false)
  assert.equal(Object.hasOwn(app.server.postCalls()[1], 'scopeConfig'), false)
  assert.deepEqual(app.server.trace(), ['GET', 'POST:bind', 'GET', 'GET', 'POST:bind', 'GET'])
  assert.match(nodeText(app.feedback('status')), /Compatibility import saved for Lab/)
  assert.ok(app.host('span', 'data-rc-role', 'degraded-warning'), 'compatibility import warning is surfaced after success')
  assert.match(nodeText(app.host('span', 'data-rc-role', 'degraded-warning')), /not same-runtime sharing or isolated configuration/)
  assert.equal(app.feedback('status').props['data-rc-needs-reload'], undefined)
  assert.equal(app.editorNode(ALPHA.id), undefined)
  assert.ok(app.host('div', 'data-rc-binding', 'lab'))
  assert.match(app.bindingText(ALPHA.id, 'lab'), /Compatibility import \(target allowlist\)/)
  assert.match(app.bindingText(ALPHA.id, 'lab'), /Not same-runtime/)
  assert.match(app.bindingText(ALPHA.id, 'lab'), /Active/)

  await app.click('edit-binding', { id: ALPHA.id, target: 'work' })
  const editTarget = app.host('select', 'data-rc-editor-target', ALPHA.id)
  assert.equal(editTarget.props.value, 'work')
  assert.equal(editTarget.props.disabled, true, 'edit keeps the binding target fixed')
  assert.equal(app.host('input', 'data-rc-mode-input', 'independent').props.checked, true)
  assert.match(nodeText(app.host('div', 'data-rc-impact', ALPHA.id)), /Saving an attachment enables it/)
  await app.click('submit-bind', { id: ALPHA.id })
  assert.deepEqual(app.server.postCalls()[2], { action: 'bind', id: ALPHA.id, targetId: 'work', mode: 'independent', confirmed: true })
  assert.equal(Object.hasOwn(app.server.postCalls()[2], 'enabled'), false)
  assert.match(app.bindingText(ALPHA.id, 'work'), /Enabled/)
  assert.match(app.bindingText(ALPHA.id, 'lab'), /Enabled/)
})

test('private resources explain why they cannot attach, then work after being shared', async t => {
  const priv = {
    id: 'work:plugin:secret', kind: 'plugin', name: 'secret-plugin', sourceId: 'work', version: '1.0.0',
    visibility: 'private', enabled: true, modes: ['scoped', 'independent'], status: 'available', bindings: [],
  }
  const app = await mount(t, { rows: [priv], spaces: SPACES, spaceId: 'work' })
  assert.equal(app.article(priv.id),undefined,'private resource is absent from public pool')
  await app.chooseView('all')
  assert.match(app.text(), /Current workspace: Work/)
  assert.match(app.rowText(priv.id), /Source: Work/)
  assert.equal(app.button('publish-to-pool', { id: priv.id }), undefined, 'private resources are not offered to the pool')
  assert.ok(app.button('visibility', { id: priv.id }))
  await app.click('open-bind', { id: priv.id })
  const privateTarget = app.host('select', 'data-rc-editor-target', priv.id)
  assert.equal(privateTarget.props.value, '', 'a work-owned row cannot use Work as its own target')
  assert.deepEqual(optionValues(privateTarget), [])
  const impact = nodeText(app.host('div', 'data-rc-impact', priv.id))
  assert.match(impact, /This resource is private\. Share it publicly before attaching\./)
  assert.equal(app.button('submit-bind', { id: priv.id }).props.disabled, true)
  await app.click('close-editor', { id: priv.id })

  await app.click('visibility', { id: priv.id })
  assert.match(nodeText(app.confirmNode(priv.id)), /Make "secret-plugin" public\?/)
  await app.click('confirm', { id: priv.id })
  assert.deepEqual(app.server.postCalls()[0], { action: 'visibility', id: priv.id, visibility: 'public', confirmed: true })
  assert.equal(app.rowRole(priv.id, 'visibility'), 'Public')
  assert.ok(app.button('publish-to-pool', { id: priv.id }), 'now public, the source row can be published to the pool')

  await app.setProps({spaceId:''})
  await app.click('open-bind', { id: priv.id })
  assert.deepEqual(optionValues(app.host('select','data-rc-editor-target',priv.id)),['lab'],'Hall excludes the source and unsupported Main plugin target')
  assert.equal(app.button('submit-bind', { id: priv.id }).props.disabled, false)
  assert.equal(app.host('input', 'data-rc-mode-input', 'independent').props.checked, true)
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.disabled, true)
  await app.click('submit-bind', { id: priv.id })
  assert.deepEqual(app.server.postCalls()[1], { action: 'bind', id: priv.id, targetId: 'lab', mode: 'independent', confirmed: true })
  assert.match(app.bindingText(priv.id, 'lab'), /Separate copy/)
  assert.match(app.bindingText(priv.id, 'lab'), /Enabled/)
  assert.match(app.bindingText(priv.id, 'lab'), /Active/)
})

test('hall attachment excludes the own source and unsupported plugin targets; published entries retain their identity', async t => {
  const app = await mount(t, { rows: [clone(ALPHA)], spaces: SPACES })
  assert.match(app.text(), /Hall view/)
  await app.click('open-bind', { id: ALPHA.id })
  const target = app.host('select', 'data-rc-editor-target', ALPHA.id)
  assert.equal(target.props.value, 'work', 'a Main-owned row cannot be attached back to Main')
  assert.deepEqual(optionValues(target), ['work', 'lab'])
  assert.equal(app.host('input', 'data-rc-mode-input', 'independent').props.checked, true)
  await app.chooseMode('shared')
  app.server.state.onPost = () => ({ ok: true, message: 'Attached to Main', needsReload: false })
  await app.click('submit-bind', { id: ALPHA.id })
  assert.equal(app.server.postCalls().length, 0, 'plugin whitelist compatibility needs its own confirmation')
  assert.match(nodeText(app.confirmNode(ALPHA.id)), /Compatibility import: attach plugin "alpha-plugin" to "Work"/)
  await app.click('confirm', { id: ALPHA.id })
  assert.deepEqual(app.server.postCalls()[0], { action: 'bind', id: ALPHA.id, targetId: 'work', mode: 'shared', confirmed: true })
  assert.match(app.bindingText(ALPHA.id, 'work'), /Compatibility import \(target allowlist\)/)
  assert.match(app.bindingText(ALPHA.id, 'work'), /Not same-runtime/)
  assert.match(app.bindingText(ALPHA.id, 'work'), /Active/)

  app.server.state.onPost = null
  await app.click('publish-to-pool', { id: ALPHA.id })
  assert.equal(app.server.postCalls().length, 1, 'pool publishing asks before registering')
  assert.match(nodeText(app.confirmNode(ALPHA.id)), /Publish "alpha-plugin" to the public pool\?/)
  assert.match(nodeText(app.confirmNode(ALPHA.id)), /nothing is installed automatically/)
  await app.click('confirm', { id: ALPHA.id })
  assert.deepEqual(app.server.postCalls()[1], { action: 'publish', id: ALPHA.id, confirmed: true })
  assert.match(nodeText(app.feedback('status')), /Published to the public pool\./)
  assert.deepEqual(app.rowIds(), [ALPHA.id, 'pool:plugin:alpha-plugin'])
  assert.match(app.rowText(ALPHA.id), /Source: Main/)
  assert.match(app.rowText('pool:plugin:alpha-plugin'), /Source: Public pool/)
  assert.match(app.rowText('pool:plugin:alpha-plugin'), /1\.0\.0/)
  assert.equal(app.rowRole('pool:plugin:alpha-plugin', 'visibility'), 'Public')
  assert.equal(app.button('publish-to-pool', { id: 'pool:plugin:alpha-plugin' }), undefined, 'pool rows are not republished')
  assert.equal(app.button('visibility', { id: 'pool:plugin:alpha-plugin' }).props.disabled, false)
  assert.equal(app.button('remove', { id: 'pool:plugin:alpha-plugin' }).props.disabled, false)
  assert.match(app.bindingText(ALPHA.id, 'work'), /Active/)

  await app.click('open-bind', { id: 'pool:plugin:alpha-plugin' })
  const poolTarget = app.host('select', 'data-rc-editor-target', 'pool:plugin:alpha-plugin')
  assert.equal(poolTarget.props.value, 'work', 'pool plugin must not target Main')
  assert.deepEqual(optionValues(poolTarget), ['work', 'lab'])
  await app.inputValue('select','data-rc-editor-target','pool:plugin:alpha-plugin','lab')
  await app.chooseMode('shared')
  app.server.state.onPost = () => ({ ok: true, message: 'Pool entry assigned to Lab', needsReload: true })
  await app.click('submit-bind', { id: 'pool:plugin:alpha-plugin' })
  await app.click('confirm', { id: 'pool:plugin:alpha-plugin' })
  assert.deepEqual(app.server.postCalls()[2], { action: 'bind', id: 'pool:plugin:alpha-plugin', targetId: 'lab', mode: 'shared', confirmed: true })
  assert.match(app.bindingText('pool:plugin:alpha-plugin', 'lab'), /Compatibility import \(target allowlist\)/)
  assert.match(app.bindingText('pool:plugin:alpha-plugin', 'lab'), /Not same-runtime/)
  assert.match(app.bindingText('pool:plugin:alpha-plugin', 'lab'), /Enabled/)
  assert.match(app.bindingText('pool:plugin:alpha-plugin', 'lab'), /Active/)
  assert.match(nodeText(app.feedback('status')), /Pool entry assigned to Lab/)
  assert.equal(app.feedback('status').props['data-rc-needs-reload'], 'true')
})

test('MCP binding actions: direct idle switches, scoped interruption and cancel; row sync only guides to the sync panel', async t => {
  const beta = {
    id: 'main:mcp:beta', kind: 'mcp', name: 'beta-mcp', sourceId: 'main', version: '2.0.0', visibility: 'public',
    enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available',
    bindings: [
      { spaceId: 'work', mode: 'scoped', enabled: true, status: 'active' },
      { spaceId: 'lab', mode: 'shared', enabled: true, status: 'active' },
    ],
  }
  const app = await mount(t, { rows: [beta], spaces: SPACES })
  assert.match(app.bindingText(beta.id, 'work'), /Active/)

  const busy = {ok:false,code:'mcp-in-flight',needsConfirmation:true,inFlight:2}
  app.server.state.onPost=body=>body.targetId==='work' && !body.interrupt ? busy : {ok:true}
  assert.match(nodeText(app.button('binding-enable',{id:beta.id,target:'work'})),/Disable for Work/)
  await app.click('binding-enable', { id: beta.id, target: 'work' })
  assert.deepEqual(app.server.postCalls()[0],{action:'enable',id:beta.id,targetId:'work',enabled:false})
  assert.ok(app.confirmNode(beta.id))
  assert.match(nodeText(app.confirmNode(beta.id)), /beta-mcp · Work · Disable now/)
  assert.match(nodeText(app.confirmNode(beta.id)), /interrupt 2 running call/)
  await app.click('cancel-confirm', { id: beta.id })
  assert.equal(app.confirmNode(beta.id), undefined)
  assert.equal(app.server.postCalls().length, 1)
  assert.match(app.bindingText(beta.id,'work'),/Active/)

  await app.click('binding-enable', { id: beta.id, target: 'work' })
  await app.click('confirm', { id: beta.id })
  assert.deepEqual(app.server.postCalls()[2], { action: 'enable', id: beta.id, targetId: 'work', enabled: false, interrupt: true })
  assert.deepEqual(app.server.trace(), ['GET', 'POST:enable','POST:enable','POST:enable','GET'])
  assert.match(app.bindingText(beta.id, 'work'), /Disabled/)
  assert.match(app.bindingText(beta.id, 'work'), /Paused/)

  app.server.state.onPost=null
  await app.click('binding-enable', { id: beta.id, target: 'work' })
  assert.equal(app.server.postCalls().length, 4)
  assert.deepEqual(app.server.postCalls()[3], { action: 'enable', id: beta.id, targetId: 'work', enabled: true })
  assert.match(app.bindingText(beta.id, 'work'), /Enabled/)
  assert.match(app.bindingText(beta.id, 'work'), /Active/)

  await app.click('binding-enable', { id: beta.id, target: 'lab' })
  assert.equal(app.confirmNode(beta.id),undefined,'idle local action needs no confirmation')
  assert.deepEqual(app.server.postCalls()[4], { action: 'enable', id: beta.id, targetId: 'lab', enabled: false })
  assert.match(app.bindingText(beta.id, 'lab'), /Paused/)

  const getsBeforeSync = app.server.gets().length
  await app.click('sync', { id: beta.id, target: 'work' })
  assert.equal(app.server.postCalls().length, 5, 'row sync must not post an unsupported action')
  assert.equal(app.server.gets().length, getsBeforeSync, 'guidance does not refetch')
  assert.equal(app.confirmNode(beta.id), undefined, 'row sync is guidance, not a confirmation')
  assert.ok(app.feedback('status'))
  assert.match(nodeText(app.feedback('status')), /beta-mcp/)
  assert.match(nodeText(app.feedback('status')), /Configuration sync panel on this page/)
  assert.match(nodeText(app.feedback('status')), /never submit overwrites/)
  assert.equal(app.server.postCalls().some(body => body.action === 'sync'), false)

  app.server.state.onPost=body=>body.interrupt ? {ok:true} : busy
  assert.match(nodeText(app.button('unbind',{id:beta.id,target:'work'})),/Detach only Work/)
  await app.click('unbind', { id: beta.id, target: 'work' })
  assert.equal(app.server.postCalls().length,6)
  assert.match(nodeText(app.confirmNode(beta.id)), /beta-mcp · Work · Detach only/)
  assert.match(nodeText(app.confirmNode(beta.id)), /without replay/)
  await app.click('cancel-confirm', { id: beta.id })
  assert.equal(app.server.postCalls().length,6)
  assert.match(app.bindingText(beta.id,'work'),/Active/)

  await app.click('unbind', { id: beta.id, target: 'work' })
  await app.click('confirm', { id: beta.id })
  assert.deepEqual(app.server.postCalls()[7], { action: 'unbind', id: beta.id, targetId: 'work',mode:'scoped',interrupt:true })
  assert.equal(app.host('div', 'data-rc-binding', 'work'), undefined)
  assert.ok(app.host('div', 'data-rc-binding', 'lab'))
  assert.match(app.rowText(beta.id), /Attached instances/)
  assert.ok(app.host('span', 'data-rc-role', 'binding-mode'))
})

test('MCP stop retains Main and workspace attachments; deletion requires authority, origin and current revision',async t=>{
  const id='pool:mcp:library', originId='main:mcp:records'
  const row={id,kind:'mcp',name:'library',sourceId:'pool',visibility:'public',enabled:true,status:'available',modes:['shared','independent'],
    mcpControl:{originId,sourceId:'main',revision:'rev-a',canStop:true,canDelete:false},
    bindings:[{spaceId:'main',mode:'shared',enabled:true,status:'active'},{spaceId:'work',mode:'shared',enabled:true,status:'active'},
      {spaceId:'lab',mode:'independent',enabled:true,status:'active'}]}
  const app=await mount(t,{rows:[row],spaces:SPACES})
  const del=()=>app.button('remove-all',{id})
  assert.equal(del().props.disabled,true)
  assert.match(del().props.title,/Permission to delete the original connector is missing/)
  assert.match(nodeText(del()),/delete original connector in Main/)
  assert.equal(app.server.postCalls().length,0)
  await app.click('row-enable',{id})
  assert.deepEqual(app.server.postCalls(),[{action:'enable',id,enabled:false}])
  assert.equal(app.confirmNode(id),undefined)
  for(const target of ['main','work']) assert.match(app.bindingText(id,target),/Offline/)
  assert.match(app.bindingText(id,'lab'),/Active/)
  await app.click('row-enable',{id})
  for(const target of ['main','work']) assert.match(app.bindingText(id,target),/Paused/)
  app.server.state.rows[0].mcpControl.canDelete=true
  await app.click('refresh')
  app.server.state.onPost=body=>body.interrupt ? {ok:true} : {ok:false,code:'mcp-in-flight',needsConfirmation:true,inFlight:1}
  const expected={action:'remove-all',id,originId,revision:'rev-a'}
  await app.click('remove-all',{id})
  assert.deepEqual(app.server.postCalls().at(-1),expected)
  assert.match(nodeText(app.confirmNode(id)),/entire shared service.*delete original connector in Main.*interrupt 1 running call/)
  await app.click('cancel-confirm',{id})
  assert.equal(app.server.postCalls().length,3);assert.ok(app.article(id))
  await app.click('remove-all',{id});await app.click('confirm',{id})
  assert.deepEqual(app.server.postCalls().at(-1),{...expected,interrupt:true})
  assert.equal(app.article(id),undefined)
})

test('pool rows: visibility, pause-bindings enablement, unbind before removal and no config sync', async t => {
  const app = await mount(t, { rows: [clone(POOL_GAMMA)], spaces: SPACES })
  await app.chooseView('all')
  assert.equal(app.button('visibility', { id: POOL_GAMMA.id }).props.disabled, false)
  assert.equal(app.button('sync', { id: POOL_GAMMA.id, target: 'work' }), undefined, 'a pool entry has no upstream source config to sync')
  assert.equal(app.button('remove', { id: POOL_GAMMA.id }).props.disabled, true)
  assert.match(app.button('remove', { id: POOL_GAMMA.id }).props.title, /Unbind all attachments first/)
  assert.match(app.bindingText(POOL_GAMMA.id, 'work'), /Active/)

  await app.click('visibility', { id: POOL_GAMMA.id })
  assert.match(nodeText(app.confirmNode(POOL_GAMMA.id)), /Make "gamma-plugin" private\?/)
  assert.match(nodeText(app.confirmNode(POOL_GAMMA.id)), /public pool/)
  await app.click('cancel-confirm', { id: POOL_GAMMA.id })
  assert.equal(app.server.postCalls().length, 0)
  await app.click('visibility', { id: POOL_GAMMA.id })
  await app.click('confirm', { id: POOL_GAMMA.id })
  assert.deepEqual(app.server.postCalls()[0], { action: 'visibility', id: POOL_GAMMA.id, visibility: 'private', confirmed: true })
  assert.equal(app.rowRole(POOL_GAMMA.id, 'visibility'), 'Private')
  assert.match(nodeText(app.feedback('status')), /Visibility updated\./)

  await app.click('row-enable', { id: POOL_GAMMA.id })
  assert.equal(app.server.postCalls().length, 1)
  assert.match(nodeText(app.confirmNode(POOL_GAMMA.id)), /Disable "gamma-plugin"\? Shared attachments pause; independent copies stay unchanged/)
  await app.click('confirm', { id: POOL_GAMMA.id })
  assert.deepEqual(app.server.postCalls()[1], { action: 'enable', id: POOL_GAMMA.id, enabled: false, confirmed: true })
  assert.equal(app.rowRole(POOL_GAMMA.id, 'enabled'), 'Disabled')
  assert.equal(app.rowRole(POOL_GAMMA.id, 'status'), 'Offline')
  assert.match(app.bindingText(POOL_GAMMA.id, 'work'), /Disabled/)
  assert.match(app.bindingText(POOL_GAMMA.id, 'work'), /Offline/)

  await app.click('row-enable', { id: POOL_GAMMA.id })
  assert.deepEqual(app.server.postCalls()[2], { action: 'enable', id: POOL_GAMMA.id, enabled: true })
  assert.equal(Object.hasOwn(app.server.postCalls()[2], 'confirmed'), false)
  assert.equal(app.rowRole(POOL_GAMMA.id, 'enabled'), 'Enabled')
  assert.equal(app.rowRole(POOL_GAMMA.id, 'status'), 'Available')
  assert.match(app.bindingText(POOL_GAMMA.id, 'work'), /Disabled/, 'paused bindings stay paused until enabled explicitly')
  assert.match(app.bindingText(POOL_GAMMA.id, 'work'), /Paused/)
  assert.equal(app.button('remove', { id: POOL_GAMMA.id }).props.disabled, true)

  await app.click('unbind', { id: POOL_GAMMA.id, target: 'work' })
  assert.match(nodeText(app.confirmNode(POOL_GAMMA.id)), /Disconnect "gamma-plugin" from "Work"/)
  await app.click('confirm', { id: POOL_GAMMA.id })
  assert.deepEqual(app.server.postCalls()[3], { action: 'unbind', id: POOL_GAMMA.id, targetId: 'work', confirmed: true })
  assert.equal(app.host('div', 'data-rc-binding', 'work'), undefined)
  assert.match(app.text(), /Not attached to any instance\./)
  assert.equal(app.button('remove', { id: POOL_GAMMA.id }).props.disabled, false)

  await app.click('remove', { id: POOL_GAMMA.id })
  assert.match(nodeText(app.confirmNode(POOL_GAMMA.id)), /Remove standalone pool entry "gamma-plugin"\?/)
  assert.match(nodeText(app.confirmNode(POOL_GAMMA.id)), /nothing in source workspaces is uninstalled/)
  await app.click('confirm', { id: POOL_GAMMA.id })
  assert.deepEqual(app.server.postCalls()[4], { action: 'remove', id: POOL_GAMMA.id, confirmed: true })
  assert.deepEqual(app.rowIds(), [])
  assert.match(app.text(), /No resources are registered in the Resource Center yet/)
  assert.match(nodeText(app.feedback('status')), /Removed from the public pool\./)
  assert.deepEqual(app.server.trace().slice(-3), ['GET', 'POST:remove', 'GET'])
})

test('test and reconnect post directly; failures stay local and pending actions are single-flight', async t => {
  const eps = {
    id: 'main:mcp:eps', kind: 'mcp', name: 'eps-mcp', sourceId: 'main', version: '1.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'independent'], status: 'available', bindings: [],
  }
  const app = await mount(t, { rows: [eps], spaces: SPACES })
  app.server.state.onPost = () => ({ ok: false, error: 'Source protected by policy' })
  await app.click('test', { id: eps.id })
  assert.deepEqual(app.server.postCalls()[0], { action: 'test', id: eps.id })
  assert.equal(app.server.gets().length, 1)
  assert.ok(app.feedback('error'))
  assert.match(nodeText(app.feedback('error')), /Source protected by policy/)
  assert.equal(app.rowRole(eps.id, 'status'), 'Available')

  app.server.state.onPost = () => ({ ok: true, message: 'Reconnect scheduled', needsReload: true })
  await app.click('reconnect', { id: eps.id })
  assert.deepEqual(app.server.postCalls()[1], { action: 'reconnect', id: eps.id })
  assert.equal(app.server.gets().length, 2)
  assert.match(nodeText(app.feedback('status')), /Reconnect scheduled/)
  assert.doesNotMatch(nodeText(app.feedback('status')), /reload/i)
  assert.equal(app.feedback('status').props['data-rc-needs-reload'], 'true')

  app.server.state.onPost = () => ({ ok: true })
  await app.click('test', { id: eps.id })
  assert.deepEqual(app.server.postCalls()[2], { action: 'test', id: eps.id })
  assert.match(nodeText(app.feedback('status')), /Test request submitted\./)
  assert.equal(app.feedback('status').props['data-rc-needs-reload'], undefined)
  assert.equal(app.server.gets().length, 3)

  app.server.state.onPost = () => { throw new Error('socket offline') }
  await app.click('test', { id: eps.id })
  assert.ok(app.feedback('error'))
  assert.match(nodeText(app.feedback('error')), /socket offline/)
  assert.equal(app.server.gets().length, 3, 'failed POST does not trigger a reload')
  assert.equal(app.button('test', { id: eps.id }).props.disabled, false)

  const gate = deferred()
  app.server.state.onPost = () => gate.promise
  const pendingNode = app.button('test', { id: eps.id })
  assert.equal(pendingNode.props.disabled, false)
  await act(async () => {
    pendingNode.props.onClick({ detail: 1 })
    pendingNode.props.onClick({ detail: 1 })
  })
  assert.equal(app.server.postCalls().length, 5, 'double click while pending sends one POST')
  assert.equal(app.button('test', { id: eps.id }).props.disabled, true)
  assert.equal(app.button('refresh').props.disabled, true)
  assert.equal(app.button('open-add').props.disabled, true)
  assert.equal(app.rowRole(eps.id, 'status'), 'Available', 'row data is not optimistically rewritten')
  gate.resolve({ ok: true, message: 'Probe finished' })
  await app.settle()
  assert.match(nodeText(app.feedback('status')), /Probe finished/)
  assert.equal(app.server.gets().length, 4)
  assert.equal(app.server.postCalls().length, 5)
  assert.equal(app.button('test', { id: eps.id }).props.disabled, false)
  assert.equal(app.button('refresh').props.disabled, false)
})

test('standalone MCP publishing validates real config, explicit unsupported-field acknowledgement, public confirmation, draft retention and reset', async t => {
  const app = await mount(t, { rows: [], spaces: SPACES })
  await app.click('open-add')
  assert.ok(app.host('section', 'data-rc-add-form', true))
  assert.equal(app.host('select', 'data-rc-add', 'transport').props.value, 'stdio')
  assert.equal(app.host('select', 'data-rc-add', 'visibility').props.value, 'private')
  assert.equal(app.host('select', 'data-rc-add', 'kind'), undefined, 'no free-form kind placeholder creation')
  assert.ok(app.host('input', 'data-rc-add', 'command'))
  assert.ok(app.host('textarea', 'data-rc-add', 'args'))
  assert.equal(app.host('input', 'data-rc-add', 'url'), undefined)
  assert.match(nodeText(app.host('p', 'data-rc-add-note', 'other-kinds')), /cannot be created from a name here/)
  assert.match(nodeText(app.host('section', 'data-rc-add-form', true)), /env, headers, accounts and credentials are not supported/)

  await app.click('add-submit')
  assert.equal(app.server.postCalls().length, 0)
  assert.match(nodeText(app.host('p', 'data-rc-add-error', true)), /Enter a resource name\./)
  assert.equal(app.host('input', 'data-rc-add', 'name').props['aria-invalid'], true)

  await app.inputValue('input', 'data-rc-add', 'name', 'My MCP')
  await app.click('add-submit')
  assert.equal(app.server.postCalls().length,0)
  assert.match(nodeText(app.host('p','data-rc-add-error',true)),/letters, digits/)
  await app.inputValue('input','data-rc-add','name','My-MCP')
  await app.click('add-submit')
  assert.equal(app.server.postCalls().length, 0)
  assert.match(nodeText(app.host('p', 'data-rc-add-error', true)), /Enter a version\./)
  assert.equal(app.host('input', 'data-rc-add', 'version').props['aria-invalid'], true)

  await app.inputValue('input', 'data-rc-add', 'version', '1.2.0')
  await app.inputValue('input', 'data-rc-add', 'description', 'Notes for the pool')
  await app.click('add-submit')
  assert.equal(app.server.postCalls().length, 0)
  assert.match(nodeText(app.host('p', 'data-rc-add-error', true)), /Enter the startup command\./)
  assert.equal(app.host('input', 'data-rc-add', 'command').props['aria-invalid'], true)

  await app.inputValue('input', 'data-rc-add', 'command', 'node')
  await app.click('add-submit')
  assert.equal(app.server.postCalls().length, 0, 'explicit unsupported-field acknowledgement is required')
  assert.match(nodeText(app.host('p', 'data-rc-add-error', true)), /Confirm first: env, headers, accounts and credentials are not supported/)
  assert.equal(app.host('input', 'data-rc-add', 'ack').props['aria-invalid'], true)

  await app.inputValue('textarea', 'data-rc-add', 'args', 'server.js\n  --stdio  \n\n')
  await app.inputValue('input', 'data-rc-add', 'ack', true)
  await app.click('add-submit')
  assert.deepEqual(app.server.postCalls()[0], {
    action: 'publish',
    resource: {
      kind: 'mcp', name: 'My-MCP', version: '1.2.0', visibility: 'private',
      mcpConfig: { command: 'node', args: ['server.js', '--stdio'] },
      description: 'Notes for the pool',
    },
    confirmed:true,
  })
  assert.equal(app.server.postCalls()[0].confirmed,true,'explicit acknowledgement reaches the credential-free definition guard')
  assert.equal(app.host('section', 'data-rc-add-form', true), undefined)
  assert.match(nodeText(app.feedback('status')), /MCP server added to the Resource Center\./)
  assert.deepEqual(app.rowIds(),[],'private item not visible in default public pool')
  await app.chooseView('all')
  assert.deepEqual(app.rowIds(), ['pool:mcp:My-MCP'])
  assert.equal(app.rowRole('pool:mcp:My-MCP', 'visibility'), 'Private')
  assert.match(app.rowText('pool:mcp:My-MCP'), /Source: Public pool/)
  assert.match(app.rowText('pool:mcp:My-MCP'), /Available/)
  await app.chooseView('pool')
  assert.deepEqual(app.rowIds(), [], 'private standalone entries stay out of the public pool view')
  assert.match(app.text(), /The public pool has no shared resources yet/)
  await app.chooseView('all')

  await app.click('open-add')
  assert.equal(app.host('input', 'data-rc-add', 'name').props.value, '')
  assert.equal(app.host('select', 'data-rc-add', 'transport').props.value, 'stdio')
  assert.equal(app.host('input', 'data-rc-add', 'ack').props.checked, false)
  await app.inputValue('select', 'data-rc-add', 'transport', 'url')
  assert.equal(app.host('input', 'data-rc-add', 'command'), undefined)
  assert.ok(app.host('input', 'data-rc-add', 'url'))
  await app.inputValue('input', 'data-rc-add', 'name', 'Public-One')
  await app.inputValue('input', 'data-rc-add', 'version', '3.0.0')
  await app.inputValue('input', 'data-rc-add', 'url', 'ftp://not-http')
  await app.inputValue('input', 'data-rc-add', 'ack', true)
  await app.click('add-submit')
  assert.equal(app.server.postCalls().length, 1)
  assert.match(nodeText(app.host('p', 'data-rc-add-error', true)), /Enter a valid HTTP\(S\) URL/)
  await app.inputValue('input', 'data-rc-add', 'url', 'https://example.com/mcp')
  await app.inputValue('select', 'data-rc-add', 'visibility', 'public')
  await app.click('add-submit')
  assert.equal(app.server.postCalls().length, 1, 'public publish waits for confirmation')
  assert.ok(app.confirmNode('add'))
  assert.match(nodeText(app.confirmNode('add')), /Publish standalone MCP server "Public-One v3\.0\.0" \(URL\)/)
  assert.match(nodeText(app.confirmNode('add')), /Only command\/args or url are supported; env, headers, accounts and credentials are not\./)
  await app.inputValue('input', 'data-rc-add', 'name', 'Public-Two')
  assert.equal(app.confirmNode('add'), undefined, 'changing the draft voids consent')
  await app.click('add-submit')
  assert.match(nodeText(app.confirmNode('add')), /"Public-Two v3\.0\.0"/)
  await app.click('confirm', { id: 'add' })
  assert.deepEqual(app.server.postCalls()[1], {
    action: 'publish',
    resource: { kind: 'mcp', name: 'Public-Two', version: '3.0.0', visibility: 'public', mcpConfig: { url: 'https://example.com/mcp' } },
    confirmed: true,
  })
  assert.equal(app.host('section', 'data-rc-add-form', true), undefined)
  assert.ok(app.host('article', 'data-rc-row', 'pool:mcp:Public-Two'))
  await app.chooseView('pool')
  assert.deepEqual(app.rowIds(), ['pool:mcp:Public-Two'])
  await app.chooseView('all')

  await app.click('open-add')
  assert.equal(app.host('select', 'data-rc-add', 'transport').props.value, 'stdio')
  await app.inputValue('input', 'data-rc-add', 'name', 'flaky-mcp')
  await app.inputValue('input', 'data-rc-add', 'version', '0.1.0')
  await app.inputValue('input', 'data-rc-add', 'command', 'npx')
  await app.inputValue('textarea', 'data-rc-add', 'args', 'flaky-server')
  await app.inputValue('input', 'data-rc-add', 'ack', true)
  const getsBeforeFail = app.server.gets().length
  app.server.state.onPost = () => ({ ok: false, error: 'Duplicate entry' })
  await app.click('add-submit')
  assert.equal(app.server.postCalls().length, 3)
  assert.equal(app.server.gets().length, getsBeforeFail, 'failed publish does not reload')
  assert.match(nodeText(app.feedback('error')), /Duplicate entry/)
  assert.ok(app.host('section', 'data-rc-add-form', true), 'form stays open after failure')
  assert.equal(app.host('input', 'data-rc-add', 'name').props.value, 'flaky-mcp')
  assert.equal(app.host('input', 'data-rc-add', 'version').props.value, '0.1.0')
  assert.equal(app.host('input', 'data-rc-add', 'command').props.value, 'npx')
  assert.equal(app.host('textarea', 'data-rc-add', 'args').props.value, 'flaky-server')
  assert.equal(app.host('input', 'data-rc-add', 'ack').props.checked, true)

  app.server.state.onPost = () => ({ ok: true, message: 'MCP server added after retry' })
  await app.click('add-submit')
  assert.deepEqual(app.server.postCalls()[3], {
    action: 'publish',
    resource: { kind: 'mcp', name: 'flaky-mcp', version: '0.1.0', visibility: 'private', mcpConfig: { command: 'npx', args: ['flaky-server'] } },
    confirmed:true,
  })
  assert.equal(app.host('section', 'data-rc-add-form', true), undefined)
  assert.match(nodeText(app.feedback('status')), /MCP server added after retry/)
  assert.ok(app.host('article', 'data-rc-row', 'pool:mcp:flaky-mcp'))
})

test('MCP scopedProtocol is explicit opt-in, defaults off, changes payload and resets; rejection stays local', async t => {
  const app = await mount(t, { rows: [], spaces: SPACES })
  await app.click('open-add')
  assert.ok(app.host('input', 'data-rc-add', 'scopedProtocol'))
  assert.equal(app.host('input', 'data-rc-add', 'scopedProtocol').props.checked, false, 'scopedProtocol defaults off')
  assert.match(nodeText(app.host('section', 'data-rc-add-form', true)), /declares dsh\/instance-scope protocol version 1/)

  await app.inputValue('input', 'data-rc-add', 'name', 'Plain-MCP')
  await app.inputValue('input', 'data-rc-add', 'version', '1.0.0')
  await app.inputValue('input', 'data-rc-add', 'command', 'node')
  await app.inputValue('textarea', 'data-rc-add', 'args', 'plain.js')
  await app.inputValue('input', 'data-rc-add', 'ack', true)
  await app.click('add-submit')
  assert.equal(app.server.postCalls().length, 1)
  assert.equal(app.server.postCalls()[0].resource.name, 'Plain-MCP')
  assert.equal(Object.hasOwn(app.server.postCalls()[0].resource, 'scopedProtocol'), false, 'ordinary MCP payload is unchanged')

  await app.chooseView('all')
  const plainId = 'pool:mcp:Plain-MCP'
  await app.click('open-bind', { id: plainId })
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.disabled, true, 'unmarked MCP does not gain scoped')
  assert.equal(app.host('textarea', 'data-rc-scope-config', plainId), undefined)
  await app.click('close-editor', { id: plainId })

  await app.click('open-add')
  assert.equal(app.host('input', 'data-rc-add', 'scopedProtocol').props.checked, false, 'draft resets opt-in after success')
  await app.inputValue('input', 'data-rc-add', 'name', 'Scoped-MCP')
  await app.inputValue('input', 'data-rc-add', 'version', '1.0.0')
  await app.inputValue('input', 'data-rc-add', 'command', 'node')
  await app.inputValue('input', 'data-rc-add', 'ack', true)
  await app.inputValue('input', 'data-rc-add', 'scopedProtocol', true)
  assert.equal(app.host('input', 'data-rc-add', 'scopedProtocol').props.checked, true)
  await app.inputValue('select', 'data-rc-add', 'visibility', 'public')
  await app.click('add-submit')
  assert.equal(app.server.postCalls().length, 1, 'public publish waits for confirmation')
  assert.ok(app.confirmNode('add'))
  assert.match(nodeText(app.confirmNode('add')), /Scoped same-runtime sharing was requested/)
  assert.match(nodeText(app.confirmNode('add')), /real connection probe to verify the server declaration/)
  await app.inputValue('input', 'data-rc-add', 'scopedProtocol', false)
  assert.equal(app.confirmNode('add'), undefined, 'changing scopedProtocol voids confirmation')
  await app.inputValue('input', 'data-rc-add', 'scopedProtocol', true)
  await app.click('add-submit')
  assert.ok(app.confirmNode('add'))

  app.server.state.onPost = () => ({ ok: false, error: 'SCOPED_PROTOCOL_UNVERIFIED: server declaration missing' })
  await app.click('confirm', { id: 'add' })
  assert.equal(app.server.postCalls().length, 2)
  assert.equal(app.server.postCalls()[1].resource.scopedProtocol, true)
  assert.match(nodeText(app.feedback('error')), /SCOPED_PROTOCOL_UNVERIFIED/)
  assert.ok(app.host('section', 'data-rc-add-form', true), 'rejected scoped publish keeps the draft visible')
  assert.equal(app.host('input', 'data-rc-add', 'scopedProtocol').props.checked, true)

  app.server.state.onPost = null
  await app.click('add-submit')
  await app.click('confirm', { id: 'add' })
  assert.equal(app.server.postCalls().length, 3)
  assert.equal(app.server.postCalls()[2].resource.name, 'Scoped-MCP')
  assert.equal(app.server.postCalls()[2].resource.scopedProtocol, true)
  assert.equal(app.server.postCalls()[2].resource.visibility, 'public')

  const scopedId = 'pool:mcp:Scoped-MCP'
  assert.ok(app.article(scopedId))
  await app.click('open-add')
  assert.equal(app.host('input', 'data-rc-add', 'scopedProtocol').props.checked, false)
  await app.click('add-cancel')
  await app.click('open-bind', { id: scopedId })
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.disabled, false)
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.checked, true)
  assert.ok(app.host('textarea', 'data-rc-scope-config', scopedId))
})

test('same-name sources stay separate; spaces view toggles whole sources through source + sourceId + enabled', async t => {
  const rows = [
    { id: 'main:mcp:common', kind: 'mcp', name: 'common', sourceId: 'main', version: '1.0.0', visibility: 'public', enabled: true, modes: ['shared', 'scoped'], status: 'available', bindings: [{ spaceId: 'work', mode: 'scoped', enabled: true, status: 'active' }] },
    { id: 'work:mcp:common', kind: 'mcp', name: 'common', sourceId: 'work', version: '1.2.0', visibility: 'public', enabled: true, modes: ['shared', 'scoped'], status: 'available', bindings: [] },
    { id: 'pool:mcp:common', kind: 'mcp', name: 'common', sourceId: 'pool', version: '1.3.0', visibility: 'public', enabled: true, modes: ['shared'], status: 'available', bindings: [] },
  ]
  const app = await mount(t, { rows, spaces: SPACES })
  assert.deepEqual(app.rowIds(), ['main:mcp:common', 'work:mcp:common', 'pool:mcp:common'])
  assert.equal(app.article('main:mcp:common').props['data-rc-source'], 'main')
  assert.equal(app.article('work:mcp:common').props['data-rc-source'], 'work')
  assert.equal(app.article('pool:mcp:common').props['data-rc-source'], 'pool')
  assert.match(app.rowText('main:mcp:common'), /Source: Main/)
  assert.match(app.rowText('work:mcp:common'), /Source: Work/)
  assert.match(app.rowText('pool:mcp:common'), /Source: Public pool/)
  assert.match(app.rowText('main:mcp:common'), /1\.0\.0/)
  assert.match(app.rowText('work:mcp:common'), /1\.2\.0/)
  assert.match(app.rowText('pool:mcp:common'), /1\.3\.0/)
  assert.ok(app.button('publish-to-pool', { id: 'main:mcp:common' }))
  assert.equal(app.button('visibility', { id: 'main:mcp:common' }), undefined)
  assert.equal(app.button('source-toggle'), undefined, 'source controls live in the instance view groups')

  await app.inputValue('select', 'data-rc-filter', 'source', 'work')
  assert.deepEqual(app.rowIds(), ['work:mcp:common'])
  await app.inputValue('input', 'data-rc-search', true, 'common')
  assert.deepEqual(app.rowIds(), ['work:mcp:common'])
  await app.click('clear-filters')
  assert.equal(app.rowIds().length, 3)

  await app.chooseView('spaces')
  assert.deepEqual(app.rowIds(), ['main:mcp:common', 'work:mcp:common'])
  assert.ok(app.button('source-toggle', { source: 'main', enabled: false }))
  assert.ok(app.button('source-toggle', { source: 'work', enabled: false }))
  await app.click('source-toggle', { source: 'work', enabled: false })
  assert.equal(app.server.postCalls().length, 0)
  assert.ok(app.confirmNode('source:work'))
  assert.match(nodeText(app.confirmNode('source:work')), /Disable source "Work"\?/)
  assert.match(nodeText(app.confirmNode('source:work')), /Nothing is uninstalled, deleted or rewritten\./)
  await app.click('cancel-confirm', { id: 'source:work' })
  assert.equal(app.confirmNode('source:work'), undefined)
  assert.equal(app.server.postCalls().length, 0)

  await app.click('source-toggle', { source: 'work', enabled: false })
  await app.click('confirm', { id: 'source:work' })
  assert.deepEqual(app.server.postCalls()[0], { action: 'source', sourceId: 'work', enabled: false, confirmed: true })
  assert.equal(Object.hasOwn(app.server.postCalls()[0], 'id'), false, 'whole-source toggles do not send a row id')
  assert.equal(app.rowRole('work:mcp:common', 'enabled'), 'Disabled')
  assert.equal(app.rowRole('work:mcp:common', 'status'), 'Offline')
  assert.ok(app.button('source-toggle', { source: 'work', enabled: true }), 'all rows of the source are now disabled')
  assert.equal(app.button('source-toggle', { source: 'main', enabled: false }).props.disabled, false)

  await app.click('source-toggle', { source: 'work', enabled: true })
  assert.deepEqual(app.server.postCalls()[1], { action: 'source', sourceId: 'work', enabled: true })
  assert.equal(Object.hasOwn(app.server.postCalls()[1], 'confirmed'), false)
  assert.equal(app.rowRole('work:mcp:common', 'enabled'), 'Enabled')
  assert.equal(app.rowRole('work:mcp:common', 'status'), 'Available')
  assert.ok(app.button('source-toggle', { source: 'work', enabled: false }))
  assert.deepEqual(app.server.trace().slice(0, 5), ['GET', 'POST:source', 'GET', 'POST:source', 'GET'])
})

test('load failures and invalid responses are recoverable; stale rows stay visible with an error; late reads after unmount are ignored', async t => {
  const lone = {
    id: 'main:plugin:lone', kind: 'plugin', name: 'lone-plugin', sourceId: 'main', version: '1.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'scoped'], status: 'available', bindings: [],
  }
  const server = makeServer([lone], SPACES)
  let read = 0
  server.state.onGet = () => {
    read++
    if (read === 1) return { ok: false, error: 'Catalog is locked' }
    if (read === 2) return { ok: true, rows: 'broken' }
    if (read === 4) throw new Error('network offline')
    return { ok: true, rows: clone(server.state.rows), spaces: clone(server.state.spaces) }
  }
  const app = await mount(t, { server })
  assert.match(nodeText(app.host('div', 'data-rc-load-error', true)), /Catalog is locked/)
  assert.equal(nodeText(app.button('refresh')), 'Refresh')
  assert.deepEqual(app.rowIds(), [])
  assert.ok(!app.host('div', 'data-rc-loading', true), 'failed read is no longer loading')

  await app.click('refresh')
  assert.match(nodeText(app.host('div', 'data-rc-load-error', true)), /resource list response was invalid/)
  assert.deepEqual(app.rowIds(), [])

  await app.click('refresh')
  assert.equal(app.host('div', 'data-rc-load-error', true), undefined)
  assert.deepEqual(app.rowIds(), [lone.id])
  assert.equal(server.gets().length, 3)

  await app.click('refresh')
  assert.match(nodeText(app.host('div', 'data-rc-load-error', true)), /network offline/)
  assert.deepEqual(app.rowIds(), [lone.id], 'last confirmed rows remain visible with an explicit error')
  assert.equal(server.gets().length, 4)

  server.state.onGet = null
  await app.click('refresh')
  assert.equal(app.host('div', 'data-rc-load-error', true), undefined)
  assert.deepEqual(app.rowIds(), [lone.id])
  assert.equal(server.gets().length, 5)

  const gate = deferred()
  const pendingServer = makeServer([], SPACES)
  pendingServer.state.onGet = () => gate.promise
  const pending = await mount(t, { server: pendingServer })
  assert.ok(pending.host('div', 'data-rc-loading', true))
  assert.match(pending.text(), /Loading the Resource Center/)
  await pending.unmount()
  gate.resolve({ ok: true, rows: [lone], spaces: SPACES })
  await new Promise(resolve => setTimeout(resolve, 10))
})

test('fragment is classic script only: no imports/exports, no globals, no host APIs and no top-level variables', () => {
  assert.doesNotMatch(SOURCE, /^(?:import|export)[ \t]/m)
  const names=Array.from(tokenizer(SOURCE,{ecmaVersion:'latest'})).filter(t=>t.type.label==='name').map(t=>t.value)
  for (const name of ['window','document','globalThis','process','require','fetch','localStorage','sessionStorage']) assert.ok(!names.includes(name),`unexpected host API identifier ${name}`)
  assert.doesNotMatch(SOURCE, /^(?:var|let|const)[ \t]/m, 'the fragment only declares factory-scoped functions')
  const before = new Set(Object.keys(globalThis))
  const Panel = buildPanel({ lang: 'zh' })
  assert.equal(typeof Panel, 'function')
  assert.deepEqual(Object.keys(globalThis).filter(key => !before.has(key)), [], 'evaluating the fragment must not define globals')
})
