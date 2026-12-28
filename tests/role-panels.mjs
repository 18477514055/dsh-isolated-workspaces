// Real React and real plugin components. Only the host slots and transport are simulated.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'
import RolesPanel from '../lib/hall/roles.client.js'

const require = createRequire(import.meta.url)
const React = require('react')
const {create,act}=require('react-test-renderer')
const source=readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
const role={id:'r',name:'编辑',description:'编辑文稿',version:4,prompt:'新版指令',skills:['edit'],flows:['review'],
  allSpaces:true,spaceIds:['ws-a','ws-b'],overrides:{'ws-a':{prompt:'甲附加'},'ws-b':{prompt:'乙附加'}}}
const effective={id:role.id,name:role.name,description:role.description,version:4,prompt:'新版指令',supplement:'甲附加',skills:['edit'],flows:['review']}
const bound={roleId:'r',version:4,role:effective}
const info={spaceId:'ws-a',instancePolicy:{features:{roles:true,preset:'off',context:false}},record:{experienceMode:'classic'},studio:{active:false}}
function fixture(t,local=true){
  let factory,view,activeId
  const bodies=[],panels=[],reads=[]
  const data={ok:true,revision:9,enabled:true,busy:false,session:null,spaceId:local?'ws-a':'',
    spaces:[{id:'ws-a',name:'甲',enabled:true},{id:'ws-b',name:'乙',enabled:true}].slice(0,local?1:2),
    roles:[local?{...role,spaceIds:['ws-a'],overrides:{'ws-a':{prompt:'甲附加'}}}:role]}
  const handlers={list:()=>data,preview:b=>({ok:true,role:{...effective,supplement:role.overrides[b.spaceId]?.prompt||''},revision:data.revision}),
    select:b=>{data.session=b.roleId?bound:null;return {ok:true}}}
  const env={window:{__ModuleLoader__:{load(m){factory=m.factory}}},console,clearTimeout,setTimeout:(...args)=>setTimeout(...args).unref(),
    async fetch(url,init){
      if(url.endsWith('/role-catalog'))reads.push(url)
      if(url!=='/dsh-isolated-workspaces/roles')return Response.json({ok:true,spaces:[],models:[],...info})
      assert.equal(init.method,'POST')
      const body=JSON.parse(init.body);bodies.push(body)
      return Response.json(await handlers[body.action]?.(body)??{ok:true})
    }}
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/,'return { store, WorkspaceHallMain, SessionQuickTools, SessionRolePage, RoleLibrary,'),env)
  const api=factory(require),layout={selectPanel(key){
    panels.push(key)
    if(key===null)view.update(React.createElement(api.SessionQuickTools,{sessionId:activeId}))
    else{assert.equal(key,'dsh-workspaces-session-role');view.update(React.createElement(api.SessionRolePage))}
  }}
  api.store.set({ctx:{get:key=>key==='layout'?layout:null},mode:local?'space':'main',spaceInfo:structuredClone(info)})
  const components={hall:api.WorkspaceHallMain,quick:api.SessionQuickTools,local:api.RoleLibrary}
  const render=(name,sessionId)=>act(async()=>{
    activeId=sessionId
    const el=React.createElement(components[name],{sessionId,local})
    if(view)view.update(el);else view=create(el)
  })
  const text=()=>JSON.stringify(view.toJSON()),find=props=>view.root.findByProps(props)
  const button=label=>view.root.findAllByType('button').find(b=>b.children.some(s=>typeof s==='string'&&s.startsWith(label)))
  const click=label=>act(async()=>{
    const b=label==='pill'?find({'data-session-role':true}):label==='manage'?find({'data-hall-role':'manage'}):button(label)
    assert.ok(b,`Missing button ${label}`);assert.ok(!b.props.disabled,`Disabled button ${label}`)
    await b.props.onClick();assert.equal(view.root.findAllByType('dialog').length,0)
  })
  const change=(props,value)=>act(async()=>find(typeof props==='string'?{name:props}:props).props.onChange({target:{value,checked:value}}))
  t.after(()=>act(async()=>view?.unmount()))
  return {...api,data,handlers,bodies,panels,reads,render,text,button,click,change,find,last:action=>bodies.findLast(b=>b.action===action),
    async open(){await render('hall');await click('manage')},async picker(){await render('quick','s1');await click('pill')}}
}

