import { createHash } from 'node:crypto'
import { resourceId } from './resource-inventory.js'

// An MCP's pool id owns its bindings, package, OAuth grant and private secrets.
// It is immutable, including when the user later gives the server a new name.
export function resolveMcpPoolId(state, name) {
  const id = resourceId('pool', 'mcp', name)
  const entries = Object.values(state.entries)
  const matches = entries.filter(e => e.kind === 'mcp' && e.name === name)
  if (matches.length > 1 || (state.entries[id] && state.entries[id] !== matches[0])) {
    throw Object.assign(new Error('此名对应的 ID 已保留，请检查更名后的条目 / Reserved MCP id; check the renamed entry'), { code: 'conflict' })
  }
  return matches[0]?.id || id
}

const digest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

// Private, non-reversible comparison hints. Never expose them to the client.
// `similar` is only for proposing candidates, never for identity/secret reuse.
export function mcpSourceIdentity(config) {
  if (!config || typeof config !== 'object') return {}
  const { url, command, args = [], cwd = '' } = config
  if (url && !command && typeof url === 'string') {
    let u
    try { u = new URL(url) } catch { return {} }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return {}
    return { mcpIdentity: { endpoint: digest(['http', u.href]), similar: digest(['http', u.origin]) } }
  }
  if (!url && typeof command === 'string' && command.trim() && typeof cwd === 'string' &&
      Array.isArray(args) && args.every(a => typeof a === 'string')) {
    // Keep executable path, cwd, argument order and case intact. In particular,
    // changing node's script or an option's value is NOT an exact match.
    const entry = args.find(a => a && !a.startsWith('-')) || ''
    return { mcpIdentity: {
      endpoint: digest(['stdio', command, cwd, args]),
      similar: digest(['stdio', command, cwd, entry]),
    } }
  }
  return {}
}
