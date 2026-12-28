import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { syncResourceConfig, listSyncBackups } from '../lib/center-sync.js'
import {installFixture,AXIS as HUB} from './companion-fixture.mjs'

const DEMO = '@example/hello'
const ROUTER = 'dsh-int-model-router'
const PALETTE = 'dsh-prompt-palette'
const GATE = 'dsh-int-tool-visibility-gate'
const PICKER = 'dsh-int-model-search'
const SECRET = ['sk', 'SYNTHSECRET1234567890'].join('-')
const tpl = (id, name) => ({ id, name, allowedSubagents: null, taskRoutes: [], allowSelfSubagent: true })

function put(root, rel, content) {
  const file = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`)
  return file
}
function readText(root, rel) { return fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8') }
function readJson(root, rel) { return JSON.parse(readText(root, rel)) }
function rowsOf(f, id) { return parseYaml(readText(f.mainHome, `workspaces/${id}/profiles/web/cordis.patch.yml`)) || [] }
function rowOf(f, id, rowId) { return rowsOf(f, id).find((r) => r && r.id === rowId) }
function snapshot(root) {
  const out = {}
  const walk = (dir, prefix) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name)
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name
      if (ent.isDirectory()) walk(abs, rel)
      else if (ent.isFile()) out[rel] = fs.readFileSync(abs).toString('base64')
    }
  }
  walk(root, '')
  return out
}

// 文件型最小注册表夹具（与 WorkspaceRegistry 的 load/save/get/create/update 对外形状一致；不依赖真实档案）。
function makeRegistry(mainHome) {
  const file = path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'registry.json')
  const write = (doc) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`) }
  const writeSpace = (rec) => {
    const dir = path.join(mainHome, 'workspaces', rec.id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'workspace.json'), `${JSON.stringify(rec, null, 2)}\n`)
  }
  const load = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { version: 1, spaces: {}, order: [], templates: {} }
  return {
    load,
    save: (doc) => write(doc),
    get(id) { return load().spaces[id] || null },
    create(input) {
      const doc = load()
      const now = new Date().toISOString()
      const rec = {
        id: input.id, name: input.name || input.id, primaryDir: input.primaryDir, extraDirs: [],
        plugins: Array.isArray(input.plugins) ? input.plugins.slice() : [],
        context: { spacePrompt: '', mandatoryBlocks: [], sourceOverrides: {} }, guideSkillExtra: '',
        updatedAt: now, createdAt: now,
      }
      doc.spaces[rec.id] = rec
      doc.order.unshift(rec.id)
      write(doc)
      writeSpace(rec)
      return rec
    },
    update(id, patch) {
      const doc = load()
      const prev = doc.spaces[id] || {}
      const next = { ...prev, ...patch, id, updatedAt: new Date().toISOString() }
      if (patch.context && typeof patch.context === 'object') next.context = { ...prev.context, ...patch.context }
      doc.spaces[id] = next
      write(doc)
      writeSpace(next)
      return next
    },
  }
}

function makeFixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'sync-170-'))
  t.after(() => safeRemoveDir(root))
  const mainHome = path.join(root, 'main')
  fs.mkdirSync(mainHome, { recursive: true })
  for (const name of ['a', 'b', 'c']) fs.mkdirSync(path.join(root, `work-${name}`))
  const registry = makeRegistry(mainHome)
  const A = 'ws-aaaa', B = 'ws-bbbb', C = 'ws-cccc'
  registry.create({ id: A, name: '空间 A', primaryDir: path.join(root, 'work-a'), plugins: [DEMO, ROUTER, PALETTE, GATE, PICKER] })
  registry.create({ id: B, name: '空间 B', primaryDir: path.join(root, 'work-b'), plugins: [DEMO] })
  registry.create({ id: C, name: '空间 C', primaryDir: path.join(root, 'work-c'), plugins: [DEMO] })
  registry.update(A, {
    context: {
      spacePrompt: 'Prompt A',
      mandatoryBlocks: [{ id: 'b1', title: 'T1', text: 'block A' }],
      sourceOverrides: { 'ledger:active': { disabled: true, overrideText: 'A only' } },
    },
    guideSkillExtra: 'Extra A',
  })
  registry.update(B, {
    context: {
      spacePrompt: 'Prompt B',
      mandatoryBlocks: [{ id: 'b1', title: 'T1', text: 'old B' }],
      sourceOverrides: { 'ledger:active': { disabled: false, overrideText: 'B local' } },
    },
    guideSkillExtra: 'Extra B',
  })
  registry.update(C, {
    context: { spacePrompt: 'Prompt C', mandatoryBlocks: [], sourceOverrides: {} },
    guideSkillExtra: 'Extra C',
  })

  // 主界面（来源）
  put(mainHome, 'profiles/desktop/package.json', { dsh: { profile: { bundles: [DEMO, ROUTER, PALETTE, GATE, PICKER] } } })
  put(mainHome, 'profiles/desktop/cordis.patch.yml', [
    '- id: locale',
    '  config:',
    '    language: zh',
    '- id: ui-theme',
    '  config:',
    '    mode: dark',
    '- id: permission',
    '  config:',
    '    defaultPreset: danger-full-access',
    '- id: demo-cfg',
    '  name: "@example/hello"',
    '  config:',
    '    color: blue',
    '    port: 19001',
    '    spaceId: ws-main',
    '    nested:',
    '      level: 1',
    '      fromMain: yes-main',
    '- id: demo-secret',
    '  name: "@example/secret"',
    '  config:',
    `    apiKey: "${SECRET}"`,
    '',
  ].join('\n'))
  put(mainHome, `plugin-data/${DEMO}/settings.json`, { theme: 'mainBlue', port: 19001, spaceId: 'ws-main' })
  put(mainHome, `plugin-data/@example/secret/config.json`, { apiKey: SECRET })
  put(mainHome, `plugin-data/${ROUTER}/routes.json`, { version: 1, templates: { tmain: tpl('tmain', 'MainTpl') }, sessions: { secretSession: { s: 1 } }, defaultTemplateId: 'tmain' })
  put(mainHome, `plugin-data/${PALETTE}/prompts.json`, { version: 1, nextId: 2, items: [{ n: 1, text: 'MAIN_PROMPT_TEXT' }] })
  put(mainHome, `plugin-data/${GATE}/templates.json`, { templates: { gmain: { name: 'GateMain', groups: ['ungrouped'] } }, defaultId: 'gmain' })
  put(mainHome, `plugin-data/${PICKER}/favorites.json`, { items: [{ p: 'prov', m: 'main-model' }] })
  put(mainHome, '.agent-presets/p-main.md', 'PRESET_MAIN')

  // 空间 A（第二个方向的空间来源）
  put(mainHome, `workspaces/${A}/profiles/web/cordis.patch.yml`, [
    '- id: locale',
    '  config:',
    '    language: en',
    '- id: permission',
    '  config:',
    '    defaultPreset: workspace-write',
    '- id: demo-cfg',
    '  name: "@example/hello"',
    '  config:',
    '    color: green',
    '    port: 18888',
    '    spaceId: ws-aaaa',
    '    nested:',
    '      level: 2',
    '      fromA: valueA',
    '',
  ].join('\n'))
  put(mainHome, `workspaces/${A}/plugin-data/${DEMO}/settings.json`, { theme: 'green', port: 19111, owner: 'alice' })
  put(mainHome, `workspaces/${A}/plugin-data/${DEMO}/config.json`, { apiKey: SECRET })
  put(mainHome, `workspaces/${A}/plugin-data/${ROUTER}/routes.json`, {
    version: 1, templates: { ta: tpl('ta', 'SharedTpl'), onlyA: tpl('onlyA', 'OnlyA') }, sessions: { mine: { x: 1 } }, defaultTemplateId: 'ta',
  })
  put(mainHome, `workspaces/${A}/plugin-data/${PALETTE}/prompts.json`, { version: 1, nextId: 2, items: [{ n: 1, text: 'PROMPT_A' }] })
  put(mainHome, `workspaces/${A}/plugin-data/${GATE}/templates.json`, { templates: { gA: { name: 'GateA', groups: ['ungrouped'] } }, defaultId: 'gA' })
  put(mainHome, `workspaces/${A}/plugin-data/${PICKER}/favorites.json`, [{ p: 'prov', m: 'a-model' }])
  put(mainHome, `workspaces/${A}/.agent-presets/a-preset.md`, 'PRESET_A')

  // B/C use the independently verified, initialized Axis storage.
  for (const [id, suffix] of [[B, 'b'], [C, 'c']]) {
    installFixture(path.join(mainHome,'workspaces',id))
    put(mainHome,`workspaces/${id}/profiles/web/package.json`,{dsh:{profile:{bundles:[HUB,DEMO]}}})
    put(mainHome, `workspaces/${id}/profiles/web/cordis.patch.yml`, [
      '- id: locale',
      '  config:',
      '    language: fr',
      '- id: approval',
      '  config:',
      '    policy: ask',
      '- id: demo-cfg',
      '  name: "@example/hello"',
      '  config:',
      '    color: red',
      '    port: 18899',
      `    spaceId: ${id}`,
      '    keepMe: yes-local',
      '    nested:',
      '      level: 3',
      '      localKeep: yes',
      '      fromB: keep-b',
      '# <<< dsh-workspaces:managed:start >>>',
      '- id: workspaces-sandbox',
      '  disabled: true',
      '- id: managed-only',
      '  config:',
      '    sandboxRoot: /should-not-copy',
      '# <<< dsh-workspaces:managed:end >>>',
      '',
    ].join('\n'))
    put(mainHome, `workspaces/${id}/plugin-data/${DEMO}/settings.json`, { theme: 'red', port: 18899, localOnly: true })
    put(mainHome, `workspaces/${id}/plugin-data/${HUB}/router/routes.json`, {
      version: 1, templates: { [`t${suffix}`]: tpl(`t${suffix}`, `T${suffix}`) }, sessions: { [suffix]: { y: 2 } }, defaultTemplateId: `t${suffix}`,
    })
    put(mainHome, `workspaces/${id}/plugin-data/${HUB}/prompts/prompts.json`, { version: 1, nextId: 2, items: [{ n: 1, text: `PROMPT_${suffix.toUpperCase()}` }] })
    put(mainHome, `workspaces/${id}/plugin-data/${HUB}/gate/templates.json`, { templates: { [`g${suffix}`]: { name: `Gate${suffix}`, groups: ['ungrouped'] } }, defaultId: `g${suffix}` })
    put(mainHome, `workspaces/${id}/plugin-data/${HUB}/picker/favorites.json`, [{ p: 'prov', m: `${suffix}-model` }])
  }

  return { root, mainHome, registry, A, B, C }
}

