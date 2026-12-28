import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {runInNewContext} from 'node:vm'
import React from 'react'
import Renderer from 'react-test-renderer'

test('module alerts navigate read-only; stale samples, recovery and prompt copy remain distinct',async t=>{
  const id='ws-aabbccdd', posts=[], act=Renderer.act
  let factory,view,confirm=false,exported
  const data={ok:true,id,instances:[{id:'main',state:'running'},{id,name:'Lab',state:'running'}],at:Date.now(),stale:false,
    modules:[{key:'prompts',state:'error',code:'legacy_link'},{key:'search',state:'unknown',code:'PRIVATE'}],
    history:[{key:'tags',code:'start_failed',firstAt:1,lastAt:2,count:2,recoveredAt:3}],
    repair:{ok:true,status:'available',count:4,fingerprint:'PRIVATE',busy:true}}
  const script=readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
  runInNewContext(script.replace(/return \{\s+name: PLUGIN_ID,/, 'return { store, EventsCenterView,'),{
    window:{__ModuleLoader__:{load(m){factory=m.factory}},confirm(msg){assert.match(msg,/Lab/);assert.match(msg,/4/);return confirm}},
    console,clearTimeout,setTimeout:(...args)=>setTimeout(...args).unref(),Blob,
    document:{createElement:()=>({click(){}})},URL:{createObjectURL(blob){exported=blob;return 'blob:test'},revokeObjectURL(){}},
    async fetch(url,init){
      if(url.endsWith('/module-health/repair')){posts.push(JSON.parse(init.body));return Response.json({ok:false,error:'PRIVATE'},{status:409})}
      return Response.json(url.endsWith('/module-health?id='+id)?data:{ok:false})
    }
  })
  const {store,EventsCenterView}=factory(createRequire(import.meta.url))
  store.set({lang:'en',events:[{id:'alert',spaceId:id,category:'module-health',payload:data.modules[0],title:'PRIVATE',detail:'PRIVATE',actions:[]}]})
  await act(async()=>{view=Renderer.create(React.createElement(EventsCenterView,{}))})
  t.after(async()=>act(async()=>view.unmount()))
  const find=props=>view.root.findByProps(props), action=name=>find({'data-module-action':name})
  const click=button=>act(async()=>{await button.props.onClick()})
  const text=()=>JSON.stringify(view.toJSON())
  assert.doesNotMatch(text(),/PRIVATE/)
  await click(find({'data-module-open':id}))
  assert.equal(find({'data-module-instance':''}).props.value,id)
  assert.equal(find({'data-module-key':'search'}).props['data-state'],'unknown')
  assert.equal(find({'data-module-key':'prompts'}).props['data-state'],'error')
  assert.match(text(),/Recovered:/);assert.doesNotMatch(text(),/PRIVATE/)
  await click(action('export'));assert.doesNotMatch(await exported.text(),/PRIVATE|ws-aabbccdd|Lab/)
  assert.equal(action('apply').props.disabled,true)
  data.stale=true;data.modules=[];data.repair.busy=false
  await click(action('refresh'));assert.match(text(),/Stale sample/)
  await click(action('apply'));assert.deepEqual(posts,[])
  confirm=true;await click(action('apply'))
  assert.deepEqual(posts,[{id,action:'apply',fingerprint:'PRIVATE'}]);assert.match(text(),/Wait for tasks/)
  data.repair.canUndo=true;data.repair.status='existing'
  await click(action('refresh'));assert.equal(action('rollback').props.disabled,true)
  data.instances[1].state='stopped';await click(action('refresh'));assert.equal(action('rollback').props.disabled,false)
  await click(action('rollback'));assert.equal(posts[1].action,'rollback')
})
