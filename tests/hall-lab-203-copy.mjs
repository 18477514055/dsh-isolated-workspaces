import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createLabManager } from '../lib/lab.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { profile } from '../lib/studio/subscriptions-profile.js'
import { patchSpaceAppSetting, readSpaceAppSettingsEntries, rollbackSpaceSnapshot } from '../lib/generator.js'

const { join } = path
const put = (file, value = 'fixture') => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const read = file => fs.readFileSync(file, 'utf8')
const actor = { sourceId: 'main', human: true }
const plugin = 'sample-lab-component'
const source = (language = 'ja') => `- id: locale
  config: { preference: ${language}, note: OMIT_ME }
- id: ui-theme
  config: { mode: dark, fontSize: 18, extra: OMIT_ME }
- id: ui-conversation
  config: { busyEnter: steer }
- id: other
  config: { note: OMIT_ME }
`
const create = { kind: 'replica', target: 'main', includeWorkspace: false, profileSettings: ['locale', 'ui-theme'], plugins: [plugin] }

function fixture(t) {
  const base = fs.mkdtempSync(join(fs.realpathSync.native(os.tmpdir()), 'lab-copy-'))
  const mainHome = join(base, 'home'), install = join(base, 'install'), app = join(install, 'resources/app')
  const installAnchor = join(app, 'dsh/package.json'), executablePath = join(install, 'DeepSeek Harness.exe')
  const version = '0.3.0-rc.5'
  put(executablePath)
  put(join(app, 'package.json'), { name: '@deepseek-ai/dsh-desktop', version })
  put(installAnchor, { name: '@deepseek-ai/dsh-desktop-runtime', version })
  for (const f of ['dsh-desktop-host/lib/index.js', 'dsh/lib/bin.js']) put(join(app, 'dsh/node_modules/@deepseek-ai', f))
  for (const f of ['pnpm/bin/pnpm.mjs', 'node/bin/node.exe']) put(join(install, 'resources/runtime/primary-runtime/dependencies', f))
  const main = join(mainHome, 'profiles/desktop'), patch = join(main, 'cordis.patch.yml')
  put(patch, source())
  put(join(main, 'package.json'), { dependencies: { [plugin]: '^1.0.0' } })
  const module = join(main, 'node_modules', plugin)
  const update = version => put(join(module, 'package.json'), { name: plugin, version, main: './index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } })
  update('1.2.3')
  put(join(module, 'index.js'), 'throw Error("must never import specimen")')
  put(join(module, 'cordis.patch.yml'), '[]')
  const registry = new WorkspaceRegistry({ mainHome })
  const spaceId = 'ws-test', primaryDir = join(base, 'project')
  fs.mkdirSync(primaryDir)
  registry.create({ id: spaceId, name: 'Test', primaryDir, isolationMode: 'normal' })
  const local = join(mainHome, 'workspaces', spaceId, 'profiles/web/cordis.patch.yml')
  put(local, '- id: locale\n  config: { preference: en, note: TARGET_ONLY }\n')
  const mgr = createLabManager({ mainHome, registry, installAnchor, executablePath })
  t.after(async () => { try { await mgr.dispose() } finally { safeRemoveDir(base) } })
  const run = (action, args = {}) => mgr.run({ ...args, action }, actor)
  const dir = id => join(mainHome, 'plugin-data/dsh-isolated-workspaces/labs', id)
  return { run, dir, patch, update, local, spaceId, env: { mainHome, spaceId, installAnchor } }
}

test('R7: selected profile scalars and installed versions reach the replica, drift is attributed to its side', async t => {
  const { run, dir, patch, update } = fixture(t)
  const result = await run('create', create)
  assert.equal(result.ok, true, result.code)
  const id = result.lab.id, profileDir = join(dir(id), 'work/home/profiles/desktop')
  const text = read(join(profileDir, 'cordis.patch.yml'))
  assert.doesNotMatch(text, /OMIT_ME|busyEnter/)
  assert.deepEqual(Object.fromEntries(profile(text).values), { 'locale.preference': 'ja', 'ui-theme.mode': 'dark', 'ui-theme.fontSize': 18 })
  assert.equal(JSON.parse(read(join(profileDir, 'node_modules', plugin, 'package.json'))).version, '1.2.3')
  const versionKey = `plugins/${plugin}/version`
  const { baseline } = JSON.parse(read(join(dir(id), 'meta.json')))
  assert.deepEqual(baseline.probes[versionKey], { reference: '1.2.3', copy: '1.2.3' })
  assert.equal(baseline.probes['settings/locale'].reference, baseline.probes['settings/locale'].copy)
  put(patch, source('de')); update('1.3.0')
  const { comparison } = await run('compare', { id })
  assert.deepEqual(comparison.probes[versionKey], { reference: '1.3.0', copy: '1.2.3' })
  for (const key of [versionKey, 'settings/locale']) {
    assert.ok(comparison.differences.includes('reference changed: ' + key))
    assert.ok(!comparison.differences.includes('copy changed: ' + key))
  }
  assert.ok(comparison.scope.excluded.includes('sessions and memory'))
  assert.doesNotMatch(JSON.stringify(comparison), /OMIT_ME/)
  assert.equal(read(join(profileDir, 'cordis.patch.yml')), text)
})

test('R8: unsafe settings fail closed; registration survives a worker failure and can be retried', async t => {
  const { run, dir, patch } = fixture(t)
  assert.equal((await run('create', { ...create, profileSettings: ['permission'] })).ok, false)
  put(patch, source() + '- id: locale\n  config: { preference: fr }\n')
  const failed = await run('create', create)
  assert.equal(failed.code, 'LAB_PROFILE_SETTINGS')
  const id = failed.lab.id
  assert.equal(JSON.parse(read(join(dir(id), 'meta.json'))).buildState, 'failed')
  assert.ok((await run('list')).labs.some(lab => lab.id === id && lab.lastError === failed.code))
  put(patch, source())
  const retry = await run('retry_build', { id, confirmed: true })
  assert.equal(retry.ok, true, retry.code)
  assert.equal(retry.lab.id, id)
  assert.equal(read(patch), source())
})

test('R13: transfer exports only a plan; manually adopt and undo through official space settings and snapshots', async t => {
  const { run, dir, local, spaceId, env } = fixture(t)
  const { lab: { id } } = await run('create', create)
  const args = { id, targetSpaceId: spaceId, artifacts: ['locale', 'ui-theme'] }
  const before = read(local)
  const preview = await run('export_to_space', args)
  assert.equal(preview.preflight.compatible, true)
  assert.equal(preview.packagePath, undefined)
  assert.equal((await run('export_to_space', { ...args, apply: true })).code, 'LAB_CONFIRM')
  const bundle = await run('export_to_space', { ...args, apply: true, confirmed: true })
  assert.equal(bundle.applied, false)
  assert.equal(path.dirname(bundle.packagePath), dir(id))
  assert.equal(read(local), before)
  const bytes = read(bundle.packagePath)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), bundle.sha256)
  assert.doesNotMatch(bytes, /TARGET_ONLY|OMIT_ME/)
  const packet = JSON.parse(bytes)
  assert.equal(packet.targetSpaceId, spaceId)
  function apply({ tool, args }) {
    assert.equal(tool, 'workspaces_app_settings')
    assert.equal(args.spaceId, spaceId)
    assert.equal(args.action, 'patch_space_setting')
    const r = patchSpaceAppSetting({ ...env, settingId: args.settingId, config: args.settingConfig })
    assert.equal(r.ok, true)
    return r.snapshotId
  }
  const verify = () => Object.fromEntries(readSpaceAppSettingsEntries(env).entries.map(r => [r.id, r.config]))
  const [locale, theme] = packet.steps
  apply(locale.adopt)
  assert.deepEqual(verify().locale, { preference: 'ja', note: 'TARGET_ONLY' })
  assert.equal(theme.needsSnapshot, true)
  assert.equal(theme.rollback, null)
  const snapshotId = apply(theme.adopt)
  assert.deepEqual(verify()['ui-theme'], { mode: 'dark', fontSize: 18 })
  assert.equal(rollbackSpaceSnapshot(env.mainHome, spaceId, snapshotId).ok, true)
  assert.equal(verify()['ui-theme'], undefined)
  apply(locale.rollback)
  assert.deepEqual(verify().locale, { preference: 'en', note: 'TARGET_ONLY' })
})

