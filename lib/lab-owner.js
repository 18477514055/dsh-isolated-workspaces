// Manager side. The per-lab authenticated pipe is also the singleton lock.
// A PID is a liveness hint, never a capability to issue a signal or a command.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { dial, runtimeDirectory } from './hall/owner-channel.js'
import { labWindow } from './lab-host.js'

export const ownerRole = 'space-lab'
const daemon = fileURLToPath(new URL('./lab-daemon.js', import.meta.url))
const uncertain = 'LAB_OWNER_UNCERTAIN'
export const failure = (code = uncertain) => Object.assign(Error(code), { code })
export const safeCode = (err, fallback = uncertain) => /^LAB_[A-Z0-9_]{1,48}$/.test(err?.code) ? err.code : fallback
const validPid = pid => Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff
const physical = (p, create = false) => {
  if (create && !fs.lstatSync(p, { throwIfNoEntry: false })) {
    try { fs.mkdirSync(p, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
  }
  const st = fs.lstatSync(p)
  if (!st.isDirectory() || st.isSymbolicLink() || path.relative(p, fs.realpathSync.native(p))) throw failure('LAB_PATH')
  return p
}

function controlDir(dir, meta, create = false) {
  if (!path.isAbsolute(dir) || !/^lab-[a-f0-9]{16}$/.test(meta.id) || path.basename(dir) !== meta.id ||
      !['blank','kernel','external','replica'].includes(meta.kind)) throw failure('LAB_PATH')
  const base = path.join(physical(dir), '.workspace-runtime')
  if (!create && !fs.lstatSync(base, { throwIfNoEntry: false })) return null
  // Reuse the hall's account-private ACL + short-lived public key proofs. No
  // bearer token on disk, and no listener on a loopback TCP port.
  return physical(runtimeDirectory(dir))
}

function record(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return null
  if (!st.isFile() || st.nlink !== 1 || st.size > 4096) throw failure()
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const cur = fs.fstatSync(fd)
    if (!cur.isFile() || cur.ino !== st.ino || cur.dev !== st.dev || cur.nlink !== 1 || cur.size > 4096) throw failure()
    const row = JSON.parse(fs.readFileSync(fd, 'utf8'))
    if (!validPid(row?.pid) || (row.hostPid != null && !validPid(row.hostPid))) throw failure()
    return row
  } finally { fs.closeSync(fd) }
}

function dead(pid) {
  if (!validPid(pid)) return false
  try { process.kill(pid, 0); return false } catch (e) { return e.code === 'ESRCH' }
}
const gone = row => dead(row.pid) && (!row.hostPid || dead(row.hostPid))
const same = (a, b) => a?.pid === b?.pid && a?.instanceId === b?.instanceId && a?.labId === b?.labId && a?.kind === b?.kind

// The private journal survives loss of the public status projection. A live
// legacy PID, a redirected file, or conflicting live identities fail closed.
export function ownership(dir, meta, create = false) {
  const base = controlDir(dir, meta, create)
  const journal = base && path.join(base, 'owner.json'), view = path.join(dir, 'runtime.json')
  const rows = [journal && record(journal), record(view)].filter(Boolean)
  const live = rows.filter(r => !gone(r))
  const row = live[0]
  if (row && (!base || row.labId !== meta.id || row.kind !== meta.kind || !/^[a-f0-9-]{36}$/.test(row.instanceId) ||
      live.some(r => !same(row, r) || (r.hostPid && row.hostPid && r.hostPid !== row.hostPid)))) throw failure()
  return { base, journal, view, row }
}

// Called by the daemon only, while it holds the per-directory listener.
export function publishOwner(state, data, remove = false) {
  for (const file of remove ? [state.view, state.journal] : [state.journal, state.view]) {
    physical(path.dirname(file))
    const prev = record(file)
    if (remove) {
      if (prev && same(prev, data)) fs.unlinkSync(file)
      continue
    }
    if (prev && !same(prev, data) && !gone(prev)) throw failure()
    const tmp = `${file}.${randomUUID()}`
    fs.writeFileSync(tmp, JSON.stringify(data) + '\n', { mode: 0o600, flag: 'wx' })
    try { fs.renameSync(tmp, file) } finally { try { fs.unlinkSync(tmp) } catch {} }
  }
}

function environment(dir) {
  const work = physical(path.join(dir, 'work'), true)
  const user = physical(path.join(work, 'user'), true), home = physical(path.join(work, 'home'), true)
  const tmp = physical(path.join(user, 'Temp'), true), app = physical(path.join(user, 'AppData'), true)
  const env = {
    HOME: user, USERPROFILE: user, TEMP: tmp, TMP: tmp, TMPDIR: tmp,
    APPDATA: physical(path.join(app, 'Roaming'), true), LOCALAPPDATA: physical(path.join(app, 'Local'), true),
    DSH_HOME: home, DSH_MAIN_HOME: home, DSH_AGENTS_HOME: physical(path.join(home, '.agents'), true),
    DSH_LAB_CHILD: '1', DSH_TELEMETRY_DISABLED: '1', ELECTRON_RUN_AS_NODE: '1', NODE_V8_COVERAGE: '',
    PATH: '/usr/bin:/bin',
  }
  if (process.platform === 'win32') {
    const system = process.env.SystemRoot
    if (!system || !path.isAbsolute(system) || system.includes(';')) throw failure('LAB_PATH')
    const bin = path.join(system, 'System32'), root = path.parse(user).root
    Object.assign(env, { SystemRoot: system, WINDIR: system, COMSPEC: path.join(bin, 'cmd.exe'),
      PATHEXT: '.COM;.EXE;.BAT;.CMD', PATH: [bin, system].join(';'),
      HOMEDRIVE: root.slice(0, -1), HOMEPATH: user.slice(root.length - 1) })
  }
  return { cwd: work, env }
}

// Exactly one application request per authenticated channel. Never retry it
// after a disconnect: task submission and session sends are not idempotent.
async function call(base, row, op, args, ms = 180000, lease) {
  try {
    physical(base)
    const discover = op === 'status' && !row.instanceId
    let channel
    try { channel = await dial(base, ownerRole) } catch (e) {
      if (discover && ['ENOENT','ECONNREFUSED'].includes(e.code)) return null
      throw e
    }
    return await new Promise((resolve, reject) => {
      let settled = false
      const finish = (err, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (!err && lease) lease(channel.socket)
        else channel.socket.destroy()
        if (err) reject(err); else resolve(value)
      }
      const timer = setTimeout(() => finish(failure('LAB_OWNER_TIMEOUT')), ms)
      channel.once('close', () => finish(failure()))
      channel.once('message', msg => {
        if (discover ? (msg?.labId !== row.labId || msg?.kind !== row.kind) : !same(row, msg)) return finish(failure())
        if (!msg.ok) return finish(failure(safeCode(msg)))
        finish(null, msg.value)
      })
      try { channel.send({ labId: row.labId, instanceId: row.instanceId, pid: row.pid, kind: row.kind, op, args }) }
      catch { finish(failure('LAB_OWNER_MESSAGE')) }
    })
  } catch (e) { throw failure(safeCode(e)) }
}

function handle(base, row) {
  const invoke = (op, args, ms, lease) => call(base, row, op, args, ms, lease)
  let stopping, window, remoteOpen = row.humanOpen
  const slot = { id: row.labId, kind: row.kind, pid: row.pid, instanceId: row.instanceId,
    lifecycle: row.lifecycle, protocolOrigin: row.origin, sessions: new Set(), stop }
  async function shutdown() {
    if (!gone(row)) {
      let error
      try { await invoke('stop', null, 25000) } catch (e) { error = e }
      for (let i = 0; i < 100 && !gone(row); i++) await delay(30)
      if (!gone(row)) throw error ?? failure()
    }
    window?.abort()
  }
  function stop() {
    return stopping ??= shutdown().catch(e => { stopping = null; throw e })
  }
  if (row.kind !== 'replica') {
    slot.kernel = { runTask: input => invoke('runTask', input, 600000), verify: () => invoke('verify', null, 600000),
      processFileQueue: () => invoke('processFileQueue', null, 600000), getBootManifest: () => invoke('getBootManifest'), stop }
  } else {
    slot.host = { pid: row.hostPid, origin: row.origin, stop,
      request: (route, body, options) => invoke('request', { route, body, timeoutMs: options?.timeoutMs }),
      session: args => invoke('session', args), idle: () => invoke('idle'),
      syncOpen(value) { remoteOpen = Boolean(value) }, isOpen: () => Boolean(window || remoteOpen),
      async open(native, cb) {
        if (window) return window.open(native, cb)
        const life = new AbortController()
        const cookie = await invoke('window', null, 12000, socket => {
          socket.once('close', () => life.abort())
          life.signal.addEventListener('abort', () => socket.destroy(), { once: true })
        })
        const local = labWindow(row.labId, row.origin, cookie, life.signal)
        window = { open: local.open, abort: () => life.abort() }
        const closed = () => { window = undefined; remoteOpen = false; life.abort(); cb?.() }
        try { await local.open(native, closed) } catch (e) { if (window?.open === local.open) closed(); throw e }
      },
    }
  }
  return slot
}

export async function connectOwned({ dir, meta }) {
  try {
    const { base, row } = ownership(dir, meta)
    if (!base) return null
    // Even two missing/stale records must not turn an occupied endpoint into
    // permission to delete the work tree. Discovery can only request status.
    const live = await call(base, row || { labId: meta.id, kind: meta.kind }, 'status', null, 5000)
    if (!row && live === null) return null
    if ((row && !same(row, live)) || live?.labId !== meta.id || live.kind !== meta.kind ||
        !validPid(live.pid) || !/^[a-f0-9-]{36}$/.test(live.instanceId) || !live.origin ||
        (live.kind === 'replica' && !validPid(live.hostPid))) throw failure()
    return handle(base, live)
  } catch (e) { throw failure(safeCode(e)) }
}

async function boot({ dir, meta, installAnchor, executablePath, cli, onExit }) {
  const instanceId = randomUUID()
  const follow = !cli && (meta.lifecycle ?? 'follow-dsh') === 'follow-dsh'
  const child = spawn(process.execPath, [daemon], { ...environment(dir), detached: true,
    windowsHide: true, stdio: ['ignore','ignore','ignore','ipc'] })
  const config = { dir, meta, instanceId, follow, installAnchor, executablePath, socketTmp: os.tmpdir() }
  let ready = false
  await new Promise((resolve, reject) => {
    let settled = false
    const finish = err => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ready = !err
      child.unref()
      if (ready && follow) child.channel?.unref()
      else if (child.connected) child.disconnect()
      if (err) reject(err); else resolve()
    }
    const timer = setTimeout(() => finish(failure('LAB_OWNER_TIMEOUT')), 90000)
    const send = msg => child.send(msg, e => { if (e) finish(failure('LAB_OWNER_LAUNCH')) })
    child.on('error', () => finish(failure('LAB_OWNER_LAUNCH')))
    child.once('exit', code => {
      if (!settled) finish(failure('LAB_OWNER_EXIT'))
      else if (ready) Promise.resolve().then(() => onExit?.({ code, instanceId, pid: child.pid })).catch(() => {})
    })
    child.on('message', msg => {
      if (settled || msg?.instanceId !== instanceId) return
      if (msg.phase === 'prepared') send({ commit: instanceId })
      else finish(msg.phase === 'ready' ? null : failure(safeCode(msg, 'LAB_OWNER_LAUNCH')))
    })
    send(config)
  })
  const slot = await connectOwned({ dir, meta })
  if (slot?.instanceId !== instanceId || slot.pid !== child.pid) throw failure()
  return slot
}

export async function startOwned(opts) {
  try {
    const existing = await connectOwned(opts)
    if (existing) return existing
    ownership(opts.dir, opts.meta, true)
    return await boot(opts)
  } catch (e) { throw failure(safeCode(e, 'LAB_OWNER_LAUNCH')) }
}
