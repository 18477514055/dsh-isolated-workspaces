import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { installWorkspaceManagementTools } from '../lib/workspace-tools.js'
import { buildWorkspaceGuideSkillMarkdown } from '../lib/workspace-skill.js'

const examples = [
  { kind:'skill', name:'my-skill', content:'---\nname: my-skill\ndescription: A note\n---\n\nPrivate body' },
  { kind:'local_tool', name:'spacejs_hello', code:'export default {description:"Private body",async execute(){return "hello"}}' },
  { kind:'plugin', name:'dsh-demo', files:{'lib/index.js':'// Private body'} },
  { kind:'mcp', name:'demo', serverConfig:{command:'node',args:['Private body']} },
]

// Exercise the registered spec, not a duplicate dispatcher. Backend calls are recorded;
// this test never imports any supplied JS or starts a server or workspace Host.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dshws-dialog-'))
  const record = { id:'fixture', name:'Test space', allowedSkills:['my-skill'] }
  const specs = new Map(), approvals = [], calls = [], updates = []
  const policy = {
    mainHome:root, spaceHome:path.join(root,'workspaces',record.id), spaceId:record.id,
    getSpaceRecord:()=>record, updateSpaceRecord:patch=>{ updates.push(patch); return {record} },
  }
  const state = { decision:'allowed-once', role:false, available:true }
  const approval = { async request(req) {
    approvals.push(req)
    return typeof state.decision === 'function' ? state.decision(req) : state.decision
  } }
  const tools = { register(spec) { specs.set(spec.name,spec); return ()=>specs.delete(spec.name) } }
  const opts = {
    ctx:{ get:k=>k==='tools'?tools:k==='approval' && state.available?approval:null }, policy, config:{},
    getRoles:()=>({getRolePolicy:sid=>sid==='session' && state.role}),
    requestSpaceReload:()=>assert.fail('unexpected reload'),
    async privateAssets(input, context) {
      calls.push({input,context})
      const {kind,action} = input
      if (state.failKind === kind) throw Error('private fixture error')
      return {ok:true,items:[{name:`${kind}-example`,state:'saved',removable:true}],needsReload:action!=='list' && ['plugin','mcp'].includes(kind)}
    },
  }
  const installation = installWorkspaceManagementTools(opts)
  t.after(()=>{ installation.dispose(); safeRemoveDir(root) })
  const context = {agent:{session:{header:{id:'session'}}},callId:'tool-123',signal:new AbortController().signal}
  const spec = specs.get('workspace_extensions')
  return { state, opts, policy, root, spec, specs, approvals, calls, updates, context,
    run:(input,ctx=context)=>spec.execute(input,ctx) }
}

test('schema and generated guide agree on scope, examples and gate semantics', t=>{
  const {spec} = fixture(t)
  const {properties,required} = spec.parameters
  assert.deepEqual(required,['kind','action'])
  assert.deepEqual(properties.scope.enum,['space','main'])
  assert.deepEqual(properties.kind.enum,examples.map(x=>x.kind))
  assert.equal(properties.serverConfig.type,'object')
  assert.equal(properties.confirmed,undefined)
  const guide = buildWorkspaceGuideSkillMarkdown({id:'fixture'})
  for (const needle of ['scope:"space"','scope:"main"','spacejs_hello','needsReload','mcp:demo','原生一次性审批','门控']) assert.ok(guide.includes(needle),needle)
})

test('default scope never falls back to main, lists never ask, invalid scopes fail closed', async t=>{
  const {opts,run,approvals,calls,root} = fixture(t)
  const list = {kind:'skill',action:'list'}
  assert.equal(JSON.parse((await run(list,{})).data).scope,'space')
  assert.deepEqual(calls[0].input,{...list,scope:'space'})
  assert.deepEqual(JSON.parse((await run({...list,scope:'main'})).data).allowedSkills,['my-skill'])
  for (const extra of [{scope:null},{scope:''},{scope:'Main'},{scope:'main',kind:'mcp'},{deleteFromMain:true},{autoReload:true},{replace:true},{action:'edit'}]) {
    assert.equal((await run({...examples[0],action:'install',...extra})).ok,false)
  }
  delete opts.privateAssets
  assert.equal((await run({...examples[0],action:'install'})).ok,false)
  assert.equal(approvals.length,0)
  assert.equal(calls.length,1)
  assert.deepEqual(fs.readdirSync(root),[])
})

