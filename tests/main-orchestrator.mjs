/**
 * 主界面 12 个工作空间编排工具 + 空间体检医生 + 离线/在线会话检索 + 跨空间远程委托全链路测试。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { ensureDir, safeRemoveDir, writeFileAtomic, writeJsonAtomic } from '../lib/fs-utils.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import {
  MAIN_ARCHITECT_SKILL_NAME,
  MAIN_ORCHESTRATOR_TOOLS,
  installMainOrchestratorTools,
} from '../lib/main-orchestrator-tools.js'
import { resolveDshInstall, resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { handleSpaceDelegateRoute, verifyInternalDelegateToken } from '../lib/space-delegate.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dshws-orch-'))
const mainHome = path.join(tmpRoot, 'main-home')
const projA = path.join(tmpRoot, 'proj-a')
const projB = path.join(tmpRoot, 'proj-b')
const projExtra = path.join(tmpRoot, 'proj-extra')
ensureDir(mainHome)
ensureDir(projA)
ensureDir(projB)
ensureDir(projExtra)

let fakeSpaceServer = null

try {
  // 准备模拟主界面环境
  const desktopDir = path.join(mainHome, 'profiles', 'desktop')
  ensureDir(path.join(desktopDir, 'node_modules', 'demo-plugin-a'))
  writeJsonAtomic(path.join(desktopDir, 'node_modules', 'demo-plugin-a', 'package.json'), {
    name: 'demo-plugin-a',
    version: '1.0.0',
    description: '示例插件 A',
    dsh: { bundle: {} },
  })
  writeJsonAtomic(path.join(desktopDir, 'package.json'), {
    name: 'mock-desktop',
    dependencies: { 'demo-plugin-a': '1.0.0' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-desktop-host', 'demo-plugin-a'] } },
  })
  writeFileAtomic(path.join(mainHome, '.credentials.yaml'), 'version: 1\nrefs:\n  MAIN_KEY: "main-secret-untouched"\n')
  writeFileAtomic(path.join(desktopDir, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: mcp-server-offline-srv',
    '      name: "@deepseek-ai/dsh-mcp-manager/server"',
    '      disabled: true',
    '      config:',
    '        serverName: offline-srv',
    '        transport: streamable-http',
    '        url: http://127.0.0.1:9191/mcp',
    '',
  ].join('\n'))

  const registry = new WorkspaceRegistry({ mainHome })
  const installInfo = resolveDshInstall()

  // 启动一个模拟空间内部委托 HTTP 服务（真走 HTTP + x-workspace-token + handleSpaceDelegateRoute）
  const fakeSessions = new Map()
  let fakeTimeoutMode = false
  const fakeSessionController = {
    async list(request, signal) {
      assert.deepEqual(request, {})
      assert.ok(signal instanceof AbortSignal)
      return { items: [...fakeSessions.keys()].map(sessionId => ({ sessionId })) }
    },
    async create({ cwd }) {
      const id = `session-del-${fakeSessions.size + 1}`
      fakeSessions.set(id, { id, cwd, title: '', messages: [], seq: 0, busy: false, aborted: false })
      return { sessionId: id }
    },
    async rename({ sessionId, title }) {
      const s = fakeSessions.get(sessionId)
      if (s) s.title = title
      return { title, seq: s ? s.seq : 0 }
    },
    async state({ sessionId }) {
      const s = fakeSessions.get(sessionId)
      if (!s) throw new Error('session not found')
      return { cursor: s.seq, active: true, running: s.busy, queue: [], pendingInput: s.pendingInput || [] }
    },
    async prompt({ sessionId, content }) {
      const s = fakeSessions.get(sessionId)
      if (!s) throw new Error('session not found')
      const txt = content.map((c) => c.text || '').join('\n')
      s.messages.push({ role: 'user', content: txt, seq: s.seq + 1 })
      s.seq += 1
      if (fakeTimeoutMode) {
        s.busy = true
      } else {
        s.busy = false
        s.messages.push({ role: 'assistant', content: `空间已收到并完成任务：${txt}`, seq: s.seq + 1 })
        s.seq += 1
      }
      return { accepted: true }
    },
    async wait({ sessionId, afterSeq }) {
      const s = fakeSessions.get(sessionId)
      if (fakeTimeoutMode === 'throw') {
        const err = new Error('wait timeout')
        err.code = 'session/wait-timeout'
        throw err
      }
      const state = await this.state({ sessionId })
      const records = s.messages.filter(m => m.role === 'assistant' && m.seq > afterSeq).map(m => ({
        type: 'event', event: { type: 'assistant/message', seq: m.seq, time: Date.now(), surfaceOp: 'append',
          data: { message: { role: m.role, content: [{ type: 'text', text: m.content }] } } },
      }))
      return { reason: state.pendingInput.length ? 'input-required' : fakeTimeoutMode ? 'timeout' : 'idle', state, output: { records, truncated: false } }
    },
    async events({ address, throughSeq }) {
      assert.equal(address.kind, 'session')
      const s = fakeSessions.get(address.sessionId)
      assert.equal(throughSeq, s.seq)
      return { records: s.messages.map(m => ({ type: 'event', event: {
        type: `${m.role}/message`, seq: m.seq, data: m.role === 'user' ? m : { message: m },
      } })) }
    },
    async cancel({ sessionId }) {
      const s = fakeSessions.get(sessionId)
      if (!s) throw new Error('session not found')
      if (s) {
        s.busy = false
        s.aborted = true
      }
    },
  }

  const delegateToken = 'tok-secret-delegate-test-123456'
  let boundSpaceId = ''
  fakeSpaceServer = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const route = url.pathname.replace(/^\/dsh-isolated-workspaces/, '')
    if (!verifyInternalDelegateToken(delegateToken, String(req.headers['x-workspace-token'] || ''))) {
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'forbidden' }))
      return
    }
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    const out = await handleSpaceDelegateRoute({
      route,
      method: req.method,
      body,
      ctx: { get: (k) => (k === 'sessionController' ? fakeSessionController : null) },
      policy: { spaceId: boundSpaceId, mainHome, primaryDir: projA, getSpaceRecord:()=>registry.get(boundSpaceId) },
    })
    res.writeHead(out.status || 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(out.body))
  })
  await new Promise((resolve) => fakeSpaceServer.listen(0, '127.0.0.1', resolve))
  const fakePort = fakeSpaceServer.address().port
  const fakeOrigin = `http://127.0.0.1:${fakePort}`

  // 构造模拟 hostManager（拦截 start/stop/reload，走真实 inspectSpaceActivity / sampleSpacesMetrics / instances）
  const hostManager = new SpaceHostManager({ registry, mainHome })
  let autoStartCalls = 0
  hostManager.start = async (spaceId, opts = {}) => {
    autoStartCalls++
    boundSpaceId = spaceId
    const inst = {
      spaceId,
      state: 'running',
      safeMode: Boolean(opts.safeMode),
      pid: process.pid,
      port: fakePort,
      origin: fakeOrigin,
      launchUrl: '',
      mcpProxyToken: delegateToken,
      startedAt: Date.now(),
      busy: false,
      stderrTail: [],
      proc: null,
    }
    hostManager.instances.set(spaceId, inst)
    return hostManager.getStatus(spaceId)
  }
  hostManager.stop = async (spaceId) => {
    hostManager.instances.delete(spaceId)
    return { ok: true, state: 'stopped' }
  }
  hostManager.reload = async (spaceId, opts = {}) => {
    await hostManager.stop(spaceId)
    return hostManager.start(spaceId, opts)
  }

  // 注册 12 个主界面工具（严格校验官方扁平 ToolsService.register 契约：无外层 definition 包装 + 真实 JSON Schema 校验）
  let realAssertObjSchema = null
  let realAssertSupportedSchema = null
  if (installInfo.installAnchor) {
    try {
      const { pathToFileURL } = await import('node:url')
      const dtPath = path.join(path.dirname(installInfo.installAnchor), 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
      if (fs.existsSync(dtPath)) {
        const mod = await import(pathToFileURL(dtPath).href)
        if (typeof mod.assertObjectJsonSchema === 'function') realAssertObjSchema = mod.assertObjectJsonSchema
        if (typeof mod.assertSupportedJsonSchema === 'function') realAssertSupportedSchema = mod.assertSupportedJsonSchema
      }
    } catch {}
  }
  const registeredTools = new Map()
  const mockCtx = {
    get: (k) => (k === 'tools' ? mockToolsSvc : null),
  }
  const mockToolsSvc = {
    register(tool) {
      assert.equal(typeof tool.name, 'string', 'ToolsService.register 要求扁平 tool.name（不得包在 definition 内）')
      assert.equal(tool.definition, undefined, 'ToolsService.register 禁止传 definition 嵌套壳')
      assert.equal(typeof tool.description, 'string', 'ToolsService.register 要求顶层 description')
      assert.equal(typeof tool.execute, 'function', 'ToolsService.register 要求顶层 execute 函数')
      assert.equal(typeof tool.output?.render, 'function', 'ToolsService.register 要求 output.render 函数')
      if (realAssertObjSchema) realAssertObjSchema(tool.parameters, `${tool.name}.parameters`)
      if (realAssertSupportedSchema) {
        realAssertSupportedSchema(tool.parameters, `${tool.name}.parameters`)
        realAssertSupportedSchema(tool.output.schema, `${tool.name}.output.schema`)
      }
      registeredTools.set(tool.name, tool)
      return () => registeredTools.delete(tool.name)
    },
  }

  const orch = installMainOrchestratorTools({
    ctx: mockCtx,
    mainHome,
    registry,
    hostManager,
    config: { installAnchor: installInfo.installAnchor },
    collectMcpCatalog: () => ({ servers: [], tools: [] }),
    collectModels: async () => [
      { key: 'deepseek-account/deepseek-flash', provider: 'deepseek-account', providerName: 'DeepSeek 账号', id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' },
      { key: 'openai-codex/gpt-6.3-astra', provider: 'openai-codex', providerName: 'ChatGPT subscription', id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' },
    ],
    collectSkills: () => [{ name: 'demo-skill', description: '示例技能' }],
  })

  const callTool = async (name, args = {}) => {
    const t = registeredTools.get(name)
    assert.ok(t, `工具 ${name} 必须已注册`)
    const id='session-main-tool-fixture'
    const res = await t.execute(args,{agent:{session:{id,header:{id,origin:'user'}}}})
    return { ...res, parsed: res.data ? JSON.parse(res.data) : null }
  }

  // ── [1/6] 工具注册、主界面技能与不编入 Tool Gate 插件组（保持 ungrouped 始终可见） ──
  console.log('=== [1/6] 主界面 12 工具注册、dsh-workspace-architect 技能与 ungrouped 保护 ===')
  assert.equal(registeredTools.size, MAIN_ORCHESTRATOR_TOOLS.length, `必须精确注册 ${MAIN_ORCHESTRATOR_TOOLS.length} 个单职责工具`)
  for (const tn of MAIN_ORCHESTRATOR_TOOLS) {
    assert.ok(registeredTools.has(tn), `缺少工具 ${tn}`)
  }
  assert.ok(fs.existsSync(path.join(mainHome, 'skills', MAIN_ARCHITECT_SKILL_NAME, 'SKILL.md')), '必须生成主界面按需技能')
  const gateCatPath = path.join(mainHome, 'plugin-data', 'dsh-int-tool-visibility-gate', 'catalog.json')
  if (fs.existsSync(gateCatPath)) {
    const gateCat = JSON.parse(fs.readFileSync(gateCatPath, 'utf8'))
    assert.equal(gateCat.plugins?.['dsh-isolated-workspaces-orchestrator'], undefined, '非 MCP 插件工具绝不能编入 Tool Gate 插件组，必须留在 ungrouped')
  }
  console.log('  PASS  12 工具、技能与 ungrouped 保护全部就位')

  // ── [2/6] workspaces_catalog + workspaces_create + workspaces_list ──
  console.log('=== [2/6] 资产枚举、像人一样从现有模型挑白名单创建空间与详情查询 ===')
  const catRes = await callTool('workspaces_catalog', { kind: 'all' })
  assert.equal(catRes.ok, true)
  assert.equal(catRes.parsed.models.length, 2, '应枚举主界面现有模型供挑选')

  const createRes = await callTool('workspaces_create', {
    name: '定制研发空间',
    env: { TEST_SECRET: 'fixture-private-value' },
    primaryDir: projA,
    plugins: ['demo-plugin-a'],
    allowedGroups: ['builtin:filesystem', 'mcp:offline-srv'],
    models: {
      allowed: ['deepseek-account/deepseek-flash'],
      defaultModel: 'deepseek-account/deepseek-flash',
    },
    spacePrompt: '专注当前研发任务。',
  })
  assert.equal(createRes.ok, true, createRes.error)
  const spId = createRes.parsed.space.id
  assert.equal(registry.get(spId).env.TEST_SECRET, 'fixture-private-value')
  assert.ok(!createRes.text.includes('fixture-private-value'))
  assert.deepEqual(createRes.parsed.space.models.allowed, ['deepseek-account/deepseek-flash'])

  const listRes = await callTool('workspaces_list', { spaceId: spId })
  assert.equal(listRes.ok, true)
  assert.ok(!listRes.data.includes('fixture-private-value'))
  assert.equal(listRes.parsed.space.name, '定制研发空间')
  const invalid = await callTool('workspaces_update', { spaceId: spId, name: 'partial', addDirectMcp: { serverName: 'missing', fromMain: false } })
  assert.equal(invalid.ok, false)
  assert.equal(registry.get(spId).name, '定制研发空间')
  const imported = await callTool('workspaces_templates', { action: 'import', name: 'renamed', template: { name: 'source', keepAlive: true } })
  assert.equal(imported.parsed.templateName, 'renamed')
  const fromTpl = await callTool('workspaces_create', { name: 'copy', primaryDir: projA, templateName: 'renamed', ledger: { autoInit: false, mode: 'isolated-subdir' } })
  assert.equal(fromTpl.parsed.space.keepAlive, true)
  const cloned = await callTool('workspaces_create', { name: 'clone', primaryDir: projA, cloneFromSpaceId: fromTpl.parsed.space.id })
  assert.notEqual(cloned.parsed.space.ledger.customMemoryRoot, fromTpl.parsed.space.ledger.customMemoryRoot)
  console.log('  PASS  定制创建与详情查询通过')

  // ── [3/6] workspaces_update（现有空间全选项精细定制） ──
  console.log('=== [3/6] 现有空间全选项增量定制（目录/模型/插件/专属Provider/上下文/环境变量/常驻） ===')
  const updRes = await callTool('workspaces_update', {
    spaceId: spId,
    name: '定制研发空间-升级版',
    addExtraDirs: [projExtra],
    addModels: ['openai-codex/gpt-6.3-astra'],
    allowSubagentOtherModels: true,
    saveCustomProvider: {
      id: 'space-relay',
      displayName: '空间专属中转',
      api: 'openai-completions',
      baseURL: 'https://relay.example.com/v1',
      apiKey: 'fixture-local-only-value',
      models: [{ id: 'custom-m1', name: 'Custom M1' }],
    },
    upsertMandatoryBlock: { id: 'blk-1', title: '架构约束', text: '绝不修改外部目录' },
    setEnv: { FOO: 'BAR' },
    keepAlive: true,
  })
  assert.equal(updRes.ok, true, updRes.error)
  assert.equal(updRes.parsed.space.name, '定制研发空间-升级版')
  assert.deepEqual(updRes.parsed.space.models.allowed, ['deepseek-account/deepseek-flash', 'openai-codex/gpt-6.3-astra', 'space-relay/custom-m1'])
  assert.equal(updRes.parsed.space.extraDirs.length, 1)
  assert.equal(updRes.parsed.space.env.FOO, '[redacted]')
  assert.equal(registry.get(updRes.parsed.space.id).env.FOO, 'BAR')
  assert.equal(updRes.parsed.space.keepAlive, true)
  assert.equal(updRes.parsed.space.models.customProviders[0].id, 'space-relay')
  // 校验主凭据文件 100% 未被污染，且密钥不回显
  assert.equal(updRes.text.includes('fixture-local-only-value'), false, '工具返回值绝不能回显 API 密钥')
  assert.equal(fs.readFileSync(path.join(mainHome, '.credentials.yaml'), 'utf8').includes('fixture-local-only-value'), false, '主界面凭据 100% 零污染')
  console.log('  PASS  现有空间全选项精细定制与凭据隔离通过')

  // ── [4/6] 离线 zstd 会话检索 + 跨空间远程委托（自动拉起/不休眠/同步/超时降级/续聊） ──
  console.log('=== [4/6] 休眠空间离线 zstd 会话搜索 + 跨空间委托（自动拉起、同步、超时降级、续聊） ===')
  const spHome = resolveSpaceHome(mainHome, spId)
  const offlineSessDir = path.join(spHome, 'sessions', '--proj-a--', 'session-offline-001')
  ensureDir(offlineSessDir)
  const jsonlPayload = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-offline-001', cwd: projA, createdAt: '2026-12-15T10:00:00.000Z' }),
    JSON.stringify({ type: 'session-title', title: '离线历史排障对话' }),
    JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: '请帮我排查量子加密模块的性能瓶颈' }] } }),
    JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '已定位到缓存命中率偏低。' }] } }),
  ].join('\n') + '\n'
  fs.writeFileSync(path.join(offlineSessDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(jsonlPayload, 'utf8')))

  const searchOffline = await callTool('workspaces_sessions', { spaceId: spId, query: '量子加密' })
  assert.equal(searchOffline.ok, true)
  assert.equal(searchOffline.parsed.sessions.length, 1, '休眠态空间应能通过 zstd 离线搜到命中对话')
  assert.equal(searchOffline.parsed.sessions[0].sessionId, 'session-offline-001')
  const readOffline = await callTool('workspaces_sessions', { spaceId: spId, sessionId: 'session-offline-001', action: 'read' })
  assert.equal(readOffline.ok, true)
  assert.equal(readOffline.parsed.recentMessages.length, 2)

  // rc.2：首帧仅含 header，后续多次 append；明文和压缩格式都必须能按精确 ID 读取。
  for (const compressed of [true, false]) {
    const id = compressed ? 'session-frames' : 'session-plain'
    const dir = path.join(spHome, 'sessions', '--proj-a--', id)
    ensureDir(dir)
    const rows = [
      { type: 'session', version: 4, id, cwd: projA, createdAt: 1000, isSeeded: false, delegationDepth: 0 },
      { type: 'session/title', data: { title: id }, seq: 0, time: 2000 },
      { type: 'user/message', data: { source:{kind:'user'}, role: 'user', content: [{ type: 'text', text: 'Alpha' }] }, seq: 1, time: 3000, surfaceOp: 'append' },
      { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'thinking', text: 'hidden' }, { type: 'text', text: 'Beta' }] } }, seq: 2, time: 4000, surfaceOp: 'append' },
    ].map(row => Buffer.from(JSON.stringify(row) + '\n'))
    fs.writeFileSync(path.join(dir, compressed ? 'session.v4.jsonl.zstd' : 'session.v4.jsonl'), Buffer.concat(compressed ? rows.map(row => zlib.zstdCompressSync(row)) : rows))
    const result = await callTool('workspaces_sessions', { spaceId: spId, action: 'read', sessionId: id })
    assert.equal(result.parsed.title, id)
    assert.equal(result.parsed.createdAt, new Date(1000).toISOString())
    assert.deepEqual(result.parsed.recentMessages.map(m => [m.seq, m.text]), [[1, 'Alpha'], [2, 'Beta']])
    const offline = afterSeq => callTool('workspaces_delegate_status', { spaceId: spId, sessionId: id, afterSeq })
    assert.equal((await offline(1)).parsed.reply, 'Beta')
    assert.equal((await offline(2)).parsed.reply, '')
  }
  assert.equal((await callTool('workspaces_sessions', { spaceId: spId, query: 'alpha BETA' })).parsed.sessions.length, 2)
  assert.equal((await callTool('workspaces_sessions', { spaceId: spId, action: 'read', sessionId: 'session.v4' })).ok, false)

  // 跨空间委托：目标当前休眠 -> 自动拉起执行并返回回复（且不设自动休眠）
  assert.equal(autoStartCalls, 0)
  const del1 = await callTool('workspaces_delegate', { spaceId: spId, prompt: '生成测试报告', waitSeconds: 30 })
  assert.equal(del1.ok, true, del1.error)
  assert.equal(autoStartCalls, 1, '休眠空间应自动按需拉起')
  assert.equal(del1.parsed.autoStarted, true)
  assert.equal(del1.parsed.status, 'completed')
  assert.match(del1.parsed.reply, /生成测试报告/)
  const delSid = del1.parsed.sessionId
  assert.equal(del1.parsed.afterSeq, 2)
  const listLive = await handleSpaceDelegateRoute({ route: '/internal/delegate/sessions', method: 'GET', policy:{spaceId:spId,getSpaceRecord:()=>registry.get(spId)},ctx: { sessionController: fakeSessionController } })
  assert.deepEqual(listLive.body.sessions, [{ sessionId: delSid }])
  const status = (args = {}) => callTool('workspaces_delegate_status', { spaceId: spId, sessionId: delSid, ...args })
  const immediate = (await status()).parsed
  assert.equal(immediate.status, 'idle', 'active 不代表 running')
  assert.equal(immediate.reply, del1.parsed.reply)
  assert.equal((await status({ action: 'abort', sessionId: 'missing' })).ok, false)
  assert.equal((await status({ action: 'wait', afterSeq: 2 })).parsed.reply, '')

  // 续聊同一个 sessionId + 模拟超时平滑转异步（不中断目标任务）
  fakeTimeoutMode = true
  const del2 = await callTool('workspaces_delegate', { spaceId: spId, sessionId: delSid, prompt: '执行超长编译任务', waitSeconds: 5 })
  assert.equal(del2.ok, true)
  assert.equal(del2.parsed.createdNew, false, '传入 sessionId 应续聊既有会话而非新建')
  assert.equal(del2.parsed.timedOut, true)
  assert.equal(del2.parsed.status, 'running')
  assert.equal(del2.parsed.afterSeq, 3)
  assert.equal(del2.parsed.reply, '', '续聊超时不返回上轮回复')
  fakeTimeoutMode = 'throw'
  assert.equal((await status({ action: 'wait', afterSeq: 3 })).parsed.timedOut, true)
  fakeTimeoutMode = false
  fakeSessions.get(delSid).pendingInput = ['approval']
  for (const action of ['status', 'wait']) {
    const pending = (await status({ action, afterSeq: 3 })).parsed
    assert.equal(pending.status, 'input-required')
    assert.deepEqual(pending.pendingInput, ['approval'])
  }
  const stRes = await callTool('workspaces_delegate_status', { spaceId: spId, sessionId: delSid, action: 'abort' })
  assert.equal(stRes.ok, true)
  assert.equal(fakeSessions.get(delSid).aborted, true)
  fakeTimeoutMode = false
  console.log('  PASS  离线会话搜索与跨空间委托全链路通过')

  // ── [5/6] 医生零修复，独立管理动作 ──
  console.log('=== [5/6] 空间体检医生与独立空间管理 ===')
  const staleLockPath = path.join(spHome, '.credentials.local.yaml.lock')
  fs.writeFileSync(staleLockPath, '')
  const fresh = await callTool('workspaces_doctor', { spaceId: spId })
  assert.equal(fresh.ok, true)
  assert.equal(fresh.parsed.reports[0].findings.some(f=>f.code==='stale_credential_lock'),false)
  assert.ok(fs.existsSync(staleLockPath), '刚创建的空锁不能当成僵尸锁')
  const mainLock = path.join(mainHome, '.credentials.yaml.lock')
  fs.writeFileSync(mainLock, '')
  const old = new Date(Date.now() - 600000)
  for (const lock of [mainLock, staleLockPath]) fs.utimesSync(lock, old, old)
  registry.update(spId, { plugins: ['demo-plugin-a', 'vanished-plugin-xyz'] })
  const docReadOnly = await callTool('workspaces_doctor', { spaceId: spId })
  assert.equal(docReadOnly.ok, true)
  assert.ok(docReadOnly.parsed.reportId && docReadOnly.parsed.savedPath && fs.existsSync(docReadOnly.parsed.savedPath), '体检报告必须持久化保存在插件专属目录')
  const codes = docReadOnly.parsed.reports[0].findings.map((f) => f.code)
  assert.ok(codes.includes('stale_credential_lock'), '应检出 0 字节僵尸凭据锁')
  assert.ok(codes.includes('missing_plugins'), '应检出主界面已失效插件')
  assert.equal(fs.existsSync(staleLockPath), true, '默认只读模式绝不能静默删文件')

  const docFix = await callTool('workspaces_doctor', { spaceId: spId, autoFix: true })
  assert.equal(docFix.ok, false)
  assert.equal((await callTool('workspaces_doctor',{spaceId:spId,fixActions:['clean_stale_locks','prune_missing_plugins']})).ok,false)
  assert.equal((await callTool('workspaces_doctor',{spaceId:spId,action:'preview',wake:true,source:'ui'})).ok,false)
  assert.equal(fs.existsSync(staleLockPath), true, '旧修复参数也不能改变本地锁')
  assert.ok(fs.existsSync(mainLock), '空间体检不得删除主界面锁')
  assert.equal(registry.get(spId).plugins.includes('vanished-plugin-xyz'), true, '医生不应清理失效插件')
  assert.doesNotMatch(JSON.stringify(docReadOnly.parsed),/appliedFixes|fixAction|suggestedFixes|fixture-private-value|main-secret-untouched/)
  const faultId = docReadOnly.parsed.reports[0].findings.find(f=>f.code==='missing_plugins').faultId
  const fault = await callTool('workspaces_doctor',{spaceId:spId,action:'get_fault',faultId})
  assert.equal(fault.parsed.reports[0].findings[0].faultId,faultId)
  // 人工复核并移除本测试创建的本地空锁；插件变更通过独立管理工具完成。
  fs.unlinkSync(staleLockPath)
  const repaired = await callTool('workspaces_update',{spaceId:spId,removePlugins:['vanished-plugin-xyz']})
  assert.equal(repaired.ok,true)
  assert.equal(registry.get(spId).plugins.includes('vanished-plugin-xyz'),false)
  assert.ok(fs.existsSync(mainLock))
  const afterRepair = await callTool('workspaces_doctor',{spaceId:spId})
  assert.equal(afterRepair.parsed.reports[0].findings.some(f=>f.code==='missing_plugins'),false)

  const docList = await callTool('workspaces_doctor', { action: 'list_reports', spaceId: spId })
  assert.equal(docList.ok, true)
  assert.ok(docList.parsed.reports.length >= 2, '应保留全部历次体检报告供随时回查')
  const docGet = await callTool('workspaces_doctor', { action: 'get_report', reportId: docReadOnly.parsed.reportId })
  assert.equal(docGet.ok, true)
  assert.equal(docGet.parsed.reportId, docReadOnly.parsed.reportId)
  console.log('  PASS  只读体检、故障查询、持久化、独立管理及复查通过')

  // ── [6/6] confirmToken 硬令牌二次确认（强关定时任务空间 + 软删除空间 + 删模板） ──
  console.log('=== [6/6] 一次性 confirmToken 硬令牌二次确认（强关活跃空间 / 软删除 / 删模板） ===')
  const schedDir = path.join(spHome, 'storages')
  ensureDir(schedDir)
  writeJsonAtomic(path.join(schedDir, 'schedule.json'), {
    tables: { tasks: { t1: { id: 't1', title: '夜间巡检', cron: '0 2 * * *', enabled: true } } },
  })
  const stopBlocked = await callTool('workspaces_lifecycle', { spaceId: spId, action: 'stop', force: true })
  assert.equal(stopBlocked.parsed.requiresConfirmation, true, '无 confirmToken 强关含定时任务空间必须拦截')
  const stopToken = stopBlocked.parsed.confirmToken
  assert.ok(stopToken && stopToken.startsWith('cfm_'))
  const stopDone = await callTool('workspaces_lifecycle', { spaceId: spId, action: 'stop', force: true, confirmToken: stopToken })
  assert.equal(stopDone.ok, true)
  assert.equal(stopDone.parsed.requiresConfirmation, undefined)

  // 软删除必须二次确认，且不删项目目录
  const delFirst = await callTool('workspaces_archive_delete', { spaceId: spId, action: 'soft_delete' })
  assert.equal(delFirst.parsed.requiresConfirmation, true)
  const delToken = delFirst.parsed.confirmToken
  const delSecond = await callTool('workspaces_archive_delete', { spaceId: spId, action: 'soft_delete', confirmToken: delToken })
  assert.equal(delSecond.ok, true)
  assert.equal(registry.get(spId), null, '二次确认后应软删除')
  assert.equal(fs.existsSync(projA), true, '项目代码目录必须完好保留')

  // 模板保存与删除令牌确认
  const tplNew = await callTool('workspaces_templates', { action: 'create_standalone', name: '测试模板A', template: { plugins: ['demo-plugin-a'],env:{NOTE:'fixture-private-value'},appSettings:{cordisOutsideYaml:'fixture-private-value',agentPresets:{x:'fixture-private-value'}},context:{spacePrompt:'fixture-private-value'} } })
  assert.doesNotMatch(JSON.stringify(tplNew),/fixture-private-value/)
  assert.equal(registry.getTemplate('测试模板A').appSettings.agentPresets.x,'fixture-private-value')
  assert.equal(tplNew.ok, true)
  const tplDel1 = await callTool('workspaces_templates', { action: 'delete', name: '测试模板A' })
  assert.equal(tplDel1.parsed.requiresConfirmation, true)
  const tplDel2 = await callTool('workspaces_templates', { action: 'delete', name: '测试模板A', confirmToken: tplDel1.parsed.confirmToken })
  assert.equal(tplDel2.ok, true)
  assert.equal(registry.getTemplate('测试模板A'), null)
  console.log('  PASS  一次性 confirmToken 硬令牌防线全部通过')

  orch.dispose()
  console.log('\n🎉 主界面 12 编排工具、体检医生与跨空间委托 6/6 全链路验收全部 PASS！')
} finally {
  if (fakeSpaceServer) await new Promise((r) => fakeSpaceServer.close(r))
  safeRemoveDir(tmpRoot)
}
