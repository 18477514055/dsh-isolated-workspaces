/**
 * P5 全量端到端综合集成验收脚本（覆盖 P1 + P2 + P3 + P4 全栈闭环）：
 *
 * 1. 客户端经典脚本 `lib/client.js` 双态（主界面态 + 空间态）仿真激活验证：
 *    - 验证 `window.__ModuleLoader__.load({ id: 'dsh-workspaces', factory })` 零报错激活；
 *    - 验证主界面态注册 `sidebar.panellist`、`main`、`shell.overlay`、`settings.section`；
 *    - 验证空间态注册 `dsh-workspaces-space-settings`、`conversation.input.right` 并打上 `data-dsh-workspace-mode="1"`；
 *    - 验证 dispose() 干净卸载无残留；
 * 2. 真实空间 `web` Host 全栈运行态端到端验收（零模拟）：
 *    - 真实拉起 `DeepSeek Harness.exe --profile web` 加载完整 `dsh-workspaces` 插件栈；
 *    - 核验全部核心 HTTP API 端到端返回 200：
 *      - `/dsh-workspaces/health`
 *      - `/dsh-workspaces/space-info`（确认双层只读凭据、多根 windows-acl 沙箱、内置融合台账 1.8.1、工具门控全部就绪）
 *      - `/dsh-workspaces/context/preview`（确认多目录清单 + 附加目录 AGENTS.md 自动扫描 + Token 估算）
 *      - `/dsh-workspaces/context/space` & `/dsh-workspaces/context/session`（热修改立即反映在 preview 中）
 *      - `/dsh-workspaces/tools/tristate`（三态门控视图）
 *      - `/dsh-workspaces/ledger/summary`（台账已自动初始化并可读概览）
 *      - `/dsh-workspaces/space-settings`（热改白名单不需重启，改插件白名单返回 `needsReload: true`）
 *    - 核验前端首页 HTML 与客户端启动图包含 `dsh-workspaces` 且无激活报错；
 * 3. 验证 `tools/sync-vendor.mjs --check` 通过。
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { safeRemoveDir } from '../lib/fs-utils.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { installMainOrchestratorTools } from '../lib/main-orchestrator-tools.js'
import { callSpaceInternalDelegate } from '../lib/space-delegate.js'
import { resolveDshInstall } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const PLUGIN_ROOT = path.resolve(__dirname, '..')

const install = resolveDshInstall()
assert.ok(install.executablePath && install.installAnchor && install.dshBinPath, '缺少 DSH 安装环境')

/**
 * 在隔离 VM 中仿真验证 lib/client.js 在主界面态和空间态的完整激活流程。
 */
