// Run with npm run test:panels. Exercise the shipped factory with real React hooks.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import test from 'node:test'
import DoctorPanel from '../lib/hall/doctor.client.js'
import PrivateEditor from '../lib/hall/private-editor.client.js'
import OnlineEditor from '../lib/hall/online-editor.client.js'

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
    '/catalog': { models }, '/main-catalog': { models }, '/spaces': { spaces: [] },
    '/space-info': { record: {} }, '/context/preview': { knownSessions: ['s1'] },
  }
  const env = {
    window: { __ModuleLoader__: { load(m) { factory = m.factory } }, confirm: () => true },
    importPanel: async url=>{
      if (url === '/dsh-isolated-workspaces/hall/layout-prefs.mjs') return loadLayout()
      if (url === '/dsh-isolated-workspaces/hall/private-editor.mjs') return {default:PrivateEditor}
      if (url === '/dsh-isolated-workspaces/hall/online-editor.mjs') return {default:OnlineEditor}
      assert.equal(url,'/dsh-isolated-workspaces/hall/doctor.mjs')
      return {default:DoctorPanel}
    },
    console, clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(),
    async fetch(url, init) {
      const route = url.slice('/dsh-isolated-workspaces'.length)
      requests.push([route, init.body])
      if (typeof responses[route]==='function') return Response.json(await responses[route](JSON.parse(init.body)))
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
    async mount(Component, props) { await act(async () => { view = create(React.createElement(Component, props)) }) },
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
  await f.click('单对话层（仅本对话）')
  await f.click('撤销本层覆写')
  assert.equal(f.requests.some(([, body]) => body), false)
  await act(async () => f.root().findByType('select').props.onChange({ target: { value: 's1' } }))
  await f.click('＋ 新增注入块')
  await act(async () => f.root().findByType('textarea').props.onChange({ target: { value: 'draft' } }))
  f.responses['/context/session'] = { ok: false, error: 'write failed' }
  await f.click('确认添加（下轮生效）')
  assert.equal(f.requests.at(-1)[0], '/context/session')
  assert.equal(JSON.parse(f.requests.at(-1)[1]).sessionId, 's1')
  assert.equal(f.store.state.toast.msg, 'write failed')
  assert.equal(f.root().findByType('textarea').props.value, 'draft')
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
  await f.click('模型与提供商')
  await f.click('全选/反选本组')
  for (const section of ['插件','技能','工作目录','环境变量','空间详情与状态','MCP 服务器','工具门控','插件配置与数据','轻量工具']) {
    await f.click(section)
    assert.ok(f.root().findAllByType('button').length >= 7)
  }
  await f.click('保存轻量工具白名单')
  await f.click('模型与提供商')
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
        await f.click('下一步 →')
      } else await f.click('模型与提供商')
      assert.match(f.text(), models.length ? /Example/ : /未自动探测到模型/)
      assert.doesNotMatch(f.text(), /保存轻量工具白名单/)
      if (mode === 'space') {
        await f.click('轻量工具')
        assert.match(f.text(), /保存轻量工具白名单/)
      } else await f.click('下一步 →')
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
  const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
  await act(async () => { cards[2].props.onClick() })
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
  assert.match(f.text(), /全量模板A/)
  // 在模板下拉框中选中「全量模板A」
  const tplSelect = f.root().findAllByType('select')[0]
  await act(async () => { tplSelect.props.onChange({ target: { value: '全量模板A' } }) })
  assert.match(f.text(), /自动顶替/)
  assert.match(f.text(), /保存并直接创建/)
  assert.match(f.text(), /下一步：微调配置/)

  // 填写名称与主目录，测试套用后微调第 3 步系统指令再创建
  const inputs = f.root().findAllByType('input')
  await act(async () => {
    inputs.find(i => i.props.placeholder && i.props.placeholder.includes('逆向')).props.onChange({ target: { value: '微调空间' } })
    inputs.find(i => i.props.placeholder && i.props.placeholder.includes('main-repo')).props.onChange({ target: { value: 'D:\\demo' } })
  })
  await f.click('下一步：微调配置 →')
  await f.click('从工具门控导入 (1)')
  await f.click('导入：MCP-only')
  const mcpSelector=f.root().find(n=>n.props.title?.startsWith?.('MCP 白名单') && n.props.selected)
  assert.deepEqual([...mcpSelector.props.selected],['mcp:demo'])
  await act(async()=>mcpSelector.findAllByType('button').find(b=>b.children.includes('清空')).props.onClick())
  await f.click('下一步：微调配置 →')
  const promptTa = f.root().findAllByType('textarea')[0]
  assert.equal(promptTa.props.value, '原模板指令')
  await act(async () => { promptTa.props.onChange({ target: { value: '微调后指令' } }) })
  await f.click('创建并立即进入')

  const createReq = f.requests.find(([r]) => r === '/spaces/create')
  assert.ok(createReq, '应发出 /spaces/create 请求')
  const body = JSON.parse(createReq[1])
  assert.equal(body.name, '微调空间')
  assert.equal(body.templateRef, '全量模板A')
  assert.deepEqual(body.allowedGroups,['builtin:filesystem','plugin:*','deny:plugin:demo-plugin'])
  assert.equal(body.experienceMode,'studio')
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
  assert.equal(cards.length, 12, '大厅应展示八张功能卡和四张角色卡')
  assert.ok('data-hall-settings' in cards[7].props)
  assert.deepEqual(cards.slice(8).map(b=>b.props['data-hall-role']),['create','manage','assign','teams'])
  await act(async () => { cards[3].props.onClick() })
  assert.match(f.text(), /创建通用工作空间模板/)
  const nameInput = f.root().findAllByType('input').find(i => i.props.placeholder && i.props.placeholder.includes('通用研发模板'))
  assert.ok(nameInput, '独立创建模板应显示模板名称输入框且不要求目录')
  await act(async () => { nameInput.props.onChange({ target: { value: '通用研发模板' } }) })
  await f.click('✓ 保存为通用模板')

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
  f.responses['/space-settings']=({patch})=>{Object.assign(record,patch);row.l2Allowed=!record.allowedGroups.includes('deny:'+row.groupId);return {ok:true}}
  await f.mount(f.SpaceSettingsPanel);await f.click('工具门控')
  for(const checked of [false,true]) {
    const box=f.root().findAllByType('label').find(l=>l.findAllByType('span').some(s=>s.children.includes(row.groupId))).findByType('input')
    await act(async()=>box.props.onChange({target:{checked}}))
    assert.equal(record.allowedGroups.includes('deny:'+row.groupId),!checked)
    assert.ok(record.allowedGroups.includes('mcp:demo') && record.allowedGroups.includes('plugin:*'))
  }
})

