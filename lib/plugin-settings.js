// Portable configuration only. Never enumerate and copy a plugin's entire
// data directory: it may contain credentials, per-session bindings and logs.
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { activeHubId } from './companion.js'

const hubs = ['dsh-session-axis','dsh-session-hub']
export const companionName = id => hubs.includes(id) || id === 'dsh-ledger-memory'
const adapters = new Map([
  ['dsh-int-model-router', ['router', 'routes.json']],
  ['dsh-prompt-palette', ['prompts', 'prompts.json']],
  ['dsh-int-tool-visibility-gate', ['gate', 'templates.json']],
  ['dsh-int-model-search', ['picker', 'favorites.json']],
])
const generic = ['config.json','settings.json','preferences.json','options.json','templates.json']
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const valid = id => typeof id === 'string' && /^(?:@[a-z0-9_-][\w.-]*\/)?[a-z0-9-][\w.-]*$/i.test(id) &&
  !id.includes('..') && !id.endsWith('.') && !['dsh-isolated-workspaces','dsh-workspaces'].includes(id.toLowerCase())

export function pluginFile(home, rel) {
  const parts = rel.split('/')
  const file = parts.pop(), pkg = parts.join('/')
  const known = [...adapters].some(([id,[key,name]]) => (pkg === id || hubs.some(h=>pkg === `${h}/${key}`)) && name === file)
  if (!known && !(valid(pkg) && !adapters.has(pkg) && !companionName(pkg) && generic.includes(file))) throw Error('插件配置路径无效')
  return path.join(home,'plugin-data',rel)
}

export function portableValue(value) {
  if (Array.isArray(value)) return value.every(portableValue)
  if (!object(value)) return typeof value !== 'string' || !/(?:\b(?:Bearer|Basic)\s+\S+|-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|npm_)[\w-]{12,}|:\/\/[^/\s:@]+:[^/\s@]+@|[?&](?:access_token|token|api[_-]?key|password|secret|signature)=)/i.test(value)
  return Object.entries(value).every(([k,v])=> !Object.hasOwn(Object.prototype,k) &&
    !/(?:^sessions?|history|^logs?|accounts?|credentials?|cookies?|headers?|authorization|dataDir|storagePath|privateKey|password|passwd|tokens?|apiKeys?|secrets?|oauth|auth|sessionId|accessKey|keyring|keychain)$/i.test(k.replace(/[-_.\s]/g,'')) && portableValue(v))
}

// Local-only siblings must not disappear just because the source supplied a partial object.
export function mergePortable(local, data) {
  if (!object(data) || !object(local)) return data
  return {...local,...Object.fromEntries(Object.entries(data).map(([k,v])=>[k,mergePortable(local[k],v)]))}
}

// Detaching an actual junction preserves its existing storage layout (including hub modules).
// Never enumerate arbitrary files, and never carry session bindings from the main profile.
export function detachedSettings(id, read, trustedHub = null) {
  if (!valid(id) || (companionName(id) && (!hubs.includes(id) || id !== trustedHub))) return []
  const entries = hubs.includes(id) ? [...adapters.values()].map(([type,file])=>[type,`${type}/${file}`])
    : adapters.has(id) ? [adapters.get(id)] : generic.map(file=>[undefined,file])
  const files=[]
  for(const [type,name] of entries) {
    const rel=`${id}/${name}`
    const raw=read(rel)
    if (!raw) continue
    let data
    try { data=portableData(type,JSON.parse(raw.toString('utf8').replace(/^\uFEFF/,''))) }
    catch { throw Error('共享插件设置损坏，迁移已中止 / Invalid shared plugin settings') }
    if (data!==null && portableValue(data)) files.push({name,bytes:mergePluginData({type,data},null)})
  }
  return files
}

// Cordis bundle presence and explicit overrides, not a stale node_modules
// directory, decide which implementation owns each module independently.
export function profileSelection(bundles, rows) {
  const active = new Set(bundles), explicit = new Set(), aliases = new Map()
  for(const row of rows) {
    if(!object(row)) continue
    if(Array.isArray(row.insert)) for(const e of row.insert) if(e?.name) aliases.set(e.id || e.name,e.name)
  }
  for(const row of rows) for(const e of [...(Array.isArray(row?.insert)?row.insert:[]),row]) {
    const name = e?.name || aliases.get(e?.id) || e?.id
    if(!name) continue
    if(e.disabled===true || e.enabled===false || e.config?.enabled===false) { active.delete(name); explicit.add(name) }
    else if(e.name || e.disabled===false || e.config?.enabled===true) { active.add(name); explicit.delete(name) }
  }
  return {active,explicit}
}

