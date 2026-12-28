import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyFailure, pickFailureSummary } from '../lib/hall/failure-kind.js'
import { buildFailureDetail } from '../lib/hall/desktop.js'

const REA = 'Error: REA missing (old probe output)'
const OOM = 'FATAL ERROR: CALL_AND_RETRY_LAST Allocation failed - JavaScript heap out of memory'

test('classifyFailure: OOM wins over an old REA error and over generic fatal errors', () => {
  assert.equal(classifyFailure(REA), 'other')
  assert.equal(classifyFailure(`${REA}\nFATAL ERROR: v8::internal::Runtime_Abort`), 'fatal')
  assert.equal(classifyFailure(`${REA}\nFATAL ERROR: v8::internal::Runtime_Abort\n${OOM}`), 'oom')
  assert.equal(classifyFailure('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'), 'oom')
  assert.equal(classifyFailure('FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - process out of memory'), 'oom')
  assert.equal(classifyFailure('FATAL ERROR: CALL_AND_RETRY_LAST Allocation failed - process out of memory'), 'oom')
  assert.equal(classifyFailure('\u001b[31m' + OOM + '\u001b[0m'), 'oom')
  assert.equal(classifyFailure('Error: ENOMEM: not enough memory'), 'other', 'generic errno alone is not a JavaScript heap diagnosis')
  assert.equal(classifyFailure(null), 'other')
})

test('summary prioritizes the real fatal line but preserves the first line for normal errors', () => {
  assert.equal(pickFailureSummary(`${REA}\n${OOM}`), OOM)
  assert.equal(pickFailureSummary(`空间 host 提前退出；stderr: ${REA} | ${OOM} | trailing unrelated line`), OOM)
  assert.equal(pickFailureSummary(`${REA} | FATAL ERROR: v8::internal::Runtime_Abort | trailing`), 'FATAL ERROR: v8::internal::Runtime_Abort')
  assert.equal(pickFailureSummary(`${REA}\nFATAL ERROR: v8::internal::Runtime_Abort`), 'FATAL ERROR: v8::internal::Runtime_Abort')
  assert.equal(pickFailureSummary('Error: ordinary first line  \r\nstack line'), 'Error: ordinary first line')
  assert.equal(pickFailureSummary('Error: only first line\nsecond line'), 'Error: only first line')
  const longLine = 'boot prefix '.repeat(80) + OOM
  const summary = pickFailureSummary(`Error: wrapper\n${longLine}`)
  assert.ok(summary.length <= 320)
  assert.match(summary, /heap out of memory/)
})

test('buildFailureDetail keeps ordinary errors compatible and chooses fatal over old stderr lines', () => {
  assert.equal(buildFailureDetail('host', 'MAIN_HOST', null), null)
  const normal = buildFailureDetail('startup', '', 'ordinary first line\nsecond line')
  assert.equal(normal.stage, 'startup')
  assert.equal(normal.code, 'MAIN_START')
  assert.equal(normal.summary, 'ordinary first line')
  assert.equal(normal.detail, 'ordinary first line\nsecond line')
  assert.match(normal.at, /^\d{4}-\d{2}-\d{2}T/)
  assert.ok(!('kind' in normal), 'persisted failure record shape remains unchanged')

  const mixed = buildFailureDetail('host', 'MAIN_HOST', { message: `${REA}\n${OOM}`, stack: 'STACK_ONLY must not duplicate a diagnostic' })
  assert.equal(mixed.summary, OOM)
  assert.match(mixed.detail, /REA missing/)
  assert.ok(mixed.detail.includes(OOM))

  const inline = buildFailureDetail('host', 'MAIN_HOST', { message: `${REA} | ${OOM} | token=INLINE_SECRET` })
  assert.equal(inline.summary, OOM)
  assert.match(inline.detail, /token=…/, 'detail keeps the masked field as context')
  assert.doesNotMatch(JSON.stringify(inline), /INLINE_SECRET/, 'but never the credential value')

  const diagnostic = buildFailureDetail('startup', 'MAIN_START', { message: 'spawn failed', diagnostic: `wrapper\n${OOM}\nlast diagnostic line`, stack: 'STACK_ONLY' })
  assert.equal(diagnostic.summary, OOM)
  assert.match(diagnostic.detail, /spawn failed/)
  assert.match(diagnostic.detail, /last diagnostic line/)
  assert.doesNotMatch(diagnostic.detail, /STACK_ONLY/, 'diagnostic still takes precedence over stack, as before')
})

