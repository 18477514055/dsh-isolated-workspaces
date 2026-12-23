// Opt-in native Web Hosts. Only the two JS modules generated below may be
// downloaded. No user profiles, model turns, desktop input or approval service.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { resolveDshInstall, resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const kind = 'local_tool', name = 'spacejs_demo', source = 'fixture-lab/host-demo', file = 'tools/demo.mjs'
const first = 'a'.repeat(40), second = 'b'.repeat(40)
const plugin = 'dsh-test-online-host'

// Serialized into a disposable plugin. Never delegate an unrecognized URL to
// the network, even if the downloader changes its API or its request path.
function apply(ctx) {
  const original = globalThis.fetch
  const offline = async (input, options) => {
    const url = String(input?.url ?? input)
    if (process.env.FIXTURE_PHASE === 'install' && (options?.method || 'GET') === 'GET') {
      const api = `https://api.github.com/repos/${source}`
      if (url === `${api}/commits/HEAD`) return Response.json({sha:fs.existsSync('next') ? second : first})
      for (const [sha, {tree, code}] of Object.entries(revisions)) {
        if (url === `${api}/git/trees/${sha}?recursive=1`) return Response.json({truncated:false,tree})
        if (url === `https://raw.githubusercontent.com/${source}/${sha}/${file}`) {
          fs.appendFileSync('downloads',sha+'\n')
          return new Response(code)
        }
      }
    }
    if (/^https:\/\/(?:api\.github\.com|raw\.githubusercontent\.com)\//.test(url)) fs.writeFileSync('unexpected','1')
    throw Error('Fixture is offline')
  }
  globalThis.fetch = offline

  // Ask the actual Agent, not the online store, which version executes. File
  // pulses carry no payload, and can only invoke this one fixture by name.
  let session, busy = false
  const timer = setInterval(async () => {
    if (busy || !fs.existsSync('probe')) return
    busy = true
    let report
    try {
      fs.unlinkSync('probe')
      const cwd = process.cwd()
      session ??= await ctx.sessionController.create({cwd,agentPreset:'standard'})
      const {sessionId} = session, agent = ctx.agents.get(sessionId)
      const visible = ctx.tools.visible(agent), tool = ctx.tools.registered(name,agent)
      const result = tool && visible.has(name) ? await tool.execute({}, {
        agent,sessionId,cwd,callId:'fixture-online',signal:AbortSignal.timeout(3000),
      }) : null
      report = {offline:globalThis.fetch===offline,online:visible.has('workspace_online_extensions'),registered:!!tool,visible:visible.has(name),
        text:result?.ok ? result.text : null}
    } catch { report = {error:true} }
    fs.writeFileSync('result.tmp',JSON.stringify(report))
    fs.renameSync('result.tmp','result.json')
    busy = false
  },50)
  return () => { clearInterval(timer); globalThis.fetch = original }
}

function fixture(home) {
  const desktop = path.join(home,'profiles','desktop'), dir = path.join(desktop,'node_modules',plugin)
  const revisions = {}
  for (const sha of [first,second]) {
    const code = `import fs from 'node:fs'
fs.appendFileSync('imports','${sha}\\n')
export default {name:'${name}',description:'Fixture only',parameters:{type:'object',properties:{}},
  execute:async (_,env)=>'HOST-JS-819:'+env.spaceId+':${sha}'}\n`
    const size = Buffer.byteLength(code)
    const blob = createHash('sha1').update(`blob ${size}\0`).update(code).digest('hex')
    revisions[sha] = {code,tree:[{path:file,type:'blob',mode:'100644',size,sha:blob}]}
  }
  fs.mkdirSync(dir,{recursive:true})
  const manifest = path.join(desktop,'package.json')
  const content = JSON.stringify({name:'fixture',dependencies:{[plugin]:'1.0.0'},
    dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',plugin]}}})
  fs.writeFileSync(manifest,content)
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:plugin,version:'1.0.0',type:'module',
    main:'index.js',dsh:{bundle:{patch:'./cordis.patch.yml'}}}))
  fs.writeFileSync(path.join(dir,'cordis.patch.yml'),`- insert:\n    - id: ${plugin}\n      name: ${plugin}\n`)
  fs.writeFileSync(path.join(dir,'index.js'),[
    "import fs from 'node:fs'",
    `const {source,file,name,first,second,revisions}=${JSON.stringify({source,file,name,first,second,revisions})}`,
    "export const inject=['tools','agents','sessionController']",
    'export '+apply.toString(), 'export default {inject,apply}',
  ].join('\n'))
  return () => {
    assert.equal(fs.readFileSync(manifest,'utf8'),content,'main manifest changed')
    for (const rel of ['online-assets','private-tools',`plugin-data/dsh-isolated-workspaces/tools/${name}.mjs`]) {
      assert.ok(!fs.lstatSync(path.join(home,rel),{throwIfNoEntry:false}),'online asset leaked to main')
    }
  }
}

