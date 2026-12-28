import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseDocument } from 'yaml'
import {
  WorkspaceRegistry,
  allowsMainCredentialFallback,
} from '../lib/registry.js'
import {
  applyOfficialSettingsFromMainOnce,
  generateSpaceProfile,
  patchSpaceAppSetting,
  readSpacePiAiProviders,
  listSpaceSnapshots,
} from '../lib/generator.js'
import { prepareCreation, finishCreation } from '../lib/creation.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveSpaceHome } from '../lib/paths.js'

const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2))
}
const read = file => fs.readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))
const realTmp = () => fs.realpathSync.native(os.tmpdir())

const mainPatchYaml = [
  '- id: locale',
  '  config: { preference: zh }',
  '- id: ui-theme',
  '  config: { preference: dark, fontSize: 15 }',
  '- id: subagent',
  '  config: { maxDepth: 3, maxActiveSubagents: 5 }',
  '- id: agent-loop',
  '  config: { maxParallelToolCalls: 50 }',
  '- id: web',
  '  config: { searchProvider: deepseek-search-api }',
  '- id: pwsh-sandbox',
  '  config: { timeoutMs: 90000, maxOutputBytes: 32000 }',
  '- id: permission',
  '  config: { defaultPreset: danger-full-access }',
  '- id: approval',
  '  config: { policy: never }',
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      mainprov:',
  '        displayName: Main Provider',
  '        api: openai-completions',
  '        apiKeyEnv: MAIN_FIXTURE_KEY',
  '        baseURL: https://main.invalid/v1',
  '        models:',
  '          - id: main-model',
  '            name: Main Model',
  '- id: demo-plugin-a',
  '  config: { apiKey: should-not-copy }',
  '',
].join('\n')

function setup(t) {
  const root = fs.mkdtempSync(path.join(realTmp(), 'dsh-next-cfg-'))
  t.after(() => safeRemoveDir(root))
  const mainHome = path.join(root, 'home')
  const desktop = path.join(mainHome, 'profiles', 'desktop')
  const mainPatch = path.join(desktop, 'cordis.patch.yml')
  const project = path.join(root, 'project')
  const project2 = path.join(root, 'project-2')
  const project3 = path.join(root, 'project-3')
  const extra = path.join(root, 'extra')
  for (const dir of [project, project2, project3, extra]) fs.mkdirSync(dir, { recursive: true })
  const installAnchor = path.join(root, 'package.json')
  put(installAnchor, {})
  put(path.join(desktop, 'package.json'), {
    name: 'fixture-main',
    dependencies: {
      '@deepseek-ai/dsh-base': '1.0.0-fixture',
      'demo-plugin-a': '1.0.0',
      'dsh-opencode-pool': '1.0.0',
    },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'demo-plugin-a', 'dsh-opencode-pool'] } },
  })
  // Isolated copies must be made from an actual package, not just a dependency name.
  for(const name of ['demo-plugin-a','dsh-opencode-pool']) {
    put(path.join(desktop,'node_modules',name,'package.json'),{name,version:'1.0.0',main:'index.js'})
    put(path.join(desktop,'node_modules',name,'index.js'),'module.exports = {}\n')
  }
  put(mainPatch, mainPatchYaml)
  put(path.join(mainHome, '.credentials.yaml'), 'version: 1\nrefs:\n  MAIN_FIXTURE_KEY: main-only-fixture\n')
  put(path.join(mainHome, 'AGENTS.md'), '# Main global instructions\nMAIN-GLOBAL-V1\n')
  put(path.join(mainHome, '.agents', 'AGENTS.md'), '# Shared agents instructions\nSHARED-AGENTS-V1\n')
  const registry = new WorkspaceRegistry({ mainHome })

  const createWith = (body, { finish = true } = {}) => {
    const prepared = prepareCreation({ registry, mainHome, input: body, installAnchor })
    const space = registry.create(prepared)
    const gen = generateSpaceProfile({
      space,
      mainHome,
      createSnapshot: false,
      installAnchor,
      allSpaces: registry.list({ includeArchived: true }),
    })
    const finalSpace = gen.isolatedPortsChanged && gen.isolatedPorts
      ? registry.update(space.id, { isolatedPorts: gen.isolatedPorts })
      : registry.get(space.id) || space
    const fin = finish ? finishCreation({ registry, mainHome, space: finalSpace, input: body, installAnchor }) : null
    const home = resolveSpaceHome(mainHome, finalSpace.id)
    const profile = path.join(home, 'profiles', 'web')
    return {
      space: finalSpace,
      prepared,
      gen,
      fin,
      home,
      profile,
      patch: path.join(profile, 'cordis.patch.yml'),
      pkg: path.join(profile, 'package.json'),
      manifest: path.join(profile, 'manifest.json'),
    }
  }
  return { root, mainHome, desktop, mainPatch, project, project2, project3, extra, installAnchor, registry, createWith }
}

