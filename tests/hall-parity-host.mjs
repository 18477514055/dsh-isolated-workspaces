// Opt-in native Web Host regression. The flag is shared with hall-config-host;
// no browser, desktop interaction, model request or tool execution is needed.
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

const presets = ['standard', 'ptc', 'minimal']
const legacyGroups = ['builtin:filesystem', 'builtin:shell', 'builtin:skills', 'builtin:subagent', 'plugin:dsh-ledger-memory']
const web = ['web_search', 'web_fetch']
const cases = [
  { id:'legacy', enabled:true },
  { id:'off', enabled:false },
  { id:'denied', enabled:true, deny:true },
  { id:'named', enabled:true, allowWeb:true },
  { id:'not-ready', enabled:true, allowWeb:true, searchOffline:true },
]

// Runs inside a fixture-only plugin. The HTTP assertions below never import the
// gate implementation; this reference measurement uses the official registries.
async function inventory(ctx, presets) {
  const result = {}
  const cwd = process.cwd(), agents = []
  for (const preset of presets) {
    const { sessionId } = await ctx.sessionController.create({ cwd, agentPreset:preset })
    const agent = ctx.agents.get(sessionId)
    if (!agent) throw Error('Missing new agent')
    agents.push({preset,sessionId,agent})
  }
  // Native agents receive additional tool registrations asynchronously. Wait
  // for a stable snapshot across all three, not just the first create reply.
  let last, steady = 0
  for (let i=0; i<60 && steady<5; i++) {
    await new Promise(resolve=>setTimeout(resolve,100))
    const now = JSON.stringify(agents.map(({agent})=>[...ctx.tools.names(agent).known].sort()))
    steady = now === last ? steady + 1 : 0
    last = now
  }
  if (steady<5) throw Error('Tool registration did not settle')
  for (const {preset,sessionId,agent} of agents) {
    const lookup = { scope:agent, cwd }
    const rows = await ctx.skills.list(lookup)
    const summary = rows.find(s => s.name === 'computer-use')
    const skill = await ctx.skills.get('computer-use', lookup)
    const { known, restrictable } = ctx.tools.names(agent)
    result[preset] = {
      sessionId, known:[...known].sort(), own:[...known].filter(n=>!restrictable.has(n)).sort(),
      visible:[...ctx.tools.visible(agent).keys()].sort(), declared:ctx.tools.getAll(agent).map(t=>t.name).sort(),
      listed:summary ? [summary.provider,summary.source] : null,
      loaded:skill ? [skill.provider,skill.source,skill.name,!!skill.content?.trim()] : null,
      guide:rows.some(s=>s.name==='dsh-workspace-guide'),
    }
  }
  return result
}

function fixture(mainHome) {
  const desktop = path.join(mainHome,'profiles','desktop'), plugin = 'dsh-test-parity-inventory'
  const dir = path.join(desktop,'node_modules',plugin), terminal = '@deepseek-ai/dsh-experimental-terminal-bundle'
  fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(path.join(desktop,'package.json'),JSON.stringify({name:'fixture',dependencies:{[plugin]:'1.0.0'},
    dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',terminal,plugin]}}}))
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:plugin,version:'1.0.0',type:'module',main:'index.js',
    dsh:{bundle:{patch:'./cordis.patch.yml'}}}))
  fs.writeFileSync(path.join(dir,'cordis.patch.yml'),`- insert:\n    - id: ${plugin}\n      name: ${plugin}\n`)
  fs.writeFileSync(path.join(dir,'index.js'),[
    "import fs from 'node:fs'", inventory.toString(),
    "export const inject=['tools','sessionController','agents','skills','web']",
    'export function apply(ctx) {',
    "  const offline = () => { throw Error('Web calls are not part of this fixture') }",
    "  const stub = {id:'fixture',title:'Fixture',description:'Local only',available:()=>true}",
    "  ctx.web.registerSearchProvider({...stub,ready:async()=>process.env.DSH_WORKSPACE_ID!=='ws-not-ready',search:offline})",
    "  ctx.web.registerFetchProvider({...stub,ready:async()=>true,fetch:offline})",
    '  const timer=setTimeout(async()=>{',
    '    let data',
    `    try { data=await inventory(ctx,${JSON.stringify(presets)}) } catch(e) { data={error:e.message.slice(0,200)} }`,
    "    fs.writeFileSync('inventory.tmp',JSON.stringify(data))",
    "    fs.renameSync('inventory.tmp','inventory.json')",
    '  },1500)',
    '  return ()=>clearTimeout(timer)',
    '}',
    'export default {inject,apply}',
  ].join('\n'))
  return [terminal,plugin]
}

