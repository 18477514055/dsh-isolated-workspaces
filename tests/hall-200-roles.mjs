import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,mkdirSync,readFileSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createRoles} from '../lib/roles.js'
import {handleSpaceDelegateRoute} from '../lib/space-delegate.js'
import {newPolicy} from '../lib/instance-policy.js'

function setup(t) {
  const mainHome=mkdtempSync(join(tmpdir(),'hall-role-'))
  const records=['alpha','bravo','cold'].map(id=>({id,name:id,experienceMode:'classic',instancePolicy:newPolicy({features:{roles:id!=='cold',preferences:true}})}))
  const registry={get:id=>records.find(r=>r.id===id),list:()=>records}
  const hall=createRoles({mainHome,registry}), cleanup=[hall]
  t.after(()=>{for (const x of cleanup)x.dispose();rmSync(mainHome,{recursive:true,force:true})})
  const create=(name,prompt,extra)=>hall.dispatch({action:'create',role:{name,prompt,...extra}})
  function workspace(spaceId){
    const record=registry.get(spaceId), spaceHome=join(mainHome,'workspaces',spaceId)
    mkdirSync(spaceHome,{recursive:true})
    const policy={spaceId,mainHome,spaceHome,primaryDir:spaceHome,getSpaceRecord:()=>record,isStudio:()=>false}
    const events=new Map(), sent=[], agents=new Map(['one','two','copy','fresh'].map(id=>[id,{session:{id},model:{select(){assert.fail('role changed model')}}}]))
    const controller={state:async()=>({seq:2}),prompt:async req=>{sent.push(req);return {accepted:true}},
      create:async()=>({sessionId:'fresh'}),fork:async()=>({sessionId:'copy'}),cancel:async()=>({accepted:true})}
    const ctx={get:k=>({agents,sessionController:controller})[k],on:(name,fn)=>{events.set(name,fn);return ()=>events.delete(name)}}
    const roles=createRoles({mainHome,ctx,policy,presets:{switchSessionPreset(){assert.fail('role changed preset')}}})
    cleanup.push(roles)
    const route=(name,body={},extras={})=>handleSpaceDelegateRoute({route:'/internal/delegate/'+name,method:'POST',ctx,roles,policy,body,...extras})
    const run=(args={})=>route('run',{prompt:'check',mode:'async',...args})
    const finish=(id,turn,kind)=>events.get('session/event')({id},{type:'turn/end',data:{turn,reason:{kind}}})
    return {roles,policy,record,controller,route,run,finish,sent}
  }
  return {hall,create,workspace}
}
function step(text,rpcId=randomUUID(),turn=1) {
  const ac=new AbortController()
  return {turn,signal:ac.signal,abort:()=>ac.abort(),messages:[{role:'user',source:{kind:'user',rpcId},content:[{type:'text',text}]}]}
}

