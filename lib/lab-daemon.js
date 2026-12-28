// One detached owner per lab. The project lives in a terminable worker so a
// blocked JS loop cannot prevent this process from answering a stop request.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { once } from 'node:events'
import { listen } from './hall/owner-channel.js'
import { failure, safeCode, ownership, publishOwner, ownerRole } from './lab-owner.js'
import { startLabHost } from './lab-host.js'
import { runLabSession } from './lab-session.js'

const methods = new Set(['runTask','verify','getBootManifest','processFileQueue'])
async function project() {
  try {
    const { createProjectRuntime } = await import('./lab-project.js')
    const runtime = await createProjectRuntime(workerData)
    for (const name of [...methods, 'stop']) if (typeof runtime?.[name] !== 'function') throw failure('LAB_PROJECT_INVALID')
    await runtime.getBootManifest()
    parentPort.on('message', async ({ seq, op, args }) => {
      try {
        if (op !== 'stop' && !methods.has(op)) throw failure('LAB_OWNER_METHOD')
        const value = await runtime[op](args)
        parentPort.postMessage({ seq, ok: true, value })
      } catch (e) { parentPort.postMessage({ seq, code: safeCode(e, 'LAB_PROJECT_TASK') }) }
    })
    parentPort.postMessage({ seq: 0, ok: true })
  } catch (e) { parentPort.postMessage({ seq: 0, code: safeCode(e, 'LAB_PROJECT_BOOT') }) }
}

function startWorker(data, onExit) {
  const worker = new Worker(new URL(import.meta.url), { workerData: data, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 192 } })
  const pending = new Map()
  let seq = 0, ended = false, closing = false
  const wait = (id, ms) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => pending.get(id)?.({ code: 'LAB_OWNER_TIMEOUT' }), ms)
    pending.set(id, msg => {
      clearTimeout(timer); pending.delete(id)
      if (msg.ok) resolve(msg.value); else reject(failure(safeCode(msg)))
    })
  })
  const ready = wait(0, 45000)
  worker.on('message', msg => pending.get(msg?.seq)?.(msg))
  worker.on('error', () => { /* exit settles all outstanding requests */ })
  worker.once('exit', () => {
    ended = true
    for (const settle of pending.values()) settle({ code: 'LAB_PROJECT_EXIT' })
    if (!closing) onExit()
  })
  async function invoke(op, args) {
    if (ended) throw failure('LAB_PROJECT_EXIT')
    const id = ++seq
    worker.postMessage({ seq: id, op, args })
    return wait(id, op === 'stop' ? 3000 : 600000)
  }
  return { ready, invoke, async stop() {
    closing = true
    if (!ended && !pending.size) await invoke('stop').catch(() => {})
    if (!ended) await worker.terminate()
  } }
}

