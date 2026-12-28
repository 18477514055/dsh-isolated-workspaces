import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { act, create } from 'react-test-renderer'
import LabPanel from '../lib/hall/lab.client.js'

const h = React.createElement
const id = 'lab-1234567812345678'
const createdAt = '2026-12-28T00:00:00Z'
const lab = { id, name: 'Trial', target: 'clean', plugins: [], includeWorkspace: true, sessionBridge: false,
  state: 'stopped', humanOpen: false, pid: null, createdAt, snapshots: [{ id: 'snapshot-a', createdAt }] }

async function mount(t, transport, lang = 'en') {
  const calls = []
  const request = async args => { calls.push(args); return transport(args) }
  let view
  await act(async () => { view = create(h(LabPanel, { React, h, lang, request })) })
  t.after(async () => { await act(async () => { view.unmount() }) })
  const button = text => view.root.findAllByType('button').find(b => b.children.includes(text))
  const click = async text => {
    assert.equal(button(text)?.props.disabled ?? (button(text) ? false : true), false, text)
    await act(async () => { await button(text).props.onClick() })
  }
  const change = async (name, value) => act(async () => {
    view.root.findByProps({ name }).props.onChange({ target: { value, checked: value } })
  })
  return { calls, click, change, button, text: () => JSON.stringify(view.toJSON()) }
}

test('entry only lists; creation explicitly selects packages without starting a host', async t => {
  const ui = await mount(t, args => args.action === 'list' ? { ok: true, labs: [] } : { ok: true, lab })
  assert.deepEqual(ui.calls, [{ action: 'list' }])
  assert.ok(ui.button('Create copy').props.disabled)
  await ui.change('name', ' Trial ')
  await ui.change('source', 'space')
  assert.ok(ui.button('Create copy').props.disabled)
  await ui.change('space', 'ws-demo')
  await ui.change('plugins', 'demo, demo, @scope/pkg')
  await ui.change('sessionBridge', true)
  await ui.click('Create copy')
  assert.deepEqual(ui.calls.slice(1), [{ action: 'create', name: 'Trial', target: 'ws-demo', plugins: ['demo', '@scope/pkg'], includeWorkspace: true, sessionBridge: true }])
})

test('restore review identifies snapshot; cancel is read-only; archive refreshes', async t => {
  let archived = false
  const ui = await mount(t, ({ action }) => {
    if (action === 'list') return { ok: true, labs: archived ? [] : [lab] }
    if (action === 'archive') archived = true
    return { ok: true, lab }
  }, 'zh')
  await ui.click('恢复'); await ui.click('取消')
  assert.equal(ui.calls.length, 1)
  await ui.click('恢复'); await ui.click('确认')
  assert.deepEqual(ui.calls.at(-1), { action: 'restore', id, snapshotId: 'snapshot-a', confirmed: true })
  await ui.click('归档'); await ui.click('确认')
  assert.deepEqual(ui.calls.slice(-2), [{ action: 'archive', id, confirmed: true }, { action: 'list' }])
  assert.match(ui.text(), /还没有实验室/)
})

test('embedded hall: compare scope and test results are distinct; no direct launch', async t => {
  const row = { ...lab, state: 'running' }
  const ui = await mount(t, ({ action }) => {
    if (action === 'list') return { ok: true, labs: [row] }
    if (action === 'compare') return { ok: true, lab: row, comparison: { matches: false, differences: ['Plugin delta'], limitations: ['No settings'] } }
    return { ok: true, lab: row, run: { at: createdAt, scope: 'Copy only', passed: false, checks: [{ name: 'Nested workspace', ok: false }] } }
  })
  assert.ok(ui.button('Open lab').props.disabled)
  assert.ok(ui.button('Restore').props.disabled)
  await ui.click('Compare with source')
  assert.match(ui.text(), /Plugin delta/); assert.match(ui.text(), /No settings/)
  await ui.click('Test workspace plugin'); await ui.click('Confirm')
  assert.deepEqual(ui.calls.at(-1), { action: 'verify', id })
  assert.match(ui.text(), /Nested workspace/); assert.match(ui.text(), /Copy only/)
  assert.doesNotMatch(ui.text(), /Plugin delta/)
})

test('standalone shell gets only the lab ID; an open window blocks interruption', async t => {
  const previous = globalThis.window
  const opened = []
  globalThis.window = { dshHallShell: { openLab: async (...args) => { opened.push(args); return { ok: true } } } }
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous })
  const ui = await mount(t, () => ({ ok: true, labs: [{ ...lab, state: 'running', humanOpen: !!opened.length }] }))
  await ui.click('Open lab')
  assert.deepEqual(opened, [[id]])
  assert.deepEqual(ui.calls, [{ action: 'list' }, { action: 'list' }])
  for (const label of ['Stop', 'Restart', 'Test workspace plugin']) assert.ok(ui.button(label).props.disabled)
})

test('busy guard prevents duplicate writes and unknown outcomes require refresh', async t => {
  let rejectStart
  const ui = await mount(t, ({ action }) => action === 'list' ? { ok: true, labs: [lab] } : new Promise((_, reject) => { rejectStart = reject }))
  const start = ui.button('Start').props.onClick
  let first
  await act(async () => { first = start(); await start() })
  assert.equal(ui.calls.length, 2)
  assert.ok(ui.button('Refresh').props.disabled)
  await act(async () => { rejectStart(Error('private transport data')); await first })
  assert.doesNotMatch(ui.text(), /private transport data/)
  assert.ok(ui.button('Start').props.disabled)
  await ui.click('Refresh')
  assert.equal(ui.button('Start').props.disabled, false)
})
