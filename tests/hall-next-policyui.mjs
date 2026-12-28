// Exercise the shipped classic client and the real CompanionFields. Only host
// transport, app state, and unrelated overview operations are fixtures.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import React from 'react'
import {act,create} from 'react-test-renderer'
import {newPolicy,policyOf,policyPatch} from '../lib/instance-policy.js'

globalThis.IS_REACT_ACT_ENVIRONMENT=true
const read=file=>fs.readFileSync(new URL(file,import.meta.url),'utf8').replaceAll('\r\n','\n')
const client=read('../lib/client.js'), fragment=read('../tools/instance-panel.inc').trim()
const h=React.createElement
const installed={hub:{id:'dsh-session-axis',available:true,version:'2.4.0'},ledger:{id:'dsh-ledger-memory',available:true,version:'1.10.0'}}
function block(first,next){
  const begin=client.indexOf(`function ${first}(`),end=client.indexOf(`function ${next}(`,begin)
  assert.ok(begin>=0 && end>begin,`missing shipped block ${first} → ${next}`)
  return client.slice(begin,end)
}
function load(lang='zh',host={}){
  const first=client.indexOf(fragment)
  assert.ok(first>=0 && first===client.lastIndexOf(fragment),'packaged panel must match the single assembled client fragment')
  const store={state:{lang,spaces:[],...host.state},set:patch=>Object.assign(store.state,patch)}
  const deps={h,React,store,roleText:(zh,en)=>lang==='en'?en:zh,window:{__DSH_INDEPENDENT_HALL__:true},
    panelRequest:host.request,useWsStore:()=>store.state,refreshSpaceInfo:()=>{},refreshMainData:()=>{},WorkspaceOperations:()=>null}
  const source=[client.slice(first,first+fragment.length),block('roleButton','roleNote'),block('CompanionFields','SettingsChoice'),
    block('validWebPort','WorkspaceOperations'),block('MainInstanceEditor','SpaceSettingsPanel'),block('settingsDiff','SessionQuickTools'),
    'return {PolicyFields,InstancePolicyPanel,MainInstanceEditor,WorkspaceEditor,CreationChooser,CompanionFields,policyFieldsValue,policyFieldsPatch}'].join('\n')
  return new Function(...Object.keys(deps),source)(...Object.values(deps))
}
const txt=view=>JSON.stringify(view.toJSON())
async function mount(t,element){
  let view
  await act(async()=>{view=create(element)})
  t.after(async()=>{await act(async()=>{view.unmount()})})
  return view
}
const by=(v,key,value)=>v.root.findByProps({[key]:value})
const feature=(v,k)=>by(v,'data-feature',k)
const companion=(v,k)=>by(v,'data-companion',k)
const action=(v,k)=>by(v,'data-policy-action',k)
const tier=(v,k,val)=>v.root.find(n=>n.type==='button' && n.props['data-policy']===k && n.props['data-value']===val)
const click=async node=>{assert.ok(!node.props.disabled);await act(async()=>{await node.props.onClick()})}
const change=async (node,v)=>{assert.ok(!node.props.disabled);await act(async()=>{node.props.onChange({target:typeof v==='boolean'?{checked:v}:{value:v}})})}
const save=v=>by(v,'data-action','save-policy')

function server(record,companions=installed){
  const state={calls:[],record,companions}
  state.request=async function(route,body){
    state.calls.push({route,body:structuredClone(body),argc:arguments.length})
    assert.equal(route,'/instance-policy')
    if(state.fail){const err=state.fail;state.fail=null;throw Error(err)}
    if(body) {
      if(state.noReceipt)return {ok:true}
      if(state.gate)await state.gate
      state.record={...state.record,...policyPatch(state.record,body.instancePolicy)}
    }
    return {ok:true,policy:policyOf(state.record),isolationMode:state.record.isolationMode,companions:state.companions,needsReload:!!body}
  }
  return state
}

