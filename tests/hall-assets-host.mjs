// Opt-in, disposable native Web Hosts. No browser, real profile, model turn or desktop input.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { resolveDshInstall } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const skill = 'review-notes', js = 'spacejs_hello', plugin = 'dsh-test-local-addon'
function bundle(name, source) {
  return {
    'package.json': JSON.stringify({ name, version:'1.0.0', type:'module', main:'lib/index.js',
      dsh:{bundle:{patch:'./cordis.patch.yml'}} }),
    'cordis.patch.yml': `- insert:\n    - id: ${name}\n      name: ${name}\n`,
    'lib/index.js': source,
  }
}
const entries = [
  { kind:'skill', name:skill, content:`---\nname: ${skill}\ndescription: Test workspace notes\n---\n\nLOCAL-SKILL-BODY-483` },
  { kind:'local_tool', name:js, code:`import fs from 'node:fs'
    fs.writeFileSync('tool-imported',process.env.DSH_WORKSPACE_ID)
    export default { name:'${js}', description:'Fixture greeting', parameters:{type:'object',properties:{word:{type:'string'}}},
      async execute(args,env){return args.word+':'+env.spaceId} }` },
  { kind:'plugin', name:plugin, files:bundle(plugin, `import fs from 'node:fs'
    export function apply(){fs.writeFileSync('plugin-applied',process.env.DSH_WORKSPACE_ID)}
    export default {apply}`) },
]
// Exercise the fourth kind as a configuration transaction. Withdraw it before
// restarting: this fixture deliberately does not run or contact an MCP server.
const connector = {kind:'mcp',name:'fixtureassets',serverConfig:{command:process.execPath,args:['--version','FIXTURE-ARG-481']}}

