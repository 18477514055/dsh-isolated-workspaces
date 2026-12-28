// No install, extraction or arbitrary path input. The on-disk declaration, real
// entrance and installed name must already agree. Only existing link scalars may move.
import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {parseDocument,parse,isScalar} from 'yaml'
import {inspectDesktopHealth} from './desktop-health.js'
import {withDesktopProfileLock} from './main-rescue.js'

const digest=b=>createHash('sha256').update(b).digest('hex')
const check=x=>{if(!x)throw Error('RECHECK')}
const join=path.join
function directory(p){check(fs.lstatSync(p).isDirectory()&&!path.relative(p,fs.realpathSync.native(p)));return p}
function bytes(p){
  const s=fs.lstatSync(p)
  check(s.isFile()&&s.nlink===1&&s.size>0&&s.size<=16*1024*1024&&!path.relative(p,fs.realpathSync.native(p)))
  return fs.readFileSync(p)
}
function save(p,b){fs.writeFileSync(p,b,{flag:'wx',mode:0o600,flush:true});check(bytes(p).equals(b))}
function swap(p,from,to){
  const tmp=p+'.repair-'+randomUUID()
  save(tmp,to)
  try {check(bytes(p).equals(from));fs.renameSync(tmp,p)}
  finally {if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
}
function patch(raw,pins){
  let text=raw.toString('utf8');check(Buffer.from(text).equals(raw))
  const doc=parseDocument(text);check(!doc.errors.length&&!doc.warnings.length)
  const data=doc.toJS({maxAliasCount:0}),edits=[]
  check(data.lockfileVersion==='9.0'&&isDeepStrictEqual(Object.keys(data.importers),['.']))
  for(const [name,spec] of pins){
    for(const k of ['specifier','version']){
      const node=doc.getIn(['importers','.','dependencies',name,k],true)
      check(isScalar(node)&&typeof node.value==='string'&&node.value.startsWith('link:')&&!node.anchor&&node.range)
      const value=k==='version'?spec.replaceAll('\\','/'):spec
      if(value===node.value)continue
      const [start,end]=node.range
      const str=node.type==='PLAIN'&&!/[:#]\s|\s#|[\r\n\[\]{},]/.test(value)?value:JSON.stringify(value)
      edits.push({start,end,str})
      data.importers['.'].dependencies[name][k]=value
    }
  }
  for(const {start,end,str} of edits.sort((a,b)=>b.start-a.start))text=text.slice(0,start)+str+text.slice(end)
  check(isDeepStrictEqual(data,parse(text,{maxAliasCount:0})))
  return {next:Buffer.from(text),count:edits.length}
}
function plan(home,selected){
  const profile=directory(join(directory(join(directory(home),'profiles')),'desktop'))
  const nm=directory(join(profile,'node_modules')),store=directory(join(nm,'.pnpm'))
  const files=[join(profile,'package.json'),join(profile,'pnpm-lock.yaml'),join(store,'lock.yaml')]
  const before=files.map(bytes),deps=JSON.parse(before[0]).dependencies
  const health=inspectDesktopHealth(home)
  check(health.issues.length===0)
  const eligible=health.rows.filter(r=>r.kind==='link'&&r.issues.length&&r.issues.every(k=>['lock_specifier','lock_version'].includes(k)))
  const names=selected??eligible.map(r=>r.name)
  check(names.length>0&&names.length<=100&&new Set(names).size===names.length)
  const evidence=[]
  const pins=names.map(name=>{
    check(eligible.some(r=>r.name===name)&&/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(name))
    const spec=deps[name],entry=join(nm,name)
    check(spec.startsWith('link:')&&!/[\r\n\0]/.test(spec)&&fs.lstatSync(entry).isSymbolicLink())
    const declared=path.resolve(profile,spec.slice(5)),real=fs.realpathSync.native(entry)
    check(!path.relative(declared,real)&&!path.relative(path.resolve(path.dirname(entry),fs.readlinkSync(entry)),real))
    const pkg=bytes(join(real,'package.json'));check(JSON.parse(pkg).name===name)
    evidence.push([name,real,digest(pkg)])
    return [name,spec]
  })
  const edits=before.slice(1).map(b=>patch(b,pins)),after=[before[0],...edits.map(e=>e.next)]
  const result=inspectDesktopHealth(home,{overlay:new Map(files.map((f,i)=>[f,after[i]]))})
  check(!result.issues.length && names.every(n=>result.rows.find(r=>r.name===n)?.issues.length===0))
  check(result.rows.every(r=>names.includes(r.name)||isDeepStrictEqual(r.issues,health.rows.find(x=>x.name===r.name)?.issues)))
  const hash=digest(JSON.stringify([before.map(digest),after.map(digest),evidence]))
  return {profile,files,before,after,hash,names,count:edits[0].count+edits[1].count}
}

export function createLinkRepair(home){
  const tickets=new Map()
  return {
    preview(session,selected){
      check(session)
      const {names,count,hash}=plan(home,selected)
      if(tickets.size>=24)tickets.delete(tickets.keys().next().value)
      const ticket=randomUUID()
      tickets.set(ticket,{session,hash,names,expires:Date.now()+120000})
      return {ticket,names:[...names],count}
    },
    apply(session,{ticket,confirmed}){
      const saved=tickets.get(ticket);tickets.delete(ticket)
      check(session&&confirmed===true&&saved?.session===session&&Date.now()<saved.expires)
      const profile=directory(join(home,'profiles','desktop'))
      return withDesktopProfileLock(profile,()=>{
        const {files,before,after,names,count,hash}=plan(home,saved.names)
        check(hash===saved.hash)
        const parent=join(home,'workspace-install-backups')
        if(!fs.existsSync(parent))fs.mkdirSync(parent,{mode:0o700})
        const id='link-repair-'+randomUUID(),folder=join(directory(parent),id)
        fs.mkdirSync(folder,{mode:0o700})
        before.forEach((data,i)=>save(join(folder,i+'-'+path.basename(files[i])+'.bak'),data))
        save(join(folder,'receipt.json'),Buffer.from(JSON.stringify({names,count,before:before.map(digest),after:after.map(digest)},null,2)))
        const changed=[]
        try {
          for(const i of [1,2]){
            check(bytes(files[0]).equals(before[0]))
            if(!before[i].equals(after[i])){swap(files[i],before[i],after[i]);changed.push(i)}
          }
          const status=inspectDesktopHealth(home)
          check(!status.issues.length&&names.every(n=>status.rows.find(r=>r.name===n)?.issues.length===0))
          check(files.every((p,i)=>bytes(p).equals(after[i])))
        }catch(err){
          let incomplete=false
          for(const i of changed.reverse())try{swap(files[i],after[i],before[i])}catch{incomplete=true}
          if(incomplete)throw Object.assign(Error('REVIEW_BACKUP'),{backupId:id})
          throw err
        }
        return {ok:true,backupId:id,names,count}
      })
    }
  }
}
