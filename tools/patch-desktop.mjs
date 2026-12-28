/** Optional Windows rc.4 desktop adapter. --status is strictly read-only.
 * Use --target <app.asar|app> --backup-dir <dedicated directory> for a copy.
 * --force only rebuilds a verified patch; it cannot override a failed check.
 */
import crypto from 'node:crypto'
import nodeFs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nativeLanguage, nativeText as t } from '../lib/native-language.js'
import { patchText } from '../lib/hall/settings.client.js'
import { REVISION } from '../lib/hall/desktop-patch.js'
import { asarIntegrity, checkDesktopPatchStatus, checkPath, digest, readAsarHeader, readAsarEntryUtf8, readPatchPlan, sha256File } from '../lib/hall/patch-health.js'

const fs = process.versions.electron ? createRequire(import.meta.url)('original-fs') : nodeFs

export { BEGIN as PATCH_MARKER_START, END as PATCH_MARKER_END, patchMainJsSource, patchPreloadSource, stripPatchedSource } from '../lib/hall/desktop-patch.js'
export { defaultDesktopPaths, resolvePatchTarget, inspectElectronAsarIntegrityFuse, checkDesktopPatchStatus, readAsarHeader, readAsarEntryUtf8, sha256File } from '../lib/hall/patch-health.js'

export function parseTargetOptions(args, flags = []) {
  const out = {}
  for (let i = 0; i < args.length; i++) {
    if (flags.includes(args[i])) continue
    const field = args[i] === '--target' ? 'asarPath' : args[i] === '--backup-dir' ? 'backupDir' : null
    if (!field || out[field] || !args[i + 1]?.trim() || args[i + 1].startsWith('--')) {
      throw Error(t('未知、重复或不完整的参数，未修改桌面。', 'Unknown, duplicate, or incomplete argument. Desktop unchanged.'))
    }
    out[field] = path.resolve(args[++i])
  }
  return out
}

// Preserve all unrelated packed data, links and unpacked entries. Recompute
// per-block metadata using the original block size, never disabling validation.
export function rewriteAsarWithReplacements(srcAsar, destAsar, replacements) {
  const { header, dataOffset } = readAsarHeader(srcAsar)
  const sourceSize = fs.statSync(srcAsar).size - dataOffset
  const writes = [], matched = new Set()
  let next = 0
  function walk(node, prefix) {
    for (const [key, child] of Object.entries(node.files)) {
      const rel = prefix ? `${prefix}/${key}` : key
      if (child.files) { walk(child, rel); continue }
      if (child.unpacked || child.link !== undefined) continue
      const offset = Number(child.offset)
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(child.size) || child.size < 0 || offset + child.size > sourceSize) {
        throw Error(t('ASAR 条目越界。', 'ASAR entry out of bounds.'))
      }
      if (replacements.has(rel)) {
        const buf = replacements.get(rel)
        matched.add(rel)
        if (child.integrity) child.integrity = asarIntegrity(buf, child.integrity)
        writes.push({ buf })
        child.size = buf.length
      } else writes.push({ offset, size: child.size })
      child.offset = String(next)
      next += child.size
    }
  }
  walk(header, '')
  if (matched.size !== replacements.size) throw Error(t('ASAR 缺失待替换条目。', 'An ASAR entry to replace is missing.'))
  const json = Buffer.from(JSON.stringify(header))
  const aligned = Math.ceil(json.length / 4) * 4
  const head = Buffer.alloc(16 + aligned)
  head.writeUInt32LE(4, 0)
  head.writeUInt32LE(8 + aligned, 4)
  head.writeUInt32LE(4 + aligned, 8)
  head.writeUInt32LE(json.length, 12)
  json.copy(head, 16)
  const src = fs.openSync(srcAsar, 'r')
  let dest
  try {
    dest = fs.openSync(destAsar, 'wx')
    fs.writeFileSync(dest, head)
    const buf = Buffer.allocUnsafe(4 * 1024 * 1024)
    for (const item of writes) {
      if (item.buf) { fs.writeFileSync(dest, item.buf); continue }
      for (let pos = 0; pos < item.size;) {
        const n = fs.readSync(src, buf, 0, Math.min(item.size - pos, buf.length), dataOffset + item.offset + pos)
        if (!n) throw Error(t('读取原 ASAR 数据提前结束。', 'Unexpected end of the original ASAR data.'))
        fs.writeFileSync(dest, buf.subarray(0, n))
        pos += n
      }
    }
  } finally {
    fs.closeSync(src)
    if (dest !== undefined) fs.closeSync(dest)
  }
}

