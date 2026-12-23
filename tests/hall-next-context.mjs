import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { installContextEngine } from '../lib/context-engine.js'
import { createInstanceInstructions, INSTANCE_INSTRUCTIONS_FILE } from '../lib/instance-instructions.js'

function tmpRoot(t, prefix = 'dsh-next-ctx-') {
  const base = fs.realpathSync.native(os.tmpdir())
  const root = fs.mkdtempSync(path.join(base, prefix))
  t.after(() => safeRemoveDir(root))
  return root
}

function makeCtx() {
  const handlers = new Map()
  const warnings = []
  return {
    handlers,
    warnings,
    on(name, fn) {
      const list = handlers.get(name) || []
      list.push(fn)
      handlers.set(name, list)
      return () => {
        const cur = handlers.get(name) || []
        const i = cur.indexOf(fn)
        if (i >= 0) cur.splice(i, 1)
      }
    },
    get() { return undefined },
    logger: { warn(...args) { warnings.push(args) } },
  }
}

function hash(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function treeSnapshot(dir) {
  const out = []
  const walk = (abs, rel) => {
    let st
    try { st = fs.lstatSync(abs) } catch { return }
    if (st.isSymbolicLink()) { out.push([rel, 'link']); return }
    if (st.isDirectory()) {
      out.push([rel, 'dir'])
      for (const name of fs.readdirSync(abs).sort()) walk(path.join(abs, name), rel ? `${rel}/${name}` : name)
      return
    }
    out.push([rel, 'file', st.size, st.mtimeMs, hash(fs.readFileSync(abs))])
  }
  walk(dir, '')
  return out
}

function contextFixture(t, { features = null, getFeatures, seedEnabled = true, prefix } = {}) {
  const root = tmpRoot(t, prefix)
  const spaceHome = path.join(root, 'home')
  const project = path.join(root, 'project')
  const extra = path.join(root, 'extra')
  for (const d of [spaceHome, project, extra]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(project, 'AGENTS.md'), '# project rules\nPROJECT-RULE', 'utf8')
  fs.writeFileSync(path.join(extra, 'AGENTS.md'), '# extra rules\nEXTRA-RULE-V1', 'utf8')
  const guideDir = path.join(spaceHome, 'skills', 'dsh-workspace-guide')
  fs.mkdirSync(guideDir, { recursive: true })
  const guideFile = path.join(guideDir, 'SKILL.md')
  fs.writeFileSync(guideFile, '---\nname: dsh-workspace-guide\n---\nGUIDE-ORIGINAL\n', 'utf8')

  const state = { features: { ...(features || {}) } }
  const record = {
    id: 'ws-ctx',
    name: '上下文测试实例',
    primaryDir: project,
    extraDirs: [extra],
    context: {
      spacePrompt: 'SPACE-PROMPT-ORIGINAL',
      mandatoryBlocks: [{ id: 'b1', title: '块一', text: 'SPACE-BLOCK-ONE', enabled: true, order: 1 }],
      sourceOverrides: {
        'section:legacy': { disabled: true },
        'context:kernel': { overrideText: 'KERNEL-OVERRIDDEN-BY-SPACE' },
        'ledger:active': { overrideText: 'LEDGER-OVERRIDDEN-BY-SPACE' },
      },
    },
  }
  let updateCalls = 0
  const updates = []
  const ctx = makeCtx()
  const makeEngine = (extraOpts = {}) => installContextEngine({
    ctx,
    spaceHome,
    primaryDir: project,
    extraDirs: [extra],
    safeMode: false,
    getSpaceRecord: () => record,
    updateSpaceRecord: (patch) => { updateCalls++; updates.push(structuredClone(patch)); record.context = { ...(record.context || {}), ...patch.context }; return { record } },
    ...(getFeatures ? { getFeatures } : (features ? { getFeatures: () => ({ ...state.features }) } : {})),
    ...extraOpts,
  })

  let seedEngine = null
  if (seedEnabled) {
    seedEngine = makeEngine()
    seedEngine.saveSpaceContext({
      spacePrompt: 'SPACE-PROMPT-ORIGINAL',
      mandatoryBlocks: [{ id: 'b1', title: '块一', text: 'SPACE-BLOCK-ONE', enabled: true, order: 1 }],
      sourceOverrides: {
        'section:legacy': { disabled: true },
        'context:kernel': { overrideText: 'KERNEL-OVERRIDDEN-BY-SPACE' },
        'ledger:active': { overrideText: 'LEDGER-OVERRIDDEN-BY-SPACE' },
      },
    })
    seedEngine.saveSessionContext('sid-1', {
      sessionPrompt: 'SESSION-PROMPT-ORIGINAL',
      customBlocks: [{ id: 's1', title: '对话块', text: 'SESSION-BLOCK-ONE', enabled: true, order: 1 }],
      sourceOverrides: {
        'workspace:space-prompt': { overrideText: 'SPACE-PROMPT-OVERRIDDEN-BY-SESSION' },
        'instructions:primary-agents-md': { disabled: true },
        'ledger:active': { overrideText: 'LEDGER-OVERRIDDEN-BY-SESSION' },
      },
    })
    seedEngine.dispose()
    updateCalls = 0
    updates.length = 0
  }
  return { root, spaceHome, project, extra, guideFile, state, record, ctx, makeEngine, getUpdateCalls: () => updateCalls, updates }
}

function makeAssembly() {
  return {
    sessionId: 'sid-1',
    sections: [
      { name: 'persona', text: 'PERSONA-ACTUAL' },
      { name: 'legacy', text: 'LEGACY-ACTUAL' },
    ],
    contexts: [
      { name: 'kernel', text: 'KERNEL-ACTUAL' },
      { name: 'other', text: 'OTHER-ACTUAL' },
    ],
  }
}

function makeMessages() {
  return [
    { id: 'm1', role: 'user', source: { kind: 'agent-instructions', form: 'instructions' }, content: [{ type: 'text', text: 'KERNEL-INSTR-ACTUAL' }] },
    { id: 'm2', role: 'user', source: { kind: 'project-ledger-notes' }, content: [{ type: 'text', text: 'LEDGER-ACTUAL' }] },
    { id: 'm3', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'HELLO-USER' }] },
  ]
}

