/**
 * 实验室按需专业工具发现与分组目录（`lib/lab-catalog.js`）。
 *
 * 覆盖 Q10–Q15、Q47、Q50：
 * - 普通对话默认只看到 1 个极简入口 `workspaces_lab` + 5 行专业分组分类（不常驻全部动作完整 schema）；
 * - 支持 5 种发现路径：中英文按意图搜索、逐层分页翻全目录、按场景拿步骤、检查实例缺口、按准确名称批量载入；
 * - 默认按整个专业分组展开（`discover_dsh` / `build_env` / `assemble_dsh` / `run_observe` / `deliver`）；
 * - 不依赖 Axis（支持动态工具表时自动注册/回收具名分组工具；静态模型或无 Axis 时可通过 `invoke` 直接调用）；
 * - 定义字节与 ÷4 粗估只描述本地 JSON，不代表模型实际用量。
 */

export const LAB_GROUPS = Object.freeze([
  {
    id: 'discover_dsh',
    titleZh: '认识 DSH',
    titleEn: 'Understand DSH',
    summaryZh: '查看官方内核、包依赖、AgentLoop 契约、版本与来源差异',
    summaryEn: 'Inspect official kernel packages, service contracts, versions and source diffs',
    keywords: ['内核', '依赖', '接口', '版本', '差异', '对照', '结构', 'kernel', 'inspect', 'compare', 'dsh', 'agentloop'],
  },
  {
    id: 'build_env',
    titleZh: '构造内部模型工作环境',
    titleEn: 'Build Model Environment',
    summaryZh: '配置或替换自写工具模块、自定义上下文与记忆、模型路由及任务队列通道',
    summaryEn: 'Configure custom tool modules, context/memory adapters, model routes and task queues',
    keywords: ['工具', '上下文', '记忆', '环境', '替换', '模型', '队列', '沙箱', 'tool', 'context', 'memory', 'env', 'sandbox'],
  },
  {
    id: 'assemble_dsh',
    titleZh: '组装和替换 DSH',
    titleEn: 'Assemble & Replace DSH',
    summaryZh: '创建空白/内核工程或主端复现副本、原地登记外部工程、修改源码、快照回滚与替换主循环/调度',
    summaryEn: 'Create blank/kernel or replica labs, attach external projects, edit files, snapshot/restore, replace scheduler/loop',
    keywords: ['创建', '空白', '复现', '副本', '登记', '外部工程', '源码', '修改', '快照', '回滚', '循环', '调度', 'create', 'blank', 'replica', 'attach', 'edit', 'write', 'snapshot', 'restore', 'loop', 'scheduler'],
  },
  {
    id: 'run_observe',
    titleZh: '运行和观察',
    titleEn: 'Run & Observe',
    summaryZh: '多实例启停、生命周期策略、故障日志与进程回收、验证、会话观测与写锁交接',
    summaryEn: 'Start/stop multiple labs, lifecycle policy, logs/process recovery, verify, session bridge and write-lock handoff',
    keywords: ['启动', '停止', '重启', '日志', '进程', '回收', '验证', '测试', '会话', '写锁', '交接', 'start', 'stop', 'restart', 'logs', 'verify', 'session', 'lock', 'recover'],
  },
  {
    id: 'deliver',
    titleZh: '成果交付',
    titleEn: 'Deliver Artifacts',
    summaryZh: '更新构成与交接清单、封装业务 CLI、注册短命令、导回普通空间预检、清理与归档',
    summaryEn: 'Update composition/handoff, package business CLI, register short commands, export to workspace, archive/purge',
    keywords: ['交付', '交接', '构成', 'CLI', '封装', '短命令', '导回', '迁移', '归档', '删除', '清理', '授权', 'deliver', 'handoff', 'cli', 'package', 'export', 'archive', 'delete', 'auth'],
  },
])

const settingsList = { type: 'array', items: { type: 'string', enum: ['locale', 'ui-theme', 'ui-conversation'] } }
const string = { type: 'string' }, bool = { type: 'boolean' }
function byId(name, group, action, write, summaryZh, summaryEn, fields = {}, required = []) {
  return { name, group, action, write, summaryZh, summaryEn,
    parameters: { type: 'object', additionalProperties: false, required: ['id', ...required], properties: { id: string, ...fields } } }
}

