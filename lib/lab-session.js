// Optional instrumentation, installed once into a fresh lab only. The generated
// package has no dependency on the workspace plugin or the originating profile.
import fs from 'node:fs'
import path from 'node:path'
import { writeJsonAtomic } from './fs-utils.js'

const name = 'dsh-lab-session-bridge'
const route = `/${name}/session`
const owned = new WeakMap() // host handle -> IDs issued in this boot, never a session lookup API

function validId(id) {
  return typeof id === 'string' && /^(?:session-)?[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)
}

// Shared by both ends. Do not forward manager fields, caller context, arbitrary
// controller options, authentication material or permission overrides.
function payload(args, outer = false) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null
  const { sessionAction, sessionId, model, prompt } = args
  const keys = ['sessionAction']
  if (outer) {
    if (args.action !== undefined && args.action !== 'session') return null
    keys.push('action', 'id')
  }
  const body = { sessionAction }
  if (sessionAction === 'create') {
    keys.push('model')
    if (model !== undefined) {
      if (typeof model !== 'string' || model.length > 256 || !/^[\w.-]+\/[\w.-]+(?:[/:][\w.-]+)*$/.test(model)) return null
      body.model = model
    }
  } else {
    if (!['status','send','abort'].includes(sessionAction) || !validId(sessionId)) return null
    keys.push('sessionId')
    body.sessionId = sessionId
    if (sessionAction === 'send') {
      keys.push('prompt')
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 16000 || prompt.includes('\0')) return null
      if (/\b(?:authorization|cookie|api[-_ ]?key|password|token|secret)\s*[:=]|\bbearer\s+\S|\b(?:sk-|sec_)[\w-]{8,}|-----BEGIN [\w ]*PRIVATE KEY-----/i.test(prompt)) return null
      body.prompt = prompt
    }
  }
  return Object.keys(args).every(k => keys.includes(k)) ? body : null
}

function physical(dir) {
  const st = fs.lstatSync(dir)
  if (!st.isDirectory() || st.isSymbolicLink() || path.relative(dir, fs.realpathSync.native(dir))) throw Error('Invalid lab directory')
  return dir
}

