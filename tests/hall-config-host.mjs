import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {createRequire} from 'node:module'
import {resolveDshInstall} from '../lib/paths.js'
import {WorkspaceRegistry} from '../lib/registry.js'
import {SpaceHostManager} from '../lib/host-manager.js'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {AXIS,installFixture} from './companion-fixture.mjs'

test('native workspace: drag sidebar, sync two modules, cold boot on a new origin', {skip:!process.env.DSH_TEST_CONFIG_BROWSER},async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.DSH_TEST_CONFIG_BROWSER)
  const browser=await chromium.launch({executablePath:process.env.DSH_TEST_CHROME||undefined})
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws-config-'))
  const mainHome=path.join(root,'home'), primaryDir=path.join(root,'project'), id='ws-config'
  const put=(rel,v)=>{const f=path.join(mainHome,rel);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v))}
  const registry=new WorkspaceRegistry({mainHome}), install=resolveDshInstall()
  const manager=new SpaceHostManager({registry,installAnchor:install.installAnchor,executablePath:install.executablePath,keepAliveMs:0})
  const spawn=manager.spawnChild.bind(manager)
  manager.spawnChild=(exe,args,opts)=>spawn(exe,args,{...opts,env:{...Object.fromEntries(Object.entries(opts.env).filter(([k])=>/^(SystemRoot|WINDIR|PATH|PATHEXT|TEMP|TMP|COMSPEC|ProgramFiles(?:\(x86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ELECTRON_RUN_AS_NODE|DSH_(?:HOME|AGENTS_HOME|MAIN_HOME|INSTALL_ANCHOR|WORKSPACE_ID|WORKSPACES_.*))$/i.test(k))),USERPROFILE:root,HOME:root,LOCALAPPDATA:root,APPDATA:root,DSH_TELEMETRY_DISABLED:'1'}})
  let page,context,first,width
  const shots=process.env.DSH_TEST_SHOTS
  const shot=async name=>{if(shots && page && !page.isClosed())await page.screenshot({path:path.join(shots,name+'.png')})}
  const errors=[]
  try {
    // Separate sources keep the two-file import meaningful even when two
    // initialized Axis installations already share their common projection.
    fs.mkdirSync(primaryDir);put('profiles/desktop/package.json',{name:'fixture',dependencies:{[AXIS]:'2.4.0'},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','dsh-int-model-router','dsh-prompt-palette']}}})
    installFixture(mainHome,'axis','desktop')
    put('plugin-data/dsh-int-model-router/routes.json',{version:1,sessions:{neverImport:{}},templates:{sample:{name:'Sample',allowedSubagents:null,taskRoutes:[],allowSelfSubagent:true}}})
    put('plugin-data/dsh-prompt-palette/prompts.json',{version:1,nextId:2,items:[{n:1,text:'Demo prompt'}]})
    for(const [name,desc] of [['copy-edit','检查选中文本的标点与用词，逐项列出建议。'],['release-notes','按模块整理版本说明和验收结果。'],['project-review','复核改动范围、测试结果与待处理事项。']]){
      const loc=path.join(mainHome,'skills',name);fs.mkdirSync(loc,{recursive:true});fs.writeFileSync(path.join(loc,'SKILL.md'),`---\nname: ${name}\ndescription: ${desc}\n---\nFixture`)
    }
    registry.create({id,primaryDir,name:'示例工作空间',allowedGroups:['builtin:filesystem','builtin:skills','builtin:shell','builtin:subagent'],instancePolicy:{features:{hub:'external',gate:'builtin',preset:'builtin',context:true}},ledger:{autoInit:false}})
    const tools=path.join(mainHome,'plugin-data/dsh-isolated-workspaces/tools')
    fs.mkdirSync(tools,{recursive:true})
    fs.writeFileSync(path.join(tools,'count_words.mjs'),`export default {name:'count_words',description:'Count words in a passage.',parameters:{type:'object'},execute:async()=>0}`)
    fs.writeFileSync(path.join(mainHome,'profiles/desktop/cordis.patch.yml'),[
      '- id: agent-loop','  config: {maxParallelToolCalls: 50}',
      '- insert:',"    - id: mcp-server-reference","      name: '@deepseek-ai/dsh-mcp-manager/server'",'      disabled: true',
      '      config: {serverName: reference, transport: stdio, command: node}',
      '- id: llm-pi-ai','  config:','    providers:','      example:',
      '        api: openai-completions','        baseURL: https://example.invalid/v1',
      '        models: [{id: writer, name: Writer}, {id: editor, name: Editor}]','',
    ].join('\n'))
    let conflict
    t.after(()=>{if(conflict?.listening)conflict.close()})
    for(let cycle=0;cycle<2;cycle++) {
      const {origin,launchUrl}=await manager.start(id)
      const login=await fetch(launchUrl,{redirect:'manual'});assert.equal(login.status,303)
      const cookie=login.headers.get('set-cookie').split(';')[0],eq=cookie.indexOf('=')
      context=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:960}})
      await context.addCookies([{url:origin,name:cookie.slice(0,eq),value:cookie.slice(eq+1),httpOnly:true}])
      await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
      page=await context.newPage();page.setDefaultTimeout(12000)
      page.on('pageerror',e=>errors.push(e.message.slice(0,120)))
      // Cold Chromium may still be loading the native app and async plugin graph.
      // Count that once as startup, not as a 12s in-page click. Do not skip the
      // real response or retry a failed assertion on a fresh page.
      const began=Date.now()
      const [layout]=await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/hall/layout-prefs') && r.request().method()==='GET',{timeout:45000}),
        page.goto(origin,{waitUntil:'domcontentloaded',timeout:45000}),
      ])
      assert.equal(layout.status(),200)
      const prefs=await layout.json();assert.ok(prefs.ok)
      t.diagnostic(`Boot ${cycle+1} to layout GET: ${Date.now()-began}ms`)
      await page.addLocatorHandler(page.getByText('预览版说明',{exact:true}),async()=>page.getByRole('button',{name:'继续',exact:true}).click())
      await page.addLocatorHandler(page.getByText('开始使用',{exact:true}),async()=>page.getByRole('button',{name:'关闭',exact:true}).last().click())
      await page.getByText('探索未至之境',{exact:true}).first().waitFor({timeout:3500}).catch(()=>{})
      if(cycle){
        assert.equal(prefs.prefs?.lang,'en','a new origin must receive the stored language')
        await page.waitForFunction(()=>localStorage.getItem('dsh-workspaces/lang')==='en')
      }
      await page.getByRole('button',{name:cycle?'Workspace Settings':'空间设置',exact:true}).first().click()
      const handle=page.locator('[data-side=sidebar]').first();await handle.waitFor()
      const left=()=>handle.evaluate(n=>parseFloat(n.style.left)||n.getBoundingClientRect().left)
      const editor=page.locator('[data-workspace-editor="ws-config"]')
      await editor.locator('[data-section=tools]').click()
      await editor.getByText(cycle?'Session capabilities':'对话能力与设置对照',{exact:true}).waitFor()
      // Exercise the actual plugin preference event across two same-origin
      // documents, without reinstating the retired official-settings shortcuts.
      async function language(value){
        const sibling=await context.newPage()
        try{
          await sibling.goto(origin+'/dsh-isolated-workspaces/health')
          await sibling.evaluate(v=>localStorage.setItem('dsh-workspaces/lang',v),value)
          await editor.locator('nav').getByText(value==='en'?'Models & accounts':'模型与账号',{exact:true}).waitFor()
          await page.getByRole('button',{name:value==='en'?'Workspace Settings':'空间设置',exact:true}).first().waitFor()
        }finally{await sibling.close();await page.bringToFront()}
      }
      const cap=page.locator('.wsc'), parallel=cap.locator('.wsc-cols').filter({hasText:cycle?'Parallel tool calls':'并行工具调用数'})
      await parallel.waitFor()
      assert.equal(await parallel.locator('span').nth(1).innerText(),'50')
      assert.equal(await parallel.locator('span').nth(2).innerText(),cycle?'50':'10')
      assert.equal(await cap.locator('.wsc-counts strong').last().innerText(),cycle?'50':'10')
      await shot(cycle?'abilities-en':'abilities-zh')
      if(!cycle){
        const option=cap.getByRole('checkbox',{name:'web_fetch',exact:true})
        if(!await option.count()) {
          await cap.getByRole('button',{name:'重新检查'}).click()
          const sessions=cap.getByRole('combobox').first()
          await sessions.locator('option').nth(1).waitFor({state:'attached'})
          await sessions.selectOption({index:1})
        }
        await option.check()
        const allowed=page.waitForResponse(r=>r.url().endsWith('/hall/capabilities')&&r.request().postDataJSON().action==='allow')
        await cap.getByRole('button',{name:/放行所选/}).click()
        const change=await (await allowed).json();assert.equal(change.count,1,JSON.stringify(change))
        await option.waitFor({state:'hidden'})
        const groups=registry.get(id).allowedGroups
        assert.ok(groups.includes('tool:web_fetch')&&!groups.includes('builtin:core')&&!groups.includes('tool:web_search'))
        await cap.locator('summary').first().click()
        await cap.getByRole('searchbox').fill('web_')
        await cap.locator('code').filter({hasText:'web_fetch'}).waitFor()
        await shot('abilities-tools')
        await cap.locator('summary').first().click()
        await cap.getByText(/撤销点名放行/).click()
        await cap.getByRole('checkbox',{name:'web_fetch',exact:true}).check()
        const undone=page.waitForResponse(r=>r.url().endsWith('/hall/capabilities')&&r.request().postDataJSON().action==='remove')
        await cap.getByRole('button',{name:/撤销所选/}).click()
        assert.equal((await (await undone).json()).count,1)
        await cap.getByText(/撤销点名放行/).waitFor({state:'hidden'})
        assert.deepEqual(registry.get(id).allowedGroups,groups.filter(g=>g!=='tool:web_fetch'))
        await parallel.getByRole('checkbox').check()
        const synced=page.waitForResponse(r=>r.url().endsWith('/hall/capabilities')&&r.request().postDataJSON().action==='sync')
        await cap.getByRole('button',{name:/同步所选设置/}).click()
        const res=await (await synced).json();assert.equal(res.count,1,JSON.stringify(res));assert.ok(res.snapshotId)
        await cap.getByText(/已保存。请在空闲时/).first().waitFor()
      } else t.diagnostic('Official Agent loop: selected one setting, 10 -> 50 on actual cold boot; both languages rendered')
      if(!cycle) {
        first=origin
        await page.setViewportSize({width:1830,height:1040})
        const rootPane=page.locator('.wsa-root'), nav=key=>page.locator(`[data-section="${key}"]`).click()
        const widthPx=await editor.evaluate(el=>el.getBoundingClientRect().width)
        assert.ok(widthPx>1400&&widthPx<=1505);t.diagnostic(`Settings width: ${widthPx}`)
        async function saveDraft(){
          const receipt=page.waitForResponse(r=>r.url().endsWith('/workspace-settings')&&r.request().method()==='POST')
          await editor.locator('[data-ws-save]').click()
          const response=await receipt
          assert.equal(response.status(),200);assert.equal((await response.json()).record.id,id)
          await page.waitForFunction(()=>document.querySelector('[data-ws-save]')?.disabled && !document.querySelector('.ws2-section > fieldset')?.disabled)
        }
        for(const [key,kind] of [['plugins','plugin'],['mcp','mcp'],['local','local_tool'],['skills','skill'],['models','model']]){
          await nav(key)
          const main=page.locator(`[data-main-kind="${kind}"]`),own=page.locator(`[data-private-kind="${kind}"]`)
          await main.waitFor();await own.waitFor()
          assert.ok((await main.boundingBox()).y<(await own.boundingBox()).y)
          if(kind!=='model'){
            const act=id=>own.locator(`[data-private-action="${id}"]`).click()
            await act('add');await act('example');await act('review')
            const send=async(action,btn)=>{
              const response=page.waitForResponse(r=>r.url().endsWith('/private-assets')&&r.request().postDataJSON().action===action)
              await act(btn);const result=await (await response).json();assert.ok(result.ok,result.error);return result
            }
            const r=await send('install','confirm'),entry=r.items.find(x=>x.removable)
            assert.ok(entry,kind)
            const row=own.locator(`[data-private-name="${entry.name}"]`);await row.waitFor()
            await rootPane.evaluate(n=>n.scrollTop=0)
            if(kind==='skill'){
              await main.getByText('copy-edit',{exact:true}).first().waitFor()
              assert.equal(await main.getByText(entry.name,{exact:true}).count(),0)
            }
            const grant=kind==='local_tool'?'tool:'+entry.name:kind==='mcp'?'mcp:'+entry.name:null
            if(grant){
              await main.getByText(kind==='local_tool'?'count_words':'reference',{exact:true}).first().waitFor()
              assert.ok(!registry.get(id).allowedGroups.includes(grant))
              await row.getByRole('checkbox').click()
              await page.waitForFunction(k=>document.querySelector(`[data-private-kind="${k}"] input[type=checkbox]:checked:enabled`),kind)
              assert.ok(!registry.get(id).allowedGroups.includes(grant),'private grants are staged, not written during a click')
              await saveDraft()
              assert.ok(registry.get(id).allowedGroups.includes(grant))
              assert.equal(await main.getByText(entry.name,{exact:true}).count(),0)
            }
            if(kind==='plugin'){
              await page.locator('.wsa-reload').waitFor()
              assert.equal(await page.locator('.dshws-banner:visible').count(),0)
            }
            await shot('assets-'+kind)
            await row.locator('[data-private-action=remove]').click();await send('remove','confirm-remove');await row.waitFor({state:'detached'})
            if(grant){
              const saved=page.locator(`[data-saved-access="${kind}"]`).filter({hasText:grant})
              await saved.getByText('撤销授权').click();await saved.waitFor({state:'detached'})
              assert.ok(registry.get(id).allowedGroups.includes(grant))
              await saveDraft()
              assert.ok(!registry.get(id).allowedGroups.includes(grant))
            }
          }else {
            await main.getByText('Writer',{exact:true}).waitFor()
            assert.ok(await main.locator('.dshws-input-row button').evaluate(n=>n.scrollHeight<=n.clientHeight+1))
            await shot('assets-model')
          }
          await page.setViewportSize({width:975,height:900});assert.ok(await rootPane.evaluate(n=>n.scrollWidth<=n.clientWidth+1),key+' overflow')
          await page.setViewportSize({width:1830,height:1040})
        }
        t.diagnostic('Browser: five separate double sections, install and remove four private examples without changing the main allowlist')
        await page.setViewportSize({width:1440,height:960})
        await page.evaluate(async()=>{
          const {watchSidebar}=await import('/dsh-isolated-workspaces/hall/layout-prefs.mjs')
          window.reportedEdges=[]
          const bridge={resizeSidebar:w=>window.reportedEdges.push(w)}
          window.stopEdge=watchSidebar({document,dshHallShell:bridge,ResizeObserver,requestAnimationFrame:requestAnimationFrame.bind(window),cancelAnimationFrame:cancelAnimationFrame.bind(window),addEventListener:addEventListener.bind(window),removeEventListener:removeEventListener.bind(window)})
        })
        const box=await handle.boundingBox(),start=await left(),x=box.x+box.width/2,y=box.y+box.height/2
        const saved=page.waitForResponse(r=>r.url().endsWith('/hall/layout-prefs') && r.request().method()==='POST')
        await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+72,y,{steps:7});await page.mouse.up()
        assert.equal((await saved).status(),200);width=await left();assert.ok(width>start+52,`${start} -> ${width}`)
        await page.waitForFunction(w=>window.reportedEdges.length>=2 && Math.abs(window.reportedEdges.at(-1)-w)<5,width,{timeout:3000})
        t.diagnostic('Sidebar edges: '+(await page.evaluate(()=>{window.stopEdge();return window.reportedEdges})).join(','))
        await page.locator('[data-section=data]').click()
        await editor.locator('[data-sync-entry]').click()
        const modal=page.locator('.dshws-sync');await modal.getByText('一键同步全部',{exact:true}).waitFor()
        await modal.locator('.dshws-sync-row').filter({hasText:'dsh-int-model-router'}).waitFor()
        await shot('plugin-settings')
        const response=page.waitForResponse(r=>r.url().endsWith('/sync-plugin-configs'))
        await modal.getByText('一键同步全部',{exact:true}).click()
        const result=await (await response).json();assert.equal(result.filesCopied,2,JSON.stringify(result));assert.ok(result.needsReload)
        const switched=page.waitForResponse(r=>r.url().endsWith('/hall/layout-prefs') && r.request().method()==='POST' && r.request().postDataJSON().lang==='en')
        await language('en')
        assert.equal((await switched).status(),200)
      } else {
        assert.notEqual(first,origin)
        assert.equal(prefs.prefs.lang,'en')
        await editor.getByText('Models & accounts',{exact:true}).waitFor()
        await page.locator('[data-section=local]').click()
        await page.locator('[data-private-kind=local_tool] [data-private-action=add]').waitFor()
        await shot('assets-en')
        await language('zh')
        assert.ok(Math.abs(await left()-width)<2,`sidebar expected ${width} got ${await left()} saved ${JSON.stringify(prefs)}`)
        const get=async route=>{const r=await fetch(origin+route,{headers:{cookie}});assert.equal(r.status,200);return r.json()}
        assert.equal((await get('/'+AXIS+'-prompts/list')).items[0]?.text,'Demo prompt')
        assert.equal((await get('/'+AXIS+'-router/templates.json')).templates[0]?.name,'Sample')
        const routes=JSON.parse(fs.readFileSync(path.join(mainHome,'workspaces',id,'plugin-data',AXIS,'router','routes.json'),'utf8'))
        assert.equal(Object.hasOwn(routes.sessions,'neverImport'),false)
        await page.locator('[data-section=plugins]').click();await shot('workspace-reopened')
        t.diagnostic(`two origins: sidebar ${width}px, English restored, prompts and routes read back via live handlers`)
      }
      assert.deepEqual(errors,[])
      await context.close();await manager.stopAll()
      if(!cycle){
        const restart=await manager.start(id)
        assert.equal(restart.origin,first,'normal restart must retain the same storage origin')
        assert.equal((await fetch(restart.launchUrl,{redirect:'manual'})).status,303)
        await manager.stopAll()
        conflict=net.createServer(socket=>socket.destroy())
        await new Promise((resolve,reject)=>conflict.once('error',reject).listen(Number(new URL(first).port),'127.0.0.1',resolve))
      }
    }
  } catch(e) {await shot('workspace-error');t.diagnostic(JSON.stringify(errors));throw e}
  finally {await browser.close();const stderr=manager.instances.get(id)?.stderrTail||[];await manager.stopAll();safeRemoveDir(root);if(stderr.length)t.diagnostic(stderr.join('\n').replace(/(?:token=|Bearer )\S+/gi,'[masked]'))}
})
