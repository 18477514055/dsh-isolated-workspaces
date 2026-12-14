# Changelog

All notable changes to **`dsh-isolated-workspaces`** are documented in this file.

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
