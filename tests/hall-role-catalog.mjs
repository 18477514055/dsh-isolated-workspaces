import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply,name } from '../lib/index.js'
import { startHall } from '../lib/hall/standalone.js'
import { mainLink } from '../lib/hall/link.js'
import { readSpacePreset } from '../lib/hall/role-profile.js'
import { liveRoleCatalog, offlineRoleCatalog } from '../lib/hall/role-catalog.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const url=`/${name}/hall/role-catalog`
function fixture(t) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'role-picker-'))
  t.after(()=>safeRemoveDir(home))
  const save=(file,value)=>{
    const target=path.join(home,file)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    fs.writeFileSync(target,typeof value==='string' ? value : JSON.stringify(value))
    return target
  }
  return {home,save}
}
function clean(data) {
  assert.doesNotMatch(JSON.stringify(data),/hidden|private|sessionId|prompt|apiKey|resourceBase|toolSchema|modelConfig|password/i)
}
function register(t,home,config={}) {
  let route
  const services={
    profileContext:{home},
    webServer:{register(r){if(r.path===`/${name}`) route=r;return ()=>{}}},
    agentDefaultModel:{currentSelection:()=>({provider:'demo',model:'writer',reasoningEffort:'high',apiKey:'hidden'})},
    agentPresets:{defaultId:'author',list:async()=>[{id:'author',name:'Author',prompt:'hidden'},{id:'hidden',broken:true}]},
    llm:{listProviders:()=>['demo','broken'],listModels:async provider=>{
      if (provider==='broken') throw Error('private')
      return [{id:'writer',name:'Writer',modelConfig:'hidden'},{id:'reader',name:'Reader'}]
    },resolveModelInfo:()=>({reasoning:{efforts:[{id:'low'},'high',{id:'low'}]}})},
    skills:{list:async()=>[{name:'write',description:'Text',resourceBase:'hidden'},{name:'read',description:'C:\\private\\test'}]},
    tools:{names:()=>({known:new Set(['read','pwsh','mcp__test__example'])}),visible:()=>[{definition:{name:'read',toolSchema:'hidden'}}]},
  }
  const ctx={webServer:services.webServer,get:key=>services[key],provide:(key,v)=>{services[key]=v}}
  const stop=apply(ctx,{...config,autoStartKeepAlive:false})
  t.after(()=>stop())
  assert.equal(route.auth,'required')
  return async()=>{
    let result
    await route.handler({url:url+'?spaceId=other',method:'GET',headers:{}},{writeHead(n,h){assert.equal(n,200);assert.equal(h['cache-control'],'no-store')},end(body){result=JSON.parse(body)}})
    clean(result);return result
  }
}

test('live authenticated route reads current host metadata without leaking service objects',async t=>{
  const {home}=fixture(t)
  const read=register(t,home)
  const data=await read()
  assert.equal(data.source,'live')
  assert.deepEqual(data.defaults,{modelPreference:'demo/writer',reasoningEffort:'high',presetId:'author'})
  assert.deepEqual(data.models.map(m=>m.id),['demo/reader','demo/writer'])
  assert.deepEqual(data.models[1].reasoningEfforts,['low','high'])
  assert.deepEqual(data.presets,[{id:'author',name:'Author'}])
  assert.deepEqual(data.skills,[{id:'read',name:'read',description:''},{id:'write',name:'write',description:'Text'}])
  assert.deepEqual(data.groups.map(g=>g.id),['builtin:filesystem','builtin:shell','mcp:test'])
  assert.equal(data.tools.length,3)
  assert.equal(fs.existsSync(path.join(home,'plugin-data',name,'role-catalog.json')),false)
})

test('space GET uses only guarded workspace inventory, active flows and local L2',async t=>{
  const {home,save}=fixture(t)
  const spaceHome=path.join(home,'workspaces/ws-local')
  save('workspaces/ws-local/workspace.json',{id:'ws-local',experienceMode:'studio',isolationMode:'isolated',
    models:{allowed:['demo/writer']},allowedSkills:['write'],allowedGroups:['builtin:filesystem']})
  save('workspaces/ws-local/studio/flows/library.json',{schema:1,items:[
    {id:'revise',kind:'flow',status:'enabled',versions:[{data:{name:'Revise',prompt:'hidden'}}]},
    {id:'hidden',kind:'flow',status:'disabled'}]})
  save('profiles/desktop/cordis.patch.yml',[{id:'llm-pi-ai',config:{providers:{hidden:{models:['hidden']}}}}])
  const read=register(t,home,{mode:'space',spaceId:'ws-local',spaceHome,mainHome:home,isolationMode:'isolated',primaryDir:home})
  const data=await read()
  assert.equal(data.source,'space')
  assert.deepEqual(data.models.map(m=>m.id),['demo/writer'])
  assert.deepEqual(data.skills.map(s=>s.id),['write'])
  assert.deepEqual(data.groups.map(g=>g.id),['builtin:filesystem'])
  assert.deepEqual(data.tools.map(s=>s.id),['read'])
  assert.deepEqual(data.flows,[{id:'revise',name:'Revise'}])
})

