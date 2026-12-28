// This is a UI projection only. Do not change permissions, backend inventory,
// binding resolution, or the official plugin manager to simplify a list.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { importCorePackage, resolveDshInstall } from './paths.js'
import { mcpPackageOrigin } from './resource-inventory.js'

// Offline fallback for hosts without dsh-official-bundles. Mirror the shipped
// 0.3.0-rc.5 plugin manager, not every package under the vendor's namespace.
const prefix = '@deepseek-ai/dsh-'
const fallback = {
  OPTIONAL_BUNDLES: [
    'timeline', 'office-frame-forwarding-bundle', 'experimental-session-search', 'experimental-ralph-bundle',
    'experimental-terminal-bundle', 'experimental-badge-skill-bundle', 'experimental-session-titles-bundle',
    'experimental-voice-input-bundle', 'read-aloud-bundle', 'experimental-cot-translation-bundle',
    'experimental-auto-review', 'experimental-inspector-profile', 'experimental-liveshare',
    'experimental-plugin-market-bundle', 'experimental-forge-bundle', 'session-auto-resume', 'client-ui-connectors',
    'subagent-claude-code', 'subagent-codex', 'feishu', 'wecom', 'dingtalk', 'tencent-meeting', 'notion', 'tencent-docs', 'linear',
  ].map(key => prefix + key),
  DESKTOP_ONLY_BUNDLES: new Set([prefix + 'office-frame-forwarding-bundle']),
}

export async function officialCatalog(installAnchor) {
  try {
    const anchor = installAnchor || resolveDshInstall().installAnchor
    const api = await importCorePackage(anchor, '@deepseek-ai/dsh-official-bundles')
    if (Array.isArray(api.OPTIONAL_BUNDLES) && api.HIDDEN_BUNDLES?.has) return api
  } catch { /* A portable/offline hall can still render a conservative list. */ }
  return fallback
}

const hostSkills = new Set(['computer-use', 'diagnose-windows-sandbox-acl', 'official-plugins', 'personalized-pages',
  'office', 'office-docx', 'office-pptx', 'office-xlsx', 'dsh-doc', 'dsh-upgrade-plugin', 'inspector-trace',
  'univer', 'univer-base', 'univer-board', 'univer-cross-unit-formula', 'univer-doc', 'univer-embed',
  'univer-sheet', 'univer-slide', 'dsh-workspace-guide', 'dsh-workspace-architect'])

