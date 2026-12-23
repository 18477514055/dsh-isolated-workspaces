import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {readSpaceLedgerSummary,ensureSpaceLedgerInitialized,mountSpaceLedgerBridge} from '../lib/ledger-bridge.js'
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
test('ledger bridge: private roots reject sibling prefixes, incomplete manifests, linked paths and unsafe previews',async t=>{
  const {primaryDir,space,write,mainHome}=setup(t)
  space.ledger={mode:'isolated-subdir',customMemoryRoot:'../project-private'}
  assert.throws(()=>ensureSpaceLedgerInitialized(space))
  space.ledger={mode:'shared-primary'}
  const f=write('project/.dsh-ledger.json','{')
  assert.throws(()=>ensureSpaceLedgerInitialized(space));assert.equal(fs.readFileSync(f,'utf8'),'{')
  write('outside/text.md','NOT FOR PREVIEW')
  fs.symlinkSync(path.join(mainHome,'outside'),path.join(primaryDir,'link'),'junction')
  for(const active of ['../outside/text.md','link/text.md']) {
    write('project/.dsh-ledger.json',JSON.stringify({protocolVersion:5,active}))
    const r=readSpaceLedgerSummary(space);assert.ok(r.unavailable);assert.equal(r.preview,'')
  }
  write('project/.dsh-ledger.json',JSON.stringify({protocolVersion:5,active:'notes.md'}));write('project/notes.md','OK')
  write('project/decisions/D1.md','A');write('project/decisions/INDEX.md','cache')
  const r=readSpaceLedgerSummary(space);assert.equal(r.protocolVersion,5);assert.equal(r.preview,'OK');assert.equal(r.decisionsCount,1)
})
test('ledger authority follows the space profile, not the main manifest or stale plugin selection',async t=>{
  const {spaceHome,space,write}=setup(t),name='dsh-ledger-memory'
  write('workspaces/ws-test/profiles/web/package.json',JSON.stringify({dsh:{profile:{bundles:[name]}}}))
  const ctx={get:()=>null},opts={spaceHome,ctx,getSpaceRecord:()=>space}
  assert.equal((await mountSpaceLedgerBridge(opts)).mode,'external')
  assert.equal((await mountSpaceLedgerBridge({...opts,safeMode:true})).mode,'safe-mode')
  space.plugins=[name];ctx.get=key=>key==='loader'?{entries:()=>[{options:{name,disabled:true}}]}:null
  assert.equal((await mountSpaceLedgerBridge(opts)).mode,'disabled')
  ctx.get=()=>null;write('workspaces/ws-test/profiles/web/package.json','{}')
  const fallback=await mountSpaceLedgerBridge(opts);t.after(()=>fallback.dispose());assert.equal(fallback.mode,'builtin-vendor')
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
