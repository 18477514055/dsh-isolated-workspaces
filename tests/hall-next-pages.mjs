// Offline integration tests for the phase-2 client wiring in lib/client.js.
// They exercise the shipped factory with real React hooks and a fake HTTP
// boundary; no real profile, host process or filesystem state is touched.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import React from 'react'
import { act, create } from 'react-test-renderer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const require = createRequire(import.meta.url)
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const API = '/dsh-isolated-workspaces'
const MODEL = { provider: 'provider', id: 'example', name: 'Example' }
const NEW_FEATURES = {
  guide: true, context: false, gate: 'off', ledger: 'off', hub: 'off', preset: 'off',
  roles: false, knowledge: false, flows: false, preferences: false,
}
const clean = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))

function fixture(options = {}) {
  let factory
  const requests = []
  const env = {
    window: {
      __ModuleLoader__: { load(module) { factory = module.factory } },
      localStorage: { getItem: () => null, setItem() {} },
      addEventListener() {}, removeEventListener() {},
    },
    navigator: { language: options.lang === 'en' ? 'en-US' : 'zh-CN' },
    console,
    clearTimeout,
    setTimeout: (...args) => setTimeout(...args).unref(),
    async fetch(url, init) {
      const route = url.slice(API.length)
      const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : undefined
      requests.push({ route, body, method: (init && init.method) || 'GET' })
      const handler = responses[route]
      const data = typeof handler === 'function' ? await handler(body, route) : (handler || { ok: true })
      return Response.json(data)
    },
    ...(options.extras || {}),
  }
  const previewBase = {
    ok: true, readOnly: false, blocks: [], knownSessions: [],
    totalTokens: 0, grandTotalTokens: 0, budgetSegments: [],
    toolsBudget: { estimatedTokens: 0, totalTools: 0, groups: [] },
    spaceContext: { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} },
    sessionContext: null,
  }
  const responses = {
    '/catalog': {
      models: [MODEL], templates: [], plugins: [], skills: [], localTools: [],
      mcp: { servers: [], tools: [] }, externalToolGateTemplates: [],
    },
    '/main-catalog': {
      models: [MODEL], plugins: [], skills: [], localTools: [], exclusivePlugins: [],
      mainMcps: [], bridgeManagedPlugins: [],
    },
    '/spaces': { spaces: [] },
    '/spaces/metrics': { metrics: {} },
    '/events': { events: [], history: [] },
    '/doctor/reports?limit=100': { reports: [] },
    '/tools/tristate': { groups: [] },
    '/space-info': {
      ok: true, mode: 'space', spaceId: 'ws-a', spaceName: '工作区A',
      primaryDir: 'D:\\workspace-a', extraDirs: [],
      record: { id: 'ws-a', name: '工作区A', allowedGroups: [] },
    },
    '/private-assets': { items: [] },
    '/online-assets': { items: [] },
    '/context/preview': previewBase,
    ...(options.responses || {}),
  }
  // The real editors now live in the same factory. Wrap them, retaining the
  // mount spies for argument assertions without replacing the actual children.
  const instrumented = source.replace(/function (InstructionsPanel|ConfigSyncPanel)\(/g, (_,name)=>
    `function ${name}(props){return h(React.Fragment,null,globalThis.${name} && h(globalThis.${name},props),h(Real${name},props))}\nfunction Real${name}(`)
  runInNewContext(instrumented.replace(/return \{\s+name: PLUGIN_ID,/,
    'return { store, WorkspaceHallMain, SpaceSettingsPanel, GlobalSettingsSection, ContextEditorPanel, CreateWorkspaceView,'), env)
  const api = factory(require)
  let view
  async function settle() {
    for (let i = 0; i < 8; i++) {
      await act(async () => { await new Promise(resolve => setImmediate(resolve)) })
    }
  }
  return {
    ...api, env, requests, responses,
    async mount(Component, props) {
      await act(async () => { view = create(React.createElement(Component, props)) })
      await settle()
    },
    root() { return view.root },
    text() { return JSON.stringify(view.toJSON()) },
    async click(node) {
      assert.ok(node, 'Expected clickable node')
      await act(async () => { node.props.onClick() })
      await settle()
    },
    async change(node, value) {
      assert.ok(node, 'Expected input node')
      await act(async () => { node.props.onChange({ target: { value } }) })
      await settle()
    },
    async unmount() {
      await act(async () => { view?.unmount() })
    },
  }
}

function nodeWith(root, predicate) {
  return root.findAll(node => predicate(node)).find(Boolean)
}

function buttonByText(root, text) {
  return root.findAllByType('button').find(button =>
    button.children.some(child => child === text) ||
    button.findAllByType('span').some(span => span.children.includes(text)))
}

function fakeComponents(calls) {
  function InstructionsPanel(props) {
    calls.instructions.push(props)
    return React.createElement('div', {
      'data-fake-instructions': true,
      'data-readonly': String(props.readOnly),
      'data-has-request': String(typeof props.request === 'function'),
    })
  }
  function ConfigSyncPanel(props) {
    calls.sync.push(props)
    return React.createElement('div', {
      'data-fake-sync': true,
      'data-space-id': String(props.spaceId || ''),
      'data-space-count': String((props.spaces || []).length),
    })
  }
  return { InstructionsPanel, ConfigSyncPanel }
}

test('hall and standalone hall expose Resource Center without adding a hall card', async t => {
  for (const standalone of [false, true]) {
    const calls = { instructions: [], sync: [] }
    const spaces = [{ id: 'ws-a', name: '工作区A', primaryDir: 'D:\\a', extraDirs: [], instancePolicy: { outbound: 'collab', inbound: 'open', features: NEW_FEATURES } }]
    const f = fixture({
      extras: { ...fakeComponents(calls), ...(standalone ? {} : {}) },
      responses: {
        '/spaces': { spaces },
        '/resource-center': { ok: true, rows: [], spaces },
      },
    })
    if (standalone) f.env.window.__DSH_INDEPENDENT_HALL__ = true
    await f.mount(f.WorkspaceHallMain)
    const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
    assert.equal(cards.length, 12, 'existing eight feature cards and four role cards must stay intact')
    assert.match(f.text(), standalone ? /独立大厅/ : /运行中/)
    await f.click(nodeWith(f.root(), n => n.props?.['data-hall-resources'] === true))
    assert.match(f.text(), /Resource Center|资源中心/)
    const rc = nodeWith(f.root(), n => n.props?.['data-rc-root'] === true)
    assert.ok(rc, 'inlined ResourceCenterPanel should render')
    assert.match(f.text(), /大厅视图|Hall view/)
    const get = f.requests.find(r => r.route === '/resource-center' && r.method === 'GET')
    assert.ok(get)
    assert.equal(get.body, undefined, 'GET /resource-center must not carry a body')
    const sync = nodeWith(f.root(), n => n.props?.['data-fake-sync'] === true)
    assert.ok(sync, 'ConfigSyncPanel should be called when the fragment exists')
    assert.equal(sync.props['data-space-id'], '', 'hall sync uses an empty spaceId')
    assert.equal(calls.sync.at(-1).spaceId, '')
    assert.ok(Array.isArray(calls.sync.at(-1).spaces))
    await f.unmount()
  }
})

test('space settings wires policy and Resource Center to the real space id', async t => {
  const calls = { instructions: [], sync: [] }
  let policy = { outbound: 'collab', inbound: 'open', features: { ...NEW_FEATURES }, legacy: false }
  const f = fixture({
    extras: fakeComponents(calls),
    responses: {
      '/instance-policy': body => {
        if (!body) return { ok: true, mode: 'space', spaceId: 'ws-a', policy: clean(policy), needsReload: false }
        policy = { ...clean(body.instancePolicy), legacy: false }
        return { ok: true, mode: 'space', spaceId: 'ws-a', policy: clean(policy), needsReload: true }
      },
      '/resource-center': { ok: true, rows: [], spaces: [{ id: 'ws-a', name: '工作区A' }] },
    },
  })
  await f.mount(f.SpaceSettingsPanel)
  await f.click(nodeWith(f.root(), n => n.props?.['data-section'] === 'policy'))
  const panel = nodeWith(f.root(), n => n.props?.['data-panel'] === 'instance-policy')
  assert.ok(panel)
  assert.equal(panel.props['data-main'], 'false')
  assert.ok(f.requests.some(r => r.route === '/instance-policy' && r.method === 'GET' && r.body === undefined))
  assert.ok(nodeWith(f.root(), n => n.props?.['data-section'] === 'outbound'), 'space policy still exposes outbound choices')

  await f.click(nodeWith(f.root(), n => n.props?.['data-policy'] === 'outbound' && n.props?.['data-value'] === 'self'))
  await f.click(nodeWith(f.root(), n => n.props?.['data-action'] === 'save-policy'))
  const save = f.requests.find(r => r.route === '/instance-policy' && r.method === 'POST')
  assert.ok(save)
  assert.equal(save.body.instancePolicy.outbound, 'self')
  assert.equal(save.body.instancePolicy.inbound, 'open')
  assert.equal('legacy' in save.body.instancePolicy, false)
  assert.equal(save.body.instancePolicy.features.guide, true)
  assert.equal(f.store.state.needsReload, true)

  await f.click(nodeWith(f.root(), n => n.props?.['data-section'] === 'resources'))
  assert.ok(nodeWith(f.root(), n => n.props?.['data-rc-root'] === true))
  assert.match(f.text(), /当前空间：.*工作区A|Current workspace: .*工作区A/)
  const sync = nodeWith(f.root(), n => n.props?.['data-fake-sync'] === true)
  assert.ok(sync)
  assert.equal(sync.props['data-space-id'], 'ws-a')
  assert.ok(calls.sync.at(-1).spaces.some(s => s.id === 'ws-a'))
  assert.ok(f.requests.some(r => r.route === '/resource-center' && r.method === 'GET' && r.body === undefined))
  await f.unmount()
})

test('main settings only expose A/B/F, read-only context and opened sessions', async t => {
  const calls = { instructions: [], sync: [] }
  let mainPolicy = {
    outbound: 'manage', inbound: 'open', legacy: false,
    features: { ...NEW_FEATURES, roles: true, preset: 'builtin', knowledge: true },
  }
  const preview = {
    ok: true, readOnly: true, observedOnly: true, contextEnabled: false,
    blocks: [{
      category: 'system', layer: 'observed', sourceId: 'workspace:identity', title: '身份',
      enabled: true, estimatedTokens: 2, originalText: 'OBSERVED', effectiveText: 'OBSERVED', readOnly: true,
    }],
    knownSessions: ['s0'], totalTokens: 2, grandTotalTokens: 2,
    budgetSegments: [{ id: 'system', label: '系统提示词', tokens: 2, color: '#a855f7' }],
    toolsBudget: { estimatedTokens: 0, totalTools: 0, groups: [] },
    spaceContext: { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} },
    sessionContext: null,
  }
  const f = fixture({
    extras: fakeComponents(calls),
    responses: {
      '/instance-policy': body => {
        if (!body) return {
          ok: true, mode: 'main', spaceId: 'main', policy: clean(mainPolicy), needsReload: false,
          sessions: [{ id: 's1', title: '会话一' }, { id: 's0', title: '' }],
        }
        mainPolicy = { ...clean(body.instancePolicy), outbound: 'manage', inbound: 'open', legacy: false }
        return { ok: true, mode: 'main', spaceId: 'main', policy: clean(mainPolicy), needsReload: false }
      },
      '/context/preview': preview,
      '/context/preview?sessionId=s1': preview,
    },
  })
  await f.mount(f.GlobalSettingsSection)
  assert.ok(nodeWith(f.root(), n => n.props?.['data-main-context'] === true))
  const policyPanel = nodeWith(f.root(), n => n.props?.['data-panel'] === 'instance-policy')
  assert.ok(policyPanel)
  assert.equal(policyPanel.props['data-main'], 'true')
  assert.equal(Boolean(nodeWith(f.root(), n => n.props?.['data-section'] === 'outbound')), false)
  assert.equal(Boolean(nodeWith(f.root(), n => n.props?.['data-section'] === 'inbound')), false)
  assert.ok(nodeWith(f.root(), n => n.props?.['data-main-feature-entry'] === 'roles'))
  assert.ok(nodeWith(f.root(), n => n.props?.['data-main-feature-entry'] === 'preset'))
  assert.ok(nodeWith(f.root(), n => n.props?.['data-main-feature-entry'] === 'workbench'))

  const context = nodeWith(f.root(), n => n.props?.['data-context-readonly'] === 'true')
  assert.ok(context)
  assert.ok(nodeWith(f.root(), n => n.props?.['data-context-readonly-notice'] === 'true'))
  const addButton = buttonByText(f.root(), '＋ 新增注入块')
  assert.ok(addButton)
  assert.equal(addButton.props.disabled, true, 'read-only preview disables context editing')
  const instructions = nodeWith(f.root(), n => n.props?.['data-fake-instructions'] === true)
  assert.ok(instructions)
  assert.equal(instructions.props['data-readonly'], 'true')
  assert.equal(instructions.props['data-has-request'], 'true')
  assert.equal(calls.instructions.at(-1).readOnly, true)
  assert.equal(typeof calls.instructions.at(-1).request, 'function')
  assert.match(f.text(), /OBSERVED/)

  await f.click(buttonByText(f.root(), '单对话层（仅本对话）'))
  assert.match(f.text(), /会话一 · s1/)
  const sessionSelect = nodeWith(f.root(), n => n.props?.['data-context-readonly'] === 'true')
    .findAllByType('select').find(s => s.props.value === '')
  await f.change(sessionSelect, 's1')
  assert.ok(f.requests.some(r => r.route === '/context/preview?sessionId=s1' && r.method === 'GET' && r.body === undefined))

  await act(async () => { nodeWith(f.root(), n => n.props?.['data-feature'] === 'context').props.onChange({ target: { checked: true } }) })
  await f.click(nodeWith(f.root(), n => n.props?.['data-action'] === 'save-policy'))
  const saved = f.requests.find(r => r.route === '/instance-policy' && r.method === 'POST')
  assert.ok(saved)
  assert.deepEqual(Object.keys(saved.body), ['instancePolicy'])
  assert.deepEqual(Object.keys(saved.body.instancePolicy).sort(), ['features'])
  assert.equal(saved.body.instancePolicy.features.context, true)
  await f.unmount()
})

