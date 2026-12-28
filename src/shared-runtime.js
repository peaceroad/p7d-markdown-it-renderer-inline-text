export const STAR_CHAR = '★'
export const STAR_CHAR_CODE = STAR_CHAR.charCodeAt(0)
export const PERCENT_CHAR = '%'
export const PERCENT_CHAR_CODE = PERCENT_CHAR.charCodeAt(0)
export const PERCENT_MARKER = PERCENT_CHAR + PERCENT_CHAR
export const RUBY_MARK_CHAR = '《'
export const DEFAULT_STAR_CLASS = 'star-comment'
export const DEFAULT_PERCENT_CLASS = 'percent-comment'
export const DEFAULT_FIGURE_REFERENCE_CLASS = 'f-ref'
export const DEFAULT_FIGURE_REFERENCE_TAG = 'span'
const FIGURE_REFERENCE_TAGS = new Set(['span', 'b', 'i'])
// Begin only at the start of a base run. Retrying from every Han character
// after a failed match makes long words and incomplete readings quadratic.
const createRubyBasePattern = (chars, flags) => new RegExp(
  '(?:^|[^' + chars + '])([' + chars + ']+)《', flags,
)
const RUBY_BASE_OPEN = (() => {
  try {
    return createRubyBasePattern('\\p{sc=Han}0-9A-Za-z._-', 'giu')
  } catch {
    return createRubyBasePattern('\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF0-9A-Za-z._-', 'gi')
  }
})()
const RUBY_TAG = /<\/?ruby>/gi
const RUBY_FIELDS = /^([^<>《》\uFDD4\uFDD5]+)《([^<>《》\uFDD4\uFDD5]+)》$/
const BACKSLASH_TABLE_MIN_LENGTH = 256
const NORMALIZED_OPTIONS = new WeakSet()

export const toText = (value) => {
  if (typeof value === 'string') return value
  if (value == null) return ''
  return String(value)
}

export const matchExplicitRuby = (content) => RUBY_FIELDS.exec(content)

const scanBareRuby = (text, from, to, visit) => {
  if (to - from < 4) return
  const segment = text.slice(from, to)
  RUBY_BASE_OPEN.lastIndex = 0
  let match
  while ((match = RUBY_BASE_OPEN.exec(segment)) !== null) {
    const readingStart = RUBY_BASE_OPEN.lastIndex
    const close = segment.indexOf('》', readingStart)
    if (close === -1) break
    // Leave the closing bracket as the left boundary for an adjacent base.
    RUBY_BASE_OPEN.lastIndex = close
    if (close === readingStart) continue
    const base = match[1]
    visit(from + readingStart - 1 - base.length, from + close + 1,
      base, segment.slice(readingStart, close))
  }
}

// Store positions in the original string. Lowercasing the whole input can
// change its length, and repeated searches for missing closes rescan suffixes.
const collectRubyWrappers = (text) => {
  const pairs = []
  const stack = []
  RUBY_TAG.lastIndex = 0
  let match
  while ((match = RUBY_TAG.exec(text)) !== null) {
    if (match[0].length === 6) {
      stack.push(pairs.length)
      pairs.push(match.index, -1)
    } else if (stack.length) {
      pairs[stack.pop() + 1] = match.index
    }
  }
  return pairs
}

export const scanRuby = (text, visit) => {
  let cursor = 0
  if (text.indexOf('<') !== -1) {
    const pairs = collectRubyWrappers(text)
    for (let i = 0; i < pairs.length; i += 2) {
      const open = pairs[i]
      const close = pairs[i + 1]
      if (open < cursor) continue
      scanBareRuby(text, cursor, open, visit)
      if (close === -1) {
        cursor = open
        continue
      }
      // A complete wrapper owns malformed and nested contents as well.
      const fields = matchExplicitRuby(text.slice(open + 6, close))
      cursor = close + 7
      if (fields) visit(open, cursor, fields[1], fields[2])
    }
  }
  scanBareRuby(text, cursor, text.length, visit)
}

const normalizeClassString = (value, fallbackClass) => {
  if (typeof value !== 'string') return fallbackClass
  const trimmed = value.trim()
  return trimmed || fallbackClass
}

const normalizeFigureReferenceTag = (value) => {
  if (value == null) return DEFAULT_FIGURE_REFERENCE_TAG
  if (typeof value !== 'string') {
    throw new TypeError('figureReferenceTag must be one of: span, b, i')
  }
  const normalized = value.trim().toLowerCase()
  if (!FIGURE_REFERENCE_TAGS.has(normalized)) {
    throw new TypeError('figureReferenceTag must be one of: span, b, i')
  }
  return normalized
}

