/** Local lab policy. An application identity is not an OS isolation boundary. */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { spawn, spawnSync } from 'node:child_process'

const LAB_ID = /^lab-[a-f0-9]{16}$/
const APP_ID = /^app_[a-f0-9]{24}$/
const MAX_BYTES = 1024 * 1024
const now = () => new Date().toISOString()
const nonce = () => crypto.randomBytes(12).toString('hex')
const clean = (value, limit = 160) => String(value ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').trim().slice(0, limit)
function check(ok, code = 'LAB_AUTH_CORRUPT') {
  if (!ok) throw Object.assign(Error(code), { code })
}
function root(home) {
  check(typeof home === 'string' && path.isAbsolute(home), 'LAB_PATH')
  return path.resolve(home, 'plugin-data', 'dsh-isolated-workspaces')
}
export const authStorePath = home => path.join(root(home), 'lab-auth.json')
export const labSettingsPath = home => path.join(root(home), 'lab-settings.json')

// Walk before creating: recursive mkdir would follow an existing junction in the middle.
function directories(dir, create = false) {
  let cursor = path.parse(dir).root
  for (const part of dir.slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part)
    let st = fs.lstatSync(cursor, { throwIfNoEntry: false })
    if (!st && !create) return false
    if (!st) {
      try { fs.mkdirSync(cursor, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
      st = fs.lstatSync(cursor)
    }
    check(st.isDirectory() && !st.isSymbolicLink(), 'LAB_AUTH_PATH')
  }
  return true
}
function read(file) {
  if (!directories(path.dirname(file))) return null
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return null
  check(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size <= MAX_BYTES)
  if (process.platform !== 'win32') check(st.uid === process.getuid() && !(st.mode & 0o077), 'LAB_AUTH_PATH')
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const actual = fs.fstatSync(fd)
    check(actual.dev === st.dev && actual.ino === st.ino && actual.isFile() && actual.nlink === 1 && actual.size <= MAX_BYTES)
    let doc
    try { doc = JSON.parse(fs.readFileSync(fd, 'utf8')) } catch { check(false) }
    check(doc && typeof doc === 'object' && !Array.isArray(doc))
    return doc
  } finally { fs.closeSync(fd) }
}
function write(file, data) {
  const text = JSON.stringify(data) + '\n'
  check(Buffer.byteLength(text) <= MAX_BYTES, 'LAB_AUTH_FULL')
  const tmp = `${file}.${nonce()}.tmp`
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, file)
  } finally { try { fs.unlinkSync(tmp) } catch {} }
}

// Publish an already non-empty directory atomically. Only the exact owner marker
// we observed may be removed. A delayed reaper cannot unlink a successor's marker.
function withLock(file, update) {
  directories(path.dirname(file), true)
  const lock = `${file}.lock`
  const key = `${process.pid}-${nonce()}`
  const stage = `${lock}.${key}`
  const until = Date.now() + 2000
  const wait = new Int32Array(new SharedArrayBuffer(4))
  fs.mkdirSync(stage, { mode: 0o700 })
  let held = false
  try {
    fs.writeFileSync(path.join(stage, key), '', { flag: 'wx', mode: 0o600 })
    while (!held) {
      try { fs.renameSync(stage, lock); held = true; break } catch (e) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e
      }
      check(Date.now() < until, 'LAB_AUTH_BUSY')
      try {
        const st = fs.lstatSync(lock)
        check(st.isDirectory() && !st.isSymbolicLink(), 'LAB_AUTH_PATH')
        const owners = fs.readdirSync(lock)
        if (!owners.length) fs.rmdirSync(lock)
        else {
          const match = /^(\d{1,10})-[a-f0-9]{24}$/.exec(owners[0])
          check(owners.length === 1 && match && Number(match[1]) > 0, 'LAB_AUTH_BUSY')
          try { process.kill(Number(match[1]), 0) } catch (e) {
            if (e.code === 'ESRCH') {
              fs.unlinkSync(path.join(lock, owners[0]))
              fs.rmdirSync(lock)
            }
          }
        }
      } catch (e) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e }
      Atomics.wait(wait, 0, 0, 12)
    }
    return update()
  } finally {
    const dir = held ? lock : stage
    try { fs.unlinkSync(path.join(dir, key)) } catch {}
    try { fs.rmdirSync(dir) } catch {}
  }
}

