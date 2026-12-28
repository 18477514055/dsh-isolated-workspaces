// Browser ESM; the host owns React and the authenticated, same-origin transport.
const unique = xs => [...new Set(xs.filter(Boolean))]
const toggle = (xs,id,on) => on ? unique([...xs,id]) : xs.filter(x=>x!==id)
function previewText(text,tr) {
  const header='已确认的角色偏好与经验（仅补充未指定项，以用户本轮要求为准；不授予权限，不据此自动写入文件）：'
  if(!text.startsWith(header+'\n'))return text
  return tr(text,'Confirmed preferences and experience (fill gaps only; current user instructions take priority. No permissions or automatic file writes):'+
    text.slice(header.length).replace(/^\- 偏好：/gm,'- Preference: ').replace(/^\- 经验：/gm,'- Experience: ').replace(/\[本空间补充，仅填空白\]/g,'[Workspace only; fill gaps]'))
}
function controls(h,tr) {
  const wrap=(name,...children)=>h('div',{className:'dshws-next-'+name},...children)
  const button=(label,click,primary=false,options={})=>h('button',{type:'button',onClick:click,className:'dshws-btn'+(primary?' dshws-btn-primary':''),...options},label)
  const note=text=>h('p',{className:'dshws-next-muted'},text)
  const check=(id,label,checked,onChange,opts={})=>h('label',{key:id},h('input',{type:'checkbox',value:id,checked,onChange:e=>onChange(e.target.checked),...opts}),label)
  const field=(name,label,value,onChange,opts={})=>{
    const {rows,choices,...rest}=opts
    return h('label',{className:'dshws-next-field',key:name},label,
      h(choices?'select':rows?'textarea':'input',{name,value:value??'',rows,onChange:e=>onChange(e.target.value),...rest},
        choices?.map(([id,text])=>h('option',{key:id,value:id},text))))
  }
  const move=(xs,i,put)=>{
    function shift(by) { const next=[...xs];next.splice(i,1);next.splice(i+by,0,xs[i]);put(next) }
    return wrap('actions',button(tr('上移','Up'),()=>shift(-1),false,{disabled:!i}),button(tr('下移','Down'),()=>shift(1),false,{disabled:i===xs.length-1}))
  }
  return {wrap,button,note,check,field,move}
}
// Only the active form owns the navigation guard. Internal steps keep the same draft.
function useChanges({React,dirty},changed) {
  React.useEffect(()=>{dirty.current=changed;return ()=>{dirty.current=false}},[dirty,changed])
}
function usePageFocus(React,key) {
  const el=React.useRef(null)
  React.useEffect(()=>{el.current?.focus();el.current?.scrollIntoView?.({block:'nearest'})},[key])
  return {ref:el,tabIndex:-1}
}
export default function RolesPanel(props) {
  const {React,h,api,page,lang,notify,navigate}=props
  const [data,setData]=React.useState(null),[busy,wait]=React.useState(true),[error,fail]=React.useState('')
  const [epoch,bump]=React.useReducer(n=>n+1,0)
  const [pending,mark]=React.useState([]),[message,say]=React.useState('')
  const [question,ask]=React.useState(null),[detail,open]=React.useState(null)
  const dirty=React.useRef(false),focus=usePageFocus(React,question)
  const generation=React.useRef(0), tr=(zh,en)=>lang==='en'?en:zh
  const ctrl=controls(h,tr), {button,wrap}=ctrl
  async function load() {
    const id=++generation.current
    wait(true);fail('')
    try {
      const result=await api({action:'list'})
      if(!Array.isArray(result.roles)||!Array.isArray(result.spaces)||result.spaceId) throw Error(tr('大厅角色库不可用','Hall role library unavailable'))
      if(id===generation.current)setData(result)
    } catch(e) {if(id===generation.current)fail(e.message)} finally {if(id===generation.current)wait(false)}
  }
  React.useEffect(()=>{void load();return ()=>{++generation.current}},[api])
  async function run(fn) {
    if(busy)return
    wait(true);fail('');say('');mark([])
    try {return await fn()} catch(e) {fail(e.message)} finally {wait(false)}
  }
  function confirmInline(text,label,accept) {ask({text,label,accept})}
  function leave(action) {
    if(!dirty.current)return action()
    confirmInline(tr('当前更改尚未保存，离开会丢失这些更改。','Leaving will discard unsaved changes.'),tr('放弃更改','Discard changes'),action)
  }
  async function write(args,success) {
    const result=await api({...args,revision:data.revision})
    mark(result.pending || []);say(success);notify(success,'ok')
    if(['create','save','save-draft'].includes(args.action)){setData(null);bump()}
    await load()
    return result
  }
  const title={create:tr('创建角色','Create a role'),assign:tr('可见范围','Visibility'),teams:tr('角色顺序与团队模板','Role order and team templates'),preferences:tr('偏好与经验','Preferences & experience')}[page]
  const Component={create:InlineEditor,assign:Assignment,teams:Teams,preferences:Preferences}[page]
  return h('section',{className:'dshws-next-stack'},
    !detail&&wrap('head',h('h2',null,title),...['home','role-manage'].map(key=>button(key==='home'?tr('返回大厅','Back to hall'):tr('管理角色','Manage roles'),()=>leave(()=>navigate(key)),false,{disabled:busy||!!question}))),
    question&&h('div',{className:'dshws-next-notice',role:'alert',...focus},question.text,wrap('actions',
      button(tr('取消','Cancel'),()=>ask(null)),button(question.label,()=>{ask(null);return question.accept()},false,{className:'dshws-btn dshws-btn-danger'}))),
    busy && h('div',{role:'status'},tr('处理中…','Working…')),
    error && h('div',{role:'alert',className:'dshws-next-error'},error,' ',button(tr('重新读取','Reload'),()=>leave(()=>{bump();return load()}),false,{disabled:busy||!!question})),
    !detail&&message && h('div',{role:'status'},message),
    !detail&&pending.length>0 && h('div',{role:'status',className:'dshws-next-notice'},h('strong',null,tr('待处理','Pending')),
      pending.map((r,i)=>h('div',{key:i},[data?.spaces.find(s=>s.id===r.spaceId)?.name || r.spaceId,r.reason].join(tr('：',': '))))),
    data && h('fieldset',{disabled:busy||!!question},h(Component,{key:page+':'+(props.editId||'')+':'+epoch,...props,...ctrl,tr,data,write,run,load,dirty,leave,confirmInline,detail,open,navigate:(...args)=>leave(()=>navigate(...args))})))
}

