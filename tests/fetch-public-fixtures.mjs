// Explicit test setup only. Never run by install, pack or the plugin.
import { companionPins } from '../lib/companion-pins.js'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = process.env.DSH_COMPANION_FIXTURES || fileURLToPath(new URL('../.test-fixtures/', import.meta.url))
fs.mkdirSync(root, {recursive: true})
for (const {id, version, integrity} of [companionPins.axis, companionPins.ledger]) {
  const name = `${id}-${version}.tgz`
  const file = path.join(root, name)
  const existing = fs.existsSync(file)
  let bytes
  if (existing) bytes = fs.readFileSync(file)
  else {
    const res = await fetch(`https://registry.npmjs.org/${id}/-/${name}`, {redirect:'error', signal:AbortSignal.timeout(30000)})
    assert.equal(res.status, 200, name)
    bytes = Buffer.from(await res.arrayBuffer())
  }
  assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), integrity, name)
  if (!existing) fs.writeFileSync(file, bytes, {flag:'wx'})
  console.log('Verified', name)
}