test('context: old wiring without getFeatures keeps injection, overrides, writes and preview unchanged', async (t) => {
  const f = contextFixture(t)
  const engine = f.makeEngine()
  t.after(() => engine.dispose())
  assert.equal(engine.isContextEnabled(), true)
  assert.equal(engine.getFeatureState().legacy, true)

  const assembly = makeAssembly()
  const out = await engine.handleSystemPromptAssemble(assembly, { agent: { session: { header: { id: 'sid-1' } } } }, async () => assembly)
  assert.equal(out.sections.find((s) => s.name === 'legacy').text, '', 'disabled section must remain and be blanked')
  assert.equal(out.sections.find((s) => s.name === 'persona').text, 'PERSONA-ACTUAL')
  assert.equal(out.contexts.find((c) => c.name === 'kernel').text, 'KERNEL-OVERRIDDEN-BY-SPACE')
  const names = out.contexts.map((c) => c.name)
  assert.ok(names.includes('dsh-workspaces:identity'))
  assert.ok(names.includes('dsh-workspaces:directories'))
  assert.ok(names.includes('dsh-workspaces:space-prompt'))
  assert.ok(names.includes('dsh-workspaces:space-block:b1'))
  assert.ok(names.includes('dsh-workspaces:session-prompt'))
  assert.ok(names.includes('dsh-workspaces:session-block:s1'))
  assert.equal(out.contexts.find((c) => c.name === 'dsh-workspaces:space-prompt').text, 'SPACE-PROMPT-OVERRIDDEN-BY-SESSION')
  assert.ok(out.contexts.find((c) => c.name === 'dsh-workspaces:directories').text.includes(f.extra))
  assert.ok(out.contexts.find((c) => c.name === 'dsh-workspaces:space-block:b1').text.includes('SPACE-BLOCK-ONE'))
  assert.ok(out.contexts.find((c) => c.name === 'dsh-workspaces:session-block:s1').text.includes('SESSION-BLOCK-ONE'))

  const payload = { sessionId: 'sid-1', messages: makeMessages() }
  const pre = await engine.handlePreStep(payload, async () => payload)
  assert.ok(!pre.messages.some((m) => m.source?.kind === 'agent-instructions'), 'session disabled agent-instructions block')
  const ledger = pre.messages.find((m) => m.source?.kind === 'project-ledger-notes')
  assert.equal(ledger.content[0].text, 'LEDGER-OVERRIDDEN-BY-SESSION')
  const extra = pre.messages.find((m) => m.source?.kind === 'dsh-workspaces-extra-agents-md')
  assert.ok(extra && typeof extra.id === 'string' && extra.id.length > 0)
  assert.ok(extra.content[0].text.includes('EXTRA-RULE-V1'))
  assert.ok(extra.content[0].text.includes(f.extra))

  // Fingerprint dedupe still behaves as before.
  const payload2 = { sessionId: 'sid-1', messages: makeMessages() }
  const pre2 = await engine.handlePreStep(payload2, async () => payload2)
  assert.ok(!pre2.messages.some((m) => m.source?.kind === 'dsh-workspaces-extra-agents-md'))
  const payload3 = { sessionId: 'sid-2', messages: makeMessages() }
  const pre3 = await engine.handlePreStep(payload3, async () => payload3)
  assert.ok(pre3.messages.some((m) => m.source?.kind === 'dsh-workspaces-extra-agents-md'))

  const preview = engine.previewContext('sid-1')
  assert.equal(preview.contextEnabled, undefined, 'legacy preview shape is not marked read-only')
  const byId = new Map(preview.blocks.map((b) => [b.sourceId, b]))
  assert.equal(byId.get('workspace:space-prompt').effectiveText, 'SPACE-PROMPT-OVERRIDDEN-BY-SESSION')
  assert.equal(byId.get('workspace:session-prompt').enabled, true)
  assert.ok(byId.get('workspace:identity'))
  assert.ok(byId.get('workspace:directories'))
  assert.ok(preview.totalTokens > 0)

  const saved = engine.saveSessionContext('sid-2', { sessionPrompt: 'SECOND' })
  assert.equal(saved.sessionPrompt, 'SECOND')
  assert.ok(fs.existsSync(path.join(f.spaceHome, 'plugin-data', 'dsh-workspaces', 'session-contexts')))
  const savedSpace = engine.saveSpaceContext({ spacePrompt: 'SPACE-PROMPT-ORIGINAL' })
  assert.equal(savedSpace.spacePrompt, 'SPACE-PROMPT-ORIGINAL')
  assert.equal(f.getUpdateCalls(), 1, 'old wiring still persists space context through updateSpaceRecord')
})

