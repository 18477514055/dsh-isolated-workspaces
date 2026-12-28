// node tests/role-model-guard.mjs [DSH 的 node_modules/@deepseek-ai 目录]
// 默认纯内存；提供路径时额外用官方 Cordis、AgentModel、LlmRuntime 和假适配器重放请求。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { installModelGuard } from '../lib/model-guard.js'

const A = { provider: 'a', model: 'same' }
const B = { provider: 'b', model: 'same' }
const C = { provider: 'c', model: 'c/nested' }
const route = { from: 'a/same', to: 'b/same' }
const role = { modelPreference: 'b/same', routes: [] }

function fixture({legacy=true}={}) {
  const events = new EventEmitter()
  const ctx = {
    on(name, fn) {
      events.on(name, fn)
      return () => events.off(name, fn)
    },
  }
  const models = { allowed: ['a/same', 'b/same', 'c/c/nested'], defaultModel: 'a/same' }
  const roles = new Map([['editor', role]])
  const guard = installModelGuard({
    ctx, getSpaceRecord: () => ({ models }),
    ...(legacy?{getRolePolicy: id => roles.get(id) ?? null}:{}),
  })
  const calls = []
  const fire = (selection, sessionId = 'editor') => {
    const request = { ...selection, sessionId }
    const [stream] = events.listeners('llm/stream')
    return stream(request, () => calls.push([request.provider, request.model]))
  }
  const agent = {
    session: { id: 'editor' },
    model: { current: A, select(next) { this.current = next } },
  }
  return { events, agent, models, roles, guard, calls, fire }
}

// 2.0 no longer connects the role resolver to the model guard. Keep the legacy
// adapter tests below for callers still using this low-level compatibility seam.
{
  const {events,agent,guard,models,roles,fire,calls}=fixture({legacy:false})
  roles.set('editor',{modelPreference:'b/same',routes:[route]})
  agent.model.current=undefined
  events.emit('agent/created',{agent,source:'startup'})
  assert.equal(agent.model.current,undefined)
  assert.equal(events.listenerCount('agent/pre-step'),0)
  agent.model.select(A);fire(A)
  models.allowed=['c/c/nested'];models.defaultModel='c/c/nested'
  events.emit('workspace/changed')
  assert.deepEqual(agent.model.current,C)
  fire(agent.model.current)
  assert.deepEqual(calls,[['a','same'],['c','c/nested']])
  assert.deepEqual(guard.getFallbackNotices().map(x=>x.type),['model-fallback'])
  guard.dispose();assert.equal(events.eventNames().length,0)
}

{
  const { events, agent, guard, models, fire, calls } = fixture()
  events.emit('agent/created', { agent })
  fire(agent.model.current)
  agent.model.select(C)
  events.emit('workspace/changed')
  fire(agent.model.current)
  assert.deepEqual(calls, [['a', 'same'], ['c', 'c/nested']])
  assert.deepEqual(guard.getFallbackNotices(), [])
  agent.model.current = undefined
  guard.enforceAgentModel(agent)
  assert.deepEqual(agent.model.current, A, '空间默认优先于偏好')
  models.defaultModel = ''
  agent.model.current = undefined
  guard.enforceAgentModel(agent)
  assert.deepEqual(agent.model.current, B, '没有确定值才采用偏好，白名单首项不是默认')
  events.emit('agent/disposed', { agent })
  agent.model.current = undefined
  events.emit('workspace/changed')
  assert.equal(agent.model.current, undefined)
  guard.dispose()
  assert.equal(events.eventNames().length, 0)
}

{
  const { events, agent, models, roles, guard, calls, fire } = fixture()
  models.allowed = ['same', 'b/same', 'c/nested']
  models.spaceCustomProviders = ['a']
  models.defaultModel = 'b/same'
  events.emit('agent/created', agent)
  events.emit('workspace/changed')
  assert.deepEqual(agent.model.current, A)
  assert.throws(() => fire(A), /白名单.*路由/)
  assert.throws(() => fire(C), /白名单/)
  assert.throws(() => fire({ model: 'b/same' }), /provider\/model/)
  roles.set('editor', { routes: [{ ...route, from: 'other/same' }, { ...route, to: 'c/same' }] })
  assert.throws(() => fire(A), /显式路由/)
  assert.equal(guard.getFallbackNotices().at(-1).type, 'role-model-blocked')
  assert.deepEqual(calls, [], '无路由、不同源、禁用目标、裸 ID、自有提供商都不能误发')
  roles.set('editor', { routes: [route] })
  fire(A)
  assert.deepEqual(calls, [['b', 'same']])
  assert.match(guard.getFallbackNotices().at(-1).message, /a\/same.*b\/same/)
  roles.set('editor', Promise.resolve(null))
  assert.throws(() => fire(A), /角色策略/)
  guard.dispose()
}

