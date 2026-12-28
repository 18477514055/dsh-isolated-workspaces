# Changelog

All notable changes to **`dsh-isolated-workspaces`** are documented in this file.

## [2.0.0] - 2026-12-29

### 中文

**从 1.8 升级前请注意：** 会话中枢、项目台账和旧版工具门控不再随工作空间插件捆绑发布。要继续使用配套功能，请单独安装并核对 `dsh-session-axis`、`dsh-ledger-memory`，在需要的实例里启用。不要按旧包名安装同名第三方包。更新工作空间插件不会替你安装配套插件。建议升级前备份工作空间设置，待在途任务结束后再重启。

- **实验室**：从大厅首页创建桌面副本、最小运行环境或空白工程，也可以登记已有工程。支持多间独立启停、任务与文件队列、快照、验收报告和 CLI 交付。主界面与获准空间可通过 `workspaces_lab` 操作；外部应用按身份与实验室单独授权。桌面副本需要受支持的 Windows 解包安装。实验室不是虚拟机，验收结论只覆盖实际测试的行为。
- **大厅与设置**：在同一处查看各实例运行情况、会话提醒和异常，侧栏快捷列表可点整行。快速创建、详细定制、套用模板和复制已有空间共用一套设置；向已有空间应用模板时先预览增量，不覆盖目录、权限或运行方式。
- **协作与权限**：分别控制一个空间可以向外发起什么操作、允许别人对它做什么。普通和隔离模式与协作权限分开。角色、知识、工作流等逐项启用，续聊保留角色，新建和分叉默认不带角色。
- **资源中心**：按资源类型与来源查找插件、MCP 和技能，区分共享接入与独立副本。改进连接器重连、改名识别、共享设置同步、稳定端口复用、更新预览与版本回退。自动更新默认关闭。
- **监测与恢复**：按实例汇总故障、审批和配置冲突；区分操作已执行与恢复已验证。增加运行趋势、依赖与模块健康检查、脱敏报告，以及桌面增强状态检查和经确认的维护入口。

### English

**Upgrading from 1.8:** Session Hub, the project ledger and the old tool gate are no longer bundled. For companion features, install verified copies of `dsh-session-axis` and `dsh-ledger-memory` separately and enable them for the instances that need them. Do not install an unrelated package under the former name. Back up workspace settings and let running tasks finish before restarting.

- **Labs:** Start from a desktop replica, minimal runtime or blank project, or attach an existing project. Run labs independently, submit tasks, process file queues, take snapshots, inspect verification reports and package a CLI. Main and permitted workspaces use `workspaces_lab`; external apps require per-app, per-lab grants. Desktop replicas require a supported unpacked Windows installation. Labs are not VMs, and reports cover only the behavior tested.
- **Hall and settings:** See runtime status, conversation reminders and incidents together. The whole sidebar shortcut row is clickable. Create from scratch, customize, apply a template or copy another workspace. Preview incremental changes to existing workspaces without replacing their directories, permissions or runtime mode.
- **Collaboration:** Set inbound and outbound permissions independently of runtime isolation. Enable features individually. Continuing a conversation preserves its role; new conversations and forks start without one by default.
- **Resource Center:** Filter plugins, MCP servers and skills by type and origin. Distinguish shared connections from independent copies. Improved reconnection, rename handling, settings propagation, port reuse and rollback. Automatic updates are off by default.
- **Monitoring and recovery:** Review incidents, approvals and configuration conflicts by instance. Track runtime trends, check dependency and module health, export redacted reports and confirm desktop maintenance. Completing an action is distinct from verifying recovery.

## [1.8.0] - 2026-12-25

### 中文

- **桌面补丁 v6 架构（单行尾钩 + 纯内存 AST 织入 + 零改 `preload-app.cjs` + 多补丁共存）**：
  - 磁盘改动从旧版 2 个文件 31 处压缩为仅在 `lib/main.js` 末尾 `claimDesktopSingleInstance` 前写入唯一 1 处自举尾钩；`package.json`（保留 `"main": "lib/main.js"`）与 `lib/preload-app.cjs` 实现 **0 字节改动**（主窗口通过 Electron 44 `session.defaultSession.registerPreloadScript` 加载插件内置沙箱预加载桥 `lib/hall/preload-bridge.cjs`）。
  - 全量注入逻辑迁至插件侧 `lib/hall/v6-weaver.js`（`acorn` AST 语义织入 + 源哈希缓存）与 `lib/hall/v6-boot.js`：后续升级插件无需重打桌面补丁；取消官方版本号硬锁，按实时 AST 节点匹配自动适配新版本；尾钩内置自包含 Node 24 `registerHooks` 纯内存保底。
  - 解包态废除整文件 `patchedSha256` 排他校验，与其他深度改造官方的第三方补丁 100% 和平共存不报假冲突；支持从旧版 rev.1–rev.5 自动无损迁移、外部覆写后一键 Rebase，以及未解包 `app.asar` 一键还原原厂备份。
