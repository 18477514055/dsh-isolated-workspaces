/**
 * 主界面工作空间编排工具集（12 个单职责工具 + 一次性 confirmToken 硬令牌确认 + 按需技能 dsh-workspace-architect）。
 *
 * 严格遵循需求对齐结论（Q1–Q11）：
 * - 12 个单职责工具独立归入主界面「工具可见性门控（Tool Gate）」分组「工作空间编排」（默认开启、可随时静音）；
 * - 模型定制默认从主界面现有全量模型池挑选写入白名单（同时支持空间专属自定义 Provider）；
 * - 支持对任意已存在工作空间的全维度选项做增量增/删/替换定制（修改前自动留快照）；
 * - 高自治策略：创建与常规修改直接落盘执行，仅「软删除空间 / 强制关闭活跃或带定时任务空间 / 删除模板」要求一次性 confirmToken 硬令牌二次确认；
 * - 跨空间委托：支持新建委托会话或续聊目标空间已有 sessionId；休眠空间自动按需拉起且不设自动休眠；
 *   同步默认等待 180s（可调至 600s），超时绝不中断任务而是平滑返回 sessionId 供后续查询；支持多空间并行；绝不抢切前端视图。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { resolveWorkspaceEvent, scanWorkspaceEvents } from './events-center.js'
import { ensureDir, lossless, readJsonSafe, writeFileAtomic, writeJsonAtomic } from './fs-utils.js'
import {
  BRIDGE_MANAGED_PLUGINS,
  addDirectMcpToSpace,
  applyTemplateAppSettings,
  captureSpaceAppSettings,
  collectAllPluginsCatalog,
  collectMainConfiguredMcpServers,
  generateSpaceProfile,
  getSpaceProviderKeyStatuses,
  readSpaceDirectMcpServers,
  readSpaceExclusivePlugins,
  removeDirectMcpFromSpace,
  resetSpaceAppSettings,
  rollbackLastProfileSnapshot,
  saveProfileSnapshot,
  setSpaceProviderApiKey,
  syncAppSettingsFromMain,
  syncSharedPluginDataJunctions,
  syncSpaceGateCatalog,
  syncWhitelistedMcpRowsToSpace,
} from './generator.js'
import { readSpaceScheduledTasks } from './host-manager.js'
import { ensureSpaceLedgerInitialized } from './ledger-bridge.js'
import { listLocalToolsCatalog } from './local-tools-loader.js'
import { STANDARD_LOCAL_TOOL_OUTPUT } from './local-tools-loader.js'
import { resolveDshInstall, resolveSpaceHome } from './paths.js'
import {
  callSpaceInternalDelegate,
  readSpaceSessionHistory,
  scanSpaceSessionsFromDisk,
} from './space-delegate.js'
import { getDoctorReport, listDoctorReports, runSpaceDoctor } from './space-doctor.js'
import { syncSpaceSkillsDirectory } from './workspace-skill.js'

/** 主界面按需引导技能名 */
export const MAIN_ARCHITECT_SKILL_NAME = 'dsh-workspace-architect'

/** 主界面 12 个单职责工作空间编排工具名清单（同步注册到主界面 Tool Gate 分组「工作空间编排」） */
export const MAIN_ORCHESTRATOR_TOOLS = [
  'workspaces_list',
  'workspaces_catalog',
  'workspaces_create',
  'workspaces_update',
  'workspaces_lifecycle',
  'workspaces_archive_delete',
  'workspaces_templates',
  'workspaces_events',
  'workspaces_doctor',
  'workspaces_sessions',
  'workspaces_delegate',
  'workspaces_delegate_status',
]

const CONFIRM_TOKEN_TTL_MS = 5 * 60 * 1000 // 一次性硬确认令牌 5 分钟有效

function okRes(summary, data = {}) {
  const payload = lossless({ ok: true, summary, ...data })
  // 登录链接只交给桌面视图，不写进工具结果和持久化会话。
  if (payload.runtime) {
    delete payload.runtime.launchUrl
    delete payload.runtime.stderrTail
  }
  // 配置仍在空间内生效，工具回执只留敏感变量的名称。
  for (const record of [payload.space, payload.template, ...(payload.templates || [])]) {
    for (const key of Object.keys(record?.env || {})) {
      if (/(KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|COOKIE|PRIVATE)/i.test(key)) record.env[key] = '[redacted]'
    }
  }
  return {
    ok: true,
    text: `${summary}\n\n${JSON.stringify(payload, null, 2)}`,
    data: JSON.stringify(payload),
  }
}

function errRes(error) {
  const msg = String(error?.message || error || '未知错误')
  return {
    ok: false,
    text: `操作失败：${msg}`,
    error: msg,
  }
}

/**
 * 对数组字段执行增量增/删或全量替换（保证无重复、不误清无关项）。
 */
function inspectSpaceDirHealth(sp) {
  const dirs = [sp?.primaryDir, ...(Array.isArray(sp?.extraDirs) ? sp.extraDirs : [])].filter(Boolean)
  const missingDirs = dirs.filter((d) => !fs.existsSync(d))
  return { ok: missingDirs.length === 0, missingDirs }
}

function applyListOps(current, { set, add, remove, normalize = (x) => String(x || '').trim() }) {
  let list = Array.isArray(current) ? current.map(normalize).filter(Boolean) : []
  if (Array.isArray(set)) {
    list = set.map(normalize).filter(Boolean)
  }
  if (Array.isArray(add) && add.length > 0) {
    for (const item of add) {
      const clean = normalize(item)
      if (clean && !list.includes(clean)) list.push(clean)
    }
  }
  if (Array.isArray(remove) && remove.length > 0) {
    const remSet = new Set(remove.map(normalize).filter(Boolean))
    list = list.filter((x) => !remSet.has(x))
  }
  return [...new Set(list)]
}

/**
 * 生成主界面按需技能 `dsh-workspace-architect/SKILL.md` 内容。
 */
export function buildMainArchitectSkillMarkdown() {
  return [
    '---',
    `name: ${MAIN_ARCHITECT_SKILL_NAME}`,
    'description: DeepSeek Harness 主界面多工作空间编排、现有空间精细定制、体检诊断与跨空间任务委托完整指南。当用户在主界面要求创建/调整工作空间、管理模板、查看各空间对话或把子任务委托给专业空间执行时加载使用。',
    '---',
    '',
    '# 主界面工作空间编排与跨空间委托指南',
    '',
    '主界面已装配 **12 个单职责工作空间编排工具**（保持在未归类态、不被编入插件组，确保套用任何 Tool Gate MCP 白名单模板时始终可见），覆盖工作空间全生命周期、现有空间全选项调整、空间体检与跨空间远程委托：',
    '',
    '## 一、推荐工作流',
    '',
    '1. **按需定制新空间（先查资产、像人一样选白名单）**：',
    '   - 先调用 `workspaces_catalog` 查看主界面现有**全部可用模型**、已装/未启用插件、已连/未启用 MCP、Skills、轻量工具与模板；',
    '   - 按任务需求从现有模型池挑选最小够用模型写入 `models.allowed` / `defaultModel`（无需让用户重填 API Key；仅当用户明确要接入独立第三方中转站时才配置 `customProviders`）；',
    '   - 调用 `workspaces_create` 直接落盘创建（可套用模板后微调，或克隆已有空间）；**不会抢切用户当前前端视图**，建完后向用户汇报空间名、目录、选定的模型/插件/MCP 与运行状态即可。',
    '2. **调整现有空间设置（全选项支持增量增删）**：',
    '   - 先调用 `workspaces_list({ spaceId })` 摸清当前配置；',
    '   - 调用 `workspaces_update` 做增量调整（优先使用 `addPlugins`/`removePlugins`、`addGroups`/`removeGroups`、`addModels`/`removeModels`、`addExtraDirs`/`removeExtraDirs`、`addDirectMcp`/`removeDirectMcp`、`spacePrompt`/`upsertMandatoryBlock`、`setEnv`/`removeEnvKeys`、`keepAlive`、`syncAppSettingsFromMain` 等，避免误覆盖未提及字段）；',
    '   - 每次修改会自动拍配置快照，若改动涉及插件/专属 Provider 且空间正在运行，可传 `autoReload: true` 立即重载生效。',
    '3. **跨空间会话搜索与远程委托协作**：',
    '   - 官方会话搜索不会穿透隔离空间；调用 `workspaces_sessions` 可浏览或关键词搜索**任意空间（含休眠空间）**的历史对话，并读取指定 `sessionId` 的最近轮次；',
    '   - 调用 `workspaces_delegate` 向目标空间派发任务：不传 `sessionId` 时新建委托会话，传入 `sessionId` 时在目标空间既有对话中继续追问；目标空间若休眠会自动按需拉起且**不会自动休眠**；',
    '   - `mode: "sync"` 默认等待 180 秒（可调至 600 秒），超时绝不中断任务而是平滑返回 `sessionId`，后续可随时用 `workspaces_delegate_status` 查询进度、继续等待或拉取最终回复；支持向多个不同空间并行派发任务。',
    '4. **空间体检医生与安全操作底线**：',
    '   - 排查空间卡顿、崩溃、MCP 离线、目录丢失或凭据僵尸锁时，先调只读 `workspaces_doctor` 出诊断报告与修复清单，经用户同意后再带 `autoFix: true` 或指定 `fixActions` 执行修复；',
    '   - **硬确认红线**：`workspaces_archive_delete({ action: "soft_delete" })`、`workspaces_lifecycle({ action: "stop", force: true })`（当存在活跃对话/后台任务/定时任务时）与 `workspaces_templates({ action: "delete" })` 首次调用会返回一次性 `confirmToken`；**必须先把待确认摘要展示给用户并获得明确同意后，再携 `confirmToken` 调用第二次**，绝不可未经用户同意自问自答二次确认。',
    '',
  ].join('\n')
}

