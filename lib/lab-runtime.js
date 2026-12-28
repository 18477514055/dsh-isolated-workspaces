// Synchronous disk work runs in the manager's Worker. No package manager,
// install scripts, profile bootstrap or source-side repair is involved.
import fs from 'node:fs'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import { createRequire } from 'node:module'
import { PLUGIN_ROOT, isValidSpaceId } from './paths.js'
import { profile as parseProfile, supported } from './studio/subscriptions-profile.js'

const self = 'dsh-isolated-workspaces'
const core = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
const exe = 'DeepSeek Harness.exe'
const MiB = 1024 * 1024
const join = path.join
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
const same = (a, b) => path.relative(a, b) === ''
const inside = (a, b) => {
  const r = path.relative(a, b)
  return r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r)
}
const check = ok => { if (!ok) throw Error('LAB_INVALID_SOURCE') }
const version = v => typeof v === 'string' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(v) && v.length <= 96
const backup = name => /(?:^|[._-])(?:backups?|bak|orig)(?:$|[._-]|\d)|\.(?:old|tmp|save)(?:$|[._-]|\d)|~$|^\.env(?:\.|$)|^\.git$|^__pycache__$/i.test(name)

function physical(dir) {
  check(path.isAbsolute(dir) && fs.lstatSync(dir).isDirectory() && same(dir, fs.realpathSync.native(dir)))
  return dir
}

function fileStat(file, shared = false) {
  const st = fs.lstatSync(file)
  check(st.isFile() && (shared || st.nlink === 1))
  return st
}

function manifest(root, shared = false) {
  const file = join(physical(root), 'package.json')
  check(fileStat(file, shared).size <= 2 * MiB)
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  check(doc && typeof doc === 'object' && !Array.isArray(doc))
  return doc
}

function packageName(name) {
  check(typeof name === 'string' && name.length <= 214 && !Object.hasOwn(Object.prototype, name) &&
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) &&
    name.split('/').every(n => !n.endsWith('.') && !/^(?:node_modules|com\d|lpt\d|con|nul|prn|aux)(?:\.|$)/i.test(n)))
  return name
}

// All descendants are created exclusively under a fresh work/. In particular,
// never truncate an existing file, including a hard link to another installation.
function writer(dir) {
  let bytes = 0, files = 0, entries = 0
  const work = join(physical(dir), 'work')
  fs.mkdirSync(work, { mode: 0o700 })
  const created = new Set([work])
  function mkdir(dest) {
    check(inside(work, dest))
    if (created.has(dest)) return
    mkdir(path.dirname(dest))
    check(created.size < 30000)
    physical(path.dirname(dest))
    fs.mkdirSync(dest, { mode: 0o700 })
    created.add(dest)
  }
  function reserve(size) {
    check(size <= 512 * MiB && ++files <= 120000 && (bytes += size) <= 2048 * MiB)
  }
  function copy(src, dest, shared = false) {
    const st = fileStat(src, shared)
    reserve(st.size)
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL)
    check(fileStat(dest).size === st.size)
  }
  function tree(src, dest, include, shared = false, prefix = '', depth = 0) {
    check(depth <= 72)
    physical(src)
    mkdir(dest)
    physical(dest)
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      check(++entries <= 180000)
      const name = ent.name, rel = prefix + name
      if (backup(name) || !include(rel, ent.isDirectory())) continue
      check(!ent.isSymbolicLink() && !/[\\:]|[. ]$/.test(name))
      const from = join(src, name), to = join(dest, name)
      if (ent.isDirectory()) tree(from, to, include, shared, rel + '/', depth + 1)
      else copy(from, to, shared)
    }
  }
  function writeProfile(profile, doc, name = 'package.json') {
    const text = JSON.stringify(doc, null, 2) + '\n'
    reserve(Buffer.byteLength(text))
    fs.writeFileSync(join(physical(profile), name), text, { flag: 'wx', mode: 0o600 })
  }
  return { work, tree, mkdir, writeProfile, totals: () => ({ bytes, files }) }
}

