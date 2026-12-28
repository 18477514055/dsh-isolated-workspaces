// Offline component and service tests. No live profile, desktop, model or network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import React from 'react'
import { act, create } from 'react-test-renderer'
import {createRequire} from 'node:module'
import { templates, instructions } from '../lib/hall/role-plans.js'
import Doctor from '../lib/hall/doctor.client.js'
import { createDoctor } from '../lib/hall/doctor.js'
import { saveDoctorReport } from '../lib/space-doctor.js'
import Settings, { patchText } from '../lib/hall/settings.client.js'
import Updates from '../lib/hall/updates.client.js'
import Flows from '../lib/studio/flows.client.js'
import Portable from '../lib/studio/portable.client.js'

const h=React.createElement, han=/\p{Script=Han}/u
async function mount(t,Panel,api,options={}) {
  let tree
  const view=lang=>h(Panel,{React,h,api,lang,notify(){},...options})
  await act(async()=>{tree=create(view('en'))})
  t.after(()=>act(async()=>tree.unmount()))
  const all=type=>tree.root.findAllByType(type)
  const click=async text=>{
    const button=all('button').find(b=>b.children.join('')===text)
    assert.ok(button&&!button.props.disabled,`Expected enabled button: ${text}`)
    await act(async()=>{await button.props.onClick()})
  }
  const change=(el,value)=>act(async()=>{await el.props.onChange({target:{value}})})
  return {all,click,change,text:()=>JSON.stringify(tree.toJSON()),field:name=>tree.root.findByProps({name}),
    language:lang=>act(async()=>tree.update(view(lang)))}
}

test('standalone startup follows the saved locale, including the disconnected view',async()=>{
  const boot=readFileSync(new URL('../lib/hall/boot.client.js',import.meta.url),'utf8')
  for(const lang of ['en','zh']) {
    const seen=[],root={setAttribute(){},set textContent(text){seen.push(text)}}
    const document={getElementById:()=>root,documentElement:{}}
    await runInNewContext(boot,{document,window:{fetch(){}},location:{hash:''},history:{replaceState(){}},
      navigator:{language:lang==='en'?'zh-CN':'en'},localStorage:{getItem:()=>lang},sessionStorage:{getItem:()=>null}})
    assert.equal(document.documentElement.lang,lang==='en'?'en':'zh-CN')
    assert.equal(seen.length,2)
    for(const value of [document.title,...seen])assert.equal(han.test(value),lang==='zh')
    assert.match(seen[1],/--dsh-official-start/)
  }
})

