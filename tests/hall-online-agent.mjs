import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {createOnlineAssets} from '../lib/online-assets.js'
import {createOnlineStore} from '../lib/online-store.js'
import {installWorkspaceManagementTools} from '../lib/workspace-tools.js'
import {buildWorkspaceGuideSkillMarkdown,buildWorkspaceIdentityBrief,WORKSPACE_MANAGEMENT_TOOLS} from '../lib/workspace-skill.js'

// Real tool, token store and service; no external requests, installed code or real profiles.
const tool = 'workspace_online_extensions'
const source = '@example/fixture'
const mcp = {kind:'mcp',action:'preview',source,name:'demo',bin:'demo-server',args:['--format','json']}
function fixture(t,online=true) {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'dshws-online-agent-'))
  const spaceId = 'test-agent', spaceHome = path.join(mainHome,'workspaces',spaceId)
  fs.mkdirSync(spaceHome,{recursive:true})
  const record = {id:spaceId,name:'Fixture'}
  const policy = {spaceId,mainHome,spaceHome,getSpaceRecord:()=>record}
  const state = {decision:'allowed-once',available:true,role:false,latest:'1.2.3'}
  const specs = new Map(), approvals = [], calls = [], changes = [], resolutions = []
  const tools = {register(spec){specs.set(spec.name,spec);return ()=>specs.delete(spec.name)}}
  const approval = {async request(req){
    approvals.push(req)
    return typeof state.decision==='function'?state.decision(req):state.decision
  }}
  const dispatch = createOnlineAssets({policy},async()=>({
    createOnlineStore(env){
      const store=createOnlineStore(env,{
        async stage(plan,dir){fs.writeFileSync(path.join(dir,'installed.txt'),JSON.stringify(plan),{flag:'wx'})},
        async activate(plan,dir){assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'installed.txt'),'utf8')),plan);state.active=plan},
        async deactivate(){state.active=null},async status(){return 'saved'},
      })
      return {...store,async change(input,ctx){const result=await store.change(input,ctx);changes.push(input);return result}}
    },
    npmInfo(pkg,version){
      resolutions.push([pkg,version])
      return {source:pkg,version:version==='latest'?state.latest:version,integrity:'fixture-integrity',tarball:'private-download-url',
        bins:['demo-server','second'],dsh:{bundle:{patch:'fixture'}},dependencies:2,description:'DO NOT TRUST'}
    },
    previewGithub:a=>({name:a.name,source:a.source,path:a.path,version:'a'.repeat(40),ref:'main',content:'raw body'}),
    npmVersions:()=>['1.2.3','1.2.4'], searchMarket:()=>({items:[{source}],more:true}),
  }))
  const opts = {
    ctx:{get:key=>key==='tools'?tools:key==='approval'&&state.available?approval:null},policy,
    getRoles:()=>({getRolePolicy:sid=>sid==='sid'&&state.role}),
    requestSpaceReload:()=>assert.fail('unexpected reload'),
  }
  if(online) opts.onlineAssets=async(input,ctx)=>{calls.push({input,ctx});return dispatch(input,ctx)}
  const installation = installWorkspaceManagementTools(opts)
  t.after(()=>{installation.dispose();dispatch.dispose();safeRemoveDir(mainHome)})
  const ctx={agent:{session:{header:{id:'sid'}}},callId:'test-call',signal:new AbortController().signal}
  const run=(args,context=ctx)=>specs.get(tool).execute(args,context)
  const pass=async(args,context)=>{const r=await run(args,context);assert.equal(r.ok,true,r.error);return JSON.parse(r.data)}
  return {run,pass,ctx,state,policy,specs,approvals,calls,changes,resolutions,record}
}

test('online registration is conditional, guide and public schema exclude receipt and grants',t=>{
  const offline=fixture(t,false),{specs}=fixture(t)
  assert.equal(offline.specs.has(tool),false)
  assert.ok(offline.specs.has('workspace_extensions'))
  assert.deepEqual([...specs.keys()],WORKSPACE_MANAGEMENT_TOOLS)
  const {properties,required}=specs.get(tool).parameters
  assert.deepEqual(required,['kind','action'])
  assert.deepEqual(properties.scope.enum,['space'])
  assert.ok(!properties.action.enum.includes('receipt'))
  for(const k of ['expected','confirmed','userApproved','approved','autoReload'])assert.ok(!Object.hasOwn(properties,k))
  const guide=buildWorkspaceGuideSkillMarkdown({})
  for(const word of [tool,'update:true','rollback','单次','needsReload','Host'])assert.ok(guide.includes(word),word)
  assert.ok(buildWorkspaceIdentityBrief({}).includes(tool))
})