function jsonAt(root, ...parts) {
  try {
    let file = root
    if (!fs.lstatSync(file).isDirectory()) return null
    for (const part of parts.slice(0, -1)) {
      file = path.join(file, part)
      if (!fs.lstatSync(file).isDirectory()) return null
    }
    file = path.join(file, parts.at(-1))
    const st = fs.lstatSync(file)
    if (st.isFile() && st.size <= 16 * 1024 * 1024) return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch { /* Untracked or unreadable is not proof of community origin. */ }
  return null
}

function sourceIndex(home, id) {
  const main = id === 'main'
  if (!main && (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(id) || id === 'pool')) return {}
  const base = main ? home : path.join(home, 'workspaces', id)
  const profile = jsonAt(base, 'profiles', main ? 'desktop' : 'web', 'package.json')
  const online = new Map()
  const state = main ? null : jsonAt(base, 'online-assets', 'state.json')
  const body = state?.body
  if (body?.schema === 1 && body.spaceId === id && Array.isArray(body.rows) &&
      state.checksum === createHash('sha256').update(JSON.stringify([base, body])).digest('hex')) {
    for (const item of body.rows) {
      const plan = item?.current?.plan
      if (typeof plan?.source === 'string' && plan.name && item.enabled !== false) online.set(`${plan.kind === 'local_tool' ? 'tool' : plan.kind}:${plan.name}`, plan.source)
    }
  }
  return { profile, online, base, profileId:main?'desktop':'web' }
}

// Deliberately not an installation identifier. Grouping is a presentation-only
// hint and must never be fed back into bind, update, sync or removal operations.
function pluginFamily(row, index, entry, home, originType) {
  const name = row.name
  if (!/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(name)) return null
  const parts = name.split('/')
  const hash = identity => createHash('sha256').update(JSON.stringify([name,identity])).digest('hex')
  if (originType === 'official') return hash('official')
  let pkg
  const version = entry?.payload?.poolPackage?.versionId
  if (row.sourceId === 'pool' && /^[0-9a-f-]{36}$/i.test(version || '')) {
    pkg = jsonAt(home,'plugin-data','dsh-isolated-workspaces','resource-pool','versions',version,'node_modules',...parts,'package.json')
  } else if (index.base) {
    const localId = index.profile?.dshOnlinePlugins?.[name]?.id
    if (/^[0-9a-f-]{36}$/i.test(localId || '')) pkg = jsonAt(index.base,'online-assets','versions',localId,'node_modules',...parts,'package.json')
    for (const dir of ['private-plugins','isolated-plugins','node_modules']) {
      pkg ??= jsonAt(index.base,'profiles',index.profileId,dir,...parts,'package.json')
    }
  }
  if (pkg?.name === name) {
    const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name
    const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
    if (typeof author === 'string' && author.trim()) return hash(['author',author.trim().normalize('NFC')])
    if (typeof repository === 'string' && repository.trim()) return hash(['repository',repository.trim()])
  }
  // No proof of publisher: do not collapse unrelated local packages by name.
  if (originType === 'community' && (entry?.payload?.sourceMeta?.sourceType === 'npm' ||
      /^(?:[~^]?\d|latest$)/.test(index.profile?.dependencies?.[name] || ''))) return hash('npm')
  return null
}

const officialSkillRepo = value => typeof value === 'string' && /^(?:https:\/\/github\.com\/)?deepseek-ai\//i.test(value)
function installedOrigin(index, kind, name) {
  const { profile, online } = index
  const remote = online?.get(`${kind}:${name}`)
  if (remote) {
    if (kind==='mcp' && /^@deepseek-ai\//i.test(remote)) return 'official'
    if (kind==='skill' && officialSkillRepo(remote)) return hostSkills.has(name)?null:'official'
    return 'community'
  }
  if (kind === 'skill' && hostSkills.has(name)) return null
  if (kind !== 'plugin') return 'local'
  if (Object.hasOwn(profile?.dshOnlinePlugins || {}, name)) return 'community'
  if (Object.hasOwn(profile?.dshPrivatePlugins || {}, name)) return 'local'
  const spec = profile?.dependencies?.[name]
  if (typeof spec !== 'string' || !spec.trim() || /^(?:link:|file:|workspace:|portal:|[./\\]|[a-z]:[\\/])/i.test(spec.trim())) return 'local'
  return 'community'
}

export function displayResources(rows, { mainHome, entries = {}, catalog = fallback, desktop = true }) {
  const visible = new Set([...(catalog.OPTIONAL_BUNDLES || []), ...(catalog.ON_DEMAND_BUNDLES || []), ...(catalog.CONNECTOR_BUNDLES || [])])
  const sources = new Map(), result = []
  const source = id => {
    if (!sources.has(id)) sources.set(id, sourceIndex(mainHome, id))
    return sources.get(id)
  }
  function classify(row, entry) {
    const name = row.name
    if (row.kind === 'plugin' && (visible.has(name) || /^@deepseek-ai\//i.test(name))) {
      if (!visible.has(name) || catalog.HIDDEN_BUNDLES?.has(name) || catalog.PROTECTED_PLUGINS?.has(name) ||
          catalog.RETIRED_BUNDLES?.has(name) || (!desktop && catalog.DESKTOP_ONLY_BUNDLES?.has(name))) return null
      return 'official'
    }
    if (row.kind === 'skill' && /^@deepseek-ai\//i.test(name)) return null
    if (row.kind==='mcp' && ['official','community'].includes(row.originType)) return row.originType
    if (row.sourceId !== 'pool') return installedOrigin(source(row.sourceId), row.kind, name)
    if (entry?.originSourceId && entry.managedBy !== 'pool-install') {
      const original = byId.get(entry.originRowId)
      if (original?.sourceId === entry.originSourceId && original.kind === row.kind && original.sourceId !== 'pool') {
        return classified.get(original.id)
      }
      // Do not inspect an absent, archived or invisible source on behalf of a viewer.
      return installedOrigin({}, row.kind, name)
    }
    const meta = entry?.payload?.sourceMeta
    const type = meta?.sourceType || entry?.payload?.poolPackage?.source || entry?.lineage?.scheme
    if (row.kind==='mcp') {
      if (type==='npm' && /^@deepseek-ai\//i.test(entry.payload?.poolPackage?.packageName || meta?.source || '')) return 'official'
      const runner=mcpPackageOrigin(entry?.payload?.mcpConfig)
      if (runner) return runner
    }
    if (row.kind==='skill') {
      if (type==='official' || officialSkillRepo(meta?.source) || officialSkillRepo(entry?.lineage?.detail?.repository)) return hostSkills.has(name)?null:'official'
      if (hostSkills.has(name) && !['github','local-copy','local-asset','paste','devLink'].includes(type)) return null
    }
    return ['npm', 'github', 'remote-http', 'http'].includes(type) ? 'community' : 'local'
  }
  // Keep identity scoped to the originating row, never a name-only match.
  const byId = new Map(rows.map(row => [row.id, row])), classified = new Map(), families = new Map()
  function family(row, originType) {
    if (families.has(row.id)) return families.get(row.id)
    const entry = row.sourceId === 'pool' ? entries[row.id] : null
    const fromPool = source(row.sourceId).profile?.dshOnlinePlugins?.[row.name]?.copiedFromPool
    const original = byId.get(fromPool || entry?.originRowId)
    let key = pluginFamily(row,source(row.sourceId),entry,mainHome,originType)
    if (!key && original?.kind === 'plugin' && original.name === row.name && original.id !== row.id) {
      key = pluginFamily(original,source(original.sourceId),entries[original.id],mainHome,originType) || original.id
    }
    families.set(row.id,key || row.id)
    return families.get(row.id)
  }
  for (const row of rows) if (row.sourceId !== 'pool') classified.set(row.id, classify(row))
  for (const row of rows) {
    const originType = row.sourceId === 'pool' ? classify(row, entries[row.id]) : classified.get(row.id)
    if (!originType) continue
    const shown = { ...row, originType }
    if (row.kind === 'plugin') shown.displayFamily = family(row, originType)
    if (row.kind === 'plugin') shown.pluginGroup = originType === 'official' &&
      (catalog.EXPERIMENTAL_BUNDLES?.has(row.name) ?? row.name.startsWith(prefix + 'experimental-')) ? 'experimental' : originType
    result.push(shown)
  }
  return result
}
