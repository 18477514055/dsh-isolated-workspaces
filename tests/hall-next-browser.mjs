// Offline, opt-in browser verification for the new Resource Center, creation,
// instance-policy and context pages. Uses disposable local data and one
// temporary Web Host. It never opens the installed app, a model turn, or an
// external network target, and it writes screenshots only to peers-browser.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolveDshInstall } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { newPolicy } from '../lib/instance-policy.js'
import { startHall } from '../lib/hall/standalone.js'
import { resourceId } from '../lib/resource-inventory.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.resolve(HERE, '..', '..', 'peers-browser')
const real = process.env.DSH_HALL_TEST_REAL === '1'
const REAL_LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local')
const report = { startedAt: new Date().toISOString(), tests: [], screenshots: [], gaps: [], observations: {} }
{
  const clientFile = path.resolve(HERE, '..', 'lib', 'client.js')
  const panelFile = path.resolve(HERE, '..', 'tools', 'resource-panel.inc')
  const client = fs.readFileSync(clientFile, 'utf8')
  for (const file of [panelFile, ...['migration','instance','sync','instructions'].map(name=>path.resolve(HERE, '..', 'tools', name+'-panel.inc'))]) {
    assert.ok(client.includes(fs.readFileSync(file,'utf8').trim()), 'Outdated embedded panel: '+path.basename(file))
  }
}
const writeReport = () => fs.writeFileSync(path.join(OUT, 'browser-report.json'), JSON.stringify(report, null, 2) + '\n')
const snap = async (page, name) => {
  const file = path.join(OUT, name + '.png')
  await page.screenshot({ path: file, animations: 'disabled' })
  report.screenshots.push(name + '.png')
  return file
}
const mask = text => String(text).replace(/(?:token=|Bearer |cookie[:= ]+)\S+/gi, '[masked]')

function resolvePlaywright() {
  if (process.env.DSH_TEST_BROWSER) return process.env.DSH_TEST_BROWSER
  try { return createRequire(import.meta.url).resolve('playwright') } catch {}
  const cache = path.join(REAL_LOCALAPPDATA, 'npm-cache', '_npx')
  if (fs.existsSync(cache)) {
    const entries = fs.readdirSync(cache, { withFileTypes: true }).filter(e => e.isDirectory())
      .map(e => ({ dir: path.join(cache, e.name, 'node_modules', 'playwright'), time: fs.statSync(path.join(cache, e.name)).mtimeMs }))
      .filter(e => fs.existsSync(path.join(e.dir, 'package.json'))).sort((a, b) => b.time - a.time)
    if (entries[0]) return entries[0].dir
  }
  throw Error('Playwright is not available; set DSH_TEST_BROWSER to its module directory')
}

function resolveChromium() {
  if (process.env.DSH_TEST_CHROME) return process.env.DSH_TEST_CHROME
  const base = path.join(REAL_LOCALAPPDATA, 'ms-playwright')
  if (!fs.existsSync(base)) return undefined
  const builds = fs.readdirSync(base).filter(name => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  for (const build of builds) {
    for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-linux/chrome']) {
      const exe = path.join(base, build, rel)
      if (fs.existsSync(exe)) return exe
    }
  }
  return undefined
}

const INSTALL = real ? resolveDshInstall() : null
let chromium, skip = !real ? 'Set DSH_HALL_TEST_REAL=1 for local browser validation' : false
if(real && (!INSTALL?.installAnchor || !INSTALL?.executablePath)) skip = 'Local DSH installation required'
if (!skip) {
  try { chromium = createRequire(import.meta.url)(resolvePlaywright()).chromium }
  catch (err) { if (process.env.DSH_170_SERIAL || process.env.DSH_TEST_BROWSER) throw err; skip = 'Playwright required' }
}
const CHROMIUM_EXECUTABLE = chromium && (resolveChromium() || chromium.executablePath())
if (!skip && !fs.existsSync(CHROMIUM_EXECUTABLE)) skip = 'Local Chromium required'
if (skip && process.env.DSH_170_SERIAL) throw new Error(skip)
if (!skip) fs.mkdirSync(OUT, { recursive: true })
const launchBrowser = () => chromium.launch({ headless: true, ...(CHROMIUM_EXECUTABLE ? { executablePath: CHROMIUM_EXECUTABLE } : {}) })

