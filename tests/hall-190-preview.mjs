import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { createResourceCenter } from '../lib/resource-center.js'
import { createPoolInstaller } from '../lib/pool-installer.js'
import { createPoolManifest } from '../lib/pool-manifest.js'

const hall = { id: 'main', human: true, hall: true, delegated: false }
const prompt = (name, text) => ({ kind: 'prompt', name, text, sourceType: 'form', version: '1.0.0' })
const manifest = items => ({ schema: 1, format: 'dsh-resource-pool-manifest', redacted: true, items })
const confirm = token => ({ action: 'confirm', confirmed: true, token })
const remote = { kind: 'mcp', name: 'docs', sourceType: 'remote-http', url: 'https://example.test/mcp', version: 'remote' }

function fixture(t, deps = {}) {
  const mainHome = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-pool-preview-')))
  t.after(() => safeRemoveDir(mainHome))
  fs.mkdirSync(path.join(mainHome, 'profiles', 'desktop'), { recursive: true })
  const registry = new WorkspaceRegistry({ mainHome })
  const center = createResourceCenter({ mainHome, registry })
  const installer = createPoolInstaller({ mainHome, registry, center, loadDeps: async () => deps })
  const service = createPoolManifest({ installer, center })
  const run = (body, actor = hall) => service.run(body, actor)
  const entry = id => center.internal.snapshot().entries[id]
  return { mainHome, registry, installer, run, entry }
}

test('脱敏导出 → 新机人工恢复 / one-use hall ticket restores only reviewed entries', async t => {
  const source = fixture(t), target = fixture(t)
  source.installer.definePrompt(prompt('review', 'Review changes.'))
  await source.installer.defineMcp({ ...remote, transport: 'streamable-http', oauth: { enabled: true, scope: 'read' } })
  await source.installer.defineMcp({ name: 'local', transport: 'stdio', command: 'example' })
  const exported = source.installer.exportManifest().manifest
  const body = { action: 'preview', manifest: JSON.stringify(exported) }
  for (const changes of [{ delegated: true }, { hall: false }, { id: 'workspace' }, { human: false }]) {
    assert.equal((await target.run(body, { ...hall, ...changes })).code, 'FORBIDDEN')
  }
  const plan = await target.run(body)
  assert.equal(plan.ready, 2)
  assert.equal(plan.rows.filter(r => r.status === 'manual').length, 1)
  assert.ok(!target.entry('pool:mcp:docs') && !target.entry('pool:prompt:review'))
  const request = confirm(plan.token)
  assert.equal((await target.run({ ...request, confirmed: false })).ok, false)
  assert.equal((await target.run({ ...request, manifest: exported })).ok, false)
  assert.equal((await target.run(request, { ...hall, delegated: true })).ok, false)
  const [res, replay] = await Promise.all([target.run(request), target.run(request)])
  assert.equal(replay.code, 'INVALID_TOKEN')
  assert.equal(res.installed, 2)
  assert.equal(res.failed, 0)
  assert.equal(res.skipped, 1)
  const state = createResourceCenter(target).internal.snapshot()
  assert.equal(state.entries['pool:prompt:review']?.payload.prompt.text, 'Review changes.')
  assert.equal(state.entries['pool:mcp:docs']?.payload.mcpConfig.url, remote.url)
  assert.equal(state.entries['pool:mcp:docs']?.payload.mcpConfig.oauth.scope, 'read')
  assert.ok(!state.entries['pool:mcp:local'])
  const again = await target.run(body)
  assert.equal(again.ready, 0)
  assert.equal(again.rows.filter(r => r.status === 'exists').length, 2)
  assert.ok(!again.token)
})

test('清单锁定来源、冲突和部分失败 / pinned sources, no overwrite, independent results', async t => {
  const pinned = 'a'.repeat(40), versions = []
  const { run, installer, entry } = fixture(t, {
    async previewGithub(input) {
      versions.push(input.version)
      return { ...input, ref: input.version, integrity: 'fixture', fileCount: 1 }
    },
    async downloadGithub() { throw Error('fixture download failure') },
  })
  for (const invalid of ['{', { ...manifest([]), schema: 2 }, { ...manifest([]), redacted: false }, manifest(Array(65).fill(remote))]) {
    assert.equal((await run({ action: 'preview', manifest: invalid })).code, 'INVALID_MANIFEST')
  }
  const doc = manifest([
    { kind: 'tool', sourceType: 'github', name: 'spacejs_review', source: 'demo/repo', path: 'tool.mjs', ref: 'main', version: pinned },
    { ...remote, oauth: { enabled: true, headers: {} } }, { ...remote, name: 'bad', url: remote.url + '?x=1' },
    { ...remote, name: 'injected', command: 'not-allowed' }, prompt('race', 'From file'), prompt('retain', 'Reviewed'),
    prompt('repeat', 'First'), prompt('repeat', 'Second'), { ...remote, name: 'local', devLink: true },
    { kind: 'plugin', name: 'demo', source: 'demo', sourceType: 'npm', version: 'latest' },
  ])
  const plan = await run({ action: 'preview', manifest: doc })
  assert.equal(plan.ready, 3)
  assert.equal(versions.join(''), pinned)
  assert.equal(plan.rows.filter(r => r.status === 'duplicate').length, 2)
  assert.equal(plan.rows.filter(r => r.status === 'invalid').length, 4)
  doc.items[5].text = 'Changed after review'
  installer.definePrompt(prompt('race', 'Local'))
  const res = await run(confirm(plan.token))
  assert.equal(res.failed, 1)
  assert.equal(res.installed, 1)
  assert.equal(res.rows[4].status, 'exists')
  assert.equal(entry('pool:prompt:race')?.payload.prompt.text, 'Local')
  assert.equal(entry('pool:prompt:retain')?.payload.prompt.text, 'Reviewed')
  assert.ok(!entry('pool:prompt:repeat') && !entry('pool:mcp:injected'))
})

