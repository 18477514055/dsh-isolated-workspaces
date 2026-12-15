/**
 * P4 桌面 WebContentsView 补丁副本实测脚本（绝对不碰真实官方安装！）。
 *
 * 测试步骤：
 * 1. 只读检测本机安装版 Fuse #4 与未打补丁状态；
 * 2. 拷贝真实 243MB `app.asar` 到 `$env:TEMP\dsh-ws-p4-patch-test-*` 隔离副本；
 * 3. 对副本执行 `applyDesktopPatch()` → 校验幂等性（二次运行返回 alreadyPatched: true）；
 * 4. 从补丁后副本 ASAR 抽回 `lib/main.js` 和 `lib/preload-app.cjs`，真跑 `node --check` 验证语法 100% 合法，
 *    并抽查一个未改文件（`package.json`）确认重打包偏移无损坏；
 * 5. 对副本执行 `unpatchDesktop()` → 校验回滚后 SHA-256 与原版 `app.asar` 逐字节完全一致；
 * 6. 彻底清理临时副本目录。
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { safeRemoveDir } from '../lib/fs-utils.js'
import {
  applyDesktopPatch,
  checkDesktopPatchStatus,
  defaultDesktopPaths,
  readAsarEntryUtf8,
  sha256File,
} from '../tools/patch-desktop.mjs'
import { unpatchDesktop } from '../tools/unpatch-desktop.mjs'

const defaults = defaultDesktopPaths()
assert.ok(fs.existsSync(defaults.asarPath), '未找到本机官方 app.asar')

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-p4-patch-test-'))
const copyAsar = path.join(rootTmp, 'app.asar')
const backupDir = path.join(rootTmp, '_backup')

try {
  console.log('=== [1/4] 只读检测本机 Electron Fuse #4 与官方 app.asar 状态 ===')
  const st = checkDesktopPatchStatus()
  console.log('  Fuse check:', JSON.stringify(st.fuse))
  assert.equal(st.fuse.checked, true)
  assert.equal(st.fuse.integrityEnabled, false, '0.3.0-rc.1 Fuse #4 应为关闭(0)')

  console.log('=== [2/4] 复制 app.asar 副本并执行打补丁 + 幂等性校验 ===')
  const backupOrig = path.join(defaults.backupDir, 'app.asar.orig')
  const sourceAsar = st.patched && fs.existsSync(backupOrig) ? backupOrig : defaults.asarPath
  fs.copyFileSync(sourceAsar, copyAsar)
  const origHash = sha256File(copyAsar)
  const p1 = applyDesktopPatch({ asarPath: copyAsar, exePath: defaults.exePath, backupDir })
  assert.equal(p1.ok, true)
  assert.equal(p1.alreadyPatched, false)
  assert.equal(p1.originalSha256, origHash)
  assert.notEqual(p1.patchedSha256, origHash)

  // 二次打补丁必须幂等跳过
  const p2 = applyDesktopPatch({ asarPath: copyAsar, exePath: defaults.exePath, backupDir })
  assert.equal(p2.ok, true)
  assert.equal(p2.alreadyPatched, true)

  // --force 原地升级补丁必须干净剥离后重打且语法与原备份哈希完整
  const p3 = applyDesktopPatch({ asarPath: copyAsar, exePath: defaults.exePath, backupDir, force: true })
  assert.equal(p3.ok, true)
  assert.equal(p3.alreadyPatched, false)
  assert.equal(p3.upgradedFromPrevious, true)
  assert.equal(p3.originalSha256, origHash)

  console.log('=== [3/4] 从补丁后 ASAR 抽出 main.js / preload-app.cjs 做真语法校验与随机文件完整性校验 ===')
  const patchedMain = readAsarEntryUtf8(copyAsar, 'lib/main.js')
  const patchedPre = readAsarEntryUtf8(copyAsar, 'lib/preload-app.cjs')
  const pkgJsonText = readAsarEntryUtf8(copyAsar, 'package.json')
  const pkgObj = JSON.parse(pkgJsonText)
  assert.equal(pkgObj.name, '@deepseek-ai/dsh-desktop', '重打包后其他未改文件偏移必须 100% 完好')
  assert.ok(patchedMain.includes('dsh-workspaces:tabs:open'))
  assert.ok(patchedMain.includes('__dshWorkspacesTrayMenu(this)'))
  assert.ok(patchedMain.includes('dsh-workspaces:tray:update-spaces'))
  assert.ok(patchedPre.includes('dshWorkspaceTabs'))
  assert.ok(patchedPre.includes('updateTraySpaces'))
  assert.ok(patchedPre.includes('onTrayAction'))

  // 用 Node 真跑 --check 验证注入后的 main.js (ESM) 与 preload-app.cjs (CJS) 均无任何语法错误！
  const mainCheckFile = path.join(rootTmp, 'check-main.mjs')
  const preCheckFile = path.join(rootTmp, 'check-preload.cjs')
  fs.writeFileSync(mainCheckFile, patchedMain, 'utf8')
  fs.writeFileSync(preCheckFile, patchedPre, 'utf8')
  const rMain = spawnSync(process.execPath, ['--check', mainCheckFile], { encoding: 'utf8' })
  assert.equal(rMain.status, 0, `补丁后 main.js 语法校验失败: ${rMain.stderr}`)
  const rPre = spawnSync(process.execPath, ['--check', preCheckFile], { encoding: 'utf8' })
  assert.equal(rPre.status, 0, `补丁后 preload-app.cjs 语法校验失败: ${rPre.stderr}`)
  console.log('✓ [3/4] 补丁后 main.js & preload-app.cjs 语法与 ASAR 结构校验 100% 通过')

  console.log('=== [4/4] 执行一键无损回滚并校验 SHA-256 逐字节还原 ===')
  const rb = unpatchDesktop({ asarPath: copyAsar, backupDir })
  assert.equal(rb.ok, true)
  assert.equal(rb.verified, true)
  assert.equal(rb.sha256, origHash, '回滚后的 app.asar 必须与原版逐字节完全一致！')
  console.log(`✓ [4/4] 一键回滚验证通过 (SHA-256=${rb.sha256.slice(0, 16)}...)`)

  console.log('\n🎉 P4 Electron WebContentsView 补丁与无损回滚 4/4 项副本实测全部 PASS！')
} finally {
  safeRemoveDir(rootTmp)
}
