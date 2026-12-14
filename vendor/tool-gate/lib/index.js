/**
 * dsh-int-tool-visibility-gate —— 宿主半边（Node 侧）
 * ============================================================================
 *
 * 作用：在内核为下一步解析工具前，将会话设置同步到 agent 的工具作用域。
 * 装配钩子负责按需目录、诊断以及旧内核的工具表过滤。
 *
 * 三条硬约束（本机实测踩出来的，改代码前先读）：
 *
 *  ① **绝不 import 任何 `@deepseek-ai/*` 包。**
 *     第三方插件用 Junction / link 装进 profile，ESM 解析走 realpath，
 *     跨盘符会失败。服务一律靠注入拿。
 *
 *  ② **`export const inject` 只能写确实存在的服务。**
 *     写一个不存在的服务 ⇒ 该条目永远 pending ⇒ 整个 profile 起不来。
 *     本插件只用 `tools` / `systemPrompt` / `webServer` 三个（均已实测存在）。
 *     ★ `agents` **故意不写进 inject**：restrict 需要 agent.ctx 才拿得到，
 *       但那只是"能拿到就更好"的增强路径 —— 用 `ctx.get('agents')` 惰性取，
 *       拿不到就降级成旧路径。写进 inject 会让没有该服务的部署整个装不上。
 *
 *  ③ **`apply()` 里任何一句都不许抛。**
 *     抛出去会拖垮整个 profile。每个注册动作各自 try/catch，失败记账。
 *
 * 新内核的 scoped restrict 限制模型可见表和该 scope 的执行表；不改变全局注册、
 * 宿主审批或连接器权限。旧内核的装配回退只过滤模型可见表。
 */

export const name = 'dsh-int-tool-visibility-gate'

/** 只写确实存在的服务。 */
export const inject = ['tools', 'systemPrompt', 'webServer']

import path from 'node:path'
import {
  UNGROUPED_ID,
  applyGate,
  buildLazyCatalog,
  estimateTokens,
  groupSchemas,
  resolveToolModes,
} from './grouping.js'
import { NEW_SESSION_PREVIEW, StateStore, normalizeSessionId } from './store.js'

/**
 * ★ 懒加载的元工具名（对齐 Alkaid 的 `describe_tool`）。
 * 单一真源：宿主注册、目录文案、客户端提示都引用这个常量。
 */
const DESCRIBE_TOOL_NAME = 'describe_tool'

/** 「工具目录」段在 system prompt 里的段名（固定 ⇒ 缓存前缀稳定）。 */
const LAZY_CATALOG_SECTION = 'tool-gate:lazy-catalog'

/**
 * 解析数据目录。优先级：内核 dshHomePath → 内核 profileContext.home →
 * config.dataDir（仅排障覆盖）→ 当前目录兜底。
 *
 * ★ 为什么不能用 `process.env.DSH_HOME`：内核进程里没有这个变量
 *   （它只由 dsh-shell-env 注入给模型的 shell 子进程）。
 *
 * ★ 为什么内核优先、config 在后（2026-10-18 独立验收 P1 修正）：
 *   原实现把 config.dataDir 放在最前，等于「配置一写错就静默写到别处」。
 *   本机 liblibai / modelscope 两个插件的顺序都是内核优先，这里对齐。
 *
 * ★ 首选 `ctx.get('dshHomePath')`：内核在 `ctx.plugin(Loader)` **之前**
 *   于根上下文 `ctx.provide("dshHomePath", dshHomePath)`
 *   （_证据-内核源码/app-boot.js:4526），比任何插件服务都稳。
 *   它是 `join(resolveDshHome(), ...segments)`（dsh-home-paths:132）。
 */
function resolveDataDir(ctx, config) {
  // ① 最硬的正道：内核直接提供的家路径函数
  try {
    const dshHomePath = ctx.get('dshHomePath')
    if (typeof dshHomePath === 'function') {
      const dir = dshHomePath('plugin-data', name)
      if (typeof dir === 'string' && dir !== '') {
        return { dir, source: 'dshHomePath' }
      }
    }
  } catch {
    /* 拿不到就往下走 */
  }

  // ② 次选：profileContext.home（本机 liblibai 在用，实测可用）
  let kernelHome = ''
  try {
    const pc = ctx.get('profileContext')
    if (pc && pc.home) kernelHome = String(pc.home)
  } catch {
    /* 拿不到就往下走 */
  }
  if (kernelHome) {
    return { dir: path.join(kernelHome, 'plugin-data', name), source: 'profileContext' }
  }

  // ③ 显式配置：只作排障覆盖，排在两个内核来源之后
  const explicit = typeof config?.dataDir === 'string' ? config.dataDir.trim() : ''
  if (explicit) return { dir: explicit, source: 'config-override' }

  return { dir: path.join(process.cwd(), `.${name}-data`), source: 'fallback' }
}

/**
 * 从 assemble 的 context 里取出 session id。
 *
 * 证据：dsh-agent 的 assembleContextFor() 返回 `{ agent, scope: agent }`，
 * 即 scope 就是 agent 对象本身，其 `id` 即 session id。
 * （_证据-内核源码/dsh-agent.index.js:291-297）
 */
function sessionIdOf(context) {
  const agent = context?.agent ?? context?.scope
  if (agent === undefined || agent === null) return null
  const id = agent.id
  return typeof id === 'string' && id !== '' ? id : null
}

/**
 * @param {object} ctx - cordis 上下文（宿主半边）
 * @param {object} [config]
 */
