/**
 * 工作空间常驻身份简报、永久必载技能（dsh-workspace-guide）与空间技能目录同步（Q70 + Q71 + Q75 + Q76）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureDir, writeFileAtomic, safeRemoveDir } from './fs-utils.js'

/** 永久强制放行的工作空间必载技能名（不受 allowedSkills 白名单过滤影响） */
export const MANDATORY_WORKSPACE_SKILL_NAME = 'dsh-workspace-guide'

/** 工作空间管理常驻工具清单（保持 Tool Gate ungrouped 常驻可见） */
export const WORKSPACE_MANAGEMENT_TOOLS = [
  'workspace_inspect',
  'workspace_catalog',
  'workspace_context',
  'workspace_dirs',
  'workspace_whitelist',
  'workspace_extensions',
  'workspace_secret_input',
]

/**
 * 构造常驻系统提示词的极短「工作空间身份简报」（约 120–180 tok，Q70）。
 * @param {object} space 空间记录
 * @param {object} [opts]
 * @param {boolean} [opts.safeMode=false]
 */
export function buildWorkspaceIdentityBrief(space, opts = {}) {
  const name = space?.name || space?.id || '未命名空间'
  const id = space?.id || ''
  const primary = space?.primaryDir || ''
  const extraCount = Array.isArray(space?.extraDirs) ? space.extraDirs.length : 0
  const mcpCount = Array.isArray(space?.allowedGroups)
    ? space.allowedGroups.filter((g) => String(g).startsWith('mcp:')).length
    : 0
  const pluginCount = Array.isArray(space?.plugins) ? space.plugins.length : 0
  const localToolCount = Array.isArray(space?.allowedLocalTools) ? space.allowedLocalTools.length : 0
  const safeTag = opts.safeMode ? '（安全模式：第三方插件已临时禁用）' : ''
  const isIsolated = space?.isolationMode === 'isolated'
  const isoOpts = space?.isolationOptions || {}
  const isolatedPorts = space?.isolatedPorts && typeof space.isolatedPorts === 'object' ? space.isolatedPorts : {}
  const portSummary = Object.entries(isolatedPorts).map(([k, p]) => `${k}:${p}`).join('、')

  const positioningLine = isIsolated
    ? `- 运行模式（【隔离模式】· 零业务进程共享）：完全单开独立空间 Host 进程，所有白名单 MCP（${mcpCount} 组）与插件（${pluginCount} 个）均在本空间独立运行，不与主界面共享任何业务进程；凭据策略为「${isoOpts.credentialsPolicy === 'layered-ro' ? '分层只读回退主凭据' : '极致文件断连（仅本空间私有快照）'}」、资产形态为「${isoOpts.physicalCopyAssets === false ? '轻量软链' : '物理独立副本'}」${portSummary ? `、防冲突独立端口（${portSummary}）` : ''}；多根可读写沙箱（主目录 ${primary}，附加目录 ${extraCount} 个）、轻量扩展工具 ${localToolCount} 个。`
    : `- 运行定位（普通模式 · 近似独立 DSH + 混合共存）：独立空间 Host 进程、多根可读写沙箱（主目录 ${primary}，附加目录 ${extraCount} 个）、分层凭据（空间私有覆写 > 主界面只读回退，绝不污染主界面）、双轨 MCP（主 Host 共享池已放行 ${mcpCount} 组 + 支持本空间直连主界面未启用或空间专属 MCP）、复用主界面插件 ${pluginCount} 个（同时支持在空间官方「插件 / 插件市场 / 连接器 / 自动化任务」独立安装独占扩展且仅对本空间生效）、轻量扩展工具 ${localToolCount} 个。`

  return [
    `[Isolated Workspace Identity]`,
    `你当前运行在 DeepSeek Harness 的${isIsolated ? '【隔离模式】' : ''}独立工作空间「${name}」（ID: ${id}）中${safeTag}。`,
    positioningLine,
    '- 独立大厅：workspace_inspect({section:"main",mainAction:"status"}) 查询主端。仅按用户明确委托在任务内按需 start/stop/restart，可多次；先在对话告知操作和中断影响，随后报告实际结果。只退出主端不等于全部退出；安装扩展、写主配置仍须原有独立审批。',
    `- 空间管理工具（常驻）：workspace_inspect / workspace_catalog / workspace_context / workspace_dirs / workspace_whitelist / workspace_extensions / workspace_secret_input。`,
    `- 必载操作指南：当用户询问当前空间状态、需要检索主界面存在但未启用的插件/MCP/模型并单独连接、为本空间添加专属模型提供商、需要用户安全盲输任意 API Key/密钥（严禁让用户在聊天框粘贴明文密钥），或要求调整本空间目录/上下文/独占扩展时，请调用 skill 加载 \`${MANDATORY_WORKSPACE_SKILL_NAME}\` 获取完整规范，或直接使用上述 \`workspace_*\` 工具（所有修改均会自动保留快照，可一键回滚）。`,
  ].join('\n')
}