test('hall editor keeps identity, edits and revision on conflict and does not load resources',async t=>{
  const f=fixture(t,false);await f.open();assert.deepEqual(f.last('list'),{action:'list'})
  await f.click('编辑角色');assert.equal(f.button('新建角色'),undefined)
  assert.ok(f.find({'data-role-detail':true}).props.className.includes('dshws-role-page'))
  await f.change('name','审稿');f.handlers.edit=()=>({ok:false,error:'revision changed'})
  await f.click('保存修改');assert.match(f.text(),/revision changed/);assert.equal(f.find({name:'name'}).props.value,'审稿')
  const edit=f.last('edit');assert.equal(edit.revision,9);assert.equal(edit.role.id,'r');assert.equal(edit.role.name,'审稿')
  assert.doesNotMatch(JSON.stringify(edit),/spaceIds|overrides|modelPreference|routes|presetId|requiredGroups/)
  assert.deepEqual(f.reads,[])
  await f.click('返回');await f.click('继续编辑');assert.equal(f.find({name:'name'}).props.value,'审稿')
  await f.click('返回');await f.click('放弃修改');await f.click('返回大厅');assert.equal(f.store.state.hallSubView,'home')
})

test('role exchange strips identity, space notes, legacy resources and untrusted keys before a copy',async t=>{
  const f=fixture(t,false);await f.open();await f.click('收藏');assert.ok(f.button('取消收藏'))
  await f.click('导出本体');const doc=JSON.parse(f.find({name:'rolePackage'}).props.value)
  assert.equal(doc.role.name,'编辑');assert.doesNotMatch(JSON.stringify(doc),/ws-a|ws-b|overrides|甲附加|spaceIds|"id"/)
  await f.click('返回');await f.click('导入角色')
  Object.assign(doc.role,{id:'replace',spaceIds:['ws-a'],extra:'discard',presetId:'standard',modelPreference:'a/model'})
  await f.change('rolePackage',JSON.stringify(doc));await f.click('检查并编辑副本');assert.equal(f.last('create'),undefined)
  await f.click('创建角色');const saved=f.last('create').role
  assert.equal(saved.prompt,role.prompt);assert.deepEqual(saved.skills,['edit']);assert.deepEqual(saved.flows,['review'])
  assert.doesNotMatch(JSON.stringify(saved),/replace|ws-a|extra|presetId|modelPreference/)
})

test('English detail previews one workspace and edits only its supplement',async t=>{
  const f=fixture(t,false);f.store.set({lang:'en'});await f.open();await f.click('Role details')
  await f.change({className:'dshws-select'},'ws-b');assert.deepEqual(f.last('preview'),{action:'preview',roleId:'r',spaceId:'ws-b'})
  assert.match(f.text(),/乙附加/);assert.doesNotMatch(f.text(),/甲附加|Effective model/)
  await f.click('Edit workspace notes');await f.change('prompt','beta');await f.click('Save changes')
  assert.deepEqual(f.last('override'),{action:'override',revision:9,roleId:'r',spaceId:'ws-b',patch:{prompt:'beta'}})
})

test('space picker: local notes and reset-to-inherit never post the base definition',async t=>{
  const f=fixture(t);await f.picker();await f.click('编辑本空间补充')
  assert.equal(f.find({name:'prompt'}).props.value,'甲附加');assert.doesNotMatch(f.text(),/乙附加|modelPreference|requiredGroups/)
  await f.change('prompt','新注释');await f.click('保存修改')
  assert.deepEqual(f.last('override'),{action:'override',revision:9,roleId:'r',spaceId:'ws-a',patch:{prompt:'新注释'}})
  await f.click('编辑本空间补充');await f.change('prompt','');await f.click('保存修改')
  assert.deepEqual(f.last('override').patch,{});assert.equal(f.last('edit'),undefined);assert.equal(f.last('select'),undefined)
})

