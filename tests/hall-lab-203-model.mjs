import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { once } from 'node:events'
import { createLocalModel, createOfficialTurn } from '../lib/lab-model.js'
import { createProjectRuntime } from '../lib/lab-project.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const anchor = process.env.LAB_TEST_DSH_ANCHOR
const messages = [{ role: 'user', content: 'count' }]
const tools = [{ name: 'count', description: 'count letters', parameters: {
  type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false,
} }]
const answer = (content, calls) => ({ choices: [{ finish_reason: calls ? 'tool_calls' : 'stop',
  message: { role: 'assistant', content, ...(calls ? { tool_calls: calls } : {}) } }] })
const call = { type: 'function', id: 'count-1', function: { name: 'count', arguments: '{"text":"abc"}' } }

async function fixture(t, respond) {
  const requests = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    requests.push({ body, url: req.url, headers: req.headers, method: req.method })
    const reply = respond(body, res, requests.length)
    if (reply !== undefined) res.end(JSON.stringify(reply))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const options = { port: server.address().port, model: 'fixture-v1', timeoutMs: 3000 }
  return { requests, options, llm: createLocalModel(options) }
}

test('strict loopback transport, no arbitrary route or credentials, no official fallback', async () => {
  for (const bad of [{ port: '80' }, { port: 65536 }, { timeoutMs: 0 }, { model: '' }, { url: 'elsewhere' }, { headers: {} }]) {
    assert.throws(() => createLocalModel({ port: 1234, model: 'test', ...bad }), { code: 'LAB_MODEL_OPTIONS' })
  }
  const llm = createLocalModel({ port: 1234, model: 'test' })
  await assert.rejects(createOfficialTurn({ llm }), { code: 'LAB_OFFICIAL_PACKAGES' })
  await assert.rejects(createOfficialTurn({ llm, installAnchor: './package.json' }), { code: 'LAB_OFFICIAL_PACKAGES' })
  await assert.rejects(createOfficialTurn({}), { code: 'LAB_MODEL_REQUIRED' })
})

test('real HTTP, fixture response; no task/control fields sent; reject invalid tool arguments and redirects', async t => {
  const { requests, llm, options } = await fixture(t, (_, res, n) => {
    if (n === 1) return answer(null, [call])
    if (n === 2) return answer(null, [{ ...call, function: { name: 'count', arguments: '[]' } }])
    if (n === 3) return answer(null, [{ ...call, function: { name: 'hidden', arguments: '{}' } }])
    if (n === 4) return answer(null, [call, call])
    if (n === 5) return { choices: [{ ...answer('partial').choices[0], finish_reason: 'length' }] }
    if (n === 6) { res.writeHead(302, { location: '/redirect' }); res.end('not for display'); return }
    if (n === 7) return answer('a'.repeat(2 * 1024 * 1024))
    // Last response deliberately left pending until cancellation.
  })
  const request = { messages, tools, taskId: 'private-task-id', tracking: 'local only' }
  assert.deepEqual(await llm.complete(request), { text: '', done: false,
    toolCalls: [{ id: call.id, name: 'count', arguments: { text: 'abc' } }] })
  const [sent] = requests
  assert.equal(sent.method, 'POST')
  assert.equal(sent.url, '/v1/chat/completions')
  assert.equal(sent.headers.authorization, undefined)
  assert.equal(sent.headers.cookie, undefined)
  assert.deepEqual(sent.body, { model: options.model, stream: false, messages, tools: [{ type: 'function', function: tools[0] }] })
  for (const code of ['LAB_MODEL_RESPONSE', 'LAB_MODEL_TOOL', 'LAB_MODEL_RESPONSE', 'LAB_MODEL_RESPONSE',
    'LAB_MODEL_HTTP', 'LAB_MODEL_SIZE']) await assert.rejects(llm.complete(request), { code, message: code })
  assert.equal(requests.length, 7)
  await assert.rejects(createLocalModel({ ...options, timeoutMs: 50 }).complete(request), { code: 'LAB_MODEL_TIMEOUT' })
  await assert.rejects(llm.complete({ ...request, signal: AbortSignal.abort() }), { code: 'LAB_MODEL_ABORTED' })
})

// Exercise the same project loader used by the daemon. No desktop, no profile,
// no provider key. Only the HTTP server is a fixture, never the official loop.
async function project(t, options, code, installAnchor) {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lab-model-'))
  t.after(() => safeRemoveDir(mainHome))
  const dir = path.join(mainHome, 'lab-1234567890abcdef'), root = path.join(dir, 'work', 'project')
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'lab-kernel.json'), JSON.stringify({ schema: 1, entry: './lab-entry.mjs', options }))
  fs.writeFileSync(path.join(root, 'lab-entry.mjs'), `
    export async function createProject(ctx) {
      const llm = ctx.createLocalModel(ctx.options)
      const tools = [{ ...${JSON.stringify(tools[0])}, execute({text}) { return { size: text.length } } }]
      ${code}
    }`)
  const runtime = await createProjectRuntime({ dir, meta: { kind: 'kernel' }, installAnchor })
  t.after(() => runtime.stop())
  return runtime
}

