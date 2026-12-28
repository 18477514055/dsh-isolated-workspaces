/**
 * task-69 专项回归：官方入口在本实例内改过的设置，重启（再次 generateSpaceProfile）后不复活、不丢失。
 * 仅用 realpath 后的 mkdtemp 临时目录；不触碰真实档案、不启动 Host。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseDocument } from 'yaml'
import { WorkspaceRegistry } from '../lib/registry.js'
import { generateSpaceProfile, readSpacePiAiProviders } from '../lib/generator.js'
import { prepareCreation, finishCreation } from '../lib/creation.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveSpaceHome } from '../lib/paths.js'

const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2))
}
const read = file => fs.readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))
const realTmp = () => fs.realpathSync.native(os.tmpdir())

const mainPatchYaml = [
  '- id: locale',
  '  config: { preference: zh }',
  '- id: ui-theme',
  '  config: { preference: dark, fontSize: 15 }',
  '- id: subagent',
  '  config: { maxDepth: 3, maxActiveSubagents: 5 }',
  '- id: agent-loop',
  '  config: { maxParallelToolCalls: 50 }',
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      mainprov:',
  '        displayName: Main Provider',
  '        api: openai-completions',
  '        apiKeyEnv: MAIN_FIXTURE_KEY',
  '        baseURL: https://main.invalid/v1',
  '        models:',
  '          - id: main-model',
  '            name: Main Model',
  '- insert:',
  '    - id: mcp-server-alpha',
  "      name: '@deepseek-ai/dsh-mcp-manager/server'",
  '      config:',
  '        serverName: alpha',
  '        transport: stdio',
  '        command: node',
  "        args: ['alpha-main.js']",
  '    - id: mcp-server-beta',
  "      name: '@deepseek-ai/dsh-mcp-manager/server'",
  '      disabled: true',
  '      config:',
  '        serverName: beta',
  '        transport: stdio',
  '        command: node',
  "        args: ['beta-main.js']",
  '',
].join('\n')

function setup(t) {
  const root = fs.mkdtempSync(path.join(realTmp(), 'dsh-next-drift-'))
  t.after(() => safeRemoveDir(root))
  const mainHome = path.join(root, 'home')
  const desktop = path.join(mainHome, 'profiles', 'desktop')
  const mainPatch = path.join(desktop, 'cordis.patch.yml')
  const project = path.join(root, 'project')
  fs.mkdirSync(project, { recursive: true })
  const installAnchor = path.join(root, 'package.json')
  put(installAnchor, {})
  put(path.join(desktop, 'package.json'), {
    name: 'fixture-main',
    dependencies: {
      '@deepseek-ai/dsh-base': '1.0.0-fixture',
      'demo-plugin-a': '1.0.0',
    },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'demo-plugin-a'] } },
  })
  // 非空真实插件包内容（普通模式以 Junction 指向主端包目录）
  put(path.join(desktop, 'node_modules', 'demo-plugin-a', 'package.json'), { name: 'demo-plugin-a', version: '1.0.0' })
  put(path.join(desktop, 'node_modules', 'demo-plugin-a', 'lib', 'index.js'), 'export const marker = "demo-plugin-a-non-empty"\n')
  put(mainPatch, mainPatchYaml)
  put(path.join(mainHome, '.credentials.yaml'), 'version: 1\nrefs:\n  MAIN_FIXTURE_KEY: main-only-fixture\n')
  put(path.join(mainHome, 'AGENTS.md'), '# Main global instructions\nMAIN-GLOBAL-V1\n')
  put(path.join(mainHome, '.agents', 'AGENTS.md'), '# Shared agents instructions\nSHARED-AGENTS-V1\n')
  const registry = new WorkspaceRegistry({ mainHome })

  const createWith = (body, { finish = true } = {}) => {
    const prepared = prepareCreation({ registry, mainHome, input: body, installAnchor })
    const space = registry.create(prepared)
    const gen = generateSpaceProfile({
      space,
      mainHome,
      createSnapshot: false,
      installAnchor,
      allSpaces: registry.list({ includeArchived: true }),
    })
    const finalSpace = gen.isolatedPortsChanged && gen.isolatedPorts
      ? registry.update(space.id, { isolatedPorts: gen.isolatedPorts })
      : registry.get(space.id) || space
    const fin = finish ? finishCreation({ registry, mainHome, space: finalSpace, input: body, installAnchor }) : null
    const home = resolveSpaceHome(mainHome, finalSpace.id)
    const profile = path.join(home, 'profiles', 'web')
    return {
      space: finalSpace,
      prepared,
      gen,
      fin,
      home,
      profile,
      patch: path.join(profile, 'cordis.patch.yml'),
      pkg: path.join(profile, 'package.json'),
      manifest: path.join(profile, 'manifest.json'),
    }
  }
  const regenerate = (spaceId, extra = {}) => {
    const gen = generateSpaceProfile({
      space: registry.get(spaceId),
      mainHome,
      createSnapshot: false,
      installAnchor,
      ...extra,
    })
    // 与 host-manager 启动/重启路径一致：官方回读出的模型变化写回注册表。
    if (gen.officialProvidersSynced?.changed && gen.officialProvidersSynced.nextModels) {
      registry.update(spaceId, { models: gen.officialProvidersSynced.nextModels })
    }
    return gen
  }
  return { root, mainHome, desktop, mainPatch, project, installAnchor, registry, createWith, regenerate }
}

// ---- 模拟官方入口写入的最小等价操作（对照已装 DSH 0.3.0-rc.2 的 config-editor / plugin-manager） ----
const jsTag = { tag: 'tag:yaml.org,2002:js', resolve: (value) => value }

/** 官方 ConfigEditor.edit：改最后一个 id 匹配、非 insert、无 name 或 name 相同的 override 行。 */
function officialEditConfig(file, id, entryName, change) {
  const doc = parseDocument(read(file), { customTags: [jsTag] })
  assert.equal(doc.errors.length, 0)
  const items = doc.contents.items
  let found = -1
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item?.get?.('id') !== id || item.has('insert')) continue
    const name = item.get('name')
    if (name && name !== entryName) continue
    found = i
    break
  }
  assert.ok(found >= 0, `officialEditConfig: row ${id} not found`)
  const base = doc.getIn([found, 'config'], true)?.toJSON?.() ?? {}
  const next = change(structuredClone(base))
  doc.setIn([found, 'config'], doc.createNode(next))
  fs.writeFileSync(file, String(doc))
}