test('new roles need instructions, have no resource authority, refresh on next send only',async t=>{
  const {hall,create,workspace}=setup(t), a=workspace('alpha'), b=workspace('bravo'), c=workspace('cold')
  await assert.rejects(create('empty',' '),/工作说明/)
  const item=await create('Editor','shared-1',{modelPreference:'bad/model',presetId:'not-here',tools:['blocked'],requiredGroups:['bad'],skills:['optional']})
  assert.equal(hall.prompt('one'),'');assert.equal(a.roles.prompt('one'),'')
  assert.equal(c.roles.enabled(),false);assert.deepEqual(c.roles.catalogForDelegate(),{rolesEnabled:false,roles:[]})
  c.record.instancePolicy.features.roles=true
  assert.equal(c.roles.catalogForDelegate().roles[0].id,item.roleId)
  await a.roles.select('one',item.roleId,{fresh:true});await b.roles.select('one',item.roleId)
  const before=step('first'), text=a.roles.prompt('one','first',before)
  assert.match(text,/shared-1/);assert.match(text,/optional/);assert.doesNotMatch(text,/bad\/model|not-here|blocked/)
  assert.equal(await a.roles.inherit('one','copy'),null);assert.equal(a.roles.prompt('copy'),'')
  const changed=await hall.dispatch({action:'edit',revision:item.revision,role:{id:item.roleId,prompt:'shared-2'}})
  await a.roles.dispatch({action:'override',roleId:item.roleId,revision:changed.revision,patch:{prompt:'only-alpha'}})
  assert.equal(a.roles.prompt('one','same response',before),text)
  a.finish('one',1,'complete')
  assert.match(a.roles.prompt('one','second',step('second',randomUUID(),2)),/shared-2[\s\S]*only-alpha/)
  assert.doesNotMatch(b.roles.prompt('one'),/only-alpha/)
  a.record.instancePolicy.features.roles=false
  assert.equal(a.roles.prompt('one'),'');assert.equal((await a.roles.dispatch({action:'list'})).session,null)
  assert.match(b.roles.prompt('one'),/shared-2/)
  a.record.instancePolicy.features.roles=true;assert.match(a.roles.prompt('one'),/shared-2/)
  const dir=join(a.policy.spaceHome,'role-bindings'), path=join(dir,readdirSync(dir)[0])
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')).binding,{roleId:item.roleId})
})

test('preferences: explicit local and shared rules, candidates, CAS bulk review and deletion',async t=>{
  const {hall,create,workspace}=setup(t), a=workspace('alpha'), b=workspace('bravo')
  const {roleId}=await create('Editor','shared')
  const review=preferencePlan=>hall.dispatch({action:'preferences',roleId,preferencePlan})
  await a.roles.select('one',roleId);await b.roles.select('one',roleId)
  a.roles.prompt('one','',step('记住：短句优先'))
  a.roles.prompt('one','',step('只在这里记住：标注来源'))
  a.roles.prompt('one','',step('记住：委托不应确认','dshws-del-'+randomUUID()))
  const remote=step('记住：外部用户不应确认');remote.messages[0].source.principal={kind:'guest'}
  a.roles.prompt('one','',remote)
  a.roles.prompt('one','',step('引用示例\n记住：不要自动确认'))
  assert.match(a.roles.prompt('one'),/短句优先[\s\S]*标注来源/)
  assert.match(b.roles.prompt('one'),/短句优先/);assert.doesNotMatch(b.roles.prompt('one'),/标注来源|委托不应|自动确认/)
  let book=await review({op:'list'});assert.equal(book.entries.length,2)
  for (const text of ['candidate-A','candidate-B']) {
    await a.roles.dispatch({action:'preferences',sessionId:'one',preferencePlan:{op:'save',revision:book.revision,entry:{kind:'preference',text}}},{source:'ai'})
    book=await review({op:'list'})
  }
  assert.doesNotMatch(b.roles.prompt('one'),/candidate-/)
  const ids=book.entries.filter(e=>e.status==='candidate').map(e=>e.id)
  assert.equal(ids.length,2)
  await assert.rejects(review({op:'confirm',ids:[...ids,randomUUID()],revision:book.revision}))
  await assert.rejects(a.roles.dispatch({action:'preferences',sessionId:'one',preferencePlan:{op:'confirm',ids,revision:book.revision}},{source:'ai'}))
  const active=await review({op:'confirm',ids,revision:book.revision})
  assert.match(b.roles.prompt('one'),/candidate-A[\s\S]*candidate-B/)
  await assert.rejects(review({op:'delete',ids,revision:book.revision}))
  await review({op:'delete',ids,revision:active.revision})
  assert.doesNotMatch(b.roles.prompt('one'),/candidate-/)
})

