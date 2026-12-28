// Disposable Web Host, local deterministic adapter, no network model calls.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {resolveDshInstall} from '../lib/paths.js'
import {WorkspaceRegistry} from '../lib/registry.js'
import {SpaceHostManager} from '../lib/host-manager.js'
import {createRoles} from '../lib/roles.js'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {callSpaceInternalDelegate} from '../lib/space-delegate.js'
import {pathToFileURL} from 'node:url'

test('real web Host: no default, explicit preset, fresh fork, one-turn role and no history leak', {skip:process.env.DSH_TEST_ROLE_HOST !== '1'}, async t=>{
  const install = resolveDshInstall()
  assert.ok(install.installAnchor && install.executablePath)
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'hall-role-host-'))
  const mainHome = path.join(root,'home'), primaryDir = path.join(root,'project'), plugin='dsh-test-role-create'
  const desktop = path.join(mainHome,'profiles','desktop'), dir=path.join(desktop,'node_modules',plugin)
  const registry=new WorkspaceRegistry({mainHome}), spaceId='ws-role-host'
  const manager=new SpaceHostManager({registry,installAnchor:install.installAnchor,executablePath:install.executablePath,bootTimeoutMs:30000,keepAliveMs:0})
  const start=manager.spawnChild.bind(manager)
  manager.spawnChild=(exe,args,opts)=>{
    const env=Object.fromEntries(Object.entries(opts.env).filter(([key])=>/^(?:SystemRoot|WINDIR|PATH|PATHEXT|TEMP|TMP|COMSPEC|ProgramFiles(?:\(x86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ELECTRON_RUN_AS_NODE|DSH_(?:HOME|AGENTS_HOME|MAIN_HOME|INSTALL_ANCHOR|WORKSPACE_ID|WORKSPACES_.*))$/i.test(key)))
    Object.assign(env,{USERPROFILE:root,HOME:root,LOCALAPPDATA:root,APPDATA:root,DSH_TELEMETRY_DISABLED:'1'})
    return start(exe,args,{...opts,env})
  }
  try {
    fs.mkdirSync(primaryDir);fs.mkdirSync(dir,{recursive:true})
    fs.writeFileSync(path.join(desktop,'package.json'),JSON.stringify({name:'fixture',dependencies:{[plugin]:'1.0.0'},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',plugin]}}}))
    fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:plugin,version:'1.0.0',type:'module',main:'index.js',dsh:{bundle:{patch:'./cordis.patch.yml'}}}))
    fs.writeFileSync(path.join(dir,'cordis.patch.yml'),`- insert:\n    - id: ${plugin}\n      name: ${plugin}\n`)
    fs.writeFileSync(path.join(dir,'index.js'),[
      "import fs from 'node:fs'",
      `import {LlmAdapter} from '${pathToFileURL(path.join(path.dirname(install.installAnchor),'node_modules/@deepseek-ai/dsh-llm/lib/index.js')).href}'`,
      `import {STANDARD_LOCAL_TOOL_OUTPUT as output} from '${new URL('../lib/local-tools-loader.js',import.meta.url).href}'`,
      "export const inject=['sessionController','llm','agents','skills','tools']",
      'export function apply(ctx) {',
      "  ctx.tools.register({name:'fixture_extension',description:'Visibility check',parameters:{type:'object',properties:{}},output,execute:async()=>({ok:true,text:'fixture-ok'})})",
      "  ctx.llm.registerAdapter(['role-test'],new class extends LlmAdapter {",
      "    async *stream(o){ if(!o.purpose) {const s=JSON.stringify(o.messages),saved=JSON.stringify(ctx.agents.get(o.sessionId)?.session.snapshotEvents()); fs.appendFileSync('requests.ndjson',JSON.stringify({role:s.includes('TEMP-ROLE-384'),preference:s.includes('TEMP-RULE-149'),prior:s.includes('PRIOR-117'),historyLeak:!saved||/TEMP-ROLE-384|TEMP-RULE-149/.test(saved)})+'\\n')} ",
      "      yield {type:'text-delta',index:0,text:'ok'};yield {type:'finish',reason:{kind:'stop'}} } }())",
      '  const timer = setTimeout(async()=>{',
      '    let result',
      '    try {',
      '      const ctrl=ctx.sessionController',
      '      const a=await ctrl.create({cwd:process.cwd()})',
      "      const b=await ctrl.create({cwd:process.cwd(),agentPreset:'standard'})",
      "      const lookup={scope:ctx.agents.get(b.sessionId),cwd:process.cwd()}",
      "      const probe=ctx.tools.registered('fixture_extension',lookup.scope)",
      "      if(!lookup.scope || (await probe?.execute({}))?.text!=='fixture-ok') throw Error('extension unavailable in agent scope')",
      "      if(ctx.tools.registered('ledger_status',lookup.scope)) throw Error('uninstalled ledger appeared in agent scope')",
      "      const catalog=await ctx.skills.list(lookup), entry=await ctx.skills.get('my-novel',lookup)",
      "      if(!catalog.some(s=>s.name==='my-novel') || entry?.name!=='my-novel') throw Error('native skill unavailable '+JSON.stringify(catalog.map(s=>[s.name,s.source,s.provider])))",
      "      const title=await ctrl.rename({sessionId:a.sessionId,title:'Role fixture'})",
      "      fs.writeFileSync('create.ready',JSON.stringify({sessionId:a.sessionId}))",
      "      for(let i=0;i<150 && !fs.existsSync('fork.ready');i++) await new Promise(done=>setTimeout(done,100))",
      "      if (!fs.existsSync('fork.ready')) throw Error('missing fork signal')",
      '      const fork=await ctrl.fork({sessionId:a.sessionId,atSeq:title.seq})',
      '      const next=await ctrl.create({cwd:process.cwd()})',
      '      result={a,b,fork,next}',
      '    } catch(e) { result={error:e.message} }',
      "    fs.writeFileSync('role-test.json',JSON.stringify(result))",
      '  },1200)',
      '  return ()=>clearTimeout(timer)',
      '}',
      'export default {inject,apply}',
    ].join('\n'))
    const model='role-test/mock'
    const bundle=path.join(mainHome,'skills','chinese-longnovel-skill')
    fs.mkdirSync(bundle,{recursive:true});fs.writeFileSync(path.join(bundle,'SKILL.md'),'---\nname: my-novel\ndescription: Test alias fixture\n---\nTest only.')
    registry.create({id:spaceId,primaryDir,name:'Role Host',instancePolicy:{inbound:'open',features:{roles:true,preferences:true,context:true,preset:'builtin',gate:'builtin',hub:'off',ledger:'off'}},plugins:[plugin],allowedSkills:['chinese-longnovel-skill'],allowedGroups:['plugin:*','builtin:skills','builtin:filesystem','plugin:dsh-isolated-workspaces'],ledger:{autoInit:false},models:{allowed:[model],defaultModel:model,subagentAllowedModels:[model]}})
    const roles=createRoles({mainHome,registry})
    const created=await roles.dispatch({action:'create',role:{name:'One',prompt:'Proofread',presetId:'minimal'}})
    const started=await manager.start(spaceId)
    const login=await fetch(started.launchUrl,{redirect:'manual'})
    assert.equal(login.status,303)
    const cookie=login.headers.get('set-cookie').split(';')[0]
    const list=async sessionId=>{
      const res=await fetch(`${started.origin}/dsh-isolated-workspaces/roles`,{method:'POST',headers:{cookie,origin:started.origin,'sec-fetch-site':'same-origin','content-type':'application/json'},body:JSON.stringify({action:'list',sessionId})})
      assert.equal(res.status,200);return res.json()
    }
    const file=path.join(primaryDir,'role-test.json')
    const signal=path.join(primaryDir,'create.ready')
    for (let i=0;!fs.existsSync(signal) && !fs.existsSync(file) && i<100;i++) await wait(100)
    const call=(subroute,body)=>callSpaceInternalDelegate({hostManager:manager,spaceId,subroute,body,timeoutMs:20000})
    const preset=async sessionId=>(await call('presets',{action:'session_state',sessionId})).current
    if(fs.existsSync(file))assert.fail(JSON.parse(fs.readFileSync(file,'utf8')).error || 'fixture exited before fork')
    const parent=JSON.parse(fs.readFileSync(signal,'utf8')).sessionId
    const nativePreset=await preset(parent)
    assert.ok(nativePreset);assert.equal((await list(parent)).session,null)
    await call('roles',{action:'select',sessionId:parent,roleId:created.roleId})
    assert.equal(await preset(parent),nativePreset)
    const newer=await roles.dispatch({action:'edit',revision:created.revision,role:{id:created.roleId,prompt:'Proofread revision 2'}})
    fs.writeFileSync(path.join(primaryDir,'fork.ready'),'ok')
    for (let i=0;!fs.existsSync(file) && i<100;i++) await wait(100)
    assert.ok(fs.existsSync(file),'native test plugin did not finish')
    const result=JSON.parse(fs.readFileSync(file,'utf8'))
    assert.equal(result.error,undefined)
    assert.ok(fs.existsSync(signal));assert.equal(new Set(Object.values(result).map(r=>r.sessionId)).size,4)
    for(const [key,expected] of [['a',nativePreset],['b','standard'],['fork',nativePreset],['next',nativePreset]]) {
      const info=await list(result[key].sessionId)
      assert.equal(info.roleNotice,undefined)
      if (key==='a') {
        assert.equal(info.session.roleId,created.roleId);assert.equal(info.session.version,newer.role.version)
        assert.equal(info.session.role.prompt,'Proofread revision 2')
      } else assert.equal(info.session,null,key+' must start without a role')
      assert.equal(await preset(result[key].sessionId),expected,key+' native preset')
    }
    const before=registry.get(spaceId)
    const {roleId}=await roles.dispatch({action:'create',role:{name:'Overlay',prompt:'TEMP-ROLE-384',presetId:'minimal',spaceIds:[spaceId],requiredGroups:['builtin:shell'],tools:['blocked-fixture'],modelPreference:'unavailable/legacy',skills:['optional-fixture']}})
    const catalog=await call('roles',{action:'list'})
    assert.equal(catalog.rolesEnabled,true);assert.deepEqual(catalog.roles,(await call('capabilities',{})).roles)
    const offered=catalog.roles.find(r=>r.id===roleId)
    assert.deepEqual(Object.keys(offered).sort(),['id','name','description','expertise','outputStyle','prompt','supplement'].sort())
    assert.equal(offered.prompt,'TEMP-ROLE-384')
    await roles.dispatch({action:'preferences',roleId,preferencePlan:{op:'save',revision:0,entry:{kind:'preference',status:'confirmed',spaceId,workspace:primaryDir,text:'TEMP-RULE-149',triggers:['MATCH'],except:['OMIT']}}})
    const send=async body=>{
      const r=await call('run',{mode:'sync',waitMs:12000,...body})
      assert.equal(r.status,'completed',JSON.stringify([r.error,r.reply,r.pendingInput]));return r.sessionId
    }
    const sessionId=await send({roleId:'',model,agentPreset:'standard',prompt:'PRIOR-117'})
    const select=roleId=>call('roles',{action:'select',sessionId,roleId})
    const picked=await select(roleId);assert.equal(picked.roleId,roleId)
    assert.equal(await preset(sessionId),'standard')
    await send({sessionId,prompt:'MATCH'})
    await send({sessionId,prompt:'MATCH OMIT'})
    await send({sessionId,roleId:created.roleId,prompt:'MATCH'})
    assert.equal((await list(sessionId)).session.roleId,roleId)
    await send({sessionId,prompt:'MATCH'})
    await select(''); await send({sessionId,prompt:'MATCH'})
    assert.equal((await list(sessionId)).session,null);assert.equal(await preset(sessionId),'standard')
    const after=registry.get(spaceId)
    for(const field of ['allowedGroups','allowedSkills','allowedLocalTools','plugins','models','instancePolicy'])assert.deepEqual(after[field],before[field],field)
    assert.ok(!after.allowedGroups.includes('builtin:shell'));assert.ok(!after.allowedSkills.includes('optional-fixture'))
    const rows=fs.readFileSync(path.join(primaryDir,'requests.ndjson'),'utf8').trim().split('\n').map(s=>JSON.parse(s))
    assert.deepEqual(rows.map(r=>[r.role,r.preference]),[[false,false],[true,true],[true,false],[false,false],[true,true],[false,false]])
    assert.ok(rows.every(r=>r.prior&&!r.historyLeak),JSON.stringify(rows))
  } finally {
    const errors=manager.instances.get(spaceId)?.stderrTail || []
    if (errors.length) t.diagnostic(errors.join('\n').replace(/(?:token=|Bearer )\S+/gi,'[masked]'))
    await manager.stopAll();safeRemoveDir(root)
  }
})
