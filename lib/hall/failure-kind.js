// Pure text helpers shared by desktop failure summaries and persistent records.
// No Node or Electron imports: callers may use this from either process side.

const OOM_PATTERN = /\bout\s+of\s+memory\b|FatalProcessOutOfMemory|\bOutOfMemory(?:Error)?\b|\bOOMKilled\b|heap\s+limit[^\r\n]{0,80}allocation\s+failed/i
const FATAL_PATTERN = /\bFATAL\s+ERROR\b|\bFATAL:\s|\b(?:Uncaught\s+)?FatalException\b|\bFatalProcessOutOfMemory\b/i

function asText(text) {
  if (typeof text === 'string') return text
  if (text == null) return ''
  try { return String(text) } catch { return '' }
}

/** Strip terminal decoration and normalize newlines without interpreting log content. */
export function normalizeFailureText(text) {
  return asText(text)
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-_]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
}

/**
 * Classify the whole stderr transcript, never only its first line.
 * A V8/JS heap exhaustion is an OOM even though Node prefixes it with FATAL ERROR.
 * @param {unknown} text
 * @returns {'oom' | 'fatal' | 'other'}
 */
export function classifyFailure(text) {
  const value = normalizeFailureText(text)
  if (OOM_PATTERN.test(value)) return 'oom'
  if (FATAL_PATTERN.test(value)) return 'fatal'
  return 'other'
}

// stderr reaches Error.message both as real newlines and as host-manager's
// single-line "lastError；stderr: a | b | c" tail. Treat both as records.
function failureFragments(lines) {
  const fragments = []
  for (const line of lines) {
    for (const piece of line.split(/[ \t]+\|[ \t]+/)) {
      const fragment = piece.trim()
      if (fragment) fragments.push(fragment)
    }
  }
  return fragments
}

function fromMarker(fragment, pattern) {
  const match = pattern.exec(fragment)
  return match ? fragment.slice(match.index) : fragment
}

function boundMarkerLine(line, pattern, limit) {
  if (line.length <= limit) return line
  const match = pattern.exec(line)
  const focus = match ? Math.max(0, match.index) : 0
  if (focus > 0 && line.length - focus <= limit - 1) return '…' + line.slice(line.length - (limit - 1))
  if (limit === 1) return '…'
  if (focus > 0) return '…' + line.slice(focus, focus + limit - 2) + '…'
  return line.slice(0, limit - 1) + '…'
}

function boundOomLine(line, limit) {
  if (line.length <= limit) return line
  const fatal = FATAL_PATTERN.exec(line)
  const oom = OOM_PATTERN.exec(line)
  if (fatal && oom && oom.index >= fatal.index) {
    const start = fatal.index
    const prefix = start > 0 ? '…' : ''
    const room = limit - prefix.length
    const needed = oom.index + oom[0].length - start
    if (needed <= room) return prefix + line.slice(start, start + room)
    // A noisy native line can put the allocation details far from its FATAL
    // prefix. Keep both ends of that line rather than dropping either signal.
    const gap = ' … '
    if (room > gap.length + 24) {
      const headLength = Math.min(96, Math.floor((room - gap.length) * 0.4))
      const tailLength = room - gap.length - headLength
      const tailStart = Math.max(start + headLength, oom.index - 12)
      return prefix + line.slice(start, start + headLength) + gap + line.slice(tailStart, tailStart + tailLength)
    }
  }
  return boundMarkerLine(line, OOM_PATTERN, limit)
}

/**
 * Pick the line that should head a failure record. Ordinary failures retain
 * the historical first-line rule; OOM wins over a generic fatal line, which
 * in turn wins over older, unrelated lines from the same stderr capture.
 * The returned line is raw text and must still pass through credential redaction.
 * @param {unknown} text
 * @param {'oom' | 'fatal' | 'other'} [kind]
 * @param {number} [maxLength]
 */
export function pickFailureSummary(text, kind = classifyFailure(text), maxLength = 320) {
  const value = normalizeFailureText(text)
  const lines = value.split('\n').map(line => line.trim()).filter(Boolean)
  if (!lines.length) return ''
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 320
  if (kind !== 'oom' && kind !== 'fatal') return lines[0].slice(0, limit)
  const fragments = failureFragments(lines)
  if (kind === 'oom') {
    const oom = fragments.filter(line => OOM_PATTERN.test(line))
    if (oom.length) {
      const strong = oom.filter(line => FATAL_PATTERN.test(line))
      return strong.length
        ? boundOomLine(fromMarker(strong[strong.length - 1], FATAL_PATTERN), limit)
        : boundMarkerLine(fromMarker(oom[oom.length - 1], OOM_PATTERN), OOM_PATTERN, limit)
    }
  }
  if (kind === 'fatal') {
    const fatal = fragments.filter(line => FATAL_PATTERN.test(line))
    if (fatal.length) return boundMarkerLine(fromMarker(fatal[fatal.length - 1], FATAL_PATTERN), FATAL_PATTERN, limit)
  }
  return lines[0].slice(0, limit)
}
