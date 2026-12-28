// Real registry, profile generation and registered AI tools; disposable homes only.
// No desktop launch, user settings, model, network, or project ledger required.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { WorkspaceRegistry, normalizeExperienceMode } from '../lib/registry.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { installMainOrchestratorTools } from '../lib/main-orchestrator-tools.js'
import { createRoles } from '../lib/roles.js'
import { residentPath } from '../lib/studio/portable-guard.js'

function fixture(t) {
  const mainHome = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-mode-')))
  t.after(() => fs.rmSync(mainHome, { recursive: true, force: true }))
  const primaryDir = path.join(mainHome, 'project')
  fs.mkdirSync(primaryDir)
  const registry = new WorkspaceRegistry({ mainHome })
  const input = { name: 'Fixture', primaryDir, ledger: { autoInit: false } }
  const home = id => resolveSpaceHome(mainHome, id)
  return { mainHome, primaryDir, registry, input, home }
}

function orchestrator(t) {
  const base = fixture(t)
  const { mainHome, registry } = base
  const tools = new Map(), instances = new Map(), starts = [], reloads = [], requests = [], local = []
  const ctx = { tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name) } } }
  const hostManager = {
    instances, getStatus: id => instances.get(id) || { state: 'stopped' },
    start(id) {
      starts.push(id)
      const instance = { state: 'running', origin: `https://${id}.invalid`, mcpProxyToken: 'fixture', _internalCookie: 'mock=1' }
      instances.set(id, instance)
      return instance
    },
    reload(id) { reloads.push(id); return { state: 'running', port: 30001 } },
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url)
    assert.equal(init.method, 'POST')
    assert.equal(init.headers['x-workspace-token'], 'fixture')
    const body = JSON.parse(init.body)
    requests.push({ url: target.href, body })
    if(target.pathname.endsWith('/roles') || target.pathname.endsWith('/run') || (target.pathname.endsWith('/session-op') && typeof body.roleId==='string')) {
      const spaceId=target.hostname.split('.')[0]
      const roles=createRoles({mainHome,registry,policy:{mainHome,spaceId,spaceHome:base.home(spaceId),getSpaceRecord:()=>registry.get(spaceId)},ctx:{on:()=>()=>{},get:()=>null}})
      try {
        if(target.pathname.endsWith('/roles'))return Response.json(await roles.dispatchDelegate(body))
        if(target.pathname.endsWith('/session-op'))return Response.json(await roles.select(body.sessionId,body.roleId))
        roles.checkDelegateChoice(body.roleId)
        const task=roles.prepareDelegate('session-1','request-1',body.roleId,body.deliveryMode)
        try {return Response.json({ok:true,sessionId:'session-1',status:'completed',...task.receipt})}
        finally {task.release()}
      } catch(error) {return Response.json({ok:false,error:error.message},{status:400})}
      finally {roles.dispose()}
    }
    if (body.studioArgs?.action === 'fail') return Response.json({ ok: false, error: 'space failure' })
    return Response.json({ ok: true, source: 'space', sessionId: 'session-1', status: 'completed' })
  })
  const studio = { dispatch(key, args, caller) {
    local.push({ key, args, caller })
    if (args.action === 'fail') return { ok: false, error: 'main failure' }
    return { ok: true, source: 'main' }
  } }
  // Resolve against a blank installation rather than a real desktop's catalog.
  const installAnchor = path.join(mainHome, 'install', 'package.json')
  fs.mkdirSync(path.join(mainHome, 'install', 'lib'), { recursive: true })
  fs.writeFileSync(installAnchor, '{}')
  fs.writeFileSync(path.join(mainHome, 'install', 'lib', 'bin.js'), '')
  const orch = installMainOrchestratorTools({ ctx, mainHome, registry, hostManager, studio,
    config: { installAnchor }, pluginName: 'fixture', secretVault: {}, collectMcpCatalog: () => ({ servers: [] }) })
  t.after(() => orch.dispose())
  const id='session-experience-user'
  const direct={agent:{session:{id,header:{id,origin:'user'}}}}
  const run = (key, args, callCtx=direct) => tools.get(`workspaces_${key}`).execute(args, callCtx)
  const sessions = (args, callCtx) => run('sessions', args, callCtx)
  return { ...base, tools, instances, starts, reloads, requests, local, run, sessions }
}

async function data(promise) {
  const result = await promise
  assert.equal(result.ok, true, result.error)
  return JSON.parse(result.data)
}

