/**
 * 将 `dsh-workspaces` 安全装配（或卸载）到本机 DSH desktop profile 的幂等脚本。
 *
 * 安全纪律：
 * 1. 修改 `~/.dsh/profiles/desktop/package.json` 前自动备份到 `_backup/desktop-package.json.<ts>.bak`；
 * 2. 写入前严格校验本插件四处身份位（package.json / cordis.patch.yml / lib/index.js / lib/client.js）
 *    及语法完整性，防止损坏桌面 profile 启动图；
 * 3. 采用原子写入 + Junction 联接，无需联网运行 pnpm；
 * 4. 支持 `--uninstall` 一键干净摘除（先 unlink junction 绝不碰本仓库源码）。
 *
 * 用法：
 *   node tools/install-to-desktop.mjs              # 安装到 ~/.dsh/profiles/desktop
 *   node tools/install-to-desktop.mjs --uninstall  # 一键卸载
 *   node tools/install-to-desktop.mjs --dry-run    # 仅预览不写盘
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDir, readJsonSafe, readTextSafe } from '../lib/fs-utils.js'
import { planDesktopLinks } from '../lib/desktop-links.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const PLUGIN_ROOT = path.resolve(__dirname, '..')
const PKG_NAME = 'dsh-isolated-workspaces'
const LEGACY_PKG_NAME = 'dsh-workspaces'

function verifyPluginIntegrity() {
  const pkg = readJsonSafe(path.join(PLUGIN_ROOT, 'package.json'), null)
  if (!pkg || pkg.name !== PKG_NAME) throw new Error('package.json name 校验失败')
  if (!pkg.dsh?.bundle?.patch) throw new Error('缺少 dsh.bundle.patch')
  if (pkg.dsh?.client?.platform !== 'web') throw new Error('缺少 dsh.client.platform: web')

  const patchYml = readTextSafe(path.join(PLUGIN_ROOT, 'cordis.patch.yml')) || ''
  if (!patchYml.includes('- insert:')) throw new Error('cordis.patch.yml 缺少列表式 - insert:')

  const clientJs = readTextSafe(path.join(PLUGIN_ROOT, 'lib', 'client.js')) || ''
  if (!clientJs.includes(`id: '${PKG_NAME}'`)) throw new Error('lib/client.js id 与包名不一致')

  const indexJs = readTextSafe(path.join(PLUGIN_ROOT, 'lib', 'index.js')) || ''
  if (!indexJs.includes(`export const name = '${PKG_NAME}'`)) throw new Error('lib/index.js name 与包名不一致')

  for (const rel of ['lib/index.js', 'lib/client.js', 'lib/credentials-ro.js', 'lib/sandbox-provider.js', 'lib/multi-root-runner.js']) {
    const chk = spawnSync(process.execPath, ['--check', path.join(PLUGIN_ROOT, rel)], { encoding: 'utf8' })
    if (chk.status !== 0) {
      throw new Error(`语法校验失败 (${rel}): ${chk.stderr}`)
    }
  }
}

const args = process.argv.slice(2)
const uninstall = args.includes('--uninstall')
const dryRun = args.includes('--dry-run')
const homeIdx = args.indexOf('--home')
const dshHome = homeIdx >= 0 && args[homeIdx + 1]
  ? path.resolve(args[homeIdx + 1])
  : path.join(os.homedir(), '.dsh')

const desktopProfileDir = path.join(dshHome, 'profiles', 'desktop')
const desktopPkgPath = path.join(desktopProfileDir, 'package.json')
const nodeModulesLink = path.join(desktopProfileDir, 'node_modules', PKG_NAME)

if (!fs.existsSync(desktopPkgPath)) {
  throw new Error(`未找到桌面 profile package.json: ${desktopPkgPath}`)
}

if (!uninstall) {
  verifyPluginIntegrity()
}

const rawBefore = fs.readFileSync(desktopPkgPath, 'utf8')
const pkgDoc = JSON.parse(rawBefore.replace(/^\uFEFF/,''))
pkgDoc.dependencies ??= {}
pkgDoc.dsh ??= {}
pkgDoc.dsh.profile ??= {}
pkgDoc.dsh.profile.bundles ??= []
if (!Array.isArray(pkgDoc.dsh.profile.bundles)) throw Error('桌面 bundles 格式异常 / Invalid desktop bundles')

const linkSpec = `link:${PLUGIN_ROOT.replace(/\\/g, '/')}`
const names = [PKG_NAME]

if (uninstall) {
  delete pkgDoc.dependencies[PKG_NAME]
  pkgDoc.dsh.profile.bundles = pkgDoc.dsh.profile.bundles.filter((b) => b !== PKG_NAME)
} else {
  // 若本机存在早期开发期遗留的旧包名软链指向当前目录，一并平滑清理替换
  if (pkgDoc.dependencies[LEGACY_PKG_NAME] === linkSpec) {
    names.push(LEGACY_PKG_NAME)
    delete pkgDoc.dependencies[LEGACY_PKG_NAME]
    pkgDoc.dsh.profile.bundles = pkgDoc.dsh.profile.bundles.filter((b) => b !== LEGACY_PKG_NAME)
  }
  pkgDoc.dependencies[PKG_NAME] = linkSpec
  if (!pkgDoc.dsh.profile.bundles.includes(PKG_NAME)) {
    pkgDoc.dsh.profile.bundles.push(PKG_NAME)
  }
}

const transaction = planDesktopLinks({home:dshHome,before:rawBefore,pkg:pkgDoc,names})
if (dryRun) {
  console.log(JSON.stringify({
    dryRun: true,
    action: uninstall ? 'uninstall' : 'install',
    desktopPkgPath,
    nodeModulesLink,
    dependency: pkgDoc.dependencies[PKG_NAME] || null,
    inBundles: pkgDoc.dsh.profile.bundles.includes(PKG_NAME),
  }, null, 2))
  process.exit(0)
}

// Keep each original lock separately: a valid pair need not be byte-identical.
const backupDir = path.join(PLUGIN_ROOT, '_backup')
ensureDir(backupDir)
if (!fs.lstatSync(backupDir).isDirectory()) throw Error('备份目录异常 / Invalid backup directory')
const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid
const backupPath = path.join(backupDir, `desktop-package.json.${stamp}.bak`)
const lockBackups = transaction.locks.filter(c => c.before !== null).map((c,i) => ({
  file:path.join(backupDir,`desktop-${i ? 'installed-' : ''}pnpm-lock.yaml.${stamp}.bak`), before:c.before,
}))
for (const {file,before} of [{file:backupPath,before:rawBefore}, ...lockBackups]) {
  fs.writeFileSync(file,before,{flag:'wx',mode:0o600})
  if (fs.readFileSync(file,'utf8') !== before) throw Error('备份校验失败 / Backup verification failed')
}
transaction.commit()

console.log(JSON.stringify({
  ok: true,
  action: uninstall ? 'uninstalled' : 'installed',
  desktopPkgPath,
  nodeModulesLink,
  backupPath,
  lockBackups: lockBackups.map(b => b.file),
  linkSpec: uninstall ? null : linkSpec,
  bundleCount: pkgDoc.dsh.profile.bundles.length,
}, null, 2))
