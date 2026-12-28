/**
 * 隔离模式（普通模式 vs 隔离模式双模式架构）全维度端到端测试（覆盖 Q1–Q14）。
 *
 * 测试项：
 * 1. 注册表双模式默认值、6 项折叠高级选项、模板完整保存/还原与克隆端口清零；
 * 2. 凭据断连；仅一次性导入明确选择的提供商，不覆盖本地账号或 Web 鉴权；
 * 3. 隔离默认留白（不写主界面第三方插件配置、不自动拷贝 plugin-data），仅保底防冲突端口与 baseURL 改写；
 *    隔离模式 syncAppSettingsFromMain 不夹带第三方插件配置；
 * 4. 按需勾选手动同步插件配置与 plugin-data（自动保护本空间防冲突端口不被主界面 18765 覆写）；
 * 5. 插件 + 外部依赖 + Skills + 轻量 JS 工具彻底物理复制（免疫主界面修改与卸载）+ 主动刷新物理副本；
 * 6. 智能防冲突覆写（playwright 独立 --user-data-dir、双隔离空间 opencode-pool 自动分配 18800 / 18801 无冲突）；
 * 7. 普通 ⇄ 隔离双向预览和提交（可迁移设置、保留本地凭据、MCP 开关切换）；
 * 8. 零业务进程共享门禁（verifyMcpProxyToken 拒绝隔离空间）+ SpaceDoctor 隔离专项诊断。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WorkspaceCredentialsProvider, credentialMove } from '../lib/credentials-ro.js'
import { createIsolationPlans } from '../lib/isolation-plan.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import {
  generateSpaceProfile,
  listSyncableMainPluginConfigs,
  refreshIsolatedAssetsFromMain,
  syncAppSettingsFromMain,
  syncPluginConfigsFromMain,
} from '../lib/generator.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { resolveLocalToolsDir, resolveSpaceLocalToolsDir } from '../lib/local-tools-loader.js'
import { installMainOrchestratorTools } from '../lib/main-orchestrator-tools.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { DEFAULT_ISOLATION_OPTIONS, WorkspaceRegistry } from '../lib/registry.js'
import { runSpaceDoctor } from '../lib/space-doctor.js'

function mkdirp(p) {
  fs.mkdirSync(p, { recursive: true })
  return p
}

function writeJson(p, obj) {
  mkdirp(path.dirname(p))
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8')
}

function writeText(p, text) {
  mkdirp(path.dirname(p))
  fs.writeFileSync(p, text, 'utf8')
}

const tmpRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dshws-isolated-mode-'))
let passed = 0
let failed = 0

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
  const mainHome = mkdirp(path.join(tmpRoot, 'main-home'))
  const projA = mkdirp(path.join(tmpRoot, 'proj-a'))
  const projB = mkdirp(path.join(tmpRoot, 'proj-b'))

  // 构造模拟主界面 desktop profile（含普通插件 + 外部依赖 + 端口型插件 dsh-opencode-pool + 主界面 MCP + 主界面凭据 + Skills + 轻量工具）
  const mainDesktopDir = mkdirp(path.join(mainHome, 'profiles', 'desktop'))
  const mainNodeModules = mkdirp(path.join(mainDesktopDir, 'node_modules'))

  // 1) 插件 A：带 1 个外部非 @deepseek-ai 依赖 helper-dep
  const plugADir = mkdirp(path.join(mainNodeModules, 'demo-plug-a'))
  writeJson(path.join(plugADir, 'package.json'), {
    name: 'demo-plug-a',
    version: '1.0.0',
    dependencies: { 'helper-dep': '^1.0.0' },
  })
  writeText(path.join(plugADir, 'index.js'), 'export const VERSION = "v1-main"\n')
  writeText(path.join(plugADir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeText(path.join(plugADir, 'tests', 'skip.test.js'), 'skip me\n')

  const depDir = mkdirp(path.join(mainNodeModules, 'helper-dep'))
  writeJson(path.join(depDir, 'package.json'), { name: 'helper-dep', version: '1.0.0' })
  writeText(path.join(depDir, 'index.js'), 'export const HELPER = 42\n')

  // 2) 插件 B：dsh-opencode-pool（已知端口冲突插件，默认 18765）
  const poolDir = mkdirp(path.join(mainNodeModules, 'dsh-opencode-pool'))
  writeJson(path.join(poolDir, 'package.json'), { name: 'dsh-opencode-pool', version: '1.0.0' })
  writeText(path.join(poolDir, 'index.js'), 'export const name = "dsh-opencode-pool"\n')

  writeJson(path.join(mainDesktopDir, 'package.json'), {
    name: 'dsh-desktop-profile',
    dependencies: {
      'demo-plug-a': 'link:./node_modules/demo-plug-a',
      'dsh-opencode-pool': 'link:./node_modules/dsh-opencode-pool',
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', 'demo-plug-a', 'dsh-opencode-pool'],
      },
    },
  })

  // 主界面 cordis.patch.yml（含官方 App 设置、demo-plug-a 插件设置、dsh-opencode-pool 18765 设置、llm-pi-ai 18765 路由、playwright & context7 MCP）
  writeText(
    path.join(mainDesktopDir, 'cordis.patch.yml'),
    [
      '- id: ui-theme',
      '  config:',
      '    mode: dark',
      '- id: demo-plug-a',
      '  config:',
      '    secretFlag: from-main',
      '    threshold: 99',
      '- id: dsh-opencode-pool',
      '  config:',
      '    port: 18765',
      '    probeIntervalMs: 30000',
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      opencode-chat:',
      '        displayName: OpenCode Chat',
      '        api: openai-completions',
      '        baseURL: http://127.0.0.1:18765/v1',
      '        models:',
      '          - id: deepseek-flash',
      '            name: DeepSeek Flash',
      '- insert:',
      '    - id: mcp-server-playwright',
      '      name: "@deepseek-ai/dsh-mcp-manager/server"',
      '      config:',
      '        serverName: playwright',
      '        transport: stdio',
      '        command: npx',
      '        args:',
      '          - "@playwright/mcp"',
      '          - "--user-data-dir=C:/MainUser/edge-profile"',
      '    - id: mcp-server-context7',
      '      name: "@deepseek-ai/dsh-mcp-manager/server"',
      '      config:',
      '        serverName: context7',
      '        transport: stdio',
      '        command: node',
      '        args:',
      '          - context7.js',
      '',
    ].join('\n'),
  )

  // 主界面 plugin-data
  writeJson(path.join(mainHome, 'plugin-data', 'demo-plug-a', 'state.json'), { fromMain: true, count: 7 })
  writeJson(path.join(mainHome, 'plugin-data', 'demo-plug-a', 'settings.json'), { fontSize: 16 })
  writeJson(path.join(mainHome, 'plugin-data', 'dsh-opencode-pool', 'accounts.json'), { accounts: ['acc-1', 'acc-2'] })

  // 主界面凭据
  const mainCredPath = path.join(mainHome, '.credentials.yaml')
  writeText(
    mainCredPath,
    [
      'version: 1',
      'refs:',
      '  DEEPSEEK_API_KEY: fixture-main-provider-A',
      '  OPENAI_API_KEY: fixture-main-provider-B',
      'records:',
      '  openai-codex/oauth:',
      '    kind: oauth',
      '    accessToken: main-fresh-token',
      '    updatedAt: 2026-12-16T10:00:00.000Z',
      '  client-connection/main-only:',
      '    kind: session',
      '    token: must-never-copy-to-space',
      '',
    ].join('\n'),
  )

  // 主界面 Skill 与轻量 JS 工具
  writeText(path.join(mainHome, 'skills', 'my-skill', 'SKILL.md'), '---\nname: my-skill\ndescription: v1\n---\n# Main Skill v1\n')
  writeText(
    path.join(resolveLocalToolsDir(mainHome), 'echo_tool.mjs'),
    'export default { name: "echo_tool", description: "v1", parameters: { type: "object", properties: {} }, async execute() { return { ok: true, text: "v1" } } }\n',
  )

  const registry = new WorkspaceRegistry({ mainHome })

  console.log('=== 隔离模式双模式架构专项 E2E 测试（Q1–Q14）===')

  await runCase('1. 注册表双模式默认值、6 项高级选项、模板持久化与克隆端口清零', async () => {
    const spNorm = registry.create({ name: '普通空间', primaryDir: projA })
    assert.equal(spNorm.isolationMode, 'normal')
    assert.deepEqual(spNorm.isolationOptions, DEFAULT_ISOLATION_OPTIONS)

    const customOpts = {
      credentialsPolicy: 'isolated-snapshot',
      initialCredentialsSnapshot: false,
      physicalCopyAssets: true,
      smartConflictAvoidance: true,
      inheritPluginConfigsOnCreate: true,
      controlPlaneScope: 'minimal',
    }
    const tpl = registry.saveTemplate('隔离模板A', {
      isolationMode: 'isolated',
      isolationOptions: {...customOpts,credentialsPolicy:'layered-ro',initialCredentialsSnapshot:true,physicalCopyAssets:false},
      plugins: ['demo-plug-a'],
    })
    assert.equal(tpl.isolationMode, 'isolated')
    assert.deepEqual(tpl.isolationOptions, customOpts)

    const spFromTpl = registry.create({
      name: '模板建隔离',
      primaryDir: projA,
      templateRef: '隔离模板A',
      isolatedPorts: { 'dsh-opencode-pool': 18805 },
    })
    assert.equal(spFromTpl.isolationMode, 'isolated')
    assert.deepEqual(spFromTpl.isolationOptions, customOpts)
    assert.equal(spFromTpl.isolatedPorts['dsh-opencode-pool'], 18805)

    assert.throws(()=>registry.clone(spFromTpl.id,{name:'未重选目录'}),/目录|directory/i)
    const cloned = registry.clone(spFromTpl.id, { name: '克隆隔离',primaryDir:projB })
    assert.equal(cloned.primaryDir,fs.realpathSync.native(projB))
    assert.equal(cloned.isolationMode, 'isolated')
    assert.deepEqual(cloned.isolationOptions, customOpts)
    assert.equal(cloned.isolatedPorts, undefined, '克隆必须清空旧 isolatedPorts 防撞端口')

    registry.remove(spNorm.id)
    registry.remove(spFromTpl.id)
    registry.remove(cloned.id)
    registry.deleteTemplate('隔离模板A')
  })

  await runCase('2. 凭据断连 + 单个账号预览及一次性导入，禁止全量复制或覆盖本地账号', async () => {
    const localCredPath = path.join(tmpRoot, 'cred-test', '.credentials.local.yaml')
    // 先写入空间私有 Key、旧版 OAuth 记录与空间 Web 鉴权记录
    writeText(
      localCredPath,
      [
        'version: 1',
        'refs:',
        '  DEEPSEEK_API_KEY: fixture-local-override',
        '  SPACE_ONLY_KEY: sk-only-in-space',
        'records:',
        '  openai-codex/oauth:',
        '    kind: oauth',
        '    accessToken: old-space-token',
        '    updatedAt: 2026-12-10T00:00:00.000Z',
        '  host-authentication-token/space-web:',
        '    kind: token',
        '    token: keep-space-web-auth',
        '',
      ].join('\n'),
    )

    // 2a. isolatedLocalOnly 绝不读取主界面凭据（OPENAI_API_KEY 仅在主界面存在 -> 必须读不到）
    const isolatedProv = new WorkspaceCredentialsProvider(null, {
      mainPath: mainCredPath,
      localPath: localCredPath,
      isolatedLocalOnly: true,
      watch: true,
    })
    assert.equal(isolatedProv.watchEnabled, false)
    assert.equal((await isolatedProv.resolve('DEEPSEEK_API_KEY'))?.value, 'fixture-local-override')
    assert.equal(await isolatedProv.resolve('OPENAI_API_KEY'), undefined, '断连模式绝不回退读主凭据')
    assert.equal(isolatedProv.getSummary().isolatedLocalOnly, true)
    isolatedProv.dispose()

    // Local credentials take precedence, even when the same provider is selected.
    const before=fs.readFileSync(localCredPath,'utf8'), mainBefore=fs.readFileSync(mainCredPath,'utf8')
    const selected=()=>credentialMove({mainHome,spaceHome:path.dirname(localCredPath),oneTime:true,allowMain:true,
      providers:{deepseek:{apiKeyEnv:'DEEPSEEK_API_KEY'},openai:{apiKeyEnv:'OPENAI_API_KEY'}}})
    const review=selected()
    assert.deepEqual(review.accounts,[{provider:'openai',id:'provider:openai',migratable:true}])
    assert.throws(()=>review.apply(['provider:deepseek']))
    assert.throws(()=>review.apply(['*']))
    review.apply([])
    assert.equal(fs.readFileSync(localCredPath,'utf8'),before)
    review.apply(['provider:openai'])
    assert.equal(fs.readFileSync(mainCredPath,'utf8'),mainBefore)
    assert.deepEqual(selected().accounts,[])

    const afterMerge = new WorkspaceCredentialsProvider(null, { localPath: localCredPath, isolatedLocalOnly: true })
    assert.equal((await afterMerge.resolve('DEEPSEEK_API_KEY'))?.value, 'fixture-local-override', '增量合并必须保留空间修改的 Key')
    assert.equal((await afterMerge.resolve('SPACE_ONLY_KEY'))?.value, 'sk-only-in-space', '增量合并必须保留空间新增 Key')
    assert.equal((await afterMerge.resolve('OPENAI_API_KEY'))?.value, 'fixture-main-provider-B', '增量合并应补齐主界面缺失 Key')
    assert.equal((await afterMerge.readRecord('openai-codex/oauth'))?.accessToken, 'old-space-token', '账号导入不覆盖本地 OAuth')
    assert.equal(await afterMerge.readRecord('client-connection/main-only'), undefined, '严禁复制主界面 Web 鉴权前缀')
    assert.equal((await afterMerge.readRecord('host-authentication-token/space-web'))?.token, 'keep-space-web-auth')
    afterMerge.dispose()

    // An earlier review no longer applies after the local account store changed.
    assert.throws(()=>review.apply(['provider:openai']),/变化|changed/)
    assert.doesNotMatch(fs.readFileSync(localCredPath,'utf8'),/main-fresh-token|fixture-main-provider-A|must-never-copy-to-space/)
  })

  let spIso1 = null
  let spIso2 = null

  await runCase('3. 隔离默认留白（不写插件配置/plugin-data）、端口避让 + baseURL 改写 & App 同步不夹带第三方插件', async () => {
    spIso1 = registry.create({
      name: '隔离空间一号',
      primaryDir: projA,
      isolationMode: 'isolated',
      plugins: ['demo-plug-a', 'dsh-opencode-pool'],
      allowedGroups: ['builtin:filesystem', 'mcp:playwright', 'mcp:context7'],
      allowedSkills: ['my-skill'],
      allowedLocalTools: ['echo_tool'],
    })
    const gen1 = generateSpaceProfile({
      space: spIso1,
      mainHome,
      createSnapshot: false,
      allSpaces: registry.list({ includeArchived: true }),
    })
    assert.equal(gen1.isolatedPorts['dsh-opencode-pool'], 18800)
    spIso1 = registry.update(spIso1.id, { isolatedPorts: gen1.isolatedPorts })

    const spaceHome1 = resolveSpaceHome(mainHome, spIso1.id)
    const patch1 = fs.readFileSync(path.join(spaceHome1, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')

    // 凭据断连配置
    assert.match(patch1, /isolatedLocalOnly:\s*true/)
    assert.match(patch1, /watch:\s*false/)
    assert.equal(fs.existsSync(path.join(spaceHome1, '.credentials.local.yaml')),false)
    assert.match(patch1,/mainPath:\s*''/)
    // 防冲突端口写入 18800 且 llm-pi-ai baseURL 改写为 18800
    assert.match(patch1, /id:\s*'dsh-opencode-pool'[\s\S]*?port:\s*18800/)
    assert.match(patch1, /http:\/\/127\.0\.0\.1:18800\/v1/)
    assert.ok(!patch1.includes(':18765'), '隔离空间不应残留主界面 18765 代理地址')
    // Q11：默认不写 demo-plug-a 配置，也不自动拷贝 demo-plug-a 或 dsh-opencode-pool 的 plugin-data
    assert.ok(!patch1.includes('secretFlag'), '隔离模式默认绝不自动写入主界面第三方插件配置')
    assert.ok(!fs.existsSync(path.join(spaceHome1, 'plugin-data', 'demo-plug-a', 'state.json')), '隔离模式默认绝不自动拷贝 plugin-data')
    assert.ok(!fs.existsSync(path.join(spaceHome1, 'plugin-data', 'dsh-opencode-pool', 'accounts.json')), '隔离模式默认绝不自动拷贝 opencode-pool plugin-data')

    // 隔离模式下 syncAppSettingsFromMain 只同步官方 ui-theme，绝不夹带 demo-plug-a
    const appSyncRes = syncAppSettingsFromMain({ space: spIso1, mainHome })
    assert.equal(appSyncRes.includePlugins, false)
    assert.ok(appSyncRes.ids.includes('ui-theme'))
    assert.ok(!appSyncRes.ids.includes('demo-plug-a'), '隔离模式同步 App 设置不得夹带第三方插件配置')
    assert.ok(!appSyncRes.ids.includes('dsh-opencode-pool'))
  })

  await runCase('4. 按需勾选手动同步插件配置与 plugin-data（自动保护 18800 端口）', async () => {
    const syncable = listSyncableMainPluginConfigs({ mainHome, space: spIso1 })
    const itemA = syncable.find((x) => x.id === 'demo-plug-a')
    const itemPool = syncable.find((x) => x.id === 'dsh-opencode-pool')
    assert.equal(itemA?.hasCordisConfig, true)
    assert.equal(itemA?.hasPluginData, true)
    assert.equal(itemPool?.assignedPort, 18800)

    // Even a legacy full request is restricted to portable settings.
    const r1 = syncPluginConfigsFromMain({
      mode: 'full',
      mainHome,
      space: spIso1,
      pluginIds: ['demo-plug-a'],
      syncCordisConfig: true,
      syncPluginData: true,
    })
    assert.deepEqual(r1.syncedCordisIds, ['demo-plug-a'])
    assert.deepEqual(r1.syncedDataIds, ['demo-plug-a'])

    const spaceHome1 = resolveSpaceHome(mainHome, spIso1.id)
    assert.equal(JSON.parse(fs.readFileSync(path.join(spaceHome1, 'plugin-data', 'demo-plug-a', 'settings.json'), 'utf8')).fontSize,16)
    assert.ok(!fs.existsSync(path.join(spaceHome1, 'plugin-data', 'demo-plug-a', 'state.json')))
    assert.ok(!fs.existsSync(path.join(spaceHome1, 'plugin-data', 'dsh-opencode-pool', 'accounts.json')), '未勾选的插件数据不应被同步')

    // 再单独同步 dsh-opencode-pool：其 cordis 配置里的 port 必须被强制保护为 18800（绝不被 18765 覆盖）！
    const r2 = syncPluginConfigsFromMain({
      mode: 'full',
      mainHome,
      space: spIso1,
      pluginIds: ['dsh-opencode-pool'],
      syncCordisConfig: true,
      syncPluginData: true,
    })
    assert.equal(r2.preservedIsolatedPorts['dsh-opencode-pool'], 18800)
    const patchAfter = fs.readFileSync(path.join(spaceHome1, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    assert.ok(patchAfter.includes('secretFlag: from-main'), '增量同步第二插件时应保留之前同步的 demo-plug-a 配置')
    assert.ok(patchAfter.includes('probeIntervalMs: 30000'))
    assert.ok(!patchAfter.includes('port: 18765'), '手动同步插件配置必须自动保护防冲突端口不被 18765 覆写')
    assert.ok(!fs.existsSync(path.join(spaceHome1, 'plugin-data', 'dsh-opencode-pool', 'accounts.json')))
    const r3 = syncPluginConfigsFromMain({mainHome,space:spIso1,pluginIds:['dsh-opencode-pool']})
    assert.equal(r3.preservedIsolatedPorts['dsh-opencode-pool'],18800)
    assert.equal(r3.filesCopied,0)
    assert.ok(!fs.readFileSync(path.join(spaceHome1,'profiles','web','cordis.patch.yml'),'utf8').includes('port: 18765'))
  })

  await runCase('5. 物理复制插件+外部依赖+Skills+轻量工具免疫主界面修改/卸载 + 主动刷新物理副本', async () => {
    const spaceHome1 = resolveSpaceHome(mainHome, spIso1.id)
    const isoPlugA = path.join(spaceHome1, 'profiles', 'web', 'isolated-plugins', 'demo-plug-a')
    const isoDep = path.join(spaceHome1, 'profiles', 'web', 'node_modules', 'helper-dep', 'index.js')
    const isoSkill = path.join(spaceHome1, 'skills', 'my-skill', 'SKILL.md')
    const isoLocalTool = path.join(resolveSpaceLocalToolsDir(spaceHome1), 'echo_tool.mjs')

    assert.ok(fs.existsSync(path.join(isoPlugA, 'index.js')))
    assert.ok(!fs.existsSync(path.join(isoPlugA, '.git')), '物理复制应跳过 .git')
    assert.ok(!fs.existsSync(path.join(isoPlugA, 'tests')), '物理复制应跳过 tests')
    assert.ok(fs.existsSync(isoDep), '物理复制应递归带入非 @deepseek-ai 外部依赖')
    assert.equal(fs.lstatSync(path.join(spaceHome1, 'skills', 'my-skill')).isSymbolicLink(), false, '隔离模式 Skill 应为物理目录而非软链')
    assert.ok(fs.existsSync(isoLocalTool), '隔离模式轻量工具应物理复制到 spaceHome/local-tools')

    const pkg1 = JSON.parse(fs.readFileSync(path.join(spaceHome1, 'profiles', 'web', 'package.json'), 'utf8'))
    assert.equal(pkg1.dependencies['demo-plug-a'], 'file:./isolated-plugins/demo-plug-a')

    // 改动主界面插件、Skill 与轻量工具源码，再常规重新生成 -> 隔离副本必须 100% 免疫不被改写！
    writeText(path.join(plugADir, 'index.js'), 'export const VERSION = "v2-main-upgraded"\n')
    writeText(path.join(mainHome, 'skills', 'my-skill', 'SKILL.md'), '---\nname: my-skill\ndescription: v2\n---\n# Main Skill v2\n')
    writeText(
      path.join(resolveLocalToolsDir(mainHome), 'echo_tool.mjs'),
      'export default { name: "echo_tool", description: "v2", parameters: { type: "object", properties: {} }, async execute() { return { ok: true, text: "v2" } } }\n',
    )
    generateSpaceProfile({ space: spIso1, mainHome, createSnapshot: false, allSpaces: registry.list({ includeArchived: true }) })
    assert.match(fs.readFileSync(path.join(isoPlugA, 'index.js'), 'utf8'), /v1-main/, '常规重载绝不覆盖已存在的物理插件副本')
    assert.match(fs.readFileSync(isoSkill, 'utf8'), /Main Skill v1/, '常规重载绝不覆盖物理 Skill 副本')
    assert.match(fs.readFileSync(isoLocalTool, 'utf8'), /"v1"/, '常规重载绝不覆盖物理轻量工具副本')

    // 用户显式点「从主界面刷新物理插件副本」 -> 全部升级至 v2！
    const refRes = refreshIsolatedAssetsFromMain({ mainHome, space: spIso1, allSpaces: registry.list({ includeArchived: true }) })
    assert.equal(refRes.ok, true)
    assert.match(fs.readFileSync(path.join(isoPlugA, 'index.js'), 'utf8'), /v2-main-upgraded/)
    assert.match(fs.readFileSync(isoSkill, 'utf8'), /Main Skill v2/)
    assert.match(fs.readFileSync(isoLocalTool, 'utf8'), /"v2"/)
  })

  await runCase('6. 智能防冲突覆写（playwright 独立目录 + 第二隔离空间分配 18801 无碰撞 + MCP 全直连）', async () => {
    const spaceHome1 = resolveSpaceHome(mainHome, spIso1.id)
    const patch1 = fs.readFileSync(path.join(spaceHome1, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    const expectedProfile1 = path.join(spaceHome1, 'mcp-profiles', 'playwright')
    assert.ok(patch1.includes('mcp-server-playwright'))
    assert.ok(patch1.includes(expectedProfile1) || patch1.includes(expectedProfile1.replace(/\\/g, '/')), 'playwright --user-data-dir 必须改写进 spaceHome/mcp-profiles/playwright')
    assert.ok(!patch1.includes('C:/MainUser/edge-profile'), '不应残留主界面浏览器 profile 路径')
    assert.ok(!/id:\s*mcp-server-context7[\s\S]*?disabled:\s*true/.test(patch1), '隔离模式白名单 MCP 必须直连启用')

    spIso2 = registry.create({
      name: '隔离空间二号',
      primaryDir: projB,
      isolationMode: 'isolated',
      plugins: ['dsh-opencode-pool'],
    })
    const gen2 = generateSpaceProfile({
      space: spIso2,
      mainHome,
      createSnapshot: false,
      allSpaces: registry.list({ includeArchived: true }),
    })
    assert.equal(gen2.isolatedPorts['dsh-opencode-pool'], 18801, '第二个隔离空间必须自动避让 18800 分配 18801')
    spIso2 = registry.update(spIso2.id, { isolatedPorts: gen2.isolatedPorts })
  })

  await runCase('7. 普通 ⇄ 隔离双向切换计划（共享目录解绑 + 保留私有凭据 + MCP 切换）', async () => {
    let spMig = registry.create({
      name: '互切迁移测试空间',
      primaryDir: projA,
      isolationMode: 'normal',
      plugins: ['demo-plug-a'],
      allowedGroups: ['mcp:playwright', 'mcp:context7'],
      sharedPluginData: ['demo-plug-a'],
    })
    generateSpaceProfile({ space: spMig, mainHome, createSnapshot: false })
    const migHome = resolveSpaceHome(mainHome, spMig.id)
    const sharedLink = path.join(migHome, 'plugin-data', 'demo-plug-a')
    assert.equal(fs.lstatSync(sharedLink).isSymbolicLink(), true, '普通模式应挂载 sharedPluginData Junction')
    const normPatch = fs.readFileSync(path.join(migHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    assert.match(normPatch, /disabled:\s*true/, '普通模式主界面已启用 MCP 默认 disabled: true 走共享池')

    // 写入空间私有 Key
    writeText(path.join(migHome, '.credentials.local.yaml'), 'version: 1\nrefs:\n  MY_PRIVATE_KEY: sk-keep-me\n')

    // 普通 → 隔离平滑迁移
    const plans=createIsolationPlans({mainHome,registry,hostManager:new SpaceHostManager({registry})})
    const change=async isolationMode=>{
      const spaceId=spMig.id, actor={id:'main',human:true,hall:true}
      const prev=registry.get(spaceId)
      const review=await plans.run({action:'preview',spaceId,isolationMode},actor)
      assert.equal(review.state,'preview',review.error);assert.ok(review.planId)
      assert.equal(registry.get(spaceId).isolationMode,prev.isolationMode)
      const result=await plans.run({action:'commit',spaceId,planId:review.planId,accounts:[]},actor)
      assert.equal(result.state,'done',result.reason||result.error)
      assert.ok(result.backup&&result.snapshot)
      assert.equal(registry.get(spaceId).isolationMode,isolationMode)
      assert.equal((await plans.run({action:'commit',spaceId,planId:review.planId},actor)).ok,false)
    }
    await change('isolated')
    assert.equal(fs.lstatSync(sharedLink).isSymbolicLink(), false, '迁移后 plugin-data 应为空间独立真实目录')
    assert.equal(JSON.parse(fs.readFileSync(path.join(sharedLink, 'settings.json'), 'utf8')).fontSize,16)
    assert.ok(!fs.existsSync(path.join(sharedLink,'state.json')))
    // 主界面原文件完好无损
    assert.equal(JSON.parse(fs.readFileSync(path.join(mainHome, 'plugin-data', 'demo-plug-a', 'state.json'), 'utf8')).count, 7)

    // 未选择导入项。不许隐式导入，也不覆盖原私有 Key。
    const credAfterMig = new WorkspaceCredentialsProvider(null, { localPath: path.join(migHome, '.credentials.local.yaml'), isolatedLocalOnly: true })
    assert.equal((await credAfterMig.resolve('MY_PRIVATE_KEY'))?.value, 'sk-keep-me')
    assert.equal(await credAfterMig.resolve('DEEPSEEK_API_KEY'),undefined)
    assert.equal(await credAfterMig.resolve('OPENAI_API_KEY'),undefined)
    credAfterMig.dispose()

    // 托管 MCP 已自动切为直连并改写 playwright 目录
    const isoPatch = fs.readFileSync(path.join(migHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    assert.ok(isoPatch.includes(path.join(migHome, 'mcp-profiles', 'playwright')) || isoPatch.includes(path.join(migHome, 'mcp-profiles', 'playwright').replace(/\\/g, '/')))

    // 隔离 → 普通平滑切回（保留私有 Key 与本地数据）
    await change('normal')
    plans.dispose()
    const backPatch = fs.readFileSync(path.join(migHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    assert.match(backPatch, /isolatedLocalOnly:\s*true/,'没有明确借用的授权，切回普通后也不自动借用')
    assert.match(backPatch,/mainPath:\s*''/)
    assert.match(fs.readFileSync(path.join(migHome,'.credentials.local.yaml'),'utf8'),/MY_PRIVATE_KEY/)
    assert.equal(JSON.parse(fs.readFileSync(path.join(sharedLink, 'settings.json'), 'utf8')).fontSize,16, '切回普通模式不得破坏空间本地数据')
  })

  await runCase('8. 零业务进程共享门禁（verifyMcpProxyToken 拒绝隔离空间）+ SpaceDoctor 隔离专项诊断', async () => {
    const hm = new SpaceHostManager({ registry })
    hm.instances.set(spIso1.id, {
      spaceId: spIso1.id,
      isolationMode: 'isolated',
      mcpProxyToken: 'secret-token-123',
      state: 'running',
    })
    assert.equal(hm.verifyMcpProxyToken(spIso1.id, 'secret-token-123'), false, '隔离模式严禁通过主 Host 共享业务 MCP 代理鉴权')

    // 构造一个隔离空间测试 SpaceDoctor 专项检查（空凭据 + 关闭智能避让但启用 opencode-pool）
    const spRisk = registry.create({
      name: '隔离风控体检空间',
      primaryDir: projB,
      isolationMode: 'isolated',
      isolationOptions: {
        credentialsPolicy: 'isolated-snapshot',
        initialCredentialsSnapshot: false,
        smartConflictAvoidance: false,
        physicalCopyAssets: true,
      },
      plugins: ['dsh-opencode-pool'],
      allowedGroups: ['mcp:context7'],
    })
    generateSpaceProfile({ space: spRisk, mainHome, createSnapshot: false })

    const docRep = await runSpaceDoctor({
      mainHome,
      registry,
      hostManager: hm,
      mcpCatalog: { servers: [] },
      spaceId: spRisk.id,
      persist: false,
    })
    const spRep = (docRep.reports || docRep.spaces)[0]
    assert.equal(spRep.isolationMode, 'isolated')
    const codes = spRep.findings.map((f) => f.code)
    assert.ok(codes.includes('isolated_credentials_empty'), '应检出隔离凭据快照为空')
    assert.ok(codes.includes('isolated_port_conflict_risk'), '应检出关闭智能避让下的端口冲突风险')
    assert.ok(!codes.includes('offline_shared_mcp'), '隔离模式不应误报主界面共享 MCP 离线')
  })

  await runCase('9. 主界面 AI 编排工具 workspaces_create / workspaces_update 直接创建并管理隔离模式空间', async () => {
    const toolsMap = new Map()
    const callerId='session-isolation-user'
    const exec={agent:{session:{id:callerId,header:{id:callerId,origin:'user'}}}}
    const mockCtx = {
      tools: {
        register(def) {
          toolsMap.set(def.name, {...def,execute:(args,ctx=exec)=>def.execute(args,ctx)})
          return () => toolsMap.delete(def.name)
        },
      },
      get(k) { return k === 'tools' ? this.tools : null },
    }
    const hm = new SpaceHostManager({ registry })
    const orch = installMainOrchestratorTools({
      ctx: mockCtx,
      mainHome,
      registry,
      hostManager: hm,
      config: {},
      collectMcpCatalog: () => ({ servers: [], tools: [] }),
      collectModels: async () => [],
      collectSkills: () => [],
    })
    try {
      const createTool = toolsMap.get('workspaces_create')
      const updateTool = toolsMap.get('workspaces_update')
      assert.ok(createTool && updateTool)

      const res = await createTool.execute({
        name: 'AI直建隔离空间',
        primaryDir: projA,
        isolationMode: 'isolated',
        isolationOptions: {
          credentialsPolicy: 'isolated-snapshot',
          physicalCopyAssets: true,
          smartConflictAvoidance: true,
          inheritPluginConfigsOnCreate: false,
        },
        plugins: ['demo-plug-a', 'dsh-opencode-pool'],
        allowedGroups: ['mcp:playwright'],
      })
      assert.equal(res.ok, true)
      const parsed = JSON.parse(res.data)
      assert.equal(parsed.space.isolationMode, 'isolated')
      assert.ok(parsed.space.isolatedPorts['dsh-opencode-pool'] >= 18800, 'AI 创建回执必须包含已分配的防冲突独立端口')
      assert.match(res.text, /【隔离模式】/)

      // 旧工具参数不再允许跳过切换计划，也不能触发任何批量凭据拷贝。
      const aiSpaceHome = resolveSpaceHome(mainHome, parsed.space.id)
      for(const patch of [{syncCredentialsSnapshot:'merge'},{syncCredentialsSnapshot:'overwrite'},{isolationMode:'normal'}]){
        const denied=await updateTool.execute({spaceId:parsed.space.id,...patch})
        assert.equal(denied.ok,false,JSON.stringify(patch))
        assert.equal(registry.get(parsed.space.id).isolationMode,'isolated')
        assert.equal(fs.existsSync(path.join(aiSpaceHome,'.credentials.local.yaml')),false)
      }
      const upd = await updateTool.execute({
        spaceId: parsed.space.id,
        syncPluginConfigs: { pluginIds: ['demo-plug-a'], syncCordisConfig: true, syncPluginData: true },
      })
      assert.equal(upd.ok, true)
      assert.equal(JSON.parse(fs.readFileSync(path.join(aiSpaceHome, 'plugin-data', 'demo-plug-a', 'settings.json'))).fontSize,16)
      assert.ok(!fs.existsSync(path.join(aiSpaceHome, 'plugin-data', 'demo-plug-a', 'state.json')))
      assert.deepEqual(JSON.parse(upd.data).pluginSync.syncedDataIds,['demo-plug-a'])
    } finally {
      orch.dispose()
    }
  })

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`)
  if (failed > 0) process.exitCode = 1
} finally {
  safeRemoveDir(tmpRoot)
}
