// Offline, opt-in browser verification for the new Resource Center, creation,
// instance-policy and context pages. Uses disposable local data and one
// temporary Web Host. It never opens the installed app, a model turn, or an
// external network target, and it writes screenshots only to ws200-browser.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { fileURLToPath } from 'node:url'
import { resolveDshInstall } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import { SpaceHostManager } from '../lib/host-manager.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { newPolicy } from '../lib/instance-policy.js'
import { startHall } from '../lib/hall/standalone.js'
import { recorder } from '../lib/runtime-monitor.js'
import { startModuleHealth } from '../lib/module-health.js'
import { resourceId } from '../lib/resource-inventory.js'
import { AXIS,installFixture } from './companion-fixture.mjs'
import { companionPins } from '../lib/companion-pins.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.resolve(HERE, '..', '..', 'ws200-browser')
const real = process.env.DSH_HALL_TEST_REAL === '1'
const REAL_LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local')
const report = { startedAt: new Date().toISOString(), tests: [], screenshots: [], gaps: [], observations: {} }
// Exercise the five panels from the *shipped factory*, not parallel sources or
// whole-file string matches. This check also runs in an offline unit-only run.
await test('打包客户端：实际挂载资源、迁移、权限、同步与指令组件',async()=>{
  const client=fs.readFileSync(path.resolve(HERE,'..','lib','client.js'),'utf8')
  let factory,tree
  const instrumented=client.replace(/return \{\s+name: PLUGIN_ID,/,
    'return {store,ResourceCenterPanel,MigrationPanel,InstancePolicyPanel,ConfigSyncPanel,InstructionsPanel,')
  assert.ok(instrumented!==client,'Missing shipped client factory entry')
  runInNewContext(instrumented,{window:{__ModuleLoader__:{load:m=>{factory=m.factory}},addEventListener(){},removeEventListener(){}},
    navigator:{language:'zh-CN'},console,clearTimeout,setTimeout:(...args)=>setTimeout(...args).unref(),AbortController})
  const ui=factory(createRequire(import.meta.url)), calls=[]
  ui.store.set({mode:'main',lang:'zh'})
  const spaces=[{id:'ws-check',name:'校验空间'}]
  const request=async (route,body)=>{
    calls.push([route,body?.action])
    if(route==='/resource-center')return {ok:true,spaces,rows:[{id:'main:skill:demo',name:'demo',kind:'skill',sourceId:'main',visibility:'public',enabled:true,bindings:[]}]}
    if(route==='/instance-migration'&&body?.action==='preview')return {ok:true,spaces:[]}
    if(route==='/instance-policy')return {ok:true,policy:newPolicy(),sessions:[],companions:{}}
    if(route==='/context/preview')return {ok:true,blocks:[],readOnly:true}
    throw Error('Unexpected component request: '+route)
  }
  const mount=async(name,props={})=>{
    assert.equal(typeof ui[name],'function',name)
    await act(async()=>{tree=create(React.createElement(ui[name],{request,spaces,...props}))})
    return tree.root
  }
  const close=async()=>{if(tree)await act(async()=>{tree.unmount();tree=null})}
  try {
    let panel=await mount('ResourceCenterPanel')
    assert.equal(panel.findByProps({'data-rc-root':true}).props['data-view'],'pool')
    assert.equal(panel.findByProps({'data-rc-row':'main:skill:demo'}).props['data-rc-kind'],'skill')
    await act(async()=>panel.findByProps({'data-rc-view':'all'}).props.onClick())
    assert.equal(panel.findByProps({'data-rc-root':true}).props['data-view'],'all');await close()
    panel=await mount('MigrationPanel');assert.ok(panel.findByProps({'data-migration-preview':'true'}));await close()
    panel=await mount('InstancePolicyPanel',{spaceId:'main'})
    assert.equal(panel.findByProps({'data-panel':'instance-policy'}).props['data-main'],'true')
    assert.equal(panel.findAllByProps({'data-feature':'roles'}).length,0)
    assert.equal(panel.findByProps({'data-feature':'context'}).props.checked,false);await close()
    panel=await mount('ConfigSyncPanel',{spaceId:'ws-check'})
    assert.ok(panel.findByProps({'data-sync-fixed-target':'ws-check'}));assert.ok(panel.findByProps({'data-sync-mode':'selective'}).props.checked);await close()
    panel=await mount('InstructionsPanel',{readOnly:true,sessions:[]})
    assert.equal(panel.findByProps({'data-ins-root':true}).props['data-ins-mode'],'readonly')
    assert.equal(panel.findAllByProps({'data-ins-action':'save'}).length,0)
    assert.ok(calls.some(([route,action])=>route==='/instance-migration'&&action==='preview'))
    for(const expected of ['/resource-center','/instance-policy','/context/preview'])assert.ok(calls.some(([route])=>route===expected),expected)
    report.observations.clientPanels=['resource','migration','instance','sync','instructions']
  }finally{await close()}
})
const writeReport = () => fs.writeFileSync(path.join(OUT, 'browser-report.json'), JSON.stringify(report, null, 2) + '\n')
const snap = async (page, name) => {
  const file = path.join(OUT, name + '.png')
  await page.screenshot({ path: file, animations: 'disabled' })
  report.screenshots.push(name + '.png')
  return file
}
const mask = text => String(text).replace(/(?:token=|Bearer |cookie[:= ]+|x-hall-session[:= ]+|ticket[:= ]+)\S+/gi, '[masked]').replace(/(https?:\/\/[^\s?#]+)[?#][^\s]+/gi,'$1[masked]')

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
if (skip && (real || process.env.DSH_170_SERIAL)) throw new Error(skip)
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
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-timeline','@deepseek-ai/dsh-experimental-session-search'] } },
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
    if (request.method() !== 'GET') writes.push([new URL(request.url()).pathname, request.method()])
  })
  return { errors, pluginFailures, writes }
}

async function runTest(name, fn) {
  return test(name, { timeout: 180000, skip }, async t => {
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
  put(mainHome, 'profiles/desktop/package.json', {
    name: 'browser-fixture-main', dependencies: { 'palette-tools':'1.2.3', 'local-notes':'link:../local-notes' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-timeline',
      '@deepseek-ai/dsh-experimental-session-search', '@deepseek-ai/dsh-experimental-tool-worktree', '@deepseek-ai/dsh-client-ui-exec-host'] } },
  })
  put(mainHome,'skills/official-plugins/SKILL.md','---\nname: official-plugins\n---\nBuilt in')
  put(mainHome,'profiles/local-notes/package.json',{name:'local-notes',version:'1.2.0'})
  put(mainHome,'profiles/desktop/node_modules/palette-tools/package.json',{name:'palette-tools',version:'1.2.3'})
  fs.symlinkSync(path.join(mainHome,'profiles/local-notes'),path.join(mainHome,'profiles/desktop/node_modules/local-notes'),'junction')
  const stale="lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      local-notes:\n        specifier: link:../retired\n        version: link:../retired\n      palette-tools:\n        specifier: 1.2.3\n        version: 1.2.3\n"
  const lockFiles=['profiles/desktop/pnpm-lock.yaml','profiles/desktop/node_modules/.pnpm/lock.yaml']
  for(const f of lockFiles)put(mainHome,f,stale)
  put(mainHome,'profiles/desktop/cordis.patch.yml',JSON.stringify([{id:'locale',config:{preference:'zh'}},{id:'mcp-manager',config:{servers:{
    catalog:{command:'npx',args:['-y','mcp-example']},custom:{command:'node',args:['local.js']}
  }}}]))
  let browser, context, hall, registry, hostManager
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
    context = await browser.newContext({ locale: 'zh-CN', colorScheme:'light', viewport: { width: 1440, height: 1100 } })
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
    await page.waitForFunction(() => window.hallReady && document.querySelector('[data-launch-id="ws-src"]'), null, { timeout: 30000 })
    const home=page.locator('.ws-entry-home'), cards=home.locator('.dshws-cards > button.dshws-card')
    assert.equal(await cards.count(),10)
    assert.equal(await home.locator('[data-entry-id]').count(),3)
    assert.equal(await home.locator('[data-entry-summary]').count(),5)
    assert.equal(await page.locator('.dshws-topbar [data-hall-resources]').count(),0)
    assert.equal(await page.locator('[data-hall-role=manage]').count(),1)
    assert.equal(await page.locator('[data-hall-role]').count(),1)
    await snap(page, 'hall-home')
    const background=()=>page.evaluate(()=>getComputedStyle(document.body).backgroundColor)
    const light=await background()
    await home.locator('[data-ws-language=zh]').click()
    await home.locator('[data-hall-role=manage]').filter({hasText:'Personal roles'}).waitFor()
    assert.equal(await page.locator('html').getAttribute('lang'),'en')
    assert.match(await home.locator('[data-entry-id="ws-src"]').innerText(),/资料整理空间/)
    await snap(page,'hall-home-en-light')
    await page.emulateMedia({colorScheme:'dark'})
    await page.waitForFunction(previous=>getComputedStyle(document.body).backgroundColor!==previous,light)
    const dark=await background();assert.notEqual(dark,light)
    await snap(page,'hall-home-en-dark')
    await home.locator('[data-ws-language=en]').click()
    await home.locator('[data-hall-role=manage]').filter({hasText:'个人角色库'}).waitFor()
    await snap(page,'hall-home-zh-dark')
    await page.emulateMedia({colorScheme:'light'})
    await page.waitForFunction(previous=>getComputedStyle(document.body).backgroundColor===previous,light)
    report.observations.hallThemes={light,dark,languages:['zh-CN','en']}

    // Synthetic numeric series in the real isolated Hall, never in the user profile.
    assert.equal((await fetch(hall.origin+'/dsh-isolated-workspaces/runtime-monitor')).status,401)
    const now=Date.now(), writePoint=recorder(mainHome)
    for(let i=0;i<90;i++) {
      const heap=480+4*i+12*(i%9)
      writePoint({at:now-10000*(90-i),pid:1234,uptimeSec:i*10,heapUsed:heap,heapTotal:heap+130,heapLimit:4096,
        external:12+i%8,arrayBuffers:8+i%4,rss:heap+220,cpuPct:8+7*Math.sin(i/4),lagMs:1+i%7,eluPct:10+i%15,
        totalRam:16384,freeRam:5800-heap,handles:106+i%8,gcCount:i%5,gcMs:i%9===0?68:4,majorGc:i%9===0?1:0,
        tools:i%4,turns:i%7===0?1:0,steps:i%3,errors:0,mcpChanges:0,events:7+i%19})
    }
    recorder(mainHome)({at:now,pid:5678,uptimeSec:2,heapUsed:103,heapLimit:4096})
    put(mainHome,'plugin-data/dsh-isolated-workspaces/main-last-failure.json',{at:new Date(now-7000).toISOString(),stage:'host',summary:'old REA missing',detail:'NEVER_PRINT\nFATAL ERROR: Allocation failed - JavaScript heap out of memory'})
    await hall.mainChanged({state:'running'})
    await page.locator('.dshws-card').filter({hasText:'监测中心'}).click()
    await page.locator('[data-monitor-view="overview"]').waitFor()
    assert.equal(await page.locator('[data-monitor-domain]').count(),6)
    assert.equal(await page.locator('[data-monitor-tab=overview]').getAttribute('aria-pressed'),'true')
    await snap(page,'monitor-overview')
    await page.locator('[data-monitor-tab="runtime"]').click()
    const panel=page.locator('.dshws-runtime')
    await panel.getByText(/PID 5678/).waitFor()
    await panel.locator('[data-monitor-run]').selectOption('previous')
    await panel.getByText(/PID 1234/).waitFor()
    assert.equal(await panel.locator('[data-monitor-metric]').count(),21)
    assert.match(await panel.innerText(),/OOM/)
    assert.doesNotMatch(await panel.innerText(),/NEVER_PRINT/)
    await snap(page,'monitor-previous')
    const downloading=page.waitForEvent('download');await panel.locator('[data-monitor-export]').click()
    const file=await downloading, raw=fs.readFileSync(await file.path(),'utf8')
    assert.equal(JSON.parse(raw).points.length,90);assert.doesNotMatch(raw,/NEVER_PRINT|ws-other|"pid"/)
    await page.setViewportSize({width:580,height:940});await snap(page,'monitor-narrow')
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2))
    await panel.locator('[data-monitor-instance]').selectOption('ws-other')
    await panel.getByText(/暂无采样/).waitFor();assert.equal(await panel.locator('[data-monitor-metric]').count(),0)
    await page.setViewportSize({width:1440,height:1100})
    // Give the module sampler a genuine reviewed package in the disposable
    // desktop profile. Only its loader state and diagnostic transitions are
    // simulated; an arbitrary global reporter is no longer sufficient.
    const manifestPath=path.join(mainHome,'profiles','desktop','package.json')
    const baselineManifest=fs.readFileSync(manifestPath)
    const withAxis=JSON.parse(baselineManifest.toString('utf8'))
    installFixture(mainHome,'axis','desktop')
    withAxis.dsh.profile.bundles.push(AXIS)
    put(mainHome,'profiles/desktop/package.json',withAxis)
    const providers=globalThis[Symbol.for('dsh.moduleHealth.v1')]??=new Map()
    let fixed=false
    providers.set(mainHome,()=>({version:companionPins.axis.version,modules:[
      {key:'gate',state:'ready',code:'ok'}, {key:'prompts',state:fixed?'ready':'error',code:fixed?'ok':'legacy_link',text:'MUST_NOT_EXPORT'},
      {key:'router',state:'disabled',code:'disabled'}, {key:'presets',state:'ready',code:'ok'},
      {key:'context',state:'pending',code:'starting'}]}))
    const reporter=startModuleHealth({home:mainHome,profile:'desktop',ctx:{get:key=>key==='loader'?{entries:()=>[{options:{name:AXIS},fiber:{uid:1,state:2}}]}:null}})
    try {
      const read=route=>page.evaluate(async r=>(await fetch('/dsh-isolated-workspaces/'+r)).json(),route)
      assert.equal((await fetch(hall.origin+'/dsh-isolated-workspaces/module-health')).status,401)
      assert.equal((await read('events')).events.some(e=>e.category==='module-health'&&e.payload.key==='prompts'),true)
      const result=await read('module-health?id=main')
      assert.equal(result.stale,false);assert.doesNotMatch(JSON.stringify(result),/MUST_NOT_EXPORT/)
      const overview=page.locator('[data-monitor-tab=overview]')
      const queue=await read('monitor-queue')
      const incident=queue.queue.find(e=>e.sourceCategory==='module-health' && e.targetId==='main' && e.domain==='modules' && e.cause==='legacy-link')
      assert.ok(incident,'Module incident must be present in the unified queue')
      assert.equal(queue.counts.total,queue.queue.length)
      assert.doesNotMatch(JSON.stringify(incident),/MUST_NOT_EXPORT/)
      const row=page.locator(`[data-monitor-item="${incident.id}"]`)
      await overview.click();await row.waitFor()
      await overview.filter({hasText:`(${queue.counts.total})`}).waitFor()
      await page.locator('[data-monitor-domain=modules]').click()
      assert.equal(await page.locator('[data-monitor-item]:not([data-domain=modules])').count(),0)
      await row.locator('[data-monitor-pin]').click()
      await row.locator('[data-monitor-pin][aria-pressed=true]').waitFor()
      const pinned=await read('monitor-queue')
      assert.equal(pinned.queue[0].id,incident.id);assert.equal(pinned.queue[0].pinned,true)
      await snap(page,'monitor-queue-pinned')
      await row.locator('[data-monitor-pin]').click()
      await row.locator('[data-monitor-pin][aria-pressed=false]').waitFor()
      await row.locator('[data-module-open=main]').click()
      await page.locator('[data-monitor-tab="modules"][aria-pressed=true]').waitFor()
      await page.locator('[data-module-key="prompts"][data-state="error"]').waitFor()
      await snap(page,'module-warning')
      await page.setViewportSize({width:580,height:960});await snap(page,'module-narrow')
      await page.setViewportSize({width:1440,height:1100});fixed=true;reporter.sample()
      assert.equal((await read('events')).events.some(e=>e.category==='module-health'&&e.payload.key==='prompts'),false)
      assert.ok((await read('module-health?id=main')).history.some(e=>e.key==='prompts'&&e.recoveredAt))
      await page.locator('[data-module-action=refresh]').click()
      await page.locator('[data-module-key="prompts"][data-state="ready"]').first().waitFor({timeout:22000})
      await snap(page,'module-recovered')
      const recovered=await read('monitor-queue')
      assert.ok(!recovered.queue.some(e=>e.id===incident.id))
      assert.equal(recovered.counts.total,queue.counts.total-1)
      await overview.click();await overview.filter({hasText:`(${recovered.counts.total})`}).waitFor()
      await row.waitFor({state:'detached'})
      await page.locator('[data-monitor-tab=tools]').click();await page.locator('[data-monitor-tools]').waitFor()
      await snap(page,'monitor-tools')
    } finally { reporter();providers.delete(mainHome);fs.writeFileSync(manifestPath,baselineManifest) }
    await hall.mainChanged({state:'stopped'})
    fs.unlinkSync(path.join(mainHome,'plugin-data/dsh-isolated-workspaces/main-last-failure.json'))
    await page.locator('.dshws-approval .dshws-next-head button').first().click()
    await page.locator('[data-hall-resources]').waitFor()

    // Hall Resource Center: read actual inventory, then publish a real skill to
    // the pool through the UI confirmation and verify the resulting pool row.
    const initialGet = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/resource-center') && response.request().method() === 'GET')
    await page.locator('[data-hall-resources]').click()
    const initialResponse = await initialGet
    assert.equal(initialResponse.status(), 200)
    const initial = await initialResponse.json()
    assert.equal(initial.ok, true)
    assert.ok(initial.rows.some(row => row.id === 'main:skill:main-skill'), 'fixture main skill should be listed')
    const rc=page.locator('[data-rc-root]')
    await rc.waitFor()
    const mainSkillId = resourceId('main', 'skill', 'main-skill')
    await rc.locator('[data-rc-view=pool][aria-pressed=true]:enabled').waitFor()
    assert.equal(await rc.getAttribute('data-view'),'pool')
    await page.locator('[data-sync-root] [data-sync-target=ws-src]').waitFor({state:'attached'})
    assert.match(await page.locator('[data-rc-root]').innerText(), /大厅视图/)
    await page.locator('[data-migration-preview="true"]').waitFor({state:'attached',timeout:10000})
    assert.deepEqual(
      await page.locator('[data-rc-view]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-rc-view'))),
      ['pool', 'all', 'spaces'],
    )
    await snap(page, 'hall-resources')
    const openDeps=page.locator('[data-rc-action=dependencies]')
    await openDeps.click()
    await page.locator('[data-dep-fix="local-notes"]').click({timeout:6000})
    await page.locator('[data-dep-preview]').waitFor({timeout:5000})
    for(const f of lockFiles)assert.equal(fs.readFileSync(path.join(mainHome,f),'utf8'),stale)
    await snap(page,'dependency-preview')
    await page.locator('[data-dep-apply]').click()
    await page.locator('[data-dep-row="local-notes"]').filter({hasText:'一致'}).waitFor({timeout:6500})
    for(const f of lockFiles)assert.equal(fs.readFileSync(path.join(mainHome,f),'utf8'),stale.replaceAll('retired','local-notes'))
    await snap(page,'dependency-done')
    const heading=page.locator('.dep-line').first().locator('span')
    assert.equal(await heading.count(),4)
    for (const width of [760,480]) {
      await page.setViewportSize({width,height:960})
      assert(await page.locator('[data-dependency-health]').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    }
    await page.setViewportSize({width:1440,height:1100})
    await openDeps.click()
    await page.locator('[data-rc-view="pool"]').click()
    await page.locator('[data-pool-kind=plugin]').click()
    assert.equal(await page.locator('[data-rc-pool-group="official"]').count(),1)
    assert.equal(await page.locator('[data-rc-builtin]').count(),0)
    assert.equal(initial.rows.some(r=>/official-plugins|tool-worktree|exec-host/.test(r.name)),false)
    const choose = key=>page.locator(`[data-origin-filter="${key}"]`).click()
    const category = kind=>page.locator(`[data-pool-kind="${kind}"]`).click()
    const counts=()=>page.locator('[data-origin-filter]').evaluateAll(els=>els.map(e=>Number(e.innerText.match(/\((\d+)\)/)[1])))
    assert.deepEqual(await counts(),[4,2,1,1])
    assert.equal(await page.locator('[data-rc-row]:not([data-rc-kind="plugin"])').count(),0)
    await snap(page,'pool-groups')
    for (const key of ['official','community','local']) {
      await choose(key)
      assert.ok(await page.locator('[data-rc-row]').count()>0)
      assert.equal(await page.locator(`[data-rc-row]:not([data-rc-origin="${key}"])`).count(),0)
    }
    await category('mcp')
    assert.deepEqual(await counts(),[2,0,1,1])
    assert.equal(await page.locator('[data-rc-row]').count(),2)
    await snap(page,'pool-mcp')
    await choose('community')
    assert.equal(await page.locator('[data-rc-row]').count(),1)
    await category('skill')
    assert.equal(await page.locator('[data-origin-filter="all"]').getAttribute('aria-pressed'),'true')
    assert.equal(await page.locator('[data-rc-row]:not([data-rc-kind="skill"])').count(),0)
    await snap(page,'pool-skills')
    await page.locator('[data-rc-filter="source"]').selectOption('main')
    await page.locator('[data-rc-search]').fill('main-skill')
    assert.equal(await page.locator('[data-rc-row]').count(),1)
    assert.match(await page.locator('[data-origin-filter="local"]').innerText(),/\(1\)/)
    await choose('community')
    assert.equal(await page.locator('[data-rc-row]').count(),0)
    await page.locator('[data-rc-action="clear-filters"]').click()
    assert.equal(await page.locator('[data-origin-filter="all"]').getAttribute('aria-pressed'),'true')
    await page.locator('[data-rc-view="all"]').click()
    await page.locator(`[data-rc-row="${mainSkillId}"]`).waitFor()
    await page.locator('[data-rc-view=spaces]').click()
    await page.locator('[data-rc-group=main]').locator(`[data-rc-row="${mainSkillId}"]`).waitFor()
    assert.equal(await page.locator('[data-rc-row][data-rc-source=pool]').count(),0)
    await page.locator('[data-rc-view=all]').click()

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
    assert.equal(await page.locator('[data-pool-kind="skill"]').getAttribute('aria-pressed'),'true')
    await page.locator(`[data-rc-row="${poolId}"]`).waitFor()
    await snap(page, 'hall-resource-pool')

    // Back to the hall home, enter the creation wizard, inspect all four entry
    // modes and create a workspace by copying ws-src's current values.
    await page.locator('.ws-entry-body').getByRole('button', { name: /返回大厅/ }).first().click()
    await cards.filter({has:page.locator('.dshws-card-title').filter({hasText:/^创建工作空间$/})}).click()
    const chooser = page.locator('[data-component="creation-chooser"]')
    await chooser.waitFor()
    assert.deepEqual(
      await chooser.locator('button[data-mode]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-mode'))),
      ['quick', 'custom', 'template', 'copy'],
    )
    for (const [width,columns] of [[1440,4],[800,2],[420,1],[1440,4]]) {
      await page.setViewportSize({width,height:1100})
      const actual = await chooser.locator('button[data-mode]').evaluateAll(nodes=>new Set(nodes.map(n=>n.getBoundingClientRect().left)).size)
      assert.equal(actual,columns,'creation columns at '+width)
      assert.ok(await chooser.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      if(width!==1440)await snap(page,'hall-create-'+width)
    }
    const createPanel=page.locator('[data-creation-panel]')
    for(const mode of ['quick','custom','template']){
      await chooser.locator(`[data-mode=${mode}]`).click()
      await page.locator(`[data-creation-panel=${mode}]`).waitFor()
      if(mode==='quick'){
        assert.equal(await createPanel.locator('input').count(),2)
        assert.equal(await createPanel.locator('nav,[data-policy-fields]').count(),0)
      }else if(mode==='custom'){
        assert.equal(await createPanel.locator('nav button').count(),5)
        await createPanel.getByRole('button',{name:'运行方式与权限',exact:true}).click()
        await createPanel.locator('[data-policy-fields=space]').waitFor()
        assert.equal(await createPanel.locator('[data-feature=roles]').isChecked(),false)
        assert.equal(await createPanel.locator('[data-companion=ledger]').isDisabled(),true)
        await createPanel.getByRole('button',{name:'指令与环境',exact:true}).click()
        await createPanel.locator('[data-action=create-submit]').waitFor()
      }else await createPanel.getByRole('combobox',{name:/^模板/}).waitFor()
      await snap(page,'hall-create-'+mode)
      await createPanel.getByRole('button',{name:'返回创建方式',exact:true}).click()
    }
    assert.equal(visited.writes.filter(([p])=>p.endsWith('/spaces/create')).length,0)
    await chooser.locator('button[data-mode="copy"]').click()
    const copySelect = createPanel.getByRole('combobox',{name:/^复制来源/})
    await copySelect.waitFor()
    const copySources = await copySelect.locator('option').evaluateAll(nodes => nodes.map(node => node.getAttribute('value')))
    assert.equal(copySources[0], '')
    assert.ok(copySources.includes('ws-src') && copySources.includes('ws-other'))
    const prefill=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/spaces/copy-source')&&new URL(r.url()).searchParams.get('id')==='ws-src')
    await copySelect.selectOption('ws-src')
    const source=await (await prefill).json()
    assert.equal(source.ok,true);assert.equal(source.source.instancePolicy.inbound,'protected')
    const inherited=createPanel.locator('[data-policy-fields=space]')
    await inherited.waitFor()
    for(const [dir,value] of [['outbound','collab'],['inbound','protected']]){
      assert.equal(await inherited.locator(`[data-policy=${dir}][aria-pressed=true]`).getAttribute('data-value'),value)
    }
    assert.equal(await inherited.locator('[data-feature=context]').isChecked(),true)
    assert.equal(await inherited.locator('[data-policy-action=inbound-settings]').isChecked(),false)
    assert.equal(await inherited.locator('[data-policy-action=outbound-spaces]').isChecked(),false)
    const copyName = '界面复制空间'
    const copyDir = path.join(projects, 'ws-copy')
    const nameField=createPanel.getByLabel('空间名称 *',{exact:true})
    const folderField=createPanel.getByLabel('主工作目录 *',{exact:true})
    assert.match(await nameField.inputValue(),/资料整理空间.*副本/);assert.equal(await folderField.inputValue(),'')
    await nameField.fill(copyName)
    await folderField.fill(copyDir)
    await snap(page, 'hall-create-copy')
    const createWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/spaces/create') && response.request().method() === 'POST')
    await createPanel.locator('[data-action=create-submit]').click()
    const createResponse = await createWait
    assert.equal(createResponse.status(), 200)
    const creation=createResponse.request().postDataJSON()
    assert.equal(creation.creationMode,'copy');assert.equal(creation.copyFrom,'ws-src')
    assert.equal(creation.confirmAccountReuse,false);assert.equal(creation.isolationOptions.initialCredentialsSnapshot,false)
    const created = await createResponse.json()
    assert.equal(created.ok, true)
    const createdId = created.space?.id
    assert.match(createdId || '', /^ws-/)
    await page.waitForFunction(id=>document.activeElement?.getAttribute('data-launch-id')===id,createdId,{timeout:15000})
    const calls = await page.evaluate(() => window.hallCalls)
    assert.equal(calls.some(call=>call[0]==='openSpace'),false,'Creation must not open a workspace')
    assert.equal(visited.writes.filter(([route])=>route.endsWith('/spaces/create')).length,1)
    assert.ok(!visited.writes.some(([route])=>route.endsWith('/spaces/start')),'Creation must not start a Host')
    assert.equal(hostManager.getStatus(createdId).state,'stopped')
    assert.equal(await home.locator(`[data-launch-id="${createdId}"]`).innerText(),copyName)
    assert.equal(await page.locator('[role=dialog]:visible').count(),0)
    await snap(page, 'hall-create-done')

    const onDisk = new WorkspaceRegistry({ mainHome }).get(createdId)
    assert.equal(onDisk.name, copyName)
    assert.equal(onDisk.primaryDir, copyDir)
    assert.equal(onDisk.creationMode, 'copy')
    assert.equal(onDisk.copyFrom, 'ws-src')
    assert.deepEqual(onDisk.instancePolicy,newPolicy({outbound:'collab',inbound:'protected',features:{guide:true,context:true}}))
    assert.equal(onDisk.ledger.autoInit, false)
    await home.locator(`[data-entry-details="${createdId}"]`).click()
    const offline=page.locator(`[data-workspace-editor="${createdId}"]`)
    await offline.waitFor()
    const sectionNames=editor=>editor.locator('nav > [data-section]').evaluateAll(els=>els.map(el=>el.dataset.section))
    report.observations.hallEditorSections=await sectionNames(offline)
    await offline.locator('nav [data-section=policy]').click()
    assert.equal(await offline.locator('[data-feature=context]').isChecked(),true)
    await offline.locator('[data-feature=roles]').check()
    await offline.locator('nav [data-section=overview]').click()
    assert.equal(await offline.locator('[data-ws-save]').isEnabled(),true)
    await offline.locator('[data-ws-discard]').click()
    await offline.locator('nav [data-section=policy]').click()
    assert.equal(await offline.locator('[data-feature=roles]').isChecked(),false)
    assert.equal(await offline.locator('[data-ws-save]').isDisabled(),true)
    assert.equal(hostManager.getStatus(createdId).state,'stopped')
    await snap(page,'hall-copy-settings')
    await page.locator('#ws-entry-nav').getByRole('button',{name:'监测中心',exact:true}).click()
    await page.locator('[data-monitor-tab=history]').click()
    await page.locator('[data-history-filter=creation]').click()
    const history=page.locator('[data-history-type=creation]').filter({hasText:copyName})
    await history.waitFor();assert.match(await history.innerText(),/未启动|Not started/)
    assert.ok(new WorkspaceRegistry({mainHome}).getEventHistory().some(e=>e.eventId===`workspace-created:${createdId}`&&e.actionId==='create-workspace'))
    await snap(page,'hall-creation-history')
    await page.locator('.mon-center-root').getByRole('button',{name:/返回大厅/}).click()
    await home.locator(`[data-entry-open="${createdId}"]`).click()
    await page.waitForFunction(id=>window.hallCalls.some(call=>call[0]==='openSpace'&&call[1]===id),createdId)
    assert.equal((await page.evaluate(()=>window.hallCalls.filter(call=>call[0]==='openSpace'))).length,1)
    assert.ok(!visited.writes.some(([route])=>route.endsWith('/spaces/start')),'Explicit entry must use the bridge, not a second Host')
    report.observations.hallCreation = { id:createdId,creationMode:onDisk.creationMode,copyFrom:onDisk.copyFrom,outbound:onDisk.instancePolicy.outbound,inbound:onDisk.instancePolicy.inbound,autoOpened:false,manualBridgeOpens:1,history:true }
    assert.deepEqual(visited.errors, [])
    assert.deepEqual(visited.pluginFailures, [])
    t.diagnostic(`Hall: publish ${mainSkillId} -> ${poolId}; copy ${onDisk.copyFrom} -> ${createdId}; 10 cards, dependency preview and repair, 4 modes, focus without start and explicit bridge entry`)
  } finally {
    await browser?.close().catch(() => {})
    await hall?.close({ all: true }).catch(() => {})
    await hostManager?.stopAll().catch(() => {})
    restore()
    safeRemoveDir(root)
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
    context = await browser.newContext({ locale: 'zh-CN',colorScheme:'light', viewport: { width: 1440, height: 960 } })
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
    const initialSettings=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/workspace-settings')&&r.request().method()==='GET')
    await page.getByText('空间设置', { exact: true }).first().click({ timeout: 30000 })
    const initial=await initialSettings
    assert.equal(initial.status(),200);assert.equal((await initial.json()).record.instancePolicy.features.context,false)
    const editor=page.locator('[data-workspace-editor="ws-ui"]')
    const nav=editor.locator('.ws2-columns > nav'),section=name=>nav.locator(`[data-section="${name}"]`)
    const save=editor.locator('.ws2-savebar [data-ws-save]')
    const contextPanel=editor.locator('.ws2-section details').filter({has:page.locator('[data-instructions-panel]')})
    await nav.waitFor()
    const keys=await nav.locator('button[data-section]').evaluateAll(nodes=>nodes.map(node=>node.dataset.section))
    assert.deepEqual(keys,['overview','policy','models','plugins','mcp','skills','local','tools','dirs','context','data','resources','transition','environment','about'])
    if(report.observations.hallEditorSections)assert.deepEqual(keys,report.observations.hallEditorSections)
    report.observations.workspaceEditorSections=keys
    const openContext=async()=>{
      // The session editor is a details child. It mounts as soon as the context
      // section is selected, before the summary is expanded. Select the space
      // layer explicitly so the observation belongs to this workspace only.
      const request=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/context/preview')&&r.request().method()==='GET')
      await section('context').click()
      const response=await request
      const summary=contextPanel.locator(':scope > summary')
      await summary.waitFor()
      if(!await contextPanel.evaluate(e=>e.open))await summary.click()
      return response
    }
    const previewOffResponse = await openContext()
    assert.equal(previewOffResponse.status(), 200)
    const previewOff = await previewOffResponse.json()
    assert.equal(previewOff.ok, true)
    assert.equal(previewOff.readOnly, true)
    await editor.locator('[data-context-readonly="true"] [data-ins-mode=readonly]').waitFor()
    assert.equal(await editor.locator('[data-context-readonly="true"]').count(), 1)
    assert.equal(await contextPanel.locator('[data-context-readonly-notice]').count(), 1)
    assert.match(await contextPanel.locator('[data-context-readonly-notice]').innerText(), /上下文增强已关闭/)
    const addBlock=contextPanel.getByRole('button',{name:'＋ 新增注入块',exact:true})
    assert.equal(await addBlock.isDisabled(), true)
    assert.equal(await page.locator('[role="dialog"]:visible').filter({ hasText: /预览版说明|开始使用/ }).count(), 0, 'native start dialogs should stay closed')
    assert.doesNotMatch(await editor.innerText(),/~undefined\b/)
    report.observations.contextOff = { readOnly: previewOff.readOnly, notice: true, addDisabled: true }
    await snap(page, 'space-context-readonly')

    // Instance policy: switch 空间与会话上下文 on through the real UI and save.
    await section('policy').click()
    const policyPanel = editor.locator('[data-policy-fields=space]')
    await policyPanel.waitFor()
    assert.equal(await policyPanel.locator('[data-policy=outbound][aria-pressed=true]').getAttribute('data-value'),'manage')
    assert.equal(await policyPanel.locator('[data-policy=inbound][aria-pressed=true]').getAttribute('data-value'),'open')
    for(const key of ['hub','ledger']){
      const control=policyPanel.locator(`[data-companion=${key}]`)
      assert.equal(await control.isDisabled(),true);assert.equal(await control.isChecked(),false)
    }
    const contextFeature = policyPanel.locator('input[data-feature="context"]')
    assert.equal(await contextFeature.isChecked(), false)
    assert.equal(await save.isDisabled(),true)
    await snap(page, 'space-policy-before')
    await contextFeature.check()
    assert.equal(await contextFeature.isChecked(), true)
    assert.equal(await save.isDisabled(),false)
    await section('overview').click();await section('policy').click()
    assert.equal(await contextFeature.isChecked(),true)
    assert.equal(new WorkspaceRegistry({mainHome}).get('ws-ui').instancePolicy.features.context,false)
    assert.equal(visited.writes.some(([route])=>route.endsWith('/workspace-settings')),false)
    await snap(page, 'space-policy-edited')
    const saveWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/workspace-settings') && response.request().method() === 'POST')
    await save.click()
    const saveResponse = await saveWait
    assert.equal(saveResponse.status(), 200)
    const postedPolicy = saveResponse.request().postDataJSON()
    assert.deepEqual(postedPolicy,{id:'ws-ui',patch:{instancePolicy:{features:{context:true}}}})
    const savedPolicy = await saveResponse.json()
    assert.equal(savedPolicy.ok, true)
    assert.equal(savedPolicy.record.instancePolicy.features.context,true)
    assert.equal(savedPolicy.record.instancePolicy.legacy,false)
    assert.equal(savedPolicy.live,true)
    assert.equal(typeof savedPolicy.needsReload,'boolean')
    // A separate .wsa-reload status also says 配置已保存. Require the save
    // receipt immediately after the save bar, never the reload reminder.
    const receipt=editor.locator(':scope > .ws2-savebar + [role="status"]')
    await receipt.waitFor({timeout:15000})
    assert.equal((await receipt.innerText()).trim(),savedPolicy.needsReload?'已保存。部分设置下次启动生效。':'已保存')
    assert.equal(await save.isDisabled(),true)
    const storedPolicy = new WorkspaceRegistry({ mainHome }).get('ws-ui').instancePolicy
    assert.equal(storedPolicy.features.context, true)
    assert.equal(storedPolicy.legacy, false)
    assert.equal(storedPolicy.outbound, 'manage')
    assert.equal(storedPolicy.inbound, 'open')
    assert.deepEqual(storedPolicy,savedPolicy.record.instancePolicy)
    report.observations.policyToggle = { needsReload:savedPolicy.needsReload,storedContext:storedPolicy.features.context,postedKeys:Object.keys(postedPolicy.patch.instancePolicy.features) }
    await snap(page, 'space-policy-saved')

    // Context becomes editable immediately and can add a real required block.
    const previewOnResponse = await openContext()
    assert.equal(previewOnResponse.status(), 200)
    const previewOn = await previewOnResponse.json()
    assert.equal(previewOn.ok, true)
    assert.notEqual(previewOn.readOnly, true, 'enabled preview is editable (readOnly is omitted or false)')
    await editor.locator('[data-ins-mode=edit]').waitFor()
    assert.equal(await editor.locator('[data-context-readonly-notice]').count(),0)
    const spaceTab = contextPanel.getByRole('button', { name: '空间必注层（全对话）', exact: true })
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
    await editor.locator('[data-ins-mode=edit]').waitFor()
    assert.equal(await addBlock.isDisabled(),false)
    await snap(page,'space-context-enabled')
    await addBlock.click()
    const form=contextPanel.locator('.dshws-panel').filter({has:page.getByText('新增空间必注自定义块（对本空间每个对话生效）',{exact:true})})
    await form.waitFor()
    const blockTitle = '浏览器验证块'
    const blockText = 'BROWSER_CONTEXT_BLOCK_712'
    await form.getByPlaceholder(/^块标题/).fill(blockTitle)
    await form.getByPlaceholder(/^输入要注入给模型的指令内容/).fill(blockText)
    const contextSaveWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/context/space') && response.request().method() === 'POST')
    await form.getByRole('button', {name:'确认添加（下轮生效）',exact:true}).click()
    const contextSaveResponse = await contextSaveWait
    assert.equal(contextSaveResponse.status(), 200)
    const postedBlocks = contextSaveResponse.request().postDataJSON().mandatoryBlocks
    assert.ok(Array.isArray(postedBlocks) && postedBlocks.some(block => block.title === blockTitle && block.text === blockText))
    const contextSaved = await contextSaveResponse.json()
    assert.equal(contextSaved.ok, true)
    assert.equal(contextSaved.spaceContext.mandatoryBlocks[0].text, blockText)
    await contextPanel.locator('.dshws-ctx-card-body').getByText(blockTitle,{exact:true}).waitFor({timeout:15000})
    assert.equal(await contextPanel.locator('[data-context-readonly="true"]').count(),0)
    const storedContext = new WorkspaceRegistry({ mainHome }).get('ws-ui').context
    assert.equal(storedContext.mandatoryBlocks.some(block => block.title === blockTitle && block.text === blockText), true)
    report.observations.contextWrite = { route: '/context/space', title: blockTitle, persistedOnDisk: true }
    await snap(page, 'space-context-added')

    // Resource Center inside the real space settings, with scoped context label.
    const rcWait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/resource-center') && response.request().method() === 'GET')
    await section('resources').click()
    const rcResponse = await rcWait
    assert.equal(rcResponse.status(), 200)
    const rc = await rcResponse.json()
    assert.equal(rc.ok, true)
    const rcRoot = editor.locator('[data-rc-root]')
    await rcRoot.locator('[data-rc-view=pool][aria-pressed=true]:enabled').waitFor()
    await editor.locator('[data-sync-fixed-target=ws-ui]').waitFor({state:'attached'})
    assert.equal(await rcRoot.locator('[data-rc-action=open-pool-install]').count(),0)
    const mainSkillId = resourceId('main', 'skill', 'main-skill')
    await rcRoot.locator('[data-pool-kind=skill]').click()
    await rcRoot.locator(`[data-rc-row="${mainSkillId}"]`).waitFor()
    const rcText = await rcRoot.innerText()
    assert.match(rcText, /资源中心/)
    assert.match(rcText, /当前空间：界面验证空间/)
    await rcRoot.locator('[data-rc-view="all"]').click()
    const sourceTag=rcRoot.locator(`[data-rc-row="${mainSkillId}"] [data-rc-role=source]`)
    await sourceTag.waitFor()
    assert.match(await sourceTag.innerText(), /来源：主界面/)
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
      await tab.goto(launch.launchUrl,{waitUntil:'domcontentloaded',timeout:40000})
      await tab.getByText('空间设置',{exact:true}).first().waitFor({timeout:30000})
      // Complete both asynchronous onboarding screens before opening the menu.
      // Dismissing either one after opening More closes that menu as well.
      for(const [title,button] of [['预览版说明','继续'],['开始使用','关闭']]){
        const heading=tab.getByText(title,{exact:true}).first()
        await heading.waitFor({timeout:6500}).catch(()=>{})
        if(await heading.isVisible()){
          await tab.getByRole('button',{name:button,exact:true}).last().click()
          await heading.waitFor({state:'hidden'})
        }
      }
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
    if (stderr.length) t.diagnostic(mask(Buffer.concat(stderr).toString('utf8')))
  }
})
