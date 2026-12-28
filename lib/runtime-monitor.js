// A Host owns its flight recorder. No IPC dependency on a living renderer or
// desktop Host, no polling the session store, and no shared plugin-data paths.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import v8 from 'node:v8'
import { performance, PerformanceObserver, constants } from 'node:perf_hooks'
import { isValidSpaceId, resolveSpaceHome } from './paths.js'
import { classifyFailure } from './hall/failure-kind.js'

const intervalMs = 10000, slots = 720, width = 512
const folder = '.dshws-monitor-v1'
const fields = ['at','pid','uptimeSec','heapUsed','heapTotal','heapLimit','rss','external','arrayBuffers',
  'freeRam','totalRam','cpuPct','lagMs','eluPct','gcCount','gcMs','majorGc','handles',
  'tools','turns','errors','steps','mcpChanges','events']
const round = n => Math.round(n * 10) / 10
const mib = n => round(n / 1048576)
const info = p => fs.lstatSync(p, {throwIfNoEntry:false})
function localDir(p, create = false) {
  const s = info(p)
  if (s?.isDirectory() && !s.isSymbolicLink()) return p
  if (!s && create) { fs.mkdirSync(p,{mode:0o700}); return p }
  throw Error('Recorder directory unavailable')
}
function directory(home, create = false) {
  if (!home || !path.isAbsolute(home)) throw Error('Invalid Host home')
  return localDir(path.join(localDir(home),folder),create)
}
function checked(file, limit) {
  const s = info(file)
  if (s && (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > limit)) throw Error('Invalid recorder file')
  return s
}
function bounded(file, limit) {
  if (!checked(file,limit)) return Buffer.alloc(0)
  const fd = fs.openSync(file,'r')
  try {
    const size = Math.min(fs.fstatSync(fd).size,limit)
    const b = Buffer.alloc(size)
    return b.subarray(0,fs.readSync(fd,b,0,size,0))
  } finally { fs.closeSync(fd) }
}

// Fixed-size rows: overwrite just 512 bytes per tick. A torn last row cannot
// invalidate the rest of the run. Only finite numeric columns leave this module.
function rows(dir, name) {
  const buf = bounded(path.join(dir,name),slots*width), result = []
  for (let i=0; i+width<=buf.length; i+=width) {
    try {
      const values = JSON.parse(buf.toString('utf8',i,i+width))
      if (!Array.isArray(values) || values.length!==fields.length || !values.every(x=>x===null || (Number.isFinite(x)&&x>=0))) continue
      if (!Number.isSafeInteger(values[0]) || !Number.isSafeInteger(values[1]) || !values[1]) continue
      const p = {}
      for (let j=0;j<fields.length;j++) p[fields[j]]=values[j]
      result.push(p)
    } catch {}
  }
  return result.sort((a,b)=>a.at-b.at)
}

export function recorder(home) {
  const dir = directory(home,true), file = path.join(dir,'current'), old = path.join(dir,'previous')
  let cursor=0
  const current=checked(file,slots*width)
  if (current?.size) {
    const bytes=bounded(file,slots*width)
    let latest=0, pid=0
    for(let i=0;i+width<=bytes.length;i+=width) {
      try {
        const v=JSON.parse(bytes.toString('utf8',i,i+width))
        if (Array.isArray(v)&&v.length===fields.length&&Number.isSafeInteger(v[0])&&v[0]>latest&&Number.isFinite(v[2])) {
          latest=v[0];pid=v[1];cursor=i/width+1
        }
      } catch {}
    }
    // Plugin reload in the same process is not a new run. Reject reused PIDs.
    if (latest && (pid!==process.pid || latest<performance.timeOrigin-1)) {
      checked(old,slots*width)
      fs.renameSync(file,old); cursor=0
    }
  }
  return p=>{
    const json = JSON.stringify(fields.map(k=>p[k]??null))
    if (json.length>=width) return
    const row=Buffer.from(json.padEnd(width-1)+'\n')
    directory(home)
    const fd=fs.openSync(file,checked(file,slots*width)?'r+':'wx',0o600)
    try {
      const s=fs.fstatSync(fd)
      if(!s.isFile() || s.nlink!==1) return
      if(fs.writeSync(fd,row,0,width,(cursor%slots)*width)===width) cursor++
    } finally { fs.closeSync(fd) }
  }
}

