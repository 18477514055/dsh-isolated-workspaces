import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { parse, stringify } from 'yaml'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createResourceCenter } from '../lib/resource-center.js'
import { createPoolInstaller } from '../lib/pool-installer.js'
import { createPoolUpdates } from '../lib/pool-updates.js'
import { getPoolPackageEntry, verifyPoolVersion } from '../lib/pool-store.js'
import { WorkspaceRegistry } from '../lib/registry.js'

const actor = { id: 'main', human: true, hall: true, delegated: false }
const name = 'dsh-community-water', dev = 'dsh-local-water', original = '1.2.0', newer = '1.10.0'
const manifest = (name, version) => ({ name, version, type: 'module', main: './index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } })
const readVersion = dir => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version
const write = (file, value) => fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
function plugin(dir, name, version) {
  fs.mkdirSync(dir, { recursive: true })
  write(path.join(dir, 'package.json'), manifest(name, version))
  write(path.join(dir, 'index.js'), `export const release = '${version}'\nexport function apply() {}\n`)
  write(path.join(dir, 'cordis.patch.yml'), `- insert:\n    - id: ${name}\n      name: ${name}\n`)
}
const select = (r, source) => r.items.find(x => x.sourceId === source && x.name === name)
const command = (item, action, enabled) => ({ id: item.id, stamp: item.stamp, proof: item.proof,
  action, version: item.latest, confirmed: true, enabled })

async function setup(t, withPool = false) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-190-updates-')))
  const home = path.join(root, 'main'), profile = path.join(home, 'profiles', 'desktop')
  const modules = path.join(profile, 'node_modules'), entry = path.join(modules, name)
  const services = []
  t.after(() => { for (const s of services) s.dispose(); safeRemoveDir(root) })
  plugin(entry, name, original)
  const sourceDir = path.join(root, 'developer')
  plugin(sourceDir, dev, original)
  fs.symlinkSync(sourceDir, path.join(modules, dev), process.platform === 'win32' ? 'junction' : 'dir')
  write(path.join(profile, 'package.json'), { name: 'dsh-profile-desktop', private: true,
    dependencies: { [name]: '^1.2.0', [dev]: 'link:../../../developer' }, dsh: { profile: { bundles: [dev] } } })
  write(path.join(profile, 'cordis.patch.yml'), '[]\n')
  const registry = new WorkspaceRegistry({ mainHome: home })
  const facts = { busy: false, latest: newer, lookups: 0, stages: 0, localLookup: false }
  const center = createResourceCenter({ registry, mainHome: home, activity: () => facts.busy })
  async function npmInfo(source, requested) {
    facts.lookups++
    if (source === dev) facts.localLookup = true
    if (facts.reject) throw Error('REDACTION_SENTINEL')
    const version = requested === 'latest' ? facts.latest : requested
    const registry = 'https://registry.npmjs.org'
    return { source, version, registry, repository: facts.repo || 'water/water',
      integrity: 'sha512-' + Buffer.alloc(64, facts.changed ? 1 : 2).toString('base64'),
      tarball: `${registry}/${source}/-/${source}-${version}.tgz`, dsh: manifest(source, version).dsh }
  }
  async function stageNpm(info, dir) {
    facts.stages++
    const packageDir = path.join(dir, 'node_modules', info.source)
    plugin(packageDir, info.source, info.version)
    if (facts.onStage) await facts.onStage(info)
    return { packageDir }
  }
  const installer = createPoolInstaller({ mainHome: home, registry, center, loadDeps: () => ({ npmInfo, stageNpm }) })
  if (withPool) {
    const preview = await installer.preview({ kind: 'plugin', source: name, version: original })
    assert.equal((await installer.install({ token: preview.token })).ok, true)
  }
  const env = { mainHome: home, registry, center, installer, stageNpm, npmInfo, mainBusy: async () => facts.busy }
  function open() {
    const service = createPoolUpdates(env)
    services.push(service)
    return { service, run: body => service.run(body, actor) }
  }
  return { ...open(), open, env, center, registry, facts, entry, profile, root, home, sourceDir }
}

test('Hall-only checks separate main and pool; exact update preserves other source, disabled state, backup and development links', async t => {
  const e = await setup(t, true)
  for (const bad of [{ hall: false }, { delegated: true }, { human: false }, { id: 'not-main' }]) {
    assert.equal((await e.service.run({ action: 'check', ...actor }, { ...actor, ...bad })).code, 'forbidden')
  }
  assert.equal((await e.run({ action: 'tick' })).ok, false)
  const result = await e.run({ action: 'check' })
  assert.equal(result.ok, true)
  const main = select(result, 'main'), pool = select(result, 'pool')
  assert.equal(main.available, true); assert.equal(pool.available, true)
  assert.equal(e.facts.localLookup, false)
  assert.equal((await e.run({ ...command(main, 'update'), id: pool.id })).ok, false)
  assert.equal((await e.run({ ...command(main, 'update'), confirmed: false })).ok, false)
  const installed = await e.run(command(main, 'update'))
  assert.equal(installed.ok, true)
  assert.equal(readVersion(e.entry), newer)
  const backup = path.join(path.dirname(e.entry), '.community-backup-' + select(installed, 'main').backupId)
  assert.equal(readVersion(backup), original)
  const desktop = JSON.parse(fs.readFileSync(path.join(e.profile, 'package.json'), 'utf8'))
  assert.equal(desktop.dependencies[name], newer)
  assert.equal(desktop.dsh.profile.bundles.includes(name), false)
  assert.equal(readVersion(e.sourceDir), original)
  assert.equal(e.center.get(pool.id, { human: true }).version, original)
  assert.equal((await e.run(command(main, 'update'))).ok, false)
})

test('Busy main queues a pinned release; cancellation, restart, idle commit and opt-in persist without changing the pool', async t => {
  const e = await setup(t)
  e.facts.busy = true
  const main = select(await e.run({ action: 'check' }), 'main')
  assert.equal(select(await e.run(command(main, 'update')), 'main').queued, true)
  assert.equal(e.facts.stages, 0)
  assert.equal(select(await e.run(command(main, 'cancel')), 'main').queued, false)
  assert.equal(select(await e.run(command(main, 'auto', true)), 'main').auto, true)
  await e.service.start(); await e.service.start()
  assert.equal(select(await e.run({ action: 'list' }), 'main').queued, true)
  assert.equal(e.facts.stages, 0)
  e.service.dispose()
  assert.equal((await e.run({ action: 'check' })).ok, false)
  const next = e.open()
  e.facts.busy = false
  await next.service.start()
  assert.equal(readVersion(e.entry), newer)
  const after = select(await next.run({ action: 'list' }), 'main')
  assert.equal(after.auto, true)
  assert.equal(after.queued, false)
  assert.equal(select(await next.run(command(after, 'auto', false)), 'main').auto, false)
  assert.equal(e.center.internal.poolList({ kind: 'plugin' }).length, 0)
})

test('Pool opt-in switches an immutable release while busy and keeps the exact previous bytes', async t => {
  const e = await setup(t, true)
  const pool = select(await e.run({ action: 'check' }), 'pool')
  const spaceDir = path.join(e.root, 'workspace')
  fs.mkdirSync(spaceDir)
  const space = e.registry.create({ name: 'Usage', primaryDir: spaceDir })
  assert.equal(e.center.apply({ action: 'bind', id: pool.id, targetId: space.id, mode: 'shared' }).ok, true)
  const before = getPoolPackageEntry(e.home,pool.id).currentVersionId
  e.facts.busy = true
  assert.deepEqual(e.center.internal.references(pool.id).busy,[space.id])
  assert.equal((await e.run(command(pool, 'auto', true))).ok, true)
  await e.service.start()
  const switched = select(await e.run({ action: 'list' }), 'pool')
  assert.equal(switched.pending,''); assert.equal(switched.current,newer)
  assert.equal(switched.queued,false)
  assert.notEqual(getPoolPackageEntry(e.home,pool.id).currentVersionId,before)
  assert.equal(readVersion(path.join(verifyPoolVersion(e.home,before).dir,'node_modules',name)),original)
  assert.equal((await e.run(command(pool, 'update'))).ok, false)
  e.facts.busy = false
  assert.deepEqual(e.center.settle({ [space.id]: false }).settled,[])
  const done = select(await e.run({ action: 'list' }), 'pool')
  assert.equal(done.current, newer); assert.equal(done.auto, true)
  const active = getPoolPackageEntry(e.home, pool.id)
  const verified = verifyPoolVersion(e.home, active.currentVersionId)
  assert.equal(readVersion(path.join(verified.dir, 'node_modules', name)), newer)
  assert.equal(readVersion(e.entry), original)
})

test('Tamper, metadata change, lookup failure, stale opt-in and concurrent/disposed work fail closed', async t => {
  const e = await setup(t)
  const main = select(await e.run({ action: 'check' }), 'main')
  e.facts.changed = true
  assert.equal((await e.run(command(main, 'update'))).code, 'origin')
  e.facts.reject = true
  const failed = await e.run({ action: 'check', id: main.id, stamp: main.stamp })
  assert.equal(failed.code, 'lookup')
  assert.equal(JSON.stringify(failed).includes('REDACTION_SENTINEL'), false)
  e.facts.reject = false; e.facts.changed = false
  const checked = select(await e.run({ action: 'check' }), 'main')
  write(path.join(e.entry, 'index.js'), 'local edits')
  assert.equal((await e.run(command(checked, 'update'))).code, 'modified')
  assert.match(select(await e.run({ action: 'list' }), 'main').error, /Local files differ/)
  assert.equal(fs.readFileSync(path.join(e.entry, 'index.js'), 'utf8') === 'local edits', true)
  plugin(e.entry, name, original)
  const retry = select(await e.run({ action: 'check' }), 'main')
  let concurrent, second = e.open()
  e.facts.onStage = async info => {
    if (info.version !== newer) return
    concurrent = await second.run({ action: 'check' })
    e.service.dispose()
  }
  assert.equal((await e.run(command(retry, 'update'))).ok, false)
  assert.equal(concurrent?.code, 'busy')
  assert.equal(readVersion(e.entry), original)
  plugin(e.entry, name, '1.3.0')
  assert.equal((await second.run(command(retry, 'auto', true))).ok, false)
})

function asPnpm(e) {
  const modules = path.dirname(e.entry), store = path.join(modules, '.pnpm')
  const previous = path.join(store, `${name}@${original}`, 'node_modules', name)
  fs.mkdirSync(path.dirname(previous), { recursive: true })
  fs.renameSync(e.entry, previous)
  fs.symlinkSync(previous, e.entry, process.platform === 'win32' ? 'junction' : 'dir')
  const helper = path.join(store, 'water-helper@1.0.0', 'node_modules', 'water-helper')
  fs.mkdirSync(helper, { recursive: true })
  write(path.join(helper, 'package.json'), { name: 'water-helper', version: '1.0.0' })
  fs.symlinkSync(helper, path.join(path.dirname(previous), 'water-helper'), process.platform === 'win32' ? 'junction' : 'dir')
  const withDep = dir => write(path.join(dir, 'package.json'), { ...manifest(name, readVersion(dir)), dependencies: { 'water-helper': '^1.0.0' } })
  withDep(previous)
  const stage = e.env.stageNpm
  e.env.stageNpm = async (...args) => {
    const staged = await stage(...args)
    withDep(staged.packageDir)
    return staged
  }
  write(path.join(modules, '.modules.yaml'), 'layoutVersion: 5\n')
  const linked = path.join(e.root, 'old-reader')
  fs.symlinkSync(previous, linked, process.platform === 'win32' ? 'junction' : 'dir')
  const locks = [path.join(e.profile, 'pnpm-lock.yaml'), path.join(store, 'lock.yaml')]
  const integrity = 'sha512-' + Buffer.alloc(64, 2).toString('base64')
  const raw = ["lockfileVersion: '9.0'", 'importers:', '  .:', '    dependencies:', `      ${name}:`,
    '        specifier: ^1.2.0', `        version: ${original}`, '      untouched:', '        specifier: 1.0.0',
    '        version: 1.0.0', `      ${dev}:`, '        specifier: link:../../../developer', '        version: link:../../../developer',
    'packages:', `  ${name}@${original}:`, `    resolution: {integrity: ${integrity}}`,
    '  untouched@1.0.0: {}', '  water-helper@1.0.0: {}', 'snapshots:', `  ${name}@${original}:`,
    '    dependencies:', '      water-helper: 1.0.0', '  untouched@1.0.0: {}', '  water-helper@1.0.0: {}', ''].join('\n')
  for (const file of locks) write(file, raw)
  return { locks, raw, linked, previous, store, helper }
}

test('pnpm v9 switches two successive releases and both locks, preserving other importers and existing readers', async t => {
  const e = await setup(t), fixture = asPnpm(e)
  for (const target of [newer, '1.12.0']) {
    e.facts.latest = target
    const checked = select(await e.run({ action: 'check' }), 'main')
    assert.equal(checked.available, true)
    const result = await e.run(command(checked, 'update'))
    assert.equal(result.ok, true)
    assert.equal(fs.lstatSync(e.entry).isSymbolicLink(), true)
    assert.equal(readVersion(e.entry), target)
    assert.equal(readVersion(fixture.previous), original)
    assert.equal(readVersion(fixture.linked), original)
    for (const reader of [fixture.linked, e.entry]) {
      const dep = path.join(path.dirname(fs.realpathSync.native(reader)), 'water-helper')
      assert.equal(fs.realpathSync.native(dep) === fixture.helper, true)
    }
    for (const file of fixture.locks) {
      const lock = parse(fs.readFileSync(file, 'utf8'))
      assert.equal(lock.importers['.'].dependencies[name].specifier, target)
      assert.equal(lock.importers['.'].dependencies[name].version, target)
      assert.equal(lock.importers['.'].dependencies.untouched.version, '1.0.0')
      assert.equal(Object.hasOwn(lock.snapshots, `${name}@${target}`), true)
      assert.equal(Object.hasOwn(lock.packages, `${name}@${original}`), true)
      assert.equal(Object.hasOwn(lock.packages, `${name}@${target}`), true)
      const backup = file + '.community-backup-' + select(result, 'main').backupId
      assert.equal(fs.statSync(backup).isFile(), true)
    }
  }
})

test('Divergent pnpm locks fail before touching package, links or either registry snapshot', async t => {
  const e = await setup(t), fixture = asPnpm(e)
  const bad = fixture.raw.replace('specifier: ^1.2.0', 'specifier: ^1.3.0')
  write(fixture.locks[1], bad)
  const checked = select(await e.run({ action: 'check' }), 'main')
  assert.equal((await e.run(command(checked, 'update'))).code, 'lock')
  assert.equal(fs.realpathSync.native(e.entry) === fixture.previous, true)
  assert.equal(readVersion(e.entry), original)
  assert.equal(fs.existsSync(path.join(fixture.store, `${name}@${newer}`)), false)
  assert.equal(fs.readFileSync(fixture.locks[0], 'utf8') === fixture.raw, true)
  assert.equal(fs.readFileSync(fixture.locks[1], 'utf8') === bad, true)
})

test('A failed second lock swap restores the first lock, the desktop entry and the original pin', async t => {
  const e = await setup(t), fixture = asPnpm(e)
  const checked = select(await e.run({ action: 'check' }), 'main')
  const rename = fs.renameSync
  let rejected = false
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (!rejected && to === fixture.locks[1]) { rejected = true; throw Error('fixture write failure') }
    return rename(from, to)
  })
  const result = await e.run(command(checked, 'update'))
  assert.equal(rejected, true); assert.equal(result.ok, false)
  assert.equal(fs.realpathSync.native(e.entry) === fixture.previous, true)
  assert.equal(JSON.parse(fs.readFileSync(path.join(e.profile, 'package.json'), 'utf8')).dependencies[name], '^1.2.0')
  for (const file of fixture.locks) assert.equal(fs.readFileSync(file, 'utf8') === fixture.raw, true)
  assert.equal(readVersion(fixture.helper), '1.0.0')
  assert.equal(fs.existsSync(path.join(fixture.store, `${name}@${newer}`)), false)
})

