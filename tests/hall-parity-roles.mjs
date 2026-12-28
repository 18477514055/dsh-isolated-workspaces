import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createRoles, roleEvents } from '../lib/roles.js'
import { installContextEngine } from '../lib/context-engine.js'
import { TeamBoardStore } from '../lib/team-board.js'
import { resolveWorkspaceEvent, scanWorkspaceEvents } from '../lib/events-center.js'
import { liveRoleCatalog } from '../lib/hall/role-catalog.js'

function home(t) {
  const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'parity-roles-'))
  t.after(()=>safeRemoveDir(dir))
  return dir
}
function engine(t,root,services={}) {
  const rec={id:'ws-a',name:'A',primaryDir:root,extraDirs:[]}
  const hooks={}
  const ctx={get:k=>services[k],on:(k,f)=>{hooks[k]=f}}
  const result=installContextEngine({ctx,spaceHome:root,primaryDir:root,getSpaceRecord:()=>rec,getRolePrompt:()=> 'temporary'})
  t.after(()=>result.dispose())
  return {...result,hooks}
}
test('runtime samples and tool budgets belong to the requested session only',async t=>{
  const agents=new Map([['a',{session:{id:'a'}}],['b',{session:{id:'b'}}]])
  const tools={visible:agent=>Array.from({length:agent===agents.get('a')?2:1},(_,i)=>({definition:{name:'local-'+i}}))}
  const e=engine(t,home(t),{agents,tools})
  for(const id of ['a','b']) {
    await e.handleSystemPromptAssemble({sections:[{name:'sample',text:'section-'+id}]},{session:{id}})
    await e.handlePreStep({agent:agents.get(id),messages:[{source:{kind:'project-ledger-notes'},content:[{type:'text',text:'ledger-'+id}]}]})
  }
  const rows=sid=>e.previewContext(sid).blocks.map(b=>b.originalText)
  assert.ok(rows('a').includes('section-a')&&rows('a').includes('ledger-a'))
  assert.ok(!rows('a').includes('section-b')&&!rows('').includes('section-b')&&!rows('').includes('ledger-b'))
  assert.equal(e.previewContext('a').toolsBudget.totalTools,2)
  assert.equal(e.previewContext('b').toolsBudget.totalTools,1)
})
test('session filenames resist truncation and sanitizer collisions, preserve corrupt originals and legacy data',t=>{
  const root=home(t), e=engine(t,root), prefix='x'.repeat(100)
  const dir=path.join(root,'plugin-data','dsh-workspaces','session-contexts')
  fs.writeFileSync(path.join(dir,'a_b.json'),JSON.stringify({sessionId:'a/b',sessionPrompt:'legacy'}))
  assert.equal(e.getSessionContext('a/b').sessionPrompt,'legacy')
  assert.equal(e.getSessionContext('a:b').sessionPrompt,'')
  for(const id of [prefix+'1',prefix+'2','a:b','a_b','upper','UPPER']) e.saveSessionContext(id,{sessionPrompt:id})
  const restored=engine(t,root)
  for(const id of [prefix+'1',prefix+'2','a:b','a_b','upper','UPPER']) assert.equal(restored.getSessionContext(id).sessionPrompt,id)
  assert.equal(restored.getSessionContext('a/b').sessionPrompt,'legacy')
  const file=path.join(dir,'corrupt.json');fs.writeFileSync(file,'{')
  assert.throws(()=>e.saveSessionContext('corrupt',{sessionPrompt:'replacement'}))
  assert.equal(fs.readFileSync(file,'utf8'),'{')
})
test('session context writes never follow a redirected storage folder',t=>{
  const root=home(t), e=engine(t,root), target=home(t)
  const dir=path.join(root,'plugin-data','dsh-workspaces','session-contexts')
  fs.rmdirSync(dir);fs.symlinkSync(target,dir,'junction')
  assert.throws(()=>e.saveSessionContext('session-1',{sessionPrompt:'blocked'}))
  assert.deepEqual(fs.readdirSync(target),[])
})
test('rejected or aborted turns cannot inject staged roles',async t=>{
  const e=engine(t,home(t)), stream=e.hooks['llm/stream']
  for(const reject of [true,false]) {
    const c=new AbortController(), payload={sessionId:'a',turn:1,signal:c.signal,messages:[]}
    await e.handlePreStep(payload,()=>reject?{kind:'reject'}:payload)
    if(!reject)c.abort()
    assert.equal(stream.call({stream:()=>false},payload,()=>true),true)
  }
})
test('alias rebinding starts clean; old status and late writes cannot retarget a new assignment',t=>{
  const board=new TeamBoardStore(home(t))
  const first={alias:'tester',spaceId:'ws-a',sessionId:'s1',lastAfterSeq:10,lastReplySnippet:'old',model:'a/b'}
  const second={alias:first.alias,spaceId:'ws-b',sessionId:'s2'}
  board.upsertAlias(first)
  const next=board.upsertAlias({...second,expectedBinding:first})
  assert.deepEqual([next.lastAfterSeq,next.lastReplySnippet,next.model],[-1,'',null])
  assert.throws(()=>board.upsertAlias({...first,requireExistingBinding:true}))
  assert.throws(()=>board.upsertAlias({...first,expectedBinding:first}))
  assert.equal(board.getAlias(first.alias).sessionId,'s2')
  board.removeAlias(first.alias)
  assert.throws(()=>board.upsertAlias({...second,requireExistingBinding:true}))
  assert.equal(board.getAlias('constructor'),null)
  assert.throws(()=>board.upsertAlias({...first,alias:'__proto__'}))
  assert.throws(()=>board.upsertAlias({...first,alias:'x'.repeat(61)}))
})
test('team policy is not reset by an invalid or partial update; malformed disk state and stale snapshots are preserved',t=>{
  const board=new TeamBoardStore(home(t))
  board.updateSpaceSettings('ws-a',{mode:'custom',allowDelegation:false})
  assert.throws(()=>board.updateSpaceSettings('ws-a',{}))
  board.updateSpaceSettings('ws-a',{mode:'custom',defaultWaitSeconds:20})
  assert.equal(board.resolveEffectiveSettings('ws-a').allowDelegation,false)
  board.updateSpaceSettings('ws-a',{mode:'custom',allowDelegation:false},{replace:true})
  assert.equal(board.resolveEffectiveSettings('ws-a').defaultWaitSeconds,180)
  const doc=board.load()
  board.createTask({subject:'new task'})
  assert.throws(()=>board.save(doc))
  assert.equal(board.listTasks().length,1)
  fs.writeFileSync(board.filePath,'{')
  assert.throws(()=>board.createTask({subject:'lost'}))
  assert.equal(fs.readFileSync(board.filePath,'utf8'),'{')
})
async function roles(t) {
  const mainHome=home(t), rec={id:'ws-a',name:'A',experienceMode:'studio',allowedGroups:[],models:{allowed:['p/m']},primaryDir:mainHome}
  const registry={list:()=>[rec],get:id=>id===rec.id?rec:null,getDismissedEventIds:()=>[]}
  const main=createRoles({mainHome,registry}),calls=[]
  const agents=new Map(['source','child','other'].map(id=>[id,{session:{id},status:'idle',model:{current:()=>null,select:x=>calls.push(x)}}]))
  const policy={spaceId:rec.id,spaceHome:path.join(mainHome,'workspaces',rec.id),getSpaceRecord:()=>rec}
  const presets={readSessionPresetState:()=>({current:'standard'}),switchSessionPreset:(_,p)=>{calls.push(p);return {ok:true}}}
  const controller={}
  const ctx={get:k=>k==='agents'?agents:k==='sessionController'?controller:null}
  const toolGate={buildTriStateView:()=>({groups:[{groupId:'builtin:shell',connected:true,tools:['pwsh']}]})}
  const local=createRoles({mainHome,policy,ctx,presets,toolGate})
  t.after(()=>local.dispose())
  const {roleId}=await main.dispatch({action:'create',role:{name:'Reviewer',prompt:'Check work',presetId:'minimal',modelPreference:'p/m',requiredGroups:['builtin:shell']}})
  return {mainHome,main,local,rec,calls,agents,presets,roleId,policy,controller}
}
test('fork inherits neither prompt nor model, regardless of the parent choice',async t=>{
  const {local,calls,roleId}=await roles(t)
  await local.select('source',roleId);assert.match(local.prompt('source'),/Reviewer/)
  await local.inherit('source','child')
  assert.equal(local.prompt('child'),'')
  assert.equal(local.getRolePolicy('child'),null)
  await local.inherit('no-choice','other')
  assert.equal(await local.applyDefault('other'),null)
  assert.deepEqual(calls,[])
})
test('busy agent restored during selection invalidates the change without touching its model or preset',async t=>{
  const {local,agents,controller,calls,roleId}=await roles(t)
  const deferred=Promise.withResolvers()
  controller.state=()=>deferred.promise
  const agent=agents.get('source');agents.delete('source')
  const promise=local.select('source',roleId)
  agents.set('source',{...agent,status:'running'})
  deferred.resolve({busy:true})
  await assert.rejects(promise,/忙碌/)
  assert.deepEqual(calls,[]);assert.equal(local.prompt('source'),'')
})
test('role list no longer waits on a preset service; removal is immediately visible',async t=>{
  const {local,roleId,presets}=await roles(t)
  await local.select('source',roleId)
  let calls=0;presets.readSessionPresetState=()=>{calls++;throw Error('must not read')}
  assert.equal((await local.dispatch({sessionId:'source'})).session.roleId,roleId)
  await local.select('source','')
  assert.equal((await local.dispatch({sessionId:'source'})).session,null);assert.equal(calls,0)
})
test('approval cannot resurrect groups removed in a newer role definition',async t=>{
  const {local,main,roleId,mainHome,rec}=await roles(t)
  await local.select('source',roleId)
  await assert.rejects(local.dispatch({action:'request',sessionId:'source'}),/不再要求资源/)
  assert.deepEqual(roleEvents(mainHome,rec),[])
  await main.dispatch({action:'edit',role:{id:roleId,requiredGroups:[]},revision:1})
  assert.equal(roleEvents(mainHome,rec).length,0)
})
test('catalog results cannot outlive a changed scope',async t=>{
  const root=home(t), rec={id:'ws-a',allowedGroups:['builtin:filesystem'],allowedSkills:['doit']}
  const deferred=Promise.withResolvers(),ctx={get:k=>k==='skills'?{list:()=>deferred.promise}:null}
  const pending=liveRoleCatalog({policy:{getSpaceRecord:()=>rec,spaceHome:root},ctx,models:[]})
  rec.archived=true;deferred.resolve([{name:'doit'}])
  assert.deepEqual((await pending).skills,[])
})
test('MCP event lists do not contain private configurations and stale, mismatched approvals do not mutate the registry',async t=>{
  const mainHome=home(t),profile=path.join(mainHome,'profiles','desktop')
  fs.mkdirSync(profile,{recursive:true})
  fs.writeFileSync(path.join(profile,'cordis.patch.yml'),JSON.stringify([{id:'mcp-manager',config:{servers:{example:{command:'test',args:['fixture-never-return']}}}}]))
  const rec={id:'ws-a',name:'A',allowedGroups:['mcp:example'],primaryDir:mainHome,plugins:[]},changes=[]
  const registry={list:()=>[rec],get:id=>id===rec.id?rec:null,getDismissedEventIds:()=>[],dismissEvent:()=>{},update:(_,patch)=>changes.push(patch)}
  const opts={mainHome,registry,mcpCatalog:{servers:[]}}
  const event=scanWorkspaceEvents(opts).events.find(e=>e.category==='mcp')
  assert.ok(event);assert.doesNotMatch(JSON.stringify(event),/fixture-never-return|serverConfig/)
  const apply=actionId=>resolveWorkspaceEvent({...opts,spaceId:rec.id,eventId:event.id,actionId,payload:event.payload})
  await assert.rejects(apply('enable-keepalive'))
  opts.mcpCatalog.servers.push({server:'example',connected:true})
  await assert.rejects(apply('remove-space-mcp'))
  assert.deepEqual(changes,[])
  opts.mcpCatalog.servers=[];await apply('remove-space-mcp');assert.deepEqual(changes,[{allowedGroups:[]}])
  rec.isolationMode='isolated';assert.ok(!scanWorkspaceEvents(opts).events.some(e=>e.category==='mcp'))
})
