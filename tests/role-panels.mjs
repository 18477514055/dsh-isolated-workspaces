// node --test tests/role-panels.mjs — real React, mock only the host transport and module loader.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'

const require = createRequire(import.meta.url)
const React = require('react')
const { create, act } = require('react-test-renderer')
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const role = { id: 'r', name: '编辑', description: '编辑文稿', version: 4, prompt: '新版指令', presetId: 'standard',
  modelPreference: 'a/model', requiredGroups: ['mcp:docs'], skills: ['edit'], routes: [{ from: 'a/model', to: 'b/model' }],
  spaceIds: ['ws-a', 'ws-b'], overrides: { 'ws-a': { prompt: '甲附加' }, 'ws-b': { skills: [] } } }
const effective = { ...role, prompt: '新版指令\n\n甲附加' }
const details = { effectiveModel: 'b/model', modelSource: 'route: a/model', conflicts: ['mcp:docs offline'], additions:['mcp:docs'] }
const bound = { ...details, roleId: 'r', version: 3, currentPreset: 'minimal', updateAvailable: true, withdrawn: false,
  role: { ...effective, version: 3, prompt: '旧版指令' }, latestRole: effective }

function fixture(t, local = true) {
  let factory, view
  const bodies = []
  const panels = [], reads = []
  const resources = {ok:true,source:local?'space':'live',defaults:{modelPreference:'b/model',reasoningEffort:'high',presetId:'minimal'},
    models:[{id:'a/model'},{id:'b/model',reasoningEfforts:['high']}],skills:[{id:'one'},{id:'two'}],presets:[{id:'minimal'}]}
  const data = { ok: true, revision: 9, enabled: true, busy: false, session: null, spaceId: local ? 'ws-a' : '',
    spaces: [{ id: 'ws-a', name: '甲' }, { id: 'ws-b', name: '乙' }].slice(0, local ? 1 : 2),
    roles: [local ? { ...role, spaceIds: ['ws-a'], overrides: { 'ws-a': { prompt: '甲附加' } } } : role],
    presets: [{ id: 'standard', name: 'Standard' }], models: ['a/model', 'b/model'], hubMode: 'off' }
  const handlers = {
    resources: () => resources,
    request: () => ({ok:true,eventId:'demo'}),
    list: () => data,
    preview: () => ({ ok: true, role: effective, ...details }),
    select: body => { data.session = body.roleId ? { ...bound, role: effective, version: 4, updateAvailable: false } : null; return { ok: true } },
    enable: body => { data.enabled = body.enabled; data.revision++; return { ok: true } },
  }
  const env = {
    window: { __ModuleLoader__: { load(m) { factory = m.factory } } },
    console, clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(),
    async fetch(url, init) {
      if (url === '/dsh-isolated-workspaces/hall/role-catalog') {
        reads.push([init.method,init.cache]);return Response.json(await handlers.resources())
      }
      if (url !== '/dsh-isolated-workspaces/roles') return Response.json({ ok: true, spaces: [], models: [], record: {experienceMode:'studio'}, studio:{active:true} })
      assert.equal(init.method, 'POST')
      const body = JSON.parse(init.body)
      bodies.push(body)
      return Response.json(await handlers[body.action]?.(body) ?? { ok: true })
    },
  }
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/,
    'return { store, WorkspaceHallMain, SpaceSettingsPanel, SessionQuickTools, SessionRolePage,'), env)
  const api = factory(require)
  api.store.set({ mode: local ? 'space' : 'main', spaceInfo: { spaceId: 'ws-a', record:{experienceMode:'studio'},studio:{active:true},services: { externalPresetSwapDetected: true } } })
  const components = { hall: api.WorkspaceHallMain, settings: api.SpaceSettingsPanel, quick: api.SessionQuickTools }
  let activeId
  const layout = {selectPanel(key) {
    panels.push(key)
    if(key===null) view.update(React.createElement(api.SessionQuickTools,{sessionId:activeId}))
    else {
      assert.equal(key,'dsh-workspaces-session-role')
      view.update(React.createElement(api.SessionRolePage))
    }
  }}
  api.store.set({ctx:{get:key=>key==='layout'?layout:null}})
  const render = (name, sessionId) => act(async () => {
    activeId=sessionId
    const el = React.createElement(components[name], { sessionId })
    if (view) view.update(el)
    else view = create(el)
  })
  const text = () => JSON.stringify(view.toJSON())
  const find = props => view.root.findByProps(props)
  const button = label => view.root.findAllByType('button').find(b => b.children.some(s => typeof s === 'string' && s.startsWith(label)))
  const click = label => act(async () => {
    const b = label === 'pill' ? find({ 'data-session-role':true }) : label==='manage' ? find({'data-hall-role':'manage'}) : button(label)
    assert.ok(b, `Missing button ${label}`)
    assert.ok(!b.props.disabled, `Disabled button ${label}`)
    await b.props.onClick()
    assert.equal(view.root.findAllByType('dialog').length,0)
  })
  const change = (props, value) => act(async () => find(typeof props === 'string' ? { name: props } : props).props.onChange({ target: { value, checked: value } }))
  t.after(() => act(async () => view?.unmount()))
  return { ...api, data, handlers, bodies, panels, reads, resources, render, text, button, click, change, find,
    last(action) { return bodies.findLast(b => b.action === action) },
    async settings() { await render('settings'); await click('个人角色库') },
  }
}

