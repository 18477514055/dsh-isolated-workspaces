// Both entry points, same production editor. A local response adapter records
// requests, including reads; it does not start a Host or change an actual profile.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {runInNewContext} from 'node:vm'
import React from 'react'
import {act,create} from 'react-test-renderer'
import {newPolicy} from '../lib/instance-policy.js'

globalThis.IS_REACT_ACT_ENVIRONMENT=true
const source=readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
const require=createRequire(import.meta.url)
const sections=['overview','policy','models','plugins','mcp','skills','local','tools','dirs','context','data','resources','transition','environment','about']
const id='ws-target'
function fixture(){
  const requests=[], launches=[]
  const record={id,name:'Example',primaryDir:'D:\\folder',extraDirs:[],allowedGroups:['plugin:*','mcp:keep'],isolationMode:'normal',
    models:{allowed:[],defaultModel:null,allowSubagentOtherModels:false,subagentAllowedModels:[]},plugins:[],sharedPluginData:[],allowedSkills:[],allowedLocalTools:[],
    envKeys:['KEEP'],instancePolicy:newPolicy(),context:{spacePrompt:'base'},webPort:0}
  const state={record,providers:[],failed:false}
  let factory,view
  const window={__ModuleLoader__:{load:m=>factory=m.factory},addEventListener(){},removeEventListener(){},
    localStorage:{getItem(){return null}},dshHallShell:{kind:'hall',main:async action=>{launches.push(action);return {ok:true,state:'running'}}}}
  const respond=(route,body)=>{
    requests.push({route,body})
    if(route==='/spaces')return {ok:true,spaces:[{id:'ws-another',name:'Not selected'},record]}
    if(route==='/space-info')return {ok:true,spaceId:id,record}
    if(route==='/main-catalog'||route==='/catalog')return {ok:true,models:[{provider:'p',id:'model',name:'Editor'}],templates:[],plugins:[]}
    if(route==='/workspace-settings?id='+id)return {ok:true,record,companions:{}}
    if(route==='/workspace-settings'){
      if(state.failed)return {ok:false,error:'Fixture rejected write'}
      Object.assign(record,body.patch)
      return {ok:true,record,companions:{},live:false,needsReload:false}
    }
    if(route==='/space-providers')return {ok:true,providers:state.providers}
    if(route==='/space-providers/delete'){
      state.providers=[];record.models.allowed=[];record.models.defaultModel=null
      return {ok:true,deleted:body.providerId,needsReload:true}
    }
    if(route==='/instance-policy')return {ok:true,policy:newPolicy()}
    return {ok:true}
  }
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/,'return {store,SpaceSettingsPanel,DetailsWorkspaceView,MainInstanceEditor,'),{
    window,console,navigator:{language:'zh-CN'},clearTimeout,setTimeout:(...args)=>setTimeout(...args).unref(),
    fetch:async(url,init)=>Response.json(respond(url.slice('/dsh-isolated-workspaces'.length),init.body?JSON.parse(init.body):undefined)),
  })
  const api=factory(require)
  const open=async(local=false,main=false)=>{
    api.store.set({mode:local?'space':'main',spaceInfo:local?{spaceId:id,record}:null,selectedDetailId:main?'main':id,spaces:[{id:'ws-another'},record]})
    await act(async()=>{view=create(React.createElement(local?api.SpaceSettingsPanel:api.DetailsWorkspaceView))})
  }
  const close=()=>act(async()=>{view.unmount()})
  const find=props=>view.root.findByProps(props)
  const button=label=>view.root.findAllByType('button').find(b=>b.children.includes(label))
  const click=async item=>{
    const el=typeof item==='string'?button(item):find(item)
    assert.ok(el && !el.props.disabled,JSON.stringify(item))
    await act(async()=>{await el.props.onClick()})
  }
  const fields=()=>view.root.findAllByProps({className:'ws2-field'}).map(n=>n.find(x=>['input','textarea'].includes(x.type)))
  const edit=(node,value)=>act(async()=>{node.props.onChange({target:{value}})})
  const nav=section=>click({'data-section':section})
  const saves=()=>requests.filter(r=>r.route==='/workspace-settings').map(x=>x.body)
  return {state,requests,launches,open,close,find,click,button,edit,fields,nav,saves,api,
    order:()=>view.root.findAllByType('button').map(n=>n.props['data-section']).filter(Boolean),text:()=>JSON.stringify(view.toJSON())}
}