test('preview：只读、默认分列（模板/收藏/数据）、字段差异与保护项，不回显任何值', (t) => {
  const f = makeFixture(t)
  const before = snapshot(f.mainHome)
  const r = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, sourceId: 'main', targetIds: [f.B], action: 'preview' })
  assert.equal(r.ok, true)
  assert.equal(r.action, 'preview')
  assert.deepEqual(snapshot(f.mainHome), before, '预览不得写任何文件')
  const raw = JSON.stringify(r)
  for (const value of [SECRET, 'MAIN_PROMPT_TEXT', 'PRESET_MAIN', 'mainBlue', 'SECRET_LIKE_VALUE']) {
    assert.ok(!raw.includes(value), `预览不应回显值: ${value}`)
  }
  const plan = r.targets[0]
  assert.equal(plan.id, f.B)
  const locale = plan.items.find((i) => i.group === 'appSettings' && i.id === 'locale')
  assert.equal(locale.change, 'modify')
  assert.equal(locale.fields.find((x) => x.path === 'language').change, 'modify')
  assert.equal(locale.fields.find((x) => x.path === 'language').selected, true)
  const perm = plan.items.find((i) => i.group === 'appSettings' && i.id === 'permission')
  assert.equal(perm.change, 'protected')
  assert.ok(perm.fields.every((x) => x.selected === false))
  const demo = plan.items.find((i) => i.group === 'pluginConfig' && i.id === DEMO)
  assert.ok(demo)
  for (const key of ['port', 'spaceId']) {
    const fld = demo.fields.find((x) => x.path === key)
    assert.equal(fld.change, 'protected', key)
    assert.equal(fld.selected, false, key)
  }
  assert.equal(demo.fields.find((x) => x.path === 'color').change, 'modify')
  assert.equal(demo.fields.find((x) => x.path === 'nested.fromMain').change, 'add')
  const tmpl = plan.items.find((i) => i.group === 'templates' && i.id === ROUTER)
  assert.ok(tmpl)
  assert.equal(tmpl.selected, false)
  assert.ok(tmpl.fields.every((x) => x.selected === false))
  const fav = plan.items.find((i) => i.group === 'favorites')
  assert.equal(fav.selected, false)
  const pd = plan.items.find((i) => i.group === 'pluginData' && i.id === DEMO)
  assert.equal(pd.selected, false, 'includeData 默认关闭')
  assert.ok(plan.items.some((i) => i.group === 'pluginData' && i.id === '@example/secret' && i.change === 'protected'))
  assert.equal(r.fields.find((x) => x.id === 'templates').separate, true)
  assert.equal(r.fields.find((x) => x.id === 'templates').selected, false)
  assert.equal(r.fields.find((x) => x.id === 'favorites').en, 'Model favorites (separate)')
})

