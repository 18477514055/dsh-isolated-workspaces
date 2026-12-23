import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import React from 'react'
import {act, create} from 'react-test-renderer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const testsDir = path.dirname(fileURLToPath(import.meta.url))
const fragmentPath = path.join(testsDir, '..', 'tools', 'instance-panel.inc')
const source = fs.readFileSync(fragmentPath, 'utf8')

function load(lang = 'zh') {
  const roleText = (zh, en) => (lang === 'en' ? en : zh)
  const h = React.createElement
  // Same shape as lead's inline step: declarations live inside a function scope.
  const build = new Function('h', 'React', 'roleText', source + '\nreturn { InstancePolicyPanel: InstancePolicyPanel, CreationChooser: CreationChooser }')
  return build(h, React, roleText)
}

function clean(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) }
function txt(view) { return JSON.stringify(view.toJSON()) }
function tick() { return new Promise(resolve => setImmediate(resolve)) }

async function mount(t, element) {
  let view
  await act(async () => { view = create(element) })
  t.after(async () => { await act(async () => { view?.unmount() }) })
  for (let i = 0; i < 3; i++) await act(async () => { await tick() })
  return view
}
async function settle() {
  for (let i = 0; i < 3; i++) await act(async () => { await tick() })
}

function policyButton(view, kind, value) {
  return view.root.find(n => n.type === 'button' && n.props['data-policy'] === kind && n.props['data-value'] === value)
}
function modeButton(view, id) {
  return view.root.find(n => n.type === 'button' && n.props['data-mode'] === id)
}
function feature(view, key) { return view.root.findByProps({ 'data-feature': key }) }
async function clickSave(view) {
  await act(async () => {
    view.root.findByProps({ 'data-action': 'save-policy' }).props.onClick()
  })
  await settle()
}

const NEW_FEATURES = { guide: true, context: false, gate: 'off', ledger: 'off', hub: 'off', preset: 'off', roles: false, knowledge: false, flows: false, preferences: false }
const LEGACY_FEATURES = { guide: true, context: true, gate: 'auto', ledger: 'builtin', hub: 'external', preset: 'auto', roles: true, knowledge: true, flows: true, preferences: true }

