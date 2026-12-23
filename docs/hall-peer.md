# 选管理目标，再决定是否同步

**只操作当前空间**仍用 `workspace_*`。独立桌面大厅运行时，普通模式与隔离模式的完整控制面还提供 15 个 `workspaces_*` 同名入口。工具可见性仍受宿主门控影响。每次跨空间请求都会显示来源 ID、目标和操作，由人选择允许一次或拒绝。超时、身份变化或拒绝不会回退到另一目标。安全模式、精简控制面、已绑定角色的会话不能发起此类请求。

| 意图 | 调用示例 |
|---|---|
| 查看可选目标 | `workspaces_list({includeMetrics:false})`。`mainTarget` 是主端，`spaces` 是独立空间。 |
| 只在自己装一个 MCP | `workspace_extensions({scope:'space',kind:'mcp',action:'install',name:'demo',serverConfig:{command:'node',args:['C:/project/server.mjs']}})` |
| 只给主端新增 | `workspaces_app_settings({spaceId:'main',action:'main_profile',profile:{kind:'mcp',action:'install',name:'demo',serverConfig:{command:'node',args:['C:/project/server.mjs']}}})` |
| 改已登记的主端 MCP | 先用 `profile:{kind:'mcp',action:'list'}` 查状态；用 `update` 提交完整新配置。`enable`、`disable`、`remove` 只传类型、操作和名称。 |
| 只修改另一个空间 | `workspaces_update({spaceId:'ws-example',addSkills:['review-notes']})`。只向其安装专属扩展用 `workspaces_app_settings({spaceId:'ws-example',action:'space_extension',profile:{kind:'skill',action:'install',name:'review-notes',content}})`，目标须已启动。 |
| 单独将主端配置引入自己 | `workspaces_update({spaceId:'self',addGroups:['mcp:demo']})` 选择服务；`workspaces_app_settings({action:'sync_batch',spaceIds:['self']})` 同步通用设置和预设；`sync_plugin_configs` 传单个 `spaceId` 和 `pluginIds` 同步选定插件配置。 |

主端使用真实的目标空间 ID；`self` 仅在空间发起时是别名。主端单写不改空间授权或启动状态。现有共享订阅者仍可能感知上游变化。`needsReload` 是重载提示，不是连接证明。用 `workspaces_catalog` 查主端目录，`workspaces_tool_gate({spaceId,action:'tristate',sessionId})` 查目标会话，再用该服务的只读操作验证。写入期间可能由宿主自动加载已批准的代码，审批前核对内容和来源。没有独立大厅时，不要把旧版 `workspace_extensions` 的主端技能、工具、插件共享路径当成主端单写；旧路径可能联动空间。

## 覆盖范围

- 同名入口：目录与资源、新建隔离空间（不复制凭据）、配置更新、生命周期、归档和恢复、快照清单、工作区清单与改名、上下文、门控、台账摘要、轻量工具清单、App 设置、模板清单与摘要、会话。只开放各自声明的动作子集，不转发任意工具、委托、凭据、代审批、强停或软删除。
- `main_profile` 支持无密钥 stdio/HTTP(S) MCP，明确可修改的官方显示、语言、输入、并行度等设置和已有插件的普通偏好，单文件技能，轻量 JS 工具，以及 `dsh-main-*` / `dsh-local-*` 的受管三文件本地插件。不是任意文件编辑器。已分配的共享源码、含动态表达式的目标、凭据和权限策略等受保护；插件不支持原地升级。备份仅保留在本机。主端 `setting` 用 `update` 合并 `settingConfig`。
- `space_extension` 支持 `skill`、`local_tool`、`plugin`、`mcp` 的 `list/install/remove`。单独安装不自动授权。工作空间的在线市场仍只改当前空间。

## 跨空间历史

`workspaces_sessions({action:'read',sessionId})` 可给完整 ID 或裸 UUID。`search` 支持 `query` 多词，或给 `sessionId` 限定档案。默认查未归档工作空间（含休眠）；`spaceId:'main'` 只查主界面。重号必须指定具体空间。只投影用户和助手正文，不返回工具调用、隐藏思考或插件提醒。此入口不修改官方 `session_search` 的当前工作区语义。

列表和搜索按磁盘更新时间从新到旧。`nextCursor` 传回 `cursor` 继续；阅读时把 `nextBeforeSeq` 传回 `beforeSeq` 向前翻。`partial`、`warnings` 和错误码表示还没扫完、档案异常或受限，切勿当成全局零命中。每份档案最多读取 2 GiB、累计解压 2 GiB，单帧或行 32 MiB；单页有时间预算。扫描时新追加的会话可回到第一页查看。不会为检索唤醒空间。

## English

Local `workspace_*` tools still target your current space. A connected desktop hall with full control exposes 15 shared `workspaces_*` names in regular, unbound sessions. Each remote read or change needs a separate human decision. Safe mode, minimal control and bound roles cannot initiate peer calls. The main app retains its additional administrative functions.

Choose `main` with `workspaces_app_settings` and `main_profile` to manage supported desktop MCP entries, settings, skills, JS tools or managed local plugins. Choose a workspace ID with `space_extension` for a running target's private installation. Select `self` from a workspace to request a separate import or sync. No automatic grants or restarts. Existing consumers may observe changes to shared assets. Secrets, security policy edits, forced stops, proxy approvals and arbitrary file edits are not remote operations.

`workspaces_sessions` looks up a session UUID or visible message text across non-archived workspaces, including sleeping ones. Specify `spaceId:'main'` to read desktop history separately. Continue using `cursor:nextCursor` or `beforeSeq:nextBeforeSeq`. Check warnings and partial results before declaring a miss. A file or its decoded stream is limited to 2 GiB, a single frame or line to 32 MiB. No change to the native workspace-scoped `session_search`.
