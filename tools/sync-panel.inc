/* Configuration sync / diff / backup rollback panel (embedded classic-script fragment).
 *
 * Contract: lead inlines this file inside lib/client.js factory, where React,
 * h (= React.createElement) and roleText(zh, en) already exist. Nothing is
 * imported or exported and no globals are created.
 *
 * Component: ConfigSyncPanel({ request, spaceId, spaces })
 *   POST /center-sync with center-sync.js request fields:
 *     preview:  { sourceId, targetIds, action:'preview', fields?, names?, includeData?, overwrite? }
 *     apply:    { sourceId, targetIds, action:'apply', fields?, names?, includeData?, overwrite? }
 *     rollback: { action:'rollback', backupId? }
 *   GET /resource-center is used only as a fallback to learn workspace names when
 *   spaces was not supplied. In a workspace, targetIds is always [spaceId].
 *   Diffs contain paths and change kinds only; values, secrets and raw config are
 *   never rendered. Applying and rolling back both require an explicit confirmation.
 */
function ConfigSyncPanel(props) {
  'use strict'

  props = props || {}
  var tr = roleText
  var requestRef = React.useRef(props.request)
  requestRef.current = props.request
  var aliveRef = React.useRef(true)
  var lockRef = React.useRef(false)
  var seqRef = React.useRef(0)
  var radioName = React.useId() + '-sync-mode'
  var spaceId = props.spaceId === undefined || props.spaceId === null ? '' : String(props.spaceId).trim()
  var spaceMode = !!spaceId && spaceId !== 'main'

  var serverSpacesState = React.useState([])
  var serverSpaces = serverSpacesState[0], setServerSpaces = serverSpacesState[1]
  var spacesLoadingState = React.useState(false)
  var spacesLoading = spacesLoadingState[0], setSpacesLoading = spacesLoadingState[1]
  var sourceState = React.useState('main')
  var sourceId = sourceState[0], setSourceId = sourceState[1]
  var targetsState = React.useState(function () { return spaceMode ? [spaceId] : [] })
  var targetIds = targetsState[0], setTargetIds = targetsState[1]
  var syncModeState = React.useState('selective')
  var syncMode = syncModeState[0], setSyncMode = syncModeState[1]
  var includeDataState = React.useState(false)
  var includeData = includeDataState[0], setIncludeData = includeDataState[1]
  var namesState = React.useState('')
  var namesText = namesState[0], setNamesText = namesState[1]
  var previewState = React.useState(null)
  var preview = previewState[0], setPreview = previewState[1]
  var overridesState = React.useState({})
  var overrides = overridesState[0], setOverrides = overridesState[1]
  var previewErrorState = React.useState('')
  var previewError = previewErrorState[0], setPreviewError = previewErrorState[1]
  var busyState = React.useState('')
  var busy = busyState[0], setBusy = busyState[1]
  var feedbackState = React.useState(null)
  var feedback = feedbackState[0], setFeedback = feedbackState[1]
  var confirmState = React.useState(null)
  var confirm = confirmState[0], setConfirm = confirmState[1]
  var rollbackIdState = React.useState('')
  var rollbackId = rollbackIdState[0], setRollbackId = rollbackIdState[1]
  var lastBackupState = React.useState('')
  var lastBackupId = lastBackupState[0], setLastBackupId = lastBackupState[1]

  var SYNC_CSS = [
    '.dshws-sync-root{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-content:start}',
    '.dshws-sync-root .dshws-sync-head{gap:12px;align-items:flex-start}',
    '.dshws-sync-root .dshws-sync-head h2{font-size:22px}',
    '.dshws-sync-root .dshws-sync-head h3{font-size:13.5px;font-weight:600;margin:0;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-context{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '.dshws-sync-root code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-card,.dshws-sync-root .dshws-sync-preview{display:grid;gap:12px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-sync-root .dshws-sync-preview-head,.dshws-sync-root .dshws-sync-plan-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:8px 14px}',
    '.dshws-sync-root .dshws-sync-preview-head p{margin:4px 0 0}',
    '.dshws-sync-root .dshws-sync-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:10px;align-items:start}',
    '.dshws-sync-root .dshws-sync-field{display:grid;gap:4px;min-width:0;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-field .dshws-select,.dshws-sync-root .dshws-sync-field .dshws-input{width:100%;box-sizing:border-box}',
    '.dshws-sync-root .dshws-sync-fieldset{border:0;margin:0;padding:0;min-width:0}',
    '.dshws-sync-root .dshws-sync-fieldset>legend{padding:0;margin-bottom:5px;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-target-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:6px}',
    '.dshws-sync-root .dshws-sync-check{display:flex;align-items:flex-start;gap:8px;min-height:28px;padding:6px 9px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:7px;background:var(--hall-control,#1c202c);font-size:12.5px;line-height:1.5;color:var(--hall-text,#f3f4f6);cursor:pointer;overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-check[data-checked="true"]{background:var(--hall-selection,rgba(59,130,246,.12));border-color:var(--hall-ring,#3b82f6)}',
    '.dshws-sync-root .dshws-sync-check input{margin-top:3px;flex:0 0 auto}',
    '.dshws-sync-root .dshws-sync-check code{color:var(--hall-muted,#9ca3af);font-size:11px}',
    '.dshws-sync-root .dshws-sync-fixed{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:8px 10px;border-radius:7px;background:var(--hall-control,#1c202c);font-size:12.5px;line-height:1.55}',
    '.dshws-sync-root .dshws-sync-mode-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:8px}',
    '.dshws-sync-root .dshws-sync-mode{display:flex;align-items:flex-start;gap:8px;padding:9px 10px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:7px;background:var(--hall-control,#1c202c);cursor:pointer;min-height:28px}',
    '.dshws-sync-root .dshws-sync-mode[data-checked="true"]{background:var(--hall-selection,rgba(59,130,246,.12));border-color:var(--hall-ring,#3b82f6)}',
    '.dshws-sync-root .dshws-sync-mode input{margin-top:3px;flex:0 0 auto}',
    '.dshws-sync-root .dshws-sync-mode>span{display:grid;gap:2px;min-width:0}',
    '.dshws-sync-root .dshws-sync-mode strong{font-size:12.5px;font-weight:600;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-mode span span{font-size:12px;line-height:1.5;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-options{display:grid;gap:8px}',
    '.dshws-sync-root .dshws-sync-details{font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-details summary{cursor:pointer;min-height:26px;display:flex;align-items:center;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-details[open] summary{margin-bottom:6px}',
    '.dshws-sync-root .dshws-sync-muted{font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '.dshws-sync-root .dshws-sync-pill{display:inline-flex;align-items:center;max-width:100%;padding:1px 8px;border-radius:999px;border:1px solid var(--hall-line,rgba(148,163,184,.22));font-size:11.5px;font-weight:500;line-height:1.55;white-space:normal;overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="ok"]{color:var(--hall-text,#f3f4f6);background:var(--hall-success,rgba(22,163,74,.12))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="accent"]{color:var(--hall-text,#f3f4f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="warn"]{color:var(--hall-text,#f3f4f6);background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="bad"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="muted"]{color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-counts{display:flex;flex-wrap:wrap;gap:6px}',
    '.dshws-sync-root .dshws-sync-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.dshws-sync-root .dshws-sync-plan{display:grid;gap:10px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22));min-width:0}',
    '.dshws-sync-root .dshws-sync-plan:first-of-type{border-top:0;padding-top:0}',
    '.dshws-sync-root .dshws-sync-plan-title{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0}',
    '.dshws-sync-root .dshws-sync-plan-title strong{font-size:13.5px;font-weight:600;color:var(--hall-text,#f3f4f6);overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-items{display:grid;gap:8px}',
    '.dshws-sync-root .dshws-sync-item{display:grid;gap:7px;padding:10px 12px;border-radius:8px;background:var(--hall-control,#1c202c);min-width:0}',
    '.dshws-sync-root .dshws-sync-item-head{display:flex;flex-wrap:wrap;align-items:center;gap:5px 8px}',
    '.dshws-sync-root .dshws-sync-item-head strong{font-size:12.5px;font-weight:600;color:var(--hall-text,#f3f4f6);overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-item-head code{color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-fields{display:grid;gap:4px}',
    '.dshws-sync-root .dshws-sync-field-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px 8px;min-height:26px;font-size:12px;line-height:1.5}',
    '.dshws-sync-root .dshws-sync-field-row input[type="checkbox"]{margin:0;flex:0 0 auto}',
    '.dshws-sync-root .dshws-sync-field-row code{padding:1px 5px;border-radius:4px;background:var(--hall-surface,#161922);color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-empty-inline{padding:10px 12px;border:1px dashed var(--hall-line,rgba(148,163,184,.24));border-radius:8px;font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-apply{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.dshws-sync-root .dshws-sync-confirm{display:grid;gap:8px;padding:10px 12px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));border:1px solid rgba(217,119,6,.28);font-size:12.5px;line-height:1.55;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-confirm strong{font-size:13px}',
    '.dshws-sync-root .dshws-sync-confirm p{margin:0}',
    '.dshws-sync-root .dshws-sync-alert{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;line-height:1.55}',
    '.dshws-sync-root .dshws-sync-feedback{font-size:12.5px;line-height:1.55;overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-feedback-body{display:grid;gap:6px}',
    '.dshws-sync-root .dshws-sync-outcomes{margin:0;padding-inline-start:20px;display:grid;gap:3px;font-size:12px}',
    '.dshws-sync-root .dshws-sync-rollback-row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px}',
    '.dshws-sync-root .dshws-sync-rollback-row .dshws-sync-field{flex:1 1 280px}',
    '.dshws-sync-root .dshws-sync-hint{margin:0;font-size:12px;line-height:1.6;color:var(--hall-muted,#9ca3af)}',
    '@media (max-width:620px){.dshws-sync-root .dshws-sync-card,.dshws-sync-root .dshws-sync-preview{padding:12px}.dshws-sync-root .dshws-sync-actions .dshws-btn{flex:1 1 auto}}',
    '@media (prefers-reduced-motion:reduce){.dshws-sync-root *{transition:none!important}}',
  ].join('\n')

  React.useEffect(function () {
    aliveRef.current = true
    var req = requestRef.current
    var propHasSpaces = Array.isArray(props.spaces)
      ? props.spaces.length > 0
      : (props.spaces && typeof props.spaces === 'object' && Object.keys(props.spaces).length > 0)
    if (!propHasSpaces && typeof req === 'function') {
      setSpacesLoading(true)
      Promise.resolve().then(function () { return req('/resource-center') }).then(function (raw) {
        if (!aliveRef.current) return
        var res = normalizeResponse(raw)
        if (res && res.ok !== false && Array.isArray(res.spaces)) setServerSpaces(normalizeSpaces(res.spaces))
      }).catch(function () { /* Workspace names are optional; sync requests still validate IDs. */ }).then(function () {
        if (aliveRef.current) setSpacesLoading(false)
      })
    }
    return function () {
      aliveRef.current = false
      seqRef.current++
      lockRef.current = false
    }
  }, [])

  React.useEffect(function () {
    seqRef.current++
    lockRef.current = false
    setSourceId('main')
    setTargetIds(spaceMode ? [spaceId] : [])
    setSyncMode('selective')
    setIncludeData(false)
    setNamesText('')
    setPreview(null)
    setOverrides({})
    setPreviewError('')
    setBusy('')
    setFeedback(null)
    setConfirm(null)
    setRollbackId('')
    setLastBackupId('')
  }, [spaceId, spaceMode])

  function normalizeResponse(res) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) return res
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data) &&
      res.targets === undefined && res.rows === undefined && res.spaces === undefined && res.summary === undefined) {
      var out = Object.assign({}, res.data)
      if (out.ok === undefined && typeof res.ok === 'boolean') out.ok = res.ok
      if (res.error && out.error === undefined) out.error = res.error
      return out
    }
    return res
  }

  function errorText(e, fallback) {
    if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
    if (typeof e === 'string' && e) return e
    return fallback
  }

  function normalizeSpaces(input) {
    var out = []
    var seen = {}
    function push(id, name, raw) {
      if (id === undefined || id === null) return
      var key = String(id).trim()
      if (!key || seen[key] || key === 'main' || key === 'pool' || key === 'blank' || key === 'default') return
      seen[key] = true
      var item = { id: key, name: typeof name === 'string' && name ? name : key }
      if (raw && raw.archived === true) item.archived = true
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

  var spaceMap = new Map()
  function addSpace(item) {
    if (!item || !item.id || spaceMap.has(item.id)) return
    spaceMap.set(item.id, item)
  }
  var propSpaces = normalizeSpaces(props.spaces)
  for (var ps = 0; ps < propSpaces.length; ps++) addSpace(propSpaces[ps])
  for (var ss = 0; ss < serverSpaces.length; ss++) addSpace(serverSpaces[ss])
  if (spaceMode) addSpace({ id: spaceId, name: spaceId })

  function sourceLabel(id) {
    var key = id === undefined || id === null ? '' : String(id)
    if (key === 'main') return tr('主界面', 'Main')
    if (key === 'default' || key === 'pool' || key === 'public') return tr('公共默认', 'Public default')
    if (key === 'blank' || key === 'empty' || key === 'none') return tr('空白起点', 'Blank baseline')
    var found = spaceMap.get(key)
    return found ? found.name : (key || tr('未知来源', 'Unknown source'))
  }

  function spaceLabel(id) {
    var key = id === undefined || id === null ? '' : String(id)
    if (key === 'main') return tr('主界面', 'Main')
    var found = spaceMap.get(key)
    return found ? found.name : (key || tr('未命名空间', 'Unnamed workspace'))
  }

  var sourceOptions = [
    { id: 'main', label: tr('主界面', 'Main') },
    { id: 'default', label: tr('公共默认', 'Public default') },
    { id: 'blank', label: tr('空白起点', 'Blank baseline') },
  ]
  spaceMap.forEach(function (sp, id) {
    if (id !== spaceId && sp.archived !== true) sourceOptions.push({ id: id, label: sp.name || id })
  })
  if (!sourceOptions.some(function (o) { return o.id === sourceId })) sourceOptions.push({ id: sourceId, label: sourceLabel(sourceId) })

  var targetOptions = []
  spaceMap.forEach(function (sp, id) {
    if (id === 'main' || sp.archived === true) return
    if (id === sourceId && sourceId !== spaceId) return
    targetOptions.push({ id: id, name: sp.name || id })
  })

  var effectiveTargetIds = spaceMode
    ? [spaceId]
    : targetIds.filter(function (id) { return targetOptions.some(function (t) { return t.id === id }) })

  function parseNamesInput() {
    var out = []
    var parts = String(namesText || '').split(/[,，\n]/)
    for (var i = 0; i < parts.length; i++) {
      var v = parts[i].trim()
      if (v && out.indexOf(v) === -1) out.push(v)
    }
    return out
  }

  function fieldSelectable(field) {
    return !!field && field.protected !== true && field.change !== 'protected' && ['add', 'modify', 'remove'].indexOf(field.change) >= 0
  }

  function slugOf(item) {
    var id = item && item.id !== undefined && item.id !== null ? String(item.id) : ''
    return id + (item && item.label ? '/' + String(item.label) : '')
  }

  function selectorFor(item, field) {
    var path = field && field.path !== undefined && field.path !== null ? String(field.path) : ''
    return String(item.group) + ':' + slugOf(item) + (path ? '#' + path : '')
  }

  function isFieldChecked(item, field, ov) {
    var selector = selectorFor(item, field)
    if (Object.prototype.hasOwnProperty.call(ov, selector)) return ov[selector] === true
    return field.selected === true
  }

  function selectedSelectors(pv, ov) {
    var out = [], seen = Object.create(null)
    if (!pv || !Array.isArray(pv.targets)) return out
    for (var ti = 0; ti < pv.targets.length; ti++) {
      var plan = pv.targets[ti]
      var items = plan && Array.isArray(plan.items) ? plan.items : []
      for (var ii = 0; ii < items.length; ii++) {
        var item = items[ii]
        var fields = item && Array.isArray(item.fields) ? item.fields : []
        for (var fi = 0; fi < fields.length; fi++) {
          var field = fields[fi]
          if (!fieldSelectable(field) || !isFieldChecked(item, field, ov)) continue
          var selector = selectorFor(item, field)
          if (!seen[selector]) { seen[selector] = true; out.push(selector) }
        }
      }
    }
    return out
  }

  function allSelectableSelectors(pv) {
    var out = [], seen = Object.create(null)
    if (!pv || !Array.isArray(pv.targets)) return out
    for (var ti = 0; ti < pv.targets.length; ti++) {
      var plan = pv.targets[ti]
      var items = plan && Array.isArray(plan.items) ? plan.items : []
      for (var ii = 0; ii < items.length; ii++) {
        var item = items[ii]
        var fields = item && Array.isArray(item.fields) ? item.fields : []
        for (var fi = 0; fi < fields.length; fi++) {
          var field = fields[fi]
          if (!fieldSelectable(field)) continue
          var selector = selectorFor(item, field)
          if (!seen[selector]) { seen[selector] = true; out.push(selector) }
        }
      }
    }
    return out
  }

  function previewHasChanges(pv) {
    if (!pv) return false
    if (pv.summary && typeof pv.summary.changes === 'number') return pv.summary.changes > 0
    return Array.isArray(pv.targets) && pv.targets.some(function (t) { return t && t.status === 'ready' })
  }

  var selectedFields = preview && syncMode === 'selective' ? selectedSelectors(preview, overrides) : []
  var selectedCount = selectedFields.length
  var hasChanges = previewHasChanges(preview)
  var canApply = !!preview && hasChanges && (syncMode === 'overwrite' || selectedCount > 0)

  function clearPreviewForChange() {
    setPreview(null)
    setOverrides({})
    setPreviewError('')
    setConfirm(null)
    setFeedback(null)
  }

  function changeSource(value) {
    if (busy || value === sourceId) return
    setSourceId(value)
    if (!spaceMode) {
      setTargetIds(function (list) { return list.filter(function (id) { return id !== value }) })
    }
    clearPreviewForChange()
  }

  function toggleTarget(id, checked) {
    if (busy || spaceMode) return
    setTargetIds(function (list) {
      var has = list.indexOf(id) >= 0
      if (checked === true && !has) return list.concat([id])
      if (checked === false && has) return list.filter(function (x) { return x !== id })
      return list
    })
    clearPreviewForChange()
  }

  function changeMode(next) {
    if (busy || next === syncMode) return
    setSyncMode(next === 'overwrite' ? 'overwrite' : 'selective')
    clearPreviewForChange()
  }

  function changeIncludeData(checked) {
    if (busy) return
    setIncludeData(checked === true)
    clearPreviewForChange()
  }

  function changeNames(value) {
    if (busy) return
    setNamesText(value)
    clearPreviewForChange()
  }

  function toggleSelector(selector, checked) {
    if (busy) return
    setOverrides(function (prev) {
      var next = Object.assign({}, prev)
      next[selector] = checked === true
      return next
    })
    setConfirm(null)
    setFeedback(null)
  }

  function selectAllFields(flag) {
    if (busy || !preview || syncMode !== 'selective') return
    var all = allSelectableSelectors(preview)
    var next = {}
    for (var i = 0; i < all.length; i++) next[all[i]] = flag === true
    setOverrides(next)
    setConfirm(null)
    setFeedback(null)
  }

  function basePayload(action) {
    var payload = { sourceId: sourceId, targetIds: effectiveTargetIds.slice(), action: action }
    var names = parseNamesInput()
    if (names.length) payload.names = names
    return payload
  }

  function buildPreviewPayload() {
    var payload = basePayload('preview')
    if (syncMode === 'overwrite') {
      payload.overwrite = true
      payload.includeData = includeData === true
    } else if (preview) {
      payload.fields = selectedFields.slice()
    } else {
      payload.includeData = includeData === true
    }
    return payload
  }

  function buildApplyPayload() {
    var payload = basePayload('apply')
    if (syncMode === 'overwrite') {
      payload.overwrite = true
      payload.includeData = includeData === true
    } else {
      payload.fields = selectedFields.slice()
    }
    return payload
  }

  async function runPreview() {
    if (lockRef.current || busy) return
    setConfirm(null)
    setFeedback(null)
    setPreviewError('')
    var req = requestRef.current
    if (typeof req !== 'function') {
      setPreviewError(tr('缺少请求函数，无法读取差异。', 'Request function is unavailable; differences cannot be loaded.'))
      return
    }
    if (!sourceId) {
      setPreviewError(tr('请选择来源。', 'Choose a source.'))
      return
    }
    if (!effectiveTargetIds.length) {
      setPreviewError(tr('请先选择至少一个目标空间。', 'Select at least one target workspace first.'))
      return
    }
    var payload = buildPreviewPayload()
    lockRef.current = true
    setBusy('preview')
    try {
      var res = normalizeResponse(await req('/center-sync', payload))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || !Array.isArray(res.targets) || (res.action && res.action !== 'preview')) {
        setPreview(null)
        setOverrides({})
        setPreviewError((res && typeof res.error === 'string' && res.error) || tr('生成差异失败，请重试。', 'Could not generate differences. Try again.'))
        return
      }
      setPreview(res)
      setOverrides({})
      setPreviewError('')
      setConfirm(null)
    } catch (e) {
      if (aliveRef.current) {
        setPreview(null)
        setOverrides({})
        setPreviewError(errorText(e, tr('生成差异失败，请重试。', 'Could not generate differences. Try again.')))
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function askApply() {
    if (lockRef.current || busy || !preview || !canApply) return
    var payload = buildApplyPayload()
    if (!payload.targetIds.length) return
    setFeedback(null)
    setConfirm({
      kind: 'apply',
      payload: payload,
      mode: syncMode,
      targetIds: payload.targetIds.slice(),
      fieldCount: syncMode === 'selective' ? selectedCount : null,
    })
  }

  async function confirmApply() {
    if (lockRef.current || !confirm || confirm.kind !== 'apply') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('缺少请求函数，无法应用同步。', 'Request function is unavailable; the sync cannot be applied.') })
      return
    }
    var payload = confirm.payload
    lockRef.current = true
    setBusy('apply')
    setFeedback(null)
    try {
      var res = normalizeResponse(await req('/center-sync', payload))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || (res.action && res.action !== 'apply')) {
        var failId = res && typeof res.backupId === 'string' && res.backupId ? res.backupId : ''
        if (failId) setRollbackId(failId)
        setFeedback({
          kind: 'error',
          text: ((res && typeof res.error === 'string' && res.error) || tr('同步失败，未确认完成。', 'Sync failed; completion was not confirmed.')) + (failId ? ' · ' + tr('备份编号：', 'Backup ID: ') + failId : ''),
          targets: res && Array.isArray(res.targets) ? res.targets : undefined,
        })
        setConfirm(null)
        return
      }
      var backupId = typeof res.backupId === 'string' && res.backupId ? res.backupId : ''
      if (backupId) {
        setLastBackupId(backupId)
        setRollbackId(backupId)
      }
      var applied = res.summary && typeof res.summary.applied === 'number'
        ? res.summary.applied
        : (Array.isArray(res.targets) ? res.targets.filter(function (t) { return t && t.status === 'applied' }).length : 0)
      var unchanged = res.summary && typeof res.summary.unchanged === 'number' ? res.summary.unchanged : 0
      var msg
      if (res.changed === false) msg = tr('没有需要应用的更改。', 'Nothing needed to be applied.')
      else if (backupId) msg = tr('同步完成：已应用到 ' + applied + ' 个目标，' + unchanged + ' 个未变更。备份编号：', 'Sync complete: applied to ' + applied + ' target(s), ' + unchanged + ' unchanged. Backup ID: ') + backupId
      else msg = tr('同步完成。', 'Sync complete.')
      setFeedback({ kind: 'ok', text: msg, backupId: backupId, targets: res.targets, applied: applied, unchanged: unchanged })
      setPreview(null)
      setOverrides({})
      setPreviewError('')
      setConfirm(null)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('同步请求失败。', 'The sync request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function askRollback(idOverride) {
    if (lockRef.current || busy) return
    var id = idOverride !== undefined && idOverride !== null ? String(idOverride).trim() : String(rollbackId || '').trim()
    if (idOverride !== undefined && idOverride !== null) setRollbackId(id)
    setFeedback(null)
    setConfirm({ kind: 'rollback', backupId: id })
  }

  async function confirmRollback() {
    if (lockRef.current || !confirm || confirm.kind !== 'rollback') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('缺少请求函数，无法回滚。', 'Request function is unavailable; rollback is not possible.') })
      return
    }
    var payload = { action: 'rollback' }
    if (confirm.backupId) payload.backupId = confirm.backupId
    lockRef.current = true
    setBusy('rollback')
    setFeedback(null)
    try {
      var res = normalizeResponse(await req('/center-sync', payload))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || (res.action && res.action !== 'rollback')) {
        setFeedback({
          kind: 'error',
          text: (res && typeof res.error === 'string' && res.error) || tr('回滚失败，未确认恢复。', 'Rollback failed; restoration was not confirmed.'),
          targets: res && Array.isArray(res.targets) ? res.targets : undefined,
        })
        setConfirm(null)
        return
      }
      var restored = typeof res.restoredCount === 'number' ? res.restoredCount : 0
      setFeedback({
        kind: 'ok',
        text: tr('回滚完成：已恢复 ' + restored + ' 个目标。', 'Rollback complete: restored ' + restored + ' target(s).'),
        targets: res.targets,
        rollback: true,
      })
      if (confirm.backupId && lastBackupId === confirm.backupId) setLastBackupId('')
      setPreview(null)
      setOverrides({})
      setPreviewError('')
      setConfirm(null)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('回滚请求失败。', 'The rollback request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function cancelConfirm() {
    if (busy) return
    setConfirm(null)
  }

  function groupLabel(group) {
    var map = {
      appSettings: tr('通用设置', 'App settings'),
      pluginConfig: tr('插件配置', 'Plugin config'),
      pluginData: tr('插件数据', 'Plugin data'),
      presets: tr('预设文件', 'Preset files'),
      context: tr('提示词与指令', 'Prompts & instructions'),
      templates: tr('模板', 'Templates'),
      prompts: tr('提示词方案', 'Prompt palette'),
      favorites: tr('模型收藏', 'Model favorites'),
    }
    return map[group] || String(group || '')
  }

  function changeLabel(change) {
    if (change === 'add') return tr('新增', 'Add')
    if (change === 'modify') return tr('修改', 'Modify')
    if (change === 'remove') return tr('移除', 'Remove')
    if (change === 'protected') return tr('受保护（不复制）', 'Protected (not copied)')
    if (change === 'same') return tr('一致', 'Same')
    return String(change || tr('未报告', 'Not reported'))
  }

  function changeTone(change) {
    if (change === 'add') return 'ok'
    if (change === 'modify') return 'accent'
    if (change === 'remove' || change === 'protected') return change === 'protected' ? 'warn' : 'bad'
    return 'muted'
  }

  function planStatusLabel(status) {
    if (status === 'ready') return tr('有变更', 'Changes')
    if (status === 'unchanged') return tr('无变更', 'No changes')
    return String(status || tr('未报告', 'Not reported'))
  }

  function reasonText(reason) {
    if (reason === 'same-source') return tr('来源与目标相同，不执行同步。', 'Source and target are the same; nothing is synced.')
    if (reason === 'no-matching-items') return tr('没有符合名称过滤或所选字段的项。', 'No items match the name filter or selected fields.')
    return typeof reason === 'string' ? reason : ''
  }

  function outcomeLabel(status) {
    if (status === 'restored') return tr('已恢复', 'Restored')
    if (status === 'unchanged') return tr('未变化', 'Unchanged')
    if (status === 'conflict') return tr('冲突', 'Conflict')
    if (status === 'applied') return tr('已应用', 'Applied')
    if (status === 'failed') return tr('失败', 'Failed')
    return String(status || tr('未报告', 'Not reported'))
  }

  function num(value) {
    return typeof value === 'number' && isFinite(value) ? value : 0
  }

  function pill(text, tone, role) {
    return h('span', { className: 'dshws-sync-pill', 'data-tone': tone || 'muted', 'data-sync-role': role || undefined }, text)
  }

  function renderTargetOptions() {
    if (spaceMode) {
      return h('div', { className: 'dshws-sync-fixed', 'data-sync-fixed-target': spaceId },
        h('strong', null, spaceLabel(spaceId)),
        h('span', { className: 'dshws-sync-muted' }, tr('空间设置内只允许拉取到当前空间，不能选择其他目标。', 'Workspace settings can only pull into this workspace; other targets cannot be selected.')))
    }
    if (spacesLoading && targetOptions.length === 0) {
      return h('div', { role: 'status', className: 'dshws-sync-muted', 'data-sync-spaces-loading': true }, tr('正在读取工作空间列表…', 'Loading workspaces…'))
    }
    if (!targetOptions.length) {
      return h('div', { className: 'dshws-sync-empty-inline', role: 'status', 'data-sync-targets-empty': true },
        tr('暂无可作为目标的普通空间；主界面不能作为同步目标。', 'No target workspaces are available; Main cannot be a sync target.'))
    }
    return h(React.Fragment, null,
      h('div', { className: 'dshws-sync-target-list' }, targetOptions.map(function (t) {
        var checked = targetIds.indexOf(t.id) >= 0
        return h('label', { key: t.id, className: 'dshws-sync-check', 'data-checked': checked ? 'true' : 'false' },
          h('input', {
            type: 'checkbox',
            'data-sync-target': t.id,
            checked: checked,
            disabled: !!busy,
            onChange: function (e) { toggleTarget(t.id, e.target.checked) },
          }),
          h('span', null, t.name, t.name !== t.id ? h('span', null, ' ', h('code', null, t.id)) : null))
      })),
      targetIds.length === 0 ? h('p', { className: 'dshws-sync-muted', 'data-sync-target-hint': true }, tr('请选择至少一个目标空间后再预览差异。', 'Select at least one target workspace before previewing differences.')) : null)
  }

  function renderFieldRow(plan, item, field, targetName) {
    var selector = selectorFor(item, field)
    var selectable = fieldSelectable(field)
    var checked = selectable ? isFieldChecked(item, field, overrides) : false
    var itemTitle = item.name || item.label || item.id || ''
    var label = tr('同步字段：', 'Sync field: ') + targetName + ' · ' + itemTitle + ' · ' + (field.path || tr('整项', 'whole item'))
    return h('div', { key: field.path || 'whole', className: 'dshws-sync-field-row', 'data-sync-field-row': selector },
      syncMode === 'selective' && selectable ? h('input', {
        type: 'checkbox',
        'data-sync-field': selector,
        'data-sync-for': String(plan.id),
        'aria-label': label,
        checked: checked,
        disabled: !!busy,
        onChange: function (e) { toggleSelector(selector, e.target.checked) },
      }) : null,
      h('code', null, field.path || tr('整项', 'whole item')),
      pill(changeLabel(field.change), changeTone(field.change), 'field-change'),
      syncMode === 'overwrite' && selectable && field.selected === true
        ? h('span', { className: 'dshws-sync-muted' }, tr('将覆盖', 'Will overwrite'))
        : null)
  }

  function renderPlan(plan) {
    var pid = String(plan.id !== undefined && plan.id !== null ? plan.id : '')
    var name = plan.name || spaceLabel(pid)
    var items = Array.isArray(plan.items) ? plan.items : []
    var visibleItems = []
    for (var i = 0; i < items.length; i++) {
      var item = items[i]
      if (!item || typeof item !== 'object') continue
      var fields = Array.isArray(item.fields) ? item.fields : []
      var visibleFields = fields.filter(function (f) { return f && f.change !== 'same' })
      if (!visibleFields.length) continue
      visibleItems.push({ item: item, fields: visibleFields })
    }
    var c = plan.counts || {}
    return h('article', { key: pid, className: 'dshws-sync-plan', 'data-sync-plan': pid, 'data-sync-plan-status': plan.status || '' },
      h('div', { className: 'dshws-sync-plan-head' },
        h('div', { className: 'dshws-sync-plan-title' },
          h('strong', null, name),
          name !== pid ? h('code', null, pid) : null,
          pill(planStatusLabel(plan.status), plan.status === 'ready' ? 'accent' : 'muted', 'plan-status')),
        plan.counts ? h('div', { className: 'dshws-sync-muted', 'data-sync-role': 'plan-counts' },
          tr('新增 ' + num(c.add) + ' · 修改 ' + num(c.modify) + ' · 移除 ' + num(c.remove) + ' · 受保护 ' + num(c.protected),
            'Add ' + num(c.add) + ' · Modify ' + num(c.modify) + ' · Remove ' + num(c.remove) + ' · Protected ' + num(c.protected))) : null),
      visibleItems.length === 0
        ? h('div', { className: 'dshws-sync-empty-inline', role: 'status', 'data-sync-plan-empty': true },
          reasonText(plan.reason) || tr('此目标没有可显示的差异项。', 'No differences to show for this target.'))
        : h('div', { className: 'dshws-sync-items' }, visibleItems.map(function (entry, itemIndex) {
          var item = entry.item
          var title = item.name || item.label || item.id || tr('未命名项', 'Unnamed item')
          var secondary = item.label && item.label !== title ? String(item.label) : ''
          var idText = item.id !== undefined && item.id !== null && String(item.id) !== title && String(item.id) !== secondary ? String(item.id) : ''
          return h('div', {
            key: (item.group || '') + '|' + slugOf(item) + '|' + itemIndex,
            className: 'dshws-sync-item',
            'data-sync-item': pid + '|' + (item.group || '') + '|' + slugOf(item),
          },
            h('div', { className: 'dshws-sync-item-head' },
              h('strong', null, title),
              pill(groupLabel(item.group), 'muted', 'group'),
              secondary ? h('code', null, secondary) : null,
              idText ? h('code', null, idText) : null,
              pill(changeLabel(item.change), changeTone(item.change), 'item-change')),
            h('div', { className: 'dshws-sync-fields' }, entry.fields.map(function (field) {
              return renderFieldRow(plan, item, field, name)
            })))
        })))
  }

  function renderTargetNames(ids) {
    return ids.map(function (id) { return spaceLabel(id) }).join(tr('、', ', '))
  }

  function renderApplyConfirm() {
    if (!confirm || confirm.kind !== 'apply') return null
    var names = renderTargetNames(confirm.targetIds || [])
    var overwrite = confirm.mode === 'overwrite'
    var detail = overwrite
      ? tr('将用“' + sourceLabel(sourceId) + '”覆盖 ' + (confirm.targetIds || []).length + ' 个目标（' + names + '）的可迁移配置，并在写入前自动备份。端口、身份、凭据与托管块仍受保护；模板、提示词方案与收藏不包含在覆盖模式中。',
        'Overwrite migratable configuration on ' + (confirm.targetIds || []).length + ' target(s) (' + names + ') from “' + sourceLabel(sourceId) + '”, after an automatic backup. Ports, identity, credentials and managed blocks stay protected; templates, prompt palettes and favorites are not included in overwrite mode.')
      : tr('将向 ' + (confirm.targetIds || []).length + ' 个目标（' + names + '）应用 ' + num(confirm.fieldCount) + ' 个选中的字段。写入前会自动备份；未选中的本地改动、凭据、端口、身份与托管块不会复制。',
        'Apply ' + num(confirm.fieldCount) + ' selected field(s) to ' + (confirm.targetIds || []).length + ' target(s) (' + names + '). An automatic backup is taken first; unselected local changes, credentials, ports, identity and managed blocks are not copied.')
    return h('div', { className: 'dshws-sync-confirm', role: 'region', 'aria-label': tr('确认应用同步', 'Confirm applying sync'), 'data-sync-confirm': 'apply' },
      h('strong', null, overwrite ? tr('确认备份并覆盖这些目标？', 'Back up and overwrite these targets?') : tr('确认应用这些差异？', 'Apply these differences?')),
      h('p', null, detail),
      h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'confirm-apply', disabled: !!busy,
          onClick: confirmApply,
        }, busy === 'apply' ? tr('正在应用…', 'Applying…') : (overwrite ? tr('确认覆盖并备份', 'Overwrite after backup') : tr('确认应用', 'Confirm apply'))),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  function renderOutcomes(list) {
    if (!Array.isArray(list) || !list.length) return null
    return h('ul', { className: 'dshws-sync-outcomes', 'data-sync-outcomes': true }, list.map(function (t, index) {
      if (!t || typeof t !== 'object') return null
      var id = t.id !== undefined && t.id !== null ? String(t.id) : ('target-' + index)
      var name = t.name || spaceLabel(id)
      return h('li', { key: id + '|' + index, 'data-sync-outcome': id },
        name + ' · ' + outcomeLabel(t.status) + (t.reason ? ' · ' + String(t.reason) : ''))
    }))
  }

  function renderPreview() {
    if (!preview) return null
    var src = preview.source && typeof preview.source === 'object' ? preview.source : { id: sourceId, name: sourceLabel(sourceId) }
    var srcName = src.name || sourceLabel(src.id)
    var targetsList = Array.isArray(preview.targets) ? preview.targets : []
    var targetNames = targetsList.map(function (t) { return t.name || spaceLabel(t.id) }).join(tr('、', ', '))
    var summary = preview.summary && typeof preview.summary === 'object' ? preview.summary : {}
    var protectedFields = typeof summary.protectedFields === 'number' ? summary.protectedFields : 0
    return h('section', { className: 'dshws-sync-preview', 'data-sync-preview': true, 'aria-label': tr('差异预览', 'Difference preview') },
      h('div', { className: 'dshws-sync-preview-head' },
        h('div', null,
          h('h3', null, tr('差异预览', 'Difference preview')),
          h('p', { className: 'dshws-sync-muted', 'data-sync-role': 'summary' }, tr('来源：', 'Source: ') + srcName + ' → ' + tr('目标：', 'Targets: ') + targetNames)),
        pill(tr('只读预览 · 不回显配置值', 'Read-only preview · no values shown'), 'accent', 'preview-kind')),
      h('div', { className: 'dshws-sync-counts' },
        pill(tr('目标 ' + num(summary.targets), 'Targets ' + num(summary.targets)), 'muted', 'count-targets'),
        pill(tr('有变更 ' + num(summary.changes), 'With changes ' + num(summary.changes)), num(summary.changes) > 0 ? 'accent' : 'muted', 'count-changes'),
        pill(tr('无变更 ' + num(summary.unchanged), 'No changes ' + num(summary.unchanged)), 'muted', 'count-unchanged'),
        pill(tr('受保护字段 ' + protectedFields, 'Protected fields ' + protectedFields), protectedFields > 0 ? 'warn' : 'muted', 'count-protected')),
      syncMode === 'selective' ? h('div', { className: 'dshws-sync-toolbar' },
        h('span', { className: 'dshws-sync-muted', 'data-sync-role': 'selection-count' }, tr('已选 ' + selectedCount + ' 个字段', selectedCount + ' field(s) selected')),
        h('div', { className: 'dshws-sync-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'select-all', disabled: !!busy,
            onClick: function () { selectAllFields(true) },
          }, tr('全选可同步项', 'Select all syncable')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'clear-selection', disabled: !!busy,
            onClick: function () { selectAllFields(false) },
          }, tr('清除选择', 'Clear selection')))) : h('p', { className: 'dshws-sync-muted' }, tr('覆盖模式将按来源覆盖下列可迁移项；受保护项不会写入。模板、提示词方案与收藏请切换到按字段勾选模式单独选择。', 'Overwrite mode replaces the migratable items below from the source; protected items are never written. For templates, prompt palettes or favorites, switch to Pick fields and select them explicitly.')),
      h('div', { className: 'dshws-sync-plans' }, targetsList.length > 0
        ? targetsList.map(renderPlan)
        : h('div', { className: 'dshws-sync-empty-inline', role: 'status', 'data-sync-plans-empty': true }, tr('没有目标结果。', 'No target results.'))),
      renderApplyConfirm(),
      h('div', { className: 'dshws-sync-apply' },
        h('span', { className: 'dshws-sync-muted', 'data-sync-role': 'apply-hint' },
          !canApply
            ? (hasChanges ? tr('请至少勾选一个可同步字段。', 'Select at least one syncable field.') : tr('没有可应用的变更。', 'No changes to apply.'))
            : (syncMode === 'overwrite'
              ? tr('将覆盖可迁移配置，写入前自动备份。', 'Migratable configuration will be overwritten after an automatic backup.')
              : tr('只应用勾选的字段，未选中的本地改动会保留。', 'Only checked fields are applied; unselected local changes stay.'))),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'apply',
          disabled: !!busy || !canApply || !!(confirm && confirm.kind === 'apply'), onClick: askApply,
        }, syncMode === 'overwrite' ? tr('备份并覆盖…', 'Back up and overwrite…') : tr('应用选中项…', 'Apply selected…'))))
  }

  function renderRollbackConfirm() {
    if (!confirm || confirm.kind !== 'rollback') return null
    var id = typeof confirm.backupId === 'string' ? confirm.backupId : ''
    return h('div', { className: 'dshws-sync-confirm', role: 'region', 'aria-label': tr('确认回滚', 'Confirm rollback'), 'data-sync-confirm': 'rollback' },
      h('strong', null, id ? tr('确认回滚这个备份？', 'Roll back this backup?') : tr('确认回滚最近一次备份？', 'Roll back the latest backup?')),
      id ? h('p', null, tr('备份编号：', 'Backup ID: '), h('code', null, id)) : null,
      h('p', { className: 'dshws-sync-muted' }, tr('若目标配置在同步后又被修改，服务端会报告冲突并停止回滚，不会强行覆盖或部分恢复。', 'If target configuration changed after the sync, the server reports a conflict and stops; nothing is overwritten or partially restored.')),
      h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'confirm-rollback', disabled: !!busy,
          onClick: confirmRollback,
        }, busy === 'rollback' ? tr('正在回滚…', 'Rolling back…') : tr('确认回滚', 'Confirm rollback')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  return h('section', {
    className: 'dshws-next dshws-next-stack dshws-sync-root',
    'data-sync-root': true,
    'data-sync-space': spaceMode ? spaceId : '',
    'aria-busy': busy || spacesLoading ? true : undefined,
    'aria-label': tr('配置同步', 'Configuration sync'),
  },
    h('style', { key: 'sync-style' }, SYNC_CSS),
    h('div', { className: 'dshws-next-head dshws-sync-head' },
      h('div', { className: 'dshws-card-body' },
        h('h2', null, tr('配置同步', 'Configuration sync')),
        h('p', { className: 'dshws-next-muted' }, tr('比较来源与目标的可迁移配置差异，按字段勾选并保留本地未选改动；覆盖前自动备份，可回滚。差异只显示字段路径与变更类型，不回显配置值或凭据。', 'Compare migratable configuration between a source and its targets. Pick fields to keep unselected local changes; overwrites are backed up and can be rolled back. Diffs show field paths and change kinds only—never values or credentials.')),
        h('div', { className: 'dshws-sync-context' },
          h('span', { className: 'dshws-badge', 'data-sync-role': 'mode' }, spaceMode
            ? tr('当前空间：', 'Current workspace: ') + spaceLabel(spaceId) + ' · ' + tr('仅拉取到本空间', 'pull to this workspace only')
            : tr('大厅视图 · 可向多个空间推送；主界面不可作为目标', 'Hall view · push to one or more workspaces; Main cannot be a target')))))
    ,
    feedback ? h('div', {
      role: feedback.kind === 'error' ? 'alert' : 'status',
      className: (feedback.kind === 'error' ? 'dshws-next-error ' : 'dshws-next-notice ') + 'dshws-sync-feedback',
      'data-sync-feedback': feedback.kind,
    }, h('div', { className: 'dshws-sync-feedback-body' },
      h('span', { className: 'dshws-sync-feedback-text', 'data-sync-role': 'feedback-text' }, feedback.text),
      renderOutcomes(feedback.targets),
      feedback.kind === 'ok' && feedback.backupId ? h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'undo-last', disabled: !!busy,
          onClick: function () { askRollback(feedback.backupId) },
        }, tr('撤销刚应用的同步…', 'Undo last sync…'))) : null)) : null
    ,
    h('section', { className: 'dshws-sync-card', 'data-sync-form': true, 'aria-label': tr('同步范围与差异', 'Sync scope and differences') },
      h('div', { className: 'dshws-sync-grid' },
        h('label', { className: 'dshws-sync-field' },
          h('span', null, tr('来源', 'Source')),
          h('select', {
            className: 'dshws-select', 'data-sync-source': true, value: sourceId, disabled: !!busy,
            'aria-label': tr('选择配置来源', 'Choose configuration source'),
            onChange: function (e) { changeSource(e.target.value) },
          }, sourceOptions.map(function (o) {
            var extra = o.id !== 'main' && o.id !== 'default' && o.id !== 'blank' && o.label !== o.id ? ' (' + o.id + ')' : ''
            return h('option', { key: o.id, value: o.id }, o.label + extra)
          })))),
      h('fieldset', { className: 'dshws-sync-fieldset' },
        h('legend', null, tr('目标空间', 'Target workspaces')),
        renderTargetOptions()),
      h('fieldset', { className: 'dshws-sync-fieldset' },
        h('legend', null, tr('同步方式', 'Sync mode')),
        h('div', { className: 'dshws-sync-mode-list' },
          h('label', { className: 'dshws-sync-mode', 'data-checked': syncMode === 'selective' ? 'true' : 'false' },
            h('input', {
              type: 'radio', name: radioName, 'data-sync-mode': 'selective', checked: syncMode === 'selective', disabled: !!busy,
              onChange: function () { changeMode('selective') },
            }),
            h('span', null,
              h('strong', null, tr('按字段勾选', 'Pick fields')),
              h('span', null, tr('只同步勾选的差异字段，保留本地未选改动；模板、方案与收藏可单独勾选。', 'Sync only checked differing fields and keep unselected local changes; templates, prompt palettes and favorites can be selected separately.')))),
          h('label', { className: 'dshws-sync-mode', 'data-checked': syncMode === 'overwrite' ? 'true' : 'false' },
            h('input', {
              type: 'radio', name: radioName, 'data-sync-mode': 'overwrite', checked: syncMode === 'overwrite', disabled: !!busy,
              onChange: function () { changeMode('overwrite') },
            }),
            h('span', null,
              h('strong', null, tr('一键覆盖可迁移配置', 'Overwrite migratable configuration')),
              h('span', null, tr('先自动备份，再按来源覆盖可迁移配置；端口、身份、凭据与托管块仍受保护。单列数据不随覆盖。', 'Take an automatic backup, then overwrite migratable configuration from the source; ports, identity, credentials and managed blocks stay protected. Separate data is excluded.')))))),
      h('div', { className: 'dshws-sync-options' },
        h('label', { className: 'dshws-sync-check', 'data-checked': includeData ? 'true' : 'false' },
          h('input', {
            type: 'checkbox', 'data-sync-option': 'includeData', checked: includeData, disabled: !!busy,
            onChange: function (e) { changeIncludeData(e.target.checked) },
          }),
          h('span', null, tr('包含插件数据（默认关闭；预览后仍可逐项取消）', 'Include plugin data (off by default; individual fields can still be unchecked after preview)'))),
        h('details', { className: 'dshws-sync-details' },
          h('summary', null, tr('高级：按名称过滤（names）', 'Advanced: filter by name (names)')),
          h('label', { className: 'dshws-sync-field' },
            h('span', null, tr('只处理名称匹配的配置项', 'Only process matching item names')),
            h('input', {
              type: 'text', className: 'dshws-input', 'data-sync-names': true, value: namesText, disabled: !!busy,
              placeholder: tr('留空为全部；逗号分隔，例如 locale, @example/hello', 'Empty means all; comma-separated, e.g. locale, @example/hello'),
              onChange: function (e) { changeNames(e.target.value) },
            })),
          h('p', { className: 'dshws-sync-hint' }, tr('过滤不会扩大所选字段；模板、方案与收藏仍需显式勾选。', 'Filtering never widens selected fields; templates, prompt palettes and favorites still require explicit selection.')))),
      h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'preview',
          disabled: !!busy || effectiveTargetIds.length === 0 || !sourceId, onClick: runPreview,
        }, busy === 'preview' ? tr('正在生成差异…', 'Generating differences…') : tr('预览差异', 'Preview differences')),
        preview ? h('span', { className: 'dshws-sync-muted' }, tr('修改字段勾选后可再次预览以刷新差异；应用前请确认。', 'After changing field checkboxes you may preview again to refresh; confirm before applying.')) : null))
    ,
    previewError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-sync-alert', 'data-sync-preview-error': true },
      h('span', null, previewError),
      h('button', {
        type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'retry-preview', disabled: !!busy || effectiveTargetIds.length === 0, onClick: runPreview,
      }, tr('重试', 'Retry'))) : null
    ,
    renderPreview()
    ,
    h('section', { className: 'dshws-sync-card', 'data-sync-rollback-section': true, 'aria-label': tr('回滚', 'Rollback') },
      h('h3', null, tr('回滚', 'Rollback')),
      h('p', { className: 'dshws-sync-muted' }, tr('每次应用前服务端都会生成备份。应用成功后可直接点“撤销刚应用的同步”，也可输入备份编号回滚到更早的同步前状态；同步后配置若又被修改，服务端会报告冲突并停止，不会部分恢复。', 'The server creates a backup before every apply. After a successful apply, use “Undo last sync” or enter an earlier backup ID to roll back; if configuration changed after the sync, the server reports a conflict and stops without partial restoration.')),
      lastBackupId ? h('div', { className: 'dshws-sync-muted', 'data-sync-role': 'last-backup' }, tr('最近应用的备份：', 'Last applied backup: '), h('code', null, lastBackupId)) : null,
      h('div', { className: 'dshws-sync-rollback-row' },
        h('label', { className: 'dshws-sync-field' },
          h('span', null, tr('备份编号（可选）', 'Backup ID (optional)')),
          h('input', {
            type: 'text', className: 'dshws-input', 'data-sync-rollback-id': true, value: rollbackId, disabled: !!busy,
            placeholder: tr('留空回滚最新备份', 'Leave empty to roll back the latest backup'),
            'aria-label': tr('备份编号', 'Backup ID'),
            onChange: function (e) {
              setRollbackId(e.target.value)
              if (confirm && confirm.kind === 'rollback') setConfirm(null)
            },
          })),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'rollback', disabled: !!busy || !requestRef.current,
          onClick: function () { askRollback() },
        }, tr('回滚…', 'Roll back…'))),
      renderRollbackConfirm())
  )
}
