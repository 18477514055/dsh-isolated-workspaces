/**
 * P4 桌面 v6 单行尾钩 + 纯内存 AST 织入与无损回滚实测脚本（绝对不碰真实官方安装！）。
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
import { weaveMainJsSource } from '../lib/hall/v6-weaver.js'
import { BEGIN, BYPASS_HOOK_DATA_URL, REVISION } from '../lib/hall/desktop-patch.js'

const defaults = defaultDesktopPaths()
const backupOrig = path.join(defaults.backupDir, 'app.asar.orig')
const asarBak = `${defaults.asarPath}.bak`
const sourceAsarCandidate = [defaults.asarPath, backupOrig, asarBak].find((p) => {
  if (!fs.existsSync(p)) return false
  const pkg = JSON.parse(readAsarEntryUtf8(p, 'package.json'))
  return ['0.3.0-rc.4', '0.3.0-rc.5'].includes(pkg.version) && !readAsarEntryUtf8(p, 'lib/main.js').includes('dsh-workspaces:desktop-patch:start')
})
assert.ok(sourceAsarCandidate, '未找到未适配的官方 rc.4/rc.5 app.asar（含原版备份或 app.asar.bak）')

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-p4-patch-test-'))
const copyAsar = path.join(rootTmp, 'app.asar')
const backupDir = path.join(rootTmp, '_backup')

try {
  console.log('=== [1/5] 只读检测本机 Electron Fuse #4 与官方安装状态 ===')
  const st = checkDesktopPatchStatus()
  console.log('  Status:', JSON.stringify({ mode: st.mode, patched: st.patched, patchRevision: st.patchRevision, fuse: st.fuse }))
  assert.equal(st.fuse.checked, true)
  assert.equal(st.fuse.integrityEnabled, false, '0.3.0-rc.x Fuse #4 应为关闭(0)')

  console.log('=== [2/5] 复制 app.asar 副本并执行 v6 单行尾钩打补丁 + 幂等性校验 ===')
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
  assert.equal(p1.patchRevision, REVISION)
  assert.equal(p1.alreadyPatched, false)
  assert.equal(p1.originalSha256, origHash)
  assert.notEqual(p1.patchedSha256, origHash)

  const p2 = applyDesktopPatch({ asarPath: copyAsar, exePath: defaults.exePath, backupDir })
  assert.equal(p2.ok, true)
  assert.equal(p2.alreadyPatched, true)

  const p3 = applyDesktopPatch({ asarPath: copyAsar, exePath: defaults.exePath, backupDir, force: true })
  assert.equal(p3.ok, true)
  assert.equal(p3.alreadyPatched, false)
  assert.equal(p3.upgradedFromPrevious, true)
  assert.equal(p3.originalSha256, origHash)

  console.log('=== [3/5] 校验 ASAR 单行尾钩、preload-app.cjs 零改动、以及实时 AST 织入语法校验 ===')
  const patchedMain = readAsarEntryUtf8(copyAsar, 'lib/main.js')
  const patchedPre = readAsarEntryUtf8(copyAsar, 'lib/preload-app.cjs')
  const origMain = readAsarEntryUtf8(sourceAsar, 'lib/main.js')
  const origPre = readAsarEntryUtf8(sourceAsar, 'lib/preload-app.cjs')
  const pkgJsonText = readAsarEntryUtf8(copyAsar, 'package.json')
  const pkgObj = JSON.parse(pkgJsonText)
  assert.equal(pkgObj.name, '@deepseek-ai/dsh-desktop', '重打包后 package.json 必须原封不动')
  assert.equal(patchedPre, origPre, 'v6 必须保证官方 preload-app.cjs 零字节改动')
  assert.equal(patchedMain.split(BEGIN).length, 2, 'v6 必须在 main.js 仅写入唯一 1 处尾钩')
  assert.equal(stripPatchedSource(patchedMain, 'main'), origMain)
  assert.ok(patchedMain.includes('dsh-workspaces-patch-rev:6'))
  assert.ok(patchedMain.includes('v6-boot.js'))

  // 语法校验：磁盘单行尾钩 main.js + 内存 AST 织入后的 hall/bypass 两版 main.js
  const wovenHall = weaveMainJsSource(origMain, { mode: 'hall', bypassHookDataUrl: BYPASS_HOOK_DATA_URL })
  const wovenBypass = weaveMainJsSource(origMain, { mode: 'bypass', bypassHookDataUrl: BYPASS_HOOK_DATA_URL })
  for (const [label, code] of [['disk-tail', patchedMain], ['woven-hall', wovenHall.source], ['woven-bypass', wovenBypass.source]]) {
    const f = path.join(rootTmp, `check-${label}.mjs`)
    fs.writeFileSync(f, code, 'utf8')
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' })
    assert.equal(r.status, 0, `${label} 语法校验失败: ${r.stderr}`)
  }
  console.log('✓ [3/5] v6 磁盘单行尾钩、preload 零改动及内存 AST 织入（hall/bypass）语法校验 100% 通过')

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

  console.log('=== [5/5] 解包目录 resources/app 模式打补丁 / 未来版本免锁 / 深度补丁共存 / 无损回滚实测 ===')
  const unpackedCopy = path.join(rootTmp, 'unpacked-app')
  const unpackedBackup = path.join(rootTmp, '_backup-unpacked')
  fs.mkdirSync(path.join(unpackedCopy, 'lib'), { recursive: true })
  const unpackedMainPath = path.join(unpackedCopy, 'lib', 'main.js')
  const unpackedPrePath = path.join(unpackedCopy, 'lib', 'preload-app.cjs')
  const manifestPath = path.join(unpackedCopy, 'package.json')
  fs.writeFileSync(unpackedMainPath, origMain, 'utf8')
  fs.writeFileSync(unpackedPrePath, origPre, 'utf8')
  fs.writeFileSync(manifestPath, JSON.stringify({ ...pkgObj, version: '0.3.0-rc.9' }))
  const origMainSha = sha256File(unpackedMainPath)
  const origPreSha = sha256File(unpackedPrePath)

  // v6 取消死版本号锁：未来兼容 AST 的 rc.9 无需改白名单直接通过
  const u1 = applyDesktopPatch({ asarPath: unpackedCopy, exePath: defaults.exePath, backupDir: unpackedBackup })
  assert.equal(u1.ok, true)
  assert.equal(u1.mode, 'unpacked')
  assert.equal(u1.alreadyPatched, false)
  assert.equal(sha256File(unpackedPrePath), origPreSha, '解包模式 preload-app.cjs 必须零修改')

  const u2 = applyDesktopPatch({ asarPath: unpackedCopy, exePath: defaults.exePath, backupDir: unpackedBackup })
  assert.equal(u2.ok, true)
  assert.equal(u2.alreadyPatched, true)

  // 模拟 Purge 等深度补丁在我们之后修改了 main.js 与 preload-app.cjs：v6 仍应报 ready 共存，绝不报 conflict！
  const purgeMarker = '/* [dsh-purge] simulated external patch */\n'
  fs.writeFileSync(unpackedMainPath, purgeMarker + fs.readFileSync(unpackedMainPath, 'utf8'), 'utf8')
  fs.writeFileSync(unpackedPrePath, origPre + '\n// external preload mod\n', 'utf8')
  const coexStatus = checkDesktopPatchStatus({ asarPath: unpackedCopy, exePath: defaults.exePath, backupDir: unpackedBackup })
  assert.equal(coexStatus.state, 'ready', '叠加外部深度补丁后必须保持 ready 共存而非 conflict')
  assert.equal(coexStatus.coexistingExternal, true)

  // 卸载应走 marker-strip 仅剥离 1 处尾钩，100% 保留外部补丁对 main.js 和 preload-app.cjs 的改动
  const urb = unpatchDesktop({ asarPath: unpackedCopy, exePath: defaults.exePath, backupDir: unpackedBackup })
  assert.equal(urb.ok, true)
  assert.equal(urb.files['lib/main.js'].strategy, 'marker-strip')
  assert.equal(fs.readFileSync(unpackedMainPath, 'utf8'), purgeMarker + origMain)
  assert.equal(fs.readFileSync(unpackedPrePath, 'utf8'), origPre + '\n// external preload mod\n')
  console.log('✓ [5/5] 解包模式打补丁 / 未来版本自动兼容 / 深度补丁共存 ready / 零损保留卸载全部通过')

  console.log('\n🎉 P4 桌面 v6 单行尾钩 + 纯内存 AST 织入 5/5 项副本实测全部 PASS！')
} finally {
  safeRemoveDir(rootTmp)
}
