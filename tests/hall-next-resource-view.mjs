// Offline React interaction tests for the Resource Center "resource view" work:
// live connector facts, pool release history and queued switches,
// migration preview from existing attachments, honest per-kind tiers and
// hall-only resource mutations. The fragment is evaluated exactly as the
// client factory will inline it: React, h and roleText in scope, no globals.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { act, create } from 'react-test-renderer'

const h = React.createElement
const client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const SOURCE = client.slice(client.indexOf('function ResourceCenterPanel(props)'),client.indexOf('/* Legacy explicit shared-plugin migration panel'))
const HAN = /\p{Script=Han}/u
const ROUTE = '/resource-center'
const SPACES = [{ id: 'work', name: 'Work' }, { id: 'lab', name: 'Lab' }]

function clone(value) { return JSON.parse(JSON.stringify(value)) }
function nodeText(node) {
  if (typeof node === 'string') return node
  if (!node || !node.children) return ''
  return node.children.map(nodeText).join(' ')
}
function buildPanel(langRef) {
  const factory = new Function('React', 'h', 'roleText', SOURCE + '\nreturn ResourceCenterPanel;')
  return factory(React, h, (zh, en) => langRef.lang === 'en' ? en : zh)
}

function syncRowStatus(row) {
  row.enabled = row.enabled === true
  row.status = row.enabled ? 'available' : 'offline'
  for (const binding of row.bindings || []) {
    const on = binding.enabled === true
    binding.enabled = on
    binding.status = binding.mode === 'independent' ? (on ? 'active' : 'paused') : on ? (row.enabled ? 'active' : 'offline') : (row.enabled ? 'paused' : 'offline')
  }
}

// Deterministic test double for the resource-center routes this file exercises.
// It never touches a real profile, process or network.
function makeServer(initialRows, spaces, connectors) {
  const state = {
    rows: clone(initialRows || []), spaces: clone(spaces || []), connectors: clone(connectors || []),
    scopeConfigs: {},
    onGet: null, onPost: null,
  }
  const calls = []

  function mutate(body) {
    const target = state.rows.find(r => String(r.id) === String(body.id))
    if (!target) return { ok: false, error: 'Resource not found' }
    if (body.action === 'cancelUpdate') {
      if (!target.pending) return { ok: false, error: 'No pending version update' }
      delete target.pending
      return { ok: true, action: 'cancelUpdate', id: target.id, cancelled: true }
    }
    if (body.action === 'restoreVersion') {
      const rec = (target.versions || []).find(v => v.archiveId === body.archiveId)
      if (!rec) return { ok: false, error: 'Archived release not found' }
      target.pending = {
        kind: 'restore', fromVersion: target.version, version: rec.version,
        requestedAt: 1766500001000, archiveId: rec.archiveId,
      }
      return { ok: true, action: 'restoreVersion', id: target.id, deferred: true }
    }
    if (body.action === 'deleteVersion') {
      const list = target.versions || []
      const index = list.findIndex(v => v.archiveId === body.archiveId)
      if (index < 0) return { ok: false, error: 'Archived release not found' }
      list.splice(index, 1)
      return { ok: true, action: 'deleteVersion', id: target.id, deleted: { archiveId: body.archiveId } }
    }
    if (body.action === 'reconnect') return { ok: true, action: 'reconnect', id: target.id, message: 'Reconnect requested' }
    if (body.action === 'bind') {
      const next = { spaceId: String(body.targetId), mode: body.mode, enabled: true, status: 'active' }
      const scopeKey = String(target.id) + '\0' + String(body.targetId)
      if (body.mode === 'scoped') {
        if (Object.prototype.hasOwnProperty.call(body, 'scopeConfig')) state.scopeConfigs[scopeKey] = clone(body.scopeConfig)
        else if (!Object.prototype.hasOwnProperty.call(state.scopeConfigs, scopeKey)) state.scopeConfigs[scopeKey] = null
      } else {
        delete state.scopeConfigs[scopeKey]
      }
      target.bindings = Array.isArray(target.bindings) ? target.bindings : []
      const i = target.bindings.findIndex(b => String(b.spaceId) === String(body.targetId))
      if (i >= 0) target.bindings[i] = next
      else target.bindings.push(next)
      syncRowStatus(target)
      return { ok: true, action: 'bind', id: target.id, targetId: next.spaceId, mode: next.mode }
    }
    if (body.action === 'unbind') {
      target.bindings = (target.bindings || []).filter(b => String(b.spaceId) !== String(body.targetId))
      syncRowStatus(target)
      return { ok: true, action: 'unbind', id: target.id, targetId: String(body.targetId) }
    }
    if (body.action === 'enable') {
      if (body.targetId !== undefined) {
        const b = (target.bindings || []).find(item => String(item.spaceId) === String(body.targetId))
        if (b) b.enabled = body.enabled === true
      } else {
        target.enabled = body.enabled === true
        if (!target.enabled) for (const b of target.bindings || []) if (b.mode !== 'independent') b.enabled = false
      }
      syncRowStatus(target)
      return {
        ok: true, action: 'enable', id: target.id,
        ...(body.targetId !== undefined ? { targetId: String(body.targetId) } : {}),
        enabled: body.enabled === true,
      }
    }
    return { ok: false, error: 'Unsupported test action: ' + String(body.action) }
  }

  async function request(route, body) {
    assert.equal(route, ROUTE)
    if (body === undefined) {
      calls.push({ route })
      if (state.onGet) {
        const answer = state.onGet(calls)
        return await answer
      }
      return { ok: true, rows: clone(state.rows), spaces: clone(state.spaces), connectors: clone(state.connectors) }
    }
    calls.push({ route, body: clone(body) })
    if (state.onPost) {
      const res = await state.onPost(body, calls, state)
      if (res !== undefined) {
        if (res && typeof res === 'object' && res.ok === true && res.apply !== false) mutate(body)
        if (res && typeof res === 'object') {
          const clean = Object.assign({}, res)
          delete clean.apply
          return clean
        }
        return res
      }
    }
    return mutate(body)
  }

  return {
    request, calls, state,
    posts: () => calls.filter(c => c.body !== undefined).map(c => c.body),
    getCount: () => calls.filter(c => c.body === undefined).length,
    trace: () => calls.map(c => c.body === undefined ? 'GET' : 'POST:' + c.body.action),
  }
}