async function inspector({origin,launchUrl}) {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(new URL(launchUrl).origin,origin)
  const login = await fetch(launchUrl,{headers:{connection:'close'},redirect:'manual',signal:AbortSignal.timeout(5000)})
  assert.equal(login.status,303)
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  return async sessionId => {
    const r = await fetch(origin+'/dsh-isolated-workspaces/hall/capabilities',{
      method:'POST',headers:{cookie,origin,connection:'close','content-type':'application/json'},redirect:'error',
      body:JSON.stringify({action:'inspect',sessionId}),signal:AbortSignal.timeout(10000),
    })
    assert.equal(r.status,200,'capabilities endpoint')
    return r.json()
  }
}

const mask = text => String(text).replace(/(?:token=|Bearer |cookie[:= ]+)\S+/gi,'[masked]')
test('temporary Web Host: legacy groups, provider off, explicit skill denial, named web tools',
  {skip:!process.env.DSH_TEST_CONFIG_BROWSER}, async t=>{
    const install = resolveDshInstall()
    assert.ok(install.executablePath && install.installAnchor && install.dshBinPath)
    const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'ws-parity-host-'))
    const mainHome = path.join(root,'home')
    const homes = {USERPROFILE:root,HOME:root,LOCALAPPDATA:root,APPDATA:root,DSH_HOME:mainHome,DSH_AGENTS_HOME:path.join(root,'.agents')}
    // Isolate the profile generator's locale/skill fallbacks as well as the child.
    const saved = Object.fromEntries(Object.keys(homes).map(k=>[k,process.env[k]]))
    Object.assign(process.env,homes)
    t.after(()=>{
      for (const [key,val] of Object.entries(saved)) {
        if (val === undefined) delete process.env[key]
        else process.env[key] = val
      }
      safeRemoveDir(root)
    })
    assert.equal(path.resolve(os.homedir()),root)
    const plugins = fixture(mainHome), registry = new WorkspaceRegistry({mainHome})
    const manager = new SpaceHostManager({registry,...install,bootTimeoutMs:45000,keepAliveMs:0})
    const spawn = manager.spawnChild.bind(manager)
    let errors
    manager.spawnChild = (exe,args,opts) => {
      assert.ok(args.includes('--no-open') && args.includes('127.0.0.1'))
      const keep = /^(SystemRoot|WINDIR|PATH|PATHEXT|COMSPEC|ProgramFiles(?:\(x86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ELECTRON_RUN_AS_NODE|DSH_(?:HOME|AGENTS_HOME|MAIN_HOME|INSTALL_ANCHOR|WORKSPACE_ID|WORKSPACES_(?:MODE|ISOLATION|CONTROL_SCOPE|SPACE_ID|MAIN_HOME)))$/i
      const env = Object.fromEntries(Object.entries(opts.env).filter(([k])=>keep.test(k)))
      for (const p of [opts.cwd,env.DSH_HOME,env.DSH_AGENTS_HOME,env.DSH_MAIN_HOME]) assert.ok(p.startsWith(root+path.sep))
      const child = spawn(exe,args,{...opts,env:{...homes,...env,TEMP:root,TMP:root,TMPDIR:root,DSH_TELEMETRY_DISABLED:'1',
        DSH_WEB_SEARCH_PROVIDER:'fixture',DSH_WEB_FETCH_PROVIDER:'fixture'}})
      child.stderr.on('data',chunk=>errors.push(chunk))
      return child
    }
    for (const c of cases) await t.test(c.id, async sub=>{
      errors = []
      const id = 'ws-'+c.id, primaryDir = path.join(root,'project-'+c.id), out = path.join(primaryDir,'inventory.json')
      const profile = path.join(mainHome,'workspaces',id,'profiles','web')
      fs.mkdirSync(primaryDir); fs.mkdirSync(path.join(primaryDir,'.git'))
      registry.create({id,primaryDir,name:c.id,plugins,ledger:{autoInit:false},
        allowedGroups:[...legacyGroups,...(c.allowWeb ? web.map(n=>'tool:'+n) : [])],
        allowedSkills:c.deny ? ['deny:computer-use'] : []})
      fs.mkdirSync(profile,{recursive:true})
      fs.writeFileSync(path.join(profile,'cordis.patch.yml'),`- id: ui-cua\n  config: { enabled: ${c.enabled}, blockSystemInput: true }\n`)
      try {
        const host = await manager.start(id)
        for (let i=0; i<150 && !fs.existsSync(out); i++) await wait(100)
        assert.ok(fs.existsSync(out),'fixture inventory did not finish')
        const data = JSON.parse(fs.readFileSync(out,'utf8'))
        assert.ok(!data.error,mask(data.error))
        const inspect = await inspector(host)
        const views = await Promise.all(presets.map(p=>inspect(data[p].sessionId)))
        for (const p of presets) {
          const a=data[p], v=views[presets.indexOf(p)]
          const interest = n=>/^(cua.*|web_search|web_fetch|skill|run_code|ask_user_question)$/.test(n)
          sub.diagnostic(JSON.stringify({p,skill:!!a.loaded,reader:v.computer.reader,visible:a.visible.filter(interest),declared:a.declared.filter(interest),entry:v.computer.entry}))
        }
        for (const [index,preset] of presets.entries()) {
          const a=data[preset], v=views[index], skill=c.enabled && !c.deny
          assert.equal(v.ok,true); assert.equal(v.scope,'agent'); assert.equal(v.preset,preset)
          assert.equal(v.sessionId,a.sessionId)
          assert.ok(v.sessions.some(s=>s.id===a.sessionId && s.preset===preset))
          assert.deepEqual(v.counts,{known:a.known.length,visible:a.visible.length,declared:a.declared.length})
          assert.deepEqual(v.rows.map(s=>s.name).sort(), [...new Set([...a.known,...a.visible,...a.declared])].sort())
          for (const key of ['own','visible','declared']) assert.deepEqual(v.rows.filter(s=>s[key]).map(s=>s.name).sort(),a[key],preset+' '+key)
          assert.deepEqual(a.listed,skill ? ['dsh-cua','runtime'] : null)
          assert.deepEqual(a.loaded,skill ? ['dsh-cua','runtime','computer-use',true] : null)
          assert.equal(v.computer.skill,skill); assert.equal(v.computer.disabled,!!c.deny)
          const cua = preset==='ptc' ? 'cua' : 'cua_run_code'
          assert.equal(a.visible.includes(cua),c.enabled); assert.equal(a.own.includes(cua),c.enabled)
          assert.equal(a.visible.includes('skill'),preset!=='minimal')
          assert.equal(v.computer.reader,a.visible.includes('skill'))
          assert.equal(a.guide,preset!=='minimal')
          assert.ok(!a.visible.includes('ask_user_question'),'named web must not unlock builtin:core')
          for (const n of web) {
            const registered = preset!=='minimal', ready = n!=='web_search' || !c.searchOffline
            assert.equal(a.known.includes(n),registered,n+' known')
            assert.equal(a.visible.includes(n),!!c.allowWeb && registered && ready,n+' visible')
            if (registered) {
              assert.equal(v.additions.includes(n),!c.allowWeb,n+' addition')
              assert.equal(v.rows.find(r=>r.name===n)?.reason,!c.allowWeb ? 'space' : ready ? undefined : 'other',n+' reason')
            }
          }
          if (preset==='ptc') assert.deepEqual(a.declared,['run_code'])
          assert.equal(v.computer.entry,c.enabled ? (preset==='ptc'?'ptc':cua) : null,preset+' computer entry')
        }
      } finally {
        await manager.stopAll()
        if (errors.length) sub.diagnostic(mask(Buffer.concat(errors).toString('utf8')))
        assert.ok(!manager.instances.get(id)?.proc,'temporary host did not exit')
      }
    })
  })
