/** 固定在 owner 的普通空间业务入口。主进程更换时，无需重启空间或更新令牌。 */
import net from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { BRIDGE_MANAGED_PLUGINS, collectMainConfiguredMcpServers, readSpaceDirectMcpServers, readSpacePiAiProviders } from '../generator.js'
import { isValidSpaceId, resolveSpaceHome } from '../paths.js'
import { checkSpaceMcpAllowance, isLoopbackRequest, parseMcpToolName, readBodyJson, writeJson } from '../mcp-proxy-server.js'
import { createFallbackPool, serviceFact } from './services-pool.js'

const PREFIX = '/dsh-isolated-workspaces/mcp-proxy'
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost'])

function selected(space, server) {
  return space.allowedGroups?.some(group => ['*', 'mcp:*', `mcp:${server}`].includes(group)
    || parseMcpToolName(String(group).replace(/^tool:/, ''))?.server === server)
}

function probeTcp(host, port) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port })
    const done = state => { socket.destroy(); resolve(state) }
    socket.once('connect', () => done('connected'))
    socket.once('error', error => done(error.code === 'ECONNREFUSED' ? 'refused' : 'unknown'))
    socket.setTimeout(300, () => done('timeout'))
  })
}

// 不读取或迁移帐号库，不向模型发送请求。独立模型代理沿用空间当前配置；这里只报告 TCP 事实。
async function localModels(mainHome, spaceId, installAnchor) {
  const { providers } = readSpacePiAiProviders(resolveSpaceHome(mainHome, spaceId), installAnchor)
  const probes = new Map(), rows = []
  for (const [provider, config] of Object.entries(providers)) {
    let url
    try { url = new URL(config.baseURL) } catch { continue }
    if (!LOOPBACK.has(url.hostname) || !['http:', 'https:'].includes(url.protocol)) continue
    const host = url.hostname === '[::1]' ? '::1' : url.hostname === 'localhost' ? '127.0.0.1' : url.hostname
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    const key = `${host}:${port}`
    if (!probes.has(key) && probes.size < 16) probes.set(key, probeTcp(host, port))
    rows.push(Promise.resolve(probes.get(key)).then(tcp => ({ provider, port, tcp: tcp || 'unknown' })))
  }
  return Promise.all(rows)
}

function mainTarget(raw) {
  if (!raw) return ''
  const url = new URL(raw)
  if (!LOOPBACK.has(url.hostname) || !url.port || url.protocol !== 'http:' || url.username || url.password
    || url.pathname !== PREFIX || url.search || url.hash) throw new Error('invalid_main_origin')
  return `${url.origin}${PREFIX}`
}