/** 官方 ConfigEditor.edit 在没有任何可改写的 override 行时：在文件末尾 document.add 一条带 name 的配置行。 */
function officialAppendRow(file, row) {
  const doc = parseDocument(read(file), { customTags: [jsTag] })
  doc.add(doc.createNode(row))
  fs.writeFileSync(file, String(doc))
}

/** 官方 ConfigEditor.insert：在文件末尾追加（或并入最后一个 insert 行）一条新行。 */
function officialInsertRow(file, row) {
  const doc = parseDocument(read(file), { customTags: [jsTag] })
  const items = doc.contents.items
  const last = items.at(-1)
  const list = last?.get?.('insert')
  if (last?.has?.('insert') && list?.items) {
    list.add(doc.createNode(row))
  } else {
    doc.add(doc.createNode({ insert: [row] }))
  }
  fs.writeFileSync(file, String(doc))
}

/** 官方 ConfigEditor.remove：删除某 id 的 insert 行及其全部顶层 override。 */
function officialRemoveRow(file, id) {
  const doc = parseDocument(read(file), { customTags: [jsTag] })
  const items = doc.contents.items
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    const list = item?.get?.('insert')
    if (list?.items) {
      for (let j = list.items.length - 1; j >= 0; j--) if (list.items[j]?.get?.('id') === id) list.items.splice(j, 1)
      if (!list.items.length) items.splice(i, 1)
    } else if (item?.get?.('id') === id) items.splice(i, 1)
  }
  fs.writeFileSync(file, String(doc))
}

/** 官方 plugin-manager.writePluginEnabled：在文件末尾追加/更新只有 id+disabled 的顶层 override。 */
function officialWritePluginEnabled(file, id, enabled) {
  const doc = parseDocument(read(file), { customTags: [jsTag] })
  const items = doc.contents.items
  let found = -1
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item?.get?.('id') === id && !item.has('insert')) { found = i; break }
  }
  if (found >= 0) doc.setIn([found, 'disabled'], !enabled)
  else doc.add(doc.createNode({ id, disabled: !enabled }))
  fs.writeFileSync(file, String(doc))
}

/** 官方 plugin-manager.selectBundle(enabled=false)：只从 bundles 移除，保留 dependencies 与安装目录。 */
function officialDisableBundle(pkgFile, name) {
  const pkg = json(pkgFile)
  pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(b => b !== name)
  put(pkgFile, pkg)
}

/** 官方 plugin-manager.removeBundle：pnpm remove —— 依赖、bundles 与空间 node_modules 副本一起消失。 */
function officialRemoveBundle(pkgFile, profileDir, name) {
  const pkg = json(pkgFile)
  pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(b => b !== name)
  if (pkg.dependencies) delete pkg.dependencies[name]
  put(pkgFile, pkg)
  const dest = path.join(profileDir, 'node_modules', ...name.split('/'))
  const st = fs.lstatSync(dest, { throwIfNoEntry: false })
  if (st?.isSymbolicLink()) fs.unlinkSync(dest)
  else if (st) safeRemoveDir(dest)
}

function bundlesOf(pkgFile) { return json(pkgFile).dsh.profile.bundles }
function mcpInsertRows(patchFile, server) {
  const doc = parseDocument(read(patchFile), { customTags: [jsTag] })
  const rows = []
  for (const item of doc.contents.items) {
    const list = item?.get?.('insert')
    if (!list?.items) continue
    for (const sub of list.items) {
      const o = sub.toJSON()
      if (o?.name === '@deepseek-ai/dsh-mcp-manager/server' && o?.config?.serverName === server) rows.push(o)
    }
  }
  return rows
}