/**
 * 同步主界面按需技能 `dsh-workspace-architect`，并确保不在主界面 Tool Gate `catalog.json` 中为非 MCP 插件工具建组
 * （dsh-int-tool-visibility-gate 白名单模板仅自动放行 MCP 组与 ungrouped；若把插件工具编成 plugin 组会在套用模板后集体不可见）。
 */
export function syncMainOrchestratorAssets(mainHome) {
  const result = { skillPath: null, gateCatalogPath: null }
  try {
    const skillDir = path.join(path.resolve(mainHome), 'skills', MAIN_ARCHITECT_SKILL_NAME)
    ensureDir(skillDir)
    const skillFile = path.join(skillDir, 'SKILL.md')
    writeFileAtomic(skillFile, buildMainArchitectSkillMarkdown())
    result.skillPath = skillFile
  } catch {
    // 技能写入失败不阻断主流程
  }

  try {
    const gateDir = path.join(path.resolve(mainHome), 'plugin-data', 'dsh-int-tool-visibility-gate')
    const gateCatalogPath = path.join(gateDir, 'catalog.json')
    if (fs.existsSync(gateCatalogPath)) {
      const base = readJsonSafe(gateCatalogPath, null)
      if (base && typeof base === 'object' && base.plugins && typeof base.plugins === 'object') {
        let changed = false
        const pluginsMap = { ...base.plugins }
        for (const k of ['dsh-isolated-workspaces-orchestrator', 'dsh-isolated-workspaces', 'dsh-workspaces']) {
          if (Object.prototype.hasOwnProperty.call(pluginsMap, k)) {
            delete pluginsMap[k]
            changed = true
          }
        }
        if (changed) {
          writeJsonAtomic(gateCatalogPath, {
            version: base.version || 1,
            ...base,
            plugins: pluginsMap,
            unmatched: base.unmatched || { policy: 'show-in-ungrouped' },
          })
        }
      }
      result.gateCatalogPath = gateCatalogPath
    }
  } catch {
    // 清理异常不阻断主流程
  }

  return result
}

/**
 * 在主界面 Host `ctx.tools` 安装 12 个单职责工作空间编排工具。
 */
