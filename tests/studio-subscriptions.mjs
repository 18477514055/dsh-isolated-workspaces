import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import test from 'node:test'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import React from 'react'
import Renderer from 'react-test-renderer'
import Panel from '../lib/studio/subscriptions.client.js'
import { parseDocument } from 'yaml'
import { WorkspaceRegistry } from '../lib/registry.js'
import { resolveSpaceHome, workspacesDataRoot } from '../lib/paths.js'
import { scanWorkspaceEvents, resolveWorkspaceEvent } from '../lib/events-center.js'
import { createModule } from '../lib/studio/subscriptions.js'
import { residentPath } from '../lib/studio/portable-guard.js'
import { safeRemoveDir } from '../lib/fs-utils.js'

const put = (file,text) => {
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,text)
}
const get = file => fs.readFileSync(file,'utf8')
const lang = 'locale.preference', theme = 'ui-theme.mode', size = 'ui-theme.fontSize'
const source = (language='zh',mode='dark') => `- id: locale
  config: { preference: ${language}, apiKey: DO_NOT_RETURN }
- id: ui-theme
  config: { mode: ${mode}, fontSize: 18 }
- id: permission
  config: { defaultPreset: danger-full-access }
- id: other
  config: { endpoint: DO_NOT_RETURN }
`
const keep = `# <<< dsh-workspaces:managed:start >>>
- id: sandbox-policy
  config: { enabled: !!js "true" }
# <<< dsh-workspaces:managed:end >>>
- id: own
  config: { note: LOCAL_ONLY }
`
const target = (language='en',mode='light') => keep + `# <<< dsh-workspaces:app-settings:start >>>
- id: locale
  config: { preference: ${language} } # keep
- id: ui-theme
  config:
    mode: ${mode}
    dynamic: !!js "true"
# <<< dsh-workspaces:app-settings:end >>>
`

function fixture(t) {
  // CI temp directories may use /var aliases on macOS or short names on Windows.
  // Supply the canonical parent to the fixture; keep production link guards intact.
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'studio-sub-'))
  t.after(() => safeRemoveDir(mainHome))
  const installAnchor = path.join(mainHome,'install','package.json')
  put(installAnchor,'{}'); put(path.join(mainHome,'install','lib','bin.js'),'')
  const registry = new WorkspaceRegistry({mainHome})
  const env = {mainHome,registry,installAnchor,isAdvanced:id=>!!registry.get(id) && !registry.get(id).archived}
  const spaceId = 'ws-alpha'
  const main = path.join(mainHome,'profiles','desktop','cordis.patch.yml')
  put(path.join(path.dirname(main),'package.json'),'{}'); put(main,source())
  const localPath = id => path.join(resolveSpaceHome(mainHome,id),'profiles','web','cordis.patch.yml')
  for (const id of [spaceId,'ws-beta','ws-classic']) {
    const primaryDir = path.join(mainHome,'projects',id)
    fs.mkdirSync(primaryDir,{recursive:true})
    registry.create({id,name:id,primaryDir,...(id === 'ws-classic' ? {} : {experienceMode:'studio'}),
      isolationMode:id === 'ws-beta' ? 'isolated' : 'normal'})
    put(localPath(id),target())
  }
  const local = localPath(spaceId), other = localPath('ws-beta')
  const store = path.join(workspacesDataRoot(mainHome),'studio','subscriptions',spaceId+'.json')
  const start = () => { const mod = createModule(env); t.after(()=>mod.dispose()); return mod }
  const mod = start()
  const call = (action,params={},caller='ui') => mod.dispatch({spaceId,action,...params},{source:caller})
  const apply = async (action,keys,params={},caller='ui') => call(action,{revision:(await call('preview')).revision,keys,...params},caller)
  const events = () => scanWorkspaceEvents(env).events.filter(e=>e.category === 'settings-subscription')
  const decide = (event,actionId,extra={}) => resolveWorkspaceEvent({...env,fromApprovalCenter:true,spaceId,eventId:event.id,actionId,...extra})
  return {env,mainHome,registry,spaceId,main,local,other,store,mod,start,call,apply,events,decide}
}

test('default off, no writes or profile reads on idle; gate classic, archived and stale previews',async t=>{
  const {registry,spaceId,mod,call,main,local,store,events}=fixture(t)
  assert.deepEqual((await call('list')).spaces.map(s=>s.id).sort(),['ws-alpha','ws-beta','ws-classic'])
  assert.ok((await call('preview',{spaceId:'ws-classic'})).revision)
  await assert.rejects(call('preview',{spaceId:'../bad'}),/Active workspace/)
  const {revision} = await call('preview')
  put(main,'- invalid: [')
  assert.deepEqual(mod.scan(),{updates:[],errors:[]})
  put(main,source('fr'))
  assert.deepEqual(events(),[])
  await assert.rejects(call('apply',{keys:[lang],revision}),/Stale/)
  registry.setArchived(spaceId,true)
  await assert.rejects(call('preview'),/Active workspace/)
  assert.equal(fs.existsSync(store),false)
  assert.equal(get(local),target())
})

