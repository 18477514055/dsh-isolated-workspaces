// One exceptional *source* is allowed: the original, explicitly shared palette.
// The junction is evidence of consent, never a path through which we open data.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { getYamlModule, isValidSpaceId, resolveSpaceHome } from './paths.js'
import { portableValue } from './plugin-settings.js'
import { activeHubId } from './companion.js'

const OLD = 'dsh-prompt-palette'
const LIMIT = 8 * 1024 * 1024
const digest = value => createHash('sha256').update(value).digest('hex')
const fingerprintOf = (...values) => digest(JSON.stringify(values))
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const stat = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
const identity = st => `${st.dev}:${st.ino}:${st.birthtimeNs}`
const stamp = st => fingerprintOf(identity(st), String(st.size), String(st.mtimeNs))
const text = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes)
const json = file => JSON.parse(text(file.bytes))
const same = (a,b) => path.relative(a,b) === ''
class Blocked extends Error {}
function check(ok, code = 'unsafe_path') { if (!ok) throw new Blocked(code) }

// No recursive mkdir or existsSync: a dangling junction is not a missing path.
function directory(dir, create = false) {
  let current = path.parse(dir).root
  for (const name of dir.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, name)
    let st = stat(current)
    if (!st && create) {
      try { fs.mkdirSync(current, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
      st = stat(current)
    }
    if (!st) return false
    check(st.isDirectory() && !st.isSymbolicLink())
  }
  check(same(fs.realpathSync.native(dir),dir))
  return true
}

function regular(file, limit = LIMIT) {
  if (!directory(path.dirname(file))) return null
  const st = stat(file)
  if (!st) return null
  check(st.isFile() && st.nlink === 1n && st.size <= BigInt(limit))
  return st
}

// Bound the actual read, even if the file grows after lstat. Re-check the
// descriptor and the path, including for files opened on Windows (no NOFOLLOW).
function read(file, limit) {
  const st = regular(file, limit)
  if (!st) return null
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const verify = s => check(s?.isFile() && s.nlink === 1n && stamp(s) === stamp(st), 'changed')
    verify(fs.fstatSync(fd, { bigint: true }))
    const bytes = Buffer.alloc(Number(st.size))
    for (let i = 0; i < bytes.length;) {
      const n = fs.readSync(fd, bytes, i, bytes.length - i, i)
      check(n > 0, 'changed')
      i += n
    }
    verify(fs.fstatSync(fd, { bigint: true }))
    verify(regular(file, limit))
    return { bytes, stamp: stamp(st), sha: digest(bytes) }
  } finally { fs.closeSync(fd) }
}

function consent(space, id, hub) {
  check(space?.id === id && !space.archived && space.isolationMode === 'normal', 'not_normal')
  const shared = space.sharedPluginData
  check(Array.isArray(shared) && shared.includes(OLD), 'not_shared')
  check(!['off',false].includes(space.instancePolicy?.features?.hub),'hub_inactive')
  return shared.includes(hub)
}

function checkProfile(pkg, patch, hub) {
  const bundles = pkg?.dsh?.profile?.bundles
  check(Array.isArray(bundles) && bundles.includes(hub) && !pkg.dshWorkspacesSuspended, 'hub_inactive')
  check(!bundles.includes(OLD), 'legacy_active')
  for (const map of [pkg.dshPrivatePlugins, pkg.dshOnlinePlugins, pkg.dshPoolPlugins]) {
    check(!map || !Object.hasOwn(map, OLD), 'private_legacy')
  }
  if (!patch) return
  const doc = getYamlModule()?.parseDocument(text(patch.bytes), { logLevel: 'silent' })
  check(doc && !doc.errors.length, 'invalid_profile')
  const rows = doc.toJS({ maxAliasCount: 50 }) ?? []
  check(Array.isArray(rows), 'invalid_profile')
  // A patch can add the legacy owner even though it isn't in bundles, or
  // redirect the hub away from this space. Never evaluate loader expressions.
  const entries = rows.flatMap(row => [...(Array.isArray(row?.insert) ? row.insert : []), row])
  const aliases = new Map(entries.filter(e => e?.name && e.id).map(e => [e.id,e.name]))
  for (const e of entries) {
    const name = e?.name || aliases.get(e?.id) || e?.id
    const disabled = e?.disabled === true || e?.enabled === false || e?.config?.enabled === false
    if (name === OLD) check(disabled, 'legacy_active')
    if (name === hub) check(!disabled && !e.config?.dataDir, 'hub_inactive')
    if (name === 'dsh-isolated-workspaces') check(!e.config?.safeMode, 'safe_mode')
  }
}