function InlineEditor({h,RoleEditor,data,editId,navigate}) {
  const close=()=>navigate('role-manage')
  return h(RoleEditor,{data,role:data.roles.find(r=>r.id===editId),close,saved:close})
}

// This is a separate, per-role revision. Never pass the catalog revision or a session.
function Preferences(ui) {
  const {React,h,tr,wrap,button,note,api,data,editId:roleId}=ui
  const role=data.roles.find(r=>r.id===roleId)
  const [book,setBook]=React.useState(null),[busy,wait]=React.useState(true)
  const [error,fail]=React.useState(''),[message,say]=React.useState('')
  const [draft,edit]=React.useState(null),[revoke,ask]=React.useState(''),[preview,show]=React.useState(null)
  const [selected,select]=React.useState([])
  const generation=React.useRef(0)
  useChanges(ui,!!draft)
  function clear(next=null) { fail('');say('');ask('');show(next) }
  async function request(plan,success='') {
    const id=++generation.current
    wait(true);clear(plan.op==='preview'?plan:null)
    try {
      const result=await api({action:'preferences',roleId,preferencePlan:plan})
      if(id!==generation.current)return
      if(!result?.ok || !Array.isArray(result.entries) || !Number.isInteger(result.revision) || (plan.op==='preview'&&typeof result.preview!=='string')) throw Error(tr('条目读取失败，请刷新重试。','Could not load entries. Refresh and try again.'))
      setBook({entries:result.entries,revision:result.revision});say(success);select([])
      if(plan.op==='preview')show({...plan,result:result.preview})
      else edit(null)
    } catch(e) { if(id===generation.current)fail(e.message) }
    finally { if(id===generation.current)wait(false) }
  }
  React.useEffect(()=>{
    if(role)void request({op:'list'})
    return ()=>{++generation.current}
  },[api,roleId,!!role])
  if(!role)return note(tr('未找到该角色，请返回管理角色重新选择。','Role not found. Choose a role in Manage roles.'))
  const spaceName=id=>id?(data.spaces.find(s=>s.id===id)?.name || id):tr('角色通用','All spaces for this role')
  const spaces=[['',spaceName('')],...data.spaces.filter(s=>!s.archived&&role.spaceIds.includes(s.id)).map(s=>[s.id,s.name])]
  const kinds={preference:tr('偏好','Preference'),experience:tr('经验','Experience')}
  const states={candidate:tr('待确认','Pending'),confirmed:tr('已确认','Confirmed'),revoked:tr('已撤回','Revoked')}
  function start(row={}) {
    clear();edit({kind:'preference',text:'',spaceId:'',workspace:'',...row,triggers:(row.triggers||[]).join('\n'),except:(row.except||[]).join('\n')})
  }
  function entry(row) {
    const {id,status,spaceId,workspace,triggers,except}=row
    const describe=[spaceName(spaceId),workspace,triggers.length?tr('触发：','Include: ')+triggers.join(' / '):'',except.length?tr('排除：','Exclude: ')+except.join(' / '):''].filter(Boolean)
    return h('div',{key:id,className:'dshws-next-row'},
      ui.check(id,tr('选择','Select'),selected.includes(id),on=>select(toggle(selected,id,on)),{'aria-label':tr('选择：','Select: ')+row.text}),
      h('div',{style:{flex:'1 1 18rem'}},wrap('actions',h('strong',null,kinds[row.kind]),
        h('span',{className:'dshws-badge '+({candidate:'dshws-badge-warn',confirmed:'dshws-tag-main'}[status]||'')},states[status])),
        h('div',{style:{whiteSpace:'pre-wrap'}},row.text),note(describe.join(' · '))),
      revoke===id?wrap('stack',note(tr('撤回后不再匹配，已有对话记录不变。','Stop future matches without changing chat history.')),
        wrap('actions',button(tr('取消','Cancel'),()=>ask('')),button(tr('确认撤回','Confirm withdrawal'),()=>request({op:'revoke',id,revision:book.revision},states.revoked),false,{className:'dshws-btn dshws-btn-danger'}))):
        wrap('actions',button(status==='candidate'?tr('审核与编辑','Review & edit'):status==='revoked'?tr('编辑并恢复','Edit to restore'):tr('编辑','Edit'),()=>start(row)),
          status!=='revoked'&&button(tr('撤回','Withdraw'),()=>ask(id))))
  }
  const actions=wrap('actions',button(tr('刷新','Refresh'),()=>request({op:'list'})),
    button(tr('精确匹配预览','Preview matches'),()=>clear({spaceId:'',workspace:'',terms:''})),
    button(tr('新增条目','Add entry'),()=>start(),true))
  function group(status,title) {
    const rows=book.entries.filter(e=>e.status===status), ids=rows.map(e=>e.id), chosen=ids.filter(id=>selected.includes(id))
    const all=ids.every(id=>selected.includes(id))
    const apply=(op,text)=>request({op,ids:chosen,revision:book.revision},text)
    return h('section',{className:'dshws-next-section',key:status},h('h3',null,title+' ('+rows.length+')'),
      !!rows.length&&wrap('actions',ui.check(status,tr('全选本组','Select group'),all,on=>select(on?unique([...selected,...ids]):selected.filter(id=>!ids.includes(id)))),
        status==='candidate'&&button(tr('确认所选','Confirm selected')+' ('+chosen.length+')',()=>apply('confirm',tr('所选条目已生效','Selected entries confirmed')),false,{disabled:!chosen.length}),
        button(tr('删除所选','Delete selected')+' ('+chosen.length+')',()=>ui.confirmInline(
          tr('永久删除本组所选条目？数量：','Permanently delete selected entries in this group? Count: ')+chosen.length,
          tr('确认删除','Confirm deletion'),()=>apply('delete',tr('已删除所选条目','Selected entries deleted'))),false,{disabled:!chosen.length})),
      rows.length?h('div',null,rows.map(entry)):note(status==='candidate'?tr('没有待确认的建议。','No suggestions awaiting review.'):tr('暂无条目。','No entries yet.')))
  }
  return h('fieldset',{disabled:busy,'aria-busy':busy,className:'dshws-next-stack'},
    wrap('head',h('div',{className:'dshws-next-title'},h('h3',null,role.name),
      note(tr('单独发送“记住：偏好”即可确认，发送“只在这里记住：偏好”限制在本空间。推断的建议需在这里确认。只存简短条目，不要提交聊天、原稿或时间线。','Send “Remember: preference” to confirm, or “Only here, remember: preference” for this workspace only. Review inferred suggestions here. Keep entries brief; exclude chats, manuscripts and timelines.'))),
      book&&!draft&&!preview&&actions),
    busy?h('div',{role:'status'},tr('处理中…','Working…')):error?h('div',{role:'alert',className:'dshws-next-error'},error,' ',
      !preview&&button(draft?tr('放弃修改并刷新','Discard changes and refresh'):tr('重新读取','Reload'),()=>request({op:'list'}))):message&&h('div',{role:'status'},message),
    book&&(draft?h(PreferenceEditor,{...ui,draft,edit,spaces,kinds,request,revision:book.revision,cancel:()=>ui.leave(()=>{clear();edit(null)})}):
      preview?h(MatchPreview,{...ui,spaces,preview,request,clear}):
      wrap('stack',group('candidate',tr('待确认','Pending review')),group('confirmed',tr('已生效','Active')),
        book.entries.some(x=>x.status==='revoked')&&group('revoked',states.revoked))))
}

