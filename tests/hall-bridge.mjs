import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startHall } from '../lib/hall/standalone.js'
import { controlMain, mainLink, discovery } from '../lib/hall/link.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveDshInstall } from '../lib/paths.js'

const prefix='/dsh-isolated-workspaces'
async function fixture(t) {
  const mainHome = fs.mkdtempSync(path.join(os.tmpdir(),'dsh-hall-'))
  const history=[], token=randomBytes(24).toString('hex'), spaceId='ws-a'
  let state='stopped',registry,hostManager,closed
  const connect=async opts=>{
    registry=opts.registry
    hostManager=new SpaceHostManager({registry})
    for (const [id,name] of [['ws-a','资料整理'],['ws-b','写作与校订']]) {
      const primaryDir=path.join(mainHome,id);fs.mkdirSync(primaryDir)
      registry.create({id,name,primaryDir,experienceMode:id===spaceId?'classic':'studio',ledger:{autoInit:false}})
    }
    return {hostManager,close:({all})=>{closed=all},setMainProxyUrl:()=>{}}
  }
  const hall=await startHall({mainHome,...resolveDshInstall(),onMain:async(action,opts)=>{
    history.push([action,opts]); if(action!=='status') state=action==='stop'?'stopped':'running'
    return {ok:true,state,pid:state==='running'?4321:null,extra:'never-expose'}
  }},connect)
  t.after(async()=>{await hall.close({all:true});assert.equal(closed,true);safeRemoveDir(mainHome)})
  const {origin}=hall
  const exchange=(url,from=origin)=>fetch(origin+'/session',{method:'POST',headers:{origin:from,'content-type':'application/json'},body:JSON.stringify({ticket:new URL(url).hash.slice(1)})})
  const saved={}
  for (const [k,v] of Object.entries({...hall.mainEnv,DSH_HALL_TOKEN:token})) {saved[k]=process.env[k];process.env[k]=v}
  t.after(()=>{for(const [k,v] of Object.entries(saved)) if(v===undefined)delete process.env[k];else process.env[k]=v})
  const policy={spaceId,mainHome,getSpaceRecord:()=>registry.get(spaceId)}
  return {policy,hall,history,token,registry,hostManager,exchange,origin,mainHome}
}

test('cold hall without main: one-time ticket, origin, offline API, no repair or untrusted bridge',async t=>{
  const {origin,history,hall,exchange,mainHome}=await fixture(t)
  assert.deepEqual(JSON.parse(fs.readFileSync(discovery(mainHome))),{origin})
  const root=origin+prefix
  assert.equal((await fetch(root+'/spaces')).status,401)
  assert.equal((await fetch(root+'/hall/roles.mjs')).status,200)
  assert.equal((await fetch(root+'/hall/owner.js')).status,401)
  assert.equal((await exchange(hall.url,'http://localhost')).status,403)
  const {session}=await (await exchange(hall.url)).json();assert.ok(session)
  assert.equal((await exchange(hall.url)).status,401)
  const headers={'x-hall-session':session,'content-type':'application/json',origin}
  for(const key of ['health','spaces','catalog','events']) {
    const res=await fetch(root+'/'+key,{headers}), data=await res.json()
    assert.equal(res.status,200,key+': '+data.error);assert.equal(data.ok,true)
    if(key==='health')assert.deepEqual(data.failures,[])
  }
  const post=(key,args)=>fetch(root+key,{headers,method:'POST',body:JSON.stringify(args)})
  assert.equal((await fetch(root+'/hall/settings')).status,401)
  const read=async()=> (await fetch(root+'/hall/settings',{headers})).json()
  const initial=await read(); assert.equal(initial.startup,'hall'); assert.equal(initial.revision,0)
  const choice={startup:'main',revision:0}
  assert.equal((await post('/hall/settings',choice)).status,200)
  assert.equal((await post('/hall/settings',choice)).status,409)
  assert.equal((await read()).startup,'main')
  assert.equal((await post('/hall/settings',{startup:'hall',revision:1,spaceId:'ws-a'})).status,400)
  assert.equal((await post('/doctor/run',{autoFix:true})).status,400)
  assert.equal((await post('/hall/doctor',{action:'list_reports'})).status,200)
  assert.equal((await post('/roles',{action:'create',rolePlan:{role:{name:'校对',description:'校对数字'}}})).status,200)
  const list=await (await post('/roles',{action:'list'})).json()
  assert.equal(list.roles[0].name,'校对')
  const link=mainLink()
  assert.equal((await link({kind:'teams',args:{action:'list'},source:'ai',sessionId:'test'})).spaces.length,2)
  assert.deepEqual(history,[])
})

