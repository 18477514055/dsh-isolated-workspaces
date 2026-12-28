import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import url from 'node:url'
import vm from 'node:vm'
import { spawn } from 'node:child_process'
import { createDesktop } from '../lib/hall/desktop.js'
import { patchMainJsSource, patchPreloadSource, defaultDesktopPaths, readAsarEntryUtf8 } from '../tools/patch-desktop.mjs'
import { weaveMainJsSource } from '../lib/hall/v6-weaver.js'
import { BYPASS_HOOK_DATA_URL } from '../lib/hall/desktop-patch.js'

const fixture = () => {
  const windows = [], views = [], handlers = new Map(), changes = [], opens = [], closes = []
  const rows = [{ id: 'ws-a', name: 'A', state: 'running', origin: 'http://127.0.0.1:1234', busy: true },
    { id: 'ws-b', name: 'B', state: 'stopped', origin: null, scheduledCount: 1 }]
  const ipcMain = Object.assign(new EventEmitter(), {
    handle(channel, fn) { if (channel) handlers.set(channel, fn) }, removeHandler: k => handlers.delete(k),
  })
  class Contents extends EventEmitter {
    messages = []
    isDestroyed() { return !!this.closed }
    close() { this.closed = true; this.emit('destroyed') }
    send(channel, data) { this.messages.push([channel, data]) }
    focus() {}
    setWindowOpenHandler(cb) { this.popup = cb }
    async loadURL(href) {
      this.mainFrame = { url: href, origin: href === 'dsh-app://app/' ? 'dsh-app://app' : new URL(href).origin }
      if (href.endsWith('#once')) await this.invoke('ready')
    }
    getURL() { return this.mainFrame.url }
    invoke(...args) { return handlers.get('dsh-workspaces:hall')({ sender: this, senderFrame: this.mainFrame }, ...args) }
  }
  class View {
    webContents = new Contents()
    constructor(options) { views.push(this); this.options = options }
    setVisible(value) { this.visible = value }
    setBounds(value) { this.bounds = value }
  }
  class Window extends EventEmitter {
    static getAllWindows() { return windows.filter(w => !w.closed) }
    webContents = new Contents()
    contentView = { addChildView() {}, removeChildView() {} }
    constructor(options) { super(); windows.push(this); this.options = options }
    isDestroyed() { return !!this.closed }
    destroy() { this.webContents.close(); this.closed = true; this.visible = false; this.emit('closed') }
    isMinimized() { return false }
    isVisible() { return !!this.visible }
    show() { this.visible = true }
    hide() { this.visible = false }
    focus() { this.emit('focus') }
    setTitle() {}
    setBackgroundColor() {}
    getContentSize() { return [1200, 820] }
    loadURL(href) { return this.webContents.loadURL(href) }
  }
  let pid = 0, facts, main, policy = false
  const native = {
    BrowserWindow: Window, WebContentsView: View, ipcMain,
    session: { fromPartition: () => ({ setPermissionCheckHandler() {}, setPermissionRequestHandler() {} }),
      defaultSession: { webRequest: { onBeforeSendHeaders() {} } } },
    dialog: { showErrorBox: () => assert.fail('Unexpected error box') },
    busy: () => false, mandatory: () => policy, blocked: () => policy, policyFocus() {},
    mainWindow: () => main, primary: () => main, facts: () => facts,
    locale: () => 'zh-CN', relabel() {}, onFocus() {}, sessionEnd() {}, closeWindow: hide => hide(),
    async start(show) {
      facts ??= { pid: ++pid, origin: 'http://127.0.0.1:4321' }
      if (show) { main ??= new Window(); await main.loadURL('dsh-app://app/'); main.show() }
    },
    async stop() { main?.destroy(); main = facts = undefined },
  }
  const service = { origin: 'http://127.0.0.1:4567', freshUrl: () => 'http://127.0.0.1:4567/#once',
    mainEnv: { DSH_HALL_LINK: 'fixture', OTHER: 'excluded' },
    async list() { return rows }, mainChanged: async snapshot => changes.push(snapshot),
    async open(id, options) {
      opens.push({ id, ...options })
      const row = rows.find(r => r.id === id)
      row.state = 'running'; row.origin ??= 'http://127.0.0.1:1235'
      return { ...row, launchUrl: row.origin + '/?token=fixture' }
    },
    async start(id) { await this.open(id, {}) }, async stop(id) { rows.find(r => r.id === id).state = 'stopped' },
    async close(options) { closes.push(options) },
  }
  const launch = async options => { service.options = options; return service }
  return { views, windows, service, native, rows, changes, opens, closes, handlers, launch, block() { policy = true } }
}