test('hall: withdraw only the unchecked space, keep identity and route; a failed write preserves the draft', async t => {
  const f = fixture(t, false)
  await f.render('hall')
  await f.click('manage')
  assert.deepEqual(f.last('list'), { action: 'list' })
  await f.click('编辑角色本体')
  assert.equal(f.button('返回大厅'),undefined)
  assert.equal(f.button('新建角色'),undefined)
  assert.ok(f.find({'data-role-detail':true}).props.className.includes('dshws-role-page'))
  assert.deepEqual(f.reads,[['GET','no-store']])
  await f.change('name', '审稿')
  await f.change({ type: 'checkbox', value: 'ws-b' }, false)
  assert.match(f.text(), /撤下角色.*乙/)
  f.handlers.save = () => ({ ok: false, error: 'revision changed' })
  await f.click('保存角色')
  assert.match(f.text(), /revision changed/)
  assert.equal(f.find({ name: 'name' }).props.value, '审稿')
  assert.deepEqual(f.last('save'), { action: 'save', revision: 9, role: { ...role, name: '审稿', spaceIds: ['ws-a'] } })
  await f.click('返回')
  await f.click('继续编辑')
  assert.equal(f.find({ name: 'name' }).props.value, '审稿')
  await f.click('返回')
  await f.click('放弃修改')
  await f.click('返回大厅')
  assert.equal(f.store.state.hallSubView, 'home')
})

test('role exchange strips identity, space data and untrusted keys; checks before saving as a copy',async t=>{
  const f=fixture(t,false);await f.render('hall');await f.click('manage')
  await f.click('☆ 收藏');assert.ok(f.button('★ 已收藏'))
  await f.click('导出本体');const doc=JSON.parse(f.find({name:'rolePackage'}).props.value)
  assert.equal(doc.role.name,'编辑');assert.doesNotMatch(JSON.stringify(doc),/ws-a|ws-b|overrides|甲附加|spaceIds|"id"/)
  await f.click('返回');await f.click('导入角色');doc.role.id='replace';doc.role.spaceIds=['ws-a'];doc.role.extra='discard'
  await f.change('rolePackage',JSON.stringify(doc));await f.click('检查并编辑副本')
  f.handlers['check-import']=()=>({ok:true,rows:[]})
  await f.click('核对依赖');assert.equal(f.last('save'),undefined)
  await f.click('保存角色');assert.deepEqual(f.last('save').role,{...JSON.parse(JSON.stringify(doc.role),(k,v)=>['id','spaceIds','extra'].includes(k)?undefined:v),spaceIds:[]})
})

test('hall: English preview selects a space and can edit only that override', async t => {
  const f = fixture(t, false)
  f.store.set({ lang: 'en' })
  await f.render('hall'); await f.click('manage'); await f.click('Preview settings')
  await f.change({ className: 'dshws-select' }, 'ws-b')
  assert.deepEqual(f.last('preview'), { action: 'preview', roleId: 'r', spaceId: 'ws-b' })
  assert.match(f.text(), /Effective model/)
  await f.click('Edit overrides here'); await f.change('prompt', 'beta'); await f.click('Save overrides')
  assert.deepEqual(f.last('override'), { action: 'override', revision: 9, roleId: 'r', spaceId: 'ws-b', patch: { prompt: 'beta', skills: [] } })
})

