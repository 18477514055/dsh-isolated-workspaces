import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startHall } from '../lib/hall/standalone.js'
import { controlMain, mainLink, discovery } from '../lib/hall/link.js'
import { installPeerClient } from '../lib/peer-control.js'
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
      registry.create({id,name,primaryDir,instancePolicy:{features:{roles:id==='ws-b'}},ledger:{autoInit:false}})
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
  assert.equal(initial.patch.ticket,undefined)
  assert.equal((await post('/hall/settings',{action:'applyDesktopPatch',ticket:'invalid',confirmed:true})).status,403)
  const choice={startup:'main',revision:0}
  assert.equal((await post('/hall/settings',choice)).status,200)
  assert.equal((await post('/hall/settings',choice)).status,409)
  assert.equal((await read()).startup,'main')
  assert.equal((await post('/hall/settings',{startup:'hall',revision:1,spaceId:'ws-a'})).status,400)
  assert.equal((await post('/doctor/run',{autoFix:true})).status,400)
  assert.equal((await post('/hall/doctor',{action:'list_reports'})).status,200)
  assert.equal((await post('/roles',{action:'create',rolePlan:{role:{name:'校对',prompt:'校对数字'}}})).status,200)
  const list=await (await post('/roles',{action:'list'})).json()
  assert.equal(list.roles[0].name,'校对')
  const link=mainLink()
  assert.equal((await link({kind:'teams',args:{action:'list'},source:'ai',sessionId:'test'})).spaces.length,2)
  assert.deepEqual(history,[])
})

test('only a live non-minimal workspace can control main; replay and stale credentials rejected',async t=>{
  const {origin,history,hall,policy,token,hostManager,registry}=await fixture(t)
  await assert.rejects(controlMain(policy,'stop'))
  const inst={spaceId:policy.spaceId,state:'running',mcpProxyToken:token,origin:'http://127.0.0.1:1234',safeMode:false,controlPlaneScope:'full',startedAt:1234,pid:44}
  hostManager.instances.set(policy.spaceId,inst)
  const original=globalThis.fetch, reviews=[], phases=[]
  const exec={agent:{session:{id:'session-operator',header:{id:'session-operator'}}},callId:'start-call'}
  let copy,decision='denied'
  // The test owns no real workspace server. Adapt only its loopback callback;
  // keep the actual hall wire, dispatcher, pending request and approval checks.
  const services={tools:{register:()=>()=>{}},approval:{request:async q=>{reviews.push(q);return decision}}}
  const peer=installPeerClient({ctx:{get:k=>services[k]},policy,getRoles:()=>({getRolePolicy:()=>null})})
  t.after(()=>peer.dispose())
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(url===inst.origin+prefix+'/internal/delegate/peer-check'){
      assert.equal(init.headers['x-workspace-token'],token)
      const body=JSON.parse(init.body);phases.push(body.phase)
      return Response.json({ok:true,valid:await peer.check(body)})
    }
    if(url===origin+'/__main'||url===origin+'/__peer')copy=init
    return original(url,init)
  })
  await assert.rejects(controlMain(policy,'start'))
  assert.equal((await controlMain(policy,'status')).state,'stopped')
  assert.ok(!copy.body.includes(token))
  assert.equal((await original(origin+'/__main',copy)).status,403)
  await assert.rejects(controlMain(policy,'start',{exec}))
  assert.ok(history.every(([action])=>action==='status'))
  assert.deepEqual(phases,['prepare','confirm'])
  decision='allowed-once'
  for(const action of ['start','restart','stop']){
    exec.callId='approved-'+action
    const result=await controlMain(policy,action,{exec})
    assert.equal(result.state,action==='stop'?'stopped':'running');assert.equal(result.extra,undefined)
    assert.deepEqual(phases.slice(-3),['prepare','confirm','commit'])
    assert.equal(reviews.at(-1).agent,exec.agent);assert.equal(reviews.at(-1).callId,exec.callId)
    assert.equal((await original(origin+'/__peer',copy)).status,403)
  }
  assert.equal(reviews.length,4)
  const writes=()=>history.map(x=>x[0]).filter(x=>x!=='status')
  assert.deepEqual(writes(),['start','restart','stop'])
  assert.ok(history.every(x=>x[1].background && !x[1].show))
  inst.safeMode=true;await assert.rejects(controlMain(policy,'start',{exec}));inst.safeMode=false
  process.env.DSH_HALL_TOKEN='stale';await assert.rejects(controlMain(policy,'start',{exec}));process.env.DSH_HALL_TOKEN=token
  registry.update(policy.spaceId,{isolationMode:'isolated',isolationOptions:{controlPlaneScope:'minimal'}})
  await assert.rejects(controlMain(policy,'stop',{exec}));assert.equal(reviews.length,4)
  assert.deepEqual(writes(),['start','restart','stop']);assert.equal((await hall.list()).find(x=>x.id===policy.spaceId).allowMainControl,false)
})

