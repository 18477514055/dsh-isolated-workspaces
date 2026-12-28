// Follow the effective Cordis config of one verified plugin, not its profile,
// data directory, enablement or package. The pool is a peer group, NOT main.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { getYamlModule, isValidSpaceId, resolveSpaceHome } from './paths.js'
import { parseSettingBlocks, restoreManagedBoundary, readSettingFile, withSettingLock, commitSettingFiles } from './generator.js'
import { portableValue } from './plugin-settings.js'
import { policyOf } from './instance-policy.js'
import { resourceId } from './resource-inventory.js'
import { createResourceCenter } from './resource-center.js'
import { getPoolPackageEntry, versionDirOf } from './pool-store.js'
import { poolPluginSpec, validPoolMetadata, validPoolPluginName } from './pool-plugin.js'

const plain = x => !!x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
const hash = v => createHash('sha256').update(JSON.stringify(v, (_, x) => plain(x)
  ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x)).digest('hex')
const validHash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const eligible = v => v === 'dsh-opencode-pool' || validPoolPluginName(v)
const target = v => isValidSpaceId(v) && v !== 'pool' && !Object.hasOwn(Object.prototype, v)
const local = '本地独立 / Local only'
const blocked = '来源、挂载或设置不可核实 / Unverified source, mount or settings'
const restricted = '独立、停用或只读 / Independent, disabled or read-only'
const conflict = '配置不一致，等待选择保留方 / Conflicting settings; choose a winner'
const fail = (code, error) => ({ ok: false, code, error })
function check(condition) { if (!condition) throw Error('Invalid plugin settings') }

