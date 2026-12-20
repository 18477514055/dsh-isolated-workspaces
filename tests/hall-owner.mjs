import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { WorkspaceRegistry } from '../lib/registry.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { resolveDshInstall } from '../lib/paths.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { connectOwner, connectOwnerSync } from '../lib/hall/owner.js'
import { dial, listen, runtimeDirectory } from '../lib/hall/owner-channel.js'

// Real private IPC, real HTTP, real spawned processes. The mock web CLI keeps
// an in-memory counter and reports booleans only; no desktop, account or model.
const web = `
import http from 'node:http'
const e = process.env
let ticks = 0
setInterval(() => ticks++, 20)
const server = http.createServer(async (req, res) => {
  if (req.url === '/relay') {
    const result = await fetch(e.DSH_WORKSPACES_BRIDGE_URL + '/catalog', { headers: {
      'x-workspace-id': e.DSH_WORKSPACES_SPACE_ID, 'x-workspace-token': e.DSH_WORKSPACES_BRIDGE_TOKEN,
    } }).catch(() => null)
    res.end(JSON.stringify({ status: result?.status, source: (await result?.json())?.services?.source }))
    return
  }
  if (req.url === '/ping') console.log('alive')
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ok: true, busy: false, pid: process.pid, ticks,
    hall: Boolean(e.DSH_HALL_TOKEN && e.DSH_HALL_ORIGIN),
    shared: Boolean(e.DSH_WORKSPACES_BRIDGE_URL && e.DSH_WORKSPACES_BRIDGE_TOKEN && e.DSH_HALL_RELAY),
    doctor: Boolean(e.DSH_WORKSPACES_DOCTOR_TOKEN),
    leaked: Boolean(e.DSH_HALL_LINK || e.DSH_HALL_OWNER || e.DSH_HALL_RESUME),
  }))
})
server.listen(0, '127.0.0.1', () => console.log('dsh web: http://127.0.0.1:' + server.address().port + '/?token=fixture'))
`
function fixture(t) {
  const mainHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hall-owner-'))
  const primaryDir = path.join(mainHome, 'project')
  fs.mkdirSync(primaryDir)
  const installAnchor = path.join(mainHome, 'package.json')
  fs.mkdirSync(path.join(mainHome, 'lib'))
  fs.writeFileSync(installAnchor, '{"type":"module"}')
  fs.writeFileSync(path.join(mainHome, 'lib', 'bin.js'), web)
  const registry = new WorkspaceRegistry({ mainHome })
  const opts = { mainHome, installAnchor, registry, executablePath: process.env.DSH_HALL_TEST_EXE || process.execPath,
    hallOrigin: 'http://127.0.0.1:31337', bootTimeoutMs: 5000 }
  const add = (isolationMode = 'normal', scope = 'full') => registry.create({
    name: randomUUID(), primaryDir, ledger: { autoInit: false }, isolationMode,
    isolationOptions: { controlPlaneScope: scope, initialCredentialsSnapshot: false },
    env: { DSH_HALL_OWNER: '1', DSH_HALL_LINK: 'do-not-inherit', DSH_HALL_TOKEN: 'do-not-inherit' },
  }).id
  const owners = [], cleanup = []
  t.after(async () => {
    const errors = []
    for (const task of cleanup.reverse()) {
      try { await task() } catch (e) { errors.push(e) }
    }
    for (const owner of owners.reverse()) {
      try { await owner.close({ all: true }) } catch (e) { t.diagnostic(`shutdown retry: ${e.message}`) }
    }
    try {
      // The test may have failed between killing the manager and reconnecting.
      // Reclaim only via authenticated IPC in this test's private home.
      if (owners.length && fs.existsSync(path.join(mainHome, '.workspace-runtime', 'proxy-port'))) {
        const reconnected = await connectOwner(opts)
        await reconnected.close({ all: true })
      }
    } catch (e) { throw new Error('夹具仍可能运行，保留临时目录：' + mainHome, { cause: e }) }
    try {
      // Windows: an exited process's working directory can stay locked briefly.
      for (let i = 0; ; i++) {
        try { await fs.promises.rm(mainHome, { recursive: true, force: true }); break }
        catch (e) { if (i >= 10) throw e; await delay(100 + i * 40) }
      }
      assert.equal(fs.existsSync(mainHome), false)
    } catch (e) { errors.push(e) }
    if (errors.length) throw new AggregateError(errors, '未完整回收本测试夹具')
  })
  return { add, opts, cleanup, shell: async () => { const owner = await connectOwner(opts); owners.push(owner); return owner } }
}
async function ping(status) {
  return (await fetch(status.origin + '/ping', { signal: AbortSignal.timeout(1500) })).json()
}
async function relay(status) {
  return (await fetch(status.origin + '/relay', { signal: AbortSignal.timeout(5000) })).json()
}
async function catalog(owner, id, token) {
  const manager = owner.hostManager
  const res = await fetch(manager.getMcpProxyUrl() + '/catalog', { headers: { 'x-workspace-id': id,
    'x-workspace-token': token || manager.instances.get(id).mcpProxyToken }, signal: AbortSignal.timeout(3000) })
  return { status: res.status, data: await res.json() }
}
async function gone(pid) {
  for (let i = 0; i < 120; i++) {
    try { process.kill(pid, 0) } catch (e) { assert.equal(e.code, 'ESRCH'); return }
    await delay(25)
  }
  assert.fail('Test process did not exit: ' + pid)
}

