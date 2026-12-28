// The desktop process, HTTP transport and Electron are all doubles. The only
// filesystem used by these tests is the disposable fake installation below.
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { startLabHost } from '../lib/lab-host.js'

const origin = 'http://127.0.0.1:43123'
const id = 'lab-0123456789abcdef'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lab-host-unit-'))
  t.after(() => safeRemoveDir(root))
  const dir = path.join(root, id), local = name => path.join(dir, 'work', name)
  for (const file of ['desktop/DeepSeek Harness.exe', 'desktop/resources/app/dsh/package.json',
    'desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js',
    'primary/dependencies/pnpm/bin/pnpm.mjs', 'primary/dependencies/node/bin/node.exe', 'home/profiles/desktop/package.json']) {
    fs.mkdirSync(path.dirname(local(file)), { recursive: true })
    fs.writeFileSync(local(file), '{"version":"0.3.0-rc.5"}')
  }
  fs.mkdirSync(local('project'))
  const f = { dir, local, calls: [], exits: [], shutdowns: 0, kills: 0, ready: { type: 'ready', url: origin + '/' } }
  let secret
  f.isSecret = value => !!secret && secret === value
  f.hasSecret = value => !!secret && JSON.stringify(value).includes(secret)
  f.start = () => startLabHost({ dir, id, onExit: result => f.exits.push(result) })
  t.mock.method(childProcess, 'spawn', (exe, args, opts) => {
    f.launch = { exe, args, opts }
    const child = f.child = Object.assign(new EventEmitter(), { pid: 809, connected: true,
      send(message, done) {
        if (message.type === 'desktop-auth') {
          secret = message.secret
          queueMicrotask(() => child.emit('message', f.ready))
        } else if (message.type === 'shutdown') {
          f.shutdowns++
          if (!f.hold) queueMicrotask(() => child.emit('exit', 0))
        }
        done?.(null)
      },
      kill() { f.kills++; child.emit('exit', null) },
    })
    return child
  })
  t.mock.method(http, 'request', (url, { method, headers, agent }, receive) => {
    const req = new EventEmitter()
    req.end = data => {
      f.calls.push({ path: url.pathname, method, data, authenticated: !!secret && headers.cookie === `dsh-desktop-session=${secret}` &&
        url.origin === origin && headers.origin === origin && headers['sec-fetch-site'] === 'same-origin' &&
        headers['content-type'] === 'application/json' && agent === false })
      const res = Object.assign(new EventEmitter(), { statusCode: f.status ?? 200, destroy() {}, resume() {} })
      receive(res)
      res.emit('data', Buffer.from(f.echo ? JSON.stringify({ value: secret }) : f.reply ?? '{"ok":true}'))
      res.emit('end')
    }
    return req
  })
  return f
}

function browser(f) {
  const partitions = [], windows = []
  const session = { fromPartition(name, opts) {
    const ses = { name, cache: opts.cache, webRequest: { onBeforeRequest(_filter, listener) { ses.check = listener } },
      cookies: { async set(fields) {
        ses.correctCookie = f.isSecret(fields.value) && !!ses.check && fields.name === 'dsh-desktop-session' &&
          fields.httpOnly === true && fields.sameSite === 'strict' && fields.url === origin + '/' &&
          !Object.hasOwn(fields, 'expirationDate') && !Object.hasOwn(fields, 'domain')
        await f.cookieWait
      } },
      cancel(url) { let blocked; ses.check({ url }, result => { blocked = result.cancel }); return blocked },
      async clearStorageData() { ses.cleared = true },
    }
    partitions.push(ses)
    return ses
  } }
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super(); this.options = options
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: fn => { this.popup = fn } })
      windows.push(this)
    }
    async loadURL(url) { this.url = url; if (f.failLoad) throw Error('private diagnostics') }
    isDestroyed() { return !!this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
    show() { this.visible = true }
    focus() { this.focused = true }
  }
  return { native: { BrowserWindow, session }, partitions, windows }
}

