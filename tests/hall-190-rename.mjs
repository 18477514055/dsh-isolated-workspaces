import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { createResourceCenter, resourceCenterStateFile } from '../lib/resource-center.js'
import { createPoolInstaller } from '../lib/pool-installer.js'
import { createMcpRename } from '../lib/mcp-rename.js'
import { setSecrets } from '../lib/pool-secrets.js'

const actor = { id: 'main', hall: true, human: true, delegated: false }
const command = { transport: 'stdio', command: 'node', args: ['server.js', '--quiet'] }
const remote = { transport: 'streamable-http', url: 'https://example.test/v1' }

function fixture(t, groups = []) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-rename-')))
  t.after(() => safeRemoveDir(root))
  const mainHome = path.join(root, 'home'), dir = path.join(mainHome, 'profiles', 'desktop')
  fs.mkdirSync(dir, { recursive: true })
  const patch = path.join(dir, 'cordis.patch.yml')
  function official(servers) { fs.writeFileSync(patch, JSON.stringify([{ id: 'mcp-manager', config: { servers } }])) }
  official({})
  const registry = new WorkspaceRegistry({ mainHome })
  const targetId = registry.create({ name: 'Consumer', primaryDir: root, allowedGroups: groups, creationMode: 'quick' }).id
  const center = createResourceCenter({ mainHome, registry, activity: () => false })
  const env = { mainHome, registry, center }
  const installer = createPoolInstaller(env)
  const api = createMcpRename(env)
  const run = body => api.run(body, actor)
  const preview = (id, fields) => run({ action: 'preview', id, ...fields })
  const apply = ({ id, token }) => run({ action: 'apply', confirmed: true, id, token })
  const bind = id => assert.equal(center.apply({ action: 'bind', id, targetId, mode: 'shared' }).ok, true)
  const permissions = () => registry.get(targetId).allowedGroups.join(',')
  return { ...env, api, installer, run, preview, apply, targetId, bind, permissions, official, patch }
}

test('池更名 / stable id, permissions, credentials and subsequent updates by new name', async t => {
  const f = fixture(t, ['mcp:before', 'plugin:keep'])
  const { id } = await f.installer.defineMcp({ name: 'before', ...command })
  f.bind(id)
  const original = f.center.internal.mcpConfig({ id }).config.cwd
  const plan = f.preview(id, { newName: 'after', args: ['server.js', '--verbose'] })
  assert.equal(plan.ok, true)
  assert.equal(plan.groups, 1)
  assert.equal(f.permissions(), 'mcp:before,plugin:keep')
  assert.equal(f.apply(plan).ok, true)
  assert.equal(f.apply(plan).code, 'state-changed')
  assert.equal(f.permissions(), 'mcp:after,plugin:keep')
  const mirror = path.join(f.mainHome, 'workspaces', f.targetId, 'workspace.json')
  assert.equal(JSON.parse(fs.readFileSync(mirror, 'utf8')).allowedGroups[0], 'mcp:after')
  assert.equal(f.center.internal.bindingDecision({ sourceId: 'pool', name: 'after', spaceId: f.targetId }).state, 'explicit')
  const cfg = f.center.internal.mcpConfig({ sourceId: 'pool', name: 'after' }).config
  assert.equal(cfg.serverName, 'after')
  assert.equal(cfg.args.at(-1), '--verbose')
  assert.equal(cfg.cwd === original, true)
  const updated = await f.installer.defineMcp({ name: 'after', ...command, args: cfg.args, version: '1.1.0' })
  assert.equal(updated.id, id)
  assert.equal(f.center.get(id).version, '1.1.0')
  assert.equal(f.installer.rollback({ id }).ok, true)
  assert.equal(f.center.internal.mcpConfig({ id }).config.serverName, 'after')
  assert.equal(f.center.internal.poolList({ kind: 'mcp' }).length, 1)
  await assert.rejects(() => f.installer.defineMcp({ name: 'before', ...command }), e => e.code === 'conflict')
  assert.equal(f.apply(f.preview(id, { newName: 'before' })).ok, true)
  assert.equal(f.permissions(), 'mcp:before,plugin:keep')
})

