// Instance policy panel and creation chooser.
// Classic client fragment: no import/export, no globals, no top-level variables.
// Inline into the lib/client.js factory, where h, React and roleText are in scope.

function _dshwsIpGateValues() { return ['off', 'builtin', 'external', 'auto'] }

function _dshwsIpFeatureDefaults(legacy) {
  if (legacy) return { guide: true, context: true, gate: 'auto', ledger: 'auto', hub: 'auto', preset: 'auto', roles: true, knowledge: true, flows: true, preferences: true }
  return { guide: true, context: false, gate: 'off', ledger: 'off', hub: 'off', preset: 'off', roles: false, knowledge: false, flows: false, preferences: false }
}

function _dshwsIpNormalizeFeatures(raw, legacy) {
  var base = _dshwsIpFeatureDefaults(legacy)
  var src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  var out = {}
  var bools = ['guide', 'context', 'roles', 'knowledge', 'flows', 'preferences']
  var gates = ['gate', 'ledger', 'hub', 'preset']
  var allowed = _dshwsIpGateValues()
  var i, key
  for (i = 0; i < bools.length; i++) {
    key = bools[i]
    out[key] = typeof src[key] === 'boolean' ? src[key] : base[key]
  }
  for (i = 0; i < gates.length; i++) {
    key = gates[i]
    out[key] = allowed.indexOf(src[key]) >= 0 ? src[key] : base[key]
  }
  // Stable, documented key order (the unified features shape).
  return {
    guide: out.guide, context: out.context, gate: out.gate, ledger: out.ledger, hub: out.hub,
    preset: out.preset, roles: out.roles, knowledge: out.knowledge, flows: out.flows, preferences: out.preferences
  }
}

function _dshwsIpNormalizePolicy(raw, main) {
  var src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  var legacy = src.legacy === true
  var features = _dshwsIpNormalizeFeatures(src.features, legacy)
  if (main) return { features: features, legacy: legacy }
  var outbound = ['self', 'collab', 'manage'].indexOf(src.outbound) >= 0 ? src.outbound : (legacy ? 'manage' : 'collab')
  var inbound = ['open', 'protected', 'hidden'].indexOf(src.inbound) >= 0 ? src.inbound : 'open'
  return { outbound: outbound, inbound: inbound, features: features, legacy: legacy }
}

// Only the unified stored field is posted / emitted. `legacy` is a read-side marker.
function _dshwsIpPolicyPayload(policy, main) {
  var features = _dshwsIpNormalizeFeatures(policy && policy.features, !!(policy && policy.legacy === true))
  if (main) return { features: features }
  return { outbound: policy.outbound, inbound: policy.inbound, features: features }
}

function _dshwsIpOutboundDefs(tr) {
  return [
    { value: 'self', title: tr('仅自己', 'Self only'),
      desc: tr('不参与跨空间管理；仍可查询公共池并把资源引入本实例。', 'No cross-workspace management. You can still browse the shared pool and bring resources into this instance.') },
    { value: 'collab', title: tr('跨空间协作', 'Collaborate across workspaces'),
      desc: tr('可读取获准内容、发起与接受委托、维护公共池；不能管理其他实例。', 'Read permitted content, send and accept delegations and maintain the shared pool; cannot manage other instances.') },
    { value: 'manage', title: tr('协作和管理', 'Collaborate and manage'),
      desc: tr('包含协作能力，并可按目标实例的权限进行跨实例管理。', 'Includes collaboration and allows cross-instance management subject to each target instance’s permissions.') }
  ]
}

function _dshwsIpInboundDefs(tr) {
  return [
    { value: 'open', title: tr('普通', 'Open'),
      desc: tr('其他实例可按其权限读取与协作。', 'Other instances can read and collaborate according to their permissions.') },
    { value: 'protected', title: tr('防改', 'Protected'),
      desc: tr('保留正常读取与协作，拒绝来自外部的改动。', 'Keeps normal reading and collaboration; rejects changes from other instances.') },
    { value: 'hidden', title: tr('隐身', 'Hidden'),
      desc: tr('其他 AI 只能看到名称和隐身标记，不能读取、改动或委托；人在本地仍可管理。', 'Other AIs see only the name and a hidden marker and cannot read, change or delegate to it. You can still manage it locally.') }
  ]
}

