// Development only. Preserve notices and line numbers. Never rewrite executable
// text in response to a match in a comment (including strings containing //).
import { parse } from 'acorn'
import assert from 'node:assert/strict'

export function publicSource(text) {
  // The bundled ledger also has a CSS literal and a list of optional notes
  // directories. Drop stylesheet notes and project-specific numbered paths.
  text=text.replace(/const CSS = `[^`]*`/g,block=>block.replace(/\/\*(?![!])[^]*?\*\//g,comment=>
    /copyright|@license|@preserve|SPDX-License-Identifier/i.test(comment)?comment:comment.replace(/[^\r\n]/g,'')).replace(/[ \t]+$/gm,''))
    .replace(/export const NOTE_DIR_CANDIDATES = \[[^\]]*\]/g,block=>block.replace(/^ +"\d+-[^"\n]*",/gm,''))
  const comments = []
  const options = { ecmaVersion:'latest',sourceType:'module',allowHashBang:true }
  const before = parse(text, {...options,onComment:comments})
  let result='', cursor=0
  for (const {start,end,value} of comments) {
    if (/copyright|@license|@preserve|SPDX-License-Identifier|permission is hereby granted/i.test(value) ||
        text.startsWith('/*!',start) || text.startsWith('#!',start)) continue
    result+=text.slice(cursor,start).replace(/(^|\n)[ \t]+$/,'$1')
    const lines=text.slice(start,end).replace(/[^\r\n\u2028\u2029]/g,'')
    result+=lines || (end<text.length && !/\s/.test(text[end]) ? ' ' : '')
    cursor=end
  }
  result+=text.slice(cursor)
  const tokens=[]
  parse(result,{...options,onToken:tokens})
  let i=0
  result=result.replace(/[ \t]+(?=\r?$)/gm,(spaces,pos)=>{
    while (tokens[i] && tokens[i].end<=pos) i++
    return tokens[i]?.start<=pos ? spaces : ''
  }).trimEnd()+'\n'
  // Ignore offsets, not values, directives, regexp contents or control flow.
  const shape=ast=>JSON.stringify(ast,(k,v)=>k==='start'||k==='end'?undefined:typeof v==='bigint'?String(v):v)
  assert.ok(shape(parse(result,options))===shape(before),'Vendor cleanup changed program semantics')
  return result
}