test('InstancePolicyPanel controlled mode is pure, defaults to collab/open/guide and emits the next standard policy', async t => {
  const { InstancePolicyPanel } = load('zh')
  const calls = []
  const emitted = []
  const request = (...args) => { calls.push(args); throw new Error('controlled mode must not request') }
  const onChange = next => { emitted.push(next) }
  const props = { request, spaceId: 'ws-a', onChange }

  let view = await mount(t, React.createElement(InstancePolicyPanel, props))
  assert.equal(calls.length, 0, 'controlled panel must not call request')
  assert.equal(emitted.length, 0, 'mounting is not an edit')
  let text = txt(view)
  assert.match(text, /实例策略/)
  assert.match(text, /对外能力/)
  assert.match(text, /入站保护/)
  assert.match(text, /增强功能/)
  assert.doesNotMatch(text, /旧版沿用/)

  // New-space defaults: collab / open / only guide on, ledger autoInit is not part of this policy.
  assert.equal(policyButton(view, 'outbound', 'collab').props['aria-pressed'], true)
  assert.equal(policyButton(view, 'outbound', 'self').props['aria-pressed'], false)
  assert.equal(policyButton(view, 'outbound', 'manage').props['aria-pressed'], false)
  assert.equal(policyButton(view, 'inbound', 'open').props['aria-pressed'], true)
  assert.equal(policyButton(view, 'inbound', 'protected').props['aria-pressed'], false)
  assert.equal(policyButton(view, 'inbound', 'hidden').props['aria-pressed'], false)
  assert.equal(feature(view, 'guide').props.checked, true)
  for (const key of ['context', 'roles', 'knowledge', 'flows', 'preferences']) assert.equal(feature(view, key).props.checked, false, key)
  for (const key of ['gate', 'ledger', 'hub', 'preset']) assert.equal(feature(view, key).props.value, 'off', key)

  // Toggle context -> parent receives a complete copy, the original object is untouched.
  const expected1 = { outbound: 'collab', inbound: 'open', features: { ...NEW_FEATURES, context: true }, legacy: false }
  await act(async () => { feature(view, 'context').props.onChange({ target: { checked: true } }) })
  assert.equal(emitted.length, 1)
  assert.deepEqual(clean(emitted[0]), expected1)
  assert.equal(calls.length, 0)
  assert.equal(feature(view, 'context').props.checked, false, 'the component stays controlled until the parent passes the new value back')

  await act(async () => { view.update(React.createElement(InstancePolicyPanel, { ...props, initial: emitted.at(-1) })) })
  assert.equal(feature(view, 'context').props.checked, true)

  // Inbound radio -> hidden.
  await act(async () => { policyButton(view, 'inbound', 'hidden').props.onClick() })
  const expected2 = { ...expected1, inbound: 'hidden' }
  assert.deepEqual(clean(emitted.at(-1)), expected2)
  await act(async () => { view.update(React.createElement(InstancePolicyPanel, { ...props, initial: emitted.at(-1) })) })
  assert.equal(policyButton(view, 'inbound', 'hidden').props['aria-pressed'], true)

  // Gate select -> auto.
  await act(async () => { feature(view, 'gate').props.onChange({ target: { value: 'auto' } }) })
  const expected3 = { ...expected2, features: { ...expected2.features, gate: 'auto' } }
  assert.deepEqual(clean(emitted.at(-1)), expected3)
  await act(async () => { view.update(React.createElement(InstancePolicyPanel, { ...props, initial: emitted.at(-1) })) })

  // Outbound -> self.
  await act(async () => { policyButton(view, 'outbound', 'self').props.onClick() })
  const expected4 = { ...expected3, outbound: 'self' }
  assert.deepEqual(clean(emitted.at(-1)), expected4)
  assert.equal(calls.length, 0)
  assert.equal(emitted.length, 4)

  // No save footer is offered in wizard (controlled) mode, and all edits remain pure.
  assert.equal(view.root.findAllByProps({ 'data-action': 'save-policy' }).length, 0)
})

