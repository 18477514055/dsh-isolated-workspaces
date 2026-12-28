// Only called by the manager on a stopped, serialized lab (in its file worker).
// This is an editor for selected text trees, not a whole-machine restore point.
import fs from 'node:fs'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'

const roots = ['desktop/resources/app', 'home/profiles/desktop', 'project']
const MiB = 1024 * 1024, maxEntries = 120000, maxBody = 768 * MiB, maxIndex = 32 * MiB
const digest = data => createHash('sha256').update(data).digest('hex')
const nonce = () => randomBytes(12).toString('hex')
const key = rel => process.platform === 'win32' ? rel.toLowerCase() : rel
const messages = {
  path: 'Invalid or protected lab path.', unsafe: 'Expected an independent local file or directory.',
  text: 'Only non-sensitive UTF-8 text is editable.', limit: 'Lab file or snapshot limit exceeded.',
  missing: 'Lab file not found.', conflict: 'File changed or expectedHash is invalid. Read again.',
  confirm: 'Explicit confirmation required.', snapshot: 'Missing or damaged snapshot.',
  rollback: 'Rollback incomplete. Preserve the lab and its undo archive for inspection.',
  action: 'Unknown lab file action.', io: 'Lab file operation failed.',
}
class Failure extends Error {}
function check(ok, code = 'unsafe') { if (!ok) throw new Failure(code) }