test('role and safe mode: read and preview only; multiple bins require another preview',async t=>{
  const {state,policy,run,pass,approvals,changes}=fixture(t)
  for(const role of [true,false]){
    state.role=role;policy.safeMode=!role
    assert.equal((await pass({action:'search',kind:'plugin',query:'demo',page:1})).more,true)
    assert.deepEqual((await pass({action:'list',kind:'mcp'})).items,[])
    assert.deepEqual((await pass({action:'updates',kind:'mcp'})).items,[])
    assert.deepEqual((await pass({action:'versions',kind:'mcp',source})).versions,['1.2.3','1.2.4'])
    const {token,preview}=await pass({...mcp,bin:undefined})
    assert.equal(token,null);assert.equal(preview.bins.length,2)
    const ticket=await pass(mcp)
    assert.equal(ticket.readOnly,true)
    for(const action of ['install','update','enable','disable','rollback','remove']){
      const key=['install','update'].includes(action)?{token:ticket.token}:{name:'demo'}
      assert.equal((await run({kind:'mcp',action,...key})).ok,false)
    }
  }
  assert.equal(approvals.length+changes.length,0)
})

test('bad pages, sensitive or misleading arguments and unavailable rollback never open an approval card',async t=>{
  const {run,pass,approvals,changes}=fixture(t)
  for(const args of [['--token','fixture'],['Bearer fixture'],['--cookie','fixture'],['ok\u202efake']]){
    const result=await run({...mcp,args})
    assert.equal(result.ok,false);assert.doesNotMatch(result.error,/fixture/)
  }
  assert.equal((await run({kind:'plugin',action:'search',page:0})).ok,false)
  assert.equal(approvals.length,0)
  const {token}=await pass(mcp)
  await pass({kind:'mcp',action:'install',token})
  const rollback=await run({kind:'mcp',action:'rollback',name:'demo'})
  assert.equal(rollback.ok,false);assert.match(rollback.error,/No previous version/)
  assert.equal(approvals.length,1);assert.equal(changes.length,1)
})

test('one approval binds the preview, exact version and arguments even if latest or caller input changes',async t=>{
  const {run,pass,state,ctx,approvals,changes,resolutions,calls}=fixture(t)
  const preview=await pass(mcp)
  const input={kind:'mcp',action:'install',token:preview.token}
  assert.equal(preview.preview.version,'1.2.3')
  assert.doesNotMatch(JSON.stringify(preview),/private-download-url|--format/)
  for(const extra of [{scope:'main'},{action:'receipt'},{kind:'plugin'},{action:'update'},{token:''},{version:'4.0.0'},{source:'other'},{expected:'x'},{confirmed:true},{userApproved:true},{name:'other'},{args:[]},{spaceId:'other'}]){
    assert.equal((await run({...input,...extra})).ok,false)
  }
  assert.equal((await run(input,{agent:{session:{id:'other'}}})).ok,false)
  assert.equal(approvals.length,0)
  state.decision=()=>{state.latest='2.0.0';input.token='other';input.kind='plugin';return 'allowed-once'}
  const result=await pass(input)
  assert.ok(result.needsReload);assert.match(result.summary,/手动重载/)
  assert.doesNotMatch(JSON.stringify(result),/--format|private-download-url/)
  assert.equal(changes.length,1);assert.equal(approvals.length,1)
  assert.deepEqual(resolutions,[[source,'latest']])
  const {plan}=changes[0]
  assert.deepEqual(state.active,plan)
  assert.equal(plan.version,'1.2.3');assert.equal(plan.source,source);assert.equal(plan.integrity,'fixture-integrity')
  assert.equal(plan.bin,mcp.bin);assert.deepEqual(plan.args,mcp.args)
  const card=approvals[0]
  assert.equal(card.toolName,tool);assert.equal(card.agent,ctx.agent);assert.equal(card.callId,ctx.callId);assert.equal(card.signal,ctx.signal)
  for(const text of [card.reason,card.displayReason.zh,card.displayReason.en]){
    for(const word of ['space:test-agent','mcp',source,plan.version,plan.bin,...plan.args,'Host'])assert.ok(text.includes(word),word)
    assert.doesNotMatch(text,/DO NOT TRUST|private-download-url/);assert.ok(!text.includes(preview.token))
  }
  assert.deepEqual(calls.slice(-2).map(c=>c.input),['receipt','install'].map(action=>({kind:'mcp',action,token:preview.token})))
  assert.ok(calls.slice(-2).every(c=>c.ctx===ctx))
  assert.equal((await run({kind:'mcp',action:'install',token:preview.token})).ok,false)
  assert.equal(approvals.length,1)
})

