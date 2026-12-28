import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import test from 'node:test'
const require = createRequire(import.meta.url), React = require('react'), { act, create } = require('react-test-renderer')
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const SIGNAL = 'dsh-workspaces:show-chooser:v2'
const tick = () => new Promise(resolve => setImmediate(resolve))
const baseRequire = require
const hostRequire = name => name === 'react-dom' ? { ...baseRequire('react-dom'), createPortal: children => children } : baseRequire(name)
const hostDocument = { body: { nodeType: 1 } }

for (const native of [false, true]) test('same client with desktop bridge=' + native, async () => {
  let factory, view
  const window = { __ModuleLoader__: { load(m) { factory = m.factory } }, dshDesktop: { browser: { acquire: () => ({ lease: 'mock', partition: 'test' }), release() {} } } }
  const spaces = ['a', 'b', 'c'].map(id => ({ id, name: 'Fixture ' + id, runtime: { state: 'stopped' } }))
  if (native) Object.assign(window, { dshHallShell: { kind: 'hall', main: async () => ({ state: 'running' }), list: async () => spaces }, dshWorkspaceTabs: { switchTo() {} } })
  const env = { window, document: hostDocument, URL, console, clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(), fetch: async url => Response.json(url.endsWith('/spaces') ? { ok: true, spaces } : { ok: true, templates: [], events: [], history: [] }) }
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/, 'return {store,WorkspaceHallMain,SpaceViewsOverlay,SwitcherOverlay,'), env)
  const { store, WorkspaceHallMain, SpaceViewsOverlay, SwitcherOverlay } = factory(hostRequire)
  store.set({ mode: 'main', hallSubView: 'home', spaces })
  try {
    await act(async () => { view = create(React.createElement(WorkspaceHallMain)) })
    const buttons = view.root.findByProps({className:'dshws-launch'}).findAllByProps({className:'ws-entry-name'})
    assert.deepEqual(buttons.map(b=>b.props['data-launch-id'] || (b.props['data-main']==='true'?'main':null)),['main','a','b','c'])
    assert.ok(buttons.every(b=>b.type==='button' && !b.props.disabled))
    const stop = JSON.stringify(view.toJSON()).includes('只退出主界面')
    await act(async () => view.unmount())
    store.set({ mode: 'main', openTabs: [{ id: 'a', name: 'Fixture a' }], activeTabId: 'a' })
    await act(async () => { view = create(React.createElement(SpaceViewsOverlay)) })
    const pills = view.root.findAllByProps({ className: 'dshws-space-pill' }).length
    await act(async () => view.unmount())
    store.set({ mode: 'main', openTabs: [], activeTabId: 'main', switcherOpen: true, switcherAnchorRect: { left: 20, top: 60 } })
    await act(async () => { view = create(React.createElement(SwitcherOverlay)) })
    const side = view.root.findAllByProps({ className: 'dshws-launch dshws-launch-side' }).length
    const text = JSON.stringify(view.toJSON())
    console.log({ native, buttons:buttons.length, stop, pills, side })
    assert.equal(buttons.length, 4); assert.equal(stop, native); assert.equal(pills, 0)
    assert.equal(side, 1); assert.ok(text.includes('打开工作空间大厅'))
    assert.equal(text.includes('只退出主界面'), false, 'the chooser never carries main lifecycle actions')
  } finally { await act(async () => view?.unmount()) }
})