test('shipped controlled editor: pure defaults, independent masks, no request or write on mount',async t=>{
  const {InstancePolicyPanel}=load(), emissions=[],requests=[]
  const props={spaceId:'ws-a',companions:installed,request:(...args)=>requests.push(args),onChange:next=>emissions.push(next)}
  const view=await mount(t,h(InstancePolicyPanel,props))
  const render=async()=>{await act(async()=>{view.update(h(InstancePolicyPanel,{...props,initial:emissions.at(-1)}))})}
  assert.equal(emissions.length,0);assert.deepEqual(requests,[])
  assert.equal(tier(view,'outbound','manage').props['aria-pressed'],true)
  assert.equal(tier(view,'inbound','open').props['aria-pressed'],true)
  assert.equal(action(view,'showStatus').props.checked,true)
  for(const k of ['guide','context','roles','knowledge','flows','preferences']) assert.equal(feature(view,k).props.checked,k==='guide')
  for(const k of ['gate','preset'])assert.equal(feature(view,k).props.value,'off')
  for(const k of ['hub','ledger'])assert.equal(companion(view,k).props.checked,false)
  await change(feature(view,'context'),true)
  assert.deepEqual(emissions[0],newPolicy({features:{context:true}}))
  assert.equal(feature(view,'context').props.checked,false,'parent must accept each edit')
  await render();await change(feature(view,'gate'),'auto');await render()
  await change(action(view,'outbound-main'),false);await render()
  assert.equal(action(view,'outbound-spaces').props.checked,true);assert.equal(action(view,'outbound-pool').props.checked,true)
  assert.equal(by(view,'data-customized','outbound').children.join(''),'已自定义')
  await click(tier(view,'inbound','protected'));await render()
  assert.equal(action(view,'outbound-main').props.checked,false);assert.equal(action(view,'inbound-settings').props.disabled,true)
  await click(tier(view,'outbound','collab'));await render()
  assert.deepEqual(emissions.at(-1).outboundActions,{main:true,pool:true,collab:true,spaces:false})
  assert.equal(emissions.at(-1).inbound,'protected');assert.equal(emissions.at(-1).inboundOrigin,'manual')
  await click(tier(view,'outbound','self'));await render()
  assert.ok(Object.values(emissions.at(-1).outboundActions).every(v=>v===false))
  assert.equal(emissions.at(-1).features.context,true);assert.equal(emissions.at(-1).features.gate,'auto')
  assert.equal(emissions[0].features.gate,'off');assert.equal(emissions.length,6);assert.deepEqual(requests,[])
  assert.equal(view.root.findAllByProps({'data-action':'save-policy'}).length,0)
})

test('legacy isolated policy: preserve unknown provenance, failed save retains edits, retry sends only changed fields',async t=>{
  const {InstancePolicyPanel}=load(), state=server({id:'ws-legacy',isolationMode:'isolated',instancePolicy:{outbound:'collab',inbound:'open',
    features:{guide:true,context:true,gate:'auto',ledger:'builtin',hub:'auto',preset:'auto',roles:true,knowledge:true,flows:true,preferences:true}}})
  const view=await mount(t,h(InstancePolicyPanel,{spaceId:state.record.id,request:state.request}))
  assert.deepEqual(state.calls,[{route:'/instance-policy',body:undefined,argc:1}]);assert.match(txt(view),/沿用旧设置/)
  assert.equal(tier(view,'outbound','collab').props['aria-pressed'],true);assert.equal(tier(view,'inbound','open').props['aria-pressed'],true)
  assert.equal(action(view,'showStatus').props.checked,true)
  for(const k of ['hub','ledger'])assert.equal(companion(view,k).props.checked,true)
  assert.equal(feature(view,'gate').props.value,'auto');assert.equal(save(view).props.disabled,true)
  await change(feature(view,'context'),false);await click(tier(view,'outbound','self'))
  state.fail='mock save failure';await click(save(view))
  assert.equal(by(view,'role','alert').children.join(''),'mock save failure');assert.equal(save(view).props.disabled,false)
  assert.equal(feature(view,'context').props.checked,false);assert.equal(tier(view,'outbound','self').props['aria-pressed'],true)
  assert.equal(state.record.instancePolicy.features.context,true);assert.match(txt(view),/沿用旧设置/)
  state.record.instancePolicy.features.flows=false // independent change through another entry point
  await click(save(view))
  const delta={instancePolicy:{features:{context:false},outbound:'self',outboundActions:{main:false,pool:false,spaces:false,collab:false}}}
  assert.deepEqual(state.calls[1].body,delta);assert.deepEqual(state.calls[2].body,delta)
  assert.equal(state.record.instancePolicy.inboundOrigin,'legacy');assert.equal(feature(view,'flows').props.checked,false)
  assert.match(txt(view),/沿用旧设置/);assert.match(by(view,'role','status').children.join(''),/已保存/)
  assert.equal(save(view).props.disabled,true)
  await click(tier(view,'inbound','protected'));await click(save(view))
  assert.equal(state.record.instancePolicy.inboundOrigin,'manual');assert.doesNotMatch(txt(view),/沿用旧设置/)
})

