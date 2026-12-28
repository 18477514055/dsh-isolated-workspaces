// Each Host writes its own bounded, redacted snapshot. The standalone hall is
// only a reader: neither plugin-data links nor the session store are involved.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { isValidSpaceId, resolveSpaceHome } from './paths.js'
import { companionStatus } from './companion.js'

const reports = Symbol.for('dsh.moduleHealth.v1')
const hubKeys = ['gate', 'prompts', 'presets', 'router', 'context', 'search', 'tags', 'singleEntry']
const keys = [...hubKeys, 'workspaces', 'plugins']
const states = ['ready', 'disabled', 'pending', 'conflict', 'error', 'unknown']
const codes = ['ok', 'disabled', 'starting', 'legacy_active', 'storage', 'config', 'legacy_link',
  'legacy_invalid', 'legacy_read', 'legacy_receipt', 'legacy_partial', 'start_failed', 'unknown']
const hostStates = ['running', 'keepalive', 'starting', 'stopping', 'stopped', 'crashed', 'error', 'unknown']
const interval = 10000, maxHistory = 96, maxBytes = 32768, maxReads = 128
const folder = '.dshws-module-health-v1', filename = 'snapshot.json'
const writers = new Map()
const positive = n => Number.isSafeInteger(n) && n > 0
const issue = row => row.state === 'error' || row.state === 'conflict'
const running = state => state === 'running' || state === 'keepalive'
const versionOf = value => typeof value === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value) ? value : ''

// A space home may itself be nested under a substituted workspaces directory.
// Check all components before opening, creating, or publishing a snapshot.
function localHome(home) {
  if (typeof home !== 'string' || !path.isAbsolute(home) || home.split(/[\\/]/).includes('..')) throw Error('Invalid home')
  const full = path.resolve(home)
  let dir = path.parse(full).root
  if (full === dir) throw Error('Invalid home')
  for (const part of full.slice(dir.length).split(path.sep)) {
    dir = path.join(dir, part)
    const s = fs.lstatSync(dir)
    if (!s.isDirectory() || s.isSymbolicLink()) throw Error('Invalid directory')
  }
  return full
}

function location(home, create = false) {
  const dir = path.join(localHome(home), folder)
  if (create && !fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir, { mode: 0o700 })
  const s = fs.lstatSync(dir)
  if (!s.isDirectory() || s.isSymbolicLink()) throw Error('Invalid health directory')
  return path.join(dir, filename)
}

function checked(s, expected) {
  if (!s?.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > maxBytes ||
      (expected && (s.dev !== expected.dev || s.ino !== expected.ino))) throw Error('Invalid health file')
  return s
}

function publish(home, data) {
  const bytes = Buffer.from(JSON.stringify(data))
  if (bytes.length > maxBytes) throw Error('Health snapshot too large')
  const file = location(home, true), tmp = `${file}.${randomUUID()}`
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    let stat
    try {
      stat = checked(fs.fstatSync(fd))
      fs.writeFileSync(fd, bytes)
    } finally { fs.closeSync(fd) }
    location(home)
    checked(fs.lstatSync(tmp), stat)
    const target = fs.lstatSync(file, { throwIfNoEntry: false })
    if (target) checked(target)
    fs.renameSync(tmp, file)
  } catch (e) {
    try { location(home); fs.unlinkSync(tmp) } catch {}
    throw e
  }
}

// Rebuild fields at both trust boundaries. Never spread provider or disk data.
function rowsOf(rows, allowed) {
  const out = new Map()
  if (Array.isArray(rows)) for (const row of rows.slice(0, 32)) {
    const key = row?.key, state = row?.state, code = row?.code
    if (!allowed.includes(key) || !states.includes(state)) continue
    const safe = codes.includes(code) ? code : 'unknown'
    if (state === 'ready' && safe !== 'ok') continue
    if (!out.has(key) || state === 'error' || state === 'conflict') out.set(key, { key, state, code: safe })
  }
  return allowed.flatMap(key => out.has(key) ? [out.get(key)] :
    hubKeys.includes(key) ? [{ key, state: 'unknown', code: 'unknown' }] : [])
}

function historyOf(rows, at) {
  if (!Array.isArray(rows)) return []
  const result = []
  for (const row of rows.slice(0, maxHistory)) {
    const { key, code, firstAt, lastAt, count, recoveredAt } = row || {}
    if (!keys.includes(key) || !codes.includes(code) || !positive(count) || !positive(firstAt) ||
        !positive(lastAt) || lastAt < firstAt || lastAt > at ||
        !(recoveredAt === null || (positive(recoveredAt) && recoveredAt >= lastAt && recoveredAt <= at))) continue
    result.push({ key, code, firstAt, lastAt, count, recoveredAt })
  }
  return result.sort((a, b) => (b.recoveredAt ?? b.lastAt) - (a.recoveredAt ?? a.lastAt))
}

