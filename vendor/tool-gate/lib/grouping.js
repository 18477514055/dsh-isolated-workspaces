/**
 * 工具分组 —— 纯函数，无副作用，可单独跑测试。
 * ============================================================================
 *
 * 分两类：
 *   ① MCP 工具：从工具名解析 `mcp__<serverName>__<rawName>`（内核硬编码的确定性规则）
 *   ② 其它工具：查登记表 catalog，未命中落进"未归类"
 *
 * ★ 为什么 MCP 能零猜测解析：
 *   dsh-mcp-client 的 publicToolName() 保证模型看到的工具名是
 *   `mcp__${serverName}__${rawName}`；只有长度超 64 或含非法字符时，
 *   才在**末尾**追加 12 位哈希后缀 —— serverName 段永远在开头且不含 `__`。
 *   （证据：_证据-内核源码/dsh-mcp-client.index.js:96-104）
 *
 * ★ 为什么非 MCP 必须靠登记表：
 *   ctx.tools.register() 不记录注册者（dsh-tools.index.js:2974-2983），
 *   从公开 API 拿不到"这个工具属于哪个插件"。所以只能查表 + 兜底。
 */

/** serverName 的合法字符与长度（与内核 SERVER_NAME_PATTERN 一致）。 */
const MCP_PREFIX_RE = /^mcp__([A-Za-z0-9_-]{1,32})__/

/** 未归类组的固定 id。永远存在，且不允许被隐藏。 */
export const UNGROUPED_ID = 'ungrouped'

/** MCP 组 id 前缀。 */
export const MCP_PREFIX = 'mcp:'

/** 插件组 id 前缀。 */
export const PLUGIN_PREFIX = 'plugin:'

/**
 * 从工具名解析 MCP serverName。
 * @param {string} toolName - 模型看到的工具名
 * @returns {string|undefined} serverName，不是 MCP 工具时返回 undefined
 */
export function parseMcpServer(toolName) {
  if (typeof toolName !== 'string') return undefined
  const m = MCP_PREFIX_RE.exec(toolName)
  return m ? m[1] : undefined
}

/**
 * 判断一个工具名是不是 MCP 工具。
 * @param {string} toolName
 * @returns {boolean}
 */
export function isMcpTool(toolName) {
  return parseMcpServer(toolName) !== undefined
}

/**
 * 估算一个工具 schema 的字节数（用于界面上显示"关掉这组能省多少"）。
 *
 * ★ 这里刻意用 UTF-8 字节数而不是 token 数：
 *   token 数依模型而变、且没有本地权威分词器；字节数是确定值，不会误导。
 *   界面上再按经验比例给一个 token 估算（见 estimateTokens）。
 *
 * @param {object} schema - 模型可见的 tool schema（{ name, description, parameters }）
 * @returns {number} 字节数
 */
export function schemaBytes(schema) {
  try {
    return Buffer.byteLength(JSON.stringify(schema), 'utf8')
  } catch {
    return 0
  }
}

/**
 * 由字节数粗略估算 token 数。
 *
 * ★ 明确标注为"估算"：中英文混排下 UTF-8 字节与 token 的比例差异很大
 *   （英文约 4 字节/token，中文约 2-3 字节/token）。工具 schema 里
 *   英文占绝对多数（工具名、参数名、描述多为英文），所以取 4。
 *   界面上必须写"约"，不能当成精确值。
 *
 * @param {number} bytes
 * @returns {number} 估算 token 数
 */
export function estimateTokens(bytes) {
  return Math.round(bytes / 4)
}

/**
 * 数一个 schema 的顶层参数个数（用于列表上显示"几个参数"）。
 *
 * ★ 只数 parameters.properties 的键数 —— 不看嵌套。
 *   目的只是给用户一个"这工具复杂不复杂"的直觉，不是精确统计。
 *
 * @param {object} schema
 * @returns {number}
 */
export function countParams(schema) {
  try {
    const props = schema?.parameters?.properties
    return props && typeof props === 'object' ? Object.keys(props).length : 0
  } catch {
    return 0
  }
}

/**
 * 把工具 schema 数组按组归类。
 *
 * @param {Array<{name: string}>} schemas - ctx.tools.schemas() 的结果
 * @param {object} catalog - 登记表 { plugins: { '<包名>': { label?, tools: string[] } } }
 * @returns {{ groups: Array<Group>, byToolName: Map<string, string> }}
 *
 * Group = {
 *   id: string,            // 'mcp:<server>' | 'plugin:<包名>' | 'ungrouped'
 *   kind: 'mcp' | 'plugin' | 'ungrouped',
 *   label: string,         // 界面显示名
 *   toolNames: string[],   // 该组的工具名（保持输入顺序）
 *   bytes: number,         // schema 总字节
 * }
 */
