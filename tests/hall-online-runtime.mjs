// Real npm CLI + disposable native Web Hosts, never a real profile, model or
// approval channel. Only registry metadata and tarballs are fixture responses.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { resolveDshInstall, resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'

const id = 'ws-online-runtime', observer = 'dsh-test-runtime-observer'
const addon = 'dsh-fixture-online-addon', server = '@fixture/runtime-mcp', lib = 'fixture-runtime-dep'
const connector = 'runtimeping', group = `mcp:${connector}`, version = '1.2.3'
const entries = [{kind:'plugin',name:addon,source:addon},{kind:'mcp',name:connector,source:server}]

// Plain ustar files with no links or lifecycle tooling. npm unpacks each root
// separately and must resolve its own version of the helper from that tree.
function archive(files) {
  const chunks = []
  const oct = (n,len)=>n.toString(8).padStart(len-1,'0')+'\0'
  for (const [file,content] of Object.entries(files)) {
    const header = Buffer.alloc(512), bytes = Buffer.from(content)
    header.write('package/'+file)
    header.write(oct(0o644,8)+oct(0,8)+oct(0,8)+oct(bytes.length,12)+oct(0,12),100)
    header.write('        0',148); header.write('ustar\0'+'00',257)
    header.write(oct(header.reduce((a,b)=>a+b,0),7)+' ',148)
    chunks.push(header,bytes,Buffer.alloc((512-bytes.length%512)%512))
  }
  return gzipSync(Buffer.concat([...chunks,Buffer.alloc(1024)]))
}

// Serialized into the MCP package. A ping response needs both the installed
// helper module and the argument that was passed to the selected npm bin.
async function peer() {
  const {createInterface} = await import('node:readline')
  for await (const line of createInterface({input:process.stdin})) {
    const {method,id,params} = JSON.parse(line)
    if (id==null) continue
    let result = {}
    if (method==='initialize') result = {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'runtimeping',version:'1.0.0'}}
    if (method==='tools/list') result = {tools:[{name:'ping',description:'Local fixture ping',inputSchema:{type:'object',properties:{}}}]}
    if (method==='tools/call' && params.name==='ping') result = {content:[{type:'text',text:marker(process.argv[2])}]}
    console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
  }
}

function registryFixtures() {
  const data = {}, registry = 'https://registry.npmjs.org'
  function add(pkg,files) {
    const {name,version} = pkg, url = registry+'/'+name.replace('/','%2f')
    const tarball = `${registry}/${name}/-/${name.split('/').at(-1)}-${version}.tgz`
    const manifest = {type:'module',main:'index.js',scripts:{postinstall:'exit 81'},...pkg}
    const tgz = archive({'package.json':JSON.stringify(manifest),...files})
    const integrity = 'sha512-'+createHash('sha512').update(tgz).digest('base64')
    const row = {...manifest,dist:{integrity,tarball}}
    const doc = data[url] ??= {name,'dist-tags':{latest:version},versions:{}}
    doc.versions[version] = row
    if (name!==lib) data[url+'/latest'] = row
    data[tarball] = tgz.toString('base64')
  }
  for (const v of ['1.0.0','2.0.0']) {
    add({name:lib,version:v},{'index.js':`export const marker = value => 'DEP-${v}:'+value\n`})
  }
  add({name:addon,version,dependencies:{[lib]:'1.0.0'},dsh:{bundle:{patch:'./cordis.patch.yml'}}},{
    'cordis.patch.yml':`- insert:\n    - id: ${addon}\n      name: ${addon}\n`,
    'index.js':`import fs from 'node:fs'
import {marker} from '${lib}'
export function apply(){fs.writeFileSync('plugin-applied',marker(process.env.DSH_WORKSPACE_ID))}
export default {apply}\n`,
  })
  add({name:server,version,dependencies:{[lib]:'2.0.0'},bin:{serve:'./index.js'}},{
    'index.js':`import {marker} from '${lib}'\nawait (${peer.toString()})()\n`,
  })
  return data
}

