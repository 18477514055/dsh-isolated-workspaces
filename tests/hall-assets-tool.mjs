import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { installLocalToolsLoader, resolveLocalToolsDir, syncSpaceLocalToolsCopies } from '../lib/local-tools-loader.js'
import { installPrivateLoader, privateTool } from '../lib/private-tool.js'

const name = 'spacejs_hello'
const code = `import { basename } from 'node:path'
export default {description:'example-private-description',parameters:{type:'object',properties:{}},
  async execute(args,env){ return 'Hello '+basename(env.spaceId) }}`
const install = (env, source = code, id = name) => privateTool(env, {action:'install', name:id, code:source})
const remove = env => privateTool(env, {action:'remove',name})
const list = async env => (await privateTool(env,{action:'list'})).items

function fixture(t, spaceId='demo', parent) {
  const mainHome = parent || fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws-private-js-'))
  const spaceHome = path.join(mainHome, 'workspaces', spaceId)
  fs.mkdirSync(spaceHome,{recursive:true})
  const rec = {id:spaceId, allowedGroups:[], allowedLocalTools:[]}
  const tools = new Map(), deny = new Set()
  const svc = {
    names: () => ({known:new Set(tools.keys())}), registered: name => tools.get(name),
    register(spec){assert.ok(!tools.has(spec.name));tools.set(spec.name,spec);return ()=>tools.delete(spec.name)},
  }
  const env = { policy:{spaceId,spaceHome,mainHome,getSpaceRecord:()=>rec},ctx:{tools:svc},toolGate:{computeDenySet:()=>deny} }
  const dir = path.join(spaceHome,'private-tools'), file = path.join(dir,`${name}.mjs`)
  const restart = async () => {
    env.privateLoader?.dispose()
    env.privateLoader = installPrivateLoader(env)
    await Promise.all([env.privateLoader.sync(),env.privateLoader.sync()])
  }
  t.after(()=>{env.privateLoader?.dispose();env.localToolsLoader?.dispose();if(!parent)safeRemoveDir(mainHome)})
  env.privateLoader = installPrivateLoader(env)
  return {env,tools,rec,deny,restart,file,dir,mainHome,spaceHome}
}

test('ordinary and isolated libraries coexist; install, gated calls, cold restart and withdrawal',async t=>{
  for(const isolated of [false,true]) {
    const f = fixture(t), {env,mainHome,spaceHome,rec,tools,deny,restart} = f
    const globalDir = resolveLocalToolsDir(mainHome)
    fs.mkdirSync(globalDir,{recursive:true});fs.writeFileSync(path.join(globalDir,'another.mjs'),`export function execute(){return 'existing'}`)
    rec.allowedLocalTools=['another'];rec.isolationMode=isolated?'isolated':'normal'
    if(isolated)syncSpaceLocalToolsCopies({mainHome,spaceHome,allowedLocalTools:rec.allowedLocalTools})
    env.localToolsLoader = installLocalToolsLoader({ctx:env.ctx,mainHome,getEnabledNames:()=>rec.allowedLocalTools,
      toolsDir:isolated?path.join(spaceHome,'local-tools'):null})
    await env.localToolsLoader.sync()
    const result = await install(env)
    assert.equal(result.items[0].state,'loaded');assert.equal(result.needsReload,false)
    assert.ok(!JSON.stringify(result).includes(mainHome));assert.doesNotMatch(JSON.stringify(result),/example-private-description|execute/)
    assert.equal((await tools.get(name).execute({})).text,'Hello demo')
    deny.add(name);assert.equal((await tools.get(name).execute({})).ok,false);deny.clear()
    assert.deepEqual(rec.allowedGroups,[]);assert.deepEqual(rec.allowedLocalTools,['another'])
    assert.deepEqual(fs.readdirSync(globalDir),['another.mjs'])
    if(isolated)assert.ok(!fs.existsSync(path.join(spaceHome,'local-tools',`${name}.mjs`)))
    const first = tools.get(name);await restart();assert.equal((await first.execute()).ok,false)
    const second = tools.get(name);assert.equal((await second.execute()).text,'Hello demo')
    assert.deepEqual((await remove(env)).items,[]);assert.equal((await second.execute()).ok,false)
    await restart();assert.ok(!tools.has(name));assert.equal((await tools.get('another').execute()).text,'existing')
  }
})

test('cold start rejects another space’s source and safe mode never registers a tool',async t=>{
  const a=fixture(t), b=fixture(t,'other',a.mainHome)
  await install(a.env);assert.deepEqual(await list(b.env),[])
  fs.mkdirSync(b.dir);fs.copyFileSync(a.file,b.file);await b.restart()
  assert.equal(b.tools.size,0);assert.equal((await list(b.env))[0].removable,false)
  await assert.rejects(remove(b.env));assert.ok(fs.existsSync(b.file))
  a.env.policy.safeMode=true;await a.restart();assert.equal(a.tools.size,0)
  assert.equal((await list(a.env))[0].state,'disabled');await assert.rejects(remove(a.env))
  a.env.policy.safeMode=false;await a.restart();assert.equal(a.tools.size,1)
})

