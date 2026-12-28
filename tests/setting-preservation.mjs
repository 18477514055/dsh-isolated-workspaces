// 验收 09：仅使用临时双档案，既检验 YAML 的实际节点，也检验预设文件字节和撤销边界。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Worker, isMainThread, workerData } from 'node:worker_threads'
import { parseDocument } from 'yaml'
import {
  addDirectMcpToSpace, readSpaceDirectMcpServers, removeDirectMcpFromSpace, syncWhitelistedMcpRowsToSpace,
  applyTemplateAppSettings, generateSpaceProfile, listSpaceSnapshots, patchSpaceAppSetting,
  readSpaceAppSettingsEntries, rollbackLastProfileSnapshot, rollbackSpaceSnapshot, saveProfileSnapshot, syncAppSettingsFromMain,
} from '../lib/generator.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'

const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
}
const read = file => fs.readFileSync(file, 'utf8')
const localYaml = [
  '# <<< dsh-workspaces:app-settings:start >>>',
  '- id: locale',
  '  config: { preference: en, old: true }',
  '- id: app-only',
  '  name: "@deepseek-ai/dsh-agent-preset"',
  '  config: { id: app-only, enabled: !!js "false" }',
  '# <<< dsh-workspaces:app-settings:end >>>',
  '# <<< dsh-workspaces:plugin-configs:start >>>',
  '- id: plug',
  '  config: { enabled: !!js "true" }',
  '# <<< dsh-workspaces:plugin-configs:end >>>',
  '# 原样保留这段声明',
  '- id: ui-theme',
  '  config: { preference: dark } # keep',
  '- id: custom',
  '  name: "@deepseek-ai/dsh-agent-preset"',
  '  config: { id: custom, enabled: !!js "1 + 1" }',
  '- insert:',
  '    - { id: child, config: {enabled: !!js "true"} }',
  '- id: permission',
  '  config: { defaultPreset: read-only }',
  '- id: locale',
  '  config: { preference: fr, extra: !!js "3" }',
  '',
].join('\n')
const mainYaml = [
  '- id: locale',
  '  config: { preference: de }',
  '- id: imported',
  '  name: "@deepseek-ai/dsh-agent-preset"',
  '  config: { id: imported, enabled: !!js "true" }',
  '- id: third-party',
  '  config: { option: excluded }',
  '',
].join('\n')

