// Distribution identity, instance selection and live activation are three different facts.
// Only the native loader executes plugins; never import the candidate to inspect it.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { companionPins } from './companion-pins.js'
import { getYamlModule, resolveSpaceHome } from './paths.js'
import { writeJsonAtomic } from './fs-utils.js'
import { portableValue, sharedProjection } from './plugin-settings.js'

const AXIS = 'dsh-session-axis', OLD = 'dsh-session-hub', LEDGER = 'dsh-ledger-memory'
const ids = { hub:[AXIS, OLD], ledger:[LEDGER] }
const repository = { hub:'https://www.npmjs.com/package/dsh-session-axis', ledger:'https://github.com/18477514055/dsh-ledger-memory' }
const pins = Object.entries(companionPins).map(([key,pin]) => ({ ...pin, files:{...pin.files}, local:key === 'ledgerLocal' }))
const digest = data => createHash('sha256').update(data).digest('hex')
const stat = p => fs.lstatSync(p,{ throwIfNoEntry:false })
const obj = v => v && typeof v === 'object' && !Array.isArray(v)
const assert = ok => { if (!ok) throw Error('Invalid companion files') }

// The only permitted junction is the package directory itself (pnpm / local link).
// Do not traverse a data, profile or package-internal junction, even if dangling.
function directory(dir, create = false) {
  assert(path.isAbsolute(dir))
  let current = path.parse(dir).root
  for (const name of dir.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current,name)
    if (create && !stat(current)) {
      try { fs.mkdirSync(current,{mode:0o700}) } catch (e) { if(e.code !== 'EEXIST') throw e }
    }
    const s = stat(current)
    if (!s) return false
    assert(s.isDirectory() && !s.isSymbolicLink())
  }
  return true
}

function read(file, pkg = false) {
  const s = stat(file)
  if (!s) return null
  assert(s.isFile() && (pkg || s.nlink === 1) && s.size <= 8*1024*1024)
  const fd = fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const check = t => assert(t?.isFile() && t.dev === s.dev && t.ino === s.ino && t.size === s.size && t.ctimeMs === s.ctimeMs)
    check(fs.fstatSync(fd))
    const bytes = Buffer.alloc(s.size)
    for (let pos=0; pos<s.size;) {
      const n = fs.readSync(fd,bytes,pos,s.size-pos,pos)
      assert(n > 0); pos += n
    }
    check(fs.fstatSync(fd)); check(stat(file))
    return bytes
  } finally { fs.closeSync(fd) }
}
const json = buf => JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf))

function checkTree(root,pin) {
  const expected = new Set(Object.keys(pin.files))
  assert(expected.has('package.json') && expected.has('lib/index.js'))
  const dirs = new Set()
  for (const rel of expected) {
    const parts = rel.split('/')
    for (let i=1;i<parts.length;i++) dirs.add(parts.slice(0,i).join('/'))
  }
  function visit(dir,prefix='') {
    for (const row of fs.readdirSync(dir,{withFileTypes:true})) {
      const rel = prefix+row.name, file = path.join(dir,row.name)
      if (pin.local && !prefix && !dirs.has(rel) && !expected.has(rel)) continue
      if (row.isDirectory()) { assert(dirs.has(rel)); visit(file,rel+'/'); continue }
      assert(row.isFile() && expected.delete(rel) && digest(read(file,true)) === pin.files[rel])
    }
  }
  visit(root); assert(expected.size === 0)
}

function profileAt(home,profile) {
  assert(typeof home === 'string' && path.isAbsolute(home) && ['web','desktop'].includes(profile))
  const dir = path.join(home,'profiles',profile)
  if (!directory(dir)) return null
  const raw = read(path.join(dir,'package.json'))
  if (!raw) return null
  const pkg = json(raw), bundles = pkg.dsh?.profile?.bundles
  return { dir, pkg, bundles:Array.isArray(bundles) ? bundles : [] }
}

function installed(profile,id) {
  if (!profile || (!Object.hasOwn(profile.pkg.dependencies || {},id) && !profile.bundles.includes(id))) return null
  const node = path.join(profile.dir,'node_modules')
  if (!directory(node) || !stat(path.join(node,id))) return null
  const source = fs.realpathSync.native(path.join(node,id))
  assert(directory(source))
  const pkg = json(read(path.join(source,'package.json'),true))
  for (const pin of pins.filter(p=>p.id===id && p.version===pkg?.version && pkg.name===id)) {
    try {
      checkTree(source,pin)
      assert(fs.realpathSync.native(path.join(node,id)) === source)
      return { id,version:pin.version,source,spec:'link:'+source.replace(/\\/g,'/') }
    } catch { /* another reviewed distribution of the same version may match */ }
  }
  throw Error('Unverified companion')
}