test('同名提示词确认绑定内容与原版本 / prompt diff cannot be skipped, changed or replayed', t => {
  const { installer, entry } = fixture(t)
  const write = text => ({ name: 'review', text })
  const diff = text => installer.definePrompt({ ...write(text), previewDiffOnly: true })
  const apply = (text, ticket) => installer.definePrompt({ ...write(text), diffToken: ticket.diffToken, confirmed: true })
  const rejected = fn => assert.throws(fn, e => e.code === 'PREVIEW_REQUIRED')
  installer.definePrompt(write('one'))
  rejected(() => installer.definePrompt(write('two')))
  rejected(() => apply('three', diff('two')))
  const a = diff('two'), b = diff('three')
  assert.equal(a.previousText, 'one')
  assert.equal(a.incomingText, 'two')
  assert.equal(entry('pool:prompt:review').payload.prompt.text, 'one')
  assert.equal(apply('two', a).ok, true)
  rejected(() => apply('two', a))
  rejected(() => apply('three', b))
  assert.equal(entry('pool:prompt:review').payload.prompt.text, 'two')
})

async function panel(t, request) {
  const client = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const code = client.slice(client.indexOf('function ResourceCenterPanel(props)'), client.indexOf('function MigrationPanel(props)'))
  const Panel = new Function('React', 'h', 'roleText', code + '\nreturn ResourceCenterPanel;')(React, React.createElement, (_, en) => en)
  let view
  await act(async () => { view = create(React.createElement(Panel, {
    request: async (route, body) => route === '/resource-center' ? { ok: true, rows: [], spaces: [] } : request(route, body),
    spaceId: '', spaces: [],
  })) })
  t.after(async () => { await act(async () => { view.unmount() }) })
  const get = props => view.root.findByProps(props)
  const buttons = key => view.root.findAllByProps({ 'data-rc-action': key })
  const click = key => act(async () => { await buttons(key)[0].props.onClick() })
  const tab = name => act(async () => { get({ 'data-rc-pool-tab': name }).props.onClick() })
  const edit = (props, value) => act(async () => { get(props).props.onChange({ target: { value } }) })
  await click('open-pool-install')
  return { get, buttons, click, tab, edit }
}

test('旧响应与旧按钮失效 / late responses, MCP name, bin, search selection and tab switch', async t => {
  let reply, index = 0
  const installs = []
  const ui = await panel(t, async (_, body) => {
    if (body?.action === 'search') return { ok: true, items: [{ name: 'other', source: 'other' }] }
    if (body?.action === 'preview') {
      const id = ++index
      if (id === 1) await new Promise(resolve => { reply = resolve })
      return { ok: true, token: String(id), preview: { name: 'item-' + id, version: '1' } }
    }
    if (body?.action === 'install') installs.push(body.token)
    return { ok: true }
  })
  const field = (key, v) => ui.edit({ 'data-rc-pool-field': key }, v)
  const confirmButtons = () => ui.buttons('pool-confirm-install')
  await field('source', 'example')
  await ui.click('pool-search')
  let first
  await act(async () => { first = ui.buttons('pool-preview')[0].props.onClick() })
  await field('name', 'new')
  await ui.click('pool-preview')
  await act(async () => { reply(); await first })
  await ui.click('pool-confirm-install')
  assert.equal(installs.join(''), '2')
  for (const change of [() => field('name', 'again'), () => field('bin', 'picked'), () => ui.click('pool-select-source'), () => ui.tab('manual')]) {
    await ui.click('pool-preview')
    const old = confirmButtons()[0].props.onClick
    await change()
    await act(async () => { await old() })
    assert.equal(confirmButtons().length, 0)
    assert.equal(installs.length, 1)
  }
})

test('大厅交互到持久化 / prompt and restore preview gate actual writes', async t => {
  const { run, installer, entry } = fixture(t)
  installer.definePrompt({ name: 'review', text: 'First' })
  const ui = await panel(t, (route, body) => {
    if (route === '/pool-manifest') return run(body)
    if (body?.action === 'define_prompt') return installer.definePrompt(body)
    return { ok: true }
  })
  const manual = (key, value) => ui.edit({ 'data-rc-pool-manual': key }, value)
  await ui.tab('manual'); await manual('kind', 'prompt'); await manual('name', 'review')
  await manual('promptText', 'Second'); await ui.click('pool-define-submit')
  assert.equal(ui.get({ 'data-rc-prompt-diff': true }).findAllByType('textarea')[0].props.value, 'First')
  assert.equal(entry('pool:prompt:review').payload.prompt.text, 'First')
  await manual('promptText', 'Third')
  assert.equal(ui.buttons('pool-confirm-prompt').length, 0)
  await ui.click('pool-define-submit'); await ui.click('pool-confirm-prompt')
  assert.equal(entry('pool:prompt:review').payload.prompt.text, 'Third')
  await ui.tab('manifest')
  const paste = name => ui.edit({ 'data-rc-pool-manifest': true }, JSON.stringify(manifest([prompt(name, 'Add')])))
  await paste('first'); await ui.click('pool-preview-manifest')
  assert.equal(ui.buttons('pool-confirm-manifest').length, 1)
  await paste('second')
  assert.equal(ui.buttons('pool-confirm-manifest').length, 0)
  await ui.click('pool-preview-manifest'); await ui.click('pool-confirm-manifest')
  assert.equal(ui.get({ 'data-rc-manifest-status': 'installed' }).type, 'li')
  assert.ok(!entry('pool:prompt:first'))
  assert.equal(entry('pool:prompt:second')?.payload.prompt.text, 'Add')
})
