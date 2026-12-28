import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Worker } from 'node:worker_threads'
import { PassThrough } from 'node:stream'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createLabAuthStore, authStorePath, identifyFromChain, promptTerminalApproval, authorizeLabCall,
  authorizeCliRequest, consumeCliPermit, setGlobalLabSettings, getGlobalLabSettings } from '../lib/lab-auth.js'
import { runLabCli } from '../tools/lab-cli.mjs'

const first = 'lab-1111111111111111', second = 'lab-2222222222222222'
const cli = { pid: 11, ppid: 10, name: 'node.exe', exe: 'C:\\Node\\node.exe', born: 102, session: 1 }
const editor = { pid: 10, name: 'Editor.exe', exe: 'C:\\Editor\\Editor.exe', company: 'Demo', product: 'Editor',
  signer: 'CN=Example Publisher', sigStatus: 'Valid', born: 101, session: 1 }
const signed = identifyFromChain([cli, editor])
const unsigned = identifyFromChain([cli, { ...editor, sigStatus: 'NotSigned' }])
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'lab-auth-203-'))
  t.after(() => safeRemoveDir(dir))
  return dir
}

test('identity: only a contiguous signed host is remembered, never product metadata alone', () => {
  const shell = { ...editor, name: 'pwsh.exe', exe: 'C:\\Shell\\pwsh.exe', ppid: 9 }
  const newer = identifyFromChain([cli, shell, { ...editor, pid: 9, born: 100, exe: 'D:\\v2\\Editor.exe' }])
  assert.equal(signed.verified, true)
  assert.equal(newer.appId, signed.appId)
  assert.notEqual(identifyFromChain([cli, { ...editor, signer: 'CN=Someone Else' }]).appId, signed.appId)
  assert.equal(unsigned.verified, false)
  for (const parent of [shell, { ...editor, session: 2 }, { ...editor, born: 110 }, { ...editor, pid: 9 },
    { ...editor, originalName: 'node.exe' }, { ...editor, sigStatus: 'HashMismatch' }, { ...editor, signer: '' }]) {
    assert.equal(identifyFromChain([cli, parent]).verified, false)
  }
  assert.equal(identifyFromChain([cli, { ...shell, sigStatus: 'NotSigned' }, { ...editor, pid: 9 }]).verified, false)
})

test('terminal rejects blind yes and stale responses; output contains no untrusted terminal controls', async () => {
  for (const approve of [false, true]) {
    const stdin = new PassThrough(), stdout = new PassThrough()
    stdin.isTTY = stdout.isTTY = true
    let output = ''
    stdout.on('data', chunk => { output += chunk })
    const pending = promptTerminalApproval({ appIdentity: unsigned, labId: first, labName: 'Lab\x1b[2J\r\nspoof', action: 'inspect', stdin, stdout, timeoutMs: 2000 })
    const challenge = output.match(/请输入 (\d{6}) /)?.[1]
    assert.ok(challenge)
    stdin.write((approve ? challenge : 'yes') + '\n')
    const result = await pending
    assert.doesNotMatch(result.banner, /\x1b|\nspoof/)
    assert.equal(result.approved, approve)
    stdin.destroy(); stdout.destroy()
  }
  const result = await promptTerminalApproval({ prompter: () => ({ approved: true, timedOut: true }) })
  assert.equal(result.approved, false)
  const pipe = await promptTerminalApproval({ maintenance: true, stdin: {}, stdout: {} })
  assert.equal(pipe.nonInteractive, true)
  assert.equal(pipe.approved, false)
})

test('CLI: unsigned consent is single-use and public listing is minimal; no implicit policy or global access', async t => {
  const mainHome = fixture(t)
  const call = (args, prompter, appIdentity = unsigned) => runLabCli([...args, '--main-home', mainHome], { appIdentity, prompter })
  const denied = await call(['create', '--name', 'No', '--timeout', '60'], () => new Promise(() => {}))
  assert.equal(denied.error, 'LAB_AUTH_TIMEOUT')
  assert.deepEqual(fs.readdirSync(mainHome), [])
  const created = await call(['create', '--name', 'Private', '--purpose', 'Visible'], () => true)
  assert.equal(created.ok, true, JSON.stringify(created))
  const { id } = created.lab
  const listed = await call(['list'], () => false)
  assert.deepEqual(listed.labs, [{ id, name: 'Private', purpose: 'Visible', authorized: false }])
  assert.equal((await call(['inspect', id], () => true)).ok, true)
  assert.equal((await call(['inspect', id, '--yes'], () => false)).error, 'LAB_AUTH_DENIED')
  assert.equal(fs.existsSync(authStorePath(mainHome)), false)
  const args = { action: 'inspect', id }
  const { actor } = await authorizeCliRequest(mainHome, args, { appIdentity: unsigned, prompter: () => true })
  assert.equal(consumeCliPermit({ ...actor }, args, mainHome), false)
  assert.equal(consumeCliPermit(actor, args, mainHome), true)
  assert.equal(consumeCliPermit(actor, args, mainHome), false)
  const next = await authorizeCliRequest(mainHome, args, { appIdentity: unsigned, prompter: () => true })
  assert.equal(consumeCliPermit(next.actor, { ...args, id: second }, mainHome), false)
  const update = await call(['set_handoff', id, '--lifecycle', 'stop-on-idle', '--deliverables-json', '["report.md"]'], () => true, signed)
  assert.equal(update.lab.lifecycle, 'stop-on-idle')
  assert.deepEqual(update.lab.handoff.deliverables, ['report.md'])
  const business = await authorizeLabCall({ mainHome, appIdentity: signed, action: 'business-cli:example', labId: id, prompter: () => false })
  assert.equal(business.persistent, true)
  assert.equal((await call(['auth', 'list', '--yes'], () => true, signed)).error, 'LAB_CLI_ARGS')
  assert.equal((await call(['auth', 'list'], () => false, signed)).error, 'LAB_AUTH_DENIED')
  const list = await call(['auth', 'list'], () => true, signed)
  assert.equal(list.grants.length, 1)
  assert.ok(!Object.hasOwn(list, 'globalSettings'))
  assert.equal((await call(['auth', 'revoke', '--lab', id, '--yes'], () => true, signed)).error, 'LAB_CLI_ARGS')
  assert.equal((await call(['auth', 'revoke', '--lab', id], () => false, signed)).error, 'LAB_AUTH_DENIED')
  assert.equal((await call(['auth', 'revoke', '--lab', id], () => true, signed)).revokedCount, 1)
  assert.equal((await call(['inspect', id], () => false, signed)).error, 'LAB_AUTH_DENIED')
  assert.equal((await call(['task', id, '--input-json', '[]'], () => true, signed)).error, 'LAB_CLI_ARGS')
  assert.equal((await call(['settings_get', id], () => true, signed)).ok, false)
  assert.equal((await call(['inspect', id, '--id', second], () => true, signed)).ok, false)
})

