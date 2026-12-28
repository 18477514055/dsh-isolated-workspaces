import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import React from 'react'
import {act,create} from 'react-test-renderer'
import { createResourceCenter } from '../lib/resource-center.js'
import { createCenterActions } from '../lib/center-actions.js'
import { displayResources } from '../lib/resource-display.js'
import { guardMcpChange, installMcpActivity, mcpInFlight, withMcpCall } from '../lib/mcp-proxy-server.js'
import { createFallbackPool } from '../lib/hall/services-pool.js'
import { resolveConnectorPlan } from '../lib/center-mcp.js'
import { officialMcp } from '../lib/connector-official.js'
import { materializeMcpBinary } from '../lib/connector-actions.js'
import { stagePoolPackageVersion } from '../lib/pool-store.js'

const human = { id:'main', hall:true, human:true }
const id = 'pool:mcp:search'
function fixture(t) {
  const mainHome = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'ws200-pool-')))
  t.after(()=>fs.rmSync(mainHome,{recursive:true,force:true}))
  const records = ['game','novel','copy'].map(id=>({id,name:id,allowedGroups:[],isolationMode:id==='copy'?'isolated':'normal'}))
  const registry = { mainHome,list:()=>records,get:id=>records.find(r=>r.id===id),update:(id,patch)=>Object.assign(registry.get(id),patch) }
  const center = createResourceCenter({mainHome,registry})
  const effects = []
  const actions = createCenterActions({mainHome,registry,center,connectorAction:async (_env,input)=>{
    effects.push([input.action,input.targetId,input.enabled]); return {ok:true,changed:true}
  }})
  const result = center.internal.transaction({ mutate(state) {
    state.entries[id] = {kind:'mcp',id,sourceId:'pool',name:'search',visibility:'public',enabled:true,version:'1',modes:['shared','independent'],
      payload:{explicitConfig:true,mcpConfig:{transport:'stdio',command:'fixture',args:[]}}}
    state.bindings[id] = Object.fromEntries(['main','game','novel','copy'].map(spaceId=>[spaceId,{spaceId,mode:spaceId==='copy'?'independent':'shared',enabled:true}]))
  }})
  assert.equal(result.ok,true)
  return {mainHome,registry,center,actions,effects}
}
function longCall(mainHome,targetId,resource=id) {
  const wait = Promise.withResolvers(), query = {mainHome,id:resource,targetId}
  let signal
  const running = withMcpCall(query,undefined,async s=>{signal=s;await wait.promise}).catch(e=>e.name)
  assert.equal(mcpInFlight(query),1)
  return {signal, finish:()=>{wait.resolve();return running}}
}

test('scopes stop independently; declining does not enqueue or alter natural completion',async t=>{
  const {mainHome,actions,center,effects} = fixture(t)
  const novel=longCall(mainHome,'novel'), copy=longCall(mainHome,'copy','copy:mcp:search')
  assert.equal((await actions.run({action:'enable',id,targetId:'game',enabled:false},human)).ok,true)
  assert.equal(novel.signal.aborted,false)
  const before = center.internal.snapshot()
  for (const request of [{action:'enable',id,enabled:false},{action:'unbind',id,targetId:'novel'},{action:'enable',id,targetId:'novel',enabled:false}]) {
    const guard=await actions.run({...request,confirmed:true},human)
    assert.equal(guard.code,'mcp-in-flight'); assert.equal(guard.inFlight,1)
  }
  assert.deepEqual(center.internal.snapshot(),before); assert.equal(effects.length,1)
  assert.equal((await actions.run({action:'unbind',id,targetId:'novel',interrupt:true},human)).ok,true)
  assert.equal(novel.signal.aborted,true); assert.equal(copy.signal.aborted,false)
  assert.equal(await novel.finish(),'AbortError'); await copy.finish()
  assert.equal(mcpInFlight({mainHome}),0)
})

