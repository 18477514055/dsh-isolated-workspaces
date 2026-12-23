// Offline React interaction tests for InstructionsPanel and ConfigSyncPanel.
// Both fragments are evaluated exactly as the client factory will use them:
// React, h and roleText in scope, no module system and no globals.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { act, create } from 'react-test-renderer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = React.createElement
const INS_SOURCE = readFileSync(new URL('../tools/instructions-panel.inc', import.meta.url), 'utf8')
const SYNC_SOURCE = readFileSync(new URL('../tools/sync-panel.inc', import.meta.url), 'utf8')
const ROUTE_INS = '/instance-instructions'
const ROUTE_SYNC = '/center-sync'

function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) }
function tick() { return new Promise(resolve => setImmediate(resolve)) }
async function settle(rounds = 3) {
  for (let i = 0; i < rounds; i++) await act(async () => { await tick() })
}
function build(source, returnExpr, langRef) {
  const factory = new Function('React', 'h', 'roleText', source + '\nreturn ' + returnExpr)
  return factory(React, h, (zh, en) => langRef.lang === 'en' ? en : zh)
}
function nodeText(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join(' ')
  if (!node || !Array.isArray(node.children)) return ''
  return node.children.map(nodeText).join(' ')
}
function textOf(view) { return nodeText(view.toJSON()) }
async function mount(t, element) {
  let view
  await act(async () => { view = create(element) })
  t.after(async () => { if (view) { const old = view; view = null; await act(async () => { old.unmount() }) } })
  await settle()
  return view
}
function allBy(view, attr, value, tag) {
  return view.root.findAll(n => (!tag || n.type === tag) && n.props && n.props[attr] === value)
}
function oneBy(view, attr, value, tag) {
  const found = allBy(view, attr, value, tag)
  assert.equal(found.length, 1, 'Expected one ' + (tag || 'node') + ' with ' + attr + '=' + value + ', got ' + found.length)
  return found[0]
}
async function click(node) {
  assert.ok(node, 'Missing clickable node')
  assert.ok(!node.props.disabled, 'Button disabled')
  await act(async () => { const r = node.props.onClick(); if (r && typeof r.then === 'function') await r })
  await settle()
}
async function change(node, event) {
  assert.ok(node, 'Missing changeable node')
  await act(async () => { const r = node.props.onChange(event); if (r && typeof r.then === 'function') await r })
  await settle()
}

function makeInsServer() {
  const calls = []
  const docs = {
    user: {
      id: 'user', kind: 'user', scope: 'self-user', path: '/tmp/home-a/AGENTS.md', role: 'user',
      exists: true, revision: 'sha256:user-v1', content: '# USER V1\n', revNo: 1,
      requiresAck: false, shared: false,
      affected: [{ id: 'ws-a', name: 'Workspace A', self: true }],
      notice: '本实例官方用户指令，只影响 Workspace A。',
      noticeEn: 'Official user instructions for this instance; only Workspace A is affected.',
      status: 'ok',
    },
    'project:shared': {
      id: 'project:shared', kind: 'project', scope: 'project-original', path: '/tmp/shared-project/AGENTS.md', role: 'primary',
      exists: true, revision: 'sha256:shared-v1', content: '# SHARED V1\n', revNo: 1,
      requiresAck: true, shared: true,
      affected: [{ id: 'ws-a', name: 'Workspace A', self: true }, { id: 'ws-b', name: 'Workspace B', self: false }],
      notice: '项目指令原件会影响使用该目录的多个实例：Workspace A、Workspace B。',
      noticeEn: 'This project original affects every instance using the directory: Workspace A, Workspace B.',
      status: 'ok',
    },
  }
  const state = { calls, docs, onWrite: null }
  function metaOf(doc) {
    const out = {}
    for (const key of Object.keys(doc)) if (key !== 'content' && key !== 'revNo') out[key] = clone(doc[key])
    return out
  }
  async function request(route, body) {
    if (body === undefined) calls.push({ route })
    else calls.push({ route, body: clone(body) })
    if (route === ROUTE_INS && body === undefined) {
      return { ok: true, instance: { id: 'ws-a', name: 'Workspace A' }, targets: Object.values(docs).map(metaOf) }
    }
    if (body === undefined && typeof route === 'string' && route.startsWith(ROUTE_INS + '?id=')) {
      const id = decodeURIComponent(route.slice(route.indexOf('=') + 1))
      const doc = docs[id]
      if (!doc) return { ok: false, code: 'UNKNOWN_TARGET', error: 'Unknown instruction target' }
      return Object.assign({ ok: true }, clone(metaOf(doc)), { content: doc.content })
    }
    if (route === ROUTE_INS && body !== undefined) {
      if (typeof state.onWrite === 'function') {
        const custom = await state.onWrite(clone(body), state)
        if (custom !== undefined) return custom
      }
      const doc = docs[body.id]
      if (!doc) return { ok: false, code: 'UNKNOWN_TARGET', error: 'Unknown instruction target' }
      if (typeof body.baseRevision !== 'string' || !body.baseRevision) return { ok: false, code: 'BASE_REVISION_REQUIRED', error: 'baseRevision required' }
      if (body.baseRevision !== doc.revision) {
        return {
          ok: false, code: 'CONFLICT', conflict: true,
          error: '原件已在别处被修改，已拒绝覆盖；请重新读取并对比后再保存',
          id: doc.id, baseRevision: body.baseRevision, current: { revision: doc.revision },
        }
      }
      if (doc.requiresAck && body.acknowledgeImpact !== true) {
        return {
          ok: false, code: 'IMPACT_ACK_REQUIRED', requiresAck: true,
          error: doc.notice, id: doc.id, affected: clone(doc.affected),
          notice: doc.notice, noticeEn: doc.noticeEn, current: { revision: doc.revision },
        }
      }
      if (doc.content === body.content) {
        return { ok: true, changed: false, id: doc.id, revision: doc.revision, affected: clone(doc.affected), requiresAck: doc.requiresAck }
      }
      doc.content = body.content
      doc.revNo += 1
      doc.revision = 'sha256:' + doc.id.replace(/[^a-z0-9]/gi, '') + '-v' + doc.revNo
      doc.exists = true
      return {
        ok: true, changed: true, id: doc.id, path: doc.path, revision: doc.revision, exists: true,
        size: Buffer.byteLength(doc.content, 'utf8'), modifiedAt: '2026-12-23T00:00:00.000Z',
        affected: clone(doc.affected), affectedIds: doc.affected.map(x => x.id),
        requiresAck: doc.requiresAck, notice: doc.notice, noticeEn: doc.noticeEn,
      }
    }
    throw new Error('Unexpected InstructionsPanel request: ' + route)
  }
  return { request, calls, state, posts: () => calls.filter(c => c.body !== undefined).map(c => c.body) }
}