test('registry: instancePolicy 只对带字段的新记录保留，旧记录无字段且保持旧默认', t => {
  const { registry, project, project2 } = setup(t)
  const legacy = registry.create({ name: 'legacy', primaryDir: project })
  assert.equal(Object.hasOwn(legacy, 'instancePolicy'), false)
  assert.equal(legacy.ledger.autoInit, true)
  assert.equal(allowsMainCredentialFallback(legacy), true)
  const renamedLegacy = registry.update(legacy.id, { name: 'legacy-renamed' })
  assert.equal(Object.hasOwn(renamedLegacy, 'instancePolicy'), false)

  const modern = registry.create({
    name: 'modern',
    primaryDir: project2,
    creationMode: 'custom',
    instancePolicy: {
      outbound: 'self',
      inbound: 'hidden',
      features: { guide: false, context: true },
    },
  })
  assert.equal(modern.instancePolicy.outbound, 'self')
  assert.equal(modern.instancePolicy.inbound, 'hidden')
  assert.equal(modern.instancePolicy.features.guide, false)
  assert.equal(modern.instancePolicy.features.context, true)
  assert.equal(typeof modern.instancePolicy.features.ledger, 'string')
  assert.equal(modern.creationMode, 'custom')
  assert.equal(modern.ledger.autoInit, false)
  const again = registry.update(modern.id, { name: 'modern-renamed' })
  assert.equal(again.instancePolicy.outbound, 'self')
  assert.equal(again.instancePolicy.inbound, 'hidden')
  const reloaded = new WorkspaceRegistry({ mainHome: registry.mainHome }).get(modern.id)
  assert.equal(reloaded.instancePolicy.features.context, true)

  registry.saveTemplate('keep-policy', { plugins: [], context: { spacePrompt: 'tpl' } })
  const applied = registry.applyTemplateToSpace(modern.id, 'keep-policy')
  assert.equal(applied.requiresPreview, true)
  assert.equal(registry.get(modern.id).context.spacePrompt, '')
  assert.equal(applied.space.instancePolicy.outbound, 'self')
  assert.equal(applied.space.creationMode, 'custom')
})

