// Real client factory + React; no host, model, HTTP, or personal configuration required.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import React from 'react'
import { act, create } from 'react-test-renderer'

const require = createRequire(import.meta.url)
const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const catalog = { source:'live', defaults:{modelPreference:'a/fast',reasoningEffort:'high',presetId:'chat'},
  models:[{id:'a/fast',name:'Fast',reasoningEfforts:['low','high']},{id:'b/deep',reasoningEfforts:['max']}],
  presets:[{id:'chat',name:'Chat'}], groups:[{id:'mcp:docs'}], tools:[{id:'lookup'}],
  skills:[{id:'editor',name:'Edit',description:'Proofread drafts'}], flows:[] }
const space = { id:'ws-x', name:'编辑空间', defaultModel:'b/deep', reasoningEffort:'max', defaultPreset:'minimal',
  models:['b/deep','*'],presets:['minimal','standard'],groups:['mcp:docs','builtin:shell'],skills:['editor','reviewer'],tools:['lookup'],flows:['proof'] }
const data = { spaces:[space,{id:'ws-z',archived:true,name:'archived',skills:['archived-only']}], models:['a/fast','*'],presets:[] }

function mount(t, initial = {}, props = {}, lang = 'zh') {
  let factory, view, draft = initial
  const env = {window:{__ModuleLoader__:{load(m){factory=m.factory}}},console,clearTimeout,setTimeout:(...args)=>setTimeout(...args).unref()}
  runInNewContext(code.replace(/return \{\s+name: PLUGIN_ID,/, 'return { store, RoleResources,'),env)
  const api = factory(require)
  api.store.set({lang})
  const changes = []
  function change(key,value) {
    changes.push(key)
    draft = {...draft,[key]:value}
    render()
  }
  function render(next = {}) {
    props = {...props,...next}
    const node = React.createElement(api.RoleResources,{data,catalog,draft,change,...props})
    if (view) view.update(node)
    else view = create(node)
  }
  act(() => render())
  t.after(() => act(() => view.unmount()))
  const find = p => view.root.findByProps(typeof p === 'string' ? {name:p} : p)
  const set = (p,v) => act(() => {
    const node = find(p)
    assert.ok(!node.props.disabled,`Disabled control: ${JSON.stringify(p)}`)
    node.props.onChange({target:{value:v,checked:v}})
  })
  const click = text => act(() => {
    const node = view.root.findAllByType('button').find(x => x.children.includes(text))
    assert.ok(node && !node.props.disabled,`Missing or disabled button: ${text}`)
    node.props.onClick()
  })
  return {find,set,click,changes,draft:()=>draft,text:()=>JSON.stringify(view.toJSON()),update:next=>act(()=>render(next)),
    options:name => find(name).findAllByType('option').map(row => row.props.value)}
}

test('start: refresh and previews do not mutate the draft; apply only defaults, never role text or bindings', t => {
  const initial = {name:'校对',prompt:'保留原文',spaceIds:['ws-other'],modelPreference:'old/m',skills:'old',routes:'x/y → z/b'}
  const f = mount(t,initial,{part:'start'})
  assert.match(f.text(),/主界面实时配置/)
  assert.match(f.text(),/old\/m → a\/fast/)
  assert.equal(f.find({'data-use-main':''}).props.disabled,false)
  f.update({catalog:{...catalog,source:'snapshot'}})
  assert.match(f.text(),/主界面快照/)
  assert.deepEqual(f.changes,[])
  f.click('带入主界面默认值')
  assert.deepEqual(f.draft(),{...initial,...catalog.defaults})
  f.set('resourceSource','ws-x')
  assert.deepEqual(f.draft(),{...initial,...catalog.defaults})
  f.set('resourceSource:presetId','standard')
  f.set({name:'resourceSource:include',value:'skills'},true)
  f.click('带入空间配置')
  f.click('带入空间配置')
  assert.deepEqual(f.draft(),{...initial,modelPreference:'b/deep',reasoningEffort:'max',presetId:'standard',skills:'old, editor, reviewer'})
})

test('models: filter by name, keep unknown values and unsupported grades, edit exact routes visually', t => {
  const models = [...catalog.models,...Array.from({length:14},(_,i)=>({id:'z/other'+i}))]
  const f = mount(t,{modelPreference:'old/provider',reasoningEffort:'legacy',routes:'old/a -> old/b'},{part:'models',catalog:{...catalog,models}})
  assert.deepEqual(f.options('modelPreference').filter(x=>x==='a/fast'),['a/fast'])
  assert.ok(!f.options('modelPreference').includes('*'))
  f.set('modelPreference:search','FAST')
  assert.deepEqual(f.options('modelPreference'),['','old/provider','a/fast'])
  f.set('modelPreference','a/fast')
  assert.deepEqual(f.options('reasoningEffort'),['','legacy','low','high'])
  assert.equal(f.draft().reasoningEffort,'legacy')
  f.set('reasoningEffort','low')
  f.set('modelPreference:search','')
  f.set('modelPreference','b/deep')
  assert.deepEqual(f.options('reasoningEffort'),['','low','max'])
  f.click('添加备用路由')
  f.set('routes:1:from','a/fast')
  f.set('routes:1:to','b/deep')
  assert.equal(f.draft().routes,'old/a -> old/b\na/fast → b/deep')
  f.click('移除路由 1')
  assert.equal(f.draft().routes,'a/fast → b/deep')
  f.set('routes','bad input')
  assert.match(f.text(),/请在下方手动修正/)
  f.set('routes','new/a → new/b')
  assert.equal(f.find('routes:0:from').props.value,'new/a')
})

test('dependencies: search descriptions, deduplicate, preserve unknown IDs and merge space-only flows', t => {
  const f = mount(t,{skills:'legacy，reviewer, reviewer',presetId:'unknown'},{part:'deps'})
  assert.ok(f.options('presetId').includes('unknown'))
  assert.doesNotMatch(f.text(),/archived-only/)
  f.set('skills:search','PROOFREAD')
  f.set({name:'skills:pick',value:'editor'},true)
  assert.equal(f.draft().skills,'legacy, reviewer, editor')
  f.set('skills:search','')
  f.set({name:'skills:pick',value:'legacy'},false)
  f.set({name:'flows:pick',value:'proof'},true)
  f.set({name:'tools:pick',value:'lookup'},true)
  f.set({name:'requiredGroups:pick',value:'mcp:docs'},true)
  assert.deepEqual(f.draft(),{skills:'reviewer, editor',presetId:'unknown',flows:'proof',tools:'lookup',requiredGroups:'mcp:docs'})
})

test('override: distinguish inherited and explicit empty lists, never render route controls', t => {
  const role = {skills:['editor'],requiredGroups:['mcp:docs'],modelPreference:'a/fast',routes:[{from:'u/a',to:'u/b'}]}
  const f = mount(t,{tools:''},{override:true,role,data:{...data,spaceId:'ws-x'},catalog:{...catalog,source:'space'}},'en')
  assert.match(f.text(),/This workspace/)
  assert.doesNotMatch(f.text(),/resourceSource|Fallback routes|name":"routes/)
  assert.equal(f.find('skills:inherit').props.checked,true)
  assert.equal(f.find('tools:inherit').props.checked,false)
  assert.equal(f.find('skills').props.disabled,true)
  f.set('skills:inherit',false)
  assert.equal(f.draft().skills,'editor')
  f.set({name:'skills:pick',value:'editor'},false)
  assert.equal(f.draft().skills,'')
  f.set('skills:inherit',true)
  assert.equal(f.draft().skills,undefined)
  assert.equal(f.find('requiredGroups:inherit').props.checked,true)
  assert.deepEqual(f.changes,['skills','skills','skills'])
})

test('offline/error: retry is available, manual entries survive replacement of empty lists', t => {
  let calls=0
  const f = mount(t,{},{data:{spaces:[]},catalog:{loading:true,reload:()=>calls++}},'en')
  assert.match(f.text(),/Loading settings/)
  f.update({catalog:{source:'offline',error:'failure',reload:()=>calls++}})
  assert.match(f.text(),/Settings could not be loaded/)
  f.click('Refresh list')
  assert.equal(calls,1)
  f.set('modelPreference:manual','offline/custom')
  f.set('presetId:manual','old')
  f.set('skills','custom')
  f.update({catalog})
  assert.deepEqual(f.draft(),{modelPreference:'offline/custom',presetId:'old',skills:'custom'})
  assert.equal(f.find({name:'skills:pick',value:'custom'}).props.checked,true)
})

test('hall-side override reports actual live source; an oversized bundle cannot silently truncate', t => {
  const skills = Array.from({length:256},(_,i)=>'skill'+i)
  const f = mount(t,{skills:'legacy'},{part:'start',override:true,data:{spaceId:space.id,spaces:[{...space,skills}]}})
  assert.match(f.text(),/主界面实时配置/)
  f.set('resourceSource',space.id)
  f.set({name:'resourceSource:include',value:'skills'},true)
  assert.equal(f.find({'data-use-space':''}).props.disabled,true)
  assert.match(f.text(),/超过 256 项/)
  assert.deepEqual(f.changes,[])
})