export function groupSchemas(schemas, catalog) {
  const list = Array.isArray(schemas) ? schemas : []
  const plugins = catalog && typeof catalog === 'object' && catalog.plugins ? catalog.plugins : {}

  // 工具名 → 插件包名（先建反查表，避免每个工具都遍历所有插件）
  const toolToPlugin = new Map()
  for (const [pkgName, entry] of Object.entries(plugins)) {
    const tools = Array.isArray(entry?.tools) ? entry.tools : []
    for (const toolName of tools) {
      // 同一个工具被登记到两个插件时，先登记的赢（Object.entries 顺序稳定）
      if (!toolToPlugin.has(toolName)) toolToPlugin.set(toolName, pkgName)
    }
  }

  /** @type {Map<string, Group>} */
  const groups = new Map()
  /** @type {Map<string, string>} 工具名 → 组 id */
  const byToolName = new Map()

  /** 取或建一个组。 */
  function ensure(id, kind, label) {
    let g = groups.get(id)
    if (g === undefined) {
      g = { id, kind, label, toolNames: [], bytes: 0, tools: [] }
      groups.set(id, g)
    }
    return g
  }

  for (const schema of list) {
    const toolName = schema?.name
    if (typeof toolName !== 'string' || toolName === '') continue

    const server = parseMcpServer(toolName)
    let group
    if (server !== undefined) {
      // ① MCP：零猜测
      group = ensure(`${MCP_PREFIX}${server}`, 'mcp', server)
    } else {
      const pkgName = toolToPlugin.get(toolName)
      if (pkgName !== undefined) {
        // ② 登记表命中
        const entry = plugins[pkgName] ?? {}
        const label = typeof entry.label === 'string' && entry.label !== '' ? entry.label : pkgName
        group = ensure(`${PLUGIN_PREFIX}${pkgName}`, 'plugin', label)
      } else {
        // ③ 兜底
        group = ensure(UNGROUPED_ID, 'ungrouped', '未归类')
      }
    }

    const bytes = schemaBytes(schema)
    group.toolNames.push(toolName)
    group.bytes += bytes
    // ★ 第二层（展开到单个工具）要用的明细。description 截断存放，
    //   完整 schema 由 /tool 路由按需返回 —— 列表里塞全部 schema 会把响应撑爆。
    group.tools.push({
      name: toolName,
      description: typeof schema?.description === 'string' ? schema.description : '',
      bytes,
      tokens: estimateTokens(bytes),
      paramCount: countParams(schema),
    })
    byToolName.set(toolName, group.id)
  }

  // 输出顺序：MCP 组按 serverName 字典序 → 插件组按 label 字典序 → 未归类永远最后
  const out = [...groups.values()]
  const kindOrder = { mcp: 0, plugin: 1, ungrouped: 2 }
  out.sort((a, b) => {
    const ka = kindOrder[a.kind] ?? 9
    const kb = kindOrder[b.kind] ?? 9
    if (ka !== kb) return ka - kb
    if (a.id === b.id) return 0
    return a.label < b.label ? -1 : a.label > b.label ? 1 : a.id < b.id ? -1 : 1
  })

  return { groups: out, byToolName }
}

/**
 * 计算当前应当隐藏的工具名集合。
 *
 * ★ 状态语义是 **hidden 列表**（不是 visible 列表）：
 *   新出现的工具默认可见，不会因为"忘了加进白名单"而静默消失。
 *   这与 DECISIONS.md 的 D4 一致。
 *
 * ★ 两个来源**取并集**：
 *   ① 组级：整组被关 ⇒ 组内全部工具隐藏；
 *   ② 工具级：单独关掉某一个工具（hiddenToolNames 参数）。
 *   两者独立存放，所以重开整组不会把之前单独关掉的工具一起放出来。
 *
 * ★ 三条永远不可隐藏的规则（防止把用户自己锁死）：
 *   ① 未归类组**整组**不可隐藏 —— 新装插件带来的未知工具要能被看见；
 *      （但未归类组里的**单个工具**仍可单独关掉，否则无法清理噪音）
 *   ② 本插件自己的工具（若有）不可隐藏；
 *   ③ PTC 传输工具 `run_code` 不可隐藏（内核禁止 restrict 点名它，
 *      且它是 PTC 模式下唯一的调用通道）—— **组级和工具级都拦**。
 *
 * @param {{groups: Array<Group>}} grouped - groupSchemas 的结果
 * @param {Set<string>} hiddenGroupIds - 被用户关闭的组 id
 * @param {Set<string>} [hiddenToolNames] - 被用户单独关闭的工具名
 * @returns {Set<string>} 应当从 schema 列表里剔除的工具名
 */
