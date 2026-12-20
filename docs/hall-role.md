# 大厅角色：创建、分配和新对话

角色是带版本的工作偏好，不是登录账号、工具权限、团队会话别名或运行中的任务。在大厅创建角色不启动空间、不调用模型。简洁空间不注入角色；切回允许角色并按提示重载后，旧对话继续使用绑定时的版本。

## 从现有配置开始

进入大厅下半区的创建向导，选职业模板或填写名称。选择「带入主界面默认值」就会将可读取的模型、思考档位和预设写入当前草稿；不带入时可以跟随空间。改选已有空间后，可逐项选择要带入的偏好，以及是否追加依赖。选择来源不会自动绑定空间。检查后点「快速创建」，或进入分步页继续配置。

主界面读取运行时资源；独立大厅在主端未启动时使用本地可用配置或受限快照，不自动启动主端。空间内只提供本空间的清单。清单为空时可刷新或保留继承；已有但未列出的值不会因为刷新而消失。选择某项仅表达偏好或需求，不代表在分配的空间里一定可用。凭据、对话和整份配置不随清单传输。

## 从主界面对话开始

以下是 `workspaces_sessions` 的参数。先用 `{"action":"roles","roleAction":"list"}` 取 `spaces`、`roles`、`revision`、`templates`、`drafts`、`teams`、`archivedRoles`。只要创建，直接提交：

```json
{
  "action":"roles", "roleAction":"create",
  "rolePlan":{
    "templateId":"reviewer",
    "role":{
      "name":"交付评审", "description":"核对验收条件和回归风险",
      "method":"先核实证据，再列未覆盖的行为。",
      "outputStyle":"按影响排序，注明复现条件。",
      "spaceIds":["ws-a","ws-b"],
      "overrides":{"ws-a":{"prompt":"补充 Windows 兼容性。"}}
    },
    "defaultSpaceIds":["ws-a"]
  }
}
```

把示例 ID 换成列表中的实际 ID。`defaultSpaceIds` 也表示分配到这些空间。以回执 `role.spaceIds` 为实际分配，`pending` 按空间列出未分配原因和待核对的依赖。简洁、归档、已暂停或不存在的空间不新增绑定，不修改白名单；编辑本体时已暂停的现有绑定可保留。离线清单不是实时连通检查。

- `roleAction:draft` 仅返回合成的 `prompt` 和可交给预设模块 `propose` 的 `recipe`，不落盘。新配方从官方模式派生，按需加载为基础，所选工具和组标记常驻；无效配方返回 `recipeNotice`，不影响指令预览。还需在对应空间的「预设与工具箱」核对、发布，再将已发布的 ID 填入 `presetId`。不会自动发布或安装。
- `save-draft` 保存到创建向导，不做分配；带 `draftId` 和最新 `revision` 可续编，`create` 同时带二者可转正并移除草稿。`delete-draft` 只删该草稿。已创建的角色可从管理角色进入向导续编。模板 ID：`analyst`、`editor`、`reviewer`。现有导入包先核对文本、路由和依赖后作为新角色创建。
- `role` 可填 `avatar`（文字）、`expertise`、`behavior`、`method`、`outputStyle`、`examples`、`prompt`、`experience`、`references`、`presetDraft`（预设补充指令）、`reasoningEffort` 和 `budget`（文字偏好，非计费上限）。`modelPreference` 与备用 `routes:[{from,to}]` 用完整 `provider/model`。`requiredGroups`、`tools`、`skills`、`flows` 为字符串数组，仅声明使用需求。资料不会自动读取本地文件，流程也不自动运行。
- `edit` 传 `rolePlan.role.id` 与修改字段；`assign` 传 `roleId` 和 `rolePlan.spaceIds` **替换**分配，撤下空间会清理对应覆盖和默认。`copy` 不继承空间、覆盖、默认和团队。`archive` 暂停新选并撤下默认；`restore` 恢复角色，不自动重设默认。局部覆盖继续用 `override`。修改和删除、从草稿转正都提交读到的最新 `revision`，冲突先重读；新建角色或新草稿可省略。

## 名单和团队

