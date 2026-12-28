/** Shared role definitions, not agents or team-board aliases. Never copy sessions into the library. */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeJsonAtomic } from './fs-utils.js'
import { isValidSpaceId } from './paths.js'
import { instructions, roster, teamPlan, templates, unavailable } from './hall/role-plans.js'

function text(value, max, label) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw Error(`无效的 ${label}（最多 ${max} 字符）`)
  if (/(?:-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:bearer\s+|sk-|gh[pousr]_|github_pat_|sec_|AKIA)[\w.-]{8,}|(?:api[_-]?key|token|password|authorization|cookie|secret|密码|密钥|令牌)["']?\s*[:=：]\s*\S+|:\/\/[^/\s]+@)/i.test(value)) throw Error('请勿在角色库中保存凭据')
  return value.trim()
}
function strings(values, label) {
  if (!Array.isArray(values) || values.length > 256) throw Error(`无效的 ${label} 列表`)
  return [...new Set(values.map(v => text(v, 256, label)).filter(Boolean))]
}
function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('配置必须为对象')
  return value
}
function fields(input, base) {
  const result = {}
  if (base || Object.hasOwn(input,'prompt')) result.prompt = text(input.prompt ?? '',32000,'工作说明')
  if (!base) return result
  for (const key of ['skills','flows']) result[key] = strings(input[key] ?? [],key)
  for (const [key,limit] of Object.entries({avatar:128,expertise:2000,behavior:4000,method:4000,outputStyle:4000,
    examples:8000,experience:8000,references:8000})) {
    if (Object.hasOwn(input,key)) result[key] = text(input[key],limit,key)
  }
  return result
}
function checkSpace(id, valid) {
  if (!isValidSpaceId(id) || !valid.has(id) || id === 'constructor' || id === 'prototype') throw Error('空间不存在或无权分配')
}
function definition(input, old, valid, draft=false) {
  const r = { ...old, ...object(input) }
  const name = text(r.name, 100, '角色名称')
  if (!name) throw Error('请填写角色名称')
  const spaceIds = strings(r.spaceIds ?? [], '可见空间')
  spaceIds.forEach(id => { if (!old?.spaceIds?.includes(id)) checkSpace(id, valid) })
  const allSpaces = r.allSpaces === true
  const overrides = {...old?.overrides}
  for (const [id, patch] of Object.entries(object(input.overrides ?? {}))) {
    checkSpace(id,valid)
    if (allSpaces || spaceIds.includes(id)) overrides[id] = fields(object(patch), false)
  }
  const work = fields(r,true)
  if (!draft && !work.prompt && !work.method && !work.behavior) throw Error('请填写工作说明 / Enter work instructions')
  // Historical resource fields stay inert on disk; never copy them into a new role or a live projection.
  return { ...old, id: old?.id || `role-${randomUUID()}`, name, description: text(r.description ?? '', 2000, '角色介绍'),
    ...work, allSpaces, spaceIds, overrides, version: (old?.version || 0) + 1 }
}

export const roleVisible = (role,id) => !!role && !!id && id !== 'main' && (role.allSpaces === true || role.spaceIds?.includes(id) === true)
function baseFields(r) {
  return {id:r.id,name:text(r.name,100,'角色名称'),description:text(r.description ?? '',2000,'角色介绍'),version:r.version,...fields(r,true)}
}
export function composeRole(role, id) {
  if (!roleVisible(role,id)) throw Error('角色不存在或不可见 / Role unavailable')
  const supplement = fields(role.overrides?.[id] || {},false).prompt || ''
  return {...baseFields(role),supplement}
}

// Check each managed component before reads and writes; bindings must never
// write through a redirected directory.
export function safeRolePath(root, ...parts) {
  let p = root
  for (const part of ['',...parts.slice(0,-1)]) {
    p = path.join(p,part)
    const stat = fs.lstatSync(p,{throwIfNoEntry:false})
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw Error('角色数据目录含链接或类型异常')
  }
  const file = path.join(p,parts.at(-1))
  const st = fs.lstatSync(file,{throwIfNoEntry:false})
  if (st && (!st.isFile() || st.nlink !== 1 || st.isSymbolicLink())) throw Error('角色数据文件含链接或类型异常')
  return file
}

export function readRoleFile(file, initial) {
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw Error('文件类型或体积异常')
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (data?.schema !== 1) throw Error('版本未知')
    return data
  } catch (err) {
    if (err.code === 'ENOENT') return initial
    throw Error(`角色数据 ${path.basename(file)} 无法读取，已保留原件`)
  }
}

// Multiple Host processes can edit the personal library. Lock just the synchronous read/CAS/rename.
export function mutateRoleFile(file, initial, edit) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const lock = file + '.lock'
  let fd
  try { fd = fs.openSync(lock, 'wx', 0o600) } catch (err) {
    if (err.code === 'EEXIST') throw Error('角色配置正在写入，请刷新后重试')
    throw err
  }
  try {
    const data = readRoleFile(file, initial)
    const result = edit(data)
    if (Buffer.byteLength(JSON.stringify(data, null, 2)) > 15 * 1024 * 1024) throw Error('角色数据过大，请精简配置')
    writeJsonAtomic(file, data)
    return result
  } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
}