test('settings: additional prompt, explicit empty list and reset-to-inherit never post the base role', async t => {
  const f = fixture(t)
  await f.settings()
  await f.click('预览生效配置')
  assert.deepEqual(f.last('preview'), { action: 'preview', roleId: 'r', spaceId: 'ws-a' })
  assert.match(f.text(), /mcp:docs offline/)
  assert.match(f.text(), /route: a\/model/)
  await f.click('返回'); await f.click('编辑本空间配置')
  assert.equal(f.find({ name: 'prompt' }).props.value, '甲附加')
  assert.ok(f.find({ name: 'skills' }).props.disabled)
  await f.change('prompt', '新注释')
  await f.change('skills:inherit',false)
  await f.change({name:'skills:pick',value:'edit'},false)
  await f.click('保存本空间配置')
  assert.deepEqual(f.last('override'), { action: 'override', revision: 9, roleId: 'r', spaceId: 'ws-a', patch: { prompt: '新注释', skills: [] } })
  await f.click('编辑本空间配置'); await f.click('全部恢复继承'); await f.click('保存本空间配置')
  assert.deepEqual(f.last('override').patch, {})
  assert.equal(f.last('save'), undefined)
})

test('settings: private role creation and disable/enable use the right revision', async t => {
  const f = fixture(t)
  f.data.roles = []
  await f.settings()
  assert.match(f.text(), /还没有可用的角色/)
  await f.click('新建角色'); await f.click('保存角色')
  assert.equal(f.last('save'), undefined)
  await f.change('name', '本地助手'); await f.click('添加备用路由')
  await f.change('routes:0:from','a/model'); await f.change('routes:0:to','b/model')
  await f.change({name:'skills:pick',value:'one'},true); await f.change({name:'skills:pick',value:'two'},true)
  await f.change('presetId', 'minimal'); await f.click('保存角色')
  assert.deepEqual(f.last('save'), { action: 'save', revision: 9, role: { name: '本地助手', spaceIds: ['ws-a'], description: '', prompt: '',
    presetId: 'minimal', modelPreference: '', requiredGroups: [], skills: ['one', 'two'], routes: role.routes } })
  await f.click('停用角色增强')
  assert.deepEqual(f.last('enable'), { action: 'enable', enabled: false, revision: 9 })
  await f.click('启用角色增强')
  assert.deepEqual(f.last('enable'), { action: 'enable', enabled: true, revision: 10 })
})

test('quick: selecting and returning to official both require confirmation, requests target the current binding only', async t => {
  const f = fixture(t)
  await f.render('quick', 's1'); await f.click('pill'); await f.click('查看并切换')
  assert.deepEqual(f.last('preview'), { action: 'preview', roleId: 'r', spaceId: 'ws-a', sessionId: 's1' })
  assert.match(f.text(), /mcp:docs offline/)
  assert.equal(f.last('select'), undefined)
  await f.click('取消切换'); assert.equal(f.last('select'), undefined)
  await f.click('查看并切换'); await f.click('确认切换')
  assert.deepEqual(f.panels,['dsh-workspaces-session-role',null])
  assert.deepEqual(f.last('select'), { action: 'select', sessionId: 's1', roleId: 'r' })
  assert.match(f.text(), /有冲突/)
  await f.click('pill'); await f.click('提交审批申请')
  assert.deepEqual(f.last('request'), { action: 'request', sessionId: 's1' })
  assert.match(f.text(), /已提交到大厅/)
  await f.click('回到官方默认')
  assert.equal(f.last('select').roleId, 'r')
  await f.click('确认恢复默认')
  assert.deepEqual(f.last('select'), { action: 'select', sessionId: 's1', roleId: '' })
  assert.match(f.text(), /官方默认/)
})

test('quick: show a failed default role on the pill and display the reason without writing',async t=>{
  const f=fixture(t)
  f.data.roleNotice='目标模型提供商缺失'
  await f.render('quick','s1');assert.match(f.text(),/默认角色未应用/)
  await f.click('pill');assert.match(f.text(),/目标模型提供商缺失/)
  assert.ok(f.bodies.every(b=>b.action==='list'))
})

test('quick: no upgrade during a turn, review merged diff after idle, no silent switch on failure', async t => {
  const f = fixture(t)
  f.data.session = bound; f.data.busy = true
  await f.render('quick', 's1'); await f.click('pill')
  assert.match(f.text(), /本轮运行中/)
  assert.equal(f.button('比较更新'), undefined)
  f.data.busy = false; await f.click('刷新')
  assert.match(f.text(), /minimal/)
  await f.click('比较更新')
  assert.match(f.text(), /编辑 v3 → 编辑 v4/)
  assert.match(f.text(), /旧版指令/); assert.match(f.text(), /新版指令/)
  f.handlers.select = () => ({ ok: false, error: 'still busy' })
  await f.click('确认切换'); assert.match(f.text(), /still busy/)
  await f.click('取消切换'); assert.match(f.text(), /编辑 v3/)
})