test('authorization and origin stamp precede deletion and interruption; aliases are not names',async t=>{
  const {mainHome,actions,center} = fixture(t)
  const main=longCall(mainHome,'main'), independent=longCall(mainHome,'copy','copy:mcp:search')
  const restricted={...human,canDeleteOriginal:false}
  const control=actions.list(restricted).rows.find(r=>r.id===id).mcpControl
  assert.equal(control.canStop,true); assert.equal(control.canDelete,false)
  const remove={action:'remove-all',id,revision:control.revision,originId:control.originId}
  const before=center.internal.snapshot()
  for (const actor of [restricted,{...human,human:false},{...human,delegated:true}]) {
    assert.equal((await actions.run({...remove,interrupt:true},actor)).code,'forbidden')
  }
  assert.equal((await actions.run({...remove,originId:'main:mcp:search'},human)).code,'state-changed')
  assert.equal((await actions.run(remove,human)).code,'mcp-in-flight')
  assert.deepEqual(center.internal.snapshot(),before);assert.equal(main.signal.aborted,false)
  const done=await actions.run({...remove,interrupt:true},human)
  assert.equal(done.ok,true,done.error); assert.equal(center.get(id,{human:true}),null)
  assert.equal(main.signal.aborted,true);assert.equal(independent.signal.aborted,false)
  await main.finish(); await independent.finish()
})

test('service stop retains attachments; reopen requires manual re-enable, not independent edits',async t=>{
  const {actions,center,effects}=fixture(t)
  assert.equal((await actions.run({action:'enable',id,enabled:false},human)).ok,true)
  const row=center.get(id,{human:true})
  assert.equal(row.bindings.length,4); assert.equal(row.enabled,false)
  assert.equal(row.bindings.find(b=>b.spaceId==='copy').status,'active')
  assert.ok(!effects.some(([,target])=>target==='copy'))
  assert.equal((await actions.run({action:'enable',id,enabled:true},human)).ok,true)
  assert.equal(center.get(id,{human:true}).bindings.find(b=>b.spaceId==='game').enabled,false)
})

test('barrier blocks late arrivals only for the selected target',async t=>{
  const {mainHome}=fixture(t)
  await guardMcpChange({mainHome,id,targetId:'game'},false,async()=>{
    await assert.rejects(withMcpCall({mainHome,id,targetId:'game'},null,()=>assert.fail('late call dispatched')),/source changing/)
    assert.equal(await withMcpCall({mainHome,id,targetId:'novel'},null,()=>7),7)
  })
})

test('isolated cannot opt into sharing, even with confirmation; dormant bind is not a launch',async t=>{
  const {actions,registry,center,effects}=fixture(t)
  const request={action:'bind',id,targetId:'copy',mode:'shared',confirmed:true}
  assert.equal((await actions.run(request,human)).code,'unsupported-mode')
  assert.equal(center.apply(request).code,'unsupported-mode')
  assert.deepEqual(resolveConnectorPlan({space:registry.get('copy'),spaceId:'copy',rows:center.list({human:true}),mainRows:[{server:'search'}]}).candidates,[])
  assert.equal(center.apply({action:'unbind',id,targetId:'game'}).ok,true)
  assert.equal((await actions.run({...request,targetId:'game',enabled:false},human)).ok,true)
  assert.equal(effects.length,0);assert.equal(center.internal.bindingDecision({id,spaceId:'game'}).enabled,false)
  assert.equal((await actions.run({action:'enable',id,targetId:'game',enabled:true},human)).ok,true)
  assert.equal(effects.length,1)
})

test('official deletion uses current exact editor ID and revision, never a namesake',async()=>{
  const calls=[]
  const ctx={connectors:{async *watchServers(){ yield {available:true,revision:'r1',servers:[{id:'server-1',name:'search',state:'on'}]} },
    async removeServer(...args){calls.push(args)}}}
  assert.equal((await officialMcp(ctx,{action:'remove',name:'search',id:'server-2'})).ok,false)
  assert.equal((await officialMcp(ctx,{action:'remove',name:'search',id:'server-1'})).removed,true)
  assert.deepEqual(calls,[['server-1','r1']])
})