test('concurrent approvals and revocations serialize; a late approval does not undo a revoke', async t => {
  const mainHome = fixture(t)
  const a = createLabAuthStore(mainHome), b = createLabAuthStore(mainHome)
  assert.throws(() => a.grant(unsigned, first), { code: 'LAB_AUTH_UNVERIFIED' })
  await assert.rejects(authorizeLabCall({ mainHome, appIdentity: signed, action: 'inspect', labId: first,
    prompter: () => { b.revokeAllForLab(first); return true } }), { code: 'LAB_AUTH_CHANGED' })
  assert.equal(a.isAuthorized(signed, first), false)
  a.grant(signed, first)
  const module = new URL('../lib/lab-auth.js', import.meta.url).href
  const source = [
    "import { workerData } from 'node:worker_threads'",
    `import { createLabAuthStore } from ${JSON.stringify(module)}`,
    'const { mainHome, app, lab, revoke } = workerData',
    'const store = createLabAuthStore(mainHome)',
    'if (revoke) store.revokeAllForLab(lab); else store.grant(app, lab)',
  ].join('\n')
  const jobs = [first, second, 'lab-3333333333333333', 'lab-4444444444444444'].map(lab => new Promise((resolve, reject) => {
    const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), {
      workerData: { mainHome, app: signed, lab, revoke: lab === first }, execArgv: [],
    })
    worker.once('error', reject)
    worker.once('exit', code => code === 0 ? resolve() : reject(Error(`exit: ${code}`)))
  }))
  const results = await Promise.allSettled(jobs)
  for (const r of results) if (r.status === 'rejected') throw r.reason
  assert.equal(b.listGrants().length, 3)
  assert.equal(a.isAuthorized(signed, first), false)
  assert.equal(a.isAuthorized(signed, second), true)
  assert.equal(fs.existsSync(authStorePath(mainHome) + '.lock'), false)
})

test('published management entry does not expose grant maintenance to redirected stdin/stdout', t => {
  const home = fixture(t), store = createLabAuthStore(home)
  store.grant(signed, first)
  const entry = fileURLToPath(new URL('../tools/lab-cli.mjs', import.meta.url))
  for (const args of [['list'], ['revoke', '--lab', first]]) {
    const result = spawnSync(process.execPath, [entry, 'auth', ...args, '--main-home', home], {
      env: { DSH_HOME: home, DSH_LAB_TEST_CALLER_JSON: JSON.stringify(signed), ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) },
      encoding: 'utf8', input: 'yes\n', timeout: 15000, windowsHide: true,
    })
    assert.equal(result.status, 2, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { ok: false, code: 2, error: 'LAB_HUMAN_ONLY' })
    assert.equal(store.isAuthorized(signed, first), true)
  }
})

test('private storage: fail closed on malformed state, links, legacy records, and non-human policy changes', t => {
  const mainHome = fixture(t)
  assert.equal(getGlobalLabSettings(mainHome).allowLabModifyMain, false)
  assert.throws(() => setGlobalLabSettings(mainHome, { allowLabModifyMain: true }), { code: 'LAB_HUMAN_ONLY' })
  setGlobalLabSettings(mainHome, { allowLabModifyMain: true }, { human: true })
  assert.equal(getGlobalLabSettings(mainHome).allowLabModifyMain, true)
  const file = authStorePath(mainHome), store = createLabAuthStore(mainHome)
  fs.writeFileSync(file, JSON.stringify({ schema: 1, grants: [{ appId: signed.appId, labId: first }] }), { mode: 0o600 })
  assert.equal(store.isAuthorized(signed, first), false)
  store.grant(signed, second)
  fs.linkSync(file, path.join(mainHome, 'hard-link'))
  assert.throws(() => store.isAuthorized(signed, second), { code: 'LAB_AUTH_CORRUPT' })
  fs.unlinkSync(path.join(mainHome, 'hard-link'))
  fs.writeFileSync(file, 'invalid')
  assert.throws(() => store.grant(signed, first), { code: 'LAB_AUTH_CORRUPT' })
  assert.equal(fs.readFileSync(file, 'utf8'), 'invalid')
  const other = fixture(t)
  fs.symlinkSync(path.join(mainHome, 'plugin-data'), path.join(other, 'plugin-data'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => createLabAuthStore(other).grant(signed, second), { code: 'LAB_AUTH_PATH' })
})
