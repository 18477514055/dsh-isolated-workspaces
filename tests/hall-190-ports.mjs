// Real registry, loopback sockets and process state machine. The tiny CLI
// stand-in lives in this test process; it never launches DSH or opens a browser.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { prepareCreation } from '../lib/creation.js'
import { SpaceHostManager } from '../lib/host-manager.js'

const opts = { regenerate: false }
const busy = { code: 'WEB_PORT_CONFLICT' }
const listen = async port => {
  const socket = net.createServer(peer => peer.destroy())
  socket.listen({ host: '127.0.0.1', port, exclusive: true })
  await once(socket, 'listening')
  return socket
}
const close = socket => new Promise(resolve => socket.close(resolve))

function fixture(t) {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hall-190-ports-'))
  const registry = new WorkspaceRegistry({ mainHome })
  const managers = [], servers = [], attempts = []
  t.after(async () => {
    for (const host of managers) await host.stopAll()
    for (const server of servers) if (server.listening) await close(server)
    safeRemoveDir(mainHome)
  })
  const hold = async port => {
    const server = await listen(port)
    servers.push(server)
    return server
  }
  const add = input => registry.create({ primaryDir: mainHome, name: 'fixture', ...input })
  const host = (onBind = port => port) => {
    const hm = new SpaceHostManager({ registry: new WorkspaceRegistry({ mainHome }), bootTimeoutMs: 5000 })
    managers.push(hm)
    hm.install = { executablePath: process.execPath, dshBinPath: import.meta.filename }
    hm.spawnChild = (_, args) => {
      const port = Number(args[args.indexOf('--port') + 1])
      attempts.push(port)
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null, signalCode: null,
      })
      const exit = code => { child.exitCode = code; child.emit('exit', code, null) }
      let bound
      child.kill = () => {
        if (bound?.listening) bound.close(() => exit(0))
        else queueMicrotask(() => exit(0))
        return true
      }
      queueMicrotask(async () => {
        try {
          const requested = await onBind(port)
          bound = await hold(requested)
          child.stdout.emit('data', `dsh web: http://127.0.0.1:${bound.address().port}/?token=fixture\n`)
        } catch (e) {
          child.stderr.emit('data', `listen ${e.code} 127.0.0.1:${port}`)
          exit(1)
        }
      })
      return child
    }
    return hm
  }
  return { registry, add, host, hold, attempts, mainHome }
}

test('自动端口跨管理器重启复用，冲突后新端口持久 / stable and collision-safe origins', async t => {
  const { add, host, registry, mainHome, hold } = fixture(t)
  const { id } = add({ assignedWebPort: 12345 })
  assert.equal(registry.get(id).webPort, 0)
  assert.equal(registry.get(id).assignedWebPort, null)
  const a = host(), b = host()
  const first = await a.start(id, opts)
  assert.ok(first.port >= 1024)
  assert.equal(registry.get(id).assignedWebPort, first.port)
  await a.stop(id)
  assert.equal((await b.start(id, opts)).origin, first.origin)
  await b.stop(id)
  const occupant = await hold(first.port)
  const [next, joined] = await Promise.all([a.start(id, opts), a.start(id, opts)])
  assert.notEqual(next.port, first.port)
  assert.equal(joined.port, next.port)
  assert.equal(joined.reused, true)
  assert.equal(occupant.listening, true)
  assert.equal(registry.get(id).assignedWebPort, next.port)
  const file = path.join(resolveSpaceHome(mainHome, id), 'workspace.json')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).assignedWebPort, next.port)
  await close(occupant)
  await a.stop(id)
  assert.equal((await b.start(id, opts)).origin, next.origin)
  await b.stop(id)
  for (const webPort of [first.port, next.port]) assert.throws(() => add({ webPort }), busy)
  assert.equal(registry.update(id, { assignedWebPort: first.port }).assignedWebPort, next.port)
})

test('固定端口被占用明确失败，不劫持、不漂移 / manual port never falls back', async t => {
  const { add, host, registry, hold, attempts } = fixture(t)
  const blocker = await hold(0), webPort = blocker.address().port
  const hm = host()
  await assert.rejects(hm.checkWebPort(null, webPort), busy)
  const { id } = add({ webPort })
  await assert.rejects(hm.start(id, opts), busy)
  assert.equal(hm.getStatus(id).state, 'crashed')
  assert.equal(hm.getStatus(id).origin, null)
  assert.equal(attempts.length, 0)
  assert.equal(blocker.listening, true)
  assert.equal(registry.get(id).assignedWebPort, null)
  await close(blocker)
  assert.equal(await hm.checkWebPort(id, webPort), true)
  assert.equal((await hm.start(id, opts)).port, webPort)
  assert.equal(await hm.checkWebPort(id, webPort), true)
  await hm.stop(id)
  await assert.rejects(hm.checkWebPort(null, webPort), busy)
  assert.equal(registry.update(id, { webPort: 0 }).webPort, 0)
  assert.equal((await hm.start(id, opts)).port, webPort)
})