- **公共资源池直装与完全独立托管**：
  - 支持将插件、MCP、技能、轻量 JS 工具、预设、提示词全部 6 类资源直接装入公共资源池，0 绑定独立存在、始终公开共享（与主界面同构），完全脱离任意工作空间目录。
  - 支持四途径装入：在线安装（DSH 社区 / npm / MCP Registry / GitHub）、本地导入（物理拷贝 + 可选 `--ignore-scripts` 补齐依赖 / 只读 `devLink` 开发联接 / 粘贴导入）、表单直填（stdio / 远程 HTTP / 提示词）与专用 AI 工具 `workspaces_pool_install`（面向 `collab`+ 普通与隔离空间开放，写操作强制一次性原生人工确认）。
  - 引入规范血统指纹（`lineage`）：同源走版本升级与闲时切换，同名异物返回 `LINEAGE_CONFLICT` 硬拒绝覆盖；大厅资源中心新增「安装到公共资源池」4 页签面板与行级「凭据 / OAuth」抽屉。
- **池级 0600 隔离凭据、交互式 OAuth 2.1 与严格生命周期**：
  - 池自有 MCP 的 `env`/`headers` 独立存于 `0600` 权限 `resource-pool/mcp-secrets.json`（AI 严禁明文须走盲输 `secretHandle` 并自动粉碎），远程交互式 OAuth 2.1 凭据独立存于 `0600` `resource-pool/mcp-oauth.json`（本地环回回调 + PKCE/DCR/自定义参数 + 静默刷新 + 删除吊销）；`independent` 副本严格零复制凭据与 Token；池 stdio MCP 默认工作目录隔离至 `resource-pool/runtime/<safeName>`。
  - 普通空间 `shared` 池插件通过 `dshPoolPlugins` 只读联接（代码共享、配置与 `plugin-data` 独立），`independent`/隔离空间走独立物理副本；池版本损坏或 `devLink` 缺失时目标空间 fail-closed（`POOL_PLUGIN_CORRUPT`）；删除/归档空间自动清理池绑定，模板与复制保留并重放 `poolBindings`；体检医生新增池巡检，支持脱敏池清单 JSON 导出。
- **统一无补丁桌面界面与 `0.3.0-rc.5` 兼容**：有补丁与无补丁桌面视图统一共享大厅快捷栏与侧栏切换器，移除旧右上角悬浮胶囊；无原生桥时由主窗口托管导航并保留任务守护；桌面诊断全面兼容 `0.3.0-rc.5` 与 Electron ASAR 物理视图。

### English

- **Desktop Adapter v6 (Single-line Tail Hook + In-Memory AST Weaving + Zero-Touch Preload + Multi-Patch Coexistence):**
  - Reduced disk edits from 31 fragments across 2 files to a single self-contained bootstrap hook at the end of `lib/main.js`. Both `package.json` and `lib/preload-app.cjs` stay completely untouched (`lib/hall/preload-bridge.cjs` loads via Electron 44 `session.registerPreloadScript` under `sandbox: true`).
  - Moved weaving logic into `lib/hall/v6-weaver.js` (`acorn` AST semantic matching + source-hash cache) and `lib/hall/v6-boot.js` so plugin upgrades never require repatching DSH, compatible newer releases work without version locks, and the tail hook embeds a self-contained Node 24 in-memory fallback.
  - Replaced whole-file SHA-256 exclusivity in unpacked mode with live coexistence verification alongside other heavy desktop patches, lossless automatic migration from rev.1–rev.5, clean rebase after external overwrites, and one-click stock `app.asar` restoration.
- **Direct Public Resource Pool Install & Standalone Hosting:**
  - Install all 6 resource kinds (plugins, MCP servers, skills, JS tools, presets, prompts) directly into the public resource pool with zero bindings and standalone storage outside any workspace.
  - Added 4 install paths (online, local copy with opt-in `--ignore-scripts` deps / read-only `devLink` / paste, manual form, and dedicated AI tool `workspaces_pool_install` for `collab`+ normal/isolated spaces with mandatory one-time approval) plus canonical lineage fingerprints refusing same-name collisions (`LINEAGE_CONFLICT`).