export function verifiedCompanion(home,id,profile='web') {
  if (![AXIS,OLD,LEDGER].includes(id)) return false
  try { return !!installed(profileAt(home,profile),id) } catch { return false }
}

function scan(home,profile,kind) {
  const found = [], rejected = []
  let p
  try { p = profileAt(home,profile) } catch { return { found, rejected:ids[kind], p:null } }
  for (const id of ids[kind]) {
    try { const row = installed(p,id); if (row) found.push(row) } catch { rejected.push(id) }
  }
  return { found, rejected, p }
}

export function companionInventory(home) {
  function item(kind) {
    const {found,rejected} = scan(home,'desktop',kind)
    const first = found[0]
    return { id:first?.id || ids[kind][0], available:!!first, version:first?.version || null,
      reason:first ? null : rejected.length ? 'unverified' : 'missing', repository:repository[kind] }
  }
  return { hub:item('hub'), ledger:item('ledger') }
}

const disabled = e => e?.disabled === true || e?.enabled === false || e?.config?.enabled === false
function declared(p,id,requireActive=true) {
  if (!p || (requireActive && (p.pkg.dshWorkspacesSuspended || !p.bundles.includes(id)))) return false
  const patch = read(path.join(p.dir,'cordis.patch.yml'))
  if (!patch?.length) return true
  const doc = getYamlModule()?.parseDocument(patch.toString('utf8'),{logLevel:'silent'})
  assert(doc && !doc.errors.length)
  const rows = doc.toJS({maxAliasCount:50}) ?? []
  assert(Array.isArray(rows))
  const entries = rows.flatMap(e=>[...(Array.isArray(e?.insert)?e.insert:[]), e])
  const aliases = new Set(entries.filter(e=>e?.name===id).map(e=>e.id).filter(Boolean))
  return !entries.some(e=>(e?.name===id || e?.id===id || aliases.has(e?.id)) &&
    ((requireActive && disabled(e)) || e.config?.dataDir || (e.name && e.name !== id)))
}

// Offline readers may inspect an existing, unambiguous default store. They must
// never seed an Axis directory (that would suppress upstream first-run import).
export function activeHubId(home,profile='web') {
  try {
    const {found,p} = scan(home,profile,'hub')
    const active = found.filter(row=>declared(p,row.id))
    if (active.length === 1 && directory(path.join(home,'plugin-data',active[0].id))) return active[0].id
  } catch { /* unknown or redirected store */ }
  return null
}

// Read the current loader on every observation, including hot unload/re-enable.
// A declaration alone is at most pending, never proof that activation succeeded.
export function companionStatus(ctx,home,kind,profile='web') {
  const {found,rejected,p} = scan(home,profile,kind)
  const result = (status,row) => ({status,id:row?.id ?? null,version:row?.version ?? null})
  if (!found.length) return result(rejected.length?'unverified':'missing')
  try {
    const loader = ctx?.get?.('loader',false) ?? (ctx && Object.hasOwn(ctx,'loader') ? ctx.loader : null)
    const live = typeof loader?.entries === 'function'
    const rows = live ? [...loader.entries()] : []
    const owners = []
    for (const row of found) {
      const items = rows.filter(e=>(e?.options?.name ?? e?.name) === row.id)
      if (!live && declared(p,row.id)) owners.push({row,status:'pending'})
      for (const e of items) {
        const f = e.fiber
        if (disabled(e) || disabled(e.options) || f?.uid === null || f?.state >= 4) continue
        const state = f?.state
        owners.push({row,status:state===3?'error':state===2?'ready':'pending'})
      }
    }
    if (owners.length>1) return result('conflict')
    if (!owners.length) return result('disabled',found[0])
    return result(owners[0].status,owners[0].row)
  } catch { return result('error') }
}

