# dsh-isolated-workspaces

> **DeepSeek Harness (DSH) 多工作空间白名单隔离插件** — 为不同项目或任务创建彼此隔离的独立工作空间，支持单窗口多标签页并行、真卸载级插件隔离、主 Host 共享 MCP 池、双层只读凭据、Windows 零补丁多根沙箱、两层可编辑上下文、空间自我认知与三层自扩展，以及每空间独立 App 设置与一键双向同步。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![DSH Compatibility](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1%20%3C0.4.0-16a34a.svg)](https://github.com/18477514055/dsh-isolated-workspaces)
[![Platform](https://img.shields.io/badge/Platform-Windows%20First%20%7C%20macOS%20%7C%20Linux-64748b.svg)](#兼容性与平台支持)

---

## 核心特性

### 1. 统一侧栏多标签页与工作空间大厅
- **零遮挡统一入口**：主界面与所有工作空间统一使用左侧栏同一个「**工作空间**」按钮（空间内带绿点状态标，不侵占 Windows 40px 标题栏，也不遮挡右上角官方按键）。
- **多空间并行切换**：点击「工作空间」拉出切换列表（主界面 / 已打开空间标签页，含空闲绿灯、任务蓝脉冲、悬停 `↻` 重载与 `×` 关闭、右键菜单 / 打开工作空间大厅）；支持关标签延迟保活与任务运行中弹窗保护。
- **工作空间大厅**：复用官方桌面端 `FishLogo` 矢量图标（随明暗主题自动适配），内置三张核心卡片——**创建工作空间**（3 步向导 + 快速创建 + 原生目录选择器）、**选择工作空间**（实时运行态快速启动台）、**查看详情页**（六维总览、克隆、归档、模板导出/导入、一键回滚与目录重定位）。

### 2. 白名单真隔离 + 共享资源零重复开销
- **独立空间 Host 子进程**：每个工作空间运行在独立的 `dsh --profile web` 子进程与独立 `spaceHome`（`~/.dsh/workspaces/<id>`），实现**真插件加载/卸载**（支持官方可选扩展包与社区/自定义插件）、独立会话历史与独立 `DSH_AGENTS_HOME`（彻底堵死 `~/.agents` 穿透）。
- **双层只读凭据映射**：无锁热同步主界面 `.credentials.yaml` 且严格 `writable: false`，绝不污染主界面凭据；仅本空间 Web 鉴权落盘到空间本地 `.credentials.local.yaml`。
- **主 Host 共享 MCP 进程池**：所有 MCP 服务器只在主 Host 跑一份，各空间通过本地回环 + 空间独立密钥令牌的鉴权代理复用（透传多模态内容，并在代理层做第一道物理级 L2 白名单硬拦截）。
- **Windows 零补丁多根 Win32 沙箱**：一个主目录 + 多个附加目录全部平等可读写；通过纯 Cordis 服务替换实现 Windows 多 SID `WRITE_RESTRICTED` 进程沙箱，**无需改 `app.asar` 即可免疫 DSH 升级**，且权限模式交由每个对话自主控制。

### 3. 四维白名单、三层门控与两层可编辑上下文
- **模型白名单 6 层联防**：支持为每个空间指定允许的模型白名单、默认模型与「是否允许子代理使用白名单内其他模型」，并在 `llm/stream` waterfall 做兜底强拦截，中途踢出当前模型自动安全回退。
- **工具三层门控与项目台账双轨融合**：内置打包 `dsh-int-tool-visibility-gate` 与 `dsh-ledger-memory` 并支持同步更新，运行时遵循**「外置优先、内置兜底」**（未装外部插件自动启用内置版，已装则无缝叠加）。
- **两层可编辑上下文引擎**：
  - **空间必注层**：常驻工作空间身份简报 + 多目录清单 + 空间系统指令 + 自动合并所有附加目录的 `AGENTS.md` / `CLAUDE.md` + 自定义必注块；
  - **单对话独立层**：按 `sessionId` 持久化、下一轮立效；支持彩色 Token 预算条、按来源分块预览、开关禁用与内存覆写（**绝不修改磁盘原文件**）。

### 4. 空间自我认知、永久必载 Skill 与三层自扩展闭环
- **常驻身份简报 + 必载技能 `dsh-workspace-guide`**：空间内对话始终知晓自己身处隔离工作空间及其目录/白名单边界，永久放行 `dsh-workspace-guide` 操作指南技能（可在空间设置查看全文并追加本空间自定义补充段）。
- **6 个「工作空间管理」常驻工具**（在工具可见性门控中归入独立分组「工作空间管理」，默认常驻，修改前自动留存快照可回滚）：
  - `workspace_inspect`：查询本空间概况、目录、四维白名单与扩展运行态
  - `workspace_catalog`：查询主界面插件 / MCP / 模型 / Skills / 轻量工具候选池
  - `workspace_context`：查看与修改空间指令、空间必注层与单对话上下文块
  - `workspace_dirs`：查看、添加或移除附加工作目录
  - `workspace_whitelist`：热调整 MCP / 模型 / 子代理模型 / Skills / 插件 / 轻量工具 / 共享数据白名单及触发重载
  - `workspace_extensions`：三层自扩展闭环（所有产物统一落回主界面正常路径并**自动勾进本空间白名单**）：
    1. **Skill 技能**（落 `~/.dsh/skills/<name>/SKILL.md`，零重启热生效）
    2. **轻量 JS 工具**（落 `~/.dsh/plugin-data/dsh-isolated-workspaces/tools/<name>.mjs`，保存前语法与导出校验、坏代码自动回滚，零重启热生效；主界面也可在全局设置中按需勾选启用）
    3. **完整 DSH 插件**（语法预检后自动写入主界面 `desktop/package.json` 并勾进本空间白名单重载，异常支持安全模式进入或一键回滚）

### 5. 独立 App 设置双向同步 & 插件桥接/数据共享
- **每空间完全独立的官方 App 设置**：空间左侧上方为「**空间设置**」（管隔离规则），左下角保留官方「**应用设置**」（管本空间独立的主题、字号、语言、对话展示、快捷键、Agent 预设与插件设置），顶部明确标注 `空间独立设置 · <空间名>`。
- **双向一键同步**：
  - 在**主界面**设置弹窗顶栏点击 **「⇄ 同步设置到工作空间」**，可勾选目标工作空间名单（自动记住）一键推送主界面最新设置与 `.agent-presets` 预设，并自动重载运行中的目标空间立即生效；
  - 在**工作空间**设置弹窗顶栏也可随时点击 **「↻ 从主界面同步」** 或 **「↺ 恢复默认」**。
- **通用主 Host 插件路由桥接 + `plugin-data` 高级共享列表**：
  - 空间子进程注入标准桥接环境变量（`DSH_WORKSPACES_MODE=space`、`DSH_WORKSPACES_BRIDGE_URL`、`DSH_WORKSPACES_BRIDGE_TOKEN`、`DSH_WORKSPACES_SPACE_ID`），支持单端口常驻代理类插件（如 `dsh-opencode-pool`）以从属模式零冲突复用主界面代理与数据；
  - 空间设置提供高级勾选列表，可按插件通过受安全保护的目录联接共享主界面 `plugin-data/<pkg>`（删除空间绝不误删主界面文件）。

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

### 可选：一键启用原生 Electron `WebContentsView` 桌面增强补丁

- **零补丁开箱即用**：默认无需修改 `app.asar`，自动通过 `<webview>` 模式并行运行多个隔离空间。
- **原生 `WebContentsView` 增强模式（推荐用于空间内语音麦克风录音与更顺滑的切页体验）**：先完全退出 DSH 桌面端后执行：

```powershell
# 查看当前补丁状态与 Electron Fuse #4 检测（只读）
node tools/patch-desktop.mjs --status

# 一键安装补丁（自动整份备份原 app.asar 到 _backup/app.asar.orig 并记录 SHA-256）
node tools/patch-desktop.mjs

# 一键无损回滚（校验 SHA-256 逐字节还原）
node tools/unpatch-desktop.mjs
```

---

## 兼容性与平台支持

- **DeepSeek Harness**：`>=0.3.0-rc.1 <0.4.0`
- **Node.js**：`>=20.0.0`
- **操作系统**：Windows 桌面端一等公民实测保障（原生 Win32 多根受限令牌沙箱 + 原生目录选择器）；macOS / Linux 尽力兼容。
- **内置语言**：简体中文（`zh`）/ English（`en`）。

---

## 自动化测试

所有测试均在系统临时目录隔离运行，**不会修改你的 `~/.dsh` 与官方安装目录**：

```powershell
# 运行纯 Node 离线验证套件（P2 共享池与防线 + P3 上下文与台账 + V1.1 专项）
npm test

# 使用 DSH 内置 Electron Node 运行时执行真机全栈测试（P1 / P5）
$env:ELECTRON_RUN_AS_NODE="1"
$exe = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe"
& $exe --expose-internals tests/p1-verify.mjs
& $exe tests/p5-full-e2e.mjs
```

---

## 架构文档

- [架构设计文档 v1](docs/架构-工作空间-v1.md)
- [变更日志 CHANGELOG](CHANGELOG.md)

## License

[MIT](./LICENSE)
