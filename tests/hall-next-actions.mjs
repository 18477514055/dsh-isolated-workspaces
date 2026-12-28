/**
 * Resource-center action service tests (task-63).
 * All files live inside a fresh realpath'd mkdtemp directory and are removed
 * through safeRemoveDir. No real profile, process or network is touched.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCenterActions } from '../lib/center-actions.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resourceId } from '../lib/resource-inventory.js'

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hall-next-actions-')))
let cleaned = false
function cleanup() {
  if (cleaned) return
  cleaned = true
  try { safeRemoveDir(root) } catch (error) { console.error('cleanup failed', error); process.exitCode = 1 }
}
process.on('exit', cleanup)

function write(rel, data) {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return file
}
function mkdir(rel) { fs.mkdirSync(path.join(root, rel), { recursive: true }) }
function exists(rel) { return fs.existsSync(path.join(root, rel)) }

let checks = 0
const passed = []
function assert(condition, message) {
  checks++
  if (!condition) throw new Error(`assertion failed: ${message}`)
}
function equal(actual, expected, message) {
  assert(actual === expected, `${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`)
}
async function section(name, fn) {
  try {
    await fn()
    passed.push(name)
    console.log(`ok - ${name}`)
  } catch (error) {
    console.error(`FAIL - ${name}`)
    console.error(error?.stack || error)
    throw error
  }
}

// ---------------------------------------------------------------------------
// fixture

const S = {
  token: ['sk', 'live', 'TOPSECRET', '1234567890abcdef'].join('-'),
}
for (const id of ['ws-a', 'ws-b', 'ws-c', 'ws-iso', 'ws-hidden', 'ws-broken']) mkdir(`projects/${id}`)

const pluginPackage = name => ({
  'package.json': JSON.stringify({ name, type: 'module', version: '1.0.0', description: 'Pool demo plugin', main: 'lib/index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }),
  'cordis.patch.yml': `- insert:\n    - id: ${name}\n      name: ${name}\n`,
  'lib/index.js': `export function apply(ctx) { ctx.demo = ${JSON.stringify(name)} }\n`,
})
for (const [rel, data] of Object.entries(pluginPackage('dsh-main-demo'))) write(`profiles/desktop/node_modules/dsh-main-demo/${rel}`, data)
write('profiles/desktop/package.json', {
  name: 'desktop', private: true, type: 'module',
  dependencies: { 'dsh-main-demo': '1.0.0' },
  dsh: { profile: { bundles: ['dsh-main-demo'] } },
})
write('profiles/desktop/cordis.patch.yml', [
  '- id: mcp-manager',
  '  config:',
  '    servers:',
  '      shared-mcp:',
  '        transport: stdio',
  '        command: node',
  '        args: ["-e", ""]',
  '      dup-mcp:',
  '        transport: stdio',
  '        command: node',
  '        args: ["-e", ""]',
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      fixture-provider:',
  '        displayName: Fixture Provider',
  '        apiKeyEnv: FIXTURE_KEY',
  '        baseURL: http://127.0.0.1:1/v1',
  '        models:',
  '          - id: model-a',
  '            name: Model A',
  '          - id: model-b',
  '            name: Model B',
  '',
].join('\n'))

const skillText = name => ['---', `name: ${name}`, `description: ${name} demo skill`, '---', '', '# Demo', ''].join('\n')
for (const name of ['main-skill', 'choice-skill', 'conflict-skill', 'pool-skill']) write(`skills/${name}/SKILL.md`, skillText(name))
for (const name of ['main_tool', 'main_tool2', 'spacejs_pool_tool']) write(`plugin-data/dsh-isolated-workspaces/tools/${name}.mjs`, 'export default { name: "' + name + '", async execute() { return { ok: true } } }\n')
write('plugin-data/dsh-prompt-palette/prompts.json', {
  version: 1, nextId: 8,
  items: [
    { n: 5, name: 'Main Prompt', description: 'Safe prompt description', text: 'Hello prompt body from main.' },
    { n: 6, name: 'Secret Prompt', text: `Use api_key=${S.token}` },
  ],
})
write('.agent-presets/simple-preset.yaml', 'name: simple-preset\ninstructions: demo\n')
write('.agent-presets/presets.json', { presets: [{ id: 'simple-preset', name: 'simple-preset', description: 'Safe preset' }] })

// ws-a own MCP row for multi-source shared allowlist test + own skill for publishing.
write('workspaces/ws-a/profiles/web/package.json', { name: 'fixture-ws-a', private: true, type: 'module', dependencies: {}, dsh: { profile: { bundles: [] } } })
write('workspaces/ws-a/profiles/web/cordis.patch.yml', [
  '- id: mcp-manager',
  '  config:',
  '    servers:',
  '      dup-mcp:',
  '        transport: stdio',
  '        command: node',
  '        args: ["-e", ""]',
  '',
].join('\n'))
write('workspaces/ws-a/.agents/skills/space-skill/SKILL.md', skillText('space-skill'))

// ws-b has a conflicting local skill and a local copy of a different skill.
write('workspaces/ws-b/.agents/skills/conflict-skill/SKILL.md', skillText('conflict-skill') + '\nlocal variant\n')
write('workspaces/ws-b/.agents/skills/ws-b-skill/SKILL.md', skillText('ws-b-skill'))

// ws-c has a real web profile so an independent plugin copy can be installed.
write('workspaces/ws-c/profiles/web/package.json', {
  name: 'fixture-ws-c', private: true, type: 'module',
  dependencies: { 'dsh-isolated-workspaces': `link:${path.resolve(import.meta.dirname, '..').replace(/\\/g, '/')}` },
  dsh: { profile: { bundles: ['dsh-isolated-workspaces'] } },
})
write('workspaces/ws-c/profiles/web/manifest.json', { spaceId: 'ws-c', bundles: [], managedBundles: [] })
mkdir('workspaces/ws-c/profiles/web/node_modules')

// ws-hidden is protected from non-hall readers.
write('workspaces/ws-hidden/.agents/skills/hidden-skill/SKILL.md', skillText('hidden-skill'))

function makeRegistry() {
  const map = new Map()
  const record = (id, extra = {}) => ({
    id, name: id, primaryDir: path.join(root, 'projects', id), extraDirs: [], archived: false,
    isolationMode: 'normal', plugins: [], allowedGroups: [], allowedSkills: [], allowedLocalTools: [],
    models: { allowed: [], customProviders: [] },
    ...extra,
  })
  const add = (id, extra) => map.set(id, record(id, extra))
  add('ws-a', { models: { allowed: ['fixture-provider/model-a'], customProviders: [] } })
  add('ws-b', {
    allowedSkills: ['main-skill'], plugins: [],
    models: { allowed: ['existing-pro/model-x'], customProviders: [{ id: 'fixture-provider', models: [{ id: 'model-a' }, { id: 'model-b' }] }] },
  })
  add('ws-c')
  add('ws-iso', { isolationMode: 'isolated', isolationOptions: { physicalCopyAssets: false } })
  add('ws-hidden', { instancePolicy: { outbound: 'collab', inbound: 'hidden', features: {} } })
  add('ws-broken')
  const enabledTools = ['main_tool', 'main_tool2', 'spacejs_pool_tool']
  return {
    map,
    get(id) { return map.get(id) || null },
    list({ includeArchived = true } = {}) { return [...map.values()].filter(r => includeArchived || !r.archived) },
    update(id, patch) {
      const existing = map.get(id)
      if (!existing) throw new Error('missing space')
      const next = { ...existing, ...patch }
      if (patch.models && typeof patch.models === 'object') next.models = { ...existing.models, ...patch.models }
      map.set(id, next)
      return next
    },
    getMainEnabledLocalTools() { return [...enabledTools] },
    setMainEnabledLocalTools(names) { enabledTools.length = 0; enabledTools.push(...names) },
  }
}

const registry = makeRegistry()
const connectorCalls = []
const actions = createCenterActions({
  registry, mainHome: root, installAnchor: null, hostManager: null,
})
const hall = { id: 'main', human: true, hall: true, delegated: false }
const wsB = { id: 'ws-b', human: true, hall: false, delegated: false }
const wsC = { id: 'ws-c', human: true, hall: false, delegated: false }
const delegatedB = { id: 'ws-b', human: true, hall: false, delegated: true }

async function run(body, actor = hall) { return actions.run(body, actor) }
const listRows = (actor = hall) => {
  const out = actions.list(actor)
  assert(out.ok === true, 'list ok')
  return out.rows
}
const findRow = (id, actor = hall) => listRows(actor).find(r => r.id === id) || null
const bindingOf = (id, targetId, actor = hall) => {
  const row = findRow(id, actor)
  return row ? row.bindings.find(b => b.spaceId === targetId) || null : null
}
const idOf = (sourceId, kind, name) => resourceId(sourceId, kind, name)

// ---------------------------------------------------------------------------

await section('actor validation, list and permission boundaries', async () => {
  const bad = await run({ action: 'sync', id: 'x' }, { id: 'ws-b' })
  equal(bad.ok, false, 'invalid actor rejected')
  const sync = await run({ action: 'sync', id: idOf('main', 'skill', 'main-skill'), targetId: 'ws-b', mode: 'shared', confirmed: true }, wsB)
  equal(sync.ok, false, 'row sync is not direct config overwrite')
  assert(/center-sync/.test(sync.error), 'sync error points to /center-sync')

  const spaceList = actions.list(wsB)
  equal(spaceList.ok, true, 'workspace list ok')
  assert(!spaceList.rows.some(r => r.id === idOf('ws-hidden', 'skill', 'hidden-skill')), 'workspace viewer cannot see hidden source rows')
  assert(spaceList.rows.some(r => r.id === idOf('main', 'skill', 'main-skill')), 'workspace viewer sees main catalog')
  const hallList = actions.list(hall)
  assert(hallList.rows.some(r => r.id === idOf('ws-hidden', 'skill', 'hidden-skill')), 'hall human sees hidden source rows')
  assert(hallList.spaces.some(s => s.id === 'ws-a') && !('primaryDir' in hallList.spaces[0]), 'spaces list is metadata-only')

  const forbiddenCross = await run({ action: 'bind', id: idOf('main', 'skill', 'main-skill'), targetId: 'ws-a', mode: 'shared', confirmed: true }, wsB)
  equal(forbiddenCross.code, 'forbidden', 'workspace human cannot attach to another space')
  const forbiddenVisibility = await run({ action: 'visibility', id: idOf('main', 'plugin', 'dsh-main-demo'), visibility: 'private', confirmed: true }, wsB)
  equal(forbiddenVisibility.code, 'forbidden', 'workspace human cannot change main visibility')
  const forbiddenPublish = await run({ action: 'publish', id: idOf('main', 'skill', 'main-skill'), confirmed: true }, wsB)
  equal(forbiddenPublish.code, 'forbidden', 'workspace human cannot publish another source')
  const forbiddenSource = await run({ action: 'source', sourceId: 'main', enabled: false, confirmed: true }, wsB)
  equal(forbiddenSource.code, 'forbidden', 'workspace human cannot toggle main source')
  const seeded = await run({ action: 'publish', resource: { kind: 'skill', name: 'denied-remove', version: '1.0.0', visibility: 'public' } })
  equal(seeded.ok, true, 'hall seeded a pool entry')
  const forbiddenRemove = await run({ action: 'remove', id: idOf('pool', 'skill', 'denied-remove'), confirmed: true }, wsB)
  equal(forbiddenRemove.code, 'forbidden', 'workspace human cannot remove pool entries')
  const cleaned = await run({ action: 'remove', id: idOf('pool', 'skill', 'denied-remove'), confirmed: true })
  equal(cleaned.ok, true, 'hall can remove seeded pool entry')
  const delegatedPublish = await run({ action: 'publish', resource: { kind: 'skill', name: 'delegated-new', version: '1.0.0' } }, delegatedB)
  equal(delegatedPublish.code, 'forbidden', 'delegated actor cannot enter public pool')
  const delegatedCross = await run({ action: 'bind', id: idOf('main', 'skill', 'main-skill'), targetId: 'ws-a', mode: 'shared', confirmed: true }, delegatedB)
  equal(delegatedCross.code, 'forbidden', 'delegated actor cannot cross instances')
})

await section('input, prototype and sensitive-data validation', async () => {
  const secretDesc = await run({ action: 'publish', resource: { kind: 'skill', name: 'bad-desc', version: '1.0.0', description: `api_key=${S.token}` } })
  equal(secretDesc.code, 'invalid-argument', 'secret metadata rejected')
  const badKey = await run({ action: 'bind', id: idOf('main', 'skill', 'main-skill'), targetId: 'ws-b', mode: 'shared', config: { command: 'calc.exe' } })
  equal(badKey.code, 'invalid-argument', 'raw config/command fields are rejected by shape')
  const badMode = await run({ action: 'bind', id: idOf('main', 'skill', 'main-skill'), targetId: 'ws-b', mode: 'weird' })
  equal(badMode.code, 'invalid-argument', 'unknown mode rejected')
  const badAction = await run({ action: 'unknown', id: 'x' })
  equal(badAction.code, 'invalid-action', 'unknown action rejected')
  const badTarget = await run({ action: 'bind', id: idOf('main', 'skill', 'main-skill'), targetId: '../evil', mode: 'shared' })
  equal(badTarget.code, 'invalid-argument', 'invalid target rejected')
  const protoBody = Object.create(null)
  protoBody.action = 'visibility'
  protoBody.id = idOf('main', 'skill', 'main-skill')
  protoBody.visibility = 'private'
  protoBody.__proto__ = { injected: true }
  const protoRes = await run(protoBody)
  assert(protoRes.ok === false, 'prototype pollution attempt does not execute')
})

await section('shared skill/tool/plugin whitelists and isolated-copy degradation notes', async () => {
  let res = await run({ action: 'bind', id: idOf('main', 'skill', 'choice-skill'), targetId: 'ws-b', mode: 'shared', confirmed: true }, wsB)
  equal(res.ok, true, 'workspace human can attach public main skill to self')
  assert(registry.get('ws-b').allowedSkills.includes('choice-skill'), 'skill whitelist updated')
  assert(exists('workspaces/ws-b/skills/choice-skill/SKILL.md') || exists('workspaces/ws-b/skills/choice-skill'), 'skill directory synchronized')
  assert(bindingOf(idOf('main', 'skill', 'choice-skill'), 'ws-b').status === 'active', 'binding active in catalog')

  res = await run({ action: 'bind', id: idOf('main', 'tool', 'main_tool2'), targetId: 'ws-b', mode: 'shared' })
  equal(res.ok, true, 'main tool shared attach ok')
  assert(registry.get('ws-b').allowedLocalTools.includes('main_tool2'), 'tool whitelist updated')
  // scoped plugin/tool is reported as a degraded capability, not silently claimed identical to shared.
  res = await run({ action: 'bind', id: idOf('main', 'plugin', 'dsh-main-demo'), targetId: 'ws-b', mode: 'scoped' })
  equal(res.ok, true, 'plugin scoped attach ok')
  equal(res.degraded, true, 'scoped degradation explicitly reported')
  assert(/scoped/.test(res.message || ''), 'degraded message explains scoped behavior')
  assert(registry.get('ws-b').plugins.includes('dsh-main-demo'), 'plugin whitelist updated')
  res = await run({ action: 'unbind', id: idOf('main', 'plugin', 'dsh-main-demo'), targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'plugin unbind ok')
  assert(!registry.get('ws-b').plugins.includes('dsh-main-demo'), 'plugin whitelist removed on unbind')

  res = await run({ action: 'unbind', id: idOf('main', 'skill', 'choice-skill'), targetId: 'ws-b', confirmed: true }, wsB)
  equal(res.ok, true, 'workspace human can detach own attachment')
  assert(!registry.get('ws-b').allowedSkills.includes('choice-skill'), 'skill whitelist removed on unbind')
  // cross-space shared runtime is refused, not faked
  res = await run({ action: 'bind', id: idOf('ws-a', 'skill', 'space-skill'), targetId: 'ws-b', mode: 'shared' })
  equal(res.code, 'unsupported-capability', 'cross-space skill shared refused')
  assert(!bindingOf(idOf('ws-a', 'skill', 'space-skill'), 'ws-b'), 'no residual binding after unsupported shared')
})

await section('independent asset copies: snapshot, install, failure rollback, tamper refusal', async () => {
  // main skill independent -> needs snapshot then local copy
  let res = await run({ action: 'bind', id: idOf('main', 'skill', 'pool-skill'), targetId: 'ws-b', mode: 'independent' })
  equal(res.ok, true, 'independent main skill attached')
  assert(exists('workspaces/ws-b/.agents/skills/pool-skill/SKILL.md'), 'independent skill file materialized')
  equal(bindingOf(idOf('main', 'skill', 'pool-skill'), 'ws-b').mode, 'independent', 'binding stores independent')
  // publish main plugin to pool -> snapshot -> bind pool row independent on ws-c
  res = await run({ action: 'publish', id: idOf('main', 'plugin', 'dsh-main-demo'), confirmed: true })
  equal(res.ok, true, 'publish main plugin to pool ok')
  const poolPlugin = idOf('pool', 'plugin', 'dsh-main-demo')
  assert(findRow(poolPlugin), 'pool plugin row exists')
  res = await run({ action: 'bind', id: poolPlugin, targetId: 'ws-c', mode: 'independent' })
  equal(res.ok, true, 'pool plugin independent copied')
  const wsCpackage = JSON.parse(fs.readFileSync(path.join(root, 'workspaces/ws-c/profiles/web/package.json'), 'utf8'))
  assert(wsCpackage.dshPrivatePlugins && wsCpackage.dshPrivatePlugins['dsh-main-demo'], 'private plugin registered in target profile')
  assert(exists('workspaces/ws-c/profiles/web/private-plugins/dsh-main-demo/lib/index.js'), 'private plugin files installed')
  // unbind removes the copy and state
  res = await run({ action: 'unbind', id: poolPlugin, targetId: 'ws-c', confirmed: true })
  equal(res.ok, true, 'pool plugin independent unbind ok')
  assert(!bindingOf(poolPlugin, 'ws-c'), 'binding removed')
  assert(!exists('workspaces/ws-c/profiles/web/private-plugins/dsh-main-demo'), 'private plugin copy withdrawn')

  // failure clean rollback: conflicting local skill must not leave an active binding
  res = await run({ action: 'bind', id: idOf('main', 'skill', 'conflict-skill'), targetId: 'ws-b', mode: 'independent' })
  equal(res.ok, false, 'conflicting independent skill fails')
  assert(!bindingOf(idOf('main', 'skill', 'conflict-skill'), 'ws-b'), 'failed bind leaves no active binding')

  // standalone metadata without snapshot cannot be independent-installed
  res = await run({ action: 'publish', resource: { kind: 'skill', name: 'ghost-skill', version: '1.0.0', visibility: 'public' } })
  equal(res.ok, true, 'standalone pool row created')
  assert(!JSON.stringify(actions.list(hall)).includes('command'), 'public list includes no raw config')
  res = await run({ action: 'bind', id: idOf('pool', 'skill', 'ghost-skill'), targetId: 'ws-c', mode: 'independent' })
  equal(res.ok, false, 'ghost pool skill cannot materialize')
  assert(!bindingOf(idOf('pool', 'skill', 'ghost-skill'), 'ws-c'), 'failed ghost bind leaves no active binding')

  // pool skill published from space source materializes independently
  res = await run({ action: 'publish', id: idOf('ws-a', 'skill', 'space-skill'), confirmed: true }, { id: 'ws-a', human: true, hall: false, delegated: false })
  equal(res.ok, true, 'workspace human publishes own skill to pool')
  const poolSpaceSkill = idOf('pool', 'skill', 'space-skill')
  res = await run({ action: 'bind', id: poolSpaceSkill, targetId: 'ws-c', mode: 'independent' })
  equal(res.ok, true, 'pool skill snapshot installs into another space')
  assert(exists('workspaces/ws-c/.agents/skills/space-skill/SKILL.md'), 'space-skill independent copy present')
})

await section('preset, model and prompt real target-side access', async () => {
  // preset shared/scoped refused clearly; independent copy real
  let res = await run({ action: 'bind', id: idOf('main', 'preset', 'simple-preset'), targetId: 'ws-b', mode: 'shared' })
  equal(res.code, 'unsupported-capability', 'shared preset refused with explicit capability error')
  assert(!bindingOf(idOf('main', 'preset', 'simple-preset'), 'ws-b'), 'no preset binding on refusal')
  res = await run({ action: 'bind', id: idOf('main', 'preset', 'simple-preset'), targetId: 'ws-b', mode: 'independent' })
  equal(res.ok, true, 'preset independent attached')
  assert(exists('workspaces/ws-b/.agent-presets/simple-preset.yaml'), 'preset file copied into target')
  res = await run({ action: 'unbind', id: idOf('main', 'preset', 'simple-preset'), targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'preset unbind ok')
  assert(!exists('workspaces/ws-b/.agent-presets/simple-preset.yaml'), 'preset copy withdrawn')

  // model: only whitelist + explicit credential/routing notice; no secret copy.
  const modelId = idOf('main', 'model', 'fixture-provider/model-a')
  res = await run({ action: 'bind', id: modelId, targetId: 'ws-b', mode: 'shared' })
  equal(res.ok, true, 'model attached')
  assert(registry.get('ws-b').models.allowed.includes('fixture-provider/model-a'), 'model key appended to target allowlist')
  equal(res.providerConfigured, true, 'known target provider reported')
  assert(/凭据/.test(res.message || ''), 'model notice says credentials not copied')
  assert(!JSON.stringify(res).includes('FIXTURE_KEY'), 'model response contains no provider env/config')
  res = await run({ action: 'unbind', id: modelId, targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'model unbind ok')
  assert(!registry.get('ws-b').models.allowed.includes('fixture-provider/model-a'), 'model key removed on unbind')

  // independent model attach records the allowlist with the same explicit credential/routing caveat
  res = await run({ action: 'bind', id: modelId, targetId: 'ws-b', mode: 'independent' })
  equal(res.ok, true, 'model independent attach ok')
  assert(/凭据/.test(res.message || ''), 'model caveat present on every mode')
  // unbind before disabling binding -> test enable/disable toggles allowlist too
  res = await run({ action: 'enable', id: modelId, targetId: 'ws-b', enabled: false })
  equal(res.ok, true, 'model binding paused')
  assert(!registry.get('ws-b').models.allowed.includes('fixture-provider/model-a'), 'model key removed while binding disabled')
  res = await run({ action: 'enable', id: modelId, targetId: 'ws-b', enabled: true })
  equal(res.ok, true, 'model binding resumed')
  assert(registry.get('ws-b').models.allowed.includes('fixture-provider/model-a'), 'model key restored on enable')
  res = await run({ action: 'unbind', id: modelId, targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'model cleanup unbind')

  // Multi-source allowlist ownership: same model key from a second source keeps
  // the target key alive until the last attachment is removed.
  const secondModelId = idOf('ws-a', 'model', 'fixture-provider/model-a')
  res = await run({ action: 'bind', id: modelId, targetId: 'ws-b', mode: 'shared' })
  equal(res.ok, true, 'main model reattached')
  res = await run({ action: 'bind', id: secondModelId, targetId: 'ws-b', mode: 'shared' })
  equal(res.ok, true, 'second source same model key attached')
  res = await run({ action: 'unbind', id: modelId, targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'main model detached')
  assert(registry.get('ws-b').models.allowed.includes('fixture-provider/model-a'), 'model allowlist retained for second source attachment')
  res = await run({ action: 'unbind', id: secondModelId, targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'second source model detached')
  assert(!registry.get('ws-b').models.allowed.includes('fixture-provider/model-a'), 'model allowlist removed after last source detached')

  // prompt: copy text to target store, visible in target inventory, withdraw on unbind.
  const promptId = idOf('main', 'prompt', 'Main Prompt')
  res = await run({ action: 'bind', id: promptId, targetId: 'ws-b', mode: 'shared' })
  equal(res.ok, true, 'prompt attached')
  const promptFile = path.join(root, 'workspaces/ws-b/plugin-data/dsh-prompt-palette/prompts.json')
  let targetPrompts = JSON.parse(fs.readFileSync(promptFile, 'utf8'))
  assert(targetPrompts.items.some(it => it.text === 'Hello prompt body from main.' && it.name === 'Main Prompt'), 'prompt text copied to target palette')
  assert(findRow(promptId, wsB), 'source prompt still visible')
  const wsBPrompts = listRows(wsB).filter(r => r.sourceId === 'ws-b' && r.kind === 'prompt')
  assert(wsBPrompts.some(r => r.name === 'Main Prompt'), 'target inventory lists attached prompt')
  res = await run({ action: 'unbind', id: promptId, targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'prompt unbind ok')
  targetPrompts = JSON.parse(fs.readFileSync(promptFile, 'utf8'))
  assert(!targetPrompts.items.some(it => it.text === 'Hello prompt body from main.'), 'copied prompt removed on unbind')

  // sensitive prompt body refused, no binding, no target prompt leak
  res = await run({ action: 'bind', id: idOf('main', 'prompt', 'Secret Prompt'), targetId: 'ws-c', mode: 'shared' })
  equal(res.code, 'invalid-argument', 'secret-bearing prompt refused')
  assert(!bindingOf(idOf('main', 'prompt', 'Secret Prompt'), 'ws-c'), 'secret prompt left no binding')
  assert(!fs.existsSync(promptFile) || !fs.readFileSync(promptFile, 'utf8').includes(S.token), 'secret prompt never written to target')

  // publish main prompt includes text snapshot privately and pool binding works
  res = await run({ action: 'publish', id: promptId, confirmed: true })
  equal(res.ok, true, 'prompt published to pool with text snapshot')
  const poolPrompt = idOf('pool', 'prompt', 'Main Prompt')
  res = await run({ action: 'bind', id: poolPrompt, targetId: 'ws-c', mode: 'shared' })
  equal(res.ok, true, 'pool prompt attached to ws-c')
  assert(exists('workspaces/ws-c/plugin-data/dsh-prompt-palette/prompts.json'), 'pool prompt materialized in ws-c palette')
})

await section('MCP connector wiring, multi-source allowlist and failure rollback', async () => {
  const sharedId = idOf('main', 'mcp', 'shared-mcp')
  let res = await run({ action: 'bind', id: sharedId, targetId: 'ws-b', mode: 'shared' })
  equal(res.ok, true, 'shared MCP bind ok')
  assert(registry.get('ws-b').allowedGroups.includes('mcp:shared-mcp'), 'mcp:<name> added to allowedGroups')
  assert(bindingOf(sharedId, 'ws-b').status === 'active', 'mcp binding active')
  res = await run({ action: 'unbind', id: sharedId, targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'shared MCP unbind ok')
  assert(!registry.get('ws-b').allowedGroups.includes('mcp:shared-mcp'), 'mcp:<name> removed when last shared binding gone')
  assert(!bindingOf(sharedId, 'ws-b'), 'mcp binding removed')

  // multi-source same-name shared bindings: removing one must keep group while another remains.
  const mainDup = idOf('main', 'mcp', 'dup-mcp')
  const wsADup = idOf('ws-a', 'mcp', 'dup-mcp')
  res = await run({ action: 'bind', id: mainDup, targetId: 'ws-b', mode: 'shared' })
  equal(res.ok, true, 'main dup shared bind ok')
  res = await run({ action: 'bind', id: wsADup, targetId: 'ws-b', mode: 'shared' })
  equal(res.ok, true, 'second source same-name shared bind ok')
  assert(registry.get('ws-b').allowedGroups.includes('mcp:dup-mcp'), 'shared group active')
  res = await run({ action: 'unbind', id: mainDup, targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'main dup unbind ok')
  assert(registry.get('ws-b').allowedGroups.includes('mcp:dup-mcp'), 'same-name shared allowlist retained for other source')
  res = await run({ action: 'unbind', id: wsADup, targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'ws-a dup unbind ok')
  assert(!registry.get('ws-b').allowedGroups.includes('mcp:dup-mcp'), 'group removed after final source unbound')

  // real connector failure (target has no web profile) must roll back center binding
  res = await run({ action: 'bind', id: idOf('main', 'mcp', 'shared-mcp'), targetId: 'ws-broken', mode: 'independent' })
  equal(res.ok, false, 'real connector failure reported')
  assert(!bindingOf(idOf('main', 'mcp', 'shared-mcp'), 'ws-broken'), 'connector failure leaves no active binding')

  // deterministic connector failure hook: bind fails and previous binding restored
  const calls = []
  const failConnector = async (env, input) => {
    calls.push({ action: input.action, name: input.row?.name, targetId: input.targetId, enabled: input.enabled })
    if (input.action === 'bind' && input.targetId === 'ws-c') return { ok: false, code: 'UNAVAILABLE', error: 'simulated connector failure' }
    if (input.action === 'test') return { ok: true, action: 'test', connected: true, toolCount: 3, chosenMode: 'shared', probeOnly: 'x', changed: false, needsReload: false, effect: 'mcp-probe' }
    if (input.action === 'reconnect') return { ok: true, action: 'reconnect', reachable: true, toolCount: 3, reconnected: input.row.bindings.filter(b=>b.spaceId==='ws-b' && b.enabled).map(b=>b.spaceId), skipped: [{ targetId: 'ws-x', reason: 'not-running' }], manual: ['main'], changed: true, needsReload: false, effect: 'mcp-probe-and-refresh', sensitiveDebug: 'must-not-pass' }
    return { ok: true, action: input.action, rowId: input.row?.id, targetId: input.targetId, mode: input.mode, enabled: input.enabled, changed: true, needsReload: false }
  }
  const flaky = createCenterActions({ registry, mainHome: root, connectorAction: failConnector })
  res = await flaky.run({ action: 'bind', id: sharedId, targetId: 'ws-c', mode: 'shared' }, hall)
  equal(res.ok, false, 'connector failure returns failure')
  assert(!bindingOf(sharedId, 'ws-c'), 'failed first bind leaves no active binding')
  calls.length = 0
  res = await flaky.run({ action: 'test', id: sharedId }, hall)
  equal(res.ok, true, 'connector test routed')
  equal(calls.at(-1).action, 'test', 'test action reached connector')
  equal(res.toolCount, 3, 'test toolCount retained')
  equal(res.connected, true, 'test connected retained')
  equal(res.chosenMode, undefined, 'connector result keeps only whitelisted keys')
  res = await flaky.run({ action: 'reconnect', id: sharedId }, wsB)
  equal(res.code, 'forbidden', 'workspace human cannot reconnect source service')

  // fake connector success/failure for enable + source actions state transitions
  res = await flaky.run({ action: 'enable', id: sharedId, enabled: false }, hall)
  equal(res.ok, true, 'mcp row disable ok via connector')
  assert(findRow(sharedId).enabled === false, 'row disabled in center')
  assert(calls.some(c => c.action === 'enable'), 'enable reached connector')
  res = await flaky.run({ action: 'enable', id: sharedId, enabled: true }, hall)
  equal(res.ok, true, 'mcp row enable ok')
  assert(findRow(sharedId).enabled === true, 'row enabled again')
  // An individually disabled MCP row must stay disabled when the source switch is restored.
  const dupId = idOf('main', 'mcp', 'dup-mcp')
  res = await flaky.run({ action: 'enable', id: dupId, enabled: false }, hall)
  equal(res.ok, true, 'individual MCP row disabled')
  calls.length = 0
  res = await flaky.run({ action: 'source', sourceId: 'main', enabled: false, confirmed: true }, hall)
  equal(res.ok, true, 'source disable ok via connector')
  assert(findRow(sharedId).enabled === false, 'source rows offline')
  assert(!calls.some(c => c.name === 'dup-mcp'), 'already individually disabled row not toggled by source switch')
  res = await flaky.run({ action: 'source', sourceId: 'main', enabled: true }, hall)
  equal(res.ok, true, 'source enable ok')
  assert(findRow(sharedId).enabled === true, 'source rows restored')
  assert(findRow(dupId).enabled === false, 'individually disabled row remains off after source restore')
  assert(!calls.some(c => c.name === 'dup-mcp' && c.action === 'enable' && c.enabled === true), 'individual row connector not re-enabled by source restore')

  // A service-wide recovery is not consent to override a user's local switch.
  calls.length = 0
  res = await flaky.run({ action: 'bind', id: sharedId, targetId: 'ws-b', mode: 'shared', confirmed: true }, hall)
  equal(res.ok, true, 'flaky shared bind ok')
  res = await flaky.run({ action: 'enable', id: sharedId, targetId: 'ws-b', enabled: false }, hall)
  equal(res.ok, true, 'flaky binding paused')
  assert(bindingOf(sharedId, 'ws-b').enabled === false, 'binding paused before reconnect')
  calls.length = 0
  res = await flaky.run({ action: 'reconnect', id: sharedId }, hall)
  equal(res.ok, true, 'reconnect explicit recovery ok')
  assert(bindingOf(sharedId, 'ws-b').enabled === false, 'reconnect preserves deliberate local disable')
  assert(!calls.some(c => c.action === 'enable' && c.targetId==='ws-b'), 'local switch was not touched')
  equal(calls.at(-1).action, 'reconnect', 'source reconnect still attempted')
  equal(res.reachable, true, 'reconnect reachable retained')
  equal(res.toolCount, 3, 'reconnect toolCount retained')
  assert(Array.isArray(res.reconnected) && !res.reconnected.includes('ws-b'), 'disabled target not reported as reconnected')
  assert(Array.isArray(res.skipped) && res.skipped[0].reason === 'not-running', 'reconnect skipped list retained')
  assert(Array.isArray(res.manual) && res.manual[0] === 'main', 'reconnect manual list retained')
  assert(!('sensitiveDebug' in res), 'unknown connector fields stripped')
  assert(!res.resumed?.includes('ws-b'), 'no false resumption reported')
  res = await flaky.run({ action: 'unbind', id: sharedId, targetId: 'ws-b', confirmed: true }, hall)
  equal(res.ok, true, 'flaky cleanup unbind ok')

  // Source switch pauses live attachments; restoring the source does not auto-resume,
  // and reconnect is the explicit recovery path.
  res = await flaky.run({ action: 'bind', id: sharedId, targetId: 'ws-b', mode: 'shared', confirmed: true }, hall)
  equal(res.ok, true, 'source pause fixture bound')
  res = await flaky.run({ action: 'source', sourceId: 'main', enabled: false, confirmed: true }, hall)
  equal(res.ok, true, 'source disable with live attachment ok')
  assert(bindingOf(sharedId, 'ws-b').enabled === false, 'source disable pauses attachment')
  assert(findRow(dupId).enabled === false, 'individually off row remains off')
  res = await flaky.run({ action: 'source', sourceId: 'main', enabled: true }, hall)
  equal(res.ok, true, 'source re-enable with paused attachment ok')
  assert(bindingOf(sharedId, 'ws-b').enabled === false, 'source re-enable keeps attachment paused')
  assert(findRow(dupId).enabled === false, 'individually off row still off after second source restore')
  calls.length = 0
  res = await flaky.run({ action: 'reconnect', id: sharedId }, hall)
  equal(res.ok, true, 'reconnect resumes source-paused attachment')
  assert(bindingOf(sharedId, 'ws-b').enabled === true, 'attachment active after reconnect')
  assert(calls.some(c=>c.action==='enable' && c.enabled === true && c.targetId==='ws-b'), 'source-paused attachment actually enabled')
  equal(calls.at(-1).action, 'reconnect', 'connector reconnect called after enable')
  assert(Array.isArray(res.reconnected) && res.reconnected[0] === 'ws-b', 'reconnected target reported')
  assert(Array.isArray(res.resumed) && res.resumed.includes('ws-b'), 'resumed binding reported')
  res = await flaky.run({ action: 'unbind', id: sharedId, targetId: 'ws-b', confirmed: true }, hall)
  equal(res.ok, true, 'source pause cleanup unbind ok')
})

await section('row-level enable and source switches for shared assets', async () => {
  const choice = idOf('main', 'skill', 'choice-skill')
  let res = await run({ action: 'bind', id: choice, targetId: 'ws-c', mode: 'shared' })
  equal(res.ok, true, 'bind choice skill to ws-c')
  assert(registry.get('ws-c').allowedSkills.includes('choice-skill'), 'ws-c skill whitelist active')
  res = await run({ action: 'enable', id: choice, enabled: false }, hall)
  equal(res.ok, true, 'disable main row')
  assert(!registry.get('ws-c').allowedSkills.includes('choice-skill'), 'row disable withdraws whitelist')
  assert(bindingOf(choice, 'ws-c').status === 'offline', 'binding reports offline')
  res = await run({ action: 'enable', id: choice, enabled: true }, hall)
  equal(res.ok, true, 're-enable main row')
  assert(bindingOf(choice, 'ws-c').enabled === false && bindingOf(choice, 'ws-c').status === 'paused', 'row disable leaves attachment paused for explicit resume')
  assert(!registry.get('ws-c').allowedSkills.includes('choice-skill'), 're-enabled row does not auto-resume paused attachment')
  res = await run({ action: 'enable', id: choice, targetId: 'ws-c', enabled: true })
  equal(res.ok, true, 'manually resume attachment')
  assert(registry.get('ws-c').allowedSkills.includes('choice-skill'), 'row enable restores whitelist')
  res = await run({ action: 'unbind', id: choice, targetId: 'ws-c', confirmed: true })
  equal(res.ok, true, 'cleanup choice binding')
  assert(!registry.get('ws-c').allowedSkills.includes('choice-skill'), 'whitelist removed')

  // Independent copies neither disappear with the source nor follow its switch.
  res = await run({ action: 'publish', id: idOf('main', 'tool', 'spacejs_pool_tool'), confirmed: true })
  equal(res.ok, true, 'publish tool to pool')
  const poolTool = idOf('pool', 'tool', 'spacejs_pool_tool')
  res = await run({ action: 'bind', id: poolTool, targetId: 'ws-b', mode: 'independent' })
  equal(res.ok, true, 'pool tool independent install')
  assert(exists('workspaces/ws-b/private-tools/spacejs_pool_tool.mjs'), 'private tool installed')
  res = await run({ action: 'enable', id: poolTool, enabled: false })
  equal(res.ok, true, 'disable pool tool')
  const localFile=path.join(root,'workspaces/ws-b/private-tools/spacejs_pool_tool.mjs')
  const original=fs.readFileSync(localFile)
  assert(bindingOf(poolTool, 'ws-b').enabled === true && bindingOf(poolTool,'ws-b').status==='active', 'independent copy stays available')
  res = await run({ action: 'enable', id: poolTool, targetId: 'ws-b', enabled: false })
  equal(res.ok, true, 'local switch works while the source is off')
  assert(!fs.existsSync(localFile), 'paused tool is outside the loader directory')
  res = await run({ action: 'enable', id: poolTool, enabled: true })
  equal(res.ok, true, 're-enable pool tool')
  assert(!exists('workspaces/ws-b/private-tools/spacejs_pool_tool.mjs'), 'paused binding is not auto-resumed')
  res = await run({ action: 'enable', id: poolTool, targetId: 'ws-b', enabled: true })
  equal(res.ok, true, 'manually resume binding')
  assert(fs.readFileSync(localFile).equals(original), 'local switch preserved the installed bytes')
  assert(exists('workspaces/ws-b/private-tools/spacejs_pool_tool.mjs'), 'copy restored on binding enable')
  res = await run({ action: 'unbind', id: poolTool, targetId: 'ws-b', confirmed: true })
  equal(res.ok, true, 'cleanup tool binding')
  assert(!exists('workspaces/ws-b/private-tools/spacejs_pool_tool.mjs'), 'copy removed on unbind')
})

console.log(`\n${passed.length} sections, ${checks} assertions passed`)
console.log('PASS hall-next-actions')
cleanup()