for(const local of [false,true])test(`one editor (${local?'workspace':'hall'}): section changes keep the draft, only changed fields save, leaving drops edits`,async t=>{
  const f=fixture();await f.open(local);t.after(f.close)
  assert.deepEqual(f.order(),sections)
  assert.equal(f.find({'data-section':'overview'}).props['aria-current'],'page')
  assert.equal(f.fields()[0].props.value,'Example')
  await f.edit(f.fields()[0],'Changed')
  assert.equal(f.button('增量套用模板').props.disabled,true)
  await f.nav('dirs');await f.edit(f.fields()[1],' D:\\data \r\n \nD:\\notes\nD:\\data\n')
  await f.nav('overview');assert.equal(f.fields()[0].props.value,'Changed')
  assert.deepEqual(f.saves(),[])
  f.state.record.keepAlive=true // another writer changed an unrelated key
  f.state.failed=true;await f.click({'data-ws-save':true})
  assert.match(f.text(),/Fixture rejected write/);assert.equal(f.fields()[0].props.value,'Changed')
  f.state.failed=false;await f.click({'data-ws-save':true})
  assert.equal(f.saves().length,2)
  assert.deepEqual(f.saves()[1],{id,patch:{name:'Changed',extraDirs:['D:\\data','D:\\notes']}})
  assert.equal(f.find({'data-ws-save':true}).props.disabled,true)
  assert.equal(f.state.record.keepAlive,true);assert.match(f.text(),/运行效果待验证/)
  await f.edit(f.fields()[0],'Never save');await f.close();await f.open(!local)
  assert.equal(f.fields()[0].props.value,'Changed');assert.deepEqual(f.order(),sections)
  assert.equal(f.saves().length,2);assert.deepEqual(f.launches,[])
  assert.ok(!f.requests.some(r=>/\/spaces\/(start|reload)|\/space-reload/.test(r.route)))
})

test('staging a new environment variable then removing it is a no-op; existing deletion is reversible',async t=>{
  const f=fixture();await f.open();t.after(f.close)
  await f.nav('environment')
  await f.edit(f.fields()[0],'TEMP_NAME');await f.edit(f.fields()[1],'new value');await f.click('加入本次修改')
  assert.equal(f.find({'data-ws-save':true}).props.disabled,false)
  await act(async()=>f.find({className:'ws2-section'}).findAllByType('button').filter(n=>n.children.includes('移除')).at(-1).props.onClick())
  assert.equal(f.find({'data-ws-save':true}).props.disabled,true)
  await f.click('移除');await f.click('撤回移除');assert.equal(f.find({'data-ws-save':true}).props.disabled,true)
  assert.deepEqual(f.saves(),[])
})

test('provider removal is separate, disabled while a draft exists, and refreshes the editable allowlist',async t=>{
  const f=fixture(), model='private/model'
  f.state.providers=[{id:'private',models:[{id:'model',name:'Only here'}]}]
  Object.assign(f.state.record.models,{allowed:[model],defaultModel:model})
  await f.open(true);t.after(f.close)
  await f.edit(f.fields()[0],'Pending');await f.nav('models')
  assert.match(f.text(),/Only here/)
  assert.equal(f.find({className:'ws2-provider-guard'}).props.disabled,true)
  await act(async()=>{f.button('删除').props.onClick()})
  assert.equal(f.requests.some(r=>r.route==='/space-providers/delete'),false)
  await f.click({'data-ws-discard':true});await f.click('删除')
  assert.deepEqual(f.requests.filter(r=>r.route==='/space-providers/delete').map(r=>r.body),[{providerId:'private'}])
  assert.doesNotMatch(f.text(),/private\/model|Only here/)
  assert.equal(f.requests.filter(r=>r.route==='/workspace-settings?id='+id).length,2)
  await f.click('全选/反选本组');await f.click({'data-ws-save':true})
  assert.deepEqual(f.saves()[0].patch.models.allowed,['p/model'])
})

test('standalone hall does not request unavailable main context or start main without a click',async t=>{
  const f=fixture();await f.open(false,true);t.after(f.close)
  await f.click('上下文与用户指令')
  assert.equal(f.requests.some(r=>r.route.startsWith('/context/')),false)
  assert.deepEqual(f.launches,[])
  await f.click('打开主界面');assert.deepEqual(f.launches,['start'])
})
