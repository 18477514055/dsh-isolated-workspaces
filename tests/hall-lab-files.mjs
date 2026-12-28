import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { labFiles } from '../lib/lab-files.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const profile = 'home/profiles/desktop', app = 'desktop/resources/app'
const settings = `${profile}/cordis.patch.yml`, code = `${app}/dsh/tools/fixture.js`
const hash = text => createHash('sha256').update(text).digest('hex')
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lab-files-'))
  t.after(() => safeRemoveDir(root))
  const dir = path.join(root, 'lab'), external = path.join(root, 'outside')
  const file = rel => path.join(dir, 'work', rel)
  for (const target of [external, file(app), file(profile), file('project')]) fs.mkdirSync(target, { recursive: true })
  const put = (rel, text) => { fs.mkdirSync(path.dirname(file(rel)), { recursive: true }); fs.writeFileSync(file(rel), text) }
  const get = rel => fs.readFileSync(file(rel), 'utf8')
  const run = (action, args = {}) => labFiles({ dir, args: { action, ...args } })
  const archive = id => path.join(dir, 'snapshots', `${id}.pack`)
  const restore = snapshotId => run('restore', { snapshotId, confirmed: true })
  return { dir, external, put, get, file, run, archive, restore }
}
function denied(result, reason) {
  assert.equal(result.ok, false)
  if (reason) assert.equal(result.code, `LAB_FILE_${reason}`)
  assert.deepEqual(Object.keys(result).sort(), ['code', 'error', 'ok'])
  assert.doesNotMatch(JSON.stringify(result), /lab-files-|outside|do-not-echo|private-marker/)
}

test('lab files: bounded listing and exact hashes for create, update, remove', async t => {
  const { run, put, get, file } = fixture(t)
  assert.deepEqual((await run('files')).entries.map(e => e.path), [app, profile, 'project'])
  const name = `${profile}/node_modules/dsh-isolated-workspaces/lib/hall/settings.js`
  const text = '\ufeffexport const label="初始"\r\n'
  const create = { path: name, text, expectedHash: 'missing' }
  assert.deepEqual(await run('write', create), { ok: true, path: name, hash: hash(text), bytes: Buffer.byteLength(text) })
  const old = await run('read', { path: name })
  assert.equal(old.text, text); assert.equal(old.hash, hash(text))
  denied(await run('write', create), 'CONFLICT')
  denied(await run('write', { path: name, text: '' }), 'CONFLICT')
  const changed = await run('write', { path: name, text: '', expectedHash: old.hash })
  assert.equal(changed.hash, hash('')); assert.equal(get(name), '')
  denied(await run('remove', { path: name, expectedHash: changed.hash }), 'CONFIRM')
  denied(await run('remove', { path: name, expectedHash: old.hash, confirmed: true }), 'CONFLICT')
  assert.deepEqual(await run('remove', { path: name, expectedHash: changed.hash, confirmed: true }), { ok: true, path: name, bytes: 0, hash: 'missing' })
  assert.equal(fs.existsSync(file(name)), false)
  for (let i = 0; i < 202; i++) put(`project/${i}.txt`, 'x')
  const page = await run('files', { path: 'project' })
  assert.equal(page.entries.length, 200); assert.equal(page.nextOffset, 200)
  const last = await run('files', { path: 'project', offset: page.nextOffset })
  assert.equal(last.entries.length, 2); assert.equal(last.nextOffset, undefined)
  denied(await run('files', { path: 'project', offset: -1 }), 'LIMIT')
})

