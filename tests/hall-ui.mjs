// Offline. Only the Playwright branch needs DSH_TEST_BROWSER and optional DSH_TEST_CHROME.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {runInNewContext} from 'node:vm'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import test from 'node:test'
import {createRoles} from '../lib/roles.js'
import {dispatchRoleTool} from '../lib/hall/role-tools.js'
import RolesPanel from '../lib/hall/roles.client.js'
import React from 'react'
import {act,create} from 'react-test-renderer'
const require=createRequire(import.meta.url)
const base=fileURLToPath(new URL('..',import.meta.url))
const catalog={ok:true,source:'live',defaults:{modelPreference:'demo/m',reasoningEffort:'high',presetId:'minimal'},
  models:[{id:'demo/m',name:'Demo',reasoningEfforts:['low','high']},{id:'demo/n',name:'Backup'}],
  presets:[{id:'minimal',name:'Minimal'}],skills:[{id:'audit',name:'校验'}],groups:[{id:'builtin:core'}],tools:[{id:'read'}],flows:[{id:'sort'}]}
function fixture(t,beforeDelete) {
  // Never let a concurrent packaging/copy test include live role files.
  const mainHome=fs.mkdtempSync(path.join(os.tmpdir(),'hall-ui-'))
  const spaces=['ws-aaaa1111','ws-bbbb2222','ws-cccc3333'].map((id,i)=>({id,name:['项目调研','审核空间','简洁空间'][i],experienceMode:i===2?'classic':'studio',primaryDir:mainHome,models:{allowed:['demo/m']},allowedGroups:[],allowedSkills:[],runtime:{state:i?'stopped':'running'}}))
  const roles=createRoles({mainHome,registry:{list:()=>spaces,get:id=>spaces.find(s=>s.id===id)}})
  t.after(async()=>{
    try {await beforeDelete?.()} finally {
      try {await roles.dispose?.()} finally {fs.rmSync(mainHome,{recursive:true,force:true,maxRetries:5,retryDelay:80})}
    }
  })
  return {api:roles.dispatch,spaces,tool:(action,args)=>dispatchRoleTool({roles,action,args,caller:{source:'ai'}})}
}
async function panel(t) {
  let view,factory
  const {api,spaces,tool}=fixture(t,()=>act(async()=>view?.unmount()))
  const source=fs.readFileSync(path.join(base,'lib/client.js'),'utf8'),navigation=[]
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/,'return { store, RoleResources, portableRole, RoleEditor, RolePreview,'),{
    window:{__ModuleLoader__:{load:m=>{factory=m.factory}}},console,clearTimeout,setTimeout:(...args)=>setTimeout(...args).unref(),
    async fetch(url,init){
      if(url.endsWith('/hall/role-catalog'))return Response.json(catalog)
      assert.equal(url,'/dsh-isolated-workspaces/roles')
      return Response.json(await api(JSON.parse(init.body)))
    }})
  const {store,RoleResources,portableRole,RoleEditor,RolePreview}=factory(require)
  const mount=(page,props={})=>act(async()=>{
    view?.unmount();store.set({lang:props.lang||'zh',mode:'main'})
    view=create(React.createElement(RolesPanel,{React,h:React.createElement,api,notify(){},navigate:key=>navigation.push(key),page,
      RoleResources,portableRole,RoleEditor,RolePreview,resourceCatalog:catalog,...props}))
  })
  const click=(label,index=0)=>act(async()=>{
    const item=view.root.findAllByType('button').filter(b=>b.children.includes(label))[index]
    assert.ok(item,'Missing '+label+' in '+JSON.stringify(view.toJSON()).slice(0,500));assert.ok(!item.props.disabled,label)
    await item.props.onClick()
  })
  const change=(name,value)=>act(async()=>{
    const el=view.root.findByProps(typeof name==='string'?{name}:name)
    await el.props.onChange({target:{value,checked:value}})
  })
  return {api,spaces,tool,mount,click,change,navigation,get:name=>view.root.findByProps(typeof name==='string'?{name}:name).props,text:()=>JSON.stringify(view.toJSON())}
}
test('wizard: create from a name alone, inherit offline, or choose a profession and live defaults',async t=>{
  const {api,mount,click,change,get,text}=await panel(t)
  await mount('create',{resourceCatalog:{source:'offline',models:[]}})
  await change('name','核校员');await click('快速创建')
  const a=(await api()).roles[0]
  assert.match(a.description,/核校员/);assert.equal(a.modelPreference,'');assert.equal(a.presetId,'')
  await mount('create');assert.match(text(),/主界面实时配置/)
  await change('source','t:analyst');assert.equal(get('name').value,'调研员')
  await click('带入主界面默认值');await click('快速创建')
  const b=(await api()).roles[1]
  assert.equal(b.name,'调研员');assert.match(b.method,/独立来源/);assert.deepEqual(b.spaceIds,[])
  for(const [key,value] of Object.entries(catalog.defaults))assert.equal(b[key],value)
})
test('wizard: source switches preserve edits, picked dependencies and routes, never copy assignments',async t=>{
  const {api,spaces,mount,click,change,get,navigation}=await panel(t)
  const {roleId}=await api({action:'create',role:{name:'原始角色',prompt:'保留此指令',spaceIds:[spaces[0].id],modelPreference:'demo/n'}})
  await mount('create');await change('name','独立角色');await change('source','t:editor');await click('分步填写')
  await click('带入主界面默认值');await click('2. 行为与指令');await change('method','本地更改')
  await click('3. 模型与路由');await click('添加备用路由');await change('routes:0:from','demo/m');await change('routes:0:to','demo/n')
  await click('4. 预设与依赖');for(const key of ['requiredGroups','skills','tools','flows'])await change(key+':pick',true)
  await click('1. 身份');await click('上一步');await change('source','r:'+roleId)
  assert.equal(get('name').value,'独立角色');await click('管理角色');assert.deepEqual(navigation,[]);await click('取消')
  await click('快速创建');const copy=(await api()).roles[1]
  assert.deepEqual(copy.spaceIds,[]);assert.equal(copy.name,'独立角色');assert.equal(copy.prompt,'保留此指令');assert.equal(copy.method,'本地更改')
  assert.equal(copy.modelPreference,'demo/m');assert.deepEqual(copy.routes,[{from:'demo/m',to:'demo/n'}])
  assert.deepEqual(copy.skills,['audit']);assert.deepEqual(copy.requiredGroups,['builtin:core']);assert.deepEqual(copy.tools,['read']);assert.deepEqual(copy.flows,['sort'])
  await click('返回大厅');assert.deepEqual(navigation,['home'])
})
test('wizard: inherited defaults clear only model, reasoning and preset; a reviewed import is still required',async t=>{
  const {api,mount,click,change,get,text}=await panel(t)
  await mount('create');await click('导入角色包');assert.doesNotMatch(text(),/快速创建/)
  await change('rolePackage',JSON.stringify({format:'workspace-role/1',role:{name:'编辑',prompt:'审稿',skills:['unlisted'],modelPreference:'legacy/model'}}))
  await click('检查并编辑副本');await click('带入主界面默认值');await click('跟随空间默认')
  await click('3. 模型与路由');assert.equal(get('modelPreference').value,'');assert.equal(get('reasoningEffort').value,'')
  await click('4. 预设与依赖');assert.equal(get('presetId').value,'');assert.equal(get({name:'skills:pick',value:'unlisted'}).checked,true)
  await click('6. 空间与默认');await click('核对依赖');assert.equal((await api()).roles.length,0)
  await click('创建角色');const [role]=(await api()).roles;assert.deepEqual(role.skills,['unlisted']);assert.equal(role.prompt,'审稿')
})
test('assignment: preview and override replace the entire list, keep search and unsaved selections, and confirm withdrawal inline',async t=>{
  const {api,spaces,mount,click,change,get,text}=await panel(t)
  const id=spaces[0].id,other={type:'checkbox',value:spaces[1].id}
  await api({action:'create',role:{name:'甲',spaceIds:[id]}});await api({action:'create',role:{name:'乙'}})
  await mount('assign');await change('search','甲');await change(other,true)
  await click('预览生效配置');assert.doesNotMatch(text(),/查找角色|保存分配|管理角色|dialog/);assert.match(text(),/返回分配/)
  await click('返回分配');assert.equal(get('search').value,'甲');assert.equal(get(other).checked,true)
  await click('编辑本空间配置');assert.doesNotMatch(text(),/查找角色|保存分配|管理角色|dialog/)
  await change('prompt','仅本空间');await click('保存本空间配置')
  assert.equal((await api()).roles[0].overrides[id].prompt,'仅本空间');assert.equal(get('search').value,'甲');assert.equal(get(other).checked,true)
  await change('search','');await click('乙');await click('取消');assert.equal(get(other).checked,true)
  await change({type:'checkbox',value:id},false);await click('保存分配');await click('取消');assert.equal((await api()).roles[0].overrides[id].prompt,'仅本空间')
  await click('保存分配');await click('确认撤下');assert.deepEqual((await api()).roles[0].spaceIds,[spaces[1].id])
})
test('wizard: draft deletion stays inline and leaves the quick-create form intact',async t=>{
  const {api,tool,mount,click,change,get}=await panel(t)
  await tool('save-draft',{rolePlan:{role:{name:'旧草稿'}}});await mount('create');await change('name','新记录')
  await click('删除草稿');await click('取消');assert.equal((await api()).drafts.length,1)
  await click('删除草稿');await click('确认删除');assert.equal((await api()).drafts.length,0);assert.equal(get('name').value,'新记录')
})
test('real roles: wizard resumes an AI draft, saves model + default and reports partial assignments without enabling classic', async t=>{
  const {api,spaces,tool,mount,click,change,text}=await panel(t)
  await tool('save-draft',{rolePlan:{role:{name:'调研员',description:'核对依据',expertise:'原始出处'}}})
  await mount('create');await click('继续编辑');await click('2. 行为与指令')
  await change('method','交叉验证');await click('生成指令草稿');assert.match(text(),/工作方法：交叉验证/)
  await click('3. 模型与路由');await change('modelPreference','demo/m');await change('routes','not-valid')
  await click('6. 空间与默认');await click('创建角色');assert.match(text(),/填写路由/)
  await click('3. 模型与路由');await change('routes','demo/m -> demo/n');await click('6. 空间与默认')
  await change({type:'checkbox',value:spaces[0].id},true);await change({type:'checkbox',value:'default-'+spaces[0].id},true)
  await change({type:'checkbox',value:spaces[2].id},true);await click('创建角色');assert.match(text(),/简洁空间未启用角色/)
  const d=await api(),r=d.roles[0]
  assert.deepEqual(r.spaceIds,[spaces[0].id]);assert.equal(d.drafts.length,0);assert.equal(d.spaces[0].defaultRoleId,r.id)
  assert.deepEqual(r.routes,[{from:'demo/m',to:'demo/n'}]);assert.equal(r.expertise,'原始出处');assert.equal(r.method,'交叉验证');assert.equal(d.spaces[2].enabled,false)
})
test('real roles: quick creation, assignment, roster order, cross-space delegation rules and leader',async t=>{
  const {api,spaces,mount,click,change,text}=await panel(t)
  await mount('create')
  for (const name of ['写作','校对']) {
    await change('name',name);await change('description',name+'职责');await click('快速创建')
    assert.match(text(),/已创建角色/)
  }
  await mount('assign');await click('选中所有允许角色的空间');await click('保存分配')
  await click('校对');await change({type:'checkbox',value:spaces[0].id},true);await click('保存分配')
  const d=await api(),[a,b]=d.roles
  assert.deepEqual(a.spaceIds,spaces.slice(0,2).map(s=>s.id));assert.deepEqual(b.spaceIds,[spaces[0].id])
  await mount('teams');await click('下移');await change('defaultRoleId',b.id);await click('保存名单和默认角色')
  const updated=(await api()).spaces[0];assert.deepEqual(updated.roleOrder,[b.id,a.id]);assert.equal(updated.defaultRoleId,b.id)
  await click('跨空间团队模板');await change('teamName','编辑组');await change('mode','sequential')
  await click('添加成员');await click('添加成员');await click('带入角色职责');assert.match(text(),/校对职责/);await change('role-m1',b.id);await change('space-m2',spaces[1].id)
  await change('duty-m1','核对');await change({type:'checkbox',value:'m2'},true);await change('handoff','交稿');await change('summary','汇总')
  await click('保存团队模板');const team=(await api()).teams[0];assert.equal(team.name,'编辑组');assert.equal(team.mode,'sequential')
  assert.equal(team.members[1].spaceId,spaces[1].id);assert.deepEqual(team.members[0].delegateTo,['m2']);assert.equal(team.leader,'m1');assert.equal(team.summary,'汇总')
  await click('删除团队模板');await click('取消');assert.equal((await api()).teams.length,1)
  await click('删除团队模板');await click('确认删除');assert.equal((await api()).teams.length,0)
})

