/**
 * 上游内置融合源码同步脚本（Q56 + Q61）。
 *
 * 将本机上游的：
 *   1. `dsh-int-tool-visibility-gate`（工具门控） -> `vendor/tool-gate/`
 *   2. `dsh-ledger-memory`（项目台账）              -> `vendor/ledger/`
 * 的纯运行时代码（package.json / cordis.patch.yml / lib/*.js / locale/*）同步到本仓库，
 * 并自动为 `vendor/ledger/lib/part2.js` 织入非侵入的「工作空间第 0 判据钩子（registerRootProvider）」，
 * 同时生成 `vendor/manifest.json`（记录来源版本、同步时间与全文件 SHA-256 校验和）。
 *
 * 用法：
 *   node tools/sync-vendor.mjs            # 执行同步
 *   node tools/sync-vendor.mjs --check    # 仅校验当前 vendor 是否落后于上游源仓
 */

import crypto from 'node:crypto'
import { safeRemoveDir } from '../lib/fs-utils.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const ROOT = path.resolve(__dirname, '..')

const SOURCES = {
  'tool-gate': {
    srcDir: process.env.DSH_VENDOR_TOOL_GATE_SRC || '',
    destDir: path.join(ROOT, 'vendor', 'tool-gate'),
    includeFiles: ['package.json', 'cordis.patch.yml'],
    includeDirs: ['lib', 'locale'],
  },
  ledger: {
    srcDir: process.env.DSH_VENDOR_LEDGER_SRC || '',
    destDir: path.join(ROOT, 'vendor', 'ledger'),
    includeFiles: ['package.json', 'cordis.patch.yml'],
    includeDirs: ['lib', 'locale'],
  },
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function collectFiles(srcDir, includeFiles, includeDirs) {
  const out = []
  for (const rel of includeFiles) {
    const abs = path.join(srcDir, rel)
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      out.push({ rel: rel.replace(/\\/g, '/'), abs })
    }
  }
  for (const dirRel of includeDirs) {
    const dirAbs = path.join(srcDir, dirRel)
    if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) continue
    const walk = (curAbs, prefixRel) => {
      for (const ent of fs.readdirSync(curAbs, { withFileTypes: true })) {
        const nextAbs = path.join(curAbs, ent.name)
        const nextRel = `${prefixRel}/${ent.name}`
        if (ent.isDirectory()) {
          walk(nextAbs, nextRel)
        } else if (ent.isFile()) {
          // 跳过自测与备份文件，只同步运行时文件
          if (/selftest\.mjs$|\.bak$/i.test(ent.name)) continue
          out.push({ rel: nextRel, abs: nextAbs })
        }
      }
    }
    walk(dirAbs, dirRel)
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel))
  return out
}

/**
 * 为内置版 `vendor/ledger/lib/part2.js` 织入第 0 判据 `registerRootProvider` 钩子。
 * 优先级：工作空间第 0 判据 > cwd 自带清单 > 持久锁 > cwd。
 * @param {string} part2Path
 */
function weaveLedgerRootProviderHook(part2Path) {
  if (!fs.existsSync(part2Path)) return { woven: false, reason: 'part2.js missing' }
  let code = fs.readFileSync(part2Path, 'utf8')
  if (code.includes('registerRootProvider')) {
    return { woven: true, already: true }
  }
  const target = 'export function resolveProjectRoot(sid, cwd) {'
  if (!code.includes(target)) {
    return { woven: false, reason: 'resolveProjectRoot signature not found' }
  }
  const hookBlock = [
    '/** 工作空间插件注入的第 0 判据根提供者（由 dsh-isolated-workspaces/tools/sync-vendor.mjs 自动织入） */',
    'let _workspaceRootProvider = null;',
    'export function registerRootProvider(fn) {',
    '  _workspaceRootProvider = typeof fn === "function" ? fn : null;',
    '  return () => { if (_workspaceRootProvider === fn) _workspaceRootProvider = null; };',
    '}',
    '',
    'export function resolveProjectRoot(sid, cwd) {',
    '  if (typeof _workspaceRootProvider === "function") {',
    '    try {',
    '      const wsRoot = _workspaceRootProvider(sid, cwd);',
    '      if (typeof wsRoot === "string" && wsRoot.trim() !== "") return path.resolve(wsRoot);',
    '    } catch {}',
    '  }',
  ].join('\n')

  code = code.replace(target, hookBlock)
  fs.writeFileSync(part2Path, code, 'utf8')
  return { woven: true, already: false }
}

const checkOnly = process.argv.includes('--check')
const manifestPath = path.join(ROOT, 'vendor', 'manifest.json')
const oldManifest = fs.existsSync(manifestPath)
  ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  : null

const nextManifest = {
  version: 1,
  syncedAt: new Date().toISOString(),
  packages: {},
}

let outdated = false

for (const [key, spec] of Object.entries(SOURCES)) {
  if (!spec.srcDir || !fs.existsSync(spec.srcDir)) {
    console.warn(`[sync-vendor] 跳过 ${key}：未设置源目录环境变量或目录不存在`)
    continue
  }
  const pkgJson = JSON.parse(fs.readFileSync(path.join(spec.srcDir, 'package.json'), 'utf8'))
  const files = collectFiles(spec.srcDir, spec.includeFiles, spec.includeDirs)
  const fileHashes = {}
  const { publicSource } = await import('./vendor-public.mjs')

  if (!checkOnly) {
    safeRemoveDir(spec.destDir)
    fs.mkdirSync(spec.destDir, { recursive: true })
  }

  for (const f of files) {
    const buf = fs.readFileSync(f.abs)
    const hash = sha256(buf)
    fileHashes[f.rel] = hash
    if (checkOnly) {
      const prevHash = oldManifest?.packages?.[key]?.sourceHashes?.[f.rel]
      if (prevHash !== hash) {
        console.log(`[outdated] ${key}/${f.rel}`)
        outdated = true
      }
    } else {
      const destAbs = path.join(spec.destDir, f.rel)
      fs.mkdirSync(path.dirname(destAbs), { recursive: true })
      let output=buf
      if (f.rel.endsWith('.js')) output=publicSource(buf.toString('utf8'))
      if (key==='ledger' && f.rel==='package.json') output=JSON.stringify({...pkgJson,author:'dsh-ledger-memory contributors'},null,2)+'\n'
      fs.writeFileSync(destAbs, output)
    }
  }

  let hookInfo = null
  if (!checkOnly && key === 'ledger') {
    hookInfo = weaveLedgerRootProviderHook(path.join(spec.destDir, 'lib', 'part2.js'))
  }

  nextManifest.packages[key] = {
    name: pkgJson.name,
    version: pkgJson.version,
    fileCount: files.length,
    sourceHashes: fileHashes,
    ...(hookInfo ? { hook: hookInfo } : {}),
  }
  console.log(`[sync-vendor] ${key} (${pkgJson.name}@${pkgJson.version}): ${files.length} files${hookInfo ? ` | hook=${JSON.stringify(hookInfo)}` : ''}`)
}

if (checkOnly) {
  if (outdated) {
    console.error('[sync-vendor] 检测到上游源码已更新，请运行 node tools/sync-vendor.mjs 同步！')
    process.exitCode = 1
  } else {
    console.log('[sync-vendor] vendor 与上游源仓完全同步（最新）。')
  }
} else {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true })
  fs.writeFileSync(manifestPath, `${JSON.stringify(nextManifest, null, 2)}\n`, 'utf8')
  console.log(`[sync-vendor] 已写入 ${manifestPath}`)
}