async function mount(t, options = {}) {
  const server = makeServer(options.rows || [], options.spaces || [], options.connectors || [])
  if (options.onGet) server.state.onGet = options.onGet
  if (options.onPost) server.state.onPost = options.onPost
  const langRef = { lang: options.lang || 'en' }
  const Panel = buildPanel(langRef)
  const base = { request: server.request, spaceId: options.spaceId || '' }
  if (options.spaces !== undefined) base.spaces = options.spaces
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
  const button = (action, opts = {}) => view.root.findAll(n => n.type === 'button' &&
    n.props['data-rc-action'] === action &&
    (opts.id === undefined || n.props['data-rc-id'] === String(opts.id)) &&
    (opts.target === undefined || n.props['data-rc-target'] === String(opts.target)) &&
    (opts.archiveId === undefined || n.props['data-rc-archive-id'] === String(opts.archiveId)))[0]
  async function settle() {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
  async function click(action, opts = {}) {
    const node = button(action, opts)
    assert.ok(node, 'Missing button: ' + action + ' ' + JSON.stringify(opts))
    assert.equal(node.props.disabled, false, 'Button should be enabled: ' + action)
    await act(async () => { await node.props.onClick({ detail: 1 }) })
    await settle()
  }
  async function inputValue(tag, attr, value, next) {
    const node = host(tag, attr, value)
    assert.ok(node, 'Missing ' + tag + ' [' + attr + '=' + value + ']')
    assert.ok(!node.props.disabled, tag + ' should be enabled: ' + attr)
    await act(async () => { node.props.onChange({ target: { value: next, checked: next } }) })
  }
  async function chooseMode(mode) {
    const node = host('input', 'data-rc-mode-input', mode)
    assert.ok(node, 'Missing mode input: ' + mode)
    assert.equal(node.props.disabled, false, 'Mode should be enabled: ' + mode)
    await act(async () => { node.props.onChange({ target: { checked: true } }) })
  }
  const article = id => host('article', 'data-rc-row', String(id))
  const rowRoleNode = (id, role) => {
    const node = article(id)
    assert.ok(node, 'Missing row: ' + id)
    return node.findAll(n => n.props && n.props['data-rc-role'] === role)[0]
  }
  const rowRole = (id, role) => {
    const found = rowRoleNode(id, role)
    assert.ok(found, 'Missing role ' + role + ' in row ' + id)
    return nodeText(found)
  }
  const rowRoleCount = (id, role) => {
    const node = article(id)
    assert.ok(node, 'Missing row: ' + id)
    return node.findAll(n => n.props && n.props['data-rc-role'] === role).length
  }
  const bindingText = (id, target) => {
    const node = article(id)?.findAllByProps({'data-rc-binding':String(target)})[0]
    assert.ok(node, 'Missing binding ' + target + ' in row ' + id)
    return nodeText(node)
  }
  const confirmNode = anchor => host('div', 'data-rc-confirm', String(anchor))
  const feedback = kind => view.root.findAll(n => n.type === 'div' && n.props['data-rc-feedback'] === kind)[0]
  const editorNode = id => host('div', 'data-rc-editor', String(id))
  async function setLang(code) {
    langRef.lang = code
    await act(async () => { view.update(render()) })
  }
  async function setProps(partial) {
    Object.assign(base, partial)
    await act(async () => { view.update(render()) })
    await settle()
  }
  return {
    server, view, base, host, button, click, inputValue, chooseMode, settle, article,
    rowText: id => { const row = article(id); assert.ok(row, 'Missing row ' + id); return nodeText(row) },
    rowRole, rowRoleNode, rowRoleCount, bindingText, confirmNode, feedback, editorNode,
    setLang, setProps,
    chooseAll:()=>act(async()=>host('button','data-rc-view','all').props.onClick()),
    text: () => nodeText(view.root),
  }
}

function versionedRow() {
  return {
    id: 'pool:plugin:versioned', kind: 'plugin', name: 'versioned-plugin', sourceId: 'pool', version: '2.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available',
    bindings: [
      { spaceId: 'work', mode: 'scoped', enabled: true, status: 'active' },
      { spaceId: 'lab', mode: 'shared', enabled: false, status: 'paused' },
    ],
    versions: [
      { archiveId: 'arch-1', version: '1.0.0', archivedAt: 1766400000000 },
      { archiveId: 'arch-0', version: '0.9.0', archivedAt: 1766300000000 },
    ],
    pending: { kind: 'update', fromVersion: '2.0.0', version: '3.0.0', requestedAt: 1766500000000 },
  }
}

test('live connector facts are shown separately from row enable/status, with manual reconnect and bilingual labels', async t => {
  const rows = [
    {
      id: 'main:mcp:alpha', kind: 'mcp', name: 'alpha', sourceId: 'main', version: '1.0.0', visibility: 'public',
      enabled: true, modes: ['shared', 'independent'], status: 'available',
      bindings: [{ spaceId: 'work', mode: 'shared', enabled: true, status: 'active' }],
    },
    {
      id: 'pool:mcp:beta', kind: 'mcp', name: 'beta', sourceId: 'pool', version: '1.0.0', visibility: 'public',
      enabled: true, modes: ['shared', 'independent'], status: 'available', bindings: [],
    },
    {
      id: 'work:mcp:gamma', kind: 'mcp', name: 'gamma', sourceId: 'work', version: '2.0.0', visibility: 'public',
      enabled: false, modes: ['shared', 'independent'], status: 'offline', bindings: [],
    },
  ]
  const connectors = [
    { server: 'alpha', sourceId: 'main', rowId: 'main:mcp:alpha', state: 'online', code: null, reason: null, mode: 'shared', host: 'main', recoverable: false, notify: false },
    { server: 'beta', sourceId: 'pool', rowId: 'pool:mcp:beta', state: 'manual', code: 'MANUAL_RECOVERY_REQUIRED', reason: 'Manual recovery is required after the source switch', mode: 'shared', host: null, recoverable: true, notify: true },
    { server: 'gamma', sourceId: 'work', rowId: 'work:mcp:gamma', state: 'conflict', code: 'NAME_CONFLICT', reason: 'A local direct connector uses the same name', mode: 'independent', host: 'owner-pool', recoverable: false, notify: true },
  ]
  const app = await mount(t, { rows, spaces: SPACES, connectors })
  const connRole = (server, role) => {
    const node = app.host('div', 'data-rc-connector', server)
    assert.ok(node, 'Missing connector ' + server)
    const found = node.findAll(n => n.props && n.props['data-rc-role'] === role)[0]
    assert.ok(found, 'Missing role ' + role + ' for ' + server)
    return { node: found, text: nodeText(found) }
  }
  const section = app.host('section', 'data-rc-connectors', true)
  assert.ok(section)
  assert.match(nodeText(section), /Live connector status \(3\)/)
  assert.match(nodeText(section), /Offline connectors never reload a host automatically/)
  assert.deepEqual(
    section.findAll(n => n.props && n.props['data-rc-connector'] !== undefined).map(n => n.props['data-rc-connector']),
    ['alpha', 'beta', 'gamma'],
  )

  assert.equal(connRole('alpha', 'connector-state').text, 'Online')
  assert.equal(connRole('alpha', 'connector-source').text, 'Source: Main')
  assert.equal(connRole('alpha', 'connector-host').text, 'Host: main')
  assert.equal(connRole('alpha', 'connector-mode').text, 'Full sharing')
  assert.equal(app.host('div', 'data-rc-connector', 'alpha').findAll(n => n.props && n.props['data-rc-role'] === 'connector-recoverable').length, 0)
  assert.equal(app.button('connector-reconnect', { id: 'main:mcp:alpha' }), undefined)

  assert.equal(connRole('beta', 'connector-state').text, 'Manual recovery needed')
  assert.equal(connRole('beta', 'connector-source').text, 'Source: Public pool')
  assert.equal(connRole('beta', 'connector-code').text, 'Code: MANUAL_RECOVERY_REQUIRED')
  assert.equal(connRole('beta', 'connector-reason').text, 'Manual recovery is required after the source switch')
  assert.equal(connRole('beta', 'connector-recoverable').text, 'Recoverable')
  assert.equal(connRole('beta', 'connector-notify').text, 'Needs attention')
  assert.ok(app.button('connector-reconnect', { id: 'pool:mcp:beta' }))

  assert.equal(connRole('gamma', 'connector-state').text, 'Name conflict')
  assert.equal(connRole('gamma', 'connector-host').text, 'Host: owner-pool')
  assert.equal(connRole('gamma', 'connector-mode').text, 'Separate copy')
  assert.equal(connRole('gamma', 'connector-notify').text, 'Needs attention')
  assert.equal(app.button('connector-reconnect', { id: 'work:mcp:gamma' }), undefined)

  // Row status stays about enablement/catalog state; the live connector pill is separate.
  assert.equal(app.rowRole('main:mcp:alpha', 'status'), 'Available')
  assert.equal(app.rowRole('main:mcp:alpha', 'connector'), 'Live: Online · main')
  assert.equal(app.rowRole('pool:mcp:beta', 'status'), 'Available')
  assert.equal(app.rowRole('pool:mcp:beta', 'connector'), 'Live: Manual recovery needed')
  assert.equal(app.rowRole('work:mcp:gamma', 'status'), 'Offline')
  assert.equal(app.rowRole('work:mcp:gamma', 'connector'), 'Live: Name conflict · owner-pool')
  assert.doesNotMatch(app.text(), HAN)

  const getsBefore = app.server.getCount()
  await app.click('connector-reconnect', { id: 'pool:mcp:beta' })
  assert.deepEqual(app.server.posts()[0], { action: 'reconnect', id: 'pool:mcp:beta' })
  assert.equal(app.server.getCount(), getsBefore + 1)
  assert.match(nodeText(app.feedback('status')), /Reconnect requested/)

  await app.setLang('zh')
  assert.match(nodeText(app.host('section', 'data-rc-connectors', true)), /真实连接状态（3）/)
  assert.equal(connRole('alpha', 'connector-state').text, '在线')
  assert.equal(connRole('alpha', 'connector-source').text, '来源：主界面')
  assert.equal(connRole('beta', 'connector-state').text, '需手动恢复')
  assert.equal(connRole('beta', 'connector-recoverable').text, '可手动重连')
  assert.equal(connRole('beta', 'connector-notify').text, '需要提醒')
  assert.equal(connRole('beta', 'connector-source').text, '来源：公共池')
  assert.equal(connRole('beta', 'connector-reason').text, 'Manual recovery is required after the source switch')
  assert.equal(connRole('gamma', 'connector-state').text, '名称冲突')
  assert.equal(connRole('gamma', 'connector-host').text, '宿主：owner-pool')
  assert.equal(connRole('gamma', 'connector-mode').text, '独立副本')
  assert.equal(app.rowRole('main:mcp:alpha', 'connector'), '连接：在线 · main')
  assert.equal(app.rowRole('pool:mcp:beta', 'connector'), '连接：需手动恢复')
  await app.setLang('en')
  assert.doesNotMatch(app.text(), HAN, 'English view must not contain Chinese UI text')

  // Missing, empty or malformed connector lists never break the catalog.
  app.server.state.connectors = []
  await app.click('refresh')
  assert.equal(app.host('section', 'data-rc-connectors', true), undefined)
  assert.equal(app.rowRoleCount('main:mcp:alpha', 'connector'), 0)
  app.server.state.onGet = () => ({ ok: true, rows: clone(rows), spaces: clone(SPACES), connectors: 'not-an-array' })
  await app.click('refresh')
  assert.equal(app.host('section', 'data-rc-connectors', true), undefined)
  assert.ok(app.article('main:mcp:alpha'))
})

test('hall pool rows show versions/pending and post restoreVersion, deleteVersion and cancelUpdate with explicit confirmations', async t => {
  const V = 'pool:plugin:versioned'
  const app = await mount(t, { rows: [versionedRow()], spaces: SPACES })

  assert.match(app.article(V).props['data-rc-source'] || '', /pool/)
  assert.equal(app.rowRole(V, 'pending'), 'Queued: v3.0.0')
  const pending = app.host('div', 'data-rc-pending', V)
  assert.ok(pending)
  assert.match(nodeText(pending), /Queued switch: v2\.0\.0 → v3\.0\.0/)
  assert.match(nodeText(pending), /Requested: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/)
  assert.match(nodeText(pending), /Applies once attached instances are idle; running work is never interrupted automatically\./)
  assert.ok(app.button('cancel-update', { id: V }))

  const arch1 = app.host('div', 'data-rc-version', 'arch-1')
  assert.ok(arch1)
  assert.match(nodeText(arch1), /v1\.0\.0/)
  assert.match(nodeText(arch1), /Archived release/)
  assert.match(nodeText(arch1), /Archived: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/)
  assert.ok(app.host('div', 'data-rc-version', 'arch-0'))
  assert.ok(app.button('restore-version', { id: V, archiveId: 'arch-1' }))
  assert.ok(app.button('delete-version', { id: V, archiveId: 'arch-0' }))
  assert.match(nodeText(app.host('div', 'data-rc-migration', V)), /Migration preview/)

  // Cancel queued switch: confirmation first, exact payload, local refresh.
  await app.click('cancel-update', { id: V })
  assert.match(nodeText(app.confirmNode(V)), /Cancel the queued version switch for "versioned-plugin" \(v2\.0\.0 → v3\.0\.0\)\?/)
  await app.click('cancel-confirm', { id: V })
  assert.equal(app.server.posts().length, 0)
  await app.click('cancel-update', { id: V })
  await app.click('confirm', { id: V })
  assert.deepEqual(app.server.posts()[0], { action: 'cancelUpdate', id: V, confirmed: true })
  assert.equal(app.host('div', 'data-rc-pending', V), undefined)
  assert.equal(app.rowRoleCount(V, 'pending'), 0)
  assert.match(nodeText(app.feedback('status')), /Queued switch cancelled\./)

  // Restore an archived release: deferred response is surfaced and reloaded as pending.
  await app.click('restore-version', { id: V, archiveId: 'arch-1' })
  const restoreText = nodeText(app.confirmNode(V))
  assert.match(restoreText, /Restore "versioned-plugin" to archived version v1\.0\.0\?/)
  assert.match(restoreText, /Current version v2\.0\.0 is archived first and can be restored again\./)
  assert.match(restoreText, /queues until they are idle/)
  await app.click('cancel-confirm', { id: V })
  assert.equal(app.server.posts().length, 1)
  const getsBeforeRestore = app.server.getCount()
  await app.click('restore-version', { id: V, archiveId: 'arch-1' })
  await app.click('confirm', { id: V })
  assert.deepEqual(app.server.posts()[1], { action: 'restoreVersion', id: V, archiveId: 'arch-1', confirmed: true })
  assert.equal(app.server.getCount(), getsBeforeRestore + 1)
  assert.match(nodeText(app.feedback('status')), /Version restore submitted\. Queued; it applies once attached instances are idle\./)
  assert.equal(app.rowRole(V, 'pending'), 'Queued restore: v1.0.0')
  const pendingRestore = app.host('div', 'data-rc-pending', V)
  assert.ok(pendingRestore)
  assert.match(nodeText(pendingRestore), /Queued restore: v2\.0\.0 → v1\.0\.0/)
  assert.match(nodeText(pendingRestore), /Archive: arch-1/)

  // Failed delete: error stays local, nothing is optimistically removed.
  const getsBeforeDeleteFail = app.server.getCount()
  app.server.state.onPost = () => ({ ok: false, error: 'Release is still referenced; unbind or migrate first' })
  await app.click('delete-version', { id: V, archiveId: 'arch-0' })
  const delText = nodeText(app.confirmNode(V))
  assert.match(delText, /Permanently delete archived version v0\.9\.0 of "versioned-plugin"\?/)
  assert.match(delText, /This cannot be undone; the active version is not uninstalled\./)
  assert.match(delText, /refuses and lists the references/)
  await app.click('confirm', { id: V })
  assert.deepEqual(app.server.posts()[2], { action: 'deleteVersion', id: V, archiveId: 'arch-0', confirmed: true })
  assert.equal(app.server.getCount(), getsBeforeDeleteFail, 'failed delete does not reload')
  assert.match(nodeText(app.feedback('error')), /Release is still referenced/)
  assert.ok(app.host('div', 'data-rc-version', 'arch-0'))

  // Successful archive delete reloads and keeps the other archived release.
  app.server.state.onPost = null
  const getsBeforeDelete = app.server.getCount()
  await app.click('delete-version', { id: V, archiveId: 'arch-0' })
  await app.click('confirm', { id: V })
  assert.deepEqual(app.server.posts()[3], { action: 'deleteVersion', id: V, archiveId: 'arch-0', confirmed: true })
  assert.equal(app.server.getCount(), getsBeforeDelete + 1)
  assert.equal(app.host('div', 'data-rc-version', 'arch-0'), undefined)
  assert.ok(app.host('div', 'data-rc-version', 'arch-1'))
  assert.match(nodeText(app.feedback('status')), /Archived version deleted\./)
  assert.deepEqual(app.server.posts().map(body => body.action), ['cancelUpdate', 'restoreVersion', 'deleteVersion', 'deleteVersion'])
  assert.equal(app.server.posts().some(body => body.action === 'sync'), false)

  await app.setLang('zh')
  assert.equal(app.rowRole(V, 'pending'), '待恢复：v1.0.0')
  assert.match(nodeText(app.host('div', 'data-rc-pending', V)), /待生效恢复：v2\.0\.0 → v1\.0\.0/)
  assert.match(nodeText(app.host('div', 'data-rc-migration', V)), /迁移预览/)
  const zhVersion = app.host('div', 'data-rc-version', 'arch-1')
  assert.match(nodeText(zhVersion), /归档版本/)
  assert.match(nodeText(zhVersion), /恢复此版本/)
  assert.match(nodeText(zhVersion), /删除此版本/)
  const zhButtons = app.view.root.findAll(n => n.type === 'button' && n.props['data-rc-action'] === 'cancel-update')
  assert.equal(zhButtons.length, 1)
  await app.setLang('en')
  assert.doesNotMatch(app.text(), HAN)
})

test('workspace view is read-only for versions and never offers hall-only version, migration or publish controls', async t => {
  const V = 'pool:plugin:versioned'
  const app = await mount(t, { rows: [versionedRow()], spaces: SPACES, spaceId: 'work' })
  assert.equal(app.rowRole(V, 'pending'), 'Queued: v3.0.0')
  const versions = app.host('div', 'data-rc-versions', V)
  assert.ok(versions)
  assert.match(nodeText(versions), /Versions and migration/)
  assert.match(nodeText(versions), /Read-only: make changes in the Hall/)
  assert.ok(app.host('div', 'data-rc-pending', V))
  assert.match(nodeText(app.host('div', 'data-rc-pending', V)), /Queued switch: v2\.0\.0 → v3\.0\.0/)
  assert.ok(app.host('div', 'data-rc-version', 'arch-1'), 'archived releases are still visible read-only')
  assert.equal(app.button('restore-version', { id: V, archiveId: 'arch-1' }), undefined)
  assert.equal(app.button('delete-version', { id: V, archiveId: 'arch-0' }), undefined)
  assert.equal(app.button('cancel-update', { id: V }), undefined)
  assert.equal(app.button('migration-edit', { id: V, target: 'work' }), undefined)
  assert.equal(app.button('migration-enable', { id: V, target: 'work' }), undefined)
  assert.equal(app.button('migration-unbind', { id: V, target: 'work' }), undefined)
  assert.equal(app.host('div', 'data-rc-migration', V), undefined)
  assert.equal(app.button('open-add'), undefined)
  assert.equal(app.server.posts().length, 0)

  await app.setLang('zh')
  assert.equal(app.rowRole(V, 'pending'), '待生效：v3.0.0')
  assert.match(nodeText(app.host('div', 'data-rc-versions', V)), /版本与迁移/)
  assert.match(nodeText(app.host('div', 'data-rc-versions', V)), /只读：变更请到大厅/)
  await app.setLang('en')
  assert.doesNotMatch(app.text(), HAN)
})

test('migration preview lists current attachments; plugin allowlists are compatibility imports and unmarked MCP gains no scoped tier', async t => {
  const GAMMA = {
    id: 'pool:plugin:gamma', kind: 'plugin', name: 'gamma-plugin', sourceId: 'pool', version: '1.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available',
    bindings: [
      { spaceId: 'work', mode: 'scoped', enabled: true, status: 'active' },
      { spaceId: 'lab', mode: 'shared', enabled: false, status: 'paused' },
    ],
    versions: [], pending: null,
  }
  const DELTA = {
    id: 'pool:mcp:delta', kind: 'mcp', name: 'delta-mcp', sourceId: 'pool', version: '1.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'independent'], status: 'available',
    bindings: [], versions: [], pending: null,
  }
  const LINKED = {
    id: 'main:plugin:linked', kind: 'plugin', name: 'linked-plugin', sourceId: 'main', version: '4.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available',
    bindings: [{ spaceId: 'work', mode: 'shared', enabled: true, status: 'active' }], versions: [], pending: null,
  }
  const EMPTY_POOL = {
    id: 'pool:plugin:solo', kind: 'plugin', name: 'solo-plugin', sourceId: 'pool', version: '1.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available',
    bindings: [], versions: [], pending: null,
  }
  const app = await mount(t, { rows: [GAMMA, DELTA, LINKED, EMPTY_POOL], spaces: SPACES })
  assert.equal(app.host('button','data-rc-view','pool').props['aria-pressed'],true)
  assert.equal(app.article(DELTA.id),undefined,'public pool shows one category at a time')
  await app.chooseAll()

  const migration = app.host('div', 'data-rc-migration', GAMMA.id)
  assert.ok(migration)
  assert.match(nodeText(migration), /Migration preview/)
  assert.match(nodeText(migration), /Only pool-owned MCP servers with verified scoped protocol support may use the same-runtime per-instance tier/)
  assert.match(nodeText(migration), /plugin allowlists are compatibility imports loaded by the target instance in its own runtime/)
  assert.deepEqual(
    migration.findAll(n => n.props && n.props['data-rc-migration-item'] !== undefined).map(n => n.props['data-rc-migration-item']),
    ['work', 'lab'],
  )
  assert.ok(app.button('migration-edit', { id: GAMMA.id, target: 'work' }))
  assert.ok(app.button('migration-enable', { id: GAMMA.id, target: 'lab' }))
  assert.ok(app.button('migration-unbind', { id: GAMMA.id, target: 'lab' }))
  assert.equal(app.host('div', 'data-rc-migration', DELTA.id), undefined, 'non-plugin rows never show a plugin migration preview')
  assert.ok(app.host('div', 'data-rc-migration', LINKED.id), 'an already-bound source plugin is listed for migration preview too')
  assert.match(nodeText(app.host('div', 'data-rc-migration', LINKED.id)), /Compatibility import \(target allowlist\)/)
  assert.match(nodeText(app.host('div', 'data-rc-migration', LINKED.id)), /Not same-runtime/)
  assert.deepEqual(
    app.host('div', 'data-rc-migration', LINKED.id).findAll(n => n.props && n.props['data-rc-migration-item'] !== undefined).map(n => n.props['data-rc-migration-item']),
    ['work'],
  )
  assert.ok(app.button('migration-edit', { id: LINKED.id, target: 'work' }))
  assert.ok(app.host('p', 'data-rc-migration-empty', EMPTY_POOL.id), 'a pool plugin with no attachments shows the empty preview note')

  // Per-item enable of the paused binding posts directly and refreshes.
  await app.click('migration-enable', { id: GAMMA.id, target: 'lab' })
  assert.deepEqual(app.server.posts()[0], { action: 'enable', id: GAMMA.id, targetId: 'lab', enabled: true })
  assert.match(app.bindingText(GAMMA.id, 'lab'), /Enabled/)
  assert.match(app.bindingText(GAMMA.id, 'lab'), /Active/)

  // Per-item disconnect asks first, then unbinds only that item.
  await app.click('migration-unbind', { id: GAMMA.id, target: 'lab' })
  assert.match(nodeText(app.confirmNode(GAMMA.id)), /Disconnect "gamma-plugin" from "Lab"\?/)
  await app.click('confirm', { id: GAMMA.id })
  assert.deepEqual(app.server.posts()[1], { action: 'unbind', id: GAMMA.id, targetId: 'lab', confirmed: true })
  assert.equal(app.host('div', 'data-rc-binding', 'lab'), undefined)
  const afterUnbind = app.host('div', 'data-rc-migration', GAMMA.id)
  assert.deepEqual(
    afterUnbind.findAll(n => n.props && n.props['data-rc-migration-item'] !== undefined).map(n => n.props['data-rc-migration-item']),
    ['work'],
  )

  // Per-item tier edit on a plugin: legacy scoped is only a compatibility import,
  // and the editor can move it to a real separate copy without faking isolation.
  await app.click('migration-edit', { id: GAMMA.id, target: 'work' })
  assert.ok(app.editorNode(GAMMA.id))
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.checked, true)
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.disabled, false)
  assert.equal(app.host('label', 'data-rc-mode-option', 'scoped').findAllByType('strong')[0].props.children, 'Compatibility import (target allowlist)')
  assert.match(nodeText(app.host('div', 'data-rc-mode-warning', GAMMA.id)), /Compatibility import warning/)
  assert.equal(app.host('textarea', 'data-rc-scope-config', GAMMA.id), undefined)
  assert.equal(app.host('input', 'data-rc-mode-input', 'independent').props.disabled, false)
  await app.chooseMode('independent')
  await app.click('submit-bind', { id: GAMMA.id })
  assert.deepEqual(app.server.posts()[2], { action: 'bind', id: GAMMA.id, targetId: 'work', mode: 'independent', confirmed: true })
  assert.match(app.bindingText(GAMMA.id, 'work'), /Separate copy/)
  assert.match(app.bindingText(GAMMA.id, 'work'), /Active/)

  // An unmarked pool MCP keeps the old behavior: no scoped choice, no scope
  // JSON field, defaults to independent and only posts a declared tier.
  await app.click('open-bind', { id: DELTA.id })
  assert.ok(app.editorNode(DELTA.id))
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.disabled, true)
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.checked, false)
  assert.equal(app.host('label', 'data-rc-mode-option', 'scoped').props['data-disabled'], true)
  assert.match(app.host('label', 'data-rc-mode-option', 'scoped').props.title, /not declared verified scoped support/)
  assert.match(app.host('label', 'data-rc-mode-option', 'scoped').props.title, /does not support this tier/)
  assert.match(app.host('label', 'data-rc-mode-option', 'scoped').props.title, /no in-runtime isolation is simulated/)
  assert.equal(app.host('textarea', 'data-rc-scope-config', DELTA.id), undefined)
  assert.equal(app.host('input', 'data-rc-mode-input', 'independent').props.checked, true)
  assert.equal(app.host('input', 'data-rc-mode-input', 'independent').props.disabled, false)
  assert.equal(app.host('input', 'data-rc-mode-input', 'shared').props.disabled, false)
  await app.click('submit-bind', { id: DELTA.id })
  assert.deepEqual(app.server.posts()[3], { action: 'bind', id: DELTA.id, targetId: 'main', mode: 'independent', confirmed: true })
  assert.match(app.bindingText(DELTA.id, 'main'), /Separate copy/)
  assert.match(app.bindingText(DELTA.id, 'main'), /Active/)
  assert.equal(app.server.posts().some(body => body.mode === 'scoped'), false, 'scoped is never posted for an unmarked MCP')
  assert.equal(app.server.posts().some(body => body.action === 'sync'), false)

  await app.setLang('zh')
  assert.match(nodeText(app.host('div', 'data-rc-migration', GAMMA.id)), /迁移预览/)
  assert.match(nodeText(app.host('div', 'data-rc-migration', GAMMA.id)), /只有公共池自有且经协议验证声明支持的 MCP 可使用 scoped 同进程分实例档/)
  assert.match(nodeText(app.host('div', 'data-rc-migration', GAMMA.id)), /插件白名单只是兼容引入/)
  await app.setLang('en')
  assert.doesNotMatch(app.text(), HAN)

  await app.setProps({ spaceId: 'work' })
  assert.equal(app.host('div', 'data-rc-migration', GAMMA.id), undefined)
  assert.equal(app.host('div', 'data-rc-migration', LINKED.id), undefined)
  assert.equal(app.button('migration-edit', { id: GAMMA.id, target: 'work' }), undefined)
  assert.equal(app.button('migration-enable', { id: GAMMA.id, target: 'work' }), undefined)
  assert.equal(app.host('div', 'data-rc-versions', GAMMA.id), undefined, 'pool rows without pending or archives show no version block in a workspace')
  assert.equal(app.button('open-add'), undefined)
})

