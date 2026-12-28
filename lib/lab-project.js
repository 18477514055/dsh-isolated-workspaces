/** Trusted project loader. Call createProjectRuntime ONLY in the dedicated lab
 * daemon. A read-only reference runs from an explicit, disposable source copy;
 * this is not an OS sandbox for arbitrary JavaScript. */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { safeRemoveDir } from './fs-utils.js'
import { createKernelRuntime, createMemoryStore, kernelDirectory, kernelFile } from './lab-kernel.js'
import { createLocalModel, createOfficialTurn } from './lab-model.js'

const configName = 'lab-kernel.json'
const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isFn = f => typeof f === 'function'
function fail(code) { throw Object.assign(Error(code), { code }) }
function codeOf(e, fallback) { return /^LAB_[A-Z0-9_]+$/.test(e?.code) ? e.code : fallback }

const example = String.raw`// Editable offline example. No network and no inference service.
export function createProject() {
  return {
    llm: {
      async complete({ messages }) {
        const text = messages.at(-1).content
        return { text: 'offline-demo', done: true,
          toolCalls: [{ id: 'length', name: 'count_characters', arguments: { text } }] }
      },
    },
    tools: [{ name: 'count_characters', description: 'Count Unicode code points',
      parameters: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
      execute({ text }) { return { count: [...text].length } },
    }],
    async verify({ runTask, trace }) {
      const task = await runTask({ prompt: 'Lab中文' })
      return { checks: [
        { name: 'offline example: actual request', ok: trace.requests.at(-1)?.taskId === task.taskId },
        { name: 'offline example: actual tool result', ok: task.ok && task.result.toolResults[0]?.result?.count === 5 },
        { name: 'offline example: same-instance call', ok: trace.events.some(e => e.taskId === task.taskId && e.tool === 'count_characters') },
      ] }
    },
  }
}
`

const usage = `# 实验室工程 / Lab project (schema 1)

启动只加载可信任的 JavaScript；独立进程和工具白名单都不是系统沙箱。
当前示例为离线字符计数器，不调用真实模型，不证明官方单轮或主端兼容性。
启动后 task 输入 {"prompt":"你好"}，结果在 result.toolResults[0].result.count。
verify 调用本次启动的同一实例，按项目的 checks 判定，不是运行库自检或主端对照。
修改后请停止再启动。任务 JSON 也可放到 work/inbox/唯一名.json 后调用 queue，
回执写 work/outbox/唯一名.result.json，若 result.diff 非空另存 .diff；禁止覆盖旧回执。

## 作者协议

lab-kernel.json: {"schema":1,"entry":"./lab-entry.mjs","files":["lib/helper.mjs"],"options":{}}
files 和 options 可省；files 只列确实存在的依赖文件。外部 readonly 每次只复制配置、入口和
files 到临时目录，停止后移除副本；成果请写入 workDir 下独立路径。inplace 才在原件上运行。
代码按 projectDir 或 import.meta.url 定位资源，勿假定 cwd 指向源码。禁止秘密材料和链接。

入口 export [async] function createProject(ctx) 返回组件对象。ctx 包含 projectDir、workDir、
readOnly、options、createMemoryStore(initial)、createLocalModel({port,model,timeoutMs})、
createOfficialTurn({llm})。模型 complete({messages,tools,taskId}) 返回 {text,toolCalls,done}；
工具 {name,description,parameters,execute(args,{taskId,projectDir,memory})}。可替换
contextAssembler({taskId,prompt,memory,extraContext}) 和 memoryStore.snapshotForTask({inherit,allowedKeys})。
编排选一：scheduler({taskId,input,singleTurn,tools,memory,projectDir,trace}) 调度单轮，或
agentLoop({taskId,input,llm,tools,contextAssembler,memory,projectDir,trace}) 自行请求模型、
tools.listExposed()、tools.invoke(name,args,{taskId})、回填工具结果与终止。两者返回 JSON。
仅写 llm 使用随包兼容单轮。如需接官方单轮，工厂中先创建 llm，再返回
{officialSingleTurn: await ctx.createOfficialTurn({llm}),scheduler,verify}，不同时返回 llm。
是否完成真实模型任务须另核实际服务和回执；仅加载包不算调用。自定义实现的来源由作者说明。

可选 build(ctx)、start(ctx) 在就绪前依次执行，失败抛错或返回 {ok:false}；stop(ctx) 负责清理。
不需要任务接口可返回 {buildOnly:true,build,verify}。验收 verify({runTask,getBootManifest,
trace,projectDir,workDir,readOnly,tools,memory}) 返回 {checks:[{name:'判据',ok:true}]}；
未定义、空判据、异常或任一失败均不通过。原始 trace 仅在工程进程内，勿将敏感内容写进任务回执。
`