// Stringified into the lab package. Do not capture any manager or host objects.
function apply(ctx) {
  const env = process.env
  if (env.DSH_LAB_CHILD !== '1' || env.DSH_PROFILE !== 'desktop' || env.DSH_WORKSPACE_ID || !path.isAbsolute(env.DSH_HOME || '')) return
  const work = path.dirname(env.DSH_HOME)
  const cwd = path.join(work, 'project')
  const expected = path.join(work, 'home/profiles/desktop/node_modules', name, 'index.js')
  if (!/^lab-[a-f0-9]{16}$/.test(path.basename(path.dirname(work))) ||
      path.basename(work) !== 'work' || path.relative(path.join(work,'home'),env.DSH_HOME) ||
      path.relative(expected, fileURLToPath(import.meta.url))) return
  physical(work); physical(env.DSH_HOME); physical(cwd)
  const sessions = new Map()
  const ctrl = ctx.sessionController
  const key = id => id.replace(/^session-/i, '')
  const fail = code => ({ ok:false, code })
  let busy = false, disposed = false

  function localAgent(sessionId) {
    physical(cwd)
    const agent = ctx.agents.get(sessionId)
    const session = agent?.session
    const id = session?.id || session?.header?.id
    if (!validId(id) || key(id) !== key(sessionId) || session.header?.parentSessionId ||
        (session.header?.id && key(session.header.id) !== key(sessionId))) return null
    const directory = ctx.get?.('workingDirectory')
    const current = directory?.get ? directory.get(session) : session.header?.cwd
    if (directory?.host?.(session) || typeof current !== 'string' || !path.isAbsolute(current) || path.relative(cwd,current)) return null
    return agent
  }

  async function perform(body) {
    const { sessionAction, model, prompt } = body
    let { sessionId } = body
    const signal = AbortSignal.timeout(8000)
    if (sessionAction === 'create') {
      if (sessions.size >= 128) return fail('LAB_SESSION_LIMIT')
      physical(cwd)
      sessionId = (await ctrl.create({ cwd }))?.sessionId
      if (!validId(sessionId) || sessions.has(key(sessionId))) return fail('LAB_SESSION_INVALID')
      const agent = localAgent(sessionId)
      if (!agent) return fail('LAB_SESSION_SCOPE')
      if (model) {
        const provider = model.slice(0, model.indexOf('/')), id = model.slice(provider.length + 1)
        if (!agent.model?.select || !agent.model.current) return fail('LAB_SESSION_MODEL')
        await agent.model.select({ provider, model:id })
        const selected = agent.model.current()
        if (selected?.provider !== provider || selected?.model !== id) return fail('LAB_SESSION_MODEL')
      }
      sessions.set(key(sessionId), { sessionId, lastEvent:null })
    }
    const record = sessions.get(key(sessionId))
    if (disposed || record?.sessionId !== sessionId || !localAgent(sessionId)) return fail('LAB_SESSION_SCOPE')
    if (sessionAction === 'send') {
      const ack = await ctrl.prompt({ sessionId, requestId:randomUUID(), content:[{type:'text',text:prompt}], mode:'queue' }, signal)
      if (ack?.accepted === false) return fail('LAB_SESSION_REJECTED')
    } else if (sessionAction === 'abort') {
      const method = ['cancel','abort','interrupt','stop'].find(k => typeof ctrl[k] === 'function')
      if (!method || (await ctrl[method]({ sessionId }))?.accepted === false) return fail('LAB_SESSION_REJECTED')
    }
    const snapshot = await ctrl.state({ sessionId }, signal)
    const state = snapshot?.state ?? snapshot
    if (!state || typeof state !== 'object' || disposed || !localAgent(sessionId)) return fail('LAB_SESSION_INVALID')
    const seq = state.cursor ?? state.seq ?? state.lastSeq
    const status = state.pendingInput?.length || snapshot.reason === 'input-required' ? 'input-required'
      : state.busy || state.running || state.queue?.length || state.phase === 'running' || state.status === 'running' ? 'running'
      : state.error || state.status === 'error' ? 'error' : 'idle'
    return { ok:true, session:{sessionId, status, seq:Number.isSafeInteger(seq) && seq >= 0 ? seq : null, lastEvent:record.lastEvent} }
  }

  async function handler(req,res) {
    const send = (status,data) => {
      res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'})
      res.end(JSON.stringify(data))
    }
    const h = req.headers
    if (disposed || req.method !== 'POST' || req.url !== route ||
        !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress) ||
        !/^(?:localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(h.host) || Number(h.host.split(':').at(-1)) !== req.socket.localPort ||
        h.origin !== `http://${h.host}` || h['sec-fetch-site'] !== 'same-origin' || !/^application\/json(?:;|$)/i.test(h['content-type'])) {
      return send(403,fail('LAB_SESSION_SCOPE'))
    }
    if (busy) return send(200,fail('LAB_SESSION_BUSY'))
    busy = true
    try {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk)
        if ((size += bytes.length) > 128 * 1024) return send(413,fail('LAB_SESSION_INVALID'))
        chunks.push(bytes)
      }
      const body = payload(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      send(200, body && !disposed ? await perform(body) : fail('LAB_SESSION_INVALID'))
    } catch { send(200,fail('LAB_SESSION_FAILED')) }
    finally { busy = false }
  }

  const unregister = ctx.webServer.register({ path:route, auth:'required', handler })
  const off = ctx.on('session/event', (session, event) => {
    if (!validId(session?.id) || !['turn/start','turn/end','user/message','assistant/message'].includes(event?.type)) return
    const record = sessions.get(key(session.id))
    if (record) record.lastEvent = event.type
  }, { global:true })
  return () => { disposed = true; sessions.clear(); off?.(); unregister?.() }
}