export function getGlobalLabSettings(mainHome) {
  const doc = read(labSettingsPath(mainHome))
  if (doc) check(doc.schema === 1 && typeof doc.allowLabModifyMain === 'boolean')
  return {
    schema: 1, allowLabModifyMain: doc?.allowLabModifyMain === true,
    updatedAt: typeof doc?.updatedAt === 'string' ? doc.updatedAt : null,
    isolationNote: '该开关属于实验室管理器策略边界，并非操作系统级虚拟机强隔离。 / Manager policy guard, not an OS VM boundary.',
  }
}
export function setGlobalLabSettings(mainHome, patch = {}, { human = false } = {}) {
  check(human === true, 'LAB_HUMAN_ONLY')
  check(typeof patch?.allowLabModifyMain === 'boolean', 'LAB_INVALID')
  const file = labSettingsPath(mainHome)
  return withLock(file, () => {
    getGlobalLabSettings(mainHome)
    write(file, { schema: 1, allowLabModifyMain: patch.allowLabModifyMain, updatedAt: now() })
    return getGlobalLabSettings(mainHome)
  })
}

const shells = /^(?:cmd|powershell|pwsh|node|nodejs|conhost|windowsterminal|openconsole|bash|sh|zsh|fish|git-bash|mintty|wsl|python[\d.]*|py|ruby|perl|cscript|wscript|javaw?|deno|bun|dotnet|electron|npm|npx|yarn|pnpm|nu|busybox|dash|git|ssh|sshd|wt|wezterm(?:-gui)?|alacritty|conemu(?:64)?|msys2)(?:\.exe)?$/i
const boundary = /^(?:explorer|services|svchost|wininit|winlogon|userinit|taskhostw|taskeng|sihost|dllhost|wmiprvse|rundll32|smss|csrss|lsass|system)(?:\.exe)?$/i
const unknown = () => ({ verified: false, appId: null, displayName: '未核验来源 / Unverified caller', basis: 'unverified', chain: [] })
function applicationKey(publisher, product, executable) {
  const key = JSON.stringify([publisher, product, executable.toLowerCase()])
  return 'app_' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 24)
}
function verified(id) {
  return id?.verified === true && APP_ID.test(id.appId) && id.basis === 'authenticode-product' &&
    typeof id.executableName === 'string' && Boolean(id.publisher && id.displayName && id.executableName) &&
    id.appId === applicationKey(id.publisher, id.displayName, id.executableName)
}

/** The OS probe supplies contiguous ancestry and signatures. VersionInfo alone proves nothing. */
export function identifyFromChain(chain = []) {
  if (!Array.isArray(chain) || !chain[0]) return unknown()
  const seen = new Set([chain[0].pid])
  for (let i = 1; i < Math.min(16, chain.length); i++) {
    const item = chain[i], child = chain[i - 1]
    if (!item?.exe || !Number.isSafeInteger(item.pid) || item.pid <= 0 || seen.has(item.pid) ||
        (child.ppid != null && child.ppid !== item.pid) || (item.born != null && item.born > child.born) ||
        (item.session != null && item.session !== child.session)) return unknown()
    seen.add(item.pid)
    const exe = path.win32.basename(item.exe)
    if (!path.win32.isAbsolute(item.exe) || exe.toLowerCase() !== String(item.name).toLowerCase() || boundary.test(exe)) return unknown()
    if (shells.test(exe)) {
      if (item.sigStatus != null && (item.sigStatus !== 'Valid' || !item.signer)) return unknown()
      continue
    }
    const publisher = clean(item.signer, 512), product = clean(item.product)
    if (item.sigStatus !== 'Valid' || !publisher || !product || publisher !== item.signer || product !== item.product ||
        shells.test(item.originalName || '') || boundary.test(item.originalName || '')) return unknown()
    return {
      verified: true, appId: applicationKey(publisher, product, exe),
      displayName: product, publisher, executableName: exe, basis: 'authenticode-product',
      chain: chain.slice(0, i + 1).map(x => ({ pid: x.pid, name: clean(x.name) })),
    }
  }
  return unknown()
}

