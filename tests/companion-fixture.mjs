// Tests stay offline. Use npm run test:fixtures or set DSH_COMPANION_FIXTURES.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { companionPins } from '../lib/companion-pins.js'

export const AXIS=companionPins.axis.id, HUB=companionPins.hub.id, LEDGER=companionPins.ledger.id
const source=process.env.DSH_COMPANION_FIXTURES || fileURLToPath(new URL('../.test-fixtures/',import.meta.url))
const archives=new Map()
const archivePath=pin=>path.join(source,`${pin.id}-${pin.version}.tgz`)
function verified(key) {
  if (archives.has(key)) return archives.get(key)
  assert.ok(['axis','hub','ledger'].includes(key))
  const pin=companionPins[key], suffix=`${pin.id}-${pin.version}.tgz`
  const file=archivePath(pin)
  assert.ok(fs.existsSync(file),`Missing QA archive: ${suffix}; run npm run test:fixtures or set DSH_COMPANION_FIXTURES`)
  const bytes=fs.readFileSync(file)
  assert.equal('sha512-'+createHash('sha512').update(bytes).digest('base64'),pin.integrity)
  const tar=gunzipSync(bytes,{maxOutputLength:32*1024*1024}), files=new Map()
  for(let pos=0;pos+512<=tar.length && tar[pos];) {
    const name=tar.toString('utf8',pos,pos+100).split('\0')[0]
    assert.match(name,/^package\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/)
    const rel=name.slice(8)
    assert.ok(!files.has(rel) && Object.hasOwn(pin.files,rel));assert.ok([0,48].includes(tar[pos+156]))
    const size=parseInt(tar.toString('ascii',pos+124,pos+136),8);pos+=512
    assert.ok(Number.isSafeInteger(size) && size>=0 && pos+size<=tar.length)
    const content=tar.subarray(pos,pos+size);pos+=Math.ceil(size/512)*512
    assert.equal(createHash('sha256').update(content).digest('hex'),pin.files[rel],rel)
    files.set(rel,content)
  }
  assert.equal(files.size,Object.keys(pin.files).length);archives.set(key,files);return files
}
export function fixtureText(key,rel) {
  // The pre-rename package is not on npm. Only the three client fixtures can
  // be reproduced from public Axis. Require byte identity with the historical
  // review pins before evaluating them. Never synthesize a backend package.
  if(key==='hub' && !fs.existsSync(archivePath(companionPins.hub))) {
    const text=rel==='lib/client.js' ? fixtureText('axis',rel).replaceAll(AXIS,HUB).replaceAll('Session Axis','Session Hub').replaceAll('SessionAxisRouter','SessionHubRouter') : {
      'locale/zh.json':'{"meta":{"title":"会话中枢","description":"六项会话增强，按需开关。自动继承工具模板、提示词、路由与模型收藏。"}}\n',
      'locale/en.json':'{"meta":{"title":"Session Hub","description":"Tool visibility, prompts, preset switching, subagent routing, model search and provider filters with automatic data import."}}\n',
    }[rel]
    assert.equal(typeof text,'string');assert.equal(createHash('sha256').update(text).digest('hex'),companionPins.hub.files[rel],rel)
    return text
  }
  const file=verified(key).get(rel);assert.ok(file,rel);return file.toString('utf8')
}
export function installFixture(home,key='axis',profile='web') {
  assert.ok(path.isAbsolute(home) && ['web','desktop'].includes(profile))
  const files=verified(key), root=path.join(home,'profiles',profile,'node_modules',companionPins[key].id)
  for (const [rel,content] of files) {
    const file=path.join(root,rel);fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,content,{flag:'wx'})
  }
  return root
}