async function boot(t) {
  const f = fixture()
  const desktop = createDesktop(f.native, f.launch)
  t.after(() => desktop.close(true))
  await desktop.boot()
  const [shell] = f.windows, [hall] = f.views
  return { ...f, shell, hall, desktop, wc: hall.webContents }
}

function configured(t, startup) {
  const f = fixture(), mainHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hall-startup-'))
  const settings = path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'hall-settings.json')
  f.native.mainHome = mainHome
  const desktop = createDesktop(f.native, f.launch)
  t.after(async () => {
    try { await desktop.close(true) } finally { fs.rmSync(mainHome, { recursive: true, force: true }) }
  })
  fs.mkdirSync(path.dirname(settings), { recursive: true })
  if (startup) fs.writeFileSync(settings, JSON.stringify({ schema: 1, revision: 1, startup }))
  return { ...f, settings, desktop }
}

test('main-first cold boot defers hall mounting, preserves owner, IPC and main-only quit', async t => {
  const { desktop, native, windows, views, changes, settings, closes } = configured(t, 'main')
  await desktop.boot()
  const [shell, main] = windows
  assert.equal(views.length, 0)
  assert.ok(main.visible && !shell.visible)
  assert.ok(desktop.mainEnv.DSH_HALL_OWNER)
  assert.equal(changes.at(-1).state, 'running')
  assert.equal(desktop.focusCurrent(), false)
  fs.writeFileSync(settings, JSON.stringify({ schema: 1, revision: 2, startup: 'hall' }))
  await main.webContents.invoke('open', 'ws-a')
  const space = views[0].webContents
  space.draft = 'in-progress'
  await space.invoke('hall', 244)
  assert.equal(views[1].bounds.x, 244)
  const pid = native.facts().pid
  await views[1].webContents.invoke('main', 'start')
  assert.ok(main.visible && !shell.visible)
  assert.equal(native.facts().pid, pid)
  await desktop.menu().find(item => item.label === '只退出主界面').click()
  assert.ok(main.closed && !native.facts() && !shell.visible)
  desktop.focusCurrent()
  assert.ok(shell.visible && !space.closed && space.draft === 'in-progress')
  assert.deepEqual(closes, [])
})

test('first tray restore after main-only quit mounts a working hall without restarting main', async t => {
  const { desktop, native, windows, views } = configured(t, 'main')
  await desktop.boot()
  await native.mainWindow().webContents.invoke('main', 'stop')
  const focused = once(windows[0], 'focus')
  assert.equal(desktop.focusCurrent(), true)
  await focused
  assert.ok(windows[0].visible && !native.facts())
  assert.equal((await views[0].webContents.invoke('main', 'status')).state, 'stopped')
})

test('closing a space opened directly from main-first reveals the deferred hall, not a blank shell', async t => {
  const { desktop, native, windows, views } = configured(t, 'main')
  await desktop.boot()
  const main = native.mainWindow()
  await main.webContents.invoke('open', 'ws-a')
  await views[0].webContents.invoke('close', 'ws-a')
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(views[0].webContents.closed && views[1].visible && windows[0].visible)
  assert.equal((await views[1].webContents.invoke('main', 'status')).state, 'running')
})