test('native tool waterfall attributes desktop calls and restores upstream signal',async t=>{
  const {mainHome}=fixture(t)
  const profile=path.join(mainHome,'profiles','desktop')
  fs.mkdirSync(profile,{recursive:true})
  fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({dependencies:{},dsh:{profile:{bundles:[]}}}))
  fs.writeFileSync(path.join(profile,'cordis.patch.yml'),JSON.stringify([{insert:[{id:'mcp-server-search',name:'@deepseek-ai/dsh-mcp-manager/server',config:{serverName:'search',transport:'stdio',command:'fixture',args:[]}}]}]))
  let listener
  installMcpActivity({on(event,handler){assert.equal(event,'tools/execute');listener=handler}},mainHome)
  const signal=new AbortController().signal, exec={definition:{name:'mcp__search__find'},signal}
  const result=await listener(exec,async()=>{
    assert.notEqual(exec.signal,signal)
    assert.equal(mcpInFlight({mainHome,id:'main:mcp:search',targetId:'main'}),1)
    assert.equal(mcpInFlight({mainHome,id,targetId:'main'}),0)
    return {value:'ok'}
  })
  assert.equal(result.value,'ok');assert.equal(exec.signal,signal);assert.equal(mcpInFlight({mainHome}),0)
})

test('independent switch preserves local edits even across source disable',async t=>{
  const {mainHome,center,actions}=fixture(t)
  const home=path.join(mainHome,'workspaces','copy')
  for (const kind of ['skill','tool']) {
    const key=`pool:${kind}:paper`, file=kind==='skill'?path.join(home,'.agents','skills','paper','SKILL.md'):path.join(home,'private-tools','paper.mjs')
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'edited locally')
    center.internal.transaction({mutate(state){
      state.entries[key]={kind,id:key,name:'paper',version:'1',enabled:true,visibility:'public',modes:['independent']}
      state.bindings[key]={copy:{spaceId:'copy',enabled:true,mode:'independent'}}
    }})
    const toggle=enabled=>actions.run({action:'enable',id:key,targetId:'copy',enabled},human)
    const off=await toggle(false);assert.equal(off.ok,true,off.error);assert.equal(fs.existsSync(file),false)
    assert.equal(center.apply({action:'enable',id:key,enabled:false}).ok,true)
    const on=await toggle(true);assert.equal(on.ok,true,on.error);assert.equal(fs.readFileSync(file,'utf8'),'edited locally')
  }
})

test('all-resources projection folds verified author copies only, without changing row IDs',t=>{
  const {mainHome}=fixture(t)
  const rows=['main','game','copy'].map((sourceId,i)=>{
    const dir=path.join(mainHome,...(i?['workspaces',sourceId]:[]),'profiles',i?'web':'desktop','node_modules','paper')
    fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:'paper',author:i===1?'John':'Mary',version:String(i)}))
    return {sourceId,kind:'plugin',name:'paper',id:sourceId+':plugin:paper',version:String(i)}
  })
  const projected=displayResources(rows,{mainHome})
  assert.equal(projected[0].displayFamily,projected[2].displayFamily)
  assert.notEqual(projected[0].displayFamily,projected[1].displayFamily)
  assert.deepEqual(projected.map(r=>[r.id,r.version]),rows.map(r=>[r.id,r.version]))
  assert.ok(!JSON.stringify(projected).includes('Mary'))
})

test('configuration change drains the old MCP connection without replay',async t=>{
  const {mainHome}=fixture(t), wait=Promise.withResolvers()
  let calls=0,closes=0
  class Client {
    async connect() {}
    async listTools(){return {tools:[{name:'find',inputSchema:{type:'object'}}]}}
    async callTool(_req,{signal}) {calls++;await wait.promise;signal.throwIfAborted();return {value:42}}
    async close(){closes++}
  }
  const pool=createFallbackPool({mainHome,load:async()=>({Client,StdioClientTransport:class {},scrubbedParentEnv:()=>({})})})
  t.after(()=>pool.dispose())
  const acquire=command=>pool.acquire({server:'search',sourceId:'pool',config:{serverName:'search',command,args:[],transport:'stdio'}},'game')
  const old=acquire('first');await old.ready;assert.equal(old.code,null)
  const pending=pool.call(old,[...old.tools.keys()][0],{},new AbortController().signal)
  const fresh=acquire('second');await fresh.ready
  assert.notEqual(fresh,old);assert.equal(closes,0);assert.equal(old.abort.signal.aborted,false)
  wait.resolve();assert.deepEqual(await pending,{value:42});assert.equal(calls,1);assert.equal(closes,1)
})