test('apply 单项字段拉取到多目标（一对多），保留本地改动/端口/托管块，rollback 精确还原', (t) => {
  const f = makeFixture(t)
  const beforeB = readText(f.mainHome, `workspaces/${f.B}/profiles/web/cordis.patch.yml`)
  const beforeC = readText(f.mainHome, `workspaces/${f.C}/profiles/web/cordis.patch.yml`)
  const dataBefore = {
    router: readText(f.mainHome, `workspaces/${f.B}/plugin-data/${HUB}/router/routes.json`),
    prompts: readText(f.mainHome, `workspaces/${f.B}/plugin-data/${HUB}/prompts/prompts.json`),
    favorites: readText(f.mainHome, `workspaces/${f.B}/plugin-data/${HUB}/picker/favorites.json`),
    settings: readText(f.mainHome, `workspaces/${f.B}/plugin-data/${DEMO}/settings.json`),
  }
  const r = syncResourceConfig({
    registry: f.registry, mainHome: f.mainHome, sourceId: 'main', targetIds: [f.B, f.C], action: 'apply',
    fields: ['appSettings:locale', 'pluginConfig:@example/hello'],
  })
  assert.equal(r.ok, true)
  assert.equal(r.changed, true)
  assert.ok(r.backupId && r.backupId.startsWith('sync-'))
  assert.equal(r.targets.length, 2)
  assert.deepEqual(r.targets.map((x) => x.status), ['applied', 'applied'])
  assert.ok(r.targets[0].appliedFields.includes('appSettings:locale#language'))

  for (const id of [f.B, f.C]) {
    assert.equal(rowOf(f, id, 'locale').config.language, 'zh')
    assert.equal(rowOf(f, id, 'ui-theme'), undefined, '未勾选的字段不得同步')
    assert.equal(rowOf(f, id, 'permission'), undefined, '受保护权限项不得写入')
    assert.equal(rowOf(f, id, 'approval').config.policy, 'ask', '目标本地 permission 保持')
    const demo = rowOf(f, id, 'demo-cfg').config
    assert.equal(demo.color, 'blue')
    assert.equal(demo.port, 18899, '端口绝不被来源覆盖')
    assert.equal(demo.spaceId, id, '身份绝不被来源覆盖')
    assert.equal(demo.keepMe, 'yes-local', '合并保留本地改动')
    assert.equal(demo.nested.level, 1)
    assert.equal(demo.nested.fromMain, 'yes-main')
    assert.equal(demo.nested.fromB, 'keep-b')
    assert.equal(demo.nested.localKeep, 'yes')
    assert.equal(rowOf(f, id, 'managed-only').config.sandboxRoot, '/should-not-copy', '托管块不得被改写')
  }
  const rawB = readText(f.mainHome, `workspaces/${f.B}/profiles/web/cordis.patch.yml`)
  assert.match(rawB, /managed-only/)
  assert.doesNotMatch(rawB, new RegExp(SECRET))
  assert.equal(readText(f.mainHome, `workspaces/${f.B}/plugin-data/${HUB}/router/routes.json`), dataBefore.router)
  assert.equal(readText(f.mainHome, `workspaces/${f.B}/plugin-data/${HUB}/prompts/prompts.json`), dataBefore.prompts)
  assert.equal(readText(f.mainHome, `workspaces/${f.B}/plugin-data/${HUB}/picker/favorites.json`), dataBefore.favorites)
  assert.equal(readText(f.mainHome, `workspaces/${f.B}/plugin-data/${DEMO}/settings.json`), dataBefore.settings)
  assert.equal(f.registry.get(f.B).context.spacePrompt, 'Prompt B')

  const rb = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, action: 'rollback', backupId: r.backupId })
  assert.equal(rb.ok, true)
  assert.equal(rb.action, 'rollback')
  assert.equal(rb.restoredCount, 2)
  assert.equal(readText(f.mainHome, `workspaces/${f.B}/profiles/web/cordis.patch.yml`), beforeB)
  assert.equal(readText(f.mainHome, `workspaces/${f.C}/profiles/web/cordis.patch.yml`), beforeC)
  const rb2 = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, action: 'rollback', backupId: r.backupId })
  assert.equal(rb2.ok, true)
  assert.ok(rb2.targets.every((x) => x.status === 'unchanged'), '重复回滚幂等')
})

