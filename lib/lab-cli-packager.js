/** Business CLIs are immutable snapshots, not links back into disposable work/.
 * Author contract: ESM default/runBusiness, Node builtins and relative local
 * imports. Vendor third-party libraries; declare data files in includePaths.
 * Re-run package_cli to publish a new snapshot at the same command path. */
import fs from 'node:fs'
import path from 'node:path'
import { isBuiltin } from 'node:module'
import { isUtf8 } from 'node:buffer'
import { parse } from 'acorn'
import { safeRemoveDir, writeJsonAtomic } from './fs-utils.js'
import { check, child, digest, directory, ensureSpace, ioError, readFile, readJson, relativeName, stat, writeNew } from './lab-artifact-files.js'

const modes = new Set(['oneshot', 'daemon', 'async', 'interactive'])
const kind = 'dsh-lab-business-cli'
const invalid = 'LAB_CLI_MANIFEST'
const conflict = 'LAB_CLI_CONFLICT'
const missing = 'LAB_CLI_DEPENDENCY'
const limit = 64 * 1024 ** 2
const json = obj => JSON.stringify(obj, null, 2) + '\n'
const runtime = { node: '>=20.0.0', plugin: 'dsh-isolated-workspaces', dependencies: 'Node builtins + bundled local files' }

function nameOf(name) {
  const value = String(name || '').trim().toLowerCase()
  check(/^[a-z][a-z0-9_-]{1,47}$/.test(value) && !/^(?:con|prn|aux|nul|com\d|lpt\d|constructor)$/.test(value), 'LAB_CLI_NAME')
  return value
}

function asset(rel) {
  relativeName(rel)
  check(!rel.split('/').some(p => p.startsWith('.') || /^(?:node_modules|sessions?|storages?|plugin-data|private|auth|oauth|accounts?|cookies?|vault|secrets?|credentials?|passwords?|tokens?|api[-_]?keys?|id_rsa|id_ed25519)(?:\.|$)/i.test(p)) &&
    !/\.(?:env|db|sqlite3?|log|pem|pfx|key|bak)(?:\.|$)/i.test(rel), 'LAB_CLI_PRIVATE')
  return rel
}

