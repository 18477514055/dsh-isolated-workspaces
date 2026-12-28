import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { createProjectRuntime, initProject } from '../lib/lab-project.js'
import { buildSimpleDiff, createApplicationIsolationDemo } from '../lib/lab-sandbox-demo.js'

function fixture(t) {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lab203-kernel-'))
  const dir = path.join(mainHome, 'labs', 'test')
  const work = path.join(dir, 'work'), project = path.join(work, 'project')
  fs.mkdirSync(project, { recursive: true })
  const instances = []
  t.after(async () => {
    try { for (const runtime of instances) await runtime.stop() }
    finally { safeRemoveDir(mainHome) }
  })
  function write(entry, config = {}, root = project) {
    fs.writeFileSync(path.join(root, 'lab-kernel.json'), JSON.stringify({ schema: 1, entry: './lab-entry.mjs', ...config }))
    fs.writeFileSync(path.join(root, 'lab-entry.mjs'), entry)
  }
  async function boot(meta = { kind: 'kernel' }, extra = {}) {
    const rt = await createProjectRuntime({ dir, meta, ...extra })
    instances.push(rt)
    return rt
  }
  return { mainHome, dir, work, project, write, boot }
}

test('empty stays unassembled; offline example verifies this instance, not a second runtime', async t => {
  const { project, boot } = fixture(t)
  const blank = await boot({ kind: 'blank' })
  assert.equal(blank.getBootManifest().assembled, false)
  assert.equal((await blank.verify()).passed, false)
  await assert.rejects(blank.runTask({ prompt: 'x' }), { code: 'LAB_PROJECT_UNASSEMBLED' })
  await blank.stop()
  assert.deepEqual(fs.readdirSync(project), [])
  initProject(project)
  assert.throws(() => initProject(project), { code: 'LAB_PROJECT_EXISTS' })
  const rt = await boot()
  const initial = rt.getBootManifest()
  assert.deepEqual(initial.invoked, [])
  const task = await rt.runTask({ prompt: '你好🍏' })
  assert.equal(task.result.toolResults[0].result.count, 3)
  const report = await rt.verify()
  assert.equal(report.scope, 'current-project')
  assert.equal(report.modelSource, 'offline-demo')
  assert.equal(report.instanceId, initial.instanceId)
  assert.equal(report.passed, true)
  assert.deepEqual(report.evidence, { modelCalls: 1, toolCalls: 1, adapterCalls: 0 })
  assert.deepEqual(report.manifest.invoked, ['count_characters'])
  assert.equal(rt.getBootManifest().toolCalls, 2)
  await rt.stop()
  await assert.rejects(rt.verify(), { code: 'LAB_STOPPED' })
  await assert.rejects(rt.processFileQueue(), { code: 'LAB_STOPPED' })
})

test('broken declarations, components, duplicates and absent official service fail closed before ready', async t => {
  const { project, mainHome, boot, write } = fixture(t)
  fs.writeFileSync(path.join(project, 'lab-kernel.json'), '{')
  await assert.rejects(boot(), { code: 'LAB_PROJECT_CONFIG' })
  write('export const x = 1', { entry: '../wrong.mjs' })
  await assert.rejects(boot(), { code: 'LAB_PROJECT_PATH' })
  write('export const x = 1')
  await assert.rejects(boot(), { code: 'LAB_PROJECT_FACTORY' })
  for (const [body, code] of [
    ['llm:{}', 'LAB_MODEL_REQUIRED'],
    ['llm:{complete(){}},tools:[{name:"x",execute(){}},{name:"x",execute(){}}]', 'LAB_PROJECT_TOOL'],
    ['llm:{complete(){}},memoryStore:{}', 'LAB_PROJECT_MEMORY'],
    ['llm:{complete(){}},scheduler(){},agentLoop(){}', 'LAB_PROJECT_ENGINE'],
    ['officialSingleTurn(){}', 'LAB_OFFICIAL_TURN'],
    ['useOfficialSingleTurn:true', 'LAB_OFFICIAL_TURN'],
    ['buildOnly:true,build(){return {ok:false}}', 'LAB_PROJECT_BUILD'],
  ]) {
    write(`export function createProject(){return {${body}}}`)
    await assert.rejects(boot(), { code })
  }
  fs.mkdirSync(path.join(mainHome, 'outside'))
  fs.symlinkSync(path.join(mainHome, 'outside'), path.join(project, 'redirect'), 'junction')
  write('export function createProject(){}', { entry: './redirect/code.mjs' })
  await assert.rejects(boot(), { code: 'LAB_PATH' })
  write('export function createProject(){return {llm:{complete(){return {text:"ok"}}}}}')
  const repaired = await boot()
  assert.equal((await repaired.runTask({ prompt: 'run' })).result.text, 'ok')
  assert.equal((await repaired.verify()).code, 'LAB_VERIFY_MISSING')
})

