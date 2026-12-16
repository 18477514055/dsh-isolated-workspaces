# Changelog

All notable changes to **`dsh-isolated-workspaces`** are documented in this file.

## [1.2.1] - 2026-12-16

### Fixed
- **CI 跨平台离线测试**：
  - 新增 `yaml` 作为运行时依赖。`lib/paths.js` 新增 `getYamlModule()`：优先使用 DSH 安装锚点自带的 `yaml`（行为与内核一致），锚点缺失（无 DSH 安装的 macOS/Linux 或 CI runner）时回退到插件自身依赖，两者都不可用才返回 `null` 由调用方降级。`lib/generator.js`、`lib/credentials-ro.js`、`lib/space-doctor.js` 的 YAML 读写改用该入口，不再因缺少 `installAnchor` 直接抛错。
  - `tests/host-audit.mjs` 夹具的目录规范化改用 `fs.realpathSync.native`，与 `lib/paths.js` 的 `canonicalizeDirectory` 同一口径，修复 GitHub Windows runner 上 8.3 短名（`RUNNER~1`）与长名比较不一致导致的两项失败。
  - `.github/workflows/ci.yml`：依赖安装（`npm install --ignore-scripts --legacy-peer-deps --no-package-lock`）提前到 `npm test` 之前，三平台先装 `yaml` 与 React 18 测试依赖再跑离线套件与面板测试。
- 本地复现验证：隐藏 DSH 安装锚点（模拟 Linux CI）下 `npm test` 全套通过；正常环境 `npm test`、`npm run test:panels`（17/17）、`npm pack --dry-run`（79 文件）通过。

## [1.2.0] - 2026-12-16

### Added
- **主界面 AI 编排：12 个单职责工具**（`lib/main-orchestrator-tools.js`）：
  - `workspaces_list` / `workspaces_catalog` / `workspaces_create` / `workspaces_update` / `workspaces_lifecycle` / `workspaces_archive_delete` / `workspaces_templates` / `workspaces_events` / `workspaces_doctor` / `workspaces_sessions` / `workspaces_delegate` / `workspaces_delegate_status`，主界面任意对话都能枚举资产、挑现有模型写白名单、创建/克隆/套模板微调、增量改配置、启停/重载/安全模式、归档/软删除、管理模板、审批事件、体检、检索会话与委托任务。
  - 工具不登记为 Tool Gate 的 `plugin:*` 组，留在 `ungrouped`（模板与存量会话白名单都放行 `ungrouped`），解决新工具被旧白名单集体隐藏的问题；原有三层工具模型（全局接入 → 空间白名单 → 对话选择）不变。
  - 配套按需技能 `dsh-workspace-architect` 自动同步至 `~/.dsh/skills/`。
  - 一次性 `confirmToken` 硬令牌二次确认（删除/软删除/删模板/强关活跃或带定时任务空间；带 TTL、绑定动作与目标）；`workspaces_update` 修改前自动快照。
- **空间体检医生**（`lib/space-doctor.js`，`workspaces_doctor`）：默认只读诊断目录健康、崩溃 `stderr`、硬件占用、失效插件、离线共享 MCP、挂起审批、配置语法（只验 YAML 结构、不执行 `!!js`）与分层凭据概况；报告持久化到 `plugin-data/dsh-isolated-workspaces/doctor-reports/`；仅显式 `autoFix` / 指定动作时执行安全修复并先拍快照；不自动删除新空锁、主界面锁与非空锁。
- **跨空间会话检索与远程委托**（`lib/space-delegate.js`）：
  - `workspaces_sessions`：运行态走 `sessionController.list()`，休眠态多帧 Zstd 解压 `session.v4.jsonl.zstd` + v4 事件解析，支持列表、关键词搜索与摘要读取。
  - `workspaces_delegate` / `workspaces_delegate_status`：`sync`（默认 180s，可调至 600s，超时平滑转异步并返回 `sessionId`）与 `async`；支持新建委托对话或续聊已有 `sessionId`、多空间并行；休眠空间按需拉起且不自动休眠；在目标空间的沙箱、MCP、模型、插件与台账中真实执行并留下会话记录；绝不抢切前端视图；目标空间无跨空间工具，单向委托树防递归。
  - 空间侧 `/internal/delegate/*` 采用 `x-workspace-token`（`timingSafeEqual`）+ 登录 Cookie 双重鉴权。
