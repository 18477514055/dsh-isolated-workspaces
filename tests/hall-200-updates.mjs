import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createResourceCenter } from '../lib/resource-center.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { createPoolInstaller } from '../lib/pool-installer.js'
import { createPoolUpdates } from '../lib/pool-updates.js'
import { ensurePoolRoot, verifyPoolVersion } from '../lib/pool-store.js'
import { verifyPoolSkill } from '../lib/center-assets.js'

const actor = { id: 'main', hall: true, human: true, delegated: false }
const plugin = 'dsh-stream-test', mcp = 'local-stream', skill = 'stream-manual'
const original = '1.3.0', latest = '1.4.0', mcpSource = '@river/stream-server'
const commitA = 'a'.repeat(40), commitB = 'a'.repeat(12) + 'b'.repeat(28)
const digest = (algorithm, content) => algorithm + '-' + createHash(algorithm).update(content).digest('base64')
const read = file => fs.readFileSync(file, 'utf8')
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
function fixturePackage(dir, name, version) {
  const isMcp = name === mcpSource
  write(path.join(dir, 'package.json'), { name, version, type: 'module', main: './index.js',
    ...(isMcp ? { bin: { serve: './index.js' } } : { dsh: { bundle: { patch: './cordis.patch.yml' } } }) })
  write(path.join(dir, 'index.js'), `export const release = '${version}'\nexport function apply() {}\n`)
  if (!isMcp) write(path.join(dir, 'cordis.patch.yml'), `- insert:\n    - id: ${name}\n      name: ${name}\n`)
}
const batch = kind => ({ action: 'category-update', kind, confirmed: true })
const toggle = (kind, enabled) => ({ action: 'category-auto', kind, enabled, confirmed: true })
const undo = key => ({ action: 'rollback', key, confirmed: true })
const single = (item, action, enabled) => ({ action, id: item.id, stamp: item.stamp, proof: item.proof,
  version: item.latest, enabled, confirmed: true })
const byKind = (r, kind) => r.items.find(row => row.kind === kind && row.sourceId === 'pool')

// Network boundary only: real catalog, package store, snapshots, installer,
// desktop transactions, checksums, guards and restart persistence.
async function setup(t) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ws200-update-')))
  const profile = path.join(home, 'profiles', 'desktop'), manifest = path.join(profile, 'package.json')
  const desktop = path.join(profile, 'node_modules', plugin)
  const facts = { latest, branch: commitA, scope: false, busy: false, downloads: [], stages: [] }
  const services = []
  t.after(() => { for (const service of services) service.dispose(); safeRemoveDir(home) })
  fixturePackage(desktop, plugin, original)
  write(manifest, { name: 'dsh-profile-desktop', private: true, dependencies: { [plugin]: '^' + original },
    dsh: { profile: { bundles: [] } }, unrelated: 'never-log-this-value' })
  write(path.join(profile, 'cordis.patch.yml'), '[]\n')
  const registry = new WorkspaceRegistry({ mainHome: home })
  const center = createResourceCenter({ registry, mainHome: home, activity: () => facts.busy })
  const deps = {
    async npmInfo(source, requested) {
      const version = requested === 'latest' ? facts.latest : requested, registry = 'https://registry.npmjs.org'
      return { source, version, registry, integrity: digest('sha512', source + version),
        repository: version !== original && facts.changedRepo ? 'other/project' : 'river/project',
        tarball: `${registry}/${source}/-/${source.split('/').at(-1)}-${version}.tgz`,
        ...(source === mcpSource ? { bins: ['serve', 'other'] } : { dsh: { bundle: { patch: './cordis.patch.yml' } } }) }
    },
    async stageNpm(info, dir) {
      facts.stages.push(info.version)
      const packageDir = path.join(dir, 'node_modules', info.source)
      fixturePackage(packageDir, info.source, info.version)
      return { packageDir }
    },
    async inspectNpm(info, dir) {
      const bin = path.join(dir, 'node_modules', info.source, 'index.js')
      assert.match(read(bin), new RegExp(info.version))
      return { node: process.execPath, binPaths: { serve: bin } }
    },
    async probeScopedProtocol(_, name, cfg) {
      assert.equal(name, mcp); assert.equal(cfg.args[1], '--stdio'); assert.equal(cfg.cwd, home)
      facts.probes = (facts.probes || 0) + 1
      return { ok: true, declared: !facts.noScope }
    },
    async previewGithub(input) {
      assert.equal(input.version, 'stable'); assert.equal(input.source, 'river/manuals')
      const version = facts.branch
      return { ...input, ref: input.version, name: skill, version, integrity: digest('sha256', version), fileCount: 2 }
    },
    async downloadGithub(input) {
      assert.equal(input.integrity, digest('sha256', input.version))
      facts.downloads.push(input.version)
      return { content: `---\nname: ${skill}\ndescription: River notes\n---\nRelease ${input.version}\n`,
        resources: { 'notes.txt': Buffer.from(input.version === commitA && facts.wrongOld ? 'modified' : input.version) } }
    },
  }
  const installer = createPoolInstaller({ mainHome: home, registry, center, loadDeps: () => deps })
  const install = async input => {
    const plan = await installer.preview(input)
    return (await installer.install({ token: plan.token })).id
  }
  const open = () => {
    const service = createPoolUpdates({ mainHome: home, registry, center, installer, ...deps, mainBusy: async () => facts.busy })
    services.push(service)
    return { service, run: body => service.run(body, actor) }
  }
  const mcpInput = { kind: 'mcp', name: mcp, source: mcpSource, version: original, bin: 'serve', args: ['--stdio'], cwd: home }
  const skillInput = { kind: 'skill', name: skill, source: 'river/manuals', version: 'stable', path: 'docs' }
  const entry = id => center.internal.snapshot().entries[id]
  return { ...open(), open, facts, home, profile, manifest, desktop, center, registry, installer, install, mcpInput, skillInput, entry }
}