test('missing, explicit hall or malformed preferences leave the main Host stopped', async t => {
  for (const startup of [undefined, 'hall', 'broken']) {
    const { desktop, native, settings, windows, views } = configured(t, startup)
    if (startup === 'broken') fs.writeFileSync(settings, '{"startup":"main"')
    await desktop.boot()
    assert.equal(native.facts(), undefined)
    assert.equal(windows.length, 1)
    assert.ok(windows[0].visible && views[0].visible)
    assert.equal(fs.existsSync(settings), !!startup)
    await desktop.close(true)
  }
})

test('main-first failure returns to the hall and keeps a redacted, retryable status', async t => {
  const { desktop, native, windows, views, changes } = configured(t, 'main')
  const start = native.start
  let calls = 0
  native.start = async () => { calls++; throw Error('ticket=NEVER_SHOW') }
  await desktop.boot()
  assert.equal(calls, 1)
  assert.ok(windows[0].visible && views[0].visible)
  const wc = views[0].webContents
  const status = await wc.invoke('main', 'status')
  assert.equal(status.code, 'MAIN_START')
  assert.match(status.error, /\[MAIN_START\]/)
  assert.doesNotMatch(JSON.stringify(changes), /NEVER_SHOW/)
  native.start = start
  assert.equal((await wc.invoke('main', 'start')).code, undefined)
  assert.ok(!windows[0].visible && native.mainWindow().visible)
})

test('workspace IPC identifies junction, Host, origin and page failures without exposing messages', async t => {
  const { wc, service, native, views } = await boot(t)
  const originalOpen = service.open
  const check = code => assert.rejects(wc.invoke('open', 'ws-a'), error => {
    assert.match(error.message, new RegExp(`^\\[${code}\\]`))
    assert.doesNotMatch(error.message, /NEVER_SHOW|token=|stderr|127\.0\.0\.1/)
    return true
  })
  const originalList = service.list
  service.list = async () => { throw Error('token=NEVER_SHOW') }
  await check('SPACE_LIST')
  service.list = originalList
  for (const [message, code] of [
    ['无法在空间 profile 建立 dsh-isolated-workspaces junction 联接: EPERM', 'SPACE_LINK'],
    ['EPERM: operation not permitted, symlink', 'SPACE_LINK'],
    ['旧空间的身份或退出状态未确认，拒绝重复启动', 'SPACE_BUSY'],
    ['空间 host 启动超时', 'SPACE_TIMEOUT'],
    ['空间 host 提前退出', 'SPACE_EXIT'],
    ['unknown', 'SPACE_START'],
  ]) {
    service.open = async () => { throw Error(`${message}；stderr: token=NEVER_SHOW`) }
    await check(code)
  }
  service.open = async () => ({ origin: service.origin, launchUrl: 'https://bad.invalid/?token=NEVER_SHOW' })
  await check('SPACE_ORIGIN')
  service.open = originalOpen
  const View = native.WebContentsView
  native.WebContentsView = class extends View {
    constructor(opts) { super(opts); this.webContents.loadURL = async () => { throw Error('token=NEVER_SHOW') } }
  }
  await check('SPACE_PAGE')
  assert.ok(views[1].webContents.closed)
  native.WebContentsView = View
  assert.equal((await wc.invoke('open', 'ws-a')).activeId, 'ws-a')
})

