/**
 * Resource center catalog/state tests (task-55).
 * All fixtures live under a fresh realpath'd mkdtemp directory and are removed
 * only through safeRemoveDir.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createResourceCenter, resourceCenterStateFile } from '../lib/resource-center.js'
import { resourceId, KIND_MODES } from '../lib/resource-inventory.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = path.resolve(here, '..')
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-next-catalog-')))
let cleaned = false
function cleanup() {
  if (cleaned) return
  cleaned = true
  try { safeRemoveDir(root) } catch (error) { console.error('cleanup failed', error); process.exitCode = 1 }
}
process.on('exit', cleanup)
const libraryUrl = pathToFileURL(path.join(libRoot, 'lib', 'resource-center.js')).href

const S = {
  token: ['sk', 'live', 'TOPSECRET', '1234567890abcdef'].join('-'),
  bearer: ['Bearer', 'VERY_SECRET_BEARER_777'].join(' '),
  apiKey: ['APIKEY', 'SUPER_SECRET_998877'].join('_'),
  header: 'HEADER_SECRET_AUTHORIZATION_6655',
  normalArg: 'NORMAL_MCP_SECRET_ARG_4242',
  isolatedArg: 'ISOLATED_MCP_SECRET_ARG_3131',
  poolArg: 'POOL_MCP_SECRET_ARG_2020',
  promptText: 'PROMPT_BODY_SECRET_SHOULD_NOT_BE_LISTED',
  path: 'C:\\Users\\private-vault\\secret.txt',
}

let checks = 0
const passed = []
function assert(condition, message) {
  checks++
  if (!condition) throw new Error(`assertion failed: ${message}`)
  return condition
}
function equal(actual, expected, message) {
  return assert(actual === expected, `${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`)
}
function section(name, fn) {
  try {
    fn()
    passed.push(name)
    console.log(`ok - ${name}`)
  } catch (error) {
    console.error(`FAIL - ${name}`)
    console.error(error?.stack || error)
    throw error
  }
}

function write(rel, data) {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return file
}
function mkdir(rel) { fs.mkdirSync(path.join(root, rel), { recursive: true }) }

function createRegistry(records, enabledTools = []) {
  const list = [...records]
  return {
    records: list,
    enabledTools: [...enabledTools],
    list({ includeArchived = true } = {}) { return list.filter(r => includeArchived || !r.archived) },
    get(id) { return list.find(r => r.id === id) || null },
    getMainEnabledLocalTools() { return [...this.enabledTools] },
    setMainEnabledLocalTools(names) { this.enabledTools = [...names] },
  }
}

// ---------------------------------------------------------------------------
// Fixtures: real main desktop profile + a normal workspace + an isolated one.

mkdir('projects/normal')
mkdir('projects/isolated')

// Main plugins.
write('profiles/desktop/node_modules/@fixture/main-plugin/package.json', { name: '@fixture/main-plugin', version: '2.3.4', description: 'Safe main plugin' })
write('profiles/desktop/node_modules/main-local-plugin/package.json', { name: 'main-local-plugin', version: '1.0.0', description: `Leaks api_key=${S.apiKey} and ${S.path}` })
write('profiles/desktop/node_modules/main-disabled-plugin/package.json', { name: 'main-disabled-plugin', version: '0.9.0', description: 'Disabled but catalogued' })
write('profiles/desktop/node_modules/dup-plugin/package.json', { name: 'dup-plugin', version: '1.0.0', description: 'Main duplicate' })
write('profiles/desktop/package.json', {
  name: 'fixture-desktop', private: true,
  dependencies: {
    '@fixture/main-plugin': '2.3.4', 'main-local-plugin': '1.0.0',
    'main-disabled-plugin': '0.9.0', 'dup-plugin': '1.0.0',
  },
  dsh: { profile: { bundles: ['@fixture/main-plugin', 'main-local-plugin', 'dup-plugin'] } },
})

// Main cordis.patch.yml: MCP rows + model providers (all with raw secrets that must stay private).
write('profiles/desktop/cordis.patch.yml', [
  '- insert:',
  '    - id: mcp-server-main-mcp',
  "      name: '@deepseek-ai/dsh-mcp-manager/server'",
  '      config:',
  '        serverName: main-mcp',
  '        transport: stdio',
  '        command: node',
  '        args:',
  `          - ${JSON.stringify(S.normalArg)}`,
  '        env:',
  `          API_KEY: ${JSON.stringify(S.apiKey)}`,
  '    - id: mcp-server-main-off',
  "      name: '@deepseek-ai/dsh-mcp-manager/server'",
  '      config:',
  '        serverName: main-off',
  '        transport: streamable-http',
  `        url: ${JSON.stringify(`https://user:pass@example.invalid/mcp?token=${S.header}`)}`,
  '- id: mcp-server-main-off',
  '  disabled: true',
  '- id: mcp-server-main-mcp',
  '  config:',
  '    headers:',
  `      Authorization: ${JSON.stringify(S.bearer)}`,
  '- id: llm-pi-ai',
  "  name: '@deepseek-ai/dsh-llm-pi-ai'",
  '  config:',
  '    providers:',
  '      fixture-provider:',
  '        displayName: Fixture Provider',
  `        apiKeyEnv: ${JSON.stringify(S.apiKey)}`,
  `        baseURL: ${JSON.stringify(S.path)}`,
  '        headers:',
  `          Authorization: ${JSON.stringify(S.bearer)}`,
  '        models:',
  '          - id: model-a',
  '            name: Model A',
  '            description: Safe model',
  '          - id: model-secret',
  `            name: ${JSON.stringify(S.token)}`,
  `            description: ${JSON.stringify(`password=${S.apiKey}`)}`,
  '- id: llm-deepseek',
  "  name: '@deepseek-ai/dsh-llm-deepseek-api-key'",
  '  config:',
  '    models:',
  '      - id: deepseek-chat',
  '        name: DeepSeek Chat',
  '',
].join('\n'))

// Main skills.
write('skills/main-skill/SKILL.md', ['---', 'name: main-skill', 'description: Main skill description', '---', '', '# Main skill', ''].join('\n'))
write('skills/secret-skill/SKILL.md', ['---', 'name: secret-skill', `description: "Use api_key=${S.apiKey}"`, '---', '', 'Body', ''].join('\n'))

// Main local tools.
write('plugin-data/dsh-isolated-workspaces/tools/main_tool.mjs', `export default { name: 'main_tool', description: '${S.token}', execute() { return { ok: true } } }\n`)
write('plugin-data/dsh-isolated-workspaces/tools/disabled_tool.mjs', 'export default { name: \'disabled_tool\', execute() { return { ok: true } } }\n')

// Main presets & prompts (prompt bodies must never be projected).
write('.agent-presets/presets.json', { presets: [{ id: 'main-preset', name: 'Main Preset', description: 'Safe preset description' }] })
write('plugin-data/dsh-prompt-palette/prompts.json', { version: 1, nextId: 6, items: [{ n: 5, name: 'Main Prompt', description: 'Safe prompt description', text: S.promptText }] })

// Normal workspace.
const normalRecord = {
  id: 'ws-normal-1', name: 'Normal', primaryDir: path.join(root, 'projects', 'normal'), extraDirs: [],
  isolationMode: 'normal', archived: false,
  plugins: ['@fixture/main-plugin', 'dup-plugin'],
  allowedSkills: ['main-skill', 'secret-skill'],
  allowedLocalTools: ['main_tool', 'copy_tool'],
  allowedGroups: ['mcp:main-mcp'],
  models: { allowed: ['fixture-provider/model-a', 'fixture/space-model'], customProviders: [{ id: 'fixture', models: [{ id: 'space-model' }, { id: 'extra-model' }] }] },
}
write('workspaces/ws-normal-1/profiles/web/package.json', {
  name: 'fixture-normal', private: true,
  dependencies: {
    '@fixture/main-plugin': '2.3.4', 'main-copy-plugin': '1.0.0',
    'dup-plugin': 'file:../private-plugins/dup-plugin', 'normal-only-plugin': 'file:../private-plugins/normal-only-plugin',
  },
  dsh: { profile: { bundles: ['@fixture/main-plugin', 'main-copy-plugin', 'dup-plugin', 'normal-only-plugin'] } },
  dshPrivatePlugins: { 'dup-plugin': 'hash-dup', 'normal-only-plugin': 'hash-normal' },
})
write('workspaces/ws-normal-1/profiles/web/manifest.json', {
  spaceId: 'ws-normal-1', managedBundles: ['@fixture/main-plugin', 'main-copy-plugin'],
  managedWhitelistMcpServers: ['main-mcp'], mirroredMainMcpServers: ['main-mcp'],
})
write('workspaces/ws-normal-1/profiles/web/private-plugins/dup-plugin/package.json', { name: 'dup-plugin', version: '2.0.0', description: 'Normal own duplicate' })
write('workspaces/ws-normal-1/profiles/web/private-plugins/normal-only-plugin/package.json', { name: 'normal-only-plugin', version: '3.1.0', description: 'Normal own plugin' })
write('workspaces/ws-normal-1/profiles/web/cordis.patch.yml', [
  '- insert:',
  '    - id: mcp-server-normal-mcp',
  "      name: '@deepseek-ai/dsh-mcp-manager/server'",
  '      config:',
  '        serverName: normal-mcp',
  '        transport: stdio',
  '        command: node',
  `        args: [${JSON.stringify(S.normalArg)}]`,
  '    - id: mcp-server-main-mcp',
  "      name: '@deepseek-ai/dsh-mcp-manager/server'",
  '      config:',
  '        serverName: main-mcp',
  '        transport: stdio',
  '        command: node',
  '',
].join('\n'))
write('workspaces/ws-normal-1/.agents/skills/normal-skill/SKILL.md', ['---', 'name: normal-skill', 'description: Normal private skill description', '---', '', 'Body', ''].join('\n'))
write('workspaces/ws-normal-1/skills/normal-root-skill/SKILL.md', ['---', 'name: normal-root-skill', 'description: Normal root skill description', '---', '', 'Body', ''].join('\n'))
write('workspaces/ws-normal-1/private-tools/spacejs_normal.mjs', 'export default { name: \'spacejs_normal\', execute() { return { ok: true } } }\n')
write('workspaces/ws-normal-1/local-tools/copy_tool.mjs', 'export default { name: \'copy_tool\', execute() { return { ok: true } } }\n')
write('workspaces/ws-normal-1/.agent-presets/presets.json', { presets: [{ id: 'normal-preset', name: 'Normal Preset', description: 'Normal preset' }] })
write('workspaces/ws-normal-1/plugin-data/dsh-prompt-palette/prompts.json', { version: 1, items: [{ n: 7, name: 'Normal Prompt', text: S.promptText }] })

// Isolated workspace.
const isolatedRecord = {
  id: 'ws-isolated-1', name: 'Isolated', primaryDir: path.join(root, 'projects', 'isolated'), extraDirs: [],
  isolationMode: 'isolated', archived: false,
  plugins: [], allowedSkills: [], allowedLocalTools: ['isolated-copy'], allowedGroups: [],
  models: { allowed: ['isolated-prov/model-x'], customProviders: [] },
}
write('workspaces/ws-isolated-1/profiles/web/package.json', {
  name: 'fixture-isolated', private: true,
  dependencies: { '@fixture/main-plugin': '2.3.4', 'isolated-plugin': 'file:../private-plugins/isolated-plugin' },
  dsh: { profile: { bundles: ['@fixture/main-plugin', 'isolated-plugin'] } },
  dshPrivatePlugins: { 'isolated-plugin': 'hash-isolated' },
})
write('workspaces/ws-isolated-1/profiles/web/manifest.json', {
  spaceId: 'ws-isolated-1', managedBundles: ['@fixture/main-plugin'],
  managedWhitelistMcpServers: ['main-mcp'], mirroredMainMcpServers: ['main-mcp'],
})
write('workspaces/ws-isolated-1/profiles/web/private-plugins/isolated-plugin/package.json', { name: 'isolated-plugin', version: '4.0.0', description: 'Isolated own plugin' })
write('workspaces/ws-isolated-1/profiles/web/cordis.patch.yml', [
  '- insert:',
  '    - id: mcp-server-isolated-mcp',
  "      name: '@deepseek-ai/dsh-mcp-manager/server'",
  '      config:',
  '        serverName: isolated-mcp',
  '        transport: stdio',
  '        command: node',
  `        args: [${JSON.stringify(S.isolatedArg)}]`,
  '    - id: mcp-server-main-mcp',
  "      name: '@deepseek-ai/dsh-mcp-manager/server'",
  '      config:',
  '        serverName: main-mcp',
  '        transport: stdio',
  '        command: node',
  '',
].join('\n'))
write('workspaces/ws-isolated-1/.agents/skills/isolated-skill/SKILL.md', ['---', 'name: isolated-skill', 'description: Isolated private skill', '---', '', 'Body', ''].join('\n'))
write('workspaces/ws-isolated-1/private-tools/spacejs_isolated.mjs', 'export default { name: \'spacejs_isolated\', execute() { return { ok: true } } }\n')
write('workspaces/ws-isolated-1/local-tools/isolated-copy.mjs', 'export default { name: \'isolated-copy\', execute() { return { ok: true } } }\n')
write('workspaces/ws-isolated-1/.agent-presets/presets.json', { presets: [{ id: 'isolated-preset', name: 'Isolated Preset', description: 'Isolated preset' }] })
write('workspaces/ws-isolated-1/plugin-data/dsh-prompt-palette/prompts.json', { version: 1, items: [{ n: 9, name: 'Isolated Prompt', text: S.promptText }] })

const registry = createRegistry([normalRecord, isolatedRecord], ['main_tool'])
const center = createResourceCenter({ registry, mainHome: root })
const rows0 = center.list({ human: true })
const allJson = JSON.stringify(rows0)
const find = id => rows0.find(r => r.id === id)

// ---------------------------------------------------------------------------
// 1. Real sources & all categories.

section('main/normal/isolated sources expose all seven kinds', () => {
  assert(Array.isArray(rows0) && rows0.length > 0, 'list returns rows')
  const mainKinds = new Set(rows0.filter(r => r.sourceId === 'main').map(r => r.kind))
  const normalKinds = new Set(rows0.filter(r => r.sourceId === 'ws-normal-1').map(r => r.kind))
  const isolatedKinds = new Set(rows0.filter(r => r.sourceId === 'ws-isolated-1').map(r => r.kind))
  for (const kind of ['plugin', 'mcp', 'skill', 'tool', 'model', 'preset', 'prompt']) {
    assert(mainKinds.has(kind), `main has ${kind}`)
    assert(normalKinds.has(kind), `normal has ${kind}`)
    assert(isolatedKinds.has(kind), `isolated has ${kind}`)
  }
})

section('managed main copies in space profiles are not re-listed as space resources', () => {
  const normalPluginNames = rows0.filter(r => r.sourceId === 'ws-normal-1' && r.kind === 'plugin').map(r => r.name).sort()
  equal(JSON.stringify(normalPluginNames), JSON.stringify(['dup-plugin', 'normal-only-plugin']), 'normal own plugins only')
  const isoPluginNames = rows0.filter(r => r.sourceId === 'ws-isolated-1' && r.kind === 'plugin').map(r => r.name)
  equal(JSON.stringify(isoPluginNames), JSON.stringify(['isolated-plugin']), 'isolated own plugins only')
  const normalMcpNames = rows0.filter(r => r.sourceId === 'ws-normal-1' && r.kind === 'mcp').map(r => r.name)
  equal(JSON.stringify(normalMcpNames), JSON.stringify(['normal-mcp']), 'main-mirrored MCP excluded from space inventory')
  assert(find(resourceId('main', 'plugin', 'dup-plugin')), 'main dup-plugin row exists')
  assert(find(resourceId('ws-normal-1', 'plugin', 'dup-plugin')), 'normal dup-plugin row exists separately')
  equal(find(resourceId('main', 'plugin', 'dup-plugin')).version, '1.0.0', 'main dup version')
  equal(find(resourceId('ws-normal-1', 'plugin', 'dup-plugin')).version, '2.0.0', 'normal dup version')
})

section('rows follow the unified model and canonical mode order', () => {
  const allowedKeys = new Set(['id', 'kind', 'name', 'sourceId', 'version', 'visibility', 'enabled', 'description', 'modes', 'status', 'bindings'])
  for (const row of rows0) {
    for (const key of Object.keys(row)) assert(allowedKeys.has(key), `row ${row.id} has only whitelisted key ${key}`)
    for (const key of ['id', 'kind', 'name', 'sourceId', 'version', 'visibility', 'enabled', 'modes', 'bindings']) assert(Object.hasOwn(row, key), `row ${row.id} has ${key}`)
    assert(row.visibility === 'public' || row.visibility === 'private', `row ${row.id} visibility`)
    assert(Array.isArray(row.bindings), `row ${row.id} bindings array`)
    for (const mode of row.modes) assert(KIND_MODES[row.kind].includes(mode), `${row.kind} only advertises supported modes`)
    const canonical = ['shared', 'scoped', 'independent'].filter(m => row.modes.includes(m))
    equal(JSON.stringify(row.modes), JSON.stringify(canonical), `row ${row.id} modes order`)
    for (const binding of row.bindings) {
      for (const key of Object.keys(binding)) assert(['spaceId', 'mode', 'enabled', 'status'].includes(key), `binding key ${key}`)
    }
  }
  for (const row of rows0.filter(r => r.kind === 'mcp')) assert(!row.modes.includes('scoped'), 'MCP never advertises scoped')
})

section('scanner metadata, defaults and enabled flags are truthful', () => {
  equal(find(resourceId('main', 'plugin', '@fixture/main-plugin')).version, '2.3.4', 'main plugin version')
  equal(find(resourceId('main', 'plugin', '@fixture/main-plugin')).enabled, true, 'main plugin enabled')
  equal(find(resourceId('main', 'plugin', 'main-disabled-plugin')).enabled, false, 'disabled plugin listed disabled')
  equal(find(resourceId('main', 'mcp', 'main-mcp')).enabled, true, 'main mcp enabled')
  equal(find(resourceId('main', 'mcp', 'main-off')).enabled, false, 'main mcp top-level disabled respected')
  equal(find(resourceId('main', 'mcp', 'main-mcp')).description, 'stdio', 'mcp description is only safe transport')
  equal(find(resourceId('main', 'tool', 'main_tool')).enabled, true, 'enabled main tool')
  equal(find(resourceId('main', 'tool', 'disabled_tool')).enabled, false, 'disabled main tool')
  assert(find(resourceId('main', 'skill', 'main-skill')), 'main skill listed')
  assert(find(resourceId('main', 'model', 'fixture-provider/model-a')), 'main pi-ai model listed')
  assert(find(resourceId('main', 'model', 'fixture-provider/model-secret')), 'model with secret display metadata still listed by id')
  assert(find(resourceId('main', 'model', 'deepseek/deepseek-chat')), 'deepseek model listed')
  assert(find(resourceId('main', 'preset', 'Main Preset')), 'main preset listed')
  assert(find(resourceId('main', 'prompt', 'Main Prompt')), 'main prompt listed')
  equal(find(resourceId('ws-normal-1', 'skill', 'normal-skill')).description, 'Normal private skill description', 'normal skill description')
  assert(find(resourceId('ws-normal-1', 'skill', 'normal-root-skill')), 'normal root skills folder also scanned')
  assert(find(resourceId('ws-normal-1', 'tool', 'spacejs_normal')), 'normal private tool listed')
  equal(find(resourceId('ws-normal-1', 'tool', 'copy_tool')).enabled, true, 'normal allowed local-tool copy enabled')
  assert(find(resourceId('ws-normal-1', 'model', 'fixture/space-model')), 'normal allowed custom model listed')
  equal(find(resourceId('ws-normal-1', 'model', 'fixture/extra-model')).enabled, false, 'unallowed custom model listed disabled')
  assert(find(resourceId('ws-normal-1', 'preset', 'Normal Preset')), 'normal preset listed')
  assert(find(resourceId('ws-normal-1', 'prompt', 'Normal Prompt')), 'normal prompt listed')
  assert(find(resourceId('ws-isolated-1', 'plugin', 'isolated-plugin')), 'isolated plugin listed')
  assert(find(resourceId('ws-isolated-1', 'mcp', 'isolated-mcp')), 'isolated mcp listed')
  assert(find(resourceId('ws-isolated-1', 'tool', 'spacejs_isolated')), 'isolated private tool listed')
  assert(find(resourceId('ws-isolated-1', 'tool', 'isolated-copy')), 'isolated copied tool listed')
  assert(find(resourceId('ws-isolated-1', 'preset', 'Isolated Preset')), 'isolated preset listed')
  // Default visibility policy: main always public, normal public, isolated private.
  for (const row of rows0.filter(r => r.sourceId === 'main')) equal(row.visibility, 'public', `main ${row.id} public`)
  for (const row of rows0.filter(r => r.sourceId === 'ws-normal-1')) equal(row.visibility, 'public', `normal ${row.id} public by default`)
  for (const row of rows0.filter(r => r.sourceId === 'ws-isolated-1')) equal(row.visibility, 'private', `isolated ${row.id} private by default`)
})

section('public projection never contains raw secrets, config or prompt bodies', () => {
  const forbidden = [
    S.token, S.bearer.replace('Bearer ', ''), S.apiKey, S.header, S.normalArg, S.isolatedArg,
    'user:pass@example.invalid', 'private-vault', S.promptText, 'fixture-desktop', 'apiKeyEnv', 'baseURL', 'serverName',
  ]
  for (const value of forbidden) assert(!allJson.includes(value), `list output must not include ${value}`)
  equal(find(resourceId('main', 'plugin', 'main-local-plugin')).description, undefined, 'sensitive plugin description dropped')
  equal(find(resourceId('main', 'skill', 'secret-skill')).description, undefined, 'sensitive skill description dropped')
  equal(find(resourceId('main', 'model', 'fixture-provider/model-secret')).description, undefined, 'sensitive model description dropped')
  const mainPrompt = find(resourceId('main', 'prompt', 'Main Prompt'))
  equal(mainPrompt.description, 'Safe prompt description', 'safe prompt description kept')
  for (const row of rows0) {
    const json = JSON.stringify(row)
    for (const value of forbidden) assert(!json.includes(value), `row ${row.id} must not include secret ${value}`)
  }
})

// ---------------------------------------------------------------------------
// 2. Visibility rules.

section('visibility overrides: explicit private wins, isolated can be opened, main is always shared', () => {
  const normalSkill = resourceId('ws-normal-1', 'skill', 'normal-skill')
  let res = center.apply({ action: 'visibility', id: normalSkill, visibility: 'private' })
  assert(res.ok, 'set normal resource private')
  equal(res.row.visibility, 'private', 'override reflected')
  equal(center.get(normalSkill).visibility, 'private', 'explicit private persists across rescan')
  res = center.apply({ action: 'visibility', id: normalSkill, visibility: 'public' })
  assert(res.ok && res.row.visibility === 'public', 'visibility can be changed back to public')
  res = center.apply({ action: 'visibility', id: normalSkill, visibility: 'private' })
  assert(res.ok, 'make explicit private again for publish test')

  const isoSkill = resourceId('ws-isolated-1', 'skill', 'isolated-skill')
  equal(center.get(isoSkill).visibility, 'private', 'isolated default private')
  res = center.apply({ action: 'visibility', id: isoSkill, visibility: 'public' })
  assert(res.ok && res.row.visibility === 'public', 'isolated resource explicitly opened')
  res = center.apply({ action: 'visibility', id: isoSkill, visibility: 'private' })
  assert(res.ok && res.row.visibility === 'private', 'isolated resource made private again')

  const mainPlugin = resourceId('main', 'plugin', '@fixture/main-plugin')
  res = center.apply({ action: 'visibility', id: mainPlugin, visibility: 'private' })
  assert(!res.ok && res.code === 'forbidden', 'main cannot be private')
  equal(center.get(mainPlugin).visibility, 'public', 'main stays public')
  res = center.apply({ action: 'visibility', id: mainPlugin, visibility: 'bogus' })
  assert(!res.ok && res.code === 'invalid-argument', 'invalid visibility rejected')
})

// ---------------------------------------------------------------------------
// 3. Bindings, modes, confirmation, same-name separation.

const mainSkillId = resourceId('main', 'skill', 'main-skill')
const mainPluginId = resourceId('main', 'plugin', '@fixture/main-plugin')
const mainMcpId = resourceId('main', 'mcp', 'main-mcp')
const isoSkillId = resourceId('ws-isolated-1', 'skill', 'isolated-skill')
const normalDupId = resourceId('ws-normal-1', 'plugin', 'dup-plugin')
const mainDupId = resourceId('main', 'plugin', 'dup-plugin')

section('bindings validate target and isolation even with confirmation', () => {
  let res = center.apply({ action: 'bind', id: mainSkillId, targetId: 'ws-missing', mode: 'shared' })
  assert(!res.ok && res.code === 'not-found', 'missing target rejected')

  res = center.apply({ action: 'bind', id: resourceId('ws-normal-1', 'skill', 'normal-skill'), targetId: 'ws-normal-1', mode: 'shared' })
  assert(!res.ok && res.code === 'conflict', 'cannot bind a source resource to its own workspace')

  res = center.apply({ action: 'bind', id: mainSkillId, targetId: 'ws-isolated-1', mode: 'shared' })
  assert(!res.ok && res.code === 'unsupported-mode', 'isolated shared is not an available tier')
  equal(center.get(mainSkillId).bindings.some(b => b.spaceId === 'ws-isolated-1'), false, 'unconfirmed bind did not mutate state')

  res = center.apply({ action: 'bind', id: mainSkillId, targetId: 'ws-isolated-1', mode: 'shared', confirmed: true })
  assert(!res.ok && res.code==='unsupported-mode', 'confirmation does not override isolation')
  equal(center.get(mainSkillId).bindings.some(b=>b.spaceId==='ws-isolated-1'),false,'confirmed refusal did not mutate state')
  res = center.apply({action:'bind',id:mainSkillId,targetId:'ws-isolated-1',mode:'independent'})
  assert(res.ok,'isolated independent copy accepted')
  let binding = res.row.bindings.find(b => b.spaceId === 'ws-isolated-1')
  assert(binding && binding.mode === 'independent' && binding.enabled === true && binding.status === 'active', 'binding projected active')

  res = center.apply({ action: 'bind', id: mainSkillId, targetId: 'ws-isolated-1', mode: 'scoped' })
  assert(!res.ok && res.code === 'unsupported-mode', 'skill scoped not supported')

  res = center.apply({ action: 'bind', id: mainSkillId, targetId: 'ws-normal-1', mode: 'independent' })
  assert(res.ok, 'normal independent needs no confirmation')

  res = center.apply({ action: 'bind', id: mainMcpId, targetId: 'ws-isolated-1', mode: 'scoped', confirmed: true })
  assert(!res.ok && res.code === 'unsupported-mode', 'MCP scoped explicitly unsupported')

  res = center.apply({ action: 'bind', id: mainPluginId, targetId: 'ws-isolated-1', mode: 'scoped' })
  assert(!res.ok && res.code === 'unsupported-mode', 'isolated scoped is unavailable')
  res = center.apply({ action: 'bind', id: mainPluginId, targetId: 'ws-isolated-1', mode: 'scoped', confirmed: true })
  assert(!res.ok && res.code==='unsupported-mode', 'confirmed scoped plugin rejected')
  assert(!center.get(mainPluginId).bindings.some(b=>b.spaceId==='ws-isolated-1'), 'no plugin grant after rejection')

  res = center.apply({ action: 'bind', id: mainSkillId, targetId: 'ws-normal-1', mode: 'bogus' })
  assert(!res.ok && res.code === 'invalid-argument', 'unknown mode rejected')

  res = center.apply({ action: 'bind', id: resourceId('ws-normal-1', 'skill', 'normal-skill'), targetId: 'ws-isolated-1', mode: 'independent' })
  assert(!res.ok && res.code === 'forbidden', 'private source resource cannot be bound elsewhere')
})

section('legacy allowlist bindings are shown and can be unbound without reappearing', () => {
  const derivedSkillId = resourceId('main', 'skill', 'secret-skill')
  let row = center.get(derivedSkillId)
  const derived = row.bindings.find(b => b.spaceId === 'ws-normal-1')
  assert(derived && derived.mode === 'shared' && derived.enabled === true && derived.status === 'active', 'main skill derived binding from allowedSkills')
  let res = center.apply({ action: 'unbind', id: derivedSkillId, targetId: 'ws-normal-1' })
  assert(res.ok, 'derived binding can be unbound')
  row = center.get(derivedSkillId)
  assert(!row.bindings.some(b => b.spaceId === 'ws-normal-1'), 'tombstone hides derived binding after rescan')
  let decision = center.internal.bindingDecision({ id: derivedSkillId, spaceId: 'ws-normal-1' })
  assert(decision.ok && decision.removed === true && decision.state === 'removed', 'internal decision exposes removed tombstone')
  res = center.apply({ action: 'bind', id: derivedSkillId, targetId: 'ws-normal-1', mode: 'shared' })
  assert(res.ok, 'can explicitly bind again')
  row = center.get(derivedSkillId)
  assert(row.bindings.some(b => b.spaceId === 'ws-normal-1' && b.mode === 'shared'), 'explicit binding visible')
  decision = center.internal.bindingDecision({ name: 'secret-skill', kind: 'skill', sourceId: 'main', spaceId: 'ws-normal-1' })
  assert(decision.ok && decision.explicit === true && decision.mode === 'shared' && decision.enabled === true && decision.status === 'active', 'internal decision resolves explicit binding by name')
  decision = center.internal.bindingState({ id: mainPluginId, spaceId: 'ws-normal-1' })
  assert(decision.ok && decision.derived === true && decision.mode === 'shared' && decision.status === 'active', 'internal decision reports derived binding')
  decision = center.internal.bindingDecision({ id: mainPluginId, spaceId: 'ws-never' })
  assert(decision.ok && decision.state === 'none' && !decision.removed && !decision.explicit && !decision.derived, 'internal decision reports none')
  // Plugin and MCP derived bindings.
  const plugin = center.get(mainPluginId)
  const pbind = plugin.bindings.find(b => b.spaceId === 'ws-normal-1')
  assert(pbind && pbind.mode === 'shared' && pbind.status === 'active', 'main plugin binding from workspace plugins list')
  const mcp = center.get(mainMcpId)
  const mbind = mcp.bindings.find(b => b.spaceId === 'ws-normal-1')
  assert(mbind && mbind.mode === 'shared' && mbind.status === 'active', 'main mcp binding from allowedGroups')
})

section('same-name resources stay separate across sources and bindings are per-row', () => {
  assert(mainDupId !== normalDupId, 'ids differ by source')
  const res = center.apply({ action: 'bind', id: normalDupId, targetId: 'ws-isolated-1', mode: 'independent' })
  assert(res.ok, 'bind normal duplicate to isolated')
  const mainRow = center.get(mainDupId)
  const normalRow = center.get(normalDupId)
  assert(!mainRow.bindings.some(b => b.spaceId === 'ws-isolated-1' && b.mode === 'independent'), 'binding one source row does not touch the other')
  assert(normalRow.bindings.some(b => b.spaceId === 'ws-isolated-1' && b.mode === 'independent'), 'normal duplicate has its own binding')
  const mainPluginRow = center.get(mainPluginId)
  const normalDerived = mainPluginRow.bindings.find(b => b.spaceId === 'ws-normal-1' && b.mode === 'shared')
  assert(normalDerived, 'main plugin duplicate binding only on main source')
})

// ---------------------------------------------------------------------------
// 4. Pool ownership, explicit private, raw payload isolation, retention/removal.

section('publish snapshots live resources; pool entries are independent rows', () => {
  let res = center.apply({ action: 'publish', id: mainPluginId, description: 'Snapshot copy' })
  assert(res.ok && res.id === 'pool:plugin:%40fixture%2Fmain-plugin', 'publish main plugin to pool id')
  let row = center.get(res.id)
  assert(row && row.sourceId === 'pool' && row.kind === 'plugin' && row.name === '@fixture/main-plugin', 'pool row identity')
  equal(row.version, '2.3.4', 'pool entry keeps source version')
  equal(row.visibility, 'public', 'pool publish default public')
  equal(row.description, 'Snapshot copy', 'safe description accepted')
  assert(center.get(mainPluginId), 'source row remains alongside pool row')
  equal(center.list().filter(r => r.kind === 'plugin' && r.name === '@fixture/main-plugin').length, 2, 'same name main + pool both listed')

  res = center.apply({ action: 'publish', id: mainSkillId })
  assert(res.ok && res.id === 'pool:skill:main-skill', 'publish main skill')
  equal(center.get('pool:skill:main-skill').version, '', 'unknown source version is not fabricated')

  // Pool namespace has one entry per kind+name: a different source cannot overwrite it.
  res = center.apply({ action: 'publish', id: mainDupId })
  assert(res.ok && res.id === 'pool:plugin:dup-plugin', 'publish main duplicate first')
  let conflict = center.apply({ action: 'publish', id: normalDupId })
  assert(!conflict.ok && conflict.code === 'conflict', 'same-name publish from another source is rejected instead of overwriting')
  equal(center.internal.getPoolEntry('pool:plugin:dup-plugin').originSourceId, 'main', 'original pool owner retained after conflict')
  // Clean this temporary pool entry so the uninstall-retention section can publish its own copy.
  res = center.apply({ action: 'remove', id: 'pool:plugin:dup-plugin' })
  assert(res.ok, 'unreferenced duplicate pool entry removed')

  res = center.apply({ action: 'publish', id: mainMcpId })
  assert(res.ok && res.id === 'pool:mcp:main-mcp', 'publish main mcp')
  const cfg = center.internal.mcpConfig({ id: res.id })
  assert(cfg.ok && cfg.config.command === 'node' && cfg.config.env.API_KEY === S.apiKey && cfg.config.headers.Authorization === S.bearer, 'host-internal MCP config captured raw')
  const pub = JSON.stringify(center.list({ human: true }))
  assert(!pub.includes(S.apiKey) && !pub.includes(S.bearer) && !pub.includes(S.normalArg), 'published raw config never enters public listing')
  const internalEntry = center.internal.getPoolEntry(res.id)
  assert(internalEntry && internalEntry.payload.config.env.API_KEY === S.apiKey, 'internal pool entry exposes payload only to host code')
})

section('explicit private takes priority on publish and survives republish', () => {
  const normalSkillId = resourceId('ws-normal-1', 'skill', 'normal-skill')
  let res = center.apply({ action: 'publish', id: normalSkillId })
  assert(res.ok && res.id === 'pool:skill:normal-skill', 'publish explicitly-private source resource')
  equal(res.row.visibility, 'private', 'explicit source private carried into pool entry')
  assert(!center.list({ human: false }).some(r => r.id === res.id), 'private pool entry hidden from AI/default listing')
  assert(!center.get(res.id, { human: false }), 'get default hides private pool entry')
  assert(center.get(res.id, { human: true }), 'human management listing sees private pool entry')

  // Republish without visibility must not flip explicit private to public.
  res = center.apply({ action: 'publish', id: normalSkillId, description: 'Updated' })
  assert(res.ok && res.row.visibility === 'private', 'republish keeps explicit private')
  res = center.apply({ action: 'publish', id: normalSkillId, visibility: 'private' })
  assert(res.ok && res.row.visibility === 'private', 'explicit private param')

  res = center.apply({ action: 'visibility', id: res.id, visibility: 'public' })
  assert(res.ok && res.row.visibility === 'public', 'pool entry visibility can be made public')
  assert(center.get(res.id), 'public pool entry visible again')
  // Source's own explicit private override is unchanged.
  equal(center.get(normalSkillId).visibility, 'private', 'source override unaffected by pool visibility')
})

section('independent pool resources validate metadata and strip secret data', () => {
  const res = center.apply({
    action: 'publish',
    resource: {
      kind: 'mcp', name: 'pool-mcp', version: '4.2.0',
      description: `pool tool api_key=${S.apiKey}`,
      modes: ['scoped', 'shared', 'bogus', 'independent'],
      mcpConfig: { serverName: 'pool-mcp', transport: 'stdio', command: 'node', args: [S.poolArg], env: { TOKEN: S.apiKey } },
      poolId: 'pool:mcp:pool-mcp', snapshotId: 'snap-secret-ref-1', digest: 'digest-ref-1', asset: { file: 'opaque-asset-ref' },
    },
  })
  assert(res.ok && res.id === 'pool:mcp:pool-mcp', 'independent pool entry created')
  equal(JSON.stringify(res.row.modes), JSON.stringify(['shared', 'independent']), 'unsupported scoped/bogus modes removed')
  equal(res.row.description, undefined, 'sensitive description dropped')
  equal(res.row.version, '4.2.0', 'version kept')
  const json = JSON.stringify(center.list({ human: true })) + JSON.stringify(center.get(res.id, { human: true }))
  for (const value of [S.apiKey, S.poolArg, 'snap-secret-ref-1', 'digest-ref-1', 'opaque-asset-ref']) assert(!json.includes(value), `public row hides ${value}`)
  const internal = center.internal.getPoolEntry(res.id)
  assert(internal.snapshotId === 'snap-secret-ref-1' && internal.digest === 'digest-ref-1' && internal.asset.file === 'opaque-asset-ref', 'snapshot refs kept internally')
  assert(internal.payload.mcpConfig.env.TOKEN === S.apiKey, 'raw mcp config kept internally')
  const cfg = center.internal.mcpConfig({ id: res.id })
  assert(cfg.ok && cfg.config.args[0] === S.poolArg, 'internal mcpConfig returns raw pool config')

  const bad = center.apply({ action: 'publish', resource: { kind: 'mcp', name: 'bad', version: '1.0.0', modes: ['scoped'] } })
  assert(bad.ok, 'publishing with only unsupported requested mode falls back to real capabilities')
  equal(JSON.stringify(bad.row.modes), JSON.stringify(['shared', 'independent']), 'MCP scoped never fabricated')
  const invalid = center.apply({ action: 'publish', resource: { kind: 'nonsense', name: 'x' } })
  assert(!invalid.ok && invalid.code === 'invalid-argument', 'unknown kind rejected')
  const badName = center.apply({ action: 'publish', resource: { kind: 'skill', name: '  ', version: '1.0.0' } })
  assert(!badName.ok && badName.code === 'invalid-argument', 'blank name rejected')
})

section('pool bindings, private restriction, reference check and removal', () => {
  let res = center.apply({ action: 'bind', id: 'pool:mcp:pool-mcp', targetId: 'ws-normal-1', mode: 'scoped' })
  assert(!res.ok && res.code === 'unsupported-mode', 'pool mcp scoped rejected')
  res = center.apply({ action: 'bind', id: 'pool:mcp:pool-mcp', targetId: 'ws-normal-1', mode: 'shared' })
  assert(res.ok && res.row.bindings.some(b => b.spaceId === 'ws-normal-1' && b.status === 'active'), 'pool bind works')

  const privatePool = 'pool:skill:normal-skill'
  let privateRes = center.apply({ action: 'visibility', id: privatePool, visibility: 'private' })
  assert(privateRes.ok, 'set pool private')
  res = center.apply({ action: 'bind', id: privatePool, targetId: 'ws-isolated-1', mode: 'independent' })
  assert(!res.ok && res.code === 'forbidden', 'private pool entry cannot bind')
  res = center.apply({ action: 'visibility', id: privatePool, visibility: 'public' })
  assert(res.ok, 'reopen pool entry')

  // Deleting a live source entry through remove is forbidden.
  res = center.apply({ action: 'remove', id: normalDupId })
  assert(!res.ok && res.code === 'forbidden', 'live source row cannot be removed via center')

  // Remove blocked while bound.
  res = center.apply({ action: 'remove', id: 'pool:mcp:pool-mcp' })
  assert(!res.ok && res.code === 'in-use' && res.bindings.length === 1 && res.bindings[0].spaceId === 'ws-normal-1', 'referenced pool entry cannot be removed')
  res = center.apply({ action: 'unbind', id: 'pool:mcp:pool-mcp', targetId: 'ws-normal-1' })
  assert(res.ok, 'unbind pool entry')
  res = center.apply({ action: 'remove', id: 'pool:mcp:pool-mcp' })
  assert(res.ok && res.removed === true, 'unreferenced pool entry removed')
  equal(center.get('pool:mcp:pool-mcp', { human: true }), null, 'removed pool entry gone')
  equal(center.internal.getPoolEntry('pool:mcp:pool-mcp'), null, 'removed pool internal gone')
})

section('pool entries survive source uninstall; pool disable pauses and needs manual resume', () => {
  const target = mainDupId
  let res = center.apply({ action: 'publish', id: target })
  const poolId = res.id
  assert(poolId === 'pool:plugin:dup-plugin', 'pool id for dup-plugin')
  equal(res.row.version, '1.0.0', 'pool copy version before uninstall')

  // Simulate main uninstall of dup-plugin: remove from bundles/dependencies and metadata.
  const pkgPath = path.join(root, 'profiles/desktop/package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(n => n !== 'dup-plugin')
  delete pkg.dependencies['dup-plugin']
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2))
  fs.rmSync(path.join(root, 'profiles/desktop/node_modules/dup-plugin'), { recursive: true, force: true })

  equal(center.get(target), null, 'uninstalled main source row disappears')
  const poolRow = center.get(poolId)
  assert(poolRow && poolRow.sourceId === 'pool' && poolRow.version === '1.0.0' && poolRow.name === 'dup-plugin', 'pool-owned copy retained after source uninstall')
  assert(center.internal.getPoolEntry(poolId).originSourceId === 'main', 'internal origin retained after uninstall')

  // An independent copy must keep its own switch even while the source is off.
  res = center.apply({ action: 'bind', id: poolId, targetId: 'ws-normal-1', mode: 'independent' })
  assert(res.ok, 'bind retained pool entry')
  res = center.apply({ action: 'enable', id: poolId, enabled: false })
  assert(res.ok && res.row.enabled === false && res.row.status === 'offline', 'pool disable takes effect')
  let binding = res.row.bindings.find(b => b.spaceId === 'ws-normal-1')
  assert(binding.enabled === true && binding.status === 'active', 'pool disable leaves the independent copy running')
  res = center.apply({ action: 'enable', id: poolId, enabled: true })
  assert(res.ok && res.row.enabled === true && res.row.status === 'available', 'pool re-enable works')
  binding = res.row.bindings.find(b => b.spaceId === 'ws-normal-1')
  assert(binding.enabled === true && binding.status === 'active', 'independent binding unchanged after restore')
  res = center.apply({ action: 'enable', id: poolId, targetId: 'ws-normal-1', enabled: true })
  assert(res.ok, 'manual binding resume')
  binding = res.row.bindings.find(b => b.spaceId === 'ws-normal-1')
  assert(binding.enabled === true && binding.status === 'active', 'binding active after manual resume')
  res = center.apply({ action: 'enable', id: poolId, targetId: 'ws-normal-1', enabled: false })
  assert(res.ok && res.row.bindings.find(b => b.spaceId === 'ws-normal-1').status === 'paused', 'manual binding pause')
})

// ---------------------------------------------------------------------------
// 5. Source switch cascade and manual reconnect.

section('source switch pauses shared bindings only; restoring source does not auto-resume', () => {
  let res = center.apply({action:'bind',id:mainSkillId,targetId:'ws-normal-1',mode:'shared'})
  assert(res.ok, 'normal attachment changed to shared')
  res = center.apply({ action: 'source', id: mainSkillId, enabled: false })
  assert(res.ok && res.row.enabled === false && res.row.status === 'offline', 'source-off row reflects offline')
  const selected = id=>res.row.bindings.find(b=>b.spaceId===id)
  assert(!selected('ws-normal-1').enabled && selected('ws-normal-1').status==='offline','shared binding offline')
  assert(selected('ws-isolated-1').enabled && selected('ws-isolated-1').status==='active','independent copy remains active')
  res = center.apply({ action: 'source', id: mainSkillId, enabled: true })
  assert(res.ok && res.row.enabled === true, 'source restored')
  assert(!selected('ws-normal-1').enabled && selected('ws-normal-1').status==='paused','shared binding waits for explicit resume')
  assert(selected('ws-isolated-1').enabled && selected('ws-isolated-1').status==='active','independent copy still active')
  res = center.apply({action:'enable',id:mainSkillId,targetId:'ws-isolated-1',enabled:false})
  assert(res.ok && !selected('ws-isolated-1').enabled,'independent switch works locally')
  res = center.apply({ action: 'enable', id: mainSkillId, targetId: 'ws-normal-1', enabled: true })
  assert(res.ok && selected('ws-normal-1').status === 'active', 'manual reconnect works')
  equal(selected('ws-isolated-1').enabled, false, 'other binding remains paused')
})

section('whole-source switch does not disable independent plugin copies', () => {
  const normalDup = resourceId('ws-normal-1', 'plugin', 'dup-plugin')
  let res = center.apply({ action: 'source', sourceId: 'ws-normal-1', enabled: false })
  assert(res.ok && res.sourceId === 'ws-normal-1' && res.enabled === false, 'source-level disable accepted')
  let row = center.get(normalDup, { human: true })
  assert(row && row.enabled === false && row.status === 'offline', 'rows of switched-off source show offline')
  let binding = row.bindings.find(b => b.spaceId === 'ws-isolated-1')
  assert(binding && binding.mode==='independent' && binding.enabled && binding.status==='active', 'independent plugin remains active while source is off')
  res = center.apply({ action: 'source', sourceId: 'ws-normal-1', enabled: true })
  assert(res.ok, 'source-level re-enable accepted')
  row = center.get(normalDup, { human: true })
  assert(row.enabled === true && row.status === 'available', 'source rows available again')
  binding = row.bindings.find(b => b.spaceId === 'ws-isolated-1')
  assert(binding && binding.enabled && binding.status==='active', 'independent plugin retains its own setting')
  res = center.apply({ action: 'enable', id: normalDup, targetId: 'ws-isolated-1', enabled: true })
  assert(res.ok && res.row.bindings.find(b => b.spaceId === 'ws-isolated-1').status === 'active', 'manual resume after whole-source switch')
})

// ---------------------------------------------------------------------------
// 6. Hidden / protected inbound and anonymity of published pool entries.

section('hidden workspace inventory is removed for AI viewers, kept for humans/self; pool copy stays anonymous', () => {
  const normalSkillId = resourceId('ws-normal-1', 'skill', 'normal-skill')
  // Publish a copy while visible (it is already private -> make public copy first).
  let res = center.apply({ action: 'visibility', id: normalSkillId, visibility: 'public' })
  assert(res.ok, 'open normal skill before publish')
  res = center.apply({ action: 'publish', id: normalSkillId })
  assert(res.ok && res.row.id === 'pool:skill:normal-skill', 'publish normal skill for anonymity test')
  equal(res.row.visibility, 'public', 'explicit publish public')
  const poolId = res.id

  // Before hiding: private/protected visibility marker visible to other AI viewers.
  let aiRows = center.list({ viewerId: 'main', human: false })
  const visibleBefore = aiRows.find(r => r.id === normalSkillId)
  assert(visibleBefore && visibleBefore.visibility === 'public', 'public source row visible to other viewer before hiding')
  const privateIso = resourceId('ws-isolated-1', 'skill', 'isolated-skill')
  const otherAi = center.list({ viewerId: 'ws-normal-1', human: false }).find(r => r.id === privateIso)
  assert(otherAi && otherAi.visibility === 'private', 'private row of open/protected source still visible to other AI with private marker')

  // Hide inbound for normal workspace.
  normalRecord.instancePolicy = { inbound: 'hidden' }
  aiRows = center.list({ viewerId: 'main', human: false })
  assert(!aiRows.some(r => r.sourceId === 'ws-normal-1'), 'hidden source inventory absent from AI listing')
  equal(center.get(normalSkillId), null, 'get default cannot bypass hidden source')
  assert(center.list({ viewerId: 'ws-normal-1' }).some(r => r.id === normalSkillId), 'hidden workspace itself still sees own rows')
  const aiRowsHidden = aiRows
  const humanRows = center.list({ human: true })
  assert(humanRows.some(r => r.id === normalSkillId), 'human management listing still shows hidden source rows')
  assert(center.get(normalSkillId, { human: true }), 'human get shows hidden row')
  assert(!aiRowsHidden.some(r => r.bindings.some(b => b.spaceId === 'ws-normal-1')), 'AI catalog does not reveal a hidden workspace target in bindings')
  assert(humanRows.some(r => r.id === mainPluginId && r.bindings.some(b => b.spaceId === 'ws-normal-1')), 'human management still sees hidden target bindings')
  const anonymous = aiRows.find(r => r.id === poolId)
  assert(anonymous && anonymous.sourceId === 'pool' && !Object.hasOwn(anonymous, 'originSourceId'), 'published pool entry remains anonymously visible')
  const poolJson = JSON.stringify(anonymous)
  assert(!poolJson.includes('ws-normal-1'), 'pool row does not reveal hidden origin')
  assert(center.internal.getPoolEntry(poolId).originSourceId === 'ws-normal-1', 'origin only in host-internal entry')

  normalRecord.instancePolicy = { inbound: 'protected' }
  aiRows = center.list({ viewerId: 'main', human: false })
  assert(aiRows.some(r => r.id === normalSkillId), 'protected source rows are readable again')
  normalRecord.instancePolicy = { inbound: 'open' }
})

// ---------------------------------------------------------------------------
// 7. Concurrency: many processes racing on apply must not lose updates.

async function runConcurrencyTest() {
  const workers = 6, perWorker = 4
  const script = `
    import { createResourceCenter } from ${JSON.stringify(libraryUrl)};
    const center = createResourceCenter({
      registry: { list: () => [], get: () => null, getMainEnabledLocalTools: () => [] },
      mainHome: ${JSON.stringify(root)},
    });
    const worker = Number(process.argv[1]);
    const results = [];
    for (let i = 0; i < ${perWorker}; i++) {
      const res = center.apply({ action: 'publish', resource: { kind: 'skill', name: 'race-' + worker + '-' + i, version: '1.0.' + i, description: 'race entry' } });
      results.push(res.ok);
    }
    process.stdout.write(JSON.stringify(results));
  `
  const children = []
  for (let worker = 0; worker < workers; worker++) {
    children.push(new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script, String(worker)], {
        cwd: libRoot, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      })
      let out = '', err = ''
      child.stdout.on('data', chunk => { out += chunk })
      child.stderr.on('data', chunk => { err += chunk })
      child.on('error', reject)
      child.on('close', code => {
        if (code !== 0) reject(new Error(`worker ${worker} exited ${code}: ${err}`))
        else {
          try { resolve(JSON.parse(out)) } catch { reject(new Error(`worker ${worker} bad output: ${out} / ${err}`)) }
        }
      })
    }))
  }
  const results = await Promise.all(children)
  for (const r of results) assert(Array.isArray(r) && r.length === perWorker && r.every(Boolean), 'all concurrent publishes returned ok')
  const fresh = createResourceCenter({ registry, mainHome: root })
  const rows = fresh.list({ human: true }).filter(r => r.sourceId === 'pool' && r.name.startsWith('race-'))
  equal(rows.length, workers * perWorker, 'no concurrent pool entry lost')
  for (let w = 0; w < workers; w++) {
    for (let i = 0; i < perWorker; i++) {
      const row = rows.find(r => r.name === `race-${w}-${i}`)
      assert(row && row.version === `1.0.${i}` && row.kind === 'skill', `race entry ${w}-${i} intact`)
    }
  }
  const disk = JSON.parse(fs.readFileSync(resourceCenterStateFile(root), 'utf8'))
  const onDisk = Object.values(disk.entries).filter(e => e.name.startsWith('race-'))
  equal(onDisk.length, workers * perWorker, 'all concurrent entries persisted on disk')
  assert(Number.isSafeInteger(disk.revision) && disk.revision > 0, 'revision persisted')
  const poolInternal = fresh.internal.poolList({ kind: 'skill' })
  assert(poolInternal.some(e => e.id === 'pool:skill:race-0-0'), 'internal poolList sees persisted entries')
}

// ---------------------------------------------------------------------------
// 8. Storage corruption is reported, not overwritten.

section('corrupt state refuses writes', () => {
  const stateFile = resourceCenterStateFile(root)
  const backup = fs.readFileSync(stateFile, 'utf8')
  try {
    fs.writeFileSync(stateFile, '{not-valid-json', 'utf8')
    const res = center.apply({ action: 'publish', resource: { kind: 'skill', name: 'should-not-write', version: '1.0.0' } })
    assert(!res.ok && res.code === 'storage-error', 'corrupt state returns storage-error')
    equal(fs.readFileSync(stateFile, 'utf8'), '{not-valid-json', 'corrupt state file left untouched')
    const fallback = center.list({ human: true })
    assert(Array.isArray(fallback) && !fallback.some(r => r.name === 'should-not-write'), 'listing degrades to safe rows without writing')
  } finally {
    fs.writeFileSync(stateFile, backup, 'utf8')
  }
})

console.log(`\nRunning concurrency test...`)
try {
  await runConcurrencyTest()
  passed.push('concurrent publish persistence')
  console.log('ok - concurrent publish persistence')
  console.log(`\n${passed.length} sections, ${checks} assertions passed`)
  console.log(`PASS hall-next-catalog (temp root cleaned: ${root})`)
} catch (error) {
  console.error('FAIL - concurrent publish persistence')
  console.error(error?.stack || error)
  process.exitCode = 1
} finally {
  cleanup()
}
