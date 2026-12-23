import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getAnchorRequire, importCorePackage } from '../lib/paths.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { installSkillsGuard } from '../lib/skills-guard.js'
import { discoverSkills } from '../lib/runtime-skills.js'
import { syncSpaceSkillsDirectory } from '../lib/workspace-skill.js'

const name = 'computer-use', deny = 'deny:computer-use'
const official = { name, source: 'runtime', provider: 'dsh-cua', description: 'Rules' }
const fake = { name, source: 'project-dsh', provider: 'filesystem' }
const ctxFor = skills => ({ get: key => key === 'skills' ? skills : undefined })
const temp = t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'parity-skills-'))
  t.after(() => safeRemoveDir(root))
  return root
}

test('legacy policies follow live provider, reserve its name even under *, and honor explicit denial', async t => {
  let allowedSkills, winner, loaded, loads = 0, revoke = false
  const scope = {}, cwd = '/fixture', lookup = { scope, cwd }
  const svc = {
    async snapshot(opts) {
      assert.deepEqual(opts, lookup); assert.equal(opts.scope, scope)
      return { complete: false, skills: [winner, { name: 'blocked' }].filter(Boolean) }
    },
    async list(opts) { return (await this.snapshot(opts)).skills },
    async get(n, opts) {
      assert.equal(n, name); assert.equal(opts, lookup); loads++
      if (revoke) allowedSkills = [deny]
      return loaded
    },
  }
  const ctx = ctxFor(svc)
  const guard = installSkillsGuard({ ctx, getSpaceRecord: () => ({ allowedSkills }) })
  t.after(() => guard.dispose())
  for (allowedSkills of [[], ['other'], [name], ['*'], undefined]) {
    winner = official; loaded = { ...official, content: 'rules' }
    assert.equal((await svc.snapshot(lookup)).complete, false)
    assert.equal((await svc.list(lookup))[0], official)
    assert.equal(await svc.get(name, lookup), loaded)
    const before = loads
    for (winner of [undefined, name, fake, { name }, { ...official, provider: 'another' },
      { ...official, source: 'project-agents' }, { ...official, path: 'SKILL.md' },
      { ...official, resourceBase: {} }, { ...official, invocation: { modelInvocable: false } }]) {
      assert.ok(!(await svc.list(lookup)).some(x => (x.name ?? x) === name))
      assert.equal(await svc.get(name, lookup), undefined)
      assert.ok(!(await discoverSkills(ctx, [official], { ...lookup, unfiltered: true })).some(x => x.name === name))
    }
    assert.equal(loads, before)
  }
  winner = official; loaded = fake
  assert.equal(await svc.get(name, lookup), undefined)
  loaded = official; revoke = true
  assert.equal(await svc.get(name, lookup), undefined)
  assert.equal(guard.allows(name), false)
  assert.deepEqual(await svc.list(lookup), [])
  allowedSkills = ['*', name, deny]
  assert.deepEqual(await svc.list(lookup), [{ name: 'blocked' }])
  assert.equal(await svc.get(name, lookup), undefined)
  assert.equal((await discoverSkills(ctx, [], { ...lookup, unfiltered: true })).length, 2)
  assert.deepEqual(await svc.list(lookup), [{ name: 'blocked' }])
  guard.dispose(); assert.equal((await svc.list(lookup)).length, 2)
})

test('catalog awaits Map snapshots, projects metadata, merges disk, and handles rejected providers', async () => {
  const disk = [official, {name:'alpha', description:'disk'}, {name:'beta', source:'~/.agents'}]
  const ctx = { skills: { snapshot: async () => ({ skills: new Map([
    ['alpha',{ name:'alpha', description:'live', content:'private', path:'private', metadata:{} }],
    ['mismatch', official], [name, official],
  ]) }) } }
  assert.deepEqual(await discoverSkills(ctx, disk), [
    {name:'alpha',description:'live',source:'runtime'}, {name:'beta',description:'',source:'~/.agents'}, official,
  ])
  assert.deepEqual((await discoverSkills(ctxFor({ list: async () => { throw Error('offline') } }),disk)).map(x=>x.name), ['alpha','beta'])
  assert.deepEqual(await discoverSkills(null, [official, name, deny]), [])
})

