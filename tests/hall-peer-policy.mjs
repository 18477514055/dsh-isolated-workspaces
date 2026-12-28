// Pure in-memory fixtures. No registry, home, running host or cleanup involved.
import assert from 'node:assert/strict'
import test from 'node:test'
import { PEER_TOOLS, PEER_FIELDS, PEER_ACTIONS, peerPlan, peerResult, peerExtraPlan, poolReviewSummary } from '../lib/peer-policy.js'

const source='source-01', spaceId='other-02', sessionId='session-001'
const plan=(name,args)=>peerPlan('workspaces_'+name,args,source)
const cursor='a'.repeat(24)+':1789000000000:'+'b'.repeat(24)
const canary='PRIVATE_CANARY'
function result(name,payload) {
  const response=peerResult('workspaces_'+name,{ok:true,text:canary,error:canary,data:JSON.stringify({ok:true,summary:canary,...payload})})
  assert.equal(response.ok,true)
  assert.ok(!JSON.stringify(response).includes(canary),name)
  assert.deepEqual(JSON.parse(response.text),JSON.parse(response.data))
  return JSON.parse(response.data)
}

test('discovery tracks each allowed action; normalized calls can be rechecked at the owner',()=>{
  const positive={
    list:[{}, {spaceId:'self'}, {spaceId:'main'}], catalog:[{kind:'models'}],
    create:[{name:'测试空间',primaryDir:'D:\\Project\\New',models:{allowed:['org/llm'],defaultModel:'org/llm'}}],
    update:[{spaceId:'self',name:'新名称',keepAlive:true,addGroups:['mcp:catalog','plugin:example'],addSkills:['demo'],addLocalTools:['local'],addPlugins:['@demo/plugin'],addDirectMcp:{serverName:'catalog',fromMain:true},syncAppSettingsFromMain:true,syncPluginConfigs:{pluginIds:['example']},addModels:['org/model'],defaultModel:'org/model',defaultParams:{reasoningEffort:'high'}}],
    lifecycle:['start','safe_mode_start','reload','stop'].map(action=>({spaceId,action})),
    archive_delete:['archive','unarchive'].map(action=>({spaceId,action})),
    snapshots:[{spaceId}], in_space_dirs:[{spaceId},{spaceId,action:'rename',workspaceId:'ws-2',title:'project'}],
    context:[{spaceId},{spaceId,action:'save_space',spacePrompt:'中文回答'},{spaceId,action:'save_session',sessionId,extraBlocks:[{title:'Style',text:'Concise'}]}],
    tool_gate:[{spaceId},{spaceId,action:'capabilities'},{spaceId,action:'set_l3',sessionId,l3:{hiddenTools:['shell']}},{spaceId,action:'sync_mcp'}],
    ledger:[{spaceId}],local_tools:[{}],templates:[{}, {action:'get',name:'写作'}],
    app_settings:[{spaceId,action:'read_space_settings'},{spaceId,action:'patch_space_setting',settingId:'ui-theme',settingConfig:{mode:'dark',fontSize:16}},
      {spaceId,action:'patch_space_setting',settingId:'locale',settingConfig:{preference:'zh-CN'}},{spaceId,action:'list_syncable_plugins'},
      {spaceId,action:'sync_plugin_configs',pluginIds:['plugin-a']},{spaceIds:['self',spaceId],action:'sync_batch'}],
    sessions:[{}, {spaceId:'main',query:'计划',cursor},{spaceId:'main',sessionId,beforeSeq:123,lastMessages:40},
      {spaceId,action:'capabilities'},{spaceId,sessionId,action:'rename',title:'x'},{spaceId,sessionId,action:'configure',reasoningEffort:'high'}],
  }
  assert.deepEqual(new Set(PEER_TOOLS),new Set(Object.keys(positive).map(n=>'workspaces_'+n)))
  for(const [name,cases] of Object.entries(positive)) {
    const key='workspaces_'+name, actions=new Set()
    for(const input of cases) {
      const p=plan(name,input)
      assert.deepEqual(plan(name,p.args).args,p.args)
      assert.ok(Object.keys(p.args).every(field=>PEER_FIELDS[key].includes(field)))
      if(p.args.action) actions.add(p.args.action)
      if(input.spaceId==='self') assert.equal(p.args.spaceId,source)
      assert.ok(p.summary.length<=1400 && p.summary.includes(' / '))
      if(p.args.spaceId) assert.ok(p.summary.includes(p.args.spaceId))
      assert.equal(typeof p.write,'boolean')
    }
    assert.deepEqual(actions,new Set(PEER_ACTIONS[key]))
  }
  const created=plan('create',positive.create[0]).args
  assert.equal(created.isolationOptions.initialCredentialsSnapshot,false)
  assert.equal(created.ledger.autoInit,false)
  assert.equal(created.syncAppSettingsFromMain,false)
  assert.equal(created.isolationOptions.controlPlaneScope,undefined)
  assert.equal(plan('sessions',{spaceId:'main',sessionId}).write,false)
  assert.equal(plan('tool_gate',{spaceId,autoStart:true}).write,true)
  assert.equal(plan('tool_gate',{spaceId}).args.autoStart,false)
  assert.match(plan('sessions',{action:'search',query:'word'}).summary,/全部未归档空间/)
  assert.deepEqual(plan('app_settings',{action:'sync_batch',spaceIds:['self',spaceId]}).args.spaceIds,[source,spaceId])
  assert.throws(()=>PEER_FIELDS.workspaces_update.push('setEnv'))
})

