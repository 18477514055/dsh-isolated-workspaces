import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {WorkspaceRegistry} from '../lib/registry.js'
import {resolveSpaceHome} from '../lib/paths.js'
import {generateSpaceProfile,readSpaceDirectMcpServers,refreshIsolatedAssetsFromMain} from '../lib/generator.js'
import {createIsolationPlans} from '../lib/isolation-plan.js'
import {credentialMove,WorkspaceCredentialsProvider} from '../lib/credentials-ro.js'
import {newPolicy} from '../lib/instance-policy.js'

function write(file,data) {
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data))
}
function fixture(t,options={}) {
  const mainHome=fs.mkdtempSync(path.join(os.tmpdir(),'ws200-move-'))
  t.after(()=>fs.rmSync(mainHome,{recursive:true,force:true}))
  const registry=new WorkspaceRegistry({mainHome}),primaryDir=path.join(mainHome,'project')
  fs.mkdirSync(primaryDir)
  const desktop=path.join(mainHome,'profiles','desktop'), plugin=path.join(desktop,'node_modules','ws-move-example')
  write(path.join(plugin,'package.json'),{name:'ws-move-example',version:'1.0.0'})
  write(path.join(plugin,'index.js'),'export default 1')
  write(path.join(desktop,'package.json'),{dependencies:{'ws-move-example':'1.0.0'},dsh:{profile:{bundles:['ws-move-example']}}})
  write(path.join(desktop,'cordis.patch.yml'),[{id:'mcp-manager',config:{servers:{example:{command:'example'},web:{url:'http://127.0.0.1:18700'}}}},
    {id:'llm-pi-ai',config:{providers:{sample:{apiKeyEnv:'TEST_MOVE_KEY',baseURL:'https://sample.invalid/',api:'openai-completions',models:[{id:'demo'}]}}}}])
  write(path.join(mainHome,'.credentials.yaml'),'refs:\n  TEST_MOVE_KEY: fixture-main\n  NOT_BORROWED: fixture-never\n')
  const skill='ws-move-example', source=path.join(mainHome,'skills',skill,'SKILL.md')
  write(source,'one')
  const space=registry.create({name:'Move',primaryDir,plugins:['ws-move-example'],allowedGroups:['mcp:example','mcp:web'],allowedSkills:[skill],
    instancePolicy:newPolicy({outbound:'collab'}),...options})
  const spaceId=space.id,home=resolveSpaceHome(mainHome,spaceId),local=path.join(home,'skills',skill,'SKILL.md')
  const profile=path.join(home,'profiles','web'),patch=path.join(profile,'cordis.patch.yml')
  generateSpaceProfile({mainHome,space,forceSnapshotCredentials:true})
  const status={state:'stopped',busy:false,unknown:false},stops=[]
  const hostManager={getStatus:()=>({...status}),inspectSpaceActivity:async()=>({unknown:status.unknown,hasBlockingWork:status.busy}),
    async closeTab(id,opts){stops.push([id,opts]);status.state='stopped';return {ok:true}}}
  const plans=createIsolationPlans({registry,mainHome,hostManager})
  t.after(()=>plans.dispose())
  const actor={id:'main',human:true,hall:true}
  const run=(action,data={})=>plans.run({spaceId,action,...data},actor)
  async function move(isolationMode) {
    const p=await run('preview',{isolationMode});assert.equal(p.state,'preview',JSON.stringify(p))
    const r=await run('commit',{planId:p.planId});assert.equal(r.state,'done',JSON.stringify(r));return r
  }
  return {mainHome,spaceId,registry,home,skill,local,plugin,source,profile,patch,plans,run,move,status,stops}
}

