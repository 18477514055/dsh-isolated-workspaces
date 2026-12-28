/**
 * 实验室统一管理器。持久登记、写入协调、后台实例与工程验收相互独立。
 *
 * 相比 rc.2 候选版的核心解耦与升级：
 * - 不锁创建对话：按管理权限（主端 / `canManageLabs` 空间 / 本机已获准外部应用）共享大厅持久登记（Q24、Q75–Q76）；
 * - 单实验室排他写锁（`.write.lock`）：同一实验室同一时间仅 1 个修改方，支持主动释放、交接与失联 PID 自动恢复（Q30、Q70）；
 * - 移除全局单间限制：支持多间实验室各自独立启停，各自声明生命周期策略（`follow-dsh`/`resident`/`stop-on-idle`，Q44、Q68）；
 * - 控制器与大厅解耦：运行态与锁落盘于共享 `labs/` 目录，原 DSH 关闭后 CLI 与后续打开的大厅共享一致视图（Q52、Q62–Q63）；
 * - 双起点同等重要 + 原地登记外部工程：`blank` / `kernel`（随包离线最小内核）/ `replica`（桌面副本）/ `attach`（外部工程，Q40、Q46）；
 * - 6 项独立收尾动作（停运保留/释放运行副本/归档与恢复/仅留交付物/设自动回收/彻底删除受管副本，Q33）与独立故障保底（Q69）；
 * - 通用业务 CLI 封装（Q48）、导回普通空间兼容性预检（Q74）、默认禁止实验室改造主界面自身（Q77）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { resolveSpaceHome, isValidSpaceId } from './paths.js'
import { isDelegated } from './access-control.js'
import { policyOf, canManageLabs } from './instance-policy.js'
import { startOwned, connectOwned } from './lab-owner.js'
import { KERNEL_RUNTIME_VERSION } from './lab-kernel.js'
import { initProject } from './lab-project.js'
import { createLabAuthStore, getGlobalLabSettings, setGlobalLabSettings, consumeCliPermit } from './lab-auth.js'
import { packageLabCli, unregisterShortCommand, exportPortableCliBundle, importPortableCliBundle } from './lab-cli-packager.js'
import { preserve, rehydrate } from './lab-preserve.js'
import { transfer } from './lab-transfer.js'
import { withLabMutex } from './lab-mutex.js'
import { safeRemoveDir } from './fs-utils.js'

const idOK = id => typeof id === 'string' && /^lab-[a-f0-9]{16}$/.test(id)
const nonce = () => randomBytes(8).toString('hex')
const now = () => new Date().toISOString()
const error = (code, detail = '') => ({
  ok: false,
  code,
  error: detail ? `${detail} (${code})` : `实验室操作未完成 / Laboratory operation failed: ${code}`,
})
const check = (condition, code = 'LAB_INVALID', detail = '') => {
  if (!condition) throw Object.assign(Error(detail || code), { code, detail })
}
const failure = e => error(/^LAB_[A-Z0-9_]{1,48}$/.test(e?.code) ? e.code : 'LAB_IO', e?.detail || '')

const UI_ACTIONS = new Set([
  'list', 'inspect', 'report', 'compare', 'create', 'attach', 'start', 'restart', 'stop',
  'verify', 'snapshot', 'restore', 'archive', 'unarchive', 'cleanup', 'logs', 'recover_process',
  'lock', 'set_handoff', 'package_cli', 'export_to_space', 'kernel_info', 'auth_list', 'auth_revoke',
  'settings_get', 'settings_set', 'task', 'queue', 'retry_build',
])
export const isLabUI = args => UI_ACTIONS.has(args?.action)

const VALID_KINDS = new Set(['blank', 'kernel', 'replica', 'external'])
const VALID_LIFECYCLES = new Set(['follow-dsh', 'resident', 'stop-on-idle'])

function directory(p, create = false) {
  if (create && !fs.lstatSync(p, { throwIfNoEntry: false })) {
    try { fs.mkdirSync(p, { mode: 0o700 }) } catch(e) { if(e.code!=='EEXIST')throw e }
  }
  const s = fs.lstatSync(p)
  check(s.isDirectory() && !s.isSymbolicLink() && !path.relative(p, fs.realpathSync.native(p)), 'LAB_PATH')
  return p
}

function readJsonFile(p) {
  const s = fs.lstatSync(p)
  check(s.isFile() && s.nlink === 1 && s.size < 512 * 1024, 'LAB_METADATA')
  return JSON.parse(fs.readFileSync(p, 'utf8'))
}

function saveJsonFile(p, data) {
  directory(path.dirname(p))
  const tmp = `${p}.${nonce()}`
  const body = JSON.stringify(data, null, 2) + '\n'
  check(Buffer.byteLength(body) < 512*1024, 'LAB_METADATA')
  fs.writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 })
  try { fs.renameSync(tmp, p) } finally { try { fs.unlinkSync(tmp) } catch {} }
}

function exited(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true
  try { process.kill(pid, 0); return false } catch (e) { return e.code === 'ESRCH' }
}

function redactLine(line) {
  return String(line || '')
    .replace(/\?(?:token|ticket|code|auth|key)=\S+/gi, '?***')
    .replace(/\b(Bearer|Basic)\s+\S+/ig, '$1 ***')
    .replace(/\b(token|api[_-]?key|password|secret|authorization|cookie)\s*[:=]\s*\S+/ig, '$1=***')
}

function appendLabLog(dir, line) {
  try {
    const file = path.join(dir, 'lab-events.log')
    fs.appendFileSync(file, `[${now()}] ${redactLine(line)}\n`, { encoding: 'utf8', mode: 0o600 })
  } catch {}
}

function readLabLogs(dir, tail = 80) {
  const file = path.join(dir, 'lab-events.log')
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st || !st.isFile() || st.isSymbolicLink()) return []
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)
  const limit = Math.max(1, Math.min(400, Number(tail) || 80))
  return lines.slice(-limit).map(redactLine)
}

function task(data) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./lab-worker.js', import.meta.url), {
      workerData: { ...data, labJob: true },
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    })
    let result
    w.once('message', r => { result = r })
    w.once('error', reject)
    w.once('exit', n => (n === 0 && result ? resolve(result) : reject(Error('worker'))))
  })
}

function actorIdentity(actor) {
  if (!actor) return { kind: 'unknown', id: 'unknown', label: 'unknown' }
  if (actor.appIdentity?.appId) {
    return { kind: 'app', id: actor.appIdentity.appId, label: actor.appIdentity.displayName || actor.appIdentity.appId }
  }
  if (actor.human === true) {
    return { kind: 'human', id: actor.sourceId || 'main', label: `Human (${actor.sourceId || 'main'})` }
  }
  return { kind: 'space', id: actor.sourceId || 'main', label: actor.sourceId === 'main' ? 'Main AI' : `Space ${actor.sourceId}` }
}

/**
 * 单实验室排他写锁（Q30、Q70、Q75）：
 * - 按主体（空间 / 外部授权应用 / 人）持有，不绑定单条会话；
 * - 记录 PID 与时间戳，持有进程已退出时允许安全接管，防双写且绝不永久锁死。
 */
