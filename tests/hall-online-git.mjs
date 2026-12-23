import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { searchGithub, previewGithub, downloadGithub } from '../lib/online-git.js'
import { privateSkill, matchesGithubSkill, skillDigest } from '../lib/private-skill.js'
import { safeRemoveDir, shortHash } from '../lib/fs-utils.js'

const source = 'fixture-lab/public', version = 'a'.repeat(40), folder = 'skills/alpha'
const content = '---\nname: demo-skill\ndescription: A sample skill\n---\nPrivate fixture body\n'
const code = 'throw Error("JS fixture must not execute")'
const resources = {'assets/raw #1.bin':Buffer.from([0,255,1]), 'scripts/a.mjs':Buffer.from(code), 'scripts/empty':Buffer.alloc(0)}
const input = {kind:'skill',source,path:folder}
function row(path, data) {
  const bytes = Buffer.from(data), size = bytes.length
  return {path, type:'blob', mode:'100644', size, sha:createHash('sha1').update(`blob ${size}\0`).update(bytes).digest('hex')}
}

function fixture(t) {
  const files = new Map([['other/SKILL.md',content],['tools/demo.mjs',code],[folder + '/SKILL.md', content],
    ...Object.entries(resources).map(([key, bytes]) => [folder + '/' + key, bytes])])
  const api = `https://api.github.com/repos/${source}/`, raw = `https://raw.githubusercontent.com/${source}/${version}/`
  const calls = [], tree = [...files].map(([key, bytes]) => row(key, bytes))
  const data = {truncated:false, tree}, head = {sha:version}
  t.mock.method(globalThis,'fetch',async url => {
    calls.push(url)
    if (['HEAD','main','feature/x'].some(s => url === api + 'commits/' + s)) return Response.json(head)
    if (url === api + `git/trees/${head.sha}?recursive=1` || url === api + `git/trees/${version}?recursive=1`) return Response.json(data)
    const key = decodeURIComponent(url.slice(raw.length))
    if ((url.startsWith(raw) || url.startsWith(raw.replace(version,head.sha))) && files.has(key)) return new Response(files.get(key))
    return new Response('fixture secret',{status:404})
  })
  return {files,calls,tree,data,head,api,raw}
}

test('GitHub: multi-skill discovery, pinned preview, only selected subtree, binary and empty files', async t => {
  const {calls,head,raw} = fixture(t)
  const list = await searchGithub({kind:'skill',source})
  const zip=await searchGithub({kind:'skill',source:`https://github.com/${source}/archive/refs/heads/main.zip`})
  assert.deepEqual(zip.items.map(i=>i.path),list.items.map(i=>i.path))
  assert.deepEqual(list.items.map(i=>i.path),['other',folder])
  assert.equal(list.more,false)
  await assert.rejects(previewGithub({kind:'skill',source}),/exactly one/)
  const found = await searchGithub({kind:'skill',source:`https://github.com/${source}/tree/main/skills`,query:'ALPHA'})
  assert.equal(found.items.length,1)
  assert.equal(calls.filter(url=>url.startsWith(raw)).length,0)
  const preview = await previewGithub({kind:'skill',...found.items[0]})
  assert.equal(preview.name,'demo-skill')
  assert.equal(preview.ref,'main')
  assert.equal(preview.version,version)
  assert.equal(preview.fileCount,4)
  assert.equal(JSON.stringify(preview).includes('fixture body'),false)
  assert.deepEqual(calls.filter(url=>url.startsWith(raw)),[raw + folder + '/SKILL.md'])
  head.sha = 'b'.repeat(40) // Moving a branch after approval never changes the download.
  const downloaded = await downloadGithub(JSON.parse(JSON.stringify(preview)))
  assert.equal(downloaded.content,content)
  assert.deepEqual({...downloaded.resources},resources)
  assert.ok(calls.includes(raw + folder + '/assets/raw%20%231.bin'))
  assert.ok(calls.filter(url=>url.startsWith(raw)).every(url=>url.startsWith(raw + folder + '/')))
})

