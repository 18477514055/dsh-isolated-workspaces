# dsh-isolated-workspaces

> **DeepSeek Harness (DSH) 多工作空间插件** — 普通模式可以复用主界面插件与共享 MCP 池，隔离模式可使用独立的插件副本与凭据。主界面提供空间管理、跨空间委托与团队任务看板。

[![npm version](https://img.shields.io/badge/npm-v1.3.2-cb3837.svg)](https://www.npmjs.com/package/dsh-isolated-workspaces)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![DSH Compatibility](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1%20%3C0.4.0-16a34a.svg)](https://github.com/18477514055/dsh-isolated-workspaces)
[![Platform](https://img.shields.io/badge/Platform-Windows%20First%20%7C%20macOS%20%7C%20Linux-64748b.svg)](#兼容性与平台支持)

---

## 核心特性

### 0. 1.3.2 最新：主界面写入审批与目录边界加固 + 残留 MCP 过滤
- **向主界面安装 / 覆盖 / 删除扩展前必须取得用户明确批准（fail-closed）**：`workspace_extensions` 的 `skill`（写入 `~/.dsh/skills`）、`local_tool`（写入共享轻量工具库）、`plugin`（写入插件文件并注册进主界面 `desktop/package.json` 的 `dependencies` 与 `dsh.profile.bundles`、建立 `node_modules` 链接）以及带 `deleteFromMain: true` 的删除操作，都会先通过 DSH 原生 `approval` 服务在当前工具调用上弹出审批卡，展示目标路径与影响。只有用户点「允许一次」（`allowed-once`）才继续；用户拒绝、取消、通道不可用、缺少审批服务或发起 Agent 时一律拒绝且不产生任何写入（`list` 与仅改本空间白名单的操作不受影响）。
- **插件文件写入限制在授权目录**：`kind: "plugin"` 的目标目录必须严格位于主界面插件库 `~/.dsh/local-plugins/` 之内（默认 `~/.dsh/local-plugins/<插件名>`）；任意绝对路径、`..` 目录穿越、以及通过已有符号链接 / Junction 指向授权目录之外的路径一律拒绝。所有计划写入的相对路径在请求审批与任何落盘之前完成边界校验，插件名在写文件前校验。
- **修复已卸载 `dsh-mcp-connector` 的历史残留污染**：仅当主界面 `profiles/desktop/package.json` 的 `dsh.profile.bundles` 仍实际包含 `dsh-mcp-connector`（或无该清单的旧环境）时才补充扫描 `storages/mcp_connector.json`；迁移到官方连接器后的旧记录（如重复的 `mcp-playwright`、`GitHub` 等）不再出现在空间 MCP 白名单。
- **共享池 / 直连生效状态清晰化**：空间设置的 MCP 列表顶部显示绿色「共享池已生效 X 个（Y 工具）」（隔离空间显示「已生效」），下方独立直连区标明「已独立直连 N 个」并说明上方已勾选项走共享池生效，避免把 0 个独立直连误认为没有生效。
- **配套文档与提示更新**：`dsh-workspace-guide` 技能与 `workspace_extensions` 工具说明已同步审批要求、授权目录与目录逃逸拒绝规则。

### 0. 1.3.1 新增与修复：模板覆盖已有空间、共享 MCP 代理容错与白名单分区清晰化
- **用模板覆盖已有工作空间设置（人类 UI + AI 编排工具双开放）**：
  - 大厅「管理与配置工作空间 → 详情页」与空间内「空间设置 → 空间详情与状态」均新增「📋 套用模板覆盖设置」入口，可将任意已保存模板的全 12 维配置与独立官方 App 设置 / Agent 预设覆盖到已有空间（跨普通 / 隔离模式自动平滑迁移，彻底清理模板外旧插件）；**严格保留原空间的绑定目录、历史对话与项目台账，覆盖前自动留一份配置快照供随时回滚**。
  - 主界面 AI 工具全面同步开放：`workspaces_update` 新增 `applyTemplateName` / `applyTemplateAppSettings`（支持先模板覆盖再在同一次调用中叠加任意微调参数），`workspaces_templates` 新增 `action: "apply_to_space"`。
- **根治普通模式共享 MCP 代理断链与白名单分区混淆**：
  - 主 Host 共享 MCP 代理地址解析升级为 4 级兜底（`webServer.getOrigin()` → `port`/`listenedPort` → 主控 HTTP 请求 `Host` 头观测缓存 → 告警日志），空间侧同步支持 `DSH_WORKSPACES_BRIDGE_URL`/`TOKEN` 环境变量兜底。
  - 空间侧 `buildTriStateView` 新增主界面已配置 MCP 与空间已选 `mcp:*` 兜底展示；空间设置「工具与 MCP 白名单」拆分为**「MCP 服务器白名单」**与**「内置与插件工具组白名单（非 MCP · 高级开关）」**两个独立分区，配中文说明并在共享代理未连通时提供一键重载恢复提示。

### 0.1 1.3.0 新增：普通 / 隔离双模式、20 个编排工具、跨空间团队看板与预设切换
- **普通模式（默认）与隔离模式双轨**：普通模式复用主界面插件配置与共享 MCP 池；隔离模式使用独立的插件副本、独立凭据快照与独立端口（`18800+`，智能避让 `playwright` 用户目录与 `dsh-opencode-pool`），不注入桥接令牌、不挂载共享 MCP 代理，凭据可在运行期完全不读取主界面文件。创建时可展开 6 项隔离高级选项，并支持两种模式双向平滑迁移。
- **主界面 20 个单职责编排工具**：在 1.2.0 的 12 个工具基础上，新增 `workspaces_snapshots`、`workspaces_in_space_dirs`、`workspaces_context`、`workspaces_tool_gate`、`workspaces_ledger`、`workspaces_local_tools`、`workspaces_app_settings` 与 `workspaces_team_tasks`。`workspaces_delegate` 与 `workspaces_sessions({ action: "configure" })` 对齐输入框底栏的全部运行态开关：模型与思考强度、Agent 预设、权限预设、计划模式、团队模式、单对话禁用工具、单对话提示词与上下文块；`workspaces_catalog` 输出精确的内置工具分组。
- **跨空间智能体团队**：`workspaces_delegate` 支持批量并行 `tasks[]`、`steer` 插队、`fork`、`rename`、`archive` 与角色别名；`wait_any` / `wait_all` / `roster` / `respond` 按审批级别回应（权限审批永不静默放行）。大厅新增第 7 张「跨空间团队看板」卡片，管理角色、任务依赖、共享任务板（乐观锁，拒绝未知依赖与循环）及全局 / 单空间策略。
- **内置预设切换器**：自动检测外置 `dsh-agent-preset-swap`，未安装时在空间输入框右侧启用内置切换器（展示内置、插件、自定义来源与完整说明、构成及 YAML 详情），支持已聊会话热切与一键设为空间默认模式。
- **空间专属凭据与 App 设置**：`workspaces_app_settings` 可读写空间官方 App 设置（如 `permission.defaultPreset`）并自动联动托管沙箱 / 审批块；`credentials_status` 只返回脱敏键名摘要，`set_space_credential` 仅原子写入空间私有 `.credentials.local.yaml`，不碰主界面凭据、不回显明文。
- **本轮修复**：内置工具分组名大小写对齐（`Read` / `Write` / `Edit` / `PowerShell` / `Subagent` / `Skill` 等不再误落 `builtin:core`）；新建空间默认白名单改为 7 个核心组；`input-required` 回执补齐已产出的助手正文，`respond` 支持 `waitSeconds` 自动等待续跑收尾；单对话工具门控兼容两种入参格式并与外置门控共存生效；单对话上下文引擎正式支持 `sessionPrompt`、`customBlocks` / `extraBlocks` 与 `mergeOverrides`。

单条委托、批量委托的每一项和会话 `configure` 均支持 `contextBlocks`：省略保留原有块，传数组替换，传 `[]` 清空。单独修改禁用工具不会清空延迟加载设置。

### 0.1 1.2.0 新增：主界面 AI 编排、空间体检医生与跨空间委托
- **12 个单职责主编排工具（始终可在主界面会话中调用）**：`workspaces_list` / `workspaces_catalog` / `workspaces_create` / `workspaces_update` / `workspaces_lifecycle` / `workspaces_archive_delete` / `workspaces_templates` / `workspaces_events` / `workspaces_doctor` / `workspaces_sessions` / `workspaces_delegate` / `workspaces_delegate_status`。它们不编入需在白名单里放行的插件组，而是留在 `ungrouped`，所以**已有会话与套用模板的新会话都能直接看到**；主界面任意对话都能像人一样按需枚举资产、挑选现有模型写白名单、定制创建/微调空间、启停/重载、归档与软删除（软删除只进回收区，永远不碰项目代码与台账）。
  - 配套按需技能 `dsh-workspace-architect`（自动同步至 `~/.dsh/skills/`），说明调查资产池、挑最小够用白名单、处理 `confirmToken` 与委托协作的流程。
  - **硬令牌二次确认**：删除空间、强制关闭活跃或带定时任务的空间、删除模板，首次调用只返回待确认摘要与一次性 `confirmToken`（带 TTL），必须带同一 `confirmToken` 二次调用才执行。
  - 每次 `workspaces_update` 修改前自动拍配置快照，可一键回滚。
- **空间体检医生（`workspaces_doctor`）**：默认只读诊断 —— 目录健康、崩溃 `stderr`、硬件占用告警、失效插件、离线共享 MCP、挂起审批、配置语法（只做 YAML 结构校验，不执行 `!!js` 表达式）、分层凭据概况，输出结构化报告；仅在显式 `autoFix: true` 或指定修复动作，或用户同意时才执行安全修复，修复前自动快照。新空锁、主界面锁与非空锁不会自动删除。
- **跨空间会话检索（`workspaces_sessions`）**：运行态读 `sessionController.list()`，休眠态用 Node 原生 Zstd 解压 `$spaceHome/sessions/**/session.v4.jsonl.zstd`（支持多帧），列出、关键词搜索并摘要读取任意空间的对话（含休眠空间）。
- **跨空间远程委托（`workspaces_delegate` / `workspaces_delegate_status`）**：向任意工作空间派发任务，任务真正跑在目标空间的沙箱、MCP、模型、插件与台账里，并在目标空间的会话列表留下真实记录。支持 `sync`（默认 180s，可调至 600s，超时平滑转异步并返回 `sessionId`）与 `async`，支持新建委托对话或传入已有 `sessionId` 续聊，支持多空间并行；休眠空间会按需自动拉起且不自动休眠；**绝不抢切前端视图**。目标空间没有跨空间总控工具，天然形成单向委托树。
- **7 项体验升级**：审批中心持久化 200 条历史并升格为大厅第 5 张独立卡片；工作空间卡片展示实时进程树硬件指标（RAM MB / CPU% / 进程数 / 运行时长 / 磁盘占用）及卡片级「启动/进入」「↻ 重载」「⏹ 关闭」「详情」；模型与提供商管理收口到「空间设置 → 模型与提供商管理」（API Key 仅原子写 `.credentials.local.yaml`）；上下文详情弹窗加宽到 `min(1680px, 96vw)`；左侧空间列表可直接启动休眠空间；移除空间设置里多余的「项目台账记忆」页签；`skills-guard` 自动放行空间本地非软链自建 Skill。
- **稳定性修复**：按 `agents.turnBoundaryOf` 与 `jobs.list` 精确判断忙碌并补齐延迟休眠复核（探测未知不自动停止，忙碌时保护模式切换/重载/归档）；委托链路支持多帧 Zstd、v4 事件、精确查找与游标去重；注册表修复模板元数据丢失、局部更新覆盖与独占插件/预设还原；`collect` 回执去除运行登录链接并遮盖常见敏感环境变量；同时兼容 Purge 解包宿主（`resources/app`）与 `app.asar` 双布局。

### 1. 近似独立 DSH + 混合共存（放开侧栏上半部分，仅隔离工作区与对话）
- **完整保留侧边栏上半部分**：空间内自然展示官方「**插件**」「**插件市场**」「**连接器**」「**自动化任务**」「**更多**」及左下角「**应用设置**」，全部操作仅作用于当前工作空间（`$spaceHome`），绝不污染主界面；侧栏下半部分严格仅保留本空间独立的工作区与对话历史。
- **空间独占插件双向合并**：既可在「空间设置」里勾选复用主界面已有插件（包括**主界面已安装但未启用的插件**与全部官方内置可选包），也可以直接在空间官方「插件 / 插件市场」安装、卸载、启停**主界面没有的独占插件**——重载空间时自动回读合并，**绝不洗掉空间独占插件**。
- **MCP 双轨并存 + 适配官方连接器**：全面放开空间原生 `mcp-manager` 并原生兼容官方 `0.3.0-rc.2` 连接器插件（`@deepseek-ai/dsh-client-ui-connectors`）与 `dsh-mcp-connector`：
  - 主界面已接通的 MCP 优先走主 Host 共享池（省内存不重复拉进程）；
  - 主界面「存在但未启用」的 MCP 可在「空间设置 → 工具与 MCP」一键导入到本空间独立直连（不影响主界面开关）；
  - 空间直连与主 Host 共享池若存在同名服务器，**空间独立直连自动优先，共享池代理自动退让跳过，零工具名冲突**。
- **分层凭据保护（空间局部覆写 > 主界面只读回退）**：无锁热同步主界面 `.credentials.yaml`（主界面 100% 零写入、零加锁）；在空间内新增/修改的任何 API Key 或插件 OAuth 凭据全部原子落盘至空间私有 `.credentials.local.yaml`，仅对本空间生效。

### 2. 工作空间大厅控制台、审批中心与系统托盘快捷开关
- **Fluent 2 桌面级视觉体系**（见 [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)）：深度绑定 DSH 亮/暗双主题语义变量，零原生 `window.prompt()`，全站统一自定义模态弹窗（支持回车确认与 Esc 取消）。
- **七张核心功能卡**：
  - **创建工作空间**：支持 3 步向导 / 快速创建 / 原生系统目录选择器；顶部提供极简「使用工作空间模板」下拉选择，**选中即自动顶替后续全部步骤配置**，可直接创建或进入下一步自由微调。
  - **快速进入空间**：实时运行态启动台，一键进入或安全模式启动。
  - **管理与配置工作空间**：六维详情总览、长期常驻开关、手动启停、一键「存为模板」、克隆（完整复刻独占插件与直连 MCP）、归档、快照回滚与目录重定位。
  - **创建工作空间模板**：独立 3 步模板向导，无需先创建工作空间即可直接定制并保存通用模板。
  - **变更审批与历史中心**：升格为第 5 张独立入口卡片，可查看待处理事件与持久化历史（最多 200 条）。
  - **空间体检医生**：查看诊断结果和历史报告。
  - **跨空间团队看板**：管理角色、任务依赖和编排策略。前置任务必须存在且不能形成循环。任务超过 500 条时，只清理最早且未被引用的归档项；只查归档任务可指定 `status: "archived"`。
- **大厅「变更事件与审批中心」**：自动扫描并汇总跨主界面与各空间的联动事件（主界面删插件影响复用空间、主界面共享 MCP 下线可一键转本空间直连、空间新装独占插件确认保留或彻底移除、空间启用定时任务提醒开启长期常驻、目录丢失、运行崩溃告警等），全部交由用户显式审批处理。
- **长期常驻与后台/定时任务关闭守护**：每空间支持独立开启「长期常驻（后台保活）」与手动开关；关闭存在活跃对话、后台任务或已启用定时任务（`schedule.json`）的空间时，自动弹窗列出明细供选择「强制中断并关闭 / 后台继续运行 / 取消不关闭」。
- **系统托盘右键菜单自由开关**（桌面增强补丁）：在 Windows 系统托盘图标右键菜单中动态展示所有工作空间及其运行态圆点，支持直接启动并打开、后台启动、切换窗口或关闭空间（关闭同样走任务守护弹窗）。

### 3. 多根沙箱、模型自由追加、两层上下文与 AI 自扩展闭环
- **Windows 零补丁多根 Win32 沙箱**：一个主目录 + 多个附加目录全部平等可读写；支持每空间独立 App 设置（含 `permission.defaultPreset` 与托管块 `sandbox-policy`/`approval` 自动联动对齐、`ui-settings-account` 与 `locale` 兜底全量同步、防外部旧条目反覆盖）。
- **模型白名单 6 层联防 + 空间自有 Provider 追加**：既支持按白名单精细限制主界面复用模型与子代理模型，又允许空间在官方「设置 → 模型」中独立追加本空间专属 Provider。
- **两层可编辑上下文引擎 & 项目台账双轨融合**：内置打包 `dsh-int-tool-visibility-gate` 与 `dsh-ledger-memory`（外置优先、内置兜底），支持空间必注层 + 单对话独立层预览与内存覆写（绝不改原文件）。
- **空间自我认知、必载技能与 6 个常驻管理工具**：永久放行 `dsh-workspace-guide`；内置 `workspace_inspect` / `workspace_catalog` / `workspace_context` / `workspace_dirs` / `workspace_whitelist`（含 `direct_mcp` 一键直连主界面未启用 MCP）/ `workspace_extensions`（Skill / 轻量 JS 工具 / 完整插件三层自扩展；向主界面安装扩展需用户明确批准，插件写入仅限 `~/.dsh/local-plugins/`）。

---

## 安装与使用

### 方式一：通过 npm / DSH 插件管理安装（推荐）

在 DeepSeek Harness 中搜索并安装 `dsh-isolated-workspaces`，或在 `~/.dsh/profiles/desktop` 目录执行：

```bash
pnpm add dsh-isolated-workspaces
```

### 方式二：从 GitHub 仓库源码安装到本机桌面端

```powershell
git clone https://github.com/18477514055/dsh-isolated-workspaces.git
cd dsh-isolated-workspaces

# 一键安装到 ~/.dsh/profiles/desktop（自动备份原 package.json 并建立联接）
node tools/install-to-desktop.mjs

# 如需卸载还原
node tools/install-to-desktop.mjs --uninstall
```

重启 DSH 桌面端后，左侧栏即出现「**工作空间**」入口。

### 可选：一键启用原生 Electron `WebContentsView` + 系统托盘菜单补丁

- **零补丁开箱即用**：默认无需修改 `app.asar`，自动通过 `<webview>` 模式并行运行多个工作空间。
- **原生 `WebContentsView` + 系统托盘右键工作空间菜单增强模式**：先完全退出 DSH 桌面端后执行：

```powershell
# 查看当前补丁状态与 Electron Fuse #4 检测（只读）
node tools/patch-desktop.mjs --status

# 一键安装或自动原地升级补丁至最新版本（自动整份备份原 app.asar 到 _backup/app.asar.orig 并记录 SHA-256）
node tools/patch-desktop.mjs

# 一键无损回滚（校验 SHA-256 逐字节还原）
node tools/unpatch-desktop.mjs
```

---

## 兼容性与平台支持

- **DeepSeek Harness**：`>=0.3.0-rc.1 <0.4.0-0`（已真机适配并验收至 `0.3.0-rc.2`）
- **Node.js**：`>=20.0.0`
- **操作系统**：Windows 桌面端一等公民实测保障（原生 Win32 多根受限令牌沙箱、原生目录选择器与系统托盘菜单）；macOS / Linux 尽力兼容。
- **内置语言**：简体中文（`zh`）/ English（`en`）。

---

## 自动化测试

所有测试均在系统临时目录隔离运行，**不会修改你的 `~/.dsh` 与官方安装目录**：

```powershell
# 安装开发依赖（npm run test:panels 与 test:desktop 需要 React 18 测试渲染依赖）
npm install

# 运行 Node 验证套件（含主界面编排和多帧 Zstd 会话，建议 Node 24）
npm test

# 运行 React 18 前端面板与弹窗交互测试（需要 devDependencies）
npm run test:panels

# Windows 完整验收：语法、以上两套、补丁副本回滚、Electron 双空间与全栈 E2E
# 需本机 DSH 桌面安装、可读的 ASAR 副本及 vendor 上游校验源；任一步失败即退出。
npm run test:desktop
```

---

## 文档索引

- [设计系统规范 DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)
- [架构设计文档 v1](docs/架构-工作空间-v1.md)
- [主界面编排与跨空间委托](docs/主界面编排与跨空间委托.md)
- [1.2.0 修复与实测记录](docs/工作空间修复与实测-20261216.md)
- [变更日志 CHANGELOG](CHANGELOG.md)

## License

[MIT](./LICENSE)
