/**
 * task-74 resource effects and access accuracy (regression + new cases).
 *
 * All fixtures live under realpath'd mkdtemp directories and are removed with
 * safeRemoveDir. No real profile, process, network or user data is touched.
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createCenterActions } from '../lib/center-actions.js'
import { connectorAction as realConnectorAction } from '../lib/connector-actions.js'
import { createResourceCenter } from '../lib/resource-center.js'
import { createRecoveryStore } from '../lib/center-mcp.js'
import { readSpaceDirectMcpServers } from '../lib/generator.js'
import { resolveDshInstall } from '../lib/paths.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resourceId } from '../lib/resource-inventory.js'

const ANCHOR = resolveDshInstall({}).installAnchor || null
const roots = []
let cleaned = false
function cleanup() {
  if (cleaned) return
  cleaned = true
  for (const root of roots.reverse()) {
    try { safeRemoveDir(root) } catch (error) { console.error('cleanup failed', error); process.exitCode = 1 }
  }
}
process.on('exit', cleanup)

let checks = 0
const passed = []
function assert(condition, message) {
  checks++
  if (!condition) throw new Error(`assertion failed: ${message}`)
}
function equal(actual, expected, message) {
  assert(actual === expected, `${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`)
}
function equalJson(actual, expected, message) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`)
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

const hall = { id: 'main', human: true, hall: true, delegated: false }
const wsA = { id: 'ws-a', human: true, hall: false, delegated: false }
const wsB = { id: 'ws-b', human: true, hall: false, delegated: false }
const aiMain = { id: 'main', human: false, hall: true, delegated: false }
const aiManage = { id: 'ws-manage', human: false, hall: true, delegated: false }
const aiCollab = { id: 'ws-collab', human: false, hall: false, delegated: false }
const aiSelf = { id: 'ws-self', human: false, hall: false, delegated: false }

const idOf = (sourceId, kind, name) => resourceId(sourceId, kind, name)

function makeFixture() {
  assert(!!ANCHOR, 'local DSH install anchor is required')
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hall-next-effect-')))
  roots.push(root)
  const write = (rel, data) => {
    const file = path.isAbsolute(rel) ? rel : path.join(root, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    return file
  }
  const mkdir = rel => fs.mkdirSync(path.join(root, rel), { recursive: true })
  const exec = process.execPath
  const fixtureScript = path.join(root, 'fixture-mcp.mjs')
  const definitions = ['echo', 'other'].map(name => ({ name, inputSchema: { type: 'object', properties: {} } }))
  const response = req => {
    if (req.id == null) return null
    const result = req.method === 'initialize'
      ? { protocolVersion: req.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : req.method === 'tools/list' ? { tools: definitions } : { content: [{ type: 'text', text: 'ok' }] }
    return { jsonrpc: '2.0', id: req.id, result }
  }
  write(fixtureScript, [
    "import {createInterface} from 'node:readline'",
    `const definitions=${JSON.stringify(definitions)}`,
    `const response=${response.toString()}`,
    "for await (const line of createInterface({input:process.stdin})) { const out=response(JSON.parse(line)); if(out) console.log(JSON.stringify(out)) }",
  ].join('\n'))

  const mcpRow = (name, args, extra = '') => {
    const lines = [
      `    - id: mcp-server-${name}`,
      "      name: '@deepseek-ai/dsh-mcp-manager/server'",
      '      config:',
      `        serverName: ${name}`,
      '        transport: stdio',
      `        command: ${JSON.stringify(exec)}`,
      '        args:',
      ...args.map(arg => `          - ${JSON.stringify(arg)}`),
    ]
    if (extra) lines.push(extra)
    return lines.join('\n')
  }

  for (const id of ['ws-a', 'ws-b', 'ws-c', 'ws-iso', 'ws-hidden', 'ws-prot', 'ws-manage', 'ws-collab', 'ws-self']) mkdir(`projects/${id}`)

  // main desktop profile: plugin package + real stdio MCP rows + provider.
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
    '- insert:',
    mcpRow('alpha', [fixtureScript, '--alpha']),
    mcpRow('beta', [fixtureScript, '--beta']),
    mcpRow('gamma', [fixtureScript, '--gamma']),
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
    '',
  ].join('\n'))

  const skillText = name => ['---', `name: ${name}`, `description: ${name} demo skill`, '---', '', '# Demo', ''].join('\n')
  for (const name of ['main-skill', 'main-skill2']) write(`skills/${name}/SKILL.md`, skillText(name))
  write('plugin-data/dsh-isolated-workspaces/tools/main_tool.mjs', 'export default { name: "main_tool", async execute() { return { ok: true } } }\n')
  write('plugin-data/dsh-prompt-palette/prompts.json', {
    version: 1, nextId: 3,
    items: [{ n: 1, name: 'Main Prompt', description: 'Safe prompt description', text: 'Hello prompt body from main.' }],
  })
  write('.agent-presets/simple-preset.yaml', 'name: simple-preset\ninstructions: demo\n')
  write('.agent-presets/presets.json', { presets: [{ id: 'simple-preset', name: 'simple-preset', description: 'Safe preset' }] })

  // ws-a owns a real private MCP row and private/public skills.
  write('workspaces/ws-a/profiles/web/package.json', { name: 'fixture-ws-a', private: true, type: 'module', dependencies: {}, dsh: { profile: { bundles: [] } } })
  write('workspaces/ws-a/profiles/web/cordis.patch.yml', ['- insert:', mcpRow('a-mcp', [fixtureScript, '--a']), ''].join('\n'))
  for (const name of ['private-skill', 'space-skill']) write(`workspaces/ws-a/.agents/skills/${name}/SKILL.md`, skillText(name))
  write('workspaces/ws-prot/.agents/skills/protected-skill/SKILL.md', skillText('protected-skill'))
  write('workspaces/ws-hidden/.agents/skills/hidden-skill/SKILL.md', skillText('hidden-skill'))
  write('workspaces/ws-collab/.agents/skills/collab-skill/SKILL.md', skillText('collab-skill'))
  write('workspaces/ws-self/.agents/skills/self-skill/SKILL.md', skillText('self-skill'))
  for (const id of ['ws-c', 'ws-iso', 'ws-b']) {
    write(`workspaces/${id}/profiles/web/package.json`, { name: `fixture-${id}`, private: true, type: 'module', dependencies: {}, dsh: { profile: { bundles: [] } } })
    write(`workspaces/${id}/profiles/web/manifest.json`, { spaceId: id, bundles: [], managedBundles: [], managedWhitelistMcpServers: [], mirroredMainMcpServers: [] })
    write(`workspaces/${id}/profiles/web/cordis.patch.yml`, '[]\n')
    mkdir(`workspaces/${id}/profiles/web/node_modules`)
  }

  const map = new Map()
  const record = (id, extra = {}) => ({
    id, name: id, primaryDir: path.join(root, 'projects', id), extraDirs: [], archived: false,
    isolationMode: 'normal', plugins: [], allowedGroups: [], allowedSkills: [], allowedLocalTools: [],
    models: { allowed: [], customProviders: [] }, ...extra,
  })
  const add = (id, extra) => map.set(id, record(id, extra))
  add('ws-a')
  add('ws-b')
  add('ws-c')
  add('ws-iso', { isolationMode: 'isolated', isolationOptions: { physicalCopyAssets: false } })
  add('ws-hidden', { instancePolicy: { outbound: 'collab', inbound: 'hidden', features: {} } })
  add('ws-prot', { instancePolicy: { outbound: 'collab', inbound: 'protected', features: {} } })
  add('ws-manage', { instancePolicy: { outbound: 'manage', inbound: 'open', features: {} } })
  add('ws-collab', { instancePolicy: { outbound: 'collab', inbound: 'open', features: {} } })
  add('ws-self', { instancePolicy: { outbound: 'self', inbound: 'open', features: {} } })
  const enabledTools = ['main_tool']
  const registry = {
    mainHome: root,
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
  const control = { reloadCalls: [] }
  const instances = new Map()
  for (const id of ['ws-a', 'ws-b', 'ws-c', 'ws-iso', 'ws-collab', 'ws-manage', 'ws-self']) {
    instances.set(id, { state: 'stopped', isolationMode: map.get(id).isolationMode, safeMode: false })
  }
  const hostManager = {
    instances,
    async reload(id) {
      control.reloadCalls.push(id)
      throw new Error('business host reload must never be triggered by connector reconnect')
    },
  }
  const center = createResourceCenter({ registry, mainHome: root, installAnchor: ANCHOR, hostManager })
  const env = { registry, mainHome: root, hostManager, installAnchor: ANCHOR, ctx: null, mcpClient: null, policy: null, center }
  const spyCalls = []
  const spyConnector = async (e, input) => {
    spyCalls.push({ action: input.action, targetId: input.targetId, enabled: input.enabled, name: input.row?.name, mode: input.mode })
    if (input.action === 'test') return { ok: true, action: 'test', rowId: input.row?.id, name: input.row?.name, connected: true, toolCount: 2, changed: false, needsReload: false, effect: 'mcp-probe' }
    if (input.action === 'reconnect') return { ok: true, action: 'reconnect', rowId: input.row?.id, name: input.row?.name, reachable: true, toolCount: 2, reconnected: [], skipped: [], manual: [], changed: false, needsReload: false, effect: 'mcp-probe-and-refresh' }
    return { ok: true, action: input.action, rowId: input.row?.id, targetId: input.targetId, mode: input.mode, enabled: input.enabled, changed: true, needsReload: false }
  }
  const actions = createCenterActions(env)
  const spyActions = createCenterActions({ ...env, connectorAction: spyConnector })
  return { root, exec, fixtureScript, registry, center, env, actions, spyActions, spyCalls, control, instances, hostManager }
}

// ---------------------------------------------------------------------------
// A. private resources / bind preconditions / tier reporting

const fxA = makeFixture()

await section('private resources: summary-only; rejected before snapshot or connector side effects', async () => {
  const privateSkill = idOf('ws-a', 'skill', 'private-skill')
  const aMcp = idOf('ws-a', 'mcp', 'a-mcp')
  let res = await fxA.actions.run({ action: 'visibility', id: privateSkill, visibility: 'private', confirmed: true }, wsA)
  equal(res.ok, true, 'ws-a owner marks private-skill private')
  res = await fxA.actions.run({ action: 'visibility', id: aMcp, visibility: 'private', confirmed: true }, wsA)
  equal(res.ok, true, 'ws-a owner marks a-mcp private')

  const listB = fxA.actions.list(wsB)
  equal(listB.ok, true, 'workspace list ok')
  const privRow = listB.rows.find(r => r.id === privateSkill)
  assert(!!privRow, 'private skill still appears as summary')
  equal(privRow.visibility, 'private', 'summary carries private marker')
  const aMcpRow = listB.rows.find(r => r.id === aMcp)
  assert(!!aMcpRow && aMcpRow.visibility === 'private', 'private MCP row appears as summary')
  const serialized = JSON.stringify([privRow, aMcpRow])
  assert(!serialized.includes('fixture-mcp') && !serialized.includes('--a') && !serialized.includes('command'), 'private summaries leak no raw config, args or paths')

  // Independent bind would normally create a pool snapshot first. Private must
  // be rejected before that snapshot exists.
  fxA.spyCalls.length = 0
  res = await fxA.spyActions.run({ action: 'bind', id: privateSkill, targetId: 'ws-c', mode: 'independent', confirmed: true }, hall)
  equal(res.code, 'forbidden', 'private skill independent bind refused')
  assert(!fxA.registry.get('ws-c').allowedSkills.includes('private-skill'), 'no target whitelist changed')
  const poolIndex = path.join(fxA.root, 'plugin-data', 'dsh-isolated-workspaces', 'resource-pool', 'index.json')
  assert(!fs.existsSync(poolIndex) || !fs.readFileSync(poolIndex, 'utf8').includes('private-skill'), 'private rejection happened before any pool snapshot was written')
  assert(!fs.existsSync(path.join(fxA.root, 'workspaces', 'ws-c', '.agents', 'skills', 'private-skill')), 'no independent copy was materialized')

  res = await fxA.spyActions.run({ action: 'bind', id: aMcp, targetId: 'ws-b', mode: 'shared', confirmed: true }, hall)
  equal(res.code, 'forbidden', 'private MCP shared bind refused')
  equal(fxA.spyCalls.length, 0, 'connector was not invoked for a private bind')
  assert(!fxA.registry.get('ws-b').allowedGroups.includes('mcp:a-mcp'), 'no allowlist side effect for private MCP')

  for (const [actor, label] of [[wsB, 'other workspace human'], [aiMain, 'main AI'], [aiCollab, 'collab AI']]) {
    fxA.spyCalls.length = 0
    const tested = await fxA.spyActions.run({ action: 'test', id: aMcp }, actor)
    equal(tested.code, 'forbidden', `${label} cannot test a private resource`)
    equal(fxA.spyCalls.length, 0, `${label} private test never reached the connector`)
  }
  fxA.spyCalls.length = 0
  res = await fxA.spyActions.run({ action: 'test', id: aMcp }, wsA)
  equal(res.ok, true, 'owner can still test its own private resource')
  equal(fxA.spyCalls.at(-1)?.action, 'test', 'owner test routed to connector')

  for (const [actor, label] of [[wsB, 'other workspace human'], [aiMain, 'main AI'], [aiCollab, 'collab AI']]) {
    res = await fxA.actions.run({ action: 'publish', id: privateSkill, confirmed: true }, actor)
    equal(res.code, 'forbidden', `${label} cannot publish a private resource`)
    res = await fxA.actions.run({ action: 'visibility', id: privateSkill, visibility: 'public', confirmed: true }, actor)
    equal(res.code, 'forbidden', `${label} cannot alter private visibility`)
    res = await fxA.actions.run({ action: 'enable', id: aMcp, enabled: false }, actor)
    equal(res.code, 'forbidden', `${label} cannot toggle a private resource`)
  }
  res = await fxA.actions.run({ action: 'source', id: aMcp, enabled: false }, aiMain)
  equal(res.code, 'forbidden', 'AI main cannot toggle a private source row')

  // A stale / forged caller row claiming public must not override fresh state.
  const fresh = fxA.center.get(aMcp, { human: true })
  res = await realConnectorAction(fxA.env, { action: 'bind', row: { ...fresh, visibility: 'public' }, targetId: 'ws-b', mode: 'shared', confirmed: true })
  equal(res.ok, false, 'connector refuses a private fresh row even when caller claims public')
  equal(res.code, 'FORBIDDEN', 'connector private error code')
})

await section('bind preconditions: unsupported tiers and isolated sharing rejected before side effects', async () => {
  const spaceSkill = idOf('ws-a', 'skill', 'space-skill')
  fxA.spyCalls.length = 0
  let res = await fxA.spyActions.run({ action: 'bind', id: spaceSkill, targetId: 'ws-b', mode: 'scoped', confirmed: true }, hall)
  equal(res.code, 'unsupported-mode', 'skill does not advertise scoped')
  assert(!fxA.center.get(spaceSkill, { human: true }).bindings.some(b => b.spaceId === 'ws-b'), 'no binding stored for unsupported tier')
  assert(!fxA.registry.get('ws-b').allowedSkills.includes('space-skill'), 'no whitelist change for unsupported tier')

  const mainSkill = idOf('main', 'skill', 'main-skill')
  res = await fxA.spyActions.run({ action: 'bind', id: mainSkill, targetId: 'ws-iso', mode: 'shared' }, hall)
  equal(res.code, 'unsupported-mode', 'isolated shared skill bind without confirmation refused')
  assert(!fxA.registry.get('ws-iso').allowedSkills.includes('main-skill'), 'no isolated skill whitelist without confirmation')
  assert(!fxA.center.get(mainSkill, { human: true }).bindings.some(b => b.spaceId === 'ws-iso'), 'no isolated binding stored without confirmation')

  const alpha = idOf('main', 'mcp', 'alpha')
  fxA.spyCalls.length = 0
  res = await fxA.spyActions.run({ action: 'bind', id: alpha, targetId: 'ws-iso', mode: 'shared' }, hall)
  equal(res.code, 'unsupported-mode', 'isolated shared MCP bind without confirmation refused')
  res = await fxA.spyActions.run({ action: 'bind', id: alpha, targetId: 'ws-iso', mode: 'shared', confirmed:true }, hall)
  equal(res.code, 'unsupported-mode', 'confirmation cannot change isolated MCP eligibility')
  equal(fxA.spyCalls.length, 0, 'no connector side effect for a refused isolated grant')

  const tool = idOf('main', 'tool', 'main_tool')
  res = await fxA.spyActions.run({ action: 'bind', id: tool, targetId: 'ws-b', mode: 'scoped', confirmed: true }, hall)
  equal(res.code, 'unsupported-mode', 'tool scoped is not advertised')
  assert(!fxA.registry.get('ws-b').allowedLocalTools.includes('main_tool'), 'no local tool whitelist for unsupported tier')
})

await section('tier reporting: compatibility whitelists are never claimed as verified tier 1/2 success', async () => {
  const plugin = idOf('main', 'plugin', 'dsh-main-demo')
  let res = await fxA.actions.run({ action: 'bind', id: plugin, targetId: 'ws-b', mode: 'shared', confirmed: true }, hall)
  equal(res.ok, true, 'plugin shared compatibility bind ok')
  equal(res.degraded, true, 'shared whitelist reported as degraded')
  equal(res.requestedMode, 'shared', 'requested mode retained')
  equal(res.actualMode, 'target-instance-whitelist', 'actual mechanism reported')
  equal(res.verified, false, 'not marked verified tier 1')
  assert(fxA.registry.get('ws-b').plugins.includes('dsh-main-demo'), 'legacy whitelist written')
  assert(/未验证|not verified/.test(res.message || ''), 'message explains verification gap')
  res = await fxA.actions.run({ action: 'unbind', id: plugin, targetId: 'ws-b', confirmed: true }, hall)
  equal(res.ok, true, 'cleanup plugin shared')

  res = await fxA.actions.run({ action: 'bind', id: plugin, targetId: 'ws-b', mode: 'scoped' }, hall)
  equal(res.ok, true, 'old assertion kept: scoped plugin compatibility bind accepted')
  equal(res.degraded, true, 'old assertion kept: scoped degradation explicitly reported')
  equal(res.requestedMode, 'scoped', 'scoped requested mode retained')
  equal(res.actualMode, 'target-instance-whitelist', 'scoped actual mechanism is whitelist, not tier 2')
  equal(res.verified, false, 'scoped not marked verified tier 2')
  assert(/scoped/.test(res.message || ''), 'old assertion kept: message mentions scoped')
  assert(fxA.registry.get('ws-b').plugins.includes('dsh-main-demo'), 'plugin whitelist updated on compatibility path')
  res = await fxA.actions.run({ action: 'unbind', id: plugin, targetId: 'ws-b', confirmed: true }, hall)
  equal(res.ok, true, 'cleanup plugin scoped')

  const skill = idOf('main', 'skill', 'main-skill')
  res = await fxA.actions.run({ action: 'bind', id: skill, targetId: 'ws-b', mode: 'shared' }, hall)
  equal(res.ok, true, 'skill whitelist compatibility bind ok')
  equal(res.actualMode, 'target-instance-whitelist', 'skill actual mechanism reported')
  equal(res.verified, false, 'skill shared not marked verified tier 1')
  equal(res.degraded, true, 'skill shared degraded explicit')
  res = await fxA.actions.run({ action: 'unbind', id: skill, targetId: 'ws-b', confirmed: true }, hall)
  equal(res.ok, true, 'cleanup skill')

  const modelId = idOf('main', 'model', 'fixture-provider/model-a')
  assert(!!fxA.center.get(modelId, { human: true }), 'fixture model row exists')
  res = await fxA.actions.run({ action: 'bind', id: modelId, targetId: 'ws-b', mode: 'shared' }, hall)
  equal(res.ok, true, 'model allowlist bind ok')
  equal(res.actualMode, 'target-allowlist-only', 'model actual mode reported')
  equal(res.verified, false, 'model not marked verified tier 1/2')
  equal(res.degraded, true, 'model allowlist-only degraded')
  assert(/凭据/.test(res.message || ''), 'model notice keeps credential caveat')
  res = await fxA.actions.run({ action: 'unbind', id: modelId, targetId: 'ws-b', confirmed: true }, hall)
  equal(res.ok, true, 'cleanup model')

  const promptId = idOf('main', 'prompt', 'Main Prompt')
  res = await fxA.actions.run({ action: 'bind', id: promptId, targetId: 'ws-b', mode: 'shared' }, hall)
  equal(res.ok, true, 'prompt copy bind ok')
  equal(res.actualMode, 'prompt-copy', 'prompt actual mechanism is a copy')
  equal(res.verified, false, 'prompt shared not marked verified tier 1')
  res = await fxA.actions.run({ action: 'unbind', id: promptId, targetId: 'ws-b', confirmed: true }, hall)
  equal(res.ok, true, 'cleanup prompt')

  const preset = idOf('main', 'preset', 'simple-preset')
  res = await fxA.actions.run({ action: 'bind', id: preset, targetId: 'ws-b', mode: 'independent' }, hall)
  equal(res.ok, true, 'preset independent copy ok')
  equal(res.actualMode, 'independent-copy', 'preset actual is independent copy')
  equal(res.verified, true, 'independent copy is a real verified copy')
  res = await fxA.actions.run({ action: 'unbind', id: preset, targetId: 'ws-b', confirmed: true }, hall)
  equal(res.ok, true, 'cleanup preset')

  res = await fxA.actions.run({ action: 'bind', id: skill, targetId: 'ws-iso', mode: 'shared', confirmed: true }, hall)
  equal(res.code, 'unsupported-mode', 'confirmation cannot silently degrade a shared attachment to a local copy')
  assert(!fxA.registry.get('ws-iso').allowedSkills.includes('main-skill'), 'no isolated shared allowlist')
  res = await fxA.actions.run({action:'bind',id:skill,targetId:'ws-iso',mode:'independent'}, hall)
  equal(res.ok,true,'independent isolated skill installed')
  equal(res.actualMode,'independent-copy-isolated','isolated copy accurately reported')
  equal(res.verified,true,'independent install verified')
  const copy=path.join(fxA.root,'workspaces','ws-iso','.agents','skills','main-skill','SKILL.md')
  assert(fs.lstatSync(copy).isFile() && fs.readFileSync(copy).equals(fs.readFileSync(path.join(fxA.root,'skills','main-skill','SKILL.md'))),'physical skill copy matches source')
  res = await fxA.actions.run({ action: 'unbind', id: skill, targetId: 'ws-iso', confirmed: true }, hall)
  equal(res.ok, true, 'cleanup isolated copy')
  assert(!fs.existsSync(copy),'independent copy removed on explicit detach')
})

// ---------------------------------------------------------------------------
// B. MCP pending connection, no auto reload, compensation

const fxB = makeFixture()

await section('main reports pending shared MCP; isolated requires real local attachment', async () => {
  const { center, env, registry, actions } = fxB
  const pool = center.apply({
    action: 'publish',
    resource: { kind: 'mcp', name: 'pool-main-share', version: '1.0.0', mcpConfig: { serverName: 'pool-main-share', transport: 'stdio', command: fxB.exec, args: [fxB.fixtureScript, '--pool'] } },
  })
  equal(pool.ok, true, 'pool MCP entry created')
  const applied = center.apply({ action: 'bind', id: pool.id, targetId: 'main', mode: 'shared' })
  equal(applied.ok, true, 'center stores a main shared attachment')
  let res = await realConnectorAction(env, { action: 'bind', row: applied.row, targetId: 'main', mode: 'shared' })
  equal(res.ok, true, 'main shared bind returns recorded pending state')
  equal(res.status, 'pending', 'main shared binding status pending')
  equal(res.connected, false, 'main shared not connected yet')
  equal(res.pending, true, 'main pending flag true')
  equal(res.awaitingClient, 'shared-consumer', 'main awaits the shared consumer')
  equal(res.changed, false, 'main shared bind reports no active effect')
  equal(res.needsReload, false, 'main pending does not request reload')
  assert(!String(res.effect).includes('allowed-groups'), 'main shared not reported as active allowlist effect')

  const pool2 = center.apply({
    action: 'publish',
    resource: { kind: 'mcp', name: 'pool-main-share2', version: '1.0.0', mcpConfig: { serverName: 'pool-main-share2', transport: 'stdio', command: fxB.exec, args: [fxB.fixtureScript, '--pool2'] } },
  })
  equal(pool2.ok, true, 'second pool MCP entry created')
  const runMain = await actions.run({ action: 'bind', id: pool2.id, targetId: 'main', mode: 'shared', confirmed: true }, hall)
  equal(runMain.ok, true, 'center-actions main shared bind ok')
  equal(runMain.status, 'pending', 'center-actions propagates pending status')
  equal(runMain.connected, false, 'center-actions propagates connected=false')
  equal(runMain.pending, true, 'center-actions propagates pending=true')
  equal(runMain.awaitingClient, 'shared-consumer', 'center-actions propagates awaitingClient')
  assert(runMain.row && runMain.row.bindings.some(b => b.spaceId === 'main' && b.mode === 'shared'), 'binding stored in catalog')

  const alphaId = idOf('main', 'mcp', 'alpha')
  const runIso = await actions.run({ action: 'bind', id: alphaId, targetId: 'ws-iso', mode: 'shared', confirmed: true }, hall)
  equal(runIso.ok,false,'confirmed isolated shared bind rejected')
  equal(runIso.code,'unsupported-mode','independent copy required')
  assert(!runIso.connected && !runIso.pending && !runIso.awaitingClient && !runIso.needsReload,'no simulated pending client or reload')
  assert(!registry.get('ws-iso').allowedGroups.includes('mcp:alpha'), 'no isolated shared allowlist')
  assert(!center.get(alphaId,{human:true}).bindings.some(b=>b.spaceId==='ws-iso'),'no shared attachment recorded')
  const isoRows = readSpaceDirectMcpServers({ mainHome: fxB.root, spaceId: 'ws-iso', installAnchor: ANCHOR, includeDisabled: true })
  assert(!Object.hasOwn(isoRows, 'alpha'), 'no fake official direct connector')
  const local=await actions.run({action:'bind',id:alphaId,targetId:'ws-iso',mode:'independent'},hall)
  equal(local.ok,true,'isolated connector attached independently')
  equal(local.effect,'space-independent-imported','isolated connection is a real import')
  const installed=readSpaceDirectMcpServers({mainHome:fxB.root,spaceId:'ws-iso',installAnchor:ANCHOR,includeDisabled:true}).alpha
  equal(installed.command,fxB.exec,'isolated local launcher written')
  equalJson(installed.args,[fxB.fixtureScript,'--alpha'],'launch parameters retained')
  equal((await actions.run({action:'unbind',id:alphaId,targetId:'ws-iso'},hall)).ok,true,'cleanup local connector')

  const runNormal = await actions.run({ action: 'bind', id: alphaId, targetId: 'ws-b', mode: 'shared', confirmed: true }, hall)
  equal(runNormal.ok, true, 'normal shared bind ok')
  equal(runNormal.effect, 'shared-allowed-groups', 'normal shared keeps real allowlist effect')
  equal(runNormal.needsReload, true, 'normal shared still flags reload for target')
  assert(registry.get('ws-b').allowedGroups.includes('mcp:alpha'), 'normal shared allowlist written')
  assert(runNormal.status !== 'pending' && runNormal.pending !== true, 'normal shared is not marked pending')
})

await section('reconnect never auto-reloads a business host and reports manual guidance truthfully', async () => {
  const { center, env, registry, control, instances, hostManager } = fxB
  const betaId = idOf('main', 'mcp', 'beta')
  let applied = center.apply({ action: 'bind', id: betaId, targetId: 'ws-b', mode: 'shared' })
  equal(applied.ok, true, 'center bind beta shared to ws-b')
  let res = await realConnectorAction(env, { action: 'bind', row: applied.row, targetId: 'ws-b', mode: 'shared' })
  equal(res.ok, true, 'connector bind beta shared ok')
  assert(registry.get('ws-b').allowedGroups.includes('mcp:beta'), 'beta allowlist written')

  const recovery = createRecoveryStore({ mainHome: fxB.root })
  recovery.setHold({ spaceId: 'ws-b', sourceId: 'main', server: 'beta', rowId: betaId, reason: 'DISABLED' })
  instances.set('ws-b', { state: 'running', isolationMode: 'normal', safeMode: false })
  control.reloadCalls.length = 0
  res = await realConnectorAction(env, { action: 'reconnect', row: center.get(betaId, { human: true }) })
  equal(res.ok, true, 'reconnect of a live target without in-place route ok')
  equal(res.reachable, true, 'source probe reachable')
  equal(res.toolCount, 2, 'real tool count from probe')
  equal(res.autoReload, false, 'autoReload false')
  equal(res.manualReloadRequired, true, 'manualReloadRequired flag')
  equal(res.needsReload, false, 'reconnect result needsReload false')
  equal(res.reconnected.length, 0, 'nothing falsely reported as reconnected')
  assert(res.manual.includes('ws-b'), 'manual list contains the live target')
  assert(res.skipped.some(item => item.targetId === 'ws-b' && item.reason === 'manual-reconnect-or-reload-required'), 'skipped reason requests manual reconnect/reload')
  equal(control.reloadCalls.length, 0, 'business host reload was never invoked')
  assert(/手动重连|手动重载|manually reconnect/.test(res.message || ''), 'message prompts manual reconnect or reload')
  let fresh = createRecoveryStore({ mainHome: fxB.root })
  assert(!!fresh.getHold('ws-b', 'main', 'beta'), 'recovery gate not cleared without actual in-place recovery')

  // In-place recovery through the authenticated live proxy is allowed (no host reload).
  let received = null
  let reply = { ok: true, server: 'beta', state: 'online' }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      received = { method: req.method, url: req.url, id: req.headers['x-workspace-id'], token: req.headers['x-workspace-token'], body: JSON.parse(body || '{}') }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reply))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    hostManager.getMcpProxyUrl = () => `http://127.0.0.1:${server.address().port}`
    instances.set('ws-b', { state: 'running', isolationMode: 'normal', safeMode: false, mcpProxyToken: 'fixture-proxy-token' })
    control.reloadCalls.length = 0
    res = await realConnectorAction(env, { action: 'reconnect', row: center.get(betaId, { human: true }) })
    equal(res.ok, true, 'reconnect with live proxy ok')
    equal(res.reconnected.length, 1, 'in-place recovery reported once')
    equal(res.reconnected[0], 'ws-b', 'in-place recovery target reported')
    equal(res.changed, true, 'changed true after in-place proxy recovery')
    equal(res.autoReload, false, 'autoReload false with proxy')
    equal(res.needsReload, false, 'needsReload false with proxy')
    equalJson(res.manual, [], 'no manual target after in-place recovery')
    equal(control.reloadCalls.length, 0, 'still no business host reload')
    equalJson(received, { method: 'POST', url: '/connector/recover', id: 'ws-b', token: 'fixture-proxy-token', body: { server: 'beta' } }, 'authenticated recover route contract preserved')

    reply = { ok: true, server: 'beta', state: 'manual' }
    res = await realConnectorAction(env, { action: 'reconnect', row: center.get(betaId, { human: true }) })
    equal(res.ok, true, 'reconnect when proxy stays offline returns truthful state')
    equal(res.reconnected.length, 0, 'not online means not reconnected')
    assert(res.manual.includes('ws-b'), 'offline in-place recovery goes to manual list')
    assert(res.skipped.some(item => item.targetId === 'ws-b' && item.reason === 'state-manual'), 'offline state reason reported')
    equal(control.reloadCalls.length, 0, 'no reload after proxy offline')
  } finally {
    delete hostManager.getMcpProxyUrl
    server.closeAllConnections()
    server.close()
  }

  instances.set('ws-b', { state: 'stopped', isolationMode: 'normal', safeMode: false })
  res = await realConnectorAction(env, { action: 'reconnect', row: center.get(betaId, { human: true }) })
  equal(res.ok, true, 'stopped target reconnect returns truthful guidance')
  equal(res.reconnected.length, 0, 'stopped target not reconnected')
  assert(res.skipped.some(item => item.targetId === 'ws-b' && item.reason === 'state-stopped'), 'stopped state reported')
  assert(res.manual.includes('ws-b'), 'stopped target prompt manual reconnect/reload')
  equal(control.reloadCalls.length, 0, 'stopped target never reloaded')

  // Main target is always manual (main shared client belongs to task-70).
  const poolMain = center.list({ human: true }).find(r => r.id === idOf('pool', 'mcp', 'pool-main-share'))
  assert(!!poolMain, 'pool main-share row visible')
  res = await realConnectorAction(env, { action: 'reconnect', row: poolMain })
  equal(res.ok, true, 'main shared entry reconnect returns guidance')
  equal(res.reconnected.length, 0, 'main is never reported auto-reconnected')
  assert(res.manual.includes('main'), 'main listed for manual reconnect')
  assert(res.skipped.some(item => item.targetId === 'main' && item.reason === 'main-manual-reconnect'), 'main manual reason reported')
  equal(control.reloadCalls.length, 0, 'main reconnect never reloads')

  instances.set('ws-b', { state: 'running', isolationMode: 'normal', safeMode: false })
  control.reloadCalls.length = 0
  res = await fxB.actions.run({ action: 'reconnect', id: betaId }, hall)
  equal(res.ok, true, 'center-actions reconnect ok')
  equal(res.autoReload, false, 'center-actions propagates autoReload=false')
  equal(res.reachable, true, 'center-actions propagates reachable')
  assert(res.manual.includes('ws-b'), 'center-actions propagates manual target')
  equal(control.reloadCalls.length, 0, 'center-actions reconnect never reloads business host')
})

await section('failure compensation restores previous MCP attachment and allowlist', async () => {
  const { env, registry, center, actions } = fxB
  const gammaId = idOf('main', 'mcp', 'gamma')
  let res = await actions.run({ action: 'bind', id: gammaId, targetId: 'ws-b', mode: 'shared', confirmed: true }, hall)
  equal(res.ok, true, 'gamma shared bind baseline ok')
  assert(registry.get('ws-b').allowedGroups.includes('mcp:gamma'), 'gamma allowlist baseline present')
  const flaky = createCenterActions({
    ...env,
    connectorAction: async (e, input) => {
      if (input.action === 'bind' && input.mode === 'independent' && input.targetId === 'ws-b' && input.row?.name === 'gamma') {
        return { ok: false, code: 'UNAVAILABLE', error: 'simulated connector failure' }
      }
      return realConnectorAction(e, input)
    },
  })
  res = await flaky.run({ action: 'bind', id: gammaId, targetId: 'ws-b', mode: 'independent', confirmed: true }, hall)
  equal(res.ok, false, 'connector failure on tier switch reported')
  const row = center.get(gammaId, { human: true })
  const binding = row.bindings.find(b => b.spaceId === 'ws-b')
  assert(!!binding, 'previous binding restored in catalog')
  equal(binding.mode, 'shared', 'previous mode restored')
  equal(binding.enabled, true, 'previous enabled state restored')
  assert(registry.get('ws-b').allowedGroups.includes('mcp:gamma'), 'previous real allowlist effect restored')
  const gammaRows = readSpaceDirectMcpServers({ mainHome: fxB.root, spaceId: 'ws-b', installAnchor: ANCHOR, includeDisabled: true })
  assert(!Object.hasOwn(gammaRows, 'gamma'), 'failed independent import left no official direct connector')

  res = await flaky.run({ action: 'bind', id: gammaId, targetId: 'ws-b', mode: 'shared', confirmed: true }, hall)
  equal(res.ok, true, 'idempotent existing shared bind still ok')
  equal(res.effect, 'shared-allowed-groups', 'idempotent MCP probe returns real connector effect')
  assert(registry.get('ws-b').allowedGroups.includes('mcp:gamma'), 'shared allowlist remains')
})

// ---------------------------------------------------------------------------
// C. AI (actor.human=false) public-operation permissions

const fxC = makeFixture()

await section('AI actors: read-only list hides hidden sources and hidden bindings', async () => {
  const { actions } = fxC
  const mainSkill = idOf('main', 'skill', 'main-skill')
  const hiddenSkill = idOf('ws-hidden', 'skill', 'hidden-skill')
  let res = await actions.run({ action: 'bind', id: mainSkill, targetId: 'ws-hidden', mode: 'shared', confirmed: true }, hall)
  equal(res.ok, true, 'hall human can attach a resource to a hidden target')

  const hallList = actions.list(hall)
  assert(hallList.rows.some(r => r.id === hiddenSkill), 'hall human sees hidden source rows')
  assert(hallList.rows.find(r => r.id === mainSkill).bindings.some(b => b.spaceId === 'ws-hidden'), 'hall human sees hidden-target binding')
  for (const [actor, label] of [[aiMain, 'main AI'], [aiCollab, 'collab AI'], [aiSelf, 'self-only AI']]) {
    const listed = actions.list(actor)
    equal(listed.ok, true, `${label} list ok`)
    assert(!listed.rows.some(r => r.id === hiddenSkill), `${label} list hides hidden source row`)
    const row = listed.rows.find(r => r.id === mainSkill)
    assert(!!row, `${label} still sees public row`)
    assert(!row.bindings.some(b => b.spaceId === 'ws-hidden'), `${label} list hides hidden-target binding`)
    const spaceInfo = listed.spaces.find(s => s.id === 'ws-hidden')
    assert(!!spaceInfo && spaceInfo.hidden === true, `${label} spaces list marks hidden target with only hidden marker`)
    assert(!('isolationMode' in spaceInfo), `${label} hidden marker does not leak layout mode`)
  }
  res = await actions.run({ action: 'unbind', id: mainSkill, targetId: 'ws-hidden', confirmed: true }, hall)
  equal(res.ok, true, 'cleanup hidden-target binding')
})

await section('AI public operations: main assistant can use public operations but not protected or private sources', async () => {
  const { center, actions, spyActions, spyCalls, registry } = fxC
  const alphaId = idOf('main', 'mcp', 'alpha')
  const protectedSkill = idOf('ws-prot', 'skill', 'protected-skill')
  const mainSkill = idOf('main', 'skill', 'main-skill')
  const privateSkill = idOf('ws-a', 'skill', 'private-skill')
  const aMcp = idOf('ws-a', 'mcp', 'a-mcp')
  await actions.run({ action: 'visibility', id: privateSkill, visibility: 'private', confirmed: true }, wsA)
  await actions.run({ action: 'visibility', id: aMcp, visibility: 'private', confirmed: true }, wsA)

  spyCalls.length = 0
  let res = await spyActions.run({ action: 'test', id: alphaId }, aiMain)
  equal(res.ok, true, 'AI main can test a public MCP resource')
  equal(spyCalls.at(-1)?.action, 'test', 'AI main test routed to connector')
  res = await spyActions.run({ action: 'reconnect', id: alphaId }, aiMain)
  equal(res.ok, true, 'AI main can reconnect a public MCP resource')
  equal(spyCalls.at(-1)?.action, 'reconnect', 'AI main reconnect routed to connector')

  res = await spyActions.run({ action: 'enable', id: alphaId, enabled: false }, aiMain)
  equal(res.ok, true, 'AI main can toggle a public resource switch')
  res = await spyActions.run({ action: 'enable', id: alphaId, enabled: true }, aiMain)
  equal(res.ok, true, 'AI main can restore the public resource switch')
  res = await spyActions.run({ action: 'source', sourceId: 'main', enabled: false, confirmed: true }, aiMain)
  equal(res.ok, true, 'AI main can toggle the open main source switch')
  res = await spyActions.run({ action: 'source', sourceId: 'main', enabled: true }, aiMain)
  equal(res.ok, true, 'AI main can restore the open main source switch')

  res = await actions.run({ action: 'publish', resource: { kind: 'skill', name: 'ai-main-pool', version: '1.0.0', visibility: 'public' } }, aiMain)
  equal(res.ok, true, 'AI main with manage hall can register a public pool entry')
  res = await actions.run({ action: 'remove', id: idOf('pool', 'skill', 'ai-main-pool'), confirmed: true }, aiMain)
  equal(res.ok, true, 'AI main can remove an unused public pool entry')

  const forbidden = [
    [{ action: 'bind', id: protectedSkill, targetId: 'ws-collab', mode: 'shared', confirmed: true }, 'AI main cannot bind a protected source resource'],
    [{ action: 'publish', id: protectedSkill, confirmed: true }, 'AI main cannot publish a protected source resource'],
    [{ action: 'visibility', id: protectedSkill, visibility: 'private', confirmed: true }, 'AI main cannot change a protected source sharing option'],
    [{ action: 'enable', id: protectedSkill, enabled: false }, 'AI main cannot toggle a protected source resource'],
    [{ action: 'source', sourceId: 'ws-prot', enabled: false, confirmed: true }, 'AI main cannot toggle a protected source switch'],
    [{ action: 'source', id: protectedSkill, enabled: false }, 'AI main cannot toggle a protected source row'],
    [{ action: 'test', id: aMcp }, 'AI main cannot test a private resource'],
    [{ action: 'publish', id: privateSkill, confirmed: true }, 'AI main cannot publish a private resource'],
    [{ action: 'visibility', id: privateSkill, visibility: 'public', confirmed: true }, 'AI main cannot write a private resource'],
    [{ action: 'enable', id: aMcp, enabled: false }, 'AI main cannot toggle a private resource'],
  ]
  for (const [body, label] of forbidden) {
    res = await actions.run(body, aiMain)
    equal(res.code, 'forbidden', label)
  }
  res = await actions.run({ action: 'bind', id: mainSkill, targetId: 'ws-b', mode: 'shared', confirmed: true }, aiMain)
  equal(res.ok, true, 'AI main can attach a public resource to another open workspace')
  res = await actions.run({ action: 'unbind', id: mainSkill, targetId: 'ws-b', confirmed: true }, aiMain)
  equal(res.ok, true, 'AI main can detach that public attachment')
  assert(!registry.get('ws-b').allowedSkills.includes('main-skill'), 'public attachment cleanup removed the whitelist')
})

await section('AI collaboration tier: public operations and own imports allowed; public/other writes denied', async () => {
  const { actions, spyActions, spyCalls, registry, center } = fxC
  const alphaId = idOf('main', 'mcp', 'alpha')
  const mainSkill = idOf('main', 'skill', 'main-skill')
  const protectedSkill = idOf('ws-prot', 'skill', 'protected-skill')
  const privateSkill = idOf('ws-a', 'skill', 'private-skill')
  const aMcp = idOf('ws-a', 'mcp', 'a-mcp')
  const collabSkill = idOf('ws-collab', 'skill', 'collab-skill')

  let res = await actions.run({ action: 'bind', id: mainSkill, targetId: 'ws-collab', mode: 'shared', confirmed: true }, aiCollab)
  equal(res.ok, true, 'collab AI can import a public resource into its own workspace')
  equal(res.actualMode, 'target-instance-whitelist', 'collab import reports actual compatibility mode')
  assert(registry.get('ws-collab').allowedSkills.includes('main-skill'), 'own whitelist written')
  res = await actions.run({ action: 'unbind', id: mainSkill, targetId: 'ws-collab', confirmed: true }, aiCollab)
  equal(res.ok, true, 'collab AI can detach its own attachment')
  assert(!registry.get('ws-collab').allowedSkills.includes('main-skill'), 'own whitelist removed')

  res = await actions.run({ action: 'bind', id: mainSkill, targetId: 'ws-b', mode: 'shared', confirmed: true }, aiCollab)
  equal(res.code, 'forbidden', 'collab AI cannot attach resources to another workspace')
  assert(!registry.get('ws-b').allowedSkills.includes('main-skill'), 'refused cross-space collab bind left no whitelist')
  res = await actions.run({ action: 'unbind', id: mainSkill, targetId: 'ws-b', confirmed: true }, aiCollab)
  equal(res.code, 'forbidden', 'collab AI cannot unbind another workspace attachment')

  spyCalls.length = 0
  res = await spyActions.run({ action: 'test', id: alphaId }, aiCollab)
  equal(res.ok, true, 'collab AI can test a public MCP source')
  res = await spyActions.run({ action: 'reconnect', id: alphaId }, aiCollab)
  equal(res.ok, true, 'collab AI can reconnect a public MCP source')
  equal(spyCalls.at(-1)?.action, 'reconnect', 'collab reconnect routed')
  res = await spyActions.run({ action: 'enable', id: alphaId, enabled: false }, aiCollab)
  equal(res.ok, true, 'collab AI can toggle an already-open main resource switch')
  res = await spyActions.run({ action: 'enable', id: alphaId, enabled: true }, aiCollab)
  equal(res.ok, true, 'collab AI restores the open main resource switch')
  res = await spyActions.run({ action: 'source', sourceId: 'main', enabled: false, confirmed: true }, aiCollab)
  equal(res.ok, true, 'collab AI can toggle the already-open main source switch')
  res = await spyActions.run({ action: 'source', sourceId: 'main', enabled: true }, aiCollab)
  equal(res.ok, true, 'collab AI restores the open main source switch')

  res = await actions.run({ action: 'publish', id: collabSkill, confirmed: true }, aiCollab)
  equal(res.ok, true, 'collab AI can publish its own public resource to the pool')
  const poolCollab = idOf('pool', 'skill', 'collab-skill')
  assert(!!center.get(poolCollab, { human: true }), 'pool entry exists')
  res = await actions.run({ action: 'remove', id: poolCollab, confirmed: true }, aiCollab)
  equal(res.code, 'forbidden', 'collab AI cannot remove a public pool entry')
  res = await actions.run({ action: 'remove', id: poolCollab, confirmed: true }, aiManage)
  equal(res.ok, true, 'manage tier AI can remove the unused public pool entry')

  const forbidden = [
    [{ action: 'bind', id: protectedSkill, targetId: 'ws-collab', mode: 'shared', confirmed: true }, 'collab AI cannot bind a protected source resource'],
    [{ action: 'publish', id: protectedSkill, confirmed: true }, 'collab AI cannot publish a protected source resource'],
    [{ action: 'visibility', id: protectedSkill, visibility: 'private', confirmed: true }, 'collab AI cannot change a protected source sharing option'],
    [{ action: 'enable', id: protectedSkill, enabled: false }, 'collab AI cannot toggle a protected source resource'],
    [{ action: 'source', sourceId: 'ws-prot', enabled: false, confirmed: true }, 'collab AI cannot toggle a protected source switch'],
    [{ action: 'test', id: aMcp }, 'collab AI cannot test a private resource'],
    [{ action: 'publish', id: privateSkill, confirmed: true }, 'collab AI cannot publish a private resource'],
    [{ action: 'visibility', id: privateSkill, visibility: 'public', confirmed: true }, 'collab AI cannot write a private resource'],
    [{ action: 'enable', id: aMcp, enabled: false }, 'collab AI cannot toggle a private resource'],
    [{ action: 'source', sourceId: 'ws-a', enabled: false }, 'collab AI cannot toggle a source row of another workspace'],
  ]
  for (const [body, label] of forbidden) {
    res = await actions.run(body, aiCollab)
    equal(res.code, 'forbidden', label)
  }
})

await section('AI manage tier: open targets allowed; protected, hidden and explicitly narrowed targets refused', async () => {
  const { actions, registry, center } = fxC
  const mainSkill = idOf('main', 'skill', 'main-skill')
  const protectedSkill = idOf('ws-prot', 'skill', 'protected-skill')

  let res = await actions.run({ action: 'bind', id: mainSkill, targetId: 'ws-b', mode: 'shared', confirmed: true }, aiManage)
  equal(res.ok, true, 'manage AI can attach a public resource to another open workspace')
  assert(registry.get('ws-b').allowedSkills.includes('main-skill'), 'manage cross-workspace whitelist written')
  res = await actions.run({ action: 'unbind', id: mainSkill, targetId: 'ws-b', confirmed: true }, aiManage)
  equal(res.ok, true, 'manage AI can detach that cross-workspace attachment')
  assert(!registry.get('ws-b').allowedSkills.includes('main-skill'), 'manage cross-workspace whitelist removed')

  res = await actions.run({ action: 'bind', id: mainSkill, targetId: 'ws-prot', mode: 'shared', confirmed: true }, aiManage)
  equal(res.code, 'forbidden', 'manage AI cannot attach to a protected workspace target')
  res = await actions.run({ action: 'bind', id: mainSkill, targetId: 'ws-hidden', mode: 'shared', confirmed: true }, aiManage)
  equal(res.code, 'forbidden', 'manage AI cannot attach to a hidden workspace target')
  const previousPolicy=registry.get('ws-manage').instancePolicy
  registry.update('ws-manage',{instancePolicy:{...previousPolicy,outboundActions:{main:false}}})
  res = await actions.run({ action: 'bind', id: mainSkill, targetId: 'main', mode: 'shared', confirmed: true }, aiManage)
  equal(res.code, 'forbidden', 'main action mask is enforced even for management')
  registry.update('ws-manage',{instancePolicy:previousPolicy})
  res = await actions.run({action:'bind',id:mainSkill,targetId:'main',mode:'shared',confirmed:true},aiManage)
  equal(res.code,'conflict','a grant cannot attach a source back to itself')
  res = await actions.run({ action: 'bind', id: protectedSkill, targetId: 'ws-manage', mode: 'shared', confirmed: true }, aiManage)
  equal(res.code, 'forbidden', 'manage AI cannot bind a protected source resource')
  res = await actions.run({ action: 'visibility', id: protectedSkill, visibility: 'private', confirmed: true }, aiManage)
  equal(res.code, 'forbidden', 'manage AI cannot change a protected source sharing option')
  res = await actions.run({ action: 'publish', id: protectedSkill, confirmed: true }, aiManage)
  equal(res.code, 'forbidden', 'manage AI cannot publish a protected source resource')
  res = await actions.run({ action: 'enable', id: protectedSkill, enabled: false }, aiManage)
  equal(res.code, 'forbidden', 'manage AI cannot toggle a protected source resource')
  res = await actions.run({ action: 'source', sourceId: 'ws-prot', enabled: false, confirmed: true }, aiManage)
  equal(res.code, 'forbidden', 'manage AI cannot toggle a protected source switch')

  res = await actions.run({ action: 'publish', resource: { kind: 'skill', name: 'ai-manage-pool', version: '1.0.0', visibility: 'public' } }, aiManage)
  equal(res.ok, true, 'manage AI can register a public pool entry')
  res = await actions.run({ action: 'remove', id: idOf('pool', 'skill', 'ai-manage-pool'), confirmed: true }, aiManage)
  equal(res.ok, true, 'manage AI can remove an unused public pool entry')
  assert(!center.get(idOf('pool', 'skill', 'ai-manage-pool'), { human: true }), 'removed pool entry is gone from catalog')
})

await section('AI self-only tier: may import to itself only; no public changes even for its own published resource', async () => {
  const { actions, spyActions, spyCalls, registry } = fxC
  const mainSkill = idOf('main', 'skill', 'main-skill')
  const selfSkill = idOf('ws-self', 'skill', 'self-skill')
  const alphaId = idOf('main', 'mcp', 'alpha')

  let res = await actions.run({ action: 'bind', id: mainSkill, targetId: 'ws-self', mode: 'shared', confirmed: true }, aiSelf)
  equal(res.ok, true, 'self-only AI can import a public resource into its own workspace')
  assert(registry.get('ws-self').allowedSkills.includes('main-skill'), 'self whitelist written')
  res = await actions.run({ action: 'unbind', id: mainSkill, targetId: 'ws-self', confirmed: true }, aiSelf)
  equal(res.ok, true, 'self-only AI can detach its own attachment')
  assert(!registry.get('ws-self').allowedSkills.includes('main-skill'), 'self whitelist removed')

  res = await actions.run({ action: 'bind', id: mainSkill, targetId: 'ws-b', mode: 'shared', confirmed: true }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot attach to another workspace')

  res = await actions.run({ action: 'publish', resource: { kind: 'skill', name: 'ai-self-pool', version: '1.0.0', visibility: 'public' } }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot publish a standalone pool entry')
  res = await actions.run({ action: 'publish', id: selfSkill, confirmed: true }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot publish its own public resource to the pool')
  res = await actions.run({ action: 'visibility', id: selfSkill, visibility: 'private', confirmed: true }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot withdraw or change its published resource sharing')
  res = await actions.run({ action: 'enable', id: selfSkill, enabled: false }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot toggle its own published resource')
  res = await actions.run({ action: 'source', id: selfSkill, enabled: false }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot toggle its own published source row')
  res = await actions.run({ action: 'enable', id: alphaId, enabled: false }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot toggle a public main resource')
  res = await actions.run({ action: 'source', sourceId: 'main', enabled: false, confirmed: true }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot toggle a public source switch')
  spyCalls.length = 0
  res = await spyActions.run({ action: 'test', id: alphaId }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot test a public resource of another source')
  res = await spyActions.run({ action: 'reconnect', id: alphaId }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot reconnect a public service')
  equal(spyCalls.length, 0, 'self-only denials never reached the connector')

  const removeTarget = idOf('pool', 'skill', 'self-remove-target')
  res = await actions.run({ action: 'publish', resource: { kind: 'skill', name: 'self-remove-target', version: '1.0.0', visibility: 'public' } }, hall)
  equal(res.ok, true, 'hall seeded a public pool entry for removal test')
  res = await actions.run({ action: 'remove', id: removeTarget, confirmed: true }, aiSelf)
  equal(res.code, 'forbidden', 'self-only AI cannot remove public pool entries')
  res = await actions.run({ action: 'remove', id: removeTarget, confirmed: true }, hall)
  equal(res.ok, true, 'cleanup seeded public pool entry')
})

console.log(`\n${passed.length} sections, ${checks} assertions passed`)
console.log('PASS hall-next-effect')
cleanup()