test('legacy spaces and templates read as classic without rewriting their files', t => {
  const { registry, input } = fixture(t)
  const raw = { spaces: { old: { ...input, isolationMode: 'isolated' } }, templates: { old: { savedAt: 'before' } } }
  fs.mkdirSync(path.dirname(registry.filePath), { recursive: true })
  fs.writeFileSync(registry.filePath, JSON.stringify(raw))
  assert.equal(registry.get('old').experienceMode, 'classic')
  assert.equal(registry.list()[0].isolationMode, 'isolated')
  assert.equal(registry.listTemplates()[0].experienceMode, 'classic')
  assert.equal(registry.getTemplate('old').savedAt, 'before')
  assert.equal(fs.readFileSync(registry.filePath, 'utf8'), JSON.stringify(raw))
  for (const value of [undefined, null, 'isolated', 'Studio', true]) assert.equal(normalizeExperienceMode(value), 'classic')
  assert.equal(registry.create(input).experienceMode, 'classic')
  assert.equal(registry.create({ ...input, isolationMode: 'isolated' }).experienceMode, 'classic')
})

test('registry: explicit choice, cloning, template round-trip and per-create overrides', t => {
  const { registry, input, home } = fixture(t)
  const studio = registry.create({ ...input, experienceMode: 'studio', isolationMode: 'isolated' })
  assert.throws(()=>registry.clone(studio.id),/目录|directory/i)
  assert.equal(registry.clone(studio.id,{primaryDir:input.primaryDir}).experienceMode, 'studio')
  const classic = registry.clone(studio.id, { primaryDir:input.primaryDir,experienceMode: 'classic' })
  assert.equal(classic.experienceMode, 'classic')
  assert.equal(classic.isolationMode, 'isolated')
  const tpl = registry.exportTemplate(studio.id)
  assert.equal(tpl.experienceMode, 'studio')
  const { createdSpace } = registry.importTemplate(tpl, { ...input, experienceMode: 'classic' })
  assert.equal(createdSpace.experienceMode, 'classic')
  assert.equal(registry.create({ ...input, templateRef: tpl.name }).experienceMode, 'studio')
  const inspected=registry.applyTemplateToSpace(classic.id, tpl.name)
  assert.equal(inspected.requiresPreview,true)
  assert.equal(inspected.space.experienceMode, 'classic')
  assert.equal(registry.update(classic.id, { name: 'renamed' }).experienceMode, 'classic')
  const replica = JSON.parse(fs.readFileSync(path.join(home(classic.id), 'workspace.json'), 'utf8'))
  assert.deepEqual(replica, registry.get(classic.id))
  registry.saveTemplate('plain', {})
  assert.equal(registry.applyTemplateToSpace(classic.id, 'plain').space.experienceMode, 'classic')
  assert.equal(registry.get(studio.id).experienceMode, 'studio')
})

test('AI tools: initial overrides remain editable; applying to an existing space never changes experience mode', async t => {
  const { input, tools, run, instances,registry,reloads } = orchestrator(t)
  for (const name of ['workspaces_create', 'workspaces_update']) {
    assert.deepEqual(tools.get(name).parameters.properties.experienceMode.enum, ['classic', 'studio'])
  }
  const create = async args => (await data(run('create', { ...input, syncAppSettingsFromMain: false, ...args }))).space
  const a = await create({ experienceMode: 'studio' })
  assert.equal(a.experienceMode, 'studio')
  assert.equal(a.isolationMode, 'normal')
  const b = await create({})
  assert.equal(b.experienceMode, 'classic')
  assert.equal((await create({ cloneFromSpaceId: a.id })).experienceMode, 'studio')
  const saved = await data(run('templates', { action: 'save_from_space', name: 'pro', spaceId: a.id, includeAppSettings: false }))
  assert.equal(saved.template.experienceMode, 'studio')
  assert.equal((await create({ templateName: 'pro' })).experienceMode, 'studio')
  assert.equal((await create({ templateName: 'pro', experienceMode: 'classic' })).experienceMode, 'classic')
  assert.equal((await data(run('catalog', { kind: 'templates' }))).templates[0].experienceMode, 'studio')
  const spaces = (await data(run('list', { includeMetrics: false }))).spaces
  assert.equal(spaces.find(sp => sp.id === b.id).experienceMode, 'classic')
  instances.set(b.id, { state: 'running' })
  for (const [key,args] of [['templates',{action:'apply_to_space',name:'pro'}],['update',{applyTemplateName:'pro'}]]) {
    const request={spaceId:b.id,...args}
    const review=await data(run(key,request))
    assert.equal(review.preview,true);assert.ok(review.previewToken)
    assert.equal(registry.get(b.id).experienceMode,'classic')
    const applied=await data(run(key,{...request,previewToken:review.previewToken}))
    assert.equal(applied.space.experienceMode,'classic')
    assert.equal(registry.get(b.id).experienceMode,'classic')
    const delta=key==='update'?applied.templateApplied:applied
    assert.equal(delta.preview,false)
    assert.equal(delta.modeMigrated,false)
    assert.equal((await run(key,{...request,previewToken:review.previewToken})).ok,false)
  }
  assert.deepEqual(reloads,[])
})