test('deny by default: unknown tools, fields, actions, wrong types, scope changes and sensitive input',()=>{
  for (const tool of ['delegate','delegate_status','events','secret_input','team_tasks','doctor','unknown']) assert.throws(()=>plan(tool,{}))
  const rejected={
    list:[{spaceId:'../escape'},{includeMetrics:'yes'},{spaceId:''},{action:'get'}],
    create:[{name:'x',primaryDir:'C:\\'},{name:'x',primaryDir:'/tmp/../root'},{name:'x',primaryDir:'/tmp/project',isolationOptions:{initialCredentialsSnapshot:true}}],
    update:[{keepAlive:true},{spaceId},{spaceId:'main',name:'x'},...[{setEnv:{}},{isolationOptions:{controlPlaneScope:'full'}},{syncCredentialsSnapshot:'merge'},
      {addGroups:['plugin:dsh-isolated-workspaces']},{addPlugins:['../../bad']},{addSkills:['../bad']},{addLocalTools:['workspaces_delegate']},
      {syncPluginConfigs:{}},{addDirectMcp:{serverName:'foo',fromMain:true,serverConfig:{command:'cmd'}}},
      {saveCustomProvider:{apiKey:canary}},{defaultParams:{headers:{}}},{spacePrompt:'password='+canary},{name:'x\nwrite'},
      {spacePrompt:'x'.repeat(1000),upsertMandatoryBlock:{title:'x',text:'x'.repeat(900)}}].map(args=>({spaceId,...args}))],
    lifecycle:[{spaceId,action:'stop',force:true},{spaceId,action:'stop',confirmToken:'token'},{action:'reload'}],
    archive_delete:[{spaceId,action:'soft_delete'}],templates:[{action:'delete',name:'x'},{action:'apply_to_space',spaceId,name:'x'}],
    local_tools:[{action:'read',name:'tool'},{action:'save',code:'x'}],snapshots:[{spaceId,action:'rollback'}],
    in_space_dirs:[{spaceId,action:'delete',workspaceId:'x'},{spaceId,action:'create',path:'C:\\other'}],
    context:[{spaceId,action:'save_space',sourceOverrides:{}},{spaceId,action:'save_session',sessionPrompt:'x'}],
    tool_gate:[{spaceId,action:'set_l3',sessionId,l3:{reset:true}},{spaceId,action:'set_l3',sessionId,l3:{hiddenTools:['workspaces_update']}}],
    app_settings:[{action:'sync_batch'},{action:'sync_batch',spaceIds:[]},{action:'sync_batch',spaceIds:['main']},{action:'sync_batch',spaceIds:['self',source]},
      {spaceId,action:'set_space_credential'},{spaceId,action:'patch_space_setting',settingId:'permission',settingConfig:{defaultPreset:'test'}},
      {spaceId,action:'patch_space_setting',settingId:'ui-theme',settingConfig:{mode:'dark',env:{}}},{spaceId,action:'sync_plugin_configs',pluginIds:[]}],
    sessions:[{spaceId,action:'roles'},{spaceId,action:'studio'},{spaceId,action:'search'},{spaceId,action:'read'},
      {spaceId:'main',action:'configure',sessionId,planMode:true},{spaceId:'main',action:'capabilities'},{action:'search',query:'q',cursor:'../cursor'},
      {spaceId,sessionId,action:'configure',permissionPreset:'workspace-write'},{sessionId,beforeSeq:-1},{sessionId,lastMessages:41}],
  }
  for(const [name,cases] of Object.entries(rejected)) for(const args of cases) assert.throws(()=>plan(name,args),/Unsupported peer operation/,`${name} ${JSON.stringify(args)}`)
  for(const bad of [null,undefined,'self','main','..']) assert.throws(()=>peerPlan('workspaces_list',{},bad))
})

