// One writer per real Host. The hall only reads a bounded projection; it never
// needs to open a Session, retain an Agent, inspect a transcript or start a Host.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

const limit = 4 * 1024 * 1024
const validCount = n => Number.isSafeInteger(n) && n >= 0
const keyOf = id => typeof id === 'string' && id && id.length <= 512
  ? createHash('sha256').update(id).digest('hex') : null
const fields = ['working','waiting','unread','failed']
const empty = () => ({ working:0, waiting:0, unread:0, failed:0 })
const validKey = key => typeof key==='string' && /^[a-f0-9]{64}$/.test(key)
const validMark = row => Array.isArray(row) && validKey(row[0]) && ['failed','unread'].includes(row[1])

function location(home) {
  if (!home || !path.isAbsolute(home)) throw Error('Invalid attention home')
  const dir = fs.lstatSync(home)
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error('Invalid attention directory')
  const file = path.join(home,'.dshws-attention-v1.json')
  const stat = fs.lstatSync(file,{throwIfNoEntry:false})
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > limit)) throw Error('Invalid attention snapshot')
  return file
}

function load(home) {
  const fd = fs.openSync(location(home),'r')
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) return null
    const buf = Buffer.alloc(stat.size)
    if (fs.readSync(fd,buf,0,buf.length,0) !== buf.length) return null
    const data = JSON.parse(buf.toString())
    if (data?.v !== 1 || !fields.every(k=>validCount(data.counts?.[k])) || !Array.isArray(data.marks)) return null
    return data
  } finally { fs.closeSync(fd) }
}

/** Null is unknown, not idle. Never serialize reminder keys across instances. */
export function readAttention(home) {
  try {
    const data = load(home)
    return data && Object.fromEntries(fields.map(k=>[k,data.counts[k]]))
  } catch { return null }
}

function save(home, json) {
  if (Buffer.byteLength(json) > limit) throw Error('Attention snapshot too large')
  const file = location(home), temp = file+'.'+randomUUID()+'.tmp'
  const fd = fs.openSync(temp,'wx',0o600)
  try {
    try { fs.writeFileSync(fd,json) } finally { fs.closeSync(fd) }
    fs.renameSync(temp,file)
  } finally { try { fs.unlinkSync(temp) } catch {} }
}

/** A *confirmed* Host exit can have no final turn/end (e.g. killed by OOM).
 * Called by the owner after exit, never by a polling reader or on disconnect.
 * A normal stop only drops transient activity; previous unread marks survive.
 */
export function finishAttention(home,unexpected=false) {
  try {
    const data=load(home)
    if(!data || !Array.isArray(data.live) || !data.live.length)return false
    const marks=new Map(data.marks.filter(validMark)), counts=empty()
    const archived=new Set((Array.isArray(data.archived)?data.archived:[]).filter(validKey))
    if(unexpected===true)for(const key of data.live)if(validKey(key))marks.set(key,'failed')
    for(const [key,color] of marks)if(!archived.has(key))counts[color]++
    save(home,JSON.stringify({v:1,counts,marks:[...marks],archived:[...archived],live:[]}))
    return true
  } catch { return false }
}

/** Install once in main and once per workspace (never in the standalone hall).
 * The disposer also has opened(sessionId), for natural reminders surviving a
 * Host restart. This cannot acknowledge an in-process completion or an input.
 */