test('overwrite 一键覆盖可迁移配置并保留端口/身份；模板收藏单列，需显式选择；备份可撤销', (t) => {
  const f = makeFixture(t)
  const paths = {
    patch: `workspaces/${f.B}/profiles/web/cordis.patch.yml`,
    settings: `workspaces/${f.B}/plugin-data/${DEMO}/settings.json`,
    routes: `workspaces/${f.B}/plugin-data/${HUB}/router/routes.json`,
    prompts: `workspaces/${f.B}/plugin-data/${HUB}/prompts/prompts.json`,
    gate: `workspaces/${f.B}/plugin-data/${HUB}/gate/templates.json`,
    favorites: `workspaces/${f.B}/plugin-data/${HUB}/picker/favorites.json`,
  }
  const original = Object.fromEntries(Object.entries(paths).map(([k, rel]) => [k, readText(f.mainHome, rel)]))
  const r = syncResourceConfig({
    registry: f.registry, mainHome: f.mainHome, sourceId: 'main', targetIds: [f.B], action: 'apply',
    overwrite: true, includeData: true,
  })
  assert.equal(r.ok, true)
  const patch = rowOf(f, f.B, 'demo-cfg').config
  assert.equal(patch.color, 'blue')
  assert.equal(patch.port, 18899, '整项覆盖仍保留目标端口')
  assert.equal(patch.spaceId, f.B, '整项覆盖仍保留目标身份')
  // cordis.patch.yml 通过 mergeAppSettings 做字段级覆盖：顶层本地附加键保留，嵌套对象整体覆盖。
  assert.equal(patch.keepMe, 'yes-local')
  assert.deepEqual(patch.nested, { level: 1, fromMain: 'yes-main' })
  assert.equal(rowOf(f, f.B, 'ui-theme').config.mode, 'dark')
  assert.equal(rowOf(f, f.B, 'permission'), undefined)
  const settings = readJson(f.mainHome, paths.settings)
  assert.deepEqual(settings, { theme: 'mainBlue', port: 18899 }, '数据覆盖保留端口，去掉本地多余键，不带受保护身份')
  assert.equal(fs.existsSync(path.join(f.mainHome, ...`workspaces/${f.B}/plugin-data/@example/secret/config.json`.split('/'))), false)
  assert.equal(readText(f.mainHome, paths.routes), original.routes, '模板单列：未选择时不动')
  assert.equal(readText(f.mainHome, paths.prompts), original.prompts, '提示词方案单列：未选择时不动')
  assert.equal(readText(f.mainHome, paths.gate), original.gate, '工具模板单列：未选择时不动')
  assert.equal(readText(f.mainHome, paths.favorites), original.favorites, '收藏单列：未选择时不动')
  assert.equal(readText(f.mainHome, `workspaces/${f.B}/.agent-presets/p-main.md`), 'PRESET_MAIN')
  assert.equal(f.registry.get(f.B).context.spacePrompt, 'Prompt B')

  const rb = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, action: 'rollback', backupId: r.backupId })
  assert.equal(rb.ok, true)
  for (const [k, rel] of Object.entries(paths)) assert.equal(readText(f.mainHome, rel), original[k], `${k} 回滚`)
  assert.equal(fs.existsSync(path.join(f.mainHome, `workspaces/${f.B}/.agent-presets/p-main.md`)), false)

  // 单列数据显式勾选才同步
  const r2 = syncResourceConfig({
    registry: f.registry, mainHome: f.mainHome, sourceId: 'main', targetIds: [f.B], action: 'apply',
    fields: ['templates', 'prompts', 'favorites'],
  })
  assert.equal(r2.ok, true)
  const routes = readJson(f.mainHome, paths.routes)
  assert.deepEqual(Object.keys(routes.templates).sort(), ['tb', 'tmain'])
  assert.deepEqual(routes.sessions, { b: { y: 2 } })
  assert.equal(routes.defaultTemplateId, 'tb')
  assert.deepEqual(readJson(f.mainHome, paths.gate).templates.gmain, { name: 'GateMain', groups: ['ungrouped'] })
  assert.equal(readJson(f.mainHome, paths.gate).defaultId, 'gb')
  assert.deepEqual(readJson(f.mainHome, paths.prompts).items.map((x) => x.text), ['PROMPT_B', 'MAIN_PROMPT_TEXT'])
  assert.deepEqual(readJson(f.mainHome, paths.favorites), [{ p: 'prov', m: 'b-model' }, { p: 'prov', m: 'main-model' }])
  assert.equal(readText(f.mainHome, paths.patch), original.patch, '只同步单列数据时不改配置')
  assert.equal(readText(f.mainHome, paths.settings), original.settings)
  assert.equal(fs.existsSync(path.join(f.mainHome, `workspaces/${f.B}/.agent-presets/p-main.md`)), false)
  const rb2 = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, action: 'rollback', backupId: r2.backupId })
  assert.equal(rb2.ok, true)
  for (const k of ['routes', 'prompts', 'gate', 'favorites']) assert.equal(readText(f.mainHome, paths[k]), original[k])
})

