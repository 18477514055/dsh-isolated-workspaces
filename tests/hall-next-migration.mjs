import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { parse as parseYaml } from 'yaml'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { createMigration } from '../lib/instance-migration.js'

const DEMO = '@example/hello'
const PALETTE = 'dsh-prompt-palette'
const EXTRA = 'blocked-extra'
const FOREIGN = 'foreign-plugin'
const SECRET_PLUGIN = 'secret-plugin'
const DATA_SECRET = ['sk', 'DATAFIXTURE123456789012'].join('-')
const PALETTE_TEXT = 'MIGRATION_PORTABLE_PROMPT_TEXT'
const A = 'ws-one'
const B = 'ws-two'
const C = 'ws-foreign'
const D = 'ws-secret'
const E = 'ws-isolated'
const F = 'ws-archived'
const LINK_KIND = process.platform === 'win32' ? 'junction' : 'dir'

function put(root, rel, content) {
  const file = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`)
  return file
}
function putJson(root, rel, value) { return put(root, rel, `${JSON.stringify(value, null, 2)}\n`) }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')) }
function readText(file) { return fs.readFileSync(file, 'utf8') }
function linkDir(source, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.symlinkSync(source, dest, LINK_KIND)
}
function linkTarget(dest) {
  return fs.realpathSync.native(path.resolve(path.dirname(dest), fs.readlinkSync(dest)))
}
function treeStamp(root) {
  const h = crypto.createHash('sha256')
  const walk = (dir, prefix) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of entries) {
      const abs = path.join(dir, ent.name)
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name
      const st = fs.lstatSync(abs)
      if (st.isSymbolicLink()) { h.update(`l\0${rel}\0${fs.readlinkSync(abs)}\0`); continue }
      if (st.isDirectory()) { h.update(`d\0${rel}\0`); walk(abs, rel); continue }
      if (st.isFile()) { h.update(`f\0${rel}\0`); h.update(fs.readFileSync(abs)); h.update('\0'); continue }
      h.update(`o\0${rel}\0`)
    }
  }
  walk(root, '')
  return h.digest('hex')
}
function spaceHome(f, id) { return path.join(typeof f === 'string' ? f : f.mainHome, 'workspaces', id) }
function mainData(f, plugin) { return path.join(typeof f === 'string' ? f : f.mainHome, 'plugin-data', ...plugin.split('/')) }
function localData(f, id, plugin) { return path.join(spaceHome(f, id), 'plugin-data', ...plugin.split('/')) }
function workspaceFile(f, id) { return path.join(spaceHome(f, id), 'workspace.json') }
function patchFile(f, id) { return path.join(spaceHome(f, id), 'profiles', 'web', 'cordis.patch.yml') }
function patchRows(f, id) { return parseYaml(readText(patchFile(f, id))) || [] }
function demoRow(f, id) { return patchRows(f, id).find((row) => row && row.id === 'demo-cfg') }
function publicItem(result, spaceId, plugin) {
  const space = result.spaces.find((entry) => entry.id === spaceId)
  return space ? space.items.find((entry) => entry.plugin === plugin) : null
}

function makeFixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'mig-170-'))
  t.after(() => safeRemoveDir(root))
  const mainHome = path.join(root, 'main')
  fs.mkdirSync(mainHome, { recursive: true })
  for (const id of [A, B, C, D, E, F]) fs.mkdirSync(path.join(root, `work-${id}`), { recursive: true })

  putJson(mainHome, 'profiles/desktop/package.json', { dsh: { profile: { bundles: [DEMO, PALETTE] } } })
  put(mainHome, 'profiles/desktop/cordis.patch.yml', [
    '- id: demo-cfg',
    '  name: "@example/hello"',
    '  config:',
    '    color: blue',
    '    port: 19001',
    '    nested:',
    '      fromMain: true',
    '',
  ].join('\n'))

  putJson(mainData(mainHome, DEMO), 'settings.json', { theme: 'paper', density: 2 })
  putJson(mainData(mainHome, PALETTE), 'prompts.json', { items: [{ n: 1, text: PALETTE_TEXT }] })
  putJson(mainData(mainHome, EXTRA), 'settings.json', { theme: 'blocked' })
  putJson(mainData(mainHome, EXTRA), 'notes.json', { unknownState: true })
  putJson(mainData(mainHome, FOREIGN), 'settings.json', { theme: 'main-copy' })
  putJson(mainData(mainHome, SECRET_PLUGIN), 'settings.json', { theme: 'secret-ish', apiKey: DATA_SECRET })
  putJson(path.join(root, 'foreign-target'), 'settings.json', { theme: 'foreign-target' })

  const registry = new WorkspaceRegistry({ mainHome })
  registry.create({ id: A, name: '空间甲', primaryDir: path.join(root, `work-${A}`), plugins: [DEMO, EXTRA], sharedPluginData: [DEMO, EXTRA] })
  registry.create({ id: B, name: '空间乙', primaryDir: path.join(root, `work-${B}`), plugins: [PALETTE], sharedPluginData: [PALETTE] })
  registry.create({ id: C, name: '空间丙', primaryDir: path.join(root, `work-${C}`), plugins: [FOREIGN], sharedPluginData: [FOREIGN] })
  registry.create({ id: D, name: '空间丁', primaryDir: path.join(root, `work-${D}`), plugins: [SECRET_PLUGIN], sharedPluginData: [SECRET_PLUGIN] })
  registry.create({ id: E, name: '隔离空间', primaryDir: path.join(root, `work-${E}`), plugins: [DEMO], sharedPluginData: [DEMO], isolationMode: 'isolated' })
  registry.create({ id: F, name: '归档空间', primaryDir: path.join(root, `work-${F}`), plugins: [DEMO], sharedPluginData: [DEMO] })
  registry.update(F, { archived: true })

  put(mainHome, `workspaces/${A}/profiles/web/cordis.patch.yml`, [
    '- id: demo-cfg',
    '  name: "@example/hello"',
    '  config:',
    '    color: red',
    '    keepLocal: local-one',
    '',
  ].join('\n'))
  put(mainHome, `workspaces/${B}/profiles/web/cordis.patch.yml`, '[]\n')
  put(mainHome, `workspaces/${C}/profiles/web/cordis.patch.yml`, '[]\n')
  put(mainHome, `workspaces/${D}/profiles/web/cordis.patch.yml`, '[]\n')

  linkDir(mainData(mainHome, DEMO), localData(mainHome, A, DEMO))
  linkDir(mainData(mainHome, EXTRA), localData(mainHome, A, EXTRA))
  linkDir(mainData(mainHome, PALETTE), localData(mainHome, B, PALETTE))
  linkDir(path.join(root, 'foreign-target'), localData(mainHome, C, FOREIGN))
  linkDir(mainData(mainHome, SECRET_PLUGIN), localData(mainHome, D, SECRET_PLUGIN))

  return { root, mainHome, registry, migration: createMigration({ registry, mainHome }) }
}

test('migration preview is read-only and only accepts explicit, portable, safely linked legacy shares', (t) => {
  const f = makeFixture(t)
  const before = treeStamp(f.mainHome)
  const result = f.migration.run({ action: 'preview' })
  assert.equal(result.ok, true)
  assert.equal(result.action, 'preview')
  assert.equal(result.summary.spaces, 5)
  assert.equal(result.summary.plugins, 6)
  assert.equal(result.summary.eligible, 2, JSON.stringify(result.spaces.flatMap(s => s.items.map(i=>[i.plugin,i.reason]))))
  assert.equal(result.summary.blocked, 4)
  assert.equal(result.summary.archivedSkipped, 1)
  assert.equal(result.separation.sameProcess, false)
  assert.equal(result.separation.processIsolation, false)
  assert.equal(result.separation.automaticReload, false)

  const demo = publicItem(result, A, DEMO)
  const extra = publicItem(result, A, EXTRA)
  const palette = publicItem(result, B, PALETTE)
  const foreign = publicItem(result, C, FOREIGN)
  const secret = publicItem(result, D, SECRET_PLUGIN)
  const isolated = publicItem(result, E, DEMO)
  assert.equal(demo.eligible, true)
  assert.equal(demo.config, 'copy')
  assert.equal(demo.dataFiles, 1)
  assert.equal(palette.eligible, true)
  assert.equal(palette.config, 'unchanged')
  assert.equal(palette.dataFiles, 1)
  assert.equal(extra.eligible, false)
  assert.equal(extra.reason, 'unsupported-data')
  assert.equal(foreign.eligible, false)
  assert.equal(foreign.reason, 'foreign-link')
  assert.equal(secret.eligible, false)
  assert.equal(secret.reason, 'nonportable-data')
  assert.equal(isolated.eligible, false)
  assert.equal(isolated.reason, 'isolated-space')
  assert.equal(result.items.length, 2)
  const candidateKeys = result.items.map((item) => `${item.spaceId}:${item.plugin}`).sort()
  assert.deepEqual(candidateKeys, [`${A}:${DEMO}`, `${B}:${PALETTE}`].sort())

  const raw = JSON.stringify(result)
  for (const value of ['paper', PALETTE_TEXT, DATA_SECRET]) assert.equal(raw.includes(value), false, `preview leaked ${value}`)
  assert.equal(treeStamp(f.mainHome), before, 'preview must not change any main-home bytes')
  assert.equal(fs.existsSync(path.join(f.mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'migration-backups')), false)
})

test('apply requires explicit batch confirmation and refuses stale or ineligible selections without writes', (t) => {
  const f = makeFixture(t)
  const before = treeStamp(f.mainHome)
  const confirmOnly = f.migration.run({ action: 'apply', items: [{ spaceId: A, plugin: DEMO }] })
  assert.equal(confirmOnly.ok, false)
  assert.equal(confirmOnly.code, 'CONFIRMATION_REQUIRED')
  assert.equal(treeStamp(f.mainHome), before)

  const mixed = f.migration.run({ action: 'apply', confirmed: true, items: [{ spaceId: A, plugin: DEMO }, { spaceId: A, plugin: EXTRA }] })
  assert.equal(mixed.ok, false)
  assert.equal(mixed.code, 'NOT_ELIGIBLE')
  assert.equal(mixed.blocked.length, 1)
  assert.equal(mixed.blocked[0].reason, 'unsupported-data')
  assert.equal(treeStamp(f.mainHome), before, 'rejected selection must leave every byte untouched')
})

test('confirmed batch apply copies local data/config, keeps blocked links and main sources, and reports no isolation or reload', (t) => {
  const f = makeFixture(t)
  const sourceDemoBefore = treeStamp(mainData(f.mainHome, DEMO))
  const sourcePaletteBefore = treeStamp(mainData(f.mainHome, PALETTE))
  const extraBefore = treeStamp(mainData(f.mainHome, EXTRA))
  const targetPatchBefore = readText(patchFile(f, A))

  const result = f.migration.run({
    action: 'apply', confirmed: true,
    items: [{ spaceId: A, plugin: DEMO }, { spaceId: B, plugin: PALETTE }],
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.changed, true)
  assert.match(result.migrationId, /^mig-\d{13}-[a-f0-9]{6}$/)
  assert.equal(result.reloaded, false)
  assert.equal(result.needsReload, true)
  assert.equal(result.reloadMode, 'manual')
  assert.equal(result.separation.sameProcess, false)
  assert.equal(result.separation.processIsolation, false)
  assert.equal(result.summary.spaces, 2)
  assert.equal(result.summary.plugins, 2)
  assert.equal(result.summary.dataFiles, 2)
  assert.equal(result.summary.configBackups, 1)

  const demoCopy = localData(f, A, DEMO)
  const paletteCopy = localData(f, B, PALETTE)
  assert.equal(fs.lstatSync(demoCopy).isSymbolicLink(), false)
  assert.equal(fs.lstatSync(demoCopy).isDirectory(), true)
  assert.equal(fs.lstatSync(paletteCopy).isDirectory(), true)
  assert.equal(readJson(path.join(demoCopy, 'settings.json')).theme, 'paper')
  const promptsCopy = readJson(path.join(paletteCopy, 'prompts.json'))
  assert.equal(promptsCopy.items[0].text, PALETTE_TEXT)
  assert.equal(promptsCopy.items.length, 1)

  assert.equal(f.registry.get(A).sharedPluginData.join(','), EXTRA)
  assert.equal(f.registry.get(B).sharedPluginData.length, 0)
  assert.equal(readJson(workspaceFile(f, A)).sharedPluginData.join(','), EXTRA)
  assert.equal(readJson(workspaceFile(f, B)).sharedPluginData.length, 0)
  assert.equal(fs.lstatSync(localData(f, A, EXTRA)).isSymbolicLink(), true)
  assert.equal(linkTarget(localData(f, A, EXTRA)), fs.realpathSync.native(mainData(f.mainHome, EXTRA)))

  const demoRowAfter = demoRow(f, A)
  assert.equal(demoRowAfter.config.color, 'blue')
  assert.equal(demoRowAfter.config.keepLocal, 'local-one')
  assert.equal(demoRowAfter.config.nested.fromMain, true)
  assert.equal(Object.hasOwn(demoRowAfter.config, 'port'), false)
  assert.equal(readText(patchFile(f, A)).includes('19001'), false)
  assert.notEqual(readText(patchFile(f, A)), targetPatchBefore)
  assert.equal(readText(patchFile(f, B)), '[]\n')

  assert.equal(treeStamp(mainData(f.mainHome, DEMO)), sourceDemoBefore, 'main shared data is never mutated')
  assert.equal(treeStamp(mainData(f.mainHome, PALETTE)), sourcePaletteBefore)
  assert.equal(treeStamp(mainData(f.mainHome, EXTRA)), extraBefore)
  assert.equal(treeStamp(localData(f, C, FOREIGN)), treeStamp(path.join(f.root, 'foreign-target')))
  assert.equal(f.registry.get(A).sharedPluginData.includes(DEMO), false)
})

test('confirmed rollback restores links, local records and config; repeat rollback is idempotent', (t) => {
  const f = makeFixture(t)
  const originalA = readText(patchFile(f, A))
  const originalWorkspaceA = readText(workspaceFile(f, A))
  const originalWorkspaceB = readText(workspaceFile(f, B))
  const sourceDemo = treeStamp(mainData(f.mainHome, DEMO))
  const sourcePalette = treeStamp(mainData(f.mainHome, PALETTE))
  const applied = f.migration.run({
    action: 'apply', confirmed: true,
    items: [{ spaceId: A, plugin: DEMO }, { spaceId: B, plugin: PALETTE }],
  })
  assert.equal(applied.ok, true, applied.error)

  const noConfirm = f.migration.run({ action: 'rollback', migrationId: applied.migrationId })
  assert.equal(noConfirm.ok, false)
  assert.equal(noConfirm.code, 'CONFIRMATION_REQUIRED')
  assert.equal(fs.lstatSync(localData(f, A, DEMO)).isDirectory(), true)

  const restored = f.migration.run({ action: 'rollback', confirmed: true, migrationId: applied.migrationId })
  assert.equal(restored.ok, true, restored.error)
  assert.equal(restored.changed, true)
  assert.equal(restored.restored, 2)
  assert.equal(restored.reloaded, false)
  assert.equal(restored.needsReload, true)
  assert.equal(fs.lstatSync(localData(f, A, DEMO)).isSymbolicLink(), true)
  assert.equal(fs.lstatSync(localData(f, B, PALETTE)).isSymbolicLink(), true)
  assert.equal(linkTarget(localData(f, A, DEMO)), fs.realpathSync.native(mainData(f.mainHome, DEMO)))
  assert.equal(linkTarget(localData(f, B, PALETTE)), fs.realpathSync.native(mainData(f.mainHome, PALETTE)))
  assert.deepEqual(f.registry.get(A).sharedPluginData.map(String), [DEMO, EXTRA])
  assert.deepEqual(f.registry.get(B).sharedPluginData.map(String), [PALETTE])
  assert.equal(readText(workspaceFile(f, A)), originalWorkspaceA)
  assert.equal(readText(workspaceFile(f, B)), originalWorkspaceB)
  assert.equal(readText(patchFile(f, A)), originalA)
  assert.equal(treeStamp(mainData(f.mainHome, DEMO)), sourceDemo)
  assert.equal(treeStamp(mainData(f.mainHome, PALETTE)), sourcePalette)
  const leftoversA = fs.readdirSync(path.join(spaceHome(f, A), 'plugin-data')).filter((name) => name.startsWith('.dsh-migration-'))
  assert.equal(leftoversA.length, 0)

  const again = f.migration.run({ action: 'rollback', confirmed: true, migrationId: applied.migrationId })
  assert.equal(again.ok, true)
  assert.equal(again.changed, false)
  assert.equal(again.restored, 0)
  assert.equal(fs.lstatSync(localData(f, A, DEMO)).isSymbolicLink(), true)
})

test('rollback detects edits to migrated data or config and changes nothing', (t) => {
  const dataFixture = makeFixture(t)
  const first = dataFixture.migration.run({ action: 'apply', confirmed: true, items: [{ spaceId: A, plugin: DEMO }] })
  assert.equal(first.ok, true, first.error)
  putJson(localData(dataFixture, A, DEMO), 'settings.json', { theme: 'locally-edited' })
  const dataConflict = dataFixture.migration.run({ action: 'rollback', confirmed: true, migrationId: first.migrationId })
  assert.equal(dataConflict.ok, false)
  assert.equal(dataConflict.code, 'CONFLICT')
  assert.ok(dataConflict.conflicts.some((entry) => entry.code === 'local-data-changed'))
  assert.equal(fs.lstatSync(localData(dataFixture, A, DEMO)).isDirectory(), true)
  assert.equal(readJson(path.join(localData(dataFixture, A, DEMO), 'settings.json')).theme, 'locally-edited')
  assert.equal(dataFixture.registry.get(A).sharedPluginData.join(','), EXTRA)
  assert.equal(demoRow(dataFixture, A).config.color, 'blue')

  const configFixture = makeFixture(t)
  const second = configFixture.migration.run({ action: 'apply', confirmed: true, items: [{ spaceId: A, plugin: DEMO }] })
  assert.equal(second.ok, true, second.error)
  fs.appendFileSync(patchFile(configFixture, A), '# user edit after migration\n')
  const configConflict = configFixture.migration.run({ action: 'rollback', confirmed: true, migrationId: second.migrationId })
  assert.equal(configConflict.ok, false)
  assert.equal(configConflict.code, 'CONFLICT')
  assert.ok(configConflict.conflicts.some((entry) => entry.code === 'config-changed-after-migration'))
  assert.equal(fs.lstatSync(localData(configFixture, A, DEMO)).isDirectory(), true)
  assert.equal(configFixture.registry.get(A).sharedPluginData.join(','), EXTRA)
  assert.match(readText(patchFile(configFixture, A)), /user edit after migration/)
})

// ── Classic panel fragment tests (no browser; small scalar assertions only) ──
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const PANEL_SOURCE = fs.readFileSync(new URL('../tools/migration-panel.inc', import.meta.url), 'utf8')

function buildPanel(lang) {
  const tr = (zh, en) => lang === 'en' ? en : zh
  const h = React.createElement
  return new Function('h', 'React', 'roleText', `${PANEL_SOURCE}\nreturn MigrationPanel;`)(h, React, tr)
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
async function settle() { for (let i = 0; i < 4; i++) await act(async () => { await tick() }) }
function viewText(view) { return JSON.stringify(view.toJSON()) }

test('MigrationPanel previews, requires confirmation, sends only explicit items, and offers confirmed rollback without reload', async (t) => {
  const Panel = buildPanel('zh')
  const calls = []
  const preview = {
    ok: true, action: 'preview',
    spaces: [
      { id: 'ws-a', name: '空间甲', status: 'mixed', items: [
        { spaceId: 'ws-a', plugin: 'demo', eligible: true, reason: null, config: 'copy', dataFiles: 1, dataBytes: 10 },
        { spaceId: 'ws-a', plugin: 'blocked', eligible: false, reason: 'unsupported-data', config: null, dataFiles: 0, dataBytes: 0 },
      ] },
      { id: 'ws-b', name: '空间乙', status: 'eligible', items: [
        { spaceId: 'ws-b', plugin: 'palette', eligible: true, reason: null, config: 'unchanged', dataFiles: 1, dataBytes: 12 },
      ] },
    ],
    items: [{ spaceId: 'ws-a', plugin: 'demo' }, { spaceId: 'ws-b', plugin: 'palette' }],
    summary: { spaces: 2, plugins: 3, eligible: 2, blocked: 1 },
    rollbacks: [],
    separation: { sameProcess: false, processIsolation: false, automaticReload: false },
    reloaded: false, needsReload: false, reloadMode: 'manual',
  }
  async function request(route, body) {
    assert.equal(route, '/instance-migration')
    calls.push({ route, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) })
    if (!body || body.action === 'preview') return JSON.parse(JSON.stringify(preview))
    if (body.action === 'apply') {
      assert.equal(body.confirmed, true)
      return { ok: true, action: 'apply', changed: true, migrationId: 'mig-1700000000000-abcdef', backupId: 'mig-1700000000000-abcdef', summary: { spaces: 2, plugins: 2 } }
    }
    if (body.action === 'rollback') {
      assert.equal(body.confirmed, true)
      return { ok: true, action: 'rollback', changed: true, restored: 2, migrationId: body.migrationId }
    }
    throw new Error('unexpected action')
  }
  let view
  await act(async () => { view = create(React.createElement(Panel, { request })) })
  await settle()
  t.after(async () => { if (view) await act(async () => { view.unmount() }) })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].route, '/instance-migration')
  assert.equal(calls[0].body.action, 'preview')
  const root = view.root.findByProps({ 'data-migration-root': 'true' })
  assert.equal(root.props['data-migration-reload'], 'manual')
  const rendered = viewText(view)
  assert.match(rendered, /数据与配置分离，非同进程隔离/)
  assert.match(rendered, /不会自动重载/)

  const checkboxes = view.root.findAll((node) => node.type === 'input' && node.props && node.props['data-migration-select'])
  assert.equal(checkboxes.length, 2)
  assert.equal(checkboxes[0].props.checked, true)
  assert.equal(checkboxes[1].props.checked, true)
  assert.equal(view.root.findAll((node) => node.props && node.props['data-migration-select'] === 'ws-a|blocked').length, 0)
  const applyButton = () => view.root.findByProps({ 'data-migration-action': 'apply' })
  assert.equal(applyButton().props.disabled, false)

  await act(async () => { view.root.findByProps({ 'data-migration-action': 'clear-selection' }).props.onClick() })
  await settle()
  assert.equal(applyButton().props.disabled, true)
  await act(async () => { view.root.findByProps({ 'data-migration-action': 'select-all' }).props.onClick() })
  await settle()
  assert.equal(applyButton().props.disabled, false)

  await act(async () => { applyButton().props.onClick() })
  await settle()
  assert.equal(calls.length, 1, 'reviewing confirmation must not send apply')
  const applyConfirm = view.root.findByProps({ 'data-migration-confirm': 'apply' })
  assert.ok(applyConfirm)
  assert.match(viewText(view), /实际效果只是数据\/配置分离/)
  await act(async () => { await view.root.findByProps({ 'data-migration-action': 'confirm-apply' }).props.onClick() })
  await settle()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.action, 'apply')
  assert.equal(calls[1].body.confirmed, true)
  assert.deepEqual(calls[1].body.items.map((item) => `${item.spaceId}:${item.plugin}`), ['ws-a:demo', 'ws-b:palette'])
  assert.equal(Object.hasOwn(calls[1].body, 'autoReload'), false)
  assert.equal(calls.every((call) => call.route === '/instance-migration'), true)

  const okFeedback = view.root.findByProps({ 'data-migration-feedback': 'ok' })
  assert.match(okFeedback.children[0].children.join(''), /mig-1700000000000-abcdef/)
  assert.match(viewText(view), /不会自动重载/)
  assert.ok(view.root.findByProps({ 'data-migration-action': 'undo-last' }))
  await act(async () => { view.root.findByProps({ 'data-migration-action': 'undo-last' }).props.onClick() })
  await settle()
  assert.equal(calls.length, 2, 'rollback needs a second confirmation')
  assert.ok(view.root.findByProps({ 'data-migration-confirm': 'rollback' }))
  await act(async () => { await view.root.findByProps({ 'data-migration-action': 'confirm-rollback' }).props.onClick() })
  await settle()
  assert.equal(calls.length, 3)
  assert.equal(calls[2].body.action, 'rollback')
  assert.equal(calls[2].body.confirmed, true)
  assert.equal(calls[2].body.migrationId, 'mig-1700000000000-abcdef')
  assert.equal(calls.every((call) => call.route === '/instance-migration'), true)
  assert.match(viewText(view), /回退完成/)
  assert.match(viewText(view), /不会自动重载/)
})
