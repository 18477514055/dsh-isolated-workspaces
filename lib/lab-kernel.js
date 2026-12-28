/**
 * 随插件交付的离线最小 DSH 内核装配运行时（`lib/lab-kernel.js`）。
 *
 * 覆盖 Q1–Q8、Q16–Q23、Q27、Q79：
 * - 零官方桌面进程、零 Web 界面、启动时不装任何官方业务工具（`officialBusinessToolsLoaded: []`）；
 * - 显式装配可替换的核心服务（`llm` / `tools` / `context` / `memory` / `scheduler` / `loop` / `protocol`）；
 * - 清晰输出 `bootManifest` 四态（`onDisk` / `loaded` / `exposed` / `invoked`）与 `composition`（使用/替换/修改/未确定）；
 * - 支持两种执行引擎替换变体（Q16）：
 *   · 自写调度可接宿主提供的单轮函数；本库的兼容单轮本身不是官方实现；
 *   · 变体 C（`custom-loop`）：由自写 Agent 主循环真正发模型请求、解析 tool_calls、回填工具结果并决定下一步；
 * - 支持自定义上下文与记忆（支持按任务控制继承边界并保留真实发送给模型的 `requestLog` 供正反对照验证，Q18）；
 * - 支持 5 种外部交互路径（独立环回 HTTP JSON 协议、工作空间委托适配、控制器直连、文件队列 inbox/outbox、大厅旁观接管，Q19）；
 * - 支持无网络、无原桌面进程的本机离线冷启自检（Q79）。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

export const KERNEL_RUNTIME_VERSION = '1.1.0'

const nowIso = () => new Date().toISOString()

function fail(code) { throw Object.assign(Error(code), { code }) }

// Never mkdir through an existing redirect (including a Windows junction).
export function kernelDirectory(dir, create = false) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) fail('LAB_PATH')
  const target = path.resolve(dir)
  let cur = path.parse(target).root
  for (const part of path.relative(cur, target).split(path.sep).filter(Boolean)) {
    cur = path.join(cur, part)
    if (create && !fs.lstatSync(cur, { throwIfNoEntry: false })) fs.mkdirSync(cur, { mode: 0o700 })
    const st = fs.lstatSync(cur, { throwIfNoEntry: false })
    if (!st?.isDirectory() || st.isSymbolicLink()) fail('LAB_PATH')
  }
  if (path.relative(target, fs.realpathSync.native(target))) fail('LAB_PATH')
  return target
}

export function kernelFile(file, maxSize = Infinity) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st?.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > maxSize ||
      path.relative(file, fs.realpathSync.native(file))) fail('LAB_PATH')
  return st
}

function jsonResult(value) {
  try {
    return JSON.parse(JSON.stringify(value, (_, v) => {
      if (typeof v === 'function' || typeof v === 'symbol' || (typeof v === 'number' && !Number.isFinite(v))) fail('LAB_TASK_RESULT')
      return v
    }))
  } catch { fail('LAB_TASK_RESULT') }
}

/**
 * 标准内存记忆适配器（作者可整体替换为自定义实现，支持按任务 `inheritMemory` 开关隔离）。
 */
export function createMemoryStore(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    name: 'kernel-memory-store',
    read(key) { return store.has(key) ? store.get(key) : null },
    write(key, value) { store.set(String(key), value); return { ok: true, key: String(key) } },
    entries() { return Object.fromEntries(store.entries()) },
    snapshotForTask({ inherit = false, allowedKeys = null } = {}) {
      if (!inherit) return {}
      const out = {}
      for (const [k, v] of store.entries()) {
        if (!allowedKeys || allowedKeys.includes(k)) out[k] = v
      }
      return out
    },
  }
}

/**
 * 随包兼容单轮，不代表已加载官方单轮。
 */