function samplePreview(body) {
  return {
    ok: true,
    action: 'preview',
    source: { id: body.sourceId, name: body.sourceId === 'main' ? '主界面' : body.sourceId, kind: body.sourceId === 'main' ? 'main' : 'space' },
    fields: [
      { id: 'appSettings', zh: '通用设置', en: 'App settings', separate: false, selected: true },
      { id: 'templates', zh: '模板（单列）', en: 'Templates (separate)', separate: true, selected: false },
    ],
    targets: body.targetIds.map((tid, index) => ({
      id: tid,
      name: tid === 'ws-a' ? '空间 A' : tid === 'ws-b' ? '空间 B' : tid,
      status: 'ready',
      items: [
        {
          group: 'appSettings', id: 'locale', name: 'locale', entryId: 'locale', change: 'modify', selected: true,
          counts: { add: 0, modify: 1, remove: 0, same: 1, protected: 0, selected: 1 },
          fields: [
            { path: 'language', change: 'modify', selected: true },
            { path: 'unchangedSecret', change: 'same', selected: true },
          ],
        },
        {
          group: 'appSettings', id: 'permission', name: 'permission', entryId: 'permission', change: 'protected', selected: false,
          counts: { add: 0, modify: 0, remove: 0, same: 0, protected: 1, selected: 0 },
          fields: [{ path: '*', change: 'protected', protected: true, selected: false }],
        },
        {
          group: 'templates', id: 'dsh-int-model-router', name: 'dsh-int-model-router', label: 'router/routes.json',
          change: 'add', selected: false,
          counts: { add: 1, modify: 0, remove: 0, same: 0, protected: 0, selected: 0 },
          fields: [{ path: 'templates.t1', change: 'add', selected: false }],
        },
      ],
      counts: { add: 1, modify: 1, remove: 0, same: 1, protected: 1, selected: 1 },
      files: ['cordis.patch.yml'],
      record: false,
    })),
    summary: { targets: body.targetIds.length, changes: body.targetIds.length, unchanged: 0, protectedFields: body.targetIds.length },
  }
}

function makeSyncServer(options = {}) {
  const calls = []
  const state = { calls, onPreview: null, onApply: null, onRollback: null }
  async function request(route, body) {
    if (route === '/resource-center' && body === undefined) {
      calls.push({ route })
      return { ok: true, rows: [], spaces: clone(options.spaces || []) }
    }
    if (route !== ROUTE_SYNC) throw new Error('Unexpected ConfigSyncPanel route: ' + route)
    assert.ok(body && typeof body === 'object', 'POST /center-sync requires a JSON object')
    calls.push({ route, body: clone(body) })
    if (body.action === 'preview') {
      if (typeof state.onPreview === 'function') return await state.onPreview(clone(body))
      return samplePreview(body)
    }
    if (body.action === 'apply') {
      if (typeof state.onApply === 'function') return await state.onApply(clone(body))
      const backupId = 'sync-123-abcdef'
      return {
        ok: true, action: 'apply', changed: true, backupId,
        targets: body.targetIds.map(id => ({ id, name: id === 'ws-a' ? '空间 A' : '空间 B', status: 'applied', files: ['cordis.patch.yml'], record: false, appliedFields: [] })),
        summary: { targets: body.targetIds.length, applied: body.targetIds.length, unchanged: 0, backupId },
      }
    }
    if (body.action === 'rollback') {
      if (typeof state.onRollback === 'function') return await state.onRollback(clone(body))
      return {
        ok: true, action: 'rollback', backupId: body.backupId || 'sync-latest', restoredCount: 2,
        targets: [
          { id: 'ws-a', name: '空间 A', status: 'restored', files: 1, record: false },
          { id: 'ws-b', name: '空间 B', status: 'restored', files: 1, record: false },
        ],
      }
    }
    throw new Error('Unexpected sync action: ' + body.action)
  }
  return { request, calls, posts: () => calls.filter(c => c.route === ROUTE_SYNC).map(c => c.body), state }
}

