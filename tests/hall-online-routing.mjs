import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {resolveSpaceHome} from '../lib/paths.js'
import {createOnlineAssets} from '../lib/online-assets.js'
import {createPrivateAssets} from '../lib/private-assets.js'
import {createOnlineStore} from '../lib/online-store.js'

function fixture(t){
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'online-dispatch-'))
  const spaceId='ws-web',spaceHome=resolveSpaceHome(mainHome,spaceId),env={policy:{mainHome,spaceId,spaceHome,getSpaceRecord:()=>({id:spaceId})}}
  fs.mkdirSync(spaceHome,{recursive:true})
  const state={repo:'some-org/tool',role:false,net:0,started:0}
  env.getRoles=()=>({getRolePolicy:()=>state.role})
  const fn=createOnlineAssets(env,async()=>({createOnlineStore,
    getJson:async u=>u.endsWith('/commits/HEAD')?{sha:'b'.repeat(40)}:{name:'demo-bundle',version:'3.0.0'},
    npmInfo:async (source,version)=>{
      state.net++
      return {source,version:version==='latest'?'3.0.0':version,registry:'https://registry.npmjs.org',bins:['test'],repository:state.repo,tarball:'test',integrity:'fixed',dsh:{bundle:{patch:'./install.yml'}}}
    },
    npmVersions:async n=>[n],
    stageNpm:async (_,dir)=>{if(state.switchRole)state.role=true;return {packageDir:dir}},
    validateOnlinePlugin:async()=>{},inspectNpm:async()=>{},activatePlugin:async()=>{state.started++},deactivatePlugin:async()=>{},pluginStatus:async()=>'saved',
  }))
  t.after(()=>{fn.dispose();safeRemoveDir(mainHome)})
  return {state,fn,local:createPrivateAssets(env)}
}

test('online: GitHub and npm URLs resolve to the registry, never silently build a repository',async t=>{
  const {state,fn}=fixture(t)
  for(const source of ['https://github.com/some-org/tool.git','https://www.npmjs.com/package/demo-bundle/v/2.0.0','https://registry.npmjs.org/demo-bundle/-/demo-bundle-2.0.0.tgz','demo-bundle@2.0.0']){
    const {preview}=await fn({action:'preview',kind:'plugin',source})
    assert.equal(preview.source,'demo-bundle');assert.equal(preview.latest,'3.0.0');assert.equal(preview.version,source.includes('github')?'3.0.0':'2.0.0')
    assert.ok(!preview.tarball)
  }
  state.repo='elsewhere/other'
  await assert.rejects(fn({action:'preview',kind:'plugin',source:'https://github.com/some-org/tool'}),/repository does not match/)
  await assert.rejects(fn({action:'preview',kind:'plugin',source:'https://evil.invalid/fake.tgz'}))
  await assert.rejects(fn({action:'preview',kind:'plugin',source:'dsh-isolated-workspaces'}))
})

test('online: stale buttons, legacy removal and scope changes cannot alter a managed extension',async t=>{
  const {state,fn,local}=fixture(t),kind='plugin',name='demo-bundle'
  const {token}=await fn({kind,action:'preview',source:name})
  const installed=await fn({kind,action:'install',token})
  const expected=installed.items[0].expected;assert.equal(expected.length,64)
  await assert.rejects(local({kind,name,action:'remove'}),/under online/)
  await fn({kind,name,action:'disable',expected})
  await assert.rejects(fn({kind,name,action:'remove',expected}),/confirm again/)
  const ctx={agent:{session:{id:'a'}}};state.switchRole=true
  const fresh=await fn({kind,name,action:'preview',version:'1.0.0',update:true},ctx)
  await assert.rejects(fn({kind,action:'update',token:fresh.token},ctx),/role changed/)
  const list=await fn({kind,action:'list'});assert.equal(list.items[0].version,'3.0.0');assert.equal(state.started,1)
})

test('online: sensitive MCP arguments are rejected before lookups, external endpoints are not contacted',async t=>{
  const {state,fn}=fixture(t)
  for(const v of ['--cookie','Bearer sample','--credential=test','password','--api-key','Basic abc'])await assert.rejects(fn({kind:'mcp',action:'preview',source:'x',args:[v]}))
  const result=await fn({kind:'mcp',action:'preview',source:'https://example.org/mcp'})
  assert.equal(result.preview.transport,'streamable-http');assert.equal(state.net,0)
})
