import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeRemoveDir } from '../lib/fs-utils.js'
import { importCorePackage } from '../lib/paths.js'
import { privateSkill } from '../lib/private-skill.js'
import { installSkillsGuard } from '../lib/skills-guard.js'

const name = 'review-notes'
const content = `---\r\nname: ${name}\r\ndescription: Check notes\r\n---\r\n\r\nOnly space A\r\n`
const add = { action:'install', name, content }, remove = { action:'remove', name }, list = { action:'list' }
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'private-skill-'))
  t.after(() => safeRemoveDir(root))
  for (const key of ['HOME','USERPROFILE']) {
    const old = process.env[key]
    process.env[key] = root
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
  }
  const mainHome = path.join(root,'main'), spaceHome = path.join(mainHome,'workspaces','alpha')
  const primaryDir = path.join(root,'project'), dir = path.join(spaceHome,'.agents','skills',name)
  const file = path.join(dir,'SKILL.md'), other = path.join(mainHome,'workspaces','beta')
  for (const folder of [spaceHome,other,primaryDir]) fs.mkdirSync(folder,{recursive:true})
  const record = { allowedSkills:[] }
  const policy = { spaceHome, mainHome, spaceId:'alpha', primaryDir, getSpaceRecord:()=>record }
  const row = { name, source:'user-agents', provider:'filesystem', resourceBase:{kind:'directory',path:dir},path:file }
  const service = {
    list:()=>fs.existsSync(file) ? [row] : [],
    get:()=>({ ...row, content:'Only space A' }),
  }
  const ctx = { skills:service }, skillsGuard = installSkillsGuard({ctx,...policy})
  t.after(()=>skillsGuard.dispose())
  const env = {policy,ctx,skillsGuard}
  return {root,dir,file,other,record,policy,env,service,row,run:args=>privateSkill(env,args)}
}

test('install/list/remove: metadata only, no main projection, no other space, no duplicate or implicit replace', async t => {
  const { run, record, policy, file, other, service } = fixture(t)
  assert.deepEqual((await run(list)).items,[])
  assert.ok(!fs.existsSync(path.join(policy.spaceHome,'.agents')))
  const result = await run(add)
  assert.deepEqual(result,{ok:true,items:[{name,description:'Check notes',state:'loaded',removable:true}],needsReload:false})
  assert.equal(fs.readFileSync(file,'utf8'),content)
  assert.deepEqual(await run(list), result)
  assert.equal(service.get(name).content,'Only space A')
  await assert.rejects(run({...add,replace:true}), /already exists/)
  assert.deepEqual((await run(remove)).items,[])
  assert.equal(service.get(name),undefined)
  assert.equal(fs.existsSync(file),false)
  assert.deepEqual(record,{allowedSkills:[]})
  assert.deepEqual(fs.readdirSync(other),[])
  assert.deepEqual(fs.readdirSync(policy.mainHome),['workspaces'])
  assert.deepEqual(fs.readdirSync(policy.spaceHome),['.agents'])
})

test('invalid name, frontmatter, body and invocation policy rejected before writes', async t => {
  const {run,policy} = fixture(t)
  for (const id of ['computer-use','dsh-workspace-guide','../escape','a:b','NUL','com1','con','a--b','a'.repeat(65)]) {
    await assert.rejects(run({...add,name:id,content:content.replace(name,id)}),/reserved/)
  }
  for (const text of [undefined,'body',content.replace(name,'other'),content.replace('Check notes',''),content.replace('Only space A',''),
    content.replace('description:', 'name: duplicate\ndescription:'),content.replace('Check notes','[invalid'),content+'x'.repeat(131072),
    content.replace('description:', 'disable-model-invocation: 12\ndescription:'),content.replace('description:','userInvocable: true\ndescription:')]) {
    await assert.rejects(run({...add,content:text}), /Invalid SKILL/)
  }
  assert.deepEqual(fs.readdirSync(policy.spaceHome),[])
})

test('metadata does not publish private paths or authorization strings, safe mode is read-only', async t => {
  const {run,policy} = fixture(t)
  for (const description of ['Open /private/location/file', 'Bearer sample-value', 'api_key=example']) {
    const result = await run({...add,content:content.replace('Check notes',description)})
    assert.equal(result.items[0].description,'')
    policy.safeMode = true
    assert.equal((await run(list)).items[0].removable,false)
    await assert.rejects(run(remove),/read only/)
    policy.safeMode = false
    await run(remove)
  }
})

test('preserve unmanaged and modified files; fail closed on directory redirection and hard links', async t => {
  const { run,policy,dir,file,other,service } = fixture(t)
  const agents = path.join(policy.spaceHome,'.agents')
  fs.symlinkSync(other,agents,'junction')
  await assert.rejects(run(add),/Unsafe/)
  await assert.rejects(run(list),/Unsafe/)
  assert.deepEqual(fs.readdirSync(other),[])
  fs.unlinkSync(agents)
  fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(file,content)
  assert.equal((await run(list)).items[0].removable,false)
  await assert.rejects(run(remove),/Unsafe/)
  assert.equal(fs.readFileSync(file,'utf8'),content)
  safeRemoveDir(dir)
  await run(add)
  const hard = path.join(other,'keep')
  fs.linkSync(file,hard)
  await assert.rejects(run(remove),/Unsafe/)
  assert.equal((await run(list)).items[0].state,'error')
  fs.unlinkSync(hard)
  fs.writeFileSync(file,content+'tampered')
  assert.deepEqual(service.list(),[]); assert.equal(service.get(name),undefined)
  await assert.rejects(run(remove),/Unsafe/)
  fs.writeFileSync(file,content)
  fs.symlinkSync(other,path.join(dir,'extra'),'junction')
  await assert.rejects(run(remove),/Unsafe/)
  assert.equal(fs.readFileSync(file,'utf8'),content)
})