test('approval arguments are detached, data-only and resistant to inherited or hidden properties',()=>{
  const input={spaceId:'self',addPlugins:['demo']}
  const p=plan('update',input)
  input.addPlugins[0]='changed'
  assert.deepEqual(p.args,{spaceId:source,addPlugins:['demo']})
  assert.equal(input.spaceId,'self')
  let called=false
  const getter={get spaceId(){called=true;return source}}
  for(const args of [getter,Object.create({spaceId}),JSON.parse('{"__proto__":{}}'),Object.defineProperty({},'spaceId',{value:spaceId}),{toJSON(){return {}}}]) assert.throws(()=>plan('list',args))
  assert.equal(called,false)
  assert.throws(()=>plan('update',{spaceId,addPlugins:new Array(2)}))
  assert.throws(()=>plan('update',JSON.parse('{"spaceId":"self","defaultParams":{"constructor":{}}}')))
})

test('approval and provenance fields cannot ride on peer writes; batch ids and role previews stay scoped',()=>{
  const batch={action:'batch_update',ids:['pool:skill:demo','pool:plugin:%40org%2Fdemo']}
  const check=args=>peerExtraPlan('workspaces_pool_install',args,source)
  const p=check(batch)
  batch.ids[0]='pool:mcp:other';assert.equal(p.args.ids[0],'pool:skill:demo')
  for(const extra of [{userApproved:true},{approved:true},{directMain:true},{confirmed:true},{token:'hidden'},{actor:{id:'main'}},{sessionId}]) {
    assert.throws(()=>check({...batch,...extra}),/Unsupported peer operation/)
    assert.throws(()=>plan('update',{spaceId,keepAlive:true,...extra}),/Unsupported peer operation/)
  }
  for (const ids of [[],['*'],['main:mcp:a'],['pool:mcp:a','pool:mcp:a'],Array.from({length:17},(_,i)=>'pool:mcp:x'+i)]) {
    assert.throws(()=>check({action:'batch_update',ids}),/Unsupported peer operation/)
  }
  const summary=poolReviewSummary({action:'set_mcp_secrets',id:'pool:mcp:demo',envSecretHandles:{KEY:'sec_'+canary}})
  assert.doesNotMatch(summary,/PRIVATE_CANARY/);assert.match(summary,/pool:mcp:demo/)
  const roles=[{id:'r',name:'Reviewer',prompt:'review',supplement:'here',overrides:{other:canary},preferences:[canary],history:canary}]
  assert.equal(result('sessions',{rolesEnabled:false,roles}).roles,undefined)
  assert.deepEqual(result('sessions',{rolesEnabled:true,roles}).roles,[{id:'r',name:'Reviewer',prompt:'review',supplement:'here'}])
  assert.deepEqual(result('delegate',{roleApplied:{ok:true,roleId:'r',version:2,temporary:true,preferences:canary}}).roleApplied,
    {ok:true,roleId:'r',version:2,temporary:true})
})

