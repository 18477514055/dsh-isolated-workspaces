/**
 * P3 端到端实测验收脚本：
 * 1. 两层可编辑上下文注入引擎：
 *    - 空间必注层（空间指令 + 多目录清单 + 附加目录 AGENTS.md 自动合并）；
 *    - 单对话独立层（按 sessionId 持久化、自定义块增删改、自动来源块开关禁用与内存覆写不改原文件）；
 *    - 严守 P0-04：禁用已入账 system section 时保留条目并置 text: ''；
 *    - 完整预览 + Token 估算；
 * 2. 台账归属由外置插件决定：旧 V3/V4、独立子目录与附加目录均不被桥接修改。
 */

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { installContextEngine } from '../lib/context-engine.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import {
  ensureSpaceLedgerInitialized,
  mountSpaceLedgerBridge,
  readSpaceLedgerSummary,
  resolveSpaceLedgerRoot,
} from '../lib/ledger-bridge.js'
import { WorkspaceRegistry } from '../lib/registry.js'
import {installFixture,LEDGER} from './companion-fixture.mjs'

const rootTmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'dsh-ws-p3-verify-'))
const mainHome = path.join(rootTmp, 'main-home')
const dirPrimary = path.join(rootTmp, 'repo-main')
const dirExtra = path.join(rootTmp, 'repo-extra')

fs.mkdirSync(mainHome, { recursive: true })
fs.mkdirSync(dirPrimary, { recursive: true })
fs.mkdirSync(dirExtra, { recursive: true })

// 放真实 AGENTS.md 在主目录和附加目录；再在附加目录故意放一个干扰用的 .dsh-ledger.json
const extraAgentsPath = path.join(dirExtra, 'AGENTS.md')
const extraAgentsOrigText = '# Extra Repo Rules\nAlways preserve binary compatibility.\n'
fs.writeFileSync(path.join(dirPrimary, 'AGENTS.md'), '# Primary Repo Rules\nUse Chinese comments.\n', 'utf8')
fs.writeFileSync(extraAgentsPath, extraAgentsOrigText, 'utf8')
fs.writeFileSync(path.join(dirExtra, '.dsh-ledger.json'), '{"protocolVersion":3,"active":"EVIL.md"}\n', 'utf8')

