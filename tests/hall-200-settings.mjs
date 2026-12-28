import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {WorkspaceRegistry} from '../lib/registry.js'
import {editWorkspace} from '../lib/workspace-settings.js'
import {instanceRoutes} from '../lib/instance-routes.js'
import {safeRemoveDir} from '../lib/fs-utils.js'

function fixture(t){
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ws2-settings-'))
  t.after(()=>safeRemoveDir(root))
  const mainHome=path.join(root,'main'),primaryDir=path.join(root,'project')
  fs.mkdirSync(mainHome);fs.mkdirSync(primaryDir)
  const registry=new WorkspaceRegistry({mainHome})
  const {id}=registry.create({name:'Space',primaryDir,env:{NOTE:'sensitive-value'},instancePolicy:{features:{hub:'external'}},
    models:{allowed:['a/1'],defaultParams:{reasoningEffort:'high'}},context:{spacePrompt:'before',mandatoryBlocks:[{id:'custom',text:'retain'}]}})
  const hostManager={getStatus:()=>({state:'stopped'}),start:()=>assert.fail('unrequested start'),reload:()=>assert.fail('unrequested reload')}
  const env={registry,mainHome,hostManager}
  const local={...env,policy:{spaceId:id,getSpaceRecord:()=>registry.get(id),updateSpaceRecord:patch=>({record:registry.update(id,patch)})}}
  function request(env){
    const handler=instanceRoutes(env,{readJsonBody:req=>req.body,fromPage:req=>req.headers.origin==='http://localhost',sendJson:(res,status,json)=>Object.assign(res,{status,json})})
    t.after(()=>handler.dispose())
    return async(body,origin='http://localhost',target=id)=>{
      const res={}
      assert.equal(await handler({method:body===undefined?'GET':'POST',headers:{origin},body},res,new URL(`/workspace-settings?id=${target}`,'http://localhost'),'/workspace-settings'),true)
      return res
    }
  }
  return {env,local,id,registry,hall:request(env),space:request(local)}
}

test('settings: both entry points merge touched keys, never project environment values, never wake a space',async t=>{
  const {hall,space,registry,id}=fixture(t)
  const first=await hall();assert.equal(first.status,200);assert.deepEqual(first.json,(await space()).json)
  assert.deepEqual(first.json.record.envKeys,['NOTE']);assert.equal(first.json.record.instancePolicy.features.hub,'off')
  assert(!JSON.stringify(first.json).includes('sensitive-value'))
  const a=await hall({id,patch:{allowedSkills:['deny:computer-use'],models:{allowed:['a/1','a/2']},instancePolicy:{features:{guide:false}},envChanges:{TEMP_NOTE:'another-value'}}})
  assert.equal(a.status,200);assert.equal(a.json.needsReload,false);assert(!JSON.stringify(a.json).includes('another-value'))
  const b=await space({id,patch:{context:{spacePrompt:'after'},models:{defaultModel:'a/2'},envChanges:{TEMP_NOTE:null}}})
  assert.equal(b.status,200);assert.equal(b.json.needsReload,true)
  const saved=registry.get(id);assert.deepEqual(saved.env,{NOTE:'sensitive-value'})
  assert.deepEqual(saved.allowedSkills,['deny:computer-use'])
  assert.equal(saved.instancePolicy.features.hub,'external');assert.equal(saved.instancePolicy.features.guide,false)
  assert.deepEqual(saved.models.allowed,['a/1','a/2']);assert.equal(saved.models.defaultParams.reasoningEffort,'high');assert.equal(saved.models.defaultModel,'a/2')
  assert.equal(saved.context.spacePrompt,'after');assert.equal(saved.context.mandatoryBlocks[0].text,'retain')
  assert.deepEqual((await hall()).json,(await space()).json)
})

test('settings: invalid fields, missing companion, unsafe origin, archived and foreign targets fail without writing',async t=>{
  const {hall,space,registry,id,local}=fixture(t),before=registry.get(id)
  for(const patch of [{},{isolationMode:'isolated'},{models:{allowed:'*'}},{models:{customProviders:[]}},{context:{spacePrompt:2}},
    {instancePolicy:{features:{guide:1}}},{instancePolicy:{inbound:'unknown'}},{instancePolicy:{features:{ledger:'external'}}},
    {plugins:['dsh-session-axis']},{plugins:['../x']},{envChanges:{NODE_OPTIONS:'x'}},{envChanges:{API_KEY:'x'}},{webPort:1}]){
    const r=await hall({id,patch});assert.equal(r.status,400,JSON.stringify(patch));assert.equal(r.json.ok,false)
  }
  assert.equal((await hall({id})).status,409)
  assert.equal((await hall({id,patch:{name:'bad'}},'http://other')).status,403)
  assert.equal((await space({id:'ws-foreign',patch:{name:'bad'}})).status,409)
  assert.equal((await space(undefined,undefined,'ws-foreign')).status,409)
  local.policy.safeMode=true;assert.equal((await space({id,patch:{name:'bad'}})).status,403)
  assert.deepEqual(registry.get(id),before)
  registry.setArchived(id,true);assert.equal((await hall({id,patch:{name:'bad'}})).status,400)
  assert.equal(registry.get(id).name,before.name)
})

test('settings: a concurrent save during port validation survives; archive during the same check wins',async t=>{
  const {env,id,registry}=fixture(t)
  env.hostManager.checkWebPort=async()=>registry.update(id,{env:{CONCURRENT:'kept'}})
  await editWorkspace(env,id,{webPort:0,envChanges:{NEW:'note'}})
  assert.deepEqual(registry.get(id).env,{CONCURRENT:'kept',NEW:'note'})
  env.hostManager.checkWebPort=async()=>registry.setArchived(id,true)
  await assert.rejects(editWorkspace(env,id,{webPort:0,name:'bad'}));assert.equal(registry.get(id).name,'Space')
})
