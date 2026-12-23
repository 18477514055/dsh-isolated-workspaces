import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveSpaceHome } from '../lib/paths.js'
import { listSpaceSnapshots, rollbackSpaceSnapshot } from '../lib/generator.js'
import { compareOfficialSettings, syncOfficialSettings } from '../lib/official-settings.js'

const parallel = 'agent-loop.maxParallelToolCalls'
const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) }
function fixture(t, isolationMode = 'normal') {
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hall-official-'))
  t.after(() => safeRemoveDir(mainHome))
  const space = { id: 'ws-test', isolationMode }
  const home = resolveSpaceHome(mainHome, space.id)
  const main = path.join(mainHome, 'profiles/desktop/cordis.patch.yml')
  const local = path.join(home, 'profiles/web/cordis.patch.yml')
  const read = () => fs.readFileSync(local, 'utf8')
  const items = () => compareOfficialSettings({ mainHome, space }).items
  const get = id => items().find(i => i.id === id)
  const sync = ids => syncOfficialSettings({ mainHome, space, ids })
  const snapshots = () => listSpaceSnapshots(mainHome, space.id)
  return { mainHome, space, home, main, local, read, items, get, sync, snapshots }
}

for (const mode of ['normal', 'isolated']) test(`${mode}: compare is read-only; one explicit transaction, idempotence and exact rollback`, t => {
  const f = fixture(t, mode)
  const src = `- id: subagent
  config: { maxDepth: 0, maxActiveSubagents: 12, secret: PRIVATE }
- id: subagent-model-selection-settings
  config: { enabled: true, allowedModels: [{provider: PRIVATE, model: PRIVATE}] }
- id: agent-loop
  config: { maxParallelToolCalls: 50, prompt: PRIVATE }
- id: web
  config: { searchProvider: deepseek-search-api, fetchProvider: codex-subscription-fetch-chain, token: PRIVATE }
- id: web-deepseek-api
  config: { baseURL: PRIVATE }
- id: pwsh-sandbox
  config: { timeoutMs: 130000, maxOutputBytes: 65536, shell: PRIVATE }
- id: bash-sandbox
  config: { maxOutputBytes: 66000 }
- id: ui-cua
  config: { enabled: true, grants: PRIVATE }
- id: approval
  config: { policy: never }
`
  const managed = `# <<< dsh-workspaces:managed:start >>>
- id: subagent-model-selection-settings
  config: { enabled: false, allowedModels: [] }
- id: approval
  config: { policy: ask }
# <<< dsh-workspaces:managed:end >>>`
  const dst = `${managed}
- id: ui-cua
  config: { enabled: false }
- id: subagent
  config: { maxDepth: 2, maxActiveSubagents: 3, custom: !!js "17" }
- id: pwsh-sandbox
  config: { shell: LOCAL }
`
  put(f.main, src); put(f.local, dst)
  const rows = f.items()
  assert.equal(rows.length, 11)
  assert.equal(f.get(parallel).main, 50); assert.equal(f.get(parallel).local, 10)
  assert.equal(f.get(parallel).status, 'different')
  assert.equal(f.get('bash-sandbox.timeoutMs').local, 60000)
  assert.equal(f.get('ui-cua.enabled').status, 'managed')
  assert.equal(f.get('subagent-model-selection-settings').canSync, false)
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|LOCAL/)
  assert.equal(f.read(), dst); assert.equal(f.snapshots().length, 0)
  const ids = rows.map(r => r.id).filter(id => id !== 'subagent.maxActiveSubagents')
  const saved = f.sync([...ids, parallel])
  assert.equal(saved.count, 7); assert.equal(f.snapshots().length, 1)
  assert.doesNotMatch(JSON.stringify(saved) + f.read(), /PRIVATE|never/)
  assert.ok(f.read().includes(managed)); assert.match(f.read(), /!!js/)
  assert.equal(fs.readFileSync(f.main, 'utf8'), src)
  const cfg = id => parse(f.read(), { logLevel: 'silent' }).findLast(r => r.id === id).config
  assert.equal(cfg('subagent').maxDepth, 0); assert.equal(cfg('subagent').maxActiveSubagents, 3)
  assert.equal(cfg('ui-cua').enabled, false); assert.equal(cfg('pwsh-sandbox').shell, 'LOCAL')
  assert.equal(cfg('web').fetchProvider, 'codex-subscription-fetch-chain')
  assert.equal(f.get(parallel).status, 'same'); assert.equal(f.sync(ids).count, 0)
  assert.equal(f.snapshots().length, 1)
  assert.ok(rollbackSpaceSnapshot(f.mainHome, f.space.id, saved.snapshotId).ok)
  assert.equal(f.read(), dst)
})