test('context=false from install: no dirs, no injection, no overrides, no writes; only effective observations', async (t) => {
  const f = contextFixture(t, { seedEnabled: false, features: { context: false, guide: true } })
  const beforeInstall = treeSnapshot(f.spaceHome)
  const engine = f.makeEngine()
  t.after(() => engine.dispose())
  assert.deepEqual(treeSnapshot(f.spaceHome), beforeInstall, 'disabled install must not create session-contexts or touch guide')
  assert.equal(engine.isContextEnabled(), false)
  assert.deepEqual(engine.getFeatureState(), { context: false, guide: true, legacy: false })
  const recordBefore = structuredClone(f.record)

  const assembly = makeAssembly()
  const assemblyBefore = structuredClone(assembly)
  const out = await engine.handleSystemPromptAssemble(assembly, { agent: { session: { header: { id: 'sid-1' } } } }, async () => assembly)
  assert.deepEqual(out, assemblyBefore, 'assembly must be returned untouched: no blanking, no overrides, no injections')
  assert.deepEqual(assembly, assemblyBefore)

  let preview = engine.previewContext('sid-1')
  assert.equal(preview.contextEnabled, false)
  assert.equal(preview.readOnly, true)
  assert.equal(preview.observedOnly, true)
  assert.equal(preview.guideEnabled, true)
  assert.deepEqual(preview.blocks.map((b) => b.sourceId), ['section:persona', 'section:legacy', 'context:kernel', 'context:other'])
  for (const b of preview.blocks) {
    assert.equal(b.observed, true)
    assert.equal(b.readOnly, true)
    assert.equal(b.effectiveText, b.originalText)
    assert.equal(b.chars, b.originalText.length)
  }
  assert.equal(preview.blocks.find((b) => b.sourceId === 'section:legacy').effectiveText, 'LEGACY-ACTUAL')
  assert.equal(preview.blocks.find((b) => b.sourceId === 'context:kernel').effectiveText, 'KERNEL-ACTUAL')
  assert.ok(!preview.blocks.some((b) => String(b.sourceId).startsWith('workspace:') || String(b.sourceId).startsWith('space-block:') || String(b.sourceId).startsWith('session-block:')))
  assert.equal(preview.totalTokens, preview.blocks.reduce((s, b) => s + b.estimatedTokens, 0))
  assert.equal(preview.totalChars, preview.blocks.reduce((s, b) => s + b.chars, 0))

  const payload = { sessionId: 'sid-1', messages: makeMessages() }
  const messagesBefore = structuredClone(payload.messages)
  const pre = await engine.handlePreStep(payload, async () => payload)
  assert.equal(pre, payload, 'pre-step returns the same effective output object untouched')
  assert.deepEqual(pre.messages, messagesBefore, 'no agent-instructions blanking/override, no extra AGENTS injection')

  preview = engine.previewContext('sid-1')
  const byId = new Map(preview.blocks.map((b) => [b.sourceId, b]))
  assert.equal(byId.get('instructions:primary-agents-md').effectiveText, 'KERNEL-INSTR-ACTUAL')
  assert.equal(byId.get('ledger:active').effectiveText, 'LEDGER-ACTUAL')
  assert.ok(!preview.blocks.some((b) => b.sourceId === 'dsh-workspaces-extra-agents-md'))
  assert.equal(preview.totalTokens, preview.blocks.reduce((s, b) => s + b.estimatedTokens, 0))

  // A different turn where the kernel itself emits different text must be reflected verbatim.
  const payloadKernel = { sessionId: 'sid-k', messages: [{ id: 'k1', role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: 'KERNEL-CHANGED' }] }] }
  await engine.handlePreStep(payloadKernel, async () => payloadKernel)
  assert.equal(engine.previewContext('sid-k').blocks.find((b) => b.sourceId === 'instructions:primary-agents-md').effectiveText, 'KERNEL-CHANGED')

  for (const call of [
    () => engine.saveSpaceContext({ spacePrompt: 'SHOULD-NOT-WRITE' }),
    () => engine.saveSessionContext('sid-1', { sessionPrompt: 'SHOULD-NOT-WRITE' }),
    () => engine.resetOverrides('space'),
    () => engine.resetOverrides('session', 'sid-1'),
  ]) {
    assert.throws(call, (err) => err?.code === 'E_CONTEXT_DISABLED')
  }
  assert.deepEqual(f.record, recordBefore, 'disabled engine must not touch the space record')
  assert.equal(f.getUpdateCalls(), 0)
  assert.equal(f.updates.length, 0)
  assert.deepEqual(treeSnapshot(f.spaceHome), beforeInstall, 'disabled engine must not write any file')
})