function PreferenceEditor({h,tr,wrap,button,note,field,draft,edit,spaces,kinds,request,revision,cancel}) {
  const f=(name,label,opts)=>field(name,label,draft[name],value=>edit({...draft,[name]:value}),{autoComplete:'off',...opts})
  const phrases=s=>unique(s.split('\n').map(x=>x.trim()))
  const triggers=phrases(draft.triggers),except=phrases(draft.except)
  const invalid=[triggers,except].some(xs=>xs.length>12 || xs.some(x=>x.length>80))
  const unavailable=!spaces.some(([id])=>id===draft.spaceId)
  const disabled=invalid||unavailable||!draft.text.trim()
  // Keep the original scope selected rather than silently promoting an orphaned entry to all spaces.
  const choices=unavailable?[...spaces,[draft.spaceId,draft.spaceId+tr('（不可用）',' (unavailable)')]]:spaces
  function save(status) {
    const {id,kind,text,spaceId,workspace}=draft
    const entry={...(id?{id}:{}),kind,text:text.trim(),spaceId,workspace:workspace.trim(),triggers,except,status}
    return request({op:'save',revision,entry},status==='confirmed'?tr('条目已确认','Entry confirmed'):tr('已保存为待确认','Saved for review'))
  }
  return wrap('section',h('h3',null,draft.id?tr('编辑条目','Edit entry'):tr('新增条目','Add entry')),
    wrap('grid',f('kind',tr('类型','Type'),{choices:Object.entries(kinds)}),f('spaceId',tr('适用空间','Scope'),{choices,'aria-invalid':unavailable})),
    unavailable&&h('div',{role:'alert',className:'dshws-next-error'},tr('原空间不可用。请另选适用范围，或取消编辑。','Original space unavailable. Choose a new scope or cancel.')),
    f('text',tr('条目内容 *（最多 500 字）','Entry * (up to 500 characters)'),{rows:3,maxLength:500,required:true,placeholder:tr('写下简短的规则或经验，不要粘贴对话、原稿或密钥。','Write a short rule or lesson. Exclude chats, manuscripts and secrets.')}),
    f('workspace',tr('工作目录（绝对路径，留空不限）','Working directory (absolute path; blank for any)'),{maxLength:1024}),
    wrap('grid',f('triggers',tr('触发短语（任一命中）','Include any phrase'),{rows:2,'aria-describedby':'pref-phrases'}),f('except',tr('排除短语（优先）','Exclude any phrase (takes priority)'),{rows:2,'aria-describedby':'pref-phrases'})),
    h('div',{id:'pref-phrases'},note(tr('每行一个短语，每栏最多 12 个，每个最多 80 字。留空不限制。','One phrase per line. Up to 12 per field, 80 characters each. Leave blank for no filter.')),
      invalid&&h('div',{role:'alert',className:'dshws-next-error'},tr('请减少短语数量或缩短短语。','Use fewer or shorter phrases.'))),
    wrap('actions',button(tr('取消','Cancel'),cancel),draft.status!=='confirmed'&&button(tr('保存为待确认','Save for review'),()=>save('candidate'),false,{disabled}),
      button(tr('保存并确认','Save & confirm'),()=>save('confirmed'),true,{disabled})))
}

