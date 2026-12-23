import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as tick, setTimeout as wait } from 'node:timers/promises'
import { serveLayoutPrefs } from '../lib/hall/layout-prefs.js'
import { installLayoutPrefs } from '../lib/hall/layout-prefs.client.js'

const api = '/dsh-isolated-workspaces'
const frame = 'dsh.layout.widths', content = 'dsh.conversation.contentWidth'
const lang = 'dsh-workspaces/lang', languageEvent = 'dsh-workspaces-language'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layout-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const a = path.join(root, 'ws-a'), b = path.join(root, 'ws-b')
  fs.mkdirSync(a); fs.mkdirSync(b)
  const call = (spaceHome, body, headers = {}, method = body === undefined ? 'GET' : 'POST') => serveLayoutPrefs({
    spaceHome, req: { method, headers: { 'content-type': 'application/json', ...headers } },
    readJsonBody: async () => body, sendJson: (_, status, data) => ({ status, data }),
  })
  return { a, b, root, call, file: path.join(a, 'layout-prefs.json') }
}

test('only three finite widths and zh/en, atomic partial updates, per-space file and no paths in replies', async t => {
  const { call, a, b, file } = fixture(t)
  assert.deepEqual((await call(a)).data, { ok: true, prefs: {} })
  assert.deepEqual(fs.readdirSync(a), [])
  for (const body of [null, {}, [], { sidebar: 0 }, { sidebar: 421 }, { sidebar: '350' }, { rightbar: Infinity },
    { contentWidth: 639 }, { contentWidth: 1e6 }, { sidebar: 350, sessionId: 'ignored' }, { lang: 'en-US' }, { lang: ['zh'] },
    { sidebar: 350, spaceHome: b }, JSON.parse('{"__proto__":{"x":1},"sidebar":310}')]) {
    assert.deepEqual(await call(a, body), { status: 400, data: { ok: false } })
  }
  assert.equal((await call(a, {}, { 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await call(a, {}, { 'sec-fetch-site': 'same-site' })).status, 403)
  assert.equal((await call(a, {}, { origin: 'http://localhost:2000', host: 'localhost:3000' })).status, 403)
  assert.equal((await call(a, {}, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await call(a, {}, { 'content-length': '1024' })).status, 413)
  assert.equal((await call(a, {}, {}, 'PUT')).status, 405)
  assert.deepEqual(fs.readdirSync(a), [])
  await Promise.all([call(a, { sidebar: 390 }), call(a, { rightbar: 720.2 }), call(a, { contentWidth: 944 })])
  const prefs = { sidebar: 390, rightbar: 720, contentWidth: 944 }
  assert.deepEqual((await call(a)).data, { ok: true, prefs })
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { schema: 1, ...prefs })
  assert.deepEqual((await call(b)).data.prefs, {})
  fs.writeFileSync(file, JSON.stringify({ schema: 1, sidebar: 390, extra: 'private', rightbar: 'not a number' }))
  assert.deepEqual((await call(a)).data, { ok: true, prefs: { sidebar: 390 } })
})

test('reject redirected homes and hard links, leave corrupt or unknown files untouched', async t => {
  const { call, a, b, root, file } = fixture(t)
  const alias = path.join(root, 'alias')
  fs.symlinkSync(a, alias, process.platform === 'win32' ? 'junction' : 'dir')
  for (const home of [alias, '', '.', a + path.sep + '../ws-b']) {
    assert.deepEqual(await call(home, { sidebar: 400 }), { status: 500, data: { ok: false } })
  }
  const other = path.join(b, 'other.json')
  fs.writeFileSync(other, '{"schema":1,"sidebar":300}')
  fs.linkSync(other, file)
  assert.equal((await call(a)).status, 500)
  assert.equal((await call(a, { sidebar: 365 })).status, 500)
  assert.equal(fs.readFileSync(other, 'utf8'), '{"schema":1,"sidebar":300}')
  fs.unlinkSync(file)
  for (const corrupt of ['{', '{"schema":2}', ' '.repeat(600)]) {
    fs.writeFileSync(file, corrupt)
    assert.equal((await call(a, { sidebar: 400 })).status, 500)
    assert.equal(fs.readFileSync(file, 'utf8'), corrupt)
  }
})

// Separate in-memory origins, never the user's browser. DSH saves synchronously
// via its first instance subscriber, before invoking panelInfo subscribers.
function view(t, { call, home, initial = {}, delayGet, delayPost, late = false }) {
  const win = new EventTarget(), document = new EventTarget()
  win.document = document
  win.StorageEvent = class extends Event {
    constructor(name, options) { super(name); this.key = options.key }
  }
  const vars = {}, keys = new Set(), listeners = new Set(), posts = [], actions = []
  const store = new Map(Object.entries(initial))
  win.localStorage = {
    getItem(key) { keys.add(key); return store.get(key) ?? null },
    setItem(key, value) { keys.add(key); store.set(key, value) },
  }
  document.querySelectorAll = name => name === '[data-conversation-content]'
    ? [{ offsetWidth: 1010, style: { setProperty: (key, value) => { vars[key] = value } } }] : []
  win.fetch = async (url, options) => {
    assert.equal(url, api + '/hall/layout-prefs')
    assert.equal(options.mode, 'same-origin')
    const body = options.body && JSON.parse(options.body)
    if (body) {
      posts.push(body)
      assert.equal(options.keepalive, true)
      if (delayPost) await delayPost
    }
    const response = await call(home, body, options.headers)
    if (!body && delayGet) await delayGet
    return { ok: response.status === 200, json: async () => response.data }
  }
  function change(widths) {
    win.localStorage.setItem(frame, JSON.stringify(widths))
    for (const listener of listeners) listener()
  }
  const layout = {
    panelInfo: { subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) } },
    panels: {
      setSidebar(px) { actions.push(['sidebar', px]); change({ sidebar: px, rightbar: null }) },
      setRightbar(px) { actions.push(['rightbar', px]) }, // ignored by native saver on first open
    },
  }
  const ctx = { get: name => !late && name === 'layout' ? layout : undefined }
  const dispose = installLayoutPrefs({ ctx, api, win })
  t.after(dispose)
  const emit = name => win.dispatchEvent(new Event(name))
  return { win, store, vars, keys, listeners, posts, actions, change, emit, dispose, mount: () => { late = false } }
}