test('isolated MCP binary is a verified local copy, not a path into a pool release',async t=>{
  const {mainHome}=fixture(t),created=[]
  fs.mkdirSync(path.join(mainHome,'workspaces','copy'),{recursive:true})
  const version=await stagePoolPackageVersion({mainHome,entryId:id,kind:'mcp',name:'search',version:'1',stageFn(dir){fs.writeFileSync(path.join(dir,'bin.js'),'// fixture')}})
  const center={internal:{getPoolEntry:()=>({id,kind:'mcp',payload:{poolPackage:version}})}}
  const request={mainHome,spaceId:'copy',id,center,created,config:{transport:'stdio',command:'node',args:[path.join(version.dir,'bin.js'),'--json']}}
  const local=materializeMcpBinary(request)
  assert.equal(created.length,1);assert.equal(local.args[0],path.join(created[0],'bin.js'))
  assert.deepEqual(materializeMcpBinary(request),local);assert.equal(created.length,1)
  fs.unlinkSync(request.config.args[0]);assert.equal(fs.readFileSync(local.args[0],'utf8'),'// fixture')
})

test('pool opens first, category switches use exact scope, local interruption can be cancelled',async t=>{
  const client=fs.readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
  const body=client.slice(client.indexOf('function ResourceCenterPanel(props)'),client.indexOf('/* Legacy explicit shared-plugin migration panel'))
  const Panel=new Function('React','h','roleText',body+'\nreturn ResourceCenterPanel;')(React,React.createElement,(zh,en)=>en)
  const calls=[],spaces=[{id:'game',name:'Game',isolationMode:'isolated'}]
  const rows=[{id,kind:'mcp',name:'search',sourceId:'pool',visibility:'public',enabled:true,modes:['shared','independent'],
    mcpControl:{canStop:true,canDelete:false,sourceId:'pool',originId:id},bindings:[{spaceId:'game',mode:'independent',enabled:true,status:'active'}]}]
  const request=async (route,payload)=>{
    if (!payload) return {ok:true,rows,spaces}
    calls.push(payload)
    if (route==='/pool-updates') return {ok:true,items:[],categories:{plugin:false,mcp:false,skill:false}}
    return {ok:false,code:'mcp-in-flight',needsConfirmation:true,inFlight:1}
  }
  let view
  await act(async()=>{view=create(React.createElement(Panel,{request}))})
  t.after(async()=>{await act(async()=>view.unmount())})
  const buttons=name=>view.root.findAllByProps({'data-rc-action':name})
  const click=async(name,i=0)=>act(async()=>{await buttons(name)[i].props.onClick()})
  assert.equal(view.root.findByProps({'data-rc-root':true}).props['data-view'],'pool')
  assert.equal(buttons('remove-all')[0].props.disabled,true)
  await click('updates-open')
  assert.equal(buttons('updates-category-auto').length,3);assert.equal(buttons('updates-category-update').length,3)
  await click('updates-category-auto',1)
  assert.deepEqual(calls.at(-1),{action:'category-auto',kind:'mcp',enabled:true,confirmed:true})
  await click('binding-enable');assert.deepEqual(calls.at(-1),{action:'enable',id,targetId:'game',enabled:false})
  const count=calls.length
  await click('cancel-confirm');assert.equal(calls.length,count)
  await click('unbind');await click('confirm');assert.equal(calls.at(-1).interrupt,true)
  await act(async()=>{view.update(React.createElement(Panel,{request,spaceId:'game',inlineMcp:true,onManageResources:()=>{}}))})
  assert.equal(buttons('manage-resources').length,1);assert.equal(buttons('updates-open').length,0)
  await click('open-bind')
  assert.deepEqual(view.root.findAllByType('input').filter(n=>n.props.type==='radio').map(n=>n.props.value),['independent'])
})
