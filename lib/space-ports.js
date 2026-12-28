import { randomInt } from 'node:crypto'
import { createServer } from 'node:net'

// A listening socket is not enough: Chromium and Fetch refuse these destinations.
const unsafe = new Set([1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6697, 10080])

export function webPort(value = 0) {
  if (value === 0) return 0
  if (!Number.isInteger(value) || value < 1024 || value > 65535 || unsafe.has(value)) {
    throw Object.assign(Error('空间端口须为 0（自动）或浏览器允许的 1024–65535 整数 / Invalid or browser-blocked workspace Web port'), { code: 'INVALID_WEB_PORT' })
  }
  return value
}

export function portConflict(port) {
  return Object.assign(Error(`空间 Web 端口 ${port} 已占用、被保留或不可用，请改用自动或其他端口 / Workspace Web port ${port} is busy, reserved or unavailable; choose auto or another port`), { code: 'WEB_PORT_CONFLICT' })
}

// A stopped, archived or even deleted space can still have browser data at
// its old origin. Never lend that origin to a different space in this home.
export function reservedPorts(doc, id, instances = []) {
  const ports = new Set()
  for (const [port, owner] of Object.entries(doc.webPortOwners || {})) {
    if (owner !== id) ports.add(Number(port))
  }
  for (const space of Object.values(doc.spaces)) {
    if (space.id !== id) {
      if (space.webPort) ports.add(space.webPort)
      if (space.assignedWebPort) ports.add(space.assignedWebPort)
    }
    for (const port of Object.values(space.isolatedPorts || {})) ports.add(port)
  }
  for (const [other, inst] of instances) {
    if (other === id) continue
    if (inst.port) ports.add(inst.port)
    if (inst.state === 'starting' && inst.pendingPort) ports.add(inst.pendingPort)
  }
  return ports
}

// Prefer ports outside the default Windows dynamic client range and the
// built-in isolated plugin range. Fall through to the rest if heavily used.
export function pickWebPort(excluded) {
  for (const [lo, hi] of [[20000, 32000], [32000, 49152], [49152, 65536], [1024, 20000]]) {
    const start = randomInt(lo, hi)
    for (let i = 0; i < hi - lo; i++) {
      const port = lo + (start - lo + i) % (hi - lo)
      if (!excluded.has(port) && !unsafe.has(port)) return port
    }
  }
  throw Error('没有可分配的空间端口 / No workspace Web port available')
}

// Only probe by binding loopback. Never request a URL from, or kill, an
// unknown listener. The child still has to confirm its actual binding.
export function canBindWebPort(port) {
  return new Promise((resolve, reject) => {
    const server = createServer(socket => socket.destroy())
    server.once('error', error => {
      if (['EADDRINUSE', 'EACCES'].includes(error.code)) resolve(false)
      else reject(error)
    })
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.close(error => error ? reject(error) : resolve(true))
    })
  })
}