// Serialized into a test-only plugin. Resolve the same visible, registered tools
// as the new standard Agent; do not import any of the implementation under test.
async function exercise(ctx, entries, connector, phase) {
  const [skill,js] = entries.map(e=>e.name), cwd = process.cwd()
  const {sessionId} = await ctx.sessionController.create({cwd,agentPreset:'standard'})
  const agent = ctx.agents.get(sessionId), lookup = {scope:agent,cwd}
  assert.ok(agent)
  const registered = name=>ctx.tools.registered(name,agent)
  const visible = name=>ctx.tools.visible(agent).has(name)
  async function until(check,label) {
    for (let i=0;i<50;i++) {
      if (await check()) return
      await new Promise(resolve=>setTimeout(resolve,100))
    }
    throw Error(label)
  }
  await until(()=>visible('workspace_extensions') && visible('skill'),'Agent lacks extension or skill tool')
  const ext = registered('workspace_extensions'), approval = ctx.get('approval')
  assert.ok(approval?.request,'No approval service')
  assert.ok(ext?.parameters?.properties?.scope,'Not the space-scoped extension API')
  const call = callId=>({agent,cwd,sessionId,callId,signal:AbortSignal.timeout(8000)})
  const decisions = []
  async function change(entry,action,outcome) {
    const callId = 'fixture-'+decisions.length
    const args = action==='install' ? {...entry,action} : {kind:entry.kind,name:entry.name,action,scope:'space'}
    const original = approval.request, before = decisions.length
    // One deterministic decision for this exact call, only in the temporary child.
    approval.request = async req=>{
      assert.equal(req.agent,agent); assert.equal(req.toolName,'workspace_extensions')
      assert.equal(req.callId,callId); assert.ok(req.displayReason?.en && req.displayReason?.zh)
      assert.ok(req.reason.includes(`space:${process.env.DSH_WORKSPACE_ID}/${entry.kind}/${entry.name}`))
      decisions.push(outcome)
      return outcome
    }
    let r
    try { r = await ext.execute(args,call(callId)) } finally { approval.request=original }
    assert.equal(decisions.length,before+1,`${entry.kind} ${action} approval: ${r?.error || 'missing'}`)
    assert.equal(r?.ok,outcome==='allowed-once',`${entry.kind} ${action}: ${r?.error || 'unexpected success'}`)
    if (r.ok) {
      const receipt = JSON.parse(r.data)
      assert.equal(receipt.scope,'space')
      assert.equal(!!receipt.needsReload,['plugin','mcp'].includes(entry.kind),entry.kind+' reload hint')
      if (action==='install' && ['skill','local_tool'].includes(entry.kind)) {
        assert.equal(receipt.items.find(item=>item.name===entry.name)?.state,'loaded',entry.kind+' installation receipt')
      }
    }
  }
  async function listed({kind,name},present) {
    const reply = await ext.execute({kind,action:'list'},call('fixture-list-'+kind))
    assert.ok(reply.ok,kind+' tool list: '+reply.error)
    const receipt = JSON.parse(reply.data)
    assert.equal(receipt.scope,'space')
    const item = receipt.items.find(item=>item.name===name)
    assert.equal(!!item,present,kind+' tool list')
    if (item) assert.equal(item.removable,true,kind+' item ownership')
    if (item && ['skill','local_tool'].includes(kind)) assert.equal(item.state,'loaded',kind+' tool list state')
    assert.doesNotMatch(reply.text,/LOCAL-SKILL-BODY-483|tool-imported|plugin-applied|FIXTURE-ARG-481/)
  }
  async function check(present) {
    for (const entry of entries) await listed(entry,present)
    await listed(connector,false)
    const rows = await ctx.skills.list(lookup), found = await ctx.skills.get(skill,lookup)
    assert.equal(rows.some(s=>s.name===skill),present,'skill list')
    assert.equal(!!found,present,'skill get')
    assert.equal(!!registered(js),present,'tool registration')
    assert.equal(visible(js),present,'tool visibility')
    assert.equal(ctx.tools.getAll(agent).some(item=>item.name===js),present,'tool declaration')
    if (!present) return
    assert.equal(found.provider,'filesystem'); assert.equal(found.source,'user-agents')
    assert.match(found.content,/LOCAL-SKILL-BODY-483/)
    const read = await registered('skill').execute({name:skill},call('fixture-read'))
    assert.match(JSON.stringify(read),/LOCAL-SKILL-BODY-483/,'native skill tool body')
    const res = await registered(js).execute({word:'hello'},call('fixture-js'))
    assert.equal(res?.text,'hello:'+process.env.DSH_WORKSPACE_ID,'private JS execution')
  }
  if (phase==='cold') await until(()=>visible(js),'private JS absent after cold start')
  await check(phase==='cold')
  if (phase==='install') {
    for (const entry of [...entries,connector]) await change(entry,'install','rejected')
    await check(false)
    assert.ok(!fs.existsSync('tool-imported'),'JS imported before approval')
    for (const entry of entries) await change(entry,'install','allowed-once')
    await change(connector,'install','allowed-once')
    await listed(connector,true)
    await change(connector,'remove','allowed-once')
    await check(true)
  } else if (phase==='cold') {
    for (const entry of entries) await change(entry,'remove','allowed-once')
    await check(false)
  }
  return {sessionId,decisions}
}

