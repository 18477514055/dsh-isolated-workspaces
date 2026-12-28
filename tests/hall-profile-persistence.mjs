import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  addDirectMcpToSpace, generateSpaceProfile, migrateSpaceIsolationMode,
  readSpaceDirectMcpServers, readSpaceExclusivePlugins, removeSpaceExclusivePlugin, syncWhitelistedMcpRowsToSpace,
} from '../lib/generator.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { createIsolationPlans } from '../lib/isolation-plan.js'

const connectors = '@deepseek-ai/dsh-client-ui-connectors'
const market = '@deepseek-ai/dsh-experimental-plugin-market-bundle'
const mainYaml = '- insert:\n    - id: mcp-server-demo\n      name: "@deepseek-ai/dsh-mcp-manager/server"\n      config: { serverName: demo, command: desktop }\n'
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const put = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj))

function fixture(t, isolationMode = 'normal') {
  const mainHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-profile-'))
  t.after(() => safeRemoveDir(mainHome))
  const desktop = path.join(mainHome, 'profiles', 'desktop')
  const primaryDir = path.join(mainHome, 'project')
  const installAnchor = path.join(mainHome, 'package.json')
  fs.mkdirSync(desktop, { recursive: true })
  fs.mkdirSync(primaryDir)
  put(installAnchor, {})
  put(path.join(desktop, 'package.json'), { dsh: { profile: { bundles: [connectors, market] } } })
  const source = path.join(desktop, 'cordis.patch.yml')
  fs.writeFileSync(source, mainYaml)
  const space = { id: 'ws-example', primaryDir, plugins: [], isolationMode,
    isolationOptions: { initialCredentialsSnapshot: false }, allowedGroups: ['mcp:demo'] }
  const options = { mainHome, space, installAnchor, createSnapshot: false }
  const direct = { mainHome, spaceId: space.id, installAnchor }
  const profile = path.join(resolveSpaceHome(mainHome, space.id), 'profiles', 'web')
  const pkg = path.join(profile, 'package.json')
  const patch = path.join(profile, 'cordis.patch.yml')
  const boot = (safeMode = false) => generateSpaceProfile({ ...options, safeMode })
  const switchTo = toMode => {
    const fromMode = space.isolationMode
    space.isolationMode = toMode
    migrateSpaceIsolationMode({ ...options, fromMode, toMode })
  }
  const servers = () => readSpaceDirectMcpServers({ ...direct, includeDisabled: true })
  const customize = name => addDirectMcpToSpace({ ...direct, serverName: name, serverConfig: { command: 'custom' } })
  boot()
  const safeRestart = () => { boot(true); boot() }
  return { source, options, direct, pkg, patch, boot, safeRestart, switchTo, servers, customize }
}

