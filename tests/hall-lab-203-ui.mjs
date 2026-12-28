import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { act, create } from 'react-test-renderer'
import LabPanel from '../lib/hall/lab.client.js'
import { canManageLabs, newPolicy, policyPatch } from '../lib/instance-policy.js'

// In-memory hall transport only. No host, profile, terminal or network access.
const h = React.createElement
const id = 'lab-1234567812345678'
const base = { id, name: 'Trial', state: 'stopped', kind: 'kernel', ownership: 'managed', lifecycle: 'follow-dsh' }

async function mount(t, transport) {
  const calls = []
  const request = async args => { calls.push(structuredClone(args)); return transport(args) }
  let view
  await act(async () => { view = create(h(LabPanel, { React, h, request, lang: 'en' })) })
  t.after(async () => { await act(async () => { view.unmount() }) })
  const field = name => view.root.findByProps({ name })
  const button = name => view.root.findAllByType('button').find(b => b.children.includes(name))
  const click = async name => {
    const b = button(name)
    assert.ok(b && !b.props.disabled, name)
    await act(async () => { await b.props.onClick() })
  }
  const change = async (name, value) => {
    const input = field(name)
    assert.ok(!input.props.disabled, name)
    await act(async () => { await input.props.onChange({ target: { value, checked: value } }) })
  }
  return { calls, field, button, click, change, text: () => JSON.stringify(view.toJSON()) }
}

test('archive visibility, restore registration and retention use distinct operations', async t => {
  let row = { ...base, archived: '2026-12-28T01:02:03Z', state: 'archived' }
  const ui = await mount(t, args => {
    if (args.action === 'list') return { ok: true, labs: args.includeArchived || !row.archived ? [row] : [] }
    if (args.action === 'unarchive') row = { ...base }
    if (args.action === 'cleanup') row = { ...row, retention: args.ttlHours ? { ttlHours: args.ttlHours, expiresAt: '2026-12-29T01:02:03Z' } : null }
    return { ok: true, lab: row }
  })
  assert.deepEqual(ui.calls, [{ action: 'list' }])
  await ui.change('includeArchived', true)
  assert.equal(ui.button('Start'), undefined)
  await ui.click('Unarchive')
  assert.deepEqual(ui.calls.slice(-2), [{ action: 'unarchive', id }, { action: 'list', includeArchived: true }])
  for (const bad of ['', '0', '1.5', '2161']) {
    await ui.change('ttlHours', bad); assert.ok(ui.button('Set retention').props.disabled)
  }
  await ui.change('ttlHours', '24'); await ui.click('Set retention'); await ui.click('Confirm')
  assert.deepEqual(ui.calls.at(-2), { action: 'cleanup', id, cleanupMode: 'set_retention', ttlHours: 24, confirmed: true })
  assert.match(ui.text(), /Scheduled archive/)
  await ui.click('Clear retention'); await ui.click('Confirm')
  assert.equal(ui.calls.at(-2).ttlHours, 0)
  assert.equal(ui.button('Clear retention'), undefined)
})

test('cleanup previews the selected paths, cancels without writing and commits the exact list', async t => {
  const lab = { ...base, kind: 'replica', handoff: { deliverables: ['project/start.txt'] } }
  const ui = await mount(t, a => a.action === 'list' ? { ok: true, labs: [lab] } : {
    ok: true, lab, cleanupMode: a.cleanupMode, preview: !!a.preview, keepPaths: a.keepPaths || ['released-runtime'],
    removePaths: ['work/old'], cliNames: ['demo-cli'],
  })
  assert.equal(ui.field('keepPaths').props.value, 'project/start.txt')
  await ui.change('keepPaths', 'project/a b.txt\r\nproject/dist\nproject/dist\n')
  const payload = { action: 'cleanup', id, cleanupMode: 'keep_deliverables', keepPaths: ['project/a b.txt', 'project/dist'] }
  await ui.click('Keep deliverables only')
  assert.deepEqual(ui.calls.at(-1), { ...payload, preview: true })
  assert.match(ui.text(), /work\/old/); assert.match(ui.text(), /demo-cli/)
  assert.ok(ui.field('keepPaths').props.disabled)
  await ui.click('Cancel'); assert.equal(ui.calls.length, 2)
  await ui.click('Release runtime')
  assert.deepEqual(ui.calls.at(-1), { action: 'cleanup', id, cleanupMode: 'release_runtime', preview: true })
  await ui.click('Cancel'); await ui.click('Keep deliverables only'); await ui.click('Confirm')
  assert.deepEqual(ui.calls.at(-2), { ...payload, confirmed: true })
  assert.equal(ui.calls.filter(a => a.confirmed).length, 1)
})

test('main protection is global, confirmed, persisted and re-read even without labs', async t => {
  let allow = false
  const request = a => {
    if (a.action === 'list') return { ok: true, labs: [] }
    if (a.action === 'settings_set') allow = a.settings.allowLabModifyMain
    return { ok: true, settings: { allowLabModifyMain: allow } }
  }
  const ui = await mount(t, request)
  await ui.click('Main app protection'); await ui.change('allowLabModifyMain', true); await ui.click('Cancel')
  assert.equal(allow, false); assert.equal(ui.field('allowLabModifyMain').props.checked, false)
  await ui.change('allowLabModifyMain', true); await ui.click('Confirm')
  assert.deepEqual(ui.calls.slice(-2), [{ action: 'settings_set', settings: { allowLabModifyMain: true } }, { action: 'settings_get' }])
  const reopened = await mount(t, request)
  await reopened.click('Main app protection'); assert.equal(reopened.field('allowLabModifyMain').props.checked, true)
  allow = false; await ui.click('Refresh'); assert.equal(ui.field('allowLabModifyMain').props.checked, false)
})