test('classic is the first option and studio choice survives switching between quick and guided creation',async t=>{
  const f=fixture();t.after(f.close)
  await f.mount(f.WorkspaceHallMain);assert.doesNotMatch(f.text(),/个人角色库/)
  await f.click('dshws-card')
  const choices=()=>f.root().findAllByType('button').filter(b=>b.props['data-experience'])
  assert.deepEqual(choices().map(b=>[b.props['data-experience'],b.props['aria-pressed']]),[['classic',true],['studio',false]])
  await act(async()=>choices()[1].props.onClick())
  const quick = f.root().findAllByType('button').filter(b=>b.props['data-mode']==='quick')
  assert.equal(quick.length,1)
  await act(async()=>quick[0].props.onClick());assert.equal(choices()[1].props['aria-pressed'],true)
  assert.equal(f.root().findByProps({'data-feature':'roles'}).props.checked,true)
  await act(async()=>choices()[0].props.onClick());assert.equal(choices()[0].props['aria-pressed'],true)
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
  const approvals=f.root().findAllByType('button').filter(n=>n.findAllByType('div').some(d=>d.children.includes('监测中心')))
  assert.equal(approvals.length,1)
  assert.ok(approvals[0].findAllByType('span').some(n=>n.children.includes('1 条待处理')))
  assert.ok(approvals[0].findAllByType('div').some(n=>n.children.includes(f.responses['/events'].events[0].title)))
  await act(async()=>approvals[0].props.onClick())
  assert.match(f.text(), /监测中心/)
  assert.match(f.text(), /主界面救援/)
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
  const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
  await act(async () => { cards[1].props.onClick() })
  assert.match(f.text(), /内存 218\.5 MB/)
  assert.match(f.text(), /CPU 2\.4%/)
  assert.match(f.text(), /进程 3/)
  assert.match(f.text(), /磁盘 15\.0 MB/)
  assert.match(f.text(), /↻ 重载/)
  assert.match(f.text(), /⏹ 关闭/)
})

