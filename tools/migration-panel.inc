/* Legacy explicit shared-plugin migration panel (classic script fragment).
 *
 * Inlined inside the lib/client.js factory where React, h and roleText exist.
 * No imports, exports, globals or top-level variables are created.
 *
 * Contract: POST /instance-migration (hall only)
 *   preview:  { action: 'preview' }
 *   apply:    { action: 'apply', confirmed: true, items: [{ spaceId, plugin }] }
 *   rollback: { action: 'rollback', confirmed: true, migrationId }
 *
 * This UI only requests data/configuration separation. It never claims a
 * same-process tier, never sends an auto-reload flag and never calls a reload
 * or restart route. Previously applied migrations can be rolled back after an
 * explicit confirmation; server-side checks keep conflicts untouched.
 */
function MigrationPanel(props) {
  'use strict'

  props = props || {}
  var tr = roleText
  var requestRef = React.useRef(props.request)
  requestRef.current = props.request
  var aliveRef = React.useRef(true)
  var lockRef = React.useRef(false)

  var previewState = React.useState(null)
  var preview = previewState[0], setPreview = previewState[1]
  var selectedState = React.useState({})
  var selected = selectedState[0], setSelected = selectedState[1]
  var previewErrorState = React.useState('')
  var previewError = previewErrorState[0], setPreviewError = previewErrorState[1]
  var busyState = React.useState('')
  var busy = busyState[0], setBusy = busyState[1]
  var staleState = React.useState(false)
  var stale = staleState[0], setStale = staleState[1]
  var confirmState = React.useState(null)
  var confirm = confirmState[0], setConfirm = confirmState[1]
  var feedbackState = React.useState(null)
  var feedback = feedbackState[0], setFeedback = feedbackState[1]
  var rollbackState = React.useState(function () {
    return props.initialRollbackId === undefined || props.initialRollbackId === null ? '' : String(props.initialRollbackId).trim()
  })
  var rollbackId = rollbackState[0], setRollbackId = rollbackState[1]

  var MIGRATION_CSS = [
    '.dshws-migration-root{display:grid;gap:14px;align-content:start;min-width:0}',
    '.dshws-migration-root .dshws-migration-head p{margin:4px 0 0}',
    '.dshws-migration-root .dshws-migration-note{display:grid;gap:4px;padding:11px 13px;border:1px solid var(--hall-attention,rgba(217,119,6,.28));border-radius:9px;background:var(--hall-attention,rgba(217,119,6,.10));font-size:12.5px;line-height:1.6}',
    '.dshws-migration-root .dshws-migration-card{display:grid;gap:11px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-migration-root .dshws-migration-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px}',
    '.dshws-migration-root .dshws-migration-pills{display:flex;flex-wrap:wrap;gap:6px}',
    '.dshws-migration-root .dshws-migration-pill{display:inline-flex;align-items:center;padding:2px 8px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:999px;font-size:11.5px;line-height:1.55}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="ok"]{background:var(--hall-success,rgba(22,163,74,.12))}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="warn"]{background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="accent"]{background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="bad"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.dshws-migration-root .dshws-migration-spaces{display:grid;gap:10px}',
    '.dshws-migration-root .dshws-migration-space{display:grid;gap:9px;padding:11px 12px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:9px;background:var(--hall-control,#1c202c);min-width:0}',
    '.dshws-migration-root .dshws-migration-space-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}',
    '.dshws-migration-root .dshws-migration-items{display:grid;gap:7px}',
    '.dshws-migration-root .dshws-migration-item{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid var(--hall-line,rgba(148,163,184,.18));border-radius:7px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-migration-root .dshws-migration-item[data-migration-eligible="false"]{opacity:.86}',
    '.dshws-migration-root .dshws-migration-item input{margin-top:3px;flex:0 0 auto}',
    '.dshws-migration-root .dshws-migration-item-body{display:grid;gap:4px;min-width:0;flex:1 1 auto}',
    '.dshws-migration-root .dshws-migration-item-line{display:flex;flex-wrap:wrap;align-items:center;gap:5px 8px}',
    '.dshws-migration-root .dshws-migration-item strong{font-size:12.5px;font-weight:600;overflow-wrap:anywhere}',
    '.dshws-migration-root .dshws-migration-item code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);color:var(--hall-muted,#9ca3af);overflow-wrap:anywhere}',
    '.dshws-migration-root .dshws-migration-detail,.dshws-migration-root .dshws-migration-muted{font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-migration-root .dshws-migration-actions{display:flex;flex-wrap:wrap;align-items:center;gap:7px}',
    '.dshws-migration-root .dshws-migration-confirm{display:grid;gap:8px;padding:11px 12px;border:1px solid rgba(217,119,6,.34);border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));font-size:12.5px;line-height:1.6}',
    '.dshws-migration-root .dshws-migration-confirm p{margin:0}',
    '.dshws-migration-root .dshws-migration-feedback{padding:10px 12px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:8px;font-size:12.5px;line-height:1.6;overflow-wrap:anywhere}',
    '.dshws-migration-root .dshws-migration-feedback[data-kind="ok"]{background:var(--hall-success,rgba(22,163,74,.12))}',
    '.dshws-migration-root .dshws-migration-feedback[data-kind="error"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.dshws-migration-root .dshws-migration-rollback-row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px}',
    '.dshws-migration-root .dshws-migration-rollback-row label{display:grid;gap:4px;flex:1 1 280px;font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.dshws-migration-root .dshws-migration-rollback-row input{width:100%;box-sizing:border-box}',
    '@media (max-width:620px){.dshws-migration-root .dshws-migration-card{padding:12px}.dshws-migration-root .dshws-migration-actions .dshws-btn{flex:1 1 auto}}',
    '@media (prefers-reduced-motion:reduce){.dshws-migration-root *{transition:none!important}}',
  ].join('\n')

  function normalizeRes(res) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) return res
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data) &&
      res.spaces === undefined && res.items === undefined && res.summary === undefined) {
      var out = Object.assign({}, res.data)
      if (out.ok === undefined && typeof res.ok === 'boolean') out.ok = res.ok
      if (res.error && out.error === undefined) out.error = res.error
      if (res.code && out.code === undefined) out.code = res.code
      return out
    }
    return res
  }

  function errorText(e, fallback) {
    if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
    if (typeof e === 'string' && e) return e
    return fallback
  }

  function responseError(res, fallback) {
    var text = res && typeof res.error === 'string' && res.error ? res.error : fallback
    if (res && typeof res.code === 'string' && res.code) text += ' [' + res.code + ']'
    return text
  }

  function selectionKey(spaceId, plugin) {
    return String(spaceId) + '|' + String(plugin)
  }

  function eligibleKeys(pv) {
    var keys = [], seen = {}
    if (!pv) return keys
    var source = Array.isArray(pv.items) ? pv.items : []
    for (var i = 0; i < source.length; i++) {
      var it = source[i]
      if (!it || it.spaceId === undefined || it.plugin === undefined) continue
      var key = selectionKey(it.spaceId, it.plugin)
      if (!seen[key]) { seen[key] = true; keys.push(key) }
    }
    if (!keys.length && Array.isArray(pv.spaces)) {
      for (var s = 0; s < pv.spaces.length; s++) {
        var sp = pv.spaces[s]
        var items = sp && Array.isArray(sp.items) ? sp.items : []
        for (var j = 0; j < items.length; j++) {
          var item = items[j]
          if (!item || item.eligible !== true) continue
          var k = selectionKey(sp.id, item.plugin)
          if (!seen[k]) { seen[k] = true; keys.push(k) }
        }
      }
    }
    return keys
  }

  function selectedItemsFrom(pv, map) {
    var out = []
    if (!pv || !Array.isArray(pv.spaces)) return out
    for (var s = 0; s < pv.spaces.length; s++) {
      var sp = pv.spaces[s]
      if (!sp || !Array.isArray(sp.items)) continue
      for (var i = 0; i < sp.items.length; i++) {
        var item = sp.items[i]
        if (!item || item.eligible !== true) continue
        var key = selectionKey(sp.id, item.plugin)
        if (map && map[key] === true) out.push({ spaceId: String(sp.id), plugin: String(item.plugin) })
      }
    }
    return out
  }

  async function loadPreview() {
    if (lockRef.current) return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setPreview(null)
      setPreviewError(tr('请求函数不可用，无法读取迁移清单。', 'Request function is unavailable; the migration list cannot be loaded.'))
      return
    }
    lockRef.current = true
    setBusy('preview')
    setPreviewError('')
    setConfirm(null)
    try {
      var res = normalizeRes(await req('/instance-migration', { action: 'preview' }))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || !Array.isArray(res.spaces)) {
        setPreview(null)
        setSelected({})
        setPreviewError(responseError(res, tr('读取迁移清单失败，请重试。', 'Could not load the migration list. Try again.')))
        return
      }
      setPreview(res)
      var next = {}
      var keys = eligibleKeys(res)
      for (var i = 0; i < keys.length; i++) next[keys[i]] = true
      setSelected(next)
      setStale(false)
      var rollbacks = Array.isArray(res.rollbacks) ? res.rollbacks : []
      if (rollbacks.length && rollbacks[0] && rollbacks[0].migrationId) {
        var firstId = String(rollbacks[0].migrationId)
        setRollbackId(function (prev) { return prev ? prev : firstId })
      }
    } catch (e) {
      if (!aliveRef.current) return
      setPreview(null)
      setSelected({})
      setPreviewError(errorText(e, tr('读取迁移清单失败，请重试。', 'Could not load the migration list. Try again.')))
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  React.useEffect(function () {
    aliveRef.current = true
    void loadPreview()
    return function () {
      aliveRef.current = false
      lockRef.current = false
    }
  }, [])

  var selectedItems = selectedItemsFrom(preview, selected)
  var allKeys = eligibleKeys(preview)
  var allChecked = allKeys.length > 0 && allKeys.every(function (key) { return selected[key] === true })
  var canAskApply = !!preview && !stale && !busy && selectedItems.length > 0 && !previewError
  var summary = preview && preview.summary && typeof preview.summary === 'object' ? preview.summary : {}
  var eligibleCount = typeof summary.eligible === 'number' ? summary.eligible : allKeys.length
  var blockedCount = typeof summary.blocked === 'number' ? summary.blocked : 0
  var pluginCount = typeof summary.plugins === 'number' ? summary.plugins : (eligibleCount + blockedCount)
  var spaceCount = typeof summary.spaces === 'number' ? summary.spaces : (preview && Array.isArray(preview.spaces) ? preview.spaces.length : 0)

  function toggleItem(spaceId, plugin, checked) {
    if (lockRef.current || busy || stale || !preview) return
    var key = selectionKey(spaceId, plugin)
    setSelected(function (prev) {
      var next = Object.assign({}, prev)
      if (checked === true) next[key] = true
      else delete next[key]
      return next
    })
    setConfirm(null)
    setFeedback(null)
  }

  function setAll(flag) {
    if (lockRef.current || busy || stale || !preview) return
    var next = {}
    if (flag === true) for (var i = 0; i < allKeys.length; i++) next[allKeys[i]] = true
    setSelected(next)
    setConfirm(null)
    setFeedback(null)
  }

  function askApply() {
    if (lockRef.current || busy || !canAskApply) return
    setFeedback(null)
    setConfirm({ kind: 'apply', items: selectedItems.map(function (item) { return { spaceId: item.spaceId, plugin: item.plugin } }) })
  }

  async function confirmApply() {
    if (lockRef.current || !confirm || confirm.kind !== 'apply') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('请求函数不可用，无法执行迁移。', 'Request function is unavailable; migration cannot run.') })
      return
    }
    var items = confirm.items
    lockRef.current = true
    setBusy('apply')
    setFeedback(null)
    try {
      var res = normalizeRes(await req('/instance-migration', { action: 'apply', confirmed: true, items: items }))
      if (!aliveRef.current) return
      if (!res || res.ok !== true) {
        setFeedback({ kind: 'error', text: responseError(res, tr('迁移未完成，请刷新后重试。', 'Migration did not complete; refresh and try again.')) })
        setConfirm(null)
        if (res && (res.code === 'NOT_ELIGIBLE' || res.code === 'CONFLICT' || res.code === 'STATE_CHANGED')) setStale(true)
        return
      }
      var migrationId = typeof res.migrationId === 'string' ? res.migrationId : (typeof res.backupId === 'string' ? res.backupId : '')
      if (migrationId) setRollbackId(migrationId)
      var copied = res.summary && typeof res.summary.plugins === 'number'
        ? res.summary.plugins
        : (Array.isArray(res.items) ? res.items.length : items.length)
      var msg = tr('已为 ' + copied + ' 个插件建立空间本地的数据/配置副本。实际效果仅为数据与配置分离，非同进程隔离；不会自动重载，请稍后手动重载相关空间。',
        'Created space-local data/config copies for ' + copied + ' plugin(s). This is data/configuration separation only, not same-process isolation. Nothing was reloaded automatically; reload the affected spaces manually.')
      if (migrationId) msg += ' ' + tr('迁移编号：', 'Migration ID: ') + migrationId
      setFeedback({ kind: 'ok', text: msg, migrationId: migrationId })
      setPreview(null)
      setSelected({})
      setConfirm(null)
      setStale(true)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('迁移请求失败。', 'The migration request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function askRollback(idOverride) {
    if (lockRef.current || busy) return
    var id = idOverride === undefined || idOverride === null ? String(rollbackId || '').trim() : String(idOverride).trim()
    if (!id) {
      setFeedback({ kind: 'error', text: tr('请先填写迁移编号。', 'Enter a migration ID first.') })
      return
    }
    if (idOverride !== undefined && idOverride !== null) setRollbackId(id)
    setFeedback(null)
    setConfirm({ kind: 'rollback', migrationId: id })
  }

  async function confirmRollback() {
    if (lockRef.current || !confirm || confirm.kind !== 'rollback') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('请求函数不可用，无法回退。', 'Request function is unavailable; rollback cannot run.') })
      return
    }
    var migrationId = confirm.migrationId
    lockRef.current = true
    setBusy('rollback')
    setFeedback(null)
    try {
      var res = normalizeRes(await req('/instance-migration', { action: 'rollback', confirmed: true, migrationId: migrationId }))
      if (!aliveRef.current) return
      if (!res || res.ok !== true) {
        setFeedback({ kind: 'error', text: responseError(res, tr('回退未完成，配置或数据可能已经变化。', 'Rollback did not complete; data or configuration may have changed.')) })
        setConfirm(null)
        return
      }
      var text = res.changed === false
        ? tr('该迁移已回退，无需重复操作。', 'This migration is already rolled back; nothing else was changed.')
        : tr('回退完成，共享目录联接和原共享设置已恢复。不会自动重载，请稍后手动重载相关空间。', 'Rollback complete; shared links and original sharing settings were restored. Nothing was reloaded automatically.')
      if (res.changed !== false) text += ' ' + tr('迁移编号：', 'Migration ID: ') + migrationId
      setFeedback({ kind: 'ok', text: text })
      setPreview(null)
      setSelected({})
      setConfirm(null)
      setStale(true)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('回退请求失败。', 'The rollback request failed.')) })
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

  function reasonLabel(reason) {
    var labels = {
      'unsupported-plugin': tr('不在可安全拆分的插件范围内', 'Not an allowlisted safely separable plugin'),
      'isolated-space': tr('隔离空间中的旧记录，保持不动', 'Legacy entry in an isolated space; left untouched'),
      'source-missing': tr('主端共享目录不存在，保持不动', 'Shared main directory is missing; left untouched'),
      'linked-source': tr('共享目录或其中项目是链接，保持不动', 'Shared directory or an entry inside it is linked; left untouched'),
      'source-not-directory': tr('共享路径不是普通目录，保持不动', 'Shared path is not a regular directory; left untouched'),
      'linked-destination-path': tr('空间数据路径包含链接，保持不动', 'Space data path contains a link; left untouched'),
      'dest-parent-missing': tr('空间本地数据目录不存在，保持不动', 'Space-local data directory is missing; left untouched'),
      'link-missing': tr('未找到旧共享联接，保持不动', 'Legacy shared link is missing; left untouched'),
      'already-local': tr('已是本地目录，保持不动', 'Already a local directory; left untouched'),
      'foreign-link': tr('联接指向别处，保持不动', 'Link points elsewhere; left untouched'),
      'link-unreadable': tr('联接无法读取，保持不动', 'Link is unreadable; left untouched'),
      'unsupported-data': tr('含无法安全拆分的数据，保持不动', 'Contains state that cannot be split safely; left untouched'),
      'hardlink-source': tr('含硬链接文件，保持不动', 'Contains a hard-linked file; left untouched'),
      'too-large': tr('配置数据过大，保持不动', 'Configuration data is too large; left untouched'),
      'invalid-or-nonportable-data': tr('配置无效或不可移植，保持不动', 'Settings are invalid or non-portable; left untouched'),
      'nonportable-data': tr('含历史、账号或凭据类字段，保持不动', 'Contains history/account/credential-like fields; left untouched'),
      'config-preview-unavailable': tr('无法核对配置复制，保持不动', 'Portable configuration could not be checked; left untouched'),
      'no-migratable-config': tr('没有可复制的配置，保持不动', 'No portable configuration to copy; left untouched'),
    }
    return labels[reason] || String(reason || tr('不符合安全迁移条件', 'Not eligible for safe migration'))
  }

  function spaceStatusLabel(status) {
    if (status === 'eligible') return tr('可迁移', 'Eligible')
    if (status === 'mixed') return tr('部分可迁移', 'Partly eligible')
    return tr('全部保持不动', 'All left untouched')
  }

  function spaceTone(status) {
    if (status === 'eligible') return 'ok'
    if (status === 'mixed') return 'warn'
    return 'bad'
  }

  function pill(text, tone, role) {
    return h('span', { className: 'dshws-migration-pill', 'data-tone': tone || 'accent', 'data-migration-role': role || undefined }, text)
  }

  function renderConfirmApply() {
    if (!confirm || confirm.kind !== 'apply') return null
    var spaceIds = []
    for (var i = 0; i < confirm.items.length; i++) if (spaceIds.indexOf(confirm.items[i].spaceId) < 0) spaceIds.push(confirm.items[i].spaceId)
    return h('div', { className: 'dshws-migration-confirm', role: 'region', 'data-migration-confirm': 'apply', 'aria-label': tr('确认批量迁移', 'Confirm batch migration') },
      h('strong', null, tr('确认备份并批量迁移？', 'Back up and migrate these plugins?')),
      h('p', null, tr('将为 ' + spaceIds.length + ' 个空间中的 ' + confirm.items.length + ' 个明确共享的插件复制限定范围内的可迁移配置与数据文件，并从共享白名单中移除这些插件、解除对应旧联接。其他插件和主端原数据保持不动；写入前自动备份，出现冲突会停止。',
        'For ' + confirm.items.length + ' explicitly shared plugin(s) in ' + spaceIds.length + ' space(s), copy allowlisted portable configuration and data files, remove them from the shared list and detach their old links. Other plugins and shared main data stay untouched; backups are taken first and conflicts stop the operation.')),
      h('p', null, tr('实际效果只是数据/配置分离，不是同进程隔离或独立进程；主端插件代码进程不变。不会自动重载，需稍后手动重载对应空间。',
        'The actual effect is data/configuration separation only—not same-process or separate-process isolation. The main plugin runtime is unchanged. Nothing will be reloaded automatically; reload affected spaces manually later.')),
      h('div', { className: 'dshws-migration-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-migration-action': 'confirm-apply', disabled: !!busy,
          onClick: confirmApply,
        }, busy === 'apply' ? tr('正在迁移…', 'Migrating…') : tr('确认迁移并备份', 'Confirm and back up')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  function renderConfirmRollback() {
    if (!confirm || confirm.kind !== 'rollback') return null
    return h('div', { className: 'dshws-migration-confirm', role: 'region', 'data-migration-confirm': 'rollback', 'aria-label': tr('确认回退迁移', 'Confirm migration rollback') },
      h('strong', null, tr('确认回退这次迁移？', 'Roll back this migration?')),
      h('p', null, tr('迁移编号：', 'Migration ID: '), h('code', null, confirm.migrationId)),
      h('p', { className: 'dshws-migration-muted' }, tr('只会恢复本次迁移涉及的本地副本、旧共享联接和原共享设置。若迁移后的数据或配置已被修改，服务端会报告冲突并且不回退任何项目。不会自动重载。',
        'Only this migration’s local copies, old shared links and original sharing settings are restored. If migrated data or configuration changed, the server reports a conflict and restores nothing. Nothing reloads automatically.')),
      h('div', { className: 'dshws-migration-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-migration-action': 'confirm-rollback', disabled: !!busy,
          onClick: confirmRollback,
        }, busy === 'rollback' ? tr('正在回退…', 'Rolling back…') : tr('确认回退', 'Confirm rollback')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  function renderPreview() {
    if (!preview) return null
    var spaces = Array.isArray(preview.spaces) ? preview.spaces : []
    return h('div', { className: 'dshws-migration-card', 'data-migration-preview': 'true' },
      h('div', { className: 'dshws-migration-toolbar' },
        h('div', { className: 'dshws-migration-pills' },
          pill(tr('涉及空间 ' + spaceCount, 'Spaces ' + spaceCount), 'muted', 'count-spaces'),
          pill(tr('旧共享插件 ' + pluginCount, 'Legacy shared plugins ' + pluginCount), 'muted', 'count-plugins'),
          pill(tr('可迁移 ' + eligibleCount, 'Eligible ' + eligibleCount), eligibleCount ? 'accent' : 'muted', 'count-eligible'),
          pill(tr('保持不动 ' + blockedCount, 'Left untouched ' + blockedCount), blockedCount ? 'warn' : 'muted', 'count-blocked')),
        h('div', { className: 'dshws-migration-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'select-all',
            disabled: !!busy || stale || !allKeys.length || allChecked, onClick: function () { setAll(true) },
          }, tr('全选可迁移项', 'Select all eligible')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'clear-selection',
            disabled: !!busy || stale || selectedItems.length === 0, onClick: function () { setAll(false) },
          }, tr('清除选择', 'Clear selection')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'refresh',
            disabled: !!busy, onClick: function () { setFeedback(null); void loadPreview() },
          }, busy === 'preview' ? tr('正在读取…', 'Loading…') : tr('刷新清单', 'Refresh list')))),
      spaces.length === 0
        ? h('div', { className: 'dshws-migration-note', role: 'status', 'data-migration-empty': 'true' },
          tr('没有发现旧版明确共享 plugin-data 的普通空间。', 'No ordinary spaces with legacy explicitly shared plugin-data were found.'))
        : h('div', { className: 'dshws-migration-spaces' }, spaces.map(function (space) {
          var items = Array.isArray(space.items) ? space.items : []
          return h('article', { key: space.id, className: 'dshws-migration-space', 'data-migration-space': space.id, 'data-migration-status': space.status || '' },
            h('div', { className: 'dshws-migration-space-head' },
              h('strong', null, space.name || space.id),
              space.name && space.name !== space.id ? h('code', null, space.id) : null,
              pill(spaceStatusLabel(space.status), spaceTone(space.status), 'space-status')),
            h('div', { className: 'dshws-migration-items' }, items.map(function (item) {
              var key = selectionKey(space.id, item.plugin)
              var checked = item.eligible === true && selected[key] === true
              var details = item.eligible === true
                ? tr('可迁移数据文件 ' + (typeof item.dataFiles === 'number' ? item.dataFiles : 0) + ' 个；' +
                    (item.config === 'copy' ? '可迁移 Cordis 配置将安全复制（不含凭据/地址/身份等受保护字段）。' : '没有额外 Cordis 配置差异。'),
                    (typeof item.dataFiles === 'number' ? item.dataFiles : 0) + ' portable data file(s); ' +
                    (item.config === 'copy' ? 'portable Cordis configuration will be copied with protected fields kept out.' : 'no extra Cordis configuration difference.'))
                : reasonLabel(item.reason)
              return h('div', {
                key: item.plugin, className: 'dshws-migration-item', 'data-migration-item': key, 'data-migration-eligible': item.eligible === true ? 'true' : 'false',
              },
                item.eligible === true ? h('input', {
                  type: 'checkbox', 'data-migration-select': key, checked: checked, disabled: !!busy || stale,
                  'aria-label': tr('选择迁移插件 ', 'Select plugin ') + item.plugin,
                  onChange: function (e) { toggleItem(space.id, item.plugin, e && e.target ? e.target.checked : false) },
                }) : null,
                h('div', { className: 'dshws-migration-item-body' },
                  h('div', { className: 'dshws-migration-item-line' },
                    h('strong', null, item.plugin),
                    pill(item.eligible === true ? tr('可迁移', 'Eligible') : tr('保持不动', 'Left untouched'),
                      item.eligible === true ? (checked ? 'ok' : 'accent') : 'warn', item.eligible === true ? 'item-status' : 'item-blocked')),
                  h('div', { className: 'dshws-migration-detail', 'data-migration-detail': item.reason || 'eligible' }, details)))
            }))
          )
        })),
      renderConfirmApply(),
      h('div', { className: 'dshws-migration-toolbar' },
        h('span', { className: 'dshws-migration-muted', 'data-migration-role': 'selection-count' },
          selectedItems.length
            ? tr('已选择 ' + selectedItems.length + ' 个插件；确认前不会改动任何文件。', selectedItems.length + ' plugin(s) selected; nothing changes before confirmation.')
            : tr('请选择至少一个可迁移插件。', 'Select at least one eligible plugin.')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-migration-action': 'apply',
          disabled: !!busy || !canAskApply || !!(confirm && confirm.kind === 'apply'), onClick: askApply,
        }, tr('预览确认后的批量迁移…', 'Review and migrate selected…'))))
  }

  var rootChildren = [
    h('style', { key: 'migration-style' }, MIGRATION_CSS),
    h('div', { key: 'head', className: 'dshws-next-head dshws-migration-head' },
      h('div', { className: 'dshws-card-body' },
        h('h2', null, tr('旧共享插件迁移', 'Legacy shared-plugin migration')),
        h('p', { className: 'dshws-next-muted' }, tr(
          '识别旧版明确列入 sharedPluginData、且确实指向主端 plugin-data 的普通插件。只复制白名单内的可迁移配置/数据并解除旧联接；无法安全拆分、目录含链接或不明状态的项目保持不动，主端原目录和历史不改。',
          'Finds legacy ordinary plugins explicitly listed in sharedPluginData whose links really point at main plugin-data. Only allowlisted portable configuration/data is copied before detaching those links. Unsplittable items, linked trees and unknown state stay untouched; main data and history are never modified.')))),
    h('div', { key: 'separation', className: 'dshws-migration-note', 'data-migration-separation': 'true' },
      h('strong', null, tr('实际能力边界：数据与配置分离，非同进程隔离', 'Actual boundary: data/configuration separation, not same-process isolation')),
      h('span', null, tr('这不创建同进程按空间隔离的插件运行时，也不是独立进程；不会自动重载或重启任何实例。', 'This creates no same-process per-space plugin runtime and no separate process. It never reloads or restarts an instance.'))),
  ]

  if (feedback) {
    rootChildren.push(h('div', {
      key: 'feedback', className: 'dshws-migration-feedback', role: feedback.kind === 'error' ? 'alert' : 'status',
      'data-migration-feedback': feedback.kind || 'status',
    }, h('div', null, feedback.text),
      feedback.kind === 'ok' && feedback.migrationId ? h('div', { className: 'dshws-migration-actions', style: { marginTop: 7 } },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'undo-last', disabled: !!busy,
          onClick: function () { askRollback(feedback.migrationId) },
        }, tr('回退这次迁移…', 'Roll back this migration…'))) : null))
  }

  if (previewError) {
    rootChildren.push(h('div', { key: 'preview-error', className: 'dshws-next-error', role: 'alert', 'data-migration-error': 'preview' },
      h('div', { className: 'dshws-migration-toolbar' },
        h('span', null, previewError),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'retry-preview', disabled: !!busy,
          onClick: function () { void loadPreview() },
        }, tr('重试', 'Retry')))))
  }

  if (!preview && !previewError && !stale) {
    rootChildren.push(h('div', { key: 'loading', className: 'dshws-migration-card', role: 'status', 'data-migration-loading': 'true' },
      busy === 'preview' || busy === '' ? tr('正在读取旧共享插件的迁移条件…', 'Checking legacy shared plugins…') : ''))
  }
  if (stale && !preview) {
    rootChildren.push(h('div', { key: 'stale', className: 'dshws-migration-card', 'data-migration-stale': 'true' },
      h('span', { className: 'dshws-migration-muted' }, tr('当前迁移清单已过期，请刷新后再操作。', 'This migration list is stale; refresh before making another change.')),
      h('button', {
        type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'refresh', disabled: !!busy,
        onClick: function () { setFeedback(null); void loadPreview() },
      }, busy === 'preview' ? tr('正在读取…', 'Loading…') : tr('刷新清单', 'Refresh list'))))
  }
  if (preview) rootChildren.push(h('div', { key: 'preview', className: 'dshws-migration-preview' }, renderPreview()))

  rootChildren.push(h('section', {
    key: 'rollback', className: 'dshws-migration-card', 'data-migration-rollback-section': 'true',
    'aria-label': tr('回退旧共享插件迁移', 'Roll back legacy shared-plugin migration'),
  },
    h('h3', null, tr('回退已应用的迁移', 'Roll back an applied migration')),
    h('p', { className: 'dshws-migration-muted' }, tr(
      '只回退本模块创建的副本和配置备份。回退前会核对迁移后的目录、共享列表、空间记录和配置；有任何改动就整体停止并返回冲突，不会覆盖用户后来的修改。回退同样不会自动重载。',
      'Only copies and configuration backups created by this module are rolled back. Before restoring anything, it verifies migrated directories, share lists, space records and configuration. Any later change stops the whole rollback with a conflict instead of overwriting it. Rollback never reloads automatically.')),
    h('div', { className: 'dshws-migration-rollback-row' },
      h('label', null,
        h('span', null, tr('迁移编号', 'Migration ID')),
        h('input', {
          type: 'text', className: 'dshws-input', 'data-migration-rollback-id': true, value: rollbackId, disabled: !!busy,
          placeholder: 'mig-…', autoComplete: 'off', spellCheck: false,
          onChange: function (e) {
            setRollbackId(e && e.target ? e.target.value : '')
            if (confirm && confirm.kind === 'rollback') setConfirm(null)
          },
        })),
      h('button', {
        type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'rollback',
        disabled: !!busy || !String(rollbackId || '').trim() || !requestRef.current,
        onClick: function () { askRollback() },
      }, tr('回退…', 'Roll back…'))),
    renderConfirmRollback()))

  return h('section', {
    className: 'dshws-next dshws-next-stack dshws-migration-root',
    'data-migration-root': 'true', 'data-migration-reload': 'manual',
    'aria-label': tr('旧共享插件迁移', 'Legacy shared-plugin migration'),
    'aria-busy': busy ? true : undefined,
  }, rootChildren)
}