test('quick 创建：空白账号/模型/第三方扩展，仅复制官方设置与用户指令一次，之后独立', t => {
  const { mainHome, mainPatch, project, extra, installAnchor, registry, createWith } = setup(t)
  const beforeMainPatch = read(mainPatch)
  const created = createWith({
    name: 'Quick One',
    primaryDir: project,
    extraDirs: [extra],
    creationMode: 'quick',
    plugins: ['demo-plugin-a'],
    models: { allowed: ['mainprov/main-model'], defaultModel: 'mainprov/main-model' },
    allowedSkills: ['*'],
    allowedLocalTools: ['*'],
    sharedPluginData: ['demo-plugin-a'],
    env: { SHOULD_NOT_COPY: '1' },
    ledger: { autoInit: true },
  })
  const { space, home, patch, pkg, fin } = created
  assert.equal(space.creationMode, 'quick')
  assert.equal(space.ledger.autoInit, false)
  assert.equal(space.templateRef, null)
  assert.deepEqual(space.extraDirs, [])
  assert.deepEqual(space.plugins, [])
  assert.deepEqual(space.models.allowed, [])
  assert.equal(space.models.defaultModel, null)
  assert.deepEqual(space.allowedSkills, [])
  assert.deepEqual(space.allowedLocalTools, [])
  assert.deepEqual(space.sharedPluginData, [])
  assert.deepEqual(space.env, {})
  assert.equal(space.instancePolicy.outbound, 'manage')
  assert.equal(space.instancePolicy.inboundOrigin, 'default')
  assert.equal(space.instancePolicy.inbound, 'open')
  assert.equal(space.instancePolicy.features.guide, true)
  assert.equal(space.instancePolicy.features.context, false)
  assert.equal(space.instancePolicy.features.roles, false)
  assert.equal(space.instancePolicy.features.ledger, 'off')
  assert.equal(allowsMainCredentialFallback(space), false)

  const pkgJson = json(pkg)
  assert.equal(pkgJson.dsh.profile.bundles.includes('demo-plugin-a'), false)
  assert.equal(Object.hasOwn(pkgJson.dependencies, 'demo-plugin-a'), false)
  const text = read(patch)
  assert.ok(text.includes('isolatedLocalOnly: true'))
  assert.match(text, /mainPath: ''/)
  assert.ok(text.includes('watch: false'))
  assert.equal(text.includes('mainprov'), false)
  assert.equal(text.includes('MAIN_FIXTURE_KEY'), false)
  assert.equal(text.includes('demo-plugin-a'), false)
  // 官方设置复制一次：外观、行为、权限与审批偏好
  assert.ok(text.includes('preference: zh'))
  assert.ok(text.includes('fontSize: 15'))
  assert.ok(text.includes('maxParallelToolCalls: 50'))
  assert.ok(text.includes('searchProvider: deepseek-search-api'))
  assert.ok(text.includes('timeoutMs: 90000'))
  assert.ok(text.includes('defaultPreset: danger-full-access'))
  assert.ok(text.includes('policy: never'))
  assert.ok(text.includes("DSH_PERMISSION_MODE ?? 'danger-full-access'"))
  assert.ok(fin.officialSettingsIds.includes('locale'))
  assert.ok(fin.officialSettingsIds.includes('agent-loop'))
  assert.equal(fs.existsSync(path.join(home, '.credentials.local.yaml')), false)
  assert.equal(read(path.join(home, 'AGENTS.md')), read(path.join(mainHome, 'AGENTS.md')))
  assert.equal(read(path.join(home, '.agents', 'AGENTS.md')), read(path.join(mainHome, '.agents', 'AGENTS.md')))
  assert.equal(read(mainPatch), beforeMainPatch, '主端档案不得被修改')

  // 主端后续修改不得影响已经独立的空间；空间内官方入口修改重启后仍生效（Q2/Q66）。
  assert.equal(patchSpaceAppSetting({ mainHome, spaceId: space.id, settingId: 'locale', config: { preference: 'fr' }, installAnchor }).config.preference, 'fr')
  fs.writeFileSync(mainPatch, read(mainPatch).replace('preference: zh', 'preference: en').replace('fontSize: 15', 'fontSize: 22').replace('maxParallelToolCalls: 50', 'maxParallelToolCalls: 99'))
  fs.writeFileSync(path.join(mainHome, 'AGENTS.md'), '# changed main instructions\n')
  const regenerated = generateSpaceProfile({ space: registry.get(space.id), mainHome, createSnapshot: false, installAnchor })
  assert.equal(regenerated.manifest.creationMode, 'quick')
  const restartText = read(patch)
  assert.ok(restartText.includes('preference: fr'))
  assert.ok(restartText.includes('fontSize: 15'))
  assert.ok(restartText.includes('maxParallelToolCalls: 50'))
  assert.ok(restartText.includes('timeoutMs: 90000'))
  assert.ok(restartText.includes('isolatedLocalOnly: true'))
  assert.equal(restartText.includes('mainprov'), false)
  assert.equal(restartText.includes('preference: en'), false)
  assert.equal(read(path.join(home, 'AGENTS.md')), '# Main global instructions\nMAIN-GLOBAL-V1\n')
  // 同一实例内官方设置再次被改，再重启仍保持最新本地值。
  patchSpaceAppSetting({ mainHome, spaceId: space.id, settingId: 'agent-loop', config: { maxParallelToolCalls: 77 }, installAnchor })
  generateSpaceProfile({ space: registry.get(space.id), mainHome, createSnapshot: false, installAnchor })
  const latestText = read(patch)
  assert.ok(latestText.includes('maxParallelToolCalls: 77'))
  assert.ok(latestText.includes('preference: fr'))
})