/**
 * 生成工作空间默认必载技能 `dsh-workspace-guide/SKILL.md` 的完整内容（含用户可追加段，Q71）。
 * @param {object} space 空间记录
 */
export function buildWorkspaceGuideSkillMarkdown(space) {
  const spaceName = space?.name || space?.id || '当前工作空间'
  const spaceId = space?.id || ''
  const isIsolated = space?.isolationMode === 'isolated'
  const extra = typeof space?.guideSkillExtra === 'string' ? space.guideSkillExtra.trim() : ''

  const lines = [
    '---',
    `name: ${MANDATORY_WORKSPACE_SKILL_NAME}`,
    'description: 当前隔离工作空间的完整操作与三层自扩展指南（查询空间状态、调整目录/上下文/白名单、现场编写并热加载技能/轻量JS工具/完整DSH插件）。在用户要求调整工作空间配置或为当前空间新增能力时使用。',
    '---',
    '',
    `# 工作空间操作与自扩展指南（${spaceName} · ${spaceId}${isIsolated ? ' · 隔离模式' : ''}）`,
    '',
    isIsolated
      ? '你正身处由 `dsh-isolated-workspaces` 管理的 **【隔离模式】** 工作空间：所有白名单 MCP 与插件均独立单开、不与主界面共享任何业务进程；凭据与插件数据默认物理断连，插件配置默认空白启动，仅当用户在空间设置中手动点击同步时才从主界面拉取。'
      : '你正身处由 `dsh-isolated-workspaces` 管理的独立隔离工作空间。以下说明如何安全、高效地查看与调整本空间，以及如何现场为本空间编写并热加载新扩展。',
    '',
    '## 一、7 个常驻工作空间管理工具（支持近似独立 DSH + 混合共存）',
    '',
    '1. **`workspace_inspect`**：查看当前空间的完整配置（主附目录、安全模式、长期常驻状态、复用插件 + 空间独占插件、共享 MCP + 空间直连 MCP、分层凭据摘要、已启用定时任务、模型与子代理白名单、Skills/轻量工具及运行态）。',
    '   `section:"main",mainAction:"status"|"start"|"stop"|"restart"`：独立大厅下仅控制本套主端。在明确委托范围内可按需多次操作，先告知影响，随后报告结果。只退主端不等待活跃对话，可能中断共享请求，不自动重发。安装插件或写主配置仍需单独审批。',
    ...(space?.experienceMode === 'studio' ? [
      '   `section: "roles"` 查看当前角色版本、预设和本空间的冲突；`section: "role_request"` 仅向现有审批中心提交申请。角色偏好不覆盖用户选择，不自行扩权。',
      '   `section:"studio",studioModule:"presets"|"flows"|"knowledge"|"dashboard",studioArgs:{action:"help"}` 可查空间设置中首页与增强模块操作；先看清单和版本，再按明确需求修改，不代替人工审批。',
    ] : []),
    '2. **`workspace_catalog`**：检索主界面全量候选池（**包括主界面已启用与已安装但未启用的插件、已接通与主界面未启用的 MCP 服务器、可用模型、全局 Skills、轻量 JS 工具**），支持关键字过滤，方便单独连接主界面未启用项。',
    '3. **`workspace_context`**：管理两层上下文（`action: "preview" | "set_space_prompt" | "upsert_block" | "remove_block"`，支持 `scope: "space" | "session"`，修改后下一轮立效）。',
    '4. **`workspace_dirs`**：管理多目录边界（`action: "list" | "add" | "remove"`，自动校验真实物理路径并同步更新多根沙箱与工作区列表）。',
    '5. **`workspace_whitelist`**：调整本空间扩展与白名单（`target: "mcp" | "direct_mcp" | "models" | "subagent_models" | "custom_provider" | "skills" | "local_tools" | "plugins" | "shared_data" | "reload"`；其中 `direct_mcp` 可一键把主界面未启用的 MCP 导入到本空间 `mcp-manager` 独立直连且不影响主界面；`custom_provider` 支持直接为本空间 `discover` 拉取模型、`add`/`set` 新增或更新空间专属模型提供商并自动加入白名单、或 `remove` 删除，支持 `apiKeySecretHandle` 盲输消费）。',
    '6. **`workspace_extensions`**：三层自扩展（Skill / 轻量 JS 工具 / 完整 DSH 插件）。**任何向主界面配置的安装、覆盖或删除都必须先通过 DSH 原生审批向用户展示目标与影响并取得明确批准；未批准或审批通道不可用一律拒绝且不写入。** 此外用户也可以直接在空间左侧栏官方「插件 / 插件市场 / 连接器 / 自动化任务」独立安装管理只属于本空间的扩展。',
    '7. **`workspace_secret_input`**：通用盲输密钥工具（`action: "prompt" | "shred" | "shred_all" | "list"`）。任何需要用户输入 API Key、Token、密码或口令的场景（尤其是模型策略不允许在聊天中直接输入密钥时）均可调用 `action: "prompt"` 弹出原生掩码输入框，密钥直接写入受限本地临时文件且**绝不返回原文给模型**；拿到 `secretHandle` 后可直接传给 `workspace_whitelist({ target: "custom_provider", provider: { ..., apiKeySecretHandle } })` 由后端直读并自动粉碎，或由脚本静默读取 `tempFilePath` 应用后立即调用 `action: "shred"` 粉碎。',
    '',
    '## 二、三层自扩展写法模板（主界面写入需用户明确批准；批准后自动入白名单）',
    '',
    '### ① 技能（Skill · 零重启热生效）',
    '- 落盘路径：`C:\\Users\\<用户>\\.dsh\\skills\\<name>\\SKILL.md`（**需先获用户明确批准**；写入主界面技能目录、自动软链入本空间并加入 `allowedSkills`，立即触发 `skills/change`）。',
    '- 调用：`workspace_extensions({ kind: "skill", action: "install", name: "my-skill", content: "---\\nname: my-skill\\ndescription: ...\\n---\\n\\n# 正文" })`。',
    '',
    '### ② 轻量 JS 工具（零重启热生效，最适合快速造小工具）',
    '- 落盘路径：`~/.dsh/plugin-data/dsh-isolated-workspaces/tools/<name>.mjs`（**需先获用户明确批准**；所有空间和主界面共享工具库，新建默认仅自动启用在本空间）。',
    '- 命名规范：2–64 位小写字母开头，仅含 `a-z0-9_-`，禁止使用 `workspace_` / `mcp__` / `ledger_` 前缀。',
    '- 模板代码（纯 ESM，保存前会自动做语法与结构校验，失败自动回滚）：',
    '```js',
    'export default {',
    '  name: "my_helper_tool",',
    '  description: "一句话说明这个工具做什么",',
    '  parameters: {',
    '    type: "object",',
    '    properties: {',
    '      query: { type: "string", description: "输入参数" },',
    '    },',
    '    required: ["query"],',
    '  },',
    '  async execute(args, env) {',
    '    // env 包含 { mode, spaceId, spaceName, primaryDir, extraDirs, mainHome, signal }',
    '    return { ok: true, text: `已处理: ${args.query} (目录: ${env.primaryDir})` }',
    '  },',
    '}',
    '```',
    '- 调用：`workspace_extensions({ kind: "local_tool", action: "install", name: "my_helper_tool", code: "..." })`。',
    '',
    '### ③ 完整 DSH 插件（授权目录 + 用户明确批准后写入主界面 + 本空间自动勾白名单并重载）',
    '- 适用场景：需要前端 UI 槽位、Cordis 钩子、HTTP 路由或复杂多文件逻辑时。',
    '- **写入目录只允许授权的主界面插件库** `C:\\Users\\<用户>\\.dsh\\local-plugins\\<插件名>` 之内；传入的 `dir` 必须严格位于 `~/.dsh/local-plugins/` 内，任意其他绝对路径、目录穿越或符号链接逃逸一律拒绝。',
    '- 推荐直接传 `files: { "package.json": "...", "cordis.patch.yml": "...", "lib/index.js": "..." }` 让工具在默认授权路径 `~/.dsh/local-plugins/<name>` 生成（不要在未授权目录先写文件）。',
    '- 工具会在写任何插件文件与修改主界面清单之前，先通过审批卡向用户展示插件名、目标目录、文件数、写入影响；仅在用户点「允许一次」后才执行。',
    '- 获批后工具才写入主界面 `desktop/package.json` 的 `dependencies` 与 `dsh.profile.bundles`、建立 `node_modules` 链接、自动勾选进本空间 `plugins` 白名单，并在 `autoReload: true` 时重启当前空间 Host（约 2–3 秒，不影响主界面与其他空间；如插件启动报错，可在大厅一键安全模式进入或回滚快照）。',
    '',
    '## 三、行为准则',
    '- 所有修改操作前系统会自动为当前空间留存配置快照，修改完成后请向用户简要汇报改动点，并提醒如需撤销可在空间详情页「回滚上一份配置」或让你撤销。',
    '- 不要直接手工编辑 `<spaceHome>/profiles/web/package.json` 或 `cordis.patch.yml` 的托管块，一律通过 `workspace_*` 工具修改，确保注册表与多根沙箱同步一致。',
  ]

  if (extra) {
    lines.push('', '## 四、本空间用户补充说明', '', extra)
  }

  return `${lines.join('\n')}\n`
}

