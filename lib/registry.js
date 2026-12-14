/**
 * 工作空间注册表管理模块。
 *
 * 覆盖能力（依据架构 v1 & Q1–Q66）：
 * - 空间 CRUD（支持同一主目录建多个空间，可选共享主目录台账或指定独立台账子目录）
 * - 重命名、克隆空间、归档与解档
 * - 删除空间：仅将 spaceHome 软删移入回收区，绝对不触碰项目目录与项目台账
 * - 脱敏模板 JSON 导出与导入（自动剥离密钥/环境变量敏感项）
 * - 目录丢失检测与重新定位目录（Q63 强自愈）
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  ensureDir,
  lossless,
  measureDirSize,
  moveDirToTrash,
  readJsonSafe,
  writeJsonAtomic,
} from './fs-utils.js'
import {
  canonicalizeDirectory,
  isValidSpaceId,
  registryFilePath,
  resolveMainHome,
  resolveSpaceHome,
  trashRootDir,
} from './paths.js'

const REGISTRY_VERSION = 1

/**
 * 环境变量名敏感词模式：导出配置模板时自动脱敏（剥离密钥值）。
 */
const SECRET_ENV_KEY_RE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|COOKIE|PRIVATE)/i

/**
 * 生成默认的空间唯一 ID（如 ws-8位随机十六进制）。
 * @returns {string}
 */
export function generateSpaceId() {
  return `ws-${crypto.randomBytes(4).toString('hex')}`
}

/**
 * 规范化空间记录字段，补齐缺省值，保证结构一致。
 * @param {object} raw 原始空间配置
 * @returns {object}
 */
export function normalizeSpaceRecord(raw) {
  const now = new Date().toISOString()
  const extraDirs = Array.isArray(raw.extraDirs)
    ? [...new Set(raw.extraDirs.filter((d) => typeof d === 'string' && d.trim().length > 0))]
    : []
  const plugins = Array.isArray(raw.plugins)
    ? [...new Set(raw.plugins.filter((p) => typeof p === 'string' && p.trim().length > 0))]
    : []
  const allowedGroups = Array.isArray(raw.allowedGroups)
    ? [...new Set(raw.allowedGroups.filter((g) => typeof g === 'string' && g.trim().length > 0))]
    : []
  const allowedSkills = Array.isArray(raw.allowedSkills)
    ? [...new Set(raw.allowedSkills.filter((s) => typeof s === 'string' && s.trim().length > 0))]
    : []
  const allowedLocalTools = Array.isArray(raw.allowedLocalTools)
    ? [...new Set(raw.allowedLocalTools.filter((t) => typeof t === 'string' && t.trim().length > 0))]
    : []
  const sharedPluginData = Array.isArray(raw.sharedPluginData)
    ? [...new Set(raw.sharedPluginData.filter((p) => typeof p === 'string' && p.trim().length > 0))]
    : []
  const guideSkillExtra = typeof raw.guideSkillExtra === 'string' ? raw.guideSkillExtra : ''

  const modelsRaw = raw.models && typeof raw.models === 'object' ? raw.models : {}
  const allowedModels = Array.isArray(modelsRaw.allowed)
    ? [...new Set(modelsRaw.allowed.filter((m) => typeof m === 'string' && m.trim().length > 0))]
    : []
  const defaultModel = typeof modelsRaw.defaultModel === 'string' && modelsRaw.defaultModel.trim().length > 0
    ? modelsRaw.defaultModel.trim()
    : (allowedModels[0] || null)
  const allowSubagentOtherModels = Boolean(modelsRaw.allowSubagentOtherModels)
  const subagentAllowedModels = Array.isArray(modelsRaw.subagentAllowedModels)
    ? [...new Set(modelsRaw.subagentAllowedModels.filter((m) => typeof m === 'string' && m.trim().length > 0))]
    : []

  const ledgerRaw = raw.ledger && typeof raw.ledger === 'object' ? raw.ledger : {}
  const ledgerMode = ledgerRaw.mode === 'isolated-subdir' ? 'isolated-subdir' : 'shared-primary'
  const ledgerProtocol = ledgerRaw.protocol === 'v4' ? 'v4' : 'v3'

  const contextRaw = raw.context && typeof raw.context === 'object' ? raw.context : {}
  const envRaw = raw.env && typeof raw.env === 'object' ? raw.env : {}
  const cleanEnv = {}
  for (const [k, v] of Object.entries(envRaw)) {
    if (typeof k === 'string' && k.trim().length > 0 && v !== undefined && v !== null) {
      cleanEnv[k.trim()] = String(v)
    }
  }

  return lossless({
    id: raw.id,
    name: String(raw.name || raw.id || '未命名工作空间').trim(),
    primaryDir: String(raw.primaryDir || '').trim(),
    extraDirs,
    ledger: {
      mode: ledgerMode,
      customMemoryRoot: ledgerMode === 'isolated-subdir' && typeof ledgerRaw.customMemoryRoot === 'string'
        ? ledgerRaw.customMemoryRoot.trim()
        : null,
      protocol: ledgerProtocol,
      autoInit: ledgerRaw.autoInit !== false,
    },
    plugins,
    pluginConfigsSnapshot: raw.pluginConfigsSnapshot && typeof raw.pluginConfigsSnapshot === 'object'
      ? raw.pluginConfigsSnapshot
      : {},
    allowedGroups,
    allowedSkills,
    allowedLocalTools,
    sharedPluginData,
    guideSkillExtra,
    models: {
      allowed: allowedModels,
      defaultModel,
      allowSubagentOtherModels,
      subagentAllowedModels,
      defaultParams: modelsRaw.defaultParams && typeof modelsRaw.defaultParams === 'object'
        ? modelsRaw.defaultParams
        : {},
    },
    env: cleanEnv,
    context: {
      spacePrompt: typeof contextRaw.spacePrompt === 'string' ? contextRaw.spacePrompt : '',
      mandatoryBlocks: Array.isArray(contextRaw.mandatoryBlocks) ? contextRaw.mandatoryBlocks : [],
      sourceOverrides: contextRaw.sourceOverrides && typeof contextRaw.sourceOverrides === 'object'
        ? contextRaw.sourceOverrides
        : {},
    },
    templateRef: typeof raw.templateRef === 'string' && raw.templateRef.trim().length > 0
      ? raw.templateRef.trim()
      : null,
    archived: Boolean(raw.archived),
    createdAt: raw.createdAt || now,
    updatedAt: raw.updatedAt || now,
  })
}

