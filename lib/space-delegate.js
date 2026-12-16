/**
 * 跨空间会话检索（运行态 + 休眠态离线 zstd 解压）与空间侧受鉴权远程委托执行引擎。
 *
 * 架构边界：
 * 1. 离线/全量会话浏览与搜索：直接扫描 `<spaceHome>/sessions/<cwd-slug>/<sessionId>/session.v4.jsonl.zstd`
 *    （使用 Node 24 原生 `zlib.zstdDecompressSync`），无论空间处于运行态还是休眠态均可毫秒级查询；
 * 2. 运行中空间远程委托：空间 Host 挂载受 `mcpProxyToken` 强鉴权的 `/internal/delegate/*` 接口，
 *    调用官方 `@deepseek-ai/dsh-api-session-controller` 的 `create` / `prompt` / `state` / `wait` / `rename`，
 *    令委托任务真正在目标空间的隔离沙箱、MCP、模型、插件与台账中执行，且留存真实可见会话；
 * 3. 单向总控防递归：目标空间仅持有本空间 `workspace_*` 工具，无跨空间总控工具，天然杜绝递归死循环。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { resolveSpaceHome } from './paths.js'

const MAX_ZSTD_READ_BYTES = 24 * 1024 * 1024 // 单会话最多解压 24MB，防极端巨大会话拖慢查询

// DSH 每次 append 都追加独立帧；Node 24 的同步 API 可能只消费第一帧。
function decodeSessionFrames(buf) {
  const parts = []
  let remaining = MAX_ZSTD_READ_BYTES
  while (buf.length) {
    if (!remaining) throw new Error('session too large')
    const { buffer, engine } = zlib.zstdDecompressSync(buf, { info: true, maxOutputLength: remaining })
    if (!(engine.bytesWritten > 0)) throw new Error('invalid session frame')
    parts.push(buffer)
    remaining -= buffer.length
    buf = buf.subarray(engine.bytesWritten)
  }
  return Buffer.concat(parts).toString('utf8')
}

function isoTime(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

/**
 * 从 DSH 会话消息的 content 字段提取可读纯文本。
 */
export function extractTextFromMessageContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const blk of content) {
    if (!blk) continue
    if (typeof blk === 'string') {
      parts.push(blk)
    } else if (typeof blk === 'object') {
      if ((!blk.type || blk.type === 'text') && typeof blk.text === 'string' && blk.text.trim()) {
        parts.push(blk.text)
      } else if (blk.type === 'tool_use' || blk.type === 'toolCall') {
        const tn = blk.name || blk.toolName || 'tool'
        parts.push(`[工具调用:${tn}]`)
      }
    }
  }
  return parts.join('\n').trim()
}

/**
 * 读取并解析单个空间会话文件（支持 `session.v4.jsonl.zstd` 与明文 `.jsonl`）。
 * @param {string} filePath
 * @returns {object | null}
 */
