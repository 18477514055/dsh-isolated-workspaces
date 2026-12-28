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
import { newPolicy } from '../lib/instance-policy.js'

// Loaded only by the disposable ws-alpha Host. The exact Agent, call ID,
// encrypted request, host callback, target PID and final shutdown are real.
function installOperator(ctx) {
  if(process.env.DSH_WORKSPACE_ID!=='ws-alpha') return
  const cwd=process.cwd(), approval=ctx.get('approval')
  let busy=false, round=0
  async function probe(pid) {
    const {sessionId}=await ctx.sessionController.create({cwd,agentPreset:'standard'})
    const agent=ctx.agents.get(sessionId), tool=ctx.tools.registered('workspace_inspect',agent)
    assert.ok(agent && tool && ctx.tools.visible(agent).has('workspace_inspect'))
    const decisions=[]
    for(const decision of ['rejected','allowed-once']) {
      const original=approval.request, callId=`stop-${round}-${decision}`, before=decisions.length
      approval.request=async req=>{
        assert.ok(req.agent===agent);assert.equal(req.toolName,'workspace_inspect');assert.equal(req.callId,callId)
        assert.match(req.reason,/Main app: stop/);assert.ok(req.reason.includes(`PID ${pid}`))
        assert.equal(req.reason,req.displayReason.en);assert.equal(req.reason,req.displayReason.zh)
        assert.equal(decisions.length,before);decisions.push(decision)
        return decision
      }
      let result
      try {result=await tool.execute({section:'main',mainAction:'stop'},{agent,sessionId,cwd,callId,signal:AbortSignal.timeout(20000)})}
      finally {approval.request=original}
      assert.equal(decisions.length,before+1,result?.error)
      if(decision==='rejected') {assert.equal(result.ok,false);assert.match(result.error,/Not approved/)}
      else {assert.equal(result.ok,true,result.error);assert.equal(JSON.parse(result.data).state,'stopped')}
    }
    return {ok:true,decisions,sessionId}
  }
  const timer=setInterval(async()=>{
    if(busy || round>=2 || !fs.existsSync(`request-${round}.json`))return
    busy=true
    let result
    try {result=await probe(JSON.parse(fs.readFileSync(`request-${round}.json`)).pid)}
    catch(e){result={ok:false,error:String(e.message).slice(0,300)}}
    fs.writeFileSync('operator.tmp',JSON.stringify(result));fs.renameSync('operator.tmp',`result-${round}.json`)
    round++;busy=false
  },100)
  return ()=>clearInterval(timer)
}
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
  const enhanced=process.env.DSH_TEST_HALL==='1', operator='dsh-test-hall-operator'
  fs.mkdirSync(path.join(profile,'node_modules'),{recursive:true})
  fs.symlinkSync(PLUGIN_ROOT,path.join(profile,'node_modules',name),'junction')
  if(enhanced){
    const fixture=path.join(profile,'node_modules',operator)
    fs.mkdirSync(path.join(fixture,'lib'),{recursive:true})
    fs.writeFileSync(path.join(fixture,'package.json'),JSON.stringify({name:operator,type:'module',version:'1.0.0',main:'lib/index.js',dsh:{bundle:{patch:'./cordis.patch.yml'}}}))
    fs.writeFileSync(path.join(fixture,'cordis.patch.yml'),`- insert:\n    - id: ${operator}\n      name: ${operator}\n`)
    fs.writeFileSync(path.join(fixture,'lib/index.js'),["import fs from 'node:fs'","import assert from 'node:assert/strict'",installOperator.toString(),
      "export const inject=['tools','sessionController','agents','approval']",'export const apply=installOperator','export default {inject,apply}'].join('\n'))
  }
  fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({name:'dsh-profile-desktop',private:true,dependencies:{[name]:'link:'+PLUGIN_ROOT,...(enhanced?{[operator]:'1.0.0'}:{})},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',name,...(enhanced?[operator]:[])]}}}))
  const registry = new WorkspaceRegistry({mainHome})
  const spaceIds = ['ws-alpha','ws-bravo']
  for(const id of spaceIds){
    const primaryDir=path.join(root,id);fs.mkdirSync(primaryDir)
    const model='opencode-chat/deepseek-v4.1-flash'
    const isolationMode=id==='ws-bravo'?'isolated':'normal'
    const instancePolicy=newPolicy({inbound:'protected',features:{roles:true}},isolationMode)
    const space=registry.create({id,primaryDir,name:id,plugins:enhanced && id==='ws-alpha'?[operator]:[],instancePolicy,experienceMode:'classic',isolationMode,ledger:{autoInit:false},models:{allowed:[model],defaultModel:model,subagentAllowedModels:[model]}})
    generateSpaceProfile({mainHome,space,installAnchor,createSnapshot:false})
  }
  const env=Object.fromEntries(['SystemRoot','WINDIR','PATH','PATHEXT','LOCALAPPDATA','APPDATA','TEMP','TMP','COMSPEC','ProgramFiles','ProgramFiles(x86)','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'].map(k=>[k,process.env[k]]))
  Object.assign(env,{USERPROFILE:root,HOME:root,DSH_HOME:mainHome,DSH_PROFILE:'desktop',DSH_TELEMETRY_DISABLED:'1',ELECTRON_RUN_AS_NODE:'1',DSH_DESKTOP_NODE_EXECUTABLE:executablePath})
  env.DSH_CLIENT_VERSION=JSON.parse(fs.readFileSync(installAnchor,'utf8')).version
  let current,baseline,priorMainPid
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
      const {hostManager}=owner, current=hostManager.getStatus(id)
      const target=`${id} (${current.isolationMode}/${current.controlPlaneScope})`
      assert.equal(current.controlPlaneScope,'full',target)
      assert.equal(current.isolationMode,id==='ws-alpha'?'normal':'isolated',target)
      const call=(subroute,body)=>callSpaceInternalDelegate({hostManager,spaceId:id,subroute,body,timeoutMs:8000})
      let result
      try {result=await call('roles',{action:'list'})}
      catch(e){throw Error(`${target}: authenticated role lookup failed: ${e.message}`)}
      const inst=hostManager.instances.get(id)
      assert.ok(inst._internalCookie,`${target}: missing Web session`)
      // A valid Web session alone is insufficient, and a valid launch token
      // from the other space cannot be reused. Never log either value.
      const peer=hostManager.instances.get(spaceIds.find(k=>k!==id))
      assert.ok(peer?.mcpProxyToken && peer.mcpProxyToken!==inst.mcpProxyToken,'Expected distinct temporary host credentials')
      for(const route of ['roles','tool-status'])for(const other of [null,peer]){
        const response=await fetch(new URL(`/${name}/internal/delegate/${route}`,inst.origin),{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),body:JSON.stringify({action:'list'}),
          headers:{cookie:inst._internalCookie,'content-type':'application/json',...(other?{'x-workspace-token':other.mcpProxyToken}:{})}})
        assert.equal(response.status,403,`${target}: untrusted caller must be denied`)
        const denied=await response.json();assert.equal(denied.ok,false);assert.equal(denied.roles,undefined);assert.equal(denied.items,undefined)
      }
      const tools=await call('tool-status',{})
      assert.equal(tools.ok,true,target);assert.equal(tools.instanceId,id,target)
      assert.ok(Array.isArray(tools.items)&&tools.items.length>0,`${target}: empty tool inventory`)
      assert.ok(tools.items.every(item=>item.instanceId===id),`${target}: mixed tool inventories`)
      assert.ok(tools.items.some(item=>item.name==='workspace_inspect'),`${target}: workspace_inspect not reported`)
      assert.doesNotMatch(JSON.stringify(tools),/launchUrl|mcpProxyToken|_internalCookie|x-workspace-token/)
      console.log('Authenticated tool inventory:',id,tools.items.length,'including workspace_inspect; missing and cross-instance tokens rejected')
      const caps=await call('capabilities',{})
      assert.equal(caps.rolesEnabled,result.rolesEnabled);assert.deepEqual(caps.roles,result.roles)
      assert.equal(result.rolesEnabled,true);assert.ok(Array.isArray(result.roles))
      assert.equal(result.roles.length,baseline?1:0)
      if(baseline){
        const role=result.roles.find(r=>r.name==='Editor')
        assert.ok(role,'delegated catalog must include the current role')
        assert.equal(role.prompt,'base');assert.equal(role.supplement,id==='ws-alpha'?'alpha':'')
        assert.deepEqual(Object.keys(role).sort(),['id','name','prompt','description','expertise','outputStyle','supplement'].sort())
        assert.doesNotMatch(JSON.stringify(result),/other-workspace-source|private-index|secret-example|private-lesson/)
      }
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
      assert.equal(opts.show,false)
      if(action==='status')return {ok:true,state:current?.connected?'running':'stopped',pid:current?.pid||null}
      signals.push(action)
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
    const api=async (body,route=body?'roles':'health')=>{
      const res=await fetch(new URL(`/${name}/${route}`,url),{headers:{cookie:`dsh-desktop-session=${key}`,origin:new URL(url).origin,'sec-fetch-site':'same-origin','content-type':'application/json'},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(6000)})
      const doc=await res.json();assert.equal(res.status,200,doc.error);assert(doc.ok);return doc
    }
    const health=await api();assert.equal(health.mode,'main');assert.deepEqual(health.failures,[])
    // Match the desktop app protocol: Chromium origin/site are removed by the
    // desktop main process. Use only this temporary Host's own session.
    const forwarded=async(body,headers={})=>fetch(new URL(`/${name}/labs`,url),{
      method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'error',
      headers:{cookie:`dsh-desktop-session=${key}`,'content-type':'application/json','x-dsh-lab-view':'desktop',...headers}})
    const list={action:'list'}
    assert.equal((await forwarded(list,{cookie:''})).status,401)
    assert.equal((await forwarded(list,{'x-dsh-lab-view':'other'})).status,403)
    assert.equal((await forwarded(list,{origin:'https://invalid.example'})).status,403)
    assert.equal((await forwarded(list,{'sec-fetch-site':'cross-site'})).status,403)
    assert.equal((await forwarded({action:'write'})).status,403)
    if(!round){
      assert.deepEqual(await api(list,'labs'),{ok:true,labs:[]})
      const res=await forwarded({action:'create',kind:'blank',name:'Desktop lab fixture'})
      assert.equal(res.status,200);assert.equal((await res.json()).lab?.kind,'blank')
    }
    const seen=await forwarded(list);assert.equal(seen.status,200)
    const rows=(await seen.json()).labs;assert.equal(rows.length,1);assert.equal(rows[0].name,'Desktop lab fixture')
    assert.equal((await api(list,'labs')).labs[0].id,rows[0].id)
    console.log('Desktop owner forward + same-origin list and lab identity PASS, round',round+1)
    const mainPolicy=await api(null,'instance-policy')
    assert.equal(mainPolicy.spaceId,'main');assert.equal(mainPolicy.policy.features.roles,false)
    const mainPreview=await api(null,'context/preview')
    assert.ok(Array.isArray(mainPreview.blocks));assert.equal(mainPreview.blocks.some(b=>b.sourceId==='workspace:role'),false)
    const initial=await api({action:'list'});assert.equal(initial.spaces.length,2)
    assert.equal(initial.session,null);assert.equal(initial.spaceId,'')
    if(enhanced){
      await hall.mainChanged({state:'running'})
      await checkPool('main')
      const status=await (await fetch(new URL(`/${name}/spaces?runtime=1`,url),{headers:{cookie:`dsh-desktop-session=${key}`}})).json()
      assert.doesNotMatch(JSON.stringify(status),/launchUrl|mcpProxyToken|\?token=|_internalCookie/)
      assert.deepEqual(spaceIds.map(id=>status.spaces.find(x=>x.id===id).runtime.pid),baseline.map(x=>x.pid))
      console.log('Main Host',child.pid,'observed both original PIDs, round',round+1)
      async function readMonitor(id){
        const r=await fetch(new URL('/'+name+'/runtime-monitor?id='+id,url),{headers:{cookie:`dsh-desktop-session=${key}`},signal:AbortSignal.timeout(6000)})
        assert.equal(r.status,200);const d=await r.json();assert.equal(d.id,id);assert.equal(d.stale,false);assert.equal(d.instances.length,3)
        assert.ok(d.points.length && d.points.every(p=>p.heapLimit>0&&p.heapUsed>0&&p.rss>0));return d
      }
      const data=await readMonitor('main');assert.equal(data.points.at(-1).pid,child.pid)
      if(round)assert.equal(data.previous.at(-1).pid,priorMainPid)
      priorMainPid=child.pid
      for(const [i,id] of spaceIds.entries())assert.equal((await readMonitor(id)).points.at(-1).pid,baseline[i].pid)
      const denied=await fetch(new URL('/'+name+'/runtime-monitor?id=ws-absent',url),{headers:{cookie:`dsh-desktop-session=${key}`}});assert.equal(denied.status,404)
      console.log('Live metrics aligned with main, normal, isolated PIDs; last main PID',data.previous.at(-1)?.pid||'none')
    }
    if(!round){
    const saved=await api({action:'save',revision:initial.revision,role:{name:'Editor',prompt:'base',references:'private-index',examples:'secret-example',experience:'private-lesson',modelPreference:'legacy/unused',requiredGroups:['plugin:unused']}})
    assert.equal(saved.role.allSpaces,true);assert.equal(saved.role.modelPreference,undefined);assert.equal(saved.role.requiredGroups,undefined)
    await api({action:'override',revision:saved.revision,roleId:saved.roleId,spaceId:spaceIds[0],patch:{prompt:'alpha'}})
    for(const [i,spaceId] of spaceIds.entries()){
      const preview=await api({action:'preview',roleId:saved.roleId,spaceId})
      assert.equal(preview.role.prompt,'base');assert.equal(preview.role.supplement,i?'':'alpha')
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
      await assert.rejects(controlMain(policy,'stop'),/Unverified initiating session/)
      assert.equal(signals.length,round);assert.ok(child.connected)
      const dir=path.join(root,policy.spaceId),result=path.join(dir,`result-${round}.json`)
      fs.writeFileSync(path.join(dir,'request.tmp'),JSON.stringify({pid:child.pid}))
      fs.renameSync(path.join(dir,'request.tmp'),path.join(dir,`request-${round}.json`))
      for(let i=0;i<400&&!fs.existsSync(result);i++)await delay(100)
      assert.ok(fs.existsSync(result),'source Host did not return its review receipt')
      const receipt=JSON.parse(fs.readFileSync(result));assert.ok(receipt.ok,receipt.error)
      assert.ok(receipt.sessionId);assert.deepEqual(receipt.decisions,['rejected','allowed-once'])
      assert.equal(signals.length,round+1)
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