test('two required fields create a shared role; optional named suggestions do not bind resources',async t=>{
  const f=fixture(t,false);f.data.roles=[];await f.open();assert.match(f.text(),/暂无角色/)
  await f.click('新建角色');assert.ok(f.button('创建角色').props.disabled)
  await f.change('name','助手');assert.ok(f.button('创建角色').props.disabled)
  await f.change('prompt','核对出处');assert.equal(f.button('创建角色').props.disabled,false)
  await f.change('skills','one,two,one');await f.change('flows','optional');await f.click('创建角色')
  const saved=f.last('create');assert.equal(saved.revision,9);assert.equal(saved.role.name,'助手');assert.equal(saved.role.prompt,'核对出处')
  assert.deepEqual(saved.role.skills,['one','two']);assert.deepEqual(saved.role.flows,['optional'])
  assert.doesNotMatch(JSON.stringify(saved),/modelPreference|presetId|defaultRoleId|routes|spaceIds/);assert.deepEqual(f.reads,[])
})

test('quick: selecting and clearing require confirmation and always target the current chat',async t=>{
  const f=fixture(t);await f.picker();await f.click('查看并切换')
  assert.deepEqual(f.last('preview'),{action:'preview',roleId:'r',spaceId:'ws-a',sessionId:'s1'})
  assert.match(f.text(),/甲附加/);assert.equal(f.last('select'),undefined)
  await f.click('取消切换');assert.equal(f.last('select'),undefined)
  await f.click('查看并切换');await f.click('确认切换')
  assert.deepEqual(f.panels,['dsh-workspaces-session-role',null]);assert.deepEqual(f.last('select'),{action:'select',sessionId:'s1',roleId:'r',revision:9})
  assert.match(f.text(),/编辑 v4/);await f.click('pill');assert.equal(f.button('提交审批申请'),undefined)
  await f.click('不使用角色');assert.equal(f.last('select').roleId,'r');await f.click('确认不使用角色')
  assert.deepEqual(f.last('select'),{action:'select',sessionId:'s1',roleId:'',revision:9});assert.match(f.text(),/无角色/)
})

test('quick: hidden before loading on main, safe mode and a paused workspace; reopening restores selection',async t=>{
  const f=fixture(t);f.data.session=bound
  for(const change of [{spaceId:'main'},{safeMode:true},{instancePolicy:{features:{roles:false,preset:'off'}}}]){
    await act(async()=>f.store.set({spaceInfo:{...info,...change}}));await f.render('quick','s1');assert.doesNotMatch(f.text(),/dshws-role-pill/)
  }
  assert.equal(f.bodies.length,0);await act(async()=>f.store.set({spaceInfo:info}));assert.match(f.text(),/编辑 v4/)
  assert.ok(f.bodies.every(b=>b.action==='list'))
})

test('quick: busy mode prevents changes and stale selection errors never switch the chat',async t=>{
  const f=fixture(t);f.data.session={roleId:'old',role:{...effective,id:'old',version:3,prompt:'旧版指令'}};f.data.busy=true
  await f.picker();assert.match(f.text(),/正在回复/);assert.ok(f.button('查看并切换').props.disabled)
  f.data.busy=false;await f.click('刷新');await f.click('查看并切换')
  assert.match(f.text(),/编辑 v3 → 编辑 v4/);assert.match(f.text(),/旧版指令/);assert.match(f.text(),/新版指令/)
  f.handlers.select=()=>({ok:false,error:'still busy'});await f.click('确认切换');assert.match(f.text(),/still busy/)
  await f.click('取消切换');assert.match(f.text(),/编辑 v3/)
})

