// A controller prompt acknowledges admission, NOT the end of a turn. DSH carries
// request.requestId as user/message.source.rpcId. Claim only the matching inbox
// item for this workspace+session, then keep its projection for tool continuations.
// No default/fork listeners and no writes to the conversation's durable choice.
export function installRoleHooks(ctx, keyOf) {
  const waiting = new Map(), active = new Map()
  function reserve(id,requestId,roleId) {
    const key=keyOf(id)
    if (!requestId || waiting.has(requestId) || waiting.size>=1024) throw Error('委托角色队列已满或请求重复 / Role queue full or duplicate request')
    const entry={key,roleId}
    waiting.set(requestId,entry)
    // A permanently removed inbox item cannot be claimed. Bound retained IDs even
    // when the session was unloaded without emitting a cancellation event.
    const expiry=setTimeout(release,24*60*60*1000)
    expiry.unref?.()
    function release() {
      clearTimeout(expiry)
      if (waiting.get(requestId)===entry) waiting.delete(requestId)
    }
    entry.release=release
    return release
  }
  function end(key,row) {
    if (active.get(key)!==row) return
    row.signal?.removeEventListener?.('abort',row.abort)
    active.delete(key)
  }
  function claim(id,payload) {
    const key=keyOf(id), prior=active.get(key)
    if (!payload?.signal || payload.signal.aborted) return undefined
    const same=prior && prior.signal===payload.signal && prior.turn===payload.turn
    if (prior && !same) end(key,prior)
    const messages=(payload.messages || []).filter(m=>m?.role==='user' && m.source?.kind==='user')
    let match
    for (const m of messages) {
      const entry=waiting.get(m.source.rpcId)
      if (!entry || entry.key!==key) continue
      entry.release()
      match=entry
    }
    if (same && !match) return prior
    if (same) end(key,prior)
    const row={signal:payload.signal,turn:payload.turn,roleId:match?.roleId,delegated:!!match}
    row.abort=()=>end(key,row)
    active.set(key,row)
    row.signal.addEventListener?.('abort',row.abort,{once:true})
    return row
  }
  const off=ctx?.on?.('session/event',(session,event)=>{
    if (event?.type!=='turn/end') return
    const id=session?.header?.id || session?.id || (typeof session==='string' ? session : '')
    if (!id) return
    try {
      const key=keyOf(id), row=active.get(key)
      if (row && row.turn===event.data?.turn) end(key,row)
    } catch { /* unrelated session identity */ }
  })
  return { reserve, claim, current:id=>active.get(keyOf(id)), dispose(){
    if (typeof off==='function') off()
    for (const entry of waiting.values()) entry.release()
    for (const [key,row] of active) end(key,row)
  }}
}