test('legacy policy loads from GET, shows 旧版沿用 and only clears it after a successful standard POST', async t => {
  const { InstancePolicyPanel } = load('zh')
  const legacyPolicy = { outbound: 'manage', inbound: 'open', features: { ...LEGACY_FEATURES }, legacy: true }
  let server = clean(legacyPolicy)
  const calls = []
  let failNext = null
  async function request(route, body) {
    calls.push({ route, body: clean(body), argc: arguments.length })
    assert.equal(route, '/instance-policy')
    if (arguments.length === 1) return { ok: true, policy: clean(server) }
    if (failNext) { const error = failNext; failNext = null; throw error }
    server = { ...clean(body.instancePolicy), legacy: false }
    return { ok: true, policy: clean(server) }
  }

  const view = await mount(t, React.createElement(InstancePolicyPanel, { request, spaceId: 'ws-legacy' }))
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], { route: '/instance-policy', body: undefined, argc: 1 }, 'GET carries no body')

  let text = txt(view)
  assert.match(text, /旧版沿用/)
  assert.match(text, /旧版行为/)
  assert.equal(view.root.findByProps({ 'data-panel': 'instance-policy' }).props['data-legacy'], 'true')
  assert.equal(view.root.findByProps({ 'data-legacy-badge': 'true' }).props.children, '旧版沿用')
  assert.equal(view.root.findByProps({ 'data-legacy-notice': 'true' }).props.role, 'note')

  // Values returned by policyOf are shown as-is.
  assert.equal(policyButton(view, 'outbound', 'manage').props['aria-pressed'], true)
  assert.equal(policyButton(view, 'inbound', 'open').props['aria-pressed'], true)
  for (const key of ['guide', 'context', 'roles', 'knowledge', 'flows', 'preferences']) assert.equal(feature(view, key).props.checked, true, key)
  assert.equal(feature(view, 'gate').props.value, 'auto')
  assert.equal(feature(view, 'ledger').props.value, 'builtin')
  assert.equal(feature(view, 'hub').props.value, 'external')
  assert.equal(feature(view, 'preset').props.value, 'auto')

  const saveButton = () => view.root.findByProps({ 'data-action': 'save-policy' })
  assert.equal(saveButton().props.disabled, true, 'save is disabled before an edit')

  await act(async () => { feature(view, 'context').props.onChange({ target: { checked: false } }) })
  await act(async () => { policyButton(view, 'outbound', 'self').props.onClick() })
  assert.equal(saveButton().props.disabled, false)
  assert.match(txt(view), /旧版沿用/, 'the stored legacy marker stays until save succeeds')

  // A failed save is announced, retains the draft and keeps the legacy marker.
  failNext = new Error('mock save failure')
  await clickSave(view)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].argc, 2)
  assert.deepEqual(clean(calls[1].body), { instancePolicy: { outbound: 'self', inbound: 'open', features: { ...LEGACY_FEATURES, context: false } } })
  const alert = view.root.findByProps({ role: 'alert' })
  assert.equal(alert.props['data-error'], 'save')
  assert.equal(alert.props.children, 'mock save failure')
  assert.equal(policyButton(view, 'outbound', 'self').props['aria-pressed'], true, 'draft survives failure')
  assert.equal(feature(view, 'context').props.checked, false)
  assert.equal(saveButton().props.disabled, false)
  assert.match(txt(view), /旧版沿用/)

  // Successful save posts only the unified fields (never legacy) and refreshes the view.
  await clickSave(view)
  assert.equal(calls.length, 3)
  const posted = calls[2].body
  assert.deepEqual(Object.keys(posted), ['instancePolicy'])
  assert.deepEqual(Object.keys(posted.instancePolicy).sort(), ['features', 'inbound', 'outbound'])
  assert.equal('legacy' in posted.instancePolicy, false)
  assert.equal('legacy' in posted.instancePolicy.features, false)
  assert.deepEqual(clean(posted.instancePolicy), { outbound: 'self', inbound: 'open', features: { ...LEGACY_FEATURES, context: false } })
  assert.equal(view.root.findAllByProps({ 'data-legacy-badge': 'true' }).length, 0)
  assert.equal(view.root.findByProps({ 'data-panel': 'instance-policy' }).props['data-legacy'], 'false')
  assert.equal(saveButton().props.disabled, true)
  const status = view.root.findByProps({ 'data-status': 'policy' })
  assert.equal(status.props.role, 'status')
  assert.match(JSON.stringify(status.children), /已保存/)
  assert.equal(feature(view, 'context').props.checked, false)
  assert.equal(policyButton(view, 'outbound', 'self').props['aria-pressed'], true)
})