function asHoisted(e, { nested = true } = {}) {
  const modules = path.dirname(e.entry), store = path.join(modules, '.pnpm')
  fs.mkdirSync(store)
  const peer = '@deepseek-ai/schemastery', peerVersion = '3.20.1', peerKey = `${peer}@${peerVersion}`
  const suffix = `(${peerKey})`, key = v => `${name}@${v}${suffix}`
  const dep = 'water-helper', helper = path.join(e.entry, 'node_modules', dep), shared = path.join(modules, dep)
  const localRef = nested ? '2.0.0' : '1.0.0'
  const dependency = (folder, name, version, body) => {
    fs.mkdirSync(folder, { recursive: true })
    write(path.join(folder, 'package.json'), { name, version, main: 'index.js' })
    write(path.join(folder, 'index.js'), body)
  }
  dependency(shared, dep, '1.0.0', 'shared')
  dependency(path.join(modules, peer), peer, peerVersion, 'peer')
  if (nested) {
    dependency(helper, dep, localRef, 'nested-original')
    fs.linkSync(path.join(helper, 'index.js'), path.join(e.root, 'store-hardlink'))
  }
  const pkg = version => ({ ...manifest(name, version), dependencies: { [dep]: '^' + localRef },
    peerDependencies: { [peer]: '^3.20.0' }, optionalDependencies: { 'water-optional': '1.0.0' } })
  write(path.join(e.entry, 'package.json'), pkg(original))
  const stage = e.env.stageNpm
  e.env.stageNpm = async (...args) => {
    const staged = await stage(...args), version = readVersion(staged.packageDir)
    const doc = pkg(version)
    if (version !== original && e.facts.differentGraph) doc.dependencies[dep] = '^4.0.0'
    write(path.join(staged.packageDir, 'package.json'), doc)
    // npm may have resolved an unrelated copy. The pnpm graph wins.
    dependency(path.join(staged.packageDir, 'node_modules', dep), dep, '3.0.0', 'npm-resolution')
    return staged
  }
  const workspace = path.join(e.profile, 'pnpm-workspace.yaml')
  write(workspace, stringify({ packages: ['.'], nodeLinker: 'hoisted', autoInstallPeers: false,
    minimumReleaseAgeExclude: [name], allowBuilds: { helper: false }, trustLockfile: true }))
  const locks = [path.join(e.profile, 'pnpm-lock.yaml'), path.join(store, 'lock.yaml')]
  const integrity = 'sha512-' + Buffer.alloc(64, 2).toString('base64')
  const state = { lockfileVersion: '9.0', settings: { autoInstallPeers: false },
    importers: { '.': { dependencies: { [name]: { specifier: '^1.2.0', version: original + suffix },
      [peer]: { specifier: peerVersion, version: peerVersion }, [dev]: { specifier: 'link:../../../developer', version: 'link:../../../developer' } } } },
    packages: { [`${name}@${original}`]: { resolution: { integrity }, peerDependencies: { [peer]: '^3.20.0' } },
      [peerKey]: {}, [`${dep}@1.0.0`]: {}, [`${dep}@2.0.0`]: {}, 'water-optional@1.0.0': {} },
    snapshots: { [key(original)]: { dependencies: { [dep]: localRef, [peer]: peerVersion }, optionalDependencies: { 'water-optional': '1.0.0' } },
      [peerKey]: {}, [`${dep}@1.0.0`]: {}, [`${dep}@2.0.0`]: {}, 'water-optional@1.0.0': { optional: true } } }
  const file = path.join(modules, '.modules.yaml')
  const meta = { layoutVersion: 5, nodeLinker: 'hoisted', virtualStoreDir: '.pnpm', included: { dependencies: true },
    hoistedLocations: { [key(original)]: [`node_modules\\${name}`], [peerKey]: ['node_modules\\@deepseek-ai\\schemastery'],
      [`${dep}@1.0.0`]: [`node_modules\\${dep}`], ...(nested ? { [`${dep}@2.0.0`]: [`node_modules\\${name}\\node_modules\\${dep}`] } : {}) },
    skipped: ['water-optional@1.0.0'] }
  for (const lock of locks) write(lock, stringify(state))
  write(file, stringify(meta))
  const files = [...locks, file, path.join(e.profile, 'package.json'), workspace]
  const raw = files.map(file => fs.readFileSync(file, 'utf8'))
  return { key, suffix, helper, shared, peerKey, workspace, locks, file, files, raw, meta }
}