test('空间→空间双向同步：names 过滤、上下文/预设迁移、本地保护与两次回滚', (t) => {
  const f = makeFixture(t)
  const prev = syncResourceConfig({
    registry: f.registry, mainHome: f.mainHome, sourceId: f.A, targetIds: [f.B], action: 'preview', names: ['locale'],
  })
  assert.equal(prev.ok, true)
  assert.deepEqual(prev.targets[0].items.map((i) => `${i.group}:${i.id}`), ['appSettings:locale'], 'names 只保留匹配项')

  const aPatchBefore = readText(f.mainHome, `workspaces/${f.A}/profiles/web/cordis.patch.yml`)
  const bPatchBefore = readText(f.mainHome, `workspaces/${f.B}/profiles/web/cordis.patch.yml`)
  const r = syncResourceConfig({
    registry: f.registry, mainHome: f.mainHome, sourceId: f.A, targetIds: [f.B], action: 'apply',
    fields: ['appSettings:locale', `pluginConfig:${DEMO}`, `pluginData:${DEMO}`, 'context', 'presets'],
    includeData: true,
  })
  assert.equal(r.ok, true)
  assert.equal(rowOf(f, f.B, 'locale').config.language, 'en')
  const demoB = rowOf(f, f.B, 'demo-cfg').config
  assert.equal(demoB.color, 'green')
  assert.equal(demoB.port, 18899)
  assert.equal(demoB.spaceId, f.B)
  assert.equal(demoB.keepMe, 'yes-local')
  assert.equal(demoB.nested.level, 2)
  assert.equal(demoB.nested.fromA, 'valueA')
  assert.equal(demoB.nested.localKeep, 'yes')
  assert.equal(demoB.nested.fromB, 'keep-b')
  assert.equal(rowOf(f, f.B, 'approval').config.policy, 'ask')
  const settingsB = readJson(f.mainHome, `workspaces/${f.B}/plugin-data/${DEMO}/settings.json`)
  assert.deepEqual(settingsB, { theme: 'green', port: 18899, localOnly: true })
  assert.equal(Object.hasOwn(settingsB, 'owner'), false, '身份类字段 owner 不复制')
  const recB = f.registry.get(f.B)
  assert.equal(recB.context.spacePrompt, 'Prompt A')
  assert.equal(recB.guideSkillExtra, 'Extra A')
  assert.equal(recB.context.mandatoryBlocks[0].text, 'block A')
  assert.equal(recB.context.sourceOverrides['ledger:active'].disabled, true)
  assert.equal(readText(f.mainHome, `workspaces/${f.B}/.agent-presets/a-preset.md`), 'PRESET_A')
  assert.equal(readJson(f.mainHome, `workspaces/${f.B}/plugin-data/${HUB}/picker/favorites.json`)[0].m, 'b-model', '收藏未被触碰')
  const wsCopy = readJson(f.mainHome, `workspaces/${f.B}/workspace.json`)
  assert.equal(wsCopy.context.spacePrompt, 'Prompt A')

  // 第二个方向（一）：B 作为来源推送到 C（B 自 apply 后未再被修改）
  const cPatchBefore = readText(f.mainHome, `workspaces/${f.C}/profiles/web/cordis.patch.yml`)
  const r2 = syncResourceConfig({
    registry: f.registry, mainHome: f.mainHome, sourceId: f.B, targetIds: [f.C], action: 'apply',
    fields: [`pluginConfig:${DEMO}`, 'context'], names: [DEMO, 'context'],
  })
  assert.equal(r2.ok, true)
  const demoC = rowOf(f, f.C, 'demo-cfg').config
  assert.equal(demoC.color, 'green')
  assert.equal(demoC.port, 18899, 'C 端口保持')
  assert.equal(demoC.spaceId, f.C, 'C 身份保持')
  assert.equal(demoC.nested.fromA, 'valueA')
  assert.equal(demoC.nested.fromB, 'keep-b')
  assert.equal(demoC.keepMe, 'yes-local')
  assert.equal(rowOf(f, f.C, 'locale').config.language, 'fr', '未选字段保持')
  assert.equal(f.registry.get(f.C).context.spacePrompt, 'Prompt A')
  const rb2 = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, action: 'rollback', backupId: r2.backupId })
  assert.equal(rb2.ok, true)
  assert.equal(readText(f.mainHome, `workspaces/${f.C}/profiles/web/cordis.patch.yml`), cPatchBefore)
  assert.equal(f.registry.get(f.C).context.spacePrompt, 'Prompt C')

  const rb1 = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, action: 'rollback', backupId: r.backupId })
  assert.equal(rb1.ok, true)
  assert.equal(readText(f.mainHome, `workspaces/${f.B}/profiles/web/cordis.patch.yml`), bPatchBefore)
  assert.equal(f.registry.get(f.B).context.spacePrompt, 'Prompt B')
  assert.equal(f.registry.get(f.B).guideSkillExtra, 'Extra B')
  assert.equal(fs.existsSync(path.join(f.mainHome, `workspaces/${f.B}/.agent-presets/a-preset.md`)), false)

  // 第二个方向（二）：B 初始状态反向同步回 A（B→A）
  const r3 = syncResourceConfig({
    registry: f.registry, mainHome: f.mainHome, sourceId: f.B, targetIds: [f.A], action: 'apply',
    fields: [`pluginConfig:${DEMO}`, 'context'],
  })
  assert.equal(r3.ok, true)
  const demoA = rowOf(f, f.A, 'demo-cfg').config
  assert.equal(demoA.color, 'red')
  assert.equal(demoA.port, 18888, 'A 端口保持')
  assert.equal(demoA.spaceId, f.A, 'A 身份保持')
  assert.equal(demoA.nested.fromB, 'keep-b')
  assert.equal(demoA.nested.localKeep, 'yes')
  assert.equal(rowOf(f, f.A, 'locale').config.language, 'en', '未选字段保持')
  assert.equal(f.registry.get(f.A).context.spacePrompt, 'Prompt B')
  assert.equal(f.registry.get(f.A).guideSkillExtra, 'Extra B')
  const rb3 = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, action: 'rollback', backupId: r3.backupId })
  assert.equal(rb3.ok, true)
  assert.equal(readText(f.mainHome, `workspaces/${f.A}/profiles/web/cordis.patch.yml`), aPatchBefore)
  assert.equal(f.registry.get(f.A).context.spacePrompt, 'Prompt A')
  assert.equal(f.registry.get(f.A).guideSkillExtra, 'Extra A')
})

