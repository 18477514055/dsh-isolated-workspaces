/**
 * Main-instance enhancement adapter (task-72).
 *
 * The main Host is the official DSH experience with a very large number of
 * workspaces and sessions. Enhancements are therefore strictly opt-in:
 *
 *   - Only a non-legacy record (an explicitly saved `instancePolicy`) may
 *     attach anything. Legacy records (no `instancePolicy`) keep their old
 *     behaviour and are never changed by this module. Native companions may
 *     already be active independently of a workspace policy; observe them only.
 *   - An effective `off` never mounts a plugin or touches its live services.
 *   - For the gate / preset bridges the `off | builtin | external | auto`
 *     selection is honoured. Hub and ledger are external-only. An active
 *     external provider is never duplicated: explicit `builtin` reports
 *     `conflict` and leaves the external owner alone, `auto` uses it, and
 *     `external` reports `missing`/`ready` without falling back.
 *   - Installing this adapter creates no business files and never uses
 *     `process.cwd()` as a project. Ledger auto-initialisation is disabled
 *     and the main record handed to bridges has no project root and no
 *     space-only tool whitelist, so the official tool boundary cannot be
 *     narrowed by space policy fields.
 *   - Main never projects a role. The shared role manager belongs to the hall;
 *     do not patch its methods or interfere with delegation to another instance.
 *
 * @param {object} opts
 * @param {object} opts.ctx Cordis context of the main Host
 * @param {string} opts.mainHome Main DSH home (absolute)
 * @param {object} [opts.registry] WorkspaceRegistry (reserved for caller wiring)
 * @param {string} [opts.installAnchor] DSH installation anchor (reserved)
 * @param {object} [opts.roles] main Host roles facade (global manager or main-scoped)
 * @param {object} [opts.studio] main Host studio facade
 * @param {object} [opts.contextEngine] main context engine created by lead
 * @param {() => object} [opts.getRecord] latest main record reader
 * @returns {{ dispose: () => Promise<void>, status: () => object, handles: object, rolePrompt: Function }}
 */
import path from 'node:path'
import { readJsonSafe } from './fs-utils.js'
import { policyOf, policyPatch } from './instance-policy.js'
import { readMainCompanions } from './companion-settings.js'
import { activeHubId, companionStatus } from './companion.js'
import { installToolGateBridge, normalizeGateSelection } from './tool-gate-bridge.js'
import { mountSpaceLedgerBridge, normalizeLedgerSelection } from './ledger-bridge.js'
import { installSessionHub, normalizeHubSelection } from './session-hub-bridge.js'
import {
  EXTERNAL_PRESET_SWAP_PLUGIN,
  installPresetSwapBridge,
  normalizePresetSelection,
} from './preset-swap-bridge.js'

const BRIDGE_FEATURES = Object.freeze(['gate', 'ledger', 'hub', 'preset'])
const RELOAD_FEATURES = Object.freeze(['gate', 'hub', 'preset', 'ledger', 'roles', 'flows', 'knowledge', 'preferences'])
const EXTERNAL_PLUGINS = Object.freeze({
  gate: 'dsh-int-tool-visibility-gate',
  preset: EXTERNAL_PRESET_SWAP_PLUGIN,
})

/** Keep in sync with the reader in instance-routes.js, without importing its heavy graph. */
function readMainRecordFile(mainHome) {
  if (typeof mainHome !== 'string' || !mainHome) return { id: 'main', name: 'Main', primaryDir: '', extraDirs: [], context: {} }
  const file = path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'main-instance.json')
  const saved = readJsonSafe(file, null)
  return {
    id: 'main', name: 'Main', primaryDir: '', extraDirs: [], context: saved?.context || {},
    ...(saved?.instancePolicy ? policyPatch({ id: 'main' }, saved.instancePolicy) : {}),
  }
}

const rowEnabled = row => row?.disabled !== true && row?.enabled !== false && row?.config?.enabled !== false

/**
 * Live/native plugin names on the main Host. Unlike the space bridge helper
 * (which only reads the `web` profile), the desktop main Host stores its
 * bundles in `profiles/desktop`; do not mix in a separate web profile. Let the live Loader override
 * bundle declarations (a disabled Loader row must win).
 */
