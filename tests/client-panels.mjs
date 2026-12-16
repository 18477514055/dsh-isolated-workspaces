// Run with npm run test:panels. Exercise the shipped factory with real React hooks.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import test from 'node:test'

const require = createRequire(import.meta.url)
const React = require('react')
const { create, act } = require('react-test-renderer')
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const model = { provider: 'provider', id: 'example', name: 'Example' }
function fixture(models = [model]) {
  let factory
  const requests = []
  const responses = {
    '/catalog': { models }, '/main-catalog': { models }, '/spaces': { spaces: [] },
    '/space-info': { record: {} }, '/context/preview': { knownSessions: ['s1'] },
  }
  const env = {
    window: { __ModuleLoader__: { load(m) { factory = m.factory } } },
    console, clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(),
    async fetch(url, init) {
      const route = url.slice('/dsh-isolated-workspaces'.length)
      requests.push([route, init.body])
      return Response.json(responses[route] || { ok: true })
    },
  }
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/,
    'return { store, WorkspaceHallMain, SpaceSettingsPanel, ModelWhitelistEditor, SpaceWebViewPane, requestCloseTab, guardedPanel, refreshSpaces,'), env)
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
  await f.click('模型与提供商管理')
  await f.click('全选/反选本组')
  for (const section of ['插件白名单', 'Skills 白名单', '目录与环境变量', '空间详情与状态', '工具与 MCP 白名单']) {
    await f.click(section)
    assert.ok(f.root().findAllByType('button').length >= 7)
  }
  await f.click('保存轻量工具白名单')
  await f.click('模型与提供商管理')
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
      } else await f.click('模型与提供商管理')
      assert.match(f.text(), models.length ? /Example/ : /未自动探测到模型/)
      assert.doesNotMatch(f.text(), /保存轻量工具白名单/)
      if (mode === 'space') {
        await f.click('工具与 MCP 白名单')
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
    plugins: ['demo-plugin'],
    allowedGroups: ['builtin:filesystem', 'mcp:context7'],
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
  f.responses['/catalog'] = { models: [model], templates: [fullTpl], plugins: [], skills: [], localTools: [{ name: 'my_tool', description: 't' }], mcp: { servers: [], tools: [] } }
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
  assert.equal(cards.length, 6, '大厅应展示 6 张功能卡（含创建工作空间模板、变更审批与历史中心、空间体检医生）')
  await act(async () => { cards[3].props.onClick() })
  assert.match(f.text(), /创建通用工作空间模板/)
  const nameInput = f.root().findAllByType('input').find(i => i.props.placeholder && i.props.placeholder.includes('通用研发模板'))
  assert.ok(nameInput, '独立创建模板应显示模板名称输入框且不要求目录')
  await act(async () => { nameInput.props.onChange({ target: { value: '通用研发模板' } }) })
  await f.click('✓ 保存为通用模板')

  const saveReq = f.requests.find(([r]) => r === '/templates/save')
  assert.ok(saveReq, '应提交 /templates/save 而非 /spaces/create')
  assert.equal(JSON.parse(saveReq[1]).name, '通用研发模板')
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
  assert.match(f.text(), /变更审批与历史中心/)
  assert.match(f.text(), /有 1 条跨空间变更事件等待审批/)
  await f.click('立即前往审批')
  assert.match(f.text(), /变更审批与历史中心/)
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
  await f.click('模型与提供商管理')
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

test('hall card #6 SpaceDoctorView renders saved reports and runs new check', async t => {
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
  f.responses['/doctor/run'] = {
    ok: true,
    report: { ...sampleReport, reportId: 'dr-10002-def', overallHealth: 'healthy', reports: [{ ...sampleReport.reports[0], health: 'healthy', findings: [], suggestedFixes: [] }] },
    reports: [{ reportId: 'dr-10002-def', checkedAt: '2026-12-16T01:25:00.000Z', source: 'ui', scopeLabel: '全部空间 (1)', checkedCount: 1, overallHealth: 'healthy', totalErrors: 0, totalWarnings: 0, appliedFixCount: 0, spaceIds: ['ws-a'] }],
  }

  await f.mount(f.WorkspaceHallMain)
  const cards = f.root().findAll(n => n.props?.className === 'dshws-card' && typeof n.props?.onClick === 'function')
  assert.equal(cards.length, 6)
  await act(async () => { cards[5].props.onClick() })
  assert.match(f.text(), /空间体检医生/)
  assert.match(f.text(), /1 个白名单插件已在主界面移除/)
  assert.match(f.text(), /修复：清理失效插件/)
  await f.click('🩺 立即全面体检')
  const runReq = f.requests.find(([r]) => r === '/doctor/run')
  assert.ok(runReq, '点击立即全面体检应提交 /doctor/run')
  assert.match(f.text(), /全部 8 项健康体检通过/)
})