async function verifyClientBundle(mode) {
  const clientCode = fs.readFileSync(path.join(PLUGIN_ROOT, 'lib', 'client.js'), 'utf8')
  const registeredSlots = []
  const attrs = new Map()
  const loadedModules = {}

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: { getItem: () => 'zh', setItem: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    __ModuleLoader__: {
      modules: loadedModules,
      load(def) {
        loadedModules[def.id] = def
      },
    },
  }
  const fakeDocument = {
    documentElement: {
      lang: 'zh-CN',
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
      getAttribute: (k) => attrs.get(k),
    },
    head: { appendChild: () => {} },
    body: {},
    getElementById: () => null,
    createElement: (tag) => ({ tag, id: '', textContent: '', remove() {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  }

  const fakeFetch = async (url) => {
    let payload = { ok: true }
    if (String(url).includes('/health')) {
      payload = { ok: true, mode }
    } else if (String(url).includes('/spaces')) {
      payload = { ok: true, spaces: [] }
    } else if (String(url).includes('/catalog')) {
      payload = { ok: true, plugins: [], mcp: { servers: [], tools: [] }, models: [], skills: [], toolGateTemplates: [] }
    } else if (String(url).includes('/space-info')) {
      payload = { ok: true, mode: 'space', spaceId: 'ws-sim', spaceName: 'Sim Space', primaryDir: 'D:\\p', extraDirs: [] }
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload),
    }
  }

  const sandbox = {
    window: fakeWindow,
    document: fakeDocument,
    navigator: { language: 'zh-CN' },
    fetch: fakeFetch,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  }
  vm.runInNewContext(clientCode, sandbox, { filename: 'lib/client.js' })
  assert.ok(loadedModules['dsh-isolated-workspaces'], 'client.js 必须以 id="dsh-isolated-workspaces" 注册到 __ModuleLoader__')

  const fakeRequire = (name) => {
    if (name === 'react' || name === 'react-dom') return createRequire(import.meta.url)(name)
    throw new Error(`意外 require 了未允许的模块: ${name}`)
  }

  const pluginObj = loadedModules['dsh-isolated-workspaces'].factory(fakeRequire)
  assert.equal(pluginObj.name, 'dsh-isolated-workspaces')
  assert.deepEqual([...pluginObj.inject], ['slots'])

  const fakeCtx = {
    get: () => null,
    slots: {
      inject(slotName, cb) {
        return cb()
      },
      register(options, Comp) {
        assert.equal(typeof Comp, 'function', `槽位 ${options.name} 第二参数必须是组件函数`)
        registeredSlots.push(options)
        return () => {}
      },
    },
  }

  const dispose = pluginObj.apply(fakeCtx)
  // 等待 /health 微任务完成条件槽位挂载
  await new Promise((r) => setTimeout(r, 30))

  const slotNames = registeredSlots.map((o) => o.name)
  assert.ok(slotNames.includes('sidebar.panellist'), `${mode}: 必须注册 sidebar.panellist`)
  assert.ok(slotNames.includes('main'), `${mode}: 必须注册 main`)
  assert.ok(slotNames.includes('shell.overlay'), `${mode}: 必须注册 shell.overlay`)

  if (mode === 'main') {
    assert.ok(slotNames.includes('settings.section'), '主界面态必须注册 settings.section 全局设置')
    assert.equal(attrs.get('data-dsh-workspace-mode'), undefined, '主界面态绝不能打空间侧栏清空标记')
  } else {
    assert.equal(attrs.get('data-dsh-workspace-mode'), '1', '空间态必须打 data-dsh-workspace-mode="1"')
    assert.ok(slotNames.includes('conversation.input.right'), '空间态必须挂载 conversation.input.right 目录徽章与上下文按钮')
    assert.ok(
      registeredSlots.some((o) => o.name === 'main' && o.key === 'dsh-workspaces-space-settings'),
      '空间态必须注册本空间设置面板',
    )
  }

  dispose()
  if (mode === 'space') {
    assert.equal(attrs.get('data-dsh-workspace-mode'), undefined, 'dispose 后必须清理 data-dsh-workspace-mode')
  }
}

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-p5-e2e-'))
const mainHome = path.join(rootTmp, 'main-home')
const dirPrimary = path.join(rootTmp, 'proj-primary')
const dirExtra = path.join(rootTmp, 'proj-extra')
fs.mkdirSync(path.join(mainHome, 'profiles', 'desktop'), { recursive: true })
fs.mkdirSync(dirPrimary, { recursive: true })
fs.mkdirSync(dirExtra, { recursive: true })

fs.writeFileSync(
  path.join(mainHome, '.credentials.yaml'),
  'version: 1\nrefs:\n  DEEPSEEK_API_KEY: "fixture-p5-value"\n',
  'utf8',
)
fs.writeFileSync(
  path.join(mainHome, 'profiles', 'desktop', 'package.json'),
  JSON.stringify({ name: 'mock-desktop', dependencies: { 'dsh-session-hub': '1.3.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app','dsh-session-hub'] } } }),
  'utf8',
)
fs.writeFileSync(path.join(dirExtra, 'AGENTS.md'), '# Extra Repo Rules\nFollow strict typing.\n', 'utf8')

let hostManager = null

