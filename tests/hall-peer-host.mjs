// Disposable native Hosts. Only the human decision surface is a deterministic fixture.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startHall } from '../lib/hall/standalone.js'
import { connectOwner } from '../lib/hall/owner.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { resolveDshInstall } from '../lib/paths.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { collectMainConfiguredMcpServers } from '../lib/generator.js'
import { PEER_TOOLS } from '../lib/peer-policy.js'

async function exercise(ctx,names) {
  const cwd=process.cwd(), {sessionId}=await ctx.sessionController.create({cwd,agentPreset:'standard'})
  const agent=ctx.agents.get(sessionId), visible=ctx.tools.visible(agent)
  const missing=names.filter(n=>!visible.has(n))
  if (missing.length) throw Error('not visible: '+missing.join(','))
  let calls=0
  const run=async(name,args,ok=true)=>{
    const r=await ctx.tools.registered(name,agent).execute(args,{agent,sessionId,cwd,callId:'case'+(++calls),signal:AbortSignal.timeout(20000)})
    if (r.ok!==ok) throw Error(`${name} ${calls}: ${r.error || 'unexpected success'}`)
    return r.ok ? JSON.parse(r.data) : null
  }
  const a={scope:'main',action:'install',kind:'mcp',name:'testpeer',serverConfig:{command:'node',args:['--version']}}
  await run('workspace_extensions',a,false)
  const saved=await run('workspace_extensions',a)
  if (!saved.needsReload || !saved.items.some(i=>i.name==='testpeer')) throw Error('no desktop receipt')
  const r=await run('workspaces_sessions',{action:'read',sessionId:'session-public'})
  if (r.spaceId!=='ws-b'||r.recentMessages?.[0]?.text!=='fixture message') throw Error('peer history')
  await run('workspaces_update',{spaceId:'ws-b',name:'New B'})
  await run('workspaces_update',{spaceId:'self',addGroups:['mcp:testpeer']})
  const b=await run('workspaces_app_settings',{spaceId:'ws-b',action:'space_extension',profile:{kind:'skill',action:'install',name:'peer-note',content:'---\nname: peer-note\ndescription: Test note\n---\n\nExample'}})
  if (!b.items.some(i=>i.name==='peer-note')) throw Error('target skill was not installed')
  await run('workspaces_app_settings',{spaceId:'main',action:'main_profile',profile:{kind:'mcp',action:'update',name:'testpeer',serverConfig:{command:'node',args:['--help']}}})
  await run('workspaces_app_settings',{spaceId:'main',action:'main_profile',profile:{kind:'setting',action:'update',name:'locale',settingConfig:{preference:'en'}}})
  const sync=await run('workspaces_app_settings',{spaceIds:['self'],action:'sync_batch'})
  if(!sync.results?.[0]?.ok) throw Error('self sync failed')
  const page=await run('workspaces_sessions',{action:'search',query:'fixture message'})
  if(!page.sessions.some(s=>s.spaceId==='ws-b'))throw Error('missing peer search result')
  return {calls,visible:names.length}
}