test('context hot toggle: off observes only, on injects again, off clears fingerprints without writes; guide stays independent', async (t) => {
  const f = contextFixture(t, { features: { context: true, guide: true } })
  const guideBefore = fs.readFileSync(f.guideFile, 'utf8')
  const engine = f.makeEngine()
  t.after(() => engine.dispose())

  // On: inject.
  let a = makeAssembly()
  await engine.handleSystemPromptAssemble(a, { agent: { session: { header: { id: 'sid-1' } } } }, async () => a)
  assert.equal(a.sections.find((s) => s.name === 'legacy').text, '')
  assert.ok(a.contexts.some((c) => c.name === 'dsh-workspaces:space-prompt'))
  let p = { sessionId: 'sid-1', messages: makeMessages() }
  let pre = await engine.handlePreStep(p, async () => p)
  assert.ok(pre.messages.some((m) => m.source?.kind === 'dsh-workspaces-extra-agents-md'))

  // Off (hot): everything passes through; preview only observes effective runtime blocks.
  f.state.features = { context: false, guide: true }
  const snap = treeSnapshot(f.spaceHome)
  const updateCalls = f.getUpdateCalls()
  a = makeAssembly()
  const aBefore = structuredClone(a)
  await engine.handleSystemPromptAssemble(a, { agent: { session: { header: { id: 'sid-1' } } } }, async () => a)
  assert.deepEqual(a, aBefore)
  p = { sessionId: 'sid-1', messages: makeMessages() }
  const pmBefore = structuredClone(p.messages)
  pre = await engine.handlePreStep(p, async () => p)
  assert.equal(pre, p)
  assert.deepEqual(pre.messages, pmBefore)
  const prevOff = engine.previewContext('sid-1')
  assert.equal(prevOff.contextEnabled, false)
  assert.equal(prevOff.observedOnly, true)
  assert.equal(prevOff.guideEnabled, true)
  assert.ok(prevOff.blocks.some((b) => b.sourceId === 'section:legacy' && b.effectiveText === 'LEGACY-ACTUAL'))
  assert.ok(prevOff.blocks.some((b) => b.sourceId === 'context:kernel' && b.effectiveText === 'KERNEL-ACTUAL'))
  assert.ok(prevOff.blocks.some((b) => b.sourceId === 'instructions:primary-agents-md' && b.effectiveText === 'KERNEL-INSTR-ACTUAL'))
  assert.ok(prevOff.blocks.some((b) => b.sourceId === 'ledger:active' && b.effectiveText === 'LEDGER-ACTUAL'))
  assert.ok(!prevOff.blocks.some((b) => String(b.sourceId).startsWith('workspace:') || String(b.sourceId).includes('space-block') || String(b.sourceId).includes('session-block')))
  assert.throws(() => engine.saveSpaceContext({ spacePrompt: 'NOPE' }), (e) => e?.code === 'E_CONTEXT_DISABLED')
  assert.throws(() => engine.saveSessionContext('sid-1', { sessionPrompt: 'NOPE' }), (e) => e?.code === 'E_CONTEXT_DISABLED')
  assert.deepEqual(treeSnapshot(f.spaceHome), snap, 'toggling off and observing must not write')
  assert.equal(f.getUpdateCalls(), updateCalls)

  // On again (hot): injection resumes next hook, including extra AGENTS.md after off cleared the fingerprint.
  f.state.features = { context: true, guide: false }
  assert.deepEqual(engine.getFeatureState(), { context: true, guide: false, legacy: false })
  a = makeAssembly()
  await engine.handleSystemPromptAssemble(a, { agent: { session: { header: { id: 'sid-1' } } } }, async () => a)
  assert.equal(a.sections.find((s) => s.name === 'legacy').text, '')
  assert.ok(a.contexts.some((c) => c.name === 'dsh-workspaces:space-prompt'))
  p = { sessionId: 'sid-1', messages: makeMessages() }
  pre = await engine.handlePreStep(p, async () => p)
  assert.ok(pre.messages.some((m) => m.source?.kind === 'dsh-workspaces-extra-agents-md'), 'guide toggle is independent of context injection; fingerprint cleared on off')
  assert.equal(fs.readFileSync(f.guideFile, 'utf8'), guideBefore, 'guide skill file is never modified by the context engine')
  const previewOn = engine.previewContext('sid-1')
  assert.equal(previewOn.contextEnabled, undefined)
  assert.ok(previewOn.blocks.some((b) => b.sourceId === 'workspace:identity'))

  const saved = engine.saveSessionContext('sid-toggle', { sessionPrompt: 'WRITE-OK-AFTER-ENABLE' })
  assert.equal(saved.sessionPrompt, 'WRITE-OK-AFTER-ENABLE')
})

test('context: getFeatures failure or missing context field falls back to legacy enabled behavior', async (t) => {
  let mode = 'throw'
  const f = contextFixture(t, { seedEnabled: false, getFeatures: () => {
    if (mode === 'throw') throw new Error('policy unavailable')
    if (mode === 'missing') return { guide: true }
    return { context: true }
  } })
  const engine = f.makeEngine()
  t.after(() => engine.dispose())
  assert.equal(engine.isContextEnabled(), true)
  assert.ok(f.ctx.warnings.length >= 1)
  const a = makeAssembly()
  await engine.handleSystemPromptAssemble(a, { agent: { session: { header: { id: 'sid-x' } } } }, async () => a)
  assert.ok(a.contexts.some((c) => c.name === 'dsh-workspaces:identity'))
  mode = 'missing'
  assert.equal(engine.isContextEnabled(), true)
  const a2 = makeAssembly()
  await engine.handleSystemPromptAssemble(a2, { agent: { session: { header: { id: 'sid-x' } } } }, async () => a2)
  assert.ok(a2.contexts.some((c) => c.name === 'dsh-workspaces:space-prompt'))
  const saved = engine.saveSessionContext('sid-x', { sessionPrompt: 'OK' })
  assert.equal(saved.sessionPrompt, 'OK')
})