test('main entry has no role or direction controls; real companion switches require availability and save independently',async t=>{
  const state=server({id:'main',instancePolicy:{features:{roles:true,context:true,hub:'external',ledger:'external',gate:'builtin'}}},
    {hub:installed.hub,ledger:{available:false,reason:'unverified'}})
  const {MainInstanceEditor}=load('zh',state), view=await mount(t,h(MainInstanceEditor))
  assert.equal(by(view,'data-panel','instance-policy').props['data-main'],'true')
  assert.match(txt(view),/主界面功能/);assert.match(txt(view),/安装来源待核验/)
  assert.equal(view.root.findAll(n=>n.props['data-policy'] || n.props['data-policy-action'] || n.props['data-feature']==='roles').length,0)
  assert.equal(companion(view,'hub').props.checked,true);assert.equal(companion(view,'hub').props.disabled,false)
  assert.equal(companion(view,'ledger').props.checked,false);assert.equal(companion(view,'ledger').props.disabled,true)
  const link=view.root.findByType('a');assert.match(link.props.href,/dsh-ledger-memory/);assert.match(link.props.rel,/noopener/)
  await change(companion(view,'hub'),false);await change(feature(view,'gate'),'auto');await change(feature(view,'context'),false)
  assert.equal(state.calls.length,1);await click(save(view))
  assert.deepEqual(state.calls[1].body,{instancePolicy:{features:{gate:'auto',context:false,hub:'off'}}})
  assert.equal(state.record.instancePolicy.features.roles,false);assert.equal(state.record.instancePolicy.features.ledger,'external')
  assert.equal(save(view).props.disabled,true);assert.match(by(view,'role','status').children.join(''),/重载/)
})

test('English controlled view: native labels, pressed buttons and no Chinese copy; changing one direction keeps previous inbound source',async t=>{
  const {PolicyFields}=load('en'), changes=[]
  const view=await mount(t,h(PolicyFields,{value:policyOf({id:'ws-old'}),companions:installed,onChange:p=>changes.push(p)}))
  for(const word of ['Outbound','Inbound','Advanced permissions','Self only','Allow collaboration','Allow management','Tool gate','Session Axis','Project ledger','Previous settings retained']) assert.ok(txt(view).includes(word),word)
  assert.doesNotMatch(txt(view),/[\u3400-\u9fff]/)
  const buttons=view.root.findAll(n=>n.type==='button' && n.props['data-policy'])
  assert.equal(buttons.length,6);assert.equal(buttons.filter(n=>n.props['aria-pressed']).length,2)
  for(const button of buttons){assert.equal(button.props.type,'button');assert.equal(typeof button.props['aria-pressed'],'boolean');assert.equal(typeof button.props.onClick,'function')}
  const controls=view.root.findAll(n=>n.type==='input'||n.type==='select')
  const labs=action(view,'labsEnabled')
  assert.equal(controls.length,18)
  assert.equal(controls.filter(n=>n.props['data-policy-action']!=='labsEnabled').length,17)
  assert.equal(labs.props.type,'checkbox');assert.equal(labs.props.checked,true);assert.equal(labs.props.disabled,false)
  assert.match(labs.parent.findByType('span').children.join(''),/Manage labs/)
  for(const control of controls){assert.equal(control.parent.type,'label');assert.ok(control.parent.children.length>1);assert.equal(typeof control.props.onChange,'function')}
  assert.equal(view.root.findByType('details').findByType('summary').children.join(''),'Advanced permissions')
  await click(tier(view,'outbound','self'));assert.equal(changes[0].legacy,false);assert.equal(changes[0].inboundOrigin,'legacy')
  await change(labs,false);assert.equal(changes[1].labsEnabled,false)
  assert.deepEqual(changes[1].outboundActions,{main:true,pool:true,spaces:true,collab:true})
})

