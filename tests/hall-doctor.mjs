import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import http from 'node:http'
import React from 'react'
import renderer from 'react-test-renderer'
import Panel from '../lib/hall/doctor.client.js'
import { createDoctor, spaceDiagnostics, observeSpace, doctorFields } from '../lib/hall/doctor.js'
import { runSpaceDoctor, saveDoctorReport, getDoctorReport } from '../lib/space-doctor.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { inspectPage, chromiumPath } from '../lib/hall/doctor-browser.js'
import { observeManager, recent } from '../lib/hall/doctor-records.js'
import { SpaceHostManager } from '../lib/host-manager.js'

function put(file,value) {
  mkdirSync(dirname(file),{recursive:true});writeFileSync(file,typeof value==='string'?value:JSON.stringify(value))
}
const secret='PRIVATE_DOCTOR_TEST_9', spaceId='ws-fixture', ui={source:'ui'}
function fixture(t) {
  const mainHome=mkdtempSync(join(tmpdir(),'dshws-diagnose-')), home=resolveSpaceHome(mainHome,spaceId), profile=join(home,'profiles','web')
  t.after(()=>rmSync(mainHome,{force:true,recursive:true}))
  const sp={id:spaceId,name:'Demo',primaryDir:mainHome,models:{allowed:['provider/model'],defaultModel:'provider/model'},allowedGroups:['mcp:sample'],plugins:['example','broken'],env:{TOKEN:secret},extraDirs:[],isolationMode:'normal'}
  put(join(home,'workspace.json'),sp);put(join(profile,'package.json'),{dsh:{profile:{bundles:sp.plugins}}})
  put(join(profile,'cordis.patch.yml'),`- id: example\n  config: { token: ${secret} }`)
  put(join(profile,'manifest.json'),{version:3,spaceId,isolationMode:'normal',bundles:sp.plugins})
  for(const name of sp.plugins) {
    const pkg=join(profile,'node_modules',name)
    put(join(pkg,'package.json'),{name,type:'module',main:'main.js',version:'1.0.0'})
    put(join(pkg,'main.js'),name==='broken'?'const x = ;':`throw Error('${secret}')`)
  }
  put(join(home,'.snapshots','snap-partial','package.json'),'{')
  put(join(mainHome,'plugin-data','dsh-isolated-workspaces','personal-roles.json'),{roles:[{id:'r',spaceIds:[spaceId],prompt:secret,routes:[{to:'not/allowed'}]}]})
  const registry={get:id=>id===sp.id?sp:null,list:()=>[sp],getDismissedEventIds:()=>[]}
  const hostManager=Object.assign(new EventEmitter(),{supportsDoctorLease:true,instances:new Map(),getStatus:id=>hostManager.instances.get(id)||{spaceId,state:'stopped'},start(){throw Error('unexpected start')},stop(){throw Error('unexpected stop')}})
  const env={mainHome,registry,hostManager,collectMcpCatalog:()=>({servers:[{server:'sample',connected:false}]})}
  return {env,home,sp,profile,mainHome,hm:hostManager,policy:{spaceHome:home,spaceId,getSpaceRecord:()=>sp,getReloadStatus:()=>({needsReload:true})}}
}
async function local(t,handler) {
  const srv=http.createServer(handler);srv.listen(0,'127.0.0.1');await once(srv,'listening')
  t.after(()=>{srv.closeAllConnections();srv.close()})
  const port=srv.address().port, origin=`http://127.0.0.1:${port}`
  return {port,origin,launchUrl:`${origin}/?token=${secret}`}
}
function instrument(t,env) {
  const doctor=createDoctor(env);t.after(doctor.dispose)
  return (action,data={},caller=ui)=>doctor.dispatch({action,spaceId,...data},caller)
}
test('passive: immutable config, no repair flags, scope, explicit unknowns, archive, selected export and lookup',async t=>{
  const {env,profile,home,mainHome}=fixture(t), file=join(profile,'cordis.patch.yml'), copy=readFileSync(file)
  const r=await runSpaceDoctor({...env,persist:false})
  assert.equal(existsSync(join(home,'doctor-history')),false)
  assert.equal(existsSync(join(mainHome,'plugin-data','dsh-isolated-workspaces','doctor-reports')),false)
  assert.notEqual(r.overallHealth,'healthy')
  await assert.rejects(runSpaceDoctor({...env,autoFix:true}),/仅记录/)
  await assert.rejects(runSpaceDoctor({...env,fixActions:['rollback_snapshot']}),/仅记录/)
  assert.equal('autoFix' in doctorFields,false);assert.equal('fixActions' in doctorFields,false)
  const call=instrument(t,env), doc=await call('run',{}, {source:'ai'}), row=doc.reports[0]
  assert.ok(row.unchecked.some(f=>f.code==='offline'))
  for(const code of ['snapshot','role_routes','offline_shared_mcp']) assert.ok(row.findings.some(f=>f.code===code),code)
  assert.equal(row.summary.snapshotsAvailable,0)
  const faultId=row.findings[0].faultId, res=await call('get_fault',{faultId})
  assert.equal(res.reports[0].findings.length,1)
  assert.equal((await call('list_reports')).reports[0].reportId,doc.reportId)
  for(const format of ['text','json','markdown']) {
    const {text}=await call('export',{format,faultId,reportId:doc.reportId})
    assert.ok(text.includes(faultId));assert.ok(!text.includes(row.findings[1].faultId));assert.ok(!text.includes(secret))
  }
  assert.ok(!readFileSync(doc.savedPath,'utf8').includes(secret));assert.deepEqual(readFileSync(file),copy)
  assert.equal(getDoctorReport(mainHome,'../no'),null)
  const old=saveDoctorReport(mainHome,{reports:[{spaceId,spaceName:'Demo',suggestedFixes:[secret],findings:[{title:'崩溃',detail:`TypeError ${secret}`,code:'err',severity:'error'}]}]})
  assert.equal(getDoctorReport(mainHome,old.report.reportId).schema,1)
  assert.ok(!JSON.stringify(getDoctorReport(mainHome,old.report.reportId)).includes(secret))
})
test('active: AI denials, scope expiry, copy-group syntax differences and one-use grants',async t=>{
  const {env,profile}=fixture(t), call=instrument(t,env), ai={source:'ai'}
  await assert.rejects(call('preview',{wake:true,source:'ui'},ai))
  await assert.rejects(call('run',{source:'ui',wake:true},ai))
  await assert.rejects(call('preview',{wake:true,model:'other/model'}))
  await assert.rejects(call('preview',{wake:true,mcp:'other'}))
  const stale=await call('preview',{groups:true})
  put(join(profile,'cordis.patch.yml'),'[]')
  await assert.rejects(call('confirm',{ticket:stale.ticket,confirm:true}),/状态已变化/)
  const {ticket}=await call('preview',{groups:true})
  await assert.rejects(call('confirm',{ticket,confirm:true},ai))
  const doc=await call('confirm',{ticket,confirm:true,model:'provider/model'})
  await assert.rejects(call('confirm',{ticket,confirm:true}))
  assert.equal(doc.scope.model,'')
  assert.ok(doc.reports[0].findings.some(f=>f.code==='groups'&&f.detail.includes('broken SYNTAX_ERROR')))
  assert.ok(doc.reports[0].checks.some(f=>f.title.startsWith('排除 broken') && !f.detail.includes('SYNTAX_ERROR')))
  assert.ok(!JSON.stringify(doc).includes(secret))
})
test('active: authenticated loopback diagnostics, exactly one synthetic model and MCP probe, restore lease or preserve takeover',async t=>{
  const {env,hm,policy}=fixture(t), calls=[]
  const ctx={llm:{listProviders:()=>[{id:'provider'}],async *stream(req){calls.push(['model',req.maxTokens,req.messages.length]);yield {type:'text',text:secret};yield {type:'finish',reason:{kind:'stop'}}}},mcpManager:{list:()=>[{name:'sample',status:{state:'connected'}}],async probe(name,options){calls.push([name,options.maxPages,options.maxToolNames]);return {ok:true,closeConfirmed:true,toolNames:[secret]}}},loader:{entries:()=>[{options:{name:'broken'},fiber:{state:3,error:`Error ${secret}`}}]}}
  const localHost=await local(t,async(req,res)=>{
    if(req.url.startsWith('/?token=')){res.writeHead(302,{'set-cookie':'test=yes'});res.end();return}
    assert.equal(req.headers['x-workspace-token'],secret)
    assert.equal(req.headers.cookie,'test=yes')
    let raw='';for await(const chunk of req)raw+=chunk
    res.end(JSON.stringify(await spaceDiagnostics({ctx,policy,body:JSON.parse(raw)})))
  })
  let lease,takeover=false
  hm.start=async(id,opts)=>{
    assert.equal(opts.regenerate,false);lease=opts.doctorLease
    const rt={spaceId,state:'running',pid:121,...localHost,mcpProxyToken:secret}
    hm.instances.set(spaceId,rt);hm.emit('status',rt);return rt
  }
  hm.stop=async(id,opts)=>{
    assert.ok(lease);assert.equal(opts.doctorLease,lease);assert.ok(!opts.force)
    if(takeover)return {ok:false,reason:'lease'}
    hm.instances.delete(spaceId);return {ok:true}
  }
  const call=instrument(t,env)
  const run=async()=>{
    const {ticket}=await call('preview',{wake:true,model:'provider/model',mcp:'sample'})
    return call('confirm',{ticket,confirm:true})
  }
  const doc=await run(),rep=doc.reports[0]
  assert.deepEqual(calls,[['model',1,1],['sample',1,1]])
  assert.ok(rep.checks.some(r=>r.code==='response'));assert.ok(rep.findings.some(r=>r.code==='load_failed'))
  assert.ok(rep.findings.some(r=>r.code==='reload'));assert.equal(hm.getStatus(spaceId).state,'stopped')
  assert.ok(!JSON.stringify(doc).includes(secret))
  takeover=true;const next=await run()
  assert.ok(next.reports[0].findings.some(f=>f.code==='wake'));assert.equal(hm.getStatus(spaceId).state,'running')
  await call('run');assert.equal(calls.length,4)
  assert.equal((await call('events')).events.some(e=>e.kind==='model'),true)
})
test('continuous lifecycle, stack coordinates, MCP and stream outcome without request bodies',async t=>{
  const {env,hm,home,policy}=fixture(t), call=instrument(t,env), hooks={}
  const close=observeSpace({ctx:{on:(name,fn)=>{hooks[name]=fn;return ()=>delete hooks[name]}},spaceHome:home,policy})
  hooks.ready();hooks['mcp-manager/status']('sample',{state:'connecting'});hooks['mcp-manager/status']('sample',{state:'failed',reason:'timeout',message:secret})
  const stream=hooks['llm/stream']({provider:'provider',model:'model',messages:[secret]},async function*(){yield {type:'finish',reason:{kind:'error',failure:{code:'TIMEOUT',message:secret}}}})
  for await(const chunk of stream) assert.equal(chunk.reason.failure.message,secret)
  hm.emit('status',{spaceId,state:'crashed',stderrTail:[`TypeError: ${secret} at demo.js:18:2`]})
  close();assert.deepEqual(hooks,{})
  const {events}=await call('events')
  assert.ok(events.some(e=>e.kind==='model' && e.code==='TIMEOUT'));assert.ok(events.some(e=>e.kind==='mcp' && e.code==='timeout'))
  assert.ok(events.some(e=>e.error?.includes('demo.js:18:2')))
  for(const name of ['owner','space']) assert.ok(!readFileSync(join(home,'doctor-history',name+'.jsonl'),'utf8').includes(secret))
})
test('config observer records changed setting names and versions, never their values',t=>{
  const {env,sp,profile,home}=fixture(t), observer=observeManager(env)
  t.after(observer)
  sp.models.allowed.push('provider/new')
  put(join(profile,'cordis.patch.yml'),`- id: example\n  config: { token: new-${secret}, setting: ${secret} }`)
  put(join(profile,'node_modules','example','package.json'),{name:'example',version:'2.0.0'})
  observer.sample()
  const events=recent(home)
  for(const key of ['example.setting','models','example']) assert.ok(events.some(e=>e.key===key),key)
  assert.ok(events.some(e=>e.version==='2.0.0'))
  assert.ok(!JSON.stringify(events).includes(secret))
})
test('real temporary child lifecycle: wake without regenerating, observe, stop after independent activity check',async t=>{
  const {env,mainHome,profile}=fixture(t), childFile=join(mainHome,'fixture.mjs')
  const copy=readFileSync(join(profile,'cordis.patch.yml'))
  put(childFile,[
    "import http from 'node:http'",
    "const {DSH_WORKSPACES_DOCTOR_TOKEN:token,DSH_WORKSPACE_ID:spaceId}=process.env",
    "if(!token)throw Error('missing temporary lease')",
    "const server=http.createServer((req,res)=>{",
    "if(req.url.startsWith('/?token=')){res.setHeader('set-cookie','fixture=yes');return res.end()}",
    "if(req.url.endsWith('/activity'))return res.end(JSON.stringify({ok:true,busy:false,activeJobs:[]}))",
    "if(req.headers['x-workspace-token']!==token){res.writeHead(403);return res.end()}",
    "res.end(JSON.stringify({ok:true,pid:process.pid,spaceId,facts:[{code:'child',title:'observed'}]}))",
    "})",
    "server.listen(0,'127.0.0.1',()=>console.log('dsh web: http://127.0.0.1:'+server.address().port+'/?token=fixture'))"
  ].join('\n'))
  const hm=new SpaceHostManager({registry:{...env.registry,mainHome},bootTimeoutMs:5000})
  hm.install={executablePath:process.execPath,dshBinPath:childFile}
  hm.sampleSpacesMetrics=async()=>({})
  t.after(async()=>{if(hm.instances.get(spaceId)?.proc)await hm.stop(spaceId)})
  const call=instrument(t,{...env,hostManager:hm})
  const grant=await call('preview',{wake:true})
  const doc=await call('confirm',{ticket:grant.ticket,confirm:true})
  assert.ok(doc.reports[0].checks.some(f=>f.code==='child'))
  assert.ok(doc.reports[0].checks.some(f=>f.title==='已恢复停止状态'))
  assert.equal(hm.getStatus(spaceId).state,'stopped')
  assert.deepEqual(readFileSync(join(profile,'cordis.patch.yml')),copy)
  const {events}=await call('events')
  assert.ok(events.some(e=>e.kind==='host' && e.state==='running' && e.pid && e.port))
})
test('headless isolated Chromium: visible controls, duplicate IDs, script failures, no external fetch', {skip:!chromiumPath()||typeof WebSocket!=='function'},async t=>{
  const rt=await local(t,(req,res)=>{
    if(req.url==='/broken.js'){res.writeHead(404);res.end();return}
    res.writeHead(200,{'content-type':'text/html'})
    res.end(`<html data-dsh-workspace-mode="1"><button data-dshws-ws-icon id="duplicate">a</button><button data-dshws-ws-icon id="duplicate">b</button><script src="/broken.js"></script><script>throw Error('${secret}')</script></html>`)
  })
  const stats=await inspectPage(rt)
  assert.equal(stats.controls,2);assert.equal(stats.duplicateIds,1);assert.equal(stats.blank,false)
  assert.equal(stats.workspace,true);assert.equal(stats.switches,2)
  assert.ok(stats.errors.some(e=>e.includes('404')));assert.ok(!JSON.stringify(stats).includes(secret))
  await assert.rejects(inspectPage({...rt,origin:'http://example.invalid'}))
})
test('React panel: no repair controls, report from real service, optional browser confirmation cancelled',async t=>{
  const {env}=fixture(t), api=instrument(t,env)
  let tree
  await renderer.act(async()=>{tree=renderer.create(React.createElement(Panel,{React,h:React.createElement,lang:'zh',spaceId,api:args=>api(args.action,args)}))})
  const click=label=>renderer.act(async()=>{await tree.root.findAllByType('button').find(b=>b.children.join('')===label).props.onClick()})
  await click('开始体检')
  assert.ok(JSON.stringify(tree.toJSON()).includes('异常事实'))
  assert.ok(!tree.root.findAllByType('button').some(b=>b.children.join('').includes('修复')))
  const checkbox=tree.root.findAllByType('input').filter(i=>i.props.type==='checkbox')[2]
  await renderer.act(async()=>checkbox.props.onChange({target:{checked:true}}))
  await click('核对深检范围');await click('取消')
  assert.equal((await api('list_reports')).reports.length,1)
  tree.unmount()
})