export function resolveHiddenToolNames(grouped, hiddenGroupIds, hiddenToolNames) {
  const hidden = new Set()

  const groupSet = hiddenGroupIds instanceof Set ? hiddenGroupIds : new Set()
  const toolSet = hiddenToolNames instanceof Set ? hiddenToolNames : new Set()

  // ① 组级
  for (const group of grouped.groups) {
    if (group.kind === 'ungrouped') continue // 规则 ①：整组不可关
    if (!groupSet.has(group.id)) continue
    for (const toolName of group.toolNames) {
      if (toolName === 'run_code') continue // 规则 ③
      hidden.add(toolName)
    }
  }

  // ② 工具级（即使所在组没关，也照样生效）
  for (const toolName of toolSet) {
    if (toolName === 'run_code') continue // 规则 ③
    hidden.add(toolName)
  }

  return hidden
}

/**
 * ★★ 三态解析（唯一真源，2026-11-22 懒加载改造）。
 *
 * 对齐 Alkaid 的 `resident` / `lazy` / `disabled`（调研报告 §5.1）。
 * **判定只在这里写一次** —— 别在 index.js / client.js 再写第二套，
 * 出第二条解析路径必然互踩（报告 §14.1 第 2 条）。
 *
 * | 状态 | 进 `tools` 数组 | 进目录 | 可执行 |
 * |---|---|---|---|
 * | resident | ✅ 完整 schema | — | ✅ |
 * | lazy     | ❌            | ✅ 名字+一句话 | ❌（describe_tool 解锁后才可） |
 * | disabled | ❌            | ❌ | ❌ |
 *
 * ★ 为什么 DSH 里 lazy 不可执行：`dsh-tools:530` 的 `executable()` 只看
 *   `toolSet.view(scope)`，而 restrict 作用在同一处 ⇒ 不可见必然不可执行
 *   （已用 `tools/verify-lazy-exec.mjs` 实证）。
 *   Alkaid 能做到"执行放行集 = resident ∪ lazy"，是它自己的执行层特性，
 *   DSH 复刻不了 —— 所以 DSH 侧的「解锁」必须真的把工具放回 tools。
 *
 * @param {{groups: Array}} grouped - groupSchemas 的结果
 * @param {{hiddenGroups?: Set<string>, hiddenTools?: Set<string>, lazyGroups?: Set<string>, lazyTools?: Set<string>}} modes
 * @returns {{
 *   disabled: Set<string>,   // 完全不出现
 *   lazy: Set<string>,       // 进目录，不进 tools
 *   deny: Set<string>,       // 要从 tools 里拿掉的（= disabled ∪ lazy）
 *   resident: Set<string>,   // 完整进 tools
 * }}
 */
export function resolveToolModes(grouped, modes) {
  const hiddenGroups = modes?.hiddenGroups instanceof Set ? modes.hiddenGroups : new Set()
  const hiddenTools = modes?.hiddenTools instanceof Set ? modes.hiddenTools : new Set()
  const lazyGroups = modes?.lazyGroups instanceof Set ? modes.lazyGroups : new Set()
  const lazyTools = modes?.lazyTools instanceof Set ? modes.lazyTools : new Set()

  /** @type {Map<string, 'resident'|'lazy'|'disabled'>} */
  const byTool = new Map()

  const put = (name, state) => {
    if (name === 'run_code') return // 规则 ③：永远不参与门控
    const prev = byTool.get(name)
    // disabled 最强，其次 lazy，最后 resident
    const rank = { disabled: 3, lazy: 2, resident: 1 }
    if (prev === undefined || rank[state] > rank[prev]) byTool.set(name, state)
  }

  for (const group of Array.isArray(grouped?.groups) ? grouped.groups : []) {
    // 规则 ①：未归类组不可整组关闭，但可以整组设按需吗？
    //   ★ 也不可 —— 未归类里是新装工具的落脚点，整组按需会让它们静默消失。
    const lockable = group.kind !== 'ungrouped'
    const groupDisabled = lockable && hiddenGroups.has(group.id)
    const groupLazy = lockable && lazyGroups.has(group.id)
    for (const name of group.toolNames ?? []) {
      if (groupDisabled) put(name, 'disabled')
      else if (groupLazy) put(name, 'lazy')
      else put(name, 'resident')
    }
  }

  // 工具级覆盖（比组级更细，可以单独把一个工具提成另一档）
  for (const name of hiddenTools) put(name, 'disabled')
  for (const name of lazyTools) put(name, 'lazy')

  const disabled = new Set()
  const lazy = new Set()
  const deny = new Set()
  const resident = new Set()

  for (const [name, state] of byTool) {
    if (state === 'disabled') {
      disabled.add(name)
      deny.add(name)
    } else if (state === 'lazy') {
      lazy.add(name)
      deny.add(name)
    } else {
      resident.add(name)
    }
  }

  return { disabled, lazy, deny, resident }
}

