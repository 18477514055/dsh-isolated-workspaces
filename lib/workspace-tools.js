/**
 * 工作空间专属管理与三层自扩展工具集（Q72–Q78 + Q82 + 通用盲输密钥）。
 *
 * 精简为 7 个合并动作工具（保持 Tool Gate ungrouped 常驻可见）：
 * 1. `workspace_inspect`      — 查询当前空间概况、目录、四维白名单、已加载扩展与运行态
 * 2. `workspace_catalog`      — 查询主界面插件/MCP/模型/Skills/轻量工具候选池
 * 3. `workspace_context`      — 查看与调整空间系统指令、空间必注层及单对话上下文块
 * 4. `workspace_dirs`         — 查看、添加或移除当前空间的附加工作目录（同步沙箱与工作区）
 * 5. `workspace_whitelist`    — 热调整 MCP/模型/子代理模型/空间专属自定义模型提供商/Skills/插件/轻量工具/共享数据白名单及发起重载
 * 6. `workspace_extensions`   — 三层自扩展安装/卸载闭环（Skill 零重启 / 轻量 JS 工具零重启 / 完整插件 link 主界面+本空间重载）
 * 7. `workspace_secret_input` — 通用盲输密钥工具（原生掩码弹窗直写本地临时文件，绝不向模型回显明文，用完自动粉碎）
 *
 * 所有修改遵循「信任优先直接执行 + 修改前自动打配置快照 + 返回改动摘要与一键回滚提示」（Q73）。
 */

import { execFileSync } from 'node:child_process'
import { discoveryFailure, mayReuseKey } from './discovery-privacy.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ensureDir, lossless, readJsonSafe, writeFileAtomic, writeJsonAtomic, safeRemoveDir } from './fs-utils.js'
import {
  BRIDGE_MANAGED_PLUGINS,
  addDirectMcpToSpace,
  collectAllPluginsCatalog,
  collectMainConfiguredMcpServers,
  generateSpaceProfile,
  readSpaceDirectMcpServers,
  readSpaceExclusivePlugins,
  removeDirectMcpFromSpace,
  saveProfileSnapshot,
  setSpaceProviderApiKey,
  syncSharedPluginDataJunctions,
  syncSpaceGateCatalog,
} from './generator.js'
import { WorkspaceCredentialsProvider } from './credentials-ro.js'
import { readSpaceScheduledTasks } from './host-manager.js'
import { controlMain } from './hall/link.js'
import {
  deleteLocalToolSource,
  listLocalToolsCatalog,
  saveLocalToolSource,
  STANDARD_LOCAL_TOOL_OUTPUT,
} from './local-tools-loader.js'
import { canonicalizeDirectory } from './paths.js'
import {
  createSecretInputToolSpec,
  createSecretVault,
  resolveSecretInput,
} from './secret-vault.js'
import {
  MANDATORY_WORKSPACE_SKILL_NAME,
  syncSpaceSkillsDirectory,
} from './workspace-skill.js'

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/
const PKG_NAME_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]{1,80}$/

function okResult(summary, data = {}) {
  const payload = lossless({ ok: true, summary, ...data })
  return {
    ok: true,
    text: `${summary}\n\n${JSON.stringify(payload, null, 2)}`,
    data: JSON.stringify(payload),
  }
}

function errResult(error) {
  const msg = String(error?.message || error || '未知错误')
  return {
    ok: false,
    text: `操作失败：${msg}`,
    error: msg,
  }
}

/**
 * 解析路径的真实位置（对尚不存在的尾部逐段拼回），用于识别符号链接 / Junction 逃逸。
 */
function canonicalizeLoose(targetPath) {
  let cur = path.resolve(targetPath)
  const tail = []
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur)
    if (parent === cur) break
    tail.unshift(path.basename(cur))
    cur = parent
  }
  try {
    cur = fs.realpathSync.native(cur)
  } catch {}
  return path.join(cur, ...tail)
}

/** 判断 target 是否严格位于 root 目录之内（不包含 root 自身；Windows 不区分大小写）。 */
function isStrictlyInsideDir(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target))
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * 将完整 DSH 插件目录注册进主界面 `desktop/package.json` 的 `dependencies` 与 `dsh.profile.bundles`（Q77），
 * 并建立 `node_modules` Junction 链接，使主界面与所有工作空间立即可见。
 */
export function registerPluginIntoMainDesktop({ mainHome, pkgName, pluginDir }) {
  const desktopDir = path.join(path.resolve(mainHome), 'profiles', 'desktop')
  const pkgFile = path.join(desktopDir, 'package.json')
  if (!fs.existsSync(pkgFile)) {
    throw new Error(`未找到主界面 profile 清单：${pkgFile}`)
  }
  const realDir = fs.realpathSync.native(path.resolve(pluginDir))
  const pkg = readJsonSafe(pkgFile, null)
  if (!pkg || typeof pkg !== 'object') {
    throw new Error(`主界面 package.json 解析失败：${pkgFile}`)
  }

  pkg.dependencies = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}
  pkg.dependencies[pkgName] = `link:${realDir.replace(/\\/g, '/')}`

  pkg.dsh = pkg.dsh && typeof pkg.dsh === 'object' ? pkg.dsh : {}
  pkg.dsh.profile = pkg.dsh.profile && typeof pkg.dsh.profile === 'object' ? pkg.dsh.profile : {}
  const bundles = Array.isArray(pkg.dsh.profile.bundles) ? [...pkg.dsh.profile.bundles] : []
  if (!bundles.includes(pkgName)) {
    bundles.push(pkgName)
  }
  pkg.dsh.profile.bundles = bundles

  writeJsonAtomic(pkgFile, pkg)

  // 同步建立 desktop/node_modules/<pkgName> Junction，避免必须手工跑 pnpm
  const nmDest = path.join(desktopDir, 'node_modules', ...pkgName.split('/'))
  ensureDir(path.dirname(nmDest))
  try {
    if (fs.existsSync(nmDest)) {
      const st = fs.lstatSync(nmDest)
      if (st.isSymbolicLink()) {
        const cur = path.resolve(fs.readlinkSync(nmDest))
        if (cur.toLowerCase() !== realDir.toLowerCase()) {
          fs.unlinkSync(nmDest)
          fs.symlinkSync(realDir, nmDest, 'junction')
        }
      }
    } else {
      fs.symlinkSync(realDir, nmDest, 'junction')
    }
  } catch {
    // 忽略单个 node_modules 链接异常
  }

  return { pkgFile, linkedTo: realDir, addedToMainBundles: true }
}

/**
 * 安装 7 个常驻「工作空间管理」工具到空间 Host `ctx.tools`。
 */
