// Hall-only, add-only restore. A manifest describes sources, never executable install plans.
import { randomBytes } from 'node:crypto'
import { isSensitiveText, resourceId, sanitizeVersion } from './resource-inventory.js'
import { lineageForGithub, lineageForHttp, lineageForNpm, lineageForPrompt } from './pool-lineage.js'
import { assertOAuthUrl, normalizeOAuthConfig } from './pool-oauth.js'
import { version as semver } from './hall/updates-package.js'

const object = v => !!v && typeof v === 'object' && !Array.isArray(v)
const only = (v, keys) => object(v) && Object.keys(v).every(key => keys.includes(key))
const clean = (v, max = 214) => typeof v === 'string' && v.length > 0 && v.length <= max && v === v.trim() &&
  !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v) && !isSensitiveText(v)
const fail = (code, error) => ({ ok: false, code, error })
const common = ['kind', 'name', 'version', 'sourceType', 'lineage']
const fields = new Map([
  ['plugin:npm', ['source']], ['mcp:npm', ['source', 'bin', 'args']],
  ['skill:github', ['source', 'path', 'ref']], ['tool:github', ['source', 'path', 'ref']],
  ['mcp:remote-http', ['url', 'oauth']], ['prompt:form', ['text']],
])

function parseManifest(value) {
  const json = typeof value === 'string' ? value : JSON.stringify(value)
  if (!json || Buffer.byteLength(json) > 1024 * 1024) return null
  const doc = JSON.parse(json.replace(/^\uFEFF/, ''))
  if (!only(doc, ['schema', 'format', 'redacted', 'exportedAt', 'items', 'skipped']) || doc.schema !== 1 ||
      doc.format !== 'dsh-resource-pool-manifest' || doc.redacted !== true || !Array.isArray(doc.items) ||
      doc.items.length > 64 || (doc.skipped !== undefined && (!Array.isArray(doc.skipped) || doc.skipped.length > 512))) return null
  return doc
}

function planFor(item) {
  const { kind, name, sourceType, version, source, lineage } = item
  const allowed = fields.get(`${kind}:${sourceType}`)
  if (!allowed || !only(item, common.concat(allowed)) || !version || sanitizeVersion(version) !== version) return null
  const input = { kind, name, version, createOnly: true }
  let expected
  if (sourceType === 'npm') {
    if (!clean(source) || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(source) || !semver(version)) return null
    input.source = source
    if (kind === 'mcp') {
      if ((item.bin != null && !clean(item.bin)) || (item.args !== undefined &&
          (!Array.isArray(item.args) || item.args.some(arg => typeof arg !== 'string' || isSensitiveText(arg))))) return null
      input.bin = item.bin
      input.args = item.args || []
    } else if (source !== name) return null
    expected = lineageForNpm({ packageName: source, kind, transport: kind === 'mcp' ? 'stdio' : '' })
  } else if (sourceType === 'github') {
    if (!clean(source) || !/^[\w-]+\/[\w.-]+$/.test(source) || !/^[a-f0-9]{40}$/.test(version) ||
        (item.path !== '' && !clean(item.path, 1200))) return null
    input.source = source
    input.path = item.path
    expected = lineageForGithub(input)
  } else if (sourceType === 'remote-http') {
    if (!clean(item.url, 2048) || !/^https:\/\//i.test(item.url) || /[?#]/.test(item.url) ||
        (item.oauth !== undefined && (!only(item.oauth, ['enabled', 'clientId', 'scope', 'redirectPort']) ||
          item.oauth.enabled !== true || Object.values(item.oauth).some(isSensitiveText)))) return null
    input.source = assertOAuthUrl(item.url).href
    input.oauth = normalizeOAuthConfig(item.oauth)
    expected = lineageForHttp({ kind, url: input.source })
  } else if (sourceType === 'form') {
    input.text = item.text
    expected = lineageForPrompt(input)
  } else return null
  // Do not trust the serialized lineage, ref, local paths or credentials as installer inputs.
  if (lineage != null && (lineage.scheme !== expected.scheme || lineage.key !== expected.key ||
      (kind === 'prompt' && lineage.detail?.contentHash !== expected.detail.contentHash))) return null
  return input
}

