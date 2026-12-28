import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { preferenceAction, preferencePrompt } from '../lib/hall/preferences.js'

function fixture(t) {
  const mainHome = fs.mkdtempSync(path.join(os.tmpdir(),'dsh-pref-'))
  t.after(() => fs.rmSync(mainHome,{recursive:true,force:true}))
  const roleId = 'role-author'
  const file = path.join(mainHome,'plugin-data','dsh-isolated-workspaces','role-preferences',`rules-${roleId}.json`)
  const act = (plan, ctx) => preferenceAction({mainHome,roleId,...ctx,plan})
  const save = (entry,ctx) => act({op:'save',revision:act(undefined,ctx).revision,entry:{kind:'preference',...entry}},ctx)
  const prompt = ctx => preferencePrompt({mainHome,roleId,...ctx})
  return {mainHome,file,act,save,prompt}
}

test('manual review, edit, revoke and restore: independent role revision, no implicit data capture', t => {
  const {mainHome,file,act,save,prompt} = fixture(t)
  assert.deepEqual(act(),{ok:true,revision:0,entries:[]})
  assert.equal(prompt({terms:'不存储的用户输入'}),'')
  assert.deepEqual(fs.readdirSync(mainHome),[])
  const initial = save({text:'先列结论',draft:'不存储的稿件',history:['不存储的对话'],time:1,vector:[1,2]})
  const entry = initial.entries[0]
  assert.equal(entry.status,'candidate')
  assert.equal(prompt(),'')
  assert.throws(() => act({op:'save',entry}),/刷新/)
  assert.throws(() => act({op:'save',entry,revision:0}),/刷新/)
  assert.equal(save({...entry,status:'confirmed'}).revision,2)
  assert.match(prompt(),/偏好：先列结论/)
  assert.equal(prompt({roleId:'role-other'}),'')
  assert.equal(act(undefined,{roleId:'role-other'}).revision,0)
  const edited = save({...entry,status:'confirmed',text:'先列证据'}).entries[0]
  assert.equal(edited.id,entry.id)
  assert.doesNotMatch(prompt(),/先列结论/)
  assert.equal(act({op:'revoke',id:entry.id,revision:3}).entries[0].status,'revoked')
  assert.equal(prompt(),'')
  assert.throws(() => save({text:edited.text}),/相同条目/)
  save(edited)
  assert.match(prompt({terms:'不存储的用户输入'}),/先列证据/)
  const raw = fs.readFileSync(file,'utf8')
  assert.doesNotMatch(raw,/不存储|先列结论|time|vector|history|draft/)
  assert.deepEqual(Object.keys(JSON.parse(raw)).sort(),['entries','revision','roleId','schema'])
})

test('scoped management cannot override space, cwd, status or update an existing rule', t => {
  const {act,save,prompt} = fixture(t)
  const scope = {spaceId:'ws-a',workspace:'D:\\Work',scoped:true}
  save({text:'通用',status:'confirmed'})
  save({text:'乙专属',status:'confirmed',spaceId:'ws-b'})
  save({text:'另一个项目',status:'confirmed',workspace:'D:/Work/two',spaceId:'ws-a'})
  const candidate = save({text:'甲项目',spaceId:'ws-a',workspace:'d:/work/'},scope)
  const entry = act().entries.find(e=>e.text==='甲项目')
  assert.deepEqual(candidate.entries.map(e=>e.text),['通用'])
  assert.equal(entry.spaceId,'ws-a')
  assert.equal(entry.status,'candidate')
  assert.doesNotMatch(prompt(scope),/乙专属|另一个项目|甲项目/)
  assert.doesNotMatch(JSON.stringify(act({op:'list'},scope)),/乙专属|另一个项目|甲项目/)
  assert.throws(() => act({op:'list'},{scoped:true}),/本空间/)
  assert.throws(() => act({op:'preview',spaceId:'ws-b'},scope),/本空间/)
  assert.throws(() => act({op:'preview',workspace:'D:/Work/two'},scope),/工作区/)
  assert.throws(() => save({text:'越界',workspace:'D:/Work/two'},scope),/工作区/)
  assert.throws(() => save({text:'缺目录',workspace:'D:/Work'},{...scope,workspace:''}),/工作区/)
  for (const patch of [{spaceId:'ws-b'},{status:'confirmed'},{status:'revoked'},{id:entry.id}]) {
    assert.throws(() => save({text:'禁止',...patch},scope),/候选/)
  }
  assert.throws(() => act({op:'revoke',id:entry.id,revision:4},scope),/候选/)
  assert.equal(act().revision,4)
  save({...entry,status:'confirmed'})
  assert.match(prompt(scope),/甲项目/)
  assert.equal(act({op:'preview'},scope).preview,prompt(scope))
  assert.doesNotMatch(prompt({...scope,spaceId:'ws-b'}),/甲项目/)
})