// The upstream 2.3 → 2.4 installer renames the desktop package, breaking space
// junctions. Recognize only that exact previous target and file: dependency,
// backed by both retained trees and the specific lock resolution. A matching
// backup by itself does not prove ownership of any space's old data.
function replacedDesktopHub(home,local,main) {
  const pin=pins.find(p=>p.id===OLD), axis=main.found.find(p=>p.id===AXIS)
  if (!axis || !pin || !local.p || !local.rejected.includes(OLD)) return false
  try {
    const spec=local.p.pkg.dependencies?.[OLD]
    if (typeof spec!=='string' || !spec.startsWith('file:') || !path.isAbsolute(spec.slice(5)) ||
        !declared(local.p,OLD) || !spec.endsWith(`/${OLD}-${pin.version}.tgz`)) return false
    const target=path.join(main.p.dir,'node_modules',OLD), link=path.join(local.p.dir,'node_modules',OLD)
    if (stat(target) || !directory(path.dirname(link)) || !stat(link)?.isSymbolicLink()) return false
    const dest=fs.readlinkSync(link)
    if (!path.isAbsolute(dest) || path.relative(target,dest)!=='') return false
    const backups=path.join(home,'safety','dsh-backup')
    if (!directory(backups)) return false
    const prefix=`session-axis-${pin.version}-to-${axis.version}-`
    const matches=fs.readdirSync(backups).filter(s=>s.startsWith(prefix) && /^\d{13}-[a-f0-9]{8}$/.test(s.slice(prefix.length))).sort().reverse()
    for (const name of matches.slice(0,8)) {
      try {
        const root=path.join(backups,name), before=path.join(root,'before'), original=path.join(root,'original-package')
        const copy=path.join(before,'node_modules',OLD)
        if (!directory(copy) || !directory(original)) continue
        const prior=json(read(path.join(before,'package.json')))
        if (prior.dependencies?.[OLD]!==spec || !prior.dsh?.profile?.bundles?.includes(OLD)) continue
        const lock=read(path.join(before,'pnpm-lock.yaml')).toString('utf8').replaceAll('\r\n','\n')
        if (!lock.includes(`\n  ${OLD}@${spec}:\n    resolution: {integrity: ${pin.integrity}, tarball: ${spec}}\n`)) continue
        checkTree(original,pin); checkTree(copy,pin)
        return true
      } catch { /* a failed/abandoned update is not positive evidence */ }
    }
  } catch { /* no verified predecessor */ }
  return false
}

export function companionPlan(mainHome,space,{safeMode=false}={}) {
  const managed = new Set([AXIS,LEDGER]), enabled = [], blocked = []
  const home = resolveSpaceHome(mainHome,space.id)
  for (const kind of ['hub','ledger']) {
    const main = scan(mainHome,'desktop',kind), local = scan(home,'web',kind)
    for (const row of [...main.found,...local.found]) managed.add(row.id)
    const previous = kind==='hub' && replacedDesktopHub(mainHome,local,main)
    if (previous) managed.add(OLD)
    // A desktop 2.3 package does not turn a web profile's unrelated namesake
    // into our managed plugin. Preserve native local ownership in that case.
    else if (kind==='hub' && local.rejected.includes(OLD)) managed.delete(OLD)
    const requested = space.instancePolicy?.features?.[kind]
    if (safeMode || requested==='off' || (space.instancePolicy && !['auto','external','builtin'].includes(requested))) continue
    try {
      const active = local.found.filter(r=>declared(local.p,r.id))
      // Legacy intent is not an activation grant for a newly downloaded package.
      if (requested!=='external' && !active.length && !previous) continue
      if (active.length>1) { blocked.push({kind,reason:'conflict'}); continue }
      const candidate = active[0] || main.found[0] || local.found[0]
      if (!candidate) { blocked.push({kind,reason:main.rejected.length?'unverified':'missing'}); continue }
      const {id} = candidate
      if (local.rejected.includes(id)) { blocked.push({kind,reason:'local-conflict'}); continue }
      if (kind==='hub') {
        const axis = directory(path.join(home,'plugin-data',AXIS))
        if (id===OLD && axis && !active.length) { blocked.push({kind,reason:'downgrade'}); continue }
        if (id===AXIS && !axis && directory(path.join(home,'plugin-data',OLD)) && !previous && !local.found.some(r=>r.id===OLD)) {
          blocked.push({kind,reason:'unknown-legacy-data'}); continue
        }
      }
      enabled.push({kind,...candidate})
    } catch { blocked.push({kind,reason:'unsafe-profile'}) }
  }
  return { managed:[...managed],enabled,blocked }
}

