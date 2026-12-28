import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { installToolGateBridge,loadExternalToolGroupMap } from '../lib/tool-gate-bridge.js'
import { installFixture,AXIS,HUB } from './companion-fixture.mjs'
import { DEFAULT_GROUPS, pluginExceptions } from '../lib/group-policy.js'
import { WorkspaceRegistry, normalizeSpaceRecord } from '../lib/registry.js'
import { gateView } from '../lib/studio/presets-policy.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { spaceDiagnostics } from '../lib/hall/doctor-runtime.js'

function fixture(t, groups, legacy=false) {
  const spaceHome=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'plugin-gate-')))
  const rec={plugins:legacy?['dsh-int-tool-visibility-gate']:[],allowedGroups:groups}
  const events=new EventEmitter(), names=new Set(['ledger_read','ledger_write','fresh_extension','survey','Read','PowerShell','ask_user_question','mcp__db__list','workspace_inspect','run_code'])
  if(!legacy){
    installFixture(spaceHome,'axis')
    fs.writeFileSync(path.join(spaceHome,'profiles/web/package.json'),JSON.stringify({dsh:{profile:{bundles:[AXIS]}}}))
  }
  const catalog=path.join(spaceHome,'plugin-data',legacy?'dsh-int-tool-visibility-gate':`${AXIS}/gate`,'catalog.json')
  fs.mkdirSync(path.dirname(catalog),{recursive:true})
  fs.writeFileSync(catalog,JSON.stringify({plugins:{demo:{tools:['survey','Read','PowerShell','mcp__db__list']}}}))
  const ctx={on(k,fn){events.on(k,fn);return ()=>events.off(k,fn)},tools:{names:scope=>({known:new Set([...names,...(scope?['scope_only']:[])])})}}
  const getSpaceRecord=()=>rec, gate=installToolGateBridge({ctx,spaceHome,getSpaceRecord})
  const layers=new Set(), agent={status:'idle',session:{id:'a'},ctx:{tools:{restrict({deny}){layers.add(deny);return ()=>layers.delete(deny)}}}}
  events.emit('agent/created',agent)
  const denied=()=>new Set([...layers].flat())
  t.after(()=>{gate.dispose();assert.equal(layers.size,0);safeRemoveDir(spaceHome)})
  return {rec,names,agent,events,gate,spaceHome,denied,view:()=>gate.buildTriStateView('a',agent),preset:()=>gateView({toolGate:gate,getSpaceRecord},'a')}
}

for (const legacy of [true,false]) test(`plugin defaults, native ceiling, late tools, L3 and per-group exclusions (legacy=${legacy})`,t=>{
  const {rec,names,agent,events,gate,view,denied,preset}=fixture(t,['plugin:*'],legacy)
  assert.deepEqual(denied(),new Set(['Read','PowerShell','ask_user_question','mcp__db__list','scope_only']))
  const row=g=>view().groups.find(x=>x.groupId===g)
  assert.equal(row('plugin:dsh-ledger-memory').l3Enabled,true)
  assert.equal(row('plugin:demo').l2Allowed,true)
  assert.deepEqual(row('plugin:ungrouped').tools,['fresh_extension'])
  names.add('new_extension');events.emit('tools/change')
  assert.equal(denied().has('new_extension'),false)
  assert.equal(preset().reason('survey'),null)
  gate.setL3ForSession('a',{hiddenTools:['LEDGER_READ'],hiddenGroups:['plugin:demo']})
  assert.ok(denied().has('ledger_read') && denied().has('survey') && !denied().has('ledger_write'))
  assert.equal(gate.computeDenySet('b').has('survey'),false)
  gate.setL3ForSession('a',{reset:true})
  agent.status='running'
  rec.allowedGroups=pluginExceptions(['plugin:*','tool:survey'],[],['plugin:demo'])
  events.emit('workspace/changed');assert.equal(denied().has('survey'),false)
  events.emit('session/event',agent.session,{type:'step/end'})
  assert.ok(denied().has('survey'));assert.equal(row('plugin:demo').intermediateDisabled,true)
  assert.equal(preset().reason('survey'),'space')
  rec.allowedGroups=pluginExceptions([...rec.allowedGroups,'plugin:demo'],['plugin:demo'])
  events.emit('workspace/changed');assert.equal(denied().has('survey'),false)
})

test('a namesake or a modified owner cannot assign a tool to an allowed plugin',t=>{
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'plugin-gate-unverified-')))
  t.after(()=>safeRemoveDir(root))
  const dir=installFixture(root,'axis'),profile=path.join(root,'profiles/web')
  fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({dsh:{profile:{bundles:[AXIS,HUB]}}}))
  const other=path.join(profile,'node_modules',HUB);fs.mkdirSync(other)
  fs.writeFileSync(path.join(other,'package.json'),JSON.stringify({name:HUB,version:'0.1.0'}))
  for(const id of [HUB,AXIS]){
    const gate=path.join(root,'plugin-data',id,'gate');fs.mkdirSync(gate,{recursive:true})
    fs.writeFileSync(path.join(gate,'catalog.json'),JSON.stringify({plugins:{[id===HUB?'untrusted':'verified']:{tools:['survey']}}}))
  }
  assert.equal(loadExternalToolGroupMap(root,'web').survey,'plugin:verified')
  fs.appendFileSync(path.join(dir,'lib/client.js'),'\n// modified')
  assert.equal(loadExternalToolGroupMap(root,'web').survey,undefined)
})

test('stored strict groups, empty lists and creation defaults stay distinct',t=>{
  const old=['builtin:shell','mcp:db']
  const {denied,spaceHome}=fixture(t,old)
  assert.ok(denied().has('ledger_read') && denied().has('fresh_extension'))
  assert.deepEqual(normalizeSpaceRecord({allowedGroups:old}).allowedGroups,old)
  const r=new WorkspaceRegistry({mainHome:path.join(spaceHome,'main')})
  const primaryDir=path.join(spaceHome,'project');fs.mkdirSync(primaryDir)
  assert.deepEqual(r.create({name:'default',primaryDir}).allowedGroups,DEFAULT_GROUPS)
  assert.deepEqual(r.create({name:'strict',primaryDir,allowedGroups:[]}).allowedGroups,[])
})

test('doctor distinguishes missing and expressly disabled ledger groups',async t=>{
  const {gate,rec}=fixture(t,['builtin:filesystem'])
  const check=async()=> (await spaceDiagnostics({ctx:{},policy:{getSpaceRecord:()=>rec},toolGate:gate,body:{action:'inspect'}})).facts.find(x=>x.code==='plugin_l2' && x.detail.includes('ledger'))
  assert.equal((await check()).severity,'warning')
  rec.allowedGroups=['plugin:*','deny:plugin:dsh-ledger-memory']
  assert.equal((await check()).severity,'info')
  rec.allowedGroups=['plugin:*'];assert.equal(await check(),undefined)
})

test('out-of-process policy changes refresh a mounted agent in both directions',async t=>{
  const {rec,spaceHome,denied}=fixture(t,[])
  const file=path.join(spaceHome,'workspace.json')
  for(const open of [true,false]) {
    rec.allowedGroups=open?['plugin:*']:[]
    fs.writeFileSync(file,JSON.stringify(rec))
    for(let i=0;i<65 && denied().has('ledger_read')===open;i++) await wait(50)
    assert.equal(denied().has('ledger_read'),!open)
  }
})