test('插件：官方禁用/移除本空间已选的非空插件后，重启不复活；大厅仍可显式重新勾选', t => {
  const { registry, createWith, regenerate, mainHome, desktop, project } = setup(t)
  const created = createWith({ name: 'Plugin Drift', primaryDir: project, creationMode: 'custom', plugins: ['demo-plugin-a'] })
  const { space, pkg, profile } = created
  const linkPath = path.join(profile, 'node_modules', 'demo-plugin-a')
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, '普通模式应指向主端非空插件目录')
  assert.equal(fs.existsSync(path.join(linkPath, 'lib', 'index.js')), true)
  assert.ok(bundlesOf(pkg).includes('demo-plugin-a'))
  assert.equal(json(pkg).dependencies['demo-plugin-a'], '1.0.0')

  // ① 官方入口禁用 bundle：仅从 bundles 移除，保留依赖与安装目录（selectBundle(false)）
  officialDisableBundle(pkg, 'demo-plugin-a')
  for (let round = 0; round < 2; round++) {
    const gen = regenerate(space.id)
    assert.equal(bundlesOf(pkg).includes('demo-plugin-a'), false)
    assert.equal(json(pkg).dependencies['demo-plugin-a'], '1.0.0', '禁用不是卸载，依赖应保留')
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(),true,'仅禁用时保留原联接')
    assert.ok(gen.manifest.disabledSelectedBundles.includes('demo-plugin-a'))
    assert.ok(read(created.manifest).includes('demo-plugin-a'))
  }
  // 旧入口把禁用态记进 manifest 后，再经安全模式/普通模式往返也不复活
  regenerate(space.id, { safeMode: true })
  assert.equal(bundlesOf(pkg).includes('demo-plugin-a'), false)
  regenerate(space.id)
  assert.equal(bundlesOf(pkg).includes('demo-plugin-a'), false)

  // ② 官方入口移除（pnpm remove）：依赖、bundles、空间 node_modules 副本一起消失
  officialRemoveBundle(pkg, profile, 'demo-plugin-a')
  for (let round = 0; round < 2; round++) {
    const gen = regenerate(space.id)
    assert.equal(bundlesOf(pkg).includes('demo-plugin-a'), false)
    assert.equal(Object.hasOwn(json(pkg).dependencies, 'demo-plugin-a'), false)
    assert.equal(fs.lstatSync(linkPath, { throwIfNoEntry: false }), undefined, '移除后不得重建联接')
    assert.ok(gen.manifest.disabledSelectedBundles.includes('demo-plugin-a'))
  }
  // 绝不触碰主端非空插件目录
  assert.equal(fs.existsSync(path.join(desktop, 'node_modules', 'demo-plugin-a', 'lib', 'index.js')), true)

  // ③ 大厅显式重新勾选（明确改写 space.plugins）才重新启用
  registry.update(space.id, { plugins: [] })
  regenerate(space.id)
  assert.equal(bundlesOf(pkg).includes('demo-plugin-a'), false)
  registry.update(space.id, { plugins: ['demo-plugin-a'] })
  regenerate(space.id)
  assert.ok(bundlesOf(pkg).includes('demo-plugin-a'), '大厅重新勾选应恢复')
  assert.equal(json(pkg).dependencies['demo-plugin-a'], '1.0.0')
  assert.ok(fs.existsSync(linkPath))
})

test('插件：官方只删除登记时摘除已核实的托管联接，安全启动不丢失依据，隔离副本仍在',t=>{
  const {createWith,regenerate,desktop,project}=setup(t)
  const name='demo-plugin-a',source=path.join(desktop,'node_modules',name)
  for (const isolationMode of ['normal','isolated']) {
    const {space,pkg,profile}=createWith({name:`Leftover ${isolationMode}`,primaryDir:project,creationMode:'custom',isolationMode,plugins:[name]})
    const link=path.join(profile,'node_modules',name),copy=path.join(profile,'isolated-plugins',name)
    assert.equal(fs.lstatSync(link).isSymbolicLink(),true)
    const before=read(path.join(source,'lib','index.js'))
    regenerate(space.id,{safeMode:true});regenerate(space.id)
    const doc=json(pkg)
    doc.dsh.profile.bundles=doc.dsh.profile.bundles.filter(key=>key!==name)
    delete doc.dependencies[name];put(pkg,doc)
    for (const safeMode of [false,true,false]) {
      regenerate(space.id,{safeMode})
      assert.equal(fs.lstatSync(link,{throwIfNoEntry:false}),undefined)
      assert.equal(Object.hasOwn(json(pkg).dependencies,name),false)
      assert.equal(bundlesOf(pkg).includes(name),false)
      assert.equal(read(path.join(source,'lib','index.js')),before)
      if (isolationMode==='isolated') assert.equal(read(path.join(copy,'lib','index.js')),before)
    }
  }
})

test('插件：撤下仅清本次生成器创建的联接，不接管或递归删除同名目录与外来联接',t=>{
  const {root,createWith,regenerate,project,registry,desktop}=setup(t)
  const name='demo-plugin-a',source=path.join(desktop,'node_modules',name)
  for (const kind of ['owned','foreign','directory','unproven']) {
    const {space,profile,manifest}=createWith({name:`Ownership ${kind}`,primaryDir:project,creationMode:'custom',plugins:[name]})
    const link=path.join(profile,'node_modules',name),external=path.join(root,'other',kind)
    const retained=path.join(profile,'isolated-plugins',name,'keep.txt')
    put(retained,'local installation')
    if (kind==='unproven') {
      const doc=json(manifest);delete doc.managedPluginLinks;put(manifest,doc)
    } else if (kind!=='owned') {
      fs.unlinkSync(link)
      if (kind==='directory') put(path.join(link,'keep.txt'),'local')
      else {put(path.join(external,'keep.txt'),'foreign');fs.symlinkSync(external,link,'junction')}
    }
    registry.update(space.id,{plugins:[]})
    regenerate(space.id,{removePlugins:[name]})
    assert.equal(read(retained),'local installation')
    assert.match(read(path.join(source,'lib','index.js')),/non-empty/)
    if (kind==='owned') assert.equal(fs.lstatSync(link,{throwIfNoEntry:false}),undefined)
    else if (kind==='directory') assert.equal(read(path.join(link,'keep.txt')),'local')
    else {
      assert.equal(fs.lstatSync(link).isSymbolicLink(),true)
      assert.equal(path.relative(fs.realpathSync.native(link),kind==='foreign'?external:source),'')
      if (kind==='foreign') assert.equal(read(path.join(external,'keep.txt')),'foreign')
    }
  }
})

test('插件：来源已搬走时按原联接身份清理断链，不复建或触碰搬走后的目录',t=>{
  const {root,createWith,regenerate,desktop,project,registry}=setup(t)
  const name='demo-plugin-a',source=path.join(desktop,'node_modules',name)
  const {space,profile}=createWith({name:'Dangling',primaryDir:project,creationMode:'custom',plugins:[name]})
  const link=path.join(profile,'node_modules',name),moved=path.join(root,'moved-plugin')
  fs.renameSync(source,moved)
  assert.equal(fs.existsSync(link),false);assert.equal(fs.lstatSync(link).isSymbolicLink(),true)
  registry.update(space.id,{plugins:[]});regenerate(space.id)
  assert.equal(fs.lstatSync(link,{throwIfNoEntry:false}),undefined)
  assert.match(read(path.join(moved,'lib','index.js')),/non-empty/)
})