export function createSingleTurnRunner({ llm, toolRegistry, contextAssembler, memoryStore, trace }) {
  return async function singleTurn({ taskId, prompt, inheritMemory = false, allowedMemoryKeys = null, extraContext = [] }) {
    if (typeof llm?.complete !== 'function') fail('LAB_MODEL_REQUIRED')
    const mem = await memoryStore.snapshotForTask({ inherit: inheritMemory, allowedKeys: allowedMemoryKeys })
    const messages = await contextAssembler({ taskId, prompt, memory: mem, extraContext })
    const exposedTools = toolRegistry.listExposed()
    const requestRecord = {
      at: nowIso(),
      taskId,
      mode: 'single-turn',
      messages: structuredClone(messages),
      exposedToolNames: exposedTools.map(t => t.name),
      memoryKeysInjected: Object.keys(mem),
    }
    trace.requests.push(requestRecord)
    const response = await llm.complete({ messages, tools: exposedTools, taskId })
    if (!response || typeof response !== 'object' || (response.toolCalls !== undefined && !Array.isArray(response.toolCalls))) fail('LAB_MODEL_RESPONSE')
    const toolResults = []
    for (const call of Array.isArray(response?.toolCalls) ? response.toolCalls : []) {
      const res = await toolRegistry.invoke(call.name, call.arguments || {}, { taskId })
      toolResults.push({ id: call.id || null, name: call.name, result: res })
    }
    trace.events.push({ at: nowIso(), type: 'single-turn', taskId, toolCalls: toolResults.length })
    return {
      text: String(response?.text || ''),
      toolCalls: response?.toolCalls || [],
      toolResults,
      done: response?.done === true,
      // Full messages belong to the in-process trace, not IPC or outbox files.
      requestRecord: { at: requestRecord.at, taskId, mode: requestRecord.mode, exposedToolNames: requestRecord.exposedToolNames },
    }
  }
}

/**
 * 构造一个完全脱离官方桌面与官方业务工具的最小 DSH 内核实例。
 */