export function parseSpaceSessionFile(filePath) {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size > MAX_ZSTD_READ_BYTES) return null
    let rawText = ''
    if (filePath.endsWith('.zstd')) {
      if (typeof zlib.zstdDecompressSync !== 'function') return null
      const buf = fs.readFileSync(filePath)
      rawText = decodeSessionFrames(buf)
    } else {
      rawText = fs.readFileSync(filePath, 'utf8')
    }
    const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0)
    if (lines.length === 0) return null

    let sessionId = path.basename(path.dirname(filePath))
    let cwd = ''
    let createdAt = stat.birthtime?.toISOString?.() || stat.mtime.toISOString()
    let updatedAt = stat.mtime.toISOString()
    let title = ''
    let agentPreset = null
    const messages = []

    for (const ln of lines) {
      let obj
      try {
        obj = JSON.parse(ln)
      } catch {
        continue
      }
      if (!obj || typeof obj !== 'object') continue
      const at = isoTime(obj.time ?? obj.timestamp ?? obj.createdAt)
      if (at && at > updatedAt) updatedAt = at
      if (obj.type === 'session') {
        if (typeof obj.id === 'string' && obj.id) sessionId = obj.id
        if (typeof obj.cwd === 'string') cwd = obj.cwd
        if (at) createdAt = at
        if (typeof obj.agentPreset === 'string') agentPreset = obj.agentPreset
        continue
      }
      if (obj.type === 'session/title' || obj.type === 'session-title' || obj.type === 'title' || obj.type === 'rename') {
        const t = obj.title || obj.data?.title || obj.payload?.title
        if (typeof t === 'string' && t.trim()) title = t.trim()
        continue
      }
      if (obj.type === 'working-directory/change' && typeof obj.data?.cwd === 'string') cwd = obj.data.cwd
      if (obj.surfaceOp != null && obj.surfaceOp !== 'append') continue
      const msgObj = obj.type === 'user/message' ? obj.data
        : obj.type === 'assistant/message' ? obj.data?.message
          : obj.message ?? obj.payload?.message ?? obj
      if (!msgObj) continue
      const role = msgObj.role || (obj.type === 'user' || obj.type === 'assistant' ? obj.type : null)
      if (role === 'user' || role === 'assistant') {
        const text = extractTextFromMessageContent(msgObj.content ?? msgObj.text ?? '')
        if (text) {
          messages.push({
            role,
            text,
            at,
            seq: obj.seq,
          })
        }
      }
    }

    if (!title) {
      const firstUser = messages.find((m) => m.role === 'user')
      if (firstUser) {
        title = firstUser.text.replace(/\s+/g, ' ').slice(0, 60)
      } else {
        title = '(空会话)'
      }
    }

    const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant') || null

    return {
      sessionId,
      title,
      cwd,
      agentPreset,
      createdAt,
      updatedAt,
      filePath,
      sizeBytes: stat.size,
      messageCount: messages.length,
      lastRole: lastMsg?.role || null,
      lastSnippet: lastMsg ? lastMsg.text.slice(0, 180) : '',
      lastAssistantSnippet: lastAssistant ? lastAssistant.text.slice(0, 400) : '',
      messages,
    }
  } catch {
    return null
  }
}

/**
 * 枚举指定空间磁盘上的全部会话文件并按更新时间倒序返回摘要（支持关键词搜索，休眠态同样生效）。
 * @param {object} opts
 * @param {string} opts.mainHome
 * @param {string} opts.spaceId
 * @param {string} [opts.spaceName]
 * @param {string} [opts.query]
 * @param {number} [opts.limit=30]
 */
export function scanSpaceSessionsFromDisk(opts) {
  const { mainHome, spaceId, spaceName = '', query = '', limit = 30 } = opts
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const sessionsRoot = path.join(spaceHome, 'sessions')
  if (!fs.existsSync(sessionsRoot)) return []

  const keywords = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  const found = []

  const walkSessionDir = (dirPath, depth = 0) => {
    if (depth > 3) return
    let entries = []
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      const full = path.join(dirPath, ent.name)
      if (ent.isDirectory()) {
        // 优先检查标准 session.v4.jsonl.zstd
        const zstdFile = path.join(full, 'session.v4.jsonl.zstd')
        if (fs.existsSync(zstdFile)) {
          const parsed = parseSpaceSessionFile(zstdFile)
          if (parsed) found.push(parsed)
          continue
        }
        walkSessionDir(full, depth + 1)
      } else if (ent.isFile() && (ent.name.endsWith('.jsonl') || ent.name.endsWith('.jsonl.zstd'))) {
        const parsed = parseSpaceSessionFile(full)
        if (parsed) found.push(parsed)
      }
    }
  }

  walkSessionDir(sessionsRoot, 0)

  const filtered = []
  for (const s of found) {
    let matchSnippets = []
    if (keywords.length > 0) {
      const hayTitle = String(s.title || '').toLowerCase()
      const hayCwd = String(s.cwd || '').toLowerCase()
      const missing = new Set(keywords.filter((kw) => !hayTitle.includes(kw) && !hayCwd.includes(kw)))
      const matchedMsgs = []
      for (const m of s.messages) {
        const low = m.text.toLowerCase()
        for (const kw of missing) if (low.includes(kw)) missing.delete(kw)
        const firstKw = keywords.find((kw) => low.includes(kw))
        if (!firstKw || matchedMsgs.length >= 3) continue
        const idx = low.indexOf(firstKw)
        const start = Math.max(0, idx - 60)
        const end = Math.min(m.text.length, idx + 140)
        matchedMsgs.push(`[${m.role}] ${(start > 0 ? '...' : '') + m.text.slice(start, end) + (end < m.text.length ? '...' : '')}`)
      }
      if (missing.size) continue
      matchSnippets = matchedMsgs
    }
    filtered.push({
      spaceId,
      spaceName,
      sessionId: s.sessionId,
      title: s.title,
      cwd: s.cwd,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      messageCount: s.messageCount,
      lastRole: s.lastRole,
      lastSnippet: s.lastSnippet,
      ...(matchSnippets.length > 0 ? { matchSnippets } : {}),
    })
  }

  filtered.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
  return filtered.slice(0, Math.max(1, Math.min(100, Number(limit) || 30)))
}

