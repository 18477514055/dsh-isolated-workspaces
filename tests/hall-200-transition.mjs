import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import React from 'react'
import {create,act} from 'react-test-renderer'

globalThis.IS_REACT_ACT_ENVIRONMENT=true
const client=fs.readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
const source=client.split('// ws200-transition:start')[1]?.split('// ws200-transition:end')[0]
const account={id:'provider:example',provider:'example',migratable:true}
const sample={ok:true,state:'preview',planId:'p',fromMode:'normal',toMode:'isolated',accounts:[account],
  inboundActions:{collab:true,settings:false},willStop:true,busy:true,conflicts:['plugin:alpha'],unavailable:['mcp:remote']}
async function mount(t,props={},handler=()=>({ok:true,state:'none'})) {
  assert.ok(source?.includes('function TransitionPanel('),'Build the client with transition.inc before running the component tests')
  const calls=[],changed=[],hall=[],record=[]
  let view
  const Panel=new Function('h','React','roleText','panelRequest','store','openHallView',source+'\nreturn TransitionPanel')(
    React.createElement,React,(zh,en)=>props.lang==='en'?en:zh,async(route,body)=>{calls.push([route,body]);return handler(body)},
    {set:data=>record.push(data)},page=>hall.push(page))
  const args={space:{id:'example',isolationMode:'normal',allowedSkills:['notes']},onChanged:r=>changed.push(r),...props}
  await act(async()=>{view=create(React.createElement(Panel,args))})
  t.after(async()=>{await act(async()=>view.unmount())})
  const button=action=>view.root.findByProps({'data-transition':action})
  const click=async key=>{const control=button(key);assert.ok(!control.props.disabled,key);await act(async()=>{await control.props.onClick()})}
  const check=async()=>{const box=view.root.findByType('input');assert.equal(box.props.checked,false);await act(async()=>box.props.onChange({target:{checked:true}}))}
  return {calls,changed,hall,record,button,check,click,text:()=>JSON.stringify(view.toJSON()),
    edit:async patch=>{await act(async()=>{view.update(React.createElement(Panel,{...args,...patch}))})}}
}

test('local settings open the hall without posting; unsaved drafts prevent navigation and switching',async t=>{
  const local=await mount(t,{local:true,dirty:true})
  assert.equal(local.button('hall').props.disabled,true)
  await local.edit({dirty:false});await local.click('hall')
  assert.deepEqual(local.hall,['details']);assert.deepEqual(local.record,[{selectedDetailId:'example'}]);assert.equal(local.calls.length,0)
  const hall=await mount(t,{dirty:true,lang:'en'})
  assert.equal(hall.button('preview').props.disabled,true);assert.match(hall.text(),/Save or discard/)
  assert.deepEqual(hall.calls.map(([,b])=>b.action),['status'])
})

test('preview discloses interruptions and conflicts; only explicit account selections are queued, then cancelled',async t=>{
  const v=await mount(t,{},b=>({status:{ok:true,state:'none'},preview:sample,commit:{...sample,state:'queued',selectedAccounts:b.accounts},cancel:{...sample,state:'cancelled',reason:'已取消'}})[b.action])
  await v.click('preview')
  for (const text of ['查阅和委托','停止这个空间','plugin:alpha','mcp:remote','空闲后执行']) assert.ok(v.text().includes(text))
  await v.check();await v.click('commit')
  assert.deepEqual(v.calls.at(-1),['/isolation-plan',{action:'commit',spaceId:'example',planId:'p',whenIdle:true,accounts:[account.id]}])
  assert.match(v.text(),/已排队/);await v.edit({dirty:true});await v.click('cancel');assert.match(v.text(),/已取消/)
  assert.equal(v.changed.length,0)
})

test('a queued plan is recovered on remount; completion refreshes the parent without resubmitting',async t=>{
  const v=await mount(t,{lang:'en'},b=>({...sample,state:b.planId?'done':'queued'}))
  assert.match(v.text(),/Queued/);await v.click('status')
  assert.match(v.text(),/Switched to/);assert.equal(v.changed.length,1)
  assert.deepEqual(v.calls.map(([,b])=>b.action),['status','status'])
})

test('manual import and skill comparison have separate review IDs and no implicit replacement',async t=>{
  const v=await mount(t,{space:{id:'example',isolationMode:'isolated',allowedSkills:['notes']}},b=>({
    status:{ok:true,state:'none'},'account-preview':{ok:true,planId:'a',accounts:[account]},'account-import':{ok:true,imported:1},
    'skill-preview':{ok:true,planId:'s',skill:'notes',modified:true,diff:[{file:'SKILL.md',change:'modify'}]},
    'skill-replace':{ok:true,skill:'notes',backup:'local-backup'},'skill-undo':{ok:true}
  })[b.action])
  await v.click('account-preview');assert.equal(v.button('account-import').props.disabled,true)
  await v.check();await v.click('account-import');assert.equal(v.calls.at(-1)[1].planId,'a')
  await v.click('skill-preview');assert.match(v.text(),/SKILL.md/);await v.click('dismiss')
  assert.equal(v.calls.at(-1)[1].action,'skill-preview')
  await v.click('skill-preview');await v.click('skill-replace');assert.equal(v.calls.at(-1)[1].planId,'s')
  await v.click('skill-undo');assert.equal(v.calls.at(-1)[1].backup,'local-backup');assert.equal(v.changed.length,3)
})
