import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { WorkspaceRegistry, allowsMainCredentialFallback, templateOrigin } from '../lib/registry.js'
import { prepareCreation, previewCopySource, captureTemplateBindings } from '../lib/creation.js'
import { applyTemplateConfigurationToSpace as apply } from '../lib/generator.js'
import { newPolicy } from '../lib/instance-policy.js'

function setup(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-template-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const mainHome=path.join(root,'main'), primaryDir=path.join(root,'project')
  for(const dir of [mainHome,primaryDir])fs.mkdirSync(dir)
  const registry=new WorkspaceRegistry({mainHome})
  const space=registry.create({name:'Local',primaryDir,creationMode:'custom',isolationMode:'isolated',
    instancePolicy:newPolicy({outbound:'collab',outboundActions:{main:false},inbound:'hidden',showStatus:false,features:{hub:'external'}},'isolated'),
    pluginConfigsSnapshot:{X:{own:true}},models:{allowed:['gone/model'],defaultModel:'gone/model'},
    context:{spacePrompt:'original'},env:{SAFE:'retained',API_KEY:'omit'},plugins:['X','W']})
  return {registry,mainHome,spaceId:space.id,space,primaryDir}
}

test('four creation paths: blank quick, isolated defaults, explicit copy permissions and unavailable model, editable template',t=>{
  const env=setup(t), {registry,space,primaryDir}=env
  const prep=input=>prepareCreation({...env,input:{name:'Next',primaryDir,...input}})
  const quick=prep({creationMode:'quick',isolationMode:'isolated',plugins:['X'],webPort:9888,instancePolicy:{inbound:'hidden'}})
  assert.equal(quick.isolationMode,'normal');assert.deepEqual(quick.plugins,[]);assert.equal(quick.webPort,undefined)
  assert.equal(quick.models.defaultModel,null);assert.equal(allowsMainCredentialFallback(quick),false)
  const custom=prep({creationMode:'custom',isolationMode:'isolated',isolationOptions:{credentialsPolicy:'layered-ro',initialCredentialsSnapshot:true}})
  assert.equal(custom.instancePolicy.inbound,'hidden');assert.equal(custom.isolationOptions.initialCredentialsSnapshot,false)
  assert.equal(allowsMainCredentialFallback(custom),false)
  const {source}=previewCopySource(env)
  assert.equal(source.primaryDir,undefined);assert.equal(source.extraDirs,undefined);assert.equal(source.env.API_KEY,undefined)
  assert.equal(source.instancePolicy.outboundActions.main,false)
  assert.throws(()=>prep({creationMode:'copy',copyFrom:space.id,primaryDir:''}),/primary directory/)
  const copy=prep({creationMode:'copy',copyFrom:space.id,confirmAccountReuse:true})
  assert.equal(copy.instancePolicy.outboundActions.main,false);assert.equal(copy.instancePolicy.features.hub,'off')
  assert.equal(copy.models.defaultModel,'gone/model');assert.equal(copy.reuseMainAccount,false)
  registry.saveTemplate('preset',{...space,plugins:['X'],poolBindings:[{id:'pool:plugin:X',version:'1.2.3',enabled:false}]})
  const tpl=registry.getTemplate('preset')
  assert.deepEqual(tpl.poolBindings,[{id:'pool:plugin:X',mode:'shared',enabled:false}])
  const from=prep({creationMode:'template',templateRef:'preset',plugins:['X','new']})
  assert.deepEqual(from.plugins,['new']);assert.deepEqual(tpl.plugins,['X']);assert.equal(from.ledger.autoInit,false)
})