async function page({origin,launchUrl}) {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(new URL(launchUrl).origin,origin)
  const login = await fetch(launchUrl,{headers:{connection:'close'},redirect:'manual',signal:AbortSignal.timeout(5000)})
  assert.equal(login.status,303)
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  return async (action,params={},expected=200,site='same-origin') => {
    const response = await fetch(origin+'/dsh-isolated-workspaces/online-assets',{
      method:'POST',headers:{cookie,origin,connection:'close','content-type':'application/json','sec-fetch-site':site},
      body:JSON.stringify({kind,action,...params}),redirect:'error',signal:AbortSignal.timeout(10000),
    })
    const text = await response.text()
    assert.ok(!/HOST-JS-819|appendFileSync|export default/.test(text),action+' exposed JS source')
    assert.equal(response.status,expected,`${action} HTTP ${response.status} (expected ${expected})`)
    // Native Web Host may reject cross-site requests before the JSON handler.
    if (site==='cross-site' && expected===403 && text.trim()==='forbidden') return
    const data = JSON.parse(text)
    assert.equal(data.ok,expected===200,action+' receipt')
    if (data.ok) {
      assert.equal(data.kind,kind); assert.equal(data.action,action)
      if (action!=='preview') assert.ok(!Object.hasOwn(data,'token'))
    }
    return data
  }
}

