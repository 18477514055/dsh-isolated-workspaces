import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { buildLab } from '../lib/lab-runtime.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { PLUGIN_ROOT } from '../lib/paths.js'

const join = path.join, self = 'dsh-isolated-workspaces', version = '0.3.0-rc.5'
const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
const read = file => fs.readFileSync(file, 'utf8')
function put(file, data = 'fixture') {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data), { flag: 'wx' })
}
function fixture(t) {
  const root = fs.mkdtempSync(join(fs.realpathSync.native(os.tmpdir()), 'lab-runtime-'))
  t.after(() => safeRemoveDir(root))
  const install = join(root, 'desktop'), mainHome = join(root, 'home'), sourceProfile = join(mainHome, 'profiles/desktop')
  const app = join(install, 'resources/app'), primary = join(install, 'resources/runtime/primary-runtime')
  const executablePath = join(install, 'DeepSeek Harness.exe'), installAnchor = join(app, 'dsh/package.json')
  put(executablePath)
  put(join(app, 'package.json'), { name: '@deepseek-ai/dsh-desktop', version })
  put(installAnchor, { name: '@deepseek-ai/dsh-desktop-runtime', version })
  for (const file of ['dsh-desktop-host/lib/index.js', 'dsh/lib/bin.js']) put(join(app, 'dsh/node_modules/@deepseek-ai', file))
  for (const file of ['dependencies/pnpm/bin/pnpm.mjs', 'dependencies/node/bin/node.exe']) put(join(primary, file))
  put(join(install, 'resources/runtime/bin/node.cmd'))
  put(join(install, 'locales/zh-CN.pak'))
  put(join(install, 'icudtl.dat'))
  put(join(install, 'Uninstall DeepSeek Harness.exe'))
  put(join(install, 'resources/app.asar.unpacked/other.js'))
  put(join(app, 'index.js.dshpurge.bak'))
  put(join(app, 'lib', 'long'.repeat(35), 'index.js'))
  put(join(sourceProfile, 'settings.yaml'), 'fixture-private')
  function options(extra = {}) {
    return { dir: fs.mkdtempSync(join(root, 'lab-')), mainHome, sourceProfile, installAnchor, executablePath,
      includeWorkspace: false, plugins: [], ...extra }
  }
  return { root, install, app, sourceProfile, options }
}
function verifyTree(dir) {
  let bytes = 0, files = 0
  function walk(root) {
    for (const name of fs.readdirSync(root)) {
      const file = join(root, name), st = fs.lstatSync(file)
      assert.equal(st.isSymbolicLink(), false)
      if (st.isDirectory()) walk(file)
      else { assert.equal(st.nlink, 1); bytes += st.size; ++files }
    }
  }
  walk(dir)
  return { bytes, files }
}
const rejects = (opts, code) => assert.rejects(buildLab(opts), e => e.code === code && e.message === code && !e.cause)

test('fresh desktop, independent primary, clean profile and physical release-only workspace', async t => {
  const { options, sourceProfile } = fixture(t)
  // A clean build must not parse or bootstrap the original profile.
  put(join(sourceProfile, 'package.json'), 'fixture-private: invalid JSON')
  const opts = options({ includeWorkspace: true }), result = await buildLab(opts)
  const work = join(opts.dir, 'work'), desktop = join(work, 'desktop'), profile = join(work, 'home/profiles/desktop')
  const pkg = join(profile, 'node_modules', self), entry = join(pkg, 'lib/index.js')
  assert.deepEqual(result, { version, plugins: [self], ...verifyTree(work) })
  assert.deepEqual(JSON.parse(read(join(profile, 'package.json'))).dsh.profile.bundles, [...bundles, self])
  for (const file of ['icudtl.dat', 'locales/zh-CN.pak', 'resources/runtime/bin/node.cmd', 'resources/app/dsh/package.json',
    'resources/app/lib/' + 'long'.repeat(35) + '/index.js']) assert.ok(fs.existsSync(join(desktop, file)))
  for (const file of ['Uninstall DeepSeek Harness.exe', 'resources/app.asar.unpacked', 'resources/runtime/primary-runtime',
    'resources/app/index.js.dshpurge.bak']) assert.ok(!fs.existsSync(join(desktop, file)))
  for (const file of ['primary/dependencies/node/bin/node.exe', 'primary/dependencies/pnpm/bin/pnpm.mjs', 'project']) assert.ok(fs.existsSync(join(work, file)))
  for (const file of ['tests', '_backup', '.git', 'tools/updates-panel.inc', 'node_modules/react']) assert.ok(!fs.existsSync(join(pkg, file)))
  assert.ok(!fs.existsSync(join(profile, 'settings.yaml')))
  const req = createRequire(entry)
  for (const name of ['acorn', 'yaml']) assert.equal(req.resolve(name + '/package.json'), join(pkg, 'node_modules', name, 'package.json'))
  const original = join(PLUGIN_ROOT, 'lib/index.js'), before = read(original)
  assert.equal(read(entry), before)
  fs.appendFileSync(entry, '\n// only in lab')
  assert.equal(read(original), before)
  fs.appendFileSync(join(desktop, 'DeepSeek Harness.exe'), 'lab')
  assert.equal(read(opts.executablePath), 'fixture')
  await rejects(opts, 'LAB_RUNTIME_COPY')
  assert.match(read(entry), /only in lab$/)
})