{
  const { events, agent, models, roles, guard, calls, fire } = fixture()
  models.allowed = ['b/same']
  models.defaultModel = 'b/same'
  roles.clear()
  events.emit('agent/created', { agent, source: 'startup' })
  roles.set('editor', role)
  events.emit('agent/status', { agent, status: 'running' })
  assert.deepEqual(agent.model.current, A, '创建与绑定之间不提前自动回退')
  roles.clear()
  events.emit('agent/status', { agent, status: 'running' })
  assert.deepEqual(agent.model.current, B)
  fire(A, 'normal')
  fire(A, '')
  assert.deepEqual(calls, [['b', 'same'], ['b', 'same']])
  guard.dispose()
}
console.log('PASS: 2.0 workspace-only decisions, legacy opt-in routes, blocked calls, fallback and disposal')

if (process.argv[2]) {
  const load = pkg => import(pathToFileURL(join(process.argv[2], pkg, 'lib', 'index.js')))
  const { Context } = await load('cordis')
  const { AgentModel, agentEvents } = await load('dsh-agent')
  const { LlmAdapter, LlmRuntime, markAgentLoopRequest } = await load('dsh-llm')
  const ctx = new Context()
  const llm = new LlmRuntime(ctx)
  const sent = []
  class MockAdapter extends LlmAdapter {
    constructor(provider) { super(); this.provider = provider }
    async *stream(options) {
      assert.equal(options.provider, this.provider, '请求必须实际发给该提供商的适配器')
      sent.push([options.sessionId, options.provider, options.model])
      yield { type: 'finish', reason: 'stop' }
    }
  }
  const disposers = ['a', 'b', 'c'].map(provider => llm.registerAdapter([provider], new MockAdapter(provider)))
  const models = { allowed: ['a/same', 'b/same', 'c/c/nested'], defaultModel: 'a/same' }
  let policy = role
  const guard = installModelGuard({
    ctx, getSpaceRecord: () => ({ models }), getRolePolicy: id => id === 'editor' ? policy : null,
  })
  const state = { pending: null, lastUsed: null }
  const session = {
    id: 'editor', append(type, value) {
      assert.equal(type, 'model/selection')
      state.pending = value
    },
  }
  const agent = { id: session.id, session, model: new AgentModel(() => state, session, A) }
  const dispatch = agentEvents(ctx, agent)
  async function turn() {
    dispatch.emit('agent/status', { status: 'running' })
    const modelSelection = agent.model.current()
    await dispatch.waterfall('agent/pre-step', { modelSelection }, async () => ({ kind: 'enter' }))
    const prepared = await llm.prepareCall(modelSelection)
    const request = markAgentLoopRequest(Object.freeze({ ...prepared.config, messages: [], sessionId: session.id }))
    await Array.fromAsync(prepared.stream(request))
  }
  try {
    await dispatch.serial('agent/created', { source: 'startup' })
    await turn()
    agent.model.select(C)
    await turn()
    assert.deepEqual(sent.splice(0), [['editor', 'a', 'same'], ['editor', 'c', 'c/nested']])
    models.allowed = ['b/same']
    models.defaultModel = 'b/same'
    agent.model.select(A)
    await assert.rejects(turn, /白名单.*显式路由/)
    const frozen = Object.freeze({ ...A, messages: [], sessionId: session.id, purpose: 'session-title' })
    assert.throws(() => llm.stream(frozen), /白名单/)
    assert.deepEqual(sent, [])
    policy = { routes: [route] }
    await turn()
    assert.deepEqual(agent.model.current(), B)
    assert.equal(guard.getFallbackNotices().at(-1).type, 'role-model-route')
    const title = await llm.prepareCall(A)
    await Array.fromAsync(title.stream(frozen))
    assert.deepEqual(sent.splice(0), [['editor', 'b', 'same'], ['editor', 'b', 'same']])
    // 主循环已记下 A 的头部，此时不允许冒名重放给 B；新一轮再走路由。
    const stale = await llm.prepareCall(A)
    const request = markAgentLoopRequest(Object.freeze({ ...A, messages: [], sessionId: session.id }))
    assert.throws(() => stale.stream(request), /发送前策略发生变化/)
    models.allowed = []
    agent.model.select({ provider: 'missing', model: 'same' })
    await assert.rejects(turn, /提供商未注册/)
    assert.deepEqual(sent, [])
    policy = { routes: [{ from: 'missing/same', to: 'b/same' }] }
    await turn()
    assert.deepEqual(sent, [['editor', 'b', 'same']])
    console.log('PASS: Cordis + AgentModel + LlmRuntime, frozen prepared calls with in-memory adapter')
  } finally {
    dispatch.emit('agent/disposed', {})
    guard.dispose()
    for (const off of disposers) off()
  }
}
