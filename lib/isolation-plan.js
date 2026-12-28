// Host-only plan state. A restart drops consent, never executes a stale queue.
import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {getYamlModule,resolveSpaceHome} from './paths.js'
import {newPolicy,policyOf} from './instance-policy.js'
import {allowsMainCredentialFallback,templateOrigin} from './registry.js'
import {readEffectiveLlmProviders} from './official-drift.js'
import {credentialMove} from './credentials-ro.js'
import {inspectPoolMove,movePoolPlugins} from './pool-plugin.js'
import {inspectSkillCopy,restoreSkillCopy,syncSpaceSkillsDirectory,MANDATORY_WORKSPACE_SKILL_NAME} from './workspace-skill.js'
import {createResourceCenter} from './resource-center.js'
import {isSensitiveText,resourceId} from './resource-inventory.js'
import {mcpInFlight} from './mcp-proxy-server.js'
import {materializeMcpBinary} from './connector-actions.js'
import {companionPlan} from './companion.js'
import {preflightProfile,readSettingFile,saveProfileSnapshot,migrateSpaceIsolationMode,readSpaceDirectMcpServers,
  independentMcpSupported,collectMainConfiguredMcpServers,inspectPluginSharing,readMainLlmConfigs,parseSettingRows} from './generator.js'
import {writeJsonAtomic,ensureDir} from './fs-utils.js'

const stat=f=>fs.lstatSync(f,{throwIfNoEntry:false})
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const valid=name=>typeof name==='string' && /^(?:@[a-z0-9_-][\w.-]*\/)?[a-z0-9_-][\w.-]*$/i.test(name) && !name.includes('..') && !name.endsWith('.')
const stale='切换条件已变化，请重新预览 / Conditions changed; preview again'
const unknown='无法确认空闲，未切换 / Could not confirm idle state'
const missing='计划不存在或已失效 / Plan not found or expired'
const check=(ok,reason=stale)=>{if (!ok) throw new PlanError(reason)}
class PlanError extends Error {}
const message=e=>e instanceof PlanError?e.message:'复核或写入失败，请检查档案和权限 / Check failed; inspect profile and permissions'