test('克隆、模板、归档、软删除保护历史来源 / origin identity is not portable', async t => {
  const { mainHome, registry, add, host } = fixture(t)
  const { id } = add({ allowedGroups: [] }), hm = host()
  const { port } = await hm.start(id, opts)
  await hm.stop(id)
  registry.update(id, { webPort: port })
  assert.throws(()=>registry.clone(id))
  const clone = registry.clone(id,{primaryDir:mainHome})
  assert.equal(clone.webPort, 0)
  assert.equal(clone.assignedWebPort, null)
  assert.notEqual((await hm.start(clone.id, opts)).port, port)
  const tpl = registry.exportTemplate(id)
  assert.equal('assignedWebPort' in tpl || 'webPort' in tpl, false)
  registry.saveTemplate('plain', { ...tpl, webPort: port, assignedWebPort: port })
  assert.equal(registry.applyTemplateToSpace(id, 'plain').space.webPort, port)
  assert.equal(registry.get(id).assignedWebPort, port)
  for (const creationMode of ['quick', 'custom', 'copy', 'template']) {
    const input = { name: 'new', primaryDir: mainHome, creationMode, copyFrom: id, templateName: 'plain' }
    const prepared = prepareCreation({ registry, input })
    assert.equal(registry.create(prepared).webPort, 0)
    const manual = prepareCreation({ registry, input: { ...input, webPort: port } })
    if(creationMode==='quick')assert.equal(registry.create(manual).webPort,0,'quick only accepts a name and folder')
    else assert.throws(() => registry.create(manual), busy)
  }
  registry.setArchived(id, true)
  assert.throws(() => registry.update(clone.id, { webPort: port }), busy)
  registry.remove(id)
  assert.throws(() => add({ id, webPort: port }), busy)
  assert.notEqual(add({ id }).id, id)
})

test('拒绝非法端口及插件端口 / guard browser and plugin ports', async t => {
  const { add, host, registry } = fixture(t)
  const { id } = add({ isolatedPorts: { plugin: 18812 } })
  const hm = host()
  for (const webPort of [null, false, '4000', -1, 1023, 65536, 4000.1, 6000, 10080]) {
    assert.throws(() => registry.update(id, { webPort }), { code: 'INVALID_WEB_PORT' })
    await assert.rejects(hm.checkWebPort(null, webPort), { code: 'INVALID_WEB_PORT' })
  }
  assert.throws(() => add({ webPort: 18812 }), busy)
  assert.throws(() => registry.update(id, { webPort: 18812 }), busy)
  assert.equal(registry.get(id).webPort, 0)
})

test('探测后绑定竞争，仅自动模式有限重试 / bind race persists the real winner', async t => {
  const { add, host, registry, hold, attempts } = fixture(t)
  const { id } = add()
  let blocker
  const hm = host(async port => {
    if (!blocker) blocker = await hold(port)
    return port
  })
  const result = await hm.start(id, opts)
  assert.equal(attempts.length, 2)
  assert.notEqual(result.port, attempts[0])
  assert.equal(registry.get(id).assignedWebPort, attempts[1])
  assert.equal(blocker.listening, true)
  assert.equal(registry.load().webPortOwners[attempts[0]], undefined)
})

test('就绪时复核端口与落盘，冲突或失败不发 URL / fail closed before publication', async t => {
  const { add, host, registry } = fixture(t)
  const source = add(), other = add(), first = host()
  const { port } = await first.start(source.id, opts)
  await first.stop(source.id)
  for (const redirect of [true, false]) {
    const hm = host(candidate => redirect ? port : candidate)
    if (!redirect) hm.registry.recordWebPort = () => { throw Error('save failed') }
    let published = false
    hm.on('status', status => { if (status.launchUrl || status.origin) published = true })
    await assert.rejects(hm.start(other.id, opts), redirect ? busy : /save failed/)
    assert.equal(published, false)
    assert.equal(registry.get(other.id).assignedWebPort, null)
    assert.equal(hm.getStatus(other.id).state, 'crashed')
    await hm.stop(other.id)
  }
})
