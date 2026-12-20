import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import React from 'react'
import Renderer from 'react-test-renderer'
import Panel from '../lib/studio/portable.client.js'
import { createModule } from '../lib/studio/portable.js'
import { assertNoResident, portableRoot, residentPath } from '../lib/studio/portable-guard.js'
import { claim } from '../lib/studio/portable-resident.js'
import { digest } from '../lib/studio/portable-files.js'
import { run } from '../tools/studio-resident.mjs'

const ui = {source:'ui'}, ai = {source:'ai'}
const mkdir = dir => { fs.mkdirSync(dir,{recursive:true});return dir }
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'studio-portable-'))
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
  const home = mkdir(path.join(tmp,'home')), primary = mkdir(path.join(tmp,'primary')), extra = mkdir(path.join(tmp,'extra'))
  const space = {id:'alpha',name:'Alpha',primaryDir:primary,extraDirs:[extra],experienceMode:'studio',isolationMode:'isolated',
    isolationOptions:{credentialsPolicy:'isolated-snapshot',physicalCopyAssets:true},updatedAt:'now',plugins:['alpha-addon'],
    models:{allowed:['sample/one'],defaultModel:'sample/one',customProviders:[{apiKey:'EXCLUDED'}]},env:{PRIVATE:'EXCLUDED'}}
  const profile = mkdir(path.join(home,'workspaces',space.id,'profiles','web'))
  const sessions = mkdir(path.join(home,'workspaces',space.id,'sessions','book','abc'))
  fs.writeFileSync(path.join(profile,'manifest.json'),JSON.stringify({spaceId:space.id,isolationMode:'isolated',isolationOptions:space.isolationOptions,primaryCanonical:primary,extraCanonical:[extra]}))
  for (const file of ['package.json','cordis.patch.yml']) fs.writeFileSync(path.join(profile,file),'{}')
  const registry = {get:id=>id===space.id ? space : undefined,list:()=>[space]}
  const state = {state:'stopped'}
  const env = {mainHome:home,registry,hostManager:{getStatus:()=>state},isAdvanced:()=>!space.archived}
  const mod = createModule(env)
  const call = (action,args={},caller=ui) => mod.dispatch({action,spaceId:space.id,...args},caller)
  async function commit(action,args={}) {
    const preview = await call(action==='restore'?'preflight':action+'Preview',args)
    return call(action,{...args,confirm:preview.confirm})
  }
  return {tmp,home,space,env,state,primary,extra,sessions,call,commit,root:portableRoot(home,space.id)}
}

test('classic is included, archived invisible, status never serializes launch secrets; no host takeover', async t=>{
  const {space,state,call,root}=fixture(t)
  state.state='running'; state.launchUrl='http://127.0.0.1:3456/?token=fixture'; state.origin='http://127.0.0.1:3456'; state.port=3456
  assert.equal((await call('window')).url,state.launchUrl)
  assert.doesNotMatch(JSON.stringify(await call('status',{},ai)),/token|fixture|EXCLUDED/)
  await assert.rejects(call('window',{},ai))
  await assert.rejects(call('handoffPreview'))
  state.launchUrl+='&next=https://example.invalid';await assert.rejects(call('window'))
  space.experienceMode='classic'
  assert.equal((await call('list')).spaces[0].id,space.id)
  assert.equal((await call('status')).state,'running')
  for(const patch of [{experienceMode:'classic',archived:true},{experienceMode:'studio',archived:true}]) {
    Object.assign(space,patch)
    assert.deepEqual((await call('list')).spaces,[])
    await assert.rejects(call('status'))
  }
  assert.equal(fs.existsSync(root),false)
})

