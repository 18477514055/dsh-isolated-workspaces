# 工作台 · 流程与技能

工作台将步骤表、连线图和高级 JSON 视为**同一份定义**。所有改动只在当前空间生效，不注册系统工具、不修改原生技能目录、不自动触发。关闭工作流会保留定义和执行记录。

## 第一次使用

1. 在「空间设置 → 权限与功能」开启「工作流」，保存并按提示重载，再到「维护与诊断」的工作台选择「流程与技能」。不需要开启个人角色。默认是**未保存、纯本地**的「整理出处」示例。展开「表单字段」可改默认 JSON。填入来源列表后点「只校验」不会运行节点。
2. 点「试走一步」，展开下方记录查输入、结果、耗时；「走一步」或「继续」执行剩余步骤。示例按 URL 去重，挑出标题与链接，取前五条，输出 Markdown 文本。试跑会真实执行，联网工具会提交查询，执行和中间结果会保留在空间内，请勿填写密钥。
3. 编辑步骤时，留空输入路径代表上一步输出，第一步取整个 `input`。在「节点连线」中拖动前序节点至目标，或依次点选两个节点，替换目标的整条输入路径。输入 `input.rows`、`lookup.results`、`rows.0.title` 可改选其子字段。重排产生无效前向引用时拒绝保存，不偷偷改线。
4. 「保存并启用」后，在首页或工坊用同一表单运行。空白新流程从一个取值步骤开始；「高级 JSON」可直接粘贴下方定义并应用到编辑器。修改已有项时 Ctrl/Cmd+S 创建新版本。「比较与回退」按字段比较旧版和当前版，恢复会在末尾追加一个版本。不再使用时可停用或归档，启用可恢复。
5. 「从成功对话圈选步骤」只列当前对话的可见用户/助手文字（近 40 条、每条最多 3000 字，过长标省略，疑似凭据跳过）。由用户判断成功并勾选；无对话或宿主不支持时可粘贴已脱敏片段。选「提炼技能」后修改步骤和示例，保存为草稿；确认后「启用」进入空间文字技能列表，供人和 AI 查阅，**不等于安装或自动注入原生 Skill**。选「生成检查流程」则把每段转为可运行的人工检查点，再自行改为检索或加工节点。不会按聊天里的文字自动执行命令。

## 可粘贴的本地定义

```json
{
  "name": "整理出处",
  "description": "按网址去重，排序，检查后输出清单",
  "fields": [
    {"key":"rows","label":"来源列表","type":"json","required":true,"default":[{"title":"B","url":"https://example.org/b"},{"title":"A","url":"https://example.org/a"},{"title":"A 备份","url":"https://example.org/a"}]},
    {"key":"review","label":"人工复核","type":"boolean","default":true}
  ],
  "nodes": [
    {"id":"dedup","op":"unique","from":"input.rows","params":{"by":"url"}},
    {"id":"order","op":"sort","params":{"by":"title"}},
    {"id":"check","op":"pause","when":{"path":"input.review","equals":true},"params":{"prompt":"请检查出处，确认后生成清单。"}},
    {"id":"report","op":"format","from":"order","params":{"as":"markdown"}}
  ]
}
```

`check` 在此只作关卡，`report` 直接取 `order`，因此跳过复核也有完整输出。需要将补充资料传往后续节点时，把下一步 `from` 改为检查点 ID；检查点留空返回原值，填写文字会替换原值。`when` 不满足的节点结果为 `null`。

## 节点与边界

| op | 输入及 params |
|---|---|
| `value` / `parse` | 原值传递或 `{"literal":...}` 常量；`parse` 将 JSON 文本转成数据。没有表达式、代码执行或脚本插件。 |
| `search` | 文字、查询数组或 `{queries:[...]}` → 当前对话的 `web_search`。先试走一步看实际返回结构；若输出为含 `results` 数组的对象，去重节点用 `from:"lookup.results"`（假设检索节点 ID 为 `lookup`）。不假设每个检索服务都返回同一结构。 |
| `tool` | `params.name` 限 `web_search`、`advanced_search`、`multi_search`、`domain_search`、`platform_search`、`weather`。除首尾外，输入为 `query` 文字或 `{query,maxResults?}`，按工具另需 `engine` / `platform`。天气取城市名称或 `{location}`。仅传已识别参数。 |
| `pick` / `unique` / `sort` | `{"fields":["title","url"]}` 选择字段；列表用 `{"by":"url"}` 去重或排序，排序可加 `"desc":true`。 |
| `filter` / `slice` | 列表按 `by` 与 `equals` 或 `contains` 筛选；文本或列表 `{"start":0,"limit":20}` 摘录。 |
| `format` | `as` 选 `json`、`lines` 或 `markdown`，可给 `separator`。只输出文字，不渲染 HTML。 |
| `pause` / `model` | `prompt` 是检查说明或模型任务。模型需精确 `model:"provider/model"`；每次先暂停，用户确认内容与去向后才向空间宿主发送，可能产生费用。仅发送说明和节点输入，不传工具或完整聊天。未确认、身份不一致、无匹配模型均不发送，不自动切换。 |