// Neither recording nor copying a directory follows a nested symlink or junction.
function fingerprint(file,source=false) {
  const s=stat(file)
  if (!s) return null
  if (s.isSymbolicLink()) return hash(['link',fs.readlinkSync(file)])
  if (s.isFile()) return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  check(s.isDirectory())
  return hash(fs.readdirSync(file).sort().filter(k=>!source || !['node_modules','.git','_backup','tests','test','__tests__'].includes(k))
    .map(k=>[k,fingerprint(path.join(file,k),source)]))
}
function cloneLocal(src,dest) {
  const s=stat(src)
  if (!s) return
  if (s.isSymbolicLink()) return fs.symlinkSync(fs.readlinkSync(src),dest,process.platform==='win32'?'junction':'dir')
  if (s.isFile()) return fs.copyFileSync(src,dest,fs.constants.COPYFILE_EXCL)
  check(s.isDirectory());fs.mkdirSync(dest,{mode:0o700})
  for (const child of fs.readdirSync(src)) cloneLocal(path.join(src,child),path.join(dest,child))
}
function sourceInfo(src) {
  if (!fs.existsSync(src)) return null
  const real=fs.realpathSync.native(src), s=stat(real)
  if (!s?.isDirectory()) return null
  return {id:hash([real,s.dev,s.ino,s.birthtimeMs]),content:fingerprint(real,true),real}
}
function localDirs(home) {
  const root=path.join(home,'plugin-data'),links=[]
  if (!stat(root)) return links
  check(stat(root).isDirectory())
  for (const key of fs.readdirSync(root)) {
    const file=path.join(root,key),s=stat(file)
    if (s.isSymbolicLink()) links.push(key)
    else if (s.isDirectory() && key.startsWith('@')) for (const k of fs.readdirSync(file)) if (stat(path.join(file,k)).isSymbolicLink()) links.push(`${key}/${k}`)
  }
  return links
}
function backup(home,space) {
  const roots=['package.json','cordis.patch.yml','manifest.json','node_modules','isolated-plugins','pnpm-workspace.yaml'].map(file=>`profiles/web/${file}`)
  roots.push('skills','local-tools','plugin-data/dsh-int-tool-visibility-gate',
    ...localDirs(home).map(k=>`plugin-data/${k}`))
  for (const id of ['dsh-session-axis','dsh-session-hub']) {
    roots.push(`.dshws-companion-${id}.json`)
    for (const rel of ['prompts/prompts.json','picker/favorites.json','router/routes.json','gate/templates.json','context/global.json']) roots.push(`plugin-data/${id}/${rel}`)
  }
  for (const key of space.sharedPluginData||[]) if (valid(key) && !stat(path.join(home,'plugin-data',key))) roots.push(`plugin-data/${key}`)
  const base=path.join(home,'.isolation-backups')
  check(!stat(base) || stat(base).isDirectory());ensureDir(base)
  const dir=fs.mkdtempSync(path.join(base,'mode-')),items=[],created=[]
  for (const rel of new Set(roots)) {
    if (roots.some(parent=>parent!==rel && rel.startsWith(`${parent}/`))) continue
    const source=path.join(home,rel),dest=path.join(dir,String(items.length))
    for (let p=path.dirname(source);p!==home;p=path.dirname(p)) check(!stat(p)?.isSymbolicLink())
    cloneLocal(source,dest)
    check(fingerprint(source)===fingerprint(dest),'备份校验失败 / Backup verification failed')
    items.push({rel,exists:!!stat(source)})
  }
  writeJsonAtomic(path.join(dir,'index.json'),{spaceId:space.id,mode:space.isolationMode,items})
  // Credential stores are never copied into snapshots. Keep only an in-memory undo.
  const privateFiles=['.credentials.local.yaml','.workspace-borrow.json'].map(k=>{
    const file=path.join(home,k);return {file,bytes:readSettingFile(home,file)}
  })
  return {created,dir,undo(){
    for (const {file,bytes} of privateFiles) {
      const current=readSettingFile(home,file)
      if (bytes===null) {if(current)fs.unlinkSync(file)}
      else if (!bytes.equals(current||Buffer.alloc(0)) || !current) {
        const tmp=`${file}.${randomUUID()}`;fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});fs.renameSync(tmp,file)
      }
    }
    for (const [i,{rel,exists}] of items.entries()) {
      const dest=path.join(home,rel),prior=path.join(dir,String(i))
      if (fingerprint(dest)===fingerprint(prior)) continue
      if (stat(dest)) fs.renameSync(dest,path.join(dir,`failed-${i}`))
      if (exists) fs.renameSync(prior,dest)
    }
    for (const file of created) if (stat(file)) fs.renameSync(file,path.join(dir,`failed-${randomUUID()}`))
  }}
}

// A space-provided environment variable name is not proof that the corresponding
// main credential belongs to that provider. Verify the main route independently.
function activeProviders(env,space,raw) {
  const {mainHome,installAnchor}=env
  const providers=readEffectiveLlmProviders(raw?.toString('utf8')||'',getYamlModule(installAnchor)).providers
  const main=readMainLlmConfigs(mainHome,installAnchor).piAiProviders||{}
  const routes=space.models?.allowed||[]
  const active=Object.fromEntries(Object.entries(providers).filter(([id,cfg])=>{
    if (routes.length && !routes.some(key=>key.startsWith(`${id}/`))) return false
    const source=Object.hasOwn(main,id) && main[id]
    return source && source.apiKeyEnv===cfg.apiKeyEnv && (source.baseURL||'')===(cfg.baseURL||'') && (source.api||'')===(cfg.api||'')
  }))
  if ((routes.some(key=>key.startsWith('deepseek/')) || space.models?.defaultModel?.startsWith('deepseek/')) && !providers.deepseek) active.deepseek={apiKeyEnv:'DEEPSEEK_API_KEY'}
  return active
}