test('space preset is optional, literal and never follows a redirected profile',t=>{
  const {home,save}=fixture(t)
  assert.equal(readSpacePreset(home,'ws-empty'),'')
  assert.equal(readSpacePreset(home,'../escape'),'')
  assert.deepEqual(fs.readdirSync(home),[])
  const file='workspaces/ws-local/profiles/web/cordis.patch.yml'
  save(file,'- id: agent-preset-registry\n  config:\n    selectedDefault: !!js hidden\n')
  assert.equal(readSpacePreset(home,'ws-local'),'')
  save(file,[{id:'agent-preset-registry',config:{selectedDefault:'draft'}}])
  assert.equal(readSpacePreset(home,'ws-local'),'draft')
  const link=path.join(home,'workspaces/ws-other')
  fs.symlinkSync(path.join(home,'workspaces/ws-local'),link,'junction')
  try { assert.equal(readSpacePreset(home,'ws-other'),'') } finally { fs.unlinkSync(link) }
})

test('partial startup retains declared defaults, rejects secrets, and does not read the owner for a space',async t=>{
  const {home,save}=fixture(t)
  save('profiles/desktop/cordis.patch.yml',[
    {id:'agent-default-model',config:{provider:'demo',model:'current',reasoningEffort:'high'}},
    {id:'llm-pi-ai',config:{providers:{demo:{models:[{id:'current',name:'password=hidden'},{id:'C:/private'}]}}}},
  ])
  const ctx={get(){throw Error('private')}}
  const main=await liveRoleCatalog({ctx,models:[],mainHome:home});clean(main)
  assert.deepEqual(main.models,[{id:'demo/current',name:'demo/current',reasoningEfforts:[]}])
  assert.equal(main.defaults.reasoningEffort,'high')
  const policy={getSpaceRecord:()=>({allowedSkills:[]}),spaceHome:home}
  const local=await liveRoleCatalog({ctx,models:[],mainHome:home,policy});clean(local)
  assert.deepEqual(local.models,[]);assert.equal(local.defaults.modelPreference,'')
})

test('cold hall: offline → signed live publication → snapshot; no main launch or writes by GET',async t=>{
  const {home,save}=fixture(t), history=[]
  save('profiles/desktop/cordis.patch.yml',[
    {id:'agent-default-model',config:{provider:'demo',model:'writer',reasoningEffort:'low',apiKey:'hidden'}},
    {id:'agent-preset-registry',config:{selectedDefault:'author'}},
    {id:'llm-pi-ai',config:{providers:{demo:{models:[{id:'writer',name:'Writer',reasoningEfforts:['low','high']}],password:'hidden'}}}},
    {insert:[{id:'mcp-server-test',name:'@deepseek-ai/dsh-mcp-manager/server',config:{serverName:'test',args:['hidden']}}]},
    {id:'mcp-manager',config:{servers:{hidden:{disabled:true}}}}])
  save('skills/writer/SKILL.md','private');save('.agent-presets/author.yml','private')
  const hall=await startHall({mainHome:home,onMain:action=>history.push(action)},async({registry})=>({
    hostManager:new SpaceHostManager({registry}),close(){},setMainProxyUrl(){}}))
  const saved=new Map(Object.keys(hall.mainEnv).map(k=>[k,process.env[k]]))
  Object.assign(process.env,hall.mainEnv)
  try {
    const {origin}=hall
    assert.equal((await fetch(origin+url)).status,401)
    const {session}=await (await fetch(origin+'/session',{method:'POST',headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({ticket:new URL(hall.url).hash.slice(1)})})).json()
    const headers={'x-hall-session':session,origin,'content-type':'application/json'}
    const read=async()=> (await fetch(origin+url,{headers})).json()
    const cold=await read();clean(cold)
    assert.equal(cold.source,'offline')
    assert.deepEqual(cold.defaults,{modelPreference:'demo/writer',reasoningEffort:'low',presetId:'author'})
    assert.deepEqual(cold.models[0].reasoningEfforts,['low','high'])
    assert.deepEqual(cold.skills.map(s=>s.id),['writer'])
    assert.deepEqual(cold.groups.map(g=>g.id),['mcp:test'])
    assert.ok(cold.presets.some(p=>p.id==='author'))
    const file=path.join(home,'plugin-data',name,'role-catalog.json')
    assert.equal(fs.existsSync(file),false)
    assert.notEqual((await fetch(origin+url,{method:'POST',headers,body:'{}'})).status,200)
    const roleCatalog={...cold,source:'live',prompt:'hidden',tools:[{id:'read',name:'read',sessionId:'hidden'}]}
    assert.equal((await mainLink()({kind:'catalog',roleCatalog})).ok,true)
    const live=await read();clean(live);assert.equal(live.source,'live');assert.equal(live.tools.length,1)
    const before=fs.statSync(file).mtimeMs;clean(JSON.parse(fs.readFileSync(file)))
    await hall.mainChanged({state:'stopped'})
    assert.deepEqual(await read(),{...live,source:'snapshot'})
    assert.equal(fs.statSync(file).mtimeMs,before)
    assert.deepEqual(history,[])
    save(path.relative(home,file),'{broken')
    assert.deepEqual(offlineRoleCatalog(home),cold)
  } finally {
    for(const [k,v] of saved) if(v===undefined)delete process.env[k];else process.env[k]=v
    await hall.close()
  }
})