test('双空间在主端崩溃与壳重建时保留进程、内存和服务，官方退出统一回收', async t => {
  const { shell, add, opts, cleanup } = fixture(t)
  const a = add(), b = add('isolated')
  const owner = await shell(), manager = owner.hostManager
  const main = connectOwnerSync(opts)
  cleanup.push(() => main.close())
  assert.equal(main.hostManager.getStatus(a).busy, true)
  const [first, repeated, second] = await Promise.all([manager.start(a, { regenerate: false }),
    main.hostManager.start(a, { regenerate: false }), manager.start(b, { regenerate: false })])
  assert.equal(repeated.pid, first.pid)
  assert.notEqual(first.pid, second.pid)
  const before = await ping(first), isolated = await ping(second)
  assert.ok(before.shared && before.hall && !before.leaked)
  assert.ok(!isolated.shared && isolated.hall && !isolated.leaked)
  assert.equal((await catalog(owner, b)).status, 401)
  assert.equal((await catalog(owner, a, 'incorrect')).status, 401)
  assert.equal((await catalog(owner, a)).data.services.source, 'owner')
  await main.close({ all: true }) // A main-host unload cannot terminate the owner.
  const code = `import {connectOwnerSync} from ${JSON.stringify(new URL('../lib/hall/owner.js', import.meta.url).href)};
    import http from 'node:http';
    const o=connectOwnerSync({mainHome:process.argv[1]}); await o.ready;
    const s=http.createServer((q,r)=>r.end(JSON.stringify({ok:true,servers:[],tools:[]})));
    s.listen(0,'127.0.0.1',async()=>{await o.setMainProxyUrl('http://127.0.0.1:'+s.address().port+'/dsh-isolated-workspaces/mcp-proxy');process.send({pid:o.hostManager.getStatus(process.argv[2]).pid})})`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, opts.mainHome, a], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  cleanup.push(async () => {
    if (child.exitCode === null && !child.signalCode) { child.kill(); await gone(child.pid) }
  })
  const [message] = await once(child, 'message', { signal: AbortSignal.timeout(6000) })
  assert.equal(message.pid, first.pid)
  assert.equal((await catalog(owner, a)).data.services.source, 'main')
  assert.equal((await relay(first)).source, 'main')
  const exit = once(child, 'exit')
  child.kill('SIGKILL')
  await exit
  await owner.close()
  const next = await shell()
  assert.equal(next.ownerPid, owner.ownerPid)
  assert.equal((await catalog(next, a)).data.services.source, 'owner')
  assert.equal((await relay(first)).source, 'owner')
  const after = await ping(next.hostManager.getStatus(a))
  assert.ok(after.ticks > before.ticks)
  assert.equal(after.pid, first.pid)
  assert.equal((await ping(next.hostManager.getStatus(b))).pid, second.pid)
  t.diagnostic(`owner=${owner.ownerPid}; main=${child.pid}; normal=${first.pid}; isolated=${second.pid}; ticks=${before.ticks}->${after.ticks}`)
  assert.deepEqual(await next.close({ all: true }), { ok: true, unverified: [] })
  await Promise.all([owner.ownerPid, child.pid, first.pid, second.pid].map(gone))
})