function publicContent(data) {
  check(isUtf8(data) && !data.includes(0), 'LAB_CLI_ASSET_FORMAT')
  const text = data.toString('utf8')
  check(!/(?:-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{12,}|\bbearer\s+[\w.+/=-]{8,}|\b(?:https?|socks5):\/\/[^\s/@:]+:[^\s/@]+@|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+|["']?(?:api[-_]?key|access[-_]?token|secret|password|credentials?|grants|grantId)["']?\s*[:=]\s*["'`[{])/i.test(text), 'LAB_CLI_PRIVATE')
  return text
}

function describe(spec) {
  const { cliName, mode = 'oneshot', description = '', argsSpec = [], entryScript, includePaths = [] } = spec
  check(modes.has(mode), 'LAB_CLI_MODE')
  check(Array.isArray(argsSpec) && argsSpec.length <= 128 && Array.isArray(includePaths) && includePaths.length <= 512, invalid)
  check(typeof description === 'string' && !/[\x00-\x1f]/.test(description) && /\.[cm]?js$/i.test(entryScript), invalid)
  const result = { cliName: nameOf(cliName), mode, description: description.slice(0, 240), entryScript: asset(entryScript),
    includePaths: includePaths.map(asset), argsSpec: argsSpec.map(a => {
      check(typeof a?.name === 'string' && /^[a-zA-Z][\w-]{0,63}$/.test(a.name) && typeof (a.description ?? '') === 'string' && !/[\x00-\x1f]/.test(a.description || ''), invalid)
      return { name: a.name, description: (a.description || '').slice(0, 320) }
    }) }
  publicContent(Buffer.from(json(result)))
  return result
}

// Never import the author's code into the manager. Parse dependency edges and
// reject non-literal module references rather than guessing what to preserve.
function dependencies(source, rel) {
  let root
  try { root = parse(source, { ecmaVersion: 'latest', sourceType: rel.endsWith('.cjs') ? 'script' : 'module', allowHashBang: true }) }
  catch { check(false, 'LAB_CLI_SYNTAX') }
  const todo = [root], files = []
  while (todo.length) {
    const n = todo.pop()
    if (!n || typeof n !== 'object') continue
    const requires = n.type === 'CallExpression' && n.callee?.name === 'require'
    const assetUrl = n.type === 'NewExpression' && n.callee?.name === 'URL' && n.arguments[1]?.object?.type === 'MetaProperty'
    if (requires || assetUrl || ['ImportExpression', 'ImportDeclaration', 'ExportAllDeclaration'].includes(n.type) || (n.type === 'ExportNamedDeclaration' && n.source)) {
      const spec = (requires || assetUrl ? n.arguments[0] : n.source)?.value
      check(typeof spec === 'string', missing)
      if (!isBuiltin(spec)) {
        check((/^\.{1,2}\//.test(spec) || (assetUrl && !/^[a-z]+:|^\//i.test(spec))) && !/[\\%?#]/.test(spec), missing)
        const dep = path.posix.join(path.posix.dirname(rel), spec)
        files.push(asset(dep))
      }
    }
    for (const v of Object.values(n)) if (v && typeof v === 'object') todo.push(v)
  }
  return files
}

function collect(root, spec) {
  const queue = [spec.entryScript, ...spec.includePaths], files = new Map()
  let bytes = 0
  for (const rel of queue) {
    if (files.has(rel)) continue
    const file = child(root, rel)
    const data = readFile(file, 16 * 1024 ** 2, rel === spec.entryScript ? 'LAB_CLI_ENTRY_MISSING' : missing)
    const source = publicContent(data)
    bytes += data.length
    check(bytes <= limit && files.size < 1024, 'LAB_ARTIFACT_LIMIT')
    files.set(rel, data)
    if (/\.[cm]?js$/i.test(rel)) queue.push(...dependencies(source, rel))
  }
  return files
}

function inventory(files) {
  return [...files].map(([file, data]) => ({ file, size: data.length, sha256: digest(data) }))
}

function validate(root, manifest) {
  check(manifest?.schema === 2 && manifest.kind === kind && Array.isArray(manifest.files), invalid)
  const spec = describe(manifest), files = collect(root, spec)
  check(JSON.stringify(inventory(files)) === JSON.stringify(manifest.files), 'LAB_CLI_INTEGRITY')
  return { spec, files }
}

function wrapper(manifest, home) {
  return `#!/usr/bin/env node
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { authorizeLabCall, resolveCallerAppIdentity } from ${JSON.stringify(new URL('./lab-auth.js', import.meta.url).href)}
const m = ${JSON.stringify(manifest)}
const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log(m.cliName + ' — ' + m.description + '\\nUsage: ' + m.cliName + ' [--json] [--help] [--version] [business args...]')
  console.log('Lab: ' + m.labId + ' | Mode: ' + m.mode + ' | Management Isolated: true')
  for (const a of m.argsSpec) console.log('  --' + a.name + ': ' + a.description)
  process.exit(0)
}
if (args.includes('--version')) { console.log(m.cliName + ' ' + m.createdAt); process.exit(0) }
const decision = await authorizeLabCall({ mainHome: ${JSON.stringify(home)}, appIdentity: await resolveCallerAppIdentity(),
  action: 'business-cli:' + m.cliName, labId: m.labId, labName: m.labName, approvedVia: 'business-cli-terminal' })
if (!decision.approved) {
  console.error(JSON.stringify({ ok: false, code: decision.timedOut ? 'LAB_AUTH_TIMEOUT' : 'LAB_AUTH_DENIED', labId: m.labId }))
  process.exit(2)
}
const workDir = fileURLToPath(new URL('./work/', import.meta.url))
const mod = await import(pathToFileURL(path.join(workDir, m.entryScript)).href)
const handler = typeof mod.default === 'function' ? mod.default : mod.runBusiness
if (typeof handler !== 'function') { console.error(JSON.stringify({ ok: false, code: 'LAB_CLI_NO_HANDLER' })); process.exit(1) }
const result = await handler({ args, labId: m.labId, mode: m.mode, workDir })
console.log(JSON.stringify({ ok: true, cli: m.cliName, labId: m.labId, mode: m.mode, result }))
`
}

function snapshot(labDir, cliName, labId) {
  const name = nameOf(cliName)
  const root = directory(path.join(directory(labDir), 'deliverables', 'cli', name))
  const manifest = readJson(child(root, 'cli.manifest.json'))
  check(manifest.cliName === name && (!labId || manifest.labId === labId), invalid)
  const work = directory(path.join(root, 'work'))
  check(readFile(child(work, 'package.json')).toString() === moduleMarker, 'LAB_CLI_INTEGRITY')
  const result = validate(work, manifest)
  for (const ext of ['mjs', 'cmd']) {
    check(digest(readFile(child(root, `${name}.${ext}`))) === manifest.launchers?.[ext], 'LAB_CLI_INTEGRITY')
  }
  return result
}

export function verifyCliSnapshots(labDir, meta) {
  const root = child(labDir, 'deliverables')
  const cli = path.join(root, 'cli')
  const names = new Set((meta.cliEntries || []).map(c => nameOf(c.cliName)))
  if (stat(root) && stat(cli)) for (const name of fs.readdirSync(directory(cli))) names.add(nameOf(name))
  for (const name of names) snapshot(labDir, name, meta.id)
  return [...names]
}

function writeFiles(root, files) {
  ensureSpace(root, [...files.values()].reduce((s, data) => s + data.length, 0))
  for (const [rel, data] of files) writeNew(child(root, rel, true), data)
}

const moduleMarker = '{"private":true,"type":"module"}\n'

function publish({ mainHome, labDir, meta, registerShort }, spec, files) {
  const home = directory(mainHome), name = spec.cliName
  const parent = directory(path.join(directory(labDir), 'deliverables', 'cli'), true)
  const out = path.join(parent, name)
  const existing = stat(out)
  if (existing) {
    check(existing.isDirectory(), conflict)
    const old = readJson(child(out, 'cli.manifest.json'))
    // A broken or pre-snapshot package must be repairable. Retain its entire
    // directory, and never replace an unrelated command just because it exists.
    check([1, 2].includes(old.schema) && old.kind === kind && old.cliName === name && old.labId === meta.id, conflict)
  }
  const temp = fs.mkdtempSync(path.join(parent, '.package-'))
  const staged = path.join(temp, 'new'), previous = path.join(temp, 'previous')
  const executableMjs = path.join(out, `${name}.mjs`), executableCmd = path.join(out, `${name}.cmd`)
  let committed = false, shortRegistration = null
  try {
    const manifest = { schema: 2, kind, ...spec, labId: meta.id, labName: meta.name || meta.id,
      managementIsolated: true, createdAt: new Date().toISOString(), requiredRuntime: runtime, files: inventory(files) }
    const mjs = wrapper(manifest, home), cmd = `@echo off\r\nnode "%~dp0${name}.mjs" %*\r\n`
    manifest.launchers = { mjs: digest(mjs), cmd: digest(cmd) }
    const root = directory(path.join(staged, 'work'), true)
    writeNew(path.join(root, 'package.json'), moduleMarker)
    writeFiles(root, files)
    validate(root, manifest)
    writeNew(path.join(staged, `${name}.mjs`), mjs, 0o755)
    writeNew(path.join(staged, `${name}.cmd`), cmd)
    writeNew(path.join(staged, 'cli.manifest.json'), json(manifest))
    if (existing) fs.renameSync(out, previous)
    fs.renameSync(staged, out)
    committed = true
    snapshot(labDir, name, meta.id)
    if (registerShort === true || meta.cliEntries?.some(c => c.cliName === name && c.registeredShort)) {
      shortRegistration = registerShortCommand({ mainHome: home, cliPath: executableMjs, commandName: name, labId: meta.id })
    }
  } catch (e) {
    if (committed) fs.renameSync(out, staged)
    if (stat(previous)) fs.renameSync(previous, out)
    safeRemoveDir(temp)
    throw e
  }
  // The previous directory may contain user-supplied output: retain it outside
  // the active snapshot namespace. Never recursively delete arbitrary additions.
  const previousDir = existing ? path.join(path.dirname(parent), path.basename(temp)) : null
  if (existing) fs.renameSync(temp, previousDir)
  else safeRemoveDir(temp)
  return { ok: true, cliName: name, mode: spec.mode, deliverableDir: out, executableMjs, executableCmd,
    manifestPath: path.join(out, 'cli.manifest.json'), shortRegistration, previousDir }
}

export function packageLabCli(options = {}) {
  try {
    const { labDir, meta, entryScript = 'project/cli-entry.mjs', includePaths = [] } = options
    const external = meta.ownership === 'external' || meta.kind === 'external'
    const root = directory(external ? meta.externalPath : path.join(directory(labDir), 'work', 'project'))
    function local(value) {
      check(typeof value === 'string')
      const rel = value.replaceAll('\\', '/').replace(/^\.\//, '')
      if (external && rel === 'project/cli-entry.mjs' && stat(path.join(root, 'cli-entry.mjs'))?.isFile()) return 'cli-entry.mjs'
      if (external && rel.startsWith('project/') && stat(path.join(root, 'project'))?.isDirectory() && stat(child(root, rel))) return rel
      check(external || rel.startsWith('project/'))
      return rel.replace(/^project\//, '')
    }
    check(Array.isArray(includePaths), invalid)
    const spec = describe({ ...options, description: options.description || meta.purpose || meta.name || '',
      entryScript: local(entryScript), includePaths: includePaths.map(local) })
    const files = collect(root, spec)
    // Preserve the `work/project` layout expected by author business handlers.
    const project = rel => 'project/' + rel
    const packaged = { ...spec, entryScript: project(spec.entryScript), includePaths: spec.includePaths.map(project) }
    return publish(options, packaged, new Map([...files].map(([rel, data]) => [project(rel), data])))
  } catch (e) { ioError(e, 'LAB_CLI_PACKAGE') }
}

export function exportPortableCliBundle({ labDir, cliName, destDir } = {}) {
  try {
    const { spec, files } = snapshot(labDir, cliName)
    check(path.isAbsolute(destDir))
    const target = path.resolve(destDir)
    const rel = path.relative(labDir, target)
    check(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel), conflict)
    const parent = directory(path.dirname(target), true)
    const existing = stat(target)
    if (existing) check(existing.isDirectory() && !fs.readdirSync(target).length, conflict)
    const portableManifest = { schema: 2, kind, ...spec, portable: true, authorizationIncluded: false,
      reauthorizeOnTargetRequired: true, requiredRuntime: runtime, exportedAt: new Date().toISOString(), files: inventory(files) }
    const tmp = fs.mkdtempSync(path.join(parent, '.export-'))
    try {
      writeFiles(tmp, files)
      writeNew(path.join(tmp, 'portable-cli.json'), json(portableManifest))
      validate(tmp, portableManifest)
      if (existing) {
        // Preserve an existing empty destination's ACL, ownership and identity.
        check(!fs.readdirSync(directory(target)).length, conflict)
        fs.renameSync(path.join(tmp, 'project'), path.join(target, 'project'))
        fs.renameSync(path.join(tmp, 'portable-cli.json'), path.join(target, 'portable-cli.json'))
        fs.rmdirSync(tmp)
      } else {
        check(!stat(target), conflict)
        fs.renameSync(tmp, target)
      }
    } catch (e) { safeRemoveDir(tmp); throw e }
    return { ok: true, destDir: target, portableManifest }
  } catch (e) { ioError(e, 'LAB_CLI_EXPORT') }
}

export function importPortableCliBundle(options = {}) {
  try {
    const root = directory(options.srcDir)
    const manifest = readJson(child(root, 'portable-cli.json'))
    check(manifest.portable === true && manifest.authorizationIncluded === false && manifest.reauthorizeOnTargetRequired === true, invalid)
    const { files, spec } = validate(root, manifest)
    for (const file of files.keys()) check(file.startsWith('project/'), invalid)
    // Rebuild wrappers locally, never copy an incoming launcher, grant or lab ID.
    return publish(options, spec, files)
  } catch (e) { ioError(e, 'LAB_CLI_IMPORT') }
}

function registry(mainHome, action) {
  try {
    const bin = directory(path.join(directory(mainHome), 'bin'), true)
    const file = child(bin, '.lab-cli-registry.json'), lock = child(bin, '.lab-cli-registry.lock')
    try { fs.mkdirSync(lock) } catch { check(false, 'LAB_CLI_REGISTRY_BUSY') }
    try {
      const reg = stat(file) ? readJson(file) : { schema: 1, commands: {} }
      check(reg.schema === 1 && reg.commands && typeof reg.commands === 'object' && !Array.isArray(reg.commands), invalid)
      return action(bin, reg.commands, () => writeJsonAtomic(file, reg))
    } finally { fs.rmdirSync(lock) }
  } catch (e) { ioError(e, 'LAB_CLI_REGISTRY') }
}

function launchers(bin, name, cliPath) {
  check(path.isAbsolute(cliPath) && !/["\r\n]/.test(cliPath))
  // Keep the batch file ASCII even when the user's home contains CJK text.
  const relative = path.relative(bin, cliPath)
  const cmdTarget = !path.isAbsolute(relative) && /^[\x20-\x7e]+$/.test(relative)
    ? '%~dp0' + relative.replaceAll('/', '\\').replaceAll('%', '%%') : cliPath.replaceAll('%', '%%')
  return [
    [child(bin, `${name}.cmd`), `@echo off\r\nsetlocal DisableDelayedExpansion\r\nnode "${cmdTarget}" %*\r\n`, `@echo off\r\nnode "${cliPath}" %*\r\n`],
    [child(bin, name), `#!/usr/bin/env sh\nexec node '${cliPath.replaceAll("'", "'\\''")}' "$@"\n`, `#!/usr/bin/env sh\nexec node "${cliPath}" "$@"\n`],
  ]
}

export function registerShortCommand({ mainHome, cliPath, commandName, labId } = {}) {
  const name = nameOf(commandName)
  return registry(mainHome, (bin, commands, save) => {
    const pair = launchers(bin, name, cliPath), existing = commands[name]
    check(!existing || (existing.labId === labId && existing.cliPath === cliPath), conflict)
    const created = []
    try {
      for (const [file, body, legacy] of pair) {
        if (stat(file)) check(existing && [body, legacy].includes(readFile(file).toString()), conflict)
        else { writeNew(file, body, 0o755); created.push(file) }
      }
      const [cmdFile, shFile] = pair.map(([f]) => f)
      commands[name] = { commandName: name, labId, cliPath, cmdFile, shFile, registeredAt: new Date().toISOString() }
      save()
      return { ok: true, commandName: name, binDir: bin, cmdFile, shFile }
    } catch (e) { for (const f of created) fs.unlinkSync(f); throw e }
  })
}

export function unregisterShortCommand({ mainHome, commandName, labId } = {}) {
  const name = nameOf(commandName)
  return registry(mainHome, (bin, commands, save) => {
    const rec = commands[name]
    if (!rec || (labId && rec.labId !== labId)) return { ok: true, removed: false }
    const pair = launchers(bin, name, rec.cliPath).filter(([file]) => stat(file))
    for (const [file, body, legacy] of pair) check([body, legacy].includes(readFile(file).toString()), conflict)
    for (const [file] of pair) fs.unlinkSync(file)
    delete commands[name]
    save()
    return { ok: true, removed: true, commandName: name }
  })
}
