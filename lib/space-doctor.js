/**
 * 工作空间体检医生（Space Doctor）。
 *
 * 设计原则（对齐 Q11）：
 * 1. 默认严格只读诊断：检查 8 大维度（目录健康、崩溃 stderr、硬件内存/CPU/磁盘水位、
 *    插件白名单失效项、MCP 断连/离线共享池、配置文件与快照可用性、分层凭据与僵尸锁、待审批与定时任务常驻），
 *    输出结构化体检报告、健康评分与可执行修复项清单（绝不静默改动任何文件）；
 * 2. 仅当调用方显式传入 `autoFix: true` 或指定 `fixActions` 时，才执行对应安全修复（执行前自动留配置快照）。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { scanWorkspaceEvents } from './events-center.js'
import { ensureDir, readJsonSafe, readTextSafe, writeJsonAtomic } from './fs-utils.js'
import {
  KNOWN_PORT_PLUGINS,
  addDirectMcpToSpace,
  collectAllPluginsCatalog,
  collectMainConfiguredMcpServers,
  generateSpaceProfile,
  readMainProfileManifest,
  readSpaceDirectMcpServers,
  readSpaceExclusivePlugins,
  rollbackLastProfileSnapshot,
} from './generator.js'
import { readSpaceScheduledTasks } from './host-manager.js'
import { getYamlModule, resolveDshInstall, resolveSpaceHome, resolveSpaceSnapshotsDir, workspacesDataRoot } from './paths.js'
import { normalizeIsolationOptions, normalizeIsolatedPorts } from './registry.js'

const STALE_LOCK_AGE_MS = 5 * 60 * 1000 // 刚创建的正常锁也可能为空
const MAX_SAVED_DOCTOR_REPORTS = 200
const DOCTOR_REPORT_ID_RE = /^[a-z0-9][a-z0-9_-]{3,80}$/i

/** 获取插件自有的体检报告归档目录（位于 ~/.dsh/plugin-data/dsh-isolated-workspaces/doctor-reports） */
export function resolveDoctorReportsDir(mainHome) {
  return path.join(workspacesDataRoot(mainHome), 'doctor-reports')
}

/**
 * 将一份体检报告持久化保存到插件专属目录，并按时间裁剪超出上限的旧报告。
 */
export function saveDoctorReport(mainHome, report) {
  const dir = resolveDoctorReportsDir(mainHome)
  ensureDir(dir)
  const ts = Date.now()
  const reportId = report.reportId || `dr-${ts}-${crypto.randomBytes(3).toString('hex')}`
  if (!DOCTOR_REPORT_ID_RE.test(reportId)) throw new Error('非法的报告 ID')
  const enriched = {
    ...report,
    reportId,
    checkedAt: report.checkedAt || new Date(ts).toISOString(),
  }
  const filePath = path.join(dir, `${reportId}.json`)
  writeJsonAtomic(filePath, enriched)

  // 裁剪超过上限的最早报告
  try {
    const files = fs.readdirSync(dir)
      .filter((f) => f.startsWith('dr-') && f.endsWith('.json'))
      .sort()
    while (files.length > MAX_SAVED_DOCTOR_REPORTS) {
      const oldest = files.shift()
      if (oldest) fs.rmSync(path.join(dir, oldest), { force: true })
    }
  } catch {}

  return { report: enriched, filePath }
}

/**
 * 按时间倒序枚举插件目录中保存的历史体检报告摘要（支持按 spaceId 筛选）。
 */