test('Hoisted v9: two upgrades preserve peer selectors, physical nested dependencies and all other locations', async t => {
  const e = await setup(t), f = asHoisted(e)
  let previous = original
  for (const target of [newer, '1.12.0']) {
    e.facts.latest = target
    const checked = select(await e.run({ action: 'check' }), 'main')
    assert.equal(checked.available, true)
    const result = await e.run(command(checked, 'update'))
    assert.equal(result.ok, true)
    const backupId = select(result, 'main').backupId
    const backup = path.join(path.dirname(e.entry), '.community-backup-' + backupId)
    assert.equal(fs.lstatSync(e.entry).isSymbolicLink(), false)
    assert.equal(readVersion(e.entry), target); assert.equal(readVersion(backup), previous)
    assert.equal(readVersion(path.join(backup, 'node_modules/water-helper')), '2.0.0')
    assert.equal(readVersion(f.helper), '2.0.0'); assert.equal(readVersion(f.shared), '1.0.0')
    assert.equal(fs.readFileSync(path.join(f.helper, 'index.js'), 'utf8'), 'nested-original')
    assert.equal(fs.lstatSync(path.join(f.helper, 'index.js')).nlink, 1)
    assert.equal(fs.readFileSync(path.join(e.root, 'store-hardlink'), 'utf8'), 'nested-original')
    for (const file of f.locks) {
      const lock = parse(fs.readFileSync(file, 'utf8'))
      assert.equal(lock.importers['.'].dependencies[name].version, target + f.suffix)
      assert.equal(lock.importers['.'].dependencies[name].specifier, target)
      assert.equal(lock.snapshots[f.key(target)].dependencies['water-helper'], '2.0.0')
      assert.equal(lock.snapshots[f.key(target)].optionalDependencies['water-optional'], '1.0.0')
      assert.equal(lock.importers['.'].dependencies[dev].version, 'link:../../../developer')
    }
    const data = parse(fs.readFileSync(f.file, 'utf8'))
    assert.equal(Object.hasOwn(data.hoistedLocations, f.key(previous)), false)
    assert.equal(data.hoistedLocations[f.key(target)][0], `node_modules\\${name}`)
    assert.equal(data.hoistedLocations[f.peerKey][0], f.meta.hoistedLocations[f.peerKey][0])
    assert.equal(data.hoistedLocations['water-helper@2.0.0'][0], f.meta.hoistedLocations['water-helper@2.0.0'][0])
    assert.equal(data.skipped[0], 'water-optional@1.0.0')
    assert.equal(fs.readFileSync(f.workspace, 'utf8') === f.raw.at(-1), true)
    for (const file of [...f.locks, f.file]) assert.equal(fs.statSync(file + '.community-backup-' + backupId).isFile(), true)
    previous = target
  }
})