export function createRoleLibrary({ mainHome, registry, policy }) {
  const scope = policy?.spaceId || ''
  const file = () => safeRolePath(mainHome,'plugin-data','dsh-isolated-workspaces','personal-roles.json')
  const blank = () => ({ schema: 1, revision: 0, roles: [], disabled: [] })
  function checked(data) {
    if (!Array.isArray(data.roles) || !Array.isArray(data.disabled) || !Number.isSafeInteger(data.revision)) throw Error('角色库数据异常，拒绝覆盖')
    for (const key of ['teams','drafts','archivedRoles']) {
      if (data[key] === undefined) data[key] = []
      if (!Array.isArray(data[key])) throw Error('角色库数据异常，拒绝覆盖')
    }
    if (data.rosters === undefined) data.rosters = {}
    object(data.rosters)
    return data
  }
  function read() { return checked(mainHome ? readRoleFile(file(), blank()) : blank()) }
  function record(id) {
    if (scope && scope !== id) throw Error('请在目标空间操作')
    const rec = scope ? policy.getSpaceRecord() : registry.get(id)
    if (!rec) throw Error('空间不存在')
    return rec
  }
  function project(r,enabledIds) {
    const ids = scope ? [scope] : r.allSpaces ? (enabledIds ?? records().filter(s=>!unavailable(s,{disabled:[]})).map(s=>s.id)) : r.spaceIds
    const overrides = Object.fromEntries(Object.entries(r.overrides || {}).filter(([id])=>!scope || scope===id).map(([id,p])=>[id,fields(p,false)]))
    return { ...baseFields(r), allSpaces:r.allSpaces===true, spaceIds:ids, overrides }
  }
  function records() { return scope ? [record(scope)] : registry.list({ includeArchived: true }) }
  function list() {
    const data = read()
    const spaces = records().map(rec=>({id:rec.id,name:rec.name,experienceMode:rec.experienceMode || 'classic',archived:!!rec.archived,
      enabled:!policy?.safeMode && !unavailable(rec,data),...roster(data,rec.id)}))
    const enabledIds=spaces.filter(s=>s.enabled).map(s=>s.id)
    const roles = data.roles.filter(r => !scope || (spaces[0].enabled && roleVisible(r,scope))).map(r=>project(r,enabledIds))
    if (scope && !spaces[0].enabled) spaces[0].roleOrder=[]
    if (scope) roles.sort((a,b)=>spaces[0].roleOrder.indexOf(a.id)-spaces[0].roleOrder.indexOf(b.id))
    return { ok:true,revision:data.revision,spaceId:scope,enabled:!scope || spaces[0].enabled,roles,spaces,
      ...(!scope ? {archivedRoles:data.archivedRoles.map(r=>project(r,enabledIds)),teams:data.teams,drafts:data.drafts.map(d=>({id:d.id,role:baseFields(d.role)})),templates:structuredClone(templates)} : {}) }
  }
  function save(args) {
    if (!mainHome || policy?.safeMode) throw Error('当前不能写入个人角色库')
    if (scope && args.spaceId && args.spaceId !== scope) throw Error('不能写其他空间')
    const {action} = args
    if (scope && action !== 'override') throw Error('请在大厅管理角色库')
    const rows = new Map(records().map(rec=>[rec.id,rec]))
    const visible = new Set(rows.keys())
    const template = args.templateId && templates.find(t=>t.id === args.templateId)
    if (args.templateId && !template) throw Error('角色模板不存在')
    if (action === 'draft') {
      const role = definition({...template?.role,...object(args.role || {}),spaceIds:[],overrides:{}},null,visible,true)
      return {ok:true,prompt:instructions(role),role}
    }
    return mutateRoleFile(file(), blank(), data => {
      checked(data)
      const fresh = (action === 'create' || action === 'save-draft') && !args.draftId && !args.team?.id
      if (!(fresh && args.revision === undefined) && args.revision !== data.revision) throw Error('角色库已变化，请刷新后核对差异再保存')
      const pending = [], detail = {}
      let role, changed
      const id = scope || args.spaceId
      function lookup(items,key,label) {
        const item = items.find(x=>x.id === key)
        if (!item) throw Error(`${label}不存在`)
        return item
      }
      function saveTeam(input,newId) {
        const next = teamPlan(object(input),newId,text,strings)
        const old = input.id && lookup(data.teams,input.id,'团队')
        const issues = []
        for (const {roleId,spaceId} of next.members) {
          const reason = unavailable(rows.get(spaceId),data) || (!data.roles.some(r=>r.id === roleId && roleVisible(r,spaceId)) && '团队角色不可用')
          if (reason) issues.push({spaceId,roleId,reason})
        }
        if (issues.length) {
          if (!newId) throw Error(issues.map(x=>`${x.spaceId}：${x.reason}`).join('；'))
          pending.push(...issues); return
        }
        if (old) data.teams[data.teams.indexOf(old)] = next
        else data.teams.push(next)
        detail.team = next; detail.teamId = next.id
      }
      if (action === 'override') {
        checkSpace(id, visible)
        if (unavailable(rows.get(id),data)) throw Error('目标空间未启用角色')
        role = data.roles.find(r => r.id === args.roleId && roleVisible(r,id))
        if (!role) throw Error('角色未分配到此空间')
        if (Object.keys(object(args.patch)).some(key=>key!=='prompt')) throw Error('本空间只可补充工作说明')
        const patch = fields(args.patch, false)
        role.overrides ??= {}
        if (Object.keys(patch).length) role.overrides[id] = patch
        else delete role.overrides[id]
        // Local changes must not trigger a version prompt in unrelated spaces.
      } else if (action === 'roster') {
        checkSpace(id,visible)
        const reason = unavailable(rows.get(id),data)
        if (reason) throw Error(reason)
        const prior = roster(data,id)
        const roleOrder = strings(args.roleOrder ?? prior.roleOrder,'角色排序')
        if (args.defaultRoleId) throw Error('新对话不设置默认角色')
        if (roleOrder.some(r=>!prior.roleOrder.includes(r))) throw Error('角色不可用')
        data.rosters[id] = {roleOrder}
        Object.assign(detail,roster(data,id))
      } else if (action === 'save-team') saveTeam(args.team)
      else if (action === 'delete-team' || action === 'delete-draft') {
        const items = action === 'delete-team' ? data.teams : data.drafts
        const found = lookup(items,action === 'delete-team' ? args.teamId : args.draftId,'记录')
        items.splice(items.indexOf(found),1)
      } else if (action === 'archive' || action === 'restore') {
        const [from,to] = action === 'archive' ? [data.roles,data.archivedRoles] : [data.archivedRoles,data.roles]
        role = lookup(from,args.roleId,'角色')
        from.splice(from.indexOf(role),1); to.push(role); changed = role.id
      } else if (action === 'copy') {
        const source = lookup([...data.roles,...data.archivedRoles],args.roleId,'角色')
        role = definition({...source,name:args.name || `${source.name.slice(0,95)} 副本`,allSpaces:true,spaceIds:[],overrides:{}},null,visible)
        data.roles.push(role)
      } else if (['save','create','assign','save-draft','edit'].includes(action)) {
        const draft = !scope && args.draftId && lookup(data.drafts,args.draftId,'草稿')
        const r = action === 'assign' ? {id:args.roleId,spaceIds:args.spaceIds} :
          {...template?.role,...draft?.role,...object(args.role ?? (template || draft ? {} : null))}
        if (['create','save-draft'].includes(action) && r.id) throw Error('新建角色不能指定 ID')
        if (['assign','edit'].includes(action) && !r.id) throw Error('请指定角色 ID')
        if (action === 'assign' && !Array.isArray(args.spaceIds)) throw Error('请指定分配空间')
        const old = data.roles.find(item => item.id === r.id)
        if (r.id && !old) throw Error('角色不存在')
        if (args.defaultSpaceIds?.length) throw Error('新对话不设置默认角色')
        const requested = scope ? [scope] : strings(r.spaceIds ?? old?.spaceIds ?? args.spaceIds ?? (args.spaceId ? [args.spaceId] : []),'可见空间')
        if (action === 'save-draft') {
          const {id:unusedId,version:unusedVersion,...body} = definition({...r,allSpaces:r.allSpaces!==false,spaceIds:requested},null,visible,true)
          const entry = {id:draft?.id || `draft-${randomUUID()}`,role:body}
          if (draft) data.drafts[data.drafts.indexOf(draft)] = entry
          else data.drafts.push(entry)
          return {ok:true,revision:++data.revision,draft:entry,draftId:entry.id}
        }
        const allSpaces = action === 'assign' ? args.allSpaces===true : old ? old.allSpaces===true : r.allSpaces!==false
        role = definition({...r,allSpaces,spaceIds:allSpaces ? [] : requested},old,visible)
        if (old) data.roles[data.roles.indexOf(old)] = role
        else data.roles.push(role)
        changed = role.id
        if (draft) data.drafts.splice(data.drafts.indexOf(draft),1)
        if (args.team) saveTeam(args.team,role.id)
      } else throw Error('未知角色操作')
      if (changed) for (const [spaceId,cfg] of Object.entries(data.rosters)) {
        if (cfg.defaultRoleId === changed || cfg.roleOrder?.includes(changed)) data.rosters[spaceId] = roster(data,spaceId)
      }
      const enabledIds=[...rows.values()].filter(s=>!unavailable(s,data)).map(s=>s.id)
      return {ok:true,revision:++data.revision,pending,...detail,...(role ? {role:project(role,enabledIds),roleId:role.id} : {})}
    })
  }
  return { read, list, record, save, scope }
}