test('drag → commit → new origin: immediately update mounted native panels and transcript without a reload', async t => {
  const { call, a, b } = fixture(t)
  const first = view(t, { call, home: a, initial: { unrelated: 'private', [frame]: '{"sidebar":320,"other":"private"}' } })
  await tick()
  first.emit('pointerup')
  assert.deepEqual(first.posts, []) // never seed preferences from stale origin data
  first.change({ sidebar: 365, rightbar: 495, ignored: 'private' })
  first.change({ sidebar: 377, rightbar: 495 })
  first.store.set(content, '950')
  first.emit('pointerup')
  await tick()
  const prefs = { sidebar: 377, rightbar: 495, contentWidth: 950 }
  assert.deepEqual(first.posts, [prefs])
  assert.deepEqual([...first.keys], [frame, content, lang])
  first.dispose()
  assert.equal(first.listeners.size, 0)
  const second = view(t, { call, home: a })
  const other = view(t, { call, home: b })
  await tick()
  assert.deepEqual(second.actions, [['sidebar', 377], ['rightbar', 495]])
  assert.deepEqual(JSON.parse(second.store.get(frame)), { sidebar: 377, rightbar: 495 })
  assert.equal(second.store.get(content), '950')
  assert.equal(second.vars['--dsh-chat-user-width'], '834px')
  assert.deepEqual(other.actions, [])
  second.change({ sidebar: 0, rightbar: null })
  second.change({ sidebar: 280, rightbar: null })
  second.emit('pagehide')
  assert.deepEqual(second.posts, [])
  assert.deepEqual((await call(a)).data.prefs, prefs)
})