test('lock remains read-only until takeover; release, lifecycle and task receipts stay separate from verification', async t => {
  let lab = { ...base, writeLock: { holder: { kind: 'space', id: 'ws-a', label: 'Space A' }, stale: true } }
  const ui = await mount(t, a => {
    if (a.action === 'list') return { ok: true, labs: [lab] }
    if (a.action === 'lock') lab = { ...lab, writeLock: a.lockAction === 'takeover' ? { holder: { kind: 'human', id: 'main' } } : null }
    if (a.action === 'set_handoff') lab = { ...lab, lifecycle: a.lifecycle }
    if (a.action === 'start') lab = { ...lab, state: 'running' }
    return { ok: true, lab, logs: ['locked-log'], comparison: { compared: false, matches: null, probes: {} },
      task: { output: 'task-result' }, queue: ['queue-result'], run: { passed: false, checks: [{ name: 'fixture', ok: false }] } }
  })
  assert.match(ui.text(), /Read-only/); assert.ok(ui.button('Start').props.disabled)
  await ui.click('View logs'); assert.match(ui.text(), /locked-log/)
  await ui.click('Take over lock'); await ui.click('Confirm'); await ui.click('Release lock'); await ui.click('Confirm')
  assert.deepEqual(ui.calls.slice(-2).map(a => a.lockAction), ['takeover', 'release'])
  await ui.change('lifecycle', 'resident'); await ui.click('Save lifecycle')
  assert.deepEqual(ui.calls.at(-1), { action: 'set_handoff', id, lifecycle: 'resident' })
  await ui.click('Start'); await ui.change('prompt', ' sample '); await ui.click('Run task')
  assert.deepEqual(ui.calls.at(-1), { action: 'task', id, input: { prompt: 'sample' } })
  assert.match(ui.text(), /task-result/); assert.match(ui.text(), /No verification recorded/)
  await ui.click('Process file queue'); await ui.click('Confirm')
  assert.deepEqual(ui.calls.at(-1), { action: 'queue', id }); assert.match(ui.text(), /queue-result/)
  await ui.click('Compare with source'); assert.match(ui.text(), /Not compared/); assert.doesNotMatch(ui.text(), /Compared items match/)
  await ui.click('Verify current instance'); await ui.click('Confirm'); assert.match(ui.text(), /Failed: /)
  assert.equal(ui.button('Test workspace plugin'), undefined)
})

test('source settings are opt-in; failed replicas offer rebuild and show only safe error codes', async t => {
  const lab = { ...base, kind: 'replica', buildState: 'failed', state: 'crashed', lastError: 'LAB_DESKTOP_SOURCE' }
  const ui = await mount(t, a => a.action === 'list' ? { ok: true, labs: [lab] } : a.action === 'retry_build'
    ? { ok: false, code: 'LAB_RETRY', error: 'private message' } : { ok: true, lab: { ...base, id: 'lab-aaaaaaaaaaaaaaaa' } })
  assert.match(ui.text(), /LAB_DESKTOP_SOURCE/)
  await ui.click('Retry build'); await ui.click('Confirm')
  assert.deepEqual(ui.calls.at(-1), { action: 'retry_build', id, confirmed: true })
  assert.match(ui.text(), /LAB_RETRY/); assert.doesNotMatch(ui.text(), /private message/)
  await ui.click('Refresh'); await ui.change('name', 'Copy'); await ui.change('source', 'main')
  await ui.change('locale', true); await ui.change('ui-theme', true); await ui.click('Create copy')
  assert.deepEqual(ui.calls.at(-1).profileSettings, ['locale', 'ui-theme'])
})

test('advanced lab opt-out survives tier changes and maps to a one-field patch, never an extra action bit', async t => {
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const client = read('../lib/client.js'), fragment = read('../tools/instance-panel.inc').trim()
  assert.ok(client.includes(fragment))
  const api = new Function('h', 'roleText', 'CompanionFields', fragment + '\nreturn {PolicyFields,policyFieldsPatch,policyFieldsValue}')(h, (zh, en) => en, () => null)
  const record = { id: 'ws-test', instancePolicy: newPolicy() }
  let draft = record.instancePolicy, view
  const render = () => h(api.PolicyFields, { value: draft, onChange: next => { draft = next } })
  await act(async () => { view = create(render()) })
  t.after(async () => { await act(async () => { view.unmount() }) })
  const toggle = () => view.root.findByProps({ 'data-policy-action': 'labsEnabled' })
  assert.equal(toggle().props.checked, true)
  for (const checked of [false, true]) {
    await act(async () => { toggle().props.onChange({ target: { checked } }) })
    const patch = api.policyFieldsPatch(record.instancePolicy, draft, false)
    assert.deepEqual(patch, { labsEnabled: checked })
    Object.assign(record, policyPatch(record, patch))
    assert.equal(canManageLabs(record), checked)
    assert.equal(Object.keys(record.instancePolicy.outboundActions).length, 4)
    draft = api.policyFieldsValue(record.instancePolicy, 'normal')
    await act(async () => { view.update(render()) }); assert.equal(toggle().props.checked, checked)
    if (!checked) {
      for (const level of ['collab', 'manage']) {
        await act(async () => { view.root.findByProps({ 'data-policy': 'outbound', 'data-value': level }).props.onClick(); view.update(render()) })
        assert.equal(toggle().props.disabled, level !== 'manage'); assert.equal(toggle().props.checked, false)
      }
    }
  }
})