/**
 * 查找某技能名在主界面或 ~/.agents/skills 下的源目录路径。
 * @param {string} mainHome
 * @param {string} skillName
 * @returns {string | null}
 */
export function locateMainSkillDir(mainHome, skillName) {
  const clean = String(skillName || '').trim()
  if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..')) return null
  const candidates = [
    path.join(path.resolve(mainHome), 'skills', clean),
    path.join(os.homedir(), '.agents', 'skills', clean),
  ]
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'SKILL.md'))) {
        return fs.realpathSync.native(dir)
      }
    } catch {}
  }
  return null
}

const SKILL_COPY_SKIP_DIRS = new Set(['.git', '_backup', 'node_modules', '.DS_Store'])

function copySkillDirSafe(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return 0
  ensureDir(destDir)
  let count = 0
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (SKILL_COPY_SKIP_DIRS.has(ent.name)) continue
    const src = path.join(srcDir, ent.name)
    const dst = path.join(destDir, ent.name)
    try {
      const st = fs.lstatSync(src)
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        count += copySkillDirSafe(src, dst)
      } else if (st.isFile()) {
        fs.copyFileSync(src, dst)
        count++
      }
    } catch {}
  }
  return count
}

/**
 * 同步工作空间的 `<spaceHome>/skills/` 目录：
 * 1. 始终写入最新必载技能 `<spaceHome>/skills/dsh-workspace-guide/SKILL.md`；
 * 2. 普通模式（或关闭物理复制）：将 `allowedSkills` 以 Junction 挂入 `<spaceHome>/skills/<name>`；
 * 3. 隔离模式（开启物理复制）：将 `allowedSkills` 物理复制到 `<spaceHome>/skills/<name>`，免疫主界面修改，仅在 `forceRefresh: true` 时刷新覆盖。
 */