test('InstructionsPanel edits user original, refreshes revision, and confirms shared project impact', async t => {
  const server = makeInsServer()
  const langRef = { lang: 'zh' }
  const Panel = build(INS_SOURCE, 'InstructionsPanel', langRef)
  const props = { request: server.request }
  const view = await mount(t, h(Panel, props))

  assert.deepEqual(server.calls.slice(0, 2).map(c => c.route), [ROUTE_INS, ROUTE_INS + '?id=user'])
  assert.equal(server.posts().length, 0)
  assert.equal(oneBy(view, 'data-ins-editor', true, 'textarea').props.value, '# USER V1\n')
  assert.equal(oneBy(view, 'data-ins-action', 'save', 'button').props.disabled, true)
  const text = textOf(view)
  assert.match(text, /指令与原件/)
  assert.match(text, /本实例用户指令/)
  assert.match(text, /与原件一致/)
  assert.match(text, /AGENTS\.md/)

  // English is served by the same roleText hook without a separate component.
  langRef.lang = 'en'
  await act(async () => { view.update(h(Panel, props)) })
  assert.match(textOf(view), /Instructions & originals/)
  assert.match(textOf(view), /Save original/)
  langRef.lang = 'zh'
  await act(async () => { view.update(h(Panel, props)) })

  // Own user original: save directly with baseRevision, no impact prompt.
  await change(oneBy(view, 'data-ins-editor', true, 'textarea'), { target: { value: '# USER V2\n' } })
  assert.equal(oneBy(view, 'data-ins-role', 'dirty', 'span').props.children, '未保存的草稿')
  assert.equal(oneBy(view, 'data-ins-action', 'save', 'button').props.disabled, false)
  await click(oneBy(view, 'data-ins-action', 'save', 'button'))
  assert.equal(server.posts().length, 1)
  assert.deepEqual(server.posts()[0], { id: 'user', content: '# USER V2\n', baseRevision: 'sha256:user-v1' })
  assert.equal(server.state.docs.user.content, '# USER V2\n')
  assert.equal(oneBy(view, 'data-ins-editor-card', true, 'div').props['data-ins-revision'], 'sha256:user-v2')
  assert.match(oneBy(view, 'data-ins-feedback', 'ok', 'div').props.children, /已保存原件/)
  assert.equal(oneBy(view, 'data-ins-editor', true, 'textarea').props.value, '# USER V2\n')
  assert.equal(oneBy(view, 'data-ins-action', 'save', 'button').props.disabled, true)

  // A second save must carry the new revision, not the stale one.
  await change(oneBy(view, 'data-ins-editor', true, 'textarea'), { target: { value: '# USER V3\n' } })
  await click(oneBy(view, 'data-ins-action', 'save', 'button'))
  assert.equal(server.posts().length, 2)
  assert.deepEqual(server.posts()[1], { id: 'user', content: '# USER V3\n', baseRevision: 'sha256:user-v2' })
  assert.equal(oneBy(view, 'data-ins-editor-card', true, 'div').props['data-ins-revision'], 'sha256:user-v3')

  // Shared project original: first Save opens impact confirmation and sends nothing.
  await click(oneBy(view, 'data-ins-target', 'project:shared', 'button'))
  assert.match(server.calls.at(-1).route, /instance-instructions\?id=project%3Ashared$/)
  assert.equal(oneBy(view, 'data-ins-editor', true, 'textarea').props.value, '# SHARED V1\n')
  await change(oneBy(view, 'data-ins-editor', true, 'textarea'), { target: { value: '# SHARED V2\n' } })
  await click(oneBy(view, 'data-ins-action', 'save', 'button'))
  assert.equal(server.posts().length, 2, 'impact confirmation must precede the POST')
  const ack = oneBy(view, 'data-ins-ack', true, 'div')
  assert.match(nodeText(ack), /共享项目原件/)
  assert.match(nodeText(ack), /Workspace B/)
  assert.ok(oneBy(view, 'data-ins-affected', 'ws-b', 'li'), 'foreign affected instance must be listed')
  assert.deepEqual(allBy(view, 'data-ins-action', 'confirm-save', 'button').length, 1)

  // Cancel leaves the draft intact and still sends nothing.
  await click(oneBy(view, 'data-ins-action', 'cancel-ack', 'button'))
  assert.equal(allBy(view, 'data-ins-ack', true, 'div').length, 0)
  assert.equal(server.posts().length, 2)
  assert.equal(oneBy(view, 'data-ins-editor', true, 'textarea').props.value, '# SHARED V2\n')

  // Confirmed save carries acknowledgeImpact:true and the original baseRevision.
  await click(oneBy(view, 'data-ins-action', 'save', 'button'))
  await click(oneBy(view, 'data-ins-action', 'confirm-save', 'button'))
  assert.equal(server.posts().length, 3)
  assert.deepEqual(server.posts()[2], {
    id: 'project:shared', content: '# SHARED V2\n', baseRevision: 'sha256:shared-v1', acknowledgeImpact: true,
  })
  assert.equal(server.state.docs['project:shared'].content, '# SHARED V2\n')
  assert.equal(oneBy(view, 'data-ins-editor-card', true, 'div').props['data-ins-revision'], 'sha256:projectshared-v2')
  assert.equal(allBy(view, 'data-ins-ack', true, 'div').length, 0)
  assert.match(oneBy(view, 'data-ins-feedback', 'ok', 'div').props.children, /已保存原件/)
})