test('quick: withdrawn snapshots remain visible, switching conversations drops the previous page; no role writes while disabled', async t => {
  const f = fixture(t)
  f.data.roles = []; f.data.session = { ...bound, withdrawn: true, updateAvailable: false }
  await f.render('quick', 's1'); await f.click('pill')
  assert.match(f.text(), /已撤下/); assert.ok(f.button('回到官方默认'))
  await f.click('查看当前角色配置');assert.match(f.text(),/旧版指令/);assert.equal(f.button('回到官方默认'),undefined)
  await f.click('返回');assert.ok(f.button('回到官方默认'))
  assert.equal(f.button('查看并切换'), undefined)
  f.data.session = null; f.data.enabled = false
  await f.render('quick', 's2')
  assert.deepEqual(f.last('list'), { action: 'list', sessionId: 's2' })
  assert.doesNotMatch(f.text(), /dshws-role-pill|旧版指令/)
  assert.ok(f.bodies.every(b => b.action === 'list'))
})

test('quick: retry after list failure and prevent selection of a model blocked by routing', async t => {
  const f = fixture(t)
  f.handlers.list = () => ({ ok: false, error: 'offline' })
  await f.render('quick', 's1'); await f.click('pill'); assert.match(f.text(), /offline/)
  f.handlers.list = () => f.data
  f.handlers.preview = () => ({ ok: true, role: effective, blocked: 'no route', conflicts: [] })
  await f.click('刷新'); await f.click('查看并切换')
  assert.match(f.text(), /no route/)
  assert.ok(f.button('确认切换').props.disabled)
  assert.equal(f.last('select'), undefined)
})

test('quick: no session means no role reads, and late replies cannot restore a previous conversation', async t => {
  const f = fixture(t)
  await f.render('quick', '')
  assert.equal(f.bodies.length, 0)
  let finish
  f.handlers.list = b => b.sessionId === 'old' ? new Promise(resolve => { finish = resolve }) : f.data
  await f.render('quick', 'old')
  await f.render('quick', 'current')
  await act(async () => finish({ ...f.data, session: bound }))
  assert.match(f.text(), /角色：官方默认/)
  assert.doesNotMatch(f.text(), /编辑 v3/)
  await f.click('pill'); await f.click('查看并切换')
  assert.equal(f.last('preview').sessionId, 'current')
})

test('back stack: keep the filter, selected space, and imported document; never post on discard', async t=>{
  const f=fixture(t,false)
  await f.render('hall');await f.click('manage');await f.change({'aria-label':'搜索角色'},'@编辑')
  await f.click('预览生效配置');await f.change({className:'dshws-select'},'ws-b');await f.click('编辑此空间配置')
  await f.click('返回');assert.equal(f.find({className:'dshws-select'}).props.value,'ws-b')
  await f.click('返回');assert.equal(f.find({'aria-label':'搜索角色'}).props.value,'@编辑')
  await f.click('导入角色')
  const raw=JSON.stringify({format:'workspace-role/1',role})
  await f.change('rolePackage',raw);await f.click('检查并编辑副本');await f.click('返回')
  assert.equal(f.find({name:'rolePackage'}).props.value,raw)
  await f.click('返回');await f.click('继续编辑');assert.equal(f.find({name:'rolePackage'}).props.value,raw)
  await f.click('返回');await f.click('放弃修改');await f.click('归档角色')
  assert.equal(f.button('新建角色'),undefined);await f.click('返回')
  assert.ok(f.bodies.every(b=>['list','preview'].includes(b.action)))
})

test('catalog: loaded defaults require an explicit click, errors and retry preserve every changed field',async t=>{
  const f=fixture(t,false)
  await f.render('hall');await f.click('manage');await f.click('编辑角色本体')
  assert.equal(f.find({name:'modelPreference'}).props.value,'a/model')
  await f.change('prompt','保留文字');await f.click('带入主界面默认值')
  f.handlers.resources=()=>({ok:false,error:'offline'})
  await f.click('刷新清单');assert.match(f.text(),/配置读取失败/)
  f.handlers.resources=()=>f.resources
  await f.click('刷新清单');assert.doesNotMatch(f.text(),/配置读取失败/)
  assert.equal(f.reads.length,3);await f.click('保存角色')
  assert.deepEqual(f.last('save').role,{...role,...f.resources.defaults,prompt:'保留文字'})
})