test('reject hidden and project namesakes, deny shadow definitions even under wildcard and in safe mode', async t => {
  const { run,policy,record,env,service,row,file } = fixture(t)
  env.skillsGuard.dispose()
  let winner = {...row,source:'project-agents'}, loaded
  service.list = () => [winner].filter(Boolean)
  service.get = () => loaded
  env.skillsGuard = installSkillsGuard({ctx:env.ctx,...policy})
  assert.deepEqual(service.list(),[])
  await assert.rejects(run(add),/already exists/)
  winner = undefined
  const main = path.join(policy.mainHome,'skills',name)
  fs.mkdirSync(main,{recursive:true}); fs.writeFileSync(path.join(main,'SKILL.md'),content)
  await assert.rejects(run(add),/already exists/)
  safeRemoveDir(main)
  const alias = path.join(policy.spaceHome,'skills','alias')
  fs.mkdirSync(alias,{recursive:true});fs.writeFileSync(path.join(alias,'SKILL.md'),content)
  record.allowedSkills = ['alias']
  await assert.rejects(run(add),/already exists/)
  safeRemoveDir(alias)
  await run(add)
  record.allowedSkills = ['*']
  winner = {...row, source:'project-agents'}
  assert.deepEqual(service.list(),[])
  winner = row; loaded = {...row,content:'tampered'}
  assert.equal(service.get(name),undefined)
  env.skillsGuard.dispose()
  policy.safeMode = true
  env.skillsGuard = installSkillsGuard({ctx:env.ctx,...policy})
  assert.equal((await run(list)).items[0].state,'disabled')
  assert.deepEqual(service.list(),[]); assert.equal(service.get(name),undefined)
  assert.ok(fs.existsSync(file))
  env.skillsGuard.dispose()
})

test('failed publish or withdraw leaves a retryable bundle and does not expose filesystem errors', async t => {
  const { run, file } = fixture(t)
  for (const args of [add,remove]) {
    const stub = t.mock.method(fs,'renameSync',()=>{ throw Error('private-path') })
    await assert.rejects(run(args),e=>!e.message.includes('private-path'))
    stub.mock.restore()
    assert.equal(fs.existsSync(file),args === remove)
    await run(args)
  }
})

test('agent-scoped discovery: tool and page see a scoped provider, no new sessions and no reload on an idle page', async t => {
  const {env,policy,file,row,service} = fixture(t)
  env.skillsGuard.dispose()
  const agent = {session:{}}, other = {}, call = {agent, cwd:policy.primaryDir}
  let agents = [agent], hidden = true
  service.list = ({scope})=>scope === agent && (hidden || fs.existsSync(file)) ? [row] : []
  service.invalidateCache = ()=>{}
  const ctx = env.ctx = {get:key=>key==='skills' ? service : {list:()=>agents}}
  env.skillsGuard = installSkillsGuard({ctx,...policy})
  t.after(()=>env.skillsGuard.dispose())
  await assert.rejects(privateSkill(env,add,call),/already exists/)
  hidden = false
  const result = await privateSkill(env,add,call)
  assert.equal(result.items[0].state,'loaded'); assert.equal(result.needsReload,false)
  assert.deepEqual(await privateSkill(env,list),result)
  agents = []
  for (const invocation of [undefined,{agent:other}]) {
    const idle = await privateSkill(env,list,invocation)
    assert.equal(idle.items[0].state,'saved'); assert.equal(idle.needsReload,false)
  }
  await privateSkill(env,remove,call)
})

const anchor = process.env.SKILL_TEST_ANCHOR
test('real Cordis filesystem registry: hot add, cached cwd, cold reopen and hot removal without watchers', {skip:!anchor}, async t => {
  const {env,policy,run} = fixture(t)
  env.skillsGuard.dispose()
  const load = id => importCorePackage(anchor,'@deepseek-ai/'+id)
  const [{Context},{SkillRegistry},{FileSystemSkillProvider}] = await Promise.all([load('cordis'),load('dsh-skill'),load('dsh-skill-filesystem')])
  const opts = { cwd:policy.primaryDir }
  async function start() {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry).await()
    const off = ctx.skills.registerProvider(control=>new FileSystemSkillProvider(ctx,control,{
      watch:false,dshHome:policy.spaceHome,agentsHome:path.join(policy.spaceHome,'.agents'),
    }))
    env.ctx = ctx
    const guard = env.skillsGuard = installSkillsGuard({ctx,...policy})
    t.after(async()=>{guard.dispose();off();await ctx.fiber.dispose()})
    return ctx.skills
  }
  const first = await start()
  assert.deepEqual(await first.list(opts),[])
  assert.equal(await first.get(name),undefined)
  assert.equal((await run(add)).items[0].state,'loaded')
  assert.equal((await first.list(opts))[0].source,'user-agents')
  assert.equal((await first.get(name,opts)).content,'Only space A')
  assert.equal((await first.get(name)).content,'Only space A')
  const second = await start()
  assert.equal((await second.get(name,opts)).content,'Only space A')
  assert.equal((await run(list)).items[0].removable,true)
  await run(remove)
  assert.deepEqual(await second.list(opts),[])
  assert.equal(await second.get(name,opts),undefined)
})