export function syncSpaceSkillsDirectory({ mainHome, spaceHome, space, physicalCopy = null, forceRefresh = false }) {
  if (!spaceHome || !space) return { synced: [], mandatoryPath: null, mode: 'junction' }
  const skillsRoot = path.join(path.resolve(spaceHome), 'skills')
  ensureDir(skillsRoot)

  const usePhysicalCopy = physicalCopy !== null
    ? Boolean(physicalCopy)
    : (space.isolationMode === 'isolated' && space.isolationOptions?.physicalCopyAssets !== false)

  // 1. 写入永久必载技能 dsh-workspace-guide
  const guideDir = path.join(skillsRoot, MANDATORY_WORKSPACE_SKILL_NAME)
  ensureDir(guideDir)
  const guideFile = path.join(guideDir, 'SKILL.md')
  writeFileAtomic(guideFile, buildWorkspaceGuideSkillMarkdown(space))

  // 2. 计算需要从主界面同步进空间的技能列表
  const allowedList = Array.isArray(space.allowedSkills) ? space.allowedSkills : []
  const wantMap = new Map() // skillName -> targetDir
  if (mainHome) {
    for (const sName of allowedList) {
      if (!sName || sName === '*' || sName === MANDATORY_WORKSPACE_SKILL_NAME) continue
      const src = locateMainSkillDir(mainHome, sName)
      if (src) wantMap.set(sName, src)
    }
  }

  const managedMarkerPath = path.join(skillsRoot, '.managed-skills.json')
  let prevManagedCopies = []
  try {
    if (fs.existsSync(managedMarkerPath)) {
      const parsed = JSON.parse(fs.readFileSync(managedMarkerPath, 'utf8'))
      if (Array.isArray(parsed?.copied)) prevManagedCopies = parsed.copied
    }
  } catch {}
  const prevManagedSet = new Set(prevManagedCopies)

  // 3. 清理旧的不再需要的 Junction 与不再允许的托管物理副本（绝不删除用户手工放置的非托管本地技能）
  try {
    for (const ent of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
      if (ent.name === MANDATORY_WORKSPACE_SKILL_NAME || ent.name === '.managed-skills.json') continue
      const abs = path.join(skillsRoot, ent.name)
      try {
        const st = fs.lstatSync(abs)
        if (st.isSymbolicLink() && (!wantMap.has(ent.name) || usePhysicalCopy)) {
          fs.unlinkSync(abs)
        } else if (!st.isSymbolicLink() && st.isDirectory() && prevManagedSet.has(ent.name) && !wantMap.has(ent.name)) {
          safeRemoveDir(abs)
        }
      } catch {}
    }
  } catch {}

  // 4. 创建/更新所需技能（物理复制 或 Junction）
  const synced = [MANDATORY_WORKSPACE_SKILL_NAME]
  const nextManagedCopies = []
  for (const [sName, targetDir] of wantMap.entries()) {
    const dest = path.join(skillsRoot, sName)
    try {
      if (usePhysicalCopy) {
        if (fs.existsSync(dest)) {
          const st = fs.lstatSync(dest)
          if (st.isSymbolicLink()) {
            fs.unlinkSync(dest)
            copySkillDirSafe(targetDir, dest)
          } else if (forceRefresh && prevManagedSet.has(sName)) {
            safeRemoveDir(dest)
            copySkillDirSafe(targetDir, dest)
          }
          // 已有非链接真实目录且非 forceRefresh：保留隔离副本不被主界面覆盖
        } else {
          copySkillDirSafe(targetDir, dest)
        }
        nextManagedCopies.push(sName)
      } else {
        if (fs.existsSync(dest)) {
          const st = fs.lstatSync(dest)
          if (st.isSymbolicLink()) {
            const cur = fs.readlinkSync(dest)
            if (path.resolve(cur) !== path.resolve(targetDir)) {
              fs.unlinkSync(dest)
              fs.symlinkSync(targetDir, dest, 'junction')
            }
          } else if (prevManagedSet.has(sName)) {
            // 从隔离物理副本切回普通软链模式
            safeRemoveDir(dest)
            fs.symlinkSync(targetDir, dest, 'junction')
          }
        } else {
          fs.symlinkSync(targetDir, dest, 'junction')
        }
      }
      synced.push(sName)
    } catch {
      // 忽略单个技能同步失败
    }
  }

  try {
    if (nextManagedCopies.length > 0) {
      writeFileAtomic(managedMarkerPath, JSON.stringify({ copied: nextManagedCopies.sort(), updatedAt: new Date().toISOString() }, null, 2))
    } else if (fs.existsSync(managedMarkerPath)) {
      fs.unlinkSync(managedMarkerPath)
    }
  } catch {}

  return { synced, mandatoryPath: guideFile, mode: usePhysicalCopy ? 'physical-copy' : 'junction' }
}