/**
 * 工作空间注册表管理器。
 */
export class WorkspaceRegistry {
  /**
   * @param {object} [opts]
   * @param {string} [opts.mainHome] 主 DSH Home 路径
   * @param {object} [opts.ctx] Cordis Context
   */
  constructor(opts = {}) {
    this.mainHome = resolveMainHome({ explicitHome: opts.mainHome, ctx: opts.ctx })
    this.filePath = registryFilePath(this.mainHome)
    this.trashDir = trashRootDir(this.mainHome)
  }

  /**
   * 从磁盘读取完整注册表文档（缺失时返回空注册表，不抛错）。
   * @returns {{ version: number, updatedAt: string | null, spaces: Record<string, object>, order: string[], templates: Record<string, object> }}
   */
  load() {
    const raw = readJsonSafe(this.filePath, null)
    if (!raw || typeof raw !== 'object') {
      return {
        version: REGISTRY_VERSION,
        updatedAt: null,
        spaces: {},
        order: [],
        templates: {},
        mainEnabledLocalTools: [],
        appSettingsSyncTargets: [],
      }
    }
    const spaces = {}
    if (raw.spaces && typeof raw.spaces === 'object') {
      for (const [id, rec] of Object.entries(raw.spaces)) {
        if (isValidSpaceId(id) && rec && typeof rec === 'object') {
          spaces[id] = normalizeSpaceRecord({ ...rec, id })
        }
      }
    }
    const order = Array.isArray(raw.order)
      ? raw.order.filter((id) => Boolean(spaces[id]))
      : Object.keys(spaces)
    for (const id of Object.keys(spaces)) {
      if (!order.includes(id)) order.push(id)
    }
    const templates = raw.templates && typeof raw.templates === 'object' ? raw.templates : {}
    const mainEnabledLocalTools = Array.isArray(raw.mainEnabledLocalTools)
      ? [...new Set(raw.mainEnabledLocalTools.filter((t) => typeof t === 'string' && t.trim().length > 0))]
      : []
    const appSettingsSyncTargets = Array.isArray(raw.appSettingsSyncTargets)
      ? [...new Set(raw.appSettingsSyncTargets.filter((id) => Boolean(spaces[id])))]
      : []
    return {
      version: REGISTRY_VERSION,
      updatedAt: raw.updatedAt || null,
      spaces,
      order,
      templates,
      mainEnabledLocalTools,
      appSettingsSyncTargets,
    }
  }