// Use the same portable spelling on every platform. Reject ADS, short-name aliases,
// reserved devices, dot segments, hidden state and ambiguous Windows spellings.
function allowed(rel, file = false) {
  if (typeof rel !== 'string' || !rel || rel.length > 768 || !roots.some(r => rel.startsWith(r + '/') || (!file && rel === r))) return false
  const parts = rel.split('/')
  if (parts.length > 64 || /[\ud800-\udfff]/u.test(rel)) return false
  for (const p of parts) {
    if (!p || p.length > 255 || /[<>:"\\|?*\x00-\x1f\x7f~]|[. ]$/u.test(p) || (p.startsWith('.') && p !== '.agent-presets')) return false
    if (/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(p)) return false
    if (/^(?:sessions?|storages?|history|logs?|plugin-data|cache|user[-_ ]?data|local storage|indexeddb|accounts?|messages|transcripts?|backups?|private|auth|oauth|cookies?|keychain|vault|secrets?|credentials?|passwords?|tokens?|api[-_]?keys?|id_rsa|id_ed25519)(?:\.|$)/i.test(p) || /\.(?:asar|bak|log|sqlite3?|db|pem|pfx|key|env)(?:\.|$)/i.test(p)) return false
  }
  if (file && /(?:^|[-_. ])(?:secrets?|tokens?|credentials?|accounts?|sessions?|api[-_]?keys?|pass(?:words?|phrases?)|cookies?|private[-_]?keys?|history|transcripts?)(?:[-_. ]|$)/i.test(parts.at(-1)) && !/\.[cm]?[jt]sx?$/i.test(rel)) return false
  if (rel.startsWith(roots[1] + '/')) {
    const first = parts[3]
    if (!/^(?:node_modules|\.agent-presets|presets|tools|skills|plugins|config|settings)$/.test(first) &&
        !(parts.length === 4 && file && /^(?:package\.json|settings\.ya?ml|cordis\.patch\.ya?ml|AGENTS\.md)$/.test(first))) return false
  }
  return !file || /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|css|html?|md|txt|toml|vue|svelte|py|ps1|sh|inc)$/i.test(rel)
}

// Some bundled desktop modules exceed the response budget. Permit bounded
// reads and unique edits there; do not relax limits on profile or project data.
const runtimeJS=rel=>rel.startsWith('desktop/resources/app/') && /\.[cm]?js$/i.test(rel)
const maxSize=rel=>runtimeJS(rel)?8*MiB:MiB
function editable(data,rel) {
  if (!isUtf8(data) || data.includes(0)) return false
  const s = data.toString('utf8')
  // Refuse the entire document, rather than returning redacted text whose hash
  // might then be used to overwrite a setting that the caller never saw.
  if(/(?:-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{12,}|\bbearer\s+[\w.+/=-]{8,}|\b(?:https?|socks5):\/\/[^\s/@:]+:[^\s/@]+@|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+)/i.test(s))return false
  // In compiled JS, `token = parser.next()` is not a stored token. Continue
  // to reject literal assignments, including on the copied desktop.
  const assignment=/(?:^|[^a-z0-9])(?:api[-_]?key|access[-_]?key(?:id)?|(?:auth|refresh|access|session|id)[-_]?token|token|secret(?:[-_]?key)?|client[-_]?secret|private[-_]?key|pass(?:word|phrase)|authorization|cookies?|credentials?)["']?\s*[:=]\s*/gim
  for(const m of s.matchAll(assignment)) {
    const tail=s.slice(m.index+m[0].length,m.index+m[0].length+80)
    if(!runtimeJS(rel) || /^[|>]/.test(tail))return false
    if(/^["'`]/.test(tail) && !/^["'](?:omit|include|same-origin|)["']/.test(tail))return false
  }
  return true
}

function stat(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (st) check(!st.isSymbolicLink() && (st.isDirectory() || (st.isFile() && st.nlink === 1)))
  return st
}
function directory(file) {
  check(stat(file)?.isDirectory() && !path.relative(file, fs.realpathSync.native(file)))
  return file
}
function walk(base, rel, create = false) {
  let dir = directory(base)
  for (const name of rel.split('/')) {
    dir = path.join(dir, name)
    if (!stat(dir)) {
      if (!create) return null
      fs.mkdirSync(dir, { mode: 0o700 })
    }
    directory(dir)
  }
  return dir
}
function openRead(file, st) {
  check(st?.isFile())
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const now = fs.fstatSync(fd)
    check(now.isFile() && now.nlink === 1 && now.dev === st.dev && now.ino === st.ino && now.size === st.size)
    return fd
  } catch (e) { fs.closeSync(fd); throw e }
}
function block(fd, pos, size) {
  const buf = Buffer.alloc(size)
  for (let n = 0; n < size;) {
    const count = fs.readSync(fd, buf, n, size - n, pos + n)
    check(count > 0, 'io'); n += count
  }
  return buf
}
function readBytes(file, st, rel) {
  check(st.size <= maxSize(rel), 'limit')
  const fd = openRead(file, st)
  try {
    const buf = block(fd, 0, st.size)
    check(fs.fstatSync(fd).size === st.size, 'conflict')
    return buf
  } finally { fs.closeSync(fd) }
}
function current(work, rel) {
  check(allowed(rel, true), 'path')
  if (!walk(work, path.posix.dirname(rel))) return null
  const file = path.join(work, rel), st = stat(file)
  if (!st) return null
  check(st.isFile() && !path.relative(file, fs.realpathSync.native(file)))
  const data = readBytes(file, st, rel)
  check(editable(data,rel), 'text')
  return { data, hash: digest(data), mode: st.mode & 0o777 }
}
function match(work, rel, hash) {
  const old = current(work, rel)
  check((old?.hash ?? 'missing') === hash, 'conflict')
  return old
}

// All writes use an exclusive sibling, then a fresh precondition check and a
// rename. Never open a destination in truncate mode, even during rollback.
function replace(work, rel, data, expected, committed, mode) {
  const old = match(work, rel, expected), file = path.join(work, rel)
  const hash = data === null ? 'missing' : digest(data)
  if (data === null) {
    check(old, 'missing')
    fs.unlinkSync(file)
  } else {
    const parent = walk(work, path.posix.dirname(rel), true)
    const tmp = path.join(parent, `.lab-${nonce()}.tmp`)
    const fd = fs.openSync(tmp, 'wx', mode ?? old?.mode ?? 0o600)
    let moved = false
    try {
      try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      match(work, rel, expected)
      check(stat(tmp)?.isFile())
      fs.renameSync(tmp, file); moved = true
    } finally {
      if (!moved && walk(work, path.posix.dirname(rel)) && stat(tmp)?.isFile()) fs.unlinkSync(tmp)
    }
  }
  committed?.()
  match(work, rel, hash)
  return { path: rel, bytes: data?.length ?? 0, hash }
}

function list(work, { path: rel = '', offset = 0 }) {
  check(Number.isSafeInteger(offset) && offset >= 0 && offset <= maxEntries, 'limit')
  if (rel === '') return { entries: roots.filter(r => walk(work, r)).map(path => ({ path, type: 'directory' })) }
  check(allowed(rel), 'path')
  const dir = walk(work, rel)
  check(dir, 'missing')
  const names = fs.readdirSync(dir)
  check(names.length <= maxEntries, 'limit')
  const entries = []
  for (const name of names.sort()) {
    const child = `${rel}/${name}`
    if (!allowed(child) && !allowed(child, true)) continue
    const st = stat(path.join(dir, name))
    if (st?.isDirectory() && allowed(child)) entries.push({ path: child, type: 'directory' })
    else if (st?.isFile() && st.size <= maxSize(child) && allowed(child, true)) entries.push({ path: child, type: 'file', bytes: st.size })
    if (entries.length > offset + 200) break
  }
  return { entries: entries.slice(offset, offset + 200), ...(entries.length > offset + 200 ? { nextOffset: offset + 200 } : {}) }
}

// A single physical archive avoids thousands of small-file writes on Windows.
// Layout: consecutive text payloads | UTF-8 JSON index | uint32LE index size.
// The manager pins the index digest in its registered snapshot ID. Only the
// digest of each excluded item's path is recorded, never its name or bytes.
function scan(work, visit) {
  const skipped = []
  let count = 0, total = 0
  function descend(dir, rel) {
    const names = fs.readdirSync(dir)
    count += names.length; check(count <= maxEntries, 'limit')
    for (const name of names) {
      const child = `${rel}/${name}`, file = path.join(dir, name)
      const skip = () => skipped.push(digest(key(child)))
      if (!allowed(child) && !allowed(child, true)) { skip(); continue }
      const st = stat(file); check(st)
      if (st.isDirectory()) {
        if (allowed(child)) descend(directory(file), child)
        else skip()
      } else if (st.size > maxSize(child) || !allowed(child, true)) skip()
      else {
        total += st.size; check(total <= maxBody, 'limit')
        const data = readBytes(file, st, child)
        if (editable(data,child)) visit(child, data, digest(data), st.mode & 0o777)
        else skip()
      }
    }
  }
  for (const rel of roots) {
    const dir = walk(work, rel)
    if (dir) descend(dir, rel)
  }
  return skipped
}

function payload(fd, entry) {
  const data = block(fd, entry.pos, entry.bytes)
  check(digest(data) === entry.hash && editable(data,entry.rel), 'snapshot')
  return data
}
function openPack(file, id) {
  const st = stat(file)
  check(st?.isFile() && st.size >= 4 && st.size <= maxBody + maxIndex + 4, 'snapshot')
  const fd = openRead(file, st)
  try {
    const len = block(fd, st.size - 4, 4).readUInt32LE(), end = st.size - len - 4
    check(len <= maxIndex && end >= 0 && end <= maxBody, 'snapshot')
    const bytes = block(fd, end, len)
    check(id.slice(5) === digest(bytes).slice(0, 16), 'snapshot')
    const index = JSON.parse(bytes.toString('utf8'))
    check(index.v === 1 && index.kind === id.slice(0, 4) && Array.isArray(index.rows) && Array.isArray(index.skipped) &&
      index.rows.length + index.skipped.length <= maxEntries && index.skipped.every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)), 'snapshot')
    const rows = new Map()
    let pos = 0
    for (const row of index.rows) {
      check(Array.isArray(row) && row.length === 4, 'snapshot')
      const [rel, bytes, hash, mode] = row
      check(allowed(rel, true) && !rows.has(key(rel)) && Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= maxSize(rel) &&
        pos + bytes <= end && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) && Number.isInteger(mode) && mode >= 0 && mode <= 0o777, 'snapshot')
      const entry = { rel, bytes, hash, mode, pos }
      payload(fd, entry) // verify every payload before any restore mutation
      rows.set(key(rel), entry); pos += bytes
    }
    check(pos === end, 'snapshot')
    return { rows, fd, skipped: new Set(index.skipped) }
  } catch (e) { fs.closeSync(fd); throw e }
}

