// Hall-only, opt-in shared resource updater. No caller-supplied package names,
// source URLs, activity flags, installation tokens or host lifecycle commands.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { writeJsonAtomic } from './fs-utils.js'
import { compare, version } from './hall/updates-package.js'
import { npmInfo } from './online-net.js'
import { resourceId } from './resource-inventory.js'
import { validPoolPluginName } from './pool-plugin.js'
import { managedRelease } from './pool-installer.js'
import { ensurePoolRoot, withPoolPackageLock } from './pool-store.js'
import { desktopPackage, desktopIdle, upgradeDesktop, desktopRestorePlan, rollbackDesktop, UnsupportedDesktopLock, ModifiedDesktopPackage } from './pool-updates-main.js'

const interval = 6 * 60 * 60 * 1000
const stat = p => fs.lstatSync(p, { throwIfNoEntry: false })
const hash = (...args) => createHash('sha256').update(JSON.stringify(args)).digest('hex')
const plain = x => !!x && typeof x === 'object' && !Array.isArray(x)
const validHash = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const sources = ['https://registry.npmjs.org', 'https://registry.npmmirror.com']
const kinds = ['plugin', 'mcp', 'skill']
const eligible = row => kinds.includes(row?.kind) && ['main', 'pool'].includes(row.sourceId) &&
  (row.kind !== 'plugin' || validPoolPluginName(row.name)) &&
  (row.kind === 'mcp' && row.sourceId === 'pool' ? /^pool:mcp:[A-Za-z0-9_-]{1,32}$/.test(row.id) :
    row.id === resourceId(row.sourceId, row.kind, row.name))
const validVersion = (item, v) => item.kind === 'skill' ? typeof v === 'string' && /^[a-f0-9]{40}$/.test(v) : !!version(v)
const available = (item, v) => validVersion(item, v) && validVersion(item, item.current) &&
  (item.kind === 'skill' ? item.current !== v : compare(v, item.current) > 0)
const errors = {
  forbidden: '仅限大厅人工操作 / Hall operator required',
  busy: '另一个更新操作正在执行，请稍后重试 / Another update is running; retry shortly',
  stale: '来源、版本或授权已变，请重新检查 / Source, version or approval changed; check again',
  lookup: '未能核实发行版本，请检查来源后重试 / Could not verify the release; check its source and retry',
  rollback: '回滚未完成，请核对当前文件、归档与锁文件 / Rollback incomplete; check current files, archive and locks',
  origin: '包名、仓库、注册源或摘要不一致，未更新 / Package, repository, registry or integrity mismatch',
  modified: '本地文件与同版本发行包不同，未覆盖。请先核对并备份本地改动。 / Local files differ from the published version. Review and back up local edits before updating.',
  lock: '锁文件、虚拟仓或依赖图不兼容，未切换；请用原包管理器更新 / Incompatible lockfiles, virtual store or dependencies; use the original package manager',
  install: '更新未完成；请核对本地改动、依赖、兼容性及备份后重试 / Update incomplete; check local edits, dependencies, compatibility and backups before retrying',
  storage: '更新状态不可用，请检查资源池目录 / Update state unavailable; check the pool directory',
}
class Failure extends Error {}
const requireOk = (value, code = 'stale') => { if (!value) throw new Failure(code) }
const codeOf = (e, fallback) => e instanceof Failure ? e.message : fallback
const fail = code => ({ ok: false, code, error: errors[code] })

function readState(home) {
  const root = ensurePoolRoot(home, false)
  if (!root) return { schema: 1, rows: {} }
  const file = path.join(root, 'plugin-updates.json'), s = stat(file)
  if (!s) return { schema: 1, rows: {} }
  requireOk(s.isFile() && s.nlink === 1 && s.size < 4 * 1024 * 1024, 'storage')
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  requireOk(state?.schema === 1 && plain(state.rows), 'storage')
  return state
}