节点最多 32 个，`each:true` 遍历数组，`parallel:1..4` 控制每批并行度，结果维持输入顺序。普通节点最多遍历 100 项，工具最多 8 项，暂停和模型不允许自动循环。失败停止，用户或 AI 重试**整个失败节点**，不重复之前成功的节点；外部请求和费用不可撤销。每节点发出 90 秒取消信号，实际停止取决于宿主；宿主异常退出后，超过 3 分钟可人工标记中断，重试前确认原请求是否已完成。已保存流程停用或换版后拒绝沿旧断点继续。

每次检索必须有同一空间、同一会话的 Agent；复核 `tools.get(name,agent)`、`toolGate.computeDenySet()` 后走宿主 `tools.execute({agent,...})` 的策略、审批与执行链，不直调定义、不降级为无 Agent 模式。启用流程不赋予底层工具权限；不开放任意文件访问、Shell、MCP 写操作。缺少检索工具时可改用本地列表输入。仅由工作台可信调用上下文决定手动/AI 来源；模型及人工检查点不接受 AI 的 `confirm`。

表单最多 16 项，标识以英文字母开头且只含英文、数字、`_`、`-`（最长 40），类型为 `text`（最多 32768 字符）、`number`、`boolean`、`select`（最多 50 项）、`json`。定义及表单各限 96 KiB，节点结果 256 KiB，累计结果 1 MiB；超限停止，不将截断内容冒充完整结果。结果超过 3000 个 JSON 字符返回节选与完整长度，回读每页最多 8192 个字符。空间 `studio/flows/` 内 `library.json` 存版本，`run-<uuid>.json` 存断点和原始结果；这些是本地明文，疑似凭据检测不是保险箱。只列本会话最近 30 次，AI 不可读取手动发起的运行。不会自动清理历史。

## AI 调用

在空间内用 `workspace_inspect({section:'studio',studioModule:'flows',studioArgs:{action:'help'}})`。下列为 `studioArgs`：

- `list` 返回 `revision`、`items`、启用中的 `flows` / `skills`、`drafts`、`archived`、`runs` 和只读检索工具状态。`get {id,version?}` 读定义；`compare {id,version,other?}` 比较指定版本和目标版（默认最新版）。
- `extract {name,kind:'flow'|'skill',fragments:[...]}` 只返回可编辑草稿。也可直接按自然语言要求构造 `data`，先 `preview {data,definitionOnly:true}`，再 `save {revision,kind,draft:true,data}`。文字技能 `data` 含 `name,description,steps,example,source?`。更新草稿需 `id,version` 和最新 `revision`。启停、归档、回退和覆盖已启用项由面板手动执行。
- `preview {id,version,inputs}` 只校验并返回节点与依赖；`run {id,version,inputs,step?}` 运行启用版；`trial {data,inputs,step?}` 运行未保存定义。`step:true` 仅走一步。以 `run.status` 判断 `done` / `paused` / `failed`，不要把请求成功当成流程完成。
- `inspect {id:run.id}`，`read {id:run.id,node:'input'或节点标识,offset?}`；`resume` 或 `retry` 传 `{id:run.id,revision:run.revision,step?}`，检查及模型暂停需用户手动确认。无原 Agent 的主控委托不代借会话工具权限。

主端用 `workspaces_sessions({action:'studio',spaceId,studioModule:'flows',studioArgs:{action:'describe'}})` 查询目标空间的操作说明。指定空间不等于取得该空间某个会话的工具权限。
