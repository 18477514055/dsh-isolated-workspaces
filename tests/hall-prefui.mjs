import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
import {runInNewContext} from 'node:vm'
import React from 'react'
import {act,create} from 'react-test-renderer'
import {createRoles} from '../lib/roles.js'
import RolesPanel from '../lib/hall/roles.client.js'

test('Manage roles opens the selected role through the same-origin /roles transport',async t=>{
  const source=fs.readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
  const requests=[],roles=['first','second'].map(id=>({id,name:id,prompt:'Review',spaceIds:[],version:1}))
  let factory,view
  const env={window:{__ModuleLoader__:{load:m=>{factory=m.factory}}},console,
    setTimeout:(...args)=>setTimeout(...args).unref(),clearTimeout,
    loadPanel:async url=>{assert.equal(url,'/dsh-isolated-workspaces/hall/roles.mjs');return {default:RolesPanel}},
    async fetch(url,init){
      if(url!=='/dsh-isolated-workspaces/roles')return Response.json({ok:true,spaces:[],models:[]})
      assert.equal(init.method,'POST');assert.equal(init.credentials,'same-origin')
      const body=JSON.parse(init.body);requests.push(body)
      return Response.json(body.action==='list'?{ok:true,roles,revision:8,spaces:[]}:{ok:true,entries:[],revision:0})
    }}
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/,'return { store, WorkspaceHallMain,')
    .replace("import(API+'/hall/roles.mjs')","loadPanel(API+'/hall/roles.mjs')"),env)
  const {store,WorkspaceHallMain}=factory(createRequire(import.meta.url))
  store.set({mode:'main',hallSubView:'role-manage',lang:'zh'})
  t.after(()=>act(async()=>view?.unmount()))
  await act(async()=>{view=create(React.createElement(WorkspaceHallMain))})
  const entries=view.root.findAllByType('button').filter(x=>x.children.includes('偏好与经验'))
  assert.equal(entries.length,2)
  await act(async()=>entries[1].props.onClick())
  assert.deepEqual(requests.at(-1),{action:'preferences',roleId:'second',preferencePlan:{op:'list'}})
  assert.match(JSON.stringify(view.toJSON()),/偏好与经验/)
  assert.match(JSON.stringify(view.toJSON()),/待确认.*已生效/)
})

// Use the same two requests as the hall: list the catalog, then read the role's own revision.
async function fixture(t,lang='zh') {
  const mainHome=fs.mkdtempSync(path.join(os.tmpdir(),'hall-prefui-'))
  const space={id:'ws-aaaa1111',name:'编辑部',primaryDir:mainHome,experienceMode:'studio'}
  const roles=createRoles({mainHome,registry:{list:()=>[space],get:id=>id===space.id?space:null}})
  let view
  t.after(async()=>{
    await act(async()=>view?.unmount());roles.dispose()
    fs.rmSync(mainHome,{recursive:true,force:true})
  })
  const {roleId}=await roles.dispatch({action:'create',revision:0,role:{name:'编辑',prompt:'校对文稿'}})
  const calls=[],api=args=>{calls.push(args);return roles.dispatch(args)}
  await act(async()=>{view=create(React.createElement(RolesPanel,{React,h:React.createElement,lang,api,page:'preferences',editId:roleId}))})
  const field=name=>view.root.findByProps({name}).props
  const button=label=>view.root.findAllByType('button').find(x=>x.children.includes(label))?.props
  const click=label=>act(async()=>{const b=button(label);assert.ok(b&&!b.disabled,label+' '+JSON.stringify(view.toJSON()).slice(-350));await b.onClick()})
  const set=(name,value)=>act(async()=>field(name).onChange({target:{value}}))
  const otherWriter=preferencePlan=>roles.dispatch({action:'preferences',roleId,preferencePlan})
  return {calls,click,set,field,button,roleId,space,otherWriter,read:()=>otherWriter({op:'list'}),
    result:()=>view.root.findAllByType('pre')[0]?.children.join(''),text:()=>JSON.stringify(view.toJSON())}
}

test('hall preferences: review, exact matches, exclusions, withdrawal and restore use the same role-local entry',async t=>{
  const {calls,click,set,button,field,roleId,space,read,result,text}=await fixture(t)
  assert.deepEqual(calls,[{action:'list'},{action:'preferences',roleId,preferencePlan:{op:'list'}}])
  await click('新增条目');assert.ok(button('保存并确认').disabled)
  await set('kind','experience');await set('text','保留原有段落');await set('spaceId',space.id)
  await set('workspace',space.primaryDir);await set('triggers','校对\nProofread');await set('except','重写')
  await click('保存为待确认');assert.equal(calls.at(-1).preferencePlan.revision,0)
  const {entries:[row]}=await read()
  assert.equal(row.status,'candidate');assert.deepEqual(row.triggers,['校对','Proofread'])
  await click('审核与编辑');await set('text','保留原有分段');await click('保存并确认')
  assert.equal(calls.at(-1).preferencePlan.entry.id,row.id)
  await click('精确匹配预览');assert.equal(field('preview-terms').autoComplete,'off')
  await set('preview-spaceId',space.id);await set('preview-workspace',space.primaryDir+'-child');await set('preview-terms','PROOFREAD mock-only')
  await click('查看匹配结果');assert.match(text(),/没有匹配的已确认条目/)
  await set('preview-workspace',space.primaryDir);await click('查看匹配结果');assert.match(result(),/经验：\[本空间补充，仅填空白\] 保留原有分段/)
  await set('preview-terms','校对并重写');assert.equal(result(),undefined)
  await click('查看匹配结果');assert.match(text(),/没有匹配的已确认条目/)
  await click('返回条目');assert.doesNotMatch(text(),/mock-only|校对并重写/)
  await click('撤回');await click('取消');assert.equal((await read()).revision,2)
  await click('撤回');await click('确认撤回');assert.deepEqual(calls.at(-1).preferencePlan,{op:'revoke',revision:2,id:row.id})
  assert.equal((await read()).entries[0].status,'revoked')
  await click('编辑并恢复');await click('保存并确认')
  const book=await read();assert.equal(book.entries.length,1);assert.equal(book.entries[0].status,'confirmed')
  assert.doesNotMatch(JSON.stringify([book,...calls.filter(c=>c.preferencePlan?.op!=='preview')]),/mock-only|校对并重写|sessionId/)
})

test('English editor: reject excess phrases and retain unsaved text across a stale revision',async t=>{
  const {calls,click,set,button,field,read,text,otherWriter}=await fixture(t,'en')
  await click('Add entry');await set('text','Use short sentences');await set('triggers','x'.repeat(81))
  assert.ok(button('Save & confirm').disabled);await set('triggers','');await click('Save & confirm')
  assert.equal((await read()).entries[0].kind,'preference')
  await click('Edit');await set('text','Draft only')
  // Change the stored revision through another writer, never by changing UI state.
  const {revision,entries:[row]}=await read()
  await otherWriter({op:'save',revision,entry:{...row,text:'External update'}})
  await click('Save & confirm');assert.equal(calls.at(-1).preferencePlan.revision,revision)
  assert.equal(field('text').value,'Draft only');assert.equal((await read()).entries[0].text,'External update')
  await click('Discard changes and refresh');assert.match(text(),/External update/);assert.doesNotMatch(text(),/Draft only/)
})