// Serialize across Hall windows and processes, but never hold the package
// writer's synchronous lock while the installer is staging or publishing.
function lease(home) {
  const nonce = randomUUID()
  const file = withPoolPackageLock(home, root => {
    const file = path.join(root, 'plugin-updates.lock'), s = stat(file)
    if (s) {
      requireOk(s.isFile() && s.nlink === 1 && s.size < 512, 'busy')
      const { pid } = JSON.parse(fs.readFileSync(file, 'utf8'))
      requireOk(Number.isSafeInteger(pid) && pid > 0, 'busy')
      try { process.kill(pid, 0); throw new Failure('busy') } catch (err) { requireOk(err.code === 'ESRCH', 'busy') }
      fs.unlinkSync(file)
    }
    fs.writeFileSync(file, JSON.stringify({ nonce, pid: process.pid }), { flag: 'wx', mode: 0o600 })
    return file
  })
  const verify = () => {
    requireOk(ensurePoolRoot(home, false) === path.dirname(file) && stat(file)?.isFile() &&
      JSON.parse(fs.readFileSync(file, 'utf8')).nonce === nonce, 'busy')
  }
  return {
    verify,
    save(state) {
      verify()
      requireOk(Buffer.byteLength(JSON.stringify(state, null, 2)) < 4 * 1024 * 1024 - 1, 'storage')
      writeJsonAtomic(path.join(path.dirname(file), 'plugin-updates.json'), state)
    },
    release() { verify(); fs.unlinkSync(file) },
  }
}

function describe(env, row, pool) {
  const item = { id: row.id, kind: row.kind, sourceId: row.sourceId, name: row.name, current: version(row.version) ? row.version : '' }
  if (row.sourceId === 'main') {
    if (item.kind !== 'plugin') return item
    try {
      const desktop = desktopPackage(env.mainHome, row.name)
      if (desktop.local.version === item.current) item.stamp = desktop.stamp
    } catch { /* Local, linked, incomplete or not a DSH plugin. No online lookup. */ }
    return item
  }
  const entry = pool[item.id], release = managedRelease(entry)
  if (!release || entry.name !== item.name || entry.kind !== item.kind || entry.version !== row.version) return item
  Object.assign(item, release, { entry, pending: entry.pendingUpdate })
  if (entry.kind === 'plugin') {
    const meta = entry.payload.sourceMeta, pkg = entry.payload.poolPackage
    item.legacy = hash(item.id, entry.createdAt, item.current, pkg.versionId, pkg.hash, meta.registry, meta.integrity, meta.repository)
    item.legacyOrigin = origin(meta)
  }
  return item
}

function catalog(env) {
  const pool = env.center.internal.snapshot().entries
  return env.center.list({ human: true }).filter(eligible).map(row => describe(env, row, pool))
}

function record(item, state) {
  const saved = state.rows[item.id]
  if (!item.stamp) return {}
  if (!plain(saved)) return { stamp: item.stamp, auto: state.categories[item.kind], origin: item.origin }
  if (item.legacy && saved.stamp === item.legacy && saved.origin === item.legacyOrigin)
    return { stamp: item.stamp, auto: saved.auto === true, origin: item.origin }
  // An id can be removed and re-used. Never transfer an opt-in to a different
  // incarnation, even when the default for brand new items is on.
  if (saved.stamp !== item.stamp) return { stamp: item.stamp, auto: false, origin: item.origin }
  return { ...saved }
}
function list(items, state) {
  return items.map(item => {
    const { id, name, sourceId, kind, current, stamp } = item, saved = record(item, state)
    const latest = validVersion(item, saved.latest) ? saved.latest : ''
    const target = item.pending?.payload?.sourceMeta?.commit || item.pending?.version
    const pending = item.pending ? (validVersion(item, target) ? target : '…') : ''
    return { id, name, sourceId, kind, current, stamp, latest, pending,
      available: !!(stamp && validHash(saved.proof) && available(item, latest)),
      checkedAt: Number.isSafeInteger(saved.checkedAt) ? saved.checkedAt : null,
      proof: validHash(saved.proof) ? saved.proof : undefined,
      auto: saved.auto === true, queued: !!saved.queued, applied: saved.applied === true,
      error: Object.hasOwn(errors, saved.error) ? errors[saved.error] : undefined,
      backupId: typeof saved.backupId === 'string' && /^[a-f0-9-]{36}$/.test(saved.backupId) ? saved.backupId : undefined }
  })
}

