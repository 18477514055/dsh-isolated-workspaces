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
  parseTargetOptions,
  readAsarEntryUtf8,
  sha256File,
  stripPatchedSource,
} from '../tools/patch-desktop.mjs'
import { unpatchDesktop } from '../tools/unpatch-desktop.mjs'

const defaults = defaultDesktopPaths()
const backupOrig = path.join(defaults.backupDir, 'app.asar.orig')
const asarBak = `${defaults.asarPath}.bak`
const sourceAsarCandidate = [defaults.asarPath, backupOrig, asarBak].find((p) => {
  if (!fs.existsSync(p)) return false
  const pkg = JSON.parse(readAsarEntryUtf8(p, 'package.json'))
  return pkg.version === '0.3.0-rc.4' && !readAsarEntryUtf8(p, 'lib/main.js').includes('dsh-workspaces:desktop-patch:start')
})
assert.ok(sourceAsarCandidate, '未找到未适配的官方 rc.4 app.asar（含原版备份或 app.asar.bak）')

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-p4-patch-test-'))
const copyAsar = path.join(rootTmp, 'app.asar')
const backupDir = path.join(rootTmp, '_backup')

try {
  console.log('=== [1/5] 只读检测本机 Electron Fuse #4 与官方安装状态 ===')
  const st = checkDesktopPatchStatus()
  console.log('  Status:', JSON.stringify({ mode: st.mode, patched: st.patched, patchRevision: st.patchRevision, fuse: st.fuse }))
  assert.equal(st.fuse.checked, true)
  assert.equal(st.fuse.integrityEnabled, false, '0.3.0-rc.x Fuse #4 应为关闭(0)')

  console.log('=== [2/5] 复制 app.asar 副本并执行打补丁 + 幂等性校验 ===')
  const sourceAsar = sourceAsarCandidate
  fs.copyFileSync(sourceAsar, copyAsar)
  const origHash = sha256File(copyAsar)
  assert.throws(() => parseTargetOptions(['--target']))
  assert.throws(() => parseTargetOptions(['--target', '--backup-dir', backupDir]))
  assert.throws(() => parseTargetOptions(['--unknown-switch']))
  assert.throws(() => applyDesktopPatch({ asarPath: copyAsar, exePath: path.join(rootTmp, 'missing.exe'), backupDir }), /Fuse/)
  assert.equal(sha256File(copyAsar), origHash)
  const p1 = applyDesktopPatch({ asarPath: copyAsar, exePath: defaults.exePath, backupDir })
  assert.equal(p1.ok, true)
  assert.equal(p1.mode, 'asar')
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

  console.log('=== [3/5] 从补丁后 ASAR 抽出 main.js / preload-app.cjs 做真语法校验与随机文件完整性校验 ===')
  const patchedMain = readAsarEntryUtf8(copyAsar, 'lib/main.js')
  const patchedPre = readAsarEntryUtf8(copyAsar, 'lib/preload-app.cjs')
  const pkgJsonText = readAsarEntryUtf8(copyAsar, 'package.json')
  const pkgObj = JSON.parse(pkgJsonText)
  assert.equal(pkgObj.name, '@deepseek-ai/dsh-desktop', '重打包后其他未改文件偏移必须 100% 完好')
  assert.equal(pkgObj.version, '0.3.0-rc.4')
  assert.equal(stripPatchedSource(patchedMain), readAsarEntryUtf8(sourceAsar, 'lib/main.js'))
  assert.equal(stripPatchedSource(patchedPre, 'preload'), readAsarEntryUtf8(sourceAsar, 'lib/preload-app.cjs'))
  assert.ok(patchedMain.includes('await dshHall.boot()'))
  assert.ok(patchedMain.includes('this.options.hall?.()'))
  assert.ok(patchedMain.includes('dshHall?.policy()'))
  assert.ok(patchedMain.includes('dshHall.close(true)'))
  assert.ok(patchedMain.includes('dshHall?.mainEnv'))
  assert.ok(patchedPre.includes('dshHallShell'))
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
  console.log('✓ [3/5] 补丁后 main.js & preload-app.cjs 语法与 ASAR 结构校验 100% 通过')

  console.log('=== [4/5] 执行 ASAR 模式一键无损回滚并校验 SHA-256 逐字节还原 ===')
  const rb = unpatchDesktop({ asarPath: copyAsar, backupDir })
  assert.equal(rb.ok, true)
  assert.equal(rb.mode, 'asar')
  assert.equal(rb.verified, true)
  assert.equal(rb.sha256, origHash, '回滚后的 app.asar 必须与原版逐字节完全一致！')
  assert.equal(unpatchDesktop({ asarPath: copyAsar, backupDir }).alreadyClean, true)
  const changedTarget = path.join(rootTmp, 'newer.asar')
  fs.writeFileSync(changedTarget, 'not-the-patched-archive')
  assert.throws(() => unpatchDesktop({ asarPath: changedTarget, backupDir }), /ASAR/)
  assert.equal(fs.readFileSync(changedTarget, 'utf8'), 'not-the-patched-archive')
  console.log(`✓ [4/5] ASAR 一键回滚验证通过 (SHA-256=${rb.sha256.slice(0, 16)}...)`)

  console.log('=== [5/5] 解包目录 resources/app 模式打补丁 / 幂等 / Purge 共存回滚实测 ===')
  const unpackedCopy = path.join(rootTmp, 'unpacked-app')
  const unpackedBackup = path.join(rootTmp, '_backup-unpacked')
  fs.mkdirSync(path.join(unpackedCopy, 'lib'), { recursive: true })
  const cleanMain = readAsarEntryUtf8(copyAsar, 'lib/main.js')
  const cleanPre = readAsarEntryUtf8(copyAsar, 'lib/preload-app.cjs')
  const unpackedMainPath = path.join(unpackedCopy, 'lib', 'main.js')
  const unpackedPrePath = path.join(unpackedCopy, 'lib', 'preload-app.cjs')
  const manifestPath = path.join(unpackedCopy, 'package.json')
  fs.writeFileSync(unpackedMainPath, cleanMain, 'utf8')
  fs.writeFileSync(unpackedPrePath, cleanPre, 'utf8')
  const origMainSha = sha256File(unpackedMainPath)
  const origPreSha = sha256File(unpackedPrePath)
  fs.writeFileSync(manifestPath, JSON.stringify({ ...pkgObj, version: '0.3.0-rc.5' }))
  assert.throws(() => applyDesktopPatch({ appDir: unpackedCopy, backupDir: unpackedBackup }), /rc\.4/)
  assert.equal(sha256File(unpackedMainPath), origMainSha)
  assert.equal(sha256File(unpackedPrePath), origPreSha)
  fs.writeFileSync(manifestPath, pkgJsonText)

  const u1 = applyDesktopPatch({ asarPath: unpackedCopy, exePath: defaults.exePath, backupDir: unpackedBackup })
  assert.equal(u1.ok, true)
  assert.equal(u1.mode, 'unpacked')
  assert.equal(u1.alreadyPatched, false)

  const u2 = applyDesktopPatch({ asarPath: unpackedCopy, exePath: defaults.exePath, backupDir: unpackedBackup })
  assert.equal(u2.ok, true)
  assert.equal(u2.mode, 'unpacked')
  assert.equal(u2.alreadyPatched, true)

  const uStatus = checkDesktopPatchStatus({ asarPath: unpackedCopy, exePath: defaults.exePath })
  assert.equal(uStatus.mode, 'unpacked')
  assert.equal(uStatus.patched, true)

  // 无外部修改时，unpatchDesktop 应逐字节恢复原版
  const urb1 = unpatchDesktop({ asarPath: unpackedCopy, backupDir: unpackedBackup })
  assert.equal(urb1.ok, true)
  assert.equal(urb1.mode, 'unpacked')
  assert.equal(urb1.files['lib/main.js'].strategy, 'backup-restore')
  assert.equal(sha256File(unpackedMainPath), origMainSha, '解包模式回滚后 lib/main.js 应与原版逐字节一致')
  assert.equal(sha256File(unpackedPrePath), origPreSha, '解包模式回滚后 lib/preload-app.cjs 应与原版逐字节一致')

  // 模拟 Purge 在本插件之后叠加了补丁：unpatchDesktop 应走 marker-strip 仅摘除本插件标记块，保留 Purge 改动
  applyDesktopPatch({ asarPath: unpackedCopy, exePath: defaults.exePath, backupDir: unpackedBackup })
  const purgeMarker = '\n/* [dsh-purge] simulated external patch */\n'
  fs.appendFileSync(unpackedMainPath, purgeMarker, 'utf8')
  const urb2 = unpatchDesktop({ asarPath: unpackedCopy, backupDir: unpackedBackup })
  assert.equal(urb2.ok, true)
  assert.equal(urb2.files['lib/main.js'].strategy, 'marker-strip')
  const afterCoexistUnpatch = fs.readFileSync(unpackedMainPath, 'utf8')
  assert.ok(afterCoexistUnpatch.includes('[dsh-purge] simulated external patch'), '回滚不得覆盖 Purge 外部补丁')
  assert.ok(!afterCoexistUnpatch.includes('dsh-workspaces:desktop-patch:start'), '本插件补丁块必须完全摘除')
  assert.equal(afterCoexistUnpatch, cleanMain + purgeMarker)
  console.log('✓ [5/5] 解包目录模式打补丁 / 幂等 / 逐字节回滚 / Purge 共存回滚全部通过')

  console.log('\n🎉 P4 Electron WebContentsView 补丁与无损回滚 5/5 项副本实测全部 PASS！')
} finally {
  safeRemoveDir(rootTmp)
}
