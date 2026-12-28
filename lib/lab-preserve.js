/** Caller owns the lab write lock and has verified that the instance stopped.
 * No source installation is consulted: the released image contains the actual
 * stopped desktop and primary, including unpublished changes and empty dirs. */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { createGzip, createGunzip } from 'node:zlib'
import { safeRemoveDir } from './fs-utils.js'
import { verifyCliSnapshots } from './lab-cli-packager.js'
import { check, child, digest, directory, ensureSpace, ioError, readFile, relativeName, stat, writeNew } from './lab-artifact-files.js'

const roots = ['desktop', 'primary']
const image = 'released-runtime'
const changed = 'LAB_ARTIFACT_CHANGED', invalid = 'LAB_RUNTIME_ARCHIVE', conflict = 'LAB_PRESERVE_CONFLICT'
const maxBytes = 16 * 1024 ** 3, maxFiles = 400000, maxIndex = 128 * 1024 ** 2
const key = name => process.platform === 'win32' ? name.toLowerCase() : name
const sum = entries => entries.reduce((n, entry) => n + entry.size, 0)

function scan(base, paths) {
  const entries = [], seen = new Set()
  let total = 0
  function visit(rel) {
    const file = path.join(base, relativeName(rel)), s = stat(file)
    check(s, 'LAB_KEEP_MISSING')
    check(!seen.has(key(rel)), conflict)
    seen.add(key(rel))
    const dir = s.isDirectory(), size = dir ? 0 : s.size
    total += size
    check(total <= maxBytes && entries.length < maxFiles, 'LAB_ARTIFACT_LIMIT')
    entries.push({ rel, dir, size, mode: s.mode & 0o777 })
    if (dir) for (const name of fs.readdirSync(file).sort()) visit(`${rel}/${name}`)
  }
  for (const rel of paths) { child(base, rel); visit(rel) }
  return entries
}

// Bounded reads: no desktop-sized Buffer. Include the hash of zero-byte files.
function *blocks(base, entries, record) {
  for (const row of entries) {
    if (row.dir) continue
    const file = path.join(base, row.rel), s = stat(file)
    check(s?.isFile() && s.size === row.size, changed)
    const hash = createHash('sha256')
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    try {
      const now = fs.fstatSync(fd)
      check(now.ino === s.ino && now.dev === s.dev && now.nlink === 1, changed)
      for (let left = row.size; left > 0;) {
        const buf = Buffer.allocUnsafe(Math.min(256 * 1024, left))
        const n = fs.readSync(fd, buf, 0, buf.length, null)
        check(n > 0, changed)
        const data = buf.subarray(0, n)
        hash.update(data); left -= n
        yield data
      }
      check(fs.fstatSync(fd).size === row.size, changed)
    } finally { fs.closeSync(fd) }
    const sha256 = hash.digest('hex')
    if (record) row.sha256 = sha256
    else check(sha256 === row.sha256, changed)
  }
}

function verify(base, paths, entries) {
  const actual = scan(base, paths)
  check(actual.length === entries.length, changed)
  actual.forEach((row, i) => {
    const expected = entries[i]
    check(row.rel === expected.rel && row.dir === expected.dir && row.size === expected.size && row.mode === expected.mode, changed)
  })
  for (const block of blocks(base, entries, false)) void block
}

function copySelected(work, stage, rows) {
  for (const row of rows) {
    const file = child(stage, row.rel, true)
    if (row.dir) fs.mkdirSync(file, { mode: 0o700 })
    else {
      const fd = fs.openSync(file, 'wx', 0o600)
      try { for (const block of blocks(work, [row], true)) fs.writeFileSync(fd, block) }
      finally { fs.closeSync(fd) }
    }
  }
  applyModes(stage, rows)
}

function applyModes(base, entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const row = entries[i]
    if (process.platform !== 'win32' || !row.dir) fs.chmodSync(path.join(base, row.rel), row.mode)
  }
}

function archiveIndex(dir, meta) {
  const buf = readFile(child(dir, 'index.json'), maxIndex, invalid)
  if (meta.runtimeArchiveHash) check(meta.runtimeArchiveHash === digest(buf), invalid)
  const doc = JSON.parse(buf.toString('utf8'))
  check(doc?.schema === 1 && doc.labId === meta.id && Array.isArray(doc.entries) && doc.entries.length <= maxFiles, invalid)
  const dirs = new Set(), seen = new Set()
  for (const row of doc.entries) {
    const rel = relativeName(row.rel), parent = path.posix.dirname(rel)
    check(!seen.has(key(rel)) && (parent === '.' ? roots.includes(rel) && row.dir : dirs.has(parent)), invalid)
    check(typeof row.dir === 'boolean' && Number.isInteger(row.mode) && row.mode >= 0 && row.mode <= 0o777, invalid)
    check(Number.isSafeInteger(row.size) && row.size >= 0 && (row.dir ? row.size === 0 : /^[a-f0-9]{64}$/.test(row.sha256)), invalid)
    if (row.dir) dirs.add(rel)
    seen.add(key(rel))
  }
  check(roots.every(r => dirs.has(r)) && sum(doc.entries) <= maxBytes, invalid)
  return doc.entries
}