function readSnapshot(home) {
  try {
    const file = location(home), stat = checked(fs.lstatSync(file))
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    let raw
    try {
      const bytes = Buffer.alloc(checked(fs.fstatSync(fd), stat).size)
      if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) return null
      raw = JSON.parse(bytes.toString('utf8'))
    } finally { fs.closeSync(fd) }
    const { schema, at, pid, active, origin } = raw
    if (schema !== 1 || !positive(at) || !positive(pid) || !positive(origin) || origin > at || at > Date.now()) return null
    return { schema, at, pid, origin, active: active === true, version: versionOf(raw.version),
      modules: rowsOf(raw.modules, keys), history: historyOf(raw.history, at) }
  } catch { return null }
}

function hubReport(ctx,home,profile,getHub) {
  let hub
  try { hub = getHub?.() } catch {}
  const off = hub?.mode === 'off' && (hub.status === 'off' || !hub.status)
  // Never call an unknown reporter just because someone installed a Map entry.
  // Legacy main instances may have an independently loaded native provider.
  const live = off ? {status:'off'} : companionStatus(ctx,home,'hub',profile)
  if (live.status==='ready' && !['error','conflict'].includes(hub?.status)) try {
    const map = globalThis[reports], get = map instanceof Map && map.get(home)
    if (typeof get === 'function') {
      const report = get()
      if (report?.version===live.version) return { version:live.version, modules:rowsOf(report.modules,hubKeys),
        failed:hub?.sharing==='error',conflict:hub?.sharing==='conflict' }
    }
  } catch { return { version: '', modules: rowsOf([], hubKeys) } }
  const pending = live.status==='pending'
  const modules = hubKeys.map(key => ({ key, state: off ? 'disabled' : pending ? 'pending' : 'unknown',
    code: off ? 'disabled' : pending ? 'starting' : 'unknown' }))
  return { version:'',modules,failed:hub?.mode==='error' || hub?.status==='error' || live.status==='error',
    conflict:hub?.status==='conflict' || live.status==='conflict' }
}

function loaderState(ctx) {
  try {
    const loader = ctx?.get?.('loader', false) ?? (ctx && Object.hasOwn(ctx, 'loader') ? ctx.loader : null)
    if (typeof loader?.entries !== 'function') return 'unknown'
    let n = 0, live = 0, complete = true
    for (const item of loader.entries()) {
      if (++n > 4096) return 'unknown'
      if (!item || [item, item.options].some(o => o?.disabled || o?.enabled === false || o?.config?.enabled === false)) continue
      if (item.fiber?.state === 3) return 'error'
      if (item.fiber?.state === 2) live++
      else complete = false
    }
    return live && complete ? 'ready' : 'unknown'
  } catch { return 'unknown' }
}

function collect({ ctx, home, profile, failures, getHub }, previous) {
  const { version, modules, failed, conflict } = hubReport(ctx,home,profile,getHub)
  const recovered = new Set(modules.filter(m => m.state === 'ready').map(m => m.key))
  if (failed || (Array.isArray(failures) && failures.length)) modules.push({ key: 'workspaces', state: 'error', code: 'start_failed' })
  else if (conflict) modules.push({ key: 'workspaces', state: 'conflict', code: 'config' })
  else if (Array.isArray(failures)) recovered.add('workspaces')
  const plugins = loaderState(ctx)
  if (plugins === 'error') modules.push({ key: 'plugins', state: 'error', code: 'start_failed' })
  if (plugins === 'ready') recovered.add('plugins')

  const at = Date.now(), pid = process.pid, origin = Math.floor(performance.timeOrigin)
  const history = previous?.history || []
  // Absence, pending, or disabling is not proof that a fault was repaired.
  for (const h of history) if (!h.recoveredAt && recovered.has(h.key)) h.recoveredAt = at
  for (const { key, code } of modules.filter(issue)) {
    const open = previous?.active && previous.pid === pid && previous.origin === origin &&
      previous.modules.some(m => issue(m) && m.key === key && m.code === code) &&
      history.find(h => !h.recoveredAt && h.key === key && h.code === code && h.firstAt >= origin && h.lastAt === previous.at)
    if (open) { open.lastAt = at; open.count = Math.min(Number.MAX_SAFE_INTEGER, open.count + 1) }
    else history.unshift({ key, code, firstAt: at, lastAt: at, count: 1, recoveredAt: null })
  }
  history.sort((a, b) => (b.recoveredAt ?? b.lastAt) - (a.recoveredAt ?? a.lastAt))
  return { schema: 1, at, pid, origin, active: true, version, modules, history: history.slice(0, maxHistory) }
}

