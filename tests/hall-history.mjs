import {test} from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {randomBytes} from 'node:crypto'
import zlib from 'node:zlib'
import {safeRemoveDir} from '../lib/fs-utils.js'
import {historyAsync,runHistory} from '../lib/session-history.js'

const uuid='ed95cb14-5369-4037-8895-192cbaa99318', sid='session-'+uuid
const line=row=>Buffer.from(JSON.stringify(row)+'\n')
const user=(seq,content)=>line({type:'user/message',seq,data:{source:{kind:'user'},content}})
const zip=b=>zlib.zstdCompressSync(b)
function fixture(t) {
  const mainHome=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'hist-'))
  t.after(()=>safeRemoveDir(mainHome))
  const spaces=[{id:'ws-a',state:'stopped'},{id:'ws-b',state:'running'}]
  const make=(space,id,content,compressed=false)=>{
    const dir=path.join(mainHome,space==='main'?'':`workspaces/${space}`,'sessions','proj',id)
    fs.mkdirSync(dir,{recursive:true})
    const file=path.join(dir,compressed?'session.v4.jsonl.zstd':'session.v4.jsonl')
    fs.writeFileSync(file,content);return file
  }
  return {make,mainHome,spaces,search:opts=>runHistory({mainHome,spaces,action:'search',...opts})}
}
test('archive larger than 24 MiB on both sides, large frame, split UTF-8, no tool or injected text',async t=>{
  const {make,mainHome,spaces}=fixture(t)
  if (!zlib.zstdCompressSync) return t.skip('Node with zstd required')
  const file=make('ws-a',sid,zip(line({type:'session',id:sid,cwd:'here'})),true)
  const frame=zip(line({type:'tool/result',content:randomBytes(1400000).toString('base64')}))
  for(let i=0;i<19;i++)fs.appendFileSync(file,frame)
  assert.ok(fs.statSync(file).size>24*1024**2)
  const msg=user(10,'split 中 文'), idx=msg.indexOf('中')+1
  for(const part of [msg.subarray(0,idx),msg.subarray(idx),line({type:'user/message',data:{content:'hidden'}}),
    line({type:'user/message',data:{source:{kind:'plugin'},content:'hidden'}}),line({type:'assistant/message',seq:11,data:{message:{content:[{type:'thinking',text:'hidden'},{type:'toolCall',name:'hidden'},{type:'text',text:'answer'}]}}}),user(12,'end')])fs.appendFileSync(file,zip(part))
  const query=opts=>historyAsync({mainHome,spaces,action:'read',sessionId:uuid,...opts})
  const p=await query({lastMessages:2})
  assert.equal(p.messageCount,3,p.error);assert.equal(p.nextBeforeSeq,11);assert.deepEqual(p.recentMessages.map(r=>r.text),['answer','end'])
  const prev=await query({beforeSeq:p.nextBeforeSeq});assert.equal(prev.recentMessages[0].text,'split 中 文');assert.equal(prev.hasMore,false)
  assert.equal((await query({action:'search',query:'hidden'})).sessions.length,0)
  assert.equal((await query({action:'search',query:'here 中 answer'})).sessions[0].matches.at(-1).seq,11)
})
test('pagination is stable on ties, bound to query and scope; main is explicit, duplicate IDs fail closed',t=>{
  const {make,search}=fixture(t)
  for(const [sp,id] of [['ws-a',sid],['ws-b','session-item'],['main','session-main']]){
    const file=make(sp,id,user(1,'find'));fs.utimesSync(file,2,2)
  }
  const first=search({limit:1,query:'find'}), next=search({limit:1,cursor:first.nextCursor,query:'find'})
  assert.ok(first.nextCursor);assert.notEqual(first.sessions[0].spaceId,next.sessions[0].spaceId);assert.equal(next.nextCursor,null)
  assert.throws(()=>search({cursor:first.nextCursor,query:'other'}),/INVALID_CURSOR/)
  assert.equal(search({spaces:[{id:'main',mainProfile:true}]}).sessions[0].sessionId,'session-main')
  assert.equal(search({query:uuid}).sessions[0].sessionId,sid)
  make('ws-b',uuid,user(2,'other'))
  assert.equal(search({action:'read',sessionId:sid}).error,'AMBIGUOUS_ID')
  assert.equal(search({action:'read',sessionId:'missing'}).error,'NOT_FOUND')
})
test('corruption, changed IDs, linked roots and cancellation are distinct from a miss',async t=>{
  const {make,search,mainHome,spaces}=fixture(t)
  const read=sessionId=>search({action:'read',sessionId})
  make('ws-a','broken','invalid');assert.equal(read('broken').error,'EMPTY_OR_INVALID')
  make('ws-a','wrong',line({type:'session',id:'other'}));assert.equal(read('wrong').error,'ID_MISMATCH')
  make('ws-a','partial',Buffer.concat([user(1,'fine'),Buffer.from('{')]))
  assert.equal(read('partial').warnings[0].code,'BAD_LINES')
  if(zlib.zstdCompressSync){make('ws-a','truncated',zip(user(4,'text')).subarray(0,-1),true);assert.equal(read('truncated').error,'TRUNCATED_FRAME')}
  const file=make('ws-a','hard',user(1,'hard link'));fs.linkSync(file,path.join(mainHome,'other'))
  assert.equal(read('hard').error,'UNSAFE_FILE')
  fs.mkdirSync(path.join(mainHome,'workspaces','ws-b'));fs.symlinkSync(path.join(mainHome,'workspaces','ws-a','sessions'),path.join(mainHome,'workspaces','ws-b','sessions'),'junction')
  assert.equal(search({spaces:[spaces[1]],sessionId:'partial',action:'read'}).error,'UNSAFE_ROOT')
  const p=search({});assert.equal(p.partial,true);assert.ok(p.warningCount>=4)
  assert.equal((await historyAsync({mainHome,spaces},AbortSignal.abort())).error,'CANCELLED')
})