test('context: guide flag never enables or disables context by itself', async (t) => {
  for (const [context, guide] of [[false, true], [false, false], [true, false]]) {
    const f = contextFixture(t, { seedEnabled: false, features: { context, guide } })
    const engine = f.makeEngine()
    const st = engine.getFeatureState()
    assert.equal(st.context, context)
    assert.equal(st.guide, guide)
    const a = makeAssembly()
    await engine.handleSystemPromptAssemble(a, { agent: { session: { header: { id: 'sid-g' } } } }, async () => a)
    if (context) assert.ok(a.contexts.some((c) => c.name === 'dsh-workspaces:directories'))
    else assert.deepEqual(a, makeAssembly())
    assert.equal(engine.previewContext('sid-g').guideEnabled, guide)
    engine.dispose()
  }
})

// ------------------------- instance-instructions -------------------------

function insFixture(t) {
  const root = tmpRoot(t, 'dsh-next-ins-')
  const mk = (name) => { const d = path.join(root, name); fs.mkdirSync(d); return d }
  const homeA = mk('homeA')
  const homeB = mk('homeB')
  const shared = mk('project-shared')
  const priv = mk('project-private')
  const other = mk('project-other')
  const outside = mk('outside')
  const write = (dir, name, text) => fs.writeFileSync(path.join(dir, name), text, 'utf8')
  write(homeA, INSTANCE_INSTRUCTIONS_FILE, '# 实例A用户指令\nUSER-A-V1\n')
  write(shared, INSTANCE_INSTRUCTIONS_FILE, '# 共享项目原件\nSHARED-V1\n')
  write(other, INSTANCE_INSTRUCTIONS_FILE, 'OTHER-INSTANCE-ONLY\n')
  write(outside, 'keep.txt', 'OUTSIDE-KEEP')
  const state = {
    dirs: { primaryDir: shared, extraDirs: [priv] },
    instances: [
      { id: 'ws-a', name: '实例A', primaryDir: shared, extraDirs: [priv] },
      { id: 'ws-b', name: '实例B', primaryDir: shared },
      { id: 'main', name: '主端', primaryDir: other },
    ],
  }
  const make = (overrides = {}) => createInstanceInstructions({
    instanceId: 'ws-a',
    instanceName: '实例A',
    instanceHome: homeA,
    getDirectories: () => state.dirs,
    getInstances: () => state.instances,
    ...overrides,
  })
  return { root, homeA, homeB, shared, priv, other, outside, state, make }
}

