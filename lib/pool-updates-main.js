// The desktop profile owns these packages. Never publish a same-name pool row,
// run an installer in the profile, follow a development link or restart a host.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { parseDocument } from 'yaml'
import { safeRemoveDir } from './fs-utils.js'
import { NAME, version } from './hall/updates-package.js'
import { assertDesktopHealth } from './desktop-health.js'
import { stageNpm } from './online-npm.js'
import { validatePoolPluginPackage, validPoolPluginName } from './pool-plugin.js'
import { dirIdentity, ensurePoolSubdir, hashVersionTree } from './pool-store.js'

const stat = p => fs.lstatSync(p, { throwIfNoEntry: false })
const hash = b => createHash('sha256').update(b).digest('hex')
const ensure = ok => { if (!ok) throw new Error('Unsafe or changed desktop package') }
export class UnsupportedDesktopLock extends Error {}
export class ModifiedDesktopPackage extends Error {}
function preflight(home, profile) {
  try {
    ensure(!stat(path.join(profile, 'lock')))
    assertDesktopHealth(home)
  } catch { throw new UnsupportedDesktopLock() }
}
const dir = p => { dirIdentity(p); return p }
const writeNew = (p, bytes) => fs.writeFileSync(p, bytes, { flag: 'wx', mode: 0o600 })
function text(file) {
  const s = stat(file)
  ensure(s?.isFile() && s.size <= (/\.yaml(?:\.community-backup-[a-f0-9-]{36})?$/.test(file) ? 2 ** 24 : 2 ** 21) && !path.relative(file, fs.realpathSync.native(file)))
  return fs.readFileSync(file, 'utf8')
}

export function desktopPackage(home, name) {
  ensure(validPoolPluginName(name))
  const profile = dir(path.join(dir(path.join(dir(home), 'profiles')), 'desktop'))
  const manifest = path.join(profile, 'package.json'), raw = text(manifest), doc = JSON.parse(raw)
  const spec = doc.dependencies?.[name]
  ensure(stat(manifest).nlink === 1 && typeof spec === 'string' &&
    (version(spec.replace(/^[~^]/, '')) || ['latest', '*'].includes(spec)) &&
    !doc.dshPoolPlugins?.[name] && !doc.dshPrivatePlugins?.[name] && !doc.dshOnlinePlugins?.[name] &&
    !stat(path.join(profile, 'private-plugins', name)))
  const modules = dir(path.join(profile, 'node_modules'))
  const entry = path.join(modules, name), parent = dir(path.dirname(entry))
  const pnpm = stat(entry)?.isSymbolicLink()
  const hoisted = !pnpm && !!stat(path.join(modules, '.modules.yaml'))
  const pkg = fs.realpathSync.native(entry)
  let folder
  if (pnpm) {
    const store = dir(path.join(modules, '.pnpm'))
    folder = path.relative(store, pkg).split(path.sep)[0]
    ensure(folder.startsWith(name.replace('/', '+') + '@') && stat(path.join(modules, '.modules.yaml'))?.isFile() &&
      !path.relative(path.join(store, folder, 'node_modules', name), pkg))
    dir(path.join(store, folder)); dir(path.join(store, folder, 'node_modules')); dir(path.dirname(pkg))
  } else dir(entry)
  ensure(!stat(path.join(dir(pkg), '.git')) && !stat(path.join(pkg, '.hg')))
  const bytes = text(path.join(pkg, 'package.json')), local = JSON.parse(bytes)
  ensure(local.name === name && version(local.version) && local.dsh?.bundle?.patch && !local.private)
  if (pnpm) {
    const prefix = `${name.replace('/', '+')}@${local.version}`
    ensure(folder === prefix || folder.startsWith(prefix + '_'))
  }
  return { profile, manifest, raw, spec, modules, parent, entry, pnpm, hoisted, folder, pkg, local,
    stamp: hash(JSON.stringify([spec, dirIdentity(pkg), hash(bytes), hoisted ? 'hoisted' : pnpm, stat(entry).ino])) }
}

// Directory identity and a matching name are insufficient: the same npm name
// might also exist on a private registry. Compare every published byte with
// the installed release before accepting a replacement, including for pnpm.
function publishedHash(pkg, includeNested = false) {
  const h = createHash('sha256')
  let count = 0, size = 0
  function visit(at, depth) {
    ensure(depth <= 64)
    for (const name of fs.readdirSync(dir(at)).sort()) {
      const file = path.join(at, name), s = stat(file)
      ensure(++count <= 50000 && !s.isSymbolicLink())
      if (!includeNested && !depth && name === 'node_modules' && s.isDirectory()) continue
      if (s.isDirectory()) visit(file, depth + 1)
      else {
        ensure(s.isFile() && (size += s.size) <= 320 * 1024 * 1024)
        h.update(JSON.stringify([path.relative(pkg, file), hash(fs.readFileSync(file))]))
      }
    }
  }
  visit(pkg, 0)
  return h.digest('hex')
}