function activePluginNames(ctx, mainHome) {
  const rows = new Map()
  if (typeof mainHome === 'string' && path.isAbsolute(mainHome)) {
    const doc = readJsonSafe(path.join(mainHome, 'profiles', 'desktop', 'package.json'), null)
    const bundles = doc?.dsh?.profile?.bundles
    if (Array.isArray(bundles)) for (const name of bundles) if (typeof name === 'string' && name) rows.set(name, true)
  }
  let loader
  try { loader = ctx?.get?.('loader', false) } catch { loader = undefined }
  if (!loader && ctx && Object.hasOwn(ctx, 'loader')) loader = ctx.loader
  if (typeof loader?.entries === 'function') {
    const seen = new Map()
    try {
      for (const entry of loader.entries()) {
        const opts = entry?.options ?? entry
        const name = opts?.name
        if (typeof name !== 'string' || !name) continue
        const fiber = entry?.fiber
        const liveFiber = fiber == null ? true : !(fiber.uid === null || fiber.state >= 3)
        const live = rowEnabled(entry) && rowEnabled(opts) && liveFiber
        // Multiple rows may refer to one plugin. One active row wins; an
        // explicitly disabled row overrides a bundle still present on disk.
        seen.set(name, live || seen.get(name) === true)
      }
      for (const [name, live] of seen) rows.set(name, live)
    } catch { /* A broken Loader view must not turn into a duplicate builtin. */ }
  } else {
    try {
      for (const runtime of ctx?.registry?.values?.() ?? []) {
        if (Array.from(runtime.fibers ?? []).some(f => f?.uid !== null && !(f?.state >= 3))) rows.set(runtime.name, true)
      }
    } catch { /* optional legacy view */ }
  }
  return rows
}

/**
 * Safe record handed to bridges. Main never has a project root of its own,
 * never carries space tool whitelists and never auto-initialises a ledger.
 */
function bridgeRecord(record) {
  const base = record && typeof record === 'object' ? record : {}
  return {
    id: 'main',
    name: typeof base.name === 'string' && base.name ? base.name : 'Main',
    primaryDir: '',
    extraDirs: [],
    ...(base.instancePolicy ? { instancePolicy: base.instancePolicy } : {}),
    // Intentionally never copied: allowedGroups, allowedLocalTools, plugins,
    // models, allowedSkills, primaryDir, extraDirs. Official main tools and
    // the official workspace directory stay untouched.
  }
}

const sameFeatures = (a, b, keys) => keys.every(k => a?.[k] === b?.[k])

