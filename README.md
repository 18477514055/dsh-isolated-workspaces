# dsh-isolated-workspaces

> **DeepSeek Harness (DSH) 多工作空间隔离与混合共存插件** — 让每个工作空间近似等同于一个独立的 DeepSeek Harness：既能零冗余复用主界面插件与共享 MCP 池，又支持在空间内自由安装独占插件、直连主界面未启用或空间专属 MCP、分层读写局部凭据、配置独立自动化任务与长期常驻保活，并配有系统托盘快捷开关、大厅变更审批中心与全维度模板体系。

[![npm version](https://img.shields.io/badge/npm-v1.1.0-cb3837.svg)](https://www.npmjs.com/package/dsh-isolated-workspaces)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![DSH Compatibility](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1%20%3C0.4.0-16a34a.svg)](https://github.com/18477514055/dsh-isolated-workspaces)
[![Platform](https://img.shields.io/badge/Platform-Windows%20First%20%7C%20macOS%20%7C%20Linux-64748b.svg)](#兼容性与平台支持)

---

## 核心特性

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
- **四张核心功能卡**：
  - **创建工作空间**：支持 3 步向导 / 快速创建 / 原生系统目录选择器；顶部提供极简「使用工作空间模板」下拉选择，**选中即自动顶替后续全部步骤配置**，可直接创建或进入下一步自由微调。
  - **快速进入空间**：实时运行态启动台，一键进入或安全模式启动。
  - **管理与配置工作空间**：六维详情总览、长期常驻开关、手动启停、一键「存为模板」、克隆（完整复刻独占插件与直连 MCP）、归档、快照回滚与目录重定位。
  - **创建工作空间模板**：独立 3 步模板向导，无需先创建工作空间即可直接定制并保存通用模板。
- **大厅「变更事件与审批中心」**：自动扫描并汇总跨主界面与各空间的联动事件（主界面删插件影响复用空间、主界面共享 MCP 下线可一键转本空间直连、空间新装独占插件确认保留或彻底移除、空间启用定时任务提醒开启长期常驻、目录丢失、运行崩溃告警等），全部交由用户显式审批处理。
- **长期常驻与后台/定时任务关闭守护**：每空间支持独立开启「长期常驻（后台保活）」与手动开关；关闭存在活跃对话、后台任务或已启用定时任务（`schedule.json`）的空间时，自动弹窗列出明细供选择「强制中断并关闭 / 后台继续运行 / 取消不关闭」。
- **系统托盘右键菜单自由开关**（桌面增强补丁）：在 Windows 系统托盘图标右键菜单中动态展示所有工作空间及其运行态圆点，支持直接启动并打开、后台启动、切换窗口或关闭空间（关闭同样走任务守护弹窗）。

### 3. 多根沙箱、模型自由追加、两层上下文与 AI 自扩展闭环
- **Windows 零补丁多根 Win32 沙箱**：一个主目录 + 多个附加目录全部平等可读写；支持每空间独立 App 设置（含 `permission.defaultPreset` 与托管块 `sandbox-policy`/`approval` 自动联动对齐、`ui-settings-account` 与 `locale` 兜底全量同步、防外部旧条目反覆盖）。
- **模型白名单 6 层联防 + 空间自有 Provider 追加**：既支持按白名单精细限制主界面复用模型与子代理模型，又允许空间在官方「设置 → 模型」中独立追加本空间专属 Provider。
- **两层可编辑上下文引擎 & 项目台账双轨融合**：内置打包 `dsh-int-tool-visibility-gate` 与 `dsh-ledger-memory`（外置优先、内置兜底），支持空间必注层 + 单对话独立层预览与内存覆写（绝不改原文件）。
- **空间自我认知、必载技能与 6 个常驻管理工具**：永久放行 `dsh-workspace-guide`；内置 `workspace_inspect` / `workspace_catalog` / `workspace_context` / `workspace_dirs` / `workspace_whitelist`（含 `direct_mcp` 一键直连主界面未启用 MCP）/ `workspace_extensions`（Skill / 轻量 JS 工具 / 完整插件三层自扩展）。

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
# 运行纯 Node 离线验证套件（P2 / P3 / V1.1 / host-audit / template-e2e / v2-independent-dsh）
npm test

# 运行 React 18 前端面板与弹窗交互测试（14 项）
npm run test:panels

# 使用 DSH 内置 Electron Node 运行时执行真机全栈 E2E 测试
$env:ELECTRON_RUN_AS_NODE="1"
$exe = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe"
& $exe tests/template-e2e.mjs
& $exe tests/v2-independent-dsh.mjs
& $exe tests/p5-full-e2e.mjs
```

---

## 文档索引

- [设计系统规范 DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)
- [架构设计文档 v1](docs/架构-工作空间-v1.md)
- [变更日志 CHANGELOG](CHANGELOG.md)

## License

[MIT](./LICENSE)