test('copy 创建：复制可创建字段现值、重选目录、继承策略、端口另分配，账号引用须确认', t => {
  const { mainHome, project, project2, project3, extra, installAnchor, registry, createWith } = setup(t)
  const sourceBody = {
    name: 'Source Space',
    primaryDir: project,
    creationMode: 'custom',
    plugins: ['demo-plugin-a', 'dsh-opencode-pool'],
    pluginConfigsSnapshot: { demo: { timeout: 5 } },
    allowedGroups: ['builtin:core', 'builtin:filesystem', 'plugin:dsh-isolated-workspaces'],
    allowedSkills: ['skill-x'],
    allowedLocalTools: ['tool-x'],
    sharedPluginData: ['demo-plugin-a'],
    guideSkillExtra: 'source extra',
    models: {
      allowed: ['mainprov/main-model'],
      defaultModel: 'mainprov/main-model',
      allowSubagentOtherModels: true,
      subagentAllowedModels: ['mainprov/main-model'],
      defaultParams: { reasoningEffort: 'high' },
      spaceCustomProviders: ['mainprov'],
      customProviders: [{
        id: 'mainprov',
        displayName: 'Main Provider',
        api: 'openai-completions',
        baseURL: 'https://source.invalid/v1',
        apiKeyEnv: 'MAIN_FIXTURE_KEY',
        models: [{ id: 'main-model', name: 'Main Model' }],
      }],
    },
    env: { PORTABLE: 'keep', SECRET_TOKEN: 'source-secret-value' },
    context: {
      spacePrompt: 'source prompt',
      mandatoryBlocks: [{ id: 'b1', title: 'Block', text: 'text', enabled: true }],
      sourceOverrides: { 'section:x': { disabled: true } },
    },
    ledger: { mode: 'isolated-subdir', protocol: 'v4', autoInit: true },
    experienceMode: 'studio',
    studioDisabled: ['flows'],
    isolationMode: 'isolated',
    isolationOptions: {
      credentialsPolicy: 'isolated-snapshot',
      initialCredentialsSnapshot: false,
      physicalCopyAssets: false,
      smartConflictAvoidance: true,
      inheritPluginConfigsOnCreate: false,
      controlPlaneScope: 'full',
    },
    keepAlive: true,
    instancePolicy: {
      outbound: 'collab',
      inbound: 'protected',
      outboundActions: { pool:false }, showStatus:false,
      features: { guide: true, context: true, gate: 'builtin', ledger: 'off', hub: 'off', preset: 'off', roles: true, knowledge: false, flows: false, preferences: true },
    },
  }
  const source = createWith(sourceBody)
  assert.equal(source.space.isolatedPorts['dsh-opencode-pool'], 18800)
  // 源空间创建后的业务数据与私有凭据，绝不能随复制带走。
  put(path.join(source.home, 'sessions', 'sess-1.jsonl'), '{"business":"history"}\n')
  put(path.join(source.home, '.credentials.local.yaml'), 'version: 1\nrefs:\n  SOURCE_PRIVATE: source-private-fixture\n')
  put(path.join(source.home, 'AGENTS.md'), 'SOURCE SPACE AGENTS\n')
  put(path.join(source.home, '.agent-presets', 'secret.json'), '{"preset":true}\n')
  put(path.join(source.home, 'plugin-data', 'dsh-opencode-pool', 'private.txt'), 'private-data')

  const missingDir = { registry, mainHome, input: { name: 'Bad Copy', creationMode: 'copy', copyFrom: source.space.id }, installAnchor }
  assert.throws(() => prepareCreation(missingDir), /重新选择主工作目录|Reselect/)

  const copyBody = {
    name: 'Copied Space',
    primaryDir: project2,
    extraDirs: [extra],
    creationMode: 'copy',
    copyFrom: source.space.id,
  }
  const prepared = prepareCreation({ registry, mainHome, input: copyBody, installAnchor })
  assert.equal(prepared.creationMode, 'copy')
  assert.equal(prepared.copyFrom, source.space.id)
  assert.equal(prepared.reuseMainAccount, false)
  assert.equal(prepared.primaryDir, project2)
  assert.deepEqual(prepared.extraDirs, [extra])
  assert.equal(prepared.isolationMode, 'isolated')
  assert.equal(prepared.isolationOptions.initialCredentialsSnapshot, false)
  assert.equal(prepared.isolationOptions.credentialsPolicy, 'isolated-snapshot')
  assert.equal(prepared.isolationOptions.physicalCopyAssets, true)
  assert.deepEqual(prepared.sharedPluginData, [])
  assert.equal(prepared.instancePolicy.outbound, 'collab')
  assert.equal(prepared.instancePolicy.inbound, 'protected')
  assert.equal(prepared.instancePolicy.outboundActions.pool, false)
  assert.equal(prepared.instancePolicy.showStatus, false)
  assert.equal(prepared.instancePolicy.features.context, true)
  assert.equal(prepared.instancePolicy.features.preferences, true)
  assert.deepEqual(prepared.models.allowed, ['mainprov/main-model'])
  assert.equal(prepared.models.defaultModel, 'mainprov/main-model')
  assert.equal(prepared.models.allowSubagentOtherModels, true)
  assert.deepEqual(prepared.models.defaultParams, { reasoningEffort: 'high' })
  assert.equal(Object.hasOwn(prepared.models, 'customProviders'), false)
  assert.equal(Object.hasOwn(prepared.models, 'spaceCustomProviders'), false)
  assert.deepEqual(prepared.env, { PORTABLE: 'keep' })
  assert.equal(prepared.context.spacePrompt, 'source prompt')
  assert.equal(prepared.ledger.mode, 'isolated-subdir')
  assert.equal(prepared.ledger.protocol, 'v4')
  assert.equal(prepared.ledger.autoInit, false)
  assert.equal(prepared.ledger.customMemoryRoot, null)
  assert.equal(prepared.templateRef, null)
  assert.equal(prepared.experienceMode, 'studio')
  assert.deepEqual(prepared.studioDisabled, ['flows'])
  assert.equal(prepared.keepAlive, true)
  assert.equal(Object.hasOwn(prepared, 'isolatedPorts'), false)
  assert.equal(Object.hasOwn(prepared, 'id'), false)

  const copied = createWith(copyBody)
  assert.notEqual(copied.space.id, source.space.id)
  assert.equal(copied.space.ledger.customMemoryRoot, `.dsh-workspace-ledger-${copied.space.id}`)
  assert.equal(copied.space.isolatedPorts['dsh-opencode-pool'], 18801)
  assert.equal(allowsMainCredentialFallback(copied.space), false)
  const copyText = read(copied.patch)
  assert.ok(copyText.includes('isolatedLocalOnly: true'))
  assert.match(copyText, /mainPath: ''/)
  // 模型清单照搬（agent-default-model 仍指向 mainprov/main-model），但未确认账号引用时不带 Provider/凭据定义。
  assert.ok(copyText.includes("provider: 'mainprov'"))
  assert.equal(copyText.includes('llm-pi-ai'), false)
  assert.equal(copyText.includes('apiKeyEnv'), false)
  assert.equal(copyText.includes('source-secret-value'), false)
  assert.equal(fs.existsSync(path.join(copied.home, 'sessions', 'sess-1.jsonl')), false)
  assert.equal(fs.existsSync(path.join(copied.home, '.credentials.local.yaml')), false)
  assert.equal(fs.existsSync(path.join(copied.home, 'AGENTS.md')), false)
  assert.equal(fs.existsSync(path.join(copied.home, '.agent-presets', 'secret.json')), false)
  assert.equal(fs.existsSync(path.join(copied.home, 'plugin-data', 'dsh-opencode-pool', 'private.txt')), false)
  assert.ok(read(path.join(source.home, '.credentials.local.yaml')).includes('source-private-fixture'))

  // 旧“复用账号”开关不能使隔离空间读取主端或把来源私钥带入新家。
  const confirmedBody = {
    name: 'Copied With Account',
    primaryDir: project3,
    creationMode: 'copy',
    copyFrom: source.space.id,
    confirmAccountReuse: true,
  }
  const confirmedPrepared = prepareCreation({ registry, mainHome, input: confirmedBody, installAnchor })
  assert.equal(confirmedPrepared.reuseMainAccount, false)
  assert.equal(confirmedPrepared.isolationOptions.initialCredentialsSnapshot, false)
  assert.equal(confirmedPrepared.isolationOptions.credentialsPolicy, 'isolated-snapshot')
  assert.equal(confirmedPrepared.models.customProviders, undefined)
  assert.equal(confirmedPrepared.models.defaultModel, 'mainprov/main-model')
  const confirmed = createWith(confirmedBody)
  assert.equal(allowsMainCredentialFallback(confirmed.space), false)
  const confirmedText = read(confirmed.patch)
  assert.ok(confirmedText.includes('isolatedLocalOnly: true'))
  assert.match(confirmedText, /mainPath: ''/)
  assert.doesNotMatch(confirmedText, /source-private-fixture|main-only-fixture|MAIN_FIXTURE_KEY/)
  assert.ok(confirmedText.includes('mainprov'))
  assert.equal(fs.existsSync(path.join(confirmed.home, '.credentials.local.yaml')), false)
  assert.equal(confirmedText.includes('source-secret-value'), false)
  const normal=createWith({...confirmedBody, name:'Referenced account',isolationMode:'normal',sharedPluginData:[]})
  assert.equal(normal.prepared.reuseMainAccount,true)
  assert.equal(normal.prepared.models.customProviders[0].id,'mainprov')
  assert.equal(allowsMainCredentialFallback(normal.space),true)
  assert.match(read(normal.patch),/mainPath: .*\.credentials\.yaml/)
  assert.equal(fs.existsSync(path.join(normal.home,'.credentials.local.yaml')),false)
  // 显式覆盖可创建字段也受支持。
  const overridePrepared = prepareCreation({
    registry,
    mainHome,
    input: { ...copyBody, name: 'Edited Copy', extraDirs: [], instancePolicy: { outbound: 'self', inbound: 'open', features: { guide: true } }, plugins: [] },
    installAnchor,
  })
  assert.equal(overridePrepared.name, 'Edited Copy')
  assert.deepEqual(overridePrepared.extraDirs, [])
  assert.deepEqual(overridePrepared.plugins, [])
  assert.equal(overridePrepared.instancePolicy.outbound, 'self')
})

