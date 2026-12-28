import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { stringify } from 'yaml'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { assertDesktopHealth, inspectDesktopHealth } from '../lib/desktop-health.js'

const sri = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64')
const slash = value => value.replaceAll('\\', '/')
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value))
}
const junction = (target, at) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')

// No package manager, third-party tar reader, process execution or network.
function member(name, data) {
  const h = Buffer.alloc(512), body = Buffer.from(data)
  h.write(name)
  h.write(body.length.toString(8).padStart(11, '0'), 124)
  h.fill(32, 148, 156)
  h[156] = 48
  h.write('ustar', 257)
  h.write(h.reduce((n, b) => n + b, 0).toString(8).padStart(6, '0') + '\0 ', 148)
  return Buffer.concat([h, body, Buffer.alloc((512 - body.length % 512) % 512)])
}
function archive(name, version, duplicate = false) {
  const pkg = member('package/package.json', JSON.stringify({ name, version, scripts: { install: 'REDACTION_SENTINEL' } }))
  return gzipSync(Buffer.concat([member('package/lib/package.json', '{}'), pkg, duplicate ? pkg : Buffer.alloc(0), Buffer.alloc(1024)]))
}

function homeDir(t) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-193-health-')))
  t.after(() => safeRemoveDir(home))
  const profile = path.join(home, 'profiles', 'desktop'), nm = path.join(profile, 'node_modules')
  const manifest = path.join(profile, 'package.json'), locks = [path.join(profile, 'pnpm-lock.yaml'), path.join(nm, '.pnpm/lock.yaml')]
  return { home, profile, nm, manifest, locks }
}

function fixture(t) {
  const base = homeDir(t), { home, profile, nm, manifest, locks } = base
  const source = path.join(home, 'REDACTION_SENTINEL', '本地包 (1)'), entry = path.join(nm, 'dev')
  const pkg = { name: 'dev', version: '0.1.0-rc.1' }
  write(path.join(source, 'package.json'), pkg)
  write(path.join(source, 'index.js'), 'throw Error("REDACTION_SENTINEL")')
  fs.mkdirSync(nm, { recursive: true })
  junction(source, entry)
  const spec = 'link:' + source.replaceAll('/', '\\')
  const alias = 'npm:@scope/cli@2.0.0', pin = '1.2.3'
  const deps = { dev: spec, tool: alias, peer: pin }
  const importer = {
    dev: { specifier: 'link:./../../REDACTION_SENTINEL/本地包 (1)', version: 'link:' + slash(source) },
    tool: { specifier: alias, version: '@scope/cli@2.0.0' }, peer: { specifier: pin, version: pin + '(@scope/cli@2.0.0)' },
  }
  write(path.join(nm, 'tool/package.json'), { name: '@scope/cli', version: '2.0.0' })
  write(path.join(nm, 'peer/package.json'), { name: 'peer', version: pin })
  const lock = { lockfileVersion: '9.0', importers: { '.': { dependencies: importer } }, packages: {}, snapshots: {} }
  const paths = {}, keys = {}
  for (const [name, version] of [['one', '1.8.23'], ['@scope/two', '2.1.0']]) {
    const file = path.join(home, name + '.tgz'), bytes = archive(name, version)
    paths[name] = file
    write(file, bytes)
    write(path.join(nm, name, 'package.json'), { name, version })
    const specifier = 'file:' + slash(file), tarball = 'file:' + slash(path.relative(profile, file))
    const ref = name === 'one' ? tarball : specifier, key = `${name}@${ref}`
    keys[name] = key
    deps[name] = specifier
    importer[name] = { specifier, version: ref }
    lock.packages[key] = { resolution: { integrity: sri(bytes), tarball }, version }
    lock.snapshots[key] = {}
  }
  const data = { dependencies: deps, dsh: { profile: { bundles: ['dev', 'one', '@scope/core'] } } }
  write(manifest, data)
  locks.forEach((f, i) => write(f, stringify(lock) + `# lock ${i}\n`))
  const overlay = (value, files = locks) => new Map(files.map(file => [file, Buffer.from(stringify(value))]))
  const scan = options => inspectDesktopHealth(home, options)
  const report = (name, options) => scan(options).rows.find(row => row.name === name)
  return { ...base, source, entry, pkg, data, lock, importer, paths, keys, overlay, scan, report }
}

test('two local archives, path variants, a registry alias and peer suffixes validate without side effects', t => {
  const f = fixture(t)
  const files = [f.manifest, ...f.locks, ...Object.values(f.paths)]
  const before = files.map(file => fs.readFileSync(file))
  const result = f.scan()
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(typeof result.checkedAt, 'number')
  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.rows.map(r => [r.name, r.version, r.kind, r.enabled]), [
    ['dev', '0.1.0-rc.1', 'link', true], ['tool', '2.0.0', 'registry', false], ['peer', '1.2.3', 'registry', false],
    ['one', '1.8.23', 'file', true], ['@scope/two', '2.1.0', 'file', false],
  ])
  assert.doesNotMatch(JSON.stringify(result), /REDACTION_SENTINEL|sha512|tarball|node_modules|profiles/)
  assert.doesNotThrow(() => assertDesktopHealth(f.home))
  assert.deepEqual(files.map(file => fs.readFileSync(file)), before)
  assert.equal(fs.realpathSync.native(f.entry), f.source)
})

