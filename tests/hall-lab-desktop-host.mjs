// Serial, resource-limited runs only. No account, provider call, GUI or real profile.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PLUGIN_ROOT, resolveDshInstall } from '../lib/paths.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { WorkspaceRegistry } from '../lib/registry.js'

const plugin = 'dsh-isolated-workspaces'
const health = `/${plugin}/health`, settings = `/${plugin}/hall/settings`
const modulePath = 'lib/hall/settings.js'
const editable = `home/profiles/desktop/node_modules/${plugin}/${modulePath}`
const original = path.join(PLUGIN_ROOT, modulePath)
const real = fs.realpathSync.native
const same = (a, b) => !path.relative(real(a), real(b))
const actor = { sourceId: 'main', human: true }

// Bridge only the Electron window surface. Both login and subsequent requests go
// through the production open() path and a real, initially anonymous Chromium context.
async function browserCheck({ chromium, manager, host, id, root, mark }) {
  const { origin } = host
  const home = path.join(root, 'browser')
  fs.mkdirSync(home)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:SystemRoot|WINDIR|SystemDrive|PATH|PATHEXT|ProgramFiles(?:\(x86\))?|COMSPEC|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i.test(key)))
  Object.assign(env, { HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home, TEMP: home, TMP: home })
  const browser = await chromium.launch({ env, headless: true, executablePath: process.env.DSH_TEST_CHROME || undefined })
  let win, cleared, beforeRequest, authenticated = false, errors = 0
  try {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 960 }, serviceWorkers: 'block' })
    const page = await context.newPage()
    page.setDefaultTimeout(30000)
    page.on('pageerror', () => { errors++ })
    const ses = Object.assign(new EventEmitter(), {
      webRequest: { onBeforeRequest(...args) { beforeRequest = args.at(-1) } },
      setPermissionCheckHandler() {}, setPermissionRequestHandler() {},
      cookies: { async set({ url, name, value, httpOnly, sameSite }) {
        assert.ok(url === origin + '/' && name === 'dsh-desktop-session' && value && httpOnly && sameSite === 'strict')
        await context.addCookies([{ url, name, value, httpOnly, sameSite: 'Strict' }])
        authenticated = true
      } },
      clearStorageData() { return cleared ??= context.clearCookies() },
    })
    const session = { fromPartition(partition) {
      assert.ok(partition && !partition.startsWith('persist:'))
      return ses
    } }
    const allowed = url => {
      let accept = false
      beforeRequest({ url }, result => { accept = result.cancel === false })
      return accept
    }
    await context.route('**/*', route => {
      const url = route.request().url()
      return new URL(url).origin === origin && allowed(url) ? route.continue() : route.abort()
    })
    await context.routeWebSocket('**/*', ws => {
      const url = ws.url()
      if (new URL(url).origin === origin.replace(/^http/, 'ws') && allowed(url)) ws.connectToServer()
      else void ws.close()
    })
    class BrowserWindow extends EventEmitter {
      constructor({ webPreferences: prefs }) {
        super()
        assert.ok(!win && prefs.session === ses && prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration && !prefs.preload)
        win = this
        this.webContents = Object.assign(new EventEmitter(), {
          session: ses, setWindowOpenHandler() {}, getURL: () => page.url(), isDestroyed: () => this.isDestroyed(),
        })
      }
      isDestroyed() { return !!this.closed }
      show() {}
      focus() {}
      destroy() {
        if (this.closed) return
        this.closed = true
        this.webContents.emit('destroyed')
        this.emit('closed')
      }
      async loadURL(url) {
        assert.ok(authenticated && url === origin + '/' && allowed(url))
        const other = new URL(origin)
        other.port = other.port === '12345' ? '12346' : '12345'
        assert.ok(!allowed(other.href)) // cookies alone do not isolate ports
        assert.ok((await page.goto(url, { waitUntil: 'domcontentloaded' }))?.ok())
        this.emit('ready-to-show')
      }
    }
    mark('anonymous health check')
    const anon = await context.request.get(origin + health, { maxRedirects: 0, timeout: 8000 })
    assert.ok([401, 403, 404, 302, 303, 307, 308].includes(anon.status()) ||
      (anon.ok() && /text\/html/i.test(anon.headers()['content-type'])))
    mark('open and authenticate Chromium')
    const opened = await manager.open(id, { BrowserWindow, session })
    assert.ok(opened?.ok && host.isOpen() && win && authenticated)
    mark('authenticated browser health check')
    assert.ok(await page.evaluate(async route => {
      const res = await fetch(route, { redirect: 'error' })
      const json = await res.json()
      return !document.cookie.includes('dsh-desktop-session') && res.ok && json.ok && json.mode === 'main'
    }, health))
    mark('render workspace entry in Chromium')
    const entry = page.locator('button:visible').filter({ has: page.locator('[data-dshws-ws-icon]') }).first()
    await entry.waitFor()
    // First-run dialogs can mount asynchronously and change the active panel.
    for (const [title, action] of [[/^(预览版说明|Preview notes)$/i, /^(继续|Continue)$/i], [/^(开始使用|Get started)$/i, /^(关闭|Close)$/i]]) {
      const heading = page.getByText(title).first()
      if (await heading.waitFor({ timeout: 6500 }).then(() => true, () => false)) {
        await page.getByRole('button', { name: action }).last().click()
        await heading.waitFor({ state: 'hidden' })
      }
    }
    mark('open the workspace hall in Chromium')
    await entry.click()
    const hall = page.locator('[data-hall-role="manage"]:visible')
    const chooser = page.locator('.dshws-switcher-pop').getByRole('button', { name: /打开工作空间大厅|Open Workspace Hall/i })
    await hall.or(chooser).first().waitFor()
    if (await chooser.isVisible()) await chooser.click()
    await hall.waitFor()
    mark('show nested workspace in browser')
    try { await page.locator('.ws-entry-home [data-launch-id^="ws-"]:visible').first().waitFor({timeout:15000}) }
    catch {
      const state=await page.evaluate(async()=>{
        const res=await fetch('/dsh-isolated-workspaces/spaces')
        const data=await res.json().catch(()=>({}))
        return [res.status,data.spaces?.length??-1,document.querySelectorAll('[data-launch-id]').length,document.querySelectorAll('.ws-entry-home [role=alert]').length]
      })
      mark('workspace list HTTP/rows/buttons/alerts: '+state.join('/'))
      if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:path.join(process.env.DSH_TEST_SHOTS,'lab-load-check.png')})
      throw Error()
    }
    mark('check Chromium origin and page errors')
    assert.ok(new URL(page.url()).origin === origin && !errors)
    mark('capture rendered workspace hall')
    const shots = process.env.DSH_TEST_SHOTS
    if (shots) fs.mkdirSync(shots, { recursive: true })
    const png = await page.screenshot({ animations: 'disabled', path: shots ? path.join(shots, 'lab-desktop-host.png') : undefined })
    assert.ok(png.length > 10000 && png.readUInt32BE() === 0x89504e47)
    mark('close only the lab window')
    await page.close()
    win.destroy()
    await cleared
    assert.ok(!host.isOpen() && !(await context.cookies(origin)).some(c => c.name === 'dsh-desktop-session'))
    assert.ok((await host.request(health)).ok)
  } finally {
    try { win?.destroy(); await cleared } finally { await browser.close() }
  }
}

