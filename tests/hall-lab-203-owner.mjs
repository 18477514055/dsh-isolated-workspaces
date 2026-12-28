import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { initProject } from '../lib/lab-project.js'
import { startOwned, connectOwned } from '../lib/lab-owner.js'

function fixture(t) {
  const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lab203-'))
  const labs = []
  t.after(async () => {
    for (const lab of labs) await (await current(lab))?.stop()
    safeRemoveDir(home)
  })
  return (kind = 'kernel', lifecycle = 'resident') => {
    const id = `lab-${String(labs.length + 1).padStart(16, '0')}`
    const dir = path.join(home, id), project = path.join(dir, 'work', 'project')
    fs.mkdirSync(project, { recursive: true, mode: 0o700 })
    if (kind === 'kernel') initProject(project)
    const lab = { dir, meta: { id, kind, lifecycle }, project, home, status: path.join(dir, 'runtime.json') }
    labs.push(lab)
    return lab
  }
}

async function current(lab, waitForStop = false) {
  for (let n = 0; n < 100; ++n) {
    try {
      const slot = await connectOwned(lab)
      if (!slot || !waitForStop) return slot
    } catch (e) { if (!['LAB_OWNER_STOPPING','LAB_OWNER_UNCERTAIN'].includes(e.code)) throw e }
    await delay(60)
  }
  throw Error('owner failed to settle')
}

// A separate short-lived controller, not a second object in this test runner.
async function control(lab, action, cli = true) {
  const mod = new URL('../lib/lab-owner.js', import.meta.url).href
  const env = { HOME: lab.home, USERPROFILE: lab.home, DSH_HOME: lab.home, DSH_LAB_CANARY: 'must-not-inherit',
    TMPDIR: os.tmpdir(), TEMP: os.tmpdir(), TMP: os.tmpdir(), ELECTRON_RUN_AS_NODE: '1' }
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot
  const code = `import {startOwned,connectOwned} from ${JSON.stringify(mod)}
    const [opts, action] = JSON.parse(process.argv[1])
    const s = await (action === 'start' ? startOwned : connectOwned)(opts)
    const result = action === 'stop' ? await s.stop() : action === 'verify' ? await s.kernel.verify() : null
    console.log(JSON.stringify({ pid:s.pid, instanceId:s.instanceId, manager:process.pid, result }))`
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code,
    JSON.stringify([{ dir: lab.dir, meta: lab.meta, cli }, action])], { env, cwd: lab.home, timeout: 25000, windowsHide: true })
  assert.equal(stderr, '')
  return JSON.parse(stdout)
}

test('two controller processes: independent instances, same boot, scoped stop, and stale handle', async t => {
  const make = fixture(t), a = make('kernel','follow-dsh'), b = make('blank')
  assert.equal(await connectOwned(a), null)
  const first = await control(a, 'start')
  assert.notEqual(first.manager, first.pid)
  const local = await startOwned(a)
  assert.equal(local.instanceId, first.instanceId)
  assert.equal(local.pid, first.pid)
  assert.notEqual(local.pid, process.pid)
  assert.equal((await local.kernel.runTask({ prompt: 'hello' })).ok, true)
  const second = await control(a, 'verify')
  assert.equal(second.result.passed, true)
  assert.equal(second.instanceId, first.instanceId)
  const other = await startOwned(b)
  assert.notEqual(other.pid, first.pid)
  assert.equal((await other.kernel.getBootManifest()).assembled, false)
  await control(a, 'stop')
  assert.equal(await connectOwned(a), null)
  assert.equal((await connectOwned(b)).pid, other.pid)
  assert.equal((await other.kernel.verify()).passed, false)
  await other.stop()
  const next = await startOwned(a)
  assert.notEqual(next.instanceId, local.instanceId)
  await local.stop().catch(e => assert.equal(e.code, 'LAB_OWNER_UNCERTAIN'))
  assert.equal((await next.kernel.verify()).passed, true)
})

test('missing public view reconnects; forged live PID or conflicting identity cannot authorize stop', async t => {
  const lab = fixture(t)('blank')
  const original = await startOwned(lab)
  const row = JSON.parse(fs.readFileSync(lab.status, 'utf8'))
  assert.equal(row.phase, 'running')
  assert.equal(row.pid, original.pid)
  assert.equal(row.labId, lab.meta.id)
  assert.doesNotMatch(JSON.stringify(row), /cookie|secret|token|password/i)
  fs.unlinkSync(lab.status)
  assert.equal((await connectOwned(lab)).instanceId, original.instanceId)
  fs.unlinkSync(path.join(lab.dir, '.workspace-runtime', 'owner.json'))
  assert.equal((await connectOwned(lab)).instanceId, original.instanceId)
  fs.writeFileSync(path.join(lab.dir, '.workspace-runtime', 'owner.json'), JSON.stringify(row))
  fs.writeFileSync(lab.status, JSON.stringify({ ...row, pid: process.pid }))
  try {
    await assert.rejects(connectOwned(lab), { code: 'LAB_OWNER_UNCERTAIN' })
    await assert.rejects(startOwned(lab), { code: 'LAB_OWNER_UNCERTAIN' })
  } finally { fs.writeFileSync(lab.status, JSON.stringify(row)) }
  await original.stop()
  fs.writeFileSync(lab.status, JSON.stringify({ pid: process.pid, labId: row.labId, kind: 'blank' }))
  try { await assert.rejects(connectOwned(lab), { code: 'LAB_OWNER_UNCERTAIN' }) }
  finally { fs.unlinkSync(lab.status) }
})

test('failed boot is not running; private environment, resident and automatic shutdown', async t => {
  const make = fixture(t), lab = make('blank')
  const config = path.join(lab.project, 'lab-kernel.json')
  fs.writeFileSync(config, '{')
  await assert.rejects(startOwned(lab), { code: /^LAB_/ })
  assert.equal(await current(lab), null)
  fs.writeFileSync(config, JSON.stringify({ schema: 1, entry: './lab-entry.mjs' }))
  fs.writeFileSync(path.join(lab.project, 'lab-entry.mjs'), `import path from 'node:path'
    export function createProject(){ return {buildOnly:true,verify:()=>({checks:[{name:'private',ok:
      !process.env.DSH_LAB_CANARY && !process.env.NODE_OPTIONS && process.cwd()===${JSON.stringify(path.join(lab.dir,'work'))} &&
      process.env.DSH_HOME===path.join(process.cwd(),'home') && process.env.HOME===path.join(process.cwd(),'user')}]})} }`)
  await control(lab, 'start', false)
  assert.equal((await (await connectOwned(lab)).kernel.verify()).passed, true)
  await (await connectOwned(lab)).stop()
  const follow = make('blank', 'follow-dsh')
  await control(follow, 'start', false)
  assert.equal(await current(follow, true), null)
  const idle = make('kernel', 'stop-on-idle')
  const slot = await startOwned(idle)
  assert.equal((await slot.kernel.runTask({ prompt: 'idle' })).ok, true)
  assert.equal(await current(idle, true), null)
})

test('invalid copied host fails before ready and never falls back to the main executable', async t => {
  const lab = fixture(t)('replica')
  await assert.rejects(startOwned(lab), { code: 'LAB_HOST_LAUNCH' })
  assert.equal(await current(lab), null)
})