  /**
   * 原子保存注册表文档。
   * @param {object} doc 注册表文档
   */
  save(doc) {
    const payload = {
      version: REGISTRY_VERSION,
      updatedAt: new Date().toISOString(),
      order: doc.order,
      spaces: doc.spaces,
      templates: doc.templates || {},
      mainEnabledLocalTools: Array.isArray(doc.mainEnabledLocalTools) ? doc.mainEnabledLocalTools : [],
      appSettingsSyncTargets: Array.isArray(doc.appSettingsSyncTargets) ? doc.appSettingsSyncTargets : [],
    }
    writeJsonAtomic(this.filePath, payload)
  }

  /** 读取主界面一键同步 App 设置的目标工作空间名单 */
  getAppSettingsSyncTargets() {
    return this.load().appSettingsSyncTargets || []
  }

  /** 保存主界面一键同步 App 设置的目标工作空间名单 */
  setAppSettingsSyncTargets(spaceIds) {
    const doc = this.load()
    doc.appSettingsSyncTargets = Array.isArray(spaceIds)
      ? [...new Set(spaceIds.filter((id) => Boolean(doc.spaces[id])))]
      : []
    this.save(doc)
    return doc.appSettingsSyncTargets
  }

  /** 读取主界面启用的轻量 JS 工具白名单（Q78） */
  getMainEnabledLocalTools() {
    return this.load().mainEnabledLocalTools || []
  }

  /** 更新主界面启用的轻量 JS 工具白名单（Q78） */
  setMainEnabledLocalTools(names) {
    const doc = this.load()
    doc.mainEnabledLocalTools = Array.isArray(names)
      ? [...new Set(names.filter((t) => typeof t === 'string' && t.trim().length > 0))]
      : []
    this.save(doc)
    return doc.mainEnabledLocalTools
  }

  /**
   * 列出所有空间（按 order 排序，可过滤是否包含已归档空间）。
   * @param {object} [opts]
   * @param {boolean} [opts.includeArchived=true]
   * @returns {object[]}
   */
  list(opts = {}) {
    const { includeArchived = true } = opts
    const doc = this.load()
    const items = doc.order.map((id) => doc.spaces[id]).filter(Boolean)
    return includeArchived ? items : items.filter((s) => !s.archived)
  }

  /**
   * 按 ID 读取单个空间记录。
   * @param {string} spaceId 空间 ID
   * @returns {object | null}
   */
  get(spaceId) {
    if (!isValidSpaceId(spaceId)) return null
    const doc = this.load()
    return doc.spaces[spaceId] || null
  }

  /**
   * 创建新工作空间（校验主目录和附加目录均为真实目录并规范化为物理路径）。
   * 允许多个空间绑定同一个 primaryDir（Q55）。
   * @param {object} input 创建参数
   * @returns {object} 新建后的空间记录
   */
  create(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('创建工作空间参数无效')
    }
    const name = String(input.name || '').trim()
    if (!name) throw new Error('工作空间名称不能为空')

    const primaryCheck = canonicalizeDirectory(input.primaryDir)
    if (!primaryCheck.ok) {
      throw new Error(`主工作目录无效：${primaryCheck.reason}`)
    }

    const extraCanonical = []
    for (const dir of Array.isArray(input.extraDirs) ? input.extraDirs : []) {
      const check = canonicalizeDirectory(dir)
      if (!check.ok) {
        throw new Error(`附加工作目录无效：${check.reason}`)
      }
      if (check.canonical !== primaryCheck.canonical && !extraCanonical.includes(check.canonical)) {
        extraCanonical.push(check.canonical)
      }
    }

    const doc = this.load()
    let id = input.id && isValidSpaceId(input.id) ? input.id : generateSpaceId()
    while (doc.spaces[id]) {
      id = generateSpaceId()
    }

    const now = new Date().toISOString()
    const record = normalizeSpaceRecord({
      ...input,
      id,
      name,
      primaryDir: primaryCheck.canonical,
      extraDirs: extraCanonical,
      archived: false,
      createdAt: now,
      updatedAt: now,
    })

    // 若同主目录选择独立台账子目录但未手填目录名，自动生成不冲突的子目录名
    if (record.ledger.mode === 'isolated-subdir' && !record.ledger.customMemoryRoot) {
      record.ledger.customMemoryRoot = `.dsh-workspace-ledger-${id}`
    }

    doc.spaces[id] = record
    doc.order.unshift(id)
    this.save(doc)