test('InstructionsPanel conflict keeps the draft, blocks save, reloads disk content and retries on the new revision', async t => {
  const server = makeInsServer()
  let conflicted = false
  server.state.onWrite = async function (body, state) {
    if (conflicted) return undefined
    conflicted = true
    assert.equal(body.id, 'user')
    assert.equal(body.baseRevision, 'sha256:user-v1')
    // Simulate an external editor changing the original before our stale save arrives.
    state.docs.user.content = 'REMOTE V2\n'
    state.docs.user.revision = 'sha256:user-remote-v2'
    return {
      ok: false, code: 'CONFLICT', conflict: true,
      error: '原件已在别处被修改，已拒绝覆盖；请重新读取并对比后再保存',
      id: 'user', baseRevision: 'sha256:user-v1', current: { revision: 'sha256:user-remote-v2' },
    }
  }
  const langRef = { lang: 'zh' }
  const Panel = build(INS_SOURCE, 'InstructionsPanel', langRef)
  const view = await mount(t, h(Panel, { request: server.request }))

  await change(oneBy(view, 'data-ins-editor', true, 'textarea'), { target: { value: 'LOCAL DRAFT\n' } })
  await click(oneBy(view, 'data-ins-action', 'save', 'button'))
  assert.equal(server.posts().length, 1)
  assert.equal(oneBy(view, 'data-ins-editor', true, 'textarea').props.value, 'LOCAL DRAFT\n', 'conflict must not discard the draft')
  const conflict = oneBy(view, 'data-ins-conflict', true, 'div')
  assert.match(nodeText(conflict), /原件已被修改，未覆盖/)
  assert.match(nodeText(conflict), /原件已在别处被修改/)
  assert.equal(oneBy(view, 'data-ins-action', 'save', 'button').props.disabled, true, 'stale save is blocked while conflict remains')
  assert.equal(oneBy(view, 'data-ins-action', 'reload', 'button').props.children, '重新读取最新原件')

  // Reload reads the disk original and replaces the draft with the observable new revision.
  const beforeReload = server.calls.length
  await click(oneBy(view, 'data-ins-action', 'reload', 'button'))
  assert.equal(server.calls[beforeReload].route, ROUTE_INS + '?id=user')
  assert.equal(allBy(view, 'data-ins-conflict', true, 'div').length, 0)
  assert.equal(oneBy(view, 'data-ins-editor', true, 'textarea').props.value, 'REMOTE V2\n')
  assert.equal(oneBy(view, 'data-ins-editor-card', true, 'div').props['data-ins-revision'], 'sha256:user-remote-v2')
  assert.match(oneBy(view, 'data-ins-feedback', 'notice', 'div').props.children, /已重新读取最新原件/)
  assert.equal(oneBy(view, 'data-ins-action', 'save', 'button').props.disabled, true)

  // After review the user merges their intent and saves against the new revision.
  await change(oneBy(view, 'data-ins-editor', true, 'textarea'), { target: { value: 'MERGED V3\n' } })
  await click(oneBy(view, 'data-ins-action', 'save', 'button'))
  assert.equal(server.posts().length, 2)
  assert.deepEqual(server.posts()[1], { id: 'user', content: 'MERGED V3\n', baseRevision: 'sha256:user-remote-v2' })
  assert.equal(server.state.docs.user.content, 'MERGED V3\n')
  assert.equal(allBy(view, 'data-ins-conflict', true, 'div').length, 0)
})

test('InstructionsPanel opens impact confirmation on a late IMPACT_ACK_REQUIRED without auto-retrying', async t => {
  const server = makeInsServer()
  server.state.docs['project:shared'].requiresAck = false
  let first = true
  server.state.onWrite = async function (body, state) {
    if (!first) return undefined
    first = false
    assert.equal(body.id, 'project:shared')
    assert.equal(body.acknowledgeImpact, undefined)
    return {
      ok: false, code: 'IMPACT_ACK_REQUIRED', requiresAck: true,
      error: '共享原件需要确认影响范围',
      affected: clone(state.docs['project:shared'].affected),
      notice: state.docs['project:shared'].notice,
      noticeEn: state.docs['project:shared'].noticeEn,
    }
  }
  const langRef = { lang: 'en' }
  const Panel = build(INS_SOURCE, 'InstructionsPanel', langRef)
  const view = await mount(t, h(Panel, { request: server.request }))
  await click(oneBy(view, 'data-ins-target', 'project:shared', 'button'))
  await change(oneBy(view, 'data-ins-editor', true, 'textarea'), { target: { value: '# LATE ACK\n' } })
  await click(oneBy(view, 'data-ins-action', 'save', 'button'))
  assert.equal(server.posts().length, 1, 'late acknowledgement must not automatically retry the POST')
  const ack = oneBy(view, 'data-ins-ack', true, 'div')
  assert.match(nodeText(ack), /Edit this shared project original/)
  assert.match(nodeText(ack), /Workspace B/)
  await click(oneBy(view, 'data-ins-action', 'confirm-save', 'button'))
  assert.equal(server.posts().length, 2)
  assert.deepEqual(server.posts()[1], {
    id: 'project:shared', content: '# LATE ACK\n', baseRevision: 'sha256:shared-v1', acknowledgeImpact: true,
  })
  assert.equal(server.state.docs['project:shared'].content, '# LATE ACK\n')
})