function MatchPreview({h,tr,wrap,field,note,button,preview,spaces,request,clear}) {
  const {spaceId,workspace,terms,result}=preview
  const f=(key,label,opts)=>field('preview-'+key,label,preview[key],value=>clear({spaceId,workspace,terms,[key]:value}),{autoComplete:'off',...opts})
  return wrap('section',h('h3',null,tr('精确匹配预览','Preview matches')),
    note(tr('按空间和工作目录精确匹配，短语不区分大小写。没有测试文字时，带短语条件的条目不参与匹配。最多显示 5 条，共 1200 字。','Space and directory must match exactly. Phrases ignore case. Rules with phrase filters require sample text. Up to 5 matches and 1,200 characters total.')),
    wrap('grid',f('spaceId',tr('目标空间','Target space'),{choices:[['',tr('仅角色通用','Shared entries only')],...spaces.slice(1)]}),f('workspace',tr('工作目录（绝对路径）','Working directory (absolute path)'),{maxLength:1024})),
    f('terms',tr('测试文字（仅用于本次预览，不保存）','Sample text (preview only, not saved)'),{spellCheck:false}),
    wrap('actions',button(tr('返回条目','Back to entries'),()=>clear()),button(tr('查看匹配结果','Show matches'),()=>request({op:'preview',spaceId,workspace:workspace.trim(),terms}),true)),
    result!==undefined&&h('div',{role:'status'},result?h('pre',null,previewText(result,tr)):note(tr('没有匹配的已确认条目。','No confirmed entries match.'))))
}