test('cold native hall, two live views and real sidebar geometry survive main stop/restart/crash', async t => {
  const { desktop, shell, hall, views, native, wc, changes, closes, handlers } = await boot(t)
  assert.ok(shell.visible && shell.options.frame)
  assert.equal(native.facts(), undefined)
  assert.equal(native.mainWindow(), undefined)
  assert.equal((await wc.invoke('main', 'status')).state, 'stopped')
  await wc.invoke('open', 'ws-a')
  const a = views[1].webContents
  a.draft = 'preserve'
  await a.invoke('hall', 237)
  assert.deepEqual(hall.bounds, { x: 237, y: 0, width: 963, height: 820 })
  assert.equal(wc.messages.find(([key]) => key.endsWith(':navigate'))[1].nativeSidebar, true)
  await a.invoke('sidebar-width',352)
  assert.deepEqual(hall.bounds,{x:352,y:0,width:848,height:820})
  await assert.rejects(a.invoke('sidebar-width',999))
  await assert.rejects(wc.invoke('sidebar-width',300))
  await wc.invoke('open', 'ws-b')
  const b = views[2].webContents
  assert.equal((await a.invoke('sidebar-width',277)).ok,false)
  assert.deepEqual(await desktop.inspectQuit(), { activeTasks: true, scheduledTasks: true })
  await b.invoke('reload', 'ws-b')
  assert.deepEqual(wc.messages.at(-1), ['dsh-workspaces:request-reload', 'ws-b'])
  await b.invoke('main', 'start')
  const first = native.mainWindow()
  assert.equal(first.visible, true)
  assert.equal(shell.visible, false)
  await first.webContents.invoke('main', 'stop')
  assert.ok(first.closed && !shell.visible && !native.facts())
  desktop.focusCurrent()
  assert.equal(shell.visible, true)
  await b.invoke('open', 'ws-a')
  assert.equal(views[1].webContents, a)
  assert.equal(a.draft, 'preserve')
  assert.ok(!a.closed && !b.closed)
  const running = await desktop.onMain('start', { background: true })
  assert.equal(running.state, 'running')
  assert.ok(shell.visible && !native.mainWindow())
  const restarted = await desktop.onMain('restart', { show: true })
  assert.notEqual(running.pid, restarted.pid)
  assert.equal(desktop.failed('host'), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await desktop.onMain('status')).state, 'stopped')
  assert.ok(shell.visible && !a.closed && !b.closed)
  assert.ok(changes.some(change => change.state === 'stopping'))
  assert.deepEqual(closes, [])
  await desktop.close(true)
  assert.ok(a.closed && b.closed && shell.closed)
  assert.equal(handlers.size, 0)
  assert.deepEqual(closes, [{ all: true }])
})

test('concurrent launch coalesces; hanging transfer does not delay stop; failure is redacted and retryable', async t => {
  const { desktop, native, wc, service, shell, rows, views } = await boot(t)
  const originalStart = native.start
  let count = 0
  native.start = async show => { count++; await originalStart(show) }
  await Promise.all(Array.from({ length: 6 }, () => desktop.onMain('start', { background: true })))
  assert.equal(count, 1)
  rows[0].allowMainControl = true
  await wc.invoke('open', 'ws-a')
  let complete
  const pending = new Promise(resolve => { complete = resolve })
  service.mainChanged = () => pending
  const a = views[1].webContents
  assert.equal((await a.invoke('main', 'stop')).state, 'stopped')
  assert.ok(shell.visible && !a.closed && !native.facts())
  complete()
  native.start = async () => { throw Error('raw network transcript ?token=NEVER_SHOW') }
  await assert.rejects(a.invoke('main', 'start'), err => !err.message.includes('NEVER_SHOW'))
  assert.ok(!(await a.invoke('main', 'status')).error.includes('NEVER_SHOW'))
  native.start = originalStart
  assert.equal((await a.invoke('main', 'start')).state, 'running')
  assert.equal((await desktop.onMain('status')).error, undefined)
  await desktop.onMain('stop')
})

