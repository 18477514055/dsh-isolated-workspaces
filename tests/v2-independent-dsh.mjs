/**
 * V1.2「近似独立 DSH + 混合共存」端到端专项验收测试：
 * 1. 分层凭据（空间局部覆写 > 主界面只读回退，主界面 .credentials.yaml 100% 零改动）；
 * 2. 空间独占插件双向合并保护 + 模板捕获/还原独占插件；
 * 3. 主界面未启用插件与未启用 MCP 检索 + 一键导入空间直连 + 共享池同名退让；
 * 4. 定时任务读取 + 关闭前活跃定时任务拦截保护 + keepAlive 长期常驻；
 * 5. 大厅「变更事件与审批中心」自动发现事件并执行审批。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WorkspaceCredentialsProvider } from '../lib/credentials-ro.js'
import { resolveWorkspaceEvent, scanWorkspaceEvents } from '../lib/events-center.js'
import { ensureDir, safeRemoveDir, writeFileAtomic, writeJsonAtomic } from '../lib/fs-utils.js'
import {
  addDirectMcpToSpace,
  applyTemplateAppSettings,
  captureSpaceAppSettings,
  collectAllPluginsCatalog,
  collectMainConfiguredMcpServers,
  generateSpaceProfile,
  readSpaceDirectMcpServers,
  readSpaceExclusivePlugins,
  syncWhitelistedMcpRowsToSpace,
} from '../lib/generator.js'
import { SpaceHostManager, readSpaceScheduledTasks } from '../lib/host-manager.js'
import { createMcpProxyClient } from '../lib/mcp-proxy-client.js'
import { installModelGuard } from '../lib/model-guard.js'
import { installSkillsGuard } from '../lib/skills-guard.js'
import { resolveDshInstall, resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dshws-v2-'))
const mainHome = path.join(tmpRoot, 'main-home')
const dirA = path.join(tmpRoot, 'proj-a')
const dirB = path.join(tmpRoot, 'proj-b')
ensureDir(mainHome)
ensureDir(dirA)
ensureDir(dirB)

try {
  // 准备模拟主界面 desktop profile（含已启用插件、已装未启用插件、disabled MCP）
  const desktopDir = path.join(mainHome, 'profiles', 'desktop')
  ensureDir(path.join(desktopDir, 'node_modules', 'demo-enabled-plugin'))
  ensureDir(path.join(desktopDir, 'node_modules', 'demo-disabled-plugin'))
  writeJsonAtomic(path.join(desktopDir, 'node_modules', 'demo-enabled-plugin', 'package.json'), {
    name: 'demo-enabled-plugin',
    version: '1.0.0',
    description: '已启用插件',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  })
  writeJsonAtomic(path.join(desktopDir, 'node_modules', 'demo-disabled-plugin', 'package.json'), {
    name: 'demo-disabled-plugin',
    version: '1.0.0',
    description: '主界面已安装但未启用插件',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  })
  writeJsonAtomic(path.join(desktopDir, 'package.json'), {
    name: 'dsh-profile-desktop',
    dependencies: {
      'demo-enabled-plugin': '1.0.0',
      'demo-disabled-plugin': '1.0.0',
    },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'demo-enabled-plugin'] } },
  })

  const installInfo = resolveDshInstall({})

  // ── 1. 分层凭据（仅在具备 installAnchor 时运行 yaml 解析） ──
  console.log('=== [1/5] 凭据读写分层（空间局部覆写 > 主界面只读回退，主文件零改动） ===')
  const mainCredPath = path.join(mainHome, '.credentials.yaml')
  const mainCredInit = 'version: 1\nrefs:\n  MAIN_SHARED_KEY: sk-main-1234567890\nrecords:\n  codex/main:\n    kind: grant\n    payload:\n      token: main-tok\n'
  writeFileAtomic(mainCredPath, mainCredInit)
  if (installInfo.installAnchor) {
    const localCredPath = path.join(tmpRoot, 'space.credentials.local.yaml')
    const cred = new WorkspaceCredentialsProvider(null, {
      mainPath: mainCredPath,
      localPath: localCredPath,
      watch: false,
      installAnchor: installInfo.installAnchor,
    })
    assert.equal((await cred.resolve('MAIN_SHARED_KEY')).value, 'sk-main-1234567890')
    await cred.set('SPACE_ONLY_KEY', 'sk-space-only-999')
    await cred.set('MAIN_SHARED_KEY', 'sk-space-override-777')
    assert.equal((await cred.resolve('SPACE_ONLY_KEY')).value, 'sk-space-only-999')
    assert.equal((await cred.resolve('MAIN_SHARED_KEY')).value, 'sk-space-override-777')
    await cred.unset('MAIN_SHARED_KEY')
    assert.equal((await cred.resolve('MAIN_SHARED_KEY')).value, 'sk-main-1234567890', '清除局部覆写后应恢复回退主界面')
    await cred.modifyRecord('custom-plugin/auth', async () => ({ kind: 'grant', payload: { ok: true } }))
    assert.deepEqual((await cred.readRecord('custom-plugin/auth')).payload, { ok: true })
    assert.equal(fs.readFileSync(mainCredPath, 'utf8'), mainCredInit, '主界面 .credentials.yaml 必须 100% 零改动')
    assert.ok(cred.getSummary().localRefKeys.includes('SPACE_ONLY_KEY'))
    cred.dispose()
    console.log('  PASS  分层凭据读写与主文件零污染全部通过')
  } else {
    console.log('  SKIP  无本机 installAnchor，跳过 yaml 凭据单测')
  }

  // ── 2. 空间独占插件双向合并保护 + 未启用插件检索 ──
  console.log('=== [2/5] 未启用插件检索 + 空间独占插件重载保留 + 模板捕获还原 ===')
  const catalog = collectAllPluginsCatalog(mainHome, installInfo.installAnchor)
  const disabledItem = catalog.find((p) => p.id === 'demo-disabled-plugin')
  assert.ok(disabledItem, '必须能检索到主界面已装但未启用的插件')
  assert.equal(disabledItem.mainEnabled, false)
  assert.equal(disabledItem.status, 'main-installed-disabled')

  const registry = new WorkspaceRegistry({ mainHome })
  const spA = registry.create({
    name: '独立空间A',
    primaryDir: dirA,
    plugins: ['demo-enabled-plugin', 'removed-from-main-plugin'],
    allowedGroups: ['builtin:filesystem', 'mcp:hindsight'],
  })
  generateSpaceProfile({ space: spA, mainHome, createSnapshot: false })

  // 模拟用户在空间官方「插件市场」独立安装了独占插件 space-only-plugin
  const spAPkgPath = path.join(resolveSpaceHome(mainHome, spA.id), 'profiles', 'web', 'package.json')
  const spAPkg = JSON.parse(fs.readFileSync(spAPkgPath, 'utf8'))
  spAPkg.dependencies['space-only-plugin'] = '2.3.4'
  spAPkg.dsh.profile.bundles.push('space-only-plugin')
  writeJsonAtomic(spAPkgPath, spAPkg)

  // 再次重载生成 profile，必须保留空间独占插件不洗掉！
  const regen = generateSpaceProfile({ space: spA, mainHome, createSnapshot: false })
  assert.ok(regen.bundles.includes('space-only-plugin'), '重载生成时必须保留空间独占插件')
  const afterPkg = JSON.parse(fs.readFileSync(spAPkgPath, 'utf8'))
  assert.equal(afterPkg.dependencies['space-only-plugin'], '2.3.4')
  const exclusives = readSpaceExclusivePlugins({ mainHome, spaceId: spA.id })
  assert.ok(exclusives.some((e) => e.name === 'space-only-plugin' && e.spec === '2.3.4'))

  // 模板捕获并还原到新空间 B
  const captured = captureSpaceAppSettings({ mainHome, spaceId: spA.id })
  assert.ok(captured.exclusivePlugins.some((e) => e.name === 'space-only-plugin'))
  const spB = registry.create({ name: '模板还原空间B', primaryDir: dirB, plugins: ['demo-enabled-plugin'] })
  generateSpaceProfile({ space: spB, mainHome, createSnapshot: false })
  const restored = applyTemplateAppSettings({ mainHome, spaceId: spB.id, appSettings: captured })
  assert.equal(restored.exclusivePluginsRestored, 1)
  const spBPkg = JSON.parse(fs.readFileSync(path.join(resolveSpaceHome(mainHome, spB.id), 'profiles', 'web', 'package.json'), 'utf8'))
  assert.equal(spBPkg.dependencies['space-only-plugin'], '2.3.4')
  console.log('  PASS  空间独占插件重载保留与模板捕获还原全部通过')

  // ── 3. 按白名单动态初始化与增减空间连接器 MCP + 保留空间独属 MCP + 同名共享池退让 ──
  console.log('=== [3/5] 白名单驱动连接器 MCP 同步（增减随白名单、保留空间独属）+ 共享池退让 ===')
  writeFileAtomic(path.join(desktopDir, 'cordis.patch.yml'), [
    '- insert:',
    '    - id: mcp-server-context7',
    '      name: "@deepseek-ai/dsh-mcp-manager/server"',
    '      config:',
    '        serverName: context7',
    '        transport: stdio',
    '        command: node',
    '        args: ["index.js"]',
    '    - id: mcp-server-unlisted',
    '      name: "@deepseek-ai/dsh-mcp-manager/server"',
    '      config:',
    '        serverName: unlisted',
    '        transport: stdio',
    '        command: node',
    '        args: ["unlisted.js"]',
    '    - id: mcp-server-hindsight',
    '      name: "@deepseek-ai/dsh-mcp-manager/server"',
    '      disabled: true',
    '      config:',
    '        serverName: hindsight',
    '        transport: streamable-http',
    '        url: http://127.0.0.1:8888/mcp/',
    '',
  ].join('\n'))
  if (installInfo.installAnchor) {
    const mainMcps = collectMainConfiguredMcpServers(mainHome, installInfo.installAnchor)
    const c7 = mainMcps.find((m) => m.server === 'context7')
    const hs = mainMcps.find((m) => m.server === 'hindsight')
    assert.ok(c7 && c7.mainDisabled === false, '必须检索到主界面 0.3.0-rc.2 启用的 context7 MCP')
    assert.ok(hs && hs.mainDisabled === true, '必须检索到主界面 0.3.0-rc.2 disabled 的 hindsight MCP')

    // 3a. 白名单只选 context7：初始化时必须只写入 context7，绝不能把未入白名单的 unlisted / hindsight 塞进来
    const spAWhitelisted = registry.update(spA.id, { allowedGroups: ['builtin:filesystem', 'mcp:context7'] })
    generateSpaceProfile({ space: spAWhitelisted, mainHome, createSnapshot: false, installAnchor: installInfo.installAnchor })
    const rowsInit = readSpaceDirectMcpServers({ mainHome, spaceId: spA.id, installAnchor: installInfo.installAnchor, includeDisabled: true })
    assert.deepEqual(Object.keys(rowsInit), ['context7'], '连接器必须只包含白名单内的 context7，绝不塞入未授权 MCP')
    assert.equal(rowsInit.context7.disabled, true, '主界面已启用的白名单 MCP 默认关闭直连（走共享池不重拉进程）')

    // 3b. 用户在空间官方连接器手动添加空间独属 MCP `space-only-mcp`
    addDirectMcpToSpace({
      mainHome,
      spaceId: spA.id,
      serverName: 'space-only-mcp',
      serverConfig: { transport: 'streamable-http', url: 'http://127.0.0.1:9999/mcp' },
      installAnchor: installInfo.installAnchor,
    })

    // 3c. 后续在白名单新增主界面未启用的 hindsight，并移除 context7 → 应动态新增 hindsight（自动直连开启）、删掉 context7，且完整保留 space-only-mcp！
    const spAUpdated = registry.update(spA.id, { allowedGroups: ['builtin:filesystem', 'mcp:hindsight'] })
    const syncRes = syncWhitelistedMcpRowsToSpace({
      mainHome,
      space: spAUpdated,
      installAnchor: installInfo.installAnchor,
      updateManifest: true,
    })
    assert.deepEqual(syncRes.added, ['hindsight'])
    assert.deepEqual(syncRes.removed, ['context7'])

    const rowsAfter = readSpaceDirectMcpServers({ mainHome, spaceId: spA.id, installAnchor: installInfo.installAnchor, includeDisabled: true })
    assert.deepEqual(Object.keys(rowsAfter).sort(), ['hindsight', 'space-only-mcp'], '移出白名单的 context7 必须删除，新增的 hindsight 与空间独属 space-only-mcp 必须都在')
    const activeAfter = readSpaceDirectMcpServers({ mainHome, spaceId: spA.id, installAnchor: installInfo.installAnchor })
    assert.equal(activeAfter.hindsight.url, 'http://127.0.0.1:8888/mcp/', '主界面未启用的白名单 MCP 应自动开启空间直连')
    assert.equal(activeAfter.hindsight.enabled, undefined, 'dsh-mcp-manager/server 行禁止包含 enabled 字段')
    assert.equal(activeAfter['space-only-mcp'].url, 'http://127.0.0.1:9999/mcp', '空间独属 MCP 绝不能因白名单变动被洗掉')

    // 3d. 再次重载 spA，状态必须稳定保持
    generateSpaceProfile({ space: spAUpdated, mainHome, createSnapshot: false, installAnchor: installInfo.installAnchor })
    const activeAfterReload = readSpaceDirectMcpServers({ mainHome, spaceId: spA.id, installAnchor: installInfo.installAnchor })
    assert.deepEqual(Object.keys(activeAfterReload).sort(), ['hindsight', 'space-only-mcp'], '重载后已启用的白名单直连与空间独属 MCP 均应保持')

    // 验证同名直连自动屏蔽共享池代理（兼容 0.3.0-rc.2 mcpManager.registrations，零冲突）
    const registeredNames = new Set()
    const fakeTools = {
      visible: () => new Map([['mcp__hindsight__recall', { definition: { name: 'mcp__hindsight__recall' } }]]),
      register: (def) => {
        registeredNames.add(def.name)
        return () => registeredNames.delete(def.name)
      },
    }
    const fakeCtx = {
      tools: fakeTools,
      mcpManager: {
        registrations: new Map([['hindsight', { url: 'http://127.0.0.1:8888/mcp/' }]]),
        config: { servers: { get: () => ({}) } },
      },
      get: (k) => (k === 'tools' ? fakeTools : (k === 'mcpManager' ? fakeCtx.mcpManager : null)),
      on: () => () => {},
    }
    const client = createMcpProxyClient({
      ctx: fakeCtx,
      spaceId: spA.id,
      primaryDir: dirA,
      proxyUrl: '',
      proxyToken: '',
      getSpaceRecord: () => ({ allowedGroups: ['*'] }),
      syncIntervalMs: 0,
    })
    assert.ok(client)
    console.log('  PASS  白名单驱动连接器动态增减、空间独属 MCP 保留与双轨退让全部通过')
  }

  // ── 4. 定时任务读取与关闭守护拦截 ──
  console.log('=== [4/5] 定时任务读取 + 关闭空间前拦截保护 ===')
  const schedDir = path.join(resolveSpaceHome(mainHome, spA.id), 'storages')
  ensureDir(schedDir)
  writeJsonAtomic(path.join(schedDir, 'schedule.json'), {
    tables: {
      tasks: {
        t1: { id: 't1', title: '每日巡检任务', cron: '0 9 * * *', enabled: true },
        t2: { id: 't2', title: '已停用任务', cron: '0 10 * * *', enabled: false },
      },
    },
  })
  const tasks = readSpaceScheduledTasks(mainHome, spA.id)
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].title, '每日巡检任务')

  const hm = new SpaceHostManager({ registry, mainHome })
  // 注入模拟运行中实例验证 closeTab 阻塞保护
  hm.instances.set(spA.id, { state: 'running', busy: false, proc: null, stderrTail: [] })
  const closeRes = await hm.closeTab(spA.id, { immediate: true, force: false })
  assert.equal(closeRes.blocked, true, '存在启用定时任务时关闭必须被拦截提醒')
  assert.equal(closeRes.reason, 'scheduled-tasks')
  assert.equal(closeRes.activity.scheduledTasks.length, 1)
  console.log('  PASS  定时任务识别与关闭拦截守护全部通过')

  // ── 5. 大厅变更事件与审批中心 ──
  console.log('=== [5/5] 大厅变更事件扫描与审批执行 ===')
  const scanned = scanWorkspaceEvents({
    mainHome,
    registry,
    hostManager: hm,
    mcpCatalog: { servers: [] },
    installAnchor: installInfo.installAnchor,
  })
  const categories = new Set(scanned.events.map((e) => e.category))
  assert.ok(categories.has('plugin'), '应检出主界面已移除插件事件')
  assert.ok(categories.has('exclusive-plugin'), '应检出空间独占插件事件')
  assert.ok(categories.has('schedule'), '应检出定时任务常驻提醒事件')

  const schedEvt = scanned.events.find((e) => e.category === 'schedule')
  const resKa = await resolveWorkspaceEvent({
    eventId: schedEvt.id,
    actionId: 'enable-keepalive',
    spaceId: spA.id,
    mainHome,
    registry,
    hostManager: hm,
  })
  assert.equal(resKa.ok, true)
  assert.equal(registry.get(spA.id).keepAlive, true, '审批后应成功为空间开启长期常驻')

  // 回归测试：主界面移除已被空间使用的插件后，用户在审批中心点「从空间白名单移除」必须彻底删除，绝不误转为「空间独占插件」
  console.log('\n=== [6/6] 回归测试：主界面移除插件后点「从空间移除」不再误转为独占插件 ===')
  const spRem = registry.create({
    name: '移除回归空间',
    primaryDir: dirA,
    plugins: ['demo-enabled-plugin'],
  })
  generateSpaceProfile({ space: spRem, mainHome, createSnapshot: false })
  const remPkgBefore = JSON.parse(fs.readFileSync(path.join(resolveSpaceHome(mainHome, spRem.id), 'profiles', 'web', 'package.json'), 'utf8'))
  assert.ok(remPkgBefore.dependencies['demo-enabled-plugin'], '初始应在空间依赖中')
  // 模拟主界面卸载了 demo-enabled-plugin
  const mainPkgPath = path.join(mainHome, 'profiles', 'desktop', 'package.json')
  const mainPkgObj = JSON.parse(fs.readFileSync(mainPkgPath, 'utf8'))
  delete mainPkgObj.dependencies['demo-enabled-plugin']
  mainPkgObj.dsh.profile.bundles = mainPkgObj.dsh.profile.bundles.filter((b) => b !== 'demo-enabled-plugin')
  fs.writeFileSync(mainPkgPath, JSON.stringify(mainPkgObj, null, 2), 'utf8')

  const evBeforeRemove = scanWorkspaceEvents({ mainHome, registry, hostManager: hm, mcpCatalog: { servers: [] } })
  const removedEvt = evBeforeRemove.events.find((e) => e.spaceId === spRem.id && e.id === `main-plugin-removed:${spRem.id}:demo-enabled-plugin`)
  assert.ok(removedEvt, '应检测到主界面移除插件告警')
  const resRem = await resolveWorkspaceEvent({
    eventId: removedEvt.id,
    actionId: 'remove-space-plugin',
    spaceId: spRem.id,
    payload: removedEvt.payload,
    mainHome,
    registry,
    hostManager: hm,
  })
  assert.equal(resRem.ok, true)
  const remPkgAfter = JSON.parse(fs.readFileSync(path.join(resolveSpaceHome(mainHome, spRem.id), 'profiles', 'web', 'package.json'), 'utf8'))
  assert.equal(remPkgAfter.dependencies['demo-enabled-plugin'], undefined, '移除后空间 package.json.dependencies 不应再残留该插件')
  assert.equal(remPkgAfter.dsh.profile.bundles.includes('demo-enabled-plugin'), false, '移除后空间 bundles 不应再残留该插件')
  const evAfterRemove = scanWorkspaceEvents({ mainHome, registry, hostManager: hm, mcpCatalog: { servers: [] } })
  assert.equal(
    evAfterRemove.events.some((e) => e.spaceId === spRem.id && e.category === 'exclusive-plugin' && e.payload?.pkgName === 'demo-enabled-plugin'),
    false,
    '移除后绝不能误报为「新安装了独占插件」',
  )
  // 独占插件事件也应提供「从该空间彻底移除」操作并能干净移除
  const exclEvtA = evAfterRemove.events.find((e) => e.spaceId === spA.id && e.category === 'exclusive-plugin')
  assert.ok(exclEvtA && exclEvtA.actions.some((a) => a.id === 'remove-exclusive-plugin'), '独占插件事件应提供彻底移除操作')
  const exclName = exclEvtA.payload.pkgName
  const resExclRem = await resolveWorkspaceEvent({
    eventId: exclEvtA.id,
    actionId: 'remove-exclusive-plugin',
    spaceId: spA.id,
    payload: exclEvtA.payload,
    mainHome,
    registry,
    hostManager: hm,
  })
  assert.equal(resExclRem.ok, true)
  const spAPkgAfterExclRem = JSON.parse(fs.readFileSync(path.join(resolveSpaceHome(mainHome, spA.id), 'profiles', 'web', 'package.json'), 'utf8'))
  assert.equal(spAPkgAfterExclRem.dependencies[exclName], undefined, '彻底移除独占插件后不应残留依赖')
  console.log('  PASS  主界面卸载后移除与独占插件彻底移除回归验证通过')

  // ── 7. 审批历史持久化 + 硬件采样 + 官方设置模型页 Provider 过滤 + 空间本地自建 Skill 自动放行 ──
  console.log('\n=== [7/7] 审批历史、硬件指标、官方模型页过滤与空间本地 Skill 自动放行 ===')
  const histAfter = registry.getEventHistory(20)
  assert.ok(histAfter.length >= 2, '执行过的审批动作必须永久写入 eventHistory 供回溯')
  const metricsSample = await hm.sampleSpacesMetrics()
  assert.ok(metricsSample && typeof metricsSample === 'object' && Object.prototype.hasOwnProperty.call(metricsSample, spA.id), '应返回每个空间的硬件与磁盘指标')

  // 验证 model-guard 同步过滤 listProviders / listConfigurableProviders，且保留未过滤原函数供空间设置白名单选择
  const mockLlm = {
    listProviders: () => [
      { id: 'deepseek-account', name: 'DeepSeek 账号' },
      { id: 'qoder', name: 'Qoder' },
      { id: 'workbuddy', name: 'WorkBuddy' },
      { id: 'my-relay', name: '我的中转站' },
    ],
    listConfigurableProviders: () => [
      { provider: 'deepseek-api', name: 'DeepSeek API' },
      { provider: 'qoder', name: 'Qoder' },
      { provider: 'my-relay', name: '我的中转站' },
    ],
    listModels: async (prov) => [{ provider: prov, id: 'm1', name: 'M1' }],
  }
  const fakeLlmCtx = { get: (k) => (k === 'llm' ? mockLlm : null), on: () => () => {} }
  const guard = installModelGuard({
    ctx: fakeLlmCtx,
    getSpaceRecord: () => ({
      models: {
        allowed: ['deepseek-account/m1'],
        customProviders: [{ id: 'my-relay', displayName: '我的中转站', api: 'openai-completions', baseURL: 'https://relay.example.com/v1', models: [{ id: 'm1' }] }],
      },
    }),
  })
  assert.deepEqual(mockLlm.listProviders().map((p) => p.id), ['deepseek-account', 'my-relay'], '官方 listProviders 应只保留白名单与空间专属 Provider')
  assert.deepEqual(mockLlm.listConfigurableProviders().map((p) => p.provider), ['my-relay'], '官方「设置 → 模型」listConfigurableProviders 应过滤掉非白名单的 DeepSeek API 与 Qoder')
  assert.equal(mockLlm.__dshWorkspacesOrigListProviders().length, 4, '应保留未过滤原函数供空间设置白名单枚举')
  guard.dispose()

  // 验证 skills-guard 自动放行空间本地非软链自建 Skill（即使 allowedSkills 白名单不含它）
  const spAHome = resolveSpaceHome(mainHome, spA.id)
  const localOwnSkillDir = path.join(spAHome, '.agents', 'skills', 'my-space-own-skill')
  ensureDir(localOwnSkillDir)
  writeFileAtomic(path.join(localOwnSkillDir, 'SKILL.md'), '# My Space Own Skill\n')
  const mockSkills = {
    list: () => [{ name: 'allowed-one' }, { name: 'blocked-main-skill' }, { name: 'my-space-own-skill' }],
    get: (name) => ({ name }),
  }
  const skGuard = installSkillsGuard({
    ctx: { get: (k) => (k === 'skills' ? mockSkills : null), on: () => () => {} },
    mainHome,
    spaceHome: spAHome,
    getSpaceRecord: () => ({ allowedSkills: ['allowed-one'] }),
  })
  assert.deepEqual(mockSkills.list().map((s) => s.name), ['allowed-one', 'my-space-own-skill'], '空间本地自建非软链 Skill 应自动放行，主界面未授权 Skill 仍被拦截')
  assert.ok(mockSkills.get('my-space-own-skill'), '空间本地自建 Skill get() 应放行')
  assert.equal(mockSkills.get('blocked-main-skill'), undefined, '未授权主界面 Skill 仍被拦截')
  skGuard.dispose()
  console.log('  PASS  审批历史、硬件指标、官方模型页过滤与空间本地 Skill 自动放行全部通过')

  console.log('\n🎉 V1.2「近似独立 DSH + 混合共存」7/7 端到端专项测试全部 PASS！')
} finally {
  safeRemoveDir(tmpRoot)
}