function skillExcerpt(info) {
  if (!info.diff.some(d=>d.file==='SKILL.md')) return null
  const read=root=>{
    const file=path.join(root,'SKILL.md'),s=stat(file)
    if (!s?.isFile() || s.nlink!==1 || s.size>256*1024) return null
    const text=fs.readFileSync(file,'utf8')
    if (isSensitiveText(text) || text.includes('\0')) return null
    return text.split(/\r?\n/)
  }
  const left=read(info.dest),right=read(info.src)
  if (!left || !right) return null
  let first=0,last=0
  while (first<Math.min(left.length,right.length) && left[first]===right[first]) first++
  while (last<Math.min(left.length,right.length)-first && left.at(-1-last)===right.at(-1-last)) last++
  const part=lines=>lines.slice(first,lines.length-last).join('\n').slice(0,2500)
  return {line:first+1,before:part(left),after:part(right)}
}

function inspect(env,id,toMode) {
  const {mainHome,registry,installAnchor,center}=env,space=registry.get(id)
  check(space && !space.archived && id!=='main' && ['normal','isolated'].includes(toMode) && space.isolationMode!==toMode)
  const home=resolveSpaceHome(mainHome,id), profile=path.join(home,'profiles','web'), toIsolated=toMode==='isolated'
  const {pkg,manifest,raw,main}=preflightProfile(mainHome,home,installAnchor,space.creationMode==='quick')
  check(!pkg?.dshWorkspacesSuspended && (!manifest?.isolationMode || manifest.isolationMode===space.isolationMode))
  const old=manifest?.moveState||{},policy=newPolicy(policyOf(space),toMode)
  const companions=companionPlan(mainHome,space),conflicts=[],unavailable=[],inputs=[]
  const state=center.internal.snapshot(), changes=new Map(),poolRestore=[],independentServers=[]
  const bindingRows=Object.entries(state.bindings).filter(([,map])=>map[id] && !map[id].removed)
  const origin={plugins:{},pool:{},mcp:{},bindings:{}}
  const moveState={origin,localPlugins:[],localMcp:[],restoreMcp:[],unavailableMcp:[],borrow:[]}
  const oldOrigin=old.origin||{}
  const mainPatch=readSettingFile(mainHome,path.join(mainHome,'profiles','desktop','cordis.patch.yml'))
  if (mainPatch?.length) parseSettingRows(mainPatch.toString('utf8'),getYamlModule(installAnchor))
  const providers=activeProviders(env,space,raw)
  const normal={...space,isolationMode:'normal'}
  const credentials=credentialMove({mainHome,spaceHome:home,providers,allowMain:allowsMainCredentialFallback(normal) && (toIsolated || !!old.origin),
    explicit:space.reuseMainAccount===true,returning:!toIsolated,installAnchor})
  moveState.borrow=credentials.borrow
  const sourceRoots=path.join(mainHome,'profiles','desktop','node_modules')
  for (const name of new Set([...(space.plugins||[]),...(manifest?.physicalCopyPlugins||[])])) {
    if (!valid(name) || name.startsWith('@deepseek-ai/') || companions.managed.includes(name) || pkg?.dshPrivatePlugins?.[name] || pkg?.dshOnlinePlugins?.[name] || pkg?.dshPoolPlugins?.[name]) continue
    const source=sourceInfo(path.join(sourceRoots,name)), link=path.join(profile,'node_modules',name)
    const local=path.join(profile,'isolated-plugins',name), content=fingerprint(local)
    const prior=oldOrigin.plugins?.[name]
    inputs.push([name,source,content,fingerprint(link)])
    if (toIsolated) {
      if (source && stat(link)?.isSymbolicLink() && !path.relative(source.real,path.resolve(path.dirname(link),fs.readlinkSync(link)))) origin.plugins[name]={id:source.id}
      else if (content) moveState.localPlugins.push(name)
    } else if (content && !(source && prior?.id===source.id && prior.local===content && main.dependencies?.[name])) {
      moveState.localPlugins.push(name);conflicts.push(`plugin:${name}`)
    }
  }
  const skills=new Map()
  for (const skill of space.allowedSkills||[]) {
    if (!valid(skill) || [MANDATORY_WORKSPACE_SKILL_NAME,'computer-use','deny:computer-use'].includes(skill)) continue
    const info=inspectSkillCopy({mainHome,spaceHome:home,skill});skills.set(skill,info)
    inputs.push([skill,info.sourceId,info.incoming,info.local,info.shared,info.restore])
    if (!toIsolated && info.physical && !info.restore) conflicts.push(`skill:${skill}`)
  }
  for (const tool of space.allowedLocalTools||[]) if (valid(tool)) inputs.push([tool,fingerprint(path.join(mainHome,'plugin-data','dsh-isolated-workspaces','tools',`${tool}.mjs`))])
  const shared=inspectPluginSharing({mainHome,spaceHome:home,sharedPluginData:localDirs(home)}).linked
  for (const name of shared) for (const key of ['config','settings','preferences','options','templates']) inputs.push([name,key,fingerprint(path.join(mainHome,'plugin-data',name,`${key}.json`))])
  for (const [name,row] of Object.entries(pkg?.dshPoolPlugins||{})) {
    check(toIsolated)
    const info=inspectPoolMove(mainHome,name,row.poolId)
    inputs.push(info);origin.pool[name]={...info,origin:templateOrigin(state.entries[row.poolId])}
  }
  for (const [name,row] of Object.entries(pkg?.dshOnlinePlugins||{})) {
    if (toIsolated || !row.copiedFromPool) continue
    const prior=oldOrigin.pool?.[name],entry=state.entries[row.copiedFromPool]
    let source=null
    if (entry && entry.enabled!==false && entry.visibility!=='private' && entry.modes?.includes('shared') && prior?.poolId===row.copiedFromPool && prior.origin && prior.origin===templateOrigin(entry)) {
      try {source=inspectPoolMove(mainHome,name,row.copiedFromPool)} catch {}
    }
    inputs.push([name,source,fingerprint(path.join(home,'online-assets','versions',row.id))])
    const binding=state.bindings[row.copiedFromPool]?.[id],previous=oldOrigin.bindings?.[row.copiedFromPool]
    if (source && prior.local===row.hash && prior.copyId===row.id && binding?.mode==='independent' && !binding.removed && previous?.mode==='shared' && previous.stamp===binding.updatedAt) poolRestore.push(name)
    else conflicts.push(`plugin:${name}`)
  }
  const direct=readSpaceDirectMcpServers({mainHome,spaceId:id,installAnchor,includeDisabled:true})
  const groups=space.allowedGroups||[],selected=name=>groups.some(g=>['*','mcp:*',`mcp:${name}`].includes(g))
  const mcp=new Map(collectMainConfiguredMcpServers(mainHome,installAnchor,{forSharing:true}).filter(r=>selected(r.server)).map(r=>[r.server,{...r,id:`main:mcp:${r.server}`}]))
  const explicit=new Set()
  for (const [key,map] of bindingRows) {
    const entry=state.entries[key],binding=map[id],name=entry?.name||key.split(':').slice(2).join(':'),kind=entry?.kind||key.split(':')[1]
    if (kind!=='mcp') continue
    if (explicit.has(name)) {mcp.delete(name);continue}
    explicit.add(name);mcp.delete(name)
    const oldBinding=oldOrigin.bindings?.[key]
    if ((toIsolated && binding.mode==='independent') || (!toIsolated && (oldBinding?.mode!=='shared' || oldBinding.stamp!==binding.updatedAt))) continue
    const row=center.internal.mcpConfig({id:key,name,sourceId:key.split(':')[0]})
    if (row?.ok && binding.enabled && !binding.scopeConfig && (!entry || entry.visibility!=='private') && !entry?.devLink && !entry?.payload?.devLink) {
      const config={...row.config}
      if (entry?.managedBy==='pool-install' || entry?.payload?.poolPackage) delete config.cwd
      mcp.set(name,{id:key,server:name,config,origin:templateOrigin(entry),binary:!!entry?.payload?.poolPackage?.versionId})
    }
  }
  const named=groups.filter(g=>g.startsWith('mcp:') && g!=='mcp:*').map(g=>g.slice(4))
  const managed=new Set(manifest?.managedWhitelistMcpServers||[])
  for (const name of new Set([...named,...mcp.keys(),...explicit,...Object.keys(direct),...Object.keys(oldOrigin.mcp||{})])) {
    const row=mcp.get(name), current=direct[name], prior=oldOrigin.mcp?.[name]
    const identity=row && hash([row.id,row.origin,row.config]), key=row?.id||prior?.key||`main:mcp:${name}`
    inputs.push([name,identity,row?.mainDisabled])
    if (toIsolated) {
      if (current && (!managed.has(name) || !current.disabled)) {moveState.localMcp.push(name);continue}
      if (manifest?.officialRemovedMcpServers?.includes(name)) continue
      if (!row || !independentMcpSupported(row.config) || (current && !independentMcpSupported(current))) {
        moveState.unavailableMcp.push(name);unavailable.push(`mcp:${name}`);continue
      }
      independentServers.push(row)
      if (!row.mainDisabled) origin.mcp[name]={key,identity}
    } else if (row && !row.mainDisabled && prior?.identity===identity && current && prior.local===hash(current)) {
      moveState.restoreMcp.push(name)
    } else if (current || prior || old.unavailableMcp?.includes(name)) {
      moveState.localMcp.push(name);conflicts.push(`mcp:${name}`)
      if (!explicit.has(name) && selected(name)) changes.set(key,{spaceId:id,mode:'independent',enabled:!!current && !current.disabled})
    }
  }
  for (const [key,map] of bindingRows) {
    const binding=map[id],entry=state.entries[key],kind=entry?.kind||key.split(':')[1],name=entry?.name||key.split(':').slice(2).join(':')
    inputs.push([key,binding,entry])
    if (!['mcp','plugin','skill','tool'].includes(kind)) continue
    if (toIsolated && binding.mode!=='independent') {
      const enabled=binding.enabled && !(kind==='mcp' && moveState.unavailableMcp.includes(name))
      const next={spaceId:id,mode:'independent',enabled,updatedAt:new Date().toISOString()}
      changes.set(key,next)
      origin.bindings[key]={mode:binding.mode,enabled:binding.enabled,origin:templateOrigin(entry),stamp:next.updatedAt}
    } else if (!toIsolated && binding.mode==='independent') {
      const prior=oldOrigin.bindings?.[key]
      if (prior?.mode!=='shared' || prior.stamp!==binding.updatedAt || prior.origin!==templateOrigin(entry)) continue
      if ((kind==='plugin' && (poolRestore.includes(name) || (oldOrigin.plugins?.[name] && !moveState.localPlugins.includes(name)))) ||
          (kind==='mcp' && moveState.restoreMcp.includes(name)) || (kind==='skill' && skills.get(name)?.restore)) changes.set(key,{...binding,mode:'shared',enabled:prior.enabled,updatedAt:new Date().toISOString()})
    }
  }
  // A main whitelist creates a derived shared binding. Override that projection
  // when returning with an independent copy, even if no explicit binding existed.
  if (!toIsolated) for (const [kind,names] of [['plugin',moveState.localPlugins],['skill',[...skills].filter(([,s])=>s.physical && !s.restore).map(([name])=>name)]]) {
    for (const name of names) {
      const key=resourceId('main',kind,name)
      if (!state.bindings[key]?.[id]) changes.set(key,{spaceId:id,mode:'independent',enabled:true})
    }
  }
  const allSpaces=registry.list({includeArchived:true})
  const signature=hash([space,toMode,policy,pkg,manifest,hash(raw),main.fingerprint,hash(mainPatch),companions,inputs,credentials.fingerprint,
    fingerprint(path.join(home,'skills')),fingerprint(path.join(home,'local-tools')),shared,
    allSpaces.map(s=>[s.id,s.isolatedPorts,s.webPort,s.assignedWebPort]),conflicts,unavailable])
  return {signature,home,space,profile,toIsolated,pkg,changes,moveState,credentials,poolRestore,independentServers,allSpaces,revision:state.revision,policy,
    view:{fromMode:space.isolationMode,toMode,accounts:credentials.accounts,inbound:policy.inbound,inboundActions:policy.inboundActions,showStatus:policy.showStatus,conflicts,unavailable}}
}