test('explicit pnpm package and dependency are detached; no other profile data is copied', async t => {
  const { options, sourceProfile } = fixture(t)
  const name = '@sample/fixture', nm = join(sourceProfile, 'node_modules')
  const src = join(nm, '.pnpm/fixture@1.0.0/node_modules', name), entry = join(nm, name)
  put(join(sourceProfile, 'package.json'), { dependencies: { [name]: '1.0.0', other: '2.0.0' }, privateNote: 'fixture-private' })
  put(join(src, 'package.json'), { name, version: '1.0.0', main: './lib/index.js', files: ['lib', '!lib/omit.js'],
    dsh: { bundle: { patch: './cordis.patch.yml' } }, dependencies: { helper: '^1.0.0' } })
  for (const path of ['lib/index.js', 'lib/part.js', 'cordis.patch.yml']) put(join(src, path))
  for (const path of ['.env', 'lib/.env', 'lib/credentials.json', 'lib/omit.js', 'lib/settings.yaml', 'lib/plugin-data/user.json', 'notes.js', 'index.js']) put(join(src, path), 'fixture-private')
  put(join(nm, 'helper/package.json'), { name: 'helper', version: '1.0.1', main: 'index.js' })
  put(join(nm, 'helper/index.js'))
  put(join(nm, 'other/index.js'), 'fixture-private')
  fs.mkdirSync(path.dirname(entry), { recursive: true })
  fs.symlinkSync(src, entry, 'junction')
  const opts = options({ plugins: [name] }), result = await buildLab(opts)
  const profile = join(opts.dir, 'work/home/profiles/desktop'), dest = join(profile, 'node_modules', name)
  assert.deepEqual(result, { version, plugins: [name], ...verifyTree(join(opts.dir, 'work')) })
  assert.deepEqual(JSON.parse(read(join(profile, 'package.json'))), { name: 'dsh-profile-desktop', private: true,
    dependencies: { [name]: '1.0.0' }, dsh: { profile: { bundles: [...bundles, name] } } })
  assert.deepEqual(fs.readdirSync(join(dest, 'lib')).sort(), ['index.js', 'part.js'])
  assert.equal(read(join(dest, 'node_modules/helper/index.js')), 'fixture')
  for (const file of ['notes.js', 'index.js', '.env']) assert.ok(!fs.existsSync(join(dest, file)))
  for (const path of ['settings.yaml', 'node_modules/other', 'node_modules/.pnpm', 'node_modules/' + self]) assert.ok(!fs.existsSync(join(profile, path)))
  fs.appendFileSync(join(dest, 'lib/index.js'), 'lab')
  assert.equal(read(join(src, 'lib/index.js')), 'fixture')
})

test('untrusted anchor, profile, package names, linked destinations and hard links fail closed', async t => {
  const { options, root, sourceProfile, app } = fixture(t)
  await rejects(options({ installAnchor: join(root, 'fake/package.json') }), 'LAB_DESKTOP_SOURCE')
  await rejects(options({ sourceProfile: root, plugins: ['sample'] }), 'LAB_PLUGIN_SOURCE')
  for (const name of [self, 'dsh-lab-session-bridge', '../app', '@x/..', 'nul', 'a:b', 'constructor']) {
    await rejects(options({ plugins: [name] }), 'LAB_PLUGIN_SOURCE')
  }
  const outside = join(root, 'private'), marker = join(outside, 'private.js')
  put(marker, 'fixture-private')
  const dest = options()
  fs.symlinkSync(outside, join(dest.dir, 'work'), 'junction')
  await rejects(dest, 'LAB_RUNTIME_COPY')
  const nm = join(sourceProfile, 'node_modules')
  put(join(sourceProfile, 'package.json'), { dependencies: { sample: '1.0.0' } })
  fs.mkdirSync(nm)
  fs.symlinkSync(outside, join(nm, 'sample'), 'junction')
  await rejects(options({ plugins: ['sample'] }), 'LAB_PLUGIN_SOURCE')
  fs.linkSync(marker, join(app, 'linked.js'))
  await rejects(options(), 'LAB_RUNTIME_COPY')
  fs.unlinkSync(join(app, 'linked.js'))
  fs.symlinkSync(outside, join(app, 'redirect'), 'junction')
  await rejects(options(), 'LAB_RUNTIME_COPY')
  assert.deepEqual(fs.readdirSync(outside), ['private.js'])
  assert.equal(read(marker), 'fixture-private')
})

test('selection must be installed in that workspace; declared entry points cannot escape, and depth is bounded', async t => {
  const { root, app, options } = fixture(t)
  const sourceProfile = join(root, 'home/workspaces/ws-01/profiles/web')
  const source = join(sourceProfile, 'node_modules/sample')
  put(join(sourceProfile, 'package.json'), { dependencies: { sample: '1.0.0' } })
  put(join(source, 'package.json'), { name: 'sample', version: '1.0.0', main: '../not-declared.js', dsh: { bundle: { patch: './cordis.patch.yml' } } })
  put(join(source, 'cordis.patch.yml'))
  put(join(sourceProfile, 'node_modules/not-declared.js'), 'fixture-private')
  await rejects(options({ sourceProfile, plugins: ['sample'] }), 'LAB_PLUGIN_SOURCE')
  await rejects(options({ sourceProfile, plugins: ['other'] }), 'LAB_PLUGIN_SOURCE')
  put(join(app, 'x/'.repeat(74), 'part.js'))
  await rejects(options(), 'LAB_RUNTIME_COPY')
})