test('Q16-C: author sends the second model request and correlates tool result, no DSH anchor', async t => {
  const { options, requests } = await fixture(t, (_, _res, n) => n === 1 ? answer(null, [call]) : answer('finished'))
  const runtime = await project(t, options, `
    return { llm, tools, async agentLoop({llm,tools,taskId,input}) {
      const messages = [{role:'user',content:input.prompt}]
      const request = {messages,tools:tools.listExposed(),taskId}
      const [c] = (await llm.complete(request)).toolCalls
      const output = await tools.invoke(c.name,c.arguments,{taskId})
      messages.push({ role:'assistant',content:'',tool_calls:[{type:'function',id:c.id,
        function:{name:c.name,arguments:JSON.stringify(c.arguments)}}] },
        {role:'tool',tool_call_id:c.id,content:JSON.stringify(output)})
      return llm.complete(request)
    } }`)
  const result = await runtime.runTask({ prompt: 'count' })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.engine, 'custom-loop')
  assert.equal(result.manifest.officialTurn, null)
  assert.equal(result.manifest.modelCalls, 2)
  assert.equal(result.manifest.adapterCalls, 0)
  assert.equal(result.result.text, 'finished')
  assert.deepEqual(requests[1].body.messages.at(-1), { role: 'tool', tool_call_id: call.id, content: '{"size":3}' })
})

test('Q16-B: actual installed agent-loop handles tool continuation; scheduler retries, then enforces step budget',
  { skip: anchor ? false : 'Set LAB_TEST_DSH_ANCHOR to the trusted desktop runtime package.json', timeout: 30000 }, async t => {
    const { options, requests } = await fixture(t, (_, _res, n) => n === 1 ? answer('retry') :
      n === 3 ? answer('finished') : answer(null, [call]))
    const runtime = await project(t, options, `
      const officialSingleTurn = await ctx.createOfficialTurn({llm,maxSteps:2,timeoutMs:5000})
      return { officialSingleTurn, tools, memoryStore:ctx.createMemoryStore({marker:'mem-proof',other:'unwanted'}),
        async scheduler({taskId,singleTurn,input}) {
          const attempts=[]
          for (let n=0;n<2;n++) {
            const r=await singleTurn({taskId,prompt:n?'retry with count':input.prompt,
              inheritMemory:!!n,allowedMemoryKeys:['marker']})
            attempts.push(r.official)
            if (r.toolResults[0]?.result?.size===3) return {attempts,text:r.text}
          }
          throw Error('no verified tool result')
        } }`, anchor)
    const result = await runtime.runTask({ prompt: 'count' })
    assert.equal(result.ok, true, result.error)
    assert.equal(result.engine, 'custom-scheduler')
    assert.equal(result.manifest.modelSource, 'local-model-adapter')
    assert.ok(result.manifest.officialTurn.packages.includes('@deepseek-ai/dsh-agent-loop'))
    assert.deepEqual(result.manifest.officialBusinessToolsLoaded, [])
    assert.equal(result.manifest.modelCalls, 3)
    assert.equal(result.manifest.adapterCalls, 2)
    assert.equal(result.manifest.toolCalls, 1)
    assert.equal(result.result.text, 'finished')
    const [one, two] = result.result.attempts
    assert.notEqual(one.sessionId, two.sessionId)
    assert.equal(one.steps, 1)
    assert.equal(two.steps, 2)
    assert.equal(two.reason, 'completed')
    assert.ok(two.endSeq > two.startSeq)
    assert.doesNotMatch(JSON.stringify(requests[0].body), /mem-proof/)
    assert.match(JSON.stringify(requests[1].body), /mem-proof/)
    assert.doesNotMatch(JSON.stringify(requests), /unwanted/)
    assert.deepEqual(requests[1].body.tools.map(d => d.function.name), ['count'])
    assert.deepEqual(requests[2].body.messages.find(m => m.role === 'tool'),
      { role: 'tool', tool_call_id: call.id, content: '{"size":3}' })
    const failed = await runtime.runTask({ prompt: 'step limit' })
    assert.equal(failed.ok, false)
    assert.equal(failed.error, 'LAB_OFFICIAL_STEPS')
    assert.equal(requests.length, 5)
  })
