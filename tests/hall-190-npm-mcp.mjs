import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createResourceCenter } from '../lib/resource-center.js'
import { createPoolInstaller } from '../lib/pool-installer.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { inspectNpm } from '../lib/online-npm.js'

for (const failAt of [0, 1, 2]) test(`Pool npm MCP validates async bin and resolves it synchronously (missing at ${failAt})`, async t => {
  const mainHome = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pool-bin-')))
  t.after(() => safeRemoveDir(mainHome))
  const registry = new WorkspaceRegistry({ mainHome })
  const center = createResourceCenter({ registry, mainHome })
  const source = 'dsh-fixture-server', version = '1.0.0', name = 'fixture-server'
  const info = { source, version, bins: ['serve'], registry: 'https://registry.npmjs.org',
    tarball: `https://registry.npmjs.org/${source}/-/${source}-${version}.tgz`, integrity: 'sha512-' + Buffer.alloc(64, 2).toString('base64') }
  let checks = 0, probed
  const installer = createPoolInstaller({ mainHome, registry, center, loadDeps: () => ({
    npmInfo: async () => info,
    async stageNpm(_, dir) {
      const key = `node_modules/${source}`, packageDir = path.join(dir, key)
      fs.mkdirSync(packageDir, { recursive: true })
      const root = { private: true, dependencies: { [source]: version } }
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(root))
      fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: {
        '': root, [key]: { version, resolved: info.tarball, integrity: info.integrity } } }))
      fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: source, version, bin: { serve: './serve.js' } }))
      fs.writeFileSync(path.join(packageDir, 'serve.js'), 'process.exitCode = 0\n')
      return { packageDir }
    },
    async inspectNpm(...args) {
      const result = await inspectNpm(...args)
      return ++checks === failAt ? { ...result, binPaths: {} } : result
    },
    async probeScopedProtocol(_, key, config) {
      assert.equal(key, name)
      assert.ok(fs.existsSync(config.args[0]))
      probed = config
      return { ok: true, declared: true }
    },
  }) })
  const preview = await installer.preview({ kind: 'mcp', source, name, version, scopedProtocol: true, args: ['--stdio'] })
  const install = installer.install({ token: preview.token })
  if (failAt) {
    await assert.rejects(install, /Missing MCP bin/)
    assert.equal(checks, failAt)
    assert.equal(probed, undefined)
    assert.equal(center.internal.mcpConfig({ sourceId: 'pool', name }).ok, false)
    return
  }
  const result = await install
  assert.equal(result.ok, true)
  assert.equal(checks, 2)
  const runtime = center.internal.mcpConfig({ id: result.id, sourceId: 'pool', name })
  assert.equal(runtime.ok, true)
  assert.equal(runtime.config.command, probed.command)
  assert.deepEqual(runtime.config.args, [probed.args[0], '--stdio'])
  assert.equal(runtime.config.cwd, probed.cwd)
})