export function listDoctorReports(mainHome, opts = {}) {
  const dir = resolveDoctorReportsDir(mainHome)
  if (!fs.existsSync(dir)) return []
  const filterSpaceId = typeof opts.spaceId === 'string' && opts.spaceId.trim() ? opts.spaceId.trim() : null
  const limit = Math.max(1, Math.min(MAX_SAVED_DOCTOR_REPORTS, Number(opts.limit) || 100))

  const files = fs.readdirSync(dir)
    .filter((f) => f.startsWith('dr-') && f.endsWith('.json'))
    .sort()
    .reverse()

  const summaries = []
  for (const fname of files) {
    if (summaries.length >= limit) break
    const doc = readJsonSafe(path.join(dir, fname), null)
    if (!doc || typeof doc !== 'object') continue
    const reps = Array.isArray(doc.reports) ? doc.reports : []
    if (filterSpaceId && !reps.some((r) => r && r.spaceId === filterSpaceId)) continue
    let totalErrors = 0
    let totalWarnings = 0
    for (const r of reps) {
      totalErrors += Number(r?.summary?.errors || 0)
      totalWarnings += Number(r?.summary?.warnings || 0)
    }
    summaries.push({
      reportId: doc.reportId || fname.replace(/\.json$/, ''),
      checkedAt: doc.checkedAt || null,
      source: doc.source || 'ui',
      scopeSpaceId: doc.scopeSpaceId || null,
      scopeLabel: doc.scopeLabel || (reps.length === 1 ? reps[0].spaceName : `全部空间 (${reps.length})`),
      checkedCount: reps.length,
      overallHealth: doc.overallHealth || 'healthy',
      totalErrors,
      totalWarnings,
      appliedFixCount: Array.isArray(doc.appliedFixes) ? doc.appliedFixes.length : 0,
      spaceIds: reps.map((r) => r.spaceId).filter(Boolean),
    })
  }
  return summaries
}

/**
 * 读取插件目录中指定 reportId 的完整历史体检报告。
 */
export function getDoctorReport(mainHome, reportId) {
  const cleanId = String(reportId || '').trim()
  if (!cleanId || !DOCTOR_REPORT_ID_RE.test(cleanId)) return null
  const filePath = path.join(resolveDoctorReportsDir(mainHome), `${cleanId}.json`)
  if (!fs.existsSync(filePath)) return null
  return readJsonSafe(filePath, null)
}

/**
 * 删除单份或清空插件目录中保存的历史体检报告。
 */
export function deleteDoctorReport(mainHome, reportId = null) {
  const dir = resolveDoctorReportsDir(mainHome)
  if (!fs.existsSync(dir)) return { ok: true, deleted: 0 }
  if (reportId) {
    const cleanId = String(reportId).trim()
    if (!DOCTOR_REPORT_ID_RE.test(cleanId)) return { ok: false, error: '非法的报告 ID' }
    const fp = path.join(dir, `${cleanId}.json`)
    if (fs.existsSync(fp)) {
      fs.unlinkSync(fp)
      return { ok: true, deleted: 1 }
    }
    return { ok: true, deleted: 0 }
  }
  let count = 0
  for (const fname of fs.readdirSync(dir)) {
    if (fname.startsWith('dr-') && fname.endsWith('.json')) {
      fs.rmSync(path.join(dir, fname), { force: true })
      count++
    }
  }
  return { ok: true, deleted: count }
}

/**
 * 检测某路径是否存在疑似僵尸 `.lock` 文件。
 */
function inspectStaleLock(lockPath) {
  try {
    if (!fs.existsSync(lockPath)) return null
    const st = fs.lstatSync(lockPath)
    if (!st.isFile()) return null
    const ageMs = Date.now() - st.mtimeMs
    if (ageMs >= STALE_LOCK_AGE_MS) {
      return { path: lockPath, size: st.size, ageSec: Math.round(ageMs / 1000) }
    }
    return null
  } catch {
    return null
  }
}

/**
 * 对单个空间执行 8 维只读深度体检。
 */