function replacePin(before, target) {
  const name = before.local.name, doc = JSON.parse(before.raw)
  const key = JSON.stringify(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matches = [...before.raw.matchAll(new RegExp(`(${key}\\s*:\\s*")([^"\\\\]*)"`, 'g'))]
  ensure(matches.length === 1 && matches[0][2] === before.spec)
  doc.dependencies[name] = target
  const next = before.raw.replace(matches[0][0], matches[0][1] + target + '"')
  ensure(isDeepStrictEqual(JSON.parse(next), doc))
  return next
}
function swap(file, expected, next) {
  const tmp = path.join(path.dirname(file), `.community-${randomUUID()}.tmp`)
  writeNew(tmp, next)
  try {
    ensure(text(file) === expected && stat(file).nlink === 1)
    fs.renameSync(tmp, file)
  } finally { if (stat(tmp)) fs.unlinkSync(tmp) }
}

function yamlFile(file) {
  const raw = text(file), doc = parseDocument(raw, { logLevel: 'silent' })
  ensure(stat(file).nlink === 1 && !doc.errors.length && !doc.warnings.length)
  const data = doc.toJS({ maxAliasCount: 0 })
  // A .modules.yaml written as JSON can also be read by JSON-only clients.
  let json = false
  if (raw.trimStart().startsWith('{')) {
    try { json = isDeepStrictEqual(JSON.parse(raw), data) } catch { /* flow YAML */ }
  }
  return { raw, doc, data, change() {
    const next = json ? JSON.stringify(data, null, 2) + '\n' : doc.toString({ lineWidth: 0 })
    const check = parseDocument(next, { logLevel: 'silent' })
    ensure(!check.errors.length && !check.warnings.length && isDeepStrictEqual(check.toJS({ maxAliasCount: 0 }), data))
    return { file, raw, next }
  } }
}

const dependencyName = value => /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(value) &&
  value.split('/').every(part => !part.endsWith('.') && !/^(?:node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))
const location = p => p.replaceAll('\\', '/')

// The physical package owns only its published files. pnpm can put a different
// copy of a dependency below this package when a top-level version conflicts.
// Retain those bytes and the original backup; never install npm's alternative
// resolution, move a shared dependency or copy through a link. Store hardlinks
// are read-only inputs, never written through or replicated as hardlinks.
function copyNested(source, target, verifyLocation) {
  let count = 0, total = 0
  function visit(from, to, depth) {
    ensure(depth < 64)
    dir(from); fs.mkdirSync(to)
    for (const part of fs.readdirSync(from)) {
      const input = path.join(from, part), output = path.join(to, part), s = stat(input)
      ensure(++count <= 50000 && !s.isSymbolicLink())
      if (s.isDirectory()) {
        if (path.basename(from) === 'node_modules' && !part.startsWith('@') && part !== '.bin') verifyLocation(input, part)
        if (path.basename(path.dirname(from)) === 'node_modules' && path.basename(from).startsWith('@')) {
          verifyLocation(input, path.basename(from) + '/' + part)
        }
        visit(input, output, depth + 1)
      } else {
        ensure(s.isFile() && s.size <= 256 * 1024 * 1024 && (total += s.size) <= 320 * 1024 * 1024)
        fs.copyFileSync(input, output, fs.constants.COPYFILE_EXCL)
        ensure(hash(fs.readFileSync(input)) === hash(fs.readFileSync(output)))
      }
    }
  }
  visit(source, target, 0)
}

function storeMetadata(modules) {
  const meta = yamlFile(path.join(modules, '.modules.yaml'))
  ensure(meta.data.layoutVersion === undefined || meta.data.layoutVersion === 5)
  if (meta.data.virtualStoreDir !== undefined) {
    const spec = location(meta.data.virtualStoreDir)
    ensure(spec === 'node_modules/.pnpm' || !path.relative(path.resolve(modules, spec), path.join(modules, '.pnpm')))
  }
  return meta
}

function hoistedChange(before, reference, locks, oldKey, newKey, staged) {
  const { profile, modules, entry, local } = before
  const workspace = yamlFile(path.join(profile, 'pnpm-workspace.yaml')).data
  ensure(isDeepStrictEqual(workspace.packages, ['.']) && workspace.nodeLinker === 'hoisted' && workspace.autoInstallPeers === false)
  ensure(!workspace.patchedDependencies && !workspace.overrides && !workspace.packageExtensions && !workspace.catalog && !workspace.catalogs)
  const meta = storeMetadata(modules), locations = meta.data.hoistedLocations
  ensure(meta.data.nodeLinker === 'hoisted' && locations && typeof locations === 'object' && !Array.isArray(locations))
  const from = oldKey + reference.suffix, to = newKey + reference.suffix
  const root = 'node_modules/' + local.name, nested = root + '/node_modules/'
  ensure(Array.isArray(locations[from]) && locations[from].length === 1 && location(locations[from][0]) === root && !Object.hasOwn(locations, to))
  const byPath = new Map(), aliases = new Set()
  for (const [key, paths] of Object.entries(locations)) {
    ensure(Array.isArray(paths))
    for (const raw of paths) {
      const rel = location(raw), canonical = process.platform === 'win32' ? rel.toLowerCase() : rel
      ensure(!aliases.has(canonical) && !rel.split('/').some(part => !part || /[. ]$/.test(part) || part.includes(':')))
      aliases.add(canonical)
      byPath.set(rel, key)
    }
  }
  const deps = reference.snapshot.dependencies || {}, optional = reference.snapshot.optionalDependencies || {}
  // autoInstallPeers:false can leave host-supplied peers outside node_modules.
  // Only peers actually resolved in this importer can be reused from disk.
  for (const name of Object.keys(local.peerDependencies || {})) {
    if (reference.suffix.includes(`(${name}@`)) ensure(Object.hasOwn(deps, name) || Object.hasOwn(optional, name))
  }
  for (const lock of locks) {
    ensure(isDeepStrictEqual(Object.keys(lock.importers), ['.']) && lock.settings?.autoInstallPeers !== true)
    // Replacing a hoisted root that is itself another package's locked
    // dependency would change that package's graph, unlike a virtual store.
    for (const snapshot of Object.values(lock.snapshots)) {
      for (const edges of [snapshot.dependencies, snapshot.optionalDependencies]) {
        ensure(!Object.hasOwn(edges || {}, local.name))
      }
    }
  }
  function verifyLocation(folder, dep, expected) {
    ensure(dependencyName(dep))
    const rel = location(path.relative(profile, folder)), key = byPath.get(rel)
    const pkg = JSON.parse(text(path.join(dir(folder), 'package.json')))
    ensure(pkg.name === dep && version(pkg.version))
    const base = `${dep}@${pkg.version}`
    ensure((key === base || key?.startsWith(base + '(')) && (!expected || key === `${dep}@${expected}`))
    for (const lock of locks) {
      ensure(Object.hasOwn(lock.packages, base) && Object.hasOwn(lock.snapshots, key) &&
        isDeepStrictEqual(lock.packages[base], locks[0].packages[base]) && isDeepStrictEqual(lock.snapshots[key], locks[0].snapshots[key]))
    }
  }
  const localModules = path.join(entry, 'node_modules')
  if (stat(localModules)) dir(localModules)
  for (const dep of Object.keys({ ...deps, ...optional })) {
    ensure(dependencyName(dep) && dep !== local.name)
    const inner = path.join(localModules, dep), outer = path.join(modules, dep)
    const folder = stat(inner) ? inner : outer
    if (!stat(folder) && Object.hasOwn(optional, dep)) continue
    dir(path.dirname(folder))
    verifyLocation(folder, dep, deps[dep] || optional[dep])
  }
  for (const [rel] of byPath) if (rel.startsWith(nested)) {
    ensure(/^(?:node_modules\/(?:@[^/]+\/)?[^/]+\/)*node_modules\/(?:@[^/]+\/)?[^/]+$/.test(rel))
    const folder = path.join(profile, rel)
    ensure(!path.relative(entry, folder).startsWith('..') && location(path.relative(profile, folder)) === rel)
    dir(folder)
  }
  if (stat(localModules)) copyNested(localModules, path.join(staged, 'node_modules'), verifyLocation)
  locations[to] = locations[from]; delete locations[from]
  meta.doc.deleteIn(['hoistedLocations', from]); meta.doc.setIn(['hoistedLocations', to], locations[to])
  return meta.change()
}

// Only a v9 registry package whose entire dependency/peer graph is unchanged
// can reuse its snapshot. Both lockfiles must independently attest the original
// package and the same dependency edges. Never rewrite an existing store slot.
function lockPlan(before, old, target, staged, retry) {
  try {
    const { profile, modules, pnpm, hoisted, folder, local, spec } = before
    const name = local.name, store = path.join(modules, '.pnpm')
    const files = [path.join(profile, 'pnpm-lock.yaml'), path.join(store, 'lock.yaml')]
    ensure(!['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'node_modules/.package-lock.json'].some(f => stat(path.join(profile, f))))
    if (!pnpm && !hoisted) {
      ensure(!stat(store) && !stat(files[0]) && !stat(path.join(profile, 'pnpm-workspace.yaml')))
      return null
    }
    dir(store)
    const next = JSON.parse(text(path.join(staged, 'package.json')))
    for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta', 'engines', 'os', 'cpu', 'libc']) {
      ensure(isDeepStrictEqual(local[key], next[key]))
    }
    ensure((hoisted || !stat(path.join(before.pkg, 'node_modules'))) && !stat(path.join(staged, 'node_modules')))
    const oldKey = `${name}@${old.version}`, newKey = `${name}@${target.version}`
    const dest = pnpm && path.join(store, newKey.replace('/', '+') + folder.slice(oldKey.length))
    if (pnpm) {
      const meta = storeMetadata(modules).data
      ensure(meta.nodeLinker === 'isolated' || (meta.nodeLinker === undefined && meta.layoutVersion === 5))
      ensure(path.dirname(dest) === store && !stat(path.join(profile, 'pnpm-workspace.yaml')))
      if (stat(dest)) ensure(retry?.version === target.version && retry.integrity === target.integrity &&
        retry.identity === dirIdentity(dest))
    }
    const locks = []
    let reference
    const changes = files.map(file => {
      const lock = yamlFile(file), { data, doc } = lock, dep = data.importers?.['.']?.dependencies?.[name]
      locks.push(data)
      ensure(data.lockfileVersion === '9.0' && dep?.specifier === spec &&
        (dep.version === old.version || dep.version?.startsWith(old.version + '(')))
      const suffix = dep.version.slice(old.version.length)
      ensure(!suffix || /^\([@a-zA-Z0-9/._+()-]+\)$/.test(suffix))
      // Opaque, hashed or patched peer paths cannot be safely reconstructed.
      const peerPath = suffix.replaceAll('(', '_').replaceAll(')', '').replaceAll('/', '+')
      if (pnpm) ensure(folder === oldKey.replace('/', '+') + peerPath && path.basename(dest).length <= 120)
      const pkg = data.packages?.[oldKey], snapshot = data.snapshots?.[oldKey + suffix]
      // The Hall checks only the selected release online. Its prior integrity
      // must be present and agree across both local locks. Community updates
      // also have an independently fetched old digest and must match it.
      const integrity = pkg?.resolution?.integrity
      ensure((name === NAME ? /^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity) : integrity === old.integrity) &&
        (pkg.version === undefined || pkg.version === old.version) && (pkg.name === undefined || pkg.name === name) &&
        Object.keys(pkg.resolution).length === 1 &&
        snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) &&
        !Object.hasOwn(data.packages, newKey) && !Object.hasOwn(data.snapshots, newKey + suffix) &&
        !pkg.hasBin && !pkg.requiresBuild && !pkg.patched && !data.patchedDependencies?.[oldKey])
      const facts = { pkg, snapshot, suffix }
      if (reference) ensure(isDeepStrictEqual(facts, reference))
      reference = facts
      const inserted = { ...pkg, resolution: { integrity: target.integrity } }
      if (Object.hasOwn(inserted, 'version')) inserted.version = target.version
      data.packages[newKey] = inserted; data.snapshots[newKey + suffix] = snapshot
      dep.specifier = target.version; dep.version = target.version + suffix
      doc.setIn(['packages', newKey], inserted)
      doc.setIn(['snapshots', newKey + suffix], snapshot)
      doc.setIn(['importers', '.', 'dependencies', name], dep)
      return lock.change()
    })
    const links = [], deps = reference.snapshot.dependencies || {}, optional = reference.snapshot.optionalDependencies || {}
    for (const required of Object.keys(local.dependencies || {})) ensure(Object.hasOwn(deps, required) || Object.hasOwn(optional, required))
    if (hoisted) {
      changes.push(hoistedChange(before, reference, locks, oldKey, newKey, staged))
      return { changes }
    }
    const oldModules = dir(path.join(store, folder, 'node_modules'))
    for (const dep of Object.keys({ ...deps, ...optional })) {
      ensure(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(dep) && dep !== name)
      const from = path.join(oldModules, dep)
      if (!stat(from) && Object.hasOwn(optional, dep)) continue
      dir(path.dirname(from))
      ensure(stat(from)?.isSymbolicLink())
      const resolve = fs.realpathSync.native(from), rel = path.relative(store, resolve)
      ensure(!rel.startsWith('..') && !path.isAbsolute(rel) && rel.split(path.sep)[0] !== folder)
      const installed = JSON.parse(text(path.join(dir(resolve), 'package.json')))
      const versionRef = deps[dep] || optional[dep]
      ensure(installed.name === dep && version(installed.version) &&
        (versionRef === installed.version || versionRef?.startsWith(installed.version + '(')))
      links.push({ dep, resolve })
    }
    const leaf = path.join(dest, 'node_modules', name)
    if (stat(dest)) {
      // A rollback deliberately leaves the newer slot alive for readers. Only
      // re-link that exact, unchanged slot; never overwrite an existing one.
      ensure(retry?.identity === dirIdentity(dest) && retry.version === target.version && retry.integrity === target.integrity)
      ensure(isDeepStrictEqual(fs.readdirSync(dest), ['node_modules']))
      const checkChildren = (parent, names) => {
        const roots = [...new Set(names.map(n => n.split('/')[0]))].sort()
        ensure(isDeepStrictEqual(fs.readdirSync(dir(parent)).sort(), roots))
        for (const scope of roots.filter(n => n.startsWith('@'))) {
          checkChildren(path.join(parent, scope), names.filter(n => n.startsWith(scope + '/')).map(n => n.split('/')[1]))
        }
      }
      checkChildren(path.join(dest, 'node_modules'), [name, ...links.map(l => l.dep)])
      for (const { dep, resolve } of links) {
        const link = path.join(dest, 'node_modules', dep)
        ensure(stat(link)?.isSymbolicLink() && !path.relative(resolve, fs.realpathSync.native(link)))
      }
      ensure(hashVersionTree(staged).hash === retry.hash && hashVersionTree(leaf).hash === retry.hash)
      return { changes, links, dest, leaf, reuse: true }
    }
    return { changes, links, dest, leaf }
  } catch { throw new UnsupportedDesktopLock() }
}