test('selective backup, no raw session/tool data, offline import, re-read and verified rollback',async t=>{
  const {primary,extra,space,sessions,call,commit,env,root}=fixture(t)
  fs.writeFileSync(path.join(primary,'notes.md'),'备忘')
  fs.writeFileSync(path.join(primary,'.ledger-memory.json'),JSON.stringify({memoryRoot:'book-ledger-memory'}))
  const ledger = mkdir(path.join(primary,'book-ledger-memory','decisions'))
  fs.writeFileSync(path.join(ledger,'D1.md'),'draft')
  const lines = [{type:'user/message',data:{source:{kind:'user'},content:'Hello'}},
    {type:'user/message',data:{source:{kind:'plugin'},content:'EXCLUDED'}},
    {type:'user/message',data:{content:'EXCLUDED'}},
    {type:'assistant/message',data:{message:{content:[{type:'text',text:'World'},{type:'thinking',text:'EXCLUDED'}]}}},{type:'tool',text:'EXCLUDED'}].map(e=>JSON.stringify(e)+'\n')
  const zstd = typeof zlib.zstdCompressSync === 'function'
  const name = 'session.v4.jsonl'+(zstd?'.zstd':'')
  fs.writeFileSync(path.join(sessions,name),zstd?Buffer.concat(lines.map(l=>zlib.zstdCompressSync(l))):lines.join(''))
  const args={sections:['config','materials','memory','sessions'],materials:['notes.md'],memory:['decisions/D1.md'],sessions:['book/abc/'+name]}
  await assert.rejects(call('backup',args,ai));await assert.rejects(call('backup',args))
  const {backupId}=await commit('backup',args)
  await assert.rejects(call('download',{backupId},ai))
  const {archive}=await call('download',{backupId})
  assert.doesNotMatch(JSON.stringify(archive),/EXCLUDED/)
  assert.equal(archive.entries[3].body,'user: Hello\n\nassistant: World')
  assert.deepEqual((await createModule(env).dispatch({action:'download',spaceId:space.id,backupId},ui)).archive,archive)
  space.plugins=[]
  const restore={archive,rootIndex:1,sections:['materials','config']}
  const {missing,confirm}=await call('preflight',restore)
  assert.deepEqual(missing.plugins,['alpha-addon'])
  await assert.rejects(call('restore',{...restore,confirm},ai))
  await assert.rejects(call('restore',{...restore,confirm,rootIndex:0}))
  await assert.rejects(call('restore',{...restore,confirm}))
  const {id,dir}=await commit('restore',restore)
  assert.equal(path.dirname(dir),extra)
  assert.equal(fs.readdirSync(dir).length,2)
  assert.equal(fs.readFileSync(path.join(dir,'02-materials-notes.md.txt'),'utf8'),'备忘')
  assert.equal(fs.readFileSync(path.join(ledger,'D1.md'),'utf8'),'draft')
  assert.deepEqual(space.plugins,[])
  const rollback = {restoreId:id}
  const previous=await call('rollbackPreview',rollback)
  const changed=path.join(dir,'02-materials-notes.md.txt')
  fs.writeFileSync(changed,'changed')
  await assert.rejects(call('rollback',{...rollback,confirm:previous.confirm}))
  assert.equal(fs.readdirSync(dir).length,2)
  fs.writeFileSync(changed,'备忘')
  await commit('rollback',rollback)
  assert.equal(fs.existsSync(dir),false)
  assert.equal(fs.readdirSync(root).length,1)
})

