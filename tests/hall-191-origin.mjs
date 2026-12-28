import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { displayResources } from '../lib/resource-display.js'
import { resourceId, mcpPackageOrigin } from '../lib/resource-inventory.js'

const row = (kind,name,sourceId='main') => ({kind,name,sourceId,id:resourceId(sourceId,kind,name),visibility:'public'})
const fixture = t => {
  const mainHome=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'origin-ui-')))
  t.after(()=>safeRemoveDir(mainHome))
  const put = (name,data) => {
    const f=path.join(mainHome,name)
    fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(data))
  }
  return {mainHome,put}
}

test('Official catalog controls visibility independently of the package prefix, and marks experimental bundles',t=>{
  const {mainHome}=fixture(t)
  const timeline='@deepseek-ai/dsh-timeline', hidden='@deepseek-ai/dsh-experimental-tool-worktree', desktop='@deepseek-ai/dsh-office-frame-forwarding-bundle'
  const catalog={OPTIONAL_BUNDLES:[timeline,hidden,desktop],HIDDEN_BUNDLES:new Set([hidden]),EXPERIMENTAL_BUNDLES:new Set([timeline]),DESKTOP_ONLY_BUNDLES:new Set([desktop])}
  const raw=[timeline,hidden,desktop,'@deepseek-ai/dsh-client-internal'].map(n=>row('plugin',n))
  raw.push(...['computer-use','official-plugins','dsh-workspace-guide','office','my-office'].map(n=>row('skill',n)))
  const before=JSON.stringify(raw), shown=displayResources(raw,{mainHome,catalog,desktop:false})
  assert.deepEqual(shown.map(r=>r.name),[timeline,'my-office'])
  assert.equal(shown[0].pluginGroup,'experimental')
  assert.equal(shown[0].originType,'official')
  assert.equal(displayResources(raw,{mainHome,catalog}).length,3)
  assert.equal(JSON.stringify(raw)===before,true)
})

test('Registry, local files, developer links, exact published origins and online skills stay distinct',t=>{
  const {mainHome,put}=fixture(t)
  put('profiles/desktop/package.json',{dependencies:{same:'^1.0.0',disk:'file:C:/PRIVATE-SOURCE/demo.tgz',dev:'link:../plugin'}})
  put('workspaces/ws-a/profiles/web/package.json',{dependencies:{same:'link:../same'},dshPrivatePlugins:{same:{}}})
  const skill=row('skill','design','ws-a'), body={schema:1,spaceId:'ws-a',rows:[{enabled:true,current:{plan:{kind:'skill',name:skill.name,source:'author/repo'}}}]}
  const checksum=createHash('sha256').update(JSON.stringify([path.join(mainHome,'workspaces/ws-a'),body])).digest('hex')
  put('workspaces/ws-a/online-assets/state.json',{body,checksum})
  const raw=[row('plugin','same','pool'),row('plugin','same'),row('plugin','same','ws-a'),row('plugin','disk'),row('plugin','dev'),skill,row('skill','design')]
  const entries={[raw[0].id]:{originSourceId:'main',originRowId:raw[1].id}}
  const shown=displayResources(raw,{mainHome,entries})
  assert.deepEqual(shown.map(r=>r.originType),['community','community','local','local','local','community','local'])
  assert.equal(JSON.stringify(shown).includes('PRIVATE-SOURCE'),false)
  put('workspaces/ws-a/online-assets/state.json',{body,checksum:'corrupt'})
  assert.equal(displayResources([skill],{mainHome})[0].originType,'local')
})

test('Pool-native provenance is not confused with the instance that manages it',t=>{
  const {mainHome}=fixture(t)
  const types=['npm','github','local-copy','devLink','paste','form','local-command','remote-http']
  const raw=types.map((type,i)=>row(['plugin','skill','plugin','plugin','tool','prompt','mcp','mcp'][i],type.toLowerCase(),'pool'))
  const entries=Object.fromEntries(raw.map((r,i)=>[r.id,{managedBy:'pool-install',payload:{sourceMeta:{sourceType:types[i]}}}]))
  assert.deepEqual(displayResources(raw,{mainHome,entries}).map(r=>r.originType),['community','community','local','local','local','local','local','community'])
  entries[raw[1].id].payload.sourceMeta.source='deepseek-ai/skills'
  assert.equal(displayResources(raw,{mainHome,entries}).find(r=>r.id===raw[1].id).originType,'official')
  const builtin=row('skill','official-plugins','pool')
  assert.equal(displayResources([builtin],{mainHome,entries:{[builtin.id]:entries[raw[1].id]}}).length,0)
  const custom=row('skill','office','pool')
  entries[custom.id]={managedBy:'pool-install',payload:{sourceMeta:{sourceType:'local-copy'}}}
  assert.equal(displayResources([custom],{mainHome,entries})[0].originType,'local')
})

test('MCP runner evidence is scoped to the actual package, never an argument or a server nickname',()=>{
  assert.equal(mcpPackageOrigin({command:'npx.cmd',args:['-y','@deepseek-ai/example@1.0.0']}),'official')
  assert.equal(mcpPackageOrigin({command:'uvx',args:['mcp-example']}),'community')
  assert.equal(mcpPackageOrigin({command:'node',args:['./local.js','@deepseek-ai/example']}),null)
  assert.equal(mcpPackageOrigin({command:'npx',args:['-y','./project']}),null)
})