const isFigureReferenceNumberCode = (code) => {
  return (code >= 48 && code <= 57) || (code >= 0xFF10 && code <= 0xFF19)
}

const isFigureReferenceUpperCode = (code) => {
  return (code >= 65 && code <= 90) || (code >= 0xFF21 && code <= 0xFF3A)
}

const isFigureReferenceSpaceCode = (code) => {
  return code === 32 || code === 9 || code === 0x3000
}

const consumeFigureReferenceSpaces = (text, pos, max) => {
  while (pos < max && isFigureReferenceSpaceCode(text.charCodeAt(pos))) pos++
  return pos
}

const consumeFigureReferenceComponent = (text, pos, max) => {
  const code = pos < max ? text.charCodeAt(pos) : -1
  if (isFigureReferenceUpperCode(code)) return pos + 1
  if (!isFigureReferenceNumberCode(code)) return -1
  pos++
  while (pos < max && isFigureReferenceNumberCode(text.charCodeAt(pos))) pos++
  return pos
}

const consumeFigureReferenceIdentifier = (text, pos, max) => {
  pos = consumeFigureReferenceComponent(text, pos, max)
  if (pos === -1) return -1
  while (pos < max) {
    const separatorCode = text.charCodeAt(pos)
    if (separatorCode !== 45 && separatorCode !== 46) break
    pos = consumeFigureReferenceComponent(text, pos + 1, max)
    if (pos === -1) return -1
  }
  return pos
}

const consumeFigureReferenceEnglishLabel = (text, pos, max, label, abbreviated) => {
  if (pos + label.length > max || !text.startsWith(label, pos)) return -1
  pos += label.length
  const delimiterCode = pos < max ? text.charCodeAt(pos) : -1
  if (delimiterCode === 46) {
    pos++
    return abbreviated ? consumeFigureReferenceSpaces(text, pos, max) : pos
  }
  const afterSpaces = consumeFigureReferenceSpaces(text, pos, max)
  return afterSpaces === pos ? -1 : afterSpaces
}

const consumeFigureReferenceAnd = (text, pos, max) => {
  if (pos + 3 > max || !text.startsWith('and', pos)) return -1
  const afterAnd = pos + 3
  const afterSpaces = consumeFigureReferenceSpaces(text, afterAnd, max)
  return afterSpaces === afterAnd ? -1 : afterSpaces
}

const consumeFigureReferenceEnglishList = (text, pos, max, repeatedLabel, abbreviated) => {
  const requiresFinalAnd = repeatedLabel === null
  let hasIntermediateItem = false
  while (pos < max) {
    let next = pos
    let finalItem = false
    let intermediateItem = false
    if (text.charCodeAt(next) === 44) { // ,
      next++
      const afterSpaces = consumeFigureReferenceSpaces(text, next, max)
      if (afterSpaces === next) return -1
      next = afterSpaces
      const afterAnd = consumeFigureReferenceAnd(text, next, max)
      if (afterAnd !== -1) {
        // An Oxford comma needs an earlier comma-separated item. For two
        // items, accept `A and B` or the singular-label form `A, B` only.
        if (!hasIntermediateItem) return -1
        next = afterAnd
        finalItem = true
      } else {
        intermediateItem = true
      }
    } else {
      const afterSpaces = consumeFigureReferenceSpaces(text, next, max)
      if (afterSpaces === next) break
      next = consumeFigureReferenceAnd(text, afterSpaces, max)
      if (next === -1) break
      finalItem = true
    }

    if (repeatedLabel !== null) {
      next = consumeFigureReferenceEnglishLabel(text, next, max, repeatedLabel, abbreviated)
      if (next === -1) return -1
    }
    next = consumeFigureReferenceIdentifier(text, next, max)
    if (next === -1) return -1
    pos = next
    if (intermediateItem) hasIntermediateItem = true
    if (finalItem) return pos
  }
  return requiresFinalAnd ? -1 : pos
}

export const hasFigureReferenceCandidate = (text) => {
  if (typeof text !== 'string') return false
  let pos = text.indexOf('図', 1)
  while (pos !== -1) {
    const openCode = text.charCodeAt(pos - 1)
    if (openCode === 40 || openCode === 0xFF08) return true
    pos = text.indexOf('図', pos + 1)
  }
  // `Fig` is also the common prefix of `Figure`, so one scan covers both.
  pos = text.indexOf('Fig', 1)
  while (pos !== -1) {
    const openCode = text.charCodeAt(pos - 1)
    if (openCode === 40 || openCode === 0xFF08) return true
    pos = text.indexOf('Fig', pos + 1)
  }
  return false
}