test('main panel exposes only the whitelisted enhancements and posts only features', async t => {
  const { InstancePolicyPanel } = load('zh')
  const serverPolicy = { outbound: 'manage', inbound: 'hidden', features: { guide: true, context: true, gate: 'builtin', ledger: 'off', hub: 'external', preset: 'auto', roles: true, knowledge: false, flows: true, preferences: false }, legacy: false }
  const calls = []
  async function request(route, body) {
    calls.push({ route, body: clean(body), argc: arguments.length })
    if (arguments.length === 1) return { ok: true, policy: clean(serverPolicy) }
    return { ok: true, needsReload: true, policy: { ...clean(body.instancePolicy), legacy: false } }
  }

  const view = await mount(t, React.createElement(InstancePolicyPanel, { request, spaceId: 'main' }))
  assert.equal(calls.length, 1)
  const root = view.root.findByProps({ 'data-panel': 'instance-policy' })
  assert.equal(root.props['data-main'], 'true')
  assert.match(txt(view), /主端增强设置/)

  // Permission controls and whole outbound/inbound sections are absent on the main side.
  assert.equal(view.root.findAll(n => n.type === 'button' && n.props['data-policy'] !== undefined).length, 0)
  assert.equal(view.root.findAllByProps({ 'data-section': 'outbound' }).length, 0)
  assert.equal(view.root.findAllByProps({ 'data-section': 'inbound' }).length, 0)
  assert.equal(view.root.findAllByProps({ 'data-section': 'features' }).length, 1)
  assert.equal(view.root.findAll(n => (n.type === 'input' || n.type === 'select') && n.props['data-feature']).length, 10)

  // All feature values still come from the server policy.
  assert.equal(feature(view, 'context').props.checked, true)
  assert.equal(feature(view, 'gate').props.value, 'builtin')
  assert.equal(feature(view, 'hub').props.value, 'external')
  assert.equal(feature(view, 'preset').props.value, 'auto')
  assert.equal(feature(view, 'roles').props.checked, true)
  assert.equal(feature(view, 'knowledge').props.checked, false)
  assert.equal(feature(view, 'flows').props.checked, true)

  await act(async () => { feature(view, 'gate').props.onChange({ target: { value: 'auto' } }) })
  await act(async () => { feature(view, 'context').props.onChange({ target: { checked: false } }) })
  assert.equal(view.root.findByProps({ 'data-action': 'save-policy' }).props.disabled, false)
  await clickSave(view)

  assert.equal(calls.length, 2)
  assert.equal(calls[1].argc, 2)
  assert.equal(calls[1].route, '/instance-policy')
  assert.deepEqual(Object.keys(calls[1].body), ['instancePolicy'])
  assert.deepEqual(Object.keys(calls[1].body.instancePolicy), ['features'], 'main POST must only carry the features whitelist')
  assert.equal('outbound' in calls[1].body.instancePolicy, false)
  assert.equal('inbound' in calls[1].body.instancePolicy, false)
  assert.equal('legacy' in calls[1].body.instancePolicy, false)
  assert.deepEqual(calls[1].body.instancePolicy.features, { ...serverPolicy.features, gate: 'auto', context: false })

  const status = view.root.findByProps({ 'data-status': 'policy' })
  assert.match(JSON.stringify(status.children), /已保存/)
  assert.match(JSON.stringify(status.children), /手动重载/)
  assert.equal(feature(view, 'gate').props.value, 'auto')
  assert.equal(feature(view, 'context').props.checked, false)
  assert.equal(view.root.findAllByProps({ 'data-section': 'outbound' }).length, 0, 'main stays permission-free after save')
})

test('English policy UI is fully translated, announced and labelled; legacy english badge is visible', async t => {
  const { InstancePolicyPanel } = load('en')
  const view = await mount(t, React.createElement(InstancePolicyPanel, { spaceId: 'ws-en', onChange: () => {} }))
  const text = txt(view)
  for (const phrase of ['Instance policy', 'Outbound ability', 'Inbound protection', 'Enhancements', 'Self only', 'Collaborate across workspaces', 'Collaborate and manage', 'Protected', 'Hidden', 'Management guide & routing hints', 'Tool gate', 'Project ledger']) assert.match(text, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), phrase)
  assert.doesNotMatch(text, /[\u3400-\u9fff]/, 'English mode must not leak Chinese copy')
  assert.equal(view.root.findByProps({ 'data-panel': 'instance-policy' }).props['aria-label'], 'Instance policy')

  const legends = view.root.findAllByType('legend').map(node => [].concat(node.props.children).join(''))
  assert.deepEqual(legends, ['Outbound ability', 'Inbound protection', 'Enhancements'])

  const controls = view.root.findAll(n => (n.type === 'input' || n.type === 'select') && n.props['data-feature'])
  assert.equal(controls.length, 10)
  for (const control of controls) {
    assert.equal(control.props['aria-describedby'] !== undefined, true)
    assert.equal(view.root.findAll(n => n.type === 'label' && n.props.htmlFor === control.props.id).length, 1, 'one label per control')
    assert.equal(view.root.findAllByProps({ id: control.props['aria-describedby'] }).length, 1, 'description exists')
  }

  const cards = view.root.findAll(n => n.type === 'button' && n.props['data-policy'] !== undefined)
  assert.equal(cards.length, 6)
  for (const card of cards) {
    assert.equal(card.props.type, 'button')
    assert.equal(typeof card.props['aria-pressed'], 'boolean')
    assert.equal(typeof card.props.onClick, 'function')
  }
  assert.equal(cards.filter(card => card.props['aria-pressed'] === true).length, 2, 'one pressed card in each radio-like group')

  const inherited = []
  const legacy = await mount(t, React.createElement(InstancePolicyPanel, { spaceId: 'ws-old', initial: { outbound: 'manage', inbound: 'open', features: {}, legacy: true }, onChange: next => inherited.push(next) }))
  assert.match(txt(legacy), /Legacy behavior/)
  assert.match(txt(legacy), /Outbound ability/)
  assert.doesNotMatch(txt(legacy), /[\u3400-\u9fff]/)
  assert.equal(legacy.root.findByProps({ 'data-legacy-badge': 'true' }).props.children, 'Legacy behavior')
  await act(async () => { policyButton(legacy, 'outbound', 'self').props.onClick() })
  assert.equal(inherited.length, 1)
  assert.equal(inherited[0].legacy, false, 'a controlled wizard edit emits a fresh policy instead of keeping legacy')
  assert.equal(inherited[0].outbound, 'self')
  assert.equal(inherited[0].features.guide, true)
  assert.equal(inherited[0].features.gate, 'auto')
})