function checkInfo(item, info, expected) {
  requireOk(info?.source === item.name && version(info.version) && (!expected || expected === info.version) &&
    sources.includes(info.registry) && info.dsh?.bundle?.patch && /^sha512-[a-zA-Z0-9+/]{86}==$/.test(info.integrity), 'lookup')
}
const origin = meta => hash(meta.registry, (meta.repository || '').toLowerCase())
const proof = (item, info) => hash(item.id, item.stamp, info.version, info.integrity, origin(info))
async function resolve(env, item, saved, exact, signal) {
  const lookup = env.npmInfo || npmInfo
  const info = await lookup(item.name, exact || 'latest', { signal })
  checkInfo(item, info, exact)
  const old = await lookup(item.name, item.current, { signal })
  checkInfo(item, old, item.current)
  requireOk(origin(old) === origin(info) && (!saved.origin || saved.origin === origin(info)) &&
    (item.current !== info.version || old.integrity === info.integrity), 'origin')
  return { old, info }
}

function initialize(state) {
  state.categories = Object.fromEntries(kinds.map(kind => [kind, state.categories?.[kind] === true]))
  if (!Array.isArray(state.history)) state.history = []
  return state
}

function eventFor(item, to, auto, operation = 'update') {
  const { id, name, kind, sourceId, current: from, stamp: beforeStamp } = item
  return { key: randomUUID(), id, name, kind, sourceId, from, to, auto, operation, beforeStamp }
}

function archiveOf(item, event) {
  const e = item.entry
  return e?.versions?.find(v => (!event.archiveId || event.archiveId === v.archiveId) &&
    managedRelease({ ...v, id: e.id, name: e.name, kind: e.kind, createdAt: e.createdAt,
      managedBy: e.managedBy, scopedProtocol: e.scopedProtocol })?.stamp === event.beforeStamp)
}

function note(state, event, after) {
  if (after) {
    event.afterStamp = after.stamp
    if (event.operation === 'update') event.archiveId = archiveOf(after, event)?.archiveId
  }
  state.history.unshift({ ...event, at: event.at || Date.now(), ok: !!after })
  state.history.length = Math.min(state.history.length, 400)
}

function finish(state, next, after, event) {
  note(state, event, after)
  next.stamp = after.stamp; next.applied = true; next.head = event.key
  if (event.operation === 'rollback') {
    next.skip = event.from
    next.checkedAt = 0
    delete next.backupId
  } else {
    if (next.skip === after.current) delete next.skip
    delete next.retry
  }
  next.latest = after.current
  delete next.proof; delete next.waiting; delete next.event
}

// The resource center owns pending changes. Only report a switch as complete
// once its exact immutable artifact is active; list() projects this read-only.
function reconcile(items, state) {
  let changed = false
  for (const item of items) {
    const saved = state.rows[item.id]
    if (!saved?.waiting || !saved.event || item.pending) continue
    changed = true
    if (item.stamp && saved.waiting === item.versionId && saved.origin === item.origin && saved.event.to === item.current) {
      const at = Date.parse(item.entry.updatedAt)
      if (Number.isSafeInteger(at)) saved.event.at = at
      finish(state, saved, item, saved.event)
    } else {
      note(state, saved.event)
      delete saved.waiting; delete saved.event; saved.error = 'stale'
    }
  }
  return changed
}

function canRestore(env, item, event, saved) {
  if (!item?.stamp || !event.ok || event.operation !== 'update' || event.afterStamp !== item.stamp ||
      event.to !== item.current || event.key !== saved?.head || item.pending || saved.queued || saved.waiting) return false
  if (item.sourceId === 'pool') return !!event.archiveId && !!archiveOf(item, event)
  try { desktopRestorePlan(env.mainHome, item, event); return true } catch { return false }
}