function locations(mainHome, space) {
  const id = space?.id
  check(isValidSpaceId(id) && id !== 'main' && path.isAbsolute(mainHome), 'invalid_space')
  const home = resolveSpaceHome(mainHome, id), data = path.join(home, 'plugin-data')
  const hub = activeHubId(home)
  check(hub, 'hub_inactive')
  consent(space,id,hub)
  const root = path.join(data, hub), prompts = path.join(root, 'prompts')
  const mainData = path.join(path.resolve(mainHome), 'plugin-data')
  return { id, hub, home, data, root, prompts, profile: path.join(home, 'profiles', 'web'),
    link: path.join(data, OLD), source: path.join(mainData, OLD), dst: path.join(prompts, 'prompts.json'),
    done: path.join(root, '.inherit-v1', 'prompts.prompts.json.done'),
    // Keep the existing 2.3 receipts authoritative for that generation only.
    audit: path.join(mainData, 'dsh-isolated-workspaces', hub==='dsh-session-hub'?'prompt-recovery':'prompt-recovery-axis', id) }
}

function authorize(p, space) {
  check(activeHubId(p.home)===p.hub,'hub_inactive')
  const requestedHubShare = consent(space, p.id,p.hub)
  const mirror = read(path.join(p.home, 'workspace.json'))
  check(mirror, 'missing_workspace')
  const mirroredHubShare = consent(json(mirror), p.id,p.hub)
  // The generator preserves an already-private hub directory even when its
  // sharing checkbox is on. Never materialize a missing directory in that case:
  // a later normal-mode start could legitimately create a junction there.
  const localHub = directory(p.root)
  check(localHub,'hub_not_local')
  const pkg = read(path.join(p.profile, 'package.json'))
  check(pkg, 'hub_inactive')
  const patch = read(path.join(p.profile, 'cordis.patch.yml'))
  checkProfile(json(pkg), patch,p.hub)
  check(directory(p.data), 'not_shared')
  const link = stat(p.link)
  check(link?.isSymbolicLink(), 'not_shared_link')
  const target = fs.readlinkSync(p.link)
  check(path.isAbsolute(target) && same(target, p.source) && directory(p.source) &&
    same(fs.realpathSync.native(p.link), p.source), 'wrong_link')
  const config = read(path.join(p.root, 'config.json'), 2 * 1024 * 1024)
  if (config) check(json(config)?.features?.prompts === true, 'prompts_disabled')
  const owner = p.hub==='dsh-session-hub' ? fingerprintOf(p.id,p.home,identity(stat(p.home))) :
    fingerprintOf(p.id,p.home,identity(stat(p.home)),p.hub,identity(stat(p.root)))
  const sharedHub = requestedHubShare || mirroredHubShare
  return { owner, sharedHub, access: fingerprintOf(owner, requestedHubShare, mirror.sha, pkg.sha, patch?.sha, config?.sha,
    sharedHub ? identity(stat(p.root)) : null,
    identity(stat(p.data)), identity(link), identity(stat(p.source))) }
}