test('category precedence, manual update despite opt-out, exact MCP launch config and scope on rollback', async t => {
  const e = await setup(t), id = await e.install({ ...e.mcpInput, scopedProtocol: true })
  const initial = await e.run({ action: 'list' })
  assert.deepEqual(initial.categories, { plugin: false, mcp: false, skill: false })
  assert.equal((await e.run({ ...batch('mcp'), confirmed: false })).ok, false)
  assert.equal((await e.run(toggle('tool', true))).ok, false)
  assert.equal((await e.service.run(batch('mcp'), { ...actor, delegated: true })).ok, false)
  const row = byKind(await e.run(toggle('mcp', true)), 'mcp')
  assert.equal(row.auto, true)
  assert.equal(byKind(await e.run(single(row, 'auto', false)), 'mcp').auto, false)
  assert.equal(byKind(await e.run(toggle('mcp', true)), 'mcp').auto, true)
  await e.run(toggle('mcp', false))
  const updated = await e.run(batch('mcp'))
  assert.equal(updated.result.changed, 1); assert.equal(updated.result.failed, 0)
  const current = e.entry(id), pkg = current.payload.poolPackage
  assert.equal(pkg.bin, 'serve'); assert.deepEqual(pkg.args, ['--stdio']); assert.equal(pkg.cwd, e.home)
  assert.equal(current.version, latest); assert.equal(current.scopedProtocol, true)
  const { dir } = verifyPoolVersion(e.home, pkg.versionId, pkg.hash)
  assert.match(read(path.join(dir, 'node_modules', mcpSource, 'index.js')), /1\.4\.0/)
  const [event] = updated.history
  assert.equal(event.canRollback, true); assert.equal(event.auto, false)
  assert.equal(JSON.stringify(updated).includes(e.home), false)
  e.facts.noScope = true
  assert.equal((await e.run(undo(event.key))).ok, false); assert.equal(e.entry(id).version, latest)
  e.facts.noScope = false
  const result = await e.open().run(undo(event.key))
  assert.equal(result.ok, true); assert.equal(e.entry(id).version, original); assert.equal(e.entry(id).scopedProtocol, true)
  assert.equal(result.history[0].operation, 'rollback'); assert.equal(result.history[1].ok, false)
  assert.equal((await e.run(undo(event.key))).ok, false)
})