for (const mode of ['normal','isolated']) test(`native ${mode} Agent A → hall → main, B, self and B private asset; no network model`,{skip:!process.env.DSH_HALL_TEST_REAL},async t=>{
  const install=resolveDshInstall(), root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'peer-host-'))
  const mainHome=path.join(root,'home'), profile=path.join(mainHome,'profiles','desktop'), name='dsh-test-peer'
  const mod=path.join(profile,'node_modules',name), result=path.join(root,'ws-a','result.json')
  const homeEnv={USERPROFILE:root,HOME:root,APPDATA:root,LOCALAPPDATA:root,DSH_HOME:mainHome,DSH_MAIN_HOME:mainHome,DSH_AGENTS_HOME:path.join(root,'.agents')}
  const restore=Object.fromEntries(Object.keys(homeEnv).map(k=>[k,process.env[k]]))
  Object.assign(process.env,homeEnv)
  let hall,manager,registry
  const errors=[]
  t.after(async()=>{
    try {await hall?.close({all:true})} finally {
      for(const [k,v] of Object.entries(restore)) if(v===undefined) delete process.env[k]; else process.env[k]=v
      safeRemoveDir(root)
    }
    assert.equal(Buffer.concat(errors).length,0,Buffer.concat(errors).toString().replace(/(?:token=|Bearer |cookie[:= ]+)\S+/gi,'[masked]'))
  })
  fs.mkdirSync(path.join(mod,'lib'),{recursive:true})
  fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({name:'fixture',dependencies:{[name]:'1.0.0'},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',name]}}}))
  fs.writeFileSync(path.join(mod,'package.json'),JSON.stringify({name,type:'module',version:'1.0.0',main:'lib/index.js',dsh:{bundle:{patch:'./cordis.patch.yml'}}}))
  fs.writeFileSync(path.join(mod,'cordis.patch.yml'),`- insert:\n    - id: ${name}\n      name: ${name}\n`)
  fs.writeFileSync(path.join(mod,'lib/index.js'),[
    "import fs from 'node:fs'",exercise.toString(),"export const inject=['tools','sessionController','agents']",
    'export function apply(ctx){const timer=setTimeout(async()=>{let out;',
    `try {out=await exercise(ctx,${JSON.stringify(PEER_TOOLS)})}catch(e){out={error:String(e.message).slice(0,350)}}`,
    "fs.writeFileSync('result.tmp',JSON.stringify(out));fs.renameSync('result.tmp','result.json')},2300);return ()=>clearTimeout(timer)}",
    'export default {inject,apply}',
  ].join('\n'))
  const approvals=[], mcp=()=>collectMainConfiguredMcpServers(mainHome,install.installAnchor).some(s=>s.server==='testpeer')
  const connect=async opts=>{
    registry=opts.registry
    for (const id of ['ws-a','ws-b']) {
      const primaryDir=path.join(root,id);fs.mkdirSync(primaryDir);fs.mkdirSync(path.join(primaryDir,'.git'))
      registry.create({id,primaryDir,name:id,plugins:id==='ws-a'?[name]:[],isolationMode:id==='ws-a'?mode:mode==='normal'?'isolated':'normal',ledger:{autoInit:false}})
    }
    if (mode==='isolated') {
      const owner=await connectOwner(opts)
      manager=owner.hostManager
      return owner
    }
    manager=new SpaceHostManager({...install,registry,getHallOrigin:()=>opts.hallOrigin,keepAliveMs:0})
    const spawn=manager.spawnChild.bind(manager)
    manager.spawnChild=(exe,args,options)=>{
      const env=Object.fromEntries(Object.entries(options.env).filter(([k])=>/^(SystemRoot|WINDIR|PATH|PATHEXT|COMSPEC|ProgramFiles(?:\(x86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ELECTRON_RUN_AS_NODE|DSH_(?:HALL_(?:TOKEN|ORIGIN)|HOME|AGENTS_HOME|MAIN_HOME|INSTALL_ANCHOR|WORKSPACE_ID|WORKSPACES_(?:MODE|ISOLATION|CONTROL_SCOPE|SPACE_ID|MAIN_HOME)))$/i.test(k)))
      assert.ok(env.DSH_HOME.startsWith(root+path.sep))
      const child=spawn(exe,args,{...options,env:{...homeEnv,...env,TEMP:root,TMP:root,TMPDIR:root,DSH_TELEMETRY_DISABLED:'1'}})
      child.stderr.on('data',c=>errors.push(c));return child
    }
    return {hostManager:manager,close:()=>manager.stopAll()}
  }
  hall=await startHall({mainHome,...install,onMain:()=>assert.fail('no desktop control'),approvePeer:async(id,detail)=>{
    assert.equal(id,'ws-a'); approvals.push(detail.split('\n')[0]);const n=approvals.length
    if(n<=2)assert.equal(mcp(),false,'written before approval')
    if(n===3){assert.equal(mcp(),true);for(const s of registry.list({})) assert.ok(!s.allowedGroups.includes('mcp:testpeer'))}
    return n>1
  }},connect)
  await manager.start('ws-b')
  const dir=path.join(mainHome,'workspaces','ws-b','sessions','test','session-public')
  fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'session.v4.jsonl'),JSON.stringify({type:'user/message',seq:2,data:{source:{kind:'user'},content:'fixture message'}}))
  await manager.start('ws-a')
  for(let i=0;i<320 && !fs.existsSync(result);i++)await delay(100)
  assert.ok(fs.existsSync(result),'Agent probe did not finish')
  const r=JSON.parse(fs.readFileSync(result));assert.ok(!r.error,`${approvals.join(',')} ${r.error}`)
  assert.equal(r.calls,10);assert.equal(approvals.length,10)
  assert.deepEqual(collectMainConfiguredMcpServers(mainHome,install.installAnchor).find(s=>s.server==='testpeer').config.args,['--help'])
  const patch=id=>fs.readFileSync(path.join(mainHome,'workspaces',id,'profiles','web','cordis.patch.yml'),'utf8')
  assert.match(patch('ws-a'),/preference:\s*['"]?en/);assert.doesNotMatch(patch('ws-b'),/preference:\s*['"]?en/)
  assert.equal(registry.get('ws-b').name,'New B');assert.ok(registry.get('ws-a').allowedGroups.includes('mcp:testpeer'))
  assert.ok(!registry.get('ws-b').allowedGroups.includes('mcp:testpeer'));assert.ok(!fs.existsSync(path.join(mainHome,'skills','peer-note')))
  t.diagnostic(`visible=${r.visible}; approved=9 rejected=1; separate target writes and explicit sync verified`)
})
