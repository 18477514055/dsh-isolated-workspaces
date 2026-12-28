import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { preserve, rehydrate } from '../lib/lab-preserve.js'
import { packageLabCli, unregisterShortCommand } from '../lib/lab-cli-packager.js'

function put(root, rel, data) {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
  return file
}
function lab(t, kind = 'blank') {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lab-keep-'))
  t.after(() => safeRemoveDir(mainHome))
  const labDir = path.join(mainHome, 'lab'), work = path.join(labDir, 'work')
  const meta = { id: 'lab-000000000000000000000001', kind, ownership: 'managed', name: 'Author', cliEntries: [], handoff: { deliverables: [] } }
  fs.mkdirSync(path.join(work, 'project'), { recursive: true })
  return { mainHome, labDir, work, meta, cliName: 'author-cli',
    clean: args => preserve({ dir: labDir, meta, args: { cleanupMode: 'keep_deliverables', confirmed: true, ...args } }),
    restore: () => rehydrate({ dir: labDir, meta }) }
}

// A standalone test-only package with its own local authorization module.
// Production resolves its real sibling unconditionally. No desktop, TTY,
// environment identity, real grant store, or interactive prompt is involved.
async function fixturePackager(mainHome) {
  const root = path.join(mainHome, 'fixture-plugin')
  put(root, 'package.json', '{"type":"module"}')
  for (const name of ['fs-utils.js', 'lab-artifact-files.js', 'lab-cli-packager.js']) {
    fs.copyFileSync(new URL('../lib/' + name, import.meta.url), path.join(root, name))
  }
  put(root, 'node_modules/acorn/package.json', '{"type":"module","exports":"./acorn.mjs"}')
  const acorn = createRequire(import.meta.url).resolve('acorn')
  fs.copyFileSync(path.join(path.dirname(acorn), 'acorn.mjs'), path.join(root, 'node_modules/acorn/acorn.mjs'))
  put(root, 'lab-auth.js', [
    'export function resolveCallerAppIdentity() { return { name: "fixture" } }',
    'export async function authorizeLabCall({ mainHome, appIdentity, action, labId }) {',
    '  return { approved: !!mainHome && !!labId && appIdentity.name === "fixture" && action === "business-cli:author-cli" }',
    '}',
  ].join('\n'))
  return import(pathToFileURL(path.join(root, 'lab-cli-packager.js')).href)
}
function run(pkg, cwd) {
  const child = spawnSync(process.execPath, [pkg.executableMjs, 'hello'], { cwd, encoding: 'utf8', timeout: 12000, windowsHide: true })
  assert.equal(child.status, 0, child.stderr || child.error?.message)
  assert.equal(child.stderr, '')
  return JSON.parse(child.stdout)
}