test('verified pool MCP scoped bindings expose optional flat scope JSON; invalid values never post and blank keeps stored config', async t => {
  const COMPAT = 'pool:mcp:compat'
  const compat = {
    id: COMPAT, kind: 'mcp', name: 'compat-mcp', sourceId: 'pool', version: '1.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available', bindings: [],
  }
  const KEY = COMPAT + '\0main'
  const app = await mount(t, { rows: [compat], spaces: SPACES })
  await app.click('open-bind', { id: COMPAT })
  assert.ok(app.editorNode(COMPAT))
  assert.equal(app.host('select', 'data-rc-editor-target', COMPAT).props.value, 'main')
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.disabled, false)
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.checked, true)
  assert.equal(app.host('label', 'data-rc-mode-option', 'scoped').findAllByType('strong')[0].props.children, 'Instance sharing (separate config)')
  assert.match(nodeText(app.host('label', 'data-rc-mode-option', 'scoped')), /same runtime, separate config and identity/)
  assert.equal(app.host('div', 'data-rc-mode-warning', COMPAT), undefined)
  const scopeField = app.host('textarea', 'data-rc-scope-config', COMPAT)
  assert.ok(scopeField)
  assert.equal(scopeField.props.value, '')
  const scopeNote = nodeText(app.host('span', 'data-rc-role', 'scope-config-note'))
  assert.match(scopeNote, /Optional\. Saved only on this attachment and never disclosed in the public catalog/)
  assert.match(scopeNote, /Leave blank to omit it and keep any existing setting unchanged/)
  assert.match(scopeNote, /at most 32 fields and 2 KB/)
  const impact = nodeText(app.host('div', 'data-rc-impact', COMPAT))
  assert.match(impact, /shares the owner runtime of this pool MCP server/)
  assert.match(impact, /scopeConfig is stored only on this attachment/)
  assert.match(impact, /not a separate runtime copy/)

  // Optional means blank omits the key entirely.
  await app.click('submit-bind', { id: COMPAT })
  assert.equal(app.server.posts().length, 1)
  assert.deepEqual(app.server.posts()[0], { action: 'bind', id: COMPAT, targetId: 'main', mode: 'scoped', confirmed: true })
  assert.equal(Object.hasOwn(app.server.posts()[0], 'scopeConfig'), false)
  assert.equal(app.server.state.scopeConfigs[KEY], null)
  assert.match(app.bindingText(COMPAT, 'main'), /Instance sharing \(separate config\)/)
  assert.match(app.bindingText(COMPAT, 'main'), /Active/)
  assert.doesNotMatch(app.rowText(COMPAT), /scopeConfig|tenant|shard/)

  // Existing private config is not disclosed or auto-filled; explicit JSON replaces it.
  await app.click('edit-binding', { id: COMPAT, target: 'main' })
  assert.equal(app.host('textarea', 'data-rc-scope-config', COMPAT).props.value, '')
  await app.inputValue('textarea', 'data-rc-scope-config', COMPAT, '{"tenant":"blue","shard":2,"strict":true,"optional":null}')
  await app.click('submit-bind', { id: COMPAT })
  assert.equal(app.server.posts().length, 2)
  const withScope = app.server.posts()[1]
  assert.equal(withScope.targetId, 'main')
  assert.equal(withScope.mode, 'scoped')
  assert.equal(withScope.scopeConfig.tenant, 'blue')
  assert.equal(withScope.scopeConfig.shard, 2)
  assert.equal(withScope.scopeConfig.strict, true)
  assert.equal(withScope.scopeConfig.optional, null)
  assert.equal(app.server.state.scopeConfigs[KEY].tenant, 'blue')
  assert.equal(app.server.state.scopeConfigs[KEY].shard, 2)
  assert.doesNotMatch(app.rowText(COMPAT), /blue|scopeConfig|shard/)

  // Reopening and saving blank must not erase or overwrite the stored private setting.
  await app.click('edit-binding', { id: COMPAT, target: 'main' })
  assert.equal(app.host('textarea', 'data-rc-scope-config', COMPAT).props.value, '')
  await app.click('submit-bind', { id: COMPAT })
  assert.equal(app.server.posts().length, 3)
  assert.equal(Object.hasOwn(app.server.posts()[2], 'scopeConfig'), false)
  assert.equal(app.server.state.scopeConfigs[KEY].tenant, 'blue')
  assert.equal(app.server.state.scopeConfigs[KEY].shard, 2)

  // Invalid flat-dictionary inputs stay local and never overwrite stored config.
  await app.click('edit-binding', { id: COMPAT, target: 'main' })
  const beforeInvalid = app.server.posts().length
  const manyFields = {}
  for (let i = 0; i < 33; i++) manyFields['field' + i] = i
  const largeFields = {}
  for (let i = 0; i < 20; i++) largeFields['f' + i] = 'x'.repeat(120)
  const invalidCases = [
    ['invalid JSON', '{bad', /valid JSON object text/],
    ['array root', '["x"]', /flat JSON object/],
    ['nested object', '{"tenant":{"x":1}}', /nested objects and arrays are not allowed/],
    ['array value', '{"tenant":[1]}', /nested objects and arrays are not allowed/],
    ['secret key', '{"apiKey":"abc"}', /must not refer to credentials, paths, commands or environment data/],
    ['secret value', '{"tenant":"sk-1234567890"}', /must not look like credentials or paths/],
    ['path value', '{"tenant":"C:/work"}', /must not look like credentials or paths/],
    ['path key', '{"cwd":"work"}', /must not refer to credentials, paths, commands or environment data/],
    ['long string', '{"tenant":"' + 'x'.repeat(129) + '"}', /at most 128 characters/],
    ['too many fields', JSON.stringify(manyFields), /at most 32 fields/],
    ['too large', JSON.stringify(largeFields), /too large/],
  ]
  for (const [label, text, pattern] of invalidCases) {
    await app.inputValue('textarea', 'data-rc-scope-config', COMPAT, text)
    await app.click('submit-bind', { id: COMPAT })
    assert.equal(app.server.posts().length, beforeInvalid, label + ' must not post')
    const errorNode = app.host('p', 'data-rc-scope-error', COMPAT)
    assert.ok(errorNode, label + ' shows an inline error')
    assert.match(nodeText(errorNode), pattern, label + ' explains why it is rejected')
    assert.equal(app.server.state.scopeConfigs[KEY].tenant, 'blue', label + ' leaves stored config untouched')
    assert.equal(app.server.state.scopeConfigs[KEY].shard, 2)
  }

  // Correcting the JSON recovers; switching away from scoped hides the field and sends no scopeConfig.
  await app.inputValue('textarea', 'data-rc-scope-config', COMPAT, '{"tenant":"green","shard":3}')
  assert.equal(app.host('p', 'data-rc-scope-error', COMPAT), undefined)
  await app.click('submit-bind', { id: COMPAT })
  assert.equal(app.server.posts().length, beforeInvalid + 1)
  assert.equal(app.server.state.scopeConfigs[KEY].tenant, 'green')
  assert.equal(app.server.state.scopeConfigs[KEY].shard, 3)
  await app.click('edit-binding', { id: COMPAT, target: 'main' })
  await app.chooseMode('shared')
  assert.equal(app.host('textarea', 'data-rc-scope-config', COMPAT), undefined)
  await app.click('submit-bind', { id: COMPAT })
  assert.ok(app.confirmNode(COMPAT))
  assert.match(nodeText(app.confirmNode(COMPAT)), /Attach "compat-mcp" to "Main"/)
  assert.match(nodeText(app.confirmNode(COMPAT)), /Only explicitly shared settings propagate/)
  await app.click('confirm', { id: COMPAT })
  const sharedPost = app.server.posts().at(-1)
  assert.equal(sharedPost.mode, 'shared')
  assert.equal(Object.hasOwn(sharedPost, 'scopeConfig'), false)
  assert.match(app.bindingText(COMPAT, 'main'), /Full sharing/)
  assert.match(app.bindingText(COMPAT, 'main'), /Active/)
})

