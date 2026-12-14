/**
 * 状态存储 —— 原子写 + 损坏自愈。
 * ============================================================================
 *
 * 三份文件：
 *   catalog.json  工具 → 插件 登记表（可手工编辑）
 *   state.json    每个 session 关闭了哪些组
 *   stats.jsonl   每次切换的代价记录（追加式，用于事后分析）
 *
 * ★ 全部读取失败都要**自愈到"全部可见"**，绝不能因为文件坏了就让用户的工具全消失。
 *   这是本插件最重要的安全属性（见 docs/02 第八节）。
 */

import fs from 'node:fs'
import path from 'node:path'
// ★ 复用 grouping.js 里的常量，避免"未归类组"的 id 在两处各写一遍而分叉。
import { UNGROUPED_ID } from './grouping.js'

/** Read inherited settings for a new conversation, without introducing a storage key. */
export const NEW_SESSION_PREVIEW = Symbol('new-session-preview')

/** 原子写 JSON：先写临时文件再改名，避免写一半被读到。 */
export function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

/** 读 JSON，失败返回 fallback（绝不抛）。 */
export function readJsonSafe(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed === null || typeof parsed !== 'object' ? fallback : parsed
  } catch {
    return fallback
  }
}

/** 追加一行 JSONL，失败静默（统计不该影响主流程）。 */
export function appendJsonlSafe(file, record) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8')
  } catch {
    /* 统计失败不影响门控 */
  }
}

/** 默认登记表。首次运行时写入，之后由用户/自动发现维护。 */
export function defaultCatalog() {
  return {
    version: 1,
    // ★ 这里刻意留空：自动发现尚未验证（docs/04 的 U1）。
    //   P0 探针跑通后由 tools/probe-tool-owners.mjs 生成初稿写回。
    plugins: {},
    // 未登记工具的处理策略
    unmatched: { policy: 'show-in-ungrouped' },
  }
}

/** 默认状态。 */
export function defaultState() {
  return {
    version: 1,
    // sessionId → { hidden, hiddenTools, lazy, lazyTools, updatedAt }
    //   hidden/hiddenTools = disabled（关闭）
    //   lazy/lazyTools     = 按需（不进 tools，只进目录）
    sessions: {},
    // 全局默认（新会话继承）。四套集合全空 = 全部常驻
    global: { hidden: [], hiddenTools: [], lazy: [], lazyTools: [] },
  }
}

/**
 * ★ 归一化 sessionId —— 这是本项目一个真实缺陷的修法（2026-10-19 实测发现）。
 *
 * 症状：在面板上勾选任何东西都**不生效**，但数据确实写进了 state.json。
 *
 * 根因：**两侧拿到的 id 格式不同**
 *   · 装配钩子侧：`context.agent.id` = `"session-<uuid>"`（带前缀）
 *   · 客户端面板侧：`props.sessionId` = `"<uuid>"`（裸 uuid）
 *   ⇒ 面板写进 `sessions["<uuid>"]`，装配读 `sessions["session-<uuid>"]`，
 *     两边永远对不上，于是"写了但没用"。
 *
 * 证据（2026-10-19 实测）：
 *   /stats?sessionId=session-60a4...  → lastAssembly 有值，totalTools=330
 *   /stats?sessionId=60a4...          → lastAssembly 为 null
 *   /groups?sessionId=session-60a4... → sessionKnown=true,  mountedTotal=294
 *   /groups?sessionId=60a4...         → sessionKnown=false, mountedTotal=655
 *
 * 修法：把两种写法**折叠成同一个 key**。统一用**裸 uuid** 作为存储 key
 * （因为面板是主要写入方，且裸 uuid 更短），但两种输入都接受。
 *
 * ★ 必须是纯函数：同样的输入永远得到同样的 key（否则状态会分叉）。
 *
 * @param {string|null|undefined} raw
 * @returns {string|null} 归一化后的 key；空值返回 null（表示"全局"）
 */
export function normalizeSessionId(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '') return null
  // "session-<uuid>" → "<uuid>"。只剥这一个已知前缀，不做别的猜测。
  if (trimmed.startsWith('session-')) {
    const rest = trimmed.slice('session-'.length)
    // 只在前缀后面确实是个 id 时才剥（防止把真名叫 "session-foo" 的会话剥坏）
    if (rest !== '' && /^[0-9a-zA-Z]/.test(rest)) return rest
  }
  return trimmed
}

