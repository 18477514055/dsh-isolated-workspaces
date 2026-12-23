import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { installContextEngine } from '../lib/context-engine.js'
import { newPolicy, policyOf } from '../lib/instance-policy.js'
import { installSkillsGuard } from '../lib/skills-guard.js'
import { MANDATORY_WORKSPACE_SKILL_NAME, syncSpaceSkillsDirectory } from '../lib/workspace-skill.js'

function tmpRoot(t, prefix = 'dsh-next-guide-') {
  const base = fs.realpathSync.native(os.tmpdir())
  const root = fs.mkdtempSync(path.join(base, prefix))
  t.after(() => safeRemoveDir(root))
  return root
}

function makeCtx(services = {}) {
  const hooks = new Map()
  const emitted = []
  return {
    hooks,
    emitted,
    on(name, fn) {
      const list = hooks.get(name) || []
      list.push(fn)
      hooks.set(name, list)
      return () => {
        const cur = hooks.get(name) || []
        const i = cur.indexOf(fn)
        if (i >= 0) cur.splice(i, 1)
      }
    },
    emit(name, payload) {
      if (name === 'skills/change') emitted.push(name)
      for (const fn of hooks.get(name) || []) fn(payload)
    },
    get(name) { return services[name] },
    logger: { warn() {} },
  }
}

async function hook(ctx, name, args, thisArg, fallback) {
  const list = ctx.hooks.get(name) || []
  let i = 0
  const next = async () => i < list.length
    ? list[i++].apply(thisArg ?? ctx, [...args, next])
    : fallback()
  return next()
}

function engineFixture(t, { features = null, getFeatures, rolePrompt, knowledge, record = {}, withFeatures = true } = {}) {
  const root = tmpRoot(t)
  const spaceHome = path.join(root, 'home')
  const project = path.join(root, 'project')
  fs.mkdirSync(spaceHome, { recursive: true })
  fs.mkdirSync(project, { recursive: true })
  const rec = {
    id: 'ws-guide-test',
    name: 'Guide Test',
    primaryDir: project,
    extraDirs: [],
    context: { spacePrompt: 'SPACE-PROMPT-OWN' },
    ...record,
  }
  if (withFeatures && features && !rec.instancePolicy) {
    rec.instancePolicy = newPolicy({ features })
  }
  const ctx = makeCtx()
  const state = { features: features ? { ...features } : null }
  const readFeatures = getFeatures || (withFeatures ? () => policyOf(rec).features : undefined)
  const engine = installContextEngine({
    ctx,
    spaceHome,
    primaryDir: project,
    extraDirs: [],
    safeMode: false,
    getSpaceRecord: () => rec,
    updateSpaceRecord: (patch) => {
      rec.context = { ...(rec.context || {}), ...(patch.context || {}) }
      return { record: rec }
    },
    ...(readFeatures ? { getFeatures: readFeatures } : {}),
    ...(rolePrompt !== undefined ? { getRolePrompt: () => rolePrompt } : {}),
    ...(knowledge ? { getKnowledge: () => knowledge } : {}),
  })
  t.after(() => engine.dispose())
  return {
    root, spaceHome, project, rec, ctx, engine, state,
    setFeatures(next) {
      rec.instancePolicy = newPolicy({ ...(rec.instancePolicy || {}), features: { ...policyOf(rec).features, ...next } })
      return rec.instancePolicy.features
    },
  }
}

function llmFor(ctx) {
  const llm = {
    stream(request) {
      return hook(ctx, 'llm/stream', [request], llm, () => request)
    },
  }
  return llm
}