function pack(dir, kind, populate) {
  const store = walk(dir, 'snapshots', true), tmp = path.join(store, `.lab-${nonce()}.tmp`)
  let used = 0, count = 0
  for (const name of fs.readdirSync(store)) {
    const st = stat(path.join(store, name)); check(st?.isFile())
    used += st.size; check(++count < 64 && used <= 4096 * MiB, 'limit')
  }
  const rows = [], missing = [], createdAt = new Date().toISOString()
  const fd = fs.openSync(tmp, 'wx', 0o600)
  let bytes = 0, moved = false
  try {
    let skipped, id
    try {
      skipped = populate((rel, data, hash, mode) => {
        bytes += data.length
        check(bytes <= maxBody && used + bytes <= 4096 * MiB && rows.length < maxEntries, 'limit')
        rows.push([rel, data.length, hash, mode]); fs.writeFileSync(fd, data)
      }, missing)
      if (kind === 'undo' && !rows.length && !missing.length) return null
      const index = Buffer.from(JSON.stringify({ v: 1, kind, nonce: nonce(), createdAt, rows, missing, skipped }))
      check(index.length <= maxIndex && used + bytes + index.length + 4 <= 4096 * MiB, 'limit')
      const tail = Buffer.alloc(4); tail.writeUInt32LE(index.length)
      fs.writeFileSync(fd, index); fs.writeFileSync(fd, tail); fs.fsyncSync(fd)
      id = `${kind}-${digest(index).slice(0, 16)}`
    } finally { fs.closeSync(fd) }
    directory(store)
    const file = path.join(store, `${id}.pack`)
    check(!stat(file), 'conflict')
    fs.closeSync(openPack(tmp, id).fd)
    fs.renameSync(tmp, file); moved = true
    return { snapshotId: id, createdAt, files: rows.length, bytes, skipped: skipped.length }
  } finally {
    if (!moved && directory(store) && stat(tmp)?.isFile()) fs.unlinkSync(tmp)
  }
}

