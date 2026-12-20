// Optional local-only smoke: use the disposable profile's scoped login in memory.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'

async function dismissWelcome(page) {
  // Both dialogs can mount after the shell on a cold desktop profile.
  const go=page.getByRole('button',{name:'继续',exact:true})
  const welcome=page.getByText('开始使用',{exact:true})
  await page.addLocatorHandler(page.getByText('预览版说明',{exact:true}),async()=>{ await go.click() })
  await page.addLocatorHandler(welcome,async()=>{ await page.getByRole('button',{name:'关闭',exact:true}).last().click() })
}

async function roleCatalog(page,source,open) {
  const response=page.waitForResponse(r=>r.url().endsWith('/hall/role-catalog'))
  await open()
  const res=await response
  assert.equal(res.status(),200)
  const cat=await res.json()
  assert.equal(cat.source,source)
  assert.ok(cat.presets.length>0)
  console.log('Role catalog',source,Object.fromEntries(['models','skills','tools','groups','presets'].map(k=>[k,cat[k].length])))
  await page.locator('[data-role-resources]').first().waitFor()
  assert.equal(await page.locator('.dshws-role-page').first().evaluate(n=>!!n.closest('dialog,[role=dialog],[aria-modal=true]')),false)
  assert.equal(await page.locator('.dshws-role-page input[name=name]').first().evaluate(n=>getComputedStyle(n).fontSize),'16px')
}

export async function verifyMainBrowser(origin,key) {
  const {chromium}=createRequire(import.meta.url)(process.env.DSH_TEST_BROWSER)
  const browser=await chromium.launch({executablePath:process.env.DSH_TEST_CHROME || undefined})
  try {
    const context=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:960}})
    await context.addCookies([{url:origin,name:'dsh-desktop-session',value:key,httpOnly:true}])
    await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
    const page=await context.newPage(), errors=[]
    page.on('pageerror',e=>errors.push(e.message.slice(0,120)))
    page.setDefaultTimeout(30000)
    try {
      await page.goto(origin,{waitUntil:'domcontentloaded'})
      // The first-run flow replaces the active panel when it creates its first
      // session. Finish it *before* opening the hall instead of mid-navigation.
      const preview=page.getByText('预览版说明',{exact:true})
      if (await preview.waitFor({timeout:20000}).then(()=>true,()=>false)) {
        await page.getByRole('button',{name:'继续',exact:true}).click()
        await preview.waitFor({state:'hidden'})
        await page.getByText('开始使用',{exact:true}).waitFor({timeout:10000}).catch(()=>{})
      }
      await dismissWelcome(page)
      await page.getByText('工作空间',{exact:true}).first().click()
      const switcher = page.locator('.dshws-switcher-pop').filter({hasText:'打开工作空间大厅'})
      await page.locator('[data-hall-role="manage"]').or(switcher).first().waitFor()
      if(await switcher.isVisible()) await switcher.getByText('打开工作空间大厅',{exact:false}).first().click()
      await roleCatalog(page,'live',()=>page.locator('[data-hall-role=create]').click())
      if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:`${process.env.DSH_TEST_SHOTS}/main-create.png`})
      await page.getByRole('button',{name:/返回大厅/}).first().click()
      await page.locator('[data-hall-role="manage"]').click()
      await page.locator('.dshws-roles').first().waitFor()
      await page.getByRole('button',{name:/返回大厅/}).first().click()
      assert.equal(await page.locator('[data-hall-role]').count(),4)
      for(const [mod,label] of [['teams','分工与评审'],['subscriptions','设置同步与订阅'],['portable','独立运行与迁移']]) {
        if (mod!=='portable') await page.locator('.dshws-card').filter({hasText:mod==='teams'?'跨空间团队看板':'查看各工作空间详情页'}).first().click()
        await page.getByRole('button',{name:label,exact:true}).first().click()
        await page.waitForFunction(()=>{
          const text=document.querySelector('section.wsx')?.innerText || ''
          return text.length>58 && !/正在(?:加载|更新)/.test(text)
        })
        const panel=page.locator('section.wsx').first()
        assert.ok((await panel.innerText()).length>58,mod)
        assert.equal(await panel.locator('.wsx-error:visible').count(),0,(await panel.innerText()).slice(0,180))
        if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:`${process.env.DSH_TEST_SHOTS}/main-${mod}.png`})
        await panel.getByRole('button',{name:mod==='teams'?'返回团队看板':'返回空间详情'}).click()
        if(mod==='teams')await page.getByRole('button',{name:/返回大厅/}).first().click()
      }
      assert.deepEqual(errors,[])
      console.log('Browser: main role library, review, sync and migration PASS')
    }catch(e){
      console.log('Main browser errors:',errors)
      if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:`${process.env.DSH_TEST_SHOTS}/main-error.png`})
      throw e
    }
  }finally{await browser.close()}
}