test('desktop IPC uses only private paths, explicit environment and a scoped health check', async t => {
  const f = fixture(t), host = await f.start()
  const { exe, args, opts } = f.launch, env = opts.env
  assert.equal(exe, f.local('desktop/DeepSeek Harness.exe'))
  assert.deepEqual(args, ['--expose-internals', ...['desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js',
    'desktop/resources/app/dsh', 'home/profiles/desktop', 'primary', 'primary/dependencies/pnpm/bin/pnpm.mjs',
    'primary/dependencies/node/bin'].map(f.local)])
  assert.equal(opts.cwd, f.local('project'))
  assert.equal(opts.stdio[3], 'ipc')
  assert.equal(env.DSH_LAB_CHILD, '1'); assert.equal(env.DSH_PROFILE, 'desktop')
  assert.equal(env.DSH_HOME, f.local('home')); assert.equal(env.DSH_MAIN_HOME, env.DSH_HOME)
  assert.equal(env.HOME, f.local('user')); assert.equal(env.USERPROFILE, env.HOME)
  assert.equal(env.DSH_EXECUTABLE_PATH, exe); assert.equal(env.DSH_DESKTOP_NODE_EXECUTABLE, exe)
  assert.equal(env.DSH_INSTALL_ANCHOR, f.local('desktop/resources/app/dsh/package.json'))
  assert.equal(env.PATH.split(path.delimiter)[0], args.at(-1))
  assert.ok(!Object.keys(env).some(k => /TOKEN|SECRET|AUTH|PASSWORD|API_KEY|DSH_HALL|NODE_OPTIONS|NODE_PATH/i.test(k)))
  assert.ok(!f.hasSecret([f.launch, host])); assert.equal(host.origin, origin)
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].path, '/'); assert.ok(f.calls[0].authenticated)
  assert.deepEqual(await host.request('/state'), { ok: true })
  assert.deepEqual(await host.request('/route', { n: 1 }), { ok: true })
  assert.deepEqual(f.calls.at(-1), { method: 'POST', data: '{"n":1}', path: '/route', authenticated: true })
  await Promise.all([host.stop(), host.stop()]); assert.equal(f.shutdowns, 1); assert.equal(f.kills, 0)
  assert.deepEqual(f.exits, [])
  await assert.rejects(host.request('/after-stop')); assert.equal(f.calls.length, 3)
})

test('invalid routes, redirects, malformed JSON and echoed cookies never escape', async t => {
  const f = fixture(t), host = await f.start()
  for (const path of ['//127.0.0.1:12345/', '/\\other/', 'https://example.invalid', '/x\ny', '/x#z']) {
    await assert.rejects(host.request(path), { code: 'LAB_HOST_REQUEST' })
  }
  assert.equal(f.calls.length, 1)
  f.reply = 'private diagnostics'
  for (const status of [302, 401, 500]) {
    f.status = status
    await assert.rejects(host.request('/test'), { message: 'LAB_HOST_REQUEST', status })
  }
  f.status = 200
  await assert.rejects(host.request('/test'), { message: 'LAB_HOST_REQUEST' })
  f.echo = true
  await assert.rejects(host.request('/test'), { message: 'LAB_HOST_REQUEST' })
  await host.stop()
})

test('reject bad boot origin and failed health; clean up every failed launch', async t => {
  const f = fixture(t)
  for (const url of ['https://example.invalid', 'http://127.0.0.1:5555@evil.invalid/', origin + '/?key=private', 'http://127.0.0.1:99999/']) {
    f.ready.url = url
    await assert.rejects(f.start(), { code: 'LAB_HOST_ORIGIN' })
  }
  f.ready = { type: 'fatal', error: 'private diagnostics' }
  await assert.rejects(f.start(), { message: 'LAB_HOST_FATAL' })
  assert.equal(f.calls.length, 0)
  f.ready = { type: 'ready', url: origin }; f.status = 403
  await assert.rejects(f.start(), { message: 'LAB_HOST_HTTP' })
  assert.equal(f.shutdowns, 6); assert.deepEqual(f.exits, [])
})