- **Isolated Pool Secrets, Interactive OAuth 2.1 & Strict Lifecycle:**
  - Store pool MCP secrets in `0600` `mcp-secrets.json` (blind `secretHandle` only for AI) and interactive OAuth 2.1 grants in `0600` `mcp-oauth.json` with loopback callback, background refresh, revoke on delete, and zero-secret independent copies; isolate pool stdio default `cwd` to `resource-pool/runtime/<safeName>`.
  - Shared pool plugins link via `dshPoolPlugins` with fail-closed tamper checks (`POOL_PLUGIN_CORRUPT`), isolated/independent spaces receive physical copies, space deletion/archive purges pool bindings, templates/copies replay `poolBindings`, Doctor audits pool health, and pool manifests export redacted JSON.
- **Unified Unpatched UI & `0.3.0-rc.5` Diagnostics:** Both desktop modes share the unified hall launcher and sidebar chooser without the legacy floating pill; desktop diagnostics support `0.3.0-rc.5` and physical ASAR views.

## [1.7.0] - 2026-12-23

### 中文

- **桌面补丁 rev.5 · 外部零改盘单插件跳过保底**：当本插件缺失、损坏或独立大厅启动失败（以及使用 `--dsh-official-start` / `DSH_HALL_OFF=1` 启动）时，通过纯内存 Node 24 模块钩子仅跳过 `dsh-isolated-workspaces` 这一项（经官方 `skippedBundles` 通道并兜底短路 ESM import），零修改磁盘 `profiles/desktop/package.json` 且保留台账、会话中枢等其他第三方插件，直接以官方模式启动主界面。
- **监测中心 & 主界面救援（不依赖 AI 模型）**：原「变更审批与历史中心」更名为「监测中心」，接入独立大厅捕获的主界面启动/运行报错与主端档案损坏告警；内置「主界面救援」面板，支持查看脱敏崩溃日志与 `pnpm.log`、逐项停用/启用单个第三方插件（保护官方核心包、修改前自动备份）以及锁文件与配置备份一键可逆回滚。
- **空间防主端档案损坏连坐**：主界面 `profiles/desktop/package.json` 或 `cordis.patch.yml` 损坏时，普通与隔离空间跳过覆盖重写，直接沿用空间自身完好的 `profiles/web/` 档案正常启动；大厅目录枚举、监测中心与空间体检同步容错降级。
- **平级实例与资源中心**：新增快速、详细定制多源合并、模板与复制四种创建入口；增强能力逐空间自选，对外协作三档与入站保护/隐身独立配置；修复官方配置追加行在空间重启后丢失；新增「资源中心」按来源统一管理接入、版本与摘要校验回退，支持兼容 `dsh/instance-scope` 协议的池 MCP 同进程分实例配置与旧共享插件备份迁移。
- **内置会话中枢同步至 1.3.0**：支持插件工具组、单入口输入栏、路由预览与单次委派思考强度；按当前实例独立判定外置优先、内置兜底。
- **对等管理与跨空间大对话检索**：独立大厅介导 15 项主端同名对等管理工具，按 `main` / `self` / `<spaceId>` 分开配置并逐次原生弹窗确认；新增后台逐帧 Zstd 大对话检索，支持裸 UUID 跨空间定位、翻页与损坏提示。
- **空间独立资源分页与在线扩展**：插件、MCP、技能、轻量工具、模型与提供商独立拆页（宽屏上限 1504px），上区主端白名单、下区本空间专属；支持从 DSH 社区目录、npm、MCP Registry 与公开 GitHub 仓库在线搜索安装至当前空间并保留上一版离线回退；`workspace_extensions` 默认作用于当前空间。
- **能力等效与设置同步加固**：新建空间默认放行 `plugin:*` 并支持显式例外；普通与隔离空间均支持按项、多选或全部插件设置同步；跨端口保留空间布局与语言；修复安全启动、官方连接器热切换与默认开关持久化边界问题。

### English

- **Desktop adapter rev.5 (zero-disk-write single-plugin fallback):** When this plugin is broken/missing, the standalone hall fails to boot, or `--dsh-official-start` / `DSH_HALL_OFF=1` is set, inject a self-contained in-memory Node 24 loader hook to bypass only `dsh-isolated-workspaces` via official `skippedBundles` without editing `profiles/desktop/package.json` or disabling any other third-party plugins.
- **Monitoring Center & AI-free Main App Rescue:** Renamed Approvals & History to Monitoring Center with main-app failure reporting and a built-in Main App Rescue tab (redacted crash/`pnpm.log` viewer, per-plugin toggle with automatic backups and official-bundle protection, and reversible profile/lockfile backup restore).
- **Workspaces survive main-profile corruption:** Hardened workspace startup, catalog discovery, Monitoring Center and diagnostics so existing Normal and Isolated workspaces boot from their last valid `profiles/web/` profile without overwriting snapshots when the main desktop profile is damaged.
- **Peer instances & Resource Center:** Four creation paths, opt-in per-instance enhancements, independent outbound tiers and inbound protection, native settings preservation across restarts, source-qualified Resource Center with digest-verified rollback, `dsh/instance-scope` scoped pool MCP support and legacy shared-plugin migration.
- **Bundled Session Hub 1.3.0:** Plugin tool groups, optional unified composer entry, route preview and per-delegation reasoning effort; per-instance external-first yielding.
- **Peer controls & large-history search:** 15 main-equivalent peer tools mediated by the desktop hall with one-time native confirmation; off-thread multi-frame Zstd search by bare UUID or text with pagination.
- **Dedicated resource pages & online installs:** Separate wide settings pages per resource type (main allowlist above, workspace-only below), online installs from the DSH community index, npm, MCP Registry and public GitHub repositories with offline rollback, and `workspace_extensions` defaulting to the current workspace.
- **Parity & persistence fixes:** Default `plugin:*` group policy with explicit exclusions, selectable plugin settings sync in both runtime modes, cross-port layout and language persistence, and official connector/settings preservation fixes.