export function installAttention(ctx,home) {
  const marks = new Map(), inherited = new Set(), ends = new Map(), running = new Set()
  const hidden = new Set(), offs = [], abort = new AbortController()
  let last, stopped=false, warned=false, feed, waiting=new Set()
  const get = name => { try { return ctx?.get?.(name) ?? ctx?.[name] } catch { return undefined } }
  function warn() {
    if (warned) return
    warned=true
    try { ctx?.logger?.warn?.('会话提醒快照不可用 / Session reminders unavailable') } catch {}
  }
  try {
    for (const item of load(home)?.marks ?? []) {
      if (!validMark(item)) continue
      marks.set(item[0],item[1]); inherited.add(item[0])
    }
  } catch(e) { if(e?.code!=='ENOENT') warn() }

  function publish() {
    const counts=empty(), excluded=new Set(hidden)
    for (const id of get('workspaceRegistry')?.archivedSessionIds || []) excluded.add(keyOf(id))
    for (const key of waiting) if(!excluded.has(key)) counts.waiting++
    for (const key of running) if(!excluded.has(key) && !waiting.has(key)) counts.working++
    for (const [key,color] of marks) if (!excluded.has(key) && !waiting.has(key) && !running.has(key)) counts[color]++
    const live=[...new Set([...waiting,...running])].filter(key=>!excluded.has(key))
    const archived=[...marks.keys()].filter(key=>excluded.has(key))
    const json=JSON.stringify({v:1,counts,marks:[...marks],live,archived})
    if (last!==json) { save(home,json); last=json }
  }
  function update(fn) {
    if (stopped) return
    try { fn(); publish() } catch { warn() }
  }
  function watch(name,fn) {
    try {
      const off=ctx?.on?.(name,(...args)=>{ if (!stopped) try { fn(...args) } catch { warn() } },{global:true})
      if (typeof off==='function') offs.push(off)
    } catch { warn() }
  }
  function observe(session) {
    const key=keyOf(session?.id)
    if (key && session?.header?.origin==='subagent') hidden.add(key)
    return key
  }
  function state(agent,status) {
    const key=observe(agent?.session) || keyOf(agent?.id)
    if (key) status==='running' ? running.add(key) : running.delete(key)
  }
  // Like the official API controller, count requests by agentId, never by
  // eventId. Multiple cards in the same conversation still need one reply.
  function inputs() {
    const gateway=get('typertGateway')
    if (typeof gateway?.getPendingRemoteEvents!=='function') return
    const next=new Set()
    for(const {event,agentId} of gateway.getPendingRemoteEvents()) {
      if(event!=='approval/request' && event!=='user-questions/request') continue
      const key=keyOf(agentId)
      if(key) next.add(key)
    }
    waiting=next
  }
  watch('agent/status',({agent,status})=>update(()=>state(agent,status)))
  watch('agent/disposed',({agent})=>update(()=>state(agent,'idle')))
  watch('session/event',(session,event)=>{
    if (!['turn/start','turn/end'].includes(event?.type)) return
    const key=observe(session)
    if (!key || hidden.has(key)) return
    update(()=>{
      if (event.type==='turn/start') { running.add(key); return }
      running.delete(key)
      const {turn,reason}=event.data || {}
      const kind=reason?.kind
      if (!validCount(turn)) return
      // Official failed only covers 'error'. Preserve a proven interruption;
      // a user/parent stop is not a failed turn, nor a normal completion.
      const result=kind==='error'||kind==='interrupted' ? 'failed'
        : ['aborted','forked'].includes(kind) ? null : 'unread'
      ends.set(key,{turn,result}); inherited.delete(key)
      if (result) marks.set(key,result)
      else marks.delete(key)
    })
  })
  function reading(item) {
    const key=keyOf(item?.sessionId)
    if (!key || hidden.has(key) || !validCount(item.completedTurn) || !validCount(item.readTurn)) return
    const end=ends.get(key)
    if(end && item.completedTurn<end.turn) return
    inherited.delete(key)
    const color=end?.turn===item.completedTurn ? end.result : item.failed ? 'failed':'unread'
    if (item.manualUnread || (color && item.completedTurn>item.readTurn)) marks.set(key,color || 'unread')
    else marks.delete(key)
  }
  async function follow(service) {
    try {
      for await (const frame of service.follow(abort.signal)) {
        if (stopped || feed!==service) break
        if (frame?.type==='baseline' && Array.isArray(frame.items)) update(()=>frame.items.forEach(reading))
        if (frame?.type==='changed') update(()=>reading(frame.state))
      }
    } catch { /* reconnect on the next tick, keeping the last projection */ }
    finally { if (feed===service) feed=null }
  }
  function sample() {
    const service=get('sessionStatus')
    if (!feed && service?.follow) { feed=service; void follow(service) }
    update(inputs)
  }
  update(()=>{ for (const agent of get('agents')?.list?.() || []) state(agent,agent.status); inputs() })
  sample()
  const timer=setInterval(sample,1500); timer.unref?.()
  function dispose() {
    if (stopped) return
    stopped=true; abort.abort(); clearInterval(timer)
    for (const off of offs) try { off() } catch {}
    running.clear(); waiting.clear()
    try { publish() } catch { warn() }
  }
  dispose.opened=id=>{
    const key=keyOf(id)
    if (stopped || !key || !inherited.has(key)) return false
    update(()=>{ inherited.delete(key); marks.delete(key) })
    return true
  }
  return dispose
}
