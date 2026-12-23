// Offline: real tool registration and role files under a disposable home; no Host, model or socket.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import {
  MAIN_ORCHESTRATOR_TOOLS, buildMainArchitectSkillMarkdown, buildMainTeamRoutingQuickCard,
  installMainOrchestratorTools,
} from '../lib/main-orchestrator-tools.js'
import { resolveDshInstall, resolveSpaceHome } from '../lib/paths.js'
import { createRoles } from '../lib/roles.js'

const spaceId = 'test-a', sessionId = 'session-a'
const spaces = [{ id: spaceId, name: 'A' }, { id: 'test-b', name: 'B' }].map(s=>({...s,experienceMode:'studio',allowedGroups:['builtin:core']}))

function fixture(t) {
  const mainHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dshws-roles-'))
  t.after(() => fs.rmSync(mainHome, { recursive: true, force: true }))
  const tools = new Map(), instances = new Map(), starts = [], local = [], requests = []
  const registry = { get: id => spaces.find(s => s.id === id), list: () => spaces }
  const main = createRoles({ mainHome, registry })
  const agent = { status: 'idle' }
  const scoped = createRoles({
    mainHome, policy: { spaceId, spaceHome: resolveSpaceHome(mainHome, spaceId), getSpaceRecord: () => spaces[0] },
    toolGate:{buildTriStateView:()=>({groups:[{groupId:'builtin:skills',connected:true,tools:['Skill']}]})},
    ctx: { get: key => key === 'agents' ? { get: id => id === sessionId ? agent : null } : null },
    presets: { readSessionPresetState: () => ({ current: 'standard', defaultId: 'standard' }) },
  })
  const roles = {
    async dispatch(args) {
      local.push(args)
      return main.dispatch(args)
    },
  }
  const hostManager = {
    instances,
    getStatus: id => instances.get(id) || { state: 'stopped' },
    start(id) {
      starts.push(id)
      const instance = { state: 'running', origin: `https://${id}.invalid`, mcpProxyToken: `fixture-${id}`, _internalCookie: 'mock=1' }
      instances.set(id, instance)
      return instance
    },
  }
  // Intercept only after the real callSpaceInternalDelegate has built its authenticated request.
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url)
    assert.equal(target.origin, `https://${spaceId}.invalid`)
    assert.equal(init.method, 'POST')
    assert.equal(init.headers['x-workspace-token'], `fixture-${spaceId}`)
    assert.equal(init.headers.cookie, 'mock=1')
    const route = target.pathname.match(/^\/fixture-plugin\/internal\/delegate\/(roles|session-op|run)$/)?.[1]
    assert.ok(route, target.pathname)
    const body = JSON.parse(init.body)
    requests.push({ route, body })
    if (route === 'roles') {
      try { return Response.json(await scoped.dispatch(body)) }
      catch (err) { return Response.json({ ok: false, error: err.message }, { status: 403 }) }
    }
    return Response.json({ ok: true, sessionId, source: 'space', status: 'completed' })
  })
  const ctx = { tools: { register(def) {
    assert.ok(!tools.has(def.name), def.name)
    tools.set(def.name, def)
    return () => tools.delete(def.name)
  } } }
  const orch = installMainOrchestratorTools({ ctx, mainHome, registry, hostManager, roles, pluginName: 'fixture-plugin', secretVault: {} })
  t.after(() => orch.dispose())
  const sessions = args => tools.get('workspaces_sessions').execute(args)
  const role = args => sessions({ action: 'roles', ...args })
  const delegate = args => tools.get('workspaces_delegate').execute(args)
  return { tools, sessions, role, delegate, starts, local, requests }
}

async function data(promise) {
  const result = await promise
  assert.equal(result.ok, true, result.error)
  return JSON.parse(result.data)
}

