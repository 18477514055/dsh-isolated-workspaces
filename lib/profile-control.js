import { createHash } from 'node:crypto'
import { callSpaceInternalDelegate } from './space-delegate.js'
import { currentExecution, isDelegated, trustedMainExecution } from './access-control.js'

export const profileField = {
  type:'object', additionalProperties:false, required:['kind','action'],
  description:'main_profile 须 spaceId:main；space_extension 指定运行中的空间 ID，仅 list/install/remove。一次一个目标，无自动授权或同步。',
  properties:{
    kind:{type:'string',enum:['mcp','setting','skill','local_tool','plugin']},
    action:{type:'string',enum:['list','install','update','enable','disable','remove']},
    name:{type:'string',description:'服务名、设置条目 ID、技能名、轻量工具名或包名'},
    settingConfig:{type:'object',description:'setting/update 合并非敏感设置，不含权限和密钥'},
    serverConfig:{type:'object',description:'不含凭据的 {command,args} 或 {url}'},
    content:{type:'string',description:'完整 SKILL.md'},code:{type:'string',description:'轻量工具 ESM 源码'},
    files:{type:'object',description:'受支持的本地插件文件映射，不接受目录或外部文件路径'},
  },
}
export const profileRequest = args => ['main_profile','space_extension'].includes(args.action) || Object.hasOwn(args,'profile')
const error = message => ({ok:false,text:message,error:message})
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const validDetail = detail => typeof detail==='string' && !!detail.trim() && detail.length<=4096 && !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(detail)
const denied='未获本次批准，未执行 / Not approved'
function caller(callCtx) {
  const s=callCtx?.agent?.session, id=s?.id || s?.header?.id
  if(typeof id!=='string'|| !/^[A-Za-z0-9._:-]{1,200}$/.test(id) || Object.hasOwn(Object.prototype,id) ||
    (s.header?.id && s.header.id!==id) || s.header?.parentSessionId || ['subagent','scheduled','schedule','automation','delegated'].includes(s.header?.origin) ||
    !callCtx.callId || callCtx.signal?.aborted) return null
  return id
}
export function ordinaryProfile(args) {
  const p=args?.profile
  return args?.action==='main_profile' && args.spaceId==='main' && p?.kind==='setting' && p.action==='update' &&
    ['ui-theme','locale'].includes(p.name)
}

function validate(args) {
  const main = args.action === 'main_profile', p = args.profile
  if ((!main && args.action !== 'space_extension') || !args.spaceId || main !== (args.spaceId === 'main') ||
      Object.keys(args).some(k=>!['spaceId','action','profile'].includes(k))) throw Error('请明确指定单一目标 / Specify one target')
  if (!p || !profileField.properties.kind.enum.includes(p.kind) || !profileField.properties.action.enum.includes(p.action) ||
      (!main && (p.kind === 'setting' || !['list','install','remove'].includes(p.action)))) throw Error('不支持的档案操作 / Unsupported profile operation')
  if (p.action !== 'list' && (typeof p.name !== 'string' || !/^[\w@][\w./@-]{0,127}$/.test(p.name) || p.name.includes('..'))) throw Error('名称无效 / Invalid name')
  const field = {mcp:'serverConfig',setting:'settingConfig',skill:'content',local_tool:'code',plugin:'files'}[p.kind]
  const needs = ['install','update'].includes(p.action)
  if (Object.keys(p).some(k=>!['action','kind','name',...(needs?[field]:[])].includes(k)) ||
      (needs && (!p[field] || typeof p[field] !== profileField.properties[field].type || Array.isArray(p[field]))) ||
      (p.action==='list' && p.name != null)) throw Error('档案参数不匹配 / Invalid profile arguments')
  if (Buffer.byteLength(JSON.stringify(p)) > 768*1024) throw Error('档案请求过大 / Request too large')
  return main
}

