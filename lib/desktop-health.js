// Synchronous preflight for the desktop's direct dependencies. Compare each
// lock to independent evidence: two identically stale locks are still stale.
// Never load an installed module, extract an archive or return raw input/errors.
import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { parseDocument } from 'yaml'
import { digest, version } from './hall/updates-package.js'

const MiB = 1024 ** 2
const map = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const stat = f => fs.lstatSync(f, { throwIfNoEntry: false })
const utf8 = b => new TextDecoder('utf-8', { fatal: true }).decode(b)
const requireValid = ok => { if (!ok) throw Error('Invalid desktop metadata') }
const limit = Symbol('limit')
const bound = ok => { if (!ok) throw limit }
const same = (a, b) => !!a && !!b && !path.relative(a, b)
const local = s => typeof s === 'string' && /^(?:link|file):/.test(s)
const validName = name => name.length <= 214 && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name) &&
  name.split('/').every(p => !p.endsWith('.') && !/^(?:node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))

// Bound reads even if a file grows between the stat and read. An overlay is
// keyed by absolute destination (not the source path of a rescue backup).
function reader(overlay) {
  let bytesLeft = 64 * MiB
  return (file, max = 2 * MiB) => {
    if (overlay?.has(file)) {
      const data = overlay.get(file)
      requireValid(Buffer.isBuffer(data))
      bound(data.length <= max && (bytesLeft -= data.length) >= 0)
      return data
    }
    const s = stat(file)
    requireValid(s?.isFile())
    bound(s.size <= max && (bytesLeft -= s.size) >= 0)
    const fd = fs.openSync(file, 'r')
    try {
      const current = fs.fstatSync(fd)
      requireValid(current.isFile() && current.size === s.size && current.ino === s.ino && current.dev === s.dev)
      const bytes = Buffer.alloc(s.size)
      for (let i = 0; i < bytes.length;) {
        const n = fs.readSync(fd, bytes, i, bytes.length - i, i)
        requireValid(n > 0)
        i += n
      }
      requireValid(fs.fstatSync(fd).size === s.size)
      return bytes
    } finally { fs.closeSync(fd) }
  }
}

function readLock(bytes) {
  const doc = parseDocument(utf8(bytes), { logLevel: 'silent' })
  requireValid(!doc.errors.length && !doc.warnings.length)
  const lock = doc.toJS({ maxAliasCount: 0 })
  const root = lock?.importers?.['.']
  requireValid(['9.0', 9].includes(lock?.lockfileVersion) && map(root) &&
    [root.dependencies, lock.packages, lock.snapshots].every(v => v === undefined || map(v)))
  const deps = root.dependencies ?? {}
  bound(Object.keys(deps).length <= 1024)
  return { deps, packages: lock.packages, snapshots: lock.snapshots }
}

