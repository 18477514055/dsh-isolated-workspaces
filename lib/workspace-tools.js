/**
 * 工作空间专属管理与三层自扩展工具集（Q72–Q78 + Q82）。
 *
 * 精简为 6 个合并动作工具，独立归入工具可见性门控分组「工作空间管理」（默认常驻）：
 * 1. `workspace_inspect`    — 查询当前空间概况、目录、四维白名单、已加载扩展与运行态
 * 2. `workspace_catalog`    — 查询主界面插件/MCP/模型/Skills/轻量工具候选池
 * 3. `workspace_context`    — 查看与调整空间系统指令、空间必注层及单对话上下文块
 * 4. `workspace_dirs`       — 查看、添加或移除当前空间的附加工作目录（同步沙箱与工作区）
 * 5. `workspace_whitelist`  — 热调整 MCP/模型/子代理模型/Skills/插件/轻量工具/共享数据白名单及发起重载
 * 6. `workspace_extensions` — 三层自扩展安装/卸载闭环（Skill 零重启 / 轻量 JS 工具零重启 / 完整插件 link 主界面+本空间重载）
 *
 * 所有修改遵循「信任优先直接执行 + 修改前自动打配置快照 + 返回改动摘要与一键回滚提示」（Q73）。
 */

import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ensureDir, lossless, readJsonSafe, writeFileAtomic, writeJsonAtomic } from './fs-utils.js'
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
  syncSharedPluginDataJunctions,
  syncSpaceGateCatalog,
} from './generator.js'
import { readSpaceScheduledTasks } from './host-manager.js'
import {
  deleteLocalToolSource,
  listLocalToolsCatalog,
  saveLocalToolSource,
  STANDARD_LOCAL_TOOL_OUTPUT,
} from './local-tools-loader.js'
import { canonicalizeDirectory } from './paths.js'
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
 * 安装 6 个常驻「工作空间管理」工具到空间 Host `ctx.tools`。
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
  } = opts

  const toolsSvc = ctx?.get?.('tools') || ctx?.tools
  if (!toolsSvc || typeof toolsSvc.register !== 'function') {
    return { dispose() {} }
  }

  const disposers = []

  function snapshotNow() {
    try {
      const profileDir = path.join(policy.spaceHome, 'profiles', 'web')
      return saveProfileSnapshot(policy.spaceHome, profileDir)
    } catch {
      return null
    }
  }

  function regTool(name, description, parameters, handler) {
    const off = toolsSvc.register({
      definition: {
        name,
        description,
        parameters,
        output: STANDARD_LOCAL_TOOL_OUTPUT,
      },
      execute: async (args, callCtx) => {
        try {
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
    '查看当前隔离工作空间的完整概况、主附目录、四维白名单（插件/MCP/模型/Skills/轻量工具）、共享数据目录与运行状态。',
    {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          description: '可选过滤视图：all（默认）| overview | whitelists | dirs | extensions',
        },
      },
    },
    async (args) => {
      const rec = policy.getSpaceRecord()
      if (!rec) return errResult('无法读取当前工作空间记录')
      const section = String(args.section || 'all')
      const credSvc = ctx?.get?.('credentials')
      const exclusivePlugins = policy.mainHome ? readSpaceExclusivePlugins({ mainHome: policy.mainHome, spaceId: policy.spaceId }) : []
      const directMcpServers = policy.mainHome
        ? Object.keys(readSpaceDirectMcpServers({ mainHome: policy.mainHome, spaceId: policy.spaceId, installAnchor: config?.installAnchor }))
        : []
      const scheduledTasks = policy.mainHome ? readSpaceScheduledTasks(policy.mainHome, policy.spaceId) : []
      const overview = {
        spaceId: rec.id,
        spaceName: rec.name,
        safeMode: policy.safeMode,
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
    '热调整当前工作空间的白名单（MCP / 模型 / 子代理模型 / Skills / 轻量工具 / 插件 / 共享插件数据目录），或触发当前空间 Host 重载。',
    {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: '目标维度：mcp | direct_mcp（空间独立直连主界面未启用 MCP）| models | subagent_models | skills | local_tools | plugins | shared_data | reload',
        },
        action: {
          type: 'string',
          description: '动作：add | remove | set | reload',
        },
        items: {
          type: 'array',
          items: { type: 'string' },
          description: '条目列表（MCP 可传 server 名或 mcp:<server>；模型传 provider/model；插件传包名）',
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
          description: '当修改 plugins / shared_data 时是否自动触发当前空间重载（默认 false，可按需开启）',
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
    '在工作空间内直接安装、更新或移除三层自扩展（① skill 写入主界面 ~/.dsh/skills 零重启热生效；② local_tool 写入主界面轻量工具库零重启热生效；③ plugin 注册进主界面 desktop/package.json 并自动加入本空间白名单重载）。所有产物自动进本空间白名单，无需用户手动勾选。',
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
          description: '当 kind=plugin 时的已有插件目录绝对路径（留空则默认使用 ~/.dsh/local-plugins/<name>）',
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
          description: '当 action=remove 时是否同时删除主界面源文件（默认 false，仅从本空间白名单移除）',
        },
      },
      required: ['kind', 'action'],
    },
    async (args) => {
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
          ensureDir(mainSkillDir)
          const skillFile = path.join(mainSkillDir, 'SKILL.md')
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
          const res = policy.updateSpaceRecord({ allowedSkills: nextSkills })
          syncSpaceSkillsDirectory({ mainHome: policy.mainHome, spaceHome: policy.spaceHome, space: res.record })
          if (args.deleteFromMain && fs.existsSync(mainSkillDir)) {
            fs.rmSync(mainSkillDir, { recursive: true, force: true })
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
        const targetDir = args.dir
          ? path.resolve(String(args.dir).trim())
          : (rawName ? path.join(policy.mainHome, 'local-plugins', rawName.replace(/^@[^/]+\//, '')) : '')

        if (action === 'install') {
          if (!targetDir) return errResult('安装完整插件需要提供 name 或 dir')
          if (args.files && typeof args.files === 'object') {
            ensureDir(targetDir)
            for (const [relPath, fileBody] of Object.entries(args.files)) {
              const normRel = path.normalize(String(relPath || '')).replace(/^([/\\])+/, '')
              if (!normRel || normRel.startsWith('..') || path.isAbsolute(normRel)) {
                return errResult(`非法插件文件路径：${relPath}`)
              }
              const absFile = path.join(targetDir, normRel)
              if (!absFile.toLowerCase().startsWith(targetDir.toLowerCase())) {
                return errResult(`插件文件越界：${relPath}`)
              }
              ensureDir(path.dirname(absFile))
              writeFileAtomic(absFile, String(fileBody ?? ''))
            }
          }

          const pkgJsonPath = path.join(targetDir, 'package.json')
          if (!fs.existsSync(pkgJsonPath)) {
            return errResult(`插件目录缺少 package.json：${pkgJsonPath}`)
          }
          const pkgDoc = readJsonSafe(pkgJsonPath, null)
          const pkgName = String(pkgDoc?.name || rawName).trim()
          if (!PKG_NAME_RE.test(pkgName)) {
            return errResult(`插件 package.json 的 name 非法：${pkgName}`)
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

  return {
    dispose() {
      for (const off of disposers.reverse()) {
        try { off() } catch {}
      }
    },
  }
}
