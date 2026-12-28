import { randomUUID } from 'node:crypto'
import { policyOf } from '../instance-policy.js'

export const templates = [
  {id:'analyst',name:'调研员',role:{name:'调研员',description:'核对需求并收集可复核的事实',method:'比较独立来源，区分观察与推断，保留反例。',outputStyle:'先结论，再列证据、出处与待核对项。'}},
  {id:'editor',name:'编辑',role:{name:'编辑',description:'在保留原意的前提下改善稿件',behavior:'保持原作者的叙述视角与用词习惯。',outputStyle:'交付修改稿，列明影响原意的修改。'}},
  {id:'reviewer',name:'评审',role:{name:'评审',description:'独立检查交付物与验收条件',method:'逐项复核要求，标注复现条件与证据位置。',outputStyle:'按影响排序，明确已验证和未覆盖范围。'}},
]

export function instructions(r) {
  return [r.description,r.prompt,...Object.entries({expertise:'擅长任务',behavior:'行为要求',method:'工作方法',outputStyle:'输出风格',
    examples:'示例',experience:'通用经验',references:'参考索引（仅在当前可见范围内使用）',
    skills:'可选技能建议',flows:'可选流程建议'}).map(([key,label])=>{
    const v = Array.isArray(r[key]) ? r[key].join('、') : r[key]
    return v && `${label}：${v}`
  })].filter(Boolean).join('\n')
}

export function unavailable(rec, data) {
  if (!rec) return '空间不存在'
  if (rec.archived) return '空间已归档'
  if (rec.id === 'main' || !policyOf(rec).features.roles) return '空间未启用角色'
  if (!rec.instancePolicy && data.disabled.includes(rec.id)) return '空间已暂停角色'
  return ''
}

export function roster(data, spaceId) {
  const ids = data.roles.filter(r => r.allSpaces === true || r.spaceIds.includes(spaceId)).map(r => r.id)
  const cfg = data.rosters?.[spaceId]
  return {roleOrder:[...new Set([...(cfg?.roleOrder || []).filter(id=>ids.includes(id)),...ids])]}
}

export function teamPlan(input, newId, text, strings) {
  const name = text(input?.name,100,'团队名称')
  if (!name || !Array.isArray(input.members) || !input.members.length || input.members.length > 64) throw Error('请填写团队名称及 1–64 名成员')
  if (!['parallel','sequential'].includes(input.mode)) throw Error('请选择并发或顺序')
  const members = input.members.map(m=>({id:text(m.id,64,'成员 ID'),spaceId:text(m.spaceId,64,'空间 ID'),
    roleId:text(m.roleId === '$new' ? newId : m.roleId,128,'角色 ID'),duty:text(m.duty ?? '',4000,'职责'),delegateTo:strings(m.delegateTo ?? [],'委托对象')}))
  const byId = new Map(members.map(m=>[m.id,m]))
  if (byId.size !== members.length || members.some(m=>!/^[a-z0-9][a-z0-9_-]*$/i.test(m.id)) || !byId.has(input.leader)) throw Error('成员 ID 无效、重复或负责人不存在')
  const active = new Set(), done = new Set()
  function visit(id) {
    if (done.has(id)) return
    if (active.has(id)) throw Error('委托关系成环')
    if (!byId.has(id)) throw Error('委托对象不存在')
    active.add(id); byId.get(id).delegateTo.forEach(visit); active.delete(id); done.add(id)
  }
  members.forEach(m=>visit(m.id))
  return {id: input.id || `team-${randomUUID()}`,name,leader:input.leader,members,mode:input.mode,
    handoff:text(input.handoff ?? '',4000,'交接规则'),summary:text(input.summary ?? '',4000,'汇总规则')}
}