test('cold start is independent from a disconnected library; missing gate or profile blocks calls', async t=>{
  const {env,mainHome,tools,restart,rec}=fixture(t)
  await install(env)
  const lib=resolveLocalToolsDir(mainHome)
  fs.mkdirSync(path.dirname(lib),{recursive:true});fs.symlinkSync(path.join(mainHome,'offline'),lib,'junction')
  await restart();assert.equal((await tools.get(name).execute()).ok,true)
  const check = env.toolGate.computeDenySet
  env.toolGate.computeDenySet=undefined;assert.equal((await tools.get(name).execute()).ok,false)
  env.toolGate.computeDenySet=check;rec.archived=true;assert.equal((await tools.get(name).execute()).ok,false)
  await env.privateLoader.sync();assert.equal(tools.size,0)
})

test('refuse unknown files, duplicate installs, registry conflicts and disabled global names',async t=>{
  const {env,tools,dir,file,mainHome}=fixture(t)
  for(const id of ['hello','spacejs_','spacejs_1','spacejs_../a','spacejs_'+'a'.repeat(57)])await assert.rejects(install(env,code,id))
  tools.set(name,{name});await assert.rejects(install(env));tools.delete(name)
  const globalDir = resolveLocalToolsDir(mainHome);fs.mkdirSync(globalDir,{recursive:true})
  const other = path.join(globalDir,`${name}.mjs`);fs.writeFileSync(other,code)
  await assert.rejects(install(env));assert.equal(fs.readFileSync(other,'utf8'),code);fs.unlinkSync(other)
  await install(env);await assert.rejects(privateTool(env,{action:'install',name,replace:true,code}))
  await remove(env);fs.writeFileSync(file,code);await env.privateLoader.sync()
  await assert.rejects(remove(env));await assert.rejects(install(env));assert.equal(tools.size,0)
  assert.equal(fs.readFileSync(file,'utf8'),code);assert.deepEqual(fs.readdirSync(dir),[`${name}.mjs`])
})

test('failed validation, registration and rejected relative imports roll back without source diagnostics',async t=>{
  const {env,tools,file}=fixture(t)
  for(const raw of ['export default {', 'export default {}', `export const name='other';export function execute(){}`,
    `throw Error('private-details');export function execute(){}`, `import './helper.js';export function execute(){}`]) {
    await assert.rejects(install(env,raw),err=>!String(err).includes('private-details') && !String(err).includes('data:'))
    assert.ok(!fs.existsSync(file));assert.equal(tools.size,0);assert.deepEqual(env.privateLoader.getErrors(),{})
  }
  env.ctx.tools.register=()=>{throw Error('private-details')}
  await assert.rejects(install(env),err=>!String(err).includes('private-details'));assert.ok(!fs.existsSync(file))
  env.ctx.tools.register=()=>()=>{}
  await assert.rejects(install(env));assert.ok(!fs.existsSync(file));assert.deepEqual(env.privateLoader.getLoadedNames(),[])
})

test('junction, hard link, edits and stale tool handles cannot redirect loading or removal',async t=>{
  const {env,tools,dir,file,mainHome}=fixture(t)
  const outside=path.join(mainHome,'outside');fs.mkdirSync(outside);fs.symlinkSync(outside,dir,'junction')
  await assert.rejects(install(env));assert.deepEqual(fs.readdirSync(outside),[]);fs.unlinkSync(dir)
  await install(env);const loaded=tools.get(name), linked=path.join(outside,'copy')
  fs.linkSync(file,linked);await assert.rejects(remove(env));assert.equal((await loaded.execute()).ok,false)
  fs.unlinkSync(linked);fs.appendFileSync(file,'\n// externally edited')
  await env.privateLoader.sync();assert.equal(tools.size,0);await assert.rejects(remove(env))
  assert.ok(fs.existsSync(file));assert.equal((await list(env))[0].state,'error')
})

test('queued sync does not execute module initialization twice; removal cannot race a late import', async t=>{
  const {env,tools,dir,spaceHome}=fixture(t)
  const counter = path.join(spaceHome,'calls')
  const source = `import fs from 'node:fs';fs.appendFileSync(${JSON.stringify(counter)},'1');await new Promise(r=>setImmediate(r));${code}`
  const [one,,two] = await Promise.all([install(env,source),env.privateLoader.sync(),remove(env)])
  assert.equal(one.items[0].state,'loaded');assert.deepEqual(two.items,[])
  assert.equal(tools.size,0);assert.deepEqual(fs.readdirSync(dir),[])
  assert.equal(fs.readFileSync(counter,'utf8'),'1')
})
