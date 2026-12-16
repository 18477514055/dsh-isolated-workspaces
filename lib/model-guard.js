/**
 * 模型白名单 6 层全链路强约束防线（Q19 + Q46 + P0-04 实锤）。
 *
 * 前 3 层由 generator.js 在配置生成期落地（agent-default-model、subagent-model-selection-settings 等）；
 * 本模块在空间 Host 运行期落地第 4–6 层：
 * - 第 4 层：包装过滤 `ctx.llm.listModels()`，截断 `llm-deepseek-account` 远端动态拉取的非白名单模型，
 *   让前端模型下拉框永远只展示白名单内模型；
 * - 第 5 层：空间设置踢出当前会话正在使用的模型时，自动调用 `agent.model.select(defaultModel)` 回退
 *   并记录前端通知消息（下一轮立即生效）；
 * - 第 6 层：挂载 `ctx.on('llm/stream')` waterfall 兜底硬拦截，覆盖主对话、子代理（subagent）、
 *   后台上下文压缩（compaction）、标题生成（session-title）全部流式调用，100% 零逃逸！
 */

/**
 * 归一化模型标识符为 `provider/model` 形态用于白名单匹配。
 * 同时兼容仅传 bare modelId（如 `deepseek-flash`）的宽松匹配。
 * @param {string} provider
 * @param {string} model
 * @returns {string}
 */
export function formatModelKey(provider, model) {
  const p = String(provider || '').trim()
  const m = String(model || '').trim()
  if (!p) return m
  if (m.startsWith(`${p}/`)) return m
  return `${p}/${m}`
}

/**
 * 将 `provider/model` 字符串拆分为 `{ provider, model }`。
 * @param {string} fullKey
 * @returns {{ provider: string | null, model: string }}
 */
export function parseModelKey(fullKey) {
  const raw = String(fullKey || '').trim()
  const idx = raw.indexOf('/')
  if (idx <= 0) return { provider: null, model: raw }
  return { provider: raw.slice(0, idx), model: raw.slice(idx + 1) }
}

/**
 * 判断某个 `{ provider, model }` 是否命中空间模型白名单。
 * @param {string[]} allowedList 白名单列表（空数组表示未限制）
 * @param {string} provider
 * @param {string} model
 * @returns {boolean}
 */
export function isModelAllowed(allowedList, provider, model, extraAllowedProviders = null) {
  if (!Array.isArray(allowedList) || allowedList.length === 0) return true
  if (allowedList.includes('*')) return true
  const prov = String(provider || '').trim()
  if (prov && extraAllowedProviders && extraAllowedProviders.has(prov)) return true
  const full = formatModelKey(provider, model)
  const bare = String(model || '').trim()
  return allowedList.includes(full) || (bare.length > 0 && allowedList.includes(bare))
}

/**
 * 在空间 Host 上安装模型白名单运行期防线（第 4/5/6 层）。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {() => object | null} opts.getSpaceRecord 读取最新空间配置
 */
