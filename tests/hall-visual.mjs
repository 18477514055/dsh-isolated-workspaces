// Local React fixtures. No Host, desktop, account, external request or model.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import React from 'react'
import renderer from 'react-test-renderer'
import { normalize } from '../lib/studio/teams-plan.js'

const require=createRequire(import.meta.url)
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
const panels=['dashboard','presets','flows','knowledge','teams','subscriptions','portable','updates','doctor','roles']
const hallKeys=new Set(['updates','doctor','roles'])
const pathFor=key=>`lib/${hallKeys.has(key)?'hall':'studio'}/${key}.client.js`
const theme=read('lib/hall/theme.css')
const shell=read('lib/hall/shell.css')
const css=read('lib/client.js').split('function injectStyles()')[1].split("].join('\\n')")[0]
  .split('\n').map(line=>line.trim().match(/^'(.*)',?$/)?.[1]||'').join('\n')

function fixtures(lang) {
  const en=lang==='en'
  const spaces=[{id:'ws-a',name:en?'Research':'调研资料',state:'running',enabled:true},
    {id:'ws-b',name:en?'Documentation':'文档校对',state:'running',enabled:true}]
  const config={name:'',color:'#2563eb',icon:'',sidebar:['presets','flows','knowledge','roles'],quick:['presets','flows','knowledge'],panels:['presets','knowledge','forms','history'],shortcuts:{flows:'Alt+Shift+2'},flowIds:[]}
  const knowledge={enabled:true,references:[],rules:[],budget:{total:16000,history:2048,tools:512,output:4096,knowledge:1024}}
  return {
    dashboard:{spaceName:spaces[0].name,config,defaults:config,unavailable:[],presets:{count:2,registered:1},knowledge:{enabled:true,referenceCount:3,ruleCount:2,pendingCount:1},runs:[],flows:[{id:'sources',name:en?'Collect references':'整理出处',version:1,fields:[{key:'input',label:en?'Source material':'资料正文',type:'text',required:true}]}]},
    presets:{entries:[],bases:['standard'],proposals:[],tools:['web_search','web_fetch','read','write'].map((name,i)=>({name,group:i<2?'web':'files',source:'base',calls:0,mode:'resident',direct:true})),skills:[],skillStatus:'listed',estimated:670,promptTokens:0,unknown:0,canPublish:true},
    flows:{items:[],runs:[],tools:[]},
    knowledge:{config:knowledge,requests:[],pending:[],available:true,once:{},view:{customTokens:680,knowledgeTokens:0,customLimit:9344,rows:[{id:'workspace',mode:'always',tokens:680,title:en?'Workspace instructions':'空间指令',reason:'included'}]}},
    teams:{spaces,runs:[],roles:[],models:[{key:'local/review',efforts:[]} ]},
    subscriptions:{spaces,items:[{key:'locale.preference',local:'zh',main:'en',status:'different'},{key:'ui-theme.preference',local:'system',main:'dark',status:'different'},{key:'ui-theme.mode',local:'light',main:'light',status:'same'}],history:[],omitted:0},
    portable:{spaces,state:'running',resident:'none',records:[],roots:[{index:0,dir:'Project',valid:true}]},
    updates:{local:'1.5.0-rc.1',kind:'protected'},
    roles:{ok:true,roles:[],spaces,revision:1,templates:[{id:'reviewer',name:'评审员',role:{name:'评审员',method:'检查原文'}}]},
    doctor:{spaces,reportId:'sample-01',checkedAt:'2026-12-20T01:00:00+08:00',scopeLabel:spaces[0].name,reports:[{
      reportId:'sample-01',spaceId:'ws-a',spaceName:spaces[0].name,checkedAt:'2026-12-20T01:00:00+08:00',runtimeState:'running',
      findings:[{faultId:'F-01',severity:'error',title:en?'Plugin not loaded':'插件未加载',detail:en?'Module not found.':'未找到指定模块。',code:'MODULE_NOT_FOUND',file:'workspace/plugins/references/index.js'}],
      unchecked:[{title:en?'Model response':'模型响应'}]
    }]}
  }
}

