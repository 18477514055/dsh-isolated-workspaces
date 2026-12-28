import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { WorkspaceRegistry } from '../lib/registry.js'
import { createResourceCenter } from '../lib/resource-center.js'
import { createCenterActions } from '../lib/center-actions.js'
import { createPoolInstaller } from '../lib/pool-installer.js'
import { generateSpaceProfile } from '../lib/generator.js'
import { getSecretSummary, getSecretValuesInternal } from '../lib/pool-secrets.js'
import { getOAuthStatus, startPoolOAuthLogin, createPoolOAuthRuntime, revokePoolOAuth } from '../lib/pool-oauth.js'
import { inspectPoolStoreHealth, versionDirOf } from '../lib/pool-store.js'
import { createFallbackPool } from '../lib/hall/services-pool.js'
import { runSpaceDoctor } from '../lib/space-doctor.js'
import { evaluateAccess } from '../lib/access-control.js'
import { PEER_EXTRA_SCHEMAS, peerExtraPlan } from '../lib/peer-policy.js'
import { createSecretVault } from '../lib/secret-vault.js'
import { resolveDshInstall, importCorePackage } from '../lib/paths.js'
import { captureSpacePoolBindings, replaySpacePoolBindings } from '../lib/creation.js'
import React from 'react'
import { act, create } from 'react-test-renderer'

function makeEnv() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pool-direct-')))
  const mainHome = path.join(root, 'main-home')
  const projectA = path.join(root, 'proj-a')
  const projectB = path.join(root, 'proj-b')
  const devDir = path.join(root, 'dev-assets')
  for (const d of [mainHome, path.join(mainHome, 'profiles', 'desktop'), projectA, projectB, devDir]) {
    fs.mkdirSync(d, { recursive: true })
  }
  fs.writeFileSync(path.join(mainHome, 'profiles', 'desktop', 'package.json'), JSON.stringify({
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
  }, null, 2))
  fs.writeFileSync(path.join(mainHome, 'profiles', 'desktop', 'cordis.patch.yml'), '[]\n')
  const registry = new WorkspaceRegistry({ mainHome })
  const wsNormal = registry.create({ name: 'Normal A', primaryDir: projectA, isolationMode: 'normal', instancePolicy: { outbound: 'collab', inbound: 'open' } })
  const wsIso = registry.create({ name: 'Isolated B', primaryDir: projectB, isolationMode: 'isolated', instancePolicy: { outbound: 'collab', inbound: 'open' } })
  const wsSelf = registry.create({ name: 'Self C', primaryDir: projectB, isolationMode: 'normal', instancePolicy: { outbound: 'self', inbound: 'open' } })
  const installAnchor = resolveDshInstall({}).installAnchor || null
  generateSpaceProfile({ mainHome, space: wsNormal, installAnchor })
  generateSpaceProfile({ mainHome, space: wsIso, installAnchor })
  const center = createResourceCenter({ registry, mainHome, installAnchor })
  const actions = createCenterActions({ registry, mainHome, installAnchor, center })
  const installer = createPoolInstaller({ registry, mainHome, installAnchor, center })
  return { root, mainHome, devDir, registry, wsNormal, wsIso, wsSelf, installAnchor, center, actions, installer }
}

function writeSamplePlugin(dir, name = 'dsh-pool-sample-plugin', version = '1.0.0', extraBody = '') {
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name,
    version,
    type: 'module',
    main: './lib/index.js',
    exports: { '.': './lib/index.js' },
    description: 'Pool direct sample plugin',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }, null, 2))
  fs.writeFileSync(path.join(dir, 'lib', 'index.js'), `export const name = '${name}'\nexport function apply() {}\n${extraBody}\n`)
  fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), `- insert:\n    - id: ${name}\n      name: ${name}\n`)
}