test('AI update: preserve configuration and history, report reload only for a live change', async t => {
  const { input, home, registry, run, instances, reloads } = orchestrator(t)
  const sp = registry.create({ ...input, isolationMode: 'isolated', isolatedPorts: { test: 18888 }, context: { spacePrompt: 'keep' } })
  const files = ['studio/data.json', 'sessions/history.txt', 'profiles/web/cordis.patch.yml'].map(rel => path.join(home(sp.id), rel))
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'preserve')
  }
  const update = (experienceMode, extra) => run('update', { spaceId: sp.id, experienceMode, ...extra })
  assert.equal((await data(update('studio'))).needsReload, false)
  assert.equal((await update('unknown')).ok, false)
  assert.equal(registry.get(sp.id).experienceMode, 'studio')
  instances.set(sp.id, { state: 'keepalive' })
  assert.equal((await data(update('studio'))).needsReload, false)
  const changed = await data(update('classic'))
  assert.deepEqual(changed.changedFields, ['experienceMode'])
  assert.equal(changed.needsReload, true)
  assert.deepEqual(reloads, [])
  assert.deepEqual({ ...registry.get(sp.id), updatedAt: sp.updatedAt }, sp)
  const explicit = await data(update('studio', { autoReload: true }))
  assert.equal(explicit.reloaded, true)
  assert.equal(explicit.needsReload, false)
  assert.deepEqual(reloads, [sp.id])
  for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), 'preserve')
})

test('role switch is independent: disabled targets expose no roles, delegate without a role, and allow offline enable/disable', async t => {
  const { registry, input, run, sessions, requests, starts, local } = orchestrator(t)
  const { id: spaceId } = registry.create(input)
  const sessionId = 'session-1'
  assert.deepEqual((await data(sessions({ action: 'roles' }))).roles, [])
  for(const roleAction of ['list','preview'])assert.match((await sessions({spaceId,action:'roles',roleAction,autoStart:false})).error,/autoStart=false/)
  for(const roleAction of ['save','override','select','request','enable'])assert.equal((await sessions({spaceId,action:'roles',roleAction})).ok,false)
  for (const studioModule of ['dashboard','knowledge','flows','presets']) {
    assert.match((await sessions({ action: 'studio', studioModule, spaceId })).error, /尚未开启所需的增强功能。请在空间设置中启用相应功能/)
  }
  assert.deepEqual([starts, local, requests], [[], [], []])
  for (const studioModule of ['teams','subscriptions','portable']) {
    assert.equal((await data(sessions({action:'studio',studioModule,studioArgs:{spaceId}}))).source,'main')
  }
  assert.deepEqual([starts,requests],[[],[]])
  await data(sessions({ action: 'configure', spaceId, sessionId, agentPreset: 'default' }))
  assert.deepEqual(starts, [spaceId])
  assert.equal(Object.hasOwn(requests[0].body, 'roleId'), false)
  for (const roleAction of ['list','preview']) {
    const result=await data(sessions({spaceId,action:'roles',roleAction}))
    assert.equal(result.rolesEnabled,false);assert.deepEqual(result.roles,[])
  }
  for (const action of ['configure','fork']) {
    const rejected=await sessions({action,spaceId,sessionId,roleId:'r1'})
    assert.match(rejected.error,/未启用角色|Roles disabled/)
  }
  const spec={spaceId,prompt:'no model call',roleId:'r1'}
  assert.match((await data(run('delegate',spec))).roleNotice,/无角色/)
  assert.match((await data(run('delegate',{tasks:[spec]}))).results[0].roleNotice,/无角色/)
  assert.equal(registry.get(spaceId).experienceMode,'classic')
  const offline=registry.create({...input,name:'Offline'})
  for(const enabled of [true,false]) {
    const result=await data(sessions({spaceId:offline.id,action:'roles',roleAction:'enable',enabled}))
    assert.equal(result.enabled,enabled)
    assert.equal(registry.get(offline.id).instancePolicy.features.roles,enabled)
  }
  assert.deepEqual(starts,[spaceId])
})