test('one or both stale link rows, overlay rescue preview, per-name exclusions and orphan rows', t => {
  const f = fixture(t)
  f.importer.dev.specifier = f.importer.dev.version = 'link:../retired'
  for (const files of [[f.locks[0]], [f.locks[1]], f.locks]) {
    const overlay = f.overlay(f.lock, files)
    assert.deepEqual(f.report('dev', { overlay }).issues, ['lock_specifier', 'lock_version'])
    assert.throws(() => assertDesktopHealth(f.home, { overlay }), /lock_specifier/)
    assert.doesNotThrow(() => assertDesktopHealth(f.home, { overlay, exclude: ['dev'] }))
  }
  const overlay = new Map([[f.manifest, Buffer.from(JSON.stringify({ dependencies: { dev: '1.0.0' } }))]])
  assert.deepEqual(f.scan({ overlay }).issues, ['lock_orphan'])
  assert.throws(() => assertDesktopHealth(f.home, { overlay }), /lock_orphan/)
  delete f.importer.dev
  assert.deepEqual(f.report('dev', { overlay: f.overlay(f.lock) }).issues, ['lock_entry'])
  assert.equal(f.scan().ok, true)
})

test('literal directory, wrong link with same package, dangling link and invalid identity are not healthy', t => {
  const f = fixture(t)
  write(path.join(f.source, 'package.json'), { name: 'other', version: 'file:REDACTION_SENTINEL' })
  assert.deepEqual(f.report('dev').issues, ['package_name', 'package_version'])
  assert.doesNotMatch(JSON.stringify(f.scan()), /REDACTION_SENTINEL/)
  safeRemoveDir(f.entry)
  write(path.join(f.entry, 'package.json'), f.pkg)
  assert.deepEqual(f.report('dev').issues, ['link_target'])
  safeRemoveDir(f.entry)
  const other = path.join(f.home, 'other')
  write(path.join(other, 'package.json'), f.pkg)
  junction(other, f.entry)
  assert.deepEqual(f.report('dev').issues, ['link_target'])
  safeRemoveDir(other)
  assert.deepEqual(f.report('dev').issues, ['link_target', 'installed_manifest'])
  assert.throws(() => assertDesktopHealth(f.home), /link_target/)
})

test('same wrong version in both locks, stale digest, tarball, package and snapshot each block independently', t => {
  const f = fixture(t), name = '@scope/two', key = f.keys[name]
  for (const [issue, mutate] of [
    ['lock_package_version', lock => { lock.packages[key].version = '1.3.0' }],
    ['integrity', lock => { lock.packages[key].resolution.integrity = 'sha512-REDACTION_SENTINEL' }],
    ['lock_tarball', lock => { lock.packages[key].resolution.tarball = 'file:../../one.tgz' }],
    ['lock_package', lock => { delete lock.packages[key] }],
    ['lock_snapshot', lock => { delete lock.snapshots[key] }],
  ]) {
    const lock = structuredClone(f.lock)
    mutate(lock)
    const overlay = f.overlay(lock)
    assert.deepEqual(f.report(name, { overlay }).issues, [issue])
    assert.deepEqual(f.report('one', { overlay }).issues, [])
    assert.throws(() => assertDesktopHealth(f.home, { overlay, exclude: ['one'] }), new RegExp(issue))
  }
})

test('rehashed archive does not override installed metadata or lock version; bad gzip and duplicate manifest fail closed', t => {
  const f = fixture(t), name = 'one', record = f.lock.packages[f.keys.one]
  for (const [bytes, issues] of [
    [archive('other', '1.8.23'), ['package_name']], [archive(name, '3.0.0'), ['package_version', 'lock_package_version']],
    [archive(name, '1.8.23', true), ['archive']], [Buffer.from('REDACTION_SENTINEL'), ['archive']],
  ]) {
    write(f.paths.one, bytes)
    record.resolution.integrity = sri(bytes)
    const overlay = f.overlay(f.lock)
    assert.deepEqual(f.report(name, { overlay }).issues, issues)
    assert.throws(() => assertDesktopHealth(f.home, { overlay }), e => !e.message.includes('REDACTION_SENTINEL'))
  }
  fs.truncateSync(f.paths.one, 16 * 1024 ** 2 + 1)
  assert.deepEqual(f.report(name).issues, ['limit'])
})

test('registry-only discrepancies are visible but do not suppress local checks or block their writers', t => {
  const f = fixture(t)
  write(path.join(f.nm, 'tool/package.json'), { name: 'tool', version: '3.0.0' })
  assert.deepEqual(f.report('tool').issues, ['package_name', 'package_version', 'lock_version'])
  assert.doesNotThrow(() => assertDesktopHealth(f.home))
  fs.unlinkSync(f.paths.one)
  assert.throws(() => assertDesktopHealth(f.home), /archive/)
})

test('non-pnpm temporary homes stay usable, but a marker, a single lock or malformed metadata cannot bypass the gate', t => {
  const f = homeDir(t)
  assert.doesNotThrow(() => assertDesktopHealth(f.home))
  write(f.manifest, { dependencies: { demo: 'link:./missing' } })
  assert.doesNotThrow(() => assertDesktopHealth(f.home))
  write(f.locks[0], "lockfileVersion: '9.0'\nimporters: {'.': {}}")
  assert.throws(() => assertDesktopHealth(f.home, { exclude: ['demo'] }), /lock_missing/)
  write(f.locks[1], 'REDACTION_SENTINEL: [')
  assert.throws(() => assertDesktopHealth(f.home, { exclude: ['demo'] }), /lock_invalid/)
  fs.unlinkSync(f.locks[0])
  fs.unlinkSync(f.locks[1])
  assert.throws(() => assertDesktopHealth(f.home), /lock_missing/)
  write(f.manifest, { dependencies: { '../../REDACTION_SENTINEL': 'link:../secret' } })
  const result = inspectDesktopHealth(f.home)
  assert.ok(result.issues.includes('manifest'))
  assert.doesNotMatch(JSON.stringify(result), /REDACTION_SENTINEL|secret/)
})