test('pick fields, keep unrelated YAML and sibling space, undo one then remainder, survive reopen',async t=>{
  const {call,apply,main,local,other,store,start,spaceId} = fixture(t)
  const r = await apply('apply',[lang,size])
  assert.equal(r.changed,2); assert.equal(r.needsReload,true)
  const after = get(local)
  assert.ok(after.startsWith(keep)); assert.ok(after.includes('# keep'))
  assert.doesNotMatch(after,/DO_NOT_RETURN|defaultPreset/)
  const doc = parseDocument(after,{logLevel:'silent'})
  assert.equal(doc.getIn([3,'config','dynamic'],true).tag,'tag:yaml.org,2002:js')
  assert.equal(doc.getIn([3,'config','mode']),'light')
  assert.equal(doc.getIn([3,'config','fontSize']),18)
  assert.equal(doc.getIn([2,'config','preference']),'zh')
  assert.equal(get(main),source()); assert.equal(get(other),target())
  const saved = await start().dispatch({action:'preview',spaceId})
  assert.doesNotMatch(JSON.stringify(saved)+get(store),/LOCAL_ONLY|DO_NOT_RETURN|defaultPreset/)
  const batchId = saved.history[0].id
  await apply('undo',[size],{batchId})
  assert.doesNotMatch(get(local),/fontSize/)
  await assert.rejects(apply('undo',[size],{batchId}),/Stale/)
  await apply('undo',[lang],{batchId})
  assert.equal((await call('preview')).items.find(i=>i.key===lang).local,'en')
  assert.ok((await call('preview')).history[0].items.every(i=>i.undone))
})

test('empty web profile in isolated mode, batch undo and late local edits protected',async t=>{
  const {call,apply,other,local}=fixture(t)
  const spaceId = 'ws-beta'
  put(other,'[]\n')
  const run = async (action,params={})=>apply(action,[lang,theme],{spaceId,revision:(await call('preview',{spaceId})).revision,...params})
  await run('apply')
  const batchId = (await call('preview',{spaceId})).history[0].id
  const saved = get(other)
  put(other,target('fr','dark'))
  await assert.rejects(run('undo',{batchId}),/Stale/)
  assert.equal(get(other),target('fr','dark'))
  put(other,saved)
  assert.equal((await run('undo',{batchId})).changed,2)
  assert.ok((await call('preview',{spaceId})).items.every(i=>i.local===null))
  assert.equal(get(local),target())
})

test('explicit follow, convergence, override, stale conflict, reject AI resolution, keep and accept through the hall',async t=>{
  const {spaceId,call,apply,main,local,other,start,mod,events,decide,registry}=fixture(t)
  await apply('subscribe',[lang])
  put(main,source('de'))
  const next = start()
  assert.equal(next.scan().updates[0].changed,1)
  assert.deepEqual(mod.scan().updates,[])
  put(local,target('fr'))
  assert.equal((await call('preview')).items.find(i=>i.key===lang).status,'override')
  put(main,source('ja'))
  assert.deepEqual(mod.scan().updates,[])
  const [first] = events()
  assert.match(first.detail,/fr.*ja/)
  await assert.rejects(decide(first,'subscription-take',{fromApprovalCenter:false}),/审批/)
  await assert.rejects(decide(first,'dismiss'),/Stale/)
  await assert.rejects(apply('apply',[lang]),/审批/)
  put(main,source('pt'))
  await assert.rejects(decide(first,'subscription-take'),/Stale/)
  await decide(events()[0],'subscription-keep')
  assert.deepEqual(events(),[])
  assert.equal(get(local),target('fr'))
  put(main,source('ru'))
  const second = events()[0]
  assert.equal((await decide(second,'subscription-take',{payload:{value:'de'}})).needsReload,true)
  await assert.rejects(decide(second,'subscription-take'),/Stale/)
  const item=(await call('preview')).items.find(i=>i.key===lang)
  assert.equal(item.local,'ru'); assert.equal(item.subscribed,true)
  assert.equal(registry.getEventHistory().filter(r=>r.spaceId===spaceId).length,2)
  await apply('unsubscribe',[lang]); put(main,source()); mod.scan()
  assert.equal((await call('preview')).items.find(i=>i.key===lang).local,'ru')
  assert.equal(get(other),target())
})