test('GitHub skill binds branch and full commit, verifies old bytes, restores archive even with identical 12-char prefix', async t => {
  const e = await setup(t), id = await e.install(e.skillInput)
  const before = e.entry(id)
  e.facts.branch = commitB; e.facts.wrongOld = true
  assert.equal((await e.run(batch('skill'))).result.failed, 1)
  assert.equal(e.entry(id).digest, before.digest)
  e.facts.wrongOld = false
  const row = byKind(await e.run({ action: 'check' }), 'skill')
  assert.equal(row.current, commitA); assert.equal(row.latest, commitB); assert.equal(row.available, true)
  const updated = await e.run(single(row, 'update'))
  assert.equal(updated.ok, true); assert.equal(e.entry(id).payload.sourceMeta.commit, commitB)
  assert.notEqual(e.entry(id).digest, before.digest)
  assert.equal(updated.history[0].canRollback, true)
  const oldFile = path.join(ensurePoolRoot(e.home), 'objects', createHash('sha256').update(id + '@' + before.digest).digest('hex') + '.json')
  const bytes = read(oldFile), bad = JSON.parse(bytes)
  bad.files['notes.txt'] = Buffer.from('tampered').toString('base64'); write(oldFile, bad)
  assert.equal((await e.run(undo(updated.history[0].key))).ok, false)
  assert.equal(e.entry(id).payload.sourceMeta.commit, commitB)
  write(oldFile, bytes)
  const back = await e.run(undo(updated.history[0].key))
  assert.equal(back.ok, true); assert.equal(e.entry(id).digest, before.digest)
  assert.equal(verifyPoolSkill(e.home, e.entry(id)), true)
  assert.equal((await e.run(batch('skill'))).result.changed, 1)
  assert.equal(e.entry(id).payload.sourceMeta.ref, 'stable')
})

test('busy readers retain immutable bytes; automatic updates skip only the reverted release and keep auto on', async t => {
  const e = await setup(t), id = await e.install({ kind: 'plugin', source: plugin, version: original })
  const item = byKind(await e.run({ action: 'check' }), 'plugin')
  await e.run(single(item, 'auto', true))
  const workspace = path.join(e.home, 'consumer'); fs.mkdirSync(workspace)
  const rec = e.registry.create({ name: 'Usage', primaryDir: workspace })
  assert.equal(e.center.apply({ action: 'bind', id, targetId: rec.id, mode: 'shared' }).ok, true)
  const prior = e.entry(id).payload.poolPackage
  e.facts.busy = true
  const refs = e.center.internal.references(id)
  assert.deepEqual(refs.busy, [rec.id]); assert.equal(refs.hold, false)
  await e.service.start(); e.service.dispose()
  assert.equal(e.entry(id).version, latest)
  const { dir } = verifyPoolVersion(e.home, prior.versionId, prior.hash)
  assert.match(read(path.join(dir, 'node_modules', plugin, 'index.js')), /1\.3\.0/)
  const second = e.open()
  e.facts.busy = false
  const [event] = (await second.run({ action: 'list' })).history
  assert.equal(event.auto, true); assert.equal(event.canRollback, true)
  assert.equal((await second.run(undo(event.key))).ok, true)
  await second.service.start(); second.service.dispose()
  const third = e.open(), after = await third.run({ action: 'list' })
  assert.equal(byKind(after, 'plugin').auto, true); assert.equal(e.entry(id).version, original)
  assert.equal(byKind(after, 'plugin').available, true)
  e.facts.latest = '1.5.0'; await third.run(toggle('plugin', true))
  await third.service.start()
  assert.equal(e.entry(id).version, '1.5.0')
})

test('deferred skill switches enter history only once their exact archived bytes become active', async t => {
  const e = await setup(t), id = await e.install(e.skillInput)
  const workspace = path.join(e.home, 'consumer'); fs.mkdirSync(workspace)
  const rec = e.registry.create({ name: 'Manual reader', primaryDir: workspace })
  assert.equal(e.center.apply({ action: 'bind', id, targetId: rec.id, mode: 'shared' }).ok, true)
  e.facts.busy = true; e.facts.branch = commitB
  assert.equal(e.center.internal.references(id).hold, true)
  const waiting = await e.run(batch('skill'))
  assert.deepEqual(waiting.history, []); assert.equal(byKind(waiting, 'skill').pending, commitB)
  assert.equal(e.entry(id).payload.sourceMeta.commit, commitA)
  e.facts.busy = false; assert.equal(e.center.settle({ [rec.id]: false }).ok, true)
  const second = e.open(), settled = await second.run({ action: 'list' })
  assert.equal(settled.history.length, 1); assert.equal(settled.history[0].to, commitB)
  assert.equal((await second.run(undo(settled.history[0].key))).ok, true)
  assert.equal(e.entry(id).payload.sourceMeta.commit, commitA)
})