function history(env, items, state) {
  const byId = new Map(items.map(i => [i.id, i]))
  return state.history.filter(plain).map(event => {
    const { key, id, name, kind, sourceId, at, from, to, auto, operation, ok } = event
    return { key, id, name, kind, sourceId, at, from, to, auto, operation, ok,
      canRollback: canRestore(env, byId.get(id), event, state.rows[id]) }
  })
}

// Also retain the exact before/after pair for a natively approved conversation
// batch. The caller owns approval and the installer owns proof and publication.
export async function journalManagedUpdate(env, id, latest, publish) {
  const lock = lease(env.mainHome)
  try {
    const state = initialize(readState(env.mainHome)), items = catalog(env)
    reconcile(items, state)
    const item = items.find(i => i.id === id)
    requireOk(item?.stamp && item.sourceId === 'pool' && !item.pending && available(item, latest))
    const event = eventFor(item, latest, false), saved = record(item, state)
    try {
      const result = await publish()
      const after = catalog(env).find(i => i.id === id)
      requireOk(after?.origin === item.origin && result.id === id && result.versionId, 'install')
      if (result.deferred && after.pending) {
        saved.waiting = result.versionId; saved.event = event
      } else {
        requireOk(after.versionId === result.versionId && after.current === latest, 'install')
        finish(state, saved, after, event)
      }
      saved.checkedAt = Date.now(); delete saved.error
      state.rows[id] = saved
      lock.save(state)
      return result
    } catch (err) {
      if (!event.afterStamp) { note(state, event); lock.save(state) }
      throw err
    }
  } finally { lock.release() }
}