test('InstructionsPanel readOnly shows only observed effective blocks, never reads originals, and switches sessions', async t => {
  const calls = []
  const previews = {
    s1: {
      ok: true, readOnly: true, observedOnly: true,
      blocks: [
        { sourceId: 'instructions:primary-agents-md', title: 'Observed user instructions', layer: 'observed', observed: true, readOnly: true, effectiveText: 'OBSERVED-ONE', originalText: 'OBSERVED-ONE', estimatedTokens: 9999 },
        { sourceId: 'workspace:space-prompt', title: 'Saved but inactive', layer: 'space', editableKind: 'space-prompt', enabled: true, originalText: 'SAVED-BUT-INACTIVE', effectiveText: 'SAVED-BUT-INACTIVE', estimatedTokens: 12 },
        { sourceId: 'ledger:active', title: 'Disabled observed', layer: 'observed', observed: true, enabled: false, effectiveText: 'HIDDEN-DISABLED' },
      ],
    },
    s2: {
      ok: true, readOnly: true, observedOnly: true,
      blocks: [{ sourceId: 'instructions:primary-agents-md', title: 'Observed two', layer: 'observed', observed: true, readOnly: true, effectiveText: 'OBSERVED-TWO', originalText: 'OBSERVED-TWO' }],
    },
  }
  async function request(route, body) {
    assert.equal(body, undefined, 'readOnly must use GET-style calls only')
    calls.push(route)
    assert.ok(!route.startsWith('/instance-instructions'), 'readOnly must never call original-file endpoints')
    if (route === '/instance-policy') return { ok: true, sessions: [{ id: 's1', title: '讨论 A' }, { id: 's2', title: '讨论 B' }] }
    if (route.startsWith('/context/preview')) {
      const sid = route.includes('?sessionId=') ? decodeURIComponent(route.split('=')[1]) : ''
      return clone(previews[sid])
    }
    throw new Error('Unexpected readOnly request: ' + route)
  }
  const langRef = { lang: 'zh' }
  const Panel = build(INS_SOURCE, 'InstructionsPanel', langRef)
  const props = { request, readOnly: true }
  const view = await mount(t, h(Panel, props))

  assert.deepEqual(calls, ['/instance-policy', '/context/preview?sessionId=s1'])
  assert.equal(oneBy(view, 'data-ins-root', true, 'section').props['data-ins-mode'], 'readonly')
  const text = textOf(view)
  assert.match(text, /只读 · 仅已观测/)
  assert.match(text, /OBSERVED-ONE/)
  assert.match(text, /Observed user instructions/)
  assert.doesNotMatch(text, /SAVED-BUT-INACTIVE/)
  assert.doesNotMatch(text, /HIDDEN-DISABLED/)
  assert.doesNotMatch(text, /9999/)
  assert.doesNotMatch(text, /tokens/)
  assert.equal(view.root.findAllByType('textarea').length, 0)
  assert.equal(allBy(view, 'data-ins-action', 'save').length, 0)
  assert.equal(oneBy(view, 'data-ins-session', true, 'select').props.value, 's1')

  await change(oneBy(view, 'data-ins-session', true, 'select'), { target: { value: 's2' } })
  assert.equal(calls.at(-1), '/context/preview?sessionId=s2')
  assert.match(textOf(view), /OBSERVED-TWO/)
  assert.doesNotMatch(textOf(view), /OBSERVED-ONE/)
  assert.equal(oneBy(view, 'data-ins-observed', 'instructions:primary-agents-md', 'article') !== undefined, true)

  const callCount = calls.length
  await click(oneBy(view, 'data-ins-action', 'refresh-observed', 'button'))
  assert.equal(calls.length, callCount + 1)
  assert.equal(calls.at(-1), '/context/preview?sessionId=s2')

  langRef.lang = 'en'
  await act(async () => { view.update(h(Panel, props)) })
  const en = textOf(view)
  assert.match(en, /Instructions & originals/)
  assert.match(en, /Read-only · Observed only/)
  assert.match(en, /Refresh observed/)
  assert.match(en, /OBSERVED-TWO/)
})

test('InstructionsPanel readOnly empty state, no-session preview, errors and retry never fall back to files', async t => {
  const calls = []
  let failOnce = true
  async function request(route, body) {
    assert.equal(body, undefined)
    calls.push(route)
    assert.ok(!route.startsWith('/instance-instructions'))
    if (route === '/instance-policy') return { ok: true, sessions: [] }
    if (route === '/context/preview') {
      if (failOnce) { failOnce = false; return { ok: false, error: '预览暂不可用' } }
      return {
        ok: true, readOnly: true, observedOnly: true, knownSessions: ['s9'],
        blocks: [{ sourceId: 'global:observed', title: 'Global observed', layer: 'observed', observed: true, readOnly: true, effectiveText: 'OBSERVED-GLOBAL' }],
      }
    }
    if (route === '/context/preview?sessionId=s9') {
      return { ok: true, readOnly: true, observedOnly: true, blocks: [{ sourceId: 'instructions:s9', title: 'Session s9 observed', layer: 'observed', observed: true, readOnly: true, effectiveText: 'OBSERVED-S9' }] }
    }
    throw new Error('Unexpected route: ' + route)
  }
  const Panel = build(INS_SOURCE, 'InstructionsPanel', { lang: 'zh' })
  const view = await mount(t, h(Panel, { request, readOnly: true }))
  assert.deepEqual(calls, ['/instance-policy', '/context/preview'])
  assert.match(oneBy(view, 'data-ins-error', true, 'div').props.children.map(x => x.props ? x.props.children : x).flat(3).join(' '), /预览暂不可用|重试/)
  await click(oneBy(view, 'data-ins-action', 'retry-observed', 'button'))
  assert.equal(calls.at(-1), '/context/preview')
  assert.match(textOf(view), /OBSERVED-GLOBAL/)
  assert.doesNotMatch(textOf(view), /OBSERVED-ONE/)
  assert.equal(calls.some(r => r.startsWith('/instance-instructions')), false)
  // Session choices can also come from the observed preview's knownSessions (space mode).
  const sessionSelect = oneBy(view, 'data-ins-session', true, 'select')
  assert.deepEqual(sessionSelect.findAllByType('option').map(o => o.props.value), ['', 's9'])
  await change(sessionSelect, { target: { value: 's9' } })
  assert.equal(calls.at(-1), '/context/preview?sessionId=s9')
  assert.match(textOf(view), /OBSERVED-S9/)
  assert.equal(calls.some(r => r.startsWith('/instance-instructions')), false)

  // Empty observed list has an explicit empty state.
  const emptyPanel = build(INS_SOURCE, 'InstructionsPanel', { lang: 'en' })
  async function emptyRequest(route, body) {
    assert.equal(body, undefined)
    if (route === '/instance-policy') return { ok: true, sessions: [] }
    return { ok: true, readOnly: true, observedOnly: true, blocks: [] }
  }
  const emptyView = await mount(t, h(emptyPanel, { request: emptyRequest, readOnly: true }))
  assert.match(textOf(emptyView), /No effective content has been observed yet/)
  assert.match(textOf(emptyView), /Current files are not read/)
  assert.equal(emptyView.root.findAllByType('textarea').length, 0)
})

