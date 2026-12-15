# Changelog

All notable changes to **`dsh-isolated-workspaces`** are documented in this file.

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
