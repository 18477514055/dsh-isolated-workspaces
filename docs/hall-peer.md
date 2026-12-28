# 选管理目标，再决定是否同步

**只操作当前空间**用 `workspace_*`。普通、隔离空间在完整控制面和跨实例通道可用时，可按权限使用部分 `workspaces_*` 工具。先核对[来源的对外权限、目标的对内权限](./hall-instances.md)和会话工具门控。安全模式、精简控制面或已绑定角色的会话不能发起这类对等请求。

只读查询、单独改名等普通操作不额外触发插件的高影响确认，仍受宿主检查。派发任务、安装代码、更改资源接入、启停实例等操作需在发起对话确认。超时、权限变化或拒绝不会自动改用其他目标。受托会话不能代批或继承发起人的管理权限，跨实例修改请求需回到原对话处理。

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

- 允许的操作包括查询目录与资源、新建隔离空间（不复制凭据）、配置更新、空闲时停止或归档、查看快照清单、工作区清单与改名、上下文、门控、台账摘要、设置和会话管理。每个入口仅开放声明的动作，不转发任意工具、代审批、强停或软删除。
- 按权限可用 `workspaces_delegate` 单目标派发，`workspaces_delegate_status` 只跟踪、等待或中止本会话发出的委托。`workspaces_resources` 管理可见接入，`workspaces_pool_install` 维护公共池。受托会话不能写入公共池。实验室有[单独的入口与授权条件](./hall-lab.md)。
- `main_profile` 支持无密钥 stdio/HTTP(S) MCP，明确可修改的官方显示、语言、输入、并行度等设置和已有插件的普通偏好，单文件技能，轻量 JS 工具，以及 `dsh-main-*` / `dsh-local-*` 的受管三文件本地插件。不是任意文件编辑器。已分配的共享源码、含动态表达式的目标、凭据和权限策略等受保护；插件不支持原地升级。备份仅保留在本机。主端 `setting` 用 `update` 合并 `settingConfig`。
- `space_extension` 支持 `skill`、`local_tool`、`plugin`、`mcp` 的 `list/install/remove`。单独安装不自动授权。工作空间的在线市场仍只改当前空间。

## 跨空间历史

`workspaces_sessions({action:'read',sessionId})` 可给完整 ID 或裸 UUID。`search` 支持 `query` 多词，或给 `sessionId` 限定档案。默认查未归档工作空间（含休眠）；`spaceId:'main'` 只查主界面。重号必须指定具体空间。只投影用户和助手正文，不返回工具调用、隐藏思考或插件提醒。此入口不修改官方 `session_search` 的当前工作区语义。

列表和搜索按磁盘更新时间从新到旧。`nextCursor` 传回 `cursor` 继续；阅读时把 `nextBeforeSeq` 传回 `beforeSeq` 向前翻。`partial`、`warnings` 和错误码表示还没扫完、档案异常或受限，切勿当成全局零命中。每份档案最多读取 2 GiB、累计解压 2 GiB，单帧或行 32 MiB；单页有时间预算。扫描时新追加的会话可回到第一页查看。不会为检索唤醒空间。

## English

Local `workspace_*` tools target the current workspace. Peer operations require a full control plane, a connected management channel and compatible outbound and inbound permissions. Read-only queries and simple renames do not require an extra high-impact review. Delegation, installation and lifecycle changes require confirmation in the originating conversation. Safe mode, minimal control and bound roles cannot initiate peer calls.

Choose `main` with `workspaces_app_settings` and `main_profile` to manage supported desktop MCP entries, settings, skills, JS tools or managed local plugins. Choose a workspace ID with `space_extension` for a running target's private installation. Select `self` from a workspace to request a separate import or sync. No automatic grants or restarts. Existing consumers may observe changes to shared assets. Secrets, security policy edits, forced stops, proxy approvals and arbitrary file edits are not remote operations.

`workspaces_sessions` looks up a session UUID or visible message text across non-archived workspaces, including sleeping ones. Specify `spaceId:'main'` to read desktop history separately. Continue using `cursor:nextCursor` or `beforeSeq:nextBeforeSeq`. Check warnings and partial results before declaring a miss. A file or its decoded stream is limited to 2 GiB, a single frame or line to 32 MiB. No change to the native workspace-scoped `session_search`.
