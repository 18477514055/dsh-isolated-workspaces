// Classic client fragment. Keep this value projection in sync with instance-policy.js.
function policyFieldsValue(raw, isolationMode, main) {
  const src = raw && typeof raw==='object' && !Array.isArray(raw) ? raw : {}
  const own = k => Object.prototype.hasOwnProperty.call(src,k)
  const isolated = isolationMode==='isolated' && !main
  const legacy = src.legacy===true
  const outbound = main || !own('outbound') ? 'manage' : ['self','collab','manage'].includes(src.outbound) ? src.outbound : 'self'
  const explicit = ['inbound','inboundActions','showStatus'].some(own)
  const inboundOrigin = main ? 'default' : ['manual','default','legacy'].includes(src.inboundOrigin) ? src.inboundOrigin : legacy ? 'legacy' : explicit ? 'manual' : 'default'
  const reset = inboundOrigin==='default'
  const inbound = reset || !own('inbound') ? (isolated && !legacy ? 'hidden' : 'open') : ['open','protected','hidden'].includes(src.inbound) ? src.inbound : 'hidden'
  const showStatus = reset ? !isolated : own('showStatus') ? src.showStatus===true : (!isolated || legacy) && inbound!=='hidden'
  const narrow = (defaults,mask) => {
    if(mask===undefined) return defaults
    for(const k of Object.keys(defaults)) defaults[k] = !!(defaults[k] && mask && typeof mask==='object' && !Array.isArray(mask) && (!Object.hasOwn(mask,k) || mask[k]===true))
    return defaults
  }
  const outboundActions = narrow({main:outbound!=='self',pool:outbound!=='self',spaces:outbound==='manage',collab:outbound!=='self'},main?undefined:src.outboundActions)
  const inboundActions = narrow({collab:inbound!=='hidden',settings:inbound==='open'},reset?undefined:src.inboundActions)
  const f = src.features || {}, features = {guide:f.guide!==false}
  for(const k of ['context','roles','preferences','knowledge','flows']) features[k] = typeof f[k]==='boolean' ? f[k] : legacy && !main && k==='context'
  if(main) features.roles=false
  for(const k of ['gate','preset']) features[k] = ['off','external','auto','builtin'].includes(f[k]) ? f[k] : legacy && !main ? 'auto' : 'off'
  for(const k of ['ledger','hub']) features[k] = ['external','auto','builtin'].includes(f[k]) || (f[k]===undefined && legacy && !main) ? 'external' : 'off'
  const labs = !main && own('labsEnabled') && src.labsEnabled!==true ? {labsEnabled:false} : {}
  return {outbound,inbound,showStatus,inboundOrigin,outboundActions,inboundActions,...labs,features,legacy}
}

function policyTierLabels(tr) {
  return {
    outbound:{self:tr('仅自己','Self only'),collab:tr('协作','Collaborate'),manage:tr('管理','Manage')},
    inbound:{hidden:tr('不开放','Closed'),protected:tr('允许协作','Allow collaboration'),open:tr('允许管理','Allow management')}
  }
}