test('来源改名 / exact and similar choices, no implicit merge or copied credentials', t => {
  const f = fixture(t, ['mcp:old'])
  const sentinel = 'fixture-private-header'
  f.official({ old: { ...remote, headers: { Authorization: sentinel } } })
  const { id } = f.center.apply({ action: 'publish', id: 'main:mcp:old' })
  f.bind(id)
  f.official({ first: remote, second: { ...remote, url: 'https://example.test/v2' },
    other: { ...remote, url: 'https://different.test/v1' }, disabled: { ...remote, disabled: true } })
  const info = f.run({ action: 'inspect', id })
  assert.equal(info.candidates.length, 2)
  assert.equal(info.candidates[0].match, 'exact')
  assert.equal(info.candidates[1].match, 'similar')
  assert.equal(f.preview(id, {}).ok, false)
  assert.equal(f.preview(id, { candidateId: 'main:mcp:other' }).ok, false)
  assert.equal(f.center.internal.mcpConfig({ id }).ok, false)
  const before = fs.readFileSync(f.patch, 'utf8')
  const plan = f.preview(id, { candidateId: 'main:mcp:second', newName: 'poolAlias' })
  assert.equal(plan.ok, true)
  assert.equal(f.apply(plan).ok, true)
  const e = f.center.internal.getPoolEntry(id)
  assert.equal(e.originRowId, 'main:mcp:second')
  assert.equal(e.payload.origin.id, e.originRowId)
  assert.equal(e.payload.configRef.name, 'second')
  assert.equal(e.originStatus, 'live')
  assert.equal(f.center.internal.mcpConfig({ id }).config.serverName, 'poolAlias')
  assert.equal(f.center.internal.mcpConfig({ id }).config.url.endsWith('/v2'), true)
  assert.equal(f.permissions(), 'mcp:poolAlias')
  assert.equal(fs.readFileSync(f.patch, 'utf8') === before, true)
  const stored = fs.readFileSync(resourceCenterStateFile(f.mainHome), 'utf8')
  assert.equal(stored.includes(sentinel) || stored.includes('example.test'), false)
  assert.equal(JSON.stringify([info, plan]).includes('example.test'), false)
  f.official({ second: { ...remote, url: 'https://different.test/v2' } })
  assert.equal(f.center.internal.mcpConfig({ id }).ok, false)
})

test('官方更名 / migrate orphan bindings and legacy allowlists without touching official configuration', t => {
  const f = fixture(t, ['mcp:prior', 'mcp:legacy'])
  f.official({ prior: command })
  f.bind('main:mcp:prior')
  f.official({ live: { ...command, args: ['server.js', '--verbose'] }, later: remote })
  const id = 'main:mcp:live'
  const info = f.run({ action: 'inspect', id })
  assert.equal(info.candidates.find(c => c.name === 'prior')?.match, 'similar')
  assert.equal(f.apply(f.preview(id, { candidateId: 'main:mcp:prior' })).ok, true)
  assert.equal(f.center.internal.bindingDecision({ id, spaceId: f.targetId }).state, 'explicit')
  assert.equal(f.center.internal.snapshot().bindings['main:mcp:prior'] === undefined, true)
  assert.equal(f.permissions(), 'mcp:live,mcp:legacy')
  assert.equal(f.apply(f.preview('main:mcp:later', { candidateId: 'main:mcp:legacy' })).ok, true)
  assert.equal(f.permissions(), 'mcp:live,mcp:later')
  assert.equal(f.center.internal.bindingDecision({ id: 'main:mcp:later', spaceId: f.targetId }).state, 'derived')
})

