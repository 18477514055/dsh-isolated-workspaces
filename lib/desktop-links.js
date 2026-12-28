// Synchronous desktop link transaction. Plans are read-only and may span a human
// approval. Never call an installer or wait for user input with desktop/lock held.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { isMap, isScalar, parseDocument } from 'yaml'
import { assertDesktopHealth } from './desktop-health.js'

const stat = file => fs.lstatSync(file, { bigint:true, throwIfNoEntry:false })
const id = s => s && `${s.dev}:${s.ino}:${s.birthtimeNs}`
const hash = s => createHash('sha256').update(s).digest('hex')
const object = x => x && typeof x === 'object' && !Array.isArray(x)
const json = raw => JSON.parse(raw.replace(/^\uFEFF/, ''))
const same = (a,b) => !path.relative(a,b)
const changed = '桌面档案已变更，请重新预览 / Desktop profile changed; review again'
const invalid = '不支持的桌面联接或锁文件 / Unsupported desktop link or lockfile'
function check(ok, message = invalid) { if (!ok) throw new Error(message) }

function directory(dir, create = false) {
  if (!stat(dir)) {
    if (!create) return false
    fs.mkdirSync(dir, { mode:0o700 })
  }
  check(stat(dir)?.isDirectory() && same(dir,fs.realpathSync.native(dir)))
  return true
}

function text(file) {
  const s = stat(file)
  if (!s) return null
  check(s.isFile() && s.nlink === 1n && s.size <= 32n*1024n*1024n && same(file,fs.realpathSync.native(file)))
  const bytes = fs.readFileSync(file), raw = bytes.toString('utf8')
  check(Buffer.from(raw).equals(bytes) && id(stat(file)) === id(s))
  return raw
}

function document(raw) {
  const doc = parseDocument(raw, { logLevel:'error' })
  check(!doc.errors.length && !doc.warnings.length && isMap(doc.contents))
  return doc
}

// Keep untouched JSON values verbatim (notably unrelated dependency strings).
// Rebuild only maps with changed key sets, otherwise substitute child ranges.
function manifest(raw, old, next) {
  const doc = document(raw), line = raw.includes('\r\n') ? '\r\n' : '\n'
  function edit(node, a, b) {
    const [start,end] = node.range
    if (equal(a,b)) return raw.slice(start,end)
    if (!isMap(node) || !object(a) || !object(b)) return JSON.stringify(b)
    const pairs = new Map(node.items.map(p => [p.key.value,p]))
    if (!equal(Object.keys(a),Object.keys(b))) {
      const multiline = raw.slice(start,end).includes('\n'), first = node.items[0]?.key.range[0] ?? start
      const indent = i => raw.slice(raw.lastIndexOf('\n',i-1)+1,i).match(/^\s*/)[0]
      const sep = multiline ? line+indent(first) : ''
      const rows = Object.entries(b).map(([k,v]) => {
        const p = pairs.get(k)
        return p ? raw.slice(p.key.range[0],p.value.range[0]) + edit(p.value,a[k],v) :
          JSON.stringify(k) + (multiline ? ': ' : ':') + JSON.stringify(v)
      })
      return rows.length ? '{'+sep+rows.join(','+sep)+(multiline ? line+indent(end-1) : '')+'}' : '{}'
    }
    let s = raw.slice(start,end)
    for (const {key,value} of [...node.items].reverse()) {
      if (!equal(a[key.value], b[key.value])) s = s.slice(0,value.range[0]-start) + edit(value,a[key.value],b[key.value]) + s.slice(value.range[1]-start)
    }
    return s
  }
  const [start,end] = doc.contents.range
  const result = raw.slice(0,start) + edit(doc.contents,old,next) + raw.slice(end)
  check(equal(json(result),next))
  return result
}

function target(profile,spec) {
  check(typeof spec === 'string' && /^link:.+/.test(spec) && !/[\0\r\n]/.test(spec))
  return path.resolve(profile,spec.slice(5).replaceAll('\\','/'))
}

