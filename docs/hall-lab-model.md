# 实验室：连接本机模型，区分官方单轮与自写循环

先按[实验室指南](./hall-lab.md)创建最小内核。这里的「官方单轮」指复用 DSH 的循环组件，不表示使用官方模型、账号或桌面副本。

以下工程使用**无凭据、仅监听本机的 OpenAI 兼容推理服务**。示例不启动模型服务器、不下载权重、不接入主端账号。先确认服务已加载能调用函数的模型，且原生支持 `POST http://127.0.0.1:端口/v1/chat/completions` 的非流式请求。示例端口和模型名须改为实际值。只有信任该服务时才发送工程内容，回环地址不保证上游服务不转发。

| 选择 | 谁发起下一次模型请求 | 验证依据 |
|---|---|---|
| B：`officialSingleTurn` + `scheduler` | 一轮之内由安装的 `@deepseek-ai/dsh-agent-loop` 驱动工具调用、回填及续步；轮与轮之间由工程决定是否返工 | 官方 Session 已提交的 `turn/start`、`assistant/message`、`tool/result`、`turn/end`，以及调度器的独立验算 |
| C：`llm` + `agentLoop` | 工程直接调用 `llm.complete()`，自己回填工具结果、判断下一步 | 工程发出的请求、工具执行和结果；不加载官方循环 |
| `llm` 或 `llm` + `scheduler` | 随包简化单轮，每次只请求一次模型 | `singleTurnSource: standalone`，不算 B |

## B：让模型修复加法，验算不通过就再调度

新建内核实验室，**停机后**在工程目录 `work/project` 编辑以下两个文件。入口是可信 JavaScript，专属进程不是操作系统沙箱。外部工程则在作者指定的源目录配置。示例只允许改一个运算符，生成可应用差异，不执行模型给出的代码，也不写原件。

`lab-kernel.json`：

```json
{
  "schema": 1,
  "entry": "./lab-entry.mjs",
  "options": { "port": 11434, "model": "qwen2.5:7b", "timeoutMs": 45000 }
}
```

`lab-entry.mjs`：

```js
export async function createProject(ctx) {
  const llm = ctx.createLocalModel(ctx.options)
  const officialSingleTurn = await ctx.createOfficialTurn({ llm, maxSteps: 4, timeoutMs: 90000 })
  const byTask = new Map()
  const source = op => `export const add = (a,b) => a ${op} b`
  const operations = new Map([['+', (a,b) => a+b], ['-', (a,b) => a-b], ['*', (a,b) => a*b]])
  const tools = [{
    name: 'change_operator', description: 'Replace the arithmetic operator in calc.mjs.',
    parameters: { type: 'object', properties: { op: { type: 'string', enum: ['+', '-', '*'] } },
      required: ['op'], additionalProperties: false },
    execute({ op }, { taskId }) {
      if (!operations.has(op) || !byTask.has(taskId)) return { ok: false }
      byTask.set(taskId, op)
      return { ok: true, source: source(op) }
    },
  }]
  return {
    officialSingleTurn, tools,
    async scheduler({ input, taskId, singleTurn }) {
      byTask.set(taskId, '*')
      const turns = []
      try {
        for (let n = 0; n < 2; n++) {
          const prompt = [input.prompt, 'calc.mjs: ' + source(byTask.get(taskId)),
            n ? '验算失败或未修改，请返工。' : 'add(2,3) 应为 5，实为 6。',
            '用 change_operator 修复，调用后用一句话结束。'].join('\n')
          const r = await singleTurn({ taskId, prompt })
          turns.push(r.official)
          const op = byTask.get(taskId), add = operations.get(op)
          if (!r.toolResults.some(x => x.name === 'change_operator' && x.result.ok) ||
              add(2,3) !== 5 || add(-7,4) !== -3) continue
          const diff = ['--- a/calc.mjs', '+++ b/calc.mjs', '@@ -1 +1 @@',
            '-' + source('*'), '+' + source(op), ''].join('\n')
          return { fixed: true, turns, diff }
        }
        return { fixed: false, turns }
      } finally { byTask.delete(taskId) }
    },
    async verify({ runTask, trace }) {
      const t = await runTask({ prompt: '修复加法' })
      const events = trace.events.filter(e => e.taskId === t.taskId)
      return { checks: [
        { name: '官方轮完成', ok: events.some(e => e.type === 'official-turn-end' && e.steps >= 2) },
        { name: '实际执行自写工具', ok: events.some(e => e.tool === 'change_operator') },
        { name: '验算及差异', ok: !!(t.ok && t.result.fixed && t.result.diff.includes('+' + source('+'))) },
      ] }
    },
  }
}
```