async function unpack(dir, dest, meta) {
  const entries = archiveIndex(dir, meta)
  ensureSpace(dest, sum(entries))
  const archive = child(dir, 'body.gz')
  check(stat(archive)?.isFile(), invalid)
  await pipeline(fs.createReadStream(archive), createGunzip(), async function (stream) {
    let i = 0, left = 0, fd
    function advance() {
      while (!left && i < entries.length) {
        const row = entries[i++], file = path.join(dest, row.rel)
        if (row.dir) fs.mkdirSync(file, { mode: 0o700 })
        else if (!row.size) writeNew(file, '')
        else { fd = fs.openSync(file, 'wx', 0o600); left = row.size }
      }
    }
    try {
      advance()
      for await (const chunk of stream) {
        for (let pos = 0; pos < chunk.length;) {
          check(left > 0, invalid) // expansion cannot exceed the validated index
          const n = Math.min(left, chunk.length - pos)
          fs.writeFileSync(fd, chunk.subarray(pos, pos + n))
          pos += n; left -= n
          if (!left) { fs.closeSync(fd); fd = undefined; advance() }
        }
      }
      check(!left && i === entries.length, invalid)
    } finally { if (fd !== undefined) fs.closeSync(fd) }
  })
  applyModes(dest, entries)
  verify(dest, roots, entries)
}

// Rollback never recursively removes the quarantine. If an external writer
// races a rename, both trees remain available for manual reconciliation.
function moveTrees(from, to, names, validate = () => {}) {
  const moved = []
  try {
    for (const name of names) {
      check(!stat(path.join(to, name)), conflict)
      fs.renameSync(path.join(from, name), path.join(to, name))
      moved.push(name)
    }
    validate()
  } catch (e) {
    for (const name of moved.reverse()) {
      check(!stat(path.join(from, name)), 'LAB_PRESERVE_ROLLBACK')
      fs.renameSync(path.join(to, name), path.join(from, name))
    }
    throw e
  }
}

function retire(dir, from, names, validate) {
  const quarantine = fs.mkdtempSync(path.join(dir, '.retiring-'))
  try { moveTrees(from, quarantine, names, () => validate(quarantine)) }
  catch (e) {
    // A failed rollback can leave the only source copy here. Never recurse.
    try { fs.rmdirSync(quarantine) } catch {}
    throw e
  }
  try { safeRemoveDir(quarantine); return null }
  catch { return path.basename(quarantine) } // committed, never pretend space was reclaimed
}

async function release(dir, work, meta, plan, preview) {
  check(meta.kind === 'replica' && roots.every(r => stat(path.join(work, r))?.isDirectory()), 'LAB_NO_RUNTIME')
  const output = child(dir, image)
  check(!stat(output), conflict)
  const entries = scan(work, roots), bytes = sum(entries)
  check(roots.every(r => entries.some(e => !e.dir && e.rel.startsWith(r + '/'))), 'LAB_NO_RUNTIME')
  Object.assign(plan, { removePaths: roots.map(r => 'work/' + r), keepPaths: [image], bytes, entries: entries.length })
  if (preview) return plan
  ensureSpace(dir, 2 * bytes)
  const stage = fs.mkdtempSync(path.join(dir, '.compress-'))
  const proof = fs.mkdtempSync(path.join(dir, '.proof-'))
  let hash, compressedBytes, pendingCleanup
  try {
    const body = path.join(stage, 'body.gz')
    await pipeline(blocks(work, entries, true), createGzip({ level: 3 }), fs.createWriteStream(body, { flags: 'wx', mode: 0o600 }))
    const index = Buffer.from(JSON.stringify({ schema: 1, labId: meta.id, entries }))
    check(index.length <= maxIndex, 'LAB_ARTIFACT_LIMIT')
    hash = digest(index)
    writeNew(path.join(stage, 'index.json'), index)
    compressedBytes = stat(body).size + index.length
    await unpack(stage, proof, { id: meta.id, runtimeArchiveHash: hash })
    safeRemoveDir(proof)
    check(!stat(output), conflict)
    fs.renameSync(stage, output)
    try { pendingCleanup = retire(dir, work, roots, q => verify(q, roots, entries)) }
    catch (e) {
      // Keep the verified archive even on rollback; leave the active name free
      // for a retry only when both source trees are back in their original place.
      if (roots.every(name => stat(path.join(work, name))?.isDirectory())) {
        const recovery = fs.mkdtempSync(path.join(dir, '.release-recovery-'))
        fs.renameSync(output, path.join(recovery, image))
      }
      throw e
    }
  } finally { safeRemoveDir(stage); safeRemoveDir(proof) }
  meta.runtimeReleasedAt = new Date().toISOString()
  meta.runtimeArchiveHash = hash
  return { ...plan, released: true, compressedBytes, pendingCleanup }
}

