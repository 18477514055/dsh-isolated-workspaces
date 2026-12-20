import test from 'node:test'
import assert from 'node:assert/strict'
import {WorkspaceRegistry} from '../lib/registry.js'
import {mayReuseKey,discoveryFailure} from '../lib/discovery-privacy.js'

test('public templates contain resource IDs but not private snapshots, credentials, profile text or local paths',()=>{
  const marker='PRIVATE_FIXTURE'
  const source={id:marker,name:marker,description:marker,templateRef:marker,env:{OTHER:marker},primaryDir:marker,extraDirs:[marker],
    context:{spacePrompt:marker,mandatoryBlocks:[{id:'example',text:marker}],sourceOverrides:{a:marker}},pluginConfigsSnapshot:{plugin:marker},
    guideSkillExtra:marker,sharedPluginData:[marker],models:{allowed:['demo/model'],defaultModel:'demo/model',
      customProviders:[{id:'demo',baseURL:marker}],defaultParams:{headers:{a:marker},reasoningEffort:'high'}},
    allowedGroups:['builtin:core','mcp:demo'],allowedSkills:['writing'],plugins:['@example/mock'],ledger:{customMemoryRoot:marker}}
  const before=structuredClone(source)
  const registry=Object.assign(Object.create(WorkspaceRegistry.prototype),{get:()=>source})
  const shared=registry.exportTemplate(marker,{appSettings:{agentPresets:{a:marker},cordisOutsideYaml:marker}})
  assert.doesNotMatch(JSON.stringify(shared),/PRIVATE_FIXTURE/)
  assert.deepEqual(shared.allowedGroups,source.allowedGroups)
  assert.equal(shared.models.defaultModel,'demo/model')
  assert.deepEqual(shared.models.defaultParams,{reasoningEffort:'high'})
  assert.deepEqual(source,before)
  for(const id of ['file:///example','../demo','C:/example','me@example.org','demo?token=value']) {
    source.plugins=[id];assert.throws(()=>registry.exportTemplate(marker))
  }
})
test('stored credentials stay bound to a registered endpoint; failures exclude raw messages',()=>{
  const saved={baseURL:'https://example.org/v1/'}
  assert.ok(mayReuseKey(saved,'https://example.org/v1'))
  assert.ok(mayReuseKey(saved,''))
  for(const url of ['https://other.example.org/v1','http://example.org/v1','https://example.org/v2','https://example.org/v1?test=yes']) assert.ok(!mayReuseKey(saved,url))
  assert.ok(!mayReuseKey(null,saved.baseURL))
  assert.doesNotMatch(discoveryFailure(Error('PRIVATE_FIXTURE')),/PRIVATE_FIXTURE/)
  assert.match(discoveryFailure({status:401,message:'PRIVATE_FIXTURE'}),/HTTP 401$/)
})