test('1. Direct pool install of all 6 resource kinds with 0 bindings, always-public, and lineage conflict refusal', async () => {
  const env = makeEnv()
  try {
    // 1a. MCP via form (always public, 0 bindings, isolated cwd)
    const mcpRes = await env.installer.defineMcp({
      name: 'pool-demo-mcp',
      version: '1.0.0',
      description: 'Standalone pool MCP',
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', 'console.log("ok")'],
    })
    assert.equal(mcpRes.ok, true)
    const mcpRow = env.center.get('pool:mcp:pool-demo-mcp', { human: true })
    assert.equal(mcpRow.sourceId, 'pool')
    assert.equal(mcpRow.visibility, 'public')
    assert.equal(mcpRow.managedBy, 'pool-install')
    assert.deepEqual(mcpRow.bindings, [])
    // Always public (C3): refusing private visibility on pool-install entries
    const privAttempt = env.center.apply({ action: 'visibility', id: 'pool:mcp:pool-demo-mcp', visibility: 'private' })
    assert.equal(privAttempt.ok, false)
    assert.equal(privAttempt.code, 'forbidden')

    // 1b. Same-origin update succeeds; same-name different-origin (LINEAGE_CONFLICT) refused
    const mcpUpgrade = await env.installer.defineMcp({
      name: 'pool-demo-mcp',
      version: '1.1.0',
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', 'console.log("ok")'],
    })
    assert.equal(mcpUpgrade.ok, true)
    assert.equal(env.center.get('pool:mcp:pool-demo-mcp', { human: true }).version, '1.1.0')

    await assert.rejects(
      () => env.installer.defineMcp({
        name: 'pool-demo-mcp',
        version: '2.0.0',
        transport: 'streamable-http',
        url: 'https://different.example.com/mcp',
      }),
      err => Boolean(err.code === 'LINEAGE_CONFLICT' && err.extra?.existing?.summary && err.extra?.incoming?.summary),
    )

    // Rollback restores 1.0.0
    const rb = env.installer.rollback({ id: 'pool:mcp:pool-demo-mcp' })
    assert.equal(rb.ok, true)
    assert.equal(env.center.get('pool:mcp:pool-demo-mcp', { human: true }).version, '1.0.0')

    // 1c. Skill, JS tool, Preset, Prompt directly into pool (0 workspaces required)
    const skillRes = await env.installer.importLocal({
      kind: 'skill',
      paste: '---\nname: pool-direct-skill\ndescription: A standalone pool skill\n---\n# Pool Direct Skill\nBody text.',
    })
    assert.equal(skillRes.ok, true)
    assert.equal(env.center.get('pool:skill:pool-direct-skill', { human: true }).bindings.length, 0)

    const toolRes = await env.installer.importLocal({
      kind: 'tool',
      name: 'spacejs_pool_ping',
      paste: 'export const name = "spacejs_pool_ping"; export async function execute() { return { ok: true }; }\n',
    })
    assert.equal(toolRes.ok, true)

    const presetRes = await env.installer.importLocal({
      kind: 'preset',
      name: 'pool-writer',
      paste: 'name: pool-writer\nsystemPrompt: You are a focused writer.\n',
    })
    assert.equal(presetRes.ok, true)

    const promptRes = env.installer.definePrompt({
      name: 'pool-review-prompt',
      text: 'Review the diff carefully for edge cases.',
    })
    assert.equal(promptRes.ok, true)
    const promptDiff = env.installer.definePrompt({
      name: 'pool-review-prompt',
      text: 'Review the diff carefully for security and edge cases.',
      previewDiffOnly: true,
    })
    assert.equal(promptDiff.changed, true)
    assert.ok(promptDiff.diffToken)
    const replace = {name:'pool-review-prompt',text:'Review the diff carefully for security and edge cases.', confirmed:true, diffToken:promptDiff.diffToken}
    assert.equal(env.installer.definePrompt(replace).ok,true)

    // 1d. Redacted manifest export never leaks secrets
    const manifestRes = env.installer.exportManifest()
    assert.equal(manifestRes.ok, true)
    assert.equal(manifestRes.manifest.redacted, true)
    assert.ok(manifestRes.manifest.items.some(it => it.kind === 'prompt' && it.name === 'pool-review-prompt'))
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true })
  }
})