## [1.5.0] - 2026-12-20

### English

- Workspace Hall now separates workspace management from reusable roles. Classic mode remains the default. Opt into Studio for roles, native preset recipes, workflows, context controls and a customizable home page.
- Create roles from existing settings and edit them on full pages. Switching a role in an existing chat does not replace its model, preset or history.
- Switch between English and Simplified Chinese in the hall and workspace settings. Added translations for the bundled Session Hub, desktop controls, diagnostics and common service messages.
- Shareable templates omit local snapshots, environment variables, instructions and provider endpoints. Diagnostic exports omit local evidence. Keep private backups separate.
- Optional Windows integration can open the hall before the main app. Added update checks, diagnostic tools, workspace link migration and safer cleanup on Windows.

### 中文

- 补齐大厅、设置、角色、增强模块、内置会话中枢、托盘与常用反馈的中英文界面，增加语言往返测试。
- 区分本地完整模板和分享导出：分享模板不再带出环境值、私有配置和提示词；体检报告分享使用受限字段，本机仍可按编号复查。

- 角色向导与编辑器接入可刷新的配置清单。支持按名称快速创建、一键带入主端或已有空间的偏好、模型及备用路由选择和依赖搜索勾选。保留清单外旧值与本地继承选项。
- 角色详情、编辑、预览、导入导出和对话选角改用页面导航，不使用模态框。角色页加宽，放大正文和控件，窄屏重排；未保存提醒在页内处理。
- 独立大厅不为读取配置启动主界面；空间端只返回本空间资源。配置引用不复制凭据或授予权限。

- 修复 Windows 升级后旧工作空间联接替换失败，避开 Electron 递归删除联接目标的风险，增加两套运行时的保留性回归与启动错误分类。
- 补齐异步技能目录、声明名与来源匹配；区分缺少连接、目录尚未注册、显式关闭，只有可实际增加的工具组进入审批。
- 已有对话选择角色只改独立绑定，角色文字和专属资料仅用于本轮模型请求；偏好与经验按角色、空间、工作目录、触发和排除短语精确匹配，不索引聊天或调用向量服务。
- 大厅第八卡「工作空间总设置」支持两种冷启动偏好、只读补丁诊断与恢复指引；增强工具校验两处入口、安装版本和备份，在外部改动时保护原件。

- 常规八卡和角色四卡同页；审批入口合并，更新手动触发。简洁模式保留无角色评审、设置订阅与迁移。空间内增强回到空间设置。
- 角色向导和主端工具共用角色库。新增草稿、模板、默认角色、批量分配、归档和团队模板。默认只用于新建，分叉继承，显式选择优先。
- 体检只列事实和未检测项，增加本地采样、经确认的深检与故障检索。移除自动修复；旧参数不再执行。
- Windows rc.4 可选独立大厅：按需启动主端、保留运行空间、单独退出或重启主端、管理者重连、共享 MCP 降级和官方启动退路。

- 默认经典体验，可按空间切换高级工作台，与普通/隔离运行方式独立；支持单独停用增强，不删除历史。
- 个人角色库、空间覆盖、会话版本、角色冲突审批、角色副本交换、精确模型路由。内置会话中枢同步至 1.1.0，仅依据本空间实际启用状态让位。
- 空间工作台支持手拼原生预设、声明式流程与技能草稿、上下文预算与知识、配置式首页。大厅接入独立评审、受限字段订阅和独立驻留、选择性文本迁移。
- 单项设置保存保全无关声明，完善预设文件回滚、能力探测与门控。会话圈选和迁移排除插件注入的用户消息。详见 README 中各分区手册。

## [1.4.0] - 2026-12-18

