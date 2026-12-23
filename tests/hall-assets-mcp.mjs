import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { addDirectMcpToSpace, generateSpaceProfile, readSpaceDirectMcpServers, rollbackSpaceSnapshot } from '../lib/generator.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { mainMcpChoices, privateMcp } from '../lib/private-mcp.js'
import { createPrivateAssets } from '../lib/private-assets.js'

const hidden = 'never-show-this-value'
const mainRow = (name, disabled = false) => `- insert:\n    - id: mcp-server-${name}\n      name: '@deepseek-ai/dsh-mcp-manager/server'\n      disabled: ${disabled}\n      config: { serverName: ${name}, command: ${hidden} }\n`
const read = file => fs.readFileSync(file, 'utf8')
function fixture(t, isolationMode = 'normal') {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ws-private-mcp-'))
  t.after(() => safeRemoveDir(mainHome))
  const desktop = path.join(mainHome, 'profiles', 'desktop'), primaryDir = path.join(mainHome, 'project')
  fs.mkdirSync(desktop, { recursive: true }); fs.mkdirSync(primaryDir)
  fs.writeFileSync(path.join(desktop, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [] } } }))
  const main = path.join(desktop, 'cordis.patch.yml')
  fs.writeFileSync(main, mainRow('shared') + mainRow('off', true) + mainRow('other'))
  const spaceId = 'ws-private', spaceHome = resolveSpaceHome(mainHome, spaceId)
  const space = { id: spaceId, primaryDir, plugins: [], isolationMode, isolationOptions: { initialCredentialsSnapshot: false }, allowedGroups: ['mcp:shared', 'mcp:off'] }
  const policy = { mainHome, spaceId, spaceHome, getSpaceRecord: () => space, safeMode: false }
  const env = { policy, mcpClient: { getCatalog: () => ({ servers: [{ server: 'shared', connected: true, toolCount: 3, description: hidden, config: { command: hidden } }, { server: 'cached', connected: true }] }) } }
  const boot = (safeMode = false) => {
    policy.safeMode = safeMode
    return generateSpaceProfile({ mainHome, space, createSnapshot: false, safeMode })
  }
  boot()
  const patch = path.join(spaceHome, 'profiles', 'web', 'cordis.patch.yml')
  const act = (action, name, serverConfig, options) => privateMcp(env, { action, name, serverConfig, ...options })
  const direct = () => readSpaceDirectMcpServers({ mainHome, spaceId, includeDisabled: true })
  const item = async name => (await act('list')).items.find(s => s.name === name)
  return { env, boot, space, main, patch, act, item, direct, mainHome, spaceId }
}

for (const mode of ['normal', 'isolated']) {
  test(`${mode}: private stdio + HTTP, preserved gates, safe boot, rollback, removal`, async t => {
    const { env, boot, space, main, patch, act, item, direct, mainHome, spaceId } = fixture(t, mode)
    const original = read(main), gates = [...space.allowedGroups]
    const choices = mainMcpChoices(env)
    assert.deepEqual(choices.find(s => s.server === 'shared'), { server: 'shared', description: 'stdio', mainDisabled: false, connected: true, toolCount: 3 })
    assert.equal(choices.find(s => s.server === 'off').mainDisabled, true)
    assert.ok(!JSON.stringify(choices).includes(hidden))
    assert.equal((await item('shared')).mirrored, true)
    assert.equal((await item('shared')).state, mode === 'normal' ? 'disabled' : 'saved')
    assert.equal((await item('off')).removable, false)
    const result = await act('install', 'custom', { command: 'node', args: [hidden] })
    assert.equal(result.needsReload, true)
    assert.match(result.hint, /mcp:custom/)
    assert.ok(!JSON.stringify(result).includes(hidden))
    await act('install', 'local-http', { url: `http://127.0.0.1:12345/${hidden}` })
    assert.equal(direct().custom.transport, 'stdio')
    assert.equal(direct()['local-http'].transport, 'streamable-http')
    assert.equal((await item('custom')).transport, 'stdio')
    assert.equal((await item('local-http')).transport, 'streamable-http')
    assert.ok(!JSON.stringify(await act('list')).includes(hidden))
    boot(true)
    assert.equal((await item('custom')).state, 'disabled')
    assert.match(read(patch), /- id: mcp-manager\s+disabled: true/)
    assert.match(read(patch), /- id: mcp-account\s+disabled: true/)
    await assert.rejects(act('install', 'x', { command: 'node' }), /safe mode/)
    boot(); boot()
    assert.doesNotMatch(read(patch), /- id: mcp-account\s+disabled: true/)
    assert.equal((await item('custom')).removable, true)
    assert.equal((await item('local-http')).mirrored, false)
    const removed = await act('remove', 'custom')
    assert.equal(direct().custom, undefined)
    assert.equal(rollbackSpaceSnapshot(mainHome, spaceId, removed.snapshotId).ok, true)
    assert.equal((await item('custom')).removable, true)
    await act('remove', 'custom'); await act('remove', 'local-http'); boot()
    assert.equal(await item('custom'), undefined)
    assert.equal(await item('local-http'), undefined)
    assert.deepEqual(space.allowedGroups, gates)
    assert.equal(read(main), original)
  })
}