async function serve(config) {
  const { dir, meta, installAnchor, executablePath, instanceId, follow, socketTmp } = config
  const { id: labId, kind, lifecycle = 'follow-dsh' } = meta
  const identity = { labId, kind, instanceId, pid: process.pid }
  const row = { schema: 1, ...identity, startedAt: new Date().toISOString(), lifecycle, phase: 'starting', origin: null }
  let state, server, host, stopHost, kernel, cookie, windowSocket, idleTimer, closing, parentGone = false, committed = false
  let busy = 0, idleRequested = false, exited = false, published = false
  const sessions = new Set()
  const childExit = () => {
    exited = true
    if (row.phase === 'running') void closeAndExit(1)
  }
  const notify = (phase, code) => new Promise(resolve => {
    if (!process.connected) return resolve(false)
    process.send({ phase, instanceId, code }, err => resolve(!err))
  })
  function publish() { publishOwner(state, row) }
  async function shutdown() {
    clearTimeout(idleTimer)
    row.phase = 'stopping'
    if (published) { try { publish() } catch {} }
    windowSocket?.destroy()
    if (stopHost) await stopHost()
    if (kernel) await kernel.stop()
    cookie = undefined
  }
  function stop() {
    return closing ??= shutdown().catch(e => { closing = null; throw e })
  }
  function exit(code) {
    // Only the listener owner removes its own generation, after actual host
    // exit / worker termination. Unexpected owner death leaves recovery data.
    if (published) { try { publishOwner(state, row, true) } catch {} }
    server?.close()
    process.exit(code)
  }
  async function closeAndExit(code) {
    try { await stop(); exit(code) } catch {
      // Retain the original child handle and ownership records if an OS-level
      // exit did not arrive yet. Never substitute a PID-based fallback.
      setTimeout(() => void closeAndExit(code), 3000)
    }
  }
  function scheduleIdle() {
    if (lifecycle !== 'stop-on-idle' || !idleRequested || busy || windowSocket || closing) return
    clearTimeout(idleTimer)
    idleTimer = setTimeout(async () => {
      if (busy || windowSocket || closing) return
      // An accepted desktop prompt may continue long after the send receipt.
      // An unreadable session is not proof of idle.
      for (const sessionId of sessions) {
        const r = await runLabSession({ host, args: { sessionAction: 'status', sessionId } })
        if (r.ok && ['idle','error'].includes(r.session.status)) sessions.delete(sessionId)
      }
      if (!sessions.size && !busy && !windowSocket && !closing) await closeAndExit(0)
      else scheduleIdle()
    }, sessions.size ? 2500 : 1000)
  }
  async function dispatch(channel, op, args) {
    if (op === 'status') {
      if (row.phase !== 'running') throw failure(row.phase === 'starting' ? 'LAB_OWNER_STARTING' : 'LAB_OWNER_STOPPING')
      return { ...row, humanOpen: Boolean(windowSocket) }
    }
    if (row.phase === 'starting') throw failure('LAB_OWNER_STARTING')
    if (op === 'stop') { await stop(); return true }
    if (closing || row.phase !== 'running') throw failure('LAB_OWNER_STOPPING')
    if (op === 'window' && host) {
      if (windowSocket) throw failure('LAB_WINDOW_OPEN')
      windowSocket = channel.socket
      row.humanOpen = true
      channel.once('close', () => {
        windowSocket = null; row.humanOpen = false
        if (row.phase === 'running') { try { publish() } catch {} }
        scheduleIdle()
      })
      publish()
      return cookie
    }
    if (op === 'idle' && host) { idleRequested = true; scheduleIdle(); return true }
    if (busy) throw failure('LAB_OWNER_BUSY')
    clearTimeout(idleTimer)
    busy++
    try {
      if (host && op === 'request') return await host.request(args.route, args.body, { timeoutMs: args.timeoutMs })
      if (host && op === 'session' && meta.sessionBridge) {
        const result = await runLabSession({ host, args })
        if (result.ok && args.sessionAction === 'send') { sessions.add(result.session.sessionId); idleRequested = true }
        return result
      }
      if (kernel && methods.has(op)) {
        if (op !== 'getBootManifest') idleRequested = true
        return await kernel.invoke(op, args)
      }
      throw failure('LAB_OWNER_METHOD')
    } finally { busy--; scheduleIdle() }
  }
  function connection(channel) {
    const initial = setTimeout(() => channel.socket.destroy(), 5000)
    channel.once('close', () => clearTimeout(initial))
    channel.once('message', async msg => {
      clearTimeout(initial)
      let reply
      try {
        const discover = msg?.op === 'status' && msg.pid == null && msg.instanceId == null && msg.labId === labId && msg.kind === kind
        if (!discover && !Object.entries(identity).every(([key, value]) => msg?.[key] === value)) throw failure()
        const value = await dispatch(channel, msg.op, msg.args)
        reply = { ...identity, ok: true, value }
        if (Buffer.byteLength(JSON.stringify(reply)) > 12 * 1024 * 1024) throw failure('LAB_OWNER_SIZE')
      } catch (e) { reply = { ...identity, ok: false, code: safeCode(e) } }
      const ending = reply.ok && msg.op === 'stop'
      if (ending) {
        channel.once('close', () => exit(0))
        setTimeout(() => exit(0), 500)
      }
      try { channel.send(reply) } catch { channel.socket.destroy() }
      if (msg?.op !== 'window' || !reply.ok) channel.socket.end()
    })
  }
  process.once('disconnect', () => {
    parentGone = true
    if (!committed) exit(1)
    if (follow && row.phase === 'running') void closeAndExit(0)
  })
  try {
    state = ownership(dir, meta)
    if (!state.base || state.row) throw failure('LAB_OWNER_EXISTS')
    // For long Unix socket names the shared hall transport uses os.tmpdir().
    // Resolve it in the controller's namespace only while opening this socket.
    const tmp = process.env.TMPDIR
    try {
      if (process.platform !== 'win32') process.env.TMPDIR = socketTmp
      server = await listen(state.base, ownerRole, connection)
    } finally { process.env.TMPDIR = tmp }
    if (ownership(dir, meta).row) throw failure('LAB_OWNER_EXISTS')
    published = true
    publish()
    // Never load an orphan project after the starter lost its write lock.
    const commit = once(process, 'message', { signal: AbortSignal.timeout(10000) })
    if (!await notify('prepared') || (await commit)[0]?.commit !== instanceId || parentGone) throw failure()
    committed = true
    if (kind === 'replica') {
      host = await startLabHost({ dir, id: labId, onExit: childExit,
        onSpawn(pid, shutdown) { stopHost = shutdown; row.hostPid = pid; publish() }, onWindowReady(value) { cookie = value } })
      row.origin = host.origin
    } else {
      kernel = startWorker({ dir, meta, installAnchor, executablePath, instanceId }, childExit)
      await kernel.ready
      row.origin = `lab+ipc://${labId}/${instanceId}`
    }
    if (exited || (parentGone && follow)) throw failure('LAB_OWNER_EXIT')
    row.phase = 'running'
    publish()
    await notify('ready')
  } catch (e) {
    try { await stop() } catch { await notify('failed', 'LAB_OWNER_UNCERTAIN'); return closeAndExit(1) }
    await notify('failed', safeCode(e, 'LAB_OWNER_LAUNCH'))
    exit(1)
  }
}

if (!isMainThread && parentPort) await project()
else if (process.send && process.env.DSH_LAB_CHILD === '1') {
  const timer = setTimeout(() => process.exit(1), 10000)
  process.once('message', config => { clearTimeout(timer); void serve(config) })
}