export function pluginSources({mainHome,spaceHome,space,source,target,read,safe}) {
  const ids = new Set([...(space.plugins || []), ...adapters.keys()].filter(valid))
  const fromHub = activeHubId(mainHome,'desktop'), toHub = activeHubId(spaceHome)
  const entries = new Map()
  for(const id of ids) {
    if (companionName(id)) continue
    const adapter=adapters.get(id), viaHub=!!adapter && !!toHub && !target.active.has(id)
    const dest=viaHub ? `${toHub}/${adapter[0]}` : id
    // A checked preference is not evidence of a junction. A pre-existing
    // private directory is deliberately preserved and can receive a snapshot.
    const shared=!safe(spaceHome,path.join(spaceHome,'plugin-data',dest))
    const entry={id,viaHub,shared,files:[],skipped:[]}
    entries.set(id,entry)
    for(const file of adapter?[adapter[1]]:generic) {
      const rel=`${dest}/${file}`
      let src=`${id}/${file}`
      if(adapter && fromHub && !source.active.has(id)) src=`${fromHub}/${adapter[0]}/${file}`
      try {
        const srcFile=pluginFile(mainHome,src)
        if(!safe(mainHome,srcFile)) throw Error('link')
        const stat=fs.lstatSync(srcFile,{throwIfNoEntry:false})
        if(!stat) continue
        if(stat.size>8*1024*1024 || stat.nlink!==1 || !stat.isFile()) throw Error('invalid')
        const doc=JSON.parse(read(mainHome,srcFile).toString('utf8').replace(/^\uFEFF/,''))
        const data=portableData(adapter?.[0],doc)
        if(data===null) continue
        if(!portableValue(data)) {entry.skipped.push('protected');continue}
        entry.files.push({rel,data,type:adapter?.[0],label:adapter?`${adapter[0]}/${file}`:file})
      } catch { entry.skipped.push('invalid-or-linked') }
    }
  }
  return entries
}

// Validate only the transport schema. Do not import or reimplement a router,
// and do not silently rewrite unsupported fields into executable routing rules.
const fields = (v,keys) => object(v) && Object.keys(v).every(k=>keys.includes(k))
function routeTemplates(map,defaultId) {
  const str = (v,max) => typeof v === 'string' && v.trim() && v.length<=max
  const model = v => str(v.provider,200) && str(v.model,300) && (v.reasoningEffort==null || str(v.reasoningEffort,60))
  const keys = ['provider','model','reasoningEffort']
  const allowed = v => fields(v,keys) && model(v)
  const task = v => fields(v,[...keys,'task','notes']) && model(v) && str(v.task,480) && (v.notes==null || (typeof v.notes==='string' && v.notes.length<=300))
  const list = (v,validate,key) => v===undefined || (Array.isArray(v) && v.length<=64 && v.every(validate) && new Set(v.map(key)).size===v.length)
  if (defaultId!=null && defaultId!=='' && (typeof defaultId!=='string' || !Object.hasOwn(map,defaultId))) throw Error('Invalid router default')
  for(const [id,t] of Object.entries(map)) {
    if (!str(id,200) || Object.hasOwn(Object.prototype,id) || !fields(t,['id','name','allowedSubagents','taskRoutes','allowSelfSubagent','mainModelNote','createdAt','updatedAt']) ||
        (t.id!==undefined && t.id!==id) || !str(t.name,500) || (t.mainModelNote!=null && t.mainModelNote!=='') ||
        (t.allowSelfSubagent!==undefined && typeof t.allowSelfSubagent!=='boolean') ||
        ![t.createdAt,t.updatedAt].every(v=>v==null || typeof v==='string') ||
        (t.allowedSubagents!==null && !list(t.allowedSubagents,allowed,v=>JSON.stringify([v.provider,v.model]))) ||
        !list(t.taskRoutes,task,v=>v.task.trim().toLowerCase())) throw Error('Invalid router template')
  }
  return map
}

export function portableData(type,doc) {
  if(type==='router'||type==='gate') {
    const map=doc?.templates
    if(!map) return null
    if(!object(map) || !Object.values(map).every(object)) throw Error('invalid')
    if(!Object.keys(map).length) return null
    if(type==='router') {
      return {templates:routeTemplates(map,doc.defaultTemplateId),defaultTemplateId:doc.defaultTemplateId}
    }
    return {templates:map,defaultId:doc.defaultId}
  }
  if(type==='prompts') {
    if(!Array.isArray(doc?.items)) throw Error('invalid')
    const items=doc.items.map(({n,text,createdAt,updatedAt})=>{
      if(!Number.isSafeInteger(n)||n<=0||typeof text!=='string'||!text||text.length>20000) throw Error('invalid')
      return {n,text,createdAt,updatedAt}
    })
    return items.length?{items}:null
  }
  if(type==='picker') {
    const items=Array.isArray(doc)?doc:doc?.items
    if(!Array.isArray(items)||items.length>500||!items.every(x=>typeof x?.p==='string'&&typeof x?.m==='string')) throw Error('invalid')
    return items.length?items.map(({p,m})=>({p,m})):null
  }
  if(!object(doc)) throw Error('invalid')
  return Object.keys(doc).length ? doc : null
}