test('ConfigSyncPanel hall previews, selects individual diff fields, applies with fields only, and undoes via rollback', async t => {
  const spaces = [{ id: 'ws-a', name: '空间 A' }, { id: 'ws-b', name: '空间 B' }, { id: 'ws-arch', name: '归档空间', archived: true }]
  const server = makeSyncServer({ spaces })
  server.state.onPreview = async body => samplePreview(body)
  const langRef = { lang: 'zh' }
  const Panel = build(SYNC_SOURCE, 'ConfigSyncPanel', langRef)
  const view = await mount(t, h(Panel, { request: server.request, spaceId: '', spaces }))

  assert.equal(server.calls.length, 0, 'provided spaces should not trigger an extra resource-center call')
  const source = oneBy(view, 'data-sync-source', true, 'select')
  assert.equal(source.props.value, 'main')
  assert.deepEqual(source.findAllByType('option').map(o => o.props.value), ['main', 'default', 'blank', 'ws-a', 'ws-b'])
  const targetBoxes = view.root.findAll(n => n.type === 'input' && n.props && n.props['data-sync-target'] !== undefined)
  assert.deepEqual(targetBoxes.map(n => n.props['data-sync-target']), ['ws-a', 'ws-b'])
  assert.equal(oneBy(view, 'data-sync-action', 'preview', 'button').props.disabled, true)
  assert.match(textOf(view), /请选择至少一个目标空间/)

  await change(allBy(view, 'data-sync-target', 'ws-a', 'input')[0], { target: { checked: true } })
  await change(allBy(view, 'data-sync-target', 'ws-b', 'input')[0], { target: { checked: true } })
  assert.equal(oneBy(view, 'data-sync-action', 'preview', 'button').props.disabled, false)
  await click(oneBy(view, 'data-sync-action', 'preview', 'button'))
  assert.equal(server.posts().length, 1)
  assert.deepEqual(server.posts()[0], { sourceId: 'main', targetIds: ['ws-a', 'ws-b'], action: 'preview', includeData: false })
  assert.match(textOf(view), /差异预览/)
  assert.match(textOf(view), /受保护（不复制）/)
  assert.doesNotMatch(textOf(view), /unchangedSecret/, 'same fields are omitted from the diff')
  assert.match(textOf(view), /只读预览 · 不回显配置值/)
  assert.equal(view.root.findAll(n => n.type === 'article' && n.props && n.props['data-sync-plan']).length, 2)
  assert.equal(allBy(view, 'data-sync-field', 'appSettings:locale#language').length, 2)
  assert.equal(allBy(view, 'data-sync-field', 'templates:dsh-int-model-router/router/routes.json#templates.t1').length, 2)
  assert.equal(allBy(view, 'data-sync-field', 'appSettings:permission#*').length, 0, 'protected fields are not selectable')

  const localeBoxes = allBy(view, 'data-sync-field', 'appSettings:locale#language')
  const templateBoxes = allBy(view, 'data-sync-field', 'templates:dsh-int-model-router/router/routes.json#templates.t1')
  assert.equal(localeBoxes.every(n => n.props.checked === true), true)
  assert.equal(templateBoxes.every(n => n.props.checked === false), true)

  // Uncheck locale in one target: the shared selector unchecks it in both targets.
  await change(allBy(view, 'data-sync-field', 'appSettings:locale#language')[0], { target: { checked: false } })
  assert.equal(allBy(view, 'data-sync-field', 'appSettings:locale#language').every(n => n.props.checked === false), true)
  await change(allBy(view, 'data-sync-field', 'templates:dsh-int-model-router/router/routes.json#templates.t1')[1], { target: { checked: true } })
  assert.equal(allBy(view, 'data-sync-field', 'templates:dsh-int-model-router/router/routes.json#templates.t1').every(n => n.props.checked === true), true)
  assert.equal(oneBy(view, 'data-sync-role', 'selection-count', 'span').props.children, '已选 1 个字段')

  // Apply requires confirmation, cancel sends nothing, confirm sends only the checked selector.
  await click(oneBy(view, 'data-sync-action', 'apply', 'button'))
  assert.equal(server.posts().length, 1, 'apply confirmation must precede the POST')
  const confirmPanel = oneBy(view, 'data-sync-confirm', 'apply', 'div')
  assert.match(nodeText(confirmPanel), /空间 A、空间 B/)
  assert.match(nodeText(confirmPanel), /1 个选中的字段/)
  await click(oneBy(view, 'data-sync-action', 'cancel-confirm', 'button'))
  assert.equal(allBy(view, 'data-sync-confirm', 'apply', 'div').length, 0)
  assert.equal(server.posts().length, 1)
  await click(oneBy(view, 'data-sync-action', 'apply', 'button'))
  await click(oneBy(view, 'data-sync-action', 'confirm-apply', 'button'))
  assert.equal(server.posts().length, 2)
  assert.deepEqual(server.posts()[1], {
    sourceId: 'main', targetIds: ['ws-a', 'ws-b'], action: 'apply',
    fields: ['templates:dsh-int-model-router/router/routes.json#templates.t1'],
  })
  assert.match(nodeText(oneBy(view, 'data-sync-feedback', 'ok', 'div')), /同步完成：已应用到 2 个目标，0 个未变更。备份编号：sync-123-abcdef/)
  assert.equal(oneBy(view, 'data-sync-rollback-id', true, 'input').props.value, 'sync-123-abcdef')
  assert.equal(allBy(view, 'data-sync-action', 'apply', 'button').length, 0, 'preview is cleared after apply')
  assert.equal(allBy(view, 'data-sync-action', 'undo-last', 'button').length, 1)

  // Undo last sync opens rollback confirmation with the returned backupId.
  await click(oneBy(view, 'data-sync-action', 'undo-last', 'button'))
  assert.equal(server.posts().length, 2, 'rollback confirmation must precede the POST')
  const rollbackConfirm = oneBy(view, 'data-sync-confirm', 'rollback', 'div')
  assert.match(nodeText(rollbackConfirm), /sync-123-abcdef/)
  await click(oneBy(view, 'data-sync-action', 'confirm-rollback', 'button'))
  assert.equal(server.posts().length, 3)
  assert.deepEqual(server.posts()[2], { action: 'rollback', backupId: 'sync-123-abcdef' })
  assert.match(textOf(view), /回滚完成：已恢复 2 个目标/)
  const outcomes = oneBy(view, 'data-sync-outcomes', true, 'ul')
  assert.match(nodeText(outcomes), /空间 A · 已恢复/)
  assert.match(nodeText(outcomes), /空间 B · 已恢复/)
})