/**
 * 默认模板库（2026-10-23 用户要求加「模板」）。
 *
 * ★ 模板是**跨对话复用**的：一份命名好的工具集快照，
 *   任何对话都能一键套用。所以它存在单独的文件里，不挂在 session 下面。
 *
 * 结构：{ version, templates: { [id]: { id, name, hidden, hiddenTools, createdAt, updatedAt } } }
 * 语义与 state 的 hidden/hiddenTools 完全一致（都是"目标隐藏集合"）。
 */
export function defaultTemplates() {
  return { version: 1, templates: {} }
}

/**
 * 状态存储门面。
 */
export class StateStore {
  /**
   * @param {string} dataDir
   */
  constructor(dataDir) {
    this.dir = dataDir
    this.catalogFile = path.join(dataDir, 'catalog.json')
    this.stateFile = path.join(dataDir, 'state.json')
    this.statsFile = path.join(dataDir, 'stats.jsonl')
    this.templatesFile = path.join(dataDir, 'templates.json')

    /** 记录过的失败，供 /health 路由与诊断用。 */
    this.failures = []

    this.catalog = readJsonSafe(this.catalogFile, null)
    if (this.catalog === null) {
      this.catalog = defaultCatalog()
      this.safeWrite(this.catalogFile, this.catalog, '写默认登记表')
    }

    this.state = readJsonSafe(this.stateFile, null)
    if (this.state === null) {
      this.state = defaultState()
      this.safeWrite(this.stateFile, this.state, '写默认状态')
    }
    // 结构兜底：老版本 / 手工编辑可能缺字段
    if (!this.state.sessions || typeof this.state.sessions !== 'object') this.state.sessions = {}
    if (!this.state.global || (!Array.isArray(this.state.global.groups) && !Array.isArray(this.state.global.hidden))) {
      this.state.global = { ...this.state.global, hidden: [] }
    }

    // 模板库（2026-10-23）：读坏也要能自愈成空库，不能让面板整个挂掉
    this.templates = readJsonSafe(this.templatesFile, null)
    if (this.templates === null || typeof this.templates !== 'object' || !this.templates.templates) {
      this.templates = defaultTemplates()
      this.safeWrite(this.templatesFile, this.templates, '写默认模板库')
    }

    // Only for the legacy HTTP contract. Runtime callers pass their own scope's group IDs.
    this.groupIds = []
  }

  /** 由宿主更新"全部组 id"缓存（模板白名单转关闭集合要用）。 */
  setAllGroupIds(ids) {
    this.groupIds = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : []
  }

  /** 写文件，失败记账但不抛。 */
  safeWrite(file, value, label) {
    try {
      writeJsonAtomic(file, value)
      return true
    } catch (err) {
      this.failures.push({ label, message: err && err.message ? err.message : String(err) })
      return false
    }
  }

  /**
   * 取某个 session 的原始状态条目。
   *
   * ★★ 三级回退（2026-10-27 加默认模板后变成三级）：
   *   ① 本 session 有自己的记录 → 用它（用户对本对话做过设置）
   *   ② 没有记录 → 用**默认模板**（新对话自动继承）
   *   ③ 没有默认模板 → 用 global
   *
   *   ★ 为什么不用"新建对话时把模板写进 state"：
   *     新对话的 sessionId 我们**第一次见到就是在装配钩子里**，
   *     没有"对话创建"这个事件可挂。所以只能读时回退 —— 这样也不脏写 disk。
   */
  entryOf(sessionId) {
    // ★ 归一化：装配侧给 "session-<uuid>"，面板侧给 "<uuid>"，
    //   不归一化就会"写了但读不到"（见 normalizeSessionId 注释）。
    const key = normalizeSessionId(sessionId)
    if (key === null && sessionId !== NEW_SESSION_PREVIEW) return { key: null, entry: this.state.global }

    const own = key === null ? undefined : this.state.sessions[key] ?? this.state.sessions[`session-${key}`]
    if (own && typeof own === 'object') return { key, entry: own, source: 'session' }

    // ② 默认模板
    const def = this.defaultTemplateOf()
    if (def !== null) {
      return {
        key,
        // Keep template intent intact; compute the complement only against the caller's scope.
        entry: {
          ...(def.legacy ? { hidden: def.hidden } : { groups: def.groups }),
          hiddenTools: def.hiddenTools,
          lazy: def.lazy,
          lazyTools: def.lazyTools,
        },
        source: 'default-template',
        templateId: def.id,
        templateName: def.name,
      }
    }

    // ③ global
    return { key, entry: this.state.global, source: 'global' }
  }