- **大厅第 5 张独立卡片「变更审批与历史中心」**：审批中心持久化 200 条历史并升格为独立入口卡片。

### Changed
- **7 项体验升级**：
  - 工作空间卡片展示实时进程树硬件指标（RAM MB / CPU% / 进程数 / 运行时长 / 磁盘占用），并带卡片级「启动/进入」「↻ 重载」「⏹ 关闭」「详情」按钮；
  - 模型与提供商管理收口至「空间设置 → 模型与提供商管理」，支持空间专属 Provider 增/改/删，API Key 仅原子写入空间 `.credentials.local.yaml`；`model-guard` 同步过滤官方模型页的越权项；
  - 上下文详情弹窗拉宽至 `min(1680px, 96vw)`；左侧空间列表可直接启动休眠空间；移除空间设置里多余的「项目台账记忆」页签；`skills-guard` 自动放行空间本地非软链自建 Skill。
- **白名单驱动连接器 MCP 行**：原生适配 `0.3.0-rc.2` `@deepseek-ai/dsh-mcp-manager/server`，按 `allowedGroups` 动态初始化/增减；主界面已启用走共享池代理、未启用自动直连、空间独属 MCP 永久保留；空间直连优先、同名共享池代理退让。
- **主界面设置全量同步**：覆盖全部官方 `@deepseek-ai/*` 设置项并兜底 `locale-cache`，托管块 `sandbox-policy`/`approval` 与 `permission.defaultPreset` 联动；写入时剔除外部重复旧条目防反覆盖。
- **兼容 Purge 解包宿主与 ASAR 双布局**：`lib/paths.js`、`lib/host-manager.js`、`lib/index.js`、`tools/patch-desktop.mjs`、`tools/unpatch-desktop.mjs` 自动识别 `resources/app` 与 `app.asar`，解包态幂等修补 `resources/app/lib/{main.js,preload-app.cjs}`，回滚遇外部补丁走 `marker-strip` 保全。

### Fixed
- **Host 生命周期**：按 `agents.turnBoundaryOf` 与按所有者 `jobs.list` 去重判断忙碌，补齐忙碌刷新与延迟休眠复核；重开使旧计时器失效；探测未知不自动停止；忙碌时保护模式切换、重载、界面归档/删除；限制启动日志缓存。
- **跨空间委托**：修复多帧 Zstd、v4 事件、明文精确查找、实际控制器返回结构、超时、等待输入、游标去重与取消错误。
- **编排实现**：创建即启动时重新生成带内部认证的配置；复用保活实例时取消倒计时；克隆不共享独立台账目录；无效直连配置先检查再改名；工具定义使用官方扁平注册契约；回执去除运行登录链接与错误尾部并遮盖常见敏感环境变量。
- **注册表与生成器**：修复模板元数据丢失、局部更新覆盖、独占插件与预设还原及联接边界；修复修后编排工具被旧 Tool Gate 白名单隐藏的问题。
- 修复共享模型编辑器白屏遗留问题，补齐 `PanelErrorBoundary` 与更完整的面板恢复覆盖。

### Tests
- 新增 `tests/main-orchestrator.mjs`（6 项）与 `tests/desktop-suite.mjs`（`npm run test:desktop`：语法 + Node 全套 + React 面板 + P4 补丁副本 + Electron 五套 E2E）。
- 合计：语法 40/40；Node 39 项（P2 4 + P3 3 + V1.1 5 + host-audit 9 + template-e2e 5 + v2-independent-dsh 7 + main-orchestrator 6）；React 面板 17/17；P4 补丁 5/5；Electron P1 5/5、P5 3/3，另重复验证模板 5/5、独立空间 7/7、主编排 6/6。按顶层项计 87 次通过，去重 69 项（不含语法）。
- **未测边界**：完整对话生成/等待/取消在自动化测试中用本地 HTTP + 模拟控制器验证，未调用付费模型；未在其他操作系统复测。

### Docs
- 更新 `README.md`（版本徽章、1.2.0 能力、五张卡片、测试步骤、文档索引）、`docs/架构-工作空间-v1.md`（新增第八节 1.2.0 增量）；新增 `docs/主界面编排与跨空间委托.md` 与 `docs/工作空间修复与实测-20261216.md`。

## [1.1.0] - 2026-12-15

