import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getBytes, getJson, npmInfo, npmVersions, searchMarket } from '../lib/online-net.js'

const npm = 'https://registry.npmjs.org', mirror = 'https://registry.npmmirror.com'
const sha = '1'.repeat(40)
const integrity = 'sha512-' + Buffer.alloc(64, 3).toString('base64')
const json = x => new Response(JSON.stringify(x))
const metadata = (name, registry = npm, version = '1.0.0') => ({
  name, version, dist: { integrity, tarball: `${registry}/${name}/-/${name.split('/').at(-1)}-${version}.tgz` },
})

test('only supported endpoints, without ambient state, redirects, credentials or unusual ports', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async () => new Response('ok'))
  for (const url of [
    'http://registry.npmjs.org/pkg', `${npm}:8443/pkg`, 'https://a:b@registry.npmjs.org/pkg', 'https://@registry.npmjs.org/pkg',
    `${npm}.example.org/pkg`, 'https://127.0.0.1/pkg', `${npm}/pkg?token=private`, `${npm}/pkg#private`, `${npm}/pkg/%2e%2e/x`,
    `${npm}/@foo%2fbar%2f..%2fsecret`, `${npm}/-/whoami`, `${npm}/pkg/-/other-1.0.0.tgz`, 'https://api.github.com/user',
    'https://api.github.com/repos/foo/bar/commits/main?token=x', 'https://registry.modelcontextprotocol.io/v0.1/servers?secret=1',
    'https://cdn.jsdelivr.net/npm/other-package/index.json', 'https://raw.githubusercontent.com/org/repo/main/abc',
  ]) await assert.rejects(getBytes(url), /Unsupported public HTTPS source/)
  assert.equal(calls.mock.callCount(), 0)
  for (const url of [
    `${npm}/pkg/latest`, `${mirror}/@foo%2fbar`, `${npm}/@foo/bar/-/bar-1.0.0-rc.1.tgz`,
    'https://api.github.com/repos/org/repo/commits/feature%2Fname', `https://api.github.com/repos/org/repo/git/trees/${sha}?recursive=1`,
    `https://raw.githubusercontent.com/org/repo/${sha}/a%20b/%E4%B8%AD%23.txt`, `https://codeload.github.com/org/repo/zip/${sha}`,
  ]) assert.deepEqual(await getBytes(url), Buffer.from('ok'))
  for (const { arguments: [, opts] } of calls.mock.calls) {
    assert.equal(opts.method, 'GET')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.redirect, 'manual')
    assert.equal(opts.referrerPolicy, 'no-referrer')
    assert.deepEqual(Object.keys(opts.headers), ['accept'])
  }
})

test('rejects HTTP errors, oversize header and stream, bad JSON, UTF-8 and cancellation without disclosing source errors', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async url => {
    switch (url.split('/').pop()) {
      case 'redirect': return new Response('private', { status: 302, headers: { location: 'https://example.org' } })
      case 'header': return new Response('a', { headers: { 'Content-Length': '42' } })
      case 'large': return new Response(new ReadableStream({ start(c) { c.enqueue(Buffer.from('12')); c.enqueue(Buffer.from('34')); c.close() } }))
      case 'missing': return new Response('private', { status: 404 })
      case 'json': return new Response('private')
      case 'encoding': return new Response(Uint8Array.of(34, 255, 34))
      default: throw Error('private')
    }
  })
  await assert.rejects(getJson(`${npm}/test`, { signal: AbortSignal.abort('private') }), /cancelled/)
  await assert.rejects(getBytes(`${npm}/oversize`, { maxBytes: 65 * 1024 * 1024 }), /size limit/)
  assert.equal(calls.mock.callCount(), 0)
  for (const [key, expected] of Object.entries({ redirect: /redirect/, header: /size limit/, large: /size limit/, missing: /not found/, json: /Invalid/, encoding: /Invalid/, other: /reach/ })) {
    await assert.rejects(getJson(`${npm}/${key}`, { maxBytes: key === 'large' || key === 'header' ? 3 : 64 }), err => {
      assert.doesNotMatch(err.message, /private/)
      assert.match(err.message, /\p{Script=Han}.+ \/ /u)
      assert.match(err.message, expected)
      if (key === 'missing') assert.equal(err.status, 404)
      return true
    })
  }
  assert.equal(calls.mock.callCount(), 7)
})