test('host view links the guest, keeps a real exit until linked and accepts only coordinates', async () => {
  let factory, view
  const window = { __ModuleLoader__: { load(m) { factory = m.factory } }, dshDesktop: { browser: { acquire: () => ({ lease: 'mock', partition: 'test' }), release() {} } } }
  const env = { window, document: hostDocument, URL, console, clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(), fetch: async () => Response.json({ ok: true }) }
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/, 'return {store,SpaceViewsOverlay,'), env)
  const { store, SpaceViewsOverlay } = factory(hostRequire)
  const exits = () => view.root.findAll(node => typeof node.props?.className === 'string' && node.props.className.includes('dshws-return')).length
  const tab = { id: 'a', name: 'Fixture a', origin: 'http://127.0.0.1:4177', launchUrl: 'http://127.0.0.1:4177/' }
  const node = {
    listeners: {}, executed: [], url: tab.launchUrl,
    addEventListener(name, fn) { this.listeners[name] = fn },
    removeEventListener(name) { delete this.listeners[name] },
    getURL() { return this.url },
    getBoundingClientRect: () => ({ left: 0, top: 40 }),
    executeJavaScript(code) { this.executed.push(code); return Promise.resolve() },
  }
  store.set({ mode: 'main', openTabs: [tab], activeTabId: 'a' })
  try {
    await act(async () => { view = create(React.createElement(SpaceViewsOverlay), { createNodeMock: () => node }) })
    await act(async () => { await tick() })
    assert.ok(node.listeners['console-message'] && node.listeners['did-finish-load'], 'guest listeners attached')
    await act(async () => node.listeners['did-finish-load']())
    assert.equal(exits(), 1, 'real exit stays until the guest links')
    assert.equal(node.executed.length, 1)
    await act(async () => node.listeners['console-message']({ message: SIGNAL + ':open:http://evil.invalid' }))
    await act(async () => node.listeners['console-message']({ message: SIGNAL + ':12:48:stop' }))
    assert.equal(store.state.switcherOpen, false, 'no action, workspace or URL can be requested')
    node.url = 'https://evil.invalid/'
    await act(async () => node.listeners['console-message']({ message: SIGNAL + ':12:48' }))
    assert.equal(store.state.switcherOpen, false, 'foreign origins are ignored')
    node.url = tab.launchUrl
    await act(async () => node.listeners['console-message']({}, 'info', SIGNAL + ':hello'))
    assert.equal(node.executed.length, 2, 'positional console events are supported')
    await act(async () => node.listeners['console-message']({ message: SIGNAL + ':ready' }))
    assert.equal(exits(), 0)
    await act(async () => node.listeners['console-message']({ message: SIGNAL + ':12:48' }))
    assert.equal(store.state.switcherOpen, true)
    assert.equal(store.state.switcherAnchorRect.left, 12)
    assert.equal(store.state.switcherAnchorRect.top, 88)
    const navigate = (...args) => act(async () => node.listeners['did-start-navigation'](...args))
    const ready = () => act(async () => node.listeners['console-message']({ message: SIGNAL + ':ready' }))
    await navigate({ url: tab.launchUrl + '#details', isMainFrame: true, isInPlace: true })
    await navigate({ url: tab.launchUrl + 'other', isMainFrame: true, isSameDocument: true })
    await navigate({}, 'https://example.invalid/frame', false, false)
    assert.equal(exits(), 0, 'in-page changes and subframes keep the handshake')
    await navigate({ url: tab.launchUrl, isMainFrame: true, isInPlace: false })
    assert.equal(exits(), 1, 'reloading the same URL restores the exit')
    await ready()
    assert.equal(exits(), 1, 'the departing guest cannot hide the exit')
    await act(async () => node.listeners['did-finish-load']())
    assert.equal(exits(), 1, 'same-origin document without a handshake has an exit')
    await ready()
    assert.equal(exits(), 0, 'only a fresh handshake hides it')
    node.url = 'https://evil.invalid/'
    await act(async () => node.listeners['did-start-navigation']({ url: node.url, isMainFrame: true }))
    assert.equal(exits(), 1, 'leaving the workspace restores the exit')
  } finally { await act(async () => view?.unmount()) }
})

test('embedded guest announces, answers the host and forwards only its button position', async () => {
  let factory
  const logs = [], docListeners = {}
  const window = Object.assign(new EventTarget(), { __ModuleLoader__: { load(m) { factory = m.factory } } })
  const document = {
    getElementById: () => null, head: { appendChild() {} },
    documentElement: { setAttribute() {}, removeAttribute() {} },
    createElement: () => ({ setAttribute() {}, remove() {}, appendChild() {} }),
    addEventListener(name, fn) { docListeners[name] = fn }, removeEventListener(name) { delete docListeners[name] },
  }
  const env = {
    window, document, console: { info: (...args) => logs.push(args.join(' ')), warn() {}, error() {}, log() {} },
    URL,
    clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(),
    fetch: async url => Response.json(url.endsWith('/health') ? { ok: true, mode: 'space', sessionHubMode: 'off' } : { ok: true }),
    importPanel: async () => ({ installLayoutPrefs: () => () => {} }),
  }
  runInNewContext(source.replace(/import\(API\+'\/hall\//g, "importPanel(API+'/hall/").replace(/return \{\s+name: PLUGIN_ID,/, 'return { store, name: PLUGIN_ID,'), env)
  const { store, apply } = factory(hostRequire)
  const ctx = { slots: { inject: (slot, fn) => fn(), register: () => () => {} }, get: () => null, on: () => () => {} }
  const dispose = apply(ctx)
  const button = { getAttribute: () => '工作空间', querySelector: () => null, getBoundingClientRect: () => ({ left: 10, right: 60, top: 20, bottom: 40 }), closest: () => ({ getBoundingClientRect: () => ({ width: 240 }) }) }
  const click = () => docListeners.click({ target: { closest: () => button }, preventDefault() {}, stopPropagation() {} })
  try {
    await tick(); await tick()
    assert.equal(store.state.mode, 'space')
    assert.deepEqual(logs, [SIGNAL + ':hello'])
    click()
    assert.equal(store.state.switcherOpen, true, 'a guest without a host keeps its own chooser')
    store.set({ switcherOpen: false })
    window.dispatchEvent(new Event('dsh-ws-chooser-host'))
    assert.deepEqual(logs, [SIGNAL + ':hello', SIGNAL + ':ready'])
    click()
    assert.equal(store.state.switcherOpen, false, 'the host owns navigation once linked')
    assert.deepEqual(logs, [SIGNAL + ':hello', SIGNAL + ':ready', SIGNAL + ':10:46'])
  } finally { await dispose() }
})