function _dshwsIpGateOptions(tr) {
  return [
    { value: 'off', label: tr('关闭', 'Off') },
    { value: 'builtin', label: tr('内置', 'Built-in') },
    { value: 'external', label: tr('外置', 'External plugin') },
    { value: 'auto', label: tr('自动（优先外置）', 'Auto (prefer external)') }
  ]
}

function _dshwsIpFeatureDefs(tr) {
  return [
    { key: 'guide', kind: 'boolean', title: tr('管理指南与路由提示', 'Management guide & routing hints'),
      desc: tr('按本实例实际权限精简保留；可单独关闭。', 'Kept and tailored to this instance’s actual permissions; can be turned off on its own.') },
    { key: 'context', kind: 'boolean', title: tr('空间与会话上下文', 'Workspace & session context'),
      desc: tr('向对话追加本实例的指令、来源与上下文增强。关闭后不额外注入，仍可在设置中只读查看已生效内容。', 'Adds this instance’s instructions, sources and context to chats. When off, nothing extra is injected; effective content stays available read-only in settings.') },
    { key: 'gate', kind: 'gate', title: tr('工具门控', 'Tool gate'),
      desc: tr('控制本实例可用与可见的工具组和 MCP。默认不接管。', 'Controls which tool groups and MCP servers this instance can see and use. Not attached by default.') },
    { key: 'ledger', kind: 'gate', title: tr('项目台账', 'Project ledger'),
      desc: tr('为本实例的项目维护记忆台账；没有台账的项目不会自动创建，需手动初始化。', 'Memory ledgers for this instance’s projects. Projects without a ledger are not initialized automatically.') },
    { key: 'hub', kind: 'gate', title: tr('会话中枢', 'Session hub'),
      desc: tr('内置或外置的会话中枢增强。', 'Built-in or external Session Hub enhancement.') },
    { key: 'preset', kind: 'gate', title: tr('预设切换', 'Preset switching'),
      desc: tr('按实例切换官方或自建预设。', 'Switches official or custom presets per instance.') },
    { key: 'roles', kind: 'boolean', title: tr('个人角色', 'Personal roles'),
      desc: tr('在本实例内为对话选择角色与偏好。', 'Choose roles and preferences for chats in this instance.') },
    { key: 'knowledge', kind: 'boolean', title: tr('知识库', 'Knowledge'),
      desc: tr('启用工作台的知识与资料模块。', 'Enables the workbench knowledge and reference module.') },
    { key: 'flows', kind: 'boolean', title: tr('工作流', 'Workflows'),
      desc: tr('启用工作台的流程与技能编排模块。', 'Enables the workbench flow and skill orchestration module.') },
    { key: 'preferences', kind: 'boolean', title: tr('偏好与经验', 'Preferences & experience'),
      desc: tr('启用工作台的个人偏好与经验条目。', 'Enables the workbench entries for personal preferences and experience.') }
  ]
}