test('GitHub: root skill, direct file links, JS search pagination and no evaluation', async t => {
  const {tree,files,raw,calls} = fixture(t)
  const args = {kind:'local_tool', source:`https://github.com/${source}/blob/feature/x/tools/demo.mjs`,version:'feature/x'}
  const plan = await previewGithub(args)
  assert.equal(plan.name,'spacejs_demo')
  assert.equal(plan.path,'tools/demo.mjs')
  assert.equal(calls.filter(url=>url.startsWith(raw)).length,0)
  assert.deepEqual(await downloadGithub(plan),{code})
  assert.deepEqual(await downloadGithub(await previewGithub({kind:'local_tool',source:raw + plan.path})),{code})
  await assert.rejects(previewGithub({...args,name:'read'}),/spacejs_/)
  tree.push(...Array.from({length:20},(_,i)=>row(`tools/extra-${i}.js`,code)))
  const query = {kind:'local_tool',source,path:'tools'}
  assert.equal((await searchGithub(query)).more,true)
  assert.equal((await searchGithub({...query,page:2})).items.length,1)
  tree.splice(0,tree.length,row('SKILL.md',content)); files.set('SKILL.md',content)
  const single = await previewGithub({kind:'skill',source:`https://github.com/${source}/blob/main/SKILL.md`})
  assert.equal(single.path,'')
  assert.equal((await downloadGithub(single)).content,content)
})

test('GitHub: invalid paths, credentials, segments and ref rejected before network', async t => {
  const {calls} = fixture(t)
  for (const value of ['https://example.org/a/b','http://github.com/a/b','https://u:p@github.com/a/b','https://github.com:444/a/b',
    'https://github.com/a/b/tree/main/../x','https://github.com/a/b/tree/main/%2E%2E/x','https://github.com/a/b/tree/main/a%2fb',
    'https://github.com/a/b?key=fixture-secret','https://raw.githubusercontent.com/a/b/%ZZ/file','foo/../xxx']) {
    await assert.rejects(previewGithub({kind:'skill',source:value}),e=>e.message.includes('GitHub') && !e.message.includes('fixture-secret'))
  }
  for (const path of ['/x','a/../b','a\\b','a/.git/config','a:b','a/CON.txt','a\0b']) await assert.rejects(previewGithub({...input,path}))
  for (const version of ['../bad','a?x','refs/../HEAD','bad#tag']) await assert.rejects(previewGithub({...input,version}))
  assert.deepEqual(calls,[])
})

test('GitHub: reject partial tree, submodule, symlink, changed files, stale manifest and limits', async t => {
  const {tree,files,data,calls,raw} = fixture(t)
  data.truncated = true
  await assert.rejects(previewGithub(input),/Incomplete/)
  data.truncated = false
  for (const entry of [{mode:'120000'},{mode:'160000',type:'commit'},{size:4*1024*1024+1},{path:folder+'/../escape'},
    {path:folder+'/ASSETS/new'},{path:folder+'/nested/SKILL.md'},{path:folder+'/.dsh-workspace-skill-v1'}]) {
    tree.push({...row(folder+'/extra','demo'),...entry})
    await assert.rejects(previewGithub(input))
    tree.pop()
  }
  assert.equal(calls.filter(url=>url.startsWith(raw)).length,0)
  const plan = await previewGithub(input)
  await assert.rejects(downloadGithub({...plan,integrity:'changed'}),/verification/)
  tree.push(row(folder+'/extra','demo'))
  await assert.rejects(downloadGithub(plan),/verification/)
  tree.pop()
  files.set(folder+'/assets/raw #1.bin',Buffer.from([3,2,1]))
  await assert.rejects(downloadGithub(plan),/verification/)
  await assert.rejects(downloadGithub(plan,{signal:AbortSignal.abort()}))
})

function home(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'online-skill-'))
  t.after(()=>safeRemoveDir(root))
  const spaceHome = path.join(root,'space'), name = 'demo-skill'
  fs.mkdirSync(spaceHome)
  const env = {policy:{spaceHome,primaryDir:root}}, dir = path.join(spaceHome,'.agents','skills',name)
  const add = {action:'install',kind:'skill',name,content,resources}
  return {root,dir,name,add,run:args=>privateSkill(env,args),matches:args=>matchesGithubSkill(env,name,args)}
}

test('skill: release and recover exact managed tree, no replacement or deletion of edited/linked resources', async t => {
  const {root,dir,name,add,run,matches} = home(t), remove = {action:'remove',name}
  assert.equal(matches(add),false)
  await run(add)
  await assert.rejects(run(add),/already exists/)
  assert.equal(matches(add),true)
  assert.equal(matches({...add,resources:{}}),false)
  assert.equal(matches({...add,content:content+'foo'}),false)
  const file = path.join(dir,'assets/raw #1.bin')
  assert.deepEqual(fs.readFileSync(file),resources['assets/raw #1.bin'])
  fs.writeFileSync(file,'modified')
  assert.equal(matches(add),false)
  await assert.rejects(run(remove),/Unsafe/)
  assert.equal(fs.readFileSync(file,'utf8'),'modified')
  fs.writeFileSync(file,resources['assets/raw #1.bin'])
  const hard = path.join(root,'link')
  fs.linkSync(file,hard)
  await assert.rejects(run(remove),/Unsafe/)
  fs.unlinkSync(hard)
  const sub = path.join(dir,'assets'), outside = path.join(root,'external')
  fs.renameSync(sub,outside); fs.symlinkSync(outside,sub,'junction')
  await assert.rejects(run(remove),/Unsafe/)
  assert.deepEqual(fs.readFileSync(path.join(outside,'raw #1.bin')),resources['assets/raw #1.bin'])
  fs.unlinkSync(sub); fs.renameSync(outside,sub)
  const empty = path.join(dir,'extra')
  fs.mkdirSync(empty)
  await assert.rejects(run(remove),/Unsafe/)
  fs.rmdirSync(empty)
  assert.equal(matches(add),true)
  await run(remove)
  assert.equal(fs.existsSync(dir),false)
  await run({...add,resources:{}})
  assert.equal(skillDigest(content,{}),shortHash(content,64))
  assert.equal(matches({content}),true)
  await run(remove)
})