test('lab files: no traversal, aliases, sensitive state, invalid UTF-8 or oversized document', async t => {
  const { run, put, get, file, archive } = fixture(t)
  for (const rel of ['../meta.json', 'project/../outside/a.txt', '/project/a.txt', 'project//a.txt',
    'project/./a.js', 'project\\a.txt', 'project/a.txt:stream.txt', 'project/CON.txt', 'project/dir. /a.js',
    'project/PROFIL~1/a.txt', 'project/.git/config.json', 'project/.env.local', 'project/.ssh/a.txt',
    'project/sessions/item.json', 'project/credentials.json', 'project/my-api-key.txt', 'project/data.sqlite.json', `${profile}/storages/a.json`,
    `${profile}/unlisted.json`, 'home/settings.yaml', 'desktop/resources/runtime/file.js', 'primary/fixture.js']) {
    denied(await run('read', { path: rel }), 'PATH')
    denied(await run('write', { path: rel, text: 'x', expectedHash: 'missing' }), 'PATH')
  }
  put('project/empty.txt', '')
  put('project/a.txt', Buffer.from([0xff])); put('project/b.txt', 'a\0b')
  put('project/c.txt', 'x'.repeat(1024 * 1024 + 1))
  put('project/sessions/secret.json', 'do-not-echo'); put(`${profile}/credentials.json`, 'do-not-echo')
  const secret = 'config:\n  apiKey: "private-marker"\n'
  put(settings, secret)
  for (const rel of [settings, 'project/a.txt', 'project/b.txt']) denied(await run('read', { path: rel }), 'TEXT')
  denied(await run('write', { path: settings, text: 'replace', expectedHash: hash(secret) }), 'TEXT')
  denied(await run('remove', { path: settings, expectedHash: hash(secret), confirmed: true }), 'TEXT')
  assert.equal(get(settings), secret)
  denied(await run('write', { path: code, text: secret, expectedHash: 'missing' }), 'TEXT')
  denied(await run('write', { path: code, text: 'accessToken: |\n  private-marker', expectedHash: 'missing' }), 'TEXT')
  denied(await run('read', { path: 'project/c.txt' }), 'LIMIT')
  denied(await run('write', { path: code, text: '汉'.repeat(350000), expectedHash: 'missing' }), 'LIMIT')
  assert.equal(fs.existsSync(file(code)), false)
  const snap = await run('snapshot')
  assert.equal(snap.files, 1); assert.ok(snap.skipped >= 6)
  assert.doesNotMatch(fs.readFileSync(archive(snap.snapshotId), 'utf8'), /do-not-echo|private-marker|credentials\.json|sessions/)
})

test('desktop bundle: paged read and unique edit over 1 MiB with rollback', async t=>{
  const {run,put,get,restore}=fixture(t)
  const body='const token = parser.next();\n'+'a'.repeat(1100000)+'\n// end'
  put(code,body)
  const before=await run('read',{path:code,limit:9})
  assert.equal(before.nextOffset,9);assert.equal(before.hash,hash(body))
  const snap=await run('snapshot')
  const update={path:code,expectedHash:before.hash,find:'// end',text:'// replacement'}
  denied(await run('edit',{...update,find:'aa'}),'CONFLICT')
  assert.ok((await run('edit',update)).ok)
  denied(await run('edit',update),'CONFLICT')
  assert.ok(get(code).endsWith('// replacement'))
  assert.equal((await restore(snap.snapshotId)).restored,1)
  assert.equal(hash(get(code)),hash(body))
})

test('lab files: snapshot restores changed/deleted sources, removes additions and preserves excluded data', async t => {
  const { run, put, get, file, restore, archive } = fixture(t)
  const preset = `${profile}/.agent-presets/一.md`
  put(settings, 'enabled: true'); put(code, 'export default 1'); put(preset, 'one'); put('project/empty.txt', '')
  put('project/hidden.json', '{"password":"private-marker"}')
  const snap = await run('snapshot')
  assert.equal(snap.ok, true); assert.match(snap.snapshotId, /^snap-[a-f0-9]{16}$/); assert.equal(snap.files, 4)
  put(settings, 'enabled: false'); fs.unlinkSync(file(code)); put('project/added.txt', 'only after snapshot')
  put('project/hidden.json', '{}'); put('project/storages/item.json', 'user state')
  denied(await run('restore', { snapshotId: snap.snapshotId }), 'CONFIRM')
  denied(await restore('../outside'), 'SNAPSHOT')
  assert.equal(get(settings), 'enabled: false')
  const result = await restore(snap.snapshotId)
  assert.equal(result.restored, 2); assert.equal(result.removed, 1)
  assert.equal(get(settings), 'enabled: true'); assert.equal(get(code), 'export default 1'); assert.equal(get(preset), 'one')
  assert.equal(get('project/empty.txt'), ''); assert.equal(get('project/hidden.json'), '{}')
  assert.equal(get('project/storages/item.json'), 'user state'); assert.ok(!fs.existsSync(file('project/added.txt')))
  const undo = fs.readFileSync(archive(result.backupId), 'utf8')
  assert.match(undo, /enabled: false/); assert.match(undo, /only after snapshot/); assert.doesNotMatch(undo, /user state/)
  const again = await restore(snap.snapshotId)
  assert.equal(again.restored, 0); assert.equal(again.removed, 0); assert.equal(again.backupId, undefined)
})