// The manifest contains user configuration: journal hashes, not its contents.
// Keep the original locks beside their files and compare before every rename,
// including rollback. A conflicting write to one file must not prevent us from
// undoing our own changes to the others.
function desktopWrites(before, changes, next, suffix) {
  const files = [...changes, { file: before.manifest, raw: before.raw, next }], swapped = []
  function verify(field) {
    ensure(files.every(change => text(change.file) === change[field] && stat(change.file).nlink === 1))
  }
  return {
    locks: files.map(change => ({ file: path.relative(before.profile, change.file), previous: hash(change.raw), target: hash(change.next) })),
    backup() {
      verify('raw')
      for (const change of changes) writeNew(change.file + suffix, change.raw)
    },
    apply() {
      ensure(!stat(path.join(before.profile, 'lock')))
      verify('raw')
      for (const change of files) {
        swap(change.file, change.raw, change.next); swapped.push(change)
      }
      verify('next')
    },
    restore() {
      for (const change of swapped.reverse()) {
        try { swap(change.file, change.next, change.raw) } catch { /* verify all originals below */ }
      }
      verify('raw')
    },
    verify,
  }
}

// Self-update owns activation, quarantine and rollback. Only share the pinned
// hoisted registry transaction; accepting the Hall in desktopPackage() would
// wrongly make it eligible for background community updates.
export function planHallLocks(home, before, target, staged, next, id) {
  preflight(home, before.profile)
  ensure(before.installed.name === NAME && !before.pnpm && !stat(path.join(before.entry, 'node_modules')))
  const plan = lockPlan({ ...before, local: before.installed, hoisted: true }, before.installed, target, staged)
  ensure(plan?.changes.length === 3 && !plan.leaf)
  return desktopWrites(before, plan.changes, next, `.hall-backup-${id}`)
}