### Added
- **内置通用盲输密钥保险箱（`lib/secret-vault.js`）**：通过 Windows 原生 WinForms 掩码输入框采集任意 API Key / Token / 密码，由后端直接写入受限本地临时文件（默认 `%TEMP%/dsh-ws-secrets`，目录 `0700`），密钥原文绝不进入 stdout、绝不返回给模型、不写入日志或对话记录。返回不透明句柄 `secretHandle`（`sec_[a-f0-9]{16}`）与 `tempFilePath`；支持单次消费自动零覆写粉碎、显式 `shred`、`shred_all`、`list`、30–900 秒 TTL（默认 300 秒）自动销毁与进程退出 / 插件卸载全量清理。
  - 主界面注册第 21 个单职责工具 `workspaces_secret_input`，空间内注册第 7 个常驻管理工具 `workspace_secret_input`。
  - `workspaces_update(saveCustomProvider)` 新增 `apiKeySecretHandle`、`workspaces_app_settings(set_space_credential)` 新增 `credentialSecretHandle`，后端直读临时文件并自动粉碎，不出现明文；`workspace_whitelist(custom_provider)` 同样支持 `secretHandle`。
- **空间专属模型提供商全闭环**：`workspace_whitelist(target: "custom_provider")` 新增 `discover` / `add` / `set` / `remove`；空间侧新增 `POST /space-providers/discover`（优先调用 DSH 官方 `ctx.llm.discoverModels("llm-pi-ai", ...)`，复用空间私有已存 Key，并内置 OpenAI / Anthropic / Gemini HTTP 兜底）；`/space-providers/save` 默认 `autoWhitelist: true`，保存即把模型勾选进本空间白名单；`/space-providers/delete` 与 `workspaces_update(deleteCustomProviderId)` 透传 `removeCustomProviders` 防止删后复活。
- **官方「设置 → 模型」新增 / 编辑 / 删除提供商自动归属与热同步（`lib/generator.js` / `lib/index.js`）**：新增 `readSpacePiAiProviders`（中和 `!!js` 标签防解析失败）与 `computeSyncedOfficialSpaceModels`：在空间官方设置中新增的提供商自动归属 `customProviders` / `spaceCustomProviders` 并自动加入 `allowed` 白名单，编辑与删除同步，重载零丢失；启动时及运行态监听 `llm/adapters-updated` / `loader/volatile-update` 零重载热同步；`buildManagedYamlBlock` 完整保留 `headers` / `compat` / `reasoningEfforts` / `contextWindow` / `maxTokens`。
- **空间设置「拉取模型」与搜索勾选 UI（`lib/client.js`）**：自定义提供商表单新增 API Key 显示 / 隐藏开关、「↻ 拉取模型」按钮、候选模型搜索、全选 / 清空与勾选面板（展示 `modelId`、`name`、`ctx` / `out` 容量徽章），确认后填入模型并保留容量元数据。

### Fixed
- **审批中心误报「上次运行异常退出 (signal=SIGKILL)」**：
  - `lib/host-manager.js`：新增 `terminationReason`（`boot-timeout` / `spawn-error` / `stopping`）；启动超时与 spawn 错误后 exit 回调不再把 `lastError` 改写为「意外退出」，真实原因保留并在 `getStatus()` 暴露。默认 `bootTimeoutMs` 由 30 秒提升至 90 秒（`config.bootTimeoutMs` 可覆盖）；`WEB_URL_RE` 尾部改为 `(?=\s|$)`，无尾随空白就绪行也能识别。
  - 重写 `stop()`：仅在真实 `exit` 事件结算，SIGTERM → 4 秒后 SIGKILL → 再等最多 4 秒；共享 `stopPromise` 供并发 `start()` 等待，`stopping` 阶段启动不再误走可中断断言；停止中启动的实例被停止时记为 `stopped` 而非崩溃；`spawnChild()` 可注入供离线测试。
  - `lib/events-center.js`：仅当 `rt.state === "crashed"` 且存在 `lastError` / `exitCode` / `terminationReason` 时生成崩溃事件；主操作改为「**重新启动空间**」（`retry-start`，成功则清除事件并记入历史，失败抛错保留事件），回滚快照与忽略降为次操作；崩溃事件隐藏 `launchUrl` 与 `stderrTail`。
- **空间私有凭据状态判定修复**：`getSpaceProviderKeyStatuses` 改为正确读取空间私有凭据，修复此前误调不存在的 `cred.get()` 导致始终返回未配置的问题。
- **新增专属提供商被旧配置回读误删**：`computeSyncedOfficialSpaceModels` 增加 `manifest.syncedCustomPiAiProviders` 与 `preserveProviderIds` 保护，通过空间设置 / AI 工具刚新增、尚未写盘的提供商不会被旧 `cordis.patch.yml` 回读逻辑清掉。