function PolicyFields({value,onChange,isolationMode,main=false,companions,disabled=false}) {
  const tr=roleText, labels=policyTierLabels(tr)
  const p=policyFieldsValue(value,isolationMode,main)
  const defaults=policyFieldsValue({outbound:p.outbound,inbound:p.inbound},isolationMode,main)
  const emit=next=>{if(!disabled && typeof onChange==='function') onChange({...next,legacy:false})}
  const note=text=>h('div',{className:'dshws-next-muted'},text)
  const section={minInlineSize:0,margin:0,border:0,padding:0,overflowWrap:'anywhere'}
  const checkbox=(key,title,checked,change,locked=false,attrs={})=>h('label',{key,className:'dshws-next-row',style:{minHeight:32,display:'flex',gap:8,alignItems:'center',justifyContent:'flex-start',cursor:locked?'default':'pointer'}},
    h('input',{type:'checkbox',checked,disabled:disabled||locked,onChange:e=>{if(!locked) change(e.target.checked)},...attrs}),h('span',null,title))
  function tier(dir,title) {
    const mask=dir+'Actions', incoming=dir==='inbound'
    const custom=Object.keys(defaults[mask]).some(k=>p[mask][k]!==defaults[mask][k]) || (incoming ? p.showStatus!==(isolationMode!=='isolated') : p.labsEnabled===false)
    return h('fieldset',{style:section,'data-section':dir},
      h('legend',null,h('strong',null,title),custom && h('span',{className:'dshws-badge','data-customized':dir},tr('已自定义','Customized'))),
      h('div',{className:'dshws-next-actions',style:{flexWrap:'wrap'}},Object.entries(labels[dir]).map(([key,name])=>
        h('button',{type:'button',key,className:'dshws-btn'+(p[dir]===key?' dshws-btn-primary':''),'data-policy':dir,'data-value':key,'aria-pressed':p[dir]===key,disabled,
          onClick:()=>{
            if(key===p[dir]) return
            const base=policyFieldsValue({[dir]:key},isolationMode,false)
            emit({...p,[dir]:key,[mask]:base[mask],...(incoming?{inboundOrigin:'manual'}:{})})
          }},name))))
  }
  function option(dir,key,text) {
    const mask=dir+'Actions', name=dir+'-'+key
    return checkbox(name,text,p[mask][key],next=>emit({...p,[mask]:{...p[mask],[key]:next},...(dir==='inbound'?{inboundOrigin:'manual'}:{})}),!defaults[mask][key],{'data-policy-action':name})
  }
  const feature=(key,label)=>checkbox(key,label,p.features[key],next=>emit({...p,features:{...p.features,[key]:next}}),false,{'data-feature':key})
  const provider=(key,label)=>h('label',{className:'dshws-next-row',style:{flexWrap:'wrap',gap:8}},h('span',null,label),
    h('select',{className:'dshws-select',disabled,value:p.features[key],'data-feature':key,style:{minWidth:0,maxWidth:'100%',width:'auto'},onChange:e=>emit({...p,features:{...p.features,[key]:e.target.value}})},
      [['off',tr('关闭','Off')],['builtin',tr('内置','Built-in')],['external',tr('外置','External')],['auto',tr('自动，优先外置','Auto, prefer external')]].map(([id,text])=>h('option',{key:id,value:id},text))))
  return h('div',{className:'dshws-next dshws-next-stack','data-policy-fields':main?'main':'space',style:{minWidth:0,overflowWrap:'anywhere'}},
    !main && tier('outbound',tr('对外 · 本空间能做什么','Outbound · What this workspace can do')),
    !main && tier('inbound',tr('对内 · 接受其他空间的操作','Inbound · What other workspaces can do here')),
    !main && note(tr('协作包括查阅对话、派新任务和续聊。协作与管理均可申请改主界面和维护公共池；只有管理可申请改其他空间。实际操作还须符合目标权限与宿主审批。','Collaboration covers reading chats, assigning tasks and continuing chats. Both tiers can request main app and pool changes. Only Manage can request changes to other workspaces. Target permissions and host approvals still apply.')),
    !main && h('details',null,h('summary',{style:{cursor:'pointer',minHeight:32}},tr('高级权限','Advanced permissions')),
      note(tr('可在当前档内收紧。换档仅重置该方向的动作，不改变状态展示。','Turn off individual actions within a tier. Changing tiers resets only that direction, not status visibility.')),
      h('fieldset',{style:section},h('legend',null,tr('对外','Outbound')),
        option('outbound','collab',tr('查阅对话、派新任务和续聊','Read chats, assign tasks and continue chats')),
        option('outbound','spaces',tr('申请修改其他空间设置','Request settings changes in other workspaces')),
        checkbox('labsEnabled',tr('管理实验室（需允许修改其他空间设置）','Manage labs (requires workspace settings access)'),p.outboundActions.spaces && p.labsEnabled!==false,
          next=>emit({...p,labsEnabled:next}),!p.outboundActions.spaces,{'data-policy-action':'labsEnabled'}),
        option('outbound','main',tr('申请修改主界面','Request main app changes')),
        option('outbound','pool',tr('申请维护公共池','Request shared pool maintenance'))),
      h('fieldset',{style:section},h('legend',null,tr('对内','Inbound')),
        p.inboundOrigin==='legacy' && note(tr('沿用旧设置：旧记录未标明是否手动调整。','Previous settings retained: the old record has no edit history.')),
        option('inbound','collab',tr('接受查阅、派新任务和续聊','Allow reading, new tasks and continued chats')),
        option('inbound','settings',tr('接受设置修改申请','Accept requests to change settings')),
        checkbox('showStatus',tr('展示运行状态与能力简介','Show status and capability summary'),p.showStatus,next=>emit({...p,showStatus:next,inboundOrigin:'manual'}),false,{'data-policy-action':'showStatus'})),
      note(tr('本人直接在主界面发起的管理仍受宿主限制。受托对话不能代批或转授权限；跨实例修改回传原对话。','Direct main app requests remain subject to host controls. Delegated chats cannot approve or transfer privileges; changes go back to the originating chat.'))),
    h('fieldset',{style:section,'data-section':'features',disabled},h('legend',null,h('strong',null,tr('功能开关','Features'))),
      note(tr('关闭功能保留已有数据。','Turning a feature off keeps its data.')),
      !main && feature('roles',tr('个人角色','Personal roles')),
      h(CompanionFields,{value:p,onChange:emit,companions}),
      feature('context',tr('空间与会话上下文','Workspace and conversation context')),
      feature('preferences',tr('偏好与经验','Preferences and experience')),
      feature('knowledge',tr('知识库','Knowledge')),
      feature('flows',tr('工作流','Workflows')),
      feature('guide',tr('管理指南与路由提示','Guide and routing hints')),
      provider('gate',tr('工具门控','Tool gate')),provider('preset',tr('预设切换','Preset switching'))))
}