test('凭据保护 / reject endpoint drift after preview, allow only pure rename with credentials', async t => {
  const f = fixture(t)
  const { id } = await f.installer.defineMcp({ name: 'original', ...remote })
  const change = { url: 'https://example.test/new' }
  const p = f.preview(id, change)
  assert.equal(p.ok, true)
  setSecrets(f.mainHome, id, { headers: { 'X-Fixture': 'private-fixture-value' } })
  assert.equal(f.apply(p).code, 'protected-endpoint')
  assert.equal(f.preview(id, change).code, 'protected-endpoint')
  assert.equal(f.apply(f.preview(id, { newName: 'moved' })).ok, true)
  const cfg = f.center.internal.mcpConfig({ id }).config
  assert.equal(cfg.headers['X-Fixture'] === 'private-fixture-value', true)
  assert.equal(cfg.url === remote.url, true)
  assert.equal(f.preview(id, { url: 'https://example.test/?key=value' }).ok, false)
  assert.equal(f.preview(id, { newName: '__proto__' }).ok, false)
  assert.equal(f.preview(id, { newName: 'bad', config: {} }).ok, false)
})

test('拒绝冲突与过期请求 / actor checks, collisions, source and center drift, registry compensation', async t => {
  const f = fixture(t, ['mcp:old'])
  const { id } = await f.installer.defineMcp({ name: 'old', ...command })
  f.bind(id)
  const fields = { newName: 'next' }
  for (const patch of [{ human: false }, { hall: false }, { id: f.targetId }, { delegated: true }]) {
    assert.equal(f.api.run({ action: 'preview', id, ...fields, ...actor }, { ...actor, ...patch }).code, 'forbidden')
  }
  const stale = f.preview(id, fields)
  await f.installer.defineMcp({ name: 'taken', ...command })
  assert.equal(f.apply(stale).code, 'state-changed')
  assert.equal(f.preview(id, { newName: 'TAKEN' }).code, 'conflict')
  f.official({ source: command })
  const source = f.center.apply({ action: 'publish', id: 'main:mcp:source' })
  f.official({ replacement: command })
  const offered = f.preview(source.id, { candidateId: 'main:mcp:replacement' })
  assert.equal(offered.ok, true)
  f.official({ replacement: { ...command, args: ['server.js', '--diff'] } })
  assert.equal(f.apply(offered).code, 'state-changed')
  const broken = createMcpRename({ ...f, center: { internal: { ...f.center.internal, transaction({ mutate }) {
    mutate(f.center.internal.snapshot())
    throw new Error('simulated persistence failure')
  } } } })
  const p = broken.run({ action: 'preview', id, ...fields }, actor)
  assert.equal(broken.run({ action: 'apply', id, token: p.token, confirmed: true }, actor).code, 'unavailable')
  assert.equal(f.permissions(), 'mcp:old')
  assert.equal(f.center.get(id).name, 'old')
})

test('双语交互 / edit invalidates preview and confirmation refreshes the rendered row', async t => {
  const f = fixture(t)
  const { id } = await f.installer.defineMcp({ name: 'demo', ...command })
  const client = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const source = client.slice(client.indexOf('function ResourceCenterPanel(props)'), client.indexOf('/* Legacy explicit shared-plugin migration panel'))
  let english = true
  const h = React.createElement
  const Panel = new Function('React', 'h', 'roleText', source + '\nreturn ResourceCenterPanel;')(React, h, (zh, en) => english ? en : zh)
  const request = async (route, body) => route === '/mcp-rename' ? f.run(body) : { ok: true, rows: f.center.list({ human: true }) }
  let view
  await act(async () => { view = create(h(Panel, { request, spaceId: '' })) })
  try {
    const action = name => view.root.findAllByProps({ 'data-rc-action': name })[0]
    const click = name => act(async () => { await action(name).props.onClick() })
    const name = value => act(async () => view.root.findByProps({ 'data-rc-rename-field': 'name' }).props.onChange({ target: { value } }))
    await click('mcp-rename')
    await name('draft')
    await click('rename-preview')
    assert.equal(!!action('rename-apply'), true)
    assert.equal(/\p{Script=Han}/u.test(JSON.stringify(view.toJSON())), false)
    english = false
    await name('final')
    assert.equal(!!action('rename-apply'), false)
    assert.equal(action('rename-preview').children[0], '预览变更')
    await click('rename-preview')
    await click('rename-apply')
    assert.equal(f.center.get(id).name, 'final')
    assert.equal(view.root.findByProps({ 'data-rc-row': id }).findAllByType('h3')[0].children[0], 'final')
  } finally { await act(async () => view.unmount()) }
})