test('main settings hide F entries until the matching enhancements are enabled', async t => {
  const f = fixture({
    responses: {
      '/instance-policy': {
        ok: true, mode: 'main', spaceId: 'main', sessions: [],
        policy: { outbound: 'manage', inbound: 'open', features: { ...NEW_FEATURES }, legacy: false },
      },
      '/context/preview': { ok: true, readOnly: true, blocks: [], knownSessions: [], totalTokens: 0, grandTotalTokens: 0, budgetSegments: [], toolsBudget: { estimatedTokens: 0, totalTools: 0, groups: [] }, spaceContext: { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} }, sessionContext: null },
    },
  })
  await f.mount(f.GlobalSettingsSection)
  assert.equal(Boolean(nodeWith(f.root(), n => n.props?.['data-main-enabled-features'] === true)), false)
  await f.unmount()
})

test('creation chooser supports four modes and sends mode-specific payloads', async t => {
  const spaces = [
    { id: 'ws-a', name: '已有A', primaryDir: 'D:\\old', extraDirs: [], instancePolicy: { outbound: 'manage', inbound: 'protected', features: { ...NEW_FEATURES } } },
    { id: 'ws-arch', name: '已归档', archived: true },
  ]
  const templates = [{ name: '模板A', plugins: ['p1'], allowedGroups: ['builtin:filesystem'], models: { allowed: [], defaultModel: null } }]
  const make = () => fixture({
    responses: {
      '/spaces': { spaces },
      '/catalog': { models: [MODEL], templates, plugins: [], skills: [], localTools: [], mcp: { servers: [], tools: [] }, externalToolGateTemplates: [] },
      '/spaces/create': body => ({ ok: true, space: { id: 'ws-new', name: body.name } }),
      '/spaces/start': { ok: true, runtime: { launchUrl: 'http://127.0.0.1:9', origin: 'http://127.0.0.1:9', port: 9, state: 'running' } },
    },
  })

  // Quick create: policy is edited in the controlled wizard, but the payload
  // stays minimal and never sends old default allowlists/models.
  let f = make()
  await f.mount(f.WorkspaceHallMain)
  await f.click(f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')[0])
  assert.equal(nodeWith(f.root(), n => n.props?.['data-component'] === 'creation-chooser').props['data-mode'], 'custom')
  assert.deepEqual(f.root().findAll(n => n.type === 'button' && n.props?.['data-mode']).map(n => n.props['data-mode']), ['quick', 'custom', 'template', 'copy'])
  await f.click(nodeWith(f.root(), n => n.props?.['data-mode'] === 'quick'))
  await f.click(nodeWith(f.root(), n => n.props?.['data-policy'] === 'outbound' && n.props?.['data-value'] === 'self'))
  const quickInputs = f.root().findAllByType('input')
  await f.change(quickInputs.find(i => i.props.placeholder?.includes('逆向工程')), '快速空间')
  await f.change(quickInputs.find(i => i.props.placeholder?.includes('my-project')), 'D:\\quick')
  await f.click(buttonByText(f.root(), '创建并立即进入'))
  let body = f.requests.find(r => r.route === '/spaces/create' && r.method === 'POST').body
  assert.deepEqual(Object.keys(body).sort(), ['creationMode', 'instancePolicy', 'isolationMode', 'isolationOptions', 'name', 'primaryDir'])
  assert.equal(body.creationMode, 'quick')
  assert.equal(body.name, '快速空间')
  assert.equal(body.instancePolicy.outbound, 'self')
  assert.equal(body.instancePolicy.inbound, 'open')
  assert.equal(body.instancePolicy.features.guide, true)
  assert.equal('legacy' in body.instancePolicy, false)
  await f.unmount()

  // Copy: only the contract whitelist is sent; default arrays must not overwrite
  // the source's plugins/models/allowlists and inherited policy.
  f = make()
  await f.mount(f.WorkspaceHallMain)
  await f.click(f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')[0])
  await f.click(nodeWith(f.root(), n => n.props?.['data-mode'] === 'copy'))
  await f.change(nodeWith(f.root(), n => String(n.props?.['data-copy-select']) === 'true'), 'ws-a')
  assert.match(f.text(), /对外档位与入站保护按来源的现值继承/)
  assert.match(f.text(), /继承的对外能力/)
  assert.match(f.text(), /协作和管理/)
  assert.match(f.text(), /防改/)
  const copyInputs = f.root().findAllByType('input')
  await f.change(copyInputs.find(i => i.props.placeholder?.includes('已有空间的副本')), '复制空间')
  await f.change(copyInputs.find(i => i.props.placeholder?.includes('main-repo')), 'D:\\copied')
  const confirm = f.root().findAllByType('input').find(i => i.props.type === 'checkbox')
  await act(async () => { confirm.props.onChange({ target: { checked: true } }) })
  await f.click(buttonByText(f.root(), '创建并立即进入'))
  body = f.requests.find(r => r.route === '/spaces/create' && r.method === 'POST').body
  assert.deepEqual(Object.keys(body).sort(), ['confirmAccountReuse', 'copyFrom', 'creationMode', 'extraDirs', 'name', 'primaryDir'])
  assert.equal(body.creationMode, 'copy')
  assert.equal(body.copyFrom, 'ws-a')
  assert.equal(body.confirmAccountReuse, true)
  assert.deepEqual(body.extraDirs, [])
  assert.equal('plugins' in body, false)
  assert.equal('models' in body, false)
  assert.equal('allowedGroups' in body, false)
  assert.equal('instancePolicy' in body, false)
  await f.unmount()

  // Template: old editable fields are preserved and the new mode/policy fields
  // are added without dropping templateRef/appSettings behavior.
  f = make()
  await f.mount(f.WorkspaceHallMain)
  await f.click(f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')[0])
  await f.change(f.root().findAllByType('select')[0], '模板A')
  const tplInputs = f.root().findAllByType('input')
  await f.change(tplInputs.find(i => i.props.placeholder?.includes('逆向分析空间')), '模板空间')
  await f.change(tplInputs.find(i => i.props.placeholder?.includes('main-repo')), 'D:\\template')
  await f.click(buttonByText(f.root(), '下一步：微调配置 →'))
  await f.click(buttonByText(f.root(), '下一步：微调配置 →'))
  await f.click(buttonByText(f.root(), '创建并立即进入'))
  body = f.requests.find(r => r.route === '/spaces/create' && r.method === 'POST').body
  assert.equal(body.creationMode, 'template')
  assert.equal(body.templateRef, '模板A')
  assert.deepEqual(body.plugins, ['p1'])
  assert.deepEqual(body.allowedGroups, ['builtin:filesystem'])
  assert.ok(body.instancePolicy && body.instancePolicy.features.guide === true)
  await f.unmount()
})

test('custom setup combines specific current catalog names, never hidden account fields, private-only assets or wildcards', async t=>{
  const f=fixture({responses:{
    '/spaces':{spaces:[{id:'ws-x',name:'X',plugins:['alpha','private-only'],allowedSkills:['*','s'],models:{allowed:['p/m'],customProviders:[{id:'secret'}]}},{id:'ws-y',name:'Y',plugins:['alpha','beta'],allowedLocalTools:['local']}]},
    '/catalog':{templates:[],plugins:[{id:'alpha'},{id:'beta'}],skills:[{name:'s'}],localTools:[{name:'local'}],models:[{provider:'p',id:'m'}],mcp:{servers:[],tools:[]}},
    '/spaces/create':body=>({ok:true,space:{id:'ws-new',name:body.name}}),
    '/spaces/start':{ok:true,runtime:{launchUrl:'http://127.0.0.1:9',origin:'http://127.0.0.1:9',port:9,state:'running'}},
  }})
  await f.mount(f.WorkspaceHallMain);t.after(()=>f.unmount())
  await f.click(nodeWith(f.root(),n=>n.props?.className==='dshws-card'&&typeof n.props.onClick==='function'))
  const inputs=f.root().findAllByType('input')
  await f.change(inputs.find(i=>i.props.placeholder?.includes('逆向分析空间')),'Mixed')
  await f.change(inputs.find(i=>i.props.placeholder?.includes('main-repo')),'D:\\mixed')
  await f.click(buttonByText(f.root(),'下一步 →'))
  for(const id of ['ws-x','ws-y']){
    const picker=f.root().findByProps({'data-creation-sources':true})
    await f.change(picker.findByType('select'),id)
    await f.click(picker.findByType('button'))
  }
  await f.click(buttonByText(f.root(),'下一步 →'))
  await f.click(buttonByText(f.root(),'创建并立即进入'))
  const body=f.requests.find(r=>r.route==='/spaces/create'&&r.method==='POST').body
  assert.deepEqual(body.plugins,['alpha','beta']);assert.deepEqual(body.allowedSkills,['s']);assert.deepEqual(body.allowedLocalTools,['local'])
  assert.deepEqual(body.models.allowed,['p/m']);assert.equal(body.models.customProviders,undefined);assert.equal(body.ledger.autoInit,false)
})

test('English UI keeps the new panels and guarded components translated', async t => {
  const calls = { instructions: [], sync: [] }
  const f = fixture({
    lang: 'en',
    extras: fakeComponents(calls),
    responses: {
      '/resource-center': { ok: true, rows: [], spaces: [] },
      '/context/preview': {
        ok: true, readOnly: true, blocks: [], knownSessions: [], totalTokens: 0, grandTotalTokens: 0,
        budgetSegments: [], toolsBudget: { estimatedTokens: 0, totalTools: 0, groups: [] },
        spaceContext: { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} }, sessionContext: null,
      },
      '/instance-policy': { ok: true, mode: 'space', spaceId: 'ws-a', policy: { outbound: 'collab', inbound: 'open', features: { ...NEW_FEATURES }, legacy: false } },
    },
  })
  await f.mount(f.SpaceSettingsPanel)
  await f.click(nodeWith(f.root(), n => n.props?.['data-section'] === 'policy'))
  assert.match(f.text(), /Instance policy/)
  await f.click(nodeWith(f.root(), n => n.props?.['data-section'] === 'resources'))
  assert.match(f.text(), /Resource Center/)
  assert.ok(nodeWith(f.root(), n => n.props?.['data-fake-sync'] === true))
  await f.unmount()
})
