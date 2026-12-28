// Both hall surfaces use the same receipts. Only the standalone shell can open a window.
// Q28/Q31/Q32/Q78: Lightweight model-first lab page supporting dual entrypoints
// (blank/kernel vs replica + external attach), concurrent labs, honest composition,
// author handoff notes, independent cleanup actions, write lock and local CLI grants.
export default function LabPanel({ React, h, lang, request, onBack }) {
  const t = (zh, en) => lang === 'en' ? en : zh
  const [labs, setLabs] = React.useState(null)
  const [selected, select] = React.useState('')
  const [draft, setDraft] = React.useState({
    name: '', kind: 'replica', source: 'clean', space: '', plugins: '',
    purpose: '', externalPath: '', accessMode: 'readonly',
    includeWorkspace: true, sessionBridge: false, profileSettings: [],
  })
  const [review, setReview] = React.useState(null)
  const [comparison, setComparison] = React.useState(null)
  const [logs, setLogs] = React.useState(null)
  const [grants, setGrants] = React.useState(null)
  const [labSettings, setLabSettings] = React.useState(null)
  const [includeArchived, setIncludeArchived] = React.useState(false)
  const [form, setForm] = React.useState({})
  const [output, setOutput] = React.useState(null)
  const [busy, setBusy] = React.useState('')
  const [notice, setNotice] = React.useState('')
  const [error, setError] = React.useState(false)
  const lock = React.useRef(false)

  const lab = labs?.find(item => item.id === selected) || labs?.[0]
  const shell = typeof window === 'undefined' ? null : window.dshHallShell
  const states = new Map([
    ['running', t('运行中', 'Running')],
    ['stopped', t('已停止', 'Stopped')],
    ['starting', t('启动中', 'Starting')],
    ['busy', t('处理中', 'Busy')],
    ['crashed', t('异常退出', 'Crashed')],
    ['archived', t('已归档', 'Archived')],
  ])
  const kindLabels = {
    blank: t('空白工程', 'Blank project'),
    kernel: t('最小内核', 'Minimal kernel'),
    replica: t('复现副本', 'Desktop replica'),
    external: t('外部引用工程', 'External project'),
  }
  const date = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(lang === 'en' ? 'en' : 'zh-CN') : '—'
  const archived = !!lab?.archived || lab?.state === 'archived'
  const running = !archived && lab?.state === 'running'
  const offline = !archived && ['stopped', 'crashed'].includes(lab?.state)
  const replica = !lab?.kind || lab.kind === 'replica'
  const external = lab?.ownership === 'external' || lab?.kind === 'external'
  const failedBuild = lab?.buildState === 'failed'
  const ownLock = lab?.writeLock?.holder?.kind === 'human' && lab.writeLock.holder.id === 'main' && !lab.writeLock.stale
  const readOnly = !!lab?.writeLock && !ownLock
  const locked = !!busy || !!review || !!error
  const blocked = locked || readOnly || !!lab?.humanOpen
  const fields = form.id === lab?.id ? form : {}
  const update = (key, value) => setForm({ ...fields, id: lab.id, [key]: value })
  const lifecycle = fields.lifecycle ?? lab?.lifecycle ?? 'follow-dsh'
  const lifecycleNames = {
    'follow-dsh': t('跟随 DSH 退出', 'Follow DSH'), resident: t('独立驻留', 'Stay running'),
    'stop-on-idle': t('任务结束即停', 'Stop after tasks'),
  }
  const keepText = fields.keepPaths ?? (lab?.handoff?.deliverables || []).join('\n')
  const keepPaths = [...new Set(keepText.split(/\r?\n/).map(s => s.trim()).filter(Boolean))]
  const ttl = fields.ttlHours ?? String(lab?.retention?.ttlHours ?? 72)
  const validTTL = /^\d+$/.test(ttl) && Number(ttl) >= 1 && Number(ttl) <= 2160
  const codeOf = code => typeof code === 'string' && /^LAB_[A-Z0-9_]{1,64}$/.test(code) ? code : ''

  const actions = {
    list: t('刷新', 'Refresh'),
    create: t('创建副本', 'Create copy'),
    attach: t('登记外部工程', 'Attach external project'),
    start: t('启动', 'Start'),
    open: t('进入实验室', 'Open lab'),
    stop: t('停止', 'Stop'),
    restart: t('重启', 'Restart'),
    verify: replica && lab?.includeWorkspace ? t('实测工作空间插件', 'Test workspace plugin') : t('验收当前实例', 'Verify current instance'),
    compare: t('对照来源', 'Compare with source'),
    report: t('读取报告', 'Read report'),
    logs: t('查看日志', 'View logs'),
    snapshot: t('创建快照', 'Take snapshot'),
    restore: t('恢复', 'Restore'),
    archive: t('归档', 'Archive'),
    unarchive: t('恢复登记', 'Unarchive'),
    retry_build: t('重试构建', 'Retry build'),
    set_handoff: t('保存生命周期', 'Save lifecycle'),
    task: t('运行任务', 'Run task'), queue: t('处理文件队列', 'Process file queue'),
    set_retention: t('设置保留期', 'Set retention'),
    clear_retention: t('取消保留期', 'Clear retention'),
    release_runtime: t('释放运行副本', 'Release runtime'),
    keep_deliverables: t('仅留交付物', 'Keep deliverables only'),
    delete: t('彻底删除', 'Delete lab'),
    takeover: t('接管写锁', 'Take over lock'),
    release: t('释放写锁', 'Release lock'),
    auth_list: t('外部授权', 'External grants'),
    settings_get: t('主端保护设置', 'Main app protection'),
    settings_set: t('保存主端保护设置', 'Save main app protection'),
  }

  function checked(result) {
    if (result?.ok !== true) throw Object.assign(Error(), { data: result })
    return result
  }
  async function readSettings(expected) {
    const { settings } = checked(await request({ action: 'settings_get' }))
    if (typeof settings?.allowLabModifyMain !== 'boolean' || (expected !== undefined && settings.allowLabModifyMain !== expected)) {
      throw Object.assign(Error(), { code: 'LAB_SETTINGS_UNCONFIRMED' })
    }
    setLabSettings(settings)
  }
  const listArgs = show => show ? { action: 'list', includeArchived: true } : { action: 'list' }

  async function run(action, extra = {}) {
    if (lock.current) return
    lock.current = true
    setBusy(action); setReview(null); setError(false); setNotice('')
    setComparison(null); setLogs(null); setOutput(null)
    try {
      const id = lab?.id
      const globalOps = new Set(['create', 'attach', 'list', 'auth_list', 'auth_revoke', 'settings_get', 'settings_set'])
      const showArchived = extra.includeArchived ?? includeArchived
      const args = action === 'list' ? listArgs(showArchived) : globalOps.has(action) ? { action, ...extra } : { action, id, ...extra }
      if (action === 'settings_get') return await readSettings()
      const result = checked(action === 'open' ? await shell.openLab(id) : await request(args))
      if (!globalOps.has(action) && result.lab && result.lab.id !== id) throw Error()
      if (action === 'cleanup' && extra.preview) {
        if (result.preview !== true || result.cleanupMode !== extra.cleanupMode ||
            ![result.keepPaths, result.removePaths, result.cliNames || []].every(items => Array.isArray(items) && items.every(s => typeof s === 'string'))) throw Error()
        setReview({ action: extra.cleanupMode, keepPaths: extra.keepPaths, preview: result })
        return
      }

      if (action === 'auth_list') {
        setGrants(Array.isArray(result.grants) ? result.grants : [])
        setNotice(t('已刷新外部应用授权列表。', 'External app grants refreshed.'))
        return
      }
      if (action === 'auth_revoke') {
        const refreshed = checked(await request({ action: 'auth_list' }))
        setGrants(refreshed.grants || [])
        setNotice(t('已撤销外部应用授权。', 'External app grant revoked.'))
        return
      }
      if (action === 'settings_set') {
        await readSettings(extra.settings.allowLabModifyMain)
        setNotice(t('主端保护设置已保存并回读。', 'Main app protection saved and read back.'))
        return
      }
      if (action === 'logs') {
        setLogs(Array.isArray(result.logs) ? result.logs : [])
        return
      }
      if (action === 'compare' || (action === 'report' && result.comparison)) {
        if (result.comparison?.compared !== false && typeof result.comparison?.matches !== 'boolean') throw Error()
        setComparison(result.comparison)
      }
      if (action === 'task' || action === 'queue') {
        if (result[action] == null) throw Error()
        setOutput({ action, value: result[action] })
      }
      if (action === 'cleanup' && result.preview === true) throw Error()
      if (action === 'create' || action === 'attach') {
        select(result.lab.id)
        setDraft(prev => ({ ...prev, name: '', purpose: '', externalPath: '' }))
      }
      if (['list', 'open', 'archive', 'unarchive', 'cleanup', 'snapshot'].includes(action) || !result.lab) {
        const list = action === 'list' ? result : checked(await request(listArgs(showArchived)))
        if (!Array.isArray(list.labs)) throw Error()
        setLabs(list.labs)
        setIncludeArchived(showArchived)
        if (action === 'list' && labSettings) await readSettings()
      } else {
        const row = ['report', 'verify'].includes(action) && 'run' in result ? { ...result.lab, lastRun: result.run } : result.lab
        if (!['create', 'attach'].includes(action) && row.id !== id) throw Error()
        setLabs(prev => ['create', 'attach'].includes(action) ? [row, ...prev] : prev.map(item => item.id === id ? row : item))
      }
      if (['cleanup', 'archive', 'unarchive', 'create', 'attach'].includes(action)) setForm({})
      if (action === 'cleanup' && extra.cleanupMode === 'delete') setGrants(null)
      if (action === 'set_handoff') setForm(prev => ({ ...prev, lifecycle: undefined }))
      setNotice(action === 'list' ? '' : (action === 'create' || action === 'attach')
        ? t('实验室已登记，尚未启动。', 'Lab registered. It has not been started.')
        : (actions[action] || action) + t('：操作完成', ': request completed'))
    } catch (e) {
      setError(codeOf(e?.data?.code) || codeOf(e?.code) || true)
      if (action.startsWith('settings_') || action === 'list') setLabSettings(null)
      if (action.startsWith('auth_')) setGrants(null)
      setComparison(null)
    } finally {
      lock.current = false
      setBusy('')
    }
  }

  React.useEffect(() => { void run('list') }, [])

  const hint = text => h('p', { className: 'dshws-next-muted' }, text)
  const button = (label, onClick, disabled = false, style = '') => h('button', {
    type: 'button', className: `dshws-btn ${style}`, disabled: !!busy || disabled, onClick,
  }, label)
  const primary = 'dshws-btn-primary'
  const field = (key, label, placeholder = '') => h('label', null, label, h('input', {
    name: key, type: 'text', value: draft[key], placeholder,
    onChange: e => setDraft({ ...draft, [key]: e.target.value }),
  }))
  const check = (key, label) => h('label', { className: 'ws-lab-check' }, h('input', {
    name: key, type: 'checkbox', checked: draft[key],
    onChange: e => setDraft({ ...draft, [key]: e.target.checked }),
  }), label)

  const target = draft.source === 'space' ? draft.space.trim() : draft.source
  const validTarget = draft.kind !== 'replica'
    ? (draft.kind !== 'external' || Boolean(draft.externalPath.trim()))
    : Boolean(target && !(draft.source === 'space' && ['clean', 'main'].includes(target)))

  const submitCreate = () => {
    if (draft.kind === 'external') {
      return run('attach', {
        name: draft.name.trim(),
        externalPath: draft.externalPath.trim(),
        accessMode: draft.accessMode,
        ...(draft.purpose.trim() ? { purpose: draft.purpose.trim() } : {}),
      })
    }
    if (draft.kind === 'blank' || draft.kind === 'kernel') {
      return run('create', {
        name: draft.name.trim(),
        kind: draft.kind,
        ...(draft.purpose.trim() ? { purpose: draft.purpose.trim() } : {}),
      })
    }
    return run('create', {
      name: draft.name.trim(),
      target,
      includeWorkspace: draft.includeWorkspace,
      sessionBridge: draft.sessionBridge,
      plugins: [...new Set(draft.plugins.split(/[,，\s]+/).filter(Boolean))],
      ...(target !== 'clean' && draft.profileSettings.length ? { profileSettings: draft.profileSettings } : {}),
      ...(draft.purpose.trim() ? { purpose: draft.purpose.trim() } : {}),
    })
  }

  const creation = h('details', { className: 'dshws-next-section' }, h('summary', null, t('新建实验室', 'New lab')),
    h('fieldset', { disabled: locked || !labs },
      h('legend', null, t('双入口构建 / 登记外部工程', 'Build from kernel, replica, or attach external project')),
      h('div', { className: 'ws-lab-fields' },
        field('name', t('实验室名称（必填）', 'Lab name (required)')),
        h('label', null, t('起点形态', 'Starting point'), h('select', {
          name: 'kind', value: draft.kind,
          onChange: e => setDraft({ ...draft, kind: e.target.value }),
        },
        h('option', { value: 'replica' }, t('复现副本（完整桌面副本）', 'Desktop replica')),
        h('option', { value: 'kernel' }, t('最小内核（无桌面/无官方业务工具）', 'Minimal kernel (headless)')),
        h('option', { value: 'blank' }, t('空白工程（完全自由构建）', 'Blank project')),
        h('option', { value: 'external' }, t('原地登记外部已有工程', 'Attach external project')))),
        field('purpose', t('公开用途（可选）', 'Public purpose (optional)'), t('便于其他工作者识别用途', 'Helps other callers understand this lab')),
        draft.kind === 'replica' && h('label', null, t('复现来源', 'Replica source'), h('select', {
          name: 'source', value: draft.source,
          onChange: e => setDraft({ ...draft, source: e.target.value, plugins: '', space: '', profileSettings: [] }),
        },
        h('option', { value: 'clean' }, t('干净环境', 'Clean environment')),
        h('option', { value: 'main' }, t('主端', 'Main')),
        h('option', { value: 'space' }, t('指定空间', 'Workspace')))),
        draft.kind === 'replica' && draft.source === 'space' && field('space', t('空间 ID（必填）', 'Workspace ID (required)')),
        draft.kind === 'replica' && draft.source !== 'clean' && field('plugins', t('已装插件包名（可选，逗号分隔）', 'Installed packages (optional, comma-separated)')),
        draft.kind === 'external' && field('externalPath', t('外部工程绝对目录（必填）', 'External project path (required)')),
        draft.kind === 'external' && h('label', null, t('访问方式', 'Access mode'), h('select', {
          name: 'accessMode', value: draft.accessMode,
          onChange: e => setDraft({ ...draft, accessMode: e.target.value }),
        },
        h('option', { value: 'readonly' }, t('只读引用', 'Read-only reference')),
        h('option', { value: 'inplace' }, t('原地开发', 'In-place development'))))),
      draft.kind === 'replica' && draft.source !== 'clean' && h('fieldset', null,
        h('legend', null, t('复现设置（可选）', 'Settings to copy (optional)')),
        [['locale', t('语言', 'Language')], ['ui-theme', t('主题与字号', 'Theme and font size')], ['ui-conversation', t('对话忙碌时的回车行为', 'Enter while busy')]].map(([key, label]) =>
          h('label', { key, className: 'ws-lab-check' }, h('input', {
            name: key, type: 'checkbox', checked: draft.profileSettings.includes(key),
            onChange: e => setDraft({ ...draft, profileSettings: e.target.checked
              ? [...draft.profileSettings, key] : draft.profileSettings.filter(k => k !== key) }),
          }), label, ' ', h('code', null, key)))),
      draft.kind === 'replica' && check('includeWorkspace', t('包含工作空间插件', 'Include workspace plugin')),
      draft.kind === 'replica' && check('sessionBridge', t('允许模型通过实验对话桥操作副本内的对话', 'Allow models to manage lab chats via a session bridge')),
      hint(draft.kind === 'replica'
        ? t('只复制选定插件和设置字段，不导入账号、对话或项目。创建占用磁盘空间，不会自动启动。', 'Only selected plugins and settings are copied, not accounts, chats or projects. Creation uses disk space and does not start the lab.')
        : draft.kind === 'external'
          ? t('原地登记只记录元信息，注销或删除登记绝不删除外部原件。', 'Attaching records metadata only. Removing this registration never deletes external project files.')
          : t('零官方桌面进程、零 Web 界面、启动时不装官方业务工具，由外部构建者自由装配。', 'No official desktop, no Web UI, and zero official business tools loaded on boot.')),
      button(draft.kind === 'external' ? actions.attach : actions.create, submitCreate,
        locked || !labs || !draft.name.trim() || !validTarget, labs?.length ? '' : primary)))

  const impact = {
    restore: t('快照范围内的当前文件将被替换。需要保留改动时，请先另建快照。', 'Current files in snapshot scope will be replaced. Take another snapshot first to keep your changes.'),
    archive: t('归档保留全部文件。选择“显示已归档”可恢复登记后再启动。', 'All files stay on disk. Use Show archived to unarchive before starting again.'),
    retry_build: t('将按原登记重新构建复现副本。请先取回要保留的材料。', 'Rebuild this replica from the registered source. Retrieve any needed files first.'),
    takeover: t('接管此实验室的写锁。请先核对原修改方已停止写入；完成后释放写锁。', 'Take over this lab’s write lock. Check that the previous writer has stopped and release the lock when done.'),
    release: t('释放本人的写锁，允许其他管理方修改此实验室。', 'Release your lock so another manager can edit this lab.'),
    set_retention: t('到期仅归档符合条件的实验室，不删除文件。运行中或有未提交修改时保留。', 'Eligible labs are archived at expiry. No files are deleted. Running labs and uncommitted work are protected.'),
    clear_retention: t('取消本实验室的自动归档。', 'Turn off automatic archiving for this lab.'),
    queue: t('将运行此工程中排队的文件任务。仅处理可信工程及输入。', 'Run the queued file tasks for this project. Only process trusted projects and inputs.'),
    settings_set: t('影响所有实验室的管理操作，不改变操作系统权限。', 'This applies to management actions for all labs, not operating system permissions.'),
    stop: t('将中断副本内运行的任务。', 'Running lab tasks will be interrupted.'),
    restart: t('将中断副本内运行的任务并重新启动。', 'Running lab tasks will be interrupted before restart.'),
    verify: t('仅验收当前运行实例，不是运行库自检或来源对照。', 'Verify the running instance, not the runtime library or source parity.'),
    release_runtime: t('仅删除可重建的运行副本，保留项目代码、快照与交付物。', 'Removes only rebuildable runtime copies; keeps project code, snapshots and deliverables.'),
    keep_deliverables: t('将移除工作树。请核对下列保留项及命令，未保留的改动将丢失。', 'The work tree will be removed. Check the retained files and commands below. Other changes will be lost.'),
    delete: external
      ? t('将撤销授权并移除该外部工程登记，绝不删除外部磁盘原件。', 'Revokes grants and removes registration only. External original files will NOT be deleted.')
      : t('将撤销授权并彻底删除该受管副本的全部磁盘文件（不可恢复）。', 'Revokes grants and permanently deletes all managed files for this lab.'),
  }

  const actionButton = (action, allowed, style = '') => button(actions[action], () => impact[action]
    ? setReview({ action }) : run(action), (['report', 'compare', 'logs'].includes(action) ? locked : blocked) || !allowed, style)
  const preview = cleanupMode => run('cleanup', { cleanupMode, preview: true,
    ...(cleanupMode === 'keep_deliverables' ? { keepPaths } : {}) })

  const confirmReview = () => {
    const act = review.action
    if (act === 'restore') return run('restore', { confirmed: true, snapshotId: review.snapshotId })
    if (act === 'settings_set') return run(act, { settings: { allowLabModifyMain: review.allow } })
    if (act === 'archive' || act === 'retry_build') return run(act, { confirmed: true })
    if (act === 'release' || act === 'takeover') return run('lock', { lockAction: act })
    if (act === 'set_retention' || act === 'clear_retention') {
      return run('cleanup', { cleanupMode: 'set_retention', ttlHours: review.ttlHours, confirmed: true })
    }
    if (['release_runtime', 'keep_deliverables', 'delete'].includes(act)) {
      return run('cleanup', { cleanupMode: act, confirmed: true, ...(review.keepPaths ? { keepPaths: review.keepPaths } : {}) })
    }
    return run(act)
  }

  const reviewBox = review && h('fieldset', { className: 'ws-lab-review', onKeyDown: e => { if (e.key === 'Escape') setReview(null) } },
    h('legend', null, actions[review.action] || review.action),
    review.action === 'settings_set' ? h('strong', null, review.allow
      ? t('允许实验室请求修改主界面', 'Allow labs to request changes to the main app')
      : t('禁止实验室修改主界面', 'Block labs from modifying the main app'))
      : h('strong', null, lab.name, ' ', lab.id, ' ', review.snapshotId),
    h('p', null, impact[review.action]),
    review.ttlHours > 0 && h('p', null, review.ttlHours, t(' 小时', ' hours')),
    review.preview && [[t('保留', 'Keep'), review.preview.keepPaths], [t('移除', 'Remove'), review.preview.removePaths],
      [t('保留命令', 'Retained commands'), review.preview.cliNames || []]].map(([label, items]) =>
      h('div', { key: label }, h('strong', null, label), h('pre', null, items.join('\n') || '—'))),
    h('div', { className: 'dshws-next-actions' },
      h('button', { type: 'button', className: 'dshws-btn', autoFocus: true, onClick: () => setReview(null) }, t('取消', 'Cancel')),
      button(t('确认', 'Confirm'), confirmReview)))

  const last = lab?.lastRun
  const checks = Array.isArray(last?.checks) ? last.checks : []
  const verified = last?.passed === true && checks.length > 0 && checks.every(check => check.ok === true)
  const compared = replica && comparison?.compared !== false && (comparison?.matches === false || comparison?.compared === true || Object.keys(comparison?.probes || {}).length > 0)
  const hasDesktopUi = lab?.hasInteractiveUi !== false && (lab?.kind === 'replica' || !lab?.kind)
  const evidence = lab && h('section', { className: 'dshws-next-section' },
    h('div', { className: 'dshws-next-actions' }, h('h3', null, t('实测与构成', 'Verification & composition')),
      actionButton('report', running || offline),
      actionButton('compare', running || offline),
      actionButton('logs', true)),
    lab.composition && h('details', null, h('summary', null, t('实际构成清单（使用 / 替换 / 修改 / 未确定）', 'Composition manifest')),
      h('ul', null,
        h('li', null, t('使用：', 'Used: '), (lab.composition.used || []).join(', ') || '—'),
        h('li', null, t('替换：', 'Replaced: '), (lab.composition.replaced || []).join(', ') || '—'),
        h('li', null, t('修改：', 'Modified: '), (lab.composition.modified || []).join(', ') || '—'),
        h('li', null, t('未确定：', 'Unknown: '), (lab.composition.unknown || []).join('; ') || '—'))),
    (lab.handoff?.usageNotes || (lab.handoff?.deliverables?.length > 0)) && h('div', { className: 'ws-lab-handoff' },
      h('h4', null, t('作者交接说明与产物入口', 'Author handoff & deliverables')),
      lab.handoff.usageNotes && h('pre', null, lab.handoff.usageNotes),
      lab.handoff.deliverables?.length > 0 && h('ul', null, lab.handoff.deliverables.map((d, i) => h('li', { key: i }, h('code', null, d))))),
    h('h4', null, t('上次实例验收', 'Last instance verification')),
    last ? h('div', null, h('strong', null, verified ? t('通过', 'Passed') : last.passed === false ? t('未通过', 'Failed') : t('缺少验收证据', 'Missing verification evidence')), ' ', date(last.at),
      hint([last.scope, last.instanceId, last.modelSource].filter(Boolean).join(' · ')),
      h('ul', null, checks.map((c, i) => h('li', { key: i }, c.ok === true ? t('通过：', 'Passed: ') : t('未通过：', 'Failed: '), c.name))))
      : hint(t('暂无验收记录。交接说明与来源对照不代表验收通过。', 'No verification recorded. Handoff notes and source comparisons are not verification.')),
    logs && h('div', null, h('h4', null, t('脱敏运行日志', 'Redacted logs')),
      logs.length ? h('pre', null, logs.join('\n')) : hint(t('暂无日志记录。', 'No log entries yet.'))),
    comparison && h('div', { className: 'ws-lab-comparison' },
      h('h3', null, !compared ? t('未比较', 'Not compared') : comparison.matches ? t('已比对项一致', 'Compared items match') : t('发现差异', 'Differences found')),
      h('ul', null, (comparison.differences || []).map((text, i) => h('li', { key: i }, text))),
      h('h4', null, t('对照局限', 'Comparison limits')), h('ul', null, (comparison.limitations || []).map((text, i) => h('li', { key: i }, text))),
      comparison.scope && h('details', null, h('summary', null, t('采样范围与未复现项', 'Sampled and excluded items')),
        h('pre', null, JSON.stringify(comparison.scope, null, 2))),
      comparison.probes && Object.keys(comparison.probes).length > 0 && h('details', null, h('summary', null, t('对照值 · 来源 / 副本', 'Compared values · reference / copy')),
        Object.entries(comparison.probes).map(([file, pair]) => h('p', { key: file }, h('strong', null, file), h('br'), h('code', null, pair.reference || '—'), h('br'), h('code', null, pair.copy || '—'))))))

  const settingsPanel = labSettings && h('section', { className: 'dshws-next-section' },
    h('h3', null, actions.settings_get),
    hint(t('默认禁止。这里只控制实验室管理操作，不提供系统隔离。', 'Blocked by default. This controls lab management operations, not system isolation.')),
    h('label', { className: 'ws-lab-check' }, h('input', {
      name: 'allowLabModifyMain', type: 'checkbox', disabled: locked,
      checked: review?.action === 'settings_set' ? review.allow : labSettings.allowLabModifyMain,
      onChange: e => setReview({ action: 'settings_set', allow: e.target.checked }),
    }), t('允许实验室请求修改主界面', 'Allow labs to request main app changes')),
    review?.action === 'settings_set' && reviewBox)

  const tasks = lab && !replica && !archived && !lab.deliverablesOnly && h('details', { className: 'ws-lab-tools' },
    h('summary', null, t('任务与文件队列', 'Tasks and file queue')),
    hint(t('先启动可信工程。任务可能调用工程配置的模型或工具，运行结果不等于验收。', 'Start a trusted project first. Tasks may call configured models or tools. Results are not verification.')),
    h('label', null, t('任务内容', 'Prompt'), h('textarea', { rows: 3, name: 'prompt', value: fields.prompt || '', disabled: blocked,
      onChange: e => update('prompt', e.target.value) })),
    h('div', { className: 'dshws-next-actions' },
      button(actions.task, () => run('task', { input: { prompt: fields.prompt.trim() } }), blocked || !running || !fields.prompt?.trim()),
      actionButton('queue', running)),
    output && h('div', null, h('strong', null, actions[output.action]), h('pre', null, JSON.stringify(output.value, null, 2))))

  const cleanup = lab && !archived && !external && h('details', { className: 'ws-lab-tools' },
    h('summary', null, t('保留期与交付物', 'Retention and deliverables')),
    hint(t('到期仅自动归档，不删除文件。运行中或有未提交修改时保留。', 'Expiry archives eligible labs without deleting files. Running labs and uncommitted work are protected.')),
    h('label', null, t('保留小时数（1–2160）', 'Hours to retain (1–2160)'), h('input', {
      type: 'number', name: 'ttlHours', min: 1, max: 2160, step: 1, value: ttl, disabled: blocked || !offline,
      onChange: e => update('ttlHours', e.target.value),
    })),
    h('div', { className: 'dshws-next-actions' },
      button(actions.set_retention, () => setReview({ action: 'set_retention', ttlHours: Number(ttl) }), blocked || !offline || !validTTL),
      lab.retention && button(actions.clear_retention, () => setReview({ action: 'clear_retention', ttlHours: 0 }), blocked || !offline)),
    !lab.deliverablesOnly && h('label', null, t('保留清单（相对 work/，每行一个文件或目录）', 'Keep paths (relative to work/, one file or directory per line)'),
      h('textarea', { name: 'keepPaths', rows: 3, value: keepText, placeholder: 'project/out.txt\nproject/dist', disabled: blocked || !offline,
        onChange: e => update('keepPaths', e.target.value) })),
    !lab.deliverablesOnly && hint(t('已封装的命令自动保留。先预览保留与移除清单，确认后才清理。', 'Packaged commands are retained. Preview what stays and what goes before confirming cleanup.')),
    lab.runtimeReleasedAt && hint(t('请先启动以重建运行副本，再停机保留交付物。', 'Start to rebuild the runtime, then stop before keeping deliverables.')),
    !lab.deliverablesOnly && button(actions.keep_deliverables, () => preview('keep_deliverables'), blocked || !offline || !!lab.runtimeReleasedAt || (!keepPaths.length && !lab.cliEntries?.length)))

  return h('div', { className: 'dshws-next dshws-next-stack ws-lab' },
    h('div', { className: 'dshws-next-head' }, onBack && button(t('返回', 'Back'), onBack), h('h2', null, t('实验室', 'Labs')),
      button(actions.list, () => run('list'), !!review),
      button(actions.auth_list, () => run('auth_list'), locked),
      button(actions.settings_get, () => run('settings_get'), locked)),
    h('label', { className: 'ws-lab-check' }, h('input', { type: 'checkbox', name: 'includeArchived', disabled: locked,
      checked: includeArchived, onChange: e => run('list', { includeArchived: e.target.checked }) }), t('显示已归档', 'Show archived')),
    h('div', { role: 'status' }, busy ? (actions[busy] || busy) + '…' : notice),
    error && h('p', { role: 'alert', className: 'dshws-next-error' }, typeof error === 'string' ? error + ' · ' : '', error==='LAB_LOCAL_ONLY'
      ? t('未识别到本机大厅或桌面会话，请从本机工作空间大厅重新进入实验室。', 'Local session not recognized. Reopen Labs from the local Workspace Hall.')
      : t('未能确认操作结果。请先刷新核对状态，再决定是否重试。', 'Could not confirm the result. Refresh and check the state before retrying.')),
    settingsPanel,
    grants && h('section', { className: 'dshws-next-section' },
      h('h3', null, t('本机外部应用授权（按应用 × 实验室 ID 逐间生效）', 'Local external app grants (per app × lab ID)')),
      grants.length === 0 ? hint(t('当前没有已生效的外部应用授权。', 'No active external app grants.'))
        : h('ul', null, grants.map(g => h('li', { key: g.grantId },
          h('strong', null, g.appName), ' → ', h('code', null, g.labId), ' (', g.basis, ') ',
          button(t('撤销', 'Revoke'), () => run('auth_revoke', { grantId: g.grantId }), locked, 'dshws-btn-danger'))))),
    creation,
    labs?.length === 0 && hint(t('还没有实验室。展开“新建实验室”创建第一个副本。', 'No labs yet. Expand New lab to create a copy.')),
    lab && h('section', { className: 'dshws-next-section' },
      h('label', null, t('当前实验室', 'Selected lab'), h('select', {
        name: 'labId', value: lab.id, disabled: locked,
        onChange: e => { select(e.target.value); setComparison(null); setLogs(null); setNotice(''); setForm({}); setOutput(null) },
      }, labs.map(row => h('option', { key: row.id, value: row.id }, `${row.name} (${row.id}) · ${states.get(row.state) || '—'}`)))),
      h('p', null,
        h('strong', null, states.get(lab.state) || t('状态未知', 'Unknown state')),
        lab.kind && ` · ${kindLabels[lab.kind] || lab.kind}`,
        lab.pid && ` · PID ${lab.pid}`,
        lab.target && ` · ${lab.target}`,
        ' · ', date(lab.createdAt),
        lab.version && ` · ${lab.version}`,
        lab.bytes ? ` · ${Math.ceil(lab.bytes / 1048576)} MiB` : ''),
      lab.purpose && hint(t('用途：', 'Purpose: ') + lab.purpose),
      lab.projectDir && !lab.deliverablesOnly && h('p', null, t('工程目录：', 'Project: '), h('code', null, lab.projectDir)),
      external && hint(lab.accessMode === 'inplace' ? t('原地开发：运行可能修改外部文件。', 'In place: running may change external files.')
        : t('只读引用：从临时副本运行，不是系统沙箱。', 'Read-only reference: runs from a temporary copy, not a system sandbox.')),
      lab.buildState === 'building' && hint(t('正在构建。刷新可查看进度。', 'Building. Refresh to check progress.')),
      failedBuild && hint(t('构建失败。请查看日志，取回需要的材料。', 'Build failed. Inspect logs and retrieve any needed files.')),
      lab.deliverablesOnly && hint(t('仅保留交付物，无法启动。', 'Deliverables only. This lab cannot start.')),
      lab.runtimeReleasedAt && hint(t('已释放运行副本，下次启动时重建。', 'Runtime released. It will be rebuilt on next start.')),
      lab.retention?.expiresAt && hint(t('自动归档时间：', 'Scheduled archive: ') + date(lab.retention.expiresAt)),
      lab.writeLock && hint((readOnly ? t('当前只读。', 'Read-only. ') : '') + t('写锁持有者：', 'Write lock holder: ') + (lab.writeLock.holder?.label || '—') + (lab.writeLock.stale ? t('（持有进程已退出）', ' (holder exited)') : '')),
      ownLock && hint(t('归档前请先释放写锁。', 'Release the write lock before archiving.')),
      hasDesktopUi && hint([
        lab.includeWorkspace ? t('含工作空间插件', 'Workspace plugin included') : t('不含工作空间插件', 'No workspace plugin'),
        lab.sessionBridge ? t('对话桥已开启', 'Session bridge on') : t('对话桥已关闭', 'Session bridge off'),
        ...(lab.plugins || []),
        ...(lab.profileSettings || []),
      ].join(' · ')),
      lab.lastError && h('p', { className: 'dshws-next-error' }, codeOf(lab.lastError) || codeOf(lab.lastError?.code), ' ', t('上次操作失败，请查看日志。', 'The last operation failed. Inspect logs.')),
      lab.humanOpen && hint(t('窗口已打开。关闭窗口后请刷新，关闭窗口不会停止实验室。', 'Window open. Close it and refresh to manage the lab. Closing the window does not stop the lab.')),
      hasDesktopUi && !archived && !shell?.openLab && hint(t('请在独立大厅进入实验室。', 'Open the lab from the standalone hall.')),
      archived ? actionButton('unarchive', true, primary) : h('div', { className: 'dshws-next-actions' },
        running
          ? (hasDesktopUi ? actionButton('open', !!shell?.openLab && !lab.humanOpen, primary) : null)
          : failedBuild && replica ? actionButton('retry_build', offline, primary) : actionButton('start', offline && !failedBuild && !lab.deliverablesOnly, primary),
        actionButton('verify', running),
        actionButton('restart', running),
        actionButton('stop', running, 'dshws-btn-danger'),
        lab.writeLock && button(ownLock ? actions.release : actions.takeover, () => setReview({ action: ownLock ? 'release' : 'takeover' }), locked || !!lab.humanOpen)),
      hint(t('生命周期：', 'Lifecycle: ') + (lifecycleNames[lab.lifecycle] || '—')),
      offline && !lab.deliverablesOnly && h('div', { className: 'ws-lab-row' },
        h('label', null, t('停机时调整生命周期', 'Change lifecycle while stopped'), h('select', { name: 'lifecycle', disabled: blocked, value: lifecycle,
          onChange: e => update('lifecycle', e.target.value) }, Object.entries(lifecycleNames).map(([key, label]) => h('option', { key, value: key }, label)))),
        button(actions.set_handoff, () => run('set_handoff', { lifecycle }), blocked || lifecycle === (lab.lifecycle || 'follow-dsh'))),
      tasks,
      !archived && h('div', { className: 'ws-lab-history' }, h('h3', null, t('快照与收尾', 'Snapshots & cleanup')),
        hint(t('停止后可管理快照、归档、释放运行副本或彻底删除（外部工程删除仅移除登记，不删原件）。', 'Stop the lab to manage snapshots, archive, release runtime or delete (external original files are never deleted).')),
        h('div', { className: 'dshws-next-actions' },
          !external && actionButton('snapshot', offline && !failedBuild && !lab.deliverablesOnly && !lab.runtimeReleasedAt),
          actionButton('archive', offline && !lab.writeLock, 'dshws-btn-danger'),
          replica && !external && button(actions.release_runtime, () => preview('release_runtime'), blocked || !offline || failedBuild || !!lab.runtimeReleasedAt || !!lab.deliverablesOnly),
          actionButton('delete', offline, 'dshws-btn-danger')),
        (lab.snapshots || []).map(s => h('div', { className: 'ws-lab-row', key: s.id }, h('span', null, date(s.createdAt), ' ', h('code', null, s.id)),
          button(actions.restore, () => setReview({ action: 'restore', snapshotId: s.id }), blocked || !offline || external || !!lab.deliverablesOnly || !!lab.runtimeReleasedAt))),
        cleanup),
      review?.action !== 'settings_set' && reviewBox),
    evidence)
}