function linkPackage(target, location) {
  fs.mkdirSync(path.dirname(location), { recursive: true })
  fs.symlinkSync(target, location, process.platform === 'win32' ? 'junction' : 'dir')
  ensure(!path.relative(target, fs.realpathSync.native(location)))
}

// Keep npm's resolved dependencies private. Do not merge two different copies
// of a dependency or change any sibling desktop package to make a graph fit.
function preparePackage(staging, packageDir) {
  const next = path.join(staging, 'candidate'), modules = path.join(staging, 'node_modules')
  ensure(!stat(next))
  fs.renameSync(packageDir, next)
  const nested = path.join(next, 'node_modules')
  if (fs.readdirSync(modules).length) {
    ensure(!stat(nested))
    fs.renameSync(modules, nested)
  }
  return next
}

// These files aren't replaced by our pin transaction but they determine how
// pnpm interprets it. A changed linker or workspace must invalidate rollback.
function layoutHash(before) {
  const meta = path.join(before.modules, '.modules.yaml'), workspace = path.join(before.profile, 'pnpm-workspace.yaml')
  const read = file => stat(file) ? hash(text(file)) : null
  return hash(JSON.stringify([before.hoisted ? null : read(meta), read(workspace)]))
}

function dependencyHash(modules, folder, dependencies) {
  const store = dir(path.join(modules, '.pnpm'))
  const root = dir(path.join(dir(path.join(store, folder)), 'node_modules'))
  return hash(JSON.stringify(dependencies.map(dep => {
    ensure(dependencyName(dep))
    const link = path.join(root, dep)
    dir(path.dirname(link)); ensure(stat(link)?.isSymbolicLink())
    const target = fs.realpathSync.native(link), rel = path.relative(store, target)
    ensure(!rel.startsWith('..') && !path.isAbsolute(rel))
    return [dep, rel, dirIdentity(target), hash(text(path.join(target, 'package.json')))]
  })))
}

