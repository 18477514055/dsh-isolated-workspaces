// No network or host. Exercise the actual React handlers against a workspace-scoped fake API.
import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { act, create } from 'react-test-renderer'
import OnlineEditor from '../lib/hall/online-editor.client.js'

const h = React.createElement
const list = (items = [], extra = {}) => ({ ok: true, items, ...extra })
const item = { name: 'example', source: '@example/test', version: '1.0.0', state: 'saved', enabled: true }
const plan = (preview = item, token = 'opaque-once') => ({ ok: true, preview, token })

async function mount(t, kind, reply, readOnly = false) {
  const calls = [], changes = []
  let view
  const render = (kind, lang = 'en', locked = readOnly) => h(OnlineEditor, {
    React, h, kind, lang, readOnly: locked,
    api: async req => { calls.push(req); return reply(req) },
    onChanged: res => changes.push(res),
    renderAccess: row => h('label', { 'data-access': row.name }, 'Access'),
  })
  await act(async () => { view = create(render(kind)) })
  t.after(() => act(async () => view.unmount()))
  const all = props => view.root.findAllByProps(props)
  const button = id => all({ 'data-online-action': id })[0]?.props
  const field = name => all({ name })[0]?.props
  const change = (name, value) => act(async () => {
    assert.ok(field(name) && !field(name).disabled, name)
    field(name).onChange({ target: { value } })
  })
  const click = (id, detail = 1) => act(async () => {
    assert.ok(button(id) && !button(id).disabled, 'Missing enabled button ' + id)
    await button(id).onClick({ detail })
  })
  return { calls, changes, all, button, field, change, click, text: () => JSON.stringify(view.toJSON()),
    switchTo: (...args) => act(async () => view.update(render(...args))) }
}

test('plugin: catalog pagination, review, token invalidation, language switches and one-time installation', async t => {
  const { calls, changes, click, change, field, button, all, text, switchTo } = await mount(t, 'plugin', req => {
    if (req.action === 'search') return list([{ ...item, title: 'Example', action: 'remove', token: 'untrusted' }], { more: req.page === 1 })
    if (req.action === 'versions') return { ok: true, versions: ['1.0.0', '2.1.0'] }
    if (req.action === 'preview') return plan({ ...item, version: req.version, dependencies: 0, integrity: 'sha512-example', needsReload: true, warnings: ['需核对 / Check first'] })
    if (req.action === 'install') return list([item], { needsReload: true })
    return list()
  })
  assert.deepEqual(calls, [{ kind: 'plugin', action: 'list' }]); assert.equal(changes.length, 1)
  await click('browse'); await change('query', ' Test '); await click('search'); await click('next')
  assert.deepEqual(calls.at(-1), { kind: 'plugin', action: 'search', page: 2, lang: 'en', query: 'Test' })
  assert.ok(!button('next')); await click('prev'); await click('choose'); assert.equal(field('source').value, item.source)
  await click('versions'); await change('version', '2.1.0'); await click('preview')
  assert.deepEqual(calls.at(-1), { kind: 'plugin', action: 'preview', source: item.source, version: '2.1.0' })
  assert.match(text(), /sha512-example/); assert.match(text(), /Check first/)
  assert.doesNotMatch(text(), /opaque-once|untrusted|\p{Script=Han}/u)
  assert.ok(!all({ role: 'dialog' }).length); assert.equal(changes.length, 1)
  await change('version', '1.0.0'); assert.ok(!button('confirm')); await click('preview')
  await click('confirm', 2); assert.equal(calls.at(-1).action, 'preview')
  await switchTo('plugin', 'zh'); assert.match(text(), /确认安装/); assert.match(text(), /需核对/)
  await click('confirm'); assert.deepEqual(calls.at(-1), { kind: 'plugin', action: 'install', confirmed: true, token: 'opaque-once' })
  assert.equal(changes.length, 2); assert.match(text(), /手动重载/); assert.ok(!button('confirm'))
  assert.equal(calls.filter(c => c.action === 'list').length, 1)
})

