// This adapter only produces data. It never invokes a target, installs code,
// writes its profile or imports a module from a lab.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isValidSpaceId, resolveSpaceHome } from './paths.js'
import { readLabSettings, validLabSettings } from './lab-runtime.js'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const check = (ok, code) => { if (!ok) throw Object.assign(Error(code), { code }) }
const app = 'workspaces_app_settings'
const project = 'work/project/lab-settings.json'
const replica = 'work/home/profiles/desktop/cordis.patch.yml'

function plan(spaceId, id, from, to) {
  const changed = Object.keys(to).filter(k => from[k] !== to[k])
  if (!changed.length) return null
  const pick = obj => Object.fromEntries(changed.map(k => [k, obj[k] ?? null]))
  const before = pick(from), after = pick(to)
  const patch = settingConfig => ({ tool: app, args: { action: 'patch_space_setting', spaceId,
    settingId: id, settingConfig, autoReloadRunning: false } })
  // The patch tool merges objects. Null would not delete a newly introduced
  // key, so use the target's own pre-change snapshot in that case instead.
  const needsSnapshot = changed.some(k => before[k] === null)
  return { id, before, after, adopt: patch(after), rollback: needsSnapshot ? null : patch(before), needsSnapshot }
}

function build({ dir, meta, mainHome, registry, args }) {
  const { targetSpaceId: spaceId, artifacts = [], apply = false, confirmed = false } = args
  check(spaceId !== 'main', 'LAB_MAIN_PROTECTED')
  check(isValidSpaceId(spaceId), 'LAB_TARGET')
  const target = registry?.get?.(spaceId)
  check(target?.id === spaceId && !target.archived, 'LAB_TARGET')
  check(typeof apply === 'boolean' && typeof confirmed === 'boolean' && validLabSettings(artifacts), 'LAB_TRANSFER_ARGS')
  check(!apply || confirmed, 'LAB_CONFIRM')
  const mode = target.isolationMode ?? 'normal'
  const incompatibilities = []
  const preflight = {
    labId: meta.id, targetSpaceId: spaceId, artifacts, requiresManualAdopt: true, compatible: false,
    deliverables: meta.handoff?.deliverables || [], cliEntries: meta.cliEntries || [],
    target: { isolationMode: mode, profile: 'web', initialized: false },
    supported: ['locale', 'ui-theme', 'ui-conversation'], incompatibilities,
    excluded: ['custom runtime', 'plugins', 'tools', 'presets', 'credentials', 'unselected settings'],
    changes: [],
  }
  if (mode !== 'normal') incompatibilities.push('仅支持普通模式空间 / Normal workspaces only')
  if (!artifacts.length) incompatibilities.push('请指定设置成果 / Select setting IDs in artifacts')
  let current, desired
  if (mode === 'normal') {
    try {
      current = readLabSettings(mainHome, `workspaces/${spaceId}/profiles/web/cordis.patch.yml`, artifacts, { allowMissingFields: true })
      preflight.target.initialized = true
    } catch { incompatibilities.push('目标官方档案缺失、路径不安全或字段不兼容 / Target profile unavailable or incompatible') }
  }
  if (current && artifacts.length) {
    try {
      desired = readLabSettings(dir, project, artifacts, { optional: true })
      preflight.source = desired ? project : replica
      if (!desired) desired = readLabSettings(dir, replica, artifacts)
    } catch { incompatibilities.push('缺少选定成果或设置不兼容 / Selected lab settings unavailable or incompatible') }
  }
  const steps = desired ? artifacts.map(id => plan(spaceId, id, current[id], desired[id])).filter(Boolean) : []
  preflight.changes = steps.map(({ id, before, after, needsSnapshot }) => ({ id, before, after, needsSnapshot }))
  preflight.compatible = !incompatibilities.length
  if (!apply) return { preflight, applied: false }
  if (!preflight.compatible || !steps.length) return { ok: false, code: preflight.compatible ? 'LAB_TRANSFER_UNCHANGED' : 'LAB_TRANSFER_INCOMPATIBLE', preflight }

  const packet = {
    schema: 1, kind: 'dsh-workspace-settings', labId: meta.id, targetSpaceId: spaceId,
    source: preflight.source, createdAt: new Date().toISOString(),
    verify: { tool: app, args: { action: 'read_space_settings', spaceId } },
    snapshots: { tool: 'workspaces_snapshots', args: { action: 'list', spaceId } },
    steps,
    instructions: [
      '核对回执 SHA-256 和目标 ID。只在目标仍为普通模式、无并发修改时由本人逐项采用，不执行实验室代码。',
      '每步先用 verify 核对该 id 所列字段等于 before（null 为不存在），有差异立即停止并重新预检。',
      '记录 snapshots 列表，手动调用本步 adopt，核对新增的唯一快照 ID 并保留。用 verify 核对 after，再进行下一步。',
      '撤销时倒序处理已完成步骤，先核对 after；有冲突停止。调用 rollback，若为 null 则在确认无其他改动后使用 workspaces_snapshots 的 rollback，传本步 spaceId 和记录的明确 snapshotId，切勿默认回滚最新。快照恢复整份档案。',
      '每步撤销后用 verify 核对 before。采用或回退后，目标若已运行需手动重载并复核实际效果。',
    ],
  }
  const relative = path.relative(resolveSpaceHome(mainHome, spaceId), dir)
  check(path.isAbsolute(dir) && (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) &&
    fs.lstatSync(dir).isDirectory() && !path.relative(dir, fs.realpathSync.native(dir)), 'LAB_PATH')
  const packagePath = path.join(dir, `settings-${spaceId}-${randomUUID()}.json`)
  const bytes = Buffer.from(JSON.stringify(packet, null, 2) + '\n')
  fs.writeFileSync(packagePath, bytes, { mode: 0o600, flag: 'wx' })
  return { preflight, packagePath, sha256: digest(bytes), applied: false }
}

export async function transfer(options) {
  try { return build(options) } catch (e) {
    const code = /^LAB_[A-Z_]{1,48}$/.test(e?.code) ? e.code : 'LAB_TRANSFER'
    throw Object.assign(Error(code), { code })
  }
}
