/**
 * 主界面 20 专职工具、跨空间智能体团队化协作与全局/单空间策略专项 E2E 测试（Q1–Q12）。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { ensureDir, writeFileAtomic, writeJsonAtomic, safeRemoveDir } from '../lib/fs-utils.js'
import { installContextEngine } from '../lib/context-engine.js'
import { computeSyncedOfficialSpaceModels, generateSpaceProfile, patchSpaceAppSetting, readSpacePiAiProviders } from '../lib/generator.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { MAIN_ORCHESTRATOR_TOOLS, installMainOrchestratorTools } from '../lib/main-orchestrator-tools.js'
import { resolveDshInstall, resolveSpaceHome } from '../lib/paths.js'
import { installPresetSwapBridge } from '../lib/preset-swap-bridge.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { handleSpaceDelegateRoute, verifyInternalDelegateToken } from '../lib/space-delegate.js'
import { TeamBoardStore } from '../lib/team-board.js'
import { groupIdOfTool, installToolGateBridge } from '../lib/tool-gate-bridge.js'

const tmpRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dshws-team-orch-'))
let passed = 0
let failed = 0
let fakeServer = null

async function runCase(title, fn) {
  try {
    await fn()
    passed++
    console.log(`  ✓ ${title}`)
  } catch (err) {
    failed++
    console.error(`  ✗ ${title}\n    ${err?.stack || err}`)
  }
}

try {
  const mainHome = path.join(tmpRoot, 'main-home')
  const projA = path.join(tmpRoot, 'proj-a')
  const projSub = path.join(projA, 'packages', 'api')
  const projB = path.join(tmpRoot, 'proj-b')
  const projOut = path.join(tmpRoot, 'proj-outside')
  for (const d of [mainHome, projA, projSub, projB, projOut]) ensureDir(d)

  const desktopDir = path.join(mainHome, 'profiles', 'desktop')
  ensureDir(path.join(desktopDir, 'node_modules', 'demo-plug-x'))
  writeJsonAtomic(path.join(desktopDir, 'node_modules', 'demo-plug-x', 'package.json'), { name: 'demo-plug-x', version: '1.0.0' })
  writeJsonAtomic(path.join(desktopDir, 'package.json'), {
    name: 'mock-desktop',
    dependencies: { 'demo-plug-x': 'link:./node_modules/demo-plug-x' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'demo-plug-x'] } },
  })
  writeFileAtomic(path.join(desktopDir, 'cordis.patch.yml'), '- id: demo-plug-x\n  config:\n    flag: true\n- id: ui-theme\n  config:\n    mode: dark\n')
  writeFileAtomic(path.join(mainHome, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-test-main\n')

  const registry = new WorkspaceRegistry({ mainHome })
  const teamBoard = new TeamBoardStore(mainHome)
  const installInfo = resolveDshInstall()

  const spA = registry.create({
    name: '后端空间A',
    primaryDir: projA,
    plugins: ['demo-plug-x'],
    models: {
      allowed: ['deepseek-account/deepseek-flash', 'openai-codex/gpt-6.3-astra'],
      defaultModel: 'deepseek-account/deepseek-flash',
    },
  })
  const spB = registry.create({
    name: '前端空间B',
    primaryDir: projB,
    models: {
      allowed: ['deepseek-account/deepseek-flash'],
      defaultModel: 'deepseek-account/deepseek-flash',
    },
  })
  generateSpaceProfile({ space: spA, mainHome, createSnapshot: false })
  generateSpaceProfile({ space: spB, mainHome, createSnapshot: false })

  // 准备用户自定义预设目录，验证 custom 来源归类
  const spAHome = resolveSpaceHome(mainHome, spA.id)
  ensureDir(path.join(spAHome, '.agent-presets', 'my-custom'))

  // 构造仿真空间 Host（真实走 HTTP + handleSpaceDelegateRoute + 真实 installPresetSwapBridge）
  const fakeState = {
    defaultModel: { provider: 'deepseek-account', model: 'deepseek-flash' },
    defaultPreset: 'standard',
    presetEvents: [],
    toolsChangeEmits: 0,
    sessions: new Map(),
    workspaces: new Map([['ws-dir-1', { id: 'ws-dir-1', title: 'proj-a', path: fs.realpathSync.native(projA), sessionIds: [] }]]),
    pendingRemoteEvents: new Map(),
    spaceContext: { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} },
    sessionContexts: new Map(),
    l3BySession: new Map(),
  }

  const fakeCtx = {
    emit(ev) {
      if (ev === 'tools/change') fakeState.toolsChangeEmits++
    },
    agentDefaultModel: {
      currentSelection: () => ({ ...fakeState.defaultModel }),
      saveSelection: async (sel) => { fakeState.defaultModel = { ...sel } },
    },
    llm: {
      listProviders: async () => [{ id: 'deepseek-account', name: 'DeepSeek' }, { id: 'openai-codex', name: 'Codex' }],
      listModels: async (pid) => pid === 'deepseek-account'
        ? [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }]
        : [{ id: 'gpt-6.3-astra', name: 'GPT 6.3 Astra' }],
      resolveModelInfo: async (_pid, mid) => ({
        reasoning: {
          efforts: [{ id: 'low', name: '低' }, { id: 'medium', name: '中' }, { id: 'high', name: '高' }],
          defaultEffort: 'medium',
        },
        context: { window: 128000 },
        inputModalities: ['text', 'image'],
        id: mid,
      }),
      resolveCallConfig: async () => ({ ok: true }),
    },
    permissionPresets: {
      catalog: () => ({ presets: [{ id: 'read-only' }, { id: 'workspace-write' }, { id: 'danger-full-access' }], defaultPreset: 'workspace-write' }),
      setPreset: async ({ sessionId, preset }) => {
        const s = fakeState.sessions.get(sessionId)
        if (s) s.permissionPreset = preset
        return { currentValue: preset }
      },
    },
    planMode: {
      set: async (agent, active) => {
        const s = fakeState.sessions.get(agent.id)
        if (s) s.planMode = active
      },
    },
    agentTeams: {
      setEnabled: async (agent, enabled) => {
        const s = fakeState.sessions.get(agent.id)
        if (s) s.teamMode = enabled
      },
    },
    agentPresets: {
      config: {
        default: 'standard',
        selectedDefault: {
          get: () => fakeState.defaultPreset,
          set: (v) => { fakeState.defaultPreset = v },
        },
      },
      get defaultId() { return fakeState.defaultPreset },
      list: async () => [
        { id: 'standard' }, // 刻意不带 name/description，验证内置中文补齐
        { id: 'coder', name: '编程专家', description: '插件注入的强编码预设' },
        { id: 'my-custom', name: '自定义写作模式', description: '用户自定义预设' },
        { id: 'broken-one', name: '损坏预设', broken: 'missing plugin foo' },
      ],
      compositionInventory: async () => [
        { id: 'standard', rows: [{ id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' }, { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh' }] },
        { id: 'coder', rows: [{ id: 'coder-core', name: 'dsh-coder-preset' }] },
        { id: 'my-custom', rows: [{ id: 'writer-prompt', name: '@deepseek-ai/dsh-persona' }] },
      ],
      readDocument: async (pid) => `id: ${pid}\nplugins:\n  - name: mock-row\n`,
      presetForSession: (session) => session?.preset || fakeState.defaultPreset,
      select: async (agent, presetId) => {
        const s = fakeState.sessions.get(agent.id)
        // 模拟官方内核：已发过消息的会话抛 agent-preset/locked
        if (s && s.messages.length > 0) {
          const err = new Error('This session has already started')
          err.code = 'agent-preset/locked'
          throw err
        }
        if (s) s.preset = presetId
        return presetId
      },
      mount: async (agentCtx, presetId) => {
        const s = fakeState.sessions.get(agentCtx.sessionId)
        if (s) s.preset = presetId
        return { id: presetId }
      },
    },
    agents: {
      get: (sid) => {
        const s = fakeState.sessions.get(sid)
        if (!s) return undefined
        return {
          id: sid,
          ctx: { sessionId: sid },
          session: {
            get preset() { return s.preset },
            append(type, data) {
              fakeState.presetEvents.push({ sid, type, data })
              if (type === 'agent-preset/selected' && data?.agentPreset) s.preset = data.agentPreset
            },
          },
          model: {
            select(sel) { s.model = { ...sel } },
            current: () => s.model,
          },
        }
      },
    },
    workspaceRegistry: {
      archivedSessionIds: [],
      list: () => [...fakeState.workspaces.values()],
      get: (id) => fakeState.workspaces.get(id),
      async create(dirPath, title) {
        const canon = fs.realpathSync.native(dirPath)
        const id = `ws-dir-${fakeState.workspaces.size + 1}`
        const rec = {
          id,
          title: title || path.basename(canon),
          path: canon,
          sessionIds: [],
          async setTitle(t) { rec.title = t },
          async attachSession(sid) { if (!rec.sessionIds.includes(sid)) rec.sessionIds.unshift(sid) },
          async detachSession(sid) { rec.sessionIds = rec.sessionIds.filter((x) => x !== sid) },
        }
        fakeState.workspaces.set(id, rec)
        return rec
      },
      async delete(id) { fakeState.workspaces.delete(id) },
      async archiveSession(sid) { fakeCtx.workspaceRegistry.archivedSessionIds.push(sid) },
    },
    typertGateway: {
      pendingRemoteEvents: fakeState.pendingRemoteEvents,
      settleRemoteEvent(pending, outcome) {
        pending.settled = outcome
        fakeState.pendingRemoteEvents.delete(pending.id)
        const s = fakeState.sessions.get(pending.frame.agentId)
        if (s) {
          s.pendingInput = []
          s.seq++
          s.messages.push({ role: 'assistant', seq: s.seq, content: `[resumed-after-respond] 收到回应并已收尾` })
        }
      },
    },
    sessionController: {
      async list() { return { items: [...fakeState.sessions.keys()].map((sessionId) => ({ sessionId })) } },
      async create({ workspaceId, cwd, agentPreset }) {
        const ws = workspaceId ? fakeState.workspaces.get(workspaceId) : null
        const id = `sess-${fakeState.sessions.size + 1}`
        fakeState.sessions.set(id, {
          id,
          workspaceId: ws?.id || null,
          cwd: ws?.path || cwd,
          title: '',
          preset: agentPreset || fakeState.defaultPreset,
          model: { ...fakeState.defaultModel },
          seq: 0,
          messages: [],
          modes: [],
          pendingInput: [],
          running: false,
        })
        if (ws) ws.sessionIds.unshift(id)
        return { sessionId: id }
      },
      async rename({ sessionId, title }) {
        const s = fakeState.sessions.get(sessionId)
        if (s) s.title = title
        return { title }
      },
      async fork({ sessionId }) {
        const src = fakeState.sessions.get(sessionId)
        if (!src) throw new Error('source session missing')
        const id = `sess-fork-${fakeState.sessions.size + 1}`
        fakeState.sessions.set(id, {
          ...src,
          id,
          model: { ...src.model },
          messages: [...src.messages],
          modes: [],
          pendingInput: [],
        })
        return { sessionId: id }
      },
      async state({ sessionId }) {
        const s = fakeState.sessions.get(sessionId)
        return { cursor: s.seq, active: true, running: s.running, queue: [], pendingInput: s.pendingInput }
      },
      async prompt({ sessionId, content, mode }) {
        const s = fakeState.sessions.get(sessionId)
        s.modes.push(mode)
        const text = content?.[0]?.text || ''
        s.seq++
        s.messages.push({ role: 'user', seq: s.seq, content: text })
        if (text.includes('[NEED_QUESTION]')) {
          s.pendingInput = ['question']
          fakeState.pendingRemoteEvents.set('ev-q-1', {
            id: 'ev-q-1',
            frame: { eventId: 'ev-q-1', agentId: sessionId, event: 'user-questions/request', payload: { questions: [{ question: '用哪种格式输出？' }] } },
          })
          return { accepted: true }
        }
        if (text.includes('[NEED_APPROVAL]')) {
          s.pendingInput = ['approval']
          fakeState.pendingRemoteEvents.set('ev-a-1', {
            id: 'ev-a-1',
            frame: { eventId: 'ev-a-1', agentId: sessionId, event: 'approval/request', payload: { command: 'rm -rf dist' } },
          })
          return { accepted: true }
        }
        s.seq++
        const modelStr = `${s.model.provider}/${s.model.model}`
        s.messages.push({ role: 'assistant', seq: s.seq, content: `[${s.id}|${modelStr}|mode=${mode}] 完成: ${text}` })
        return { accepted: true }
      },
      async wait({ sessionId, afterSeq }) {
        const s = fakeState.sessions.get(sessionId)
        if (s.pendingInput.length > 0) {
          return { reason: 'input-required', state: { cursor: s.seq, running: false, pendingInput: s.pendingInput }, output: { records: [] } }
        }
        const recs = s.messages.filter((m) => m.seq > afterSeq).map((m) => ({
          event: { type: m.role === 'assistant' ? 'assistant/message' : 'user/message', seq: m.seq, data: m.role === 'assistant' ? { message: m } : m },
        }))
        return { reason: 'idle', state: { cursor: s.seq, running: false, pendingInput: [] }, output: { records: recs } }
      },
      async cancel() { return { accepted: true } },
    },
    get(k) { return this[k] || null },
  }

  const fakeContextEngine = {
    previewContext: (sid) => ({ blocks: [{ id: 'space:prompt', text: fakeState.spaceContext.spacePrompt }], totalTokens: 42, sessionId: sid }),
    saveSpaceContext: (p) => { fakeState.spaceContext = { ...fakeState.spaceContext, ...p }; return fakeState.spaceContext },
    saveSessionContext: (sid, p) => { fakeState.sessionContexts.set(sid, p); return p },
    resetOverrides: () => ({ reset: true }),
  }
  const fakeToolGate = {
    buildTriStateView: (sid) => ({ groups: [{ groupId: 'mcp:context7', l2Allowed: true }], l3: fakeState.l3BySession.get(sid) || {} }),
    setL3ForSession: (sid, l3) => { fakeState.l3BySession.set(sid, l3); return l3 },
    refreshAllAgents: () => {},
  }

  const fakePresetSwap = installPresetSwapBridge({
    ctx: fakeCtx,
    spaceHome: spAHome,
    getSpaceRecord: () => registry.get(spA.id),
    persistDefaultPreset: (presetId) => patchSpaceAppSetting({
      mainHome,
      spaceId: spA.id,
      settingId: 'agent-preset-registry',
      config: { selectedDefault: presetId },
    }),
  })

  const token = 'tok-team-test'
  fakeServer = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const route = url.pathname.replace('/dsh-isolated-workspaces', '')
    if (!verifyInternalDelegateToken(token, req.headers['x-workspace-token'])) {
      res.writeHead(403); res.end(JSON.stringify({ ok: false, error: 'bad token' })); return
    }
    const targetSpaceId = req.headers['x-test-space'] || spA.id
    const curRec = registry.get(targetSpaceId) || spA
    const out = await handleSpaceDelegateRoute({
      route,
      method: req.method,
      body,
      ctx: fakeCtx,
      policy: {
        spaceId: curRec.id,
        getSpaceRecord:()=>registry.get(curRec.id),
        mainHome,
        primaryDir: curRec.primaryDir,
        allowedModelsOf: () => curRec.models?.allowed || [],
      },
      contextEngine: fakeContextEngine,
      toolGate: fakeToolGate,
      presetSwap: fakePresetSwap,
    })
    res.writeHead(out.status || 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(out.body))
  })
  await new Promise((r) => fakeServer.listen(0, '127.0.0.1', r))
  const fakeOrigin = `http://127.0.0.1:${fakeServer.address().port}`

  const hostManager = new SpaceHostManager({ registry })
  for (const sp of [spA, spB]) {
    hostManager.instances.set(sp.id, {
      spaceId: sp.id,
      state: 'running',
      origin: fakeOrigin,
      mcpProxyToken: token,
      launchUrl: '',
      _internalCookie: 'sid=ok',
    })
  }
  hostManager.start = async (spaceId) => hostManager.getStatus(spaceId)
  hostManager.reload = async (spaceId) => hostManager.getStatus(spaceId)

  // 注册 20 工具并校验官方 JSON Schema + 常驻路由速查卡
  let realAssertObj = null
  let realAssertSup = null
  if (installInfo.installAnchor) {
    try {
      const { pathToFileURL } = await import('node:url')
      const dtPath = path.join(path.dirname(installInfo.installAnchor), 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
      if (fs.existsSync(dtPath)) {
        const mod = await import(pathToFileURL(dtPath).href)
        realAssertObj = mod.assertObjectJsonSchema
        realAssertSup = mod.assertSupportedJsonSchema
      }
    } catch {}
  }

  if (process.env.DSH_WS_REQUIRE_SCHEMA === '1') {
    assert.equal(typeof realAssertObj, 'function', '桌面验收缺少 assertObjectJsonSchema')
    assert.equal(typeof realAssertSup, 'function', '桌面验收缺少 assertSupportedJsonSchema')
  }
  console.log(`  官方 Schema 校验: ${realAssertObj && realAssertSup ? '已加载' : '未加载，仅执行离线断言'}`)
  const tools = new Map()
  const userId='session-team-orchestration-user'
  const userExec={agent:{session:{id:userId,header:{id:userId,origin:'user'}}},callId:'fixture-approval'}
  let reviewDecision='denied';const reviews=[]
  const review={request:async e=>{reviews.push(e);return reviewDecision}}
  let registeredPromptSection = null
  const mockMainCtx = {
    get: (k) => k==='approval'?review:(k === 'tools' ? mockMainCtx.tools : (k === 'systemPrompt' ? mockMainCtx.systemPrompt : null)),
    tools: {
      register(def) {
        assert.equal(def.definition, undefined, 'ToolsService.register 必须扁平结构')
        if (realAssertObj) realAssertObj(def.parameters, `${def.name}.parameters`)
        if (realAssertSup) {
          realAssertSup(def.parameters, `${def.name}.parameters`)
          realAssertSup(def.output.schema, `${def.name}.output.schema`)
        }
        tools.set(def.name, {...def,execute:(args,ctx=userExec)=>def.execute(args,ctx)})
        return () => tools.delete(def.name)
      },
    },
    systemPrompt: {
      getSectionOrder: () => 85,
      section(sec) { registeredPromptSection = sec; return () => { registeredPromptSection = null } },
    },
  }

  // Validate workspace schemas against exactly the same SDK as main tools.
  const { installWorkspaceManagementTools } = await import('../lib/workspace-tools.js')
  const workspace = installWorkspaceManagementTools({ctx:mockMainCtx,policy:{},onlineAssets:async()=>assert.fail('schema only')})
  assert.ok(tools.has('workspace_online_extensions'))
  workspace.dispose()
  assert.equal(tools.size,0)

  const orch = installMainOrchestratorTools({
    ctx: mockMainCtx,
    mainHome,
    registry,
    hostManager,
    teamBoard,
    config: { installAnchor: installInfo.installAnchor },
    collectMcpCatalog: () => ({ servers: [], tools: [] }),
    collectModels: async () => [],
    collectSkills: () => [],
  })

  console.log('=== 主界面 21 专职工具与跨空间智能体团队化 E2E 测试（Q1–Q12）===')

  await runCase('1. 22 个单职责工具全量注册 + 常驻路由速查卡动态开关', async () => {
    assert.equal(MAIN_ORCHESTRATOR_TOOLS.length, 23)
    assert.equal(tools.size, 23)
    assert(tools.has('workspaces_resources'))
    for (const n of MAIN_ORCHESTRATOR_TOOLS) assert.ok(tools.has(n), `缺少工具 ${n}`)
    assert.ok(registeredPromptSection, '应注册主界面常驻系统提示词路由速查卡')
    const cardText = registeredPromptSection.text()
    assert.match(cardText, /五级阶梯/)
    assert.match(cardText, /选模、思考强度、模式与单对话定制/)
    assert.match(cardText, /workspaces_secret_input/)

    // 在全局设置关闭速查卡 -> 立即返回空串
    teamBoard.updateGlobalSettings({ injectRoutingCard: false })
    assert.equal(registeredPromptSection.text(), '')
    teamBoard.updateGlobalSettings({ injectRoutingCard: true })
    assert.match(registeredPromptSection.text(), /Workspace Agent Team Routing Policy/)
  })

  let firstSessionId = ''
  await runCase('2. 新建对话单会话选模（严守白名单、不改空间默认）+ 续聊已有对话强保原模型不变', async () => {
    const delegate = tools.get('workspaces_delegate')

    // 2a. 尝试用白名单外模型 -> 必须拒绝
    const bad = await delegate.execute({
      spaceId: spA.id,
      prompt: '检查接口',
      model: 'forbidden-prov/x1',
    })
    assert.equal(bad.ok, false)
    assert.match(bad.error, /不在当前工作空间的模型白名单内/)

    // 2b. 用白名单内另一款模型新建对话 -> 仅作用于新会话，绝不修改空间默认模型 deepseek-flash
    const good = await delegate.execute({
      spaceId: spA.id,
      prompt: '深度审查权限模型',
      alias: '后端排查员',
      model: 'openai-codex/gpt-6.3-astra',
      cwd: projSub,
    })
    assert.equal(good.ok, true)
    const d1 = JSON.parse(good.data)
    firstSessionId = d1.sessionId
    assert.equal(d1.modelApplied.selected.model, 'gpt-6.3-astra')
    assert.equal(d1.modelApplied.appliedScope, 'session-only')
    assert.equal(fakeState.defaultModel.model, 'deepseek-flash', '单会话选模绝不得修改空间默认模型！')
    assert.match(d1.reply, /openai-codex\/gpt-6\.3-astra/)
    // 沙箱子目录 projSub 应自动在 workspaceRegistry 建区并挂接会话
    assert.ok(d1.workspaceId, '沙箱内子目录新建对话应自动创建并挂载 workspaceId')

    // 2c. 按角色别名续聊已有对话并故意传另一个 model -> 强制忽略 model、保持原模型不变并给出提示
    const cont = await delegate.execute({
      alias: '后端排查员',
      prompt: '继续补充边界测试',
      model: 'deepseek-account/deepseek-flash',
      deliveryMode: 'steer',
    })
    assert.equal(cont.ok, true)
    const d2 = JSON.parse(cont.data)
    assert.equal(d2.sessionId, firstSessionId)
    assert.ok(d2.modelIgnoredNotice, '续聊已有对话传 model 时必须提示已忽略并保持原模型')
    assert.match(d2.reply, /openai-codex\/gpt-6\.3-astra/, '已有对话模型必须保持不变')
    assert.match(d2.reply, /mode=steer/, '应支持 steer 插队引导模式')
  })

  await runCase('3. 沙箱边界策略（越界拒绝 vs 扩权）+ 空间内原生工作区管理（含删区硬确认）', async () => {
    const delegate = tools.get('workspaces_delegate')
    const inSpaceDirs = tools.get('workspaces_in_space_dirs')

    // projOut 不在 spA 沙箱内 -> 默认策略拒绝并引导 5 级决策
    const outRes = await delegate.execute({ spaceId: spA.id, prompt: '读外部仓库', cwd: projOut })
    assert.equal(outRes.ok, false)
    assert.match(outRes.error, /超出工作空间/)

    // 列出空间内工作区 + 创建 + 重命名 + 删除（confirmToken 硬确认）
    const ls = JSON.parse((await inSpaceDirs.execute({ spaceId: spA.id, action: 'list' })).data)
    assert.ok(ls.workspaces.length >= 2)
    const targetWsId = ls.workspaces[1].id
    const ren = await inSpaceDirs.execute({ spaceId: spA.id, action: 'rename', workspaceId: targetWsId, title: 'API 子模块' })
    assert.equal(ren.ok, true)

    const del1 = JSON.parse((await inSpaceDirs.execute({ spaceId: spA.id, action: 'delete', workspaceId: targetWsId })).data)
    assert.equal(del1.requiresConfirmation, true)
    assert.ok(del1.confirmToken)
    const del2 = await inSpaceDirs.execute({ spaceId: spA.id, action: 'delete', workspaceId: targetWsId, confirmToken: del1.confirmToken })
    assert.equal(del2.ok, true)
  })

  await runCase('4. 批量并行派发 + wait_any / wait_all + roster + 会话 fork', async () => {
    const delegate = tools.get('workspaces_delegate')
    const status = tools.get('workspaces_delegate_status')

    const blocks = [{ id: 'batch', text: 'batch-only' }]
    const batchRes = await delegate.execute({
      tasks: [
        { spaceId: spA.id, alias: '架构员', prompt: '并行分析架构', mode: 'async', contextBlocks: blocks },
        { spaceId: spB.id, alias: '前端员', prompt: '并行分析界面', mode: 'async' },
      ],
    })
    assert.equal(batchRes.ok, true)
    const bd = JSON.parse(batchRes.data)
    assert.equal(bd.succeeded, 2)
    assert.deepEqual(bd.results[0].contextApplied.customBlocks, blocks)
    assert.ok(!bd.results[1].contextApplied)

    const roster = JSON.parse((await status.execute({ action: 'roster' })).data)
    assert.ok(roster.roster.some((r) => r.alias === '架构员'))
    assert.ok(roster.roster.some((r) => r.alias === '前端员'))

    const wAll = JSON.parse((await status.execute({
      action: 'wait_all',
      targets: [{ alias: '架构员' }, { alias: '前端员' }],
      waitSeconds: 10,
    })).data)
    assert.equal(wAll.results.length, 2)
    assert.ok(wAll.results.every((r) => r.ok && r.reply.includes('完成')))

    const wAny = JSON.parse((await status.execute({
      action: 'wait_any',
      targets: [{ alias: '架构员' }, { alias: '前端员' }],
      waitSeconds: 10,
    })).data)
    assert.equal(wAny.first.ok, true)

    // 分叉派发并切换新分支模型
    const forked = JSON.parse((await delegate.execute({
      spaceId: spA.id,
      forkFromSessionId: firstSessionId,
      model: 'deepseek-account/deepseek-flash',
      prompt: '走轻量对比分支',
    })).data)
    assert.equal(forked.forkedFrom, firstSessionId)
    assert.notEqual(forked.sessionId, firstSessionId)
    assert.match(forked.reply, /deepseek-flash/)
  })

  await runCase('5. input-required 明细透传与分级回应（普通提问可代答；权限审批严禁静默放行）', async () => {
    const delegate = tools.get('workspaces_delegate')
    const status = tools.get('workspaces_delegate_status')

    // 5a. 普通提问：可代答
    const qRes = JSON.parse((await delegate.execute({ spaceId: spA.id, prompt: '[NEED_QUESTION] 请问输出格式' })).data)
    assert.equal(qRes.status, 'input-required')
    assert.equal(qRes.pendingInputDetails[0].kind, 'question')
    const ansRes = await status.execute({
      spaceId: spA.id,
      sessionId: qRes.sessionId,
      action: 'respond',
      eventId: 'ev-q-1',
      answer: 'Markdown 表格',
      waitSeconds: 5,
    })
    assert.equal(ansRes.ok, true)
    const ansData = JSON.parse(ansRes.data)
    assert.equal(ansData.status, 'completed', 'respond 带 waitSeconds 应自动等待收尾并返回最新助手正文')
    assert.match(ansData.reply, /resumed-after-respond/)

    // 5b. 权限审批：不传 userApproved=true 必须硬拒绝（403）
    const aRes = JSON.parse((await delegate.execute({ spaceId: spA.id, prompt: '[NEED_APPROVAL] 清理构建产物' })).data)
    assert.equal(aRes.status, 'input-required')
    assert.equal(aRes.pendingInputDetails[0].kind, 'approval')
    const blocked = await status.execute({
      spaceId: spA.id,
      sessionId: aRes.sessionId,
      action: 'respond',
      eventId: 'ev-a-1',
      response: { approved: true },
    })
    assert.equal(blocked.ok, false, '未获用户明确同意严禁放行 approval/request')
    assert.match(blocked.error, /权限审批/)

    // A model-supplied flag without a human decision must never settle the event.
    const denied=await status.execute({spaceId:spA.id,sessionId:aRes.sessionId,action:'respond',eventId:'ev-a-1',response:{approved:true},userApproved:true})
    assert.equal(denied.ok,false)
    assert.equal(reviews.at(-1)?.toolName,'workspaces_delegate_status')
    assert.equal(reviews.at(-1)?.agent===userExec.agent,true)
    assert.match(reviews.at(-1).reason,/ev-a-1/)
    reviewDecision='allowed-once'
    const approved = await status.execute({
      spaceId: spA.id,
      sessionId: aRes.sessionId,
      action: 'respond',
      eventId: 'ev-a-1',
      response: { approved: true },
      userApproved: true,
    })
    assert.equal(approved.ok, true)
    reviewDecision='denied'
  })

  await runCase('6. 共享跨空间任务板（依赖/就绪/乐观锁/归档）+ 全局与单空间策略覆写', async () => {
    const taskTool = tools.get('workspaces_team_tasks')
    const t1 = JSON.parse((await taskTool.execute({ action: 'create', subject: '步骤一：扫描接口', ownerSpaceId: spA.id, ownerAlias: '架构员' })).data).task
    const t2 = JSON.parse((await taskTool.execute({ action: 'create', subject: '步骤二：对接前端', ownerSpaceId: spB.id, blockedBy: [t1.id] })).data).task
    assert.equal(t1.ready, true)
    assert.equal(t2.ready, false, '存在未完成前置依赖时 ready 必须为 false')

    // 完成 t1 -> t2 自动变为 ready
    await taskTool.execute({ action: 'update', taskId: t1.id, status: 'completed', expectedRevision: 1, resultSummary: '扫描完毕' })
    const t2After = JSON.parse((await taskTool.execute({ action: 'get', taskId: t2.id })).data).task
    assert.equal(t2After.ready, true)

    const arch = JSON.parse((await taskTool.execute({ action: 'archive_completed' })).data)
    assert.equal(arch.archivedCount, 1)

    // 单空间策略关闭远程委托 -> delegate 立即受控拦截
    await taskTool.execute({ action: 'settings_update_space', spaceId: spB.id, spaceSettings: { mode: 'custom', allowDelegation: false } })
    const blockedDel = await tools.get('workspaces_delegate').execute({ spaceId: spB.id, prompt: '被禁用的委托' })
    assert.equal(blockedDel.ok, false)
    assert.match(blockedDel.error, /已关闭远程委托/)
    // 切回跟随全局 -> 恢复可用
    await taskTool.execute({ action: 'settings_update_space', spaceId: spB.id, spaceSettings: { mode: 'inherit' } })
    assert.equal(teamBoard.resolveEffectiveSettings(spB.id).source, 'global')
  })

  await runCase('7. 人类全能力补齐工具（快照/上下文/门控/台账/轻量工具/App设置与可同步插件预览）', async () => {
    // 7a. 上下文预览与空间/单对话保存
    const ctxTool = tools.get('workspaces_context')
    assert.equal((await ctxTool.execute({ spaceId: spA.id, action: 'save_space', spacePrompt: '严守代码规范' })).ok, true)
    const prev = JSON.parse((await ctxTool.execute({ spaceId: spA.id, action: 'preview', sessionId: firstSessionId })).data)
    assert.equal(prev.blocks[0].text, '严守代码规范')

    // 7b. 工具门控 L3
    const gateTool = tools.get('workspaces_tool_gate')
    assert.equal((await gateTool.execute({ spaceId: spA.id, action: 'set_l3', sessionId: firstSessionId, l3: { 'mcp:context7': false } })).ok, true)
    const tri = JSON.parse((await gateTool.execute({ spaceId: spA.id, action: 'tristate', sessionId: firstSessionId })).data)
    assert.equal(tri.l3['mcp:context7'], false)

    // 7c. Neither a direct AI call nor a legacy protocol option can stand in for the external ledger plugin.
    const ledgerTool = tools.get('workspaces_ledger')
    const priorLedger=registry.get(spA.id).ledger, priorFiles=fs.readdirSync(projA).sort()
    for(const action of ['configure','init']){
      const blocked=await ledgerTool.execute({spaceId:spA.id,action,protocol:'v4'})
      assert.equal(blocked.ok,false)
      assert.match(blocked.error,/台账由外置插件|external ledger plugin/i)
      assert.deepEqual(registry.get(spA.id).ledger,priorLedger)
      assert.deepEqual(fs.readdirSync(projA).sort(),priorFiles)
    }

    // 7d. 轻量 JS 工具库 CRUD + 主界面开关
    const ltTool = tools.get('workspaces_local_tools')
    const saveLt = await ltTool.execute({
      action: 'save',
      name: 'hello_team',
      code: 'export default { name: "hello_team", description: "hi", parameters: { type: "object", properties: {} }, async execute() { return { ok: true, text: "hi" } } }\n',
    })
    assert.equal(saveLt.ok, true)
    assert.equal((await ltTool.execute({ action: 'set_main_enabled', enabledNames: ['hello_team'] })).ok, true)
    assert.equal((await ltTool.execute({ action: 'delete', name: 'hello_team' })).ok, true)

    // 7e. App 设置目标名单 + 可同步插件配置预览
    const appTool = tools.get('workspaces_app_settings')
    assert.equal((await appTool.execute({ action: 'set_sync_targets', spaceIds: [spA.id] })).ok, true)
    const syncable = JSON.parse((await appTool.execute({ action: 'list_syncable_plugins', spaceId: spA.id })).data)
    assert.ok(syncable.items.some((x) => x.id === 'demo-plug-x' && x.hasCordisConfig))

    // 7f. 快照列出与回滚 + 会话重命名
    generateSpaceProfile({ space: spA, mainHome, createSnapshot: true })
    const snaps = JSON.parse((await tools.get('workspaces_snapshots').execute({ spaceId: spA.id, action: 'list' })).data)
    assert.ok(snaps.snapshots.length >= 1)
    assert.equal((await tools.get('workspaces_snapshots').execute({ spaceId: spA.id, action: 'rollback', snapshotId: snaps.snapshots[0].snapshotId })).ok, true)
    assert.equal((await tools.get('workspaces_sessions').execute({ spaceId: spA.id, action: 'rename', sessionId: firstSessionId, title: '新标题' })).ok, true)
  })

  await runCase('8. 回归修复：内置组名大小写对齐 + 思考强度独立选配/校验 + 权限/计划/团队模式 + 空间App设置与凭据写入', async () => {
    // 8a. 大小写内置工具名精准归组（修复 lead 实测问题 #1）
    assert.equal(groupIdOfTool('Read'), 'builtin:filesystem')
    assert.equal(groupIdOfTool('Edit'), 'builtin:filesystem')
    assert.equal(groupIdOfTool('PowerShell'), 'builtin:shell')
    assert.equal(groupIdOfTool('Subagent'), 'builtin:subagent')
    assert.equal(groupIdOfTool('Skill'), 'builtin:skills')
    assert.equal(groupIdOfTool('ledger_write'), 'plugin:dsh-ledger-memory')
    assert.equal(groupIdOfTool('workspace_inspect'), 'plugin:dsh-isolated-workspaces')
    assert.equal(groupIdOfTool('workspace_online_extensions'), 'plugin:dsh-isolated-workspaces')

    // 8b. 查询目标空间实时能力清单（含每个模型支持的思考强度档位、权限预设与 Agent 预设）
    const sessTool = tools.get('workspaces_sessions')
    const caps = JSON.parse((await sessTool.execute({ spaceId: spA.id, action: 'capabilities' })).data)
    assert.ok(caps.models.length >= 2)
    assert.deepEqual(caps.models[0].reasoningEfforts.map((e) => e.id), ['low', 'medium', 'high'])
    assert.equal(caps.supportsPlanMode, true)
    assert.equal(caps.supportsAgentTeams, true)
    assert.ok(caps.agentPresets.some((p) => p.id === 'coder'))

    // 8c. 新建委托对话仅传 reasoningEffort（不改 model）+ 传无效档位校验 + 权限/计划/团队模式生效
    const delegate = tools.get('workspaces_delegate')
    const badEff = await delegate.execute({ spaceId: spA.id, prompt: '测非法档位', reasoningEffort: 'ultra' })
    assert.equal(badEff.ok, false)
    assert.match(badEff.error, /不支持思考强度.*low、medium、high/)

    const effOnly = JSON.parse((await delegate.execute({
      spaceId: spA.id,
      prompt: '深度思考分析',
      reasoningEffort: 'high',
      permissionPreset: 'danger-full-access',
      planMode: true,
      teamMode: true,
    })).data)
    assert.equal(effOnly.modelApplied.selected.model, 'deepseek-flash')
    assert.equal(effOnly.modelApplied.selected.reasoningEffort, 'high')
    assert.equal(effOnly.controlsApplied.permissionPreset, 'danger-full-access')
    assert.equal(effOnly.controlsApplied.planMode, true)
    assert.equal(effOnly.controlsApplied.teamMode, true)

    // 8d. configure 调整已有会话的思考强度（保持原模型不变）与权限预设
    const cfgRes = JSON.parse((await sessTool.execute({
      spaceId: spA.id,
      action: 'configure',
      sessionId: effOnly.sessionId,
      reasoningEffort: 'low',
      permissionPreset: 'read-only',
    })).data)
    assert.equal(cfgRes.modelApplied.selected.model, 'deepseek-flash')
    assert.equal(cfgRes.modelApplied.selected.reasoningEffort, 'low')
    assert.equal(cfgRes.controlsApplied.permissionPreset, 'read-only')

    // 8e. 直接读写空间官方 App 设置（permission.defaultPreset 联动托管块）+ 空间私有凭据写入不碰主凭据
    const appTool = tools.get('workspaces_app_settings')
    const patched = JSON.parse((await appTool.execute({
      spaceId: spA.id,
      action: 'patch_space_setting',
      settingId: 'permission',
      settingConfig: { defaultPreset: 'danger-full-access' },
    })).data)
    assert.equal(patched.permissionDefaults.sandbox, 'danger-full-access')
    const readApp = JSON.parse((await appTool.execute({ spaceId: spA.id, action: 'read_space_settings' })).data)
    assert.ok(readApp.entries.some((e) => e.id === 'permission' && e.config.defaultPreset === 'danger-full-access'))

    const setCred = await appTool.execute({
      spaceId: spA.id,
      action: 'set_space_credential',
      credentialKey: 'OPENAI_API_KEY',
      credentialValue: 'fixture-local-secret',
    })
    assert.equal(setCred.ok, true)
    assert.ok(!setCred.text.includes('fixture-local-secret'), '返回值严禁回显明文密钥')
    const credStat = JSON.parse((await appTool.execute({ spaceId: spA.id, action: 'credentials_status' })).data)
    assert.ok(credStat.summary.localRefKeys.includes('OPENAI_API_KEY'))
    assert.ok(!fs.readFileSync(path.join(mainHome, '.credentials.yaml'), 'utf8').includes('OPENAI_API_KEY'), '主界面凭据严禁被污染')
  })

  await runCase('9. 内置预设切换器融合（内置/插件/自定义全来源、说明详情、已聊会话热切、修改默认模式、外置检测与4级冷读）', async () => {
    const sessTool = tools.get('workspaces_sessions')
    const delegate = tools.get('workspaces_delegate')

    // 9a. capabilities 返回全来源预设、自动补齐内置中文说明、含 defaultAgentPreset 与 presetSwapMode
    const caps = JSON.parse((await sessTool.execute({ spaceId: spA.id, action: 'capabilities' })).data)
    assert.equal(caps.defaultAgentPreset, 'standard')
    assert.equal(caps.presetSwapMode, 'builtin-fallback')
    const std = caps.agentPresets.find((p) => p.id === 'standard')
    const cod = caps.agentPresets.find((p) => p.id === 'coder')
    const cus = caps.agentPresets.find((p) => p.id === 'my-custom')
    assert.equal(std.name, '标准模式')
    assert.ok(std.description.length > 10)
    assert.equal(std.sourceKind, 'builtin')
    assert.equal(std.isDefault, true)
    assert.equal(cod.sourceKind, 'plugin')
    assert.equal(cus.sourceKind, 'custom')

    // 9b. 查看单模式完整详情（插件构成 + YAML 文档）
    const det = JSON.parse((await sessTool.execute({ spaceId: spA.id, action: 'preset_detail', agentPreset: 'coder' })).data)
    assert.equal(det.preset.id, 'coder')
    assert.ok(det.preset.plugins.includes('dsh-coder-preset'))
    assert.match(det.preset.document, /id: coder/)

    // 9c. 修改空间默认模式（热更新 selectedDefault + 持久化落盘到 cordis.patch.yml）
    const setDef = JSON.parse((await sessTool.execute({ spaceId: spA.id, action: 'set_default_preset', agentPreset: 'my-custom' })).data)
    assert.equal(setDef.defaultId, 'my-custom')
    assert.equal(setDef.liveApplied, true)
    assert.equal(setDef.persisted, true)
    assert.equal(fakeState.defaultPreset, 'my-custom')
    // 禁止把 broken 预设设为默认
    const badDef = await sessTool.execute({ spaceId: spA.id, action: 'set_default_preset', agentPreset: 'broken-one' })
    assert.equal(badDef.ok, false)

    // 9d. 对已聊过会话执行模式热切（越过官方 agent-preset/locked，走 mount + append + emit('tools/change')）
    const prevToolsEmits = fakeState.toolsChangeEmits
    const swapRes = JSON.parse((await sessTool.execute({
      spaceId: spA.id,
      action: 'configure',
      sessionId: firstSessionId,
      agentPreset: 'coder',
    })).data)
    assert.equal(swapRes.presetApplied.ok, true)
    assert.equal(swapRes.presetApplied.mode, 'live-swap')
    assert.equal(swapRes.presetApplied.current, 'coder')
    assert.ok(fakeState.toolsChangeEmits > prevToolsEmits, '热切后必须 emit tools/change 刷新工具表')
    assert.ok(fakeState.presetEvents.some((e) => e.sid === firstSessionId && e.type === 'agent-preset/selected' && e.data.agentPreset === 'coder'))

    // 9e. 续聊 delegate 同时热切模式 + 首轮前注入单对话工具与提示词
    const runWithAll = JSON.parse((await delegate.execute({
      spaceId: spA.id,
      prompt: '首轮定制测试',
      agentPreset: 'standard',
      disabledToolGroups: ['builtin:shell'],
      disabledTools: ['WebSearch'],
      sessionPrompt: '只输出 JSON 摘要',
      contextOverrides: { 'ledger:active': { disabled: true } },
    })).data)
    assert.equal(runWithAll.presetApplied.current, 'standard')
    assert.deepEqual(runWithAll.toolGateApplied.hiddenGroups, ['builtin:shell'])
    assert.deepEqual(runWithAll.toolGateApplied.hiddenTools, ['WebSearch'])
    assert.equal(runWithAll.contextApplied.sessionPrompt, '只输出 JSON 摘要')

    // 9f. 检测外部 dsh-agent-preset-swap 时自动切为 external-plugin；4 级冷读不让 header 压过 projcache
    const projCacheDir = path.join(spAHome, 'storages', 'session_projcache', 'sessions')
    ensureDir(projCacheDir)
    writeJsonAtomic(path.join(projCacheDir, 'sess-cold-1.json'), {
      record: { rows: { agentPreset: { val: 'my-custom' } } },
    })
    const extSwap = installPresetSwapBridge({
      ctx: {
        agentPresets: fakeCtx.agentPresets,
        loader: { entries: () => [{ options: { name: 'dsh-agent-preset-swap' } }] },
        sessionPersistence: { stat: async () => ({ header: { agentPreset: 'standard' } }) },
        get(k) { return this[k] || null },
      },
      spaceHome: spAHome,
      getSpaceRecord: () => ({ ...spA, plugins: ['dsh-agent-preset-swap'] }),
    })
    assert.equal(extSwap.externalSwapDetected, true)
    assert.equal(extSwap.engineMode, 'external-plugin')
    const coldState = await extSwap.readSessionPresetState('sess-cold-1')
    assert.equal(coldState.current, 'my-custom', '冷读必须优先取 projcache，禁止被 header 初值覆盖')
    assert.equal(coldState.source, 'projcache-file')
  })

  await runCase('批量派发与单条派发参数一致，configure 可写入和清空上下文块', async () => {
    const props = tools.get('workspaces_delegate').parameters.properties
    assert.deepEqual(Object.keys(props.tasks.items.properties).sort(), Object.keys(props).filter(k => k !== 'tasks').sort())
    const sessions = tools.get('workspaces_sessions')
    assert.ok(sessions.parameters.properties.contextBlocks)
    for (const contextBlocks of [[{ id: 'qa', text: 'test' }], []]) {
      const res = await sessions.execute({ action: 'configure', spaceId: spA.id, sessionId: firstSessionId, contextBlocks })
      assert.deepEqual(JSON.parse(res.data).contextApplied.customBlocks, contextBlocks)
    }
  })

  await runCase('超过 500 项不淘汰活跃任务或被引用的归档记录，显式归档筛选可用', async () => {
    const store = new TeamBoardStore(path.join(tmpRoot, 'large-board'))
    const tasks = Array.from({ length: 503 }, (_, i) => ({ id: String(i), subject: `job ${i}`, status: 'archived' }))
    Object.assign(tasks[0], { status: 'pending', blockedBy: ['1'] })
    store.save({ tasks })
    assert.equal(store.getTask('0')?.ready, true)
    assert.equal(store.listTasks().length, 1)
    assert.ok(store.listTasks({ status: 'archived' }).some(t => t.id === '1'))
    assert.equal(store.getTask('2'), null)
  })

  await runCase('任务板拒绝未知依赖和循环，失败不改版本，历史缺失依赖不可就绪', async () => {
    const a = teamBoard.createTask({ subject: 'A' })
    const b = teamBoard.createTask({ subject: 'B', blockedBy: [a.id] })
    const c = teamBoard.createTask({ subject: 'C', blockedBy: [b.id] })
    assert.equal(teamBoard._decorateTasks([b])[0].ready, false)
    assert.throws(() => teamBoard.createTask({ subject: 'D', blockedBy: ['missing'] }), /依赖/)
    for (const dep of [a.id, c.id, 'missing']) assert.throws(() => teamBoard.updateTask(a.id, { blockedBy: [dep] }), /依赖/)
    assert.equal(teamBoard.getTask(a.id).revision, a.revision)
    teamBoard.updateTask(a.id, { status: 'completed' })
    teamBoard.archiveCompletedTasks()
    assert.equal(teamBoard.getTask(b.id).ready, true)
    assert.equal(teamBoard.getTask(c.id).ready, false)
  })

  await runCase('10. 真实引擎回归：单对话 L3 工具门控（双格式+外置门控共存生效）+ 单对话提示词/块真正注入 system-prompt', async () => {
    // 10a. 真实 installToolGateBridge：即使空间装了外置 dsh-int-tool-visibility-gate，单对话 L3 禁用仍走 restrict 生效
    const restrictedLog = []
    let registeredAgentCb = null
    const mockToolCtx = {
      tools: { names: () => ['Read', 'Write', 'PowerShell', 'mcp__context7__query', 'workspace_inspect'] },
      on(ev, fn) { if (ev === 'agent/created') registeredAgentCb = fn; return () => {} },
      get(k) { return this[k] || null },
    }
    const gate = installToolGateBridge({
      ctx: mockToolCtx,
      mainHome,
      spaceHome: spAHome,
      getSpaceRecord: () => ({
        ...spA,
        plugins: ['dsh-int-tool-visibility-gate'], // 故意启用外置门控！
        allowedGroups: ['builtin:filesystem', 'builtin:shell', 'mcp:context7'],
      }),
    })
    assert.equal(gate.externalGateDetected, true)
    const mockAgent = {
      status: 'idle',
      session: { header: { id: 'sess-gate-real' } },
      ctx: {
        tools: {
          restrict(rule) {
            restrictedLog.push(rule.deny)
            return () => {}
          },
        },
      },
    }
    registeredAgentCb(mockAgent)
    // 支持布尔映射语法（修复 Bug #1）+ 外置存在时依然生效（修复 Bug #2）
    const savedL3 = gate.setL3ForSession('sess-gate-real', { 'mcp:context7': false, 'tool:PowerShell': false })
    assert.ok(savedL3.hiddenGroups.includes('mcp:context7'))
    assert.ok(savedL3.hiddenTools.includes('PowerShell'))
    const lastDeny = restrictedLog[restrictedLog.length - 1] || []
    assert.ok(lastDeny.includes('mcp__context7__query'), '外置门控共存下，单对话 L3 禁用的 MCP 组仍须走 restrict 生效')
    assert.ok(lastDeny.includes('PowerShell'), '外置门控共存下，单对话 L3 禁用的单工具仍须走 restrict 生效')
    assert.ok(!lastDeny.includes('Read'), '未禁用的工具应保持放行')
    // 支持传 true 恢复启用
    gate.setL3ForSession('sess-gate-real', { 'mcp:context7': true })
    assert.ok(!gate.getL3ForSession('sess-gate-real').hiddenGroups.includes('mcp:context7'))
    const sid = 'sess-gate-real'
    gate.setL3ForSession(sid, { lazyGroups: ['mcp:other'], lazyTools: ['Read'] })
    const edited = gate.setL3ForSession(sid, { disabledTools: ['PowerShell', 'powershell'] })
    assert.deepEqual(edited.lazyGroups, ['mcp:other'])
    assert.deepEqual(edited.lazyTools, ['Read'])
    assert.deepEqual(edited.hiddenTools, ['PowerShell'])
    assert.deepEqual(gate.setL3ForSession(sid, { 'tool:POWERSHELL': true }).hiddenTools, [])
    assert.deepEqual(gate.setL3ForSession(sid, { reset: true }).lazyTools, [])
    gate.dispose()

    // 10b. 真实 installContextEngine：saveSessionContext 正式接收 sessionPrompt 与 extraBlocks 并注入 system-prompt/assemble
    const realCtxEng = installContextEngine({
      ctx: { on: () => () => {}, get: () => null },
      spaceHome: spAHome,
      primaryDir: projA,
      extraDirs: [],
      getSpaceRecord: () => registry.get(spA.id),
      updateSpaceRecord: (p) => registry.update(spA.id, p),
    })
    realCtxEng.saveSessionContext('sess-ctx-real', {
      sessionPrompt: '本会话必须使用英文回答',
      extraBlocks: [{ title: '验收清单', text: '检查所有边界用例' }],
      sourceOverrides: { 'workspace:directories': { disabled: true } },
    })
    const assembled = await realCtxEng.handleSystemPromptAssemble(
      { sections: [], contexts: [] },
      { agent: { session: { header: { id: 'sess-ctx-real' } } } },
    )
    const spBlk = assembled.contexts.find((c) => c.name === 'dsh-workspaces:session-prompt')
    const extraBlk = assembled.contexts.find((c) => c.name.startsWith('dsh-workspaces:session-block:'))
    assert.equal(spBlk?.text, '本会话必须使用英文回答', 'sessionPrompt 必须真正注入 system-prompt')
    assert.equal(extraBlk?.text, '检查所有边界用例', 'extraBlocks 必须规范化合入 customBlocks 并真正注入')
    assert.ok(!assembled.contexts.some((c) => c.name === 'dsh-workspaces:directories'), 'sourceOverrides 禁用应生效')
    const preview = realCtxEng.previewContext('sess-ctx-real')
    assert.ok(preview.blocks.some((b) => b.sourceId === 'workspace:session-prompt' && b.effectiveText.includes('英文')))
    realCtxEng.dispose()
  })

  await runCase('11. 两个模板入口均须先预览再提交，只变更资源；共享 MCP 断链兜底展示', async () => {
    const tplTool = tools.get('workspaces_templates')
    const updTool = tools.get('workspaces_update')

    // 11a. 创建一个隔离模式模板（含特定插件/工具组/模型/系统指令）
    const saveTpl = await tplTool.execute({
      action: 'create_standalone',
      name: '全能研究模板',
      description: '测试现有空间仅增量接入',
      template: {
        isolationMode: 'isolated',
        plugins: ['demo-plug-x'],
        allowedGroups: ['builtin:core', 'builtin:filesystem', 'mcp:context7', 'mcp:playwright'],
        models: { allowed: ['deepseek-account/deepseek-flash'], defaultModel: 'deepseek-account/deepseek-flash' },
        context: { spacePrompt: '来自模板的统一研究规范', mandatoryBlocks: [], sourceOverrides: {} },
        keepAlive: true,
      },
    })
    assert.equal(saveTpl.ok, true)

    // 11b. The old update shortcut now returns the same read-only delta first.
    const before=registry.get(spB.id)
    const incremental=async(tool,request)=>{
      const prior=registry.get(spB.id)
      const first=await tool.execute(request)
      assert.equal(first.ok,true,first.error)
      const preview=JSON.parse(first.data)
      assert.equal(preview.preview,true);assert.ok(preview.previewToken)
      assert.deepEqual(registry.get(spB.id),prior,'预览不改注册表')
      const committed=await tool.execute({...request,previewToken:preview.previewToken})
      assert.equal(committed.ok,true,committed.error)
      const data=JSON.parse(committed.data),result=tool===updTool?data.templateApplied:data
      assert.equal(result.preview,false);assert.equal(result.modeMigrated,false)
      assert.equal(result.appSettingsApplied,false)
      assert.equal((await tool.execute({...request,previewToken:preview.previewToken})).ok,false)
      return {preview,result,space:registry.get(spB.id)}
    }
    const ovRes=await incremental(updTool,{spaceId:spB.id,applyTemplateName:'全能研究模板'})
    assert.ok(ovRes.preview.added.some(r=>r.id==='main:plugin:demo-plug-x'))
    assert.ok(ovRes.preview.skipped.some(r=>r.id==='main:mcp:playwright'))
    assert.ok(ovRes.space.plugins.includes('demo-plug-x'))
    for(const key of ['primaryDir','name','isolationMode','keepAlive','context','allowedGroups','instancePolicy'])assert.deepEqual(ovRes.space[key],before[key],key)
    const edited=await updTool.execute({spaceId:spB.id,addGroups:['mcp:github']})
    assert.equal(edited.ok,true,edited.error)
    assert.ok(registry.get(spB.id).allowedGroups.includes('mcp:github'))

    // 11c. The second template omits the newly attached plugin. Omission is not removal.
    await tplTool.execute({
      action: 'create_standalone',
      name: '轻量普通模板',
      template: {
        isolationMode: 'normal',
        plugins: [],
        allowedGroups: ['builtin:core', 'mcp:playwright'],
        keepAlive: false,
      },
    })
    const backRes=await incremental(tplTool,{action:'apply_to_space',name:'轻量普通模板',spaceId:spB.id})
    assert.equal(backRes.space.isolationMode,before.isolationMode)
    assert.equal(backRes.space.keepAlive,before.keepAlive)
    assert.equal(backRes.space.primaryDir,before.primaryDir)
    assert.ok(backRes.preview.kept.some(r=>r.id==='main:plugin:demo-plug-x'))
    assert.ok(backRes.space.plugins.includes('demo-plug-x'))
    assert.ok(backRes.space.allowedGroups.includes('mcp:github'))
    assert.deepEqual(backRes.result.removedPlugins,[])

    // 11d. 共享 MCP 代理断链（getMcpCatalog 返回空）时，toolGate.buildTriStateView 仍兜底展示主界面配置与已选 MCP
    const gateFallback = installToolGateBridge({
      ctx: { tools: { names: () => ['Read', 'PowerShell', 'workspace_inspect'] }, on: () => () => {}, get: () => null },
      mainHome,
      spaceHome: spAHome,
      getSpaceRecord: () => ({ ...spA, isolationMode: 'normal', allowedGroups: ['builtin:core', 'mcp:playwright'] }),
      getMcpCatalog: () => ({ servers: [], tools: [] }),
      getFallbackConfiguredMcps: () => [
        { server: 'playwright', groupId: 'mcp:playwright', mainDisabled: false },
        { server: 'context7', groupId: 'mcp:context7', mainDisabled: false },
      ],
    })
    const tri = gateFallback.buildTriStateView('')
    assert.equal(tri.proxyCatalogReady, false)
    const pw = tri.groups.find((g) => g.groupId === 'mcp:playwright')
    const c7 = tri.groups.find((g) => g.groupId === 'mcp:context7')
    assert.ok(pw && pw.kind === 'mcp' && pw.l2Allowed === true, '即使共享池断链也必须兜底显示已勾 MCP')
    assert.ok(c7 && c7.kind === 'mcp' && c7.l2Allowed === false, '即使共享池断链也必须兜底显示主界面其余已配置 MCP')
    gateFallback.dispose()
  })

  await runCase('12. 空间官方「设置→模型」新增/编辑/删除提供商自动归属专属并自动加入白名单 + 重载零丢失', async () => {
    const patchPath = path.join(spAHome, 'profiles', 'web', 'cordis.patch.yml')
    const beforePatch = fs.readFileSync(patchPath, 'utf8')
    // 模拟用户在空间官方「设置 → 模型」添加了「硅基流动」(siliconflow)
    const injectedOfficialBlock = `\n- id: llm-pi-ai\n  config:\n    providers:\n      siliconflow:\n        displayName: 硅基流动\n        apiKeyEnv: SILICONFLOW_API_KEY\n        api: openai-completions\n        baseURL: https://api.siliconflow.cn/v1\n        models:\n          - id: deepseek-ai/DeepSeek-V4.1-Flash\n            name: DeepSeek V4.1 Flash\n`
    writeFileAtomic(patchPath, beforePatch + injectedOfficialBlock)

    const readBack = readSpacePiAiProviders(spAHome)
    assert.equal(readBack.hasEntry, true)
    assert.ok(readBack.providers.siliconflow, '应解析出官方设置写入的 siliconflow（且不被 !!js 标签打断）')

    const sync1 = computeSyncedOfficialSpaceModels({
      mainHome,
      spaceHome: spAHome,
      space: registry.get(spA.id),
    })
    assert.equal(sync1.changed, true)
    assert.deepEqual(sync1.addedProviders, ['siliconflow'])
    assert.ok(sync1.nextModels.spaceCustomProviders.includes('siliconflow'), '应自动归入 spaceCustomProviders')
    assert.ok(sync1.nextModels.customProviders.some((p) => p.id === 'siliconflow' && p.displayName === '硅基流动'))
    assert.ok(sync1.nextModels.allowed.includes('siliconflow/deepseek-ai/DeepSeek-V4.1-Flash'), '应自动勾选进空间模型白名单')

    // 重载重新生成配置时绝不覆盖丢失 siliconflow，并同步回传 officialProvidersSynced
    const gen1 = generateSpaceProfile({ space: registry.get(spA.id), mainHome, createSnapshot: false })
    assert.equal(gen1.officialProvidersSynced?.changed, true)
    const afterRegen = readSpacePiAiProviders(spAHome)
    assert.ok(afterRegen.providers.siliconflow, '重新生成 cordis.patch.yml 后必须保留官方设置新增的 siliconflow')

    // 落盘后模拟用户在官方设置中删除 siliconflow -> 应同步移出专属列表与白名单
    registry.update(spA.id, { models: sync1.nextModels })
    const syncDel = computeSyncedOfficialSpaceModels({
      mainHome,
      spaceHome: spAHome,
      space: registry.get(spA.id),
      liveProviders: {},
    })
    assert.equal(syncDel.changed, true)
    assert.deepEqual(syncDel.removedProviders, ['siliconflow'])
    assert.ok(!syncDel.nextModels.spaceCustomProviders.includes('siliconflow'))
    assert.ok(!syncDel.nextModels.allowed.some((k) => k.startsWith('siliconflow/')))
  })

  orch.dispose()
  console.log(`\n结果: ${passed} 通过, ${failed} 失败`)
  if (failed > 0) process.exitCode = 1
} finally {
  if (fakeServer) await new Promise((r) => fakeServer.close(r))
  safeRemoveDir(tmpRoot)
}