`roster`：顶层带 `spaceId`、`revision`，`rolePlan:{roleOrder:[...],defaultRoleId:""}`；只能给已分配的角色排序，漏掉的自动排到末尾，空串清除默认。`save-team` 示例：

```json
{
  "action":"roles","roleAction":"save-team","revision":2,
  "rolePlan":{"team":{"name":"交付组","leader":"check","mode":"sequential",
    "members":[
      {"id":"check","spaceId":"ws-a","roleId":"role-a","duty":"核对","delegateTo":["write"]},
      {"id":"write","spaceId":"ws-b","roleId":"role-b","duty":"整理","delegateTo":[]}
    ],"handoff":"交接已核实的条目","summary":"负责人列出未覆盖项"}}
}
```

按成员顺序或 `parallel` 并发说明保存，成员 ID 唯一，负责人和委托对象指向成员 ID，拒绝环。编辑传 `team.id`，删除用 `delete-team` 与 `rolePlan.teamId`。也可在 `create` 同时带 `rolePlan.team`，成员的 `roleId:"$new"` 表示新角色。目标不可分配时创建成功部分保留，团队缺项列入 `pending`。模板不提交模型请求、不自动共享产出；到原团队看板安排派发、交接、评审或跟踪。

## 角色偏好与经验

管理角色 → 偏好与经验 → 新增条目。只写一条可复用的规则，如「对稿先把设定勘误单列」，触发短语可写「对稿」和「审稿」，排除「只校错字」。可限定空间和工作目录（绝对路径精确匹配）。先用精确匹配预览检查，再决定是否确认。候选和已撤回项不参与匹配。支持单条编辑、撤回及恢复。

匹配不区分大小写，排除优先，触发词任一命中；优先取目录、空间和较长短语命中项，最多 5 条、1200 字符。不做相似度猜测、不存预览输入、不采集对话和日期，不使用向量模型。不要把原文或敏感数据粘入规则。角色被撤下时，旧快照不能继续取用新条目。

主端：`workspaces_sessions({action:'roles',roleAction:'preferences',roleId,preferencePlan:{op:'list'}})`。空间内：`workspace_inspect({section:'role_preferences',preferencePlan:{op:'list'}})`。先取独立 revision；预览用 `{op:'preview',terms:'对稿'}`，提议用 `{op:'save',revision,entry:{kind:'preference',text:'...',triggers:['对稿'],except:['只校错字']}}`。AI 只能新增候选，不能确认或撤回。正式项目的时间线、原稿和事实记录仍由项目自身维护。

## 运行和验收

新建且未手选才取空间默认，明确 `roleId:""` 取消角色；续聊不套默认，分叉复制父对话的角色快照并换独立绑定标识。已有会话选择、切换或取消角色不换预设、模型或改原有提示词；新建才自动采用角色预设。角色说明和专属资料只临时加入本轮普通生成请求，不进入持久化 runtime-context，不给标题或压缩任务。历史消息（包括旧版已写入的内容）、正常的模型回答和工具执行记录不追溯改写或清除。角色不是文件权限沙箱，要求禁止业务文件修改时仍需使用只读权限。原生自动绑定失败在会话选择器提示，显式委托失败不继续发送。依赖从当前空间重新检查，历史快照不保留被收回的权限。

rc.4 用串行 `agent/created` 的 `source=startup` 区分恢复；普通分叉的 `isSeeded` 不包含父 ID，由可卸载的 `sessionController` 创建/分叉观察器传递请求内来源。无法确认来源的种子会话不猜父会话，也不覆盖为默认。存储沿用 schema 1，扩展 `rosters`、`archivedRoles`、`drafts`、`teams`；既有数据按空集合读取，首次写入后保留向后兼容的活动 `roles`。回退前备份个人角色库；旧版本不识别新字段，避免旧编辑器重存本体。

```powershell
node --test tests/hall-role.mjs tests/roles.mjs tests/role-compat.mjs tests/role-model-guard.mjs tests/role-orchestration.mjs
# 可选：本机已安装 DSH rc.4 时，在临时主家用无网络适配器创建原生空会话，以改名事件为分叉边界。
$env:DSH_TEST_ROLE_HOST='1'; node --test tests/hall-role-host.mjs
```