### Tests
- 新增 `tests/secret-vault.mjs`（3/3）：保险箱盲输 / 零明文回显 / 单次消费自动粉碎 / 取消清理 / 安全边界；主界面盲输写入空间提供商与 App 设置；空间内盲输 + 拉取模型 + 新增自动白名单 + 彻底删除。
- `tests/host-audit.mjs` 新增 4 项：两种就绪行识别与正常停止；重载 SIGTERM 不退出 4 秒后升级 SIGKILL 并等真实退出再拉起；启动超时不被改写为意外退出；审批中心崩溃告警可执行 `retry-start` 且空管理器不虚构事件。
- `tests/team-orchestration.mjs` 新增 Case 12（15/15）：官方设置新增 / 编辑 / 删除提供商自动归属与自动白名单、重载不丢失，并同步断言 21 个主界面工具全量注册。
- `tests/client-panels.mjs` 新增自定义提供商拉取模型与保存自动白名单交互测试（23/23）。
- 发布前实测：`DSH_WS_REQUIRE_SCHEMA=1 npm test` exit 0 全部通过（host-audit 13/13、team-orchestration 15/15、secret-vault 3/3 与既有各套件）；`npm run test:panels` 23/23 PASS。

## [1.3.2] - 2026-12-17

### Security
- **向主界面配置写入扩展前必须取得用户明确批准（fail-closed）**（`lib/workspace-tools.js`）：
  - `workspace_extensions` 的 `skill` 安装/覆盖（写入主界面 `~/.dsh/skills/<name>/SKILL.md`）、`local_tool` 安装/覆盖（写入共享轻量工具库）、`plugin` 安装（写入插件文件并注册进主界面 `desktop/package.json` 的 `dependencies` 与 `dsh.profile.bundles`、建立 `node_modules` 链接与加入白名单），以及带 `deleteFromMain: true` 的 `skill` / `local_tool` 删除，均先在当前工具调用上调用 DSH 原生 `approval` 服务请求用户明确批准。
  - 审批请求携带发起 `agent`、`callId`、可中止 `signal`、英文审计 `reason` 与中英文 `displayReason`，明确列出工作空间、操作、目标路径与写入影响。只有 `allowed-once` 才继续；`rejected`、`cancelled`、`unavailable`、缺失审批服务或缺失发起 Agent、以及审批调用异常一律拒绝且不产生任何主界面写入。`list` 与仅修改本空间白名单 / 只读诊断不需要审批。
- **插件写入目录限制到授权目录**（`lib/workspace-tools.js`）：
  - `kind: "plugin"` 的目标目录必须严格位于主界面插件库 `<DSH_HOME>/local-plugins/` 之内（默认 `<DSH_HOME>/local-plugins/<插件名>`）；拒绝任意其他绝对路径、`..` 目录穿越，以及已有符号链接 / Junction 指向目录外的逃逸（路径经真实路径规范化后再做包含判断）。
  - 所有计划写入的相对路径在请求用户审批与任何落盘之前先行校验；插件 `package.json` 的 `name` 在写文件前校验；不再在授权检查前创建目录或写文件。
- **技能与工具说明同步**：`lib/workspace-skill.js` 内置 `dsh-workspace-guide` 与 `workspace_extensions` 工具说明更新为「主界面写入必须先获用户明确批准、审批未通过不写入、插件只能写入授权插件库」。

### Fixed
- **已卸载 `dsh-mcp-connector` 历史残留污染 MCP 列表**（`lib/mcp-proxy-server.js`）：仅当主界面 `profiles/desktop/package.json` 仍实际包含 `dsh-mcp-connector` bundle（或无该清单的旧环境）时才扫描 `storages/mcp_connector.json`；迁移至官方连接器后的旧重复记录不再出现在空间 MCP 白名单。
- **共享池 / 直连生效状态文案**（`lib/client.js`）：MCP 白名单顶部显示「共享池已生效 X 个（Y 工具）」（隔离空间显示「已生效」），独立直连区标明「已独立直连 N 个」并解释上方已勾选的走共享池生效。

### Tests
- `tests/v11-verify.mjs` 新增审批与目录边界回归：用户拒绝（`rejected`）不写 Skill；审批服务缺失与 `unavailable` 均 fail-closed 不写轻量工具；授权目录外绝对路径在请求审批前即被拒绝且不创建目录、不修改主界面清单；`files` 相对路径穿越被拒；Junction / 符号链接逃逸被拒且不写目标目录；插件审批被拒时不写任何文件、不写 `dependencies`、不入白名单；获批后 `allowed-once` 正常安装并自动加入本空间白名单，检查审批请求携带正确 `toolName`、`callId`、包名与授权目录原因。
- 发布前实测：`npm test` 全绿 exit 0（含 `tests/v11-verify.mjs` 5/5、`team-orchestration` 14/14、`isolated-mode` 9/9、`main-orchestrator` 6/6 与既有套件）、`npm run test:panels` 22/22 PASS。