function execute(env,plan,info) {
  const {registry,mainHome,center,installAnchor}=env
  const {space,home,profile,toIsolated,moveState,policy,changes,credentials,pkg,poolRestore,allSpaces,independentServers}=info
  const id=space.id, journal=backup(home,space)
  let attempted=false
  try {
    const snapshotDir=saveProfileSnapshot(home,profile)
    check(inspect(env,id,plan.toMode).signature===plan.signature && env.hostManager.getStatus(id).state==='stopped' && !mcpInFlight({mainHome,targetId:id}))
    for (const row of independentServers) if (row.binary) {
      const config={...row.config}
      for (const key of ['env','headers','cwd','oauth','_poolSecretEnvKeys','_poolSecretHeaderKeys','_poolOAuthEntryId']) delete config[key]
      row.config=materializeMcpBinary({mainHome,spaceId:id,id:row.id,config,center,created:journal.created})
      check(config.args?.[0] && row.config.args?.[0]!==config.args[0])
    }
    movePoolPlugins({mainHome,spaceHome:home,pkg,restore:poolRestore,toIsolated,created:journal.created})
    // A previous round trip may have left the old isolated tree behind. Never
    // reuse it as today's source when the actual live plugin is a shared link.
    if (toIsolated) for (const name of Object.keys(moveState.origin.plugins)) {
      const file=path.join(profile,'isolated-plugins',name)
      if (stat(file)) {
        check(stat(file).isDirectory() && !path.relative(fs.realpathSync.native(file),file))
        fs.renameSync(file,path.join(journal.dir,`old-${randomUUID()}`))
      }
    }
    const patch={isolationMode:plan.toMode,instancePolicy:policy,isolationOptions:{...space.isolationOptions,physicalCopyAssets:true,initialCredentialsSnapshot:false,inheritPluginConfigsOnCreate:false,credentialsPolicy:'isolated-snapshot'}}
    const gen=migrateSpaceIsolationMode({mainHome,space:{...space,...patch},fromMode:space.isolationMode,toMode:plan.toMode,
      moveState,independentServers,installAnchor,allSpaces,createSnapshot:false})
    const after=preflightProfile(mainHome,home,installAnchor,space.creationMode==='quick')
    if (toIsolated) {
      const direct=readSpaceDirectMcpServers({mainHome,spaceId:id,installAnchor,includeDisabled:true})
      for (const [name,row] of Object.entries(moveState.origin.plugins)) row.local=fingerprint(path.join(profile,'isolated-plugins',name))
      for (const [name,row] of Object.entries(moveState.origin.pool)) {
        const local=after.pkg.dshOnlinePlugins[name];row.local=local.hash;row.copyId=local.id
      }
      for (const [name,row] of Object.entries(moveState.origin.mcp)) {
        if (!direct[name] || direct[name].disabled) {plan.unavailable.push(`mcp:${name}`); delete moveState.origin.mcp[name]}
        else row.local=hash(direct[name])
      }
      writeJsonAtomic(path.join(profile,'manifest.json'),{...after.manifest,moveState})
    }
    check(hash(registry.get(id))===hash(space))
    credentials.apply(plan.selected)
    attempted=true
    registry.update(id,{...patch,isolatedPorts:gen.isolatedPorts})
    if (changes.size) {
      const result=center.internal.transaction({expectedRevision:info.revision,mutate(state){
        for (const [key,value] of changes) (state.bindings[key]??={})[id]=value
      }})
      check(result.ok)
    }
    return {snapshot: snapshotDir && path.basename(snapshotDir),backup:path.basename(journal.dir),state:'done',
      reauthorize:credentials.accounts.filter(a=>!plan.selected.includes(a.id)).map(a=>a.provider)}
  } catch (e) {
    let failed=false
    try {journal.undo()} catch {failed=true}
    try {if (attempted && registry.get(id)?.isolationMode===plan.toMode) registry.update(id,{...space,isolatedPorts:space.isolatedPorts||{}})} catch {failed=true}
    check(!failed,`回退未完成，请检查备份 / Recovery incomplete: ${path.basename(journal.dir)}`)
    throw e
  }
}