export function installMainEnhancements(opts = {}) {
  const { ctx, mainHome, registry, installAnchor, studio, contextEngine } = opts || {}
  void registry
  void installAnchor
  const getRecord = typeof opts?.getRecord === 'function' ? opts.getRecord : () => readMainRecordFile(mainHome)

  const errors = []
  const addError = (feature, err) => {
    const message = String(err?.message || err || 'unknown error')
    if (!errors.some(e => e.feature === feature && e.message === message)) errors.push({ feature, message })
    try { ctx?.logger?.warn?.('[main-enhancements] %s: %s', feature, message) } catch {}
  }
  let readFailed = false
  function currentRecord() {
    try {
      const rec = getRecord()
      return rec && typeof rec === 'object' ? rec : { id: 'main', name: 'Main', primaryDir: '', extraDirs: [], context: {} }
    } catch (err) {
      readFailed = true
      addError('record', err)
      return { id: 'main', name: 'Main', primaryDir: '', extraDirs: [], context: {} }
    }
  }

  const initialRecord = currentRecord()
  const legacy = initialRecord?.instancePolicy == null
  // The settings page and reload baseline use the same verified desktop
  // selection. Never let a stale policy hide an existing native installation,
  // or claim that a newly installed but disabled provider is already running.
  const mainFeatures = record => {
    const policy=policyOf({...record,id:'main'})
    const features=readFailed ? {...policy.features,hub:'off',ledger:'off'} : readMainCompanions(mainHome,policy).features
    return {...features,roles:false,preferences:false}
  }
  const initialFeatures=mainFeatures(initialRecord)
  const intent=policyOf({...initialRecord,id:'main'}).features
  const applied = legacy ? null : {...initialFeatures}
  const liveFeatures = () => mainFeatures(currentRecord())

  let disposed = false
  let disposePromise = null

  // Public bridge states. Never keep handles inside the objects returned by
  // status(); handles are exposed separately for lead wiring only.
  const idleStatus = legacy ? 'legacy' : 'off'
  const states = {
    gate: { feature: 'gate', selection: 'off', provider: 'off', status: idleStatus, attached: false, legacy },
    ledger: { feature: 'ledger', selection: 'off', provider: 'off', status: idleStatus, attached: false, legacy },
    hub: { feature: 'hub', selection: 'off', provider: 'off', status: idleStatus, attached: false, legacy },
    preset: { feature: 'preset', selection: 'off', provider: 'off', status: idleStatus, attached: false, legacy },
  }
  const handles = { gate: null, ledger: null, hub: null, preset: null }
  let ledgerPromise = null
  let ledgerResult = null

  const rolePrompt = () => ''

  let externalNames = null

  function offState(feature, selection = 'off') {
    return {
      feature, selection, provider: selection === 'external' || selection === 'auto' ? selection : 'off',
      status: 'off', attached: false, legacy: false,
    }
  }

  function resolveProvider(feature, rawSelection) {
    const normalize = { gate: normalizeGateSelection, ledger: normalizeLedgerSelection, hub: normalizeHubSelection, preset: normalizePresetSelection }[feature]
    const selection = normalize(rawSelection)
    if (selection === 'off') return { action: 'off', state: offState(feature, 'off') }
    if (feature==='hub' || feature==='ledger') return {action:'mount',selection}
    if (externalNames === null) externalNames = activePluginNames(ctx, mainHome)
    const external = externalNames.get(EXTERNAL_PLUGINS[feature]) === true
    if (selection === 'external') {
      return {
        action: 'skip',
        state: {
          feature, selection, provider: 'external', status: external ? 'ready' : 'missing',
          attached: false, externalAlsoInstalled: false, legacy: false,
        },
      }
    }
    if (external) {
      // auto = external first; explicit builtin while external is active =
      // honest conflict, but NEVER a second builtin provider.
      return {
        action: 'skip',
        state: selection === 'auto'
          ? { feature, selection, provider: 'external', status: 'ready', attached: false, externalAlsoInstalled: false, legacy: false }
          : { feature, selection, provider: 'builtin', status: 'conflict', attached: false, externalAlsoInstalled: true, legacy: false, reason: 'external-provider-active' },
      }
    }
    return { action: 'mount', selection, state: null }
  }

  // ── gate ────────────────────────────────────────────────────────────────
  function mountGate(selection) {
    if (typeof mainHome !== 'string' || !path.isAbsolute(mainHome)) {
      states.gate = { feature: 'gate', selection, provider: 'builtin', status: 'missing', attached: false, legacy: false, reason: 'main-home-required' }
      return
    }
    try {
      const handle = installToolGateBridge({
        selection,
        ctx,
        mainHome,
        spaceHome: mainHome,
        getSpaceRecord: () => bridgeRecord(currentRecord()),
        getMcpCatalog: () => undefined,
        getFallbackConfiguredMcps: () => [],
      })
      handles.gate = handle
      Object.assign(states.gate, {
        selection: handle.selection, provider: handle.provider, status: handle.status,
        engineMode: handle.engineMode, externalGateDetected: Boolean(handle.externalGateDetected),
        l2Enforced: Boolean(handle.l2Enforced), builtinL3Active: Boolean(handle.builtinL3Active),
        attached: true, legacy: false,
      })
    } catch (err) {
      addError('gate', err)
      states.gate = { feature: 'gate', selection, provider: 'builtin', status: 'error', attached: false, legacy: false, error: String(err?.message || err) }
    }
  }

  // ── ledger ──────────────────────────────────────────────────────────────
  function mountLedger(selection) {
    states.ledger = {feature:'ledger',selection,provider:'external',status:'pending',attached:false,legacy:false}
    ledgerPromise = mountSpaceLedgerBridge({selection,ctx,spaceHome:mainHome,profile:'desktop'})
    ledgerPromise.then(res=>{
      ledgerResult=res
      if (disposed) { res.dispose(); return }
      handles.ledger=res
    }).catch(err=>{
      addError('ledger', err)
      states.ledger.status='error'
    })
  }

  // ── hub ─────────────────────────────────────────────────────────────────
  function mountHub(selection) {
    if (typeof mainHome !== 'string' || !path.isAbsolute(mainHome)) {
      states.hub = { feature: 'hub', selection, provider: 'external', status: 'missing', attached: false, legacy: false, reason: 'main-home-required' }
      return
    }
    try {
      const handle = installSessionHub({ ctx, spaceHome: mainHome, profile:'desktop', selection })
      handles.hub = handle
      Object.assign(states.hub, { selection, provider: 'external', status:'pending', legacy: false })
    } catch (err) {
      addError('hub', err)
      states.hub = { feature: 'hub', selection, provider: 'external', status: 'error', attached: false, legacy: false, error: String(err?.message || err) }
    }
  }

  // ── preset ──────────────────────────────────────────────────────────────
  function mountPreset(selection) {
    try {
      const handle = installPresetSwapBridge({
        selection,
        ctx,
        spaceHome: typeof mainHome === 'string' && path.isAbsolute(mainHome) ? mainHome : '',
        getSpaceRecord: () => bridgeRecord(currentRecord()),
        // No persistence here: installing the adapter must not rewrite the
        // official main profile. Lead can wire persistence explicitly.
        persistDefaultPreset: null,
      })
      handles.preset = handle
      Object.assign(states.preset, {
        selection: handle.selection, provider: handle.provider, status: handle.status,
        engineMode: handle.engineMode, externalSwapDetected: Boolean(handle.externalSwapDetected),
        attached: !handle.unavailable, legacy: false,
      })
    } catch (err) {
      addError('preset', err)
      states.preset = { feature: 'preset', selection, provider: 'builtin', status: 'error', attached: false, legacy: false, error: String(err?.message || err) }
    }
  }

  // Old records never opt into an enhancement here. Read-only observers for
  // verified native providers are independent of the normal opt-in bridges.
  for (const feature of BRIDGE_FEATURES) {
      const companion=feature==='hub' || feature==='ledger'
      if (legacy && !(companion && initialFeatures[feature]==='external')) continue
      // Retain diagnostics for a requested but unavailable package without
      // changing the effective feature choice or starting a fallback.
      const selected=companion && intent[feature]==='external' ? 'external' : initialFeatures[feature]
      const resolved = resolveProvider(feature, selected)
      if (resolved.action !== 'mount') {
        const st = resolved.state
        if (feature === 'gate') states.gate = st
        else if (feature === 'ledger') states.ledger = st
        else if (feature === 'hub') states.hub = st
        else states.preset = st
        continue
      }
      if (feature === 'gate') mountGate(resolved.selection)
      else if (feature === 'ledger') mountLedger(resolved.selection)
      else if (feature === 'hub') mountHub(resolved.selection)
      else mountPreset(resolved.selection)
  }

  // ── status ──────────────────────────────────────────────────────────────
  function liveBridgeState(feature,selected) {
    const st = states[feature]
    if (disposed) return { ...st, status:'disposed', attached: false }
    if ((feature==='hub' || feature==='ledger') && handles[feature]) {
      const live=handles[feature].snapshot()
      return {...st,...live,attached:live.status==='ready'}
    }
    // A native plugin may be installed or enabled after this adapter started.
    // Observe its loader state without installing a bridge or taking ownership.
    if ((feature==='hub' || feature==='ledger') && selected==='external' && st.selection==='off') {
      const live=companionStatus(ctx,mainHome,feature,'desktop')
      return {...st,...live,selection:'external',provider:'external',mode:'external',attached:live.status==='ready'}
    }
    if (st.attached && handles[feature]) {
      if (feature === 'gate') {
        try { return { ...st, status: handles.gate.status, provider: handles.gate.provider } } catch {}
      }
    }
    return { ...st }
  }

  function status() {
    const record = currentRecord()
    const features = mainFeatures(record)
    const contextEnabled = typeof contextEngine?.isContextEnabled === 'function'
      ? Boolean(contextEngine.isContextEnabled())
      : (legacy ? false : features.context === true)
    const ledger=liveBridgeState('ledger',features.ledger), hub=liveBridgeState('hub',features.hub)
    const workbenchEnabled = features.knowledge === true || features.flows === true
    const needsReload = !disposed && !sameFeatures(initialFeatures, features, RELOAD_FEATURES)
    const offOrLegacy = (key, extra = {}) => ({
      feature: key, enabled: features[key] === true, attached: false, legacy,
      status: legacy ? 'legacy' : (features[key] === true ? (extra.status || 'enabled') : 'off'), ...extra,
    })
    return {
      ok: true,
      mode: 'main',
      legacy,
      disposed,
      readFailed,
      features,
      applied,
      needsReload,
      guide: {
        feature: 'guide', enabled: features.guide === true, attached: false, legacy,
        status: legacy ? 'legacy' : (features.guide === true ? 'on' : 'off'),
        handledBy: 'existing-wiring',
      },
      context: {
        feature: 'context', enabled: contextEnabled,
        attached: disposed ? false : Boolean(contextEngine),
        status: disposed ? 'disposed' : (legacy ? 'legacy' : (!contextEngine ? 'missing' : (contextEnabled ? 'active' : 'read-only'))),
        readOnly: !contextEnabled,
        engine: Boolean(contextEngine),
        legacy,
      },
      gate: liveBridgeState('gate'),
      ledger, hub,
      preset: liveBridgeState('preset'),
      roles: offOrLegacy('roles',{available:false}),
      preferences: offOrLegacy('preferences', { available:false }),
      knowledge: offOrLegacy('knowledge', { providedBy: 'studio' }),
      flows: offOrLegacy('flows', { providedBy: 'studio' }),
      workbench: { provided: Boolean(studio), enabled: !legacy && workbenchEnabled },
      installed: {
        gate: Boolean(states.gate.attached && !disposed),
        ledger: ledger.attached,
        hub: hub.attached,
        preset: Boolean(states.preset.attached && !disposed),
      },
      errors: errors.map(e => ({ ...e })),
    }
  }

  // ── dispose ─────────────────────────────────────────────────────────────
  function dispose() {
    if (disposePromise) return disposePromise
    disposed = true
    disposePromise = (async () => {
      // Reverse attach order. Context engine, studio and roles lifecycle are
      // owned by lead and are never disposed here.
      try { await handles.preset?.dispose?.() } catch {}
      try { await handles.hub?.dispose?.() } catch {}
      if (ledgerResult && handles.ledger) { try { await handles.ledger.dispose?.() } catch {} }
      else if (ledgerPromise) {
        try {
          const res = await ledgerPromise
          // The .then handler above disposes a late result when `disposed`
          // was already true; nothing to do here.
          void res
        } catch {}
      }
      try { handles.gate?.dispose?.() } catch {}
      for (const key of BRIDGE_FEATURES) states[key] = { ...states[key], attached: false }
      states.ledger = { ...states.ledger, status: states.ledger.status === 'pending' ? 'disposed' : states.ledger.status }
    })()
    return disposePromise
  }

  // `getRolePrompt` is an alias so lead can pass it straight to the main
  // context engine: (sid, terms) => mainEnh.getRolePrompt(sid, terms).
  function hubStatus() {
    const late=!disposed && !readFailed && !handles.hub && activeHubId(mainHome,'desktop')
    return liveBridgeState('hub',late?'external':undefined)
  }
  return { dispose, status, handles, hubStatus, rolePrompt, getRolePrompt: rolePrompt, get features() { return liveFeatures() } }
}

export default installMainEnhancements
