/**
 * Electron 桌面增强补丁一键无损回滚工具（幂等 + SHA-256 校验）。
 *
 * 用法：
 *   node tools/unpatch-desktop.mjs
 *   node tools/unpatch-desktop.mjs --target <副本asar> --backup-dir <备份目录>
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultDesktopPaths, sha256File } from './patch-desktop.mjs'

const __filename = fileURLToPath(import.meta.url)

/**
 * 从备份目录无损恢复原版 `app.asar` 并验证 SHA-256 逐字节一致。
 */
export function unpatchDesktop(opts = {}) {
  const defaults = defaultDesktopPaths()
  const backupDir = path.resolve(opts.backupDir || defaults.backupDir)
  const stateFile = path.join(backupDir, 'patch-state.json')
  const backupAsar = path.join(backupDir, 'app.asar.orig')

  if (!fs.existsSync(backupAsar)) {
    throw new Error(`未找到原版备份文件: ${backupAsar}`)
  }

  const state = fs.existsSync(stateFile)
    ? JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    : {}
  const targetAsar = path.resolve(opts.asarPath || state.asarPath || defaults.asarPath)

  const backupHash = sha256File(backupAsar)
  if (state.originalSha256 && backupHash !== state.originalSha256) {
    throw new Error(`备份文件校验失败：期望 ${state.originalSha256}，实际 ${backupHash}`)
  }

  const tmpRestore = `${targetAsar}.dshws-restore-${process.pid}.tmp`
  fs.copyFileSync(backupAsar, tmpRestore)
  fs.renameSync(tmpRestore, targetAsar)

  const restoredHash = sha256File(targetAsar)
  if (restoredHash !== backupHash) {
    throw new Error(`回滚后哈希不一致：期望 ${backupHash}，实际 ${restoredHash}`)
  }

  return {
    ok: true,
    restoredAsar: targetAsar,
    sha256: restoredHash,
    verified: true,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = process.argv.slice(2)
  const targetIdx = args.indexOf('--target')
  const backupIdx = args.indexOf('--backup-dir')
  const res = unpatchDesktop({
    ...(targetIdx >= 0 && args[targetIdx + 1] ? { asarPath: args[targetIdx + 1] } : {}),
    ...(backupIdx >= 0 && args[backupIdx + 1] ? { backupDir: args[backupIdx + 1] } : {}),
  })
  console.log(JSON.stringify(res, null, 2))
}