test('load failure is announced with role=alert, keeps controls absent and retry loads the server policy', async t => {
  const { InstancePolicyPanel } = load('en')
  let fail = true
  let gets = 0
  const good = { outbound: 'self', inbound: 'protected', features: { guide: false, context: true, gate: 'builtin', ledger: 'off', hub: 'auto', preset: 'external', roles: true, knowledge: false, flows: true, preferences: false }, legacy: false }
  async function request(route, body) {
    if (arguments.length === 1) {
      gets++
      if (fail) { fail = false; throw new Error('mock offline') }
      return { ok: true, policy: clean(good) }
    }
    return { ok: true }
  }
  const view = await mount(t, React.createElement(InstancePolicyPanel, { request, spaceId: 'ws-e' }))
  assert.equal(gets, 1)
  assert.equal(view.root.findAllByProps({ 'data-feature': 'context' }).length, 0, 'no editable controls before policy is known')
  const alert = view.root.findByProps({ role: 'alert' })
  assert.equal(alert.props['data-error'], 'load')
  assert.equal(alert.props.children, 'mock offline')
  assert.equal(view.root.findByProps({ 'data-panel': 'instance-policy' }).props['aria-label'], 'Instance policy')

  await act(async () => {
    view.root.findByProps({ 'data-action': 'retry-policy' }).props.onClick()
  })
  await settle()
  assert.equal(gets, 2)
  assert.equal(view.root.findAll(n => n.props.role === 'alert').length, 0, 'the error alert is cleared after retry succeeds')
  assert.equal(feature(view, 'context').props.checked, true)
  assert.equal(feature(view, 'guide').props.checked, false)
  assert.equal(feature(view, 'hub').props.value, 'auto')
  assert.equal(policyButton(view, 'outbound', 'self').props['aria-pressed'], true)
  assert.equal(policyButton(view, 'inbound', 'protected').props['aria-pressed'], true)
  assert.match(txt(view), /Instance policy/)
  assert.doesNotMatch(txt(view), /[\u3400-\u9fff]/)
})