export const hasFigureReferenceLabelCandidate = (text) => {
  return typeof text === 'string'
    && (text.indexOf('図') !== -1 || text.indexOf('Fig') !== -1)
}

export const parseFigureReferenceLabelAt = (text, start, max) => {
  if (typeof text !== 'string' || start < 0 || start >= text.length) return null
  const limit = Math.min(text.length, Number.isInteger(max) ? max : text.length)
  let pos = start
  if (text.charCodeAt(pos) === 0x56F3) { // 図
    pos++
    pos = consumeFigureReferenceIdentifier(text, pos, limit)
    if (pos === -1) return null
    while (pos < limit && text.charCodeAt(pos) === 0x3001) { // 、
      pos++
      if (pos < limit && text.charCodeAt(pos) === 0x56F3) pos++
      pos = consumeFigureReferenceIdentifier(text, pos, limit)
      if (pos === -1) return null
    }
    return { start, end: pos }
  } else {
    let label = ''
    let abbreviated = false
    let plural = false
    if (pos + 7 <= limit && text.startsWith('Figures', pos)) {
      label = 'Figures'
      plural = true
    } else if (pos + 6 <= limit && text.startsWith('Figure', pos)) {
      label = 'Figure'
    } else if (pos + 4 <= limit && text.startsWith('Figs', pos)) {
      label = 'Figs'
      abbreviated = true
      plural = true
    } else if (pos + 3 <= limit && text.startsWith('Fig', pos)) {
      label = 'Fig'
      abbreviated = true
    } else {
      return null
    }
    pos = consumeFigureReferenceEnglishLabel(text, pos, limit, label, abbreviated)
    if (pos === -1) return null
    pos = consumeFigureReferenceIdentifier(text, pos, limit)
    if (pos === -1) return null
    pos = consumeFigureReferenceEnglishList(
      text,
      pos,
      limit,
      plural ? null : label,
      abbreviated,
    )
    if (pos === -1) return null
    return { start, end: pos }
  }
}

export const parseFigureReferenceAt = (text, start, max) => {
  if (typeof text !== 'string' || start < 0 || start >= text.length) return null
  const limit = Math.min(text.length, Number.isInteger(max) ? max : text.length)
  const openCode = text.charCodeAt(start)
  const closeCode = openCode === 40 ? 41 : (openCode === 0xFF08 ? 0xFF09 : -1)
  if (closeCode === -1 || start + 3 >= limit) return null

  const contentStart = start + 1
  const label = parseFigureReferenceLabelAt(text, contentStart, limit)
  if (!label) return null
  const pos = label.end
  if (pos >= limit || text.charCodeAt(pos) !== closeCode) return null
  return {
    start,
    end: pos + 1,
    contentStart,
    contentEnd: pos,
  }
}

export const normalizeParagraphClass = (value, fallbackClass) => {
  if (value === false || value == null) return ''
  if (value === true) return fallbackClass
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || fallbackClass
  }
  return ''
}

export const countBackslashesBefore = (text, index) => {
  if (!text || index <= 0) return 0
  let backslashCount = 0
  let cursor = index - 1
  while (cursor >= 0 && text.charCodeAt(cursor) === 92) {
    backslashCount++
    cursor--
  }
  return backslashCount
}

export const createBackslashLookup = (text) => {
  const first = text ? text.indexOf('\\') : -1
  if (first === -1) return null
  // A short cluster of escapes stays cheap to count directly, even in a
  // long paragraph. Only build a table if the slashes span a wider range.
  if (text.length - first < BACKSLASH_TABLE_MIN_LENGTH
    || text.indexOf('\\', first + BACKSLASH_TABLE_MIN_LENGTH - 1) === -1) {
    return (idx) => countBackslashesBefore(text, idx)
  }
  const run = text.length > 0xFFFF
    ? new Uint32Array(text.length + 1)
    : new Uint16Array(text.length + 1)
  // Typed arrays start at zero. Only a backslash extends a preceding run.
  for (let i = first; i < text.length; i++) {
    if (text.charCodeAt(i) === 92) run[i + 1] = run[i] + 1
  }
  return (idx) => run[idx]
}