test('2. Pool plugin shared link, isolated physical copy, fail-closed on tamper, devLink, and real 0.3.0-rc.5 boot validation', async () => {
  const env = makeEnv()
  try {
    const plugSrc = path.join(env.devDir, 'sample-plugin')
    writeSamplePlugin(plugSrc, 'dsh-pool-sample-plugin', '1.0.0')

    // Local copy install into pool
    const imp = await env.installer.importLocal({ kind: 'plugin', mode: 'copy', localPath: plugSrc })
    assert.equal(imp.ok, true)
    const poolId = 'pool:plugin:dsh-pool-sample-plugin'

    // Main app refused (Q6: D12/D14 boundary)
    const mainBind = await env.actions.run({ action: 'bind', id: poolId, targetId: 'main', mode: 'shared', confirmed: true }, { id: 'main', human: true, hall: true })
    assert.equal(mainBind.ok, false)

    // Normal space shared bind -> dshPoolPlugins junction
    const normBind = await env.actions.run({ action: 'bind', id: poolId, targetId: env.wsNormal.id, mode: 'shared', confirmed: true }, { id: 'main', human: true, hall: true })
    assert.equal(normBind.ok, true)
    assert.equal(normBind.actualMode, 'pool-plugin-shared-link')
    const normProfile = path.join(env.mainHome, 'workspaces', env.wsNormal.id, 'profiles', 'web')
    const normPkg = JSON.parse(fs.readFileSync(path.join(normProfile, 'package.json'), 'utf8'))
    assert.ok(normPkg.dshPoolPlugins['dsh-pool-sample-plugin'])
    assert.ok(fs.lstatSync(path.join(normProfile, 'node_modules', 'dsh-pool-sample-plugin')).isSymbolicLink())

    // Verify real DSH 0.3.0-rc.5 dsh-app-boot can read the cross-directory junctioned plugin manifest!
    if (env.installAnchor) {
      const boot = await importCorePackage(env.installAnchor, '@deepseek-ai/dsh-app-boot')
      const resolvedLink = fs.realpathSync.native(path.join(normProfile, 'node_modules', 'dsh-pool-sample-plugin'))
      const manifest = boot.readProfileManifest('dsh', resolvedLink)
      assert.ok(manifest)
    }

    // Isolated space bind -> physical independent copy (decoupled from pool)
    const isoBind = await env.actions.run({ action: 'bind', id: poolId, targetId: env.wsIso.id, mode: 'independent', confirmed: true }, { id: 'main', human: true, hall: true })
    assert.equal(isoBind.ok, true)
    assert.equal(isoBind.actualMode, 'pool-plugin-independent-copy')
    const isoProfile = path.join(env.mainHome, 'workspaces', env.wsIso.id, 'profiles', 'web')
    const isoPkg = JSON.parse(fs.readFileSync(path.join(isoProfile, 'package.json'), 'utf8'))
    assert.ok(isoPkg.dshOnlinePlugins['dsh-pool-sample-plugin']?.copiedFromPool === poolId)
    assert.equal(isoPkg.dshPoolPlugins, undefined)

    // Fail-closed test (B3): tamper with the pool plugin file -> normal space generateSpaceProfile throws POOL_PLUGIN_CORRUPT
    const vDir = versionDirOf(env.mainHome, imp.versionId)
    const indexJs = path.join(vDir, 'node_modules', 'dsh-pool-sample-plugin', 'lib', 'index.js')
    const origContent = fs.readFileSync(indexJs, 'utf8')
    fs.writeFileSync(indexJs, origContent + '\n// tampered\n')
    assert.throws(
      () => generateSpaceProfile({ mainHome: env.mainHome, space: env.wsNormal, installAnchor: env.installAnchor }),
      err => err.code === 'POOL_PLUGIN_CORRUPT',
    )
    // Doctor detects the tampered pool version
    const docReport = await runSpaceDoctor({ mainHome: env.mainHome, registry: env.registry, installAnchor: env.installAnchor, persist: false })
    assert.equal(docReport.poolDiagnostics.ok, false)
    assert.ok(docReport.poolDiagnostics.issues.some(i => i.code === 'pool_version_corrupt'))

    // Restore original content -> generateSpaceProfile succeeds again
    fs.writeFileSync(indexJs, origContent)
    generateSpaceProfile({ mainHome: env.mainHome, space: env.wsNormal, installAnchor: env.installAnchor })

    // Space deletion auto-purges pool bindings (B5: no ghost bindings locking removal)
    await env.actions.run({ action: 'unbind', id: poolId, targetId: env.wsIso.id, confirmed: true }, { id: 'main', human: true, hall: true })
    env.registry.remove(env.wsNormal.id)
    // Wait briefly for async purge or apply directly
    await new Promise(r => setTimeout(r, 80))
    const rmPool = env.installer.remove({ id: poolId })
    assert.equal(rmPool.ok, true)

    // devLink mode test + forbidden path check
    const devPlugDir = path.join(env.devDir, 'devlink-plugin')
    writeSamplePlugin(devPlugDir, 'dsh-devlink-demo', '0.1.0')
    const devImp = await env.installer.importLocal({ kind: 'plugin', mode: 'devLink', localPath: devPlugDir })
    assert.equal(devImp.ok, true)
    assert.equal(env.center.get('pool:plugin:dsh-devlink-demo', { human: true }).devLink, true)
    // Redacted manifest skips devLink
    const man = env.installer.exportManifest()
    assert.ok(man.manifest.skipped.some(s => s.name === 'dsh-devlink-demo' && s.reason === 'dev-link'))

    await assert.rejects(
      () => env.installer.importLocal({ kind: 'plugin', mode: 'devLink', localPath: path.join(env.mainHome, 'profiles', 'desktop') }),
      err => err.code === 'FORBIDDEN_PATH',
    )
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true })
  }
})

