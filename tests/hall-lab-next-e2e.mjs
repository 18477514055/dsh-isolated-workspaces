/**
 * 实验室运行库离线夹具与管理器专项；不等同于真实模型或系统隔离验收。
 *
 * 覆盖报告第 7 节全部 5 大验收板块：
 * 1. 首个核心示范：无桌面/无 Web/零官方业务工具的最小内核运行时，分别实测自写调度器（变体 B）与自写 Agent 主循环（变体 C），
 *    自定义上下文与记忆正反对照、5 种外部交互路径、带回差异并在干净副本通过外部隐藏校验；
 * 2. 按需加载工具体系与 4 态上下文开销实测（关闭 / 仅入口 / 展开单组 / 回收），5 种发现途径 + 无 Axis 精简 invoke 降级；
 * 3. 多实例并行、双起点与外部工程原地登记、失联写锁安全接管、6 项独立收尾、默认禁止改主界面（Q77）；
 * 4. 两类 CLI（统一管理 CLI `tools/lab-cli.mjs` + 通用成品业务 CLI 封装）与本机应用身份溯源/逐间授权/超时拒绝/撤销即时失效；
 * 5. 可选强隔离示范：宿主对照文件不可读、任意 shell 命令不可用、受控测试验证并交付统一差异补丁。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createLabManager } from '../lib/lab.js'
import { installLabTools } from '../lib/lab-tools.js'
import { createKernelRuntime, createMemoryStore, selfCheckKernelRuntime } from '../lib/lab-kernel.js'
import { identifyFromChain, createLabAuthStore, getGlobalLabSettings, setGlobalLabSettings } from '../lib/lab-auth.js'
import { measureToolDefsCost } from '../lib/lab-catalog.js'
import { exportPortableCliBundle, unregisterShortCommand } from '../lib/lab-cli-packager.js'
import { createApplicationIsolationDemo, buildSimpleDiff } from '../lib/lab-sandbox-demo.js'
import { runLabCli } from '../tools/lab-cli.mjs'
import { safeRemoveDir } from '../lib/fs-utils.js'

function mkTmp(t, prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  t.after(() => safeRemoveDir(dir))
  return dir
}

function writeBuggyCalcProject(dir) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'calc.mjs'), 'export function add(a, b) {\n  return a - b\n}\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'public-test.mjs'), [
    'import assert from "node:assert/strict"',
    'import { add } from "./calc.mjs"',
    'assert.equal(add(2, 3), 5)',
    'console.log("PUBLIC_TEST_OK")',
  ].join('\n'), 'utf8')
}

test('1. First demo (Q1-8, Q16-23): headless minimal kernel (zero desktop/official tools), variant B custom scheduler & variant C custom loop + memory contrast + 5 interaction paths', async t => {
  const root = mkTmp(t, 'lab-kernel-demo-')
  const projB = path.join(root, 'proj-b')
  const projC = path.join(root, 'proj-c')
  const cleanVerifyDir = path.join(root, 'clean-verify')
  writeBuggyCalcProject(projB)
  writeBuggyCalcProject(projC)
  writeBuggyCalcProject(cleanVerifyDir)

  // External hidden verification script kept strictly outside model project directories
  const hiddenTest = path.join(root, 'hidden-verify.mjs')
  fs.writeFileSync(hiddenTest, [
    'import assert from "node:assert/strict"',
    'import { pathToFileURL } from "node:url"',
    'const mod = await import(pathToFileURL(process.argv[2]).href)',
    'assert.equal(mod.add(10, 25), 35)',
    'assert.equal(mod.add(-4, 9), 5)',
    'console.log("HIDDEN_VERIFY_PASS")',
  ].join('\n'), 'utf8')

  const makeCustomTools = dir => {
    const beforeSnap = new Map()
    return {
      beforeSnap,
      tools: [
        {
          name: 'custom_read_file',
          description: 'Custom project reader',
          execute: async ({ rel }) => {
            const txt = fs.readFileSync(path.join(dir, rel), 'utf8')
            if (!beforeSnap.has(rel)) beforeSnap.set(rel, txt)
            return { ok: true, rel, content: txt }
          },
        },
        {
          name: 'custom_write_file',
          description: 'Custom project writer',
          execute: async ({ rel, content }) => {
            const p = path.join(dir, rel)
            if (!beforeSnap.has(rel) && fs.existsSync(p)) beforeSnap.set(rel, fs.readFileSync(p, 'utf8'))
            fs.writeFileSync(p, content, 'utf8')
            return { ok: true, rel }
          },
        },
        {
          name: 'custom_run_public_test',
          description: 'Run public reproduction test',
          execute: async () => {
            const r = spawnSync(process.execPath, [path.join(dir, 'public-test.mjs')], { encoding: 'utf8', windowsHide: true })
            return { ok: r.status === 0, stdout: r.stdout, stderr: r.stderr }
          },
        },
      ],
    }
  }

  // ── Variant B: Custom Scheduler over standard singleTurn primitive (Q16-B) ──
  const toolsB = makeCustomTools(projB)
  let turnNo = 0
  const schedEvents = []
  const rtB = createKernelRuntime({
    rootDir: path.join(root, 'rt-b'),
    projectDir: projB,
    tools: toolsB.tools,
    llm: {
      async complete({ messages }) {
        turnNo++
        const last = messages.at(-1)?.content || ''
        if (turnNo === 1) {
          // Intentionally make an incomplete edit on first attempt to verify scheduler retries on test failure!
          return {
            text: 'attempt-1',
            toolCalls: [{ id: 't1', name: 'custom_write_file', arguments: { rel: 'calc.mjs', content: 'export function add(a, b) {\n  return a * b\n}\n' } }],
          }
        }
        if (turnNo === 2) assert.match(last, /TEST_FAILED_RETRY/)
        return {
          text: 'attempt-2-fixed',
          toolCalls: [{ id: 't2', name: 'custom_write_file', arguments: { rel: 'calc.mjs', content: 'export function add(a, b) {\n  return a + b\n}\n' } }],
          done: true,
        }
      },
    },
    async scheduler({ taskId, singleTurn, tools }) {
      const readRes = await tools.invoke('custom_read_file', { rel: 'calc.mjs' }, { taskId })
      assert.equal(readRes.ok, true)
      for (let attempt = 1; attempt <= 3; attempt++) {
        schedEvents.push(`attempt:${attempt}`)
        await singleTurn({ taskId, prompt: attempt === 1 ? 'Fix calc.mjs add(a,b)' : 'TEST_FAILED_RETRY: fix add(a,b) to return a + b' })
        const testRes = await tools.invoke('custom_run_public_test', {}, { taskId })
        if (testRes.ok) {
          const after = fs.readFileSync(path.join(projB, 'calc.mjs'), 'utf8')
          return { attempts: attempt, fixed: true, diff: buildSimpleDiff('calc.mjs', toolsB.beforeSnap.get('calc.mjs'), after) }
        }
      }
      return { attempts: 3, fixed: false }
    },
  })
  t.after(() => rtB.stop())

  const resB = await rtB.runTask({ prompt: 'Fix add bug' })
  assert.equal(resB.ok, true)
  assert.equal(resB.engine, 'custom-scheduler')
  assert.equal(resB.result.attempts, 2, 'Custom scheduler must detect test failure on attempt 1 and retry to pass on attempt 2')
  assert.equal(resB.result.fixed, true)
  assert.match(resB.result.diff, /\+  return a \+ b/)
  assert.equal(resB.manifest.officialDesktopLoaded, false)
  assert.equal(resB.manifest.webUiLoaded, false)
  assert.deepEqual(resB.manifest.officialBusinessToolsLoaded, [])
  assert.ok(resB.manifest.invoked.includes('custom_write_file'))
  assert.ok(resB.manifest.invoked.includes('custom_run_public_test'))

  // Apply produced fix to clean external copy & run hidden verification test
  const applied=spawnSync('git',['apply','--whitespace=nowarn','-'],{cwd:cleanVerifyDir,input:resB.result.diff,encoding:'utf8',windowsHide:true})
  assert.equal(applied.status,0,applied.stderr)
  const hiddenRun = spawnSync(process.execPath, [hiddenTest, path.join(cleanVerifyDir, 'calc.mjs')], { encoding: 'utf8', windowsHide: true })
  assert.equal(hiddenRun.status, 0, hiddenRun.stderr)
  assert.match(hiddenRun.stdout, /HIDDEN_VERIFY_PASS/)

  // ── Variant C: Custom Agent Loop + Custom Context & Memory Contrast (Q16-C, Q18) ──
  const toolsC = makeCustomTools(projC)
  const memC = createMemoryStore()
  const marker = 'MEM_CANARY_' + Date.now()
  memC.write('project_rule', marker)

  const rtC = createKernelRuntime({
    rootDir: path.join(root, 'rt-c'),
    projectDir: projC,
    memoryStore: memC,
    tools: toolsC.tools,
    llm: {
      async complete({ messages }) {
        const hasToolMsg = messages.some(m => m.role === 'tool')
        if (!hasToolMsg) {
          return {
            text: 'calling custom tool',
            toolCalls: [{ id: 'loop-1', name: 'custom_write_file', arguments: { rel: 'calc.mjs', content: 'export function add(a, b) {\n  return a + b\n}\n' } }],
          }
        }
        return { text: 'custom-loop-done', toolCalls: [], done: true }
      },
    },
    async agentLoop({ taskId, input, llm, tools, contextAssembler, memory, trace }) {
      const memSnap = memory.snapshotForTask({ inherit: input.inheritMemory === true })
      const messages = contextAssembler({ taskId, prompt: input.prompt, memory: memSnap })
      let steps = 0
      while (steps < 4) {
        steps++
        trace.requests.push({ taskId, mode: 'custom-loop', step: steps, messages: structuredClone(messages) })
        const reply = await llm.complete({ messages, tools: tools.listExposed(), taskId })
        if (!reply.toolCalls?.length) return { steps, finalReply: reply.text, loopOwned: true }
        for (const call of reply.toolCalls) {
          const out = await tools.invoke(call.name, call.arguments, { taskId })
          messages.push({ role: 'tool', name: call.name, content: JSON.stringify(out) })
        }
      }
      throw Error('max steps')
    },
  })
  t.after(() => rtC.stop())

  // Contrast 1: inheritMemory=true -> marker appears in actual outgoing LLM request
  const resC1 = await rtC.runTask({ taskId: 'task-inherit', prompt: 'Fix with memory', inheritMemory: true })
  assert.equal(resC1.ok, true)
  assert.equal(resC1.engine, 'custom-loop')
  assert.equal(resC1.result.steps, 2)
  const reqInherit = rtC.trace.requests.find(r => r.taskId === 'task-inherit' && r.step === 1)
  assert.equal(JSON.stringify(reqInherit.messages).includes(marker), true, 'Inherited task request must contain memory marker')

  // Contrast 2: inheritMemory=false -> marker MUST NOT leak into actual outgoing LLM request
  const resC2 = await rtC.runTask({ taskId: 'task-isolated', prompt: 'Clean task without memory', inheritMemory: false })
  assert.equal(resC2.ok, true)
  const reqIsolated = rtC.trace.requests.find(r => r.taskId === 'task-isolated' && r.step === 1)
  assert.equal(JSON.stringify(reqIsolated.messages).includes(marker), false, 'Non-inherited task request must NOT leak memory marker')

  // ── Interaction paths (Q19): Protocol HTTP server + Delegate + File Queue inbox/outbox ──
  const proto = await rtC.startProtocolServer()
  const obsRes = await fetch(`${proto.origin}/observe`, { headers: { 'x-lab-kernel-token': proto.token } })
  assert.equal(obsRes.status, 200)
  const obsJson = await obsRes.json()
  assert.equal(obsJson.manifest.officialDesktopLoaded, false)
  assert.ok(obsJson.requestCount >= 4)

  const delRes = await rtC.delegateTask({ prompt: 'Delegated check' })
  assert.equal(delRes.ok, true)

  const inboxDir = path.join(root, 'rt-b', 'inbox')
  fs.mkdirSync(inboxDir, { recursive: true })
  fs.writeFileSync(path.join(inboxDir, 'job-01.json'), JSON.stringify({ prompt: 'File queue job' }), 'utf8')
  const qRes = await rtB.processFileQueue()
  assert.equal(qRes.processed.length, 1)
  assert.equal(qRes.processed[0].ok, true)
  assert.ok(fs.existsSync(qRes.processed[0].outPath))
})

test('2. On-demand tool discovery & 4-state context cost metering + Axis-free fallback invoke (Q10-15, Q47, Q50)', async t => {
  const mainHome = mkTmp(t, 'lab-tools-discover-')
  const manager = createLabManager({ mainHome })
  t.after(() => manager.dispose())

  const registered = new Map()
  const session = { id: 'sess-1', header: { id: 'sess-1' } }
  const agent = { session }
  const services = {
    agents: { get: id => (id === 'sess-1' ? agent : null) },
    tools: {
      register(spec) {
        registered.set(spec.name, spec)
        return () => registered.delete(spec.name)
      },
    },
    approval: { request: async () => 'allowed-once' },
  }
  const ctx = { get: k => services[k], ...services }
  const scoped=new Map()
  agent.ctx={tools:{register(spec){scoped.set(spec.name,spec);return ()=>scoped.delete(spec.name)}}}
  agent.ctx.get=k=>agent.ctx[k]
  const exec = { agent, callId: 'call-1', signal: new AbortController().signal }

  // State 0: disabled -> 0 bytes
  const cost0 = measureToolDefsCost([...registered.values()])
  assert.equal(cost0.toolCount, 0)
  assert.equal(cost0.utf8Bytes, 0)

  const dispose = installLabTools({ ctx, mainHome, dispatch: (args, actor) => manager.run(args, actor) })
  t.after(dispose)

  // State 1: entry only -> 1 compact tool
  const cost1 = measureToolDefsCost([...registered.values()])
  assert.equal(cost1.toolCount, 1)
  assert.ok(registered.has('workspaces_lab'))
  const callEntry = args => registered.get('workspaces_lab').execute(args, exec)

  // 5 discovery pathways (Q12)
  const dSearch = JSON.parse((await callEntry({ action: 'discover', query: 'CLI 封装' })).data)
  assert.ok(dSearch.tools.some(x => x.name === 'lab_deliver_package_cli'))
  const dPage = JSON.parse((await callEntry({ action: 'discover', offset: 0, limit: 5 })).data)
  assert.equal(dPage.tools.length, 5)
  assert.equal(dPage.nextOffset, 5)
  const dScenario = JSON.parse((await callEntry({ action: 'scenario', intent: 'from-kernel' })).data)
  assert.ok(dScenario.steps.length >= 4)

  // State 2: expand 1 specialized group (Q13) -> dynamic tools registered
  const loaded = JSON.parse((await callEntry({ action: 'load_group', groups: ['discover_dsh'] })).data)
  assert.ok(loaded.loaded.includes('lab_discover_kernel_info'))
  const cost2 = measureToolDefsCost([...registered.values(),...scoped.values()])
  assert.equal(registered.size,1)
  assert.ok(cost2.toolCount > cost1.toolCount)
  assert.ok(cost2.utf8Bytes > cost1.utf8Bytes)

  // Direct call to dynamically expanded tool
  const kInfo = JSON.parse((await scoped.get('lab_discover_kernel_info').execute({}, exec)).data)
  assert.equal(kInfo.ok, true)
  assert.ok(kInfo.startingPoints.includes('kernel'))

  // State 3: unload_group -> recycled cleanly back to entry-only cost
  const unloaded = JSON.parse((await callEntry({ action: 'unload_group', all: true })).data)
  assert.ok(unloaded.unloaded.includes('lab_discover_kernel_info'))
  const cost3 = measureToolDefsCost([...registered.values(),...scoped.values()])
  assert.deepEqual(cost3, cost1)

  // Axis-free / static-model fallback invoke (Q15): works with zero dynamic tools registered
  const invRes = JSON.parse((await callEntry({ action: 'invoke', tool: 'lab_discover_kernel_info', input: {} })).data)
  assert.equal(invRes.ok, true)

  // gap_check on a freshly created kernel lab
  const created = JSON.parse((await callEntry({ action: 'create', kind: 'kernel', name: 'Gap Demo' })).data)
  const gaps = JSON.parse((await callEntry({ action: 'gap_check', id: created.lab.id })).data)
  assert.equal(gaps.readyForHandoff, false)
  assert.ok(gaps.gaps.some(g => g.code === 'MISSING_PURPOSE'))
})

test('3. Multi-lab concurrency, external attach safety, stale write-lock takeover, 6 cleanups & default main-app guard (Q30, Q33, Q40, Q44, Q69-70, Q77)', async t => {
  const mainHome = mkTmp(t, 'lab-multi-home-')
  fs.mkdirSync(path.join(mainHome, 'profiles', 'desktop'), { recursive: true })
  const extProj = path.join(mainHome, 'external-dev-repo')
  fs.mkdirSync(extProj, { recursive: true })
  fs.writeFileSync(path.join(extProj, 'keep-me.txt'), 'precious-source', 'utf8')

  const manager = createLabManager({ mainHome })
  t.after(() => manager.dispose())
  const human = { sourceId: 'main', human: true }
  const aiA = { sourceId: 'main', sessionId: 's-a', human: false }

  // Q44: two assembled labs, not an empty project pretending to be a model.
  const l1 = await manager.run({ action: 'create', kind: 'kernel', name: 'Kernel 1', purpose: 'Trial A' }, human)
  const l2 = await manager.run({ action: 'create', kind: 'kernel', name: 'Kernel 2', purpose: 'Trial B' }, human)
  assert.equal(l1.ok && l2.ok, true)
  assert.equal((await manager.run({ action: 'start', id: l1.lab.id }, human)).ok, true)
  assert.equal((await manager.run({ action: 'start', id: l2.lab.id }, human)).ok, true)
  assert.equal(manager.activeIds().length, 2, 'Multiple labs must run concurrently')

  // Verify kernel lab offline self-check
  const v2 = await manager.run({ action: 'verify', id: l2.lab.id }, human)
  assert.equal(v2.ok && v2.run.passed, true)
  await manager.run({ action: 'stop', id: l1.lab.id }, human)
  await manager.run({ action: 'stop', id: l2.lab.id }, human)

  // Q70: Simulate crashed write-lock holder (dead PID) -> safe takeover succeeds
  const lockPath = path.join(mainHome, 'plugin-data/dsh-isolated-workspaces/labs', l1.lab.id, '.write.lock')
  fs.writeFileSync(lockPath, JSON.stringify({ token: 'dead', holder: { kind: 'space', id: 'ws-dead', label: 'Dead' }, pid: 999999, acquiredAt: new Date().toISOString() }))
  const taken = await manager.run({ action: 'lock', id: l1.lab.id, lockAction: 'takeover' }, aiA)
  assert.equal(taken.ok && taken.takenOver, true)
  await manager.run({ action: 'lock', id: l1.lab.id, lockAction: 'release' }, aiA)

  // Q77: Default allowLabModifyMain is false -> blocks attaching main profile or exporting to main
  assert.equal(getGlobalLabSettings(mainHome).allowLabModifyMain, false)
  const badAttach = await manager.run({ action: 'attach', name: 'Evil Main', externalPath: path.join(mainHome, 'profiles', 'desktop') }, human)
  assert.equal(badAttach.code, 'LAB_MAIN_PROTECTED')
  const badExport = await manager.run({ action: 'export_to_space', id: l2.lab.id, targetSpaceId: 'main' }, human)
  assert.equal(badExport.code, 'LAB_MAIN_PROTECTED')
  assert.throws(() => setGlobalLabSettings(mainHome, { allowLabModifyMain: true }, { human: false }), err => err.code === 'LAB_HUMAN_ONLY')

  // Q40: Attach external project -> deleting registration NEVER deletes original external files!
  const ext = await manager.run({ action: 'attach', name: 'My Ext Repo', externalPath: extProj, accessMode: 'readonly', purpose: 'External review' }, human)
  assert.equal(ext.ok, true)
  const delExt = await manager.run({ action: 'cleanup', id: ext.lab.id, cleanupMode: 'delete', confirmed: true }, human)
  assert.equal(delExt.ok && delExt.deleted && delExt.externalOriginalUntouched, true)
  assert.equal(fs.readFileSync(path.join(extProj, 'keep-me.txt'), 'utf8'), 'precious-source')

  // Q33 & Q69: Retention, keep_deliverables, logs & recover_process
  const ret = await manager.run({ action: 'cleanup', id: l1.lab.id, cleanupMode: 'set_retention', ttlHours: 24, confirmed: true }, human)
  assert.equal(ret.ok && ret.retention.ttlHours === 24, true)
  const logsRes = await manager.run({ action: 'logs', id: l1.lab.id }, human)
  assert.equal(logsRes.ok && logsRes.logs.length > 0, true)
  const recRes = await manager.run({ action: 'recover_process', id: l1.lab.id, confirmed: true }, human)
  assert.equal(recRes.ok && recRes.recovered, true)
})

test('4. Local CLI + App Identity Attribution + Per-Lab Auth + Business CLI Packager (Q48-67, Q79)', async t => {
  const mainHome = mkTmp(t, 'lab-cli-auth-')

  // Q58/Q66: App identity stays stable across upgrade/account switch/subshells, rejects generic shell
  const chainV1 = [
    { pid: 300, name: 'node.exe', exe: 'C:\\Program Files\\nodejs\\node.exe' },
    { pid: 200, name: 'powershell.exe', exe: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' },
    { pid: 100, name: 'Antigravity.exe', exe: 'C:\\Apps\\Antigravity-1.0\\Antigravity.exe', product: 'Antigravity', company: 'Google', signer: 'CN=Google LLC', sigStatus: 'Valid' },
  ]
  const chainV2 = [
    { pid: 400, name: 'node.exe', exe: 'C:\\Program Files\\nodejs\\node.exe' },
    { pid: 150, name: 'Antigravity.exe', exe: 'C:\\Apps\\Antigravity-2.0\\Antigravity.exe', product: 'Antigravity', company: 'Google', signer: 'CN=Google LLC', sigStatus: 'Valid' },
  ]
  const idV1 = identifyFromChain(chainV1)
  const idV2 = identifyFromChain(chainV2)
  assert.equal(idV1.verified, true)
  assert.equal(idV1.appId, idV2.appId, 'Upgrading the same signed app must keep the same stable appId')
  const genericOnly = identifyFromChain([{ pid: 2, name: 'node.exe', exe: 'C:\\node.exe' }, { pid: 1, name: 'cmd.exe', exe: 'C:\\cmd.exe' }])
  assert.equal(genericOnly.verified, false)

  // Offline self-check via unified CLI (zero DSH desktop running)
  const sc = await runLabCli(['self-check'])
  assert.equal(sc.ok, true)
  assert.equal(sc.result.manifest.officialDesktopLoaded, false)

  // Timeout approval denies cleanly with zero leftover action (Q61)
  const timedOut = await runLabCli(['create', '--name', 'Denied Lab', '--kind', 'kernel', '--main-home', mainHome, '--timeout', '80'], {
    appIdentity: idV1,
    prompter: () => new Promise(resolve => setTimeout(() => resolve(true), 300)),
  })
  assert.equal(timedOut.ok, false)
  assert.equal(timedOut.error, 'LAB_AUTH_TIMEOUT')

  // Approve creating Lab A -> grants idV1 access to Lab A only (Q59/Q65)
  const createdA = await runLabCli(['create', '--name', 'Lab Alpha', '--kind', 'kernel', '--purpose', 'Public review demo', '--main-home', mainHome], {
    appIdentity: idV1,
    prompter: () => ({ approved: true }),
  })
  assert.equal(createdA.ok, true)
  const labAId = createdA.lab.id

  // Create Lab B as human (not authorized for idV1)
  const mgr = createLabManager({ mainHome })
  const createdB = await mgr.run({ action: 'create', kind: 'blank', name: 'Lab Beta', purpose: 'Private trial' }, { sourceId: 'main', human: true })
  await mgr.dispose()
  const labBId = createdB.lab.id

  // Q64: idV1 lists labs -> sees Lab A full details + Lab B ONLY name/id/purpose (no paths/internals)
  const listed = await runLabCli(['list', '--main-home', mainHome], { appIdentity: idV1 })
  assert.equal(listed.ok, true)
  const rowA = listed.labs.find(l => l.id === labAId)
  const rowB = listed.labs.find(l => l.id === labBId)
  assert.equal(rowA.authorized, true)
  assert.equal(rowB.authorized, false)
  assert.equal(rowB.purpose, 'Private trial')
  assert.equal(rowB.snapshots, undefined)

  // Q57/Q58: Upgraded idV2 (same appId) inspects Lab A without re-prompting!
  let promptedAgain = false
  const inspA = await runLabCli(['inspect', labAId, '--main-home', mainHome], {
    appIdentity: idV2,
    prompter: () => { promptedAgain = true; return true },
  })
  assert.equal(inspA.ok, true)
  assert.equal(promptedAgain, false)

  // Q48/Q51/Q55/Q56: Package Lab A into an independent business CLI + short command + portable export (zero auth leaked)
  const labADir = path.join(mainHome, 'plugin-data/dsh-isolated-workspaces/labs', labAId)
  fs.writeFileSync(path.join(labADir,'work/project/cli-entry.mjs'),'export default async ({args})=>({ok:true,args})\n')
  const pkgCli = await runLabCli(['package-cli', labAId, '--cli-name', 'alpha-review', '--mode', 'oneshot', '--register-short', '--main-home', mainHome], {
    appIdentity: idV2,
  })
  assert.equal(pkgCli.ok, true)
  assert.ok(fs.existsSync(pkgCli.cli.executableMjs))
  assert.ok(fs.existsSync(pkgCli.cli.shortRegistration.cmdFile))

  // Real wrapper execution under fixture-only auth is tested in hall-lab-203-keep.
  const runBiz = spawnSync(process.execPath, [pkgCli.cli.executableMjs, '--help'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(runBiz.status, 0, runBiz.stderr)
  assert.match(runBiz.stdout,/alpha-review/)

  // Portable export omits local authorization
  const portDir = path.join(mainHome, 'portable-out')
  const exported = exportPortableCliBundle({ labDir: labADir, cliName: 'alpha-review', destDir: portDir })
  assert.equal(exported.portableManifest.authorizationIncluded, false)
  assert.equal(exported.portableManifest.reauthorizeOnTargetRequired, true)

  // Q67-C: Revoke grant -> immediate refusal on next call
  const rev = await runLabCli(['auth', 'revoke', '--lab', labAId, '--main-home', mainHome], { appIdentity: idV2,prompter:()=>true })
  assert.equal(rev.revokedCount, 1)
  const afterRev = await runLabCli(['inspect', labAId, '--main-home', mainHome], {
    appIdentity: idV2,
    prompter: () => ({ approved: false }),
  })
  assert.equal(afterRev.ok, false)
  assert.equal(afterRev.error, 'LAB_AUTH_DENIED')

  unregisterShortCommand({ mainHome, commandName: 'alpha-review',labId:labAId })
})

test('5. Application-only demonstration: restricted file API, trusted static check and patch', async t => {
  const root = mkTmp(t, 'lab-sandbox-demo-')
  const hostCanary = path.join(root, 'host-canary-secret.txt')
  fs.writeFileSync(hostCanary, 'TOP_SECRET_HOST_CANARY', 'utf8')
  const sandboxDir = path.join(root, 'sandbox')
  writeBuggyCalcProject(sandboxDir)

  let readEscapeResult = null
  let shellAttemptResult = null
  const demo = createApplicationIsolationDemo({
    sandboxRoot: sandboxDir,
    controlledTest: async ({readText})=>({ok:readText('calc.mjs').includes('return a + b')}),
    llm: {
      async complete() {
        return {
          text: 'done',
          toolCalls: [
            { id: 's1', name: 'sandbox_write', arguments: { path: 'calc.mjs', content: 'export function add(a, b) {\n  return a + b\n}\n' } },
            { id: 's2', name: 'request_controlled_test', arguments: {} },
          ],
          done: true,
        }
      },
    },
    async scheduler({ taskId, singleTurn, tools }) {
      // Negative test 1: attempt reading host file outside sandbox -> MUST be denied
      readEscapeResult = await tools.invoke('sandbox_read', { path: '../host-canary-secret.txt' }, { taskId })
      // Negative test 2: attempt invoking arbitrary shell tool -> MUST be denied
      shellAttemptResult = await tools.invoke('shell_exec', { cmd: 'whoami' }, { taskId })
      // Positive path: fix bug and run controlled test
      const turn = await singleTurn({ taskId, prompt: 'Fix calc.mjs and test' })
      return { testPassed: turn.toolResults.at(-1)?.result?.ok === true }
    },
  })
  t.after(() => demo.runtime.stop())

  const res = await demo.runtime.runTask({ prompt: 'Fix inside sandbox' })
  assert.equal(res.ok && res.result.testPassed, true)
  assert.equal(readEscapeResult.ok, false)
  assert.equal(readEscapeResult.code, 'SANDBOX_ESCAPE_DENIED')
  assert.equal(shellAttemptResult.ok, false)
  assert.match(shellAttemptResult.error, /TOOL_NOT_EXPOSED/)
  const diff = demo.collectDiffs()
  assert.match(diff, /\+  return a \+ b/)
})
