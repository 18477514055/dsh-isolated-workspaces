// node tests/role-compat.mjs — 仅内存模拟；不启动 Host、不读取用户会话、不访问网络。
import assert from 'node:assert/strict'
import test from 'node:test'
import { handleSpaceDelegateRoute } from '../lib/space-delegate.js'
import { installPresetSwapBridge } from '../lib/preset-swap-bridge.js'

const route = (operation, options, body = {}) => handleSpaceDelegateRoute({
  route: `/internal/delegate/${operation}`, method: 'POST', body, ...options,
  policy:{getSpaceRecord:()=>({id:'test',instancePolicy:{inbound:'open'}}),...options.policy},
})

test('rc.4: planMode 未 inject、默认模型异常、部分提供商失败不影响其余能力', async () => {
  const ctx = {
    get(key) { if (key === 'planMode') throw new Error('no inject') },
    get planMode() { throw new Error('cannot get property "planMode" without inject') },
    agentDefaultModel: { async currentSelection() { throw new Error('offline') } },
    permissionPresets: { catalog: () => ['workspace-write'] },
    agentPresets: { list: () => [{ id: 'minimal' }], defaultId: 'minimal' },
    agentTeams: { setEnabled() {} },
    llm: {
      listProviders: () => ['a', 'b', 'c'],
      listModels(provider) { if (provider === 'c') throw new Error('offline'); return ['same'] },
      resolveModelInfo: () => ({ context: { contextWindow: 32768 } }),
    },
  }
  const policy = { allowedModelsOf: () => ['a/same', 'same'] }
  const presetSwap = { listPresetsDetailed() { throw new Error('bridge missing') } }
  const { status, body } = await route('capabilities', { ctx, policy, presetSwap })
  assert.equal(status, 200)
  assert.equal(body.supportsPlanMode, null)
  assert.equal(body.capabilityStatus.planMode, 'unknown')
  assert.equal(body.supportsAgentTeams, true)
  assert.equal(body.capabilityStatus.agentDefaultModel, 'unknown')
  assert.equal(body.defaultModel, null)
  assert.equal(body.capabilityStatus.llm, 'partial')
  assert.deepEqual(body.models.map(m => m.key), ['a/same'])
  assert.equal(body.models[0].contextWindow, 32768)
  assert.equal(body.defaultAgentPreset, 'minimal')
  assert.equal(body.agentPresets[0].id, 'minimal')
  assert.deepEqual(body.permissionPresets, ['workspace-write'])
})

test('区分缺失与探测失败，单项失败不泄露原始错误', async () => {
  const ctx = { get llm() { throw new Error('private') }, permissionPresets: { async catalog() { throw new Error('private') } } }
  const { body } = await route('capabilities', { ctx })
  assert.equal(body.ok, true)
  assert.equal(body.supportsPlanMode, false)
  assert.equal(body.capabilityStatus.planMode, 'missing')
  assert.equal(body.capabilityStatus.permissionPresets, 'unknown')
  assert.equal(body.capabilityStatus.llm, 'unknown')
  assert.doesNotMatch(JSON.stringify(body), /private/)
})

test('预设清单兼容 rc.4 与旧行：条件、未知、禁用、零值状态及重复模块', async () => {
  let reads = 0
  const agentPresets = {
    list: () => [{ id: 'minimal' }, { id: 'empty' }, { id: 'unreadable' }],
    compositionInventory() {
      reads++
      return [{ id: 'minimal', rows: [
        { entryId: 'one', moduleName: 'mod', enabled: 'conditional', condition: 'flag' },
        { entryId: null, moduleName: 'mod', enabled: false, fiberState: 0 },
        { id: 'two', name: 'legacy', disabled: false, status: 'active' },
        { id: 'three', name: 'unknown' },
      ] }, { id: 'empty', rows: [] }]
    },
    readDocument: () => ({ yaml: 'id: minimal' }),
  }
  const bridge = installPresetSwapBridge({ ctx: { agentPresets } })
  const { preset } = await bridge.getPresetDetail('minimal')
  assert.equal(reads, 1)
  assert.equal(preset.pluginCount, 3)
  assert.deepEqual(preset.plugins, ['mod', 'legacy', 'unknown'])
  assert.equal(preset.document, 'id: minimal')
  const [conditional, off, old, unknown] = preset.compositionRows
  assert.equal(conditional.id, 'one')
  assert.equal(conditional.name, 'mod')
  assert.equal(conditional.enabled, 'conditional')
  assert.equal(conditional.condition, 'flag')
  assert.equal(conditional.disabled, null)
  assert.equal(off.state, 0)
  assert.equal(off.disabled, true)
  assert.equal(old.enabled, true)
  assert.equal(old.state, 'active')
  assert.equal(unknown.enabled, null)
  assert.equal(unknown.disabled, null)
  assert.equal((await bridge.getPresetDetail('empty')).preset.pluginCount, 0)
  assert.equal((await bridge.getPresetDetail('unreadable')).preset.pluginCount, null)
  agentPresets.compositionInventory = () => { throw new Error('offline') }
  assert.equal((await bridge.getPresetDetail('minimal')).preset.compositionRows, null)
})

