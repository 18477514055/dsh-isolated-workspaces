// Read-only desktop evidence shared by the settings panel and both CLI tools.
// Never load desktop code or derive a destination from a saved manifest.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Worker, parentPort, workerData } from 'node:worker_threads'
import { BEGIN, END, REVISION, assertDesktopBuild, patchMainJsSource, patchPreloadSource, stripPatchedSource } from './desktop-patch.js'

const entries = ['lib/main.js', 'lib/preload-app.cjs']
const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX')
const suggestions = {
  ready: '桌面文件和备份已核对。启动设置在下次常规冷启动时生效。',
  missing: '未发现大厅补丁。确认安装和专属备份目录后，完全退出桌面再手动安装。',
  outdated: '先核对官方版本与插件适配范围。仅在版本支持且备份匹配时，完全退出后手动更新补丁。',
  conflict: '保留现状。核对官方更新、其他补丁和本次安装的专属备份，勿强制覆盖或跨版本还原。',
  unknown: '请核对桌面路径与读取权限，用 --status 指定实际目标和专属备份目录复查。',
}

class Diagnostic extends Error {
  constructor(message, state = 'conflict') { super(message); this.state = state }
}

function requireFact(ok, message, state) {
  if (!ok) throw new Diagnostic(message, state)
}

export function defaultDesktopPaths() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  const appDir = path.join(local, 'Programs', 'DeepSeek Harness')
  const resourcesDir = path.join(appDir, 'resources')
  return {
    appDir, resourcesDir, exePath: path.join(appDir, 'DeepSeek Harness.exe'),
    unpackedAppDir: path.join(resourcesDir, 'app'), asarPath: path.join(resourcesDir, 'app.asar'),
    backupDir: fileURLToPath(new URL('../../_backup', import.meta.url)),
  }
}

const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })

// A dangling link must never be mistaken for a new backup or clean target.
export function checkPath(file, directory = false) {
  const s = stat(file)
  requireFact(!s || (directory ? s.isDirectory() : s.isFile()), '目标或备份类型异常，可能存在联接或符号链接。')
  return s
}

export function resolvePatchTarget(opts = {}) {
  const d = defaultDesktopPaths()
  requireFact(!(opts.appDir && opts.asarPath), '请只指定一个桌面目标。')
  if (opts.appDir || opts.asarPath) {
    const p = path.resolve(opts.appDir || opts.asarPath)
    return opts.appDir || stat(p)?.isDirectory()
      ? { mode: 'unpacked', targetPath: p, unpackedAppDir: p, asarPath: null }
      : { mode: 'asar', targetPath: p, unpackedAppDir: null, asarPath: p }
  }
  const archive = stat(d.asarPath)
  const dir = checkPath(d.unpackedAppDir, true)
  requireFact(!(archive && dir && stat(path.join(d.unpackedAppDir, entries[0]))), '同时发现 app.asar 与解包入口，未自动选择目标。')
  const unpacked = dir && !archive
  return {
    mode: unpacked ? 'unpacked' : 'asar', targetPath: unpacked ? d.unpackedAppDir : d.asarPath,
    unpackedAppDir: d.unpackedAppDir, asarPath: d.asarPath,
  }
}

export function sha256File(file) {
  const hash = crypto.createHash('sha256')
  const buf = Buffer.allocUnsafe(1024 * 1024)
  const fd = fs.openSync(file, 'r')
  try {
    let n
    while ((n = fs.readSync(fd, buf)) > 0) hash.update(buf.subarray(0, n))
    return hash.digest('hex')
  } finally { fs.closeSync(fd) }
}

export const digest = data => crypto.createHash('sha256').update(data).digest('hex')

// Bounded memory, including when a sentinel straddles two reads. Unknown or
// ambiguous fuse encodings do not grant write permission.
export function inspectElectronAsarIntegrityFuse(exePath) {
  if (!exePath || !checkPath(exePath)) return { checked: false, reason: 'exe not found' }
  const buf = Buffer.allocUnsafe(1024 * 1024 + sentinel.length - 1)
  const fd = fs.openSync(exePath, 'r')
  try {
    let position = 0, offset = -1, n
    while ((n = fs.readSync(fd, buf, 0, buf.length, position)) >= sentinel.length) {
      const chunk = buf.subarray(0, n)
      const index = chunk.indexOf(sentinel)
      if (index >= 0) {
        if (offset >= 0 || index !== chunk.lastIndexOf(sentinel)) return { checked: false, reason: 'multiple fuse sentinels' }
        offset = position + index + sentinel.length
      }
      position += n - sentinel.length + 1
    }
    if (offset < 0) return { checked: false, reason: 'fuse sentinel not found' }
    const wire = Buffer.alloc(257)
    const length = fs.readSync(fd, wire, 0, wire.length, offset)
    const [version, count] = wire
    const bits = wire.subarray(2, 2 + count).toString('latin1')
    if (version !== 1 || count < 5 || length < 2 + count || !/^[01r]+$/.test(bits) || bits[4] === 'r') {
      return { checked: false, reason: 'unknown fuse wire' }
    }
    return { checked: true, version, count, bits, integrityEnabled: bits[4] === '1' }
  } finally { fs.closeSync(fd) }
}