// The router keeps global templates and private session bindings in the same
// file. A directory link (or copying the document) would expose other sessions.
const common = {prompts:'prompts.json',picker:'favorites.json',router:'routes.json',gate:'templates.json'}
function snapshot(root,type) {
  const dir = path.join(root,type), file = path.join(dir,common[type])
  const bytes = directory(dir) && read(file)
  const mark = path.join(root,'.inherit-v1')
  if (!bytes) {
    const removed = directory(mark) && !!stat(path.join(mark,`${type}.${common[type]}.done`))
    return {file,removed,sha:null,raw:null}
  }
  const doc = json(bytes), data = sharedProjection(type,doc)
  assert(portableValue(data))
  if (type==='prompts') assert(!data.items.some(item=>/\b(?:api[-_]?key|token|secret|password|authorization|cookie)\b["']?\s*[:=：]\s*\S/i.test(item.text)))
  return {file,doc,data,sha:digest(JSON.stringify(data)),raw:digest(bytes)}
}

function transfer(from,to,type) {
  const out = Array.isArray(to.doc) ? from.data.items : {...(to.doc || {}),...from.data}
  if (type==='router' || type==='gate') {
    const key=type==='router'?'defaultTemplateId':'defaultId'
    if (!Object.hasOwn(from.data,key)) delete out[key]
    out.version ??= 1
    if (type==='router') out.sessions ??= {}
  }
  assert(directory(path.dirname(to.file),true))
  for (const side of [from,to]) {
    assert(directory(path.dirname(side.file)) && !stat(side.file+'.tmp'))
    const now = read(side.file)
    assert((now ? digest(now) : null) === side.raw)
  }
  writeJsonAtomic(to.file,out)
}

// Once the space has finished the provider's own initialization, reconcile
// one-sided edits against an equivalent baseline. Never use mtime to decide who
// wins. Differing first-use data, deletions and concurrent edits require review.
export function syncCompanionData(mainHome,spaceHome,plan) {
  const id = plan?.enabled?.find(row=>row.kind==='hub')?.id
  const result = {changed:[],conflicts:[],status:'off'}
  if (!ids.hub.includes(id)) return result
  try {
    assert(path.isAbsolute(mainHome) && path.isAbsolute(spaceHome) &&
      path.relative(resolveSpaceHome(mainHome,path.basename(spaceHome)),spaceHome)==='')
    const root = path.join(mainHome,'plugin-data',id), local = path.join(spaceHome,'plugin-data',id)
    if (activeHubId(spaceHome)!==id || !verifiedCompanion(mainHome,id,'desktop') || !declared(profileAt(mainHome,'desktop'),id,false)) {
      return {...result,status:'pending'}
    }
    // When main has never run, share projections between spaces without
    // pre-creating its store. Once initialized, only the provider store wins.
    const staged = path.join(mainHome,'plugin-data','dsh-isolated-workspaces','companion-staging',id)
    const initialized=directory(root)
    const file = path.join(spaceHome,`.dshws-companion-${id}.json`)
    const lock = path.join(mainHome,`.dshws-companion-${id}.lock`)
    try { fs.mkdirSync(lock,{mode:0o700}) } catch (e) { if (e.code==='EEXIST') return {...result,status:'busy'}; throw e }
    try {
      const prior = read(file), record = prior ? json(prior) : { id, version:1, hashes:{} }
      assert(record.id===id && record.version===1 && obj(record.hashes))
      const hashes = {}
      for (const type of Object.keys(common)) {
        const last = record.hashes[type]
        if (last) { assert(typeof last==='string' && /^[a-f0-9]{64}$/.test(last)); hashes[type] = last }
        try {
          let a = snapshot(initialized?root:staged,type)
          const b = snapshot(local,type)
          const consumed=path.join(staged,`${type}.consumed`)
          if (directory(staged) && stat(consumed)) {
            // A later removal of the main store cannot reactivate an old seed.
            if (!initialized) { result.conflicts.push(type); continue }
          } else if (initialized && directory(staged)) {
            const seed=snapshot(staged,type)
            if (seed.sha) {
              if (!a.sha && !a.removed && (!last || seed.sha===last)) {
                transfer(seed,a,type)
                a=snapshot(root,type)
                result.changed.push(type)
              }
              if (a.sha!==seed.sha) { result.conflicts.push(type);continue }
              fs.writeFileSync(consumed,'',{flag:'wx',mode:0o600})
            }
          }
          if (a.sha===b.sha) { if(a.sha) hashes[type]=a.sha; continue }
          const initialPull = !last && !b.sha && !b.removed
          const initialPush = !last && !a.sha && !a.removed
          const [from,to] = initialPull || (last && last===b.sha) ? [a,b] : [b,a]
          if (!from.sha || (!initialPull && !initialPush && (!last || last!==to.sha))) { result.conflicts.push(type); continue }
          transfer(from,to,type)
          hashes[type] = from.sha
          result.changed.push(type)
        } catch { result.conflicts.push(type) }
      }
      if (JSON.stringify(hashes)!==JSON.stringify(record.hashes)) writeJsonAtomic(file,{version:1,id,hashes})
      result.status=result.conflicts.length?'conflict':'ready'
      return result
    } finally { if(directory(lock)) fs.rmdirSync(lock) }
  } catch { return {...result,status:'error'} }
}