test('workspace language is restored via watchLanguage without POST feedback, then persists manual changes', async t => {
  const { call, a, b } = fixture(t)
  const v = view(t, { call, home: a })
  await tick()
  v.store.set(lang, 'en-US')
  v.emit(languageEvent)
  assert.deepEqual(v.posts, [])
  v.store.set(lang, 'en')
  v.emit(languageEvent)
  await tick()
  assert.deepEqual(v.posts, [{ lang: 'en' }])
  v.dispose()
  const reopened = view(t, { call, home: a })
  const synced = []
  reopened.win.addEventListener('storage', event => {
    if (event.key === lang) {
      synced.push(reopened.store.get(lang))
      reopened.emit(languageEvent)
    }
  })
  await tick()
  assert.deepEqual(synced, ['en'])
  assert.deepEqual(reopened.posts, [])
  reopened.store.set(lang, 'zh')
  reopened.emit(languageEvent)
  await tick()
  assert.deepEqual(reopened.posts, [{ lang: 'zh' }])
  assert.deepEqual((await call(a)).data.prefs, { lang: 'zh' })
  assert.deepEqual((await call(b)).data.prefs, {})
  reopened.dispose()
  reopened.store.set(lang, 'en')
  reopened.emit(languageEvent)
  assert.equal(reopened.posts.length, 1)
})

test('a bad cache or disabled storage cannot reset a valid width or copy other keys', async t => {
  const { call, a } = fixture(t)
  await call(a, { sidebar: 411 })
  const v = view(t, { call, home: a })
  await tick()
  for (const invalid of ['not JSON', '{"sidebar":9223372036854775808}', '{"sidebar":"380"}']) {
    v.store.set(frame, invalid)
    v.store.set(content, 'x900')
    v.emit('pointerup')
  }
  Object.defineProperty(v.win, 'localStorage', { get: () => { throw Error('disabled') } })
  v.dispose()
  assert.deepEqual(v.posts, [])
  assert.deepEqual((await call(a)).data.prefs, { sidebar: 411 })
})

test('slow hydration never undoes a local resize; delayed layout service is supported', async t => {
  const { call, a } = fixture(t)
  await call(a, { sidebar: 318, rightbar: 506 })
  let finish
  const delayGet = new Promise(resolve => { finish = resolve })
  const v = view(t, { call, home: a, delayGet })
  const right = view(t, { call, home: a, delayGet })
  await tick()
  v.change({ sidebar: 415, rightbar: null })
  right.change({ sidebar: 280, rightbar: 632 })
  finish()
  await tick()
  assert.deepEqual(v.actions, [['rightbar', 506]])
  assert.deepEqual(right.actions, [['sidebar', 318]])
  right.emit('pagehide')
  v.emit('pagehide')
  await tick()
  assert.deepEqual(v.posts, [{ sidebar: 415 }])
  assert.deepEqual(right.posts, [{ rightbar: 632 }])
  assert.deepEqual((await call(a)).data.prefs, { sidebar: 415, rightbar: 632 })
  const late = view(t, { call, home: a, late: true })
  await tick()
  assert.deepEqual(late.actions, [])
  late.mount()
  await wait(135)
  assert.deepEqual(late.actions, [['sidebar', 415], ['rightbar', 632]])
})

test('debounce, serialize updates, flush on dispose, ignore late GET and post-disposal events', async t => {
  const { call, a } = fixture(t)
  let finish
  const delayPost = new Promise(resolve => { finish = resolve })
  const v = view(t, { call, home: a, delayPost })
  await tick()
  v.change({ sidebar: 310 })
  v.change({ sidebar: 315 })
  await wait(220)
  v.change({ sidebar: 401 })
  v.dispose()
  assert.deepEqual(v.posts, [{ sidebar: 315 }])
  finish()
  await tick()
  assert.deepEqual(v.posts, [{ sidebar: 315 }, { sidebar: 401 }])
  const closed = view(t, { call, home: a })
  closed.dispose()
  closed.change({ sidebar: 340 })
  closed.emit('pointerup')
  await tick()
  assert.deepEqual(closed.actions, [])
  assert.deepEqual(closed.posts, [])
})