test('keep: preview, confirmed selection, independent business execution, portable rebuild and update', async t => {
  const a = lab(t), b = lab(t)
  b.meta.id = 'lab-000000000000000000000002'
  const src = await fixturePackager(a.mainHome), dst = await fixturePackager(b.mainHome)
  put(a.work, 'project/cli-entry.mjs', `import { greet } from './lib/display.mjs'; export default ({args}) => greet(args[0])`)
  put(a.work, 'project/lib/display.mjs', `import { suffix } from './suffix.mjs'; export function greet(s){return s + suffix}`)
  put(a.work, 'project/lib/suffix.mjs', `export const suffix = ' v1'`)
  put(a.work, 'project/.env', 'not-in-bundle')
  const bytes = Buffer.from([0, 1, 127, 255])
  put(a.work, 'project/export/result.bin', bytes)
  put(a.work, 'project/discard.txt', 'not selected')
  const packaged = src.packageLabCli({ ...a, registerShort: true })
  assert.equal(run(packaged, a.mainHome).result, 'hello v1')
  assert.doesNotMatch(fs.readFileSync(packaged.executableMjs, 'utf8'), /DSH_LAB_TEST|process\.env/)
  a.meta.cliEntries = [{ cliName: a.cliName }]
  const exportTo = destDir => src.exportPortableCliBundle({ ...a, destDir }).destDir
  const portable = exportTo(path.join(b.mainHome, 'rebuild'))
  assert.ok(!fs.existsSync(path.join(portable, 'project/.env')))
  assert.ok(!fs.readFileSync(path.join(portable, 'portable-cli.json'), 'utf8').includes(a.meta.id))
  const imported = dst.importPortableCliBundle({ ...b, srcDir: portable })
  assert.equal(run(imported, b.mainHome).labId, b.meta.id)
  assert.equal(run(imported, b.mainHome).result, 'hello v1')
  put(a.work, 'project/lib/suffix.mjs', `export const suffix = ' v2'`)
  src.packageLabCli(a)
  const keepPaths = ['project/export', 'project/export/result.bin']
  const preview = await a.clean({ preview: true, keepPaths })
  assert.deepEqual(preview.keepPaths, ['project/export'])
  assert.deepEqual(preview.cliNames, [a.cliName])
  assert.deepEqual(preview.removePaths, ['work'])
  assert.equal(a.meta.deliverablesOnly, undefined)
  assert.equal((await a.clean({ confirmed: false, keepPaths })).preview, true)
  assert.ok(fs.existsSync(a.work))
  const receipt = await a.clean({ keepPaths })
  assert.equal(receipt.pendingCleanup, null)
  assert.ok(!fs.existsSync(a.work))
  assert.deepEqual(fs.readFileSync(path.join(receipt.keptDir, 'project/export/result.bin')), bytes)
  assert.ok(!fs.existsSync(path.join(receipt.keptDir, 'project/discard.txt')))
  assert.equal(run(packaged, a.mainHome).result, 'hello v2')
  const update = exportTo(path.join(b.mainHome, 'update'))
  dst.importPortableCliBundle({ ...b, srcDir: update })
  assert.equal(run(imported, b.mainHome).result, 'hello v2')
  put(update, 'project/lib/suffix.mjs', `export const suffix = 'corrupt'`)
  assert.throws(() => dst.importPortableCliBundle({ ...b, srcDir: update }), { code: 'LAB_CLI_INTEGRITY' })
  assert.equal(run(imported, b.mainHome).result, 'hello v2')
  assert.equal(unregisterShortCommand({ mainHome: a.mainHome, commandName: a.cliName, labId: b.meta.id }).removed, false)
  assert.equal(unregisterShortCommand({ mainHome: a.mainHome, commandName: a.cliName, labId: a.meta.id }).removed, true)
})

test('keep: handoff fallback, missing selection, collisions, no space and redirects leave original intact', async t => {
  const a = lab(t), item = 'project/result.txt'
  const original = put(a.work, item, 'user changes')
  a.meta.handoff.deliverables = [item]
  await assert.rejects(a.clean({ keepPaths: ['project/missing'] }), { code: 'LAB_KEEP_MISSING' })
  await assert.rejects(a.clean({ keepPaths: ['../meta.json'] }), { code: 'LAB_PATH' })
  await assert.rejects(a.clean({ cleanupMode: 'release_runtime' }), { code: 'LAB_NO_RUNTIME' })
  const other = path.join(a.mainHome, 'outside'), link = path.join(a.work, 'project/link')
  put(other, 'result.txt', 'outside')
  fs.symlinkSync(other, link, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(a.clean({ keepPaths: ['project/link/result.txt'] }), { code: 'LAB_PATH' })
  const space = t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 4096 }))
  try { await assert.rejects(a.clean({}), { code: 'LAB_NO_SPACE' }) } finally { space.mock.restore() }
  const prev = put(a.labDir, 'deliverables/kept/result.txt', 'existing')
  await assert.rejects(a.clean({}), { code: 'LAB_PRESERVE_CONFLICT' })
  assert.equal(fs.readFileSync(prev, 'utf8'), 'existing')
  assert.equal(fs.readFileSync(original, 'utf8'), 'user changes')
  fs.renameSync(path.dirname(prev), path.join(a.labDir, 'old-output'))
  const receipt = await a.clean({})
  assert.equal(fs.readFileSync(path.join(receipt.keptDir, item), 'utf8'), 'user changes')
  assert.equal(fs.readFileSync(path.join(other, 'result.txt'), 'utf8'), 'outside')
})

