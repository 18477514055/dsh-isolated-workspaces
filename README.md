# dsh-isolated-workspaces

> **DeepSeek Harness (DSH) 多工作空间插件** — 普通模式复用主界面插件与共享 MCP 池，隔离模式使用独立插件副本、独立凭据与独立端口；主界面提供空间编排、跨空间委托与团队任务看板，空间内提供独立的会话、配置与自扩展能力。

[![npm version](https://img.shields.io/badge/npm-v1.4.0-cb3837.svg)](https://www.npmjs.com/package/dsh-isolated-workspaces)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![DSH Compatibility](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1%20%3C0.4.0-16a34a.svg)](https://github.com/18477514055/dsh-isolated-workspaces)
[![Platform](https://img.shields.io/badge/Platform-Windows%20First%20%7C%20macOS%20%7C%20Linux-64748b.svg)](#兼容性与平台支持)

---

## 核心特性

### 双模式工作空间

- **普通模式（默认）与隔离模式双轨**：普通模式复用主界面插件配置与共享 MCP 池；隔离模式使用独立插件副本、独立凭据快照与独立端口（`18800+`，智能避让 `playwright` 用户目录与 `dsh-opencode-pool`），不注入桥接令牌、不挂载共享 MCP 代理，运行期凭据完全不读取主界面文件。创建时可展开 6 项隔离高级选项，支持普通 ⇄ 隔离双向平滑迁移。
- **近似独立 DSH + 混合共存**：空间内完整保留官方侧栏「插件 / 插件市场 / 连接器 / 自动化任务 / 更多」与「应用设置」，所有操作只作用于当前空间；在主界面插件市场安装的独占插件重载后自动回读保留，绝不污染主界面。
- **多根沙箱与独立 App 设置**：一个主目录 + 多个附加目录全部平等可写（Windows 原生 Win32 受限令牌沙箱）；每空间独立保存官方 App 设置（含 `permission.defaultPreset` 与托管 `sandbox-policy` / `approval` 块联动对齐、`ui-settings-account` 与 `locale` 回退同步、防外部旧条目反覆盖）。
- **MCP 双轨并存**：主界面已启用的 MCP 走主 Host 共享池（省内存）；主界面未启用的可一键导入本空间独立直连；空间直连与共享池同名时直连优先、共享池自动退让零冲突；仅当主界面仍实际启用 `dsh-mcp-connector` 时才读取其旧存储，迁移至官方连接器后的历史记录不会污染 MCP 列表。空间设置中清晰展示「共享池已生效 X 个（Y 工具）」与独立直连数量。
- **分层凭据保护**：空间私有 `.credentials.local.yaml` 优先，主界面 `.credentials.yaml` 只读回退，主界面 100% 零写入；支持从主界面增量（保留空间私有 Key）或全量同步凭据快照。
- **内置盲输密钥保险箱**：`lib/secret-vault.js` 通过 Windows 原生掩码输入框采集任意 API Key / Token / 密码，由后端直接写入受限本地临时文件，**原文绝不回显给模型或写入日志**；返回不透明 `secretHandle`（`sec_...`）。消费即自动零覆写粉碎，支持 30–900 秒 TTL（默认 300 秒）自动销毁、进程退出 / 插件卸载清理以及显式 `shred`。主界面 `workspaces_secret_input`、空间内 `workspace_secret_input` 与 `apiKeySecretHandle` / `credentialSecretHandle` 参数全链路打通。

### 模型与提供商管理

- **六层模型白名单防线** + 空间专属模型提供商自由增 / 改 / 删（「空间设置 → 模型与提供商管理」或空间官方设置）。
- **官方设置新增模型自动归属**：在空间官方「设置 → 模型」新增、编辑或删除的提供商，会自动归属为空间专属提供商、加入本空间模型白名单并热同步到界面，无需重载；删除同步清理，重载与配置再生成零丢失。
- **拉取模型与搜索勾选**：空间设置自定义提供商表单提供 API Key 显隐切换、**「↻ 拉取模型」**（优先调用 DSH 官方 `discoverModels`，内置 OpenAI / Anthropic / Gemini HTTP 兜底，复用空间私有已存 Key）以及带 `ctx` / `out` 容量徽章、搜索、全选 / 清空的候选模型面板；保存时默认自动将模型加入白名单（`autoWhitelist` 可关）。

### 主界面 AI 编排与跨空间团队

- **21 个单职责主界面编排工具**（常驻 `ungrouped`，已有会话与新会话直接可见，通过官方 Schema 校验）：`workspaces_list`、`workspaces_catalog`、`workspaces_create`、`workspaces_update`、`workspaces_lifecycle`、`workspaces_archive_delete`、`workspaces_templates`、`workspaces_events`、`workspaces_doctor`、`workspaces_sessions`、`workspaces_delegate`、`workspaces_delegate_status`、`workspaces_snapshots`、`workspaces_in_space_dirs`、`workspaces_context`、`workspaces_tool_gate`、`workspaces_ledger`、`workspaces_local_tools`、`workspaces_app_settings`、`workspaces_team_tasks`、`workspaces_secret_input`。
- **像人一样编排**：`workspaces_update` 支持对任意已有空间的全维度配置做增量增 / 删 / 替换定制（修改前自动快照）、`applyTemplateName` 用模板覆盖设置；`workspaces_create` / `update` 从主界面现有全量模型池挑选白名单；`workspaces_app_settings` 可读写空间官方 App 设置、管理空间私有凭据（支持盲输密钥句柄、不回显明文）；`workspaces_secret_input` 支持 `prompt` / `shred` / `shred_all` / `list`。
- **硬令牌二次确认**：删除空间、强制关闭活跃或带定时任务的空间、删除模板，首次调用只返回待确认摘要与一次性 `confirmToken`（带 TTL），必须携带同一令牌二次调用才执行；软删除仅移入回收区，不删项目代码与台账。
- **跨空间会话与远程委托**：`workspaces_sessions` 支持运行态 + 休眠态（Node 原生 Zstd 解压 `session.v4.jsonl.zstd`，支持多帧）的跨空间会话列表、关键词搜索与配置；`workspaces_delegate` 支持同步 / 异步、新建 / 续聊 / 分叉，按目标空间白名单选模（续聊强保原模型不变），支持思考强度、Agent 预设、权限预设、计划模式、团队模式、单对话禁用工具组 / 工具、单对话提示词与上下文块；支持批量并行 `tasks[]`、`steer` 插队、`wait_any` / `wait_all`、角色别名 `roster` 与分级 `respond`（权限审批永不静默放行）；休眠空间按需拉起且不自动休眠、绝不抢切前端视图。
- **跨空间团队看板**：持久化角色别名、共享任务板（`blockedBy` 依赖、就绪筛选、乐观锁、归档）与全局 / 按空间覆写的编排策略；拒绝未知依赖与循环，超 500 项只清理最早且未被引用的归档项。
- **空间内 7 个常驻管理工具**：`workspace_inspect`、`workspace_catalog`、`workspace_context`、`workspace_dirs`、`workspace_whitelist`、`workspace_extensions`、`workspace_secret_input`。`workspace_whitelist` 支持 `custom_provider` 的 `discover` / `add` / `set` / `remove` 全闭环；`workspace_extensions` 可安装 Skill / 轻量 JS 工具 / 完整插件三层自扩展。
- **主界面写入安全边界**：向主界面安装、覆盖或删除 Skill / 轻量工具 / 插件前，必须通过 DSH 原生 `approval` 服务取得用户「允许一次」的明确批准（拒绝、取消、不可用或缺少审批服务一律 fail-closed 且零写入）；插件只能写入 `~/.dsh/local-plugins/` 授权目录，`..` 穿越与符号链接 / Junction 逃逸一律拒绝，相对路径在请求审批与落盘前预校验。
- **12 维全量模板**：捕获 / 保存 / 套用 / 脱敏导出；套用模板到已有空间覆盖全部配置与独立官方 App 设置 / Agent 预设（跨模式平滑迁移、清理模板外旧插件），严格保留原空间绑定目录、历史会话与项目台账，覆盖前自动留快照。
- **两层可编辑上下文引擎 & 项目台账双轨融合**：内置打包 `dsh-int-tool-visibility-gate` 与 `dsh-ledger-memory`（外置优先、内置兜底）；支持空间必注层 + 单对话独立层预览与内存覆写（不改原文件），单对话提示词 / 额外上下文块 / 来源覆写 / L3 工具禁用均通过运行态校验。
- **预设切换器**：检测到外置 `dsh-agent-preset-swap` 时自动让位；未安装时在空间输入框右侧启用内置切换器，展示内置 / 插件 / 自定义来源、完整说明与构成 YAML，支持已聊会话热切、一键设为空间默认模式。

### 大厅、审批中心与运行守护

- **七张核心功能卡**：
  - **创建工作空间**：3 步向导 / 快速创建 / 原生系统目录选择器；顶部「使用工作空间模板」下拉选中即顶替后续配置，可直接创建或进入下一步微调。
  - **快速进入空间**：实时运行态启动台，一键进入或安全模式启动。
  - **管理与配置工作空间**：详情总览、长期常驻开关、手动启停 / 重载、存为模板、克隆、归档、快照回滚与目录重定位；下拉可直接启动休眠空间。
  - **创建工作空间模板**：独立 3 步模板向导，无需先建空间。
  - **变更审批与历史中心**：待处理事件与最多 200 条持久化历史，覆盖主界面删插件影响复用空间、共享 MCP 下线转直连、空间新装独占插件确认、定时任务提醒、目录丢失、运行崩溃等。
  - **空间体检医生**：默认只读诊断（目录健康、崩溃 stderr、硬件占用、失效插件、离线共享 MCP、挂起审批、YAML 结构、凭据概况、隔离模式 4 维专项），仅显式 `autoFix` 或用户同意才安全修复并留快照；报告持久化可查历史。
  - **跨空间团队看板**：角色别名、共享任务板、全局与单空间策略覆写。
- **崩溃诊断与恢复**：启动超时默认 90 秒（`config.bootTimeoutMs` 可配），超时 / 启动失败等真实终止原因 `terminationReason` 保留，不再被 exit 回调改写为「意外退出 SIGKILL」；只有真实 `crashed` 且带失败信息才生成崩溃告警，告警提供「**重新启动空间**」主操作与「回滚上一份快照 / 忽略」次操作，并隐藏运行链接与 stderr 尾部敏感内容；重载 / 停止等待真实退出（SIGTERM → 4 秒 → SIGKILL → 再等 4 秒），并发启动会等待旧实例停止完成。
- **硬件指标与任务守护**：空间卡片展示实时进程树 RAM（MB）/ CPU（%）/ 进程数 / 运行时长 / 磁盘占用；每空间可开「长期常驻（后台保活）」，关闭存在活跃对话、后台 Jobs 或已启用定时任务（`schedule.json`）的空间时自动弹窗列出明细并拦截。
- **系统托盘菜单**（桌面增强补丁）：Windows 托盘右键动态展示全部空间及运行态圆点，支持启动并打开、后台启动、切换窗口或关闭（同样走任务守护）。
- **Fluent 2 桌面级界面**（见 [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)）：绑定 DSH 亮 / 暗主题语义变量，零原生 `window.prompt()`，统一自定义模态弹窗（回车确认 / Esc 取消）。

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
- **操作系统**：Windows 桌面端一等公民实测保障（原生 Win32 多根受限令牌沙箱、原生目录选择器、盲输密钥弹窗与系统托盘菜单）；macOS / Linux 尽力兼容（盲输密钥弹窗当前仅 Windows）。
- **内置语言**：简体中文（`zh`）/ English（`en`）。
- 自动适配 `app.asar` 与 dsh-purge-community 解包宿主（`resources/app`）两种安装布局。

---

## 自动化测试

所有测试均在系统临时目录隔离运行，**不会修改你的 `~/.dsh` 与官方安装目录**：

```powershell
# 安装开发依赖（npm run test:panels 与 test:desktop 需要 React 18 测试渲染依赖）
npm install

# 运行 Node 验证套件（含主界面编排、多帧 Zstd 会话、盲输密钥保险箱与空间专属提供商等，建议 Node 24）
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
- [变更日志 CHANGELOG](CHANGELOG.md)

## License

[MIT](./LICENSE)