function InstancePolicyPanel(props) {
  props = props || {}
  var tr = roleText
  var main = !props.spaceId || props.spaceId === 'main'
  var controlled = typeof props.onChange === 'function'
  var uid = React.useId()
  var fromProps = props.initial !== undefined && props.initial !== null ? _dshwsIpNormalizePolicy(props.initial, main) : null

  var storedHook = React.useState(function () { return fromProps })
  var stored = storedHook[0], setStored = storedHook[1]
  var statusHook = React.useState(function () {
    return { loading: !controlled && !fromProps, loadError: '', saveError: '', notice: '', saving: false }
  })
  var status = statusHook[0], setStatus = statusHook[1]
  var dirtyHook = React.useState(false)
  var dirty = dirtyHook[0], setDirty = dirtyHook[1]
  var attemptHook = React.useState(0)
  var attempt = attemptHook[0], setAttempt = attemptHook[1]

  React.useEffect(function () {
    if (controlled) return undefined
    var alive = true
    var request = props.request
    setStatus(function (prev) { return Object.assign({}, prev, { loading: true, loadError: '' }) })
    if (typeof request !== 'function') {
      setStatus(function (prev) { return Object.assign({}, prev, { loading: false, loadError: tr('策略服务不可用。', 'Policy service unavailable.') }) })
      return function () { alive = false }
    }
    Promise.resolve().then(function () { return request('/instance-policy') }).then(function (res) {
      if (!alive) return
      if (!res || res.ok === false || !res.policy || typeof res.policy !== 'object') {
        var msg = res && typeof res.error === 'string' && res.error ? res.error : tr('读取策略失败，请重试。', 'Could not load the policy. Try again.')
        setStatus(function (prev) { return Object.assign({}, prev, { loading: false, loadError: msg }) })
        return
      }
      setStored(_dshwsIpNormalizePolicy(res.policy, main))
      setDirty(false)
      setStatus(function (prev) { return Object.assign({}, prev, { loading: false, loadError: '', saveError: '', notice: '' }) })
    }, function (err) {
      if (!alive) return
      var msg = err && err.message ? String(err.message) : tr('读取策略失败，请重试。', 'Could not load the policy. Try again.')
      setStatus(function (prev) { return Object.assign({}, prev, { loading: false, loadError: msg }) })
    })
    return function () { alive = false }
  }, [controlled, main, attempt, props.spaceId])

  var policy = controlled ? (fromProps || _dshwsIpNormalizePolicy(null, main)) : stored
  var legacy = !!(policy && policy.legacy === true)
  var saving = controlled ? false : !!status.saving
  var loading = controlled ? false : !!status.loading

  function update(patch) {
    if (!policy) return
    var next = Object.assign({}, policy, patch)
    if (patch && patch.features) next.features = Object.assign({}, patch.features)
    // Controlled mode is the creation wizard: any edit produces a new policy, not a legacy marker.
    if (controlled) { props.onChange(Object.assign({}, next, { legacy: false })); return }
    setStored(next)
    setDirty(true)
    setStatus(function (prev) { return Object.assign({}, prev, { saveError: '', notice: '' }) })
  }

  function setFeature(key, value) {
    if (!policy) return
    if (key === 'guide' || key === 'context' || key === 'roles' || key === 'knowledge' || key === 'flows' || key === 'preferences') value = value === true
    else value = _dshwsIpGateValues().indexOf(value) >= 0 ? value : 'off'
    var features = Object.assign({}, policy.features)
    features[key] = value
    update({ features: features })
  }

  function setOutbound(value) {
    if (main || !policy || ['self', 'collab', 'manage'].indexOf(value) < 0) return
    update({ outbound: value })
  }

  function setInbound(value) {
    if (main || !policy || ['open', 'protected', 'hidden'].indexOf(value) < 0) return
    update({ inbound: value })
  }

  async function save() {
    if (controlled || saving || !policy) return
    var request = props.request
    if (typeof request !== 'function') {
      setStatus(function (prev) { return Object.assign({}, prev, { saving: false, saveError: tr('策略服务不可用。', 'Policy service unavailable.') }) })
      return
    }
    var payload = _dshwsIpPolicyPayload(policy, main)
    setStatus(function (prev) { return Object.assign({}, prev, { saving: true, saveError: '', notice: '' }) })
    try {
      var res = await request('/instance-policy', { instancePolicy: payload })
      if (!res || res.ok === false) {
        var fail = res && typeof res.error === 'string' && res.error ? res.error : tr('保存失败，请重试。', 'Could not save. Please try again.')
        setStatus(function (prev) { return Object.assign({}, prev, { saving: false, saveError: fail }) })
        return
      }
      var saved = res.policy && typeof res.policy === 'object' ? res.policy : payload
      setStored(_dshwsIpNormalizePolicy(saved, main))
      setDirty(false)
      var message = typeof res.message === 'string' && res.message ? res.message : tr('已保存。', 'Saved.')
      if (res.needsReload) message += ' ' + tr('部分改动需手动重载后生效。', 'Some changes take effect after you reload manually.')
      setStatus(function (prev) { return Object.assign({}, prev, { saving: false, loadError: '', saveError: '', notice: message }) })
    } catch (err) {
      var message = err && err.message ? String(err.message) : tr('保存失败，请重试。', 'Could not save. Please try again.')
      setStatus(function (prev) { return Object.assign({}, prev, { saving: false, saveError: message }) })
    }
  }

  var title = main ? tr('主端增强设置', 'Main app enhancements') : tr('实例策略', 'Instance policy')
  var subtitle = main
    ? tr('主端始终共享自己的所有资源。这里只开放增强与指南开关，对外权限与入站保护不在此修改。', 'The main app always shares everything it owns. Only enhancements and guide switches are editable here; outbound permissions and inbound protection are not changed here.')
    : tr('决定本实例能对外做什么、别人能对它做什么，以及启用哪些增强。运行模式（普通或隔离）不是隐身开关。', 'Choose what this instance can do externally, what others can do to it, and which enhancements are on. Runtime mode (normal or isolated) is not a hidden switch.')
  var legacyText = main
    ? tr('主端尚未保存新策略，增强项当前沿用旧版行为。逐项调整并保存后按新策略生效。', 'No new policy is saved for the main app; enhancements keep their legacy behavior for now. Adjust items and save to apply the new policy.')
    : tr('此空间尚未保存新策略，当前沿用旧版行为（对外：协作和管理；入站：普通；原有增强保持开启）。可逐项调整并保存。', 'This workspace has no saved policy yet and keeps its legacy behavior (outbound: collaborate and manage; inbound: open; existing enhancements stay on). Adjust any item and save to apply the new policy.')

  var header = h('header', { className: 'dshws-next-head' },
    h('div', { className: 'dshws-card-body' },
      h('h2', null, title),
      h('p', null, subtitle)),
    legacy && h('span', { className: 'dshws-badge dshws-badge-warn', 'data-legacy-badge': 'true' }, tr('旧版沿用', 'Legacy behavior')))

  var retry = status.loadError && h('div', { className: 'dshws-next-actions', 'data-action-row': 'retry-policy' },
    h('button', { type: 'button', className: 'dshws-btn', 'data-action': 'retry-policy', disabled: loading, onClick: function () { setAttempt(function (n) { return n + 1 }) } }, tr('重试', 'Retry')))
  var errors = h(React.Fragment, null,
    status.saveError && h('div', { className: 'dshws-next-error', role: 'alert', 'data-error': 'save' }, status.saveError),
    status.loadError && h('div', { className: 'dshws-next-error', role: 'alert', 'data-error': 'load' }, status.loadError),
    retry)

  if (!controlled && !policy) {
    return h('section', {
      className: 'dshws-next dshws-next-stack', 'data-panel': 'instance-policy', 'data-main': main ? 'true' : 'false',
      'data-legacy': 'false', 'aria-label': title, 'aria-busy': loading ? 'true' : 'false', style: { width: '100%' }
    },
      header,
      errors,
      loading && !status.loadError && h('div', { className: 'dshws-next-muted', role: 'status', 'data-status': 'policy-loading' }, tr('正在读取策略…', 'Loading policy…')))
  }

  var features = policy.features
  var disabled = saving || loading
  var legacyNotice = legacy && h('div', { className: 'dshws-next-notice', role: 'note', 'data-legacy-notice': 'true' }, legacyText)

  var outboundSection = !main && h('fieldset', { className: 'dshws-next-section', key: 'outbound', 'data-section': 'outbound' },
    h('legend', null, tr('对外能力', 'Outbound ability')),
    h('div', { className: 'dshws-next-muted' }, tr('本实例的 AI 能对其他实例和公共池做什么；管理本实例自身的能力始终保留。', 'What this instance’s AI can do with other instances and the shared pool. Managing this instance itself always stays available.')),
    h('div', { className: 'dshws-mode-grid', role: 'group', 'aria-label': tr('对外能力', 'Outbound ability'), style: { gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,210px),1fr))' } },
      _dshwsIpOutboundDefs(tr).map(function (opt) {
        var on = policy.outbound === opt.value
        return h('button', {
          key: opt.value, type: 'button', className: 'dshws-mode-card', 'data-policy': 'outbound', 'data-value': opt.value,
          'data-active': on ? 'true' : 'false', 'aria-pressed': on, disabled: disabled,
          onClick: function () { if (!disabled) setOutbound(opt.value) }
        },
          h('strong', { style: { fontSize: 13 } }, opt.title),
          h('span', { style: { fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, opt.desc))
      })))

  var inboundSection = !main && h('fieldset', { className: 'dshws-next-section', key: 'inbound', 'data-section': 'inbound' },
    h('legend', null, tr('入站保护', 'Inbound protection')),
    h('div', { className: 'dshws-next-muted' }, tr('其他实例的 AI 可以对它做什么。人仍可在本地管理；隐身只限制入站，不限制它主动出去或使用共享资源。', 'What other instances’ AIs can do to it. You can still manage it locally. Hidden restricts inbound only; it does not stop this instance from going out or using shared resources.')),
    h('div', { className: 'dshws-mode-grid', role: 'group', 'aria-label': tr('入站保护', 'Inbound protection'), style: { gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,210px),1fr))' } },
      _dshwsIpInboundDefs(tr).map(function (opt) {
        var on = policy.inbound === opt.value
        return h('button', {
          key: opt.value, type: 'button', className: 'dshws-mode-card', 'data-policy': 'inbound', 'data-value': opt.value,
          'data-active': on ? 'true' : 'false', 'aria-pressed': on, disabled: disabled,
          onClick: function () { if (!disabled) setInbound(opt.value) }
        },
          h('strong', { style: { fontSize: 13 } }, opt.title),
          h('span', { style: { fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, opt.desc))
      })))

  var featureSection = h('fieldset', { className: 'dshws-next-section', key: 'features', 'data-section': 'features' },
    h('legend', null, tr('增强功能', 'Enhancements')),
    h('div', { className: 'dshws-next-muted' }, tr('关闭增强不会删除已有数据。管理指南按实际权限保留；工具类增强可选内置、外置或自动优先外置。', 'Turning an enhancement off keeps its data. The management guide is tailored to actual permissions; tool-related enhancements can use the built-in, external or auto (prefer external) option.')),
    _dshwsIpFeatureDefs(tr).map(function (def) {
      var id = uid + '-f-' + def.key
      var descId = uid + '-d-' + def.key
      var control
      if (def.kind === 'boolean') {
        control = h('input', {
          key: 'control', type: 'checkbox', id: id, name: 'feature-' + def.key, 'data-feature': def.key,
          checked: features[def.key] === true, disabled: disabled, 'aria-describedby': descId,
          onChange: function (e) { if (!disabled) setFeature(def.key, !!(e && e.target && e.target.checked)) }
        })
      } else {
        control = h('select', {
          key: 'control', id: id, name: 'feature-' + def.key, 'data-feature': def.key, className: 'dshws-select',
          value: features[def.key], disabled: disabled, 'aria-describedby': descId,
          style: { width: 'auto', minWidth: 172, maxWidth: '100%', flex: '0 1 190px' },
          onChange: function (e) { if (!disabled) setFeature(def.key, e && e.target ? e.target.value : 'off') }
        }, _dshwsIpGateOptions(tr).map(function (g) {
          return h('option', { key: g.value, value: g.value }, g.label)
        }))
      }
      return h('div', { key: def.key, className: 'dshws-next-row', 'data-feature-row': def.key, 'data-kind': def.kind },
        h('div', { className: 'dshws-card-body' },
          h('label', { htmlFor: id, style: { fontWeight: 600, cursor: 'pointer' } }, def.title),
          h('div', { className: 'dshws-next-muted', id: descId }, def.desc)),
        control)
    }))

  var footer = !controlled && h('div', { className: 'dshws-next-actions', key: 'footer', style: { justifyContent: 'space-between' } },
    h('button', {
      type: 'button', className: 'dshws-btn dshws-btn-primary', 'data-action': 'save-policy',
      disabled: disabled || !dirty, onClick: function () { void save() }
    }, saving ? tr('保存中…', 'Saving…') : tr('保存策略', 'Save policy')),
    h('span', { role: 'status', 'aria-live': 'polite', 'data-status': 'policy', className: 'dshws-next-muted' }, status.notice || ''))

  return h('section', {
    className: 'dshws-next dshws-next-stack', 'data-panel': 'instance-policy', 'data-main': main ? 'true' : 'false',
    'data-legacy': legacy ? 'true' : 'false', 'aria-label': title, 'aria-busy': loading ? 'true' : undefined, style: { width: '100%' }
  },
    header,
    legacyNotice,
    errors,
    outboundSection,
    inboundSection,
    featureSection,
    footer)
}

function _dshwsCcModes(tr) {
  return [
    { id: 'quick', title: tr('快速创建', 'Quick create'),
      desc: tr('空白账号与模型，不带第三方扩展；只从主端复制一次外观、官方行为与审批偏好，此后独立。', 'Blank accounts and models, with no third-party extensions. Copy appearance, official behavior and approval preferences from the main app once, then stay independent.') },
    { id: 'custom', title: tr('详细定制', 'Custom setup'),
      desc: tr('从出厂默认开始，可混合多个来源或全量填入，再逐项微调。', 'Start from factory defaults, mix sources or fill in everything, then fine-tune each item.') },
    { id: 'template', title: tr('套模板再微调', 'Start from a template'),
      desc: tr('套用已保存的模板，所有创建项仍可编辑。', 'Apply a saved template; every creation setting stays editable.') },
    { id: 'copy', title: tr('从已有空间复制', 'Copy an existing workspace'),
      desc: tr('复制来源当前可创建的字段，不带会话、后续业务历史或私有凭据；项目目录需要重选。', 'Copy the source’s current creation fields without chats, later business history or private credentials. Choose a new project directory.') }
  ]
}

function CreationChooser(props) {
  props = props || {}
  var tr = roleText
  var uid = React.useId()
  var modes = _dshwsCcModes(tr)
  var mode = props.mode == null ? 'quick' : props.mode
  var spaces = (Array.isArray(props.spaces) ? props.spaces : []).filter(function (s) {
    return s && s.id !== undefined && s.id !== null && String(s.id) !== '' && !s.archived
  })
  var copyFrom = props.copyFrom === undefined || props.copyFrom === null ? '' : String(props.copyFrom)
  var source = null
  var i
  for (i = 0; i < spaces.length; i++) if (String(spaces[i].id) === copyFrom) source = spaces[i]
  var sourceId = uid + '-copy-source'
  var hintId = uid + '-copy-hint'
  var detailsId = uid + '-copy-details'
  var onSelect = typeof props.onSelect === 'function' ? props.onSelect : function () {}
  var onSource = typeof props.onSource === 'function' ? props.onSource : function () {}

  var cards = h('fieldset', { style: { border: 0, margin: 0, padding: 0, minInlineSize: 0 } },
    h('legend', { style: { fontWeight: 600, fontSize: 13, marginBottom: 8, padding: 0 } }, tr('选择创建方式', 'Choose how to create')),
    h('div', {
      className: 'dshws-mode-grid', role: 'group', 'aria-label': tr('创建方式', 'Creation methods'),
      style: { alignItems: 'stretch' }
    }, modes.map(function (item) {
      var active = mode === item.id
      return h('button', {
        key: item.id, type: 'button', className: 'dshws-mode-card', 'data-mode': item.id,
        'data-active': active ? 'true' : 'false', 'aria-pressed': active, 'aria-label':item.title,
        onClick: function () { onSelect(item.id) }
      },
        h('strong', { style: { fontSize: 13 } }, item.title),
        h('span', { style: { fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, item.desc))
    })))

  var hint = source
    ? tr('对外档位与入站保护按来源的现值继承；只复制当前可创建的字段，不带会话、后续业务历史或私有凭据。项目目录需重选，账号引用另行确认。', 'Outbound ability and inbound protection are inherited from the source’s current values. Only creation fields are copied, without chats, later business history or private credentials. Choose a new project directory and confirm account references separately.')
    : spaces.length
      ? tr('选择来源后，将显示要继承的对外能力与入站保护。只复制创建字段的现值，不带会话、后续业务历史或私有凭据；项目目录需重选。', 'Choose a source to see the outbound ability and inbound protection it passes on. Only current creation-field values are copied, without chats, later business history or private credentials. Choose a new project directory.')
      : tr('没有可复制的已有空间。需要先有一个未归档的已有空间，才能复制它的创建字段。', 'No existing workspace is available to copy from. An existing, non-archived workspace is needed before its creation settings can be copied.')

  var details = null
  if (source) {
    // A source without the field predates instance policy and keeps the legacy manage/open behaviour.
    var srcPolicy = source.instancePolicy && typeof source.instancePolicy === 'object' && !Array.isArray(source.instancePolicy)
      ? _dshwsIpNormalizePolicy(source.instancePolicy, false)
      : _dshwsIpNormalizePolicy({ legacy: true }, false)
    var outDefs = _dshwsIpOutboundDefs(tr)
    var inDefs = _dshwsIpInboundDefs(tr)
    var outTitle = srcPolicy.outbound
    var inTitle = srcPolicy.inbound
    for (i = 0; i < outDefs.length; i++) if (outDefs[i].value === srcPolicy.outbound) outTitle = outDefs[i].title
    for (i = 0; i < inDefs.length; i++) if (inDefs[i].value === srcPolicy.inbound) inTitle = inDefs[i].title
    details = h('div', {
      id: detailsId, role: 'note', 'aria-live': 'polite', 'data-copy-details': 'true',
      style: { display: 'flex', flexWrap: 'wrap', gap: '4px 12px', alignItems: 'center', fontSize: 12, lineHeight: 1.55 }
    },
      h('span', null, tr('继承的对外能力：', 'Inherited outbound ability: '), h('strong', null, outTitle)),
      h('span', null, tr('继承的入站保护：', 'Inherited inbound protection: '), h('strong', null, inTitle)),
      srcPolicy.legacy && h('span', { className: 'dshws-badge dshws-badge-warn', 'data-legacy-badge': 'true' }, tr('旧版沿用', 'Legacy behavior')))
  }

  var copyArea = mode === 'copy' && h('div', { className: 'dshws-cc-copy', 'data-copy-source': 'true', style: { marginTop: 12, display: 'grid', gap: 8 } },
    h('label', { htmlFor: sourceId, style: { fontWeight: 600, fontSize: 12.5 } }, tr('复制来源', 'Copy from')),
    h('select', {
      id: sourceId, name: 'copyFrom', className: 'dshws-select', 'data-copy-select': 'true',
      value: source ? copyFrom : '', disabled: spaces.length === 0,
      'aria-describedby': hintId, 'aria-controls': source ? detailsId : undefined,
      onChange: function (e) { onSource(e && e.target ? e.target.value : '') }
    },
      h('option', { value: '' }, spaces.length ? tr('请选择已有空间', 'Choose an existing workspace') : tr('没有可复制的已有空间', 'No existing workspace available')),
      spaces.map(function (s) { return h('option', { key: String(s.id), value: String(s.id) }, s.name || String(s.id)) })),
    !source && copyFrom && spaces.length > 0 && h('div', { className: 'dshws-next-notice', role: 'status' }, tr('所选来源已不可用，请重新选择。', 'The selected source is unavailable. Choose another.')),
    h('div', { id: hintId, className: 'dshws-next-muted', style: { fontSize: 12 } }, hint),
    details)

  return h('div', { className: 'dshws-next dshws-cc', 'data-component': 'creation-chooser', 'data-mode': mode },
    cards,
    copyArea)
}

// Import selections, not the source's private files, accounts or tool grants.
function CreationSources({ spaces, catalog, onMerge }) {
  const tr = roleText
  const [choice,select] = React.useState('')
  const [merged,setMerged] = React.useState([])
  const options = (spaces || []).filter(s=>s && !s.archived)
  if (!options.length) return null
  const source = options.find(s=>s.id===choice)
  const take = (values,items,key)=>{
    const available = new Set((items||[]).map(key).filter(Boolean))
    return (Array.isArray(values)?values:[]).filter(v=>typeof v==='string' && v!=='*' && available.has(v))
  }
  const items = source && {
    plugins: take(source.plugins,catalog.plugins,p=>p.id),
    skills: take(source.allowedSkills,catalog.skills,s=>s.name||s).filter(n=>n!=='computer-use'),
    tools: take(source.allowedLocalTools,catalog.localTools,t=>t.name),
    models: take(source.models?.allowed,catalog.models,m=>m.provider+'/'+m.id),
  }
  const labels = items ? Object.values(items).flat() : []
  return h('section',{className:'wsx wsx-panel','data-creation-sources':true},
    h('strong',null,tr('从多个空间合并选择','Combine selections from workspaces')),
    h('div',{className:'wsx-note'},tr('仅追加当前目录中可选的插件、技能、轻量工具与模型名称。不会带入账号、私有文件、工具权限或共享目录。可重复选择，合并后仍可逐项取消。','Adds only catalog plugin, skill, local tool and model names. No accounts, private files, tool grants or shared directories. Repeat for other sources, then adjust below.')),
    h('div',{className:'wsx-row'},h('select',{className:'dshws-select','aria-label':tr('选择要合并的空间','Source for selections'),value:choice,onChange:e=>select(e.target.value)},
      h('option',{value:''},tr('选择来源空间','Choose a workspace')),options.map(s=>h('option',{key:s.id,value:s.id},s.name||s.id))),
      h('button',{type:'button',className:'dshws-btn',disabled:!labels.length,onClick:()=>{onMerge(items);setMerged(prev=>Array.from(new Set([...prev,source.name||choice])));select('')}},tr('合并选择','Merge selections')+' ('+labels.length+')')),
    source && h('div',{style:{overflowWrap:'anywhere'}},labels.join(' · ')||tr('没有匹配的目录项','No matching catalog entries')),
    merged.length>0 && h('div',{role:'status'},tr('已合并：','Merged: ')+merged.join(' · ')))
}