function palette(source) {
  const doc = json(source), items = doc?.items
  const valid = condition => check(condition, 'invalid_palette')
  valid(Array.isArray(items) && items.length <= 500 && (doc.version === undefined || doc.version === 1))
  check(items.length, 'empty_palette')
  valid(Object.keys(doc).every(k => ['version','nextId','items'].includes(k)))
  const ids = new Set()
  for (const item of items) {
    valid(Number.isSafeInteger(item?.n) && item.n > 0 && item.n < Number.MAX_SAFE_INTEGER && !ids.has(item.n))
    ids.add(item.n)
    valid(typeof item.text === 'string' && item.text.trim() && item.text.length <= 20000)
    valid(Object.keys(item).every(k => ['n','text','createdAt','updatedAt'].includes(k)))
    for (const time of [item.createdAt,item.updatedAt]) {
      valid(time === undefined || (typeof time === 'string' && time.length <= 64 && Number.isFinite(Date.parse(time))))
    }
    check(portableValue(item) && !/\b(?:api[-_]?key|token|secret|password|authorization|cookie)\b["']?\s*[:=：]\s*\S/i.test(item.text), 'protected_palette')
  }
  valid(doc.nextId === undefined || (Number.isSafeInteger(doc.nextId) && doc.nextId > Math.max(...ids)))
  // Keep the original formatting for ordinary palette JSON. If duplicate keys
  // or noncanonical escape sequences prevent a lossless round-trip, write only
  // the validated values, never shadowed data from another field.
  const compact = text(source.bytes).replace(/"(?:[^"\\]|\\.)*"|\s+/g, s => s.startsWith('"') ? s : '')
  const bytes = compact === JSON.stringify(doc) ? source.bytes : Buffer.from(JSON.stringify(doc, null, 2))
  check(bytes.length <= LIMIT, 'invalid_palette')
  return { count: items.length, bytes }
}

// Private append-only write-ahead journal. A prepared record describes the
// absent destination and the exact new inode BEFORE publication. No payload,
// paths or selectable filenames. A crash or later deletion never triggers a
// second automatic import; manual actions always require a fresh preview.
function latest(p, owner) {
  if (!directory(p.audit)) return null
  const dir = fs.opendirSync(p.audit)
  let index = 0, count = 0
  try {
    for (let e; (e = dir.readSync());) {
      check(++count <= 1024, 'audit_limit')
      if (e.name === '.lock' || e.name.endsWith('.tmp')) continue
      check(/^\d{6}\.json$/.test(e.name) && e.isFile(), 'invalid_audit')
      index = Math.max(index, Number(e.name.slice(0,6)))
    }
  } finally { dir.closeSync() }
  if (!index) return null
  const file = read(recordPath(p, index), 4096), row = json(file)
  const { checksum, ...data } = row
  check(data.v === 1 && data.owner === owner && data.index === index && checksum === fingerprintOf(data) &&
    ['prepare','rollback'].includes(data.phase) && hash(data.target) && hash(data.sha) && hash(data.plan) &&
    (data.done === null || hash(data.done)) && Number.isInteger(data.count) && data.count > 0 && data.count <= 500, 'invalid_audit')
  return row
}

const recordPath = (p, index) => path.join(p.audit, `${String(index).padStart(6,'0')}.json`)

// A hard link publishes a complete file without replacing a concurrent save.
// Never unlink a path unless it still refers to our own staging inode.
function stage(dir, bytes, publish) {
  check(directory(dir))
  const tmp = path.join(dir, `.${randomUUID()}.tmp`)
  const fd = fs.openSync(tmp, 'wx', 0o600)
  const own = identity(fs.fstatSync(fd, { bigint:true }))
  try {
    try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    const st = regular(tmp)
    check(st && identity(st) === own && digest(bytes) === read(tmp).sha, 'changed')
    publish(tmp, stamp(st))
  } finally {
    if (directory(dir) && stat(tmp) && identity(stat(tmp)) === own) fs.unlinkSync(tmp)
  }
}

function append(p, plan, phase, target, done, action) {
  const prev = plan.last, index = (prev?.index || 0) + 1
  check(index < 1020, 'audit_limit')
  const data = { v:1, index, owner:plan.owner, phase, action, at:Date.now(), previous:prev?.checksum ?? null,
    plan:plan.fingerprint, before:phase === 'prepare' ? 'absent' : 'owned', done, target, sha:plan.sha, count:plan.count }
  const row = { ...data, checksum:fingerprintOf(data) }
  stage(p.audit, Buffer.from(JSON.stringify(row)), tmp => fs.linkSync(tmp, recordPath(p,index)))
  return row
}

function marker(p) {
  const st = regular(p.done, 0)
  return st ? stamp(st) : null
}

function inspect(p, space, bootstrap = false) {
  const { owner, access, sharedHub } = authorize(p, space)
  const last = latest(p, owner), done = marker(p)
  check(!regular(`${p.dst}.tmp`), 'save_pending')
  const current = regular(p.dst)
  const existing = reason => ({ status:'existing', count:0, reason, canUndo:false })
  if (current) {
    if (last?.phase !== 'prepare') return existing('local_file')
    if (stamp(current) !== last.target || read(p.dst).sha !== last.sha) return existing('local_changed')
    return { owner, last, done, status:'existing', count:last.count, reason:'owned', sha:last.sha,
      canUndo:true, fingerprint:fingerprintOf('rollback', last.checksum) }
  }
  if (bootstrap && last) return existing('previous_attempt')
  // An untouched hub receipt always wins. Only our explicit rollback of the
  // same file/receipt pair authorizes the UI to offer a new manual import.
  if (done && !(last?.phase === 'rollback' && last.done === done)) return existing('hub_receipt')
  const source = read(path.join(p.source,'prompts.json'))
  check(source, 'missing_palette')
  const { count, bytes } = palette(source), sha = digest(bytes)
  const fingerprint = fingerprintOf('apply', access, last?.checksum, done, source.stamp, source.sha, sha)
  return { owner, last, done, bytes, sha, count, fingerprint, sharedHub, status:'available', reason:last ? 'manual_only' : 'shared_palette' }
}

function result({ status, reason, count, fingerprint, canUndo = false }) {
  return { ok:true, status, count, reason, ...(fingerprint ? { fingerprint } : {}), canUndo }
}

function apply(p,space,plan,action) {
  check(directory(p.root), 'hub_not_local')
  if (!directory(p.prompts)) fs.mkdirSync(p.prompts,{ mode:0o700 })
  stage(p.prompts, plan.bytes, (tmp, target) => {
    const fresh = inspect(p,space,action === 'bootstrap')
    check(fresh.fingerprint === plan.fingerprint, 'changed')
    const receipt = append(p, plan, 'prepare', target, plan.done, action)
    // Revalidate after the durable before-image. The journal itself is the
    // only approved change at this point.
    const access = authorize(p,space).access, source = read(path.join(p.source,'prompts.json'))
    check(source && fingerprintOf('apply',access,plan.last?.checksum,marker(p),source.stamp,source.sha,plan.sha) === plan.fingerprint &&
      latest(p,plan.owner)?.checksum === receipt.checksum && !regular(`${p.dst}.tmp`) && !regular(p.dst) &&
      stamp(regular(tmp)) === target && read(tmp).sha === plan.sha, 'changed')
    fs.linkSync(tmp,p.dst)
  })
  const after = inspect(p,space)
  check(after.canUndo, 'changed')
  return result({ ...after, status:'applied', reason:'copied' })
}

function rollback(p,space,plan) {
  // Move first into a new, private directory. If a concurrent editor won the
  // race, restore its inode exclusively; never unlink the replacement at dst.
  const dir = fs.mkdtempSync(path.join(p.prompts,'.withdraw-')), held = path.join(dir,'prompts.json')
  let moved = false
  try {
    const fresh = inspect(p,space)
    check(fresh.canUndo && fresh.fingerprint === plan.fingerprint && directory(dir), 'changed')
    fs.renameSync(p.dst,held)
    moved = true
    const captured = read(held), done = marker(p)
    check(captured?.stamp === plan.last.target && captured.sha === plan.sha && !regular(p.dst) &&
      latest(p,plan.owner)?.checksum === plan.last.checksum, 'changed')
    append(p,plan,'rollback',captured.stamp,done,'rollback')
    const verified = read(held)
    check(verified?.stamp === captured.stamp && verified.sha === plan.sha, 'changed')
    fs.unlinkSync(held)
    moved = false
    return result({ status:'restored', count:plan.count, reason:done ? 'restored_done_kept' : 'restored' })
  } finally {
    if (moved && regular(held) && !regular(p.dst)) {
      fs.linkSync(held,p.dst)
      fs.unlinkSync(held)
    }
    try { fs.rmdirSync(dir) } catch { /* a competing save is retained, never recursively removed */ }
  }
}

// Check both sides of profile regeneration. It can create new shares, so the
// new profile alone cannot establish a legacy relationship.
export function priorPromptShare(mainHome, space) {
  try {
    const p = locations(mainHome,space)
    const {owner,sharedHub} = authorize(p,space)
    if (latest(p,owner) || marker(p) || regular(p.dst)) return null
    return fingerprintOf(owner, identity(stat(p.source)), sharedHub, sharedHub && identity(stat(p.root)))
  } catch { return null }
}

/** Synchronous API. Only the host's pre-start hook may request bootstrap. */
export function promptRecovery({ mainHome, space, action = 'preview', fingerprint } = {}) {
  try {
    check(['preview','apply','bootstrap','rollback'].includes(action), 'invalid_action')
    const p = locations(mainHome,space), plan = inspect(p,space,action === 'bootstrap')
    if (action === 'preview' || (action === 'bootstrap' && plan.status !== 'available')) return {...result(plan),providerId:p.hub}
    if (action !== 'bootstrap') check(hash(fingerprint) && fingerprint === plan.fingerprint, 'stale_preview')
    check(action === 'rollback' ? plan.canUndo : plan.status === 'available', 'not_available')
    check(directory(p.audit,true))
    const lock = path.join(p.audit,'.lock')
    fs.mkdirSync(lock, { mode:0o700 })
    try {
      const outcome=action === 'rollback' ? rollback(p,space,plan) : apply(p,space,plan,action)
      return {...outcome,providerId:p.hub}
    } finally { if (directory(p.audit)) fs.rmdirSync(lock) }
  } catch (e) {
    const reason = e instanceof Blocked ? e.message : 'invalid_or_inaccessible'
    return { ok:action === 'preview' || action === 'bootstrap', status:'unavailable', reason, count:0, canUndo:false }
  }
}
