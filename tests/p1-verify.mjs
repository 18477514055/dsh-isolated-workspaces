/**
 * P1 内核底座端到端实测验证脚本。
 *
 * 严格隔离：全部临时目录位于 os.tmpdir() 下专属沙箱目录，绝不触碰 ~/.dsh，测完自动停进程并清理。
 * 运行方式：
 *   $env:ELECTRON_RUN_AS_NODE="1"
 *   & "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe" --expose-internals tests/p1-verify.mjs
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { WorkspaceCredentialsProvider } from '../lib/credentials-ro.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { generateSpaceProfile, rollbackLastProfileSnapshot } from '../lib/generator.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { resolveDshInstall, resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { MultiRootSandboxProvider } from '../lib/sandbox-provider.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const install = resolveDshInstall()
assert.ok(install.executablePath, '必须找到 DeepSeek Harness.exe')
assert.ok(install.installAnchor, '必须找到 app.asar/dsh/package.json')
assert.ok(install.dshBinPath, '必须找到 @deepseek-ai/dsh/lib/bin.js')

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-p1-verify-'))
const mainHome = path.join(rootTmp, 'main-home')
const dirA = path.join(rootTmp, 'proj-main')
const dirB = path.join(rootTmp, 'proj-extra')
const dirOutside = path.join(rootTmp, 'dir-outside')

fs.mkdirSync(path.join(mainHome, 'profiles', 'desktop'), { recursive: true })
fs.mkdirSync(dirA, { recursive: true })
fs.mkdirSync(dirB, { recursive: true })
fs.mkdirSync(dirOutside, { recursive: true })

// 在主项目目录放一个模拟代码文件与台账标志，验证删空间绝不触碰
fs.writeFileSync(path.join(dirA, 'README.md'), '# 主项目源码\n', 'utf8')
fs.writeFileSync(path.join(dirA, '.dsh-ledger.json'), '{"version":3,"active":"LEDGER.md"}\n', 'utf8')

// 预置主 home 的 .credentials.yaml
const mainCredPath = path.join(mainHome, '.credentials.yaml')
const initialMainCredContent = [
  'version: 1',
  'refs:',
  '  DEEPSEEK_API_KEY: "fixture-main-value"',
  'records:',
  '  deepseek-account/session:',
  '    kind: grant',
  '    payload:',
  '      token: "acct-token-demo"',
  '',
].join('\n')
fs.writeFileSync(mainCredPath, initialMainCredContent, 'utf8')

// 预置主 profile package.json（含假插件供白名单与安全模式测试）
fs.writeFileSync(
  path.join(mainHome, 'profiles', 'desktop', 'package.json'),
  JSON.stringify({
    name: 'mock-desktop-profile',
    dependencies: {
      'dsh-mcp-connector': '1.0.0',
    },
    dsh: {
      profile: {
        bundles: [
          '@deepseek-ai/dsh-base',
          '@deepseek-ai/dsh-web-app',
          '@deepseek-ai/dsh-desktop-host',
          'dsh-mcp-connector',
        ],
      },
    },
  }, null, 2),
  'utf8',
)

let hostManager = null
let sandboxProvider = null

try {
  console.log('=== [1/5] 测试空间注册表（CRUD / 同目录多空间 / 脱敏模板 / 目录自愈 / 软删） ===')
  const registry = new WorkspaceRegistry({ mainHome })
  const s1 = registry.create({
    id: 'ws-alpha',
    name: '空间 Alpha',
    primaryDir: dirA,
    extraDirs: [dirB],
    plugins: ['dsh-mcp-connector'], // 显式勾选：普通模式保留，安全模式移除
    allowedGroups: ['mcp:context7'],
    models: {
      allowed: ['deepseek-official/deepseek-flash'],
      defaultModel: 'deepseek-official/deepseek-flash',
    },
    env: {
      CUSTOM_FOO: 'bar',
      SUPER_API_KEY: 'must-be-stripped',
    },
  })
  assert.equal(s1.id, 'ws-alpha')
  assert.equal(s1.extraDirs.length, 1)

  // 同主目录建第二个空间（独立台账子目录）
  const s2 = registry.create({
    id: 'ws-beta',
    name: '空间 Beta（同主目录独立台账）',
    primaryDir: dirA,
    extraDirs: [],
    ledger: { mode: 'isolated-subdir', protocol: 'v4' },
  })
  assert.equal(s2.ledger.mode, 'isolated-subdir')
  assert.ok(s2.ledger.customMemoryRoot && s2.ledger.customMemoryRoot.includes('ws-beta'))

  // 克隆 + 脱敏导出模板
  assert.throws(()=>registry.clone('ws-alpha',{name:'Missing directory'}),/目录/)
  const cloned = registry.clone('ws-alpha', { name: 'Alpha 克隆体',primaryDir:dirB })
  assert.deepEqual(cloned.extraDirs,[])
  assert.notEqual(cloned.id, s1.id)
  const tpl = registry.exportTemplate('ws-alpha')
  assert.deepEqual(tpl.env, {})
  assert.ok(tpl.strippedEnvCount >= 2)
  assert.doesNotMatch(JSON.stringify(tpl),/CUSTOM_FOO|SUPER_API_KEY|ws-alpha/)

  // 归档/解档 + 软删克隆体（确认主目录代码和台账毫发无损）
  registry.setArchived(cloned.id, true)
  assert.equal(registry.get(cloned.id).archived, true)
  const delRes = registry.remove(cloned.id)
  assert.equal(delRes.ok, true)
  assert.ok(fs.existsSync(path.join(dirA, 'README.md')))
  assert.ok(fs.existsSync(path.join(dirA, '.dsh-ledger.json')))
  console.log('✓ [1/5] 注册表测试全部通过')

  console.log('=== [2/5] 测试配置生成器（幂等保留手改 / 快照回滚 / 安全模式 / 连接器） ===')
  const gen1 = generateSpaceProfile({ space: s1, mainHome, installAnchor: install.installAnchor })
  assert.ok(gen1.bundles.includes('dsh-mcp-connector'), '应保留已选连接器')
  assert.ok(!gen1.bundles.includes('@deepseek-ai/dsh-desktop-host'), '必须剔除 desktop-host')
  assert.ok(gen1.bundles.includes('dsh-isolated-workspaces'), '必须包含 dsh-isolated-workspaces')

  const patchPath = path.join(gen1.profileDir, 'cordis.patch.yml')
  const userCustomComment = '# USER_HAND_EDITED_MARKER_OK\n'
  fs.appendFileSync(patchPath, `\n${userCustomComment}`, 'utf8')

  // 二次生成应保留用户标记并产生快照
  const gen2 = generateSpaceProfile({ space: s1, mainHome, safeMode: true, installAnchor: install.installAnchor })
  assert.ok(gen2.snapshotDir && fs.existsSync(gen2.snapshotDir), '二次生成应创建快照')
  assert.ok(!gen2.bundles.includes('dsh-mcp-connector'))
  const patchAfter = fs.readFileSync(patchPath, 'utf8')
  assert.ok(patchAfter.includes('USER_HAND_EDITED_MARKER_OK'), '必须保留托管块外的用户手改内容')
  assert.ok(patchAfter.includes('safeMode: true'), '安全模式标记应写入')

  // 回滚到上一份快照（恢复为 safeMode: false）
  const rb = rollbackLastProfileSnapshot(mainHome, 'ws-alpha')
  assert.equal(rb.ok, true)
  assert.ok(fs.readFileSync(patchPath, 'utf8').includes('safeMode: false'), '回滚后应恢复 safeMode: false')
  console.log('✓ [2/5] 配置生成器与快照回滚测试全部通过')

  console.log('=== [3/5] 测试双层只读凭据代理（主 home 只读 + 局部 Web 鉴权可写） ===')
  const localCredPath = path.join(rootTmp, 'unit-test.credentials.local.yaml')
  const credProvider = new WorkspaceCredentialsProvider(null, {
    mainPath: mainCredPath,
    localPath: localCredPath,
    strictReadOnly: true,
    watch: false,
    installAnchor: install.installAnchor,
  })
  const resolvedKey = await credProvider.resolve('DEEPSEEK_API_KEY')
  assert.equal(resolvedKey?.value, 'fixture-main-value')
  const descKey = await credProvider.describe('DEEPSEEK_API_KEY')
  assert.equal(descKey.configured, true)
  assert.equal(descKey.writable, false, '空间内 API Key 必须返回 writable: false')
  await assert.rejects(() => credProvider.set('DEEPSEEK_API_KEY', 'evil'), /只读映射/)
  await assert.rejects(() => credProvider.modifyRecord('deepseek-account/session', async () => ({ kind: 'grant', payload: {} })), /只读映射/)

  // 写入局部 Web 鉴权应成功落到 localCredPath 且不碰主 home
  await credProvider.modifyRecord('client-connection/browser-session', async () => ({
    kind: 'grant',
    payload: { version: 1, secret: 'local-only-secret' },
  }))
  const localRec = await credProvider.readRecord('client-connection/browser-session')
  assert.equal(localRec?.payload?.secret, 'local-only-secret')
  assert.ok(fs.existsSync(localCredPath), '局部鉴权应写入 .credentials.local.yaml')
  assert.equal(fs.readFileSync(mainCredPath, 'utf8'), initialMainCredContent, '主 home .credentials.yaml 必须 100% 零改动')
  credProvider.dispose()
  console.log('✓ [3/5] 双层只读凭据代理测试全部通过')

  console.log('=== [4/5] 测试 Windows 零补丁多根沙箱（Win32 受限令牌实测主/附可写 & 外部拦截 & read-only 收紧） ===')
  sandboxProvider = new MultiRootSandboxProvider(null, {
    spaceId: 'ws-alpha',
    installAnchor: install.installAnchor,
  })
  const realA = fs.realpathSync.native(dirA)
  const realB = fs.realpathSync.native(dirB)
  const realOut = fs.realpathSync.native(dirOutside)

  const runProbe = async (mode, targetFile) => {
    const script = `const fs=require('node:fs'); try { fs.writeFileSync(${JSON.stringify(targetFile)}, 'hello'); console.log('WRITE_OK'); } catch (e) { console.log('WRITE_DENIED:' + e.code); process.exitCode = 2; }`
    const confined = await sandboxProvider.confine(
      [install.executablePath, '-e', script],
      {
        mode,
        workspaceRoot: realA,
        additionalWritableRoots: [realB],
        sessionId: 'session-p1-probe-001',
      },
    )
    const res = spawnSync(confined.argv[0], confined.argv.slice(1), {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      windowsHide: true,
    })
    return { status: res.status, stdout: (res.stdout || '').trim(), stderr: (res.stderr || '').trim() }
  }

  const wA = await runProbe('workspace-write', path.join(realA, 'ok-a.txt'))
  assert.equal(wA.status, 0, `主目录应可写，实际: ${JSON.stringify(wA)}`)
  assert.ok(wA.stdout.includes('WRITE_OK'))

  const wB = await runProbe('workspace-write', path.join(realB, 'ok-b.txt'))
  assert.equal(wB.status, 0, `附加目录应可写（Windows 多根进程沙箱生效），实际: ${JSON.stringify(wB)}`)
  assert.ok(wB.stdout.includes('WRITE_OK'))

  const wOut = await runProbe('workspace-write', path.join(realOut, 'evil.txt'))
  assert.notEqual(wOut.status, 0, `外部未授权目录必须被 Win32 内核拒绝，实际: ${JSON.stringify(wOut)}`)
  assert.ok(!fs.existsSync(path.join(realOut, 'evil.txt')), '外部目录绝不能出现文件')

  // Q44 解耦验证：对话切为 read-only 时，主目录和附加目录上的 standing ACE 全部自动失活！
  const roA = await runProbe('read-only', path.join(realA, 'ro-a.txt'))
  assert.notEqual(roA.status, 0, `read-only 模式主目录必须拒绝写入，实际: ${JSON.stringify(roA)}`)
  const roB = await runProbe('read-only', path.join(realB, 'ro-b.txt'))
  assert.notEqual(roB.status, 0, `read-only 模式附加目录必须拒绝写入，实际: ${JSON.stringify(roB)}`)
  sandboxProvider.dispose()
  sandboxProvider = null
  console.log('✓ [4/5] Windows 零补丁多根 Win32 受限令牌沙箱实测全部通过（主写✅ 附写✅ 外拒✅ 只读收紧✅）')

  console.log('=== [5/5] 测试双空间 web Host 并排真启动（加载本插件 + 双层凭据 + 多根沙箱 + API 探针） ===')
  hostManager = new SpaceHostManager({
    registry,
    installAnchor: install.installAnchor,
    executablePath: install.executablePath,
    keepAliveMs: 30_000,
    bootTimeoutMs: 30_000,
  })

  const [r1, r2] = await Promise.all([
    hostManager.start('ws-alpha'),
    hostManager.start('ws-beta'),
  ])
  console.log(`  ws-alpha 就绪: port=${r1.port}, readyMs=${r1.readyMs}ms`)
  console.log(`  ws-beta  就绪: port=${r2.port}, readyMs=${r2.readyMs}ms`)
  assert.ok(r1.port > 0 && r2.port > 0 && r1.port !== r2.port, '两空间必须监听不同端口')

  // 通过各自一次性 token URL 换取 Cookie 并探测 /dsh-workspaces/space-info
  const probeSpaceApi = async (launchUrl, origin) => {
    const loginRes = await fetch(launchUrl, { redirect: 'manual' })
    assert.equal(loginRes.status, 303, `登录 token URL 应返回 303，实际 ${loginRes.status}`)
    const setCookie = loginRes.headers.get('set-cookie')
    assert.ok(setCookie, '必须签发认证 Cookie')
    const cookiePair = setCookie.split(';')[0]
    const infoRes = await fetch(`${origin}/dsh-isolated-workspaces/space-info`, {
      headers: { cookie: cookiePair },
    })
    assert.equal(infoRes.status, 200, `/dsh-isolated-workspaces/space-info 应返回 200，实际 ${infoRes.status}`)
    return infoRes.json()
  }

  const info1 = await probeSpaceApi(r1.launchUrl, r1.origin)
  const info2 = await probeSpaceApi(r2.launchUrl, r2.origin)
  assert.equal(info1.ok, true)
  assert.equal(info1.spaceId, 'ws-alpha')
  assert.equal(info1.extraDirs.length, 1)
  assert.equal(info1.services.credentialsConfigured, true, 'ws-alpha 应实时读到主 home 的 DEEPSEEK_API_KEY')
  assert.equal(info1.services.credentialsWritable, true)
  assert.equal(info1.services.credentialsMainReadOnly, true)
  assert.equal(info1.services.sandboxRunner, 'windows-acl', 'ws-alpha 应挂载零补丁多根 windows-acl 沙箱')
  assert.equal(info2.ok, true)
  assert.equal(info2.spaceId, 'ws-beta')
  assert.equal(info2.services.credentialsConfigured, true, 'ws-beta 应实时读到主 home 的 DEEPSEEK_API_KEY')
  assert.equal(info2.services.credentialsWritable, true)
  assert.equal(info2.services.credentialsMainReadOnly, true)

  // 关键验证：双空间启动并完成 Web 登录后，主 home .credentials.yaml 依然 0 污染，且各自局部文件独立落盘、不生成 .credentials.yaml
  assert.equal(fs.readFileSync(mainCredPath, 'utf8'), initialMainCredContent, '双空间登录后主 home 凭据必须零污染')
  assert.ok(fs.existsSync(path.join(resolveSpaceHome(mainHome, 'ws-alpha'), '.credentials.local.yaml')))
  assert.ok(fs.existsSync(path.join(resolveSpaceHome(mainHome, 'ws-beta'), '.credentials.local.yaml')))
  assert.ok(!fs.existsSync(path.join(resolveSpaceHome(mainHome, 'ws-beta'), '.credentials.yaml')), 'ws-beta 不应生成原生 .credentials.yaml')

  // 测试延迟保活秒切回 + 优雅停机
  const closeRes = await hostManager.closeTab('ws-alpha')
  assert.equal(closeRes.state, 'keepalive')
  const reopenRes = await hostManager.start('ws-alpha')
  assert.equal(reopenRes.reused, true, '保活期内重开应秒切回复用同一进程')
  assert.equal(reopenRes.port, r1.port)

  await hostManager.stopAll()
  console.log('✓ [5/5] 双空间 web Host 并排启动、鉴权探测、零主 home 污染、保活复用全部通过！')
  console.log('\n🎉 P1 内核底座 5/5 项端到端实测全部 PASS！')
} finally {
  if (hostManager) {
    try { await hostManager.stopAll() } catch {}
  }
  if (sandboxProvider) {
    try { sandboxProvider.dispose() } catch {}
  }
  if (process.platform === 'win32') {
    for (const d of [dirA, dirB]) {
      try {
        spawnSync('icacls', [d, '/reset', '/Q'], { stdio: 'ignore', windowsHide: true })
        spawnSync('icacls', [d, '/reset', '/T', '/Q'], { stdio: 'ignore', windowsHide: true })
      } catch {}
    }
  }
  try {
    safeRemoveDir(rootTmp)
  } catch (err) {
    console.warn('清理临时目录警告:', err?.message || err)
  }
}