function restore(dir, work, id) {
  check(typeof id === 'string' && /^snap-[0-9a-f]{16}$/.test(id), 'snapshot')
  const store = walk(dir, 'snapshots'); check(store, 'snapshot')
  const src = openPack(path.join(store, `${id}.pack`), id)
  try {
    const plan = [], seen = new Set()
    let volume = 0, skipped = 0, removed = 0
    function change(rel, before, after, bytes) {
      volume += bytes + (after?.bytes ?? 0)
      check(plan.length < 4096 && volume <= 128 * MiB, 'limit')
      plan.push({ rel, before, after })
    }
    // Construct and verify a physically separate undo archive before the first
    // mutation. A formerly protected target is not an extra file to be deleted.
    const backup = pack(dir, 'undo', (add, missing) => {
      const excluded = scan(work, (rel, data, hash, mode) => {
        const k = key(rel), after = src.rows.get(k)
        check(!seen.has(k), 'conflict'); seen.add(k)
        if (after?.hash === hash || src.skipped.has(digest(k))) return
        change(rel, hash, after, data.length); add(rel, data, hash, mode)
        if (!after) removed++
      })
      skipped = new Set([...src.skipped, ...excluded]).size
      for (const [k, after] of src.rows) if (!seen.has(k)) {
        match(work, after.rel, 'missing') // never overwrite a newly protected file
        change(after.rel, 'missing', after, 0); missing.push(after.rel)
      }
      return []
    })
    if (!backup) return { snapshotId: id, restored: 0, removed: 0, skipped }
    const undo = openPack(path.join(store, `${backup.snapshotId}.pack`), backup.snapshotId)
    const done = []
    try {
      for (const step of plan) {
        const { rel, before, after } = step
        replace(work, rel, after ? payload(src.fd, after) : null, before, () => done.push(step), after?.mode)
      }
    } catch (e) {
      let failed = false
      for (const { rel, after } of done.reverse()) {
        try {
          const prior = undo.rows.get(key(rel))
          replace(work, rel, prior ? payload(undo.fd, prior) : null, after?.hash ?? 'missing', null, prior?.mode)
        } catch { failed = true }
      }
      check(!failed, 'rollback'); throw e
    } finally { fs.closeSync(undo.fd) }
    return { snapshotId: id, backupId: backup.snapshotId, restored: plan.length - removed, removed, skipped }
  } finally { fs.closeSync(src.fd) }
}