function readWriteLock(dir) {
  const file = path.join(dir, '.write.lock')
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st || !st.isFile() || st.isSymbolicLink()) return null
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!doc || typeof doc !== 'object') return null
    const stale = Number.isSafeInteger(doc.pid) && exited(doc.pid)
    return { ...doc, stale }
  } catch { return null }
}

function acquireWriteLock(dir, holder, { takeover = false } = {}) {
  const file = path.join(dir, '.write.lock')
  const existing = readWriteLock(dir)
  if (existing) {
    const sameHolder = existing.holder?.kind === holder.kind && existing.holder?.id === holder.id
    if (sameHolder && !existing.stale && !takeover) {
      return { ok: true, lock: existing, reentered: true }
    }
    if (!existing.stale && !takeover) {
      return { ok: false, code: 'LAB_WRITE_LOCKED', holder: existing.holder, acquiredAt: existing.acquiredAt }
    }
    try { fs.unlinkSync(file) } catch {}
  }
  const lock = {
    token: nonce(),
    holder,
    pid: process.pid,
    acquiredAt: now(),
    heartbeatAt: now(),
  }
  saveJsonFile(file, lock)
  return { ok: true, lock, reentered: false }
}

function releaseWriteLock(dir, holder, { force = false, token } = {}) {
  const file = path.join(dir, '.write.lock')
  const existing = readWriteLock(dir)
  if (!existing) return { ok: true, released: false }
  if (token && token !== existing.token) return { ok:false, code:'LAB_WRITE_LOCKED' }
  const sameHolder = existing.holder?.kind === holder.kind && existing.holder?.id === holder.id
  if (!sameHolder && !existing.stale && !force) {
    return { ok: false, code: 'LAB_WRITE_LOCKED', holder: existing.holder }
  }
  try { fs.unlinkSync(file) } catch {}
  return { ok: true, released: true }
}

function readRuntimeRecord(dir) {
  const file = path.join(dir, 'runtime.json')
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st || !st.isFile() || st.isSymbolicLink()) return null
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (doc?.pid && exited(doc.pid)) return { ...doc, alive: false }
    return { ...doc, alive: Boolean(doc?.pid) }
  } catch { return null }
}

function compare(meta, current) {
  const differences = []
  const limitations = [
    '只对照列出的入口文件 / Selected entry files only',
    '独立档案，不导入账号、原项目和个人凭据 / Fresh profile without accounts, projects or credentials',
    '未验证原生桌面主进程、托盘、在线模型或所有第三方依赖 / Native shell, tray, online models and dependency parity not verified',
  ]
  if (meta.sessionBridge) limitations.push('包含实验会话桥 / Session bridge installed')
  if (meta.baseline?.probes && current?.probes) {
    for (const [k, v] of Object.entries(current.probes)) {
      const base = meta.baseline.probes[k]
      if (!v.reference || !v.copy) differences.push('unknown: ' + k)
      else if (v.copy !== v.reference) differences.push('different: ' + k)
      if (base?.reference !== v.reference) differences.push('reference changed: ' + k)
      if (base?.copy !== v.copy) differences.push('copy changed: ' + k)
    }
  }
  if (current?.profile) {
    for (const [k, v] of Object.entries(current.profile)) {
      if (!v.reference || !v.copy || v.copy !== v.reference) differences.push('profile: ' + k)
    }
  }
  if (meta.edits) differences.push('编辑操作 / Edits: ' + meta.edits)
  const compared = Boolean(meta.baseline?.probes && Object.keys(current?.probes || {}).length)
  return { compared, matches: compared ? !differences.length : null, differences, limitations, scope:current?.scope, probes: current?.probes || {}, version: meta.version || null, at: now() }
}

async function exerciseReplica(host, dir, meta) {
  const checks = []
  const scope = meta.includeWorkspace ? 'Desktop Host · 工作空间创建、启动、停止 / Workspace lifecycle' : 'Desktop Host · 仅启动 / Startup only'
  let step = 'Desktop Host'
  let child
  let initiated = false
  const test = (name, value) => { step = name; check(value, 'LAB_PROBE'); checks.push({ name, ok: true }) }
  const ask = (route, body) => host.request('/dsh-isolated-workspaces' + route, body, { timeoutMs: 100000 })
  const state = async () => (await ask('/spaces?runtime=1')).spaces.find(s => s.id === child)?.runtime
  try {
    test(step, host.pid > 0)
    if (meta.includeWorkspace) {
      step = '独立主端与插件健康 / Main profile and plugin health'
      const h = await ask('/health')
      test(step, h.ok && h.mode === 'main' && h.failures?.length === 0 && !path.relative(path.join(dir, 'work/home'), h.mainHome))
      step = '创建实验空间 / Create workspace'
      const project = directory(path.join(directory(path.join(dir, 'work/project')), 'probe-' + nonce()), true)
      const r = await ask('/spaces/create', { creationMode: 'quick', primaryDir: project, name: 'Lab ' + nonce().slice(0, 8) })
      test(step, r.ok && isValidSpaceId(r.space?.id) && !path.relative(project, r.space.primaryDir))
      child = r.space.id
      step = '启动独立进程 / Start separate process'
      initiated = true
      const start = await ask('/spaces/start', { id: child })
      const running = await state()
      test(step, start.ok && ['running', 'keepalive'].includes(running?.state) && running.pid > 0 && running.pid !== host.pid)
      step = '停止并复读 / Stop and recheck'
      const stopped = await ask('/spaces/stop', { id: child })
      initiated = false
      const final = await state()
      test(step, stopped?.ok !== false && final?.state === 'stopped' && !final.pid)
    }
  } catch { checks.push({ name: step, ok: false }) }
  finally {
    if (initiated) try { if (['running', 'keepalive'].includes((await state())?.state)) await ask('/spaces/stop', { id: child }) } catch {}
  }
  return { passed: checks.every(c => c.ok), checks, scope, at: now(), version: meta.version, edits: meta.edits }
}

