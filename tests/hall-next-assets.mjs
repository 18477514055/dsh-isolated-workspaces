import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { materializeAsset } from '../lib/center-assets.js'
import { createResourceCenter } from '../lib/resource-center.js'
import { createCenterActions } from '../lib/center-actions.js'
import { privatePlugin } from '../lib/private-plugin.js'
import { safeRemoveDir, shortHash } from '../lib/fs-utils.js'

const sha256 = data => createHash('sha256').update(data).digest('hex')
const read = file => fs.readFileSync(file, 'utf8')
const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n')
}
const poolRow = (kind, name, extra = {}) => ({ id: `pool:${kind}:${encodeURIComponent(name)}`, kind, name, sourceId: 'pool', ...extra })

function fixture(t, ids = ['ws-one', 'ws-two']) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hall-next-assets-'))
  t.after(() => safeRemoveDir(root))
  const mainHome = path.join(root, 'main')
  const anchorDir = path.join(root, 'anchor')
  put(path.join(anchorDir, 'package.json'), '{}')
  const installAnchor = path.join(anchorDir, 'package.json')
  const desktop = path.join(mainHome, 'profiles', 'desktop')
  put(path.join(desktop, 'package.json'), { name: 'desktop', private: true, type: 'module', dependencies: {}, dsh: { profile: { bundles: [] } } })
  fs.mkdirSync(path.join(desktop, 'node_modules'), { recursive: true })
  const spaces = {}
  for (const id of ids) {
    const primaryDir = path.join(root, 'projects', id)
    fs.mkdirSync(primaryDir, { recursive: true })
    const record = { id, name: id, primaryDir, extraDirs: [], archived: false, plugins: [], sharedPluginData: [], allowedLocalTools: [] }
    spaces[id] = record
    const spaceHome = path.join(mainHome, 'workspaces', id)
    const profile = path.join(spaceHome, 'profiles', 'web')
    fs.mkdirSync(path.join(profile, 'node_modules'), { recursive: true })
    put(path.join(profile, 'package.json'), {
      name: `profile-${id}`, private: true, type: 'module',
      dependencies: { 'dsh-isolated-workspaces': 'link:../../../../demo-workspaces' },
      dsh: { profile: { bundles: ['dsh-isolated-workspaces'] } },
    })
    put(path.join(profile, 'manifest.json'), { spaceId: id, bundles: [], managedBundles: [] })
    put(path.join(spaceHome, 'workspace.json'), record)
  }
  const registry = { spaces, get: id => Object.hasOwn(spaces, id) ? spaces[id] : null, list: () => Object.values(spaces), load: () => ({ spaces }) }
  const spaceHome = id => path.join(mainHome, 'workspaces', id)
  const poolRoot = path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'resource-pool')
  const call = (row, targetId, action) => materializeAsset({ registry, mainHome, installAnchor, row, targetId, action })
  return { root, mainHome, installAnchor, desktop, spaces, registry, spaceHome, poolRoot, call }
}

