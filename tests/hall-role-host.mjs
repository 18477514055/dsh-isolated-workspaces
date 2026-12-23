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

test('real web Host: native default, explicit preset and fork with pinned snapshot', {skip:process.env.DSH_TEST_ROLE_HOST !== '1'}, async t=>{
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
      "      if(!lookup.scope || (await probe?.execute({}))?.text!=='fixture-ok' || !ctx.tools.registered('ledger_status',lookup.scope)) throw Error('extension or ledger unavailable in agent scope')",
      "      const ledger=await ctx.tools.registered('ledger_status',lookup.scope).execute({},{agent:lookup.scope,cwd:lookup.cwd,sessionId:b.sessionId})",
      "      if(!ledger?.ok || ledger.projectRoot!==lookup.cwd) throw Error('ledger status returned wrong project')",
      "      const catalog=await ctx.skills.list(lookup), entry=await ctx.skills.get('my-novel',lookup)",
      "      if(!catalog.some(s=>s.name==='my-novel') || entry?.name!=='my-novel') throw Error('native skill unavailable '+JSON.stringify(catalog.map(s=>[s.name,s.source,s.provider])))",
      "      const title=await ctrl.rename({sessionId:a.sessionId,title:'Role fixture'})",
      "      fs.writeFileSync('create.ready','ok')",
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
    registry.create({id:spaceId,primaryDir,name:'Role Host',experienceMode:'studio',plugins:[plugin],allowedSkills:['chinese-longnovel-skill'],allowedGroups:['plugin:*','builtin:skills','builtin:filesystem','plugin:dsh-isolated-workspaces'],ledger:{autoInit:false},models:{allowed:[model],defaultModel:model,subagentAllowedModels:[model]}})
    const roles=createRoles({mainHome,registry})
    const created=await roles.dispatch({action:'create',role:{name:'One',presetId:'minimal'},defaultSpaceIds:[spaceId]})
    const started=await manager.start(spaceId)
    const login=await fetch(started.launchUrl,{redirect:'manual'})
    assert.equal(login.status,303)
    const cookie=login.headers.get('set-cookie').split(';')[0]
    const list=async sessionId=>{
      const res=await fetch(`${started.origin}/dsh-isolated-workspaces/roles`,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({action:'list',sessionId})})
      assert.equal(res.status,200);return res.json()
    }
    const file=path.join(primaryDir,'role-test.json')
    const signal=path.join(primaryDir,'create.ready')
    for (let i=0;!fs.existsSync(signal) && !fs.existsSync(file) && i<100;i++) await wait(100)
    const newer=await roles.dispatch({action:'create',role:{name:'Two'},defaultSpaceIds:[spaceId]})
    fs.writeFileSync(path.join(primaryDir,'fork.ready'),'ok')
    for (let i=0;!fs.existsSync(file) && i<100;i++) await wait(100)
    assert.ok(fs.existsSync(file),'native test plugin did not finish')
    const result=JSON.parse(fs.readFileSync(file,'utf8'))
    assert.equal(result.error,undefined)
    assert.ok(fs.existsSync(signal));assert.equal(new Set(Object.values(result).map(r=>r.sessionId)).size,4)
    for(const [key,preset] of [['a','minimal'],['b','standard'],['fork','minimal'],['next','standard']]) {
      const info=await list(result[key].sessionId)
      assert.equal(info.roleNotice,undefined)
      assert.equal(info.session?.roleId,key==='next'?newer.roleId:created.roleId,key+' native role')
      assert.equal(info.currentPreset,preset,key+' native preset')
    }
    const {roleId}=await roles.dispatch({action:'create',role:{name:'Overlay',prompt:'TEMP-ROLE-384',presetId:'minimal',spaceIds:[spaceId],requiredGroups:['builtin:filesystem','builtin:skills']}})
    await roles.dispatch({action:'preferences',roleId,preferencePlan:{op:'save',revision:0,entry:{kind:'preference',status:'confirmed',spaceId,workspace:primaryDir,text:'TEMP-RULE-149',triggers:['MATCH'],except:['OMIT']}}})
    const call=(subroute,body)=>callSpaceInternalDelegate({hostManager:manager,spaceId,subroute,body,timeoutMs:20000})
    const send=async body=>{
      let r=await call('run',{mode:'sync',waitSeconds:12,...body})
      const current=r.sessionId, question=r.pendingInputDetails?.[0]
      if(question?.kind==='question' && question.payload?.questions?.[0]?.id==='ledger-first-turn') {
        r=await call('respond',{sessionId:r.sessionId,eventId:question.eventId,waitMs:3000,response:{answers:[{id:'ledger-first-turn',selected:['暂时不用记']}]}})
      }
      assert.equal(r.status,'completed',JSON.stringify([r.error,r.reply,r.pendingInput]));return current
    }
    const sessionId=await send({roleId:'',model,agentPreset:'standard',prompt:'PRIOR-117'})
    const select=roleId=>call('roles',{action:'select',sessionId,roleId})
    const picked=await select(roleId);assert.deepEqual(picked.conflicts,[])
    assert.equal((await list(sessionId)).currentPreset,'standard')
    await send({sessionId,prompt:'MATCH'})
    await send({sessionId,prompt:'MATCH OMIT'})
    await select(''); await send({sessionId,prompt:'MATCH'})
    const rows=fs.readFileSync(path.join(primaryDir,'requests.ndjson'),'utf8').trim().split('\n').map(s=>JSON.parse(s))
    assert.deepEqual(rows.map(r=>[r.role,r.preference]),[[false,false],[true,true],[true,false],[false,false]])
    assert.ok(rows.every(r=>r.prior&&!r.historyLeak),JSON.stringify(rows))
  } finally {
    const errors=manager.instances.get(spaceId)?.stderrTail || []
    if (errors.length) t.diagnostic(errors.join('\n').replace(/(?:token=|Bearer )\S+/gi,'[masked]'))
    await manager.stopAll();safeRemoveDir(root)
  }
})
