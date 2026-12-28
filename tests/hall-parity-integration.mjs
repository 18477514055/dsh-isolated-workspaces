import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {readSpaceLedgerSummary,ensureSpaceLedgerInitialized,mountSpaceLedgerBridge,resolveSpaceLedgerRoot} from '../lib/ledger-bridge.js'
import {installFixture,LEDGER} from './companion-fixture.mjs'
import {readSpaceSessionHistory,scanSpaceSessionsFromDisk,handleSpaceDelegateRoute} from '../lib/space-delegate.js'
import {inspectAbilities,changeAbilities,seedAbilities} from '../lib/hall/capabilities.js'
import {spaceDiagnostics} from '../lib/hall/doctor-runtime.js'
function setup(t){
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'main-parity-'))
  t.after(()=>safeRemoveDir(mainHome))
  const spaceId='ws-test',primaryDir=path.join(mainHome,'project'),spaceHome=path.join(mainHome,'workspaces',spaceId)
  const write=(rel,body)=>{const dest=path.join(mainHome,rel);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,body);return dest}
  const space={id:spaceId,primaryDir,ledger:{autoInit:false},allowedGroups:['builtin:shell'],allowedSkills:[]}
  const policy={spaceId,mainHome,spaceHome,primaryDir,getSpaceRecord:()=>space,updateSpaceRecord:changes=>Object.assign(space,changes)}
  fs.mkdirSync(primaryDir);fs.mkdirSync(spaceHome,{recursive:true})
  return {policy,mainHome,spaceHome,spaceId,primaryDir,space,write}
}
test('external ledger only: workspace never resolves, writes or previews private, malformed, linked or valid projects',t=>{
  const {primaryDir,space,write,mainHome}=setup(t)
  const reject=()=>{
    const init=ensureSpaceLedgerInitialized(space)
    assert.equal(init.ok,false);assert.equal(init.action,'external-only')
    assert.equal(resolveSpaceLedgerRoot(space),null)
    const summary=readSpaceLedgerSummary(space)
    assert.equal(summary.initialized,false);assert.equal(summary.unavailable,true);assert.equal(summary.preview,'')
    assert.equal(summary.decisionsCount,0);assert.equal(summary.ledgerRoot,undefined)
  }
  space.ledger={mode:'isolated-subdir',customMemoryRoot:'../project-private'}
  reject();assert.ok(!fs.existsSync(path.join(mainHome,'project-private')))
  space.ledger={mode:'shared-primary'}
  const f=write('project/.dsh-ledger.json','{')
  reject();assert.equal(fs.readFileSync(f,'utf8'),'{')
  write('outside/text.md','NOT FOR PREVIEW')
  fs.symlinkSync(path.join(mainHome,'outside'),path.join(primaryDir,'link'),'junction')
  for(const active of ['../outside/text.md','link/text.md']) {
    const source=JSON.stringify({protocolVersion:5,active})
    write('project/.dsh-ledger.json',source);reject();assert.equal(fs.readFileSync(f,'utf8'),source)
  }
  assert.equal(fs.readFileSync(path.join(mainHome,'outside/text.md'),'utf8'),'NOT FOR PREVIEW')
  write('project/.dsh-ledger.json',JSON.stringify({protocolVersion:5,active:'notes.md'}));write('project/notes.md','OK')
  write('project/decisions/D1.md','A');write('project/decisions/INDEX.md','cache')
  // Even a perfectly readable manifest does not authorize a sessionless read.
  const reads=[],open=fs.openSync,read=fs.readFileSync
  t.mock.method(fs,'openSync',function(file,...args){reads.push(file);return open(file,...args)})
  t.mock.method(fs,'readFileSync',function(file,...args){reads.push(file);return read(file,...args)})
  reject();assert.deepEqual(reads,[])
  assert.equal(read(path.join(primaryDir,'notes.md'),'utf8'),'OK')
  assert.equal(read(path.join(primaryDir,'decisions/D1.md'),'utf8'),'A')
  assert.ok(!fs.existsSync(path.join(primaryDir,'.ledger-memory.json')))
})
test('ledger authority follows the space profile, not the main manifest or stale plugin selection',async t=>{
  const {mainHome,spaceHome,space,primaryDir,write}=setup(t)
  const pkg=JSON.stringify({dsh:{profile:{bundles:[LEDGER]}}})
  write('profiles/desktop/package.json',pkg);installFixture(mainHome,'ledger','desktop')
  write('workspaces/ws-test/profiles/web/package.json',pkg)
  space.plugins=[LEDGER];space.ledger.autoInit=true
  const entry={options:{name:LEDGER},fiber:{uid:1,state:2}}
  const ctx={get:key=>key==='loader'?{entries:()=>[entry]}:null},opts={spaceHome,ctx,getSpaceRecord:()=>space,selection:'external'}
  const observer=await mountSpaceLedgerBridge(opts);t.after(()=>observer.dispose())
  assert.equal(observer.status,'missing','main, loader name and space bundle are insufficient')
  installFixture(spaceHome,'ledger');space.plugins=[]
  assert.equal(observer.mode,'external');assert.equal(observer.status,'ready');assert.equal(observer.id,LEDGER)
  assert.equal((await mountSpaceLedgerBridge({...opts,safeMode:true})).mode,'safe-mode')
  entry.options.disabled=true;space.plugins=[LEDGER];assert.equal(observer.status,'disabled');assert.equal(observer.available,false)
  entry.options.disabled=false;entry.fiber.state=3;assert.equal(observer.status,'error')
  entry.fiber.state=2;write('workspaces/ws-test/profiles/web/package.json','{}')
  assert.equal(observer.status,'missing');assert.equal(observer.resolveProjectRoot,undefined)
  assert.equal((await mountSpaceLedgerBridge({...opts,selection:'builtin'})).status,'missing')
  assert.deepEqual(fs.readdirSync(primaryDir),[])
})
test('disk history ignores injected input, other event roles and non-text blocks and rejects linked files',t=>{
  const {mainHome,spaceId,write}=setup(t),opts={mainHome,spaceId,sessionId:'sid'}
  const data=[{type:'session',id:'sid',agentPreset:'standard'},{type:'agent-preset/selected',data:{agentPreset:'minimal'}},
    {type:'user/message',data:{source:{kind:'plugin'},role:'user',content:'injected'}},{type:'tool/output',role:'assistant',content:'injected'},
    {type:'user/message',data:{source:{kind:'user'},content:'question'}},{type:'assistant/message',data:{message:{content:[{type:'thinking',text:'injected'},{type:'text',text:'answer'}]}}}].map(r=>JSON.stringify(r)).join('\n')
  const file=write('workspaces/ws-test/sessions/items/sid/session.v4.jsonl',data)
  assert.equal(scanSpaceSessionsFromDisk({...opts,query:'injected'}).length,0)
  const r=readSpaceSessionHistory(opts);assert.equal(r.agentPreset,'minimal');assert.deepEqual(r.recentMessages.map(m=>m.text),['question','answer'])
  const outside=write('foreign/session.v4.jsonl',data);fs.unlinkSync(file);fs.rmdirSync(path.dirname(file));fs.symlinkSync(path.dirname(outside),path.dirname(file),'junction')
  assert.equal(readSpaceSessionHistory(opts),null);assert.deepEqual(scanSpaceSessionsFromDisk(opts),[])
})
test('space-side workspace creation revalidates physical paths',async t=>{
  const {policy,mainHome}=setup(t),ctx={get:k=>k==='workspaceRegistry'?{create:()=>assert.fail('must not create')}:null}
  const result=await handleSpaceDelegateRoute({ctx,policy,method:'POST',route:'/internal/delegate/workspaces',body:{action:'create',path:mainHome}})
  assert.equal(result.status,403)
})
test('async runtime doctor, scoped setting seed, stale and unauthorized changes rejected',async t=>{
  const {policy,space,mainHome,write}=setup(t)
  write('profiles/desktop/cordis.patch.yml','- id: agent-loop\n  config: {maxParallelToolCalls: 50}\n- id: ui-cua\n  config: {enabled: true}\n')
  const file=write('workspaces/ws-test/profiles/web/cordis.patch.yml','- id: ui-cua\n  config: {enabled: false}\n')
  const ctx={get:key=>key==='skills'?{list:async()=>[{name:'fixture'}]}:null}
  const d=await spaceDiagnostics({ctx,policy,body:{action:'inspect'}})
  assert.ok(d.facts.find(f=>f.code==='skills').detail.includes('fixture'))
  const env={ctx,policy},v=await inspectAbilities(env)
  for(const [action,ids] of [['sync',['ui-cua.enabled']],['allow',['*']],['allow',['web_fetch']]]) assert.equal((await changeAbilities(env,{action,ids,revision:v.revision})).ok,false)
  const r=seedAbilities({space,mainHome});assert.deepEqual(r.ids,['agent-loop.maxParallelToolCalls'])
  assert.match(fs.readFileSync(file,'utf8'),/enabled: false/)
  assert.equal((await changeAbilities(env,{action:'sync',ids:r.ids,revision:v.revision})).ok,false)
})