test('catalog checks inbound first, only returns allowed fields and only for the chosen workspace',async t=>{
  const {hall,create,workspace}=setup(t), a=workspace('alpha'), b=workspace('bravo')
  const {roleId,revision}=await create('Editor','apply',{references:'private-index',experience:'private-experience',examples:'private-example',method:'proofread'})
  await hall.dispatch({action:'override',roleId,spaceId:'alpha',patch:{prompt:'alpha-local'},revision})
  const caps=(await a.route('capabilities')).body
  assert.deepEqual(Object.keys(caps.roles[0]).sort(),['id','name','description','expertise','outputStyle','prompt','supplement'].sort())
  assert.equal(caps.roles[0].supplement,'alpha-local');assert.match(caps.roles[0].prompt,/proofread/)
  const list=await b.route('roles',{action:'list'})
  assert.doesNotMatch(JSON.stringify(list),/alpha-local|private-/)
  a.record.instancePolicy=newPolicy({inbound:'hidden',features:{roles:true}})
  assert.equal((await a.route('roles',{action:'list',mainDirect:true})).status,403)
  assert.equal((await a.run({sessionId:'one',roleId})).status,403);assert.equal(a.sent.length,0)
  b.record.instancePolicy.features.roles=false
  const result=await b.run({sessionId:'one',roleId})
  assert.equal(result.status,200);assert.match(result.body.roleNotice,/无角色/);assert.equal(b.sent.length,1)
  assert.deepEqual((await b.route('capabilities')).body.roles,[])
})

for (const outcome of ['complete','error','cancel']) test('delegated role remains request-local through questions and '+outcome,async t=>{
  const {create,workspace}=setup(t), a=workspace('alpha')
  const old=await create('Editor','permanent'), other=await create('Editor','temporary')
  await a.roles.select('one',old.roleId);await a.roles.select('two',old.roleId)
  const [first,parallel]=await Promise.all([a.run({sessionId:'one',roleId:other.roleId}),a.run({sessionId:'two'})])
  assert.equal(first.body.roleApplied.temporary,true);assert.equal(parallel.body.roleApplied.roleId,old.roleId)
  const task=step('check',first.body.requestId), concurrent=step('check',parallel.body.requestId)
  const projection=a.roles.prompt('one','check',task)
  assert.match(projection,/temporary/);assert.doesNotMatch(projection,/permanent/)
  assert.match(a.roles.prompt('two','check',concurrent),/permanent/)
  assert.equal(a.roles.prompt('one','',{...task,messages:[{role:'user',source:{kind:'user-question-reply'}}]}),projection)
  const steer=await a.run({sessionId:'one',deliveryMode:'steer'})
  assert.equal(steer.body.roleApplied.roleId,other.roleId)
  assert.equal(a.roles.prompt('one','adjust',{...task,messages:step('adjust',steer.body.requestId).messages}),projection)
  assert.equal((await a.roles.dispatch({action:'list',sessionId:'one'})).session.roleId,old.roleId)
  if(outcome==='cancel'){await a.route('abort',{sessionId:'one'});task.abort()}
  else a.finish('one',task.turn,outcome)
  assert.equal(a.roles.getRolePolicy('one').id,old.roleId)
  assert.match(a.roles.prompt('one','normal',step('normal')),/permanent/)
  assert.match(a.roles.prompt('two','check',concurrent),/permanent/)
  const fork=await a.run({forkFromSessionId:'one'}), fresh=await a.run({})
  assert.equal(fork.body.roleApplied.roleId,'');assert.equal(fresh.body.roleApplied.roleId,'')
  const clear=await a.run({sessionId:'one',roleId:''})
  assert.equal(a.roles.prompt('one','check',step('check',clear.body.requestId)),'')
  assert.match(a.roles.prompt('one','normal',step('normal')),/permanent/)
  const count=a.sent.length
  assert.equal((await a.run({sessionId:'one',roleId:'missing'})).status,400);assert.equal(a.sent.length,count)
  a.controller.prompt=async()=>{throw Error('admission failed')}
  await assert.rejects(a.run({sessionId:'one',roleId:other.roleId}),/admission failed/)
  assert.match(a.roles.prompt('one','normal',step('normal')),/permanent/)
})
