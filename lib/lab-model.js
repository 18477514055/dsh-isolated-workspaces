// Optional, daemon-side adapters. Never load an account, profile, web host or desktop bundle.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const error = code => Object.assign(Error(code), { code })
const check = (ok, code) => { if (!ok) throw error(code) }
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const bounded = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max
const invalid = 'LAB_MODEL_RESPONSE'
const limit = 2 * 1024 * 1024

function parse(text) {
  try { return JSON.parse(text) } catch { throw error(invalid) }
}

function normalizeCalls(calls, tools) {
  check(Array.isArray(calls) && calls.length <= 32, invalid)
  const ids = new Set()
  return calls.map(call => {
    check(typeof call?.id === 'string' && call.id.length > 0 && call.id.length <= 512 && !ids.has(call.id), invalid)
    ids.add(call.id)
    check(tools.some(tool => tool.name === call.name), 'LAB_MODEL_TOOL')
    check(record(call.arguments), invalid)
    return { id: call.id, name: call.name, arguments: call.arguments }
  })
}

// Only the exact loopback endpoint is addressable. No client-provided URL,
// credentials, environment proxy, custom headers, follow-redirect or retries.
async function post(port, body, timeoutMs, signal) {
  check(Buffer.byteLength(body) <= limit, 'LAB_MODEL_SIZE')
  const deadline = AbortSignal.timeout(timeoutMs)
  const abort = signal ? AbortSignal.any([deadline, signal]) : deadline
  try {
    const response = await new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, agent: false, method: 'POST',
        path: '/v1/chat/completions', signal: abort,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, resolve)
      req.once('error', reject)
      req.end(body)
    })
    if (response.statusCode !== 200) {
      response.destroy()
      throw error('LAB_MODEL_HTTP')
    }
    const chunks = []
    let size = 0
    for await (const chunk of response) {
      size += chunk.length
      check(size <= limit, 'LAB_MODEL_SIZE')
      chunks.push(chunk)
    }
    check(response.complete, invalid)
    return parse(Buffer.concat(chunks).toString('utf8'))
  } catch (e) {
    if (abort.aborted) throw error(deadline.aborted ? 'LAB_MODEL_TIMEOUT' : 'LAB_MODEL_ABORTED')
    if ([invalid, 'LAB_MODEL_SIZE', 'LAB_MODEL_HTTP'].includes(e?.code)) throw e
    throw error('LAB_MODEL_CONNECTION')
  }
}

/** OpenAI-compatible nonstreaming chat. Messages use wire-format tool_calls / tool_call_id. */
export function createLocalModel(options = {}) {
  const code = 'LAB_MODEL_OPTIONS'
  check(record(options) && Object.keys(options).every(k => ['port', 'model', 'timeoutMs'].includes(k)), code)
  const { port, model, timeoutMs = 60000 } = options
  check(bounded(port, 65535) && bounded(timeoutMs, 600000) && typeof model === 'string' &&
    /^[a-zA-Z0-9_][a-zA-Z0-9_./:+-]{0,255}$/.test(model), code)
  return Object.freeze({ model, async complete(input = {}) {
    const { messages, tools = [], signal } = input ?? {}
    check(Array.isArray(messages) && messages.length && Array.isArray(tools) && tools.every(tool =>
      typeof tool?.name === 'string' && tool.name.length && record(tool.parameters)) &&
      (signal === undefined || signal instanceof AbortSignal), 'LAB_MODEL_REQUEST')
    const request = { model, messages, stream: false }
    if (tools.length) request.tools = tools.map(({ name, description, parameters }) =>
      ({ type: 'function', function: { name, description, parameters } }))
    let body
    try { body = JSON.stringify(request) } catch { throw error('LAB_MODEL_REQUEST') }
    const data = await post(port, body, timeoutMs, signal)
    const choice = data?.choices?.[0], message = choice?.message
    check(!data?.error && message?.role === 'assistant' && !message.refusal &&
      ['stop', 'tool_calls'].includes(choice.finish_reason), invalid)
    const calls = message.tool_calls ?? []
    check(Array.isArray(calls) && calls.length <= 32 && !!calls.length === (choice.finish_reason === 'tool_calls'), invalid)
    const toolCalls = normalizeCalls(calls.map(call => {
      check(call?.type === 'function' && typeof call.function?.arguments === 'string', invalid)
      return { id: call.id, name: call.function.name, arguments: parse(call.function.arguments) }
    }), tools)
    const text = message.content ?? ''
    check(typeof text === 'string' && (text.trim() || toolCalls.length), invalid)
    return { text, toolCalls, done: !toolCalls.length }
  } })
}