try {
  const registry = new WorkspaceRegistry({ mainHome })
  let spaceMain = registry.create({
    id: 'ws-p3-main',
    name: 'P3 主空间',
    primaryDir: dirPrimary,
    extraDirs: [dirExtra],
    ledger: { mode: 'shared-primary', protocol: 'v3', autoInit: true },
  })

  // 同主目录建第二个空间：选择独立台账子目录分家（Q55）
  const spaceAudit = registry.create({
    id: 'ws-p3-audit',
    name: 'P3 同仓库审计空间',
    primaryDir: dirPrimary,
    extraDirs: [],
    ledger: { mode: 'isolated-subdir', protocol: 'v4', autoInit: true },
  })

  console.log('=== [1/3] 实测两层上下文注入引擎（空间必注 + 单对话覆写 + 不改原文件 + section 置空铁律） ===')
  const ev = new EventEmitter()
  const mockCtx = {
    on(event, fn) {
      ev.on(event, fn)
      return () => ev.off(event, fn)
    },
    get: () => null,
    logger: console,
  }

  const engine = installContextEngine({
    ctx: mockCtx,
    spaceHome: path.join(mainHome, 'workspaces', 'ws-p3-main'),
    primaryDir: spaceMain.primaryDir,
    extraDirs: spaceMain.extraDirs,
    getSpaceRecord: () => spaceMain,
    updateSpaceRecord: (patch) => {
      spaceMain = registry.update('ws-p3-main', patch)
      return { record: spaceMain }
    },
  })

  // 配置空间必注层（专属指令 + 自定义必注块 + 禁用一个系统 section）
  engine.saveSpaceContext({
    spacePrompt: '你正在 P3 逆向工作空间中，所有分析必须附带偏移地址。',
    mandatoryBlocks: [
      { id: 'mb-1', title: '安全纪律', text: '禁止写入外部目录。', enabled: true, order: 1 },
    ],
    sourceOverrides: {
      'section:legacy-hint': { disabled: true },
    },
  })

  // 预览空间必注层，找出附加目录 AGENTS.md 的 sourceId
  const spacePrev = engine.previewContext()
  assert.ok(spacePrev.totalTokens > 0)
  const extraAgentsBlock = spacePrev.blocks.find((b) => b.originPath === fs.realpathSync.native(extraAgentsPath))
  assert.ok(extraAgentsBlock, '必须自动扫描出附加目录 AGENTS.md')
  assert.equal(extraAgentsBlock.enabled, true)

  // 配置单对话层：对 session-A 内存覆写附加目录 AGENTS.md + 新增单对话自定义块；对 session-B 禁用台账注入
  engine.saveSessionContext('session-A', {
    customBlocks: [
      { id: 'sb-1', title: '本轮聚焦', text: '只关注 ELF 头解析。', enabled: true, order: 1 },
    ],
    sourceOverrides: {
      [extraAgentsBlock.sourceId]: { overrideText: '# Overridden in Memory Only\nFocus on ABI v2.' },
    },
  })
  engine.saveSessionContext('session-B', {
    sourceOverrides: {
      'ledger:active': { disabled: true },
    },
  })

  // 验证 system-prompt/assemble 钩子（含 section 禁用必须保留条目并将 text 置 ''）
  const assembly = {
    sessionId: 'session-A',
    sections: [
      { name: 'persona', text: 'You are DSH.' },
      { name: 'legacy-hint', text: 'Old hint to disable.' },
    ],
    contexts: [],
  }
  await engine.handleSystemPromptAssemble(assembly, { session: { header: { id: 'session-A' } } }, async () => assembly)
  assert.equal(assembly.sections.length, 2, '禁用 section 严禁从数组删除条目！')
  assert.equal(assembly.sections[1].text, '', '禁用 section 必须将 text 置空字符串！')
  assert.ok(assembly.contexts.some((c) => c.name === 'dsh-workspaces:directories' && c.text.includes(fs.realpathSync.native(dirExtra))))
  assert.ok(assembly.contexts.some((c) => c.name === 'dsh-workspaces:space-prompt' && c.text.includes('偏移地址')))
  assert.ok(assembly.contexts.some((c) => c.name === 'dsh-workspaces:session-block:sb-1' && c.text.includes('ELF')))

  // 验证 agent/pre-step 钩子：session-A 收到覆写后的附加目录 AGENTS.md（且磁盘原文件未动！），session-B 屏蔽台账注入
  const preA = await engine.handlePreStep({
    sessionId: 'session-A',
    messages: [
      { id: 'm-1', role: 'user', source: { kind: 'project-ledger-notes' }, content: [{ type: 'text', text: 'LEDGER_BODY' }] },
    ],
  })
  const extraMsgA = preA.messages.find((m) => m.source?.kind === 'dsh-workspaces-extra-agents-md')
  assert.ok(extraMsgA && typeof extraMsgA.id === 'string' && extraMsgA.id.length > 0, '注入消息必须带合法非空 string id')
  assert.ok(extraMsgA.content[0].text.includes('Overridden in Memory Only'), '应注入单对话内存覆写后的文本')
  assert.equal(fs.readFileSync(extraAgentsPath, 'utf8'), extraAgentsOrigText, '内存覆写绝不能修改磁盘原 AGENTS.md 文件！')

  const preB = await engine.handlePreStep({
    sessionId: 'session-B',
    messages: [
      { id: 'm-2', role: 'user', source: { kind: 'project-ledger-notes' }, content: [{ type: 'text', text: 'LEDGER_BODY' }] },
    ],
  })
  assert.ok(!preB.messages.some((m) => m.source?.kind === 'project-ledger-notes'), 'session-B 禁用台账注入后应被剥离')

  // 验证完整预览含单对话覆写标记与 Token 估算
  const previewA = engine.previewContext('session-A')
  const extraInPrevA = previewA.blocks.find((b) => b.sourceId === extraAgentsBlock.sourceId)
  assert.equal(extraInPrevA.overridden, true)
  assert.equal(extraInPrevA.overriddenBy, 'session')
  engine.dispose()
  console.log('✓ [1/3] 两层可编辑上下文引擎实测全部通过')

  const before=fs.readdirSync(dirPrimary)
  for(const rec of [spaceMain,spaceAudit]) {
    assert.equal(ensureSpaceLedgerInitialized(rec).ok,false)
    assert.equal(resolveSpaceLedgerRoot(rec),null)
    assert.equal(readSpaceLedgerSummary(rec).unavailable,true)
  }
  assert.deepEqual(fs.readdirSync(dirPrimary),before)
  console.log('✓ [2/3] 未指定项目根、未初始化或覆盖独立记忆')
  const home=path.join(mainHome,'workspaces',spaceMain.id)
  const opts={spaceHome:home,selection:'external',ctx:{get:k=>k==='loader'?{entries:()=>[{name:LEDGER,fiber:{state:2,uid:1}}]}:null}}
  const bridge=await mountSpaceLedgerBridge(opts)
  assert.equal(bridge.status,'missing');assert.equal(bridge.resolveProjectRoot,undefined)
  installFixture(home,'ledger')
  fs.writeFileSync(path.join(home,'profiles/web/package.json'),JSON.stringify({dsh:{profile:{bundles:[LEDGER]}}}))
  assert.equal(bridge.status,'ready');bridge.dispose()
  assert.equal(fs.readFileSync(path.join(dirExtra,'.dsh-ledger.json'),'utf8'),'{"protocolVersion":3,"active":"EVIL.md"}\n')
  assert.deepEqual(fs.readdirSync(dirPrimary),before)
  console.log('✓ [3/3] 外置台账装配状态与附加目录保全')
} finally {
  safeRemoveDir(rootTmp)
}
