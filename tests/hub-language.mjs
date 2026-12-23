import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { runInNewContext } from 'node:vm'
import React from 'react'
import renderer from 'react-test-renderer'
import { serveHubClient } from '../lib/session-hub-client.js'
import { localizeHub } from '../lib/hub-locale.js'

const { act, create } = renderer
const eventName = 'dsh-workspaces-language'
const tick = () => new Promise(resolve => setImmediate(resolve))

// Model the portion of the host picker touched by the private client. No
// desktop connection, real localStorage, global module registry or network.
class Element extends EventTarget {
  style = {}
  dataset = {}
  children = []
  value = ''
  isConnected = true
  append(...nodes) { this.children.push(...nodes) }
  appendChild(node) { this.append(node) }
  prepend(node) { this.children.unshift(node); node.isConnected = true }
  remove() { this.isConnected = false }
  contains(node) { return this.children.includes(node) }
  matches() { return true }
  querySelector() { return null }
  querySelectorAll() { return [] }
  setAttribute(name, value) { this[name] = value }
  getAttribute(name) { return this[name] ?? null }
  removeAttribute(name) { delete this[name] }
  hasAttribute(name) { return Object.hasOwn(this, name) }
  toggleAttribute(name, on) { if (on) this.setAttribute(name, ''); else this.removeAttribute(name) }
  focus() {}
  getBoundingClientRect() { return { top: 600, bottom: 640, right: 800 } }
}

async function fixture(t, saved, language = 'zh-CN') {
  let code
  serveHubClient({ writeHead(status) { assert.equal(status, 200) }, end(js) { code = js } })
  const calls = [], slots = new Map(), elements = []
  const card = new Element(), list = new Element()
  const providers = ['Example', 'Demo']
  const sections = providers.map(name => {
    const group = new Element(), row = new Element()
    group.getAttribute = () => name
    group.querySelectorAll = () => [row]
    row.title = name + '-model'
    row.before = star => { row.previousElementSibling = star }
    return group
  })
  list.querySelectorAll = selector => selector.startsWith(':scope') ? sections : []
  list.parentNode = card
  list.before = node => { node.parentNode = card; card.append(node) }
  card.querySelector = selector => selector.startsWith(':scope') ? list : null
  const document = Object.assign(new Element(), {
    head: new Element(), body: new Element(), documentElement: new Element(),
    getElementById: name => providers.includes(name) ? { textContent: name } : null, querySelectorAll: () => [card],
    createElement(tag) {
      const el = new Element()
      if (tag === 'input') el.isConnected = false
      elements.push(el)
      return el
    },
  })
  const localStorage = { getItem: k => k === 'dsh-workspaces/lang' ? saved : null, setItem() {} }
  const window = Object.assign(new EventTarget(), { localStorage, innerWidth: 1200, innerHeight: 800 })
  const state = {
    ok: true, features: { gate: true, prompts: true, presets: true, router: true, search: true, tags: true, singleEntry: false },
    report: { copied: 2, errors: 0, modules: { gate: { status: 'imported', copied: 2 } } },
    errors: {}, conflicts: {},
  }
  async function fetch(url, init) {
    calls.push({ url, init })
    if (url === '/dsh-session-hub/settings' && init?.body) {
      const { key, enabled } = JSON.parse(init.body)
      state.features = { ...state.features, [key]: enabled }
    }
    const data = url === '/dsh-session-hub/state' || url === '/dsh-session-hub/settings' ? state : {
      ok: true, current: 'standard', presets: [{ id: 'standard', name: '标准模式' }, { id: 'custom', name: '模型搜索' }],
      canSwitchLive: false, switchBlocked: '请先打开并恢复这个会话',
      sessionId: 'demo', session: {}, effective: { taskRoutes: [], allowedSubagents: null }, fromTemplate: { name: '个人模板' }, templates: [], items: [],
      groups: [{ id: 'ungrouped', kind: 'ungrouped', label: '未归类', locked: true, toolCount: 1, mountedCount: 1 }], totalTools: 1,
      chosen: { provider: 'Example', model: 'test', reasoningEffort: 'high' }, matched: { keyword: 'test', reason: '关键词命中' }, why: '命中任务路由：关键词命中',
    }
    return { ok: true, json: async () => data, text: async () => JSON.stringify(data) }
  }
  const factory = runInNewContext(code.replace('export default entry.factory;', 'entry.factory;'), {
    document, window, localStorage, navigator: { language }, fetch, console, setTimeout, clearTimeout,
    AbortController, AbortSignal, MutationObserver: class { observe() {} disconnect() {} }, ResizeObserver: class { observe() {} disconnect() {} },
  })
  const ctx = {
    slots: {
      register(meta, component) { slots.set(meta.id, { meta, component }); return () => slots.delete(meta.id) },
      inject: (_, register) => register(),
    },
    locale: { register: () => () => {} }, effect: fn => fn(),
    plugin(mod) { const off = mod.apply(ctx); return { dispose: () => off?.() } },
  }
  const plugin = factory(name => name === 'react' ? React : { createPortal: content => content })
  const dispose = plugin.apply(ctx)
  let view
  t.after(async () => {
    await act(async () => { view?.unmount() })
    await dispose()
    assert.equal(getEventListeners(window, eventName).length, 0)
    assert.equal(getEventListeners(window, 'storage').length, 0)
  })
  await tick()
  assert.equal(slots.size, 2)
  assert.ok(slots.has('dsh-session-hub-bar'))
  const props = { sessionId: 'demo', t: () => 'wrong-host-language' }
  await act(async () => {
    view = create(React.createElement(React.Fragment, null, ...[...slots.values()].map(({ component, meta }) =>
      React.createElement(component, { ...props, key: meta.id }))), { createNodeMock: () => new Element() })
  })
  const change = detail => act(async () => window.dispatchEvent(Object.assign(new Event(eventName), { detail })))
  return { slots, view, elements, change, calls, state, dump: () => JSON.stringify(view.toJSON()) }
}