// Cordis constructs callbacks with a prototype; a non-constructor keeps the returned cleanup.
export const apply = (ctx, config) => {
  const cfg = config ?? {}

  /** 注册过程中的失败必须记下来，不许静默吞。 */
  const failures = []
  /** 卸载器，逆序跑。 */
  const disposers = []
  let stopping = false

  function attempt(label, fn) {
    try {
      const off = fn()
      if (typeof off === 'function') disposers.push(off)
      return true
    } catch (err) {
      failures.push({ label, message: err && err.message ? err.message : String(err) })
      try {
        ctx.logger?.warn?.(`[${name}] ${label} 失败：${err && err.message ? err.message : err}`)
      } catch {
        /* 日志失败也不能外抛 */
      }
      return false
    }
  }

  const paths = resolveDataDir(ctx, cfg)
  const store = new StateStore(paths.dir)

  /** 门控总开关。关闭时完全不干预。 */
  const enabled = cfg.enabled !== false
  /** 新出现的组是否默认可见。 */
  const defaultVisible = cfg.defaultVisible !== false
  /** 是否按"常切换的组排到末尾"重排。 */
  const reorderForCache = cfg.reorderForCache === true

  /** ★ 诊断探针：只在内存里留最近 40 条，通过 /debug 读。定位完就删。 */
  const probes = []
  function probe(tag, data) {
    try {
      probes.push({ at: Date.now(), tag, ...data })
      if (probes.length > 40) probes.shift()
    } catch {
      /* ignore */
    }
  }

  /** 每个 session 最近一次装配的统计，供 /stats 与切换代价提示用。 */
  const lastAssembly = new Map()

  /** ★ restrict 路径的对外接口，由 installRestrictPath() 填。 */
  let restrictApi = null
  /** 工具名 → 最后使用时间戳。供 UI 排序"久未用的组"。 */
  const lastUse = new Map()

  // 展示层快照与门控输入分离：面板可在注册表暂不可读时沿用上次全局视图，
  // 实际门控始终只依据当前 agent 的 restrictableNames。
  let lastGlobalSchemas = []
  const lastMountedBySession = new Map()

  /**
   * ★★ 每个 session **本轮已解锁**（由 describe_tool 按需加载）的工具名。
   *
   * 三态里的 `lazy` 工具默认不进 tools（被 restrict deny），模型看不到完整定义。
   * 模型调用 `describe_tool` 查它之后，把名字放进来 ⇒ 下一次装 restrict 时跳过它
   * ⇒ 它真的回到 tools 数组里（因为 DSH 里"不可见"必然"不可执行"，必须真放回去）。
   *
   * ★ 只放内存，不落盘：解锁是"这个任务里我要用它"，重启后模型重新发现即可。
   *   落盘反而会让 state.json 越长越乱，且语义不清晰（谁什么时候解锁的？）。
   */
  const loadedBySession = new Map()

  /** 取某个 session 已解锁的工具名集合。 */
  function loadedOf(sessionId) {
    const norm = normalizeSessionId(sessionId)
    if (norm === null) return new Set()
    return loadedBySession.get(norm) ?? new Set()
  }

  function globalSchemasForUI() {
    const live = snapshotSchemas(undefined)
    if (live.length > 0) lastGlobalSchemas = live
    return live.length > 0 ? live : lastGlobalSchemas
  }

  function allGroupIds() {
    const ids = groupSchemas(globalSchemasForUI(), store.catalog).groups.map((g) => g.id)
    store.setAllGroupIds(ids)
    return ids
  }

  function resolveModes(grouped, sessionId) {
    return resolveToolModes(grouped, {
      hiddenGroups: store.hiddenGroupsOf(sessionId, grouped.groups.map((g) => g.id)),
      hiddenTools: store.hiddenToolsOf(sessionId),
      lazyGroups: store.lazyGroupsOf(sessionId),
      lazyTools: store.lazyToolsOf(sessionId),
    })
  }

  function denyOf(modes, sessionId) {
    const loaded = loadedOf(sessionId)
    return new Set([...modes.disabled, ...[...modes.lazy].filter((n) => !loaded.has(n))])
  }

  /**
   * 取当前完整工具 schema 列表（全局视图）。
   *
   * ★★ 2026-11-05 真机事故 #3：**一个坏工具就会拖垮整张表**。
   *
   *   `ctx.tools.schemas(undefined)` 内部对每个工具调 `projectToolSchema`，
   *   而它遇到 `parameters === undefined` 就 **throw**：
   *     `tool "xxx" parameters must be lossless JSON before schema projection`
   *   （证据：dsh-tools:366-372；已用 tools/verify-schemas-throw.mjs 复现）
   *
   *   原先这里 catch 成 `[]`，于是：
   *     · 门控**已经生效**（restrict 走的是 view()，不受影响）
   *     · 但面板**整个是空的**（列表读的就是这个函数）
   *   ⇒ 用户看到"0 个工具 · 全部可见"，完全没法调整 —— 就是这个 bug。
   *
   *   ★ 为什么不能用 view() 完全替代：`view().visible` 给的是 definition，
   *     里面有 `call` / `output` 等执行回调，直接塞进响应既巨大又不安全。
   *     所以策略是：**逐个投影，坏的跳过，好的照收**。
   */
  /**
   * 面板用的工具定义缓存（name → {name, description, parameters}）。
   *
   * ★★ 为什么必须有：0.3.0 的 `getAll(scope)` 只返回**过滤后**的条目 ——
   *   我们自己的 deny 也在里面。若面板直接读可见集，被关掉的工具就永远
   *   从面板消失、勾不回来（2026-11-05 事故 #3 的同一类问题）。
   *   ⇒ 每次装/换过滤器**之前**先读一次当前可见集并合并进来，
   *     于是每个工具至少被完整读进缓存一次，之后一直可列。
   */
  const defCache = new Map()

  const PROJECT_EMPTY = Object.freeze({ type: 'object', properties: {} })

  /**
   * 把一条工具定义投影成面板要的最小字段。
   * ★ parameters 缺失的自愈成空 schema —— 单个坏工具不能拖垮整张表。
   */
  function projectDefinition(definition, fallbackName) {
    const name = typeof definition?.name === 'string' ? definition.name : fallbackName
    if (typeof name !== 'string' || name === '') return null
    const parameters = definition?.parameters
    return {
      name,
      description: typeof definition?.description === 'string' ? definition.description : '',
      parameters: parameters === undefined || parameters === null ? PROJECT_EMPTY : parameters,
    }
  }

  function rememberDefinitions(list) {
    for (const definition of Array.isArray(list) ? list : []) {
      const projected = projectDefinition(definition)
      if (projected !== null) defCache.set(projected.name, projected)
    }
  }

  /**
   * 读某个 scope 当前**可见**的定义（已被所有 restrict 过滤）。
   * 兼容两代内核：0.3.0 的 `getAll()`，0.2.x 的 `view()`。
   */
  function visibleDefinitions(scope) {
    try {
      if (typeof ctx.tools.getAll === 'function') {
        const all = ctx.tools.getAll(scope)
        if (Array.isArray(all)) return all
      }
    } catch (err) {
      probe('getAll-throw', { msg: String(err && err.message ? err.message : err).slice(0, 120) })
    }
    try {
      const visible = ctx.tools.view?.(scope)?.visible
      if (visible && typeof visible.keys === 'function') {
        const out = []
        for (const [name, definition] of visible) out.push({ ...definition, name })
        return out
      }
    } catch {
      /* 旧内核的 view 也不可用就返回空 */
    }
    return []
  }

  /**
   * 面板用的**全集**快照（不受我们自己的 deny 影响）。
   * 顺序：缓存 + 当前可见 + 当前注册表认得的名字。
   */
  function snapshotSchemas(scope) {
    rememberDefinitions(visibleDefinitions(scope))
    rememberDefinitions(snapshotSchemasLegacy(scope))
    const out = new Map(defCache)
    return [...out.values()]
  }

  /** 0.2.x 的 `schemas()` 路径（新内核上不存在，仅作兼容）。 */
  function snapshotSchemasLegacy(scope) {
    try {
      if (typeof ctx.tools.schemas !== 'function') return []
      const all = ctx.tools.schemas(scope)
      return Array.isArray(all) ? all : []
    } catch {
      return []
    }
  }

  function sessionSchemasOf(sessionId) {
    const norm = normalizeSessionId(sessionId)
    try {
      const agent = norm === null ? undefined : restrictApi?.findAgent(norm)
      const known = restrictApi?.knownNames(agent)
      if (known !== null) return known
    } catch {
      // 作用域可能在查询与读取之间关闭，保留上一次的记录即可。
    }
    return lastMountedBySession.get(norm ?? '__global__') ?? null
  }

  // ── ① 核心：工具门控 ─────────────────────────────────────────────────────
  // ★★ 2026-11-05 内核升级（0.2.0-rc.2 → 0.2.2-rc.1）后，这里**必须换路径**。
  //
  //   旧实现只挂 `system-prompt/assemble` 钩子改返回值里的 `assembly.tools`。
  //   新内核把工具声明改成了 **provider-owned**：
  //
  //     OLD dsh-system-prompt:395  tools: orderTools(...)   ← 在 assembly 对象里
  //     NEW dsh-system-prompt:395  const tools = orderTools(...)  ← 挪进局部变量
  //     NEW dsh-system-prompt:402  return { ...transformed, tools }  ← 把钩子的改动盖掉
  //
  //   ⇒ 钩子仍然会被调用（客户端界面上一切正常），但返回值里的 `tools` 被丢弃。
  //     真机证据：旧内核 seq 5943 下发 258 个工具（6 组关闭生效）；
  //              新内核 seq 6200/6239 下发 662 个（6 组全回来了）。
  //
  //   决定性的实验（`node tools/verify-restrict.mjs`，12 项全过）：
  //     ⑥ 确认旧路径「钩子返回 tools:[] 之后装配结果不变」⇒ 已失效
  //     ③⑤ 确认 `agentCtx.tools.restrict({deny})` 能让装配结果真的变少
  //
  //   ⇒ 主路径改成 **`tools.restrict()`**（内核官方机制，子代理也用这个），
  //     旧钩子保留为**旧内核兼容 + 统计来源**，两条路并存不冲突。
  //
  // ★ 为什么 restrict 比改 assembly 更强：它作用在 `tools.view(scope)` 上，
  //   是内核自己算出来的可见集，装配、执行、提示词全都吃同一份 ——
  //   不像以前那样只是"提示层减法"（DECISIONS.md D3 那条语义要更新）。
  if (enabled) {
    installRestrictPath()
    installDescribeTool()
    installAssemblePath()
  }

  /**
   * ★★ 注册 `describe_tool` —— 懒加载的「加载」入口（2026-11-22）。
   *
   * 对齐 Alkaid 的 `describe_tool`（调研报告 §5.2），但有一处**平台差异必须偏离**：
   *
   *   Alkaid：`执行放行集 = resident ∪ lazy`，所以 describe 只返回定义、
   *           **工具表整轮冻结不动**，模型下一步照定义调用即可。
   *   DSH   ：`executable()` 只看 `toolSet.view(scope)`，restrict 作用在同一处
   *           ⇒ **不可见必然不可执行**（已用 tools/verify-lazy-exec.mjs 实证）。
   *
   *   ⇒ DSH 侧的 describe 必须**真的解锁**：把名字记进 `loadedBySession`，
   *     然后重装 restrict。因为 `agent-loop:673` 每个 step 都重新 `resolve()`，
   *     所以**同一个 turn 的下一步**就能看到并调用它 —— 不用等下一轮对话。
   *
   * ★ 目录不放它的 description 里（Alkaid 放那里是因为它动态注入），
   *   DSH 侧注册是持久的、description 改不了；目录改走 `system-prompt` section，
   *   每轮现算，永远准确。
   */
  function installDescribeTool() {
    return attempt('注册 describe_tool', () => {
      /** 对齐内核的 jsonOutput helper（照抄 dsh-tool-agent-team 的实现）。 */
      const jsonOutput = (schema) => ({
        schema,
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      })

      return ctx.tools.register({
        name: DESCRIBE_TOOL_NAME,
        description:
          '查看「按需」工具的完整参数定义并把它加载到当前工具表。' +
          '按需工具的名字与一句话说明列在系统提示词的「工具目录」段里。' +
          '传 name（单个）或 names（批量）。加载后**下一步**即可直接调用它。',
        // ★★ 必须是**标准 JSON Schema**，不能用 `defineTool` 那种简写 spec。
        //   `ctx.tools.register()` 直接把它投影给模型（projectToolSchema 只取
        //   name/description/parameters），不像 defineTool 会先过
        //   `parameterSchemaSpecToJsonSchema` 转换。
        //   ⇒ 写成 `{ name: {type:'string'} }` 能注册成功，但模型看到的是一个
        //     没有 type/properties 的畸形 schema，参数校验也会失效。
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '要查看的工具名' },
            names: { type: 'array', items: { type: 'string' }, description: '批量查看多个工具名' },
          },
          required: [],
          additionalProperties: false,
        },
        output: jsonOutput({ type: 'object', additionalProperties: true }),
        execute: async (args, exec) => {
          // ★ 拿 sessionId：exec.agent 就是发起这次调用的 agent
          const sessionId = exec?.agent?.id ?? null
          const norm = normalizeSessionId(sessionId)

          const asked = []
          if (typeof args?.name === 'string' && args.name !== '') asked.push(args.name)
          if (Array.isArray(args?.names)) for (const n of args.names) if (typeof n === 'string' && n !== '') asked.push(n)
          const wanted = [...new Set(asked)]

          if (wanted.length === 0) {
            return { ok: false, error: '需要 name 或 names', hint: '目录在系统提示词的「工具目录」段' }
          }

          const agent = exec?.agent
          // ★ 定义来自占位缓存：按需工具此刻正被 deny，`getAll` 里读不到它，
          //   但它的完整 schema 早就在装过滤器之前被抓进 defCache 了。
          const live = snapshotSchemas(agent)
          const known = restrictApi?.knownNames(agent) ?? new Set(live.map((s) => s.name))
          const byName = new Map(live.map((s) => [s.name, s]))
          const modes = resolveModes(groupSchemas([...byName.values()], store.catalog), norm)
          const found = []
          const missing = []
          for (const n of wanted) {
            const s = byName.get(n)
            if (!s || !modes.lazy.has(n)) missing.push(n)
            else found.push({ name: s.name, description: s.description, parameters: s.parameters })
          }

          if (norm !== null && found.length > 0) {
            const previous = loadedOf(norm)
            loadedBySession.set(norm, new Set([...previous, ...found.map((f) => f.name)]))
            const r = restrictApi.syncAgent(agent)
            if (!r.ok) {
              loadedBySession.set(norm, previous)
              return { ok: false, loaded: [], error: '加载未生效，可稍后重试。' }
            }
            // Other host scopes may still deny a tool; never report it as loaded.
            const stillVisible = restrictApi?.visibleDefinitions?.(agent) ?? []
            const visibleSet = new Set(stillVisible.map((d) => d.name))
            if (stillVisible.length > 0) {
              for (let i = found.length - 1; i >= 0; i -= 1) {
                if (!visibleSet.has(found[i].name)) {
                  const [{ name }] = found.splice(i, 1)
                  missing.push(name)
                  loadedBySession.get(norm).delete(name)
                }
              }
            }
            probe('describe-unlock', { sessionId: norm, unlocked: found.map((f) => f.name) })
          }

          return {
            ok: found.length > 0,
            loaded: found.map((f) => f.name),
            ...(missing.length > 0 ? { notFound: missing } : {}),
            note:
              found.length > 0
                ? '已加载，下一步即可直接调用（按上面 parameters 传参）。'
                : '这些名字不在当前工具表里，检查拼写或看系统提示词的「工具目录」段。',
            tools: found,
          }
        },
      })
    })
  }

  // The deny mask belongs to the actual scope object, not just its durable session ID.
  function installRestrictPath() {
    const installed = new Map()
    const tracked = new Map()
    const lastRegistry = new WeakMap()
    let changing = 0

    function agentsService() {
      try { return ctx.get('agents') ?? ctx.agents } catch { return undefined }
    }

    function findAgent(norm) {
      const service = agentsService()
      return service?.get?.(norm) ?? service?.get?.(`session-${norm}`) ?? tracked.get(norm)
    }

    /**
     * 当前 scope **能被 restrict 点名**的名字。
     * 0.3.0：`names(scope).restrictable`；0.2.x：`view(scope).restrictableNames`。
     * ★ 新内核的 deny 接受任何名字（只有 allow 校验），所以这个集合主要用于
     *   给面板/统计一个"真实存在"的口径，不再承担"防整条过滤器抛错"的职责。
     */
    function restrictableNames(agent) {
      const set = new Set()
      if (!agent?.ctx?.tools) return set
      try {
        const names = agent.ctx.tools.names?.(agent)
        if (names?.restrictable && typeof names.restrictable.has === 'function') {
          for (const name of names.restrictable) set.add(name)
          return set
        }
      } catch {
        /* 落回旧接口 */
      }
      try {
        const known = agent.ctx.tools.view?.(agent)?.restrictableNames
        if (known && typeof known.has === 'function') for (const name of known) set.add(name)
      } catch {
        /* ignore */
      }
      return set
    }

    /** 为本会话挂载/可挂载的名字（known ⊇ restrictable，含 scope 自己注册的）。 */
    function knownNames(agent) {
      if (!agent?.ctx?.tools) return null
      try {
        const names = agent.ctx.tools.names?.(agent)
        if (names?.known && typeof names.known.has === 'function') return new Set(names.known)
      } catch {
        /* 落回旧接口 */
      }
      try {
        const known = agent.ctx.tools.view?.(agent)?.knownNames
        if (known && typeof known.has === 'function') return new Set(known)
      } catch {
        /* ignore */
      }
      return null
    }

    /** 这个 scope 现在真正看得见几个工具（受限后）。 */
    function visibleNames(agent) {
      try {
        const visible = agent?.ctx?.tools?.visible?.(agent)
        if (visible && typeof visible.size === 'number') return visible.size
      } catch {
        /* ignore */
      }
      try {
        const visible = agent?.ctx?.tools?.view?.(agent)?.visible
        if (visible && typeof visible.size === 'number') return visible.size
      } catch {
        /* ignore */
      }
      return null
    }

    function release(agent) {
      const rec = installed.get(agent)
      if (!rec) return
      installed.delete(agent)
      changing += 1
      try { rec.dispose() } finally { changing -= 1 }
    }

    function syncAgent(agent, registrationOnly = false) {
      if (stopping) return { ok: false, reason: 'plugin-unloading' }
      if (!agent?.ctx?.tools?.restrict) return { ok: false, reason: agent ? 'no-agent-ctx' : 'agent-not-live' }
      const norm = normalizeSessionId(agent.id)
      if (norm === null) return { ok: false, reason: 'no-session' }
      try {
        // 先读一次当前可见集并进缓存 —— 必须在装新过滤器**之前**，
        // 否则我们自己的 deny 会把被关掉的工具从面板里永久抹掉。
        rememberDefinitions(visibleDefinitions(agent))
        const known = knownNames(agent)
        if (known === null) return { ok: false, reason: 'no-tool-registry' }
        const names = [...known]
        const registryKey = names.slice().sort().join('\u0000')
        if (registrationOnly && lastRegistry.get(agent) === registryKey) return { ok: true, reason: 'same-registry' }
        const grouped = groupSchemas(names.map((name) => ({ name })), store.catalog)
        let deny = new Set(denyOf(resolveModes(grouped, norm), norm))
        // 0.2.x 的 restrict 遇到不认识的名字会**整条抛掉**（等于没关任何东西），
        // 0.3.0 起 deny 接受任何名字（只有 allow 校验）⇒ 不再需要预筛。
        if (typeof agent.ctx.tools.names !== 'function') {
          const restrictable = restrictableNames(agent)
          deny = new Set([...deny].filter((n) => restrictable.has(n)))
        }
        const prev = installed.get(agent)
        // Retain rules for disconnected tools so reconnecting a denied name does not
        // require rewriting its scope. Unknown names are never passed to restrict().
        if (prev && [...deny].every((n) => prev.deny.has(n)) &&
            [...prev.deny].every((n) => !known.has(n) || deny.has(n))) {
          lastRegistry.set(agent, registryKey)
          return { ok: true, reason: 'unchanged', count: deny.size }
        }
        if (deny.size === 0) {
          release(agent)
          lastRegistry.set(agent, registryKey)
          return { ok: true, reason: 'nothing-to-hide', count: 0 }
        }
        changing += 1
        try {
          // Intersection makes it possible to install the replacement first. A failed
          // install leaves the previous filter intact and never opens an unfiltered gap.
          const dispose = agent.ctx.tools.restrict({ deny: [...deny].sort() })
          installed.set(agent, { dispose, deny, at: Date.now() })
          prev?.dispose()
        } finally { changing -= 1 }
        lastRegistry.set(agent, registryKey)
        return { ok: true, reason: 'restricted', count: deny.size }
      } catch (err) {
        lastRegistry.delete(agent)
        probe('restrict-error', { sessionId: norm, error: String(err?.message ?? err) })
        return { ok: false, reason: String(err?.message ?? err) }
      }
    }

    function syncAll(registrationOnly = false) {
      const active = new Set([...tracked.values(), ...(agentsService()?.list?.() ?? [])])
      for (const agent of active) syncAgent(agent, registrationOnly)
    }

    function sync(sessionId) {
      const norm = normalizeSessionId(sessionId)
      if (norm === null) { syncAll(); return { ok: true, reason: 'inherited-settings-refreshed' } }
      return syncAgent(findAgent(norm))
    }

    attempt('注册会话创建门控', () => ctx.on('agent/created', ({ agent }) => {
      const norm = normalizeSessionId(agent?.id)
      if (norm === null) return
      const previous = tracked.get(norm)
      if (previous && previous !== agent) release(previous)
      tracked.set(norm, agent)
      const result = syncAgent(agent)
      probe('agent/created', { sessionId: norm, ...result })
    }))
    attempt('清理会话门控', () => ctx.on('agent/disposed', ({ agent }) => {
      release(agent)
      const norm = normalizeSessionId(agent?.id)
      if (tracked.get(norm) === agent) tracked.delete(norm)
      const replacement = tracked.get(norm)
      if (!replacement) lastMountedBySession.delete(norm)
    }))
    attempt('监听工具注册变更', () => ctx.on('tools/change', () => {
      // Cordis emits this during registration and also during restrict()/dispose().
      // React synchronously to registration, but never recurse into our own changes.
      if (!stopping && changing === 0) syncAll(true)
    }))
    // Covers plugin enable/reload after an agent is already active.
    attempt('同步现有会话门控', () => syncAll())
    disposers.push(() => {
      for (const agent of installed.keys()) release(agent)
      tracked.clear()
    })
    restrictApi = {
      sync, syncAgent, syncAll, restrictableNames, knownNames, visibleNames, findAgent,
      visibleDefinitions,
      detail: () => [...installed.entries()].map(([a, r]) => ({ sessionId: normalizeSessionId(a.id), count: r.deny.size, at: r.at })),
    }
  }

  // Current kernels own assembly.tools. The waterfall owns only the lazy catalog
  // and diagnostics; an older kernel can still filter its actual incoming tools.
  function installAssemblePath() {
    return attempt('注册装配拦截', () => ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const out = await next()
      try {
        const sessionId = sessionIdOf(context)
        const mapKey = normalizeSessionId(sessionId) ?? '__global__'
        const subject = context?.agent ?? context?.scope
        const agent = subject?.ctx ? subject : restrictApi.findAgent(mapKey)
        // Primary sync is pre-resolve. This doubles as a diagnostic fallback if
        // a host binds an agent without announcing it through its registry.
        if (agent) restrictApi.syncAgent(agent, true)
        const oldTools = Array.isArray(out?.tools) ? out.tools : null
        const live = snapshotSchemas(agent ?? undefined)
        if (live.length > 0) lastGlobalSchemas = live
        const mounted = agent ? restrictApi.knownNames(agent) : null
        // 没有 agent 作用域时（旧内核 / 测试桩）退到装配结果里的名字，
        // 这样面板仍能显示"本会话挂载了什么"。
        const mountedOrOld = mounted ?? (oldTools ? new Set(oldTools.map((s) => s.name)) : null)
        if (mountedOrOld) lastMountedBySession.set(mapKey, mountedOrOld)
        const candidates = live.length > 0 ? live : (oldTools ?? [])
        const byName = new Map(candidates.map((s) => [s.name, s]))
        // A failed schema projection must not blank a policy-derived lazy catalog.
        const schemas = mountedOrOld
          ? [...mountedOrOld].map((n) => byName.get(n) ?? { name: n })
          : candidates
        const grouped = groupSchemas(schemas, store.catalog)
        const groupIds = grouped.groups.map((g) => g.id)
        const hiddenGroups = store.hiddenGroupsOf(sessionId, groupIds)
        const hiddenToolNames = store.hiddenToolsOf(sessionId)
        const lazyGroups = store.lazyGroupsOf(sessionId)
        const modes = resolveModes(grouped, sessionId)
        const deny = denyOf(modes, sessionId)
        const visibleCount = (agent ? restrictApi.visibleNames(agent) : null) ?? schemas.filter((s) => !deny.has(s.name)).length
        lastAssembly.set(mapKey, {
          at: Date.now(), sessionId, totalTools: schemas.length, visibleTools: visibleCount,
          hiddenTools: modes.disabled.size, totalBytes: grouped.groups.reduce((sum, g) => sum + g.bytes, 0),
          hiddenGroupIds: [...hiddenGroups], hiddenToolNames: [...hiddenToolNames],
          lazyGroupIds: [...lazyGroups], lazyToolNames: [...modes.lazy],
          loadedToolNames: [...loadedOf(sessionId)].filter((n) => modes.lazy.has(n)),
          groups: grouped.groups.map((g) => ({
            id: g.id, kind: g.kind, label: g.label, toolCount: g.toolNames.length, bytes: g.bytes,
            tokens: estimateTokens(g.bytes), hidden: hiddenGroups.has(g.id), locked: g.kind === 'ungrouped',
            hiddenToolCount: g.toolNames.filter((n) => hiddenToolNames.has(n)).length,
            mountedCount: mounted ? g.toolNames.filter((n) => mounted.has(n)).length : g.toolNames.length, lazyToolCount: g.toolNames.filter((n) => modes.lazy.has(n)).length,
            lazy: lazyGroups.has(g.id),
          })),
        })
        const catalog = buildLazyCatalog(grouped, modes.lazy)
        const result = catalog === '' ? out : {
          ...out, sections: [
            ...(out?.sections ?? []).filter((section) => section?.name !== LAZY_CATALOG_SECTION),
            { name: LAZY_CATALOG_SECTION, text: catalog, interpolate: false },
          ],
        }
        if (oldTools === null || (deny.size === 0 && !reorderForCache)) return result
        return { ...result, tools: applyGate(oldTools, deny, reorderForCache ? buildReorderPlan(grouped, hiddenGroups) : null) }
      } catch (err) {
        probe('assemble-error', { sessionId: sessionIdOf(context), error: String(err?.message ?? err) })
        return out
      }
    }, { prepend: true }))
  }

  /**
   * 构造重排计划：被关掉的组权重最高（排最后），其余按组类型给固定权重。
   *
   * ★ 纯函数：权重只依赖组的静态属性，不依赖时间 / 迭代顺序 / 随机。
   *   任何抖动都会让缓存每次都失效（docs/03 第 4.1 节）。
   */
  function buildReorderPlan(grouped, hiddenGroups) {
    const weightByGroupId = new Map()
    for (const g of grouped.groups) {
      // 未归类 → 0（最前，永远可见）；MCP → 10；插件 → 20；被关掉的 → 100（最后）
      const base = g.kind === 'ungrouped' ? 0 : g.kind === 'mcp' ? 10 : 20
      weightByGroupId.set(g.id, hiddenGroups.has(g.id) ? 100 : base)
    }
    return {
      weightOf(toolName) {
        const gid = grouped.byToolName.get(toolName)
        return gid === undefined ? 50 : (weightByGroupId.get(gid) ?? 50)
      },
    }
  }

  // ── ② 记录工具使用时间（供 UI 排序"久未用的组"）────────────────────────
  //
  // ★ 用 tools/result（观察者事件，无法改结果、不会失败影响执行），
  //   不用 tools/post-execute（那是 waterfall，我们不需要改结果）。
  attempt('注册使用时间观察', () => {
    return ctx.on('tools/result', (exec) => {
      try {
        const toolName = exec?.name
        if (typeof toolName !== 'string') return
        lastUse.set(toolName, Date.now())
      } catch {
        /* 观察者失败不能影响执行 */
      }
    })
  })

  // ── ③ HTTP 路由 ──────────────────────────────────────────────────────────

  /**
   * 写盘之后立刻把限制同步到运行中的 agent。
   *
   * ★ 为什么必须在这里做：`tools.restrict()` 是**和 agent 作用域绑定**的，
   *   而 agent 是活的（它的 ctx 在装配时才存在）。HTTP 路由只拿到 sessionId
   *   字符串，所以只能在这里按 id 去找 agent 再装。
   * ★ 找不到 agent（本进程还没建过这个会话）时返回 `agent-not-live`，
   *   这不是错误 —— 下一次装配钩子会自动补上。
   */
  function syncResult(sessionId) {
    if (restrictApi === null) return { ok: false, reason: 'restrict-path-disabled' }
    try {
      return restrictApi.sync(sessionId)
    } catch (err) {
      return { ok: false, reason: String(err && err.message ? err.message : err) }
    }
  }

  attempt('注册 HTTP 路由', () => {
    return ctx.webServer.register({
      kind: 'prefix',
      path: `/${name}`,
      handler: async (req, res) => {
        try {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const route = url.pathname.slice(`/${name}`.length) || '/'

          // 统一的 JSON 回复
          const json = (status, body) => {
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify(body))
          }

          if (route === '/health') {
            json(200, {
              ok: failures.length === 0,
              name,
              enabled,
              defaultVisible,
              reorderForCache,
              dataDir: paths.dir,
              dataDirSource: paths.source,
              ...store.health(),
              failures: [...failures, ...store.failures],
            })
            return
          }

          if (route === '/groups') {
            const requestedId = url.searchParams.get('sessionId') ?? ''
            const preview = normalizeSessionId(requestedId) === null && url.searchParams.get('preview') === '1'
            const sessionId = preview ? NEW_SESSION_PREVIEW : requestedId

            const effectiveSchemas = globalSchemasForUI()
            const sessionSet = sessionSchemasOf(sessionId)
            const grouped = groupSchemas(effectiveSchemas, store.catalog)
            const hidden = store.hiddenGroupsOf(sessionId, grouped.groups.map((g) => g.id))
            const hiddenTools = store.hiddenToolsOf(sessionId)
            // ★ 三态（2026-11-22）
            const lazyGroups = store.lazyGroupsOf(sessionId)
            const lazyToolsCfg = store.lazyToolsOf(sessionId)
            const modes = resolveToolModes(grouped, {
              hiddenGroups: hidden,
              hiddenTools,
              lazyGroups,
              lazyTools: lazyToolsCfg,
            })
            const loadedSet = loadedOf(sessionId)

            /** 该工具在本会话里是否真的挂载（能被模型看到的前提）。 */
            const inSession = (name) => sessionSet === null || sessionSet.has(name)

            json(200, {
              sessionId: requestedId || null,
              // 注册表能否给出本会话的挂载信息（未知时不把工具标灰）
              sessionKnown: sessionSet !== null,
              allowedGroups: store.allowedGroupsOf(sessionId),
              hiddenGroups: [...hidden],
              hiddenTools: [...hiddenTools],
              lazyGroups: [...lazyGroups],
              lazyTools: [...lazyToolsCfg],
              // ★ 本对话当前这套设置**来自哪里**（2026-10-27 加默认模板后需要说明）：
              //   'session' = 本对话自己保存过；'default-template' = 继承了默认模板；
              //   'global' = 都没有，用全局默认。
              source: (() => {
                const e = store.entryOf(sessionId)
                if (e.source === 'session') return 'session'
                if (e.source === 'default-template') return 'default-template'
                return 'global'
              })(),
              sourceTemplate: (() => {
                const e = store.entryOf(sessionId)
                return e.source === 'default-template' ? e.templateName : null
              })(),
              totalTools: effectiveSchemas.length,
              totalBytes: grouped.groups.reduce((s, g) => s + g.bytes, 0),
              groups: grouped.groups.map((g) => {
                const mounted = g.toolNames.filter(inSession)
                return {
                  id: g.id,
                  kind: g.kind,
                  label: g.label,
                  toolNames: g.toolNames,
                  toolCount: g.toolNames.length,
                  // 本会话实际挂载了几个（可能 < toolCount）
                  mountedCount: mounted.length,
                  bytes: g.bytes,
                  tokens: estimateTokens(g.bytes),
                  hidden: hidden.has(g.id),
                  // ★ 三态：这一组是否被设为「按需」（2026-11-22）
                  lazy: lazyGroups.has(g.id),
                  locked: g.kind === 'ungrouped',
                  // ★ 第二层：名字 + **描述摘要** + 体量
                  //   ★ 2026-11-22 变更：原先刻意不带描述（2026-10-19 用户要求
                  //     「第二层只列名字，描述归第三层」），但新版面板要像 Alkaid 那样
                  //     在行内给一句说明，让用户不点开也能判断要不要常驻。
                  //     截断到 110 字符 —— 完整定义仍归第三层 /tool。
                  tools: g.tools.map((t) => ({
                    name: t.name,
                    description:
                      typeof t.description === 'string' && t.description !== ''
                        ? t.description.length > 110
                          ? t.description.slice(0, 110) + '…'
                          : t.description
                        : '',
                    bytes: t.bytes,
                    tokens: t.tokens,
                    paramCount: t.paramCount,
                    hidden: hiddenTools.has(t.name),
                    // ★ 三态：这个工具是否被设为「按需」
                    lazy: lazyToolsCfg.has(t.name) && !hiddenTools.has(t.name),
                    // ★ 是否已被 describe_tool 解锁（解锁后它其实已在 tools 里）
                    loaded: modes.lazy.has(t.name) && loadedSet.has(t.name),
                    mounted: inSession(t.name),
                    locked: t.name === 'run_code',
                    lastUsedAt: lastUse.get(t.name) ?? null,
                  })),
                  hiddenToolCount: g.toolNames.filter((t) => hiddenTools.has(t.name)).length,
                  lazyToolCount: g.toolNames.filter((t) => modes.lazy.has(t)).length,
                  lastUsedAt: g.toolNames.reduce((max, t) => Math.max(max, lastUse.get(t) ?? 0), 0) || null,
                }
              }),
              // ★ 三态汇总（法：面板顶部读数与提示用）
              modeSummary: {
                resident: modes.resident.size,
                lazy: modes.lazy.size,
                disabled: modes.disabled.size,
                deny: modes.deny.size,
              },
              lastAssembly: lastAssembly.get(normalizeSessionId(sessionId) ?? '__global__') ?? null,
            })
            return
          }

          // ★ 第三层：单个工具的**完整定义**（按需取，不在列表里预载）
          if (route === '/tool') {
            const toolName = url.searchParams.get('name') ?? ''
            const sessionId = url.searchParams.get('sessionId') ?? ''
            if (toolName === '') {
              json(400, { error: 'missing name' })
              return
            }
            const found = globalSchemasForUI().find((s) => s?.name === toolName)
            if (found === undefined) {
              json(404, { error: 'tool not found', name: toolName })
              return
            }
            json(200, {
              name: toolName,
              // 该工具是否在本会话里真的挂载（false = 全局有但本 preset 没挂）
              mounted: sessionSchemasOf(sessionId)?.has(toolName) ?? true,
              // 完整 schema：前端把 parameters 折叠显示
              schema: found,
              bytes: (() => {
                try {
                  return Buffer.byteLength(JSON.stringify(found), 'utf8')
                } catch {
                  return 0
                }
              })(),
            })
            return
          }

          if (route === '/toggle' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
            const groupId = typeof body?.groupId === 'string' ? body.groupId : ''
            const toolName = typeof body?.toolName === 'string' ? body.toolName : ''
            const nextHidden = body?.hidden === true
            allGroupIds()

            const snap = lastAssembly.get(normalizeSessionId(sessionId) ?? '__global__')

            // ── 工具级切换 ────────────────────────────────────────────────
            if (toolName !== '') {
              if (toolName === 'run_code') {
                json(400, { error: 'run_code 不可隐藏（PTC 模式唯一调用通道）' })
                return
              }
              const curTools = store.hiddenToolsOf(sessionId)
              if (nextHidden) curTools.add(toolName)
              else curTools.delete(toolName)

              const saved = store.setHidden(sessionId, {
                groups: [...store.hiddenGroupsOf(sessionId)],
                tools: [...curTools],
              })
              store.recordSwitch({
                sessionId: sessionId || null,
                scope: 'tool',
                toolName,
                hidden: nextHidden,
                beforeVisibleTools: snap?.visibleTools ?? null,
                beforeTotalBytes: snap?.totalBytes ?? null,
              })
              json(200, { ok: true, sessionId: sessionId || null, ...saved, restrict: syncResult(sessionId) })
              return
            }

            // ── 组级切换 ──────────────────────────────────────────────────
            if (groupId === '') {
              json(400, { error: 'missing groupId or toolName' })
              return
            }
            if (groupId === UNGROUPED_ID) {
              json(400, { error: '未归类组不可隐藏（防止新工具静默消失）' })
              return
            }

            const current = store.hiddenGroupsOf(sessionId)
            if (nextHidden) current.add(groupId)
            else current.delete(groupId)

            const saved = store.setHidden(sessionId, {
              groups: [...current],
              tools: [...store.hiddenToolsOf(sessionId)],
            })

            // 记一条代价（供事后分析：切换频率与缓存命中率的关系）
            store.recordSwitch({
              sessionId: sessionId || null,
              scope: 'group',
              groupId,
              hidden: nextHidden,
              // 切换会让缓存前缀失效 —— 记下切换前那一轮的规模，便于估算代价
              beforeVisibleTools: snap?.visibleTools ?? null,
              beforeTotalBytes: snap?.totalBytes ?? null,
            })

            json(200, { ok: true, sessionId: sessionId || null, ...saved, restrict: syncResult(sessionId) })
            return
          }

          // ── 模板（2026-10-23 用户要求）────────────────────────────────────
          //
          //  GET  /templates                                  列出全部模板
          //  POST /templates           {id?,name,hidden,hiddenTools}  新建/覆盖
          //  POST /templates/delete    {id}                   删除
          //  POST /templates/apply     {id,sessionId}         套用到本对话
          //
          // ★ 模板是**跨对话复用**的快照，所以列表本身不带 sessionId。
          // ★ 「套用」= 一次性把模板的隐藏集合写进 state（等价于一次 /save），
          //   所以它对缓存前缀的影响也只有**一次**。
          if (route === '/templates' && req.method === 'GET') {
            const def = store.defaultTemplateOf()
            json(200, {
              ok: true,
              templates: store.listTemplates(),
              // ★ 默认模板 id（null = 没设）。新对话自动继承它。
              defaultId: def === null ? null : def.id,
              // 让调用方看得到迁移发生了什么（幂等，第二次之后为空）
              migrated: [],
              allGroups: allGroupIds(),
            })
            return
          }

          if (route === '/templates' && req.method === 'POST') {
            const body = await readJsonBody(req)
            // ★ 2026-12-02：新格式传 `groups`（白名单）；
            //   老格式传 `hidden` 时必须同时给 allGroups 才能算补集。
            const r = store.saveTemplate({
              id: body?.id,
              name: body?.name,
              groups: body?.groups,
              hidden: body?.hidden,
              hiddenTools: body?.hiddenTools,
              allGroups: allGroupIds(),
              lazy: body?.lazy,
              lazyTools: body?.lazyTools,
            })
            if (!r.ok) {
              json(400, { error: r.error })
              return
            }
            if (r.template.id === store.defaultTemplateOf()?.id) restrictApi?.syncAll()
            json(200, { ok: true, template: r.template, templates: store.listTemplates() })
            return
          }

          /**
           * ★ 存到**已有**模板上（2026-11-23 用户要求：「允许将现在的设置保存到某个模板上面」）
           *
           * 与 POST /templates 的区别：
           *   · 这里必须给 id，且模板必须存在（不存在 → 404，不静默新建）
           *   · 四套集合都取**当前 session 已保存的状态**（不取草稿 —— 草稿还没提交，
           *     语义上"现在的设置"= 已保存的那份；要存草稿用 POST /templates 带 id）
           *   · 名字不变（用户要的是"更新内容"，不是"改名"；改名走 POST /templates）
           */
          if (route === '/templates/overwrite' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const id = typeof body?.id === 'string' ? body.id : ''
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
            const tpl = store.getTemplate(id)
            if (tpl === null) {
              json(404, { error: '模板不存在' })
              return
            }
            const norm = normalizeSessionId(sessionId)
            if (norm === null) {
              json(400, { error: '缺少 sessionId' })
              return
            }
            const cur = store.entryOf(norm)
            // ★★ 2026-12-02：把当前 state 的**关闭集合**反算成**白名单**再存。
            //   这就是"把现在的设置存到模板"在新语义下的含义。
            const r = store.saveTemplate({
              id,
              name: tpl.name,
              groups: store.allowedGroupsOf(norm) ?? allGroupIds().filter((g) => !store.hiddenGroupsOf(norm).has(g)),
              hiddenTools: [...store.hiddenToolsOf(norm)],
              lazy: [...store.lazyGroupsOf(norm)],
              lazyTools: [...store.lazyToolsOf(norm)],
            })
            if (!r.ok) {
              json(400, { error: r.error })
              return
            }
            if (r.template.id === store.defaultTemplateOf()?.id) restrictApi?.syncAll()
            json(200, {
              ok: true,
              template: r.template,
              templates: store.listTemplates(),
              // 让面板能提示"本次写入来自哪份设置"
              from: cur.source,
            })
            return
          }

          //  POST /templates/default   {id|null}              设为/取消默认模板
          if (route === '/templates/default' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const r = store.setDefaultTemplate(body?.id ?? null)
            if (!r.ok) {
              json(400, { error: r.error })
              return
            }
            restrictApi?.syncAll()
            const def = store.defaultTemplateOf()
            json(200, {
              ok: true,
              defaultId: r.defaultId,
              defaultName: def === null ? null : def.name,
              templates: store.listTemplates(),
            })
            return
          }

          if (route === '/templates/delete' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const wasDefault = body?.id === store.defaultTemplateOf()?.id
            const r = store.deleteTemplate(body?.id)
            if (!r.ok) {
              json(400, { error: r.error })
              return
            }
            if (wasDefault) restrictApi?.syncAll()
            json(200, { ok: true, templates: store.listTemplates() })
            return
          }

          if (route === '/templates/apply' && req.method === 'POST') {
            const body = await readJsonBody(req)
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
            const tpl = store.getTemplate(body?.id)
            if (tpl === null) {
              json(404, { error: '模板不存在' })
              return
            }
            const snap = lastAssembly.get(normalizeSessionId(sessionId) ?? '__global__')
            // ★★ 2026-12-02：模板是白名单，套用时由 store 转成关闭集合
            //   （hidden = 全集 − allow）。所以必须把当前全部组传进去。
            const saved = store.applyTemplate(sessionId, tpl.id, allGroupIds())
            if (saved === null) {
              json(404, { error: '模板不存在' })
              return
            }
            store.recordSwitch({
              sessionId: sessionId || null,
              scope: 'template',
              templateId: tpl.id,
              templateName: tpl.name,
              hiddenGroupCount: saved.hidden.length,
              hiddenToolCount: saved.hiddenTools.length,
              lazyGroupCount: saved.lazy.length,
              lazyToolCount: saved.lazyTools.length,
              beforeVisibleTools: snap?.visibleTools ?? null,
              beforeTotalBytes: snap?.totalBytes ?? null,
            })
            json(200, { ok: true, sessionId: sessionId || null, applied: tpl.id, ...saved, restrict: syncResult(sessionId) })
            return
          }

          // ── 批量保存（2026-10-23 用户要求）──────────────────────────────
          //
          // ★ 为什么要这个接口：面板改成「草稿 + 保存」模式。
          //   逐个 /toggle 会让前缀**每点一次就变一次**，而前缀变化是缓存失效的
          //   主因（实测占白付 68%，见 docs/03）。改成一次性提交，一轮只变一次。
          //
          // 请求体：
          //   { sessionId, hiddenGroups, hiddenTools, lazyGroups?, lazyTools? }
          //   全都是**完整目标状态**（不是增量），所以可以放心覆盖。
          //   ★ lazyGroups / lazyTools 是 2026-11-22 加的三态扩展；
          //     不传时保持现有值不变（老客户端不会把用户设的"按需"清掉）。
          if (route === '/save' && req.method === 'POST') {
            const body = await readJsonBody(req)
            if (body === null || typeof body !== 'object') {
              json(400, { error: 'invalid json body' })
              return
            }
            const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
            const groups = Array.isArray(body.hiddenGroups) ? body.hiddenGroups : []
            const tools = Array.isArray(body.hiddenTools) ? body.hiddenTools : []
            // ★ 未传 = 保持现状（区别于"传空数组 = 清空"）
            const lazyGroups = Array.isArray(body.lazyGroups)
              ? body.lazyGroups
              : [...store.lazyGroupsOf(sessionId)]
            const lazyTools = Array.isArray(body.lazyTools)
              ? body.lazyTools
              : [...store.lazyToolsOf(sessionId)]

            // 未归类组永远不可整组隐藏（防新工具静默消失，见 grouping.js 规则 ①）
            if (groups.includes(UNGROUPED_ID)) {
              json(400, { error: '未归类组不可隐藏（防止新工具静默消失）' })
              return
            }
            // ★ 同理：未归类组也不可整组设「按需」——新装工具会静默消失
            if (lazyGroups.includes(UNGROUPED_ID)) {
              json(400, { error: '未归类组不可设为按需（防止新工具静默消失）' })
              return
            }
            // run_code 是 PTC 唯一调用通道，组级和工具级都拦
            if (tools.includes('run_code') || lazyTools.includes('run_code')) {
              json(400, { error: 'run_code 不可隐藏/按需（PTC 模式唯一调用通道）' })
              return
            }

            const snap = lastAssembly.get(normalizeSessionId(sessionId) ?? '__global__')
            allGroupIds()
            const saved = store.setModes(sessionId, {
              groups, tools, lazyGroups, lazyTools,
              allowedGroups: body.allowedGroups, knownGroupIds: body.knownGroupIds, legacy: body.legacy === true,
            })

            // 只记一条（一轮只变一次，代价也只算一次）
            store.recordSwitch({
              sessionId: sessionId || null,
              scope: 'save',
              hiddenGroupCount: saved.hidden.length,
              hiddenToolCount: saved.hiddenTools.length,
              lazyGroupCount: saved.lazy.length,
              lazyToolCount: saved.lazyTools.length,
              beforeVisibleTools: snap?.visibleTools ?? null,
              beforeTotalBytes: snap?.totalBytes ?? null,
            })

            json(200, { ok: true, sessionId: sessionId || null, ...saved, restrict: syncResult(sessionId) })
            return
          }

          if (route === '/debug') {
            json(200, {
              probes: [...probes],
              trackedSessions: [...lastAssembly.keys()],
              schemasKeys: [...lastMountedBySession.keys()],
              restrict: restrictApi === null ? null : restrictApi.detail(),
            })
            return
          }

          if (route === '/stats') {            const sessionId = url.searchParams.get('sessionId') ?? ''
            const snap = lastAssembly.get(normalizeSessionId(sessionId) ?? '__global__') ?? null
            json(200, {
              sessionId: sessionId || null,
              lastAssembly: snap,
              note: snap === null
                ? '本会话尚未发生过一次装配。发一条消息后就有了。'
                : null,
            })
            return
          }

          json(404, { error: 'not found', route })
        } catch (err) {
          try {
            res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ error: err && err.message ? err.message : String(err) }))
          } catch {
            /* 连错误都写不出去就算了 */
          }
        }
      },
    })
  })

  // ── 启动日志 ─────────────────────────────────────────────────────────────
  try {
    const summary = failures.length ? `，${failures.length} 项失败` : ''
    ctx.logger?.info?.(`[${name}] 已加载${summary}；门控=${enabled ? '开' : '关'}；数据目录 = ${paths.dir}（${paths.source}）`)
  } catch {
    /* ignore */
  }

  // ── 卸载（逆序）──────────────────────────────────────────────────────────
  return () => {
    stopping = true
    for (const off of disposers.reverse()) {
      try {
        off()
      } catch {
        /* 卸载阶段的失败不该外抛 */
      }
    }
  }
}

/** 读请求体（上限 64 KiB，防止被大 body 拖死）。 */
function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    const MAX = 64 * 1024
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX) {
        req.destroy()
        resolve(null)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve(text === '' ? null : JSON.parse(text))
      } catch {
        resolve(null)
      }
    })
    req.on('error', () => resolve(null))
  })
}