### Added
- **近似独立 DSH + 混合共存架构**：
  - 彻底取消空间侧边栏上半部分（「插件」「插件市场」「连接器」「自动化任务」「更多」）的隐藏限制，所有官方与插件导航项自然展示并仅对本空间生效，侧栏下半部分保持工作区与对话独立；
  - 空间独占插件双向合并保护：支持在空间官方「插件 / 插件市场」独立安装、卸载、启停主界面没有的独占插件，`generateSpaceProfile()` 重载前自动回读保留，绝不洗掉；
  - 检索主界面「存在但未启用」的全部插件（已装未入 `bundles`）与全部已配置但未启用/禁用的 MCP 服务器；
  - MCP 双轨并存与官方 `0.3.0-rc.2` 连接器适配：解除对 `dsh-mcp-connector` 的硬封禁、取消托管块强制清零 `mcp-manager.config.servers`，全面兼容 `@deepseek-ai/dsh-client-ui-connectors`；支持一键将主界面未启用 MCP 导入到本空间独立直连，并与主 Host 共享 MCP 池同名自动退让零冲突；
  - 凭据读写分层升级（`lib/credentials-ro.js`）：读取按「空间私有 `.credentials.local.yaml` > 主界面只读 `.credentials.yaml` > `process.env`」叠加，空间内新增/修改 API Key 或插件 OAuth 记录全部原子落盘至空间私有文件，主界面 100% 零污染；
  - 模型与 Provider 自由追加：支持在白名单防线中自动放行空间自有 Provider。
- **长期常驻、关闭前任务守护与系统托盘右键菜单**：
  - 支持每空间独立开启「长期常驻（后台保活）」与手动自由开关；
  - 关闭空间前自动探测活跃对话回合、后台任务与 `$spaceHome/storages/schedule.json` 中已启用的定时任务，非空时弹窗提醒供选择「强制中断并关闭 / 后台保持 / 取消不关闭」；
  - 桌面增强补丁（`tools/patch-desktop.mjs`）升级至 `patchRevision: 2`：新增系统托盘右键「工作空间」子菜单，实时同步全部空间运行态并支持托盘一键启动、后台启动、切换或关闭；同时支持跨补丁版本自动原地剥离升级与跨 DSH 版本自动刷新原版备份。
- **大厅「变更事件与审批中心」（`lib/events-center.js`）**：
  - 自动扫描主界面移除复用插件、主界面共享 MCP 下线、空间新装独占插件（支持确认保留或从该空间彻底移除）、定时任务常驻提醒、目录丢失与崩溃告警，在大厅集中展示并由用户逐条显式审批执行。
- **全维度模板体系重构与独立「创建模板」向导**：
  - 彻底移除 Electron 不支持的全部 15 处 `window.prompt()`，统一升级为全局 React 自定义输入弹窗 `PromptModal`；
  - 详情页点「存为模板」直接弹窗命名保存全部 12 维配置（含空间独占插件清单、空间直连 MCP、独立 App 设置与 Agent 预设，凭据严格脱敏）；
  - 创建工作空间顶部精简为清爽的「使用工作空间模板」下拉选择框，选中即全量顶替后续所有步骤配置并支持任意微调；
  - 大厅新增独立「创建工作空间模板」3 步向导，免填目录即可直接从头定制并保存通用模板。
- **Fluent 2 桌面级 UI 视觉重塑与 `DESIGN_SYSTEM.md`**：
  - 依据桌面端 UX 与 Fluent 2 语义标度重塑大厅控制台（2×2 卡片、顶部状态统计条、待审批横幅、高对比度微交互与焦点环）。
- **AI 工具与必载技能同步升级**：
  - `workspace_inspect` / `workspace_catalog` / `workspace_whitelist`（新增 `direct_mcp` 维度）与 `dsh-workspace-guide` 全面同步近似独立 DSH 能力。

### Fixed
- **彻底修通「主界面设置同步到工作空间」只部分生效问题**（`lib/generator.js`）：
  - 移出误拦的 `ui-settings-account`，自动覆盖全部官方 `@deepseek-ai/*` 设置项并从桌面 `locale-cache` 兜底同步语言；
  - 同步写入前自动剔除同步块外部重叠的旧手工条目防止反覆盖；
  - 托管块 `sandbox-policy.mode` 与 `approval.policy` 默认回退值与空间 `permission.defaultPreset` 自动联动对齐。