test('space settings models tab supports adding space-exclusive custom provider', async t => {
  const f = fixture([model])
  t.after(f.close)
  f.responses['/space-providers'] = { ok: true, providers: [] }
  f.responses['/space-providers/save'] = { ok: true, provider: { id: 'my-relay' }, needsReload: true }

  await f.mount(f.SpaceSettingsPanel)
  await f.click('模型与提供商')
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
  const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
  assert.equal(cards.length, 12)
  await act(async () => { cards[5].props.onClick() })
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

test('CreateWorkspaceView renders dual-mode selector and collapsible 6-option isolated advanced panel', async t => {
  const f = fixture()
  t.after(f.close)
  await f.mount(f.WorkspaceHallMain)
  const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
  await act(async () => { cards[0].props.onClick() }) // 打开创建工作空间
  assert.match(f.text(), /普通模式（默认）/)
  assert.match(f.text(), /隔离模式/)
  assert.doesNotMatch(f.text(), /1\. 凭据隔离策略/, '未选隔离模式前不展开高级选项')

  // 切换到隔离模式 -> 出现默认折叠的高级选项入口
  const isoCard = f.root().findAllByType('button').find(b => b.props?.['data-isolated'] === 'true')
  assert.ok(isoCard, '应存在隔离模式选择卡片')
  await act(async () => { isoCard.props.onClick() })
  assert.match(f.text(), /隔离模式高级选项（折叠）/)
  assert.doesNotMatch(f.text(), /1\. 凭据隔离策略/, '高级选项默认折叠')

  // 点击展开 -> 6 项开关全部可见
  await f.click('▸ 隔离模式高级选项（折叠）')
  const expandedText = f.text()
  assert.match(expandedText, /1\. 凭据隔离策略/)
  assert.match(expandedText, /2\. 创建时自动拍一次主界面凭据快照/)
  assert.match(expandedText, /3\. 彻底物理复制插件、Skills 与轻量工具/)
  assert.match(expandedText, /4\. 智能冲突避让/)
  assert.match(expandedText, /5\. 创建时自动继承主界面插件配置与 plugin-data/)
  assert.match(expandedText, /6\. 管理控制面范围/)
})

test('wizard counts only selectable shared folders and preserves choices across isolated mode without showing them', async t => {
  const f = fixture()
  t.after(f.close)
  f.responses['/catalog'] = { plugins: [{ id: 'private' }, { id: 'bridged' }], bridgeManagedPlugins: ['bridged'] }
  await f.mount(f.WorkspaceHallMain)
  await f.click('dshws-card')
  await f.click('下一步 →')
  const shared = () => f.root().find(n => n.props?.title?.startsWith?.('高级：共享主界面') && n.props.selected)
  await act(async () => shared().findAllByType('button').find(b => b.children.includes('全选')).props.onClick())
  assert.deepEqual([...shared().props.selected], ['private'])
  assert.match(f.text(), /高级：共享主界面[^"}]+已选 1 \/ 共 1/)
  await f.click('← 上一步')
  await act(async () => f.root().findByProps({ 'data-isolated': 'true' }).props.onClick())
  await f.click('下一步 →')
  assert.doesNotMatch(f.text(), /高级：共享主界面/)
  await f.click('← 上一步')
  const normal=f.root().findByProps({'data-isolated':'false'})
  assert.equal(normal.props['data-active'],'false')
  await act(async () => normal.props.onClick())
  await f.click('下一步 →')
  assert.deepEqual([...shared().props.selected], ['private'])
})

test('Isolated SpaceSettingsPanel hides shared MCP sync and opens selectable PluginConfigSyncModal', async t => {
  const f = fixture({ mode: 'space' })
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

  // 切到空间详情与状态 -> 看到独立端口、按需同步插件配置按钮、凭据快照同步按钮
  await f.click('空间详情与状态')
  assert.match(f.text(), /dsh-opencode-pool → 127\.0\.0\.1:18800/)
  assert.match(f.text(), /极致文件断连/)
  assert.match(f.text(), /同步官方 App 设置/)

  // 打开按需同步插件配置弹窗并提交
  await f.click('⚙ 从主界面同步插件配置（按需勾选）')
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

const syncEntry = '⚙ 从主界面同步插件配置（按需勾选）'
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
  f.responses['/space-info'] = { record: { isolationMode: mode, plugins: ['dsh-session-hub'] } }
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
    assert.match(f.text(), /会话中枢内置/)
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
  await f.click('Plugin data & sync')
  await f.click('⚙ Sync plugin settings from the main app')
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
  assert.match(f.text(), /共享主界面 plugin-data 的插件列表[^"}]+已选 6 \/ 共 6/)
  for (const reason of ['保留本地目录', '非本空间受管联接', '未联接', '不适用', '联接失败']) assert.ok(f.text().includes(reason))
  await f.click(syncEntry)
  assert.equal(f.check(ids[0]).props.disabled, true)
  assert.equal(f.check(ids[1]).props.disabled, false)
  await act(async () => f.action('取消').props.onClick())
  f.responses['/space-info'].sharing = { linked: [ids[0], ids[3]], blocked: blocked.filter(row => row.reason !== 'missing') }
  await f.click('保存共享数据目录设置')
  assert.match(f.text(), /实际已联接：2，未联接：4/)
  assert.deepEqual(JSON.parse(f.requests.find(([r]) => r === '/space-settings')[1]), { patch: { sharedPluginData: ids } })
})

test('normal workspace details in the hall use the selected workspace ID and the scoped sync routes', async t => {
  const f = fixture()
  t.after(f.close)
  const id = 'ws-normal'
  f.responses['/spaces'] = { spaces: [{ id, name: 'Demo', isolationMode: 'normal', plugins: [], primaryDir: 'D:\\demo', runtime: { state: 'stopped' } }] }
  f.responses['/spaces/syncable-plugin-configs?id=' + id] = { items: syncItems.slice(0, 2) }
  f.responses['/spaces/sync-plugin-configs'] = { syncedDataIds: [routeId], filesCopied: 1, needsReload: false }
  await f.mount(f.WorkspaceHallMain)
  const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
  await act(async () => cards[2].props.onClick())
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
  const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
  assert.equal(cards.length, 12)
  await act(async () => { cards[6].props.onClick() })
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

test('details view applies template overwrite via ApplyTemplateModal and space L2 separates MCP from builtin groups', async t => {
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
  f.responses['/spaces/apply-template'] = { ok: true, templateName: '研发通用模板', needsReload: false }

  await f.mount(f.WorkspaceHallMain)
  const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
  await act(async () => { cards[2].props.onClick() }) // 进入详情页
  await f.click('📋 套用模板覆盖设置')
  assert.match(f.text(), /套用模板覆盖「示例空间」设置/)
  assert.match(f.text(), /研发通用模板/)
  await f.click('确认用模板覆盖设置')
  const applyReq = f.requests.find(([r]) => r === '/spaces/apply-template')
  assert.ok(applyReq, '应提交 /spaces/apply-template')
  assert.equal(JSON.parse(applyReq[1]).templateName, '研发通用模板')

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
  await f.click('模型与提供商')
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
  const monBtn = f.root().findAllByType('button').find(n => n.findAllByType('div').some(d => d.children.includes('监测中心')))
  assert.ok(Boolean(monBtn), '应渲染监测中心入口卡片')
  await act(async () => monBtn.props.onClick())
  await f.click('前往主界面救援')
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
