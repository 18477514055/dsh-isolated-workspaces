/**
 * 空间 Host 侧共享 MCP 代理客户端（Q32 + Q42 + P0-04）。
 *
 * 严格遵循 DSH 0.3.0-rc.1 `dsh-tools/src/entries.ts` `assertToolDefinition` 契约：
 * - 每个注册到 `ctx.tools.register()` 的代理工具必须声明合法的 `output: { schema, render }`；
 * - 仅将当前空间 L2 白名单允许的 MCP 服务器工具注册到空间 `ctx.tools`（完整目录仍保存在
 *   `latestCatalog` 供空间设置 L2 三态面板展示），并在收到 `workspace/changed` 时增量增删注册；
 *   这样空间内的「工具可见性门控」即可天然按 `mcp:<server>` 整齐分组且只出现本空间授权的 MCP；
 * - 调用工具时附带空间上下文转发至主 Host `/dsh-workspaces/mcp-proxy/call`，透传多模态结果与可重试错误。
 */

import { lossless } from './fs-utils.js'

/**
 * 提取 MCP 返回 content 数组中的可读文本（与官方 dsh-mcp-client/src/tools.ts 一致）。
 * @param {any} value
 * @param {string} fallbackName
 */
function renderMcpOutput(value, fallbackName) {
  if (value === null || value === undefined) {
    return [{ type: 'text', text: '' }]
  }
  if (typeof value === 'string') {
    return [{ type: 'text', text: value }]
  }
  const blocks = Array.isArray(value.content) ? value.content : null
  if (blocks) {
    const out = []
    for (const blk of blocks) {
      if (!blk || typeof blk !== 'object') continue
      if (blk.type === 'text' && typeof blk.text === 'string') {
        out.push({ type: 'text', text: blk.text })
      } else if (blk.type === 'image' && typeof blk.data === 'string') {
        out.push({ type: 'text', text: `[MCP image: ${blk.mimeType || 'image/png'}, ${blk.data.length} base64 chars]` })
      } else {
        try {
          out.push({ type: 'text', text: JSON.stringify(blk) })
        } catch {
          out.push({ type: 'text', text: String(blk) })
        }
      }
    }
    if (out.length > 0) return out
  }
  try {
    return [{ type: 'text', text: JSON.stringify(value) }]
  } catch {
    return [{ type: 'text', text: `[${fallbackName}]` }]
  }
}

/** 符合 `assertSupportedJsonSchema` 的标准 MCP 输出 Schema */
const STANDARD_MCP_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    content: {
      type: 'array',
      items: {},
      description: 'MCP content blocks returned by the shared main-host MCP server.',
    },
    structuredContent: {
      type: 'object',
      additionalProperties: true,
    },
  },
  additionalProperties: true,
}

/**
 * 判断某个 MCP 工具是否被当前空间 L2 白名单允许注册。
 * @param {object | null} spaceRecord
 * @param {{ name: string, groupId: string }} meta
 */
function isToolAllowedBySpace(spaceRecord, meta) {
  if (!spaceRecord || spaceRecord.archived || spaceRecord.isolationMode === 'isolated' || !Array.isArray(spaceRecord.allowedGroups)) return false
  const groups = spaceRecord.allowedGroups
  return (
    groups.includes('*')
    || groups.includes('mcp:*')
    || groups.includes(meta.groupId)
    || groups.includes(`tool:${meta.name}`)
    || groups.includes(meta.name)
  )
}

/**
 * 创建空间侧共享 MCP 代理客户端管理器。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {string} opts.spaceId 空间 ID
 * @param {string} opts.primaryDir 空间主目录
 * @param {string[]} [opts.extraDirs=[]] 空间附加目录
 * @param {string} opts.proxyUrl 主 Host 代理基准 URL
 * @param {string} opts.proxyToken 空间访问令牌
 * @param {() => object | null} [opts.getSpaceRecord] 读取最新空间记录（按 L2 白名单过滤注册）
 * @param {number} [opts.syncIntervalMs=15000] 自动刷新目录间隔（ms，0 禁用轮询）
 */
