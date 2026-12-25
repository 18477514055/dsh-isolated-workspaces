# 1.7.0-rc.2 · 平级实例与资源中心 / Instances and Resource Center

内置会话中枢 1.3.0。自动模式只在当前实例没有启用外置中枢时加载内置实现；新实例默认关闭。Auto mode prefers the active external Session Hub in this specific instance, not the main app. New instances default to off.

显式选择内置时，若本实例已经启用外置中枢，会显示冲突并保留外置入口，不会重复注册工具、路由或输入栏。单入口默认关闭，可在会话中枢的「输入栏」中开启。
If an active external hub conflicts with an explicit built-in selection, only the external instance owns the tools, routes and toolbar. Single entry is off by default; enable it under Session Hub → Composer.

## 使用路径

1. 大厅 → 创建工作空间。快速创建从空白模型与账号开始，复制一次主端的官方偏好与全局用户指令。详细定制的第二步可重复选择其他空间，合并当前目录匹配的插件、技能、轻量工具和模型名称，不合并凭据、工具授权与私有文件。也可套用模板再改，或从已有空间复制并重选项目目录。复制时账号引用另确认，不复制私有凭据和对话。新建不自动初始化项目台账。
2. 空间设置 → 实例策略。对外能力与入站保护单独设置。旧记录沿用旧版行为；新记录默认协作、普通入站。关闭增强不删除数据；若显示待重载，请在任务完成后手动重载。主端仍按官方方式安装和连接。关闭上下文增强时仅查看已观测信息，不估算下一轮。
3. 大厅 → 资源中心。全部资源用于查找；公共池可按目标接入；各实例资源按来源整理。公开不等于已接入，启用不等于在线，在线不等于每个会话均有权调用。对同名连接优先使用本地直连。主动关闭来源后，依赖者需手动恢复。主端官方连接器的开关不能说明共享连接的状态。
4. 旧共享插件迁移只处理指向主端预期位置、且内容可验证的旧数据联接。核对清单，选择目标，再确认备份迁移。保存迁移编号。回退时若有后续改动，先处理冲突；不要强行覆盖。配置同步和迁移是不同操作，均不代替完整备份。建议在涉及实例空闲时操作。

## Compatibility and protocol

- Quick creation copies supported preferences once, not accounts. Custom setup combines catalog selections; template and copy are separate entry points. Existing workspaces retain legacy behavior. Check outbound and inbound controls independently. A disabled enhancement retains stored data. Reload only when indicated and when idle.
- A pool-owned MCP endpoint can opt into scoped calls. Enable protocol verification when publishing a new MCP definition. Its initialize response must include `capabilities.experimental["dsh/instance-scope"].version = 1`. Every new connection checks again. On `tools/call`, the host sets `params._meta["dsh/instance-scope"] = {version:1, instanceId, config}`. Do not accept identity from tool arguments. Servers must enforce their own storage, cache and authorization boundaries. The declaration is not a security audit.
- `config` is a per-binding flat dictionary of up to 32 short, non-secret scalar fields (2 KiB total). Example: `{"locale":"zh-CN","limit":4}`. Omit to keep the current values; submit `{}` to clear. Do not put credentials, paths, commands or headers in it. Only the shared connection manager and target server need these values; they are not public catalog fields.
- Do not equate full sharing with scoped calls, legacy plugin allowlisting with process isolation, or a file copy with a live shared process. Unknown capability, authentication failure and temporary disconnection are not permission to create a second service. Public resource pool entries can now be installed directly without any backing workspace (plugins, MCP servers including npm/remote/OAuth/isolated secrets, skills, JS tools, presets, and prompts) via the Hall Resource Center or `workspaces_pool_install` (collab+ tier with mandatory one-time human approval). Same-name different-origin collisions are refused by canonical lineage checks; damaged pool plugins fail closed when starting bound workspaces.
- The migration screen separates portable settings and data, not arbitrary plugin runtimes. Review eligible entries, confirm and keep the backup ID. Rollback refuses to overwrite later edits. Scheduled but idle tasks alone do not hold a pool version; active work and uncertain activity defer it. No automatic workspace reload is implied.
