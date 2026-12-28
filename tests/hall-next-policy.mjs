import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {newPolicy,policyOf,policyPatch} from '../lib/instance-policy.js'

// Use the client that will actually be installed, not a second implementation
// of the masks in the fixture. Exercise changed-field POSTs against the server.
const client=fs.readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
const start=client.indexOf('function policyFieldsValue('),end=client.indexOf('function StoredInstancePolicy(',start)
assert.ok(start>=0&&end>start,'compiled instance policy helpers missing')
const {policyFieldsValue,policyFieldsPatch}=new Function(client.slice(start,end)+'\nreturn {policyFieldsValue,policyFieldsPatch}')()

test('effective UI masks round-trip across both modes, all tier pairs and every tightening combination',()=>{
  let cases=0
  for(const mode of ['normal','isolated'])for(const outbound of ['self','collab','manage'])for(const inbound of ['hidden','protected','open']) {
    const record={id:'ws-a',isolationMode:mode,instancePolicy:newPolicy({features:{context:true,hub:'external'}},mode)}
    const before=policyFieldsValue(record.instancePolicy,mode)
    for(let bits=0;bits<128;bits++) {
      const raw={outbound,inbound,inboundOrigin:'manual',showStatus:!!(bits&64),features:before.features,
        outboundActions:{collab:!!(bits&1),spaces:!!(bits&2),main:!!(bits&4),pool:!!(bits&8)},
        inboundActions:{collab:!!(bits&16),settings:!!(bits&32)}}
      const after=policyFieldsValue(raw,mode)
      assert.deepEqual(after,newPolicy(raw,mode))
      const patch=policyFieldsPatch(before,after,false)
      assert.equal('features' in patch,false);assert.equal('legacy' in patch,false)
      const saved=policyPatch(record,patch).instancePolicy
      assert.deepEqual(saved,after)
      assert.deepEqual(policyFieldsPatch(after,policyFieldsValue(saved,mode),false),{})
      cases++
    }
  }
  assert.equal(cases,2304)
})

test('default, explicit and untraceable settings survive mode changes with different provenance',()=>{
  const ordinary=newPolicy({outboundActions:{main:false},features:{guide:false,roles:true}})
  const legacy=policyOf({id:'ws-old',isolationMode:'isolated',instancePolicy:{outbound:'collab',inbound:'open',features:{hub:'builtin',ledger:'auto'}}})
  const manual=policyPatch({id:'ws-a',instancePolicy:ordinary},{inboundOrigin:'manual'}).instancePolicy
  for(const [p,origin] of [[ordinary,'default'],[legacy,'legacy'],[manual,'manual']]) {
    const converted=policyFieldsValue(p,'isolated')
    assert.deepEqual(converted,newPolicy(p,'isolated'))
    assert.equal(converted.inboundOrigin,origin);assert.equal(converted.inbound,origin==='default'?'hidden':'open')
    assert.equal(converted.showStatus,origin!=='default')
    assert.deepEqual(converted.outboundActions,p.outboundActions);assert.deepEqual(converted.features,p.features)
    assert.deepEqual(policyFieldsValue(converted,'normal'),p)
  }
  assert.equal(legacy.features.hub,'external');assert.equal(legacy.features.ledger,'external')
  assert.equal(legacy.outboundActions.main,true);assert.equal(legacy.outboundActions.spaces,false)
})

test('primary app projection drops workspace grants and roles even for a stale legacy editor',()=>{
  const record={id:'main',instancePolicy:{outbound:'self',inbound:'hidden',features:{roles:true,gate:'builtin',context:true}}}
  const before=policyFieldsValue(record.instancePolicy,'normal',true)
  const draft={...before,outbound:'collab',inbound:'protected',outboundActions:{main:false},features:{...before.features,guide:false}}
  const patch=policyFieldsPatch(before,draft,true)
  assert.deepEqual(patch,{features:{guide:false}})
  const saved=policyPatch(record,{...patch,features:{...patch.features,roles:true}}).instancePolicy
  assert.equal(saved.features.roles,false);assert.equal(saved.features.guide,false);assert.equal(saved.features.context,true)
  assert.equal(saved.outbound,'manage');assert.equal(saved.inbound,'open')
})