test('only verified pool-owned MCP shows scoped; other sources and kinds do not, and non-MCP has no test/reconnect controls', async t => {
  const COMPAT = {
    id: 'pool:mcp:compat', kind: 'mcp', name: 'compat-mcp', sourceId: 'pool', version: '1.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available', bindings: [],
  }
  const FOREIGN = {
    id: 'main:mcp:foreign', kind: 'mcp', name: 'foreign-mcp', sourceId: 'main', version: '1.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available', bindings: [],
  }
  const UNMARKED = {
    id: 'pool:mcp:plain', kind: 'mcp', name: 'plain-mcp', sourceId: 'pool', version: '1.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'independent'], status: 'available', bindings: [],
  }
  const PLUGIN = {
    id: 'pool:plugin:compat', kind: 'plugin', name: 'compat-plugin', sourceId: 'pool', version: '1.0.0',
    visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available',
    bindings: [
      { spaceId: 'work', mode: 'scoped', enabled: true, status: 'active' },
      { spaceId: 'lab', mode: 'shared', enabled: true, status: 'active' },
    ],
  }
  const SKILL = {
    id: 'work:skill:notes', kind: 'skill', name: 'notes', sourceId: 'work', version: '0.1.0',
    visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available', bindings: [],
  }
  const app = await mount(t, { rows: [COMPAT, FOREIGN, UNMARKED, PLUGIN, SKILL], spaces: SPACES })
  await app.chooseAll()

  assert.ok(app.button('test', { id: COMPAT.id }))
  assert.ok(app.button('reconnect', { id: COMPAT.id }))
  assert.equal(app.button('test', { id: PLUGIN.id }), undefined)
  assert.equal(app.button('reconnect', { id: PLUGIN.id }), undefined)
  assert.equal(app.button('test', { id: SKILL.id }), undefined)
  assert.equal(app.button('reconnect', { id: SKILL.id }), undefined)

  const pluginScoped = app.bindingText(PLUGIN.id, 'work')
  assert.match(pluginScoped, /Compatibility import \(target allowlist\)/)
  assert.match(pluginScoped, /Not same-runtime/)
  assert.doesNotMatch(pluginScoped, /Instance sharing/)
  const pluginShared = app.bindingText(PLUGIN.id, 'lab')
  assert.match(pluginShared, /Compatibility import \(target allowlist\)/)
  assert.match(pluginShared, /Not same-runtime/)
  assert.doesNotMatch(pluginShared, /Full sharing/)

  // Add a new normal target: both existing bindings already have a tier.
  await app.setProps({spaces:[...SPACES,{id:'fresh',name:'Fresh'}]})
  await app.click('open-bind', { id: PLUGIN.id })
  await app.inputValue('select','data-rc-editor-target',PLUGIN.id,'fresh')
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.disabled, true)
  assert.equal(app.host('label', 'data-rc-mode-option', 'shared').findAllByType('strong')[0].props.children, 'Compatibility import (target allowlist)')
  assert.equal(app.host('label', 'data-rc-mode-option', 'scoped').findAllByType('strong')[0].props.children, 'Compatibility import (target allowlist)')
  assert.match(app.host('label', 'data-rc-mode-option', 'scoped').props.title, /compatibility imports loaded by the target instance/)
  await app.chooseMode('shared')
  assert.match(nodeText(app.host('div', 'data-rc-mode-warning', PLUGIN.id)), /Compatibility import warning/)
  assert.equal(app.host('textarea', 'data-rc-scope-config', PLUGIN.id), undefined)
  await app.click('close-editor', { id: PLUGIN.id })

  await app.click('open-bind', { id: FOREIGN.id })
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.disabled, true)
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.checked, false)
  assert.match(app.host('label', 'data-rc-mode-option', 'scoped').props.title, /Only pool-owned MCP servers can declare this tier/)
  assert.equal(app.host('textarea', 'data-rc-scope-config', FOREIGN.id), undefined)
  await app.click('close-editor', { id: FOREIGN.id })

  await app.click('open-bind', { id: UNMARKED.id })
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.disabled, true)
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.checked, false)
  assert.equal(app.host('input', 'data-rc-mode-input', 'independent').props.checked, true)
  assert.match(app.host('label', 'data-rc-mode-option', 'scoped').props.title, /not declared verified scoped support/)
  assert.equal(app.host('textarea', 'data-rc-scope-config', UNMARKED.id), undefined)
  await app.click('close-editor', { id: UNMARKED.id })

  await app.click('open-bind', { id: SKILL.id })
  assert.equal(app.host('input', 'data-rc-mode-input', 'scoped').props.disabled, true)
  assert.match(app.host('label', 'data-rc-mode-option', 'scoped').props.title, /does not support this tier/)
  assert.equal(app.host('textarea', 'data-rc-scope-config', SKILL.id), undefined)
  await app.click('close-editor', { id: SKILL.id })
  assert.equal(app.server.posts().length, 0)

  await app.setLang('zh')
  assert.match(app.bindingText(PLUGIN.id, 'work'), /兼容引入（目标实例白名单）/)
  assert.match(app.bindingText(PLUGIN.id, 'work'), /非真实同进程/)
  await app.setLang('en')
  assert.doesNotMatch(app.text(), HAN)
})