test('Q165/170: explicit references only, local wins; replacing the same key never borrows a different identity',async t=>{
  const {home:spaceHome,mainHome}=fixture(t)
  const localPath=path.join(spaceHome,'.credentials.local.yaml'),mainPath=path.join(mainHome,'.credentials.yaml')
  const providers={test:{apiKeyEnv:'TEST_MOVE_KEY'},other:{apiKeyEnv:'MY_LOCAL'}}
  write(localPath,'refs:\n  MY_LOCAL: fixture-local\n')
  const params={mainHome,spaceHome,providers,allowMain:true,explicit:true}
  const first=credentialMove(params)
  assert.deepEqual(first.accounts.map(a=>a.id),['provider:test'])
  assert.throws(()=>first.apply(['provider:other']))
  first.apply([])
  assert.doesNotMatch(fs.readFileSync(localPath,'utf8'),/fixture-main|fixture-never/)
  const back=credentialMove({...params,returning:true});assert.deepEqual(back.borrow,['test']);back.apply([])
  const service=new WorkspaceCredentialsProvider(null,{mainPath,localPath,watch:false,restrictBorrow:true})
  t.after(()=>service.dispose())
  assert.equal((await service.resolve('TEST_MOVE_KEY')).value,'fixture-main')
  assert.equal(await service.resolve('NOT_BORROWED'),undefined)
  write(mainPath,'refs:\n  TEST_MOVE_KEY: fixture-replacement\n')
  service.reloadMainSync()
  assert.equal(await service.resolve('TEST_MOVE_KEY'),undefined)
  assert.equal((await service.resolve('MY_LOCAL')).value,'fixture-local')
})

test('Q160–163: no legacy snapshots; cold start keeps local plugins, tools and skills after source removal',async t=>{
  const f=fixture(t,{isolationMode:'isolated',isolationOptions:{physicalCopyAssets:false,initialCredentialsSnapshot:true,credentialsPolicy:'layered-ro'}})
  assert.equal(fs.existsSync(path.join(f.home,'.credentials.local.yaml')),false)
  assert.match(fs.readFileSync(f.patch,'utf8'),/isolatedLocalOnly: true/)
  const space=f.registry.get(f.spaceId),tool=path.join(f.mainHome,'plugin-data','dsh-isolated-workspaces','tools','example.mjs')
  write(tool,'export default 1');space.allowedLocalTools=['example']
  generateSpaceProfile({space,mainHome:f.mainHome})
  write(tool,'export default 2')
  fs.rmSync(f.plugin,{recursive:true});fs.rmSync(path.dirname(f.source),{recursive:true})
  write(path.join(f.mainHome,'profiles','desktop','package.json'),{})
  generateSpaceProfile({space,mainHome:f.mainHome})
  assert.equal(fs.readFileSync(path.join(f.profile,'node_modules','ws-move-example','index.js'),'utf8'),'export default 1')
  assert.equal(fs.readFileSync(path.join(f.home,'local-tools','example.mjs'),'utf8'),'export default 1')
  assert.equal(fs.readFileSync(f.local,'utf8'),'one')
})

test('Q163/165: a reviewed one-time import is scoped, non-replayable and stays local',async t=>{
  const f=fixture(t,{isolationMode:'isolated'})
  const p=await f.run('account-preview');assert.deepEqual(p.accounts,[{id:'provider:sample',provider:'sample',migratable:true}])
  assert.doesNotMatch(JSON.stringify(p),/fixture-main|TEST_MOVE_KEY|NOT_BORROWED/)
  const consent={planId:p.planId,accounts:['provider:sample']}
  assert.equal((await f.run('account-import',consent)).imported,1)
  assert.equal((await f.run('account-import',consent)).ok,false)
  write(path.join(f.mainHome,'.credentials.yaml'),'refs:\n  TEST_MOVE_KEY: replacement\n')
  const local=fs.readFileSync(path.join(f.home,'.credentials.local.yaml'),'utf8')
  assert.match(local,/fixture-main/);assert.doesNotMatch(local,/replacement|NOT_BORROWED/)
})

