// Fresh desktop-host process, disposable home. No model, real desktop or user configuration is touched.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { PLUGIN_ROOT, resolveDshInstall } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { generateSpaceProfile } from '../lib/generator.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { startHall } from '../lib/hall/standalone.js'
import { connectOwner } from '../lib/hall/owner.js'
import { controlMain } from '../lib/hall/link.js'
import { callSpaceInternalDelegate } from '../lib/space-delegate.js'
const { executablePath, installAnchor } = resolveDshInstall()
const runtime = path.dirname(installAnchor)
const host = path.join(runtime, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js')
assert.ok(fs.existsSync(host), 'Desktop host is required')
const primary = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-runtimes/dsh-primary-runtime')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'role-desktop-'))
const mainHome = path.join(root,'home'), profile = path.join(mainHome,'profiles/desktop')
const key = randomBytes(32).toString('base64url')
const name = 'dsh-isolated-workspaces'
let hall,owner
try {
  fs.mkdirSync(path.join(profile,'node_modules'),{recursive:true})
  fs.symlinkSync(PLUGIN_ROOT,path.join(profile,'node_modules',name),'junction')
  fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({name:'dsh-profile-desktop',private:true,dependencies:{[name]:'link:'+PLUGIN_ROOT},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',name]}}}))
  const registry = new WorkspaceRegistry({mainHome})
  const spaceIds = ['ws-alpha','ws-bravo']
  for(const id of spaceIds){
    const primaryDir=path.join(root,id);fs.mkdirSync(primaryDir)
    const model='opencode-chat/deepseek-v4.1-flash'
    const space=registry.create({id,primaryDir,name:id,experienceMode:'studio',isolationMode:id==='ws-bravo'?'isolated':'normal',ledger:{autoInit:false},models:{allowed:[model],defaultModel:model,subagentAllowedModels:[model]}})
    generateSpaceProfile({mainHome,space,installAnchor,createSnapshot:false})
  }
  const env=Object.fromEntries(['SystemRoot','WINDIR','PATH','PATHEXT','LOCALAPPDATA','APPDATA','TEMP','TMP','COMSPEC','ProgramFiles','ProgramFiles(x86)','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'].map(k=>[k,process.env[k]]))
  Object.assign(env,{USERPROFILE:root,HOME:root,DSH_HOME:mainHome,DSH_PROFILE:'desktop',DSH_TELEMETRY_DISABLED:'1',ELECTRON_RUN_AS_NODE:'1',DSH_DESKTOP_NODE_EXECUTABLE:executablePath})
  env.DSH_CLIENT_VERSION=JSON.parse(fs.readFileSync(installAnchor,'utf8')).version
  const enhanced=process.env.DSH_TEST_HALL==='1'
  let current,baseline
  const signals=[]
  const policy={spaceId:spaceIds[0],mainHome,getSpaceRecord:()=>registry.get(spaceIds[0])}
  async function checkPool(expected){
    const manager=owner.hostManager
    let source,status
    for(let i=0;i<16;i++){
      const res=await fetch(manager.getMcpProxyUrl()+'/catalog',{headers:{'x-workspace-id':policy.spaceId,'x-workspace-token':manager.instances.get(policy.spaceId).mcpProxyToken},signal:AbortSignal.timeout(3000),redirect:'error'})
      status=res.status
      source=(await res.json()).services?.source
      if(source===expected)break
      await delay(250)
    }
    assert.equal(source,expected,`MCP source: ${source}, HTTP ${status}; expected ${expected}`)
    console.log('Authenticated MCP catalog source:',source)
  }
  const state=async()=>{
    const rows=[]
    for(const id of spaceIds){
      const result=await callSpaceInternalDelegate({hostManager:owner.hostManager,spaceId:id,subroute:'roles',body:{action:'list'},timeoutMs:8000})
      assert.equal(result.spaceId,id)
      const facts=await callSpaceInternalDelegate({hostManager:owner.hostManager,spaceId:id,subroute:'diagnostics',body:{action:'inspect'},timeoutMs:8000})
      assert.equal(facts.spaceId,id);assert.ok(facts.facts.length)
      const {pid,port,startedAt}=owner.hostManager.getStatus(id)
      assert.equal(facts.pid,pid)
      assert.ok(pid && port && startedAt)
      rows.push({pid,port,startedAt})
    }
    return rows
  }
  if(enhanced){
    hall=await startHall({mainHome,installAnchor,executablePath,onMain:async(action,opts)=>{
      signals.push(action);assert.equal(opts.show,false)
      if(action==='stop') current.send({type:'shutdown'})
      return {ok:true,state:action==='stop'?'stopped':'running'}
    }},async options=>owner=await connectOwner(options))
    assert.deepEqual(signals,[])
    for(const id of spaceIds)await hall.start(id)
    baseline=await state();assert.notEqual(baseline[0].pid,baseline[1].pid)
    await checkPool('owner')
    assert.deepEqual(signals,[])
    console.log('Cold startup: owner',owner.ownerPid,'normal + isolated Web Hosts',baseline.map(x=>x.pid))
    Object.assign(env,hall.mainEnv)
    process.env.DSH_HALL_ORIGIN=hall.origin
    process.env.DSH_HALL_TOKEN=owner.hostManager.instances.get(policy.spaceId).mcpProxyToken
  }
  for(let round=0;round<(enhanced?2:1);round++){
  const child=spawn(executablePath,['--expose-internals',host,runtime,profile,primary,path.join(primary,'dependencies/pnpm/bin/pnpm.mjs'),path.join(primary,'dependencies/node/bin')],{cwd:profile,env,stdio:['ignore','pipe','pipe','ipc'],windowsHide:true})
  current=child
  const exit=once(child,'exit');let stderr='',timeout
  child.stdout.resume();child.stderr.on('data',chunk=>stderr+=chunk)
  try {
    const url=await new Promise((resolve,reject)=>{
      timeout=setTimeout(()=>reject(Error('desktop-host timeout')),45000)
      child.on('error',reject);child.once('exit',code=>reject(Error('early exit '+code)))
      child.on('message',m=>{if(m.type==='ready')resolve(m.url);if(m.type==='fatal')reject(Error('desktop-host failed'))})
      child.send({type:'desktop-auth',secret:key})
    })
    assert.equal(new URL(url).hostname,'127.0.0.1')
    const api=async body=>{
      const res=await fetch(new URL(`/${name}/${body?'roles':'health'}`,url),{headers:{cookie:`dsh-desktop-session=${key}`,'content-type':'application/json'},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(6000)})
      const doc=await res.json();assert.equal(res.status,200,doc.error);assert(doc.ok);return doc
    }
    const health=await api();assert.equal(health.mode,'main');assert.deepEqual(health.failures,[])
    const initial=await api({action:'list'});assert.equal(initial.spaces.length,2)
    if(enhanced){
      await hall.mainChanged({state:'running'})
      await checkPool('main')
      const status=await (await fetch(new URL(`/${name}/spaces?runtime=1`,url),{headers:{cookie:`dsh-desktop-session=${key}`}})).json()
      assert.doesNotMatch(JSON.stringify(status),/launchUrl|mcpProxyToken|\?token=|_internalCookie/)
      assert.deepEqual(spaceIds.map(id=>status.spaces.find(x=>x.id===id).runtime.pid),baseline.map(x=>x.pid))
      console.log('Main Host',child.pid,'observed both original PIDs, round',round+1)
    }
    if(!round){
    const saved=await api({action:'save',revision:initial.revision,role:{name:'Editor',spaceIds,prompt:'base'}})
    await api({action:'override',revision:saved.revision,roleId:saved.roleId,spaceId:spaceIds[0],patch:{prompt:'alpha'}})
    for(const [i,spaceId] of spaceIds.entries()){
      const preview=await api({action:'preview',roleId:saved.roleId,spaceId})
      assert.equal(preview.role.prompt,i?'base':'base\n\nalpha')
    }
    console.log('Fresh desktop-host: main role library, save, local override and both previews PASS')
    }else assert.equal(initial.roles.filter(r=>r.name==='Editor').length,1)
    for (const mod of ['teams','portable','subscriptions']) {
      const base=new URL(`/${name}/studio/${mod}`,url)
      const auth={cookie:`dsh-desktop-session=${key}`,'content-type':'application/json'}
      const r=await fetch(base,{method:'POST',headers:auth,body:JSON.stringify({action:'list'})})
      const result=await r.json();assert.ok(r.ok && result.ok,mod+': '+result.error)
      assert.equal(result.spaces.length,2)
      assert.equal((await fetch(base.href+'.mjs',{headers:auth})).status,200)
    }
    console.log('Fresh desktop-host: all main Studio lists and panels PASS')
    if (!round && process.env.DSH_TEST_BROWSER) {
      const {verifyMainBrowser}=await import('./workspace-browser.mjs')
      await verifyMainBrowser(new URL(url).origin,key)
    }
    if(enhanced){
      assert.equal((await controlMain(policy,'stop')).state,'stopped')
      await Promise.race([exit,new Promise((_,reject)=>setTimeout(()=>reject(Error('Host still running')),10000).unref())])
      await hall.mainChanged({state:'stopped'})
      await checkPool('owner')
      assert.deepEqual(await state(),baseline)
    }
  } finally {
    clearTimeout(timeout);if(child.connected)child.send({type:'shutdown'})
    const timer=setTimeout(()=>child.kill(),6000);await exit;clearTimeout(timer)
    if(stderr.trim())console.error(stderr.replaceAll(key,'[masked]'))
  }
  }
  if(enhanced){
    assert.deepEqual(signals,['stop','stop'])
    await hall.close({all:true})
    for(const {pid} of baseline)assert.throws(()=>process.kill(pid,0),{code:'ESRCH'})
    console.log('Main-only stop twice: both Web Hosts retained IDs and authenticated routes; close all: exited PASS')
  }
} finally {await hall?.close({all:true});safeRemoveDir(root)}