// Commit under the desktop updater's own lock with no awaits. Keep the old
// directory (or original pnpm entry) beside its slot so relative links survive.
function commit(home, before, candidate, old, target, previousHash, guard, retry) {
  const name = before.local.name, lock = path.join(before.profile, '.hall-update.lock')
  const id = randomUUID(), backup = path.join(before.parent, `.community-backup-${id}`)
  const receipt = path.join(before.profile, `.community-backup-${id}.json`)
  const next = replacePin(before, target.version)
  fs.mkdirSync(lock, { mode: 0o700 })
  let moved = false, active = false, plan, created, nextHash, writes
  try {
    preflight(home, before.profile)
    const current = desktopPackage(home, name)
    ensure(current.raw === before.raw && current.stamp === before.stamp &&
      publishedHash(current.pkg) === previousHash && !stat(backup))
    plan = lockPlan(before, old, target, candidate, retry)
    nextHash = hashVersionTree(candidate).hash
    writes = desktopWrites(before, plan?.changes || [], next, `.community-backup-${id}`)
    guard()
    const journal = JSON.stringify({ id, name, previous: before.local.version, spec: before.spec,
      target: target.version, integrity: target.integrity, pnpm: before.pnpm, hoisted: before.hoisted, previousHash, nextHash,
      priorTree: publishedHash(before.pkg, true), priorIdentity: dirIdentity(before.pkg), folder: before.folder,
      layout: layoutHash(before), dependencies: plan?.links?.map(l => l.dep),
      graph: plan?.links && dependencyHash(before.modules, before.folder, plan.links.map(l => l.dep)),
      locks: writes.locks })
    writeNew(receipt, journal)
    if (plan?.leaf && !plan.reuse) {
      fs.mkdirSync(plan.dest); created = dirIdentity(plan.dest)
      fs.mkdirSync(path.dirname(plan.leaf), { recursive: true })
      fs.renameSync(candidate, plan.leaf)
      for (const { dep, resolve } of plan.links) linkPackage(resolve, path.join(plan.dest, 'node_modules', dep))
    }
    writes.backup()
    preflight(home, before.profile)
    fs.renameSync(before.entry, backup); moved = true
    ensure(publishedHash(fs.realpathSync.native(backup)) === previousHash && !stat(before.entry))
    if (plan?.leaf) fs.symlinkSync(plan.leaf, before.entry, process.platform === 'win32' ? 'junction' : 'dir')
    else fs.renameSync(candidate, before.entry)
    active = true
    if (plan?.leaf) ensure(!path.relative(plan.leaf, fs.realpathSync.native(before.entry)))
    writes.apply()
    const installed = desktopPackage(home, name)
    ensure(installed.spec === target.version && installed.local.version === target.version && installed.pnpm === before.pnpm && installed.hoisted === before.hoisted &&
      hashVersionTree(installed.pkg).hash === nextHash)
    return { backupId: id, receiptHash: hash(journal) }
  } catch (error) {
    if (active) {
      if (plan?.leaf) {
        ensure(stat(before.entry)?.isSymbolicLink() && !path.relative(plan.leaf, fs.realpathSync.native(before.entry)))
        fs.unlinkSync(before.entry)
      } else {
        ensure(!stat(candidate) && hashVersionTree(before.entry).hash === nextHash)
        fs.renameSync(before.entry, candidate)
      }
    }
    if (moved) {
      ensure(!stat(before.entry)); fs.renameSync(backup, before.entry)
      writes.restore()
      ensure(publishedHash(before.pkg) === previousHash)
    }
    if (created && created === dirIdentity(plan.dest)) safeRemoveDir(plan.dest)
    throw error
  } finally { fs.rmdirSync(lock) }
}