function installation({ installAnchor, executablePath, dir }) {
  const root = physical(path.dirname(executablePath)), app = join(root, 'resources/app')
  check(!inside(root, dir) && same(executablePath, join(root, exe)) && same(installAnchor, join(app, 'dsh/package.json')))
  const desktop = manifest(app), runtime = manifest(join(app, 'dsh'))
  check(desktop.name === '@deepseek-ai/dsh-desktop' && runtime.name === '@deepseek-ai/dsh-desktop-runtime' &&
    version(runtime.version) && runtime.version === desktop.version)
  const primary = join(root, 'resources/runtime/primary-runtime')
  for (const file of [executablePath, join(app, 'dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'),
    join(app, 'dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'), join(primary, 'dependencies/node/bin/node.exe'),
    join(primary, 'dependencies/pnpm/bin/pnpm.mjs')]) {
    physical(path.dirname(file))
    check(fileStat(file).size > 0)
  }
  return { root, primary, version: runtime.version }
}

function desktopFile(rel, directory) {
  // app.asar*, updater, uninstaller, extra runtime images and old unpacked
  // shells must not be discovered by the copied executable.
  if (rel.startsWith('resources/app/') || rel.startsWith('resources/runtime/bin/')) return true
  if (directory) return ['locales', 'resources', 'resources/app', 'resources/runtime', 'resources/runtime/bin'].includes(rel)
  return rel === exe || /^locales\/[^/]+\.pak$/i.test(rel) ||
    /^(?:chrome_(?:100|200)_percent\.pak|resources\.pak|icudtl\.dat|snapshot_blob\.bin|v8_context_snapshot\.bin|vk_swiftshader_icd\.json|(?:d3dcompiler_47|dxcompiler|dxil|ffmpeg|libEGL|libGLESv2|vk_swiftshader|vulkan-1)\.dll)$/i.test(rel)
}

function workspaceFile(rel, directory) {
  if (rel.split('/').some(p => p.startsWith('.') || p === 'node_modules')) return false
  if (directory) return /^(?:lib|locale|tools)(?:\/|$)|^vendor(?:\/hall-react)?$|^docs$/.test(rel)
  return /^(?:lib\/.+\.(?:js|cjs|mjs|css)|locale\/[^/]+\.json|tools\/[^/]+\.mjs|vendor\/hall-react\/(?:LICENSE-[\w-]+|[^/]+\.js)|docs\/(?:hall|studio)-[^/]+\.md|package\.json|cordis\.patch\.yml|(?:README|CHANGELOG|DESIGN_SYSTEM)\.md|LICENSE)$/.test(rel)
}