export function installModelGuard(opts) {
  const { ctx, getSpaceRecord } = opts
  const disposers = []
  const trackedAgents = new Set()
  /** 最近发生的自动回退通知（供前端展示提示条） */
  const fallbackNotices = []

  function getPolicy() {
    const rec = getSpaceRecord?.()
    const allowed = Array.isArray(rec?.models?.allowed) ? rec.models.allowed : []
    const defaultModel = typeof rec?.models?.defaultModel === 'string' && rec.models.defaultModel.trim().length > 0
      ? rec.models.defaultModel.trim()
      : (allowed[0] || null)
    const allowSubagentOtherModels = Boolean(rec?.models?.allowSubagentOtherModels)
    const subagentAllowedRaw = Array.isArray(rec?.models?.subagentAllowedModels) && rec.models.subagentAllowedModels.length > 0
      ? rec.models.subagentAllowedModels
      : allowed
    return { allowed, defaultModel, allowSubagentOtherModels, subagentAllowedRaw }
  }

  /** 将当前空间子代理允许的模型列表转为官方 AllowedModelRoute[] */
  function getEffectiveSubagentRoutes() {
    const { allowed, allowSubagentOtherModels, subagentAllowedRaw } = getPolicy()
    if (!allowSubagentOtherModels) return undefined
    const routes = []
    const seen = new Set()
    for (const raw of subagentAllowedRaw) {
      const parsed = parseModelKey(raw)
      if (!parsed.provider || !parsed.model) continue
      if (allowed.length > 0 && !isModelAllowed(allowed, parsed.provider, parsed.model)) continue
      const k = `${parsed.provider}\0${parsed.model}`
      if (seen.has(k)) continue
      seen.add(k)
      routes.push({ provider: parsed.provider, model: parsed.model })
    }
    return routes.length > 0 ? routes : undefined
  }

  function pushNotice(notice) {
    fallbackNotices.push({ ...notice, at: new Date().toISOString() })
    if (fallbackNotices.length > 20) fallbackNotices.shift()
  }

  /** 收集空间自有 Provider（含「空间设置 → 模型」新增的专属 customProviders，自动放行且不过滤） */
  function getSpaceCustomProviders() {
    const rec = getSpaceRecord?.()
    const set = new Set()
    if (Array.isArray(rec?.models?.spaceCustomProviders)) {
      for (const p of rec.models.spaceCustomProviders) {
        if (typeof p === 'string' && p.trim()) set.add(p.trim())
      }
    }
    if (Array.isArray(rec?.models?.customProviders)) {
      for (const cp of rec.models.customProviders) {
        if (cp && typeof cp.id === 'string' && cp.id.trim()) set.add(cp.id.trim())
      }
    }
    return set.size > 0 ? set : null
  }

  /** 判断某个 Provider 是否应在官方「设置 → 模型」与模型列表接口中保留可见 */
  function isProviderAllowedByPolicy(providerId) {
    const prov = String(providerId || '').trim()
    if (!prov) return false
    const { allowed } = getPolicy()
    if (!Array.isArray(allowed) || allowed.length === 0 || allowed.includes('*')) return true
    const customProvs = getSpaceCustomProviders()
    if (customProvs && customProvs.has(prov)) return true
    const hasScopedEntries = allowed.some((x) => typeof x === 'string' && x.includes('/'))
    if (!hasScopedEntries) return true
    return allowed.some((x) => typeof x === 'string' && x.startsWith(`${prov}/`))
  }

  // ── 第 4 层：过滤 ctx.llm.listModels / listProviders / listConfigurableProviders（对齐模型选择器与官方「设置 → 模型」） ──
  function wrapLlmListModels(llmSvc) {
    if (!llmSvc || typeof llmSvc.listModels !== 'function') return null
    if (llmSvc.__dshWorkspacesWrapped) return null
    const origListModels = llmSvc.listModels.bind(llmSvc)
    const origListProviders = typeof llmSvc.listProviders === 'function' ? llmSvc.listProviders.bind(llmSvc) : null
    const origListConfigurableProviders = typeof llmSvc.listConfigurableProviders === 'function'
      ? llmSvc.listConfigurableProviders.bind(llmSvc)
      : null

    // 保留未过滤原函数供本插件「空间设置 → 模型白名单」枚举全部可选模型
    llmSvc.__dshWorkspacesOrigListModels = origListModels
    if (origListProviders) llmSvc.__dshWorkspacesOrigListProviders = origListProviders

    llmSvc.listModels = async function filteredListModels(providerArg, ...rest) {
      const list = await origListModels(providerArg, ...rest)
      const { allowed } = getPolicy()
      if (!Array.isArray(list) || allowed.length === 0) return list
      const customProvs = getSpaceCustomProviders()
      return list.filter((item) => {
        const provider = item?.provider || item?.providerId || (typeof providerArg === 'string' ? providerArg : '')
        const model = item?.id || item?.model || item?.name || ''
        return isModelAllowed(allowed, provider, model, customProvs)
      })
    }

    if (origListProviders) {
      llmSvc.listProviders = function filteredListProviders(...args) {
        const res = origListProviders(...args)
        const filterArr = (arr) => (Array.isArray(arr)
          ? arr.filter((p) => isProviderAllowedByPolicy(typeof p === 'string' ? p : (p?.id || p?.provider)))
          : arr)
        return res && typeof res.then === 'function' ? res.then(filterArr) : filterArr(res)
      }
    }

    if (origListConfigurableProviders) {
      llmSvc.listConfigurableProviders = function filteredListConfigurableProviders(...args) {
        const res = origListConfigurableProviders(...args)
        const filterArr = (arr) => (Array.isArray(arr)
          ? arr.filter((p) => isProviderAllowedByPolicy(typeof p === 'string' ? p : (p?.provider || p?.id)))
          : arr)
        return res && typeof res.then === 'function' ? res.then(filterArr) : filterArr(res)
      }
    }

    llmSvc.__dshWorkspacesWrapped = true
    return () => {
      try {
        llmSvc.listModels = origListModels
        if (origListProviders) llmSvc.listProviders = origListProviders
        if (origListConfigurableProviders) llmSvc.listConfigurableProviders = origListConfigurableProviders
        delete llmSvc.__dshWorkspacesOrigListModels
        delete llmSvc.__dshWorkspacesOrigListProviders
        delete llmSvc.__dshWorkspacesWrapped
      } catch {}
    }
  }

  // ── 第 4.5 层：热同步 ctx.subagentModelSelection（允许主模型调用子代理时选用空间白名单内模型） ──
  function wrapSubagentModelSelection(subSelSvc) {
    if (!subSelSvc || typeof subSelSvc.allowedRoutes !== 'function') return null
    if (subSelSvc.__dshWorkspacesWrapped) return null
    const origAllowedRoutes = subSelSvc.allowedRoutes.bind(subSelSvc)
    subSelSvc.allowedRoutes = function spaceAllowedRoutes() {
      const { allowed, allowSubagentOtherModels } = getPolicy()
      if (!allowSubagentOtherModels) return undefined
      const routes = getEffectiveSubagentRoutes()
      if (routes && routes.length > 0) return routes
      // 若空间白名单为空但用户勾选了允许子代理选模，则放行原有配置
      if (allowed.length === 0) return origAllowedRoutes()
      return undefined
    }
    subSelSvc.__dshWorkspacesWrapped = true
    return () => {
      try {
        subSelSvc.allowedRoutes = origAllowedRoutes
        delete subSelSvc.__dshWorkspacesWrapped
      } catch {}
    }
  }

  const existingSubSel = ctx?.get?.('subagentModelSelection')
  if (existingSubSel) {
    const offSub = wrapSubagentModelSelection(existingSubSel)
    if (offSub) disposers.push(offSub)
  } else if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['subagentModelSelection'], (scoped) => {
        const offSub = wrapSubagentModelSelection(scoped.subagentModelSelection)
        if (offSub) disposers.push(offSub)
      })
    } catch {}
  }

  const existingLlm = ctx?.get?.('llm')
  if (existingLlm) {
    const offWrap = wrapLlmListModels(existingLlm)
    if (offWrap) disposers.push(offWrap)
  } else if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['llm'], (scoped) => {
        const offWrap = wrapLlmListModels(scoped.llm)
        if (offWrap) disposers.push(offWrap)
      })
    } catch {
      // 忽略
    }
  }

  // ── 第 5 层：监控会话模型，配置踢出当前模型时自动回退空间默认模型 ──
  function enforceAgentModel(agent) {
    const { allowed, defaultModel } = getPolicy()
    if (allowed.length === 0 || !defaultModel) return false
    const current = agent?.model?.current || agent?.model?.get?.()
    if (!current) return false
    const curProvider = current.provider || current.providerId || ''
    const curModel = current.model || current.id || ''
    if (!curModel || isModelAllowed(allowed, curProvider, curModel, getSpaceCustomProviders())) return false

    const parsedFallback = parseModelKey(defaultModel)
    if (typeof agent?.model?.select === 'function') {
      try {
        agent.model.select(
          parsedFallback.provider
            ? { provider: parsedFallback.provider, model: parsedFallback.model }
            : defaultModel,
        )
        pushNotice({
          type: 'model-fallback',
          sessionId: String(agent?.session?.header?.id || ''),
          from: formatModelKey(curProvider, curModel),
          to: defaultModel,
          message: `当前模型 "${formatModelKey(curProvider, curModel)}" 已移出工作空间白名单，已自动切换回默认模型 "${defaultModel}"。`,
        })
        return true
      } catch (err) {
        ctx?.logger?.warn?.('[dsh-workspaces/model-guard] 自动切换回退模型失败: %s', err?.message || err)
      }
    }
    return false
  }

  function enforceAllAgents() {
    let count = 0
    for (const agent of trackedAgents) {
      if (enforceAgentModel(agent)) count++
    }
    return count
  }

  // ── 第 6 层：ctx.on('llm/stream') waterfall 兜底硬拦截（100% 覆盖主对话/子代理/压缩/标题） ──
  if (typeof ctx?.on === 'function') {
    const offCreated = ctx.on('agent/created', (agent) => {
      trackedAgents.add(agent)
      enforceAgentModel(agent)
    })
    if (typeof offCreated === 'function') disposers.push(offCreated)

    const offDisposed = ctx.on('agent/disposed', (agent) => {
      trackedAgents.delete(agent)
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)

    const offWsChanged = ctx.on('workspace/changed', () => {
      enforceAllAgents()
    })
    if (typeof offWsChanged === 'function') disposers.push(offWsChanged)

    const offLlmStream = ctx.on('llm/stream', (request, next) => {
      const { allowed, defaultModel } = getPolicy()
      if (allowed.length === 0 || !request || typeof request !== 'object') {
        return typeof next === 'function' ? next(request) : request
      }

      const reqProvider = request.provider || request.model?.provider || ''
      const reqModel = typeof request.model === 'string' ? request.model : (request.model?.id || request.model?.model || '')
      if (isModelAllowed(allowed, reqProvider, reqModel, getSpaceCustomProviders())) {
        return typeof next === 'function' ? next(request) : request
      }

      // 命中越权模型：原地更新 request（兼容 Cordis waterfall 闭包读取同一 options）并传给 next
      if (defaultModel) {
        const fb = parseModelKey(defaultModel)
        if (fb.provider) request.provider = fb.provider
        if (typeof request.model === 'object' && request.model !== null) {
          if (fb.provider) request.model.provider = fb.provider
          request.model.id = fb.model
          request.model.model = fb.model
        } else {
          request.model = fb.model
        }
        pushNotice({
          type: 'llm-stream-rewrite',
          purpose: request.purpose || 'chat',
          from: formatModelKey(reqProvider, reqModel),
          to: defaultModel,
          message: `拦截到非白名单模型请求 "${formatModelKey(reqProvider, reqModel)}"（用途: ${request.purpose || 'chat'}），已强制回退至空间默认模型 "${defaultModel}"。`,
        })
        return typeof next === 'function' ? next(request) : request
      }

      throw new Error(
        `模型越权拦截：工作空间不允许调用模型 "${formatModelKey(reqProvider, reqModel)}"，且未配置回退默认模型。`,
      )
    })
    if (typeof offLlmStream === 'function') disposers.push(offLlmStream)
  }

  function dispose() {
    for (const off of disposers.reverse()) {
      try { off() } catch {}
    }
    trackedAgents.clear()
  }

  return {
    enforceAgentModel,
    enforceAllAgents,
    getFallbackNotices: () => [...fallbackNotices],
    clearNotices: () => { fallbackNotices.length = 0 },
    dispose,
  }
}