test('边界与安全：拒绝主端目标/未知字段/未知空间；空白来源无变更；回滚冲突不覆盖并保留备份', (t) => {
  const f = makeFixture(t)
  assert.throws(() => syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, sourceId: 'main', targetIds: ['main'], action: 'preview' }), /主界面/)
  assert.throws(() => syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, sourceId: 'main', targetIds: [f.B], action: 'preview', fields: ['notAField'] }), /未知同步字段/)
  assert.throws(() => syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, sourceId: 'main', targetIds: ['ws-missing'], action: 'preview' }), /未找到/)
  assert.throws(() => syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, sourceId: 'ws-missing', targetIds: [f.B], action: 'preview' }), /未找到/)

  const blank = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, sourceId: 'blank', targetIds: [f.B], action: 'preview', overwrite: true, includeData: true })
  assert.equal(blank.ok, true)
  assert.equal(blank.targets[0].status, 'unchanged')

  // 公共默认来源（快照由资源中心提供；非快照数据可来自 public-default.json）
  const pool = syncResourceConfig({
    registry: f.registry, mainHome: f.mainHome, sourceId: 'default', targetIds: [f.B], action: 'preview',
    fields: ['appSettings:locale', 'pluginData'], includeData: true,
    sourceSnapshot: {
      rows: [{ id: 'locale', config: { language: 'de' } }],
      data: [{ group: 'pluginData', pluginId: DEMO, file: 'settings.json', data: { theme: 'snapTheme', port: 1, spaceId: 'snapshot-identity' } }],
      presets: { 'snap.md': 'PRESET_SNAP' },
    },
  })
  assert.equal(pool.ok, true)
  assert.equal(pool.source.kind, 'pool')
  const poolLocale = pool.targets[0].items.find((i) => i.group === 'appSettings' && i.id === 'locale')
  assert.ok(poolLocale && poolLocale.selected)
  const poolData = pool.targets[0].items.find((i) => i.group === 'pluginData' && i.id === DEMO)
  assert.ok(poolData && poolData.selected)
  assert.equal(poolData.fields.find((x) => x.path === 'port').change, 'protected')
  assert.equal(poolData.fields.find((x) => x.path === 'spaceId').change, 'protected')
  const poolPreset = pool.targets[0].items.find((i) => i.group === 'presets')
  assert.ok(poolPreset && poolPreset.selected === false, '未勾选的预设文件不选中')
  assert.ok(!JSON.stringify(pool).includes('snapTheme'), '预览不回显值')

  const r = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, sourceId: 'main', targetIds: [f.B], action: 'apply', fields: ['appSettings:locale'] })
  assert.equal(r.ok, true)
  const patchRel = `workspaces/${f.B}/profiles/web/cordis.patch.yml`
  const after = readText(f.mainHome, patchRel)
  assert.match(after, /language: zh/)
  const edited = `${after}# local edit after sync\n`
  fs.writeFileSync(path.join(f.mainHome, ...patchRel.split('/')), edited)
  const rb = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, action: 'rollback', backupId: r.backupId })
  assert.equal(rb.ok, false)
  assert.equal(rb.targets[0].status, 'conflict')
  assert.match(readText(f.mainHome, patchRel), /local edit after sync/)
  assert.match(readText(f.mainHome, patchRel), /language: zh/)
  const backups = listSyncBackups({ mainHome: f.mainHome })
  assert.ok(backups.some((b) => b.backupId === r.backupId && b.status === 'applied' && b.targets.includes(f.B)))
  const missing = syncResourceConfig({ registry: f.registry, mainHome: f.mainHome, action: 'rollback', backupId: 'sync-0000000000000-abcdef' })
  assert.equal(missing.ok, false)
})