- **修复主界面卸载插件后从空间移除却误转为「空间独占插件」的问题**（`lib/generator.js` / `lib/events-center.js`）：凡曾由空间白名单托管的插件被取消勾选或移除时，无论主界面是否仍保留该依赖，一律彻底移出空间 `package.json` 并安全清理空间 `node_modules` 残留联接。
- **修复共享模型编辑器白屏与多项运行时稳健性问题**（`lib/client.js` / `lib/context-engine.js` / `lib/host-manager.js` / `lib/registry.js`），新增 `PanelBoundary` 错误边界与 `tests/client-panels.mjs`（14 项）+ `tests/host-audit.mjs`（6 项）+ `tests/template-e2e.mjs`（5 项）+ `tests/v2-independent-dsh.mjs`（6 项）回归套件。
- 适配并真机验收 DeepSeek Harness `0.3.0-rc.2`，补充规范 `engines.dsh: ">=0.3.0-rc.1 <0.4.0-0"`。

## [1.0.0] - 2026-12-15

### Added
- **统一侧栏多标签页与工作空间大厅**：
  - 主界面与工作空间统一使用左侧栏「工作空间」入口（空间内带绿点状态标，不遮挡顶栏与右上角官方按键）；
  - 100% 复用官方 `FishLogo` 矢量路径（随明暗主题自动适配）；
  - 工作空间大厅三张卡片：分步创建向导 / 快速创建（含原生系统目录选择器）、快速启动台、六维详情与自愈管理页（克隆、归档、模板 CRUD 与脱敏导入导出、安全模式进入、快照一键回滚、目录重定位）。
- **白名单真隔离内核**：
  - 每空间独立 `web` Host 子进程与独立 `spaceHome`，真卸载未入白名单插件（同时支持官方系统可选插件与社区/自定义插件，宽敞单列两行卡片选择器）；
  - 双层只读凭据映射（主 `.credentials.yaml` 只读热同步，绝不写坏主 home）；
  - 主 Host 共享 MCP 进程池与本地鉴权桥接代理（单份 MCP 进程、L2 代理硬拒、支持 0.3.0-rc.1 `ToolBatchResult` 完整透传）；
  - Windows 零补丁多根 Win32 `WRITE_RESTRICTED` 受限令牌沙箱；
  - 6 层模型白名单防线（含可选子代理模型白名单与 `llm/stream` 兜底拦截）与 Skills 白名单热过滤；
  - 双轨融合内置 `dsh-int-tool-visibility-gate` 与 `dsh-ledger-memory`（外置优先、内置兜底）。
- **两层可编辑上下文引擎**：
  - 「空间必注层」+「单对话独立层」完整分块预览、彩色 Token 预算条、附加目录 `AGENTS.md` 自动合并与内存覆写（不改磁盘原文件）。
- **空间自我认知、必载技能与三层自扩展闭环**：
  - 常驻工作空间身份简报 + 永久强制放行必载技能 `dsh-workspace-guide`（支持在空间设置中追加自定义补充段）；
  - 6 个常驻「工作空间管理」工具（`workspace_inspect` / `workspace_catalog` / `workspace_context` / `workspace_dirs` / `workspace_whitelist` / `workspace_extensions`），支持现场编写并自动入白名单热加载 Skill、轻量 JS 工具（主界面同步可选加载）与完整 DSH 插件。
- **每空间独立 App 设置与双向一键同步**：
  - 空间侧栏明确区分上方「空间设置」与左下角官方「应用设置」；
  - 主界面设置顶栏新增「⇄ 同步设置到工作空间」（记住勾选名单一键推送并自动重载运行中空间）；
  - 空间设置顶栏明确标注「空间独立设置 · <空间名>」，支持「↻ 从主界面同步」与「↺ 恢复默认」。
- **通用插件路由桥接与共享 `plugin-data` 高级列表**：
  - 注入标准空间桥接环境变量并提供 `/plugin-bridge/<key>/*` 鉴权转发通道；
  - 空间设置新增按插件勾选共享主界面 `plugin-data` 目录的高级列表（受安全摘除保护）。
- **双模多视图**：
  - 默认零补丁 `<webview>` 模式开箱即用；
  - 提供一键安装与无损回滚的原生 Electron `WebContentsView` 补丁脚本（支持空间麦克风权限、隐藏自动 `removeChildView` 归还焦点与 IPC 即时重载切端口）。