// At an opener, a run long enough to form an empty pair is literal.
// Skip the whole run so its last marker cannot capture the prose that
// follows. A closer is consumed first, so adjacent nonempty pairs work.
export const emptyCommentRunEnd = (src, marker, end, max) => {
  while (end < max && src[end] === marker[0]) end++
  return end
}

export const findInlineCommentClose = (src, marker, from, max, lookup) => {
  const limit = max - marker.length
  if (from > limit) return -1
  let pos = src.indexOf(marker, from)
  while (pos !== -1 && pos <= limit) {
    if (!lookup || !(lookup(pos) & 1)) return pos
    pos = src.indexOf(marker, pos + 1)
  }
  return -1
}

export const isEscapedStar = (text, index) => {
  const src = toText(text)
  return (countBackslashesBefore(src, index) & 1) === 1
}

export const isEscapedPercent = (text, index) => {
  return isEscapedStar(text, index)
}

export const trimLineStartIndex = (line, idx = 0) => {
  while (idx < line.length && (line[idx] === ' ' || line[idx] === '\t')) idx++
  return idx
}

export const lineStartsWithStar = (line) => {
  const src = toText(line)
  if (!src) return false
  const idx = trimLineStartIndex(src)
  if (idx >= src.length) return false
  return src.charCodeAt(idx) === STAR_CHAR_CODE
}

export const lineStartsWithPercent = (line) => {
  const src = toText(line)
  if (!src) return false
  const idx = trimLineStartIndex(src)
  if (idx >= src.length - 1) return false
  return src.charCodeAt(idx) === PERCENT_CHAR_CODE && src.charCodeAt(idx + 1) === PERCENT_CHAR_CODE
}

export const normalizeOptions = (option = {}) => {
  if (NORMALIZED_OPTIONS.has(option)) return option
  const rawOption = option && typeof option === 'object' ? option : {}
  const hasFigureReferenceAuto = Object.prototype.hasOwnProperty.call(rawOption, 'figureReferenceAuto')
  const hasFigureReferenceManual = Object.prototype.hasOwnProperty.call(rawOption, 'figureReferenceManual')
  const opt = {
    ruby: false,
    starComment: false,
    starCommentInline: true,
    starCommentDelete: false,
    starCommentParagraph: false,
    starCommentLine: false,
    starCommentParagraphClass: false,
    commentLineIncludeNonBody: false,
    commentDeleteDiagnostics: false,
    percentComment: false,
    percentCommentInline: true,
    percentCommentDelete: false,
    percentCommentParagraph: false,
    percentCommentLine: false,
    percentCommentParagraphClass: false,
    percentClass: DEFAULT_PERCENT_CLASS,
    figureReference: false,
    figureReferenceAuto: false,
    figureReferenceManual: false,
    figureReferenceTag: DEFAULT_FIGURE_REFERENCE_TAG,
    figureReferenceManualTagFromMarker: false,
    figureReferenceClass: DEFAULT_FIGURE_REFERENCE_CLASS,
    ...rawOption,
  }
  opt.starComment = !!opt.starComment
  opt.percentComment = !!opt.percentComment
  opt.ruby = !!opt.ruby
  for (const key of ['starCommentInline', 'percentCommentInline']) {
    if (opt[key] === undefined) opt[key] = true
    if (typeof opt[key] !== 'boolean') throw new TypeError(key + ' must be a boolean')
  }
  opt.starCommentDelete = !!(opt.starComment && opt.starCommentDelete)
  opt.percentCommentDelete = !!(opt.percentComment && opt.percentCommentDelete)
  if (opt.commentLineIncludeNonBody === undefined) opt.commentLineIncludeNonBody = false
  if (typeof opt.commentLineIncludeNonBody !== 'boolean') {
    throw new TypeError('commentLineIncludeNonBody must be a boolean')
  }
  if (opt.commentDeleteDiagnostics === undefined) opt.commentDeleteDiagnostics = false
  if (typeof opt.commentDeleteDiagnostics !== 'boolean' && opt.commentDeleteDiagnostics !== 'strict') {
    throw new TypeError('commentDeleteDiagnostics must be false, true or "strict"')
  }
  opt.starCommentLine = !!(opt.starComment && opt.starCommentLine)
  opt.percentCommentLine = !!(opt.percentComment && opt.percentCommentLine)
  opt.starCommentParagraph = !!(opt.starComment && opt.starCommentParagraph && !opt.starCommentLine)
  opt.percentCommentParagraph = !!(opt.percentComment && opt.percentCommentParagraph && !opt.percentCommentLine)
  opt.percentClass = normalizeClassString(opt.percentClass, DEFAULT_PERCENT_CLASS)
  opt.starCommentParagraphClass = normalizeParagraphClass(opt.starCommentParagraphClass, DEFAULT_STAR_CLASS)
  opt.percentCommentParagraphClass = normalizeParagraphClass(opt.percentCommentParagraphClass, opt.percentClass)
  const figureReferenceDefault = !!opt.figureReference
  opt.figureReferenceAuto = !!(hasFigureReferenceAuto ? opt.figureReferenceAuto : figureReferenceDefault)
  opt.figureReferenceManual = !!(hasFigureReferenceManual ? opt.figureReferenceManual : figureReferenceDefault)
  opt.figureReference = figureReferenceDefault
  opt.figureReferenceTag = normalizeFigureReferenceTag(opt.figureReferenceTag)
  opt.figureReferenceManualTagFromMarker = !!opt.figureReferenceManualTagFromMarker
  opt.figureReferenceClass = normalizeClassString(opt.figureReferenceClass, DEFAULT_FIGURE_REFERENCE_CLASS)
  NORMALIZED_OPTIONS.add(opt)
  return Object.freeze(opt)
}

