// Foreground owner, started by the operator *after* closing the primary host.
// No PID adoption, task scheduling, credential copying, or profile regeneration.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { resolveDshInstall } from '../lib/paths.js'
import { claim, inspectResident } from '../lib/studio/portable-resident.js'
import { check, readJson } from '../lib/studio/portable-files.js'

export async function run(home, id, install = resolveDshInstall(), input = process.stdin, log = console.log, {noOpen = false} = {}) {
  const {reservation, release} = claim(home, id)
  let started = false, ended = false
  try {
    let exited = false
    // Signal 0 only checks existence. Unknown owner or PID reuse => do not run.
    try { process.kill(reservation.host, 0) } catch (error) { exited = error.code === 'ESRCH' }
    check(exited, '主进程尚未退出或状态未知 / Primary host still present')
    const reg = readJson(path.join(home,'plugin-data','dsh-isolated-workspaces','registry.json'), 32 * 1024 * 1024)
    const space = reg?.spaces?.[id]
    check(space?.id === id, 'Workspace missing')
    const {stamp, spaceHome, cwd} = inspectResident(home,space)
    check(stamp === reservation.stamp, 'Profile changed; cancel and reserve again')
    const {executablePath, dshBinPath, installAnchor} = install
    check(executablePath && dshBinPath && installAnchor, 'DSH installation missing; check the installation anchor')
    const env = {}
    for (const key of ['PATH','SystemRoot','WINDIR','ComSpec','TEMP','TMP','TMPDIR','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','LANG','DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR']) {
      if (process.env[key]) env[key] = process.env[key]
    }
    Object.assign(env, {
      ELECTRON_RUN_AS_NODE:'1', DSH_HOME:spaceHome, DSH_AGENTS_HOME:path.join(spaceHome,'.agents'), DSH_PROFILE:'web',
      DSH_WORKSPACE_ID:id, DSH_WORKSPACES_SPACE_ID:id, DSH_MAIN_HOME:home, DSH_WORKSPACES_MAIN_HOME:home,
      DSH_INSTALL_ANCHOR:installAnchor, DSH_WORKSPACES_MODE:'space', DSH_WORKSPACES_ISOLATION:'isolated',
      DSH_WORKSPACES_CONTROL_SCOPE:'minimal',
    })
    // Leave opening the local, authenticated window to the official CLI. Never
    // forward stdout/stderr: both may contain login URLs or plugin credentials.
    const child = spawn(executablePath, ['--expose-internals',dshBinPath,'--profile','web',...(noOpen ? ['--no-open'] : []),'--host','127.0.0.1','--port','0'],
      {cwd, env, stdio:['ignore','pipe','ignore'], windowsHide:true})
    let buf = '', ready = false
    child.stdout.on('data', chunk => {
      if (ready) return
      buf = (buf+chunk).slice(-8192)
      if (/dsh web:\s*http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/.test(buf)) {
        ready = true
        buf = ''
        log(`已收到本机 Host 就绪信号 / Ready: ${id}. Check tasks before typing STOP ${id}`)
      }
    })
    const lines = createInterface({input, terminal:false})
    lines.on('line', line => {
      if (line === `STOP ${id}` && started && !ended) child.kill('SIGTERM')
    })
    try {
      return await new Promise((resolve,reject) => {
        child.once('spawn', () => { started = true; log(`启动中 / Starting: ${id}. STOP ${id} to exit.`) })
        child.on('error', () => { if (!started) reject(Error('Host launch failed')); else log('Host signal failed; lock retained') })
        child.once('exit', (code,signal) => {
          ended = true
          resolve({ready, code, signal})
        })
      })
    } finally { lines.close() }
  } finally {
    if (!started || ended) release(ended)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [home,id,flag,...extra] = process.argv.slice(2)
    check(flag === '--run' && !extra.length, 'Usage: node studio-resident.mjs MAIN_HOME SPACE_ID --run')
    const result = await run(home,id)
    console.log('Host exited:', result.code ?? result.signal)
    process.exitCode = result.ready && (result.code === 0 || result.signal === 'SIGTERM') ? 0 : 1
  } catch (error) {
    console.error(error.code || error.message)
    process.exitCode = 1
  }
}