export function createKernelRuntime({
  rootDir,
  projectDir,
  llm,
  tools = [],
  contextAssembler = null,
  memoryStore = null,
  scheduler = null,
  agentLoop = null,
  officialSingleTurn = null,
  projectInfo = null,
  instanceId = crypto.randomUUID(),
  composition = null,
  onDiskPackages = [],
} = {}) {
  if (!rootDir || !path.isAbsolute(rootDir)) {
    throw Object.assign(Error('KERNEL_ROOT_INVALID'), { code: 'LAB_INVALID' })
  }
  const workProject = projectDir ? path.resolve(projectDir) : path.join(path.resolve(rootDir), 'project')
  kernelDirectory(rootDir, true)
  kernelDirectory(workProject, true)

  const trace = {
    startedAt: nowIso(),
    requests: [],
    events: [],
    invokedTools: new Set(),
    modelCalls: 0,
    adapterCalls: 0,
    toolCalls: 0,
  }

  // 工具注册表：严禁自动注入任何官方业务工具（Read/Write/Edit/PowerShell/Bash/WebSearch 等）
  const toolMap = new Map()
  for (const t of Array.isArray(tools) ? tools : []) {
    if (!t || typeof t.name !== 'string' || !t.name.trim() || typeof t.execute !== 'function' || toolMap.has(t.name)) fail('LAB_PROJECT_TOOL')
    toolMap.set(t.name, {
      name: t.name,
      description: String(t.description || ''),
      parameters: t.parameters || { type: 'object', properties: {} },
      origin: t.origin || 'custom',
      exposed: t.exposed !== false,
      execute: t.execute,
    })
  }

  const toolRegistry = {
    listLoaded: () => [...toolMap.keys()],
    listExposed: () => [...toolMap.values()].filter(t => t.exposed).map(({ name, description, parameters }) => ({ name, description, parameters })),
    async invoke(name, args = {}, callCtx = {}) {
      const tool = toolMap.get(name)
      if (!tool || !tool.exposed) {
        return { ok: false, error: `TOOL_NOT_EXPOSED:${name}` }
      }
      trace.invokedTools.add(name)
      trace.toolCalls++
      trace.events.push({ at: nowIso(), type: 'tool-invoke', tool: name, taskId: callCtx.taskId || null })
      return await tool.execute(args, { ...callCtx, projectDir: workProject, memory: mem, readOnly: projectInfo?.readOnly === true })
    },
  }

  const mem = memoryStore || createMemoryStore()
  const assembleContext = contextAssembler || (({ prompt, memory, extraContext = [] }) => {
    const sysParts = ['Minimal DSH Kernel Runtime (no official desktop, no official business tools).']
    if (memory && Object.keys(memory).length > 0) {
      sysParts.push('MEMORY_CONTEXT: ' + JSON.stringify(memory))
    }
    for (const block of extraContext) {
      if (typeof block === 'string' && block.trim()) sysParts.push(block.trim())
    }
    return [
      { role: 'system', content: sysParts.join('\n') },
      { role: 'user', content: String(prompt || '') },
    ]
  })

  const loadedServices = ['kernel-registry', 'tools-registry', 'context-assembler', 'memory-store']
  if (llm) loadedServices.push('llm-adapter')
  if (typeof scheduler === 'function') loadedServices.push('custom-scheduler')
  if (typeof agentLoop === 'function') loadedServices.push('custom-agent-loop')

  if (officialSingleTurn) loadedServices.push('host-single-turn-adapter')
  const trackedModel = llm && {
    async complete(request) {
      trace.modelCalls++
      if (agentLoop) trace.requests.push({ at: nowIso(), taskId: request.taskId, mode: 'custom-loop-model',
        messages: structuredClone(request.messages), exposedToolNames: (request.tools || []).map(t => t.name) })
      return llm.complete(request)
    },
  }
  const singleTurn = officialSingleTurn ? async input => {
    trace.adapterCalls++
    trace.events.push({ at: nowIso(), type: 'host-single-turn', taskId: input.taskId })
    return officialSingleTurn(input, { tools: toolRegistry, contextAssembler: assembleContext, memory: mem, trace, projectDir: workProject })
  } : createSingleTurnRunner({
    llm: trackedModel,
    toolRegistry,
    contextAssembler: assembleContext,
    memoryStore: mem,
    trace,
  })

  const activeComposition = {
    runtimeVersion: KERNEL_RUNTIME_VERSION,
    officialDesktopLoaded: false,
    webUiLoaded: false,
    officialBusinessToolsLoaded: [],
    used: composition?.used || ['lab-kernel (standalone compatible runtime)'],
    replaced: composition?.replaced || [
      ...(typeof agentLoop === 'function' ? ['agent-loop'] : []),
      ...(typeof scheduler === 'function' ? ['task-scheduler'] : []),
      ...(tools.length ? ['business-tools'] : []),
      ...(contextAssembler ? ['context-assembler'] : []),
      ...(memoryStore ? ['memory-store'] : []),
    ],
    modified: composition?.modified || [],
    unknown: composition?.unknown || ['完整官方桌面端行为等效性需另在目标环境复测 / Official desktop parity requires separate target-side check'],
  }

  let running = true
  let protocolServer = null
  let protocolOrigin = null
  const taskStates = new Map()

  function getBootManifest() {
    return jsonResult({
      ...projectInfo,
      instanceId,
      modelCalls: trace.modelCalls,
      adapterCalls: trace.adapterCalls,
      toolCalls: trace.toolCalls,
      singleTurnSource: projectInfo?.officialTurn ? 'official-agent-loop' : (officialSingleTurn ? 'host-adapter' : (agentLoop || !llm ? 'none' : 'standalone')),
      runtimeVersion: KERNEL_RUNTIME_VERSION,
      startedAt: trace.startedAt,
      running,
      officialDesktopLoaded: false,
      webUiLoaded: false,
      officialBusinessToolsLoaded: [],
      // 明确区分四态：onDisk / loaded / exposed / invoked（验收规范 7.1）
      onDisk: [...onDiskPackages],
      loaded: [...loadedServices, ...toolRegistry.listLoaded().map(n => `tool:${n}`)],
      exposed: toolRegistry.listExposed().map(t => t.name),
      invoked: [...trace.invokedTools],
      composition: activeComposition,
    })
  }

  /**
   * 运行一个任务：自动路由到自写主循环（变体 C）或自写调度器（变体 B）或单轮基础执行。
   */
  async function runTask(taskInput = {}) {
    if (!running) fail('LAB_STOPPED')
    if (projectInfo?.assembled === false) fail('LAB_PROJECT_UNASSEMBLED')
    if (projectInfo?.buildOnly) fail('LAB_PROJECT_BUILD_ONLY')
    if (!taskInput || typeof taskInput !== 'object' || Array.isArray(taskInput) ||
        (taskInput.taskId !== undefined && (typeof taskInput.taskId !== 'string' || !taskInput.taskId.trim())) ||
        (taskInput.allowedMemoryKeys != null && (!Array.isArray(taskInput.allowedMemoryKeys) || taskInput.allowedMemoryKeys.some(k => typeof k !== 'string')))) fail('LAB_TASK_INPUT')
    const taskId = taskInput.taskId || ('task_' + crypto.randomBytes(6).toString('hex'))
    if (taskStates.get(taskId)?.status === 'running') fail('LAB_TASK_BUSY')
    const state = { taskId, status: 'running', startedAt: nowIso(), finishedAt: null, result: null, error: null }
    taskStates.set(taskId, state)
    trace.events.push({ at: nowIso(), type: 'task-start', taskId, engine: typeof agentLoop === 'function' ? 'custom-loop' : (typeof scheduler === 'function' ? 'custom-scheduler' : 'single-turn') })

    try {
      let out
      if (typeof agentLoop === 'function') {
        out = await agentLoop({
          taskId,
          input: taskInput,
          llm: trackedModel,
          tools: toolRegistry,
          contextAssembler: assembleContext,
          memory: mem,
          projectDir: workProject,
          trace,
        })
      } else if (typeof scheduler === 'function') {
        out = await scheduler({
          taskId,
          input: taskInput,
          singleTurn,
          tools: toolRegistry,
          memory: mem,
          projectDir: workProject,
          trace,
        })
      } else {
        out = await singleTurn({
          taskId,
          prompt: taskInput.prompt || '',
          inheritMemory: taskInput.inheritMemory === true,
          allowedMemoryKeys: taskInput.allowedMemoryKeys || null,
          extraContext: taskInput.extraContext || [],
        })
      }
      out = jsonResult(out)
      state.status = 'completed'
      state.finishedAt = nowIso()
      state.result = out
      trace.events.push({ at: nowIso(), type: 'task-complete', taskId })
      return { ok: true, taskId, engine: typeof agentLoop === 'function' ? 'custom-loop' : (typeof scheduler === 'function' ? 'custom-scheduler' : 'single-turn'), result: out, manifest: getBootManifest() }
    } catch (err) {
      state.status = 'failed'
      state.finishedAt = nowIso()
      state.error = /^LAB_[A-Z0-9_]+$/.test(err?.code) ? err.code : 'LAB_TASK_FAILED'
      trace.events.push({ at: nowIso(), type: 'task-failed', taskId, error: state.error })
      return { ok: false, taskId, error: state.error, manifest: getBootManifest() }
    } finally {
      // Resident instances retain only a recent window of full requests/results.
      if (trace.requests.length > 128) trace.requests.splice(0, trace.requests.length - 128)
      if (trace.events.length > 512) trace.events.splice(0, trace.events.length - 512)
      if (taskStates.size > 128) for (const [id, row] of taskStates) {
        if (row.status !== 'running') taskStates.delete(id)
        if (taskStates.size <= 128) break
      }
    }
  }

  /**
   * 路径 4（Q19-D）：文件收发 / 任务队列（读取 inbox/<file>.json，执行后将回执与差异写入 outbox/）。
   */
  let queueBusy = false
  async function processFileQueue() {
    if (!running) fail('LAB_STOPPED')
    if (projectInfo?.assembled === false) fail('LAB_PROJECT_UNASSEMBLED')
    if (projectInfo?.buildOnly) fail('LAB_PROJECT_BUILD_ONLY')
    if (queueBusy) fail('LAB_QUEUE_BUSY')
    queueBusy = true
    try { return await drainQueue() } finally { queueBusy = false }
  }

  async function drainQueue() {
    const inboxDir = kernelDirectory(path.join(rootDir, 'inbox'), true)
    const outboxDir = kernelDirectory(path.join(rootDir, 'outbox'), true)
    const processed = []
    for (const file of fs.readdirSync(inboxDir).filter(f => f.endsWith('.json')).sort()) {
      if (!/^[\p{L}\p{N}_-][\p{L}\p{N} _.()-]{0,160}\.json$/u.test(file)) fail('LAB_QUEUE_FILE')
      const full = path.join(inboxDir, file)
      const before = kernelFile(full, 1024 * 1024)
      let payload
      try { payload = JSON.parse(fs.readFileSync(full, 'utf8')) } catch { fail('LAB_QUEUE_JSON') }
      const outPath = path.join(outboxDir, file.replace(/\.json$/, '.result.json'))
      const patchPath = path.join(outboxDir, file.replace(/\.json$/, '.diff'))
      if ([outPath, patchPath].some(p => fs.lstatSync(p, { throwIfNoEntry: false }))) fail('LAB_QUEUE_CONFLICT')
      const res = await runTask(payload)
      kernelDirectory(outboxDir)
      const opts = { encoding: 'utf8', flag: 'wx', mode: 0o600 }
      fs.writeFileSync(outPath, JSON.stringify(res, null, 2) + '\n', opts)
      if (typeof res?.result?.diff === 'string' && res.result.diff.length > 0) {
        fs.writeFileSync(patchPath, res.result.diff, opts)
      }
      kernelDirectory(inboxDir)
      const after = kernelFile(full)
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) fail('LAB_QUEUE_CONFLICT')
      fs.unlinkSync(full)
      processed.push({ file, outPath, ok: res.ok, taskId: res.taskId })
    }
    return { ok: processed.every(p => p.ok), processed }
  }

  /**
   * 路径 1（Q19-C）：启动机器可调用的本地环回 HTTP JSON 协议端点（无浏览器、无桌面）。
   */
  async function startProtocolServer() {
    if (protocolServer) return { origin: protocolOrigin }
    const token = crypto.randomBytes(16).toString('hex')
    protocolServer = http.createServer(async (req, res) => {
      const send = (code, obj) => {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(obj))
      }
      if (req.headers['x-lab-kernel-token'] !== token) return send(401, { ok: false, code: 'UNAUTHORIZED' })
      if (req.method === 'GET' && req.url === '/manifest') return send(200, { ok: true, manifest: getBootManifest() })
      if (req.method === 'GET' && req.url === '/observe') {
        return send(200, {
          ok: true,
          manifest: getBootManifest(),
          tasks: [...taskStates.values()],
          eventCount: trace.events.length,
          requestCount: trace.requests.length,
        })
      }
      if (req.method === 'POST' && req.url === '/task') {
        const chunks = []
        let bytes = 0
        for await (const c of req) {
          if ((bytes += c.length) > 1024 * 1024) return send(413, { ok: false, code: 'LAB_TASK_INPUT' })
          chunks.push(c)
        }
        let body = {}
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { return send(400, { ok: false, code: 'BAD_JSON' }) }
        try { return send(200, await runTask(body)) }
        catch (err) { return send(400, { ok: false, code: err?.code || 'LAB_TASK_FAILED' }) }
      }
      if (req.method === 'POST' && req.url === '/stop') {
        send(200, { ok: true, stopping: true })
        queueMicrotask(() => { void stop() })
        return
      }
      return send(404, { ok: false, code: 'NOT_FOUND' })
    })
    await new Promise((resolve, reject) => {
      protocolServer.once('error', reject)
      protocolServer.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = protocolServer.address()
    protocolOrigin = `http://127.0.0.1:${addr.port}`
    return { origin: protocolOrigin, token }
  }

  /**
   * 路径 2（Q19-B）：工作空间委托兼容接口（支持其他空间或主端用统一委托语义发起任务并旁观）。
   */
  async function delegateTask({ prompt, taskId, inheritMemory = false, extraContext = [] } = {}) {
    return await runTask({ prompt, taskId, inheritMemory, extraContext })
  }

  async function stop() {
    running = false
    if (protocolServer) {
      const srv = protocolServer
      protocolServer = null
      protocolOrigin = null
      await new Promise(resolve => srv.close(() => resolve()))
    }
    return { ok: true, stoppedAt: nowIso() }
  }

  return {
    rootDir: path.resolve(rootDir),
    projectDir: workProject,
    memory: mem,
    tools: toolRegistry,
    trace,
    getBootManifest,
    runTask,
    delegateTask,
    processFileQueue,
    startProtocolServer,
    stop,
  }
}

/**
 * 离线无网络、无原桌面进程最小运行时自检（Q79 / 验收表 7.2）。
 */
export async function selfCheckKernelRuntime(tempRoot) {
  const rt = createKernelRuntime({
    rootDir: tempRoot,
    tools: [{
      name: 'kernel_ping',
      description: 'Offline ping tool',
      execute: async ({ value }) => ({ ok: true, echoed: value }),
    }],
    llm: {
      async complete({ messages }) {
        return {
          text: 'self-check-ok',
          toolCalls: [{ id: 'c1', name: 'kernel_ping', arguments: { value: messages.at(-1)?.content || '' } }],
          done: true,
        }
      },
    },
  })
  try {
    const res = await rt.runTask({ prompt: 'offline-boot-check' })
    const manifest = rt.getBootManifest()
    return {
      ok: res.ok && manifest.officialDesktopLoaded === false && manifest.officialBusinessToolsLoaded.length === 0 && manifest.invoked.includes('kernel_ping'),
      manifest,
      result: res.result,
    }
  } finally {
    await rt.stop()
  }
}