const eligible=s=>!s.archived && s.enabled===true
const availability=(s,tr)=>s.archived?tr('已归档','Archived'):!s.enabled?tr('角色已停用','Roles disabled'):tr('允许角色','Roles allowed')
function Assignment(ui) {
  const {React,h,tr,wrap,button,field,check,note,run,write,data,RoleEditor,RolePreview,load,navigate,detail,open}=ui
  const [id,pick]=React.useState(data.roles[0]?.id),[selection,choose]=React.useState(null)
  const [filter,search]=React.useState(''),focus=usePageFocus(React,detail)
  const role=data.roles.find(r=>r.id===id)
  const shared=selection==='all'||(selection===null&&role?.allSpaces===true)
  const spaces=shared?data.spaces.filter(eligible).map(s=>s.id):selection??role?.spaceIds??[]
  const removed=role?.spaceIds.filter(id=>!spaces.includes(id)) || []
  useChanges(ui,!!role&&(shared!==role.allSpaces||removed.length>0||spaces.length!==role.spaceIds.length))
  if(!role)return button(tr('先创建角色','Create a role first'),()=>navigate('role-create'))
  if(detail){
    const {spaceId,preview}=detail,close=()=>open(null)
    const title=data.spaces.find(s=>s.id===spaceId)?.name || spaceId
    if(!preview)return wrap('stack',h('strong',null,title+' / '+role.name),h(RoleEditor,{data:{...data,spaceId},role,close,saved:()=>{close();return load()}}))
    return h('section',{className:'dshws-role-page dshws-next dshws-roles dshws-role-stack','data-role-detail':true,onKeyDown:e=>{if(e.key==='Escape'&&!e.defaultPrevented&&!e.isComposing){e.preventDefault();close()}}},
      wrap('head',button(tr('返回分配','Back to assignments'),close),h('h2',focus,tr('预览生效配置：','Preview settings: ')+title+' / '+role.name)),h(RolePreview,{spaceId,roleId:id}))
  }
  const options=data.roles.filter(r=>r.name.toLowerCase().includes(filter.toLowerCase()))
  const withdraw=tr('下列空间不再可选，保留原补充说明：','Hide in these workspaces and retain local notes: ')+removed.map(key=>data.spaces.find(s=>s.id===key)?.name||key).join(', ')
  const save=()=>run(async()=>{await write({action:'assign',roleId:id,allSpaces:shared,spaceIds:shared?[]:spaces},tr('已保存可见范围','Visibility saved'));choose(null)})
  return wrap('split',wrap('stack',field('search',tr('查找角色','Find a role'),filter,search,{type:'search'}),
    options.length?options.map(r=>button(r.name,()=>r!==role&&ui.leave(()=>{pick(r.id);choose(null)}),false,{key:r.id,'aria-pressed':r===role})):note(tr('没有匹配的角色。','No matching roles.'))),
    wrap('section',h('h3',focus,role.name),note(tr('勾选全部需要的空间；取消勾选将撤下角色。未分配的空间请先保存，再设置本地覆盖。','Select all target spaces. Unchecking withdraws a role. Save assignments before editing local settings.')),
      wrap('actions',check('all',tr('共享至所有已开启角色的空间（包括以后开启的空间）','Share with all enabled workspaces, including future ones'),shared,on=>choose(on?'all':[...spaces])),button(tr('还原选择','Reset selection'),()=>choose(null))),
      !data.spaces.length&&note(tr('还没有空间。请先在大厅创建空间。','Create a workspace in the hall first.')),
      data.spaces.map(s=>h('div',{className:'dshws-next-row',key:s.id},
        wrap('actions',check(s.id,s.name,spaces.includes(s.id),on=>choose(toggle(spaces,s.id,on)),{disabled:!eligible(s)&&!role.spaceIds.includes(s.id)}),note(availability(s,tr))),
        role.spaceIds.includes(s.id)&&eligible(s)&&wrap('actions',button(tr('预览生效配置','Preview settings'),()=>open({spaceId:s.id,preview:true})),
          button(tr('编辑本空间配置','Edit overrides'),()=>open({spaceId:s.id}))))),
      removed.length>0 && h('div',{className:'dshws-next-notice'},withdraw),
      wrap('actions',button(tr('保存分配','Save assignments'),()=>removed.length?ui.confirmInline(withdraw,tr('确认撤下','Confirm withdrawal'),save):save(),true))))
}