const empty = ()=>({tools:0,turns:0,errors:0,steps:0,mcpChanges:0,events:0,gcCount:0,gcMs:0,majorGc:0})
export function startRuntimeMonitor(ctx,home) {
  if(!home || !path.isAbsolute(home)) return
  let write, observer, stopped=false, counters=empty(), last, warned=false
  const offs=[]
  function on(event,fn) {
    try { const off=ctx?.on?.(event,fn); if(typeof off==='function') offs.push(off) } catch {}
  }
  on('session/event',(_,e)=>{
    try {
      counters.events++
      if (e?.type==='tool/call') counters.tools++
      if (e?.type==='step/end') counters.steps++
      if (e?.type==='turn/end') { counters.turns++; if (e.data?.reason?.kind==='error') counters.errors++ }
      if (e?.type==='tool/result' && e.data?.message?.isError===true) counters.errors++
    } catch {}
  })
  on('mcp-manager/status',()=>{counters.mcpChanges++})
  try {
    observer=new PerformanceObserver(list=>{
      for(const e of list.getEntries()) {
        counters.gcCount++; counters.gcMs+=e.duration
        if(e.detail?.kind===constants.NODE_PERFORMANCE_GC_MAJOR) counters.majorGc++
      }
    })
    observer.observe({entryTypes:['gc']})
  } catch { observer=undefined }
  function tick() {
    if(stopped) return
    try {
      const now=performance.now(), cpu=process.cpuUsage(), elu=performance.eventLoopUtilization()
      const ms=last ? now-last.now : 0, mem=process.memoryUsage()
      const p={...counters,at:Date.now(),pid:process.pid,uptimeSec:Math.floor(process.uptime()),
        heapUsed:mib(mem.heapUsed),heapTotal:mib(mem.heapTotal),heapLimit:mib(v8.getHeapStatistics().heap_size_limit),
        rss:mib(mem.rss),external:mib(mem.external),arrayBuffers:mib(mem.arrayBuffers),
        freeRam:mib(os.freemem()),totalRam:mib(os.totalmem()),handles:process.getActiveResourcesInfo?.().length??null,
        cpuPct:ms>0 ? round((cpu.user+cpu.system-last.cpu.user-last.cpu.system)/(10*ms)):null,
        lagMs:last ? round(Math.max(0,ms-intervalMs)):null,
        eluPct:last ? round(100*performance.eventLoopUtilization(elu,last.elu).utilization):null,
        gcMs:observer ? round(counters.gcMs):null}
      if(!observer) p.gcCount=p.majorGc=null
      last={now,cpu,elu}; counters=empty()
      write??=recorder(home)
      write(p)
    } catch {
      if(!warned) { warned=true; try { ctx?.logger?.warn?.('Host 监测写入失败 / Host sampling unavailable') } catch {} }
    }
  }
  tick()
  const timer=setInterval(tick,intervalMs); timer.unref?.()
  return ()=>{
    stopped=true; clearInterval(timer); observer?.disconnect()
    for(const off of offs) try{off()}catch{}
  }
}

export function recordSpaceFailure(home,stderr,code) {
  try {
    const dir=directory(home,true), file=path.join(dir,'failure')
    const text=stderr.slice(-50).map(line=>line.slice(0,512)).join('\n')
    const failure={kind:classifyFailure(text),stage:'host',at:new Date().toISOString(),exitCode:code}
    fs.writeFileSync(file,JSON.stringify(failure),{flag:checked(file,1024)?'w':'wx',mode:0o600})
  } catch {}
}
function lastFailure(home,main,hall) {
  try {
    let f=main && hall?.mainFailure
    if (!f && main) {
      const data=localDir(path.join(home,'plugin-data'))
      const plugin=localDir(path.join(data,'dsh-isolated-workspaces'))
      f=JSON.parse(bounded(path.join(plugin,'main-last-failure.json'),65536).toString())
    } else if (!main) f=JSON.parse(bounded(path.join(directory(home),'failure'),1024).toString())
    const kind=main ? classifyFailure(String(f.detail||'')+'\n'+String(f.summary||'')) : f.kind
    const stage=['host','renderer','startup','web-boot'].includes(f.stage)?f.stage:'other'
    return {kind:['oom','fatal'].includes(kind)?kind:stage,stage,at:new Date(f.at).toISOString(),exitCode:Number.isInteger(f.exitCode)?f.exitCode:null}
  } catch { return null }
}

export function runtimeView({mainHome,registry,hostManager,hall}, id) {
  const instances=[{id:'main',name:'main',state:hall?.mainStatus?.state || (hall?'stopped':'running')}]
  try {
    for(const sp of registry.list({includeArchived:false})) {
      if(!isValidSpaceId(sp.id)) continue
      let state='unknown'
      try { state=hostManager.getStatus(sp.id).state } catch {}
      instances.push({id:sp.id,name:sp.name,state})
    }
  } catch {} // A damaged registry must not hide main's history.
  const selected=instances.find(s=>s.id===id)
  if(!selected) return {ok:false,error:'Unknown instance'}
  let points=[],previous=[],failure=null
  try {
    localDir(mainHome)
    if(id!=='main') localDir(path.join(mainHome,'workspaces'))
    const home=id==='main'?mainHome:localDir(resolveSpaceHome(mainHome,id))
    failure=lastFailure(home,id==='main',hall)
    const dir=directory(home)
    try { points=rows(dir,'current') } catch {}
    try { previous=rows(dir,'previous') } catch {}
  } catch {}
  const age=Date.now()-(points.at(-1)?.at||0)
  const stale=!points.length || age<0 || age>intervalMs*3 || !['running','keepalive'].includes(selected.state)
  return {ok:true,intervalMs,id,instances,stale,points,previous,failure}
}