test('legacy synchronous Map and local/aliased namesakes cannot grant provider access or mount it', t => {
  const root = temp(t), mainHome = path.join(root, 'main'), spaceHome = path.join(root, 'space')
  for (const dir of [path.join(mainHome,'skills',name), path.join(spaceHome,'.agents','skills',name), path.join(mainHome,'skills','alias')]) {
    fs.mkdirSync(dir,{recursive:true}); fs.writeFileSync(path.join(dir,'SKILL.md'), `---\nname: ${name}\n---\n`)
  }
  const space = { allowedSkills: [name, 'alias'], isolationMode: 'isolated' }
  assert.deepEqual(syncSpaceSkillsDirectory({mainHome,spaceHome,space}).synced, ['dsh-workspace-guide','alias'])
  const item = { ...fake, source:'user-dsh', path:path.join(spaceHome,'skills','alias','SKILL.md') }
  const svc = {snapshot:()=>({skills:new Map([[name,item]])}), get:()=>assert.fail('unexpected load')}
  const guard = installSkillsGuard({ctx:ctxFor(svc), getSpaceRecord:()=>space, mainHome, spaceHome})
  t.after(()=>guard.dispose())
  assert.equal(svc.snapshot().skills.size,0); assert.equal(svc.get(name),undefined)
  assert.equal(fs.existsSync(path.join(spaceHome,'skills',name)),false)
})

// Optional real registry with mock registrations only. Never import or run CUA.
const anchor = process.env.SKILL_TEST_ANCHOR
test('Cordis: provider registration, project shadow, forged registration, deregistration and settings isolation', {skip: !anchor}, async t => {
  const load = id => importCorePackage(anchor,'@deepseek-ai/'+id)
  const [{Context},{SkillRegistry},{createScope}] = await Promise.all([load('cordis'),load('dsh-skill'),load('dsh-scope')])
  const ctx = new Context(); t.after(async()=>{ await ctx.fiber.dispose() })
  const owner = {providerName:'dsh-cua'}
  ctx.provide('computerUse', owner); ctx.provide('profileContext', {installAnchor:anchor})
  await ctx.plugin(SkillRegistry).await()
  const file = path.resolve(path.dirname(getAnchorRequire(anchor).resolve('@deepseek-ai/dsh-cua')), '../assets/computer-use.md')
  const content = fs.readFileSync(file,'utf8').trimEnd()
  const svc = ctx.skills, space = {allowedSkills:[]}
  const guard = installSkillsGuard({ctx,getSpaceRecord:()=>space}); t.after(()=>guard.dispose())
  const bad = svc.register({...official,content:'other'})
  assert.deepEqual(await svc.list(),[]); assert.equal(await svc.get(name), undefined); bad()
  const off = svc.register({...official,content})
  svc.register({name:'private',description:'private',source:'runtime',content:'private'})
  assert.equal(guard.allows(name),true)
  assert.equal((await ctx.skills.get(name)).content, content)
  assert.deepEqual((await discoverSkills(ctx)).map(x=>x.name),[name])
  assert.deepEqual((await discoverSkills(ctx,[],{unfiltered:true})).map(x=>x.name),[name,'private'])
  assert.equal(await svc.get('private'),undefined)
  const agent = {}, scope = createScope(ctx, agent)
  await scope.ctx.fiber.await()
  scope.ctx.get('skills').register({...official,content:'forged scoped body'})
  assert.equal(await svc.get(name,{scope:agent}),undefined)
  assert.deepEqual(await discoverSkills(ctx,[],{scope:agent}),[])
  await scope.dispose()
  owner.providerName = undefined; assert.deepEqual(await svc.list(),[]); owner.providerName = 'dsh-cua'
  const shadow = svc.registerProvider(()=>({name:'filesystem',list:async()=>[{...fake,description:'shadow',rank:1,invocation:{modelInvocable:true,userInvocable:true}}],get:()=>assert.fail('shadow load')}))
  assert.equal(await svc.get(name),undefined); assert.deepEqual(await svc.list(),[]); shadow()
  assert.equal((await svc.get(name)).content,content)
  space.allowedSkills = [deny]; assert.deepEqual(await svc.list(),[])
  space.allowedSkills = []; off(); assert.equal(await svc.get(name),undefined); assert.equal(guard.allows(name),false)
  guard.dispose(); assert.deepEqual((await svc.list()).map(s=>s.name),['private'])
})