export function startModuleHealth({ ctx, home, profile='web', failures, getHub } = {}) {
  const noop = () => {}
  try { home = localHome(home) } catch { return Object.assign(noop, { sample: noop }) }
  writers.get(home)?.()
  let timer, snapshot = readSnapshot(home), stopped = false, warned = false
  function sample() {
    if (stopped) return
    try {
      const next = collect({ ctx, home, profile, failures, getHub }, snapshot)
      if (stopped) return
      snapshot = next
      publish(home, snapshot)
    } catch {
      if (!warned) {
        warned = true
        try { ctx?.logger?.warn?.('模块监测不可用 / Module health unavailable') } catch {}
      }
    }
  }
  function dispose() {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    if (writers.get(home) !== dispose) return
    writers.delete(home)
    if (snapshot?.pid === process.pid && snapshot.origin === Math.floor(performance.timeOrigin)) {
      try { publish(home, { ...snapshot, active: false }) } catch {}
    }
  }
  dispose.sample = sample
  writers.set(home, dispose)
  timer = setInterval(sample, interval)
  timer.unref?.()
  sample()
  return dispose
}

function instances({ registry, hostManager, hall }) {
  const main = hall ? hall.mainStatus || { state: 'stopped' } :
    { state: 'running', pid: process.pid, startedAt: Math.floor(performance.timeOrigin) }
  const rows = new Map([['main', { id: 'main', name: 'main', status: main }]])
  try {
    for (const space of registry.list({ includeArchived: false })) {
      const id = space?.id
      if (space?.archived || !isValidSpaceId(id) || rows.has(id)) continue
      let status
      try { status = hostManager.getStatus(id) } catch {}
      const name = typeof space.name === 'string' ? space.name.replace(/[\x00-\x1f]/g, ' ').slice(0, 120) : id
      rows.set(id, { id, name: name || id, status: status || {} })
    }
  } catch {} // A damaged registry cannot hide the main Host.
  return rows
}

function fresh(snapshot, status, main, local) {
  if (!snapshot?.active || !running(status.state) || Date.now() - snapshot.at > 3 * interval) return false
  if (local && snapshot.origin !== Math.floor(performance.timeOrigin)) return false
  if ((!main || status.pid != null) && status.pid !== snapshot.pid) return false
  if (status.startedAt != null && (!positive(status.startedAt) || snapshot.at < status.startedAt)) return false
  // The standalone hall may lack a PID; its per-launch startedAt is the fence.
  return positive(status.startedAt) || (positive(status.pid) && snapshot.pid === process.pid && snapshot.origin === Math.floor(performance.timeOrigin))
}

function scan(env, selected) {
  const all = instances(env), list = [], alerts = []
  if (selected !== undefined && !all.has(selected)) return { ok: false, error: 'Unknown instance' }
  let reads = 0, current, stale = true, mainHome
  try { mainHome = localHome(env.mainHome) } catch {}
  for (const { id, name, status } of all.values()) {
    const state = hostStates.includes(status.state) ? status.state : 'unknown'
    let snapshot
    if (mainHome && (id === selected || (running(state) && reads++ < maxReads))) {
      try {
        const home = id === 'main' ? mainHome : resolveSpaceHome(mainHome, id)
        snapshot = readSnapshot(home)
      } catch {}
    }
    const live = fresh(snapshot, status, id === 'main', id === 'main' && !env.hall)
    const problems = live ? snapshot.modules.filter(issue) : []
    list.push({ id, name, state, busy: !!(status.busy || status.safeMode), issues: problems.length })
    if (id === selected) { current = snapshot; stale = !live }
    if (selected === undefined) for (const { key, code } of problems) {
      const open = snapshot.history.find(h => h.key === key && h.code === code && !h.recoveredAt &&
        h.lastAt === snapshot.at && h.firstAt >= snapshot.origin)
      alerts.push({ id, name, key, code, firstAt: open?.firstAt ?? snapshot.at })
    }
  }
  if (selected === undefined) return alerts
  return { ok: true, id: selected, instances: list, stale, at: current?.at ?? null, pid: current?.pid ?? null,
    version: current?.version ?? '', modules: stale ? [] : current.modules, history: current?.history ?? [] }
}

export function moduleView(env, id = 'main') { return scan(env, id) }
export function moduleAlerts(env) { return scan(env) }