function fixture() {
  const log = []
  let selected = { provider: 'a', model: 'same' }
  const model = {
    current: () => selected,
    select(value) { log.push(['model', value]); selected = value },
  }
  const ctx = {
    sessionController: {
      create(req) { log.push(['create', req.agentPreset]); return { sessionId: 'new' } },
      fork(req) { log.push(['fork', req.sessionId]); return { sessionId: 'branch' } },
      state: () => ({ cursor: 1 }),
      prompt({ sessionId }) { log.push(['prompt', sessionId, selected.provider, selected.model]) },
    },
    llm: {
      resolveModelInfo: (provider, id) => ({ provider, id }),
      resolveCallConfig: config => config,
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'b', model: 'same' }) },
    agents: { get: () => ({ model }) },
  }
  const policy = { spaceId: 'test', allowedModelsOf: () => ['a/same', 'b/same'] }
  const roles = {
    prepareDelegate(sessionId,requestId,roleId) {
      assert.match(requestId,/^dshws-del-/)
      log.push(['temporary',sessionId,roleId])
      return {receipt:{roleApplied:{ok:true,roleId,temporary:true}},release(){log.push(['released',sessionId])}}
    },
    async select(sessionId, roleId, options) {
      await Promise.resolve()
      log.push(['role', sessionId, roleId, options])
      return { ok: true, roleId }
    },
  }
  const presetSwap = {
    switchSessionPreset(sid, id) { log.push(['preset', sid, id]); return { ok: true, current: id } },
  }
  return { log, opts: { ctx, roles, policy, presetSwap } }
}

for (const [label, operation, request, target, start] of [
  ['新建', 'run', { mode: 'async' }, 'new', ['create', 'minimal']],
  ['分叉委托', 'run', { forkFromSessionId: 'old' }, 'branch', ['fork', 'old']],
  ['直接分叉', 'session-op', { action: 'fork', sessionId: 'old' }, 'branch', ['fork', 'old']],
  ['续聊', 'run', { sessionId: 'old' }, 'old'],
  ['配置', 'session-op', { action: 'configure', sessionId: 'old' }, 'old'],
]) {
  test(`${label}：委托角色仅限当前请求，显式预设与模型独立，续聊保留原提供商`, async () => {
    const { log, opts } = fixture()
    const choices = { model: 'b/same', agentPreset: 'minimal' }
    const { body } = await route(operation, opts, { ...request, ...choices, roleId: 'editor', prompt: 'test' })
    assert.equal(body.ok, true)
    assert.deepEqual(body.roleApplied, { ok: true, roleId: 'editor',...(operation==='run'?{temporary:true}:{}) })
    assert.equal(body.sessionId, target)
    assert.deepEqual(log, [
      ...(start ? [start, ['model', { provider: 'b', model: 'same' }]] : []),
      ...(operation==='session-op'?[['role',target,'editor',undefined]]:[]),
      ...(target==='new'?[]:[['preset',target,'minimal']]),
      ...(operation === 'run' ? [['temporary',target,'editor'],['prompt', target, start ? 'b' : 'a', 'same']] : []),
    ])
  })
}

test('空串恢复官方；未传角色不依赖角色服务、不改变创建和回执', async () => {
  const { opts, log } = fixture()
  const reset = await route('session-op', opts, { action: 'configure', sessionId: 'old', roleId: '' })
  assert.equal(reset.body.roleApplied.roleId, '')
  assert.equal(log[0][2], '')
  const original = await route('run', { ...opts, roles: null }, { prompt: 'hello', agentPreset: 'minimal' })
  assert.equal(original.body.ok, true)
  assert.equal('roleApplied' in original.body, false)
  assert.deepEqual(log.slice(1), [['create', 'minimal'], ['prompt', 'new', 'a', 'same']])
})

test('角色丢失、拒绝或抛错，阻断预设、发送及后续配置', async () => {
  const reject={checkDelegateChoice(){throw Error('stale')},prepareDelegate(){assert.fail('must not submit a stale role')}}
  for (const roles of [null, { ...reject,select: () => ({ ok: false, error: 'busy' }) }, { ...reject,async select() { throw new Error('offline') } }]) {
    for (const operation of ['run', 'session-op']) {
      const { opts, log } = fixture()
      const request = { action: 'configure', sessionId: 'old', roleId: 'editor', agentPreset: 'minimal', prompt: 'test' }
      const result = await route(operation, { ...opts, roles }, request)
      assert.equal(result.body.ok, false)
      assert.equal(result.status, roles ? 400 : 503)
      assert.deepEqual(log, [])
    }
  }
})

test('模型必须精确匹配 provider/model；裸白名单、解析失败及回读错配不发请求', async () => {
  for (const [model, change] of [
    ['same'], ['a/ '], [{ provider: 'a/b', model: 'same' }],
    ['b/same', o => { o.policy.allowedModelsOf = () => ['a/same', 'same'] }],
    ['b/same', o => { o.ctx.llm.resolveModelInfo = () => { throw new Error('offline') } }],
    ['b/same', o => { o.ctx.llm.resolveCallConfig = () => ({ provider: 'a', model: 'same' }) }],
    ['b/same', o => { o.ctx.agents.get().model.select = () => {} }],
  ]) {
    const { opts, log } = fixture()
    change?.(opts)
    const result = await route('run', opts, { prompt: 'test', roleId: 'editor', model })
    assert.equal(result.body.ok, false)
    assert.deepEqual(log, [['create', undefined]])
  }
})

test('配置思考强度时，冷会话不能使用空间默认值顶替当前模型', async () => {
  const { opts, log } = fixture()
  opts.ctx.agents.get = () => null
  await assert.rejects(route('session-op', opts, {
    action: 'configure', roleId: 'editor', sessionId: 'old', reasoningEffort: 'high',
  }), /当前模型/)
  assert.deepEqual(log, [])
})