// Runs only in the temporary observer plugin. No tool registration or approval
// is faked: ask the native Agent whether this exact MCP tool can be called.
async function observe(ctx) {
  const cwd = process.cwd(), {sessionId} = await ctx.sessionController.create({cwd,agentPreset:'standard'})
  const agent = ctx.agents.get(sessionId), name = 'mcp__runtimeping__ping'
  const allowed = process.env.FIXTURE_PHASE==='allowed'
  const visible = ()=>ctx.tools.visible(agent).has(name)
  for (let n=0;n<(allowed?150:12) && !visible();n++) await new Promise(resolve=>setTimeout(resolve,100))
  const tool = ctx.tools.registered(name,agent)
  let ping = false
  if (allowed && tool && visible()) {
    const reply = await tool.execute({},{agent,cwd,sessionId,callId:'runtime-check',signal:AbortSignal.timeout(8000)})
    ping = reply?.ok!==false && JSON.stringify(reply).includes('DEP-2.0.0:fixture-arg-942')
  }
  return {visible:visible(),registered:!!tool,ping}
}

function apply(ctx) {
  const original = globalThis.fetch
  globalThis.fetch = async (input,opts)=>{
    const url = String(input?.url ?? input)
    if (process.env.FIXTURE_PHASE==='install' && opts?.method==='GET' && Object.hasOwn(data,url)) {
      const item = data[url]
      if (typeof item==='string') {
        fs.appendFileSync('downloads',url+'\n')
        return new Response(Buffer.from(item,'base64'))
      }
      return Response.json(item)
    }
    if (/^https:\/\/registry\./.test(url)) fs.writeFileSync('unexpected','1')
    throw Error('Fixture is offline')
  }
  const timer = setTimeout(async ()=>{
    let report
    try { report = await observe(ctx) } catch { report = {error:true} }
    fs.writeFileSync('observer.tmp',JSON.stringify(report))
    fs.renameSync('observer.tmp','observer.json')
  },1500)
  return ()=>{ clearTimeout(timer); globalThis.fetch = original }
}

function fixture(mainHome,data) {
  const desktop = path.join(mainHome,'profiles','desktop'), dir = path.join(desktop,'node_modules',observer)
  fs.mkdirSync(dir,{recursive:true})
  const file = path.join(desktop,'package.json')
  const manifest = JSON.stringify({name:'fixture',dependencies:{[observer]:'1.0.0'},
    dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',observer]}}})
  fs.writeFileSync(file,manifest)
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:observer,version:'1.0.0',type:'module',main:'index.js',
    dsh:{bundle:{patch:'./cordis.patch.yml'}}}))
  fs.writeFileSync(path.join(dir,'cordis.patch.yml'),`- insert:\n    - id: ${observer}\n      name: ${observer}\n`)
  fs.writeFileSync(path.join(dir,'index.js'),[
    "import fs from 'node:fs'",`const data=${JSON.stringify(data)}`,observe.toString(),
    "export const inject=['tools','sessionController','agents']",'export '+apply.toString(),'export default {inject,apply}',
  ].join('\n'))
  return ()=>{
    assert.equal(fs.readFileSync(file,'utf8'),manifest,'main profile was changed')
    assert.ok(!fs.existsSync(path.join(desktop,'cordis.patch.yml')))
    for (const pkg of [addon,server,lib]) assert.ok(!fs.lstatSync(path.join(desktop,'node_modules',pkg),{throwIfNoEntry:false}))
  }
}