test('22 tools, nested role schemas and both routing guides', async t => {
  const { tools } = fixture(t)
  assert.equal(tools.size, 22)
  assert(tools.has('workspaces_resources'))
  assert.deepEqual([...tools.keys()].sort(), [...MAIN_ORCHESTRATOR_TOOLS].sort())
  const p = tools.get('workspaces_sessions').parameters.properties
  assert.ok(p.action.enum.includes('roles'))
  assert.deepEqual(p.roleAction.enum, ['list','save','override','preview','select','request','enable','check-import',
    'create','copy','archive','restore','assign','roster','draft','save-draft','delete-draft','save-team','delete-team','edit','preferences'])
  assert.equal(p.preferencePlan.type,'object')
  assert.equal(p.rolePlan.type,'object')
  assert.deepEqual(p.role.properties.routes.items.required, ['from', 'to'])
  assert.deepEqual(Object.keys(p.rolePatch.properties).sort(), ['modelPreference', 'presetId', 'prompt', 'requiredGroups', 'skills'])
  for (const key of ['requiredGroups', 'skills', 'spaceIds']) assert.equal(p.role.properties[key].items.type, 'string')
  const d = tools.get('workspaces_delegate').parameters.properties
  for (const props of [p, d, d.tasks.items.properties]) assert.equal(props.roleId.type, 'string')
  for (const guide of [buildMainArchitectSkillMarkdown(), buildMainTeamRoutingQuickCard()]) {
    assert.match(guide, /roleAction/)
    assert.match(guide, /roleId/)
  }

  const { installAnchor } = resolveDshInstall()
  const url = installAnchor && new URL('node_modules/@deepseek-ai/dsh-tools/lib/index.js', pathToFileURL(installAnchor))
  if (!url || !fs.existsSync(url)) {
    assert.notEqual(process.env.DSH_WS_REQUIRE_SCHEMA, '1', 'Missing official dsh-tools schema validator')
    t.diagnostic('No desktop validator; checked offline schema assertions only')
    return
  }
  const { assertObjectJsonSchema, assertSupportedJsonSchema } = await import(url.href)
  assert.throws(() => assertSupportedJsonSchema({ type: 'array', items: { type: 'invalid' } }, 'bad'))
  for (const def of tools.values()) {
    assertObjectJsonSchema(def.parameters, `${def.name}.parameters`)
    assertSupportedJsonSchema(def.parameters, `${def.name}.parameters`)
    assertSupportedJsonSchema(def.output.schema, `${def.name}.output.schema`)
  }
  t.diagnostic(`Official schema checks passed: ${tools.size} tools`)
})

test('main library: list/save/override/preview, revision checks, isolated per-space settings', async t => {
  const { role, local, requests, starts } = fixture(t)
  const initial = await data(role({}))
  assert.equal(initial.revision, 0)
  const definition = {
    name: 'Reviewer', description: 'Review', prompt: 'Shared', presetId: 'audit', modelPreference: 'mock/one',
    skills: ['read'], requiredGroups: ['builtin:core'], routes: [{ from: 'mock/one', to: 'mock/two' }],
    spaceIds: spaces.map(s => s.id), overrides: { 'test-b': { prompt: 'B only' } },
  }
  const { roleId, revision } = await data(role({ roleAction: 'save', role: definition, revision: initial.revision }))
  const rolePatch = { prompt: 'A only', skills: [] }
  const updated = await data(role({ roleAction: 'override', roleId, spaceId, rolePatch, revision }))
  assert.deepEqual(updated.role.overrides, { 'test-b': { prompt: 'B only' }, [spaceId]: rolePatch })
  assert.equal((await data(role({ roleAction: 'preview', roleId }))).role.name, definition.name)
  assert.deepEqual(local.map(x => x.action), ['list', 'save', 'override', 'preview'])
  assert.deepEqual(local[2].patch, rolePatch)
  assert.equal((await role({ roleAction: 'override', roleId, spaceId, rolePatch: {}, revision })).ok, false)
  assert.deepEqual(starts, [])
  assert.deepEqual(requests, [])
  const projected = await data(role({ spaceId }))
  assert.deepEqual(projected.roles[0].overrides, { [spaceId]: rolePatch })
})

