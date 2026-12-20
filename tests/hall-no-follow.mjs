import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import {safeRemoveDir} from '../lib/fs-utils.js'
const root=fs.mkdtempSync(path.join(os.tmpdir(),'hall-no-follow-'))
const data=path.join(root,'protected'), file=path.join(data,'marker'), tmp=path.join(root,'tmp')
try {
  fs.mkdirSync(data);fs.writeFileSync(file,'keep')
  fs.mkdirSync(tmp)
  fs.symlinkSync(data,path.join(tmp,'link'),'junction')
  fs.symlinkSync(tmp,path.join(tmp,'cycle'),'junction')
  safeRemoveDir(tmp)
  assert.equal(fs.existsSync(tmp),false);assert.equal(fs.readFileSync(file,'utf8'),'keep')
  fs.symlinkSync(data,tmp,'junction');safeRemoveDir(tmp)
  assert.equal(fs.readFileSync(file,'utf8'),'keep')
  fs.symlinkSync(path.join(root,'absent'),tmp,'junction');safeRemoveDir(tmp)
  assert.equal(fs.lstatSync(tmp,{throwIfNoEntry:false}),undefined)
  console.log('No-follow cleanup PASS',process.versions.node)
} finally {safeRemoveDir(root)}