test('CreationChooser is a controlled four-way picker; copy mode lists active sources and shows inherited policy', async t => {
  const { CreationChooser } = load('zh')
  const selected = []
  const sources = []
  const spaces = [
    { id: 'ws-a', name: '编辑部', instancePolicy: { outbound: 'collab', inbound: 'hidden', features: { ...NEW_FEATURES }, legacy: false } },
    { id: 'ws-old', name: '旧空间' },
    { id: 'ws-arch', name: '归档', archived: true }
  ]
  const base = { spaces, onSelect: id => selected.push(id), onSource: id => sources.push(id) }

  let view = await mount(t, React.createElement(CreationChooser, { ...base, mode: 'quick', copyFrom: '' }))
  let cards = view.root.findAll(n => n.type === 'button' && n.props['data-mode'])
  assert.deepEqual(cards.map(c => c.props['data-mode']), ['quick', 'custom', 'template', 'copy'])
  for (const card of cards) { assert.equal(card.props.type, 'button'); assert.equal(typeof card.props['aria-pressed'], 'boolean') }
  assert.equal(modeButton(view, 'quick').props['aria-pressed'], true)
  assert.equal(modeButton(view, 'quick').props['data-active'], 'true')
  for (const id of ['custom', 'template', 'copy']) assert.equal(modeButton(view, id).props['aria-pressed'], false)
  const text0 = txt(view)
  assert.match(text0, /快速创建/)
  assert.match(text0, /详细定制/)
  assert.match(text0, /套模板再微调/)
  assert.match(text0, /从已有空间复制/)
  assert.equal(view.root.findAllByProps({ 'data-copy-source': 'true' }).length, 0, 'source selector stays hidden outside copy mode')
  assert.equal(view.root.findAllByProps({ 'data-copy-select': 'true' }).length, 0)

  for (const id of ['quick', 'custom', 'template', 'copy']) await act(async () => { modeButton(view, id).props.onClick() })
  assert.deepEqual(selected, ['quick', 'custom', 'template', 'copy'])
  assert.deepEqual(sources, [], 'mode selection never selects a source')

  await act(async () => { view.update(React.createElement(CreationChooser, { ...base, mode: 'copy', copyFrom: '' })) })
  assert.equal(modeButton(view, 'copy').props['aria-pressed'], true)
  let select = view.root.findByProps({ 'data-copy-select': 'true' })
  assert.equal(select.type, 'select')
  assert.equal(select.props.value, '')
  assert.equal(select.props.disabled, false)
  assert.deepEqual(select.findAllByType('option').map(o => o.props.value), ['', 'ws-a', 'ws-old'], 'archived spaces are not offered')
  assert.match(txt(view), /请选择已有空间/)
  assert.match(txt(view), /选择来源后，将显示要继承的对外能力与入站保护/)
  assert.equal(view.root.findAllByProps({ 'data-copy-details': 'true' }).length, 0)
  const labels = view.root.findAll(n => n.type === 'label' && n.props.htmlFor === select.props.id)
  assert.equal(labels.length, 1)
  assert.equal(labels[0].props.children, '复制来源')
  assert.ok(select.props['aria-describedby'])

  await act(async () => { select.props.onChange({ target: { value: 'ws-a' } }) })
  assert.deepEqual(sources, ['ws-a'])
  assert.deepEqual(selected, ['quick', 'custom', 'template', 'copy'], 'choosing a source never emits a mode change')

  await act(async () => { view.update(React.createElement(CreationChooser, { ...base, mode: 'copy', copyFrom: 'ws-a' })) })
  select = view.root.findByProps({ 'data-copy-select': 'true' })
  assert.equal(select.props.value, 'ws-a')
  const details = view.root.findByProps({ 'data-copy-details': 'true' })
  assert.equal(details.props.role, 'note')
  let text = txt(view)
  assert.match(text, /继承的对外能力：/)
  assert.match(text, /跨空间协作/)
  assert.match(text, /继承的入站保护：/)
  assert.match(text, /隐身/)
  assert.doesNotMatch(text, /旧版沿用/)
  assert.match(text, /项目目录需重选/)

  await act(async () => { view.root.findByProps({ 'data-copy-select': 'true' }).props.onChange({ target: { value: 'ws-old' } }) })
  assert.equal(sources.at(-1), 'ws-old')
  await act(async () => { view.update(React.createElement(CreationChooser, { ...base, mode: 'copy', copyFrom: 'ws-old' })) })
  text = txt(view)
  assert.match(text, /协作和管理/, 'a legacy source without instancePolicy is shown as manage/outbound')
  assert.match(text, /继承的入站保护：/)
  assert.match(text, /普通/)
  assert.match(text, /旧版沿用/)
  assert.equal(view.root.findByProps({ 'data-legacy-badge': 'true' }).props.children, '旧版沿用')

  // A stale or archived copyFrom is not silently used; the user is told to choose again.
  await act(async () => { view.update(React.createElement(CreationChooser, { ...base, mode: 'copy', copyFrom: 'ws-arch' })) })
  assert.equal(view.root.findByProps({ 'data-copy-select': 'true' }).props.value, '')
  assert.match(txt(view), /所选来源已不可用，请重新选择/)
  assert.equal(view.root.findAllByProps({ 'data-copy-details': 'true' }).length, 0)

  await act(async () => { view.update(React.createElement(CreationChooser, { ...base, spaces: [], mode: 'copy', copyFrom: '' })) })
  const emptySelect = view.root.findByProps({ 'data-copy-select': 'true' })
  assert.equal(emptySelect.props.disabled, true)
  assert.match(txt(view), /没有可复制的已有空间/)
  assert.equal(view.root.findAllByProps({ 'data-copy-details': 'true' }).length, 0)
})

