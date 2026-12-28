/**
 * 内置盲输密钥保险箱（workspaces_secret_input / workspace_secret_input）
 * 与空间内专属自定义模型提供商管理（workspace_whitelist target="custom_provider"）端到端测试。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WorkspaceCredentialsProvider } from '../lib/credentials-ro.js'
import { ensureDir, writeFileAtomic, writeJsonAtomic, safeRemoveDir } from '../lib/fs-utils.js'
import { generateSpaceProfile, readSpacePiAiProviders } from '../lib/generator.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { installMainOrchestratorTools } from '../lib/main-orchestrator-tools.js'
import { resolveDshInstall, resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { SECRET_HANDLE_RE, createSecretVault } from '../lib/secret-vault.js'
import { WORKSPACE_MANAGEMENT_TOOLS } from '../lib/workspace-skill.js'
import { installWorkspaceManagementTools } from '../lib/workspace-tools.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dshws-secret-vault-'))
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
  const installInfo = resolveDshInstall()
  let realAssertObj = null
  let realAssertSup = null
  if (installInfo.installAnchor) {
    try {
      const { pathToFileURL } = await import('node:url')
      const dtPath = path.join(path.dirname(installInfo.installAnchor), 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
      if (fs.existsSync(dtPath)) {
        const mod = await import(pathToFileURL(dtPath).href)
        realAssertObj = mod.assertObjectJsonSchema
        realAssertSup = mod.assertSupportedJsonSchema
      }
    } catch {}
  }

  console.log('=== 内置盲输密钥保险箱与空间内专属模型提供商 E2E 测试 ===')

  // ── 1. SecretVault 核心语义：零明文回显、单次消费即粉碎、显式 shred、取消清理 ──
  await runCase('1. SecretVault 盲输写入、零明文返回、消费自动零覆写粉碎与安全边界', async () => {
    const vaultDir = path.join(tmpRoot, 'vault-core')
    const outsideFile = path.join(tmpRoot, 'important-user-file.txt')
    fs.writeFileSync(outsideFile, 'DO_NOT_DELETE', 'utf8')

    let nextDialogValue = 'fixture-masked-input'
    let nextCanceled = false
    const vault = createSecretVault({
      baseDir: vaultDir,
      promptProvider: async ({ outputFilePath }) => {
        if (nextCanceled) return { ok: true, canceled: true }
        fs.writeFileSync(outputFilePath, nextDialogValue, 'utf8')
        return { ok: true, canceled: false }
      },
    })

    try {
      const prompted = await vault.promptSecret({
        label: '硅基流动 API Key',
        purpose: '测试盲输写入',
        envHint: 'SILICONFLOW_API_KEY',
        ttlSeconds: 120,
      })
      assert.equal(prompted.ok, true)
      assert.equal(prompted.canceled, false)
      assert.match(prompted.secretHandle, SECRET_HANDLE_RE)
      assert.equal(fs.existsSync(prompted.tempFilePath), true)
      assert.equal(JSON.stringify(prompted).includes('fixture-masked-input'), false, 'promptSecret 返回值严禁包含密钥明文')
      assert.equal(JSON.stringify(prompted).includes('99887766'), false, 'promptSecret 返回值严禁包含密钥片段')

      const active = vault.listActiveSecrets()
      assert.equal(active.length, 1)
      assert.equal(active[0].secretHandle, prompted.secretHandle)
      assert.equal(JSON.stringify(active).includes('fixture-masked-input'), false)

      // 消费并自动粉碎
      const val = vault.consumeSecretHandle(prompted.secretHandle, { shredAfter: true })
      assert.equal(val, 'fixture-masked-input')
      assert.equal(fs.existsSync(prompted.tempFilePath), false, '消费后临时文件必须被立即删除')
      assert.throws(() => vault.consumeSecretHandle(prompted.secretHandle), /不存在或已被销毁|is missing or was destroyed/)

      // 取消弹窗不留空文件
      nextCanceled = true
      const canceled = await vault.promptSecret({ label: '取消测试' })
      assert.equal(canceled.canceled, true)
      assert.equal(canceled.secretHandle, null)
      assert.equal(fs.readdirSync(vaultDir).length, 0, '取消后不应残留空临时文件')

      // 路径穿越与外部文件保护
      assert.throws(() => vault.consumeSecretHandle('../evil'), /非法的密钥句柄格式|Invalid secret handle format/)
      assert.throws(() => vault.shredSecret(outsideFile), /仅允许粉碎本盲输保险箱生成的临时密钥文件|Only temporary secret files created by this vault can be shredded/)
      assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'DO_NOT_DELETE', '外部文件绝不能被误删')

      // 手动 shred 与 shredAll
      nextCanceled = false
      nextDialogValue = 'fixture-manual-shred'
      const p2 = await vault.promptSecret({ label: 'GitHub PAT' })
      const p3 = await vault.promptSecret({ label: 'NPM Token' })
      assert.equal(vault.listActiveSecrets().length, 2)
      const sh = vault.shredSecret(p2.tempFilePath)
      assert.equal(sh.shredded, true)
      assert.equal(fs.existsSync(p2.tempFilePath), false)
      const allCount = vault.shredAll()
      assert.equal(allCount, 1)
      assert.equal(fs.existsSync(p3.tempFilePath), false)
    } finally {
      vault.dispose()
    }
  })

  // ── 2. 主界面 workspaces_secret_input + workspaces_update / workspaces_app_settings 消费闭环 ──
  const mainHome = path.join(tmpRoot, 'main-home')
  const projDir = path.join(tmpRoot, 'proj-novel')
  ensureDir(mainHome)
  ensureDir(projDir)
  const desktopDir = path.join(mainHome, 'profiles', 'desktop')
  ensureDir(desktopDir)
  writeJsonAtomic(path.join(desktopDir, 'package.json'), {
    name: 'mock-desktop',
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  })
  writeFileAtomic(path.join(desktopDir, 'cordis.patch.yml'), '- id: ui-theme\n  config:\n    mode: light\n')
  writeFileAtomic(path.join(mainHome, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-main-untouched\n')

  const registry = new WorkspaceRegistry({ mainHome })
  const sp = registry.create({
    name: '示例工作空间',
    primaryDir: projDir,
    models: {
      allowed: ['deepseek-account/deepseek-flash'],
      defaultModel: 'deepseek-account/deepseek-flash',
    },
  })
  generateSpaceProfile({ space: sp, mainHome, createSnapshot: false })

  await runCase('2. 主界面 workspaces_secret_input → workspaces_update(saveCustomProvider) & workspaces_app_settings 盲输闭环', async () => {
    const mainVaultDir = path.join(tmpRoot, 'vault-main')
    let injectedSecret = 'fixture-masked-main-value'
    const mainVault = createSecretVault({
      baseDir: mainVaultDir,
      promptProvider: async ({ outputFilePath }) => {
        fs.writeFileSync(outputFilePath, injectedSecret, 'utf8')
        return { ok: true, canceled: false }
      },
    })

    const mainTools = new Map()
    const mockMainCtx = {
      get: (k) => (k === 'tools' ? mockMainCtx.tools : null),
      tools: {
        register(def) {
          assert.equal(def.definition, undefined)
          if (realAssertObj) realAssertObj(def.parameters, `${def.name}.parameters`)
          if (realAssertSup) {
            realAssertSup(def.parameters, `${def.name}.parameters`)
            realAssertSup(def.output.schema, `${def.name}.output.schema`)
          }
          mainTools.set(def.name, def)
          return () => mainTools.delete(def.name)
        },
      },
    }

    const hostManager = new SpaceHostManager({ registry })
    const orch = installMainOrchestratorTools({
      ctx: mockMainCtx,
      mainHome,
      registry,
      hostManager,
      secretVault: mainVault,
      config: { installAnchor: installInfo.installAnchor },
      collectMcpCatalog: () => ({ servers: [], tools: [] }),
      collectModels: async () => [],
      collectSkills: () => [],
    })

    try {
      const callMain = async (name, args) => {
        const id='session-vault-main-fixture'
        const res = await mainTools.get(name).execute(args,{agent:{session:{id,header:{id,origin:'user'}}}})
        return { ...res, parsed: res.data ? JSON.parse(res.data) : null }
      }

      // 2.1 唤起盲输弹窗，核验绝不回显明文
      const sec1 = await callMain('workspaces_secret_input', {
        action: 'prompt',
        label: '硅基流动 API Key',
        purpose: '为示例工作空间新增硅基流动提供商',
        envHint: 'SPACE_LLM_SILICONFLOW_API_KEY',
      })
      assert.equal(sec1.ok, true)
      assert.equal(sec1.parsed.canceled, false)
      assert.equal(sec1.text.includes(injectedSecret), false, 'workspaces_secret_input 绝不能返回密钥原文')
      const h1 = sec1.parsed.secretHandle
      const f1 = sec1.parsed.tempFilePath
      assert.equal(fs.existsSync(f1), true)

      // 2.2 通过 apiKeySecretHandle 新增空间专属提供商 -> 自动写空间私有密钥、自动加白名单、自动粉碎临时文件
      const upd = await callMain('workspaces_update', {
        spaceId: sp.id,
        saveCustomProvider: {
          id: 'siliconflow',
          displayName: '硅基流动',
          api: 'openai-completions',
          baseURL: 'https://api.siliconflow.cn/v1',
          apiKeySecretHandle: h1,
          models: [{ id: 'Qwen/Qwen3-32B', name: 'Qwen3-32B' }],
        },
      })
      assert.equal(upd.ok, true, upd.error)
      assert.equal(upd.text.includes(injectedSecret), false, 'workspaces_update 绝不能回显密钥')
      assert.equal(fs.existsSync(f1), false, '保存提供商后盲输临时文件必须自动粉碎')
      assert.ok(upd.parsed.space.models.allowed.includes('siliconflow/Qwen/Qwen3-32B'), '新增专属提供商模型应默认自动勾选入白名单')

      const spHome = resolveSpaceHome(mainHome, sp.id)
      const credProv = new WorkspaceCredentialsProvider(null, {
        mainPath: path.join(mainHome, '.credentials.yaml'),
        localPath: path.join(spHome, '.credentials.local.yaml'),
        watch: false,
        installAnchor: installInfo.installAnchor,
      })
      assert.equal((await credProv.resolve('SPACE_LLM_SILICONFLOW_API_KEY'))?.value, injectedSecret)
      credProv.dispose()
      assert.equal(fs.readFileSync(path.join(mainHome, '.credentials.yaml'), 'utf8').includes(injectedSecret), false, '主界面凭据 100% 零污染')

      // 2.3 通过 credentialSecretHandle 写入任意空间私有凭据并自动粉碎
      injectedSecret = 'fixture-webhook-value'
      const sec2 = await callMain('workspaces_secret_input', { action: 'prompt', label: '自定义 Webhook 密钥' })
      const setCred = await callMain('workspaces_app_settings', {
        action: 'set_space_credential',
        spaceId: sp.id,
        credentialKey: 'MY_CUSTOM_WEBHOOK_KEY',
        credentialSecretHandle: sec2.parsed.secretHandle,
      })
      assert.equal(setCred.ok, true, setCred.error)
      assert.equal(setCred.text.includes(injectedSecret), false)
      assert.equal(setCred.parsed.secretHandleShredded, true)
      assert.equal(fs.existsSync(sec2.parsed.tempFilePath), false)
      const credProv2 = new WorkspaceCredentialsProvider(null, {
        mainPath: path.join(mainHome, '.credentials.yaml'),
        localPath: path.join(spHome, '.credentials.local.yaml'),
        watch: false,
        installAnchor: installInfo.installAnchor,
      })
      assert.equal((await credProv2.resolve('MY_CUSTOM_WEBHOOK_KEY'))?.value, injectedSecret)
      credProv2.dispose()
    } finally {
      orch.dispose()
      mainVault.dispose()
    }
  })

  // ── 3. 空间内对话 workspace_secret_input + workspace_whitelist(custom_provider: discover/add/remove) ──
  await runCase('3. 空间内对话盲输密钥 + 拉取模型（保留句柄）+ 新增专属模型提供商（自动白名单+粉碎）+ 彻底删除', async () => {
    const spaceVaultDir = path.join(tmpRoot, 'vault-space')
    const spaceSecret = 'fixture-workspace-value'
    const spaceVault = createSecretVault({
      baseDir: spaceVaultDir,
      promptProvider: async ({ outputFilePath }) => {
        fs.writeFileSync(outputFilePath, spaceSecret, 'utf8')
        return { ok: true, canceled: false }
      },
    })

    const spHome = resolveSpaceHome(mainHome, sp.id)
    const spaceTools = new Map()
    const discoverCalls = []
    const mockSpaceCtx = {
      get: (k) => (k === 'tools' ? mockSpaceCtx.tools : (k === 'llm' ? mockSpaceCtx.llm : null)),
      tools: {
        register(def) {
          assert.equal(def.definition, undefined)
          if (realAssertObj) realAssertObj(def.parameters, `${def.name}.parameters`)
          if (realAssertSup) {
            realAssertSup(def.parameters, `${def.name}.parameters`)
            realAssertSup(def.output.schema, `${def.name}.output.schema`)
          }
          spaceTools.set(def.name, def)
          return () => spaceTools.delete(def.name)
        },
      },
      llm: {
        discoverModels: async (adapterId, opts) => {
          discoverCalls.push({ adapterId, ...opts })
          assert.equal(adapterId, 'llm-pi-ai')
          assert.equal(opts.apiKey, spaceSecret, 'discoverModels 应收到盲输句柄解析后的真实 API Key')
          return [
            { id: 'deepseek/deepseek-r1', name: 'DeepSeek R1', contextWindow: 163840, maxTokens: 16384 },
            { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', contextWindow: 200000, maxTokens: 8192 },
          ]
        },
      },
    }

    const policy = {
      spaceId: sp.id,
      spaceName: sp.name,
      mainHome,
      spaceHome: spHome,
      primaryDir: projDir,
      extraDirs: [],
      getSpaceRecord: () => registry.get(sp.id),
      updateSpaceRecord: (patch) => {
        const record = registry.update(sp.id, patch)
        return { record, needsReload: true, reloadReasons: ['models'] }
      },
    }

    const reg = installWorkspaceManagementTools({
      ctx: mockSpaceCtx,
      discoverProviderModels:async opts=>({source:'offline-fixture',models:await mockSpaceCtx.llm.discoverModels('llm-pi-ai',opts)}),
      policy,
      config: { mode: 'space', safeMode: false, installAnchor: installInfo.installAnchor },
      secretVault: spaceVault,
      onlineAssets: async () => ({ok:true,items:[]}),
      collectModels: async () => [],
      collectSkills: () => [],
      requestSpaceReload: async () => ({ ok: true }),
    })

    try {
      assert.equal(WORKSPACE_MANAGEMENT_TOOLS.length, 8)
      assert.ok(WORKSPACE_MANAGEMENT_TOOLS.includes('workspace_online_extensions'))
      for (const n of WORKSPACE_MANAGEMENT_TOOLS) {
        assert.ok(spaceTools.has(n), `空间应注册常驻管理工具 ${n}`)
      }

      const callSpace = async (name, args) => {
        const res = await spaceTools.get(name).execute(args, {})
        return { ...res, parsed: res.data ? JSON.parse(res.data) : null }
      }

      // 3.1 空间内唤起盲输
      const sRes = await callSpace('workspace_secret_input', {
        action: 'prompt',
        label: 'OpenRouter API Key',
        purpose: '在空间内添加 OpenRouter 专属提供商',
      })
      assert.equal(sRes.ok, true)
      assert.equal(sRes.text.includes(spaceSecret), false, 'workspace_secret_input 绝不能回显密钥')
      const handle = sRes.parsed.secretHandle
      const tempFile = sRes.parsed.tempFilePath
      assert.equal(fs.existsSync(tempFile), true)

      // 3.2 先 discover 拉取模型（默认不粉碎句柄，方便紧接着保存复用）
      const discRes = await callSpace('workspace_whitelist', {
        target: 'custom_provider',
        action: 'discover',
        provider: {
          id: 'openrouter-space',
          api: 'openai-completions',
          baseURL: 'https://openrouter.ai/api/v1',
          apiKeySecretHandle: handle,
        },
      })
      assert.equal(discRes.ok, true, discRes.error)
      assert.equal(discRes.parsed.source, 'offline-fixture')
      assert.equal(discRes.parsed.count, 2)
      assert.equal(discRes.parsed.secretHandleShredded, false, 'discover 默认应保留句柄给后续 add 消费')
      assert.equal(fs.existsSync(tempFile), true)
      assert.equal(discRes.text.includes(spaceSecret), false)

      // 3.3 使用同一句柄 add 保存空间专属提供商 -> 自动写私有密钥、自动勾选模型进白名单、自动粉碎临时文件
      const addRes = await callSpace('workspace_whitelist', {
        target: 'custom_provider',
        action: 'add',
        provider: {
          id: 'openrouter-space',
          displayName: 'OpenRouter 空间专属',
          api: 'openai-completions',
          baseURL: 'https://openrouter.ai/api/v1',
          apiKeySecretHandle: handle,
          models: discRes.parsed.models,
        },
      })
      assert.equal(addRes.ok, true, addRes.error)
      assert.equal(addRes.parsed.keyWritten, true)
      assert.equal(addRes.parsed.secretHandleShredded, true)
      assert.equal(fs.existsSync(tempFile), false, '保存专属提供商后盲输临时文件必须自动粉碎')
      assert.equal(addRes.text.includes(spaceSecret), false)
      assert.deepEqual(addRes.parsed.autoWhitelistedModels, [
        'openrouter-space/deepseek/deepseek-r1',
        'openrouter-space/anthropic/claude-sonnet-4',
      ])

      // 核验 cordis.patch.yml 与空间私有凭据都已落盘且主凭据 0 污染
      const spacePiAi = readSpacePiAiProviders(spHome, installInfo.installAnchor)
      assert.ok(spacePiAi.providers['openrouter-space'], '空间 cordis.patch.yml 应包含新增的专属提供商')
      const credCheck = new WorkspaceCredentialsProvider(null, {
        mainPath: path.join(mainHome, '.credentials.yaml'),
        localPath: path.join(spHome, '.credentials.local.yaml'),
        watch: false,
        installAnchor: installInfo.installAnchor,
      })
      assert.equal((await credCheck.resolve('SPACE_LLM_OPENROUTER_SPACE_API_KEY'))?.value, spaceSecret)
      credCheck.dispose()
      assert.equal(fs.readFileSync(path.join(mainHome, '.credentials.yaml'), 'utf8').includes(spaceSecret), false)

      // 3.4 删除该专属提供商 -> 清理 cordis.patch.yml、注册表白名单与空间私有密钥
      const rmRes = await callSpace('workspace_whitelist', {
        target: 'custom_provider',
        action: 'remove',
        providerId: 'openrouter-space',
      })
      assert.equal(rmRes.ok, true, rmRes.error)
      const afterPiAi = readSpacePiAiProviders(spHome, installInfo.installAnchor)
      assert.equal(afterPiAi.providers['openrouter-space'], undefined, '删除后 cordis.patch.yml 不应残留该提供商')
      const afterRec = registry.get(sp.id)
      assert.equal(afterRec.models.allowed.some((m) => m.startsWith('openrouter-space/')), false, '删除后白名单应同步清理')
      const credAfter = new WorkspaceCredentialsProvider(null, {
        mainPath: path.join(mainHome, '.credentials.yaml'),
        localPath: path.join(spHome, '.credentials.local.yaml'),
        watch: false,
        installAnchor: installInfo.installAnchor,
      })
      assert.equal(await credAfter.resolve('SPACE_LLM_OPENROUTER_SPACE_API_KEY'), undefined, '删除后空间私有密钥应同步清除')
      credAfter.dispose()
    } finally {
      reg.dispose()
      spaceVault.dispose()
    }
  })

  console.log(`\n🎉 盲输密钥保险箱与空间专属提供商测试结果：${passed}/${passed + failed} PASS`)
  if (failed > 0) process.exitCode = 1
} finally {
  safeRemoveDir(tmpRoot)
}