test('captured bindings keep explicit off and stable source, not version, credentials or tombstones',t=>{
  const env=setup(t), {spaceId,mainHome}=env
  const entry={kind:'plugin',name:'X',createdAt:'A',lineage:{scheme:'npm',key:'npm:x'},version:'1'}
  const bindings={'pool:plugin:X':{[spaceId]:{mode:'independent',enabled:false,scopeConfig:{private:true}}},
    'main:mcp:local':{[spaceId]:{mode:'shared',enabled:false}},'pool:tool:gone':{[spaceId]:{removed:true}}}
  const file=path.join(mainHome,'plugin-data','dsh-isolated-workspaces','resource-center.json')
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,JSON.stringify({entries:{'pool:plugin:X':entry},bindings}))
  const refs=captureTemplateBindings(mainHome,spaceId)
  assert.deepEqual(refs.poolBindings,[{id:'pool:plugin:X',mode:'independent',enabled:false,origin:templateOrigin({...entry,version:'2'})}])
  assert.notEqual(refs.poolBindings[0].origin,templateOrigin({...entry,createdAt:'B'}))
  assert.deepEqual(refs.mainBindings,[{id:'main:mcp:local',mode:'shared',enabled:false}])
})

function delta(t) {
  const env=setup(t), {spaceId,registry}=env
  const rows=[],operations=[]
  function row(kind,name,enabled,sourceId='pool') {
    const id=sourceId+':'+kind+':'+name
    rows.push({id,kind,name,sourceId,visibility:'public',enabled:true,modes:['independent'],bindings:enabled===null?[]:[{spaceId,enabled,mode:'independent'}]})
    return id
  }
  const X=row('plugin','X',true), Y=row('plugin','Y',false),Z=row('tool','Z',null),W=row('skill','W',true),M=row('mcp','M',true)
  row('plugin','missing',true,'main')
  const refs=[{id:X,enabled:false},{id:Y,enabled:true},{id:Z,enabled:false},{id:M,enabled:false},{id:'pool:plugin:missing'}]
  registry.saveTemplate('delta',{poolBindings:refs,plugins:['missing'],isolationMode:'normal',instancePolicy:{inbound:'open',features:{ledger:'external',hub:'off'}},
    pluginConfigsSnapshot:{X:{other:1}},context:{spacePrompt:'replace'}})
  const center={list:()=>structuredClone(rows),internal:{snapshot:()=>({entries:{}})}}
  const actions={run:async body=>{operations.push(body);return {ok:true,changed:true}}}
  const options={...env,templateName:'delta',center,actions,actor:{id:'main',human:true,hall:true},
    inventory:()=>({hub:{available:true},ledger:{available:false}}),countCalls:q=>{assert.equal(q.targetId,spaceId);assert.equal(q.id,spaceId+':mcp:M');return 2}}
  return {options,X,Y,Z,W,M,operations}
}

test('preview is read-only; local X off / Y on / Z attached off / W unchanged; no settings or permission overwrite',async t=>{
  const {options,X,Y,Z,W,M,operations}=delta(t)
  const {registry,spaceId,space}=options
  const templateBefore=registry.getTemplate('delta')
  const preview=await apply(options)
  assert.equal(preview.preview,true);assert.equal(operations.length,0)
  assert.equal(preview.added[0].id,Z);assert.equal(preview.added[0].enabled,false)
  assert.deepEqual(preview.enabled.map(x=>x.id),[Y]);assert.ok(preview.kept.some(x=>x.id===W))
  assert.ok(preview.skipped.some(x=>x.reason==='not_installed'));assert.ok(preview.skipped.some(x=>x.id==='pool:plugin:missing'))
  assert.deepEqual(preview.calls,[{id:M,name:'M',inFlight:2}])
  assert.equal(registry.get(spaceId).instancePolicy.features.hub,'external')
  const commit={...options,previewToken:preview.previewToken,interrupt:true,humanConfirmed:true}
  const result=await apply(commit)
  assert.equal(result.preview,false);assert.ok(operations.every(b=>b.targetId===spaceId))
  assert.ok(operations.some(x=>x.id===X&&x.action==='enable'&&x.enabled===false))
  assert.ok(operations.some(x=>x.id===Y&&x.action==='enable'&&x.enabled===true))
  assert.ok(operations.some(x=>x.id===Z&&x.action==='bind'&&x.mode==='independent'&&x.enabled===false))
  assert.ok(operations.some(x=>x.id===M&&x.interrupt));assert.ok(!operations.some(x=>x.id===W))
  const after=registry.get(spaceId)
  assert.equal(after.isolationMode,'isolated');assert.equal(after.instancePolicy.inbound,'hidden')
  assert.equal(after.instancePolicy.features.hub,'off');assert.equal(after.instancePolicy.outboundActions.main,false)
  assert.deepEqual(after.pluginConfigsSnapshot,space.pluginConfigsSnapshot);assert.equal(after.context.spacePrompt,'original')
  assert.equal(registry.getTemplate('delta').savedAt,templateBefore.savedAt)
  await assert.rejects(apply(commit),/Preview changed/)
})