test('only a live non-minimal workspace can control main; replay and stale credentials rejected',async t=>{
  const {origin,history,hall,policy,token,hostManager,registry}=await fixture(t)
  await assert.rejects(controlMain(policy,'stop'))
  const inst={spaceId:policy.spaceId,state:'running',mcpProxyToken:token}
  hostManager.instances.set(policy.spaceId,inst)
  const original=globalThis.fetch;let copy
  t.mock.method(globalThis,'fetch',(url,init)=>{copy=init;return original(url,init)})
  assert.equal((await controlMain(policy,'start')).state,'running')
  assert.ok(!copy.body.includes(token))
  assert.equal((await original(origin+'/__main',copy)).status,403)
  assert.equal((await controlMain(policy,'restart')).extra,undefined)
  assert.equal((await controlMain(policy,'stop')).state,'stopped')
  assert.deepEqual(history.map(x=>x[0]),['start','restart','stop'])
  assert.ok(history.every(x=>x[1].background && !x[1].show))
  inst.safeMode=true;await assert.rejects(controlMain(policy,'start'));inst.safeMode=false
  process.env.DSH_HALL_TOKEN='stale';await assert.rejects(controlMain(policy,'start'))
  registry.update(policy.spaceId,{isolationMode:'isolated',isolationOptions:{controlPlaneScope:'minimal'}})
  assert.throws(()=>controlMain(policy,'stop'))
  assert.equal(history.length,3);assert.equal((await hall.list()).find(x=>x.id===policy.spaceId).allowMainControl,false)
})

test('independent React entry, launcher, twelve cards, wizard, updates, no unsolicited main launch', {skip:!process.env.DSH_TEST_BROWSER}, async t=>{
  const {hall,origin}=await fixture(t)
  const {chromium}=createRequire(import.meta.url)(process.env.DSH_TEST_BROWSER)
  const browser=await chromium.launch({executablePath:process.env.DSH_TEST_CHROME || undefined})
  try {
    const ctx=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:1000}})
    await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
    await ctx.addInitScript(()=>{
      window.hallHistory=[]
      window.dshHallShell={kind:'hall',ready(){window.hallReady=true},main(action){window.hallHistory.push(action);return {ok:true,state:'stopped'}}}
    })
    const page=await ctx.newPage(),errors=[];page.setDefaultTimeout(9000)
    page.on('pageerror',e=>errors.push(e.message))
    page.on('response',r=>{if(r.status()>=400)errors.push([new URL(r.url()).pathname,r.status()])})
    const shot=async name=>{if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:path.join(process.env.DSH_TEST_SHOTS,name+'.png'),animations:'disabled'})}
    try {
      await page.goto(hall.url)
      await page.waitForFunction(()=>window.hallReady && document.querySelectorAll('.dshws-launch button').length===3)
      assert.equal(page.url(),origin+'/')
      assert.equal(await page.locator('.dshws-card').count(),12)
      assert.equal(await page.locator('[data-hall-role]').count(),4)
      assert.equal(await page.locator('.dshws-topbar').getByText(/审批/).count(),0)
      assert.equal(await page.locator('.dshws-card').filter({hasText:/变更审批/}).count(),1)
      await page.setViewportSize({width:1440,height:1150})
      await shot('independent-light');await page.emulateMedia({colorScheme:'dark'})
      await page.waitForFunction(()=>getComputedStyle(document.querySelector('.dshws-card')).backgroundColor==='rgb(25, 28, 36)')
      await shot('independent-dark')
      await page.locator('[data-hall-settings]').click()
      await page.getByRole('button',{name:'刷新诊断'}).waitFor()
      await page.waitForFunction(()=>document.querySelector('input[value=main]') || document.body.innerText.includes('下次'))
      await shot('settings-dark');await page.emulateMedia({colorScheme:'light'})
      await page.waitForFunction(()=>matchMedia('(prefers-color-scheme: light)').matches)
      await shot('settings-light')
      await page.getByRole('button',{name:'返回大厅'}).first().click()
      await page.locator('[data-hall-role=create]').click();await page.getByRole('button',{name:'快速创建'}).waitFor()
      await shot('independent-create')
      await page.getByRole('button',{name:'返回大厅'}).first().click()
      await page.getByRole('button',{name:'检查更新'}).click()
      await page.waitForFunction(()=>document.querySelector('.dshws-next')?.innerText.includes('npm'))
      assert.ok((await page.evaluate(()=>window.hallHistory)).every(x=>x==='status'))
      assert.deepEqual(errors,[])
    } catch(e){await shot('independent-error');console.error(errors);throw e}
  } finally { await browser.close() }
})