test('fail closed: traversal, absolute, ADS, reserved name, symlink, hardlink, secret, stale approval and tampered archive',async t=>{
  const {tmp,home,primary,call,root,space}=fixture(t)
  const file = path.join(primary,'note.md')
  fs.writeFileSync(file,'first')
  const args = {sections:['materials'],materials:['note.md']}
  const {confirm}=await call('backupPreview',args)
  fs.writeFileSync(file,'second');await assert.rejects(call('backup',{...args,confirm}))
  fs.writeFileSync(file,'API_KEY = sample');await assert.rejects(call('backupPreview',args))
  fs.linkSync(file,path.join(primary,'also.md'))
  fs.writeFileSync(file,'third');await assert.rejects(call('backupPreview',args))
  fs.symlinkSync(tmp,path.join(primary,'junction'),'junction')
  for(const name of ['../note.md','C:/note.md','\\server\\note.md','a:stream.md','.env.md','AUX.md','a./bad.txt','junction/primary/note.md','x/../y.md']) {
    await assert.rejects(call('backupPreview',{...args,materials:[name]}))
  }
  assert.equal(fs.existsSync(root),false)
  const {backupId}=await call('backup',{sections:['config']},ai)
  const {archive}=await call('download',{backupId})
  for(const name of ['../exit.txt','NUL.txt','a.txt:bad.txt','a\\b.txt','../.credentials.yaml']) {
    const entries=[{kind:'materials',name,body:'x'}]
    await assert.rejects(call('preflight',{archive:{...archive,entries,checksum:digest(JSON.stringify(entries))},sections:['materials']}))
  }
  archive.entries[0].body='{}';await assert.rejects(call('preflight',{archive,sections:['config']}))
  await assert.rejects(call('download',{backupId:'../registry'}))
  fs.renameSync(root,root+'-real');fs.symlinkSync(root+'-real',root,'junction')
  assert.throws(()=>assertNoResident(home,space.id))
  await assert.rejects(call('download',{backupId}))
})

test('handoff: explicit isolated-only lease, double start and premature owner blocked, cancellation',async t=>{
  const {home,space,call,commit}=fixture(t)
  space.isolationMode='normal'; await assert.rejects(call('handoffPreview'))
  space.isolationMode='isolated'; await assert.rejects(call('handoffPreview',{},ai))
  await commit('handoff');assert.throws(()=>assertNoResident(home,space.id))
  await assert.rejects(run(home,space.id,{}),/Primary host/)
  const owner=claim(home,space.id)
  assert.throws(()=>claim(home,space.id))
  await assert.rejects(call('cancelPreview'))
  owner.release()
  await commit('cancel');assertNoResident(home,space.id)
})

test('actual launcher survives reserving process exit, uses isolated profile and only its own fake child', {timeout:10000},async t=>{
  const {home,space,tmp}=fixture(t)
  const owner = spawnSync(process.execPath,['--input-type=module','-e',
    `import { reserve } from './lib/studio/portable-resident.js'; reserve(${JSON.stringify(home)},${JSON.stringify(space)})`],{encoding:'utf8'})
  assert.equal(owner.status,0,owner.stderr)
  fs.writeFileSync(path.join(home,'plugin-data','dsh-isolated-workspaces','registry.json'),JSON.stringify({spaces:{alpha:space}}))
  const fake = path.join(tmp,'fake.mjs')
  fs.writeFileSync(fake,[
    "import assert from 'node:assert/strict'", "import path from 'node:path'",
    "assert.equal(path.basename(process.env.DSH_HOME),'alpha')", "assert.equal(process.env.DSH_WORKSPACES_ISOLATION,'isolated')",
    "assert.equal(process.env.PRIVATE,undefined)", "assert.equal(process.env.DSH_WORKSPACES_BRIDGE_TOKEN,undefined)",
    "console.log('dsh web: http://127.0.0.1:12345/?token=EXCLUDED')", "setTimeout(()=>process.exit(2),3000)"
  ].join('\n'))
  const input=new PassThrough(), logs=[]
  const result=await run(home,space.id,{executablePath:process.execPath,dshBinPath:fake,installAnchor:fake},input,line=>{
    logs.push(line)
    if (line.includes('Ready:')) input.write('STOP alpha\n')
  })
  assert.equal(result.ready,true);assert.notEqual(result.code,2)
  assert.doesNotMatch(logs.join(''),/EXCLUDED|token=/)
  assert.equal(fs.existsSync(residentPath(home,space.id)),false)
})