test('AI proposal persists without applying; stale approval, rejection and explicit approval are different', async t=>{
  const {apply,call,local,main,events,decide,registry,store,spaceId}=fixture(t)
  registry.update(spaceId,{experienceMode:'classic'})
  const proposal = await apply('subscribe',[theme],{source:'ui'},'ai')
  assert.equal(proposal.pending,true); assert.equal(proposal.applied,false)
  assert.equal(get(local),target()); assert.equal(events()[0].id,proposal.eventId)
  put(main,source('zh','system'))
  await assert.rejects(decide(events()[0],'subscription-approve'),/Stale/)
  await decide(events()[0],'subscription-reject')
  assert.equal(get(local),target())
  await apply('subscribe',[theme],{},'ai')
  await decide(events()[0],'subscription-approve',{actionLabel:'DO_NOT_RETURN',eventMeta:{title:'DO_NOT_RETURN'}})
  const row=(await call('preview')).items.find(i=>i.key===theme)
  assert.equal(row.local,'system'); assert.equal(row.subscribed,true)
  await apply('undo',[theme],{batchId:(await call('preview')).history[0].id},'ai')
  await decide(events()[0],'subscription-approve')
  assert.equal((await call('preview')).items.find(i=>i.key===theme).local,'light')
  assert.doesNotMatch(get(store)+JSON.stringify(registry.getEventHistory()),/DO_NOT_RETURN/)
})

test('subscriptions survive role mode; no writes during handoff, on contention or after disposal',async t=>{
  const {spaceId,mainHome,apply,local,main,mod,registry,events,call}=fixture(t)
  await apply('subscribe',[lang])
  const saved = get(local)
  put(main,source('de'))
  const lock = residentPath(mainHome,spaceId)
  put(lock,'')
  assert.deepEqual(mod.scan().errors,[spaceId])
  await assert.rejects(apply('apply',[theme]),/Resident/)
  fs.unlinkSync(lock)
  const dir = path.join(resolveSpaceHome(mainHome,spaceId),'.app-settings.lock')
  fs.mkdirSync(dir)
  await assert.rejects(apply('apply',[theme]),/刷新/)
  fs.rmdirSync(dir)
  registry.update(spaceId,{experienceMode:'classic'})
  assert.equal(get(local),saved)
  assert.equal(mod.scan().updates.length,1); assert.deepEqual(events(),[])
  assert.ok((await call('preview')).revision)
  const synced=get(local);assert.match(synced,/preference: "de"/)
  registry.update(spaceId,{experienceMode:'studio'})
  mod.dispose()
  put(main,source('fr'))
  assert.equal(mod.scan(),undefined)
  assert.equal(get(local),synced)
})

test('journal publication failure restores the original bytes and releases the lock',async t=>{
  const {apply,local,store}=fixture(t)
  const rename = fs.renameSync
  const trap = t.mock.method(fs,'renameSync',(from,to)=>{
    if (to === store) throw Error('blocked journal')
    return rename(from,to)
  })
  await assert.rejects(apply('apply',[lang,theme]),/blocked journal/)
  assert.equal(get(local),target()); assert.equal(fs.existsSync(store),false)
  trap.mock.restore()
  assert.equal((await apply('apply',[lang])).changed,1)
})

test('a subsequent equal value does not re-enable obsolete undo; a missing source does not wipe local data',async t=>{
  const {apply,call,main,local,mod}=fixture(t)
  await apply('subscribe',[lang])
  const oldest=(await call('preview')).history[0]
  put(main,source('fr')); mod.scan()
  put(main,source('zh')); mod.scan()
  const {history}=await call('preview')
  assert.equal(history.length,3); assert.equal(history[2].items[0].canUndo,false)
  await assert.rejects(apply('undo',[lang],{batchId:oldest.id}),/Stale/)
  const before=get(local)
  put(main,'[]'); mod.scan()
  assert.equal(get(local),before); assert.equal((await call('preview')).items.find(i=>i.key===lang).status,'missing')
})