export async function installLabSession({ dir }) {
  try {
    if (!path.isAbsolute(dir) || !/^lab-[a-f0-9]{16}$/.test(path.basename(dir))) throw Error()
    const work = physical(path.join(physical(dir),'work'))
    physical(path.join(work,'project'))
    const profile = ['home','profiles','desktop'].reduce((p,s) => physical(path.join(p,s)), work)
    const file = path.join(profile,'package.json')
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) throw Error()
    const doc = JSON.parse(fs.readFileSync(file,'utf8'))
    const bundles = doc.dsh?.profile?.bundles
    if (!Array.isArray(bundles) || bundles.includes(name) || !doc.dependencies || Array.isArray(doc.dependencies) ||
        typeof doc.dependencies !== 'object' || Object.hasOwn(doc.dependencies, name)) throw Error()
    const modules = path.join(profile,'node_modules')
    if (!fs.lstatSync(modules,{throwIfNoEntry:false})) fs.mkdirSync(modules)
    const root = path.join(physical(modules),name)
    fs.mkdirSync(root) // exclusive: never replace or adopt an existing package
    const put = (target, text) => fs.writeFileSync(path.join(root,target),text,{flag:'wx'})
    const version = '1.0.0'
    put('package.json', JSON.stringify({name,version,type:'module',main:'index.js',dsh:{bundle:{patch:'./cordis.patch.yml'}}}))
    put('cordis.patch.yml', `- insert:\n    - id: ${name}\n      name: ${name}\n`)
    put('index.js', [
      "import fs from 'node:fs'", "import path from 'node:path'", "import { fileURLToPath } from 'node:url'", "import { randomUUID } from 'node:crypto'",
      `const name=${JSON.stringify(name)}, route=${JSON.stringify(route)}`,
      validId.toString(), payload.toString(), physical.toString(), apply.toString(),
      "export const inject=['webServer','sessionController','agents']", 'export { apply }', 'export default {inject,apply}', ''
    ].join('\n'))
    doc.dependencies[name] = version
    bundles.push(name)
    writeJsonAtomic(file,doc)
  } catch {
    const code = 'LAB_SESSION_INSTALL_FAILED'
    throw Object.assign(Error(code), {code})
  }
}

function failure(code) {
  const errors = {
    LAB_SESSION_INVALID:'实验会话参数或回执无效 / Invalid session request or receipt',
    LAB_SESSION_SCOPE:'仅可操作本次启动由桥创建的实验项目会话 / Lab session not in scope',
    LAB_SESSION_BUSY:'会话桥忙 / Session bridge busy', LAB_SESSION_LIMIT:'已达会话上限 / Session limit reached',
    LAB_SESSION_MODEL:'无法确认所选模型 / Model selection not verified', LAB_SESSION_REJECTED:'会话未接受请求 / Request not accepted',
    LAB_SESSION_FAILED:'实验会话操作未核实，请先查状态 / Session action unverified; check status first'
  }
  if (typeof code !== 'string' || !Object.hasOwn(errors,code)) code = 'LAB_SESSION_FAILED'
  return {ok:false, code, error:errors[code]}
}

export async function runLabSession({ host, args }) {
  try {
    const body = payload(args,true)
    if (!body) return failure('LAB_SESSION_INVALID')
    if (body.sessionAction !== 'create' && !owned.get(host)?.has(body.sessionId)) return failure('LAB_SESSION_SCOPE')
    const result = await host.request(route,body)
    if (result?.ok !== true) return failure(result?.code)
    // A lab can contain modified code. Never forward its arbitrary JSON, text,
    // error content, permission cards, tool output or event data to the caller.
    const {sessionId,status,seq,lastEvent} = result.session || {}
    if (!validId(sessionId) || (body.sessionId && sessionId !== body.sessionId) ||
        !['idle','running','input-required','error'].includes(status) ||
        !(seq === null || (Number.isSafeInteger(seq) && seq >= 0)) ||
        ![null,'turn/start','turn/end','user/message','assistant/message'].includes(lastEvent)) return failure('LAB_SESSION_INVALID')
    if (body.sessionAction === 'create') {
      if (!owned.has(host)) owned.set(host,new Set())
      owned.get(host).add(sessionId)
    }
    return {ok:true,session:{sessionId,status,seq,lastEvent}}
  } catch { return failure('LAB_SESSION_FAILED') }
}