test('invalid or failed acceptance is never treated as passing', async t => {
  const { boot, write } = fixture(t)
  for (const result of ['{}', '{checks:[]}', '{checks:[{name:"x",ok:1}]}', '{checks:[{name:"x",ok:false}]}',
    '{passed:false,checks:[{name:"x",ok:true}]}']) {
    write(`export function createProject(){return {buildOnly:true,verify(){return ${result}}}}`)
    const rt = await boot()
    assert.equal((await rt.verify()).passed, false)
    await rt.stop()
  }
})

test('scheduler controls retries through an injected host turn (fixture, not official inference)', async t => {
  const { write, boot } = fixture(t)
  write(`export function createProject(){return {
    useOfficialSingleTurn:true,
    async scheduler({taskId,singleTurn,input}) {
      let result = await singleTurn({taskId,prompt:input.prompt})
      if (!result.done) result = await singleTurn({taskId,prompt:'retry'})
      return result.text
    },
    verify({getBootManifest}) { return {checks:[{name:'two calls',ok:getBootManifest().adapterCalls === 2}]} }
  }}`)
  const calls = []
  const rt = await boot({ kind: 'blank' }, { officialSingleTurn: async ({ prompt }) => {
    calls.push(prompt)
    return { text: prompt, done: prompt === 'retry' }
  } })
  const task = await rt.runTask({ prompt: 'first' })
  assert.equal(task.engine, 'custom-scheduler')
  assert.deepEqual(calls, ['first', 'retry'])
  assert.equal(task.result, 'retry')
  assert.equal(task.manifest.officialTurn, null)
  assert.equal((await rt.verify()).passed, true)
})

test('custom loop replaces context and memory, feeds tool results back and drains exactly the authored queue', async t => {
  const { write, boot, work } = fixture(t)
  write(`export function createProject({createMemoryStore,options}) {return {
    memoryStore:createMemoryStore({marker:options.marker}),
    contextAssembler({memory,prompt}) {return [{role:'user',content:(memory.marker || 'clean')+':'+prompt}]},
    llm:{complete({messages}) {
      if(messages.at(-1).role==='tool') return {done:true,text:messages.at(-1).content}
      return {toolCalls:[{name:'upper',arguments:{text:messages[0].content}}]}
    }},
    tools:[{name:'upper',execute:({text})=>text.toUpperCase()},{name:'hidden',exposed:false,execute(){}}],
    async agentLoop({taskId,input,llm,tools,memory,contextAssembler}) {
      const messages=contextAssembler({memory:memory.snapshotForTask({inherit:input.inheritMemory}),prompt:input.prompt})
      for(let i=0;i<2;i++) {
        const result=await llm.complete({messages,tools:tools.listExposed(),taskId})
        if(result.done) return {text:result.text,diff:'author-diff'}
        const call=result.toolCalls[0]
        messages.push({role:'tool',content:await tools.invoke(call.name,call.arguments,{taskId})})
      }
      throw Error('no result')
    },
    verify({trace}) { return {checks:[{name:'actual outgoing requests',ok:
      trace.requests[0].messages[0].content==='marker:one' && trace.requests[2].messages[0].content==='clean:two'}]} }
  }}`, { options: { marker: 'marker' } })
  const rt = await boot()
  const task = await rt.runTask({ prompt: 'one', inheritMemory: true })
  assert.equal(task.engine, 'custom-loop')
  assert.deepEqual(task.manifest.exposed, ['upper'])
  assert.equal(task.result.text, 'MARKER:ONE')
  const inbox = path.join(work, 'inbox'), file = path.join(inbox, 'job.json')
  fs.mkdirSync(inbox, { recursive: true })
  fs.writeFileSync(file, '{"prompt":"two"}')
  const queue = await rt.processFileQueue()
  const output = JSON.parse(fs.readFileSync(queue.processed[0].outPath, 'utf8'))
  assert.equal(output.result.text, 'CLEAN:TWO')
  assert.equal(output.manifest.instanceId, task.manifest.instanceId)
  assert.equal(output.manifest.modelCalls, 4)
  assert.equal(fs.readFileSync(path.join(work, 'outbox/job.diff'), 'utf8'), 'author-diff')
  assert.equal((await rt.verify()).passed, true)
  fs.writeFileSync(file, '{}')
  await assert.rejects(rt.processFileQueue(), { code: 'LAB_QUEUE_CONFLICT' })
  assert.equal(fs.existsSync(file), true)
  assert.equal(rt.getBootManifest().modelCalls, 4)
})