test('withdrawn roles do not expose snapshots and changing conversations drops the previous page',async t=>{
  const f=fixture(t);f.data.roles=[];f.data.withdrawn=true;await f.picker()
  assert.match(f.text(),/已撤下/);assert.ok(f.button('不使用角色'));assert.equal(f.button('查看并切换'),undefined)
  f.data.enabled=false;await f.render('quick','s2');assert.deepEqual(f.last('list'),{action:'list',sessionId:'s2'})
  assert.doesNotMatch(f.text(),/dshws-role-pill|旧版指令/);assert.ok(f.bodies.every(b=>b.action==='list'))
})

test('quick: retry after list failure and refuse a vanished role until a fresh preview',async t=>{
  const f=fixture(t);f.handlers.list=()=>({ok:false,error:'offline'});await f.picker();assert.match(f.text(),/offline/)
  f.handlers.list=()=>f.data;f.handlers.preview=()=>({ok:false,error:'missing role'})
  await f.click('刷新');await f.click('查看并切换');assert.match(f.text(),/missing role/);assert.equal(f.button('确认切换'),undefined)
  f.handlers.preview=()=>({ok:true,role:effective,revision:10});await f.click('重试');assert.ok(f.button('确认切换'));assert.equal(f.last('select'),undefined)
})

test('no session means no reads; late replies cannot restore a previous conversation',async t=>{
  const f=fixture(t);await f.render('quick','');assert.equal(f.bodies.length,0)
  let finish;f.handlers.list=b=>b.sessionId==='old'?new Promise(resolve=>{finish=resolve}):f.data
  await f.render('quick','old');await f.render('quick','current');await act(async()=>finish({...f.data,session:bound}))
  assert.match(f.text(),/角色：无角色/);assert.doesNotMatch(f.text(),/编辑 v4/);await f.click('pill');await f.click('查看并切换');assert.equal(f.last('preview').sessionId,'current')
})

test('back stack: preserve query, selected space and imported document; never post on discard',async t=>{
  const f=fixture(t,false);await f.open();await f.change({type:'search'},'@编辑')
  await f.click('角色详情');await f.change({className:'dshws-select'},'ws-b');await f.click('编辑本空间补充');await f.click('返回')
  assert.equal(f.find({className:'dshws-select'}).props.value,'ws-b');await f.click('返回');assert.equal(f.find({type:'search'}).props.value,'@编辑')
  await f.click('导入角色');const raw=JSON.stringify({format:'workspace-role/1',role})
  await f.change('rolePackage',raw);await f.click('检查并编辑副本');await f.click('返回');assert.equal(f.find({name:'rolePackage'}).props.value,raw)
  await f.click('返回');await f.click('继续编辑');assert.equal(f.find({name:'rolePackage'}).props.value,raw)
  await f.click('返回');await f.click('放弃修改');await f.click('归档角色');assert.equal(f.button('新建角色'),undefined);await f.click('返回')
  assert.ok(f.bodies.every(b=>['list','preview'].includes(b.action)))
})

test('group review confirms only candidates; deletion is confirmed explicitly with the updated revision',async t=>{
  const entries=['candidate','candidate','confirmed'].map((status,i)=>({id:'rule-'+i,status,text:'choice '+i,kind:'preference',spaceId:'',workspace:'',triggers:[],except:[]}))
  let tree,revision=5
  const writes=[]
  const api=async args=>{
    if(args.action==='list')return {roles:[role],spaces:[],revision:42}
    const plan=args.preferencePlan
    if(plan.op!=='list'){
      writes.push(plan);assert.equal(plan.revision,revision++)
      if(plan.op==='confirm')entries.forEach(e=>{if(plan.ids.includes(e.id))e.status='confirmed'})
      if(plan.op==='delete')entries.splice(0,entries.length,...entries.filter(e=>!plan.ids.includes(e.id)))
    }
    return {ok:true,revision,entries:structuredClone(entries)}
  }
  await act(async()=>{tree=create(React.createElement(RolesPanel,{React,h:React.createElement,api,lang:'zh',page:'preferences',editId:'r',notify(){},navigate(){}}))})
  t.after(()=>act(async()=>tree.unmount()))
  const toggle=id=>act(async()=>tree.root.findByProps({type:'checkbox',value:id}).props.onChange({target:{checked:true}}))
  const click=prefix=>act(async()=>{const b=tree.root.findAllByType('button').find(x=>x.children[0]?.startsWith(prefix)&&!x.props.disabled);assert.ok(b,prefix);await b.props.onClick()})
  await toggle('candidate');await click('确认所选');assert.deepEqual(writes[0],{op:'confirm',ids:['rule-0','rule-1'],revision:5})
  await toggle('rule-1');await click('删除所选');assert.equal(writes.length,1);await click('确认删除')
  assert.deepEqual(writes[1],{op:'delete',ids:['rule-1'],revision:6});assert.equal(entries.length,2)
})