// Order follows the Cordis service injections. Native is a registry, not a
// business tool pack. With no sessionPersistence service the store is in memory.
const plugins = ['dsh-session-data-persisted', 'dsh-session-store', 'dsh-session-projection',
  'dsh-agent', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-tool-registry-native', 'dsh-agent-loop']
const packages = Object.freeze(['cordis', ...plugins].map(name => '@deepseek-ai/' + name))
const missing = 'LAB_OFFICIAL_PACKAGES'

function ordinaryFile(file) {
  const resolved = path.resolve(file)
  let current = path.parse(resolved).root
  for (const part of resolved.slice(current.length).split(path.sep)) {
    current = path.join(current, part)
    const st = fs.lstatSync(current)
    check(!st.isSymbolicLink() && (current === resolved ? st.isFile() : st.isDirectory()), missing)
  }
  check(!path.relative(resolved, fs.realpathSync.native(resolved)), missing)
  return resolved
}

async function loadOfficial(anchor) {
  try {
    check(typeof anchor === 'string' && path.isAbsolute(anchor) && path.basename(anchor) === 'package.json', missing)
    const manifest = file => JSON.parse(fs.readFileSync(ordinaryFile(file), 'utf8'))
    const host = manifest(anchor)
    check(host.name === '@deepseek-ai/dsh-desktop-runtime' && /^0\.3\.\d+/.test(host.version), missing)
    const entries = packages.map(name => {
      const dir = path.join(path.dirname(anchor), 'node_modules', name)
      const pkg = manifest(path.join(dir, 'package.json'))
      check(pkg.name === name && (name === '@deepseek-ai/cordis' || pkg.version === host.version), missing)
      return ordinaryFile(path.join(dir, 'lib', 'index.js'))
    })
    check(typeof Promise.withResolvers === 'function', 'LAB_OFFICIAL_NODE')
    const [cordis, ...modules] = await Promise.all(entries.map(file => import(pathToFileURL(file).href)))
    const llm = modules[plugins.indexOf('dsh-llm')]
    check(typeof cordis.Context === 'function' && typeof llm.LlmAdapter === 'function' &&
      typeof llm.createUserMessage === 'function', missing)
    return { Context: cordis.Context, llm, modules, version: host.version }
  } catch (e) { throw error(e?.code === 'LAB_OFFICIAL_NODE' ? e.code : missing) }
}

function chatMessage({ role, content, toolCallId }) {
  check(['system', 'user', 'assistant', 'tool'].includes(role) &&
    content.every(b => b.type === 'text' || (role === 'assistant' && b.type === 'tool-call')), 'LAB_OFFICIAL_CONTENT')
  const message = { role, content: content.filter(b => b.type === 'text').map(b => b.text).join('') }
  if (role === 'tool') message.tool_call_id = toolCallId
  const calls = content.filter(b => b.type === 'tool-call')
  if (calls.length) message.tool_calls = calls.map(b => ({ id: b.id, type: 'function',
    function: { name: b.name, arguments: b.arguments } }))
  return message
}

function* chunks(text, calls) {
  const blocks = calls.map(c => ({ type: 'tool-call', id: c.id, name: c.name, arguments: JSON.stringify(c.arguments) }))
  if (text) blocks.unshift({ type: 'text', text })
  for (const [index, block] of blocks.entries()) {
    yield { type: 'block-start', index, blockType: block.type }
    yield block.type === 'text' ? { type: 'text-delta', index, text } :
      { type: 'tool-call-delta', index, id: block.id, name: block.name, argumentsDelta: block.arguments }
    yield { type: 'block-end', index, block }
  }
  yield { type: 'finish', reason: { kind: calls.length ? 'tool-calls' : 'stop' } }
}

// Read the official committed events, not the last adapter response. An idle
// agent can also mean a failed, cancelled, blocked or truncated turn.
function receipt(events, sessionId, version, steps) {
  const starts = events.filter(e => e.type === 'turn/start'), ends = events.filter(e => e.type === 'turn/end')
  const replies = events.filter(e => e.type === 'assistant/message').map(e => chatMessage(e.data.message))
  check(starts.length === 1 && ends.length === 1 && ends[0].data.turn === starts[0].data.turn &&
    ends[0].data.reason.kind === 'completed' && steps > 0 && replies.length === steps, 'LAB_OFFICIAL_INCOMPLETE')
  const toolCalls = replies.flatMap(m => (m.tool_calls || []).map(c => ({ id: c.id,
    name: c.function.name, arguments: parse(c.function.arguments) })))
  const toolResults = events.filter(e => e.type === 'tool/result').map((e, i) => {
    const message = e.data.message, call = toolCalls[i]
    check(call && call.id === message.toolCallId, 'LAB_OFFICIAL_INCOMPLETE')
    return { id: call.id, name: call.name, result: message.isError ? { ok: false, error: 'LAB_TOOL_FAILED' }
      : parse(chatMessage(message).content) }
  })
  check(toolResults.length === toolCalls.length, 'LAB_OFFICIAL_INCOMPLETE')
  return { text: replies.at(-1).content, toolCalls, toolResults, done: true,
    official: { sessionId, version, steps, startSeq: starts[0].seq, endSeq: ends[0].seq, reason: 'completed' } }
}

/** One official Agent turn per call. The outer project scheduler owns retries. */
export async function createOfficialTurn({ installAnchor, llm, timeoutMs = 120000, maxSteps = 8 } = {}) {
  check(typeof llm?.complete === 'function', 'LAB_MODEL_REQUIRED')
  check(bounded(timeoutMs, 600000) && bounded(maxSteps, 64), 'LAB_OFFICIAL_OPTIONS')
  const core = await loadOfficial(installAnchor)
  async function singleTurn(input, { tools, contextAssembler, memory, trace }) {
    const { taskId, prompt, inheritMemory = false, allowedMemoryKeys = null, extraContext = [] } = input
    const sessionId = randomUUID(), provider = 'lab-project'
    const ctx = new core.Context()
    let handle, timer, expired = false, steps = 0, failure, stage = 'LAB_OFFICIAL_SETUP'
    try {
      for (const [i, module] of core.modules.entries()) {
        const config = plugins[i] === 'dsh-agent-loop' ? { maxParallelToolCalls: 1 } : {}
        await ctx.plugin(module.default ?? module, config)
      }
      const snapshot = memory.snapshotForTask({ inherit: inheritMemory, allowedKeys: allowedMemoryKeys })
      const initial = await contextAssembler({ taskId, prompt, memory: snapshot, extraContext })
      check(Array.isArray(initial) && initial.at(-1)?.role === 'user' && initial.every((m, i) =>
        typeof m.content === 'string' && (i === initial.length - 1 || m.role === 'system')), 'LAB_OFFICIAL_CONTENT')
      const system = initial.slice(0, -1).map(m => m.content).join('\n')
      if (system) ctx.systemPrompt.section({ name: 'lab:context', order: 100, interpolate: false, text: system })
      for (const tool of tools.listExposed()) {
        ctx.tools.register({ ...tool,
          output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
          async execute(args, exec) {
            return JSON.stringify(await tools.invoke(tool.name, args, { taskId, signal: exec.signal }))
          },
        })
      }
      class ProjectAdapter extends core.llm.LlmAdapter {
        async *stream(request) {
          try {
            check(request.sessionId === sessionId && steps < maxSteps, 'LAB_OFFICIAL_STEPS')
            const messages = request.messages.map(chatMessage), exposed = request.tools || []
            trace.requests.push({ at: new Date().toISOString(), taskId, sessionId, mode: 'official-turn',
              messages: structuredClone(messages), exposedToolNames: exposed.map(t => t.name), memoryKeysInjected: Object.keys(snapshot) })
            steps++
            trace.modelCalls++
            const response = await llm.complete({ messages, tools: exposed, taskId, signal: request.signal })
            const calls = normalizeCalls(response?.toolCalls ?? [], exposed), text = response?.text ?? ''
            check(typeof text === 'string' && (text.trim() || calls.length) && (calls.length || response.done !== false), invalid)
            yield* chunks(text, calls)
          } catch (e) {
            failure = /^LAB_(MODEL|OFFICIAL)_[A-Z_]+$/.test(e?.code) ? e.code : 'LAB_MODEL_FAILED'
            throw error(failure)
          }
        }
      }
      ctx.llm.registerAdapter([provider], new ProjectAdapter())
      stage = 'LAB_OFFICIAL_CREATE'
      handle = await ctx.agents.create({ sessionId, agentOptions: { provider, model: llm.model || 'project' } })
      const agent = handle.agent
      stage = 'LAB_OFFICIAL_TURN'
      timer = setTimeout(() => {
        expired = true
        // The official agent can rethrow an inbox failure after it aborts the driver.
        try { agent.cancel({ kind: 'user' }) } catch { failure = 'LAB_OFFICIAL_TIMEOUT' }
      }, timeoutMs)
      agent.followup(core.llm.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: initial.at(-1).content }] }))
      await agent.whenIdle()
      clearTimeout(timer)
      check(!expired, 'LAB_OFFICIAL_TIMEOUT')
      if (failure) throw error(failure)
      const result = receipt(await agent.session.readEvents(), sessionId, core.version, steps)
      trace.events.push({ at: new Date().toISOString(), taskId, type: 'official-turn-end', ...result.official })
      return result
    } catch (e) {
      throw error(/^LAB_(MODEL|OFFICIAL)_[A-Z_]+$/.test(e?.code) ? e.code : stage)
    } finally {
      clearTimeout(timer)
      try {
        try { await handle?.dispose() } finally { await ctx.fiber.dispose() }
      } catch { throw error('LAB_OFFICIAL_DISPOSE') }
    }
  }
  return Object.freeze(Object.assign(singleTurn, { version: core.version, packages }))
}