function bytes(fd, offset, size) {
  requireFact(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(size) && size >= 0 &&
    size <= 64 * 1024 * 1024 && offset + size <= fs.fstatSync(fd).size, 'ASAR 条目越界或过大。')
  const buf = Buffer.allocUnsafe(size)
  requireFact(fs.readSync(fd, buf, 0, size, offset) === size, 'ASAR 数据不完整。')
  return buf
}

export function readAsarHeader(asarPath) {
  const fd = fs.openSync(asarPath, 'r')
  try {
    const head = bytes(fd, 0, 16)
    const headerPickleSize = head.readUInt32LE(4), size = head.readUInt32LE(12)
    requireFact(head.readUInt32LE(0) === 4 && head.readUInt32LE(8) + 4 === headerPickleSize &&
      headerPickleSize === 8 + Math.ceil(size / 4) * 4, 'ASAR 头部格式异常。')
    const header = JSON.parse(bytes(fd, 16, size).toString('utf8'))
    return { header, dataOffset: 8 + headerPickleSize, headerPickleSize }
  } finally { fs.closeSync(fd) }
}

export function asarIntegrity(buf, template) {
  const { algorithm, blockSize } = template
  requireFact(algorithm === 'SHA256' && Number.isSafeInteger(blockSize) && blockSize >= 1024, '不支持的 ASAR 完整性格式。')
  const blocks = []
  for (let i = 0; i < buf.length; i += blockSize) blocks.push(digest(buf.subarray(i, i + blockSize)))
  return { ...template, hash: digest(buf), blocks }
}

export function readAsarEntryUtf8(asarPath, relPath, archive = readAsarHeader(asarPath)) {
  let node = archive.header
  for (const segment of relPath.split('/')) node = node?.files?.[segment]
  requireFact(node && !node.unpacked && node.link === undefined && /^\d+$/.test(node.offset), 'ASAR 缺失所需的内置条目。')
  const fd = fs.openSync(asarPath, 'r')
  try {
    const buf = bytes(fd, archive.dataOffset + Number(node.offset), node.size)
    if (node.integrity) {
      const { hash, blocks } = asarIntegrity(buf, node.integrity)
      requireFact(hash === node.integrity.hash && Array.isArray(node.integrity.blocks) && blocks.length === node.integrity.blocks.length &&
        blocks.every((block, i) => block === node.integrity.blocks[i]), 'ASAR 条目完整性校验失败。')
    }
    return utf8(buf)
  } finally { fs.closeSync(fd) }
}

function utf8(buf) {
  const text = buf.toString('utf8')
  requireFact(buf.equals(Buffer.from(text)), '目标不是可无损恢复的 UTF-8 文件。')
  return text
}

function revisionOf(text) {
  const blocks = text.split(BEGIN)
  const before = blocks.shift()
  requireFact(!before.includes(END) && !before.includes('dsh-workspaces-patch-rev:'), '桌面标记顺序异常。')
  let revision = 0
  for (const block of blocks) {
    const tags = [...block.matchAll(/dsh-workspaces-patch-rev:(\d+)/g)]
    const rev = Number(tags[0]?.[1] || 1)
    requireFact(block.split(END).length === 2 && tags.length <= 1 && rev > 0 && (!revision || rev === revision), '补丁标记残缺或版本混用。')
    revision = rev
  }
  return revision
}

function generate(clean) {
  try { return [patchMainJsSource(clean[0]).source, patchPreloadSource(clean[1]).source] }
  catch { throw new Diagnostic('桌面锚点缺失或不唯一，可能已升级或与其他补丁冲突。') }
}

