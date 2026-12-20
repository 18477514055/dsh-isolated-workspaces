/**
 * Skills 白名单热过滤模块（Q47 + P0-04）。
 *
 * 配合生成器封堵 `$DSH_AGENTS_HOME`（`~/.agents` 穿透），
 * 在空间 Host 运行期包裹 `ctx.skills` 的 `snapshot` / `list` / `get`，按 `space.allowedSkills` 白名单过滤，
 * 并在空间设置变更时触发 `ctx.emit('skills/change')`，令 `dsh-tool-skill` 自动热更新 `<available_skills>`。
 */

import { syncSpaceSkillsDirectory } from './workspace-skill.js'
import { skillPolicy } from './hall/skill-names.js'

const mapResult = (value, fn) => typeof value?.then === 'function' ? value.then(fn) : fn(value)
const nameOf = item => typeof item === 'string' ? item : item?.name || item?.id

/**
 * 安装空间 Skills 白名单过滤器。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {string} [opts.mainHome] 主 DSH Home
 * @param {string} [opts.spaceHome] 空间 Home
 * @param {() => object | null} opts.getSpaceRecord 读取最新空间配置
 */
export function installSkillsGuard(opts) {
  const { ctx, mainHome, spaceHome, getSpaceRecord } = opts
  const disposers = []

  const cache = new Map()
  const current = () => skillPolicy({ mainHome, spaceHome, cache, allowedSkills: getSpaceRecord?.()?.allowedSkills })
  function filterCatalog(snap) {
    const policy = current()
    if (!snap || !policy) return snap
    const accepts = s => policy.accepts(nameOf(s), s)
    if (Array.isArray(snap)) return snap.filter(accepts)
    if (snap instanceof Map) return new Map([...snap].filter(([k, v]) => (!v?.name || v.name === k) && policy.accepts(k, v)))
    if (Array.isArray(snap.skills)) return { ...snap, skills: snap.skills.filter(accepts) }
    return snap
  }

  function wrapSkillsService(skillsSvc) {
    if (!skillsSvc || skillsSvc.__dshWorkspacesWrapped) return null
    const origList = typeof skillsSvc.list === 'function' ? skillsSvc.list.bind(skillsSvc) : null
    const origGet = typeof skillsSvc.get === 'function' ? skillsSvc.get.bind(skillsSvc) : null
    const origSnapshot = typeof skillsSvc.snapshot === 'function' ? skillsSvc.snapshot.bind(skillsSvc) : null

    if (origList) {
      skillsSvc.list = function filteredList(...args) {
        return mapResult(origList(...args), filterCatalog)
      }
    }

    if (origGet) {
      skillsSvc.get = function filteredGet(skillName, ...rest) {
        const policy = current()
        if (policy && !policy.allows(skillName)) return undefined
        const load = () => mapResult(origGet(skillName, ...rest), item => {
          const live = current()
          if (!live || !item) return item
          if (item.name && item.name !== skillName) return undefined
          return live.accepts(skillName, item) ? item : undefined
        })
        if (!policy || policy.direct(skillName)) return load()
        // Check the actual winner in this scope before invoking an alias provider.
        const catalog = origList || origSnapshot
        if (!catalog) return undefined
        return mapResult(catalog(...rest), snap => {
          const items = snap?.skills ?? snap
          const winner = items instanceof Map ? items.get(skillName) : Array.isArray(items) && items.find(s => nameOf(s) === skillName)
          return winner && current()?.accepts(skillName, winner) !== false ? load() : undefined
        })
      }
    }

    if (origSnapshot) {
      skillsSvc.snapshot = function filteredSnapshot(...args) {
        return mapResult(origSnapshot(...args), filterCatalog)
      }
    }

    skillsSvc.__dshWorkspacesWrapped = true
    return () => {
      try {
        if (origList) skillsSvc.list = origList
        if (origGet) skillsSvc.get = origGet
        if (origSnapshot) skillsSvc.snapshot = origSnapshot
        delete skillsSvc.__dshWorkspacesWrapped
      } catch {}
    }
  }

  const existing = ctx?.get?.('skills')
  if (existing) {
    const off = wrapSkillsService(existing)
    if (off) disposers.push(off)
  } else if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['skills'], (scoped) => {
        const off = wrapSkillsService(scoped.skills)
        if (off) disposers.push(off)
      })
    } catch {
      // 忽略
    }
  }

  function notifyChanged() {
    cache.clear()
    try {
      const rec = getSpaceRecord?.()
      if (spaceHome && rec) {
        syncSpaceSkillsDirectory({ mainHome, spaceHome, space: rec })
      }
    } catch {
      // 忽略目录同步尾差
    }
    try {
      ctx?.emit?.('skills/change')
    } catch {
      // 忽略
    }
  }

  if (typeof ctx?.on === 'function') {
    const offWsChanged = ctx.on('workspace/changed', () => notifyChanged())
    if (typeof offWsChanged === 'function') disposers.push(offWsChanged)
  }

  return {
    notifyChanged,
    allows: name => current()?.allows(name) ?? true,
    dispose() {
      for (const off of disposers.reverse()) {
        try { off() } catch {}
      }
    },
  }
}