test('network concurrency is capped, queued cancellation leaves no dangling slot', async t => {
  let count = 0, peak = 0, release
  const gate = new Promise(r => { release = r })
  const calls = t.mock.method(globalThis, 'fetch', async () => {
    peak = Math.max(peak, ++count)
    await gate
    count--
    return new Response('ok')
  })
  const pending = Array.from({ length: 16 }, (_, i) => getBytes(`${npm}/pkg-${i}`))
  const abort = new AbortController()
  const last = getBytes(`${npm}/last`, { signal: abort.signal })
  abort.abort('private')
  await assert.rejects(last, /cancelled/)
  release()
  await Promise.all(pending)
  assert.equal(calls.mock.callCount(), 16)
  assert.equal(peak, 8)
})

test('timeouts abort fetch; 429 backoff is per origin; compressed blobs use decoded length', async t => {
  const timer = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => timer(fn, ms === 30000 ? 5 : ms))
  const calls = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === `${npm}/slow`) return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(Error('private'))))
    if (url.startsWith('https://codeload.github.com/')) return new Response('', { status: 429, headers: { 'retry-after': '10' } })
    return new Response('a', { headers: { 'content-length': '21', 'content-encoding': 'gzip' } })
  })
  await assert.rejects(getBytes(`${npm}/slow`), { status: 408, message: /timed out/ })
  for (let n = 0; n < 2; n++) await assert.rejects(getBytes(`https://codeload.github.com/org/repo/zip/${sha}`), { status: 429 })
  assert.deepEqual(await getBytes(`https://raw.githubusercontent.com/org/repo/${sha}/tiny`, { maxBytes: 1 }), Buffer.from('a'))
  assert.equal(calls.mock.callCount(), 3)
})

test('JSON cache isolates mutations, enforces smaller limits, expires and excludes git refs', async t => {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const calls = t.mock.method(globalThis, 'fetch', async () => json({ value: 3 }))
  const url = `${npm}/cache-test`
  const result = await getJson(url)
  result.value = 4
  assert.deepEqual(await getJson(url), { value: 3 })
  await assert.rejects(getJson(url, { maxBytes: 4 }), /size limit/)
  await assert.rejects(getJson(url, { signal: AbortSignal.abort() }), /cancelled/)
  assert.equal(calls.mock.callCount(), 1)
  clock += 31000
  await getJson(url)
  for (let i = 0; i < 2; i++) await getJson('https://api.github.com/repos/foo/bar/commits/HEAD')
  assert.equal(calls.mock.callCount(), 4)
})

test('npm binds the requested name, version, digest and same-registry tarball; no raw scripts or extra fields', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === `${npm}/@org%2ftool`) {
      assert.match(opts.headers.accept, /install-v1/)
      return json({ name: '@org/tool', versions: { '1.10.0': {}, '2.0.0-rc.1': {}, '1.9.0': {}, '1.10.0-rc.01': {}, latest: {} } })
    }
    assert.equal(url, `${npm}/@org%2ftool/1.0.0`)
    return json({ ...metadata('@org/tool'), bin: './bin.js', description: 'A\u202eB', scripts: { install: 'private' },
      dependencies: { a: '*', b: '*' }, optionalDependencies: { b: '*', c: '*' }, engines: { node: '>=20', secret: 'private' },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', extra: 'private' }, hidden: 'private' } })
  })
  for (const name of ['foo/bar', 'other@1.0.0', 'file:pkg', '@a/../b', 'https://other.org/pkg', '-bad/evil']) await assert.rejects(npmInfo(name), /npm package name/)
  for (const v of ['next', '*', '^1.0.0', 'v1.0.0', '../pkg']) await assert.rejects(npmInfo('pkg', v), /exact npm version/)
  assert.equal(calls.mock.callCount(), 0)
  const info = await npmInfo(`${npm}/@org%2ftool`, '1.0.0')
  assert.equal(info.source, '@org/tool')
  assert.equal(info.dependencies, 3)
  assert.deepEqual(info.bins, ['tool'])
  assert.equal(info.description, 'A B')
  assert.equal(info.dsh.bundle.patch, './cordis.patch.yml')
  assert.doesNotMatch(JSON.stringify(info), /private/)
  assert.deepEqual(await npmVersions(`${npm}/@org/tool`), ['2.0.0-rc.1', '1.10.0', '1.9.0'])
})