function InstancePolicyPanel(props) {
  const main=!props.spaceId||props.spaceId==='main'
  if(typeof props.onChange==='function') return h(PolicyFields,{...props,main,value:props.initial || props.value})
  return h(StoredInstancePolicy,{...props,key:props.spaceId || 'main',main})
}
// Post only edited fields. A stale panel must not restore an unrelated switch
// changed through the other entry point while it was open.
function policyFieldsPatch(before,after,main) {
  const patch={}
  for(const key of main ? ['features'] : ['features','outboundActions','inboundActions']) {
    const tier=key==='features' ? null : key.replace('Actions','')
    const changed=!!tier && before[tier]!==after[tier]
    const diff=Object.fromEntries(Object.entries(after[key]).filter(([k,v])=>changed || before[key][k]!==v))
    if(Object.keys(diff).length) patch[key]=diff
  }
  if(!main) for(const k of ['outbound','inbound','showStatus','inboundOrigin']) if(before[k]!==after[k]) patch[k]=after[k]
  if(!main && (before.labsEnabled===false)!==(after.labsEnabled===false)) patch.labsEnabled=after.labsEnabled!==false
  return patch
}
function StoredInstancePolicy({main,request,isolationMode,companions}) {
  const tr=roleText
  const [attempt,retry]=React.useState(0), [value,setValue]=React.useState(null), [info,setInfo]=React.useState({})
  const [status,setStatus]=React.useState('loading'), [message,setMessage]=React.useState('')
  const inFlight=React.useRef(false)
  const baseline=React.useRef(null)
  React.useEffect(()=>{
    let active=true
    setStatus('loading');setMessage('')
    Promise.resolve().then(()=>request('/instance-policy')).then(res=>{
      if(!active) return
      if(!res?.policy || res.ok!==true) throw Error(res?.error || tr('策略读取失败','Could not load policy'))
      baseline.current=policyFieldsValue(res.policy,isolationMode || res.isolationMode,main)
      setInfo({companions:res.companions,isolationMode:res.isolationMode});setValue(baseline.current);setStatus('ready')
    }).catch(err=>{if(active){setStatus('load-error');setMessage(String(err?.message||err))}})
    return ()=>{active=false}
  },[attempt])
  async function save(){
    if(inFlight.current || !value || !['dirty','save-error'].includes(status)) return
    inFlight.current=true;setStatus('saving');setMessage('')
    try {
      const res=await request('/instance-policy',{instancePolicy:policyFieldsPatch(baseline.current,value,main)})
      if(res?.ok!==true || !res.policy) throw Error(res?.error || tr('未收到保存回执，请核对设置。','No receipt. Check the saved policy.'))
      baseline.current=policyFieldsValue(res.policy,isolationMode || res.isolationMode || info.isolationMode,main)
      setValue(baseline.current);setStatus('ready');setMessage(res.needsReload?tr('已保存。部分功能需重载后生效。','Saved. Reload to apply some features.'):tr('已保存。','Saved.'))
    }catch(err){setStatus('save-error');setMessage(String(err?.message||err))}finally{inFlight.current=false}
  }
  return h('section',{className:'dshws-next dshws-next-stack','data-panel':'instance-policy','data-main':String(main),'aria-busy':status==='loading'||status==='saving'},
    h('h2',null,main?tr('主界面功能','Main app features'):tr('实例权限与功能','Permissions and features')),
    status==='loading' && h('div',{role:'status'},tr('正在读取…','Loading…')),
    message && h('div',{role:status.endsWith('error')?'alert':'status',className:status.endsWith('error')?'dshws-next-error':'dshws-next-muted'},message),
    status==='load-error' && h('button',{type:'button',className:'dshws-btn','data-action':'retry-policy',onClick:()=>retry(n=>n+1)},tr('重试','Retry')),
    value && h(PolicyFields,{value,main,companions:companions || info.companions,isolationMode:isolationMode || info.isolationMode,disabled:status==='saving',onChange:p=>{setValue(p);setStatus(Object.keys(policyFieldsPatch(baseline.current,p,main)).length?'dirty':'ready');setMessage('')}}),
    value && h('div',{className:'dshws-next-actions'},h('button',{type:'button',className:'dshws-btn dshws-btn-primary','data-action':'save-policy',onClick:save,disabled:!['dirty','save-error'].includes(status)},status==='saving'?tr('保存中…','Saving…'):tr('保存设置','Save settings'))))
}