test('independent React entry, stable instance rows, one role library, editor, updates, no unsolicited main launch', {skip:!process.env.DSH_TEST_BROWSER}, async t=>{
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
      await page.waitForFunction(()=>window.hallReady && document.querySelectorAll('.ws-entry-name').length===3)
      assert.equal(page.url(),origin+'/')
      assert.equal(await page.locator('.dshws-card').count(),10)
      assert.equal(await page.locator('[data-hall-role]').count(),1)
      assert.equal(await page.locator('[data-entry-id]').first().getAttribute('data-entry-id'),'main')
      assert.equal(await page.locator('[data-entry-chooser]').count(),0)
      assert.equal(await page.locator('.dshws-topbar').getByText(/审批/).count(),0)
      assert.equal(await page.locator('.dshws-card').filter({hasText:/监测中心/}).count(),1)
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
      await page.locator('[data-hall-role=manage]').click();await page.getByRole('button',{name:'新建角色'}).click()
      await page.getByRole('button',{name:'创建角色',exact:true}).waitFor()
      await shot('independent-create')
      await page.getByRole('button',{name:'返回',exact:true}).click()
      await page.getByRole('button',{name:'返回大厅'}).first().click()
      await page.getByRole('button',{name:'检查更新'}).click()
      await page.waitForFunction(()=>document.querySelector('.ws-entry-body')?.innerText.includes('npm'))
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
  const cards=page.locator('.dshws-card');assert.equal(await cards.count(),10)
  assert.doesNotMatch((await cards.allInnerTexts()).join(' '),/\p{Script=Han}/u)
  await shot('hall');await page.locator('[data-hall-role=manage]').click()
  await page.getByText('Start from a template or draft',{exact:true}).click()
  await page.getByRole('button',{name:'Editor',exact:true}).click()
  assert.equal(await page.locator('[name=name]').inputValue(),'Editor')
  await page.locator('[name=name]').fill('保留中文名称')
  await page.getByText('Responsibilities, method and style',{exact:true}).click()
  assert.equal(await page.locator('[name=name]').inputValue(),'保留中文名称')
  await page.getByText('Experience, references and suggestions',{exact:true}).click()
  await page.locator('[name=skills]').waitFor()
  assert.equal(await page.locator('[name=modelPreference],[name=routes],[name=presetId]').count(),0)
  assert.doesNotMatch(await page.locator('.dshws-role-page').first().innerText(),/\p{Script=Han}/u)
  await shot('role-steps')
})

test('role pages: offline profile cannot set role resources; suggestions, edit guard, visibility and notes, no dialogs', {skip:!process.env.DSH_TEST_BROWSER}, async t=>{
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
    const calls=[]
    page.on('request',r=>calls.push(new URL(r.url()).pathname))
    await page.locator('[data-hall-role=manage]').click()
    await button('新建角色').click()
    await field('name').fill('长篇校订');assert.equal(await button('创建角色').isDisabled(),true)
    await field('prompt').fill('核对人名和时间线。')
    assert.equal(await page.locator('[name=modelPreference],[name=resourceSource],[data-use-main],[name=presetId],[name=reasoningEffort]').count(),0)
    for(const [width,colorScheme] of [[1920,'light'],[768,'dark'],[375,'light'],[1440,'light']]) {
      await page.setViewportSize({width,height:1080});await page.emulateMedia({colorScheme})
      const used=await checkPage();console.log('Role page',width,colorScheme,used)
      if(width>=1440)assert.ok(used>=width*.72)
      await shot('create-'+width)
    }
    await page.getByText('职责、方法与风格',{exact:true}).click();await field('method').fill('比对章节。')
    await page.emulateMedia({colorScheme:'dark'});await shot('method');await checkPage()
    await page.getByText('经验、参考索引与建议',{exact:true}).click();await field('skills').fill('proofreading，proofreading')
    await field('flows').fill('read-back');await shot('suggestions')
    await button('预览工作说明').click();await page.locator('[data-role-detail] pre').filter({hasText:'proofreading'}).waitFor()
    assert.equal(await field('name').inputValue(),'长篇校订')
    const creating=page.waitForResponse(r=>r.url().endsWith('/roles') && r.request().postDataJSON()?.action==='create')
    await button('创建角色').click();const result=await (await creating).json();assert.ok(result.ok,result.error)
    assert.deepEqual(result.role.skills,['proofreading']);assert.deepEqual(result.role.flows,['read-back']);assert.deepEqual(result.role.spaceIds,['ws-b'])
    assert.doesNotMatch(JSON.stringify(result),/NOT_FOR_EXPORT|sample\/writer|sample\/reader|modelPreference|presetId|reasoningEffort|routes/)
    await button('编辑角色').click();await checkPage('[data-role-detail]')
    assert.equal(await field('method').inputValue(),'比对章节。');assert.equal(await field('skills').inputValue(),'proofreading')
    await field('name').fill('未保存');await button('返回').click();await button('继续编辑').click();assert.equal(await field('name').inputValue(),'未保存')
    await button('返回').click();await button('放弃修改').click()
    await button('角色详情').click();await checkPage('[data-role-detail]');await button('返回').click()
    await page.getByText('更多操作',{exact:true}).first().click();await button('导出本体').click();await checkPage('[data-role-detail]');await button('返回').click()
    await button('导入角色').click();await checkPage('[data-role-detail]');await button('返回').click()
    await page.getByText('可见范围与排序',{exact:true}).click();await button('调整可见范围').click()
    await button('预览生效配置').click();await button('返回分配').waitFor();await checkPage();await button('返回分配').click()
    await button('编辑本空间配置').click();await checkPage('[data-role-detail]');await field('prompt').fill('仅本空间测试')
    assert.equal(await page.locator('[data-use-space],[name=modelPreference]').count(),0)
    await button('返回').click();await button('放弃修改').click();await button('编辑本空间配置').waitFor()
    assert.ok(!calls.some(path=>path.endsWith('/hall/role-catalog')))
    assert.deepEqual(errors,[]);assert.ok(history.every(([action])=>action==='status'))
  } catch(e){await shot('broken');console.error(errors,(await page.locator('body').innerText()).slice(0,850));throw e}
})
