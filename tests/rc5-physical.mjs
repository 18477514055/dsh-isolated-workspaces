import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {defaultDesktopPaths, inspectPatchHealth, checkDesktopPatchStatus} from '../lib/hall/patch-health.js'
const status=await inspectPatchHealth(), direct=checkDesktopPatchStatus()
const {state,layout,version,details}=status
console.log({runtime:process.versions.electron||'node',state,layout,version,details})
assert.ok(['missing','ready','outdated','conflict','unknown'].includes(state))
assert.equal(direct.state,state)
assert.equal(direct.layout,layout)
if(layout==='asar')assert.match(version,/^\d+\.\d+\.\d+/)
// The desktop runtime presents a packed archive as a directory. Both runtimes
// must still report the same physical layout, version and patch state.
if(!process.versions.electron&&existsSync(defaultDesktopPaths().exePath)){
  const p=spawnSync(defaultDesktopPaths().exePath,[import.meta.filename],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},stdio:'inherit',windowsHide:true,timeout:25000})
  assert.equal(p.status,0)
}