async function planTarget(env,args) {
  const main = validate(args), {profile:p,spaceId} = args
  if (main) {
    const prepare = ['mcp','setting'].includes(p.kind) ? (await import('./main-profile.js')).prepareMainProfile
      : (await import('./main-extension.js')).prepareMainExtension
    return prepare({mainHome:env.mainHome,installAnchor:env.installAnchor},p)
  }
  const check = ()=>{
    const space = env.registry.get(spaceId), inst = env.hostManager.instances.get(spaceId)
    if (!space || space.archived || space.isolationOptions?.controlPlaneScope === 'minimal' || !inst || inst.safeMode ||
        inst.controlPlaneScope === 'minimal' || !['running','keepalive'].includes(inst.state)) throw Error('目标空间需正常运行且开放完整控制面 / Start the target in full mode')
    return inst
  }
  const inst = check(), write = p.action !== 'list'
  const snapshot = ()=>digest([env.registry.get(spaceId),inst.startedAt,inst.pid,inst.origin,inst.mcpProxyToken])
  const expected=snapshot()
  let detail = ''
  if (p.serverConfig) {
    const cfg = p.serverConfig
    if (Object.keys(cfg).some(k=>!['url','command','args','transport'].includes(k)) || /(?:password|secret|token|api[-_]?key|authorization|cookie)/i.test(JSON.stringify(cfg))) throw Error('不要提交凭据 / No credentials')
    if (cfg.url) {
      const u = new URL(cfg.url)
      if (u.username || u.password || u.search || u.hash || !['http:','https:'].includes(u.protocol)) throw Error('URL 不得包含凭据或参数')
    }
    detail = JSON.stringify(cfg)
    if (detail.length > 1300) throw Error('命令过长，无法完整核对 / Command too long for review')
  } else if (p.action === 'install') detail = 'SHA256: '+createHash('sha256').update(JSON.stringify(p)).digest('hex')
  return {write,summary:`${spaceId} · ${p.kind} / ${p.action} / ${p.name || ''}\n${detail}\n仅此空间。安装的代码可按宿主权限运行。 / Target only. Installed code may run with Host privileges.`,
    async apply(){
      if (check() !== inst || snapshot()!==expected) throw Error('目标已重启或配置变化 / Target changed')
      const r = await callSpaceInternalDelegate({hostManager:env.hostManager,spaceId,subroute:'peer-asset',body:p,timeoutMs:20000})
      return {kind:p.kind,action:p.action,needsReload:!!r.needsReload,items:r.items.map(({name,state,removable})=>({name,state,removable}))}
    }}
}

export async function nativeApproval(ctx,callCtx,detail,toolName='workspaces_app_settings') {
  try {
    const service = ctx?.get?.('approval'), sid=caller(callCtx)
    if (!service?.request || !sid || !validDetail(detail) || currentExecution()?.delegated) return false
    const {agent,callId,signal}=callCtx, expires=Date.now()+120000
    const decision = await service.request({agent,toolName,callId,reason:detail,displayReason:{zh:detail,en:detail},signal})
    return decision==='allowed-once' && Date.now()<=expires && caller(callCtx)===sid && callCtx.agent===agent && callCtx.callId===callId && !signal?.aborted
  } catch {return false}
}

