import { createHash } from 'node:crypto'
import { composeRole, createRoleLibrary, readRoleFile, safeRolePath, roleVisible } from './role-library.js'
import { writeJsonAtomic } from './fs-utils.js'
import { instructions } from './hall/role-plans.js'
import { installRoleHooks } from './hall/role-hooks.js'
import { preferenceAction, preferencePrompt } from './hall/preferences.js'
import { policyOf, policyPatch } from './instance-policy.js'

function sessionKey(id) {
  const key = String(id || '').trim().replace(/^session-/, '')
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(key)) throw Error('无效的对话 ID')
  return key
}
function sessionFile(home, id) {
  const key = createHash('sha256').update(sessionKey(id)).digest('hex')
  return safeRolePath(home, 'role-bindings', `${key}.json`)
}
// Historical requests remain on disk, but role requirements are no longer grants.
export function roleEvents() { return [] }
export function approveRoleGroups() { throw Error('角色不再申请工具权限 / Role requests have expired') }

// Recognize only an entire explicit instruction from a fresh, direct RPC. A tool
// argument, quoted transcript, delegated request or preview never confirms a rule.
function explicitMemory(payload,spaceId) {
  const items=payload?.messages?.filter(m=>m?.role==='user' && m.source?.kind==='user')
  if (items?.length!==1) return
  const m=items[0]
  // The controller records a principal for non-owner remote senders too.
  if (m.source.principal!==undefined || !m.source.rpcId || String(m.source.rpcId).startsWith('dshws-del-') || m.content?.length!==1 || m.content[0].type!=='text') return
  const line=String(m.content[0].text || '').trim()
  if (line.length>560 || /[\r\n\u2028\u2029]/.test(line) || /(?:user|assistant|system|用户|助手)\s*[:：]/i.test(line)) return
  const match=/^(?:(只在这里|仅在这里|仅本空间|只在本空间|only here|in this workspace only)[，,：:\s]*)?(?:请|帮我)?(?:记住|记下|remember\b)[：:,，\s]*(?:(只在这里|仅在这里|仅本空间|只在本空间|only here|in this workspace only)[，,：:\s]*)?(?:(偏好|经验|preference|experience)\s*[：:]\s*)?(.{1,500})$/iu.exec(line)
  if (!match || !match[4].trim() || /(?:原稿|原文|本次对话|聊天记录|时间线|transcript|manuscript|timeline)/i.test(match[4])) return
  const local=match[1] || match[2] || /(?:只在这里|仅在这里|仅本空间|只在本空间|only here|this workspace only)/i.test(match[4])
  return {kind:/^(经验|experience)$/i.test(match[3] || '')?'experience':'preference',text:match[4].trim(),spaceId:local?spaceId:'',status:'confirmed'}
}