export function installMainOrchestratorTools(opts) {
  const {
    ctx,
    mainHome,
    registry,
    hostManager,
    config,
    pluginName = 'dsh-isolated-workspaces',
    collectMcpCatalog,
    collectModels,
    collectSkills,
  } = opts

  syncMainOrchestratorAssets(mainHome)

  const toolsSvc = ctx?.get?.('tools') || ctx?.tools
  if (!toolsSvc || typeof toolsSvc.register !== 'function') {
    return { dispose() {}, toolNames: [] }
  }

  const disposers = []
  /** 一次性硬确认令牌池：token -> { kind, targetId, expiresAt } */
  const confirmTokens = new Map()

  function issueConfirmToken(kind, targetId) {
    const now = Date.now()
    for (const [k, v] of confirmTokens.entries()) {
      if (v.expiresAt <= now) confirmTokens.delete(k)
    }
    const token = `cfm_${crypto.randomBytes(6).toString('hex')}`
    confirmTokens.set(token, { kind, targetId: String(targetId || ''), expiresAt: now + CONFIRM_TOKEN_TTL_MS })
    return token
  }

  function consumeConfirmToken(token, kind, targetId) {
    if (typeof token !== 'string' || !token.trim()) return false
    const rec = confirmTokens.get(token.trim())
    if (!rec) return false
    if (rec.expiresAt <= Date.now()) {
      confirmTokens.delete(token.trim())
      return false
    }
    if (rec.kind !== kind || rec.targetId !== String(targetId || '')) return false
    confirmTokens.delete(token.trim())
    return true
  }

  function getInstallAnchor() {
    return resolveDshInstall({ ctx, installAnchor: config?.installAnchor }).installAnchor
  }

  function regTool(name, description, parameters, handler) {
    const off = toolsSvc.register({
      name,
      description,
      parameters,
      output: STANDARD_LOCAL_TOOL_OUTPUT,
      async execute(args, exec) {
        try {
          return await handler(args || {}, exec)
        } catch (err) {
          return errRes(err)
        }
      },
    })
    if (typeof off === 'function') disposers.push(off)
  }

  // ── 1. workspaces_list ────────────────────────────────────────────────────
  regTool(
    'workspaces_list',
    '列出所有工作空间概况、运行态、目录健康与实时硬件指标（内存 RAM/CPU%/进程数/运行时长/磁盘占用）；传入 spaceId 可查看单个工作空间的完整 12 维详细配置。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '可选：指定空间 ID 查看完整详情；留空列出全部空间概况' },
        includeArchived: { type: 'boolean', description: '列出全部空间时是否包含已归档空间（默认 false）' },
        includeMetrics: { type: 'boolean', description: '是否附带实时硬件指标（RAM/CPU/磁盘，默认 true）' },
      },
    },
    async (args) => {
      const anchor = getInstallAnchor()
      await hostManager.refreshActivity?.(args.spaceId)
      const metricsMap = args.includeMetrics !== false
        ? await hostManager.sampleSpacesMetrics().catch(() => ({}))
        : {}

      if (args.spaceId) {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        const rt = hostManager.getStatus(sp.id)
        const dirHealth = inspectSpaceDirHealth(sp)
        const exclusivePlugins = readSpaceExclusivePlugins({ mainHome, spaceId: sp.id })
        const directMcpServers = readSpaceDirectMcpServers({ mainHome, spaceId: sp.id, installAnchor: anchor, includeDisabled: true })
        const customProviders = Array.isArray(sp.models?.customProviders) ? sp.models.customProviders : []
        const keyStatuses = customProviders.length > 0
          ? getSpaceProviderKeyStatuses({
              mainHome,
              spaceId: sp.id,
              keyNames: customProviders.map((p) => p.apiKeyEnv).filter(Boolean),
              installAnchor: anchor,
            })
          : {}
        const scheduledTasks = readSpaceScheduledTasks(mainHome, sp.id)
        const recentSessions = scanSpaceSessionsFromDisk({ mainHome, spaceId: sp.id, spaceName: sp.name, limit: 5 })
        return okRes(`已读取工作空间「${sp.name}」(${sp.id}) 完整详情（状态: ${rt.state}）`, {
          space: {
            ...sp,
            models: {
              ...sp.models,
              ...(customProviders.length > 0
                ? { customProviders: customProviders.map((p) => ({ ...p, hasApiKey: Boolean(keyStatuses[p.apiKeyEnv]) })) }
                : {}),
            },
          },
          runtime: rt,
          metrics: metricsMap[sp.id] || null,
          dirHealth,
          exclusivePlugins,
          directMcpServers,
          scheduledTasks,
          recentSessions,
        })
      }

      const spaces = registry.list({ includeArchived: Boolean(args.includeArchived) })
      const items = spaces.map((sp) => {
        const rt = hostManager.getStatus(sp.id)
        return {
          id: sp.id,
          name: sp.name,
          primaryDir: sp.primaryDir,
          extraDirCount: (sp.extraDirs || []).length,
          pluginCount: (sp.plugins || []).length,
          groupCount: (sp.allowedGroups || []).length,
          modelCount: (sp.models?.allowed || []).length,
          defaultModel: sp.models?.defaultModel || null,
          keepAlive: Boolean(sp.keepAlive),
          archived: Boolean(sp.archived),
          dirOk: inspectSpaceDirHealth(sp).ok,
          runtime: { state: rt.state, busy: Boolean(rt.busy), pid: rt.pid, port: rt.port, safeMode: Boolean(rt.safeMode) },
          metrics: metricsMap[sp.id] || null,
        }
      })
      const runningCount = items.filter((x) => ['running', 'keepalive'].includes(x.runtime.state)).length
      return okRes(`共找到 ${items.length} 个工作空间（运行中 ${runningCount} 个）`, { spaces: items })
    },
  )

  // ── 2. workspaces_catalog ─────────────────────────────────────────────────
  regTool(
    'workspaces_catalog',
    '查询主界面全量可挑资产池：现有全部可用模型（供像人一样直接挑选写入空间模型白名单）、已装/未启用插件、官方内置插件、已连/未启用 MCP、Skills、轻量 JS 工具与可用模板。',
    {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['all', 'models', 'plugins', 'mcp', 'skills', 'local_tools', 'templates'],
          description: '查询资产类型（默认 all）',
        },
        query: { type: 'string', description: '可选关键字过滤（大小写不敏感）' },
      },
    },
    async (args) => {
      const kind = args.kind || 'all'
      const q = String(args.query || '').trim().toLowerCase()
      const anchor = getInstallAnchor()
      const match = (s) => !q || String(s || '').toLowerCase().includes(q)
      const data = {}

      if (kind === 'all' || kind === 'models') {
        const models = (await collectModels(ctx, mainHome, anchor)) || []
        data.models = models.filter((m) => match(`${m.key} ${m.providerName} ${m.name}`))
      }
      if (kind === 'all' || kind === 'plugins') {
        const plugins = collectAllPluginsCatalog(mainHome, anchor) || []
        data.plugins = plugins.filter((p) => match(`${p.id} ${p.title} ${p.description} ${p.status}`))
        data.bridgeManagedPlugins = [...BRIDGE_MANAGED_PLUGINS]
      }
      if (kind === 'all' || kind === 'mcp') {
        const liveMcp = collectMcpCatalog(ctx, mainHome) || { servers: [], tools: [] }
        const configured = collectMainConfiguredMcpServers(mainHome, anchor) || []
        const connectedSet = new Set((liveMcp.servers || []).filter((s) => s.connected).map((s) => s.server))
        data.mcpServers = configured
          .map((c) => ({
            server: c.server,
            groupId: c.groupId,
            connectedInMain: connectedSet.has(c.server),
            mainDisabled: c.mainDisabled,
            transport: c.config?.transport || 'stdio',
          }))
          .filter((s) => match(`${s.server} ${s.groupId} ${s.transport}`))
      }
      if (kind === 'all' || kind === 'skills') {
        const skills = collectSkills(ctx, mainHome) || []
        data.skills = skills.filter((s) => match(`${s.name} ${s.description || ''}`))
      }
      if (kind === 'all' || kind === 'local_tools') {
        const lt = listLocalToolsCatalog(mainHome) || []
        data.localTools = lt.filter((t) => match(`${t.name} ${t.description || ''}`))
      }
      if (kind === 'all' || kind === 'templates') {
        const tpls = registry.listTemplates() || []
        data.templates = tpls
          .map((t) => ({
            name: t.name,
            description: t.description || '',
            pluginCount: (t.plugins || []).length,
            groupCount: (t.allowedGroups || []).length,
            modelCount: (t.models?.allowed || []).length,
            savedAt: t.savedAt || null,
          }))
          .filter((t) => match(`${t.name} ${t.description}`))
      }

      return okRes(`已查询主界面资产池（kind=${kind}${q ? `, query="${q}"` : ''}）`, data)
    },
  )

  // ── 3. workspaces_create ──────────────────────────────────────────────────
  regTool(
    'workspaces_create',
    '按需定制创建或克隆一个新工作空间（支持套用模板微调、从主界面现有模型池挑选白名单、选插件/MCP/直连MCP/Skills/目录/必注指令/环境变量/长期常驻/可选后台启动，绝不抢切前端视图）。',
    {
      type: 'object',
      properties: {
        name: { type: 'string', description: '新工作空间名称（必填）' },
        primaryDir: { type: 'string', description: '主工作目录绝对路径（必填，必须为本机已存在的真实目录）' },
        extraDirs: { type: 'array', items: { type: 'string' }, description: '附加可读写目录列表' },
        cloneFromSpaceId: { type: 'string', description: '可选：完整克隆指定已有空间的全部配置、独占插件与直连 MCP' },
        templateName: { type: 'string', description: '可选：先套用指定模板再叠加上方自定义微调项' },
        plugins: { type: 'array', items: { type: 'string' }, description: '插件白名单包名列表（来自 workspaces_catalog）' },
        allowedGroups: { type: 'array', items: { type: 'string' }, description: '工具与 MCP 白名单分组（如 ["builtin:filesystem","builtin:shell","mcp:context7"]）' },
        directMcps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              serverName: { type: 'string' },
              fromMain: { type: 'boolean', description: '设为 true 时自动从主界面已有 MCP 配置复制导入为本空间独立直连' },
              serverConfig: { type: 'object', description: '若非 fromMain，自定义 MCP 配置（transport/command/args/url 等）' },
            },
            required: ['serverName'],
          },
          description: '可选：在本空间直接启用的独立直连 MCP 列表',
        },
        models: {
          type: 'object',
          properties: {
            allowed: { type: 'array', items: { type: 'string' }, description: '从现有模型池挑出的允许模型 key 列表（如 ["deepseek-account/deepseek-flash"]）' },
            defaultModel: { type: 'string', description: '默认模型 key' },
            allowSubagentOtherModels: { type: 'boolean', description: '是否允许子代理选用白名单中其他模型' },
            subagentAllowedModels: { type: 'array', items: { type: 'string' }, description: '子代理候选模型 key 列表' },
            defaultParams: { type: 'object', description: '默认模型参数（如 { reasoningEffort: "high" }）' },
          },
          description: '模型与子代理白名单配置（推荐从 workspaces_catalog 现有模型中直接挑选）',
        },
        allowedSkills: { type: 'array', items: { type: 'string' }, description: 'Skills 白名单（留空数组或不传则不限制）' },
        allowedLocalTools: { type: 'array', items: { type: 'string' }, description: '轻量 JS 工具白名单' },
        sharedPluginData: { type: 'array', items: { type: 'string' }, description: '与主界面共享 plugin-data 的插件包名列表' },
        spacePrompt: { type: 'string', description: '空间级系统提示词 / 初始任务简报与工作规范' },
        mandatoryBlocks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              text: { type: 'string' },
              enabled: { type: 'boolean' },
            },
            required: ['title', 'text'],
          },
          description: '空间必注上下文块列表',
        },
        guideSkillExtra: { type: 'string', description: '追加到空间必载技能 dsh-workspace-guide 的自定义补充段' },
        env: { type: 'object', description: '空间专属环境变量键值对' },
        ledger: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['shared-primary', 'isolated-subdir'] },
            protocol: { type: 'string', enum: ['v3', 'v4'] },
            autoInit: { type: 'boolean' },
          },
        },
        keepAlive: { type: 'boolean', description: '是否开启长期常驻（后台保活）' },
        syncAppSettingsFromMain: { type: 'boolean', description: '是否从主界面同步通用 App 设置（默认 true）' },
        startAfterCreate: { type: 'boolean', description: '创建完成后是否立即在后台启动空间 Host（默认 false；绝不抢切前端视图）' },
        safeMode: { type: 'boolean', description: '若 startAfterCreate=true，是否以安全模式启动' },
      },
      required: ['name', 'primaryDir'],
    },
    async (args) => {
      const anchor = getInstallAnchor()
      let basePayload = {}
      let tplAppSettings = null

      if (args.cloneFromSpaceId) {
        const src = registry.get(args.cloneFromSpaceId)
        if (!src) return errRes(`克隆源空间不存在: ${args.cloneFromSpaceId}`)
        basePayload = {
          extraDirs: src.extraDirs,
          plugins: src.plugins,
          pluginConfigsSnapshot: src.pluginConfigsSnapshot,
          allowedGroups: src.allowedGroups,
          allowedSkills: src.allowedSkills,
          allowedLocalTools: src.allowedLocalTools,
          sharedPluginData: src.sharedPluginData,
          guideSkillExtra: src.guideSkillExtra,
          models: src.models,
          env: src.env,
          ledger: { ...src.ledger, customMemoryRoot: null },
          context: src.context,
          keepAlive: src.keepAlive,
        }
        tplAppSettings = captureSpaceAppSettings({ mainHome, spaceId: src.id })
      } else if (args.templateName) {
        const tpl = registry.getTemplate(args.templateName)
        if (!tpl) return errRes(`未找到模板: ${args.templateName}`)
        basePayload = {
          plugins: tpl.plugins,
          pluginConfigsSnapshot: tpl.pluginConfigsSnapshot,
          allowedGroups: tpl.allowedGroups,
          allowedSkills: tpl.allowedSkills,
          allowedLocalTools: tpl.allowedLocalTools,
          sharedPluginData: tpl.sharedPluginData,
          guideSkillExtra: tpl.guideSkillExtra,
          models: tpl.models,
          env: tpl.env,
          ledger: tpl.ledger,
          context: tpl.context,
          templateRef: tpl.name,
          keepAlive: tpl.keepAlive,
        }
        if (tpl.appSettings) tplAppSettings = tpl.appSettings
      }

      const contextPatch = {
        ...(basePayload.context || {}),
        ...(typeof args.spacePrompt === 'string' ? { spacePrompt: args.spacePrompt } : {}),
        ...(Array.isArray(args.mandatoryBlocks)
          ? {
              mandatoryBlocks: args.mandatoryBlocks.map((b, i) => ({
                id: b.id || `blk-${Date.now()}-${i}`,
                title: String(b.title || '空间必注块'),
                text: String(b.text || ''),
                enabled: b.enabled !== false,
                order: typeof b.order === 'number' ? b.order : i,
              })),
            }
          : {}),
      }

      const space = registry.create({
        ...basePayload,
        name: args.name,
        primaryDir: args.primaryDir,
        ...(Array.isArray(args.extraDirs) ? { extraDirs: args.extraDirs } : {}),
        ...(Array.isArray(args.plugins) ? { plugins: args.plugins } : {}),
        ...(Array.isArray(args.allowedGroups) ? { allowedGroups: args.allowedGroups } : {}),
        ...(Array.isArray(args.allowedSkills) ? { allowedSkills: args.allowedSkills } : {}),
        ...(Array.isArray(args.allowedLocalTools) ? { allowedLocalTools: args.allowedLocalTools } : {}),
        ...(Array.isArray(args.sharedPluginData) ? { sharedPluginData: args.sharedPluginData } : {}),
        ...(typeof args.guideSkillExtra === 'string' ? { guideSkillExtra: args.guideSkillExtra } : {}),
        ...(args.models && typeof args.models === 'object' ? { models: { ...(basePayload.models || {}), ...args.models } } : {}),
        ...(args.env && typeof args.env === 'object' ? { env: { ...(basePayload.env || {}), ...args.env } } : {}),
        ...(args.ledger && typeof args.ledger === 'object' ? { ledger: { ...(basePayload.ledger || {}), ...args.ledger } } : {}),
        ...(typeof args.keepAlive === 'boolean' ? { keepAlive: args.keepAlive } : {}),
        context: contextPatch,
      })

      const gen = generateSpaceProfile({ space, mainHome, createSnapshot: false, installAnchor: anchor })
      if (tplAppSettings) {
        try {
          applyTemplateAppSettings({ mainHome, spaceId: space.id, appSettings: tplAppSettings })
        } catch {}
      } else if (args.syncAppSettingsFromMain !== false) {
        try {
          syncAppSettingsFromMain({ space, mainHome, installAnchor: anchor })
        } catch {}
      }

      // 可选：直连 MCP 导入
      const directAdded = []
      if (Array.isArray(args.directMcps) && args.directMcps.length > 0) {
        const mainConfigured = collectMainConfiguredMcpServers(mainHome, anchor)
        for (const dm of args.directMcps) {
          if (!dm?.serverName) continue
          let cfgObj = dm.serverConfig || null
          if (!cfgObj && dm.fromMain !== false) {
            const hit = mainConfigured.find((x) => x.server === dm.serverName)
            if (hit?.config) cfgObj = hit.config
          }
          if (cfgObj) {
            addDirectMcpToSpace({ mainHome, spaceId: space.id, serverName: dm.serverName, serverConfig: cfgObj, installAnchor: anchor })
            directAdded.push(dm.serverName)
          }
        }
      }

      let ledgerInit = null
      if (space.ledger?.autoInit !== false) {
        try {
          ledgerInit = ensureSpaceLedgerInitialized(space)
        } catch {}
      }

      let runtime = null
      if (args.startAfterCreate) {
        // 启动时才分配内部通信令牌；不能直接复用创建阶段的静态配置。
        runtime = await hostManager.start(space.id, { safeMode: Boolean(args.safeMode) })
      }

      return okRes(
        `已定制创建工作空间「${space.name}」(${space.id})${runtime ? ` 并已在后台启动（port=${runtime.port}）` : '（未自动切屏，可从左侧工作空间列表随时启动进入）'}`,
        {
          space,
          directMcpsAdded: directAdded,
          ledgerInit,
          runtime,
          bundlesCount: gen.bundles.length,
        },
      )
    },
  )

  // ── 4. workspaces_update ──────────────────────────────────────────────────
  regTool(
    'workspaces_update',
    '精细调整任意已有工作空间的全部设置选项（名称、目录、插件/MCP/模型/Skills/轻量工具/共享数据增删或替换、空间直连 MCP、空间专属模型 Provider、空间必注指令与块、必载技能补充、环境变量、长期常驻、主界面 App 设置同步/重置与可选自动重载）。修改前自动留快照。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '要调整的已有工作空间 ID（必填）' },
        name: { type: 'string', description: '重命名工作空间' },
        primaryDir: { type: 'string', description: '重新指定主工作目录绝对路径' },
        addExtraDirs: { type: 'array', items: { type: 'string' }, description: '新增附加目录' },
        removeExtraDirs: { type: 'array', items: { type: 'string' }, description: '移除附加目录' },
        setExtraDirs: { type: 'array', items: { type: 'string' }, description: '整体替换附加目录列表' },
        addPlugins: { type: 'array', items: { type: 'string' }, description: '增量勾选插件白名单' },
        removePlugins: { type: 'array', items: { type: 'string' }, description: '移除插件白名单（彻底从空间移除）' },
        setPlugins: { type: 'array', items: { type: 'string' }, description: '整体替换插件白名单' },
        addGroups: { type: 'array', items: { type: 'string' }, description: '增量加入工具/MCP 白名单分组（如 ["mcp:context7"]）' },
        removeGroups: { type: 'array', items: { type: 'string' }, description: '移出工具/MCP 白名单分组' },
        setGroups: { type: 'array', items: { type: 'string' }, description: '整体替换工具/MCP 白名单分组' },
        addDirectMcp: {
          type: 'object',
          properties: {
            serverName: { type: 'string' },
            fromMain: { type: 'boolean', description: 'true 则直接从主界面已有 MCP 配置复制导入为空间独立直连' },
            serverConfig: { type: 'object' },
          },
          required: ['serverName'],
          description: '为本空间新增/启用一个独立直连 MCP',
        },
        removeDirectMcp: { type: 'string', description: '关闭/移除本空间指定名称的独立直连 MCP' },
        addModels: { type: 'array', items: { type: 'string' }, description: '从现有模型池增量加入模型白名单（如 ["openai-codex/gpt-6.3-astra"]）' },
        removeModels: { type: 'array', items: { type: 'string' }, description: '从模型白名单移除指定模型' },
        setModels: { type: 'array', items: { type: 'string' }, description: '整体替换模型白名单（传 [] 表示不限制）' },
        defaultModel: { type: 'string', description: '设置默认模型 key（传空字符串清空）' },
        allowSubagentOtherModels: { type: 'boolean', description: '是否允许子代理使用白名单内其他模型' },
        subagentAllowedModels: { type: 'array', items: { type: 'string' }, description: '设置子代理可选模型列表' },
        defaultParams: { type: 'object', description: '设置默认模型参数（如 { reasoningEffort: "high" }）' },
        saveCustomProvider: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            displayName: { type: 'string' },
            api: { type: 'string', enum: ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'] },
            baseURL: { type: 'string' },
            apiKey: { type: 'string', description: '可选：仅原子写入空间私有凭据，返回值绝不回显' },
            models: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, contextWindow: { type: 'number' }, maxTokens: { type: 'number' } }, required: ['id'] } },
          },
          required: ['id', 'baseURL'],
          description: '新增或更新一个本空间专属自定义模型 Provider',
        },
        deleteCustomProviderId: { type: 'string', description: '删除指定 ID 的本空间专属自定义模型 Provider（连同空间私有密钥）' },
        addSkills: { type: 'array', items: { type: 'string' } },
        removeSkills: { type: 'array', items: { type: 'string' } },
        setSkills: { type: 'array', items: { type: 'string' } },
        addLocalTools: { type: 'array', items: { type: 'string' } },
        removeLocalTools: { type: 'array', items: { type: 'string' } },
        setLocalTools: { type: 'array', items: { type: 'string' } },
        addSharedPluginData: { type: 'array', items: { type: 'string' } },
        removeSharedPluginData: { type: 'array', items: { type: 'string' } },
        setSharedPluginData: { type: 'array', items: { type: 'string' } },
        spacePrompt: { type: 'string', description: '覆写空间级系统提示词' },
        upsertMandatoryBlock: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            text: { type: 'string' },
            enabled: { type: 'boolean' },
          },
          required: ['title', 'text'],
          description: '新增或按 id 更新一条空间必注上下文块',
        },
        removeMandatoryBlockId: { type: 'string', description: '按 id 删除一条空间必注上下文块' },
        guideSkillExtra: { type: 'string', description: '更新空间必载技能 dsh-workspace-guide 的自定义补充段' },
        setEnv: { type: 'object', description: '增量合并设置空间环境变量（键值对）' },
        removeEnvKeys: { type: 'array', items: { type: 'string' }, description: '删除指定空间环境变量名' },
        keepAlive: { type: 'boolean', description: '开启或关闭长期常驻保活' },
        syncAppSettingsFromMain: { type: 'boolean', description: '设为 true 时从主界面同步一次通用 App 设置到此空间' },
        resetAppSettings: { type: 'boolean', description: '设为 true 时将此空间独立 App 设置恢复默认' },
        autoReload: { type: 'boolean', description: '若空间当前正在运行且改动涉及需重载项，是否自动重载使其立即生效（默认 false）' },
      },
      required: ['spaceId'],
    },
    async (args) => {
      const cur = registry.get(args.spaceId)
      if (!cur) return errRes(`未找到工作空间: ${args.spaceId}`)
      const anchor = getInstallAnchor()
      const spaceHome = resolveSpaceHome(mainHome, cur.id)
      let directConfig = args.addDirectMcp?.serverConfig
      if (args.addDirectMcp?.serverName && !directConfig) {
        if (args.addDirectMcp.fromMain !== false) {
          directConfig = collectMainConfiguredMcpServers(mainHome, anchor).find(x => x.server === args.addDirectMcp.serverName)?.config
        }
        if (!directConfig) return errRes(`未找到主界面 MCP 配置且未提供 serverConfig: ${args.addDirectMcp.serverName}`)
      }
      saveProfileSnapshot(spaceHome, path.join(spaceHome, 'profiles', 'web'))

      const patch = {}
      const changedFields = []
      let forceRemovePlugins = []

      if (typeof args.name === 'string' && args.name.trim()) {
        patch.name = args.name.trim()
        changedFields.push('name')
      }
      if (typeof args.primaryDir === 'string' && args.primaryDir.trim()) {
        patch.primaryDir = args.primaryDir.trim()
        changedFields.push('primaryDir')
      }
      if (args.setExtraDirs || args.addExtraDirs || args.removeExtraDirs) {
        patch.extraDirs = applyListOps(cur.extraDirs, { set: args.setExtraDirs, add: args.addExtraDirs, remove: args.removeExtraDirs })
        changedFields.push('extraDirs')
      }
      if (args.setPlugins || args.addPlugins || args.removePlugins) {
        const nextPlugins = applyListOps(cur.plugins, { set: args.setPlugins, add: args.addPlugins, remove: args.removePlugins })
        forceRemovePlugins = (cur.plugins || []).filter((p) => !nextPlugins.includes(p))
        if (Array.isArray(args.removePlugins)) {
          forceRemovePlugins = [...new Set([...forceRemovePlugins, ...args.removePlugins])]
        }
        patch.plugins = nextPlugins
        changedFields.push('plugins')
      }
      if (args.setGroups || args.addGroups || args.removeGroups) {
        patch.allowedGroups = applyListOps(cur.allowedGroups, { set: args.setGroups, add: args.addGroups, remove: args.removeGroups })
        changedFields.push('allowedGroups')
      }
      if (args.setSkills || args.addSkills || args.removeSkills) {
        patch.allowedSkills = applyListOps(cur.allowedSkills, { set: args.setSkills, add: args.addSkills, remove: args.removeSkills })
        changedFields.push('allowedSkills')
      }
      if (args.setLocalTools || args.addLocalTools || args.removeLocalTools) {
        patch.allowedLocalTools = applyListOps(cur.allowedLocalTools, { set: args.setLocalTools, add: args.addLocalTools, remove: args.removeLocalTools })
        changedFields.push('allowedLocalTools')
      }
      if (args.setSharedPluginData || args.addSharedPluginData || args.removeSharedPluginData) {
        patch.sharedPluginData = applyListOps(cur.sharedPluginData, { set: args.setSharedPluginData, add: args.addSharedPluginData, remove: args.removeSharedPluginData })
          .filter((p) => !BRIDGE_MANAGED_PLUGINS.has(p))
        changedFields.push('sharedPluginData')
      }
      if (typeof args.guideSkillExtra === 'string') {
        patch.guideSkillExtra = args.guideSkillExtra
        changedFields.push('guideSkillExtra')
      }
      if (typeof args.keepAlive === 'boolean') {
        patch.keepAlive = args.keepAlive
        changedFields.push('keepAlive')
      }
      if (args.setEnv || args.removeEnvKeys) {
        const nextEnv = { ...(cur.env || {}) }
        if (args.setEnv && typeof args.setEnv === 'object') {
          for (const [k, v] of Object.entries(args.setEnv)) {
            if (k && v !== undefined && v !== null) nextEnv[k.trim()] = String(v)
          }
        }
        if (Array.isArray(args.removeEnvKeys)) {
          for (const rk of args.removeEnvKeys) delete nextEnv[String(rk || '').trim()]
        }
        patch.env = nextEnv
        changedFields.push('env')
      }

      // 模型白名单 + 空间专属自定义 Provider 调整
      const modelsTouched = Boolean(
        args.setModels || args.addModels || args.removeModels
        || args.defaultModel !== undefined
        || args.allowSubagentOtherModels !== undefined
        || args.subagentAllowedModels !== undefined
        || args.defaultParams !== undefined
        || args.saveCustomProvider
        || args.deleteCustomProviderId,
      )
      if (modelsTouched) {
        const nextModels = { ...(cur.models || {}) }
        if (args.setModels || args.addModels || args.removeModels) {
          nextModels.allowed = applyListOps(cur.models?.allowed, { set: args.setModels, add: args.addModels, remove: args.removeModels })
        }
        if (args.defaultModel !== undefined) {
          nextModels.defaultModel = typeof args.defaultModel === 'string' && args.defaultModel.trim() ? args.defaultModel.trim() : null
        }
        if (args.allowSubagentOtherModels !== undefined) {
          nextModels.allowSubagentOtherModels = Boolean(args.allowSubagentOtherModels)
        }
        if (Array.isArray(args.subagentAllowedModels)) {
          nextModels.subagentAllowedModels = [...new Set(args.subagentAllowedModels.filter(Boolean))]
        }
        if (args.defaultParams && typeof args.defaultParams === 'object') {
          nextModels.defaultParams = args.defaultParams
        }
        if (args.saveCustomProvider && args.saveCustomProvider.id && args.saveCustomProvider.baseURL) {
          const cpIn = args.saveCustomProvider
          const cleanId = String(cpIn.id).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
          const apiKeyEnv = `SPACE_LLM_${cleanId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`
          if (typeof cpIn.apiKey === 'string' && cpIn.apiKey.trim()) {
            await setSpaceProviderApiKey({ mainHome, spaceId: cur.id, apiKeyEnv, apiKey: cpIn.apiKey.trim(), installAnchor: anchor })
          }
          const prevCps = Array.isArray(nextModels.customProviders) ? nextModels.customProviders : []
          nextModels.customProviders = prevCps.filter((p) => p.id !== cleanId).concat([{
            id: cleanId,
            displayName: String(cpIn.displayName || cleanId).trim(),
            api: cpIn.api || 'openai-completions',
            baseURL: String(cpIn.baseURL).trim(),
            apiKeyEnv,
            models: Array.isArray(cpIn.models) ? cpIn.models : [],
          }])
          nextModels.spaceCustomProviders = [...new Set([...(nextModels.spaceCustomProviders || []), cleanId])]
        }
        if (args.deleteCustomProviderId) {
          const delId = String(args.deleteCustomProviderId).trim()
          const target = (nextModels.customProviders || []).find((p) => p.id === delId)
          if (target?.apiKeyEnv) {
            try { await setSpaceProviderApiKey({ mainHome, spaceId: cur.id, apiKeyEnv: target.apiKeyEnv, apiKey: null, installAnchor: anchor }) } catch {}
          }
          nextModels.customProviders = (nextModels.customProviders || []).filter((p) => p.id !== delId)
          nextModels.spaceCustomProviders = (nextModels.spaceCustomProviders || []).filter((x) => x !== delId)
          nextModels.allowed = (nextModels.allowed || []).filter((m) => !String(m).startsWith(`${delId}/`))
        }
        patch.models = nextModels
        changedFields.push('models')
      }

      // 空间上下文调整
      if (args.spacePrompt !== undefined || args.upsertMandatoryBlock || args.removeMandatoryBlockId) {
        const nextCtx = {
          spacePrompt: cur.context?.spacePrompt || '',
          mandatoryBlocks: Array.isArray(cur.context?.mandatoryBlocks) ? [...cur.context.mandatoryBlocks] : [],
          sourceOverrides: cur.context?.sourceOverrides ? { ...cur.context.sourceOverrides } : {},
        }
        if (typeof args.spacePrompt === 'string') nextCtx.spacePrompt = args.spacePrompt
        if (args.upsertMandatoryBlock) {
          const blk = args.upsertMandatoryBlock
          const bid = blk.id || `blk-${Date.now()}`
          const item = { id: bid, title: String(blk.title || '空间必注块'), text: String(blk.text || ''), enabled: blk.enabled !== false, order: nextCtx.mandatoryBlocks.length }
          const idx = nextCtx.mandatoryBlocks.findIndex((b) => b.id === bid)
          if (idx >= 0) nextCtx.mandatoryBlocks[idx] = { ...nextCtx.mandatoryBlocks[idx], ...item }
          else nextCtx.mandatoryBlocks.push(item)
        }
        if (args.removeMandatoryBlockId) {
          nextCtx.mandatoryBlocks = nextCtx.mandatoryBlocks.filter((b) => b.id !== args.removeMandatoryBlockId)
        }
        patch.context = nextCtx
        changedFields.push('context')
      }

      const updated = Object.keys(patch).length > 0 ? registry.update(cur.id, patch) : cur

      // 同步落盘配置与目录（绝不留脏状态）
      const needsProfileRegen = Boolean(
        patch.plugins || patch.primaryDir || patch.extraDirs || patch.models || patch.sharedPluginData || patch.env || args.saveCustomProvider || args.deleteCustomProviderId,
      )
      if (needsProfileRegen) {
        generateSpaceProfile({
          space: updated,
          mainHome,
          createSnapshot: false, // 前面已拍快照
          installAnchor: anchor,
          removePlugins: forceRemovePlugins,
        })
      } else {
        if (patch.allowedGroups !== undefined) {
          syncWhitelistedMcpRowsToSpace({ mainHome, space: updated, installAnchor: anchor, updateManifest: true })
        }
        if (patch.allowedSkills !== undefined || patch.guideSkillExtra !== undefined) {
          syncSpaceSkillsDirectory({ mainHome, spaceHome, space: updated })
        }
        if (patch.allowedLocalTools !== undefined) {
          syncSpaceGateCatalog(mainHome, spaceHome, updated)
        }
        if (patch.sharedPluginData !== undefined) {
          syncSharedPluginDataJunctions({ mainHome, spaceHome, sharedPluginData: updated.sharedPluginData || [] })
        }
      }

      if (args.addDirectMcp?.serverName) {
        addDirectMcpToSpace({ mainHome, spaceId: updated.id, serverName: args.addDirectMcp.serverName, serverConfig: directConfig, installAnchor: anchor })
        changedFields.push(`directMcp+${args.addDirectMcp.serverName}`)
      }
      if (args.removeDirectMcp) {
        removeDirectMcpFromSpace({ mainHome, spaceId: updated.id, serverName: args.removeDirectMcp, installAnchor: anchor })
        changedFields.push(`directMcp-${args.removeDirectMcp}`)
      }
      if (args.syncAppSettingsFromMain) {
        syncAppSettingsFromMain({ space: updated, mainHome, installAnchor: anchor })
        changedFields.push('syncAppSettingsFromMain')
      }
      if (args.resetAppSettings) {
        resetSpaceAppSettings({ space: updated, mainHome })
        changedFields.push('resetAppSettings')
      }

      const rtBefore = hostManager.getStatus(updated.id)
      const isLive = ['running', 'keepalive'].includes(rtBefore.state)
      const needsReload = isLive && Boolean(
        needsProfileRegen || args.addDirectMcp || args.removeDirectMcp || args.syncAppSettingsFromMain || args.resetAppSettings,
      )
      let reloadedRuntime = null
      if (needsReload && args.autoReload) {
        reloadedRuntime = await hostManager.reload(updated.id)
      }

      return okRes(
        `已更新工作空间「${updated.name}」配置（改动：${changedFields.join('、') || '无实质改动'}；修改前已自动留配置快照）`
        + (reloadedRuntime ? `，并已重载生效（port=${reloadedRuntime.port}）` : (needsReload ? '，该空间正在运行，建议调用 workspaces_lifecycle reload 使配置生效' : '')),
        {
          space: updated,
          changedFields,
          needsReload: needsReload && !reloadedRuntime,
          reloaded: Boolean(reloadedRuntime),
        },
      )
    },
  )

  // ── 5. workspaces_lifecycle ───────────────────────────────────────────────
  regTool(
    'workspaces_lifecycle',
    '控制任意工作空间的启动、停止、重载或安全模式启动（不设自动休眠，由你或主界面显式控制）。若目标空间正在执行任务或存在已启用定时任务，强制停止需先展示摘要并获用户同意后带 confirmToken 二次调用。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '工作空间 ID（必填）' },
        action: { type: 'string', enum: ['start', 'stop', 'reload', 'safe_mode_start'], description: '生命周期动作' },
        force: { type: 'boolean', description: '仅 stop 时有效：强制停止活跃/带定时任务空间（须配 confirmToken）' },
        confirmToken: { type: 'string', description: '强制停止活跃空间时的一次性二次确认令牌' },
      },
      required: ['spaceId', 'action'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)

      if (args.action === 'start' || args.action === 'safe_mode_start') {
        const rt = await hostManager.start(sp.id, { safeMode: args.action === 'safe_mode_start' })
        return okRes(`工作空间「${sp.name}」已启动（port=${rt.port}${rt.safeMode ? '，安全模式' : ''}；不设自动休眠，未抢切前端视图）`, { runtime: rt })
      }
      if (args.action === 'reload') {
        const rt = await hostManager.reload(sp.id)
        return okRes(`工作空间「${sp.name}」已完成重载（port=${rt.port}）`, { runtime: rt })
      }
      if (args.action === 'stop') {
        const activity = await hostManager.inspectSpaceActivity(sp.id)
        if (activity.hasBlockingWork) {
          const confirmed = args.force === true && consumeConfirmToken(args.confirmToken, 'force_stop', sp.id)
          if (!confirmed) {
            const token = issueConfirmToken('force_stop', sp.id)
            return okRes(
              `[需要用户二次确认] 工作空间「${sp.name}」${activity.unknown ? '未能确认空闲状态' : '当前存在活跃任务或已启用的定时任务'}，不能直接强制关闭。请先向用户展示下方阻塞明细并获明确同意后，再携带 force: true 与 confirmToken 再次调用。`,
              {
                requiresConfirmation: true,
                confirmToken: token,
                expiresInSeconds: Math.round(CONFIRM_TOKEN_TTL_MS / 1000),
                spaceId: sp.id,
                spaceName: sp.name,
                activity,
              },
            )
          }
          const stopped = await hostManager.stop(sp.id, { force: true })
          return okRes(`已凭二次确认令牌强制关闭工作空间「${sp.name}」`, { runtime: stopped })
        }
        const stopped = await hostManager.stop(sp.id, { force: false })
        return okRes(`已停止工作空间「${sp.name}」`, { runtime: stopped })
      }

      return errRes(`不支持的生命周期动作: ${args.action}`)
    },
  )

  // ── 6. workspaces_archive_delete ──────────────────────────────────────────
  regTool(
    'workspaces_archive_delete',
    '归档、取消归档或软删除工作空间（软删除仅移入回收区，绝对不删项目代码与项目台账；软删除强制要求先向用户确认并带一次性 confirmToken 二次调用）。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '工作空间 ID（必填）' },
        action: { type: 'string', enum: ['archive', 'unarchive', 'soft_delete'], description: '归档/取消归档/软删除' },
        confirmToken: { type: 'string', description: '软删除必须提供的一次性二次确认令牌' },
      },
      required: ['spaceId', 'action'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)

      if (args.action === 'unarchive') {
        const updated = registry.update(sp.id, { archived: false })
        return okRes(`已取消归档工作空间「${updated.name}」`, { space: updated })
      }
      if (args.action === 'archive') {
        const activity = await hostManager.inspectSpaceActivity(sp.id)
        if (activity.hasBlockingWork) {
          return errRes(`空间「${sp.name}」当前有活跃任务或启用定时任务，请先停止该空间再归档`)
        }
        await hostManager.stop(sp.id, { force: false }).catch(() => {})
        const updated = registry.update(sp.id, { archived: true })
        return okRes(`已归档工作空间「${updated.name}」`, { space: updated })
      }
      if (args.action === 'soft_delete') {
        if (!consumeConfirmToken(args.confirmToken, 'soft_delete', sp.id)) {
          const token = issueConfirmToken('soft_delete', sp.id)
          const disk = registry.measureSpaceDisk(sp.id)
          const rt = hostManager.getStatus(sp.id)
          return okRes(
            `[需要用户二次确认] 软删除工作空间「${sp.name}」(${sp.id}) 将停止其运行实例并将空间配置与会话移入回收区（项目代码目录 ${sp.primaryDir} 与项目台账完整保留不删）。请先向用户确认，得到同意后再带 confirmToken 调用一次。`,
            {
              requiresConfirmation: true,
              confirmToken: token,
              expiresInSeconds: Math.round(CONFIRM_TOKEN_TTL_MS / 1000),
              spaceId: sp.id,
              spaceName: sp.name,
              primaryDir: sp.primaryDir,
              runtimeState: rt.state,
              diskBytes: disk.bytes,
            },
          )
        }
        await hostManager.stop(sp.id, { force: true }).catch(() => {})
        const delRes = registry.remove(sp.id)
        return okRes(`已软删除工作空间「${sp.name}」并移入回收区（项目代码与台账完好保留）`, delRes)
      }
      return errRes(`不支持的动作: ${args.action}`)
    },
  )

  // ── 7. workspaces_templates ───────────────────────────────────────────────
  regTool(
    'workspaces_templates',
    '工作空间模板全生命周期管理：列出模板、查看详情、将已有空间存为全 12 维模板、凭空创建通用模板、脱敏导出 JSON、导入模板或删除模板（删除需 confirmToken 二次确认）。',
    {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'save_from_space', 'create_standalone', 'export_sanitized', 'import', 'delete'] },
        name: { type: 'string', description: '模板名称' },
        spaceId: { type: 'string', description: 'save_from_space / export_sanitized 时的源空间 ID' },
        description: { type: 'string', description: '模板说明' },
        includeAppSettings: { type: 'boolean', description: 'save_from_space 时是否包含空间独立 App 设置与预设（默认 true）' },
        template: { type: 'object', description: 'create_standalone 或 import 时的模板对象' },
        confirmToken: { type: 'string', description: 'delete 时的一次性确认令牌' },
      },
      required: ['action'],
    },
    async (args) => {
      if (args.action === 'list') {
        const list = registry.listTemplates()
        return okRes(`当前共有 ${list.length} 个工作空间模板`, { templates: list })
      }
      if (args.action === 'get') {
        const tpl = registry.getTemplate(args.name)
        if (!tpl) return errRes(`未找到模板: ${args.name}`)
        return okRes(`已读取模板「${tpl.name}」`, { template: tpl })
      }
      if (args.action === 'save_from_space') {
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到源空间: ${args.spaceId}`)
        const tplName = String(args.name || `${sp.name}模板`).trim()
        const appSettings = args.includeAppSettings !== false
          ? captureSpaceAppSettings({ mainHome, spaceId: sp.id })
          : null
        const saved = registry.saveTemplate(tplName, {
          ...sp,
          description: typeof args.description === 'string' ? args.description : '',
          sourceSpaceId: sp.id,
          sourceSpaceName: sp.name,
          appSettings,
        })
        return okRes(`已将工作空间「${sp.name}」全部配置存为模板「${saved.name}」`, { template: saved })
      }
      if (args.action === 'create_standalone') {
        const tplName = String(args.name || args.template?.name || '').trim()
        if (!tplName) return errRes('缺少模板名称 name')
        const saved = registry.saveTemplate(tplName, {
          ...(args.template || {}),
          ...(typeof args.description === 'string' ? { description: args.description } : {}),
        })
        return okRes(`已独立创建通用工作空间模板「${saved.name}」`, { template: saved })
      }
      if (args.action === 'export_sanitized') {
        if (!args.spaceId) return errRes('缺少 spaceId')
        const exported = registry.exportTemplate(args.spaceId)
        return okRes(`已导出空间脱敏模板（已自动剥离敏感环境变量与本机路径）`, { template: exported })
      }
      if (args.action === 'import') {
        if (!args.template || typeof args.template !== 'object') return errRes('缺少 template 对象')
        const imported = registry.importTemplate({ ...args.template, name: args.name || args.template.name }, null)
        return okRes(`已导入模板「${imported.templateName}」`, imported)
      }
      if (args.action === 'delete') {
        const tplName = String(args.name || '').trim()
        if (!tplName) return errRes('缺少模板名称 name')
        if (!consumeConfirmToken(args.confirmToken, 'delete_template', tplName)) {
          const token = issueConfirmToken('delete_template', tplName)
          return okRes(
            `[需要用户二次确认] 确定删除工作空间模板「${tplName}」？请先询问用户并在获得同意后携带 confirmToken 再次调用。`,
            { requiresConfirmation: true, confirmToken: token, templateName: tplName },
          )
        }
        const del = registry.deleteTemplate(tplName)
        return okRes(`已删除模板「${tplName}」`, del)
      }
      return errRes(`不支持的模板动作: ${args.action}`)
    },
  )

  // ── 8. workspaces_events ──────────────────────────────────────────────────
  regTool(
    'workspaces_events',
    '访问大厅「变更审批与历史中心」：查看跨空间待审批事件、查询过往审批历史记录、执行某条审批动作或重置忽略项。',
    {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'history', 'resolve', 'reset_dismissed', 'clear_history'] },
        eventId: { type: 'string', description: 'resolve 时的事件 ID' },
        actionId: { type: 'string', description: 'resolve 时选定的动作 ID（来自 list 返回的 actions）' },
        actionLabel: { type: 'string', description: 'resolve 时的中文动作说明（记入历史）' },
        spaceId: { type: 'string', description: 'resolve 时的关联空间 ID' },
        payload: { type: 'object', description: 'resolve 时透传的事件 payload' },
        limit: { type: 'number', description: 'history 返回最大条数（默认 50）' },
      },
      required: ['action'],
    },
    async (args) => {
      const anchor = getInstallAnchor()
      if (args.action === 'list') {
        const mcpCatalog = collectMcpCatalog(ctx, mainHome)
        const res = scanWorkspaceEvents({ mainHome, registry, hostManager, mcpCatalog, installAnchor: anchor })
        return okRes(`当前共有 ${res.total} 条待审批变更事件，历史记录 ${res.history.length} 条`, res)
      }
      if (args.action === 'history') {
        const history = registry.getEventHistory(args.limit || 50)
        return okRes(`已读取最近 ${history.length} 条过往审批历史记录`, { history })
      }
      if (args.action === 'resolve') {
        if (!args.eventId || !args.actionId) return errRes('resolve 必须提供 eventId 与 actionId')
        const res = await resolveWorkspaceEvent({
          eventId: args.eventId,
          actionId: args.actionId,
          actionLabel: args.actionLabel || args.actionId,
          spaceId: args.spaceId || null,
          payload: args.payload || {},
          mainHome,
          registry,
          hostManager,
          installAnchor: anchor,
          rollbackFn: rollbackLastProfileSnapshot,
        })
        return res.ok ? okRes(res.message || '审批执行成功', res) : errRes(res.error || '审批执行失败')
      }
      if (args.action === 'reset_dismissed') {
        registry.resetDismissedEvents()
        return okRes('已重置全部忽略事件，下次 list 将重新扫描')
      }
      if (args.action === 'clear_history') {
        registry.clearEventHistory()
        return okRes('已清空过往审批历史记录')
      }
      return errRes(`不支持的动作: ${args.action}`)
    },
  )

  // ── 9. workspaces_doctor ──────────────────────────────────────────────────
  regTool(
    'workspaces_doctor',
    '空间体检医生（Space Doctor）：对单个或全部工作空间做 8 维深度体检并自动将报告持久化保存到插件专属目录（大厅第 6 项「空间体检医生」可直接可视化查看全部历史报告）；也支持列出或读取任意过往历史体检报告。默认严格只读；仅当用户同意后显式传 autoFix: true 或 fixActions 才执行安全修复。',
    {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['run', 'list_reports', 'get_report'], description: '操作类型（默认 run 执行体检并归档报告）' },
        reportId: { type: 'string', description: 'action="get_report" 时必填：历史体检报告 ID' },
        limit: { type: 'number', description: 'action="list_reports" 时返回条数（默认 30）' },
        spaceId: { type: 'string', description: '可选：指定体检或筛选单个空间 ID；留空覆盖全部未归档空间' },
        autoFix: { type: 'boolean', description: '是否执行体检建议的全部安全修复（默认 false 只读）' },
        fixActions: {
          type: 'array',
          items: { type: 'string', enum: ['clean_stale_locks', 'prune_missing_plugins', 'convert_offline_mcps', 'regenerate_profile', 'rollback_snapshot', 'safe_mode_restart'] },
          description: '可选：仅执行指定的修复动作列表',
        },
      },
    },
    async (args) => {
      const action = args.action || (args.reportId ? 'get_report' : 'run')
      if (action === 'list_reports') {
        const list = listDoctorReports(mainHome, { spaceId: args.spaceId || null, limit: args.limit || 30 })
        return okRes(`已读取插件目录内 ${list.length} 份历史体检报告`, { reports: list })
      }
      if (action === 'get_report') {
        const rep = getDoctorReport(mainHome, args.reportId)
        if (!rep) return errRes(`未找到体检报告: ${args.reportId}`)
        return okRes(`已读取历史体检报告 ${rep.reportId}（${rep.checkedAt}，健康度：${rep.overallHealth}）`, rep)
      }
      const anchor = getInstallAnchor()
      const mcpCatalog = collectMcpCatalog(ctx, mainHome)
      const report = await runSpaceDoctor({
        mainHome,
        registry,
        hostManager,
        mcpCatalog,
        installAnchor: anchor,
        spaceId: args.spaceId || null,
        autoFix: Boolean(args.autoFix),
        fixActions: Array.isArray(args.fixActions) ? args.fixActions : null,
        source: 'ai-tool',
        persist: true,
      })
      return okRes(
        `已完成 ${report.checkedCount} 个空间的深度体检并归档报告 ${report.reportId}（整体健康度：${report.overallHealth}${report.appliedFixes ? `，已执行 ${report.appliedFixes.length} 项修复` : '，只读模式'}；可在大厅「空间体检医生」页面可视化查看）`,
        report,
      )
    },
  )

  // ── 10. workspaces_sessions ───────────────────────────────────────────────
  regTool(
    'workspaces_sessions',
    '跨空间会话浏览、关键词全文搜索与对话历史读取（无论目标空间运行中还是休眠态均可直接检索，弥补官方会话搜索不穿透隔离空间的局限；方便主界面挑选已有对话进行委托或查阅进展）。',
    {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'search', 'read'], description: '操作类型（默认 list；传 query 时自动按 search 处理；传 sessionId 且 action=read 时读取最近消息）' },
        spaceId: { type: 'string', description: '可选：限定某个工作空间 ID；list/search 留空则跨全部工作空间检索' },
        query: { type: 'string', description: '关键词搜索（空格分隔多词，匹配标题、cwd 与全部对话正文）' },
        sessionId: { type: 'string', description: 'action="read" 时必填：要读取的会话 ID' },
        limit: { type: 'number', description: 'list/search 返回最大条数（默认 25）' },
        lastMessages: { type: 'number', description: 'action="read" 返回最近消息条数（默认 12，最大 40）' },
      },
    },
    async (args) => {
      const action = args.action || (args.sessionId ? 'read' : (args.query ? 'search' : 'list'))
      if (action === 'read') {
        if (!args.spaceId || !args.sessionId) return errRes('读取对话详情必须同时提供 spaceId 与 sessionId')
        const sp = registry.get(args.spaceId)
        if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
        const detail = readSpaceSessionHistory({
          mainHome,
          spaceId: sp.id,
          sessionId: args.sessionId,
          lastMessages: args.lastMessages || 12,
        })
        if (!detail) return errRes(`未在空间「${sp.name}」找到会话: ${args.sessionId}`)
        return okRes(`已读取空间「${sp.name}」会话「${detail.title}」（共 ${detail.messageCount} 条消息，展示最近 ${detail.recentMessages.length} 条）`, detail)
      }

      const targetSpaces = args.spaceId
        ? [registry.get(args.spaceId)].filter(Boolean)
        : registry.list({ includeArchived: false })
      if (args.spaceId && targetSpaces.length === 0) return errRes(`未找到工作空间: ${args.spaceId}`)

      const maxLimit = Math.max(1, Math.min(100, Number(args.limit) || 25))
      const all = []
      for (const sp of targetSpaces) {
        const rt = hostManager.getStatus(sp.id)
        const rows = scanSpaceSessionsFromDisk({
          mainHome,
          spaceId: sp.id,
          spaceName: sp.name,
          query: args.query || '',
          limit: maxLimit,
        })
        for (const r of rows) {
          all.push({ ...r, spaceRuntimeState: rt.state })
        }
      }
      all.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      const sliced = all.slice(0, maxLimit)
      return okRes(
        `跨空间会话${args.query ? `搜索 "${args.query}"` : '列表'}共命中 ${sliced.length} 条对话（覆盖 ${targetSpaces.length} 个空间）`,
        { sessions: sliced },
      )
    },
  )

  // ── 11. workspaces_delegate ───────────────────────────────────────────────
  regTool(
    'workspaces_delegate',
    '跨空间远程委托派发：向指定专业工作空间发送任务执行（支持新建委托会话或传入已有 sessionId 在原对话中继续追问；目标空间休眠时自动按需拉起且不设自动休眠；同步默认等待 180 秒可调至 600 秒，超时不中断而是平滑返回 sessionId 供后续查进度；支持同时并行委托多个不同空间；绝不抢切前端视图）。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '目标工作空间 ID（必填）' },
        prompt: { type: 'string', description: '要派发给目标空间执行的任务说明 / 提示词（必填）' },
        sessionId: { type: 'string', description: '可选：目标空间已有会话 ID（可先用 workspaces_sessions 查找）；留空则新建一条委托会话' },
        title: { type: 'string', description: '新建委托会话时的自定义标题（可选）' },
        cwd: { type: 'string', description: '新建会话的工作目录（可选，默认使用该空间主目录）' },
        agentPreset: { type: 'string', description: '可选：指定目标空间的 Agent 预设名' },
        mode: { type: 'string', enum: ['sync', 'async'], description: 'sync（默认，等待完成或超时平滑转异步）或 async（派发后立刻返回 sessionId）' },
        waitSeconds: { type: 'number', description: 'sync 模式等待秒数（默认 180，范围 5–600）' },
      },
      required: ['spaceId', 'prompt'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
      if (sp.archived) return errRes(`工作空间「${sp.name}」已归档，请先取消归档再委托`)
      const prompt = String(args.prompt || '').trim()
      if (!prompt) return errRes('prompt 不能为空')

      let autoStarted = false
      const rtBefore = hostManager.getStatus(sp.id)
      if (rtBefore.state === 'keepalive') {
        await hostManager.start(sp.id, { safeMode: rtBefore.safeMode })
      } else if (rtBefore.state !== 'running') {
        await hostManager.start(sp.id, { safeMode: false })
        autoStarted = true
      }

      const waitMs = Math.max(5, Math.min(600, Number(args.waitSeconds) || 180)) * 1000
      const mode = args.mode === 'async' ? 'async' : 'sync'
      const delRes = await callSpaceInternalDelegate({
        hostManager,
        spaceId: sp.id,
        pluginName,
        subroute: 'run',
        method: 'POST',
        body: {
          prompt,
          sessionId: args.sessionId || '',
          title: args.title || '',
          cwd: args.cwd || '',
          agentPreset: args.agentPreset || '',
          mode,
          waitMs,
        },
        timeoutMs: waitMs + 20_000,
      })

      const statusNote = delRes.status === 'completed'
        ? '已完成并拿回回复'
        : delRes.status === 'input-required' ? '正在等待用户输入，请查看 pendingInput'
        : delRes.status === 'error' ? '执行失败，请查看 error'
        : (delRes.timedOut
            ? `已等待 ${Math.round(waitMs / 1000)}s 仍在执行中（未中断，可用 workspaces_delegate_status 凭 sessionId 继续查询）`
            : '已异步派发执行中（可用 workspaces_delegate_status 查询进度与结果）')

      return okRes(
        `已向工作空间「${sp.name}」${delRes.createdNew ? '新建委托会话' : '续聊已有会话'} (${delRes.sessionId})：${statusNote}${autoStarted ? '（该空间原为休眠，已自动拉起且不设自动休眠）' : ''}`,
        {
          ...delRes,
          spaceName: sp.name,
          autoStarted,
        },
      )
    },
  )

  // ── 12. workspaces_delegate_status ────────────────────────────────────────
  regTool(
    'workspaces_delegate_status',
    '查询、继续等待或拉取跨空间远程委托任务的执行状态与最新回复正文（也可中止指定委托会话的当前回合）。',
    {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: '目标工作空间 ID（必填）' },
        sessionId: { type: 'string', description: '委托会话 ID（必填）' },
        action: { type: 'string', enum: ['status', 'wait', 'abort'], description: 'status（立即查状态与回复，默认）/ wait（继续等待完成）/ abort（尝试中止当前回合）' },
        waitSeconds: { type: 'number', description: 'action="wait" 时的等待秒数（默认 60，最大 600）' },
        afterSeq: { type: 'number', description: '上次返回的 afterSeq（可选）' },
        lastMessages: { type: 'number', description: '附带返回的最近消息条数（默认 6）' },
      },
      required: ['spaceId', 'sessionId'],
    },
    async (args) => {
      const sp = registry.get(args.spaceId)
      if (!sp) return errRes(`未找到工作空间: ${args.spaceId}`)
      const action = args.action || 'status'
      const rt = hostManager.getStatus(sp.id)
      const isLive = ['running', 'keepalive'].includes(rt.state)

      if (!isLive) {
        if (action === 'abort') return errRes(`工作空间「${sp.name}」当前未运行，无需中止`)
        const disk = readSpaceSessionHistory({
          mainHome,
          spaceId: sp.id,
          sessionId: args.sessionId,
          lastMessages: args.lastMessages || 6,
        })
        if (!disk) return errRes(`空间「${sp.name}」当前未运行，且磁盘未找到会话 ${args.sessionId}`)
        const last = disk.recentMessages.at(-1)
        const cursor = Number.isFinite(args.afterSeq) ? args.afterSeq : -1
        const lastAss = last?.role === 'assistant' && (last.seq == null ? cursor < 0 : last.seq > cursor) ? last : null
        return okRes(`空间「${sp.name}」当前已休眠，已从磁盘读取会话「${disk.title}」最新记录`, {
          spaceId: sp.id,
          spaceName: sp.name,
          sessionId: disk.sessionId,
          status: 'stopped',
          afterSeq: Math.max(cursor, last?.seq ?? -1),
          reply: lastAss?.text || '',
          recentMessages: disk.recentMessages,
        })
      }

      if (action === 'abort') {
        const res = await callSpaceInternalDelegate({
          hostManager,
          spaceId: sp.id,
          pluginName,
          subroute: 'abort',
          method: 'POST',
          body: { sessionId: args.sessionId },
          timeoutMs: 15_000,
        })
        return okRes(res.message || '已发送中止请求', { ...res, spaceName: sp.name })
      }

      const waitMs = action === 'wait'
        ? Math.max(5, Math.min(600, Number(args.waitSeconds) || 60)) * 1000
        : 0
      const res = await callSpaceInternalDelegate({
        hostManager,
        spaceId: sp.id,
        pluginName,
        subroute: 'status',
        method: 'POST',
        body: {
          sessionId: args.sessionId,
          waitMs,
          afterSeq: Number.isFinite(Number(args.afterSeq)) ? Number(args.afterSeq) : -1,
          lastMessages: args.lastMessages || 6,
        },
        timeoutMs: waitMs + 20_000,
      })
      return okRes(`空间「${sp.name}」委托会话 ${args.sessionId} 当前状态：${res.status}`, {
        ...res,
        spaceName: sp.name,
      })
    },
  )

  return {
    toolNames: [...MAIN_ORCHESTRATOR_TOOLS],
    dispose() {
      for (const off of disposers.splice(0)) {
        try { off() } catch {}
      }
      confirmTokens.clear()
    },
  }
}