test('origin/frame checks, URL rejection, fixed actions, no borrowed management data', async t => {
  const { wc, handlers, views, service, opens, desktop, block, shell } = await boot(t)
  const handle = handlers.get('dsh-workspaces:hall')
  const { mainFrame } = wc
  await assert.rejects(handle({ sender: wc, senderFrame: { ...mainFrame } }, 'list'))
  await assert.rejects(handle({ sender: wc, senderFrame: null }, 'list'))
  const evil = new wc.constructor()
  evil.mainFrame = mainFrame
  await assert.rejects(evil.invoke('main', 'start'))
  wc.mainFrame = { ...mainFrame, origin: 'null' }
  await assert.rejects(wc.invoke('main', 'start'))
  wc.mainFrame = mainFrame
  await assert.rejects(wc.invoke('open', '../app'))
  await assert.rejects(wc.invoke('open', 'absent'))
  await assert.rejects(wc.invoke('main', 'shell'))
  assert.equal(opens.length, 0)
  assert.deepEqual(Object.keys((await wc.invoke('list'))[0]), ['id', 'name', 'state'])
  await wc.invoke('open', 'ws-a')
  const a = views[1].webContents
  await assert.rejects(a.invoke('main', 'stop'), 'minimal control plane may not stop main')
  await assert.rejects(a.invoke('reload', 'ws-b'))
  await assert.rejects(a.invoke('close', 'ws-b'))
  assert.equal(a.popup().action, 'deny')
  let rejected = false
  a.emit('will-redirect', { url: 'http://127.0.0.1:1234/', preventDefault() { rejected = true } })
  assert.equal(rejected, false)
  a.emit('will-redirect', { preventDefault() { rejected = true } }, service.origin)
  assert.equal(rejected, true)
  service.open = async () => ({ origin: 'http://127.0.0.1:1235', launchUrl: 'https://invalid.test/?token=NO_LEAK' })
  await assert.rejects(wc.invoke('open', 'ws-b'), e => !e.message.includes('NO_LEAK'))
  assert.equal(views.length, 2)
  block()
  await assert.rejects(wc.invoke('main', 'start'))
  assert.deepEqual(desktop.menu(), [])
  await desktop.policy()
  assert.equal(shell.visible, false)
  assert.equal(desktop.failed('host'), false, 'mandatory update preserves official failure handling')
})

test('close-to-tray differs from explicit quit; guarded tray start and stop resolve current IDs', async t => {
  const { desktop, shell, native, closes, rows, views } = await boot(t)
  let prevented = false
  shell.emit('close', { preventDefault() { prevented = true } })
  assert.ok(prevented && !shell.visible)
  assert.equal(closes.length, 0)
  const submenu = () => desktop.menu().find(x => x.submenu).submenu[1].submenu
  await submenu()[1].click()
  assert.equal(rows[1].state, 'running')
  assert.equal(views.length, 1)
  await submenu()[0].click()
  assert.ok(shell.visible && !native.facts())
  await submenu()[1].click()
  assert.equal(rows[1].state, 'stopped')
  assert.equal(views[1].webContents.closed, true)
})

test('preload-bridge.cjs: no hall API in official rescue, no desktop privileges in independent views, zero edits to official preload', async () => {
  assert.equal(patchPreloadSource('globalThis.official = true').source, 'globalThis.official = true')
  const bridgeSrc = fs.readFileSync(new URL('../lib/hall/preload-bridge.cjs', import.meta.url), 'utf8')
  for (const mode of ['', 'space', 'hall', 'main']) {
    const exposed = {}, calls = []
    const el = {
      contextBridge: { exposeInMainWorld: (k, value) => { exposed[k] = value } },
      ipcRenderer: Object.assign(new EventEmitter(), { invoke: (...args) => calls.push(args) }),
      webUtils: { getPathForFile: f => String(f) },
    }
    const ctx = { process: { isMainFrame: true, argv: mode ? ['--dsh-hall-view=' + mode] : [] }, navigator: { userActivation: { isActive: true } }, require: () => el }
    vm.runInNewContext(`(function(){${bridgeSrc}\n})()`, ctx)
    if (!mode) { assert.deepEqual(exposed, {}); continue }
    assert.equal(exposed.dshHallShell.kind, mode)
    exposed.dshWorkspaceTabs.openOrFocus({ id: 'ws-a', launchUrl: 'file:///forbidden' })
    assert.deepEqual(calls[0], ['dsh-workspaces:hall', 'open', 'ws-a', false])
    assert.equal(exposed.ipcRenderer, undefined)
    if (mode === 'space') {
      ctx.navigator.userActivation.isActive = false
      await assert.rejects(exposed.dshHallShell.main('stop'))
      assert.equal(calls.length, 1)
    }
  }
})