function Teams(ui) {
  const {React,h,wrap,tr,button,navigate}=ui
  const [tab,set]=React.useState('roster')
  const switchTab=next=>next!==tab&&ui.leave(()=>set(next))
  return wrap('stack',wrap('steps',button(tr('空间名单','Roster'),()=>switchTab('roster'),false,{'aria-pressed':tab==='roster'}),
    button(tr('跨空间团队模板','Team templates'),()=>switchTab('team'),false,{'aria-pressed':tab==='team'}),
    button(tr('前往团队看板','Open team board'),()=>navigate('team'))),
    h(tab==='roster'?Roster:TeamEditor,ui))
}
function Roster(ui) {
  const {React,h,data,field,tr,wrap,move,note,button,run,write,navigate}=ui
  const spaces=data.spaces.filter(eligible)
  const [spaceId,pick]=React.useState(spaces[0]?.id)
  const current=spaces.find(s=>s.id===spaceId)
  const [order,sort]=React.useState(current?.roleOrder || [])
  useChanges(ui,!!current&&JSON.stringify(order)!==JSON.stringify(current.roleOrder||[]))
  const roleName=id=>data.roles.find(r=>r.id===id)?.name || id
  if(!current)return wrap('section',note(tr('没有已开启角色的空间。请在空间详情自行切换。','No role-enabled space. Change mode in workspace details.')),button(tr('空间详情','Workspace details'),()=>navigate('details')))
  function switchSpace(id) {
    const row=spaces.find(x=>x.id===id)
    ui.leave(()=>{pick(id);sort(row.roleOrder || [])})
  }
  return wrap('section',field('spaceId',tr('工作空间','Workspace'),current.id,switchSpace,{choices:spaces.map(s=>[s.id,s.name])}),
    note(tr('只调整选择器中的排序，不自动应用角色。','This only sorts the picker. Roles are never applied automatically.')),
    order.length?h('div',null,order.map((key,i)=>h('div',{className:'dshws-next-row',key},(i+1)+'. '+roleName(key),move(order,i,sort)))):
      button(tr('先分配角色','Assign roles first'),()=>navigate('role-assign')),
    wrap('actions',button(tr('保存排序','Save order'),()=>run(()=>write({action:'roster',spaceId:current.id,roleOrder:order},tr('已保存排序','Order saved'))),true)))
}
const blankTeam=()=>({name:'',mode:'parallel',members:[],leader:'',handoff:'',summary:''})
function TeamEditor(ui) {
  const {React,h,tr,data,field,wrap,note,button,run,write,check,move,navigate}=ui
  const [team,set]=React.useState(blankTeam)
  useChanges(ui,JSON.stringify(team)!==JSON.stringify(data.teams?.find(x=>x.id===team.id) || blankTeam()))
  const update=patch=>set({...team,...patch}), members=team.members
  const spaces=data.spaces.filter(eligible)
  const roleName=m=>data.roles.find(r=>r.id===m.roleId)?.name || m.roleId || tr('未选角色','No role')
  const name=m=>m.id+' · '+(spaces.find(s=>s.id===m.spaceId)?.name || m.spaceId)+' / '+roleName(m)
  const available=id=>{
    const space=spaces.find(s=>s.id===id)
    const options=data.roles.filter(r=>r.spaceIds.includes(id))
    return options.sort((a,b)=>(space?.roleOrder||[]).indexOf(a.id)-(space?.roleOrder||[]).indexOf(b.id))
  }
  function add() {
    let n=members.length+1
    while(members.some(m=>m.id==='m'+n))n++
    const space=spaces.find(s=>!members.some(m=>m.spaceId===s.id)&&available(s.id).length)||spaces.find(s=>available(s.id).length)
    if(!space)return
    const id='m'+n,role=available(space.id)[0]
    update({leader:team.leader || id,members:[...members,{id,spaceId:space.id,roleId:role.id,duty:'',delegateTo:[]}]})
  }
  function remove(id) {
    const rest=members.filter(m=>m.id!==id).map(m=>({...m,delegateTo:m.delegateTo.filter(v=>v!==id)}))
    update({members:rest,leader:team.leader===id?rest[0]?.id || '':team.leader})
  }
  function row(m,i) {
    const patch=next=>update({members:members.map(x=>x.id===m.id?{...m,...next}:x)})
    const options=available(m.spaceId)
    const duty=options.find(r=>r.id===m.roleId)?.description
    const rows=(xs,id)=>xs.some(x=>x.id===id)?xs:[{id,name:id+tr('（不可用）',' (unavailable)')},...xs]
    return h('div',{key:m.id,className:'dshws-next-stack'},
      wrap('row',h('strong',null,name(m)),wrap('actions',move(members,i,v=>update({members:v})),button(tr('移除成员','Remove'),()=>remove(m.id)))),
      wrap('grid',field('space-'+m.id,tr('空间','Workspace'),m.spaceId,spaceId=>patch({spaceId,roleId:available(spaceId)[0]?.id || ''}),{choices:rows(spaces,m.spaceId).map(s=>[s.id,s.name])}),
        field('role-'+m.id,tr('角色','Role'),m.roleId,roleId=>patch({roleId}),{choices:rows(options,m.roleId).map(r=>[r.id,r.name || tr('请先分配角色','Assign a role first')])})),
      field('duty-'+m.id,tr('职责','Duty'),m.duty,duty=>patch({duty})),
      duty&&duty!==m.duty&&wrap('actions',button(tr('带入角色职责','Use role responsibilities'),()=>patch({duty})),note(duty)),
      members.length>1&&wrap('actions',tr('可委托给','Delegate to'),members.filter(x=>x.id!==m.id).map(x=>check(x.id,name(x),m.delegateTo.includes(x.id),on=>patch({delegateTo:toggle(m.delegateTo,x.id,on)})))))
  }
  const canAdd=spaces.some(s=>available(s.id).length>0)
  return wrap('split',wrap('stack',button(tr('新建团队模板','New template'),()=>ui.leave(()=>set(blankTeam()))),(data.teams||[]).map(x=>h('div',{key:x.id,className:'dshws-next-stack'},
      button(x.name,()=>ui.leave(()=>set(x)),false,{'aria-pressed':team.id===x.id}),
      button(tr('用已保存模板分工','Plan with saved template'),()=>navigate('team',{teamTemplate:x}))))),
    wrap('section',field('teamName',tr('团队名称 *','Team name *'),team.name,name=>update({name}),{required:true}),
      wrap('grid',field('mode',tr('执行方式','Execution'),team.mode,mode=>update({mode}),{choices:[['parallel',tr('并发','Parallel')],['sequential',tr('按名单顺序','Sequential')]]}),
        field('leader',tr('负责人','Lead'),team.leader,leader=>update({leader}),{choices:members.map(m=>[m.id,name(m)])})),
      members.map(row),canAdd?wrap('actions',button(tr('添加成员','Add member'),add)):note(tr('先向允许角色的空间分配角色，再添加成员。','Assign a role to an eligible workspace first.')),
      wrap('grid',field('handoff',tr('交接规则','Handoff'),team.handoff,handoff=>update({handoff}),{rows:3}),
        field('summary',tr('汇总规则','Summary'),team.summary,summary=>update({summary}),{rows:3})),
      note(tr('保存模板不启动空间，也不自动派发任务。请到团队看板分工与追踪。','Saving a template starts no workspace or task. Open the team board to coordinate work.')),
      wrap('actions',button(tr('保存团队模板','Save team'),()=>run(async()=>{
        if(!team.name.trim() || !members.length || members.some(m=>!m.roleId)) throw Error(tr('请填写团队名称并选择成员和角色。','Enter a name and select members and roles.'))
        const result=await write({action:'save-team',team},tr('已保存团队模板','Team saved'))
        if(result.team)set(result.team)
      }),true),team.id&&button(tr('删除团队模板','Delete team'),()=>ui.confirmInline(tr('删除团队模板：','Delete team template: ')+team.name,tr('确认删除','Confirm deletion'),()=>run(async()=>{
        await write({action:'delete-team',teamId:team.id},tr('已删除模板','Team deleted'));set(blankTeam())
      }))))))
}
