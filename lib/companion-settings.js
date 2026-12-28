// Human settings only. The native desktop profile owns registration. Do not
// change dependencies, package sources, lockfiles, install state or YAML.
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parseDocument } from 'yaml'
import { withDesktopProfileLock } from './main-rescue.js'
import { verifiedCompanion } from './companion.js'
import { writeFileAtomic } from './fs-utils.js'

const ids={hub:['dsh-session-axis','dsh-session-hub'],ledger:['dsh-ledger-memory']}
const invalid='主端档案不可读或已变化，请刷新 / Invalid or changed desktop profile; refresh first'
const unavailable='未找到已核验的配套插件 / Verified companion not installed'
const manual='官方插件设置已停用或另有装配，请先在官方设置核对 / Check the native plugin settings before enabling'
const ensure=(ok,message=invalid)=>{ if (!ok) throw Error(message) }
const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false})
function folder(home) {
  ensure(typeof home==='string' && path.isAbsolute(home))
  const dir=path.join(home,'profiles','desktop')
  for(let at=dir;at!==path.dirname(at);at=path.dirname(at)) ensure(stat(at)?.isDirectory())
  return dir
}
function text(file) {
  const s=stat(file)
  if (!s) return null
  ensure(s.isFile() && s.nlink===1 && s.size<=8*1024*1024)
  const raw=fs.readFileSync(file)
  ensure(raw.length===s.size && raw.equals(Buffer.from(raw.toString('utf8'))))
  return raw.toString('utf8')
}
function inspect(home) {
  const dir=folder(home),file=path.join(dir,'package.json'),patch=path.join(dir,'cordis.patch.yml')
  const raw=text(file),yaml=text(patch)
  ensure(raw)
  let doc,rows=[]
  try {
    doc=JSON.parse(raw.replace(/^\uFEFF/,''))
    if (yaml) {
      const parsed=parseDocument(yaml,{logLevel:'silent'})
      ensure(!parsed.errors.length)
      rows=parsed.toJS({maxAliasCount:50}) ?? []
    }
  } catch { throw Error(invalid) }
  const bundles=doc?.dsh?.profile?.bundles
  ensure(Array.isArray(bundles) && Array.isArray(rows))
  const installed={},active={},overridden=new Set()
  const inserted=rows.flatMap(row=>Array.isArray(row?.insert)?row.insert:[])
  for (const kind of Object.keys(ids)) {
    installed[kind]=ids[kind].filter(id=>verifiedCompanion(home,id,'desktop'))
    for (const id of installed[kind]) {
      if (inserted.some(e=>e?.name===id || e?.id===id) || rows.some(e=>(e?.id===id || e?.name===id) &&
          (e.disabled===true || e.enabled===false || e.config?.enabled===false || e.remove===true || (e.name && e.name!==id)))) overridden.add(id)
    }
    active[kind]=installed[kind].filter(id=>bundles.includes(id) && !overridden.has(id))
  }
  return {dir,file,patch,raw,yaml,doc,bundles,installed,active,overridden}
}

export function readMainCompanions(home,policy={}) {
  const features={...policy.features,hub:'off',ledger:'off'}
  try {
    const {active}=inspect(home)
    for (const kind of Object.keys(ids)) if (active[kind].length) features[kind]='external'
  } catch { /* Invalid or absent profiles are never an activation grant. */ }
  return {...policy,features}
}

// Preserve the bytes outside dsh.profile.bundles, including unrelated data,
// original line endings and BOM. Reject duplicate JSON keys and unclear spans.
function editBundles({raw,doc},next) {
  const bom=raw.startsWith('\uFEFF')?'\uFEFF':'', src=raw.slice(bom.length)
  const parsed=parseDocument(src,{logLevel:'silent',schema:'json'})
  const node=parsed.getIn(['dsh','profile','bundles'],true)
  ensure(!parsed.errors.length && node?.range)
  const [start,end]=node.range,prev=src.slice(start,end)
  ensure(prev.startsWith('[') && prev.endsWith(']') && isDeepStrictEqual(JSON.parse(prev),doc.dsh.profile.bundles))
  const indent=prev.match(/\r?\n[\t ]+(?=")/)?.[0]
  const body=indent && next.length ? '['+indent+next.map(v=>JSON.stringify(v)).join(','+indent)+(prev.match(/\r?\n[\t ]*(?=\]$)/)?.[0] || '\n')+']' : JSON.stringify(next)
  const after=src.slice(0,start)+body+src.slice(end)
  ensure(isDeepStrictEqual(JSON.parse(after),{...doc,dsh:{...doc.dsh,profile:{...doc.dsh.profile,bundles:next}}}))
  return bom+after
}

export function saveMainCompanions(home,previousPolicy,nextPolicy,save) {
  const previous=previousPolicy?.features || {},next=nextPolicy?.features || {}
  const changed=Object.keys(ids).filter(k=>Object.hasOwn(next,k) && (previous[k] ?? 'off')!==next[k])
  if (!changed.length) return save()
  const dir=folder(home)
  ensure(!stat(path.join(dir,'lock')) && !stat(path.join(dir,'.hall-update.lock')),'主端正在更新 / Desktop profile busy')
  return withDesktopProfileLock(dir,()=>{
    const state=inspect(home), {file,patch,raw,yaml,installed,active,overridden,doc}=state
    let bundles=[...state.bundles]
    const touched=[]
    for (const kind of changed) {
      ensure(['off','external'].includes(next[kind]))
      ensure(installed[kind].length,unavailable)
      ensure((active[kind].length?'external':'off')===(previous[kind] || 'off'))
      if (next[kind]==='external') {
        const id=installed[kind][0]
        ensure(!overridden.has(id) && !doc.dshWorkspacesSuspended,manual)
        if (kind==='hub') {
          const [axis,old]=ids.hub, data=path.join(home,'plugin-data')
          ensure(!stat(data) || stat(data).isDirectory())
          const modern=stat(path.join(data,axis)),legacy=stat(path.join(data,old))
          ensure((!modern || modern.isDirectory()) && (id!==old || !modern),'请先核对中枢数据版本 / Check the Axis data version before downgrading')
          if (!modern && legacy) ensure(legacy.isDirectory() && installed.hub.includes(old),'旧中枢数据来源未确认 / Legacy Session Hub data has not been verified')
        }
        ensure(typeof doc.dependencies?.[id]==='string',unavailable)
        bundles.push(id);touched.push(id)
      } else {
        touched.push(...active[kind]);bundles=bundles.filter(id=>!active[kind].includes(id))
      }
    }
    const after=editBundles(state,bundles)
    ensure(touched.every(id=>verifiedCompanion(home,id,'desktop')),unavailable)
    ensure(folder(home)===dir && text(file)===raw && text(patch)===yaml && !stat(path.join(dir,'.hall-update.lock')))
    writeFileAtomic(file,after)
    const rollback=()=>{
      ensure(folder(home)===dir && text(file)===after,'主端档案已被其他操作更新，未覆盖 / Concurrent desktop update preserved')
      writeFileAtomic(file,raw)
      ensure(text(file)===raw)
    }
    let result
    try {
      ensure(text(file)===after && text(patch)===yaml)
      result=save()
      ensure(typeof result?.then!=='function','需要同步保存 / Synchronous policy save required')
    } catch (error) {
      try { rollback() } catch (restore) { throw new AggregateError([error,restore],'主端保存中断，请核对档案 / Check desktop profile after interrupted save') }
      throw error
    }
    if (result===false || result?.ok===false) rollback()
    return result
  })
}