test('new main names cannot take over an older space row during wildcard sync or revocation', async t => {
  const { boot, space, main, act, direct, item } = fixture(t)
  await act('install', 'later', { command: 'local-only' })
  fs.appendFileSync(main, mainRow('later'))
  for (const groups of [['mcp:*'], [], ['mcp:later']]) {
    space.allowedGroups = groups; boot()
    assert.equal((await item('later')).removable, true)
    assert.equal(direct().later.command, 'local-only')
  }
  await act('remove', 'later')
  assert.equal(await item('later'), undefined)
  boot()
  assert.equal((await item('later')).mirrored, true)
  assert.equal((await item('later')).removable, false)
})

test('reject main, cached, manually created, edited and ambiguous rows without rewriting', async t => {
  const { act, item, patch, mainHome, spaceId } = fixture(t)
  const cfg = { command: 'node' }
  addDirectMcpToSpace({ mainHome, spaceId, serverName: 'manual', serverConfig: cfg })
  assert.equal((await item('manual')).mirrored, false)
  assert.equal((await item('manual')).removable, false)
  await act('install', 'edited', cfg); await act('install', 'ambiguous', cfg)
  addDirectMcpToSpace({ mainHome, spaceId, serverName: 'edited', serverConfig: { command: 'changed' } })
  fs.appendFileSync(patch, '\n- id: mcp-server-ambiguous\n  disabled: true\n- id: mcp-server-orphan\n  disabled: true\n')
  const before = read(patch)
  for (const n of ['shared', 'off', 'OTHER', 'cached']) await assert.rejects(act('install', n, cfg), /mirror/)
  for (const n of ['shared', 'off', 'manual', 'edited', 'ambiguous', 'orphan']) {
    await assert.rejects(act('install', n, cfg))
    await assert.rejects(act('remove', n))
  }
  assert.equal(read(patch), before)
})

test('reject malformed and secret-bearing inputs, no config fallback, no data in errors', async t => {
  const { act, patch } = fixture(t)
  const before = read(patch)
  for (const name of ['../x', 'x__y', 'bad_', 'constructor', '__proto__', 'x'.repeat(33)]) await assert.rejects(act('install', name, { command: 'node' }))
  for (const cfg of [undefined, null, [], {}, { transport: 'stdio', url: 'https://localhost' }, { command: 'x', args: [10] }, { command: 'node', env: { TEST: hidden } },
    { url: `https://user:${hidden}@localhost` }, { url: `file:///${hidden}` }, { url: `https://host/?token=${hidden}` }, { url: 'http://host', headers: { Authorization: hidden } }, { command: 'node', args: ['--token', hidden] }]) {
    await assert.rejects(act('install', 'x', cfg), err => !err.message.includes(hidden) && /command/.test(err.message))
  }
  for (const flag of ['fromMain', 'replace']) await assert.rejects(act('install', 'x', { command: 'node' }, { [flag]: true }))
  assert.equal(read(patch), before)
})

test('fail closed on broken profile, hardlinks or a different workspace', async t => {
  const { env, main, act, patch } = fixture(t)
  const before = read(patch), original = read(main)
  const install = () => act('install', 'custom', { command: 'node' })
  fs.writeFileSync(patch, `- invalid: [${hidden}`)
  await assert.rejects(install(), err => !err.message.includes(hidden))
  assert.equal(read(patch), `- invalid: [${hidden}`)
  fs.unlinkSync(patch); fs.linkSync(main, patch)
  await assert.rejects(install(), /unsafe path/)
  assert.equal(read(main), original)
  fs.unlinkSync(patch); fs.writeFileSync(patch, before)
  const manifest = path.join(path.dirname(patch), 'manifest.json')
  const saved = read(manifest)
  for (const broken of ['', '{', '{"managedWhitelistMcpServers":"invalid"}']) {
    fs.writeFileSync(manifest, broken)
    await assert.rejects(install(), /unsafe path/)
  }
  fs.writeFileSync(manifest, saved)
  env.policy.spaceId = 'ws-other'
  await assert.rejects(install(), /unsafe path/)
  assert.equal(read(patch), before)
})

test('shared dispatcher writes only the current space and rejects linked profile directories', async t => {
  const { env, mainHome, space, patch } = fixture(t)
  const other = 'ws-other'
  generateSpaceProfile({ mainHome, space: { ...space, id: other }, createSnapshot: false })
  const target = path.join(resolveSpaceHome(mainHome, other), 'profiles', 'web')
  const sibling = path.join(target, 'cordis.patch.yml'), before = read(sibling)
  let changes = 0
  env.policy.markPluginSettingsChanged = () => { changes++ }
  const dispatch = createPrivateAssets(env)
  t.after(() => dispatch.dispose())
  const request = { kind: 'mcp', action: 'install', name: 'only-here', serverConfig: { command: 'node' }, spaceId: other, spaceHome: resolveSpaceHome(mainHome, other) }
  const result = await dispatch(request)
  assert.equal(result.scope, 'space')
  assert.ok(result.items.some(row => row.name === request.name && row.removable))
  assert.equal(changes, 1)
  assert.equal(read(sibling), before)
  const dir = path.dirname(patch)
  fs.renameSync(dir, `${dir}.saved`)
  fs.symlinkSync(target, dir, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    await assert.rejects(dispatch({ ...request, name: 'never-write' }), /unsafe path/)
    assert.equal(read(sibling), before)
    assert.equal(changes, 1)
  } finally {
    fs.unlinkSync(dir)
    fs.renameSync(`${dir}.saved`, dir)
  }
})
