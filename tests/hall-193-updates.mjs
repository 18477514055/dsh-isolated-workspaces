import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { parse, stringify } from 'yaml'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { NAME, digest } from '../lib/hall/updates-package.js'
import { desktopPackage, upgradeDesktop, UnsupportedDesktopLock } from '../lib/pool-updates-main.js'

const old = '1.0.0', next = '1.0.1', helper = 'hall-helper', peer = 'hall-peer'
const suffix = `(${peer}@${old})`, key = v => `${NAME}@${v}${suffix}`
const ui = { source: 'ui' }, community = 'dsh-community-water'
const read = file => fs.readFileSync(file, 'utf8')
const write = (file, body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body))
}

// Only the updater's import.meta.url needs to be inside this temporary profile.
// Load its real shared lock planner (and dependencies) from the checkout.
function release(version, changes = {}) {
  const files = {
    'package.json': JSON.stringify({ name: NAME, version, type: 'module', main: 'lib/index.js',
      exports: { '.': './lib/index.js', './client': './lib/client.js' },
      dependencies: { [helper]: old }, peerDependencies: { [peer]: old },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } }, ...changes }),
    'lib/index.js': '// host', 'lib/client.js': '// browser', 'lib/hall/standalone.js': '// hall',
    'lib/hall/updates.client.js': '// panel', 'cordis.patch.yml': '[]',
    'lib/pool-updates-main.js': `export * from ${JSON.stringify(new URL('../lib/pool-updates-main.js', import.meta.url).href)}`,
  }
  for (const file of ['lib/fs-utils.js', 'lib/hall/updates-package.js', 'lib/hall/updates.js']) {
    files[file] = read(new URL('../' + file, import.meta.url))
  }
  return files
}
function archive(files) {
  const blocks = []
  for (const [file, body] of Object.entries(files)) {
    const data = Buffer.from(body), head = Buffer.alloc(512)
    head.write('package/' + file); head.write(data.length.toString(8), 124)
    head.fill(32, 148, 156); head.write('0', 156); head.write('ustar', 257)
    head.write(head.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0') + '\0', 148)
    blocks.push(head, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}

async function setup(t, changes) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hall-193-')))
  t.after(() => safeRemoveDir(home))
  const profile = path.join(home, 'profiles/desktop'), modules = path.join(profile, 'node_modules')
  const entry = path.join(modules, NAME), manifest = path.join(profile, 'package.json')
  const locks = [path.join(profile, 'pnpm-lock.yaml'), path.join(modules, '.pnpm/lock.yaml')]
  const meta = path.join(modules, '.modules.yaml'), workspace = path.join(profile, 'pnpm-workspace.yaml')
  const local = release(old), bytes = archive(release(next, changes)), integrity = digest(bytes)
  for (const [file, data] of Object.entries(local)) write(path.join(entry, file), data)
  for (const name of [helper, peer]) write(path.join(modules, name, 'package.json'), { name, version: old })
  write(manifest, { dependencies: { [NAME]: '^' + old, [peer]: old }, dsh: { profile: { bundles: [NAME] } }, untouched: 'not-in-journal' })
  write(workspace, stringify({ packages: ['.'], nodeLinker: 'hoisted', autoInstallPeers: false }))
  const state = { lockfileVersion: '9.0', settings: { autoInstallPeers: false },
    importers: { '.': { dependencies: { [NAME]: { specifier: '^' + old, version: old + suffix }, [peer]: { specifier: old, version: old } } } },
    packages: { [`${NAME}@${old}`]: { resolution: { integrity: digest(archive(local)) }, version: old, peerDependencies: { [peer]: old } },
      [`${helper}@${old}`]: {}, [`${peer}@${old}`]: {} },
    snapshots: { [key(old)]: { dependencies: { [helper]: old, [peer]: old } }, [`${helper}@${old}`]: {}, [`${peer}@${old}`]: {} } }
  for (const file of locks) write(file, stringify(state))
  write(meta, { layoutVersion: 5, nodeLinker: 'hoisted', virtualStoreDir: '.pnpm', hoistedLocations: {
    [key(old)]: [`node_modules/${NAME}`], [`${helper}@${old}`]: [`node_modules/${helper}`], [`${peer}@${old}`]: [`node_modules/${peer}`] } })
  const files = [...locks, meta, manifest, workspace, path.join(entry, 'package.json')]
  const snapshot = () => files.map(read), original = snapshot(), restarts = []
  const result = { home, profile, modules, locks, meta, entry, manifest, integrity, state, snapshot, original, restarts }
  t.mock.method(globalThis, 'fetch', async url => url.endsWith('.tgz') ? new Response(bytes) : Response.json({
    name: NAME, versions: { [next]: { name: NAME, version: next, dist: { integrity } } } }))
  const { createUpdates } = await import(pathToFileURL(path.join(entry, 'lib/hall/updates.js')))
  const api = createUpdates({ mainHome: home, isStandalone: true, async restartMain() {
    const lock = path.join(profile, '.hall-update.lock'), challenge = JSON.parse(read(path.join(lock, 'challenge.json')))
    restarts.push({ version: challenge.version, files: snapshot() })
    if (result.onRestart?.(challenge.version)) return { ok: false }
    write(path.join(lock, challenge.id), { version: challenge.version, pid: process.pid })
    return { ok: true, state: 'running', pid: process.pid }
  } })
  const check = () => api.dispatch({ action: 'check' }, ui)
  return Object.assign(result, { check, install: async plan => {
    const checked = plan || await check()
    assert.ok(checked.token, checked.blocked)
    return (await api.dispatch({ action: 'install', token: checked.token, confirm: true }, ui)).last
  } })
}

test('self-update commits both v9 locks and hoisted locations before restart, retaining exact rollback bytes', async t => {
  const f = await setup(t), result = await f.install()
  assert.equal(result.outcome, 'installed', JSON.stringify(result))
  assert.deepEqual(f.restarts, [{ version: next, files: f.snapshot() }])
  assert.equal(JSON.parse(read(f.manifest)).dependencies[NAME], next)
  for (const file of f.locks) {
    const lock = parse(read(file)), pkg = lock.packages[`${NAME}@${next}`]
    assert.deepEqual(lock.importers['.'].dependencies[NAME], { specifier: next, version: next + suffix })
    assert.equal(pkg.resolution.integrity, f.integrity); assert.equal(pkg.version, next)
    assert.deepEqual(lock.snapshots[key(next)], f.state.snapshots[key(old)])
  }
  const index = JSON.parse(read(f.meta)).hoistedLocations
  assert.equal(index[key(old)], undefined); assert.deepEqual(index[key(next)], [`node_modules/${NAME}`])
  assert.deepEqual(index[`${helper}@${old}`], [`node_modules/${helper}`])
  const backup = '.hall-backup-' + result.backupId
  for (const [i, file] of [...f.locks, f.meta].entries()) assert.equal(read(file + backup), f.original[i])
  assert.equal(read(path.join(f.modules, backup, 'package.json')), f.original.at(-1))
  assert.doesNotMatch(read(path.join(f.profile, backup + '.json')), /not-in-journal/)
})

test('self-update restores all original bytes before starting the previous host', async t => {
  const f = await setup(t)
  f.onRestart = v => v === next
  assert.equal((await f.install()).outcome, 'rolledBack')
  assert.deepEqual(f.restarts.map(r => r.version), [next, old])
  assert.deepEqual(f.restarts[1].files, f.original); assert.deepEqual(f.snapshot(), f.original)
})

test('a failed second lock, location or manifest swap undoes earlier writes without restart', async t => {
  const f = await setup(t), rename = fs.renameSync
  let reject
  t.mock.method(fs, 'renameSync', (a, b) => {
    if (b === reject) { reject = null; throw Error('fixture failure') }
    return rename(a, b)
  })
  for (const file of [f.locks[1], f.meta, f.manifest]) {
    reject = file
    assert.equal((await f.install()).outcome, 'rolledBack'); assert.equal(reject, null)
    assert.deepEqual(f.snapshot(), f.original); assert.deepEqual(f.restarts, [])
  }
})

test('a concurrent lock edit is never overwritten or reported as verified recovery', async t => {
  const f = await setup(t)
  f.onRestart = () => { fs.appendFileSync(f.locks[1], '\n# external change\n') }
  assert.equal((await f.install()).outcome, 'recoveryRequired')
  assert.match(read(f.locks[1]), /external change/)
  assert.equal(read(f.locks[0]), f.original[0]); assert.equal(read(f.meta), f.original[2])
  assert.ok(fs.existsSync(path.join(f.profile, '.hall-update.lock')))
})

test('a changed graph, incomplete locks, incompatible metadata or competing writer never falls back to pin-only', async t => {
  const f = await setup(t)
  const checked = await f.check()
  fs.appendFileSync(f.locks[0], '\n')
  assert.equal((await f.install(checked)).outcome, 'failed')
  write(f.locks[0], f.original[0])
  write(f.meta, { ...JSON.parse(f.original[2]), nodeLinker: 'isolated' })
  assert.match((await f.install()).error, /pnpm.*插件管理器/)
  write(f.meta, f.original[2]); fs.unlinkSync(f.locks[1])
  assert.match((await f.check()).blocked, /pnpm.*插件管理器/)
  write(f.locks[1], f.original[1])
  const busy = path.join(f.profile, 'lock'); fs.mkdirSync(busy)
  assert.match((await f.check()).blocked, /更新锁/); fs.rmdirSync(busy)
  f.state.snapshots[key(old)].dependencies[helper] = '9.0.0'
  for (const file of f.locks) write(file, stringify(f.state))
  const before = f.snapshot()
  assert.match((await f.install()).error, /pnpm.*插件管理器/)
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.restarts, [])
})

test('a different declared peer graph requires the plugin manager', async t => {
  const f = await setup(t, { peerDependenciesMeta: { [peer]: { optional: true } } })
  assert.match((await f.install()).error, /插件管理器/)
  assert.deepEqual(f.snapshot(), f.original); assert.deepEqual(f.restarts, [])
})

test('both updaters stop on an unrelated stale local link, even when both locks agree', async t => {
  const f = await setup(t), dev = 'dsh-local', source = path.join(f.home, 'dev')
  write(path.join(source, 'package.json'), { name: dev, version: old })
  fs.symlinkSync(source, path.join(f.modules, dev), process.platform === 'win32' ? 'junction' : 'dir')
  const plugin = (dir, version) => {
    const packageDir = path.join(dir, 'node_modules', community)
    write(path.join(packageDir, 'package.json'), { name: community, version, type: 'module', main: './index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } })
    write(path.join(packageDir, 'index.js'), 'export function apply() {}')
    write(path.join(packageDir, 'cordis.patch.yml'), `- insert:\n    - id: ${community}\n      name: ${community}\n`)
    return { packageDir }
  }
  const { packageDir } = plugin(f.profile, old), profile = JSON.parse(read(f.manifest))
  Object.assign(profile.dependencies, { [dev]: 'link:../../dev', [community]: old }); write(f.manifest, profile)
  const integrity = digest('community-old'), ref = `${community}@${old}`
  Object.assign(f.state.importers['.'].dependencies, { [dev]: { specifier: 'link:../../gone', version: 'link:../../gone' },
    [community]: { specifier: old, version: old } })
  f.state.packages[ref] = { resolution: { integrity } }; f.state.snapshots[ref] = {}
  for (const file of f.locks) write(file, stringify(f.state))
  const meta = JSON.parse(read(f.meta)); meta.hoistedLocations[ref] = ['node_modules/' + community]; write(f.meta, meta)
  const before = f.snapshot()
  assert.match((await f.install()).error, /依赖健康/)
  const env = { mainHome: f.home, mainBusy: async () => false, center: { get: () => ({ sourceId: 'main', bindings: [] }) },
    stageNpm: async (info, dir) => plugin(dir, info.version) }
  const update = () => upgradeDesktop(env, { id: 'water', name: community, stamp: desktopPackage(f.home, community).stamp },
    { version: old, integrity }, { version: next, integrity: digest('community-new') }, undefined, () => {})
  await assert.rejects(update(), UnsupportedDesktopLock)
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.restarts, [])
  assert.equal(JSON.parse(read(path.join(packageDir, 'package.json'))).version, old)
  f.state.importers['.'].dependencies[dev] = { specifier: 'link:../../dev', version: 'link:../../dev' }
  for (const file of f.locks) write(file, stringify(f.state))
  const busy = path.join(f.profile, 'lock'); fs.mkdirSync(busy)
  await assert.rejects(update(), UnsupportedDesktopLock); fs.rmdirSync(busy)
  assert.ok((await update()).backupId)
  assert.equal(JSON.parse(read(path.join(packageDir, 'package.json'))).version, next)
})
