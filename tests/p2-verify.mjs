/**
 * P2 端到端实测验收脚本：
 * 1. 主 Host 共享 MCP 进程池代理服务端 + 空间代理客户端（真 HTTP 转发 + 多模态 base64 透传 + 非法令牌 401 + L2 越权 403 硬拒 + 三态置灰）；
 * 2. 工具三层门控双轨融合（L2 空间天花板 + 内置 L3 对话开关 + running 期间收紧自动排队至 step/end 刷新 + 放宽立即刷新）；
 * 3. 模型白名单 6 层全链路防线（listModels 动态过滤 + 中途踢出当前模型自动回退 + llm/stream 兜底拦截子代理/compaction/session-title 越权）；
 * 4. Skills 白名单热过滤（snapshot/list/get 过滤 + workspace/changed 触发 skills/change）。
 */

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { safeRemoveDir } from '../lib/fs-utils.js'
import { createMcpProxyClient } from '../lib/mcp-proxy-client.js'
import { mountMcpProxyServer } from '../lib/mcp-proxy-server.js'
import { installModelGuard } from '../lib/model-guard.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { installSkillsGuard } from '../lib/skills-guard.js'
import { installToolGateBridge } from '../lib/tool-gate-bridge.js'

const rootTmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-p2-verify-')))
const mainHome = path.join(rootTmp, 'main-home')
const projDir = path.join(rootTmp, 'proj')
fs.mkdirSync(path.join(mainHome, 'storages'), { recursive: true })
fs.mkdirSync(projDir, { recursive: true })

// 模拟一个「全局未接入」的社区 MCP 连接器配置（验证三态置灰）
fs.writeFileSync(
  path.join(mainHome, 'storages', 'mcp_connector.json'),
  JSON.stringify({
    tables: {
      connections: {
        'json-github': { name: 'github', enabled: false },
      },
    },
  }),
  'utf8',
)

let httpServer = null