  /** 取当前默认模板（没设 / 已删 → null）。 */
  defaultTemplateOf() {
    const id = this.templates?.defaultId
    if (typeof id !== 'string' || id === '') return null
    return this.getTemplate(id)
  }

  /**
   * 设/取消默认模板。传 null 或空串 = 取消。
   * @returns {{ok: true, defaultId: string|null} | {ok: false, error: string}}
   */
  setDefaultTemplate(id) {
    const next = { ...this.templates }
    const defaultId = id || null
    if (defaultId === null) delete next.defaultId
    else {
      if (this.getTemplate(defaultId) === null) return { ok: false, error: '模板不存在' }
      next.defaultId = defaultId
    }
    if (!this.safeWrite(this.templatesFile, next, '写模板库')) {
      return { ok: false, error: '写模板文件失败' }
    }
    this.templates = next
    return { ok: true, defaultId }
  }

  /** 读某个 session 被关闭的组 id 集合。 */
  hiddenGroupsOf(sessionId, groupIds = this.groupIds) {
    const { entry } = this.entryOf(sessionId)
    if (Array.isArray(entry?.groups)) {
      const allow = new Set(entry.groups)
      return new Set(groupIds.filter((g) => g !== UNGROUPED_ID && !allow.has(g)))
    }
    const list = Array.isArray(entry?.hidden) ? entry.hidden : []
    return new Set(list.filter((x) => typeof x === 'string'))
  }

  allowedGroupsOf(sessionId) {
    const { entry } = this.entryOf(sessionId)
    return Array.isArray(entry?.groups) ? [...entry.groups] : null
  }

  /**
   * 读某个 session 被**单独**关闭的工具名集合。
   *
   * ★ 与组级隐藏是**两套独立的集合**：
   *   某个工具最终是否可见 = 它所在的组被关 OR 它在 hiddenTools 里。
   *   这样「关掉整组」与「只关这一个工具」互不污染 ——
   *   重新打开组时不会把之前单独关掉的工具一起放出来。
   */
  hiddenToolsOf(sessionId) {
    const { entry } = this.entryOf(sessionId)
    const list = Array.isArray(entry?.hiddenTools) ? entry.hiddenTools : []
    return new Set(list.filter((x) => typeof x === 'string'))
  }

  /**
   * ★ 读某个 session **按需（lazy）**的组 id 集合。
   *
   * ★★ 2026-11-22 新增：三态懒加载（对齐 Alkaid 的 resident/lazy/disabled）。
   *
   *   为什么复用 `hidden` 而不改结构：老 state.json 里只有 `hidden` / `hiddenTools`，
   *   把它们**保持原义 = disabled（关闭）**，只新增 `lazy` / `lazyTools` 两个集合。
   *   ⇒ 老数据不用迁移，读出来就是「没设过按需」。
   *
   * 三态判定（唯一真源，别在别处再写一遍）：
   *   在 hidden 里 → disabled（完全不出现，不可执行）
   *   在 lazy 里   → lazy（不进 tools，只进目录；可被 describe_tool 解锁）
   *   都不在        → resident（完整 schema 进 tools）
   */
  lazyGroupsOf(sessionId) {
    const { entry } = this.entryOf(sessionId)
    const list = Array.isArray(entry?.lazy) ? entry.lazy : []
    return new Set(list.filter((x) => typeof x === 'string'))
  }

  /** 读某个 session 被设为**按需**的单个工具名集合。 */
  lazyToolsOf(sessionId) {
    const { entry } = this.entryOf(sessionId)
    const list = Array.isArray(entry?.lazyTools) ? entry.lazyTools : []
    return new Set(list.filter((x) => typeof x === 'string'))
  }

