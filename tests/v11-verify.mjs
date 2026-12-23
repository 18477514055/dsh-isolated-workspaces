/**
 * V1.1 专项端到端验证套件（覆盖 Q67–Q84 全部新增能力）：
 * 1. dsh-opencode-pool 零侵入兼容（Q84）与工作空间从属模式端到端桥接转发（Q79/Q80）
 * 2. 常驻身份简报 + 永久必载技能 dsh-workspace-guide（不被白名单屏蔽，支持自定义补充段，Q70/Q71）
 * 3. 工作空间管理常驻工具 + scope:main 旧版共享扩展（Skill / 轻量 JS 工具与语法报错回滚 / 插件注册主界面 dependencies+bundles）
 * 4. 通用 plugin-data 共享 Junction（含桥接插件免挂载保护与取消勾选不删主目录源文件，Q81）
 * 5. Tool Gate catalog.json 独立分组「工作空间管理」验证（Q74）
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { installContextEngine } from '../lib/context-engine.js'
import { ensureDir, readJsonSafe, safeRemoveDir, writeFileAtomic, writeJsonAtomic } from '../lib/fs-utils.js'
import {
  BRIDGE_MANAGED_PLUGINS,
  syncSharedPluginDataJunctions,
  syncSpaceGateCatalog,
} from '../lib/generator.js'
import { installLocalToolsLoader, saveLocalToolSource } from '../lib/local-tools-loader.js'
import { mountMcpProxyServer } from '../lib/mcp-proxy-server.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { installSkillsGuard } from '../lib/skills-guard.js'
import { MANDATORY_WORKSPACE_SKILL_NAME, syncSpaceSkillsDirectory, WORKSPACE_MANAGEMENT_TOOLS } from '../lib/workspace-skill.js'
import { installWorkspaceManagementTools } from '../lib/workspace-tools.js'

const OPENCODE_POOL_ENTRY = process.env.DSH_OPENCODE_POOL_ENTRY || ''

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dshws-v11-'))
  const mainHome = path.join(tmpRoot, 'main-home')
  const projectDir = path.join(tmpRoot, 'proj-a')
  const extraDir = path.join(tmpRoot, 'proj-b')
  const desktopProfileDir = path.join(mainHome, 'profiles', 'desktop')
  ensureDir(desktopProfileDir)
  ensureDir(projectDir)
  ensureDir(extraDir)
  writeJsonAtomic(path.join(desktopProfileDir, 'package.json'), {
    name: 'mock-desktop',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-isolated-workspaces'] } },
  })

  try {
    // ── 1. Registry + Space 创建 ─────────────────────────────────────────
    console.log('=== [1/5] 注册表新字段与必载技能/身份简报校验 ===')
    const registry = new WorkspaceRegistry({ mainHome })
    const space = registry.create({
      name: 'V11测试空间',
      plugins:['dsh-opencode-pool'],
      primaryDir: projectDir,
      allowedSkills: [], // 故意置空，测试 dsh-workspace-guide 仍永久放行
      guideSkillExtra: '本空间特别约定：优先使用中文回复。',
    })
    const spaceHome = path.join(mainHome, 'workspaces', space.id)
    ensureDir(spaceHome)

    // 同步必载技能
    const skillSync = syncSpaceSkillsDirectory({ mainHome, spaceHome, space })
    assert.ok(fs.existsSync(skillSync.mandatoryPath), '应生成 dsh-workspace-guide/SKILL.md')
    const skillMd = fs.readFileSync(skillSync.mandatoryPath, 'utf8')
    assert.ok(skillMd.includes(`name: ${MANDATORY_WORKSPACE_SKILL_NAME}`), '技能名应为 dsh-workspace-guide')
    assert.ok(skillMd.includes('本空间特别约定：优先使用中文回复'), '应包含自定义补充段')

    // 验证 skills-guard 永久放行 dsh-workspace-guide
    const mockSkills = {
      list: () => [{ name: MANDATORY_WORKSPACE_SKILL_NAME }, { name: 'other-skill' }],
      get: (n) => ({ name: n }),
      snapshot: () => [{ name: MANDATORY_WORKSPACE_SKILL_NAME }, { name: 'other-skill' }],
    }
    const mockCtx = {
      get: (k) => (k === 'skills' ? mockSkills : null),
      on: () => () => {},
      emit: () => {},
      waterfall: () => () => {},
    }
    const sg = installSkillsGuard({
      ctx: mockCtx,
      mainHome,
      spaceHome,
      getSpaceRecord: () => registry.get(space.id),
    })
    assert.deepEqual(mockSkills.list().map((x) => x.name), [MANDATORY_WORKSPACE_SKILL_NAME], '空 allowedSkills 下 dsh-workspace-guide 必须永久放行')
    assert.equal(mockSkills.get('other-skill'), undefined, '未授权技能应被过滤')
    assert.ok(mockSkills.get(MANDATORY_WORKSPACE_SKILL_NAME), 'get 必载技能必须放行')
    sg.dispose()

    // 验证上下文引擎自动注入常驻工作空间身份简报
    const ctxEngine = installContextEngine({
      ctx: mockCtx,
      spaceHome,
      primaryDir: projectDir,
      extraDirs: [],
      getSpaceRecord: () => registry.get(space.id),
      updateSpaceRecord: (p) => registry.update(space.id, p),
    })
    const preview = ctxEngine.previewContext('')
    const idBlock = preview.blocks.find((b) => b.sourceId === 'workspace:identity')
    assert.ok(idBlock && idBlock.enabled && idBlock.effectiveText.includes('V11测试空间') && idBlock.effectiveText.includes(MANDATORY_WORKSPACE_SKILL_NAME), '预览必须包含常驻工作空间身份简报')
    ctxEngine.dispose()
    console.log('  PASS  必载技能永久放行 + 自定义补充段 + 常驻身份简报')

    // ── 2. 常驻管理工具 + 主端共享扩展兼容性 ─────────────────────────
    console.log(`=== [2/5] ${WORKSPACE_MANAGEMENT_TOOLS.length} 个工作空间管理工具与主端共享扩展（Skill / 轻量工具 / 完整插件） ===`)
    const registeredTools = new Map()
    const approvalRequests = []
    let approvalDecision = 'allowed-once'
    let approvalAvailable = true
    const approvalSvc = {
      request: async (req) => {
        approvalRequests.push(req)
        return typeof approvalDecision === 'function' ? approvalDecision(req) : approvalDecision
      },
    }
    const toolCtx = {
      get: (k) => {
        if (k === 'tools') return toolSvc
        if (k === 'approval') return approvalAvailable ? approvalSvc : null
        return null
      },
      on: () => () => {},
      emit: () => {},
      waterfall: () => () => {},
    }
    const testExec = { agent: { id: 'v11-test-agent', session: { id: 'v11-test-session' } }, callId: 'v11-call-1' }
    const toolSvc = {
      register: (tool) => {
        assert.equal(typeof tool.name, 'string', 'ToolsService.register 要求扁平 tool.name')
        assert.equal(tool.definition, undefined, 'ToolsService.register 禁止 definition 嵌套壳')
        registeredTools.set(tool.name, tool)
        return () => { registeredTools.delete(tool.name) }
      },
      visible: () => registeredTools,
    }

    const policy = {
      spaceId: space.id,
      spaceName: space.name,
      mainHome,
      spaceHome,
      primaryDir: projectDir,
      extraDirs: [],
      safeMode: false,
      getSpaceRecord: () => registry.get(space.id),
      updateSpaceRecord: (p) => ({ record: registry.update(space.id, p), pluginsChanged: false }),
    }
    const localLoader = installLocalToolsLoader({
      ctx: toolCtx,
      mainHome,
      mode: 'space',
      getEnabledNames: () => registry.get(space.id)?.allowedLocalTools || [],
      getRuntimeEnv: () => ({ spaceId: space.id, primaryDir: projectDir }),
    })
    let reloadCount = 0
    const wsTools = installWorkspaceManagementTools({
      ctx: toolCtx,
      policy,
      onlineAssets: async ({kind,action}) => ({ok:true,kind,action,items:[]}),
      config: {},
      mcpClient: { getCatalog: () => ({ servers: [], tools: [] }), getRegisteredToolNames: () => [], syncCatalog: async () => {} },
      toolGate: { refreshAllAgents: () => {} },
      skillsGuard: { notifyChanged: () => {} },
      contextEngine: installContextEngine({
        ctx: toolCtx,
        spaceHome,
        primaryDir: projectDir,
        extraDirs: [],
        getSpaceRecord: policy.getSpaceRecord,
        updateSpaceRecord: policy.updateSpaceRecord,
      }),
      localToolsLoader: localLoader,
      collectModels: async () => [{ key: 'deepseek-official/deepseek-chat', name: 'DeepSeek Chat', providerName: 'DeepSeek' }],
      collectSkills: () => [],
      requestSpaceReload: async () => { reloadCount++; return { ok: true, reloading: true } },
    })

    assert.equal(WORKSPACE_MANAGEMENT_TOOLS.length, 8)
    assert.ok(registeredTools.has('workspace_online_extensions'))
    for (const tn of WORKSPACE_MANAGEMENT_TOOLS) {
      assert.ok(registeredTools.has(tn), `应注册常驻工具 ${tn}`)
    }

    // 2a. workspace_inspect & workspace_dirs
    const insRes = await registeredTools.get('workspace_inspect').execute({})
    assert.equal(insRes.ok, true)
    const dirAddRes = await registeredTools.get('workspace_dirs').execute({ action: 'add', path: extraDir })
    assert.equal(dirAddRes.ok, true)
    assert.equal(registry.get(space.id).extraDirs.length, 1)

    // 2b. Layer ① Skill 零重启热安装
    // ★ 新增安全约束：写入主界面配置前必须取得用户明确批准；被拒绝则绝不落盘
    approvalDecision = 'rejected'
    const skillDenied = await registeredTools.get('workspace_extensions').execute({ scope: 'main',
      kind: 'skill',
      action: 'install',
      name: 'denied-skill',
      content: '---\nname: denied-skill\ndescription: 应被审批拒绝\n---\n\n# 不应写入\n',
    }, { ...testExec, callId: 'v11-call-deny-skill' })
    assert.equal(skillDenied.ok, false, '用户拒绝审批后不得安装 Skill')
    assert.equal(fs.existsSync(path.join(mainHome, 'skills', 'denied-skill')), false, '被拒绝时不得写入主界面技能目录')
    assert.equal(registry.get(space.id).allowedSkills.includes('denied-skill'), false, '被拒绝时不得加入本空间白名单')
    assert.equal(approvalRequests.length, 1, '安装 Skill 前必须请求用户审批')
    assert.equal(approvalRequests[0].toolName, 'workspace_extensions')
    assert.equal(approvalRequests[0].callId, 'v11-call-deny-skill')
    assert.ok(String(approvalRequests[0].reason).includes('denied-skill'), '审批原因应点名目标 Skill')
    assert.ok(approvalRequests[0].displayReason?.zh && approvalRequests[0].displayReason?.en, '审批应带中英文说明')

    approvalDecision = 'allowed-once'
    const skRes = await registeredTools.get('workspace_extensions').execute({ scope: 'main',
      kind: 'skill',
      action: 'install',
      name: 'demo-helper',
      content: '---\nname: demo-helper\ndescription: 示例辅助技能\n---\n\n# 示例辅助\n',
    }, testExec)
    assert.equal(skRes.ok, true)
    assert.equal(approvalRequests.length, 2, '允许后安装 Skill 应已请求并消费审批')
    assert.ok(fs.existsSync(path.join(mainHome, 'skills', 'demo-helper', 'SKILL.md')), 'Skill 应落盘到主界面正常目录')
    assert.ok(fs.existsSync(path.join(spaceHome, 'skills', 'demo-helper', 'SKILL.md')), 'Skill 应软链进空间')
    assert.ok(registry.get(space.id).allowedSkills.includes('demo-helper'), 'Skill 应自动进本空间白名单')

    // 2c. Layer ② 轻量 JS 工具零重启热安装 + 执行 + 语法报错回滚
    const ltCode = `export default {
      name: 'demo_checksum',
      description: '计算字符串长度测试工具',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      async execute(args, env) {
        return { ok: true, text: 'len=' + String(args.text || '').length + '@' + env.spaceId }
      }
    }`
    // ★ 审批通道缺失（fail-closed）与不可用时，轻量工具绝不能写入主界面工具库
    approvalAvailable = false
    const ltNoApprovalChannel = await registeredTools.get('workspace_extensions').execute({ scope: 'main',
      kind: 'local_tool',
      action: 'install',
      name: 'no_channel_tool',
      code: ltCode,
    }, testExec)
    assert.equal(ltNoApprovalChannel.ok, false, '无审批服务时必须拒绝主界面写入')
    assert.equal(fs.existsSync(path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'tools', 'no_channel_tool.mjs')), false)
    approvalAvailable = true
    approvalDecision = 'unavailable'
    const ltUnavailable = await registeredTools.get('workspace_extensions').execute({ scope: 'main',
      kind: 'local_tool',
      action: 'install',
      name: 'unavailable_tool',
      code: ltCode,
    }, testExec)
    assert.equal(ltUnavailable.ok, false, '审批 unavailable 时必须 fail-closed')
    assert.equal(fs.existsSync(path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'tools', 'unavailable_tool.mjs')), false)
    approvalDecision = 'allowed-once'
    const ltRes = await registeredTools.get('workspace_extensions').execute({ scope: 'main',
      kind: 'local_tool',
      action: 'install',
      name: 'demo_checksum',
      code: ltCode,
    }, { ...testExec, callId: 'v11-call-local-tool' })
    assert.equal(ltRes.ok, true, ltRes.text)
    assert.equal(approvalRequests.at(-1).callId, 'v11-call-local-tool', '轻量工具安装同样必须审批')
    assert.ok(registeredTools.has('demo_checksum'), '轻量工具应零重启注册到 ctx.tools')
    const ltExec = await registeredTools.get('demo_checksum').execute({ text: 'hello' })
    assert.equal(ltExec.ok, true)
    assert.equal(ltExec.text, `len=5@${space.id}`)
    // 坏语法工具应校验拒绝并自动回滚
    await assert.rejects(
      () => saveLocalToolSource(mainHome, { name: 'broken_tool', code: 'export default {{{ syntax error' }),
      /校验失败/,
    )
    assert.equal(fs.existsSync(path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'tools', 'broken_tool.mjs')), false, '坏工具文件必须自动回滚清理')

    // 2d. Layer ③ 完整 DSH 插件注册到主界面 dependencies + dsh.profile.bundles 并自动加入本空间白名单
    const beforeOutside = approvalRequests.length
    const outsideDir = path.join(tmpRoot, 'outside-plugin')
    const outsideRes = await registeredTools.get('workspace_extensions').execute({ scope: 'main',
      kind: 'plugin',
      action: 'install',
      name: 'dsh-outside',
      dir: outsideDir,
      files: { 'package.json': JSON.stringify({ name: 'dsh-outside', version: '0.1.0' }) },
      autoReload: false,
    }, testExec)
    assert.equal(outsideRes.ok, false, '未经授权的任意目录必须被拒绝')
    assert.ok(String(outsideRes.error || outsideRes.text).includes('授权目录'), '拒绝信息应说明授权目录边界')
    assert.equal(fs.existsSync(outsideDir), false, '被拒绝时不得在授权目录之外创建文件')
    assert.equal(approvalRequests.length, beforeOutside, '目录不合法时应在请求审批前拒绝')

    const traversalFilesRes = await registeredTools.get('workspace_extensions').execute({ scope: 'main',
      kind: 'plugin',
      action: 'install',
      name: 'dsh-path-escape',
      files: {
        'package.json': JSON.stringify({ name: 'dsh-path-escape', version: '0.1.0' }),
        '../escape.txt': 'nope',
      },
      autoReload: false,
    }, testExec)
    assert.equal(traversalFilesRes.ok, false, 'files 相对路径穿越必须被拒绝')
    assert.equal(fs.existsSync(path.join(mainHome, 'local-plugins', 'escape.txt')), false, '不得因路径穿越写出授权目录')
    assert.equal(fs.existsSync(path.join(mainHome, 'local-plugins', 'dsh-path-escape')), false, '校验失败时不应先创建插件目录')

    const linkBase = path.join(mainHome, 'local-plugins')
    const linkTarget = path.join(tmpRoot, 'junction-outside-target')
    ensureDir(linkBase)
    ensureDir(linkTarget)
    const linkPluginDir = path.join(linkBase, 'dsh-link-escape')
    try {
      fs.symlinkSync(linkTarget, linkPluginDir, process.platform === 'win32' ? 'junction' : 'dir')
      const linkEscapeRes = await registeredTools.get('workspace_extensions').execute({ scope: 'main',
        kind: 'plugin',
        action: 'install',
        name: 'dsh-link-escape',
        dir: linkPluginDir,
        files: { 'package.json': JSON.stringify({ name: 'dsh-link-escape', version: '0.1.0' }) },
        autoReload: false,
      }, testExec)
      assert.equal(linkEscapeRes.ok, false, '通过目录联接/符号链接指向授权目录之外必须被拒绝')
      assert.equal(fs.existsSync(path.join(linkTarget, 'package.json')), false, '链接目标目录不得被写入')
    } catch (linkErr) {
      if (process.platform === 'win32') throw linkErr
    } finally {
      try { fs.unlinkSync(linkPluginDir) } catch {}
    }

    approvalDecision = 'rejected'
    const pluginDeniedRes = await registeredTools.get('workspace_extensions').execute({ scope: 'main',
      kind: 'plugin',
      action: 'install',
      name: 'dsh-denied-plugin',
      files: {
        'package.json': JSON.stringify({ name: 'dsh-denied-plugin', version: '0.1.0', type: 'module', main: 'lib/index.js' }),
        'lib/index.js': 'export const name = "dsh-denied-plugin"; export function apply() { return () => {} }\n',
      },
      autoReload: true,
    }, testExec)
    assert.equal(pluginDeniedRes.ok, false, '拒绝审批后不得安装完整插件')
    assert.equal(fs.existsSync(path.join(mainHome, 'local-plugins', 'dsh-denied-plugin')), false, '被拒绝时不得写入任何插件文件')
    assert.equal(readJsonSafe(path.join(desktopProfileDir, 'package.json'), {}).dependencies['dsh-denied-plugin'], undefined, '被拒绝时不得修改主界面 dependencies')
    assert.equal(registry.get(space.id).plugins.includes('dsh-denied-plugin'), false)
    approvalDecision = 'allowed-once'

    const plRes = await registeredTools.get('workspace_extensions').execute({ scope: 'main',
      kind: 'plugin',
      action: 'install',
      name: 'dsh-demo-mini',
      files: {
        'package.json': JSON.stringify({ name: 'dsh-demo-mini', version: '0.1.0', type: 'module', main: 'lib/index.js' }, null, 2),
        'cordis.patch.yml': '- id: dsh-demo-mini\n  name: dsh-demo-mini\n',
        'lib/index.js': 'export const name = "dsh-demo-mini"; export function apply() { return () => {} }\n',
      },
      autoReload: true,
    }, { ...testExec, callId: 'v11-call-plugin' })
    assert.equal(plRes.ok, true, plRes.text)
    const lastApproval = approvalRequests.at(-1)
    assert.equal(lastApproval.callId, 'v11-call-plugin', '插件安装必须审批')
    assert.ok(String(lastApproval.reason).includes('dsh-demo-mini'), '插件审批原因应点名包名')
    assert.ok(String(lastApproval.reason).includes('local-plugins'), '插件审批原因应标明授权目录')
    const desktopPkg = readJsonSafe(path.join(desktopProfileDir, 'package.json'), {})
    assert.ok(String(desktopPkg.dependencies['dsh-demo-mini'] || '').startsWith('link:'), '应写入主界面 dependencies')
    assert.ok(desktopPkg.dsh.profile.bundles.includes('dsh-demo-mini'), '应写入主界面 dsh.profile.bundles')
    assert.ok(registry.get(space.id).plugins.includes('dsh-demo-mini'), '应自动勾选进本空间白名单')
    assert.equal(reloadCount, 1, '应触发本空间重载')

    wsTools.dispose()
    localLoader.dispose()
    console.log('  PASS  常驻工具与 scope:main 扩展（Skill/轻量工具/完整插件）全部闭环')

    // ── 3. Tool Gate catalog.json 防误分组校验（非 MCP 插件工具必须留在 ungrouped） ──
    console.log('=== [3/5] Tool Gate catalog.json 非 MCP 工具不分组校验 ===')
    syncSpaceGateCatalog(mainHome, spaceHome, registry.get(space.id))
    const gateCat = readJsonSafe(path.join(spaceHome, 'plugin-data', 'dsh-int-tool-visibility-gate', 'catalog.json'), {})
    assert.equal(gateCat.plugins['dsh-isolated-workspaces'], undefined, '非 MCP 插件工具不应编入 plugin 分组')
    assert.equal(gateCat.plugins['dsh-isolated-workspaces-local-tools'], undefined, '非 MCP 轻量工具不应编入 plugin 分组')
    console.log('  PASS  catalog.json 保持非 MCP 插件工具在 ungrouped（不因模板集体不可见）')

    // ── 4. 通用 plugin-data 共享 Junction 与桥接保护校验 ─────────────────
    console.log('=== [4/5] 通用 plugin-data 共享 Junction 与安全摘除校验 ===')
    const mainPromptDir = path.join(mainHome, 'plugin-data', 'dsh-prompt-palette')
    ensureDir(mainPromptDir)
    writeFileAtomic(path.join(mainPromptDir, 'prompts.json'), '{"items":["hello"]}')
    const jRes = syncSharedPluginDataJunctions({
      mainHome,
      spaceHome,
      sharedPluginData: ['dsh-prompt-palette', 'dsh-opencode-pool'], // 故意混入桥接插件验证被跳过
    })
    assert.deepEqual(jRes.linked, ['dsh-prompt-palette'], '仅非桥接插件应挂载 Junction')
    assert.equal(BRIDGE_MANAGED_PLUGINS.has('dsh-opencode-pool'), true)
    assert.ok(fs.existsSync(path.join(spaceHome, 'plugin-data', 'dsh-prompt-palette', 'prompts.json')), '空间应可读主界面共享数据')
    // 取消勾选后摘除 Junction，绝对保留主界面原文件
    const uRes = syncSharedPluginDataJunctions({ mainHome, spaceHome, sharedPluginData: [] })
    assert.deepEqual(uRes.unlinked, ['dsh-prompt-palette'])
    assert.ok(fs.existsSync(path.join(mainPromptDir, 'prompts.json')), '取消共享绝不能删除主界面原文件')
    console.log('  PASS  plugin-data Junction 挂载/保护/安全摘除校验通过')

    // ── 5. 通用主 Host 插件路由桥接联调（+ 可选 dsh-opencode-pool 实测） ──
    console.log('=== [5/5] 主 Host 通用插件路由桥接（/plugin-bridge）联调 ===')
    const token = 'test-bridge-token-123456'
    let prefixHandler = null
    const mockMainCtx = {
      get: (k) => (k === 'webServer' ? {
        register: ({ handler }) => { prefixHandler = handler; return () => {} },
      } : null),
    }
    const mockHostMgr = {
      verifyMcpProxyToken: (sid, tk) => sid === space.id && tk === token,
    }
    mountMcpProxyServer({ ctx: mockMainCtx, registry, hostManager: mockHostMgr, prefix: '/dsh-isolated-workspaces/mcp-proxy' })

    const fakeMainState = { ok: true, accounts: [{ id: 'a1', label: '主力号' }], mode: 'main-host' }
    globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__ = new Map([
      ['opencode-pool', async ({ method, subPath, body }) => {
        if (subPath === '/state.json') return { status: 200, body: fakeMainState }
        if (subPath === '/action.json' && method === 'POST') return { status: 200, body: { ok: true, echoed: body.action } }
        return { status: 404, body: { ok: false } }
      }],
    ])

    const mainSrv = http.createServer((req, res) => void prefixHandler(req, res))
    await new Promise((r) => mainSrv.listen(0, '127.0.0.1', r))
    const mainPort = mainSrv.address().port

    // 直接验证主 Host /plugin-bridge 鉴权转发
    const directState = await fetch(`http://127.0.0.1:${mainPort}/dsh-isolated-workspaces/mcp-proxy/plugin-bridge/opencode-pool/state.json`, {
      headers: { 'x-workspace-id': space.id, 'x-workspace-token': token },
    }).then((r) => r.json())
    assert.deepEqual(directState, fakeMainState)
    const directAct = await fetch(`http://127.0.0.1:${mainPort}/dsh-isolated-workspaces/mcp-proxy/plugin-bridge/opencode-pool/action.json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-workspace-id': space.id, 'x-workspace-token': token },
      body: JSON.stringify({ action: 'pin', sessionId: 'ses-999', accountId: 'a1' }),
    }).then((r) => r.json())
    assert.equal(directAct.ok, true)
    assert.equal(directAct.echoed, 'pin')

    if (OPENCODE_POOL_ENTRY) {
      const ocMod = await import(OPENCODE_POOL_ENTRY)
      assert.equal(ocMod.detectWorkspaceBridge({}), null, '无工作空间环境变量时必须返回 null（100% 原版行为）')
      assert.equal(ocMod.detectWorkspaceBridge({ DSH_WORKSPACES_MODE: 'main' }), null)
    }

    mainSrv.close()
    delete globalThis.__DSH_WORKSPACES_PLUGIN_BRIDGES__
    console.log('  PASS  主 Host 插件路由桥接与鉴权转发验证通过')
    console.log('\n🎉 V1.1 专项验证 5/5 全部 PASS！')
  } finally {
    safeRemoveDir(tmpRoot)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