test('插件：官方移除/禁用默认官方 bundle 与空间独占插件后，重启不复活', t => {
  const { createWith, regenerate, project, mainHome } = setup(t)
  const created = createWith({ name: 'Bundle Drift', primaryDir: project, creationMode: 'custom', plugins: [] })
  const { space, pkg, profile } = created
  const before = json(pkg)
  // 默认放开的官方 bundle（真实安装锚点下存在）
  const defaults = before.dsh.profile.bundles.filter(n => n === '@deepseek-ai/dsh-experimental-plugin-market-bundle' || n === '@deepseek-ai/dsh-client-ui-connectors')
  assert.ok(defaults.length > 0, 'fixture 应至少带一个默认官方 bundle')
  for (const name of defaults) {
    officialDisableBundle(pkg, name)
    const g1 = regenerate(space.id)
    assert.equal(bundlesOf(pkg).includes(name), false)
    assert.ok(g1.manifest.disabledDefaultBundles.includes(name), `首次重启应记住 ${name} 被禁用`)
    const g2 = regenerate(space.id)
    assert.equal(bundlesOf(pkg).includes(name), false, `${name} 不得在第二次重启复活`)
    assert.ok(g2.manifest.disabledDefaultBundles.includes(name))
  }

  // 空间官方入口安装的独占第三方插件（不在 space.plugins 白名单）
  const pkgData = json(pkg)
  pkgData.dependencies['space-only-plugin'] = '2.0.0'
  pkgData.dsh.profile.bundles.push('space-only-plugin')
  put(pkg, pkgData)
  const exclusiveDir = path.join(profile, 'node_modules', 'space-only-plugin')
  put(path.join(exclusiveDir, 'package.json'), { name: 'space-only-plugin', version: '2.0.0' })
  put(path.join(exclusiveDir, 'lib', 'index.js'), 'export const x = 1\n')
  let gen = regenerate(space.id)
  assert.ok(bundlesOf(pkg).includes('space-only-plugin'), '官方装在空间的独占插件应保留')
  assert.ok(json(pkg).dependencies['space-only-plugin'])
  // 官方禁用独占插件
  officialDisableBundle(pkg, 'space-only-plugin')
  gen = regenerate(space.id)
  assert.equal(bundlesOf(pkg).includes('space-only-plugin'), false)
  assert.equal(json(pkg).dependencies['space-only-plugin'], '2.0.0')
  assert.deepEqual(gen.manifest.exclusivePlugins.find(x => x.name === 'space-only-plugin'), { name: 'space-only-plugin', spec: '2.0.0', enabled: false })
  gen = regenerate(space.id)
  assert.equal(bundlesOf(pkg).includes('space-only-plugin'), false)
  // 官方彻底移除独占插件
  officialRemoveBundle(pkg, profile, 'space-only-plugin')
  gen = regenerate(space.id)
  assert.equal(bundlesOf(pkg).includes('space-only-plugin'), false)
  assert.equal(Object.hasOwn(json(pkg).dependencies, 'space-only-plugin'), false)
  assert.equal(gen.manifest.exclusivePlugins.some(x => x.name === 'space-only-plugin'), false)
  assert.equal(fs.existsSync(exclusiveDir), false)
})

const mcpGroups = ['builtin:core', 'mcp:alpha', 'mcp:beta']

test('MCP：官方连接器开关（插件级 override）重启后保留本地选择', t => {
  const { createWith, regenerate, project } = setup(t)
  const created = createWith({ name: 'Mcp Switch', primaryDir: project, creationMode: 'custom', allowedGroups: mcpGroups })
  const { space, patch } = created
  assert.deepEqual(mcpInsertRows(patch, 'alpha')[0].disabled, true, '主端已启用的 MCP 默认镜像为关闭走共享池')
  assert.equal(mcpInsertRows(patch, 'beta')[0].disabled, undefined, '主端已禁用的 MCP 默认在空间直连开启')

  // 官方连接器拨开 alpha：plugin-manager.writePluginEnabled 在文件末尾追加 { id, disabled: false }
  officialWritePluginEnabled(patch, 'mcp-server-alpha', true)
  let gen = regenerate(space.id)
  assert.equal(mcpInsertRows(patch, 'alpha').length, 1)
  assert.equal(mcpInsertRows(patch, 'alpha')[0].disabled, true, '生成器不改写官方开关，只保留 override')
  assert.equal(read(patch).includes('id: mcp-server-alpha'), true)
  assert.equal((read(patch).match(/disabled: false/g) || []).length, 1)
  gen = regenerate(space.id)
  assert.equal((read(patch).match(/disabled: false/g) || []).length, 1, '重启不得重复追加或删除官方 override')

  // 官方关闭 beta（原本直连开启）
  officialWritePluginEnabled(patch, 'mcp-server-beta', false)
  regenerate(space.id)
  regenerate(space.id)
  const betaOverrides = parseDocument(read(patch), { customTags: [jsTag] }).contents.items
    .filter(i => i?.get?.('id') === 'mcp-server-beta').map(i => i.toJSON())
  assert.deepEqual(betaOverrides, [{ id: 'mcp-server-beta', disabled: true }])
  assert.equal(mcpInsertRows(patch, 'beta').length, 1)
})