export function initProject(projectDir) {
  const root = kernelDirectory(projectDir, true)
  const files = [['lab-entry.mjs', example], ['LAB-USAGE.md', usage],
    [configName, JSON.stringify({ schema: 1, entry: './lab-entry.mjs' }, null, 2) + '\n']]
  if (files.some(([name]) => fs.lstatSync(path.join(root, name), { throwIfNoEntry: false }))) fail('LAB_PROJECT_EXISTS')
  for (const [name, content] of files) fs.writeFileSync(path.join(root, name), content, { flag: 'wx', mode: 0o600 })
  return { schema: 1, entry: './lab-entry.mjs' }
}

function relativeFile(value) {
  if (typeof value !== 'string' || value.length > 768 || /[<>:"\\|?*~\x00-\x1f\x7f]/.test(value)) fail('LAB_PROJECT_PATH')
  const rel = value.replace(/^\.\//, '')
  for (const part of rel.split('/')) {
    if (!part || part.startsWith('.') || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part) ||
        /(?:^|[-_. ])(?:secrets?|api[-_]?keys?|credentials?|passwords?|tokens?|cookies?|private[-_]?keys?|id_rsa|id_ed25519)(?:[-_. ]|$)/i.test(part) ||
        /\.(?:key|pem|env|pfx|sqlite3?|db|bak)$/i.test(part)) fail('LAB_PROJECT_PATH')
  }
  return rel
}

function loadConfig(root) {
  const file = path.join(root, configName)
  kernelFile(file, 128 * 1024)
  let config
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { fail('LAB_PROJECT_CONFIG') }
  if (!isRecord(config) || config.schema !== 1 || typeof config.entry !== 'string' || !config.entry.endsWith('.mjs') ||
      Object.keys(config).some(k => !['schema', 'entry', 'files', 'options'].includes(k)) ||
      ('options' in config && !isRecord(config.options)) ||
      ('files' in config && (!Array.isArray(config.files) || config.files.length > 2048))) fail('LAB_PROJECT_CONFIG')
  const entry = relativeFile(config.entry)
  const files = [configName, entry, ...(config.files || []).map(relativeFile)]
  if (new Set(files.map(f => process.platform === 'win32' ? f.toLowerCase() : f)).size !== files.length) fail('LAB_PROJECT_CONFIG')
  let size = 0
  for (const rel of files) {
    const full = path.join(root, rel)
    kernelDirectory(path.dirname(full))
    size += kernelFile(full).size
    if (size > 256 * 1024 * 1024) fail('LAB_PROJECT_SIZE')
  }
  return { entry, files, options: config.options || {} }
}

function validateComponents(p, official, injected) {
  if (!isRecord(p)) fail('LAB_PROJECT_COMPONENT')
  for (const key of ['build', 'start', 'stop', 'verify', 'scheduler', 'agentLoop', 'contextAssembler']) {
    if (key in p && !isFn(p[key])) fail('LAB_PROJECT_COMPONENT')
  }
  for (const key of ['buildOnly', 'useOfficialSingleTurn']) if (key in p && typeof p[key] !== 'boolean') fail('LAB_PROJECT_COMPONENT')
  if (p.scheduler && p.agentLoop) fail('LAB_PROJECT_ENGINE')
  if ('tools' in p && !Array.isArray(p.tools)) fail('LAB_PROJECT_TOOL')
  if ('memoryStore' in p && !isFn(p.memoryStore?.snapshotForTask)) fail('LAB_PROJECT_MEMORY')
  if ('composition' in p && (!isRecord(p.composition) || Object.values(p.composition).some(items => !Array.isArray(items) || items.some(v => typeof v !== 'string')))) fail('LAB_PROJECT_COMPOSITION')
  if ('llm' in p && !isFn(p.llm?.complete)) fail('LAB_MODEL_REQUIRED')
  if ('officialSingleTurn' in p && (!official.has(p.officialSingleTurn) || p.useOfficialSingleTurn)) fail('LAB_OFFICIAL_TURN')
  if (p.useOfficialSingleTurn && !isFn(injected)) fail('LAB_OFFICIAL_TURN')
  const adapter = p.useOfficialSingleTurn ? injected : p.officialSingleTurn
  if (adapter && (p.llm || p.agentLoop)) fail('LAB_PROJECT_ENGINE')
  if (p.buildOnly) {
    if ((!p.build && !p.start && !p.verify) || p.scheduler || p.agentLoop || p.llm || adapter) fail('LAB_PROJECT_ENGINE')
  } else if (!adapter && !p.llm) fail('LAB_MODEL_REQUIRED')
  return adapter
}

async function checkProject(runtime, project, ctx) {
  const before = runtime.getBootManifest()
  if (!before.running) fail('LAB_STOPPED')
  let checks, code
  if (!project?.verify) code = before.assembled ? 'LAB_VERIFY_MISSING' : 'LAB_PROJECT_UNASSEMBLED'
  else {
    try {
      const result = await project.verify({ ...ctx, runTask: runtime.runTask, getBootManifest: runtime.getBootManifest,
        trace: runtime.trace, tools: runtime.tools, memory: runtime.memory })
      if (!Array.isArray(result?.checks) || !result.checks.length || result.checks.length > 100) fail('LAB_VERIFY_INVALID')
      checks = Array.from(result.checks, c => {
        if (typeof c?.name !== 'string' || !c.name.trim() || typeof c.ok !== 'boolean') fail('LAB_VERIFY_INVALID')
        return { name: c.name.slice(0, 240), ok: c.ok }
      })
      if (result.passed === false || result.ok === false) code = 'LAB_VERIFY_FAILED'
    } catch (e) { code = codeOf(e, 'LAB_VERIFY_FAILED') }
  }
  const manifest = runtime.getBootManifest()
  if (!manifest.running) fail('LAB_STOPPED')
  if (code) checks = [...(checks || []), { name: code, ok: false }]
  return { passed: checks.every(c => c.ok), checks, scope: 'current-project', ...(code ? { code } : {}),
    instanceId: manifest.instanceId, modelSource: manifest.modelSource, manifest,
    evidence: { modelCalls: manifest.modelCalls - before.modelCalls, adapterCalls: manifest.adapterCalls - before.adapterCalls,
      toolCalls: manifest.toolCalls - before.toolCalls } }
}

export async function createProjectRuntime({ dir, meta, installAnchor, executablePath, officialSingleTurn, instanceId } = {}) {
  let copyDir, project, runtime, ctx, stopped
  async function cleanup() {
    try { if (isFn(project?.stop)) await project.stop(ctx) }
    finally {
      try { await runtime?.stop() }
      finally { if (copyDir) safeRemoveDir(copyDir) }
    }
    return { ok: true }
  }
  try {
    if (!['blank', 'kernel', 'external'].includes(meta?.kind)) fail('LAB_PROJECT_KIND')
    const workDir = kernelDirectory(path.join(kernelDirectory(dir), 'work'), true)
    const external = meta.kind === 'external'
    const readOnly = external && meta.accessMode !== 'inplace'
    const source = kernelDirectory(external ? meta.externalPath : path.join(workDir, 'project'), !external && meta.kind === 'blank')
    const empty = !fs.lstatSync(path.join(source, configName), { throwIfNoEntry: false })
    if (empty && meta.kind !== 'blank') fail('LAB_PROJECT_CONFIG')
    const config = empty ? { files: [], entry: null, options: {} } : loadConfig(source)
    if (readOnly) {
      copyDir = fs.mkdtempSync(path.join(workDir, 'readonly-'))
      for (const rel of config.files) {
        const target = path.join(copyDir, rel)
        kernelDirectory(path.dirname(target), true)
        fs.copyFileSync(path.join(source, rel), target, fs.constants.COPYFILE_EXCL)
      }
    }
    const projectDir = copyDir || source
    const local = new WeakSet(), official = new WeakMap()
    ctx = Object.freeze({ projectDir, workDir, readOnly, options: config.options, createMemoryStore,
      createLocalModel(options) {
        const llm = createLocalModel(options)
        local.add(llm)
        return llm
      },
      async createOfficialTurn(options) {
        const turn = await createOfficialTurn({ ...options, installAnchor, executablePath, workDir, projectDir })
        if (!isFn(turn)) fail('LAB_OFFICIAL_TURN')
        official.set(turn, options?.llm)
        return turn
      },
    })
    let adapter, modelSource = 'none'
    if (!empty) {
      const file = path.join(projectDir, config.entry)
      const url = pathToFileURL(file)
      url.searchParams.set('boot', randomUUID())
      const module = await import(url.href)
      if (!isFn(module.createProject)) fail('LAB_PROJECT_FACTORY')
      project = await module.createProject(ctx)
      adapter = validateComponents(project, official, officialSingleTurn)
      if (project.useOfficialSingleTurn) modelSource = 'host-adapter'
      else if (local.has(project.llm || official.get(adapter))) modelSource = 'local-model-adapter'
      else if (!project.buildOnly) modelSource = fs.readFileSync(file, 'utf8') === example ? 'offline-demo' : 'project-adapter'
    }
    const info = {
      assembled: !empty, buildOnly: project?.buildOnly === true, readOnly, entry: config.entry, modelSource,
      hasVerification: isFn(project?.verify), accessMode: external ? (readOnly ? 'readonly-copy' : 'inplace') : 'managed',
      officialTurn: official.has(adapter) ? { version: adapter.version || null, packages: adapter.packages || [] } : null,
    }
    runtime = createKernelRuntime({ rootDir: workDir, projectDir, projectInfo: info, onDiskPackages: config.files, instanceId,
      llm: project?.llm, tools: project?.tools, scheduler: project?.scheduler, agentLoop: project?.agentLoop,
      contextAssembler: project?.contextAssembler, memoryStore: project?.memoryStore,
      composition: project?.composition, officialSingleTurn: adapter })
    for (const key of ['build', 'start']) {
      if (!project?.[key]) continue
      const status = await project[key](ctx)
      if (status === false || status?.ok === false || status?.ready === false) fail(key === 'build' ? 'LAB_PROJECT_BUILD' : 'LAB_PROJECT_START')
    }
    runtime.getBootManifest() // Check the public JSON contract before serving.
    return { runTask: runtime.runTask, getBootManifest: runtime.getBootManifest, processFileQueue: runtime.processFileQueue,
      verify: () => checkProject(runtime, project, ctx),
      stop() { return stopped ??= cleanup().catch(e => fail(codeOf(e, 'LAB_PROJECT_STOP'))) } }
  } catch (e) {
    try { await cleanup() } catch { fail('LAB_PROJECT_CLEANUP') }
    fail(codeOf(e, 'LAB_PROJECT_LOAD'))
  }
}
