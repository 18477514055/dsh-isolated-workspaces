// Exercise the actual 2.0 editors using the shipped client and a disposable role library.
// The only simulated edge is same-origin HTTP; no active profile, model or network.
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import React from 'react'
import {act,create} from 'react-test-renderer'
import {createRoles} from '../lib/roles.js'
import {newPolicy} from '../lib/instance-policy.js'

const code=readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
const forbidden=['modelPreference','reasoningEffort','routes','presetId','presetDraft','requiredGroups','tools','budget','defaultRoleId']
const legacy={name:'校对',prompt:'保留原文',modelPreference:'old/model',reasoningEffort:'max',presetId:'minimal',presetDraft:'PRIVATE-PRESET',
  routes:[{from:'old/model',to:'main/fast'}],requiredGroups:['builtin:shell'],tools:['private-connector'],budget:'private-budget',skills:['optional']}
const noResources=row=>{for(const field of forbidden)assert.equal(Object.hasOwn(row,field),false,field)}
function fixture(t,lang='zh') {
  const mainHome=mkdtempSync(join(tmpdir(),'role-picker-'))
  const spaces=['ws-a','ws-b'].map(id=>({id,name:id,instancePolicy:newPolicy({features:{roles:true}}),allowedGroups:[],allowedSkills:[],models:{allowed:['main/fast']}}))
  const base=structuredClone(spaces)
  const registry={list:()=>spaces,get:id=>spaces.find(s=>s.id===id),update:()=>assert.fail('role attempted to update resources')}
  const hall=createRoles({mainHome,registry}),writes=[],fetches=[],saved=[]
  let factory,view,handler=args=>hall.dispatch(args),rendered
  const env={window:{__ModuleLoader__:{load:m=>{factory=m.factory}}},console,clearTimeout,setTimeout:(...args)=>setTimeout(...args).unref(),
    async fetch(url,init){
      fetches.push(url)
      assert.equal(url,'/dsh-isolated-workspaces/roles');assert.equal(init.method,'POST');assert.equal(init.credentials,'same-origin')
      const body=JSON.parse(init.body);writes.push(body)
      try {return Response.json(await handler(body))}catch(error){return Response.json({ok:false,error:error.message},{status:409})}
    }}
  runInNewContext(code.replace(/return \{\s+name: PLUGIN_ID,/,'return { store, RoleEditor, RoleLibrary, RolePreview, portableRole,'),env)
  const ui=factory(createRequire(import.meta.url))
  ui.store.set({mode:'main',lang,catalog:{source:'live',defaults:{modelPreference:'main/fast',presetId:'chat'},tools:['private-connector']}})
  t.after(async()=>{
    try {if(view)await act(async()=>view.unmount());assert.deepEqual(spaces,base);assert.ok(fetches.every(p=>p==='/dsh-isolated-workspaces/roles'))}
    finally {hall.dispose();rmSync(mainHome,{recursive:true,force:true})}
  })
  const mount=(key,props={})=>act(async()=>{
    rendered={key,props};const el=React.createElement(ui[key],{close(){},saved:value=>saved.push(structuredClone(value)),...props})
    if(view)view.update(el);else view=create(el)
  })
  const field=name=>view.root.findByProps({name}).props
  const change=(name,value)=>act(async()=>field(name).onChange({target:{value}}))
  const click=text=>act(async()=>{
    const items=view.root.findAllByType('button').filter(b=>b.children.includes(text))
    assert.equal(items.length,1,text);assert.ok(!items[0].props.disabled,text);await items[0].props.onClick()
  })
  return {hall,ui,mount,click,field,change,writes,saved,handle:fn=>{handler=fn},
    rerender:props=>mount(rendered.key,{...rendered.props,...props}),
    fields:()=>view.root.findAll(n=>['textarea','input','select'].includes(n.type)).map(n=>n.props.name),
    matches:props=>view.root.findAllByProps(props),text:()=>JSON.stringify(view.toJSON())}
}

test('refresh and preview preserve the work draft without reading or applying workspace defaults',async t=>{
  const f=fixture(t), data=await f.hall.dispatch()
  await f.mount('RoleEditor',{data,seed:legacy})
  await f.change('prompt','用户修改');await f.rerender({catalog:{source:'snapshot',defaults:{modelPreference:'other/model'}}})
  assert.equal(f.field('prompt').value,'用户修改');assert.equal(f.field('name').value,'校对');assert.equal(f.writes.length,0)
  assert.equal(f.matches({'data-use-main':''}).length,0)
  for(const key of forbidden)assert.equal(f.fields().includes(key),false,key)
  await f.click('预览工作说明');assert.match(f.text(),/用户修改/);assert.equal(f.writes[0].action,'draft');noResources(f.writes[0].role)
  assert.equal((await f.hall.dispatch()).revision,0);assert.deepEqual(f.saved,[])
  assert.doesNotMatch(f.text(),/main\/fast|other\/model|old\/model|PRIVATE-PRESET|private-connector/)
})

test('legacy choice and route keys cannot reach a saved role, shared preview or export',async t=>{
  const f=fixture(t), data=await f.hall.dispatch()
  const seed=f.ui.portableRole({...legacy,overrides:{'ws-a':{prompt:'LOCAL-ONLY'}},spaceIds:['ws-a']}).role
  noResources(seed);assert.equal(seed.overrides,undefined);assert.equal(seed.spaceIds,undefined)
  await f.mount('RoleEditor',{data,seed});await f.click('创建角色')
  const [result]=f.saved;noResources(result.role);assert.equal(result.role.allSpaces,true)
  await f.mount('RolePreview',{roleId:result.roleId,spaceId:'ws-b'})
  assert.match(f.text(),/保留原文/);assert.match(f.text(),/optional/)
  assert.doesNotMatch(f.text(),/LOCAL-ONLY|main\/fast|old\/model|PRIVATE-PRESET|private-connector|builtin:shell/)
  assert.deepEqual(f.writes.map(b=>b.action),['create','preview'])
})

test('named suggestions deduplicate and preserve unknown IDs, while search selects by duties and tags only',async t=>{
  const f=fixture(t),data=await f.hall.dispatch()
  await f.mount('RoleEditor',{data,seed:legacy})
  await f.change('skills',' editor，editor, optional\nmissing ');await f.change('flows','proof\nproof,unknown-flow')
  await f.change('expertise','editing');await f.change('description','Proofread drafts');await f.click('创建角色')
  const {role,roleId}=f.saved[0];assert.deepEqual(role.skills,['editor','optional','missing']);assert.deepEqual(role.flows,['proof','unknown-flow'])
  assert.deepEqual(f.saved[0].pending,[])
  await f.mount('RoleLibrary');const search=async value=>act(async()=>f.matches({type:'search'})[0].props.onChange({target:{value}}))
  for(const query of ['@校对','proofread','EDITING',roleId]){await search(query);assert.match(f.text(),/校对 v1/)}
  await search('main/fast');assert.doesNotMatch(f.text(),/校对 v1/)
  assert.ok(f.writes.every(b=>['create','list'].includes(b.action)))
})

test('local notes can be cleared, cannot alter inherited suggestions or another workspace',async t=>{
  const f=fixture(t,'en')
  const {roleId}=await f.hall.dispatch({action:'create',role:{...legacy,overrides:{'ws-a':{prompt:'only A'},'ws-b':{prompt:'only B'}}}})
  const data=await f.hall.dispatch();await f.mount('RoleEditor',{data:{...data,spaceId:'ws-a'},role:data.roles[0]})
  assert.deepEqual(f.fields(),['prompt']);assert.equal(f.field('prompt').value,'only A');assert.doesNotMatch(f.text(),/only B/)
  await f.change('prompt',' ');await f.click('Save changes')
  assert.deepEqual(f.writes[0],{action:'override',spaceId:'ws-a',roleId,revision:1,patch:{}})
  const current=(await f.hall.dispatch()).roles[0]
  assert.deepEqual(current.skills,['optional']);assert.deepEqual(current.overrides,{'ws-b':{prompt:'only B'}})
  await assert.rejects(f.hall.dispatch({action:'override',spaceId:'ws-a',roleId,revision:2,patch:{skills:[]}}),/只可补充/)
})

test('offline source or wrong-scope reply cannot masquerade as the hall; retry preserves draft values',async t=>{
  const f=fixture(t,'en')
  f.handle(()=>{throw Error('source offline')});await f.mount('RoleLibrary');assert.match(f.text(),/source offline/)
  f.handle(()=>({ok:true,spaceId:'ws-b',spaces:[],roles:[{...legacy,id:'wrong'}]}));await f.click('Refresh')
  assert.match(f.text(),/Role library unavailable/);assert.doesNotMatch(f.text(),/校对/)
  f.handle(body=>f.hall.dispatch(body));await f.click('Refresh');await f.click('New role')
  await f.change('name','Editor');await f.change('prompt','Proofread');await f.change('skills','offline-suggestion')
  f.handle(()=>{throw Error('save offline')});await f.click('Create role')
  assert.match(f.text(),/save offline/);assert.equal(f.field('skills').value,'offline-suggestion');assert.equal((await f.hall.dispatch()).revision,0)
  f.handle(body=>f.hall.dispatch(body));await f.click('Create role')
  assert.deepEqual((await f.hall.dispatch()).roles[0].skills,['offline-suggestion'])
})

test('256 suggestions survive intact; overflow and invalid imported bundles fail before any partial write',async t=>{
  const f=fixture(t),skills=Array.from({length:256},(_,i)=>'skill-'+i)
  assert.throws(()=>f.ui.portableRole({...legacy,skills:[...skills,'too-many']}),/字段无效/)
  assert.throws(()=>f.ui.portableRole({...legacy,flows:['x'.repeat(257)]}),/字段无效/)
  await f.mount('RoleEditor',{data:await f.hall.dispatch(),seed:{...legacy,skills}})
  const unsafe=[...skills,'extra'].join(', ')
  await f.change('skills',unsafe);await f.click('创建角色')
  assert.equal(f.field('skills').value,unsafe);assert.equal(f.saved.length,0);assert.equal((await f.hall.dispatch()).revision,0)
  assert.equal(f.matches({role:'alert'}).length,1)
  await f.change('skills',skills.join(', '));await f.click('创建角色')
  assert.deepEqual((await f.hall.dispatch()).roles[0].skills,skills);assert.equal(f.saved.length,1)
})