for (const kind of ['skill', 'local_tool']) {
  test(`${kind}: GitHub source and path, optional repository only for skills, local name only for tools`, async t => {
    const source = 'owner/repo', path = kind === 'skill' ? 'skills/test' : 'tools/test.mjs'
    const name = 'spacejs_test', version = 'a'.repeat(40)
    const { calls, click, change, button, field, text, all } = await mount(t, kind, req => {
      if (req.action === 'search') return list([{ name, source, path, version, title: 'Test' }])
      if (req.action === 'preview') return plan({ name, source, path, version, fileCount: 7 })
      return list(req.action === 'install' ? [{ ...item, name, kind, source, path, version }] : [])
    })
    await click('browse'); await click('search')
    if (kind === 'local_tool') {
      assert.equal(calls.length, 1); assert.match(text(), /Enter a public repository/)
      await change('repository', source); await click('search'); assert.equal(calls.at(-1).source, source)
    } else assert.ok(!('source' in calls.at(-1)))
    await click('choose'); assert.equal(field('path').value, path); assert.ok(!button('versions'))
    await click('preview'); assert.match(text(), /Files/)
    assert.deepEqual(calls.at(-1), { kind, action: 'preview', source, path, version, ...(kind === 'local_tool' && { name }) })
    await click('confirm'); assert.equal(all({ 'data-access': name }).length, kind === 'local_tool' ? 1 : 0)
    await click('update'); assert.ok(field('path').disabled && field('source').disabled); await click('preview')
    assert.deepEqual(calls.at(-1), { kind, action: 'preview', name, update: true })
  })
}

test('MCP: require a second preview after selecting an executable, show exact arguments, clear stale local options on URL change', async t => {
  const { text, calls, click, change, button, field } = await mount(t, 'mcp', req => {
    if (req.action !== 'preview') return list()
    return plan({ ...item, source: req.source, transport: 'stdio', bins: ['first', 'second'], bin: req.bin, args: req.args }, req.bin ? 'approved' : null)
  })
  await click('direct'); await click('preview'); assert.equal(calls.length, 1)
  await change('source', item.source); await change('name', 'example'); await change('args', '[1]'); await click('preview')
  assert.equal(calls.length, 1); assert.match(text(), /JSON array of strings/)
  const args = ['--stdio', 'folder with spaces', '', 'last argument']
  await change('args', JSON.stringify(args)); await click('preview'); assert.ok(!button('confirm'))
  assert.match(text(), /Select an executable/); await change('bin', 'second'); await click('preview')
  assert.deepEqual(calls.at(-1), { action: 'preview', kind: 'mcp', source: item.source, name: 'example', args, bin: 'second' })
  assert.match(text(), /last argument/); assert.ok(button('confirm')); assert.doesNotMatch(text(), /approved/)
  await change('source', 'https://example.org/mcp'); assert.ok(!field('version') && !field('args') && !field('bin') && !button('confirm'))
  await click('preview'); assert.deepEqual(calls.at(-1), { action: 'preview', source: 'https://example.org/mcp', name: 'example', kind: 'mcp' })
})

test('MCP: npm URLs retain stdio controls, empty searches recover and stale choices disappear on edits', async t => {
  const { click, field, text, change, button, calls } = await mount(t, 'mcp', req => {
    if (req.action === 'search' && req.query) return list([{ ...item, transport: 'stdio', requiresConfig: true }])
    return list()
  })
  await click('browse'); await click('search'); assert.match(text(), /No matches/)
  await change('query', 'example'); await click('search'); assert.match(text(), /Additional configuration/)
  await change('query', 'other'); assert.ok(!button('choose'))
  await click('direct')
  for (const base of ['registry.npmjs.org', 'registry.npmmirror.com', 'www.npmjs.com/package']) {
    await change('source', `https://${base}/@example/test`)
    assert.ok(field('bin') && field('args') && button('versions'))
  }
  await change('source', 'https://registry.npmjs.org.example.org/mcp'); assert.ok(!field('bin'))
  assert.deepEqual(calls.map(req => req.action), ['list', 'search', 'search'])
})