test('English / Chinese round trip on a live independent hall with user names', {skip:!process.env.DSH_TEST_BROWSER}, async t=>{
  const {hall,origin}=await fixture(t)
  const {chromium}=createRequire(import.meta.url)(process.env.DSH_TEST_BROWSER)
  const browser=await chromium.launch({executablePath:process.env.DSH_TEST_CHROME||undefined});t.after(()=>browser.close())
  const ctx=await browser.newContext({locale:'en-US',viewport:{width:1520,height:1100}})
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  const page=await ctx.newPage();page.setDefaultTimeout(10000)
  const shot=async name=>{if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:path.join(process.env.DSH_TEST_SHOTS,name+'-en.png'),animations:'disabled'})}
  await page.goto(hall.url)
  const toggle=page.locator('[data-ws-language]')
  await toggle.waitFor();assert.equal(await toggle.getAttribute('data-ws-language'),'en')
  await toggle.click();await page.getByText('创建工作空间',{exact:true}).first().waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'),'zh-CN')
  await toggle.click();await page.getByText('Create Workspace',{exact:true}).first().waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'),'en')
  assert.equal(await page.evaluate(()=>localStorage.getItem('dsh-workspaces/lang')),'en')
  const cards=page.locator('.dshws-card');assert.equal(await cards.count(),12)
  assert.doesNotMatch((await cards.allInnerTexts()).join(' '),/\p{Script=Han}/u)
  await shot('hall');await page.locator('[data-hall-role=create]').click()
  await page.locator('[name=source]').selectOption('t:editor')
  assert.equal(await page.locator('[name=name]').inputValue(),'Editor')
  await page.locator('[name=name]').fill('保留中文名称')
  await page.getByRole('button',{name:'Use steps',exact:true}).click()
  assert.equal(await page.locator('[name=name]').inputValue(),'保留中文名称')
  await page.getByRole('button',{name:'3. Models',exact:true}).click()
  await page.locator('select[name=modelPreference]').waitFor()
  assert.doesNotMatch(await page.locator('.dshws-role-page').first().innerText(),/\p{Script=Han}/u)
  await shot('role-steps')
})