test('all seven modules share one skin, one visible heading and retain the original controls',async t=>{
  assert.match(css,/\.dshws-card-icon\{/)
  assert.match(theme,/@container hall/)
  for(const key of panels.slice(0,7)) {
    const {default:Panel}=await import('../'+pathFor(key))
    const fixture=fixtures('en')[key]
    const props={React,h:React.createElement,lang:'en',spaceId:'ws-b',api:async()=>fixture}
    let app
    await renderer.act(async()=>{app=renderer.create(React.createElement(Panel,props))})
    t.after(()=>renderer.act(async()=>app.unmount()))
    assert.equal(app.root.findAllByType('style').length,0,key)
    assert.equal(app.root.findAllByType('h2').length,1,key)
    assert.ok(app.root.findAllByType('button').length,key)
    assert.doesNotMatch(JSON.stringify(app.toJSON()),/Enable Studio|Advanced spaces only/)
    if(['portable','subscriptions'].includes(key)) assert.equal(app.root.findAllByType('select')[0].props.value,'ws-b')
    if(key==='teams') {
      await renderer.act(async()=>{app.root.findAllByType('select')[1].props.onChange({target:{value:'ws-b'}})})
      const labels=app.root.findAllByType('label').map(x=>x.children[0])
      assert.ok(labels.includes('Model')&&!labels.includes('Role'))
    }
  }
})

test('tool sheet pagination preserves edits across pages and resets when filtering',async t=>{
  const {default:Panel}=await import('../'+pathFor('presets'))
  const data=fixtures('en').presets
  data.tools=Array.from({length:23},(_,i)=>({...data.tools[0],name:`file_${i}`}))
  let app
  await renderer.act(async()=>{app=renderer.create(React.createElement(Panel,{React,h:React.createElement,lang:'en',api:async()=>data}))})
  t.after(()=>renderer.act(async()=>app.unmount()))
  const row=name=>app.root.findByProps({'aria-label':name})
  const press=label=>renderer.act(async()=>app.root.findAllByType('button').find(b=>b.children.includes(label)).props.onClick())
  await renderer.act(async()=>row('file_1').props.onChange({target:{value:'off'}}))
  await press('Next')
  assert.equal(row('file_9').props.value,'')
  await press('Previous')
  assert.equal(row('file_1').props.value,'off')
  await press('Next')
  await renderer.act(async()=>app.root.findByProps({type:'search'}).props.onChange({target:{value:'file_22'}}))
  assert.equal(row('file_22').props.value,'')
  assert.equal(app.root.findAllByProps({className:'wsx-ps-tool'}).length,1)
})

test('team template creates a reviewed draft only; serial batches and blind reviews never share results implicitly',async t=>{
  const {default:Panel}=await import('../'+pathFor('teams'))
  for(const mode of ['sequential','parallel']) {
    const data=fixtures('en').teams, actions=[]
    const members=Array.from({length:mode==='sequential'?6:2},(_,i)=>({id:`m${i+1}`,spaceId:i%2?'ws-b':'ws-a',roleId:'r',duty:'Read '+(i+1),delegateTo:[]}))
    const teamTemplate={members,leader:'m1',name:'Peer review',mode,handoff:'Manual',summary:'Compare'}
    let app,plan
    const api=async args=>{
      actions.push(args.action)
      if(args.action==='propose'){plan=normalize(args.plan);throw Error('Test: stop before proposal')}
      return data
    }
    await renderer.act(async()=>{app=renderer.create(React.createElement(Panel,{React,h:React.createElement,lang:'en',api,teamTemplate}))})
    t.after(()=>renderer.act(async()=>app.unmount()))
    const press=label=>renderer.act(async()=>app.root.findAllByType('button').find(b=>b.children.includes(label)).props.onClick())
    const change=(kind,i,value)=>renderer.act(async()=>app.root.findAllByType(kind)[i].props.onChange({target:{value,checked:value}}))
    await change('textarea',0,'Notes')
    if(mode==='sequential')await change('select',1,'1')
    await press('Load team template')
    assert.deepEqual(actions,['list'])
    if(mode==='parallel')await change('input',0,true)
    await press('Confirm load')
    assert.match(app.root.findByProps({role:'alert'}).children[0],/Role unavailable/)
    assert.equal(app.root.findAllByType('textarea')[1].props.value,'')
    data.roles=[{id:'r',name:'Researcher',version:2}]
    await press('Confirm load')
    assert.deepEqual(actions,['list','catalog','catalog','catalog'])
    await press('Review plan')
    assert.equal(actions.at(-1),'propose')
    assert.equal(plan.material,'Notes')
    assert.deepEqual(plan.steps.map(x=>x.instruction),mode==='parallel'?['Read 1','Read 2']:['Read 5','Read 6'])
    assert.deepEqual(plan.steps[1].after,mode==='parallel'?[]:['s1'])
    assert.ok(plan.steps.every(s=>s.roleId==='r' && s.material===(mode==='parallel') && s.kind===(mode==='parallel'?'review':'work') && !s.share.length))
  }
})

// Resolve CSS colors through the browser (including color-mix), then apply WCAG luminance.
function audit() {
  const overflow=[]
  for(const el of document.querySelectorAll('body,main,section,fieldset,.wsx-stack,.wsx-row,.dshws-next-grid,.dshws-next-head,button,summary,label')) {
    if(el.clientWidth && el.scrollWidth>el.clientWidth+1 && !el.closest('.wsf-map')) overflow.push([el.className||el.tagName,el.scrollWidth-el.clientWidth])
  }
  const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true})
  const luminance=value=>{
    ctx.fillStyle=value;ctx.fillRect(0,0,1,1)
    const [r,g,b]=Array.from(ctx.getImageData(0,0,1,1).data,c=>c/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
    return .2126*r+.7152*g+.0722*b
  }
  const ratio=(a,b)=>(Math.max(a,b)+.05)/(Math.min(a,b)+.05)
  const measure=(kind,background)=>{
    const sample=document.createElement('div')
    sample.style.color=`var(--hall-${kind})`; sample.style.backgroundColor=`var(--hall-${background})`
    // The role detail has a real header, not the old wizard toolbar. Sample
    // inside the displayed panel so it inherits the same semantic tokens.
    const scope=document.querySelector('[data-role-detail] > header') || document.querySelector('.dshws-next-head')
    if(!scope)throw Error('No visible panel header to sample')
    scope.append(sample)
    const computed=getComputedStyle(sample)
    const contrast=ratio(luminance(computed.color),luminance(computed.backgroundColor))
    sample.remove();return contrast
  }
  return {overflow,body:Math.min(...['base','surface','control'].flatMap(bg=>['text','muted','danger'].map(fg=>measure(fg,bg)))),primary:measure('on-blue','blue'),focus:measure('ring','surface')}
}