// Never resolve the verifier through caller-controlled PATH, a profile or a user module.
// A non-standard Windows system directory conservatively falls back to no persistent identity.
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const psArgs = script => ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
function psOptions() {
  const cwd = path.dirname(powershell)
  return { windowsHide: true, cwd, env: { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', PATH: `C:\\Windows\\System32;${cwd}`, PSModulePath: path.join(cwd, 'Modules') } }
}
export function resolveCallerAppIdentity() {
  if (process.platform !== 'win32') return unknown()
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$cur = ${process.pid}
$chain = @()
for ($i = 0; $i -lt 16 -and $cur -gt 0; $i++) {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $cur"
  if (!$p -or !$p.ExecutablePath -or !$p.CreationDate) { break }
  $exe = [string]$p.ExecutablePath
  $signer = ''; $status = ''; $product = ''; $original = ''
  if ($i -gt 0) {
    if ($exe -notmatch '^[A-Za-z]:\\\\') { break }
    $sig = Get-AuthenticodeSignature -LiteralPath $exe
    $status = [string]$sig.Status
    if ($status -eq 'Valid') { $signer = [string]$sig.SignerCertificate.Subject }
    $vi = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    $product = [string]$vi.ProductName; $original = [string]$vi.OriginalFilename
  }
  $chain += [pscustomobject]@{pid=[int]$p.ProcessId; ppid=[int]$p.ParentProcessId; born=$p.CreationDate.ToUniversalTime().Ticks.ToString(); session=[int]$p.SessionId; name=[string]$p.Name; exe=$exe; product=$product; originalName=$original; signer=$signer; sigStatus=$status}
  if ($i -gt 0 -and $p.Name -notmatch '${shells.source}') { break }
  $cur = [int]$p.ParentProcessId
}
ConvertTo-Json -InputObject $chain -Depth 3 -Compress`
  try {
    const r = spawnSync(powershell, psArgs(script), { ...psOptions(), encoding: 'utf8', timeout: 8000, maxBuffer: 65536 })
    if (r.status === 0) {
      const rows = JSON.parse(r.stdout.trim())
      if (rows[0]?.pid === process.pid && rows[0].ppid === process.ppid) return identifyFromChain(rows)
    }
  } catch {}
  return unknown()
}

export function createLabAuthStore(mainHome) {
  const file = authStorePath(mainHome)
  function load() {
    const doc = read(file)
    if (!doc) return { schema: 2, revision: 0, grants: [] }
    check(Array.isArray(doc.grants) && [1, 2].includes(doc.schema))
    // rc.3 accepted caller identities from environment variables. Never silently
    // promote those grants to trusted records, even if marked as signed.
    if (doc.schema === 1) return { schema: 2, revision: 0, grants: [], legacy: doc }
    check(Number.isSafeInteger(doc.revision) && doc.revision >= 0)
    const ids = new Set()
    for (const g of doc.grants) {
      check(g && /^gr_[a-f0-9]{24}$/.test(g.grantId) && !ids.has(g.grantId) && APP_ID.test(g.appId) && LAB_ID.test(g.labId) &&
        g.basis === 'authenticode-product' && g.scope === 'lab-full' && typeof g.publisher === 'string' && Boolean(g.publisher) &&
        typeof g.appName === 'string' && typeof g.labName === 'string' && typeof g.grantedAt === 'string' &&
        (g.revokedAt === null || (typeof g.revokedAt === 'string' && Boolean(g.revokedAt))))
      ids.add(g.grantId)
    }
    return doc
  }
  function mutate(update) {
    return withLock(file, () => {
      const doc = load()
      const result = update(doc)
      check(Number.isSafeInteger(++doc.revision))
      if (doc.legacy) write(`${file}.retired-${nonce()}`, doc.legacy)
      const next = { schema: 2, revision: doc.revision, updatedAt: now(), grants: doc.grants }
      // Even a full grant ledger must still permit revocation.
      if (Buffer.byteLength(JSON.stringify(next)) >= MAX_BYTES) next.grants = next.grants.filter(g => g.revokedAt === null)
      write(file, next)
      return result
    })
  }
  function isAuthorized(app, labId) {
    if (!verified(app) || !LAB_ID.test(labId)) return false
    return load().grants.some(g => g.appId === app.appId && g.publisher === app.publisher && g.labId === labId && g.revokedAt === null)
  }
  function grant(app, labId, { labName = '', approvedVia = 'terminal', expectedRevision } = {}) {
    check(verified(app), 'LAB_AUTH_UNVERIFIED')
    check(LAB_ID.test(labId), 'LAB_INVALID')
    return mutate(doc => {
      check(expectedRevision === undefined || expectedRevision === doc.revision, 'LAB_AUTH_CHANGED')
      const existing = doc.grants.findIndex(g => g.appId === app.appId && g.labId === labId)
      if (existing >= 0 && doc.grants[existing].revokedAt === null) return doc.grants[existing]
      const entry = { grantId: `gr_${nonce()}`, appId: app.appId, appName: clean(app.displayName), publisher: clean(app.publisher, 512),
        basis: app.basis, labId, labName: clean(labName, 80), scope: 'lab-full', approvedVia: clean(approvedVia), grantedAt: now(), revokedAt: null }
      if (existing >= 0) doc.grants[existing] = entry
      else doc.grants.push(entry)
      return entry
    })
  }
  function revokeMatching(match) {
    return mutate(doc => {
      let revokedCount = 0
      for (const g of doc.grants) if (g.revokedAt === null && match(g)) { g.revokedAt = now(); revokedCount++ }
      // A revocation also invalidates an approval prompt still in flight.
      return { ok: true, revokedCount }
    })
  }
  function revoke({ grantId = '', appId = '', labId = '' } = {}) {
    check((grantId && /^gr_[a-f0-9]{24}$/.test(grantId)) || (!grantId && APP_ID.test(appId) && LAB_ID.test(labId)), 'LAB_INVALID')
    return revokeMatching(g => (!grantId || g.grantId === grantId) && (!appId || g.appId === appId) && (!labId || g.labId === labId))
  }
  function revokeAllForLab(labId) {
    check(LAB_ID.test(labId), 'LAB_INVALID')
    return revokeMatching(g => g.labId === labId)
  }
  function listGrants({ labId = '', includeRevoked = false } = {}) {
    return load().grants.filter(g => (!labId || g.labId === labId) && (includeRevoked === true || g.revokedAt === null))
      .map(({ grantId, appId, appName, publisher, basis, labId, labName, scope, grantedAt, revokedAt }) =>
        ({ grantId, appId, appName, publisher, basis, labId, labName, scope, grantedAt, revokedAt }))
  }
  return { isAuthorized, grant, revoke, revokeAllForLab, listGrants, revision: () => load().revision }
}

const duration = ms => Math.max(50, Math.min(120000, Number(ms) || 30000))

// A fresh visible Windows console, not stdin supplied by the invoking application.
// The launcher returns only an exit status. No ticket, file or deferred job is issued.
function windowsApproval(text, challenge, deadline) {
  const message = Buffer.from(text, 'utf8').toString('base64')
  const child = `
$ErrorActionPreference = 'Stop'
$until = [DateTimeOffset]::FromUnixTimeMilliseconds(${deadline})
if (![Environment]::UserInteractive -or [Console]::IsInputRedirected -or [Console]::IsOutputRedirected) { exit 2 }
[Console]::Title = 'DSH - Local lab approval'
[Console]::WriteLine([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${message}')))
$typed = ''
while ([DateTimeOffset]::UtcNow -lt $until) {
  if (![Console]::KeyAvailable) { [Threading.Thread]::Sleep(40); continue }
  $key = [Console]::ReadKey($true)
  if ($key.Key -eq 'Enter') {
    if ($typed -ceq '${challenge}' -and [DateTimeOffset]::UtcNow -lt $until) { exit 17 }
    exit 2
  }
  if ($key.Key -eq 'Escape') { exit 2 }
  if ($key.Key -eq 'Backspace') { $typed = ''; [Console]::WriteLine(); continue }
  if ($key.KeyChar -match '[0-9]') { $typed += $key.KeyChar; [Console]::Write($key.KeyChar) }
  if ($typed.Length -gt 6) { exit 2 }
}
exit 3`
  const launcher = `$ErrorActionPreference = 'Stop'
$p = Start-Process -FilePath '${powershell}' -ArgumentList '${psArgs(child).join(' ')}' -WindowStyle Normal -PassThru
$p.WaitForExit()
exit $p.ExitCode`
  return new Promise(resolve => {
    const p = spawn(powershell, psArgs(launcher), { ...psOptions(), stdio: 'ignore', timeout: Math.max(1, deadline - Date.now()) })
    p.once('error', () => resolve(false))
    p.once('exit', code => resolve({ approved: code === 17, timedOut: code === 3 || Date.now() >= deadline }))
  })
}

export async function promptTerminalApproval({ appIdentity, action, labId = null, labName = '', location = '', source = '',
  timeoutMs = 30000, prompter = null, stdin = process.stdin, stdout = process.stderr, maintenance = false } = {}) {
  const ms = duration(timeoutMs), deadline = Date.now() + ms
  const challenge = String(crypto.randomInt(100000, 1000000))
  const banner = [
    '=== DSH 实验室 · 本人确认 / Local approval ===',
    `发起应用 / App: ${clean(appIdentity?.displayName) || 'Unknown'} (${clean(appIdentity?.appId) || 'unverified'})`,
    `身份 / Identity: ${verified(appIdentity) ? clean(appIdentity.publisher, 512) : '未核验，不保存授权 / Unverified, one request only'}`,
    `操作 / Action: ${clean(action, 320)}`,
    maintenance ? '仅本次维护本机授权记录，不授予应用管理权限。' : [
      labId ? `实验室 / Lab: ${clean(labName)} (${clean(labId)})` : `新建或登记 / New lab: ${clean(labName)}`,
      source && `来源 / Source: ${clean(source, 640)}`,
      location && `位置 / Location: ${clean(location, 1024)}`,
      verified(appIdentity) ? '同意后此应用可持续调用并管理这一间实验室（业务 CLI + 管理命令），可撤销。' : '只准许本次操作，不记忆。',
    ].filter(Boolean).join('\n'),
    `本人同意请输入 ${challenge} 并回车，其他输入拒绝，${Math.ceil(ms / 1000)} 秒超时。`,
  ].join('\n')
  let timer, rl
  try {
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve({ timedOut: true }), ms) })
    let pending
    if (typeof prompter === 'function') {
      pending = prompter({ banner, appIdentity, action, labId, labName, location, source })
    } else if (stdin?.isTTY === true && stdout?.isTTY === true) {
      stdout.write(`\n${banner}\n`)
      pending = new Promise(resolve => {
        rl = readline.createInterface({ input: stdin, output: stdout, historySize: 0 })
        rl.once('close', () => resolve(false))
        rl.once('SIGINT', () => resolve(false))
        rl.once('error', () => resolve(false))
        rl.question('> ', answer => resolve(answer.trim() === challenge))
      })
    } else if (!maintenance && process.platform === 'win32') {
      pending = windowsApproval(banner, challenge, deadline)
    } else return { approved: false, timedOut: false, nonInteractive: true, banner }
    const answer = await Promise.race([pending, timeout])
    const timedOut = Date.now() >= deadline || answer?.timedOut === true
    return { approved: !timedOut && (answer === true || answer?.approved === true), timedOut, banner }
  } catch { return { approved: false, timedOut: Date.now() >= deadline, banner } }
  finally { clearTimeout(timer); rl?.close() }
}

/** Shared gate for packaged business commands and the manager. No lock is held while waiting. */
export async function authorizeLabCall({ mainHome, appIdentity, action, labId, labName, timeoutMs, prompter,
  approvedVia = 'cli-terminal' } = {}) {
  check(LAB_ID.test(labId), 'LAB_INVALID')
  const store = createLabAuthStore(mainHome)
  const revision = store.revision()
  if (store.isAuthorized(appIdentity, labId)) return { approved: true, timedOut: false, persistent: true }
  const { approved, timedOut } = await promptTerminalApproval({ appIdentity, action, labId, labName, timeoutMs, prompter })
  if (!approved) return { approved: false, timedOut, persistent: false }
  if (!verified(appIdentity)) return { approved: true, timedOut: false, persistent: false }
  store.grant(appIdentity, labId, { labName, approvedVia, expectedRevision: revision })
  check(store.isAuthorized(appIdentity, labId), 'LAB_AUTH_CHANGED')
  return { approved: true, timedOut: false, persistent: true }
}

const permits = new WeakMap()
export function consumeCliPermit(actor, args, mainHome) {
  const permit = permits.get(actor)
  permits.delete(actor)
  return Boolean(permit && actor.oneTime === true && actor.human === false && actor.sourceId === 'cli' &&
    permit.home === path.resolve(mainHome) && permit.payload === JSON.stringify(args) && permit.until > Date.now())
}

/** Only in-memory calls can carry the single-use permit. Never infer approval from a boolean or CLI flag. */
export async function authorizeCliRequest(mainHome, args, { appIdentity, prompter, timeoutMs } = {}) {
  const actor = { sourceId: 'cli', human: false, appIdentity: verified(appIdentity) ? appIdentity : unknown() }
  const payload = JSON.stringify(args)
  const store = createLabAuthStore(mainHome)
  let revision = null
  if (args.action === 'create' || args.action === 'attach') {
    revision = store.revision()
    const decision = await promptTerminalApproval({ appIdentity: actor.appIdentity, action: args.action, labName: args.name,
      source: args.action === 'attach' ? `external (${args.accessMode})` : `${args.kind} / ${args.target} / ${[...(args.plugins || []), ...(args.profileSettings || [])].join(', ')}`,
      location: args.externalPath || path.join(root(mainHome), 'labs'), timeoutMs, prompter })
    if (!decision.approved) return { approved: false, timedOut: decision.timedOut }
  } else if (args.action !== 'list') {
    check(!['auth_list', 'auth_revoke', 'settings_get', 'settings_set', 'kernel_info'].includes(args.action), 'LAB_HUMAN_ONLY')
    const decision = await authorizeLabCall({ mainHome, appIdentity: actor.appIdentity, action: [args.action, args.cleanupMode, args.cliName].filter(Boolean).join(':'),
      labId: args.id, timeoutMs, prompter })
    if (!decision.approved) return decision
    if (decision.persistent) return { approved: true, actor }
  }
  actor.oneTime = true
  if (!verified(actor.appIdentity)) actor.appIdentity.appId = `once_${nonce()}`
  permits.set(actor, { home: path.resolve(mainHome), payload, until: Date.now() + 10000 })
  return { approved: true, actor, revision }
}
