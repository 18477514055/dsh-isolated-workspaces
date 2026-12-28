import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { saveMainCompanions,readMainCompanions } from '../lib/companion-settings.js'
import { loadExternalToolGroupMap,readExternalToolGateTemplates } from '../lib/tool-gate-bridge.js'
import { scanInventory } from '../lib/resource-inventory.js'
import { installFixture } from './companion-fixture.mjs'
const axis='dsh-session-axis', legacy='dsh-session-hub', ledger='dsh-ledger-memory'
const policy=(hub='off',ledger='off')=>({outbound:'manage',features:{hub,ledger,context:true}})
function put(file,data){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data))}
const text=file=>fs.readFileSync(file,'utf8')
function setup(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'main-companions-')))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const dir=path.join(home,'profiles','desktop'),file=path.join(dir,'package.json')
  const locks=['pnpm-lock.yaml','node_modules/.pnpm/lock.yaml'].map(s=>path.join(dir,s))
  for(const lock of locks)put(lock,'unrelated: unchanged\r\n')
  const pkg={name:'desktop',dependencies:{[legacy]:'0.1.0',[axis]:'2.4.0',[ledger]:'1.10.0'},dsh:{profile:{bundles:[legacy,'native']},other:'keep'},unrelated:['value']}
  put(file,JSON.stringify(pkg,null,2).replaceAll('\n','\r\n')+'\r\n')
  put(path.join(dir,'node_modules',legacy,'package.json'),{name:legacy,version:'0.1.0'})
  const read=()=>readMainCompanions(home,policy('external','external'))
  return {home,dir,file,locks,pkg,read}
}
test('initial save keeps unrelated native plugins and never upgrades an unverified namesake',t=>{
  const {home,dir,file,read}=setup(t),raw=text(file)
  assert.deepEqual(read(),policy())
  const token={ok:true}
  assert.equal(saveMainCompanions(home,read(),policy(),()=>token),token)
  assert.throws(()=>saveMainCompanions(home,read(),policy('external'),()=>assert.fail()),/Verified companion/)
  assert.equal(text(file),raw);assert.ok(!fs.existsSync(path.join(dir,'lock')))
  put(path.join(home,'plugin-data',legacy,'gate/catalog.json'),{plugins:{other:{tools:['notOurs']}}})
  put(path.join(home,'plugin-data',legacy,'prompts/prompts.json'),{items:[{n:1,text:'other'}]})
  assert.equal(loadExternalToolGroupMap(home).notOurs,undefined)
  assert.ok(!scanInventory({mainHome:home}).rows.some(r=>r.kind==='prompt'))
})
test('toggle only bundles, preserve both lockfiles and third party; rollback failed policy save',t=>{
  const {home,dir,file,read,pkg,locks}=setup(t)
  installFixture(home,'axis','desktop');installFixture(home,'ledger','desktop')
  const raw=text(file),enabled=policy('external','external'),one=policy('off','external')
  const result={saved:true}
  assert.equal(saveMainCompanions(home,read(),enabled,()=>{assert.ok(fs.existsSync(path.join(dir,'lock')));return result}),result)
  assert.deepEqual(read(),enabled)
  assert.deepEqual(JSON.parse(text(file)),{...pkg,dsh:{...pkg.dsh,profile:{bundles:[legacy,'native',axis,ledger]}}})
  const changed=text(file)
  assert.throws(()=>saveMainCompanions(home,read(),one,()=>{throw Error('policy failed')}),/policy failed/)
  assert.equal(text(file),changed)
  const failure={ok:false};assert.equal(saveMainCompanions(home,read(),one,()=>failure),failure);assert.equal(text(file),changed)
  saveMainCompanions(home,read(),one,()=>true);assert.deepEqual(read(),one)
  saveMainCompanions(home,read(),policy(),()=>true);assert.equal(text(file),raw)
  for(const lock of locks) assert.equal(text(lock),'unrelated: unchanged\r\n')
})
test('respect native overrides, lock and missing proof before changing desktop bundles',t=>{
  const {home,dir,file,read}=setup(t), raw=text(file)
  installFixture(home,'axis','desktop')
  const patch=path.join(dir,'cordis.patch.yml'),lock=path.join(dir,'.hall-update.lock')
  const enable=()=>saveMainCompanions(home,read(),policy('external'),()=>assert.fail())
  put(patch,`- id: ${axis}\n  disabled: true\n`);assert.throws(enable,/native plugin/)
  fs.unlinkSync(patch);put(lock,'busy');assert.throws(enable,/busy/);fs.unlinkSync(lock)
  put(path.join(home,'plugin-data',legacy,'config.json'),{})
  assert.throws(enable,/Legacy/);assert.equal(text(file),raw)
})
test('gate templates, grouping and prompt metadata use only the verified active Axis',t=>{
  const {home,read}=setup(t)
  installFixture(home,'axis','desktop')
  saveMainCompanions(home,read(),policy('external'),()=>true)
  const data=path.join(home,'plugin-data',axis)
  put(path.join(data,'gate/catalog.json'),{plugins:{demo:{tools:['sample']}}})
  put(path.join(data,'gate/templates.json'),{templates:{a:{name:'A',groups:['plugin:demo']}}})
  put(path.join(data,'prompts/prompts.json'),{items:[{n:1,text:'not in public inventory'}]})
  assert.equal(loadExternalToolGroupMap(home).sample,'plugin:demo')
  assert.equal(readExternalToolGateTemplates(home)[0].source,axis)
  const prompts=()=>scanInventory({mainHome:home}).rows.filter(r=>r.kind==='prompt')
  assert.equal(prompts().length,1);assert.ok(!JSON.stringify(prompts()).includes('not in public inventory'))
  saveMainCompanions(home,read(),policy(),()=>true)
  assert.equal(prompts().length,0);assert.equal(loadExternalToolGroupMap(home).sample,undefined)
})
