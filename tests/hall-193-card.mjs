// Exercise the actual client, with no profile, browser, host or network access.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import React from 'react'
import { act, create } from 'react-test-renderer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const require = createRequire(import.meta.url)
const text = n => typeof n === 'string' ? n : n.children.map(text).join('')
const binding = spaceId => ({ spaceId, mode:'independent', enabled:true, status:'active' })
const catalog = {
  ok:true,
  spaces:[{id:'lab',name:'Review'}, {id:'art',name:'Review'}],
  rows:[
    { id:'main:mcp:z', sourceId:'main', name:'Zulu', kind:'mcp', version:'v32', enabled:true, visibility:'public', bindings:[binding('lab')] },
    { id:'main:skill:b', sourceId:'main', name:'Beta', kind:'skill', enabled:true, visibility:'public', bindings:[binding('art'),binding('main')] },
    { id:'pool:mcp:z', sourceId:'pool', name:'Zulu', kind:'mcp', enabled:false, visibility:'public', status:'offline', bindings:[] },
    { id:'pool:plugin:a', sourceId:'pool', name:'Alpha', kind:'plugin', enabled:true, visibility:'public', pending:{version:'3'}, bindings:[] },
    { id:'art:tool:y', sourceId:'art', name:'Yankee', kind:'tool', visibility:'private', bindings:[] },
  ],
  connectors:[{rowId:'main:mcp:z',server:'Zulu',state:'failed'}],
}

async function mount(t, {standalone=false, lang='en', local=false}={}) {
  let factory, view
  const requests=[], focus=[]
  const window={
    __ModuleLoader__:{load:m=>{ factory=m.factory }}, __DSH_INDEPENDENT_HALL__:standalone,
    localStorage:{getItem:()=>null,setItem(){}}, addEventListener(){},removeEventListener(){},
  }
  const request = async (route,body) => {
    requests.push([route,body])
    if(route==='/resource-center')return catalog
    if(route==='/pool-install' && body?.action==='search')return {ok:true,more:body.page===1&&body.query!=='none',items:body.query==='none'?[]:Array.from({length:body.page===2?2:11},(_,i)=>({name:'item-'+i}))}
    if(route==='/pool-install' && body?.action==='versions')return {ok:true,versions:['2.1.0','1.3.0']}
    if(route==='/catalog')return {templates:[],plugins:[],models:[],skills:[],mcp:{servers:[],tools:[]}}
    if(route==='/spaces')return {spaces:[]}
    return {ok:true}
  }
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/, 'return { store, WorkspaceHallMain, ResourceCenterPanel,'),{
    window, console, navigator:{language:lang==='en'?'en-US':'zh-CN'}, clearTimeout,
    setTimeout:(...args)=>setTimeout(...args).unref(),
    fetch:async(url,init)=>Response.json(await request(url.replace('/dsh-isolated-workspaces',''),init?.body?JSON.parse(init.body):undefined)),
  })
  const {store,WorkspaceHallMain,ResourceCenterPanel}=factory(require)
  store.set({lang})
  const content=local?React.createElement(ResourceCenterPanel,{spaceId:'lab',request}):React.createElement(WorkspaceHallMain)
  await act(async()=>{
    view=create(content,{createNodeMock:el=>({focus(){focus.push(el.props['data-hall-resources']?'card':'other')}})})
  })
  t.after(async()=>{await act(async()=>{view.unmount()})})
  const all=props=>view.root.findAllByProps(props)
  const get=props=>view.root.findByProps(props)
  const click=async props=>{
    const button=get(props)
    assert.equal(button.type,'button');assert.ok(!button.props.disabled)
    await act(async()=>{await button.props.onClick()})
  }
  const change=(props,value)=>act(async()=>{get(props).props.onChange({target:{value}})})
  const rows=()=>view.root.findAllByType('article').map(n=>n.props['data-rc-row']).filter(Boolean)
  return {store,requests,focus,all,get,click,change,rows,
    action:(key,extra={})=>click({'data-rc-action':key,...extra}),
    filter:(key,value)=>change({'data-rc-filter':key},value),
  }
}