function verify(file, expected) {
  const actual = checkPath(file) ? sha256File(file) : null
  if (actual !== expected) throw Error(t('文件状态已变化或 SHA-256 校验失败，停止写入。', 'File state changed or SHA-256 verification failed. Write stopped.'))
}

// Stage all writes before changing either entry. Keep a byte copy of the
// previous generation until the manifest and both targets have been verified.
function commitPatch(plan, restore, beforeCommit, verifyCommit) {
  const { files, target, stateText, stateFile, backupDir, packageSha256, origDir, backupAsar, clean, generated, revPre, rebasedFromExternal } = plan
  const { mode, targetPath } = target
  const unpacked = mode === 'unpacked'
  const suffix = `.dshws-${crypto.randomUUID()}`
  const lock = path.join(backupDir, '.desktop-patch.lock')
  const pending = [], committed = [], trash = new Set()
  const state = { version: 3, mode, patchRevision: REVISION, patchedAt: new Date().toISOString(), packageSha256 }
  if (unpacked) Object.assign(state, { appDir: targetPath, unpackedOrigDir: origDir, files: {} })
  else Object.assign(state, { asarPath: targetPath, backupAsar })
  function stage(dest, before, write, expected) {
    const temp = dest + suffix + '.tmp', previous = dest + suffix + '.prev'
    verify(dest, before)
    trash.add(temp)
    write(temp)
    const after = sha256File(temp)
    if (expected && expected !== after) throw Error(t('暂存内容校验失败。', 'Staged content verification failed.'))
    if (before !== null) {
      fs.copyFileSync(dest, previous, fs.constants.COPYFILE_EXCL)
      trash.add(previous)
      verify(previous, before)
    }
    pending.push({ dest, before, after, temp, previous })
    return after
  }
  const copy = src => dest => fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL)
  const write = data => dest => fs.writeFileSync(dest, data, { flag: 'wx' })
  const newBackup = !stateText && !restore
  let createdOriginals = false
  fs.mkdirSync(backupDir, { recursive: true })
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx' })
  try {
    verify(stateFile, stateText ? digest(stateText) : null)
    if (newBackup) {
      if (unpacked) { fs.mkdirSync(origDir); createdOriginals = true }
      for (const [i, file] of files.entries()) {
        // An exact unpacked v6 tail may have outlived its original manifest.
        // Store the clean baseline, never a second copy of the broken hook.
        stage(file.backup, null, file.strip ? write(clean[i]) : copy(file.dest), file.originalSha256)
      }
    } else if (stateText && !rebasedFromExternal) {
      for (const file of files) {
        if (checkPath(file.backup)) verify(file.backup, file.originalSha256)
      }
    }
    for (const [i, file] of files.entries()) {
      const { dest, current, originalSha256, backup, strip, rel, untouchedPreload } = file
      if (restore) {
        if (unpacked && untouchedPreload) {
          file.restored = current
          continue
        }
        const useStrip = strip || !checkPath(backup)
        file.restored = stage(dest, current, useStrip ? write(clean[i]) : copy(backup), useStrip ? digest(clean[i]) : originalSha256)
      } else if (unpacked) {
        if (untouchedPreload && current === digest(generated[i])) {
          state.files[rel] = { originalSha256, patchedSha256: current }
          continue
        }
        const patchedSha256 = stage(dest, current, write(generated[i]), digest(generated[i]))
        state.files[rel] = { originalSha256, patchedSha256 }
      } else {
        const replacements = new Map([['lib/main.js', Buffer.from(generated[0])]])
        if (revPre > 0) replacements.set('lib/preload-app.cjs', Buffer.from(generated[1]))
        const patchedSha256 = stage(dest, current, tmp => {
          rewriteAsarWithReplacements(dest, tmp, replacements)
          const archive = readAsarHeader(tmp)
          for (const [name, buf] of replacements) {
            if (readAsarEntryUtf8(tmp, name, archive) !== buf.toString('utf8')) throw Error(t('ASAR 暂存校验失败。', 'Staged ASAR verification failed.'))
          }
        })
        Object.assign(state, { originalSha256, patchedSha256 })
      }
    }
    if (!restore) {
      const text = `${JSON.stringify(state, null, 2)}\n`
      stage(stateFile, stateText ? digest(stateText) : null, write(text), digest(text))
    }
    if (unpacked) verify(path.join(targetPath, 'package.json'), packageSha256)
    beforeCommit?.()
    for (const item of pending) {
      verify(item.dest, item.before)
      if (item.before === null) fs.linkSync(item.temp, item.dest) // exclusive: no clobber of earlier backups
      else fs.renameSync(item.temp, item.dest)
      committed.push(item)
      verify(item.dest, item.after)
    }
    verifyCommit?.(state)
    return state
  } catch (error) {
    const failures = []
    for (const item of committed.reverse()) {
      if (failures.length && item.before === null) continue // retain originals if target recovery failed
      try {
        verify(item.dest, item.after)
        if (item.before === null) fs.unlinkSync(item.dest)
        else fs.renameSync(item.previous, item.dest)
        verify(item.dest, item.before)
      } catch (failure) {
        trash.delete(item.previous)
        failures.push(failure)
      }
    }
    if (failures.length) throw new AggregateError([error, ...failures], t('回退未完成，已保留相邻 .prev 文件，请人工核对。', 'Rollback incomplete. Review the .prev files kept alongside the affected files.'))
    throw error
  } finally {
    for (const temp of trash) fs.rmSync(temp, { force: true })
    if (createdOriginals) {
      try { fs.rmdirSync(origDir) } catch {} // only if empty after abort
    }
    fs.unlinkSync(lock)
  }
}

