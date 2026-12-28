import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {createLinkRepair} from '../lib/desktop-repair.js'
import {inspectDesktopHealth} from '../lib/desktop-health.js'
import {officialMcp} from '../lib/connector-official.js'
import {restoreMainBackup} from '../lib/main-rescue.js'

const j=path.join,read=f=>fs.readFileSync(f,'utf8')
function init(t){
  const home=fs.realpathSync.native(fs.mkdtempSync(j(os.tmpdir(),'desk-repair-')))
  t.after(()=>safeRemoveDir(home))
  const profile=j(home,'profiles/desktop'),nm=j(profile,'node_modules'),files=[j(profile,'pnpm-lock.yaml'),j(nm,'.pnpm/lock.yaml')]
  fs.mkdirSync(j(nm,'.pnpm'),{recursive:true})
  const dependencies={}
  let text="lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n"
  for(const name of ['alpha','beta']){
    const src=j(home,'new',name);fs.mkdirSync(src,{recursive:true});fs.writeFileSync(j(src,'package.json'),JSON.stringify({name,version:'1.0.0'}))
    fs.symlinkSync(src,j(nm,name),'junction');dependencies[name]='link:../../new/'+name
    text+=`      ${name}:\n        specifier: link:../../old/${name} # keep\n        version: link:../../old/${name}\n`
  }
  fs.writeFileSync(j(profile,'package.json'),JSON.stringify({dependencies,dsh:{profile:{bundles:[]}}}))
  for(const f of files)fs.writeFileSync(f,text)
  return {home,profile,nm,files,text,service:createLinkRepair(home)}
}
test('lock repair: individual approval, no replay, exact scalar edits, no resurrecting stale snapshot',t=>{
  const {home,files,text,service}=init(t)
  const single=service.preview('local',['alpha']);assert.equal(single.count,4)
  const request={...single,confirmed:true};const res=service.apply('local',request)
  assert.throws(()=>service.apply('local',request))
  for(const f of files)assert.equal(read(f),text.replaceAll('old/alpha','new/alpha'))
  assert.equal(read(j(home,'workspace-install-backups',res.backupId,'1-pnpm-lock.yaml.bak')),text)
  service.apply('local',{...service.preview('local'),confirmed:true});assert(inspectDesktopHealth(home).ok)
  const dest=j(home,'workspace-install-backups','main-rescue-stale');fs.mkdirSync(dest)
  for(const f of ['pnpm-lock.yaml','modules-lock.yaml'])fs.writeFileSync(j(dest,f),text)
  assert.throws(()=>restoreMainBackup({mainHome:home,backupId:'workspace-install-backups/main-rescue-stale'}))
  for(const f of files)assert.equal(read(f),text.replaceAll('/old/','/new/'))
})
test('lock repair: recheck the caller, live bytes, and physical junction',t=>{
  const {service,files,nm}=init(t)
  assert.throws(()=>service.apply('other',{...service.preview('local'),confirmed:true}))
  assert.throws(()=>service.apply('local',service.preview('local')))
  const req={...service.preview('local'),confirmed:true};fs.appendFileSync(files[0],'# external\n')
  assert.throws(()=>service.apply('local',req));assert(read(files[0]).includes('# external'))
  fs.unlinkSync(j(nm,'alpha'));assert.throws(()=>service.preview('local',['alpha']))
})
test('lock repair: failure on second rename restores first file exactly',t=>{
  const {service,files,text,profile}=init(t),req={...service.preview('me'),confirmed:true}
  assert.equal(req.count,8);const rename=fs.renameSync;let injected=false
  try{fs.renameSync=(a,b)=>{if(b===files[1]){injected=true;throw Error('injected')}return rename(a,b)}
    assert.throws(()=>service.apply('me',req),/injected/)
  }finally{fs.renameSync=rename}
  assert(injected);assert(!fs.existsSync(j(profile,'lock')));for(const f of files)assert.equal(read(f),text)
})
test('official bundle selection is not evidence of runtime registration',async()=>{
  const names=['a','b','c','d','e','f']
  const bundles=[[{}],[{entryId:'redact'}],[{}, {entryId:'redact'}],[],[],[]].map((rows,i)=>({name:names[i],rows,enabled:i!==4,error:i===5?'redact':undefined}))
  const r=await officialMcp({pluginManager:{listBundles:async()=>bundles}},{action:'bundle-status',names})
  assert.deepEqual(r.items.map(i=>i.status),['unregistered','registered','partial','unknown','disabled','failed']);assert(!JSON.stringify(r).includes('redact'))
})