const mask = text=>String(text).replace(/(?:token=|Bearer |cookie[:= ]+)\S+/gi,'[masked]')
async function page({origin,launchUrl}) {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(new URL(launchUrl).origin,origin)
  const login = await fetch(launchUrl,{redirect:'manual',headers:{connection:'close'},signal:AbortSignal.timeout(5000)})
  assert.equal(login.status,303)
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  return async (payload,route='online-assets')=>{
    const response = await fetch(`${origin}/dsh-isolated-workspaces/${route}`,{
      method:'POST',headers:{cookie,origin,connection:'close','content-type':'application/json','sec-fetch-site':'same-origin'},
      body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(45000),
    })
    const data = await response.json()
    assert.ok(response.ok && data.ok,`${route} ${payload.kind || ''} ${payload.action || ''}: ${mask(data.error)}`)
    if (route==='online-assets') assert.ok(!/fixture-arg-942|node_modules|127\.0\.0\.1/.test(JSON.stringify(data.items)),'receipt leaked runtime details')
    return data
  }
}

test('npm 在线扩展 / actual npm + Web Host: private plugin, gated MCP ping, removal and clean restart',
  {skip:!process.env.DSH_TEST_CONFIG_BROWSER},async t=>{
    const install = resolveDshInstall()
    assert.ok(install.executablePath && install.installAnchor && install.dshBinPath)
    const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws-npm-live-'))
    const mainHome = path.join(root,'home'), primaryDir = path.join(root,'project'), spaceHome = resolveSpaceHome(mainHome,id)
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
    fs.mkdirSync(primaryDir); fs.mkdirSync(path.join(primaryDir,'.git'))
    const data = registryFixtures(), verifyMain = fixture(mainHome,data)
    const registry = new WorkspaceRegistry({mainHome})
    registry.create({id,name:id,primaryDir,plugins:[observer],isolationMode:'normal',ledger:{autoInit:false}})
    const before = registry.get(id).allowedGroups, after = [...before,group]
    assert.ok(!before.includes(group) && !before.includes('mcp:*'))
    const manager = new SpaceHostManager({registry,...install,bootTimeoutMs:45000,keepAliveMs:0})
    const spawn = manager.spawnChild.bind(manager)
    const local = name=>path.join(primaryDir,name), link = path.join(spaceHome,'profiles','web','node_modules',addon)
    for (const phase of ['install','blocked','allowed','removed']) {
      const errors = []
      for (const f of ['observer.json','plugin-applied','downloads']) fs.rmSync(local(f),{force:true})
      manager.spawnChild = (exe,args,opts)=>{
        assert.ok(args.includes('--no-open') && args.includes('127.0.0.1'))
        const keep = /^(SystemRoot|WINDIR|PATH|PATHEXT|COMSPEC|ProgramFiles(?:\(x86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ELECTRON_RUN_AS_NODE|DSH_(?:HOME|AGENTS_HOME|MAIN_HOME|INSTALL_ANCHOR|WORKSPACE_ID|WORKSPACES_(?:MODE|ISOLATION|CONTROL_SCOPE|SPACE_ID|MAIN_HOME)))$/i
        const env = Object.fromEntries(Object.entries(opts.env).filter(([k])=>keep.test(k)))
        assert.equal(opts.cwd,primaryDir); assert.equal(env.DSH_HOME,spaceHome)
        assert.equal(env.DSH_AGENTS_HOME,path.join(spaceHome,'.agents'))
        assert.equal(env.DSH_MAIN_HOME,mainHome); assert.equal(env.DSH_WORKSPACES_MAIN_HOME,mainHome)
        const child = spawn(exe,args,{...opts,env:{...homes,...env,TEMP:root,TMP:root,TMPDIR:root,
          DSH_TELEMETRY_DISABLED:'1',FIXTURE_PHASE:phase}})
        child.stderr.on('data',chunk=>errors.push(chunk))
        return child
      }
      try {
        const post = await page(await manager.start(id))
        for (let n=0;n<300 && !fs.existsSync(local('observer.json'));n++) await wait(100)
        assert.ok(fs.existsSync(local('observer.json')),phase+' observer timed out')
        const report = JSON.parse(fs.readFileSync(local('observer.json'),'utf8'))
        const active = phase==='blocked' || phase==='allowed'
        assert.equal(fs.existsSync(local('plugin-applied')),active,phase+' plugin activation')
        if (active) assert.equal(fs.readFileSync(local('plugin-applied'),'utf8'),`DEP-1.0.0:${id}`)
        for (const {kind,name} of entries) {
          const {items} = await post({action:'list',kind})
          assert.equal(items.length,active?1:0,phase+' '+kind+' count')
          if (active) {
            assert.equal(items[0].name,name); assert.equal(items[0].version,version); assert.ok(items[0].enabled)
            if (kind==='plugin') assert.equal(items[0].state,'loaded')
            else assert.ok(['saved','loaded'].includes(items[0].state),phase+' MCP: '+items[0].state)
          }
        }
        if (phase==='install') {
          assert.deepEqual(report,{visible:false,registered:false,ping:false})
          const host = manager.instances.get(id).proc
          for (const {kind,name,source} of entries) {
            const {token,preview} = await post({action:'preview',kind,source,...(kind==='mcp'?{name,args:['fixture-arg-942']}:{})})
            assert.ok(token); assert.equal(preview.name,name); assert.equal(preview.version,version)
            assert.equal(preview.dependencies,1); assert.equal(preview.needsReload,true)
            if (kind==='mcp') assert.equal(preview.bin,'serve')
            else assert.ok(!fs.existsSync(local('plugin-applied')) && !fs.existsSync(local('downloads')),'preview ran or fetched plugin code')
            const result = await post({action:'install',kind,token,confirmed:true})
            assert.equal(result.needsReload,true); assert.ok(['saved','loaded'].includes(result.items[0]?.state))
          }
          // Native profile watchers may apply the confirmed add-on immediately.
          // Do not conflate that with automatically restarting the host.
          assert.ok(manager.instances.get(id).proc===host && host.exitCode===null,'unexpected host restart')
          if (fs.existsSync(local('plugin-applied'))) {
            assert.equal(fs.readFileSync(local('plugin-applied'),'utf8'),`DEP-1.0.0:${id}`)
            t.diagnostic('Native Host applied the confirmed plugin before cold restart')
          }
          assert.ok(fs.lstatSync(link).isSymbolicLink())
          const downloads = fs.readFileSync(local('downloads'),'utf8').trim().split('\n')
          assert.deepEqual(new Set(downloads),new Set(Object.keys(data).filter(url=>url.endsWith('.tgz'))))
          assert.deepEqual(registry.get(id).allowedGroups,before,'installation granted permissions')
        } else if (phase==='blocked') {
          assert.equal(report.visible,false,'MCP visible before item grant'); assert.equal(report.ping,false)
          assert.deepEqual(registry.get(id).allowedGroups,before)
          await post({expectedGroups:before,patch:{allowedGroups:after}},'space-settings')
          assert.deepEqual(registry.get(id).allowedGroups,after)
        } else if (phase==='allowed') {
          assert.deepEqual(report,{visible:true,registered:true,ping:true},'MCP dependency and argument did not reach the Agent')
          for (const {kind,name} of entries) {
            const result = await post({kind,name,action:'remove',confirmed:true})
            assert.equal(result.needsReload,true); assert.deepEqual(result.items,[])
          }
        } else {
          assert.deepEqual(report,{visible:false,registered:false,ping:false})
          assert.ok(!fs.lstatSync(link,{throwIfNoEntry:false}),'stale plugin junction')
          assert.deepEqual(registry.get(id).allowedGroups,after,'uninstall changed the saved gate')
        }
        verifyMain()
        t.diagnostic(`${phase}: plugin at boot=${active}, MCP visible=${report.visible}, registered=${report.registered}, ping=${report.ping}`)
      } finally {
        await manager.stopAll()
        if (errors.length) t.diagnostic(mask(Buffer.concat(errors).toString('utf8')))
        assert.ok(!manager.instances.get(id)?.proc,'temporary host did not exit')
        assert.ok(!fs.existsSync(local('unexpected')),phase+' unexpected registry request')
      }
    }
  })