function workspace(out, modules) {
  const pkg = manifest(PLUGIN_ROOT, true), dest = join(modules, self)
  check(pkg.name === self && version(pkg.version) && !inside(PLUGIN_ROOT, out.work))
  out.tree(PLUGIN_ROOT, dest, workspaceFile, true)
  for (const file of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml']) fileStat(join(dest, file))
  const req = createRequire(import.meta.url)
  // Resolve only this running plugin's two runtime imports. pnpm installs can
  // expose them via sibling links in the same physical node_modules store.
  for (const name of ['yaml', 'acorn']) {
    const source = physical(path.dirname(req.resolve(name + '/package.json')))
    const roots = [join(PLUGIN_ROOT, 'node_modules')]
    for (let d = path.dirname(PLUGIN_ROOT); path.dirname(d) !== d; d = path.dirname(d)) {
      if (path.basename(d) === 'node_modules') roots.push(d)
    }
    check(roots.some(root => inside(root, source)) && path.basename(source) === name && manifest(source, true).name === name)
    const target = join(dest, 'node_modules', name)
    out.tree(source, target, (rel, directory) => directory ? /^dist(?:\/|$)/.test(rel) :
      /^(?:dist\/.+\.(?:js|mjs|cjs|json)|package\.json|LICENSE|util\.js)$/.test(rel), true)
    fileStat(join(target, name === 'yaml' ? 'dist/index.js' : 'dist/acorn.mjs'))
  }
  return pkg.version
}

function profilePath(mainHome, profile, dir) {
  const rel = path.relative(physical(mainHome), profile).split(path.sep)
  check(rel.join('/') === 'profiles/desktop' || (rel.length === 4 && rel[0] === 'workspaces' &&
    isValidSpaceId(rel[1]) && rel[2] === 'profiles' && rel[3] === 'web'))
  check(!inside(profile, dir))
  return rel.reduce((parent, segment) => physical(join(parent, segment)), mainHome)
}

// Use the same scalar validators and inert YAML parser as settings subscriptions.
// Neither whole rows nor unrelated keys, tags, comments or aliases are exported.
const fields = new Map([
  ['locale', ['preference']], ['ui-theme', ['preference', 'mode', 'fontSize']], ['ui-conversation', ['busyEnter']],
])
export function validLabSettings(ids) {
  return Array.isArray(ids) && ids.length <= fields.size && new Set(ids).size === ids.length &&
    Array.from(ids).every(id => fields.has(id))
}

// All relative names come from the controller, never from an artifact or the caller.
export function readLabSettings(root, relative, ids, { optional = false, allowMissingFields = false } = {}) {
  try {
    check(validLabSettings(ids))
    let file = physical(root)
    for (const segment of relative.split('/')) {
      check(/^[a-z0-9][a-z0-9._-]*$/.test(segment) && !/[.]$/.test(segment))
      physical(file)
      file = join(file, segment)
      if (!stat(file) && optional) return null
    }
    const json = relative.endsWith('lab-settings.json')
    const st = fileStat(file)
    check(st.size <= (json ? 64 * 1024 : 8 * MiB))
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    let raw
    try {
      const now = fs.fstatSync(fd)
      check(now.isFile() && now.nlink === 1 && now.dev === st.dev && now.ino === st.ino && now.size === st.size)
      raw = fs.readFileSync(fd)
    } finally { fs.closeSync(fd) }
    check(raw.length === st.size && isUtf8(raw))
    const text = raw.toString('utf8')
    const declared = json ? JSON.parse(text) : null
    if (json) check(declared && typeof declared === 'object' && !Array.isArray(declared))
    const parsed = json ? null : parseProfile(text)
    return Object.fromEntries(ids.map(id => {
      const config = {}
      if (json) check(Object.hasOwn(declared, id) && declared[id] && typeof declared[id] === 'object' &&
        !Array.isArray(declared[id]) && Object.keys(declared[id]).every(k => fields.get(id).includes(k)))
      for (const field of fields.get(id)) {
        const key = `${id}.${field}`
        check(!parsed?.rejected.has(key))
        const value = json ? declared[id][field] : parsed.values.get(key)
        if (value === undefined) continue
        check(supported.get(key)(value))
        config[field] = value
      }
      check(allowMissingFields || Object.keys(config).length)
      return [id, config]
    }))
  } catch {
    throw Object.assign(Error('LAB_PROFILE_SETTINGS'), { code: 'LAB_PROFILE_SETTINGS' })
  }
}

function sourceFor(mainHome, profile, dir) {
  profilePath(mainHome, profile, dir)
  const dependencies = manifest(profile).dependencies
  const modules = physical(join(profile, 'node_modules'))
  const store = join(modules, '.pnpm')
  function locate(name, parent) {
    const roots = [modules]
    if (parent) {
      roots.unshift(join(parent, 'node_modules'))
      if (inside(store, parent)) roots.splice(1, 0, join(store, path.relative(store, parent).split(path.sep)[0], 'node_modules'))
    }
    for (const root of roots) {
      const entry = join(root, packageName(name))
      if (!stat(root)) continue
      physical(root)
      if (!stat(path.dirname(entry))) continue
      physical(path.dirname(entry))
      const st = stat(entry)
      if (!st) continue
      if (!st.isSymbolicLink()) return physical(entry)
      // Validate the link text BEFORE probing any target. Never follow links
      // to a development checkout, a different profile or a global store.
      const dest = path.resolve(path.dirname(entry), fs.readlinkSync(entry))
      const slot = path.relative(store, dest).split(path.sep)[0]
      check((inside(store, dest) && slot && same(dest, join(store, slot, 'node_modules', name))) ||
        (!parent && same(dest, join(profile, 'isolated-plugins', name))))
      return physical(dest)
    }
    return null
  }
  return { dependencies, locate }
}

// Report installed versions, not requested semver ranges. Loss of a package or
// rejection of its physical path is evidence of an unknown side, not equality.
export function selectionProbes({ mainHome, sourceProfile, dir, plugins = [], includeWorkspace = true, profileSettings = [] }, fingerprint) {
  const profile = join(dir, 'work/home/profiles/desktop')
  const probes = {}
  const attempt = fn => { try { return fn() } catch { return null } }
  check(validLabSettings(profileSettings) && Array.isArray(plugins) && plugins.length <= 33)
  const names = plugins.filter(name => name !== self).map(packageName)
  const from = names.length && attempt(() => sourceFor(mainHome, sourceProfile, dir))
  if (includeWorkspace) names.push(self)
  for (const name of names) {
    const reference = name === self ? PLUGIN_ROOT : attempt(() => {
      check(Object.hasOwn(from.dependencies, name))
      return from.locate(name)
    })
    const copy = join(profile, 'node_modules', name)
    const info = root => attempt(() => {
      const pkg = manifest(root, name === self && root === PLUGIN_ROOT)
      check(pkg.name === name && version(pkg.version))
      return pkg
    })
    const a = info(reference), b = info(copy)
    const prefix = `plugins/${name}/`
    probes[prefix + 'version'] = { reference: a?.version ?? null, copy: b?.version ?? null }
    if (name === self) continue // workspace entry files already have individual probes
    for (const key of ['package.json', 'main', 'patch']) {
      const hash = (root, pkg) => attempt(() => {
        check(pkg)
        const rel = key === 'main' ? localEntry(pkg.main || 'index.js') :
          key === 'patch' ? localEntry(pkg.dsh?.bundle?.patch) : 'package.json'
        return fingerprint(root, rel)
      })
      if (key === 'main' && !a?.main && !b?.main && (a?.exports || b?.exports)) continue
      probes[prefix + key] = { reference: hash(reference, a), copy: hash(copy, b) }
    }
  }
  if (profileSettings.length) {
    const settings = root => attempt(() => readLabSettings(root, 'cordis.patch.yml', profileSettings, { allowMissingFields: true }))
    const a = attempt(() => settings(profilePath(mainHome, sourceProfile, dir))), b = settings(profile)
    for (const id of profileSettings) {
      const value = rows => rows && Object.keys(rows[id]).length ? JSON.stringify(rows[id]) : null
      probes['settings/' + id] = { reference: value(a), copy: value(b) }
    }
  }
  return { probes, scope: { source: 'disk', plugins: names, profileSettings,
    fields: Object.fromEntries(profileSettings.map(id => [id, fields.get(id)])),
    excluded: ['unselected fields and packages', 'dynamic settings', 'accounts and credentials', 'sessions and memory', 'original projects', 'external services', 'live process state'] } }
}

function localEntry(text) {
  check(typeof text === 'string' && text.length <= 512)
  const rel = text.replace(/^\.\//, '')
  check(!/[\\:%?#\x00-\x1f]/.test(rel) && rel.split('/').every(p => p && !p.startsWith('.') && !/[. ]$/.test(p)))
  return rel
}

// A limited, fail-closed subset of npm's files list. No fallback to copying
// the entire checkout when the list is absent. Keep explicit entry points.
function publication(pkg, plugin) {
  const required = new Set(['package.json'])
  if (pkg.main) required.add(localEntry(pkg.main))
  else if (!pkg.exports && plugin) required.add('index.js')
  if (plugin) required.add(localEntry(pkg.dsh?.bundle?.patch))
  const entries = new Set([...required, 'README.md', 'LICENSE'])
  if (!pkg.main && !pkg.exports) entries.add('index.js')
  function exportsOf(value) {
    if (typeof value === 'string') entries.add(localEntry(value))
    else if (value && typeof value === 'object') Object.values(value).forEach(exportsOf)
  }
  exportsOf(pkg.exports)
  const patterns = pkg.files ?? []
  check(Array.isArray(patterns) && patterns.length <= 128)
  const rules = patterns.map(raw => {
    const deny = raw.startsWith('!')
    const name = localEntry(raw.slice(deny ? 1 : 0).replace(/\/$/, '').replace(/\/\*\*$/, ''))
    check(!/[\[\]{}]/.test(name) && !['*', '**', '**/*'].includes(name))
    return { name, deny }
  })
  const roots = [...entries, ...rules.filter(r => !r.deny).map(r => r.name)].map(n => n.split('*')[0])
  function include(rel, directory) {
    const leaf = path.posix.basename(rel)
    if (leaf.startsWith('.') || /^(?:node_modules|sessions?|storages?|plugin-data|profiles|logs?|cache|_backup|tests?|secrets?|credentials?|accounts?|private|user-data)$/i.test(leaf)) return false
    if (directory) return roots.some(n => n.startsWith(rel + '/') || rel === n || (n.endsWith('/') && rel.startsWith(n)) || rel.startsWith(n + '/'))
    if (/(?:^|[._-])(?:settings|credentials?|tokens?|passwords?|secrets?|keys?|accounts?|cookies?|auth|config|private|sessions?|storage|history|api[-_]?key)(?:[._-]|$)/i.test(leaf) && !/\.[cm]?js$/i.test(leaf)) return false
    if (rel === 'README.md' || rel === 'LICENSE') return true
    if (!/\.(?:[cm]?js|json|css|html|svg|png|jpe?g|webp|woff2?|wasm|node|ya?ml)$/i.test(leaf)) return false
    if (entries.has(rel)) return true
    let allow = false
    for (const { name, deny } of rules) {
      if (rel === name || rel.startsWith(name + '/')) allow = !deny
      else if (name.includes('*')) {
        check(typeof path.posix.matchesGlob === 'function')
        if (path.posix.matchesGlob(rel, name)) allow = !deny
      }
    }
    return allow
  }
  return { required, include }
}

function selected(out, modules, source, names) {
  const versions = Object.create(null)
  let count = 0
  function install(name, root, dest, ancestors) {
    check(root && ++count <= 256 && ancestors.size < 20)
    const pkg = manifest(root), plugin = !ancestors.size
    check(pkg.name === name && version(pkg.version))
    const { required, include } = publication(pkg, plugin)
    out.tree(root, dest, include)
    for (const entry of required) fileStat(join(dest, entry))
    const chain = new Map(ancestors).set(name, root)
    const optional = pkg.optionalDependencies ?? {}
    for (const dep of Object.keys({ ...pkg.dependencies, ...optional })) {
      packageName(dep)
      if (dep.startsWith('@deepseek-ai/')) {
        fileStat(join(out.work, 'desktop/resources/app/dsh/node_modules', dep, 'package.json'))
        continue
      }
      const target = source.locate(dep, root)
      if (!target && Object.hasOwn(optional, dep)) continue
      if (chain.has(dep)) { check(target && same(chain.get(dep), target)); continue }
      install(dep, target, join(dest, 'node_modules', dep), chain)
    }
    return pkg.version
  }
  for (const name of names) {
    check(Object.hasOwn(source.dependencies, name) && typeof source.dependencies[name] === 'string')
    versions[name] = install(name, source.locate(name), join(modules, name), new Map())
  }
  return versions
}

/** The manager supplies trusted install/profile paths, never request paths.
 * It owns cleanup of an incomplete lab. This function never deletes or reuses it. */
export async function buildLab(options) {
  let code = 'LAB_DESKTOP_SOURCE'
  try {
    const { dir, mainHome, sourceProfile, includeWorkspace = true, plugins = [], profileSettings = [] } = options
    const source = installation(options)
    code = 'LAB_PROFILE_SETTINGS'
    check(validLabSettings(profileSettings))
    const settings = profileSettings.length ? readLabSettings(profilePath(mainHome, sourceProfile, dir), 'cordis.patch.yml', profileSettings) : null
    code = 'LAB_PLUGIN_SOURCE'
    check(typeof includeWorkspace === 'boolean' && Array.isArray(plugins) && plugins.length <= 32 && new Set(plugins).size === plugins.length)
    for (const name of plugins) check(![self, 'dsh-lab-session-bridge', ...core].includes(packageName(name)))
    const from = plugins.length ? sourceFor(mainHome, sourceProfile, dir) : null
    code = 'LAB_RUNTIME_COPY'
    const out = writer(dir), profile = join(out.work, 'home/profiles/desktop'), modules = join(profile, 'node_modules')
    out.mkdir(modules)
    out.mkdir(join(out.work, 'project'))
    const dependencies = Object.create(null)
    if (includeWorkspace) {
      code = 'LAB_WORKSPACE_COPY'
      dependencies[self] = workspace(out, modules)
    }
    code = 'LAB_RUNTIME_COPY'
    out.tree(source.root, join(out.work, 'desktop'), desktopFile)
    out.tree(source.primary, join(out.work, 'primary'), () => true)
    code = 'LAB_PLUGIN_SOURCE'
    if (from) Object.assign(dependencies, selected(out, modules, from, plugins))
    const installed = Object.keys(dependencies)
    code = 'LAB_PROFILE_WRITE'
    out.writeProfile(profile, { name: 'dsh-profile-desktop', private: true, dependencies,
      dsh: { profile: { bundles: [...core, ...installed] } } })
    // A JSON sequence is valid YAML. Serialize new rows only, never the source AST.
    if (settings) out.writeProfile(profile, profileSettings.map(id => ({ id, config: settings[id] })), 'cordis.patch.yml')
    return { version: source.version, plugins: installed, ...out.totals() }
  } catch {
    // Never propagate raw EACCES paths, malformed JSON or manifest data.
    throw Object.assign(Error(code), { code })
  }
}
