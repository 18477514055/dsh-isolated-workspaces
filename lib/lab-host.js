// Desktop-host IPC for a physical lab copy. No app preload, default browser
// session, installation lookup, process-wide environment edits or saved login.
import fs from 'node:fs'
import path from 'node:path'
import childProcess from 'node:child_process'
import http from 'node:http'
import { randomBytes } from 'node:crypto'

const cookieName = 'dsh-desktop-session'
const failure = (code, status) => Object.assign(new Error(code), { code }, status ? { status } : {})
const quiet = fn => { try { Promise.resolve(fn()).catch(() => {}) } catch {} }
const allRequests = { urls: ['<all_urls>'] }
const blockRequests = (_details, respond) => respond({ cancel: true })

async function bounded(promise, ms, code) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(failure(code)), ms)
    })])
  } finally { clearTimeout(timer) }
}

function launchSpec(dir, id) {
  if (typeof id !== 'string' || !/^lab-[0-9a-f]{16}$/.test(id) || !path.isAbsolute(dir) || path.basename(dir) !== id || dir.includes(path.delimiter)) throw Error()
  const checked = (file, directory) => {
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
        path.relative(file, fs.realpathSync.native(file))) throw Error()
    return file
  }
  // Check each component before descending, including the parents of newly
  // created private user directories. Never mkdir recursively through a link.
  const root = checked(path.resolve(dir), true)
  function local(relative, directory = false, create = false) {
    let file = root
    const parts = ['work', ...relative.split('/')]
    for (const [i, part] of parts.entries()) {
      file = path.join(file, part)
      if (create && i && !fs.lstatSync(file, { throwIfNoEntry: false })) fs.mkdirSync(file, { mode: 0o700 })
      checked(file, directory || i < parts.length - 1)
    }
    return file
  }
  const exe = local('desktop/DeepSeek Harness.exe')
  const anchor = local('desktop/resources/app/dsh/package.json')
  if (fs.statSync(anchor).size > 1024 * 1024) throw Error()
  const { version } = JSON.parse(fs.readFileSync(anchor, 'utf8'))
  if (typeof version !== 'string' || !/^[\w.+-]{1,96}$/.test(version)) throw Error()
  const host = local('desktop/resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js')
  const primary = local('primary', true)
  const pnpm = local('primary/dependencies/pnpm/bin/pnpm.mjs')
  const nodeBin = path.dirname(local('primary/dependencies/node/bin/node.exe'))
  const home = local('home', true)
  const profile = path.dirname(local('home/profiles/desktop/package.json'))
  const cwd = local('project', true)
  const user = local('user', true, true)
  const tmp = local('user/Temp', true, true)
  const agents = local('home/.agents', true, true)
  const env = {
    HOME: user, USERPROFILE: user, TEMP: tmp, TMP: tmp,
    LOCALAPPDATA: local('user/AppData/Local', true, true), APPDATA: local('user/AppData/Roaming', true, true),
    DSH_HOME: home, DSH_MAIN_HOME: home, DSH_AGENTS_HOME: agents, DSH_PROFILE: 'desktop',
    DSH_LAB_CHILD: '1', DSH_TELEMETRY_DISABLED: '1', DSH_CLIENT_VERSION: version,
    DSH_INSTALL_ANCHOR: anchor, DSH_EXECUTABLE_PATH: exe, DSH_DESKTOP_NODE_EXECUTABLE: exe,
    ELECTRON_RUN_AS_NODE: '1', NODE_V8_COVERAGE: '',
  }
  const bins = [nodeBin]
  if (process.platform === 'win32') {
    const system = process.env.SystemRoot
    if (!system || !path.isAbsolute(system) || system.includes(';')) throw Error()
    const sys32 = path.join(system, 'System32')
    Object.assign(env, {
      SystemRoot: system, WINDIR: system, COMSPEC: path.join(sys32, 'cmd.exe'), PATHEXT: '.COM;.EXE;.BAT;.CMD',
      HOMEDRIVE: path.parse(user).root.slice(0, -1), HOMEPATH: user.slice(path.parse(user).root.length - 1),
    })
    bins.push(sys32, system)
  }
  env.PATH = bins.join(path.delimiter)
  return [exe, ['--expose-internals', host, path.dirname(anchor), profile, primary, pnpm, nodeBin],
    { cwd, env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }]
}

function readyOrigin(url) {
  if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(url)) throw Error()
  const parsed = new URL(url)
  if (!parsed.port) throw Error()
  return parsed.origin
}