export function createLabManager({ mainHome, installAnchor = null, executablePath = null, registry = null, cli = false } = {}) {
  const activeHosts = new Map() // labId -> { id, kind, host, kernel, sessions: Set }
  const inFlight = new Map() // labId or '__global__' -> Promise
  let closed = false
  let closing = null
  const authStore = createLabAuthStore(mainHome)

  function root() {
    check(path.isAbsolute(mainHome), 'LAB_PATH')
    return ['plugin-data', 'dsh-isolated-workspaces', 'labs'].reduce((p, k) => directory(path.join(p, k), true), directory(mainHome))
  }

  function load(id, { allowArchived = false } = {}) {
    check(idOK(id), 'LAB_INVALID')
    const dir = directory(path.join(root(), id))
    const file = path.join(dir, 'meta.json')
    const meta = readJsonFile(file)
    check(meta.id === id && (meta.format === 1 || meta.format === 2), 'LAB_UNKNOWN')
    if (!allowArchived) check(!meta.archived, 'LAB_UNKNOWN')
    // 统一补齐 v2 默认字段（完全向后兼容 format:1）
    const kind = VALID_KINDS.has(meta.kind) ? meta.kind : 'replica'
    return {
      dir,
      file,
      meta: {
        ...meta,
        kind,
        ownership: meta.ownership === 'external' ? 'external' : 'managed',
        lifecycle: VALID_LIFECYCLES.has(meta.lifecycle) ? meta.lifecycle : 'follow-dsh',
        purpose: typeof meta.purpose === 'string' ? meta.purpose : '',
        handoff: meta.handoff && typeof meta.handoff === 'object' ? meta.handoff : { usageNotes: '', deliverables: [] },
        composition: meta.composition && typeof meta.composition === 'object' ? meta.composition : null,
        retention: meta.retention && typeof meta.retention === 'object' ? meta.retention : null,
        cliEntries: Array.isArray(meta.cliEntries) ? meta.cliEntries : [],
      },
    }
  }

  function permitted(actor, target) {
    if (!actor || typeof actor !== 'object') return false
    const { sourceId, human, sessionId, appIdentity } = actor
    // 已通过本机应用授权验证的外部 CLI 调用者（每个具体实验室在 execute 中再核 isAuthorized）
    if (appIdentity) return Boolean(appIdentity.verified && appIdentity.appId)
    if (human === true) return sourceId === 'main'
    if (human !== false || typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 160) return false
    if (sourceId === 'main') return !isDelegated(mainHome, sourceId, sessionId)
    if (!isValidSpaceId(sourceId)) return false
    const rec = registry?.get?.(sourceId)
    if (!rec || rec.id !== sourceId || rec.archived) return false
    if ((rec.isolationOptions?.controlPlaneScope ?? 'full') !== 'full') return false
    if (!canManageLabs(rec)) return false
    const mask = policyOf(rec).outboundActions
    const okTarget = !target || ['clean', 'blank', 'kernel','external'].includes(target) || target === sourceId || (target === 'main' && mask.main === true)
    return okTarget && !isDelegated(mainHome, sourceId, sessionId)
  }

  function view(meta, dir) {
    const slot = activeHosts.get(meta.id)
    const diskRt = dir ? readRuntimeRecord(dir) : null
    const lock = dir ? readWriteLock(dir) : null
    const live = diskRt?.alive && diskRt.labId === meta.id && typeof diskRt.instanceId==='string'
    const building = meta.buildState==='building' && !exited(meta.builderPid)
    const state = live ? (diskRt.phase==='starting' ? 'starting' : diskRt.phase==='stopping' ? 'busy' : 'running') : meta.archived ? 'archived' : building ? 'starting' : meta.lastError || meta.buildState==='building' ? 'crashed' : 'stopped'
    const pid = live ? diskRt.hostPid || diskRt.pid : null
    return {
      id: meta.id,
      name: meta.name,
      kind: meta.kind,
      ownership: meta.ownership,
      buildState: meta.buildState==='building' && !building ? 'failed' : meta.buildState || 'ready',
      projectDir: meta.ownership==='external' ? meta.externalPath : meta.deliverablesOnly ? path.join(dir,'deliverables') : path.join(dir,'work','project'),
      profileSettings: meta.profileSettings || [],
      runtimeReleasedAt: meta.runtimeReleasedAt || null,
      deliverablesOnly: Boolean(meta.deliverablesOnly),
      externalPath: meta.ownership === 'external' ? meta.externalPath : undefined,
      accessMode: meta.ownership === 'external' ? meta.accessMode : undefined,
      purpose: meta.purpose,
      target: meta.target,
      includeWorkspace: meta.includeWorkspace,
      sessionBridge: meta.sessionBridge,
      plugins: meta.plugins || [],
      lifecycle: meta.lifecycle,
      handoff: meta.handoff,
      composition: meta.composition,
      retention: meta.retention,
      cliEntries: meta.cliEntries || [],
      createdAt: meta.createdAt,
      archived: meta.archived || null,
      snapshots: meta.snapshots || [],
      lastRun: meta.lastRun || null,
      lastError: meta.lastError || null,
      version: meta.version || null,
      bytes: meta.bytes || 0,
      edits: meta.edits || 0,
      state,
      pid,
      humanOpen: Boolean(live && (slot?.host?.isOpen?.() || diskRt.humanOpen)),
      hasInteractiveUi: meta.kind === 'replica',
      writeLock: lock ? { holder: lock.holder, acquiredAt: lock.acquiredAt, stale: lock.stale } : null,
      origin: live ? diskRt.origin || null : null,
    }
  }

  function publicDiscoverySummary(meta) {
    // Q64：未授权的外部应用只可见名称、编号与公开用途，绝不暴露路径、内部资料或任务
    return {
      id: meta.id,
      name: meta.name,
      purpose: meta.purpose || '',
      authorized: false,
    }
  }

  function sourceProfileOf(target) {
    if (!target || ['clean', 'blank', 'kernel'].includes(target)) return undefined
    if (target === 'main') return path.join(mainHome, 'profiles/desktop')
    const rec = isValidSpaceId(target) && registry?.get?.(target)
    check(rec?.id === target && !rec.archived, 'LAB_TARGET')
    return path.join(resolveSpaceHome(mainHome, target), 'profiles/web')
  }

  async function findSlot(dir,meta) {
    const old=activeHosts.get(meta.id)
    const live=await connectOwned({dir,meta})
    if (!live) { activeHosts.delete(meta.id); return null }
    if (old?.instanceId && old.instanceId===live.instanceId) {
      old.host?.syncOpen?.(live.host.isOpen())
      return old
    }
    activeHosts.set(meta.id,live)
    return live
  }

  async function stopLab(id,slot) {
    if (!slot) return
    await slot.stop()
    activeHosts.delete(id)
    appendLabLog(path.join(root(),id),'lab stopped')
  }

  async function buildReplica(dir,meta) {
    const file=path.join(dir,'meta.json')
    const {target,includeWorkspace,sessionBridge,requestedPlugins:plugins,profileSettings}=meta
    meta.buildState='building';meta.builderPid=process.pid;meta.lastError=null
    saveJsonFile(file,meta)
    appendLabLog(dir,'building replica')
    try {
      const sourceProfile=sourceProfileOf(target)
      const space=fs.statfsSync(dir)
      check(space.bavail*space.bsize>2*1024**3,'LAB_NO_SPACE')
      const work=path.join(dir,'work')
      if(fs.existsSync(work)) {
        directory(work)
        // Never overwrite an unfinished attempt during a retry.
        fs.renameSync(work,path.join(dir,'unfinished-'+nonce()))
      }
      const r=await task({dir,mainHome,installAnchor,executablePath,sourceProfile,includeWorkspace,sessionBridge,plugins,profileSettings,args:{action:'create'}})
      check(r.ok,r.code||'LAB_BUILD')
      Object.assign(meta,{buildState:'ready',builderPid:null,baseline:r.baseline,plugins:r.result.plugins,bytes:r.result.bytes,version:r.result.version,
        composition:{used:[`@deepseek-ai/dsh-desktop-host@${r.result.version}`,...r.result.plugins],replaced:[],modified:[],unknown:['Selected profile settings and plugins only; native tray, personal accounts and online models not verified.']}})
      saveJsonFile(file,meta);appendLabLog(dir,'replica ready')
      return {ok:true,lab:view(meta,dir)}
    } catch(e) {
      meta.buildState='failed';meta.builderPid=null;meta.lastError=failure(e).code
      saveJsonFile(file,meta);appendLabLog(dir,'build failed: '+meta.lastError)
      return {...failure(e),lab:view(meta,dir)}
    }
  }

  async function createLab(args, actor, permit) {
    const kind=args.kind ?? (['blank','kernel'].includes(args.target)?args.target:'replica')
    check(['blank','kernel','replica'].includes(kind))
    const target=kind==='replica' ? args.target??'clean' : kind
    check(permit || permitted(actor,target),'LAB_DENIED')
    const name=String(args.name??('Lab '+nonce().slice(0,6))).trim()
    check(name && name.length<=80 && !/[\x00-\x1f]/.test(name))
    const {includeWorkspace=true,sessionBridge=false,plugins=[],profileSettings=[]}=args
    check(typeof includeWorkspace==='boolean' && typeof sessionBridge==='boolean' && Array.isArray(plugins) && plugins.length<=8 &&
      plugins.every(k=>typeof k==='string' && k.length<=160 && /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/.test(k)))
    check(Array.isArray(profileSettings) && profileSettings.length<=3 && profileSettings.every(k=>['locale','ui-theme','ui-conversation'].includes(k)))
    check(!(plugins.length||profileSettings.length) || (kind==='replica' && target!=='clean'))
    check(kind!=='replica'||target==='main'||target==='clean'||isValidSpaceId(target),'LAB_TARGET')
    const id='lab-'+nonce(),dir=path.join(root(),id)
    return withLabMutex(dir,async()=>{
      fs.mkdirSync(dir,{mode:0o700})
      const file=path.join(dir,'meta.json')
      const meta={format:2,id,name,kind,target,ownership:'managed',purpose:String(args.purpose||'').trim().slice(0,320),
        lifecycle:VALID_LIFECYCLES.has(args.lifecycle)?args.lifecycle:cli?'resident':'follow-dsh',
        includeWorkspace:kind==='replica'&&includeWorkspace,sessionBridge:kind==='replica'&&sessionBridge,
        requestedPlugins:plugins,profileSettings,plugins:[],bytes:0,createdAt:now(),createdBy:actorIdentity(actor),
        snapshots:[],edits:0,cliEntries:[],handoff:{usageNotes:'',deliverables:[]},buildState:'building',builderPid:process.pid}
      saveJsonFile(file,meta)
      if(kind==='replica') return buildReplica(dir,meta)
      try {
        const project=path.join(dir,'work','project')
        fs.mkdirSync(project,{recursive:true,mode:0o700})
        for(const d of ['deliverables','snapshots']) directory(path.join(dir,d),true)
        if(kind==='kernel') {
          await initProject(project)
          meta.handoff.usageNotes='See project/LAB-USAGE.md. Offline example; no online model is configured.'
        }
        meta.version=kind==='kernel'?`kernel-${KERNEL_RUNTIME_VERSION}`:'blank'
        meta.composition={used:[],replaced:[],modified:[],unknown:['Not yet started / 尚未启动']}
        meta.buildState='ready';meta.builderPid=null
        saveJsonFile(file,meta);appendLabLog(dir,'created '+kind)
        return {ok:true,lab:view(meta,dir)}
      } catch(e) {
        meta.buildState='failed';meta.builderPid=null;meta.lastError=failure(e).code;saveJsonFile(file,meta)
        return {...failure(e),lab:view(meta,dir)}
      }
    })
  }

  /**
   * 原地登记外部已有开发工程（Q40：明确区分受管副本与外部引用，注销不删原件）。
   */
  function validateExternal(realExt) {
    directory(realExt)
    const inside=(a,b)=>{const r=path.relative(a,b);return r!=='..'&&!r.startsWith('..'+path.sep)&&!path.isAbsolute(r)}
    const overlaps=p=>inside(p,realExt)||inside(realExt,p)
    check(!overlaps(root()),'LAB_PATH')
    if(!getGlobalLabSettings(mainHome).allowLabModifyMain) {
      const protectedRoots=['profiles','local-plugins','plugin-data','sessions','storages'].map(p=>path.resolve(mainHome,p))
      if(executablePath && /DeepSeek Harness\.exe$/i.test(executablePath))protectedRoots.push(path.dirname(executablePath))
      check(!protectedRoots.some(overlaps),'LAB_MAIN_PROTECTED')
    }
  }

  function attachExternalLab(args, actor, permit) {
    check(permit || permitted(actor, 'clean'), 'LAB_DENIED')
    const name = String(args.name || '').trim()
    check(name && name.length <= 80 && !/[\x00-\x1f]/.test(name), 'LAB_INVALID')
    const extPath = typeof args.externalPath === 'string' && path.isAbsolute(args.externalPath.trim()) ? path.resolve(args.externalPath.trim()) : ''
    check(extPath && fs.existsSync(extPath), 'LAB_PATH', '外部工程目录不存在')
    const st = fs.lstatSync(extPath)
    check(st.isDirectory() && !st.isSymbolicLink(), 'LAB_PATH', '外部工程必须为真实物理目录')
    const realExt = fs.realpathSync.native(extPath)
    validateExternal(realExt)

    const accessMode = args.accessMode === 'inplace' ? 'inplace' : 'readonly'
    const id = 'lab-' + nonce()
    const dir = path.join(root(), id)
    fs.mkdirSync(path.join(dir, 'deliverables'), { recursive: true, mode: 0o700 })
    directory(path.join(dir,'work'),true)
    const meta = {
      format: 2,
      id,
      name,
      kind: 'external',
      ownership: 'external',
      externalPath: realExt,
      accessMode,
      purpose: typeof args.purpose === 'string' ? args.purpose.trim().slice(0, 320) : '',
      target: 'external',
      includeWorkspace: false,
      sessionBridge: false,
      plugins: [],
      lifecycle: cli ? 'resident' : 'follow-dsh',
      version: 'external',
      bytes: 0,
      createdAt: now(),
      createdBy: actorIdentity(actor),
      snapshots: [],
      edits: 0,
      handoff: { usageNotes: '', deliverables: [realExt] },
      composition: {
        officialDesktopLoaded: false,
        webUiLoaded: false,
        used: [`external-project:${realExt}`],
        replaced: [],
        modified: [],
        unknown: ['外部工程由作者自行管理构建与验证'],
      },
      cliEntries: [],
    }
    saveJsonFile(path.join(dir, 'meta.json'), meta)
    appendLabLog(dir, `attached external project (${accessMode}): ${realExt}`)
    return { ok: true, lab: view(meta, dir) }
  }

  async function execute(args, actor) {
    if (closed || process.env.DSH_LAB_CHILD === '1') return error('LAB_UNAVAILABLE')
    const cliPermit=cli && actor?.sourceId==='cli' && consumeCliPermit(actor,args,mainHome)
    check(cliPermit || (actor && permitted(actor)), 'LAB_DENIED')
    const action = args?.action
    const holder = actorIdentity(actor)

    // 全局查询/设置/授权管理动作
    if (action === 'kernel_info') {
      return {
        ok: true,
        runtimeVersion: KERNEL_RUNTIME_VERSION,
        startingPoints: ['blank', 'kernel', 'replica', 'external'],
        replaceableServices: ['llm', 'tools', 'context', 'memory', 'scheduler', 'loop', 'protocol'],
        officialDesktopPresent: Boolean(installAnchor && fs.existsSync(installAnchor)),
        globalSettings: getGlobalLabSettings(mainHome),
      }
    }
    if (action === 'settings_get') {
      return { ok: true, settings: getGlobalLabSettings(mainHome) }
    }
    if (action === 'settings_set') {
      const next = setGlobalLabSettings(mainHome, args.settings || args, { human: actor.human === true })
      return { ok: true, settings: next }
    }
    if (action === 'auth_list') {
      check(actor.human === true, 'LAB_HUMAN_ONLY')
      return { ok: true, grants: authStore.listGrants({ labId: args.id || '', includeRevoked: args.includeRevoked === true }) }
    }
    if (action === 'auth_revoke') {
      check(actor.human === true, 'LAB_HUMAN_ONLY')
      return authStore.revoke({ grantId: args.grantId || '', appId: args.appId || '', labId: args.id || '' })
    }

    if (action === 'list') {
      const labs = []
      const includeArchived = args.includeArchived === true
      for (const key of fs.readdirSync(root()).filter(idOK)) {
        try {
          const { dir, meta } = load(key, { allowArchived: includeArchived })
          if (actor.appIdentity) {
            if (authStore.isAuthorized(actor.appIdentity, meta.id)) {
              labs.push({ ...view(meta, dir), authorized: true })
            } else {
              labs.push(publicDiscoverySummary(meta))
            }
          } else if (permitted(actor, meta.target)) {
            labs.push(view(meta, dir))
          }
        } catch {}
      }
      return { ok: true, labs: labs.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))) }
    }

    if (action === 'create') return await createLab(args, actor,cliPermit)
    if (action === 'attach') return attachExternalLab(args, actor,cliPermit)

    // 单实验室操作：加载元信息并校验外部应用逐间授权
    const allowArch = ['unarchive', 'cleanup', 'inspect', 'logs', 'recover_process'].includes(action) || (action==='lock' && ['release','status','takeover'].includes(args.lockAction))
    const { dir, file, meta } = load(args.id, { allowArchived: allowArch })
    if (actor.appIdentity) {
      check(authStore.isAuthorized(actor.appIdentity, meta.id) || (cliPermit && args.id===meta.id), 'LAB_AUTH_REQUIRED')
    } else {
      check(permitted(actor, meta.target), 'LAB_DENIED')
    }

    const reply = (extra = {}) => ({ ok:true,lab:view(meta,dir),...extra })
    if (action==='logs') return reply({logs:readLabLogs(dir,args.tail)})
    if (['files','read'].includes(action)) {
      check(meta.ownership!=='external','LAB_EXTERNAL_PROJECT')
      const r=await task({dir,args});return r.ok?reply(r):r
    }
    // 写锁管理（Q30、Q70）
    if (action === 'lock') {
      const lockAction = args.lockAction || 'status'
      if (lockAction === 'status') return reply({ writeLock: readWriteLock(dir) })
      if (lockAction === 'acquire') {
        const res = acquireWriteLock(dir, holder)
        if (!res.ok) return error(res.code, `当前修改方: ${res.holder?.label || 'unknown'}`)
        return reply({ writeLock: res.lock })
      }
      if (lockAction === 'release') {
        const res = releaseWriteLock(dir, holder, { force: actor.human === true })
        if (!res.ok) return error(res.code)
        return reply({ released: res.released })
      }
      if (lockAction === 'takeover') {
        const cur = readWriteLock(dir)
        // 允许人类强制接管，或写锁持有进程已退出（stale）时任何有管理权的发起方安全接管
        check(!cur || cur.stale || actor.human === true, 'LAB_WRITE_LOCKED', '原修改方仍在线，请等待释放或由人工接管')
        const res = acquireWriteLock(dir, holder, { takeover: true })
        appendLabLog(dir, `write lock taken over by ${holder.label}`)
        return reply({ writeLock: res.lock, takenOver: true })
      }
      return error('LAB_INVALID')
    }

    const comparison = async () => {
      if (meta.kind !== 'replica' || meta.runtimeReleasedAt || meta.deliverablesOnly || (meta.buildState && meta.buildState!=='ready')) {
        return {
          compared:false, matches:null,
          differences: [],
          limitations: ['没有可用的复现副本，未比较 / No available replica to compare'],
          probes: {},
          version: meta.version,
          at: now(),
        }
      }
      const r = await task({ dir, mainHome,installAnchor, sourceProfile: sourceProfileOf(meta.target), includeWorkspace: meta.includeWorkspace, plugins:meta.plugins,profileSettings:meta.profileSettings||[],args: { action: 'compare' } })
      check(r.ok, 'LAB_COMPARE')
      return compare(meta, r.current)
    }

    if(action==='inspect') return reply({comparison:await comparison().catch(()=>({compared:false,matches:null,limitations:['Reference unavailable'],differences:[],probes:{}}))})
    // A confirmed recovery must also work during a blocked task. No metadata,
    // file removal or PID signals here: only stop the authenticated generation.
    if(action==='recover_process') {
      check(args.confirmed===true,'LAB_CONFIRM')
      const runtime=await connectOwned({dir,meta})
      check(!runtime?.host?.isOpen?.(),'LAB_WINDOW_OPEN')
      if(runtime){await runtime.stop();if(activeHosts.get(meta.id)?.instanceId===runtime.instanceId)activeHosts.delete(meta.id)}
      appendLabLog(dir,'recovery checked; owned runtime stopped or absent')
      return reply({recovered:true,killedPid:null})
    }
    if(action==='compare')return reply({comparison:await comparison()})
    if (action === 'report') return reply({ run: meta.lastRun ?? null, comparison: await comparison() })

    const lockRes = acquireWriteLock(dir, holder)
    if (!lockRes.ok) return error('LAB_WRITE_LOCKED',`当前修改方: ${lockRes.holder?.label || 'unknown'}`)
    try {
      const slot=await findSlot(dir,meta)
      check(!slot?.host?.isOpen?.(),'LAB_WINDOW_OPEN')
      if(action==='retry_build') {
        check(!slot && meta.kind==='replica' && (meta.buildState==='failed'||(meta.buildState==='building'&&exited(meta.builderPid))) && args.confirmed===true,'LAB_RETRY')
        return await buildReplica(dir,meta)
      }
      if(action==='export_to_space') {
        check(!slot,'LAB_STOP_FIRST')
        if(args.targetSpaceId==='main' && !getGlobalLabSettings(mainHome).allowLabModifyMain)return error('LAB_MAIN_PROTECTED')
        check(!actor.appIdentity && (actor.sourceId==='main'||actor.sourceId===args.targetSpaceId),'LAB_DENIED')
        return reply(await transfer({dir,meta,mainHome,registry,args}))
      }
      if(action==='export_cli') {
        check(!slot,'LAB_STOP_FIRST')
        return reply({portable:await exportPortableCliBundle({labDir:dir,cliName:args.cliName,destDir:args.destDir})})
      }
      if (action === 'set_handoff') {
        if (typeof args.purpose === 'string') meta.purpose = args.purpose.trim().slice(0, 320)
        if (typeof args.usageNotes === 'string') meta.handoff = { ...meta.handoff, usageNotes: args.usageNotes.slice(0, 16000) }
        if (Array.isArray(args.deliverables)) meta.handoff = { ...meta.handoff, deliverables: args.deliverables.filter(x => typeof x === 'string').slice(0, 32) }
        if(args.composition){
          const fields=['used','modified','unknown','replaced']
          check(fields.every(k=>!Object.hasOwn(args.composition,k)||Array.isArray(args.composition[k])&&args.composition[k].every(s=>typeof s==='string')))
          meta.composition={...meta.composition,...Object.fromEntries(fields.filter(k=>Object.hasOwn(args.composition,k)).map(k=>[k,args.composition[k]]))}
        }
        if (VALID_LIFECYCLES.has(args.lifecycle)) {check(!slot||meta.lifecycle===args.lifecycle,'LAB_STOP_FIRST');meta.lifecycle = args.lifecycle}
        saveJsonFile(file, meta)
        appendLabLog(dir, `handoff/composition updated by ${holder.label}`)
        return reply()
      }

      if (action === 'package_cli'||action==='import_cli') {
        check(!slot,'LAB_STOP_FIRST')
        if(meta.ownership==='external')validateExternal(meta.externalPath)
        const res = action==='import_cli'?await importPortableCliBundle({labDir:dir,mainHome,meta,srcDir:args.srcDir,registerShort:args.registerShort===true}):await packageLabCli({
          mainHome,
          labDir: dir,
          meta,
          cliName: args.cliName,
          description: args.description,
          mode: args.mode || 'oneshot',
          entryScript: args.entryScript || undefined,
          includePaths: args.includePaths || [],
          argsSpec: args.argsSpec || [],
          registerShort: args.registerShort === true,
        })
        meta.cliEntries = [
          ...(meta.cliEntries || []).filter(c => c.cliName !== res.cliName),
          { cliName: res.cliName, mode: res.mode, executableMjs: res.executableMjs, executableCmd: res.executableCmd, registeredShort: Boolean(res.shortRegistration) },
        ]
        saveJsonFile(file, meta)
        appendLabLog(dir, `packaged business CLI "${res.cliName}" (${res.mode})`)
        return reply({ cli: res })
      }

      if(action==='stop') { await stopLab(meta.id,slot);return reply() }
      if(action==='start'||action==='restart') {
        check(!meta.deliverablesOnly && (!meta.buildState || meta.buildState==='ready'),'LAB_NOT_BUILT')
        if(slot && action==='start') return reply(slot.kernel?{manifest:await slot.kernel.getBootManifest()}:{})
        if(slot)await stopLab(meta.id,slot)
        meta.lastRun=null;meta.lastError=null
        saveJsonFile(file,meta)
        let current
        try {
          if(meta.runtimeReleasedAt || fs.existsSync(path.join(dir,'released-runtime'))){await rehydrate({dir,meta});saveJsonFile(file,meta)}
          if(meta.ownership==='external') {
            validateExternal(meta.externalPath)
            directory(path.join(dir,'work'),true)
          }
          current=await startOwned({dir,meta,installAnchor,executablePath,cli,onExit(){
            if(current && activeHosts.get(meta.id)===current)activeHosts.delete(meta.id)
          }})
          current.startedHere=true
          activeHosts.set(meta.id,current)
          const manifest=current.kernel?await current.kernel.getBootManifest():null
          if(manifest?.composition){meta.composition=manifest.composition;saveJsonFile(file,meta)}
          appendLabLog(dir,`started ${meta.kind} pid=${current.pid}`)
          return reply(manifest?{manifest}:{})
        }catch(e){
          if(current)await stopLab(meta.id,current).catch(()=>{})
          meta.lastError=failure(e).code;saveJsonFile(file,meta);appendLabLog(dir,'start failed: '+meta.lastError);throw e
        }
      }
      if(action==='task'||action==='queue') {
        check(slot?.kernel,'LAB_NO_RUNTIME')
        check(action!=='task'||(args.input && typeof args.input==='object' && !Array.isArray(args.input) && Buffer.byteLength(JSON.stringify(args.input))<=262144))
        meta.lastRun=null;saveJsonFile(file,meta)
        const result=action==='queue'?await slot.kernel.processFileQueue():await slot.kernel.runTask(args.input)
        appendLabLog(dir,`${action} completed: ${result?.ok===true}`)
        if(result?.ok===false)return error('LAB_TASK_FAILED',redactLine(result.error||'Task failed').slice(0,240))
        return reply({[action]:result})
      }
      if(action==='verify') {
        check(slot,'LAB_STOPPED')
        meta.lastRun=null;saveJsonFile(file,meta)
        let run
        if(slot.kernel){
          const v=await slot.kernel.verify()
          const checks=Array.isArray(v?.checks)?v.checks.slice(0,256).map(c=>({name:String(c?.name||'check').slice(0,240),ok:c?.ok===true})):[]
          run={passed:v?.passed===true && checks.length>0 && checks.every(c=>c.ok) && v.checks.length===checks.length,checks,
            scope:String(v?.scope||'current-project').slice(0,250),modelSource:String(v?.modelSource||'unverified').slice(0,80),at:now(),version:meta.version,edits:meta.edits,instanceId:slot.instanceId}
          if(v?.manifest && Buffer.byteLength(JSON.stringify(v.manifest))<65536)run.manifest=v.manifest
          run.projectInstanceId=v.instanceId;run.evidence=v.evidence
        }else{
          run=await exerciseReplica(slot.host,dir,meta);run.comparison=await comparison()
          check(activeHosts.get(meta.id)===slot,'LAB_HOST_EXIT')
          if(meta.lifecycle==='stop-on-idle')await slot.host.idle()
        }
        meta.lastRun=run;saveJsonFile(file,meta);appendLabLog(dir,'verify finished passed='+run.passed)
        return reply({run})
      }
      if(action==='session') {
        check(slot && meta.sessionBridge && slot.host,'LAB_NO_BRIDGE')
        const r=await slot.host.session(args)
        return r.ok?reply(r):r
      }

      // 独立收尾操作（Q33 全部 6 项）
      if (action === 'archive') {
        check(!slot, 'LAB_STOP_FIRST')
        check(args.confirmed === true, 'LAB_CONFIRM')
        check(!lockRes.reentered,'LAB_WRITE_LOCKED')
        meta.archived = now()
        saveJsonFile(file, meta)
        appendLabLog(dir, `archived by ${holder.label}`)
        return reply({ archived: true })
      }
      if (action === 'unarchive') {
        meta.archived = null
        saveJsonFile(file, meta)
        appendLabLog(dir, `unarchived by ${holder.label}`)
        return reply({ archived: false })
      }
      if (action === 'cleanup') {
        check(!slot, 'LAB_STOP_FIRST')
        const mode = args.cleanupMode
        if(['release_runtime','keep_deliverables'].includes(mode)) {
          check(meta.ownership==='managed' && !meta.deliverablesOnly,'LAB_NOT_BUILT')
          const result=await preserve({dir,meta,args,installAnchor,executablePath,mainHome})
          if(!result.preview && result.ok!==false){saveJsonFile(file,meta);appendLabLog(dir,'cleanup: '+mode)}
          return reply(result)
        }
        check(args.confirmed === true && args.preview!==true, 'LAB_CONFIRM')
        if (mode === 'archive') {
          check(!lockRes.reentered,'LAB_WRITE_LOCKED')
          meta.archived = now()
          saveJsonFile(file, meta)
          return reply({ cleanupMode: mode, archived: true })
        }
        if (mode === 'unarchive') {
          meta.archived = null
          saveJsonFile(file, meta)
          return reply({ cleanupMode: mode, archived: false })
        }
        if (mode === 'set_retention') {
          const ttlHours = Math.max(1, Math.min(24 * 90, Number(args.ttlHours) || 72))
          meta.retention = args.ttlHours===0 ? null : { ttlHours, mode:'archive', expiresAt: new Date(Date.now() + ttlHours * 3600 * 1000).toISOString(), protectRunningAndUncommitted: true }
          saveJsonFile(file, meta)
          return reply({ cleanupMode: mode, retention: meta.retention })
        }
        if (mode === 'delete') {
          // 撤销全部授权和短命令；外部工程仅删登记目录，绝不碰外部原件！
          authStore.revokeAllForLab(meta.id)
          for (const c of meta.cliEntries || []) {
            if (c.registeredShort) unregisterShortCommand({ mainHome, commandName: c.cliName,labId:meta.id })
          }
          releaseWriteLock(dir, holder, { force: true })
          safeRemoveDir(dir)
          return { ok: true, deleted: true, id: meta.id, ownership: meta.ownership, externalOriginalUntouched: meta.ownership === 'external' }
        }
        return error('LAB_INVALID')
      }

      // 停机态文件读写、编辑、快照与恢复
      check(!slot, 'LAB_STOP_FIRST')
      check(meta.ownership!=='external' && !meta.deliverablesOnly,'LAB_EXTERNAL_PROJECT')
      if(meta.runtimeReleasedAt){await rehydrate({dir,meta});saveJsonFile(file,meta)}
      if (['remove', 'restore'].includes(action)) check(args.confirmed === true, 'LAB_CONFIRM')
      check(['files', 'read', 'write', 'edit', 'remove', 'snapshot', 'restore'].includes(action), 'LAB_INVALID')
      if (action === 'snapshot') check((meta.snapshots || []).length < 8, 'LAB_SNAPSHOT_LIMIT')
      if (action === 'restore') check((meta.snapshots || []).some(s => s.id === args.snapshotId), 'LAB_UNKNOWN_SNAPSHOT')
      if (['write', 'edit', 'remove', 'restore'].includes(action)) {
        meta.lastRun = null
        saveJsonFile(file, meta)
      }
      const r = await task({ dir, args })
      if (!r.ok) return r
      if (action === 'snapshot') meta.snapshots.push({ id: r.snapshotId, createdAt: r.createdAt, files: r.files, bytes: r.bytes, skipped: r.skipped })
      if (['write', 'edit', 'remove', 'restore'].includes(action)) meta.edits = (meta.edits || 0) + 1
      if (!['files', 'read'].includes(action)) saveJsonFile(file, meta)
      return reply(r)
    } finally {
      // 单次常规动作完成后自动释放瞬时写锁（显式 lock(acquire) 保持持锁）
      if (action !== 'lock' && !lockRes.reentered) {
        releaseWriteLock(dir, holder,{token:lockRes.lock.token})
      }
    }
  }

  async function serialized(key, fn, write=true) {
    if(closed || process.env.DSH_LAB_CHILD==='1')return error('LAB_UNAVAILABLE')
    const k=write&&idOK(key)?key:Symbol()
    if(inFlight.has(k))return error('LAB_BUSY')
    const p=Promise.resolve().then(()=>typeof k==='string'?withLabMutex(path.join(root(),k),fn):fn()).catch(failure).finally(()=>inFlight.delete(k))
    inFlight.set(k,p);return p
  }

  // Expiration is reversible: archive only untouched, stopped managed labs.
  async function collectExpired() {
    if(closed||cli||process.env.DSH_LAB_CHILD==='1')return
    const base=path.join(mainHome,'plugin-data','dsh-isolated-workspaces','labs')
    if(!fs.existsSync(base))return
    for(const id of fs.readdirSync(root()).filter(idOK)) {
      const eligible=m=>!m.archived && m.ownership==='managed' && m.buildState==='ready' && !m.edits && !m.lastError && Date.parse(m.retention?.expiresAt)<=Date.now()
      try {
        if(!eligible(load(id,{allowArchived:true}).meta))continue
        await serialized(id,async()=>{
          const {dir,file,meta}=load(id)
          if(!eligible(meta)||readWriteLock(dir)||await findSlot(dir,meta))return
          meta.archived=now();meta.retention=null;saveJsonFile(file,meta);appendLabLog(dir,'retention: archived, all files retained')
        })
      }catch{}
    }
  }
  const timer=cli?null:setInterval(()=>collectExpired().catch(()=>{}),60000)
  timer?.unref()
  const reads=new Set(['list','inspect','report','logs','read','files','compare','kernel_info','settings_get','auth_list','recover_process'])
  return {
    busy: () => activeHosts.size>0||inFlight.size>0,
    activeIds: () => [...activeHosts.keys()],
    collectExpired,
    run: (args,actor) => serialized(args?.id,async()=>{
      const result=await execute(args,actor)
      if(result?.lab && idOK(result.lab.id)) {
        const lock=readWriteLock(path.join(root(),result.lab.id))
        result.lab.writeLock=lock?{holder:lock.holder,acquiredAt:lock.acquiredAt,stale:lock.stale}:null
      }
      return result
    },!reads.has(args?.action)),
    inspectHost: id => activeHosts.get(id)?.host || null,
    inspectKernel: id => activeHosts.get(id)?.kernel || null,
    open: (id, native) => serialized(id, async () => {
      const {dir,meta}=load(id)
      const slot=await findSlot(dir,meta)
      check(slot?.host,'LAB_STOPPED')
      await slot.host.open(native,()=>{})
      return {ok:true}
    }),
    dispose() {
      closed=true;clearInterval(timer)
      return closing??=(async()=>{
        try {await Promise.allSettled([...inFlight.values()])}finally{
          for(const [id,slot] of [...activeHosts.entries()]) {
            activeHosts.delete(id)
            if(cli||!slot.startedHere)continue
            try {
              const {dir,meta}=load(id,{allowArchived:true})
              if(meta.lifecycle==='follow-dsh')await withLabMutex(dir,async()=>{
                const rec=readRuntimeRecord(dir)
                if(rec?.instanceId===slot.instanceId)await stopLab(id,slot)
              })
            }catch{}
          }
        }
      })()
    },
  }
}