test('private Session Hub uses the saved language and updates open panels in place', async t => {
  const { slots, view, elements, change, calls, dump } = await fixture(t, 'en')
  const hub = slots.get('dsh-session-hub').meta
  assert.equal(hub.label, 'Session Hub')
  assert.equal(view.root.findAllByProps({ role: 'switch' }).length, 7)
  for (const text of ['Session tools', 'Tool visibility', 'Prompt palette', 'Preset switcher', 'Subagent model routing', 'Model search', 'Tags and favorites', 'Files copied: 2, errors: 0', 'Standard', 'Prompts']) assert.ok(dump().includes(text), text)
  assert.deepEqual([...new Set(dump().match(/\p{Script=Han}+|wrong-host-language/gu) || [])], [])
  const field = elements.find(el => el.type === 'search')
  const provider = elements.find(el => el.textContent === 'Example 1')
  const star = elements.find(el => el.className === 'sh-picker-star')
  assert.match(provider.title, /focus tags/)
  assert.match(star['aria-label'], /Add to favorites: Example/)
  assert.equal(field.placeholder, 'Search models, IDs or providers')
  field.value = 'test query'
  const triggers = view.root.findAllByType('button').filter(node => node.props['aria-haspopup'])
  assert.equal(triggers.length, 4)
  await act(async () => { for (const button of triggers) button.props.onClick() })
  for (const text of ['Search plugins, MCP, tool names or descriptions', '1 tool · Always on', 'Uncategorized', 'Search prompts…', 'Open and restore this session first', 'Task routes', 'Inheriting default template “个人模板”', '模型搜索']) assert.ok(dump().includes(text), text)
  await act(async () => view.root.findAllByType('button').find(node => node.children[0] === 'Test').props.onClick())
  assert.ok(dump().includes('Matched: Example/test · Reasoning effort: high (test)'))
  assert.ok(dump().includes('Task route matched: keyword'))
  const draft = view.root.findByProps({ className: 'dshhubpp-textarea' })
  await act(async () => draft.props.onChange({ target: { value: '草稿：模型搜索' } }))
  const before = calls.length
  await change('zh')
  assert.equal(hub.label, '会话中枢')
  for (const text of ['会话工具', '工具可见性门控', '搜索提示词…', '标准模式', '继承默认模板「个人模板」', '已复制 2 个文件，0 个错误']) assert.ok(dump().includes(text), text)
  assert.equal(field['aria-label'], '搜索模型、ID 或提供方')
  assert.match(provider.title, /转到标签/)
  assert.match(star['aria-label'], /加入收藏/)
  assert.ok(dump().includes('命中任务路由：关键词命中'))
  await change('en')
  assert.equal(field.value, 'test query')
  assert.equal(field['aria-label'], 'Search models, IDs or providers')
  assert.equal(draft.props.value, '草稿：模型搜索')
  assert.equal(calls.length, before, 'language switches do not refetch, save or remount')
  assert.deepEqual([...new Set(dump().replaceAll('草稿：模型搜索', '').replaceAll('模型搜索', '').replaceAll('个人模板', '').match(/\p{Script=Han}+|wrong-host-language/gu) || [])], [])
})

test('single entry keeps all four tools and follows the workspace language', async t => {
  const { view, slots, change } = await fixture(t, 'en')
  await act(async () => view.root.findAllByProps({ role: 'switch' }).at(-1).props.onClick())
  const launch = view.root.findByProps({ className: 'sh-launch' })
  assert.equal(launch.props.title, 'Session Hub')
  await act(async () => launch.props.onClick({detail:1}))
  assert.equal(launch.props['aria-expanded'], true)
  assert.equal(view.root.findAllByProps({ role: 'menuitem' }).length, 4)
  await change('zh')
  assert.equal(launch.props.title, '会话中枢')
  assert.equal(slots.get('dsh-session-hub-bar').meta.label, '会话中枢')
})

test('saved Chinese overrides browser language; unknown events are ignored', async t => {
  const { change, dump } = await fixture(t, 'zh', 'en-US')
  await change('invalid')
  assert.match(dump(), /会话中枢/)
  await change('en')
  assert.match(dump(), /Session Hub/)
})

test('browser fallback, legacy conflict, error and unchanged settings payload', async t => {
  const { view, state, dump, calls, change } = await fixture(t, null, 'en-US')
  assert.match(dump(), /Session Hub/)
  state.conflicts.gate = '旧插件 example 正在运行。停用旧插件并重载后自动接管。'
  state.errors.tags = '模块启动失败，请检查宿主日志。'
  await act(async () => view.root.findAllByProps({ role: 'switch' })[0].props.onClick())
  const write = calls.find(c => c.url === '/dsh-session-hub/settings')
  assert.deepEqual(JSON.parse(write.init.body), { key: 'gate', enabled: false })
  assert.match(dump(), /Legacy plugin example is running/)
  assert.match(dump(), /Module startup failed/)
  assert.match(dump(), /Saved: Tool visibility/)
  await change('zh')
  assert.match(dump(), /已保存工具可见性门控偏好/)
  assert.doesNotMatch(dump(), /Saved: Tool visibility/)
})

test('unexpected upstream source fails the locale anchor check', () => {
  assert.throws(() => localizeHub('unexpected'), /locale anchor changed/)
})
