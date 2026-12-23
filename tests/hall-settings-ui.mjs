// No installed desktop, live DSH home, model, or network. The optional browser
// test mounts the production standalone loader and the embedded main slot.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { act, create } from 'react-test-renderer'
import Settings from '../lib/hall/settings.client.js'

const h = React.createElement, require = createRequire(import.meta.url)
const patch = { state: 'ready', layout: 'asar', version: '0.3.0', revision: '5', details: ['Checked'], suggestion: '' }
const data = { ok: true, revision: 0, startup: 'hall', patch }
test('read-only on entry, keep draft after conflict, refresh revision, save only two fields', async t => {
  let view, fail = true, revision = 0
  const calls = []
  async function api(input) {
    calls.push(input)
    if (input && fail) throw Object.assign(Error('raw IPC message'), {data:{code:'SETTINGS_STALE'}})
    return { ...data, ...input, revision: input ? ++revision : revision }
  }
  await act(async () => { view = create(h(Settings, { React, h, api, lang: 'en' })) })
  t.after(() => act(async () => view.unmount()))
  const button = label => view.root.findAllByType('button').find(b => b.children.includes(label))
  const radio = value => view.root.findByProps({ type: 'radio', value })
  const click = label => act(async () => { assert.equal(button(label).props.disabled, false); await button(label).props.onClick() })
  assert.deepEqual(calls, [undefined]); assert.ok(button('Save settings').props.disabled)
  assert.equal(radio('hall').props.checked, true)
  await act(async () => radio('main').props.onChange())
  await click('Discard changes'); assert.equal(radio('hall').props.checked, true)
  await act(async () => radio('main').props.onChange())
  await click('Save settings')
  assert.match(JSON.stringify(view.toJSON()), /another window/); assert.doesNotMatch(JSON.stringify(view.toJSON()), /raw IPC/)
  assert.ok(button('Save settings').props.disabled); assert.equal(radio('main').props.checked, true)
  fail = false; revision = 2
  await click('Refresh diagnostics'); await click('Save settings')
  assert.deepEqual(calls, [undefined, {revision:0,startup:'main'}, undefined, {revision:2,startup:'main'}])
  assert.ok(button('Save settings').props.disabled); assert.match(JSON.stringify(view.toJSON()), /Saved for the next full/)
})

test('unavailable settings never offer a fabricated default; diagnostic states and retry are localized', async t => {
  let view, response
  const api = async () => response
  await act(async () => { view = create(h(Settings, { React, h, api, lang: 'zh' })) })
  t.after(() => act(async () => view.unmount()))
  assert.equal(view.root.findAllByType('input').length, 0)
  assert.match(JSON.stringify(view.toJSON()), /未能读取总设置/)
  for (const [state, text] of Object.entries({missing:'未安装补丁',outdated:'版本不匹配',conflict:'检测到冲突',unknown:'无法确认状态',ready:'补丁就绪'})) {
    response = { ...data, patch: { ...patch, state } }
    const refresh = view.root.findAllByType('button').find(b => /重试|刷新诊断/.test(b.children[0]))
    await act(async () => refresh.props.onClick())
    assert.ok(JSON.stringify(view.toJSON()).includes(text)); assert.equal(view.root.findAllByType('input').length, 2)
  }
})

test('only actionable conflicts allow requests; no success with a missing approval ID', async t => {
  const role = {name:'Demo', version:1}, session = {role, conflicts:['Missing tool'], additions:[]}
  let view, picker
  const body = {ok:true,enabled:true,spaceId:'ws-test',spaces:[],roles:[],session}
  const source = readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/, 'return { SessionRolePicker,'), {
    window:{__ModuleLoader__:{load:m=>{picker=m.factory(require).SessionRolePicker}}},
    fetch:async (_,init)=>Response.json(JSON.parse(init.body).action==='list'?body:{ok:true}),
  })
  await act(async()=>{view=create(h(picker,{sessionId:'s1',page:true}))})
  t.after(()=>act(async()=>view.unmount()))
  const button = label => view.root.findAllByType('button').find(b=>b.children.includes(label))
  assert.equal(view.root.findAllByType('dialog').length,0)
  assert.equal(button('提交审批申请'),undefined)
  session.additions=['mcp:test']
  await act(async()=>button('刷新').props.onClick())
  await act(async()=>button('提交审批申请').props.onClick())
  assert.match(JSON.stringify(view.toJSON()),/未收到监测中心编号/)
  assert.doesNotMatch(JSON.stringify(view.toJSON()),/申请已提交到大厅/)
})