test('instructions: list/read/write user original and authorized project originals with revision conflict protection', (t) => {
  const f = insFixture(t)
  const ctl = f.make()
  const listed = ctl.list()
  assert.equal(listed.ok, true)
  assert.equal(listed.instance.id, 'ws-a')
  assert.equal(listed.instance.home, f.homeA)
  assert.equal(listed.fileName, 'AGENTS.md')
  const user = listed.targets.find((x) => x.id === 'user')
  const shared = listed.targets.find((x) => x.path === path.join(f.shared, 'AGENTS.md'))
  const priv = listed.targets.find((x) => x.path === path.join(f.priv, 'AGENTS.md'))
  assert.ok(user && shared && priv)
  assert.equal(listed.targets.length, 3, 'only own user file + authorized dirs are exposed')
  assert.ok(!listed.targets.some((x) => x.path.includes('project-other') || x.path.includes('homeB') || x.path.includes('outside')))
  assert.equal(user.status, 'ok')
  assert.equal(user.exists, true)
  assert.equal(user.affectedIds.length, 1)
  assert.deepEqual(user.affectedIds, ['ws-a'])
  assert.equal(user.requiresAck, false)
  assert.ok(user.revision.startsWith('sha256:'))
  assert.equal(shared.status, 'ok')
  assert.deepEqual(shared.affectedIds.sort(), ['ws-a', 'ws-b'])
  assert.equal(shared.shared, true)
  assert.equal(shared.requiresAck, true)
  assert.ok(shared.notice.includes('实例B') && shared.notice.includes('ws-b') && shared.notice.includes(f.shared))
  assert.ok(shared.noticeEn.includes('实例B') && shared.noticeEn.includes('ws-b'))
  assert.deepEqual(priv.affectedIds, ['ws-a'])
  assert.equal(priv.exists, false)
  assert.equal(priv.revision, 'missing')
  assert.equal(priv.size, 0)

  // Read user original.
  const ur = ctl.read('user')
  assert.equal(ur.ok, true)
  assert.equal(ur.kind, 'user')
  assert.equal(ur.path, path.join(f.homeA, 'AGENTS.md'))
  assert.equal(ur.content, '# 实例A用户指令\nUSER-A-V1\n')
  assert.equal(ur.revision, 'sha256:' + hash(Buffer.from(ur.content, 'utf8')))
  assert.equal(ur.exists, true)

  // baseRevision is mandatory.
  let r = ctl.write({ id: 'user', content: 'NO-BASE' })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'BASE_REVISION_REQUIRED')
  assert.equal(fs.readFileSync(path.join(f.homeA, 'AGENTS.md'), 'utf8'), ur.content)

  // Stale base -> CONFLICT, no write.
  r = ctl.write({ id: 'user', content: 'STALE-WRITE', baseRevision: 'sha256:' + '0'.repeat(64) })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'CONFLICT')
  assert.equal(r.conflict, true)
  assert.equal(r.current.revision, ur.revision)
  assert.equal(fs.readFileSync(path.join(f.homeA, 'AGENTS.md'), 'utf8'), ur.content)

  // Correct base, own user file does not need impact acknowledgement. Chinese + CRLF roundtrip.
  const nextUser = '用户指令 v2\r\n第二行 with utf8 ✓\n'
  r = ctl.write({ id: 'user', content: nextUser, baseRevision: ur.revision })
  assert.equal(r.ok, true)
  assert.equal(r.changed, true)
  assert.equal(r.revision, 'sha256:' + hash(Buffer.from(nextUser, 'utf8')))
  assert.notEqual(r.revision, ur.revision)
  assert.deepEqual(r.affectedIds, ['ws-a'])
  assert.equal(fs.readFileSync(path.join(f.homeA, 'AGENTS.md'), 'utf8'), nextUser)
  // Old revision now conflicts.
  r = ctl.write({ id: 'user', content: 'THIRD', baseRevision: ur.revision })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'CONFLICT')
  assert.equal(fs.readFileSync(path.join(f.homeA, 'AGENTS.md'), 'utf8'), nextUser)

  // compare() reports conflict against current revision.
  const cur = ctl.read('user')
  assert.equal(ctl.compare({ id: 'user', baseRevision: cur.revision }).conflict, false)
  assert.equal(ctl.compare({ id: 'user', baseRevision: ur.revision }).conflict, true)
  assert.equal(ctl.compare({ id: 'user', baseRevision: cur.revision, content: nextUser }).sameAsProposed, true)

  // Unchanged write is a no-op.
  const statBefore = fs.statSync(path.join(f.homeA, 'AGENTS.md')).mtimeMs
  r = ctl.write({ id: 'user', content: nextUser, baseRevision: cur.revision })
  assert.equal(r.ok, true)
  assert.equal(r.changed, false)
  assert.equal(fs.statSync(path.join(f.homeA, 'AGENTS.md')).mtimeMs, statBefore)

  // Project original for a shared dir: must acknowledge impact; without it nothing is written.
  const sr = ctl.read(shared.id)
  assert.equal(sr.ok, true)
  assert.equal(sr.content, '# 共享项目原件\nSHARED-V1\n')
  r = ctl.write({ id: shared.id, content: 'SHARED-V2-NO-ACK', baseRevision: sr.revision })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'IMPACT_ACK_REQUIRED')
  assert.equal(r.requiresAck, true)
  assert.equal(r.conflict, undefined)
  assert.deepEqual(r.affectedIds.sort(), ['ws-a', 'ws-b'])
  assert.ok(r.impact.affected.some((x) => x.id === 'ws-b' && x.self === false))
  assert.equal(fs.readFileSync(path.join(f.shared, 'AGENTS.md'), 'utf8'), sr.content)

  r = ctl.write({ id: shared.id, content: 'SHARED-V2-ACK', baseRevision: sr.revision, acknowledgeImpact: true })
  assert.equal(r.ok, true)
  assert.equal(r.changed, true)
  assert.deepEqual(r.affectedIds.sort(), ['ws-a', 'ws-b'])
  assert.ok(r.notice.includes('实例B'))
  assert.equal(fs.readFileSync(path.join(f.shared, 'AGENTS.md'), 'utf8'), 'SHARED-V2-ACK')

  // Project original in an extra dir that does not exist yet: create from 'missing'.
  const pr = ctl.read(priv.id)
  assert.equal(pr.ok, true)
  assert.equal(pr.exists, false)
  assert.equal(pr.revision, 'missing')
  assert.equal(pr.content, '')
  r = ctl.write({ id: priv.id, content: 'PRIVATE-NEW', baseRevision: 'wrong' })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'CONFLICT')
  assert.equal(fs.existsSync(path.join(f.priv, 'AGENTS.md')), false)
  r = ctl.write({ id: priv.id, content: 'PRIVATE-NEW', baseRevision: 'missing' })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'IMPACT_ACK_REQUIRED')
  assert.equal(fs.existsSync(path.join(f.priv, 'AGENTS.md')), false)
  r = ctl.write({ id: priv.id, content: 'PRIVATE-NEW', baseRevision: 'missing', acknowledgeImpact: true })
  assert.equal(r.ok, true)
  assert.equal(r.changed, true)
  assert.equal(fs.readFileSync(path.join(f.priv, 'AGENTS.md'), 'utf8'), 'PRIVATE-NEW')

  // External modification between read and write -> CONFLICT, external content preserved.
  const r1 = ctl.read(priv.id)
  fs.writeFileSync(path.join(f.priv, 'AGENTS.md'), 'EXTERNAL-EDIT', 'utf8')
  r = ctl.write({ id: priv.id, content: 'MY-EDIT', baseRevision: r1.revision, acknowledgeImpact: true })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'CONFLICT')
  assert.equal(r.current.revision, 'sha256:' + hash(Buffer.from('EXTERNAL-EDIT', 'utf8')))
  assert.equal(fs.readFileSync(path.join(f.priv, 'AGENTS.md'), 'utf8'), 'EXTERNAL-EDIT')
  assert.equal(ctl.compare({ id: priv.id, baseRevision: r1.revision }).conflict, true)

  // Path traversal / forged ids are refused; outside dir untouched.
  for (const id of ['../outside/AGENTS.md', '../outside', path.join(f.outside, 'AGENTS.md'), 'user/../../outside', 'project:../../outside', '', null, undefined]) {
    const bad = ctl.write({ id, content: 'PWN', baseRevision: 'missing', acknowledgeImpact: true })
    assert.equal(bad.ok, false)
    assert.equal(bad.code, 'UNKNOWN_TARGET')
    assert.equal(ctl.read(id).ok, false)
  }
  assert.equal(fs.existsSync(path.join(f.outside, 'AGENTS.md')), false)
  assert.equal(fs.readFileSync(path.join(f.outside, 'keep.txt'), 'utf8'), 'OUTSIDE-KEEP')
})