// pnpm v9: a link is an importer row only, never a package or snapshot.
// Splice scalar ranges for moves, whole lines for add/remove. Reparse and
// compare the *entire* result with the planned graph, including other importers.
function patchLock(raw,profile,{name,from,to}) {
  const doc = document(raw), graph = doc.toJS({maxAliasCount:0})
  const at = ['importers','.'], importer = graph.importers?.['.']
  check(['9.0',9].includes(graph.lockfileVersion) && object(importer))
  for (const key of ['optionalDependencies','devDependencies']) check(!Object.hasOwn(importer[key] ?? {}, name))
  const deps = importer.dependencies, prev = deps?.[name]
  check(deps === undefined || object(deps))
  if (from === undefined) check(prev === undefined)
  else check(object(prev) && same(target(profile,prev.specifier),target(profile,from)) &&
    same(target(profile,prev.version),target(profile,from)))
  if (from === to) return raw
  const row = to === undefined ? null : {specifier:to,version:to.replace(/^link:\.\//,'link:')}
  if (row) (importer.dependencies ??= {})[name] = {...prev,...row}
  else delete deps[name]
  let next = raw
  const replace = ([a,b],value) => { next = next.slice(0,a)+value+next.slice(b) }
  const map = doc.getIn(deps ? [...at,'dependencies'] : at,true)
  check(isMap(map))
  if (prev && row) {
    const values = Object.entries(row).map(([k,v]) => {
      const scalar = map.getIn([name,k],true)
      check(isScalar(scalar) && typeof scalar.value === 'string' && !scalar.anchor)
      return [scalar.range,JSON.stringify(v)]
    })
    for (const [range,value] of values.sort((a,b) => b[0][0]-a[0][0])) replace(range,value)
  } else if (map.flow || (!row && map.items.length === 1)) {
    // A block collection owns the line ending after its last scalar; keep
    // that separator or the following top-level key joins the empty map.
    const [start,end] = map.range
    replace([start,end],JSON.stringify(deps ?? importer) + (raw.slice(start,end).match(/\s*$/)[0]))
  } else if (row) {
    const start = map.items[0].key.range[0], padding = raw.slice(raw.lastIndexOf('\n',start-1)+1,start)
    check(/^ +$/.test(padding))
    const nl = raw.includes('\r\n') ? '\r\n' : '\n'
    const lines = [JSON.stringify(name)+':', '  specifier: '+JSON.stringify(row.specifier), '  version: '+JSON.stringify(row.version)]
    if (!deps) lines.splice(0,3,'dependencies:',...lines.map(s => '  '+s))
    replace([start,start],lines.join(nl+padding)+nl+padding)
  } else {
    const pair = map.items.find(p => p.key.value === name)
    const first = raw.lastIndexOf('\n',pair.key.range[0]-1)+1, end = pair.value.range[1]
    const last = raw[end-1] === '\n' ? end : raw.indexOf('\n',end)+1 || raw.length
    check(/^ +$/.test(raw.slice(first,pair.key.range[0])))
    replace([first,last],'')
  }
  check(equal(document(next).toJS({maxAliasCount:0}),graph))
  return next
}

function linkState(file) {
  const s = stat(file)
  if (!s) return null
  check(s.isSymbolicLink(),'拒绝覆盖非联接文件或目录 / Refusing to overwrite a real entry')
  return [id(s),fs.readlinkSync(file)]
}

function swap(file, before, after) {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp,after,{flag:'wx',mode:Number(stat(file).mode & 0o777n)})
    check(text(temp) === after && text(file) === before,changed)
    fs.renameSync(temp,file)
  } finally { if (stat(temp)) fs.unlinkSync(temp) }
}

function exclusive(profile,fn) {
  const file = path.join(profile,'lock'), fd = fs.openSync(file,'wx',0o600)
  const owner = id(fs.fstatSync(fd,{bigint:true}))
  try {
    fs.writeSync(fd,`${process.pid}\n`); fs.fsyncSync(fd)
    const held = () => check(id(stat(file)) === owner && !stat(path.join(profile,'.hall-update.lock')),changed)
    held()
    return fn(held)
  } finally {
    fs.closeSync(fd)
    if (id(stat(file)) === owner) fs.unlinkSync(file)
  }
}