test('连续安全启动只暂停加载，恢复普通启动后保留独占插件的依赖和开关', t => {
  const { pkg, patch, boot, safeRestart, switchTo, direct } = fixture(t)
  const installed = read(pkg)
  Object.assign(installed.dependencies, { local: '1.2.3', inactive: '2.0.0', retired: '3.0.0' })
  installed.dsh.profile.bundles.push('local', 'retired', 'bundle-only')
  put(pkg, installed)
  const before = readSpaceExclusivePlugins(direct)
  fs.appendFileSync(patch, '\n- id: locale\n  config: { preference: fr }\n')
  for (let i = 0; i < 2; i++) {
    boot(true)
    assert.deepEqual(read(pkg).dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-isolated-workspaces'])
    assert.deepEqual(Object.keys(read(pkg).dependencies), ['dsh-isolated-workspaces'])
    assert.deepEqual(readSpaceExclusivePlugins(direct), before)
  }
  assert.ok(removeSpaceExclusivePlugin({ ...direct, pluginName: 'retired' }).removedFromPkg)
  for (const next of [boot, () => switchTo('isolated'), safeRestart, () => switchTo('normal')]) {
    next()
    const restored = read(pkg)
    assert.equal(restored.dependencies.local, '1.2.3')
    assert.equal(restored.dependencies.inactive, '2.0.0')
    assert.equal(restored.dependencies.retired, undefined)
    for (const name of ['local', 'bundle-only', connectors, market]) assert.ok(restored.dsh.profile.bundles.includes(name))
    for (const name of ['inactive', 'retired']) assert.ok(!restored.dsh.profile.bundles.includes(name))
    assert.match(fs.readFileSync(patch, 'utf8'), /preference: fr/)
  }
})

test('默认连接器和市场手动关闭跨多次冷启、模式切换和安全启动，显式重新启用有效', t => {
  const { pkg, boot, safeRestart, switchTo } = fixture(t)
  const initial = read(pkg)
  for (const name of [connectors, market]) assert.ok(initial.dsh.profile.bundles.includes(name))
  initial.dsh.profile.bundles = initial.dsh.profile.bundles.filter(n => n !== connectors && n !== market)
  put(pkg, initial)
  for (const next of [boot, boot, () => switchTo('isolated'), safeRestart, () => switchTo('normal')]) {
    next()
    for (const name of [connectors, market]) assert.ok(!read(pkg).dsh.profile.bundles.includes(name), name)
  }
  const enabled = read(pkg)
  enabled.dsh.profile.bundles.push(connectors)
  put(pkg, enabled)
  boot()
  boot()
  assert.ok(read(pkg).dsh.profile.bundles.includes(connectors))
  assert.ok(!read(pkg).dsh.profile.bundles.includes(market))
})

for (const mode of ['normal', 'isolated']) {
  test(`${mode} 主端读取异常不清除直连；来源移除仅影响普通镜像，不删除隔离副本`, t => {
    const { source, boot, servers, customize,options } = fixture(t, mode)
    customize('demo')
    customize('private')
    const before = servers()
    assert.equal(before.demo.command, 'custom')
    assert.equal(before.demo.disabled, false)
    for (const invalid of ['- insert: [\n', '', '  \n', '# partial\n']) {
      fs.writeFileSync(source, invalid)
      assert.deepEqual(boot().manifest.managedWhitelistMcpServers, ['demo'])
      assert.deepEqual(servers(), before)
    }
    fs.unlinkSync(source)
    assert.deepEqual(boot().manifest.managedWhitelistMcpServers, ['demo'])
    assert.deepEqual(servers(), before)
    fs.mkdirSync(source) // EISDIR，不依赖权限或操作系统 ACL
    assert.deepEqual(boot().manifest.managedWhitelistMcpServers, ['demo'])
    assert.deepEqual(servers(), before)
    fs.rmdirSync(source)
    fs.writeFileSync(source, mainYaml)
    boot()
    assert.deepEqual(servers(), before)
    fs.writeFileSync(source, mode === 'normal' ? '[]\n' : '- id: locale\n  config: { preference: fr }\n')
    if(mode==='isolated') {
      // Q87/102: removing the upstream connection is not a request to delete
      // a local, independently edited copy. Explicit local revocation still is.
      assert.deepEqual(boot().manifest.managedWhitelistMcpServers,['demo'])
      assert.deepEqual(servers(),before)
      fs.writeFileSync(source,mainYaml.replace('command: desktop','command: new-source'))
      boot();assert.deepEqual(servers(),before)
      options.space.allowedGroups=[]
      assert.deepEqual(syncWhitelistedMcpRowsToSpace({...options,updateManifest:true}).removed,['demo'])
    }
    assert.deepEqual(boot().manifest.managedWhitelistMcpServers, [])
    assert.deepEqual(servers(), { private: before.private })
  })
}

test('主端损坏时仍尊重空间主动取消白名单；缺少原共享证据时不因同名重新借用', t => {
  const { source, servers, options, boot, switchTo, customize } = fixture(t)
  customize('private')
  fs.writeFileSync(source, '- insert: [\n')
  options.space.allowedGroups = []
  const sync = syncWhitelistedMcpRowsToSpace({ ...options, updateManifest: true })
  assert.deepEqual(sync.removed, ['demo'])
  assert.deepEqual(Object.keys(servers()), ['private'])
  options.space.allowedGroups = ['mcp:demo']
  fs.writeFileSync(source, mainYaml)
  boot()
  assert.equal(servers().demo.disabled, true)
  switchTo('isolated')
  assert.equal(servers().demo.disabled, false)
  switchTo('normal')
  // The low-level generator has no reviewed origin record or content hash.
  assert.equal(servers().demo.disabled, false)
  assert.equal(servers().demo.command,'desktop')
  assert.equal(servers().private.command, 'custom')
})

for(const change of ['none','local','source','removed'])test(`Q169 有来源记录的 MCP 经真实切换计划回普通；变更=${change}`,async t=>{
  const {options,servers,customize,source}=fixture(t)
  const {mainHome,installAnchor,space}=options,spaceId=space.id
  const registry=new WorkspaceRegistry({mainHome})
  const rec=registry.create({...space,name:'Origin verification'})
  assert.equal(rec.id,spaceId)
  const hostManager={getStatus:()=>({state:'stopped'}),inspectSpaceActivity:async()=>({unknown:false,hasBlockingWork:false})}
  const plans=createIsolationPlans({registry,mainHome,installAnchor,hostManager})
  t.after(()=>plans.dispose())
  const run=args=>plans.run({spaceId,...args},{id:'main',human:true,hall:true})
  const move=async isolationMode=>{
    const p=await run({action:'preview',isolationMode});assert.equal(p.state,'preview',JSON.stringify(p))
    const r=await run({action:'commit',planId:p.planId});assert.equal(r.state,'done',JSON.stringify(r))
    assert.equal(registry.get(spaceId).isolationMode,isolationMode)
    return r
  }
  assert.equal(servers().demo.disabled,true)
  await move('isolated')
  assert.equal(servers().demo.disabled,false);assert.equal(servers().demo.command,'desktop')
  if(change==='local')customize('demo')
  if(change==='source')fs.writeFileSync(source,mainYaml.replace('command: desktop','command: replacement'))
  if(change==='removed')fs.writeFileSync(source,'[]\n')
  const before=servers().demo
  const result=await move('normal')
  assert.equal(result.conflicts.includes('mcp:demo'),change!=='none')
  if(change==='none')assert.deepEqual(servers().demo,{...before,disabled:true})
  else assert.deepEqual(servers().demo,before,'冲突时保留本地，不换用同名来源')
  const snapshot=servers().demo
  generateSpaceProfile({...options,space:registry.get(spaceId)})
  assert.deepEqual(servers().demo,snapshot,'冷启动延续已复核的恢复/保留决定')
})
