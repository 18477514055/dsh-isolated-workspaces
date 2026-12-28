import net from 'node:net'
import { createHash } from 'node:crypto'
import path from 'node:path'

// Process-bound mutex for the *complete* read/check/commit. No stale lock-file
// deletion race. A busy OS endpoint is a conflict, never permission to proceed.
// Windows named pipes use first-instance semantics in libuv. Loopback fallback
// on other platforms only excludes extra operations on a port collision.
export async function withLabMutex(dir, fn) {
  const key = createHash('sha256').update(path.resolve(dir).toLowerCase()).digest('hex')
  const server = net.createServer(socket => socket.destroy())
  const options = process.platform === 'win32'
    ? {path:`\\\\.\\pipe\\dsh-ws-lab-write-${key}`,exclusive:true}
    : {host:'127.0.0.1',port:20000 + parseInt(key.slice(0,8),16)%24000,exclusive:true}
  await new Promise((resolve,reject) => {
    server.once('error',()=>reject(Object.assign(Error('LAB_WRITE_LOCKED'),{code:'LAB_WRITE_LOCKED'})))
    server.listen(options,resolve)
  })
  try { return await fn() } finally { await new Promise(resolve=>server.close(resolve)) }
}