const skillText = (name, body = 'Follow the demo.') => `---\nname: ${name}\ndescription: Pool demo skill\n---\n\n${body}\n`
const pluginFiles = (id = 'dsh-pool-demo') => ({
  'package.json': JSON.stringify({ name: id, type: 'module', version: '1.0.0', description: 'Pool demo plugin', main: 'lib/index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }),
  'cordis.patch.yml': `- insert:\n    - id: ${id}\n      name: ${id}\n`,
  'lib/index.js': `export function apply(ctx) { ctx.poolDemo = ${JSON.stringify(id)} }`,
})

test('skill: main snapshot survives source deletion; managed install, idempotent repeat and tamper-safe removal', async t => {
  const f = fixture(t)
  const name = 'pool-demo-skill'
  const src = path.join(f.mainHome, 'skills', name)
  put(path.join(src, 'SKILL.md'), skillText(name))
  put(path.join(src, 'references', 'note.txt'), 'reference content\n')
  const snap = await f.call({ kind: 'skill', name, sourceId: 'main' }, undefined, 'snapshot')
  assert.equal(snap.ok, true)
  assert.equal(snap.poolId, `pool:skill:${encodeURIComponent(name)}`)
  assert.match(snap.snapshotId, /^snap-/)
  assert.match(snap.digest, /^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(snap).includes(f.mainHome))
  assert.equal(fs.readdirSync(path.join(f.poolRoot, 'objects')).length, 1)

  safeRemoveDir(src)
  const inst = await f.call(poolRow('skill', name), 'ws-one', 'install')
  assert.equal(inst.ok, true)
  assert.equal(inst.alreadyInstalled, undefined)
  const dir = path.join(f.spaceHome('ws-one'), '.agents', 'skills', name)
  assert.equal(read(path.join(dir, 'SKILL.md')), skillText(name))
  assert.equal(read(path.join(dir, 'references', 'note.txt')), 'reference content\n')
  assert.ok(fs.existsSync(path.join(dir, '.dsh-workspace-skill-v1')))

  const again = await f.call(poolRow('skill', name), 'ws-one', 'install')
  assert.equal(again.alreadyInstalled, true)
  assert.equal(again.needsReload, false)

  fs.appendFileSync(path.join(dir, 'SKILL.md'), 'tampered')
  await assert.rejects(f.call(poolRow('skill', name), 'ws-one', 'remove'), /Unsafe|modified|异常|变化/)
  assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')))
  fs.writeFileSync(path.join(dir, 'SKILL.md'), skillText(name))
  const rem = await f.call(poolRow('skill', name), 'ws-one', 'remove')
  assert.equal(rem.removed, true)
  assert.ok(!fs.existsSync(dir))
  assert.ok(fs.existsSync(path.join(f.poolRoot, 'index.json')))
})

test('restore an older catalog release and install exactly its bytes after the source disappears', async t=>{
  const f=fixture(t), name='release-test',id='pool:skill:'+name, actor={id:'main',human:true,hall:true}
  const center=createResourceCenter(f), service=createCenterActions({...f,center})
  const src=path.join(f.mainHome,'skills',name,'SKILL.md')
  for(const v of ['first','second']) {
    put(src,skillText(name,v))
    const result=await service.run({action:'publish',id:'main:skill:'+name,confirmed:true},actor)
    assert.equal(result.ok,true,result.error)
  }
  safeRemoveDir(path.dirname(src))
  const old=center.internal.versions(id).archived[0]
  assert.ok(old?.archiveId)
  assert.equal(center.apply({action:'restoreVersion',id,archiveId:old.archiveId}).ok,true)
  const result=await service.run({action:'bind',id,targetId:'ws-one',mode:'independent',confirmed:true},actor)
  assert.equal(result.ok,true,result.error)
  assert.equal(read(path.join(f.spaceHome('ws-one'),'.agents','skills',name,'SKILL.md')),skillText(name,'first'))
  const entry=center.internal.getPoolEntry(id)
  const archived=path.join(f.poolRoot,'objects',sha256(id+'@'+entry.digest)+'.json')
  fs.unlinkSync(archived)
  const failed=await service.run({action:'bind',id,targetId:'ws-two',mode:'independent',confirmed:true},actor)
  assert.equal(failed.ok,false)
  assert.equal(fs.existsSync(path.join(f.spaceHome('ws-two'),'.agents','skills',name)),false)
})

test('skill: space-to-space copy is independent, and target junction is rejected', async t => {
  const f = fixture(t)
  const name = 'space-demo-skill'
  const src = path.join(f.spaceHome('ws-one'), '.agents', 'skills', name)
  put(path.join(src, 'SKILL.md'), skillText(name, 'Space one copy.'))
  const snap = await f.call({ kind: 'skill', name, sourceId: 'ws-one' }, undefined, 'snapshot')
  assert.equal(snap.sourceId, 'ws-one')
  const inst = await f.call(poolRow('skill', name), 'ws-two', 'install')
  assert.equal(inst.ok, true)
  const dst = path.join(f.spaceHome('ws-two'), '.agents', 'skills', name)
  assert.equal(read(path.join(dst, 'SKILL.md')), skillText(name, 'Space one copy.'))
  assert.ok(fs.existsSync(path.join(src, 'SKILL.md')))
  await f.call(poolRow('skill', name), 'ws-two', 'remove')
  assert.ok(!fs.existsSync(dst))
  assert.ok(fs.existsSync(path.join(src, 'SKILL.md')))

  const other = 'junction-skill'
  put(path.join(f.mainHome, 'skills', other, 'SKILL.md'), skillText(other))
  await f.call({ kind: 'skill', name: other, sourceId: 'main' }, undefined, 'snapshot')
  const outside = path.join(f.root, 'outside-agents')
  fs.mkdirSync(outside)
  safeRemoveDir(path.join(f.spaceHome('ws-two'), '.agents'))
  fs.mkdirSync(path.join(f.spaceHome('ws-two'), '.agents'), { recursive: true })
  fs.symlinkSync(outside, path.join(f.spaceHome('ws-two'), '.agents', 'skills'), 'junction')
  await assert.rejects(f.call(poolRow('skill', other), 'ws-two', 'install'), /Unsafe|链接|linked/)
  assert.deepEqual(fs.readdirSync(outside), [])

  const shadow = 'main-shadow-skill'
  put(path.join(f.mainHome, 'skills', shadow, 'SKILL.md'), skillText(shadow, 'Main copy stays.'))
  await f.call({ kind: 'skill', name: shadow, sourceId: 'main' }, undefined, 'snapshot')
  const shadowInstall = await f.call(poolRow('skill', shadow), 'ws-one', 'install')
  assert.equal(shadowInstall.ok, true)
  const shadowDir = path.join(f.spaceHome('ws-one'), '.agents', 'skills', shadow)
  assert.equal(read(path.join(shadowDir, 'SKILL.md')), skillText(shadow, 'Main copy stays.'))
  assert.ok(fs.existsSync(path.join(f.mainHome, 'skills', shadow, 'SKILL.md')))
  await f.call(poolRow('skill', shadow), 'ws-one', 'remove')
  assert.ok(!fs.existsSync(shadowDir))
  assert.ok(fs.existsSync(path.join(f.mainHome, 'skills', shadow, 'SKILL.md')))
})

test('tool: private marker is rebound to target space; main tool and tampered removal are handled', async t => {
  const f = fixture(t)
  const name = 'spacejs_pool_demo'
  const code = `export default {name:${JSON.stringify(name)},description:'demo',parameters:{type:'object',properties:{}},async execute(){return 'ok'}}`
  const marker = (spaceId, id, source) => `// dsh-private-tool-v1 ${shortHash(JSON.stringify([spaceId, id, source]), 64)}\n`
  const srcFile = path.join(f.spaceHome('ws-one'), 'private-tools', `${name}.mjs`)
  put(srcFile, marker('ws-one', name, code) + code)
  const snap = await f.call({ kind: 'tool', name, sourceId: 'ws-one' }, undefined, 'snapshot')
  assert.equal(snap.ok, true)
  assert.equal(snap.version, `sha256-${sha256(code).slice(0, 12)}`)
  safeRemoveDir(path.dirname(srcFile))

  const inst = await f.call(poolRow('tool', name), 'ws-two', 'install')
  assert.equal(inst.needsReload, true)
  const dstFile = path.join(f.spaceHome('ws-two'), 'private-tools', `${name}.mjs`)
  assert.equal(read(dstFile), marker('ws-two', name, code) + code)
  assert.equal((await f.call(poolRow('tool', name), 'ws-two', 'install')).alreadyInstalled, true)

  fs.appendFileSync(dstFile, '\n// edited')
  await assert.rejects(f.call(poolRow('tool', name), 'ws-two', 'remove'), /changed|归属异常|变化/)
  assert.ok(fs.existsSync(dstFile))
  fs.writeFileSync(dstFile, marker('ws-two', name, code) + code)
  const rem = await f.call(poolRow('tool', name), 'ws-two', 'remove')
  assert.equal(rem.removed, true)
  assert.ok(!fs.existsSync(dstFile))

  const mainName = 'spacejs_main_demo'
  const mainCode = `export default {name:${JSON.stringify(mainName)},description:'main',parameters:{type:'object',properties:{}},async execute(){return 1}}`
  put(path.join(f.mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'tools', `${mainName}.mjs`), mainCode)
  const mainSnap = await f.call({ kind: 'tool', name: mainName, sourceId: 'main' }, undefined, 'snapshot')
  assert.equal(mainSnap.ok, true)
  await f.call(poolRow('tool', mainName), 'ws-one', 'install')
  const targetFile = path.join(f.spaceHome('ws-one'), 'private-tools', `${mainName}.mjs`)
  assert.equal(read(targetFile), marker('ws-one', mainName, mainCode) + mainCode)
  await f.call(poolRow('tool', mainName), 'ws-one', 'remove')
  assert.ok(!fs.existsSync(targetFile))
})

test('plugin: space source round-trips through privatePlugin, independent target and tamper-safe removal', async t => {
  const f = fixture(t)
  const name = 'dsh-pool-demo'
  const policy = { mainHome: f.mainHome, spaceHome: f.spaceHome('ws-one'), spaceId: 'ws-one', primaryDir: f.spaces['ws-one'].primaryDir, extraDirs: [], getSpaceRecord: () => f.spaces['ws-one'], safeMode: false }
  await privatePlugin({ policy, config: { installAnchor: f.installAnchor } }, { kind: 'plugin', action: 'install', name, files: pluginFiles(name) })
  const snap = await f.call({ kind: 'plugin', name, sourceId: 'ws-one' }, undefined, 'snapshot')
  assert.equal(snap.ok, true)
  assert.equal(snap.version, '1.0.0')
  assert.equal(snap.description, 'Pool demo plugin')

  const inst = await f.call(poolRow('plugin', name), 'ws-two', 'install')
  assert.equal(inst.ok, true)
  assert.equal(inst.needsReload, true)
  const profile = path.join(f.spaceHome('ws-two'), 'profiles', 'web')
  const target = path.join(profile, 'private-plugins', name)
  const link = path.join(profile, 'node_modules', name)
  assert.equal(read(path.join(target, 'lib', 'index.js')), pluginFiles(name)['lib/index.js'])
  assert.ok(fs.lstatSync(link).isSymbolicLink())
  const pkg = JSON.parse(read(path.join(profile, 'package.json')))
  assert.match(pkg.dshPrivatePlugins[name], /^[a-f0-9]{64}$/)
  assert.ok(pkg.dsh.profile.bundles.includes(name))
  assert.equal((await f.call(poolRow('plugin', name), 'ws-two', 'install')).alreadyInstalled, true)
  assert.ok(fs.existsSync(path.join(f.spaceHome('ws-one'), 'profiles', 'web', 'private-plugins', name, 'package.json')))

  fs.appendFileSync(path.join(target, 'lib', 'index.js'), '\n// tampered')
  await assert.rejects(f.call(poolRow('plugin', name), 'ws-two', 'remove'), /插件|plugin|Invalid|changed/i)
  assert.ok(fs.existsSync(target))
  fs.writeFileSync(path.join(target, 'lib', 'index.js'), pluginFiles(name)['lib/index.js'])
  const rem = await f.call(poolRow('plugin', name), 'ws-two', 'remove')
  assert.equal(rem.removed, true)
  assert.ok(!fs.existsSync(target))
  assert.ok(!fs.lstatSync(link, { throwIfNoEntry: false }))
  assert.ok(fs.existsSync(path.join(f.spaceHome('ws-one'), 'profiles', 'web', 'private-plugins', name, 'package.json')))
})

test('plugin: main-sourced snapshot installs an independent copy even when main registers the same name', async t => {
  const f = fixture(t)
  const name = 'dsh-main-demo'
  const files = pluginFiles(name)
  const src = path.join(f.desktop, 'node_modules', name)
  for (const [rel, text] of Object.entries(files)) put(path.join(src, rel), text)
  const desktopPkg = JSON.parse(read(path.join(f.desktop, 'package.json')))
  desktopPkg.dependencies[name] = '1.0.0'
  desktopPkg.dsh.profile.bundles.push(name)
  put(path.join(f.desktop, 'package.json'), desktopPkg)

  const snap = await f.call({ kind: 'plugin', name, sourceId: 'main' }, undefined, 'snapshot')
  assert.equal(snap.ok, true)
  const inst = await f.call(poolRow('plugin', name), 'ws-two', 'install')
  assert.equal(inst.ok, true)
  const profile = path.join(f.spaceHome('ws-two'), 'profiles', 'web')
  const target = path.join(profile, 'private-plugins', name)
  assert.equal(read(path.join(target, 'package.json')), files['package.json'])
  assert.ok(fs.lstatSync(path.join(profile, 'node_modules', name)).isSymbolicLink())
  const pkg = JSON.parse(read(path.join(profile, 'package.json')))
  assert.ok(pkg.dshPrivatePlugins[name])
  const rem = await f.call(poolRow('plugin', name), 'ws-two', 'remove')
  assert.equal(rem.removed, true)
  assert.ok(!fs.existsSync(target))
  assert.ok(fs.existsSync(path.join(src, 'package.json')))
})

test('preset: file and directory snapshots install atomically; edits and extra files block removal', async t => {
  const f = fixture(t)
  const name = 'pool-demo-preset'
  put(path.join(f.mainHome, '.agent-presets', `${name}.yaml`), 'name: pool-demo\nprompt: hello\n')
  const snap = await f.call({ kind: 'preset', name, sourceId: 'main' }, undefined, 'snapshot')
  assert.equal(snap.ok, true)
  const inst = await f.call(poolRow('preset', name), 'ws-one', 'install')
  assert.equal(inst.ok, true)
  const dst = path.join(f.spaceHome('ws-one'), '.agent-presets', `${name}.yaml`)
  assert.equal(read(dst), 'name: pool-demo\nprompt: hello\n')
  assert.equal((await f.call(poolRow('preset', name), 'ws-one', 'install')).alreadyInstalled, true)
  fs.appendFileSync(dst, '# edited\n')
  await assert.rejects(f.call(poolRow('preset', name), 'ws-one', 'remove'), /changed|变化|未撤下/)
  assert.ok(fs.existsSync(dst))
  fs.writeFileSync(dst, 'name: pool-demo\nprompt: hello\n')
  const rem = await f.call(poolRow('preset', name), 'ws-one', 'remove')
  assert.equal(rem.removed, true)
  assert.ok(!fs.existsSync(dst))

  const dirName = 'team-preset'
  put(path.join(f.spaceHome('ws-one'), '.agent-presets', dirName, 'config.yaml'), 'name: team\n')
  put(path.join(f.spaceHome('ws-one'), '.agent-presets', dirName, 'nested', 'note.txt'), 'nested\n')
  await f.call({ kind: 'preset', name: dirName, sourceId: 'ws-one' }, undefined, 'snapshot')
  await f.call(poolRow('preset', dirName), 'ws-two', 'install')
  const targetDir = path.join(f.spaceHome('ws-two'), '.agent-presets', dirName)
  assert.equal(read(path.join(targetDir, 'config.yaml')), 'name: team\n')
  assert.equal(read(path.join(targetDir, 'nested', 'note.txt')), 'nested\n')
  put(path.join(targetDir, 'extra.txt'), 'extra\n')
  await assert.rejects(f.call(poolRow('preset', dirName), 'ws-two', 'remove'), /extra|额外|未撤下/)
  assert.ok(fs.existsSync(path.join(targetDir, 'config.yaml')))
  fs.unlinkSync(path.join(targetDir, 'extra.txt'))
  const dirRem = await f.call(poolRow('preset', dirName), 'ws-two', 'remove')
  assert.equal(dirRem.removed, true)
  assert.ok(!fs.existsSync(targetDir))
  assert.ok(fs.existsSync(path.join(f.spaceHome('ws-one'), '.agent-presets', dirName, 'config.yaml')))

  const aliasName = 'Alias Preset'
  put(path.join(f.mainHome, '.agent-presets', 'presets.json'), { presets: [{ id: 'custom-alias-1', name: aliasName }] })
  put(path.join(f.mainHome, '.agent-presets', 'custom-alias-1.yaml'), 'name: alias\n')
  await f.call({ kind: 'preset', name: aliasName, sourceId: 'main' }, undefined, 'snapshot')
  await f.call(poolRow('preset', aliasName), 'ws-one', 'install')
  const aliasFile = path.join(f.spaceHome('ws-one'), '.agent-presets', 'custom-alias-1.yaml')
  assert.equal(read(aliasFile), 'name: alias\n')
  await f.call(poolRow('preset', aliasName), 'ws-one', 'remove')
  assert.ok(!fs.existsSync(aliasFile))
})

test('preset: studio library entry copies into target library and removal checks changes', async t => {
  const f = fixture(t)
  const name = 'Studio Demo'
  const row = { name, base: 'standard', prompt: 'Be concise.', defaultMode: 'resident', groups: {}, tools: {}, pins: [], budget: 0, skills: null, keep: [], version: 1, at: 1 }
  put(path.join(f.spaceHome('ws-one'), 'studio', 'presets', 'library.json'), {
    schema: 1, revision: 1, entries: [{ id: 'wsx-11111111-1111-4111-8111-111111111111', versions: [row] }], proposals: [],
  })
  const snap = await f.call({ kind: 'preset', name, sourceId: 'ws-one' }, undefined, 'snapshot')
  assert.equal(snap.ok, true)
  const inst = await f.call(poolRow('preset', name), 'ws-two', 'install')
  assert.equal(inst.ok, true)
  const libFile = path.join(f.spaceHome('ws-two'), 'studio', 'presets', 'library.json')
  const lib = JSON.parse(read(libFile))
  assert.equal(lib.entries.length, 1)
  assert.match(lib.entries[0].id, /^wsx-[0-9a-f-]{36}$/)
  assert.equal(lib.entries[0].versions.at(-1).name, name)
  assert.equal(lib.entries[0].versions.at(-1).prompt, 'Be concise.')
  assert.equal((await f.call(poolRow('preset', name), 'ws-two', 'install')).alreadyInstalled, true)
  lib.entries[0].versions.at(-1).prompt = 'Changed.'
  put(libFile, lib)
  await assert.rejects(f.call(poolRow('preset', name), 'ws-two', 'remove'), /changed|变化|未撤下/)
  lib.entries[0].versions.at(-1).prompt = 'Be concise.'
  put(libFile, lib)
  const rem = await f.call(poolRow('preset', name), 'ws-two', 'remove')
  assert.equal(rem.removed, true)
  assert.equal(JSON.parse(read(libFile)).entries.length, 0)
})

test('reject unsafe links, hard links, secrets, dependencies, invalid names and pool tampering', async t => {
  const f = fixture(t)
  const outside = path.join(f.root, 'outside')
  put(path.join(outside, 'keep.txt'), 'keep')
  const secretSkill = 'secret-skill'
  put(path.join(f.mainHome, 'skills', secretSkill, 'SKILL.md'), skillText(secretSkill, 'password: "hunter2hunter2"'))
  await assert.rejects(f.call({ kind: 'skill', name: secretSkill, sourceId: 'main' }, undefined, 'snapshot'), /credential|凭据|private key/)

  const linkedSkill = 'linked-skill'
  put(path.join(f.mainHome, 'skills', linkedSkill, 'SKILL.md'), skillText(linkedSkill))
  fs.symlinkSync(outside, path.join(f.mainHome, 'skills', linkedSkill, 'references'), 'junction')
  await assert.rejects(f.call({ kind: 'skill', name: linkedSkill, sourceId: 'main' }, undefined, 'snapshot'), /Linked|链接|Unsafe|异常/)
  assert.equal(read(path.join(outside, 'keep.txt')), 'keep')

  const hardSkill = 'hard-skill'
  put(path.join(f.mainHome, 'skills', hardSkill, 'SKILL.md'), skillText(hardSkill))
  fs.linkSync(path.join(f.mainHome, 'skills', hardSkill, 'SKILL.md'), path.join(f.mainHome, 'skills', hardSkill, 'copy.md'))
  await assert.rejects(f.call({ kind: 'skill', name: hardSkill, sourceId: 'main' }, undefined, 'snapshot'), /hard|独立普通文件|异常|Invalid/)

  for (const bad of ['../escape', 'a--b', 'computer-use', 'CON']) {
    await assert.rejects(f.call({ kind: 'skill', name: bad, sourceId: 'main' }, undefined, 'snapshot'), /Invalid|reserved|无效|保留/)
  }

  const badTool = 'spacejs_bad'
  const badCode = `import './helper.js'\nexport default {name:${JSON.stringify(badTool)},async execute(){return 1}}`
  put(path.join(f.spaceHome('ws-one'), 'private-tools', `${badTool}.mjs`),
    `// dsh-private-tool-v1 ${shortHash(JSON.stringify(['ws-one', badTool, badCode]), 64)}\n${badCode}`)
  await assert.rejects(f.call({ kind: 'tool', name: badTool, sourceId: 'ws-one' }, undefined, 'snapshot'), /relative|相对导入/)

  const badPlugin = 'dsh-bad-demo'
  const badFiles = { ...pluginFiles(badPlugin), 'package.json': JSON.stringify({ ...JSON.parse(pluginFiles(badPlugin)['package.json']), name: badPlugin, dependencies: { x: '1' } }) }
  for (const [rel, text] of Object.entries(badFiles)) put(path.join(f.desktop, 'node_modules', badPlugin, rel), text)
  const desktopPkg = JSON.parse(read(path.join(f.desktop, 'package.json')))
  desktopPkg.dependencies[badPlugin] = '1.0.0'; desktopPkg.dsh.profile.bundles.push(badPlugin)
  put(path.join(f.desktop, 'package.json'), desktopPkg)
  await assert.rejects(f.call({ kind: 'plugin', name: badPlugin, sourceId: 'main' }, undefined, 'snapshot'), /dependencies|依赖|脚本/)
  const secretPlugin = 'dsh-secret-demo'
  const secretFiles = pluginFiles(secretPlugin)
  const syntheticKey = ['sk', 'abcdefghijklmnopqrstuvwxyz'].join('-')
  secretFiles['lib/index.js'] = `const key = '${syntheticKey}'\nexport function apply() {}`
  for (const [rel, text] of Object.entries(secretFiles)) put(path.join(f.desktop, 'node_modules', secretPlugin, rel), text)
  desktopPkg.dependencies[secretPlugin] = '1.0.0'; desktopPkg.dsh.profile.bundles.push(secretPlugin)
  put(path.join(f.desktop, 'package.json'), desktopPkg)
  await assert.rejects(f.call({ kind: 'plugin', name: secretPlugin, sourceId: 'main' }, undefined, 'snapshot'), /credential|凭据|private key/)

  const secretPreset = 'secret-preset'
  const syntheticPat = ['ghp', 'abcdefghijklmnopqrstuvwxyz123456'].join('_')
  put(path.join(f.mainHome, '.agent-presets', `${secretPreset}.yaml`), `token: "${syntheticPat}"\n`)
  await assert.rejects(f.call({ kind: 'preset', name: secretPreset, sourceId: 'main' }, undefined, 'snapshot'), /credential|凭据|private key/)
  await assert.rejects(f.call({ kind: 'preset', name: 'presets', sourceId: 'main' }, undefined, 'snapshot'), /Invalid|无效/)

  const good = 'tamper-skill'
  put(path.join(f.mainHome, 'skills', good, 'SKILL.md'), skillText(good))
  const snap = await f.call({ kind: 'skill', name: good, sourceId: 'main' }, undefined, 'snapshot')
  const objectFile = path.join(f.poolRoot, 'objects', `${sha256(snap.poolId)}.json`)
  const saved = read(objectFile)
  const parsed = JSON.parse(saved)
  parsed.files['SKILL.md'] = Buffer.from(skillText(good, 'Evil replacement.'), 'utf8').toString('base64')
  fs.writeFileSync(objectFile, JSON.stringify(parsed))
  await assert.rejects(f.call(poolRow('skill', good), 'ws-one', 'install'), /校验失败|verification|snapshot/)
  fs.writeFileSync(objectFile, saved)
  await assert.rejects(f.call(poolRow('skill', good), 'main', 'install'), /main|共享|independent/)
  await assert.rejects(f.call({ kind: 'skill', name: good, sourceId: 'pool' }, undefined, 'snapshot'), /Pool entries|池条目/)
})

test('reject snapshot source conflict and tampered pool directory links', async t => {
  const f = fixture(t)
  const name = 'source-conflict'
  put(path.join(f.mainHome, 'skills', name, 'SKILL.md'), skillText(name, 'Main copy.'))
  put(path.join(f.spaceHome('ws-one'), '.agents', 'skills', name, 'SKILL.md'), skillText(name, 'Space copy.'))
  await f.call({ kind: 'skill', name, sourceId: 'main' }, undefined, 'snapshot')
  await assert.rejects(f.call({ kind: 'skill', name, sourceId: 'ws-one' }, undefined, 'snapshot'), /another source|来源不同|未覆盖/)

  const other = 'dir-link-skill'
  put(path.join(f.mainHome, 'skills', other, 'SKILL.md'), skillText(other))
  const snap = await f.call({ kind: 'skill', name: other, sourceId: 'main' }, undefined, 'snapshot')
  const objects = path.join(f.poolRoot, 'objects')
  const realObjects = path.join(f.poolRoot, 'objects-real')
  fs.renameSync(objects, realObjects)
  const outside = path.join(f.root, 'outside-objects')
  put(path.join(outside, `${sha256(snap.poolId)}.json`), '{}')
  fs.symlinkSync(outside, objects, 'junction')
  await assert.rejects(f.call(poolRow('skill', other), 'ws-one', 'install'), /Unsafe|链接|linked|path|路径/)
  assert.equal(read(path.join(outside, `${sha256(snap.poolId)}.json`)), '{}')
})