    // 同步一份只读副本到 spaceHome/workspace.json 便于空间 host 独立读取
    const spaceHome = resolveSpaceHome(this.mainHome, id)
    ensureDir(spaceHome)
    writeJsonAtomic(path.join(spaceHome, 'workspace.json'), record)

    return record
  }

  /**
   * 更新工作空间配置。
   * @param {string} spaceId 空间 ID
   * @param {object} patch 待更新字段
   * @returns {object} 更新后的空间记录
   */
  update(spaceId, patch) {
    const doc = this.load()
    const existing = doc.spaces[spaceId]
    if (!existing) {
      throw new Error(`未找到工作空间: ${spaceId}`)
    }

    const nextRaw = { ...existing, ...patch, id: spaceId, createdAt: existing.createdAt, updatedAt: new Date().toISOString() }

    if (patch.primaryDir !== undefined) {
      const primaryCheck = canonicalizeDirectory(patch.primaryDir)
      if (!primaryCheck.ok) {
        throw new Error(`主工作目录无效：${primaryCheck.reason}`)
      }
      nextRaw.primaryDir = primaryCheck.canonical
    }

    if (patch.extraDirs !== undefined) {
      const extraCanonical = []
      for (const dir of Array.isArray(patch.extraDirs) ? patch.extraDirs : []) {
        const check = canonicalizeDirectory(dir)
        if (!check.ok) {
          throw new Error(`附加工作目录无效：${check.reason}`)
        }
        if (check.canonical !== nextRaw.primaryDir && !extraCanonical.includes(check.canonical)) {
          extraCanonical.push(check.canonical)
        }
      }
      nextRaw.extraDirs = extraCanonical
    }

    const updated = normalizeSpaceRecord(nextRaw)
    doc.spaces[spaceId] = updated
    this.save(doc)

    const spaceHome = resolveSpaceHome(this.mainHome, spaceId)
    ensureDir(spaceHome)
    writeJsonAtomic(path.join(spaceHome, 'workspace.json'), updated)

    return updated
  }

  /**
   * 重命名工作空间。
   * @param {string} spaceId 空间 ID
   * @param {string} newName 新名称
   * @returns {object}
   */
  rename(spaceId, newName) {
    const trimmed = String(newName || '').trim()
    if (!trimmed) throw new Error('新名称不能为空')
    return this.update(spaceId, { name: trimmed })
  }

  /**
   * 归档或取消归档工作空间（归档后只读冻结，随时可解档，Q53）。
   * @param {string} spaceId 空间 ID
   * @param {boolean} archived 是否归档
   * @returns {object}
   */
  setArchived(spaceId, archived) {
    return this.update(spaceId, { archived: Boolean(archived) })
  }

  /**
   * 克隆工作空间：复制全部白名单、指令、模型参数、环境变量，仅替换为新名称与新目录（Q54）。
   * @param {string} sourceSpaceId 源空间 ID
   * @param {object} overrides 新空间的名称和目录覆写
   * @returns {object}
   */
  clone(sourceSpaceId, overrides = {}) {
    const src = this.get(sourceSpaceId)
    if (!src) throw new Error(`源工作空间不存在: ${sourceSpaceId}`)
    const cloneInput = {
      ...structuredClone(src),
      id: undefined,
      name: overrides.name || `${src.name} (副本)`,
      primaryDir: overrides.primaryDir || src.primaryDir,
      extraDirs: overrides.extraDirs !== undefined ? overrides.extraDirs : src.extraDirs,
      ledger: overrides.ledger !== undefined ? overrides.ledger : { ...src.ledger, customMemoryRoot: null },
      archived: false,
    }
    return this.create(cloneInput)
  }

  /**
   * 删除工作空间（Q53 安全边界）：
   * - 绝对不触碰用户项目代码目录与项目台账目录；
   * - 将该空间的 spaceHome（配置/会话/插件私有数据）软删移入回收区 _trash。
   * @param {string} spaceId 空间 ID
   * @returns {{ ok: true, id: string, trashPath: string | null }}
   */
  remove(spaceId) {
    const doc = this.load()
    const existing = doc.spaces[spaceId]
    if (!existing) {
      throw new Error(`未找到工作空间: ${spaceId}`)
    }
    delete doc.spaces[spaceId]
    doc.order = doc.order.filter((id) => id !== spaceId)
    this.save(doc)

    const spaceHome = resolveSpaceHome(this.mainHome, spaceId)
    const moved = moveDirToTrash(spaceHome, this.trashDir, spaceId)
    return {
      ok: true,
      id: spaceId,
      trashPath: moved.destPath,
    }
  }

  /**
   * 检测某空间的主目录和附加目录是否仍然存在（Q63 目录丢失自愈检测）。
   * @param {string} spaceId 空间 ID
   * @returns {{ ok: boolean, missingPrimary: boolean, missingExtraDirs: string[] }}
   */
  checkDirectories(spaceId) {
    const space = this.get(spaceId)
    if (!space) throw new Error(`未找到工作空间: ${spaceId}`)
    const primaryOk = canonicalizeDirectory(space.primaryDir).ok
    const missingExtraDirs = []
    for (const dir of space.extraDirs) {
      if (!canonicalizeDirectory(dir).ok) {
        missingExtraDirs.push(dir)
      }
    }
    return {
      ok: primaryOk && missingExtraDirs.length === 0,
      missingPrimary: !primaryOk,
      missingExtraDirs,
    }
  }

  /**
   * 重新定位丢失的主目录或附加目录（Q63 自愈操作）。
   * @param {string} spaceId 空间 ID
   * @param {object} relocation
   * @param {string} [relocation.primaryDir] 新主目录
   * @param {Record<string, string>} [relocation.extraDirMap] 旧附加目录 -> 新附加目录映射
   * @returns {object}
   */
  relocateDirectories(spaceId, relocation = {}) {
    const space = this.get(spaceId)
    if (!space) throw new Error(`未找到工作空间: ${spaceId}`)
    const patch = {}
    if (relocation.primaryDir) {
      patch.primaryDir = relocation.primaryDir
    }
    if (relocation.extraDirMap && typeof relocation.extraDirMap === 'object') {
      patch.extraDirs = space.extraDirs
        .map((oldDir) => relocation.extraDirMap[oldDir] ?? oldDir)
        .filter((d) => typeof d === 'string' && d.trim().length > 0)
    }
    return this.update(spaceId, patch)
  }

  /**
   * 导出某空间的脱敏配置模板 JSON（自动剥离敏感环境变量与本机目录绑定，Q54）。
   * @param {string} spaceId 空间 ID
   * @returns {object}
   */
  exportTemplate(spaceId) {
    const space = this.get(spaceId)
    if (!space) throw new Error(`未找到工作空间: ${spaceId}`)
    const sanitizedEnv = {}
    const strippedEnvKeys = []
    for (const [k, v] of Object.entries(space.env || {})) {
      if (SECRET_ENV_KEY_RE.test(k)) {
        strippedEnvKeys.push(k)
      } else {
        sanitizedEnv[k] = v
      }
    }
    return lossless({
      schema: 'dsh-workspaces/template@v1',
      exportedAt: new Date().toISOString(),
      name: space.name,
      plugins: space.plugins,
      allowedGroups: space.allowedGroups,
      allowedSkills: space.allowedSkills,
      models: space.models,
      ledger: {
        mode: space.ledger.mode,
        protocol: space.ledger.protocol,
        autoInit: space.ledger.autoInit,
      },
      context: space.context,
      env: sanitizedEnv,
      strippedEnvKeys,
      templateRef: space.templateRef,
    })
  }

  /**
   * 导入配置模板 JSON 并保存为可复用模板，或直接基于模板创建新空间。
   * @param {object} templateJson 导入的模板对象
   * @param {object} [createOpts] 若提供 primaryDir 则直接创建空间
   * @returns {{ templateName: string, template: object, createdSpace?: object }}
   */
  importTemplate(templateJson, createOpts = null) {
    if (!templateJson || typeof templateJson !== 'object') {
      throw new Error('模板 JSON 格式无效')
    }
    const templateName = String(templateJson.name || '导入模板').trim()
    const normalizedTpl = lossless({
      schema: 'dsh-workspaces/template@v1',
      name: templateName,
      plugins: Array.isArray(templateJson.plugins) ? templateJson.plugins : [],
      allowedGroups: Array.isArray(templateJson.allowedGroups) ? templateJson.allowedGroups : [],
      allowedSkills: Array.isArray(templateJson.allowedSkills) ? templateJson.allowedSkills : [],
      models: templateJson.models && typeof templateJson.models === 'object' ? templateJson.models : {},
      ledger: templateJson.ledger && typeof templateJson.ledger === 'object' ? templateJson.ledger : {},
      context: templateJson.context && typeof templateJson.context === 'object' ? templateJson.context : {},
      env: templateJson.env && typeof templateJson.env === 'object' ? templateJson.env : {},
      templateRef: templateJson.templateRef || null,
      savedAt: new Date().toISOString(),
    })

    const doc = this.load()
    doc.templates[templateName] = normalizedTpl
    this.save(doc)

    if (createOpts && createOpts.primaryDir) {
      const createdSpace = this.create({
        ...normalizedTpl,
        name: createOpts.name || templateName,
        primaryDir: createOpts.primaryDir,
        extraDirs: createOpts.extraDirs || [],
      })
      return { templateName, template: normalizedTpl, createdSpace }
    }
    return { templateName, template: normalizedTpl }
  }

  /**
   * 列出所有用户自建的工作空间模板（完全独立于外部工具门控，默认空列表）。
   * @returns {object[]}
   */
  listTemplates() {
    const doc = this.load()
    const map = doc.templates && typeof doc.templates === 'object' ? doc.templates : {}
    return Object.entries(map).map(([name, tpl]) => ({
      ...tpl,
      name: tpl?.name || name,
    }))
  }

  /**
   * 新建或更新一个工作空间模板。
   * @param {string} templateName 模板名称
   * @param {object} tplInput 模板配置内容
   * @returns {object}
   */
  saveTemplate(templateName, tplInput = {}) {
    const cleanName = String(templateName || tplInput.name || '').trim()
    if (!cleanName) throw new Error('模板名称不能为空')
    const modelsIn = tplInput.models && typeof tplInput.models === 'object' ? tplInput.models : {}
    const normalized = lossless({
      schema: 'dsh-workspaces/template@v1',
      name: cleanName,
      description: typeof tplInput.description === 'string' ? tplInput.description.trim() : '',
      plugins: Array.isArray(tplInput.plugins) ? [...new Set(tplInput.plugins.filter(Boolean))] : [],
      allowedGroups: Array.isArray(tplInput.allowedGroups) ? [...new Set(tplInput.allowedGroups.filter(Boolean))] : [],
      allowedSkills: Array.isArray(tplInput.allowedSkills) ? [...new Set(tplInput.allowedSkills.filter(Boolean))] : [],
      models: {
        allowed: Array.isArray(modelsIn.allowed) ? [...new Set(modelsIn.allowed.filter(Boolean))] : [],
        defaultModel: typeof modelsIn.defaultModel === 'string' && modelsIn.defaultModel.trim() ? modelsIn.defaultModel.trim() : null,
        allowSubagentOtherModels: Boolean(modelsIn.allowSubagentOtherModels),
        subagentAllowedModels: Array.isArray(modelsIn.subagentAllowedModels) ? [...new Set(modelsIn.subagentAllowedModels.filter(Boolean))] : [],
      },
      ledger: tplInput.ledger && typeof tplInput.ledger === 'object' ? tplInput.ledger : { mode: 'shared-primary', protocol: 'v3', autoInit: true },
      context: tplInput.context && typeof tplInput.context === 'object' ? tplInput.context : { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} },
      env: tplInput.env && typeof tplInput.env === 'object' ? tplInput.env : {},
      savedAt: new Date().toISOString(),
    })
    const doc = this.load()
    doc.templates = doc.templates && typeof doc.templates === 'object' ? doc.templates : {}
    doc.templates[cleanName] = normalized
    this.save(doc)
    return normalized
  }

  /**
   * 删除指定名称的工作空间模板。
   * @param {string} templateName 模板名称
   * @returns {{ ok: true, deleted: boolean, name: string }}
   */
  deleteTemplate(templateName) {
    const cleanName = String(templateName || '').trim()
    if (!cleanName) throw new Error('模板名称不能为空')
    const doc = this.load()
    const existed = Boolean(doc.templates && Object.prototype.hasOwnProperty.call(doc.templates, cleanName))
    if (existed) {
      delete doc.templates[cleanName]
      this.save(doc)
    }
    return { ok: true, deleted: existed, name: cleanName }
  }

  /**
   * 获取某空间的磁盘占用摘要（仅统计 spaceHome 内部会话/插件数据/快照大小）。
   * @param {string} spaceId 空间 ID
   * @returns {{ spaceHome: string, bytes: number, files: number, truncated: boolean }}
   */
  measureSpaceDisk(spaceId) {
    const spaceHome = resolveSpaceHome(this.mainHome, spaceId)
    const stats = measureDirSize(spaceHome)
    return { spaceHome, ...stats }
  }
}