test('MCP：官方连接器移除托管行后重启不复活；显式改白名单才重新加入', t => {
  const { registry, createWith, regenerate, project, mainPatch } = setup(t)
  const created = createWith({ name: 'Mcp Drift', primaryDir: project, creationMode: 'custom', allowedGroups: mcpGroups })
  const { space, patch } = created
  // 官方 ConfigEditor.remove(entry)：删除 insert 行与全部 override
  officialRemoveRow(patch, 'mcp-server-alpha')
  for (let round = 0; round < 2; round++) {
    const gen = regenerate(space.id)
    assert.equal(mcpInsertRows(patch, 'alpha').length, 0, '官方移除的托管 MCP 不得在重启时补回')
    assert.equal(read(patch).includes('alpha-main.js'), false)
    assert.equal(gen.manifest.managedWhitelistMcpServers.includes('alpha'), false)
  }
  // beta 未动，仍在
  assert.equal(mcpInsertRows(patch, 'beta').length, 1)
  // 安全模式往返也不得丢掉移除记录或回填
  regenerate(space.id, { safeMode: true })
  assert.equal(mcpInsertRows(patch, 'alpha').length, 0)
  const afterSafe = regenerate(space.id)
  assert.equal(mcpInsertRows(patch, 'alpha').length, 0, '安全模式往返后官方移除记录仍有效')
  assert.equal(afterSafe.manifest.managedWhitelistMcpServers.includes('alpha'), false)
  // 官方移除后主端改了该 MCP 配置也不复活
  fs.writeFileSync(mainPatch, read(mainPatch).replace('alpha-main.js', 'alpha-main-v2.js'))
  regenerate(space.id)
  assert.equal(mcpInsertRows(patch, 'alpha').length, 0)

  // 大厅显式把 alpha 从白名单取消再加回 → 视为重新选择，允许新增
  registry.update(space.id, { allowedGroups: ['builtin:core', 'mcp:beta'] })
  let gen = regenerate(space.id)
  assert.equal(gen.manifest.managedWhitelistMcpServers.includes('alpha'), false)
  registry.update(space.id, { allowedGroups: mcpGroups })
  gen = regenerate(space.id)
  assert.equal(mcpInsertRows(patch, 'alpha').length, 1, '大厅重新勾选白名单应重新加入')
  assert.ok(gen.manifest.managedWhitelistMcpServers.includes('alpha'))

  // 官方在空间里手动重新添加同名连接器：生成器识别为已存在，不重复插入；再次移除仍不回填
  officialRemoveRow(patch, 'mcp-server-alpha')
  officialInsertRow(patch, {
    id: 'mcp-server-alpha',
    name: '@deepseek-ai/dsh-mcp-manager/server',
    config: { serverName: 'alpha', transport: 'stdio', command: 'node', args: ['alpha-local.js'] },
  })
  regenerate(space.id)
  const rows = mcpInsertRows(patch, 'alpha')
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].config.args, ['alpha-local.js'], '空间本地新增的同名直连应被保留')
  officialRemoveRow(patch, 'mcp-server-alpha')
  regenerate(space.id)
  assert.equal(mcpInsertRows(patch, 'alpha').length, 0)
})

test('MCP：隔离模式下官方移除/关闭直连 MCP 重启后保留本地选择', t => {
  const { createWith, regenerate, project } = setup(t)
  const created = createWith({
    name: 'Mcp Isolated Drift', primaryDir: project, creationMode: 'custom', allowedGroups: mcpGroups,
    isolationMode: 'isolated', isolationOptions: { initialCredentialsSnapshot: false, physicalCopyAssets: false },
  })
  const { space, patch } = created
  assert.equal(mcpInsertRows(patch, 'alpha')[0].disabled, undefined)
  assert.equal(mcpInsertRows(patch, 'beta')[0].disabled, undefined)
  // 官方关闭 alpha（直连行默认开启 → 追加 disabled: true override）
  officialWritePluginEnabled(patch, 'mcp-server-alpha', false)
  regenerate(space.id)
  regenerate(space.id)
  assert.equal(mcpInsertRows(patch, 'alpha').length, 1, '关闭不是移除，行仍在')
  assert.equal(read(patch).includes('alpha-main.js'), true)
  // 官方移除 beta
  officialRemoveRow(patch, 'mcp-server-beta')
  for (let round = 0; round < 2; round++) {
    regenerate(space.id)
    assert.equal(mcpInsertRows(patch, 'beta').length, 0, '隔离模式也不得回填官方移除的 MCP')
  }
  assert.equal(mcpInsertRows(patch, 'alpha').length, 1)
})

const LLM_ENTRY_NAME = '@deepseek-ai/dsh-llm-pi-ai'
const DEFAULT_MODEL_ENTRY_NAME = '@deepseek-ai/dsh-agent-default-model'