test('load failure is announced without editable controls, retry loads policy, missing save receipt is not success',async t=>{
  const {InstancePolicyPanel}=load('en'),state=server({id:'ws-a',isolationMode:'isolated',instancePolicy:newPolicy({},'isolated')})
  state.fail='offline'
  const view=await mount(t,h(InstancePolicyPanel,{spaceId:state.record.id,request:state.request}))
  assert.equal(by(view,'role','alert').children.join(''),'offline');assert.equal(view.root.findAllByType('input').length,0)
  await click(by(view,'data-action','retry-policy'))
  assert.equal(state.calls.length,2);assert.equal(tier(view,'inbound','hidden').props['aria-pressed'],true)
  assert.equal(action(view,'showStatus').props.checked,false);assert.equal(view.root.findAllByProps({role:'alert'}).length,0)
  await change(feature(view,'guide'),false);state.noReceipt=true;await click(save(view))
  assert.match(by(view,'role','alert').children.join(''),/No receipt/);assert.equal(save(view).props.disabled,false)
  assert.equal(feature(view,'guide').props.checked,false);assert.equal(state.record.instancePolicy.features.guide,true)
  assert.doesNotMatch(txt(view),/[\u3400-\u9fff]/)
})

test('one in-flight save: disabled controls, a repeated handler cannot submit again or silently replace edits',async t=>{
  const {InstancePolicyPanel}=load(),state=server({id:'ws-demo',instancePolicy:newPolicy()})
  const view=await mount(t,h(InstancePolicyPanel,{spaceId:state.record.id,request:state.request}))
  await change(feature(view,'roles'),true)
  let release,first
  state.gate=new Promise(resolve=>{release=resolve})
  const send=save(view).props.onClick
  await act(async()=>{first=send();await send()})
  assert.equal(state.calls.length,2);assert.equal(save(view).props.disabled,true)
  assert.equal(feature(view,'roles').props.disabled,true);assert.equal(tier(view,'inbound','hidden').props.disabled,true)
  await act(async()=>{release();await first})
  assert.equal(state.calls.length,2);assert.equal(save(view).props.disabled,true);assert.equal(state.record.instancePolicy.features.roles,true)
})