export async function verifyWorkspaceBrowser(origin, cookie, expected, studio=false) {
  const { chromium } = createRequire(import.meta.url)(process.env.DSH_TEST_BROWSER)
  const browser = await chromium.launch({ executablePath: process.env.DSH_TEST_CHROME || undefined })
  try {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: {width: 1440, height: 960} })
    const pos = cookie.indexOf('=')
    await context.addCookies([{ url:origin, name:cookie.slice(0,pos), value:cookie.slice(pos+1), httpOnly:true }])
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    const page = await context.newPage()
    page.setDefaultTimeout(30000)
    const errors=[], calls=[]
    page.on('pageerror', error => errors.push(error.message.slice(0,160)))
    page.on('console', msg => { if (/session-hub|dsh-isolated-workspaces/i.test(msg.text()) && ['error','warning'].includes(msg.type())) errors.push(msg.text().slice(0,160)) })
    page.on('response', response => { const uri=new URL(response.url()).pathname; if (/hub\/state$|session-hub\.mjs$|\/roles$/.test(uri)) calls.push([uri,response.status()]) })
    try {
      await page.goto(origin, {waitUntil:'domcontentloaded'})
      await page.locator('html[data-dsh-workspace-mode="1"]').waitFor({state:'attached'})
      await dismissWelcome(page)
      for (const selector of ['.dshhubgate-trigger','.dshhubpp-trigger','.dshhubpc-btn','.dshhubmr-btn']) {
        await page.locator(selector).first().waitFor({state:'attached'})
        assert.equal(await page.locator(selector).count(),1,selector)
      }
      assert(calls.some(([p,s])=>p.endsWith('hub/state') && s===200))
      assert.equal(calls.filter(([p])=>p.endsWith('/session-hub.mjs')).length,expected==='builtin'?1:0)
      if (studio) {
        const pill=page.locator('.dshws-role-pill[data-session-role]').first()
        await pill.click()
        const session=page.locator('.dshws-role-page[data-role-detail]')
        await session.getByRole('button',{name:'返回对话'}).waitFor()
        assert.equal(await session.evaluate(n=>!!n.closest('dialog,[role=dialog],[aria-modal=true]')),false)
        if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:`${process.env.DSH_TEST_SHOTS}/session-role-${expected}.png`})
        await session.getByRole('button',{name:'返回对话'}).click();await pill.waitFor()
        await page.getByText('空间设置',{exact:true}).first().click()
        const toggle=page.locator('.dshws-settings-nav [data-ws-language]')
        await toggle.click()
        await page.locator('.dshws-settings-nav').getByText('Models & providers',{exact:true}).click()
        assert.doesNotMatch((await page.locator('.dshws-settings-nav').innerText()).replace('中文',''),/上下文管理|工具与 MCP|模型与提供商|技能白名单/)
        if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:`${process.env.DSH_TEST_SHOTS}/workspace-en.png`})
        await toggle.click()
        await page.getByText('首页与增强',{exact:true}).first().click()
        await page.locator('.wsx-nav').first().waitFor()
        for (const key of ['presets','flows','knowledge','roles','dashboard']) {
          const nav=page.locator(`[data-studio="${key}"]`).first()
          await nav.click()
          await page.waitForFunction(k=>document.querySelector(`[data-studio="${k}"][aria-current="page"]`) && !/正在加载…/.test(document.querySelector('section.wsx')?.innerText||''),key)
          await page.waitForTimeout(250)
          const panel=page.locator('section.wsx').first()
          await nav.click({trial:true})
          assert.ok((await panel.innerText()).length>40, key)
          assert.equal(await panel.locator('.wsx-error:visible').count(),0,(await panel.innerText()).slice(0,240))
          if (key==='roles') {
            await roleCatalog(page,'space',()=>panel.getByRole('button',{name:'新建角色',exact:true}).click())
            await page.locator('[data-use-space]').waitFor()
            if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:`${process.env.DSH_TEST_SHOTS}/space-create-${expected}.png`})
            await page.locator('[data-role-detail]').getByRole('button',{name:'返回',exact:true}).click()
            await panel.getByRole('button',{name:'新建角色',exact:true}).waitFor()
          }
          if (key==='flows') {
            await panel.getByRole('button',{name:'保存并启用',exact:true}).click()
            await panel.getByRole('button',{name:'运行已保存版',exact:true}).waitFor()
            await panel.getByRole('button',{name:'试走一步',exact:true}).click()
            await panel.getByText(/已暂停 \(1\/4\)/).first().waitFor()
            await panel.getByRole('button',{name:'继续',exact:true}).click()
            await panel.getByText(/完成 \(4\/4\)/).first().waitFor()
            await panel.getByRole('button',{name:'节点连线',exact:true}).click()
            await panel.locator('.wsf-map').waitFor()
          }
          if (key==='dashboard') {
            await panel.getByRole('button',{name:'预览步骤',exact:true}).click()
            await panel.getByRole('button',{name:'确认运行',exact:true}).click()
            const report=panel.locator('pre').first()
            await report.waitFor()
            assert.equal((await report.innerText()).split('https://example.org/a').length,2)
            assert.match(await report.innerText(),/example.org\/b/)
            console.log('Browser: save → single step → resume → dashboard form → deduplicated output PASS')
          }
          await panel.locator('.wsx-nav').scrollIntoViewIfNeeded()
          if (process.env.DSH_TEST_SHOTS) await page.screenshot({path:`${process.env.DSH_TEST_SHOTS}/${key}.png`})
        }
        console.log('Browser: Studio panels opened in Chromium')
      } else {
        assert.equal(calls.filter(([p])=>p.endsWith('/roles')).length,0)
        assert.equal(await page.locator('.dshws-role-pill,[data-studio]').count(),0)
        assert.equal(await page.getByText('高级工作台',{exact:true}).count(),0)
      }
      assert.deepEqual(errors,[])
      console.log('Browser: four single hub controls, expected owner',expected)
    } catch(err) {
      if (process.env.DSH_TEST_SHOTS) await page.screenshot({path:`${process.env.DSH_TEST_SHOTS}/error.png`})
      console.log('Browser diagnostics:',calls,errors,await page.locator('button:visible').evaluateAll(nodes=>nodes.slice(-14).map(n=>n.title||n.getAttribute('aria-label')||n.innerText.slice(0,20))))
      throw err
    }
  } finally { await browser.close() }
}
