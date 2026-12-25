import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { applyDesktopPatch, checkDesktopPatchStatus, readAsarEntryUtf8, sha256File } from '../tools/patch-desktop.mjs'
import { unpatchDesktop } from '../tools/unpatch-desktop.mjs'
import { inspectPatchHealth, digest } from '../lib/hall/patch-health.js'
import { BEGIN, END, REVISION } from '../lib/hall/desktop-patch.js'

// Syntactically valid minimal desktop main.js fixture covering all v6 AST semantic anchors.
const main = `
app.setAppLogsPath();
protocol.registerSchemesAsPrivileged([{ scheme: "dsh-app" }]);
function reportFatal(error, source) {
  console.error(error, source);
}
class DesktopHostProcess {
  start() {
    const child = spawn(this.node, ["bin.js"]);
    return child;
  }
  async stop(exited) {
    const graceful = await exitsWithin(exited, 5000);
    return graceful;
  }
}
function createWindow(preload, show = false, primary = false) {
  return new BrowserWindow({
    webPreferences: { preload, sandbox: true, webviewTag: primary }
  });
}
class DesktopTray {
  relabel() {
    return Menu.buildFromTemplate([
      { label: messages.openApplication, click: () => { this.options.open(); } },
      { type: "separator" }
    ]);
  }
}
async function main() {
  let mainWindow, welcomeWindow, tray, quitting = false, shuttingDown = false, shellInstallerOwnsQuit = false, sessionEnding = false, requireCleanStop = false, enteredWorkspace = false, raiseAfterUpdate = false, policyAuthenticationQueued = false, wasBlocking = false, startup, hostUrl, hostCookie, navigation, welcomeBackend, previousAccountStatus, injections = [], analyticsEnabled = false, stopAccount;
  const hostEnvironment = {};
  const backend = {
    host: { inspectQuit: () => ({ activeTasks: false }), get pid() { return 1; } },
    start: async (fn) => fn(),
    stop: async () => {},
    close: async () => {},
  };
  const host = { inspectQuit: () => ({ activeTasks: false }), child: { pid: 1 } };
  const wrapper = {
    environment: { ...hostEnvironment, X: 1 },
    inspectQuit: () => host.inspectQuit(),
  };
  const currentDialogWindow = () => welcomeWindow ?? mainWindow;
  const quitCheck = () => backend.host?.inspectQuit();
  const reconcileBackend = async () => {
    await backend.start(async () => {});
    updateJournal?.action("workspace-failed");
  };
  const runUpdate = async () => {
    await workspaceRecovery;
    updateJournal?.action("install-confirmed");
  };
  const onFocusSetup = (window) => {
    window.on("focus", automaticCheck);
  };
  const onWelcome = (window) => {
    window.once("closed", () => {
      if (enteredWorkspace || recovery.active) return;
      app.quit();
    });
  };
  focusPrimaryWindow = () => {
    if (quitting) return;
    if (isMandatory()) {
      mandatoryUI?.focus();
      return;
    }
  };
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  const finishQuit = () => {
    Promise.all([
      backend.close().then(async () => {})
    ]);
  };
  const onQuitCancel = () => {
    if (!enteredWorkspace && !recovery.active) showWelcome();
  };
  mainWindow = createMainWindow();
  const onPolicy = (state) => {
    if (state.error !== "authentication-required") policyAuthenticationQueued = false;
    if (state.blocking) {}
  };
  await reconcileBackend().catch(() => void 0);
  return { wrapper, currentDialogWindow, quitCheck, runUpdate, onFocusSetup, onWelcome, finishQuit, onQuitCancel, onPolicy };
}
if (claimDesktopSingleInstance(app, () => { focusPrimaryWindow(); })) app.whenReady().then(main);
/* preexisting third-party comment */
`
const pre = '/* preload */\n'
const pkg = JSON.stringify({ name: '@deepseek-ai/dsh-desktop', version: '0.3.0-rc.5', main: 'lib/main.js' })
const wire = bits => Buffer.concat([Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'), Buffer.from([1, 8]), Buffer.from(bits)])

function archive() {
  const data = []
  let size = 0
  function entry(text) {
    const buf = Buffer.from(text), offset = String(size)
    size += buf.length
    data.push(buf)
    const blocks = []
    for (let i = 0; i < buf.length; i += 1024) blocks.push(digest(buf.subarray(i, i + 1024)))
    return { size: buf.length, offset, integrity: { algorithm: 'SHA256', hash: digest(buf), blockSize: 1024, blocks } }
  }
  const json = Buffer.from(JSON.stringify({ files: {
    'package.json': entry(pkg), lib: { files: { 'main.js': entry(main), 'preload-app.cjs': entry(pre) } },
    'other.txt': entry('unrelated'), 'unpacked.bin': { unpacked: true, size: 8 },
  } }))
  const header = Buffer.alloc(16 + Math.ceil(json.length / 4) * 4)
  ;[4, header.length - 8, header.length - 12, json.length].forEach((n, i) => header.writeUInt32LE(n, i * 4))
  json.copy(header, 16)
  return Buffer.concat([header, ...data])
}

function fixture(t, packed = false) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hall-patch-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const install = path.join(base, 'Programs', 'DeepSeek Harness')
  const resources = path.join(install, 'resources'), exe = path.join(install, 'DeepSeek Harness.exe')
  const dir = path.join(resources, 'app'), asarPath = path.join(resources, 'app.asar')
  const a = path.join(dir, 'lib/main.js'), b = path.join(dir, 'lib/preload-app.cjs'), manifest = path.join(dir, 'package.json')
  const backupDir = path.join(base, 'backup'), state = path.join(backupDir, 'patch-state.json')
  const profile = path.join(base, 'profiles/desktop/package.json')
  fs.mkdirSync(path.dirname(profile), { recursive: true })
  fs.writeFileSync(profile, JSON.stringify({ dsh: { profile: { bundles: ['dsh-isolated-workspaces', '@deepseek-ai/dsh-desktop-host'] } } }))
  fs.mkdirSync(resources, { recursive: true })
  fs.writeFileSync(exe, wire('00000000'))
  if (packed) fs.writeFileSync(asarPath, archive())
  else {
    fs.mkdirSync(path.dirname(a), { recursive: true })
    fs.writeFileSync(a, main); fs.writeFileSync(b, pre); fs.writeFileSync(manifest, pkg)
  }
  const opts = { mainHome: base, backupDir, asarPath: packed ? asarPath : dir }
  return { base, opts, a, b, exe, state, manifest, profile, asarPath, backupDir }
}

test('v6 unpacked coexists with external edits without false conflict and recognizes ready without local manifest', async t => {
  const { opts, base, a, b } = fixture(t)
  const backupDir = path.join(base, 'safety', 'workspaces-prior', 'desktop-rev' + REVISION)
  applyDesktopPatch({ ...opts, backupDir })
  assert.equal(fs.readFileSync(b, 'utf8'), pre, 'v6 never modifies preload-app.cjs')
  // Even without pointing to backupDir (e.g. after upgrading plugin directory), v6 unpacked stays ready!
  const probe = { ...opts, backupDir: undefined }
  assert.equal((await inspectPatchHealth(probe)).state, 'ready')
  // External third-party patch edits main.js -> STILL ready (true coexistence, zero false conflict!)
  fs.writeFileSync(a, '/* [dsh-purge] coexisting patch */\n' + fs.readFileSync(a, 'utf8'))
  const coex = await inspectPatchHealth(probe)
  assert.equal(coex.state, 'ready')
  // Uninstalling uses marker-strip and preserves external edits 100%
  const unpatched = unpatchDesktop({ ...opts, backupDir })
  assert.equal(unpatched.files['lib/main.js'].strategy, 'marker-strip')
  assert.equal(fs.readFileSync(a, 'utf8'), '/* [dsh-purge] coexisting patch */\n' + main)
  assert.equal(fs.readFileSync(b, 'utf8'), pre)
})

for (const layout of ['unpacked', 'asar']) {
  test(`${layout}: read-only probe, install, idempotence, force, byte restore (zero preload edits)`, async t => {
    const { opts, a, b, asarPath, backupDir, profile } = fixture(t, layout === 'asar')
    const probe = await inspectPatchHealth(opts)
    assert.deepEqual(Object.keys(probe).sort(), ['details', 'layout', 'revision', 'state', 'suggestion', 'version'])
    assert.equal(probe.layout, layout); assert.equal(probe.state, 'missing')
    assert.equal(fs.existsSync(backupDir), false)
    const first = applyDesktopPatch(opts)
    assert.equal(first.alreadyPatched, false)
    assert.equal(applyDesktopPatch(opts).alreadyPatched, true)
    assert.equal(applyDesktopPatch({ ...opts, force: true }).upgradedFromPrevious, true)
    const ready = await inspectPatchHealth(opts)
    assert.equal(ready.state, 'ready'); assert.equal(ready.revision, String(REVISION))
    assert.equal(ready.version, '0.3.0-rc.5')
    if (layout === 'asar') {
      assert.equal(readAsarEntryUtf8(asarPath, 'other.txt'), 'unrelated')
      assert.equal(readAsarEntryUtf8(asarPath, 'lib/preload-app.cjs'), pre, 'ASAR preload-app.cjs stays untouched')
    } else {
      assert.equal(fs.readFileSync(b, 'utf8'), pre, 'Unpacked preload-app.cjs stays untouched')
    }
    fs.writeFileSync(profile, '{}')
    assert.equal((await inspectPatchHealth(opts)).state, 'conflict')
    assert.equal(unpatchDesktop(opts).verified, true)
    assert.equal(unpatchDesktop(opts).alreadyClean, true)
    if (layout === 'asar') assert.deepEqual(fs.readFileSync(asarPath), archive())
    else { assert.equal(fs.readFileSync(a, 'utf8'), main); assert.equal(fs.readFileSync(b, 'utf8'), pre) }
  })
}

test('future official version works automatically via AST weaving; broken anchors, damaged markers, bad Fuses rejected', async t => {
  const { opts, base, exe, manifest, a, asarPath, backupDir } = fixture(t)
  // Newer official version (e.g. rc.9) with compatible AST structure is supported automatically!
  fs.writeFileSync(manifest, pkg.replace('rc.5', 'rc.9'))
  assert.equal((await inspectPatchHealth(opts)).state, 'missing')
  // Unsupported package name is refused as outdated
  fs.writeFileSync(manifest, JSON.stringify({ name: 'other-app', version: '1.0.0', main: 'lib/main.js' }))
  assert.equal((await inspectPatchHealth(opts)).state, 'outdated')
  assert.throws(() => applyDesktopPatch(opts), /dsh-desktop/)
  fs.writeFileSync(manifest, pkg)
  for (const bits of ['00001000', '00000', '0000r000']) {
    fs.writeFileSync(exe, wire(bits))
    assert.throws(() => applyDesktopPatch(opts), /Fuse/)
  }
  fs.writeFileSync(exe, wire('00000000'))
  fs.appendFileSync(a, BEGIN)
  assert.equal(checkDesktopPatchStatus(opts).state, 'conflict')
  assert.throws(() => applyDesktopPatch(opts)); assert.throws(() => unpatchDesktop(opts))
  fs.writeFileSync(asarPath, archive())
  const script = fileURLToPath(new URL('../tools/patch-desktop.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script, '--status', '--backup-dir', backupDir], { encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: base } })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).state, 'conflict')
  assert.equal(fs.existsSync(backupDir), false)
  assert.equal(fs.readFileSync(a, 'utf8'), main + BEGIN)
})

test('unpacked: external overwrite allows clean rebase (missing -> ready) and legacy rev.5 migrates cleanly to v6', t => {
  const { opts, a, b, state } = fixture(t)
  applyDesktopPatch(opts)
  // Simulate another patch completely overwriting main.js (wiping our tail hook)
  const newMain = '/* external full overwrite */\n' + main
  fs.writeFileSync(a, newMain)
  // State is missing (NOT conflict), allowing immediate clean rebase!
  assert.equal(checkDesktopPatchStatus(opts).state, 'missing')
  const rebased = applyDesktopPatch(opts)
  assert.equal(rebased.ok, true)
  assert.equal(checkDesktopPatchStatus(opts).state, 'ready')
  assert.ok(fs.readFileSync(a, 'utf8').includes('/* external full overwrite */'))
  unpatchDesktop(opts)
  assert.equal(fs.readFileSync(a, 'utf8'), newMain)

  // Simulate legacy rev.5 (both main.js and preload-app.cjs marked) migrating automatically to v6
  const legacyBlock = `${BEGIN}/* dsh-workspaces-patch-rev:5 *//* legacy */${END}`
  fs.writeFileSync(a, legacyBlock + newMain)
  fs.writeFileSync(b, legacyBlock + pre)
  const rec = JSON.parse(fs.readFileSync(state, 'utf8'))
  rec.patchRevision = 5
  rec.files['lib/main.js'].patchedSha256 = digest(fs.readFileSync(a, 'utf8'))
  rec.files['lib/preload-app.cjs'].patchedSha256 = digest(fs.readFileSync(b, 'utf8'))
  fs.writeFileSync(state, JSON.stringify(rec))
  assert.equal(checkDesktopPatchStatus(opts).state, 'outdated')
  const migrated = applyDesktopPatch(opts)
  assert.equal(migrated.ok, true)
  assert.equal(migrated.upgradedFromPrevious, true)
  assert.equal(checkDesktopPatchStatus(opts).state, 'ready')
  assert.equal(fs.readFileSync(b, 'utf8'), pre, 'migration to v6 strips legacy preload markers cleanly')
  assert.ok(fs.readFileSync(a, 'utf8').includes('/* external full overwrite */'), 'migration preserves external patches')
  assert.equal(fs.readFileSync(a, 'utf8').split(BEGIN).length, 2, 'only 1 v6 tail hook block remains in main.js')
})

test('cross-installation, corrupt backups never overwrite files', async t => {
  const { opts, state, a, b, backupDir } = fixture(t)
  const other = fixture(t)
  const { unpackedOrigDir } = applyDesktopPatch(opts)
  const snapshot = () => [a, b, other.a, other.b].map(sha256File)
  const original = snapshot()
  assert.throws(() => applyDesktopPatch({ ...other.opts, backupDir }))
  fs.writeFileSync(path.join(unpackedOrigDir, 'preload-app.cjs'), 'corrupted')
  assert.throws(() => unpatchDesktop(opts)); assert.throws(() => applyDesktopPatch(opts))
  fs.writeFileSync(state, '{secret-fixture-text')
  const result = await inspectPatchHealth(opts)
  assert.equal(result.state, 'conflict')
  assert.doesNotMatch(JSON.stringify(result), /secret-fixture-text|hall-patch-/)
  assert.deepEqual(snapshot(), original)
})

test('ASAR: reject drift, retain old backup and refuse an invalid archive header', t => {
  const { opts, asarPath, state } = fixture(t, true)
  const { backupAsar } = applyDesktopPatch(opts)
  const hash = sha256File(state)
  fs.appendFileSync(asarPath, 'post-install change')
  const changed = sha256File(asarPath)
  assert.throws(() => unpatchDesktop(opts)); assert.throws(() => applyDesktopPatch({ ...opts, force: true }))
  assert.equal(sha256File(asarPath), changed)
  fs.writeFileSync(asarPath, Buffer.alloc(16, 255))
  assert.throws(() => unpatchDesktop(opts), /ASAR/)
  assert.equal(sha256File(state), hash)
  assert.deepEqual(fs.readFileSync(backupAsar), archive())
})

test('unknown installation, stale lock and bad ASAR block metadata never start an install', async t => {
  const { opts, asarPath, base, backupDir } = fixture(t, true)
  assert.equal((await inspectPatchHealth({ ...opts, asarPath: path.join(base, 'missing.asar') })).state, 'unknown')
  fs.mkdirSync(backupDir)
  const lock = path.join(backupDir, '.desktop-patch.lock')
  fs.writeFileSync(lock, 'fixture')
  assert.throws(() => applyDesktopPatch(opts))
  assert.equal(fs.readFileSync(lock, 'utf8'), 'fixture')
  fs.unlinkSync(lock)
  const corrupt = archive()
  const idx = corrupt.indexOf('"blocks":["') + '"blocks":["'.length
  assert.ok(idx > 16)
  corrupt[idx] = corrupt[idx] === 48 ? 49 : 48
  fs.writeFileSync(asarPath, corrupt)
  assert.throws(() => applyDesktopPatch(opts), /ASAR/)
  assert.deepEqual(fs.readFileSync(asarPath), corrupt)
  assert.deepEqual(fs.readdirSync(backupDir), [])
})

test('manifest publish failure restores target and leaves no orphan backups', t => {
  const { opts, a, b, state, backupDir } = fixture(t)
  const link = fs.linkSync
  t.mock.method(fs, 'linkSync', (from, to) => {
    if (to === state) throw Error('manifest publish failed')
    return link(from, to)
  })
  assert.throws(() => applyDesktopPatch(opts), /manifest publish failed/)
  assert.equal(fs.readFileSync(a, 'utf8'), main)
  assert.equal(fs.readFileSync(b, 'utf8'), pre)
  assert.deepEqual(fs.readdirSync(backupDir), [])
})