/**
 * 读取指定空间内某条会话的最近 N 条消息明细（用于主界面查阅历史或确认委托结果）。
 */
export function readSpaceSessionHistory({ mainHome, spaceId, sessionId, lastMessages = 10 }) {
  const spaceHome = resolveSpaceHome(mainHome, spaceId)
  const sessionsRoot = path.join(spaceHome, 'sessions')
  if (!fs.existsSync(sessionsRoot)) return null

  const targetId = String(sessionId || '').trim()
  if (!targetId) return null

  let matchedFile = null
  const locate = (dirPath, depth = 0) => {
    if (matchedFile || depth > 3) return
    let entries = []
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      const full = path.join(dirPath, ent.name)
      if (ent.isDirectory()) {
        if (ent.name === targetId) {
          for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl', 'session.v3.jsonl.zstd', 'session.v3.jsonl', 'session.jsonl.zstd', 'session.jsonl']) {
            const file = path.join(full, name)
            if (fs.existsSync(file)) {
              matchedFile = file
              return
            }
          }
        }
        locate(full, depth + 1)
      } else if (ent.isFile() && (ent.name === `${targetId}.jsonl` || ent.name === `${targetId}.jsonl.zstd`)) {
        matchedFile = full
        return
      }
    }
  }

  locate(sessionsRoot, 0)
  if (!matchedFile) return null
  const parsed = parseSpaceSessionFile(matchedFile)
  if (!parsed || parsed.sessionId !== targetId) return null
  const maxN = Math.max(1, Math.min(40, Number(lastMessages) || 10))
  return {
    spaceId,
    sessionId: parsed.sessionId,
    title: parsed.title,
    cwd: parsed.cwd,
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
    messageCount: parsed.messageCount,
    recentMessages: parsed.messages.slice(-maxN).map((m) => ({
      role: m.role,
      seq: m.seq,
      at: m.at,
      text: m.text.length > 4000 ? `${m.text.slice(0, 4000)}\n...(已截断，共 ${m.text.length} 字符)` : m.text,
    })),
  }
}

/**
 * 校验主 Host 发往空间内部委托端点的 `x-workspace-token`（防未授权本地进程调用）。
 */