// Only the profile directory is the base, including for node_modules/.pnpm/lock.yaml.
// Do not realpath lock strings: two different link declarations are different
// even if an old junction temporarily still reaches the new location.
function source(profile, kind, spec) {
  if (typeof spec !== 'string' || !spec.startsWith(kind + ':')) return null
  const s = spec.slice(kind.length + 1).replaceAll('\\', '/')
  if (!s || s.length > 4096 || /[\x00-\x1f]|^\/\//.test(s) || /:/.test(s.replace(/^[a-z]:\//i, ''))) return null
  if (process.platform !== 'win32' && /^[a-z]:/i.test(s)) return null
  return path.resolve(profile, s)
}

// Inspect only the npm manifest in a regular tar member, not the first file
// named package.json at arbitrary depth. Verify framing through the end so a
// later duplicate cannot override the identity we just checked.
function archiveManifest(bytes, budget) {
  bound(budget.left >= 1024)
  const maxOutputLength = Math.min(64 * MiB, budget.left)
  // A corrupt trailer can fail after inflating a full archive. Charge the
  // reservation on failure too, rather than retrying bombs for every row.
  budget.left -= maxOutputLength
  const tar = gunzipSync(bytes, { maxOutputLength })
  budget.left += maxOutputLength - tar.length
  requireValid(tar.length % 512 === 0)
  let pos = 0, entries = 0, manifest
  while (pos + 512 <= tar.length) {
    const h = tar.subarray(pos, pos + 512)
    if (h.every(b => !b)) break
    bound(++entries <= 20000)
    const field = (start, len) => h.subarray(start, start + len).toString('latin1').split('\0', 1)[0]
    const octal = (start, len) => {
      const digits = field(start, len).trim()
      requireValid(/^[0-7]+$/.test(digits))
      return parseInt(digits, 8)
    }
    const sum = h.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0)
    const size = octal(124, 12), type = h[156]
    requireValid(sum === octal(148, 8) && field(257, 5) === 'ustar' && [0, 48, 53].includes(type))
    pos += 512
    requireValid(pos + size <= tar.length)
    const prefix = field(345, 155)
    const name = ((prefix ? prefix + '/' : '') + field(0, 100)).replace(/^\.\//, '')
    requireValid(!name.includes('\\') && !name.startsWith('/') && !name.split('/').includes('..'))
    requireValid(path.posix.normalize(name).toLowerCase() !== 'package/package.json' || name === 'package/package.json')
    if (name === 'package/package.json') {
      requireValid(!manifest && type !== 53)
      bound(size <= 2 * MiB)
      manifest = JSON.parse(utf8(tar.subarray(pos, pos + size)))
      requireValid(map(manifest))
    }
    pos += Math.ceil(size / 512) * 512
  }
  requireValid(manifest && pos + 1024 <= tar.length && tar.subarray(pos).every(b => !b))
  return manifest
}

function inspectRow(ctx, name, spec) {
  const { profile, modules, locks, read, bundles } = ctx
  const kind = local(spec) ? spec.split(':', 1)[0] : 'registry'
  const issues = new Set(), add = code => issues.add(code)
  const entry = path.join(modules, name), target = source(profile, kind, spec)
  const alias = kind === 'registry' && /^npm:((?:@[^/]+\/)?[^@]+)(?:@(.+))?$/.exec(spec)
  const expected = alias ? alias[1] : name
  if (kind === 'link') {
    try {
      if (!target || !stat(entry)?.isSymbolicLink() || !same(fs.realpathSync.native(entry), fs.realpathSync.native(target))) add('link_target')
    } catch { add('link_target') }
  }
  let installed = ''
  try {
    const pkg = JSON.parse(utf8(read(path.join(entry, 'package.json'))))
    requireValid(map(pkg))
    if (pkg.name !== expected) add('package_name')
    if (version(pkg.version)) installed = pkg.version
    else add('package_version')
  } catch (e) { add(e === limit ? 'limit' : 'installed_manifest') }

  let integrity, archiveVersion
  if (kind === 'file') {
    try {
      requireValid(target && /\.(?:tgz|tar\.gz)$/i.test(target))
      const bytes = read(target, 16 * MiB)
      integrity = digest(bytes)
      const pkg = archiveManifest(bytes, ctx.budget)
      if (pkg.name !== name) add('package_name')
      requireValid(version(pkg.version))
      archiveVersion = pkg.version
      if (installed && installed !== archiveVersion) add('package_version')
    } catch (e) { add(e === limit || e?.code === 'ERR_BUFFER_TOO_LARGE' ? 'limit' : 'archive') }
  } else if (kind === 'registry') {
    const pin = alias ? alias[2] : spec
    if (installed && version(pin) && installed !== pin) add('package_version')
  }

  for (const lock of locks) {
    const row = Object.hasOwn(lock.deps, name) && lock.deps[name]
    if (!map(row) || typeof row.specifier !== 'string' || typeof row.version !== 'string' ||
        !row.specifier || !row.version || row.specifier.length > 4096 || row.version.length > 16384) {
      add('lock_entry')
      continue
    }
    if (kind === 'registry') {
      if (row.specifier !== spec) add('lock_specifier')
      const base = row.version.split('(', 1)[0]
      if (!base || (installed && base !== (alias ? `${expected}@${installed}` : installed))) add('lock_version')
      continue
    }
    if (!same(target, source(profile, kind, row.specifier))) add('lock_specifier')
    // A file dependency with peers can have a suffixed snapshot but a bare
    // package key. Parentheses in the filesystem path itself are significant.
    const ref = row.version
    const bare = kind === 'file' ? ref.replace(/(\.(?:tgz|tar\.gz))\(.+\)$/i, '$1') : ref
    if (!same(target, source(profile, kind, bare))) add('lock_version')
    if (kind !== 'file') continue
    const record = lock.packages?.[`${name}@${bare}`]
    if (!map(lock.snapshots?.[`${name}@${ref}`])) add('lock_snapshot')
    if (!map(record) || !map(record.resolution)) { add('lock_package'); continue }
    if (record.name !== undefined && record.name !== name) add('package_name')
    if (!same(target, source(profile, kind, record.resolution.tarball))) add('lock_tarball')
    if (integrity && record.resolution.integrity !== integrity) add('integrity')
    if (!version(record.version) || (archiveVersion && record.version !== archiveVersion)) add('lock_package_version')
  }
  return { name, version: installed, kind, issues: [...issues], enabled: bundles.has(name) }
}

function scan(home, { overlay, exclude = [] }, gate) {
  const rows = [], global = new Set(), checkedAt = Date.now()
  const result = () => ({ ok: !global.size && rows.every(row => !row.issues.length), checkedAt, rows, issues: [...global] })
  const fail = (e, code) => global.add(e === limit ? 'limit' : code)
  try {
    const profile = path.resolve(home, 'profiles', 'desktop'), modules = path.join(profile, 'node_modules')
    const manifest = path.join(profile, 'package.json'), store = path.join(modules, '.pnpm')
    const files = [path.join(profile, 'pnpm-lock.yaml'), path.join(store, 'lock.yaml')]
    const exists = f => overlay?.has(f) || !!stat(f)
    const read = reader(overlay), skip = new Set(exclude)
    let pkg
    try {
      if (exists(manifest)) pkg = JSON.parse(utf8(read(manifest)))
    } catch (e) { fail(e, 'manifest') }
    const pnpm = files.some(exists) || exists(store) || exists(path.join(modules, '.modules.yaml')) ||
      exists(path.join(profile, 'pnpm-workspace.yaml')) || /^pnpm@/.test(pkg?.packageManager)
    if (!pnpm && gate) return result()
    const locks = []
    if (pnpm) {
      for (const file of files) {
        if (!exists(file)) { global.add('lock_missing'); continue }
        try { locks.push(readLock(read(file, 4 * MiB))) } catch (e) { fail(e, 'lock_invalid') }
      }
    }
    if (!map(pkg) || (pkg.dependencies !== undefined && !map(pkg.dependencies))) {
      global.add('manifest')
      return result()
    }
    const deps = pkg.dependencies ?? {}, enabled = pkg.dsh?.profile?.bundles
    const bundles = new Set(Array.isArray(enabled) ? enabled : [])
    const ctx = { profile, modules, locks, read, bundles, budget: { left: 128 * MiB } }
    // Local rows left behind after a removal or switch to registry still
    // affect the next pnpm operation. Never ignore them as registry warnings.
    for (const { deps: entries } of locks) {
      for (const [name, row] of Object.entries(entries)) {
        if (!skip.has(name) && (local(row?.specifier) || local(row?.version) || local(row)) &&
            (!Object.hasOwn(deps, name) || !local(deps[name]))) global.add('lock_orphan')
      }
    }
    bound(Object.keys(deps).length <= 512)
    for (const [name, spec] of Object.entries(deps)) {
      if (!validName(name) || typeof spec !== 'string' || !spec || spec !== spec.trim() || spec.length > 4096) { global.add('manifest'); continue }
      if (skip.has(name) || (gate && !local(spec))) continue
      rows.push(inspectRow(ctx, name, spec))
    }
  } catch (e) { fail(e, 'lock_invalid') }
  return result()
}

export function inspectDesktopHealth(home, { overlay } = {}) {
  return scan(home, { overlay }, false)
}

export function assertDesktopHealth(home, { exclude = [], overlay } = {}) {
  const report = scan(home, { exclude, overlay }, true)
  if (!report.ok) {
    const codes = new Set([...report.issues, ...report.rows.flatMap(row => row.issues)])
    throw Error(`桌面依赖预检失败 / Desktop dependency preflight failed: ${[...codes].join(', ')}`)
  }
  return report
}