test('Chrome mock slot host: picker leaves composer, notes use all available width, back restores chat',
  {skip:!process.env.DSH_TEST_BROWSER},async t=>{
    const {chromium}=require(process.env.DSH_TEST_BROWSER)
    const browser=await chromium.launch({executablePath:process.env.DSH_TEST_CHROME||undefined})
    t.after(()=>browser.close())
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1600,height:940}})
    const errors=[],calls=[],buttonSizes=[],resourceReads=[]
    page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message))
    const assets={'/react.js':'vendor/hall-react/react.production.min.js','/dom.js':'vendor/hall-react/react-dom.production.min.js',
      '/client.js':'lib/client.js','/dsh-isolated-workspaces/hall/theme.css':'lib/hall/theme.css'}
    await page.route('**/*',r=>{
      const req=r.request(),{origin,pathname}=new URL(req.url())
      if(origin!=='http://roles.test')return r.abort()
      if(pathname.endsWith('/role-catalog'))resourceReads.push(pathname)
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
        return r.fulfill({json:args.action==='preview'?{ok:true,role:effective,revision:9}:
          {ok:true,enabled:true,spaceId:'ws-a',roles:[{...role,spaceIds:['ws-a'],overrides:{'ws-a':{prompt:'甲附加'}}}],spaces:[{id:'ws-a',name:'甲',enabled:true}],session:null,revision:9}})
      }
      return r.fulfill({json:{ok:true,mode:'space',...info,source:'space',models:[]}})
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
    const detail=page.locator('[data-role-detail]')
    assert.match(await detail.innerText(),/甲附加/);assert.doesNotMatch(await detail.innerText(),/乙附加/)
    assert.equal(await detail.locator('[name=modelPreference],[name=requiredGroups],[name=presetId],[name=routes]').count(),0)
    if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:process.env.DSH_TEST_SHOTS+'/session-role-page.png'})
    await click('取消切换');await click('返回对话');await page.locator('.dshws-role-pill').waitFor()
    assert.equal(await page.locator('[data-role-detail]').count(),0)
    await page.locator('.dshws-role-pill').click();await click('编辑本空间补充');await checkPage()
    assert.equal(await page.locator('.dshws-nav-item:visible').count(),0)
    await page.setViewportSize({width:375,height:800})
    assert.equal(await page.locator('.dshws-root').evaluate(e=>e.scrollWidth<=e.clientWidth+1),true)
    await page.locator('[name=prompt]').fill('草稿');await page.keyboard.press('Escape');await click('继续编辑')
    assert.equal(await page.locator('[name=prompt]').inputValue(),'草稿')
    await click('返回');await click('放弃修改');await page.getByRole('button',{name:'编辑本空间补充'}).waitFor()
    assert.ok(calls.some(b=>b.action==='preview'&&b.spaceId==='ws-a'&&b.sessionId==='s1'))
    assert.ok(calls.every(b=>['list','preview'].includes(b.action)));assert.deepEqual(errors,[]);assert.deepEqual(resourceReads,[])
    assert.ok(buttonSizes.every(size=>size>=16),`Expected >=16px role buttons; got ${buttonSizes}`)
  })
