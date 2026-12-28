// Shared by preservation and packaging. Check every existing ancestor before
// creating a child; realpath of the leaf alone is too late for mkdir/copy.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export function check(ok, code = 'LAB_PATH') {
  if (!ok) throw Object.assign(Error(code), { code })
}

export function ioError(error, fallback = 'LAB_ARTIFACT_IO') {
  if (error?.code?.startsWith('LAB_')) throw error
  check(false, ['ENOSPC', 'EDQUOT'].includes(error?.code) ? 'LAB_NO_SPACE' : fallback)
}

export const digest = data => createHash('sha256').update(data).digest('hex')

export function relativeName(value) {
  check(typeof value === 'string' && value.length > 0 && value.length <= 2048)
  const parts = value.split('/')
  check(parts.length <= 128)
  for (const part of parts) {
    check(part && part.length <= 255 && !/[\\<>:"|?*\x00-\x1f\x7f]|[. ]$|~\d/i.test(part))
    check(!/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(part))
  }
  return value
}

export function stat(file) {
  const s = fs.lstatSync(file, { throwIfNoEntry: false })
  if (s) check(!s.isSymbolicLink() && (s.isDirectory() || (s.isFile() && s.nlink === 1)) &&
    !path.relative(path.resolve(file), fs.realpathSync.native(file)))
  return s
}

export function directory(base, create = false) {
  check(typeof base === 'string' && base && path.isAbsolute(base))
  const target = path.resolve(base)
  const root = path.parse(target).root
  check(target !== root && !/^[/\\]{2}/.test(target))
  let cur = root
  for (const name of target.slice(root.length).split(path.sep)) {
    cur = path.join(cur, name)
    if (!stat(cur) && create) fs.mkdirSync(cur, { mode: 0o700 })
    check(stat(cur)?.isDirectory())
  }
  return target
}

export function child(base, rel, createParents = false) {
  const parts = relativeName(rel).split('/')
  const name = parts.pop()
  let parent = base
  for (const p of parts) {
    parent = path.join(parent, p)
    if (!stat(parent) && createParents) fs.mkdirSync(parent, { mode: 0o700 })
    check(stat(parent)?.isDirectory())
  }
  const file = path.join(parent, name)
  stat(file)
  return file
}

export function readFile(file, max = 16 * 1024 ** 2, missing = 'LAB_NOT_FOUND') {
  const s = stat(file)
  check(s?.isFile(), missing)
  check(s.size <= max, 'LAB_ARTIFACT_LIMIT')
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const now = fs.fstatSync(fd)
    check(now.dev === s.dev && now.ino === s.ino && now.nlink === 1 && now.size === s.size, 'LAB_ARTIFACT_CHANGED')
    const data = fs.readFileSync(fd)
    check(data.length === s.size, 'LAB_ARTIFACT_CHANGED')
    return data
  } finally { fs.closeSync(fd) }
}

export function readJson(file, max = 2 * 1024 ** 2) {
  const data = readFile(file, max)
  try { return JSON.parse(data.toString('utf8')) } catch { check(false, 'LAB_ARTIFACT_MANIFEST') }
}

export function writeNew(file, data, mode = 0o600) {
  fs.writeFileSync(file, data, { flag: 'wx', mode })
}

export function ensureSpace(dir, bytes) {
  const { bavail, bsize } = fs.statfsSync(dir)
  check(bavail * bsize >= bytes + 1024 ** 2, 'LAB_NO_SPACE')
}