test('AI creates, assigns, sets defaults and resumes a wizard draft without starting workspaces', async t=>{
  const {role,starts,requests}=fixture(t)
  const r = {name:'Reviewer',behavior:'Compare versions',spaceIds:[spaceId,'missing']}
  const created = await data(role({roleAction:'create',rolePlan:{role:r,defaultSpaceIds:[spaceId]}}))
  assert.deepEqual(created.role.spaceIds,[spaceId]);assert.equal(created.pending[0].spaceId,'missing')
  const snapshot = await data(role({}))
  assert.equal(snapshot.spaces[0].defaultRoleId,created.roleId)
  const saved = await data(role({roleAction:'save-draft',rolePlan:{templateId:'editor'}}))
  const draft = (await data(role({}))).drafts[0]
  assert.equal(draft.id,saved.draftId)
  const finished = await data(role({roleAction:'create',revision:saved.revision,rolePlan:{draftId:draft.id,role:{name:'Edited'}}}))
  assert.equal(finished.role.name,'Edited');assert.equal(finished.role.description,draft.role.description)
  assert.deepEqual((await data(role({}))).drafts,[])
  assert.deepEqual(starts,[]);assert.deepEqual(requests,[])
})

test('protected roles route: autoStart, session selection, conflict request and enable(false)', async t => {
  const { role, local, requests, starts } = fixture(t)
  assert.match((await role({ spaceId, autoStart: false })).error, /autoStart=false/)
  for (const args of [{ roleAction: 'select', spaceId, sessionId }, { roleAction: 'request' },
    { roleAction: 'request', spaceId }, { roleAction: 'enable', spaceId }, { spaceId: 'missing' }, { roleAction: 'unknown' }]) {
    assert.equal((await role(args)).ok, false)
  }
  assert.deepEqual(starts, [])
  const { roleId } = await data(role({ roleAction: 'save', revision: 0, role: { name: 'Review', spaceIds: [spaceId], skills: ['unavailable'], requiredGroups:['builtin:skills'] } }))
  const { revision } = await data(role({ spaceId, autoStart: true }))
  for (const body of [
    { action: 'preview', roleId }, { action: 'select', roleId, sessionId },
    { action: 'request', sessionId }, { action: 'select', roleId: '', sessionId },
    { action: 'enable', enabled: false, revision },
  ]) {
    const { action: roleAction, ...args } = body
    const result = await data(role({ spaceId, roleAction, ...args, role: { name: 'not forwarded' }, rolePatch: { prompt: 'not forwarded' } }))
    assert.deepEqual(requests.at(-1), { route: 'roles', body })
    if (roleAction === 'request') assert.ok(result.eventId)
    if (roleAction === 'select') assert.equal(result.roleId, body.roleId)
  }
  assert.equal((await data(role({ spaceId }))).enabled, false)
  assert.match((await role({ spaceId, roleAction: 'preview', roleId: 'denied' })).error, /角色/)
  assert.deepEqual(starts, [spaceId])
  assert.deepEqual(local.map(x => x.action), ['save'])
})

test('roleId is tri-state for configure, fork, single and batch delegates; alias is not a role', async t => {
  const { sessions, delegate, requests } = fixture(t)
  const choices = [{ roleId: 'r1' }, { roleId: '' }, {}]
  function check({ route, body }, expectedRoute, choice) {
    assert.equal(route, expectedRoute)
    assert.equal(Object.hasOwn(body, 'roleId'), Object.hasOwn(choice, 'roleId'))
    assert.equal(body.roleId, choice.roleId)
  }
  for (const choice of choices) {
    for (const action of ['configure', 'fork']) {
      await data(sessions({ spaceId, sessionId, action, agentPreset: 'explicit', ...choice }))
      check(requests.at(-1), 'session-op', choice)
      assert.equal(requests.at(-1).body.agentPreset, 'explicit')
    }
    await data(delegate({ spaceId, alias: 'review', prompt: 'single', ...choice }))
    check(requests.at(-1), 'run', choice)
  }
  await data(sessions({ spaceId, sessionId, action: 'rename', title: 'new', roleId: 'unused' }))
  check(requests.at(-1), 'session-op', {})
  const tasks = choices.map((choice, index) => ({ alias: 'review', prompt: `batch-${index}`, ...choice }))
  const batch = await data(delegate({ tasks }))
  assert.equal(batch.succeeded, tasks.length)
  for (const task of tasks) {
    const request = requests.find(r => r.body.prompt === task.prompt)
    check(request, 'run', task)
    assert.equal(request.body.sessionId, sessionId)
  }
})
