// Offline interaction tests; only the component's in-memory API is used here.
import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { act, create } from 'react-test-renderer'
import PrivateEditor from '../lib/hall/private-editor.client.js'

const h = React.createElement
const result = (items = [], needsReload = false) => ({ ok: true, items, needsReload })
async function mount(t, kind, reply, lang = 'en') {
  let view
  const calls = [], changes = []
  const render = (kind, lang) => h(PrivateEditor, {
    React, h, lang, kind,
    api: async args => { calls.push(args); return reply(args) },
    onChanged: response => changes.push(response),
    renderAccess: item => h('label', { 'data-access': item.name }, h('input', { type: 'checkbox' })),
  })
  await act(async () => { view = create(render(kind, lang)) })
  t.after(() => act(async () => view.unmount()))
  const button = id => view.root.findAllByProps({ 'data-private-action': id })[0]
  const field = name => view.root.findByProps({ name }).props
  const change = (name, value) => act(async () => field(name).onChange({ target: { value } }))
  async function click(id, detail = 1) {
    const node = button(id)
    assert.ok(node && !node.props.disabled, 'Missing enabled button: ' + id)
    await act(async () => { await node.props.onClick({ detail }) })
  }
  return { calls, changes, button, field, change, click, text: () => JSON.stringify(view.toJSON()),
    switchTo: (next, locale = lang) => act(async () => view.update(render(next, locale))),
    all: props => view.root.findAllByProps(props) }
}

for (const [kind, key] of Object.entries({ skill: 'content', plugin: 'files', local_tool: 'code', mcp: 'serverConfig' })) {
  test(`${kind}: sample, inline review, scope, localized states and explicit removal`, async t => {
    const app = await mount(t, kind, ({ action, name }) => action === 'install'
      ? result([{ name, version: '1.0.0', description: 'Review', state: 'saved', removable: true }], true) : result())
    const { calls, changes, click, button, field, text, switchTo } = app
    assert.deepEqual(calls, [{ kind, action: 'list' }]); assert.equal(changes.length, 1)
    assert.match(text(), /No workspace-only items/)
    await click('add'); await click('review'); assert.match(text(), /Enter a name/)
    await click('example'); assert.doesNotMatch(text(), /\p{Script=Han}/u)
    const name = field('name').value, input = field(key).value
    const value = ['files', 'serverConfig'].includes(key) ? JSON.parse(input) : input
    if (kind === 'skill') assert.match(value, /^---\nname: review-notes\ndescription: .+\n---\n/)
    if (kind === 'local_tool') { assert.match(name, /^spacejs_/); assert.match(input, /export default/) }
    if (kind === 'plugin') {
      assert.equal(JSON.parse(value['package.json']).name, name)
      assert.match(value['cordis.patch.yml'], /- insert:/); assert.match(value['lib/index.js'], /export function apply/)
    }
    if (kind === 'mcp') assert.deepEqual(value, { url: 'http://127.0.0.1:9876/mcp' })
    await click('review'); assert.equal(app.all({ role: 'dialog' }).length, 0)
    await click('confirm', 2); assert.equal(calls.length, 1, 'double click is not approval')
    await switchTo(kind, 'zh'); assert.equal(field(key).value, input); assert.match(text(), /确认添加/)
    await click('confirm')
    assert.deepEqual(calls[1], { kind, action: 'install', name, [key]: value, confirmed: true })
    assert.equal(changes.length, 2); assert.match(text(), /已保存/); assert.match(text(), /手动重载/)
    assert.equal(app.all({ 'data-access': name }).length, ['mcp', 'local_tool'].includes(kind) ? 1 : 0)
    assert.equal(app.all({ name: key }).length, 0); assert.ok(!button('confirm'))
    await click('remove'); await click('cancel'); assert.equal(calls.length, 2)
    await click('remove'); await click('confirm-remove')
    assert.deepEqual(calls[2], { kind, action: 'remove', name, confirmed: true })
    assert.equal(changes.length, 3); assert.match(text(), /已从本空间撤下/); assert.ok(!button('remove'))
    await switchTo(kind, 'en'); assert.doesNotMatch(text(), /\p{Script=Han}/u); assert.equal(calls.length, 3)
  })
}

test('plugin: invalid JSON never leaves the editor, changing source or content voids consent', async t => {
  const { calls, change, click, button, text, field } = await mount(t, 'plugin', () => result())
  await click('add'); await click('example')
  for (const bad of ['{"do-not-echo":', 'null', '42', '[]', '{}', '{"a":{}}']) {
    await change('files', bad); await click('review')
    assert.equal(field('files')['aria-invalid'], true); assert.ok(!button('confirm')); assert.equal(calls.length, 1)
  }
  await change('files', ''); await click('example'); await click('review')
  await change('source', 'dir'); assert.ok(!button('confirm')); assert.match(text(), /Plugin folder/)
  await change('dir', 'project/demo'); await click('review'); await change('name', 'dsh-sample')
  assert.ok(!button('confirm')); await click('review'); await click('confirm')
  assert.deepEqual(calls[1], { kind: 'plugin', action: 'install', name: 'dsh-sample', dir: 'project/demo', confirmed: true })
})

