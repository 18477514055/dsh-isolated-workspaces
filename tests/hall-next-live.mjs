/**
 * task-76 临时实例一体验收（opt-in：DSH_HALL_TEST_REAL=1）。
 *
 * 仅使用 realpath 后的 mkdtemp 临时档案与临时项目目录；真实启动独立大厅与临时空间 Host，
 * 不连接真实用户档案、不驱动真实桌面进程、不调用模型、不联网安装。
 *
 * 覆盖：
 *  - 真实 HTTP 创建 quick / custom / template / copy 和旧 clone 入口（含重选目录与来源权限）；
 *  - 官方 cordis.patch.yml 等价写入 → 通过 /spaces/reload 真重启 → 官方设置与插件配置仍生效；
 *  - 资源中心 GET / 发布 / 可见性 / 移除，以及空间侧越权拒绝；
 *  - 现代实例（带 instancePolicy）内标准 Agent 可见并真实调用 workspaces_resources、
 *    workspaces_delegate_status，且本空间 workspace_inspect 可用；
 *  - 权限拒绝：对外动作收紧后不能管理主端、非委托发起者不能查他人委托、无会话/跨站/越权 HTTP 被拒。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseDocument } from 'yaml'
import { startHall } from '../lib/hall/standalone.js'
import { connectOwner } from '../lib/hall/owner.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { resolveDshInstall } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const PROBE = 'dsh-test-live-probe'
const GATE = 'DSH_HALL_TEST_REAL'
const mask = text => String(text)
  .replace(/(?:token=|Bearer |cookie[:= ]+)\S+/gi, '[masked]')
  .replace(/(?:x-hall-session["':\s]+)\S+/gi, 'x-hall-session: [masked]')
  .replace(/(mcpProxyToken["':\s]+)[^\s'"]+/gi, '$1[masked]')

// Serialized into the temporary space profile as a disposable fixture plugin.
// It never asserts inside the Host: it reports raw receipts for the parent test
// to judge, so one failure does not hide the others.
async function exercise(ctx, config) {
  const cwd = process.cwd()
  const report = {
    marker: config?.marker ?? null,
    workspaceId: process.env.DSH_WORKSPACE_ID || '',
    mode: process.env.DSH_WORKSPACES_ISOLATION,
    pid: process.pid,
    cwd,
    startedAt: Date.now(),
  }
  try {
    const { sessionId } = await ctx.sessionController.create({ cwd, agentPreset: 'standard' })
    const agent = ctx.agents.get(sessionId)
    report.sessionId = sessionId
    const need = ['workspace_inspect', 'workspace_extensions', 'workspaces_resources', 'workspaces_delegate', 'workspaces_delegate_status']
    let visible = new Set()
    for (let i = 0; i < 120; i++) {
      visible = ctx.tools.visible(agent)
      if (need.every(n => visible.has(n))) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    report.visible = (typeof visible?.keys === 'function' ? [...visible.keys()] : [...visible]).map(String).sort()
    let n = 0
    const call = async (name, args) => {
      const tool = ctx.tools.registered(name, agent)
      if (!tool) return { ok: false, error: 'not registered' }
      try {
        const r = await tool.execute(args, {
          agent, sessionId, cwd, callId: 'live-' + (++n), signal: AbortSignal.timeout(20000),
        })
        return {
          ok: r?.ok === true,
          error: r?.error || null,
          text: typeof r?.text === 'string' ? r.text.slice(0, 3000) : '',
          data: typeof r?.data === 'string' ? r.data.slice(0, 120000) : null,
        }
      } catch (e) {
        return { ok: false, error: String(e?.message || e).slice(0, 400) }
      }
    }
    report.inspect = await call('workspace_inspect', { section: 'overview' })
    report.extensions = await call('workspace_extensions', {scope:'space',kind:'skill',action:'list'})
    report.resources = await call('workspaces_resources', { action: 'list' })
    report.roster = await call('workspaces_delegate_status', { action: 'roster' })
    // Collaboration does not imply that a manually disabled main action is granted.
    report.mainDenied = await call('workspace_inspect', { section: 'main', mainAction: 'stop' })
    report.delegateDenied = await call('workspaces_delegate_status', {
      action: 'status', spaceId: process.env.DSH_WORKSPACE_ID, sessionId: 'live-missing-session',
    })
    try {
      const skills = ctx.get?.('skills') || ctx.skills
      if (skills?.get) {
        const g = await skills.get('dsh-workspace-guide', { scope: agent, cwd })
        report.guide = g
          ? { found: true, provider: g.provider || null, hasResources: /workspaces_resources/.test(String(g.content || '')) }
          : { found: false }
      } else report.guide = { missing: true }
    } catch (e) { report.guide = { error: String(e?.message || e).slice(0, 300) } }
    report.done = true
  } catch (e) {
    report.error = String(e?.message || e).slice(0, 600)
  }
  try {
    fs.writeFileSync('report.tmp', JSON.stringify(report))
    fs.renameSync('report.tmp', 'report.json')
  } catch {}
}

function prepareMain(mainHome) {
  const desktop = path.join(mainHome, 'profiles', 'desktop')
  const mod = path.join(desktop, 'node_modules', PROBE)
  fs.mkdirSync(path.join(mod, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(mod, 'package.json'), JSON.stringify({
    name: PROBE, version: '1.0.0', description: 'Disposable live test probe',
    type: 'module', main: 'lib/index.js', dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  fs.writeFileSync(path.join(mod, 'cordis.patch.yml'), `- insert:\n    - id: ${PROBE}\n      name: ${PROBE}\n`)
  fs.writeFileSync(path.join(mod, 'lib', 'index.js'), [
    "import fs from 'node:fs'",
    exercise.toString(),
    "export const inject = ['tools', 'sessionController', 'agents', 'skills']",
    'export function apply(ctx, config) {',
    '  const timer = setTimeout(() => { void exercise(ctx, config) }, 2000)',
    '  return () => clearTimeout(timer)',
    '}',
    'export default { inject, apply }',
  ].join('\n'))
  fs.writeFileSync(path.join(desktop, 'package.json'), JSON.stringify({
    name: 'fixture-desktop',
    dependencies: { [PROBE]: '1.0.0' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', PROBE] } },
  }))
  fs.writeFileSync(path.join(mainHome, 'AGENTS.md'), '# Main instructions\nLIVE-MAIN-V1\n')
}

const jsTag = { tag: 'tag:yaml.org,2002:js', resolve: value => value }
// Official ConfigEditor appends {id, config} rows outside the managed block when
// no top-level override row exists yet (see hall-next-drift.mjs).
function officialAppendRows(file, rows) {
  const doc = parseDocument(fs.readFileSync(file, 'utf8'), { customTags: [jsTag] })
  assert.equal(doc.errors.length, 0, 'fixture cordis.patch.yml must parse')
  for (const row of rows) doc.add(doc.createNode(row))
  fs.writeFileSync(file, String(doc))
}

function payloadOf(receipt, label) {
  assert.equal(receipt?.ok, true, `${label} failed: ${receipt?.error || '(no error)'}`)
  assert.ok(typeof receipt.data === 'string' && receipt.data.length > 0, `${label} returned no data`)
  const payload = JSON.parse(receipt.data)
  assert.equal(payload.ok, true, `${label} payload not ok: ${JSON.stringify(payload).slice(0, 400)}`)
  return payload
}

async function waitReport(file, timeoutMs = 60000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (fs.existsSync(file)) {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
    }
    await delay(100)
  }
  return null
}

async function waitStatus(hostManager, id, check, timeoutMs = 20000) {
  const until = Date.now() + timeoutMs
  let status
  while (Date.now() < until) {
    status = hostManager.getStatus(id)
    if (check(status)) return status
    await delay(100)
  }
  return status
}

function assertAgentReport(report, { copyId, marker, mode }) {
  assert.ok(report, 'fixture Agent report missing')
  assert.ok(!report.error, `fixture Agent error: ${mask(report.error)}`)
  assert.equal(report.workspaceId, copyId, 'fixture ran in the wrong workspace')
  assert.equal(report.mode,mode,'child must actually start in the requested mode')
  assert.ok(Number.isSafeInteger(report.pid)&&report.pid>0)
  assert.equal(report.marker, marker, 'fixture plugin official config marker mismatch')
  for (const name of ['workspace_inspect', 'workspace_extensions', 'workspaces_resources', 'workspaces_delegate', 'workspaces_delegate_status']) {
    assert.ok(report.visible.includes(name), `Agent missing visible tool ${name}; visible=${report.visible.join(',')}`)
  }
  const inspect = payloadOf(report.inspect, 'workspace_inspect')
  assert.equal(inspect.overview?.spaceId, copyId, 'workspace_inspect returned another space')
  assert.equal(inspect.overview?.spaceName, 'Live Copy', 'workspace_inspect name')
  assert.equal(inspect.overview?.mandatorySkill, 'dsh-workspace-guide', 'guide skill missing from overview')
  assert.equal(inspect.overview.credentials?.isolatedLocalOnly,true,'copies never borrow an account by default')
  assert.equal(inspect.overview.credentials.mainRefCount,0)
  assert.ok(!inspect.overview.credentials.localRefKeys.includes('SOURCE_TEST_ONLY'))
  const own=payloadOf(report.extensions,'workspace_extensions list')
  assert.equal(own.scope,'space'); assert.equal(own.kind,'skill'); assert.ok(Array.isArray(own.items))

  const resources = payloadOf(report.resources, 'workspaces_resources list')
  assert.ok(Array.isArray(resources.rows), 'workspaces_resources rows not array')
  assert.ok(resources.rows.some(r => r.id === `main:plugin:${PROBE}`), 'workspaces_resources missing main fixture plugin row')
  assert.ok(resources.rows.some(r => r.id === `pool:plugin:${PROBE}` && r.sourceId === 'pool'), 'workspaces_resources missing published pool row')
  assert.ok(Array.isArray(resources.spaces) && resources.spaces.some(s => s.id === copyId), 'workspaces_resources missing own space')

  const roster = payloadOf(report.roster, 'workspaces_delegate_status roster')
  assert.ok(Array.isArray(roster.roster), 'delegate roster not array')

  assert.equal(report.mainDenied?.ok, false, 'an explicit main:false must deny management in the calling workspace')
  assert.match(String(report.mainDenied?.error || ''), /不允许管理主端|Main management unavailable/i, 'main denial reason')
  assert.equal(report.delegateDenied?.ok, false, 'non-owner delegate status must be denied')
  assert.match(String(report.delegateDenied?.error || ''), /委托|delegation|NOT_DELEGATION_OWNER/i, 'delegate denial reason')

  assert.equal(report.guide?.found, true, `guide skill not readable by Agent: ${JSON.stringify(report.guide)}`)
  assert.equal(report.guide?.hasResources, true, 'guide skill does not mention workspaces_resources')
}

for (const mode of ['normal', 'isolated']) {
  test(`live ${mode}: HTTP quick/custom/template/copy/legacy clone, official restart, resource center, Agent tools and denials`, { skip: !process.env[GATE] }, async t => {
    const install = resolveDshInstall()
    assert.ok(install.executablePath && install.installAnchor && install.dshBinPath, 'DSH install could not be resolved')
    const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), `peers-live-${mode}-`))
    const mainHome = path.join(root, 'home')
    const homeEnv = {
      USERPROFILE: root, HOME: root, APPDATA: root, LOCALAPPDATA: root,
      DSH_HOME: mainHome, DSH_MAIN_HOME: mainHome, DSH_AGENTS_HOME: path.join(root, '.agents'),
      TEMP: root, TMP: root, TMPDIR: root,
    }
    const saved = Object.fromEntries(Object.keys(homeEnv).map(k => [k, process.env[k]]))
    Object.assign(process.env, homeEnv)
    const approvals = [],mainCalls=[]
    const childStderr = []
    let hall
    let handle
    let registry
    t.after(async () => {
      try { await hall?.close({ all: true }) } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k]
          else process.env[k] = v
        }
        safeRemoveDir(root)
      }
    })
    if (childStderr.length) t.diagnostic(mask(Buffer.concat(childStderr).toString('utf8').slice(-1200)))

    prepareMain(mainHome)
    const dirs = {
      quick: path.join(root, 'projects', 'quick'),
      source: path.join(root, 'projects', 'source'),
      template: path.join(root, 'projects', 'template'),
      legacy: path.join(root, 'projects', 'legacy'),
      copy: path.join(root, 'projects', 'copy'),
    }
    for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true })

    const connect = async opts => {
      registry = opts.registry
      if (mode === 'isolated') {
        handle = await connectOwner(opts)
        return handle
      }
      const manager = new SpaceHostManager({
        ...install, registry: opts.registry, getHallOrigin: () => opts.hallOrigin,
        keepAliveMs: 0, bootTimeoutMs: 60000,
      })
      const spawn = manager.spawnChild.bind(manager)
      manager.spawnChild = (exe, args, options) => {
        const keep = /^(SystemRoot|WINDIR|PATH|PATHEXT|COMSPEC|ProgramFiles(?:\(x86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ELECTRON_RUN_AS_NODE|DSH_(?:HALL_(?:TOKEN|ORIGIN)|HOME|AGENTS_HOME|MAIN_HOME|INSTALL_ANCHOR|WORKSPACE_ID|WORKSPACES_(?:MODE|ISOLATION|CONTROL_SCOPE|SPACE_ID|MAIN_HOME)))$/i
        const env = Object.fromEntries(Object.entries(options.env).filter(([k]) => keep.test(k)))
        for (const p of [options.cwd, env.DSH_HOME, env.DSH_AGENTS_HOME, env.DSH_MAIN_HOME]) {
          assert.ok(String(p).startsWith(root + path.sep), `child path escaped temp root: ${p}`)
        }
        const child = spawn(exe, args, {
          ...options,
          env: { ...homeEnv, ...env, TEMP: root, TMP: root, TMPDIR: root, DSH_TELEMETRY_DISABLED: '1' },
        })
        child.stderr.on('data', chunk => childStderr.push(chunk))
        return child
      }
      handle = { hostManager: manager, close: () => manager.stopAll() }
      return handle
    }

    hall = await startHall({
      mainHome,
      installAnchor: install.installAnchor,
      executablePath: install.executablePath,
      onMain: action => { mainCalls.push(action);throw new Error('live test must not control a real desktop') },
      approvePeer: async id => { approvals.push(id);return false },
    }, connect)
    const origin = hall.origin
    const ticket = hall.url.split('#')[1]
    let hallSession = ''
    async function hallRaw(route, { method = 'GET', body, headers = {}, timeoutMs = 60000, auth = true } = {}) {
      const res = await fetch(origin + '/dsh-isolated-workspaces' + route, {
        method,
        headers: {
          origin, 'sec-fetch-site': 'same-origin',
          ...(auth && hallSession ? { 'x-hall-session': hallSession } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await res.text()
      let data = null
      try { data = JSON.parse(text) } catch {}
      return { status: res.status, data, text }
    }
    async function hallJson(route, opts = {}) {
      const r = await hallRaw(route, opts)
      assert.ok(r.status === 200, `${opts.method || 'GET'} ${route} -> HTTP ${r.status}: ${mask(r.text).slice(0, 500)}`)
      return r.data
    }
    const login = await fetch(origin + '/session', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket }), redirect: 'error', signal: AbortSignal.timeout(10000),
    })
    assert.equal(login.status, 200, 'hall session login failed')
    hallSession = (await login.json()).session
    assert.ok(hallSession, 'hall session missing')

    // ── 1. Quick has only name and folder. Exercise both isolation modes on the editable paths below.
    const quickRes = await hallJson('/spaces/create', {
      method: 'POST', body: { creationMode: 'quick', name: 'Live Quick', primaryDir: dirs.quick },
    })
    const quick = quickRes.space
    assert.ok(quick?.id, 'quick creation returned no space')
    assert.equal(quickRes.ok, true)
    assert.equal(quick.creationMode, 'quick')
    assert.equal(quick.isolationMode, 'normal')
    assert.deepEqual(quick.plugins, [], 'quick must not copy third-party plugins')
    assert.deepEqual(quick.models?.allowed || [], [], 'quick must start with blank models')
    assert.equal(quick.reuseMainAccount, false, 'quick must not reuse main account')
    assert.equal(quick.instancePolicy?.outbound, 'manage')
    assert.equal(quick.instancePolicy?.inboundOrigin,'default')
    assert.equal(quick.instancePolicy?.showStatus,true)
    assert.equal(quick.instancePolicy?.inbound, 'open')
    assert.equal(quick.instancePolicy?.features?.guide, true)
    assert.equal(quick.instancePolicy?.features?.context, false)
    assert.equal(path.resolve(quick.primaryDir), path.resolve(dirs.quick))
    const quickHome = path.join(mainHome, 'workspaces', quick.id)
    assert.match(fs.readFileSync(path.join(quickHome, 'AGENTS.md'), 'utf8'), /LIVE-MAIN-V1/, 'quick should copy global instructions once')
    const quickPkg = JSON.parse(fs.readFileSync(path.join(quickHome, 'profiles', 'web', 'package.json'), 'utf8'))
    assert.ok(!quickPkg.dsh.profile.bundles.includes(PROBE), 'quick profile must not include fixture plugin')
    assert.ok(!fs.existsSync(path.join(mainHome, 'workspaces', quick.id, 'sessions')), 'quick must not copy sessions')
    // Changing main after creation must not leak into the already-created quick instance.
    fs.writeFileSync(path.join(mainHome, 'AGENTS.md'), '# Main instructions\nLIVE-MAIN-V2\n')
    assert.match(fs.readFileSync(path.join(quickHome, 'AGENTS.md'), 'utf8'), /LIVE-MAIN-V1/, 'quick instructions must stay independent after creation')

    const srcRes = await hallJson('/spaces/create', {
      method: 'POST',
      body: {
        creationMode: 'custom', name: 'Live Source', primaryDir: dirs.source, isolationMode: mode,
        plugins: [PROBE], guideSkillExtra: 'LIVE-GUIDE-EXTRA',
        context: { spacePrompt: 'LIVE-SPACE-PROMPT', mandatoryBlocks: [], sourceOverrides: {} },
        instancePolicy: { outbound: 'collab', outboundActions:{main:false}, inbound: 'protected', showStatus:false, features: { guide: true } },
      },
    })
    const source = srcRes.space
    assert.ok(source?.id && source.id !== quick.id, 'source creation failed')
    assert.equal(source.creationMode, 'custom')
    assert.equal(source.isolationMode,mode)
    assert.equal(source.instancePolicy?.inbound, 'protected')
    assert.equal(source.instancePolicy.inboundOrigin,'manual')
    assert.equal(source.instancePolicy.outboundActions.main,false)
    assert.equal(source.instancePolicy.outboundActions.collab,true)
    assert.ok(source.plugins.includes(PROBE), 'source did not keep fixture plugin')
    assert.equal(source.guideSkillExtra, 'LIVE-GUIDE-EXTRA')
    assert.equal(source.context?.spacePrompt, 'LIVE-SPACE-PROMPT')
    const srcHome = path.join(mainHome, 'workspaces', source.id)
    fs.mkdirSync(path.join(srcHome, 'sessions', 'fixture'), { recursive: true })
    fs.writeFileSync(path.join(srcHome, 'sessions', 'fixture', 'session.jsonl'), '{"type":"fixture"}\n')
    fs.writeFileSync(path.join(srcHome,'.credentials.local.yaml'),'version: 1\nrefs:\n  SOURCE_TEST_ONLY: fixture-not-portable\n')
    const draft=await hallJson('/spaces/copy-source?id='+encodeURIComponent(source.id))
    assert.equal(draft.source.primaryDir,undefined);assert.equal(draft.source.extraDirs,undefined)
    assert.deepEqual(draft.source.instancePolicy,source.instancePolicy)
    assert.doesNotMatch(JSON.stringify(draft),/SOURCE_TEST_ONLY|fixture-not-portable/)

    // This template deliberately has an unavailable model and a missing pool item.
    // The selected runtime mode sets the inbound defaults; neither reference should
    // prompt a replacement, auto-start a host or bind a same-name Main plugin.
    const tplName='Live template '+mode, unavailable='absent-provider/not-installed'
    await hallJson('/templates/save',{method:'POST',body:{name:tplName,template:{isolationMode:mode,
      models:{allowed:[unavailable],defaultModel:unavailable},poolBindings:[{id:`pool:plugin:${PROBE}`,mode:'shared'}],
      context:{spacePrompt:'preset only'}}}})
    const templateRes=await hallJson('/spaces/create',{method:'POST',body:{creationMode:'template',templateRef:tplName,
      primaryDir:dirs.template,name:'Live Template',context:{spacePrompt:'edited for this instance'}}})
    const fromTemplate=templateRes.space
    assert.equal(fromTemplate.creationMode,'template');assert.equal(fromTemplate.isolationMode,mode)
    assert.equal(fromTemplate.instancePolicy.outbound,'manage')
    assert.equal(fromTemplate.instancePolicy.inbound,mode==='isolated'?'hidden':'open')
    assert.equal(fromTemplate.instancePolicy.showStatus,mode!=='isolated')
    assert.equal(fromTemplate.instancePolicy.inboundOrigin,'default')
    assert.equal(fromTemplate.models.defaultModel,unavailable)
    assert.equal(fromTemplate.context.spacePrompt,'edited for this instance')
    assert.equal(registry.getTemplate(tplName).context.spacePrompt,'preset only')
    assert.ok(!fromTemplate.plugins.includes(PROBE))
    assert.equal(templateRes.appSettingsApplied.poolBindings.skipped[0].reason,'missing_from_pool')

    // The old /spaces/clone API projects into the same safe copy path.
    const legacyRes=await hallJson('/spaces/clone',{method:'POST',body:{sourceId:source.id,overrides:{name:'Legacy clone',primaryDir:dirs.legacy}}})
    const legacy=legacyRes.space
    assert.equal(legacy.creationMode,'copy');assert.equal(legacy.copyFrom,source.id)
    assert.equal(legacy.isolationMode,mode);assert.equal(legacy.primaryDir,dirs.legacy)
    assert.deepEqual(legacy.instancePolicy,source.instancePolicy)
    assert.equal(legacy.reuseMainAccount,false)
    assert.ok(!fs.existsSync(path.join(mainHome,'workspaces',legacy.id,'.credentials.local.yaml')))

    const copyRes = await hallJson('/spaces/create', {
      method: 'POST', body: { creationMode: 'copy', copyFrom: source.id, name: 'Live Copy', primaryDir: dirs.copy },
    })
    const copy = copyRes.space
    assert.ok(copy?.id && copy.id !== source.id && copy.id !== quick.id, 'copy creation failed')
    assert.equal(copy.creationMode, 'copy')
    assert.equal(copy.copyFrom, source.id)
    assert.equal(copy.isolationMode, mode, 'copy inherits isolation mode')
    assert.equal(copy.instancePolicy?.outbound, 'collab', 'copy inherits outbound tier')
    assert.equal(copy.instancePolicy?.inbound, 'protected', 'copy inherits inbound protection')
    assert.equal(copy.instancePolicy?.features?.guide, true)
    assert.deepEqual(copy.instancePolicy,source.instancePolicy)
    assert.ok(copy.plugins.includes(PROBE), 'copy must inherit source plugins')
    assert.equal(copy.guideSkillExtra, 'LIVE-GUIDE-EXTRA', 'copy must inherit guide extra')
    assert.equal(copy.context?.spacePrompt, 'LIVE-SPACE-PROMPT', 'copy must inherit context')
    assert.equal(path.resolve(copy.primaryDir), path.resolve(dirs.copy), 'copy must use newly selected directory')
    assert.notEqual(path.resolve(copy.primaryDir), path.resolve(source.primaryDir))
    const copyHome = path.join(mainHome, 'workspaces', copy.id)
    assert.ok(!fs.existsSync(path.join(copyHome, 'sessions', 'fixture', 'session.jsonl')), 'copy must not carry source sessions')
    assert.equal(copy.reuseMainAccount, false, 'copy must not silently reuse main account')
    assert.ok(!fs.existsSync(path.join(copyHome,'.credentials.local.yaml')))
    const copyPatch=fs.readFileSync(path.join(copyHome,'profiles','web','cordis.patch.yml'),'utf8')
    assert.match(copyPatch,/isolatedLocalOnly:\s*true/);assert.match(copyPatch,/mainPath:\s*''/)
    const installed=path.join(copyHome,'profiles','web','node_modules',PROBE)
    const expected=mode==='isolated'?path.join(copyHome,'profiles','web','isolated-plugins',PROBE):path.join(mainHome,'profiles','desktop','node_modules',PROBE)
    assert.equal(fs.realpathSync.native(installed),fs.realpathSync.native(expected))

    const badCopy = await hallRaw('/spaces/create', {
      method: 'POST', body: { creationMode: 'copy', copyFrom: source.id, name: 'Bad Copy' },
    })
    assert.equal(badCopy.status, 500, 'copy without primaryDir should be rejected')
    assert.equal(badCopy.data?.ok, false)
    assert.match(String(badCopy.data?.error || ''), /主工作目录|primary directory|Reselect/i)
    const diskRegistry = new WorkspaceRegistry({ mainHome })
    const created=[quick,source,fromTemplate,legacy,copy]
    assert.equal(diskRegistry.list({ includeArchived: true }).length, created.length, 'failed copy must not create a record')
    const events=diskRegistry.getEventHistory().filter(e=>e.category==='workspace-created')
    for(const instance of created){
      assert.equal(events.filter(e=>e.spaceId===instance.id).length,1)
      assert.equal(handle.hostManager.getStatus(instance.id).state,'stopped','creation must not auto-start')
    }
    const warning=events.find(e=>e.spaceId===fromTemplate.id)
    assert.equal(warning.severity,'warning');assert.match(warning.message,/1 skipped/);assert.match(warning.message,/Model not verified/)

    // ── 2. 资源中心：大厅列出 / 发布主端插件 / 可见性 / 空间侧越权拒绝 ───────
    const rc0 = await hallJson('/resource-center')
    assert.equal(rc0.ok, true)
    assert.ok(Array.isArray(rc0.rows) && Array.isArray(rc0.spaces))
    assert.ok(Array.isArray(rc0.connectors), 'connectors array missing')
    const mainRow = rc0.rows.find(r => r.id === `main:plugin:${PROBE}`)
    assert.ok(mainRow, `main fixture plugin row missing; first rows: ${rc0.rows.slice(0, 8).map(r => r.id).join(', ')}`)
    assert.equal(mainRow.sourceId, 'main')
    assert.equal(mainRow.kind, 'plugin')
    assert.ok(rc0.spaces.some(s => s.id === copy.id), 'resource center spaces missing copy instance')
    assert.ok(!JSON.stringify(rc0).includes(root.replace(/\\/g, '\\\\')), 'resource center leaked absolute fixture path')

    const poolId = `pool:plugin:${PROBE}`
    const published = await hallJson('/resource-center', {
      method: 'POST', body: { action: 'publish', id: mainRow.id, confirmed: true },
    })
    assert.equal(published.ok, true, `publish failed: ${mask(JSON.stringify(published)).slice(0, 400)}`)
    const rc1 = await hallJson('/resource-center')
    const poolRow = rc1.rows.find(r => r.id === poolId)
    assert.ok(poolRow, 'published pool row missing from GET /resource-center')
    assert.equal(poolRow.sourceId, 'pool')
    assert.equal(poolRow.visibility, 'public')

    const priv = await hallJson('/resource-center', {
      method: 'POST', body: { action: 'visibility', id: poolId, visibility: 'private', confirmed: true },
    })
    assert.equal(priv.ok, true)
    assert.equal((await hallJson('/resource-center')).rows.find(r => r.id === poolId)?.visibility, 'private')
    const pubAgain = await hallJson('/resource-center', {
      method: 'POST', body: { action: 'visibility', id: poolId, visibility: 'public', confirmed: true },
    })
    assert.equal(pubAgain.ok, true)
    assert.equal((await hallJson('/resource-center')).rows.find(r => r.id === poolId)?.visibility, 'public')

    // Hall HTTP permission denials.
    const noSession = await hallRaw('/resource-center', { auth: false })
    assert.equal(noSession.status, 401, 'hall route without session must be 401')
    const crossSite = await hallRaw('/resource-center', {
      method: 'POST', body: { action: 'remove', id: poolId, confirmed: true }, headers: { 'sec-fetch-site': 'cross-site' },
    })
    assert.equal(crossSite.status, 403, 'cross-site hall mutation must be 403')
    const noOrigin = await fetch(origin + '/dsh-isolated-workspaces/resource-center', {
      method: 'POST', headers: { 'x-hall-session': hallSession, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'remove', id: poolId, confirmed: true }), redirect: 'error',
    })
    await noOrigin.text()
    assert.equal(noOrigin.status, 403, 'hall mutation without Origin must be 403')

    // ── 3. 启动现代 copy 实例：Agent 可见新工具并真实工作 ────────────────────
    const startRes = await hallJson('/spaces/start', { method: 'POST', body: { id: copy.id }, timeoutMs: 120000 })
    assert.equal(startRes.ok, true)
    assert.equal(startRes.runtime?.state, 'running')
    const status1 = await waitStatus(handle.hostManager, copy.id, s => s?.state === 'running' && s.launchUrl && s.origin, 20000)
    assert.ok(status1?.launchUrl && status1?.origin, `space host origin/launchUrl unavailable: ${JSON.stringify(status1)}`)
    const reportFile = path.join(dirs.copy, 'report.json')
    const report1 = await waitReport(reportFile, 60000)
    assert.ok(report1, `Agent probe did not finish on first boot (stderr: ${mask(Buffer.concat(childStderr).toString('utf8').slice(-800))})`)
    assertAgentReport(report1, { copyId: copy.id, marker: null, mode })
    assert.deepEqual(approvals,[],'read-only calls must not ask the retired Hall approval callback')
    assert.deepEqual(mainCalls,[],'main:false must block before any desktop request')

    // ── 4. 空间内 HTTP：策略读取、官方配置、越权拒绝 ───────────────────────
    async function loginSpace(status) {
      const loginRes = await fetch(status.launchUrl, {
        redirect: 'manual', headers: { connection: 'close' }, signal: AbortSignal.timeout(10000),
      })
      assert.equal(loginRes.status, 303, 'space launch login must redirect')
      const cookie = loginRes.headers.get('set-cookie')?.split(';')[0]
      assert.ok(cookie, 'space login cookie missing')
      return cookie
    }
    async function spaceReq(status, cookie, route, { method = 'GET', body, headers = {}, timeoutMs = 30000 } = {}) {
      const res = await fetch(status.origin + '/dsh-isolated-workspaces' + route, {
        method,
        headers: {
          cookie, origin: status.origin, 'sec-fetch-site': 'same-origin',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await res.text()
      let data = null
      try { data = JSON.parse(text) } catch {}
      return { status: res.status, data, text }
    }
    const cookie1 = await loginSpace(status1)
    const policy1 = await spaceReq(status1, cookie1, '/instance-policy')
    assert.equal(policy1.status, 200, mask(policy1.text).slice(0, 400))
    assert.equal(policy1.data?.ok, true)
    assert.equal(policy1.data.policy?.inbound, 'protected')
    assert.equal(policy1.data.policy?.outbound, 'collab')
    assert.equal(policy1.data.policy.outboundActions.main,false)
    assert.equal(policy1.data.policy.showStatus,false)
    assert.equal(policy1.data.policy?.features?.guide, true)
    assert.equal(policy1.data.needsReload, false)

    const capBefore = await spaceReq(status1, cookie1, '/hall/capabilities', {
      method: 'POST', body: { action: 'inspect', sessionId: report1.sessionId },
    })
    assert.equal(capBefore.status, 200, mask(capBefore.text).slice(0, 500))
    assert.equal(capBefore.data?.ok, true, `capabilities inspect failed: ${mask(capBefore.text).slice(0, 400)}`)
    assert.notEqual(capBefore.data.parallel, 37, 'official agent-loop override must not be active before restart')

    // Space-side permission denials: own shared connection only, no hall removal,
    // no POST without Origin.
    const spaceDenied = await spaceReq(status1, cookie1, '/resource-center', {
      method: 'POST', body: { action: 'remove', id: `main:plugin:${PROBE}`, confirmed: true },
    })
    assert.equal(spaceDenied.status, 409, `space remove should be 409: ${mask(spaceDenied.text).slice(0, 400)}`)
    assert.equal(spaceDenied.data?.ok, false)
    assert.equal(spaceDenied.data?.code, 'forbidden', `space remove code: ${JSON.stringify(spaceDenied.data)}`)
    const spaceNoOrigin = await fetch(status1.origin + '/dsh-isolated-workspaces/instance-policy', {
      method: 'POST', headers: { cookie: cookie1, 'content-type': 'application/json' },
      body: JSON.stringify({ instancePolicy: { outbound: 'manage' } }), redirect: 'error',
    })
    await spaceNoOrigin.text()
    assert.equal(spaceNoOrigin.status, 403, 'space mutation without Origin must be 403')

    // ── 5. 官方配置等价写入 → /spaces/reload 真重启 → 仍生效 ─────────────────
    const patchFile = path.join(copyHome, 'profiles', 'web', 'cordis.patch.yml')
    assert.ok(!/official-local-v1|maxParallelToolCalls:\s*37/.test(fs.readFileSync(patchFile, 'utf8')))
    officialAppendRows(patchFile, [
      { id: 'agent-loop', config: { maxParallelToolCalls: 37 } },
      { id: PROBE, config: { marker: 'official-local-v1' } },
    ])
    const beforeReload = handle.hostManager.getStatus(copy.id)
    fs.rmSync(reportFile, { force: true })
    fs.rmSync(path.join(dirs.copy, 'report.tmp'), { force: true })
    const reloadRes = await hallJson('/spaces/reload', { method: 'POST', body: { id: copy.id }, timeoutMs: 120000 })
    assert.equal(reloadRes.ok, true)
    assert.equal(reloadRes.runtime?.state, 'running', `reload runtime: ${JSON.stringify(reloadRes.runtime)?.slice(0, 300)}`)
    const status2 = await waitStatus(handle.hostManager, copy.id, s => s?.state === 'running' && s.launchUrl && s.origin && s.startedAt > beforeReload.startedAt, 20000)
    assert.ok(status2?.startedAt > beforeReload.startedAt, 'space host did not actually restart')
    // Official ConfigEditor appends {id,config} with yaml document.add; because the
    // generated file ends in the managed:end comment, the appended rows can land
    // BEFORE that comment. If the generator treats them as managed rows, the next
    // generateSpaceProfile wipes them — check the file right after regeneration.
    const afterPatch = fs.readFileSync(patchFile, 'utf8')
    const tail = mask(afterPatch.slice(-320))
    assert.ok(/official-local-v1/.test(afterPatch), `official plugin config override was removed by restart regeneration (appended row likely swallowed by the managed:end marker); tail=${tail}`)
    assert.ok(/maxParallelToolCalls:\s*37/.test(afterPatch), `official agent-loop override was removed by restart regeneration (appended row likely swallowed by the managed:end marker); tail=${tail}`)
    const report2 = await waitReport(reportFile, 60000)
    assert.ok(report2, `Agent probe did not finish after restart (stderr: ${mask(Buffer.concat(childStderr).toString('utf8').slice(-800))})`)
    assertAgentReport(report2, { copyId: copy.id, marker: 'official-local-v1', mode })
    assert.notEqual(report2.pid,report1.pid,'restart must produce a report from a new Host process')
    assert.notEqual(report2.sessionId,report1.sessionId)
    assert.deepEqual(approvals,[]);assert.deepEqual(mainCalls,[])

    const cookie2 = await loginSpace(status2)
    const capAfter = await spaceReq(status2, cookie2, '/hall/capabilities', {
      method: 'POST', body: { action: 'inspect', sessionId: report2.sessionId },
    })
    assert.equal(capAfter.status, 200, mask(capAfter.text).slice(0, 500))
    assert.equal(capAfter.data?.ok, true, `capabilities after restart failed: ${mask(capAfter.text).slice(0, 400)}`)
    assert.equal(capAfter.data.parallel, 37, 'official agent-loop setting did not take effect after real restart')
    const policy2 = await spaceReq(status2, cookie2, '/instance-policy')
    assert.equal(policy2.data?.ok, true)
    assert.deepEqual(policy2.data.policy, policy1.data.policy, 'instance policy changed across restart')

    // ── 6. 收尾：资源中心移除已发布池条目，状态持久化 ───────────────────────
    const removed = await hallJson('/resource-center', {
      method: 'POST', body: { action: 'remove', id: poolId, confirmed: true },
    })
    assert.equal(removed.ok, true, `pool remove failed: ${mask(JSON.stringify(removed)).slice(0, 300)}`)
    assert.ok(!(await hallJson('/resource-center')).rows.some(r => r.id === poolId), 'removed pool row still listed')

    t.diagnostic(`${mode}: quick=${quick.id} copy=${copy.id}; approvals=${approvals.length}; official parallel ${capBefore.data.parallel} -> ${capAfter.data.parallel}; pid ${beforeReload.pid} -> ${status2.pid}; tools=${report2.visible.length}`)
  })
}
