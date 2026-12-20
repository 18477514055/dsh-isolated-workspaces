/** Restore only the target bound to a verified backup. No blind marker removal. */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseTargetOptions, printPatchResult, restoreVerifiedPatch } from './patch-desktop.mjs'

export function unpatchDesktop(opts = {}) {
  const plan = restoreVerifiedPatch(opts)
  const { target: { mode, targetPath }, files, revision } = plan
  const alreadyClean = !revision
  const result = { ok: true, mode, verified: true, alreadyClean }
  if (mode === 'asar') {
    return { ...result, restoredAsar: targetPath, sha256: files[0].originalSha256 }
  }
  return {
    ...result, appDir: targetPath,
    files: Object.fromEntries(files.map(file => [file.rel, {
      strategy: alreadyClean ? 'already-clean' : file.strip ? 'marker-strip' : 'backup-restore',
      sha256: file.restored || file.current, verified: true,
    }])),
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  printPatchResult(() => unpatchDesktop(parseTargetOptions(process.argv.slice(2))))
}