test('模型：官方设置里修改 Provider/默认模型（直接改写托管行）重启后保留', t => {
  const { registry, createWith, regenerate, project } = setup(t)
  const created = createWith({
    name: 'Model Inplace', primaryDir: project, creationMode: 'custom',
    models: {
      allowed: ['provhome/m1', 'provhome/m2'],
      defaultModel: 'provhome/m1',
      customProviders: [{
        id: 'provhome', displayName: 'Prov Home', api: 'openai-completions', baseURL: 'https://provhome.invalid/v1', apiKeyEnv: 'HOME_FIXTURE_KEY',
        models: [{ id: 'm1', name: 'M One' }, { id: 'm2', name: 'M Two' }],
      }],
    },
  })
  const { space, patch } = created
  // 官方 ConfigEditor.edit：唯一匹配行在托管块内 → 原地改写
  officialEditConfig(patch, 'llm-pi-ai', LLM_ENTRY_NAME, base => {
    const p = base.providers.provhome
    p.displayName = 'Prov Home Official Edited'
    p.baseURL = 'http://127.0.0.1:4999/v1'
    p.models[0].name = 'M One Edited'
    p.models.push({ id: 'm3', name: 'M Three' })
    base.providers.locprov = { displayName: 'Loc Prov', api: 'openai-completions', baseURL: 'https://locprov.invalid/v1', models: [{ id: 'lm1', name: 'LM One' }] }
    return base
  })
  officialEditConfig(patch, 'agent-default-model', DEFAULT_MODEL_ENTRY_NAME, base => ({ ...base, provider: 'provhome', model: 'm2', reasoningEffort: 'high' }))

  let gen = regenerate(space.id)
  let reg = registry.get(space.id)
  let providers = readSpacePiAiProviders(created.home, created.installAnchor).providers
  assert.equal(providers.provhome.baseURL, 'http://127.0.0.1:4999/v1', '官方改的 baseURL 应保留')
  assert.equal(providers.provhome.displayName, 'Prov Home Official Edited')
  assert.equal(providers.provhome.models.find(m => m.id === 'm1').name, 'M One Edited')
  assert.equal(providers.provhome.models.some(m => m.id === 'm3'), true, '官方新增模型应保留')
  assert.ok(reg.models.allowed.includes('provhome/m3'), '新模型应进入启用中的白名单')
  assert.ok(providers.locprov, '官方新建 Provider 应保留')
  assert.ok(reg.models.customProviders.some(p => p.id === 'locprov'))
  assert.equal(reg.models.defaultModel, 'provhome/m2', '官方改的默认模型应保留')
  assert.equal(reg.models.defaultParams.reasoningEffort, 'high', '官方改的思考强度应保留')

  gen = regenerate(space.id)
  reg = registry.get(space.id)
  providers = readSpacePiAiProviders(created.home, created.installAnchor).providers
  assert.equal(providers.provhome.baseURL, 'http://127.0.0.1:4999/v1')
  assert.equal(reg.models.defaultModel, 'provhome/m2')
  const text = read(patch)
  assert.ok(text.includes("provider: 'provhome'"))
  assert.ok(text.includes("model: 'm2'"))
  assert.ok(text.includes("reasoningEffort: 'high'"))
  assert.equal(gen.manifest.creationMode, 'custom')
})

test('模型：官方首次新增 Provider、编辑、再删除，重启后不被旧副本复活；大厅显式修改仍生效', t => {
  const { registry, createWith, regenerate, project } = setup(t)
  const created = createWith({
    name: 'Model Add Delete', primaryDir: project, creationMode: 'custom',
    models: { allowed: [], defaultModel: null },
  })
  const { space, patch } = created
  assert.equal(read(patch).includes('llm-pi-ai'), false, '空白空间创建时不含主端 Provider')
  // ① 官方设置里首次新建 provider（无匹配行 → 追加整条 override）
  officialAppendRow(patch, {
    id: 'llm-pi-ai', name: LLM_ENTRY_NAME,
    config: { providers: { localx: { displayName: 'Local X', api: 'openai-completions', baseURL: 'https://localx.invalid/v1', models: [{ id: 'lx1', name: 'LX One' }] } } },
  })
  let gen = regenerate(space.id)
  let reg = registry.get(space.id)
  assert.deepEqual(reg.models.customProviders.map(p => p.id), ['localx'])
  assert.equal(readSpacePiAiProviders(created.home, created.installAnchor).providers.localx.baseURL, 'https://localx.invalid/v1')
  // ② 官方再编辑（最后一条 llm-pi-ai 行）
  officialEditConfig(patch, 'llm-pi-ai', LLM_ENTRY_NAME, base => {
    base.providers.localx.baseURL = 'https://localx.invalid/v2'
    base.providers.localx.models[0].name = 'LX One v2'
    return base
  })
  regenerate(space.id)
  reg = registry.get(space.id)
  assert.equal(readSpacePiAiProviders(created.home, created.installAnchor).providers.localx.baseURL, 'https://localx.invalid/v2')
  assert.equal(reg.models.customProviders[0].baseURL, 'https://localx.invalid/v2')
  assert.equal(reg.models.customProviders[0].models[0].name, 'LX One v2')
  // ③ 官方设置里删除这个 provider（编辑最后一条 override，providers 变空）
  officialEditConfig(patch, 'llm-pi-ai', LLM_ENTRY_NAME, base => ({ ...base, providers: {} }))
  gen = regenerate(space.id)
  reg = registry.get(space.id)
  assert.deepEqual(reg.models.customProviders ?? [], [], '官方删除的 Provider 不得被旧副本复活')
  assert.equal(readSpacePiAiProviders(created.home, created.installAnchor).providers.localx, undefined)
  assert.equal(read(patch).includes('localx'), false, '重启后配置里不应再有被删 Provider')
  regenerate(space.id)
  assert.equal((registry.get(space.id).models.customProviders || []).some(p => p.id === 'localx'), false)

  // ④ 大厅显式新增/修改/删除（显式改注册表 + 生成）不被官方旧行覆盖，也不在下次重启复活
  const models = {
    allowed: ['hallprov/h1'],
    defaultModel: 'hallprov/h1',
    customProviders: [{ id: 'hallprov', displayName: 'Hall Prov', api: 'openai-completions', baseURL: 'https://hallprov.invalid/v1', models: [{ id: 'h1', name: 'H One' }] }],
  }
  registry.update(space.id, { models })
  regenerate(space.id, { preserveCustomProviders: ['hallprov'] })
  assert.equal(readSpacePiAiProviders(created.home, created.installAnchor).providers.hallprov.baseURL, 'https://hallprov.invalid/v1')
  models.customProviders[0].baseURL = 'https://hallprov.invalid/v2'
  models.customProviders[0].displayName = 'Hall Prov v2'
  registry.update(space.id, { models: { ...models, customProviders: [{ ...models.customProviders[0] }] } })
  regenerate(space.id, { preserveCustomProviders: ['hallprov'] })
  assert.equal(readSpacePiAiProviders(created.home, created.installAnchor).providers.hallprov.baseURL, 'https://hallprov.invalid/v2')
  regenerate(space.id)
  assert.equal(readSpacePiAiProviders(created.home, created.installAnchor).providers.hallprov.baseURL, 'https://hallprov.invalid/v2', '重启后仍是大厅最新值')
  // 大厅明确删除
  registry.update(space.id, { models: { allowed: [], defaultModel: null, customProviders: [] } })
  regenerate(space.id, { removeCustomProviders: ['hallprov'] })
  assert.equal(readSpacePiAiProviders(created.home, created.installAnchor).providers.hallprov, undefined, '大厅删除 Provider 应立即消失')
  regenerate(space.id)
  assert.equal(readSpacePiAiProviders(created.home, created.installAnchor).providers.hallprov, undefined, '大厅删除后重启不复活')
  assert.equal((registry.get(space.id).models.customProviders || []).some(p => p.id === 'hallprov'), false)
})