test('R13: author JSON on a blank project, bad target and linked artifacts', async t => {
  const { run, dir, local, spaceId } = fixture(t)
  const { lab: { id } } = await run('create', { kind: 'blank' })
  const args = { id, targetSpaceId: spaceId, artifacts: ['locale'], apply: true, confirmed: true }
  const before = read(local), file = join(dir(id), 'work/project/lab-settings.json')
  put(file, { locale: { preference: 'de' } })
  const result = await run('export_to_space', args)
  assert.equal(JSON.parse(read(result.packagePath)).steps[0].after.preference, 'de')
  assert.equal((await run('export_to_space', { ...args, targetSpaceId: 'main' })).code, 'LAB_MAIN_PROTECTED')
  assert.equal((await run('export_to_space', { ...args, targetSpaceId: 'missing' })).code, 'LAB_TARGET')
  assert.equal((await run('export_to_space', { ...args, artifacts: ['../locale'] })).code, 'LAB_TRANSFER_ARGS')
  fs.linkSync(file, join(dir(id), 'linked.json'))
  const rejected = await run('export_to_space', args)
  assert.equal(rejected.code, 'LAB_TRANSFER_INCOMPATIBLE')
  assert.equal(rejected.packagePath, undefined)
  assert.equal(read(local), before)
})