test('workspace publishing comes from existing source rows; hall exposes only real MCP server publishing', async t => {
  const rows = [
    {
      id: 'work:plugin:own', kind: 'plugin', name: 'own-plugin', sourceId: 'work', version: '1.2.0',
      visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available', bindings: [],
    },
    {
      id: 'work:skill:notes', kind: 'skill', name: 'notes', sourceId: 'work', version: '0.1.0',
      visibility: 'private', enabled: true, modes: ['shared', 'independent'], status: 'available', bindings: [],
    },
    {
      id: 'main:plugin:alpha', kind: 'plugin', name: 'alpha-plugin', sourceId: 'main', version: '1.0.0',
      visibility: 'public', enabled: true, modes: ['shared', 'scoped', 'independent'], status: 'available', bindings: [],
    },
  ]
  const app = await mount(t, { rows, spaces: SPACES, spaceId: 'work' })
  await app.chooseAll()
  assert.equal(app.button('open-add'), undefined, 'workspace views cannot create standalone pool entries')
  assert.equal(app.host('section', 'data-rc-add-form', true), undefined)
  assert.ok(app.button('publish-to-pool', { id: 'work:plugin:own' }))
  assert.ok(app.article('work:skill:notes'))
  assert.equal(app.button('publish-to-pool',{id:'main:plugin:alpha'}),undefined,'workspace cannot publish a different source')
  assert.equal(app.button('publish-to-pool', { id: 'work:skill:notes' }), undefined, 'private source rows must be shared first')

  await app.click('publish-to-pool', { id: 'work:plugin:own' })
  const confirm = nodeText(app.confirmNode('work:plugin:own'))
  assert.match(confirm, /Publish "own-plugin" to the public pool\?/)
  assert.match(confirm, /nothing is installed automatically/)
  await app.click('cancel-confirm', { id: 'work:plugin:own' })
  assert.equal(app.server.posts().length, 0)

  await app.setProps({ spaceId: '' })
  assert.ok(app.button('open-add'))
  await app.click('open-add')
  assert.ok(app.host('section', 'data-rc-add-form', true))
  assert.equal(app.host('select', 'data-rc-add', 'kind'), undefined, 'no generic metadata-only placeholder form')
  assert.equal(app.host('select', 'data-rc-add', 'transport').props.value, 'stdio')
  assert.match(nodeText(app.host('p', 'data-rc-add-note', 'other-kinds')), /cannot be created from a name here/)
  assert.equal(app.server.posts().length, 0)
})
