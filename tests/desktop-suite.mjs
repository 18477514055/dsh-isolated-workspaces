// npm run test:desktop — Windows 验收。使用子进程退出码，避免 GUI 程序提前返回假绿。
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { resolveDshInstall } from '../lib/paths.js'

if (process.platform !== 'win32') throw new Error('Windows ACL 测试需要 Windows 桌面环境')
const { executablePath } = resolveDshInstall()
if (!executablePath || !process.env.npm_execpath) throw new Error('需要 DSH 桌面安装及 npm run test:desktop')
function run(cmd, args, env = process.env) {
  const result = spawnSync(cmd, args, { env, stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${args.at(-1)} 失败: ${result.signal ?? result.status}`)
}
let checked = 0
for (const dir of ['lib', 'tests', 'tools']) {
  for (const file of readdirSync(dir).filter(f => /\.m?js$/.test(f))) {
    run(process.execPath, ['--check', `${dir}/${file}`])
    checked++
  }
}
console.log(`语法检查 ${checked} 项通过`)
run(process.execPath, [process.env.npm_execpath, 'test'])
run(process.execPath, ['--test', 'tests/client-panels.mjs'])
run(process.execPath, ['tests/p4-patch-dryrun.mjs'])
for (const file of ['p1-verify', 'template-e2e', 'v2-independent-dsh', 'main-orchestrator', 'team-orchestration', 'p5-full-e2e']) {
  console.log(`Electron: ${file}`)
  run(executablePath, [`tests/${file}.mjs`], { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_WS_REQUIRE_SCHEMA: '1' })
}
console.log('Desktop suite PASS')