test('managed plans reject switched origins, unrelated callers, replay, tampering and unmanaged imports', async t => {
  const e = await setup(t), id = await e.install(e.mcpInput)
  const ctx = { sessionId: 'owner' }, api = e.installer
  await api.defineMcp({ name: 'not-npm', command: 'local-command' })
  e.facts.changedRepo = true
  await assert.rejects(api.previewManagedUpdate(id, ctx))
  e.facts.changedRepo = false
  const plan = await api.previewManagedUpdate(id, ctx)
  assert.equal(plan.available, true); assert.equal(plan.latest, latest)
  await assert.rejects(api.updateManaged(plan, { sessionId: 'other' }))
  assert.equal((await api.validateManagedUpdate(plan, ctx)).ok, true)
  assert.equal((await api.updateManaged(plan, ctx)).ok, true)
  assert.equal((await e.run({ action: 'list' })).history[0].canRollback, true)
  await assert.rejects(api.updateManaged(plan, ctx))
  e.facts.latest = '1.5.0'
  const stale = await api.previewManagedUpdate(id, ctx)
  const pkg = e.entry(id).payload.poolPackage, { dir } = verifyPoolVersion(e.home, pkg.versionId, pkg.hash)
  write(path.join(dir, 'edited.txt'), 'local change')
  await assert.rejects(api.updateManaged(stale, ctx))
  const batchResult = await e.run(batch('mcp'))
  assert.equal(batchResult.result.failed, 1); assert.ok(batchResult.result.skipped >= 1)
  assert.equal(e.entry(id).version, latest); assert.equal(read(path.join(dir, 'edited.txt')), 'local change')
})

test('desktop reverses only the original pin, refuses manifest or backup edits, retains unrelated bytes', async t => {
  const e = await setup(t), raw = read(e.manifest)
  const result = await e.run(batch('plugin'))
  assert.equal(result.result.changed, 1)
  const [event] = result.history, { backupId } = result.items.find(i => i.sourceId === 'main' && i.name === plugin)
  assert.equal(event.canRollback, true)
  const journal = path.join(e.profile, `.community-backup-${backupId}.json`)
  assert.doesNotMatch(read(journal), /never-log-this-value/)
  assert.doesNotMatch(read(path.join(ensurePoolRoot(e.home), 'plugin-updates.json')), /never-log-this-value/)
  const pin = read(e.manifest)
  write(e.manifest, pin + '\n')
  assert.equal((await e.run(undo(event.key))).ok, false); assert.equal(read(e.manifest), pin + '\n')
  write(e.manifest, pin)
  const file = path.join(path.dirname(e.desktop), `.community-backup-${backupId}`, 'index.js'), old = read(file)
  write(file, 'edited')
  assert.equal((await e.run(undo(event.key))).ok, false); assert.equal(read(e.manifest), pin)
  write(file, old)
  assert.equal((await e.run(undo(event.key))).ok, true)
  assert.equal(read(e.manifest), raw); assert.equal(read(path.join(e.desktop, 'index.js')), old)
  assert.equal((await e.run(batch('plugin'))).result.changed, 1)
})

test('pnpm rollback compares both lock backups, restores original junction, allows verified same-release manual retry', async t => {
  const e = await setup(t), modules = path.dirname(e.desktop), store = path.join(modules, '.pnpm')
  const prior = path.join(store, `${plugin}@${original}`, 'node_modules', plugin)
  fs.mkdirSync(path.dirname(prior), { recursive: true }); fs.renameSync(e.desktop, prior)
  fs.symlinkSync(prior, e.desktop, process.platform === 'win32' ? 'junction' : 'dir')
  write(path.join(modules, '.modules.yaml'), 'layoutVersion: 5\n')
  const locks = [path.join(e.profile, 'pnpm-lock.yaml'), path.join(store, 'lock.yaml')]
  const key = `${plugin}@${original}`
  const raw = JSON.stringify({ lockfileVersion: '9.0', importers: { '.': { dependencies: {
    [plugin]: { specifier: '^' + original, version: original },
  } } }, packages: { [key]: { resolution: { integrity: digest('sha512', plugin + original) } } }, snapshots: { [key]: {} } })
  for (const file of locks) write(file, raw)
  const first = await e.run(batch('plugin'))
  assert.equal(first.result.changed, 1)
  const [event] = first.history, item = first.items.find(i => i.sourceId === 'main' && i.name === plugin)
  const backup = locks[1] + '.community-backup-' + item.backupId
  const installed = fs.realpathSync.native(e.desktop), pinned = locks.map(read)
  write(backup, raw + '\n')
  assert.equal((await e.run(undo(event.key))).ok, false)
  assert.deepEqual(locks.map(read), pinned); assert.equal(fs.realpathSync.native(e.desktop), installed)
  write(backup, raw)
  assert.equal((await e.run(undo(event.key))).ok, true)
  assert.deepEqual(locks.map(read), [raw, raw]); assert.equal(fs.realpathSync.native(e.desktop), prior)
  assert.equal((await e.run(batch('plugin'))).result.changed, 1)
  assert.equal(fs.realpathSync.native(e.desktop), installed); assert.deepEqual(locks.map(read), pinned)
})
