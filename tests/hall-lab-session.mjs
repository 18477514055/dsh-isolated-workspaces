// Disposable profile + in-memory native service doubles. No desktop, network,
// model service, account, production profile or persisted session is required.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { installLabSession, runLabSession } from '../lib/lab-session.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const name = 'dsh-lab-session-bridge'
const id = 'lab-1234567890abcdef'
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'lab-session-'))
  t.after(() => safeRemoveDir(root))
  const dir = path.join(root,id), home = path.join(dir,'work/home'), cwd = path.join(dir,'work/project')
  const profile = path.join(home,'profiles/desktop'), file = path.join(profile,'package.json')
  const pkg = path.join(profile,'node_modules',name)
  fs.mkdirSync(profile,{recursive:true}); fs.mkdirSync(cwd,{recursive:true})
  fs.writeFileSync(file, JSON.stringify({private:true, dependencies:{}, dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}))
  return {root,dir,home,cwd,file,pkg}
}

test('session bridge only installs in a fresh physical lab; no replacement or linked manifest', async t => {
  const {root,dir,file,pkg} = fixture(t)
  const copy = path.join(root,'other')
  fs.linkSync(file,copy)
  await assert.rejects(installLabSession({dir}), /LAB_SESSION_INSTALL_FAILED/)
  assert.equal(fs.existsSync(pkg),false)
  fs.unlinkSync(copy)
  const modules = path.dirname(pkg)
  fs.mkdirSync(copy); fs.symlinkSync(copy,modules,process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(installLabSession({dir}), /LAB_SESSION_INSTALL_FAILED/)
  assert.deepEqual(fs.readdirSync(copy),[])
  safeRemoveDir(modules)
  await installLabSession({dir})
  const manifest = JSON.parse(fs.readFileSync(file,'utf8'))
  assert.deepEqual(manifest.dependencies, {[name]:'1.0.0'})
  assert.deepEqual(manifest.dsh.profile.bundles, ['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',name])
  await assert.rejects(installLabSession({dir}), /LAB_SESSION_INSTALL_FAILED/)
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),manifest)
})