test('ConfigSyncPanel workspace mode pins the target to self; overwrite passes names/includeData/overwrite without fields', async t => {
  const spaces = [{ id: 'ws-a', name: '空间 A' }, { id: 'ws-b', name: '空间 B' }]
  const server = makeSyncServer({ spaces })
  server.state.onPreview = async body => samplePreview(body)
  const Panel = build(SYNC_SOURCE, 'ConfigSyncPanel', { lang: 'zh' })
  const view = await mount(t, h(Panel, { request: server.request, spaceId: 'ws-a', spaces }))

  const source = oneBy(view, 'data-sync-source', true, 'select')
  assert.deepEqual(source.findAllByType('option').map(o => o.props.value), ['main', 'default', 'blank', 'ws-b'])
  assert.equal(view.root.findAll(n => n.type === 'input' && n.props && n.props['data-sync-target'] !== undefined).length, 0)
  assert.equal(oneBy(view, 'data-sync-fixed-target', 'ws-a', 'div') !== undefined, true)
  assert.match(oneBy(view, 'data-sync-role', 'mode', 'span').props.children, /仅拉取到本空间/)
  assert.match(oneBy(view, 'data-sync-role', 'mode', 'span').props.children, /空间 A/)

  await change(source, { target: { value: 'ws-b' } })
  await change(oneBy(view, 'data-sync-mode', 'overwrite', 'input'), { target: { checked: true } })
  await change(oneBy(view, 'data-sync-option', 'includeData', 'input'), { target: { checked: true } })
  await change(oneBy(view, 'data-sync-names', true, 'input'), { target: { value: 'locale, @example/hello，context' } })
  await click(oneBy(view, 'data-sync-action', 'preview', 'button'))
  assert.equal(server.posts().length, 1)
  assert.deepEqual(server.posts()[0], {
    sourceId: 'ws-b', targetIds: ['ws-a'], action: 'preview', names: ['locale', '@example/hello', 'context'],
    overwrite: true, includeData: true,
  })
  assert.equal(view.root.findAll(n => n.type === 'input' && n.props && n.props['data-sync-field'] !== undefined).length, 0, 'overwrite mode has no per-field checkboxes')
  assert.match(oneBy(view, 'data-sync-action', 'apply', 'button').props.children, /备份并覆盖/)
  await click(oneBy(view, 'data-sync-action', 'apply', 'button'))
  const confirmPanel = oneBy(view, 'data-sync-confirm', 'apply', 'div')
  assert.match(nodeText(confirmPanel), /自动备份/)
  assert.match(nodeText(confirmPanel), /模板、提示词方案与收藏不包含在覆盖模式中/)
  assert.match(nodeText(confirmPanel), /空间 A/)
  await click(oneBy(view, 'data-sync-action', 'confirm-apply', 'button'))
  assert.equal(server.posts().length, 2)
  assert.deepEqual(server.posts()[1], {
    sourceId: 'ws-b', targetIds: ['ws-a'], action: 'apply', names: ['locale', '@example/hello', 'context'],
    overwrite: true, includeData: true,
  })
  assert.equal('fields' in server.posts()[1], false)
})

test('ConfigSyncPanel couples source/target choices, clears stale preview and reports preview errors recoverably', async t => {
  const spaces = [{ id: 'ws-a', name: '空间 A' }, { id: 'ws-b', name: '空间 B' }]
  const server = makeSyncServer({ spaces })
  let fail = true
  server.state.onPreview = async body => {
    if (fail) return { ok: false, error: '未找到工作空间：ws-a' }
    return samplePreview(body)
  }
  const Panel = build(SYNC_SOURCE, 'ConfigSyncPanel', { lang: 'zh' })
  const view = await mount(t, h(Panel, { request: server.request, spaceId: '', spaces }))

  await change(allBy(view, 'data-sync-target', 'ws-a', 'input')[0], { target: { checked: true } })
  await click(oneBy(view, 'data-sync-action', 'preview', 'button'))
  const err = oneBy(view, 'data-sync-preview-error', true, 'div')
  assert.match(nodeText(err), /未找到工作空间：ws-a/)
  assert.equal(allBy(view, 'data-sync-preview', true, 'section').length, 0)

  // A successful retry renders a preview; changing the source to a selected target clears it.
  fail = false
  await click(oneBy(view, 'data-sync-action', 'retry-preview', 'button'))
  assert.equal(allBy(view, 'data-sync-preview', true, 'section').length, 1)
  await change(oneBy(view, 'data-sync-source', true, 'select'), { target: { value: 'ws-a' } })
  assert.equal(allBy(view, 'data-sync-preview', true, 'section').length, 0)
  assert.equal(allBy(view, 'data-sync-target', 'ws-a', 'input').length, 0, 'source cannot also be a target')
  assert.equal(oneBy(view, 'data-sync-action', 'preview', 'button').props.disabled, true)
})

