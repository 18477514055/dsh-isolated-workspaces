/**
 * P3 端到端实测验收脚本：
 * 1. 两层可编辑上下文注入引擎：
 *    - 空间必注层（空间指令 + 多目录清单 + 附加目录 AGENTS.md 自动合并）；
 *    - 单对话独立层（按 sessionId 持久化、自定义块增删改、自动来源块开关禁用与内存覆写不改原文件）；
 *    - 严守 P0-04：禁用已入账 system section 时保留条目并置 text: ''；
 *    - 完整预览 + Token 估算；
 * 2. 项目台账双轨融合：
 *    - 外置未安装时自动激活内置 `vendor/ledger`（1.8.1）并挂接第 0 判据 `registerRootProvider`；
 *    - 屏蔽附加目录自带 `.dsh-ledger.json` 的干扰（锁死主目录）；
 *    - 同主目录建两个空间，分别验证共享台账模式与 `isolated-subdir` 独立台账子目录完全物理分家；
 *    - V3/V4 一键初始化 + 已有台账无损接管 + 详情页台账概览读取。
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

const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-p3-verify-'))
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

  console.log('=== [2/3] 实测同主目录多空间台账初始化、V3/V4 分家与概览读取 ===')
  const initMain = ensureSpaceLedgerInitialized(spaceMain)
  assert.equal(initMain.ok, true)
  assert.equal(initMain.action, 'initialized')
  assert.equal(initMain.protocolVersion, 3)

  // 二次初始化必须无损接管复用（绝不覆盖）
  const initMainAgain = ensureSpaceLedgerInitialized(spaceMain)
  assert.equal(initMainAgain.action, 'reused')

  // 同主目录第二个空间选择 isolated-subdir + V4 -> 独立分家，不与主空间冲突！
  const initAudit = ensureSpaceLedgerInitialized(spaceAudit)
  assert.equal(initAudit.ok, true)
  assert.equal(initAudit.action, 'initialized')
  assert.equal(initAudit.protocolVersion, 4)
  assert.notEqual(resolveSpaceLedgerRoot(spaceMain), resolveSpaceLedgerRoot(spaceAudit), '同主目录选独立子目录时两个空间台账根必须完全分离')

  const sumMain = readSpaceLedgerSummary(spaceMain)
  const sumAudit = readSpaceLedgerSummary(spaceAudit)
  assert.equal(sumMain.initialized, true)
  assert.equal(sumMain.protocolVersion, 3)
  assert.ok(sumMain.activeLines > 0)
  assert.equal(sumAudit.initialized, true)
  assert.equal(sumAudit.protocolVersion, 4)
  console.log('✓ [2/3] 同主目录多空间 V3/V4 台账分家与概览读取实测全部通过')

  console.log('=== [3/3] 实测内置 vendor/ledger 双轨融合 + 第 0 判据压制附加目录干扰 ===')
  const bridge = await mountSpaceLedgerBridge({
    ctx: mockCtx,
    getSpaceRecord: () => spaceMain,
  })
  assert.equal(bridge.mode, 'builtin-vendor', '未装外部台账插件时必须激活内置 vendor/ledger 兜底')
  assert.ok(bridge.vendorVersion, '应读取到 vendor/ledger 版本号')
  assert.equal(typeof bridge.resolveProjectRoot, 'function')

  // 关键防串台验证：即使会话 cwd 传的是自带 .dsh-ledger.json 的附加目录 dirExtra，第 0 判据也必须牢牢锁回空间主目录 dirPrimary！
  const resolvedRoot = bridge.resolveProjectRoot('session-A', dirExtra)
  assert.equal(resolvedRoot, path.resolve(spaceMain.primaryDir), '第 0 判据必须压过附加目录自带的 .dsh-ledger.json！')
  bridge.dispose()
  console.log(`✓ [3/3] 内置 vendor/ledger (${bridge.vendorVersion}) 双轨融合与第 0 判据实测全部通过`)

  console.log('\n🎉 P3 两层上下文引擎与项目台账双轨融合 3/3 项端到端实测全部 PASS！')
} finally {
  safeRemoveDir(rootTmp)
}