function put(mainHome, rel, data) {
  const file = path.join(mainHome, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n')
}

function isolateProcess(root, mainHome) {
  const homes = {
    USERPROFILE: root, HOME: root, LOCALAPPDATA: root, APPDATA: root,
    DSH_HOME: mainHome, DSH_MAIN_HOME: mainHome, DSH_AGENTS_HOME: path.join(root, '.agents'),
  }
  const saved = Object.fromEntries(Object.keys(homes).map(key => [key, process.env[key]]))
  Object.assign(process.env, homes)
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function isolatedHub(mainHome, projectRoot) {
  put(mainHome, 'profiles/desktop/package.json', {
    name: 'browser-fixture-main', dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
  })
  put(mainHome, 'profiles/desktop/cordis.patch.yml', [
    '- id: locale', '  config: { preference: zh }',
    '- id: permission', '  config: { defaultPreset: danger-full-access }',
    '- id: approval', '  config: { policy: never }',
    '',
  ].join('\n'))
  put(mainHome, 'AGENTS.md', '# Browser fixture main instructions\n')
  put(mainHome, 'skills/main-skill/SKILL.md', '---\nname: main-skill\ndescription: Browser fixture main skill\n---\n\n# Main skill\n')
  fs.mkdirSync(projectRoot, { recursive: true })
}

function temporaryHost(registry, install, root, homes) {
  const manager = new SpaceHostManager({
    registry, installAnchor: install.installAnchor, executablePath: install.executablePath,
    keepAliveMs: 0, bootTimeoutMs: 60000,
  })
  const stderr = []
  const spawn = manager.spawnChild.bind(manager)
  manager.spawnChild = (exe, args, opts) => {
    const keep = /^(SystemRoot|WINDIR|SystemDrive|PATH|PATHEXT|COMSPEC|ProgramFiles(?:\(x86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|ELECTRON_RUN_AS_NODE|DSH_(?:HOME|AGENTS_HOME|MAIN_HOME|INSTALL_ANCHOR|WORKSPACE_ID|WORKSPACES_.*))$/i
    const env = Object.fromEntries(Object.entries(opts.env).filter(([key]) => keep.test(key)))
    const child = spawn(exe, args, {
      ...opts,
      env: { ...homes, ...env, TEMP: root, TMP: root, TMPDIR: root, DSH_TELEMETRY_DISABLED: '1' },
    })
    child.stdout?.on('data', () => {})
    child.stderr?.on('data', chunk => stderr.push(chunk))
    return child
  }
  return { manager, stderr }
}

async function trackBrowser(page) {
  const errors = []
  const pluginFailures = []
  const writes = []
  page.setDefaultTimeout(30000)
  page.on('pageerror', error => errors.push(error.message.slice(0, 200)))
  page.on('response', response => {
    const p = new URL(response.url()).pathname
    if (p.startsWith('/dsh-isolated-workspaces/') && response.status() >= 400) pluginFailures.push([p, response.status()])
  })
  page.on('request', request => {
    if (request.method() !== 'GET') writes.push([new URL(request.url()).pathname, request.postData() || ''])
  })
  return { errors, pluginFailures, writes }
}

async function runTest(name, fn) {
  test(name, { timeout: 180000, skip }, async t => {
    try {
      await fn(t)
      report.tests.push({ name, ok: true })
      t.diagnostic(name + ': PASS')
    } catch (error) {
      report.tests.push({ name, ok: false, error: mask(error?.message || error).slice(0, 1000) })
      throw error
    } finally {
      writeReport()
    }
  })
}

// ---------------------------------------------------------------------------

await runTest('独立大厅：资源中心真实发布，四种创建入口，复制创建落盘', async t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dsh-next-hall-browser-'))
  const mainHome = path.join(root, 'home')
  const projects = path.join(root, 'projects')
  for (const id of ['ws-src', 'ws-other', 'ws-copy']) fs.mkdirSync(path.join(projects, id), { recursive: true })
  put(mainHome, 'workspaces/ws-src/.agents/skills/source-skill/SKILL.md', '---\nname: source-skill\ndescription: Workspace-owned fixture skill\n---\n\n# Source skill\n')
  const restore = isolateProcess(root, mainHome)
  const install = INSTALL
  assert.ok(install.installAnchor && install.executablePath, 'DSH install paths are required')
  isolatedHub(mainHome, projects)
  let browser, context, hall, registry, hostManager
  let stderr = []
  try {
    const connect = async opts => {
      registry = opts.registry
      hostManager = new SpaceHostManager({ registry, installAnchor: install.installAnchor })
      registry.create({
        id: 'ws-src', name: '资料整理空间', primaryDir: path.join(projects, 'ws-src'),
        creationMode: 'custom', ledger: { autoInit: false },
        instancePolicy: newPolicy({ outbound: 'collab', inbound: 'protected', features: { guide: true, context: true } }),
      })
      registry.create({
        id: 'ws-other', name: '另一空间', primaryDir: path.join(projects, 'ws-other'),
        creationMode: 'custom', ledger: { autoInit: false }, instancePolicy: newPolicy(),
      })
      return { hostManager, close: async () => {}, setMainProxyUrl: () => {} }
    }
    hall = await startHall({
      mainHome, ...install,
      onMain: async () => ({ ok: true, state: 'stopped' }),
      approvePeer: async () => ({ ok: true }),
    }, connect)
    report.observations.hallOrigin = hall.origin

    browser = await launchBrowser()
    context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 1100 } })
    await context.route('**/*', route => new URL(route.request().url()).origin === hall.origin ? route.continue() : route.abort())
    await context.addInitScript(() => {
      window.hallCalls = []
      window.hallReady = false
      window.dshHallShell = {
        kind: 'hall',
        ready() { window.hallReady = true },
        main(action) { window.hallCalls.push(['main', action]); return { ok: true, state: 'stopped' } },
        openSpace(id, opts) { window.hallCalls.push(['openSpace', id, opts]); return { ok: true } },
        closeSpace(id) { window.hallCalls.push(['closeSpace', id]); return { ok: true } },
        onChange() { return () => {} },
      }
    })
    const page = await context.newPage()
    const visited = await trackBrowser(page)
    await page.goto(hall.url, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.hallReady && document.querySelectorAll('.dshws-card').length === 12, null, { timeout: 30000 })
    assert.equal(await page.locator('.dshws-card').count(), 12)
    assert.equal(await page.locator('[data-hall-role]').count(), 4)
    await snap(page, 'hall-home')

    // Hall Resource Center: read actual inventory, then publish a real skill to
    // the pool through the UI confirmation and verify the resulting pool row.
    const initialGet = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/resource-center') && response.request().method() === 'GET')
    await page.locator('[data-hall-resources]').click()
    const initialResponse = await initialGet
    assert.equal(initialResponse.status(), 200)
    const initial = await initialResponse.json()
    assert.equal(initial.ok, true)
    assert.ok(initial.rows.some(row => row.id === 'main:skill:main-skill'), 'fixture main skill should be listed')
    await page.locator('[data-rc-root]').waitFor()
    const mainSkillId = resourceId('main', 'skill', 'main-skill')
    await page.locator(`[data-rc-row="${mainSkillId}"]`).waitFor()
    assert.match(await page.locator('[data-rc-root]').innerText(), /大厅视图/)
    await page.locator('[data-migration-preview="true"]').waitFor({state:'attached',timeout:10000})
    assert.deepEqual(
      await page.locator('[data-rc-view]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-rc-view'))),
      ['all', 'pool', 'spaces'],
    )
    await snap(page, 'hall-resources')

    const mainSkillRow = page.locator(`[data-rc-row="${mainSkillId}"]`)
    const publishButton = mainSkillRow.locator('[data-rc-action="publish-to-pool"]')
    assert.equal(await publishButton.count(), 1, 'public source row should offer publish-to-pool')
    await publishButton.click()
    const confirm = page.locator(`[data-rc-confirm="${mainSkillId}"]`)
    await confirm.waitFor()
    assert.match(await confirm.innerText(), /发布到公共池/)
    const publishWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/resource-center') && response.request().method() === 'POST')
    await confirm.locator('[data-rc-action="confirm"]').click()
    const publishResponse = await publishWait
    assert.equal(publishResponse.status(), 200)
    assert.deepEqual(publishResponse.request().postDataJSON(), { action: 'publish', id: mainSkillId, confirmed: true })
    const publishResult = await publishResponse.json()
    assert.equal(publishResult.ok, true)
    const poolId = resourceId('pool', 'skill', 'main-skill')
    assert.equal(publishResult.row?.id, poolId)
    await page.locator(`[data-rc-row="${poolId}"]`).waitFor({ timeout: 15000 })
    assert.equal(await page.locator(`[data-rc-row="${poolId}"]`).getAttribute('data-rc-source'), 'pool')
    report.observations.hallPublish = { posted: publishResponse.request().postDataJSON(), returned: publishResult.row?.id, source: 'main-skill' }

    await page.locator('[data-rc-view="pool"]').click()
    await page.waitForFunction(() => document.querySelector('[data-rc-view="pool"]')?.getAttribute('aria-pressed') === 'true')
    await page.locator(`[data-rc-row="${poolId}"]`).waitFor()
    await snap(page, 'hall-resource-pool')

    // Back to the hall home, enter the creation wizard, inspect all four entry
    // modes and create a workspace by copying ws-src's current values.
    await page.getByRole('button', { name: /返回大厅/ }).first().click()
    await page.locator('.dshws-cards .dshws-card').first().click()
    const chooser = page.locator('[data-component="creation-chooser"]')
    await chooser.waitFor()
    assert.deepEqual(
      await chooser.locator('button[data-mode]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-mode'))),
      ['quick', 'custom', 'template', 'copy'],
    )
    await chooser.locator('button[data-mode="copy"]').click()
    for (const [width,columns] of [[1440,4],[800,2],[420,1],[1440,4]]) {
      await page.setViewportSize({width,height:1100})
      const actual = await chooser.locator('button[data-mode]').evaluateAll(nodes=>new Set(nodes.map(n=>n.getBoundingClientRect().left)).size)
      assert.equal(actual,columns,'creation columns at '+width)
    }
    const copySelect = page.locator('[data-copy-select]')
    await copySelect.waitFor()
    const copySources = await copySelect.locator('option').evaluateAll(nodes => nodes.map(node => node.getAttribute('value')))
    assert.equal(copySources[0], '')
    assert.ok(copySources.includes('ws-src') && copySources.includes('ws-other'))
    await copySelect.selectOption('ws-src')
    await page.locator('[data-copy-details]').waitFor()
    const inherited = await page.locator('[data-copy-details]').innerText()
    assert.match(inherited, /继承的对外能力：.*跨空间协作/)
    assert.match(inherited, /继承的入站保护：.*防改/)
    const copyName = '界面复制空间'
    const copyDir = path.join(projects, 'ws-copy')
    await page.getByPlaceholder(/已有空间的副本/).fill(copyName)
    await snap(page, 'hall-create-copy')
    await page.getByPlaceholder('D:\\work\\main-repo').fill(copyDir)
    const createWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/spaces/create') && response.request().method() === 'POST')
    await page.getByRole('button', { name: '创建并立即进入', exact: true }).click()
    const createResponse = await createWait
    assert.equal(createResponse.status(), 200)
    const created = await createResponse.json()
    assert.equal(created.ok, true)
    const createdId = created.space?.id
    assert.match(createdId || '', /^ws-/)
    await page.waitForFunction(() => window.hallCalls.some(call => call[0] === 'openSpace'), null, { timeout: 15000 })
    const calls = await page.evaluate(() => window.hallCalls)
    assert.ok(calls.some(call => call[0] === 'openSpace' && call[1] === createdId), 'opening the new workspace should use the hall shell bridge')
    assert.ok(!visited.writes.some(([route]) => route === '/dsh-isolated-workspaces/spaces/start'), 'hall creation must not start a second Host when the shell bridge is present')
    await page.waitForTimeout(300)
    await snap(page, 'hall-create-done')

    const onDisk = new WorkspaceRegistry({ mainHome }).get(createdId)
    assert.equal(onDisk.name, copyName)
    assert.equal(onDisk.primaryDir, copyDir)
    assert.equal(onDisk.creationMode, 'copy')
    assert.equal(onDisk.copyFrom, 'ws-src')
    assert.deepEqual(onDisk.instancePolicy, {
      outbound: 'collab', inbound: 'protected', legacy: false,
      features: {
        guide: true, context: true, roles: false, preferences: false, knowledge: false,
        flows: false, gate: 'off', ledger: 'off', hub: 'off', preset: 'off',
      },
    })
    assert.equal(onDisk.ledger.autoInit, false)
    report.observations.hallCreation = { id: createdId, creationMode: onDisk.creationMode, copyFrom: onDisk.copyFrom, outbound: onDisk.instancePolicy.outbound, inbound: onDisk.instancePolicy.inbound, openSpaceCalled: true }
    assert.deepEqual(visited.errors, [])
    assert.deepEqual(visited.pluginFailures, [])
    t.diagnostic(`Hall: publish ${mainSkillId} -> ${poolId}; copy ${onDisk.copyFrom} -> ${createdId}; 12 cards and 4 modes rendered`)
  } finally {
    await browser?.close().catch(() => {})
    await hall?.close({ all: true }).catch(() => {})
    await hostManager?.stopAll().catch(() => {})
    restore()
    safeRemoveDir(root)
    if (stderr.length) t.diagnostic(mask(Buffer.concat(stderr).toString('utf8')).slice(-2000))
  }
})