test('模型：大厅显式改默认模型/取消勾选模型后重启按大厅最新值，不被官方旧行回写', t => {
  const { registry, createWith, regenerate, project } = setup(t)
  const created = createWith({
    name: 'Hall Precedence', primaryDir: project, creationMode: 'custom',
    models: {
      allowed: ['provhome/m1', 'provhome/m2'],
      defaultModel: 'provhome/m1',
      customProviders: [{
        id: 'provhome', displayName: 'Prov Home', api: 'openai-completions', baseURL: 'https://provhome.invalid/v1',
        models: [{ id: 'm1', name: 'M One' }, { id: 'm2', name: 'M Two' }],
      }],
    },
  })
  const { space, patch } = created
  const before = registry.get(space.id).models
  // 大厅只改默认模型（官方文件里仍是上一轮生成的 m1，不应被当作官方本地修改）
  registry.update(space.id, { models: { ...before, defaultModel: 'provhome/m2', defaultParams: { reasoningEffort: 'low' } } })
  regenerate(space.id)
  let reg = registry.get(space.id)
  assert.equal(reg.models.defaultModel, 'provhome/m2')
  assert.ok(read(patch).includes("model: 'm2'"))
  // 大厅取消勾选 m2 并改回默认 m1
  registry.update(space.id, { models: { ...reg.models, allowed: ['provhome/m1'], defaultModel: 'provhome/m1', defaultParams: {} } })
  regenerate(space.id)
  reg = registry.get(space.id)
  assert.deepEqual(reg.models.allowed, ['provhome/m1'], '大厅取消勾选应生效')
  assert.equal(reg.models.defaultModel, 'provhome/m1')
  assert.equal(read(patch).includes("model: 'm1'"), true)
  // 再重启两次不会被旧文件里的 m2 或 allowed 覆盖
  regenerate(space.id)
  regenerate(space.id)
  reg = registry.get(space.id)
  assert.deepEqual(reg.models.allowed, ['provhome/m1'])
  assert.equal(reg.models.defaultModel, 'provhome/m1')
})

test('模型：官方首次选择默认模型（原无托管行）重启保留；大厅再改/清除不被旧官方行回写', t => {
  const { registry, createWith, regenerate, project } = setup(t)
  const created = createWith({
    name: 'Default First', primaryDir: project, creationMode: 'custom',
    models: {
      allowed: [], defaultModel: null,
      customProviders: [{
        id: 'provhome', displayName: 'Prov Home', api: 'openai-completions', baseURL: 'https://provhome.invalid/v1', models: [{ id: 'm1', name: 'M One' }, { id: 'm2', name: 'M Two' }],
      }],
    },
  })
  const { space, patch } = created
  assert.equal(read(patch).includes('agent-default-model'), false, '未设默认模型时创建不含该行')
  // 官方模型选择器：没有可改写的 override 行 → 文件末尾追加 {id,name,config}
  officialAppendRow(patch, { id: 'agent-default-model', name: DEFAULT_MODEL_ENTRY_NAME, config: { provider: 'provhome', model: 'm2', reasoningEffort: 'high' } })
  let gen = regenerate(space.id)
  let reg = registry.get(space.id)
  assert.equal(reg.models.defaultModel, 'provhome/m2', '官方首次选择的默认模型应并入本实例')
  assert.equal(reg.models.defaultParams.reasoningEffort, 'high')
  assert.ok(read(patch).includes("model: 'm2'"))
  assert.ok(read(patch).includes("reasoningEffort: 'high'"))
  regenerate(space.id)
  assert.equal(registry.get(space.id).models.defaultModel, 'provhome/m2', '再次重启仍保留')
  // 大厅显式改默认模型与思考强度：旧的官方外置行必须同步刷新，不能压过大厅新值
  const cur = registry.get(space.id).models
  registry.update(space.id, { models: { ...cur, defaultModel: 'provhome/m1', defaultParams: { reasoningEffort: 'low' } } })
  regenerate(space.id)
  assert.ok(read(patch).includes("model: 'm1'"))
  assert.ok(read(patch).includes("reasoningEffort: 'low'"))
  assert.equal(read(patch).includes("model: 'm2'"), false, '陈旧官方行不得残留旧默认模型')
  regenerate(space.id)
  assert.equal(registry.get(space.id).models.defaultModel, 'provhome/m1')
  // 大厅显式清除默认模型：官方外置行也要清掉，不能残留旧值
  const cur2 = registry.get(space.id).models
  registry.update(space.id, { models: { ...cur2, defaultModel: null, defaultParams: {} } })
  regenerate(space.id)
  assert.equal(read(patch).includes('agent-default-model'), false, '大厅清除默认模型后旧官方行不得残留')
  regenerate(space.id)
  assert.equal(registry.get(space.id).models.defaultModel ?? null, null)
  assert.equal(read(patch).includes('agent-default-model'), false)
})