test('Hoisted flat package keeps using the existing root and never imports the npm staging graph', async t => {
  const e = await setup(t), f = asHoisted(e, { nested: false })
  const checked = select(await e.run({ action: 'check' }), 'main')
  assert.equal((await e.run(command(checked, 'update'))).ok, true)
  assert.equal(readVersion(e.entry), newer)
  assert.equal(fs.existsSync(path.join(e.entry, 'node_modules')), false)
  assert.equal(readVersion(f.shared), '1.0.0')
})

test('Hoisted preserves JSON metadata and accepts a prebuilt release without running prepare or accepting new hooks', async t => {
  const e = await setup(t), f = asHoisted(e, { nested: false })
  write(f.file, { ...f.meta, virtualStoreDir: path.join(path.dirname(e.entry), '.pnpm') })
  const scripts = { prepare: 'exit 17' }
  const setScripts = (dir, scripts) => {
    const file = path.join(dir, 'package.json')
    write(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), scripts })
  }
  setScripts(e.entry, scripts)
  const stage = e.env.stageNpm
  let proposed
  e.env.stageNpm = async (...args) => {
    const result = await stage(...args)
    setScripts(result.packageDir, args[0].version === original ? scripts : proposed)
    return result
  }
  for (proposed of [{ prepare: 'exit 19' }, { ...scripts, postinstall: 'exit 21' }, scripts]) {
    const checked = select(await e.run({ action: 'check' }), 'main')
    const result = await e.run(command(checked, 'update'))
    assert.equal(result.ok, proposed === scripts)
    const current = proposed === scripts ? newer : original
    assert.equal(readVersion(e.entry), current)
    const meta = JSON.parse(fs.readFileSync(f.file, 'utf8'))
    assert.equal(meta.hoistedLocations[f.key(current)][0], `node_modules\\${name}`)
  }
})