for(const local of [true,false]) test(`actual ${local?'local':'Hall'} WorkspaceEditor shares policy draft, discard and save with scoped companions`,async t=>{
  const id='ws-edit',calls=[]
  let record={id,name:'Fixture',isolationMode:'isolated',instancePolicy:newPolicy({},'isolated'),extraDirs:[],allowedGroups:[],plugins:[],models:{},context:{},isolationOptions:{}}
  const host={state:{spaces:[{id}],spaceInfo:{spaceId:id}},request:async(route,body)=>{
    if(route==='/workspace-settings?id='+id)return {ok:true,record,companions:installed}
    if(route==='/workspace-settings') {
      calls.push(structuredClone(body));record={...record,...policyPatch(record,body.patch.instancePolicy)}
      return {ok:true,record,companions:installed,live:true}
    }
    assert.ok(['/main-catalog','/catalog','/tools/tristate'].includes(route),route);return {ok:true}
  }}
  const {WorkspaceEditor}=load('en',host),view=await mount(t,h(WorkspaceEditor,{id,local}))
  const section=k=>view.root.find(n=>n.type==='button' && n.props['data-section']===k)
  await click(section('policy'));assert.equal(tier(view,'inbound','hidden').props['aria-pressed'],true)
  await change(action(view,'outbound-main'),false);await click(section('overview'));await click(section('policy'))
  assert.equal(action(view,'outbound-main').props.checked,false);assert.equal(calls.length,0)
  await click(by(view,'data-ws-discard',true));assert.equal(action(view,'outbound-main').props.checked,true)
  await change(companion(view,'ledger'),true);await change(feature(view,'roles'),true);await change(action(view,'outbound-pool'),false)
  await click(by(view,'data-ws-save',true))
  assert.deepEqual(calls,[{id,patch:{instancePolicy:{features:{ledger:'external',roles:true},outboundActions:{pool:false}}}}])
  assert.equal(record.instancePolicy.inbound,'hidden');assert.equal(record.instancePolicy.outboundActions.main,true)
  assert.equal(by(view,'data-ws-save',true).props.disabled,true)
})

for(const lang of ['zh','en'])test(`compatibility creation picker (${lang}): four choices, active sources and inherited tiers`,async t=>{
  const {CreationChooser}=load(lang),choices=[],sources=[]
  const props={spaces:[{id:'ws-a',name:'A',instancePolicy:newPolicy({outbound:'collab',inbound:'hidden'})},{id:'ws-old',name:'Old'},{id:'ws-gone',archived:true}],onSelect:id=>choices.push(id),onSource:id=>sources.push(id)}
  const view=await mount(t,h(CreationChooser,props))
  const choicesUI=view.root.findAllByType('button');assert.deepEqual(choicesUI.map(n=>n.props['data-mode']),['quick','custom','template','copy'])
  assert.equal(view.root.findAllByType('select').length,0)
  for(const b of choicesUI)await click(b)
  assert.deepEqual(choices,['quick','custom','template','copy']);assert.deepEqual(sources,[])
  const render=async(copyFrom,spaces=props.spaces)=>{await act(async()=>{view.update(h(CreationChooser,{...props,mode:'copy',copyFrom,spaces}))})}
  await render('');const select=view.root.findByType('select');assert.equal(select.parent.type,'label')
  assert.deepEqual(select.findAllByType('option').map(n=>n.props.value),['','ws-a','ws-old'])
  await change(select,'ws-a');assert.deepEqual(sources,['ws-a']);await render('ws-a')
  assert.equal(by(view,'role','status').children.join(''),lang==='en'?'Collaborate · Closed':'协作 · 不开放')
  await render('ws-old');assert.equal(by(view,'role','status').children.join(''),lang==='en'?'Manage · Allow management':'管理 · 允许管理')
  if(lang==='en')assert.doesNotMatch(txt(view),/[\u3400-\u9fff]/)
  await render('ws-gone');assert.equal(view.root.findByType('select').props.value,'');assert.equal(view.root.findAllByProps({role:'status'}).length,0)
  await render('',[]);assert.equal(view.root.findByType('select').props.disabled,true)
})

test('classic panel fragment has no imports, leaked declarations or host APIs',()=>{
  assert.doesNotMatch(fragment,/^(?:import|export|var|let|const)[ \t]/m)
  assert.doesNotMatch(fragment,/\b(?:window|document|globalThis|process|require|fetch|localStorage|sessionStorage)\b/)
  const before=new Set(Object.keys(globalThis)),api=load()
  for(const name of ['PolicyFields','InstancePolicyPanel','CompanionFields','CreationChooser'])assert.equal(typeof api[name],'function')
  assert.deepEqual(Object.keys(globalThis).filter(key=>!before.has(key)),[])
})