test('template 创建 + 新入口创建后回读本实例 Provider，重启不跟随主端（Q2/Q59/Q66）', t => {
  const { mainHome, mainPatch, project, installAnchor, registry, createWith } = setup(t)
  registry.saveTemplate('cfg-template', {
    plugins: ['demo-plugin-a'],
    allowedSkills: ['skill-x'],
    allowedLocalTools: ['tool-x'],
    models: { allowed: ['mainprov/main-model'], defaultModel: 'mainprov/main-model', defaultParams: { reasoningEffort: 'low' } },
    context: { spacePrompt: 'template prompt', mandatoryBlocks: [], sourceOverrides: {} },
    isolationMode: 'normal',
    experienceMode: 'studio',
    keepAlive: true,
    ledger: { mode: 'shared-primary', protocol: 'v3', autoInit: false },
    appSettings: { cordisOutsideYaml: '- id: locale\n  config:\n    preference: de\n' },
  })
  const body = { name: 'From Template', primaryDir: project, creationMode: 'template', templateRef: 'cfg-template', allowedSkills: ['overridden-skill'] }
  const created = createWith(body)
  assert.equal(created.space.creationMode, 'template')
  assert.equal(created.space.instancePolicy.outbound, 'manage')
  assert.equal(created.space.instancePolicy.inbound, 'open')
  assert.equal(created.space.instancePolicy.features.guide, true)
  assert.equal(created.space.instancePolicy.features.context, false)
  assert.deepEqual(created.space.plugins, ['demo-plugin-a'])
  assert.deepEqual(created.space.allowedSkills, ['overridden-skill'])
  assert.deepEqual(created.space.allowedLocalTools, ['tool-x'])
  assert.equal(created.space.experienceMode, 'studio')
  assert.equal(created.space.keepAlive, true)
  let text = read(created.patch)
  assert.ok(text.includes('preference: de'), '模板 appSettings 应在生成后应用')
  assert.ok(text.includes('mainprov'), '模板选择的主端模型应只复制一次 Provider 定义')
  assert.deepEqual(created.fin.initialProvidersCopied, ['mainprov'])

  // 空间官方入口修改 Provider，另一处主端修改后重启仍按本实例最新选择工作。
  fs.appendFileSync(created.patch, [
    '',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      mainprov:',
    '        displayName: Local Edited',
    '        api: openai-completions',
    '        apiKeyEnv: MAIN_FIXTURE_KEY',
    '        baseURL: http://127.0.0.1:4999/v1',
    '        models:',
    '          - id: main-model',
    '            name: Main Model',
    '',
  ].join('\n'))
  fs.writeFileSync(mainPatch, read(mainPatch).replace('https://main.invalid/v1', 'https://changed-main.invalid/v1'))
  generateSpaceProfile({ space: registry.get(created.space.id), mainHome, createSnapshot: false, installAnchor })
  const providers = readSpacePiAiProviders(created.home, installAnchor).providers
  assert.equal(providers.mainprov.baseURL, 'http://127.0.0.1:4999/v1')
  assert.equal(providers.mainprov.displayName, 'Local Edited')
  assert.equal(read(created.patch).includes('changed-main.invalid'), false)
  // 再次重启后不丢本地设置。
  generateSpaceProfile({ space: registry.get(created.space.id), mainHome, createSnapshot: false, installAnchor })
  text = read(created.patch)
  assert.ok(text.includes('preference: de'))
  assert.ok(text.includes('http://127.0.0.1:4999/v1'))
})