启动后经任务入口传 `{"prompt":"修复加法"}`；管理器动作是 `{action:'task',id,input:{prompt:'修复加法'}}`。查看管理器的 `task.result.fixed`、`task.result.turns`、`task.result.diff` 及 `task.manifest`。`ok:true` 只表示调度器正常返回；不代表修复成功。`verify` 会在当前实例额外执行一次任务，会请求模型。差异适用于只有一行 `export const add = (a,b) => a * b` 且末尾有 LF 的 `calc.mjs`。另在干净基线上应用并跑独立测试，才算验证过交付补丁。修改工程后先停止、再启动。

**B 的运行条件**：宿主须提供可信的 `installAnchor`，指向桌面安装树 `resources/app/dsh/package.json`。需要 DSH 0.3.x 的匹配模块和支持 `Promise.withResolvers` 的运行时（建议 Node 24），无需启动桌面或 Web。加载时核对入口、包名和版本，不接受联接路径；这些检查不替代发行签名验证。每轮使用独立的内存会话，不加载官方业务工具或持久化后端。上下文支持若干文本 `system` 加一个末尾 `user`，默认不跨轮保留历史；可在 `singleTurn` 传 `extraContext` 或显式的 `inheritMemory` 和 `allowedMemoryKeys`。

`manifest.officialTurn` 是已加载模块及版本，不代表调用过；`adapterCalls` 计单轮入口次数，`modelCalls` 计模型接口尝试次数（含失败），`toolCalls` 计实际进入工程工具的次数。单轮正常结束才有 `official` 的会话 ID、版本、起止序号、步数及原因。要证明真实推理，还需独立核对所选服务的实际模型和请求记录，不能从这些计数推出。内存 `trace.requests` 含发送的消息，勿将敏感数据放进任务或复制到回执。

## C：换成自写主循环

同一份 JSON 配置，用下面的完整入口**替换** B 的入口。它不会调用 `createOfficialTurn`。任务示例 `{"prompt":"请先用 count 计算 abc 的字符数，再报告结果"}`。

```js
export function createProject(ctx) {
  return {
    llm: ctx.createLocalModel(ctx.options),
    tools: [{ name: 'count', description: 'Count Unicode code points.',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      execute({ text }) { return { count: [...text].length } },
    }],
    async agentLoop({ taskId, input, llm, tools, contextAssembler }) {
      const messages = contextAssembler({ taskId, prompt: input.prompt, memory: {} })
      const results = []
      for (let step = 1; step <= 4; step++) {
        const r = await llm.complete({ taskId, messages, tools: tools.listExposed() })
        if (r.done) return { text: r.text, steps: step, results }
        messages.push({ role: 'assistant', content: r.text, tool_calls: r.toolCalls.map(c => ({
          type: 'function', id: c.id, function: { name: c.name, arguments: JSON.stringify(c.arguments) },
        })) })
        for (const c of r.toolCalls) {
          const value = await tools.invoke(c.name, c.arguments, { taskId })
          results.push(value)
          messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(value) })
        }
      }
      throw Object.assign(Error('LAB_STEP_LIMIT'), { code: 'LAB_STEP_LIMIT' })
    },
    async verify({ runTask }) {
      const t = await runTask({ prompt: '请用 count 计算 abc 的字符数，然后报告结果' })
      return { checks: [{ name: '自写循环回填后再次请求',
        ok: !!(t.ok && t.result.steps >= 2 && t.result.results.some(x => x.count === 3)) }] }
    },
  }
}
```

## 限额与故障

- `createLocalModel` 只接受 `port`、`model`、`timeoutMs`，不读环境凭据、不跟随重定向、不自动重试。单次默认 60 秒，请求和响应各限 2 MiB；支持纯文本和最多 32 个唯一 ID 的函数调用。完成原因为 `stop` 或 `tool_calls`，仅接受已声明函数和 JSON 对象参数，参数业务约束仍由工程负责。返回 `LAB_MODEL_HTTP` 时查本机服务端口、协议和模型名；`LAB_MODEL_RESPONSE` 也包括截断或不支持的响应。工程可改为自有 `llm.complete({messages,tools,taskId,signal})`，返回 `{text,toolCalls:[{id,name,arguments}],done}`；来源不因此变成官方模型。
- B 默认每轮至多 8 次模型请求，限 120 秒；`maxSteps` 范围 1–64，两个超时选项均为 1–600000 毫秒。取消是协作式：自写模型或工具需响应 `signal`，不保证强杀。`LAB_OFFICIAL_PACKAGES` 检查宿主安装锚点和包版本；`LAB_OFFICIAL_NODE` 更换兼容运行时；`LAB_OFFICIAL_STEPS`、`LAB_OFFICIAL_TIMEOUT`、`LAB_OFFICIAL_INCOMPLETE` 均不是成功，不会降级为模拟单轮。
