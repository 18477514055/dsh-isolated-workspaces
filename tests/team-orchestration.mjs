/**
 * 主界面 20 专职工具、跨空间智能体团队化协作与全局/单空间策略专项 E2E 测试（Q1–Q12）。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { ensureDir, writeFileAtomic, writeJsonAtomic } from '../lib/fs-utils.js'
import { generateSpaceProfile } from '../lib/generator.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { MAIN_ORCHESTRATOR_TOOLS, installMainOrchestratorTools } from '../lib/main-orchestrator-tools.js'
import { resolveDshInstall, resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { handleSpaceDelegateRoute, verifyInternalDelegateToken } from '../lib/space-delegate.js'
import { TeamBoardStore } from '../lib/team-board.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dshws-team-orch-'))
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

  // 构造仿真空间 Host（真实走 HTTP + handleSpaceDelegateRoute，覆盖选模/workspaceRegistry/steer/fork/pendingInput/respond/context/toolGate）
  const fakeState = {
    defaultModel: { provider: 'deepseek-account', model: 'deepseek-flash' },
    sessions: new Map(),
    workspaces: new Map([['ws-dir-1', { id: 'ws-dir-1', title: 'proj-a', path: fs.realpathSync.native(projA), sessionIds: [] }]]),
    pendingRemoteEvents: new Map(),
    spaceContext: { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} },
    sessionContexts: new Map(),
    l3BySession: new Map(),
  }

  const fakeCtx = {
    agentDefaultModel: {
      currentSelection: () => ({ ...fakeState.defaultModel }),
      saveSelection: async (sel) => { fakeState.defaultModel = { ...sel } },
    },
    llm: {
      resolveCallConfig: async () => ({ ok: true }),
    },
    agents: {
      get: (sid) => {
        const s = fakeState.sessions.get(sid)
        if (!s) return undefined
        return {
          id: sid,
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
        if (s) s.pendingInput = []
      },
    },
    sessionController: {
      async list() { return { items: [...fakeState.sessions.keys()].map((sessionId) => ({ sessionId })) } },
      async create({ workspaceId, cwd }) {
        const ws = workspaceId ? fakeState.workspaces.get(workspaceId) : null
        const id = `sess-${fakeState.sessions.size + 1}`
        fakeState.sessions.set(id, {
          id,
          workspaceId: ws?.id || null,
          cwd: ws?.path || cwd,
          title: '',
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
        mainHome,
        primaryDir: curRec.primaryDir,
        allowedModelsOf: () => curRec.models?.allowed || [],
      },
      contextEngine: fakeContextEngine,
      toolGate: fakeToolGate,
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

  const tools = new Map()
  let registeredPromptSection = null
  const mockMainCtx = {
    get: (k) => (k === 'tools' ? mockMainCtx.tools : (k === 'systemPrompt' ? mockMainCtx.systemPrompt : null)),
    tools: {
      register(def) {
        assert.equal(def.definition, undefined, 'ToolsService.register 必须扁平结构')
        if (realAssertObj) realAssertObj(def.parameters, `${def.name}.parameters`)
        if (realAssertSup) {
          realAssertSup(def.parameters, `${def.name}.parameters`)
          realAssertSup(def.output.schema, `${def.name}.output.schema`)
        }
        tools.set(def.name, def)
        return () => tools.delete(def.name)
      },
    },
    systemPrompt: {
      getSectionOrder: () => 85,
      section(sec) { registeredPromptSection = sec; return () => { registeredPromptSection = null } },
    },
  }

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

  console.log('=== 主界面 20 专职工具与跨空间智能体团队化 E2E 测试（Q1–Q12）===')

  await runCase('1. 20 个单职责专职工具全量注册通过官方 JSON Schema 校验 + 常驻路由速查卡动态开关', async () => {
    assert.equal(MAIN_ORCHESTRATOR_TOOLS.length, 20)
    assert.equal(tools.size, 20)
    for (const n of MAIN_ORCHESTRATOR_TOOLS) assert.ok(tools.has(n), `缺少工具 ${n}`)
    assert.ok(registeredPromptSection, '应注册主界面常驻系统提示词路由速查卡')
    const cardText = registeredPromptSection.text()
    assert.match(cardText, /五级阶梯/)
    assert.match(cardText, /选模铁律/)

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

    const batchRes = await delegate.execute({
      tasks: [
        { spaceId: spA.id, alias: '架构员', prompt: '并行分析架构', mode: 'async' },
        { spaceId: spB.id, alias: '前端员', prompt: '并行分析界面', mode: 'async' },
      ],
    })
    assert.equal(batchRes.ok, true)
    const bd = JSON.parse(batchRes.data)
    assert.equal(bd.succeeded, 2)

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
    })
    assert.equal(ansRes.ok, true)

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

    // 用户确认后带 userApproved: true 放行成功
    const approved = await status.execute({
      spaceId: spA.id,
      sessionId: aRes.sessionId,
      action: 'respond',
      eventId: 'ev-a-1',
      response: { approved: true },
      userApproved: true,
    })
    assert.equal(approved.ok, true)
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

    // 7c. 台账配置与初始化
    const ledgerTool = tools.get('workspaces_ledger')
    assert.equal((await ledgerTool.execute({ spaceId: spA.id, action: 'configure', protocol: 'v4' })).ok, true)
    assert.equal((await ledgerTool.execute({ spaceId: spA.id, action: 'init', protocol: 'v4' })).ok, true)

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

  orch.dispose()
  console.log(`\n结果: ${passed} 通过, ${failed} 失败`)
  if (failed > 0) process.exitCode = 1
} finally {
  if (fakeServer) await new Promise((r) => fakeServer.close(r))
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch {}
}
