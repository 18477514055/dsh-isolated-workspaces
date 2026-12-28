import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createLabManager, isLabUI } from '../lib/lab.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const human = { sourceId: 'main', human: true }
const owner = { sourceId: 'ws-test', sessionId: 'test-session', human: false }
const otherSpace = { sourceId: 'ws-other-mgr', sessionId: 'other-session', human: false }
const id = 'lab-0123456789abcdef'

function fixture(t) {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'manager-lab-'))
  const dir = path.join(mainHome, 'plugin-data/dsh-isolated-workspaces/labs', id)
  const record = { id: owner.sourceId, instancePolicy: { outbound: 'manage' } }
  const record2 = { id: otherSpace.sourceId, instancePolicy: { outbound: 'manage' } }
  const meta = {
    format: 1, id, name: 'Fixture', target: 'clean', snapshots: [], plugins: [], edits: 0,
    createdAt: new Date().toISOString(), lastRun: { passed: true, checks: [] },
  }
  fs.mkdirSync(path.join(dir, 'work/project'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta))
  const make = () => createLabManager({
    mainHome,
    registry: { get: key => (key === record.id ? record : (key === record2.id ? record2 : null)) },
  })
  const m = make()
  t.after(async () => { await m.dispose(); safeRemoveDir(mainHome) })
  return { m, dir, record, record2, make, run: (action, a = {}, actor = owner) => m.run({ id, action, ...a }, actor) }
}

test('lab manager (Q24/Q75/Q76): space-level management access, labsEnabled tightening, human list, no browser code mutations', async t => {
  const { run, record } = fixture(t)
  assert.equal((await run('list')).labs.length, 1)
  assert.equal((await run('list', {}, human)).labs.length, 1)
  // Q24/Q75: Another session in the same managing space can view and hand off the lab (no single-chat lock!)
  assert.equal((await run('list', {}, { ...owner, sessionId: 'other-chat-in-same-space' })).labs.length, 1)
  assert.equal((await run('list', {}, { ...owner, human: true })).code, 'LAB_DENIED')
  assert.equal((await run('create', { target: 'ws-other' })).code, 'LAB_DENIED')
  // Q76: Manage tier can individually tighten labsEnabled: false
  record.instancePolicy.labsEnabled = false
  assert.equal((await run('list')).code, 'LAB_DENIED')
  record.instancePolicy.labsEnabled = true
  record.instancePolicy.outbound = 'collab'
  assert.equal((await run('list')).code, 'LAB_DENIED')
  for (const action of ['session', 'write', 'remove', 'open', 'read', 'files']) assert.equal(isLabUI({ action }), false)
})

test('lab manager (Q30/Q70): per-lab exclusive write lock prevents dual writes while allowing reads, plus snapshot/restore/archive', async t => {
  const { run, make, dir } = fixture(t)
  const other = make()
  t.after(() => other.dispose())
  const file = 'project/fixture.txt'

  // Space 1 acquires exclusive write lock on lab; Space 2 can still read/inspect, but cannot concurrently write!
  const locked = await run('lock', { lockAction: 'acquire' }, owner)
  assert.equal(locked.ok, true)
  const readByOther = await other.run({ id, action: 'inspect' }, otherSpace)
  assert.equal(readByOther.ok, true)
  const writeByOther = await other.run({ id, action: 'write', path: file, expectedHash: 'missing', text: 'conflict' }, otherSpace)
  assert.equal(writeByOther.code, 'LAB_WRITE_LOCKED')
  // Release lock -> Space 2 can now write cleanly
  assert.equal((await run('lock', { lockAction: 'release' }, owner)).ok, true)

  const snap = await run('snapshot')
  assert.ok(snap.ok && snap.lab.lastRun.passed)
  const changed = await run('write', { path: file, expectedHash: 'missing', text: 'one' })
  assert.equal(changed.lab.lastRun, null)
  assert.equal((await run('restore', { snapshotId: snap.snapshotId })).code, 'LAB_CONFIRM')
  assert.equal((await run('restore', { snapshotId: 'snap-' + '0'.repeat(16), confirmed: true })).code, 'LAB_UNKNOWN_SNAPSHOT')
  assert.equal((await run('restore', { snapshotId: snap.snapshotId, confirmed: true })).removed, 1)
  assert.equal((await run('read', { path: file })).code, 'LAB_FILE_MISSING')
  assert.equal((await run('archive')).code, 'LAB_CONFIRM')
  assert.ok((await run('archive', { confirmed: true })).archived)
  assert.equal((await run('list')).labs.length, 0)
  assert.ok(fs.existsSync(path.join(dir, 'meta.json')))
})

test('lab manager: refuse substituted metadata and unsafe ids without exposing paths', async t => {
  const { dir, run } = fixture(t)
  assert.equal((await run('start', { id: '../bad' })).code, 'LAB_INVALID')
  fs.linkSync(path.join(dir, 'meta.json'), path.join(dir, 'copy'))
  const r = await run('start')
  assert.equal(r.code, 'LAB_METADATA')
  assert.ok(!JSON.stringify(r).includes(dir))
})