export async function rehydrate({ dir, meta }) {
  try {
    const archive = child(directory(dir), image)
    if (!stat(archive)) {
      check(!meta.runtimeReleasedAt && !meta.runtimeArchiveHash, invalid)
      return { restored: false }
    }
    check(meta.kind === 'replica' && meta.ownership === 'managed' && !meta.deliverablesOnly && meta.runtimeArchiveHash, invalid)
    check(fs.readdirSync(directory(archive)).sort().join('/') === 'body.gz/index.json', invalid)
    const work = directory(path.join(dir, 'work'))
    check(roots.every(name => !stat(path.join(work, name))), conflict)
    const stage = fs.mkdtempSync(path.join(dir, '.restore-'))
    try {
      await unpack(archive, stage, meta)
      moveTrees(stage, work, roots)
    } finally { safeRemoveDir(stage) }
    // Only the exact files in this known archive are disposable.
    for (const file of ['body.gz', 'index.json']) fs.unlinkSync(child(archive, file))
    fs.rmdirSync(archive)
    meta.runtimeReleasedAt = null
    meta.runtimeArchiveHash = null
    return { restored: true }
  } catch (e) { ioError(e, invalid) }
}

function selectedPaths(args, meta) {
  check(args.keepPaths == null || Array.isArray(args.keepPaths), 'LAB_KEEP_PATHS')
  const requested = args.keepPaths?.length ? args.keepPaths : (meta.handoff?.deliverables ?? [])
  check(Array.isArray(requested) && requested.length <= 512, 'LAB_KEEP_PATHS')
  const paths = new Set()
  for (const item of requested) {
    check(typeof item === 'string')
    const rel = relativeName(item.replaceAll('\\', '/').replace(/^work\//, ''))
    check(!rel.startsWith('deliverables/'), 'LAB_KEEP_PATHS')
    paths.add(rel)
  }
  return [...paths].sort().filter(rel => {
    let parent = path.posix.dirname(rel)
    while (parent !== '.') {
      if (paths.has(parent)) return false
      parent = path.posix.dirname(parent)
    }
    return true
  })
}

export async function preserve({ dir, meta, args }) {
  try {
    directory(dir)
    check(meta.ownership === 'managed' && !meta.deliverablesOnly && !meta.runtimeReleasedAt, 'LAB_PRESERVE_UNAVAILABLE')
    const work = directory(path.join(dir, 'work'))
    const preview = args.preview === true || args.confirmed !== true
    const plan = { cleanupMode: args.cleanupMode, preview, cliNames: [], keepPaths: [], removePaths: [] }
    if (args.cleanupMode === 'release_runtime') return await release(dir, work, meta, plan, preview)
    check(args.cleanupMode === 'keep_deliverables', 'LAB_INVALID')
    check(!stat(child(dir, image)), conflict)
    const paths = selectedPaths(args, meta)
    const cliNames = verifyCliSnapshots(dir, meta)
    check(paths.length || cliNames.length, 'LAB_KEEP_EMPTY')
    const entries = scan(work, paths), bytes = sum(entries)
    Object.assign(plan, { keepPaths: paths, removePaths: ['work'], cliNames, bytes, entries: entries.length })
    const target = path.join(dir, 'deliverables', 'kept')
    check(!stat(target), conflict)
    if (preview) return plan
    ensureSpace(dir, bytes)
    directory(path.dirname(target), true)
    const stage = fs.mkdtempSync(path.join(dir, '.keeping-'))
    try {
      copySelected(work, stage, entries)
      verify(stage, paths, entries)
      check(!stat(target), conflict)
      fs.renameSync(stage, target)
    } finally { safeRemoveDir(stage) }
    const pendingCleanup = retire(dir, dir, ['work'], q => {
      verify(path.join(q, 'work'), paths, entries)
      verify(target, paths, entries)
      verifyCliSnapshots(dir, meta)
    })
    meta.deliverablesOnly = true
    meta.handoff = { ...meta.handoff, deliverables: [...paths.map(p => 'deliverables/kept/' + p), ...cliNames.map(n => 'deliverables/cli/' + n)] }
    return { ...plan, deliverablesOnly: true, keptDir: target, deliverables: meta.handoff.deliverables, pendingCleanup }
  } catch (e) { ioError(e, 'LAB_PRESERVE_IO') }
}