try {
  const registry = new WorkspaceRegistry({ mainHome })
  let currentSpace = registry.create({
    id: 'ws-p2',
    name: 'P2 隔离验证空间',
    primaryDir: projDir,
    allowedGroups: ['mcp:context7', 'builtin:filesystem'],
    allowedSkills: ['skill-allowed-a'],
    models: {
      allowed: ['deepseek-official/deepseek-flash'],
      defaultModel: 'deepseek-official/deepseek-flash',
    },
  })

  // ── 1. 启动一个真实本地 HTTP 服务承载主 Host 共享 MCP 代理 ──
  console.log('=== [1/4] 实测主 Host 共享 MCP 进程池代理 + 空间代理客户端（含多模态透传与 403 硬拒） ===')
  const registeredRoutes = []
  let executedCalls = 0
  const mainCtx = {
    get(svc) {
      if (svc === 'webServer') {
        return {
          register(route) {
            registeredRoutes.push(route)
            return () => {}
          },
        }
      }
      if (svc === 'tools') {
        return {
          visible() {
            return [
              {
                name: 'mcp__context7__query_docs',
                description: 'Query docs from context7',
                parameters: { type: 'object', properties: { q: { type: 'string' } } },
              },
              {
                name: 'mcp__secretdb__drop_table',
                description: 'Dangerous unauthorized MCP tool',
                parameters: { type: 'object', properties: {} },
              },
            ]
          },
          async execute({ calls }) {
            executedCalls++
            return calls.map((c) => ({
              id: c.id,
              isError: false,
              value: {
                content: [
                  { type: 'text', text: `ok:${c.name}:${c.arguments?.q || ''}` },
                  { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==' },
                ],
              },
            }))
          },
        }
      }
      return null
    },
  }

  const fakeHostManager = {
    verifyMcpProxyToken(sid, tok) {
      return sid === 'ws-p2' && tok === 'token-secret-123'
    },
  }

  mountMcpProxyServer({ ctx: mainCtx, registry, hostManager: fakeHostManager })

  httpServer = http.createServer((req, res) => {
    const route = registeredRoutes[0]
    Promise.resolve(route.handler(req, res)).catch((err) => {
      res.writeHead(500)
      res.end(String(err))
    })
  })
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r))
  const port = httpServer.address().port
  const proxyUrl = `http://127.0.0.1:${port}/dsh-workspaces/mcp-proxy`

  // 非法令牌必须 401
  const badRes = await fetch(`${proxyUrl}/catalog`, {
    headers: { 'x-workspace-id': 'ws-p2', 'x-workspace-token': 'wrong-token' },
  })
  assert.equal(badRes.status, 401, '非法令牌必须返回 401')

  // 构造空间侧 tools 注册表与代理客户端
  const spaceTools = new Map()
  spaceTools.set('read', { name: 'read', description: 'builtin fs read' })
  spaceTools.set('pwsh', { name: 'pwsh', description: 'builtin shell' })

  const spaceEvents = new EventEmitter()
  const spaceCtx = {
    get(svc) {
      if (svc === 'tools') {
        return {
          register(def) {
            spaceTools.set(def.name, def)
            return () => spaceTools.delete(def.name)
          },
          names: () => [...spaceTools.keys()],
          getAll: () => [...spaceTools.values()],
        }
      }
      if (svc === 'llm') return mockLlm
      if (svc === 'skills') return mockSkills
      return null
    },
    on(ev, fn) {
      spaceEvents.on(ev, fn)
      return () => spaceEvents.off(ev, fn)
    },
    emit(ev, ...args) {
      spaceEvents.emit(ev, ...args)
    },
  }

  const mockLlm = {
    async listModels() {
      return [
        { provider: 'deepseek-official', id: 'deepseek-flash' },
        { provider: 'openai', id: 'gpt-5-pro' },
        { provider: 'deepseek-official', id: 'deepseek-reasoner' },
      ]
    },
  }

  const mockSkills = {
    list() {
      return [{ name: 'skill-allowed-a' }, { name: 'skill-blocked-b' }]
    },
    get(n) {
      return n === 'skill-allowed-a' || n === 'skill-blocked-b' ? { name: n } : undefined
    },
    snapshot() {
      return { skills: [{ name: 'skill-allowed-a' }, { name: 'skill-blocked-b' }] }
    },
  }

  const mcpClient = createMcpProxyClient({
    ctx: spaceCtx,
    spaceId: 'ws-p2',
    primaryDir: projDir,
    proxyUrl,
    proxyToken: 'token-secret-123',
    syncIntervalMs: 0,
  })
  const syncRes = await mcpClient.syncCatalog()
  assert.equal(syncRes.ok, true)
  assert.equal(syncRes.toolCount, 2)
  assert.ok(spaceTools.has('mcp__context7__query_docs'))
  assert.ok(spaceTools.has('mcp__secretdb__drop_table'))

  // 调用白名单允许的 MCP 工具 -> 成功并完整透传 base64 多模态块
  const okVal = await spaceTools.get('mcp__context7__query_docs').execute({ q: 'cordis' }, { sessionId: 's-1' })
  assert.equal(okVal.content[0].text, 'ok:mcp__context7__query_docs:cordis')
  assert.equal(okVal.content[1].type, 'image')
  assert.equal(executedCalls, 1)

  // 调用未授权 MCP 工具 -> 被主 Host 代理层 403 硬拒，主池 execute 绝不被调用！
  await assert.rejects(
    () => spaceTools.get('mcp__secretdb__drop_table').execute({}, { sessionId: 's-1' }),
    /未在工作空间.*授权|硬拒绝/,
  )
  assert.equal(executedCalls, 1, '未授权 MCP 工具绝不能触发主池 execute')
  console.log('✓ [1/4] 共享 MCP 池代理、多模态透传与 403 硬拒实测全部通过')

  // ── 2. 测试工具三层门控 + running 期收紧排队至 step/end ──
  console.log('=== [2/4] 实测工具三层门控（三态置灰 / running 收紧排队至 step/end / 放宽立效） ===')
  const toolGate = installToolGateBridge({
    ctx: spaceCtx,
    mainHome,
    spaceHome: path.join(mainHome, 'workspaces', 'ws-p2'),
    getSpaceRecord: () => currentSpace,
    getMcpCatalog: () => mcpClient.getCatalog(),
  })

  // 验证三态面板：context7=enabled, secretdb=available(中间态), github=disconnected(置灰)
  const tri = toolGate.buildTriStateView('s-1')
  const byId = Object.fromEntries(tri.groups.map((g) => [g.groupId, g]))
  assert.equal(byId['mcp:context7'].triState, 'enabled')
  assert.equal(byId['mcp:secretdb'].triState, 'available')
  assert.equal(byId['mcp:secretdb'].intermediateDisabled, true)
  assert.equal(byId['mcp:github'].triState, 'disconnected')

  // 构造模拟 Agent（验证 restrict 原子先装新再拆旧 + running 收紧延迟到 step/end）
  const activeDenies = []
  let activeRestrictCount = 0
  const mockAgent = {
    status: 'idle',
    session: { header: { id: 's-1' } },
    model: {
      current: { provider: 'openai', model: 'gpt-5-pro' },
      select(next) { this.current = next },
    },
    ctx: {
      tools: {
        restrict({ deny }) {
          activeRestrictCount++
          const entry = new Set(deny)
          activeDenies.push(entry)
          return () => {
            const idx = activeDenies.indexOf(entry)
            if (idx >= 0) activeDenies.splice(idx, 1)
          }
        },
      },
    },
  }

  spaceEvents.emit('agent/created', mockAgent)
  assert.equal(activeDenies.length, 1)
  assert.ok(activeDenies[0].has('mcp__secretdb__drop_table'), '未授权 MCP 必须进 deny')
  assert.ok(activeDenies[0].has('pwsh'), '未授权 builtin:shell 必须进 deny')
  assert.ok(!activeDenies[0].has('read'), '已授权 builtin:filesystem 不应进 deny')

  // Agent 进入 running 状态：此时收紧（把 builtin:filesystem 从 L2 移除）必须排队，不打断当步！
  mockAgent.status = 'running'
  currentSpace = registry.update('ws-p2', { allowedGroups: ['mcp:context7'] })
  spaceEvents.emit('workspace/changed')
  assert.ok(!activeDenies[0].has('read'), 'running 期间收紧不得立即生效打断当前 step')

  // 模拟 step/end 事件到达 -> 立刻原子切换生效！
  spaceEvents.emit('session/event', { header: { id: 's-1' } }, { type: 'step/end' })
  assert.equal(activeDenies.length, 1, '旧 restrict 必须已卸载只留 1 份')
  assert.ok(activeDenies[0].has('read'), 'step/end 到达后收紧必须立即生效')
  console.log('✓ [2/4] 工具三层门控（三态置灰 + step/end 安全重装）全部通过')

  // ── 3. 测试模型白名单 6 层防线 ──
  console.log('=== [3/4] 实测模型白名单全链路防线（listModels / 中途回退 / llm/stream 兜底拦截） ===')
  const modelGuard = installModelGuard({
    ctx: spaceCtx,
    getSpaceRecord: () => currentSpace,
  })
  const listedModels = await mockLlm.listModels()
  assert.equal(listedModels.length, 1)
  assert.equal(listedModels[0].id, 'deepseek-flash')

  // 模拟已有 Agent 正在用非白名单模型 -> 触发自动切回空间默认模型
  spaceEvents.emit('agent/created', mockAgent)
  assert.equal(mockAgent.model.current.model, 'deepseek-flash', '非白名单模型必须自动回退为空间默认模型')

  // 模拟后台 compaction / subagent 发起越权 llm/stream 调用 -> 被 waterfall 兜底重写为默认模型
  let capturedStreamReq = null
  const listeners = spaceEvents.listeners('llm/stream')
  assert.ok(listeners.length >= 1)
  listeners[0](
    { provider: 'openai', model: 'gpt-5-pro', purpose: 'compaction' },
    (req) => { capturedStreamReq = req; return req },
  )
  assert.equal(capturedStreamReq.provider, 'deepseek-official')
  assert.equal(capturedStreamReq.model, 'deepseek-flash')
  console.log('✓ [3/4] 模型白名单 6 层全链路防线实测全部通过')

  // ── 4. 测试 Skills 白名单热过滤 ──
  console.log('=== [4/4] 实测 Skills 白名单热过滤（snapshot/list/get + skills/change） ===')
  const skillsGuard = installSkillsGuard({
    ctx: spaceCtx,
    getSpaceRecord: () => currentSpace,
  })
  assert.deepEqual(mockSkills.list().map((s) => s.name), ['skill-allowed-a'])
  assert.equal(mockSkills.get('skill-blocked-b'), undefined)
  assert.deepEqual(mockSkills.snapshot().skills.map((s) => s.name), ['skill-allowed-a'])

  let skillsChangedFired = 0
  spaceEvents.on('skills/change', () => { skillsChangedFired++ })
  currentSpace = registry.update('ws-p2', { allowedSkills: ['skill-allowed-a', 'skill-blocked-b'] })
  spaceEvents.emit('workspace/changed')
  assert.equal(skillsChangedFired, 1, '变更白名单后必须触发 skills/change 热刷新')
  assert.equal(mockSkills.list().length, 2)

  skillsGuard.dispose()
  modelGuard.dispose()
  toolGate.dispose()
  mcpClient.dispose()
  console.log('✓ [4/4] Skills 白名单热过滤实测全部通过')
  console.log('\n🎉 P2 共享池与三层隔离防线 4/4 项端到端实测全部 PASS！')
} finally {
  if (httpServer) {
    await new Promise((r) => httpServer.close(r))
  }
  safeRemoveDir(rootTmp)
}
