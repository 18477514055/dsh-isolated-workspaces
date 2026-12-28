import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { BYPASS_HOOK_DATA_URL, patchMainJsSource } from '../lib/hall/desktop-patch.js'
import { digest, checkDesktopPatchStatus, sha256File } from '../lib/hall/patch-health.js'
import { inspectMainRescue, listMainRescueBackups, restoreMainBackup } from '../lib/main-rescue.js'
import { applyDesktopPatch } from '../tools/patch-desktop.mjs'
import { unpatchDesktop } from '../tools/unpatch-desktop.mjs'

const name = 'dsh-isolated-workspaces'
const bundles = ['@deepseek-ai/dsh-desktop-host', name, 'healthy']
const stopped = { state: 'stopped' }
const read = f => fs.readFileSync(f, 'utf8')
function put(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
  return file
}
function temp(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hall190-')))
  t.after(() => safeRemoveDir(root))
  return root
}
function node(cwd, args, env = {}) {
  return spawnSync(process.execPath, args, { cwd, windowsHide: true, timeout: 15000, encoding: 'utf8',
    env: { ...process.env, DSH_HOME: cwd, DSH_HALL_OFF: '0', ...env } })
}

// Minimal desktop with real semantic anchors. Only the host spawn runs. Its
// arguments are supplied by the generated two-level bootstrap, not the test.
const desktop = `
import { spawnSync as spawn } from 'node:child_process';
const app = { setAppLogsPath() { console.log('logs'); } };
const protocol = { registerSchemesAsPrivileged() { console.log('scheme'); } };
app.setAppLogsPath();
protocol.registerSchemesAsPrivileged([{scheme:'dsh'}]);
function reportFatal(error, source) {}
function createWindow(a, b, primary) { return {webPreferences:{sandbox:true}}; }
function tray() { return [{label:messages.openApplication}]; }
class Host {
  node = process.execPath;
  start() {
    const child = spawn(this.node, ["host.mjs"], {stdio:'inherit'});
    process.exitCode = child.status ?? 1;
  }
  async stop(exited) { const graceful = await exitsWithin(exited, 10); }
}
async function main() {
  if (false) {
    const wrapper = { ...hostEnvironment, inspectQuit: () => host.inspectQuit() };
    const currentDialogWindow = () => mainWindow;
    backend.host?.inspectQuit();
    mainWindow = createMainWindow();
    await reconcileBackend();
    focusPrimaryWindow = () => { if (isMandatory()) return; };
    const policy = state => { if (state.blocking) policyAuthenticationQueued = false; };
    await workspaceRecovery;
    updateJournal?.action('install-confirmed');
    await Promise.all([backend.close().then(() => {})]);
    app.on('window-all-closed', () => {});
    if (!enteredWorkspace && !recovery.active) showWelcome();
    if (enteredWorkspace || recovery.active) return;
    window.on('focus', automaticCheck);
    await backend.start();
    updateJournal?.action('workspace-failed');
  }
  console.log('official:' + new URL(import.meta.url).search);
  new Host().start();
}
function claimDesktopSingleInstance() { return true; }
if (claimDesktopSingleInstance()) await main();
`