test('keep: refuse fake entry, missing relative dependency, broken snapshot and occupied short command', async t => {
  const a = lab(t)
  assert.throws(() => packageLabCli(a), { code: 'LAB_CLI_ENTRY_MISSING' })
  assert.ok(!fs.existsSync(path.join(a.work, 'project/cli-entry.mjs')))
  const original = put(a.work, 'project/cli-entry.mjs', `export { default } from './impl.mjs'`)
  assert.throws(() => packageLabCli(a), { code: 'LAB_CLI_DEPENDENCY' })
  put(a.work, 'project/impl.mjs', 'export default () => 42')
  const other = put(a.mainHome, 'bin/author-cli.cmd', 'not a lab command')
  assert.throws(() => packageLabCli({ ...a, registerShort: true }), { code: 'LAB_CLI_CONFLICT' })
  assert.equal(fs.readFileSync(other, 'utf8'), 'not a lab command')
  const pkg = packageLabCli(a)
  fs.unlinkSync(path.join(pkg.deliverableDir, 'work/project/impl.mjs'))
  await assert.rejects(a.clean({ keepPaths: ['project/impl.mjs'] }), { code: 'LAB_CLI_DEPENDENCY' })
  assert.ok(fs.existsSync(original))
})

test('external: real read-only entry and dependency; no writes to original', async t => {
  const a = lab(t, 'external'), src = await fixturePackager(a.mainHome)
  a.meta.ownership = 'external'; a.meta.externalPath = path.join(a.mainHome, 'author'); a.meta.accessMode = 'readonly'
  put(a.meta.externalPath, 'cli-entry.mjs', `export { default } from './business.mjs'`)
  put(a.meta.externalPath, 'business.mjs', 'export default () => 7')
  const pkg = src.packageLabCli(a)
  assert.equal(run(pkg, a.mainHome).result, 7)
  await assert.rejects(a.clean({}), { code: 'LAB_PRESERVE_UNAVAILABLE' })
  assert.deepEqual(fs.readdirSync(a.meta.externalPath).sort(), ['business.mjs', 'cli-entry.mjs'])
  assert.deepEqual(fs.readdirSync(path.join(a.work, 'project')), [])
})

test('runtime: preserve unpublished source, executable bytes, modes, zero-length file and empty folder; reject corruption and conflicts', async t => {
  const a = lab(t, 'replica')
  const source = put(a.work, 'desktop/resources/app/custom.js', 'uncommitted source')
  const exe = put(a.work, 'primary/runtime', Buffer.alloc(300000, 45))
  fs.chmodSync(exe, 0o755)
  const mode = fs.statSync(exe).mode & 0o777
  put(a.work, 'desktop/empty.txt', '')
  fs.mkdirSync(path.join(a.work, 'primary/empty'))
  const args = { cleanupMode: 'release_runtime' }
  assert.equal((await a.clean({ ...args, preview: true })).preview, true)
  assert.ok(fs.existsSync(source))
  const result = await a.clean(args)
  assert.equal(result.released, true)
  assert.equal(result.pendingCleanup, null)
  assert.ok(!fs.existsSync(source) && !fs.existsSync(exe))
  const body = path.join(a.labDir, 'released-runtime/body.gz'), good = fs.readFileSync(body)
  fs.writeFileSync(body, good.subarray(0, 10))
  await assert.rejects(a.restore(), { code: 'LAB_RUNTIME_ARCHIVE' })
  assert.ok(fs.existsSync(body) && !fs.existsSync(exe))
  fs.writeFileSync(body, good)
  const collision = put(a.work, 'primary/note', 'not disposable')
  await assert.rejects(a.restore(), { code: 'LAB_PRESERVE_CONFLICT' })
  assert.equal(fs.readFileSync(collision, 'utf8'), 'not disposable')
  fs.renameSync(path.dirname(collision), path.join(a.work, 'saved'))
  assert.equal((await a.restore()).restored, true)
  assert.equal(fs.readFileSync(source, 'utf8'), 'uncommitted source')
  assert.deepEqual(fs.readFileSync(exe), Buffer.alloc(300000, 45))
  assert.equal(fs.statSync(exe).mode & 0o777, mode)
  assert.equal(fs.statSync(path.join(a.work, 'desktop/empty.txt')).size, 0)
  assert.ok(fs.statSync(path.join(a.work, 'primary/empty')).isDirectory())
  assert.equal((await a.restore()).restored, false)
})