test('skill: reject hostile resources before publishing; clean up after a failed rename', async t => {
  const {dir,run,add} = home(t)
  const value = Buffer.from('data')
  for (const key of ['../x','/root','file:stream','x\\y','Lpt1.ini','.git/config','hidden/Skill.md','SKILL.md','.dsh-workspace-skill-v1','x./y']) {
    await assert.rejects(run({...add,resources:{[key]:value}}),/Unsafe/)
  }
  for (const map of [{'a':value,'A':value},{'a/b':value,'a':value},{'a':value,'A/z':value},{'b':'text'},[]]) {
    await assert.rejects(run({...add,resources:map}),/Unsafe/)
  }
  const large = Buffer.alloc(4*1024*1024)
  assert.throws(()=>skillDigest(content,{a:large,b:large,c:large,d:large,e:value}),/exceed/)
  assert.throws(()=>skillDigest(content,Object.fromEntries(Array.from({length:257},(_,i)=>[String(i),value]))),/exceed/)
  const stub = t.mock.method(fs,'renameSync',()=>{throw Error('sensitive path')})
  await assert.rejects(run(add),e=>!e.message.includes('sensitive path'))
  stub.mock.restore()
  assert.equal(fs.existsSync(dir),false)
  assert.deepEqual(fs.readdirSync(path.dirname(path.dirname(dir))),['skills'])
})

test('online stack: binary skill update, cold reopen, rollback, disable, enable and remove without network on restore', async t => {
  const {calls,head,files,tree} = fixture(t)
  const {createOnlineAssets} = await import('../lib/online-assets.js')
  const deps = Object.assign({}, ...await Promise.all([import('../lib/online-git.js'),import('../lib/online-store.js'),import('../lib/private-skill.js')]))
  const mainHome = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'online-skill-flow-'))
  t.after(()=>safeRemoveDir(mainHome))
  const spaceId = 'alpha', spaceHome = path.join(mainHome,'workspaces',spaceId)
  fs.mkdirSync(spaceHome,{recursive:true})
  const env = {policy:{spaceId,mainHome,spaceHome,primaryDir:mainHome,getSpaceRecord:()=>({id:spaceId})}}
  const open = () => createOnlineAssets(env,async()=>deps)
  let run = open()
  t.after(()=>run.dispose())
  const {token,preview} = await run({...input,action:'preview'})
  const {kind,name} = preview
  const receipt = await run({action:'install',kind,token})
  assert.equal(receipt.items[0].state,'saved')
  assert.ok(matchesGithubSkill(env,name,{content,resources}))
  head.sha = 'b'.repeat(40)
  const key = 'assets/raw #1.bin', bytes = Buffer.from([7,8,9]), file = folder+'/'+key
  files.set(file,bytes)
  Object.assign(tree.find(entry=>entry.path===file),row(file,bytes))
  const update = await run({kind,name,action:'preview',update:true})
  assert.equal(update.preview.version,head.sha)
  await run({kind,action:'update',token:update.token})
  assert.ok(matchesGithubSkill(env,name,{content,resources:{...resources,[key]:bytes}}))
  const reads = calls.length
  run.dispose(); run = open()
  assert.equal((await run({kind,action:'list'})).items[0].name,name)
  await run({kind,name,action:'rollback'})
  assert.ok(matchesGithubSkill(env,name,{content,resources}))
  await run({kind,name,action:'disable'})
  assert.ok(!matchesGithubSkill(env,name,{content,resources}))
  await run({kind,name,action:'enable'})
  assert.ok(matchesGithubSkill(env,name,{content,resources}))
  assert.deepEqual((await run({kind,name,action:'remove'})).items,[])
  assert.equal(calls.length,reads)
})