export function createIsolationPlans(options) {
  const env={...options,center:options.center||createResourceCenter(options)}
  const {hostManager,registry,mainHome}=env, plans=new Map(), locks=new Set(),skills=new Map(),imports=new Map(),undo=new Map()
  let disposed=false
  const view=plan=>{const {signature,selected,...data}=plan;return structuredClone({ok:true,...data,selectedAccounts:selected||[]})}
  const live=p=>!disposed && plans.get(p.spaceId)===p && ['preview','queued','executing'].includes(p.state)
  async function activity(spaceId) {
    resolveSpaceHome(mainHome,spaceId)
    const status=hostManager.getStatus(spaceId)
    check(['stopped','running','keepalive'].includes(status?.state),unknown)
    const running=status.state!=='stopped'
    const a=await hostManager.inspectSpaceActivity(spaceId)
    const current=hostManager.getStatus(spaceId)
    check(a && a.unknown===false && typeof a.hasBlockingWork==='boolean' && status.pid===current.pid && current.state===status.state,unknown)
    const busy=!!(a.hasBlockingWork || current.busy || a.busy || a.activeTurns || a.activeJobs?.length || a.scheduledTasks?.length || mcpInFlight({mainHome,targetId:spaceId}))
    return {running,willStop:running,busy}
  }
  async function advance(plan,whenIdle) {
    const id=plan.spaceId
    if (locks.has(id)) return view(plan)
    locks.add(id)
    try {
      const a=await activity(id)
      if (!live(plan)) return view(plan)
      check(!a.running || plan.willStop)
      let info=inspect(env,id,plan.toMode)
      check(info.signature===plan.signature)
      plan.busy=a.busy
      if (a.busy) {
        check(whenIdle,'空间正在使用，可选择空闲后切换 / Busy; choose when idle')
        plan.state='queued';return view(plan)
      }
      plan.state='executing'
      if (a.running) {
        const stopped=await hostManager.closeTab(id,{immediate:true,force:false})
        check(stopped?.ok && live(plan),unknown)
        const after=await activity(id)
        check(live(plan) && !after.busy && !after.running,unknown)
        info=inspect(env,id,plan.toMode);check(info.signature===plan.signature)
      }
      Object.assign(plan,execute(env,plan,info),{running:false,busy:false})
    } catch (e) {
      if (live(plan)) Object.assign(plan,{state:e instanceof PlanError && e.message===stale?'cancelled':'failed',reason:message(e)})
    } finally {locks.delete(id)}
    return view(plan)
  }
  function skillAction(body) {
    const space=registry.get(body.spaceId),skill=body.skill,home=resolveSpaceHome(mainHome,body.spaceId)
    check(space && !space.archived && space.isolationMode==='isolated' && space.allowedSkills.includes(skill) && valid(skill))
    if (body.action==='skill-undo') {
      const prior=undo.get(space.id)
      check(prior && prior.backup===body.backup && prior.skill===skill)
      const backup=restoreSkillCopy({mainHome,spaceHome:home,...prior})
      undo.delete(space.id)
      return {ok:true,state:'done',skill,backup}
    }
    const info=inspectSkillCopy({mainHome,spaceHome:home,skill});check(info.physical && info.src)
    if (body.action==='skill-preview') {
      const planId=randomUUID();skills.set(space.id,{skill,planId,local:info.local,incoming:info.incoming,sourceId:info.sourceId})
      return {ok:true,planId,skill,diff:info.diff,modified:!info.unchanged,excerpt:skillExcerpt(info)}
    }
    const old=skills.get(space.id);check(old && old.planId===body.planId && old.skill===skill && old.local===info.local && old.incoming===info.incoming && old.sourceId===info.sourceId)
    skills.delete(space.id)
    const result=syncSpaceSkillsDirectory({mainHome,spaceHome:home,space,replace:old})
    if (result.backups[skill]) undo.set(space.id,{skill,backup:result.backups[skill],expected:old.incoming,original:old.local})
    return {ok:true,state:'done',skill,backup:result.backups[skill]}
  }
  function accountAction(body) {
    const id=body.spaceId, space=registry.get(id),home=resolveSpaceHome(mainHome,id)
    check(space && !space.archived && space.isolationMode==='isolated')
    const {raw}=preflightProfile(mainHome,home,env.installAnchor,space.creationMode==='quick')
    const credentials=credentialMove({mainHome,spaceHome:home,providers:activeProviders(env,space,raw),allowMain:true,oneTime:true,installAnchor:env.installAnchor})
    const signature=hash([space,credentials.fingerprint,hash(raw)])
    if (body.action==='account-preview') {
      const planId=randomUUID();imports.set(id,{planId,signature})
      return {ok:true,planId,accounts:credentials.accounts}
    }
    const old=imports.get(id)
    check(old && old.planId===body.planId && old.signature===signature)
    check(Array.isArray(body.accounts) && body.accounts.length>0 && body.accounts.every(k=>credentials.accounts.some(row=>row.id===k)))
    const needsReload=hostManager.getStatus(id).state!=='stopped'
    imports.delete(id)
    credentials.apply(body.accounts)
    return {ok:true,state:'done',imported:new Set(body.accounts).size,needsReload}
  }
  async function run(body,actor) {
    try {
      check(!disposed && actor?.id==='main' && actor.hall===true && actor.human===true && !actor.delegated,'仅大厅人工操作 / Hall user required')
      const {spaceId:id,action,planId}=body,plan=plans.get(id)
      if (action==='status' && !planId && !plan) return {ok:true,state:'none',spaceId:id}
      if (action==='status' || action==='cancel') {
        check(plan && (planId===plan.planId || (!planId && action==='status')),missing)
        if (action==='cancel') {
          check(['preview','queued'].includes(plan.state),missing)
          plan.state='cancelled';plan.reason='已取消 / Cancelled'
        }
        return view(plan)
      }
      check(!locks.has(id),'正在复核 / Review in progress')
      if (action==='account-preview' || action==='account-import') return accountAction(body)
      if (['skill-preview','skill-replace','skill-undo'].includes(action)) return skillAction(body)
      if (action==='preview') {
        check(plan?.state!=='queued','请先取消排队计划 / Cancel the queued plan first')
        const a=await activity(id),info=inspect(env,id,body.isolationMode)
        check(!disposed && !locks.has(id) && plans.get(id)===plan && plan?.state!=='queued')
        const p={spaceId:id,planId:randomUUID(),state:'preview',signature:info.signature,...a,...info.view}
        plans.set(id,p);return view(p)
      }
      check(action==='commit' && plan && plan.state==='preview' && planId===plan.planId && (!body.isolationMode || body.isolationMode===plan.toMode),missing)
      const selected=body.accounts??[]
      check(Array.isArray(selected) && selected.every(k=>plan.accounts.some(row=>row.id===k && row.migratable)))
      plan.selected=[...new Set(selected)]
      return await advance(plan,body.whenIdle===true)
    } catch (e) {return {ok:false,error:message(e)}}
  }
  async function tick(){for (const p of plans.values()) if (!disposed && p.state==='queued' && !locks.has(p.spaceId)) await advance(p,true)}
  function dispose(){disposed=true;plans.clear();skills.clear();imports.clear()}
  return {run,tick,dispose}
}