test('instructions: symlink/junction target and redirected roots are refused; real user home is never accepted', (t) => {
  const f = insFixture(t)

  // Constructor never accepts the real OS user home or a missing home.
  assert.throws(() => createInstanceInstructions({ instanceId: 'x', instanceHome: os.homedir() }), (e) => e?.code === 'UNSAFE_INSTANCE_HOME')
  assert.throws(() => createInstanceInstructions({ instanceId: 'x', instanceHome: path.join(f.root, 'nope') }), (e) => e?.code === 'INVALID_INSTANCE_HOME')
  assert.throws(() => createInstanceInstructions({ instanceId: '', instanceHome: f.homeA }), (e) => e?.code === 'MISSING_INSTANCE_ID')
  assert.throws(() => createInstanceInstructions({ instanceId: 'x' }), (e) => e?.code === 'MISSING_INSTANCE_HOME')
  // Traversal-like file names are rejected at construction.
  assert.throws(() => f.make({ fileName: '../AGENTS.md' }), (e) => e?.code === 'INVALID_FILE_NAME')

  // 1) AGENTS.md itself is a junction to an outside directory.
  const jdir = path.join(f.root, 'project-junction')
  fs.mkdirSync(jdir)
  const outsideTarget = path.join(f.root, 'outside-junction-target')
  fs.mkdirSync(outsideTarget)
  fs.writeFileSync(path.join(outsideTarget, 'keep.txt'), 'KEEP')
  let junctionOk = true
  try { fs.symlinkSync(outsideTarget, path.join(jdir, 'AGENTS.md'), 'junction') } catch { junctionOk = false }
  if (!junctionOk) {
    try { fs.symlinkSync(outsideTarget, path.join(jdir, 'AGENTS.md'), 'dir') } catch { junctionOk = false }
  }
  assert.equal(junctionOk, true, 'test requires creating a junction or directory symlink')
  const cj = f.make({ getDirectories: () => ({ primaryDir: jdir, extraDirs: [] }), getInstances: () => [] })
  const lj = cj.list()
  assert.equal(lj.ok, true)
  assert.equal(lj.targets.length, 2)
  const jt = lj.targets.find((x) => x.kind === 'project')
  assert.equal(jt.status, 'blocked')
  assert.equal(jt.code, 'LINK_FORBIDDEN')
  const jr = cj.read(jt.id)
  assert.equal(jr.ok, false)
  assert.equal(jr.code, 'LINK_FORBIDDEN')
  const jw = cj.write({ id: jt.id, content: 'SHOULD-NOT-ESCAPE', baseRevision: 'missing', acknowledgeImpact: true })
  assert.equal(jw.ok, false)
  assert.equal(jw.code, 'LINK_FORBIDDEN')
  assert.equal(fs.existsSync(path.join(outsideTarget, 'AGENTS.md')), false)
  assert.equal(fs.readdirSync(outsideTarget).sort().join(','), 'keep.txt')

  // 2) A symlink/junction replacing the file after the first read also refuses.
  const swapDir = path.join(f.root, 'project-file-swap')
  fs.mkdirSync(swapDir)
  fs.writeFileSync(path.join(swapDir, 'AGENTS.md'), 'ORIGINAL')
  const cs = f.make({ getDirectories: () => ({ primaryDir: swapDir, extraDirs: [] }), getInstances: () => [] })
  const st = cs.list().targets.find((x) => x.kind === 'project')
  fs.unlinkSync(path.join(swapDir, 'AGENTS.md'))
  fs.symlinkSync(outsideTarget, path.join(swapDir, 'AGENTS.md'), 'junction')
  const sr = cs.read(st.id)
  assert.equal(sr.ok, false)
  assert.equal(sr.code, 'LINK_FORBIDDEN')
  assert.equal(cs.write({ id: st.id, content: 'X', baseRevision: st.revision, acknowledgeImpact: true }).code, 'LINK_FORBIDDEN')
  assert.equal(fs.existsSync(path.join(outsideTarget, 'AGENTS.md')), false)

  // 3) Authorized project root redirected via junction after first resolution.
  const mut = path.join(f.root, 'project-mutable')
  fs.mkdirSync(mut)
  fs.writeFileSync(path.join(mut, 'AGENTS.md'), 'MUT-V1')
  const redirectTarget = path.join(f.root, 'outside-redirect-target')
  fs.mkdirSync(redirectTarget)
  const cr = f.make({ getDirectories: () => ({ primaryDir: mut, extraDirs: [] }), getInstances: () => [] })
  const first = cr.list()
  assert.equal(first.ok, true)
  const rt = first.targets.find((x) => x.kind === 'project')
  assert.ok(rt)
  assert.equal(cr.read(rt.id).content, 'MUT-V1')
  fs.renameSync(mut, path.join(f.root, 'project-mutable-real'))
  fs.symlinkSync(redirectTarget, mut, 'junction')
  const second = cr.list()
  assert.equal(second.ok, true)
  assert.ok(second.issues.some((x) => x.code === 'ROOT_REDIRECTED'))
  assert.ok(!second.targets.some((x) => x.kind === 'project'))
  assert.equal(cr.read(rt.id).code, 'UNKNOWN_TARGET')
  assert.equal(cr.write({ id: rt.id, content: 'X', baseRevision: rt.revision, acknowledgeImpact: true }).ok, false)
  assert.equal(fs.existsSync(path.join(redirectTarget, 'AGENTS.md')), false)

  // 4) Instance home redirected via junction after first resolution -> refuse all access.
  const homeSwap = path.join(f.root, 'home-swap')
  fs.mkdirSync(homeSwap)
  fs.writeFileSync(path.join(homeSwap, 'AGENTS.md'), 'HOME-V1')
  const homeTarget = path.join(f.root, 'outside-home-target')
  fs.mkdirSync(homeTarget)
  const ch = f.make({ instanceHome: homeSwap, getDirectories: () => ({ primaryDir: path.join(f.root, 'project-private'), extraDirs: [] }) })
  assert.equal(ch.list().ok, true)
  fs.renameSync(homeSwap, path.join(f.root, 'home-swap-real'))
  fs.symlinkSync(homeTarget, homeSwap, 'junction')
  const hl = ch.list()
  assert.equal(hl.ok, false)
  assert.equal(hl.code, 'ROOT_REDIRECTED')
  assert.equal(ch.read('user').code, 'ROOT_REDIRECTED')
  assert.equal(ch.write({ id: 'user', content: 'X', baseRevision: 'missing' }).ok, false)
  assert.equal(fs.existsSync(path.join(homeTarget, 'AGENTS.md')), false)
})