// All decisions are made for the pair before either file is replaced. An
// existing state is reusable only for the same paths and verified originals.
export function readPatchPlan(opts = {}, restore = false, status = {}) {
  const target = resolvePatchTarget(opts)
  const { mode, targetPath: root } = target
  const unpacked = mode === 'unpacked'
  const backupDir = path.resolve(opts.backupDir || defaultDesktopPaths().backupDir)
  const stateFile = path.join(backupDir, 'patch-state.json')
  const origDir = path.join(backupDir, 'unpacked-orig')
  const backupAsar = path.join(backupDir, 'app.asar.orig')
  const resources = path.dirname(root)
  const installed = path.basename(resources).toLowerCase() === 'resources'
  const exe = installed ? path.join(path.dirname(resources), 'DeepSeek Harness.exe') : opts.exePath || defaultDesktopPaths().exePath
  Object.assign(status, target, { appDir: target.unpackedAppDir })
  if (installed) checkPath(resources, true)
  status.exists = Boolean(checkPath(root, unpacked))
  requireFact(status.exists, '未定位到桌面文件。', 'unknown')
  status.layout = mode
  if (unpacked) checkPath(path.join(root, 'lib'), true)
  const archive = unpacked ? null : readAsarHeader(root)
  const read = rel => {
    if (!unpacked) return readAsarEntryUtf8(root, rel, archive)
    const file = path.join(root, rel)
    requireFact(checkPath(file)?.size <= 64 * 1024 * 1024, '解包入口缺失或过大。')
    return utf8(fs.readFileSync(file))
  }
  const manifest = read('package.json')
  const pkg = JSON.parse(manifest)
  const packageSha256 = digest(manifest)
  if (typeof pkg.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(pkg.version) && pkg.version.length < 64) status.version = pkg.version
  try { assertDesktopBuild(pkg) } catch (error) { throw new Diagnostic(error.message, 'outdated') }
  const source = entries.map(read)
  const revision = revisionOf(source[0])
  requireFact(revision === revisionOf(source[1]), '主入口和预加载的补丁版本不一致。')
  status.patched = revision > 0
  status.patchRevision = revision
  status.revision = revision ? String(revision) : ''
  requireFact(revision <= REVISION, '已安装的补丁较新，不执行降级。')
  status.fuse = inspectElectronAsarIntegrityFuse(exe)
  requireFact(status.fuse.checked, '未能确认 Electron Fuse #4 状态。', 'unknown')
  requireFact(!status.fuse.integrityEnabled, 'Electron Fuse #4 开启，保留官方完整性保护。')
  const clean = source.map((s, i) => stripPatchedSource(s, i ? 'preload' : 'main'))
  requireFact(!clean.some(s => /\bdshHall(?:Shell)?\b|\bdshWorkspaceTabs\b|dsh-workspaces:desktop-patch:/.test(s)), '检测到未标记的大厅代码残留。')
  const generated = generate(clean)
  if (revision === REVISION) requireFact(generated.every((s, i) => s === source[i]), '补丁片段或所在位置发生变化，无法安全剥离。')

  checkPath(backupDir, true)
  requireFact(!stat(path.join(backupDir, '.desktop-patch.lock')), '补丁操作进行中或上次操作未完成，请先核对备份。')
  checkPath(origDir, true)
  const hasState = checkPath(stateFile)
  requireFact(!hasState || hasState.size < 1024 * 1024, '备份清单异常。')
  const stateText = hasState && fs.readFileSync(stateFile)
  let state
  if (stateText) {
    try { state = JSON.parse(stateText) } catch { throw new Diagnostic('备份清单损坏。') }
    requireFact(state?.version === 2 && state.mode === mode && (unpacked ? state.appDir : state.asarPath) === root &&
      (unpacked ? state.unpackedOrigDir : state.backupAsar) === (unpacked ? origDir : backupAsar), '目标或备份目录与原清单不一致。')
    requireFact(!Object.hasOwn(state, 'packageSha256') || state.packageSha256 === packageSha256, '桌面清单已变更，请核对更新版本。')
    requireFact(Number.isInteger(state.patchRevision) && state.patchRevision > 0 && state.patchRevision <= REVISION &&
      (!revision || revision === state.patchRevision), '补丁版本与备份清单不符。')
  } else {
    requireFact(!revision, '发现补丁但缺少本次安装的备份清单。')
    requireFact(!checkPath(backupAsar) && !stat(origDir), '发现无清单的历史备份，未覆盖。')
  }
  const files = (unpacked ? entries : ['app.asar']).map((rel, i) => {
    const dest = unpacked ? path.join(root, rel) : root
    const backup = unpacked ? path.join(origDir, path.basename(rel)) : backupAsar
    const current = unpacked ? digest(source[i]) : sha256File(dest)
    if (!state) return { rel, dest, backup, current, originalSha256: current }
    const record = unpacked ? state.files?.[rel] : state
    requireFact(checkPath(backup) && sha256File(backup) === record?.originalSha256 && /^[a-f0-9]{64}$/.test(record.patchedSha256), '原件备份缺失或 SHA-256 不符。')
    const expected = revision ? record.patchedSha256 : record.originalSha256
    // Only a fully reconstructable *current* pair may lose our exact blocks
    // while retaining changes outside them. Never allow this on install/force.
    const strip = restore && unpacked && revision === REVISION && current !== expected
    requireFact(strip || current === expected, '当前文件与备份清单不符，可能已更新或叠加其他补丁。')
    if (unpacked && !strip) requireFact(digest(clean[i]) === record.originalSha256, '剥离结果与备份不符。')
    return { rel, dest, backup, current, originalSha256: record.originalSha256, strip }
  })
  if (state && !unpacked && revision) {
    const original = readAsarHeader(backupAsar)
    requireFact(entries.every((rel, i) => readAsarEntryUtf8(backupAsar, rel, original) === clean[i]), 'ASAR 剥离结果与备份不符。')
  }
  if (files.some(f => f.strip)) {
    const originals = files.map(f => utf8(fs.readFileSync(f.backup)))
    requireFact(generate(originals).every((s, i) => digest(s) === state.files[entries[i]].patchedSha256), '无法从备份复核原补丁。')
  }
  status.state = !revision ? 'missing' : revision < REVISION ? 'outdated' : 'ready'
  status.details = [!revision ? '主入口和预加载均无大厅标记。' : `两处入口均为 rev.${revision}，备份与当前文件哈希匹配。`]
  return { target, files, clean, generated, packageSha256, revision, backupDir, stateFile, stateText, origDir, backupAsar }
}