export function createPoolUpdates(env) {
  const home = env.mainHome, controller = new AbortController(), { signal } = controller
  let timer, running = false, stopped = false
  const snapshot = state => {
    const items = catalog(env)
    reconcile(items, state)
    return { ok: true, items: list(items, state), categories: state.categories, history: history(env, items, state), running }
  }
  function fresh(item) {
    const row = env.center.get(item.id, { human: true })
    requireOk(eligible(row))
    return describe(env, row, item.sourceId === 'pool' ? env.center.internal.snapshot().entries : {})
  }

  function publishGuard(item, lock) {
    return () => {
      requireOk(!stopped && !signal.aborted)
      lock.verify()
      const current = fresh(item)
      requireOk(current.stamp === item.stamp && !current.pending)
    }
  }

  async function processItem(item, action, state, lock) {
    const saved = record(item, state), automatic = action === 'tick', queued = !!saved.queued
    const guard = publishGuard(item, lock)
    if (automatic && !queued && (saved.auto !== true || Date.now() - (saved.checkedAt || 0) < interval)) return
    if (item.pending || !item.stamp || (queued && !automatic)) return
    const exact = queued || action === 'update' ? saved.latest : null
    const auto = automatic && saved.queued !== 'manual'
    let phase = 'lookup', event
    try {
      if (queued) {
        requireOk(automatic && item.sourceId === 'main' && version(exact) && validHash(saved.proof) &&
          (saved.queued === 'manual' || (saved.queued === 'auto' && saved.auto === true)))
        if (!await desktopIdle(env, item.id)) return
      }
      const ctx = { caller: 'pool-updates', signal, exact, checkOnly: action === 'check', beforePublish: guard }
      let old, info, plan, latest, evidence, source
      if (item.sourceId === 'main') {
        ;({ old, info } = await resolve(env, item, saved, exact, signal))
        latest = info.version; evidence = proof(item, info); source = origin(info)
      } else {
        requireOk(!saved.origin || saved.origin === item.origin, 'origin')
        plan = await env.installer.previewManagedUpdate(item.id, ctx)
        requireOk(plan?.ok && plan.id === item.id && plan.current === item.current && validHash(plan.proof), 'origin')
        latest = plan.latest; evidence = plan.proof; source = item.origin
      }
      guard()
      if (exact) requireOk(evidence === saved.proof && exact === latest, 'origin')
      const next = { stamp: item.stamp, origin: source, auto: saved.auto === true, checkedAt: Date.now(),
        latest, proof: evidence, backupId: saved.backupId, applied: saved.applied, skip: saved.skip, head: saved.head, retry: saved.retry }
      state.rows[item.id] = next
      if (action === 'check' || !available(item, latest) || (auto && latest === saved.skip)) return
      phase = 'install'
      event = eventFor(item, latest, auto)
      if (item.sourceId === 'main') {
        if (!await desktopIdle(env, item.id)) { next.queued = saved.queued || (automatic ? 'auto' : 'manual'); return }
        const result = await upgradeDesktop(env, { ...item, retry: saved.retry }, old, info, signal, guard)
        if (result.deferred) { next.queued = saved.queued || (automatic ? 'auto' : 'manual'); return }
        next.backupId = result.backupId
        Object.assign(event, result)
      } else {
        const applied = await env.installer.updateManaged({ token: plan.token }, ctx)
        requireOk(applied?.ok && applied.id === item.id && applied.versionId, 'install')
        const current = fresh(item)
        if (applied.deferred && current.pending) {
          next.waiting = applied.versionId; next.event = event
          return
        }
        requireOk(current.versionId === applied.versionId, 'install')
      }
      const after = fresh(item)
      requireOk(after.stamp && after.current === latest && (!after.origin || after.origin === source), 'install')
      finish(state, next, after, event)
      return 'changed'
    } catch (err) {
      if (stopped) throw new Failure('stale')
      const error = err instanceof UnsupportedDesktopLock ? 'lock' : err instanceof ModifiedDesktopPackage ||
        err.code === 'POOL_VERSION_TAMPERED' ? 'modified' : err.code === 'UNVERIFIED_RELEASE' ? 'origin' : codeOf(err, phase)
      state.rows[item.id] = { stamp: item.stamp, origin: saved.origin, auto: saved.auto === true,
        checkedAt: Date.now(), backupId: saved.backupId, head: saved.head, skip: saved.skip, retry: saved.retry, error }
      if (action !== 'check') note(state, event || eventFor(item, exact || '', auto))
      return error
    }
  }

  async function restore(body, items, state, lock) {
    requireOk(body.confirmed === true && typeof body.key === 'string', 'forbidden')
    const prior = state.history.find(e => e?.key === body.key)
    const item = items.find(i => i.id === prior?.id)
    requireOk(item && canRestore(env, item, prior, state.rows[item.id]))
    const guard = publishGuard(item, lock), saved = record(item, state)
    const event = eventFor(item, prior.from, false, 'rollback')
    try {
      guard()
      let result
      if (item.sourceId === 'main') {
        result = await rollbackDesktop(env, item, prior, guard)
        if (result.busy) return fail('busy')
        saved.retry = result.retry
      } else {
        result = await env.installer.restoreManaged(prior, { signal, beforePublish: guard })
      }
      const after = fresh(item)
      if (result.deferred && after.pending) {
        saved.waiting = result.versionId; saved.event = event
      } else {
        requireOk(result.ok && after.stamp && after.current === prior.from && after.stamp === prior.beforeStamp, 'rollback')
        finish(state, saved, after, event)
      }
      delete saved.error
      state.rows[item.id] = saved
    } catch (err) {
      note(state, event); lock.save(state)
      return { ...snapshot(state), ...fail(codeOf(err, 'rollback')) }
    }
    lock.save(state)
    return { ...snapshot(state), deferred: !!saved.waiting }
  }

  async function execute(body, background = false) {
    if (running) return fail('busy')
    running = true
    let lock
    try {
      lock = lease(home)
      const state = initialize(readState(home)), items = catalog(env), action = body.action
      if (reconcile(items, state)) lock.save(state)
      if (action === 'rollback') return await restore(body, items, state, lock)
      const batch = action === 'category-auto' || action === 'category-update'
      const result = { changed: 0, skipped: 0, failed: 0 }
      if (batch) {
        requireOk(body.confirmed === true && kinds.includes(body.kind) && body.id === undefined, 'forbidden')
        if (action === 'category-auto') {
          requireOk(typeof body.enabled === 'boolean')
          for (const item of items.filter(i => i.kind === body.kind)) {
            if (!item.stamp) { result.skipped++; continue }
            const saved = record(item, state)
            if (!!saved.auto !== body.enabled) result.changed++
            else result.skipped++
            saved.auto = body.enabled
            if (saved.auto) saved.checkedAt = 0
            else if (saved.queued === 'auto') delete saved.queued
            state.rows[item.id] = saved
          }
          // Disabling also revokes prior grants to temporarily missing/linked
          // rows, so they cannot resume automatically when they reappear.
          if (!body.enabled) for (const [id, saved] of Object.entries(state.rows)) {
            if (id.split(':')[1] !== body.kind || !plain(saved)) continue
            saved.auto = false
            if (saved.queued === 'auto') delete saved.queued
          }
          state.categories[body.kind] = body.enabled
          lock.save(state)
          return { ...snapshot(state), result }
        }
      }
      const found = items.find(item => item.id === body.id)
      if (!batch && (body.id !== undefined || !['check', 'tick'].includes(action))) {
        requireOk(found?.stamp && body.stamp === found.stamp)
      }
      if (action === 'auto' || action === 'cancel' || action === 'update') {
        const saved = record(found, state)
        requireOk(body.confirmed === true, 'forbidden')
        if (action === 'cancel') {
          requireOk(saved.queued && saved.proof === body.proof)
          if (saved.queued === 'auto') saved.auto = false
          delete saved.queued
        } else if (action === 'auto') {
          requireOk(typeof body.enabled === 'boolean')
          if (body.enabled) requireOk(!found.pending && !saved.error && validHash(saved.origin) &&
            validHash(saved.proof) && saved.proof === body.proof)
          else if (saved.queued === 'auto') delete saved.queued
          saved.auto = body.enabled
          if (saved.auto) saved.checkedAt = 0
        } else {
          requireOk(!found.pending && !saved.queued && validHash(saved.proof) && saved.proof === body.proof &&
            saved.latest === body.version && available(found, body.version))
        }
        if (action !== 'update') {
          state.rows[found.id] = saved; lock.save(state)
          return snapshot(state)
        }
      }
      for (const item of batch ? items.filter(i => i.kind === body.kind) : found ? [found] : items) {
        requireOk(!stopped)
        const previous = state.rows[item.id]
        const error = await processItem(item, action, state, lock)
        if (previous !== state.rows[item.id]) lock.save(state)
        if (error === 'changed') result.changed++
        else if (!error) result.skipped++
        else if (found) return { ...snapshot(state), ...fail(error) }
        else result.failed++
      }
      return background ? { ok: true } : { ...snapshot(state), ...(batch ? { result } : {}) }
    } finally {
      running = false
      lock?.release()
    }
  }
  async function run(body, actor) {
    if (stopped || actor?.id !== 'main' || actor.hall !== true || actor.human !== true || actor.delegated !== false ||
      !plain(body) || !['list', 'check', 'auto', 'update', 'cancel', 'rollback', 'category-auto', 'category-update'].includes(body.action)) return fail('forbidden')
    try {
      if (body.action === 'list') return snapshot(initialize(readState(home)))
      return { ...await execute(body), running: false }
    } catch (err) { return fail(codeOf(err, 'storage')) }
  }
  async function tick() {
    if (stopped || running) return
    try {
      const state = initialize(readState(home)), rows = Object.values(state.rows)
      if (Object.values(state.categories).some(Boolean) || rows.some(row => row?.waiting || row?.queued ||
          (row?.auto === true && Date.now() - (row.checkedAt || 0) >= interval))) {
        return await execute({ action: 'tick' }, true)
      }
    } catch { return fail('storage') }
  }
  function start() {
    if (timer || stopped) return
    timer = setInterval(tick, 60000)
    timer.unref?.()
    return tick()
  }
  function dispose() {
    stopped = true
    clearInterval(timer); timer = null; controller.abort()
  }
  return { run, start, dispose }
}