test('instructions: directories are dynamic; new authorized dir becomes editable, removed dir refuses old id', (t) => {
  const f = insFixture(t)
  const ctl = f.make()
  assert.equal(ctl.list().targets.length, 3)
  const newDir = path.join(f.root, 'project-added-later')
  fs.mkdirSync(newDir)
  fs.writeFileSync(path.join(newDir, 'AGENTS.md'), 'NEW-DIR-V1')
  f.state.dirs = { primaryDir: f.shared, extraDirs: [f.priv, newDir] }
  const l2 = ctl.list()
  assert.equal(l2.targets.length, 4)
  const added = l2.targets.find((x) => x.path === path.join(newDir, 'AGENTS.md'))
  assert.ok(added)
  assert.equal(ctl.read(added.id).content, 'NEW-DIR-V1')
  const w = ctl.write({ id: added.id, content: 'NEW-DIR-V2', baseRevision: added.revision, acknowledgeImpact: true })
  assert.equal(w.ok, true)
  assert.equal(fs.readFileSync(path.join(newDir, 'AGENTS.md'), 'utf8'), 'NEW-DIR-V2')
  // Directory no longer authorized -> its old id is refused.
  f.state.dirs = { primaryDir: f.shared, extraDirs: [f.priv] }
  assert.equal(ctl.read(added.id).ok, false)
  assert.equal(ctl.read(added.id).code, 'UNKNOWN_TARGET')
  assert.equal(ctl.write({ id: added.id, content: 'X', baseRevision: w.revision, acknowledgeImpact: true }).code, 'UNKNOWN_TARGET')
  assert.equal(fs.readFileSync(path.join(newDir, 'AGENTS.md'), 'utf8'), 'NEW-DIR-V2')

  // getRecord fallback works when only getDirectories is absent.
  const recCtl = createInstanceInstructions({ instanceId: 'ws-a', instanceName: '实例A', instanceHome: f.homeA, getRecord: () => ({ primaryDir: f.shared, extraDirs: [] }) })
  const rl = recCtl.list()
  assert.equal(rl.ok, true)
  assert.equal(rl.targets.length, 2)
  const shared = rl.targets.find((x) => x.kind === 'project')
  assert.deepEqual(shared.affectedIds, ['ws-a'])
  assert.ok(shared.notice.includes('ws-a'))
})