export function restoreVerifiedPatch(opts) {
  const plan = readPatchPlan(opts, true)
  if (plan.revision) commitPatch(plan, true)
  return plan
}

export function applyDesktopPatch(opts = {}) {
  const plan = readPatchPlan(opts)
  const { target: { mode, targetPath }, revision } = plan
  if (revision === REVISION && !plan.legacyTail && !opts.force) {
    return { ok: true, mode, targetPath, [mode === 'asar' ? 'asarPath' : 'appDir']: targetPath, alreadyPatched: true, patchRevision: REVISION }
  }
  opts.reviewPlan?.(plan)
  return { ok: true, targetPath, alreadyPatched: false, upgradedFromPrevious: !!revision, ...commitPatch(plan, false, opts.beforeCommit, opts.verifyCommit) }
}

// Localize only presentation fields. Patch diagnostics are also used internally
// as exact-match evidence; keep those and the generated rev.4 bytes unchanged.
export function printPatchResult(run) {
  const lang = nativeLanguage()
  try {
    const result = run()
    const display = Array.isArray(result.details) ? {
      ...result, details: result.details.map(line => patchText(line, lang)),
      suggestion: patchText(result.suggestion, lang),
    } : result
    console.log(JSON.stringify(display, null, 2))
  } catch (error) {
    if (error instanceof Error) error.message = patchText(error.message, lang)
    throw error
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  printPatchResult(() => {
    const args = process.argv.slice(2)
    const opts = { force: args.includes('--force'), ...parseTargetOptions(args, ['--status', '--force']) }
    return args.includes('--status') ? checkDesktopPatchStatus(opts) : applyDesktopPatch(opts)
  })
}
