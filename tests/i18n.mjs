import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {createRequire} from 'node:module'
import React from 'react'
import {act,create} from 'react-test-renderer'
import {parse} from 'acorn'
const require=createRequire(import.meta.url)
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
const code=read('lib/client.js')
function fixture(locale='en-US',saved=null) {
  let factory,stored=saved,events=[]
  const window={__ModuleLoader__:{load(m){factory=m.factory}},__DSH_INDEPENDENT_HALL__:true,
    localStorage:{getItem:()=>stored,setItem:(k,v)=>{stored=v}},CustomEvent:class{constructor(type,{detail}){this.type=type;this.detail=detail}},dispatchEvent:e=>events.push(e)}
  const document={documentElement:{}}
  const sandbox={window,document,navigator:{language:locale},console,setTimeout:(...args)=>setTimeout(...args).unref(),clearTimeout,
    fetch:async()=>Response.json({ok:true,spaces:[],models:[],events:[],templates:[]})}
  runInNewContext(code.replace(/return \{\s+name: PLUGIN_ID,/, 'return {store,I18N,WorkspaceHallMain,SpaceSettingsPanel,changeLanguage,feedback,localizeFeedback,'),sandbox)
  return {...factory(require),window,document,events,stored:()=>stored}
}
test('English and Chinese dictionaries match; no new one-language literals in the main UI',()=>{
  const {I18N}=fixture()
  const compare=(zh,en)=>{
    assert.deepEqual(Object.keys(zh).sort(),Object.keys(en).sort())
    for(const k of Object.keys(zh)) if(typeof zh[k]==='object')compare(zh[k],en[k]);else {assert.ok(en[k]);assert.doesNotMatch(en[k],/\p{Script=Han}/u)}
  }
  compare(I18N.zh,I18N.en);compare(...['zh','en'].map(k=>JSON.parse(read('locale/'+k+'.json'))))
  const misses=[]
  function visit(node,parent) {
    if(!node || typeof node!=='object')return
    if(node.type==='VariableDeclarator' && ['I18N','serviceMessages','servicePatterns'].includes(node.id.name))return
    if(node.type==='CallExpression'&&['tr','roleText'].includes(node.callee.name)){visit(node.arguments[1],node);return}
    // Data-driven translations: validate the neighbouring English label rather
    // than excluding the table (which could hide a genuinely missing string).
    if(node.type==='ObjectExpression' && node.properties.some(p=>p.key?.name==='zh')){
      const en=node.properties.find(p=>p.key?.name==='en')?.value?.value
      assert.equal(typeof en,'string');assert.ok(en.trim());assert.doesNotMatch(en,/\p{Script=Han}/u)
      for(const p of node.properties)if(p.key?.name!=='zh')visit(p,node)
      return
    }
    if(node.type==='ArrayExpression'&&[2,3].includes(node.elements.length)){
      const i=node.elements.length-2,zh=node.elements[i]?.value,en=node.elements[i+1]?.value
      if(typeof zh==='string'&&/\p{Script=Han}/u.test(zh)&&typeof en==='string'&&/[a-z]/i.test(en)){
        assert.doesNotMatch(en,/\p{Script=Han}/u);if(i)visit(node.elements[0],node);return
      }
    }
    if(node.type==='Literal' && typeof node.value==='string' && /\p{Script=Han}/u.test(node.value) &&
      node.value!=='中文' && !(parent?.type==='Property' && parent.key===node) && parent?.type!=='BinaryExpression')misses.push(node.loc.start.line)
    for(const [k,v] of Object.entries(node))if(k!=='loc')visit(v,node)
  }
  visit(parse(code,{ecmaVersion:'latest',locations:true}));assert.deepEqual(misses,[])
})
test('language changes persist, update both views and the hub, and preserve user text',async t=>{
  const f=fixture('en-GB','zh');assert.equal(f.store.state.lang,'zh')
  assert.equal(fixture('en-US').store.state.lang,'en');assert.equal(fixture('zh-Hans').store.state.lang,'zh')
  let view;t.after(()=>act(async()=>view?.unmount()))
  const toggle=()=>act(async()=>view.root.findByProps({'data-ws-language':f.store.state.lang}).props.onClick())
  await act(async()=>{view=create(React.createElement(f.WorkspaceHallMain))})
  await toggle();assert.equal(f.stored(),'en');assert.equal(f.document.documentElement.lang,'en');assert.equal(f.events[0].detail,'en')
  assert.equal(f.feedback('空间「文档」上次运行异常退出'),'文档 stopped unexpectedly')
  assert.equal(f.feedback('批准同步并订阅'),'Approve: Sync and subscribe')
  assert.equal(f.feedback('插件生成的原文'),'插件生成的原文')
  const data={role:{name:'保留',prompt:'空间不存在'},conflicts:['技能 audit 未启用，相关步骤不可用'],pending:[{reason:'空间已归档'}]}
  f.localizeFeedback('/roles',data);assert.equal(data.role.prompt,'空间不存在');assert.equal(data.role.name,'保留')
  assert.match(data.conflicts[0],/Skill audit/);assert.equal(data.pending[0].reason,'Workspace archived')
  await act(async()=>{view.update(React.createElement(f.SpaceSettingsPanel))})
  assert.equal(view.root.findAllByProps({'data-ws-language':'en'}).length,0)
  await act(async()=>f.changeLanguage('zh'));assert.equal(f.stored(),'zh');assert.equal(f.feedback('批准同步并订阅'),'批准同步并订阅')
  assert.equal(f.events.at(-1).detail,'zh');assert.equal(f.document.documentElement.lang,'zh-CN')
})