test('no implicit interruption, stale preview fails closed and AI flags cannot substitute for a person',async t=>{
  const {options,operations}=delta(t)
  for(const actor of [options.actor,{id:'main',human:false},{id:options.spaceId,human:true,delegated:true}]){
    const {previewToken}=await apply({...options,actor})
    await assert.rejects(apply({...options,actor,previewToken,interrupt:true,humanConfirmed:actor!==options.actor}),/person must confirm/)
  }
  const {previewToken}=await apply(options)
  await assert.rejects(apply({...options,previewToken,countCalls:()=>3,interrupt:true,humanConfirmed:true}),/Preview changed/)
  assert.equal(operations.length,0)
})

test('a rejected operation compensates only the bindings already changed',async t=>{
  const {options,Y,Z,operations}=delta(t)
  options.actions.run=async body=>{operations.push(body);return {ok:body.id!==Y,changed:true,error:'failure'}}
  const {previewToken}=await apply(options)
  await assert.rejects(apply({...options,previewToken,interrupt:true,humanConfirmed:true}),/failure/)
  assert.deepEqual(operations.map(x=>[x.action,x.id]),[['bind',Z],['enable',Y],['unbind',Z]])
})

test('assembled quick form has only two fields and returns to the new workspace without opening or starting it',async()=>{
  const script=fs.readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
  const start=script.indexOf('function CreateWorkspaceView(')
  const end=script.indexOf('\n      }',start)
  assert.ok(start>0 && end>start)
  const state=[],posted=[],routes=[]
  let cursor=0
  const React={Fragment:'fragment',useEffect(){},useRef:current=>({current}),useState(initial){
    const i=cursor++
    if(!(i in state))state[i]=initial
    return [state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v}]
  }}
  const render=vm.runInNewContext('('+script.slice(start,end)+'\n})',{
    React,h:(tag,props,...children)=>({tag,props:props||{},children:children.flat()}),roleText:(_,en)=>en,
    t:key=>key,languageButton:()=>null,useWsStore:()=>({catalog:{}}),policyFieldsValue:newPolicy,
    validWebPort:value=>value==='',postJson:async(route,body)=>{posted.push([route,body]);return {ok:true,data:{space:{id:'created'}}}},
    goHall:(page,extra)=>routes.push([page,extra.focusSpaceId]),
  })
  const nodes=node=>!node?.tag?[]:[node,...node.children.flatMap(nodes)]
  const view=()=>{cursor=0;return nodes(render({onBack(){}}))}
  const ways=view().filter(n=>n.props['data-mode'])
  assert.deepEqual(ways.map(n=>n.props['data-mode']),['quick','custom','template','copy'])
  ways[0].props.onClick()
  const inputs=()=>view().filter(n=>n.tag==='input'||n.tag==='select')
  assert.equal(inputs().length,2)
  inputs()[0].props.onChange({target:{value:'Example'}})
  inputs()[1].props.onChange({target:{value:'/project'}})
  await view().find(n=>n.props['data-action']==='create-submit').props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(posted)),[['/spaces/create',{name:'Example',creationMode:'quick',primaryDir:'/project'}]])
  assert.deepEqual(routes,[['home','created']])
})