test('no reset, tag execution, unsupported identity or arbitrary providers; explicit ids only', t => {
  const f = fixture(t)
  put(f.main, `- id: agent-loop
  config: { maxParallelToolCalls: !!js "50" }
- id: subagent
  config: { maxDepth: -1, maxActiveSubagents: 1.5 }
- id: web
  config: { searchProvider: PRIVATE, fetchProvider: 'https://PRIVATE' }
- id: pwsh-sandbox
  name: PRIVATE
  config: { timeoutMs: 9999 }
`)
  const dst = '- id: bash-sandbox\n  config: { timeoutMs: 98765 }\n'
  put(f.local, dst)
  assert.doesNotMatch(JSON.stringify(f.items()), /PRIVATE/)
  for (const id of [parallel, 'web.searchProvider', 'subagent.maxDepth', 'subagent.maxActiveSubagents']) assert.equal(f.get(id).status, 'unknown')
  for (const ids of [undefined, [], [parallel, 'approval.policy'], ['__proto__'], 'all']) assert.throws(() => f.sync(ids))
  assert.equal(f.sync(f.items().map(i => i.id)).count, 0)
  assert.equal(f.read(), dst); assert.equal(f.snapshots().length, 0)
})

test('home precedence and selected siblings: no accidental reset or hidden override', t => {
  const f = fixture(t)
  put(f.main, '- id: agent-loop\n  config: { maxParallelToolCalls: 13 }\n')
  put(path.join(f.mainHome, 'cordis.patch.yml'), '- id: agent-loop\n  config: { maxParallelToolCalls: 21 }\n- id: web\n  config: { searchProvider: deepseek-official }\n')
  put(path.join(f.home, 'cordis.patch.yml'), '- id: agent-loop\n  config: { maxParallelToolCalls: 42 }\n')
  put(f.local, '[]\n')
  assert.equal(f.get(parallel).main, 21); assert.equal(f.get(parallel).local, 42)
  assert.equal(f.get(parallel).canSync, false)
  assert.deepEqual(f.sync([parallel, 'web.searchProvider']).ids, ['web.searchProvider'])
  assert.equal(parse(f.read())[0].config.fetchProvider, 'http')
})

test('invalid YAML and redirected paths fail closed, comparison creates no files', t => {
  const f = fixture(t)
  put(f.main, '- id: agent-loop\n  config: { maxParallelToolCalls: 50 }\n')
  f.items(); assert.equal(fs.existsSync(f.home), false)
  put(f.local, '[PRIVATE')
  assert.ok(f.items().every(r => r.status === 'unknown'))
  assert.throws(() => f.sync([parallel]), err => !String(err).includes('PRIVATE'))
  assert.equal(f.read(), '[PRIVATE')
  fs.unlinkSync(f.local); fs.linkSync(f.main, f.local)
  assert.throws(() => f.sync([parallel])); assert.equal(f.snapshots().length, 0)
})

test('only the last active config changes, stale preview cannot overwrite a concurrent edit', t => {
  const f = fixture(t)
  const ids = ['subagent.maxDepth', 'subagent.maxActiveSubagents']
  put(f.main, '- id: subagent\n  config: { maxDepth: 3, maxActiveSubagents: 14 }\n')
  const before = '- id: subagent\r\n  config: { stale: 1, maxActiveSubagents: 88 }\r\n- id: subagent\r\n  config:\r\n    maxDepth: 2 # existing\r\n    extra: !!js "2+3"\r\n'
  put(f.local, before)
  const expectedItems = f.items()
  assert.equal(f.get(ids[1]).local, 8)
  const latest = before.replace('maxDepth: 2', 'maxDepth: 7')
  put(f.local, latest)
  assert.throws(() => syncOfficialSettings({ ...f, ids, expectedItems }), /Refresh/)
  assert.equal(f.snapshots().length, 0); assert.equal(f.read(), latest)
  assert.equal(syncOfficialSettings({ ...f, ids, expectedItems: f.items() }).count, 2)
  assert.equal(f.read(), before.replace('maxDepth: 2', 'maxActiveSubagents: 14\r\n    maxDepth: 3'))
})

test('local managed section, disabled entries, aliases and explicit local expressions stay immutable', t => {
  const f = fixture(t)
  put(f.main, '- id: agent-loop\n  config: { maxParallelToolCalls: 50 }\n')
  for (const text of [
    '# <<< dsh-workspaces:managed:start >>>\n- id: agent-loop\n  config: { maxParallelToolCalls: 1 }\n# <<< dsh-workspaces:managed:end >>>\n',
    '- id: agent-loop\n  disabled: true\n',
    '- id: agent-loop\n  config: &a { maxParallelToolCalls: 1 }\n- id: other\n  config: *a\n',
    '- id: agent-loop\n  config: { maxParallelToolCalls: !!js "2*5" }\n',
  ]) {
    put(f.local, text)
    assert.equal(f.get(parallel).canSync, false); assert.equal(f.sync([parallel]).count, 0)
    assert.equal(f.read(), text); assert.equal(f.snapshots().length, 0)
  }
})