function setup(t) {
  const mainHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-settings-'))
  t.after(() => fs.rmSync(mainHome, { recursive: true, force: true }))
  const desktop = path.join(mainHome, 'profiles', 'desktop')
  put(path.join(desktop, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [] } } }))
  const mainPatch = path.join(desktop, 'cordis.patch.yml')
  put(mainPatch, mainYaml)
  const registry = new WorkspaceRegistry({ mainHome })
  const primaryDir = path.join(mainHome, 'example')
  fs.mkdirSync(primaryDir)
  const space = registry.create({ name: 'alpha', primaryDir, isolationMode: 'isolated',
    isolationOptions: { initialCredentialsSnapshot: false } })
  const home = resolveSpaceHome(mainHome, space.id)
  const other = path.join(resolveSpaceHome(mainHome, 'ws-other'), 'profiles', 'web', 'cordis.patch.yml')
  put(other, '[]\n')
  const patch = path.join(home, 'profiles', 'web', 'cordis.patch.yml')
  const src = path.join(mainHome, '.agent-presets')
  const dst = path.join(home, '.agent-presets')
  put(patch, localYaml)
  const opts = { mainHome, spaceId: space.id }
  const generate = () => generateSpaceProfile({ space, mainHome, createSnapshot: false })
  const sync = () => syncAppSettingsFromMain({ space, mainHome })
  const save = () => patchSpaceAppSetting({ ...opts, settingId: 'locale', config: { preference: 'zh' } })
  const latest = () => listSpaceSnapshots(mainHome, space.id)[0]?.snapshotId
  const rollback = id => id ? rollbackSpaceSnapshot(mainHome, space.id, id) : rollbackLastProfileSnapshot(mainHome, space.id)
  const verify = locale => {
    const text = read(patch)
    const doc = parseDocument(text, { logLevel: 'silent' })
    assert.deepEqual(doc.errors, [])
    const rows = doc.toJS()
    const row = id => rows.find(r => r.id === id)
    const field = (id, key) => doc.getIn([rows.indexOf(row(id)), 'config', key], true)
    assert.equal(rows.filter(r => r.id === 'locale').length, 1)
    assert.deepEqual(row('locale').config, { preference: locale, old: true, extra: '3' })
    assert.equal(row('ui-theme').config.preference, 'dark')
    assert.ok(text.includes('# 原样保留这段声明\n- id: ui-theme\n  config: { preference: dark } # keep'))
    for (const id of ['custom', 'app-only']) assert.equal(row(id).name, '@deepseek-ai/dsh-agent-preset')
    for (const id of ['custom', 'app-only', 'plug']) assert.equal(field(id, 'enabled').tag, 'tag:yaml.org,2002:js')
    assert.equal(field('locale', 'extra').tag, 'tag:yaml.org,2002:js')
    assert.ok(rows.some(r => r.insert?.[0]?.id === 'child'))
    assert.equal(row('third-party'), undefined)
    if (locale === 'de') {
      assert.equal(row('imported').name, '@deepseek-ai/dsh-agent-preset')
      assert.equal(field('imported', 'enabled').tag, 'tag:yaml.org,2002:js')
    }
    const settings = readSpaceAppSettingsEntries(opts)
    assert.equal(settings.entries.find(e => e.id === 'locale').config.preference, locale)
    assert.equal(settings.permissionDefaults.preset, 'read-only')
    assert.equal(read(mainPatch), mainYaml)
    assert.equal(read(other), '[]\n')
  }
  return { opts, space, mainHome, home, src, dst, mainPatch, patch, generate, sync, save, verify, latest, rollback }
}