test('only projected metadata reaches either output; no raw exception, login link, credential, instruction or confirmation token',()=>{
  const fake={id:spaceId,name:'Sample',env:{TOKEN:canary},context:{spacePrompt:canary},guideSkillExtra:canary,appSettings:{config:canary},pluginConfigsSnapshot:{data:canary},models:{allowed:['p/m'],defaultParams:{headers:canary,reasoningEffort:'high'},customProviders:[{apiKey:canary}]}}
  const data=result('list',{space:fake,recentSessions:[{title:canary}],scheduledTasks:[{name:canary}],runtime:{state:'running',launchUrl:'https://example.invalid/'+canary,stderrTail:canary}})
  assert.deepEqual(data.space.models,{allowed:['p/m'],defaultParams:{reasoningEffort:'high'}})
  assert.deepEqual(data.runtime,{state:'running'})
  assert.equal(result('lifecycle',{requiresConfirmation:true,confirmToken:canary}).requiresConfirmation,true)
  assert.deepEqual(result('context',{spaceContext:fake,blocks:[{title:canary,originalText:canary,effectiveText:canary,estimatedTokens:8}]}).blocks,[{estimatedTokens:8}])
  assert.deepEqual(result('app_settings',{entries:[{id:'permission',config:{value:canary}},{id:'locale',config:{preference:'en',other:canary}}]}).entries,[{id:'locale',config:{preference:'en'}}])
  assert.deepEqual(result('app_settings',{settingId:'ui-theme',config:{mode:'dark',prompt:canary}}).config,{mode:'dark'})
  assert.deepEqual(result('catalog',{models:[{key:'p/m',description:canary,reasoningEfforts:[{id:'high',details:canary}]}]}).models,[{key:'p/m',reasoningEfforts:[{id:'high'}]}])
  for(const bad of [{ok:false,error:canary,text:canary},{ok:true,text:canary,data:'not-json'},{ok:true,data:'null'}]) {
    const res=peerResult('workspaces_update',bad)
    assert.equal(res.ok,false);assert.ok(!JSON.stringify(res).includes(canary))
  }
})

test('session pagination and public user/assistant content survive; other roles, private content and leaked secrets do not',()=>{
  const read=result('sessions',{sessionId,hasMore:true,nextBeforeSeq:42,systemPrompt:canary,recentMessages:[
    {role:'user',seq:42,text:'How?',source:{kind:'user'}},{role:'assistant',seq:44,text:'Example',reasoning:canary,metadata:{value:canary}},
    {role:'user',text:canary,source:{kind:'system'}},{role:'system',text:canary},{role:'assistant',hidden:true,text:canary},
    {role:'tool',text:canary},{role:'assistant',type:'reasoning',text:canary},{role:'assistant',text:'Bearer '+canary},
  ]})
  assert.equal(read.nextBeforeSeq,42);assert.equal(read.hasMore,true)
  assert.deepEqual(read.recentMessages.map(m=>m.text),['How?','Example','[redacted]'])
  const search=result('sessions',{nextCursor:cursor,partial:true,sessions:[{spaceId,sessionId,matches:[{role:'user',snippet:'Hello'},{role:'tool',snippet:canary}],matchSnippets:[canary]}]})
  assert.equal(search.nextCursor,cursor);assert.equal(search.partial,true)
  assert.deepEqual(search.sessions[0].matchSnippets,['[user] Hello'])
  result('list',{sessions:[{role:'user',text:canary}]})
})

test('links and sensitive fields are removed locally, with only recognized history errors reported',()=>{
  const page=result('sessions',{recentMessages:[{role:'assistant',text:`first [docs](https://docs.example.invalid/page) second\nhttps://example.invalid/login?token=${canary}\napi_key = ${canary}\nthird`}],warnings:[{code:'BAD_FRAME',error:canary},{code:canary}]})
  assert.match(page.recentMessages[0].text,/first.*second[\s\S]*third/)
  assert.doesNotMatch(page.recentMessages[0].text,/example\.invalid/)
  assert.deepEqual(page.warnings,[{code:'BAD_FRAME'}])
  for(const code of ['NOT_FOUND','AMBIGUOUS_ID','INVALID_CURSOR','BAD_FRAME']) {
    const r=peerResult('workspaces_sessions',{ok:false,error:`History unavailable: ${code}。 ${canary}`,text:canary})
    assert.equal(r.error,code)
    assert.ok(!JSON.stringify(r).includes(canary))
  }
  const unknown=peerResult('workspaces_sessions',{ok:false,error:canary})
  assert.ok(!JSON.stringify(unknown).includes(canary))
})
