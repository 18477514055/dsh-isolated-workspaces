function ResourceCenterPanel(props) {
  'use strict'

  var MODES = ['shared', 'scoped', 'independent']
  var KINDS = ['plugin', 'mcp', 'skill', 'tool', 'model', 'preset', 'prompt']
  // Honest base tiers. A pool-owned MCP may add scoped only when its row
  // explicitly advertises it after backend protocol verification. Plugin
  // allowlists are compatibility imports, never same-runtime isolation.
  var KIND_MODES = {
    plugin: ['shared', 'independent'],
    mcp: ['shared', 'independent'],
    skill: ['shared', 'independent'],
    tool: ['shared', 'independent'],
    model: ['shared', 'independent'],
    preset: ['shared', 'independent'],
    prompt: ['shared', 'independent'],
  }

  var RC_CSS = [
    '.rc-root{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-content:start}',
    '.rc-root .rc-head{gap:12px;align-items:flex-start}',
    '.rc-root .rc-head h2{font-size:22px}',
    '.rc-root .rc-context{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '.rc-root .rc-tabs{display:flex;flex-wrap:wrap;gap:6px;padding-bottom:8px;border-bottom:1px solid var(--hall-line,rgba(148,163,184,.2))}',
    '.rc-root .rc-tabs button{border-radius:7px}',
    '.rc-root .rc-filters{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px}',
    '.rc-root .rc-field{display:grid;gap:4px;flex:1 1 170px;min-width:0;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-search{flex:2 1 240px}',
    '.rc-root .rc-filters .dshws-input,.rc-root .rc-filters .dshws-select{width:100%;box-sizing:border-box}',
    '.rc-root .rc-summary{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12px}',
    '.rc-root .rc-feedback{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:baseline}',
    '.rc-root .rc-reload{font-weight:600}',
    '.rc-root .rc-load-error{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}',
    '.rc-root .rc-list{display:grid;gap:10px}',
    '.rc-root .rc-list-inner{display:grid;gap:10px}',
    '.rc-root .rc-group{display:grid;gap:8px}',
    '.rc-root .rc-group-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px}',
    '.rc-root .rc-group-title{font-size:13.5px;font-weight:600;margin:2px 0 0;color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-item{display:grid;gap:10px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.rc-root .rc-item-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:10px 16px}',
    '.rc-root .rc-item-title{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;flex:1 1 280px;min-width:0}',
    '.rc-root .rc-item-title h3{font-size:14.5px;font-weight:600;margin:0;overflow-wrap:anywhere}',
    '.rc-root .rc-meta{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-meta code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);overflow-wrap:anywhere}',
    '.rc-root .rc-desc{margin:0;font-size:12.5px;line-height:1.55;color:var(--hall-muted,#9ca3af);overflow-wrap:anywhere}',
    '.rc-root .rc-pill{display:inline-flex;align-items:center;max-width:100%;padding:1px 8px;border-radius:999px;border:1px solid var(--hall-line,rgba(148,163,184,.22));font-size:11.5px;font-weight:500;line-height:1.55;white-space:normal;overflow-wrap:anywhere}',
    '.rc-root .rc-pill[data-tone="ok"]{color:var(--hall-text,#f3f4f6);background:var(--hall-success,rgba(22,163,74,.12))}',
    '.rc-root .rc-pill[data-tone="accent"]{color:var(--hall-text,#f3f4f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.rc-root .rc-pill[data-tone="warn"]{color:var(--hall-text,#f3f4f6);background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.rc-root .rc-pill[data-tone="bad"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.rc-root .rc-pill[data-tone="muted"]{color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '.rc-root .rc-row-actions{flex:1 1 100%}',
    '.rc-root .rc-bindings{display:grid;gap:8px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.rc-root .rc-bindings-head{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600}',
    '.rc-root .rc-binding{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:8px 10px;border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-binding-info{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;flex:1 1 280px;min-width:0;font-size:12.5px}',
    '.rc-root .rc-bind-mode{color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-editor{display:grid;gap:10px;padding:12px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-editor h3{font-size:13.5px;font-weight:600;margin:0}',
    '.rc-root .rc-editor-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:10px;align-items:end}',
    '.rc-root .rc-editor label.rc-field{display:grid;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-mode-field{border:0;margin:0;padding:0;min-width:0}',
    '.rc-root .rc-mode-field legend{padding:0;margin-bottom:6px;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-mode-list{display:grid;gap:6px}',
    '.rc-root .rc-editor label.rc-mode{display:flex;align-items:flex-start;gap:8px;min-height:0;padding:8px 10px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:7px;background:var(--hall-surface,#161922);cursor:pointer;flex-wrap:nowrap}',
    '.rc-root .rc-editor label.rc-mode[data-checked="true"]{border-color:var(--hall-ring,#3b82f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.rc-root .rc-editor label.rc-mode[data-disabled="true"]{opacity:.6;cursor:not-allowed}',
    '.rc-root .rc-editor label.rc-mode input{margin-top:3px}',
    '.rc-root .rc-mode-body{display:grid;gap:2px;min-width:0}',
    '.rc-root .rc-mode-body strong{font-size:12.5px;font-weight:600}',
    '.rc-root .rc-mode-body span{font-size:12px;line-height:1.5}',
    '.rc-root .rc-impact{display:grid;gap:3px;font-size:12px;line-height:1.5;padding:8px 10px;border-radius:7px;background:var(--hall-selection,rgba(59,130,246,.12));color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-confirm{display:grid;gap:8px;padding:10px 12px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));font-size:12.5px;line-height:1.55}',
    '.rc-root .rc-confirm p{margin:0}',
    '.rc-root .rc-warn{display:block;font-size:12px;line-height:1.5;color:var(--hall-text,#f3f4f6);padding:4px 8px;border-radius:6px;background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.rc-root .rc-form{display:grid;gap:10px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922)}',
    '.rc-root .rc-form h3{font-size:13.5px;font-weight:600;margin:0}',
    '.rc-root .rc-form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr));gap:10px}',
    '.rc-root .rc-help{font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-help ul{margin:4px 0 0;padding-inline-start:20px;display:grid;gap:4px}',
    '.rc-root .rc-help strong{color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-empty{padding:18px;border:1px dashed var(--hall-line,rgba(148,163,184,.24));border-radius:10px;font-size:12.5px;color:var(--hall-muted,#9ca3af);text-align:center}',
    '.rc-root .rc-connectors{display:grid;gap:8px;padding:12px 14px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922)}',
    '.rc-root .rc-connectors h3{font-size:13.5px;font-weight:600;margin:0}',
    '.rc-root .rc-connector{display:grid;gap:6px;padding:8px 10px;border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-connector-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}',
    '.rc-root .rc-versions{display:grid;gap:8px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.rc-root .rc-versions-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;font-size:12.5px;font-weight:600}',
    '.rc-root .rc-version{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:8px 10px;border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-version-info{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;flex:1 1 260px;min-width:0;font-size:12.5px}',
    '.rc-root .rc-pending{display:grid;gap:6px;padding:8px 10px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));font-size:12.5px}',
    '.rc-root .rc-migration{display:grid;gap:6px;padding:8px 10px;border-radius:8px;background:var(--hall-surface,#161922);border:1px dashed var(--hall-line,rgba(148,163,184,.28))}',
    '.rc-root .rc-migration-item{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px;font-size:12.5px}',
    '.rc-root .rc-ack{display:flex;align-items:flex-start;gap:8px;font-size:12.5px;line-height:1.5;color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-ack input{margin-top:3px}',
    '.rc-root textarea.rc-args{width:100%;box-sizing:border-box;min-height:64px;resize:vertical;font:12px/1.5 var(--hall-mono,Consolas,monospace)}',
    '.rc-root .rc-note{font-size:12px;line-height:1.5;color:var(--hall-muted,#9ca3af);margin:0}',
    '.rc-root .rc-sync-guide{font-size:12px;line-height:1.5;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '@media (max-width:620px){.rc-root .rc-item{padding:12px}.rc-root .rc-row-actions .dshws-btn{flex:1 1 auto}.rc-root .rc-editor{padding:10px}}',
    '@media (prefers-reduced-motion:reduce){.rc-root *{transition:none!important}}',
  ].join('\n')

  function listSpaces(input) {
    var out = []
    function push(id, name, source) {
      if (id === undefined || id === null) return
      var key = String(id)
      if (!key) return
      var item = { id: key, name: typeof name === 'string' && name ? name : key }
      if (source && source.archived === true) item.archived = true
      if (source && (source.isolationMode === 'isolated' || source.isolationMode === 'normal')) item.isolationMode = source.isolationMode
      out.push(item)
    }
    if (Array.isArray(input)) {
      for (var i = 0; i < input.length; i++) {
        var item = input[i]
        if (!item) continue
        if (typeof item === 'string') push(item, item)
        else if (typeof item === 'object') push(item.id !== undefined ? item.id : item.spaceId, item.name || item.spaceName || item.title, item)
      }
    } else if (input && typeof input === 'object') {
      var keys = Object.keys(input)
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k], value = input[key]
        if (value && typeof value === 'object') push(value.id !== undefined ? value.id : key, value.name || value.spaceName || value.title || key, value)
        else if (typeof value === 'string') push(key, value)
        else push(key, key)
      }
    }
    return out
  }

  function initialDraft() {
    return {
      transport: 'stdio', name: '', version: '', description: '', visibility: 'private',
      command: '', args: '', url: '', ack: false, scopedProtocol: false,
    }
  }

    var safeProps = props || {}
    var requestRef = React.useRef(safeProps.request)
    requestRef.current = safeProps.request
    var onChangedRef = React.useRef(safeProps.onChanged)
    onChangedRef.current = safeProps.onChanged
    var spaceId = safeProps.spaceId ? String(safeProps.spaceId) : ''
    const inlineMcp = !!spaceId && safeProps.inlineMcp === true
    var tr = roleText

    var rowsState = React.useState([]), rows = rowsState[0], setRows = rowsState[1]
    var connectorsState = React.useState([]), connectors = connectorsState[0], setConnectors = connectorsState[1]
    var serverSpacesState = React.useState([]), serverSpaces = serverSpacesState[0], setServerSpaces = serverSpacesState[1]
    var loadedState = React.useState(false), loaded = loadedState[0], setLoaded = loadedState[1]
    var loadingState = React.useState(true), loading = loadingState[0], setLoading = loadingState[1]
    var loadErrorState = React.useState(''), loadError = loadErrorState[0], setLoadError = loadErrorState[1]
    var viewState = React.useState('pool'), view = viewState[0], setView = viewState[1]
    const [originFilter,setOriginFilter]=React.useState('all')
    const [statusFilter,setStatusFilter]=React.useState('all')
    const [attachedTo,setAttachedTo]=React.useState('')
    const [sortMode,setSortMode]=React.useState('default')
    const searchField=React.useRef(null)
    const [poolBrowseKind,setPoolBrowseKind]=React.useState('')
    const [actionRow,setActionRow]=React.useState('')
    const [actionTarget,setActionTarget]=React.useState('')
    const [following,setFollowing]=React.useState(null)
    const [followChoice,chooseFollow]=React.useState(null)
    const [followMessage,showFollowMessage]=React.useState(null)
    var queryState = React.useState(''), query = queryState[0], setQuery = queryState[1]
    var sourceFilterState = React.useState('all'), sourceFilter = sourceFilterState[0], setSourceFilter = sourceFilterState[1]
    var kindFilterState = React.useState('all'), kindFilter = kindFilterState[0], setKindFilter = kindFilterState[1]
    var busyState = React.useState(''), busy = busyState[0], setBusy = busyState[1]
    var feedbackState = React.useState(null), feedback = feedbackState[0], setFeedback = feedbackState[1]
    var editorState = React.useState(null), editor = editorState[0], setEditor = editorState[1]
    var confirmState = React.useState(null), confirm = confirmState[0], setConfirm = confirmState[1]
    var addingState = React.useState(false), adding = addingState[0], setAdding = addingState[1]
    var addDraftState = React.useState(initialDraft), addDraft = addDraftState[0], setAddDraft = addDraftState[1]
    var addErrorState = React.useState(''), addError = addErrorState[0], setAddError = addErrorState[1]
    var poolOpenState = React.useState(false), poolOpen = poolOpenState[0]
    var poolRevision = React.useRef(0), poolPending = React.useRef(null)
    function setPoolOpen(next) { discardPoolPlan(); poolOpenState[1](next) }
    var poolTabState = React.useState('online'), poolTab = poolTabState[0], setPoolTab = poolTabState[1]
    var poolKindState = React.useState('mcp'), poolKind = poolKindState[0], setPoolKind = poolKindState[1]
    var poolSourceState = React.useState(''), poolSource = poolSourceState[0], setPoolSource = poolSourceState[1]
    var poolQueryState = React.useState(''), poolQuery = poolQueryState[0], setPoolQuery = poolQueryState[1]
    var poolPathState = React.useState(''), poolPath = poolPathState[0], setPoolPath = poolPathState[1]
    var poolNameState = React.useState(''), poolName = poolNameState[0], setPoolName = poolNameState[1]
    var poolVersionState = React.useState(''), poolVersion = poolVersionState[0], setPoolVersion = poolVersionState[1]
    var poolDescState = React.useState(''), poolDesc = poolDescState[0], setPoolDesc = poolDescState[1]
    var poolBinState = React.useState(''), poolBin = poolBinState[0], setPoolBin = poolBinState[1]
    var poolArgsState = React.useState(''), poolArgs = poolArgsState[0], setPoolArgs = poolArgsState[1]
    var poolCwdState = React.useState(''), poolCwd = poolCwdState[0], setPoolCwd = poolCwdState[1]
    var poolModeState = React.useState('copy'), poolMode = poolModeState[0], setPoolMode = poolModeState[1]
    var poolLocalPathState = React.useState(''), poolLocalPath = poolLocalPathState[0], setPoolLocalPath = poolLocalPathState[1]
    var poolPasteState = React.useState(''), poolPaste = poolPasteState[0], setPoolPaste = poolPasteState[1]
    var poolInstallDepsState = React.useState(false), poolInstallDeps = poolInstallDepsState[0], setPoolInstallDeps = poolInstallDepsState[1]
    var poolTransportState = React.useState('stdio'), poolTransport = poolTransportState[0], setPoolTransport = poolTransportState[1]
    var poolCmdState = React.useState(''), poolCmd = poolCmdState[0], setPoolCmd = poolCmdState[1]
    var poolUrlState = React.useState(''), poolUrl = poolUrlState[0], setPoolUrl = poolUrlState[1]
    var poolScopedState = React.useState(false), poolScoped = poolScopedState[0], setPoolScoped = poolScopedState[1]
    var poolOAuthOnState = React.useState(false), poolOAuthOn = poolOAuthOnState[0], setPoolOAuthOn = poolOAuthOnState[1]
    var poolOAuthClientIdState = React.useState(''), poolOAuthClientId = poolOAuthClientIdState[0], setPoolOAuthClientId = poolOAuthClientIdState[1]
    var poolOAuthScopeState = React.useState(''), poolOAuthScope = poolOAuthScopeState[0], setPoolOAuthScope = poolOAuthScopeState[1]
    var poolOAuthPortState = React.useState(''), poolOAuthPort = poolOAuthPortState[0], setPoolOAuthPort = poolOAuthPortState[1]
    const [poolSearchRows,setPoolSearchRows]=React.useState(null)
    const [poolLimit,setPoolLimit]=React.useState(8)
    const [healthOpen,setHealthOpen]=React.useState(false)
    const [poolPages,setPoolPages]=React.useState({page:1,more:false})
    const [releases,setReleases]=React.useState(null)
    var poolPreviewState = React.useState(null), poolPreview = poolPreviewState[0], setPoolPreview = poolPreviewState[1]
    var poolMsgState = React.useState(null), poolMsg = poolMsgState[0], setPoolMsg = poolMsgState[1]
    var poolConflictState = React.useState(null), poolConflict = poolConflictState[0], setPoolConflict = poolConflictState[1]
    var poolBusyState = React.useState(''), poolBusy = poolBusyState[0], setPoolBusy = poolBusyState[1]
    var secretRowState = React.useState(null), secretRow = secretRowState[0], setSecretRow = secretRowState[1]
    var secretTypeState = React.useState('env'), secretType = secretTypeState[0], setSecretType = secretTypeState[1]
    var secretKeyState = React.useState(''), secretKey = secretKeyState[0], setSecretKey = secretKeyState[1]
    var secretValState = React.useState(''), secretVal = secretValState[0], setSecretVal = secretValState[1]
    var manifestJsonState = React.useState(''), manifestJson = manifestJsonState[0], setManifestJson = manifestJsonState[1]

    var alive = React.useRef(true)
    var sequence = React.useRef(0)
    var lock = React.useRef(false)

    React.useEffect(function () {
      alive.current = true
      return function () { alive.current = false; sequence.current++ }
    }, [])

    var load = React.useCallback(async function (options) {
      var quiet = !!(options && options.quiet)
      var token = ++sequence.current
      if (!quiet) setLoading(true)
      var req = requestRef.current
      if (typeof req !== 'function') {
        if (alive.current) {
          setLoadError(roleText('缺少请求函数，无法读取资源清单。', 'Request function is unavailable. The resource list cannot be loaded.'))
          setLoading(false)
        }
        return false
      }
      try {
        var res = await req('/resource-center')
        if (!alive.current || token !== sequence.current) return false
        if (!res || res.ok === false || !Array.isArray(res.rows)) {
          setLoadError((res && typeof res.error === 'string' && res.error) || roleText('资源清单响应无效，请重试。', 'The resource list response was invalid. Try again.'))
          setLoading(false)
          return false
        }
        setRows(res.rows.filter(function (row) { return row && typeof row === 'object' && row.pluginGroup!=='builtin' }))
        setFollowing(res.follow||null);chooseFollow(null)
        setConnectors(Array.isArray(res.connectors) ? res.connectors.filter(function (item) {
          return item && typeof item === 'object' && !Array.isArray(item)
        }) : [])
        setServerSpaces(listSpaces(res.spaces))
        setLoaded(true)
        setLoadError('')
        setLoading(false)
        return true
      } catch (e) {
        if (!alive.current || token !== sequence.current) return false
        setLoadError((e && typeof e.message === 'string' && e.message) || roleText('无法读取资源清单，请重试。', 'Could not load the resource list. Try again.'))
        setLoading(false)
        return false
      }
    }, [])

    React.useEffect(function () {
      setEditor(null)
      setConfirm(null)
      setFeedback(null)
      setLoaded(false)
      setLoadError('')
      setLoading(true)
      setRows([]);setServerSpaces([]);setAttachedTo('')
      setConnectors([])
      void load()
    }, [load, spaceId])

    function errorText(e, fallback) {
      if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
      if (typeof e === 'string' && e) return e
      return fallback
    }

    async function manualRefresh() {
      if (lock.current) return
      lock.current = true
      setBusy('refresh')
      setActionRow('');showFollowMessage(null)
      setConfirm(null)
      setEditor(null)
      setFeedback(null)
      try { await load() }
      finally {
        lock.current = false
        if (alive.current) setBusy('')
      }
    }

    async function runAction(payload, options) {
      if (lock.current) return
      lock.current = true
      setBusy(payload.action)
      setActionRow(String(payload.id||''))
      setActionTarget(payload.action)
      setFeedback(null)
      var opts = options || {}
      let interruptPrompt = null
      try {
        var req = requestRef.current
        if (typeof req !== 'function') throw new Error(tr('缺少请求函数。', 'Request function is unavailable.'))
        var res = await req('/resource-center', payload)
        if (!alive.current) return
        if (!res || res.ok !== true) {
          if (res?.code === 'mcp-in-flight' && res.needsConfirmation && !payload.interrupt) {
            const item = rows.find(r => r.id === payload.id)
            const scope = payload.targetId ? targetName(payload.targetId) : tr('整个共享服务','the entire shared service')
            const consequence = payload.action === 'remove-all' && item ? removalLabel(item) :
              payload.action === 'unbind' ? tr('仅解除接入','Detach only') : payload.action === 'bind' ? tr('切换接入方式','Switch attachment') : tr('立即停用','Disable now')
            interruptPrompt = {anchor:String(payload.id || 'source:'+payload.sourceId),payload:{...payload,interrupt:true},opts,
              text: [item?.name || sourceLabel(payload.sourceId),scope,consequence].join(' · ') + tr('。将中断 '+res.inFlight+' 个正在进行的调用，且不会重发。继续吗？',' — interrupt '+res.inFlight+' running call(s) without replay?')}
            return
          }
          setFeedback({ kind: 'error', text: (res && typeof res.error === 'string' && res.error) || opts.fail || tr('操作未完成，请重试。', 'The operation did not complete. Try again.') })
          return
        }
        var needsReload = res.needsReload === true
        var message = (typeof res.message === 'string' && res.message) || opts.done || tr('操作已提交。', 'Submitted.')
        if (payload.action==='reconnect' || payload.action==='test') {
          const parts=[]
          if(Array.isArray(res.reconnected) && res.reconnected.length) parts.push(tr('已重连：','Reconnected: ')+res.reconnected.map(targetName).join(', '))
          if(Array.isArray(res.manual) && res.manual.length) parts.push(tr('需手动处理：','Manual action: ')+res.manual.map(targetName).join(', '))
          if(Array.isArray(res.skipped) && res.skipped.length) parts.push(tr('已跳过：','Skipped: ')+res.skipped.length)
          if(Number.isInteger(res.toolCount)) parts.push(tr('工具数：','Tools: ')+res.toolCount)
          if(!res.message && !parts.length && res.reachable===true) message=tr('来源可达，未报告接入端重连结果。','Source reachable. No attachment reconnection was reported.')
          if(parts.length)message=[res.message,...parts].filter(Boolean).join(' · ')
        }
        if (res.deferred === true) message += tr(' 已排队，将在引用它的实例空闲后生效。', ' Queued; it applies once attached instances are idle.')
        setFeedback({
          kind: 'status', text: message, needsReload: needsReload,
          degraded: res.degraded === true || opts.degraded === true,
        })
        if (opts.resetAdd) {
          setAdding(false)
          setAddDraft(initialDraft())
          setAddError('')
        }
        setEditor(null)
        var changed = onChangedRef.current
        if (typeof changed === 'function') changed(res)
        await load({ quiet: true })
      } catch (e) {
        if (alive.current) setFeedback({ kind: 'error', text: errorText(e, tr('请求失败，请重试。', 'The request failed. Try again.')) })
      } finally {
        lock.current = false
        if (alive.current) { setBusy(''); setConfirm(interruptPrompt) }
      }
    }

    function askConfirm(anchor, payload, text, options) {
      if (lock.current) return
      setConfirm({ anchor: anchor, payload: payload, text: text, opts: options || {} })
    }

    function srcOf(row) {
      return typeof row.sourceId === 'string' && row.sourceId ? row.sourceId : 'unknown'
    }

    function kindLabel(kind) {
      var labels = {
        plugin: tr('插件', 'Plugin'), mcp: tr('MCP 连接器', 'MCP server'), skill: tr('技能', 'Skill'),
        tool: tr('轻量工具', 'JavaScript tool'), model: tr('模型', 'Model'), preset: tr('预设', 'Preset'),
        prompt: tr('提示词方案', 'Prompt'),
      }
      return Object.prototype.hasOwnProperty.call(labels, kind) ? labels[kind] : String(kind || tr('未知类型', 'Unknown kind'))
    }

    function isCompatibilityWhitelist(row, mode) {
      return !!(row && row.kind === 'plugin' && (mode === 'shared' || mode === 'scoped'))
    }

    function modeLabel(mode, row) {
      if (mode === 'shared') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入（目标实例白名单）', 'Compatibility import (target allowlist)')
        return tr('完全共享', 'Full sharing')
      }
      if (mode === 'scoped') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入（目标实例白名单）', 'Compatibility import (target allowlist)')
        if (row && !isPoolScopedMcp(row)) return tr('旧版 scoped（未验证）', 'Legacy scoped (unverified)')
        return tr('实例共享（配置分开）', 'Instance sharing (separate config)')
      }
      if (mode === 'independent') return tr('独立副本', 'Separate copy')
      return String(mode || tr('未选择档位', 'No mode selected'))
    }

    function modeDescription(mode, row) {
      if (mode === 'shared') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入：各实例各自加载插件。同源联接可双向跟随官方设置，不含凭据、权限、端口及业务记录。', 'Compatibility import: each instance loads its own runtime. Linked copies can follow eligible settings, excluding credentials, permissions, ports and user data.')
        return tr('共享运行服务，可能共用缓存、登录身份与额度。仅明确共用的配置会联动。', 'Share the running service and potentially its cache, identity and quota. Only explicitly shared settings propagate.')
      }
      if (mode === 'scoped') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入：旧版 scoped 只把插件名写入目标实例白名单，由目标实例自己的进程加载，不复制来源配置；这不是同进程配置隔离。', 'Compatibility import: legacy scoped only adds the plugin name to the target instance allowlist; the target instance loads it in its own runtime. It copies no source configuration and is not same-runtime configuration isolation.')
        if (row && !isPoolScopedMcp(row)) return tr('此档只适用于公共池自有、经协议验证并显式声明支持的 MCP；当前资源不能作为同进程分实例档。', 'This tier is only for pool-owned MCP servers with verified protocol support; this resource cannot use same-runtime per-instance sharing.')
        return tr('实例共享（同进程、配置与身份分开）：仅对公共池自有且经协议验证声明支持的 MCP 可用；每个实例使用自己的身份与可选配置，实际隔离范围由该 MCP 服务端决定。', 'Instance sharing (same runtime, separate config and identity): only for pool-owned MCP servers with verified protocol support. Each instance uses its own identity and optional configuration; the MCP server decides what is isolated.')
      }
      if (mode === 'independent') return tr('独立副本：仅复制版本，配置与数据空白起步；不复制现有配置、凭据或业务记录。', 'Separate copy: version only; configuration and data start empty. Existing configuration, credentials and records are not copied.')
      return ''
    }

    function modeWarningText(row, mode) {
      if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入：各自运行，同一来源的可共享设置可双向联动；独立副本不跟随。', 'Compatibility import warning: not same-runtime full sharing or isolated configuration. Linked copies may sync eligible settings; independent copies do not.')
      if (mode === 'scoped' && row && !isPoolScopedMcp(row)) return tr('旧版 scoped 未经验证，不能当作同进程分实例档；仅按兼容记录展示。', 'Legacy scoped is unverified and is not the same-runtime per-instance tier; it is shown only as a legacy record.')
      return ''
    }

    function statusInfo(status) {
      if (status === undefined || status === null || status === '') return { text: tr('状态未报告', 'Status not reported'), tone: 'muted' }
      if (typeof status === 'object') {
        if (typeof status.label === 'string' && status.label.trim()) {
          return { text: status.label, tone: status.online === true ? 'ok' : status.online === false ? 'warn' : 'muted' }
        }
        if (typeof status.online === 'boolean') {
          return { text: status.online ? tr('在线', 'Online') : tr('离线', 'Offline'), tone: status.online ? 'ok' : 'warn' }
        }
        status = status.state !== undefined ? status.state : (status.status !== undefined ? status.status : status.code)
        if (status === undefined || status === null || status === '') return { text: tr('状态未报告', 'Status not reported'), tone: 'muted' }
      }
      var raw = String(status)
      var key = raw.toLowerCase()
      if (key === 'available') return { text: tr('可用', 'Available'), tone: 'ok' }
      if (key === 'active') return { text: tr('生效中', 'Active'), tone: 'ok' }
      if (key === 'online' || key === 'connected') return { text: tr('在线', 'Online'), tone: 'ok' }
      if (key === 'ready') return { text: tr('就绪', 'Ready'), tone: 'ok' }
      if (key === 'running') return { text: tr('运行中', 'Running'), tone: 'ok' }
      if (key === 'ok') return { text: tr('正常', 'OK'), tone: 'ok' }
      if (key === 'offline' || key === 'disconnected' || key === 'stopped') return { text: tr('离线', 'Offline'), tone: 'warn' }
      if (key === 'paused' || key === 'suspended') return { text: tr('已暂停', 'Paused'), tone: 'warn' }
      if (key === 'pending' || key === 'connecting' || key === 'starting') return { text: tr('连接中', 'Connecting'), tone: 'warn' }
      if (key === 'disabled') return { text: tr('已停用', 'Disabled'), tone: 'muted' }
      if (key === 'off' || key === 'closed') return { text: tr('已关闭', 'Off'), tone: 'warn' }
      if (key === 'manual' || key === 'manual-recovery') return { text: tr('需手动恢复', 'Manual recovery needed'), tone: 'warn' }
      if (key === 'conflict') return { text: tr('名称冲突', 'Name conflict'), tone: 'bad' }
      if (key === 'unsupported') return { text: tr('能力不支持', 'Unsupported'), tone: 'bad' }
      if (key === 'blocked') return { text: tr('被阻止', 'Blocked'), tone: 'warn' }
      if (['error', 'failed', 'fault', 'unhealthy'].indexOf(key) !== -1) return { text: tr('异常', 'Error'), tone: 'bad' }
      if (['degraded', 'limited', 'partial'].indexOf(key) !== -1) return { text: tr('受限', 'Degraded'), tone: 'warn' }
      if (['unknown', 'unreported'].indexOf(key) !== -1) return { text: tr('未知', 'Unknown'), tone: 'muted' }
      return { text: raw, tone: 'muted' }
    }

    var spaceMap = new Map()
    function addSpace(space) {
      if (!space || !space.id) return
      var id = String(space.id)
      if (!spaceMap.has(id)) {
        var item = { id: id, name: space.name || id }
        if (space.archived === true) item.archived = true
        if (space.isolationMode === 'isolated' || space.isolationMode === 'normal') item.isolationMode = space.isolationMode
        spaceMap.set(id, item)
      }
    }
    addSpace({ id: 'main', name: tr('主界面', 'Main') })
    var propSpaces = listSpaces(safeProps.spaces)
    for (var ps = 0; ps < propSpaces.length; ps++) addSpace(propSpaces[ps])
    for (var ss = 0; ss < serverSpaces.length; ss++) addSpace(serverSpaces[ss])
    if (spaceId) addSpace({ id: spaceId, name: spaceId })

    // The selector, impact text and confirmation must distinguish namesakes.
    const spaceNames=new Map()
    for(const {name} of spaceMap.values())spaceNames.set(name,(spaceNames.get(name)||0)+1)
    for(const item of spaceMap.values())if(spaceNames.get(item.name)>1)item.name+=' ('+item.id+')'

    var targetOptions = []
    spaceMap.forEach(function (space) { if (space.id !== 'pool' && space.archived !== true) targetOptions.push(space) })
    if (!targetOptions.length) targetOptions.push({ id: 'main', name: tr('主界面', 'Main') })

    function targetName(id) {
      var key = String(id === undefined || id === null ? '' : id)
      var found = spaceMap.get(key)
      if (found) return found.name
      if (key === 'main') return tr('主界面', 'Main')
      if (key === 'pool') return tr('公共池', 'Public pool')
      return key || tr('未知实例', 'Unknown instance')
    }

    function sourceLabel(id) {
      var key = id === undefined || id === null ? '' : String(id)
      if (key === 'main') return tr('主界面', 'Main')
      if (key === 'pool') return tr('公共池', 'Public pool')
      if (!key || key === 'unknown') return tr('未知来源', 'Unknown source')
      var found = spaceMap.get(key)
      return found ? found.name : key
    }

    var sourceOptions = [
      { id: 'all', label: tr('全部实例与公共池', 'All instances and pool') },
      { id: 'pool', label: sourceLabel('pool') },
      { id: 'main', label: sourceLabel('main') },
    ]
    var knownSources = { all: true, pool: true, main: true }
    spaceMap.forEach(function (space, id) {
      if (space.archived === true) return
      if (!knownSources[id] && id !== 'pool') {
        knownSources[id] = true
        sourceOptions.push({ id: id, label: space.name })
      }
    })
    for (var sr = 0; sr < rows.length; sr++) {
      var sid = srcOf(rows[sr])
      if (sid !== 'unknown' && !knownSources[sid]) {
        knownSources[sid] = true
        sourceOptions.push({ id: sid, label: sourceLabel(sid) })
      }
    }
    var filterSources = view === 'spaces' ? sourceOptions.filter(function (o) { return o.id !== 'pool' }) : sourceOptions
    if (sourceFilter !== 'all' && !filterSources.some(function (o) { return o.id === sourceFilter })) {
      filterSources = filterSources.concat([{ id: sourceFilter, label: sourceLabel(sourceFilter) }])
    }

    function bindingsOf(row) {
      return Array.isArray(row.bindings) ? row.bindings.filter(function (b) { return b && typeof b === 'object' }) : []
    }
    function isPoolScopedMcp(row) {
      return !!(row && row.kind === 'mcp' && srcOf(row) === 'pool' &&
        Array.isArray(row.modes) && row.modes.indexOf('scoped') !== -1)
    }
    function realModesFor(row) {
      var kind = row && row.kind
      if (kind === 'mcp' && isPoolScopedMcp(row)) return ['shared', 'scoped', 'independent']
      return Object.prototype.hasOwnProperty.call(KIND_MODES, kind) ? KIND_MODES[kind] : ['shared', 'independent']
    }
    function rowModes(row) {
      // Only a pool-owned MCP whose row explicitly advertises scoped after
      // backend protocol verification gets that choice. Legacy plugin scoped
      // bindings stay visible as compatibility imports, never as true isolation.
      var real = realModesFor(row)
      var raw = Array.isArray(row && row.modes) ? row.modes : real
      return MODES.filter(function (m) { return real.indexOf(m) !== -1 && raw.indexOf(m) !== -1 })
    }
    function modeUnsupportedReason(row, mode) {
      var kind = row && row.kind
      if (mode === 'scoped' && kind === 'mcp' && srcOf(row) !== 'pool') {
        return tr('仅公共池自有的 MCP 可声明此档；此来源不支持，不能伪造同进程配置隔离。', 'Only pool-owned MCP servers can declare this tier; this source does not support it and no in-runtime isolation is simulated.')
      }
      if (mode === 'scoped' && kind === 'mcp') {
        return tr('该 MCP 未声明经协议验证的 scoped 支持；此资源不支持此档位，不能伪造同进程配置隔离。', 'This MCP server has not declared verified scoped support; it does not support this tier and no in-runtime isolation is simulated.')
      }
      if (mode === 'scoped' && kind === 'plugin') {
        return tr('插件白名单只能作为兼容引入，由目标实例自己的进程加载，不是同进程配置隔离；此档位不适用。', 'Plugin allowlists are compatibility imports loaded by the target instance in its own runtime, not same-runtime configuration isolation; this tier does not apply.')
      }
      return realModesFor(row).indexOf(mode) === -1
        ? tr('此类型不支持此档位，不能伪造同进程配置隔离。', 'This resource kind does not support this tier; no simulated in-runtime isolation.')
        : tr('该资源未报告支持此档位', 'This resource does not report support for this mode')
    }
    function isHall() {
      return !spaceId
    }
    function versionsOf(row) {
      if (!Array.isArray(row.versions)) return []
      return row.versions.filter(function (v) {
        return v && typeof v === 'object' && typeof v.archiveId === 'string' && v.archiveId
      })
    }
    function pendingOf(row) {
      var p = row.pending
      if (!p || typeof p !== 'object' || Array.isArray(p)) return null
      if (typeof p.kind !== 'string' && typeof p.version !== 'string' && typeof p.fromVersion !== 'string') return null
      return p
    }
    const mcpNameCounts=new Map(), connectorCache=new Map()
    for(const row of rows) if(row.kind==='mcp')mcpNameCounts.set(row.name,(mcpNameCounts.get(row.name)||0)+1)
    function connectorsFor(row) {
      if(connectorCache.has(row))return connectorCache.get(row)
      var out = []
      var rid = String(row.id)
      for (var i = 0; i < connectors.length; i++) {
        var c = connectors[i]
        if (!c || typeof c !== 'object') continue
        if (typeof c.rowId === 'string' && c.rowId === rid) { out.push(c); continue }
        if (!c.rowId && row.kind === 'mcp' && typeof c.server === 'string' && c.server === row.name &&
            (c.sourceId || mcpNameCounts.get(row.name)===1) &&
            (c.sourceId === undefined || c.sourceId === null || c.sourceId === srcOf(row))) out.push(c)
      }
      connectorCache.set(row,out)
      return out
    }
    function versionLabel(value) {
      return (value === undefined || value === null || value === '') ? tr('未标注', 'unversioned') : String(value)
    }
    function timeLabel(value) {
      if (value === undefined || value === null || value === '') return ''
      var date = new Date(value)
      if (isNaN(date.getTime())) return ''
      try { return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC' } catch (_e) { return '' }
    }
    function bindingFor(row, targetId) {
      var list = bindingsOf(row)
      for (var i = 0; i < list.length; i++) if (String(list[i].spaceId) === String(targetId)) return list[i]
      return null
    }
    function preferredModeFor(row, targetId) {
      if (spaceMap.get(targetId)?.isolationMode === 'isolated') return rowModes(row).includes('independent') ? 'independent' : ''
      var existing = bindingFor(row, targetId)
      if (existing && typeof existing.mode === 'string' && existing.mode) return existing.mode
      var supported = rowModes(row)
      var pref = ['scoped', 'independent', 'shared']
      for (var i = 0; i < pref.length; i++) if (supported.indexOf(pref[i]) !== -1) return pref[i]
      return ''
    }
    function targetsFor(row) {
      var own = srcOf(row)
      return targetOptions.filter(function (t) {
        // The backend rejects binding a non-pool row to its own source space.
        return (!spaceId || t.id === spaceId) && (own === 'pool' || t.id !== own) &&
          (t.id !== 'main' || row.kind === 'mcp' || row.kind === 'prompt')
      })
    }
    function defaultTargetFor(row) {
      var list = targetsFor(row)
      if (spaceId && list.some(function (t) { return t.id === spaceId })) return spaceId
      return list.length ? list[0].id : ''
    }
    var viewCounts = {
      all: rows.length,
      pool: rows.filter(function (r) { return r.visibility === 'public' }).length,
      spaces: rows.filter(function (r) { return srcOf(r) !== 'pool' }).length,
    }
    var viewDefs = [
      ['pool', tr('公共池', 'Public pool')],
      ['all', tr('全部资源', 'All resources')],
      ['spaces', tr('各实例资源', 'Instance resources')],
    ]

    var inView = rows.filter(function (row) {
      if (inlineMcp) return row.kind === 'mcp' && row.visibility === 'public' && srcOf(row) !== spaceId
      if (view === 'pool') return row.visibility === 'public'
      if (view === 'spaces') return srcOf(row) !== 'pool'
      return true
    })
    const searchTerms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const originLabels={official:tr('官方','Official'),community:tr('社区','Community'),local:tr('本地','Local')}
    const poolKinds=KINDS.map(kind=>({kind,count:inView.filter(row=>row.kind===kind).length}))
    const activeKind=inlineMcp?'mcp':view==='pool'?(poolBrowseKind||poolKinds.find(item=>item.count)?.kind||'plugin'):kindFilter
    function dismissRowActions(){
      setConfirm(null); setEditor(null); chooseFollow(null)
      if (secretRow) { setSecretRow(null); setSecretKey(''); setSecretVal('') }
      if (renameDraft) { renameEpoch.current++; renameSet(null) }
    }
    function chooseKind(kind){
      if(view==='pool')setPoolBrowseKind(kind)
      else setKindFilter(kind)
      setOriginFilter('all');dismissRowActions()
    }
    function originOf(row){
      if (Object.hasOwn(originLabels,row.originType)) return row.originType
      if (row.kind==='plugin' && (['official','experimental'].includes(row.pluginGroup)||/^@deepseek-ai\//.test(row.name))) return 'official'
      return row.pluginGroup==='community' ? 'community' : 'local'
    }
    function originLabel(row){
      return row.pluginGroup==='experimental' ? tr('官方 · 实验性','Official · Experimental') : originLabels[originOf(row)]
    }
    // Filter only the catalog returned to this viewer. Never infer bindings from
    // a provider, or treat a disabled resource / missing report as a live fault.
    const boundIds=new Set()
    for(const row of rows) for(const b of bindingsOf(row)) if(b.spaceId) boundIds.add(String(b.spaceId))
    if(attachedTo) boundIds.add(attachedTo) // keep a now-empty selection visible after unbind
    const statusLabels={all:tr('全部状态','All states'),enabled:tr('已启用','Enabled'),disabled:tr('已停用','Disabled'),
      bound:tr('有接入','Attached'),unbound:tr('无可见接入','No visible attachments'),pending:tr('待生效','Pending switch'),
      attention:tr('需关注','Needs attention')}
    const statusCounts=Object.fromEntries(Object.keys(statusLabels).map(key=>[key,0]))
    const originCounts={all:0,official:0,community:0,local:0}
    const visibleRows=[]
    const needsAttention=status=>['bad','warn'].includes(statusInfo(status).tone)
    for(const row of inView){
      if(sourceFilter!=='all' && srcOf(row)!==sourceFilter)continue
      if(activeKind!=='all' && row.kind!==activeKind)continue
      const bindings=bindingsOf(row)
      if(attachedTo && !bindings.some(b=>String(b.spaceId)===attachedTo))continue
      if(searchTerms.length){
        const hay=[row.name,row.description,row.id,row.version,row.kind,kindLabel(row.kind),originLabel(row),srcOf(row),sourceLabel(srcOf(row)),
          ...bindings.flatMap(b=>[b.spaceId,targetName(b.spaceId)])].join(' ').toLowerCase()
        if(!searchTerms.every(term=>hay.includes(term)))continue
      }
      const states=['all']
      if(typeof row.enabled==='boolean')states.push(row.enabled?'enabled':'disabled')
      if(Array.isArray(row.bindings))states.push(bindings.length?'bound':'unbound')
      if(pendingOf(row))states.push('pending')
      if(statusInfo(row.status).tone==='bad' || (row.enabled!==false && needsAttention(row.status)) ||
        bindings.some(b=>b.enabled!==false && needsAttention(b.status)) ||
        (row.kind==='mcp' && connectorsFor(row).some(c=>c.notify===true || needsAttention(c.state))))states.push('attention')
      // Each facet counts after the other filters, not after itself.
      const origin=originOf(row), originMatches=originFilter==='all'||originFilter===origin
      if(originMatches)for(const state of states)statusCounts[state]++
      if(!states.includes(statusFilter))continue
      originCounts.all++;originCounts[origin]++
      if(originMatches)visibleRows.push(row)
    }
    if(sortMode==='name'){
      const collator=new Intl.Collator(tr('zh-CN','en'),{numeric:true,sensitivity:'base'})
      visibleRows.sort((a,b)=>collator.compare(a.name||a.id,b.name||b.id))
    }else if(sortMode==='bindings')visibleRows.sort((a,b)=>bindingsOf(b).length-bindingsOf(a).length)
    var hasFilters = searchTerms.length>0 || sourceFilter !== 'all' || (view!=='pool' && kindFilter !== 'all') || originFilter!=='all' || statusFilter!=='all' || !!attachedTo

    function clearFilters() {
      if (busy) return
      setQuery('')
      setOriginFilter('all')
      setSourceFilter('all')
      setKindFilter('all')
      setStatusFilter('all');setAttachedTo('');setSortMode('default')
      dismissRowActions()
      searchField.current?.focus()
    }

    function switchView(next) {
      if (busy || next === view) return
      setView(next)
      setOriginFilter('all')
      dismissRowActions()
      if (next === 'spaces' && sourceFilter === 'pool') setSourceFilter('all')
    }

    function openBind(row) {
      if (busy) return
      var rid = String(row.id)
      if (editor && String(editor.id) === rid && editor.kind === 'bind') { setEditor(null); return }
      var targetId = defaultTargetFor(row)
      setConfirm(null)
      setEditor({
        kind: 'bind', id: row.id, rid: rid, targetId: targetId,
        mode: preferredModeFor(row, targetId),
        scopeText: '', scopeError: '',
      })
    }

    function openEdit(row, binding) {
      if (busy) return
      var rid = String(row.id)
      var targetId = String(binding.spaceId)
      if (editor && editor.kind === 'edit' && String(editor.id) === rid && String(editor.targetId) === targetId) { setEditor(null); return }
      setConfirm(null)
      setEditor({
        kind: 'edit', id: row.id, rid: rid, targetId: targetId,
        mode: preferredModeFor(row,targetId),
        scopeText: '', scopeError: '',
      })
    }

    function changeEditorTarget(row, targetId) {
      var existing = bindingFor(row, targetId)
      setEditor(Object.assign({}, editor, {
        targetId: targetId,
        mode: preferredModeFor(row, targetId),
        scopeText: '', scopeError: '',
      }))
      if (confirm) setConfirm(null)
    }

    function targetWithId(id) {
      const name=targetName(id)
      return name===id || name.endsWith(' ('+id+')') ? name : name+' ('+id+')'
    }

    function toggleVisibility(row) {
      if (busy || lock.current) return
      var next = row.visibility === 'public' ? 'private' : 'public'
      var payload = { action: 'visibility', id: row.id, visibility: next, confirmed: true }
      var text = next === 'public'
        ? tr('将“' + row.name + '”设为公开？其他实例可在资源中心看到并入池接入。公开不会直接发布凭据或历史，但共享档位仍可能共用账号与插件内记录。', 'Make "' + row.name + '" public? Other instances can discover and attach it from the Resource Center. Credentials and history are not published directly, but shared modes can still share accounts and in-plugin records.')
        : tr('将“' + row.name + '”设为私有？其他实例将不再能从公共池发现或接入它；已有接入的后续可用性由服务端按来源保护核对。', 'Make "' + row.name + '" private? Other instances will no longer discover or attach it from the public pool. The server checks source protection for existing attachments.')
      return askConfirm(String(row.id), payload, text, { done: tr('共享范围已更新。', 'Visibility updated.') })
    }

    function toggleRowEnabled(row) {
      if (busy || lock.current) return
      var next = !(row.enabled === true)
      var payload = { action: 'enable', id: row.id, enabled: next }
      if (row.kind === 'mcp') return runAction(payload)
      if (next) { return runAction(payload, { done: tr('已启用。', 'Enabled.') }) }
      var list = bindingsOf(row)
      if (list.length) {
        return askConfirm(String(row.id), Object.assign({}, payload, { confirmed: true }),
          tr('停用“' + row.name + '”？共享接入会暂停，独立副本不变。', 'Disable "' + row.name + '"? Shared attachments pause; independent copies stay unchanged.'),
          { done: tr('已停用。', 'Disabled.') })
      } else {
        return runAction(payload, { done: tr('已停用。', 'Disabled.') })
      }
    }

    function toggleBindingEnabled(row, binding) {
      if (busy || lock.current) return
      var next = !(binding.enabled === true)
      var target = targetName(binding.spaceId)
      var payload = { action: 'enable', id: row.id, targetId: String(binding.spaceId), enabled: next }
      if (row.kind === 'mcp') return runAction(payload)
      if (next) { return runAction(payload, { done: tr('接入已启用。', 'Attachment enabled.') }) }
      return askConfirm(String(row.id), Object.assign({}, payload, { confirmed: true }),
        tr('停用“' + target + '”对“' + row.name + '”的接入？正在使用该资源的任务可能受影响。', 'Disable "' + row.name + '" for "' + target + '"? Running tasks using this resource may be affected.'),
        { done: tr('接入已停用。', 'Attachment disabled.') })
    }

    function askRemove(row) {
      if (busy || lock.current) return
      return askConfirm(String(row.id), { action: 'remove', id: row.id, confirmed: true },
        tr('从公共池移除独立条目“' + row.name + '”？仅移除池内登记、共享范围和绑定记录，不会卸载或改写任何来源空间中的资源；仍有绑定时不能移除。', 'Remove standalone pool entry "' + row.name + '"? Only the pool registration, visibility and binding records are removed; nothing in source workspaces is uninstalled or rewritten. Entries with attachments cannot be removed.'),
        { done: tr('已从公共池移除。', 'Removed from the public pool.') })
    }

    function askPublish(row) {
      if (busy || lock.current) return
      return askConfirm(String(row.id), { action: 'publish', id: row.id, confirmed: true },
        tr('将“' + row.name + '”发布到公共池？会按来源当前版本与来源保护规则登记为池条目，其他实例可发现并接入；不会自动安装到任何实例，也不会复制凭据或历史。', 'Publish "' + row.name + '" to the public pool? A pool entry is registered from the source\'s current version under its source protection rules. Other instances can discover and attach it; nothing is installed automatically, and credentials or history are not copied.'),
        { done: tr('已发布到公共池。', 'Published to the public pool.') })
    }

    function toggleSourceEnabled(sourceId, enabled) {
      if (busy || lock.current) return
      if (!sourceId || sourceId === 'unknown' || sourceId === 'pool') return
      if (enabled) {
        return runAction({ action: 'source', sourceId: sourceId, enabled: true },
          { done: tr('来源级开关已恢复；单独停用的资源仍需逐个启用。', 'The source-level switch is restored; individually disabled resources still need enabling.') })
      }
      const fromSource=rows.filter(r=>srcOf(r)===sourceId)
      return askConfirm('source:' + sourceId, { action: 'source', sourceId: sourceId, enabled: false, confirmed: true },
        tr('停用来源“' + sourceLabel(sourceId) + '”？会停用整个来源，不限于筛选结果。该来源可见资源共 '+fromSource.length+' 项。相关接入及依赖此来源的池内 MCP 可能暂停，不会卸载或删除资源。', 'Disable source "' + sourceLabel(sourceId) + '"? This affects the entire source, not just filtered results. Visible resources: '+fromSource.length+'. Attachments and pool MCP servers that rely on it may pause. Nothing is uninstalled, deleted or rewritten.')+
        tr(' 独立副本不变。',' Independent copies stay unchanged.'),
        { done: tr('来源已停用。', 'Source disabled.') })
    }

    function askUnbind(row, binding) {
      if (busy || lock.current) return
      if (row.kind === 'mcp') return runAction({action:'unbind',id:row.id,targetId:String(binding.spaceId),mode:binding.mode})
      var target = targetName(binding.spaceId)
      return askConfirm(String(row.id), { action: 'unbind', id: row.id, targetId: String(binding.spaceId), confirmed: true },
        tr('断开“' + target + '”对“' + row.name + '”的接入？该实例将无法继续使用此资源；来源副本与本地数据不会被删除。', 'Disconnect "' + row.name + '" from "' + target + '"? The instance will no longer be able to use this resource. The source copy and local data will not be deleted.'),
        { done: tr('已断开接入。', 'Attachment removed.') })
    }

    function guideSync(row, binding) {
      if (busy || lock.current) return
      var target = targetName(binding.spaceId)
      setConfirm(null)
      setFeedback({
        kind: 'status', syncGuide: true,
        text: tr('“' + row.name + '”→“' + target + '”的可迁移配置请在本页下方的「配置同步」面板（Configuration sync）中预览并应用：先选来源与目标，再按字段勾选或回滚。资源行不会直接提交覆盖，也不会复制凭据或历史。', 'Migratable configuration for "' + row.name + '" → "' + target + '" is previewed and applied in the Configuration sync panel on this page: pick a source and targets, then select fields or roll back. Resource rows never submit overwrites or copy credentials or history.'),
      })
    }

    function askRestoreVersion(row, record) {
      if (!isHall() || busy || lock.current) return
      var target = versionLabel(record && record.version)
      var current = versionLabel(row.version)
      return askConfirm(String(row.id), { action: 'restoreVersion', id: row.id, archiveId: String(record.archiveId), confirmed: true },
        tr('将“' + row.name + '”恢复到归档版本 v' + target + '？当前版本 v' + current + ' 会先归档且可再恢复；若被已接入实例引用，会排队等待这些实例空闲后切换，不会中断正在运行的任务。', 'Restore "' + row.name + '" to archived version v' + target + '? Current version v' + current + ' is archived first and can be restored again. When attached instances reference it, the switch queues until they are idle and does not interrupt running work.'),
        { done: tr('版本恢复已提交。', 'Version restore submitted.') })
    }

    function askDeleteVersion(row, record) {
      if (!isHall() || busy || lock.current) return
      var target = versionLabel(record && record.version)
      return askConfirm(String(row.id), { action: 'deleteVersion', id: row.id, archiveId: String(record.archiveId), confirmed: true },
        tr('永久删除“' + row.name + '”的归档版本 v' + target + '？此操作不可撤销，不会卸载当前版本；若该版本仍被引用或被待生效迁移引用，服务端会拒绝并列出引用者。', 'Permanently delete archived version v' + target + ' of "' + row.name + '"? This cannot be undone; the active version is not uninstalled. If the release is still referenced or targeted by a pending switch, the server refuses and lists the references.'),
        { done: tr('归档版本已删除。', 'Archived version deleted.') })
    }

    function askCancelUpdate(row, pending) {
      if (!isHall() || busy || lock.current) return
      return askConfirm(String(row.id), { action: 'cancelUpdate', id: row.id, confirmed: true },
        tr('取消“' + row.name + '”排队中的版本迁移（v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version) + '）？当前版本保持不变，之后可重新发起。', 'Cancel the queued version switch for "' + row.name + '" (v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version) + ')? The current version stays unchanged and you can request it again later.'),
        { done: tr('排队迁移已取消。', 'Queued switch cancelled.') })
    }

    function modeImpact(mode, row, targetId) {
      var target = targetName(targetId)
      var suffix = ''
      if (mode === 'shared') {
        if (isCompatibilityWhitelist(row, mode)) {
          return tr('影响范围：“' + target + '”的插件接入。各自运行，同源联接可跟随设置，凭据和业务数据不随设置传播。', 'Impact: the target instance allowlist of "' + target + '". This is not same-runtime full sharing. Linked instances can sync eligible settings, not credentials or user data.') + suffix
        }
        return tr('“' + target + '”使用共享来源。只有明确共用的配置会联动；共用进程不代表共用全部设置。', '“' + target + '” uses this source. Only explicitly shared settings propagate; sharing a runtime alone does not share every setting.')
      }
      if (mode === 'scoped') {
        if (isCompatibilityWhitelist(row, mode)) {
          return tr('影响范围：这是旧版 scoped 的兼容引入路径，仅写入“' + target + '”的目标实例白名单，由该实例自己的进程加载，不是同进程分实例配置隔离，也不复制来源配置。', 'Impact: this is the compatibility-import path for legacy scoped; it only updates the target instance allowlist of "' + target + '", loaded by that instance in its own runtime. It is not same-runtime per-instance configuration isolation and copies no source configuration.') + suffix
        }
        if (!isPoolScopedMcp(row)) {
          return tr('当前资源未声明经验证的 scoped 支持，不能作为同进程分实例档接入。', 'This resource has not declared verified scoped support and cannot use the same-runtime per-instance tier.') + suffix
        }
        return tr('影响范围：仅“' + target + '”使用此绑定自己的身份与可选 scopeConfig；与同一公共池 MCP 服务的其他实例共用 owner 进程，隔离范围由服务端声明决定。scopeConfig 仅保存于本绑定、不在公有清单披露；这不是独立进程副本。', 'Impact: only "' + target + '" uses its own identity and optional scopeConfig for this attachment. It shares the owner runtime of this pool MCP server with other attached instances, with isolation determined by the server declaration. scopeConfig is stored only on this attachment and is not disclosed in the public catalog; this is not a separate runtime copy.') + suffix
      }
      if (mode === 'independent') {
        return tr('影响范围：仅“' + target + '”的独立副本；切换到此档不会复制现有配置，安装、授权与数据从各自起点开始。', 'Impact: only the separate copy in "' + target + '". Switching to this mode does not copy existing configuration; installation, authorization and data start fresh.') + suffix
      }
      return tr('此资源未报告支持任何共享档位，无法接入。', 'This resource reports no supported sharing mode and cannot be attached.')
    }

    function parseScopeConfig(text) {
      var raw = typeof text === 'string' ? text.trim() : ''
      if (!raw) return { ok: true, empty: true }
      var parsed
      try { parsed = JSON.parse(raw) } catch (_e) {
        return { ok: false, error: tr('作用域配置必须是有效的 JSON 对象文本。', 'Scope config must be valid JSON object text.') }
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: tr('作用域配置必须是平面 JSON 对象，不能是数组或 null。', 'Scope config must be a flat JSON object, not an array or null.') }
      }
      var keys = Object.keys(parsed)
      if (keys.length > 32) return { ok: false, error: tr('作用域配置最多包含 32 个字段。', 'Scope config may contain at most 32 fields.') }
      var out = {}
      var keyPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
      var secretKey = /(?:secret|token|password|passwd|pwd|credential|authorization|cookie|private[_-]?key|api[_-]?key|access[_-]?key|bearer|session)/i
      var pathKey = /(?:^|[_-])(?:path|file|filepath|dir|directory|cwd|url|uri|command|cmd|env|headers|args)(?:$|[_-])/i
      var stringPattern = /^[A-Za-z0-9][A-Za-z0-9._:@+-]*$/
      var sensitiveValue = /(?:-----BEGIN|bearer\s+\S|(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|(?:AKIA|ASIA)[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|AIza[0-9A-Za-z_-]{10,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|(?:api[-_]?key|apikey|password|passwd|pwd|secret|token|authorization|cookie|credential|access[-_]?key|secret[-_]?key)\s*[:=：]\s*\S)/i
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i]
        var normalizedKey = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        if (!keyPattern.test(key) || key === 'constructor' || key === 'prototype' || secretKey.test(key) || pathKey.test(normalizedKey)) {
          return { ok: false, error: tr('作用域配置字段名必须是简短字母数字标识，且不得指向凭据、路径、命令或环境数据。', 'Scope config field names must be short alphanumeric identifiers and must not refer to credentials, paths, commands or environment data.') }
        }
        var value = parsed[key]
        if (typeof value === 'string') {
          if (value.length > 128 || /[\u0000-\u001f\u007f]/.test(value) || /[\\/]/.test(value) || value.indexOf('..') !== -1 || value.indexOf('://') !== -1 || /^[A-Za-z]:/.test(value) || value.charAt(0) === '~' || !stringPattern.test(value) || sensitiveValue.test(value)) {
            return { ok: false, error: tr('作用域配置的字符串值必须是简短标识，且不得像凭据或路径（最长 128 个字符）。', 'Scope config string values must be short labels and must not look like credentials or paths (at most 128 characters).') }
          }
          out[key] = value
        } else if (typeof value === 'number') {
          if (!isFinite(value)) return { ok: false, error: tr('作用域配置的数值必须是有限数字。', 'Scope config numbers must be finite.') }
          out[key] = value
        } else if (typeof value === 'boolean' || value === null) {
          out[key] = value
        } else {
          return { ok: false, error: tr('作用域配置的值只能是字符串、有限数字、布尔值或 null；不允许嵌套对象或数组。', 'Scope config values must be strings, finite numbers, booleans or null; nested objects and arrays are not allowed.') }
        }
      }
      var serialized = ''
      try { serialized = JSON.stringify(out) } catch (_e) { serialized = '' }
      if (!serialized) return { ok: false, error: tr('作用域配置无法序列化。', 'Scope config could not be serialized.') }
      if (serialized.length > 2048) return { ok: false, error: tr('作用域配置过大：序列化后最多 2048 个字符。', 'Scope config is too large: serialized JSON may be at most 2048 characters.') }
      return { ok: true, value: out }
    }

    function submitEditor(row) {
      if (!editor || busy || lock.current) return
      var supported = rowModes(row)
      var existing = bindingFor(row, editor.targetId)
      var allowed = supported.indexOf(editor.mode) !== -1 || !!(existing && existing.mode === editor.mode)
      if (!editor.targetId || !editor.mode || !allowed || row.visibility !== 'public') return
      var compatibility = isCompatibilityWhitelist(row, editor.mode)
      if (spaceMap.get(editor.targetId)?.isolationMode === 'isolated' && editor.mode !== 'independent') return
      var payload = { action: 'bind', id: row.id, targetId: String(editor.targetId), mode: editor.mode, confirmed: true }
      if (editor.mode === 'scoped' && isPoolScopedMcp(row)) {
        var scopeResult = parseScopeConfig(editor.scopeText)
        if (!scopeResult.ok) {
          setFeedback(null)
          setEditor(Object.assign({}, editor, { scopeError: scopeResult.error }))
          return
        }
        if (!scopeResult.empty) payload.scopeConfig = scopeResult.value
      }
      var opts = { done: tr('接入已保存。', 'Attachment saved.'), degraded: compatibility }
      if (editor.mode === 'shared' || compatibility) {
        var confirmText = compatibility
          ? tr('兼容引入：将插件“' + row.name + '”接入“' + targetName(editor.targetId) + '”？各自运行。共享联接的后续可共享设置会双向传播，可按插件退出。', 'Compatibility import: attach plugin "' + row.name + '" to "' + targetName(editor.targetId) + '"? This is not same-runtime full sharing or isolated configuration. Subsequent eligible settings edits sync both ways on shared links unless opted out.')
          : tr('将“' + row.name + '”接入“' + targetName(editor.targetId) + '”？可能使用来源账号和额度，仅明确共用的配置会联动。', 'Attach "' + row.name + '" to "' + targetName(editor.targetId) + '"? The provider account and quota may be shared. Only explicitly shared settings propagate.')
        return askConfirm(String(row.id), payload, confirmText, opts)
      } else {
        return runAction(payload, opts)
      }
    }

    function updateDraft(field, value) {
      var patch = {}
      patch[field] = value
      setAddDraft(Object.assign({}, addDraft, patch))
      setAddError('')
      if (confirm && confirm.anchor === 'add') setConfirm(null)
    }

    function toggleAdd() {
      if (busy) return
      if (adding) {
        setAdding(false); setAddError('')
        if (confirm && confirm.anchor === 'add') setConfirm(null)
      } else {
        setAdding(true); setAddError('')
        setEditor(null)
        if (confirm) setConfirm(null)
      }
    }

    function closeAdd() {
      if (busy) return
      setAdding(false); setAddError('')
      if (confirm && confirm.anchor === 'add') setConfirm(null)
    }

    function parseArgs(text) {
      return String(text || '').split(/\r?\n/).map(function (line) { return line.trim() }).filter(function (line) { return line.length > 0 })
    }

    function validHttpUrl(value) {
      return /^https?:\/\/\S+$/i.test(String(value || ''))
    }

    function validMcpName(name) {
      return /^[A-Za-z0-9_-]{1,32}$/.test(name) && !name.includes('__') && !name.endsWith('_') && name !== 'prototype' && !Object.prototype.hasOwnProperty.call(Object.prototype,name)
    }
    function submitAdd() {
      if (!isHall() || busy || lock.current) return
      var name = addDraft.name.trim()
      var version = addDraft.version.trim()
      var description = addDraft.description.trim()
      var transport = addDraft.transport === 'url' ? 'url' : 'stdio'
      if (!name) { setAddError(tr('请填写资源名称。', 'Enter a resource name.')); return }
      if (!validMcpName(name)) { setAddError(tr('连接器名称限 1–32 位字母、数字、短横线和下划线，不可含双下划线或以下划线结尾，请避开保留名称。','Use 1–32 letters, digits, hyphens or underscores. Avoid reserved names, double or trailing underscores.')); return }
      if (!version) { setAddError(tr('请填写版本号。', 'Enter a version.')); return }
      var mcpConfig
      if (transport === 'url') {
        var url = addDraft.url.trim()
        if (!validHttpUrl(url)) { setAddError(tr('请填写有效的 HTTP(S) 地址（url）。', 'Enter a valid HTTP(S) URL (url).')); return }
        mcpConfig = { url: url }
      } else {
        var command = addDraft.command.trim()
        if (!command) { setAddError(tr('请填写启动命令（command）。', 'Enter the startup command.')); return }
        mcpConfig = { command: command, args: parseArgs(addDraft.args) }
      }
      if (addDraft.ack !== true) {
        setAddError(tr('请先勾选确认：不支持 env、headers、账号或凭据等字段，只提交受支持的 command/args 或 url。', 'Confirm first: env, headers, accounts and credentials are not supported; only the supported command/args or url are submitted.'))
        return
      }
      var visibility = addDraft.visibility === 'public' ? 'public' : 'private'
      var resource = { kind: 'mcp', name: name, version: version, visibility: visibility, mcpConfig: mcpConfig }
      if (description) resource.description = description
      var scopedRequested = addDraft.scopedProtocol === true
      if (scopedRequested) resource.scopedProtocol = true
      var payload = { action: 'publish', resource: resource, confirmed: addDraft.ack === true }
      var done = visibility === 'public'
        ? tr('MCP 连接器已发布到公共池。', 'MCP server published to the public pool.')
        : tr('MCP 连接器已添加到资源中心。', 'MCP server added to the Resource Center.')
      var configLabel = transport === 'url' ? 'URL' : 'stdio: ' + mcpConfig.command
      var scopedNote = scopedRequested
        ? tr(' 已请求 scoped 同进程分实例档：发布前会真实连接核验服务端协议声明，未声明则拒绝发布该档。', ' Scoped same-runtime sharing was requested: publishing first performs a real connection probe to verify the server declaration; an undeclared server is rejected for this tier.')
        : ''
      setAddError('')
      if (visibility === 'public') {
        return askConfirm('add', Object.assign({}, payload, { confirmed: true }),
          tr('将独立 MCP 连接器“' + name + ' v' + version + '”（' + configLabel + '）公开到公共池？其他实例可以发现并接入；公开不等于授权任何账号或凭据。仅支持 command/args 或 url，不支持 env、headers、账号、凭据等字段。', 'Publish standalone MCP server "' + name + ' v' + version + '" (' + configLabel + ') to the public pool? Other instances can discover and attach it; visibility does not grant accounts or credentials. Only command/args or url are supported; env, headers, accounts and credentials are not.') + scopedNote,
          { done: done, resetAdd: true })
      } else {
        return runAction(payload, { done: done, resetAdd: true })
      }
    }

    function renderConfirmBlock(anchor) {
      if (!confirm || confirm.anchor !== anchor) return null
      return h('div', { className: 'rc-confirm', role: 'group', 'aria-label': tr('确认操作', 'Confirm action'), 'data-rc-confirm': anchor },
        h('p', null, confirm.text),
        h('div', { className: 'rc-actions' },
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'confirm', 'data-rc-id': anchor, disabled: !!busy, onClick: function () { if (lock.current) return; return runAction(confirm.payload, confirm.opts) } }, tr('确认', 'Confirm')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'cancel-confirm', 'data-rc-id': anchor, disabled: !!busy, onClick: function () { if (lock.current) return; setConfirm(null) } }, tr('取消', 'Cancel'))))
    }

    function pill(text, tone, role, extra) {
      var props = { className: 'rc-pill', 'data-tone': tone || 'muted', 'data-rc-role': role }
      if (extra) Object.assign(props, extra)
      return h('span', props, text)
    }

    // BEGIN managed pool controls
    var renameState = React.useState(null), renameDraft = renameState[0], renameSet = renameState[1]
    var renameEpoch = React.useRef(0)
    React.useEffect(function () { renameEpoch.current++; renameSet(null) }, [spaceId])

    function renameEdit(patch) {
      renameEpoch.current++
      renameSet(function (previous) { return previous && Object.assign({}, previous, patch, { preview: null, error: '' }) })
    }

    async function renameRequest(payload) {
      if (!isHall() || lock.current || poolBusy) return
      lock.current = true
      var epoch = ++renameEpoch.current
      setBusy('rename-' + payload.action)
      setFeedback(null)
      try {
        var result = await requestRef.current('/mcp-rename', payload)
        if (!alive.current || epoch !== renameEpoch.current) return
        if (!result || !result.ok) {
          var parts = String(result && result.error || '').split(' / ')
          throw new Error(parts.length === 2 ? tr(parts[0], parts[1]) : tr('操作失败，请刷新后重试。', 'Refresh the list and try again.'))
        }
        if (payload.action === 'inspect') {
          renameSet({ info: result, newName: result.name, candidateId: '', replacement: '' })
        } else if (payload.action === 'preview') {
          renameSet(Object.assign({}, renameDraft, { preview: result, error: '' }))
        } else {
          renameSet(null)
          setFeedback({ kind: 'status', text: tr('已保留接入并更新 MCP：', 'Updated MCP and retained attachments: ') + result.newName, needsReload: result.needsReload })
          await load({ quiet: true })
          if (typeof onChangedRef.current === 'function') onChangedRef.current(result)
        }
      } catch (e) {
        if (alive.current && epoch === renameEpoch.current) {
          var message = errorText(e, tr('请求失败，请重试。', 'Request failed. Try again.'))
          if (payload.action === 'inspect' || !renameDraft) setFeedback({ kind: 'error', text: message })
          else renameSet(Object.assign({}, renameDraft, { preview: null, error: message }))
        }
      } finally {
        lock.current = false
        if (alive.current) setBusy('')
      }
    }

    function renderRenameAction(row) {
      if (!isHall() || row.kind !== 'mcp') return null
      var label = srcOf(row) === 'pool' ? tr('更名 / 更新', 'Rename / update') : tr('找回旧接入', 'Recover attachments')
      return rowButton('mcp-rename', label, row.id, null, function () {
        if (poolBusy || lock.current) return
        setEditor(null); setConfirm(null); setPoolOpen(false); setAdding(false); renameSet(null)
        return renameRequest({ action: 'inspect', id: row.id })
      })
    }

    function renderRenamePanel() {
      if (!isHall()) return null
      if (busy === 'rename-inspect') return h('p', { role: 'status' }, tr('正在核对 MCP 来源…', 'Checking MCP sources…'))
      if (!renameDraft) return null
      var d = renameDraft, info = d.info, preview = d.preview, disabled = !!(busy || poolBusy)
      var source = info.type === 'source', reference = info.type === 'reference'
      var changed = source ? !!d.candidateId : !!(d.newName.trim() && (d.newName.trim() !== info.name || d.candidateId || d.replacement.trim()))
      function previewChange() {
        var body = { action: 'preview', id: info.id }
        if (!source) body.newName = d.newName.trim()
        if (d.candidateId) body.candidateId = d.candidateId
        if (info.edit === 'args' && d.replacement.trim()) {
          try { body.args = JSON.parse(d.replacement); if (!Array.isArray(body.args)) throw new Error() }
          catch { renameSet(Object.assign({}, d, { error: tr('请使用 JSON 数组，例如 ["server.js", "--stdio"]。', 'Enter a JSON array such as ["server.js", "--stdio"].') })); return }
        }
        if (info.edit === 'url' && d.replacement.trim()) body.url = d.replacement.trim()
        return renameRequest(body)
      }
      function matchLabel(match) {
        return match === 'exact' ? tr('端点一致', 'Same endpoint') : match === 'similar' ? tr('配置相近，需核对', 'Similar; review') : tr('旧记录无指纹，需核对', 'Legacy; unverified')
      }
      return h('section', { className: 'rc-form', 'data-rc-rename': info.id, 'aria-busy': disabled },
        h('h3', null, (source ? tr('找回旧接入：', 'Recover attachments: ') : tr('更名 / 更新 MCP：', 'Rename / update MCP: ')) + info.name),
        h('p', { className: 'rc-note' }, source
          ? tr('选择改名前的记录。仅迁移已有接入和对应工具组，不改写官方配置。', 'Choose the previous record. Only existing attachments and their tool groups move; official definitions stay intact.')
          : tr('池 ID 和接入保持不变。更换端点不迁移凭据。', 'The pool ID and attachments stay unchanged. Credentials never move to another endpoint.')),
        reference ? h('p', { className: 'rc-note' }, tr('原来源：', 'Previous source: ') + info.source + ' / ' + info.previous) : null,
        h('div', { className: 'rc-form-grid' },
          (source || reference) && info.candidates.length ? h('label', { className: 'rc-field' },
            h('span', null, source ? tr('旧接入（必选）', 'Previous attachment (required)') : tr('更新来源（可选）', 'Update source (optional)')),
            h('select', { className: 'dshws-select', autoFocus: true, disabled: disabled, 'data-rc-rename-field': 'candidate', value: d.candidateId,
              onChange: function (e) { renameEdit({ candidateId: e.target.value }) } },
              h('option', { value: '' }, source ? tr('请选择旧名称', 'Choose previous name') : tr('保留原引用', 'Keep current reference')),
              info.candidates.map(function (c) { return h('option', { key: c.id, value: c.id }, c.name + ' · ' + matchLabel(c.match)) }))) : null,
          !source ? h('label', { className: 'rc-field' }, h('span', null, tr('池内名称（必填）', 'Pool name (required)')),
            h('input', { type: 'text', className: 'dshws-input', autoFocus: !reference || !info.candidates.length, 'data-rc-rename-field': 'name', disabled: disabled, value: d.newName,
              onChange: function (e) { renameEdit({ newName: e.target.value }) } })) : null,
          info.edit ? h('label', { className: 'rc-field' }, h('span', null, info.edit === 'args' ? tr('替换参数（JSON 数组，可选）', 'Replace arguments (JSON array, optional)') : tr('同站新地址（可选）', 'New URL on same origin (optional)')),
            h('input', { type: info.edit === 'args' ? 'text' : 'url', className: 'dshws-input', autoComplete: 'off', 'data-rc-rename-field': 'replacement', disabled: disabled, value: d.replacement,
              onChange: function (e) { renameEdit({ replacement: e.target.value }) } }),
            h('span', null, tr('留空不变。请勿填写密钥。', 'Leave blank to keep current settings. Do not enter secrets.'))) : null),
        (source || reference) && !info.candidates.length ? h('p', { className: 'rc-warn' }, tr('未找到可沿用的记录，请检查来源、公开和启用状态。', 'No candidate found. Check the source, visibility and enablement.')) : null,
        info.candidates.length > 1 ? h('p', { className: 'rc-warn' }, tr('有多个候选，请核对名称后选择，不会自动合并。', 'Multiple candidates. Check the name before choosing; nothing is merged automatically.')) : null,
        preview ? h('div', { className: 'rc-impact', role: 'status' },
          h('strong', null, preview.oldName + ' → ' + preview.newName),
          preview.candidate ? h('span', null, preview.candidate + ' · ' + matchLabel(preview.match)) : null,
          h('span', null, tr('工具组变更：', 'Tool groups changed: ') + preview.groups)) : null,
        d.error ? h('p', { role: 'alert', className: 'dshws-next-error' }, d.error) : null,
        h('div', { className: 'rc-actions' },
          changed ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', disabled: disabled,
            'data-rc-action': preview ? 'rename-apply' : 'rename-preview',
            onClick: preview ? function () { return renameRequest({ action: 'apply', id: info.id, token: preview.token, confirmed: true }) } : previewChange },
          busy === 'rename-apply' ? tr('正在保存…', 'Saving…') : busy === 'rename-preview' ? tr('正在核对…', 'Checking…') : preview ? tr('确认更新', 'Confirm update') : tr('预览变更', 'Preview changes')) : null,
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: disabled, onClick: function () { renameEpoch.current++; renameSet(null) } }, tr('取消', 'Cancel'))))
    }
    // Source + package + version always stay together, including at confirmation.
    var updOpenState = React.useState(false), updOpen = updOpenState[0], updSetOpen = updOpenState[1]
    const [updFilter,setUpdFilter]=React.useState('all'),[updSource,setUpdSource]=React.useState('all')
    const [categories,setCategories]=React.useState(null)
    var updItemsState = React.useState(null), updItems = updItemsState[0], updSetItems = updItemsState[1]
    var updWorkState = React.useState(''), updWork = updWorkState[0], updSetWork = updWorkState[1]
    var updAskState = React.useState(null), updAsk = updAskState[0], updSetAsk = updAskState[1]
    var updNoteState = React.useState(null), updNote = updNoteState[0], updSetNote = updNoteState[1]
    var updRequest = React.useRef(0)
    React.useEffect(function () {
      updRequest.current++
      setCategories(null)
      updSetAsk(null); updSetOpen(false); updSetItems(null); updSetNote(null); updSetWork('')
    }, [spaceId])

    function updMessage(value) {
      var parts = typeof value === 'string' ? value.split(' / ') : []
      return parts.length === 2 ? tr(parts[0], parts[1]) : tr('请求失败，请刷新状态后重试。', 'Request failed. Refresh status and try again.')
    }
    async function updRun(body) {
      if (!isHall() || lock.current || updWork) return
      lock.current = true
      var seq = ++updRequest.current
      updSetWork(body.action); updSetNote(null); updSetAsk(null)
      try {
        var result = await requestRef.current('/pool-updates', body)
        if (!alive.current || seq !== updRequest.current) return
        if (result && Array.isArray(result.items)) updSetItems(result.items)
        if (result?.categories) setCategories(result.categories)
        if (!result || result.ok !== true || !Array.isArray(result.items)) {
          updSetNote({ error: true, text: updMessage(result && result.error) }); return
        }
        var row = result.items.find(function (r) { return r.id === body.id })
        var errors = result.items.filter(function (r) { return r.error }).length
        if (body.action === 'category-update' || body.action === 'category-auto') {
          const batch = result.result
          if (batch?.failed) updSetNote({error:true,text:tr('已更改 '+batch.changed+'，跳过 '+batch.skipped+'，失败 '+batch.failed+'。','Changed '+batch.changed+', skipped '+batch.skipped+', failed '+batch.failed+'.')})
          if (body.action === 'category-update') await load({quiet:true})
        } else if (body.action === 'check') {
          updSetNote({ error: !!errors, text: errors ? tr('检查完成，列表中有失败项，请逐项重试。', 'Check finished with errors. Retry the affected items below.') : tr('检查完成。', 'Check complete.') })
        } else if (body.action === 'auto') {
          updSetNote({ text: body.enabled ? tr('已保存自动更新设置。', 'Automatic updates enabled.') : tr('已关闭自动更新。', 'Automatic updates disabled.') })
        } else if (body.action === 'cancel') {
          updSetNote({ text: tr('已取消排队。', 'Queued update cancelled.') })
        } else if (body.action === 'update') {
          if (row && (row.pending || row.queued)) updSetNote({ text: tr('已排队，等待安全切换。','Queued for a safe switch.') })
          if (typeof onChangedRef.current === 'function') onChangedRef.current(result)
          await load({ quiet: true })
        } else if (result.running) updSetNote({ text: tr('后台正在更新，稍后刷新状态。', 'Background updates are running. Refresh status later.') })
      } catch (e) {
        if (alive.current && seq === updRequest.current) updSetNote({ error: true, text: updMessage(e && e.message) })
      } finally {
        lock.current = false
        if (alive.current && seq === updRequest.current) updSetWork('')
      }
    }
    function updButton(action, text, click, item, primary, disabled) {
      return h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm' + (primary ? ' dshws-btn-primary' : ''),
        'data-rc-action': 'updates-' + action, 'data-rc-id': item ? item.id : undefined,
        'aria-expanded': action === 'open' ? updOpen : undefined,
        'aria-pressed': action === 'auto' || action === 'category-auto' ? !!item.auto : undefined,
        disabled: !!(busy || updWork || disabled), onClick: click }, text)
    }
    function updRow(item) {
      var place = item.sourceId === 'main' ? tr('主界面', 'Main app') : tr('公共池', 'Pool')
      var body = { id: item.id, stamp: item.stamp, proof: item.proof, version: item.latest }
      var waiting = item.queued || item.pending
      var asking = updAsk && updAsk.id === item.id
      var status = !item.stamp ? tr('本地、开发联接或来源未验证，不在线更新', 'Local, linked or unverified source; not updated online') :
        item.pending ? tr('资源池等待切换至 ', 'Pool switch pending: ') + item.pending :
        item.queued ? tr('主界面排队中，等待空闲', 'Main app queued until idle') :
        item.error ? updMessage(item.error) : item.available ? tr('可更新', 'Update available') :
        item.applied ? tr('已写入磁盘', 'Installed on disk') :
        item.latest ? (item.current === item.latest ? tr('已是最新版', 'Up to date') : tr('本地版本不低于 latest', 'Not older than latest')) : tr('未检查', 'Not checked')
      return h('div', { key: item.id, className: 'rc-group rc-update-row', 'data-update-row': item.id },
        h('div', { className: 'rc-version' },
          h('div', { className: 'rc-version-info', style: { overflowWrap: 'anywhere' } },
            h('strong', null, place+' · '+kindLabel(item.kind||'plugin')), h('span', null, item.name),
            h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, (item.current || '—') + (item.available ? ' → ' + item.latest : '')),
            h('span', { className: item.error ? 'rc-warn' : undefined }, status),
            item.checkedAt ? h('time', { className: 'rc-note' }, new Date(item.checkedAt).toLocaleString(tr('zh-CN', 'en-US'), { hour12: false })) : null,
            item.backupId ? h('span', { className: 'rc-note' }, tr('备份 ', 'Backup ') + item.backupId) : null),
          item.stamp ? h('div', { className: 'rc-actions' },
            updButton('check', tr('检查', 'Check'), function () { updRun(Object.assign({}, body, { action: 'check' })) }, item, false, waiting),
            item.available && !waiting ? updButton('apply', tr('更新', 'Update'), function () { updSetAsk(Object.assign({}, body, { action: 'update' })) }, item, true) : null,
            item.queued ? updButton('cancel', tr('取消排队', 'Cancel queue'), function () { updSetAsk(Object.assign({}, body, { action: 'cancel' })) }, item) : null,
            item.auto || (!waiting && item.proof) ? updButton('auto', item.auto ? tr('自动更新：开', 'Auto-update: on') : tr('自动更新：关', 'Auto-update: off'), function () {
              updSetAsk(Object.assign({}, body, { action: 'auto', enabled: !item.auto }))
            }, item) : null) : null),
        asking ? h('div', { className: 'rc-confirm', role: 'group' },
          h('strong', null, place + ' · ' + item.name + ' ' + (item.current || '') + (updAsk.action === 'update' ? ' → ' + item.latest : '')),
          h('p', null, updAsk.action === 'auto' ? (updAsk.enabled ?
            tr('允许后台检查此来源并自动安装更新？', 'Check this source in the background and install updates automatically?') :
            tr('关闭此项自动更新？已交给资源池的版本切换需在版本记录中单独取消。', 'Disable automatic updates? Cancel any pending pool switch separately in version history.')) :
            updAsk.action === 'cancel' ? tr('取消排队？如为自动排队，同时关闭该项自动更新。', 'Cancel this queue? Automatically queued updates will also be switched off.') :
            tr('仅更新此来源，保留旧版。忙时排队，不会自动重启。', 'Update this source only and keep the previous release. Queue if busy; never restart automatically.')),
          h('div', { className: 'rc-actions' },
            updButton('confirm', tr('确认', 'Confirm'), function () { updRun(Object.assign({}, updAsk, { confirmed: true })) }, item, true),
            updButton('dismiss', tr('返回', 'Back'), function () { updSetAsk(null) }, item))) : null)
    }
    function renderUpdatesPanel() {
      if (!isHall()) return null
      const items=(updItems||[]).filter(i=>updSource==='all'||i.sourceId===updSource)
      const filters=[['all',tr('全部','All'),()=>true],['available',tr('可更新','Available'),i=>i.available&&!i.pending&&!i.queued&&!i.error],
        ['queued',tr('排队中','Queued'),i=>i.pending||i.queued],['error',tr('异常','Errors'),i=>i.error],['auto',tr('自动更新','Automatic'),i=>i.auto],
        ['unchecked',tr('未检查','Not checked'),i=>i.stamp&&!i.latest&&!i.error&&!i.pending&&!i.queued]]
      const filtered=items.filter(filters.find(f=>f[0]===updFilter)[2])
      return h('section', { className: 'rc-group rc-updates', 'data-rc-updates': true },
        h('div', { className: 'rc-toolbar' },
          updButton('open', updOpen ? tr('收起资源更新', 'Hide resource updates') : tr('资源更新', 'Resource updates'), function () {
            updSetOpen(!updOpen); updSetAsk(null)
            if (!updOpen) updRun({ action: 'list' })
          }),
          updOpen ? updButton('check-all', tr('检查全部更新', 'Check all updates'), function () { updRun({ action: 'check' }) }, null, true) : null,
          updOpen ? updButton('refresh', tr('刷新状态', 'Refresh status'), function () { updRun({ action: 'list' }) }) : null),
        updOpen ? h('div', { className: 'rc-group rc-update-items', 'aria-busy': !!updWork },
          view === 'pool' && h('p', { className: 'rc-note' }, tr('分类操作只改共享来源，不改独立副本。自动更新默认关闭，整类开关覆盖该类已有选择，之后可再单独调整。手动更新不受开关或下方筛选限制。', 'Category actions apply to shared sources only. Automatic updates start off. A category switch replaces individual choices, which you can adjust again. Manual updates ignore these switches and list filters.')),
          view === 'pool' && ['plugin','mcp','skill'].map(kind=>{
            const label=kindLabel(kind), auto=categories?.[kind]===true, unavailable=typeof categories?.[kind]!=='boolean'
            return h('div',{key:kind,className:'rc-update-class','data-update-kind':kind},h('strong',null,label),
              updButton('category-auto',label+tr('自动更新：',' auto: ')+(unavailable?'—':auto?tr('开','On'):tr('关','Off')),
                ()=>updRun({action:'category-auto',kind,enabled:!auto,confirmed:true}),{id:kind,auto},false,unavailable),
              updButton('category-update',tr('一键更新全部','Update all ')+label,
                ()=>updRun({action:'category-update',kind,confirmed:true}),{id:kind},false,unavailable))
          }),
          updWork ? h('div', { role: 'status' }, updWork === 'check' ? tr('正在检查版本…', 'Checking versions…') : updWork === 'update' ? tr('正在校验并更新…', 'Verifying and updating…') : tr('正在读取或保存状态…', 'Reading or saving status…')) : null,
          updNote ? h('div', { className: updNote.error ? 'rc-warn' : 'rc-impact', role: updNote.error ? 'alert' : 'status' }, updNote.text) : null,
          updItems && !updItems.length ? h('div', { className: 'rc-empty' }, tr('尚无可检查的资源。', 'No resources to check yet.')) : null,
          !!updItems?.length&&h('div',{className:'rc-actions'},
            h('select',{className:'dshws-select','aria-label':tr('更新来源','Update source'),'data-update-source':true,value:updSource,onChange:e=>{updSetAsk(null);setUpdSource(e.target.value)}},
              h('option',{value:'all'},tr('全部来源','All sources')),h('option',{value:'main'},tr('主界面','Main app')),h('option',{value:'pool'},tr('公共池','Pool'))),
            h('select',{className:'dshws-select','aria-label':tr('更新状态','Update status'),'data-update-filter':true,value:updFilter,onChange:e=>{updSetAsk(null);setUpdFilter(e.target.value)}},
              filters.map(([key,label,match])=>h('option',{key,value:key},label+' ('+items.filter(match).length+')')))),
          !!updItems?.length&&!filtered.length&&h('div',{className:'rc-note'},tr('没有符合条件的更新项。','No matching updates.')),
          filtered.map(updRow)) : null)
    }
    // END managed pool controls
    function rowResult(id) {
      if(actionRow!==String(id) || !['test','reconnect','enable'].includes(actionTarget)) return null
      const pending=busy===actionTarget
      if(!feedback && !pending)return null
      return h('div',{'data-rc-result':String(id),role:feedback?.kind==='error'?'alert':'status',className:feedback?.kind==='error'?'dshws-next-error':'dshws-next-notice'},
        pending?(actionTarget==='reconnect'?tr('正在重连，请稍候…','Reconnecting…'):tr('正在处理…','Working…')):feedback.text,
        '')
    }
    function followLabel(mode){
      return mode==='pool'?tr('跟随公共池','Follow pool'):mode==='main'?tr('跟随主界面','Follow Main'):tr('本地独立','Local only')
    }
    async function applyFollow(choice){
      if(lock.current || !isHall() || !following?.revision)return
      lock.current=true;setBusy('follow');showFollowMessage(null);setActionRow('')
      try {
        const response=await requestRef.current('/resource-follow',{...choice,confirmed:true,revision:following.revision})
        if(!alive.current)return
        if(!response?.ok)throw Error(response?.error||tr('配置已变化，请刷新。','Settings changed. Refresh first.'))
        setFollowing(response);chooseFollow(null)
        showFollowMessage({id:choice.id,text:tr('已保存。','Saved.')})
      } catch(e){if(alive.current)showFollowMessage({id:choice.id,error:true,text:e.message})}
      finally {lock.current=false;if(alive.current)setBusy('')}
    }
    function renderFollow(row){
      if(row.kind!=='plugin' || !Array.isArray(following?.rows))return null
      const items=following.rows.filter(v=>v.id===row.id)
      if(!items.length)return null
      const choice=followChoice?.id===row.id?followChoice:null
      const conflict=items.find(v=>v.status==='conflict')
      const button=(label,action,key)=>h('button',{key,type:'button',className:'dshws-btn dshws-btn-sm',disabled:!!busy,onClick:action},label)
      return h('div',{'data-follow-id':row.id,className:'rc-group'},
        h('strong',null,tr('插件设置来源','Plugin settings source')),
        items.map(v=>h('div',{key:v.targetId,className:'rc-actions'},h('span',null,targetName(v.targetId)),
          pill(followLabel(v.mode),v.mode==='local'?'muted':'accent','config-source'),
          v.status==='blocked'?h('span',{className:'rc-note'},tr('独立、停用、受保护或无法核实挂载','Separate, disabled, protected or unverified mount')):null,
          isHall() && v.choices.filter(m=>m!==v.mode).map(mode=>button(followLabel(mode),()=>chooseFollow({id:row.id,action:'set',mode,targetId:v.targetId}),mode)))),
        conflict && h('div',{className:'rc-warn',role:'status'},tr('差异字段未同步。可在大厅选择一方的全部可共享设置：','Conflicting fields not synced. Choose a source for all eligible settings in the Hall:'),
          isHall() && conflict.conflictIds.map(targetId=>button(targetName(targetId),()=>chooseFollow({id:row.id,action:'resolve',targetId}),targetId))),
        choice && h('div',{className:'rc-confirm'},h('strong',null,targetName(choice.targetId)+' · '+(choice.action==='resolve'?tr('采用此实例的设置','Use settings from this instance'):followLabel(choice.mode))),
          h('p',null,choice.mode==='local'?tr('保留现有设置，以后独立修改。','Keep the current settings and stop following.'):tr('将同步同一来源的可共享字段，后续修改会双向传播。凭据、端口、权限和业务数据不参与。','Eligible fields will sync both ways within this source. Credentials, ports, permissions and plugin data stay separate.')),
          button(tr('确认','Confirm'),()=>applyFollow(choice)),button(tr('取消','Cancel'),()=>chooseFollow(null))),
        followMessage?.id===row.id && h('span',{role:followMessage.error?'alert':'status'},followMessage.text))
    }
    function rowButton(action, text, id, target, extra, variant) {
      if((action==='reconnect'||action==='connector-reconnect') && busy==='reconnect' && actionRow===String(id))text=tr('重连中…','Reconnecting…')
      var props = {
        type: 'button',
        className: 'dshws-btn dshws-btn-sm' + (variant === 'primary' ? ' dshws-btn-primary' : '') + (variant === 'danger' ? ' dshws-btn-danger' : ''),
        'data-rc-action': action,
        'data-rc-id': String(id),
        disabled: !!busy,
        onClick: extra,
      }
      if (target !== undefined && target !== null) props['data-rc-target'] = String(target)
      return h('button', props, text)
    }

    function renderEditor(row, rid, supported, existing) {
      if (!editor || String(editor.id) !== rid) return null
      var editing = editor.kind === 'edit'
      var targets = targetsFor(row)
      if (editing && editor.targetId && !targets.some(function (t) { return t.id === String(editor.targetId) })) targets.push({ id: String(editor.targetId), name: targetName(editor.targetId) })
      const isolated = spaceMap.get(editor.targetId)?.isolationMode === 'isolated'
      var isAllowed = (!isolated || editor.mode === 'independent') && (supported.indexOf(editor.mode) !== -1 || !!(existing && existing.mode === editor.mode))
      var isPublic = row.visibility === 'public'
      var warning = modeWarningText(row, editor.mode)
      var showScope = isPoolScopedMcp(row) && editor.mode === 'scoped'
      return h('div', { className: 'rc-editor', 'data-rc-editor': rid },
        h('h3', null, editing ? tr('编辑接入：', 'Edit attachment: ') + row.name : tr('接入到实例：', 'Attach resource: ') + row.name),
        h('div', { className: 'rc-editor-grid' },
          h('label', { className: 'rc-field' },
            h('span', null, tr('目标实例', 'Target instance')),
            h('select', { className: 'dshws-select', 'data-rc-editor-target': rid, value: String(editor.targetId || ''), disabled: !!busy || editing, 'aria-label': tr('目标实例', 'Target instance'), onChange: function (e) { changeEditorTarget(row, e.target.value) } },
              targets.map(function (t) { return h('option', { key: t.id, value: t.id }, t.name + (t.id === spaceId ? ' · ' + tr('当前空间', 'This workspace') : '')) })))),
        h('fieldset', { className: 'rc-mode-field' },
          h('legend', null, isolated ? tr('隔离空间仅支持独立副本','Isolated workspaces require independent copies') : tr('共享档位', 'Sharing mode')),
          h('div', { className: 'rc-mode-list' },
            MODES.filter(m => !isolated || m === 'independent').map(function (m) {
              var supportedMode = supported.indexOf(m) !== -1
              var keepExisting = !!(existing && existing.mode === m)
              var allowed = supportedMode || keepExisting
              return h('label', { key: m, className: 'rc-mode', 'data-checked': editor.mode === m, 'data-disabled': !allowed, 'data-rc-mode-option': m, title: allowed ? undefined : modeUnsupportedReason(row, m) },
                h('input', { type: 'radio', name: 'rc-mode-' + rid, value: m, checked: editor.mode === m, disabled: !!busy || !allowed, 'data-rc-mode-input': m, onChange: function () { setEditor(Object.assign({}, editor, { mode: m, scopeError: '' })); setConfirm(null) } }),
                h('span', { className: 'rc-mode-body' }, h('strong', null, modeLabel(m, row)), h('span', { className: 'dshws-next-muted' }, modeDescription(m, row))))
            }))),
        warning ? h('div', { className: 'rc-confirm', role: 'note', 'data-rc-mode-warning': rid, 'data-rc-warning-mode': editor.mode },
          h('span', null, warning)) : null,
        showScope ? h('label', { className: 'rc-field', 'data-rc-scope-field': rid },
          h('span', null, tr('实例配置（可选 JSON 对象）', 'Instance scope config (optional JSON object)')),
          h('textarea', {
            className: 'dshws-input rc-args', 'data-rc-scope-config': rid, 'data-rc-role': 'scope-config',
            rows: 3, value: editor.scopeText || '', disabled: !!busy,
            'aria-label': tr('实例配置 JSON 对象', 'Instance scope config JSON object'),
            'aria-invalid': editor.scopeError ? true : undefined,
            placeholder: '{ "tenant": "blue", "shard": 1 }',
            onChange: function (e) { setEditor(Object.assign({}, editor, { scopeText: e.target.value, scopeError: '' })); if (confirm) setConfirm(null) },
          }),
          h('span', { className: 'rc-note', 'data-rc-role': 'scope-config-note' }, tr('可选。仅保存到本绑定，不在公有清单披露；留空则不提交、不覆盖已有配置。仅限平面 JSON 对象：短字母数字字段、字符串/数字/布尔/null 原始标量，禁止凭据和路径，最多 32 个字段、2 KB。', 'Optional. Saved only on this attachment and never disclosed in the public catalog. Leave blank to omit it and keep any existing setting unchanged. Flat JSON object only: short alphanumeric field names, string/number/boolean/null scalars, no credentials or paths, at most 32 fields and 2 KB.'))) : null,
        editor.scopeError ? h('p', { role: 'alert', className: 'dshws-next-error', 'data-rc-scope-error': rid }, editor.scopeError) : null,
        h('div', { className: 'rc-impact', role: 'note', 'data-rc-impact': rid },
          h('strong', null, tr('授权与影响', 'Authorization and impact')),
          h('span', null, !isPublic ? tr('当前资源为私有，需先开放共享后才能接入。', 'This resource is private. Share it publicly before attaching.')
            : !editor.targetId ? tr('没有可接入的目标实例；该资源属于当前来源，不能接回自己。', 'No eligible target instance is available. A row cannot be attached back to its own source.')
            : modeImpact(isAllowed ? editor.mode : '', row, editor.targetId)),
          h('span', { className: 'dshws-next-muted' }, tr('保存绑定会启用该接入；要暂停请使用绑定行的「停用」。服务端仍会核对权限、来源保护和待审批，提交不会自动批准。', 'Saving an attachment enables it; use Disable on the binding row to pause it. The server still checks permissions, source protection and approvals; submitting never auto-approves.'))),
        h('div', { className: 'rc-actions' },
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'submit-bind', 'data-rc-id': rid, disabled: !!busy || !editor.targetId || !editor.mode || !isAllowed || !isPublic, onClick: function () { return submitEditor(row) } }, editing ? tr('保存绑定', 'Save binding') : tr('确认接入', 'Confirm attach')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'close-editor', 'data-rc-id': rid, disabled: !!busy, onClick: function () { setEditor(null); setConfirm(null) } }, tr('取消', 'Cancel'))))
    }

    function renderEditorSection(row, rid) {
      var list = bindingsOf(row).filter(b=>!spaceId || b.spaceId === spaceId)
      var supported = rowModes(row)
      var existing = editor && String(editor.id) === rid ? bindingFor(row, editor.targetId) : null
      return h(React.Fragment, null,
        list.length > 0 && h('div', { className: 'rc-bindings', 'data-rc-bindings': rid },
          h('div', { className: 'rc-bindings-head' }, h('span', null, tr('已接入实例', 'Attached instances')), h('span', { className: 'dshws-badge' }, String(list.length))),
          list.map(function (b, index) {
            var targetId = String(b.spaceId === undefined || b.spaceId === null ? '' : b.spaceId)
            var st = statusInfo(b.status)
            var bindingWarning = modeWarningText(row, b.mode)
            return h('div', { key: targetId || ('binding-' + index), className: 'rc-binding', 'data-rc-binding': targetId, 'data-rc-binding-id': rid },
              h('div', { className: 'rc-binding-info' },
                h('strong', null, targetName(b.spaceId)),
                targetId === spaceId && spaceId ? pill(tr('本空间', 'This workspace'), 'accent', 'current-target') : null,
                h('span', { className: 'rc-bind-mode', 'data-rc-role': 'binding-mode', title: bindingWarning || undefined }, modeLabel(b.mode, row)),
                bindingWarning ? pill(isCompatibilityWhitelist(row, b.mode) ? tr('非真实同进程', 'Not same-runtime') : tr('未验证', 'Unverified'), 'warn', 'binding-mode-warning', { title: bindingWarning }) : null,
                pill(b.enabled === true ? tr('已启用', 'Enabled') : b.enabled === false ? tr('已停用', 'Disabled') : tr('启用未报告', 'Enablement not reported'), b.enabled === true ? 'ok' : 'muted', 'binding-enabled'),
                pill(st.text, st.tone, 'binding-status')),
              h('div', { className: 'rc-actions' },
                rowButton('edit-binding', tr('编辑', 'Edit'), row.id, targetId, function () { openEdit(row, b) }),
                srcOf(row) !== 'pool' ? rowButton('sync', tr('同步配置', 'Sync config'), row.id, targetId, function () { return guideSync(row, b) }) : null,
                rowButton('binding-enable', b.enabled === true ? tr('停用'+targetName(targetId)+'的接入', 'Disable for '+targetName(targetId)) : tr('启用'+targetName(targetId)+'的接入', 'Enable for '+targetName(targetId)), row.id, targetId, function () { return toggleBindingEnabled(row, b) }),
                rowButton('unbind', tr('仅解除'+targetName(targetId)+'接入', 'Detach only '+targetName(targetId)), row.id, targetId, function () { return askUnbind(row, b) }, 'danger')))
          })),
        list.length === 0 && h('p', { className: 'dshws-next-muted', 'data-rc-bindings-empty': rid }, tr('尚未接入任何实例。', 'Not attached to any instance.')),
        renderEditor(row, rid, supported, existing),
        renderConfirmBlock(rid))
    }

    function archiveButton(action, text, rid, archiveId, onClick, variant) {
      return h('button', {
        type: 'button',
        className: 'dshws-btn dshws-btn-sm' + (variant === 'primary' ? ' dshws-btn-primary' : '') + (variant === 'danger' ? ' dshws-btn-danger' : ''),
        'data-rc-action': action,
        'data-rc-id': String(rid),
        'data-rc-archive-id': String(archiveId),
        disabled: !!busy,
        onClick: onClick,
      }, text)
    }

    function renderVersionSection(row, rid) {
      if (srcOf(row) !== 'pool') return null
      var pending = pendingOf(row)
      var versions = versionsOf(row)
      var hall = isHall()
      if (!hall && !pending && !versions.length) return null
      var pendingTitle = pending
        ? (pending.kind === 'restore'
          ? tr('待生效恢复：v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version), 'Queued restore: v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version))
          : tr('待生效迁移：v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version), 'Queued switch: v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version)))
        : ''
      return h('div', { className: 'rc-versions', 'data-rc-versions': rid },
        h('div', { className: 'rc-versions-head' },
          h('strong', null, tr('版本与迁移', 'Versions and migration')),
          hall
            ? h('span', { className: 'dshws-next-muted' }, tr('仅大厅可恢复、删除或取消排队', 'Restore, delete and cancel are hall-only'))
            : h('span', { className: 'dshws-next-muted' }, tr('只读：变更请到大厅', 'Read-only: make changes in the Hall'))),
        pending ? h('div', { className: 'rc-pending', 'data-rc-pending': rid },
          h('strong', null, pendingTitle),
          pending.requestedAt && timeLabel(pending.requestedAt)
            ? h('span', { className: 'rc-meta', 'data-rc-role': 'pending-requested' }, tr('请求时间：', 'Requested: ') + timeLabel(pending.requestedAt))
            : null,
          typeof pending.archiveId === 'string' && pending.archiveId
            ? h('span', { className: 'rc-meta', 'data-rc-role': 'pending-archive' }, tr('归档引用：', 'Archive: ') + pending.archiveId)
            : null,
          h('span', { className: 'dshws-next-muted' }, tr('等待引用此资源的现有实例空闲后切换，不会自动中断任务。', 'Applies once attached instances are idle; running work is never interrupted automatically.')),
          hall ? h('div', { className: 'rc-actions' },
            rowButton('cancel-update', tr('取消排队', 'Cancel queued switch'), row.id, null, function () { return askCancelUpdate(row, pending) }, 'danger')) : null) : null,
        versions.length ? h('div', { 'data-rc-version-list': rid }, versions.map(function (v, index) {
          var stamp = timeLabel(v.archivedAt)
          return h('div', { key: String(v.archiveId) + '-' + index, className: 'rc-version', 'data-rc-version': String(v.archiveId) },
            h('div', { className: 'rc-version-info' },
              h('strong', null, 'v' + versionLabel(v.version)),
              pill(tr('归档版本', 'Archived release'), 'muted', 'version-state'),
              stamp ? h('span', { className: 'rc-meta', 'data-rc-role': 'version-archived-at' }, tr('归档时间：', 'Archived: ') + stamp) : null),
            hall ? h('div', { className: 'rc-actions' },
              archiveButton('restore-version', tr('恢复此版本', 'Restore version'), row.id, v.archiveId, function () { return askRestoreVersion(row, v) }, 'primary'),
              archiveButton('delete-version', tr('删除此版本', 'Delete version'), row.id, v.archiveId, function () { return askDeleteVersion(row, v) }, 'danger')) : null)
        })) : (hall ? h('p', { className: 'rc-note', 'data-rc-versions-empty': rid }, tr('尚无归档版本。', 'No archived versions yet.')) : null))
    }

    function renderMigrationPreview(row, rid, list) {
      if (!isHall() || row.kind !== 'plugin') return null
      // Bound plugins only: first pass is a list derived from the current
      // attachments with per-item operations. Never invent same-runtime
      // isolation for a resource kind that cannot provide it.
      if (srcOf(row) !== 'pool' && !list.length) return null
      return h('div', { className: 'rc-migration', 'data-rc-migration': rid },
        h('strong', null, tr('迁移预览', 'Migration preview')),
        h('p', { className: 'rc-note' }, tr('基于当前已接入的实例（现有绑定）列出；可逐项编辑档位、停用或断开以释放引用。只有公共池自有且经协议验证声明支持的 MCP 可使用 scoped 同进程分实例档；插件白名单只是兼容引入，由目标实例自己的进程加载，不冒充同进程。', 'Derived from the currently attached instances (existing bindings). Edit a tier, disable or disconnect each item to release references. Only pool-owned MCP servers with verified scoped protocol support may use the same-runtime per-instance tier; plugin allowlists are compatibility imports loaded by the target instance in its own runtime, never presented as same-runtime sharing.')),
        list.length ? h('div', { 'data-rc-migration-list': rid }, list.map(function (b, index) {
          var targetId = String(b.spaceId === undefined || b.spaceId === null ? '' : b.spaceId)
          var bst = statusInfo(b.status)
          var migrationWarning = modeWarningText(row, b.mode)
          return h('div', { key: 'mig-' + targetId + '-' + index, className: 'rc-migration-item', 'data-rc-migration-item': targetId },
            h('div', { className: 'rc-binding-info' },
              h('strong', null, targetName(b.spaceId)),
              h('span', { className: 'rc-bind-mode', title: migrationWarning || undefined }, modeLabel(b.mode, row)),
              migrationWarning ? pill(isCompatibilityWhitelist(row, b.mode) ? tr('非真实同进程', 'Not same-runtime') : tr('未验证', 'Unverified'), 'warn', 'migration-mode-warning', { title: migrationWarning }) : null,
              pill(b.enabled === true ? tr('已启用', 'Enabled') : b.enabled === false ? tr('已停用', 'Disabled') : tr('启用未报告', 'Enablement not reported'), b.enabled === true ? 'ok' : 'muted', 'migration-enabled'),
              pill(bst.text, bst.tone, 'migration-status')),
            h('div', { className: 'rc-actions' },
              rowButton('migration-edit', tr('改档', 'Edit tier'), row.id, targetId, function () { openEdit(row, b) }),
              rowButton('migration-enable', b.enabled === true ? tr('停用', 'Disable') : tr('启用', 'Enable'), row.id, targetId, function () { return toggleBindingEnabled(row, b) }),
              rowButton('migration-unbind', tr('断开', 'Disconnect'), row.id, targetId, function () { return askUnbind(row, b) }, 'danger')))
        })) : h('p', { className: 'rc-note', 'data-rc-migration-empty': rid }, tr('目前没有已接入的实例，迁移无需等待。', 'Nothing is attached, so a migration does not wait.')))
    }

    function renderConnectors() {
      if (!loaded || !connectors.length) return null
      const matched=hasFilters||view==='pool'?new Set(visibleRows.filter(r=>r.kind==='mcp').flatMap(connectorsFor)):null
      const shown=matched?connectors.filter(c=>matched.has(c)):connectors
      if (!shown.length) return null
      return h('section', { className: 'rc-connectors', 'data-rc-connectors': true, 'aria-label': tr('真实连接状态', 'Live connector status') },
        h('h3', null, tr('真实连接状态（' + shown.length + '）', 'Live connector status (' + shown.length + ')')),
        h('p', { className: 'rc-note' }, tr('来自实际服务报告的连接器状态，与是否启用、开放或已接入无关；离线时不会自动重载宿主，可按需手动重连。', 'Reported by the live service, separate from enabled, public or attached state. Offline connectors never reload a host automatically; reconnect manually when needed.')),
        shown.map(function (c, index) {
          var server = typeof c.server === 'string' && c.server ? c.server : '?'
          var cst = statusInfo(c.state)
          var host = typeof c.host === 'string' && c.host ? c.host : ''
          var code = typeof c.code === 'string' && c.code ? c.code : ''
          var reason = typeof c.reason === 'string' && c.reason ? c.reason : ''
          var source = typeof c.sourceId === 'string' && c.sourceId ? sourceLabel(c.sourceId) : tr('未报告', 'Not reported')
          var rowId = typeof c.rowId === 'string' && c.rowId ? c.rowId : ''
          var canReconnect = c.recoverable === true && rowId !== ''
          return h('div', { key: String(server) + '-' + index, className: 'rc-connector', 'data-rc-connector': server, 'data-rc-connector-index': String(index) },
            h('div', { className: 'rc-connector-head' },
              h('strong', null, server),
              pill(cst.text, cst.tone, 'connector-state'),
              typeof c.mode === 'string' && c.mode ? pill(modeLabel(c.mode, c.mode === 'scoped' ? { kind: 'mcp', sourceId: 'pool', modes: ['scoped'] } : null), 'muted', 'connector-mode') : null,
              host ? h('span', { className: 'rc-meta', 'data-rc-role': 'connector-host' }, tr('宿主：', 'Host: ') + host) : null,
              c.recoverable === true ? pill(tr('可手动重连', 'Recoverable'), 'warn', 'connector-recoverable') : null,
              c.notify === true ? pill(tr('需要提醒', 'Needs attention'), 'warn', 'connector-notify') : null),
            h('div', { className: 'rc-meta' },
              h('span', { 'data-rc-role': 'connector-source' }, tr('来源：', 'Source: ') + source),
              rowId ? h('span', null, 'ID ', h('code', null, rowId)) : null,
              code ? h('span', { 'data-rc-role': 'connector-code' }, tr('代码：', 'Code: ') + code) : null),
            reason ? h('p', { className: 'rc-desc', 'data-rc-role': 'connector-reason' }, reason) : null,
            rowId ? rowResult(rowId) : null,
            canReconnect ? h('div', { className: 'rc-actions' },
              rowButton('connector-reconnect', tr('手动重连', 'Reconnect'), rowId, null, function () {
                return runAction({ action: 'reconnect', id: rowId }, { done: tr('重连请求已提交。', 'Reconnect requested.') })
              })) : null)
        }))
    }

    function removalLabel(row) {
      const control = row.mcpControl
      return control?.sourceId === 'pool'
        ? tr('全部解除并卸载池内安装（含配置和本地授权）','Detach all and uninstall pool copy, configuration and local authorization')
        : tr('全部解除并删除'+sourceLabel(control?.sourceId || srcOf(row))+'原始连接','Detach all and delete original connector in '+sourceLabel(control?.sourceId || srcOf(row)))
    }
    function mcpCommands(row) {
      const c = row.mcpControl
      if (!isHall() && !c?.canStop) return null
      const reason = !c?.originId ? tr('无法核对来源，请刷新。','Cannot verify source. Refresh first.') :
        !c.canStop ? tr('缺少停止共享服务的权限。','Permission to stop the service is missing.') :
        !c.canDelete ? (c.sourceId==='pool'?tr('缺少卸载池内安装的权限。','Permission to uninstall the pool copy is missing.'):tr('缺少删除原始连接的权限。','Permission to delete the original connector is missing.')) : ''
      const contents = h('div',{className:'rc-actions rc-mcp-global'},
        h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-rc-action':'row-enable','data-rc-id':row.id,disabled:!!busy || !c?.canStop,
          onClick:()=>toggleRowEnabled(row)},row.enabled?tr('停止整个共享服务（保留接入）','Stop shared service; keep attachments'):tr('开启共享服务','Start shared service')),
        h('button',{type:'button',className:'dshws-btn dshws-btn-sm dshws-btn-danger','data-rc-action':'remove-all','data-rc-id':row.id,title:reason||undefined,
          disabled:!!busy || !c?.canDelete,onClick:()=>runAction({action:'remove-all',id:row.id,originId:c.originId,revision:c.revision})},removalLabel(row)),
        h('span',{className:'rc-note'},reason || tr('包括主界面；其他独立副本不变。','Includes Main; other independent copies are unchanged.')))
      return isHall() ? contents : h('details',{className:'rc-more'},h('summary',null,tr('更多','More')),contents)
    }
    function renderRow(row) {
      var id = row.id
      var rid = String(id)
      var src = srcOf(row)
      var st = statusInfo(row.status)
      var pending = pendingOf(row)
      var live = connectorsFor(row)
      var isPublic = row.visibility === 'public'
      var visibilityText = row.visibility === 'public' ? tr('公开', 'Public') : row.visibility === 'private' ? tr('私有', 'Private') : tr('共享范围未报告', 'Visibility not reported')
      var enabledText = row.enabled === true ? tr('已启用', 'Enabled') : row.enabled === false ? tr('已停用', 'Disabled') : tr('启用未报告', 'Enablement not reported')
      var list = bindingsOf(row)
      var hasEditor = !!(editor && String(editor.id) === rid)
      var canRemove = isHall() && src === 'pool' && row.removable !== false && (row.kind!=='mcp' || (row.mcpControl?.originId && row.mcpControl.sourceId!=='pool'))
      var removeBlocked = list.length > 0
      return h('article', { key: rid, className: 'rc-item', 'data-rc-row': rid, 'data-rc-kind': row.kind || '', 'data-rc-source': src, 'data-rc-origin':originOf(row) },
        h('div', { className: 'rc-item-head' },
          h('div', { className: 'rc-item-title' },
            h('h3', null, row.name || rid),
            pill(kindLabel(row.kind), 'accent', 'kind'),
            pill(originLabel(row),originOf(row)==='official'?'accent':'muted','origin'),
            pill(visibilityText, isPublic ? 'ok' : 'muted', 'visibility', src === 'main' ? { title: tr('主端资源始终共享，不能设为私有。', 'Main resources are always shared and cannot be made private.') } : null),
            pill(enabledText, row.enabled === true ? 'ok' : 'muted', 'enabled'),
            pill(st.text, st.tone, 'status'),
            pending ? pill(pending.kind === 'restore'
              ? tr('待恢复：v' + versionLabel(pending.version), 'Queued restore: v' + versionLabel(pending.version))
              : tr('待生效：v' + versionLabel(pending.version), 'Queued: v' + versionLabel(pending.version)), 'warn', 'pending') : null,
            live.map(function (c, index) {
              var ci = statusInfo(c.state)
              var host = typeof c.host === 'string' && c.host ? ' · ' + c.host : ''
              return pill(tr('连接：', 'Live: ') + ci.text + host, ci.tone, 'connector', {
                key: 'live-connector-' + index,
                'data-rc-server': typeof c.server === 'string' ? c.server : '',
              })
            }))),
        h('div', { className: 'rc-meta' },
          h('span', { 'data-rc-role': 'source' }, tr('来源：', 'Source: ') + sourceLabel(src)),
          h('span', { 'data-rc-role': 'version' }, tr('版本：', 'Version: ') + (row.version === undefined || row.version === null || row.version === '' ? tr('未报告', 'Not reported') : String(row.version))),
          row.managedBy === 'pool-install' ? pill(row.devLink ? tr('开发联接（非自包含）', 'Dev link (external)') : tr('池独立托管', 'Pool-hosted'), row.devLink ? 'warn' : 'ok', 'pool-managed') : null,
          row.lineageSummary ? h('span', { 'data-rc-role': 'lineage' }, tr('血统：', 'Lineage: ') + String(row.lineageSummary)) : null,
          row.secretSummary && row.secretSummary.count > 0 ? pill(tr('隔离凭据：', 'Secrets: ') + row.secretSummary.count, 'accent', 'secrets-count') : null,
          row.oauthStatus && row.oauthStatus.enabled ? pill(row.oauthStatus.authorized ? tr('OAuth 已授权', 'OAuth authorized') : tr('OAuth 待登录', 'OAuth sign-in needed'), row.oauthStatus.authorized ? 'ok' : 'warn', 'oauth-status') : null,
          h('span', null, 'ID ', h('code', null, rid))),
        row.description ? h('p', { className: 'rc-desc', 'data-rc-role': 'description' }, String(row.description)) : null,
        row.companionReadOnly ? h('span',{className:'rc-note'},tr('配套插件 · 请在功能开关中管理。','Companion · Managed by its feature switch.')) : h('div', { className: 'rc-actions rc-row-actions' },
          renderRenameAction(row),
          rowButton('open-bind', hasEditor ? tr('收起接入', 'Close attachment form') : (list.length ? tr('管理接入', 'Manage attachments') : tr('接入到实例', 'Attach to instance')), id, null, function () { openBind(row) }, hasEditor ? undefined : 'primary'),
          !inlineMcp && (isHall() || src===spaceId) && src !== 'pool' && isPublic ? rowButton('publish-to-pool', tr('发布到公共池', 'Publish to pool'), id, null, function () { return askPublish(row) }) : null,
          row.kind === 'mcp' ? rowButton('test', tr('测试', 'Test'), id, null, function () { return runAction({ action: 'test', id: row.id }, { done: tr('测试请求已提交。', 'Test request submitted.') }) }) : null,
          row.kind === 'mcp' ? rowButton('reconnect', tr('重连', 'Reconnect'), id, null, function () { return runAction({ action: 'reconnect', id: row.id }, { done: tr('重连请求已提交。', 'Reconnect requested.') }) }) : null,
          isHall() && src === 'pool' && row.kind === 'mcp' ? rowButton('open-pool-secrets', secretRow === rid ? tr('收起凭据/OAuth', 'Close secrets/OAuth') : tr('凭据 / OAuth', 'Secrets / OAuth'), id, null, function () { setSecretRow(secretRow === rid ? null : rid); setSecretKey(''); setSecretVal('') }) : null,
          (isHall() || src===spaceId) && src !== 'main' && row.managedBy !== 'pool-install' ? rowButton('visibility', isPublic ? tr('设为私有', 'Make private') : tr('开放共享', 'Share publicly'), id, null, function () { return toggleVisibility(row) }) : null,
          row.kind==='mcp' ? mcpCommands(row) : (isHall() || src===spaceId) && rowButton('row-enable', row.enabled === true ? tr('停用', 'Disable') : tr('启用', 'Enable'), id, null, function () { return toggleRowEnabled(row) }),
          canRemove ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-danger', 'data-rc-action': 'remove', 'data-rc-id': String(id), disabled: !!busy || removeBlocked, title: removeBlocked ? tr('请先解除全部接入', 'Unbind all attachments first') : undefined, onClick: function () { if (removeBlocked) return; return askRemove(row) } }, tr('移除', 'Remove')) : null),
        rowResult(rid),
        !row.companionReadOnly && renderFollow(row),
        renameDraft?.info?.id===rid && renderRenamePanel(),
        secretRow === rid && isHall() && src === 'pool' && row.kind === 'mcp' ? renderPoolSecretsDrawer(row) : null,
        !row.companionReadOnly && isHall() && row.kind==='plugin' && (src==='pool' || list.length>0) ? h('details',{className:'rc-migration-detail'},
          h('summary',null,tr('迁移预览','Migration preview')+' ('+list.length+')'),renderMigrationPreview(row, rid, list)) : null,
        renderVersionSection(row, rid),
        !row.companionReadOnly && renderEditorSection(row, rid))
    }

    function renderList() {
      if (!visibleRows.length) {
        var emptyText
        if (!rows.length) emptyText = tr('资源中心尚未收录任何资源。', 'No resources are registered in the Resource Center yet.')
        else if (view === 'pool' && !rows.some(function (r) { return r.visibility === 'public' })) emptyText = tr('公共池中还没有公开的资源。可将资源设为公开，或发布一个 MCP 连接器。', 'The public pool has no shared resources yet. Make a resource public or publish an MCP server.')
        else if (view==='pool' && !inView.some(row=>row.kind===activeKind)) emptyText=tr('公共池暂无此类资源。','No public resources of this kind yet.')
        else if (hasFilters) emptyText = tr('没有符合筛选条件的资源。', 'No resources match these filters.')
        else if (view === 'spaces') emptyText = tr('尚无实例来源的资源。', 'No instance-owned resources yet.')
        else emptyText = tr('没有可显示的资源。', 'No resources to display.')
        return h('div', { className: 'rc-empty', role: 'status', 'data-rc-empty': true }, emptyText)
      }
      if (view === 'pool') {
        const sections=new Map()
        for(const row of visibleRows){
          const key=originOf(row)
          if(!sections.has(key))sections.set(key,[])
          sections.get(key).push(row)
        }
        return h('div',{className:'rc-list'},Object.keys(originLabels).filter(key=>sections.has(key)).map(key=>[key,sections.get(key)]).map(([key,items])=>h('section',{key,className:'rc-group','data-rc-pool-group':key},
          h('h3',{className:'rc-group-title'},originLabels[key]+' · '+items.length),
          h('div',{className:'rc-list-inner'},items.map(renderRow)))))
      }
      if (view !== 'spaces') {
        const families = new Map()
        for (const row of visibleRows) {
          const key = row.kind === 'plugin' && row.displayFamily ? 'family:'+row.displayFamily : 'id:'+row.id
          if (!families.has(key)) families.set(key,[])
          families.get(key).push(row)
        }
        return h('div',{className:'rc-list'},Array.from(families,([key,items])=>items.length===1 ? renderRow(items[0]) :
          h('details',{key,className:'rc-family','data-rc-family':key},
            h('summary',null,h('strong',null,items[0].name),tr(' · '+items.length+' 份安装',' · '+items.length+' installations')),
            h('div',{className:'rc-list-inner'},items.map(renderRow)))))
      }
      var order = []
      var groups = new Map()
      for (var i = 0; i < visibleRows.length; i++) {
        var key = srcOf(visibleRows[i])
        if (!groups.has(key)) { groups.set(key, []); order.push(key) }
        groups.get(key).push(visibleRows[i])
      }
      var ordered = []
      for (var o = 0; o < sourceOptions.length; o++) {
        var optId = sourceOptions[o].id
        if (optId !== 'all' && optId !== 'pool' && groups.has(optId)) ordered.push(optId)
      }
      for (var j = 0; j < order.length; j++) if (ordered.indexOf(order[j]) === -1) ordered.push(order[j])
      return h('div', { className: 'rc-list' }, ordered.map(function (groupId) {
        var items = groups.get(groupId)
        var sourceRows = rows.filter(function (r) { return srcOf(r) === groupId })
        var allDisabled = sourceRows.length > 0 && sourceRows.every(function (r) { return r.enabled === false })
          var sourceControl = (!spaceId || groupId === spaceId) && groupId !== 'unknown' && groupId !== 'pool' ? h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm',
          'data-rc-action': 'source-toggle', 'data-rc-source': groupId, 'data-rc-enabled': allDisabled ? 'true' : 'false',
          disabled: !!busy,
          onClick: function () { return toggleSourceEnabled(groupId, allDisabled) },
        }, allDisabled ? tr('恢复来源', 'Allow source') : tr('停用来源', 'Disable source')) : null
        return h('section', { key: 'group-' + groupId, className: 'rc-group', 'data-rc-group': groupId },
          h('div', { className: 'rc-group-head' },
            h('h3', { className: 'rc-group-title' }, sourceLabel(groupId) + ' · ' + items.length + tr(' 项', ' items')),
            sourceControl),
          sourceControl && items.length < sourceRows.length && h('p',{className:'rc-note','data-rc-source-scope':groupId},
            tr('来源开关也会影响筛选外的 '+(sourceRows.length-items.length)+' 项资源。','The source switch also affects resources outside these filters: '+(sourceRows.length-items.length)+'.')),
          sourceControl ? renderConfirmBlock('source:' + groupId) : null,
          h('div', { className: 'rc-list-inner' }, items.map(renderRow)))
      }))
    }

    function discardPoolPlan() {
      poolRevision.current++
      setPoolPreview(null); setPoolMsg(null); setPoolConflict(null)
      if (poolPending.current?.readOnly) { poolPending.current = null; setPoolBusy('') }
    }

    async function callPoolInstall(payload, route) {
      if (poolPending.current || !alive.current) return null
      var req = requestRef.current
      if (typeof req !== 'function') { setPoolMsg({ kind: 'error', text: tr('请求函数不可用', 'Request unavailable') }); return null }
      var pending = { readOnly: payload.previewDiffOnly === true || ['preview', 'search', 'versions', 'export_manifest'].includes(payload.action) }
      poolPending.current = pending
      setPoolBusy(String(payload.action || 'busy'))
      setPoolMsg(null)
      setPoolConflict(null)
      try {
        var res = await req(route || '/pool-install', payload)
        if (!alive.current || poolPending.current !== pending) return null
        if (!res || res.ok === false) {
          if (res && res.code === 'LINEAGE_CONFLICT') setPoolConflict(res)
          setPoolMsg({ kind: 'error', text: (res && res.error) || tr('池安装操作失败', 'Pool install failed') })
          return res
        }
        return res
      } catch (e) {
        if (alive.current && poolPending.current === pending) setPoolMsg({ kind: 'error', text: (e && e.message) || tr('请求失败', 'Request failed') })
        return { ok: false, error: (e && e.message) || 'failed' }
      } finally {
        if (poolPending.current === pending) {
          poolPending.current = null
          if (alive.current) setPoolBusy('')
        }
      }
    }

    function renderPoolSecretsDrawer(row) {
      var sum = row.secretSummary || { envKeys: [], headerKeys: [], hasOAuthClientSecret: false }
      var oauth = row.oauthStatus || null
      return h('div', { className: 'rc-editor', 'data-rc-pool-secrets': row.id },
        h('h4', null, tr('池自有 MCP 隔离凭据与 OAuth（0600 独立存储 · 永不回显明文）', 'Pool MCP Isolated Secrets & OAuth (0600 store · write-only)')),
        h('div', { className: 'rc-meta' },
          h('span', null, tr('已存环境变量键：', 'Env keys: ') + ((sum.envKeys && sum.envKeys.length) ? sum.envKeys.join(', ') : tr('无', 'None'))),
          h('span', null, tr('已存请求头键：', 'Header keys: ') + ((sum.headerKeys && sum.headerKeys.length) ? sum.headerKeys.join(', ') : tr('无', 'None')))),
        h('div', { className: 'rc-form-grid' },
          h('label', { className: 'rc-field' }, h('span', null, tr('凭据类型', 'Secret type')),
            h('select', { className: 'dshws-select', 'data-rc-secret-type': row.id, value: secretType, onChange: function (e) { setSecretType(e.target.value) } },
              h('option', { value: 'env' }, tr('环境变量 (env)', 'Environment variable (env)')),
              h('option', { value: 'header' }, tr('HTTP 请求头 (headers)', 'HTTP header (headers)')),
              h('option', { value: 'oauthClientSecret' }, tr('OAuth clientSecret', 'OAuth clientSecret')))),
          secretType !== 'oauthClientSecret' ? h('label', { className: 'rc-field' }, h('span', null, tr('键名', 'Key')),
            h('input', { type: 'text', className: 'dshws-input', 'data-rc-secret-key': row.id, value: secretKey, placeholder: secretType === 'env' ? 'MY_ENV_VAR' : 'Authorization', onChange: function (e) { setSecretKey(e.target.value) } })) : null,
          h('label', { className: 'rc-field' }, h('span', null, tr('密钥值（掩码输入）', 'Secret value (masked)')),
            h('input', { type: 'password', className: 'dshws-input', 'data-rc-secret-val': row.id, value: secretVal, autoComplete: 'new-password', onChange: function (e) { setSecretVal(e.target.value) } }))),
        h('div', { className: 'rc-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'save-pool-secret', disabled: !!poolBusy,
            onClick: async function () {
              var body = { action: 'set_mcp_secrets', id: row.id }
              if (secretType === 'env') body.env = Object.fromEntries([[secretKey.trim(), secretVal]])
              else if (secretType === 'header') body.headers = Object.fromEntries([[secretKey.trim(), secretVal]])
              else body.oauthClientSecret = secretVal
              var res = await callPoolInstall(body)
              if (res && res.ok) {
                setSecretKey(''); setSecretVal('')
                setFeedback({ kind: 'ok', text: tr('池 MCP 凭据已安全保存（独立副本不会复制凭据）。', 'Pool MCP secret saved safely.') })
                await load({ quiet: true })
              }
            },
          }, tr('保存凭据', 'Save secret')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'clear-pool-secrets', disabled: !!poolBusy,
            onClick: async function () {
              var res = await callPoolInstall({ action: 'clear_mcp_secrets', id: row.id, all: true })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('已清空该池 MCP 全部隔离凭据。', 'Cleared all pool MCP secrets.') })
                await load({ quiet: true })
              }
            },
          }, tr('清空全部凭据', 'Clear all secrets')),
          oauth && oauth.enabled ? h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-oauth-login', disabled: !!poolBusy,
            onClick: async function () {
              var res = await callPoolInstall({ action: 'oauth_login', id: row.id })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('OAuth 授权已完成并独立保存至资源池。', 'OAuth authorization saved to pool.') })
                await load({ quiet: true })
              }
            },
          }, oauth.authorized ? tr('重新 OAuth 授权', 'Re-authorize OAuth') : tr('打开浏览器 OAuth 登录', 'Sign in with OAuth')) : null,
          oauth && oauth.authorized ? h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-danger', 'data-rc-action': 'pool-oauth-revoke', disabled: !!poolBusy,
            onClick: async function () {
              var res = await callPoolInstall({ action: 'oauth_revoke', id: row.id })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('已撤回并销毁池 OAuth 授权令牌。', 'Revoked pool OAuth token.') })
                await load({ quiet: true })
              }
            },
          }, tr('撤回 OAuth 授权', 'Revoke OAuth')) : null))
    }

    function renderPoolInstallPanel() {
      if (!poolOpen || !isHall()) return null
      async function requestPage(page) {
        discardPoolPlan()
        const revision=poolRevision.current
        const res=await callPoolInstall({action:'search',kind:poolKind,source:poolSource||undefined,query:poolQuery,path:poolPath||undefined,page,lang:tr('zh','en')})
        if (revision===poolRevision.current&&res&&res.ok!==false&&Array.isArray(res.items)) {
          setPoolPages({page,more:res.more===true});setPoolLimit(8);setPoolSearchRows(res.items)
        }
      }
      function poolInputKey() {
        return JSON.stringify([poolTab, poolKind, poolName, poolSource, poolQuery, poolVersion, poolPath, poolBin,
          poolArgs, poolDesc, poolPaste, poolMode, poolLocalPath, poolOAuthOn, poolOAuthClientId, poolOAuthScope, poolOAuthPort, manifestJson])
      }
      function currentPlan() {
        return poolPreview && poolPreview.revision === poolRevision.current && poolPreview.key === poolInputKey()
      }
      function consumePlan() {
        if (!currentPlan() || poolPending.current) return false
        discardPoolPlan()
        return true
      }
      async function previewPoolPlan(payload, route) {
        discardPoolPlan()
        var revision = poolRevision.current, key = poolInputKey()
        var res = await callPoolInstall(payload, route)
        if (alive.current && revision === poolRevision.current && res?.ok) setPoolPreview({ ...res, revision, key })
      }
      function renderPromptAction(local) {
        var body = local ? { action: 'import_local', kind: 'prompt', mode: poolMode, name: poolName.trim(), paste: poolPaste, localPath: poolLocalPath.trim() || undefined }
          : { action: 'define_prompt', name: poolName.trim(), text: poolPaste, description: poolDesc.trim() || undefined }
        if (!currentPlan() || !poolPreview.diffToken) {
          return h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', disabled: !!poolBusy,
            'data-rc-action': local ? 'pool-import-local' : 'pool-define-submit',
            onClick: function () { return previewPoolPlan({ ...body, previewDiffOnly: true }) }
          }, poolBusy ? tr('处理中…', 'Working…') : tr('预览提示词差异', 'Preview prompt changes'))
        }
        return h('div', { className: 'rc-confirm', 'data-rc-prompt-diff': true },
          h('strong', null, poolPreview.isUpdate ? (poolPreview.changed ? tr('同名提示词正文有变化', 'Existing prompt text will change') : tr('同名提示词正文相同', 'Existing prompt text is unchanged')) : tr('新提示词', 'New prompt')),
          h('div', { className: 'rc-form-grid' },
            poolPreview.isUpdate ? h('label', { className: 'rc-field' }, tr('当前正文', 'Current text'), h('textarea', { className: 'dshws-input rc-args', readOnly: true, rows: 5, value: poolPreview.previousText })) : null,
            h('label', { className: 'rc-field' }, tr('待写入正文', 'Proposed text'), h('textarea', { className: 'dshws-input rc-args', readOnly: true, rows: 5, value: poolPreview.incomingText }))),
          h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-confirm-prompt', disabled: !!poolBusy,
              onClick: async function () {
                if (!consumePlan()) return
                var res = await callPoolInstall({ ...body, confirmed: true, diffToken: poolPreview.diffToken })
                if (!res?.ok) return
                setFeedback({ kind: 'ok', text: tr('提示词已保存到公共资源池。', 'Prompt saved to pool.') })
                await load({ quiet: true })
              }
            }, poolPreview.isUpdate ? tr('确认更新提示词', 'Confirm prompt update') : tr('确认新增提示词', 'Confirm new prompt')),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: discardPoolPlan }, tr('取消', 'Cancel'))))
      }
      function renderManifestPlan() {
        if (!currentPlan() || !Array.isArray(poolPreview.rows)) return null
        var labels = {
          ready: tr('将新增', 'Add'), manual: tr('需手动补装', 'Install manually'), exists: tr('已存在，跳过', 'Already exists; skipped'),
          invalid: tr('来源或版本未通过校验', 'Source or version not verified'), duplicate: tr('清单内重名，已跳过', 'Duplicate; skipped'),
          installed: tr('已重建', 'Restored'), failed: tr('重建失败，请重新预览', 'Failed; preview again')
        }
        return h('div', { className: 'rc-confirm', 'data-rc-manifest-results': true },
          h('p', { role: 'status' }, poolPreview.installed != null
            ? tr('已重建 / 失败 / 跳过：', 'Restored / failed / skipped: ') + [poolPreview.installed, poolPreview.failed, poolPreview.skipped].join(' / ')
            : poolPreview.ready ? tr('将公开新增以下通过校验的资源，不覆盖已有项。请核对来源、启动参数和提示词正文；第三方代码可能在使用时运行。', 'Verified entries will be added publicly, never overwritten. Review sources, arguments and prompt text. Third-party code may run when used.')
              : tr('没有可新增的资源。', 'No new resources to add.')),
          h('ol', null, poolPreview.rows.map(function (row, i) {
            return h('li', { key: i, 'data-rc-manifest-status': row.status },
              h('strong', null, labels[row.status]), ' ', [row.kind, row.name, row.version, row.source, row.path,
                row.bin && 'bin: ' + row.bin, row.args?.length ? JSON.stringify(row.args) : '',
                row.oauth && tr('需重新授权 OAuth：', 'Sign in to OAuth again: ') + JSON.stringify(row.oauth)].filter(Boolean).join(' · '))
          })),
          poolPreview.token ? h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-confirm-manifest', disabled: !!poolBusy,
              onClick: async function () {
                if (!consumePlan()) return
                var revision = poolRevision.current
                var result = await callPoolInstall({ action: 'confirm', token: poolPreview.token, confirmed: true }, '/pool-manifest')
                if (!result?.ok) return
                if (poolRevision.current === revision) setPoolPreview({ ...result, revision, key: poolInputKey() })
                setFeedback({ kind: result.failed ? 'error' : 'ok', text: tr('清单重建：成功 / 失败 / 跳过 ', 'Manifest restore: restored / failed / skipped ') + [result.installed, result.failed, result.skipped].join(' / ') })
                await load({ quiet: true })
              }
            }, tr('确认批量重建', 'Confirm restore') + ' (' + poolPreview.ready + ')'),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: discardPoolPlan }, tr('取消', 'Cancel'))) : null)
      }
      var buildOAuth = function () {
        if (!poolOAuthOn) return undefined
        var out = { enabled: true }
        if (poolOAuthClientId.trim()) out.clientId = poolOAuthClientId.trim()
        if (poolOAuthScope.trim()) out.scope = poolOAuthScope.trim()
        if (poolOAuthPort.trim()) out.redirectPort = Number(poolOAuthPort.trim())
        return out
      }
      return h('section', { className: 'rc-form', 'data-rc-pool-install': true, 'aria-label': tr('安装到公共资源池', 'Install directly to Resource Pool') },
        h('h3', null, tr('安装到公共资源池（完全独立托管 · 不挂靠任何空间）', 'Install directly into Public Resource Pool (standalone · zero workspace required)')),
        h('p', { className: 'dshws-next-muted' }, tr('资源池与主界面同构：装入资源始终公开共享在池中，0 绑定待命或懒启动；同名同源走版本升级，同名异物强制拦截不覆盖。', 'Pool-installed resources stay public in the pool with zero workspace attachments; same lineage upgrades cleanly while conflicting same-name assets are refused.')),
        h('div', { className: 'dshws-next-steps rc-tabs', role: 'group' },
          [['online', tr('在线安装', 'Online')], ['local', tr('本地导入 / 开发联接', 'Local / Dev link')], ['manual', tr('手动定义（MCP / 提示词）', 'Manual (MCP / Prompt)')], ['manifest', tr('清单导出与重建', 'Export / restore')]].map(function (pair) {
            return h('button', { key: pair[0], type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-pool-tab': pair[0], 'aria-pressed': poolTab === pair[0], onClick: function () {
              discardPoolPlan(); setPoolTab(pair[0]); setPoolSearchRows(null)
              if ((pair[0] === 'online' && ['preset', 'prompt'].includes(poolKind)) || (pair[0] === 'manual' && poolKind !== 'prompt')) setPoolKind('mcp')
            } }, pair[1])
          })),
        poolTab === 'online' ? h('div', { className: 'dshws-next-stack' },
          h('div', { className: 'rc-form-grid' },
            h('label', { className: 'rc-field' }, h('span', null, tr('资源类型', 'Kind')),
              h('select', { className: 'dshws-select', 'data-rc-pool-field': 'kind', value: poolKind, onChange: function (e) { discardPoolPlan(); setPoolKind(e.target.value); setPoolSearchRows(null) } },
                h('option', { value: 'mcp' }, tr('MCP 连接器（Registry / npm / HTTPS）', 'MCP server')),
                h('option', { value: 'plugin' }, tr('插件（社区市场 / npm）', 'Plugin (market / npm)')),
                h('option', { value: 'skill' }, tr('技能（GitHub）', 'Skill (GitHub)')),
                h('option', { value: 'tool' }, tr('轻量 JS 工具（GitHub）', 'JS tool (GitHub)')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('搜索词', 'Search query')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'query', value: poolQuery, placeholder: tr('输入关键字搜索市场 / GitHub', 'Search keyword'), onChange: function (e) { discardPoolPlan(); setPoolQuery(e.target.value); setPoolSearchRows(null) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('或直接填写来源（包名 / 仓库 / URL）', 'Or enter source (npm / repo / URL)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'source', value: poolSource, placeholder: poolKind === 'skill' ? 'anthropics/skills' : 'package-name or https://...', onChange: function (e) { discardPoolPlan(); setPoolSource(e.target.value);setReleases(null);setPoolVersion('');if(['skill','tool'].includes(poolKind))setPoolSearchRows(null) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('版本 / 分支（可选）', 'Version / ref (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'version', value: poolVersion, placeholder: 'latest', onChange: function (e) { discardPoolPlan(); setPoolVersion(e.target.value) } }),
              ['plugin','mcp'].includes(poolKind)&&poolSource.trim()&&h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-rc-action':'pool-versions',disabled:!!poolBusy,onClick:async()=>{
                const revision=poolRevision.current
                const res=await callPoolInstall({action:'versions',source:poolSource.trim(),kind:poolKind})
                if(revision===poolRevision.current&&Array.isArray(res?.versions))setReleases({kind:poolKind,source:poolSource,items:res.versions})
              }},poolBusy==='versions'?tr('查询中…','Checking…'):tr('查可选版本','List versions')),
              releases?.source===poolSource&&releases.kind===poolKind&&h('select',{className:'dshws-select','aria-label':tr('可选版本','Available versions'),'data-rc-releases':true,value:poolVersion,onChange:e=>{discardPoolPlan();setPoolVersion(e.target.value)}},
                h('option',{value:''},tr('默认版本 (latest)','Default (latest)')),releases.items.slice(0,250).map(v=>h('option',{key:v,value:v},v)))),
            (poolKind === 'skill' || poolKind === 'tool') ? h('label', { className: 'rc-field' }, h('span', null, tr('仓库内路径', 'Repo path')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'path', value: poolPath, placeholder: 'skills/my-skill', onChange: function (e) { discardPoolPlan(); setPoolPath(e.target.value) } })) : null,
            poolKind === 'mcp' ? h('label', { className: 'rc-field' }, h('span', null, tr('MCP 名称（可选）', 'MCP name (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'name', value: poolName, placeholder: 'my-mcp', onChange: function (e) { discardPoolPlan(); setPoolName(e.target.value) } })) : null,
            poolKind === 'mcp' ? h('label', { className: 'rc-field' }, h('span', null, tr('启动入口 bin（多入口包可选）', 'Bin (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'bin', value: poolBin, onChange: function (e) { discardPoolPlan(); setPoolBin(e.target.value) } })) : null),
          h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'pool-search', disabled: !!poolBusy, onClick:()=>requestPage(1) }, poolBusy === 'search' ? tr('搜索中…', 'Searching…') : tr('在线搜索', 'Search')),
            poolSearchRows&&(poolPages.page>1||poolPages.more)&&h('div',{className:'rc-actions'},
              h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:!!poolBusy||poolPages.page<=1,onClick:()=>requestPage(poolPages.page-1)},tr('上一页','Previous')),
              h('span',null,tr('页码 ','Page ')+poolPages.page),h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-rc-action':'pool-next',disabled:!!poolBusy||!poolPages.more,onClick:()=>requestPage(poolPages.page+1)},tr('下一页','Next'))),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-preview', disabled: !!poolBusy || !poolSource.trim(), onClick: async function () {
              await previewPoolPlan({ action: 'preview', kind: poolKind, source: poolSource.trim(), version: poolVersion.trim() || undefined, path: poolPath.trim() || undefined, name: poolName.trim() || undefined, bin: poolBin.trim() || undefined, args: poolArgs.trim() ? parseArgs(poolArgs) : undefined, oauth: buildOAuth() })
            } }, poolBusy === 'preview' ? tr('预览中…', 'Previewing…') : tr('预览校验', 'Preview & verify'))),
          poolSearchRows && h('div',{className:'rc-note',role:'status','data-rc-pool-count':true},poolSearchRows.length
            ? tr('本次搜索显示 ','Showing ')+Math.min(poolLimit,poolSearchRows.length)+' / '+poolSearchRows.length
            : tr('没有找到匹配的资源。请换个关键词或直接填写来源。','No matches. Try another keyword or enter a source directly.')),
          poolSearchRows?.length ? h('div', { className: 'rc-list' }, poolSearchRows.slice(0, poolLimit).map(function (it, idx) {
            return h('div', { key: idx, className: 'rc-item' },
              h('div', { className: 'rc-meta' }, h('strong', null, it.title || it.name || it.source), h('span', null, it.version || ''), h('span', null, it.description || '')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'pool-select-source', onClick: function () { discardPoolPlan(); setPoolSource(it.source || it.name || ''); setPoolPath(it.path || ''); setPoolVersion(it.version || ''); setPoolName(it.name || ''); setPoolBin('') } }, tr('选用此来源', 'Select')))
          })) : null,
          poolSearchRows?.length>poolLimit && h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-rc-action':'pool-more',onClick:()=>setPoolLimit(n=>n+8)},tr('显示更多结果','Show more results')),
          currentPlan() && poolPreview.preview ? h('div', { className: 'rc-confirm', 'data-rc-pool-preview': true },
            h('p', null, tr('预览通过：', 'Verified preview: ') + poolPreview.preview.name + ' v' + poolPreview.preview.version + ' · ' + (poolPreview.preview.lineageSummary || '')),
            poolPreview.token ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-confirm-install', disabled: !!poolBusy, onClick: async function () {
              if (!consumePlan()) return
              var res = await callPoolInstall({ action: poolPreview.isUpdate ? 'update' : 'install', token: poolPreview.token })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('已安装到公共资源池（始终公开 · 0 绑定独立托管）。', 'Installed into Public Resource Pool.') })
                await load({ quiet: true })
              }
            } }, poolBusy === 'install' || poolBusy === 'update' ? tr('安装中…', 'Installing…') : (poolPreview.isUpdate ? tr('确认升级池版本', 'Confirm pool update') : tr('确认安装到公共池', 'Confirm install to pool'))) : h('p', null, tr('此包有多个 bin 入口，请填写 bin 后重新预览：', 'Multiple bins available; pick one: ') + (poolPreview.preview.bins || []).join(', '))) : null) : null,
        poolTab === 'local' ? h('div', { className: 'dshws-next-stack' },
          h('div', { className: 'rc-form-grid' },
            h('label', { className: 'rc-field' }, h('span', null, tr('资源类型', 'Kind')),
              h('select', { className: 'dshws-select', 'data-rc-pool-local': 'kind', value: poolKind, onChange: function (e) { discardPoolPlan(); setPoolKind(e.target.value) } },
                h('option', { value: 'plugin' }, tr('插件（目录 / .tgz / .zip）', 'Plugin (dir / .tgz / .zip)')),
                h('option', { value: 'mcp' }, tr('MCP（目录 / .tgz / mcpServers JSON）', 'MCP (dir / .tgz / JSON)')),
                h('option', { value: 'skill' }, tr('技能（目录 / .zip / SKILL.md）', 'Skill')),
                h('option', { value: 'tool' }, tr('轻量 JS 工具（.mjs / 粘贴）', 'JS tool')),
                h('option', { value: 'preset' }, tr('预设（文件 / 目录 / .zip）', 'Preset')),
                h('option', { value: 'prompt' }, tr('提示词（prompts.json / 正文）', 'Prompt')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('托管模式', 'Hosting mode')),
              h('select', { className: 'dshws-select', 'data-rc-pool-local': 'mode', value: poolMode, onChange: function (e) { discardPoolPlan(); setPoolMode(e.target.value) } },
                h('option', { value: 'copy' }, tr('物理拷贝进池（推荐 · 自包含脱离原目录）', 'Copy into pool (self-contained)')),
                h('option', { value: 'devLink' }, tr('本地开发只读联接 devLink（依赖本机目录）', 'Dev link read-only (external dir)')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('本机绝对路径（目录 / .tgz / .zip / 文件）', 'Local absolute path')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-local': 'localPath', value: poolLocalPath, placeholder: 'D:\\path\\to\\asset', onChange: function (e) { discardPoolPlan(); setPoolLocalPath(e.target.value) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('名称（可选覆盖）', 'Name (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-local': 'name', value: poolName, onChange: function (e) { discardPoolPlan(); setPoolName(e.target.value) } }))),
          h('label', { className: 'rc-field' }, h('span', null, tr('或直接粘贴内容（SKILL.md / JS 代码 / 预设 / 提示词 / mcpServers JSON）', 'Or paste content directly')),
            h('textarea', { className: 'dshws-input rc-args', 'data-rc-pool-local': 'paste', rows: 4, value: poolPaste, onChange: function (e) { discardPoolPlan(); setPoolPaste(e.target.value) } })),
          poolMode === 'copy' && (poolKind === 'plugin' || poolKind === 'mcp') ? h('label', { className: 'rc-ack' },
            h('input', { type: 'checkbox', checked: poolInstallDeps, onChange: function (e) { setPoolInstallDeps(Boolean(e.target.checked)) } }),
            h('span', null, tr('若缺少 node_modules，允许池联网执行 npm install --ignore-scripts 补齐第三方依赖', 'Allow npm install --ignore-scripts if dependencies are missing'))) : null,
          poolKind === 'prompt' && !poolPaste.trim() ? h('p', { className: 'dshws-next-muted' }, tr('文件批量导入只新增。要更新同名提示词，请填写名称后逐项预览。', 'Batch imports only add new prompts. Enter a prompt name to review and update it individually.')) : null,
          poolKind === 'prompt' && (poolPaste.trim() || poolName.trim()) ? renderPromptAction(true) : h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-import-local', disabled: !!poolBusy, onClick: async function () {
              var res = await callPoolInstall({ action: 'import_local', kind: poolKind, mode: poolMode, localPath: poolLocalPath.trim() || undefined, paste: poolPaste.trim() || undefined, name: poolName.trim() || undefined, installDeps: poolInstallDeps })
              if (res && res.ok) {
                setPoolLocalPath(''); setPoolPaste('')
                setFeedback({ kind: 'ok', text: res.secretNotice || tr('本地资源已导入公共资源池。', 'Imported local asset into Public Resource Pool.') })
                await load({ quiet: true })
              }
            } }, poolBusy === 'import_local' ? tr('导入中…', 'Importing…') : tr('导入到公共池', 'Import to pool')))) : null,
        poolTab === 'manual' ? h('div', { className: 'dshws-next-stack' },
          poolKind !== 'prompt' ? h('p', { className: 'dshws-next-muted' }, tr('已有同一连接器？请在原条目上更名或更新，以保留绑定。', 'Already have this connector? Rename or update its existing entry to keep bindings.')) : null,
          h('div', { className: 'rc-form-grid' },
            h('label', { className: 'rc-field' }, h('span', null, tr('定义类型', 'Type')),
              h('select', { className: 'dshws-select', 'data-rc-pool-manual': 'kind', value: poolKind === 'prompt' ? 'prompt' : 'mcp', onChange: function (e) { discardPoolPlan(); setPoolKind(e.target.value) } },
                h('option', { value: 'mcp' }, tr('池自有 MCP（stdio / HTTPS / OAuth）', 'Pool MCP (stdio / HTTPS / OAuth)')),
                h('option', { value: 'prompt' }, tr('池自有提示词', 'Pool Prompt')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('名称', 'Name')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-manual': 'name', value: poolName, onChange: function (e) { discardPoolPlan(); setPoolName(e.target.value) } })),
            poolKind !== 'prompt' ? h('label', { className: 'rc-field' }, h('span', null, tr('传输方式', 'Transport')),
              h('select', { className: 'dshws-select', value: poolTransport, onChange: function (e) { setPoolTransport(e.target.value) } },
                h('option', { value: 'stdio' }, 'stdio (command + args)'),
                h('option', { value: 'streamable-http' }, 'streamable-http (HTTPS / OAuth)'))) : null),
          poolKind === 'prompt'
            ? h('label', { className: 'rc-field' }, h('span', null, tr('提示词正文', 'Prompt text')),
              h('textarea', { className: 'dshws-input rc-args', 'data-rc-pool-manual': 'promptText', rows: 5, value: poolPaste, onChange: function (e) { discardPoolPlan(); setPoolPaste(e.target.value) } }))
            : (poolTransport === 'streamable-http'
              ? h('div', { className: 'dshws-next-stack' },
                h('label', { className: 'rc-field' }, h('span', null, tr('远程 HTTPS 端点', 'HTTPS endpoint')),
                  h('input', { type: 'url', className: 'dshws-input', value: poolUrl, placeholder: 'https://example.com/mcp', onChange: function (e) { setPoolUrl(e.target.value) } })),
                h('label', { className: 'rc-ack' },
                  h('input', { type: 'checkbox', checked: poolOAuthOn, onChange: function (e) { setPoolOAuthOn(Boolean(e.target.checked)) } }),
                  h('span', null, tr('启用池托管交互式 OAuth 2.1（入池后在资源行点击「打开浏览器 OAuth 登录」完成授权）', 'Enable pool-hosted interactive OAuth 2.1'))),
                poolOAuthOn ? h('div', { className: 'rc-form-grid' },
                  h('label', { className: 'rc-field' }, h('span', null, tr('自定义 clientId（可选）', 'Custom clientId (optional)')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolOAuthClientId, onChange: function (e) { setPoolOAuthClientId(e.target.value) } })),
                  h('label', { className: 'rc-field' }, h('span', null, tr('scope（可选）', 'Scope (optional)')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolOAuthScope, onChange: function (e) { setPoolOAuthScope(e.target.value) } })),
                  h('label', { className: 'rc-field' }, h('span', null, tr('固定回调端口 redirectPort（可选）', 'Fixed redirectPort (optional)')),
                    h('input', { type: 'number', className: 'dshws-input', value: poolOAuthPort, placeholder: '1024-65535', onChange: function (e) { setPoolOAuthPort(e.target.value) } }))) : null)
              : h('div', { className: 'dshws-next-stack' },
                h('div', { className: 'rc-form-grid' },
                  h('label', { className: 'rc-field' }, h('span', null, tr('启动命令（node / python / uvx 等）', 'Command')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolCmd, placeholder: 'uvx', onChange: function (e) { setPoolCmd(e.target.value) } })),
                  h('label', { className: 'rc-field' }, h('span', null, tr('工作目录 cwd（留空则自动隔离到 resource-pool/runtime/<name>）', 'cwd (defaults to isolated pool runtime dir)')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolCwd, onChange: function (e) { setPoolCwd(e.target.value) } }))),
                h('label', { className: 'rc-field' }, h('span', null, tr('参数（每行一个，勿含凭据；敏感值请在入池后点「凭据 / OAuth」单独录入）', 'Args (one per line, credential-free)')),
                  h('textarea', { className: 'dshws-input rc-args', rows: 3, value: poolArgs, onChange: function (e) { setPoolArgs(e.target.value) } })))),
          poolKind !== 'prompt' ? h('label', { className: 'rc-ack' },
            h('input', { type: 'checkbox', checked: poolScoped, onChange: function (e) { setPoolScoped(Boolean(e.target.checked)) } }),
            h('span', null, tr('验证并启用 scoped（同进程分实例）档', 'Verify & enable scoped tier'))) : null,
          poolKind === 'prompt' ? renderPromptAction(false) : h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-define-submit', disabled: !!poolBusy, onClick: async function () {
              var res = await callPoolInstall({ action: 'define_mcp', name: poolName.trim(), version: poolVersion.trim() || '1.0.0', description: poolDesc.trim() || undefined, transport: poolTransport, command: poolCmd.trim() || undefined, args: parseArgs(poolArgs), url: poolUrl.trim() || undefined, cwd: poolCwd.trim() || undefined, scopedProtocol: poolScoped, oauth: buildOAuth() })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: res.oauthRequired ? tr('已加入公共池；请点击该行的「凭据 / OAuth」完成浏览器登录授权。', 'Added to pool; open Secrets/OAuth on the row to sign in.') : tr('已保存到公共资源池。', 'Saved to Public Resource Pool.') })
                await load({ quiet: true })
              }
            } }, tr('保存到公共池', 'Save to pool')))) : null,
        poolTab === 'manifest' ? h('div', { className: 'dshws-next-stack' },
          h('p', { className: 'dshws-next-muted' }, tr('导出脱敏资源池清单 JSON（绝不含 mcp-secrets.json、mcp-oauth.json 或 devLink 本机路径），便于跨机重建在线资源。', 'Export a redacted pool manifest JSON (no secrets, OAuth tokens, or devLink host paths).')),
          h('label', { className: 'rc-field' }, tr('粘贴脱敏清单 JSON（最多 64 项、1 MiB，不含凭据）', 'Paste redacted manifest JSON (max 64 entries, 1 MiB, no credentials)'),
            h('textarea', { className: 'dshws-input rc-args', 'data-rc-pool-manifest': true, rows: 8, value: manifestJson, readOnly: poolBusy === 'confirm',
              onChange: function (e) { discardPoolPlan(); setManifestJson(e.target.value) } })),
          h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'pool-export-manifest', disabled: !!poolBusy, onClick: async function () {
              discardPoolPlan()
              var res = await callPoolInstall({ action: 'export_manifest' })
              if (res && res.ok && res.manifest) setManifestJson(JSON.stringify(res.manifest, null, 2))
            } }, poolBusy === 'export_manifest' ? tr('生成中…', 'Exporting…') : tr('用当前池清单填充', 'Fill from current pool')),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'pool-preview-manifest', disabled: !!poolBusy || !manifestJson.trim(),
              onClick: function () { return previewPoolPlan({ action: 'preview', manifest: manifestJson }, '/pool-manifest') }
            }, poolBusy === 'preview' ? tr('正在逐项校验…', 'Verifying entries…') : poolBusy === 'confirm' ? tr('重建中…', 'Restoring…') : tr('预览重建清单', 'Preview restore'))),
          renderManifestPlan()) : null,
        poolConflict ? h('div', { role: 'alert', className: 'dshws-next-error', 'data-rc-lineage-conflict': true },
          h('strong', null, tr('同名异物冲突（已拒绝覆盖）', 'Lineage conflict (overwrite refused)')),
          h('p', null, tr('现有条目血统：', 'Existing: ') + (poolConflict.existing && poolConflict.existing.summary || '—') + ' ｜ ' + tr('新装资源血统：', 'Incoming: ') + (poolConflict.incoming && poolConflict.incoming.summary || '—')),
          h('p', null, tr('请更换新名称另存，或先解除旧条目全部绑定并移除后再安装。', 'Rename the new entry, or unbind and remove the existing entry first.'))) : null,
        poolMsg && !poolConflict ? h('p', { role: poolMsg.kind === 'error' ? 'alert' : 'status', className: poolMsg.kind === 'error' ? 'dshws-next-error' : 'dshws-next-notice' }, poolMsg.text) : null)
    }

    function renderAddForm() {
      if (!adding || !isHall()) return null
      var isUrl = addDraft.transport === 'url'
      return h('section', { className: 'rc-form', 'data-rc-add-form': true, 'aria-label': tr('发布共享 MCP 连接器', 'Publish a shared MCP server') },
        h('h3', null, tr('发布共享 MCP 连接器（独立条目）', 'Publish a shared MCP server (standalone entry)')),
        h('p', { className: 'dshws-next-muted' }, tr('在公共池新建可直接运行的 MCP 连接器：仅支持 stdio 的 command/args，或 HTTP 的 url。不支持 env、headers、账号或凭据等字段，请勿填写。', 'Create a runnable MCP server in the public pool: only stdio command/args or an HTTP url are supported. env, headers, accounts and credentials are not supported—do not include them.')),
        h('p', { className: 'dshws-next-muted', 'data-rc-add-note': 'other-kinds' }, tr('其他独立资源（插件、技能、轻量工具、模型、预设、提示词）不能在此凭空创建；请先在来源实例安装并开放共享，再在该资源行点「发布到公共池」。', 'Other standalone resources (plugins, skills, JS tools, models, presets, prompts) cannot be created from a name here; install and share them in a source workspace, then use "Publish to pool" on that row.')),
        h('div', { className: 'rc-form-grid' },
          h('label', { className: 'rc-field' }, h('span', null, tr('名称', 'Name')),
            h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'name', value: addDraft.name, disabled: !!busy, placeholder: 'my-mcp-server', 'aria-invalid': addError && !validMcpName(addDraft.name.trim()) ? true : undefined, onChange: function (e) { updateDraft('name', e.target.value) } })),
          h('label', { className: 'rc-field' }, h('span', null, tr('版本', 'Version')),
            h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'version', value: addDraft.version, disabled: !!busy, placeholder: '1.0.0', 'aria-invalid': addError && !addDraft.version.trim() ? true : undefined, onChange: function (e) { updateDraft('version', e.target.value) } })),
          h('label', { className: 'rc-field' }, h('span', null, tr('可见范围', 'Visibility')),
            h('select', { className: 'dshws-select', 'data-rc-add': 'visibility', value: addDraft.visibility, disabled: !!busy, onChange: function (e) { updateDraft('visibility', e.target.value) } },
              h('option', { value: 'private' }, tr('私有（仅登记）', 'Private (registered only)')),
              h('option', { value: 'public' }, tr('公开（进入公共池）', 'Public (listed in public pool)')))),
          h('label', { className: 'rc-field' }, h('span', null, tr('传输方式', 'Transport')),
            h('select', { className: 'dshws-select', 'data-rc-add': 'transport', value: isUrl ? 'url' : 'stdio', disabled: !!busy, onChange: function (e) { updateDraft('transport', e.target.value === 'url' ? 'url' : 'stdio') } },
              h('option', { value: 'stdio' }, tr('stdio：command + args', 'stdio: command + args')),
              h('option', { value: 'url' }, tr('HTTP：url', 'HTTP: url'))))),
        isUrl
          ? h('label', { className: 'rc-field' }, h('span', null, tr('地址（url）', 'URL (url)')),
            h('input', { type: 'url', className: 'dshws-input', 'data-rc-add': 'url', value: addDraft.url, disabled: !!busy, placeholder: 'https://example.com/mcp', 'aria-invalid': addError && !validHttpUrl(addDraft.url.trim()) ? true : undefined, onChange: function (e) { updateDraft('url', e.target.value) } }))
          : h(React.Fragment, null,
            h('label', { className: 'rc-field' }, h('span', null, tr('启动命令（command）', 'Command')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'command', value: addDraft.command, disabled: !!busy, placeholder: 'node', 'aria-invalid': addError && !addDraft.command.trim() ? true : undefined, onChange: function (e) { updateDraft('command', e.target.value) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('参数（args，每行一个）', 'Arguments (args, one per line)')),
              h('textarea', { className: 'dshws-input rc-args', 'data-rc-add': 'args', value: addDraft.args, disabled: !!busy, rows: 3, placeholder: 'server.js\n--stdio', onChange: function (e) { updateDraft('args', e.target.value) } }))),
        h('label', { className: 'rc-field' }, h('span', null, tr('说明（可选）', 'Description (optional)')),
          h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'description', value: addDraft.description, disabled: !!busy, onChange: function (e) { updateDraft('description', e.target.value) } })),
        h('label', { className: 'rc-ack' },
          h('input', { type: 'checkbox', 'data-rc-add': 'scopedProtocol', 'data-rc-role': 'scoped-protocol', checked: addDraft.scopedProtocol === true, disabled: !!busy, onChange: function (e) { updateDraft('scopedProtocol', !!(e && e.target && (e.target.checked !== undefined ? e.target.checked : e.target.value))) } }),
          h('span', null, tr('请求“同进程分实例”档（scoped）：仅当该 MCP 服务端声明 dsh/instance-scope 协议版本 1，并在发布前通过真实连接验证时才可用；不勾选则按普通 MCP 发布，不启用该档。', 'Request the same-runtime per-instance tier (scoped): available only when this MCP server declares dsh/instance-scope protocol version 1 and a real connection probe verifies it before publishing. Leave unchecked to publish an ordinary MCP without this tier.'))),
        h('label', { className: 'rc-ack' },
          h('input', { type: 'checkbox', 'data-rc-add': 'ack', checked: addDraft.ack === true, disabled: !!busy, 'aria-invalid': addError && addDraft.ack !== true ? true : undefined, onChange: function (e) { updateDraft('ack', !!(e && e.target && (e.target.checked !== undefined ? e.target.checked : e.target.value))) } }),
          h('span', null, tr('我确认此连接器只包含受支持的 command/args 或 url，不包含 env、headers、账号或凭据等不受支持的字段。', 'I confirm this server contains only supported command/args or url and no unsupported env, headers, accounts, credentials or similar fields.'))),
        addError ? h('p', { role: 'alert', className: 'dshws-next-error', 'data-rc-add-error': true }, addError) : null,
        h('div', { className: 'rc-actions' },
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'add-submit', disabled: !!busy, onClick: submitAdd }, busy === 'publish' ? tr('提交中…', 'Submitting…') : tr('发布 MCP 连接器', 'Publish MCP server')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'add-cancel', disabled: !!busy, onClick: closeAdd }, tr('取消', 'Cancel'))),
        renderConfirmBlock('add'))
    }

    const kindTotal=activeKind==='all'?inView.length:inView.filter(r=>r.kind===activeKind).length
    var countText = (activeKind==='all'?'':kindLabel(activeKind)+' · ')+tr('当前显示 ' + visibleRows.length + ' 项 · 共 ' + kindTotal + ' 项', 'Showing ' + visibleRows.length + ' of ' + kindTotal + ' resources')

    return h('section', { className: 'dshws-next dshws-next-stack rc-root', 'data-rc-root': true, 'data-view': view, 'aria-busy': busy || loading ? true : undefined, 'aria-label': tr('资源中心', 'Resource Center') },
      h('style', { key: 'rc-style' }, RC_CSS),
      h('div', { className: 'dshws-next-head rc-head' },
        h('div', { className: 'dshws-card-body' },
          h('h2', null, inlineMcp ? tr('从公共池接入 MCP','Attach an MCP server from the public pool') : tr('资源中心', 'Resource Center')),
          h('p', { className: 'dshws-next-muted' }, tr('目录登记、共享范围、接入档位、启用状态与实际在线情况分别显示；公开不等于已接入，启用不等于在线。', 'Discovery, sharing scope, attachment mode, enablement and live status are shown separately. Public does not mean attached; enabled does not mean online.')),
          h('div', { className: 'rc-context' },
            h('span', { className: 'dshws-badge', 'data-rc-role': 'current-space' }, spaceId ? tr('当前空间：', 'Current workspace: ') + targetName(spaceId) : tr('大厅视图', 'Hall view')),
            isHall() && h('span', { className: 'dshws-badge' }, tr('给主端分配资源：公共池 → 接入“主界面”', 'Assign to Main: Public pool → attach to "Main"')))),
        h('div', { className: 'dshws-next-actions rc-head-actions' },
          inlineMcp && typeof safeProps.onManageResources==='function' && h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-rc-action':'manage-resources',onClick:safeProps.onManageResources},tr('完整资源管理','Manage all resources')),
          isHall()&&typeof DependencyHealth==='function'&&h('button',{type:'button',className:'dshws-btn dshws-btn-sm','aria-expanded':healthOpen,'data-rc-action':'dependencies',onClick:()=>setHealthOpen(!healthOpen)},tr('插件依赖','Dependencies')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'refresh', disabled: !!busy || (loading && !loaded), onClick: manualRefresh }, busy === 'refresh' ? tr('刷新中…', 'Refreshing…') : tr('刷新', 'Refresh')),
          isHall() ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'open-pool-install', 'aria-expanded': poolOpen, disabled: !!busy, onClick: function () { setPoolOpen(!poolOpen); if (!poolOpen) setAdding(false) } }, poolOpen ? tr('收起池安装面板', 'Close pool installer') : tr('安装到公共资源池', 'Install to pool')) : null,
          isHall() ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'open-add', 'aria-expanded': adding, disabled: !!busy, onClick: function () { if (!adding) setPoolOpen(false); toggleAdd() } }, adding ? tr('收起发布表单', 'Close publish form') : tr('发布 MCP 连接器', 'Publish MCP server')) : null)),
      isHall()&&healthOpen&&typeof DependencyHealth==='function'&&h(DependencyHealth),
      feedback ? h('div', { role: feedback.kind === 'error' ? 'alert' : 'status', className: (feedback.kind === 'error' ? 'dshws-next-error ' : 'dshws-next-notice ') + 'rc-feedback', 'data-rc-feedback': feedback.kind, 'data-rc-needs-reload': feedback.needsReload ? 'true' : undefined },
        h('span', null, feedback.text),
        feedback.degraded ? h('span', { className: 'rc-warn', 'data-rc-role': 'degraded-warning' }, tr('实际为兼容引入：目标实例白名单由该实例自己的进程加载，不是同进程共享或配置隔离。', 'Actual mechanism: compatibility import through the target instance allowlist, loaded by that instance in its own runtime; not same-runtime sharing or isolated configuration.')) : null,
        null) : null,
      loadError ? h('div', { role: 'alert', className: 'dshws-next-error rc-load-error', 'data-rc-load-error': true },
        h('span', null, loadError),
        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'refresh', disabled: !!busy, onClick: manualRefresh }, tr('重试', 'Retry'))) : null,
      !inlineMcp && h('div', { className: 'dshws-next-steps rc-tabs', role: 'group', 'aria-label': tr('资源视图', 'Resource views') },
        viewDefs.map(function (entry) {
          var key = entry[0], label = entry[1]
          return h('button', { key: key, type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-view': key, 'aria-pressed': view === key, disabled: !!busy || !loaded, onClick: function () { switchView(key) } }, label + ' (' + viewCounts[key] + ')')
        })),
      renderUpdatesPanel(),
      busy==='rename-inspect' ? renderRenamePanel() : null,
      following?.ok===false && h('div',{role:'alert',className:'rc-warn'},tr('设置来源暂不可用。请检查档案后刷新。','Settings sources unavailable. Check profiles and refresh.')),
      renderPoolInstallPanel(),
      renderAddForm(),
      !inlineMcp && view==='pool' && h('div',{className:'rc-actions',role:'group','aria-label':tr('资源类别','Resource category')},
        poolKinds.map(({kind,count})=>h('button',{key:kind,type:'button',className:'dshws-btn dshws-btn-sm','data-pool-kind':kind,
          'aria-pressed':activeKind===kind,disabled:!!busy,onClick:()=>chooseKind(kind)},kindLabel(kind)+' ('+count+')'))),
      h('div', { className: 'rc-filters',role:'group','aria-label':tr('筛选资源','Filter resources') },
        h('label', { className: 'rc-field rc-search' }, h('span', null, tr('搜索', 'Search')),
          h('input', { ref:searchField,type: 'search', className: 'dshws-input', 'data-rc-search': true, value: query, disabled:!!busy, placeholder: tr('名称、版本、实例或 ID', 'Name, version, instance or ID'), 'aria-label': tr('搜索资源', 'Search resources'), onChange: function (e) { setQuery(e.target.value); dismissRowActions() } })),
        h('label', { className: 'rc-field' }, h('span', null, tr('提供方', 'Provided by')),
          h('select', { className: 'dshws-select', 'data-rc-filter': 'source', value: sourceFilter, disabled:!!busy, 'aria-label': tr('按提供方筛选', 'Filter by provider'), onChange: function (e) { setSourceFilter(e.target.value); dismissRowActions() } },
            filterSources.map(function (o) { return h('option', { key: o.id, value: o.id }, o.label) }))),
        h('label',{className:'rc-field'},h('span',null,tr('接入实例','Attached to')),
          h('select',{className:'dshws-select','data-rc-filter':'target',value:attachedTo,disabled:!!busy,onChange:e=>{setAttachedTo(e.target.value);dismissRowActions()}},
            h('option',{value:''},tr('不限接入实例','Any instance')),
            Array.from(boundIds,id=>h('option',{key:id,value:id},targetWithId(id))))),
        view!=='pool' && h('label', { className: 'rc-field' }, h('span', null, tr('类型', 'Kind')),
          h('select', { className: 'dshws-select', 'data-rc-filter': 'kind', value: kindFilter, disabled:!!busy, 'aria-label': tr('按类型筛选', 'Filter by kind'), onChange: function (e) { chooseKind(e.target.value) } },
            h('option', { key: 'all', value: 'all' }, tr('全部类型', 'All kinds')),
            KINDS.map(function (k) { return h('option', { key: k, value: k }, kindLabel(k)) }))),
        h('label',{className:'rc-field'},h('span',null,tr('资源状态','Resource state')),
          h('select',{className:'dshws-select','data-rc-filter':'status',value:statusFilter,disabled:!!busy,onChange:e=>{setStatusFilter(e.target.value);dismissRowActions()}},
            Object.entries(statusLabels).map(([key,label])=>h('option',{key,value:key},label+(loaded?' ('+statusCounts[key]+')':'')))))),
      statusFilter==='attention' && h('p',{className:'rc-note'},tr('包括状态异常、接入受限或连接告警。未报告状态不算异常。','Includes resource warnings, affected attachments and connector alerts. Missing reports alone are not alerts.')),
      activeKind!=='all' && h('div',{className:'rc-actions',role:'group','aria-label':kindLabel(activeKind)+' · '+tr('资源来源','Resource origin')},
        h('span',{className:'rc-note'},kindLabel(activeKind)+tr('来源',' origin')),
        ['all',...Object.keys(originLabels)].map(key=>h('button',{key,type:'button',className:'dshws-btn dshws-btn-sm','data-origin-filter':key,'aria-pressed':originFilter===key,disabled:!!busy,
          onClick:()=>{setOriginFilter(key);dismissRowActions()}},(key==='all'?tr('全部来源','All origins'):originLabels[key])+' ('+originCounts[key]+')'))),
      originFilter==='local' && h('div',{className:'rc-note'},tr('包括本地导入、手动配置和没有在线安装记录的资源。','Includes local imports, manual configurations and resources without an online installation record.')),
      h('div', { className: 'rc-summary' },
        h('span', { className: 'dshws-next-muted', 'data-rc-role': 'count',role:'status' }, loading && !loaded ? tr('正在读取资源…', 'Loading resources…') : countText),
        h('div',{className:'rc-actions'},
          h('label',{className:'rc-sort'},tr('排序','Sort'),
            h('select',{className:'dshws-select','data-rc-sort':true,value:sortMode,disabled:!!busy,onChange:e=>{setSortMode(e.target.value);dismissRowActions()}},
              h('option',{value:'default'},tr('默认顺序','Default order')),h('option',{value:'name'},tr('名称升序','Name A–Z')),h('option',{value:'bindings'},tr('接入最多','Most attachments')))),
          hasFilters || sortMode!=='default' ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'clear-filters', disabled: !!busy, onClick: clearFilters }, tr('清除筛选', 'Clear filters')) : null)),
      renderConnectors(),
      !loaded && loading ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-rc-loading': true }, tr('正在读取资源中心…', 'Loading the Resource Center…')) : null,
      loaded ? renderList() : null,
      h('details', { className: 'rc-help' },
        h('summary', null, tr('档位与授权影响说明', 'Sharing modes and authorization impact')),
        h('ul', null,
          h('li', null, h('strong', null, tr('完全共享：', 'Full sharing: ')), tr('可能共用来源账号、额度和缓存。仅明确共用的设置自动联动；同一进程不代表所有设置都共享。', 'Source accounts, quotas and caches may be shared. Only explicitly shared settings propagate; sharing a runtime does not imply sharing every setting.')),
          h('li', null, h('strong', null, tr('实例共享（配置分开）：', 'Instance sharing (separate config): ')), tr('仅公共池自有、服务端显式声明并通过协议验证的 MCP 可使用此档；同一 owner 进程按实例身份与可选 scopeConfig 调用，实际隔离由服务端决定。普通未标记的 MCP 不变，仍只有完全共享与独立副本。', 'Only pool-owned MCP servers whose protocol explicitly declares and passes verification for scoped support may use this tier. The same owner runtime serves each instance with its own identity and optional scopeConfig; the server decides actual isolation. Ordinary unmarked MCP servers stay unchanged with sharing and separate copies only.')),
          h('li', null, h('strong', null, tr('独立副本：', 'Separate copy: ')), tr('仅复制版本，配置与数据空白起步；切换至此档不会复制现有配置、凭据或业务记录。', 'Version only; configuration and data start empty. Switching to this mode does not copy existing configuration, credentials or records.')),
          h('li', null, h('strong', null, tr('来源与保护：', 'Sources and protection: ')), tr('同名不同来源分别登记；隐身来源的私有清单不显示，已独立发布的条目匿名保留，但依赖该来源在线的直供连接会暂停。', 'Same-name resources from different sources stay separate. Hidden sources omit their private inventory; independently published entries stay anonymous, but live feeds that depend on the hidden source pause.')),
          h('li', null, h('strong', null, tr('主端与公共池：', 'Main and the public pool: ')), tr('停用某个实例的接入不会停服。停止共享服务保留接入，重开后手动重连。全部解除会删除标明的原件或池内安装，其他独立副本保留。', 'Disabling one attachment leaves the service running. Stopping keeps attachments for manual reconnection. Detaching all deletes the indicated original or pool installation, not other independent copies.')),
          h('li', null, h('strong', null, tr('新建独立条目：', 'New standalone entries: ')), tr('大厅仅可新建带真实启动配置的共享 MCP 连接器（stdio 的 command/args 或 HTTP 的 url）；不支持 env、headers、账号或凭据等字段。要请求 scoped 档，必须显式勾选 scopedProtocol（默认关闭），只有真实连接探测验证服务端声明后才会被接受；不勾选则按旧版普通 MCP 发布。插件、技能、轻量工具、模型、预设、提示词等必须先在来源实例存在并开放共享，再从来源行发布，不创建只有名称的空壳占位条目。', 'Only shared MCP servers with a real launch configuration (stdio command/args or HTTP url) can be created in the Hall; env, headers, accounts and credentials are not supported. To request scoped, explicitly tick scopedProtocol (off by default); it is accepted only after a real connection probe verifies the server declaration. Leave it unchecked to publish an ordinary MCP as before. Plugins, skills, JS tools, models, presets and prompts must exist in a source workspace and be shared, then published from that row; name-only placeholder entries are not created.')),
          h('li', null, h('strong', null, tr('版本与迁移：', 'Versions and migration: ')), tr('公共池条目在更新版本时归档旧版。仅大厅可恢复归档版本、删除旧版或取消排队迁移；版本切换与恢复会等待引用它的现有接入空闲，不中断正在运行的任务。迁移预览只列出当前已接入实例并逐项提供改档、停用、断开；只有经验证声明支持的池自有 MCP 可使用 scoped，插件白名单只是兼容引入，不冒充同进程隔离。', 'Pool entries archive old releases on update. Only the Hall can restore archived releases, delete old releases or cancel a queued switch; version switches and restores wait for referencing attachments to be idle and never interrupt running work. Migration preview lists current attachments with per-item edit, disable and disconnect actions; only verified pool-owned MCP servers may use scoped, while plugin allowlists are compatibility imports and never presented as in-runtime isolation.')),
          h('li', null, h('strong', null, tr('真实连接：', 'Live connections: ')), tr('连接器状态来自实际服务报告，与启用、公开或已接入不同；已启用不等于在线。离线时不会自动重载宿主，可手动重连；只有 MCP 连接器提供测试与重连，其他资源类型不显示这两个按钮。需要时请到大厅的配置同步面板处理配置差异。', 'Connector state is reported by the live service and is separate from enabled, public or attached state; enabled does not mean online. Offline connectors never reload a host automatically and can be reconnected manually. Only MCP servers have test and reconnect controls; other resource kinds do not show those buttons. Use the Configuration sync panel in the Hall for configuration differences.')),
          h('li', null, h('strong', null, tr('配置同步：', 'Configuration sync: ')), tr('资源行不直接提交配置覆盖或同步请求；请使用同页的「配置同步」面板预览差异、按字段应用或回滚。', 'Resource rows never submit configuration overwrites or sync requests; use the Configuration sync panel on this page to preview differences, apply selected fields or roll back.')),
          h('li', null, h('strong', null, tr('授权：', 'Authorization: ')), tr('所有变更由服务端核对权限、来源保护与待审批；按钮提交不会自动批准。', 'The server checks permissions, source protection and approvals for every change; submitting never auto-approves.')))))
}