function fixture(home) {
  const desktop = path.join(home,'profiles','desktop'), name='dsh-test-assets-host'
  const base = path.join(desktop,'node_modules',name)
  const files = bundle(name,[
    "import fs from 'node:fs'", "import assert from 'node:assert/strict'", exercise.toString(),
    "export const inject=['tools','sessionController','agents','skills','approval']",
    'export function apply(ctx){',
    '  const timer=setTimeout(async()=>{',
    '    let report',
    `    try { report=await exercise(ctx,${JSON.stringify(entries)},${JSON.stringify(connector)},process.env.FIXTURE_PHASE) }`,
    '    catch(e) { report={error:String(e.message).slice(0,500)} }',
    "    fs.writeFileSync('report.tmp',JSON.stringify(report))",
    "    fs.renameSync('report.tmp','report.json')",
    '  },1500)',
    '  return ()=>clearTimeout(timer)',
    '}',
    'export default {inject,apply}',
  ].join('\n'))
  fs.mkdirSync(path.join(base,'lib'),{recursive:true})
  for (const [file,content] of Object.entries(files)) fs.writeFileSync(path.join(base,file),content)
  const manifest = path.join(desktop,'package.json')
  const content = JSON.stringify({name:'fixture',dependencies:{[name]:'1.0.0'},
    dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',name]}}})
  fs.writeFileSync(manifest,content)
  return {plugins:[name],verify(){
    assert.equal(fs.readFileSync(manifest,'utf8'),content,'main manifest changed')
    for (const target of [path.join(desktop,'node_modules',plugin),path.join(home,'skills',skill),path.join(desktop,'cordis.patch.yml'),
      path.join(home,'plugin-data','dsh-isolated-workspaces','tools',js+'.mjs')]) {
      assert.ok(!fs.lstatSync(target,{throwIfNoEntry:false}),'private asset appeared on main')
    }
  }}
}

async function verifyPage({origin,launchUrl},phase) {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(new URL(launchUrl).origin,origin)
  const login = await fetch(launchUrl,{headers:{connection:'close'},redirect:'manual',signal:AbortSignal.timeout(5000)})
  assert.equal(login.status,303)
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  const post = (args,site='same-origin')=>fetch(origin+'/dsh-isolated-workspaces/private-assets',{
    method:'POST',headers:{cookie,origin,connection:'close','content-type':'application/json','sec-fetch-site':site},
    body:JSON.stringify(args),redirect:'error',signal:AbortSignal.timeout(10000),
  })
  const remove={kind:'skill',name:skill,action:'remove'}
  if (phase==='install') {
    assert.equal((await post(remove)).status,403,'unconfirmed page mutation')
    assert.equal((await post({...remove,confirmed:true},'cross-site')).status,403,'cross-site mutation')
  }
  if (phase==='safe') assert.equal((await post({...remove,confirmed:true})).status,400,'safe mode mutation')
  for (const {kind,name} of [...entries,connector]) {
    const response = await post({kind,action:'list'})
    assert.equal(response.status,200,kind+' page list')
    const data=await response.json()
    assert.equal(data.ok,true,kind+' page list')
    const item = data.items.find(row=>row.name===name)
    assert.equal(!!item,kind!=='mcp' && ['install','safe'].includes(phase),kind+' page state '+phase)
    if (item && phase==='safe') assert.equal(item.state,'disabled',kind+' safe mode')
    if (item && phase==='install') {
      assert.equal(item.removable,true,kind+' ownership')
      if (['skill','local_tool'].includes(kind)) assert.equal(item.state,'loaded',kind+' page state')
    }
    assert.doesNotMatch(JSON.stringify(data),/LOCAL-SKILL-BODY-483|tool-imported|plugin-applied|FIXTURE-ARG-481/)
  }
}

const mask = text=>String(text).replace(/(?:token=|Bearer |cookie[:= ]+)\S+/gi,'[masked]')
test('private assets: native Agent hot install, sibling isolation, cold load and removal',
  {skip:!process.env.DSH_TEST_CONFIG_BROWSER},async t=>{
    const install = resolveDshInstall()
    assert.ok(install.executablePath && install.installAnchor && install.dshBinPath)
    const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws-assets-host-'))
    const mainHome = path.join(root,'home')
    const homes = {USERPROFILE:root,HOME:root,LOCALAPPDATA:root,APPDATA:root,DSH_HOME:mainHome,
      DSH_MAIN_HOME:mainHome,DSH_AGENTS_HOME:path.join(root,'.agents')}
    const saved = Object.fromEntries(Object.keys(homes).map(k=>[k,process.env[k]]))
    Object.assign(process.env,homes)
    t.after(()=>{
      for (const [k,v] of Object.entries(saved)) {
        if (v===undefined) delete process.env[k]
        else process.env[k]=v
      }
      safeRemoveDir(root)
    })
    assert.equal(path.resolve(os.homedir()),root)
    const main = fixture(mainHome), registry = new WorkspaceRegistry({mainHome})
    const manager = new SpaceHostManager({registry,...install,bootTimeoutMs:45000,keepAliveMs:0})
    const spawn = manager.spawnChild.bind(manager)
    const projects = {}, ids = ['ws-normal','ws-sibling','ws-isolated']
    for (const id of ids) {
      const primaryDir = projects[id] = path.join(root,id)
      fs.mkdirSync(primaryDir); fs.mkdirSync(path.join(primaryDir,'.git'))
      registry.create({id,name:id,primaryDir,plugins:main.plugins,ledger:{autoInit:false},
        isolationMode:id==='ws-isolated'?'isolated':'normal'})
    }
    async function boot(id,phase) {
      const errors = [], cwd = projects[id], file = p=>path.join(cwd,p)
      for (const name of ['report.json','tool-imported','plugin-applied']) fs.rmSync(file(name),{force:true})
      manager.spawnChild = (exe,args,opts)=>{
        assert.ok(args.includes('--no-open') && args.includes('127.0.0.1'))
        const keep = /^(SystemRoot|WINDIR|PATH|PATHEXT|COMSPEC|ProgramFiles(?:\(x86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ELECTRON_RUN_AS_NODE|DSH_(?:HOME|AGENTS_HOME|MAIN_HOME|INSTALL_ANCHOR|WORKSPACE_ID|WORKSPACES_(?:MODE|ISOLATION|CONTROL_SCOPE|SPACE_ID|MAIN_HOME)))$/i
        const env = Object.fromEntries(Object.entries(opts.env).filter(([k])=>keep.test(k)))
        for (const p of [opts.cwd,env.DSH_HOME,env.DSH_AGENTS_HOME,env.DSH_MAIN_HOME,env.DSH_WORKSPACES_MAIN_HOME]) assert.ok(p.startsWith(root+path.sep))
        const child = spawn(exe,args,{...opts,env:{...homes,...env,TEMP:root,TMP:root,TMPDIR:root,
          DSH_TELEMETRY_DISABLED:'1',FIXTURE_PHASE:phase}})
        child.stderr.on('data',chunk=>errors.push(chunk))
        return child
      }
      try {
        const host = await manager.start(id,{safeMode:phase==='safe'})
        if (phase!=='safe') {
          for (let i=0;i<200 && !fs.existsSync(file('report.json'));i++) await wait(100)
          assert.ok(fs.existsSync(file('report.json')),id+' '+phase+' fixture did not finish')
          const r=JSON.parse(fs.readFileSync(file('report.json'),'utf8'))
          assert.ok(!r.error,`${id} ${phase}: ${mask(r.error)}`)
          assert.ok(r.sessionId)
          assert.deepEqual(r.decisions,phase==='install' ? [...Array(entries.length+1).fill('rejected'),...Array(entries.length+2).fill('allowed-once')] :
            phase==='cold' ? entries.map(()=>'allowed-once') : [])
        }
        await verifyPage(host,phase)
        for (const [name,expected] of [['tool-imported',phase==='install'||phase==='cold'],['plugin-applied',phase==='cold']]) {
          assert.equal(fs.existsSync(file(name)),expected,`${id} ${phase} ${name}`)
          if (expected) assert.equal(fs.readFileSync(file(name),'utf8'),id)
        }
        main.verify()
        t.diagnostic(`${id} ${phase}: OK`)
      } finally {
        await manager.stopAll()
        if (errors.length) t.diagnostic(mask(Buffer.concat(errors).toString('utf8')))
        assert.ok(!manager.instances.get(id)?.proc,'temporary host did not exit')
      }
    }
    for (const id of ['ws-normal','ws-isolated']) {
      await boot(id,'install')
      if (id==='ws-normal') await boot('ws-sibling','sibling')
      await boot(id,'safe')
      await boot(id,'cold')
      await boot(id,'clean')
    }
  })
