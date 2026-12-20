import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { installSkillsGuard } from '../lib/skills-guard.js'
import { allowsSkillName } from '../lib/hall/skill-names.js'
import { syncSpaceSkillsDirectory } from '../lib/workspace-skill.js'

const folder = 'chinese-longnovel-skill', name = 'my-novel'
const body = id => `---\r\nname: "${id}" # published name\r\ndescription: sample\r\n---\r\n# Instructions\r\n`
function fixture(t, isolationMode = 'normal') {
  const root = fs.mkdtempSync(fileURLToPath(new URL('./.skills-', import.meta.url)))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const mainHome = path.join(root, 'main'), spaceHome = path.join(root, 'space')
  const source = path.join(mainHome, 'skills', folder), dir = path.join(spaceHome, 'skills', folder)
  fs.mkdirSync(source, { recursive: true })
  fs.writeFileSync(path.join(source, 'SKILL.md'), body(name))
  const space = { id: 'test', isolationMode, allowedSkills: [folder] }
  const sync = syncSpaceSkillsDirectory({ mainHome, spaceHome, space })
  assert.ok(sync.synced.includes(folder))
  assert.equal(fs.lstatSync(dir).isSymbolicLink(), isolationMode === 'normal')
  const file = path.join(dir, 'SKILL.md')
  const entry = { name, source: 'user-dsh', provider: 'filesystem', path: fs.realpathSync.native(file),
    resourceBase: { kind: 'directory', path: dir }, invocation: { modelInvocable: true, userInvocable: false } }
  const install = svc => {
    const guard = installSkillsGuard({ mainHome, spaceHome, ctx: { get: () => svc }, getSpaceRecord: () => space })
    t.after(() => guard.dispose())
    return guard
  }
  return { mainHome, spaceHome, source, dir, file, space, entry, install }
}

for (const mode of ['normal', 'isolated']) test(`${mode}: async catalog and get use the mounted declaration`, async t => {
  const { space, source, file, entry, install, mainHome, spaceHome } = fixture(t, mode)
  if (mode === 'isolated') fs.writeFileSync(path.join(source, 'SKILL.md'), body('other-name'))
  const lookup = { scope: Symbol('scope') }
  const service = {
    async snapshot(opts) { assert.equal(opts, lookup); return { complete: false, skills: [entry, { name: 'blocked' }] } },
    async list(opts) { return (await this.snapshot(opts)).skills },
    async get(id, opts) {
      assert.equal(opts, lookup); assert.equal(id, name)
      return { ...entry, content: fs.readFileSync(file, 'utf8') }
    },
  }
  const guard = install(service)
  assert.deepEqual(await service.snapshot(lookup), { complete: false, skills: [entry] })
  assert.deepEqual(await service.list(lookup), [entry])
  assert.equal(guard.allows(name), true)
  assert.equal(allowsSkillName({ name, mainHome, spaceHome, allowedSkills: space.allowedSkills }), true)
  assert.equal(guard.allows('other-name'), false)
  assert.equal((await service.get(name, lookup)).content, body(name))
  assert.equal(await service.get('blocked', lookup), undefined)
  fs.writeFileSync(file, body('new-name'))
  assert.equal(guard.allows(name), false)
  assert.equal(guard.allows('new-name'), true)
  assert.deepEqual(await service.list(lookup), [])
  space.allowedSkills = []
  assert.equal(guard.allows('new-name'), false)
  guard.dispose()
  assert.equal((await service.list(lookup)).length, 2)
})

test('a higher-ranked or unproven namesake cannot inherit directory permission', async t => {
  const { entry, dir, install } = fixture(t)
  let winner, loads = 0
  const service = { list: () => [winner], snapshot: () => new Map([[name, winner]]),
    get: () => { loads++; return winner } }
  install(service)
  for (winner of [ { name }, { ...entry, source: 'project-dsh' }, { ...entry, provider: 'custom' },
    { ...entry, path: path.join(dir + '-other', 'SKILL.md') },
    { ...entry, resourceBase: { kind: 'directory', path: dir, host: 'remote' } },
    { ...entry, resourceBase: { kind: 'directory', path: dir + '-other' } } ]) {
    assert.deepEqual(service.list(), [])
    assert.equal(service.snapshot().size, 0)
    assert.equal(await service.get(name), undefined)
  }
  assert.equal(loads, 0)
  winner = { name: folder, source: 'project-dsh' }
  assert.deepEqual(service.list(), [])
  assert.equal(service.get(folder), undefined)
  assert.equal(loads, 0)
  winner = entry
  assert.equal(service.snapshot().get(name), entry)
  assert.equal(service.get(name), entry)
})

test('recheck the loaded definition and live policy even after a valid listing', async t => {
  const { space, entry, install } = fixture(t)
  let result = { ...entry, source: 'project-agents' }
  let revokeDuringGet = false
  const service = { list: async () => [entry], get: async () => {
    if (revokeDuringGet) space.allowedSkills = []
    return result
  } }
  install(service)
  assert.equal(await service.get(name), undefined)
  result = { ...entry, name: 'blocked' }
  assert.equal(await service.get(name), undefined)
  result = entry
  revokeDuringGet = true
  assert.equal(await service.get(name), undefined)
  revokeDuringGet = false
  space.allowedSkills = ['*']
  assert.equal(await service.get(name), entry)
})

test('ignore invalid or body-only names and a retargeted junction', t => {
  const { dir, file, entry, install, spaceHome } = fixture(t)
  const service = { list: () => [entry], get: () => entry }
  const guard = install(service)
  for (const text of ['# title\nname: my-novel', '---\ndescription: sample\n---\nname: my-novel',
    '---\nname: my-novel\nname: duplicate\n---', body('../other'), body('*')]) {
    fs.writeFileSync(file, text)
    assert.equal(guard.allows(name), false)
    assert.deepEqual(service.list(), [])
  }
  const other = path.join(spaceHome, 'other')
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(other, 'SKILL.md'), body(name))
  fs.unlinkSync(dir)
  fs.symlinkSync(other, dir, 'junction')
  assert.equal(guard.allows(name), false)
})

test('legacy synchronous allow-list, local directory and mandatory guide remain usable', t => {
  const { spaceHome, space, install, source } = fixture(t)
  const local = path.join(spaceHome, '.agents', 'skills')
  fs.mkdirSync(path.join(local, 'mine'), { recursive: true })
  fs.symlinkSync(source, path.join(local, 'linked'), 'junction')
  space.allowedSkills = ['review']
  const service = { list: () => ['review', 'mine', 'linked', 'dsh-workspace-guide', 'other'], get: id => ({ name: id }) }
  install(service)
  assert.deepEqual(service.list(), ['review', 'mine', 'dsh-workspace-guide'])
  assert.equal(service.get('mine').name, 'mine')
  assert.equal(service.get('linked'), undefined)
  space.allowedSkills = []
  assert.deepEqual(service.list(), ['mine', 'dsh-workspace-guide'])
})