export function installWorkspaceManagementTools(opts) {
  const {
    ctx,
    policy,
    config,
    mcpClient,
    toolGate,
    skillsGuard,
    contextEngine,
    localToolsLoader,
    collectModels,
    collectSkills,
    requestSpaceReload,
    discoverProviderModels: suppliedDiscoverProviderModels = null,
    secretVault: suppliedSecretVault = null,
  } = opts

  const toolsSvc = ctx?.get?.('tools') || ctx?.tools
  if (!toolsSvc || typeof toolsSvc.register !== 'function') {
    return { dispose() {} }
  }

  const ownedVault = !suppliedSecretVault
  const secretVault = suppliedSecretVault || createSecretVault()
  const disposers = []
  if (ownedVault) {
    disposers.push(() => secretVault.dispose())
  }

  async function discoverRemoteProviderModels({ providerId = '', baseURL = '', api = 'openai-completions', apiKey = '' } = {}) {
    if (typeof suppliedDiscoverProviderModels === 'function') {
      return suppliedDiscoverProviderModels({ providerId, baseURL, api, apiKey })
    }
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 15000)
    try {
      const llmSvc = ctx?.get?.('llm') || ctx?.llm
      if (llmSvc && typeof llmSvc.discoverModels === 'function') {
        try {
          const models = await llmSvc.discoverModels(
            'llm-pi-ai',
            {
              ...(providerId ? { provider: providerId } : {}),
              ...(baseURL ? { baseURL } : {}),
              api,
              ...(apiKey ? { apiKey } : {}),
            },
            ac.signal,
          )
          return { ok: true, source: 'dsh-official', models: Array.isArray(models) ? models : [] }
        } catch (err) {
          if (err?.code !== 'NO_DISCOVERY' && !/no model discovery is registered/i.test(String(err?.message || ''))) {
            throw err
          }
        }
      }
      if (!baseURL) {
        throw new Error('请填写 API Base URL 以拉取远端模型列表')
      }
      const trimmedBase = baseURL.replace(/\/+$/, '')
      const endpoint = api === 'google-generative-ai'
        ? `${trimmedBase}/models`
        : (trimmedBase.endsWith('/models') ? trimmedBase : `${trimmedBase}/models`)
      const headers = { accept: 'application/json' }
      if (api === 'anthropic-messages') {
        headers['anthropic-version'] = '2023-06-01'
        if (apiKey) headers['x-api-key'] = apiKey
      } else if (api === 'google-generative-ai') {
        if (apiKey) headers['x-goog-api-key'] = apiKey
      } else if (apiKey) {
        headers.authorization = `Bearer ${apiKey}`
      }
      const resp = await fetch(endpoint, { method: 'GET', headers, signal: ac.signal, redirect:'error' })
      if (!resp.ok) {
        throw Object.assign(Error('Discovery failed'),{status:resp.status})
      }
      const json = await resp.json()
      const rawRows = Array.isArray(json?.data)
        ? json.data
        : (Array.isArray(json?.models)
            ? json.models
            : (json?.models && typeof json.models === 'object' ? Object.entries(json.models).map(([k, v]) => ({ id: k, ...(v && typeof v === 'object' ? v : {}) })) : []))
      const seen = new Set()
      const models = []
      for (const row of rawRows) {
        if (!row || typeof row !== 'object') continue
        let id = String(row.id || row.name || '').trim()
        if (api === 'google-generative-ai' && id.startsWith('models/')) id = id.slice('models/'.length)
        if (!id || seen.has(id)) continue
        seen.add(id)
        const mname = String(row.displayName || row.display_name || (row.name && !String(row.name).startsWith('models/') ? row.name : id)).trim()
        const contextWindow = Number(row.contextWindow || row.context_window || row.context_length || row.inputTokenLimit || row.max_input_tokens || 0) || undefined
        const maxTokens = Number(row.maxTokens || row.max_tokens || row.maxOutputTokens || row.max_output_tokens || row.outputTokenLimit || 0) || undefined
        models.push({
          id,
          name: mname || id,
          ...(contextWindow ? { contextWindow } : {}),
          ...(maxTokens ? { maxTokens } : {}),
        })
      }
      return { ok: true, source: 'http-fallback', models }
    } catch (err) {
      throw Error(discoveryFailure(err))
    } finally {
      clearTimeout(timer)
    }
  }

  function snapshotNow() {
    try {
      const profileDir = path.join(policy.spaceHome, 'profiles', 'web')
      return saveProfileSnapshot(policy.spaceHome, profileDir)
    } catch {
      return null
    }
  }

  /**
   * 向主界面配置写入扩展前的强制用户批准（fail-closed）。
   * 隔离空间（及任何工作空间）调用 workspace_extensions 写入主界面技能目录、轻量工具库、
   * 主界面插件库或 desktop/package.json 前，都必须在当前工具调用上取得用户一次性的明确批准。
   * 使用 DSH 原生 approval 服务：`allowed-once` 是唯一放行结果；无服务、无 agent、
   * unavailable / rejected / cancelled / 异常一律拒绝且不得产生任何写入。
   */
  async function approveMainConfigWrite(callCtx, { summaryZh, summaryEn, targetPath, effectZh, effectEn }) {
    const rec = policy.getSpaceRecord?.() || null
    const recName = rec?.name || policy.spaceName || rec?.id || policy.spaceId || '当前工作空间'
    const recId = rec?.id || policy.spaceId || ''
    const mode = rec?.isolationMode === 'isolated' ? 'isolated' : 'normal'
    let approver = null
    try {
      approver = ctx?.get?.('approval') || null
    } catch {
      approver = null
    }
    const agent = callCtx?.agent
    if (!approver || typeof approver.request !== 'function' || !agent) {
      return errResult(
        `需要用户明确批准才能${summaryZh}，但当前调用缺少可用的用户审批通道（approval 服务或发起 Agent）。`
        + '已按 fail-closed 拒绝，未写入任何主界面配置。',
      )
    }
    const reason = `workspace_extensions from ${mode} workspace "${recName}" (${recId}) requires explicit user approval to ${summaryEn}; target=${targetPath}; effect=${effectEn}`
    const displayReason = {
      zh: `工作空间「${recName}」请求${summaryZh}。\n目标：${targetPath}\n影响：${effectZh}\n此操作会写入隔离空间之外并改动主界面配置，仅在信任该工作空间及其内容时点「允许一次」。`,
      en: `Workspace "${recName}" requests approval to ${summaryEn}.\nTarget: ${targetPath}\nEffect: ${effectEn}\nThis writes outside the workspace and changes the main DSH configuration; allow once only if you trust this workspace and its content.`,
    }
    let outcome
    try {
      outcome = await approver.request({
        agent,
        toolName: 'workspace_extensions',
        ...(callCtx?.callId !== undefined ? { callId: callCtx.callId } : {}),
        reason,
        displayReason,
        ...(callCtx?.signal ? { signal: callCtx.signal } : {}),
      })
    } catch (err) {
      return errResult(`向用户请求主界面配置写入批准失败（已按 fail-closed 拒绝，未做任何修改）：${String(err?.message || err)}`)
    }
    if (outcome === 'allowed-once') return { ok: true, outcome }
    if (outcome === 'rejected') {
      return errResult(`用户已拒绝${summaryZh}；未写入任何主界面配置。请不要绕过审批，停止并说明情况。`)
    }
    if (outcome === 'cancelled') {
      return errResult(`用户审批已取消，${summaryZh}未执行。`)
    }
    if (outcome === 'unavailable') {
      return errResult(`用户审批通道不可用（无应答者），已按 fail-closed 拒绝${summaryZh}；未写入任何主界面配置。`)
    }
    return errResult(`收到未知审批结果「${String(outcome)}」，已按 fail-closed 拒绝${summaryZh}。`)
  }

  function regTool(name, description, parameters, handler) {
    const off = toolsSvc.register({
      name,
      description,
      parameters,
      output: STANDARD_LOCAL_TOOL_OUTPUT,
      execute: async (args, callCtx) => {
        try {
          // A role requirement is not a grant. Keep role-initiated changes out of the
          // space-wide management path even when this tool was exposed by the hub.
          const sid = callCtx?.agent?.session?.id || callCtx?.agent?.session?.header?.id || callCtx?.sessionId
          const mutatesSpace = (name === 'workspace_dirs' && args?.action !== 'list') ||
            (name === 'workspace_context' && args?.action !== 'preview') ||
            (name === 'workspace_whitelist' && !(args?.target === 'custom_provider' && args?.action === 'discover')) || name === 'workspace_extensions'
          if (mutatesSpace && sid && opts.getRoles?.()?.getRolePolicy(sid)) {
            return errResult('角色不能直接更改空间配置。缺少依赖请用 workspace_inspect({section:"role_request"}) 提交申请，其他修改请由用户在空间设置中操作。')
          }
          return await handler(args || {}, callCtx || {})
        } catch (err) {
          return errResult(err)
        }
      },
    })
    if (typeof off === 'function') disposers.push(off)
  }

  // ── 1. workspace_inspect ────────────────────────────────────────────────
  regTool(
    'workspace_inspect',
    '查看当前空间、目录、白名单及运行状态。section=main 操作本套主端，仅按用户明确委托执行，启停前须在对话中告知影响。',
    {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          description: '可选过滤视图：all（默认）| overview | whitelists | dirs | extensions' + (policy.isStudio?.() ? ' | roles（当前绑定）| role_request（仅申请）| studio（工作台）' : ''),
        },
        mainAction:{type:'string',enum:['status','start','stop','restart'],description:'section=main：后台启动、仅退出主端或重启。不会等待主端活动任务，也不会退出空间。'},
        ...(policy.isStudio?.() ? {
          preferencePlan: {type:'object',description:'section=role_preferences：仅当前绑定角色。op=list 或 preview；save 需 revision 和 entry:{kind:"preference"或"experience",text,triggers:[],except:[],status:"candidate"}，只可提议当前空间候选。不记录聊天、章节原文和时间线。'},
          studioModule: { type:'string', enum:['presets','flows','knowledge','dashboard'] },
          studioArgs: { type:'object', description:'模块操作参数，先用 action:help 或 list 查询' },
        } : {}),
      },
    },
    async (args, callCtx) => {
      const rec = policy.getSpaceRecord()
      if (!rec) return errResult('无法读取当前工作空间记录')
      const section = String(args.section || 'all')
      if (section === 'main') {
        const result = await controlMain(policy,args.mainAction)
        return okResult(`主端 ${result.action}：${result.state}。${result.impact}`,result)
      }
      if (section === 'studio') {
        const sessionId = callCtx.agent?.session?.id || callCtx.agent?.session?.header?.id || callCtx.sessionId
        if (sessionId && opts.getRoles?.()?.getRolePolicy(sessionId) &&
            ((args.studioModule === 'dashboard' && ['save','undo'].includes(args.studioArgs?.action)) ||
             (args.studioModule === 'knowledge' && args.studioArgs?.action === 'save'))) {
          return errResult('角色只能预览本空间设置变更，不能直接修改空间布局或来源策略。')
        }
        const result = await opts.getStudio().dispatch(args.studioModule, {...args.studioArgs,sessionId},
          { source:'ai', agent:callCtx.agent, sessionId, signal:callCtx.signal })
        return result.ok === false ? errResult(result.error) : okResult('工作台 · ' + args.studioModule, result)
      }
      if (section==='role_preferences') {
        const sessionId = callCtx.agent?.session?.header?.id || callCtx.agent?.session?.id || callCtx.sessionId
        if (!sessionId || !policy.isStudio?.()) return errResult('需在允许角色的绑定对话中操作')
        const result=await opts.getRoles().dispatch({action:'preferences',sessionId,preferencePlan:args.preferencePlan || {op:'list'}},{source:'ai'})
        return okResult('当前角色偏好与经验（候选需人工确认）',result)
      }
      if (section === 'roles' || section === 'role_request') {
        const sessionId = callCtx?.agent?.session?.id || callCtx?.agent?.session?.header?.id || callCtx?.sessionId
        const result = await opts.getRoles().dispatch({ action: section === 'roles' ? 'list' : 'request', sessionId })
        return okResult(section === 'roles' ? '当前空间角色与会话绑定' : '已提交角色冲突申请，请等待用户处理', result)
      }
      const credSvc = ctx?.get?.('credentials')
      const exclusivePlugins = policy.mainHome ? readSpaceExclusivePlugins({ mainHome: policy.mainHome, spaceId: policy.spaceId }) : []
      const directMcpServers = policy.mainHome
        ? Object.keys(readSpaceDirectMcpServers({ mainHome: policy.mainHome, spaceId: policy.spaceId, installAnchor: config?.installAnchor }))
        : []
      const scheduledTasks = policy.mainHome ? readSpaceScheduledTasks(policy.mainHome, policy.spaceId) : []
      const overview = {
        spaceId: rec.id,
        experienceMode: rec.experienceMode || 'classic',
        spaceName: rec.name,
        safeMode: policy.safeMode,
        ...opts.hubInfo?.(),
        keepAlive: Boolean(rec.keepAlive),
        mainHome: policy.mainHome,
        spaceHome: policy.spaceHome,
        mandatorySkill: MANDATORY_WORKSPACE_SKILL_NAME,
        mcpProxy: mcpClient?.getConnectionState?.() || null,
        credentials: typeof credSvc?.getSummary === 'function' ? credSvc.getSummary() : { mode: 'layered-local-writable', mainReadOnly: true },
        scheduledTasks,
        updatedAt: rec.updatedAt,
      }
      const dirs = {
        primaryDir: rec.primaryDir,
        extraDirs: rec.extraDirs || [],
      }
      const whitelists = {
        plugins: rec.plugins || [],
        exclusivePlugins,
        allowedGroups: rec.allowedGroups || [],
        directMcpServers,
        models: rec.models || {},
        allowedSkills: rec.allowedSkills || [],
        allowedLocalTools: rec.allowedLocalTools || [],
        sharedPluginData: rec.sharedPluginData || [],
        bridgeManagedPlugins: [...BRIDGE_MANAGED_PLUGINS],
      }
      const extensions = {
        exclusivePlugins,
        directMcpServers,
        loadedLocalTools: localToolsLoader?.getLoadedNames?.() || [],
        localToolErrors: localToolsLoader?.getErrors?.() || {},
        mcpRegisteredToolCount: (mcpClient?.getRegisteredToolNames?.() || []).length,
      }

      if (section === 'overview') return okResult(`工作空间「${rec.name}」概况`, { overview })
      if (section === 'dirs') return okResult(`工作空间「${rec.name}」目录清单`, { dirs })
      if (section === 'whitelists') return okResult(`工作空间「${rec.name}」白名单配置`, { whitelists })
      if (section === 'extensions') return okResult(`工作空间「${rec.name}」扩展运行态`, { extensions })
      return okResult(`工作空间「${rec.name}」完整信息`, { overview, dirs, whitelists, extensions })
    },
  )

  // ── 2. workspace_catalog ────────────────────────────────────────────────
  regTool(
    'workspace_catalog',
    '查询主界面可用的全部候选池（官方与社区插件、共享 MCP 服务器、模型、全局 Skills、轻量 JS 工具），支持按关键字过滤，方便向用户推荐放行项。',
    {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          description: '候选类型：all（默认）| plugins | mcp | models | skills | local_tools',
        },
        keyword: {
          type: 'string',
          description: '可选搜索关键字（不区分大小写）',
        },
      },
    },
    async (args) => {
      const kind = String(args.kind || 'all')
      const kw = String(args.keyword || '').trim().toLowerCase()
      const matchKw = (text) => !kw || String(text || '').toLowerCase().includes(kw)

      const out = {}
      if (kind === 'all' || kind === 'plugins') {
        const all = policy.mainHome ? collectAllPluginsCatalog(policy.mainHome, config?.installAnchor) : []
        out.plugins = all
          .filter((p) => matchKw(`${p.id} ${p.title} ${p.description}`))
          .map((p) => ({
            id: p.id,
            title: p.title,
            source: p.source,
            enabledInMain: p.enabledInMain,
            bridgeManaged: BRIDGE_MANAGED_PLUGINS.has(p.id),
            description: p.description,
          }))
      }
      if (kind === 'all' || kind === 'mcp') {
        const cat = mcpClient?.getCatalog?.() || { servers: [], tools: [] }
        out.mcpServers = (cat.servers || []).filter((s) => matchKw(`${s.server} ${s.groupId}`))
      }
      if (kind === 'all' || kind === 'models') {
        const models = await collectModels()
        out.models = models.filter((m) => matchKw(`${m.key} ${m.name} ${m.providerName}`))
      }
      if (kind === 'all' || kind === 'skills') {
        const skills = collectSkills()
        out.skills = skills.filter((s) => matchKw(`${s.name} ${s.description}`))
      }
      if (kind === 'all' || kind === 'local_tools') {
        const locals = policy.mainHome ? listLocalToolsCatalog(policy.mainHome) : []
        out.localTools = locals.filter((t) => matchKw(`${t.name} ${t.description}`))
      }

      return okResult(`主界面候选池查询完成（kind=${kind}${kw ? `, keyword=${kw}` : ''}）`, out)
    },
  )

  // ── 3. workspace_context ────────────────────────────────────────────────
  regTool(
    'workspace_context',
    '查看或修改本空间的「空间必注层」与「单对话层」上下文（修改空间专属指令、增删/启停自定义上下文块，下一轮立即生效）。',
    {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: '动作：preview | set_space_prompt | upsert_block | remove_block',
        },
        scope: {
          type: 'string',
          description: '作用域：space（空间必注层，默认）| session（单对话独立层）',
        },
        sessionId: {
          type: 'string',
          description: '当 scope=session 时的会话 ID（留空时自动取当前会话）',
        },
        blockId: {
          type: 'string',
          description: '自定义块 ID（upsert_block 新增时可省略自动生成；remove_block 必填）',
        },
        title: {
          type: 'string',
          description: '自定义块标题',
        },
        text: {
          type: 'string',
          description: '空间指令或自定义块正文',
        },
        enabled: {
          type: 'boolean',
          description: '是否启用该自定义块（默认 true）',
        },
      },
      required: ['action'],
    },
    async (args, callCtx) => {
      if (!contextEngine) return errResult('上下文引擎尚未就绪')
      const action = String(args.action || 'preview')
      const scope = args.scope === 'session' ? 'session' : 'space'
      const sid = String(args.sessionId || callCtx?.sessionId || callCtx?.agent?.session?.header?.id || '').trim()

      if (action === 'preview') {
        await contextEngine.sampleActiveSystemPrompt?.()
        const preview = contextEngine.previewContext(sid)
        return okResult(
          `上下文预览（共 ${preview.blocks.length} 块，估算约 ${preview.totalTokens} tokens）`,
          {
            totalTokens: preview.totalTokens,
            blocks: preview.blocks.map((b) => ({
              sourceId: b.sourceId,
              layer: b.layer,
              title: b.title,
              enabled: b.enabled,
              estimatedTokens: b.estimatedTokens,
            })),
          },
        )
      }

      const snap = snapshotNow()
      if (action === 'set_space_prompt') {
        const saved = contextEngine.saveSpaceContext({ spacePrompt: String(args.text ?? '') })
        return okResult('已更新空间专属系统指令（下一轮对话立即生效；如需撤销可在空间详情页回滚配置）。', {
          spacePromptLength: saved.spacePrompt.length,
          snapshotSaved: Boolean(snap),
        })
      }

      if (action === 'upsert_block') {
        const text = String(args.text ?? '')
        if (!text.trim()) return errResult('upsert_block 需要提供非空 text')
        const blockId = String(args.blockId || `blk-${crypto.randomBytes(3).toString('hex')}`).trim()
        const title = String(args.title || blockId).trim()
        const enabled = args.enabled !== false

        if (scope === 'session') {
          if (!sid) return errResult('修改单对话层上下文需要提供 sessionId')
          const cur = contextEngine.getSessionContext(sid)
          const list = [...(cur.customBlocks || [])]
          const idx = list.findIndex((b) => b.id === blockId)
          const nextBlk = { id: blockId, title, text, enabled, order: idx >= 0 ? list[idx].order : list.length }
          if (idx >= 0) list[idx] = nextBlk
          else list.push(nextBlk)
          contextEngine.saveSessionContext(sid, { customBlocks: list })
          return okResult(`已在单对话（${sid}）保存上下文块「${title}」（下一轮立效）。`, { scope, sessionId: sid, blockId })
        }

        const cur = contextEngine.getSpaceContext()
        const list = [...(cur.mandatoryBlocks || [])]
        const idx = list.findIndex((b) => b.id === blockId)
        const nextBlk = { id: blockId, title, text, enabled, order: idx >= 0 ? list[idx].order : list.length }
        if (idx >= 0) list[idx] = nextBlk
        else list.push(nextBlk)
        contextEngine.saveSpaceContext({ mandatoryBlocks: list })
        return okResult(`已在空间必注层保存上下文块「${title}」（下一轮立效；已自动留存快照）。`, {
          scope,
          blockId,
          snapshotSaved: Boolean(snap),
        })
      }

      if (action === 'remove_block') {
        const blockId = String(args.blockId || '').trim()
        if (!blockId) return errResult('remove_block 需要提供 blockId')
        if (scope === 'session') {
          if (!sid) return errResult('删除单对话层上下文需要提供 sessionId')
          const cur = contextEngine.getSessionContext(sid)
          const next = (cur.customBlocks || []).filter((b) => b.id !== blockId)
          contextEngine.saveSessionContext(sid, { customBlocks: next })
          return okResult(`已从单对话（${sid}）移除上下文块 ${blockId}。`, { scope, sessionId: sid, blockId })
        }
        const cur = contextEngine.getSpaceContext()
        const next = (cur.mandatoryBlocks || []).filter((b) => b.id !== blockId)
        contextEngine.saveSpaceContext({ mandatoryBlocks: next })
        return okResult(`已从空间必注层移除上下文块 ${blockId}。`, { scope, blockId, snapshotSaved: Boolean(snap) })
      }

      return errResult(`不支持的 action: ${action}`)
    },
  )

  // ── 4. workspace_dirs ───────────────────────────────────────────────────
  regTool(
    'workspace_dirs',
    '查看、添加或移除当前工作空间的附加可读写目录（同步更新多根沙箱配置与原生工作区列表）。',
    {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: '动作：list | add | remove',
        },
        path: {
          type: 'string',
          description: '要添加或移除的本地目录绝对路径（add / remove 必填）',
        },
      },
      required: ['action'],
    },
    async (args) => {
      const rec = policy.getSpaceRecord()
      if (!rec) return errResult('无法读取当前工作空间记录')
      const action = String(args.action || 'list')

      if (action === 'list') {
        return okResult('当前空间目录清单', { primaryDir: rec.primaryDir, extraDirs: rec.extraDirs || [] })
      }

      const rawPath = String(args.path || '').trim()
      if (!rawPath) return errResult(`${action} 操作必须提供目录路径 path`)

      const snap = snapshotNow()
      const currentExtra = Array.isArray(rec.extraDirs) ? [...rec.extraDirs] : []

      if (action === 'add') {
        const check = canonicalizeDirectory(rawPath)
        if (!check.ok) return errResult(`目录无效：${check.reason}`)
        if (check.canonical.toLowerCase() === String(rec.primaryDir).toLowerCase()) {
          return okResult('该目录已是空间主目录，无需重复添加。', { primaryDir: rec.primaryDir, extraDirs: currentExtra })
        }
        if (!currentExtra.some((d) => d.toLowerCase() === check.canonical.toLowerCase())) {
          currentExtra.push(check.canonical)
        }
        const res = policy.updateSpaceRecord({ extraDirs: currentExtra })
        // 同步到原生 workspaceRegistry 并刷新 sandbox 配置文件
        try {
          const wsReg = ctx.get?.('workspaceRegistry')
          if (wsReg && typeof wsReg.create === 'function') {
            void Promise.resolve(wsReg.create(check.canonical, path.basename(check.canonical))).catch(() => {})
          }
          generateSpaceProfile({
            space: res.record,
            mainHome: policy.mainHome,
            safeMode: policy.safeMode,
            mcpProxyUrl: config.mcpProxyUrl || '',
            mcpProxyToken: config.mcpProxyToken || '',
            installAnchor: config.installAnchor,
            createSnapshot: false,
          })
        } catch {}
        return okResult(
          `已添加附加工作目录：${check.canonical}（已同步工作区列表与多根沙箱配置；若需新进程沙箱立即放行，可执行一次空间重载）。`,
          { primaryDir: res.record.primaryDir, extraDirs: res.record.extraDirs, snapshotSaved: Boolean(snap) },
        )
      }

      if (action === 'remove') {
        const targetLower = path.resolve(rawPath).toLowerCase()
        const nextExtra = currentExtra.filter((d) => path.resolve(d).toLowerCase() !== targetLower)
        if (nextExtra.length === currentExtra.length) {
          return errResult(`附加目录列表中未找到：${rawPath}`)
        }
        const res = policy.updateSpaceRecord({ extraDirs: nextExtra })
        try {
          generateSpaceProfile({
            space: res.record,
            mainHome: policy.mainHome,
            safeMode: policy.safeMode,
            mcpProxyUrl: config.mcpProxyUrl || '',
            mcpProxyToken: config.mcpProxyToken || '',
            installAnchor: config.installAnchor,
            createSnapshot: false,
          })
        } catch {}
        return okResult(`已移除附加工作目录：${rawPath}（已自动留存快照可回滚）。`, {
          primaryDir: res.record.primaryDir,
          extraDirs: res.record.extraDirs,
          snapshotSaved: Boolean(snap),
        })
      }

      return errResult(`不支持的 action: ${action}`)
    },
  )

  // ── 5. workspace_whitelist ──────────────────────────────────────────────
  regTool(
    'workspace_whitelist',
    '热调整当前工作空间的白名单（MCP / 空间直连 MCP / 模型 / 子代理模型 / 空间专属自定义模型提供商 / Skills / 轻量工具 / 插件 / 共享插件数据目录），或触发当前空间 Host 重载。其中 target="custom_provider" 支持在空间内直接拉取远端模型（action="discover"）、新增或更新本空间专属模型提供商并自动加入白名单（action="add"|"set"，支持 apiKeySecretHandle 盲输消费自动粉碎）或删除提供商（action="remove"）。',
    {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: '目标维度：mcp | direct_mcp（空间独立直连主界面未启用 MCP）| models | subagent_models | custom_provider（本空间专属自定义模型提供商）| skills | local_tools | plugins | shared_data | reload',
        },
        action: {
          type: 'string',
          description: '动作：add | remove | set | discover（仅 target="custom_provider" 拉取远端模型列表）| reload',
        },
        items: {
          type: 'array',
          items: { type: 'string' },
          description: '条目列表（MCP 可传 server 名或 mcp:<server>；模型传 provider/model；插件传包名；custom_provider remove 可传 providerId）',
        },
        providerId: {
          type: 'string',
          description: 'target="custom_provider" 删除或拉取时可选指定的提供商 ID',
        },
        provider: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '提供商唯一 ID（如 siliconflow / openrouter-custom）' },
            displayName: { type: 'string', description: '显示名称（如 硅基流动）' },
            api: { type: 'string', enum: ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'], description: '协议类型（默认 openai-completions）' },
            baseURL: { type: 'string', description: 'API Base URL（如 https://api.siliconflow.cn/v1）' },
            apiKey: { type: 'string', description: '可选：明文 API Key（建议改用 workspace_secret_input 获取 apiKeySecretHandle 以避免明文进入对话；绝不回显）' },
            apiKeySecretHandle: { type: 'string', description: '推荐：由 workspace_secret_input 返回的密钥句柄（sec_...）；保存提供商时后端直读并立即粉碎临时文件，discover 时默认保留以便后续保存消费' },
            models: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  contextWindow: { type: 'number' },
                  maxTokens: { type: 'number' },
                },
                required: ['id'],
              },
              description: '模型列表（若留空且 discoverModels=true 则自动拉取远端模型）',
            },
          },
          description: 'target="custom_provider" 时的提供商配置对象',
        },
        discoverModels: {
          type: 'boolean',
          description: 'target="custom_provider" 且 action="add"|"set" 时，若未传 models 是否自动拉取远端模型列表（默认 false）',
        },
        autoWhitelist: {
          type: 'boolean',
          description: 'target="custom_provider" 新增/更新后，是否自动将该提供商的模型勾选进本空间模型白名单（默认 true）',
        },
        shredHandleAfter: {
          type: 'boolean',
          description: '仅 target="custom_provider" 且 action="discover" 时生效：拉取完成后是否立即粉碎 apiKeySecretHandle（默认 false，保留给紧接着的 add/set 消费；add/set 始终立即粉碎）',
        },
        defaultModel: {
          type: 'string',
          description: '可选：同步更新空间默认模型',
        },
        allowSubagentOtherModels: {
          type: 'boolean',
          description: '可选：是否允许子代理从白名单选择其他模型',
        },
        autoReload: {
          type: 'boolean',
          description: '当修改 plugins / shared_data / custom_provider 时是否自动触发当前空间重载（默认 false，可按需开启）',
        },
      },
      required: ['target', 'action'],
    },
    async (args) => {
      const target = String(args.target || '')
      const action = String(args.action || '')

      if (target === 'reload' || action === 'reload') {
        const r = await requestSpaceReload()
        return r.ok
          ? okResult('已向主 Host 发起当前空间重载请求（约 2–3 秒后自动切至新视图，不影响主界面与其他空间）。', r)
          : errResult(r.error || '发起重载失败')
      }

      const rec = policy.getSpaceRecord()
      if (!rec) return errResult('无法读取当前工作空间记录')
      const rawItems = Array.isArray(args.items) ? args.items.map((x) => String(x || '').trim()).filter(Boolean) : []
      const mergeList = (prevList, nextItems) => {
        const cur = Array.isArray(prevList) ? [...prevList] : []
        if (action === 'set') return [...new Set(nextItems)]
        if (action === 'add') return [...new Set([...cur, ...nextItems])]
        if (action === 'remove') {
          const rm = new Set(nextItems)
          return cur.filter((x) => !rm.has(x))
        }
        throw new Error(`不支持的 action: ${action}`)
      }

      const snap = snapshotNow()
      let patch = {}
      let needsReload = false

      if (target === 'custom_provider') {
        if (!policy.mainHome) return errResult('缺少主界面目录路径')
        const provIn = args.provider && typeof args.provider === 'object' ? args.provider : {}
        const rawProvId = String(provIn.id || args.providerId || rawItems[0] || '').trim()
        const cleanId = rawProvId.toLowerCase().replace(/[^a-z0-9_-]/g, '-')

        if (action === 'discover') {
          const baseURL = String(provIn.baseURL || provIn.baseUrl || '').trim()
          const api = String(provIn.api || 'openai-completions').trim()
          const resolvedKey = resolveSecretInput({
            directValue: provIn.apiKey,
            secretHandle: provIn.apiKeySecretHandle,
            vault: secretVault,
            shredAfter: args.shredHandleAfter === true,
          })
          let apiKey = resolvedKey.value || ''
          if (!apiKey && cleanId && policy.spaceHome) {
            const existing = (Array.isArray(rec.models?.customProviders) ? rec.models.customProviders : []).find((p) => p.id === cleanId)
            if (existing && !mayReuseKey(existing,baseURL)) return errResult('提供商地址已变化，不能复用已保存的密钥 / Endpoint changed; provide a new key.')
            const keyEnv = existing?.apiKeyEnv || `SPACE_LLM_${cleanId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`
            if (existing) try {
              const isolatedLocalOnly = rec.isolationMode === 'isolated' && rec.isolationOptions?.credentialsPolicy !== 'layered-ro'
              const credProv = new WorkspaceCredentialsProvider(null, {
                mainPath: isolatedLocalOnly ? '' : path.join(path.resolve(policy.mainHome), '.credentials.yaml'),
                localPath: path.join(policy.spaceHome, '.credentials.local.yaml'),
                isolatedLocalOnly,
                watch: false,
                installAnchor: config?.installAnchor,
              })
              const resolvedSaved = await credProv.resolve(keyEnv)
              apiKey = String(resolvedSaved?.value || '').trim()
              credProv.dispose()
            } catch {}
          }
          const disc = await discoverRemoteProviderModels({
            providerId: cleanId,
            baseURL,
            api,
            apiKey,
          })
          return okResult(
            `已成功拉取远端模型列表（共 ${disc.models.length} 个，来源：${disc.source}）${resolvedKey.usedHandle ? (resolvedKey.shredded ? '；盲输密钥句柄已粉碎' : '；盲输密钥句柄已保留供后续保存消费') : ''}。`,
            {
              target,
              action,
              providerId: cleanId || null,
              source: disc.source,
              count: disc.models.length,
              models: disc.models,
              secretHandleConsumed: Boolean(resolvedKey.usedHandle),
              secretHandleShredded: Boolean(resolvedKey.shredded),
            },
          )
        }

        if (action === 'add' || action === 'set') {
          if (!cleanId) return errResult('添加/更新空间专属模型提供商需要提供 provider.id')
          const baseURL = String(provIn.baseURL || provIn.baseUrl || '').trim()
          if (!baseURL) return errResult('添加/更新空间专属模型提供商需要提供 provider.baseURL')
          const api = String(provIn.api || 'openai-completions').trim()
          const apiKeyEnv = `SPACE_LLM_${cleanId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`

          const resolvedKey = resolveSecretInput({
            directValue: provIn.apiKey,
            secretHandle: provIn.apiKeySecretHandle,
            vault: secretVault,
            shredAfter: true,
          })
          if (resolvedKey.value) {
            await setSpaceProviderApiKey({
              mainHome: policy.mainHome,
              spaceId: policy.spaceId,
              apiKeyEnv,
              apiKey: resolvedKey.value,
              installAnchor: config?.installAnchor,
            })
          }

          let modelsArr = Array.isArray(provIn.models)
            ? provIn.models
                .filter((m) => m && typeof m === 'object' && String(m.id || '').trim())
                .map((m) => ({
                  id: String(m.id).trim(),
                  name: String(m.name || m.id).trim(),
                  ...(Number(m.contextWindow) > 0 ? { contextWindow: Number(m.contextWindow) } : {}),
                  ...(Number(m.maxTokens) > 0 ? { maxTokens: Number(m.maxTokens) } : {}),
                }))
            : []

          if (modelsArr.length === 0 && args.discoverModels === true) {
            const disc = await discoverRemoteProviderModels({
              providerId: cleanId,
              baseURL,
              api,
              apiKey: resolvedKey.value || '',
            })
            modelsArr = disc.models.map((m) => ({
              id: m.id,
              name: m.name || m.id,
              ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
              ...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
            }))
          }

          const nextProv = {
            id: cleanId,
            displayName: String(provIn.displayName || provIn.name || cleanId).trim(),
            api,
            baseURL,
            apiKeyEnv,
            models: modelsArr,
          }
          const prevList = Array.isArray(rec.models?.customProviders) ? rec.models.customProviders : []
          const nextList = prevList.filter((p) => p.id !== cleanId).concat([nextProv])
          const prevCustomIds = Array.isArray(rec.models?.spaceCustomProviders) ? rec.models.spaceCustomProviders : []
          const nextCustomIds = [...new Set([...prevCustomIds, cleanId])]
          const prevAllowed = Array.isArray(rec.models?.allowed) ? [...rec.models.allowed] : []
          const nextAllowed = [...prevAllowed]
          const addedModelKeys = []
          if (nextAllowed.length > 0 && args.autoWhitelist !== false) {
            for (const m of modelsArr) {
              const key = `${cleanId}/${m.id}`
              if (!nextAllowed.includes(key)) {
                nextAllowed.push(key)
                addedModelKeys.push(key)
              }
            }
          }
          const saved = policy.updateSpaceRecord({
            models: {
              ...(rec.models || {}),
              allowed: nextAllowed,
              ...(args.defaultModel ? { defaultModel: String(args.defaultModel).trim() } : {}),
              customProviders: nextList,
              spaceCustomProviders: nextCustomIds,
            },
          })
          generateSpaceProfile({
            space: saved.record,
            mainHome: policy.mainHome,
            safeMode: Boolean(config?.safeMode),
            mcpProxyUrl: config?.mcpProxyUrl || process.env.DSH_WORKSPACES_BRIDGE_URL || '',
            mcpProxyToken: config?.mcpProxyToken || process.env.DSH_WORKSPACES_BRIDGE_TOKEN || '',
            installAnchor: config?.installAnchor,
            createSnapshot: false,
            preserveCustomProviders: [cleanId],
          })
          let reloaded = false
          if (args.autoReload) {
            const rr = await requestSpaceReload().catch(() => ({ ok: false }))
            reloaded = Boolean(rr?.ok)
          }
          return okResult(
            `已保存本空间专属模型提供商「${nextProv.displayName}」(${cleanId}，含 ${modelsArr.length} 个模型${addedModelKeys.length ? `，已自动勾选 ${addedModelKeys.length} 个进白名单` : ''})${resolvedKey.usedHandle ? '；盲输密钥已写入空间私有凭据并自动粉碎临时文件' : (resolvedKey.value ? '；API Key 已写入空间私有凭据（绝不回显）' : '')}${reloaded ? '，正在重载当前空间生效' : '（重载当前空间后生效）'}。`,
            {
              target,
              action,
              provider: nextProv,
              keyWritten: Boolean(resolvedKey.value),
              secretHandleShredded: Boolean(resolvedKey.shredded),
              autoWhitelistedModels: addedModelKeys,
              needsReload: !reloaded,
              reloading: reloaded,
              snapshotSaved: Boolean(snap),
            },
          )
        }

        if (action === 'remove') {
          if (!cleanId) return errResult('删除空间专属模型提供商需要提供 providerId（或 provider.id / items[0]）')
          const prevList = Array.isArray(rec.models?.customProviders) ? rec.models.customProviders : []
          const targetProv = prevList.find((p) => p.id === cleanId)
          if (targetProv?.apiKeyEnv) {
            try {
              await setSpaceProviderApiKey({
                mainHome: policy.mainHome,
                spaceId: policy.spaceId,
                apiKeyEnv: targetProv.apiKeyEnv,
                apiKey: null,
                installAnchor: config?.installAnchor,
              })
            } catch {}
          }
          const nextList = prevList.filter((p) => p.id !== cleanId)
          const nextCustomIds = (Array.isArray(rec.models?.spaceCustomProviders) ? rec.models.spaceCustomProviders : []).filter((x) => x !== cleanId)
          const nextAllowed = (Array.isArray(rec.models?.allowed) ? rec.models.allowed : []).filter((m) => !String(m).startsWith(`${cleanId}/`))
          const saved = policy.updateSpaceRecord({
            models: {
              ...(rec.models || {}),
              allowed: nextAllowed,
              customProviders: nextList,
              spaceCustomProviders: nextCustomIds,
            },
          })
          generateSpaceProfile({
            space: saved.record,
            mainHome: policy.mainHome,
            safeMode: Boolean(config?.safeMode),
            mcpProxyUrl: config?.mcpProxyUrl || process.env.DSH_WORKSPACES_BRIDGE_URL || '',
            mcpProxyToken: config?.mcpProxyToken || process.env.DSH_WORKSPACES_BRIDGE_TOKEN || '',
            installAnchor: config?.installAnchor,
            createSnapshot: false,
            removeCustomProviders: [cleanId],
          })
          let reloaded = false
          if (args.autoReload) {
            const rr = await requestSpaceReload().catch(() => ({ ok: false }))
            reloaded = Boolean(rr?.ok)
          }
          return okResult(
            `已删除本空间专属模型提供商「${cleanId}」并清理对应空间私有密钥与白名单条目${reloaded ? '，正在重载当前空间生效' : '（重载当前空间后生效）'}。`,
            {
              target,
              action,
              deleted: cleanId,
              needsReload: !reloaded,
              reloading: reloaded,
              snapshotSaved: Boolean(snap),
            },
          )
        }

        return errResult(`custom_provider 不支持的 action: ${action}（支持 discover | add | set | remove）`)
      }

      if (target === 'direct_mcp') {
        if (!policy.mainHome) return errResult('缺少主界面目录路径')
        const mainConfigured = collectMainConfiguredMcpServers(policy.mainHome, config?.installAnchor)
        const cfgByName = new Map(mainConfigured.map((x) => [x.server, x.config]))
        const handled = []
        for (const rawName of rawItems) {
          const srvName = rawName.replace(/^mcp:/, '')
          if (!srvName) continue
          if (action === 'add' || action === 'set') {
            const cfg = cfgByName.get(srvName)
            if (!cfg) return errResult(`未在主界面配置中找到 MCP "${srvName}"，请先在空间官方连接器手动配置`)
            addDirectMcpToSpace({
              mainHome: policy.mainHome,
              spaceId: policy.spaceId,
              serverName: srvName,
              serverConfig: cfg,
              installAnchor: config?.installAnchor,
            })
            handled.push(srvName)
          } else if (action === 'remove') {
            removeDirectMcpFromSpace({
              mainHome: policy.mainHome,
              spaceId: policy.spaceId,
              serverName: srvName,
              installAnchor: config?.installAnchor,
            })
            handled.push(srvName)
          }
        }
        let reloaded = false
        if (args.autoReload) {
          const rr = await requestSpaceReload().catch(() => ({ ok: false }))
          reloaded = Boolean(rr?.ok)
        }
        return okResult(
          `已${action === 'remove' ? '移除' : '导入并直连'}本空间独立 MCP：${handled.join(', ')}（仅对本空间生效，需重载生效）。`,
          { target, action, servers: handled, needsReload: !reloaded, reloaded, snapshotDir: snap },
        )
      }

      if (target === 'mcp') {
        const norm = rawItems.map((x) => (x.startsWith('mcp:') || x.startsWith('plugin:') || x.startsWith('tool:') || x === '*' ? x : `mcp:${x}`))
        patch = { allowedGroups: mergeList(rec.allowedGroups, norm) }
      } else if (target === 'models') {
        const nextAllowed = mergeList(rec.models?.allowed, rawItems)
        patch = {
          models: {
            ...(rec.models || {}),
            allowed: nextAllowed,
            ...(args.defaultModel ? { defaultModel: String(args.defaultModel).trim() } : {}),
            ...(args.allowSubagentOtherModels !== undefined ? { allowSubagentOtherModels: Boolean(args.allowSubagentOtherModels) } : {}),
          },
        }
      } else if (target === 'subagent_models') {
        const nextSub = mergeList(rec.models?.subagentAllowedModels, rawItems)
        patch = {
          models: {
            ...(rec.models || {}),
            allowSubagentOtherModels: args.allowSubagentOtherModels !== undefined ? Boolean(args.allowSubagentOtherModels) : nextSub.length > 0,
            subagentAllowedModels: nextSub,
          },
        }
      } else if (target === 'skills') {
        patch = { allowedSkills: mergeList(rec.allowedSkills, rawItems) }
      } else if (target === 'local_tools') {
        patch = { allowedLocalTools: mergeList(rec.allowedLocalTools, rawItems) }
      } else if (target === 'plugins') {
        patch = { plugins: mergeList(rec.plugins, rawItems) }
        needsReload = true
      } else if (target === 'shared_data') {
        const filtered = rawItems.filter((x) => !BRIDGE_MANAGED_PLUGINS.has(x))
        patch = { sharedPluginData: mergeList(rec.sharedPluginData, filtered) }
        needsReload = true
      } else {
        return errResult(`不支持的 target: ${target}`)
      }

      const res = policy.updateSpaceRecord(patch)

      if (target === 'mcp') {
        await mcpClient?.syncCatalog?.()
        toolGate?.refreshAllAgents?.('tool-whitelist-updated')
      } else if (target === 'skills') {
        syncSpaceSkillsDirectory({ mainHome: policy.mainHome, spaceHome: policy.spaceHome, space: res.record })
        skillsGuard?.notifyChanged?.()
      } else if (target === 'local_tools') {
        syncSpaceGateCatalog(policy.mainHome, policy.spaceHome, res.record)
        await localToolsLoader?.sync?.()
        toolGate?.refreshAllAgents?.('local-tools-updated')
      } else if (target === 'shared_data') {
        syncSharedPluginDataJunctions({
          mainHome: policy.mainHome,
          spaceHome: policy.spaceHome,
          sharedPluginData: res.record.sharedPluginData || [],
        })
      }

      let reloadResult = null
      if (needsReload && args.autoReload) {
        reloadResult = await requestSpaceReload()
      }

      return okResult(
        `已更新工作空间「${rec.name}」的 ${target} 白名单${needsReload ? (args.autoReload ? '，并已触发本空间重载' : '（需要重载本空间生效，可调用 workspace_whitelist({ target: "reload", action: "reload" })）') : '（已立即热生效）'}。已自动留存快照，随时可回滚。`,
        {
          target,
          action,
          needsReload,
          reloading: Boolean(reloadResult?.ok),
          snapshotSaved: Boolean(snap),
          updated: patch,
        },
      )
    },
  )

  // ── 6. workspace_extensions ─────────────────────────────────────────────
  regTool(
    'workspace_extensions',
    '查看或管理本空间的三层自扩展（① skill；② local_tool；③ plugin）。任何向主界面配置的安装、覆盖或删除（写入 ~/.dsh/skills、主界面轻量工具库、注册或修改主界面 desktop/package.json / bundles）都必须先通过 DSH 原生审批向用户展示目标与影响并取得明确批准；未获批准或审批通道不可用时一律拒绝且不写入。插件文件写入仅允许落在授权的主界面插件目录 ~/.dsh/local-plugins/<插件名>/ 之内（拒绝目录穿越与符号链接逃逸）。批准后自动加入本空间白名单（本地工具零重启生效；插件重载本空间生效）。',
    {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          description: '扩展层级：skill | local_tool | plugin',
        },
        action: {
          type: 'string',
          description: '动作：install | remove | list',
        },
        name: {
          type: 'string',
          description: '技能名 / 轻量工具名 / 插件包名',
        },
        content: {
          type: 'string',
          description: '当 kind=skill 且 action=install 时的 SKILL.md 完整文本（含 YAML frontmatter）',
        },
        code: {
          type: 'string',
          description: '当 kind=local_tool 且 action=install 时的 ESM 工具模块源码',
        },
        dir: {
          type: 'string',
          description: '当 kind=plugin 时的插件目录绝对路径；留空默认 ~/.dsh/local-plugins/<name>。必须严格位于授权插件目录 ~/.dsh/local-plugins/ 之内，否则拒绝（防止写入任意路径）',
        },
        files: {
          type: 'object',
          description: '当 kind=plugin 且需要一键落盘文件时的相对路径->正文映射（如 package.json / cordis.patch.yml / lib/index.js）',
        },
        autoReload: {
          type: 'boolean',
          description: '当 kind=plugin 时是否自动触发本空间 Host 重载（默认 true）',
        },
        deleteFromMain: {
          type: 'boolean',
          description: '当 action=remove 时是否同时删除主界面源文件（默认 false，仅从本空间白名单移除；设为 true 删除主界面文件前同样需要用户明确批准）',
        },
      },
      required: ['kind', 'action'],
    },
    async (args, callCtx) => {
      const kind = String(args.kind || '')
      const action = String(args.action || '')
      const rec = policy.getSpaceRecord()
      if (!rec) return errResult('无法读取当前工作空间记录')

      // 列出当前扩展
      if (action === 'list') {
        if (kind === 'skill') {
          return okResult('本空间已启用技能列表', {
            mandatory: MANDATORY_WORKSPACE_SKILL_NAME,
            allowedSkills: rec.allowedSkills || [],
            mainSkillsDir: path.join(policy.mainHome, 'skills'),
          })
        }
        if (kind === 'local_tool') {
          return okResult('轻量 JS 工具列表', {
            enabledInSpace: rec.allowedLocalTools || [],
            loadedRuntime: localToolsLoader?.getLoadedNames?.() || [],
            errors: localToolsLoader?.getErrors?.() || {},
            globalPool: listLocalToolsCatalog(policy.mainHome),
          })
        }
        if (kind === 'plugin') {
          return okResult('本空间已启用插件列表', {
            plugins: rec.plugins || [],
            localPluginsDir: path.join(policy.mainHome, 'local-plugins'),
          })
        }
        return errResult(`不支持的 kind: ${kind}`)
      }

      const snap = snapshotNow()

      // ── ① Skill 层（零重启热生效） ──────────────────────────────────────
      if (kind === 'skill') {
        const sName = String(args.name || '').trim()
        if (!SKILL_NAME_RE.test(sName)) {
          return errResult('技能名须为 2–64 位小写字母/数字/短横线/下划线')
        }
        if (sName === MANDATORY_WORKSPACE_SKILL_NAME) {
          return errResult(`"${MANDATORY_WORKSPACE_SKILL_NAME}" 是工作空间永久必载技能，不可覆盖或移除`)
        }
        const mainSkillDir = path.join(policy.mainHome, 'skills', sName)

        if (action === 'install') {
          const content = typeof args.content === 'string' ? args.content : ''
          if (!content.trim()) return errResult('安装技能需要提供非空 content（SKILL.md 内容）')
          const skillFile = path.join(mainSkillDir, 'SKILL.md')
          const approval = await approveMainConfigWrite(callCtx, {
            summaryZh: `向主界面安装/覆盖 Skill「${sName}」并加入本空间白名单`,
            summaryEn: `install or overwrite Skill "${sName}" into the main DSH skills directory and whitelist it for this workspace`,
            targetPath: skillFile,
            effectZh: `写入主界面技能目录 ${skillFile}，修改主界面共享的 Skill 内容（会覆盖同名 Skill），并把该 Skill 加入本空间白名单。`,
            effectEn: `writes ${skillFile} in the shared main DSH skills directory (overwriting a same-named Skill) and adds it to this workspace whitelist.`,
          })
          if (!approval.ok) return approval
          ensureDir(mainSkillDir)
          writeFileAtomic(skillFile, content)

          const nextSkills = [...new Set([...(rec.allowedSkills || []), sName])]
          const res = policy.updateSpaceRecord({ allowedSkills: nextSkills })
          syncSpaceSkillsDirectory({ mainHome: policy.mainHome, spaceHome: policy.spaceHome, space: res.record })
          skillsGuard?.notifyChanged?.()

          return okResult(
            `技能「${sName}」已写入主界面技能目录（${skillFile}），自动加入本空间白名单并已零重启热生效！`,
            { kind, name: sName, skillFile, allowedSkills: res.record.allowedSkills, snapshotSaved: Boolean(snap) },
          )
        }

        if (action === 'remove') {
          const nextSkills = (rec.allowedSkills || []).filter((x) => x !== sName)
          if (args.deleteFromMain && fs.existsSync(mainSkillDir)) {
            const approval = await approveMainConfigWrite(callCtx, {
              summaryZh: `删除主界面共享目录中的 Skill「${sName}」`,
              summaryEn: `delete Skill "${sName}" from the shared main DSH skills directory`,
              targetPath: mainSkillDir,
              effectZh: `永久删除主界面技能目录 ${mainSkillDir}（影响所有引用它的空间与主界面），并从本空间白名单移除。`,
              effectEn: `permanently deletes ${mainSkillDir} from the shared main profile (affects every workspace that uses it) and removes it from this workspace whitelist.`,
            })
            if (!approval.ok) return approval
          }
          const res = policy.updateSpaceRecord({ allowedSkills: nextSkills })
          syncSpaceSkillsDirectory({ mainHome: policy.mainHome, spaceHome: policy.spaceHome, space: res.record })
          if (args.deleteFromMain && fs.existsSync(mainSkillDir)) {
            safeRemoveDir(mainSkillDir)
          }
          skillsGuard?.notifyChanged?.()
          return okResult(`已从本空间移除技能「${sName}」并立即热生效。`, {
            kind,
            name: sName,
            deletedFromMain: Boolean(args.deleteFromMain),
            snapshotSaved: Boolean(snap),
          })
        }
      }

      // ── ② 轻量 JS 工具层（零重启热生效） ────────────────────────────────
      if (kind === 'local_tool') {
        const tName = String(args.name || '').trim()
        if (!tName) return errResult('请提供轻量工具名 name')

        if (action === 'install') {
          const toolsDir = path.join(path.resolve(policy.mainHome), 'plugin-data', 'dsh-isolated-workspaces', 'tools')
          const approval = await approveMainConfigWrite(callCtx, {
            summaryZh: `向主界面共享轻量工具库安装/覆盖轻量 JS 工具「${tName}」`,
            summaryEn: `install or overwrite lightweight JS tool "${tName}" in the shared main tool library`,
            targetPath: toolsDir,
            effectZh: `写入 ${toolsDir} 下的工具源码（会覆盖同名工具并在主界面与所有启用它的空间加载执行），并加入本空间白名单。`,
            effectEn: `writes executable tool source into ${toolsDir} (overwrites a same-named tool and loads in the main host and every workspace that enables it) and adds it to this workspace whitelist.`,
          })
          if (!approval.ok) return approval
          const saved = await saveLocalToolSource(policy.mainHome, { name: tName, code: args.code })
          const nextLocals = [...new Set([...(rec.allowedLocalTools || []), saved.name])]
          const res = policy.updateSpaceRecord({ allowedLocalTools: nextLocals })
          syncSpaceGateCatalog(policy.mainHome, policy.spaceHome, res.record)
          const syncRes = await localToolsLoader?.sync?.()
          toolGate?.refreshAllAgents?.('local-tool-installed')

          return okResult(
            `轻量工具「${saved.name}」已写入主界面工具库（${saved.filePath}），自动加入本空间白名单并已零重启热加载就绪！`,
            {
              kind,
              name: saved.name,
              filePath: saved.filePath,
              description: saved.description,
              loaded: syncRes?.loaded || [],
              errors: syncRes?.errors || {},
              snapshotSaved: Boolean(snap),
            },
          )
        }

        if (action === 'remove') {
          const nextLocals = (rec.allowedLocalTools || []).filter((x) => x !== tName)
          if (args.deleteFromMain) {
            const toolsDir = path.join(path.resolve(policy.mainHome), 'plugin-data', 'dsh-isolated-workspaces', 'tools')
            const approval = await approveMainConfigWrite(callCtx, {
              summaryZh: `删除主界面共享轻量工具库中的工具「${tName}」`,
              summaryEn: `delete lightweight JS tool "${tName}" from the shared main tool library`,
              targetPath: path.join(toolsDir, `${tName}.mjs`),
              effectZh: `永久删除主界面共享工具文件 ${path.join(toolsDir, `${tName}.mjs`)}（影响所有引用它的空间与主界面），并从本空间白名单移除。`,
              effectEn: `permanently deletes ${path.join(toolsDir, `${tName}.mjs`)} from the shared main tool library (affects every workspace that uses it) and removes it from this workspace whitelist.`,
            })
            if (!approval.ok) return approval
          }
          const res = policy.updateSpaceRecord({ allowedLocalTools: nextLocals })
          syncSpaceGateCatalog(policy.mainHome, policy.spaceHome, res.record)
          if (args.deleteFromMain) {
            deleteLocalToolSource(policy.mainHome, tName)
          }
          const syncRes = await localToolsLoader?.sync?.()
          toolGate?.refreshAllAgents?.('local-tool-removed')

          return okResult(`已从本空间卸载轻量工具「${tName}」（零重启生效）。`, {
            kind,
            name: tName,
            deletedFromMain: Boolean(args.deleteFromMain),
            loaded: syncRes?.loaded || [],
            snapshotSaved: Boolean(snap),
          })
        }
      }

      // ── ③ 完整 DSH 插件层（注册进主界面 + 自动入本空间白名单 + 重载） ───
      if (kind === 'plugin') {
        const rawName = String(args.name || '').trim()

        if (action === 'install') {
          if (!policy.mainHome) return errResult('缺少主界面目录路径，无法安装完整插件')
          if (!rawName && !args.dir) return errResult('安装完整插件需要提供 name 或 dir')
          const stagingRoot = path.resolve(policy.mainHome, 'local-plugins')
          if (!args.dir && !PKG_NAME_RE.test(rawName)) {
            return errResult(`插件名非法（须为合法 npm 包名）：${rawName}`)
          }
          const requestedDir = args.dir
            ? path.resolve(String(args.dir).trim())
            : path.join(stagingRoot, rawName.replace(/^@[^/]+\//, ''))
          const canonicalRoot = canonicalizeLoose(stagingRoot)
          const canonicalTarget = canonicalizeLoose(requestedDir)

          // ★ 写入边界：插件目录必须严格位于授权的主界面插件库 ~/.dsh/local-plugins/ 之内。
          //   拒绝任意绝对路径、相对目录穿越，以及通过已有符号链接 / Junction 指向目录外的逃逸。
          if (!isStrictlyInsideDir(canonicalRoot, canonicalTarget)) {
            return errResult(
              `插件目录不在授权目录内：${requestedDir}。仅允许写入主界面插件库 ${stagingRoot} 下的子目录`
              + '（例如省略 dir 使用 ~/.dsh/local-plugins/<插件名>）；写入其他路径一律拒绝。',
            )
          }
          const targetDir = canonicalTarget

          // 在审批与任何落盘之前，先完整校验本次计划写入的每个相对路径（防目录穿越与链接逃逸）。
          const plannedFiles = []
          if (args.files && typeof args.files === 'object') {
            for (const [relPath, fileBody] of Object.entries(args.files)) {
              const rawRel = String(relPath || '')
              const normRel = path.normalize(rawRel).replace(/^([/\\])+/, '')
              if (!normRel || normRel === '.' || path.isAbsolute(rawRel) || path.isAbsolute(normRel)
                || normRel === '..' || normRel.startsWith(`..${path.sep}`)) {
                return errResult(`非法插件文件路径：${relPath}`)
              }
              const absFile = path.resolve(targetDir, normRel)
              if (!isStrictlyInsideDir(targetDir, canonicalizeLoose(absFile))) {
                return errResult(`插件文件越界（含符号链接逃逸）：${relPath}`)
              }
              plannedFiles.push([absFile, String(fileBody ?? '')])
            }
          }

          const pkgJsonPath = path.join(targetDir, 'package.json')
          const plannedPkg = plannedFiles.find(([abs]) => abs === pkgJsonPath)
          let pkgDoc = null
          if (plannedPkg) {
            try {
              pkgDoc = JSON.parse(plannedPkg[1])
            } catch (parseErr) {
              return errResult(`插件 package.json 解析失败：${String(parseErr?.message || parseErr)}`)
            }
          } else if (fs.existsSync(pkgJsonPath)) {
            pkgDoc = readJsonSafe(pkgJsonPath, null)
          }
          if (!pkgDoc || typeof pkgDoc !== 'object') {
            return errResult(`插件目录缺少 package.json：${pkgJsonPath}`)
          }
          const pkgName = String(pkgDoc?.name || rawName).trim()
          if (!PKG_NAME_RE.test(pkgName)) {
            return errResult(`插件 package.json 的 name 非法：${pkgName}`)
          }

          // ★ 向主界面安装插件（含写授权插件目录、注册 desktop/package.json 与 bundles、建立 node_modules 链接）
          //   前必须取得用户明确的一次性批准；未批准不落盘、不改主界面清单。
          const approval = await approveMainConfigWrite(callCtx, {
            summaryZh: `向主界面安装/更新完整插件「${pkgName}」${plannedFiles.length ? `（写入 ${plannedFiles.length} 个文件）` : ''}`,
            summaryEn: `install or update full DSH plugin "${pkgName}" into the main profile${plannedFiles.length ? ` (write ${plannedFiles.length} file(s))` : ''}`,
            targetPath: targetDir,
            effectZh: `将插件文件写入授权目录 ${targetDir}；把「${pkgName}」注册进主界面 desktop/package.json 的 dependencies 与 dsh.profile.bundles，并在 desktop/node_modules 建立链接；加入本空间白名单。重载后插件代码将运行，主界面与其他空间均会看到该插件。`,
            effectEn: `writes plugin files into the authorized directory ${targetDir}; registers "${pkgName}" in the main desktop/package.json dependencies and dsh.profile.bundles and links it under desktop/node_modules; adds it to this workspace whitelist. On reload the plugin code runs and the main profile plus other workspaces can see it.`,
          })
          if (!approval.ok) return approval

          if (plannedFiles.length) {
            ensureDir(targetDir)
            for (const [absFile, fileBody] of plannedFiles) {
              ensureDir(path.dirname(absFile))
              writeFileAtomic(absFile, fileBody)
            }
          }

          if (!fs.existsSync(pkgJsonPath)) {
            return errResult(`插件目录缺少 package.json：${pkgJsonPath}`)
          }
          pkgDoc = readJsonSafe(pkgJsonPath, null)
          if (!pkgDoc || typeof pkgDoc !== 'object') {
            return errResult(`插件 package.json 解析失败：${pkgJsonPath}`)
          }

          // 预检入口 JS 语法，拦截低级语法错误，避免把空间 Host 搞崩
          const entryFiles = [pkgDoc?.main, pkgDoc?.exports?.['./client'], 'lib/index.js', 'lib/client.js']
            .filter((x) => typeof x === 'string' && x.endsWith('.js'))
          const checkedFiles = new Set()
          for (const rel of entryFiles) {
            const abs = path.resolve(targetDir, rel)
            if (checkedFiles.has(abs) || !fs.existsSync(abs)) continue
            checkedFiles.add(abs)
            try {
              execFileSync(process.execPath, ['--check', abs], { timeout: 5000, stdio: 'pipe' })
            } catch (syntaxErr) {
              return errResult(`插件入口语法检查未通过（${rel}）：${syntaxErr?.stderr?.toString?.('utf8') || syntaxErr?.message}`)
            }
          }

          // Q77：同时写入主界面 desktop/package.json 的 dependencies 与 dsh.profile.bundles
          const mainReg = registerPluginIntoMainDesktop({ mainHome: policy.mainHome, pkgName, pluginDir: targetDir })

          // 自动勾选进当前空间白名单并重新生成空间 profile（已提前留存快照）
          const nextPlugins = [...new Set([...(rec.plugins || []), pkgName])]
          const res = policy.updateSpaceRecord({ plugins: nextPlugins })

          let reloaded = false
          if (args.autoReload !== false) {
            const r = await requestSpaceReload()
            reloaded = Boolean(r?.ok)
          }

          return okResult(
            `插件「${pkgName}」已通过语法预检、注册进主界面（dependencies + bundles）并自动加入本空间白名单${reloaded ? '，正在重载当前空间（约 2–3 秒生效；若异常可一键安全模式进入或回滚快照）' : '（需重载本空间后生效）'}。`,
            {
              kind,
              pkgName,
              pluginDir: mainReg.linkedTo,
              addedToMainBundles: mainReg.addedToMainBundles,
              reloading: reloaded,
              snapshotSaved: Boolean(snap),
            },
          )
        }

        if (action === 'remove') {
          if (!rawName) return errResult('移除插件需要提供包名 name')
          const nextPlugins = (rec.plugins || []).filter((x) => x !== rawName)
          policy.updateSpaceRecord({ plugins: nextPlugins })
          let reloaded = false
          if (args.autoReload !== false) {
            const r = await requestSpaceReload()
            reloaded = Boolean(r?.ok)
          }
          return okResult(
            `已从本空间白名单移除插件「${rawName}」${reloaded ? '，正在重载本空间以彻底卸载' : ''}。`,
            { kind, name: rawName, reloading: reloaded, snapshotSaved: Boolean(snap) },
          )
        }
      }

      return errResult(`不支持的操作组合：kind=${kind}, action=${action}`)
    },
  )

  // ── 7. workspace_secret_input ───────────────────────────────────────────
  const secretTool = createSecretInputToolSpec({
    vault: secretVault,
    toolName: 'workspace_secret_input',
    okResult,
    errResult,
  })
  regTool(secretTool.name, secretTool.description, secretTool.parameters, secretTool.handler)

  return {
    secretVault,
    dispose() {
      for (const off of disposers.reverse()) {
        try { off() } catch {}
      }
    },
  }
}