// Top-level fields are replaced atomically by ConfigEditor. If ANY subtree is
// protected, leave this entire field alone everywhere, including on deletion.
function safeKey(k) {
  if (typeof k !== 'string' || !/^[a-z][a-z0-9_.-]{0,95}$/i.test(k) || Object.hasOwn(Object.prototype, k)) return false
  const key = k.replace(/[._-]/g, '')
  return !/(?:password|passwd|secret|token|keychain|keyring|privatekey|apikey|accesskey|clientkey|signing|signature|credential|auth|cookie|header|bearer|session|account|tenant|identity|permission|privilege|approval|sandbox|allow|deny|whiteList|blackList|trust|policy|capabilit|access|env|command|exec|script|shell|hook|proxy|endpoint|address|listen|socket|workspace|provider|storage|history|prototype|constructor|canWrite|canRead|bypass|admin|elevat|override|unrestrict|danger|defaultPreset|controlPlane)/i.test(key) &&
    !/(?:keys?|pass|pem|cert|pwd|pin|port[s]?|hosts?|hostname|urls?|uris?|paths?|dir|dirs|directory|files?|origins?|roots?|home|ids?|roles?|scopes?|groups?|enabled|disabled|permissions?|writable|readonly|args|tools?|plugins?|models?|users?|email|username|configRef)$/i.test(key) &&
    !/^(?:bind|ip|cwd|pid|owner|mode|server|client|mcp|variables?|logs?|credentials?)$/i.test(key)
}
function safeValue(v, depth = 0) {
  if (depth > 12) return false
  if (Array.isArray(v)) return v.length <= 256 && v.every(x => safeValue(x, depth + 1))
  if (plain(v)) return Object.entries(v).every(([k,x]) => safeKey(k) && safeValue(x, depth + 1))
  if (typeof v === 'string') return v.length <= 4096 && portableValue(v) &&
    !/(?:\$\{|\{\{|:\/\/|(?:^|\s)(?:[a-z]:[\\/]|\\\\|[~./]\/|\/\w)|\b(?:localhost|\d{1,3}(?:\.\d{1,3}){3})\b|(?:password|token|key|secret|auth)\s*[:=]|[a-z0-9_+/-]{32,})/i.test(v)
  return v === null || typeof v === 'boolean' || Number.isFinite(v)
}
function safeNode(node, yaml) {
  if (!node || node.tag || node.anchor || yaml.isAlias(node)) return false
  if (yaml.isSeq(node)) return node.items.every(v => safeNode(v, yaml))
  if (yaml.isMap(node)) return node.items.every(p => safeNode(p.key, yaml) && safeKey(p.key.value) && safeNode(p.value, yaml))
  return yaml.isScalar(node)
}

function read(root, file) {
  const data = readSettingFile(root, file)
  check(!data || (data.length <= 8 * 1024 * 1024 && Buffer.from(data.toString()).equals(data)))
  return data
}
function json(data) { return data ? JSON.parse(data.toString().replace(/^\uFEFF/, '')) : null }
function parse(text, yaml) {
  text = restoreManagedBoundary(text, yaml)
  const { doc, rows, ranges } = parseSettingBlocks(text, yaml)
  return { text, doc, rows, ranges }
}
function profile(root, id, yaml) {
  const home = id === 'main' ? root : resolveSpaceHome(root, id)
  const dir = path.join(home, 'profiles', id === 'main' ? 'desktop' : 'web')
  const pkgFile = path.join(dir, 'package.json'), file = path.join(dir, 'cordis.patch.yml')
  const pkgBytes = read(root, pkgFile), pkg = json(pkgBytes)
  const manifest = id === 'main' ? null : json(read(root, path.join(dir, 'manifest.json')))
  check(Array.isArray(pkg?.dsh?.profile?.bundles) && !pkg.dshWorkspacesSuspended && validPoolMetadata(pkg))
  check(!manifest?.safeMode && (!manifest?.spaceId || manifest.spaceId === id) && manifest?.isolationMode !== 'isolated')
  const before = read(root, file)
  // A missing/temporarily truncated patch is not an instruction to reset peers.
  check(before?.toString().trim() && (stat(file).mode & 0o222))
  fs.accessSync(file, fs.constants.W_OK)
  fs.accessSync(dir, fs.constants.W_OK)
  return { id, home, dir, file, pkgFile, pkgBytes, pkg, manifest, before, ...parse(before.toString(), yaml) }
}

// Hoisted pnpm packages commonly hard-link immutable distribution files to
// the content store. This reader is for package metadata ONLY. Mutable profiles
// still require one link and never use this path for reads or writes.
function metadata(dir, rel) {
  const parts=rel.split(/[\\/]/).filter(k=>k!=='.')
  check(parts.length && parts.every(k=>k && k!=='..' && !k.includes(':')))
  let file=dir
  for (const part of parts) {
    file=path.join(file,part)
    const st=stat(file)
    check(st && !st.isSymbolicLink())
  }
  const st=stat(file)
  check(st.isFile() && st.size<1024*1024 && path.relative(file,fs.realpathSync.native(file))==='')
  const data=fs.readFileSync(file)
  const after=stat(file)
  check(data.length===st.size && after?.ino===st.ino && after.mtimeMs===st.mtimeMs && Buffer.from(data.toString()).equals(data))
  return data
}

// Discover the entry ID from the installed package. Do not trust an arbitrary
// profile row.name to redirect another plugin's override to this resource.
function origin(root, row, yaml) {
  const { name, sourceId, id } = row
  let dir, pool
  if (sourceId === 'main') dir = path.join(root, 'profiles', 'desktop', 'node_modules', ...name.split('/'))
  else {
    pool = getPoolPackageEntry(root, id)
    check(pool?.kind === 'plugin' && pool.name === name && (pool.packageName || pool.current?.packageName || name) === name)
    dir = pool.devLink ? pool.targetPath : path.join(versionDirOf(root, pool.currentVersionId), 'node_modules', ...name.split('/'))
    check(path.relative(dir, fs.realpathSync.native(dir)) === '')
  }
  dir = fs.realpathSync.native(dir)
  const pkg = json(metadata(dir, 'package.json'))
  check(pkg?.name === name)
  const files = [pkg.dsh?.bundle?.patch].flat()
  check(files.length && files.length <= 64)
  const ids = []
  for (const rel of files) {
    check(typeof rel === 'string' && !path.isAbsolute(rel) && !rel.split(/[\\/]/).includes('..'))
    const raw = metadata(dir, rel)
    check(raw && raw.length < 1024 * 1024)
    for (const patch of parseSettingBlocks(raw.toString(), yaml).rows) {
      for (const item of patch?.insert || []) if (item.name === name) ids.push(item.id ?? name)
    }
  }
  const settingId = ids[0]
  check(ids.length === 1 && eligible(settingId) && !/^(?:mcp|ui-|tool-|session-log-|agent-|compaction-|llm-|pwsh-|bash-|workspaces-|permission$|locale$|web$|shortcuts$|plugin-market$|speech-to-text-|subagent-|sandbox|credentials|approval)/i.test(settingId))
  return { dir, pool, settingId, key:hash([id, settingId, pool?.devLink || sourceId === 'main' ? dir : 'pool']) }
}
function mounted(p, row, source, space) {
  const { name, id, sourceId } = row, { pkg, manifest } = p
  check(pkg.dsh.profile.bundles.includes(name) && !manifest?.physicalCopyPlugins?.includes(name))
  check(!Object.hasOwn(pkg.dshPrivatePlugins || {}, name) && !Object.hasOwn(pkg.dshOnlinePlugins || {}, name))
  const meta = pkg.dshPoolPlugins?.[name]
  if (sourceId === 'main') {
    check(!meta && (!space || space.plugins?.includes(name)))
    check(!/(?:^|[\\/])isolated-plugins[\\/]/i.test(pkg.dependencies?.[name] || ''))
  } else {
    const pool = source.pool
    check(meta?.poolId === id && pkg.dependencies?.[name] === poolPluginSpec(source.dir))
    check(pool.devLink ? meta.devLink && meta.targetPath === pool.targetPath :
      !meta.devLink && meta.versionId === pool.currentVersionId && meta.hash === pool.current?.hash)
  }
  const link = path.join(p.dir, 'node_modules', ...name.split('/'))
  if (space) check(stat(link)?.isSymbolicLink() && path.relative(path.dirname(link), fs.realpathSync.native(path.dirname(link))) === '')
  check(path.relative(source.dir, fs.realpathSync.native(link)) === '')
}

function entry(p, name, id, yaml) {
  check(id === name || !p.pkg.dsh.profile.bundles.includes(id))
  const fields = new Map(), protectedFields = new Set(), indices = []
  p.rows.forEach((r, i) => {
    check(!Array.isArray(r?.insert) || !r.insert.some(item => item?.id === id || item?.name === name))
    if (r?.id !== id) return
    const node = p.doc.contents.items[i]
    if (p.ranges.some(s => s.tag.includes(':managed:') && s.start < node.range[0] && node.range[0] < s.end)) return
    check(yaml.isMap(node) && !node.anchor && !node.tag && !node.get('id', true)?.tag &&
      (!r.name || r.name === name) && (!Object.hasOwn(r,'disabled') || r.disabled === false) && r.enabled !== false && r.config?.enabled !== false &&
      Object.keys(r).every(k => ['id','name','disabled','enabled','config'].includes(k)))
    if (!Object.hasOwn(r, 'config')) return
    const cfg = node.get('config', true)
    check(plain(r.config) && yaml.isMap(cfg) && !cfg.tag && !cfg.anchor)
    indices.push(i)
    for (const pair of cfg.items) {
      const key = pair.key.value
      check(typeof key === 'string' && key !== '<<')
      if (!safeKey(key) || !safeNode(pair.key, yaml) || !safeNode(pair.value, yaml) || !safeValue(r.config[key])) protectedFields.add(key)
      else fields.set(key, r.config[key]) // last override wins, including nested maps
    }
  })
  return { p, id, fields, protectedFields, indices, changes:new Map() }
}

// Change only selected config nodes. Untouched rows, managed markers and tags
// stay byte-for-byte in place. Reparse the entire result before committing.
function render(p, entries, yaml) {
  const expected = structuredClone(p.rows), edits = [], append = [], maps = new Map()
  const eol = p.text.includes('\r\n') ? '\r\n' : '\n'
  for (const { id, indices, changes } of entries) {
    if (!indices.length) {
      append.push({ id, config:Object.fromEntries(changes) })
      continue
    }
    for (const [key, value] of changes) {
      const rows = value === undefined ? indices.filter(i => Object.hasOwn(p.rows[i].config, key)) : [indices.at(-1)]
      for (const i of rows) {
        const cfg = p.doc.contents.items[i].get('config', true)
        if (!maps.has(i)) maps.set(i, cfg.clone())
        const next = maps.get(i)
        if (value === undefined) { next.delete(key); delete expected[i].config[key] }
        else { next.set(key, p.doc.createNode(value)); expected[i].config[key] = value }
      }
    }
  }
  for (const [i, next] of maps) {
    const [a,b] = p.doc.contents.items[i].get('config', true).range
    delete next.commentBefore
    delete next.comment
    const indent = ' '.repeat(a - p.text.lastIndexOf('\n', a - 1) - 1)
    const text = yaml.stringify(next,{lineWidth:0}).trimEnd().replaceAll('\n', eol + indent)
    edits.push([a,b,text + (p.text[b-1] === '\n' ? eol : '')])
  }
  if (append.length) {
    expected.push(...append)
    if (p.doc.contents?.flow) {
      const at = p.doc.contents.range[1] - 1
      edits.push([at,at,(p.rows.length ? ', ' : '') + append.map(v => JSON.stringify(v)).join(', ')])
    } else edits.push([p.text.length,p.text.length,eol + yaml.stringify(append,{ lineWidth:0 }).replaceAll('\n',eol)])
  }
  let text = p.text
  for (const [a,b,s] of edits.sort((x,y) => y[0]-x[0])) text = text.slice(0,a) + s + text.slice(b)
  check(isDeepStrictEqual(parseSettingBlocks(text, yaml).rows, expected) && Buffer.byteLength(text) <= 8 * 1024 * 1024)
  return Buffer.from(text)
}

// Keep individual baselines even for an absent field. Otherwise enrolling a
// historical profile, or restarting with old differences, can look like a new
// edit. There is no initial write in either direction, even into blank profiles.
// Only a later unambiguous change (or an explicit choice) may replace a value.
function reconcile(group, previous, decision) {
  const { members } = group
  if (!members.length) return null
  const old = previous?.source === group.source.key ? previous : null
  const joining = decision?.action === 'set' ? members.find(m => m.p.id === decision.targetId && m.joining) : null
  const known = members.filter(m => m !== joining && old?.members.includes(m.p.id))
  const winner = decision?.action === 'resolve' ? members.find(m => m.p.id === decision.targetId) : null
  const keys = new Set(members.flatMap(m => [...m.fields.keys(), ...m.protectedFields]))
  const fields = {}
  let disputed = false
  for (const key of keys) {
    const k = hash(key), baseline = old?.fields[k]
    if (members.some(m => m.protectedFields.has(key))) {
      fields[k] = null
      continue
    }
    const current = new Map(members.map(m => [m, m.fields.has(key) ? hash(m.fields.get(key)) : null]))
    const different = list => new Set(list.map(m => current.get(m))).size > 1
    const changed = baseline === null ? [] : known.filter(m => current.get(m) !== (baseline?.[m.p.id] ?? null))
    const simultaneous = different(changed)
    const peers = members.filter(m => m !== joining)
    const selected = winner || (!simultaneous && changed[0]) || (joining && !different(peers) && peers[0])
    if (selected) for (const m of members) {
      if (!winner && m !== joining && !known.includes(m)) continue
      if (current.get(m) === current.get(selected)) continue
      m.changes.set(key,selected.fields.get(key))
      current.set(m,current.get(selected))
    }
    if (different(members)) disputed = true
    // Do not accept competing edits as a new baseline on the next polling pass.
    fields[k] = Object.fromEntries(members.map(m => [m.p.id, !winner && simultaneous && known.includes(m)
      ? (baseline?.[m.p.id] ?? null) : current.get(m)]))
  }
  if (disputed) for (const m of members) if (m.view) Object.assign(m.view,{status:'conflict',reason:conflict,conflictIds:members.map(n => n.p.id)})
  return { source:group.source.key, members:members.map(m => m.p.id).sort(), fields }
}

function readState(raw) {
  if (raw === null) return { version:1, modes:{}, groups:{} }
  const state = json(raw)
  check(state?.version === 1 && plain(state.modes) && plain(state.groups))
  for (const v of Object.values(state.modes)) check(['local','main','pool'].includes(v))
  for (const v of Object.values(state.groups)) {
    check(validHash(v?.source) && Array.isArray(v.members) && v.members.every(target) && plain(v.fields))
    for (const [key, digests] of Object.entries(v.fields)) {
      check(validHash(key))
      if (digests === null) continue
      check(plain(digests) && Object.entries(digests).every(([id,d]) => target(id) && (d === null || validHash(d))))
    }
  }
  return state
}

export function createResourceFollow({ mainHome, registry, center, installAnchor = null, hostManager, policy }) {
  const root = path.resolve(mainHome), yaml = getYamlModule(installAnchor)
  center ??= createResourceCenter({mainHome:root,registry,installAnchor})
  const dir = path.join(root,'plugin-data','dsh-isolated-workspaces')
  const stateFile = path.join(dir,'resource-follow.json')
  let timer, stamp, ticks = 0

  function snapshot() {
    const raw = read(root,stateFile), state = readState(raw)
    const spaces = new Map(registry.list({includeArchived:false}).filter(s => !s.archived && target(s.id) && s.id !== 'main').map(s => [s.id,s]))
    // list() can degrade to an empty state on a malformed center file. A strict
    // read is required before interpreting any derived whitelist as permission.
    const revision = center.internal.pendingReferences().revision
    const groups = [], cache = new Map(), claims = new Map()
    const get = id => {
      if (!cache.has(id)) cache.set(id, profile(root,id,yaml))
      return cache.get(id)
    }
    for (const row of center.list({viewerId:'main',human:true})) {
      if (row.kind !== 'plugin' || !['main','pool'].includes(row.sourceId) || !eligible(row.name) ||
          row.id !== resourceId(row.sourceId,'plugin',row.name) || !row.bindings?.length) continue
      const group = {row, rows:[], members:[], source:null}
      groups.push(group)
      const join = (p, space, view) => {
        mounted(p,row,group.source,space)
        const member = entry(p,row.name,group.source.settingId,yaml)
        member.view = view
        const claim = `${p.id}:${member.id}`
        const other = claims.get(claim)
        if (other) { group.ambiguous = true; other.ambiguous = true }
        claims.set(claim,group)
        group.members.push(member)
      }
      if (row.enabled && row.visibility === 'public') {
        try {
          group.source = origin(root,row,yaml)
          if (row.sourceId === 'main') join(get('main'))
        } catch { group.source = null }
      }
      for (const b of row.bindings) {
        const s = spaces.get(b.spaceId)
        if (!s) continue
        const view = {id:row.id, name:row.name, settingId:group.source?.settingId || row.name, sourceId:row.sourceId,
          targetId:s.id, mode:'local', status:'blocked', choices:[], conflictIds:[], reason:restricted}
        group.rows.push(view)
        const runtime = hostManager?.instances?.get?.(s.id)
        if (!['shared','scoped'].includes(b.mode) || b.enabled !== true || b.status !== 'active' || b.readOnly || b.writable === false ||
            runtime?.safeMode || runtime?.isolationMode === 'isolated' ||
            s.isolationMode === 'isolated' || s.readOnly || s.safeMode || policyOf(s).inbound !== 'open' ||
            s.allowedGroups?.includes(`deny:plugin:${row.name}`)) continue
        view.reason = blocked
        if (!group.source) continue
        try { join(get(s.id),s,view) } catch { continue }
        const key = `${s.id}:${row.name}`
        const mode = state.modes[key]
        // Switching code sources never silently publishes the old source's config.
        view.mode = mode ? (mode === row.sourceId ? mode : 'local') : (b.mode === 'shared' ? row.sourceId : 'local')
        view.choices = ['local',row.sourceId]
        view.status = view.mode === 'local' ? 'local' : 'active'
        view.reason = view.mode === 'local' ? local : ''
      }
      if (!group.rows.some(v => v.status !== 'blocked')) group.members = []
    }
    for (const g of groups) if (g.ambiguous) {
      g.members = []
      for (const v of g.rows) Object.assign(v,{mode:'local',status:'blocked',choices:[],reason:blocked})
    }
    const rows = groups.flatMap(g => g.rows)
    const token = hash([state,revision,rows,groups.map(g => [g.source?.key, g.members.map(m => [m.p.id,[...m.fields], [...m.protectedFields]])])])
    return {raw,state,groups,rows,revision:token}
  }

  function plan(snap, decision) {
    const {state,groups} = snap, dirty = new Map(), checks = new Set()
    for (const g of groups) {
      const id = g.row.id
      if (decision && decision.id !== id) continue
      const all = g.members
      for (const m of all) if (m.view) {
        const mode = decision?.action === 'set' && decision.targetId === m.p.id ? decision.mode : m.view.mode
        m.joining = m.view.mode === 'local' && mode !== 'local'
        Object.assign(m.view,{status:mode === 'local' ? 'local' : 'active',reason:mode === 'local' ? local : '',conflictIds:[]})
        state.modes[`${m.p.id}:${g.row.name}`] = mode
        m.view.mode = mode
      }
      const members = all.filter(m => m.view?.mode !== 'local')
      const prior = state.groups[id]
      const result = reconcile({...g,members},prior,decision)
      if (result) state.groups[id] = result
      else if (prior) prior.members = []
      for (const m of members) {
        checks.add(m.p)
        if (!m.changes.size) continue
        if (!dirty.has(m.p)) dirty.set(m.p,[])
        dirty.get(m.p).push(m)
      }
    }
    if (!decision) for (const id of Object.keys(state.groups)) {
      if (!groups.some(g => g.row.id === id)) delete state.groups[id]
    }
    return {dirty,checks}
  }

  function report(snap, actor, changed = 0) {
    let rows = snap.rows
    if (actor?.hall !== true) {
      rows = rows.filter(v => actor.id === 'main' ? v.sourceId === 'main' : v.targetId === actor.id)
      if (actor.id === 'main') {
        const unique = new Map()
        for (const v of rows) if (!unique.has(v.id) || v.status === 'active' || v.status === 'conflict') unique.set(v.id,v)
        rows = [...unique.values()]
      }
      return {ok:true,changed:0,rows:rows.map(v => ({...v,targetId:actor.id,choices:[],conflictIds:[]}))}
    }
    return {ok:true,revision:snap.revision,rows,changed}
  }

  const hall = {id:'main',human:true,hall:true}
  function apply(decision) {
    if (policy) return fail('forbidden','仅主端执行联动 / Main host only')
    const snap = snapshot()
    if (decision) {
      if (decision.revision !== snap.revision) return fail('conflict','配置已变化，请刷新 / Settings changed; refresh')
      const {id,targetId,mode,action} = decision
      const item = snap.rows.find(v => v.id === id && v.targetId === targetId)
      const preview = {...snap,state:structuredClone(snap.state)}
      plan(preview)
      if (action === 'set' ? !item?.choices.includes(mode) : !snap.rows.some(v => v.id === id && v.conflictIds.includes(targetId))) {
        return fail('invalid-argument','目标或选择无效 / Invalid target or choice')
      }
      for (const g of snap.groups) for (const m of g.members) m.changes.clear()
    }
    const {dirty,checks} = plan(snap,decision)
    const after = Buffer.from(JSON.stringify(snap.state)+'\n')
    check(after.length <= 8 * 1024 * 1024)
    if (!dirty.size && (after.equals(snap.raw || Buffer.alloc(0)) || (!snap.raw && !Object.keys(snap.state.modes).length))) return report(snap,hall)
    const changes = []
    for (const p of checks) {
      changes.push({file:p.pkgFile,before:p.pkgBytes,after:p.pkgBytes})
      changes.push({file:p.file,before:p.before,after:dirty.has(p) ? render(p,dirty.get(p),yaml) : p.before})
    }
    changes.push({file:stateFile,before:snap.raw,after})
    const homes = [...dirty.keys()].map(p => p.home).sort()
    function commit(i) {
      if (i < homes.length) return withSettingLock(homes[i], () => commit(i+1))
      check(snapshot().revision === snap.revision)
      commitSettingFiles(root,changes)
    }
    commit(0)
    const fresh = snapshot()
    plan(fresh)
    return report(fresh,hall,dirty.size)
  }
  const unavailable = () => fail('unavailable','跟随状态、配置或挂载异常，请检查后刷新 / Check follow state, settings and mounts')
  function run(body, actor) {
    if (!plain(body) || actor?.human !== true || actor.delegated || !target(actor.id) || (actor.hall && actor.id !== 'main') ||
        (policy && (actor.hall || actor.id !== policy.spaceId))) return fail('forbidden','仅限本人查看 / Human viewer required')
    try {
      if (body.action === 'list') {
        const snap = snapshot()
        plan(snap)
        return report(snap,actor)
      }
      if (actor.hall !== true || body.confirmed !== true || !['set','resolve'].includes(body.action)) return fail('forbidden','需要大厅人工确认 / Confirm in hall')
      return apply(body)
    } catch { return unavailable() }
  }
  function scan() { try { return apply(null) } catch { return unavailable() } }
  // Most intervals only stat files; a slow full pass also detects link changes.
  function signature() {
    const files = [stateFile,path.join(dir,'registry.json'),path.join(dir,'resource-center.json')]
    for (const id of ['main',...registry.list({includeArchived:false}).filter(s => s.isolationMode !== 'isolated').map(s => s.id)]) {
      const base = id === 'main' ? path.join(root,'profiles','desktop') : path.join(resolveSpaceHome(root,id),'profiles','web')
      for (const name of ['package.json','manifest.json','cordis.patch.yml']) files.push(path.join(base,name))
    }
    return files.map(file => { const s = stat(file); return `${file}:${s?.ino}:${s?.mtimeMs}:${s?.size}` }).join('|')
  }
  function start() {
    if (timer || policy) return
    const tick = () => {
      try {
        const sig = signature()
        if (sig === stamp && ++ticks < 30) return
        ticks = 0
        const result = scan()
        stamp = result.ok ? sig : null
        return result
      } catch { return unavailable() }
    }
    const result = tick()
    timer = setInterval(tick,2000)
    timer.unref?.()
    return result
  }
  function dispose() { clearInterval(timer); timer = stamp = null }
  return {run,scan,start,dispose}
}
