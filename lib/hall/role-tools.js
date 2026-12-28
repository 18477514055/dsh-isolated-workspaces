// The existing actions are routed by the orchestrator (some need a target Host).
// New library actions are local only; never trust a source or action inside rolePlan.
export const roleActions = ['list','save','override','preview','select','enable','check-import',
  'create','copy','archive','restore','assign','roster','draft','save-draft','delete-draft','save-team','delete-team','edit','preferences']

export const roleFields = {
  preferencePlan:{type:'object',description:'roleAction=preferences 搭配 roleId；{op:"list"} 列出；{op:"preview",spaceId,workspace,terms} 试配；{op:"save",revision,entry:{kind:"preference"或"experience",text,spaceId,workspace,triggers:[],except:[]}} 只能新增候选，确认和撤回在大厅。不得记录聊天、原稿或时间线。'},
  rolePlan: { type:'object',description:'创建用 {role:{name,prompt}}，可选 description,avatar,expertise,behavior,method,outputStyle,examples,skills:[],flows:[],experience,references。技能和流程只是建议；不决定模型、工具或预设。新建默认可供所有开启角色的空间选择，不自动绑定。templateId 可选 analyst/editor/reviewer，draft 预览，save-draft 保存草稿，edit 用 role.id，copy/archive/restore 用 roleId。assign 指定 spaceIds 限制范围或 allSpaces:true 和 spaceIds:[] 重新共享。roster 用 spaceId 和 roleOrder 排序。save-team 用 team:{name,leader,mode:parallel或sequential,members:[{id,spaceId,roleId,duty,delegateTo:[]}],handoff,summary}。delete-team 用 teamId，delete-draft 用 draftId。修改和删除需带最新 revision。' },
}

export function dispatchRoleTool({ roles, action, args, caller }) {
  if (!roleActions.includes(action)) throw Error('未知角色操作')
  const { role, rolePlan, spaceId, revision, roleId } = args
  if (action === 'preferences') {
    const plan=args.preferencePlan || {op:'list'}
    if (!['list','preview','save'].includes(plan.op) || (plan.op==='save' && (plan.id || plan.entry?.id || (plan.entry?.status && plan.entry.status!=='candidate')))) throw Error('AI 仅可新增候选；确认、编辑与撤回请在大厅操作')
    return roles.dispatch({action,roleId,preferencePlan:plan},caller)
  }
  return roles.dispatch({ action, role, rolePlan, spaceId, roleId, revision }, caller)
}