test('buildFailureDetail redacts credentials in both summary and detail across message, diagnostic and stack', () => {
  const fakeSecrets = [
    'OOM_URL_SECRET', 'OOM_QUERY_SECRET', 'OOM_BEARER_SECRET', 'OOM_COOKIE_SECRET',
    'OOM_API_SECRET_1234567890', 'OOM_JSON_SECRET', 'OOM_CLI_SECRET', 'OOM_DIAG_SECRET',
  ]
  const transcript = [
    REA,
    'registry https://alice:OOM_URL_SECRET@registry.invalid/pkg',
    'request https://api.invalid/v1?ticket=OOM_QUERY_SECRET&page=2',
    'Authorization: Bearer OOM_BEARER_SECRET',
    'Cookie: session=OOM_COOKIE_SECRET; theme=dark',
    'OPENAI_API_KEY=sk-proj-OOM_API_SECRET_1234567890',
    'stderr: {"password":"OOM_JSON_SECRET","note":"keep this context"}',
    OOM,
  ].join('\n')
  const failure = buildFailureDetail('host', 'MAIN_HOST', {
    message: transcript,
    diagnostic: 'debug --token OOM_CLI_SECRET\nendpoint https://svc.invalid/?access_token=OOM_DIAG_SECRET&ok=1',
  })
  assert.equal(failure.summary, OOM)
  assert.match(failure.detail, /keep this context/)
  assert.match(failure.detail, /endpoint https:\/\/svc\.invalid\/\?access_token=…&ok=1/)
  const visible = JSON.stringify(failure)
  for (const secret of fakeSecrets) assert.equal(visible.includes(secret), false, `leaked ${secret}`)

  const stackFailure = buildFailureDetail('host', 'MAIN_HOST', { message: 'spawn failed', stack: 'Error: spawn failed\nBearer OOM_STACK_SECRET\nSTACK_ONLY' })
  assert.equal(stackFailure.summary, 'spawn failed')
  assert.ok(stackFailure.detail.endsWith('STACK_ONLY'))
  assert.equal(JSON.stringify(stackFailure).includes('OOM_STACK_SECRET'), false)

  const legacy = buildFailureDetail('startup', 'MAIN_START', Error('raw network transcript ?token=NEVER_SHOW'))
  assert.doesNotMatch(JSON.stringify(legacy), /NEVER_SHOW/)
  assert.equal(legacy.summary, 'raw network transcript ?***')
  assert.equal(buildFailureDetail('startup', 'MAIN_START', Error('ticket=NEVER_SHOW')).summary, 'ticket=…')
})

test('detail stays bounded, keeps its real tail, and pins a fatal line outside both windows', () => {
  const prefix = Array.from({ length: 400 }, (_, i) => `[boot] unrelated diagnostic ${i}`).join('\n')
  const suffix = Array.from({ length: 600 }, (_, i) => `    at native frame ${i} ${'x'.repeat(20)}`).join('\n') + '\nfinal tail sentinel'
  const huge = buildFailureDetail('host', 'MAIN_HOST', { message: `old REA missing\n${prefix}\n${OOM}\n${suffix}` })
  assert.equal(huge.summary, OOM)
  assert.ok(huge.detail.length <= 8000)
  assert.ok(huge.detail.length > 7000, 'uses bounded space for useful context')
  assert.ok(huge.detail.startsWith('old REA missing\n[boot] unrelated diagnostic 0'))
  assert.ok(huge.detail.includes(OOM), 'fatal line survives even when native frames exceed the tail budget')
  assert.ok(huge.detail.endsWith('final tail sentinel'))

  const ordinary = buildFailureDetail('startup', 'MAIN_START', `Error: first ordinary line\n${'noise '.repeat(3000)}\nLAST NORMAL LINE`)
  assert.equal(ordinary.summary, 'Error: first ordinary line')
  assert.ok(ordinary.detail.length <= 8000)
  assert.ok(ordinary.detail.startsWith('Error: first ordinary line'))
  assert.ok(ordinary.detail.endsWith('LAST NORMAL LINE'))

  const longFatalLine = `FATAL ERROR: ${'detailed native prefix '.repeat(40)}JavaScript heap out of memory ${'tail detail '.repeat(40)}`
  const longSummary = buildFailureDetail('host', 'MAIN_HOST', { message: `REA missing\n${longFatalLine}` })
  assert.ok(longSummary.summary.length <= 320)
  assert.match(longSummary.summary, /^…?FATAL ERROR:/)
  assert.match(longSummary.summary, /heap out of memory/)
  assert.ok(longSummary.detail.length <= 8000)
})