// Compatibility for older embedded creation panels; the new wizard owns its own navigation.
function CreationChooser({mode='quick',spaces=[],copyFrom='',onSelect,onSource}) {
  const tr=roleText, available=spaces.filter(s=>s?.id && !s.archived), source=available.find(s=>s.id===copyFrom)
  const p=source && policyFieldsValue(source.instancePolicy || {legacy:true},source.isolationMode)
  const labels=policyTierLabels(tr)
  return h('fieldset',{className:'dshws-next dshws-cc','data-component':'creation-chooser'},h('legend',null,tr('选择创建方式','Choose how to create')),
    h('div',{className:'dshws-mode-grid'},[['quick',tr('快速创建','Quick create')],['custom',tr('详细定制','Custom setup')],['template',tr('从模板创建','From a template')],['copy',tr('从已有空间复制','Copy a workspace')]].map(([id,title])=>
      h('button',{type:'button',key:id,className:'dshws-mode-card','data-mode':id,'aria-pressed':mode===id,'data-active':String(mode===id),onClick:()=>onSelect(id)},title))),
    mode==='copy' && h('label',null,tr('复制来源','Copy from'),h('select',{className:'dshws-select',disabled:!available.length,value:source?source.id:'',onChange:e=>onSource(e.target.value)},
      h('option',{value:''},tr('请选择已有空间','Select a workspace')),available.map(s=>h('option',{key:s.id,value:s.id},s.name||s.id))),
      p && h('span',{role:'status'},labels.outbound[p.outbound]+' · '+labels.inbound[p.inbound]),
      h('span',{className:'dshws-next-muted'},tr('请重选项目目录。不会复制对话、业务记录或私有凭据。','Select a new project folder. Chats, activity and private credentials are not copied.'))))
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