async function diagnoseOneSpace({ sp, mainHome, registry, hostManager, mcpCatalog, installInfo, mainProfile, officialSet, mainMcpConfigured, metricsMap, allEvents }) {
  const spaceHome = resolveSpaceHome(mainHome, sp.id)
  const profileDir = path.join(spaceHome, 'profiles', 'web')
  const pkgPath = path.join(profileDir, 'package.json')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const snapRoot = resolveSpaceSnapshotsDir(spaceHome)

  const findings = []
  const suggestedFixes = []
  const addFinding = (severity, code, title, detail, fixAction = null, fixPayload = null) => {
    findings.push({ severity, code, title, detail, fixAction })
    if (fixAction) {
      suggestedFixes.push({ action: fixAction, spaceId: sp.id, reason: title, ...(fixPayload ? { payload: fixPayload } : {}) })
    }
  }

  // 1. 绑定目录健康
  const dirs = [sp.primaryDir, ...(Array.isArray(sp.extraDirs) ? sp.extraDirs : [])].filter(Boolean)
  const missingDirs = dirs.filter((d) => !fs.existsSync(d))
  if (missingDirs.length > 0) {
    addFinding('error', 'dir_missing', `有 ${missingDirs.length} 个绑定目录不存在`, `缺失目录：${missingDirs.join('，')}。请用 workspaces_update 重新定位目录。`)
  }

  // 2. 运行态与崩溃 stderr
  const rt = hostManager?.getStatus?.(sp.id) || { state: 'stopped', stderrTail: [] }
  if (rt.state === 'crashed') {
    addFinding(
      'error',
      'space_crashed',
      '空间上次启动异常崩溃',
      `错误：${rt.lastError || '未知退出'}；stderr 尾部：${(rt.stderrTail || []).slice(-3).join(' | ') || '无'}`,
      'safe_mode_restart',
    )
  }

  // 3. 硬件水位（RAM / CPU / 磁盘）
  const met = metricsMap?.[sp.id] || null
  if (met) {
    if (typeof met.memoryMB === 'number' && met.memoryMB >= 1024) {
      addFinding('warning', 'high_memory', `空间进程树内存偏高 (${met.memoryMB} MB)`, `进程数 ${met.processCount}，可考虑重载释放内存或关闭不必要的空间直连 MCP。`)
    }
    if (typeof met.cpuPercent === 'number' && met.cpuPercent >= 70) {
      addFinding('warning', 'high_cpu', `空间进程树 CPU 占用偏高 (${met.cpuPercent}%)`, '可能存在持续轮询任务或卡死的子进程。')
    }
    if (typeof met.diskBytes === 'number' && met.diskBytes >= 500 * 1024 * 1024) {
      addFinding('info', 'large_disk', `空间磁盘占用较大 (${(met.diskBytes / (1024 * 1024)).toFixed(1)} MB)`, '多为历史会话或空间独占插件缓存，可按需清理旧会话。')
    }
  }

  // 4. 插件白名单失效项检测
  const mainBundlesSet = new Set(mainProfile.bundles || [])
  const mainDepsSet = new Set(Object.keys(mainProfile.dependencies || {}))
  const missingPlugins = (sp.plugins || []).filter((p) => !officialSet.has(p) && !mainBundlesSet.has(p) && !mainDepsSet.has(p))
  if (missingPlugins.length > 0) {
    addFinding(
      'warning',
      'missing_plugins',
      `${missingPlugins.length} 个白名单插件已在主界面移除`,
      `失效插件：${missingPlugins.join('、')}`,
      'prune_missing_plugins',
      { plugins: missingPlugins },
    )
  }
  const exclusivePlugins = readSpaceExclusivePlugins({ mainHome, spaceId: sp.id })

  // 5. MCP 健康检测（普通模式：检查白名单共享 MCP 是否离线；隔离模式：跳过共享池检查）
  const isIsolated = sp.isolationMode === 'isolated'
  const isoOpts = normalizeIsolationOptions(sp.isolationOptions)
  const isolatedPorts = normalizeIsolatedPorts(sp.isolatedPorts)
  const connectedMcpSet = new Set((mcpCatalog?.servers || []).filter((s) => s.connected).map((s) => s.server))
  const directMcp = readSpaceDirectMcpServers({ mainHome, spaceId: sp.id, installAnchor: installInfo.installAnchor })
  if (!isIsolated) {
    const offlineSharedMcps = []
    for (const grp of sp.allowedGroups || []) {
      if (typeof grp !== 'string' || !grp.startsWith('mcp:')) continue
      const srv = grp.slice(4)
      if (!srv || connectedMcpSet.has(srv) || directMcp[srv]) continue
      const cfgItem = mainMcpConfigured.find((x) => x.server === srv)
      offlineSharedMcps.push({ server: srv, convertible: Boolean(cfgItem?.config), config: cfgItem?.config || null })
    }
    if (offlineSharedMcps.length > 0) {
      const convertible = offlineSharedMcps.filter((x) => x.convertible)
      addFinding(
        'warning',
        'offline_shared_mcp',
        `${offlineSharedMcps.length} 个白名单共享 MCP 在主界面未接通`,
        `离线列表：${offlineSharedMcps.map((x) => x.server).join('、')}${convertible.length > 0 ? '（可一键转为本空间独立直连）' : ''}`,
        convertible.length > 0 ? 'convert_offline_mcps' : null,
        convertible.length > 0 ? { servers: convertible.map((x) => x.server) } : null,
      )
    }
  }

  // 6. 配置文件与快照可用性
  const pkgValid = Boolean(readJsonSafe(pkgPath, null))
  const patchRaw = readTextSafe(patchPath)
  let patchValid = Boolean(patchRaw && patchRaw.trim())
  if (patchValid) {
    try {
      const yaml = getYamlModule(installInfo.installAnchor)
      if (!yaml) throw new Error('yaml module unavailable')
      // 只检查结构，不解析执行 Cordis 的 !!js 表达式。
      const doc = yaml.parseDocument(patchRaw)
      patchValid = doc.errors.length === 0 && yaml.isSeq(doc.contents)
    } catch {
      patchValid = false
    }
  }
  if (!pkgValid || !patchValid) {
    addFinding(
      'error',
      'profile_corrupt',
      '空间 profile 配置文件缺失或 YAML/JSON 损坏',
      `package.json=${pkgValid ? 'OK' : '损坏/缺失'}，cordis.patch.yml=${patchValid ? 'OK' : '损坏/缺失'}`,
      'regenerate_profile',
    )
  }

  let snapshotCount = 0
  try {
    if (fs.existsSync(snapRoot)) {
      snapshotCount = fs.readdirSync(snapRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.startsWith('snap-')).length
    }
  } catch {}

  // 7. 分层凭据与僵尸锁检测
  const staleLocks = []
  for (const lp of [
    path.join(spaceHome, '.credentials.local.yaml.lock'),
    path.join(path.resolve(mainHome), '.credentials.yaml.lock'),
  ]) {
    const hit = inspectStaleLock(lp)
    if (hit) staleLocks.push(hit)
  }
  if (staleLocks.length > 0) {
    addFinding(
      'error',
      'stale_credential_lock',
      `检测到 ${staleLocks.length} 个长时间未更新的凭据锁（仅自动处理空间本地空锁）`,
      staleLocks.map((l) => `${l.path} (${l.size}B, ${l.ageSec}s)`).join('；'),
      'clean_stale_locks',
      { locks: staleLocks.map((l) => l.path) },
    )
  }

  // 8. 定时任务常驻提醒与待审批事件统计
  const schedTasks = readSpaceScheduledTasks(mainHome, sp.id)
  if (schedTasks.length > 0 && !sp.keepAlive) {
    addFinding(
      'info',
      'schedule_without_keepalive',
      `存在 ${schedTasks.length} 个启用定时任务但未开启长期常驻`,
      `任务：${schedTasks.map((t) => t.title).slice(0, 3).join('、')}。建议开启 keepAlive 防关闭漏跑。`,
    )
  }

  // 9. 隔离模式专项检查（凭据快照、端口/目录锁冲突风险、物理插件副本完整性）
  if (isIsolated) {
    if (isoOpts.credentialsPolicy !== 'layered-ro') {
      const localCredFile = path.join(spaceHome, '.credentials.local.yaml')
      const localCredRaw = readTextSafe(localCredFile)
      if (!localCredRaw || !/(?:refs:|records:)/.test(localCredRaw)) {
        addFinding(
          'warning',
          'isolated_credentials_empty',
          '隔离模式本地凭据快照为空（尚未配置 API Key 或同步主凭据）',
          '当前隔离空间已启用极致文件断连且本地 .credentials.local.yaml 为空，请点击「从主界面同步凭据快照」或在空间内手动配置密钥。',
        )
      }
    }

    const allSpaces = registry?.list?.({ includeArchived: true }) || []
    for (const [pkgName, spec] of Object.entries(KNOWN_PORT_PLUGINS)) {
      if (!(sp.plugins || []).includes(pkgName)) continue
      const assigned = isolatedPorts[pkgName]
      if (!isoOpts.smartConflictAvoidance) {
        addFinding(
          'warning',
          'isolated_port_conflict_risk',
          `隔离空间启用了端口型插件「${pkgName}」但关闭了智能冲突避让`,
          `该插件默认占用 127.0.0.1:${spec.defaultPort}，与主界面或其它隔离空间同开极易 EADDRINUSE 撞端口。`,
        )
      } else if (!assigned || assigned === spec.defaultPort) {
        addFinding(
          'warning',
          'isolated_port_unassigned',
          `端口型插件「${pkgName}」尚未分配独立避让端口`,
          '建议重新生成空间配置以自动分配 18800+ 独立端口并改写关联代理地址。',
          'regenerate_profile',
        )
      } else {
        const colliding = allSpaces.find((other) => other.id !== sp.id && normalizeIsolatedPorts(other.isolatedPorts)[pkgName] === assigned)
        if (colliding) {
          addFinding(
            'error',
            'isolated_port_collision',
            `隔离端口 ${assigned} 与空间「${colliding.name}」发生冲突`,
            `插件 ${pkgName} 分配端口重复，请重新生成配置自动重分配空闲端口。`,
            'regenerate_profile',
          )
        }
      }
    }

    const riskyMcps = []
    for (const [srvName, srvCfg] of Object.entries(directMcp)) {
      const argsStr = Array.isArray(srvCfg?.args) ? srvCfg.args.join(' ') : ''
      const envKeys = srvCfg?.env && typeof srvCfg.env === 'object' ? Object.keys(srvCfg.env).join(' ') : ''
      if (/(?:--port(?:=|\s)\d+|PORT)/i.test(`${argsStr} ${envKeys}`)) {
        riskyMcps.push(`${srvName}（含固定端口参数）`)
      }
      const udaMatch = argsStr.match(/--user-data-dir(?:=|\s+)([^\s]+)/i)
      if (udaMatch && !path.resolve(udaMatch[1]).toLowerCase().startsWith(path.resolve(spaceHome).toLowerCase())) {
        riskyMcps.push(`${srvName}（--user-data-dir 指向空间外部，可能与主界面撞目录锁）`)
      }
    }
    if (riskyMcps.length > 0) {
      addFinding(
        'warning',
        'isolated_mcp_conflict_risk',
        `检测到 ${riskyMcps.length} 个直连 MCP 存在潜在固定端口或外部目录锁风险`,
        riskyMcps.join('；'),
      )
    }

    if (isoOpts.physicalCopyAssets !== false) {
      const isolatedPluginsDir = path.join(profileDir, 'isolated-plugins')
      const missingCopies = []
      for (const pkgName of sp.plugins || []) {
        if (!pkgName || pkgName.startsWith('@deepseek-ai/') || pkgName === 'dsh-isolated-workspaces' || pkgName === 'dsh-workspaces') continue
        const copyDir = path.join(isolatedPluginsDir, ...pkgName.split('/'))
        if (!fs.existsSync(copyDir)) missingCopies.push(pkgName)
      }
      if (missingCopies.length > 0) {
        addFinding(
          'warning',
          'isolated_plugin_copy_missing',
          `${missingCopies.length} 个插件尚未生成隔离物理副本`,
          `缺失副本：${missingCopies.join('、')}。重新生成配置或刷新物理副本即可补齐。`,
          'regenerate_profile',
        )
      }
    }
  }
  const spaceEvents = (allEvents || []).filter((e) => e.spaceId === sp.id)

  const errorCount = findings.filter((f) => f.severity === 'error').length
  const warnCount = findings.filter((f) => f.severity === 'warning').length
  const health = errorCount > 0 ? 'unhealthy' : (warnCount > 0 ? 'warning' : 'healthy')

  return {
    spaceId: sp.id,
    spaceName: sp.name,
    isolationMode: isIsolated ? 'isolated' : 'normal',
    isolatedPorts,
    health,
    runtimeState: rt.state || 'stopped',
    metrics: met,
    summary: {
      errors: errorCount,
      warnings: warnCount,
      pendingEvents: spaceEvents.length,
      exclusivePlugins: exclusivePlugins.length,
      directMcpServers: Object.keys(directMcp).length,
      scheduledTasks: schedTasks.length,
      snapshotsAvailable: snapshotCount,
    },
    findings,
    suggestedFixes,
  }
}