test('generated native plugin: project binding, authenticated local POST, event projection, no implicit prompt', async t => {
  const {dir,home,cwd,pkg} = fixture(t)
  await installLabSession({dir})
  const plugin = await import(pathToFileURL(path.join(pkg,'index.js')).href)
  const saved = ['DSH_LAB_CHILD','DSH_HOME','DSH_PROFILE','DSH_WORKSPACE_ID'].map(k => [k,process.env[k]])
  t.after(() => { for (const [k,v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v })
  const agents = new Map(), sent = [], selected = [], aborted = []
  let route, onEvent, state = {busy:false,cursor:3}, actual = cwd
  const ctx = {
    webServer:{register(r) { route = r; return () => { route = undefined } }},
    agents, get:k => k === 'workingDirectory' ? {get:() => actual} : undefined,
    on(k,fn) { assert.equal(k,'session/event'); onEvent = fn; return () => {onEvent = undefined} },
    sessionController:{
      async create(opts) {
        assert.deepEqual(opts,{cwd})
        const sessionId = `session-${randomUUID()}`
        agents.set(sessionId,{session:{id:sessionId,header:{cwd}},model:{select:m => selected.push(m),current:() => selected.at(-1)}})
        return {sessionId}
      },
      async state() { return {state,output:{records:['private-fixture']}} },
      async prompt(p) { sent.push(p); return {accepted:true} },
      async cancel(p) { aborted.push(p); return {accepted:true} }
    }
  }
  Object.assign(process.env, {DSH_HOME:home,DSH_PROFILE:'desktop',DSH_LAB_CHILD:'0'})
  delete process.env.DSH_WORKSPACE_ID
  assert.equal(plugin.apply(ctx),undefined)
  process.env.DSH_LAB_CHILD = '1'
  const dispose = plugin.apply(ctx)
  assert.equal(route.auth,'required')
  assert.equal(route.path,`/${name}/session`)
  async function request(url,body,headers={}) {
    const req = Object.assign(Readable.from([JSON.stringify(body)]),{
      method:'POST',url,socket:{remoteAddress:'127.0.0.1',localPort:12345},
      headers:{host:'127.0.0.1:12345',origin:'http://127.0.0.1:12345','sec-fetch-site':'same-origin','content-type':'application/json',...headers}
    })
    let status,result
    await route.handler(req,{writeHead(n){status=n},end(text){result=JSON.parse(text)}})
    assert.equal(status,headers.origin ? 403 : 200)
    return result
  }
  const host = {request}
  const run = (sessionAction,more={}) => runLabSession({host,args:{action:'session',id,sessionAction,...more}})
  assert.equal((await request(route.path,{sessionAction:'create'},{origin:'http://localhost:1'})).ok,false)
  assert.equal((await request(route.path,{sessionAction:'create',permissionPreset:'other'})).ok,false)
  assert.equal(agents.size,0)
  const created = await run('create')
  assert.equal(created.ok,true)
  const {sessionId} = created.session
  assert.deepEqual(created.session,{sessionId,status:'idle',seq:3,lastEvent:null})
  assert.equal(sent.length,0); assert.equal(selected.length,0)
  assert.equal((await run('create',{model:'fixture/a/b'})).ok,true)
  assert.deepEqual(selected,[{provider:'fixture',model:'a/b'}])
  const other = randomUUID()
  assert.equal((await request(route.path,{sessionAction:'abort',sessionId:other})).ok,false)
  assert.equal((await run('send',{sessionId:other,prompt:'test'})).ok,false)
  for (const extra of [{cwd},{model:'fixture/x'},{permissionPreset:'other'},{confirmed:true},{token:'private-fixture'}]) {
    assert.equal((await run('send',{sessionId,prompt:'test',...extra})).ok,false)
  }
  for (const prompt of ['', ' '.repeat(20), 'x'.repeat(16001), 'Authorization: private-fixture']) {
    assert.equal((await run('send',{sessionId,prompt})).ok,false)
  }
  actual = home
  assert.equal((await run('send',{sessionId,prompt:'test'})).ok,false)
  assert.deepEqual(sent,[]); assert.deepEqual(aborted,[])
  actual = cwd
  state = {busy:true,cursor:4}
  onEvent({id:sessionId},{type:'turn/start',data:'private-fixture'})
  onEvent({id:other},{type:'turn/end'})
  onEvent({id:sessionId},{type:'private-fixture'})
  assert.deepEqual((await run('send',{sessionId,prompt:'hello'})).session,{sessionId,status:'running',seq:4,lastEvent:'turn/start'})
  assert.equal(sent.length,1)
  assert.deepEqual(sent[0],{sessionId,requestId:sent[0].requestId,content:[{type:'text',text:'hello'}],mode:'queue'})
  state = {pendingInput:[{detail:'private-fixture'}],error:'private-fixture'}
  assert.deepEqual((await run('status',{sessionId})).session,{sessionId,status:'input-required',seq:null,lastEvent:'turn/start'})
  assert.equal((await run('abort',{sessionId})).ok,true)
  assert.deepEqual(aborted,[{sessionId}])
  dispose(); assert.equal(route,undefined); assert.equal(onEvent,undefined)
  const again = plugin.apply(ctx)
  assert.equal((await run('status',{sessionId})).code,'LAB_SESSION_SCOPE')
  again()
})

test('host boundary never returns untrusted text, forged IDs, errors or another boot’s session', async () => {
  const sessionId = randomUUID(), session = {sessionId,status:'idle',seq:null,lastEvent:null}
  let calls = 0
  const host = {async request(url,body) {
    calls++
    assert.deepEqual(body,{sessionAction:'create'})
    return {ok:true,session:{...session,reply:'private-fixture'},context:'private-fixture'}
  }}
  const args = {action:'session',id,sessionAction:'create'}
  assert.deepEqual(await runLabSession({host,args}),{ok:true,session})
  const status = {...args,sessionAction:'status',sessionId}
  assert.equal((await runLabSession({host:{...host},args:status})).code,'LAB_SESSION_SCOPE')
  assert.equal(calls,1)
  for (const request of [
    async () => { throw Error('private-fixture') },
    async () => ({ok:false,code:'private-fixture',error:'private-fixture'}),
    async () => ({ok:true,session:{...session,sessionId:randomUUID()}}),
    async () => ({ok:true,session:{...session,lastEvent:'private-fixture'}}),
    async () => ({ok:true,session:{...session,status:'private-fixture'}}),
    async () => ({ok:true,session:{...session,seq:{private:'private-fixture'}}})
  ]) {
    host.request = request
    const result = await runLabSession({host,args:status})
    assert.equal(result.ok,false); assert.doesNotMatch(JSON.stringify(result), /private-fixture/)
  }
})
