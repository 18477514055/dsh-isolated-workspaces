// node --test tests/studio-dashboard.mjs — temporary spaces, actual React and deterministic local flows.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import React from 'react'
import renderer from 'react-test-renderer'
import { createModule } from '../lib/studio/dashboard.js'
import { createModule as flowModule } from '../lib/studio/flows.js'
import Panel from '../lib/studio/dashboard.client.js'

const human = { source: 'ui', sessionId: 'alpha' }
const ai = { source: 'ai', sessionId: 'alpha' }
const { create, act } = renderer
function fixture(t, spaceId = 'ws-one') {
  const spaceHome = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-dashboard-'))
  t.after(() => fs.rmSync(spaceHome, { recursive: true, force: true }))
  const modules = {
    knowledge: { dispatch: async () => ({ ok: true, enabled: true, referenceCount: 8, ruleCount: 2, pendingCount: 1, privateData: 'hidden' }) },
    presets: { dispatch: async () => ({ ok: true, count: 4, registered: 3, privateData: 'hidden' }) },
  }
  const env = { spaceId, spaceHome, module: key => modules[key], getSpaceRecord: () => ({ name: '临时空间' }), isAdvanced: () => true }
  modules.flows = flowModule(env)
  const { dispatch } = createModule(env)
  const api = args => dispatch(args, human)
  const file = path.join(spaceHome, 'studio', 'dashboard', 'layout.json')
  return { env, spaceHome, file, api, dispatch, modules }
}

test('layout is lazy; preview, revision conflict, restart, undo/redo and space boundaries', async t => {
  const a = fixture(t), b = fixture(t, 'ws-two')
  const initial = await a.api({ action: 'layout' })
  assert.equal(initial.revision, 0)
  assert.deepEqual(fs.readdirSync(a.spaceHome), [])
  const config = { name: '书稿', icon: '稿', color: '#2F437C', home: 'knowledge', sidebar: ['knowledge'],
    shortcuts: { knowledge: 'Alt+Shift+2' }, panels: ['history'], quick: ['presets'] }
  const diff = await a.dispatch({ action: 'preview', config, revision: 0 }, ai)
  assert.equal(diff.changes.length, Object.keys(config).length)
  assert.equal(fs.existsSync(a.file), false)
  const { revision, changes } = await a.dispatch({ action: 'save', config, revision: 0 }, ai)
  assert.deepEqual(changes, diff.changes)
  assert.equal(revision, 1)
  const reopened = createModule(a.env)
  const read = await reopened.dispatch({ action: 'layout' })
  assert.equal(read.config.color, '#2f437c')
  assert.equal(read.config.home, 'knowledge')
  assert.equal(read.config.panels, undefined)
  assert.deepEqual(await b.api({ action: 'layout' }), initial)
  await assert.rejects(a.api({ action: 'save', revision: 0, config: { name: 'stale' } }), /revision/)
  await assert.rejects(a.api({ action: 'undo' }), /revision/)
  assert.equal((await a.api({ action: 'undo', revision })).config.name, '')
  assert.equal((await a.api({ action: 'undo', revision: 2 })).config.name, '书稿')
  assert.equal((await a.api({ action: 'save', revision: 3, config: { name: '书稿' } })).revision, 3)
  a.env.isAdvanced = () => false
  await assert.rejects(a.api({ action: 'save', revision: 3, config }), /Advanced/)
  await assert.rejects(a.api({ action: 'layout' }), /Advanced/)
  a.env.isAdvanced = () => true
  assert.equal((await a.api({ action: 'layout' })).revision, 3)
})

