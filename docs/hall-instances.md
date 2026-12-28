# 实例权限、配套插件与资源管理中心 / Instances and Resource Center

## 创建与升级

在「大厅 → 创建工作空间」选择快速创建、详细定制、使用模板或复制已有空间。快速创建不带入主端账号。复制已有空间需重选项目目录，不复制私有凭据或历史对话。给已有空间套模板时，先查看新增接入、开启、关闭、跳过与保留项；同一资源的本地启停可能改变，运行方式、权限、既有参数和共享来源不随模板替换。

**从 1.8 升级**：普通／隔离决定运行方式，个人角色、知识库、工作流、上下文等改为逐项开关。旧空间保留兼容设置，尤其要核对曾允许其他实例访问的隔离空间。关闭功能保留数据，按界面提示在空闲时重载。

## 权限与功能

在空间详情或空间设置中打开「权限与功能」。**对外**决定本空间能申请什么，**对内**决定其他空间可向这里提出什么请求。两条权限互不替代。

| 新建空间 | 对外 | 对内 | 展示运行状态与能力简介 |
|---|---|---|---|
| 普通 | 管理 | 允许管理 | 开启 |
| 隔离 | 管理 | 不开放 | 关闭 |

- 对外有「仅自己 / 协作 / 管理」。协作可查阅对话、派新任务和续聊，也可申请修改主界面、维护公共池；管理还可申请修改其他空间。对内有「不开放 / 允许协作 / 允许管理」。披露状态不等于允许操作。
- 「高级权限」只能在当前档内收紧，换档只重置该方向的动作。审批仍以实际来源、目标和宿主要求为准；[受托对话](./hall-peer.md)不继承发起人的管理权限。
- **会话中枢与项目台账已改为外置配套插件**，分别对应 `dsh-session-axis`、`dsh-ledger-memory`。在「功能开关」逐实例查看来源和状态。尚未安装或来源未核实时，先通过发行入口核实和安装，再返回开启。工作空间插件不会自动下载，关闭开关也不卸载或清除配套数据。

## 接入资源

「大厅 → 资源管理中心」默认显示公共池。切到「全部资源」查找，或按实例查看来源。公共池可独立托管插件、MCP、技能、轻量 JS 工具、预设与提示词。只希望某个空间使用时，也可[安装本空间专属扩展](./hall-online.md)。

1. 核对来源、实际版本和目标。公开只表示可发现；接入、启用、待生效、在线和会话授权分别检查。隔离空间只接入独立副本，不复制池的凭据和 OAuth 授权。
2. 普通空间同名直连优先。共享、按实例区分请求、独立副本的状态和配置边界不同；旧插件兼容引入不代表同一进程内的隔离。连接异常先看[共享服务状态](./hall-services.md)。
3. 区分停用本实例、停止共享服务但保留接入、仅解除当前接入、全部解除并移除。先检查受影响实例与在途调用。资源默认手动更新；排队切换后，检查「监测中心」历史和目标实例状态。
4. 迁移旧共享数据时，仅处理可核实的联接。确认清单并保留备份编号。回退前核对后续修改；迁移配置和数据不会把插件变成独立进程，也不替代完整备份。

## Scoped MCP protocol / 按实例区分请求

For a pool-owned MCP server, enable protocol verification when publishing its definition. The server must advertise `capabilities.experimental["dsh/instance-scope"].version = 1` on each connection. For `tools/call`, the host supplies `params._meta["dsh/instance-scope"] = {version:1, instanceId, config}`. Use this metadata rather than tool arguments for the instance identifier. The server is responsible for separating storage, caches and authorization.

`config` is a flat per-binding dictionary of up to 32 non-secret scalar fields (2 KiB total), for example `{"locale":"zh-CN","limit":4}`. Omit it to retain values or submit `{}` to clear them. Do not include credentials, paths, commands or headers. Protocol verification is not a security audit.
