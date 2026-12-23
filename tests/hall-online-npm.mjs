import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { inspectNpm, stageNpm } from '../lib/online-npm.js'

const registry = 'https://registry.npmjs.org'
const source = '@fixture/online-server', version = '1.2.3-rc.1'
const temp = t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'npm 离线 '))
  t.after(() => safeRemoveDir(dir))
  return dir
}

// In-memory ustar, no npm pack, executable code, external tar or package deps.
function archive(pkg) {
  const chunks = []
  for (const [file, value] of Object.entries({ 'package.json': JSON.stringify(pkg), 'dist/main.js': '// fixture\n' })) {
    const header = Buffer.alloc(512), data = Buffer.from(value)
    const octal = (n, length) => n.toString(8).padStart(length - 1, '0') + '\0'
    header.write('package/' + file)
    header.write(octal(0o644, 8) + octal(0, 8) + octal(0, 8) + octal(data.length, 12) + octal(0, 12), 100)
    header.write('        0', 148)
    header.write('ustar\0' + '00', 257)
    header.write(octal(header.reduce((a, b) => a + b, 0), 7) + ' ', 148)
    chunks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]))
}

function fixture() {
  const data = new Map(), seen = []
  const scripts = { preinstall: 'exit 81', install: 'exit 82', postinstall: 'exit 83', prepare: 'exit 84' }
  function add(pkg) {
    const name = pkg.name, version = pkg.version
    const tarball = `${registry}/${name}/-/${name.split('/').at(-1)}-${version}.tgz`
    const file = archive({ ...pkg, scripts })
    const integrity = 'sha512-' + createHash('sha512').update(file).digest('base64')
    const dist = { integrity, tarball }
    const manifest = { ...pkg, dist, hasInstallScript: true }
    data.set(`${registry}/${name.replace('/', '%2f')}`, { name, 'dist-tags': { latest: version }, versions: { [version]: manifest } })
    data.set(tarball, file)
    return manifest
  }
  const root = add({ name: source, version, bin: { serve: './dist/main.js' }, dependencies: { 'fixture-sub': '^1.0.0' } })
  const child = add({ name: 'fixture-sub', version: '1.0.1' })
  const info = { registry, source, version, ...root.dist, bins: ['serve'] }
  async function getBytes(url, { signal }) {
    assert.equal(signal.aborted, false)
    seen.push(url)
    const value = data.get(url)
    assert.ok(value, 'unexpected registry request')
    return Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))
  }
  return { info, getBytes, seen, root, child, data }
}

test('npm: actual CLI resolves offline deps without scripts, links, ambient npm config or persistent loopback URLs', async t => {
  const dir = temp(t), f = fixture()
  const old = process.env.NPM_CONFIG_OFFLINE
  process.env.NPM_CONFIG_OFFLINE = 'true'
  t.after(() => { if (old === undefined) delete process.env.NPM_CONFIG_OFFLINE; else process.env.NPM_CONFIG_OFFLINE = old })
  const staged = await stageNpm(f.info, dir, f)
  assert.equal(staged.packageDir, path.join(dir, 'node_modules', source))
  assert.equal(staged.binPaths.serve, path.join(staged.packageDir, 'dist/main.js'))
  assert.ok(path.isAbsolute(staged.node) && fs.statSync(staged.node).isFile())
  assert.ok(fs.existsSync(path.join(dir, 'node_modules/fixture-sub/package.json')))
  assert.ok(!fs.existsSync(path.join(dir, 'node_modules/.bin')))
  assert.ok(!fs.existsSync(path.join(dir, 'node_modules/.package-lock.json')))
  const file = path.join(dir, 'package-lock.json')
  const raw = fs.readFileSync(file, 'utf8'), lock = JSON.parse(raw)
  assert.ok(!raw.includes('127.0.0.1'))
  assert.equal(lock.packages['node_modules/fixture-sub'].resolved, f.child.dist.tarball)
  assert.deepEqual(new Set(f.seen), new Set(f.data.keys()))
  f.data.clear()
  assert.deepEqual(await inspectNpm(f.info, dir), staged)
  await assert.rejects(inspectNpm({ ...f.info, bins: ['wrong'] }, dir), /integrity/)
  for (const patch of [{ link: true }, { resolved: 'https://example.invalid/dep' }, { version: '1.0.2' }]) {
    const changed = structuredClone(lock)
    Object.assign(changed.packages['node_modules/fixture-sub'], patch)
    fs.writeFileSync(file, JSON.stringify(changed))
    await assert.rejects(inspectNpm(f.info, dir), /integrity/)
  }
  fs.writeFileSync(file, raw)
  const manifest = path.join(staged.packageDir, 'package.json')
  const orig = fs.readFileSync(manifest, 'utf8')
  for (const value of ['../out.js', '/out.js', 'C:\\out.js', 'nested/../../out', 'dist/main.js:stream']) {
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(orig), bin: { serve: value } }))
    await assert.rejects(inspectNpm(f.info, dir), /Unsafe/)
  }
  fs.writeFileSync(manifest, orig)
  const outside = temp(t)
  const link = path.join(staged.packageDir, 'unsafe')
  fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(inspectNpm(f.info, dir), /Unsafe/)
  fs.unlinkSync(link)
  fs.unlinkSync(path.join(dir, 'node_modules/fixture-sub/package.json'))
  await assert.rejects(inspectNpm(f.info, dir), /integrity|Missing/)
})