export function createSharedServices({ registry, hostManager, installAnchor, getMainProxyUrl, loadSdk }) {
  const mainHome = registry.mainHome
  const pool = createFallbackPool({ installAnchor, mainHome, load: loadSdk })
  let target = '', disposed = false
  let generation = new AbortController()
  const consumers = new Map()
  function onStatus({ spaceId, state }) {
    if (!['stopped', 'crashed', 'stopping'].includes(state)) return
    consumers.delete(spaceId)
    pool.release(spaceId)
  }
  hostManager.on?.('status', onStatus)

  function authorized(id, token, reloadSelf = false) {
    if (!isValidSpaceId(id) || !token || !hostManager.verifyMcpProxyToken(id, token, { reloadSelf })) return null
    const inst = hostManager.instances?.get(id)
    const space = registry.get(id)
    if (!space || space.archived || space.isolationMode === 'isolated' || inst?.isolationMode === 'isolated'
      || (!reloadSelf && (inst?.safeMode || space.safeMode)) || (inst && !['starting', 'running', 'keepalive'].includes(inst.state))) return null
    return space
  }

  function rowsFor(id) {
    const direct = readSpaceDirectMcpServers({ mainHome, spaceId: id, installAnchor })
    // 兼顾未写入配置文件的运行时直连；此提示只能缩小候选集，不能授予权限。
    for (const name of consumers.get(id) || []) Object.defineProperty(direct, name, { value: true })
    const rows = collectMainConfiguredMcpServers(mainHome, installAnchor, { forSharing: true })
    return { direct, rows }
  }

  function prepare(id, space) {
    const { direct, rows } = rowsFor(id)
    const pending = new Map()
    for (const row of rows) {
      if (!selected(space, row.server) || Object.hasOwn(direct, row.server)) continue
      pending.set(row.server, pool.acquire(row, id))
    }
    pool.release(id, new Set(pending.keys()))
    return { direct, rows, pending }
  }

  function mainChanged() {
    if (disposed) return
    let next
    try { next = mainTarget(getMainProxyUrl?.()) } catch { next = null }
    if (next === target) return
    target = next
    generation.abort()
    generation = new AbortController()
    if (target !== '') return pool.reset({ drain: Boolean(target) })
    // 主端退出不等旧调用。暖启动只服务此前已使用共享入口、仍在运行的空间。
    const signal = generation.signal
    setImmediate(() => {
      if (signal.aborted) return
      for (const id of consumers.keys()) {
        try {
          const space = authorized(id, hostManager.instances?.get(id)?.mcpProxyToken)
          if (space) prepare(id, space)
          else consumers.delete(id)
        } catch { /* 下一次目录请求独立报告 */ }
      }
    })
  }
  mainChanged()

  async function localCatalog(id, space, signal) {
    const { direct, rows, pending } = prepare(id, space)
    const starting = [...pending.values()].filter(item => item.code === 'STARTING')
    if (starting.length) await Promise.race([Promise.allSettled(starting.map(e => e.ready)), delay(100, null, { signal })])
    signal.throwIfAborted()
    const servers = [], tools = [], unavailable = []
    for (const row of rows) {
      const { server, mainDisabled, groupId } = row
      const entry = pending.get(server)
      const defs = entry?.code === null ? [...entry.tools.values()].map(item => item.meta)
        .filter(meta => checkSpaceMcpAllowance(space, meta.name).allowed) : []
      const connected = defs.length > 0
      const fact = entry && !connected ? serviceFact(server, entry.code || 'NO_TOOLS') : null
      if (fact) unavailable.push(fact)
      servers.push({ server, groupId, connected, toolCount: defs.length, mainDisabled, configuredInMain: true,
        selected: Boolean(entry), source: 'owner', hasConfig: space.allowedGroups.some(g => ['*', 'mcp:*', groupId].includes(g)),
        triState: connected ? 'enabled' : 'disconnected', reason: fact?.reason })
      tools.push(...defs)
    }
    const missing = new Set()
    for (const group of space.allowedGroups || []) {
      const server = group.startsWith('mcp:') ? group.slice(4) : parseMcpToolName(group.replace(/^tool:/, ''))?.server
      if (server && server !== '*' && !pending.has(server) && !Object.hasOwn(direct, server)) missing.add(server)
    }
    for (const server of missing) unavailable.push(serviceFact(server, 'MISSING'))
    return { ok: true, generatedAt: new Date().toISOString(), spaceId: id, servers, tools, unavailable }
  }

  async function forward(base, route, req, id, token, body, signal) {
    const url = new URL(base + route)
    if (!url.href.startsWith(base + '/') || url.port === String(req.socket.localPort)) throw new Error('invalid_target')
    const response = await fetch(url, {
      method: req.method, redirect: 'error', headers: { 'x-workspace-id': id, 'x-workspace-token': token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(route === '/catalog' ? 4000 : 600000)]),
    })
    return { status: response.status, data: await response.json() }
  }

  async function handler(req, res) {
    const fail = (status, code, error) => writeJson(res, status, { ok: false, code, error, retryable: false })
    try {
      if (disposed) return fail(503, 'CLOSED', '共享服务已关闭')
      if (!isLoopbackRequest(req)) return fail(403, 'NOT_LOCAL', '共享服务仅限本机')
      const id = String(req.headers['x-workspace-id'] || '')
      const token = String(req.headers['x-workspace-token'] || '')
      const url = new URL(req.url, 'http://localhost')
      if (!url.pathname.startsWith(PREFIX + '/')) return fail(404, 'NOT_FOUND', '未知共享服务')
      const route = url.pathname.slice(PREFIX.length)
      const reloadSelf = route === '/reload-self' && req.method === 'POST'
      let space = authorized(id, token, reloadSelf)
      if (!space) return fail(401, 'DENIED', '无效的工作空间令牌或未启用共享服务')
      const cancelled = new AbortController()
      res.once('close', () => { if (!res.writableEnded) cancelled.abort() })
      const signal = AbortSignal.any([cancelled.signal, generation.signal])
      const base = target
      if (reloadSelf) {
        setImmediate(() => {
          if (!disposed && authorized(id, token, reloadSelf)) void Promise.resolve().then(() => hostManager.reload(id)).catch(() => {})
        })
        return writeJson(res, 200, { ok: true, spaceId: id, reloading: true })
      }
      if (base === null) return fail(503, 'INVALID_MAIN_ORIGIN', '主端代理地址不是受支持的本机地址')
      if (route === '/catalog' && req.method === 'GET') {
        const direct = String(req.headers['x-workspace-direct'] || '').split(',').filter(s => /^[A-Za-z0-9_-]{1,32}$/.test(s))
        consumers.set(id, new Set(direct))
        const catalog = base ? forward(base, route, req, id, token, undefined, signal) : localCatalog(id, space, signal).then(data => ({ status: 200, data }))
        const [{ status, data }, modelProxies] = await Promise.all([catalog, localModels(mainHome, id, installAnchor).catch(() => [])])
        signal.throwIfAborted()
        if (!authorized(id, token)) return fail(401, 'DENIED', '空间授权已变更')
        if (!data.ok) return fail(status, 'CATALOG_FAILED', `主端目录返回 HTTP ${status}`)
        const servers = data.servers.map(({ mainConfig, ...item }) => item)
        const bridges = [...BRIDGE_MANAGED_PLUGINS].filter(plugin => space.plugins?.includes(plugin))
          .map(plugin => ({ plugin, state: base ? 'main' : 'main_offline' }))
        const unavailable = base ? servers.filter(item => !item.connected && selected(space, item.server))
          .map(item => ({ server: item.server, code: 'MAIN_DISCONNECTED', reason: `${item.server}：主端未连接` })) : data.unavailable
        return writeJson(res, 200, { ok: true, spaceId: id, generatedAt: data.generatedAt, servers, tools: data.tools,
          services: { source: base ? 'main' : 'owner', unavailable, modelProxies, bridges } })
      }
      const call = route === '/call' && req.method === 'POST'
      const bridge = route.match(/^\/plugin-bridge\/([A-Za-z0-9_-]+)(?:\/|$)/)?.[1]
      if (!call && (!bridge || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method))) return fail(404, 'NOT_FOUND', '未知共享服务')
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBodyJson(req) : undefined
      signal.throwIfAborted()
      space = authorized(id, token)
      if (!space) return fail(401, 'DENIED', '空间授权已变更')
      if (bridge) {
        if (!space.plugins?.includes(`dsh-${bridge}`) && !space.plugins?.includes(bridge)) return fail(403, 'PLUGIN_DENIED', '空间未启用此桥接插件')
        if (!base) return fail(503, 'MAIN_OFFLINE', `${bridge}：主端桥接服务未运行`)
      }
      const name = body?.name
      if (call && !checkSpaceMcpAllowance(space, name).allowed) return fail(403, 'TOOL_NOT_ALLOWED_IN_WORKSPACE', '该 MCP 工具未在工作空间白名单中授权')
      if (base) {
        const result = await forward(base, route + url.search, req, id, token, body, signal)
        return writeJson(res, result.status, result.data)
      }
      const { server } = parseMcpToolName(name)
      const { rows, direct } = rowsFor(id)
      if (Object.hasOwn(direct, server)) return fail(409, 'DIRECT', '该服务已在本空间独立直连')
      const row = rows.find(item => item.server === server)
      if (!row) return fail(503, 'MISSING', serviceFact(server, 'MISSING').reason)
      const entry = pool.acquire(row, id)
      if (entry.code) return fail(503, entry.code, serviceFact(server, entry.code).reason)
      if (!entry.tools.has(name)) return fail(404, 'TOOL_MISSING', `${server}：当前目录没有此工具`)
      const args = body.arguments && typeof body.arguments === 'object' ? body.arguments : {}
      const value = await pool.call(entry, name, args, cancelled.signal, row.config.toolCallTimeoutMs)
      if (!checkSpaceMcpAllowance(authorized(id, token), name).allowed) return fail(403, 'DENIED', '空间授权已变更')
      if (value?.isError) return fail(502, 'TOOL_ERROR', `${server}：工具返回错误，未自动重发`)
      return writeJson(res, 200, { ok: true, value })
    } catch {
      return fail(503, 'SERVICE_INTERRUPTED', '共享服务请求中断或响应无效，未自动重发')
    }
  }
  async function dispose() {
    disposed = true
    hostManager.off?.('status', onStatus)
    generation.abort()
    consumers.clear()
    await pool.dispose()
  }
  return { handler, mainChanged, dispose }
}