test('standalone factory with real ReactDOM: cold hall, modes, main lifecycle, independent sidebar, role editor, manual updates', {skip:!process.env.DSH_TEST_BROWSER},async t=>{
  let browser,ctx
  const {api,spaces}=fixture(t,async()=>{
    try {await ctx?.unrouteAll({behavior:'wait'});await ctx?.close()} finally {await browser?.close()}
  }), {chromium}=require(process.env.DSH_TEST_BROWSER)
  browser=await chromium.launch({executablePath:process.env.DSH_TEST_CHROME || undefined,headless:true})
  ctx=await browser.newContext({locale:'zh-CN',viewport:{width:1280,height:800},colorScheme:'dark'})
  const page=await ctx.newPage(),errors=[],requests=[]
  page.setDefaultTimeout(15000)
  page.on('pageerror',e=>errors.push(e.message));page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())})
  const scripts=Object.fromEntries(['react','react-dom'].map(id=>['/'+id+'.js',path.join(path.dirname(require.resolve(id+'/package.json')),'umd',id+'.development.js')]))
  const prefix='/dsh-isolated-workspaces'
  scripts[prefix+'/studio/teams.mjs']=path.join(base,'lib','studio','teams.client.js')
  for(const [url,file] of Object.entries({'/shell.css':'hall/shell.css','/client.js':'client.js',[prefix+'/hall/theme.css']:'hall/theme.css',[prefix+'/hall/roles.mjs']:'hall/roles.client.js',[prefix+'/hall/updates.mjs']:'hall/updates.client.js'}))scripts[url]=path.join(base,'lib',file)
  await ctx.route('**/*',async r=>{
    const u=new URL(r.request().url());if(u.origin!=='http://hall.test')return r.abort()
    const key=u.pathname
    if(key==='/')return r.fulfill({contentType:'text/html; charset=UTF-8',body:`<!doctype html><html lang="zh"><link rel="stylesheet" href="/shell.css"><div id="root"></div><script src="/react.js"></script><script src="/react-dom.js"></script><script>
      window.__DSH_INDEPENDENT_HALL__=true;window.__ModuleLoader__={load(m){window.dispose=m.factory(k=>({'react':React,'react-dom':ReactDOM})[k]).mountHall(document.getElementById('root'))}};
      window.events=[];let state='stopped';window.dshHallShell={kind:'hall',async main(action){events.push(action);if(action!=='status')state=action==='stop'?'stopped':'running';return {ok:true,state}},async openSpace(id){events.push(id)}};
    </script><script src="/client.js"></script></html>`})
    if(scripts[key])return r.fulfill({path:scripts[key],contentType:key.endsWith('.css')?'text/css':'text/javascript; charset=utf-8'})
    const body=r.request().postDataJSON()||{};requests.push([key,body])
    if(key===prefix+'/hall/role-catalog'){assert.equal(r.request().method(),'GET');return r.fulfill({json:catalog})}
    if(key===prefix+'/roles')return r.fulfill({json:await api(body)})
    if(key===prefix+'/team-board')return r.fulfill({json:{ok:true,tasks:[],aliases:[],settings:{global:{},perSpace:{}}}})
    if(key===prefix+'/studio/teams')return r.fulfill({json:body.action==='list'?{runs:[],spaces:[{id:spaces[0].id,name:spaces[0].name,enabled:true,state:'running'}]}:{roles:(await api()).roles,models:[]}})
    if(key===prefix+'/spaces')return r.fulfill({json:{ok:true,spaces}})
    if(key===prefix+'/events')return r.fulfill({json:{ok:true,events:[{title:'审核空间申请新增工具组'}],history:[]}})
    if(key===prefix+'/hall/updates')return r.fulfill({json:{ok:true,local:'test',kind:'protected'}})
    return r.fulfill({json:{ok:true}})
  })
  await page.goto('http://hall.test')
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const input=(key,value)=>page.locator(`[name="${key}"]`).fill(value)
  async function shot(name) {
    await page.evaluate(async()=>{await Promise.allSettled(document.getAnimations().map(a=>a.finished))})
    const dimensions=await page.locator('.dshws-root').last().evaluate(el=>[el.scrollWidth,el.clientWidth])
    assert.ok(dimensions[0]<=dimensions[1]+1,`${name}: ${dimensions}`)
    if(process.env.DSH_TEST_SHOTS){const dir=path.resolve(process.env.DSH_TEST_SHOTS);fs.mkdirSync(dir,{recursive:true});await page.screenshot({path:path.join(dir,'hall-ui-'+name+'.png'),animations:'disabled'})}
  }
  await page.locator('.dshws-launch button').nth(3).waitFor()
  assert.equal(await page.locator('.dshws-card').count(),12);assert.deepEqual(await page.evaluate(()=>events),['status'])
  await shot('home');await page.locator('.dshws-launch button').first().click();await click('只退出主界面');await click('确认退出主界面')
  await page.locator('.dshws-launch button').nth(1).click();assert.deepEqual(await page.evaluate(()=>events),['status','start','stop',spaces[0].id])
  await page.evaluate(id=>window.dispatchEvent(new CustomEvent('dsh-hall-navigate',{detail:{spaceId:id,sidebar:true}})),spaces[0].id)
  await page.locator('aside .dshws-launch-side').waitFor();await click('收起侧栏')
  await page.emulateMedia({colorScheme:'light'})
  await page.setViewportSize({width:375,height:720});await shot('narrow')
  await page.locator('[data-hall-role=create]').click();await input('name','校稿员');await input('description','核查引用');await click('带入主界面默认值');await shot('wizard')
  await click('分步填写');await click('3. 模型与路由');assert.equal(await page.locator('[name=modelPreference]').inputValue(),'demo/m');await shot('models')
  await click('4. 预设与依赖');await page.locator('[name="skills:pick"]').check();await shot('deps');await click('1. 身份');await click('上一步')
  await click('快速创建');await page.getByText('已创建角色',{exact:true}).first().waitFor()
  assert.deepEqual((await api()).roles[0].skills,['audit'])
  await page.setViewportSize({width:768,height:780});await click('管理角色');await click('编辑角色本体');await shot('editor')
  await click('返回');await page.getByText('更多操作').click();await click('复制角色');await page.getByText('校稿员 副本 v1').waitFor()
  await page.getByText('更多操作').first().click();await page.getByText('更多操作').last().click();await click('归档角色');await click('确认归档')
  await page.getByText('已归档 (1)').click();await click('恢复角色');await page.getByText('校稿员 副本 v1').waitFor()
  await page.setViewportSize({width:1280,height:800});await shot('roles-light')
  await page.emulateMedia({colorScheme:'dark'});await shot('roles-dark')
  await page.getByRole('button',{name:'偏好与经验',exact:true}).first().click()
  await click('新增条目');await input('text','审稿先区分事实订正和表达偏好，同一处修改不重复计数。')
  await input('triggers','审稿\n对稿');await input('except','仅校正错字');await shot('preference')
  await click('保存并确认');await click('精确匹配预览');await input('preview-terms','对稿');await click('查看匹配结果')
  await page.getByText(/偏好：审稿先区分/).waitFor();await shot('preference-result')
  await click('返回大厅');await page.locator('[data-hall-role=teams]').scrollIntoViewIfNeeded();await shot('four-cards')
  const current=await api(),roleId=current.roles[0].id
  const assigned=await api({action:'assign',roleId,spaceIds:[spaces[0].id],revision:current.revision})
  await page.locator('[data-hall-role=assign]').click();await input('search','校稿');await shot('assign')
  await click('预览生效配置');await page.getByRole('button',{name:'返回分配'}).waitFor()
  assert.equal(await page.locator('[role=dialog],dialog,[name=search]').count(),0);await shot('assign-preview');await click('返回分配')
  await click('编辑本空间配置');await input('prompt','仅用于返回保护测试');await shot('assign-edit')
  assert.equal(await page.locator('[role=dialog],dialog,[name=search]').count(),0);await click('返回');await click('放弃修改')
  assert.equal(await page.locator('[name=search]').inputValue(),'校稿');await click('返回大厅')
  await api({action:'save-team',revision:assigned.revision,team:{name:'核对组',leader:'member',mode:'parallel',members:[{id:'member',spaceId:spaces[0].id,roleId,duty:'核对数据'}]}})
  await page.locator('[data-hall-role=teams]').click();await click('跨空间团队模板');await click('用已保存模板分工')
  await click('填入任务草稿');assert.equal(await page.getByLabel(/任务说明/).inputValue(),'核对数据')
  await click('按模板分工');await click('载入团队模板');await click('确认载入');await page.getByText('已载入草案，请核对材料和步骤。').waitFor()
  assert.equal(await page.getByLabel(/本步说明/).inputValue(),'核对数据')
  assert.deepEqual(requests.filter(([p])=>p.endsWith('studio/teams')).map(x=>x[1].action),['list','catalog'])
  await click('返回团队看板');await click('← 返回大厅');await click('检查更新');await page.getByText('本地保护').waitFor()
  assert.deepEqual(requests.filter(([p])=>p.endsWith('updates')).map(x=>x[1]),[{action:'status'}])
  assert.deepEqual(errors,[]);await page.evaluate(()=>window.dispose())
})
