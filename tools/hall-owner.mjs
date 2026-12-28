// Lightweight session owner, launched on demand by the enhanced desktop only.
// No login hook, background service installation, process scan or PID-based kill.
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { runtimeDirectory, listen } from '../lib/hall/owner-channel.js'
import { OwnerManager } from '../lib/hall/owner-manager.js'
import { listenRelay } from '../lib/hall/owner-relay.js'
import { createSharedServices } from '../lib/hall/services.js'
import { WorkspaceRegistry } from '../lib/registry.js'

const prefix = '/dsh-isolated-workspaces/mcp-proxy'
const methods = new Set(['start', 'stop', 'reload', 'inspectSpaceActivity', 'refreshActivity', 'assertInterruptible',
  'sampleSpacesMetrics', 'closeTab', 'setBusy', 'startKeepAliveSpaces', 'checkWebPort'])
const redact = text => String(text).replace(/\?token=\S+/gi, '?token=…')
  .replace(/\b(Bearer|Basic)\s+\S+/ig, '$1 …').replace(/\b(token|api[_-]?key|password|cookie|secret)\s*[:=]\s*\S+/ig, '$1=…')
const safeError = e => redact(String(e?.message || e).split('；stderr:')[0]).slice(0, 500)

async function run(opts) {
  const { mainHome, installAnchor } = opts
  const registry = new WorkspaceRegistry({ mainHome }), dir = runtimeDirectory(mainHome)
  const clients = new Set()
  let hallOrigin = '', proxyUrl = '', mainProxy = '', publisher, services, relay, quitting = false, idleTimer
  let officialSeq = 0
  const officialCalls = new Map()
  function callOfficial(request) {
    const peer = publisher
    if (!peer) return { ok: false, offline: true }
    return new Promise(resolve => {
      const seq = ++officialSeq
      const settle = (value = { ok: false, uncertain: true }) => {
        clearTimeout(timer)
        officialCalls.delete(seq)
        resolve(value)
      }
      const timer = setTimeout(settle, 30000)
      officialCalls.set(seq, { peer, settle })
      try { peer.send({ officialSeq: seq, request }) } catch { settle() }
    })
  }
  const manager = new OwnerManager({ ...opts, dir, registry, getMcpProxyUrl: () => proxyUrl, getHallOrigin: () => hallOrigin })
  const setMain = (url, channel) => {
    if (url && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/dsh-isolated-workspaces\/mcp-proxy$/.test(url)) throw new Error('主界面共享服务地址无效')
    mainProxy = url
    publisher = url ? channel : undefined
    services.mainChanged()
  }
  const snapshot = id => {
    const inst = manager.instances.get(id)
    const status = manager.getStatus(id)
    return { ...status, mcpProxyToken: inst.mcpProxyToken, doctorLease: inst.doctorLease,
      stderrTail: status.stderrTail?.map(line => redact(line).slice(-2000)) }
  }
  const hasSpaces = () => [...manager.instances.values()].some(inst => inst.proc)
  const idle = () => {
    clearTimeout(idleTimer)
    if (!clients.size && !quitting && !hasSpaces()) idleTimer = setTimeout(() => { void shutdown() }, 15000)
  }
  manager.on('status', status => {
    for (const peer of clients) peer.send({ status: snapshot(status.spaceId) })
    idle()
  })
  const bridge = http.createServer((req, res) => {
    if (!services || quitting || !req.url.startsWith(prefix + '/')) return res.writeHead(404).end()
    void services.handler(req, res).catch(() => { if (!res.headersSent) res.writeHead(503); res.end() })
  })
  const portFile = path.join(dir, 'proxy-port')
  async function shutdown(channel, seq) {
    quitting = true
    manager.closing = true
    await manager.stopAll()
    if (hasSpaces()) {
      quitting = manager.closing = false
      throw new Error('有空间尚未退出；管理器已保留')
    }
    await Promise.race([services.dispose(), new Promise(resolve => setTimeout(resolve, 2500))])
    relay.close()
    bridge.close()
    bridge.closeAllConnections()
    server.close()
    try { fs.unlinkSync(portFile) } catch {}
    if (channel) channel.send({ seq, value: { ok: true, unverified: [...manager.blocked] } })
    for (const peer of clients) peer.socket.end()
    setTimeout(() => process.exit(0), 100)
  }
  let initialized, initializeError
  const ready = new Promise(resolve => { initialized = resolve })
  const server = await listen(dir, 'owner', channel => {
    clients.add(channel)
    idle()
    let clientType
    channel.on('close', () => {
      clients.delete(channel)
      for (const call of officialCalls.values()) if (call.peer === channel) call.settle()
      if (publisher === channel) setMain('')
      idle()
    })
    channel.on('message', async ({ seq, method, args, officialReply, value: answer }) => {
      try {
        if (Number.isSafeInteger(officialReply)) {
          const call = officialCalls.get(officialReply)
          if (clientType === 'main' && call?.peer === channel) call.settle(answer)
          return
        }
        await ready
        if (initializeError) throw initializeError
        if (quitting || !Number.isSafeInteger(seq) || !Array.isArray(args)) throw new Error('管理器正在退出或请求无效')
        if (!clientType) {
          const [type, origin] = args
          if (method !== 'connect' || !['main', 'shell'].includes(type)) throw new Error('缺少管理端身份')
          if (type === 'shell' && origin) {
            if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)) throw new Error('大厅地址无效')
            hallOrigin = origin
          }
          clientType = type
          return channel.send({ seq, value: { ownerPid: process.pid, proxyUrl, instances: [...manager.instances.keys()].map(snapshot) } })
        }
        if (method === 'shutdown' && clientType === 'shell') return await shutdown(channel, seq)
        if (method === 'mainProxy') {
          if (args[0] && clientType !== 'main') throw new Error('仅主端可注册代理')
          setMain(args[0], channel)
          return channel.send({ seq, value: true })
        }
        if (method === 'officialMcp') return channel.send({ seq, value: await callOfficial(args[0]) })
        if (method === 'recoverConnector') return channel.send({ seq, value: await services.recoverConnector(args[0]) })
        if (!methods.has(method)) throw new Error('未开放的空间管理操作')
        const value = await manager[method](...args)
        if (method === 'refreshActivity' || method === 'startKeepAliveSpaces' || method === 'inspectSpaceActivity') {
          for (const id of manager.instances.keys()) manager.emit('status', manager.getStatus(id))
        }
        channel.send({ seq, value })
      } catch (e) { channel.send({ seq, error: safeError(e) }) }
    })
  })
  try {
    await manager.recover()
    let priorPort = 0
    try {
      if (hasSpaces() && fs.lstatSync(portFile).isFile()) priorPort = Number(fs.readFileSync(portFile, 'utf8'))
    } catch {}
    const port = Number.isInteger(priorPort) && priorPort > 1023 && priorPort < 65536 ? priorPort : 0
    const bind = port => new Promise((resolve, reject) => {
      bridge.once('error', reject)
      bridge.listen(port, '127.0.0.1', () => { bridge.off('error', reject); resolve() })
    })
    try { await bind(port) } catch (e) {
      if (!port || !['EADDRINUSE', 'EACCES'].includes(e.code)) throw e
      await bind(0) // Never touch the new occupant. Do not block unrelated spaces.
    }
    const temp = `${portFile}.${process.pid}`
    fs.writeFileSync(temp, String(bridge.address().port), { flag: 'wx', mode: 0o600 })
    fs.renameSync(temp, portFile)
    proxyUrl = `http://127.0.0.1:${bridge.address().port}${prefix}`
    services = createSharedServices({ registry, hostManager: manager, installAnchor, getMainProxyUrl: () => mainProxy })
    relay = await listenRelay(dir, manager, proxyUrl)
    idle()
  } catch (e) { initializeError = e; throw e } finally { initialized() }
}

if (!process.send || !process.env.DSH_HALL_BOOT) throw new Error('管理器仅由大厅启动')
const boot = JSON.parse(process.env.DSH_HALL_BOOT)
delete process.env.DSH_HALL_BOOT
const finish = (msg, code) => {
  if (!process.connected) { if (code) process.exit(code); return }
  process.send(msg, () => { if (process.connected) process.disconnect(); if (code) process.exit(code) })
}
try { await run(boot); finish({ ok: true }) }
catch (e) { finish({ code: e.code || 'FAILED', error: safeError(e) }, 1) }