if (!isMainThread) {
  patchSpaceAppSetting(workerData)
} else {
  test('单项保存按实际顺序合并，重生及显式同步只接管命中项，!!js 仍是标签', t => {
    const { generate, save, verify, sync, patch, opts } = setup(t)
    generate()
    const managed = read(patch).split('# <<< dsh-workspaces:managed:end >>>')[0]
    assert.ok(managed.includes("process.env.DSH_PERMISSION_MODE ?? 'read-only'"))
    assert.equal(save().config.extra, '3')
    assert.ok(read(patch).startsWith(managed))
    verify('zh')
    generate()
    verify('zh')
    assert.deepEqual(sync().ids, ['locale', 'imported'])
    verify('de')
    generate()
    verify('de')
    patchSpaceAppSetting({ ...opts, settingId: 'custom', config: { title: 'new' } })
    verify('de')
  })

  test('MCP 白名单增减、模式切换与直连增删保持无关行原文、标签和混合 insert', async t => {
    const { opts, mainHome, mainPatch, space, patch, generate, save, rollback } = setup(t)
    const warnings = []
    const record = e => { if (e.code === 'TAG_RESOLVE_FAILED') warnings.push(e.code) }
    process.on('warning', record)
    t.after(() => process.off('warning', record))
    generate()
    save()
    const original = read(patch)
    const sibling = '    - { id: custom-sibling, config: { enabled: !!js "1 + 1" } } # exact\n'
    const row = name => `    - id: mcp-server-${name}\n      name: "@deepseek-ai/dsh-mcp-manager/server"\n      config: { serverName: ${name}, command: mock, args: [!!js "1 + 1"] }\n`
    put(mainPatch, mainYaml + '- insert:\n' + row('playwright') + row('another'))
    put(patch, original + '- insert:\n' + sibling + row('playwright') + row('local'))
    const syncMcp = (allowedGroups, prevManaged, modeTransition, moveState) => syncWhitelistedMcpRowsToSpace({ mainHome,
      space: { ...space, allowedGroups, isolationMode: modeTransition === 'to-normal' ? 'normal' : 'isolated' },
      prevManaged, modeTransition, moveState })
    const check = () => {
      const text = read(patch)
      assert.ok(text.startsWith(original + '- insert:\n' + sibling))
      const doc = parseDocument(text)
      assert.deepEqual(doc.errors, [])
      return readSpaceDirectMcpServers({ ...opts, includeDisabled: true })
    }
    const allow = ['mcp:another', 'mcp:playwright']
    const normal = syncMcp(allow, ['playwright'], 'to-normal',{restoreMcp:['playwright']})
    assert.deepEqual(normal.added, ['another'])
    assert.equal(check().playwright.disabled, true)
    assert.ok(read(patch).includes(row('local')))
    const isolated = syncMcp(allow, normal.managed, 'to-isolated')
    assert.deepEqual(isolated.rewritten, ['playwright'])
    assert.equal(check().playwright.disabled, false)
    assert.ok(check().playwright.args.includes('--user-data-dir'))
    assert.match(read(patch), /args: \[ !!js "1 \+ 1",/)
    assert.deepEqual(syncMcp([], isolated.managed).removed.sort(), ['another', 'playwright'])
    assert.deepEqual(Object.keys(check()), ['local'])
    const before = read(patch)
    const add = (serverName, command) => addDirectMcpToSpace({ ...opts, serverName, serverConfig: { command } })
    add('local', 'changed')
    assert.equal(check().local.command, 'changed')
    assert.equal(rollback().ok, true)
    assert.equal(read(patch), before)
    add('new', 'new-cmd')
    assert.equal(check().new.command, 'new-cmd')
    assert.ok(read(patch).includes(row('local')))
    for (const serverName of ['new', 'local']) {
      assert.equal(removeDirectMcpFromSpace({ ...opts, serverName }).removed, true)
      assert.equal(check()[serverName], undefined)
    }
    assert.deepEqual(check(), {})
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(warnings, [])
  })

  test('行内 insert、旧版字典删同名项不洗掉其他条件，坏 YAML 保持不写', t => {
    const { opts, patch, mainHome, space } = setup(t)
    const condition = '!!js "globalThis.__wsPresetProbe = 1"'
    put(patch, localYaml + `- insert: [{ id: mcp-server-old }, { id: keep, flag: ${condition} }]\n` +
      `- id: mcp-manager\n  config:\n    servers: { old: { command: old }, keep: { command: ${condition} } }\n`)
    assert.equal(removeDirectMcpFromSpace({ ...opts, serverName: 'old' }).removed, true)
    assert.ok(read(patch).startsWith(localYaml))
    assert.equal(read(patch).split(condition).length, 3)
    assert.equal(globalThis.__wsPresetProbe, undefined)
    assert.deepEqual(Object.keys(readSpaceDirectMcpServers(opts)), ['keep'])
    const broken = '- insert: [\n'
    put(patch, broken)
    assert.throws(() => addDirectMcpToSpace({ ...opts, serverName: 'x', serverConfig: {} }))
    assert.throws(() => removeDirectMcpFromSpace({ ...opts, serverName: 'x' }))
    assert.throws(() => syncWhitelistedMcpRowsToSpace({ mainHome, space }))
    assert.equal(read(patch), broken)
  })

  test('显式同步按字节撤销同名预设，只移除本次新增文件，兼容旧式快照', t => {
    const { patch, src, dst, sync, home, latest, rollback, verify } = setup(t)
    const old = Buffer.alloc(600000, 0xff)
    const name = 'folder/content.bin'
    put(path.join(src, name), Buffer.from([0, 1, 2]))
    put(path.join(dst, name), old)
    put(path.join(src, 'new.txt'), 'new')
    put(path.join(dst, 'mine'), 'mine')
    const { snapshotId, presetsCopied } = sync()
    assert.equal(presetsCopied, 2)
    assert.equal(snapshotId, latest())
    verify('de')
    assert.deepEqual(fs.readFileSync(path.join(dst, name)), Buffer.from([0, 1, 2]))
    assert.equal(read(path.join(dst, 'new.txt')), 'new')
    put(path.join(dst, 'mine'), 'edited')
    assert.equal(rollback().ok, true)
    assert.equal(read(patch), localYaml)
    assert.deepEqual(fs.readFileSync(path.join(dst, name)), old)
    assert.equal(fs.existsSync(path.join(dst, 'new.txt')), false)
    assert.equal(read(path.join(dst, 'mine')), 'edited')
    assert.equal(read(path.join(src, 'new.txt')), 'new')
    assert.equal(rollback(snapshotId).ok, true)
    put(path.join(home, '.snapshots', 'snap-legacy', 'cordis.patch.yml'), '[]\n')
    assert.equal(rollback('snap-legacy').ok, true)
    assert.equal(read(patch), '[]\n')
    assert.deepEqual(fs.readFileSync(path.join(dst, name)), old)
  })

  test('模板覆盖和新增预设也可撤销，回滚不抹去同步后手改文件', t => {
    const { opts, dst, rollback, patch } = setup(t)
    put(path.join(dst, 'same'), 'old')
    const saved = applyTemplateAppSettings({ ...opts, appSettings: { cordisOutsideYaml: mainYaml,
      agentPresets: { same: 'changed', extra: 'new', '../escape': 'no' } } })
    assert.equal(saved.presetsRestored, 2)
    assert.equal(read(path.join(dst, 'same')), 'changed')
    const after = read(patch)
    put(path.join(dst, 'extra'), 'personal')
    assert.equal(rollback().ok, false)
    assert.equal(read(patch), after)
    assert.equal(read(path.join(dst, 'same')), 'changed')
    assert.equal(read(path.join(dst, 'extra')), 'personal')
    put(path.join(dst, 'extra'), 'new')
    assert.equal(rollback().ok, true)
    assert.equal(read(path.join(dst, 'same')), 'old')
    assert.equal(read(patch), localYaml)
  })

  test('损坏的快照拒绝部分恢复，硬链接及不安全的清单路径不会被写入', t => {
    const { home, src, dst, patch, sync, rollback, save } = setup(t)
    put(path.join(src, 'same'), 'new')
    put(path.join(dst, 'same'), 'old')
    const { snapshotId } = sync()
    const after = read(patch)
    const folder = path.join(home, '.snapshots', snapshotId)
    const manifest = path.join(folder, 'preset-changes.json')
    const raw = read(manifest)
    fs.unlinkSync(manifest)
    assert.equal(rollback().ok, false)
    const forged = JSON.parse(raw)
    forged.items[0].rel = '../escape'
    put(manifest, JSON.stringify(forged))
    assert.equal(rollback().ok, false)
    assert.equal(fs.existsSync(path.join(home, 'escape')), false)
    put(manifest, raw)
    put(path.join(folder, 'preset-0'), 'truncated')
    assert.equal(rollback().ok, false)
    assert.equal(read(path.join(dst, 'same')), 'new')
    assert.equal(read(patch), after)
    fs.linkSync(patch, path.join(home, 'hard-link'))
    assert.throws(save, /独立普通文件/)
    assert.equal(read(patch), after)
  })

  test('空白档案首次写入可撤销；嵌套注释不吞块尾，重复保存不产生多份声明', t => {
    const { patch, save, rollback } = setup(t)
    fs.unlinkSync(patch)
    save()
    assert.equal(rollback().ok, true)
    assert.equal(fs.existsSync(patch), false)
    put(patch, '# <<< dsh-workspaces:app-settings:start >>>\r\n- id: locale\r\n  config:\r\n    extra: !!js "3"\r\n    # nested\r\n# <<< dsh-workspaces:app-settings:end >>>\r\n')
    assert.equal(save().config.extra, '3')
    assert.equal(save().config.preference, 'zh')
    assert.equal(read(patch).match(/app-settings:end/g)?.length, 1)
    assert.equal(read(patch).match(/- id: locale/g)?.length, 1)
    assert.match(read(patch), /extra: !!js/)
  })

  test('跳过源和目标联接；快照与恢复目标被替换为联接时不穿透、不部分恢复', t => {
    const { mainHome, src, dst, home, sync, patch, rollback } = setup(t)
    const outside = path.join(mainHome, 'outside')
    put(path.join(outside, 'file'), 'unchanged')
    put(path.join(src, 'linked', 'file'), 'bad')
    put(path.join(src, 'safe', 'file'), 'new')
    put(path.join(dst, 'safe', 'file'), 'old')
    fs.symlinkSync(outside, path.join(src, 'source-link'), 'junction')
    fs.symlinkSync(outside, path.join(dst, 'linked'), 'junction')
    const { snapshotId, presetsCopied } = sync()
    assert.equal(presetsCopied, 1)
    assert.equal(fs.existsSync(path.join(dst, 'source-link')), false)
    const after = read(patch)
    fs.renameSync(path.join(dst, 'safe'), path.join(dst, 'moved'))
    fs.symlinkSync(outside, path.join(dst, 'safe'), 'junction')
    assert.equal(rollback(snapshotId).ok, false)
    assert.equal(read(patch), after)
    fs.symlinkSync(outside, path.join(home, '.snapshots', 'snap-unsafe'), 'junction')
    assert.equal(rollback('snap-unsafe').ok, false)
    assert.equal(rollback('../escape').ok, false)
    assert.equal(read(path.join(outside, 'file')), 'unchanged')
  })

  test('损坏 YAML、快照失败或并发写入均不覆盖用户数据', t => {
    const { save, patch, src, dst, sync, mainPatch, latest } = setup(t)
    put(patch, '- id: broken\n  config: [')
    assert.throws(save)
    assert.equal(read(patch), '- id: broken\n  config: [')
    put(patch, localYaml)
    put(path.join(src, 'same'), 'new')
    put(path.join(dst, 'same'), 'old')
    put(mainPatch, 'broken: [')
    assert.throws(sync)
    assert.equal(read(path.join(dst, 'same')), 'old')
    put(mainPatch, mainYaml)
    const rename = fs.renameSync
    try {
      fs.renameSync = (from, to) => {
        if (path.basename(to).startsWith('snap-')) throw new Error('snapshot failed')
        return rename(from, to)
      }
      assert.throws(sync, /snapshot failed/)
      assert.equal(latest(), undefined)
      assert.equal(read(path.join(dst, 'same')), 'old')
      fs.renameSync = (from, to) => {
        rename(from, to)
        if (path.basename(to).startsWith('snap-')) fs.appendFileSync(patch, '# concurrent\n')
      }
      assert.throws(sync, /并发/)
      assert.equal(read(patch), localYaml + '# concurrent\n')
      assert.equal(read(path.join(dst, 'same')), 'old')
    } finally { fs.renameSync = rename }
    assert.equal(save().ok, true)
  })

  test('多个 Worker 同时保存同一项的不同字段不丢更新', async t => {
    const { opts, patch } = setup(t)
    const workers = Array.from({ length: 4 }, (_, i) => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { ...opts, settingId: 'locale', config: { ['field' + i]: i } } })
      worker.once('error', reject)
      worker.once('exit', code => code ? reject(new Error(`worker exited ${code}`)) : resolve())
    }))
    await Promise.all(workers)
    const rows = parseDocument(read(patch), { logLevel: 'silent' }).toJS()
    const config = rows.find(r => r.id === 'locale').config
    for (let i = 0; i < workers.length; i++) assert.equal(config['field' + i], i)
  })

  test('同毫秒发布仍按先后顺序取最近，保留十份且不清理未知目录', t => {
    const { home, mainHome, opts, patch, rollback } = setup(t)
    const sentinel = path.join(home, '.snapshots', 'snap-000-other', 'keep')
    put(sentinel, 'unrelated')
    const now = Date.now
    try {
      Date.now = () => 1800000000000
      for (let i = 0; i < 12; i++) {
        put(patch, `# snapshot ${i}\n`)
        saveProfileSnapshot(home, path.dirname(patch))
      }
    } finally { Date.now = now }
    put(patch, '[]\n')
    assert.equal(rollback().ok, true)
    assert.equal(read(patch), '# snapshot 11\n')
    assert.equal(read(sentinel), 'unrelated')
    assert.equal(listSpaceSnapshots(mainHome, opts.spaceId).filter(s => s.files.length).length, 10)
  })
}