const mask = text => String(text).replace(/(?:token=|Bearer |cookie[:= ]+)\S+/gi,'[masked]')
test('online JS / 在线工具: confirmed page transactions, real Agent, isolated cold rollback and removal',
  {skip:!process.env.DSH_TEST_CONFIG_BROWSER},async t=>{
    const install = resolveDshInstall()
    assert.ok(install.executablePath && install.installAnchor && install.dshBinPath)
    const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws-online-host-'))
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
    const verifyMain = fixture(mainHome),registry = new WorkspaceRegistry({mainHome})
    const manager = new SpaceHostManager({registry,...install,bootTimeoutMs:45000,keepAliveMs:0})
    const spawn = manager.spawnChild.bind(manager)
    const projects = {}, groups = {}
    for (const id of ['ws-normal','ws-sibling','ws-isolated']) {
      const primaryDir = projects[id] = path.join(root,id)
      fs.mkdirSync(primaryDir); fs.mkdirSync(path.join(primaryDir,'.git'))
      registry.create({id,name:id,primaryDir,plugins:[plugin],ledger:{autoInit:false},
        isolationMode:id==='ws-isolated'?'isolated':'normal'})
      groups[id] = registry.get(id).allowedGroups
    }
    async function boot(id,phase) {
      const errors = [], cwd = projects[id], local = p=>path.join(cwd,p)
      for (const f of ['probe','result.json','imports','downloads','unexpected','next']) fs.rmSync(local(f),{force:true})
      manager.spawnChild = (exe,args,opts)=>{
        assert.ok(args.includes('--no-open') && args.includes('127.0.0.1'))
        const keep = /^(SystemRoot|WINDIR|PATH|PATHEXT|COMSPEC|ProgramFiles(?:\(x86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ELECTRON_RUN_AS_NODE|DSH_(?:HOME|AGENTS_HOME|MAIN_HOME|INSTALL_ANCHOR|WORKSPACE_ID|WORKSPACES_(?:MODE|ISOLATION|CONTROL_SCOPE|SPACE_ID|MAIN_HOME)))$/i
        const env = Object.fromEntries(Object.entries(opts.env).filter(([k])=>keep.test(k)))
        assert.equal(opts.cwd,cwd); assert.equal(env.DSH_HOME,resolveSpaceHome(mainHome,id))
        assert.equal(env.DSH_AGENTS_HOME,path.join(env.DSH_HOME,'.agents'))
        assert.equal(env.DSH_MAIN_HOME,mainHome); assert.equal(env.DSH_WORKSPACES_MAIN_HOME,mainHome)
        const child = spawn(exe,args,{...opts,env:{...homes,...env,TEMP:root,TMP:root,TMPDIR:root,
          DSH_TELEMETRY_DISABLED:'1',FIXTURE_PHASE:phase}})
        child.stderr.on('data',chunk=>errors.push(chunk))
        return child
      }
      const probe = async version=>{
        fs.rmSync(local('result.json'),{force:true})
        fs.writeFileSync(local('probe'),'')
        for (let i=0;i<100 && !fs.existsSync(local('result.json'));i++) await wait(75)
        assert.ok(fs.existsSync(local('result.json')),`${id} ${phase}: no Agent probe reply`)
        const actual = JSON.parse(fs.readFileSync(local('result.json'),'utf8'))
        assert.deepEqual(actual,{offline:true,online:true,registered:!!version,visible:!!version,
          text:version ? `HOST-JS-819:${id}:${version}` : null},`${id} ${phase}: live Agent`)
      }
      try {
        const post = await page(await manager.start(id,{safeMode:phase==='safe'}))
        const change = async (action,params={name})=>{
          const data = await post(action,{...params,confirmed:true})
          assert.equal(data.needsReload,false,action+' should be hot')
          assert.ok(Array.isArray(data.items))
          return data.items
        }
        const check = async (version,enabled=true)=>{
          const {items} = await post('list')
          assert.equal(items.length,version ? 1 : 0,`${id} ${phase}: inventory`)
          if (version) {
            assert.equal(items[0].name,name); assert.equal(items[0].version,version)
            assert.equal(items[0].enabled,enabled); assert.equal(items[0].state,enabled?'loaded':'disabled')
          }
          await probe(enabled && version)
          assert.deepEqual(registry.get(id).allowedGroups,groups[id],'JS changed the tool gate')
          return items[0]
        }
        if (phase==='install') {
          await check(null)
          const search = await post('search',{source,query:'demo',page:1})
          assert.equal(search.items.length,1); assert.equal(search.more,false)
          const item = search.items[0]
          assert.equal(item.name,name); assert.equal(item.source,source); assert.equal(item.path,file)
          const {preview,token} = await post('preview',{source:item.source,path:item.path,name:item.name,version:item.version})
          assert.equal(preview.name,name); assert.equal(preview.version,first); assert.ok(token)
          await post('install',{token},403)
          await post('install',{token,confirmed:true},403,'cross-site')
          await post('install',{confirmed:true},400)
          await check(null)
          assert.ok(!fs.existsSync(local('imports')),'preview or rejected mutation executed JS')
          assert.ok(!fs.existsSync(local('downloads')),'preview or rejected mutation fetched JS')
          // Move HEAD between preview and confirmation. Only the reviewed bytes may run.
          fs.writeFileSync(local('next'),'')
          await change('install',{token})
          await post('install',{token,confirmed:true},400)
          await check(first)
          const {items} = await post('updates')
          assert.equal(items[0]?.latest,second); assert.equal(items[0]?.updateAvailable,true)
          const update = await post('preview',{name,update:true})
          assert.equal(update.preview.version,second); assert.ok(update.token)
          await check(first)
          assert.ok(!fs.readFileSync(local('imports'),'utf8').includes(second),'preview activated the update')
          await change('update',{token:update.token})
          await post('disable',{name},403)
          assert.equal((await check(second)).previous,first)
          await change('disable'); await check(second,false)
          await change('enable'); await check(second)
          const downloads = fs.readFileSync(local('downloads'),'utf8')
          for (const version of [first,second]) assert.ok(downloads.includes(version),'fixture bytes not requested')
        } else if (phase==='safe') {
          await post('remove',{confirmed:true,name},400)
          const {items} = await post('list')
          assert.equal(items[0]?.name,name); assert.equal(items[0]?.state,'disabled')
          assert.ok(!fs.existsSync(local('imports')),'safe mode imported JS')
        } else if (phase==='cold') {
          assert.equal((await check(second)).previous,first)
          await change('rollback'); await check(first)
          await change('remove'); await check(null)
        } else {
          await check(null)
          assert.ok(!fs.existsSync(local('imports')),'unexpected private JS import')
        }
        verifyMain()
        t.diagnostic(`${id} ${phase}: OK`)
      } finally {
        await manager.stopAll()
        if (errors.length) t.diagnostic(mask(Buffer.concat(errors).toString('utf8')))
        assert.ok(!manager.instances.get(id)?.proc,'temporary host did not exit')
        assert.ok(!fs.existsSync(local('unexpected')),`${id} ${phase}: unexpected source request`)
      }
    }
    for (const id of ['ws-normal','ws-isolated']) {
      await boot(id,'install')
      if (id==='ws-normal') { await boot('ws-sibling','sibling'); await boot(id,'safe') }
      await boot(id,'cold')
      await boot(id,'clean')
    }
  })