// The optional fourth argument is supplied only by the authenticated hall, never from tool args.
export async function executeProfile(env,raw,callCtx,hallApproval) {
  try {
    const args = structuredClone(raw)
    const sid=caller(callCtx), local=()=>!!sid && caller(callCtx)===sid && !isDelegated(env.mainHome,'main',sid) &&
      (!currentExecution() || (trustedMainExecution() && currentExecution().sessionId===sid))
    if(args?.profile?.action!=='list' && !hallApproval && !local()) return error(denied)
    const plan = await planTarget(env,args)
    const detail = `目标 / Target: ${args.spaceId}\n${plan.summary}\n不联动其他档案 / No automatic sync.`
    if (hallApproval || (plan.write && !ordinaryProfile(args))) {
      const allowed = hallApproval ? await hallApproval(detail) : await nativeApproval(env.ctx,callCtx,detail)
      if (allowed !== true) return error(denied)
    }
    if(plan.write && !hallApproval && !local()) return error(denied)
    const result = await plan.apply()
    if (!result || result.ok === false) return error('未取得有效回执，请先查清单 / Check inventory before retrying')
    const summary = `${args.spaceId} · ${args.profile.kind} / ${args.profile.action}。${plan.write?'仅更新目标档案，未代为授权、同步或重启。':''}`
    const payload = {...result,ok:true,spaceId:args.spaceId,summary}
    return {ok:true,text:summary+'\n'+JSON.stringify(payload),data:JSON.stringify(payload)}
  } catch (e) {
    const message = String(e?.message || '')
    return error(!e?.code && message.length <= 300 && !/[\r\n]|[A-Za-z]:\\|Bearer |https?:\/\//i.test(message) ? message : '档案操作未完成，请先核对清单 / Check inventory before retrying')
  }
}

// A batch ticket stays in this process and this invocation. Tools only provide
// explicit ids. Validation and confirmation are barriers, not per-item prompts.
export async function executeUpdateBatch(env,ids,callCtx,review) {
  const {installer}=env, peer=!!review, sid=peer?review.sessionId:caller(callCtx)
  const rows=[]
  const respond=(ok,message)=>{
    const items=rows.map(({id,kind,name,current,latest,status,needsReload,deferred})=>({id,kind,name,current,latest,status:!ok && !inProgress && status!=='current'?'not-started':status,needsReload,deferred}))
    const data=JSON.stringify({ok,action:'batch_update',items})
    return {ok,text:`${message}\n${data}`,data,...(!ok?{error:message}:{})}
  }
  const direct=()=>!!sid && caller(callCtx)===sid && !isDelegated(env.mainHome,'main',sid) &&
    (!currentExecution() || (trustedMainExecution() && currentExecution().sessionId===sid)) && !env.ctx?.getRoles?.()?.getRolePolicy?.(sid)
  const can=()=>peer ? review.current()===true : direct()
  const validId=id=>typeof id==='string' && /^pool:(plugin|skill|mcp):[\w.%-]{1,256}$/.test(id)
  const version=v=>typeof v==='string' && /^[\w.+-]{1,128}$/.test(v)
  const safeName=n=>typeof n==='string' && /^[\w@./-]{1,214}$/.test(n)
  let inProgress=false
  try {
    if(!sid || !can() || !Array.isArray(ids) || !ids.length || ids.length>16 || new Set(ids).size!==ids.length || !ids.every(validId)) return respond(false,'请选择 1–16 个不同的托管资源 / Select 1–16 distinct managed resources')
    const exact=[...ids]
    const center=env.center || (await import('./resource-center.js')).createResourceCenter(env)
    const ctx={sessionId:peer?`${review.sourceId}:${sid}`:sid,signal:callCtx?.signal}
    const inspect=(id,item)=>{
      if(item?.ok!==true || item.id!==id || !safeName(item.name) || !['mcp','plugin','skill'].includes(item.kind) ||
          !version(item.current) || !version(item.latest) || typeof item.available!=='boolean' ||
          (item.available && (!item.token || !item.proof))) throw Error('invalid plan')
      const refs=center.internal.references(id)
      if(!refs?.ok || !Array.isArray(refs.references) || !Array.isArray(refs.unknown) || !Array.isArray(refs.busy) || typeof refs.hold!=='boolean') throw Error('unknown consumers')
      const deferred=refs.hold || item.deferred===true
      const needsReload=item.needsReload===true || (item.kind==='plugin' && refs.references.length>0)
      const status=!item.available?'current':deferred?'waiting':needsReload?'reload':'ready'
      const {kind,name,current,latest,token,proof}=item
      return {id,kind,name,current,latest,status,needsReload,deferred,token,stamp:digest([id,kind,name,current,latest,status,proof,refs.references,refs.hold,needsReload])}
    }
    for(const id of exact) {
      if(!can()) throw Error('revoked')
      rows.push(inspect(id,await installer.previewManagedUpdate(id,ctx)))
    }
    const updates=rows.filter(row=>row.status!=='current')
    if(!updates.length) {
      if(peer && !await review.noop()) return respond(false,denied)
      return respond(true,'已是当前版本 / Already current')
    }
    const labels={current:'已最新 / current',waiting:'等待空闲或复核 / wait',reload:'需重载 / reload',ready:'可更新 / ready'}
    const detail=['公共池批量更新 / Managed pool updates',...rows.map(r=>`${r.id} · ${r.current} → ${r.latest} · ${labels[r.status]}${r.needsReload && r.status==='waiting'?' · 需重载 / reload':''}`),
      '只更新列出的版本。共享接入可能需要重载或等待；不重启、不删除原始来源。执行失败将停止后续项。 / Only listed versions; shared users may wait or reload. No restart or source deletion. Stop on failure.',
      `Revision: ${digest(rows.map(r=>r.stamp))}`].join('\n')
    if(!can() || !validDetail(detail)) return respond(false,'清单失效或过长，请拆分 / Stale or oversized plan; split the batch')
    const allowed=peer ? await review.approve(detail) : await nativeApproval(env.ctx,callCtx,detail,'workspaces_pool_install')
    if(allowed!==true || !can()) return respond(false,denied)
    // Recheck *every* selected update before publishing the first. A changed
    // release, binding, or disposition invalidates the complete review.
    for(const row of updates) {
      const next=await installer.validateManagedUpdate({token:row.token},ctx)
      if(!can() || inspect(row.id,next).stamp!==row.stamp) throw Error('plan drift')
    }
    for(const row of updates) row.status='not-started'
    for(const row of updates) {
      if(!can() || (peer && !await review.recheck())) throw Error('revoked')
      if(inspect(row.id,await installer.validateManagedUpdate({token:row.token},ctx)).stamp!==row.stamp || !can()) throw Error('plan drift')
      inProgress=true
      row.status='unverified'
      const result=await installer.updateManaged({token:row.token},ctx)
      if(!result?.ok || result.id!==row.id || result.latest!==row.latest || result.current!==row.current || typeof result.deferred!=='boolean') throw Error('receipt mismatch')
      row.deferred=result.deferred
      row.status=result.deferred?'waiting':row.needsReload?'reload':'updated'
    }
    return respond(true,'已处理确认清单，请按项核对等待和重载状态 / Check each result for pending switches or reloads')
  } catch {
    return respond(false,inProgress ? '批次已停止；请核对逐项回执，不要直接重试 / Stopped; check each receipt before retrying' : '无法复核整批版本或访问权限，未提交 / Batch verification failed; no updates submitted')
  }
}