// No redirects, proxies, caller-supplied headers or transport options. Only
// successful, bounded JSON reaches the internal manager, never raw HTTP errors.
function localRequest(origin, secret, signal, route, body, timeoutMs, health = false) {
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//') || /[\\#\x00-\x1f]/.test(route) ||
      route.length > 8192 || signal.aborted) throw failure('LAB_HOST_ROUTE')
  const url = new URL(route, origin)
  if (url.origin !== origin || url.username || url.password) throw failure('LAB_HOST_ROUTE')
  const data = body === undefined ? undefined : JSON.stringify(body)
  if (data !== undefined && Buffer.byteLength(data) > 4 * 1024 * 1024) throw failure('LAB_HOST_SIZE')
  const ms = Number.isSafeInteger(timeoutMs) ? Math.max(1, Math.min(timeoutMs, 120000)) : 15000
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: data === undefined ? 'GET' : 'POST', agent: false,
      signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]), headers: {
        origin, cookie: `${cookieName}=${secret}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json',
      } }, res => {
      res.on('error', () => reject(failure('LAB_HOST_HTTP')))
      if (!Number.isInteger(res.statusCode) || res.statusCode < 200 || res.statusCode >= 300) {
        reject(failure('LAB_HOST_HTTP', res.statusCode)); res.destroy(); return
      }
      if (health) { resolve(); res.destroy(); return }
      let size = 0
      const chunks = []
      res.on('data', chunk => {
        size += chunk.length
        if (size > 8 * 1024 * 1024) { reject(failure('LAB_HOST_SIZE')); res.destroy() }
        else chunks.push(chunk)
      })
      res.on('end', () => {
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (JSON.stringify(value).includes(secret)) throw Error()
          resolve(value)
        } catch { reject(failure('LAB_HOST_JSON')) }
      })
    })
    req.on('upgrade', (_response, socket) => { reject(failure('LAB_HOST_HTTP')); socket.destroy() })
    req.on('error', () => reject(failure('LAB_HOST_HTTP')))
    req.end(data)
  })
}

export function labWindow(id, origin, secret, signal) {
  let active
  const same = (raw, sockets = false) => {
    try {
      const url = new URL(raw)
      return !url.username && !url.password && ((url.protocol === 'http:' && url.origin === origin) ||
        (sockets && url.protocol === 'ws:' && url.origin === origin.replace(/^http:/, 'ws:')))
    } catch { return false }
  }
  const deny = event => event.preventDefault()
  const close = () => active?.dispose()
  signal.addEventListener('abort', close, { once: true })
  async function open(native, onClose) {
    if (signal.aborted) throw failure('LAB_HOST_STOPPED')
    if (active) {
      await active.ready
      const win = active?.win
      if (!win || win.isDestroyed()) throw failure('LAB_HOST_WINDOW')
      if (win.isMinimized?.()) win.restore()
      win.show(); win.focus(); return
    }
    const item = { dispose() {
      if (active !== item) return
      active = undefined
      // Electron may retain the session after window destruction. Replace the
      // listener closing over this host with a permanent, stateless deny rule.
      quiet(() => item.session?.webRequest.onBeforeRequest(allRequests, blockRequests))
      quiet(() => { if (item.win && !item.win.isDestroyed()) item.win.destroy() })
      quiet(() => item.session?.closeAllConnections?.())
      quiet(() => item.session?.clearStorageData())
      quiet(() => onClose?.())
    } }
    active = item
    const mount = async () => {
      const partition = `dsh-${id}-${randomBytes(16).toString('hex')}`
      const ses = native.session.fromPartition(partition, { cache: false })
      if (!ses || ses === native.session.defaultSession || ses.isPersistent?.()) throw Error()
      item.session = ses
      // Cookies do not know about ports. Guard *all* requests, not just
      // navigations, before putting the secret in the private cookie jar.
      ses.webRequest.onBeforeRequest(allRequests, (details, respond) => {
        respond({ cancel: active !== item || signal.aborted || !same(details.url, true) })
      })
      ses.setPermissionCheckHandler?.(() => false)
      ses.setPermissionRequestHandler?.((_wc, _permission, respond) => respond(false))
      ses.on?.('will-download', deny)
      await ses.cookies.set({ url: origin + '/', path: '/', name: cookieName, value: secret, httpOnly: true, sameSite: 'strict' })
      if (active !== item || signal.aborted) { quiet(() => ses.clearStorageData()); throw Error() }
      const win = item.win = new native.BrowserWindow({
        show: false, title: `DeepSeek Harness · Lab · ${id}`, width: 1280, height: 850, autoHideMenuBar: true,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
          webSecurity: true, webviewTag: false, devTools: false, navigateOnDragDrop: false },
      })
      win.once('closed', item.dispose)
      win.on?.('page-title-updated', deny)
      win.removeMenu?.()
      const wc = win.webContents
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      wc.on('will-attach-webview', deny)
      wc.on('render-process-gone', item.dispose)
      const restrict = (event, legacy) => {
        if (active !== item || signal.aborted || !same(event.url ?? legacy?.url ?? legacy)) deny(event)
      }
      for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) wc.on(name, restrict)
      await win.loadURL(origin + '/')
      if (active !== item || win.isDestroyed() || signal.aborted) throw Error()
      win.show(); win.focus()
    }
    item.ready = bounded(mount(), 45000, 'LAB_HOST_WINDOW').catch(() => {
      item.dispose(); throw failure('LAB_HOST_WINDOW')
    })
    return item.ready
  }
  return { open: async (...args) => {
    try { await open(...args) } catch { throw failure('LAB_HOST_WINDOW') }
  }, isOpen: () => Boolean(active) }
}

export async function startLabHost({ dir, id, onExit, onSpawn, onWindowReady }) {
  const secret = randomBytes(32).toString('base64url')
  const life = new AbortController()
  let child
  try { child = childProcess.spawn(...launchSpec(dir, id)) }
  catch { throw failure('LAB_HOST_LAUNCH') }
  let started = false, exited = false, stopping, resolveExit, rejectBoot, resolveBoot
  const ended = new Promise(resolve => { resolveExit = resolve })
  const ready = new Promise((resolve, reject) => { resolveBoot = resolve; rejectBoot = reject })
  const finish = code => {
    if (exited) return
    exited = true
    life.abort()
    rejectBoot(failure('LAB_HOST_EXIT'))
    resolveExit()
    if (started && !stopping) quiet(() => onExit?.({ code: Number.isInteger(code) ? code : null }))
  }
  child.once('exit', finish)
  child.once('close', finish) // failed spawn does not emit exit
  child.on('error', () => rejectBoot(failure('LAB_HOST_LAUNCH')))
  const receive = message => {
    if (message?.type === 'fatal') rejectBoot(failure('LAB_HOST_FATAL'))
    if (message?.type === 'ready') {
      try { resolveBoot(readyOrigin(message.url)) } catch { rejectBoot(failure('LAB_HOST_ORIGIN')) }
    }
  }
  child.on('message', receive)
  async function shutdown() {
    if (exited) return
    if (child.connected) quiet(() => child.send({ type: 'shutdown' }, () => {}))
    try { await bounded(ended, 8000, 'LAB_HOST_STOP') }
    catch {
      // Never use a stored PID, process.kill, taskkill or a process-name match.
      if (!exited && child.pid > 0 && child.exitCode == null && child.signalCode == null) quiet(() => child.kill('SIGKILL'))
      await bounded(ended, 5000, 'LAB_HOST_STOP')
    }
  }
  function stop() {
    if (!stopping) {
      stopping = Promise.resolve().then(shutdown).catch(err => { stopping = undefined; throw err })
      life.abort()
    }
    return stopping
  }
  try {
    if(child.pid>0)onSpawn?.(child.pid, stop)
    child.send({ type: 'desktop-auth', secret }, error => { if (error) rejectBoot(failure('LAB_HOST_AUTH')) })
    const origin = await bounded(ready, 45000, 'LAB_HOST_TIMEOUT')
    await localRequest(origin, secret, life.signal, '/', undefined, 12000, true)
    if (exited) throw failure('LAB_HOST_EXIT')
    // Only the dedicated owner holds this in memory. Never put the cookie on
    // the returned host, in runtime metadata, or in a command line.
    onWindowReady?.(secret)
    const request = async (route, body, options) => {
      try { return await localRequest(origin, secret, life.signal, route, body, options?.timeoutMs) }
      catch (err) {
        const status = Number.isInteger(err?.status) ? err.status : undefined
        throw failure('LAB_HOST_REQUEST', status)
      }
    }
    started = true
    return { pid: child.pid, origin, request, stop, ...labWindow(id, origin, secret, life.signal) }
  } catch (error) {
    // A synchronous send failure can occur before bounded() subscribed.
    ready.catch(() => {})
    await stop()
    const code = ['LAB_HOST_TIMEOUT', 'LAB_HOST_ORIGIN', 'LAB_HOST_FATAL', 'LAB_HOST_AUTH', 'LAB_HOST_EXIT', 'LAB_HOST_HTTP'].includes(error?.code)
      ? error.code : 'LAB_HOST_LAUNCH'
    throw failure(code)
  } finally { child.off('message', receive) }
}