test('Chrome with mock slot host: role pill leaves composer for the main panel, back restores chat; space override uses all available width',
  {skip:!process.env.DSH_TEST_BROWSER},async t=>{
    const {chromium}=require(process.env.DSH_TEST_BROWSER)
    const browser=await chromium.launch({executablePath:process.env.DSH_TEST_CHROME||undefined})
    t.after(()=>browser.close())
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1600,height:940}})
    const errors=[],calls=[],buttonSizes=[]
    page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message))
    const assets={'/react.js':'vendor/hall-react/react.production.min.js','/dom.js':'vendor/hall-react/react-dom.production.min.js',
      '/client.js':'lib/client.js','/dsh-isolated-workspaces/hall/theme.css':'lib/hall/theme.css'}
    await page.route('**/*',r=>{
      const req=r.request(),{origin,pathname}=new URL(req.url())
      if(origin!=='http://roles.test')return r.abort()
      if(pathname==='/')return r.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html>
        <style>body{margin:0}#root{height:100vh;display:flex}</style><div id="root"></div><script src="/react.js"></script><script src="/dom.js"></script>
        <script>const slots={}, root=ReactDOM.createRoot(document.getElementById('root'));
          window.layout={selectPanel(key){root.render(React.createElement(slots[key || 'conversation.input.right'],{sessionId:'s1'}))}};
          window.__ModuleLoader__={load(m){m.factory(k=>({'react':React,'react-dom':ReactDOM})[k]).apply({get:key=>window[key],slots:{
            inject:(slot,fn)=>fn(),register:(opts,Panel)=>{slots[opts.key || opts.name]=Panel;if(opts.name==='conversation.input.right') layout.selectPanel(null)}
          }})}}</script><script src="/client.js"></script>`})
      if(assets[pathname])return r.fulfill({path:fileURLToPath(new URL('../'+assets[pathname],import.meta.url)),contentType:pathname.endsWith('.css')?'text/css':'text/javascript; charset=utf-8'})
      if(pathname.endsWith('/roles')){
        const args=req.postDataJSON();calls.push(args)
        return r.fulfill({json:args.action==='preview'?{ok:true,role:effective,...details}:
          {ok:true,enabled:true,spaceId:'ws-a',roles:[role],spaces:[{id:'ws-a',name:'甲'}],session:null}})
      }
      return r.fulfill({json:{ok:true,mode:'space',spaceId:'ws-a',record:{experienceMode:'studio'},studio:{active:true},source:'space',models:[]}})
    })
    await page.goto('http://roles.test/')
    const click=name=>page.getByRole('button',{name,exact:true}).click()
    const checkPage=async()=>{
      const detail=page.locator('.dshws-role-page[data-role-detail]')
      assert.equal(await page.locator('dialog,[role=dialog],.dshws-role-pill,.dshws-modal-overlay').count(),0)
      assert.equal(await detail.evaluate(e=>getComputedStyle(e).position==='static'&&e.clientWidth>=1440&&parseFloat(getComputedStyle(e).fontSize)>=16),true)
      buttonSizes.push(await detail.locator('button').first().evaluate(e=>parseFloat(getComputedStyle(e).fontSize)))
    }
    await page.locator('.dshws-role-pill').click();await page.getByText('查看并切换',{exact:true}).waitFor();await checkPage()
    await click('查看并切换');await page.getByText('确认切换',{exact:true}).waitFor()
    if(process.env.DSH_TEST_SHOTS) await page.screenshot({path:process.env.DSH_TEST_SHOTS+'/session-role-page.png'})
    await click('取消切换');await click('返回对话');await page.locator('.dshws-role-pill').waitFor()
    assert.equal(await page.locator('[data-role-detail]').count(),0)
    await page.evaluate(()=>layout.selectPanel('dsh-workspaces-space-settings'))
    await click('个人角色库');await click('编辑本空间配置');await checkPage()
    assert.equal(await page.locator('.dshws-nav-item:visible').count(),0)
    await page.setViewportSize({width:375,height:800})
    assert.equal(await page.locator('.dshws-root').evaluate(e=>e.scrollWidth<=e.clientWidth+1),true)
    await page.locator('[name=prompt]').fill('草稿');await page.keyboard.press('Escape');await click('继续编辑')
    assert.equal(await page.locator('[name=prompt]').inputValue(),'草稿')
    await click('返回');await click('放弃修改');await page.getByRole('button',{name:'编辑本空间配置'}).waitFor()
    assert.ok(calls.every(b=>['list','preview'].includes(b.action)));assert.deepEqual(errors,[])
    assert.ok(buttonSizes.every(size=>size>=16),`Expected >=16px role buttons; got ${buttonSizes}`)
  })