test('invalid settings, links, busy writers and broken files fail closed', async t => {
  const a = fixture(t), outside = fixture(t)
  const save = config => a.api({ action: 'save', revision: 0, config })
  for (const config of [null, { color: 'url()' }, { icon: 'ab' }, { name: 'text\u202e' }, { home: 'teams' },
    { sidebar: ['dashboard'] }, { quick: ['roles', 'roles'] }, { panels: ['unknown'] }, { flowIds: ['../'] },
    { shortcuts: { roles: 'Alt+Shift+3', presets: 'Alt+Shift+3' } }, { shortcuts: { flows: 'Ctrl+W' } },
    { name: 'token=example' }, { command: 'echo' }, JSON.parse('{"__proto__":{}}')]) await assert.rejects(save(config))
  assert.equal(fs.existsSync(a.file), false)
  const b = fixture(t)
  fs.symlinkSync(outside.spaceHome, path.join(b.spaceHome, 'studio'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(b.api({ action: 'save', revision: 0, config: {} }), /link/)
  await assert.rejects(b.api({ action: 'list' }), /link/)
  assert.deepEqual(fs.readdirSync(outside.spaceHome), [])
  fs.writeFileSync(`${a.file}.lock`, '')
  await assert.rejects(save({ name: 'new' }))
  fs.unlinkSync(`${a.file}.lock`)
  fs.writeFileSync(a.file, '{bad')
  await assert.rejects(save({ name: 'new' }))
  assert.equal(fs.readFileSync(a.file, 'utf8'), '{bad')
  fs.linkSync(a.file, path.join(a.spaceHome, 'another'))
  await assert.rejects(a.api({ action: 'layout' }), /link/)
})

test('summary failures are isolated; caller identity survives the flow bridge and arbitrary options do not', async t => {
  const a = fixture(t)
  a.modules.knowledge.dispatch = () => { throw Error('privateData') }
  const view = await a.api({ action: 'list' })
  assert.deepEqual(view.unavailable, ['knowledge'])
  assert.deepEqual(view.presets, { count: 4, registered: 3 })
  assert.doesNotMatch(JSON.stringify(view), /privateData/)
  const calls = []
  a.modules.flows.dispatch = (args, caller) => {
    calls.push({ args, caller })
    return { ok: true, run: { id: 'run-example', flowId: 'flow-example', status: 'paused', trace: 'privateData' } }
  }
  const args = { action: 'run', id: 'flow-example', version: 3, inputs: {} }
  const res = await a.dispatch({ ...args, source: 'ui', sessionId: 'other', confirm: true, step: true }, ai)
  assert.equal(res.run.status, 'paused')
  assert.equal(res.run.trace, undefined)
  assert.equal(calls[0].caller, ai)
  assert.deepEqual(calls[0].args, args)
  await assert.rejects(a.dispatch(args), /caller/)
  await assert.rejects(a.dispatch({ ...args, version: undefined }, ai), /version/)
  assert.equal(calls.length, 1)
})

async function mount(t, a, lang = 'zh') {
  const calls = [], nav = []
  const api = args => { calls.push(args); return a.api(args) }
  const props = { React, h: React.createElement, api, lang, spaceId: a.env.spaceId, sessionId: human.sessionId, navigate: key => nav.push(key) }
  let view
  await act(async () => { view = create(React.createElement(Panel, props)) })
  t.after(() => act(async () => view.unmount()))
  const byName = name => view.root.findByProps({ name })
  const change = (name, value) => act(async () => byName(name).props.onChange({ target: { value } }))
  const click = label => act(async () => {
    const button = view.root.findAllByType('button').find(b => b.children.includes(label) || b.props['aria-label'] === label)
    assert.ok(button && !button.props.disabled, `Expected enabled ${label}`)
    await button.props.onClick()
  })
  return { view, click, change, calls, nav, byName, text: () => JSON.stringify(view.toJSON()) }
}

test('React navigation and layout editor: preview, reorder, shortcuts, conflict retains draft, and undo', async t => {
  const a = fixture(t), f = await mount(t, a, 'en')
  assert.match(f.text(), /8 references, 2 rules, 1 pending/)
  for (const label of ['Roles', 'Flows', 'Presets', 'Knowledge']) await f.click(label)
  assert.deepEqual(f.nav, ['roles', 'flows', 'presets', 'knowledge'])
  await f.click('Customize')
  await f.change('name', 'Atlas')
  await f.change('home', 'flows')
  await f.change('quick.knowledge', true)
  await f.change('shortcuts.knowledge', 'Alt+Shift+7')
  await f.click('Up Recent runs')
  await f.click('Review changes')
  assert.equal(fs.existsSync(a.file), false)
  await f.click('Save layout')
  const { config } = await a.api({ action: 'list' })
  assert.equal(config.name, 'Atlas')
  assert.equal(config.home, 'flows')
  assert.equal(config.shortcuts.knowledge, 'Alt+Shift+7')
  assert.deepEqual(config.panels.slice(-2), ['history', 'forms'])
  assert.match(f.text(), /Alt\+Shift\+7/)
  await f.click('Undo layout')
  await f.click('Customize')
  await f.change('name', 'Edited')
  await f.click('Review changes')
  await a.dispatch({ action: 'save', revision: 2, config: { name: 'Parallel' } }, ai)
  await f.click('Save layout')
  assert.match(f.text(), /revision conflict/)
  assert.equal(f.byName('name').props.value, 'Edited')
  await f.click('Cancel'); await f.click('Refresh')
  assert.match(f.text(), /Parallel/)
})

test('React generated form → real flow preview → explicit execution; no automatic run, stale version refused', async t => {
  const a = fixture(t)
  const data = { name: '摘录', fields: [
    { key: 'body', label: '正文', type: 'text', required: true }, { key: 'n', label: '数量', type: 'number' },
    { key: 'keep', label: '保留', type: 'boolean', default: true }, { key: 'tags', label: '标签', type: 'json' },
    { key: 'mode', label: '方式', type: 'select', options: ['a', 'b'] },
  ], nodes: [{ id: 'copy', op: 'value', from: 'input.body' }] }
  const saved = await a.modules.flows.dispatch({ action: 'save', revision: 0, data }, human)
  await a.api({ action: 'save', revision: 0, config: { flowIds: [saved.item.id] } })
  const f = await mount(t, a)
  await f.click('预览步骤')
  assert.match(f.text(), /正文: 必填/)
  const file = new Blob(['仅用于测试'])
  await act(async () => f.view.root.findAllByProps({ type: 'file' })[0].props.onChange({ target: { files: [file] } }))
  await f.change('n', '0'); await f.change('mode', 'b'); await f.change('keep', 'false')
  await f.change('tags', '{bad'); await f.click('预览步骤')
  assert.match(f.text(), /请检查 JSON/)
  await f.change('tags', '[1,2]'); await f.click('预览步骤')
  assert.equal(f.calls.at(-1).action, 'previewFlow')
  assert.deepEqual(f.calls.at(-1).inputs, { body: '仅用于测试', n: 0, mode: 'b', keep: false, tags: [1, 2] })
  assert.deepEqual((await a.api({ action: 'list' })).runs, [])
  await f.click('确认运行')
  assert.match(f.text(), /已完成/)
  assert.equal(f.view.root.findByType('pre').children[0], '仅用于测试')
  assert.equal((await a.api({ action: 'list' })).runs.length, 1)
  assert.equal((await a.dispatch({ action: 'list' }, ai)).runs.length, 0)
  assert.doesNotMatch(fs.readFileSync(a.file, 'utf8'), /仅用于测试/)
  await f.click('预览步骤')
  await a.modules.flows.dispatch({ action: 'save', revision: 1, id: saved.item.id, version: 1, data }, human)
  await f.click('确认运行')
  assert.match(f.text(), /版本已变化/)
  assert.equal((await a.api({ action: 'list' })).runs.length, 1)
})