// Automatic sharing is stricter than an explicit export. Keep bindings, private
// notes, feature selection, accounts, whitelist and all unknown fields local.
export function sharedProjection(type,doc) {
  if (type==='router' || type==='gate') {
    if (!object(doc) || (doc.version!=null && doc.version!==1)) throw Error('Invalid templates')
    const map = doc.templates ?? {}
    if (!object(map) || !Object.values(map).every(object)) throw Error('Invalid templates')
    const key=type==='router'?'defaultTemplateId':'defaultId'
    if (type==='router') routeTemplates(map,doc[key])
    if (doc[key]!=null && doc[key]!=='' && (typeof doc[key]!=='string' || !Object.hasOwn(map,doc[key]))) throw Error('Invalid template reference')
    return { templates:map, ...(doc[key] ? {[key]:doc[key]} : {}) }
  }
  if (type==='picker') {
    const items=portableData(type,doc) || []
    if (!items.every(({p,m})=>[p,m].every(v=>v.trim() && v.length<=200))) throw Error('Invalid favorite')
    return {items}
  }
  if (type==='prompts') {
    const items=portableData(type,doc)?.items || []
    const next=1+Math.max(0,...items.map(x=>x.n))
    if (items.length>500 || new Set(items.map(x=>x.n)).size!==items.length || !Number.isSafeInteger(next) ||
        (doc.nextId!==undefined && (!Number.isSafeInteger(doc.nextId) || doc.nextId<next)) ||
        items.some(x=>![x.createdAt,x.updatedAt].every(v=>v==null || typeof v==='string' || Number.isSafeInteger(v)))) throw Error('Invalid palette')
    return {items,nextId:doc.nextId ?? next}
  }
  throw Error('Unknown shared settings')
}

export function mergePluginData({type,data},before) {
  const local=before===null ? {} : JSON.parse(before.toString('utf8').replace(/^\uFEFF/,''))
  if(!object(local) && !(type==='picker'&&Array.isArray(local))) throw Error('目标配置格式无效')
  const result=merge(type,data,local)
  if(before && isDeepStrictEqual(result,local)) return before
  return Buffer.from(JSON.stringify(result,null,2)+'\n')
}

function merge(type,data,local) {
  if(type==='router'||type==='gate') {
    if(local.templates!==undefined && !object(local.templates)) throw Error('目标模板格式无效')
    const templates={...local.templates}
    const out={version:1,...(type==='router'?{sessions:{}}:{}),...local,templates}
    for(const [id,value] of Object.entries(data.templates)) {
      const match=Object.hasOwn(templates,id) ? id : Object.keys(templates).find(k=>value.name && templates[k]?.name===value.name)
      const target=match || id
      const comparable=({id,createdAt,updatedAt,...rest})=>rest
      if(match && isDeepStrictEqual(comparable(templates[target]),comparable(value))) continue
      templates[target]={...value,...(value.id!==undefined?{id:target}:{})}
    }
    return out
  }
  if(type==='prompts') {
    if(local.items!==undefined && !Array.isArray(local.items)) throw Error('目标提示词格式无效')
    const key=text=>text.replace(/\r\n?/g,'\n')
    const items=[...(local.items || [])], used=new Set(items.map(x=>x.n)), texts=new Set(items.map(x=>key(x.text)))
    let nextId=Number.isSafeInteger(local.nextId)?Math.max(1,local.nextId):1
    for(const n of used) {if(!Number.isSafeInteger(n)||n<=0) throw Error('目标提示词编号无效');nextId=Math.max(nextId,n+1)}
    for(const item of data.items) {
      if(texts.has(key(item.text))) continue
      const n=nextId++
      items.push({...item,n});texts.add(key(item.text))
    }
    if(items.length>500) throw Error('提示词数量超过上限')
    return {version:1,...local,items,nextId}
  }
  if(type==='picker') {
    const items=[...(Array.isArray(local)?local:local.items || [])]
    for(const x of data) if(!items.some(y=>x.p===y.p && x.m===y.m)) items.push(x)
    if(items.length>500) throw Error('模型收藏超过 500 条')
    return Array.isArray(local)?items:{...local,items}
  }
  return mergePortable(local,data)
}