test('3. Pool MCP 0600 secrets (blind secretHandle, forbidden env, literal ${}, isolated cwd) & zero-secret independent copy', async () => {
  const env = makeEnv()
  try {
    await env.installer.defineMcp({
      name: 'secret-mcp',
      version: '1.0.0',
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', 'console.log("ok")'],
    })
    const id = 'pool:mcp:secret-mcp'

    // Forbidden env keys rejected
    assert.throws(
      () => env.installer.setMcpSecrets({ id, env: { NODE_OPTIONS: '--inspect' } }),
      err => err.code === 'forbidden-key',
    )
    assert.throws(
      () => env.installer.setMcpSecrets({ id, env: { DSH_HOME: 'C:\\evil' } }),
      err => err.code === 'forbidden-key',
    )

    // AI cannot pass plaintext
    assert.throws(
      () => env.installer.setMcpSecrets({ id, env: { API_TOKEN: 'plain-bad' } }, { fromAi: true }),
      err => err.code === 'FORBIDDEN_PLAINTEXT',
    )

    // AI passes blind secretHandle from secret-vault -> succeeds & shreds temp file
    const vault = createSecretVault({
      baseDir: path.join(env.root, 'vault'),
      promptProvider: async ({ outputFilePath }) => {
        fs.writeFileSync(outputFilePath, 'p@ss${literal}word', 'utf8')
        return { ok: true, canceled: false }
      },
    })
    const prompted = await vault.promptSecret({ label: 'API_TOKEN' })
    assert.equal(prompted.canceled, false)
    assert.ok(fs.existsSync(prompted.tempFilePath))
    const saved = env.installer.setMcpSecrets(
      { id, envSecretHandles: { API_TOKEN: prompted.secretHandle } },
      { fromAi: true, secretVault: vault },
    )
    assert.equal(saved.ok, true)
    assert.deepEqual(saved.summary.envKeys, ['API_TOKEN'])
    assert.equal(fs.existsSync(prompted.tempFilePath), false, 'Temp secret file must be shredded immediately after consumption')
    vault.dispose()

    // Public catalog never exposes secret values
    const pub = env.center.get(id, { human: true })
    assert.equal(JSON.stringify(pub).includes('p@ss${literal}word'), false)
    assert.deepEqual(pub.secretSummary.envKeys, ['API_TOKEN'])

    // Host-internal mcpConfig merges secrets + assigns isolated runtime cwd
    const internalCfg = env.center.internal.mcpConfig({ id, sourceId: 'pool', name: 'secret-mcp' })
    assert.equal(internalCfg.ok, true)
    assert.equal(internalCfg.config.env.API_TOKEN, 'p@ss${literal}word')
    assert.ok(internalCfg.config.cwd.includes(path.join('resource-pool', 'runtime', 'secret-mcp')))

    // services-pool unsupported() does NOT reject literal `${` in pool secrets as HOST_REQUIRED
    const pool = createFallbackPool({ installAnchor: env.installAnchor, mainHome: env.mainHome, load: async () => { throw new Error('SDK_UNAVAILABLE') } })
    const acquired = pool.acquire({ sourceId: 'pool', server: 'secret-mcp', config: internalCfg.config, mainDisabled: false }, env.wsNormal.id)
    assert.notEqual(acquired.code, 'HOST_REQUIRED')
    await pool.dispose()

    // Independent copy strips secrets/cwd cleanly (never copied to target space!)
    const indBind = await env.actions.run({ action: 'bind', id, targetId: env.wsNormal.id, mode: 'independent', confirmed: true }, { id: 'main', human: true, hall: true })
    assert.equal(indBind.ok, true)
    const spacePatch = fs.readFileSync(path.join(env.mainHome, 'workspaces', env.wsNormal.id, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    assert.equal(spacePatch.includes('p@ss${literal}word'), false)
    assert.equal(spacePatch.includes('API_TOKEN'), false)

    // mcpServers JSON snippet parser strips env/headers
    const parsed = env.installer.parseMcpServersSnippet(JSON.stringify({
      mcpServers: {
        demo: { command: 'uvx', args: ['mcp-demo'], env: { SECRET_KEY: 'top-secret' } },
      },
    }))
    assert.equal(parsed.length, 1)
    assert.deepEqual(parsed[0].detectedEnvKeys, ['SECRET_KEY'])
    assert.equal(parsed[0].config.env, undefined)
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true })
  }
})

