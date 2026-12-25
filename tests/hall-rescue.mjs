import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import url from 'node:url'
import { BYPASS_HOOK_DATA_URL, REVISION } from '../lib/hall/desktop-patch.js'
import { defaultDesktopPaths } from '../lib/hall/patch-health.js'
import { collectAllPluginsCatalog, generateSpaceProfile } from '../lib/generator.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { scanWorkspaceEvents } from '../lib/events-center.js'
import { inspectMainRescue, restoreMainBackup, toggleMainPlugin } from '../lib/main-rescue.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

function mkTmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => safeRemoveDir(dir))
  return dir
}

test('rev.6 bypass hook skips broken dsh-isolated-workspaces via official skippedBundles without touching package.json or other plugins', async t => {
  assert.equal(REVISION, 6)
  const defaults = defaultDesktopPaths()
  const desktop = fs.existsSync(defaults.asarPath) ? defaults.asarPath : defaults.unpackedAppDir
  const appBoot = path.join(desktop, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')
  const installAnchor = path.join(desktop, 'dsh', 'package.json')
  if (!fs.existsSync(defaults.exePath) || !fs.existsSync(desktop)) {
    t.skip('本地未找到 DSH 桌面运行时，跳过真实 dsh-app-boot 钩子测试')
    return
  }

  const root = mkTmp(t, 'dsh-rescue-hook-')
  const profileDir = path.join(root, 'profiles', 'desktop')
  const nm = path.join(profileDir, 'node_modules')
  fs.mkdirSync(path.join(nm, 'dsh-isolated-workspaces', 'lib'), { recursive: true })
  fs.mkdirSync(path.join(nm, 'mock-healthy-plugin', 'lib'), { recursive: true })

  // 故意把 dsh-isolated-workspaces/lib/index.js 写烂为语法错误，验证钩子能彻底跳过且短路直接 import
  fs.writeFileSync(path.join(nm, 'dsh-isolated-workspaces', 'package.json'), JSON.stringify({
    name: 'dsh-isolated-workspaces',
    version: '1.7.1-rc.1',
    type: 'module',
    main: 'lib/index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  fs.writeFileSync(path.join(nm, 'dsh-isolated-workspaces', 'cordis.patch.yml'), '- id: dsh-ws\n  name: dsh-isolated-workspaces\n')
  fs.writeFileSync(path.join(nm, 'dsh-isolated-workspaces', 'lib', 'index.js'), 'export const broken = ((( syntax error !!!')

  // 正常第三方插件（如台账/会话中枢的等价模型）必须原样保留加载
  fs.writeFileSync(path.join(nm, 'mock-healthy-plugin', 'package.json'), JSON.stringify({
    name: 'mock-healthy-plugin',
    version: '1.0.0',
    type: 'module',
    main: 'lib/index.js',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  fs.writeFileSync(path.join(nm, 'mock-healthy-plugin', 'cordis.patch.yml'), '- id: mock-healthy\n  name: mock-healthy-plugin\n')
  fs.writeFileSync(path.join(nm, 'mock-healthy-plugin', 'lib', 'index.js'), 'export const name = "mock-healthy-plugin"; export function apply() {}')

  const desktopPkgPath = path.join(profileDir, 'package.json')
  const originalPkgText = JSON.stringify({
    name: 'dsh-desktop-profile',
    private: true,
    dependencies: {
      'dsh-isolated-workspaces': '1.7.1-rc.1',
      'mock-healthy-plugin': '1.0.0',
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-desktop-host', 'dsh-isolated-workspaces', 'mock-healthy-plugin'],
      },
    },
  }, null, 2)
  fs.writeFileSync(desktopPkgPath, originalPkgText, 'utf8')

  const script = `
    import { loadProfileDirectory } from ${JSON.stringify(url.pathToFileURL(appBoot).href)};
    const profile = loadProfileDirectory("dsh", ${JSON.stringify(profileDir)}, ${JSON.stringify(installAnchor)});
    const stub = await import("dsh-isolated-workspaces");
    stub.apply();
    console.log(JSON.stringify({
      layers: profile.layers.map(l => l.packageName),
      skipped: profile.skippedBundles,
      stubName: stub.name,
    }));
  `
  const r = spawnSync(defaults.exePath, ['--import', BYPASS_HOOK_DATA_URL, '--input-type=module', '-e', script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 15000,
  })
  assert.equal(r.status, 0, `钩子进程失败: ${r.stderr}`)
  const out = JSON.parse(r.stdout.trim())
  assert.equal(out.layers.includes('dsh-isolated-workspaces'), false, '损坏的本插件必须被跳过')
  assert.equal(out.layers.includes('mock-healthy-plugin'), true, '其他正常第三方插件必须保留')
  assert.equal(out.skipped.some(s => s.packageName === 'dsh-isolated-workspaces' && s.reason.includes('bypassed by desktop fallback')), true)
  assert.equal(out.stubName, 'dsh-isolated-workspaces')
  assert.equal(fs.readFileSync(desktopPkgPath, 'utf8'), originalPkgText, '零修改磁盘 profiles/desktop/package.json')
})

test('corrupt main desktop profile does not break normal or isolated workspace startup and raises monitoring event', async t => {
  const mainHome = mkTmp(t, 'dsh-rescue-corrupt-main-')
  const projectDir = path.join(mainHome, 'proj')
  const desktopDir = path.join(mainHome, 'profiles', 'desktop')
  const pluginDir = path.join(desktopDir, 'node_modules', 'demo-tool-plugin')
  fs.mkdirSync(projectDir, { recursive: true })
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ name: 'demo-tool-plugin', version: '1.0.0', dsh: { bundle: {} } }))
  fs.writeFileSync(path.join(desktopDir, 'package.json'), JSON.stringify({
    name: 'dsh-desktop',
    dependencies: { 'demo-tool-plugin': 'link:./demo' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-desktop-host', 'dsh-isolated-workspaces', 'demo-tool-plugin'] } },
  }, null, 2))
  fs.writeFileSync(path.join(desktopDir, 'cordis.patch.yml'), '- id: llm-pi-ai\n  config:\n    providers: {}\n')

  const registry = new WorkspaceRegistry({ mainHome })
  const normal = registry.create({ name: '普通测试', primaryDir: projectDir, plugins: ['demo-tool-plugin'], isolationMode: 'normal' })
  const isolated = registry.create({ name: '隔离测试', primaryDir: projectDir, plugins: ['demo-tool-plugin'], isolationMode: 'isolated' })

  // 先在主端完好时生成一次
  const n1 = generateSpaceProfile({ space: normal, mainHome })
  const i1 = generateSpaceProfile({ space: isolated, mainHome })
  assert.equal(n1.bundles.includes('demo-tool-plugin'), true)
  assert.equal(i1.bundles.includes('demo-tool-plugin'), true)
  const normalPkgPath = path.join(n1.profileDir, 'package.json')
  const isolatedPkgPath = path.join(i1.profileDir, 'package.json')
  const normalPkgBefore = fs.readFileSync(normalPkgPath, 'utf8')
  const isolatedPkgBefore = fs.readFileSync(isolatedPkgPath, 'utf8')

  // 故意破坏主端 package.json 与 cordis.patch.yml
  fs.writeFileSync(path.join(desktopDir, 'package.json'), '{"broken": [', 'utf8')
  fs.writeFileSync(path.join(desktopDir, 'cordis.patch.yml'), ':\n  - [unclosed', 'utf8')

  // generateSpaceProfile 拒绝用损坏的主端覆写空间档案（防覆盖铁律）
  assert.throws(() => generateSpaceProfile({ space: normal, mainHome }), err => err?.code === 'MAIN_PROFILE_CORRUPT')

  // SpaceHostManager.start 捕获 MAIN_PROFILE_CORRUPT 后，普通与隔离空间均直接沿用既有完好档案正常启动！
  let portSeq = 41234
  const hm = new SpaceHostManager({
    registry,
    keepAliveMs: 0,
    bootTimeoutMs: 5000,
    logger: { warn() {}, info() {}, error() {} },
  })
  hm.install = { executablePath: process.execPath, dshBinPath: import.meta.filename, installAnchor: null, runtimeBinDir: null }
  hm.spawnChild = () => {
    const child = new EventEmitter()
    child.pid = ++portSeq
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => { queueMicrotask(() => child.emit('exit', 0, null)); return true }
    const p = portSeq
    queueMicrotask(() => child.stdout.emit('data', Buffer.from(`dsh web: http://127.0.0.1:${p}/?token=fake\n`)))
    return child
  }
  hm.inspectSpaceActivity = async () => ({ unknown: false, busy: false, activeTurns: 0, activeJobs: [], scheduledTasks: [], hasBlockingWork: false })
  t.after(() => hm.instances.clear())

  const startedNormal = await hm.start(normal.id)
  assert.equal(startedNormal.state, 'running')
  const startedIsolated = await hm.start(isolated.id)
  assert.equal(startedIsolated.state, 'running')
  assert.equal(fs.readFileSync(normalPkgPath, 'utf8'), normalPkgBefore, '降级启动不得覆写普通空间原档案')
  assert.equal(fs.readFileSync(isolatedPkgPath, 'utf8'), isolatedPkgBefore, '降级启动不得覆写隔离空间原档案')

  // 目录枚举与监测中心扫描均不得抛错，且监测中心应报出主端档案损坏告警
  const cat = collectAllPluginsCatalog(mainHome, null)
  assert.equal(Array.isArray(cat), true)
  const scanned = scanWorkspaceEvents({
    mainHome,
    registry,
    hostManager: hm,
    mainFailure: { code: 'MAIN_HOST', stage: 'host', summary: '主端 Host 启动退出', at: '2026-12-23T09:00:00.000Z' },
    mainStatus: { state: 'stopped' },
  })
  assert.equal(scanned.events.some(e => e.id.startsWith('main-profile-corrupt:')), true)
  assert.equal(scanned.events.some(e => e.id.startsWith('main-runtime-failure:')), true)
})

test('Main App Rescue backend inspects redacted logs, toggles single plugins with backup, and restores backups safely', t => {
  const mainHome = mkTmp(t, 'dsh-rescue-panel-')
  const logsDir = path.join(mainHome, 'desktop-logs')
  const desktopDir = path.join(mainHome, 'profiles', 'desktop')
  const pmLogDir = path.join(desktopDir, '.plugin-manager', 'logs', 'operation-test1')
  fs.mkdirSync(logsDir, { recursive: true })
  fs.mkdirSync(pmLogDir, { recursive: true })

  const pkgPath = path.join(desktopDir, 'package.json')
  const lockPath = path.join(desktopDir, 'pnpm-lock.yaml')
  const origPkg = JSON.stringify({
    name: 'dsh-desktop',
    dependencies: {
      'dsh-isolated-workspaces': 'link:./ws',
      'dsh-ledger-memory': 'link:./ledger',
      'bad-third-party': '1.0.0',
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-desktop-host', 'dsh-isolated-workspaces', 'dsh-ledger-memory', 'bad-third-party'],
      },
    },
  }, null, 2) + '\n'
  const origLock = 'lockfileVersion: 9.0\n# original-lock\n'
  fs.writeFileSync(pkgPath, origPkg, 'utf8')
  fs.writeFileSync(lockPath, origLock, 'utf8')
  fs.writeFileSync(path.join(logsDir, 'crash-20261223.log'), 'Fatal error token=SECRET_SHOULD_HIDE Bearer TOP_SECRET_JWT\n', 'utf8')
  fs.writeFileSync(path.join(pmLogDir, 'pnpm.log'), 'ERR_PNPM_UNEXPECTED_PKG_CONTENT_IN_STORE\n', 'utf8')

  const snap1 = inspectMainRescue({
    mainHome,
    logsDir,
    mainStatus: { state: 'stopped' },
    mainFailure: { code: 'MAIN_START', stage: 'startup', summary: 'Host exited', detail: 'stack...', at: '2026-12-23T09:10:00.000Z' },
  })
  assert.equal(snap1.profileHealth.ok, true)
  assert.equal(snap1.logs.length >= 2, true)
  const crashLog = snap1.logs.find(l => l.name === 'crash-20261223.log')
  assert.ok(crashLog)
  assert.equal(crashLog.content.includes('SECRET_SHOULD_HIDE'), false, '崩溃日志必须脱敏 token')
  assert.equal(crashLog.content.includes('TOP_SECRET_JWT'), false, '崩溃日志必须脱敏 Bearer')

  // 禁止停用官方包
  assert.throws(() => toggleMainPlugin({ mainHome, pkgName: '@deepseek-ai/dsh-desktop-host', enabled: false }), /官方内置/)

  // 仅停用单个坏插件，保留其余插件并自动备份
  const disabled = toggleMainPlugin({ mainHome, pkgName: 'bad-third-party', enabled: false })
  assert.equal(disabled.ok, true)
  assert.equal(disabled.changed, true)
  assert.ok(disabled.backupId)
  const afterDisable = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  assert.equal(afterDisable.dsh.profile.bundles.includes('bad-third-party'), false)
  assert.equal(afterDisable.dsh.profile.bundles.includes('dsh-ledger-memory'), true)
  assert.equal(afterDisable.dsh.profile.bundles.includes('dsh-isolated-workspaces'), true)

  // 模拟后续主端 package.json 和 pnpm-lock.yaml 被写坏，然后一键从备份还原
  fs.writeFileSync(pkgPath, '{"corrupt":', 'utf8')
  fs.writeFileSync(lockPath, 'corrupt-lock', 'utf8')
  const degradedSnap = inspectMainRescue({ mainHome, logsDir })
  assert.equal(degradedSnap.profileHealth.ok, false)
  assert.equal(degradedSnap.backups.some(b => b.id === disabled.backupId), true)

  const restored = restoreMainBackup({ mainHome, backupId: disabled.backupId })
  assert.equal(restored.ok, true)
  assert.equal(restored.restored.includes('package.json'), true)
  assert.equal(restored.restored.includes('pnpm-lock.yaml'), true)
  assert.equal(fs.readFileSync(pkgPath, 'utf8'), origPkg)
  assert.equal(fs.readFileSync(lockPath, 'utf8'), origLock)
})
