import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {resolveDshInstall} from '../lib/paths.js'
import {SpaceHostManager} from '../lib/host-manager.js'
import {startHall} from '../lib/hall/standalone.js'

test('standalone Labs navigation, authenticated API and protected file route', {skip:!process.env.DSH_170_SERIAL,timeout:70000},async()=>{
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'lab-ui-'))
  const install=resolveDshInstall()
  let hall,browser,stage='start standalone'
  try {
    hall=await startHall({mainHome,...install,onMain:async()=>({state:'stopped'})},async({registry})=>{
      const hostManager=new SpaceHostManager({registry,...install})
      return {hostManager,close:()=>hostManager.stopAll(),setMainProxyUrl(){}}
    })
    const {chromium}=createRequire(import.meta.url)(process.env.DSH_TEST_BROWSER)
    browser=await chromium.launch({headless:true,executablePath:process.env.DSH_TEST_CHROME})
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1410,height:930}})
    await page.route('**/*',r=>new URL(r.request().url()).origin===hall.origin?r.continue():r.abort())
    page.setDefaultTimeout(15000)
    const route='/dsh-isolated-workspaces/labs'
    stage='anonymous request'
    assert.equal((await page.request.post(hall.origin+route,{data:{action:'list'}})).status(),401)
    stage='load lab panel'
    await page.goto(hall.url)
    assert.equal(await page.locator('.dshws-topbar').getByRole('button',{name:/实验室|Labs/}).count(),0)
    await page.locator('.dshws-card[data-hall-lab]').click()
    const ui=page.locator('.ws-lab')
    await ui.getByText(/还没有实验室|No labs yet/).waitFor()
    stage='reject file operations'
    assert.equal(await page.evaluate(async url=>(await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'write',human:true})})).status,route),403)
    stage='new lab form'
    await ui.locator('summary').click()
    await ui.locator('input[name=name]').fill('工作空间 · 独立启动验证')
    assert.ok(await ui.locator('input[name=includeWorkspace]').isChecked())
    assert.equal(await ui.locator('input[name=sessionBridge]').isChecked(),false)
    for(const width of [1410,820]) {
      await page.setViewportSize({width,height:930})
      assert.ok(await ui.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      if(process.env.DSH_TEST_SHOTS)await page.screenshot({path:path.join(process.env.DSH_TEST_SHOTS,`labs-${width}.png`),animations:'disabled'})
    }
    stage='return home'
    await ui.getByRole('button',{name:/^(返回|Back)$/}).click()
    await page.locator('.dshws-topbar').waitFor()
    await page.waitForFunction(()=>document.activeElement?.hasAttribute('data-hall-lab'))
  }catch{throw Error('Standalone labs test failed: '+stage)}
  finally{await browser?.close();await hall?.close();safeRemoveDir(mainHome)}
})