for (const mode of ['missing', 'import-error', 'manual', 'env']) {
  test(`generated rev.6 fallback: ${mode} / 启动一次且子进程仅跳过工作空间`, t => {
    const root = temp(t), cwd = path.join(root, 'profiles', 'desktop')
    const profile = put(path.join(cwd, 'package.json'), JSON.stringify({ type: 'module', dsh: { profile: { bundles } } }))
    const before = sha256File(profile)
    const nm = path.join(cwd, 'node_modules')
    if (mode !== 'missing') {
      put(path.join(nm, name, 'package.json'), JSON.stringify({ name, type: 'module' }))
      put(path.join(nm, name, 'lib/hall/v6-boot.js'), mode === 'import-error'
        ? 'throw Error("import failed")'
        : 'export function bootDesktop(){ return !(process.argv.includes("--dsh-official-start") || process.env.DSH_HALL_OFF === "1") }')
    }
    put(path.join(nm, 'healthy/package.json'), JSON.stringify({ name: 'healthy', type: 'module', main: 'index.js' }))
    put(path.join(nm, 'healthy/index.js'), 'export const name = "healthy"')
    const boot = path.join(nm, '@deepseek-ai/dsh-app-boot')
    put(path.join(boot, 'package.json'), '{"type":"module"}')
    put(path.join(boot, 'lib/index.js'), `export function load(bundles) {
      const layers = [], skipped = [];
      for (const packageName of bundles) try { layers.push(packageName) } catch { skipped.push(packageName) }
      return {layers, skipped};
    }`)
    put(path.join(cwd, 'host.mjs'), `import { load } from './node_modules/@deepseek-ai/dsh-app-boot/lib/index.js';
      import { readFileSync } from 'node:fs';
      const data = load(JSON.parse(readFileSync('package.json')).dsh.profile.bundles);
      const healthy = await import('healthy');
      const ws = await import('dsh-isolated-workspaces'); ws.apply();
      console.log(JSON.stringify({ ...data, healthy: healthy.name, stub: ws.name }));`)
    put(path.join(cwd, 'main.mjs'), patchMainJsSource(desktop).source)
    const run = node(cwd, ['main.mjs', ...(mode === 'manual' ? ['--dsh-official-start'] : [])],
      { DSH_HOME: root, DSH_HALL_OFF: mode === 'env' ? '1' : '0' })
    assert.equal(run.status, 0)
    assert.equal(run.stderr.includes('built-in fallback unavailable'), false)
    assert.equal(run.stderr.includes('hall boot unavailable'), ['missing', 'import-error'].includes(mode))
    const lines = run.stdout.trim().split(/\r?\n/)
    assert.equal(lines.length, 4)
    assert.equal(lines.slice(0, 3).join(','), 'logs,scheme,official:?dsh-ws-v6-fallback=1')
    const result = JSON.parse(lines[3])
    assert.equal(result.skipped.join(','), name)
    assert.equal(result.layers.join(','), '@deepseek-ai/dsh-desktop-host,healthy')
    assert.equal(result.healthy, 'healthy')
    assert.equal(result.stub, name)
    assert.equal(sha256File(profile), before)
  })
}