test('Q60/Q68 字段级合并：旧表未改字段不覆盖官方入口修改，仅同字段冲突提示', t => {
  const { mainHome, project, installAnchor, registry, createWith } = setup(t)
  const created = createWith({ name: 'Merge Space', primaryDir: project, creationMode: 'custom' })
  const opts = { mainHome, spaceId: created.space.id, installAnchor }
  const baseline = { maxParallelToolCalls: 10, other: 'v1' }
  assert.equal(patchSpaceAppSetting({ ...opts, settingId: 'agent-loop', config: baseline }).config.maxParallelToolCalls, 10)
  // 官方入口把同一设置的另一个字段改到 50。
  assert.equal(patchSpaceAppSetting({ ...opts, settingId: 'agent-loop', config: { maxParallelToolCalls: 50 } }).config.maxParallelToolCalls, 50)
  const beforeHall = read(created.patch)
  const snapshotsBefore = listSpaceSnapshots(mainHome, created.space.id).length
  const merged = patchSpaceAppSetting({
    ...opts,
    settingId: 'agent-loop',
    config: { maxParallelToolCalls: 10, other: 'v2' },
    baseConfig: baseline,
  })
  assert.equal(merged.ok, true)
  assert.deepEqual(merged.changedFields, ['other'])
  assert.equal(merged.config.maxParallelToolCalls, 50, '未修改字段不得被旧表回写')
  assert.equal(merged.config.other, 'v2')
  assert.notEqual(read(created.patch), beforeHall)

  // 同字段都被修改：只提示该字段，整份不写。
  const baseline2 = { maxParallelToolCalls: 50, other: 'v2' }
  assert.equal(patchSpaceAppSetting({ ...opts, settingId: 'agent-loop', config: { maxParallelToolCalls: 70 } }).config.maxParallelToolCalls, 70)
  const beforeConflict = read(created.patch)
  const snapshotsBeforeConflict = listSpaceSnapshots(mainHome, created.space.id).length
  const conflict = patchSpaceAppSetting({
    ...opts,
    settingId: 'agent-loop',
    config: { maxParallelToolCalls: 80, other: 'v2' },
    baseConfig: baseline2,
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.conflict, true)
  assert.deepEqual(conflict.conflicts, ['maxParallelToolCalls'])
  assert.equal(conflict.config.maxParallelToolCalls, 70)
  assert.equal(read(created.patch), beforeConflict)
  assert.equal(listSpaceSnapshots(mainHome, created.space.id).length, snapshotsBeforeConflict)

  // 整页没有实际改动：不写文件也不产生快照。
  const baseline3 = { maxParallelToolCalls: 70, other: 'v2' }
  const noChange = patchSpaceAppSetting({
    ...opts,
    settingId: 'agent-loop',
    config: { ...baseline3 },
    baseConfig: baseline3,
  })
  assert.equal(noChange.ok, true)
  assert.equal(noChange.changed, false)
  assert.equal(noChange.noChange, true)
  assert.equal(read(created.patch), beforeConflict)
  assert.equal(listSpaceSnapshots(mainHome, created.space.id).length, snapshotsBeforeConflict)
  // 重启后合并结果仍在。
  generateSpaceProfile({ space: registry.get(created.space.id), mainHome, createSnapshot: false, installAnchor })
  const persisted = read(created.patch)
  assert.ok(persisted.includes('maxParallelToolCalls: 70'))
  assert.ok(persisted.includes('other: v2'))
})

test('Q20 移除边界：本地副本卸载保留项目数据；官方移除后重启不复活；主端卸载保留已复制版本', t => {
  const { mainHome, desktop, mainPatch, project, installAnchor, registry, createWith } = setup(t)
  // 1) 软删本地副本（spaceHome 入回收区），项目目录与主端文件不动。
  const disposable = createWith({ name: 'Disposable', primaryDir: project, creationMode: 'custom' })
  put(path.join(project, 'README.md'), 'project-data')
  put(path.join(project, '.dsh-ledger.json'), '{"ledger":true}')
  const removed = registry.remove(disposable.space.id)
  assert.equal(removed.ok, true)
  assert.ok(removed.trashPath && fs.existsSync(removed.trashPath))
  assert.equal(fs.existsSync(path.join(removed.trashPath, 'profiles', 'web', 'cordis.patch.yml')), true)
  assert.equal(read(path.join(project, 'README.md')), 'project-data')
  assert.equal(read(path.join(project, '.dsh-ledger.json')), '{"ledger":true}')
  assert.equal(fs.existsSync(disposable.home), false)

  // 2) 在空间官方入口移除一个已选插件（从 package.json bundles 删除）后，重启不复活。
  const stripped = createWith({ name: 'Plugin Removed', primaryDir: project, creationMode: 'custom', plugins: ['demo-plugin-a'] })
  assert.equal(json(stripped.pkg).dsh.profile.bundles.includes('demo-plugin-a'), true)
  const pkg = json(stripped.pkg)
  pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(name => name !== 'demo-plugin-a')
  if (pkg.dependencies) delete pkg.dependencies['demo-plugin-a']
  put(stripped.pkg, pkg)
  for (const safe of [false, true, false]) {
    const gen = generateSpaceProfile({ space: registry.get(stripped.space.id), mainHome, safeMode: safe, createSnapshot: false, installAnchor })
    assert.equal(json(stripped.pkg).dsh.profile.bundles.includes('demo-plugin-a'), false)
    if (!safe) assert.ok(gen.manifest.disabledSelectedBundles.includes('demo-plugin-a'))
  }

  // 3) 主端卸载一个已有隔离物理副本的插件：空间仍保留已收录版本，直到显式清理。
  put(path.join(desktop, 'node_modules', 'demo-plugin-a', 'package.json'), { name: 'demo-plugin-a', version: '1.0.0' })
  put(path.join(desktop, 'node_modules', 'demo-plugin-a', 'lib', 'index.js'), 'export default {}\n')
  const preserved = createWith({
    name: 'Keep Copy',
    primaryDir: project,
    creationMode: 'custom',
    plugins: ['demo-plugin-a'],
    isolationMode: 'isolated',
    isolationOptions: { physicalCopyAssets: true, initialCredentialsSnapshot: false },
  })
  const copyPkg = path.join(preserved.profile, 'isolated-plugins', 'demo-plugin-a', 'package.json')
  assert.equal(fs.existsSync(copyPkg), true)
  // 主端卸载：移除包声明、依赖与源目录（只影响主端）
  const mainPkgPath = path.join(desktop, 'package.json')
  const mainPkg = json(mainPkgPath)
  mainPkg.dsh.profile.bundles = mainPkg.dsh.profile.bundles.filter(name => name !== 'demo-plugin-a')
  delete mainPkg.dependencies['demo-plugin-a']
  put(mainPkgPath, mainPkg)
  safeRemoveDir(path.join(desktop, 'node_modules', 'demo-plugin-a'))
  const afterUninstall = generateSpaceProfile({ space: registry.get(preserved.space.id), mainHome, createSnapshot: false, installAnchor })
  assert.ok(afterUninstall.bundles.includes('demo-plugin-a'))
  assert.equal(fs.existsSync(copyPkg), true)
  assert.equal(fs.existsSync(path.join(desktop, 'node_modules', 'demo-plugin-a')), false)
})