test('ConfigSyncPanel manual rollback sends exact backupId or latest, reports conflict without false success, and loads names from resource-center when spaces is absent', async t => {
  const spaces = [{ id: 'ws-a', name: '空间 A' }, { id: 'ws-b', name: '空间 B' }]
  const server = makeSyncServer({ spaces })
  let firstRollback = true
  server.state.onRollback = async function (body) {
    if (firstRollback) {
      firstRollback = false
      return {
        ok: false, action: 'rollback', backupId: body.backupId,
        error: '存在冲突，未执行回滚',
        targets: [{ id: 'ws-a', name: '空间 A', status: 'conflict', reason: '文件在同步后已被修改：cordis.patch.yml' }],
      }
    }
    return {
      ok: true, action: 'rollback', backupId: body.backupId || 'sync-latest', restoredCount: 1,
      targets: [{ id: 'ws-a', name: '空间 A', status: 'restored', files: 1, record: false }],
    }
  }
  const Panel = build(SYNC_SOURCE, 'ConfigSyncPanel', { lang: 'zh' })
  // No spaces prop: component uses GET /resource-center as a fallback for workspace names.
  const view = await mount(t, h(Panel, { request: server.request, spaceId: '' }))
  assert.deepEqual(server.calls[0], { route: '/resource-center' })
  assert.equal(oneBy(view, 'data-sync-source', true, 'select').findAllByType('option').some(o => o.props.value === 'ws-a'), true)

  await change(oneBy(view, 'data-sync-rollback-id', true, 'input'), { target: { value: 'sync-999-123456' } })
  await click(oneBy(view, 'data-sync-action', 'rollback', 'button'))
  assert.equal(server.posts().length, 0, 'rollback confirmation must precede the POST')
  assert.match(nodeText(oneBy(view, 'data-sync-confirm', 'rollback', 'div')), /sync-999-123456/)
  await click(oneBy(view, 'data-sync-action', 'confirm-rollback', 'button'))
  assert.equal(server.posts().length, 1)
  assert.deepEqual(server.posts()[0], { action: 'rollback', backupId: 'sync-999-123456' })
  const err = oneBy(view, 'data-sync-feedback', 'error', 'div')
  assert.match(nodeText(err), /存在冲突，未执行回滚/)
  assert.match(nodeText(err), /文件在同步后已被修改：cordis\.patch\.yml/)
  assert.match(nodeText(err), /空间 A · 冲突/)
  assert.equal(allBy(view, 'data-sync-feedback', 'ok', 'div').length, 0)

  // Blank backupId means rollback latest: the payload omits backupId.
  await change(oneBy(view, 'data-sync-rollback-id', true, 'input'), { target: { value: '' } })
  await click(oneBy(view, 'data-sync-action', 'rollback', 'button'))
  assert.match(nodeText(oneBy(view, 'data-sync-confirm', 'rollback', 'div')), /最近一次备份/)
  await click(oneBy(view, 'data-sync-action', 'confirm-rollback', 'button'))
  assert.equal(server.posts().length, 2)
  assert.deepEqual(server.posts()[1], { action: 'rollback' })
  assert.match(nodeText(oneBy(view, 'data-sync-feedback', 'ok', 'div')), /回滚完成：已恢复 1 个目标/)
})

test('ConfigSyncPanel is bilingual and the fragments remain classic scripts without global leaks', async t => {
  const spaces = [{ id: 'ws-a', name: '空间 A' }]
  const server = makeSyncServer({ spaces })
  const langRef = { lang: 'en' }
  const Panel = build(SYNC_SOURCE, 'ConfigSyncPanel', langRef)
  const props = { request: server.request, spaceId: '', spaces }
  const view = await mount(t, h(Panel, props))
  let text = textOf(view)
  assert.match(text, /Configuration sync/)
  assert.match(text, /Preview differences/)
  assert.match(text, /Pick fields/)
  assert.match(text, /Rollback/)
  await change(allBy(view, 'data-sync-target', 'ws-a', 'input')[0], { target: { checked: true } })
  await click(oneBy(view, 'data-sync-action', 'preview', 'button'))
  text = textOf(view)
  assert.match(text, /Difference preview/)
  assert.match(text, /Protected \(not copied\)/)
  assert.match(text, /Apply selected/)
  assert.match(text, /Select all syncable/)

  langRef.lang = 'zh'
  await act(async () => { view.update(h(Panel, props)) })
  assert.match(textOf(view), /配置同步/)

  for (const [source, name] of [[INS_SOURCE, 'InstructionsPanel'], [SYNC_SOURCE, 'ConfigSyncPanel']]) {
    assert.doesNotMatch(source, /^\s*(import|export)\b/m)
    const before = new Set(Object.keys(globalThis))
    const fn = new Function('React', 'h', 'roleText', '"use strict";\n' + source + '\nreturn ' + name)
    assert.equal(typeof fn(React, h, (zh, en) => zh), 'function')
    assert.deepEqual(Object.keys(globalThis).filter(k => !before.has(k)), [], 'fragments must not leak globals')
  }
})