  /**
   * 全量写三态（组级 + 工具级，四套集合）。
   *
   * @param {string} sessionId
   * @param {{groups?: string[], tools?: string[], lazyGroups?: string[], lazyTools?: string[]}} next
   */
  setModes(sessionId, next) {
    const key = normalizeSessionId(sessionId)
    const clean = (v) => [...new Set((v ?? []).filter((x) => typeof x === 'string'))]
    // 入参仍是「关闭集合」（上层 API 不变）
    const hidden = clean(next?.groups)
    const tools = clean(next?.tools)
    const lazyGroups = clean(next?.lazyGroups)
    const lazyTools = clean(next?.lazyTools)

    // ★ 同一个名字不能既是 disabled 又是 lazy —— 以 disabled 为准（更强的那档赢）
    const lazyG = lazyGroups.filter((x) => !hidden.includes(x))
    const lazyT = lazyTools.filter((x) => !tools.includes(x))

    /**
     * ★★ 2026-12-02 数据层改白名单：**存 `groups`（允许哪些）**，不存 hidden。
     *
     *   为什么连 session/global 也改：
     *     只改模板的话，**没套模板的对话**仍靠 hidden 兜底 ——
     *     以后每装一个 MCP 都要手动往几十个 session 里补一遍。
     *     统一成白名单后，新组天然不在名单里 = 默认关闭，一次到位。
     *
     *   ★ 拿不到全部组时降级存老格式（hidden），保证不丢数据。
     */
    const all = Array.isArray(this.groupIds) ? this.groupIds : []
    const previous = this.allowedGroupsOf(sessionId)
    // 只对用户实际看过的组做补集；离线组沿用原名单，新注册的组也不会被顺手打开。
    const edited = clean(Array.isArray(next?.knownGroupIds) ? next.knownGroupIds : all)
    const editedSet = new Set(edited)
    const h = new Set(hidden)
    let allowGroups = Array.isArray(next?.allowedGroups) ? clean(next.allowedGroups) : null
    let legacyHidden = hidden
    if (allowGroups === null && next?.legacy === true) {
      // 套用旧模板时保留它原来的缺省行为，避免拿不完整的在线列表做迁移。
    } else if (allowGroups === null && (edited.length > 0 || previous !== null)) {
      allowGroups = clean([...(previous ?? []).filter((g) => !editedSet.has(g) && !h.has(g)), ...edited.filter((g) => !h.has(g))])
    } else if (allowGroups === null && Array.isArray(next?.knownGroupIds)) {
      legacyHidden = clean([...this.hiddenGroupsOf(sessionId), ...hidden])
    }
    if (allowGroups !== null && !allowGroups.includes(UNGROUPED_ID)) allowGroups.push(UNGROUPED_ID)

    const entry = allowGroups === null
      ? { hidden: legacyHidden, hiddenTools: tools, lazy: lazyG, lazyTools: lazyT }
      : { groups: allowGroups, hiddenTools: tools, lazy: lazyG, lazyTools: lazyT }
    const nextState = key === null
      ? { ...this.state, global: entry }
      : { ...this.state, sessions: { ...this.state.sessions, [key]: { ...entry, updatedAt: new Date().toISOString() } } }
    if (!this.safeWrite(this.stateFile, nextState, '写状态')) throw new Error('保存设置失败；已保留原设置')
    this.state = nextState

    return {
      allowedGroups: allowGroups,
      hidden: [...this.hiddenGroupsOf(sessionId, all)],
      hiddenTools: tools,
      lazy: lazyG,
      lazyTools: lazyT,
    }
  }