test('one native resource card after Settings in both halls; back restores focus',async t=>{
  for(const standalone of [false,true]){
    const ui=await mount(t,{standalone,lang:standalone?'zh':'en'})
    const card=ui.get({'data-hall-resources':true})
    const first=ui.all({className:'dshws-cards'})[0]
    assert.equal(ui.all({'data-hall-resources':true}).length,1)
    assert.equal(first.children.at(-3).props['data-hall-settings'],true)
    assert.ok(first.children.at(-2)===card)
    assert.equal(first.children.at(-1).props['data-hall-lab'],true)
    assert.equal(card.props.type,'button');assert.equal(card.props.className,'dshws-card')
    assert.match(text(card),standalone?/资源管理中心/:/Resource Center/)
    assert.equal(ui.get({className:'dshws-topbar'}).findAllByProps({'data-hall-resources':true}).length,0)
    assert.equal(ui.requests.some(([route])=>route==='/resource-center'),false)
    await ui.click({'data-hall-resources':true})
    assert.equal(ui.store.state.hallSubView,'resources')
    assert.equal(ui.get({'data-rc-root':true}).props['data-view'],'pool')
    assert.equal(ui.get({'data-rc-view':'pool'}).props['aria-pressed'],true)
    assert.deepEqual(ui.rows(),['pool:plugin:a'])
    const back=ui.all({className:'dshws-btn dshws-btn-sm'}).find(n=>/返回大厅|Back to Workspace Hall/.test(text(n)))
    await act(async()=>{back.props.onClick()})
    assert.equal(ui.focus.at(-1),'card')
    assert.equal(ui.store.state.hallSubView,'home')
  }
  assert.match(source,/const page=\[[^\]]*'resources'[^\]]*\]\.includes\(subView\)/)
})

test('local filters: terms across fields, same-name instance IDs, alerts, pending and stable sort',async t=>{
  const ui=await mount(t,{local:true})
  assert.equal(ui.all({'data-rc-action':'open-pool-install'}).length,0)
  await ui.click({'data-rc-view':'all'})
  assert.equal(ui.get({'data-rc-view':'all'}).props['aria-pressed'],true)
  await ui.change({'data-rc-search':true},'  ZULU    review  v32 ')
  assert.deepEqual(ui.rows(),['main:mcp:z'])
  await ui.action('clear-filters')
  await ui.filter('target','art')
  assert.deepEqual(ui.rows(),['main:skill:b'])
  await ui.filter('source','pool')
  assert.deepEqual(ui.rows(),[])
  await ui.action('clear-filters')
  const states=ui.get({'data-rc-filter':'status'})
  assert.match(text(states),/Needs attention \(1\)/)
  for(const [status,ids] of [['attention',['main:mcp:z']],['disabled',['pool:mcp:z']],['pending',['pool:plugin:a']],['bound',['main:mcp:z','main:skill:b']]]){
    await ui.filter('status',status);assert.deepEqual(ui.rows(),ids)
  }
  await ui.change({'data-rc-sort':true},'bindings')
  assert.deepEqual(ui.rows(),['main:skill:b','main:mcp:z'])
  await ui.filter('status','all');await ui.change({'data-rc-sort':true},'name')
  assert.equal(ui.rows()[0],'pool:plugin:a')
  await ui.action('clear-filters')
  assert.deepEqual(ui.rows(),catalog.rows.map(r=>r.id))
  assert.deepEqual(ui.requests,[['/resource-center',undefined]])
})

test('source confirmation states the full scope without a target roster; navigation invalidates it',async t=>{
  const ui=await mount(t)
  await ui.click({'data-hall-resources':true})
  await ui.click({'data-rc-view':'spaces'})
  await ui.filter('target','lab')
  assert.deepEqual(ui.rows(),['main:mcp:z'])
  assert.match(text(ui.get({'data-rc-source-scope':'main'})),/outside these filters: 1/)
  await ui.action('source-toggle',{'data-rc-source':'main'})
  const message=text(ui.get({'data-rc-confirm':'source:main'}))
  assert.match(message,/Visible resources: 2/)
  assert.match(message,/entire source, not just filtered results/)
  assert.match(message,/Independent copies stay unchanged/)
  assert.doesNotMatch(message,/Review|\(art\)|\(lab\)|Visible attachments/)
  await ui.filter('status','enabled')
  assert.equal(ui.all({'data-rc-confirm':'source:main'}).length,0)
  assert.ok(!ui.requests.some(([route,body])=>route==='/resource-center' && body))
})

test('expand public pool search locally and distinguish no results from not searched',async t=>{
  const ui=await mount(t)
  await ui.click({'data-hall-resources':true});await ui.action('open-pool-install')
  const matches=()=>ui.all({'data-rc-action':'pool-select-source'}).length
  assert.equal(ui.all({'data-rc-pool-count':true}).length,0)
  await ui.action('pool-search');assert.equal(matches(),8)
  await ui.action('pool-more');assert.equal(matches(),11)
  assert.equal(ui.requests.filter(([r])=>r==='/pool-install').length,1)
  await ui.action('pool-next');assert.equal(matches(),2)
  await ui.change({'data-rc-pool-field':'source'},'demo')
  await ui.action('pool-versions');await ui.change({'data-rc-releases':true},'1.3.0')
  assert.equal(ui.get({'data-rc-pool-field':'version'}).props.value,'1.3.0')
  await ui.change({'data-rc-pool-field':'source'},'other');assert.equal(ui.all({'data-rc-releases':true}).length,0)
  await ui.change({'data-rc-pool-field':'query'},'none');assert.equal(matches(),0)
  await ui.action('pool-search')
  assert.match(text(ui.get({'data-rc-pool-count':true})),/No matches/)
})