test('4. Pool-hosted Interactive OAuth MCP: loopback callback, 0600 storage, refresh, and revoke', async () => {
  const env = makeEnv()
  // Minimal mock OAuth SDK matching @modelcontextprotocol/client contract
  let refreshCount = 0
  const mockSdk = {
    extractWWWAuthenticateParams: () => ({}),
    validateAuthorizationResponseIssuer: () => true,
    async auth(provider, opts) {
      if (!opts.authorizationCode) {
        await provider.saveCodeVerifier('verifier-123')
        await provider.saveClientInformation({ client_id: 'dcr-client-1' })
        await provider.saveDiscoveryState({ authorizationServerMetadata: { issuer: 'https://oauth.example.test' } })
        const st = provider.state()
        await provider.redirectToAuthorization(`${provider.redirectUrl}?code=auth-code-xyz&state=${encodeURIComponent(st)}`)
        return 'REDIRECT'
      }
      assert.equal(opts.authorizationCode, 'auth-code-xyz')
      await provider.saveTokens({ access_token: 'tok-initial', refresh_token: 'ref-1', token_type: 'Bearer', expires_in: 1 })
      return 'AUTHORIZED'
    },
    async refreshAuthorization(issuer, opts) {
      refreshCount++
      assert.equal(issuer, 'https://oauth.example.test')
      assert.equal(opts.refreshToken, 'ref-1')
      return { access_token: 'tok-refreshed', refresh_token: 'ref-2', token_type: 'Bearer', expires_in: 3600 }
    },
  }
  try {
    const def = await env.installer.defineMcp({
      name: 'oauth-mcp',
      version: '1.0.0',
      transport: 'streamable-http',
      url: 'https://mcp.example.test/sse',
      oauth: { enabled: true, scope: 'read' },
    })
    assert.equal(def.ok, true)
    assert.equal(def.oauthRequired, true)
    const id = 'pool:mcp:oauth-mcp'
    assert.equal(getOAuthStatus(env.mainHome, id, { enabled: true }).status, 'missing')

    // Simulate browser completing redirect to our real loopback HTTP callback server
    const login = await startPoolOAuthLogin({
      mainHome: env.mainHome,
      entryId: id,
      serverUrl: 'https://mcp.example.test/sse',
      oauthConfig: { enabled: true, scope: 'read' },
      loadSdk: async () => mockSdk,
      openBrowser: async url => {
        const res = await fetch(url)
        assert.equal(res.status, 200)
      },
    })
    assert.equal(login.ok, true)
    assert.equal(login.authorized, true)

    // Public row never contains tokens
    const pub = env.center.get(id, { human: true })
    assert.equal(JSON.stringify(pub).includes('tok-initial'), false)
    assert.equal(pub.oauthStatus.authorized, true)

    // Runtime provider detects near-expiry (expires_in: 1s < 60s buffer) and refreshes automatically
    const rt = createPoolOAuthRuntime({
      mainHome: env.mainHome,
      entryId: id,
      serverUrl: 'https://mcp.example.test/sse',
      oauthConfig: { enabled: true, scope: 'read' },
      loadSdk: async () => mockSdk,
    })
    const tokens = await rt.authProvider.tokens()
    assert.equal(tokens.access_token, 'tok-refreshed')
    assert.equal(refreshCount, 1)

    // Revoke wipes grant
    const rev = revokePoolOAuth(env.mainHome, id)
    assert.equal(rev.changed, true)
    assert.equal(getOAuthStatus(env.mainHome, id, { enabled: true }).status, 'missing')
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true })
  }
})