test('npm: reject source, version, integrity, linked or occupied destinations before making a request', async t => {
  const dir = temp(t), f = fixture()
  for (const patch of [{ source: '../evil' }, { source: '@s/../bad' }, { version: 'latest' }, { integrity: 'sha1-fake' },
    { tarball: 'https://example.invalid/' }, { registry: 'http://registry.npmjs.org' }]) {
    await assert.rejects(stageNpm({ ...f.info, ...patch }, dir, f), /integrity/)
  }
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(stageNpm(f.info, dir, { ...f, signal: controller.signal }), /cancelled/)
  const link = path.join(temp(t), 'linked')
  fs.symlinkSync(dir, link, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(stageNpm(f.info, link, f), /Unsafe/)
  assert.deepEqual(fs.readdirSync(dir), [])
  fs.writeFileSync(path.join(dir, 'keep'), 'keep')
  await assert.rejects(stageNpm(f.info, dir, f), /Unsafe/)
  assert.deepEqual(f.seen, [])
})

test('npm: a non-registry dependency is stopped before a tarball or external source is requested', async t => {
  const f = fixture()
  f.child.dependencies = { forbidden: 'git+https://example.invalid/repo.git' }
  await assert.rejects(stageNpm(f.info, temp(t), f), /registry packages only/)
  // npm can retry with a full packument when its abbreviated lookup fails.
  assert.deepEqual(new Set(f.seen), new Set([registry + '/@fixture%2fonline-server', registry + '/fixture-sub']))
})

test('npm: verify the preview pin before extraction, then verify transitive bytes', async t => {
  const f = fixture()
  await assert.rejects(stageNpm({ ...f.info, integrity: f.child.dist.integrity }, temp(t), f), /integrity/)
  assert.equal(f.seen.length, 1)
  f.data.set(f.child.dist.tarball, Buffer.from('invalid'))
  await assert.rejects(stageNpm(f.info, temp(t), f), /integrity/)
  assert.ok(f.seen.includes(f.child.dist.tarball))
})

test('npm: cancellation terminates the CLI, aborts pending downloads, and redacts errors', async t => {
  const f = fixture(), controller = new AbortController()
  let called = false
  await assert.rejects(stageNpm(f.info, temp(t), { signal: controller.signal, getBytes: async () => {
    called = true
    controller.abort()
    throw Error('secret')
  } }), /cancelled/)
  assert.ok(called)
  await assert.rejects(stageNpm(f.info, temp(t), { getBytes: async () => { throw Error('secret') } }),
    e => !e.message.includes('secret') && e.message.includes('npm dependency installation failed'))
})