export function createPoolManifest({ center, installer }) {
  const tickets = new Map()
  const context = { caller: 'hall:pool-manifest' }
  const exists = id => !!center.internal.snapshot().entries[id]
  function label(item) {
    return { name: clean(item?.name) ? item.name : '', kind: clean(item?.kind, 20) ? item.kind : '' }
  }
  async function preview(doc) {
    const rows = [], actions = [], counts = new Map()
    const expires = Date.now() + 10 * 60 * 1000
    const ids = doc.items.map(item => {
      const { kind, name } = label(item)
      if (!kind || !name) return null
      let id
      try { id = center.internal.poolId?.(kind, name) ?? resourceId('pool', kind, name) } catch { return null }
      counts.set(id, (counts.get(id) || 0) + 1)
      return id
    })
    for (const [index, item] of doc.items.entries()) {
      const id = ids[index], row = { ...label(item), status: 'invalid' }
      rows.push(row)
      if (!id) continue
      if (counts.get(id) > 1) { row.status = 'duplicate'; continue }
      if (item.devLink || item.private || item.visibility === 'private' || item.lineage?.detail?.registryHost === 'local' ||
          ['local', 'local-command', 'devLink', 'local-copy', 'private'].includes(item.sourceType)) { row.status = 'manual'; continue }
      try {
        if (item.sourceType === 'remote-http' && ['localhost', '127.0.0.1', '[::1]'].includes(assertOAuthUrl(item.url).hostname)) {
          row.status = 'manual'; continue
        }
        if (exists(id)) { row.status = 'exists'; continue }
        const input = planFor(item)
        if (!input) continue
        if (input.kind === 'prompt') {
          const diff = installer.definePrompt({ ...input, previewDiffOnly: true }, context)
          if (!diff.ok || diff.isUpdate || !diff.diffToken) continue
          actions.push({ index, id, prompt: { ...input, confirmed: true, diffToken: diff.diffToken } })
        } else {
          const result = await installer.preview(input, context)
          const p = result.preview
          if (!result.ok || !result.token || result.isUpdate || p?.name !== input.name || p.kind !== input.kind ||
              p.sourceType !== item.sourceType || p.version !== input.version || p.source !== input.source ||
              (input.path !== undefined && p.path !== input.path)) continue
          Object.assign(row, { source: p.source, path: p.path, bin: p.bin, args: p.args, oauth: p.oauth })
          actions.push({ index, id, token: result.token })
        }
        Object.assign(row, { status: 'ready', version: input.version })
      } catch { row.status = 'invalid' } // Never send installer errors containing untrusted input back to the panel.
    }
    for (const item of doc.skipped || []) rows.push({ ...label(item), status: 'manual' })
    let token = null
    if (actions.length) {
      if (Date.now() >= expires) return expired()
      while (tickets.size >= 8) tickets.delete(tickets.keys().next().value)
      token = randomBytes(24).toString('hex')
      tickets.set(token, { expires, actions, rows })
    }
    return { ok: true, rows, ready: actions.length, token }
  }
  function expired() {
    return fail('INVALID_TOKEN', '清单预览已失效，请重新预览 / Manifest preview expired. Preview again.')
  }
  async function run(body, actor) {
    if (actor?.id !== 'main' || actor.hall !== true || actor.human !== true || actor.delegated) {
      return fail('FORBIDDEN', '仅限大厅人工操作 / Hall user required')
    }
    for (const [key, ticket] of tickets) if (ticket.expires <= Date.now()) tickets.delete(key)
    if (body?.action === 'preview') {
      let doc
      try { doc = parseManifest(body.manifest) } catch {}
      if (!doc) return fail('INVALID_MANIFEST', '请提供版本 1 的脱敏清单（最多 64 项、1 MiB） / Provide a redacted v1 manifest (max 64 items, 1 MiB).')
      return preview(doc)
    }
    if (body?.action !== 'confirm' || body.confirmed !== true || !only(body, ['action', 'token', 'confirmed'])) {
      return fail('CONFIRM_REQUIRED', '请先预览并确认清单 / Preview and confirm the manifest first.')
    }
    const ticket = tickets.get(body.token)
    if (!ticket) return expired()
    tickets.delete(body.token)
    const rows = ticket.rows.map(row => ({ ...row }))
    let installed = 0, failed = 0
    for (const { index, id, prompt, token } of ticket.actions) {
      try {
        if (exists(id)) { rows[index].status = 'exists'; continue }
        const result = prompt ? installer.definePrompt(prompt, context) : await installer.install({ token }, context)
        if (result?.ok && exists(id)) { rows[index].status = 'installed'; installed++; continue }
      } catch {}
      rows[index].status = 'failed'
      failed++
    }
    return { ok: true, rows, installed, failed, skipped: rows.length - installed - failed }
  }
  return { run }
}