  /**
   * ★★ 一次性把 **state**（global + 全部 session）从关闭集合迁成白名单。
   *
   * 仅用于离线显式迁移，调用方须提供经过核对的完整组名单。
   * 已有 `groups` 的条目不碰，保留工具级覆盖、时间戳与其它字段。
   *
   * @param {string[]} allGroups 当前全部组 id
   * @returns {{ migrated: number, skipped: boolean }}
   */
  migrateStateToAllow(allGroups) {
    const clean = (v) => [...new Set((v ?? []).filter((x) => typeof x === 'string'))]
    const all = clean(allGroups)
    if (all.length === 0) return { migrated: 0, skipped: true }
    const toAllow = (entry) => {
      const { hidden, ...rest } = entry
      const closed = new Set(Array.isArray(hidden) ? hidden : [])
      const groups = all.filter((g) => !closed.has(g))
      if (!groups.includes(UNGROUPED_ID)) groups.push(UNGROUPED_ID)
      return { ...rest, groups }
    }
    const global = Array.isArray(this.state.global.groups) ? this.state.global : toAllow(this.state.global)
    const sessions = { ...this.state.sessions }
    let count = 0
    for (const [key, entry] of Object.entries(sessions)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry.groups)) continue
      sessions[key] = toAllow(entry)
      count += 1
    }
    if (count === 0 && global === this.state.global) return { migrated: 0, skipped: true }
    const next = { ...this.state, version: Math.max(2, Number(this.state.version) || 0), global, sessions }
    if (!this.safeWrite(this.stateFile, next, '迁移 state 为白名单')) return { migrated: 0, skipped: true }
    this.state = next
    return { migrated: count, skipped: false }
  }

  /**
   * 写回某个 session 的两个**关闭**集合（保持 lazy 不变）。
   *
   * ★ 必须保留 lazy：`/save` 只提交 hidden 时，不能把用户设的"按需"清空。
   *
   * @param {string} sessionId
   * @param {{ groups?: string[], tools?: string[] }} next
   * @returns {{ hidden: string[], hiddenTools: string[] }}
   */
  setHidden(sessionId, next) {
    const cur = this.entryOf(sessionId)
    const r = this.setModes(sessionId, {
      groups: next?.groups,
      tools: next?.tools,
      lazyGroups: [...this.lazyGroupsOf(sessionId)],
      lazyTools: [...this.lazyToolsOf(sessionId)],
    })
    void cur
    return { hidden: r.hidden, hiddenTools: r.hiddenTools }
  }

  /** 写回某个 session 的两个**按需**集合（保持 disabled 不变）。 */
  setLazy(sessionId, next) {
    this.setModes(sessionId, {
      groups: [...this.hiddenGroupsOf(sessionId)],
      tools: [...this.hiddenToolsOf(sessionId)],
      lazyGroups: next?.groups,
      lazyTools: next?.tools,
    })
  }

  /** 记一条切换代价（追加式，失败不影响主流程）。 */
  recordSwitch(record) {
    appendJsonlSafe(this.statsFile, { at: new Date().toISOString(), ...record })
  }

  // ── 模板库 ───────────────────────────────────────────────────────────────
  //
  // ★★ 2026-12-02 语义反转（用户要求）：模板从「**关了几组**」改成「**开了几组**」。
  //
  //   旧语义（hidden / 关闭集合）的致命问题：
  //     新装一个 MCP ⇒ 它的组不在任何模板的 hidden 里 ⇒ 被当成"没关" ⇒ 默认进工具表
  //     ⇒ ① 所有模板静默变贵（多出几十上百个工具定义）
  //        ② 每个对话都要手动关一遍
  //
  //   新语义（groups / **允许集合**）：
  //     新装 MCP 不在任何模板的 allow 里 ⇒ **默认关闭** ✓
  //     ⇒ 模板不用重做，对话不用逐个关。
  //
  // ★ 模板结构与 state 的区别（这是关键，别混）：
  //     **模板**存白名单（groups = 允许的组），因为它要回答"开哪些"；
  //     **state** 仍存关闭集合（hidden），因为 resolveToolModes 是围绕它写的。
  //     套用时做一次转换：hidden = 全集 − allow。
  //     ⇒ `resolveToolModes` **一行都不用改**。
  //
  // ★ `ungrouped`（未归类）永远在 allow 里：新装工具的落脚点，
  //   把它排除掉会让新工具静默消失（规则 ①）。

  /** 列出全部模板（按更新时间倒序，方便面板直接渲染）。 */
  listTemplates() {
    const all = Object.values(this.templates.templates ?? {})
    return all
      .filter((t) => t && typeof t.id === 'string')
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
      .map((t) => this._normalizeTemplate(t))
  }

  /** 取一个模板（不存在返回 null）。 */
  getTemplate(id) {
    if (typeof id !== 'string' || id === '') return null
    const t = this.templates.templates?.[id]
    if (!t || typeof t.id !== 'string') return null
    return this._normalizeTemplate(t)
  }

  /**
   * 把磁盘上的模板对象归一到**白名单**形状。
   *
   * ★ 老格式（无 `groups` 字段）怎么办：
   *   这里**不**凭空算 allow（没有全集信息），而是把 `legacy: true` 标出来，
   *   由 `migrateTemplates(allGroups)` 一次性转成真白名单。
   *   转换之前，套用老模板走"全集 − hidden"的兼容路径（见 applyTemplate）。
   */
  _normalizeTemplate(t) {
    const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
    const hasAllow = Array.isArray(t.groups)
    return {
      id: t.id,
      name: t.name,
      // 白名单（新格式）
      groups: arr(t.groups),
      tools: arr(t.tools),
      // 三态里的「按需」（仍是白名单内的子集）
      lazy: arr(t.lazy),
      lazyTools: arr(t.lazyTools),
      // 旧字段：仅当模板还没迁移时用于兼容计算
      hidden: arr(t.hidden),
      hiddenTools: arr(t.hiddenTools),
      // ★ true = 还是老格式（只有 hidden），套用时要现算 allow
      legacy: !hasAllow,
      createdAt: t.createdAt ?? null,
      updatedAt: t.updatedAt ?? null,
    }
  }

  /**
   * 保存一个模板（新建或覆盖）。
   *
   * ★ 2026-12-02 起存**白名单**（groups = 允许的组）。
   *   仍接受 `hidden` 入参（老调用方 / 迁移用）：给了 hidden 就现算白名单，
   *   需要调用方把 `allGroups` 一起传进来。
   *
   * @param {{ id?: string, name: string,
   *           groups?: string[], tools?: string[],        // 白名单（新格式，首选）
   *           lazy?: string[], lazyTools?: string[],
   *           hidden?: string[], hiddenTools?: string[],  // 旧格式（兼容，需配 allGroups）
   *           allGroups?: string[] }} input
   * @returns {{ ok: true, template: object } | { ok: false, error: string }}
   */
  saveTemplate(input) {
    const name = typeof input?.name === 'string' ? input.name.trim() : ''
    if (name === '') return { ok: false, error: '模板名不能为空' }
    if (name.length > 60) return { ok: false, error: '模板名太长（上限 60 字）' }

    const now = new Date().toISOString()
    // 有 id 就是覆盖，没 id 就新建
    const id = typeof input?.id === 'string' && input.id !== '' ? input.id : `tpl-${Date.now().toString(36)}`
    const existing = this.templates.templates?.[id]

    const clean = (v) => [...new Set((v ?? []).filter((x) => typeof x === 'string'))]

    // ── 白名单：优先用 groups；只有 hidden 时用 allGroups 现算补集 ──────────
    let groups
    if (Array.isArray(input?.groups)) {
      groups = clean(input.groups)
    } else if (Array.isArray(input?.allGroups)) {
      const hidden = new Set(clean(input?.hidden))
      groups = clean(input.allGroups).filter((g) => !hidden.has(g))
    } else {
      return { ok: false, error: '缺少 groups（白名单）或 allGroups（用于兼容旧格式）' }
    }

    // ★ 未归类组永远在允许集合里 —— 它是新装工具的落脚点，
    //   排除掉会让新工具**静默消失**（规则 ①）。
    if (!groups.includes(UNGROUPED_ID)) groups.push(UNGROUPED_ID)

    const tools = [] // ★ 白名单只按组算；单工具白名单需要 resolveToolModes 支持工具级 resident，暂不做
    const lazy = clean(input?.lazy)
    const lazyTools = clean(input?.lazyTools)

    // 硬规则
    if (lazy.includes(UNGROUPED_ID)) return { ok: false, error: '模板不能把未归类组设为按需' }
    if (lazyTools.includes('run_code')) return { ok: false, error: '模板不能把 run_code 设为按需' }

    // ★ 按需必须是**白名单内**的子集（不在允许集合里的东西谈不上按需）
    const lazyInAllow = lazy.filter((x) => groups.includes(x))
    const hiddenTools = clean(input?.hiddenTools ?? existing?.hiddenTools)
    const next = {
      ...existing,
      id,
      name,
      groups,
      tools: existing?.tools ?? tools,
      hiddenTools,
      lazy: lazyInAllow,
      lazyTools: lazyTools.filter((x) => !hiddenTools.includes(x)),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    const library = { ...this.templates, templates: { ...this.templates.templates, [id]: next } }
    if (!this.safeWrite(this.templatesFile, library, '写模板库')) {
      return { ok: false, error: '写模板文件失败' }
    }
    this.templates = library
    return { ok: true, template: this.getTemplate(id) }
  }

  /**
   * 旧模板的显式迁移入口。传入核对过的完整组名单；不要在 GET 或冷启动中调用。
   * 已有 `groups` 的模板跳过，保留其它字段；重复调用无副作用。
   *
   * @param {string[]} allGroups 当前全部组 id（由调用方从全局注册表算出）
   * @returns {{ migrated: string[], skipped: number }}
   */
  migrateTemplates(allGroups) {
    const clean = (v) => [...new Set((v ?? []).filter((x) => typeof x === 'string'))]
    const all = clean(allGroups)
    const migrated = []
    let skipped = 0
    const current = this.templates?.templates
    if (all.length === 0 || current === undefined || typeof current !== 'object') return { migrated, skipped }
    const next = { ...current }

    for (const [id, t] of Object.entries(current)) {
      if (!t || typeof t.id !== 'string') continue
      if (Array.isArray(t.groups)) {
        skipped += 1
        continue
      }
      const hidden = new Set(Array.isArray(t.hidden) ? t.hidden : [])
      const groups = all.filter((g) => !hidden.has(g))
      if (!groups.includes(UNGROUPED_ID)) groups.push(UNGROUPED_ID)

      const { hidden: _legacyHidden, ...original } = t
      next[id] = { ...original, groups }
      migrated.push(id)
    }

    if (migrated.length > 0) {
      const library = { ...this.templates, templates: next }
      if (!this.safeWrite(this.templatesFile, library, '迁移模板为白名单')) return { migrated: [], skipped }
      this.templates = library
    }
    return { migrated, skipped }
  }

  /** 删一个模板。★ 删掉的正好是默认模板时，顺手把 defaultId 也清掉。 */
  deleteTemplate(id) {
    if (typeof id !== 'string' || id === '') return { ok: false, error: '缺少 id' }
    if (!this.templates.templates?.[id]) return { ok: false, error: '模板不存在' }
    const next = { ...this.templates, templates: { ...this.templates.templates } }
    delete next.templates[id]
    if (next.defaultId === id) delete next.defaultId
    if (!this.safeWrite(this.templatesFile, next, '写模板库')) {
      return { ok: false, error: '写模板文件失败' }
    }
    this.templates = next
    return { ok: true }
  }

  /**
   * 把模板套用到某个 session（写进 state，不动模板本身）。
   *
   * 白名单全量复制，旧模板保留旧规则；在线组名单只用于响应的兼容字段。
   *
   * @param {string} sessionId
   * @param {string} id
   * @param {string[]} allGroups 当前全部组 id（由调用方从全局注册表算出）
   * @returns {{ hidden: string[], hiddenTools: string[], lazy: string[], lazyTools: string[] } | null}
   *          null = 模板不存在
   */
  applyTemplate(sessionId, id, allGroups) {
    const tpl = this.getTemplate(id)
    if (tpl === null) return null

    const r = this.setModes(sessionId, {
      groups: tpl.legacy ? tpl.hidden : allGroups.filter((g) => !tpl.groups.includes(g) && g !== UNGROUPED_ID),
      allowedGroups: tpl.legacy ? undefined : tpl.groups,
      legacy: tpl.legacy,
      tools: tpl.hiddenTools,
      lazyGroups: tpl.lazy,
      lazyTools: tpl.lazyTools,
    })
    return { ...r, toolAllow: tpl.tools }
  }

  /** 健康快照。 */
  health() {
    return {
      dataDir: this.dir,
      catalogFile: this.catalogFile,
      stateFile: this.stateFile,
      statsFile: this.statsFile,
      catalogPlugins: Object.keys(this.catalog.plugins ?? {}).length,
      trackedSessions: Object.keys(this.state.sessions ?? {}).length,
      failures: this.failures.slice(),
    }
  }
}