test('lab: real desktop-host, nested workspace, native session, Chromium and cold-load edit', {
  skip: process.env.DSH_170_SERIAL ? false : 'Real desktop copy requires a resource-limited serial run and DSH_TEST_BROWSER',
  timeout: 540000,
}, async t => {
  let stage = 'check Windows desktop and DSH_TEST_BROWSER', root, manager, id
  const mark = value => { stage = value }
  try {
    const install = resolveDshInstall()
    assert.ok(process.platform === 'win32' && install.executablePath && install.installAnchor && process.env.DSH_TEST_BROWSER)
    const { chromium } = createRequire(import.meta.url)(process.env.DSH_TEST_BROWSER)
    assert.ok(chromium)
    mark('prepare disposable registry')
    const { createLabManager } = await import('../lib/lab.js')
    const baseline = fs.readFileSync(original, 'utf8'), anchor = fs.readFileSync(install.installAnchor)
    root = fs.mkdtempSync(path.join(real(os.tmpdir()), 'lab-'))
    const mainHome = path.join(root, 'main')
    fs.mkdirSync(mainHome)
    const registry = new WorkspaceRegistry({ mainHome })
    manager = await createLabManager({ mainHome, ...install, registry })
    const run = async (action, args = {}) => {
      mark(action + (args.sessionAction ? ':' + args.sessionAction : ''))
      const response = await manager.run({ action, ...(id ? { id } : {}), ...args }, actor)
      if (!response?.ok && /^LAB_[A-Z_]{1,48}$/.test(response?.code)) mark(stage + ': ' + response.code)
      assert.ok(response?.ok === true)
      return response
    }
    const created = (await run('create', { name: 'Desktop QA', target: 'clean', includeWorkspace: true, sessionBridge: true })).lab
    id = created.id
    assert.ok(/^lab-[0-9a-f]{16}$/.test(id) && created.state === 'stopped' && !created.pid && created.sessionBridge && created.includeWorkspace)
    const start = async () => {
      const { lab } = await run('start')
      const host = await manager.inspectHost(id)
      assert.ok(lab.state === 'running' && host?.pid > 0 && host.pid === lab.pid)
      const url = new URL(host.origin)
      assert.ok(url.origin === host.origin && url.protocol === 'http:' && url.port && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      mark('check isolated main profile and plugin health')
      const state = await host.request(health)
      assert.ok(state.ok && state.mode === 'main' && state.failures?.length === 0)
      const home = real(state.mainHome), work = path.dirname(home)
      const rel = path.relative(mainHome, home)
      assert.ok(!path.isAbsolute(rel) && !rel.startsWith('..') && rel.endsWith(path.join(id, 'work', 'home')))
      return { host, work }
    }
    const stop = async () => {
      const { lab } = await run('stop')
      assert.ok(lab.state === 'stopped' && !lab.pid && !lab.humanOpen)
    }
    const { host, work } = await start()
    const copy = path.join(work, editable), exe = path.join(work, 'desktop', 'DeepSeek Harness.exe')
    mark('check physical copy and baseline response')
    for (const [dest, src] of [[copy, original], [exe, install.executablePath]]) {
      const stat = fs.lstatSync(dest)
      assert.ok(stat.isFile() && stat.nlink === 1 && !path.relative(dest, real(dest)) && !same(dest, src))
    }
    const initial = await host.request(settings)
    assert.ok(initial.ok && !Object.hasOwn(initial, 'labProbe'))
    const { run: verification } = await run('verify')
    const failed = verification.checks.findIndex(check => !check.ok)
    if (failed >= 0) mark(`verify: check ${failed + 1}`)
    assert.ok(verification.passed === true && verification.checks.length >= 5 && verification.checks.every(check => check.name && check.ok === true))
    mark('confirm nested workspace was stopped and isolated')
    const nested = await host.request(`/${plugin}/spaces?runtime=1`)
    assert.ok(nested.ok && nested.spaces.length === 1 && nested.spaces[0].runtime.state === 'stopped' && !nested.spaces[0].runtime.pid)
    assert.ok(!registry.list({ includeArchived: true }).length)
    t.diagnostic(`Nested verification: ${verification.checks.length} checks passed; outer registry empty`)
    const { session } = await run('session', { sessionAction: 'create' })
    assert.ok(session?.sessionId)
    const status = await run('session', { sessionAction: 'status', sessionId: session.sessionId })
    assert.ok(status.session.sessionId === session.sessionId && status.session.status === 'idle')
    mark('launch Chromium')
    let browserFailure
    try {
      await browserCheck({ chromium, manager, host, id, root, mark })
      t.diagnostic('Native session created without sending; Chromium authenticated, rendered and captured the workspace hall; host survived window close')
    } catch {browserFailure=stage;t.diagnostic('Browser failure: '+stage)}
    await stop()

    // Insert one read-only response field into an actual copied module, not a
    // mock endpoint. Confirm the second process really loaded that exact file.
    const snapshot = await run('snapshot')
    assert.ok(snapshot.files > 1000 && snapshot.bytes > 1024 * 1024)
    t.diagnostic(`Physical text snapshot: ${snapshot.files} files, ${snapshot.bytes} bytes, ${snapshot.skipped} exclusions`)
    const bootModule = 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js'
    const official = `desktop/resources/app/dsh/${bootModule}`
    const source = path.join(path.dirname(install.installAnchor),bootModule)
    const boot = await run('read',{path:official})
    assert.ok(boot.text === fs.readFileSync(source,'utf8'))
    const before = await run('read', { path: editable })
    const needle = 'return {ok:true,...value,patch}'
    assert.ok(before.text === baseline && before.text.split(needle).length === 2)
    const tag = randomUUID()
    const bootTag = randomUUID()
    const modified = await run('write',{path:official,expectedHash:boot.hash,text:boot.text+`\nglobalThis.__labBootProbe = {tag:'${bootTag}',url:import.meta.url}\n`})
    const text = before.text.replace(needle, `return {ok:true,...value,patch,labProbe:{tag:'${tag}',boot:globalThis.__labBootProbe,module:import.meta.url,exe:process.execPath}}`)
    const write = await run('write', { path: editable, expectedHash: before.hash, text })
    assert.ok(write.hash !== before.hash && fs.readFileSync(copy, 'utf8') === text)
    const { comparison } = await run('compare')
    const measured = comparison.probes[`workspace/${modulePath}`]
    assert.ok(!comparison.matches && measured.reference === before.hash && measured.copy === write.hash)
    assert.equal(comparison.probes['dsh/'+bootModule].copy,modified.hash)
    const second = await start()
    mark('check old session is not adopted on restart')
    const old = await manager.run({ action: 'session', id, sessionAction: 'status', sessionId: session.sessionId }, actor)
    assert.ok(!old.ok && ['LAB_DENIED', 'LAB_SESSION_SCOPE'].includes(old.code) && !old.session)
    mark('verify actual cold-loaded module and executable')
    const changed = await second.host.request(settings)
    const probe = changed.labProbe
    assert.ok(second.host !== host && changed.ok && probe?.tag === tag && same(fileURLToPath(probe.module), copy) && same(probe.exe, exe))
    mark('verify patched official boot module')
    assert.ok(probe.boot.tag===bootTag && same(fileURLToPath(probe.boot.url),path.join(work,official)))
    await stop()
    const rollback = await run('restore',{snapshotId:snapshot.snapshotId,confirmed:true})
    assert.ok(rollback.restored>=2)
    const restored = await run('read', {path:editable})
    assert.equal((await run('read',{path:official})).hash,boot.hash)
    assert.ok(fs.readFileSync(source,'utf8')===boot.text)
    const third=await start()
    assert.ok(!Object.hasOwn(await third.host.request(settings),'labProbe'))
    await stop()
    mark('check rollback and untouched source files')
    assert.ok(restored.hash === before.hash && fs.readFileSync(copy, 'utf8') === baseline)
    assert.ok(fs.readFileSync(original, 'utf8') === baseline && fs.readFileSync(install.installAnchor).equals(anchor))
    t.diagnostic('Copied executable loaded modified official dsh-app-boot AND workspace plugin; snapshot restore and third cold boot passed; both originals and manifest unchanged')
    if(browserFailure){mark(browserFailure);throw Error()}
  } catch {
    // Playwright errors can include headers, rendered text and navigation URLs.
    throw new Error(`Desktop lab regression failed at: ${stage}`)
  } finally {
    try { await manager?.dispose() } catch { throw new Error('Lab disposal failed') }
    finally {
      try { if (root) safeRemoveDir(root) } catch { throw new Error('Disposable lab cleanup failed') }
    }
  }
})