test('MCP: remote HTTPS has independent access, explicit confirmation for state changes, no version/update commands', async t => {
  const entry = { ...item, source: 'https://example.org/mcp', version: 'remote', kind: 'mcp' }
  const { all, calls, click, changes, button } = await mount(t, 'mcp', req => list(req.action === 'remove' ? [] : [{ ...entry, enabled: req.action !== 'disable' }]))
  assert.ok(!button('update') && !button('updates')); assert.equal(all({ 'data-access': entry.name }).length, 1)
  await click('remove'); await click('cancel'); assert.equal(calls.length, 1)
  for (const action of ['disable', 'enable', 'remove']) {
    await click(action); await click('confirm')
    assert.deepEqual(calls.at(-1), { action, name: item.name, kind: 'mcp', confirmed: true })
  }
  assert.equal(changes.length, 4); assert.ok(!button('remove'))
})

test('MCP: check without mutating, pin update without replacing configuration, then roll back', async t => {
  const { calls, changes, field, click, change, text, button } = await mount(t, 'mcp', req => {
    if (req.action === 'updates') return list([{ ...item, latest: '2.0.0', updateAvailable: true }])
    if (req.action === 'preview') return plan({ ...item, version: req.version, transport: 'stdio', bin: 'entry', args: ['--port', '1234'] })
    return list([{ ...item, previous: req.action === 'update' ? item.version : undefined }])
  })
  await click('updates'); assert.equal(changes.length, 1); assert.match(text(), /Update available: 2.0.0/)
  await click('update'); assert.ok(field('source').disabled && !field('bin') && !field('args') && !field('name'))
  await change('version', '2.0.0'); await click('preview'); assert.match(text(), /--port/)
  assert.deepEqual(calls.at(-1), { kind: 'mcp', action: 'preview', name: item.name, update: true, version: '2.0.0' })
  await click('confirm'); assert.deepEqual(calls.at(-1), { kind: 'mcp', action: 'update', token: 'opaque-once', confirmed: true })
  await click('rollback'); await click('confirm'); assert.deepEqual(calls.at(-1), { kind: 'mcp', name: item.name, action: 'rollback', confirmed: true })
  assert.equal(changes.length, 3); assert.ok(!button('rollback'))
})

test('read-only enforcement, list retry and expired tokens require a fresh preview', async t => {
  let reads = 0
  const { text, click, change, field, button, switchTo, all, changes } = await mount(t, 'mcp', req => {
    if (req.action === 'list') return ++reads === 1 ? { ok: false } : list([item], { readOnly: reads === 4 })
    if (req.action === 'preview') return plan()
    throw Error('预览已过期 / Preview expired')
  })
  assert.ok(!button('direct')); await click('refresh'); await click('direct'); await change('source', item.source)
  await click('preview'); await click('confirm'); assert.ok(!button('confirm')); assert.equal(field('source').value, item.source)
  assert.match(text(), /Preview expired/); assert.doesNotMatch(text(), /预览已过期/); assert.equal(changes.length, 1)
  await switchTo('mcp', 'en', true); assert.ok(!button('direct') && !button('remove') && !button('browse'))
  await switchTo('mcp', 'en', false); assert.ok(!button('direct') && !button('remove')); assert.equal(all({ 'data-access': item.name }).length, 0)
})

test('single-flight approvals, delayed responses and drafts stay on their original page', async t => {
  let finish
  const { calls, click, change, button, switchTo, text, changes } = await mount(t, 'plugin', req => {
    if (req.action === 'preview') return plan()
    if (req.action === 'install') return new Promise(resolve => { finish = resolve })
    return list()
  })
  await click('direct'); await change('source', item.source); await click('preview')
  const confirm = button('confirm').onClick
  await act(async () => { void confirm(); void confirm() })
  assert.ok(button('confirm').disabled); assert.equal(calls.length, 3)
  await switchTo('skill'); await act(async () => finish(list([item], { needsReload: true })))
  assert.equal(changes.length, 2); assert.doesNotMatch(text(), /@example|Reload this workspace/)
})