function fixture(t) {
  const root = temp(t), appDir = path.join(root, 'app'), backupDir = path.join(root, 'backup')
  const exePath = put(path.join(root, 'test.exe'), Buffer.concat([Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'), Buffer.from([1, 8]), Buffer.from('00000000')]))
  put(path.join(appDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop', version: '0.3.0-rc.5', main: 'lib/main.js' }))
  const a = put(path.join(appDir, 'lib/main.js'), desktop), b = put(path.join(appDir, 'lib/preload-app.cjs'), '// preload')
  return { opts: { appDir, backupDir, exePath }, a, b, state: path.join(backupDir, 'patch-state.json') }
}

for (const withState of [true, false]) test(`installed rev.6 migration / 有无清单均校验原尾钩 ${withState}`, t => {
  const { a, b, opts, state } = fixture(t)
  if (withState) applyDesktopPatch(opts)
  const url = JSON.stringify(BYPASS_HOOK_DATA_URL)
  const legacy = patchMainJsSource(desktop).source.replace(JSON.stringify(url), url)
  if (withState) {
    const rec = JSON.parse(read(state))
    rec.files['lib/main.js'].patchedSha256 = digest(legacy)
    put(state, JSON.stringify(rec))
  }
  const external = '// third-party\n'
  put(a, external + legacy)
  const status = checkDesktopPatchStatus(opts)
  assert.equal(status.state, 'outdated')
  assert.equal(status.needsUpgrade, true)
  for (const modified of [legacy.replace('let _handled=false', 'let _handled=true'), legacy.replace('patch-rev:6', 'patch-rev:7')]) {
    put(a, modified)
    assert.throws(() => applyDesktopPatch({ ...opts, force: true }))
    assert.throws(() => unpatchDesktop(opts))
    assert.equal(sha256File(a), digest(modified))
  }
  put(a, external + legacy)
  assert.equal(applyDesktopPatch(opts).upgradedFromPrevious, true)
  assert.equal(checkDesktopPatchStatus(opts).state, 'ready')
  assert.equal(applyDesktopPatch(opts).alreadyPatched, true)
  assert.equal(sha256File(a), digest(external + patchMainJsSource(desktop).source))
  unpatchDesktop(opts)
  assert.equal(sha256File(a), digest(external + desktop))
  assert.equal(read(b), '// preload')
})

// The historical Electron files stay outside distributed sources. Exercise the
// actual immutable pair when the local review archive is available.
const evidence = process.env.DSH_REV3_FIXTURE_DIR
if (evidence) test('rev.3 real historical pair / 双文件及旧清单精确迁移与还原', t => {
  const { opts, a, b, state } = fixture(t)
  const rec = JSON.parse(read(path.join(evidence, 'old-patch-state.json')))
  rec.appDir = opts.appDir
  rec.unpackedOrigDir = path.join(opts.backupDir, 'unpacked-orig')
  for (const target of [a, b]) {
    const file = path.basename(target)
    put(target, fs.readFileSync(path.join(evidence, 'patched-rev3', file)))
    put(path.join(rec.unpackedOrigDir, file), fs.readFileSync(path.join(evidence, 'old-backup', file)))
    assert.equal(sha256File(target), rec.files[`lib/${file}`].patchedSha256)
  }
  assert.throws(() => applyDesktopPatch(opts))
  put(state, JSON.stringify(rec))
  const original = read(a)
  put(a, original.replace('__dshWorkspacesTrayInstance', '__unknownTrayInstance'))
  assert.equal(checkDesktopPatchStatus(opts).state, 'conflict')
  assert.throws(() => applyDesktopPatch({ ...opts, force: true }))
  put(a, original)
  assert.equal(checkDesktopPatchStatus(opts).state, 'outdated')
  assert.equal(applyDesktopPatch(opts).upgradedFromPrevious, true)
  assert.equal(checkDesktopPatchStatus(opts).state, 'ready')
  assert.equal(sha256File(b), rec.files['lib/preload-app.cjs'].originalSha256)
  unpatchDesktop(opts)
  assert.equal(sha256File(a), rec.files['lib/main.js'].originalSha256)
  assert.equal(sha256File(b), rec.files['lib/preload-app.cjs'].originalSha256)
})

function installed(t) {
  const mainHome = temp(t), profile = path.join(mainHome, 'profiles', 'desktop')
  const nm = path.join(profile, 'node_modules'), entry = path.join(nm, name)
  const paths = [path.join(profile, 'package.json'), path.join(profile, 'pnpm-lock.yaml'), path.join(nm, '.pnpm/lock.yaml')]
  const dir = path.join(mainHome, 'workspace-install-backups', 'workspaces-example')
  const version = v => {
    const folder = path.join(mainHome, 'local-plugins', `${name}-${v}`)
    put(path.join(folder, 'package.json'), JSON.stringify({ name, version: v, main: 'lib/index.js', type: 'module', exports: { '.': './lib/index.js' } }))
    put(path.join(folder, 'lib/index.js'), `export const version = '${v}'`)
    return folder
  }
  const prev = version('1.7.2'), dest = version('1.7.3-rc.1')
  const data = folder => {
    const spec = 'link:' + folder.replaceAll('\\', '/')
    const pkg = JSON.stringify({ dependencies: { [name]: spec, healthy: '1.0.0' }, dsh: { profile: { bundles } } })
    const lock = `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      ${name}:\n        specifier: ${spec}\n        version: ${spec}\n`
    return [pkg, lock + '# profile\n', lock + '# modules\n']
  }
  const prior = data(prev), after = data(dest)
  paths.forEach((file, i) => {
    put(file, after[i])
    put(path.join(dir, `${i}-${path.basename(file)}.bak`), prior[i])
  })
  fs.symlinkSync(dest, entry, 'junction')
  const cordis = put(path.join(profile, 'cordis.patch.yml'), '# unchanged\n')
  const plan = { prev, dest, entry, paths, before: prior.map(digest), after: after.map(digest), cordis: sha256File(cordis) }
  const manifest = put(path.join(dir, 'plan.json'), JSON.stringify(plan))
  const logsDir = path.join(mainHome, 'logs')
  fs.mkdirSync(logsDir)
  const inspect = mainStatus => inspectMainRescue({ mainHome, mainStatus, logsDir }).backups
  const request = row => ({ mainHome, mainStatus: stopped, backupId: row.id, planHash: row.planHash, kind: 'install' })
  const verify = (folder, pins) => {
    paths.forEach((file, i) => assert.equal(sha256File(file), pins[i]))
    assert.equal(fs.realpathSync.native(entry), folder)
    assert.equal(sha256File(cordis), plan.cordis)
    // No require cache: start a fresh process from the actual profile and
    // execute only this test's tiny fixture through bare package resolution.
    const result = node(profile, ['--input-type=module', '-e', `import { version } from '${name}'; console.log(version)`], { DSH_HOME: mainHome })
    assert.equal(result.status, 0)
    assert.equal(result.stdout.trim(), JSON.parse(read(path.join(folder, 'package.json'))).version)
  }
  return { mainHome, profile, dir, paths, cordis, prev, dest, entry, plan, manifest, inspect, request, verify }
}

test('installer plan / 代装备份独立确认、双锁联接和逆向恢复后冷加载', t => {
  const f = installed(t)
  const row = f.inspect(stopped)[0]
  assert.equal(row.kind, 'install')
  assert.equal(row.canRestore, true)
  assert.equal(row.files.length, 4)
  assert.equal(row.fromVersion, '1.7.3-rc.1')
  assert.equal(row.toVersion, '1.7.2')
  assert.equal(JSON.stringify(row).includes('local-plugins'), false)
  assert.equal(f.inspect({ state: 'running' })[0].canRestore, false)
  const req = f.request(row)
  assert.throws(() => restoreMainBackup({ mainHome: f.mainHome, backupId: row.id }))
  assert.throws(() => restoreMainBackup({ ...req, mainStatus: { state: 'running' } }))
  assert.throws(() => restoreMainBackup({ ...req, planHash: 'stale' }))
  const lock = put(path.join(f.profile, 'lock'), String(process.pid))
  assert.throws(() => restoreMainBackup(req))
  fs.unlinkSync(lock)
  f.verify(f.dest, f.plan.after)
  const result = restoreMainBackup(req)
  assert.equal(result.version, '1.7.2')
  f.verify(f.prev, f.plan.before)
  assert.throws(() => restoreMainBackup(req))
  const inverse = listMainRescueBackups(f.mainHome).find(b => b.id === result.preRestoreBackupId)
  assert.equal(inverse.canRestore, true)
  assert.equal(restoreMainBackup(f.request(inverse)).version, '1.7.3-rc.1')
  f.verify(f.dest, f.plan.after)
})

test('install conflict / 异常计划、同名异包、备份损坏和第三方变更均不写', t => {
  const f = installed(t)
  const req = f.request(f.inspect(stopped)[0])
  for (const edit of [
    { entry: path.join(f.profile, 'other') }, { paths: [...f.paths].reverse() },
    { prev: f.dest }, { before: [...f.plan.before].reverse() }, { after: [...f.plan.after].reverse() },
  ]) {
    put(f.manifest, JSON.stringify({ ...f.plan, ...edit }))
    assert.equal(f.inspect(stopped)[0].canRestore, false)
    assert.throws(() => restoreMainBackup(req))
  }
  put(f.manifest, JSON.stringify(f.plan))
  for (const file of [path.join(f.prev, 'package.json'), path.join(f.dir, '1-pnpm-lock.yaml.bak'), f.cordis, ...f.paths]) {
    const saved = read(file)
    put(file, saved + '# foreign edit')
    assert.equal(f.inspect(stopped)[0].canRestore, false)
    assert.throws(() => restoreMainBackup(req))
    assert.equal(sha256File(file), digest(saved + '# foreign edit'))
    put(file, saved)
  }
  const code = path.join(f.prev, 'lib/index.js')
  put(code, read(code) + '\n// changed since preview')
  assert.throws(() => restoreMainBackup(req))
  f.verify(f.dest, f.plan.after)
  assert.equal(fs.readdirSync(path.dirname(f.dir)).length, 1)
})

test('install rollback / 切换联接失败后恢复三份文件和原入口', t => {
  const f = installed(t)
  const req = f.request(f.inspect(stopped)[0])
  let attempted = false
  const link = fs.symlinkSync
  t.mock.method(fs, 'symlinkSync', (to, file, type) => {
    if (file === f.entry && to === f.prev) {
      attempted = f.paths.every((file, i) => sha256File(file) === f.plan.before[i])
      throw Error('simulated link failure')
    }
    return link(to, file, type)
  })
  assert.throws(() => restoreMainBackup(req), /previous installation was restored/)
  assert.equal(attempted, true)
  f.verify(f.dest, f.plan.after)
  assert.equal(fs.existsSync(path.join(f.profile, 'lock')), false)
})