test('only transient failures permit npm mirror fallback; reject substitution and missing digests', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async url => {
    const name = url.split('/').at(-2)
    const data = metadata(name)
    if (name === 'mirror') return url.startsWith(npm) ? new Response('', { status: 503 }) : json(metadata(name, mirror))
    if (name === 'identity') data.name = 'other'
    if (name === 'version') data.version = '2.0.0'
    if (name === 'digest') data.dist.integrity = 'sha1-abc'
    if (name === 'substitute') data.dist.tarball = metadata(name, mirror).dist.tarball
    if (name === 'bin') data.bin = { '../bin': 'private' }
    return json(data)
  })
  assert.equal((await npmInfo('mirror')).registry, mirror)
  for (const name of ['identity', 'version', 'digest', 'substitute', 'bin']) await assert.rejects(npmInfo(name, '1.0.0'), /npm/)
  assert.equal(calls.mock.callCount(), 7)
})

test('format-1 catalog filters locally across languages and preserves exact npm releases for preview', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async () => json({ format: 1, plugins: [
    { name: 'bad', versions: [{ version: '1.0.0', source: { type: 'git' } }] },
    ...Array.from({ length: 21 }, (_, i) => ({ name: `example-${i}`, title: `Sample ${i}`, description: { zh: '工具', en: 'Tool' }, versions: [{ version: '1.2.3', source: { type: 'npm' } }] })),
  ] }))
  const args = { kind: 'plugin', query: '工具', lang: 'en', token: 'private', source: 'private' }
  const first = await searchMarket(args), second = await searchMarket({ ...args, page: 2 })
  assert.equal(first.items.length, 20)
  assert.equal(first.more, true)
  assert.deepEqual(second, { items: [{ title: 'Sample 20', source: 'example-20', version: '1.2.3', description: 'Tool' }], more: false })
  assert.equal((await searchMarket({ kind: 'plugin' })).items[0].source, 'example-0')
  assert.equal(calls.mock.callCount(), 1)
  assert.equal(calls.mock.calls[0].arguments[0], 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json')
})

test('MCP cursor pagination separates npm and remote; strips unsafe variants and never contacts servers', async t => {
  const pkg = { registryType: 'npm', identifier: '@org/sample', version: '1.0.0', transport: { type: 'stdio' }, environmentVariables: [{ isRequired: true, name: 'private' }] }
  const remote = { type: 'streamable-http', url: 'https://mcp.example.org/mcp' }
  const calls = t.mock.method(globalThis, 'fetch', async raw => {
    const url = new URL(raw)
    assert.equal(url.origin, 'https://registry.modelcontextprotocol.io')
    assert.equal(url.searchParams.get('search'), 'io.org/sample')
    assert.doesNotMatch(raw, /private/)
    if (url.searchParams.get('cursor') === 'first:1.0.0') return json({ servers: [] })
    return json({ metadata: { nextCursor: 'first:1.0.0' }, servers: [{ server: {
      name: 'io.org/sample', description: 'Sample', packages: [pkg, { ...pkg, identifier: 'bad', registryBaseUrl: 'https://other.org' }],
      remotes: [remote, { ...remote, type: 'sse' }, ...['https://a:b@example.org/', 'http://example.org', 'https://example.org/?token=private', 'https://127.0.0.1/'].map(url => ({ ...remote, url }))],
    } }] })
  })
  const args = { kind: 'mcp', query: 'io.org/sample', name: 'private', token: 'private' }
  const first = await searchMarket(args)
  assert.deepEqual(first.items.map(i => [i.source, i.transport, i.requiresConfig]), [['@org/sample', 'stdio', true], [remote.url, remote.type, false]])
  assert.notEqual(first.items[0].name, first.items[1].name)
  assert.doesNotMatch(JSON.stringify(first), /private/)
  assert.equal(first.more, true)
  assert.deepEqual(await searchMarket({ ...args, page: 2 }), { items: [], more: false })
  assert.equal(calls.mock.callCount(), 2)
  await assert.rejects(searchMarket({ kind: 'mcp', page: 0 }), /page/)
  await assert.rejects(searchMarket({ kind: 'skill' }), /market kind/)
})