function userMessage(id, text = 'hello') {
  return Object.freeze({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

test('role projection is independent of context and hot-follows the roles switch; old wiring stays enabled', async (t) => {
  const f = engineFixture(t, {
    features: { context: false, guide: true, roles: true, knowledge: false },
    rolePrompt: 'ROLE-ALPHA',
  })
  const { engine, ctx, rec } = f
  const prior = Object.freeze({ id: 'prior', role: 'assistant', content: [] })

  // context=false, roles=true: no context injection, but the temporary role still projects on the outgoing request.
  const signal = new AbortController().signal
  const user = userMessage('u1')
  const payload = { sessionId: 's-role', agent: { session: { header: { id: 's-role' } } }, signal, turn: 1, messages: [user] }
  const pre = await engine.handlePreStep(payload, async () => payload)
  assert.equal(pre, payload)
  const request = Object.freeze({ sessionId: 's-role', signal, messages: Object.freeze([prior, user]) })
  const sent = await llmFor(ctx).stream(request)
  assert.equal(sent.messages.length, 3)
  assert.match(sent.messages[1].content[0].text, /ROLE-ALPHA/)
  assert.deepEqual(request.messages, [prior, user], 'role projection never mutates history')

  const assembly = { sections: [{ name: 'legacy', text: 'KEEP' }], contexts: [{ name: 'kernel', text: 'KERNEL' }] }
  const observed = await engine.handleSystemPromptAssemble(assembly, { agent: { session: { header: { id: 's-role' } } }, signal }, async () => assembly)
  assert.deepEqual(observed.contexts, [{ name: 'kernel', text: 'KERNEL' }], 'context off adds nothing')
  assert.equal(observed.contexts.some((c) => c.name === 'dsh-workspaces:identity' || c.name === 'dsh-workspaces:directories'), false)

  // Hot: roles=false, context=true. Role injection stops, context editing/injection becomes active.
  f.setFeatures({ context: true, roles: false, knowledge: false })
  const signal2 = new AbortController().signal
  const user2 = userMessage('u2')
  const payload2 = { sessionId: 's-role', agent: { session: { header: { id: 's-role' } } }, signal: signal2, turn: 2, messages: [user2] }
  await engine.handlePreStep(payload2, async () => payload2)
  const sent2 = await llmFor(ctx).stream({ sessionId: 's-role', signal: signal2, messages: [prior, user2] })
  assert.equal(sent2.messages.length, 2)
  assert.doesNotMatch(JSON.stringify(sent2), /ROLE-ALPHA/)

  const assembly2 = { sections: [{ name: 'legacy', text: 'KEEP' }], contexts: [{ name: 'kernel', text: 'KERNEL' }] }
  const active = await engine.handleSystemPromptAssemble(assembly2, { agent: { session: { header: { id: 's-role' } } }, signal: signal2 }, async () => assembly2)
  assert.ok(active.contexts.some((c) => c.name === 'dsh-workspaces:space-prompt' && c.text === 'SPACE-PROMPT-OWN'))
  assert.equal(engine.previewContext('s-role').blocks.some((b) => b.sourceId === 'workspace:role'), false)

  // Hot again: roles=true. Preview follows the switch without re-install.
  f.setFeatures({ roles: true })
  assert.equal(engine.previewContext('s-role').blocks.some((b) => b.sourceId === 'workspace:role'), true)

  // Real legacy policy (no instancePolicy): studio retains roles; explicit old wiring with no getFeatures also keeps all on.
  rec.experienceMode = 'studio'
  delete rec.instancePolicy
  assert.equal(policyOf(rec).features.roles, true)
  assert.equal(policyOf(rec).features.context, true)
  const legacyStudio = engineFixture(t, { withFeatures: false, record: { experienceMode: 'studio' }, rolePrompt: 'ROLE-LEGACY' })
  const legacySignal = new AbortController().signal
  const legacyUser = userMessage('legacy-u')
  const legacyPayload = { sessionId: 's-legacy', agent: { session: { header: { id: 's-legacy' } } }, signal: legacySignal, turn: 1, messages: [legacyUser] }
  await legacyStudio.engine.handlePreStep(legacyPayload, async () => legacyPayload)
  const legacySent = await llmFor(legacyStudio.ctx).stream({ sessionId: 's-legacy', signal: legacySignal, messages: [legacyUser] })
  assert.match(JSON.stringify(legacySent), /ROLE-LEGACY/)
  const legacyAssembly = { sections: [], contexts: [{ name: 'kernel', text: 'K' }] }
  const assembledLegacy = await legacyStudio.engine.handleSystemPromptAssemble(
    legacyAssembly,
    { agent: { session: { header: { id: 's-legacy' } } }, signal: legacySignal },
    async () => legacyAssembly,
  )
  assert.ok(assembledLegacy.contexts.some((c) => c.name === 'dsh-workspaces:identity'))

  // A real old studio policy (record lacks instancePolicy) is normalized by policyOf, not mistaken for all-off.
  const oldStudio = { id: 'ws-old-studio', name: 'Old Studio', primaryDir: f.project, extraDirs: [], experienceMode: 'studio', context: { spacePrompt: 'OLD-STUDIO-PROMPT' } }
  const oldFeatures = policyOf(oldStudio).features
  assert.equal(oldFeatures.legacy, undefined)
  assert.equal(oldFeatures.roles, true)
  assert.equal(oldFeatures.knowledge, true)
  assert.equal(oldFeatures.context, true)
  let fromOldPolicy
  fromOldPolicy = engineFixture(t, {
    withFeatures: false,
    record: oldStudio,
    getFeatures: () => policyOf(fromOldPolicy.rec).features,
    rolePrompt: 'ROLE-FROM-OLD-POLICY',
  })
  const oldSignal = new AbortController().signal
  const oldUser = userMessage('old-u')
  const oldPayload = { sessionId: 's-old', agent: { session: { header: { id: 's-old' } } }, signal: oldSignal, turn: 1, messages: [oldUser] }
  await fromOldPolicy.engine.handlePreStep(oldPayload, async () => oldPayload)
  const oldSent = await llmFor(fromOldPolicy.ctx).stream({ sessionId: 's-old', signal: oldSignal, messages: [oldUser] })
  assert.match(JSON.stringify(oldSent), /ROLE-FROM-OLD-POLICY/)
  const oldAssembly = { sections: [], contexts: [{ name: 'kernel', text: 'K' }] }
  const oldAssembled = await fromOldPolicy.engine.handleSystemPromptAssemble(
    oldAssembly,
    { agent: { session: { header: { id: 's-old' } } }, signal: oldSignal },
    async () => oldAssembly,
  )
  assert.ok(oldAssembled.contexts.some((c) => c.name === 'dsh-workspaces:space-prompt' && c.text === 'OLD-STUDIO-PROMPT'))
})

test('knowledge planning is independent of context, hot-disables, and observes only while enabled', async (t) => {
  const calls = { prepare: [], observe: 0, attached: '' }
  const mod = {
    prepare(sid, contexts, payload, attach) {
      calls.prepare.push({ sid, withPayload: !!payload, count: contexts.length })
      if (attach) attach('KNOWLEDGE-ROLE-REFS')
      return [...contexts, { name: 'dsh-workspaces:knowledge', order: 190, text: 'KNOWLEDGE-OUT' }]
    },
    observe() { calls.observe++ },
  }
  const f = engineFixture(t, {
    features: { context: false, guide: true, roles: false, knowledge: true },
    knowledge: mod,
  })
  const { engine, ctx } = f
  const signal = new AbortController().signal
  const session = { header: { id: 's-know' } }
  const assembly = { sections: [{ name: 'core', text: 'BASE' }], contexts: [{ name: 'host', text: 'HOST' }] }
  const planned = await engine.handleSystemPromptAssemble(assembly, { agent: { session }, signal }, async () => assembly)
  assert.deepEqual(planned.contexts.map((c) => c.name), ['host', 'dsh-workspaces:knowledge'])
  assert.equal(planned.contexts.some((c) => c.name === 'dsh-workspaces:space-prompt'), false)
  assert.equal(calls.prepare.length, 1)

  const user = userMessage('u-know')
  const payload = { sessionId: 's-know', agent: { session }, signal, turn: 1, messages: [user] }
  const pre = await engine.handlePreStep(payload, async () => payload)
  assert.equal(pre, payload)
  assert.ok(calls.prepare.some((x) => x.withPayload && x.sid === 's-know'))
  await llmFor(ctx).stream({ sessionId: 's-know', signal, messages: [user] })
  assert.equal(calls.observe, 1)

  // Hot off knowledge while turning on context: context injects, knowledge prepare/observe are not called.
  calls.prepare.length = 0
  calls.observe = 0
  f.setFeatures({ context: true, knowledge: false })
  const signal2 = new AbortController().signal
  const assembly2 = { sections: [], contexts: [{ name: 'host', text: 'HOST' }] }
  const active = await engine.handleSystemPromptAssemble(assembly2, { agent: { session: { header: { id: 's-know-2' } } }, signal: signal2 }, async () => assembly2)
  assert.ok(active.contexts.some((c) => c.name === 'dsh-workspaces:space-prompt'))
  assert.equal(active.contexts.some((c) => c.name === 'dsh-workspaces:knowledge'), false)
  assert.equal(calls.prepare.length, 0)
  await llmFor(ctx).stream({ sessionId: 's-know-2', signal: signal2, messages: [] })
  assert.equal(calls.observe, 0)

  // Hot on again with context already on: both independent features contribute in the same call.
  f.setFeatures({ knowledge: true })
  const signal3 = new AbortController().signal
  const assembly3 = { sections: [], contexts: [{ name: 'host', text: 'HOST' }] }
  const both = await engine.handleSystemPromptAssemble(assembly3, { agent: { session: { header: { id: 's-know-3' } } }, signal: signal3 }, async () => assembly3)
  assert.ok(both.contexts.some((c) => c.name === 'dsh-workspaces:space-prompt'))
  assert.ok(both.contexts.some((c) => c.name === 'dsh-workspaces:knowledge'))
  assert.equal(calls.prepare.length, 1)
})

test('main context injects its own saved prompt but never virtual identity, directory notices, or project scans', async (t) => {
  const root = tmpRoot(t)
  const mainHome = path.join(root, 'main-home')
  const project = path.join(root, 'unrelated-project')
  const extra = path.join(root, 'unrelated-extra')
  for (const dir of [mainHome, project, extra]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(project, 'AGENTS.md'), '# unrelated\nUNRELATED-AGENT-RULE\n', 'utf8')
  fs.writeFileSync(path.join(extra, 'AGENTS.md'), '# unrelated extra\nUNRELATED-EXTRA-RULE\n', 'utf8')
  const rec = {
    id: 'main',
    name: 'Main',
    primaryDir: project,
    extraDirs: [extra],
    context: {
      spacePrompt: 'MAIN-OWN-PROMPT',
      mandatoryBlocks: [{ id: 'main-block', title: 'Main block', text: 'MAIN-OWN-BLOCK', enabled: true }],
    },
    instancePolicy: newPolicy({ features: { context: true, guide: true, roles: false, knowledge: false } }),
  }
  const ctx = makeCtx()
  const engine = installContextEngine({
    ctx,
    spaceHome: mainHome,
    primaryDir: project,
    extraDirs: [extra],
    safeMode: false,
    getSpaceRecord: () => rec,
    getFeatures: () => policyOf(rec).features,
    updateSpaceRecord: () => ({ record: rec }),
  })
  t.after(() => engine.dispose())
  const signal = new AbortController().signal
  const session = { header: { id: 'm-session' } }
  const assembly = { sections: [], contexts: [{ name: 'kernel', text: 'KERNEL' }] }
  const out = await engine.handleSystemPromptAssemble(assembly, { agent: { session }, signal }, async () => assembly)
  const names = out.contexts.map((c) => c.name)
  assert.ok(names.includes('dsh-workspaces:space-prompt'))
  assert.ok(names.includes('dsh-workspaces:space-block:main-block'))
  assert.equal(names.includes('dsh-workspaces:identity'), false)
  assert.equal(names.includes('dsh-workspaces:directories'), false)
  assert.doesNotMatch(JSON.stringify(out), /UNRELATED-AGENT-RULE|UNRELATED-EXTRA-RULE|Isolated Workspace Identity|Workspace Directories/)

  const user = userMessage('m-u')
  const payload = { sessionId: 'm-session', agent: { session }, signal, turn: 1, messages: [user] }
  const pre = await engine.handlePreStep(payload, async () => ({ kind: 'enter', messages: [user] }))
  assert.doesNotMatch(JSON.stringify(pre), /UNRELATED-AGENT-RULE|UNRELATED-EXTRA-RULE/)
  const preview = engine.previewContext('m-session')
  assert.ok(preview.blocks.some((b) => b.sourceId === 'workspace:space-prompt'))
  assert.equal(preview.blocks.some((b) => b.sourceId === 'workspace:identity' || b.sourceId === 'workspace:directories' || String(b.sourceId).startsWith('agents-md:')), false)
  assert.doesNotMatch(JSON.stringify(preview), /UNRELATED-AGENT-RULE|UNRELATED-EXTRA-RULE|Isolated Workspace Identity|Workspace Directories/)
  let assembled = 0
  const baseGet = ctx.get
  ctx.get = (name) => name === 'systemPrompt' ? { async assemble() { assembled++; return { sections: [], contexts: [] } } } : baseGet(name)
  await engine.sampleActiveSystemPrompt()
  assert.equal(assembled, 0, 'main context preview never actively samples a default-cwd prompt')
})

test('guide off is a live skill filter and preserves the user-edited guide and local skill files', async (t) => {
  const root = tmpRoot(t)
  const mainHome = path.join(root, 'main')
  const spaceHome = path.join(root, 'space')
  const source = path.join(mainHome, 'skills', 'demo')
  const local = path.join(spaceHome, 'skills', 'user-own')
  for (const dir of [source, local]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(source, 'SKILL.md'), '---\nname: demo\ndescription: demo skill\n---\n\nDEMO\n', 'utf8')
  fs.writeFileSync(path.join(local, 'SKILL.md'), '---\nname: user-own\n---\n\nUSER-LOCAL\n', 'utf8')
  const space = {
    id: 'ws-guide',
    name: 'Guide Lab',
    primaryDir: root,
    extraDirs: [],
    isolationMode: 'normal',
    allowedSkills: ['demo'],
    guideSkillExtra: 'GUIDE-EXTRA-NOTE',
    instancePolicy: newPolicy({ features: { guide: true, context: false, roles: false, knowledge: false } }),
  }
  const first = syncSpaceSkillsDirectory({ mainHome, spaceHome, space })
  assert.ok(first.mandatoryPath)
  assert.ok(first.synced.includes(MANDATORY_WORKSPACE_SKILL_NAME))
  const guideDir = path.join(spaceHome, 'skills', MANDATORY_WORKSPACE_SKILL_NAME)
  const guideFile = path.join(guideDir, 'SKILL.md')
  assert.match(fs.readFileSync(guideFile, 'utf8'), /GUIDE-EXTRA-NOTE/)
  fs.appendFileSync(guideFile, '\nUSER-MANUAL-GUIDE-EDIT\n')
  const editedGuide = fs.readFileSync(guideFile, 'utf8')
  const userFile = path.join(local, 'SKILL.md')
  const userBefore = fs.readFileSync(userFile, 'utf8')

  const demoDir = path.join(spaceHome, 'skills', 'demo')
  const guideEntry = {
    name: MANDATORY_WORKSPACE_SKILL_NAME,
    source: 'filesystem',
    provider: 'filesystem',
    path: guideFile,
    resourceBase: { kind: 'directory', path: guideDir },
  }
  const demoEntry = {
    name: 'demo',
    source: 'user-dsh',
    provider: 'filesystem',
    path: fs.realpathSync.native(path.join(demoDir, 'SKILL.md')),
    resourceBase: { kind: 'directory', path: demoDir },
  }
  const service = {
    rows: new Map([[guideEntry.name, guideEntry], [demoEntry.name, demoEntry]]),
    loads: [],
    invalidations: 0,
    invalidateCache() { this.invalidations++ },
    list() { return [...this.rows.values()] },
    snapshot() { return { skills: [...this.rows.values()] } },
    get(name) { this.loads.push(name); return this.rows.get(name) },
  }
  const ctx = makeCtx({ skills: service })
  const guard = installSkillsGuard({ ctx, mainHome, spaceHome, getSpaceRecord: () => space })
  t.after(() => guard.dispose())

  assert.deepEqual(service.list().map((x) => x.name).sort(), [MANDATORY_WORKSPACE_SKILL_NAME, 'demo'].sort())
  assert.equal(await service.get(MANDATORY_WORKSPACE_SKILL_NAME), guideEntry)
  assert.equal(guard.allows(MANDATORY_WORKSPACE_SKILL_NAME), true)
  service.loads.length = 0

  // Hot policy change without any resync: next live list/snapshot/get already hides the guide.
  space.instancePolicy = newPolicy({ features: { guide: false, context: false, roles: false, knowledge: false } })
  assert.deepEqual(service.list().map((x) => x.name), ['demo'])
  assert.deepEqual(service.snapshot().skills.map((x) => x.name), ['demo'])
  assert.equal(await service.get(MANDATORY_WORKSPACE_SKILL_NAME), undefined)
  assert.equal(guard.allows(MANDATORY_WORKSPACE_SKILL_NAME), false)
  // hasSkill is the conflict/existence probe used when installing a new private skill; it is not an invocation route.
  assert.equal(await guard.hasSkill(MANDATORY_WORKSPACE_SKILL_NAME, []), true)
  assert.equal(service.loads.includes(MANDATORY_WORKSPACE_SKILL_NAME), false)
  assert.equal(await service.get('demo'), demoEntry, 'other allowed skills keep working')
  service.loads.length = 0

  // workspace/changed resync invalidates caches and emits skills/change, but deletes no user file.
  const invalidations = service.invalidations
  ctx.emit('workspace/changed', { spaceId: space.id })
  assert.equal(service.invalidations, invalidations + 1)
  assert.ok(ctx.emitted.includes('skills/change'))
  assert.equal(fs.existsSync(guideFile), true)
  assert.equal(fs.readFileSync(guideFile, 'utf8'), editedGuide)
  assert.equal(fs.readFileSync(userFile, 'utf8'), userBefore)
  const offSync = syncSpaceSkillsDirectory({ mainHome, spaceHome, space })
  assert.equal(offSync.mandatoryPath, null)
  assert.equal(offSync.synced.includes(MANDATORY_WORKSPACE_SKILL_NAME), false)
  assert.equal(fs.readFileSync(guideFile, 'utf8'), editedGuide)
  assert.equal(fs.readFileSync(userFile, 'utf8'), userBefore)

  // Toggle back on hot: visible again; no re-install required.
  space.instancePolicy = newPolicy({ features: { guide: true, context: false, roles: false, knowledge: false } })
  assert.deepEqual(service.list().map((x) => x.name).sort(), [MANDATORY_WORKSPACE_SKILL_NAME, 'demo'].sort())
  assert.equal(await service.get(MANDATORY_WORKSPACE_SKILL_NAME), guideEntry)
  assert.equal(guard.allows(MANDATORY_WORKSPACE_SKILL_NAME), true)
})

test('read-only context preview exposes observed effective blocks without saved inactive config or sampling', async (t) => {
  const f = engineFixture(t, { features: { context: false, guide: true, roles: false, knowledge: false } })
  const { engine, ctx } = f
  let sampled = 0
  const services = ctx.get
  // sampleActiveSystemPrompt is guarded before touching the service; this spy would be called only on regression.
  const sp = { async assemble() { sampled++; return { sections: [], contexts: [] } } }
  ctx.get = (name) => name === 'systemPrompt' ? sp : services(name)
  const signal = new AbortController().signal
  const session = { header: { id: 'obs-session' } }
  const assembly = {
    sections: [{ name: 'core', text: 'OBSERVED-SECTION' }],
    contexts: [{ name: 'host', text: 'OBSERVED-HOST' }],
  }
  await engine.handleSystemPromptAssemble(assembly, { agent: { session }, signal }, async () => assembly)
  const observedUser = { id: 'obs-u', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'USER-TEXT' }] }
  const payload = { sessionId: 'obs-session', agent: { session }, signal, turn: 1, messages: [observedUser] }
  const out = { kind: 'enter', messages: [observedUser, { id: 'k', role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: 'OBSERVED-INSTRUCTIONS' }] }] }
  await engine.handlePreStep(payload, async () => out)

  const preview = engine.previewContext('obs-session')
  assert.equal(preview.contextEnabled, false)
  assert.equal(preview.readOnly, true)
  assert.equal(preview.observedOnly, true)
  assert.deepEqual(preview.blocks.map((b) => b.sourceId).sort(), ['context:host', 'instructions:primary-agents-md', 'section:core'].sort())
  for (const b of preview.blocks) {
    assert.equal(b.observed, true)
    assert.equal(b.readOnly, true)
    assert.equal(b.layer, 'observed')
    assert.equal(b.effectiveText, b.originalText)
    assert.equal(b.chars, b.originalText.length)
    assert.equal('estimatedTokens' in b, false, 'observed-only blocks carry no token estimate')
  }
  assert.equal('spaceContext' in preview, false, 'inactive saved space config is not presented as observed content')
  assert.equal('sessionContext' in preview, false, 'inactive saved session config is not presented as observed content')
  assert.equal(preview.estimate, false)
  for (const field of ['totalTokens', 'grandTotalTokens', 'budgetSegments', 'toolsBudget']) {
    assert.equal(field in preview, false, `observed-only preview omits ${field}`)
  }
  assert.equal(preview.totalChars, preview.blocks.reduce((n, b) => n + b.chars, 0))
  assert.equal(preview.blocks.some((b) => b.sourceId.startsWith('workspace:') || b.sourceId.includes('block:')), false)
  await engine.sampleActiveSystemPrompt()
  assert.equal(sampled, 0, 'read-only preview must not actively assemble a next-turn prompt')
})