test('5. AI tool workspaces_pool_install access control (collab+ normal & isolated allowed, self/delegated denied) & JSON Schema', () => {
  const env = makeEnv()
  try {
    // Normal collab allowed
    assert.equal(evaluateAccess({ registry: env.registry, mainHome: env.mainHome, sourceId: env.wsNormal.id, sessionId: 's1', tool: 'workspaces_pool_install', args: { action: 'define_prompt', name: 'p1', text: 'hello' } }).allow, true)
    // Isolated collab allowed (C3)
    assert.equal(evaluateAccess({ registry: env.registry, mainHome: env.mainHome, sourceId: env.wsIso.id, sessionId: 's2', tool: 'workspaces_pool_install', args: { action: 'define_prompt', name: 'p1', text: 'hello' } }).allow, true)
    // Self tier read allowed, write denied
    assert.equal(evaluateAccess({ registry: env.registry, mainHome: env.mainHome, sourceId: env.wsSelf.id, sessionId: 's3', tool: 'workspaces_pool_install', args: { action: 'list' } }).allow, true)
    assert.equal(evaluateAccess({ registry: env.registry, mainHome: env.mainHome, sourceId: env.wsSelf.id, sessionId: 's3', tool: 'workspaces_pool_install', args: { action: 'define_prompt', name: 'p1', text: 'hello' } }).code, 'OUTBOUND_TIER')

    // peerExtraPlan rejects plaintext secrets
    assert.throws(
      () => peerExtraPlan('workspaces_pool_install', { action: 'set_mcp_secrets', id: 'pool:mcp:x', env: { K: 'V' } }, env.wsNormal.id),
      /Unsupported peer operation/,
    )
    const okPlan = peerExtraPlan('workspaces_pool_install', { action: 'set_mcp_secrets', id: 'pool:mcp:x', envSecretHandles: { K: 'sec_0123456789abcdef' } }, env.wsNormal.id)
    assert.equal(okPlan.write, true)
    assert.ok(PEER_EXTRA_SCHEMAS.workspaces_pool_install.required.includes('action'))
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true })
  }
})