test('role pages: local profile → defaults → editable selections → saved role and override, no dialogs', {skip:!process.env.DSH_TEST_BROWSER}, async t=>{
  const {hall,origin,mainHome,registry,history}=await fixture(t)
  const dir=path.join(mainHome,'profiles','desktop');fs.mkdirSync(dir,{recursive:true})
  const models=[{id:'writer',name:'写作',reasoningEfforts:['low','high']},{id:'reader',name:'校订'}]
  fs.writeFileSync(path.join(dir,'cordis.patch.yml'),JSON.stringify([
    {id:'agent-default-model',config:{provider:'sample',model:'writer',reasoningEffort:'high'}},
    {id:'agent-preset-registry',config:{selectedDefault:'standard'}},
    {id:'llm-pi-ai',config:{providers:{sample:{models,headers:{example:'NOT_FOR_EXPORT'}}}}}
  ]))
  registry.update('ws-b',{models:{allowed:['sample/reader','sample/writer'],defaultModel:'sample/reader',defaultParams:{reasoningEffort:'low'}},allowedSkills:['proofreading','writing'],allowedGroups:['builtin:core']})
  const {chromium}=createRequire(import.meta.url)(process.env.DSH_TEST_BROWSER)
  const browser=await chromium.launch({executablePath:process.env.DSH_TEST_CHROME || undefined})
  t.after(()=>browser.close())
  const ctx=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:1000}})
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  await ctx.addInitScript(()=>{window.dshHallShell={kind:'hall',ready(){},main(action){if(action!=='status') throw Error(action);return {ok:true,state:'stopped'}}}})
  const page=await ctx.newPage(), errors=[];page.setDefaultTimeout(8000)
  page.on('dialog',async d=>{errors.push(d.type());await d.dismiss()})
  page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(r.status()>=400)errors.push([new URL(r.url()).pathname,r.status()])})
  const button=name=>page.getByRole('button',{name,exact:true}).first()
  const field=name=>page.locator(`[name="${name}"]`).first()
  const shot=async name=>{if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:path.join(process.env.DSH_TEST_SHOTS,'role-'+name+'.png'),animations:'disabled'})}
  async function checkPage(selector='.dshws-role-page') {
    const el=page.locator(selector).first();await el.waitFor()
    assert.equal(await page.locator('dialog:visible,[role=dialog]:visible,[aria-modal=true]:visible').count(),0)
    const m=await el.evaluate(node=>{
      let fixed=false; for(let n=node;n;n=n.parentElement) if(getComputedStyle(n).position==='fixed')fixed=true
      return {fixed,width:node.clientWidth,overflow:node.scrollWidth-node.clientWidth,
        title:parseFloat(getComputedStyle(node.querySelector('h2')).fontSize),body:parseFloat(getComputedStyle(node.querySelector('button')).fontSize)}
    })
    assert.ok(!m.fixed && m.overflow<=1 && m.title>=24 && m.body>=16,JSON.stringify(m))
    return m.width
  }
  try {
    await page.goto(hall.url)
    const response=page.waitForResponse(r=>r.url().endsWith('/hall/role-catalog'))
    await page.locator('[data-hall-role=create]').click()
    const catalog=await (await response).json()
    assert.equal(catalog.source,'offline');assert.doesNotMatch(JSON.stringify(catalog),/NOT_FOR_EXPORT/)
    assert.deepEqual(catalog.defaults,{modelPreference:'sample/writer',reasoningEffort:'high',presetId:'standard'})
    await field('name').fill('长篇校订');await field('source').selectOption('t:editor')
    assert.equal(await field('name').inputValue(),'长篇校订')
    await field('resourceSource').selectOption('ws-b')
    assert.equal(await field('resourceSource:modelPreference').inputValue(),'sample/reader')
    await field('resourceSource').selectOption('');await page.locator('[data-use-main]').click()
    for(const [width,colorScheme] of [[1920,'light'],[768,'dark'],[375,'light'],[1440,'light']]) {
      await page.setViewportSize({width,height:1080});await page.emulateMedia({colorScheme})
      const used=await checkPage();console.log('Role page',width,colorScheme,used)
      if(width>=1440)assert.ok(used>=width*.72)
      await shot('create-'+width)
    }
    await button('分步填写').click();await button('3. 模型与路由').click()
    assert.equal(await field('modelPreference').inputValue(),'sample/writer');assert.equal(await field('reasoningEffort').inputValue(),'high')
    await field('reasoningEffort').selectOption('low');await button('添加备用路由').click()
    await field('routes:0:from').selectOption('sample/writer');await field('routes:0:to').selectOption('sample/reader')
    await page.emulateMedia({colorScheme:'dark'});await shot('models');await checkPage()
    await button('4. 预设与依赖').click();assert.equal(await field('presetId').inputValue(),'standard')
    await field('skills:search').fill('proof');await page.locator('[name="skills:pick"][value=proofreading]').check();await shot('dependencies')
    await button('6. 空间与默认').click();await page.locator('input[value=ws-b]').check()
    const creating=page.waitForResponse(r=>r.url().endsWith('/roles') && r.request().postDataJSON()?.action==='create')
    await button('创建角色').click();const result=await (await creating).json();assert.ok(result.ok,result.error)
    assert.deepEqual(result.role.routes,[{from:'sample/writer',to:'sample/reader'}]);assert.deepEqual(result.role.spaceIds,['ws-b'])
    await button('管理角色').click();await button('编辑角色本体').click();await checkPage('[data-role-detail]')
    assert.equal(await field('reasoningEffort').inputValue(),'low');assert.equal(await page.locator('[name="skills:pick"][value=proofreading]').isChecked(),true)
    await field('name').fill('未保存');await button('返回').click();await button('继续编辑').click();assert.equal(await field('name').inputValue(),'未保存')
    await button('返回').click();await button('放弃修改').click()
    await button('预览生效配置').click();await checkPage('[data-role-detail]');await button('返回').click()
    await page.getByText('更多操作',{exact:true}).first().click();await button('导出本体').click();await checkPage('[data-role-detail]');await button('返回').click()
    await button('导入角色').click();await checkPage('[data-role-detail]');await button('返回').click()
    await page.getByRole('button',{name:/返回大厅/}).first().click();await page.locator('[data-hall-role=assign]').click()
    await button('预览生效配置').click();await button('返回分配').waitFor();await checkPage();await button('返回分配').click()
    await button('编辑本空间配置').click();await checkPage('[data-role-detail]');await field('resourceSource').selectOption('ws-b')
    await page.locator('[data-use-space]').click();assert.equal(await field('modelPreference').inputValue(),'sample/reader')
    await button('返回').click();await button('放弃修改').click();await button('编辑本空间配置').waitFor()
    assert.deepEqual(errors,[]);assert.ok(history.every(([action])=>action==='status'))
  } catch(e){await shot('broken');console.error(errors,(await page.locator('body').innerText()).slice(0,850));throw e}
})