test('Hoisted failed pin swap restores both locks, location index, nested package and prior hardlink', async t => {
  const e = await setup(t), f = asHoisted(e)
  const checked = select(await e.run({ action: 'check' }), 'main')
  const rename = fs.renameSync
  let refused = false
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (!refused && to === path.join(e.profile, 'package.json')) { refused = true; throw Error('fixture pin swap') }
    return rename(from, to)
  })
  assert.equal((await e.run(command(checked, 'update'))).ok, false)
  assert.equal(refused, true)
  for (const [i, file] of f.files.entries()) assert.equal(fs.readFileSync(file, 'utf8') === f.raw[i], true)
  assert.equal(readVersion(e.entry), original); assert.equal(readVersion(f.helper), '2.0.0')
  assert.equal(fs.lstatSync(path.join(f.helper, 'index.js')).nlink, 2)
})

test('Hoisted refuses ambiguous locations, a changed graph, wrong dependency version, redirected nested tree and non-root workspace', async t => {
  const e = await setup(t), f = asHoisted(e)
  async function denied() {
    const checked = select(await e.run({ action: 'check' }), 'main')
    const snapshots = f.files.map(p => fs.readFileSync(p, 'utf8'))
    assert.equal((await e.run(command(checked, 'update'))).code, 'lock')
    for (const [i, file] of f.files.entries()) assert.equal(fs.readFileSync(file, 'utf8') === snapshots[i], true)
    assert.equal(readVersion(e.entry), original)
  }
  write(f.file, stringify({ ...f.meta, hoistedLocations: { ...f.meta.hoistedLocations, 'other@1.0.0': ['node_modules/' + name] } }))
  await denied(); write(f.file, f.raw[2])
  write(f.file, stringify({ ...f.meta, virtualStoreDir: '../external-store' }))
  await denied(); write(f.file, f.raw[2])
  const changed = parse(f.raw[0])
  changed.snapshots['other@1.0.0'] = { dependencies: { [name]: original + f.suffix } }
  for (const file of f.locks) write(file, stringify(changed))
  await denied(); f.locks.forEach((file, i) => write(file, f.raw[i]))
  e.facts.differentGraph = true; await denied(); e.facts.differentGraph = false
  write(f.workspace, 'packages: [".", "other"]\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  await denied(); write(f.workspace, f.raw.at(-1))
  const manifestPath = path.join(f.helper, 'package.json'), prior = fs.readFileSync(manifestPath, 'utf8')
  write(manifestPath, { name: 'water-helper', version: '9.0.0' }); await denied(); write(manifestPath, prior)
  fs.symlinkSync(e.sourceDir, path.join(f.helper, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir')
  await denied(); assert.equal(readVersion(e.sourceDir), original)
})

test('Shipped updates panel preserves row identity, refreshes data without reload prompts and stays Hall-only', async t => {
  const client = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const src = client.slice(client.indexOf('function ResourceCenterPanel(props)'),client.indexOf('/* Legacy explicit shared-plugin migration panel'))
  const e = await setup(t)
  let reads = 0, lang = 'en'
  const Panel = new Function('React','h','roleText',src+'\nreturn ResourceCenterPanel;')(React,React.createElement,(zh,en)=>lang==='en'?en:zh)
  const request=async (route,body)=>{
    if (route==='/resource-center' && !body) { reads++;return {ok:true,rows:[]} }
    assert.equal(route,'/pool-updates');return e.run(body)
  }
  let view
  await act(async () => { view = create(React.createElement(Panel, { spaceId: '', request })) })
  t.after(async () => { await act(async()=>view.unmount()) })
  const content = n => typeof n==='string' ? n : n.children.map(content).join(' ')
  const panelText=()=>content(view.root.findByProps({'data-rc-updates':true}))
  assert.equal(reads,1)
  const click = action => act(async () => { await view.root.findByProps({ 'data-rc-action': 'updates-' + action }).props.onClick() })
  await click('open'); await click('check-all')
  const change = (key,value)=>act(async()=>view.root.findByProps({[key]:true}).props.onChange({target:{value}}))
  await change('data-update-source','pool')
  assert.equal(view.root.findAllByProps({'data-rc-action':'updates-apply'}).length,0)
  await change('data-update-source','main');await change('data-update-filter','available'); await click('apply')
  await change('data-update-filter','all')
  assert.equal(view.root.findAllByProps({'data-rc-action':'updates-confirm'}).length,0)
  await click('apply')
  assert.equal(readVersion(e.entry), original)
  assert.doesNotMatch(panelText(),/\p{Script=Han}/u)
  assert.equal(view.root.findByProps({'data-rc-action':'updates-confirm'}).props['data-rc-id'],`main:plugin:${name}`)
  await click('confirm')
  assert.equal(readVersion(e.entry), newer); assert.equal(reads, 2)
  assert.doesNotMatch(panelText(),/reload|restart required/i)
  lang = 'zh'
  await act(async () => view.update(React.createElement(Panel, { spaceId: '', request })))
  assert.match(panelText(),/资源更新/);assert.doesNotMatch(panelText(),/重载|请重启/)
  await act(async () => view.update(React.createElement(Panel, { spaceId: 'space', request })))
  assert.equal(view.root.findAllByProps({'data-rc-updates':true}).length,0)
})