export function checkDesktopPatchStatus(opts = {}) {
  const status = { state: 'unknown', layout: 'unknown', version: '', revision: '', exists: false, patched: false, patchRevision: 0, latestRevision: REVISION }
  try {
    readPatchPlan(opts, false, status)
    if (status.state === 'ready' && opts.mainHome) {
      const profile = path.join(opts.mainHome, 'profiles', 'desktop', 'package.json')
      const bundles = checkPath(profile) && JSON.parse(fs.readFileSync(profile, 'utf8')).dsh?.profile?.bundles
      requireFact(Array.isArray(bundles) && ['dsh-isolated-workspaces', '@deepseek-ai/dsh-desktop-host'].every(name => bundles.includes(name)), 'desktop 档案未声明大厅或官方桌面 Host。')
    }
  } catch (error) {
    // Older deployments used a dedicated safety/workspaces-*/desktop-revN
    // backup. Discovery is read-only. Never choose the destination for a write.
    if (opts.mainHome && !opts.backupDir && status.patched && error.message==='发现补丁但缺少本次安装的备份清单。') {
      const safety=path.join(opts.mainHome,'safety')
      try {
        if (stat(safety)?.isDirectory()) {
          const dirs=fs.readdirSync(safety,{withFileTypes:true}).filter(d=>d.isDirectory() && /^workspaces-[\w-]+$/i.test(d.name))
          for (const d of dirs.reverse().slice(0,20)) {
            const backupDir=path.join(safety,d.name,'desktop-rev'+status.patchRevision)
            if (!stat(backupDir)?.isDirectory() || !stat(path.join(backupDir,'patch-state.json'))?.isFile()) continue
            const verified=checkDesktopPatchStatus({...opts,backupDir})
            if (verified.state==='ready') {
              verified.details.push(`已只读核验独立备份 safety/${d.name}/desktop-rev${status.patchRevision}；手动维护需明确指定 --backup-dir。`)
              return verified
            }
          }
        }
      } catch { /* keep the original diagnostic */ }
    }
    status.state = error instanceof Diagnostic ? error.state : 'unknown'
    status.details = [error instanceof Diagnostic ? error.message : '读取或解析桌面与备份信息失败。']
  }
  status.needsUpgrade = status.patched && status.patchRevision < REVISION
  status.suggestion = suggestions[status.state]
  return status
}

// Hashing an installed archive and its backup is too costly for the Host event
// loop. Only send the public facts across the worker boundary, never paths.
if (workerData?.hallPatchProbe === import.meta.url && parentPort) {
  const { state, layout, version, revision, details, suggestion } = checkDesktopPatchStatus(workerData.options)
  parentPort.postMessage({ state, layout, version, revision, details, suggestion })
}

export async function inspectPatchHealth(options = {}) {
  const unknown = { state: 'unknown', layout: 'unknown', version: '', revision: '', details: ['桌面检查未完成。'], suggestion: suggestions.unknown }
  return new Promise(resolve => {
    const worker = new Worker(new URL(import.meta.url), { execArgv: [], workerData: { hallPatchProbe: import.meta.url, options } })
    const timer = setTimeout(() => { resolve(unknown); void worker.terminate() }, 15000)
    worker.once('message', resolve)
    worker.once('error', () => resolve(unknown))
    worker.once('exit', () => { clearTimeout(timer); resolve(unknown) })
  }).catch(() => unknown)
}