test('lab files: detect newly protected destination and corrupted payload/index before modifying anything', async t => {
  const { run, put, get, restore, archive } = fixture(t)
  put(code, 'v1'); put(settings, 'x: true')
  const snap = await run('snapshot'), src = archive(snap.snapshotId), bytes = fs.readFileSync(src)
  put(code, 'v2'); put(settings, 'password: private-marker')
  denied(await restore(snap.snapshotId), 'TEXT'); assert.equal(get(code), 'v2')
  put(settings, 'x: false')
  for (const i of [0, bytes.length - 5, bytes.length - 1]) {
    const damaged = Buffer.from(bytes); damaged[i] ^= 1; fs.writeFileSync(src, damaged)
    denied(await restore(snap.snapshotId), 'SNAPSHOT'); assert.equal(get(code), 'v2'); assert.equal(get(settings), 'x: false')
  }
})

test('lab files: refuse directory junctions, hard links and redirected snapshot store', async t => {
  const { dir, run, put, get, file, external, restore, archive } = fixture(t)
  const outside = path.join(external, 'a.txt'), linked = 'project/linked/a.txt'
  fs.writeFileSync(outside, 'outside'); put(code, 'v1'); put(linked, 'v1')
  const snap = await run('snapshot')
  put(code, 'v2'); fs.unlinkSync(file(linked)); fs.rmdirSync(file('project/linked'))
  const link = (src, target) => fs.symlinkSync(src, target, process.platform === 'win32' ? 'junction' : 'dir')
  link(external, file('project/linked'))
  denied(await run('read', { path: linked }), 'UNSAFE')
  denied(await run('write', { path: linked, text: 'edited', expectedHash: hash('outside') }), 'UNSAFE')
  denied(await run('snapshot'), 'UNSAFE'); denied(await restore(snap.snapshotId), 'UNSAFE')
  assert.equal(get(code), 'v2'); safeRemoveDir(file('project/linked'))
  fs.linkSync(outside, file('project/hard.txt'))
  denied(await run('read', { path: 'project/hard.txt' }), 'UNSAFE')
  denied(await run('remove', { path: 'project/hard.txt', expectedHash: hash('outside'), confirmed: true }), 'UNSAFE')
  denied(await run('snapshot'), 'UNSAFE'); denied(await restore(snap.snapshotId), 'UNSAFE')
  fs.unlinkSync(file('project/hard.txt')); fs.linkSync(archive(snap.snapshotId), file('project/copy.txt'))
  denied(await restore(snap.snapshotId), 'UNSAFE'); fs.unlinkSync(file('project/copy.txt'))
  fs.renameSync(path.join(dir, 'snapshots'), path.join(dir, 'saved')); link(external, path.join(dir, 'snapshots'))
  denied(await run('snapshot'), 'UNSAFE'); denied(await restore(snap.snapshotId), 'UNSAFE')
  assert.deepEqual(fs.readdirSync(external), ['a.txt']); assert.equal(fs.readFileSync(outside, 'utf8'), 'outside')
})

test('lab files: failed second publication reverses first change and preserves prior bytes', async t => {
  const { run, put, get, file, restore } = fixture(t)
  put(code, 'first'); put(settings, 'second')
  const snap = await run('snapshot')
  put(code, 'before A'); put(settings, 'before B')
  const rename = fs.renameSync
  let publications = 0
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if ([file(code), file(settings)].includes(to) && ++publications === 2) throw Error('do-not-echo')
    return rename(from, to)
  })
  try { denied(await restore(snap.snapshotId), 'IO') } finally { mock.mock.restore() }
  assert.equal(publications, 3); assert.equal(get(code), 'before A'); assert.equal(get(settings), 'before B')
  assert.deepEqual(fs.readdirSync(file(profile)), ['cordis.patch.yml'])
})
