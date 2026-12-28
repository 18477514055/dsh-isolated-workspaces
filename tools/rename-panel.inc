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
          h('span', null, tr('受影响实例：', 'Affected instances: ') + (preview.targets.map(function (id) { return targetName(id) }).join(', ') || tr('无', 'None'))),
          h('span', null, tr('工具组变更：', 'Tool groups changed: ') + preview.groups + tr('。保存后请重载受影响实例。', '. Reload affected instances after saving.'))) : null,
        d.error ? h('p', { role: 'alert', className: 'dshws-next-error' }, d.error) : null,
        h('div', { className: 'rc-actions' },
          changed ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', disabled: disabled,
            'data-rc-action': preview ? 'rename-apply' : 'rename-preview',
            onClick: preview ? function () { return renameRequest({ action: 'apply', id: info.id, token: preview.token, confirmed: true }) } : previewChange },
          busy === 'rename-apply' ? tr('正在保存…', 'Saving…') : busy === 'rename-preview' ? tr('正在核对…', 'Checking…') : preview ? tr('确认更新', 'Confirm update') : tr('预览变更', 'Preview changes')) : null,
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: disabled, onClick: function () { renameEpoch.current++; renameSet(null) } }, tr('取消', 'Cancel'))))
    }
