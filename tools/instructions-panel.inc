/* Instructions editor and observed-only read view (embedded classic-script fragment).
 *
 * Contract: lead inlines this file inside lib/client.js factory, where React,
 * h (= React.createElement) and roleText(zh, en) already exist. Nothing is
 * imported or exported and no globals are created.
 *
 * Component: InstructionsPanel({ request, readOnly, sessions?, sessionId?, observed? })
 *   request(route, body?) -> Promise<{ ok, ... }>; GET calls pass only the route.
 *   GET  /instance-instructions          -> { ok, targets, ... }
 *   GET  /instance-instructions?id=user  -> { ok, content, revision, requiresAck, affected, ... }
 *   POST /instance-instructions          -> { id, baseRevision, content, acknowledgeImpact? }
 *   GET  /instance-policy                -> { ok, sessions?: [{ id, title }], ... }
 *   GET  /context/preview?sessionId=...  -> { ok, blocks, readOnly?, observedOnly?, ... }
 *
 * readOnly=true never calls /instance-instructions: it renders only blocks the
 * server actually observed as effective, with no next-turn prediction or token
 * estimation. Editable mode guards against lost updates with CONFLICT re-read,
 * and asks for explicit impact confirmation before writing a shared project original.
 */
function InstructionsPanel(props) {
  'use strict'

  props = props || {}
  var tr = roleText
  var readOnly = props.readOnly === true
  var requestRef = React.useRef(props.request)
  requestRef.current = props.request
  var aliveRef = React.useRef(true)
  var editSeq = React.useRef(0)
  var obsSeq = React.useRef(0)

  var targetsState = React.useState([])
  var targets = targetsState[0], setTargets = targetsState[1]
  var selectedState = React.useState('')
  var selectedId = selectedState[0], setSelectedId = selectedState[1]
  var listLoadingState = React.useState(false)
  var listLoading = listLoadingState[0], setListLoading = listLoadingState[1]
  var listErrorState = React.useState('')
  var listError = listErrorState[0], setListError = listErrorState[1]

  var docState = React.useState(null)
  var doc = docState[0], setDoc = docState[1]
  var draftState = React.useState('')
  var draft = draftState[0], setDraft = draftState[1]
  var docLoadingState = React.useState(false)
  var docLoading = docLoadingState[0], setDocLoading = docLoadingState[1]
  var docErrorState = React.useState('')
  var docError = docErrorState[0], setDocError = docErrorState[1]
  var savingState = React.useState(false)
  var saving = savingState[0], setSaving = savingState[1]
  var conflictState = React.useState(null)
  var conflict = conflictState[0], setConflict = conflictState[1]
  var ackState = React.useState(null)
  var ack = ackState[0], setAck = ackState[1]
  var feedbackState = React.useState(null)
  var feedback = feedbackState[0], setFeedback = feedbackState[1]

  var obsSessionsState = React.useState([])
  var obsSessions = obsSessionsState[0], setObsSessions = obsSessionsState[1]
  var obsSessionState = React.useState(props.sessionId ? String(props.sessionId) : '')
  var obsSessionId = obsSessionState[0], setObsSessionId = obsSessionState[1]
  var obsBlocksState = React.useState([])
  var obsBlocks = obsBlocksState[0], setObsBlocks = obsBlocksState[1]
  var obsLoadingState = React.useState(readOnly)
  var obsLoading = obsLoadingState[0], setObsLoading = obsLoadingState[1]
  var obsLoadedState = React.useState(false)
  var obsLoaded = obsLoadedState[0], setObsLoaded = obsLoadedState[1]
  var obsErrorState = React.useState('')
  var obsError = obsErrorState[0], setObsError = obsErrorState[1]

  var INS_CSS = [
    '.dshws-ins-root{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-content:start}',
    '.dshws-ins-root .dshws-ins-head{gap:12px;align-items:flex-start}',
    '.dshws-ins-root .dshws-ins-head h2{font-size:22px}',
    '.dshws-ins-root .dshws-ins-context{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '.dshws-ins-root h3{font-size:13.5px;font-weight:600;margin:0;color:var(--hall-text,#f3f4f6);overflow-wrap:anywhere}',
    '.dshws-ins-root code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);overflow-wrap:anywhere}',
    '.dshws-ins-root .dshws-ins-toolbar{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px}',
    '.dshws-ins-root .dshws-ins-field{display:grid;gap:4px;flex:1 1 220px;min-width:0;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-field .dshws-select,.dshws-ins-root .dshws-ins-field .dshws-textarea{width:100%;box-sizing:border-box}',
    '.dshws-ins-root .dshws-ins-card{display:grid;gap:10px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-ins-root .dshws-ins-tabs{display:flex;flex-wrap:wrap;gap:6px}',
    '.dshws-ins-root .dshws-ins-target[aria-pressed="true"]{background:var(--hall-selection,rgba(59,130,246,.12));border-color:var(--hall-ring,#3b82f6)}',
    '.dshws-ins-root .dshws-ins-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af);min-width:0}',
    '.dshws-ins-root .dshws-ins-muted{font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '.dshws-ins-root .dshws-ins-editor{min-height:260px;resize:vertical;font:12.5px/1.6 var(--hall-mono,Consolas,monospace);tab-size:2;white-space:pre}',
    '.dshws-ins-root .dshws-ins-pill{display:inline-flex;align-items:center;max-width:100%;padding:1px 8px;border-radius:999px;border:1px solid var(--hall-line,rgba(148,163,184,.22));font-size:11.5px;font-weight:500;line-height:1.55;white-space:normal;overflow-wrap:anywhere}',
    '.dshws-ins-root .dshws-ins-pill[data-tone="accent"]{color:var(--hall-text,#f3f4f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.dshws-ins-root .dshws-ins-pill[data-tone="warn"]{color:var(--hall-text,#f3f4f6);background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.dshws-ins-root .dshws-ins-pill[data-tone="muted"]{color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-conflict{display:grid;gap:6px;padding:10px 12px;border-radius:8px;background:var(--hall-error,rgba(220,38,38,.10));border:1px solid rgba(220,38,38,.28);font-size:12.5px;line-height:1.55;color:var(--hall-text,#f3f4f6)}',
    '.dshws-ins-root .dshws-ins-conflict strong{font-size:13px}',
    '.dshws-ins-root .dshws-ins-conflict p,.dshws-ins-root .dshws-ins-confirm p{margin:0}',
    '.dshws-ins-root .dshws-ins-confirm{display:grid;gap:8px;padding:10px 12px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));border:1px solid rgba(217,119,6,.28);font-size:12.5px;line-height:1.55;color:var(--hall-text,#f3f4f6)}',
    '.dshws-ins-root .dshws-ins-confirm strong{font-size:13px}',
    '.dshws-ins-root .dshws-ins-affected{margin:0;padding-inline-start:20px;display:grid;gap:3px;font-size:12px}',
    '.dshws-ins-root .dshws-ins-affected code{color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-feedback{font-size:12.5px;line-height:1.55;overflow-wrap:anywhere}',
    '.dshws-ins-root .dshws-ins-hint{margin:0;font-size:12px;line-height:1.6;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-empty{padding:18px;border:1px dashed var(--hall-line,rgba(148,163,184,.24));border-radius:10px;font-size:12.5px;line-height:1.6;color:var(--hall-muted,#9ca3af);text-align:center}',
    '.dshws-ins-root .dshws-ins-empty p{margin:4px 0 0}',
    '.dshws-ins-root .dshws-ins-summary{font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-observed-list{display:grid;gap:10px}',
    '.dshws-ins-root .dshws-ins-block{display:grid;gap:7px;padding:12px 14px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-ins-root .dshws-ins-block-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}',
    '.dshws-ins-root .dshws-ins-block-head h3{flex:1 1 220px;min-width:0}',
    '.dshws-ins-root .dshws-ins-text{margin:0;padding:10px 12px;border-radius:8px;background:var(--hall-control,#1c202c);white-space:pre-wrap;overflow-wrap:anywhere;font:12.5px/1.6 var(--hall-mono,Consolas,monospace);color:var(--hall-text,#f3f4f6);max-height:320px;overflow:auto}',
    '.dshws-ins-root .dshws-ins-alert{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;line-height:1.55}',
    '@media (max-width:620px){.dshws-ins-root .dshws-ins-card,.dshws-ins-root .dshws-ins-block{padding:12px}.dshws-ins-root .dshws-ins-actions .dshws-btn{flex:1 1 auto}}',
    '@media (prefers-reduced-motion:reduce){.dshws-ins-root *{transition:none!important}}',
  ].join('\n')

  React.useEffect(function () {
    aliveRef.current = true
    return function () {
      aliveRef.current = false
      editSeq.current++
      obsSeq.current++
    }
  }, [])

  React.useEffect(function () {
    editSeq.current++
    obsSeq.current++
    setConflict(null)
    setAck(null)
    setFeedback(null)
    if (readOnly) {
      setTargets([])
      setSelectedId('')
      setDoc(null)
      setDraft('')
      setListLoading(false)
      setDocLoading(false)
      setListError('')
      setDocError('')
      setSaving(false)
      void bootstrapObserved()
    } else {
      setObsSessions([])
      setObsSessionId('')
      setObsBlocks([])
      setObsLoading(false)
      setObsLoaded(false)
      setObsError('')
      void bootstrapEditable()
    }
  }, [readOnly])

  function errorText(e, fallback) {
    if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
    if (typeof e === 'string' && e) return e
    return fallback
  }

  function normalizeResponse(res) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) return res
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data) &&
      res.targets === undefined && res.content === undefined && res.revision === undefined && res.blocks === undefined) {
      var out = Object.assign({}, res.data)
      if (out.ok === undefined && typeof res.ok === 'boolean') out.ok = res.ok
      if (res.error && out.error === undefined) out.error = res.error
      return out
    }
    return res
  }

  function normalizeTargets(raw) {
    var list = []
    if (!Array.isArray(raw)) return list
    for (var i = 0; i < raw.length; i++) {
      var t = raw[i]
      if (!t || typeof t !== 'object' || typeof t.id !== 'string' || !t.id) continue
      list.push(Object.assign({}, t))
    }
    return list
  }

  function dirNameOf(p) {
    if (typeof p !== 'string' || !p) return ''
    var clean = p.replace(/[\\/]+$/, '')
    var parts = clean.split(/[\\/]/)
    return parts.length > 1 ? parts[parts.length - 2] : ''
  }

  function targetTitle(t) {
    if (!t) return ''
    if (t.id === 'user' || t.kind === 'user' || t.scope === 'self-user') return tr('本实例用户指令', 'This instance’s user instructions')
    if (t.kind === 'project' || t.scope === 'project-original') {
      var name = dirNameOf(t.path)
      var kind = t.role === 'extra' ? tr('附加目录项目指令', 'Additional directory original') : tr('主目录项目指令', 'Primary directory original')
      return kind + (name ? ' · ' + name : '')
    }
    return t.label || t.name || t.id
  }

  function affectedOf(docObj) {
    var raw = docObj && Array.isArray(docObj.affected) ? docObj.affected : (docObj && docObj.impact && Array.isArray(docObj.impact.affected) ? docObj.impact.affected : [])
    var out = []
    for (var i = 0; i < raw.length; i++) {
      var r = raw[i]
      if (!r || typeof r !== 'object' || r.id === undefined || r.id === null) continue
      out.push({ id: String(r.id), name: typeof r.name === 'string' && r.name ? r.name : String(r.id), self: r.self === true })
    }
    return out
  }

  function requiresAck(docObj) {
    if (!docObj) return false
    if (docObj.requiresAck === true) return true
    return (docObj.kind === 'project' || docObj.scope === 'project-original') && docObj.requiresAck !== false
  }

  function impactNotice(info) {
    var zh = info && typeof info.notice === 'string' ? info.notice : ''
    var en = info && typeof info.noticeEn === 'string' ? info.noticeEn : ''
    if (zh || en) return tr(zh || en, en || zh)
    return tr('项目原件可能被多个实例共用，保存后这些实例都会读到新内容。', 'This project original may be shared by several instances; saving makes the new content visible to them.')
  }

  function shortRevision(rev) {
    if (typeof rev !== 'string' || !rev) return tr('未知', 'Unknown')
    if (rev === 'missing') return tr('尚未创建', 'Not created')
    return rev.length > 25 ? rev.slice(0, 22) + '…' : rev
  }

  async function loadDoc(id, token, options) {
    options = options || {}
    if (token === undefined || token === null) token = editSeq.current
    setDocLoading(true)
    setDocError('')
    setConflict(null)
    setAck(null)
    if (!options.keepFeedback) setFeedback(null)
    var req = requestRef.current
    if (typeof req !== 'function') {
      if (aliveRef.current && token === editSeq.current) {
        setDoc(null)
        setDraft('')
        setDocLoading(false)
        setDocError(tr('缺少请求函数，无法读取指令原件。', 'Request function is unavailable; the instruction original cannot be loaded.'))
      }
      return false
    }
    try {
      var res = normalizeResponse(await req('/instance-instructions?id=' + encodeURIComponent(id)))
      if (!aliveRef.current || token !== editSeq.current) return false
      if (!res || res.ok === false) {
        setDoc(null)
        setDraft('')
        setDocError((res && typeof res.error === 'string' && res.error) || tr('读取指令原件失败，请重试。', 'Could not load the instruction original. Try again.'))
        setDocLoading(false)
        return false
      }
      var nextDoc = Object.assign({}, res)
      if (nextDoc.id === undefined) nextDoc.id = id
      if (typeof nextDoc.content !== 'string') nextDoc.content = ''
      setDoc(nextDoc)
      setDraft(nextDoc.content)
      setDocLoading(false)
      return true
    } catch (e) {
      if (aliveRef.current && token === editSeq.current) {
        setDoc(null)
        setDraft('')
        setDocLoading(false)
        setDocError(errorText(e, tr('读取指令原件失败，请重试。', 'Could not load the instruction original. Try again.')))
      }
      return false
    }
  }

  async function bootstrapEditable() {
    var token = ++editSeq.current
    setListError('')
    setListLoading(true)
    var req = requestRef.current
    if (typeof req !== 'function') {
      if (aliveRef.current && token === editSeq.current) {
        setListLoading(false)
        setListError(tr('缺少请求函数，无法读取指令原件。', 'Request function is unavailable; the instruction originals cannot be loaded.'))
      }
      return
    }
    try {
      var res = normalizeResponse(await req('/instance-instructions'))
      if (!aliveRef.current || token !== editSeq.current) return
      if (!res || res.ok === false || !Array.isArray(res.targets)) {
        setListLoading(false)
        setListError((res && typeof res.error === 'string' && res.error) || tr('读取指令原件列表失败，请重试。', 'Could not load the instruction originals. Try again.'))
        return
      }
      var list = normalizeTargets(res.targets)
      setTargets(list)
      setListLoading(false)
      if (!list.length) {
        setSelectedId('')
        setDoc(null)
        setDraft('')
        return
      }
      var initial = list.some(function (t) { return t.id === 'user' }) ? 'user' : list[0].id
      setSelectedId(initial)
      await loadDoc(initial, token)
    } catch (e) {
      if (aliveRef.current && token === editSeq.current) {
        setListLoading(false)
        setListError(errorText(e, tr('读取指令原件列表失败，请重试。', 'Could not load the instruction originals. Try again.')))
      }
    }
  }

  function selectTarget(id) {
    if (saving || !id || (id === selectedId && doc && !docError)) return
    var token = ++editSeq.current
    setSelectedId(id)
    setFeedback(null)
    setConflict(null)
    setAck(null)
    void loadDoc(id, token)
  }

  async function reloadDoc(message) {
    if (saving || !selectedId) return
    var token = ++editSeq.current
    var ok = await loadDoc(selectedId, token, { keepFeedback: true })
    if (ok && aliveRef.current && token === editSeq.current) {
      setFeedback({
        kind: 'notice',
        text: message || tr('已重新读取最新原件，草稿已替换为磁盘内容。', 'Reloaded the latest original; the draft now contains the file on disk.'),
      })
    }
  }

  async function save(acknowledged) {
    if (saving || !doc || docLoading || conflict) return
    if (typeof draft !== 'string') return
    var currentContent = typeof doc.content === 'string' ? doc.content : ''
    if (draft === currentContent) return
    if (requiresAck(doc) && acknowledged !== true) {
      setAck({
        affected: affectedOf(doc),
        notice: typeof doc.notice === 'string' ? doc.notice : '',
        noticeEn: typeof doc.noticeEn === 'string' ? doc.noticeEn : '',
      })
      return
    }
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('缺少请求函数，无法保存原件。', 'Request function is unavailable; the original cannot be saved.') })
      return
    }
    var token = editSeq.current
    var id = doc.id
    var content = draft
    var baseRevision = doc.revision
    setSaving(true)
    setFeedback(null)
    try {
      var payload = { id: id, content: content, baseRevision: baseRevision }
      if (acknowledged === true) payload.acknowledgeImpact = true
      var res = normalizeResponse(await req('/instance-instructions', payload))
      if (!aliveRef.current || token !== editSeq.current) return
      if (res && res.ok === true) {
        var nextRev = typeof res.revision === 'string' && res.revision ? res.revision : baseRevision
        var nextAffected = Array.isArray(res.affected) ? res.affected : undefined
        setDoc(function (prev) {
          if (!prev || prev.id !== id) return prev
          return Object.assign({}, prev, {
            content: content,
            revision: nextRev,
            exists: res.exists !== undefined ? res.exists : true,
            changed: res.changed,
            modifiedAt: res.modifiedAt || prev.modifiedAt,
            size: res.size !== undefined ? res.size : prev.size,
            affected: nextAffected || prev.affected,
            affectedIds: Array.isArray(res.affectedIds) ? res.affectedIds : prev.affectedIds,
            notice: typeof res.notice === 'string' && res.notice ? res.notice : prev.notice,
            noticeEn: typeof res.noticeEn === 'string' && res.noticeEn ? res.noticeEn : prev.noticeEn,
            requiresAck: res.requiresAck !== undefined ? res.requiresAck === true : prev.requiresAck,
          })
        })
        setDraft(content)
        setAck(null)
        setConflict(null)
        setTargets(function (list) {
          return list.map(function (t) {
            if (t.id !== id) return t
            return Object.assign({}, t, {
              exists: res.exists !== undefined ? res.exists : true,
              revision: nextRev,
              modifiedAt: res.modifiedAt || t.modifiedAt,
              status: 'ok',
            })
          })
        })
        setFeedback({
          kind: 'ok',
          text: res.changed === false
            ? tr('内容与原件一致，无需保存。', 'The content already matches the original; nothing was saved.')
            : tr('已保存原件。', 'Saved the original.'),
        })
      } else if (res && (res.code === 'CONFLICT' || res.conflict === true)) {
        setConflict({
          message: (typeof res.error === 'string' && res.error) || tr('原件已在别处被修改，已拒绝覆盖。请重新读取后再保存。', 'The original changed elsewhere; the overwrite was refused. Reload and review before saving.'),
          current: res.current || null,
        })
        setAck(null)
      } else if (res && res.code === 'IMPACT_ACK_REQUIRED') {
        var nextAck = {
          affected: Array.isArray(res.affected) ? res.affected : affectedOf(doc),
          notice: typeof res.notice === 'string' ? res.notice : (typeof doc.notice === 'string' ? doc.notice : ''),
          noticeEn: typeof res.noticeEn === 'string' ? res.noticeEn : (typeof doc.noticeEn === 'string' ? doc.noticeEn : ''),
        }
        setDoc(function (prev) {
          if (!prev || prev.id !== id) return prev
          return Object.assign({}, prev, {
            requiresAck: true,
            affected: nextAck.affected,
            notice: nextAck.notice,
            noticeEn: nextAck.noticeEn,
          })
        })
        setAck(nextAck)
      } else {
        setFeedback({
          kind: 'error',
          text: (res && typeof res.error === 'string' && res.error) || tr('保存失败，草稿仍保留。', 'Save failed; your draft is still here.'),
        })
      }
    } catch (e) {
      if (aliveRef.current && token === editSeq.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('保存请求失败，草稿仍保留。', 'The save request failed; your draft is still here.')) })
      }
    } finally {
      if (aliveRef.current) setSaving(false)
    }
  }

  function normalizeSessions(raw) {
    var out = []
    if (!Array.isArray(raw)) return out
    for (var i = 0; i < raw.length; i++) {
      var s = raw[i]
      if (typeof s === 'string' && s) out.push({ id: s, title: s })
      else if (s && typeof s === 'object' && typeof s.id === 'string' && s.id) out.push({ id: s.id, title: typeof s.title === 'string' && s.title ? s.title : s.id })
    }
    return out
  }

  function mergeSessions(current, extra) {
    var out = []
    var index = {}
    for (var i = 0; i < current.length; i++) {
      if (!current[i] || !current[i].id || index[current[i].id] !== undefined) continue
      index[current[i].id] = out.length
      out.push({ id: current[i].id, title: current[i].title || current[i].id })
    }
    for (var j = 0; j < extra.length; j++) {
      var s = extra[j]
      if (!s || !s.id) continue
      var at = index[s.id]
      if (at === undefined) {
        index[s.id] = out.length
        out.push({ id: s.id, title: s.title || s.id })
      } else if (out[at].title === out[at].id && s.title && s.title !== s.id) {
        out[at].title = s.title
      }
    }
    return out
  }

  function filterObservedBlocks(blocks) {
    var out = []
    if (!Array.isArray(blocks)) return out
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i]
      if (!b || typeof b !== 'object' || b.enabled === false) continue
      var observed = b.observed === true || b.layer === 'observed' || (b.readOnly === true && b.editableKind === 'observed')
      if (observed) out.push(b)
    }
    return out
  }

  function blockText(b) {
    if (!b || typeof b !== 'object') return ''
    if (typeof b.effectiveText === 'string') return b.effectiveText
    if (typeof b.originalText === 'string') return b.originalText
    return ''
  }

  function providedObserved() {
    var source = props.observed !== undefined ? props.observed : (props.preview !== undefined ? props.preview : props.contextPreview)
    if (Array.isArray(source)) return source
    if (source && typeof source === 'object' && Array.isArray(source.blocks)) return source.blocks
    return null
  }

  async function loadObservedFor(sid, token) {
    setObsLoading(true)
    setObsError('')
    var req = requestRef.current
    if (typeof req !== 'function') {
      var fallback = providedObserved()
      if (fallback) {
        setObsBlocks(filterObservedBlocks(fallback))
        setObsLoaded(true)
        setObsLoading(false)
        setObsError('')
      } else {
        setObsBlocks([])
        setObsLoaded(false)
        setObsLoading(false)
        setObsError(tr('缺少请求函数，无法读取已观测内容。', 'Request function is unavailable; observed content cannot be loaded.'))
      }
      return
    }
    try {
      var route = '/context/preview' + (sid ? '?sessionId=' + encodeURIComponent(sid) : '')
      var res = normalizeResponse(await req(route))
      if (!aliveRef.current || token !== obsSeq.current) return
      if (!res || res.ok === false || !Array.isArray(res.blocks)) {
        setObsBlocks([])
        setObsLoaded(false)
        setObsLoading(false)
        setObsError((res && typeof res.error === 'string' && res.error) || tr('读取已观测内容失败，请重试。', 'Could not load observed content. Try again.'))
        return
      }
      if (Array.isArray(res.knownSessions) && res.knownSessions.length) {
        var known = normalizeSessions(res.knownSessions)
        if (known.length) setObsSessions(function (prev) { return mergeSessions(prev, known) })
      }
      setObsBlocks(filterObservedBlocks(res.blocks))
      setObsLoaded(true)
      setObsLoading(false)
      setObsError('')
    } catch (e) {
      if (!aliveRef.current || token !== obsSeq.current) return
      setObsBlocks([])
      setObsLoaded(false)
      setObsLoading(false)
      setObsError(errorText(e, tr('读取已观测内容失败，请重试。', 'Could not load observed content. Try again.')))
    }
  }

  async function bootstrapObserved() {
    var token = ++obsSeq.current
    setObsLoading(true)
    setObsError('')
    setObsLoaded(false)
    setObsBlocks([])
    var req = requestRef.current
    var sessionsList = normalizeSessions(props.sessions)
    if (!Array.isArray(props.sessions) && typeof req === 'function') {
      try {
        var policyRes = normalizeResponse(await req('/instance-policy'))
        if (!aliveRef.current || token !== obsSeq.current) return
        if (policyRes && policyRes.ok !== false && Array.isArray(policyRes.sessions)) sessionsList = normalizeSessions(policyRes.sessions)
      } catch (e) { /* Observed preview can still load without the session list. */ }
    }
    if (!aliveRef.current || token !== obsSeq.current) return
    setObsSessions(sessionsList)
    var preferred = props.sessionId ? String(props.sessionId) : ''
    var hasPreferred = preferred && sessionsList.some(function (s) { return s.id === preferred })
    var chosen = hasPreferred ? preferred : (sessionsList.length ? sessionsList[0].id : '')
    setObsSessionId(chosen)
    await loadObservedFor(chosen, token)
  }

  function changeObservedSession(next) {
    if (obsLoading || next === undefined || next === null) return
    var token = ++obsSeq.current
    setObsSessionId(next)
    void loadObservedFor(next, token)
  }

  function refreshObserved() {
    if (obsLoading) return
    var token = ++obsSeq.current
    void loadObservedFor(obsSessionId, token)
  }

  var isDirty = !!doc && draft !== (typeof doc.content === 'string' ? doc.content : '')
  var ackNeeded = requiresAck(doc)
  var canSave = !!doc && !docLoading && !saving && isDirty && !conflict && !ack
  var reloadLabel = conflict
    ? tr('重新读取最新原件', 'Reload latest original')
    : (isDirty ? tr('放弃草稿并重读', 'Discard draft & reload') : tr('重新读取', 'Reload'))

  function onReloadClick() {
    var msg
    if (conflict) msg = tr('已重新读取最新原件，草稿已替换为磁盘内容。请确认后再编辑保存。', 'Reloaded the latest original; the draft now contains the file on disk. Review and edit before saving.')
    else if (isDirty) msg = tr('已重新读取原件，未保存的草稿已丢弃。', 'Reloaded the original; the unsaved draft was discarded.')
    else msg = tr('已重新读取原件。', 'Reloaded the original.')
    void reloadDoc(msg)
  }

  if (readOnly) {
    var observedChars = 0
    for (var oc = 0; oc < obsBlocks.length; oc++) observedChars += blockText(obsBlocks[oc]).length
    return h('section', {
      className: 'dshws-next dshws-next-stack dshws-ins-root',
      'data-ins-root': true,
      'data-ins-mode': 'readonly',
      'aria-busy': obsLoading ? true : undefined,
      'aria-label': tr('指令与原件（只读）', 'Instructions & originals (read-only)'),
    },
      h('style', { key: 'ins-style' }, INS_CSS),
      h('div', { className: 'dshws-next-head dshws-ins-head' },
        h('div', { className: 'dshws-card-body' },
          h('h2', null, tr('指令与原件', 'Instructions & originals')),
          h('p', { className: 'dshws-next-muted' }, tr('上下文增强已关闭。这里只展示已实际观测到的生效内容，不读取当前文件、不预测下一轮，也不额外注入。', 'Context enhancement is off. Only content actually observed as effective is shown; current files are not read, the next turn is not predicted, and nothing extra is injected.')),
          h('div', { className: 'dshws-ins-context' },
            h('span', { className: 'dshws-badge', 'data-ins-role': 'readonly' }, tr('只读 · 仅已观测', 'Read-only · Observed only')),
            h('span', { className: 'dshws-badge' }, tr('不读取原件文件', 'Originals are not read')))))
      ,
      h('div', { className: 'dshws-ins-toolbar' },
        obsSessions.length > 0 ? h('label', { className: 'dshws-ins-field' },
          h('span', null, tr('选择对话', 'Conversation')),
          h('select', {
            className: 'dshws-select',
            'data-ins-session': true,
            value: obsSessionId,
            disabled: obsLoading,
            'aria-label': tr('选择对话以查看已观测内容', 'Choose a conversation to view observed content'),
            onChange: function (e) { changeObservedSession(e.target.value) },
          },
            obsSessionId === '' ? h('option', { key: '__recent-observed__', value: '' }, tr('最近观测到的内容', 'Recently observed content')) : null,
            obsSessions.map(function (s) {
              return h('option', { key: s.id, value: s.id }, s.title === s.id ? s.id : s.title + ' (' + s.id + ')')
            }))) : null,
        h('button', {
          type: 'button',
          className: 'dshws-btn dshws-btn-sm',
          'data-ins-action': 'refresh-observed',
          disabled: obsLoading,
          onClick: refreshObserved,
        }, obsLoading ? tr('刷新中…', 'Refreshing…') : tr('刷新观测', 'Refresh observed')))
      ,
      obsError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-ins-alert', 'data-ins-error': true },
        h('span', null, obsError),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'retry-observed', disabled: obsLoading, onClick: refreshObserved,
        }, tr('重试', 'Retry'))) : null
      ,
      obsLoading && !obsLoaded ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-ins-loading': true }, tr('正在读取已观测内容…', 'Loading observed content…')) : null
      ,
      !obsLoading && obsLoaded && obsBlocks.length === 0 ? h('div', { className: 'dshws-ins-empty', role: 'status', 'data-ins-empty': true },
        h('strong', null, tr('尚未观测到已生效内容', 'No effective content has been observed yet')),
        h('p', null, tr('开始对话后，实际进入模型上下文的观测内容会显示在这里；不会读取当前文件或估算下一轮用量。', 'After a conversation runs, content actually observed entering the model context appears here. Current files are not read and next-turn usage is not estimated.'))) : null
      ,
      obsLoaded && obsBlocks.length > 0 ? h('div', { className: 'dshws-ins-observed-list', 'data-ins-observed-list': true },
        h('div', { className: 'dshws-ins-summary', 'data-ins-role': 'observed-summary' }, tr('已观测 ' + obsBlocks.length + ' 块 · 共 ' + observedChars + ' 字符', obsBlocks.length + ' observed block(s) · ' + observedChars + ' characters')),
        obsBlocks.map(function (b, index) {
          var sid = typeof b.sourceId === 'string' && b.sourceId ? b.sourceId : ('observed-' + index)
          var title = typeof b.title === 'string' && b.title ? b.title : sid
          var text = blockText(b)
          return h('article', { key: sid + '|' + index, className: 'dshws-ins-block', 'data-ins-observed': sid },
            h('div', { className: 'dshws-ins-block-head' },
              h('h3', null, title),
              h('span', { className: 'dshws-ins-pill', 'data-tone': 'accent' }, tr('已观测', 'Observed')),
              h('span', { className: 'dshws-ins-pill', 'data-tone': 'muted' }, tr('只读', 'Read-only'))),
            h('div', { className: 'dshws-ins-meta' },
              h('span', null, tr('来源：', 'Source: '), h('code', null, sid)),
              h('span', null, tr('字符数：', 'Characters: ') + text.length)),
            h('pre', { className: 'dshws-ins-text', 'data-ins-observed-text': true }, text || tr('（无文本）', '(No text)')))
        })) : null
      ,
      h('p', { className: 'dshws-ins-hint' }, tr('只读模式不会调用指令原件接口，也不会把已保存但当前未生效的配置当作生效内容。', 'Read-only mode never calls the instruction original endpoints and never presents saved but currently inactive configuration as effective content.'))
    )
  }

  return h('section', {
    className: 'dshws-next dshws-next-stack dshws-ins-root',
    'data-ins-root': true,
    'data-ins-mode': 'edit',
    'aria-busy': listLoading || docLoading || saving ? true : undefined,
    'aria-label': tr('指令与原件', 'Instructions & originals'),
  },
    h('style', { key: 'ins-style' }, INS_CSS),
    h('div', { className: 'dshws-next-head dshws-ins-head' },
      h('div', { className: 'dshws-card-body' },
        h('h2', null, tr('指令与原件', 'Instructions & originals')),
        h('p', { className: 'dshws-next-muted' }, tr('编辑本实例的官方用户指令，或查看并修改已授权目录的项目原件。保存前会核对磁盘版本；项目原件可能被多个实例共用。', 'Edit this instance’s official user instructions or an authorized project original. Saves check the on-disk revision; a project original may be shared by several instances.')),
        h('div', { className: 'dshws-ins-context' },
          h('span', { className: 'dshws-badge', 'data-ins-role': 'editable' }, tr('可编辑原件', 'Editable originals')),
          doc ? h('span', { className: 'dshws-badge' }, (doc.kind === 'project' || doc.scope === 'project-original') ? tr('项目原件', 'Project original') : tr('本实例用户指令', 'This instance’s user instructions')) : null)))
    ,
    feedback ? h('div', {
      role: feedback.kind === 'error' ? 'alert' : 'status',
      className: (feedback.kind === 'error' ? 'dshws-next-error ' : 'dshws-next-notice ') + 'dshws-ins-feedback',
      'data-ins-feedback': feedback.kind,
    }, feedback.text) : null
    ,
    listLoading ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-ins-list-loading': true }, tr('正在读取指令原件列表…', 'Loading instruction originals…')) : null
    ,
    listError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-ins-alert', 'data-ins-list-error': true },
      h('span', null, listError),
      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'retry-list', disabled: listLoading, onClick: function () { void bootstrapEditable() } }, tr('重试', 'Retry'))) : null
    ,
    targets.length > 0 ? h('div', { className: 'dshws-ins-tabs', role: 'group', 'aria-label': tr('选择指令原件', 'Choose an instruction original') },
      targets.map(function (t) {
        var active = t.id === selectedId
        var sharedProject = (t.kind === 'project' || t.scope === 'project-original') && t.requiresAck === true
        return h('button', {
          key: t.id,
          type: 'button',
          className: 'dshws-btn dshws-btn-sm dshws-ins-target',
          'data-ins-target': t.id,
          'aria-pressed': active,
          disabled: saving || docLoading,
          onClick: function () { selectTarget(t.id) },
        }, targetTitle(t) + (t.exists === false ? ' · ' + tr('未创建', 'Not created') : '') + (sharedProject ? ' · ' + tr('共享原件', 'Shared original') : ''))
      })) : null
    ,
    !listLoading && !listError && targets.length === 0 ? h('div', { className: 'dshws-ins-empty', role: 'status', 'data-ins-empty': true },
      h('strong', null, tr('没有可编辑的指令目标', 'No editable instruction targets')),
      h('p', null, tr('本实例未提供用户指令文件或已授权目录。', 'No user instruction file or authorized directory is available for this instance.'))) : null
    ,
    docLoading ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-ins-doc-loading': true }, tr('正在读取原件…', 'Loading the original…')) : null
    ,
    docError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-ins-alert', 'data-ins-doc-error': true },
      h('span', null, docError),
      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'retry-doc', disabled: docLoading || saving || !selectedId, onClick: onReloadClick }, tr('重试', 'Retry'))) : null
    ,
    doc && !docLoading ? h('div', { className: 'dshws-ins-card', 'data-ins-editor-card': true, 'data-ins-revision': typeof doc.revision === 'string' ? doc.revision : '' },
      h('div', { className: 'dshws-ins-meta' },
        h('span', null, tr('原件：', 'Original: '), h('code', { 'data-ins-path': true }, typeof doc.path === 'string' ? doc.path : '')),
        h('span', null, tr('版本：', 'Revision: '), h('code', { title: typeof doc.revision === 'string' ? doc.revision : '' }, shortRevision(doc.revision))),
        doc.exists === false ? h('span', { className: 'dshws-ins-pill', 'data-tone': 'muted' }, tr('尚未创建', 'Not created')) : null,
        ackNeeded ? h('span', { className: 'dshws-ins-pill', 'data-tone': 'warn' }, tr('影响多个实例前需确认', 'Impact confirmation required')) : null,
        doc.modifiedAt ? h('span', null, tr('修改时间：', 'Modified: ') + doc.modifiedAt) : null)
      ,
      conflict ? h('div', { role: 'alert', className: 'dshws-ins-conflict', 'data-ins-conflict': true },
        h('strong', null, tr('原件已被修改，未覆盖', 'Original changed; not overwritten')),
        h('p', null, conflict.message),
        h('p', { className: 'dshws-ins-muted' }, tr('你的草稿仍保留在编辑框中。请使用下方「重新读取最新原件」，确认内容后再保存。', 'Your draft is still in the editor. Use “Reload latest original” below, review the content, then save.'))) : null
      ,
      h('label', { className: 'dshws-ins-field' },
        h('span', null, tr('指令内容', 'Instruction content')),
        h('textarea', {
          className: 'dshws-textarea dshws-ins-editor',
          'data-ins-editor': true,
          value: draft,
          disabled: saving,
          spellCheck: false,
          'aria-label': tr('指令内容', 'Instruction content'),
          'aria-invalid': conflict ? true : undefined,
          onChange: function (e) {
            setDraft(e.target.value)
            setAck(null)
            setFeedback(null)
          },
        }))
      ,
      h('div', { className: 'dshws-ins-meta' },
        h('span', { 'data-ins-role': 'char-count' }, tr(draft.length + ' 字符', draft.length + ' characters')),
        isDirty ? h('span', { className: 'dshws-ins-pill', 'data-tone': 'warn', 'data-ins-role': 'dirty' }, tr('未保存的草稿', 'Unsaved draft')) : h('span', { className: 'dshws-ins-pill', 'data-tone': 'muted', 'data-ins-role': 'clean' }, tr('与原件一致', 'In sync with original')),
        saving ? h('span', { role: 'status' }, tr('正在保存…', 'Saving…')) : null)
      ,
      ack ? h('div', { className: 'dshws-ins-confirm', role: 'region', 'aria-label': tr('确认修改影响', 'Confirm edit impact'), 'data-ins-ack': true },
        h('strong', null, tr('确认修改共享项目原件？', 'Edit this shared project original?')),
        h('p', { 'data-ins-ack-notice': true }, impactNotice(ack)),
        affectedOf(ack).length > 0 ? h('ul', { className: 'dshws-ins-affected' },
          affectedOf(ack).map(function (r) {
            return h('li', { key: r.id, 'data-ins-affected': r.id }, r.name + ' ', h('code', null, '(' + r.id + ')'), r.self ? ' · ' + tr('当前实例', 'this instance') : '')
          })) : null,
        h('p', { className: 'dshws-ins-muted' }, tr('确认后才会写入项目原件；其他使用该目录的实例也会读到新内容。', 'Nothing is written until you confirm. Other instances using this directory will also read the new content.')),
        h('div', { className: 'dshws-ins-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-ins-action': 'confirm-save', disabled: saving,
            onClick: function () { return save(true) },
          }, saving ? tr('保存中…', 'Saving…') : tr('确认影响并保存', 'Confirm impact and save')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'cancel-ack', disabled: saving,
            onClick: function () { setAck(null) },
          }, tr('取消', 'Cancel')))) : null
      ,
      h('div', { className: 'dshws-ins-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-ins-action': 'save', disabled: !canSave,
          onClick: function () { return save(false) },
        }, saving ? tr('保存中…', 'Saving…') : tr('保存原件', 'Save original')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'reload', disabled: saving || docLoading,
          onClick: onReloadClick,
        }, reloadLabel),
        conflict ? h('span', { className: 'dshws-ins-muted' }, tr('冲突未解决前不能保存。', 'Saving is disabled until the conflict is resolved.')) : null)) : null
    ,
    h('p', { className: 'dshws-ins-hint' }, tr('保存用户指令只影响本实例；修改项目原件前会列出受影响的实例并要求确认。原件在其他入口被改动时会拒绝覆盖，不会在未确认时写盘。', 'Saving user instructions affects only this instance. Editing a project original lists every affected instance and asks for confirmation. If the original changed elsewhere, the overwrite is refused and nothing is written without confirmation.'))
  )
}