test('Q166–169: queued review closes only after idle, direct stdio, unsupported HTTP, conflict keeps local changes',async t=>{
  const f=fixture(t);Object.assign(f.status,{state:'running',busy:true})
  const p=await f.run('preview',{isolationMode:'isolated'})
  assert.equal(p.willStop,true);assert.equal(p.inbound,'hidden');assert.ok(p.unavailable.includes('mcp:web'))
  assert.equal((await f.run('commit',{planId:p.planId,whenIdle:true})).state,'queued')
  await f.plans.tick();assert.equal(f.stops.length,0)
  f.status.busy=false;await f.plans.tick()
  const done=await f.run('status');assert.equal(done.state,'done',JSON.stringify(done))
  assert.deepEqual(f.stops,[[f.spaceId,{immediate:true,force:false}]])
  const direct=readSpaceDirectMcpServers(f)
  assert.equal(direct.example.command,'example');assert.equal(direct.web,undefined)
  assert.equal(f.registry.get(f.spaceId).instancePolicy.outbound,'collab')
  write(f.local,'edited')
  const pkg=path.join(f.profile,'isolated-plugins','ws-move-example','index.js');write(pkg,'export default 3')
  const back=await f.move('normal')
  assert.ok(back.conflicts.includes('skill:ws-move-example'));assert.ok(back.conflicts.includes('plugin:ws-move-example'))
  assert.equal(fs.readFileSync(f.local,'utf8'),'edited')
  assert.equal(fs.readFileSync(path.join(f.profile,'node_modules','ws-move-example','index.js'),'utf8'),'export default 3')
  assert.equal(f.registry.get(f.spaceId).instancePolicy.inbound,'open')
})

test('Q167/169: manual inbound survives both transitions, original unchanged shared skill reconnects',async t=>{
  const f=fixture(t,{instancePolicy:newPolicy({inbound:'protected',inboundOrigin:'manual'})})
  assert.equal((await f.move('isolated')).inbound,'protected')
  assert.equal(fs.lstatSync(path.dirname(f.local)).isSymbolicLink(),false)
  assert.equal((await f.move('normal')).inbound,'protected')
  assert.equal(fs.lstatSync(path.dirname(f.local)).isSymbolicLink(),true)
})

test('Q171: batch refresh keeps edits, explicit replace requires current diff and keeps backup',async t=>{
  const f=fixture(t,{isolationMode:'isolated'});write(f.local,'edited');write(f.source,'two')
  const r=refreshIsolatedAssetsFromMain({mainHome:f.mainHome,space:f.registry.get(f.spaceId)})
  assert.ok(r.skillConflicts.includes(f.skill));assert.equal(fs.readFileSync(f.local,'utf8'),'edited')
  const p=await f.run('skill-preview',{skill:f.skill});assert.deepEqual(p.diff,[{file:'SKILL.md',change:'modify'}])
  write(f.source,'three');assert.equal((await f.run('skill-replace',p)).ok,false)
  const p2=await f.run('skill-preview',{skill:f.skill}),done=await f.run('skill-replace',p2)
  assert.equal(fs.readFileSync(f.local,'utf8'),'three')
  assert.equal(fs.readFileSync(path.join(f.home,'skill-backups',done.backup,'SKILL.md'),'utf8'),'edited')
  assert.equal((await f.run('skill-undo',{skill:f.skill,backup:done.backup})).state,'done')
  assert.equal(fs.readFileSync(f.local,'utf8'),'edited')
})

test('Q168/172: unknown activity, delegated requests, cancel and source drift cannot execute the plan',async t=>{
  const f=fixture(t),body={action:'preview',spaceId:f.spaceId,isolationMode:'isolated'}
  assert.equal((await f.plans.run(body,{id:'main',human:true,hall:true,delegated:true})).ok,false)
  f.status.unknown=true;assert.equal((await f.run('preview',body)).ok,false)
  Object.assign(f.status,{unknown:false,busy:true})
  for (const cancel of [true,false]) {
    const {planId}=await f.run('preview',body)
    assert.equal((await f.run('commit',{whenIdle:true,planId})).state,'queued')
    if (cancel) await f.run('cancel',{planId});else write(f.source,'changed')
    await f.plans.tick();assert.equal((await f.run('status')).state,'cancelled')
    assert.equal(f.registry.get(f.spaceId).isolationMode,'normal')
  }
})

test('failed registry write reverses file changes, including junctions and private settings',async t=>{
  const f=fixture(t),before=fs.readFileSync(f.patch)
  f.registry.update=()=>{throw Error('synthetic write failure')}
  const {planId}=await f.run('preview',{isolationMode:'isolated'})
  assert.equal((await f.run('commit',{planId})).state,'failed')
  assert.deepEqual(fs.readFileSync(f.patch),before)
  assert.equal(fs.lstatSync(path.dirname(f.local)).isSymbolicLink(),true)
  assert.equal(fs.existsSync(path.join(f.home,'.workspace-borrow.json')),false)
  assert.equal(f.registry.get(f.spaceId).isolationMode,'normal')
})