test('redact malformed or unknown values; refuse unsafe keys, managed rows, duplicate rows, state and hard links',async t=>{
  const {apply,call,store,local,main,other}=fixture(t)
  put(main,source('!!js "DO_NOT_RETURN"','DO_NOT_RETURN'))
  assert.doesNotMatch(JSON.stringify(await call('preview')),/DO_NOT_RETURN|LOCAL_ONLY/)
  for (const key of [lang,theme,'permission.defaultPreset','__proto__','locale.apiKey']) await assert.rejects(apply('apply',[key]))
  put(main,source())
  put(local,target()+'- id: locale\n  config: { preference: ja }\n')
  await assert.rejects(apply('apply',[lang]),/Unsupported/)
  put(local,'# <<< dsh-workspaces:managed:start >>>\n- id: locale\n  config: { preference: ja }\n# <<< dsh-workspaces:managed:end >>>\n')
  await assert.rejects(apply('apply',[lang]),/Unsupported/)
  put(local,target()); await apply('apply',[lang]); put(store,'{"schema":1,"history":["DO_NOT_RETURN"]}')
  await assert.rejects(call('preview'),e=>/Invalid/.test(e.message) && !e.message.includes('DO_NOT_RETURN'))
  fs.unlinkSync(store); fs.unlinkSync(local); fs.linkSync(other,local)
  await assert.rejects(call('preview'),/链接/)
  assert.equal(get(other),target())
})

test('React: review before copying, undo selected item, follow and choose another space',async t=>{
  const {mod,local,main,other} = fixture(t)
  const { act,create } = Renderer
  const h = React.createElement
  let view, page
  const props = { React,h,api:args=>mod.dispatch(args,{source:'ui'}),lang:'zh',navigate:key=>{page=key} }
  await act(async()=>{view=create(h(Panel,props))})
  t.after(async()=>{await act(async()=>view.unmount())})
  const click = async text => {
    const button = view.root.findAllByType('button').find(b=>b.children.includes(text))
    assert.ok(button,text); assert.equal(button.props.disabled,false)
    await act(async()=>button.props.onClick())
  }
  const check = async label => {
    const box = view.root.findByProps({'aria-label':label})
    assert.equal(box.props.disabled,false)
    await act(async()=>box.props.onChange({target:{checked:true}}))
  }
  const select = async (i,value)=>act(async()=>view.root.findAllByType('select')[i].props.onChange({target:{value}}))
  assert.doesNotMatch(JSON.stringify(view.toJSON()),/LOCAL_ONLY|DO_NOT_RETURN/)
  await select(0,'ws-alpha')
  await check('语言'); await click('核对所选 (1)')
  assert.equal(get(local),target())
  await click('确认'); assert.match(get(local),/preference: "zh"/)
  await click('撤销此项'); await click('确认'); assert.match(get(local),/preference: "en"/)
  await select(1,'subscribe'); await check('主题模式'); await click('核对所选 (1)'); await click('确认')
  put(main,source('zh','system')); put(local,target())
  await click('刷新差异'); await click('打开审批中心'); assert.equal(page,'events')
  await select(0,'ws-beta')
  assert.equal(get(other),target()); assert.doesNotMatch(JSON.stringify(view.toJSON()),/打开审批中心/)
  await act(async()=>view.update(h(Panel,{...props,lang:'en'})))
  assert.match(JSON.stringify(view.toJSON()),/Settings and subscriptions/)
})

test('approval center component posts a valid decision with an empty payload',async t=>{
  const {env,apply,main,local,events} = fixture(t)
  await apply('subscribe',[lang]); put(main,source('ja')); put(local,target('fr'))
  const list = events()
  assert.equal(list.length,1)
  let factory, view, posted, result
  const script = get(new URL('../lib/client.js',import.meta.url))
  runInNewContext(script.replace(/return \{\s+name: PLUGIN_ID,/, 'return { store, EventsCenterView,'),{
    window:{__ModuleLoader__:{load(m){factory=m.factory}}}, console,clearTimeout,setTimeout:(...args)=>setTimeout(...args).unref(),
    async fetch(url,init){
      if (url.endsWith('/events/resolve')) {
        posted=JSON.parse(init.body)
        result=await resolveWorkspaceEvent({...env,fromApprovalCenter:true,...posted})
        return Response.json(result)
      }
      return Response.json({ok:true,spaces:[],events:[],models:[]})
    },
  })
  const { store,EventsCenterView }=factory(createRequire(import.meta.url))
  store.set({events:list})
  await Renderer.act(async()=>{view=Renderer.create(React.createElement(EventsCenterView,{}))})
  t.after(async()=>Renderer.act(async()=>view.unmount()))
  const button=view.root.findAllByType('button').find(b=>b.children.includes('采用主界面'))
  assert.ok(button)
  await Renderer.act(async()=>button.props.onClick())
  assert.deepEqual(posted.payload,{})
  assert.equal(posted.eventId,list[0].id); assert.equal(result.needsReload,true)
  assert.match(get(local),/preference: "ja"/); assert.deepEqual(events(),[])
})