export async function labFiles({ dir, args }) {
  try {
    check(typeof dir === 'string' && path.isAbsolute(dir) && path.basename(path.resolve(dir)), 'path')
    const work = walk(dir, 'work'); check(work)
    const { action, path: rel, expectedHash, text } = args
    if (action === 'restore' || action === 'remove') check(args.confirmed === true, 'confirm')
    switch (action) {
      case 'files': return { ok: true, ...list(work, args) }
      case 'read': {
        const value = current(work, rel); check(value, 'missing')
        const source=value.data.toString('utf8'), offset=args.offset??0
        check(Number.isSafeInteger(offset)&&offset>=0&&offset<=source.length,'limit')
        let end=Math.min(source.length,offset+(args.limit??(value.data.length>MiB?32768:source.length)))
        check(Number.isSafeInteger(end)&&end>=offset && (args.limit===undefined || Number.isSafeInteger(args.limit)&&args.limit>0&&args.limit<=65536),'limit')
        if(end<source.length && /[\ud800-\udbff]/.test(source[end-1]))end++
        return { ok: true, path: rel, bytes: value.data.length, text:source.slice(offset,end), hash:value.hash,...(end<source.length?{nextOffset:end}:{}) }
      }
      case 'edit': {
        const {find}=args
        check(typeof find==='string' && find && typeof text==='string' && Buffer.byteLength(find)+Buffer.byteLength(text)<=MiB,'limit')
        const value=match(work,rel,expectedHash);check(value,'missing')
        const source=value.data.toString('utf8'),at=source.indexOf(find)
        check(at>=0 && at===source.lastIndexOf(find),'conflict')
        const next=source.slice(0,at)+text+source.slice(at+find.length), data=Buffer.from(next)
        check(data.length<=maxSize(rel),'limit');check(data.toString('utf8')===next && editable(data,rel),'text')
        return {ok:true,...replace(work,rel,data,expectedHash)}
      }
      case 'write': case 'remove': {
        check(typeof expectedHash === 'string' && (/^[0-9a-f]{64}$/.test(expectedHash) || (action === 'write' && expectedHash === 'missing')), 'conflict')
        let data = null
        if (action === 'write') {
          check(typeof text === 'string' && Buffer.byteLength(text) <= MiB, 'limit')
          data = Buffer.from(text); check(data.toString('utf8') === text && editable(data,rel), 'text')
        }
        return { ok: true, ...replace(work, rel, data, expectedHash) }
      }
      case 'snapshot': return { ok: true, ...pack(dir, 'snap', add => scan(work, add)) }
      case 'restore': return { ok: true, ...restore(dir, work, args.snapshotId) }
      default: throw new Failure('action')
    }
  } catch (e) {
    const reason = e instanceof Failure ? e.message : 'io'
    return { ok: false, code: `LAB_FILE_${reason.toUpperCase()}`, error: messages[reason] }
  }
}