test('embedded and standalone hall: eighth card, scoped GET/POST, narrow layout, IPC handling', {skip:!process.env.DSH_TEST_BROWSER}, async t => {
  const {chromium}=require(process.env.DSH_TEST_BROWSER)
  const browser=await chromium.launch({executablePath:process.env.DSH_TEST_CHROME || undefined})
  t.after(()=>browser.close())
  const prefix='/dsh-isolated-workspaces/hall/'
  const assets={'/react.js':'vendor/hall-react/react.production.min.js','/dom.js':'vendor/hall-react/react-dom.production.min.js',
    '/client.js':'lib/client.js','/boot.js':'lib/hall/boot.client.js','/shell.css':'lib/hall/shell.css',
    [prefix+'settings.mjs']:'lib/hall/settings.client.js',[prefix+'theme.css']:'lib/hall/theme.css'}
  for (const independent of [false,true]) {
    const ctx=await browser.newContext({locale:independent?'zh-CN':'en-US',colorScheme:independent?'dark':'light',viewport:{width:375,height:760}})
    const page=await ctx.newPage(), errors=[], calls=[]
    page.setDefaultTimeout(5000); page.on('pageerror',e=>errors.push(e.message))
    await ctx.route('**/*',r=>{
      const req=r.request(), {origin,pathname:key}=new URL(req.url())
      if(origin!=='http://hall.test')return r.abort()
      if(key==='/')return r.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><link rel="stylesheet" href="/shell.css"><div id="root"></div><script src="/react.js"></script><script src="/dom.js"></script><script>
        window.actions=[];
        if(${independent})window.dshHallShell={kind:'hall',ready:()=>({ok:true}),main(action){actions.push(action);if(action!=='status')throw Error('Error invoking remote method: [MAIN_HOST] raw IPC');return {ok:true,state:'stopped'}}};
        else window.__ModuleLoader__={load(m){m.factory(k=>({'react':React,'react-dom':ReactDOM})[k]).apply({slots:{inject:(slot,fn)=>fn(),register:(opts,Panel)=>{
          if(opts.key==='dsh-workspaces-hall')ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Panel));
        }}})}};
      </script><script src="${independent?'/boot.js':'/client.js'}"></script>`})
      if(assets[key])return r.fulfill({path:fileURLToPath(new URL('../'+assets[key],import.meta.url)),contentType:key.endsWith('.css')?'text/css':'text/javascript; charset=utf-8'})
      if(key==='/session')return r.fulfill({json:{session:'fixture'}})
      if(key===prefix+'settings') {
        const body=req.postDataJSON(); calls.push([req.method(),body,req.headers()['x-hall-session']])
        return r.fulfill({json:body?{...data,...body,revision:1}:data})
      }
      return r.fulfill({json:{ok:true,mode:'main',spaces:[],events:[],history:[]}})
    })
    await page.goto('http://hall.test/#fixture')
    const card=page.locator('[data-hall-settings]')
    await card.waitFor(); assert.equal(await page.locator('.dshws-cards').first().locator('button').count(),8)
    assert.equal(await page.locator('.dshws-card').nth(7).getAttribute('data-hall-settings'),'true')
    assert.deepEqual(calls,[])
    await card.click(); await page.locator('input[value=main]').check()
    await page.getByRole('button',{name:independent?'保存设置':'Save settings'}).click()
    await page.getByText(independent?/已保存。下次/:/Saved for the next/).waitFor()
    assert.equal(await page.locator('.dshws-root').evaluate(e=>e.scrollWidth<=e.clientWidth+1),true)
    const header=independent?'fixture':undefined
    assert.deepEqual(calls,[['GET',null,header],['POST',{revision:0,startup:'main'},header]])
    assert.ok((await page.evaluate(()=>window.actions)).every(a=>a==='status'))
    const scheme=independent?'light':'dark'
    await page.emulateMedia({colorScheme:scheme})
    await page.waitForFunction(key=>matchMedia(`(prefers-color-scheme: ${key})`).matches,scheme)
    const colors=await page.evaluate(async()=>{
      const snapshot=()=>['.dshws-next-section','label strong','summary'].map(selector=>getComputedStyle(document.querySelector(selector)).color)
      const before=snapshot()
      const transitioning=document.getAnimations().filter(a=>a.transitionProperty==='color' && a.effect.target.matches('label,summary')).length
      await Promise.allSettled(document.getAnimations().map(a=>a.finished))
      return {before,transitioning,after:snapshot()}
    })
    assert.deepEqual(colors.before,colors.after,`${scheme}: transparent text must follow the section immediately`)
    assert.equal(new Set(colors.after).size,1)
    assert.equal(colors.transitioning,0)
    await page.getByRole('button',{name:independent?'返回大厅':'Back to Workspace Hall',exact:true}).click(); await card.waitFor()
    if(independent){
      await page.locator('[data-main=true]').click()
      await page.getByRole('alert').filter({hasText:/MAIN_HOST/}).first().waitFor()
      assert.doesNotMatch(await page.locator('body').innerText(),/remote method|raw IPC/)
    }
    assert.deepEqual(errors,[]); await ctx.close()
  }
})