test('管理进程异常退出：独立空间自证，重新接入原进程和原代理端口', async t => {
  const { shell, add, cleanup, opts } = fixture(t)
  const id = add(), owner = await shell()
  const main = connectOwnerSync(opts)
  cleanup.push(() => main.close())
  await main.ready
  const first = await owner.hostManager.start(id, { regenerate: false })
  const before = await ping(first), proxy = owner.hostManager.getMcpProxyUrl()
  await owner.close()
  // Exclusively this test's authenticated worker, from a new temporary home.
  process.kill(owner.ownerPid, 'SIGKILL')
  await gone(owner.ownerPid)
  assert.equal((await ping(first)).pid, first.pid)
  const next = await shell()
  await main.ensure()
  assert.equal(main.ownerPid, next.ownerPid)
  assert.notEqual(next.ownerPid, owner.ownerPid)
  assert.equal(next.hostManager.getMcpProxyUrl(), proxy)
  const recovered = await next.hostManager.start(id, { regenerate: false })
  assert.ok(recovered.reused)
  assert.equal(recovered.pid, first.pid)
  const after = await ping(recovered)
  assert.ok(after.ticks > before.ticks)
  assert.equal((await catalog(next, id)).data.services.source, 'owner')
  t.diagnostic(`manager=${owner.ownerPid}->${next.ownerPid}; space=${first.pid}; ticks=${before.ticks}->${after.ticks}`)
  await next.close({ all: true })
  await Promise.all([next.ownerPid, first.pid].map(gone))
})

test('并发冷启动只有一个管理器；原代理端口被其他监听占用时不干预，保留空间', async t => {
  const { shell, add, cleanup } = fixture(t)
  const [owner, other] = await Promise.all([shell(), shell()])
  assert.equal(other.ownerPid, owner.ownerPid)
  const id = add(), m = owner.hostManager
  const first = await m.start(id, { regenerate: false }), url = m.getMcpProxyUrl()
  await other.close()
  process.kill(owner.ownerPid, 'SIGKILL')
  await gone(owner.ownerPid)
  let connections = 0
  const unrelated = net.createServer(socket => { connections++; socket.destroy() })
  unrelated.listen(Number(new URL(url).port), '127.0.0.1')
  await once(unrelated, 'listening')
  cleanup.push(() => unrelated.close())
  assert.equal((await relay(first)).status, 503)
  await owner.ensure()
  assert.notEqual(m.getMcpProxyUrl(), url)
  assert.equal((await relay(first)).source, 'owner')
  assert.equal(connections, 0)
  assert.equal((await ping(first)).pid, first.pid)
  await owner.close({ all: true })
  await gone(first.pid)
  assert.ok(unrelated.listening)
})

test('minimal、安全模式、体检租约和并发重入边界', async t => {
  const { shell, add } = fixture(t)
  const a = add('isolated', 'minimal'), b = add(), owner = await shell(), m = owner.hostManager
  assert.equal(m.supportsDoctorLease, true)
  const minimal = await ping(await m.start(a, { regenerate: false }))
  assert.ok(!minimal.hall && !minimal.shared && !minimal.leaked)
  const safe = await ping(await m.start(b, { safeMode: true, regenerate: false }))
  assert.ok(!safe.hall && !safe.leaked)
  const doctorLease = randomUUID()
  await assert.rejects(m.start(b, { doctorLease, regenerate: false }), /已在使用/)
  await m.stop(b)
  const wake = await m.start(b, { doctorLease, regenerate: false })
  assert.ok((await ping(wake)).doctor)
  await m.start(b, { regenerate: false })
  assert.deepEqual(await m.stop(b, { doctorLease }), { ok: false, reason: 'lease' })
  assert.equal((await ping(wake)).pid, wake.pid)
  await m.stop(b)
  await m.start(b, { doctorLease, regenerate: false })
  assert.equal((await m.stop(b, { doctorLease })).ok, true)
})

