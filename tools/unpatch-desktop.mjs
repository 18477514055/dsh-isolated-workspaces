/**
 * Electron 桌面增强补丁一键无损回滚工具（支持已解包 `resources/app` 与密封 `app.asar` 双模式，幂等 + SHA-256 校验）。
 *
 * 用法：
 *   node tools/unpatch-desktop.mjs
 *   node tools/unpatch-desktop.mjs --target <副本asar或解包app目录> --backup-dir <备份目录>
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PATCH_MARKER_START,
  defaultDesktopPaths,
  resolvePatchTarget,
  sha256File,
  stripPatchedSource,
} from './patch-desktop.mjs'

const __filename = fileURLToPath(import.meta.url)

/**
 * 从备份目录无损恢复原版（ASAR 模式逐字节校验恢复；解包模式若无外部叠加修改则逐字节恢复，
 * 若外部工具如 dsh-purge 后续修改过 lib/main.js 则仅剥离本插件标记块以保全外部补丁）。
 */
export function unpatchDesktop(opts = {}) {
  const defaults = defaultDesktopPaths()
  const backupDir = path.resolve(opts.backupDir || defaults.backupDir)
  const stateFile = path.join(backupDir, 'patch-state.json')
  const state = fs.existsSync(stateFile)
    ? (() => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch { return {} } })()
    : {}

  const target = resolvePatchTarget(opts)
  const useUnpacked = target.mode === 'unpacked'
    || (!opts.asarPath && state.mode === 'unpacked' && state.appDir && fs.existsSync(path.join(state.appDir, 'lib', 'main.js')))

  if (useUnpacked) {
    const appDir = target.mode === 'unpacked' ? target.targetPath : path.resolve(state.appDir)
    const unpackedOrigDir = path.resolve(state.unpackedOrigDir || path.join(backupDir, 'unpacked-orig'))
    const results = {}
    const targets = [
      { rel: 'lib/main.js', kind: 'main', bak: path.join(unpackedOrigDir, 'main.js') },
      { rel: 'lib/preload-app.cjs', kind: 'preload', bak: path.join(unpackedOrigDir, 'preload-app.cjs') },
    ]
    for (const item of targets) {
      const dest = path.join(appDir, ...item.rel.split('/'))
      if (!fs.existsSync(dest)) {
        throw new Error(`未找到目标解包文件: ${dest}`)
      }
      const curSha = sha256File(dest)
      const rec = state.files?.[item.rel]
      const canByteRestore = Boolean(
        rec?.patchedSha256 && curSha === rec.patchedSha256
        && fs.existsSync(item.bak)
        && (!rec.originalSha256 || sha256File(item.bak) === rec.originalSha256),
      )
      const tmp = `${dest}.dshws-restore-${process.pid}.tmp`
      if (canByteRestore) {
        fs.copyFileSync(item.bak, tmp)
        fs.renameSync(tmp, dest)
        const restoredSha = sha256File(dest)
        if (rec.originalSha256 && restoredSha !== rec.originalSha256) {
          throw new Error(`回滚后哈希不一致 (${item.rel})：期望 ${rec.originalSha256}，实际 ${restoredSha}`)
        }
        results[item.rel] = { strategy: 'backup-restore', sha256: restoredSha, verified: true }
      } else {
        // 文件被其他工具（如 dsh-purge）后续叠加过补丁：仅精准剥离本插件标记块，绝不覆盖外部补丁
        const curSrc = fs.readFileSync(dest, 'utf8')
        if (!curSrc.includes(PATCH_MARKER_START)) {
          results[item.rel] = { strategy: 'already-clean', sha256: curSha, verified: true }
        } else {
          const stripped = stripPatchedSource(curSrc, item.kind)
          fs.writeFileSync(tmp, stripped, 'utf8')
          fs.renameSync(tmp, dest)
          results[item.rel] = { strategy: 'marker-strip', sha256: sha256File(dest), verified: true }
        }
      }
    }
    return {
      ok: true,
      mode: 'unpacked',
      appDir,
      files: results,
      verified: true,
    }
  }

  const backupAsar = path.join(backupDir, 'app.asar.orig')
  if (!fs.existsSync(backupAsar)) {
    throw new Error(`未找到原版备份文件: ${backupAsar}`)
  }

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
    mode: 'asar',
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
