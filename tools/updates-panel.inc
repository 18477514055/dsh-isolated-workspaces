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
