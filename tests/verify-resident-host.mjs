// Test the real foreground launcher, not the user's running primary process.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PassThrough } from 'node:stream'
import assert from 'node:assert/strict'
import { WorkspaceRegistry } from '../lib/registry.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { createModule } from '../lib/studio/portable.js'
import { residentState } from '../lib/studio/portable-resident.js'
import { run } from '../tools/studio-resident.mjs'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveDshInstall } from '../lib/paths.js'
const install=resolveDshInstall(), id='ws-standalone', model='opencode-chat/deepseek-v4.1-flash'
const home=process.argv[2]
if (home) {
  assert.equal(path.basename(home),'home'); assert.match(path.basename(path.dirname(home)),/^dshws-handoff-/)
  const primaryDir=path.join(path.dirname(home),'project'), profile=path.join(home,'profiles/desktop')
  fs.mkdirSync(primaryDir);fs.mkdirSync(profile,{recursive:true})
  fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({name:'mock-desktop',dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}))
  const registry=new WorkspaceRegistry({mainHome:home}), hostManager=new SpaceHostManager({registry,...install})
  registry.create({id,name:'Offline E2E',primaryDir,ledger:{autoInit:false},experienceMode:'studio',isolationMode:'isolated',isolationOptions:{initialCredentialsSnapshot:false,controlPlaneScope:'minimal'},models:{allowed:[model],defaultModel:model,subagentAllowedModels:[model]}})
  const portable=createModule({registry,mainHome:home,hostManager,isAdvanced:()=>true})
  const ui=(action,confirm)=>portable.dispatch({action,confirm,spaceId:id},{source:'ui'})
  try {
    await hostManager.start(id)
    const win=await ui('window'); assert.ok(win.url.startsWith(hostManager.getStatus(id).origin+'/?token='))
    await hostManager.stopAll()
    const preview=await ui('handoffPreview')
    assert.equal((await ui('handoff',preview.confirm)).resident,'reserved')
    await assert.rejects(hostManager.start(id),/locked/)
    console.log('Isolated staging host: authenticated window URL, stop and exclusive handoff PASS')
  } finally {portable.dispose();await hostManager.stopAll()}
} else {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'dshws-handoff-')), tempHome=path.join(tmp,'home')
  try {
    const proc=spawnSync(process.execPath,[fileURLToPath(import.meta.url),tempHome],{stdio:'inherit',windowsHide:true,timeout:120000})
    assert.equal(proc.status,0);assert.equal(residentState(tempHome,id),'reserved')
    const input=new PassThrough(),stop=()=>input.write(`STOP ${id}\n`)
    const watchdog=setTimeout(stop,45000)
    let claimed=false
    try {
      const out=await run(tempHome,id,install,input,line=>{
        if (/Ready:/.test(line)) {claimed=residentState(tempHome,id)==='claimed';stop()}
      },{noOpen:true})
      assert.ok(out.ready && claimed);assert.equal(residentState(tempHome,id),'none')
      console.log('Standalone: after staging process exit, actual DSH web ready, STOP and lock release PASS')
    } finally {clearTimeout(watchdog);input.end()}
  } finally {safeRemoveDir(tmp)}
}