test('English CreationChooser translates every card and copy summary without leaking Chinese', async t => {
  const { CreationChooser } = load('en')
  const spaces = [
    { id: 'ws-a', name: 'Editorial', instancePolicy: { outbound: 'collab', inbound: 'hidden', features: { ...NEW_FEATURES }, legacy: false } },
    { id: 'ws-old', name: 'Older workspace' }
  ]
  let view = await mount(t, React.createElement(CreationChooser, { mode: 'quick', spaces, copyFrom: '', onSelect: () => {}, onSource: () => {} }))
  let text = txt(view)
  for (const phrase of ['Quick create', 'Custom setup', 'Start from a template', 'Copy an existing workspace', 'Choose how to create', 'Creation methods']) assert.match(text, new RegExp(phrase))
  assert.doesNotMatch(text, /[\u3400-\u9fff]/)
  const legends = view.root.findAllByType('legend').map(node => [].concat(node.props.children).join(''))
  assert.deepEqual(legends, ['Choose how to create'])

  await act(async () => { view.update(React.createElement(CreationChooser, { mode: 'copy', spaces, copyFrom: 'ws-a', onSelect: () => {}, onSource: () => {} })) })
  text = txt(view)
  for (const phrase of ['Copy from', 'Inherited outbound ability', 'Collaborate across workspaces', 'Inherited inbound protection', 'Hidden', 'confirm account references separately']) assert.match(text, new RegExp(phrase))
  assert.doesNotMatch(text, /[\u3400-\u9fff]/)
  assert.equal(view.root.findByProps({ 'data-copy-details': 'true' }).props.role, 'note')
  assert.equal(view.root.findByProps({ 'data-copy-select': 'true' }).props.disabled, false)

  await act(async () => { view.update(React.createElement(CreationChooser, { mode: 'copy', spaces, copyFrom: 'ws-old', onSelect: () => {}, onSource: () => {} })) })
  text = txt(view)
  for (const phrase of ['Collaborate and manage', 'Open', 'Legacy behavior']) assert.match(text, new RegExp(phrase))
  assert.doesNotMatch(text, /[\u3400-\u9fff]/)
})

test('fragment is classic script only: no imports/exports, no globals and no host APIs', () => {
  assert.doesNotMatch(source, /^(?:import|export)[ \t]/m)
  assert.doesNotMatch(source, /\b(?:window|document|globalThis|process|require|fetch|localStorage|sessionStorage)\b/)
  assert.doesNotMatch(source, /^(?:var|let|const)[ \t]/m, 'no top-level variables; helpers are function declarations scoped to the client factory')
  const before = new Set(Object.keys(globalThis))
  const api = load('zh')
  assert.equal(typeof api.InstancePolicyPanel, 'function')
  assert.equal(typeof api.CreationChooser, 'function')
  assert.deepEqual(Object.keys(globalThis).filter(key => !before.has(key)), [], 'evaluating the fragment must not define globals')
})