export function planDesktopLinks({home,before,pkg,names,managed = false}) {
  home = path.resolve(home)
  const profile = path.join(home,'profiles','desktop'), modules = path.join(profile,'node_modules')
  const store = path.join(modules,'.pnpm'), file = path.join(profile,'package.json')
  check(directory(home) && directory(path.dirname(profile)) && directory(profile))
  directory(modules); directory(store)
  check(text(file) === before,changed)
  const old = json(before)
  check(object(old) && object(pkg) && !old.dshWorkspacesSuspended && names.length && new Set(names).size === names.length)
  check(old.dependencies === undefined || object(old.dependencies))
  const links = names.map(name => {
    check(typeof name === 'string' && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) &&
      !Object.hasOwn(Object.prototype,name) && name.split('/').every(p => !p.endsWith('.') && !/^(?:node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p)))
    const link = path.join(modules,name), parent = path.dirname(link)
    directory(parent)
    const state = linkState(link)
    const from = old.dependencies?.[name], to = pkg.dependencies?.[name]
    if (from !== undefined) target(profile,from)
    if (to !== undefined) target(profile,to)
    for (const key of ['optionalDependencies','devDependencies','peerDependencies','dshPoolPlugins','dshOnlinePlugins']) check(!Object.hasOwn(old[key] ?? {},name))
    check(managed || !Object.hasOwn(old.dshPrivatePlugins ?? {},name))
    return {name,link,parent,state,from,to}
  })
  assertDesktopHealth(home,{exclude:names})
  const locks = [path.join(profile,'pnpm-lock.yaml'),path.join(store,'lock.yaml')].map(file => {
    const before = text(file)
    return {file,before,after:before === null ? null : links.reduce((s,entry) => patchLock(s,profile,entry),before)}
  })
  check((locks[0].before === null) === (locks[1].before === null))
  const after = manifest(before,old,pkg), changes = [...locks,{file,before,after}]
  const revision = hash(JSON.stringify([changes.map(c => c.before === null ? null : hash(c.before)),hash(after),links.map(l => l.state)]))

  function commit({prepare,verify} = {}) {
    check(directory(home) && directory(path.dirname(profile)) && directory(profile))
    return exclusive(profile,held => {
      const undo = [], garbage = [], actual = new Map()
      const checkFiles = key => {
        held(); directory(modules); directory(store)
        for (const c of changes) check(text(c.file) === c[key],changed)
      }
      const checkLinks = () => {
        for (const {link,to,name} of links) {
          check(equal(linkState(link),actual.get(link)),changed)
          if (to === undefined) continue
          const resolved = fs.realpathSync.native(link)
          check(same(resolved,fs.realpathSync.native(target(profile,to))) && json(text(path.join(resolved,'package.json'))).name === name)
        }
      }
      try {
        checkFiles('before')
        assertDesktopHealth(home,{exclude:names})
        for (const {link,parent,state} of links) { directory(parent); check(equal(linkState(link),state),changed) }
        prepare?.(fn => undo.push(fn))
        for (const {link,parent,state,to} of links) {
          held(); directory(modules,to !== undefined); directory(parent,to !== undefined)
          check(equal(linkState(link),state),changed)
          const dest = to === undefined ? null : fs.realpathSync.native(target(profile,to))
          if (state && dest && same(path.resolve(parent,state[1]),dest)) { actual.set(link,state); continue }
          if (state) {
            const backup = path.join(parent,`.desktop-link-${randomUUID()}`)
            fs.renameSync(link,backup)
            undo.push(() => { check(!stat(link) && equal(linkState(backup),state),changed); fs.renameSync(backup,link) })
            check(equal(linkState(backup),state),changed)
            garbage.push({backup,state})
          }
          if (dest) {
            fs.symlinkSync(dest,link,process.platform === 'win32' ? 'junction' : 'dir')
            const installed = linkState(link)
            check(installed,changed)
            undo.push(() => { check(equal(linkState(link),installed),changed); fs.unlinkSync(link) })
            check(same(path.resolve(parent,installed[1]),dest),changed)
            actual.set(link,installed)
          } else actual.set(link,null)
        }
        checkLinks(); checkFiles('before')
        for (const c of changes) {
          if (c.before === c.after) continue
          held()
          swap(c.file,c.before,c.after)
          undo.push(() => swap(c.file,c.after,c.before))
        }
        verify?.()
        assertDesktopHealth(home)
        checkFiles('after'); checkLinks()
      } catch (err) {
        const errors = [err]
        for (const restore of undo.reverse()) { try { restore() } catch (e) { errors.push(e) } }
        if (errors.length > 1) throw new AggregateError(errors,'桌面联接回滚冲突，请核对备份 / Desktop link rollback conflict')
        throw err
      }
      // The old junctions are no longer live. Never traverse or recursively
      // delete them, nor undo a verified commit after discarding a backup.
      for (const {backup,state} of garbage) {
        try { if (equal(linkState(backup),state)) fs.unlinkSync(backup) } catch { /* retained for manual cleanup */ }
      }
    })
  }
  return {revision,after,locks,commit}
}