try {
  const modules = path.join(mainHome, 'profiles', 'desktop', 'node_modules')
  fs.mkdirSync(modules, {recursive:true})
  fs.symlinkSync(path.join(PLUGIN_ROOT,'vendor','session-hub'), path.join(modules,'dsh-session-hub'), 'junction')
  console.log('=== [1/3] 仿真激活验证 lib/client.js（主界面态 + 空间态双态零报错） ===')
  await verifyClientBundle('main')
  await verifyClientBundle('space')
  console.log('✓ [1/3] client.js 主界面态 & 空间态双态激活、槽位注册与卸载全部通过')

  console.log('=== [2/3] 校验 vendor 上游同步一致性（tools/sync-vendor.mjs --check） ===')
  const vendorChk = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'tools', 'sync-vendor.mjs'), '--check'], { encoding: 'utf8' })
  assert.equal(vendorChk.status, 0, `vendor 同步校验失败: ${vendorChk.stdout} ${vendorChk.stderr}`)
  console.log('✓ [2/3] 旧 vendor 检查结束；仅检查显式配置源目录的组件')
  if (process.env.DSH_SESSION_HUB_SRC) {
    const check = spawnSync(process.execPath,[path.join(PLUGIN_ROOT,'tools','sync-session-hub.mjs'),process.env.DSH_SESSION_HUB_SRC,'--check'],{encoding:'utf8'})
    assert.equal(check.status,0,check.stderr)
    console.log(check.stdout.trim())
  }

  console.log('=== [3/3] 真实空间 web Host 全栈 E2E 验收（凭据+多根沙箱+门控+两层上下文+内置台账+热设置） ===')
  const registry = new WorkspaceRegistry({ mainHome })
  registry.create({
    id: 'ws-e2e',
    name: 'E2E 全栈验收空间',
    primaryDir: dirPrimary,
    extraDirs: [dirExtra],
    allowedGroups: ['builtin:filesystem', 'builtin:shell'],
    models: {
      allowed: ['opencode-chat/deepseek-v4.1-flash'],
      defaultModel: 'opencode-chat/deepseek-v4.1-flash',
      subagentAllowedModels:['opencode-chat/deepseek-v4.1-flash'],
    },
    ledger: { mode: 'shared-primary', protocol: 'v3', autoInit: true },
  })

  hostManager = new SpaceHostManager({
    registry,
    installAnchor: install.installAnchor,
    executablePath: install.executablePath,
    keepAliveMs: 0,
    bootTimeoutMs: 30_000,
  })
  const started = await hostManager.start('ws-e2e')
  console.log(`  ws-e2e 真机就绪: port=${started.port}, readyMs=${started.readyMs}ms`)

  // 登录拿认证 Cookie
  const loginRes = await fetch(started.launchUrl, { redirect: 'manual' })
  assert.equal(loginRes.status, 303)
  const cookie = loginRes.headers.get('set-cookie').split(';')[0]
  const apiGet = async (p) => {
    const r = await fetch(`${started.origin}/dsh-isolated-workspaces${p}`, { headers: { cookie } })
    assert.equal(r.status, 200, `GET ${p} 期望 200，实际 ${r.status}`)
    return r.json()
  }
  const apiPost = async (p, body) => {
    const r = await fetch(`${started.origin}/dsh-isolated-workspaces${p}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(r.status, 200, `POST ${p} 期望 200，实际 ${r.status}`)
    return r.json()
  }

  // 校验真实空间 Host 的 /health 无任何挂载/工具注册失败（包括 6 个 workspace_* 管理工具）
  const health = await apiGet('/health')
  const activity = await hostManager.inspectSpaceActivity('ws-e2e')
  assert.equal(activity.unknown, false, '主 Host 必须能独立认证并探测已登录的空间')
  assert.equal(activity.hasBlockingWork, false)
  assert.equal((await apiGet('/activity')).busy, false)
  assert.deepEqual(health.failures, [], `真实空间 Host 不应有任何挂载或工具注册失败: ${JSON.stringify(health.failures)}`)

  // 等待内置异步台账挂载完成
  let spaceInfo = null
  for (let i = 0; i < 15; i++) {
    spaceInfo = await apiGet('/space-info')
    if (spaceInfo.services.ledgerMode === 'builtin-vendor' && spaceInfo.services.sessionHubStatus === 'ready') break
    await new Promise((r) => setTimeout(r, 150))
  }
  assert.equal(spaceInfo.ok, true)
  assert.equal(spaceInfo.services.credentialsConfigured, true)
  assert.equal(spaceInfo.services.credentialsMainReadOnly, true)
  assert.equal(spaceInfo.services.credentialsWritable, true)
  assert.equal(spaceInfo.services.sandboxRunner, 'windows-acl')
  assert.equal(spaceInfo.services.toolGateMode, 'builtin-l2-l3')
  assert.equal(spaceInfo.services.ledgerMode, 'builtin-vendor')
  assert.equal(spaceInfo.services.sessionHubMode, 'builtin')
  assert.equal(spaceInfo.services.externalPresetSwapDetected, true)
  const hubRes = await fetch(`${started.origin}/dsh-session-hub/state`, { headers: { cookie } })
  assert.equal(hubRes.status, 200, '内置中枢必须真的挂载')
  const hub = await hubRes.json()
  assert.equal(hub.ok, true)
  assert.deepEqual(Object.keys(hub.features).sort(), ['gate', 'presets', 'prompts', 'router', 'search', 'singleEntry', 'tags'])
  assert.equal(hub.features.singleEntry, false)
  assert.deepEqual(hub.errors, {})
  const bundle = await fetch(`${started.origin}/dsh-isolated-workspaces/session-hub.mjs`, { headers: { cookie } })
  assert.match(bundle.headers.get('content-type'), /javascript/)
  const hubClient = await bundle.text()
  for (const part of ['export default entry.factory', 'dsh-session-hub-bar', 'singleEntry', 'reasoningEffort']) assert.ok(hubClient.includes(part), part)
  const roleList = await apiPost('/roles', { action: 'list' })
  assert.equal(roleList.hubMode, 'builtin')
  assert.equal(roleList.spaceId, 'ws-e2e')
  assert.equal(roleList.enabled,false)
  assert.equal(health.studio.active,false)
  assert.deepEqual(health.studio.loaded,[])
  assert.equal((await fetch(`${started.origin}/dsh-isolated-workspaces/studio/dashboard.mjs`,{headers:{cookie}})).status,403)
  if (process.env.DSH_TEST_BROWSER) {
    const { verifyWorkspaceBrowser } = await import('./workspace-browser.mjs')
    await verifyWorkspaceBrowser(started.origin, cookie, 'builtin')
  }

  // 验两层上下文预览 + 热写入空间指令与单对话块
  const ctx1 = await apiGet('/context/preview')
  assert.ok(ctx1.blocks.some((b) => b.sourceId === 'workspace:directories'))
  assert.ok(ctx1.blocks.some((b) => b.originPath && b.originPath.endsWith('AGENTS.md')), '必须自动发现附加目录 AGENTS.md')

  await apiPost('/context/space', { spacePrompt: 'E2E 必注空间指令' })
  await apiPost('/context/session', {
    sessionId: 'session-e2e-1',
    customBlocks: [{ id: 'c1', title: '单对话备注', text: '仅本对话可见', enabled: true, order: 1 }],
  })
  const ctx2 = await apiGet('/context/preview?sessionId=session-e2e-1')
  assert.ok(ctx2.blocks.some((b) => b.sourceId === 'workspace:space-prompt' && b.effectiveText.includes('E2E 必注空间指令')))
  assert.ok(ctx2.blocks.some((b) => b.sourceId === 'session-block:c1' && b.effectiveText.includes('仅本对话可见')))

  // 验三态工具门控 API
  const tri = await apiGet('/tools/tristate?sessionId=session-e2e-1')
  assert.equal(tri.ok, true)
  assert.ok(Array.isArray(tri.groups) && tri.groups.length > 0)

  // 验台账概览 API（自动初始化成功）
  const led = await apiGet('/ledger/summary')
  assert.equal(led.ok, true)
  assert.equal(led.summary.initialized, true)
  assert.equal(led.summary.protocolVersion, 3)

  // 验空间热更新：改 allowedGroups 不需重载；改 plugins 返回 needsReload: true
  const upd1 = await apiPost('/space-settings', { patch: { allowedGroups: ['builtin:filesystem'] } })
  assert.equal(upd1.needsReload, false)
  const upd2 = await apiPost('/space-settings', { patch: { plugins: ['some-plugin'] } })
  assert.equal(upd2.needsReload, true)

  // 验前端页面 HTML 含 __DSH_BOOT__ 且正常 200
  const htmlRes = await fetch(`${started.origin}/`, { headers: { cookie } })
  assert.equal(htmlRes.status, 200)
  const html = await htmlRes.text()
  assert.ok(html.includes('__DSH_BOOT__'))

  await hostManager.stopAll()
  // Same desktop profile and same space, now explicitly opt in and then remove the external package.
  let presetId
  for (const expected of ['external','builtin']) {
    registry.update('ws-e2e', {experienceMode:'studio',plugins:expected==='external'?['dsh-session-hub']:[]})
    const rt = await hostManager.start('ws-e2e')
    const roles = await callSpaceInternalDelegate({hostManager,spaceId:'ws-e2e',subroute:'roles',body:{action:'list'}})
    assert.equal(roles.hubMode,expected)
    const key = hostManager.instances.get('ws-e2e')._internalCookie
    const get = route => fetch(`${rt.origin}${route}`, {headers:{cookie:key}})
    let live
    for(let attempt=0;attempt<30;attempt++) {
      live = await get('/dsh-session-hub/state')
      if(live.ok) break
      await new Promise(resolve => setTimeout(resolve,100))
    }
    assert.equal(live.status,200,expected)
    assert.deepEqual((await live.json()).errors,{})
    assert.equal((await get('/dsh-isolated-workspaces/session-hub.mjs')).status,expected==='external'?404:200)
    assert.equal(roles.enabled,true)
    const { checkStudio } = await import('./verify-studio-host.mjs')
    presetId = await checkStudio(rt.origin,key,presetId)
    if (expected==='external' && process.env.DSH_TEST_BROWSER) {
      const { verifyWorkspaceBrowser } = await import('./workspace-browser.mjs')
      await verifyWorkspaceBrowser(rt.origin,key,expected,true)
    }
    console.log('Verified session hub owner after reload:',expected)
    await hostManager.stopAll()
  }
  registry.update('ws-e2e',{experienceMode:'classic'})
  await hostManager.start('ws-e2e')
  const internal = (subroute,body) => callSpaceInternalDelegate({hostManager,spaceId:'ws-e2e',subroute,body})
  const classic=await internal('roles',{action:'list'})
  assert.equal(classic.enabled,false);assert.deepEqual(classic.roles,[])
  await assert.rejects(internal('studio',{studioModule:'flows',studioArgs:{action:'list'}}),/未启用/)
  await assert.rejects(internal('capabilities',{requireStudio:true}),/未启用/)
  const compatible=await internal('presets',{action:'session_state'})
  assert.ok(compatible.presets.some(p=>p.id===presetId))
  console.log('Studio → Classic: disabled studio API, native compatibility preset retained')
  await hostManager.stopAll()
  // 仅替代工具注册容器；执行器、配置生成、空间进程及内部鉴权均走真路径。
  const tools = new Map()
  const svc = { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } }
  const orch = installMainOrchestratorTools({
    ctx: { get: key => key === 'tools' ? svc : undefined }, mainHome, registry, hostManager,
    config: { installAnchor: install.installAnchor },
  })
  try {
    assert.equal(tools.size, 23)
    assert(tools.has('workspaces_resources'))
    assert(tools.has('workspaces_secret_input'))
    const library = await tools.get('workspaces_sessions').execute({action:'roles',roleAction:'list'}, {})
    assert.equal(JSON.parse(library.data).revision, 0)
    const result = await tools.get('workspaces_create').execute({
      name: 'isolated-create', primaryDir: dirPrimary, startAfterCreate: true, safeMode: true,
      experienceMode:'studio', models:{allowed:['opencode-chat/deepseek-v4.1-flash'], defaultModel:'opencode-chat/deepseek-v4.1-flash',subagentAllowedModels:['opencode-chat/deepseek-v4.1-flash']},
      ledger: { autoInit: false }, syncAppSettingsFromMain: false,
    }, {})
    assert.ok(result.ok, result.error)
    assert.ok(!result.text.includes('?token='))
    const spaceId = JSON.parse(result.data).space.id
    const inst = hostManager.instances.get(spaceId)
    const sessions = await callSpaceInternalDelegate({ hostManager, spaceId, subroute: 'sessions', method: 'GET', timeoutMs: 8000 })
    assert.ok(Array.isArray(sessions.sessions))
    const info = await fetch(`${inst.origin}/dsh-isolated-workspaces/space-info`, { headers: { cookie: inst._internalCookie } })
    const safeInfo = await info.json()
    assert.equal(safeInfo.safeMode, true)
    assert.equal(safeInfo.studio.active,false)
    assert.equal((await callSpaceInternalDelegate({hostManager,spaceId,subroute:'roles',body:{action:'list'}})).hubMode, 'off')
    const stopped = await tools.get('workspaces_lifecycle').execute({ spaceId, action: 'stop' }, {})
    assert.equal(JSON.parse(stopped.data).runtime.state, 'stopped')
    console.log('✓ 编排创建即启动、安全模式、内部委托会话查询、空闲停止通过')
  } finally { orch.dispose() }
  console.log('✓ [3/3] 真实空间 Host 全栈 E2E 验收 100% 通过！')
  console.log('\n🎉🎉🎉 P5 全量端到端综合集成验收全部 PASS！')
} finally {
  if (hostManager) {
    try { await hostManager.stopAll() } catch {}
  }
  safeRemoveDir(rootTmp)
}