test('6. Template poolBindings capture & replay (skips deleted pool entries gracefully, never copies secrets)', async () => {
  const env = makeEnv()
  try {
    await env.installer.definePrompt({ name: 'tpl-shared-prompt', text: 'Always cite file paths.' })
    await env.installer.definePrompt({ name: 'tpl-deleted-prompt', text: 'Will be deleted later.' })
    await env.actions.run({ action: 'bind', id: 'pool:prompt:tpl-shared-prompt', targetId: env.wsNormal.id, mode: 'shared', confirmed: true }, { id: 'main', human: true, hall: true })
    await env.actions.run({ action: 'bind', id: 'pool:prompt:tpl-deleted-prompt', targetId: env.wsNormal.id, mode: 'shared', confirmed: true }, { id: 'main', human: true, hall: true })

    const captured = captureSpacePoolBindings(env.mainHome, env.wsNormal.id)
    assert.equal(captured.length, 2)
    const tpl = env.registry.saveTemplate('pool-tpl', { ...env.wsNormal, poolBindings: captured })
    assert.equal(tpl.poolBindings.length, 2)

    // Unbind & remove one of the pool entries before creating a new space from template
    await env.actions.run({ action: 'unbind', id: 'pool:prompt:tpl-deleted-prompt', targetId: env.wsNormal.id, confirmed: true }, { id: 'main', human: true, hall: true })
    env.installer.remove({ id: 'pool:prompt:tpl-deleted-prompt' })

    const wsClone = env.registry.create({ name: 'From Pool Tpl', primaryDir: env.wsNormal.primaryDir, isolationMode: 'normal', templateRef: 'pool-tpl' })
    generateSpaceProfile({ mainHome: env.mainHome, space: wsClone, installAnchor: env.installAnchor })
    const replay = await replaySpacePoolBindings({ registry: env.registry, mainHome: env.mainHome, space: wsClone, input: { templateRef: 'pool-tpl' }, installAnchor: env.installAnchor })
    assert.equal(replay.applied.length, 1)
    assert.equal(replay.applied[0].id, 'pool:prompt:tpl-shared-prompt')
    assert.equal(replay.skipped.length, 1)
    assert.equal(replay.skipped[0].reason, 'missing_from_pool')
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true })
  }
})