test('localized built-in templates, validated draft labels, and verbatim user edits',async t=>{
  const before=structuredClone(templates)
  let factory
  const source=readFileSync(new URL('../lib/client.js',import.meta.url),'utf8')
  runInNewContext(source.replace(/return \{\s+name: PLUGIN_ID,/,'return { store, RoleLibrary,'),{
    window:{__ModuleLoader__:{load:m=>{factory=m.factory}}},console,setTimeout,clearTimeout,
    fetch:async (url,opts)=>{
      assert.equal(url,'/dsh-isolated-workspaces/roles')
      const args=JSON.parse(opts.body)
      return Response.json(args.action==='list'?{ok:true,roles:[],spaces:[],templates,revision:0}:{ok:true,role:args.role,prompt:instructions(args.role)})
    }})
  const {store,RoleLibrary}=factory(createRequire(import.meta.url));store.set({mode:'main',lang:'en'})
  const app=await mount(t,RoleLibrary,null)
  assert.doesNotMatch(app.text(),han)
  for(const name of ['Editor','Reviewer','Research analyst']) {
    await app.click(name)
    assert.equal(app.field('name').props.value,name);assert.ok(app.field('prompt').props.value)
    assert.doesNotMatch(app.text(),han)
    await app.click('Back')
  }
  await app.click('Reviewer')
  await app.change(app.field('name'),'编辑')
  assert.equal(app.field('name').props.value,'编辑')
  await app.change(app.field('method'),'Check facts');await app.change(app.field('outputStyle'),'Concise')
  const prompt='工作方法：用户自填，不作翻译'
  await app.change(app.field('prompt'),prompt);await app.click('Preview instructions')
  const preview=()=>app.all('pre')[0].children.join('')
  assert.ok(preview().includes(prompt));assert.match(preview(),/Method: /)
  assert.doesNotMatch(preview().replace(prompt,''),han)
  await act(async()=>store.set({lang:'zh'}));assert.match(preview(),/输出风格：/);assert.ok(preview().includes(prompt))
  assert.deepEqual(templates,before)
})

test('settings and updates translate backend diagnostics but not unknown messages',async t=>{
  const detail='两处入口均为 rev.5，备份与当前文件哈希匹配。'
  const app=await mount(t,Settings,async()=>({ok:true,revision:2,startup:'hall',patch:{state:'ready',details:[detail],suggestion:'桌面文件和备份已核对。启动设置在下次常规冷启动时生效。'}}))
  assert.doesNotMatch(app.text(),han);assert.match(app.text(),/rev\.5/)
  await app.language('zh');assert.ok(app.text().includes(detail))
  assert.equal(patchText('自定义消息','en'),'自定义消息')
  const update=await mount(t,Updates,async()=>({kind:'protected',blocked:'开发目录，仅支持检查。',target:'2.0.0',source:'npm',
    failures:['npm: 连接超时。 npmmirror: 连接失败或发生重定向。'],last:{outcome:'failed',error:'主端重启超时。'}}))
  assert.doesNotMatch(update.text(),han);assert.match(update.text(),/npmmirror: Connection failed/)
  await update.language('zh');assert.match(update.text(),/主端重启超时/)
})

test('doctor displays translated facts, leaving workspace names and paths verbatim',async t=>{
  const doc={reportId:'sample',scopeLabel:'全部空间 (1)',reports:[{spaceName:'Demo',spaceId:'ws-demo',runtimeState:'stopped',
    findings:[{faultId:'F-demo',severity:'error',code:'snapshot',title:'快照文件核验 1/2 · 未执行恢复',impact:'快照完整性'}],
    checks:[{code:'manifest',title:'生成清单 v3 · 2 项不同',impact:'配置生效'},{code:'roles',title:'个人角色库 · 2 项'}],
    unchecked:[{title:'未检查实时响应、实际装载与连接',impact:'运行状态'}],events:[{error:'Error · 启动超时'}]}]}
  const api=async args=>args.action==='list_reports'?{spaces:[],reports:[doc]}:doc
  const app=await mount(t,Doctor,api)
  assert.doesNotMatch(app.text(),han);assert.match(app.text(),/Snapshot files verified: 1\/2/)
  assert.match(app.text(),/All workspaces \(1\)/)
  doc.reports[0].spaceName='绑定目录存在';doc.reports[0].checks[0].file='用户目录/配置'
  await app.language('zh');assert.match(app.text(),/生成清单/)
  await app.language('en');assert.match(app.text(),/绑定目录存在/);assert.match(app.text(),/用户目录\/配置/)
})

test('all export formats use the same closed field set; local get_fault keeps original evidence',async t=>{
  const mainHome=mkdtempSync(join(tmpdir(),'hall-language-'))
  t.after(()=>rmSync(mainHome,{recursive:true,force:true}))
  const spaceId='ws-private-example', marker='LOCAL_EVIDENCE', faultId='F-1234abcd-1234'
  const file=join(mainHome,marker,'config.json')
  const row={faultId,title:`${marker} PID 42198`,detail:`${marker}:53081`,file,key:marker,error:marker,code:'runtime',severity:'error'}
  const {report}=saveDoctorReport(mainHome,{schema:2,scopeLabel:marker,savedPath:file,scope:{model:marker},reports:[{
    spaceId,spaceName:marker,runtimeState:marker,events:[{port:53081,pid:42198,user:marker}],findings:[row],
    checks:[{...row,code:marker,faultId:marker,severity:marker}],unchecked:[{...row,faultId:`F-${marker}`}]}]})
  const service=createDoctor({mainHome,externalOwner:true})
  t.after(service.dispose)
  const call=(action,args)=>service.dispatch({action,reportId:report.reportId,...args},{source:'ui'})
  for(const format of ['json','markdown','text'])for(const faultIds of [[],[faultId]]) {
    const {text}=await call('export',{format,faultIds,lang:'en'})
    for(const privateValue of [marker,spaceId,mainHome,report.reportId,'42198','53081'])assert.ok(!text.includes(privateValue))
    assert.doesNotMatch(text,han);assert.ok(text.includes(faultId))
    if(format==='json')assert.equal(JSON.parse(text).redacted,true)
  }
  const local=await call('get_fault',{faultId})
  assert.equal(local.reports[0].spaceName,marker);assert.deepEqual(local.reports[0].findings[0],row)
})

test('all seven modules localize service errors in English',async t=>{
  const failures={dashboard:'快捷键重复或无效 / Invalid or duplicate shortcut',flows:'版本已变化，请重新加载并比较后重试',
    presets:'预设库损坏，拒绝覆盖 / Invalid preset library',knowledge:'请核对来源 / Unknown source',
    subscriptions:'空间设置正在写入，请刷新重试',teams:'请为盲评选择至少两位评审并填写同一份材料',
    portable:'预检失效，请重新检查 / Review expired or changed'}
  for(const [module,message] of Object.entries(failures)) {
    const {default:Panel}=await import(`../lib/studio/${module}.client.js`)
    const app=await mount(t,Panel,async()=>{throw Error(message)})
    assert.doesNotMatch(app.text(),han,module);assert.match(app.text(),/"alert"/,module)
    await app.language('zh');assert.match(app.text(),han,module)
  }
})

test('flow extraction only translates generated defaults, never a selected excerpt',async t=>{
  const sample='材料：我的片段'
  const draft={name:'Example',description:'根据所选片段整理；请逐步校对检查点。',fields:[{key:'material',type:'text',label:'材料',required:true}],
    nodes:[{id:'step1',op:'pause',params:{prompt:sample}}]}
  const app=await mount(t,Flows,async args=>args.action==='list'?{items:[],tools:[],runs:[]}:{draft})
  assert.doesNotMatch(app.text(),han);await app.click('Draft review flow')
  assert.ok(app.text().includes(sample));assert.match(app.text(),/Review each checkpoint/)
  assert.doesNotMatch(app.text().replaceAll(sample,''),han);assert.equal(draft.fields[0].label,'材料')
})

test('plaintext migration requires a separate confirmation tied to the selected backup',async t=>{
  const downloads=[]
  const app=await mount(t,Portable,async({action,backupId})=>{
    if(action==='list')return {spaces:[{id:'ws-one',name:'Demo'}]}
    if(action==='status')return {resident:'none',state:'stopped',roots:[],records:['one','two'].map(id=>({type:'backup',at:1,bytes:32,id})),reason:'独立驻留已交接或保留锁，请先在原终端退出 / Resident handoff locked'}
    if(action==='contents')return {sections:['sessions']}
    if(action==='download'){downloads.push(backupId);throw Error('Stop before file creation')}
    throw Error(`Unexpected action ${action}`)
  })
  await app.click('Restore to new folder')
  const choose=id=>app.change(app.all('select')[1],id)
  await choose('one');await app.click('Download local backup')
  assert.match(app.text(),/entire unencrypted JSON backup/);assert.match(app.text(),/conversation history/)
  assert.doesNotMatch(app.text(),han);await app.click('Cancel')
  await app.click('Download local backup');await choose('two')
  assert.doesNotMatch(app.text(),/Confirm full backup download/);assert.deepEqual(downloads,[])
  await app.click('Download local backup');await app.click('Confirm full backup download')
  assert.deepEqual(downloads,['two'])
})