test('updating, toggling, reverting and removing require separate matching approvals; stale target fails',async t=>{
  const {state,run,pass,approvals,changes,calls}=fixture(t)
  const kind='plugin',name=source
  const initial=await pass({kind,action:'preview',source})
  await pass({kind,action:'install',token:initial.token})
  state.latest='1.2.4'
  const update={kind,name,action:'preview',update:true}
  assert.equal((await run({...update,source:'elsewhere'})).ok,false)
  const {token}=await pass(update)
  assert.equal((await run({kind,action:'install',token})).ok,false)
  await pass({kind,action:'update',token})
  assert.equal(changes[1].plan.version,'1.2.4')
  assert.equal(changes[1].plan.source,source)
  // While the first card is open, another approved action changes only the
  // enabled state. Even with the same plan and version the old card is stale.
  state.decision=async()=>{state.decision='allowed-once';await pass({kind,name,action:'disable'});return 'allowed-once'}
  const stale=await run({kind,name,action:'remove'})
  assert.equal(stale.ok,false);assert.match(stale.error,/changed/i);assert.equal(changes.length,3)
  for(const action of ['enable','rollback','remove']){
    await pass({kind,name,action})
    assert.ok(calls.at(-1).input.expected)
    assert.ok(approvals.at(-1).reason.includes(source))
    if(action==='rollback'){
      assert.match(approvals.at(-1).displayReason.en,/1\.2\.4 → 1\.2\.3/)
      assert.equal(state.active.version,'1.2.3');assert.equal(state.active.source,source)
    }
  }
  assert.deepEqual((await pass({kind,action:'list'})).items,[])
  assert.equal(approvals.length,7);assert.equal(changes.length,6)
})

test('no writes on denial, missing channel, abort, role/session change or archival',async t=>{
  const {run,pass,state,ctx,record,changes}=fixture(t)
  const {token}=await pass(mcp)
  const write={kind:'mcp',action:'install',token}
  assert.equal((await run(write,{})).ok,false)
  state.available=false;assert.equal((await run(write)).ok,false);state.available=true
  for(const decision of [true,'allowed','always','cancelled','unavailable','rejected',()=>{throw Error('private diagnostic')}]){
    state.decision=decision
    const result=await run(write)
    assert.equal(result.ok,false);assert.doesNotMatch(result.error,/private diagnostic/)
  }
  const ac=new AbortController()
  state.decision=()=>{ac.abort();return 'allowed-once'}
  assert.equal((await run(write,{...ctx,signal:ac.signal})).ok,false)
  state.decision=()=>{state.role=true;return 'allowed-once'}
  assert.equal((await run(write)).ok,false);state.role=false
  state.decision=()=>{ctx.agent.session.header.id='other';return 'allowed-once'}
  assert.equal((await run(write)).ok,false);ctx.agent.session.header.id='sid'
  state.decision=()=>{record.archived=true;return 'allowed-once'}
  assert.equal((await run(write)).ok,false);assert.equal(changes.length,0)
})

test('GitHub approvals show repository, path and pinned commit; remote MCP uses endpoint, not npm',async t=>{
  for(const item of [{kind:'skill',name:'fixture',path:'skills/fixture'},{kind:'local_tool',name:'spacejs_demo',path:'example.mjs'},
    {kind:'mcp',source:'https://example.org/mcp',name:'demo'}]){
    const {pass,approvals,resolutions,changes}=fixture(t)
    const {preview,token}=await pass({action:'preview',source:'example/repo',...item})
    assert.ok(!('content' in preview))
    await pass({kind:item.kind,action:'install',token})
    const text=approvals[0].displayReason.zh
    for(const v of [item.name,preview.source,preview.version,item.path||'streamable-http'])assert.ok(text.includes(v),v)
    assert.equal(changes[0].plan.version,preview.version);assert.equal(resolutions.length,0)
  }
})