## [1.3.1] - 2026-12-16

### Added
- **用模板覆盖已有工作空间设置（人类 UI + 主界面 AI 工具双开放）**：
  - `lib/registry.js` 新增 `applyTemplateToSpace(spaceId, templateName)`、`lib/generator.js` 新增 `applyTemplateConfigurationToSpace`：全量覆盖 12 维配置与独立官方 App 设置 / `.agent-presets` 预设（跨普通 ⇄ 隔离模式自动平滑迁移，彻底清理模板外旧插件防残余为独占插件），**严格保留原空间的绑定目录、历史对话与项目台账，覆盖前自动拍快照以便一键回滚**。
  - `lib/index.js` 新增主控路由 `POST /spaces/apply-template` 与空间侧路由 `GET /templates`、`POST /apply-template`。
  - `lib/main-orchestrator-tools.js`：`workspaces_update` 新增 `applyTemplateName` 与 `applyTemplateAppSettings`（支持先模板覆盖再在同一次调用里叠加任意微调参数）；`workspaces_templates` 新增 `action: "apply_to_space"`。
  - `lib/client.js`：新增通用弹窗 `ApplyTemplateModal`，在大厅空间详情页与空间内「空间设置 → 空间详情与状态」双端开放「📋 套用模板覆盖设置」按钮。

### Fixed
- **根治普通模式空间共享 MCP 代理断链与 L2 白名单混淆**：
  - `lib/index.js`：主 Host `resolveMainMcpProxyUrl()` 升级为 4 级兜底（`webServer.getOrigin()` → `port`/`listenedPort` → 本机回环请求 `Host` 头观测缓存 → 告警日志），避免个别路径下 `mcpProxyUrl` 落空；空间侧 `mcpClient` 增加 `DSH_WORKSPACES_BRIDGE_URL`/`TOKEN` 环境变量兜底。
  - `lib/tool-gate-bridge.js`：`buildTriStateView` 新增 `proxyCatalogReady` 与 `getFallbackConfiguredMcps` 兜底，即使共享池暂未连通或处于隔离模式，也始终展示主界面已配置与空间已选的全部 `mcp:*` 服务器及工具数量。
  - `lib/client.js`：空间设置「工具与 MCP 白名单」拆分为**「MCP 服务器白名单」**与**「内置与插件工具组白名单（非 MCP · 高级开关）」**两个独立分区，为内置与插件工具组补充中文说明，并在共享 MCP 代理未连通时弹出橙色告警条与一键重载恢复入口。

### Tests
- `npm test` 62/62 PASS（含 `tests/team-orchestration.mjs` 14/14 新增 Case 11：模板覆盖已有空间 + 叠加微调 + 跨模式迁移 + 保留原目录 + 共享 MCP 断链兜底展示）；`npm run test:panels` 22/22 PASS；脱敏扫描 0 命中。

## [1.3.0] - 2026-12-16

### Added
- **普通模式（默认）与隔离模式双轨架构**（`lib/registry.js`、`lib/generator.js`、`lib/credentials-ro.js`、`lib/host-manager.js`、`lib/index.js`、`lib/space-doctor.js`）：
  - 空间与模板新增 `isolationMode: "normal" | "isolated"` 与 6 项 `isolationOptions`（凭据断连策略、初始凭据快照、物理复制资产、智能冲突避让、插件配置留白、控制面范围），持久化 `isolatedPorts`，克隆自动清空端口防碰撞；支持两种模式双向平滑迁移。
  - 隔离空间运行期零读取主界面 `.credentials.yaml`；提供增量合并 / 全量覆盖的凭据快照同步（始终保留空间 Web 鉴权）。隔离模式默认不写主界面第三方插件配置、不自动拷贝 `plugin-data`，按需勾选同步并自动保护隔离端口；物理复制第三方插件、外部依赖、Skills 与轻量工具（免疫主界面升级 / 卸载），可主动刷新。
  - 智能防冲突覆写 `playwright` 的 `--user-data-dir`、`dsh-opencode-pool` 独立端口（`18800+`）与 `llm-pi-ai` 的 `baseURL`。隔离空间不注入 `DSH_WORKSPACES_BRIDGE_URL/TOKEN`、不挂载共享 MCP 代理，`verifyMcpProxyToken` 硬拒隔离空间，实现零共享业务进程。
  - 体检医生新增隔离专项诊断（空凭据快照、端口碰撞、外部目录锁、物理副本缺失）；创建向导、详情页、空间设置与全部编排工具接入双模式与隔离徽章。
