/**
 * Skills 白名单热过滤模块（Q47 + P0-04）。
 *
 * 配合生成器封堵 `$DSH_AGENTS_HOME`（`~/.agents` 穿透），
 * 在空间 Host 运行期包裹 `ctx.skills` 的 `snapshot` / `list` / `get`，按 `space.allowedSkills` 白名单过滤，
 * 并在空间设置变更时触发 `ctx.emit('skills/change')`，令 `dsh-tool-skill` 自动热更新 `<available_skills>`。
 */

import fs from 'node:fs'
import path from 'node:path'
import { MANDATORY_WORKSPACE_SKILL_NAME, syncSpaceSkillsDirectory } from './workspace-skill.js'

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

  function getAllowedSet() {
    const rec = getSpaceRecord?.()
    if (!Array.isArray(rec?.allowedSkills)) return null
    if (rec.allowedSkills.includes('*')) return null
    return new Set(rec.allowedSkills)
  }

  /**
   * 检测某 Skill 是否是本空间 `.agents/skills/<name>` 下的本地自建/独属 Skill（非指向主界面的软链/Junction）。
   * 空间内自建或单独安装的本地 Skill 自动放行，绝不被 `allowedSkills` 白名单误拦。
   */
  function isSpaceLocalOwnSkill(skillName) {
    if (!spaceHome || !skillName) return false
    const clean = String(skillName).trim()
    if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..')) return false
    try {
      const skillDir = path.join(spaceHome, '.agents', 'skills', clean)
      const st = fs.lstatSync(skillDir)
      if (st.isSymbolicLink()) return false
      return st.isDirectory()
    } catch {
      return false
    }
  }

  function isSkillAllowed(skillName, allowedSet) {
    const clean = String(skillName || '')
    // Q71：工作空间专属必载技能 dsh-workspace-guide 永久强制放行，不受白名单过滤影响
    if (clean === MANDATORY_WORKSPACE_SKILL_NAME) return true
    // 空间本地自建/独属非软链 Skill 自动放行，避免被主界面白名单误拦
    if (isSpaceLocalOwnSkill(clean)) return true
    if (allowedSet === null) return true
    if (allowedSet.size === 0) return false
    return allowedSet.has(clean)
  }

  function wrapSkillsService(skillsSvc) {
    if (!skillsSvc || skillsSvc.__dshWorkspacesWrapped) return null
    const origList = typeof skillsSvc.list === 'function' ? skillsSvc.list.bind(skillsSvc) : null
    const origGet = typeof skillsSvc.get === 'function' ? skillsSvc.get.bind(skillsSvc) : null
    const origSnapshot = typeof skillsSvc.snapshot === 'function' ? skillsSvc.snapshot.bind(skillsSvc) : null

    if (origList) {
      skillsSvc.list = function filteredList(...args) {
        const items = origList(...args)
        const allowed = getAllowedSet()
        if (!Array.isArray(items) || allowed === null) return items
        return items.filter((s) => isSkillAllowed(typeof s === 'string' ? s : (s?.name || s?.id), allowed))
      }
    }

    if (origGet) {
      skillsSvc.get = function filteredGet(skillName, ...rest) {
        const allowed = getAllowedSet()
        if (!isSkillAllowed(skillName, allowed)) return undefined
        return origGet(skillName, ...rest)
      }
    }

    if (origSnapshot) {
      skillsSvc.snapshot = function filteredSnapshot(...args) {
        const snap = origSnapshot(...args)
        const allowed = getAllowedSet()
        if (!snap || allowed === null) return snap
        if (Array.isArray(snap)) {
          return snap.filter((s) => isSkillAllowed(typeof s === 'string' ? s : (s?.name || s?.id), allowed))
        }
        if (snap instanceof Map) {
          const next = new Map()
          for (const [k, v] of snap.entries()) {
            if (isSkillAllowed(k, allowed)) next.set(k, v)
          }
          return next
        }
        if (Array.isArray(snap.skills)) {
          return {
            ...snap,
            skills: snap.skills.filter((s) => isSkillAllowed(typeof s === 'string' ? s : (s?.name || s?.id), allowed)),
          }
        }
        return snap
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
    dispose() {
      for (const off of disposers.reverse()) {
        try { off() } catch {}
      }
    },
  }
}