test('7. Hall ResourceCenterPanel pool direct-install UI (4 tabs, lineage conflict banner, secrets/OAuth drawer, EN no-Han)', async () => {
  const client=fs.readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
  const fragSrc=client.slice(client.indexOf('function ResourceCenterPanel(props)'),client.indexOf('/* Legacy explicit shared-plugin migration panel'))
  const h = React.createElement
  const HAN = /\p{Script=Han}/u
  let lang = 'zh'
  const Panel = new Function('React', 'h', 'roleText', fragSrc + '\nreturn ResourceCenterPanel;')(React, h, (zh, en) => (lang === 'en' ? en : zh))

  const calls = []
  const poolRow = {
    id: 'pool:mcp:oauth-demo', kind: 'mcp', name: 'oauth-demo', version: '1.0.0',
    sourceId: 'pool', visibility: 'public', enabled: true, status: 'available',
    modes: ['shared', 'independent'], bindings: [], managedBy: 'pool-install',
    mcpControl:{canStop:true,canDelete:true,sourceId:'pool',originId:'pool:mcp:oauth-demo',revision:'r1'},
    lineage: { kind: 'http', label: 'HTTP:https://mcp.example.test/sse' },
    secretSummary: { envKeys: ['TOKEN'], headerKeys: [], hasOAuthClientSecret: false },
    oauthStatus: { enabled: true, status: 'missing', authorized: false },
  }
  async function request(route, body) {
    calls.push({ route, body })
    if (route === '/resource-center' && !body) {
      return { ok: true, rows: [poolRow], spaces: [{ id: 'ws-1', name: 'Work' }], connectors: [] }
    }
    if (route === '/pool-install' && body?.action === 'define_mcp') {
      return {
        ok: false, code: 'LINEAGE_CONFLICT', error: '同名异物冲突 / Lineage conflict',
        existing: { summary: 'stdio:node demo.js' }, incoming: { summary: 'HTTP:https://other.test/mcp' },
      }
    }
    if (route === '/pool-install' && body?.action === 'set_mcp_secrets') {
      return { ok: true, summary: { envKeys: ['TOKEN', 'EXTRA'], headerKeys: [], hasOAuthClientSecret: false } }
    }
    if (route === '/pool-install' && body?.action === 'export_manifest') {
      return { ok: true, manifest: { schema: 1, redacted: true, items: [], skipped: [] } }
    }
    return { ok: true }
  }

  let view
  await act(async () => { view = create(h(Panel, { request, spaceId: '', spaces: [{ id: 'ws-1', name: 'Work' }] })) })
  // Pool-managed row hides "Make private" button and shows Secrets/OAuth toggle
  const allBtns = () => view.root.findAllByType('button')
  assert.equal(view.root.findByProps({'data-rc-root':true}).props['data-view'],'pool')
  assert.match(view.root.findByProps({'data-rc-action':'remove-all'}).children.join(''),/卸载池内安装/)
  assert.equal(allBtns().some(b => b.props['data-rc-action'] === 'visibility'), false, 'pool-install row must not show Make private button')

  // Open direct-install panel
  const openBtn = allBtns().find(b => b.props['data-rc-action'] === 'open-pool-install')
  assert.ok(openBtn)
  await act(async () => { openBtn.props.onClick() })
  assert.ok(view.root.findByProps({ 'data-rc-pool-install': true }))
  assert.deepEqual(allBtns().map(b=>b.props['data-rc-pool-tab']).filter(Boolean),['online','local','manual','manifest'])

  // Switch to manual tab, trigger LINEAGE_CONFLICT comparison card
  const manualTab = allBtns().find(b => b.props['data-rc-pool-tab'] === 'manual')
  assert.ok(manualTab)
  await act(async () => { manualTab.props.onClick() })
  const nameInput = view.root.findByProps({ 'data-rc-pool-manual': 'name' })
  await act(async () => { nameInput.props.onChange({ target: { value: 'oauth-demo' } }) })
  const submitBtn = allBtns().find(b => b.props['data-rc-action'] === 'pool-define-submit')
  assert.ok(submitBtn)
  await act(async () => { await submitBtn.props.onClick() })
  assert.ok(view.root.findByProps({ 'data-rc-lineage-conflict': true }))

  // Switch to manifest tab and export redacted manifest
  const manTab = allBtns().find(b => b.props['data-rc-pool-tab'] === 'manifest')
  assert.ok(manTab)
  await act(async () => { manTab.props.onClick() })
  const expBtn = allBtns().find(b => b.props['data-rc-action'] === 'pool-export-manifest')
  assert.ok(expBtn)
  await act(async () => { await expBtn.props.onClick() })
  assert.ok(calls.some(c => c.route === '/pool-install' && c.body?.action === 'export_manifest'))

  // Open per-row Secrets/OAuth drawer
  const secBtn = allBtns().find(b => b.props['data-rc-action'] === 'open-pool-secrets')
  assert.ok(secBtn)
  await act(async () => { secBtn.props.onClick() })
  assert.ok(view.root.findByProps({ 'data-rc-pool-secrets': poolRow.id }))
  await act(async () => { view.unmount() })

  // Verify English render has zero Han characters in the direct-install panel
  lang = 'en'
  await act(async () => { view = create(h(Panel, { request, spaceId: '', spaces: [{ id: 'ws-1', name: 'Work' }] })) })
  const openBtnEn = view.root.findAllByType('button').find(b => b.props['data-rc-action'] === 'open-pool-install')
  await act(async () => { openBtnEn.props.onClick() })
  assert.ok(view.root.findByProps({ 'data-rc-pool-install': true }))
  const visibleText=n=>typeof n==='string'?n:n.children.map(visibleText).join(' ')
  assert.equal(HAN.test(visibleText(view.root.findByProps({'data-rc-pool-install':true}))),false,'English installer must contain zero Han characters')
  const remove=view.root.findByProps({'data-rc-action':'remove-all'})
  assert.match(visibleText(remove),/uninstall pool copy, configuration and local authorization/)
  assert.equal(remove.props.disabled,false)
  await act(async () => { view.unmount() })
})