- **主界面 AI 编排扩至 20 个单职责工具**（`lib/main-orchestrator-tools.js`）：新增 `workspaces_snapshots`、`workspaces_in_space_dirs`、`workspaces_context`、`workspaces_tool_gate`、`workspaces_ledger`、`workspaces_local_tools`、`workspaces_app_settings` 与 `workspaces_team_tasks`；`workspaces_catalog` 输出精确的内置工具分组清单；`workspaces_app_settings` 新增 `read_space_settings` / `patch_space_setting`（读写空间官方 App 设置并自动联动托管沙箱 / 审批块）/ `credentials_status`（脱敏摘要）/ `set_space_credential`（仅原子写空间私有 `.credentials.local.yaml`）。
- **跨空间智能体团队**（`lib/team-board.js`、`lib/space-delegate.js`、`lib/index.js`、`lib/client.js`）：
  - `workspaces_delegate` 支持批量并行 `tasks[]`、`alias` 角色别名、`deliveryMode: "steer" | "queue"`、`fork`、`rename`、`archive` 与 `respond`；`workspaces_delegate_status` 新增 `roster` / `wait_any` / `wait_all` / `respond`；`workspaces_sessions` 支持 `rename` / `fork` / `archive` / `configure` 与会话工作区管理。
  - `workspaces_delegate` 与 `configure` 补齐输入框底栏全部运行态开关：`model`、`reasoningEffort`（可单独调整，沿用空间默认模型并按 `resolveModelInfo` 校验可选档位）、`agentPreset`、`permissionPreset`、`planMode`、`teamMode`、单对话禁用工具 `disabledToolGroups` / `disabledTools`、`sessionPrompt`、`contextBlocks` / `contextOverrides`（首轮发送前即生效）。
  - 大厅新增第 7 张「跨空间团队看板」卡片：角色别名句柄、共享跨空间任务板（`blockedBy` 依赖、`ready` 筛选、`expectedRevision` 乐观锁、拒绝未知依赖与循环）与全局 / 按空间覆写策略。
- **内置预设切换器**（`lib/preset-swap-bridge.js`，融合 `dsh-agent-preset-swap`）：自动检测外置插件并在已安装时让位；未安装时在空间输入框右侧以内置切换器展示内置 / 插件 / 自定义来源、完整说明、构成与 YAML 详情；支持已聊会话热切与设为空间默认模式。后端与主界面工具始终全量可用，`workspaces_sessions` 新增 `capabilities`、`preset_detail`、`set_default_preset`。

### Fixed
- **内置工具分组误判**：`lib/tool-gate-bridge.js` 的 `groupIdOfTool` 正则改为大小写不敏感，修复 `Read` / `Write` / `Edit` / `PowerShell` / `Subagent` / `Skill` 等首字母大写工具全部误落 `builtin:core`；`buildTriStateView` 将常驻 `plugin:dsh-isolated-workspaces` 标为默认放行。
- **新空间默认白名单**：`lib/client.js` 与 `workspaces_create` 的默认 `allowedGroups` 升级为完整核心 7 组（含 `builtin:core` 与 `plugin:dsh-ledger-memory`）。
- **委托回执**：`input-required` 时回填已产出的助手回复正文；`respond` 路由与 `workspaces_delegate_status(respond)` 新增 `waitSeconds`（默认 60s），自动等待续跑并返回最终回复。仅调整 `reasoningEffort` 时不再被静默跳过。
- **单对话工具门控**：`setL3ForSession` 兼容 `hiddenGroups` / `disabledGroups` / `hiddenTools` / `disabledTools`、布尔开关映射与 `{ reset: true }`；即使启用外置门控，显式下发的单对话禁用项仍通过内核 `toolsLayer.restrict()` 交集生效。
- **单对话提示词注入**（`lib/context-engine.js`）：`saveSessionContext` 正式支持 `sessionPrompt`（`dsh-workspaces:session-prompt`，order 145）、`customBlocks` / `extraBlocks` 归一化与 `mergeOverrides`，并在上下文预览中计入 Token 预算。
- **任务板边界**：前置任务必须存在且不能成环；失败不改版本；超过 500 条时只清理最早且未被引用的归档项；`status: "archived"` 可显式查询归档任务。
- **无安装锚点环境**：模型目录与预设 / 门控兼容路径在缺少 DSH 安装锚点时仍可工作（含 `yaml` 回退与纯 Node 测试夹具）。

### Tests
- 1.3.0 发布前验证：`npm test` 通过，`npm run test:panels` 21/21 通过。另在无安装锚点的环境中验证了离线套件。

### Docs
- `README.md`：版本徽章升至 `1.3.0`，新增「1.3.0 新增」章节（双模式、20 工具、跨空间团队、内置预设切换器、空间凭据与 App 设置、修复清单），并将大厅卡片、未发布标注更新为已发布口径。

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
