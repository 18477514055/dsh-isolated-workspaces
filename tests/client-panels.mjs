// Run with npm run test:panels. Exercise the shipped factory with real React hooks.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import test from 'node:test'
import DoctorPanel from '../lib/hall/doctor.client.js'
import PrivateEditor from '../lib/hall/private-editor.client.js'
import OnlineEditor from '../lib/hall/online-editor.client.js'
import Capabilities from '../lib/hall/capabilities.client.js'
import {newPolicy} from '../lib/instance-policy.js'

const require = createRequire(import.meta.url)
const React = require('react')
const { create, act } = require('react-test-renderer')
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const model = { provider: 'provider', id: 'example', name: 'Example' }
function fixture(models = [model], loadLayout) {
  let factory
  const requests = []
  const responses = {
    '/private-assets':({kind,action})=>({ok:true,items:[],kind,action}),
    '/online-assets':({kind,action})=>({ok:true,items:[],kind,action}),
    '/catalog': { ok:true, models,templates:[],plugins:[],skills:[],localTools:[],mcp:{servers:[],tools:[]} }, '/main-catalog': { ok:true,models,plugins:[],skills:[],localTools:[] }, '/spaces': { spaces: [] },
    '/space-info': { record: {id:'ws-a',name:'示例空间'} }, '/context/preview': { knownSessions: ['s1'] },
    '/resource-center':{ok:true,rows:[],spaces:[]},'/tools/tristate':{ok:true,groups:[]},
    '/hall/capabilities':{ok:true,sessions:[],rows:[],items:[],counts:{known:0,visible:0,declared:0},computer:{},families:{},named:[],additions:[]},
    '/workspace-settings':({id,patch})=>{
      Object.assign(responses['/space-info'].record,patch)
      return {...snapshot(id),live:true,needsReload:true}
    },
  }
  function snapshot(id){
    const info=responses['/space-info'], raw=responses['/spaces'].spaces.find(sp=>sp.id===id)||info.record
    const record={name:info.spaceName||'示例空间',primaryDir:'D:\\project',extraDirs:[],plugins:[],allowedGroups:[],allowedSkills:[],allowedLocalTools:[],sharedPluginData:[],
      isolationMode:'normal',isolationOptions:{},models:{allowed:[],defaultModel:null,allowSubagentOtherModels:false,subagentAllowedModels:[]},context:{spacePrompt:''},webPort:0,envKeys:[],...raw,id,
      instancePolicy:newPolicy(raw.instancePolicy||{},raw.isolationMode)}
    return {ok:true,record,companions:{}}
  }
  const env = {
    window: { __ModuleLoader__: { load(m) { factory = m.factory } }, confirm: () => true,addEventListener(){},removeEventListener(){} },
    importPanel: async url=>{
      if (url === '/dsh-isolated-workspaces/hall/layout-prefs.mjs') return loadLayout()
      if (url === '/dsh-isolated-workspaces/hall/private-editor.mjs') return {default:PrivateEditor}
      if (url === '/dsh-isolated-workspaces/hall/online-editor.mjs') return {default:OnlineEditor}
      if (url === '/dsh-isolated-workspaces/hall/capabilities.mjs') return {default:Capabilities}
      assert.equal(url,'/dsh-isolated-workspaces/hall/doctor.mjs')
      return {default:DoctorPanel}
    },
    console, clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(),
    async fetch(url, init) {
      const route = url.slice('/dsh-isolated-workspaces'.length)
      requests.push([route, init.body])
      if (typeof responses[route]==='function') return Response.json(await responses[route](init.body?JSON.parse(init.body):undefined))
      if(route==='/space-info'){
        const info=responses[route]
        return Response.json({ok:true,spaceId:info.record.id||'ws-a',...info})
      }
      if(route.startsWith('/workspace-settings?id='))return Response.json(snapshot(decodeURIComponent(route.split('=')[1])))
      if(route==='/main-catalog'||route==='/catalog')return Response.json({ok:true,...responses[route]})
      return Response.json(responses[route] || { ok: true })
    },
  }
  if (loadLayout) {
    Object.assign(env.window, { addEventListener() {}, removeEventListener() {} })
    env.document = { ...env.window, getElementById: () => ({}), documentElement: { setAttribute() {}, removeAttribute() {} } }
    env.setInterval = setInterval
    env.clearInterval = clearInterval
  }
  runInNewContext(source.replace(/import\(API\+'\/hall\//g,"importPanel(API+'/hall/").replace(/return \{\s+name: PLUGIN_ID,/,
    'return { store, WorkspaceHallMain, SpaceSettingsPanel, SessionQuickTools, ModelWhitelistEditor, SpaceWebViewPane, requestCloseTab, guardedPanel, refreshSpaces,'), env)
  const api = factory(require)
  let view
  return { ...api, requests, responses, window: env.window,
    async mount(Component, props) {
      if(Component===api.SpaceSettingsPanel)api.store.set({mode:'space'})
      if(Component===api.WorkspaceHallMain)api.store.set({mode:'main'})
      await act(async () => { view = create(React.createElement(Component, props)) })
    },
    async press(props){const button=view.root.findByProps(props);assert.ok(!button.props.disabled);await act(async()=>{button.props.onClick()})},
    async change(node,value){assert.ok(node);await act(async()=>{node.props.onChange({target:{value,checked:value}})})},
    async card(title){
      const found=view.root.findAllByProps({className:'dshws-card'}).filter(b=>b.findByProps({className:'dshws-card-title'}).children.includes(title))
      assert.equal(found.length,1,title);await act(async()=>{found[0].props.onClick()})
    },
    async click(label) {
      const button = view.root.findAllByType('button').find(b => b.children.includes(label) || b.props.className === label)
      assert.ok(button, `Missing button: ${label}`)
      await act(async () => { button.props.onClick() })
    },
    text() { return JSON.stringify(view.toJSON()) },
    root() { return view.root },
    async close() { await act(async () => { view?.unmount() }) },
  }
}

test('layout preferences load only in a workspace, dispose with the client and ignore late imports', async () => {
  for (const mode of ['main', 'space', 'disposed']) {
    let resolve, installed, removals = 0, imports = 0
    const pending = new Promise(done => { resolve = done })
    const f = fixture([model], () => { imports++; return pending })
    f.responses['/health'] = { mode: mode === 'main' ? 'main' : 'space' }
    const ctx = { slots: { inject: (_, run) => run(), register() {} }, get: name => name === 'layout' ? {} : null }
    const dispose = f.apply(ctx)
    await new Promise(setImmediate)
    if (mode === 'disposed') await dispose()
    resolve({ installLayoutPrefs(opts) { installed = opts; return () => { removals++ } } })
    await new Promise(setImmediate)
    if (mode !== 'disposed') await dispose()
    assert.equal(imports, mode === 'main' ? 0 : 1)
    assert.equal(removals, mode === 'space' ? 1 : 0)
    if (mode === 'space') {
      assert.equal(installed.ctx, ctx)
      assert.equal(installed.api, '/dsh-isolated-workspaces')
    } else assert.equal(installed, undefined)
  }
})

test('render error stays local and the recovery button remounts the panel', async t => {
  const f = fixture()
  t.after(f.close)
  let broken = true
  const Panel = f.guardedPanel('test-panel', () => {
    if (broken) throw new Error('intentional render failure')
    return React.createElement('div', null, 'recovered')
  })
  const errors = t.mock.method(console, 'error', () => {})
  await f.mount(Panel)
  assert.ok(errors.mock.calls.some(c => String(c.arguments[0]).includes('test-panel')))
  assert.match(f.text(), /此面板显示出错/)
  broken = false
  await f.click('重新打开首页')
  assert.match(f.text(), /recovered/)
})

test('group deselection removes stale default and subagent keys', async t => {
  const f = fixture()
  t.after(f.close)
  let next
  await f.mount(f.ModelWhitelistEditor, { models: [model], selected: ['provider/example', 'other/m'],
    defaultModel: 'provider/example', subagentSelected: ['provider/example'], onChange: value => { next = value } })
  await f.click('全选/反选本组')
  assert.equal(next.defaultModel, 'other/m')
  assert.equal(next.subagentAllowedModels.length, 0)
})

test('empty session cannot reset space; failed save keeps its draft', async t => {
  const f = fixture()
  t.after(f.close)
  await f.mount(f.SpaceSettingsPanel)
  await f.press({'data-section':'context'})
  await f.click('单对话层（仅本对话）')
  await f.click('撤销本层覆写')
  assert.equal(f.requests.some(([, body]) => body), false)
  await act(async () => f.root().findByType('select').props.onChange({ target: { value: 's1' } }))
  await f.click('＋ 新增注入块')
  const editor=f.root().findAllByType('details').find(n=>n.findAllByType('summary').some(s=>s.children.includes('会话与来源设置')))
  await act(async () => editor.findByType('textarea').props.onChange({ target: { value: 'draft' } }))
  f.responses['/context/session'] = { ok: false, error: 'write failed' }
  await f.click('确认添加（下轮生效）')
  assert.equal(f.requests.at(-1)[0], '/context/session')
  assert.equal(JSON.parse(f.requests.at(-1)[1]).sessionId, 's1')
  assert.equal(f.store.state.toast.msg, 'write failed')
  assert.equal(editor.findByType('textarea').props.value, 'draft')
})

test('busy close asks for confirmation; polling drops archived tabs without scanning catalog', async () => {
  const f = fixture()
  f.store.set({ openTabs: [{ id: 'x', name: 'one' }], activeTabId: 'x' })
  f.responses['/spaces/close-tab'] = { ok: false, blocked: true, reason: 'busy' }
  await f.requestCloseTab('x', false)
  assert.equal(f.store.state.busyConfirm.spaceId, 'x')
  assert.equal(f.store.state.openTabs.length, 1)
  f.responses['/spaces?runtime=1'] = { spaces: [{ id: 'x', archived: true }] }
  await f.refreshSpaces(true)
  assert.equal(f.store.state.openTabs.length, 0)
  assert.equal(f.store.state.activeTabId, 'main')
  assert.equal(f.store.state.busyConfirm, null)
  assert.equal(f.requests.length, 2)
})

test('webview retries after a synchronous acquire failure and releases its lease', async () => {
  const f = fixture()
  let attempts = 0
  const released = []
  f.window.dshDesktop = { browser: {
    acquire() {
      if (++attempts === 1) throw new Error('acquire failed')
      return { lease: 'retry', partition: 'test' }
    },
    release(lease) { released.push(lease) },
  } }
  try {
    await f.mount(f.SpaceWebViewPane, { tab: { id: 'x', name: 'test' }, active: true })
    assert.match(f.text(), /acquire failed/)
    await f.click('重新加载')
    assert.equal(f.root().findByType('webview').props.src, 'about:blank#retry')
  } finally { await f.close() }
  assert.deepEqual(released, ['retry'])
})

test('all settings sections render; changing section preserves model draft (ledger tab removed)', async t => {
  const f = fixture()
  t.after(f.close)
  await f.mount(f.SpaceSettingsPanel)
  const navLabels = f.root().findAllByType('button').map(b => b.children.join(''))
  assert.equal(navLabels.includes('项目台账记忆'), false, '空间设置侧栏已移除项目台账记忆页签')
  await f.click('模型与账号')
  await f.click('全选/反选本组')
  for (const section of ['plugins','skills','dirs','environment','overview','mcp','tools','data','local','resources','policy','context','about','transition']) {
    await f.press({'data-section':section})
    assert.ok(f.root().findAllByType('button').length >= 7)
    assert.equal(f.root().findByProps({'data-section':section}).props['aria-current'],'page')
  }
  assert.ok(!f.requests.some(([route])=>route==='/workspace-settings'))
  await f.press({'data-ws-save':true})
  assert.deepEqual(JSON.parse(f.requests.find(([route])=>route==='/workspace-settings')[1]),{id:'ws-a',patch:{models:{allowed:['provider/example'],defaultModel:'provider/example'}}})
  await f.click('模型与账号')
  assert.match(f.text(), /已选 1/)
})

for (const mode of ['main', 'space']) {
  for (const models of [[], [model]]) {
    test(`${mode}: open model editor with ${models.length} models`, async t => {
      const f = fixture(models)
      t.after(f.close)
      await f.mount(mode === 'main' ? f.WorkspaceHallMain : f.SpaceSettingsPanel)
      if (mode === 'main') {
        await f.click('dshws-card')
        await f.press({'data-mode':'custom'})
      }
      await f.click('模型与账号')
      assert.match(f.text(), models.length ? /Example/ : /未自动探测到模型/)
      assert.doesNotMatch(f.text(), /保存轻量工具白名单/)
      if (mode === 'space') {
        await f.click('轻量工具')
        assert.ok(f.root().findByProps({'data-private-kind':'local_tool'}))
        assert.ok(f.root().findByProps({'data-ws-save':true}))
      } else await f.click('指令与环境')
    })
  }
}

test('details view saves template via custom PromptModal (zero window.prompt)', async t => {
  const f = fixture()
  t.after(f.close)
  f.responses['/spaces'] = {
    spaces: [{
      id: 'ws-demo1',
      name: '示例空间',
      primaryDir: 'D:\\demo-proj',
      extraDirs: [],
      plugins: [],
      allowedGroups: [],
      runtime: { state: 'stopped' },
    }],
  }
  f.responses['/templates/save-from-space'] = { ok: true, template: { name: '我的研发模板' } }

  await f.mount(f.WorkspaceHallMain)
  await f.press({'data-entry-details':'ws-demo1'})
  await f.click('存为模板')
  // 必须渲染自定义输入弹窗，且默认填入「示例空间模板」
  assert.match(f.text(), /将工作空间「示例空间」存为模板/)
  const modalInput = f.root().findAllByType('input').find(i => i.props.placeholder === '输入模板名称')
  assert.ok(modalInput, '详情页存为模板应弹出自定义输入框')
  assert.equal(modalInput.props.value, '示例空间模板')
  await act(async () => { modalInput.props.onChange({ target: { value: '我的研发模板' } }) })
  await f.click('保存模板')

  const saveReq = f.requests.find(([r]) => r === '/templates/save-from-space')
  assert.ok(saveReq, '应提交 /templates/save-from-space')
  assert.deepEqual(JSON.parse(saveReq[1]), { spaceId: 'ws-demo1', name: '我的研发模板', includeAppSettings: true })
})

test('create wizard template selector replaces all subsequent steps and supports fine-tuning', async t => {
  const f = fixture()
  t.after(f.close)
  const fullTpl = {
    name: '全量模板A',
    experienceMode:'studio',
    plugins: ['demo-plugin'],
    allowedGroups: ['builtin:filesystem', 'mcp:context7', 'plugin:*', 'deny:plugin:demo-plugin'],
    allowedSkills: ['frontend-design'],
    allowedLocalTools: ['my_tool'],
    sharedPluginData: ['dsh-prompt-palette'],
    guideSkillExtra: '额外技能提示',
    models: { allowed: ['provider/example'], defaultModel: 'provider/example', allowSubagentOtherModels: true, subagentAllowedModels: ['provider/example'], defaultParams: { reasoningEffort: 'high' } },
    ledger: { mode: 'isolated-subdir', protocol: 'v4', autoInit: true },
    context: { spacePrompt: '原模板指令', mandatoryBlocks: [{ id: 'b1', title: '规则1', text: '严禁跳过测试', enabled: true, order: 0 }], sourceOverrides: {} },
    env: { MODE: 'prod' },
    appSettings: { cordisOutsideYaml: '- id: ui-theme\n  config:\n    fontSize: 18\n', agentPresets: { 'presets.json': '{}' }, presetFileCount: 1 },
  }
  f.responses['/catalog'] = { models: [model], templates: [fullTpl], plugins: [], skills: [], localTools: [{ name: 'my_tool', description: 't' }], mcp: { servers: [{groupId:'mcp:demo',server:'demo',connected:true}], tools: [] }, externalToolGateTemplates:[{name:'MCP-only',allowedGroups:['mcp:demo']}] }
  f.responses['/spaces/create'] = { ok: true, space: { id: 'ws-new', name: '新空间' } }
  f.responses['/spaces/start'] = { ok: true, runtime: { launchUrl: 'http://127.0.0.1:9', origin: 'http://127.0.0.1:9', port: 9, state: 'running' } }

  await f.mount(f.WorkspaceHallMain)
  await f.click('dshws-card')
  await f.press({'data-mode':'template'})
  assert.match(f.text(), /全量模板A/)
  // 在模板下拉框中选中「全量模板A」
  const tplSelect = f.root().findAllByType('select')[0]
  await act(async () => { tplSelect.props.onChange({ target: { value: '全量模板A' } }) })
  assert.equal(f.root().findByProps({'data-action':'create-submit'}).props.disabled,false)
  assert.match(f.text(),/沿用模板的应用设置与预设/)
  assert.match(f.text(),/另存为模板/)

  // 填写名称与主目录，测试套用后微调第 3 步系统指令再创建
  const inputs = f.root().findAllByType('input').filter(n=>n.props.required)
  await f.change(inputs[0],'微调空间');await f.change(inputs[1],'D:\\demo')
  await f.click('资源与工具')
  assert.match(f.text(),/从工具门控导入 MCP 选择/)
  await f.click('MCP-only')
  const mcpSelector=f.root().find(n=>n.props.title==='主端 MCP' && n.props.selected)
  assert.deepEqual([...mcpSelector.props.selected],['mcp:demo'])
  await act(async()=>mcpSelector.findAllByType('button').find(b=>b.children.includes('清空')).props.onClick())
  await f.click('指令与环境')
  const promptTa = f.root().findAllByType('textarea')[0]
  assert.equal(promptTa.props.value, '原模板指令')
  await act(async () => { promptTa.props.onChange({ target: { value: '微调后指令' } }) })
  await f.press({'data-action':'create-submit'})
  assert.equal(f.requests.some(([r])=>r==='/spaces/start'),false)

  const createReq = f.requests.find(([r]) => r === '/spaces/create')
  assert.ok(createReq, '应发出 /spaces/create 请求')
  const body = JSON.parse(createReq[1])
  assert.equal(body.name, '微调空间')
  assert.equal(body.templateRef, '全量模板A')
  assert.deepEqual(body.allowedGroups,['builtin:filesystem','plugin:*','deny:plugin:demo-plugin'])
  assert.equal(body.experienceMode,'studio')
  assert.equal(body.instancePolicy.features.roles,true)
  assert.equal(body.ledger.autoInit,false)
  assert.deepEqual(body.models,fullTpl.models)
  assert.deepEqual(body.allowedLocalTools, ['my_tool'])
  assert.deepEqual(body.sharedPluginData, ['dsh-prompt-palette'])
  assert.equal(body.guideSkillExtra, '额外技能提示')
  assert.equal(body.context.spacePrompt, '微调后指令')
  assert.equal(body.context.mandatoryBlocks.length, 1)
  assert.equal(body.env.MODE, 'prod')
  assert.equal(body.includeTemplateAppSettings, true)
  assert.equal(body.appSettings.presetFileCount, 1)
})

test('standalone create-template wizard saves template without directory', async t => {
  const f = fixture()
  t.after(f.close)
  f.responses['/templates/save'] = { ok: true, template: { name: '通用研发模板' } }

  await f.mount(f.WorkspaceHallMain)
  const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
  assert.equal(cards.length, 10, '默认展开实例列表不再重复提供第二套选择入口')
  assert.equal(cards[9].props['data-hall-lab'],true)
  assert.ok('data-hall-settings' in cards[7].props)
  assert.ok('data-hall-resources' in cards[8].props)
  assert.deepEqual(cards.filter(b=>b.props['data-hall-role']).map(b=>b.props['data-hall-role']),['manage'])
  await f.card('创建工作空间模板')
  assert.match(f.text(), /创建通用模板/)
  const nameInput = f.root().findByProps({required:true})
  assert.ok(nameInput, '独立创建模板应显示模板名称输入框且不要求目录')
  await act(async () => { nameInput.props.onChange({ target: { value: '通用研发模板' } }) })
  await f.press({'data-action':'create-submit'})

  const saveReq = f.requests.find(([r]) => r === '/templates/save')
  assert.ok(saveReq, '应提交 /templates/save 而非 /spaces/create')
  assert.equal(JSON.parse(saveReq[1]).name, '通用研发模板')
  assert.equal(JSON.parse(saveReq[1]).template.experienceMode,'classic')
  assert.ok(JSON.parse(saveReq[1]).template.allowedGroups.includes('plugin:*'))
})

test('plugin group opt-out and re-enable survive workspace settings refresh',async t=>{
  const f=fixture(); t.after(f.close)
  const record={id:'ws-a',allowedGroups:['plugin:*','mcp:demo']}
  f.responses['/space-info']={ok:true,record}
  const row={groupId:'plugin:dsh-ledger-memory',kind:'plugin',connected:true,l2Allowed:true,toolCount:23}
  f.responses['/tools/tristate']={ok:true,groups:[row]}
  const save=f.responses['/workspace-settings']
  f.responses['/workspace-settings']=body=>{const result=save(body);row.l2Allowed=!record.allowedGroups.includes('deny:'+row.groupId);return result}
  await f.mount(f.SpaceSettingsPanel);await f.click('工具门控')
  for(const checked of [false,true]) {
    const box=f.root().findAllByType('label').find(l=>l.findAllByType('span').some(s=>s.children.includes(row.groupId))).findByType('input')
    assert.equal(box.props.checked,!checked)
    await act(async()=>box.props.onChange({target:{checked}}))
    assert.equal(record.allowedGroups.includes('deny:'+row.groupId),checked)
    await f.press({'data-ws-save':true})
    assert.equal(record.allowedGroups.includes('deny:'+row.groupId),!checked)
    assert.ok(record.allowedGroups.includes('mcp:demo') && record.allowedGroups.includes('plugin:*'))
  }
})

test('independent switches supersede classic/studio; custom choices survive section changes, quick mode starts clean',async t=>{
  const f=fixture();t.after(f.close)
  await f.mount(f.WorkspaceHallMain);assert.equal(f.root().findAllByProps({'data-hall-role':'manage'}).length,1)
  await f.click('dshws-card')
  assert.equal(f.root().findAllByType('button').filter(b=>b.props['data-experience']).length,0)
  await f.press({'data-mode':'custom'});await f.click('运行方式与权限')
  assert.equal(f.root().findByProps({'data-feature':'roles'}).props.checked,false)
  await f.change(f.root().findByProps({'data-feature':'roles'}),true)
  await f.click('指令与环境');await f.click('运行方式与权限')
  assert.equal(f.root().findByProps({'data-feature':'roles'}).props.checked,true)
  assert.equal(f.root().findByProps({'data-feature':'flows'}).props.checked,false)
  await f.click('返回创建方式');await f.press({'data-mode':'quick'})
  assert.equal(f.root().findAllByType('input').length,2)
  assert.equal(f.requests.filter(([p])=>p==='/roles'||p.startsWith('/studio/')).length,0)
})

test('classic and safe mode hide studio and never request roles even with an active session',async t=>{
  for (const info of [{record:{}},{record:{experienceMode:'classic'}},{record:{experienceMode:'studio'},safeMode:true,studio:{active:true}},{record:{experienceMode:'studio'},studio:{active:false}}]) {
    const f=fixture();t.after(f.close)
    f.store.set({mode:'space',spaceInfo:{...info,services:{externalPresetSwapDetected:true}}})
    await f.mount(f.SessionQuickTools,{sessionId:'s1'})
    assert.doesNotMatch(f.text(),/dshws-role-pill/)
    assert.equal(f.requests.filter(([p])=>p==='/roles'||p.startsWith('/studio/')).length,0)
  }
})

test('hall events approval center renders pending events, history tab, and dispatches resolution', async t => {
  const f = fixture()
  t.after(f.close)
  f.responses['/events'] = {
    ok: true,
    events: [{
      id: 'evt-1',
      category: 'schedule',
      severity: 'info',
      spaceId: 'ws-a',
      spaceName: '测试空间',
      title: '空间「测试空间」有 1 个启用的定时任务，但未开启长期常驻',
      detail: '建议开启长期常驻保活。',
      payload: { count: 1 },
      actions: [{ id: 'enable-keepalive', label: '为该空间开启长期常驻', style: 'primary' }],
    }],
    history: [{
      id: 'eh-1',
      eventId: 'evt-old',
      spaceName: '测试空间',
      title: '过往测试变更事件',
      actionId: 'dismiss',
      actionLabel: '确认仅留在本空间',
      message: '已标记为已处理/忽略',
      at: '2026-12-15T10:00:00.000Z',
    }],
  }
  f.responses['/events/resolve'] = { ok: true, message: '已开启常驻' }

  await f.mount(f.WorkspaceHallMain)
  assert.match(f.text(), /监测中心/)
  assert.doesNotMatch(f.text(), /立即前往审批|dshws-event-strip|高级工作台/)
  assert.match(f.text(), /检查更新/)
  const approvals=f.root().findAllByType('button').filter(n=>n.findAllByType('span').some(d=>d.children.includes('监测中心')))
  assert.equal(approvals.length,1)
  assert.ok(approvals[0].findAllByType('span').some(n=>n.children.includes('1 条待处理')))
  assert.equal(f.root().findByProps({'data-entry-summary':'fault'}).props.disabled,true)
  await act(async()=>approvals[0].props.onClick())
  assert.match(f.text(), /监测中心/)
  assert.match(f.text(), /主界面救援/)
  assert.ok(f.text().includes(f.responses['/events'].events[0].title))
  assert.equal(f.root().findByProps({'data-kind':'approval'}).type,'article')
  await f.click('过往历史记录 (1)')
  assert.match(f.text(), /过往测试变更事件/)
  await f.click('待处理事件 (1)')
  await f.click('为该空间开启长期常驻')

  const resolveReq = f.requests.find(([r]) => r === '/events/resolve')
  assert.ok(resolveReq, '应调用 /events/resolve 执行用户审批')
  const body = JSON.parse(resolveReq[1])
  assert.equal(body.actionId, 'enable-keepalive')
  assert.equal(body.actionLabel, '为该空间开启长期常驻')
})

test('select workspace cards show hardware metrics and inline reload/close buttons', async t => {
  const f = fixture()
  t.after(f.close)
  f.responses['/spaces'] = {
    ok: true,
    spaces: [{
      id: 'ws-live',
      name: '运行中空间',
      primaryDir: 'D:\\demo-proj',
      extraDirs: [],
      plugins: ['p1'],
      allowedGroups: ['builtin:filesystem'],
      keepAlive: true,
      runtime: { state: 'running', busy: false, pid: 12345 },
      dirHealth: { ok: true },
    }],
  }
  f.responses['/spaces/metrics'] = {
    ok: true,
    metrics: {
      'ws-live': { pid: 12345, memoryMB: 218.5, cpuPercent: 2.4, processCount: 3, uptimeMs: 125000, diskBytes: 15 * 1024 * 1024 },
    },
  }
  f.responses['/spaces/reload'] = { ok: true, runtime: { state: 'running', port: 40002, launchUrl: 'http://127.0.0.1:40002/?token=x' } }

  await f.mount(f.WorkspaceHallMain)
  await f.press({'data-entry-layout':true});await f.press({'data-entry-chooser':true})
  assert.match(f.text(), /内存 218\.5 MB/)
  assert.match(f.text(), /CPU 2\.4%/)
  assert.match(f.text(), /进程 3/)
  assert.match(f.text(), /磁盘 15\.0 MB/)
  await f.press({'data-entry-reload':'ws-live'})
  await f.press({'data-entry-stop':'ws-live'})
  assert.deepEqual(JSON.parse(f.requests.find(([r])=>r==='/spaces/reload')[1]),{id:'ws-live'})
  assert.deepEqual(JSON.parse(f.requests.find(([r])=>r==='/spaces/stop')[1]),{id:'ws-live',force:false,immediate:true})
})

test('space settings models tab supports adding space-exclusive custom provider', async t => {
  const f = fixture([model])
  t.after(f.close)
  f.responses['/space-providers'] = { ok: true, providers: [] }
  f.responses['/space-providers/save'] = { ok: true, provider: { id: 'my-relay' }, needsReload: true }

  await f.mount(f.SpaceSettingsPanel)
  await f.click('模型与账号')
  assert.match(f.text(), /本空间专属模型提供商/)
  await f.click('＋ 添加空间专属模型提供商')
  const inputs = f.root().findAllByType('input')
  const idInput = inputs.find(i => i.props.placeholder === '如 my-relay')
  const urlInput = inputs.find(i => i.props.placeholder === 'https://api.example.com/v1')
  const keyInput = inputs.find(i => i.props.placeholder === 'sk-...')
  const modelsTa = f.root().findAllByType('textarea').find(ta => ta.props.placeholder && ta.props.placeholder.includes('gpt-4o-mini'))
  await act(async () => {
    idInput.props.onChange({ target: { value: 'my-relay' } })
    urlInput.props.onChange({ target: { value: 'https://relay.example.com/v1' } })
    keyInput.props.onChange({ target: { value: 'sk-test-secret' } })
    modelsTa.props.onChange({ target: { value: 'my-model | My Model' } })
  })
  await f.click('保存提供商')
  const saveReq = f.requests.find(([r]) => r === '/space-providers/save')
  assert.ok(saveReq, '应提交 /space-providers/save')
  const payload = JSON.parse(saveReq[1])
  assert.equal(payload.provider.id, 'my-relay')
  assert.equal(payload.provider.baseURL, 'https://relay.example.com/v1')
  assert.equal(payload.provider.models[0].id, 'my-model')
})

test('hall card #6 DoctorPanel renders old reports without fixes and runs a new check', async t => {
  const f = fixture()
  t.after(f.close)
  const sampleReport = {
    reportId: 'dr-10001-abc',
    checkedAt: '2026-12-16T01:20:00.000Z',
    source: 'ai-tool',
    scopeLabel: '全部空间 (1)',
    checkedCount: 1,
    overallHealth: 'warning',
    reports: [{
      spaceId: 'ws-a',
      spaceName: '示例空间',
      health: 'warning',
      runtimeState: 'running',
      metrics: { memoryMB: 160, cpuPercent: 1.5, diskBytes: 8 * 1024 * 1024 },
      summary: { errors: 0, warnings: 1, pendingEvents: 0, exclusivePlugins: 0, directMcpServers: 1, scheduledTasks: 0, snapshotsAvailable: 2 },
      findings: [{ severity: 'warning', code: 'missing_plugins', title: '1 个白名单插件已在主界面移除', detail: '失效插件：old-pkg', fixAction: 'prune_missing_plugins' }],
      suggestedFixes: [{ action: 'prune_missing_plugins', spaceId: 'ws-a', reason: '1 个白名单插件已在主界面移除' }],
    }],
  }
  f.responses['/doctor/reports?limit=100'] = {
    ok: true,
    reportsDir: 'D:\\mock-dsh\\plugin-data\\dsh-isolated-workspaces\\doctor-reports',
    reports: [{
      reportId: sampleReport.reportId,
      checkedAt: sampleReport.checkedAt,
      source: 'ai-tool',
      scopeLabel: '全部空间 (1)',
      checkedCount: 1,
      overallHealth: 'warning',
      totalErrors: 0,
      totalWarnings: 1,
      appliedFixCount: 0,
      spaceIds: ['ws-a'],
    }],
    latestReport: sampleReport,
  }
  f.responses['/hall/doctor'] = body=>{
    if(body.action==='list_reports')return {reports:f.responses['/doctor/reports?limit=100'].reports,spaces:[{id:'ws-a',name:'示例空间',state:'running'}]}
    if(body.action==='get_report')return sampleReport
    if(body.action==='run')return {...sampleReport,reportId:'dr-10002-def',reports:[{...sampleReport.reports[0],findings:[],unchecked:[{code:'unavailable',title:'服务未核验'}]}]}
    return {ok:false,error:'unexpected action'}
  }

  await f.mount(f.WorkspaceHallMain)
  await f.card('空间体检医生')
  assert.match(f.text(), /空间体检医生/)
  assert.match(f.text(), /1 个白名单插件已在主界面移除/)
  assert.doesNotMatch(f.text(), /修复：清理失效插件|prune_missing_plugins|一键修复/)
  await f.click('开始体检')
  const requests=f.requests.filter(([r])=>r==='/hall/doctor').map(([,v])=>JSON.parse(v))
  assert.deepEqual(requests.map(r=>r.action),['list_reports','get_report','run','list_reports'])
  assert.equal(requests[1].reportId,sampleReport.reportId)
  assert.deepEqual(requests[2],{action:'run'})
  assert.match(f.text(), /已测范围内未记录异常/)
  assert.match(f.text(), /服务未核验/)
  assert.doesNotMatch(f.text(), /全部 8 项健康体检通过/)
})

test('CreateWorkspaceView shows isolated controls and protects credential and physical-copy defaults', async t => {
  const f = fixture()
  t.after(f.close)
  await f.mount(f.WorkspaceHallMain)
  const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
  await act(async () => { cards[0].props.onClick() }) // 打开创建工作空间
  await f.press({'data-mode':'custom'})
  const required=f.root().findAllByType('input').filter(i=>i.props.required)
  await f.change(required[0],'测试');await f.change(required[1],'D:\\test')
  await f.click('运行方式与权限')
  const control=f.root().findAllByType('select')[0]
  assert.equal(control.props.value,'normal');assert.doesNotMatch(f.text(),/自动避让端口冲突/)
  await f.change(control,'isolated')
  assert.match(f.text(),/使用独立副本，不读取主端凭据/)
  assert.match(f.text(),/自动避让端口冲突/);assert.match(f.text(),/创建时继承主端插件配置/);assert.match(f.text(),/管理控制面/)
  await f.change(f.root().findAllByType('select')[1],'minimal')
  f.responses['/spaces/create']={ok:true,space:{id:'ws-new'}}
  await f.press({'data-action':'create-submit'})
  const {isolationOptions:opts,isolationMode}=JSON.parse(f.requests.find(([url])=>url==='/spaces/create')[1])
  assert.equal(isolationMode,'isolated');assert.equal(opts.initialCredentialsSnapshot,false)
  assert.equal(opts.credentialsPolicy,'isolated-snapshot');assert.equal(opts.physicalCopyAssets,true)
  assert.equal(opts.smartConflictAvoidance,true);assert.ok(!opts.inheritPluginConfigsOnCreate);assert.equal(opts.controlPlaneScope,'minimal')
})

test('wizard counts only selectable shared folders and preserves choices across isolated mode without showing them', async t => {
  const f = fixture()
  t.after(f.close)
  f.responses['/catalog'] = { plugins: [{ id: 'private' }, { id: 'bridged' }], bridgeManagedPlugins: ['bridged'] }
  await f.mount(f.WorkspaceHallMain)
  await f.click('dshws-card')
  await f.press({'data-mode':'custom'});await f.click('资源与工具')
  const shared = () => f.root().find(n => n.props?.title==='共享主端插件数据目录' && n.props.selected)
  await act(async () => shared().findAllByType('button').find(b => b.children.includes('全选')).props.onClick())
  assert.deepEqual([...shared().props.selected], ['private'])
  const heading=shared().findAllByType('div').flatMap(node=>node.children.filter(child=>typeof child==='string'&&child.startsWith('共享主端插件数据目录')))
  assert.deepEqual(heading,['共享主端插件数据目录（已选 1 / 共 1）'])
  await f.click('运行方式与权限');await f.change(f.root().findAllByType('select')[0],'isolated')
  await f.click('资源与工具');assert.equal(f.root().findAllByProps({title:'共享主端插件数据目录'}).length,0)
  await f.click('运行方式与权限')
  assert.equal(f.root().findAllByType('select')[0].props.value,'isolated')
  await f.change(f.root().findAllByType('select')[0],'normal');await f.click('资源与工具')
  assert.deepEqual([...shared().props.selected], ['private'])
})

test('Isolated SpaceSettingsPanel hides shared MCP sync and opens selectable PluginConfigSyncModal', async t => {
  const f = fixture()
  t.after(f.close)
  f.responses['/space-info'] = {
    ok: true,
    mode: 'space',
    spaceId: 'ws-iso',
    spaceName: '隔离实验室',
    primaryDir: 'D:\\proj-iso',
    extraDirs: [],
    services: {
      credentialsConfigured: true,
      credentialsMainReadOnly: true,
      credentialsSummary: { isolatedLocalOnly: true, localRefKeys: ['DEEPSEEK_API_KEY'] },
      sandboxRunner: 'multi-root',
      toolGateMode: 'builtin-l2-l3',
    },
    record: {
      id: 'ws-iso',
      name: '隔离实验室',
      primaryDir: 'D:\\proj-iso',
      extraDirs: [],
      isolationMode: 'isolated',
      isolationOptions: {
        credentialsPolicy: 'isolated-snapshot',
        initialCredentialsSnapshot: true,
        physicalCopyAssets: true,
        smartConflictAvoidance: true,
        inheritPluginConfigsOnCreate: false,
        controlPlaneScope: 'full',
      },
      isolatedPorts: { 'dsh-opencode-pool': 18800 },
      plugins: ['demo-plug-a', 'dsh-opencode-pool'],
      allowedGroups: ['builtin:filesystem'],
      models: { allowed: [], defaultModel: null },
      env: {},
    },
  }
  f.responses['/syncable-plugin-configs'] = {
    ok: true,
    items: [
      { id: 'demo-plug-a', title: '示例插件A', hasCordisConfig: true, hasPluginData: true, pluginDataFiles: 2, assignedPort: null },
      { id: 'dsh-opencode-pool', title: '多号聚合', hasCordisConfig: true, hasPluginData: true, pluginDataFiles: 3, assignedPort: 18800 },
    ],
  }
  f.responses['/sync-plugin-configs'] = {
    ok: true,
    syncedCordisIds: ['demo-plug-a', 'dsh-opencode-pool'],
    syncedDataIds: ['demo-plug-a', 'dsh-opencode-pool'],
    filesCopied: 5,
    preservedIsolatedPorts: { 'dsh-opencode-pool': 18800 },
  }

  await f.mount(f.SpaceSettingsPanel)
  assert.match(f.text(), /隔离/)

  // 隔离模式只显示本地连接控制。
  await f.click('MCP 服务器')
  assert.doesNotMatch(f.text(), /刷新并同步共享 MCP 池/)
  assert.match(f.text(), /不连接主界面共享 MCP 池/)

  await f.click('维护与诊断')
  assert.match(f.text(), /dsh-opencode-pool → 127\.0\.0\.1:18800/)
  assert.match(f.text(), /仅使用本空间私有凭据/)
  assert.doesNotMatch(f.text(), /DEEPSEEK_API_KEY|同步官方 App 设置/)

  // 打开按需同步插件配置弹窗并提交
  await f.click('插件配置与数据');await f.click('选择要导入的配置')
  assert.match(f.text(), /从主界面按需同步插件配置/)
  assert.match(f.text(), /端口 18800 已保护/)
  await f.click('确认同步选中项')
  const syncReq = f.requests.find(([r]) => r === '/sync-plugin-configs')
  assert.ok(syncReq, '应提交 /sync-plugin-configs')
  const body = JSON.parse(syncReq[1])
  assert.equal(body.mode, 'settings')
  assert.deepEqual(body.pluginIds, ['demo-plug-a', 'dsh-opencode-pool'])
  assert.equal(body.syncCordisConfig, true)
  assert.equal(body.syncPluginData, true)
})

const syncEntry = '选择要导入的配置'
const routeId = 'dsh-int-model-router', promptId = 'dsh-prompt-palette'
const syncItems = [
  { id: routeId, viaHub: true, hasPluginData: true, dataLabels: ['router/routes.json'] },
  { id: promptId, viaHub: true, hasPluginData: true, dataLabels: ['prompts/prompts.json'] },
  { id: 'shared', shared: true, hasPluginData: true },
  { id: 'shared-with-cordis', shared: true, hasPluginData: true, hasCordisConfig: true },
  { id: 'empty', hasCordisConfig: false, hasPluginData: false },
]
function syncFixture(t, mode = 'normal') {
  const f = fixture()
  t.after(f.close)
  f.responses['/space-info'] = { record: { id:'ws-a',isolationMode: mode, plugins: ['dsh-session-axis'] } }
  f.responses['/syncable-plugin-configs'] = { items: syncItems }
  f.responses['/sync-plugin-configs'] = body => ({ syncedDataIds: body.pluginIds, filesCopied: body.pluginIds.length, needsReload: true })
  f.syncBody = () => JSON.parse(f.requests.filter(([r]) => r === '/sync-plugin-configs').at(-1)[1])
  f.dialog = () => f.root().findByProps({ role: 'dialog' })
  f.check = id => f.dialog().findByProps({ type: 'checkbox', value: id })
  f.action = text => f.dialog().findAllByType('button').find(b => b.children.includes(text))
  f.only = id => f.check(id).parent.parent.findByType('button')
  return f
}

for (const mode of ['normal', 'isolated']) {
  test(`${mode}: data sync is independent of plugin and MCP allowlists`, async t => {
    const f = syncFixture(t, mode)
    await f.mount(f.SpaceSettingsPanel)
    await f.click('插件配置与数据')
    assert.equal(f.text().includes('刷新物理插件副本'), mode === 'isolated')
    await f.click(syncEntry)
    assert.match(f.text(), /同名设置/)
    assert.match(f.text(), /按文本去重/)
    assert.match(f.text(), /外置会话中枢/)
    assert.doesNotMatch(f.text(), /会话中枢内置/)
    assert.match(f.text(), /router\/routes\.json/)
    assert.match(f.text(), /prompts\/prompts\.json/)
    assert.equal(f.check('shared').props.disabled, true)
    assert.equal(f.only('empty').props.disabled, true)
    assert.equal(f.only('shared-with-cordis').props.disabled, false)
    await act(async () => f.action('清空').props.onClick())
    assert.equal(f.action('确认同步选中项').props.disabled, true)
    await act(async () => f.only(promptId).props.onClick())
    assert.deepEqual(f.syncBody(), { mode: 'settings', pluginIds: [promptId], syncCordisConfig: false, syncPluginData: true })
    assert.equal(f.store.state.needsReload, true)
    assert.match(f.store.state.toast.msg, /先重载空间，再编辑/)

    await f.click('MCP 服务器')
    assert.equal(f.text().includes('刷新并同步共享 MCP 池'), mode === 'normal')
    assert.ok(!f.text().includes(syncEntry))
    await f.click('插件配置与数据')
    await f.click(syncEntry)
    await act(async () => f.action('清空').props.onClick())
    await act(async () => f.check(routeId).props.onChange())
    await act(async () => f.check(promptId).props.onChange())
    await f.click('确认同步选中项')
    assert.deepEqual(f.syncBody().pluginIds, [routeId, promptId])

    await f.click(syncEntry)
    await act(async () => f.action('清空').props.onClick())
    await f.click('一键同步全部')
    assert.deepEqual(f.syncBody(), { mode: 'settings', pluginIds: [routeId, promptId, 'shared-with-cordis'], syncCordisConfig: true, syncPluginData: true })
    assert.deepEqual(f.requests.filter(([r,body])=>body&&(!['/private-assets','/online-assets'].includes(r)||JSON.parse(body).action!=='list')).map(([r]) => r), Array(3).fill('/sync-plugin-configs'))
    if (mode === 'normal') {
      f.responses['/mcp/sync'] = { synced: { ok: true } }
      await f.click('MCP 服务器')
      await f.click('刷新并同步共享 MCP 池')
      assert.ok(f.requests.some(([r]) => r === '/mcp/sync'))
    }
  })
}

test('plugin sync filters by content, never posts an empty list, and reports skipped or failed writes without a reload', async t => {
  const f = syncFixture(t)
  await f.mount(f.SpaceSettingsPanel)
  await f.click('插件配置与数据')
  await f.click(syncEntry)
  const toggle = (index, checked) => act(async () => f.dialog().findAllByType('input')[index].props.onChange({ target: { checked } }))
  await toggle(0, false)
  assert.equal(f.check('shared-with-cordis').props.disabled, true)
  await toggle(1, false)
  assert.match(f.text(), /没有匹配的配置/)
  assert.equal(f.action('一键同步全部').props.disabled, true)
  assert.equal(f.action('确认同步选中项').props.disabled, true)
  await f.click('一键同步全部') // exercise the handler guard even if a disabled control is invoked directly
  assert.ok(!f.requests.some(([, body]) => body))
  await toggle(0, true)
  f.responses['/sync-plugin-configs'] = { ok: false, error: 'write failed' }
  await f.click('一键同步全部')
  assert.deepEqual(f.syncBody(), { mode: 'settings', pluginIds: ['shared-with-cordis'], syncCordisConfig: true, syncPluginData: false })
  assert.match(f.text(), /write failed/)
  f.responses['/sync-plugin-configs'] = { syncedCordisIds: [], syncedDataIds: [], skipped: [{ id: 'shared-with-cordis', reason: 'unchanged' }], needsReload: false }
  await toggle(1, true)
  await act(async () => f.only('shared-with-cordis').props.onClick())
  assert.equal(f.syncBody().syncPluginData, false)
  assert.match(f.dialog().findByProps({ role: 'alert' }).children.join(''), /没有可更新的配置.*shared-with-cordis/)
  assert.equal(f.store.state.needsReload, false)
  assert.equal(f.store.state.toast, null)
  f.responses['/sync-plugin-configs'] = { syncedCordisIds: [], syncedDataIds: [promptId], filesCopied: 1,
    skipped: [{ id: routeId, reason: 'unchanged' }], changed: true, needsReload: true }
  await f.click('确认同步选中项')
  assert.match(f.dialog().findByProps({ role: 'alert' }).children.join(''), /先重载空间.*dsh-int-model-router.*配置相同/)
  assert.equal(f.store.state.needsReload, true)
})

test('English sync dialog retries failed discovery and keeps empty results non-actionable', async t => {
  const f = syncFixture(t)
  f.store.set({ lang: 'en' })
  f.responses['/syncable-plugin-configs'] = { ok: false, error: 'offline' }
  await f.mount(f.SpaceSettingsPanel)
  await f.click('Plugin data')
  await f.click('Choose settings to import')
  assert.match(f.text(), /Could not load plugin settings: offline/)
  f.responses['/syncable-plugin-configs'] = { items: [] }
  await f.click('Retry')
  assert.match(f.text(), /No plugin settings available to sync/)
  assert.equal(f.action('Sync all').props.disabled, true)
  assert.equal(f.action('Sync selected').props.disabled, true)
  assert.ok(!f.requests.some(([, body]) => body))
})

test('sharing reports actual links, not selected folders; private data stays syncable and save refreshes the status', async t => {
  const f = syncFixture(t)
  const ids = ['linked-plugin', 'local-plugin', 'other', 'pending', 'unsupported', 'failed']
  const blocked = ['private', 'other-link', 'missing', 'unsupported', 'failed'].map((reason, i) => ({ id: ids[i + 1], reason }))
  f.responses['/main-catalog'] = { plugins: [...ids, 'bridged'].map(id => ({ id, title: id })), bridgeManagedPlugins: ['bridged'] }
  f.responses['/space-info'] = { record: { plugins: ids, sharedPluginData: ids }, sharing: { linked: [ids[0]], blocked } }
  f.responses['/syncable-plugin-configs'] = { items: ids.slice(0, 2).map(id => ({ id, hasPluginData: true })) }
  await f.mount(f.SpaceSettingsPanel)
  await f.click('插件配置与数据')
  assert.match(f.text(), /实际已联接：1，未联接：5/)
  assert.match(f.text(), /共用的插件数据[^"}]+已选 6 \/ 共 6/)
  for (const reason of ['保留本地目录', '非本空间受管联接', '未联接', '不适用', '联接失败']) assert.ok(f.text().includes(reason))
  await f.click(syncEntry)
  assert.equal(f.check(ids[0]).props.disabled, true)
  assert.equal(f.check(ids[1]).props.disabled, false)
  await act(async () => f.action('取消').props.onClick())
  f.responses['/space-info'].sharing = { linked: [ids[0], ids[3]], blocked: blocked.filter(row => row.reason !== 'missing') }
  const row=f.root().findAllByType('label').find(l=>l.findAllByType('strong').some(s=>s.children.includes(ids[5])))
  await f.change(row.findByType('input'),false)
  await f.press({'data-ws-save':true})
  assert.match(f.text(), /实际已联接：2，未联接：4/)
  assert.deepEqual(JSON.parse(f.requests.find(([r]) => r === '/workspace-settings')[1]), { id:'ws-a',patch: { sharedPluginData: ids.slice(0,5) } })
})

test('normal workspace details in the hall use the selected workspace ID and the scoped sync routes', async t => {
  const f = fixture()
  t.after(f.close)
  const id = 'ws-normal'
  f.responses['/spaces'] = { spaces: [{ id, name: 'Demo', isolationMode: 'normal', plugins: [], primaryDir: 'D:\\demo', runtime: { state: 'stopped' } }] }
  f.responses['/spaces/syncable-plugin-configs?id=' + id] = { items: syncItems.slice(0, 2) }
  f.responses['/spaces/sync-plugin-configs'] = { syncedDataIds: [routeId], filesCopied: 1, needsReload: false }
  await f.mount(f.WorkspaceHallMain)
  await f.press({'data-entry-details':id});await f.click('插件配置与数据')
  await f.click(syncEntry)
  await f.click('只同步此项')
  const body = f.requests.find(([r]) => r === '/spaces/sync-plugin-configs')[1]
  assert.deepEqual(JSON.parse(body), { id, mode: 'settings', pluginIds: [routeId], syncCordisConfig: false, syncPluginData: true })
  assert.doesNotMatch(f.store.state.toast.msg, /重载/)
  assert.equal(f.store.state.needsReload, false)
})

test('hall card #7 TeamBoardView renders aliases, tasks, global policy and per-space custom override', async t => {
  const f = fixture()
  t.after(f.close)
  f.responses['/spaces'] = {
    ok: true,
    spaces: [{ id: 'ws-a', name: '示例空间', primaryDir: 'D:\\mock-a', extraDirs: [], archived: false, runtime: { state: 'running' } }],
  }
  f.responses['/team-board'] = {
    ok: true,
    aliases: [{ alias: '后端排查员', spaceId: 'ws-a', spaceName: '示例空间', sessionId: 'sess-1', model: 'deepseek-account/deepseek-flash', status: 'idle', spaceRuntimeState: 'running', lastReplySnippet: '接口检查完毕' }],
    tasks: [{ id: 'tt-1', revision: 1, subject: '排查并发锁', status: 'pending', ready: true, ownerSpaceId: 'ws-a', ownerSpaceName: '示例空间', ownerAlias: '后端排查员' }],
    settings: {
      global: {
        injectRoutingCard: true,
        sessionReusePolicy: 'tri-mode',
        workspaceRoutingPolicy: 'five-tier',
        sandboxBoundaryPolicy: 'auto-inside-decide-outside',
        newSessionModelPolicy: 'whitelist-session-only',
        inputRequiredPolicy: 'tiered',
        autoStartSleepingOnWrite: true,
        defaultWaitSeconds: 180,
      },
      perSpace: {},
    },
    effectiveBySpace: {},
  }
  f.responses['/team-board/settings/global'] = { ok: true, settings: f.responses['/team-board'].settings }
  f.responses['/team-board/settings/space'] = { ok: true, spaceId: 'ws-a', override: { mode: 'custom', allowDelegation: true } }

  await f.mount(f.WorkspaceHallMain)
  await f.card('跨空间团队看板')
  assert.match(f.text(), /跨空间团队看板/)
  assert.match(f.text(), /@后端排查员/)
  assert.match(f.text(), /排查并发锁/)

  await f.click('全局团队策略')
  assert.match(f.text(), /主界面常驻注入「跨空间团队路由速查卡」/)
  await f.click('保存全局团队策略')
  assert.ok(f.requests.find(([r]) => r === '/team-board/settings/global'))

  await f.click('按空间策略覆写')
  assert.match(f.text(), /跟随全局策略（默认）/)
})

test('space quick bar renders builtin preset switcher when external plugin absent and hides it when external plugin detected', async t => {
  const f1 = fixture()
  t.after(f1.close)
  f1.store.set({
    mode: 'space',
    spaceInfo: {
      ok: true,
      mode: 'space',
      spaceId: 'ws-sp1',
      spaceName: '研发空间',
      primaryDir: 'D:\\mock-proj',
      extraDirs: [],
      services: { externalPresetSwapDetected: false, presetSwapMode: 'builtin-fallback' },
      record: { id: 'ws-sp1', name: '研发空间', primaryDir: 'D:\\mock-proj', extraDirs: [] },
    },
  })
  f1.responses['/preset-swap/state?sessionId=sess-ui-1'] = {
    ok: true,
    live: true,
    current: 'standard',
    defaultId: 'standard',
    presets: [
      { id: 'standard', name: '标准模式', description: '通用模式说明', sourceKind: 'builtin', isDefault: true, pluginCount: 2 },
      { id: 'coder', name: '编程专家', description: '插件注入说明', sourceKind: 'plugin', isDefault: false, pluginCount: 1 },
    ],
  }
  await f1.mount(f1.SessionQuickTools, { sessionId: 'sess-ui-1' })
  assert.match(f1.text(), /标准模式/, '未安装外部预设切换器时应展示内置模式切换按钮')

  // 外置 dsh-agent-preset-swap 存在时，自动隐藏内置按钮防重复
  const f2 = fixture()
  t.after(f2.close)
  f2.store.set({
    mode: 'space',
    spaceInfo: {
      ok: true,
      mode: 'space',
      spaceId: 'ws-sp2',
      spaceName: '研发空间2',
      primaryDir: 'D:\\mock-proj',
      extraDirs: [],
      services: { externalPresetSwapDetected: true, presetSwapMode: 'external-plugin' },
      record: { id: 'ws-sp2', name: '研发空间2', primaryDir: 'D:\\mock-proj', extraDirs: [] },
    },
  })
  await f2.mount(f2.SessionQuickTools, { sessionId: 'sess-ui-2' })
  assert.doesNotMatch(f2.text(), /对话模式|标准模式/, '检测到外部预设切换器插件时必须自动让位不重复渲染')
})

test('details view previews then applies template deltas and space L2 separates MCP from builtin groups', async t => {
  const f = fixture()
  t.after(f.close)
  f.responses['/spaces'] = {
    ok: true,
    spaces: [{
      id: 'ws-a',
      name: '示例空间',
      primaryDir: 'D:\\mock-a',
      extraDirs: [],
      archived: false,
      plugins: [],
      allowedGroups: ['builtin:core', 'mcp:playwright'],
      runtime: { state: 'stopped' },
    }],
  }
  f.responses['/templates'] = {
    ok: true,
    templates: [{
      name: '研发通用模板',
      isolationMode: 'isolated',
      description: '全栈研发模板',
      plugins: ['p1'],
      allowedGroups: ['builtin:core', 'mcp:context7'],
      models: { allowed: ['m1'] },
      appSettings: { cordisOutsideYaml: '' },
    }],
  }
  f.responses['/spaces/apply-template'] = body=>body.preview
    ? {ok:true,preview:true,previewToken:'review-one',added:[{id:'main:plugin:p1',name:'p1',enabled:true}],kept:[],calls:[]}
    : {ok:true,preview:false,templateName:'研发通用模板',needsReload:false}

  await f.mount(f.WorkspaceHallMain)
  await f.press({'data-entry-details':'ws-a'})
  await f.click('增量套用模板')
  assert.match(f.text(), /核对模板增量/)
  assert.match(f.text(), /只补接入和调整明确列出的本地开关/)
  assert.match(f.text(), /研发通用模板/)
  await f.click('应用全部增量')
  const applyReq=f.requests.filter(([r])=>r==='/spaces/apply-template').map(([,v])=>JSON.parse(v))
  assert.deepEqual(applyReq,[{id:'ws-a',templateName:'研发通用模板',preview:true},{id:'ws-a',templateName:'研发通用模板',previewToken:'review-one',interrupt:false}])

  // 空间 L2 面板：明确区分 MCP 服务器白名单 vs 内置与插件工具组白名单，并提示共享池未连通
  const fs2 = fixture()
  t.after(fs2.close)
  fs2.responses['/space-info'] = {
    ok: true,
    spaceId: 'ws-a',
    spaceName: '示例空间',
    primaryDir: 'D:\\mock-a',
    extraDirs: [],
    record: { id: 'ws-a', name: '示例空间', isolationMode: 'normal', primaryDir: 'D:\\mock-a', extraDirs: [], allowedGroups: ['builtin:core', 'mcp:playwright'] },
  }
  fs2.responses['/tools/tristate'] = {
    ok: true,
    proxyCatalogReady: false,
    groups: [
      { groupId: 'builtin:core', kind: 'builtin', connected: true, l2Allowed: true, toolCount: 49, triState: 'enabled' },
      { groupId: 'mcp:playwright', server: 'playwright', kind: 'mcp', connected: false, l2Allowed: true, toolCount: 0, triState: 'disconnected', disconnectedReason: '共享 MCP 代理暂未连通（请重载空间）' },
    ],
    l3: {},
  }
  await fs2.mount(fs2.SpaceSettingsPanel)
  await fs2.click('MCP 服务器')
  assert.match(fs2.text(), /从主界面选择 MCP 服务器/)
  assert.doesNotMatch(fs2.text(), /内置工具组/)
  assert.match(fs2.text(), /共享 MCP 代理暂未连通/)
  assert.match(fs2.text(), /playwright/)
  await fs2.click('工具门控')
  assert.match(fs2.text(), /内置工具组/)
  assert.doesNotMatch(fs2.text(), /playwright/)
})

test('space settings custom provider editor fetches remote models via official discover button and auto-whitelists on save', async t => {
  const f = fixture([model])
  t.after(f.close)
  f.responses['/space-providers'] = { ok: true, providers: [] }
  f.responses['/space-providers/discover'] = {
    ok: true,
    source: 'dsh-official',
    models: [
      { id: 'deepseek-ai/DeepSeek-V4.1-Flash', name: 'DeepSeek V4.1 Flash', contextWindow: 128000, maxTokens: 16384 },
      { id: 'Qwen/Qwen3-32B', name: 'Qwen3 32B', contextWindow: 64000 },
    ],
  }
  f.responses['/space-providers/save'] = { ok: true, provider: { id: 'siliconflow' }, needsReload: true }

  await f.mount(f.SpaceSettingsPanel)
  await f.click('模型与账号')
  await f.click('＋ 添加空间专属模型提供商')
  const inputs = f.root().findAllByType('input')
  const idInput = inputs.find(i => i.props.placeholder === '如 my-relay')
  const urlInput = inputs.find(i => i.props.placeholder === 'https://api.example.com/v1')
  const keyInput = inputs.find(i => i.props.placeholder === 'sk-...')
  await act(async () => {
    idInput.props.onChange({ target: { value: 'siliconflow' } })
    urlInput.props.onChange({ target: { value: 'https://api.siliconflow.cn/v1' } })
    keyInput.props.onChange({ target: { value: 'sk-demo-key' } })
  })

  await f.click('↻ 拉取模型')
  const discReq = f.requests.find(([r]) => r === '/space-providers/discover')
  assert.ok(discReq, '应调用 /space-providers/discover 拉取远端模型')
  assert.match(f.text(), /deepseek-ai\/DeepSeek-V4\.1-Flash/)
  assert.match(f.text(), /128K ctx/)

  await f.click('全选当前 (2)')
  await f.click('确认填入已选模型 (2)')
  await f.click('保存提供商')
  const saveReq = f.requests.find(([r]) => r === '/space-providers/save')
  assert.ok(saveReq, '应提交 /space-providers/save')
  const payload = JSON.parse(saveReq[1])
  assert.equal(payload.provider.id, 'siliconflow')
  assert.equal(payload.autoWhitelist, true)
  assert.equal(payload.provider.models.length, 2)
  assert.equal(payload.provider.models[0].contextWindow, 128000, '应保留拉取到的 contextWindow 元数据')
})

test('monitoring center main app rescue tab shows main failure, logs, plugins and dispatches toggle/restore', async t => {
  const f = fixture()
  t.after(f.close)
  f.responses['/events'] = {
    ok: true,
    events: [{
      id: 'main-runtime-failure:MAIN_START:abc123',
      category: 'main-runtime',
      severity: 'danger',
      spaceId: null,
      spaceName: '主界面',
      title: '主界面启动或运行异常 [MAIN_START]',
      detail: '主端 Host 退出',
      actions: [
        { id: 'open-main-rescue', label: '前往主界面救援', style: 'primary' },
        { id: 'dismiss', label: '忽略', style: 'ghost' },
      ],
    }],
    history: [],
  }
  f.responses['/main-rescue'] = {
    ok: true,
    canStartMain: true,
    mainStatus: { state: 'stopped' },
    mainFailure: { code: 'MAIN_START', stage: 'startup', summary: 'Host boot error', detail: 'Host boot error\nline2', at: '2026-12-23T09:15:00.000Z' },
    profileHealth: { ok: true, issues: [], hasLock: true, lockSize: 100, hasPatch: true },
    plugins: [
      { name: '@deepseek-ai/dsh-desktop-host', spec: '', enabled: true, official: true },
      { name: 'suspect-plugin', spec: '1.0.0', enabled: true, official: false },
    ],
    logs: [{ id: 'desktop-log:crash.log', source: 'desktop-logs', name: 'crash.log', at: '2026-12-23T09:15:00.000Z', size: 20, content: 'Crash detail line' }],
    backups: [{ id: 'workspace-install-backups/main-rescue-1', name: 'main-rescue-1', reason: '自动备份', at: '2026-12-23T09:00:00.000Z', files: ['package.json', 'pnpm-lock.yaml'] }],
  }
  f.responses['/main-rescue/toggle-plugin'] = { ok: true, message: '已停用 suspect-plugin' }
  f.responses['/main-rescue/restore-backup'] = { ok: true, message: '已恢复备份' }

  await f.mount(f.WorkspaceHallMain)
  await f.card('监测中心')
  await f.press({'data-monitor-action':'open-main-rescue'})
  const txt = f.text()
  assert.equal(txt.includes('Host boot error'), true)
  assert.equal(txt.includes('suspect-plugin'), true)
  assert.equal(txt.includes('main-rescue-1'), true)
  await f.click('查看日志')
  assert.equal(f.text().includes('Crash detail line'), true)
  await f.click('停用此插件')
  const toggleReq = f.requests.find(([r]) => r === '/main-rescue/toggle-plugin')
  assert.ok(Boolean(toggleReq))
  assert.equal(JSON.parse(toggleReq[1]).pkgName, 'suspect-plugin')
  assert.equal(JSON.parse(toggleReq[1]).enabled, false)
  await f.click('恢复此备份')
  const restoreReq = f.requests.find(([r]) => r === '/main-rescue/restore-backup')
  assert.ok(Boolean(restoreReq))
  assert.equal(JSON.parse(restoreReq[1]).backupId, 'workspace-install-backups/main-rescue-1')
})