test('literal positive or negative phrases, exact cwd, missing context and stable deduplication', t => {
  const {file,act,save,prompt} = fixture(t)
  const r = {kind:'experience',text:'只做批注',workspace:'/Project/one',triggers:['审稿','A+B','a+b'],except:['改写','翻译'],status:'confirmed'}
  save(r)
  assert.equal(save({...r,triggers:['A+B','审稿'],except:['翻译','改写'],workspace:'/Project/one/'}).revision,1)
  const before = fs.readFileSync(file,'utf8')
  const ctx = {workspace:'/Project/one',terms:'本轮 a+B'}
  assert.match(prompt(ctx),/经验：只做批注/)
  assert.match(prompt({...ctx,terms:'请审稿'}),/只做批注/)
  for (const terms of ['',undefined,'AAAB','请审稿并翻译','改写 A+b']) assert.equal(prompt({...ctx,terms}),'')
  for (const workspace of ['',undefined,'/project/one','/Project/one/sub','/Project/one2']) assert.equal(prompt({...ctx,workspace}),'')
  assert.equal(act({op:'preview',...ctx}).preview,prompt(ctx))
  assert.equal(fs.readFileSync(file,'utf8'),before)
  save({text:'排除条件',except:['续写'],status:'confirmed'})
  assert.equal(prompt(),'')
  assert.equal(prompt({terms:'续写'}),'')
  assert.match(prompt({terms:'校对'}),/排除条件/)
})

test('shared preferences precede local additions; no duplicate lines, partial rules or unbounded prompts', t => {
  const {save,prompt} = fixture(t)
  const ctx = {spaceId:'ws-a',workspace:'/docs',terms:'审稿并校对'}
  const add = (text,fields) => save({text,status:'confirmed',...fields})
  for (let n=0; n<7; n++) add(`通用${n}`)
  add('空间',{spaceId:ctx.spaceId})
  add('项目',{workspace:ctx.workspace})
  add('精确',{workspace:ctx.workspace,spaceId:ctx.spaceId,triggers:['审稿']})
  add('精确',{triggers:['审稿并校对']})
  add('最长短语',{workspace:ctx.workspace,spaceId:ctx.spaceId,triggers:['审稿并校对']})
  const lines = prompt(ctx).split('\n').slice(1)
  assert.deepEqual(lines,['- 偏好：项目','- 偏好：精确','- 偏好：通用0','- 偏好：通用1','- 偏好：通用2'])
  for (let n=0; n<3; n++) add('长'.repeat(499)+n,{workspace:'/docs',triggers:['限长']})
  const capped = prompt({...ctx,terms:'限长'})
  assert.ok(capped.length <= 1200)
  assert.equal((capped.match(/长/g)||[]).length,998)
})

test('invalid inputs, another writer, hard links and malformed files fail without clobbering data', t => {
  const {file,act,save,prompt} = fixture(t)
  for (const patch of [{text:''},{text:'字'.repeat(501)},{kind:'memory'},{status:'active'},{workspace:'../path'},
    {triggers:[' ']},{except:Array(13).fill('词')},{triggers:['字'.repeat(81)]},{text:'password: fixture'},{spaceId:'../ws'}]) {
    assert.throws(() => save({text:'合法',...patch}))
  }
  assert.throws(() => act({}, {roleId:'../other'}))
  assert.equal(fs.existsSync(file),false)
  save({text:'原件',status:'confirmed'})
  const original = fs.readFileSync(file,'utf8')
  fs.writeFileSync(file+'.lock','busy')
  assert.throws(() => save({text:'冲突'}),/正在写入/)
  fs.unlinkSync(file+'.lock')
  fs.linkSync(file,file+'.copy')
  assert.throws(() => save({text:'链接'}),/链接/)
  assert.equal(prompt(),'')
  fs.unlinkSync(file+'.copy')
  assert.equal(fs.readFileSync(file,'utf8'),original)
  for (const raw of ['{', original.replace('role-author','role-other'), original.replace('"workspace": "",','')]) {
    fs.writeFileSync(file,raw)
    assert.throws(() => act({op:'save',entry:{kind:'preference',text:'新'},revision:1}),/保留原件/)
    assert.equal(prompt(),'')
    assert.equal(fs.readFileSync(file,'utf8'),raw)
    assert.equal(fs.existsSync(file+'.lock'),false)
  }
})