export function createRoles({ mainHome, registry, policy, ctx }) {
  const library = createRoleLibrary({ mainHome, registry, policy })
  const { scope } = library, home=policy?.spaceHome
  const lifecycle=installRoleHooks(scope && home && scope!=='main' && !policy?.safeMode ? ctx : null,sessionKey)
  let disposed=false
  const changing=new Set()
  function enabled() {
    if (disposed || !scope || scope==='main' || !home || !mainHome || policy?.safeMode) return false
    const rec=policy.getSpaceRecord?.()
    if (!rec || rec.id!==scope || rec.archived || !policyOf(rec).features.roles) return false
    return !!rec.instancePolicy || !library.read().disabled.includes(scope)
  }
  function agentFor(id) {
    if (!id) return null
    const svc=ctx?.get?.('agents'), key=sessionKey(id)
    return svc?.get?.(id) || svc?.get?.(`session-${key}`) || svc?.get?.(key) || null
  }
  function busy(agent) {
    if (!agent) return false
    if (ctx?.get?.('agents')?.turnBoundaryOf?.(agent.session)?.openTurnStartSeq != null) return true
    return Boolean(agent.busy || agent.running || (agent.status && agent.status!=='idle'))
  }
  function workspaceOf(id) {
    const session=agentFor(id)?.session
    if (!session) return ''
    try {
      const dir=ctx?.get?.('workingDirectory')
      if (dir?.host?.(session)) return ''
      return (dir?.get ? dir.get(session) : session.header?.cwd) || ''
    } catch { return '' }
  }
  function stored(id) {
    if (!id || !home || !scope) return ''
    return readRoleFile(sessionFile(home,id),null)?.binding?.roleId || ''
  }
  function resolve(roleId, data=library.read()) {
    if (!roleId) return null
    const base=data.roles.find(r=>r.id===roleId)
    return roleVisible(base,scope) ? composeRole(base,scope) : null
  }
  function current(id,turn) {
    if (!id || !enabled()) return null
    if (turn && Object.hasOwn(turn,'role')) return turn.role
    const role=resolve(turn?.roleId ?? stored(id))
    if (turn) turn.role=role
    return role
  }
  function preferences(id,roleId,plan={},caller={}) {
    if (!plan || typeof plan!=='object' || Array.isArray(plan)) throw Error('角色条目操作无效')
    if (scope) {
      if (!policyOf(policy.getSpaceRecord()).features.preferences) throw Error('未启用角色偏好 / Role preferences disabled')
      const role=id && current(id,lifecycle.current(id))
      if (!role || (roleId!==undefined && roleId!==role.id)) throw Error('仅可操作当前会话角色的条目')
      roleId=role.id
    }
    if (caller.source==='ai' && (!['list','preview','save'].includes(plan.op || 'list') || (plan.op==='save' && (plan.id || plan.entry?.id || (plan.entry?.status!==undefined && plan.entry.status!=='candidate'))))) throw Error('AI 仅可新增候选')
    const base=library.read().roles.find(r=>r.id===roleId)
    if (!base || (scope && !roleVisible(base,scope))) throw Error('角色不存在或不可见')
    for (const target of [plan.spaceId,plan.entry?.spaceId]) {
      if (target && ((scope && target!==scope) || !roleVisible(base,target) || library.record(target).archived)) throw Error('角色或空间不可用')
    }
    return preferenceAction({mainHome,roleId,spaceId:scope,workspace:scope ? workspaceOf(id) : '',plan,scoped:!!scope})
  }
  function remember(role,entry) {
    const args={mainHome,roleId:role.id}, book=preferenceAction(args)
    const old=book.entries.find(e=>e.kind===entry.kind && e.spaceId===entry.spaceId && !e.workspace && e.text===entry.text && !e.triggers.length && !e.except.length)
    if (old?.status==='confirmed') return
    preferenceAction({...args,plan:{op:'save',revision:book.revision,id:old?.id,entry}})
  }
  function prompt(id,terms='',payload) {
    if (!id || !enabled()) return ''
    const turn=payload && lifecycle.claim(id,payload)
    if (turn?.text!==undefined) return turn.text
    const role=current(id,turn)
    if (!role) return ''
    const preferencesOn=policyOf(policy.getSpaceRecord()).features.preferences
    const entry=preferencesOn && turn && !turn.delegated && explicitMemory(payload,scope)
    let notice=''
    if (entry) {
      try { remember(role,entry); notice='本轮明确要求记住的条目已确认，请勿重复提交。' }
      catch { notice='本轮条目未能保存，请在角色详情核对，不得声称已经记住。' }
    }
    const text=[`当前对话角色：${role.name}（版本 ${role.version}）。本轮用户要求优先；通用偏好优先于空间补充，空间补充仅填空白。`,
      '只补充工作方法，不改变模型、预设、权限或资源。建议仅供参考；不可用时跳过。',instructions(role),
      preferencesOn && preferencePrompt({mainHome,roleId:role.id,spaceId:scope,workspace:workspaceOf(id),terms}),
      role.supplement && `本空间补充（不覆盖通用偏好）：${role.supplement}`,
      preferencesOn && '通过 workspace_inspect 的 role_preferences 仅提交简短偏好或经验候选，不保存聊天、原稿或时间线。仅本空间适用时传当前 spaceId；推断的条目待人工确认。',notice].filter(Boolean).join('\n')
    if (turn) turn.text=text
    return text
  }
  async function select(id,roleId,options={}) {
    const key=sessionKey(id)
    if (!enabled()) throw Error('本空间未启用角色 / Roles disabled')
    if (typeof roleId!=='string') throw Error('请指定角色，空串表示无角色')
    if (changing.has(key)) throw Error('正在更换角色，请稍后重试')
    changing.add(key)
    try {
      if (!agentFor(id)) await ctx?.get?.('sessionController')?.state?.({sessionId:id},new AbortController().signal)
      const agent=agentFor(id)
      if (!agent || !enabled()) throw Error('请打开对话并确认本空间已开启角色')
      if (busy(agent)) throw Error('会话忙碌，请等本轮结束后更换角色')
      const snapshot=library.read()
      if (options.revision!==undefined && options.revision!==snapshot.revision) throw Error('角色已更新，请重新预览再切换')
      const role=resolve(roleId,snapshot)
      if (roleId && !role) throw Error('角色不存在或不可见 / Role unavailable')
      const previous=stored(id)
      writeJsonAtomic(sessionFile(home,id),{schema:1,binding:role ? {roleId} : null})
      return {ok:true,roleId,version:role?.version || null,previous,conflicts:[]}
    } finally { changing.delete(key) }
  }
  function catalogForDelegate() {
    if (!enabled()) return {rolesEnabled:false,roles:[]}
    const data=library.read()
    const roles=data.roles.filter(r=>roleVisible(r,scope)).map(r=>{
      const {id,name,description,expertise='',outputStyle='',prompt,behavior,method,supplement}=composeRole(r,scope)
      return {id,name,description,expertise,outputStyle,prompt:[prompt,behavior,method].filter(Boolean).join('\n'),supplement}
    })
    return {rolesEnabled:true,roles}
  }
  async function dispatchDelegate({action='list',roleId,sessionId,revision}={}) {
    if (action==='select') {
      const result=await select(sessionId,roleId,{revision})
      return {ok:true,roleId:result.roleId,version:result.version}
    }
    if (!['list','preview'].includes(action)) throw Error('请在角色库管理 / Manage roles in the hall')
    const catalog=catalogForDelegate()
    if (action==='preview' && catalog.rolesEnabled) {
      const role=catalog.roles.find(r=>r.id===roleId)
      if (!role) throw Error('角色不存在或不可见')
      return {ok:true,role}
    }
    return {ok:true,enabled:catalog.rolesEnabled,...catalog}
  }
  function checkDelegateChoice(roleId) {
    if (roleId!==undefined && typeof roleId!=='string') throw Error('角色 ID 无效')
    if (roleId && enabled() && !resolve(roleId)) throw Error('角色不存在或不可见，请重新选择 / Role unavailable; select again')
  }
  function prepareDelegate(id,requestId,roleId,deliveryMode) {
    if (!enabled()) return {receipt:{roleNotice:'目标空间未开启角色，本次按无角色派发 / Roles disabled at destination; sent without a role.'},release:()=>{}}
    const prior=deliveryMode==='steer' && roleId===undefined && lifecycle.current(id)
    if (prior?.delegated) {
      // A steering message is part of the open request. Do not re-resolve the
      // role in the middle of a reply or attach it to a later queued turn.
      return {release:()=>{},receipt:{roleApplied:{ok:true,roleId:prior.roleId,version:prior.role?.version || null,temporary:true}}}
    }
    const chosen=roleId ?? stored(id)
    const role=resolve(chosen)
    if (chosen && !role) throw Error('角色不存在或不可见，请重新选择 / Role unavailable; select again')
    const release=lifecycle.reserve(id,requestId,chosen)
    return {release,receipt:{roleApplied:{ok:true,roleId:chosen,version:role?.version || null,temporary:true}}}
  }
  async function dispatch(args={},caller={}) {
    const {action='list',roleId,sessionId:id}=args
    if (scope && args.spaceId && scope!==args.spaceId) throw Error('不能操作其他空间')
    if (action==='enable') {
      if (!scope || scope==='main' || policy.safeMode || typeof args.enabled!=='boolean' || args.revision!==library.read().revision) throw Error('请在空间设置核对并保存角色开关')
      const record=policy.getSpaceRecord()
      if (!record || record.archived) throw Error('空间不可用')
      await policy.updateSpaceRecord(policyPatch(record,{features:{roles:args.enabled}}))
      return {ok:true,enabled:enabled()}
    }
    if (scope && !enabled()) {
      if (action==='list') return {ok:true,enabled:false,spaceId:scope,roles:[],spaces:[],session:null}
      throw Error('本空间未启用角色 / Roles disabled')
    }
    if (action==='preferences') return preferences(id,roleId,args.preferencePlan,caller)
    if (action==='check-import') {
      const result=library.save({action:'draft',role:args.role})
      return {ok:true,rows:[],prompt:result.prompt}
    }
    if (['save','override','create','edit','copy','assign','archive','restore','roster','draft','save-draft','delete-draft','save-team','delete-team'].includes(action)) {
      const plan=args.rolePlan ?? {}
      if (typeof plan!=='object' || Array.isArray(plan) || (scope && args.rolePlan!==undefined)) throw Error('无效的大厅角色计划')
      return library.save({...args,...plan,action,revision:args.revision ?? plan.revision})
    }
    if (action==='select') return select(id,roleId,{revision:args.revision})
    if (action==='request') throw Error('角色不再要求资源；技能和流程仅为建议 / No resource requests for roles')
    const list=library.list(), target=scope || args.spaceId
    if (action==='preview') {
      const base=list.roles.find(r=>r.id===roleId)
      if (!base || (target && !list.spaces.some(s=>s.id===target && s.enabled))) throw Error('角色或空间不可用')
      return {ok:true,revision:list.revision,role:target ? composeRole(base,target) : base,conflicts:[]}
    }
    if (action!=='list') throw Error('未知角色操作')
    const chosen=scope && id ? stored(id) : ''
    const role=chosen && resolve(chosen,list)
    const session=role ? {roleId:chosen,role,version:role.version} : null
    return {...list,session,busy:!!(scope && id && busy(agentFor(id))),...(chosen && !role?{withdrawn:true}:{})}
  }
  function getRolePolicy(id) {
    if (!id || !enabled()) return null
    const role=current(id,lifecycle.current(id))
    return role ? {id:role.id,name:role.name,version:role.version,preferenceOnly:true} : null
  }
  return { dispatch,dispatchDelegate,prompt,select,enabled,getRolePolicy,catalogForDelegate,checkDelegateChoice,prepareDelegate,
    applyDefault:async()=>null,inherit:async()=>null,withoutAuto:fn=>fn(),
    dispose(){disposed=true;lifecycle.dispose()} }
}