export const LAB_TOOLS_CATALOG = Object.freeze([
  // 1. discover_dsh
  {
    name: 'lab_discover_list',
    group: 'discover_dsh',
    action: 'list',
    write: false,
    summaryZh: '列出所有已登记的实验室（含空白/内核/复现/外部工程、草稿与失败状态）',
    summaryEn: 'List all registered labs including drafts, running, failed and attached external projects',
    keywords: ['列表', '查看', 'list', 'labs'],
    parameters: { type: 'object', additionalProperties: false, properties: { includeArchived: { type: 'boolean' } } },
  },
  {
    name: 'lab_discover_inspect',
    group: 'discover_dsh',
    action: 'inspect',
    write: false,
    summaryZh: '查看单个实验室的组成清单、写锁状态、交接说明、产物入口与来源指纹对照',
    summaryEn: 'Inspect lab composition, write lock, author handoff, deliverables and source comparison',
    keywords: ['详情', '组成', '对照', 'inspect', 'composition', 'handoff'],
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
  },
  {
    name: 'lab_discover_compare',
    group: 'discover_dsh',
    action: 'compare',
    write: false,
    summaryZh: '比对实验室副本与参考官方源的文件指纹差异及局限说明',
    summaryEn: 'Compare lab copy file hashes against the reference source with explicit limitations',
    keywords: ['比对', '差异', '指纹', 'compare', 'diff', 'hash'],
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
  },
  {
    name: 'lab_discover_kernel_info',
    group: 'discover_dsh',
    action: 'kernel_info',
    write: false,
    summaryZh: '查看随包最小内核运行时能力、可替换服务契约及本机官方 DSH 起点信息',
    summaryEn: 'Inspect bundled offline minimal kernel runtime contracts and local official DSH starting points',
    keywords: ['内核', '契约', '运行时', 'kernel', 'sdk', 'agentloop'],
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },

  // 2. build_env
  {
    name: 'lab_env_files',
    group: 'build_env',
    action: 'files',
    write: false,
    summaryZh: '分页浏览实验室可编辑目录中的文件（project / desktop / profile）',
    summaryEn: 'List files inside editable lab directories with pagination',
    keywords: ['文件', '目录', 'files', 'list'],
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' }, path: { type: 'string' }, offset: { type: 'integer' } } },
  },
  {
    name: 'lab_env_read',
    group: 'build_env',
    action: 'read',
    write: false,
    summaryZh: '分页读取实验室中任意 UTF-8 源文件并获取内容 SHA-256',
    summaryEn: 'Read a UTF-8 file in the lab and return its SHA-256 hash',
    keywords: ['读取', '源码', 'read', 'source'],
    parameters: { type: 'object', additionalProperties: false, required: ['id', 'path'], properties: { id: { type: 'string' }, path: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' } } },
  },
  {
    name: 'lab_env_write',
    group: 'build_env',
    action: 'write',
    write: true,
    summaryZh: '原子新建或覆写实验室中的模块/工具/上下文/记忆实现（需 expectedHash 防并发覆盖）',
    summaryEn: 'Atomically create or update a file inside the lab using expectedHash optimistic concurrency',
    keywords: ['写入', '工具', '上下文', '记忆', '模块', 'write', 'tool', 'context', 'memory'],
    parameters: { type: 'object', additionalProperties: false, required: ['id', 'path', 'text', 'expectedHash'], properties: { id: { type: 'string' }, path: { type: 'string' }, text: { type: 'string' }, expectedHash: { type: 'string' } } },
  },
  {
    name: 'lab_env_edit',
    group: 'build_env',
    action: 'edit',
    write: true,
    summaryZh: '精确局部替换实验室副本中的源码片段（需唯一匹配与 expectedHash）',
    summaryEn: 'Apply an exact literal fragment replacement inside a lab file',
    keywords: ['编辑', '替换', '修改', 'edit', 'patch', 'replace'],
    parameters: { type: 'object', additionalProperties: false, required: ['id', 'path', 'find', 'text', 'expectedHash'], properties: { id: { type: 'string' }, path: { type: 'string' }, find: { type: 'string' }, text: { type: 'string' }, expectedHash: { type: 'string' } } },
  },

  // 3. assemble_dsh
  {
    name: 'lab_assemble_create',
    group: 'assemble_dsh',
    action: 'create',
    write: true,
    summaryZh: '创建空白工程 blank、离线示例 kernel 或选项复现 replica；target:main 可选插件和非敏感 profileSettings',
    summaryEn: 'Create a new lab from blank project, bundled minimal kernel, or desktop replica',
    keywords: ['新建', '创建', '空白', '内核', '复现', 'create', 'blank', 'kernel', 'replica'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        name: { type: 'string' }, kind: { type: 'string', enum: ['blank', 'kernel', 'replica'] },
        purpose: { type: 'string' }, target: { type: 'string' },
        includeWorkspace: { type: 'boolean' }, sessionBridge: { type: 'boolean' },
        plugins: { type: 'array', items: { type: 'string' } },
        profileSettings: settingsList,
        lifecycle: { type: 'string', enum: ['follow-dsh', 'resident', 'stop-on-idle'] },
      },
    },
  },
  byId('lab_assemble_retry_build', 'assemble_dsh', 'retry_build', true, '按原登记重试失败的副本构建，需 confirmed:true', 'Retry a failed replica build', { confirmed: bool }, ['confirmed']),
  {
    name: 'lab_assemble_attach',
    group: 'assemble_dsh',
    action: 'attach',
    write: true,
    summaryZh: '将本机已有外部开发工程原地登记为实验室（区分受管副本与外部引用，注销不删原件）',
    summaryEn: 'Register an existing local development project as an external lab without deleting originals on removal',
    keywords: ['登记', '外部工程', '原地', 'attach', 'external', 'register'],
    parameters: {
      type: 'object', additionalProperties: false, required: ['name', 'externalPath'],
      properties: {
        name: { type: 'string' }, externalPath: { type: 'string' },
        accessMode: { type: 'string', enum: ['readonly', 'inplace'] },
        purpose: { type: 'string' },
      },
    },
  },
  {
    name: 'lab_assemble_snapshot',
    group: 'assemble_dsh',
    action: 'snapshot',
    write: true,
    summaryZh: '为实验室可编辑树创建带校验和的版本快照（最多 8 份）',
    summaryEn: 'Create a checksummed snapshot of editable lab files',
    keywords: ['快照', '备份', 'snapshot', 'checkpoint'],
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
  },
  {
    name: 'lab_assemble_restore',
    group: 'assemble_dsh',
    action: 'restore',
    write: true,
    summaryZh: '将实验室可编辑树恢复至指定历史快照',
    summaryEn: 'Restore editable lab files from a previous snapshot',
    keywords: ['恢复', '回滚', 'restore', 'rollback'],
    parameters: { type: 'object', additionalProperties: false, required: ['id', 'snapshotId', 'confirmed'], properties: { id: { type: 'string' }, snapshotId: { type: 'string' }, confirmed: { type: 'boolean' } } },
  },
  {
    name: 'lab_assemble_remove_file',
    group: 'assemble_dsh',
    action: 'remove',
    write: true,
    summaryZh: '删除实验室可编辑目录内的指定文件（需 expectedHash 与 confirmed）',
    summaryEn: 'Remove a file inside the lab editable tree',
    keywords: ['删文件', 'remove', 'delete-file'],
    parameters: { type: 'object', additionalProperties: false, required: ['id', 'path', 'expectedHash', 'confirmed'], properties: { id: { type: 'string' }, path: { type: 'string' }, expectedHash: { type: 'string' }, confirmed: { type: 'boolean' } } },
  },

  // 4. run_observe
  byId('lab_run_task', 'run_observe', 'task', true,
    '委托已启动且具备任务接口的实验室；input.prompt 必填，可带工程自定义 JSON 字段。以 task.ok 和 task.result 为准。',
    'Delegate a task to a running project; inspect task.ok and task.result.',
    { input: { type: 'object', required: ['prompt'], properties: { prompt: string, taskId: string, inheritMemory: bool,
      allowedMemoryKeys: { type: 'array', items: string } }, additionalProperties: true } }, ['input']),
  byId('lab_run_queue', 'run_observe', 'queue', true, '处理本间 work/inbox/*.json 文件任务队列，逐条核对 queue.processed', 'Process file jobs and inspect individual results'),
  byId('lab_run_report', 'run_observe', 'report', false, '读取上次验收报告与来源对照（不重新运行）', 'Read last verification and source comparison'),
  {
    name: 'lab_run_start',
    group: 'run_observe',
    action: 'start',
    write: true,
    summaryZh: '启动指定实验室（支持多间实验室同时独立运行，不限制全局仅 1 间）',
    summaryEn: 'Start a lab instance (multiple labs can run concurrently)',
    keywords: ['启动', '运行', 'start', 'launch'],
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
  },
  {
    name: 'lab_run_stop',
    group: 'run_observe',
    action: 'stop',
    write: true,
    summaryZh: '停止运行中的实验室并保留全部文件、日志与快照',
    summaryEn: 'Stop a running lab while retaining all files, logs and snapshots',
    keywords: ['停止', 'stop', 'halt'],
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
  },
  {
    name: 'lab_run_restart',
    group: 'run_observe',
    action: 'restart',
    write: true,
    summaryZh: '重启指定实验室以使源码或配置修改生效',
    summaryEn: 'Restart a lab to pick up source or configuration edits',
    keywords: ['重启', 'restart', 'reload'],
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
  },
  {
    name: 'lab_run_verify',
    group: 'run_observe',
    action: 'verify',
    write: true,
    summaryZh: '验收当前运行实例，核对 run.scope、checks、passed；无验收不算通过，来源对照另查 compare',
    summaryEn: 'Verify the current instance, not a library self-test or source comparison',
    keywords: ['验证', '实测', 'verify', 'test'],
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
  },
  {
    name: 'lab_run_logs',
    group: 'run_observe',
    action: 'logs',
    write: false,
    summaryZh: '查看实验室启动过程、脱敏运行日志与故障信息（内部崩溃时仍可独立读取）',
    summaryEn: 'Inspect redacted startup logs and crash diagnostics even when the lab failed to boot',
    keywords: ['日志', '故障', '崩溃', 'logs', 'crash', 'debug'],
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' }, tail: { type: 'integer' } } },
  },
  {
    name: 'lab_run_lock',
    group: 'run_observe',
    action: 'lock',
    write: true,
    summaryZh: '查看、申请、释放或安全接管单实验室排他写锁（防双写且不永久锁死）',
    summaryEn: 'Inspect, acquire, release or safely take over the per-lab exclusive write lock',
    keywords: ['写锁', '交接', '接管', 'lock', 'handoff', 'takeover'],
    parameters: { type: 'object', additionalProperties: false, required: ['id', 'lockAction'], properties: { id: { type: 'string' }, lockAction: { type: 'string', enum: ['status', 'acquire', 'release', 'takeover'] } } },
  },
  {
    name: 'lab_run_session',
    group: 'run_observe',
    action: 'session',
    write: true,
    summaryZh: '通过会话桥在实验室副本中新建、查看、发送或中止实验会话',
    summaryEn: 'Create, inspect, send or abort a session inside a lab with sessionBridge enabled',
    keywords: ['会话', '对话', 'session', 'chat'],
    parameters: {
      type: 'object', additionalProperties: false, required: ['id', 'sessionAction'],
      properties: { id: { type: 'string' }, sessionAction: { type: 'string', enum: ['create', 'status', 'send', 'abort'] }, model: { type: 'string' }, sessionId: { type: 'string' }, prompt: { type: 'string' } },
    },
  },
  {
    name: 'lab_run_recover',
    group: 'run_observe',
    action: 'recover_process',
    write: true,
    summaryZh: '独立故障保底：核验并精准停止回收该实验室所属残留进程（绝不误杀主端或其他实验室）',
    summaryEn: 'External fallback: verify and stop only residual processes belonging to this lab',
    keywords: ['保底', '回收', '残留', 'recover', 'cleanup', 'kill'],
    parameters: { type: 'object', additionalProperties: false, required: ['id', 'confirmed'], properties: { id: { type: 'string' }, confirmed: { type: 'boolean' } } },
  },

  // 5. deliver
  {
    name: 'lab_deliver_handoff',
    group: 'deliver',
    action: 'set_handoff',
    write: true,
    summaryZh: '更新实验室用途、作者自定义交接说明、产物入口与如实构成清单（composition）',
    summaryEn: 'Update lab purpose, author handoff notes, deliverable entrypoints and honest composition manifest',
    keywords: ['交接', '说明', '构成', 'handoff', 'composition', 'readme'],
    parameters: {
      type: 'object', additionalProperties: false, required: ['id'],
      properties: {
        id: { type: 'string' }, purpose: { type: 'string' }, usageNotes: { type: 'string' },
        deliverables: { type: 'array', items: { type: 'string' } },
        composition: { type: 'object', additionalProperties: false,
          properties: Object.fromEntries(['used', 'modified', 'unknown', 'replaced'].map(k => [k, { type: 'array', items: string }])) },
        lifecycle: { type: 'string', enum: ['follow-dsh', 'resident', 'stop-on-idle'] },
      },
    },
  },
  {
    name: 'lab_deliver_package_cli',
    group: 'deliver',
    action: 'package_cli',
    write: true,
    summaryZh: '将实验室成果封装为独立本地业务 CLI（支持 oneshot/daemon/async/interactive 与短命令/可迁移包）',
    summaryEn: 'Package a lab deliverable into a local business CLI with isolated permissions and optional short command',
    keywords: ['封装', 'CLI', '命令', '打包', 'package', 'cli', 'command'],
    parameters: {
      type: 'object', additionalProperties: false, required: ['id', 'cliName'],
      properties: {
        id: { type: 'string' }, cliName: { type: 'string' }, description: { type: 'string' },
        mode: { type: 'string', enum: ['oneshot', 'daemon', 'async', 'interactive'] },
        entryScript: { type: 'string' }, registerShort: { type: 'boolean' },
        includePaths: { type: 'array', items: string },
        argsSpec: { type: 'array', items: { type: 'object', required: ['name'], properties: { name: string, description: string }, additionalProperties: false } },
      },
    },
  },
  byId('lab_deliver_export_cli', 'deliver', 'export_cli', true, '导出已封装业务命令及依赖到绝对目录', 'Export a portable business CLI bundle', { cliName: string, destDir: string }, ['cliName', 'destDir']),
  byId('lab_deliver_import_cli', 'deliver', 'import_cli', true, '从可信绝对目录重建业务命令，可注册短命令', 'Import a trusted portable CLI bundle', { srcDir: string, registerShort: bool }, ['srcDir']),
  byId('lab_deliver_archive', 'deliver', 'archive', true, '归档登记，需 confirmed:true，不删除工程', 'Archive without deleting files', { confirmed: bool }, ['confirmed']),
  byId('lab_deliver_unarchive', 'deliver', 'unarchive', true, '恢复已归档的登记', 'Unarchive a lab'),
  {
    name: 'lab_deliver_export_space',
    group: 'deliver',
    action: 'export_to_space',
    write: true,
    summaryZh: '导回普通空间：默认只读预检；选择 artifacts 并设置 apply:true、confirmed:true 生成手工采用包，不写目标',
    summaryEn: 'Preflight compatibility, or generate a manual adoption bundle without changing the target',
    keywords: ['导回', '迁移', '普通空间', 'export', 'migrate', 'workspace'],
    parameters: { type: 'object', additionalProperties: false, required: ['id', 'targetSpaceId'], properties: { id: string, targetSpaceId: string, artifacts: settingsList, apply: bool, confirmed: bool } },
  },
  {
    name: 'lab_deliver_cleanup',
    group: 'deliver',
    action: 'cleanup',
    write: true,
    summaryZh: '仅留交付物或释放运行副本先 preview:true 核对清单，keepPaths 相对 work/；执行需 confirmed:true。另支持归档/恢复、保留期和删除',
    summaryEn: 'Run independent cleanup: release runtime copy, archive/unarchive, keep deliverables, set retention or delete managed lab',
    keywords: ['清理', '归档', '删除', '回收', '释放', 'archive', 'delete', 'release', 'retention', 'cleanup'],
    parameters: {
      type: 'object', additionalProperties: false, required: ['id', 'cleanupMode'],
      properties: {
        id: { type: 'string' },
        cleanupMode: { type: 'string', enum: ['release_runtime', 'archive', 'unarchive', 'keep_deliverables', 'delete', 'set_retention'] },
        keepPaths: { type: 'array', items: { type: 'string' } },
        ttlHours: { type: 'integer' },
        preview: bool,
        confirmed: { type: 'boolean' },
      },
    },
  },
])

export const LAB_SCENARIOS = Object.freeze({
  'from-kernel': {
    title: '从最小内核自由构建无桌面 DSH / Build a headless DSH from minimal kernel',
    recommendedGroups: ['assemble_dsh', 'build_env', 'run_observe', 'deliver'],
    steps: [
      '1. 调用 lab_assemble_create({ kind: "kernel", name, purpose }) 创建纯内核实验室（不装官方桌面与官方业务工具）。',
      '2. 停机时 lab_env_read 读 project/LAB-USAGE.md 与 project/lab-entry.mjs。空白工程需另建 project/lab-kernel.json：{"schema":1,"entry":"./lab-entry.mjs"}。先快照；lab_env_write 新建用 expectedHash:"missing"，覆写用读回的 hash。',
      '3. 入口导出 async function createProject({projectDir,workDir,readOnly,createMemoryStore})，返回 {llm,tools,verify}。llm.complete({messages,tools,taskId}) 返回 {text,toolCalls,done}；tools 为 [{name,execute}]。自选 contextAssembler、memoryStore、scheduler 或 agentLoop。只运行可信代码，不是系统沙箱。',
      '4. verify({runTask,getBootManifest,trace}) 返回 {checks:[{name,ok}]}。lab_run_start({id}) 后 lab_run_task({id,input:{prompt:"运行样例"}})，再 lab_run_verify({id})；分开核对实际结果、onDisk/loaded/exposed/invoked 与验收。',
      '官方单轮 + 自写调度：在 createProject(ctx) 内用 const llm=ctx.createLocalModel({port,model})，返回 {officialSingleTurn:await ctx.createOfficialTurn({llm}),scheduler,verify}，不要同时返回 llm 或 agentLoop。按作者说明准备本地模型并核对 modelSource，不将离线样例当成真实模型。',
      '5. lab_deliver_handoff({id,purpose,usageNotes,deliverables,composition:{used,replaced,unknown}}) 标明范围、已知失败及复现方式。',
    ],
  },
  'reproduce-main': {
    title: '复现现用主端副本并验证改动 / Reproduce main app copy and verify edits',
    recommendedGroups: ['discover_dsh', 'assemble_dsh', 'build_env', 'run_observe'],
    steps: [
      '1. lab_assemble_create({kind:"replica",target:"main",includeWorkspace:true,profileSettings:["locale"]}) 复制所选项，不含个人凭据。构建失败查 lab_run_logs，修复来源后 lab_assemble_retry_build({id,confirmed:true})。',
      '2. 停机态先 lab_assemble_snapshot 留快照，再用 lab_env_read / lab_env_edit 修改副本源码或配置。',
      '3. 调用 lab_run_start → lab_run_verify → lab_discover_compare 核对实际变动与局限。',
      '4. 停机后用 lab_assemble_restore 回退。导回先 lab_deliver_export_space({id,targetSpaceId,artifacts:["locale"]}) 核对 preflight；兼容时加 apply:true、confirmed:true 生成采用包，目标空间另行采用和回退。',
    ],
  },
  'attach-external': {
    title: '原地登记已有外部工程 / Attach existing external project',
    recommendedGroups: ['assemble_dsh', 'run_observe', 'deliver'],
    steps: [
      '1. 调用 lab_assemble_attach({ name, externalPath, accessMode: "readonly"|"inplace" }) 原地登记。',
      '2. 仅运行可信工程：readonly 从副本执行，在 lab-kernel.json 的 files 数组列出额外依赖；inplace 在原地执行。入口用相对 .mjs，具体契约见 scenario:from-kernel。',
      '3. 对具备接口的工程用 lab_run_start、lab_run_task 和 lab_run_verify；仅构建工程声明 buildOnly:true。lab_deliver_handoff 记录用法与产物，注销登记不删除外部原件。',
    ],
  },
  'package-cli': {
    title: '将定制实验室封装为外部 Agent 可调用的本地 CLI / Package lab as local CLI',
    recommendedGroups: ['deliver', 'run_observe'],
    steps: [
      '1. 在实验室 project/ 下准备符合业务入口规范的脚本，验证任务可离线运行。',
      '2. 调用 lab_deliver_package_cli({ id, cliName, mode, entryScript, registerShort }) 生成独立业务命令与帮助。',
      '3. lab_deliver_export_cli({id,cliName,destDir}) 导出；在目标实验室用 lab_deliver_import_cli({id,srcDir,registerShort:false}) 重建并实跑。目录均用绝对路径。',
      '4. 外部应用需本人确认，按可核验应用及实验室授权，未核验身份不记忆；业务命令不附带管理权限。',
    ],
  },
  delegate: {
    title: '委托已装配的工程 / Delegate work',
    recommendedGroups: ['discover_dsh', 'run_observe'],
    steps: [
      '1. lab_discover_inspect({id}) 核对作者说明、入口和状态；仅对可信且提供任务接口的工程启动。',
      '2. lab_run_task({id,input:{prompt:"处理样例"}})；静态入口等价为 workspaces_lab({action:"invoke",tool:"lab_run_task",input:{id,input:{prompt:"处理样例"}}})。主端也可用 workspaces_delegate({spaceId:id,prompt:"处理样例"}) 直接同步委托。',
      '3. 文件方式：在 work/inbox/ 投递含 prompt 的 .json，调用 lab_run_queue({id}) 后核对 queue.processed 与 work/outbox/*.result.json。逐项检查失败，不把管理回执当成任务通过。',
      '4. 用 lab_run_report 读上次验收、lab_run_logs 查错误，必要时重新验收。仅处理本间任务，不创建普通空间会话。',
    ],
  },
})

const TOOL_BY_NAME = new Map(LAB_TOOLS_CATALOG.map(t => [t.name, t]))

export function getToolByName(name) {
  return TOOL_BY_NAME.get(String(name || '')) || null
}

/**
 * 极简常驻入口描述（Q11：1 个入口 + 5 行分类，极低常驻 token 占用）。
 */
export function buildCompactEntryDescription() {
  const lines = LAB_GROUPS.map(g => `- ${g.id}: ${g.titleZh}`)
  return [
    '实验室 / Labs（非虚拟机）：discover 按 query/group 翻页，tool 查参数；scenario 看步骤，gap_check 查缺口。',
    'load_group 用 groups 或 names，仅本 Agent；空闲回收或 unload_group。静态调用 invoke 传 tool 和 input。',
    ...lines,
  ].join('\n')
}

/**
 * 5 种发现途径实现（Q12）。
 */
export function discoverCatalog({ query = '', group = '', tool = '', offset = 0, limit = 8 } = {}) {
  if (tool) {
    const found = getToolByName(tool)
    if (!found) return { ok: false, code: 'LAB_UNKNOWN_TOOL' }
    const { name, group, action, write, summaryZh, summaryEn, parameters } = found
    return { ok: true, name, group, action, write, summaryZh, summaryEn, parameters: structuredClone(parameters) }
  }
  const q = String(query || '').trim().toLowerCase()
  const grp = String(group || '').trim()
  let rows = LAB_TOOLS_CATALOG.slice()
  if (grp) rows = rows.filter(r => r.group === grp)
  if (q) {
    const tokens = q.split(/\s+/).filter(Boolean)
    const replaceTool = /(?:替换|换成|自写|自定义).*(?:工具|文件)|(?:工具|文件).*(?:替换|换成|自写|自定义)|(?:replace|custom).*tool/.test(q)
    rows = rows.filter(r => {
      const hay = `${r.name} ${r.group} ${r.action} ${r.summaryZh} ${r.summaryEn} ${(r.keywords || []).join(' ')}`.toLowerCase()
      return tokens.every(tok => hay.includes(tok)) || (replaceTool && ['write', 'edit', 'read'].includes(r.action))
    })
  }
  const start = Math.max(0, Number(offset) || 0)
  const size = Math.max(1, Math.min(50, Number(limit) || 20))
  const slice = rows.slice(start, start + size).map(r => ({
    name: r.name,
    group: r.group,
    action: r.action,
    write: r.write,
    summaryZh: r.summaryZh,
    summaryEn: r.summaryEn,
  }))
  return {
    ok: true,
    total: rows.length,
    offset: start,
    nextOffset: start + slice.length < rows.length ? start + slice.length : null,
    groups: LAB_GROUPS.map(({ id, titleZh, titleEn }) => ({ id, titleZh, titleEn })),
    tools: slice,
  }
}

export function getScenarioGuide(intent = '') {
  const key = String(intent || '').trim().toLowerCase()
  if (key && Object.hasOwn(LAB_SCENARIOS, key)) {
    return { ok: true, scenario: key, ...LAB_SCENARIOS[key] }
  }
  return {
    ok: true,
    availableScenarios: Object.entries(LAB_SCENARIOS).map(([id, s]) => ({
      id,
      title: s.title,
      recommendedGroups: s.recommendedGroups,
    })),
  }
}

export function checkLabGaps(meta, comparison = meta?.lastRun?.comparison) {
  if (!meta || typeof meta !== 'object') return { ok: false, code: 'LAB_UNKNOWN', gaps: [] }
  const gaps = []
  const filled = value => typeof value === 'string' && !!value.trim()
  if (!filled(meta.purpose)) {
    gaps.push({ code: 'MISSING_PURPOSE', group: 'deliver', tool: 'lab_deliver_handoff', message: '尚未填写公开用途（purpose）' })
  }
  if (!filled(meta.handoff?.usageNotes)) {
    gaps.push({ code: 'MISSING_HANDOFF', group: 'deliver', tool: 'lab_deliver_handoff', message: '尚未填写作者交接说明（usageNotes）' })
  }
  if (!Array.isArray(meta.composition?.used) || !meta.composition.used.every(filled)) {
    gaps.push({ code: 'MISSING_COMPOSITION', group: 'deliver', tool: 'lab_deliver_handoff', message: '尚未声明实际构成清单（composition）' })
  }
  if (!filled(meta.projectDir) && !filled(meta.externalPath) && !meta.handoff?.deliverables?.some?.(filled) && !meta.cliEntries?.length) {
    gaps.push({ code: 'MISSING_ENTRY', group: 'deliver', tool: 'lab_deliver_handoff', message: '尚未提供工程位置或成果入口' })
  }
  const documentationComplete = gaps.length === 0
  const run = meta.lastRun
  const stale = run && ['version', 'edits'].some(k => run[k] != null && meta[k] != null && run[k] !== meta[k])
  const checks = Array.isArray(run?.checks) ? run.checks : []
  let verification = 'unverified'
  if (stale) verification = 'stale'
  else if (run?.passed === false || checks.some(c => c?.ok === false)) verification = 'failed'
  else if (run?.passed === true && checks.length && checks.every(c => c?.ok === true)) verification = 'passed'
  if (verification === 'unverified') {
    gaps.push({ code: 'UNVERIFIED', group: 'run_observe', tool: 'lab_run_verify', message: '尚未产生最近一次验证记录' })
  } else if (verification !== 'passed') {
    gaps.push({ code: stale ? 'STALE_VERIFICATION' : 'VERIFICATION_FAILED', group: 'run_observe', tool: 'lab_run_verify', message: stale ? '版本或编辑次数已变，请重新验收' : '上次验收失败，可交接继续修复' })
  }
  if (meta.ownership !== 'external' && (!Array.isArray(meta.snapshots) || meta.snapshots.length === 0)) {
    gaps.push({ code: 'NO_SNAPSHOT', group: 'assemble_dsh', tool: 'lab_assemble_snapshot', message: '尚无历史快照，建议改代码前先留快照' })
  }
  const compared = comparison?.compared !== false && typeof comparison?.matches === 'boolean' &&
    (comparison.compared === true || Object.keys(comparison.probes || {}).length > 0)
  return { ok: true, labId: meta.id, gaps, documentationComplete, canContinue: filled(meta.id) && !meta.deliverablesOnly && !meta.archived,
    verification, verificationPassed: verification === 'passed', compared, matches: compared ? comparison.matches : null,
    readyForHandoff: documentationComplete && verification === 'passed' }
}

/**
 * 展开专业工具组或点名批量载入（Q13：默认按整个专业分组展开）。
 */
export function resolveToolsToExpand({ groups = [], names = [] } = {}) {
  const out = []
  const seen = new Set()
  const add = tool => {
    if (!tool || seen.has(tool.name)) return
    seen.add(tool.name)
    out.push(tool)
  }
  for (const g of Array.isArray(groups) ? groups : []) {
    for (const t of LAB_TOOLS_CATALOG) if (t.group === g) add(t)
  }
  for (const n of Array.isArray(names) ? names : []) {
    add(TOOL_BY_NAME.get(n))
  }
  return out
}

/**
 * 计量工具定义开销（用于 Q50 上下文开销四态实测：UTF-8 字节数与 ÷4 估算 token）。
 */
export function measureToolDefsCost(specs = []) {
  if (!Array.isArray(specs) || specs.length === 0) {
    return { toolCount: 0, utf8Bytes: 0, estimatedTokensDiv4: 0 }
  }
  const serialized = JSON.stringify(specs.map(s => ({
    name: s.name,
    description: s.description,
    parameters: s.parameters,
  })))
  const utf8Bytes = Buffer.byteLength(serialized, 'utf8')
  return {
    toolCount: specs.length,
    utf8Bytes,
    estimatedTokensDiv4: Math.ceil(utf8Bytes / 4),
  }
}