// Only roll back a transaction whose journal was recorded by this updater.
// The journal is not a source of paths. Derive every destination from the
// current verified layout, then match *both* hashes, including package.json.
export function desktopRestorePlan(home, item, event) {
  const { backupId: id, receiptHash, from, to } = event
  ensure(typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))
  const before = desktopPackage(home, item.name)
  const { profile, modules, parent, pnpm, hoisted, manifest } = before
  ensure(before.stamp === item.stamp && before.spec === to && before.local.version === to && version(from))
  const suffix = `.community-backup-${id}`, backup = path.join(parent, suffix)
  const receipt = path.join(profile, suffix + '.json'), raw = text(receipt)
  ensure(stat(receipt).nlink === 1 && hash(raw) === receiptHash)
  const journal = JSON.parse(raw)
  ensure(journal.name === item.name && journal.id === id && journal.previous === from && journal.target === to &&
    journal.layout === layoutHash(before) &&
    journal.pnpm === pnpm && journal.hoisted === hoisted && typeof journal.spec === 'string' &&
    (version(journal.spec.replace(/^[~^]/, '')) || ['latest', '*'].includes(journal.spec)))
  const store = path.join(modules, '.pnpm'), files = []
  if (pnpm || hoisted) {
    dir(store)
    files.push(path.join(profile, 'pnpm-lock.yaml'), path.join(store, 'lock.yaml'))
    if (hoisted) files.push(path.join(modules, '.modules.yaml'))
  } else ensure(!stat(store) && !stat(path.join(profile, 'pnpm-lock.yaml')) && !stat(path.join(profile, 'pnpm-workspace.yaml')))
  ensure(!['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'node_modules/.package-lock.json'].some(f => stat(path.join(profile, f))))
  ensure(journal.locks.length === files.length + 1)
  const changes = [...files, manifest].map((file, i) => {
    const saved = journal.locks[i], current = text(file)
    ensure(saved.file === path.relative(profile, file) && stat(file).nlink === 1 && hash(current) === saved.target)
    const next = file === manifest ? replacePin(before, journal.spec) : text(file + suffix)
    ensure((file === manifest || stat(file + suffix).nlink === 1) && hash(next) === saved.previous)
    return { file, raw: current, next }
  })
  const pin = changes.pop().next
  let oldDir = backup
  if (pnpm) {
    const prefix = item.name.replace('/', '+') + '@'
    const folder = prefix + from + before.folder.slice((prefix + to).length)
    ensure(journal.folder === folder && stat(backup)?.isSymbolicLink())
    ensure(journal.graph === dependencyHash(modules, folder, journal.dependencies) &&
      journal.graph === dependencyHash(modules, before.folder, journal.dependencies))
    oldDir = path.join(dir(path.join(dir(path.join(store, folder)), 'node_modules')), item.name)
    dir(path.dirname(oldDir))
    ensure(!path.relative(oldDir, fs.realpathSync.native(backup)))
  }
  const verifyOld = p => {
    ensure(stat(p)?.isSymbolicLink() === pnpm)
    if (pnpm) ensure(!path.relative(oldDir, fs.realpathSync.native(p)))
    const actual = pnpm ? oldDir : p
    ensure(dirIdentity(actual) === journal.priorIdentity && publishedHash(actual, true) === journal.priorTree &&
      publishedHash(actual) === journal.previousHash)
  }
  const verifyCurrent = p => {
    ensure(stat(p)?.isSymbolicLink() === pnpm && (!pnpm || !path.relative(before.pkg, fs.realpathSync.native(p))))
    ensure(hashVersionTree(pnpm ? before.pkg : p).hash === journal.nextHash)
  }
  ensure(stat(backup)?.isSymbolicLink() === pnpm)
  const retry = pnpm ? { identity: dirIdentity(path.join(store, before.folder)), version: to,
    integrity: journal.integrity, hash: journal.nextHash } : undefined
  return { before, backup, changes, pin, verifyOld, verifyCurrent, retry }
}

export async function rollbackDesktop(env, item, event, guard) {
  if (!await desktopIdle(env, item.id)) return { busy: true }
  const home = env.mainHome, { profile } = desktopPackage(home, item.name)
  const lock = path.join(profile, '.hall-update.lock')
  fs.mkdirSync(lock, { mode: 0o700 })
  try {
    preflight(home, profile)
    const { before, backup, changes, pin, verifyOld, verifyCurrent, retry } = desktopRestorePlan(home, item, event)
    const suffix = `.community-replaced-${randomUUID()}`, displaced = path.join(before.parent, suffix)
    const writes = desktopWrites(before, changes, pin, suffix)
    verifyCurrent(before.entry); verifyOld(backup)
    writes.backup()
    guard(); preflight(home, profile)
    ensure(!stat(displaced))
    fs.renameSync(before.entry, displaced)
    let active = false
    try {
      verifyCurrent(displaced); verifyOld(backup)
      ensure(!stat(before.entry))
      fs.renameSync(backup, before.entry); active = true
      verifyOld(before.entry)
      writes.apply()
      const restored = desktopPackage(home, item.name)
      ensure(restored.local.version === event.from && restored.spec === JSON.parse(pin).dependencies[item.name] &&
        restored.pnpm === before.pnpm && restored.hoisted === before.hoisted)
      preflight(home, profile)
      return { ok: true, retry }
    } catch (err) {
      if (active) {
        verifyOld(before.entry); ensure(!stat(backup))
        fs.renameSync(before.entry, backup)
      }
      verifyCurrent(displaced); ensure(!stat(before.entry))
      fs.renameSync(displaced, before.entry)
      writes.restore()
      throw err
    }
  } finally { fs.rmdirSync(lock) }
}

export async function desktopIdle(env, id) {
  try {
    const row = env.center.get(id, { human: true })
    if (!row || row.sourceId !== 'main' || !Array.isArray(row.bindings)) return false
    const observed = new Map()
    for (const binding of row.bindings) {
      if (binding.mode === 'independent' || binding.spaceId === 'main') continue
      const space = binding.spaceId, state = env.hostManager.getStatus(space)
      observed.set(space, { ...state })
      if (['stopped', 'crashed'].includes(state?.state)) continue
      if (!['running', 'keepalive'].includes(state?.state) || state.busy) return false
      const work = await env.hostManager.inspectSpaceActivity(space)
      if (work?.busy !== false || work.unknown || work.activeTurns || work.activeJobs?.length) return false
    }
    if (await env.mainBusy?.() !== false) return false
    if (!isDeepStrictEqual(row.bindings, env.center.get(id, { human: true })?.bindings)) return false
    for (const [space, prior] of observed) {
      const state = env.hostManager.getStatus(space)
      if (state?.busy || state?.state !== prior.state || state?.pid !== prior.pid || state?.origin !== prior.origin) return false
    }
    return true
  } catch { return false }
}

export async function upgradeDesktop(env, item, old, target, signal, guard) {
  const home = env.mainHome, before = desktopPackage(home, item.name)
  ensure(before.stamp === item.stamp && before.local.version === old.version)
  const base = ensurePoolSubdir(home, 'community-stage'), work = fs.mkdtempSync(path.join(base, 'update-'))
  const identity = dirIdentity(work)
  async function stage(info, label) {
    guard()
    const at = path.join(work, label)
    fs.mkdirSync(at)
    const { packageDir } = await (env.stageNpm || stageNpm)(info, at, { signal })
    ensure(!path.relative(path.join(at, 'node_modules', item.name), dir(packageDir)))
    const pkg = JSON.parse(text(path.join(packageDir, 'package.json')))
    // Registry tarballs often retain a publisher's prepare command. Accept only
    // an unchanged declaration on prebuilt releases. Never run it: stageNpm
    // uses --ignore-scripts and we validate the shipped entry files below.
    ensure(pkg.name === item.name && pkg.version === info.version && !pkg.bin && !pkg.gypfile && !pkg.private &&
      !stat(path.join(packageDir, 'binding.gyp')) &&
      Object.keys(pkg.scripts || {}).every(k => {
        if (k === 'prepare') return typeof pkg.scripts[k] === 'string' && pkg.scripts[k] === before.local.scripts?.prepare
        return !/^(preinstall|install|postinstall|prepare|preprepare|postprepare)$/i.test(k)
      }))
    return packageDir
  }
  try {
    const previousHash = publishedHash(await stage(old, 'old'))
    if (previousHash !== publishedHash(before.pkg)) throw new ModifiedDesktopPackage()
    const staged = await stage(target, 'new')
    const candidate = before.pnpm || before.hoisted ? staged : preparePackage(path.join(work, 'new'), staged)
    if (before.hoisted && stat(path.join(candidate, 'node_modules'))) {
      // npm's isolated resolution is deliberately not part of a pnpm release.
      // Keep it in staging for cleanup, never overwrite desktop dependencies.
      fs.renameSync(dir(path.join(candidate, 'node_modules')), path.join(work, 'unused-deps'))
    }
    const checked = await validatePoolPluginPackage({ packageDir: candidate, expectedName: item.name,
      installAnchor: env.installAnchor, ctx: env.ctx })
    ensure(checked.version === target.version)
    guard()
    if (!await desktopIdle(env, item.id)) return { deferred: true }
    return commit(home, before, candidate, old, target, previousHash, guard, item.retry)
  } finally {
    if (dirIdentity(work) === identity) safeRemoveDir(work)
  }
}
