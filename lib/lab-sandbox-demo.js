/** Application-level tool whitelist only. No process or OS isolation is implied.
 * Project JS and the optional manager callback must be trusted. In particular,
 * never launch task-supplied tests or import files edited by the worker here. */
import fs from 'node:fs'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import { createKernelRuntime, kernelDirectory, kernelFile } from './lab-kernel.js'
import { writeFileAtomic } from './fs-utils.js'

function fail(code) { throw Object.assign(Error(code), { code }) }

function validatePath(rel) {
  if (typeof rel !== 'string' || !rel.trim() || path.isAbsolute(rel) || /[<>:"\\|?*~\x00-\x1f\x7f]/.test(rel)) fail('LAB_SANDBOX_PATH')
  for (const part of rel.split('/')) {
    if (part === '..') fail('SANDBOX_ESCAPE_DENIED')
    if (!part || part.startsWith('.') || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)) fail('LAB_SANDBOX_PATH')
  }
}

function target(root, rel, create = false) {
  validatePath(rel)
  const full = path.join(root, rel)
  kernelDirectory(path.dirname(full), create)
  if (fs.lstatSync(full, { throwIfNoEntry: false })) kernelFile(full, 1024 * 1024)
  return full
}

function read(full) {
  const bytes = fs.readFileSync(full)
  if (!isUtf8(bytes) || bytes.includes(0)) fail('LAB_SANDBOX_TEXT')
  return bytes.toString('utf8')
}

// One full-file hunk: linear space/time, preserves CRLF and missing terminal LF.
// null denotes absence; the empty string is an existing zero-byte file.
export function buildSimpleDiff(relPath, beforeText, afterText) {
  validatePath(relPath)
  if (beforeText === afterText) return ''
  for (const text of [beforeText, afterText]) if (text !== null && (typeof text !== 'string' || text.includes('\0'))) fail('LAB_SANDBOX_TEXT')
  const parts = text => text ? text.split('\n').slice(0, text.endsWith('\n') ? -1 : undefined) : []
  const old = parts(beforeText), next = parts(afterText)
  const a = `a/${relPath}`, b = `b/${relPath}`
  const lines = [`diff --git ${a} ${b}`]
  if (beforeText === null) lines.push('new file mode 100644')
  if (afterText === null) lines.push('deleted file mode 100644')
  if (old.length || next.length) {
    lines.push(`--- ${beforeText === null ? '/dev/null' : a}`, `+++ ${afterText === null ? '/dev/null' : b}`,
      `@@ -${old.length ? 1 : 0},${old.length} +${next.length ? 1 : 0},${next.length} @@`)
    for (const line of old) lines.push('-' + line)
    if (old.length && !beforeText.endsWith('\n')) lines.push('\\ No newline at end of file')
    for (const line of next) lines.push('+' + line)
    if (next.length && !afterText.endsWith('\n')) lines.push('\\ No newline at end of file')
  }
  return lines.join('\n') + '\n'
}

export function createApplicationIsolationDemo({ sandboxRoot, controlledTest, llm, scheduler = null, agentLoop = null }) {
  const root = kernelDirectory(sandboxRoot)
  const edits = new Map()
  const readText = rel => read(target(root, rel))
  const tools = [
    {
      name: 'sandbox_read', description: 'Read a UTF-8 file in the assigned directory',
      parameters: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } },
      async execute({ path: rel }) {
        try { return { ok: true, path: rel, content: readText(rel) } }
        catch (e) { return { ok: false, code: e.code || 'LAB_SANDBOX_READ' } }
      },
    },
    {
      name: 'sandbox_write', description: 'Write UTF-8 text; use null to delete an existing file',
      parameters: { type: 'object', required: ['path', 'content'], properties: { path: { type: 'string' }, content: { type: ['string', 'null'] } } },
      async execute({ path: rel, content }) {
        try {
          if (content !== null && (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content) > 1024 * 1024)) fail('LAB_SANDBOX_TEXT')
          const full = target(root, rel, content !== null)
          const before = fs.existsSync(full) ? read(full) : null
          const key = process.platform === 'win32' ? rel.toLowerCase() : rel
          const prev = edits.get(key)
          if (prev && (prev.rel !== rel || prev.after !== before)) fail('LAB_SANDBOX_CONFLICT')
          if (content === null) fs.unlinkSync(full)
          else writeFileAtomic(full, content)
          edits.set(key, { rel, before: prev ? prev.before : before, after: content })
          return { ok: true, path: rel, bytes: Buffer.byteLength(content ?? '') }
        } catch (e) { return { ok: false, code: e.code || 'LAB_SANDBOX_WRITE' } }
      },
    },
    {
      name: 'request_controlled_test', description: 'Request a preconfigured manager-side check of data only',
      parameters: { type: 'object', properties: {} },
      async execute() {
        if (typeof controlledTest !== 'function') return { ok: false, code: 'LAB_TEST_NOT_CONFIGURED' }
        try {
          const result = await controlledTest({ readText })
          return { ok: result?.ok === true, summary: String(result?.summary || '').slice(0, 2000) }
        } catch { return { ok: false, code: 'LAB_TEST_FAILED' } }
      },
    },
  ]
  const runtime = createKernelRuntime({ rootDir: root, projectDir: root, llm, tools, scheduler, agentLoop,
    projectInfo: { isolation: 'application-tool-allowlist', osIsolationVerified: false },
    composition: { used: ['lab-kernel', 'application-tool-allowlist'], unknown: ['系统隔离未验证；只演示工具白名单'] },
  })
  return {
    runtime,
    collectDiffs: () => [...edits.values()].map(edit => buildSimpleDiff(edit.rel, edit.before, edit.after)).join(''),
  }
}

// Kept for source compatibility only; the old testEntryRel argument is inert.
export const createStrongIsolationDemo = createApplicationIsolationDemo