// Run the actual v6 in-memory woven main() and DesktopBackendController under Node.
const paths = defaultDesktopPaths()
const original = [paths.asarPath + '.bak', paths.asarPath, path.join(paths.backupDir, 'app.asar.orig')].find(p => {
  if (!fs.existsSync(p)) return false
  return ['0.3.0-rc.4','0.3.0-rc.5'].includes(JSON.parse(readAsarEntryUtf8(p, 'package.json')).version) && !readAsarEntryUtf8(p, 'lib/main.js').includes('dsh-workspaces:desktop-patch:start')
})

const version = original && JSON.parse(readAsarEntryUtf8(original,'package.json')).version
test(`${version} v6 woven main() cold boot + real controller starts/stops two test PIDs, official quit & rescue`, { skip: !original, timeout: 20000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hall-desktop-'))
  const rawMain = readAsarEntryUtf8(original, 'lib/main.js')
  const tailPatched = patchMainJsSource(rawMain, { version }).source
  assert.ok(tailPatched.includes('dsh-workspaces-patch-rev:6'))
  const source = weaveMainJsSource(rawMain, { mode: 'hall', bypassHookDataUrl: BYPASS_HOOK_DATA_URL }).source
  const main = source.slice(source.indexOf('async function main() {'), source.indexOf('if (claimDesktopSingleInstance(app,'))
  const controller = source.slice(source.indexOf('var DesktopBackendController = class'), source.indexOf('//#endregion', source.indexOf('var DesktopBackendController = class')))
  const profile = path.join(dir, 'profiles', 'desktop'), name = 'dsh-isolated-workspaces'
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module', version }))
  fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-desktop-host', name] } } }))
  const children = [], hosts = [], fatals = []
  let desktop
  t.after(async () => {
    delete globalThis.__DSH_WS_V6_INIT_HALL__
    delete globalThis.__DSH_WS_V6_HALL__
    delete globalThis.__DSH_WS_V6_BYPASS__
    delete globalThis.__DSH_WS_V6_QUICK_STOP__
    await desktop?.close(true)
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const run = async rescue => {
    delete globalThis.__DSH_WS_V6_HALL__
    globalThis.__DSH_WS_V6_BYPASS__ = rescue === true
    const f = fixture()
    if (rescue === 'broken') f.service.freshUrl = () => 'https://invalid.test/#broken'
    if (rescue === 'main-first') {
      const data = path.join(dir, 'plugin-data', name)
      fs.mkdirSync(data, { recursive: true })
      fs.writeFileSync(path.join(data, 'hall-settings.json'), JSON.stringify({ schema: 1, revision: 1, startup: 'main' }))
    }
    if (rescue === true) {
      delete globalThis.__DSH_WS_V6_INIT_HALL__
    } else {
      globalThis.__DSH_WS_V6_INIT_HALL__ = async opts => (desktop = createDesktop(opts, f.launch))
    }
    const app = Object.assign(new EventEmitter(), { isPackaged: true, getPath: () => dir, getAppPath: () => dir,
      getVersion: () => version, getPreferredSystemLanguages: () => [], setAboutPanelOptions() {}, setAsDefaultProtocolClient() {},
      quit() { let prevented = false; app.emit('before-quit', { preventDefault() { prevented = true } }); if (!prevented) app.emit('will-quit') } })
    const noop = () => {}, empty = async () => {}, locale = () => ({ id: 'zh-CN', messages: {} })
    class Stub {
      constructor(options) { this.options = options }
      async load() { return { kind: 'ready' } }
      relabel() {} async dispose() {} bind() {} attach() {} async check() {} async applyRelease() {}
      async closeAndWait() {} async confirm() { return true }
    }
    const warnings = []
    const deps = { ...f.native, console: { ...console, warn: (...args) => warnings.push(args) }, process: { platform: 'win32', env: {}, resourcesPath: dir, argv: rescue === true ? ['--dsh-official-start'] : [] },
      app, url, join: path.join, fileURLToPath: url.fileURLToPath, readFile$1: fs.promises.readFile,
      readFileSync: fs.readFileSync, realpathSync: fs.realpathSync, readDesktopSettings: empty, pruneCrashReports: noop,
      runtimeResources: () => ({ dsh: dir, node: process.execPath }), resolveDesktopPaths: () => ({ profile }), resolveDshHome: () => dir,
      DesktopProjectManager: Stub, readDesktopLoginShellEnvironment: async () => ({ environment: {}, failures: [] }), resolveDesktopLoginShellConfig: noop,
      installDesktopFileDrag: () => empty, resolveDesktopStartupLocale: locale, resolveDesktopLocale: locale, currentDesktopLocale: locale,
      DesktopUpdateOverlays: Stub, DesktopUpdateDialog: Stub, DesktopCommandManager: Stub,
      SCHEME: 'dsh-app', DesktopBrowserGuests: Stub, createDesktopSharedTextures: () => ({ reset: empty, dispose: empty }), DesktopPlatformView: Stub,
      DesktopHostProcess: class {
        constructor(_node, _dsh, _profile, options) { this.options = options; hosts.push(this) }
        async start() {
          this.child = spawn(process.execPath, ['-e', 'process.on("disconnect",()=>process.exit(0));process.send("ready")'], { cwd: dir, env: {}, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
          children.push(this.child)
          await once(this.child, 'message')
          return { injections: [], url: 'http://127.0.0.1:4689/' }
        }
        async stop() { if (this.child.connected) { const exited = once(this.child, 'exit'); this.child.disconnect(); await exited } }
        async inspectQuit() { return { activeTasks: false, scheduledTasks: false } }
      },
      developmentHostInspectPort: noop, desktopClientVersion: noop, removeLegacyHostCookies: empty,
      connectDesktopWelcome: () => ({ analyticsEnabled: async () => false, read: async () => ({ loggedIn: true }), account: { watch: noop } }),
      DesktopUpdateSettings: Stub, DesktopUpdateCoordinator: Stub, DesktopUpdateSchedule: Stub,
      resolveDesktopUpdateScheduleConfig: noop, protocol: { handle: noop }, installDesktopDirectoryPicker: noop,
      installMicrophonePermissions: noop, installDesktopShortcuts: () => new Stub(), installFileActions: noop,
      DESKTOP_IPC: {}, PLATFORM_IPC: {}, powerMonitor: new EventEmitter(), Menu: { setApplicationMenu: noop, buildFromTemplate: noop },
      DesktopTray: Stub, DesktopBackgroundNotice: Stub, DesktopQuitConfirmation: Stub, nativeImage: { createFromPath: noop },
      resolveDesktopPolicyConfig: noop, presentDesktopUpdate: noop, reportFatal: err => fatals.push(String(err)), recovery: { active: false },
      createWindow: () => new f.native.BrowserWindow(), nativeTheme: {}, writeDesktopLocaleCache: noop, needsWelcome: () => false,
      chromeFallbackFill: noop, stopOperationReports: empty, errorState: failure => ({ phase: 'error', failure }),
    }
    const module = path.join(dir, `test-${rescue}.mjs`)
    fs.writeFileSync(module, `export async function run(deps){const {${Object.keys(deps).join(',')}}=deps;let shuttingDown=false,windowsLanguage,focusPrimaryWindow,backendReady,stopForRecovery,operationJournal,skipQuitConfirmation=false;\n${controller}\n${main}\nawait main(); return focusPrimaryWindow}`)
    const focus = await (await import(url.pathToFileURL(module).href)).run(deps)
    assert.deepEqual(warnings, rescue === 'broken' ? [['desktop: v6 hall boot failed, using official startup']] : [])
    return { ...f, app, focus }
  }
  const f = await run(false)
  assert.deepEqual(fatals, [])
  assert.equal(hosts.length, 0)
  assert.equal(f.windows.length, 1)
  assert.equal(f.views[0].options.webPreferences.additionalArguments[0], '--dsh-hall-view=hall')
  const control = f.service.options.onMain
  const start = await control('start', { show: true })
  assert.equal(start.pid, children[0].pid)
  assert.equal(hosts[0].options.environment.DSH_HALL_ORIGIN, f.service.origin)
  assert.equal(hosts[0].options.environment.DSH_HALL_LINK, 'fixture')
  assert.equal(hosts[0].options.environment.OTHER, undefined)
  assert.equal(Boolean(globalThis.__DSH_WS_V6_BYPASS__), false)
  assert.equal(f.windows[1].visible, true)
  await control('stop')
  assert.equal(children[0].exitCode, 0)
  assert.ok(f.windows[1].closed && !f.windows[0].visible)
  f.focus()
  assert.ok(f.windows[0].visible)
  const next = await control('start', { background: true })
  assert.notEqual(next.pid, start.pid)
  assert.equal(f.windows.length, 2, 'no new hidden main window')
  assert.deepEqual(f.closes, [])
  const quit = async app => { const end = once(app, 'will-quit'); app.quit(); await end }
  await quit(f.app)
  assert.deepEqual(f.closes, [{ all: true }])
  assert.equal(children[1].exitCode, 0)
  const rescue = await run(true)
  assert.equal(rescue.views.length, 0)
  assert.equal(rescue.windows.length, 1)
  assert.equal(hosts.length, 3)
  assert.equal(hosts[2].options.environment.DSH_HALL_ORIGIN, undefined)
  assert.equal(Boolean(globalThis.__DSH_WS_V6_BYPASS__), true)
  await quit(rescue.app)
  assert.equal(children[2].exitCode, 0)
  const broken = await run('broken')
  assert.equal(broken.views.length, 0)
  assert.deepEqual(broken.closes, [{ all: false }])
  assert.equal(broken.windows.length, 2)
  assert.ok(broken.windows[0].closed && broken.windows[1].visible)
  assert.equal(hosts[3].options.environment.DSH_HALL_LINK, undefined)
  assert.equal(Boolean(globalThis.__DSH_WS_V6_BYPASS__), true)
  await quit(broken.app)
  assert.equal(children[3].exitCode, 0)
  const preferred = await run('main-first')
  assert.equal(hosts.length, 5)
  assert.equal(hosts[4].options.environment.DSH_HALL_ORIGIN, preferred.service.origin)
  assert.equal(Boolean(globalThis.__DSH_WS_V6_BYPASS__), false)
  assert.ok(!preferred.windows[0].visible && preferred.windows[1].visible)
  assert.equal(preferred.views.length, 0)
  await preferred.service.options.onMain('stop')
  assert.equal(children[4].exitCode, 0)
  const restore = once(preferred.windows[0], 'focus')
  preferred.focus()
  await restore
  assert.ok(preferred.windows[0].visible && preferred.views[0].visible)
  assert.equal(hosts.length, 5)
  await quit(preferred.app)
  assert.deepEqual(preferred.closes, [{ all: true }])
  assert.deepEqual(fatals, [])
})