test('isolated Chromium: bilingual, light/dark, keyboard and container reflow',{skip:!process.env.DSH_TEST_BROWSER},async t=>{
  const {chromium}=require(process.env.DSH_TEST_BROWSER)
  const browser=await chromium.launch({executablePath:process.env.DSH_TEST_CHROME||undefined,headless:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({reducedMotion:'reduce',deviceScaleFactor:2,viewport:{width:1280,height:800}})
  await page.route('**/*',route=>route.abort())
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
  // The test mounts only one panel. Give full-page capture the panel's entire scroll height.
  await page.setContent(`<!doctype html><style>${shell}\nhtml,body{height:auto;overflow:visible}\n${css}\n${theme}</style><main class="dshws-root"><div class="dshws-hall"><section class="wsx wsx-stack dshws-next dshws-next-studio"></section></div></main>`)
  for(const name of ['react','react-dom']) await page.addScriptTag({path:join(dirname(require.resolve(name)),'umd',`${name}.development.js`)})
  await page.evaluate(()=>{window.root=ReactDOM.createRoot(document.querySelector('section'))})
  // The current editor is part of the shipped classic factory. Expose its
  // real entry, not a duplicate form or the retired resource-picker shim.
  await page.evaluate(()=>{
    window.__ModuleLoader__={load:m=>{window.roleUI=m.factory(name=>({react:React,'react-dom':ReactDOM})[name])}}
    window.roleRequests=[]
    window.fetch=async(url,opts)=>{
      const body=JSON.parse(opts.body);window.roleRequests.push([url,body.action])
      if(url!=='/dsh-isolated-workspaces/roles'||body.action!=='list')throw Error('Unexpected transport: '+url)
      return Response.json(window.roleCatalog)
    }
  })
  await page.addScriptTag({content:read('lib/client.js').replace(/return \{\s+name: PLUGIN_ID,/,'return {store,RoleLibrary,')})
  assert.equal(await page.evaluate(()=>typeof window.roleUI.RoleLibrary),'function')
  let count=0
  for(const key of panels) for(const lang of ['zh','en']) {
    const source=key==='roles'?'':'data:text/javascript;base64,'+Buffer.from(read(pathFor(key))).toString('base64')
    await page.evaluate(async({key,lang,source,data,hall})=>{
      document.documentElement.lang=lang
      const parent=document.querySelector('main > .dshws-hall > section')
      parent.className=hall?'dshws-next dshws-next-stack':'wsx wsx-stack dshws-next dshws-next-studio'
      if(key==='roles'){
        window.roleCatalog=data
        window.roleUI.store.set({mode:'main',lang})
        ReactDOM.flushSync(()=>window.root.render(React.createElement(window.roleUI.RoleLibrary,{key:key+lang})))
      }else{
        const {default:Panel}=await import(source)
        ReactDOM.flushSync(()=>window.root.render(React.createElement(Panel,{key:key+lang,lang,React,h:React.createElement,spaceId:'ws-a',api:async()=>data})))
      }
    },{key,lang,source,data:fixtures(lang)[key],hall:hallKeys.has(key)})
    if(key==='roles'){
      const en=lang==='en'
      await page.getByRole('button',{name:en?'New role':'新建角色',exact:true}).click({timeout:4000})
      const editor=page.locator('[data-role-detail]')
      await editor.getByRole('heading',{name:en?'New role':'新建角色',exact:true}).waitFor({timeout:3000})
      await editor.locator('[name=name]').fill(en?'Research reviewer':'调研评审员')
      await editor.locator('[name=prompt]').fill(en?'Compare independent sources and report discrepancies.':'比较独立来源并列出不一致之处。')
      await editor.getByText(en?'Experience, references and suggestions':'经验、参考索引与建议',{exact:true}).click()
      await editor.locator('[name=skills]').fill('review, optional-skill')
      await editor.locator('[name=flows]').fill('source-check')
      assert.equal(await editor.locator('[data-use-main],[name=modelPreference],[name=presetId],[name=requiredGroups],[name=routes]').count(),0)
      assert.ok(await editor.getByRole('button',{name:en?'Create role':'创建角色',exact:true}).isEnabled())
      assert.equal(await editor.locator('input:required,textarea:required').count(),2)
    }else await page.locator('.dshws-next-head').first().waitFor({timeout:3000})
    if(key==='flows') await page.locator('.wsx-choice').click()
    if(key==='teams') await page.locator('select').nth(1).selectOption('ws-a')
    if(key==='subscriptions') await page.locator('.wsx-sub-row').first().click()
    if(key==='doctor') await page.locator('.dshws-next-row input[type=checkbox]').first().check({timeout:3000})
    await page.evaluate(()=>document.activeElement.blur())
    await page.keyboard.press('Tab')
    const focus=await page.evaluate(()=>({inPanel:!!document.activeElement.closest('main'),outline:getComputedStyle(document.activeElement).outlineWidth}))
    assert.equal(focus.inPanel,true,key);assert.equal(focus.outline,'2px',key)
    await page.evaluate(()=>document.activeElement.blur())
    await page.mouse.move(0,0)
    for(const scheme of ['light','dark']) for(const width of [1280,768,375]) {
      await page.setViewportSize({width,height:width===768?700:800})
      await page.emulateMedia({colorScheme:scheme,reducedMotion:'reduce'})
      await page.evaluate(()=>window.scrollTo(0,0))
      const label=`${key}-${lang}-${scheme}-${width}`
      const res=await page.evaluate(audit)
      if(!count||count===3)t.diagnostic(`${scheme} ${JSON.stringify(res)}`)
      if(process.env.DSH_TEST_SHOTS) await page.screenshot({path:join(process.env.DSH_TEST_SHOTS,label+'.png'),fullPage:true})
      assert.deepEqual(res.overflow,[],label)
      assert.ok(res.body>=4.5 && res.primary>=4.5 && res.focus>=3,label+' '+JSON.stringify(res))
      count++
    }
  }
  t.diagnostic(`Checked ${count} panel variants`)
  assert.equal(count,panels.length*2*2*3)
  assert.deepEqual(await page.evaluate(()=>window.roleRequests),Array.from({length:2},()=>['/dsh-isolated-workspaces/roles','list']))
  assert.deepEqual(errors,[])
})
