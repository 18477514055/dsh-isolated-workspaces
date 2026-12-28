/**
 * 全维度工作空间模板端到端验收测试：
 * 1. 将已有空间的全部 12 维配置（含独立 App 设置 YAML 与 .agent-presets 快照）完整存为模板；
 * 2. 新建时保留独立 App 设置与 Agent 预设；资源以身份引用，不能把包版本或本地路径当模板；
 * 3. 套用模板后对任意字段微调创建（不污染原模板与原空间，且支持取消继承 App 设置）；
 * 4. 分享导出仅保留可移植选项，本地模板继续保留完整设置。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureDir, safeRemoveDir, writeFileAtomic, writeJsonAtomic } from '../lib/fs-utils.js'
import {
  applyTemplateAppSettings,
  captureSpaceAppSettings,
  generateSpaceProfile,
  readSpaceExclusivePlugins,
  syncSharedPluginDataJunctions,
  syncAppSettingsFromMain,
} from '../lib/generator.js'
import { resolveDshInstall, resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dshws-tpl-e2e-'))
const mainHome = path.join(tmpRoot, 'main-home')
const dirA = path.join(tmpRoot, 'proj-a')
const dirB = path.join(tmpRoot, 'proj-b')
const dirC = path.join(tmpRoot, 'proj-c')

ensureDir(path.join(mainHome, 'profiles', 'desktop'))
ensureDir(dirA)
ensureDir(dirB)
ensureDir(dirC)
writeJsonAtomic(path.join(mainHome, 'profiles', 'desktop', 'package.json'), {
  name: 'mock-desktop',
  private: true,
  dependencies: { 'demo-plugin': '1.0.0' },
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-isolated-workspaces', 'demo-plugin'] } },
})

try {
  console.log('=== [1/5] 构造全维度已有空间并捕获 12 维完整模板 ===')
  const registry = new WorkspaceRegistry({ mainHome })
  const spaceA = registry.create({
    name: '全维度源空间',
    primaryDir: dirA,
    plugins: ['demo-plugin'],
    keepAlive: true,
    allowedGroups: ['builtin:filesystem', 'mcp:context7'],
    allowedSkills: ['frontend-design'],
    allowedLocalTools: ['my_helper'],
    sharedPluginData: ['dsh-prompt-palette'],
    guideSkillExtra: '源空间自定义必载技能补充段',
    models: {
      allowed: ['provider-a/model-1', 'provider-a/model-2'],
      spaceCustomProviders: ['provider-a'],
      defaultModel: 'provider-a/model-1',
      allowSubagentOtherModels: true,
      subagentAllowedModels: ['provider-a/model-2'],
      defaultParams: { reasoningEffort: 'high' },
    },
    ledger: { mode: 'isolated-subdir', protocol: 'v4', autoInit: true },
    context: {
      spacePrompt: '你是资深架构师',
      mandatoryBlocks: [{ id: 'b1', title: '代码风格', text: '禁止 any', enabled: true, order: 0 }],
      sourceOverrides: { 'section:tips': { disabled: true } },
    },
    env: { APP_MODE: 'strict', MY_SECRET_TOKEN: 'super-secret-value' },
  })

  generateSpaceProfile({ space: spaceA, mainHome, createSnapshot: false })

  // 模拟用户在源空间内独立调整了 App 设置与自定义 Agent 预设
  const spaceAHome = resolveSpaceHome(mainHome, spaceA.id)
  const patchAPath = path.join(spaceAHome, 'profiles', 'web', 'cordis.patch.yml')
  const rawPatchA = fs.readFileSync(patchAPath, 'utf8')
  const pkgAPath = path.join(path.dirname(patchAPath), 'package.json')
  const pkgA = JSON.parse(fs.readFileSync(pkgAPath, 'utf8'))
  pkgA.dependencies['exclusive-test'] = '1.2.3'
  pkgA.dependencies['@demo/disabled'] = '2.0.0'
  pkgA.dsh.profile.bundles.push('exclusive-test')
  writeJsonAtomic(pkgAPath, pkgA)
  const customAppYaml = '- id: ui-theme\n  config:\n    fontSize: 18\n    preference: dark\n'
  writeFileAtomic(patchAPath, `${rawPatchA.trimEnd()}\n\n${customAppYaml}`)
  ensureDir(path.join(spaceAHome, '.agent-presets'))
  writeFileAtomic(path.join(spaceAHome, '.agent-presets', 'presets.json'), JSON.stringify({ presets: [{ id: 'custom-1', name: '专属预设' }] }))

  const capturedApp = captureSpaceAppSettings({ mainHome, spaceId: spaceA.id })
  assert.ok(capturedApp.cordisOutsideYaml.includes('fontSize: 18'), '必须捕获托管块外独立 App 设置')
  assert.equal(capturedApp.presetFileCount, 1, '必须捕获 .agent-presets 快照')

  const tpl = registry.saveTemplate('架构师全量模板', {
    ...spaceA,
    sourceSpaceId: spaceA.id,
    sourceSpaceName: spaceA.name,
    appSettings: capturedApp,
  })
  assert.equal(tpl.schema, 'dsh-workspaces/template@v2')
  assert.deepEqual(tpl.allowedLocalTools, ['my_helper'])
  assert.deepEqual(tpl.sharedPluginData, ['dsh-prompt-palette'])
  assert.equal(tpl.guideSkillExtra, '源空间自定义必载技能补充段')
  assert.equal(tpl.models.defaultParams.reasoningEffort, 'high')
  assert.equal(tpl.context.mandatoryBlocks.length, 1)
  assert.equal(tpl.context.sourceOverrides['section:tips'].disabled, true)
  assert.equal(tpl.env.APP_MODE, 'strict')
  assert.equal(tpl.appSettings.presetFileCount, 1)
  console.log('  PASS  12 维全量配置与独立 App 设置/预设全部捕获进模板')

  console.log('=== [2/5] 路径 A：第一步套用模板后直接创建新空间 ===')
  const loadedTpl = registry.getTemplate('架构师全量模板')
  assert.ok(loadedTpl)
  assert.equal(capturedApp.exclusivePlugins.length, 2)
  const references=capturedApp.exclusivePlugins.map(({name,enabled})=>({name,enabled}))
  assert.deepEqual(loadedTpl.appSettings.exclusivePlugins,references)
  assert.equal(references.find(x=>x.name==='@demo/disabled').enabled,false)
  assert.equal(loadedTpl.ledger.autoInit,false)
  assert.equal(capturedApp.exclusivePlugins.find(x=>x.name==='exclusive-test').spec,'1.2.3')
  assert.deepEqual(loadedTpl.models.spaceCustomProviders, ['provider-a'])
  assert.equal(loadedTpl.keepAlive, true)
  const onlyPlugins = registry.saveTemplate('only-plugins', { appSettings: { exclusivePlugins: capturedApp.exclusivePlugins } })
  assert.deepEqual(onlyPlugins.appSettings.exclusivePlugins,references)
  assert.equal(registry.getTemplate('constructor'), null)
  assert.throws(() => registry.importTemplate({ name: '__proto__' }), /保留键/)
  const namesOnly = registry.saveTemplate('names-only', { appSettings: {
    directMcpServers: ['test-server'], localCredentialKeys: ['TEST_REF'],
  } })
  assert.deepEqual(namesOnly.appSettings.directMcpServers, ['test-server'])
  assert.deepEqual(namesOnly.appSettings.localCredentialKeys, ['TEST_REF'])
  const spaceB = registry.create({
    ...loadedTpl,
    id: undefined,
    name: '套用模板直建空间',
    primaryDir: dirB,
    extraDirs: [],
    templateRef: loadedTpl.name,
  })
  generateSpaceProfile({ space: spaceB, mainHome, createSnapshot: false })
  const applied = applyTemplateAppSettings({ mainHome, spaceId: spaceB.id, appSettings: loadedTpl.appSettings })
  assert.equal(applied.appliedYaml, true)
  assert.equal(applied.presetsRestored, 1)
  assert.equal(applied.exclusivePluginsRestored,0,'模板没有已核实的本地包来源，不得凭名称恢复')
  generateSpaceProfile({ space: spaceB, mainHome, createSnapshot: false })
  assert.deepEqual(readSpaceExclusivePlugins({ mainHome, spaceId: spaceB.id }),[])
  const pkgB=JSON.parse(fs.readFileSync(path.join(resolveSpaceHome(mainHome,spaceB.id),'profiles','web','package.json'),'utf8'))
  for (const {name} of references) {
    assert.equal(Object.hasOwn(pkgB.dependencies||{},name),false)
    assert.equal(pkgB.dsh.profile.bundles.includes(name),false)
  }
  // A separately captured local restore (not a portable template) retains its
  // explicit package specs and disabled state without downloading anything.
  const restoredLocal=applyTemplateAppSettings({mainHome,spaceId:spaceB.id,appSettings:{exclusivePlugins:capturedApp.exclusivePlugins}})
  assert.equal(restoredLocal.exclusivePluginsRestored,2)
  assert.deepEqual(readSpaceExclusivePlugins({mainHome,spaceId:spaceB.id}),capturedApp.exclusivePlugins)

  const spaceBHome = resolveSpaceHome(mainHome, spaceB.id)
  const patchBText = fs.readFileSync(path.join(spaceBHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
  assert.ok(patchBText.includes('fontSize: 18') && patchBText.includes('preference: dark'), '新空间必须还原模板的独立 App 设置')
  assert.ok(patchBText.includes(`spaceId: '${spaceB.id}'`), '新空间的托管块必须指向新空间自身 ID')
  assert.ok(fs.existsSync(path.join(spaceBHome, '.agent-presets', 'presets.json')), '新空间必须还原 .agent-presets 文件')
  assert.deepEqual(spaceB.allowedLocalTools, ['my_helper'])
  assert.deepEqual(spaceB.sharedPluginData, ['dsh-prompt-palette'])
  assert.equal(spaceB.guideSkillExtra, '源空间自定义必载技能补充段')
  assert.equal(spaceB.context.mandatoryBlocks[0].title, '代码风格')
  assert.equal(spaceB.ledger.protocol, 'v4')
  assert.notEqual(spaceB.ledger.customMemoryRoot, spaceA.ledger.customMemoryRoot, '独立台账子目录应自动分配独立目录名')
  const edited = registry.update(spaceB.id, { ledger: { autoInit: false }, context: { spacePrompt: 'changed' } })
  assert.deepEqual(edited.ledger, { ...spaceB.ledger, autoInit: false })
  assert.deepEqual(edited.context, { ...spaceB.context, spacePrompt: 'changed' })
  registry.update(spaceB.id, { ledger: { mode: 'shared-primary' } })
  assert.equal(registry.update(spaceB.id, { ledger: { mode: 'isolated-subdir' } }).ledger.customMemoryRoot, spaceB.ledger.customMemoryRoot)
  console.log('  PASS  新建保留配置与独立 App 设置，模板不锁包版本、不自动安装来源不明的同名包')

  console.log('=== [3/5] 路径 B：套用模板后微调部分字段再创建（不污染原模板） ===')
  const spaceC = registry.create({
    ...loadedTpl,
    id: undefined,
    name: '套用模板微调空间',
    primaryDir: dirC,
    extraDirs: [],
    plugins: [],
    context: { ...loadedTpl.context, spacePrompt: '微调后的新指令' },
    env: { ...loadedTpl.env, APP_MODE: 'relaxed' },
    templateRef: loadedTpl.name,
  })
  generateSpaceProfile({ space: spaceC, mainHome, createSnapshot: false })
  // 模拟用户取消勾选继承模板独立 App 设置
  const spaceCHome = resolveSpaceHome(mainHome, spaceC.id)
  const patchCText = fs.readFileSync(path.join(spaceCHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
  assert.equal(patchCText.includes('fontSize: 18'), false, '取消继承时不应写入模板独立 App 设置')
  assert.equal(spaceC.plugins.length, 0)
  assert.equal(spaceC.context.spacePrompt, '微调后的新指令')
  assert.equal(spaceC.env.APP_MODE, 'relaxed')
  assert.equal(registry.getTemplate('架构师全量模板').context.spacePrompt, '你是资深架构师', '微调绝不能污染原模板')
  console.log('  PASS  套用模板后微调创建生效且原模板零污染')

  console.log('=== [4/5] 导出脱敏模板剥离敏感环境变量 ===')
  const exported = registry.exportTemplate(spaceA.id, { appSettings: capturedApp })
  assert.deepEqual(exported.env, {})
  assert.equal(exported.strippedEnvCount, 2)
  assert.equal(exported.appSettings, null)
  assert.deepEqual(exported.models.defaultParams, {reasoningEffort:'high'})
  assert.deepEqual(exported.allowedSkills, ['frontend-design'])
  assert.equal(exported.context.spacePrompt,'')
  const imported = registry.importTemplate(JSON.parse(JSON.stringify(exported)))
  assert.equal(imported.template.appSettings, null)
  assert.deepEqual(imported.template.models.allowed, exported.models.allowed)
  const withLocal = registry.exportTemplate(spaceA.id, { appSettings: {
    exclusivePlugins: [...capturedApp.exclusivePlugins, { name: 'local-demo', spec: `link:${dirA}` }],
  } })
  assert.equal(withLocal.appSettings,null)
  assert.deepEqual(registry.getTemplate(tpl.name).appSettings.exclusivePlugins,references)
  const linkedDir = path.join(tmpRoot, 'other-data')
  ensureDir(linkedDir)
  writeFileAtomic(path.join(linkedDir, 'outside.txt'), 'unchanged')
  fs.symlinkSync(linkedDir, path.join(spaceBHome, '.agent-presets', 'external'), 'junction')
  const restored = applyTemplateAppSettings({ mainHome, spaceId: spaceB.id, appSettings: {
    agentPresets: { 'external/outside.txt': 'changed', 'nested/inside.txt': 'ok', '../escape': 'ignored', '/absolute': 'ignored' },
  } })
  assert.equal(restored.presetsRestored, 1)
  assert.equal(fs.readFileSync(path.join(linkedDir, 'outside.txt'), 'utf8'), 'unchanged')
  assert.equal(fs.readFileSync(path.join(spaceBHome, '.agent-presets', 'nested', 'inside.txt'), 'utf8'), 'ok')
  const sibling = path.join(mainHome, 'plugin-data-other')
  ensureDir(sibling)
  const unrelated = path.join(spaceBHome, 'plugin-data', 'unrelated')
  fs.symlinkSync(sibling, unrelated, 'junction')
  const unlinked = syncSharedPluginDataJunctions({ mainHome, spaceHome: spaceBHome, sharedPluginData: [] })
  assert.deepEqual(unlinked.unlinked, ['dsh-prompt-palette'])
  assert.ok(fs.lstatSync(unrelated).isSymbolicLink())
  fs.symlinkSync(linkedDir, path.join(spaceCHome, '.agent-presets'), 'junction')
  assert.equal(captureSpaceAppSettings({ mainHome, spaceId: spaceC.id }).presetFileCount, 0)
  ensureDir(path.join(mainHome, '.agent-presets'))
  writeFileAtomic(path.join(mainHome, '.agent-presets', 'outside.txt'), 'main-preset')
  console.log('  PASS  分享模板不含环境值和本地设置，本地完整模板保持不变')

  console.log('=== [5/5] 主界面设置全量同步（含 permission 联动托管沙箱、ui-settings-account、防旧尾部条目反覆盖） ===')
  const mainPatchPath = path.join(mainHome, 'profiles', 'desktop', 'cordis.patch.yml')
  writeFileAtomic(mainPatchPath, [
    '- id: ui-settings-account',
    '  name: "@deepseek-ai/dsh-client-ui-settings-account"',
    '  config:',
    '    developerTools: true',
    '    usage: detailed',
    '- id: ui-conversation',
    '  name: "@deepseek-ai/dsh-client-ui-conversation"',
    '  config:',
    '    busyEnter: steer',
    '- id: permission',
    '  name: "@deepseek-ai/dsh-permission-presets"',
    '  config:',
    '    defaultPreset: danger-full-access',
    '- id: agent-loop',
    '  name: "@deepseek-ai/dsh-agent-loop"',
    '  config:',
    '    maxSteps: 60',
    '',
  ].join('\n'))
  // 先在 spaceC 末尾故意塞一条旧的 permission: workspace-write（模拟之前空间内改过），验证同步能彻底覆盖不反咬
  const patchCPath = path.join(spaceCHome, 'profiles', 'web', 'cordis.patch.yml')
  fs.appendFileSync(patchCPath, '\n- id: permission\n  config:\n    defaultPreset: workspace-write\n')
  const installInfo = resolveDshInstall({})
  {
    const defaults = syncAppSettingsFromMain({ space: spaceC, mainHome, installAnchor: installInfo.installAnchor })
    assert.ok(!defaults.ids.includes('permission'))
    assert.match(fs.readFileSync(patchCPath,'utf8'),/defaultPreset: workspace-write/)
    const syncRes = syncAppSettingsFromMain({ space: spaceC, mainHome, installAnchor: installInfo.installAnchor, includePermission:true })
    assert.equal(syncRes.ok, true)
    assert.equal(syncRes.presetsCopied, 0)
    assert.equal(fs.readFileSync(path.join(linkedDir, 'outside.txt'), 'utf8'), 'unchanged')
    assert.ok(syncRes.ids.includes('ui-settings-account'), '必须同步 ui-settings-account')
    assert.ok(syncRes.ids.includes('permission'), '必须同步 permission')
    assert.ok(syncRes.ids.includes('agent-loop'), '必须自动覆盖官方设置 agent-loop')
    const afterSyncText = fs.readFileSync(patchCPath, 'utf8')
    assert.ok(afterSyncText.includes("process.env.DSH_PERMISSION_MODE ?? 'danger-full-access'"), '托管块 sandbox-policy 默认回退必须与 permission.defaultPreset 联动对齐')
    assert.ok(afterSyncText.includes('- id: approval'), 'danger-full-access 应同步对齐 approval 回退策略')
    assert.equal(afterSyncText.includes('defaultPreset: workspace-write'), false, '同步时必须清除外部旧重复 permission 条目防止反覆盖')
    assert.ok(afterSyncText.includes('developerTools: true'), '应完整同步 developerTools')
    // 再次执行 generateSpaceProfile 也必须保持联动后的 danger-full-access
    generateSpaceProfile({ space: spaceC, mainHome, createSnapshot: false })
    const afterRegen = fs.readFileSync(patchCPath, 'utf8')
    assert.ok(afterRegen.includes("process.env.DSH_PERMISSION_MODE ?? 'danger-full-access'"), '重载重生托管块后权限联动必须保持')
    console.log('  PASS  主界面全量设置同步、权限联动与防反覆盖全部验证通过')
  }

  console.log('5/5 PASS')
} finally {
  safeRemoveDir(tmpRoot)
}