export function createMcpProxyClient(opts) {
  const {
    ctx,
    spaceId,
    primaryDir,
    extraDirs = [],
    proxyUrl: configuredUrl,
    proxyToken,
    getSpaceRecord,
    syncIntervalMs = 15_000,
  } = opts
  const proxyUrl = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/dsh-(?:isolated-)?workspaces\/mcp-proxy$/.test(configuredUrl) ? configuredUrl : ''

  /** @type {Map<string, { signature: string, dispose: () => void, meta: object }>} */
  const registeredTools = new Map()
  let latestCatalog = { generatedAt: null, servers: [], tools: [] }
  let connectionState = { connected: false, lastSyncAt: null, lastError: null, registerErrors: [], shadowedByDirect: [] }
  let pollTimer = null
  let warmTimer = null
  let inFlight = null
  const lifetime = new AbortController()
  let closed = false
  let offWsChanged = null
  let offConfigReload = null
  let offPluginChanged = null

  /**
   * 探测本空间已通过官方「连接器」（`@deepseek-ai/dsh-mcp-manager/server`）/ `mcp-manager` / `dsh-mcp-connector`
   * 独立直连的 MCP 服务器名集合（Q9）。
   * 若存在同名直连服务器，共享池代理自动退让跳过，确保零工具名冲突且空间直连优先。
   */
  function detectLocalDirectMcpServers() {
    const direct = new Set()
    try {
      const mcpMgr = ctx?.get?.('mcpManager') || ctx?.mcpManager
      if (mcpMgr) {
        // 1. 官方 0.3.0-rc.2 `@deepseek-ai/dsh-mcp-manager/server` 行插件注册表（开启态才在 registrations 中）
        if (mcpMgr.registrations instanceof Map) {
          for (const srvName of mcpMgr.registrations.keys()) {
            if (typeof srvName === 'string' && srvName) direct.add(srvName)
          }
        }
        // 2. 运行中实例映射
        if (mcpMgr.instances instanceof Map) {
          for (const srvName of mcpMgr.instances.keys()) {
            if (typeof srvName === 'string' && srvName) direct.add(srvName)
          }
        }
        // 3. 兼容旧版 / dict 形式 mcpManager.config.servers
        const cfgServers = typeof mcpMgr.config?.servers?.get === 'function'
          ? mcpMgr.config.servers.get()
          : (mcpMgr.config?.servers && typeof mcpMgr.config.servers === 'object' ? mcpMgr.config.servers : null)
        if (cfgServers && typeof cfgServers === 'object') {
          for (const [srvName, srvCfg] of Object.entries(cfgServers)) {
            if (srvCfg && srvCfg.disabled !== true && srvCfg.enabled !== false) direct.add(srvName)
          }
        }
      }
    } catch {}
    try {
      const toolsSvc = ctx?.get?.('tools') || ctx?.tools
      const allDefs = []
      if (toolsSvc && typeof toolsSvc.visible === 'function') {
        const vis = toolsSvc.visible()
        if (vis instanceof Map) {
          for (const [k, cand] of vis.entries()) allDefs.push(cand?.definition?.name || cand?.name || k)
        }
      }
      for (const tName of allDefs) {
        if (typeof tName !== 'string' || !tName.startsWith('mcp__')) continue
        if (registeredTools.has(tName)) continue
        const idx = tName.indexOf('__', 5)
        if (idx > 5) direct.add(tName.slice(5, idx))
      }
    } catch {}
    return direct
  }

  async function invokeRemoteTool(toolMeta, args, exec) {
    if (closed || !proxyUrl || !proxyToken) {
      throw new Error(`共享 MCP 代理未配置，无法调用 "${toolMeta.name}"。`)
    }
    if (typeof getSpaceRecord === 'function' && !isToolAllowedBySpace(getSpaceRecord(), toolMeta)) throw new Error('共享工具授权已撤回')
    if (detectLocalDirectMcpServers().has(toolMeta.server)) throw new Error('该服务已转为本空间独立直连')
    const sid = exec?.agent?.session?.header?.id || exec?.sessionId || null
    let res, rawText
    try {
      res = await fetch(`${proxyUrl}/call`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-workspace-id': spaceId,
          'x-workspace-token': proxyToken,
        },
        body: JSON.stringify({
          name: toolMeta.name,
          arguments: args && typeof args === 'object' ? args : {},
          context: {
            workspaceId: spaceId,
            sessionId: sid,
            primaryDir,
            extraDirs,
          },
        }),
        redirect: 'error',
        signal: exec?.signal ? AbortSignal.any([exec.signal, lifetime.signal]) : lifetime.signal,
      })
      rawText = await res.text()
    } catch {
      exec?.signal?.throwIfAborted()
      connectionState = {
        ...connectionState,
        connected: false,
        lastError: `${toolMeta.server}：共享连接中断，未自动重发`,
      }
      throw new Error(connectionState.lastError)
    }

    let data = null
    try {
      data = rawText ? JSON.parse(rawText) : null
    } catch {
      data = null
    }

    if (res.status === 403) {
      throw new Error(data?.error || `工具 "${toolMeta.name}" 未在本工作空间白名单中授权。`)
    }
    if (res.status === 503 || res.status >= 500) {
      throw new Error(data?.error || `共享 MCP 代理返回 HTTP ${res.status}，未自动重发`)
    }
    if (!res.ok || !data) {
      throw new Error(data?.error || `共享 MCP 代理调用失败 (HTTP ${res.status})`)
    }
    if (data.ok === false || data.isError) {
      throw new Error(data.error || `MCP 工具 "${toolMeta.name}" 返回错误`)
    }
    const val = lossless(data.value)
    // 确保返回值符合 output.schema 对象形态
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return val
    }
    return { content: [{ type: 'text', text: String(val ?? '') }] }
  }

  /**
   * 按最新 `latestCatalog` 和空间 `allowedGroups` 白名单同步注册/卸载空间 `ctx.tools`。
   */
  function reconcileRegisteredTools() {
    const toolsSvc = ctx?.get?.('tools') || ctx?.tools
    if (!toolsSvc || typeof toolsSvc.register !== 'function') return { registered: 0, errors: [] }

    const rec = typeof getSpaceRecord === 'function' ? getSpaceRecord() : null
    const directServers = detectLocalDirectMcpServers()
    const shadowedByDirect = new Set()
    const nextNames = new Set()
    const registerErrors = []

    for (const meta of latestCatalog.tools) {
      if (!meta?.name) continue
      if (typeof getSpaceRecord === 'function' && !isToolAllowedBySpace(rec, meta)) continue
      // Q9：若空间内已独立直连同名 MCP，自动退让跳过共享池代理，零工具名冲突
      if (meta.server && directServers.has(meta.server)) {
        shadowedByDirect.add(meta.server)
        continue
      }
      nextNames.add(meta.name)

      const safeParams = (meta.parameters && typeof meta.parameters === 'object' && meta.parameters.type === 'object')
        ? meta.parameters
        : { type: 'object', properties: {} }

      const sig = JSON.stringify([meta.description, safeParams])
      const existing = registeredTools.get(meta.name)
      if (existing && existing.signature === sig) continue
      if (existing) {
        try { existing.dispose() } catch {}
        registeredTools.delete(meta.name)
      }

      try {
        const dispose = toolsSvc.register({
          name: meta.name,
          description: meta.description || `Shared MCP tool from ${meta.server}`,
          parameters: safeParams,
          output: {
            schema: STANDARD_MCP_OUTPUT_SCHEMA,
            render: (_args, value) => renderMcpOutput(value, meta.rawName || meta.name),
          },
          execute: (args, exec) => invokeRemoteTool(meta, args, exec),
        })
        registeredTools.set(meta.name, {
          signature: sig,
          dispose: typeof dispose === 'function' ? dispose : () => {},
          meta,
        })
      } catch (err) {
        const msg = `${meta.name}: ${err?.message || err}`
        registerErrors.push(msg)
        ctx?.logger?.warn?.('[dsh-workspaces/mcp-proxy-client] 注册代理工具失败 %s', msg)
      }
    }

    for (const [toolName, entry] of [...registeredTools.entries()]) {
      if (!nextNames.has(toolName)) {
        try { entry.dispose() } catch {}
        registeredTools.delete(toolName)
      }
    }

    connectionState = {
      ...connectionState,
      registerErrors: registerErrors.slice(0, 10),
      shadowedByDirect: [...shadowedByDirect].sort(),
      directServers: [...directServers].sort(),
    }
    return { registered: registeredTools.size, errors: registerErrors, shadowedByDirect: [...shadowedByDirect] }
  }

  function syncCatalog() {
    if (!inFlight) inFlight = fetchCatalog().catch(() => {
      connectionState = { ...connectionState, connected: false, lastError: '共享 MCP 目录响应异常' }
      return { ok: false, error: connectionState.lastError }
    }).finally(() => { inFlight = null })
    return inFlight
  }

  async function fetchCatalog() {
    if (closed || !proxyUrl || !proxyToken) {
      return { ok: false, skipped: true, reason: 'proxy_unconfigured' }
    }
    if (typeof getSpaceRecord === 'function' && getSpaceRecord()?.isolationMode === 'isolated') {
      reconcileRegisteredTools()
      return { ok: false, skipped: true, reason: 'isolated' }
    }
    let res
    try {
      res = await fetch(`${proxyUrl}/catalog`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(6500)]),
        headers: {
          'x-workspace-id': spaceId,
          'x-workspace-token': proxyToken,
          'x-workspace-direct': [...detectLocalDirectMcpServers()].filter(name => /^[A-Za-z0-9_-]{1,32}$/.test(name)).slice(0, 128).join(','),
        },
      })
    } catch {
      connectionState = {
        ...connectionState,
        connected: false,
        lastError: '拉取共享 MCP 目录失败或超时',
      }
      return { ok: false, retryable: true, error: connectionState.lastError }
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        latestCatalog = { generatedAt: null, servers: [], tools: [] }
        reconcileRegisteredTools()
      }
      connectionState = {
        ...connectionState,
        connected: false,
        lastError: `共享 MCP 目录返回 HTTP ${res.status}`,
      }
      return { ok: false, error: connectionState.lastError }
    }

    const data = await res.json()
    if (closed) return { ok: false, skipped: true, reason: 'disposed' }
    if (!data || data.ok !== true) {
      connectionState = {
        ...connectionState,
        connected: false,
        lastError: data?.error || '主 Host MCP 目录格式异常',
      }
      return { ok: false, error: connectionState.lastError }
    }

    latestCatalog = {
      generatedAt: data.generatedAt || new Date().toISOString(),
      servers: Array.isArray(data.servers) ? data.servers : [],
      tools: Array.isArray(data.tools) ? data.tools : [],
    }
    connectionState = {
      connected: true,
      services: data.services || null,
      lastSyncAt: new Date().toISOString(),
      lastError: null,
      registerErrors: [],
    }

    const recRes = reconcileRegisteredTools()
    // 暖机未完成时仅刷新目录，绝不重放已中断的调用。
    if (warmTimer) clearTimeout(warmTimer)
    if (syncIntervalMs > 0 && data.services?.unavailable?.some(item => item.code === 'STARTING')) {
      warmTimer = setTimeout(() => { if (!closed) void syncCatalog() }, 1200)
      warmTimer.unref?.()
    }
    return {
      ok: true,
      toolCount: latestCatalog.tools.length,
      registeredCount: recRes.registered,
      serverCount: latestCatalog.servers.length,
      registerErrorCount: recRes.errors.length,
    }
  }

  function start() {
    if (closed || !proxyUrl || !proxyToken) return
    void syncCatalog()
    if (typeof ctx?.on === 'function') {
      offWsChanged = ctx.on('workspace/changed', () => {
        if (!closed) reconcileRegisteredTools()
      })
      // 监听官方连接器启停/配置热重载事件，实时让位或恢复共享池代理工具（免重启空间）
      offConfigReload = ctx.on('app-boot/config-reload', () => {
        if (!closed) reconcileRegisteredTools()
      })
      offPluginChanged = ctx.on('plugin-manager/changed', () => {
        if (!closed) reconcileRegisteredTools()
      })
    }
    if (syncIntervalMs > 0) {
      pollTimer = setInterval(() => {
        if (!closed) void syncCatalog()
      }, syncIntervalMs)
      pollTimer.unref?.()
    }
  }

  function dispose() {
    closed = true
    lifetime.abort()
    if (warmTimer) clearTimeout(warmTimer)
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (typeof offWsChanged === 'function') {
      try { offWsChanged() } catch {}
      offWsChanged = null
    }
    if (typeof offConfigReload === 'function') {
      try { offConfigReload() } catch {}
      offConfigReload = null
    }
    if (typeof offPluginChanged === 'function') {
      try { offPluginChanged() } catch {}
      offPluginChanged = null
    }
    for (const entry of registeredTools.values()) {
      try { entry.dispose() } catch {}
    }
    registeredTools.clear()
  }

  return {
    start,
    syncCatalog,
    reconcileRegisteredTools,
    dispose,
    getCatalog: () => latestCatalog,
    getConnectionState: () => ({ ...connectionState }),
    getRegisteredToolNames: () => [...registeredTools.keys()],
  }
}