test('模型：官方把 llm-pi-ai 整行改回默认（无 config 行）按删除全部本地 Provider 处理，不复活', t => {
  const { registry, createWith, regenerate, project } = setup(t)
  const created = createWith({
    name: 'Model Row Gone', primaryDir: project, creationMode: 'custom',
    models: {
      allowed: [], defaultModel: null,
      customProviders: [{ id: 'provhome', displayName: 'Prov Home', api: 'openai-completions', baseURL: 'https://provhome.invalid/v1', models: [{ id: 'm1', name: 'M One' }] }],
    },
  })
  const { space, patch } = created
  assert.ok(read(patch).includes('provhome'))
  // 模拟官方 ConfigEditor 在恢复到继承默认值时把匹配行的 config 全部删除（整行不再覆盖）
  const doc = parseDocument(read(patch), { customTags: [jsTag] })
  doc.contents.items = doc.contents.items.filter(item => item?.get?.('id') !== 'llm-pi-ai')
  fs.writeFileSync(patch, String(doc))
  assert.equal(read(patch).includes('provhome'), false)
  let gen = regenerate(space.id)
  assert.deepEqual(registry.get(space.id).models.customProviders ?? [], [])
  assert.equal(readSpacePiAiProviders(created.home, created.installAnchor).providers.provhome, undefined)
  assert.equal(read(patch).includes('provhome'), false, '官方清空后重启不得把旧 Provider 写回')
  regenerate(space.id)
  assert.equal(readSpacePiAiProviders(created.home, created.installAnchor).providers.provhome, undefined)
  assert.equal((registry.get(space.id).models.customProviders || []).length, 0)
})

test('quick：重启时不自动继承任何主端 provider 或凭据（含主端后续新增与隔离 quick）', t => {
  const { createWith, regenerate, mainPatch, desktop, mainHome, project, installAnchor, registry } = setup(t)
  const created = createWith({
    name: 'Quick Drift', primaryDir: project, extraDirs: [], creationMode: 'quick',
    plugins: ['demo-plugin-a'], models: { allowed: ['mainprov/main-model'], defaultModel: 'mainprov/main-model' },
  })
  const { space, patch, pkg, manifest, home } = created
  const check = label => {
    const text = read(patch)
    assert.equal(text.includes('mainprov'), false, `${label}: 不得出现主端 provider`)
    assert.equal(text.includes('MAIN_FIXTURE_KEY'), false, `${label}: 不得出现主端 apiKeyEnv`)
    assert.equal(text.includes('lateprov'), false, `${label}: 不得出现主端后加的 provider`)
    assert.equal(text.includes('main-model'), false, `${label}: 不得出现主端模型`)
    assert.equal(text.includes("mainPath: ''"), true, `${label}: 凭据 mainPath 必须为空`)
    assert.ok(text.includes('isolatedLocalOnly: true'), `${label}: quick 必须只读本地凭据`)
    assert.ok(text.includes('watch: false'), `${label}: quick 不监听主端凭据`)
    const m = json(manifest)
    assert.equal(m.mainCredentialFallback, false, `${label}: manifest 不声明主端凭据回退`)
    assert.equal(m.creationMode, 'quick')
    assert.equal(fs.existsSync(path.join(home, '.credentials.local.yaml')), false, `${label}: 不自动拍主端凭据快照`)
    assert.equal(fs.existsSync(path.join(home, '.credentials.yaml')), false, `${label}: 不复制主端凭据文件`)
    assert.equal(bundlesOf(pkg).includes('demo-plugin-a'), false, `${label}: 不带主端第三方插件`)
    assert.equal(Object.hasOwn(json(pkg).dependencies, 'demo-plugin-a'), false)
  }
  check('创建后')
  // 主端后续：改 provider 地址、新增 provider、改凭据内容并新增 key
  fs.writeFileSync(mainPatch, read(mainPatch)
    .replace('https://main.invalid/v1', 'https://main-changed.invalid/v9')
    .replace('          - id: main-model\n            name: Main Model\n', '          - id: main-model\n            name: Main Model\n      lateprov:\n        displayName: Late Provider\n        api: openai-completions\n        apiKeyEnv: LATE_FIXTURE_KEY\n        baseURL: https://late.invalid/v1\n        models:\n          - id: late-model\n            name: Late Model\n')
  )
  fs.appendFileSync(path.join(mainHome, '.credentials.yaml'), '  LATE_FIXTURE_KEY: late-main-secret-fixture\n')
  // 主端还可以在 desktop profile 里加包等，quick 一律不跟随
  for (let i = 0; i < 3; i++) {
    const gen = regenerate(space.id)
    assert.equal(gen.manifest.creationMode, 'quick')
    check(`第 ${i + 1} 次重启`)
  }
  // 主端配置根本不存在/不可读时也能重启，仍不继承
  const savedMainPatch = read(mainPatch)
  safeRemoveDir(desktop)
  const gen = regenerate(space.id)
  assert.equal(gen.manifest.creationMode, 'quick')
  check('主端档案缺失时重启')
  assert.equal(fs.existsSync(mainPatch), false)
  // 隔离 quick 同样不拍主端凭据快照、不继承 provider
  const iso = createWith({
    name: 'Quick Isolated', primaryDir: project, creationMode: 'quick',
    isolationMode: 'isolated', isolationOptions: { initialCredentialsSnapshot: true, credentialsPolicy: 'isolated-snapshot' },
  })
  const isoText = read(iso.patch)
  assert.equal(isoText.includes('mainprov'), false)
  assert.equal(isoText.includes('MAIN_FIXTURE_KEY'), false)
  assert.ok(isoText.includes('isolatedLocalOnly: true'))
  assert.equal(fs.existsSync(path.join(iso.home, '.credentials.local.yaml')), false)
  for (let i = 0; i < 2; i++) regenerate(iso.space.id)
  assert.equal(read(iso.patch).includes('mainprov'), false)
  assert.equal(json(iso.manifest).mainCredentialFallback, false)
  assert.equal(fs.existsSync(path.join(iso.home, '.credentials.local.yaml')), false)
})


