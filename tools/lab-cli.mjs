#!/usr/bin/env node
/** Unified local lab manager. stdout is one JSON document; prompts go to stderr. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createLabManager } from '../lib/lab.js'
import { authorizeCliRequest, createLabAuthStore, resolveCallerAppIdentity, promptTerminalApproval } from '../lib/lab-auth.js'
import { selfCheckKernelRuntime } from '../lib/lab-kernel.js'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { resolveDshInstall } from '../lib/paths.js'
import { WorkspaceRegistry } from '../lib/registry.js'

const help = [
  'dsh-lab <command> [--main-home <path>] [--timeout <ms>] (JSON)',
  'list [--archived] | self-check',
  'create --name <n> [--kind blank|kernel|replica] [--purpose <p>] [--target clean|main|<spaceId>] [--lifecycle resident|follow-dsh|stop-on-idle] [--plugins-json <array>] [--profile-settings-json <array>]',
  'attach --name <n> --path <absDir> [--access readonly|inplace] [--purpose <p>]',
  'inspect|report|compare|start|stop|restart|verify|queue|snapshot <labId>',
  'task <labId> --input-json <object> | build <labId> [--input-json <object>]',
  'logs <labId> [--tail 80] | recover|retry_build <labId> --yes',
  'restore <labId> --snapshot <snapId> --yes',
  'cleanup <labId> --mode release_runtime|archive|unarchive|keep_deliverables|delete|set_retention [--keep-paths-json <array>] [--ttl-hours <n>] [--yes]',
  'set_handoff <labId> [--purpose <p>] [--usage-notes <text>] [--deliverables-json <array>] [--composition-json <object>] [--lifecycle <mode>]',
  'package-cli <labId> --cli-name <name> [--mode oneshot|daemon|async|interactive] [--entry <file>] [--include-paths-json <array>] [--register-short]',
  'export_cli <labId> --cli-name <name> --dest-dir <absDir> | import_cli <labId> --src-dir <absDir> [--register-short]',
  'auth list [--lab <id>] [--all] | auth revoke --grant <grantId> | auth revoke --lab <labId> [--app <appId>] (本人交互终端 / interactive terminal only)',
].join('\n')
const options = { help: { type: 'boolean', short: 'h' } }
for (const k of ['archived', 'all', 'yes', 'register-short', 'no-workspace', 'session-bridge']) options[k] = { type: 'boolean' }
for (const k of ['main-home', 'timeout', 'name', 'kind', 'purpose', 'target', 'path', 'access', 'lab', 'grant', 'app', 'id', 'tail',
  'snapshot', 'mode', 'ttl-hours', 'cli-name', 'description', 'entry', 'input-json', 'lifecycle', 'usage-notes', 'deliverables-json',
  'composition-json', 'dest-dir', 'src-dir', 'keep-paths-json', 'plugins-json', 'profile-settings-json', 'include-paths-json']) options[k] = { type: 'string' }

function check(ok, code = 'LAB_CLI_ARGS') {
  if (!ok) throw Object.assign(Error(code), { code })
}
const labId = value => /^lab-[a-f0-9]{16}$/.test(value)
const denial = decision => ({ ok: false, code: 2, error: decision.timedOut ? 'LAB_AUTH_TIMEOUT' : 'LAB_AUTH_DENIED' })
const errorCode = e => /^LAB_[A-Z0-9_]+$/.test(e?.code) ? e.code : 'LAB_IO'
function value(s) { check(typeof s === 'string' && s.trim()); return s.trim() }
function asJson(text, array = false) {
  check(typeof text === 'string' && Buffer.byteLength(text) <= 256 * 1024)
  let data
  try { data = JSON.parse(text) } catch { check(false) }
  check(array ? Array.isArray(data) && data.every(x => typeof x === 'string') : data && typeof data === 'object' && !Array.isArray(data))
  return data
}
function parse(argv) {
  let parsed
  try { parsed = parseArgs({ args: argv, options, strict: true, allowPositionals: true, tokens: true }) } catch { check(false) }
  const seen = new Set()
  for (const token of parsed.tokens) if (token.kind === 'option') {
    check(!seen.has(token.name)); seen.add(token.name)
  }
  const [name = 'help', arg, ...rest] = parsed.positionals
  check(!rest.length)
  const flags = parsed.values
  const command = name.replaceAll('-', '_')
  if (flags.timeout !== undefined) check(Number.isInteger(Number(flags.timeout)) && Number(flags.timeout) > 0 && Number(flags.timeout) <= 120000)
  if (flags.lifecycle !== undefined) check(['follow-dsh', 'resident', 'stop-on-idle'].includes(flags.lifecycle))
  return { command, arg, flags }
}

function payload(command, arg, f) {
  const confirmed = f.yes === true
  const registerShort = f['register-short'] === true
  if (['list', 'create', 'attach'].includes(command)) check(!arg && !f.id)
  if (command === 'list') return { action: 'list', includeArchived: f.archived === true }
  if (command === 'create') {
    const kind = f.kind ?? 'blank'
    check(['blank', 'kernel', 'replica'].includes(kind))
    check(!f.target || kind === 'replica' || f.target === kind)
    return { action: 'create', name: value(f.name), purpose: f.purpose || '', kind, target: f.target || (kind === 'replica' ? 'clean' : kind),
      lifecycle: f.lifecycle || 'resident', includeWorkspace: !f['no-workspace'], sessionBridge: f['session-bridge'] === true,
      plugins: asJson(f['plugins-json'] ?? '[]', true), profileSettings: asJson(f['profile-settings-json'] ?? '[]', true) }
  }
  if (command === 'attach') {
    check(path.isAbsolute(value(f.path)) && ['readonly', 'inplace'].includes(f.access ?? 'readonly'))
    return { action: 'attach', name: value(f.name), purpose: f.purpose || '', accessMode: f.access ?? 'readonly', externalPath: path.resolve(f.path.trim()) }
  }
  const id = arg || f.id
  check(labId(id) && !(arg && f.id))
  switch (command) {
    case 'inspect': case 'report': case 'compare': case 'start': case 'stop': case 'restart': case 'verify': case 'queue': case 'snapshot':
      return { action: command, id }
    case 'logs': {
      const tail = Number(f.tail ?? 80)
      check(Number.isSafeInteger(tail) && tail > 0)
      return { action: 'logs', id, tail }
    }
    case 'task': case 'build': {
      const input = asJson(f['input-json'] ?? (command === 'build' ? '{}' : undefined))
      return { action: 'task', id, input: command === 'build' ? { ...input, action: 'build' } : input }
    }
    case 'recover': case 'recover_process': case 'retry_build':
      return { action: command === 'recover' ? 'recover_process' : command, id, confirmed }
    case 'restore': return { action: 'restore', id, snapshotId: value(f.snapshot), confirmed }
    case 'cleanup': {
      const cleanupMode = value(f.mode)
      check(['release_runtime', 'archive', 'unarchive', 'keep_deliverables', 'delete', 'set_retention'].includes(cleanupMode))
      const args = { action: 'cleanup', id, cleanupMode, confirmed }
      if (f['ttl-hours'] !== undefined) {
        args.ttlHours = Number(value(f['ttl-hours']))
        check(Number.isSafeInteger(args.ttlHours) && args.ttlHours >= 0 && args.ttlHours <= 2160)
      }
      if (f['keep-paths-json'] !== undefined) args.keepPaths = asJson(f['keep-paths-json'], true)
      return args
    }
    case 'set_handoff': {
      const args = { action: command, id }
      if (f.purpose !== undefined) args.purpose = f.purpose
      if (f['usage-notes'] !== undefined) args.usageNotes = f['usage-notes']
      if (f.lifecycle !== undefined) args.lifecycle = f.lifecycle
      if (f['deliverables-json'] !== undefined) args.deliverables = asJson(f['deliverables-json'], true)
      if (f['composition-json'] !== undefined) args.composition = asJson(f['composition-json'])
      check(Object.keys(args).length > 2)
      return args
    }
    case 'package_cli': return { action: command, id, cliName: value(f['cli-name']), description: f.description || '', mode: f.mode || 'oneshot',
      entryScript: f.entry, registerShort, includePaths: asJson(f['include-paths-json'] ?? '[]', true) }
    case 'export_cli': return { action: command, id, cliName: value(f['cli-name']), destDir: value(f['dest-dir']) }
    case 'import_cli': return { action: command, id, srcDir: value(f['src-dir']), registerShort }
    default: check(false)
  }
}

async function maintenance(mainHome, sub = 'list', f, io, timeoutMs) {
  check(['list', 'revoke'].includes(sub))
  check(Object.keys(f).every(k => ['lab', 'grant', 'app', 'all', 'main-home', 'timeout'].includes(k)))
  if (f.lab !== undefined) check(labId(f.lab))
  if (sub === 'revoke') {
    check(!f.all)
    check(f.grant !== undefined ? /^gr_[a-f0-9]{24}$/.test(f.grant) && !f.lab && f.app === undefined : labId(f.lab) && (f.app === undefined || /^app_[a-f0-9]{24}$/.test(f.app)))
  } else check(f.app === undefined && f.grant === undefined)
  // Never disclose other callers or the global policy to a pipe, even if this application has a grant.
  if (typeof io.prompter !== 'function' && !(process.stdin.isTTY && process.stderr.isTTY && process.stdout.isTTY)) {
    return { ok: false, code: 2, error: 'LAB_HUMAN_ONLY' }
  }
  const decision = await promptTerminalApproval({ maintenance: true, timeoutMs, prompter: io.prompter,
    action: ['auth', sub, f.grant || f.lab || 'all labs', f.app, f.all && 'including revoked'].filter(Boolean).join(' ') })
  if (!decision.approved) return denial(decision)
  const store = createLabAuthStore(mainHome)
  if (sub === 'list') return { ok: true, code: 0, grants: store.listGrants({ labId: f.lab, includeRevoked: f.all === true }) }
  const result = f.lab && !f.app ? store.revokeAllForLab(f.lab) : store.revoke({ grantId: f.grant, labId: f.lab, appId: f.app })
  return { ...result, code: 0 }
}

export async function runLabCli(argv = process.argv.slice(2), io = {}) {
  try {
    const { command, arg, flags } = parse(argv)
    if (command === 'help' || flags.help) return { ok: true, code: 0, help }
    if (command === 'self_check') {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-lab-selfcheck-'))
      try {
        const result = await selfCheckKernelRuntime(tmp)
        return { ok: result.ok, code: result.ok ? 0 : 1, result }
      } finally { safeRemoveDir(tmp) }
    }
    const mainHome = path.resolve(value(flags['main-home'] ?? (process.env.DSH_HOME || path.join(os.homedir(), '.dsh'))))
    const timeoutMs = Number(flags.timeout ?? 30000)
    if (command === 'auth') return await maintenance(mainHome, arg, flags, io, timeoutMs)
    const args = payload(command, arg, flags)
    // No CLI flag or environment variable can supply an identity or approval callback.
    const approval = await authorizeCliRequest(mainHome, args, { appIdentity: io.appIdentity ?? resolveCallerAppIdentity(), prompter: io.prompter, timeoutMs })
    if (!approval.approved) return denial(approval)
    const registry = new WorkspaceRegistry({ mainHome })
    const manager = createLabManager({ mainHome, registry, ...resolveDshInstall({}), cli: true })
    try {
      const result = await manager.run(args, approval.actor)
      if (['create', 'attach'].includes(command) && labId(result.lab?.id) && approval.actor.appIdentity.verified) {
        // Keep the allocated id even on a failed build, or a concurrent revocation.
        try {
          createLabAuthStore(mainHome).grant(approval.actor.appIdentity, result.lab.id, { labName: result.lab.name,
            approvedVia: 'cli-create-terminal', expectedRevision: approval.revision })
        } catch (e) { return { ...result, ok: false, code: 2, error: errorCode(e), registered: true } }
      }
      if (command === 'list' && result.ok) {
        const labs = result.labs.map(row => row.authorized === true ? row : { id: row.id, name: row.name, purpose: row.purpose || '', authorized: false })
        return { ok: true, code: 0, labs }
      }
      if (result.ok) return { ...result, code: 0 }
      return { ...result, code: 1, error: result.code || result.error || 'LAB_IO' }
    } finally { await manager.dispose() }
  } catch (e) { return { ok: false, code: 1, error: errorCode(e) } }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = await runLabCli()
  process.exitCode = out.code
  process.stdout.write(JSON.stringify(out) + '\n')
}