/**
 * 执行空间体检（默认只读；当 `autoFix: true` 或传入 `fixActions` 时执行指定安全修复）。
 * @param {object} opts
 */
export async function runSpaceDoctor(opts) {
  const {
    mainHome,
    registry,
    hostManager,
    mcpCatalog,
    installAnchor = null,
    spaceId = null,
    autoFix = false,
    fixActions = null,
    source = 'ui',
    persist = true,
  } = opts

  const installInfo = resolveDshInstall({ installAnchor })
  const mainProfile = readMainProfileManifest(mainHome)
  const allPlugins = collectAllPluginsCatalog(mainHome, installInfo.installAnchor)
  const officialSet = new Set(allPlugins.filter((p) => p.source === 'official').map((p) => p.id))
  const mainMcpConfigured = collectMainConfiguredMcpServers(mainHome, installInfo.installAnchor)
  const metricsMap = hostManager?.sampleSpacesMetrics ? await hostManager.sampleSpacesMetrics().catch(() => ({})) : {}
  const eventsScan = scanWorkspaceEvents({ mainHome, registry, hostManager, mcpCatalog, installAnchor: installInfo.installAnchor })

  const targetSpaces = spaceId
    ? [registry.get(spaceId)].filter(Boolean)
    : registry.list({ includeArchived: false })

  if (spaceId && targetSpaces.length === 0) {
    throw new Error(`未找到工作空间: ${spaceId}`)
  }

  const reports = []
  for (const sp of targetSpaces) {
    reports.push(await diagnoseOneSpace({
      sp,
      mainHome,
      registry,
      hostManager,
      mcpCatalog,
      installInfo,
      mainProfile,
      officialSet,
      mainMcpConfigured,
      metricsMap,
      allEvents: eventsScan.events,
    }))
  }

  const requestedFixes = Array.isArray(fixActions) ? new Set(fixActions.filter(Boolean)) : null
  const shouldFix = Boolean(autoFix || (requestedFixes && requestedFixes.size > 0))
  const appliedFixes = []

  if (shouldFix) {
    for (const rep of reports) {
      const sp = registry.get(rep.spaceId)
      if (!sp) continue
      const actionsToRun = rep.suggestedFixes.filter((fx) => !requestedFixes || requestedFixes.has(fx.action))
      if (requestedFixes && requestedFixes.has('rollback_snapshot') && !actionsToRun.some((x) => x.action === 'rollback_snapshot')) {
        actionsToRun.push({ action: 'rollback_snapshot', spaceId: sp.id, reason: '手动指定回滚至上一份配置快照' })
      }
      for (const fx of actionsToRun) {
        try {
          if (fx.action === 'clean_stale_locks') {
            const locks = fx.payload?.locks || []
            const removed = []
            for (const lp of locks) {
              const localLock = path.join(resolveSpaceHome(mainHome, sp.id), '.credentials.local.yaml.lock')
              if (lp === localLock && inspectStaleLock(lp)?.size === 0) {
                fs.unlinkSync(lp)
                removed.push(lp)
              }
            }
            appliedFixes.push({ spaceId: sp.id, action: fx.action, ok: removed.length === locks.length, detail: `已清理 ${removed.length} 个空间本地空锁，保留 ${locks.length - removed.length} 个待核实锁` })
          } else if (fx.action === 'prune_missing_plugins') {
            const bad = new Set(fx.payload?.plugins || [])
            const nextPlugins = (sp.plugins || []).filter((p) => !bad.has(p))
            const updated = registry.update(sp.id, { plugins: nextPlugins })
            generateSpaceProfile({
              space: updated,
              mainHome,
              createSnapshot: true,
              installAnchor: installInfo.installAnchor,
              removePlugins: [...bad],
            })
            appliedFixes.push({ spaceId: sp.id, action: fx.action, ok: true, detail: `已清理失效插件：${[...bad].join('、')}` })
          } else if (fx.action === 'convert_offline_mcps') {
            const names = fx.payload?.servers || []
            const converted = []
            for (const srvName of names) {
              const cfgItem = mainMcpConfigured.find((x) => x.server === srvName)
              if (cfgItem?.config) {
                addDirectMcpToSpace({
                  mainHome,
                  spaceId: sp.id,
                  serverName: srvName,
                  serverConfig: cfgItem.config,
                  installAnchor: installInfo.installAnchor,
                })
                converted.push(srvName)
              }
            }
            appliedFixes.push({ spaceId: sp.id, action: fx.action, ok: true, detail: `已转为本空间独立直连：${converted.join('、')}` })
          } else if (fx.action === 'regenerate_profile') {
            generateSpaceProfile({
              space: sp,
              mainHome,
              createSnapshot: true,
              installAnchor: installInfo.installAnchor,
            })
            appliedFixes.push({ spaceId: sp.id, action: fx.action, ok: true, detail: '已安全重新生成空间 profile 配置' })
          } else if (fx.action === 'rollback_snapshot') {
            const rb = rollbackLastProfileSnapshot(mainHome, sp.id)
            appliedFixes.push({ spaceId: sp.id, action: fx.action, ok: rb.ok, detail: rb.ok ? `已回滚至 ${rb.restoredFrom}` : rb.reason })
          } else if (fx.action === 'safe_mode_restart' && hostManager) {
            await hostManager.reload(sp.id, { safeMode: true })
            appliedFixes.push({ spaceId: sp.id, action: fx.action, ok: true, detail: '已以安全模式重启空间 Host' })
          }
        } catch (err) {
          appliedFixes.push({ spaceId: sp.id, action: fx.action, ok: false, error: String(err?.message || err) })
        }
      }
    }
  }

  const payload = {
    checkedAt: new Date().toISOString(),
    source,
    scopeSpaceId: spaceId || null,
    scopeLabel: spaceId && reports[0] ? reports[0].spaceName : `全部空间 (${reports.length})`,
    checkedCount: reports.length,
    overallHealth: reports.some((r) => r.health === 'unhealthy')
      ? 'unhealthy'
      : (reports.some((r) => r.health === 'warning') ? 'warning' : 'healthy'),
    reports,
    ...(shouldFix ? { appliedFixes } : {}),
  }

  if (persist) {
    const saved = saveDoctorReport(mainHome, payload)
    return { ...saved.report, savedPath: saved.filePath }
  }
  return payload
}