test('MCP: skip disabled mirrors only, keep unmanaged entries read-only and payloads separate', async t => {
  const items = [
    { name: 'skip-me', mirrored: true, state: 'disabled' },
    { name: 'active', mirrored: true, state: 'loaded', removable: false, transport: 'streamable-http', description: '主端镜像 / Main mirror' },
    { name: 'not-managed', state: 'disabled', removable: false },
    { name: 'local', state: 'error', removable: true, code: 'not-public', serverConfig: { args: ['hidden'] } },
  ]
  const { text, calls, changes, all, click, change } = await mount(t, 'mcp', () => result(items))
  assert.equal(changes[0].items.length, 4); assert.doesNotMatch(text(), /skip-me|not-public|hidden/)
  assert.match(text(), /active/); assert.match(text(), /not-managed/); assert.match(text(), /Failed to load/)
  assert.match(text(), /Main mirror · HTTP · mcp:active/); assert.doesNotMatch(text(), /\p{Script=Han}/u)
  assert.equal(all({ 'data-private-action': 'remove' }).length, 1)
  await click('add'); await click('example-stdio'); await change('name', 'active'); await click('review')
  assert.match(text(), /name is in use/); assert.equal(calls.length, 1)
  await change('name', 'new-stdio'); await click('review'); await click('confirm')
  assert.deepEqual(calls[1].serverConfig, { command: 'node', args: ['C:/project/server.mjs'] })
})

test('read-only inventory cannot offer changes, including access toggles', async t => {
  const { button, all, text, click, calls } = await mount(t, 'mcp', () => ({
    ...result([{ name: 'read-only', removable: true }]), readOnly: true,
  }))
  assert.ok(!button('add') && !button('remove')); assert.equal(all({ 'data-access': 'read-only' }).length, 0)
  assert.match(text(), /items are read-only/); await click('refresh'); assert.equal(calls.length, 2)
  assert.ok(calls.every(c => c.action === 'list'))
})

test('host-generated JavaScript descriptions follow the page language, user skill text stays verbatim', async t => {
  const { text, switchTo } = await mount(t, 'local_tool', () => result([{ name: 'spacejs_one', description: '本空间专属 JS 工具' }]))
  assert.match(text(), /Workspace-only JS tool/); assert.doesNotMatch(text(), /\p{Script=Han}/u)
  await switchTo('skill'); assert.match(text(), /本空间专属 JS 工具/)
})

test('bilingual plugin descriptions are localized without rewriting skill descriptions', async t => {
  const { text, switchTo } = await mount(t, 'plugin', () => result([{ name: 'dsh-example', description: '空间专属 / Workspace only' }]))
  assert.match(text(), /Workspace only/); assert.doesNotMatch(text(), /\p{Script=Han}/u)
  await switchTo('plugin', 'zh'); assert.doesNotMatch(text(), /Workspace only/)
  await switchTo('skill'); assert.match(text(), /空间专属 \/ Workspace only/)
})

test('errors are recoverable, failed installs preserve edits and retries require fresh consent', async t => {
  let reads = 0
  const { calls, changes, click, button, text, field } = await mount(t, 'skill', ({ action }) => {
    if (action === 'list') return ++reads === 1 ? { ok: false } : result()
    throw Error('Invalid skill description')
  })
  assert.match(text(), /Retry/); assert.ok(!button('add')); assert.equal(changes.length, 0)
  await click('refresh'); await click('add'); await click('example'); await click('review'); await click('confirm')
  assert.match(text(), /Invalid skill description/); assert.match(field('content').value, /review-notes/)
  assert.ok(!button('confirm')); await click('review'); await click('cancel')
  assert.equal(calls.length, 3); assert.equal(changes.length, 1)
})

test('late reads and writes do not bleed across pages; repeated submission is single-flight', async t => {
  let finishRead, finishWrite
  const { calls, changes, click, button, switchTo, text } = await mount(t, 'mcp', ({ kind, action }) => {
    if (kind === 'mcp') return new Promise(resolve => { finishRead = resolve })
    if (action === 'install') return new Promise(resolve => { finishWrite = resolve })
    return result()
  })
  assert.match(text(), /Loading list/); await switchTo('skill')
  await act(async () => finishRead(result([{ name: 'old-mcp' }])))
  assert.doesNotMatch(text(), /old-mcp/); assert.equal(changes.length, 1)
  await click('add'); await click('example'); await click('review')
  const confirm = button('confirm').props.onClick
  await act(async () => { void confirm(); void confirm() })
  assert.ok(button('confirm').props.disabled); assert.equal(calls.length, 3)
  await switchTo('plugin'); await act(async () => finishWrite(result([{ name: 'old-skill' }], true)))
  assert.doesNotMatch(text(), /old-skill|Changes pending|review-notes/); assert.equal(changes.length, 2)
})
