import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { generateSpaceProfile } from '../lib/generator.js'
import { ensureSelfLink } from '../lib/hall/self-link.js'
import { PLUGIN_ROOT } from '../lib/paths.js'

function fixture(t) {
  const root = fs.mkdtempSync(fileURLToPath(new URL('.self-link-', import.meta.url)))
  t.after(() => { t.mock.restoreAll(); safeRemoveDir(root) })
  const dir = path.join(root, 'node_modules')
  const link = path.join(dir, 'dsh-isolated-workspaces')
  const old = path.join(root, '旧包')
  const target = path.join(root, 'new package')
  for (const name of [dir, old, target]) fs.mkdirSync(name)
  for (const name of [old, target]) fs.writeFileSync(path.join(name, 'keep'), path.basename(name))
  return { root, dir, link, old, target }
}

const read = dir => fs.readFileSync(path.join(dir, 'keep'), 'utf8')
const denied = () => Object.assign(new Error('fixture EPERM'), { code: 'EPERM' })

test('创建、等效目标幂等；旧包与新包均可作为回切目标', t => {
  const { root, dir, link, old, target } = fixture(t)
  assert.equal(ensureSelfLink(link, old), 'created')
  const alias = path.join(root, 'alias')
  fs.symlinkSync(old, alias, 'junction')
  const ino = fs.lstatSync(link, { bigint: true }).ino
  assert.equal(ensureSelfLink(link, alias), 'unchanged')
  assert.equal(fs.lstatSync(link, { bigint: true }).ino, ino)
  t.mock.method(fs, 'rmSync', () => assert.fail('联接不得走 rm'))
  for (const dest of [target, old]) {
    assert.equal(ensureSelfLink(link, dest), 'replaced')
    assert.equal(read(link), path.basename(dest))
    assert.equal(read(old), '旧包')
    assert.equal(read(target), 'new package')
    assert.deepEqual(fs.readdirSync(dir), [path.basename(link)])
  }
})

test('恢复断链，不使用会漏报的 existsSync 判断联接是否存在', t => {
  const { link, root, target } = fixture(t)
  fs.symlinkSync(path.join(root, 'missing'), link, 'junction')
  assert.equal(fs.existsSync(link), false)
  assert.equal(ensureSelfLink(link, target), 'replaced')
  assert.equal(read(link), read(target))
})

test('不覆盖真实文件、目录，不向联接父目录写入，目标不存在时保留旧联接', t => {
  const { dir, link, old, target } = fixture(t)
  fs.writeFileSync(link, 'keep')
  assert.throws(() => ensureSelfLink(link, target), /拒绝覆盖/)
  assert.equal(fs.readFileSync(link, 'utf8'), 'keep')
  fs.unlinkSync(link)
  fs.mkdirSync(link)
  assert.throws(() => ensureSelfLink(link, target), /拒绝覆盖/)
  fs.rmdirSync(link)
  fs.symlinkSync(old, link, 'junction')
  assert.throws(() => ensureSelfLink(link, `${target}-missing`), { code: 'ENOENT' })
  assert.equal(read(link), read(old))
  fs.unlinkSync(link)
  fs.rmdirSync(dir)
  fs.symlinkSync(old, dir, 'junction')
  assert.throws(() => ensureSelfLink(link, target), /父路径/)
  assert.deepEqual(fs.readdirSync(old), ['keep'])
})

test('新联接创建失败，原联接按原 inode 和目标回滚', t => {
  const { dir, link, old, target } = fixture(t)
  fs.symlinkSync(old, link, 'junction')
  const ino = fs.lstatSync(link, { bigint: true }).ino
  t.mock.method(fs, 'symlinkSync', () => { throw denied() })
  assert.throws(() => ensureSelfLink(link, target), { code: 'EPERM' })
  assert.equal(fs.lstatSync(link, { bigint: true }).ino, ino)
  assert.equal(read(link), read(old))
  assert.deepEqual(fs.readdirSync(dir), [path.basename(link)])
})

test('回滚遇并发占位，保留原联接备份与新占位内容', t => {
  const { dir, link, old, target } = fixture(t)
  fs.symlinkSync(old, link, 'junction')
  t.mock.method(fs, 'symlinkSync', () => { fs.writeFileSync(link, 'other', { flag: 'wx' }); throw denied() })
  assert.throws(() => ensureSelfLink(link, target), /回滚失败.*备份/)
  assert.equal(fs.readFileSync(link, 'utf8'), 'other')
  const backup = fs.readdirSync(dir).find(name => name.startsWith('.self-link-'))
  assert.equal(read(path.join(dir, backup)), read(old))
})

test('Windows 临时占用后重试，unlink EPERM 时仅对已核实的 junction 执行非递归 rmdir', { skip: process.platform !== 'win32' }, t => {
  const { link, old, target } = fixture(t)
  fs.symlinkSync(old, link, 'junction')
  const rename = t.mock.method(fs, 'renameSync')
  rename.mock.mockImplementationOnce(() => { throw denied() })
  t.mock.method(fs, 'unlinkSync', () => { throw denied() })
  const remove = t.mock.method(fs, 'rmdirSync')
  assert.equal(ensureSelfLink(link, target), 'replaced')
  assert.equal(rename.mock.callCount(), 2)
  assert.equal(remove.mock.callCount(), 1)
  assert.equal(remove.mock.calls[0].arguments.length, 1)
  assert.equal(read(link), read(target))
  assert.equal(read(old), '旧包')
})

test('旧空间生成器迁移实际联接并支持重复启动，拒绝被重定向的 profile', t => {
  const { root, old, target } = fixture(t)
  const installAnchor = path.join(root, 'package.json')
  fs.writeFileSync(installAnchor, '{}')
  fs.mkdirSync(path.join(root, 'lib'))
  fs.writeFileSync(path.join(root, 'lib/bin.js'), '')
  const options = { space: { id: 'ws-test', primaryDir: target }, mainHome: root, installAnchor, safeMode: true, createSnapshot: false }
  const profiles = path.join(root, 'workspaces/ws-test/profiles')
  fs.mkdirSync(path.dirname(profiles), { recursive: true })
  fs.symlinkSync(old, profiles, 'junction')
  assert.throws(() => generateSpaceProfile(options), /junction.*上级路径/)
  assert.deepEqual(fs.readdirSync(old), ['keep'])
  fs.unlinkSync(profiles)
  const link = path.join(profiles, 'web/node_modules/dsh-isolated-workspaces')
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.symlinkSync(old, link, 'junction')
  for (let i = 0; i < 2; i++) {
    const result = generateSpaceProfile(options)
    assert.ok(result.bundles.includes('dsh-isolated-workspaces'))
    assert.equal(fs.realpathSync.native(link), fs.realpathSync.native(PLUGIN_ROOT))
    assert.equal(read(old), '旧包')
  }
})