test('no fallbacks on missing runtime, hard links, mismatched id or redirected user root', async t => {
  const f = fixture(t)
  await assert.rejects(startLabHost({ dir: f.dir, id: 'lab-0000000000000000' }))
  const node = f.local('primary/dependencies/node/bin/node.exe'), copy = path.join(f.dir, 'node-copy')
  fs.renameSync(node, copy)
  await assert.rejects(f.start(), { code: 'LAB_HOST_LAUNCH' })
  fs.linkSync(copy, node)
  await assert.rejects(f.start(), { code: 'LAB_HOST_LAUNCH' })
  fs.unlinkSync(copy)
  const outside = path.join(f.dir, 'not-work')
  fs.mkdirSync(outside); fs.symlinkSync(outside, f.local('user'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(f.start(), { code: 'LAB_HOST_LAUNCH' })
  assert.deepEqual(fs.readdirSync(outside), []); assert.ok(!f.launch)
})

test('window has no preload or IPC; cookies and navigation stay on one exact port', async t => {
  const f = fixture(t), host = await f.start(), b = browser(f)
  let notices = 0
  await Promise.all([host.open(b.native, () => notices++), host.open(b.native)])
  assert.equal(b.windows.length, 1); assert.equal(host.isOpen(), true)
  const [win] = b.windows, [ses] = b.partitions, prefs = win.options.webPreferences
  assert.equal(win.url, origin + '/'); assert.ok(win.visible && win.focused)
  assert.ok(ses.correctCookie && !ses.name.startsWith('persist:') && !ses.cache)
  assert.ok(prefs.session === ses && prefs.sandbox && prefs.contextIsolation && prefs.webSecurity)
  assert.ok(!prefs.preload && !prefs.nodeIntegration && !prefs.webviewTag && !prefs.devTools)
  assert.equal(win.popup().action, 'deny')
  for (const url of [origin + '/static', 'ws://127.0.0.1:43123/sock']) assert.equal(ses.cancel(url), false)
  for (const url of ['http://127.0.0.1:43124/', 'ws://127.0.0.1:43124/', 'file:///ignored', 'https://example.invalid', 'blob:' + origin + '/x']) {
    assert.equal(ses.cancel(url), true)
    for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
      let prevented = false
      win.webContents.emit(event, { preventDefault() { prevented = true } }, url)
      assert.equal(prevented, true)
    }
  }
  win.destroy()
  assert.equal(notices, 1); assert.equal(host.isOpen(), false); assert.equal(ses.cleared, true)
  assert.equal(ses.cancel(origin + '/'), true); assert.equal(f.shutdowns, 0)
  await host.open(b.native, () => notices++)
  assert.notEqual(b.partitions[1].name, ses.name)
  f.child.emit('exit', 17); f.child.emit('close', 17)
  assert.equal(host.isOpen(), false); assert.equal(notices, 2); assert.deepEqual(f.exits, [{ code: 17 }])
  assert.ok(b.windows[1].destroyed && b.partitions[1].cleared)
  await host.stop(); assert.equal(f.shutdowns, 0); assert.equal(f.kills, 0)
})

test('load failure and shutdown during cookie setup revoke window access; stop waits for exit', async t => {
  const f = fixture(t), host = await f.start(), b = browser(f)
  f.failLoad = true
  await assert.rejects(host.open(b.native), { message: 'LAB_HOST_WINDOW' })
  assert.ok(!host.isOpen() && b.windows[0].destroyed && b.partitions[0].cleared)
  let release, done = false
  f.failLoad = false; f.hold = true; f.cookieWait = new Promise(resolve => { release = resolve })
  const opening = assert.rejects(host.open(b.native), { code: 'LAB_HOST_WINDOW' })
  assert.equal(host.isOpen(), true)
  const stopping = host.stop().then(() => { done = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.shutdowns, 1); assert.equal(done, false); assert.equal(host.isOpen(), false)
  release(); await opening
  assert.equal(b.windows.length, 1); assert.ok(b.partitions[1].cleared)
  f.child.emit('exit', 0); await stopping
  assert.equal(done, true); assert.equal(f.kills, 0); assert.deepEqual(f.exits, [])
})