test('伪造 PID 标记不接管、不重启、不停止无关进程', async t => {
  const { shell, add, opts } = fixture(t)
  const id = add()
  fs.writeFileSync(path.join(runtimeDirectory(opts.mainHome), `space-${id}.json`), JSON.stringify({ pid: process.pid, generation: randomUUID() }))
  const owner = await shell()
  await assert.rejects(owner.hostManager.start(id, { regenerate: false }), /拒绝重复启动/)
  await assert.rejects(owner.hostManager.stop(id, { force: true }), /未通过核验/)
  assert.deepEqual((await owner.close({ all: true })).unverified, [id])
})

test('救援主端不重复启动独立空间，标记损坏也保守拦截，退出后可正常启动', async t => {
  const { shell, add, opts, cleanup } = fixture(t)
  const id = add(), owner = await shell(), rescue = new SpaceHostManager(opts)
  cleanup.push(() => rescue.stopAll())
  const first = await owner.hostManager.start(id, { regenerate: false })
  await assert.rejects(rescue.start(id, { regenerate: false }), /拒绝重复启动/)
  assert.equal((await ping(first)).pid, first.pid)
  await owner.close({ all: true })
  const file = path.join(runtimeDirectory(opts.mainHome), `space-${id}.json`)
  const next = await rescue.start(id, { regenerate: false })
  assert.equal(next.state, 'running')
  await rescue.stop(id)
  fs.writeFileSync(file, 'broken')
  await assert.rejects(rescue.start(id, { regenerate: false }), /拒绝重复启动/)
  fs.writeFileSync(file, JSON.stringify({ pid: -1 }))
  await assert.rejects(rescue.start(id, { regenerate: false }), /拒绝重复启动/)
})

test('损坏的一次性公钥不能取得管理通道', async t => {
  const { opts, cleanup } = fixture(t)
  const dir = runtimeDirectory(opts.mainHome)
  let opened = false
  const server = await listen(dir, 'owner', () => { opened = true })
  cleanup.push(() => server.close())
  const fsWrite = fs.writeFileSync
  t.mock.method(fs, 'writeFileSync', (file, key, ...args) => fsWrite(file, key.toString().replace('PUBLIC KEY', 'INVALID KEY'), ...args))
  await assert.rejects(dial(dir, 'owner'), /身份核验/)
  assert.equal(opened, false)
})

if (process.env.DSH_HALL_TEST_REAL === '1') test('真实临时 DSH web：冷启动、管理器重建、原登录态与活动接口、全部回收', async t => {
  const install = resolveDshInstall({ executablePath: process.env.DSH_HALL_TEST_EXE })
  assert.ok(install.executablePath && install.installAnchor && install.dshBinPath)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hall-real-owner-'))
  const mainHome = path.join(root, 'home'), primaryDir = path.join(root, 'project')
  const profile = path.join(mainHome, 'profiles', 'desktop')
  fs.mkdirSync(primaryDir)
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ name: 'owner-staging', dsh: { profile: {
    bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
  } } }))
  const registry = new WorkspaceRegistry({ mainHome })
  const { id } = registry.create({ name: 'offline', primaryDir, isolationMode: 'isolated',
    isolationOptions: { initialCredentialsSnapshot: false }, ledger: { autoInit: false } })
  const opts = { ...install, registry, mainHome, hallOrigin: 'http://127.0.0.1:31337' }
  let owner
  try {
    owner = await connectOwner(opts)
    const first = await owner.hostManager.start(id)
    const auth = await fetch(first.launchUrl, { redirect: 'manual' })
    const cookie = auth.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)
    const active = async () => {
      const response = await fetch(first.origin + '/dsh-isolated-workspaces/activity', { headers: { cookie }, redirect: 'manual' })
      assert.equal(response.status, 200)
      assert.equal((await response.json()).ok, true)
    }
    await active()
    const oldPid = owner.ownerPid
    process.kill(oldPid, 'SIGKILL')
    await gone(oldPid)
    await active()
    await owner.ensure()
    assert.notEqual(oldPid, owner.ownerPid)
    const resumed = await owner.hostManager.start(id)
    assert.ok(resumed.reused && resumed.pid === first.pid && resumed.origin === first.origin)
    await active()
    t.diagnostic(`real web=${first.pid}; owner=${oldPid}->${owner.ownerPid}; cookie HTTP 200 before, during and after recovery`)
    await owner.close({ all: true })
    await Promise.all([owner.ownerPid, first.pid].map(gone))
  } finally {
    await owner?.close({ all: true })
    safeRemoveDir(root)
  }
})