export function verifyInternalDelegateToken(expectedToken, headerToken) {
  if (!expectedToken || typeof headerToken !== 'string' || !headerToken) return false
  const a = Buffer.from(String(expectedToken), 'utf8')
  const b = Buffer.from(headerToken, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

/**
 * 从 sessionController.state() 或 wait() 返回对象中提取最新助手回复与运行状态。
 */
function summarizeControllerState(stateObj, afterSeq = -1) {
  if (!stateObj || typeof stateObj !== 'object') {
    return { status: 'unknown', seq: afterSeq, reply: '', error: null }
  }
  const state = stateObj.state ?? stateObj
  const pendingInput = Array.isArray(state.pendingInput) ? state.pendingInput : []
  const busy = state.busy || state.running || state.queue?.length || state.phase === 'running' || state.status === 'running'
  const seq = state.cursor ?? state.seq ?? state.lastSeq ?? afterSeq
  const msgs = stateObj.output?.records ?? state.messages ?? state.turns ?? []
  let reply = ''
  for (let i = msgs.length - 1; i >= 0; i--) {
    const event = msgs[i]?.event
    const m = event?.type === 'assistant/message' ? event.data?.message : msgs[i]
    if ((event?.seq ?? m?.seq) <= afterSeq) break
    const role = m?.role || m?.message?.role
    if (role === 'user' || event?.type === 'user/message') break
    if (role === 'assistant') {
      const txt = extractTextFromMessageContent(m?.content ?? m?.message?.content ?? m?.text ?? '')
      if (txt) {
        reply = txt
        break
      }
    }
  }
  const errText = state.error?.message || (typeof state.error === 'string' ? state.error : null)
  let status = busy ? 'running' : (errText ? 'error' : 'idle')
  if (stateObj.reason === 'idle') status = 'idle'
  if (stateObj.reason === 'input-required' || pendingInput.length) status = 'input-required'
  if (stateObj.reason === 'timeout') status = 'running'
  return {
    status,
    pendingInput,
    seq,
    reply,
    error: errText,
  }
}

async function readDelegateState(ctrl, sessionId, afterSeq, waitMs, signal) {
  let result
  let timedOut = false
  if (waitMs > 0 && typeof ctrl.wait === 'function') {
    try {
      result = await ctrl.wait({ sessionId, afterSeq, timeoutMs: Math.ceil(waitMs), maxMessages: 50 }, signal)
      timedOut = result?.reason === 'timeout'
    } catch (err) {
      if (err?.code !== 'session/wait-timeout') throw err
      timedOut = true
    }
  }
  result ??= await ctrl.state?.({ sessionId }, signal)
  const summary = summarizeControllerState(result, afterSeq)
  if (timedOut) summary.status = 'running'
  return { ...summary, timedOut }
}

function diskReply(history, afterSeq, throughSeq) {
  const last = history?.recentMessages.at(-1)
  if (last?.role !== 'assistant') return ''
  if (last.seq == null) return afterSeq < 0 ? last.text : ''
  return last.seq > afterSeq && last.seq <= throughSeq ? last.text : ''
}

/**
 * 空间侧内部委托处理器：挂载在空间 Host `/${pluginName}/internal/delegate/*`。
 * 通过官方 `ctx.get('sessionController')` 在本空间真实创建/续聊并执行任务。
 */
export async function handleSpaceDelegateRoute({ route, method, body, ctx, policy }) {
  const ctrl = ctx?.get?.('sessionController') || ctx?.sessionController || null
  if (!ctrl) {
    return { status: 503, body: { ok: false, error: '当前空间 Host 未挂载 sessionController 服务，无法执行远程委托' } }
  }

  if (route === '/internal/delegate/sessions' && method === 'GET') {
    const ac = new AbortController()
    const res = await ctrl.list({}, ac.signal)
    const liveList = Array.isArray(res) ? res : res.items ?? res.sessions ?? []
    return { status: 200, body: { ok: true, sessions: liveList } }
  }

  if (route === '/internal/delegate/run' && method === 'POST') {
    const prompt = String(body?.prompt || '').trim()
    if (!prompt) {
      return { status: 400, body: { ok: false, error: 'prompt 不能为空' } }
    }
    const mode = body?.mode === 'async' ? 'async' : 'sync'
    const waitMs = Math.max(5_000, Math.min(600_000, Number(body?.waitMs) || 180_000))
    const ac = new AbortController()

    let sessionId = typeof body?.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : ''
    let createdNew = false
    if (!sessionId) {
      const created = await ctrl.create({
        cwd: (typeof body?.cwd === 'string' && body.cwd.trim()) ? body.cwd.trim() : policy.primaryDir,
        ...(typeof body?.agentPreset === 'string' && body.agentPreset.trim() ? { agentPreset: body.agentPreset.trim() } : {}),
      })
      sessionId = created?.sessionId || created?.id || ''
      if (!sessionId) {
        return { status: 500, body: { ok: false, error: '目标空间创建委托会话失败（未返回 sessionId）' } }
      }
      createdNew = true
      const customTitle = typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim()
        : `[主界面委托] ${prompt.replace(/\s+/g, ' ').slice(0, 36)}`
      try {
        if (typeof ctrl.rename === 'function') {
          await ctrl.rename({ sessionId, title: customTitle })
        }
      } catch {
        // 标题重命名失败不影响委托执行
      }
    }

    const beforeSeq = summarizeControllerState(await ctrl.state({ sessionId }, ac.signal)).seq

    const requestId = `dshws-del-${crypto.randomUUID()}`
    await ctrl.prompt({
      sessionId,
      requestId,
      content: [{ type: 'text', text: prompt }],
      mode: 'queue',
    }, ac.signal)

    if (mode === 'async') {
      return {
        status: 200,
        body: {
          ok: true,
          mode: 'async',
          status: 'running',
          spaceId: policy.spaceId,
          sessionId,
          createdNew,
          requestId,
          afterSeq: beforeSeq,
        },
      }
    }

    // 同步等待直到目标空间本轮完成或超时（超时绝不中断目标任务，平滑降级返回 sessionId）
    const stateSummary = await readDelegateState(ctrl, sessionId, beforeSeq, waitMs, ac.signal)

    // 兜底：若内存 state 未含正文文本，直接从磁盘 session.v4.jsonl.zstd 读取最新助手回复
    if (!stateSummary.reply && stateSummary.status === 'idle' && policy.mainHome) {
      const diskHist = readSpaceSessionHistory({
        mainHome: policy.mainHome,
        spaceId: policy.spaceId,
        sessionId,
        lastMessages: 6,
      })
      stateSummary.reply = diskReply(diskHist, beforeSeq, stateSummary.seq)
    }

    return {
      status: 200,
      body: {
        ok: true,
        mode: 'sync',
        status: stateSummary.status === 'idle' ? 'completed' : stateSummary.status,
        timedOut: stateSummary.timedOut,
        pendingInput: stateSummary.pendingInput,
        spaceId: policy.spaceId,
        sessionId,
        createdNew,
        requestId,
        afterSeq: stateSummary.seq,
        reply: stateSummary.reply || '',
        error: stateSummary.error || null,
      },
    }
  }

  if (route === '/internal/delegate/status' && method === 'POST') {
    const sessionId = String(body?.sessionId || '').trim()
    if (!sessionId) return { status: 400, body: { ok: false, error: '缺少 sessionId' } }
    const waitMs = Math.max(0, Math.min(600_000, Number(body?.waitMs) || 0))
    const afterSeq = Number.isFinite(Number(body?.afterSeq)) ? Number(body.afterSeq) : -1
    const ac = new AbortController()
    if (!Number.isSafeInteger(afterSeq) || afterSeq < -1 || Object.is(afterSeq, -0)) {
      return { status: 400, body: { ok: false, error: 'afterSeq 必须是不小于 -1 的整数' } }
    }
    const summary = await readDelegateState(ctrl, sessionId, afterSeq, waitMs, ac.signal)
    // state 只带游标，不含正文。立即查询时按同一快照读取，避免磁盘尚未刷新或截断长回复。
    if (!waitMs && summary.status === 'idle' && !summary.reply && summary.seq > afterSeq && typeof ctrl.events === 'function') {
      const page = await ctrl.events({ address: { kind: 'session', sessionId }, throughSeq: summary.seq, maxMessages: 6 }, ac.signal)
      summary.reply = summarizeControllerState({ output: page }, afterSeq).reply
    }
    const diskHist = policy.mainHome
      ? readSpaceSessionHistory({
          mainHome: policy.mainHome,
          spaceId: policy.spaceId,
          sessionId,
          lastMessages: Number(body?.lastMessages) || 6,
        })
      : null
    if (!summary.reply && summary.status === 'idle') summary.reply = diskReply(diskHist, afterSeq, summary.seq)

    return {
      status: 200,
      body: {
        ok: true,
        spaceId: policy.spaceId,
        sessionId,
        status: summary.status,
        timedOut: summary.timedOut,
        pendingInput: summary.pendingInput,
        afterSeq: summary.seq,
        reply: summary.reply || '',
        error: summary.error || null,
        title: diskHist?.title || null,
        recentMessages: diskHist?.recentMessages || [],
      },
    }
  }

  if (route === '/internal/delegate/abort' && method === 'POST') {
    const sessionId = String(body?.sessionId || '').trim()
    if (!sessionId) return { status: 400, body: { ok: false, error: '缺少 sessionId' } }
    const fnName = ['cancel', 'abort', 'interrupt', 'stop'].find(name => typeof ctrl[name] === 'function')
    if (!fnName) return { status: 503, body: { ok: false, error: '当前版本未提供中止方法' } }
    try {
      const result = await ctrl[fnName]({ sessionId })
      if (result?.accepted === false) throw new Error('中止请求未被接受')
    } catch (err) {
      return { status: 409, body: { ok: false, error: String(err?.message || err) } }
    }
    return {
      status: 200,
      body: {
        ok: true,
        spaceId: policy.spaceId,
        sessionId,
        message: '已向目标会话发送中止信号',
      },
    }
  }

  return { status: 404, body: { ok: false, error: `未知内部委托路由: ${route}` } }
}

/**
 * 为主 Host 内部调用获取并缓存目标空间 webServer 的认证 Cookie（复用 launchUrl 登录，不干扰前端视图）。
 */
async function ensureSpaceInternalCookie(inst) {
  if (inst._internalCookie) return inst._internalCookie
  if (!inst.launchUrl) return ''
  try {
    const loginRes = await fetch(inst.launchUrl, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
    const rawCookie = loginRes.headers.get('set-cookie') || ''
    const cookie = rawCookie.split(';')[0].trim()
    if (cookie) inst._internalCookie = cookie
    return cookie
  } catch {
    return ''
  }
}

/**
 * 主 Host 侧调用运行中空间内部委托接口的 HTTP 客户端（自动携带空间认证 Cookie 与 x-workspace-token）。
 */
export async function callSpaceInternalDelegate({ hostManager, spaceId, pluginName = 'dsh-isolated-workspaces', subroute, method = 'POST', body = null, timeoutMs = 620_000 }) {
  const inst = hostManager?.instances?.get?.(spaceId)
  if (!inst || !inst.origin || !inst.mcpProxyToken || !['running', 'keepalive'].includes(inst.state)) {
    throw new Error(`目标空间 "${spaceId}" 当前未运行，无法调用内部委托通道`)
  }
  const url = `${inst.origin}/${pluginName}/internal/delegate/${subroute.replace(/^\/+/, '')}`
  const sendOnce = async (cookie) => {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        method,
        headers: {
          'x-workspace-token': inst.mcpProxyToken,
          ...(cookie ? { cookie } : {}),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ac.signal,
      })
      const text = await res.text()
      let data = null
      try { data = JSON.parse(text) } catch {}
      return { res, text, data }
    } finally {
      clearTimeout(timer)
    }
  }

  let cookie = await ensureSpaceInternalCookie(inst)
  let { res, text, data } = await sendOnce(cookie)
  if (res.status === 401 && inst.launchUrl) {
    inst._internalCookie = ''
    cookie = await ensureSpaceInternalCookie(inst)
    ;({ res, text, data } = await sendOnce(cookie))
  }
  if (!res.ok) {
    throw new Error(data?.error || `目标空间返回 HTTP ${res.status}: ${text.slice(0, 200)}`)
  }
  if (data?.ok !== true) throw new Error(data?.error || '目标空间未返回有效的委托响应')
  return data
}