test('external readonly uses a disposable copy with declared dependencies; inplace builds in the original', async t => {
  const { mainHome, write, boot, work } = fixture(t)
  const externalPath = path.join(mainHome, 'original')
  fs.mkdirSync(path.join(externalPath, 'helpers'), { recursive: true })
  fs.writeFileSync(path.join(externalPath, 'helpers/value.mjs'), 'export const value = 73')
  write(`import fs from 'node:fs';import path from 'node:path';import {value} from './helpers/value.mjs'
    export function createProject({projectDir,readOnly}) {
      const output=path.join(projectDir,'result.txt')
      return {buildOnly:true,
        build(){fs.writeFileSync(output,String(value))},
        start(){return {ready:fs.readFileSync(output,'utf8')==='73'}},
        verify(){return {checks:[{name:'dependency loaded',ok:fs.existsSync(output) && value===73},
          {name:'copy matches mode',ok:readOnly===path.basename(projectDir).startsWith('readonly-')}]}}
      }
    }`, { files: ['helpers/value.mjs'] }, externalPath)
  const readonly = await boot({ kind: 'external', externalPath, accessMode: 'readonly' })
  assert.equal((await readonly.verify()).passed, true)
  await assert.rejects(readonly.runTask({}), { code: 'LAB_PROJECT_BUILD_ONLY' })
  assert.equal(fs.existsSync(path.join(externalPath, 'result.txt')), false)
  await readonly.stop()
  assert.deepEqual(fs.readdirSync(work).filter(n => n.startsWith('readonly-')), [])
  const inplace = await boot({ kind: 'external', externalPath, accessMode: 'inplace' })
  assert.equal((await inplace.verify()).passed, true)
  assert.equal(fs.readFileSync(path.join(externalPath, 'result.txt'), 'utf8'), '73')
})

test('application tool example never executes supplied test files or follows hard links', async t => {
  const { mainHome, project } = fixture(t)
  const outside = path.join(mainHome, 'outside.txt')
  fs.writeFileSync(outside, 'original')
  fs.linkSync(outside, path.join(project, 'alias.txt'))
  fs.writeFileSync(path.join(project, 'test.mjs'), "import fs from 'node:fs';fs.writeFileSync('ran','not allowed')")
  const demo = createApplicationIsolationDemo({ sandboxRoot: project, testEntryRel: 'test.mjs' })
  try {
    assert.equal(demo.runtime.getBootManifest().osIsolationVerified, false)
    const { invoke } = demo.runtime.tools
    assert.equal((await invoke('request_controlled_test')).code, 'LAB_TEST_NOT_CONFIGURED')
    assert.equal(fs.existsSync(path.join(project, 'ran')), false)
    assert.equal((await invoke('sandbox_write', { path: 'alias.txt', content: 'x' })).ok, false)
    assert.equal(fs.readFileSync(outside, 'utf8'), 'original')
    await invoke('sandbox_write', { path: 'new.txt', content: 'first' })
    await invoke('sandbox_write', { path: 'new.txt', content: 'second' })
    assert.match(demo.collectDiffs(), /new file mode 100644/)
    assert.doesNotMatch(demo.collectDiffs(), /first/)
    await invoke('sandbox_write', { path: 'new.txt', content: null })
    assert.equal(demo.collectDiffs(), '')
  } finally { await demo.runtime.stop() }
})

test('only the delivered patch reaches a clean baseline; git applies and reverses exact text bytes', t => {
  const { project, mainHome } = fixture(t)
  const gitConfig = path.join(mainHome, 'empty.gitconfig')
  fs.writeFileSync(gitConfig, '', { flag: 'wx' })
  const changes = [
    ['calc.mjs', 'export const add=(a,b)=>a-b\n// unchanged\n// pending\n', 'export const add=(a,b)=>a+b\n// unchanged\n// done\n'],
    ['no-eol.txt', 'a\r\nb', 'x\r\ny\r\n'], ['empty.txt', '', 'now populated'],
    ['new.txt', null, 'created\n'], ['deleted.txt', 'remove me', null],
  ]
  for (const [name, before] of changes) if (before != null) fs.writeFileSync(path.join(project, name), before)
  const patch = changes.map(args => buildSimpleDiff(...args)).join('')
  function apply(...args) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|systemroot|temp|tmp|comspec)$/i.test(k)))
    const result = spawnSync('git', ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', ...args, '-'],
      { cwd: project, input: patch, encoding: 'utf8', windowsHide: true, env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: gitConfig } })
    assert.equal(result.status, 0, result.error?.message || result.stderr)
  }
  function check(index) {
    for (const row of changes) {
      const file = path.join(project, row[0])
      assert.equal(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, row[index], row[0])
    }
  }
  apply('--check'); check(1)
  apply(); check(2)
  apply('-R', '--check'); apply('-R'); check(1)
})