test('panel drives real API: review → backup → select → restore → undo; switching review cannot silently write',async t=>{
  const {call,primary,root}=fixture(t)
  const api = args=>call(args.action,args)
  const {act}=Renderer
  let view
  await act(async()=>{view=Renderer.create(React.createElement(Panel,{React,h:React.createElement,api,lang:'en'}))})
  const click=label=>act(async()=>{
    const button=view.root.findAllByType('button').find(b=>b.children.join('')===label)
    assert.ok(button && !button.props.disabled, label)
    await button.props.onClick()
  })
  const pick=type=>act(async()=>{
    const item=(await call('status')).records.find(r=>r.type===type)
    const select=view.root.findAllByType('select')[1]
    select.props.onChange({target:{value:item.id}})
  })
  await click('Review selection')
  await click('Cancel')
  assert.equal(fs.existsSync(root),false)
  await click('Review selection')
  await click('Confirm: Save backup')
  await click('Restore to new folder')
  await pick('backup')
  const [config,materials]=view.root.findAllByProps({type:'checkbox'})
  assert.equal(config.props.disabled,false);assert.equal(materials.props.disabled,true)
  await act(async()=>config.props.onChange({target:{checked:true}}))
  await click('Review selection');await click('Confirm: Restore to new folder')
  assert.equal(fs.readdirSync(primary).length,1)
  await click('Undo restore');await pick('restore')
  await click('Review selection');await click('Confirm: Undo restore')
  assert.deepEqual(fs.readdirSync(primary),[])
  await act(async()=>view.unmount())
})

test('unrelated classic symlinked home without portable storage is unaffected',t=>{
  const {home,tmp}=fixture(t)
  const link=path.join(tmp,'linked-home')
  fs.symlinkSync(home,link,'junction')
  assertNoResident(link,'alpha')
  assert.throws(()=>portableRoot(link,'alpha'))
})

test('dashboard transfer revalidates schema and revision, preserves local bindings and supports native undo', async t=>{
  const {createModule:dashboard}=await import('../lib/studio/dashboard.js')
  const {home,space,state,call,commit}=fixture(t)
  const dash=dashboard({spaceId:space.id,spaceHome:path.join(home,'workspaces',space.id),isAdvanced:()=>true,module:()=>null})
  const sections=['layout']
  await dash.dispatch({action:'save',revision:0,config:{name:'source',flowIds:['sourceFlow'],color:'#112233',home:'roles'}})
  const {backupId}=await commit('backup',{sections})
  const {archive}=await call('download',{backupId})
  assert.doesNotMatch(JSON.stringify(archive),/source/)
  await dash.dispatch({action:'save',revision:1,config:{name:'target',flowIds:['targetFlow'],color:'#123456',home:'flows'}})
  const args={backupId,sections}
  const stale=await call('layoutPreview',args)
  await dash.dispatch({action:'save',revision:2,config:{home:'presets'}})
  await assert.rejects(call('applyLayout',{...args,confirm:stale.confirm}))
  const preview=await call('layoutPreview',args)
  const params={...args,confirm:preview.confirm}
  await assert.rejects(call('applyLayout',params,ai))
  state.state='running';await assert.rejects(call('applyLayout',params));state.state='stopped'
  const {revision}=await call('applyLayout',params)
  const {config}=await dash.dispatch({action:'list'})
  assert.equal(config.home,'roles');assert.equal(config.name,'target');assert.deepEqual(config.flowIds,['targetFlow'])
  const undone=await dash.dispatch({action:'undo',revision})
  assert.equal(undone.config.home,'presets');assert.equal(undone.config.color,'#123456')
  const data=JSON.parse(archive.entries[0].body)
  data.flowIds=['external'];archive.entries[0].body=JSON.stringify(data);archive.checksum=digest(JSON.stringify(archive.entries))
  await assert.rejects(call('layoutPreview',{archive,sections}))
})