/**
 * ★★ 生成「工具目录」文本（懒加载的目录段，2026-11-22）。
 *
 * 对齐 Alkaid 的两段式目录（调研报告 §5.2）：**目录体积不随按需工具数线性增长**。
 *
 * 本实现用「按组聚合 + 组内截断」控制体积：
 *   - 组内 ≤ `maxNamesPerGroup` 个 → 全部列名
 *   - 组内更多 → 列前 N 个 + 「等 M 个」
 *
 * 为什么必须截断：`mcp:rea` 一个组就有 170 个工具，逐个列名约 8.5K 字符，
 * 而整组按需时完整 schema 是 436 KB —— 截断后目录约 1–2K 字符，
 * 仍然省 99%，但不会把上下文塞满。
 *
 * ★ 纯函数、无 IO ⇒ 可单测；同输入永远同输出（缓存前缀稳定）。
 *
 * @param {{groups: Array}} grouped - groupSchemas 的结果
 * @param {Set<string>} lazyNames - 处于 lazy 状态的工具名
 * @param {{maxNamesPerGroup?: number}} [options]
 * @returns {string} 目录文本；没有按需工具时返回空串
 */
export function buildLazyCatalog(grouped, lazyNames, options) {
  const set = lazyNames instanceof Set ? lazyNames : new Set()
  if (set.size === 0) return ''
  const maxPerGroup = Number.isFinite(options?.maxNamesPerGroup) ? options.maxNamesPerGroup : 8

  const lines = []
  for (const group of Array.isArray(grouped?.groups) ? grouped.groups : []) {
    const lazyInGroup = (group.toolNames ?? []).filter((n) => set.has(n))
    if (lazyInGroup.length === 0) continue

    // ★ 组内按 name 排序 ⇒ 同配置永远同字节（缓存友好）
    const sorted = lazyInGroup.slice().sort()
    const shown = sorted.slice(0, maxPerGroup)
    const rest = sorted.length - shown.length
    const tail = rest > 0 ? `，等 ${rest} 个` : ''
    const head = `${group.label}（${sorted.length} 个）`
    lines.push(`- ${head}：${shown.join(', ')}${tail}`)
  }

  if (lines.length === 0) return ''

  return [
    '【工具目录】以下工具为「按需」，当前不在工具表里、不可直接调用。',
    '需要时先调 describe_tool（传 name 或 names）拿到完整参数，**下一步即可调用**。',
    ...lines,
  ].join('\n')
}

/**
 * 把一个工具 schema 数组按组过滤，并可选地按"常切换的组排到末尾"重排。
 *
 * @param {Array<{name: string}>} schemas - 当前完整 schema 列表
 * @param {Set<string>} hiddenToolNames - 要剔除的工具名
 * @param {object|null} reorderPlan - 重排计划；null = 不重排
 * @returns {Array<{name: string}>} 过滤（可能重排）后的列表
 */
export function applyGate(schemas, hiddenToolNames, reorderPlan) {
  const list = Array.isArray(schemas) ? schemas : []
  const kept = hiddenToolNames && hiddenToolNames.size > 0
    ? list.filter((s) => !hiddenToolNames.has(s?.name))
    : list.slice()

  if (reorderPlan === null || reorderPlan === undefined) return kept
  return reorderSchemas(kept, reorderPlan)
}

/**
 * 按组权重重排工具：权重小的（常驻）在前，权重大的（常切换）在后。
 *
 * ★★ 这个函数必须是**纯函数**，排序键不能依赖 Map 迭代顺序 / 时间 / 随机。
 *   任何顺序抖动 = 每次装配都失效 = 缓存全废（见 docs/03 第 4.1 节）。
 *
 * @param {Array<{name: string}>} schemas
 * @param {{weightOf: (toolName: string) => number}} reorderPlan
 * @returns {Array<{name: string}>}
 */
export function reorderSchemas(schemas, reorderPlan) {
  // 先算好每个工具的权重，避免比较函数里反复调用
  const weighted = schemas.map((schema, index) => ({
    schema,
    weight: reorderPlan.weightOf(schema?.name),
    index,
  }))
  weighted.sort((a, b) => {
    if (a.weight !== b.weight) return a.weight - b.weight
    // 同权重时用工具名做稳定排序（字典序），**不用**输入索引 ——
    // 输入索引依赖 registry 的插入顺序，插件重载后会变。
    const an = typeof a.schema?.name === 'string' ? a.schema.name : ''
    const bn = typeof b.schema?.name === 'string' ? b.schema.name : ''
    if (an !== bn) return an < bn ? -1 : 1
    return a.index - b.index
  })
  return weighted.map((w) => w.schema)
}