await runTest('临时空间 Web Host：上下文只读→启用上下文→保存注入块，资源中心实页', async t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dsh-next-space-browser-'))
  const mainHome = path.join(root, 'home')
  const project = path.join(root, 'project')
  const restore = isolateProcess(root, mainHome)
  const install = INSTALL
  let browser, context, page, hostManager
  let stderr = []
  try {
    assert.ok(install.installAnchor && install.executablePath, 'DSH install paths are required')
    fs.mkdirSync(project, { recursive: true })
    isolatedHub(mainHome, project)
    const registry = new WorkspaceRegistry({ mainHome })
    registry.create({
      id: 'ws-ui', name: '界面验证空间', primaryDir: project, creationMode: 'custom',
      plugins: [], ledger: { autoInit: false }, instancePolicy: newPolicy(),
    })
    const host = temporaryHost(registry, install, root, {
      USERPROFILE: root, HOME: root, LOCALAPPDATA: root, APPDATA: root,
      DSH_HOME: mainHome, DSH_MAIN_HOME: mainHome, DSH_AGENTS_HOME: path.join(root, '.agents'),
    })
    hostManager = host.manager
    stderr = host.stderr
    const started = await hostManager.start('ws-ui')
    const login = await fetch(started.launchUrl, { redirect: 'manual', headers: { connection: 'close' } })
    assert.equal(login.status, 303)
    const setCookie = login.headers.get('set-cookie')?.split(';')[0]
    assert.ok(setCookie)
    const eq = setCookie.indexOf('=')
    browser = await launchBrowser()
    context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 960 } })
    await context.addCookies([{ url: started.origin, name: setCookie.slice(0, eq), value: setCookie.slice(eq + 1), httpOnly: true }])
    await context.route('**/*', route => new URL(route.request().url()).origin === started.origin ? route.continue() : route.abort())
    page = await context.newPage()
    const visited = await trackBrowser(page)
    await page.addLocatorHandler(page.getByText('预览版说明', { exact: true }), async () => page.getByRole('button', { name: '继续', exact: true }).click())
    await page.addLocatorHandler(page.getByText('开始使用', { exact: true }), async () => page.getByRole('button', { name: '关闭', exact: true }).last().click())
    const layoutWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/hall/layout-prefs') && response.request().method() === 'GET', { timeout: 45000 })
    await page.goto(started.origin, { waitUntil: 'domcontentloaded', timeout: 45000 })
    const layout = await layoutWait
    assert.equal(layout.status(), 200)
    await page.getByText('空间设置', { exact: true }).first().waitFor({ timeout: 30000 })
    await page.waitForTimeout(1800)
    const previewOffWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/context/preview') && response.request().method() === 'GET', { timeout: 30000 })
    await page.getByText('空间设置', { exact: true }).first().click({ timeout: 30000 })
    await page.locator('.dshws-settings-nav').waitFor()
    // A second first-run dialog can mount after the first is dismissed. A
    // harmless click on the inert nav padding lets Playwright's locator
    // handler dismiss it through the same native button a person clicks.
    for (let i = 0; i < 3; i++) {
      await page.waitForTimeout(450)
      if (await page.locator('[role="dialog"]:visible').filter({ hasText: /预览版说明|开始使用/ }).count() === 0) break
      await page.locator('.dshws-settings-nav').click({ position: { x: 3, y: 3 }, timeout: 5000 }).catch(() => {})
    }
    const previewOffResponse = await previewOffWait
    assert.equal(previewOffResponse.status(), 200)
    const previewOff = await previewOffResponse.json()
    assert.equal(previewOff.ok, true)
    assert.equal(previewOff.readOnly, true)
    assert.equal(await page.locator('[data-context-readonly="true"]').count(), 1)
    assert.equal(await page.locator('[data-context-readonly-notice]').count(), 1)
    assert.match(await page.locator('[data-context-readonly-notice]').innerText(), /上下文增强已关闭/)
    assert.equal(await page.getByRole('button', { name: /新增注入块/ }).isDisabled(), true)
    assert.equal(await page.locator('[role="dialog"]:visible').filter({ hasText: /预览版说明|开始使用/ }).count(), 0, 'native start dialogs should stay closed')
    const offText = await page.locator('.dshws-settings-grid').innerText()
    if (/~undefined\b/.test(offText)) report.gaps.push('上下文增强关闭时，只读预算条显示“文本注入 ~undefined tok”（首次观测的预算字段缺失），不影响只读/编辑门禁。')
    report.observations.contextOff = { readOnly: previewOff.readOnly, notice: true, addDisabled: true }
    await snap(page, 'space-context-readonly')

    // Instance policy: switch 空间与会话上下文 on through the real UI and save.
    await page.locator('[data-section="policy"]').click()
    const policyPanel = page.locator('[data-panel="instance-policy"]')
    await policyPanel.waitFor()
    assert.equal(await policyPanel.getAttribute('data-main'), 'false')
    assert.equal(await policyPanel.getAttribute('data-legacy'), 'false')
    const contextFeature = policyPanel.locator('input[data-feature="context"]')
    assert.equal(await contextFeature.isChecked(), false)
    assert.equal(await policyPanel.locator('[data-action="save-policy"]').isDisabled(), true)
    await snap(page, 'space-policy-before')
    await contextFeature.check()
    assert.equal(await contextFeature.isChecked(), true)
    assert.equal(await policyPanel.locator('[data-action="save-policy"]').isDisabled(), false)
    await snap(page, 'space-policy-edited')
    const saveWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/instance-policy') && response.request().method() === 'POST')
    await policyPanel.locator('[data-action="save-policy"]').click()
    const saveResponse = await saveWait
    assert.equal(saveResponse.status(), 200)
    const postedPolicy = saveResponse.request().postDataJSON()
    assert.equal(postedPolicy.instancePolicy.features.context, true)
    assert.equal('legacy' in postedPolicy.instancePolicy, false)
    const savedPolicy = await saveResponse.json()
    assert.equal(savedPolicy.ok, true)
    assert.equal(savedPolicy.policy.features.context, true)
    assert.equal(savedPolicy.policy.legacy, false)
    assert.equal(savedPolicy.needsReload, false)
    await page.locator('[data-status="policy"]').filter({ hasText: /已保存/ }).waitFor({ timeout: 15000 })
    const storedPolicy = new WorkspaceRegistry({ mainHome }).get('ws-ui').instancePolicy
    assert.equal(storedPolicy.features.context, true)
    assert.equal(storedPolicy.legacy, false)
    assert.equal(storedPolicy.outbound, 'collab')
    assert.equal(storedPolicy.inbound, 'open')
    report.observations.policyToggle = { needsReload: savedPolicy.needsReload, storedContext: storedPolicy.features.context, postedKeys: Object.keys(postedPolicy.instancePolicy).sort() }
    await snap(page, 'space-policy-saved')

    // Context becomes editable immediately and can add a real required block.
    const previewOnWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/context/preview') && response.request().method() === 'GET', { timeout: 30000 })
    await page.locator('[data-section="context"]').click()
    const previewOnResponse = await previewOnWait
    assert.equal(previewOnResponse.status(), 200)
    const previewOn = await previewOnResponse.json()
    assert.equal(previewOn.ok, true)
    assert.notEqual(previewOn.readOnly, true, 'enabled preview is editable (readOnly is omitted or false)')
    await page.waitForFunction(() => !document.querySelector('[data-context-readonly="true"]') && !document.querySelector('[data-context-readonly-notice]'))
    const addBlock = page.getByRole('button', { name: /新增注入块/ })
    assert.equal(await addBlock.isDisabled(), false)
    await snap(page, 'space-context-enabled')

    const spaceTab = page.getByRole('button', { name: '空间必注层（全对话）', exact: true })
    const wasSpace = (await spaceTab.getAttribute('class') || '').includes('dshws-btn-primary')
    let layerResponse = null
    if (!wasSpace) {
      const layerWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/context/preview') && !response.url().includes('sessionId=') && response.request().method() === 'GET', { timeout: 15000 })
      await spaceTab.click()
      layerResponse = await layerWait
      assert.equal(layerResponse.status(), 200)
      assert.notEqual((await layerResponse.json()).readOnly, true)
    } else {
      await spaceTab.click()
    }
    await addBlock.click()
    await page.getByText(/新增空间必注自定义块/).waitFor()
    const blockTitle = '浏览器验证块'
    const blockText = 'BROWSER_CONTEXT_BLOCK_712'
    await page.getByPlaceholder(/块标题/).fill(blockTitle)
    await page.getByPlaceholder(/输入要注入给模型的指令内容/).fill(blockText)
    const contextSaveWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/context/space') && response.request().method() === 'POST')
    await page.getByRole('button', { name: /确认添加/ }).click()
    const contextSaveResponse = await contextSaveWait
    assert.equal(contextSaveResponse.status(), 200)
    const postedBlocks = contextSaveResponse.request().postDataJSON().mandatoryBlocks
    assert.ok(Array.isArray(postedBlocks) && postedBlocks.some(block => block.title === blockTitle && block.text === blockText))
    const contextSaved = await contextSaveResponse.json()
    assert.equal(contextSaved.ok, true)
    assert.equal(contextSaved.spaceContext.mandatoryBlocks[0].text, blockText)
    await page.getByText(blockTitle, { exact: true }).first().waitFor({ timeout: 15000 })
    assert.equal(await page.locator('[data-context-readonly="true"]').count(), 0)
    const storedContext = new WorkspaceRegistry({ mainHome }).get('ws-ui').context
    assert.equal(storedContext.mandatoryBlocks.some(block => block.title === blockTitle && block.text === blockText), true)
    report.observations.contextWrite = { route: '/context/space', title: blockTitle, persistedOnDisk: true }
    await snap(page, 'space-context-added')

    // Resource Center inside the real space settings, with scoped context label.
    const rcWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/resource-center') && response.request().method() === 'GET')
    await page.locator('[data-section="resources"]').click()
    const rcResponse = await rcWait
    assert.equal(rcResponse.status(), 200)
    const rc = await rcResponse.json()
    assert.equal(rc.ok, true)
    const rcRoot = page.locator('[data-rc-root]')
    await rcRoot.waitFor()
    const mainSkillId = resourceId('main', 'skill', 'main-skill')
    await page.locator(`[data-rc-row="${mainSkillId}"]`).waitFor()
    const rcText = await rcRoot.innerText()
    assert.match(rcText, /资源中心/)
    assert.match(rcText, /当前空间：界面验证空间/)
    await page.locator('[data-rc-view="all"]').click()
    await page.locator(`[data-rc-row="${mainSkillId}"]`).waitFor()
    assert.match(await page.locator(`[data-rc-row="${mainSkillId}"]`).innerText(), /来源：主界面/)
    assert.equal(await page.locator('[role="dialog"]:visible').count(), 0)
    report.observations.spaceResourceCenter = { rows: rc.rows.length, scopedLabel: '当前空间：界面验证空间' }
    await snap(page, 'space-resources')

    assert.deepEqual(visited.errors, [])
    assert.deepEqual(visited.pluginFailures, [])
    await context.close()
    const nativePath=path.join(mainHome,'workspaces','ws-ui','profiles','web','cordis.patch.yml')
    const mainPatch=path.join(mainHome,'profiles','desktop','cordis.patch.yml')
    const baseline=fs.readFileSync(mainPatch,'utf8')
    async function openNativeSettings(launch) {
      const fresh = await browser.newContext({locale:'zh-CN',colorScheme:'light',viewport:{width:1440,height:960}})
      await fresh.route('**/*',r=>new URL(r.request().url()).origin===launch.origin?r.continue():r.abort())
      const tab=await fresh.newPage()
      tab.setDefaultTimeout(12000)
      await tab.addLocatorHandler(tab.getByText('预览版说明',{exact:true}),async()=>tab.getByRole('button',{name:'继续',exact:true}).click())
      await tab.addLocatorHandler(tab.getByText('开始使用',{exact:true}),async()=>tab.getByRole('button',{name:'关闭',exact:true}).last().click())
      await tab.goto(launch.launchUrl,{waitUntil:'domcontentloaded',timeout:40000})
      await tab.getByText('空间设置',{exact:true}).first().waitFor({timeout:30000})
      await tab.waitForTimeout(1800)
      await tab.getByText('更多',{exact:true}).last().click()
      await tab.getByText('设置',{exact:true}).last().click()
      const dark=tab.getByRole('button',{name:'深色',exact:true})
      await dark.waitFor()
      return {tab,dark,close:()=>fresh.close()}
    }
    const before = await openNativeSettings(started)
    assert.equal(await before.dark.getAttribute('aria-pressed'),'false')
    await before.dark.click()
    for(let n=0;n<60&&!/preference:\s*dark/.test(fs.readFileSync(nativePath,'utf8'));n++)await before.tab.waitForTimeout(100)
    assert.ok(/preference:\s*dark/.test(fs.readFileSync(nativePath,'utf8')))
    assert.equal(await before.dark.getAttribute('aria-pressed'),'true')
    await before.close()
    const firstStart=hostManager.getStatus('ws-ui').startedAt
    await hostManager.stopAll()
    assert.ok(!hostManager.instances.get('ws-ui')?.proc)
    const restarted=await hostManager.start('ws-ui')
    assert.ok(hostManager.getStatus('ws-ui').startedAt>firstStart)
    const after=await openNativeSettings(restarted)
    assert.equal(await after.dark.getAttribute('aria-pressed'),'true')
    assert.ok(fs.readFileSync(mainPatch,'utf8')===baseline,'Main fixture settings changed')
    await snap(after.tab,'space-official-restart')
    await after.close()
    report.observations.officialRestart={control:'theme',from:'system',selected:'dark',coldStart:'dark',freshBrowser:true,mainUnchanged:true}
    t.diagnostic('Native Settings > Appearance: dark selection survived real Host restart in fresh light browser; main profile unchanged')
    await hostManager.stopAll()
    assert.ok(!hostManager.instances.get('ws-ui')?.proc, 'temporary host process did not exit')
    t.diagnostic('Space host: read-only context -> policy context=true (persisted) -> editable -> mandatory block saved; Resource Center rendered')
  } finally {
    await browser?.close().catch(() => {})
    await hostManager?.stopAll().catch(() => {})
    restore()
    safeRemoveDir(root)
    if (stderr.length) t.diagnostic(mask(Buffer.concat(stderr).toString('utf8')).slice(-2000))
  }
})
