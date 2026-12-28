// A single projection and patch contract for the Hall and the workspace Host.
// Neither a read nor a save calls a host start/reload or imports credentials.
import {policyOf,policyPatch} from './instance-policy.js'
import {companionInventory} from './companion.js'
import {assertNoResident} from './studio/portable-guard.js'
import {isValidSpaceId} from './paths.js'
import {isDeepStrictEqual} from 'node:util'

const lists=['plugins','extraDirs','allowedGroups','allowedSkills','allowedLocalTools','sharedPluginData']
const fields=['name','primaryDir','webPort','keepAlive','guideSkillExtra',...lists]
const grouped={models:['allowed','defaultModel','allowSubagentOtherModels','subagentAllowedModels'],
  context:['spacePrompt'],isolationOptions:['smartConflictAvoidance','controlPlaneScope']}
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)
const requireValid=ok=>{if(!ok)throw Error('设置字段或目标无效 / Invalid workspace settings')}
const pick=(row,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]))
const matches=(obj,fields)=>object(obj)&&Object.keys(obj).every(k=>Object.hasOwn(fields,k)&&fields[k](obj[k]))
const flag=v=>typeof v==='boolean', strings=v=>Array.isArray(v)&&v.every(s=>typeof s==='string'&&s.trim()&&!s.includes('\0'))
const choice=(...allowed)=>v=>allowed.includes(v)
const validPolicy=p=>matches(p,{
  outbound:choice('self','collab','manage'),inbound:choice('hidden','protected','open'),showStatus:flag,
  inboundOrigin:choice('manual','default','legacy'),outboundActions:v=>matches(v,{main:flag,pool:flag,spaces:flag,collab:flag}),
  inboundActions:v=>matches(v,{collab:flag,settings:flag}),features:v=>matches(v,{
    guide:flag,roles:flag,context:flag,preferences:flag,knowledge:flag,flows:flag,
    gate:choice('off','builtin','external','auto'),preset:choice('off','builtin','external','auto'),
    hub:choice('off','external'),ledger:choice('off','external')})})
const types={models:{allowed:strings,defaultModel:v=>v===null||typeof v==='string',allowSubagentOtherModels:flag,subagentAllowedModels:strings},
  context:{spacePrompt:v=>typeof v==='string'},isolationOptions:{smartConflictAvoidance:flag,controlPlaneScope:choice('full','minimal')}}
function project(record,companions){
  const policy=policyOf(record)
  const view={id:record.id,...pick(record,fields),isolationMode:record.isolationMode,instancePolicy:policy,
    archived:!!record.archived,assignedWebPort:record.assignedWebPort,envKeys:Object.keys(record.env||{})}
  for(const [k,keys] of Object.entries(grouped))view[k]=pick(record[k]||{},keys)
  for(const kind of ['hub','ledger'])if(!companions[kind]?.available)policy.features[kind]='off'
  return view
}
export async function editWorkspace(env,id,input){
  const {mainHome,registry,policy,hostManager}=env
  requireValid(id!=='main'&&isValidSpaceId(id)&&(!policy||policy.spaceId===id))
  const get=()=>registry.get(id)
  const load=()=>{const rec=get();requireValid(rec);const companions=companionInventory(mainHome);return {ok:true,record:project(rec,companions),companions}}
  if(input===undefined)return load()
  requireValid(!policy?.safeMode && object(input) && Object.keys(input).length>0)
  requireValid(Object.keys(input).every(k=>fields.includes(k)||Object.hasOwn(grouped,k)||['instancePolicy','envChanges'].includes(k)))
  if(Object.hasOwn(input,'webPort')){
    requireValid(Number.isInteger(input.webPort)&&(input.webPort===0||input.webPort>=1024&&input.webPort<=65535))
    if(hostManager)await hostManager.checkWebPort(id,input.webPort)
  }
  // A port check may yield. Re-read before combining any nested fields.
  const before=get();requireValid(before&&!before.archived);assertNoResident(mainHome,id)
  const patch=pick(input,fields)
  for(const k of lists)if(k in patch)requireValid(strings(patch[k]))
  for(const k of ['plugins','sharedPluginData','allowedLocalTools','allowedSkills'])if(patch[k])requireValid(patch[k].every(s=>
    (k==='allowedSkills'&&s==='deny:computer-use')||!/(^|[\\/])\.\.?(?:[\\/]|$)|[\\:]|^\//.test(s)))
  for(const k of ['name','primaryDir','guideSkillExtra'])if(k in patch)requireValid(typeof patch[k]==='string'&&(k==='guideSkillExtra'||patch[k].trim()))
  if('keepAlive' in patch)requireValid(typeof patch.keepAlive==='boolean')
  for(const [k,keys] of Object.entries(grouped))if(Object.hasOwn(input,k)){
    requireValid(matches(input[k],types[k]))
    patch[k]=pick(input[k],keys)
  }
  if(input.envChanges!==undefined){
    requireValid(object(input.envChanges));patch.env={...before.env}
    for(const [key,value] of Object.entries(input.envChanges)){
      requireValid(/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)&&!/^(__proto__|constructor|prototype|DSH_|NODE_OPTIONS|ELECTRON_)/i.test(key))
      if(value===null)delete patch.env[key]
      else{requireValid(typeof value==='string'&&!/(secret|password|token|credential|api_?key|private_?key)/i.test(key));patch.env[key]=value}
    }
  }
  if(input.instancePolicy!==undefined){
    requireValid(validPolicy(input.instancePolicy))
    const set=policyPatch(before,input.instancePolicy),inventory=companionInventory(mainHome)
    for(const k of ['ledger','hub'])if(input.instancePolicy.features?.[k]==='external'&&!inventory[k]?.available)
      throw Error('请先安装配套插件 / Install the companion first')
    Object.assign(patch,set)
  }
  if(patch.plugins||patch.sharedPluginData){
    const inventory=companionInventory(mainHome)
    const protectedIds=new Set(['dsh-session-axis','dsh-ledger-memory',...Object.values(inventory).filter(i=>i.available).map(i=>i.id)])
    for(const k of ['plugins','sharedPluginData'])if(patch[k])for(const name of protectedIds){
      requireValid(patch[k].includes(name)===(before[k]||[]).includes(name))
    }
  }
  const result=policy?policy.updateSpaceRecord(patch):{record:registry.update(id,patch)}
  const runtime=policy?'running':hostManager?.getStatus(id)?.state
  const live=['running','keepalive','starting'].includes(runtime)
  const changed=Object.keys(patch).filter(k=>!isDeepStrictEqual(before[k],result.record[k]))
  return {...load(),changed,live,needsReload:live&&!!(result.needsReload||changed.some(k=>!['name','keepAlive','context'].includes(k)))}
}