test('studio: route by module, not spaceId; trust only tool context for caller identity', async t => {
  const { registry, input, tools, sessions, local, requests, starts } = orchestrator(t)
  const { id: spaceId } = registry.create({ ...input, experienceMode: 'studio' })
  const p = tools.get('workspaces_sessions').parameters.properties
  assert.ok(p.action.enum.includes('studio'))
  assert.equal(p.studioArgs.type, 'object')
  const studio = (studioModule, options, ctx) => sessions({ action: 'studio', studioModule, ...options }, ctx)
  const contexts = [
    { agent: { session: { id: 'real', header: { id: 'real',origin:'user' } } }, sessionId: 'other' },
    { agent: { session: { header: { id: 'real',origin:'user' } } }, sessionId: 'other' },
    { agent: { session: { id:'real',header:{id:'real',origin:'user'} } } },
  ]
  for (const key of ['teams', 'subscriptions', 'portable']) {
    const args = { action: 'describe', source: 'ui', sessionId: 'forged' }
    const response = await data(studio(key, { spaceId, sessionId: 'forged', studioArgs: args }, contexts.shift()))
    assert.equal(response.source, 'main')
    assert.deepEqual(local.at(-1), { key, args: { ...args, spaceId }, caller: { source: 'ai', sessionId: 'real' } })
  }
  assert.equal((await studio('teams',{sessionId:'forged'},{sessionId:'forged'})).code,'UNVERIFIED_CALLER')
  assert.equal(local.length,3)
  await data(studio('teams', { sessionId: 'forged' }))
  assert.deepEqual(local.at(-1).caller, { source: 'ai', sessionId:'session-experience-user' })
  assert.equal((await studio('teams', { studioArgs: { action: 'fail' } })).error, 'main failure')
  for (const bad of [{ studioModule: 'unknown' }, { studioArgs: [] }, { spaceId, studioArgs: { spaceId: 'other' } }, {}]) {
    assert.equal((await studio('flows', bad)).ok, false)
  }
  assert.match((await studio('flows', { spaceId, autoStart: false })).error, /autoStart=false/)
  assert.deepEqual(starts, [])
  for (const studioModule of ['presets', 'flows', 'knowledge', 'dashboard']) {
    const studioArgs = { action: 'describe' }
    assert.equal((await data(studio(studioModule, { spaceId, studioArgs, sessionId: 'forged' }))).source, 'space')
    assert.deepEqual(requests.at(-1), { url: `https://${spaceId}.invalid/fixture/internal/delegate/studio`, body: { studioModule, studioArgs } })
  }
  assert.deepEqual(starts, [spaceId])
  assert.equal((await studio('flows', { spaceId, studioArgs: { action: 'fail' } })).error, 'space failure')
  registry.update(spaceId, { experienceMode: 'classic' })
  assert.match((await studio('flows', { spaceId })).error, /尚未开启所需的增强功能。请在空间设置中启用相应功能/)
  assert.equal(requests.length, 5)
})

test('resident lock blocks main-side profile and registry writes, not registry use within a space', async t => {
  const { mainHome, registry, input, run, starts } = orchestrator(t)
  const sp = registry.create({ ...input, experienceMode: 'studio' })
  const lock = residentPath(mainHome, sp.id)
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  fs.writeFileSync(lock, '{}')
  for (const [key, args] of [
    ['update', { experienceMode: 'classic' }], ['lifecycle', { action: 'relocate' }],
    ['archive_delete', { action: 'archive' }], ['templates', { action: 'apply_to_space', name: 'plain' }],
    ['snapshots', { action: 'rollback' }], ['context', { action: 'save_space' }],
    ['app_settings', { action: 'reset_space' }],
    ['events', { action: 'resolve', eventId: 'example', actionId: 'enable-keepalive' }],
    ['sessions', { action: 'studio', studioModule: 'dashboard' }],
  ]) assert.match((await run(key, { ...args, spaceId: sp.id })).error, /驻留|Resident/)
  assert.match((await run('doctor',{autoFix:true,spaceId:sp.id})).error,/不执行修复/)
  const batch = await data(run('app_settings', { action: 'sync_batch', spaceIds: [sp.id] }))
  assert.match(batch.results[0].error, /驻留|Resident/)
  assert.deepEqual(starts, [])
  assert.deepEqual(registry.get(sp.id), sp)
  assert.equal(registry.update(sp.id, { name: 'from space' }).name, 'from space')
  fs.unlinkSync(lock)
  assert.equal((await data(run('update', { spaceId: sp.id, experienceMode: 'classic' }))).space.experienceMode, 'classic')
})