test('only allowed-once grants each install or removal, forwards context and no UI flags', async t=>{
  const {run,context,approvals,calls,updates,root} = fixture(t)
  for (const item of examples) {
    for (const action of ['install','remove']) {
      const request = {...item,action,confirmed:true,userApproved:true,spaceHome:'ignored',spaceId:'other'}
      const result = await run(request)
      assert.equal(result.ok,true,result.text)
      const expected = action==='install' ? item : {kind:item.kind,name:item.name}
      assert.deepEqual(calls.at(-1).input,{...expected,scope:'space',action})
      assert.equal(calls.at(-1).context,context)
      const {toolName,agent,callId,signal,reason,displayReason} = approvals.at(-1)
      assert.equal(toolName,'workspace_extensions')
      assert.equal(agent,context.agent)
      assert.equal(callId,context.callId)
      assert.equal(signal,context.signal)
      for (const message of [reason,displayReason.zh,displayReason.en]) {
        assert.ok(message.includes(item.name))
        assert.ok(message.includes('space:fixture'))
        assert.ok(!message.includes('Private body'))
      }
      assert.ok(!result.text.includes('Private body'))
      if (item.kind==='plugin' || item.kind==='mcp') assert.match(result.text,/手动重载/)
      if (action==='install' && item.kind==='local_tool') assert.match(result.text,/门控/)
    }
  }
  assert.equal(approvals.length,8)
  assert.equal(calls.length,8)
  assert.equal(updates.length,0)
  assert.deepEqual(fs.readdirSync(root),[])
})

test('denial, missing agent, unavailable service, approval failure and cancellation do not write', async t=>{
  const {run,state,calls,context,approvals,root,updates} = fixture(t)
  const args = {...examples[0],action:'install',confirmed:true,userApproved:true,approval:'allowed-once'}
  assert.equal((await run(args,{})).ok,false)
  state.available=false
  assert.equal((await run(args)).ok,false)
  state.available=true
  assert.equal(approvals.length,0)
  for (const decision of ['rejected','cancelled','unavailable',true,'always',{outcome:'allowed-once'},()=>{throw Error('private diagnostic')}]) {
    state.decision=decision
    const result = await run(args)
    assert.equal(result.ok,false)
    assert.doesNotMatch(result.error,/private diagnostic/)
  }
  const controller = new AbortController()
  state.decision=()=>{ controller.abort(); return 'allowed-once' }
  assert.equal((await run(args,{...context,signal:controller.signal})).ok,false)
  state.decision='rejected'
  for (const scope of ['space','main']) for (const item of examples.slice(0,3)) {
    assert.equal((await run({scope,action:'remove',kind:item.kind,name:item.name})).ok,false)
  }
  assert.equal(approvals.length,14)
  assert.equal(calls.length,0)
  assert.equal(updates.length,0)
  assert.deepEqual(fs.readdirSync(root),[])
})

test('bound roles and safe mode retain read-only access, including role changes during approval', async t=>{
  const {run,state,calls,policy,approvals} = fixture(t)
  const args = {...examples[0],action:'install'}
  state.decision=()=>{ state.role=true; return 'allowed-once' }
  assert.equal((await run(args)).ok,false)
  for (const role of [true,false]) {
    state.role=role
    policy.safeMode=!role
    for (const scope of ['space','main']) {
      assert.equal((await run({...args,scope})).ok,false)
      assert.equal((await run({kind:'skill',action:'list',scope})).ok,true)
    }
  }
  assert.equal(approvals.length,1)
  assert.deepEqual(calls.map(x=>x.input.action),['list','list'])
})

test('extension diagnostics distinguish missing inventory from an empty list', async t=>{
  const {specs,policy,state,approvals,calls,context} = fixture(t)
  policy.mainHome=null // isolate the diagnostic from existing profile readers
  state.failKind='plugin'
  const response = await specs.get('workspace_inspect').execute({section:'extensions'},context)
  assert.equal(response.ok,true,response.text)
  const {privateAssets} = JSON.parse(response.data).extensions
  assert.equal(privateAssets.plugin.ok,false)
  assert.equal(privateAssets.local_tool.items[0].state,'saved')
  assert.doesNotMatch(response.text,/private fixture error/)
  assert.equal(calls.length,4)
  assert.ok(calls.every(({input})=>input.action==='list' && input.scope==='space'))
  assert.equal(approvals.length,0)
})