export const createRuntimePlan = (option = {}) => {
  const opt = normalizeOptions(option)
  const rubyEnabled = !!opt.ruby
  const starInlineEnabled = opt.starComment && opt.starCommentInline
  const starParagraphEnabled = !!opt.starCommentParagraph
  const starLineEnabled = !!opt.starCommentLine
  const starEnabled = starInlineEnabled || starParagraphEnabled || starLineEnabled
  const starDeleteEnabled = starEnabled && opt.starCommentDelete
  const starParagraphClass = starParagraphEnabled && !starDeleteEnabled
    ? (opt.starCommentParagraphClass || '')
    : ''
  const starParagraphClassEnabled = !!starParagraphClass
  const percentInlineEnabled = opt.percentComment && opt.percentCommentInline
  const percentParagraphEnabled = !!opt.percentCommentParagraph
  const percentLineEnabled = !!opt.percentCommentLine
  const percentEnabled = percentInlineEnabled || percentParagraphEnabled || percentLineEnabled
  const percentDeleteEnabled = percentEnabled && opt.percentCommentDelete
  const percentParagraphClass = percentParagraphEnabled && !percentDeleteEnabled
    ? (opt.percentCommentParagraphClass || '')
    : ''
  const percentParagraphClassEnabled = !!percentParagraphClass
  const figureReferenceAutoEnabled = !!opt.figureReferenceAuto
  const figureReferenceManualEnabled = !!opt.figureReferenceManual
  const figureReferenceTag = opt.figureReferenceTag
  const figureReferenceManualTagFromMarker = !!opt.figureReferenceManualTagFromMarker
  const figureReferenceClass = opt.figureReferenceClass
  const anyEnabled = rubyEnabled || starEnabled || percentEnabled
    || figureReferenceAutoEnabled || figureReferenceManualEnabled
  // Block ownership, deletion, diagnostics and classes do not affect lexical ranges.
  const inlineProfileMask = (rubyEnabled ? 1 : 0)
    | (starEnabled ? 2 : 0)
    | (starInlineEnabled ? 4 : 0)
    | (starParagraphEnabled ? 8 : 0)
    | (starLineEnabled ? 16 : 0)
    | (percentEnabled ? 32 : 0)
    | (percentInlineEnabled ? 64 : 0)
    | (percentParagraphEnabled ? 128 : 0)
    | (percentLineEnabled ? 256 : 0)
    | (figureReferenceAutoEnabled ? 2048 : 0)
    | (figureReferenceManualEnabled ? 4096 : 0)
  return Object.freeze({
    rubyEnabled,
    commentLineIncludeNonBody: opt.commentLineIncludeNonBody,
    commentDeleteDiagnostics: opt.commentDeleteDiagnostics,
    starEnabled,
    starDeleteEnabled,
    starParagraphEnabled,
    starLineEnabled,
    starInlineEnabled,
    starParagraphClass,
    starParagraphClassEnabled,
    percentEnabled,
    percentDeleteEnabled,
    percentParagraphEnabled,
    percentLineEnabled,
    percentInlineEnabled,
    percentParagraphClass,
    percentParagraphClassEnabled,
    figureReferenceAutoEnabled,
    figureReferenceManualEnabled,
    figureReferenceTag,
    figureReferenceManualTagFromMarker,
    figureReferenceClass,
    anyEnabled,
    inlineProfileMask,
  })
}
