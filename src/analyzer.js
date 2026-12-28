import {
  STAR_CHAR,
  STAR_CHAR_CODE,
  PERCENT_CHAR_CODE,
  PERCENT_MARKER,
  RUBY_MARK_CHAR,
  normalizeOptions,
  createRuntimePlan,
  toText,
  countBackslashesBefore,
  emptyCommentRunEnd,
  findInlineCommentClose,
  scanRuby,
  lineStartsWithStar,
  lineStartsWithPercent,
  isEscapedStar,
  isEscapedPercent,
  trimLineStartIndex,
  hasFigureReferenceCandidate,
  hasFigureReferenceLabelCandidate,
  parseFigureReferenceAt,
  parseFigureReferenceLabelAt,
} from './shared-runtime.js'

const DEFAULT_CACHE_SIZE_LIMIT = 4096
const DEFAULT_FULL_ANALYZE_THRESHOLD_LINES = 100
const DEFAULT_FULL_ANALYZE_THRESHOLD_RATIO = 0.02
const DEFAULT_RUNTIME = createRuntimePlan({})
const CACHED_LINE_SOURCE = Symbol('cachedLineSource')
const CACHED_LINE_PROFILE = Symbol('cachedLineProfile')
const EMPTY_INLINE_RANGES = Object.freeze([])
// Keep alternative lexical ranges only as long as the validated line
// entry lives. The same line may occur in either kind of paragraph.
const PARAGRAPH_RANGES = { star: new WeakMap(), percent: new WeakMap() }

const clampInt = (value, min, max, fallback) => {
  if (value == null) return fallback
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  const int = Math.trunc(num)
  if (int < min) return min
  if (int > max) return max
  return int
}

const isBlankLine = (line) => {
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i)
    if (code !== 32 && code !== 9) return false
  }
  return true
}

const resolvePositiveInt = (value, fallback) => {
  if (value == null) return fallback
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  const int = Math.trunc(num)
  return int > 0 ? int : fallback
}

const resolvePositiveNumber = (value, fallback) => {
  if (value == null) return fallback
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : fallback
}

const resolveCacheLimit = (option) => {
  return resolvePositiveInt(option && option.cacheLimit, DEFAULT_CACHE_SIZE_LIMIT)
}

const getReusableLineCache = (prevState, inlineProfileMask) => {
  if (
    prevState
    && prevState.inlineProfileMask === inlineProfileMask
    && prevState.lineCache instanceof Map
  ) {
    return prevState.lineCache
  }
  return new Map()
}

const createDisabledAnalyzeLines = (srcLines, inlineProfileMask, start, end) => {
  const lineCount = srcLines.length
  const resultCount = end - start
  const results = new Array(resultCount)
  for (let i = start; i < end; i++) {
    const text = toText(srcLines[i])
    results[i - start] = {
      index: i,
      text,
      inlineRanges: EMPTY_INLINE_RANGES,
      lineModeRange: null,
      paragraphType: null,
    }
  }
  return {
    lines: results,
    state: {
      lineCache: new Map(),
      inlineProfileMask,
    },
    stats: {
      cacheHits: 0,
      lineCount,
      analyzedCount: resultCount,
      analyzedFrom: start,
      analyzedTo: end,
    },
  }
}

const manualFigureEnd = (text, labelStart, width) => {
  const label = parseFigureReferenceLabelAt(text, labelStart)
  if (!label || !text.startsWith(width === 1 ? '*' : '**', label.end)) return -1
  const end = label.end + width
  return text.charCodeAt(end) === 42 ? -1 : end
}

// Use indexOf when there is only one literal to find. In mixed input a
// single forward regex scan avoids searching every remaining suffix.
const candidatePattern = (star, percent, auto, manual) => {
  if (auto) return star || percent || manual ? /[★%(（*]/g : /[(（]/g
  if (manual) return star || percent ? /[★%*]/g : '*'
  if (star && percent) return /[★%]/g
  return star ? STAR_CHAR : PERCENT_MARKER
}

const nextCandidate = (text, from, pattern) => {
  if (typeof pattern === 'string') return text.indexOf(pattern, from)
  pattern.lastIndex = from
  return pattern.test(text) ? pattern.lastIndex - 1 : -1
}

// Neither figure-label grammar contains a comment delimiter or a nested
// figure. A successful match owns its whole range, just as in preparse.
const scanMarkersAndFigures = (text, star, percent, auto, manual) => {
  const ranges = []
  // Candidates advance monotonically. Count only adjacent runs instead
  // of allocating an index for every character in a long editor line.
  const lookup = text.indexOf('\\') === -1 ? null : (pos) => countBackslashesBefore(text, pos)
  const pattern = candidatePattern(star, percent, auto, manual)
  let cursor = 0
  while (cursor < text.length) {
    const start = nextCandidate(text, cursor, pattern)
    if (start === -1) break
    // An escaped %% can overlap the next candidate in a run of three.
    cursor = start + 1
    const code = text.charCodeAt(start)
    const escaped = lookup && (lookup(start) & 1)
    let type = 'figure-reference'
    let end
    if (code === 42) {
      while (cursor < text.length && text.charCodeAt(cursor) === 42) cursor++
      const width = cursor - start
      if (!manual || escaped || width > 2) continue
      end = manualFigureEnd(text, cursor, width)
      if (end === -1) continue
    } else if (escaped) {
      // Four consecutive signs have room for an escaped %% and a new
      // opener. In a run of three the final two can still form a pair.
      if (code === PERCENT_CHAR_CODE && text.startsWith('%%%%', start)) cursor++
      continue
    } else if (code === STAR_CHAR_CODE || code === PERCENT_CHAR_CODE) {
      const isStar = code === STAR_CHAR_CODE
      if (isStar && !star) continue
      if (!isStar && (!percent || text.charCodeAt(start + 1) !== PERCENT_CHAR_CODE)) continue
      const marker = isStar ? STAR_CHAR : PERCENT_MARKER
      cursor = start + marker.length
      const close = findInlineCommentClose(text, marker, cursor, text.length, lookup)
      if (close === -1) continue
      if (close === cursor) {
        cursor = emptyCommentRunEnd(text, marker, close + marker.length, text.length)
        continue
      }
      type = isStar ? 'star' : 'percent'
      end = close + marker.length
    } else {
      if (!auto) continue
      const figure = parseFigureReferenceAt(text, start)
      if (!figure) continue
      end = figure.end
    }
    ranges.push({ type, start, end, text: text.slice(start, end) })
    cursor = end
  }
  return ranges
}

// Merge in source order while scanning, so protected ruby matches never
// allocate a range or a text slice in the analyzer.
const scanRubyRanges = (text, protectedRanges) => {
  const ranges = []
  let next = 0
  scanRuby(text, (start, end) => {
    while (next < protectedRanges.length && protectedRanges[next].end <= start) {
      ranges.push(protectedRanges[next++])
    }
    if (next < protectedRanges.length && protectedRanges[next].start < end) return
    ranges.push({ type: 'ruby', start, end, text: text.slice(start, end) })
  })
  if (!ranges.length) return protectedRanges
  while (next < protectedRanges.length) ranges.push(protectedRanges[next++])
  return ranges
}

const scanRanges = (text, runtime, lineType, paragraphType) => {
  const src = toText(text)
  const active = runtime || DEFAULT_RUNTIME
  if (!src || !active.anyEnabled) return []
  const star = active.starInlineEnabled && lineType !== 'star' && paragraphType !== 'star'
    && src.indexOf(STAR_CHAR) !== -1
  const percent = active.percentInlineEnabled && lineType !== 'percent' && paragraphType !== 'percent'
    && src.indexOf(PERCENT_MARKER) !== -1
  const auto = active.figureReferenceAutoEnabled && hasFigureReferenceCandidate(src)
  const manual = active.figureReferenceManualEnabled && src.indexOf('*') !== -1
    && hasFigureReferenceLabelCandidate(src)
  const ranges = star || percent || auto || manual
    ? scanMarkersAndFigures(src, star, percent, auto, manual)
    : []
  return active.rubyEnabled && src.indexOf(RUBY_MARK_CHAR) !== -1
    ? scanRubyRanges(src, ranges)
    : ranges
}

const scanInlineRanges = (text, runtime) => scanRanges(text, runtime, null, null)

const getParagraphType = (line, runtime) => {
  if (!runtime) return null
  if (runtime.starParagraphEnabled && lineStartsWithStar(line)) return 'star'
  if (runtime.percentParagraphEnabled && lineStartsWithPercent(line)) return 'percent'
  return null
}

const freezeRanges = (ranges) => {
  for (let i = 0; i < ranges.length; i++) Object.freeze(ranges[i])
  return ranges.length ? Object.freeze(ranges) : EMPTY_INLINE_RANGES
}

const createCachedLineAnalysis = (line, runtime) => {
  let lineModeRange = null
  if (line && (runtime.starLineEnabled || runtime.percentLineEnabled)) {
    const start = trimLineStartIndex(line)
    let type = null
    if (runtime.starLineEnabled && line.charCodeAt(start) === STAR_CHAR_CODE) {
      type = 'star'
    } else if (runtime.percentLineEnabled && line.startsWith('%%', start)) {
      type = 'percent'
    }
    if (type) lineModeRange = Object.freeze({ type, start, end: line.length, text: line.slice(start) })
  }
  const inlineRanges = freezeRanges(scanRanges(line, runtime, lineModeRange?.type, null))
  const base = { inlineRanges, lineModeRange, [CACHED_LINE_PROFILE]: runtime.inlineProfileMask }
  // Keep the source brand non-enumerable so a shallow copy cannot inherit it.
  Object.defineProperty(base, CACHED_LINE_SOURCE, { value: line })
  return Object.freeze(base)
}

const paragraphRanges = (base, type, line, runtime, cacheable) => {
  const cache = cacheable && PARAGRAPH_RANGES[type]
  const hit = cache && cache.get(base)
  if (hit) return hit
  // Suppressing a pair can expose ruby, figures and other comments
  // inside it, so filtering the ordinary result would lose ranges.
  if (!base.inlineRanges.some(range => range.type === type)) return base.inlineRanges
  const ranges = freezeRanges(scanRanges(line, runtime, base.lineModeRange?.type, type))
  if (cache) cache.set(base, ranges)
  return ranges
}

const normalizeLineWindow = (lineCount, fromLine, toLine) => {
  if (lineCount <= 0) return { fromLine: 0, toLine: 0 }
  const from = clampInt(fromLine, 0, lineCount, 0)
  const to = clampInt(toLine, 0, lineCount, lineCount)
  if (to < from) return { fromLine: to, toLine: to }
  return { fromLine: from, toLine: to }
}

const expandToParagraphBoundaries = (lines, fromLine, toLine) => {
  const srcLines = Array.isArray(lines) ? lines : []
  const lineCount = srcLines.length
  if (!lineCount) return { fromLine: 0, toLine: 0 }
  const normalized = normalizeLineWindow(lineCount, fromLine, toLine)
  let from = normalized.fromLine
  let to = normalized.toLine

  while (from > 0 && !isBlankLine(toText(srcLines[from - 1]))) from--
  while (to < lineCount && !isBlankLine(toText(srcLines[to]))) to++
  return { fromLine: from, toLine: to }
}

const shouldFullAnalyze = (changeCount, totalLines, option) => {
  const cfg = option || {}
  const changed = Math.max(0, Math.trunc(Number(changeCount) || 0))
  const total = Math.max(0, Math.trunc(Number(totalLines) || 0))
  if (!changed || !total) return false

  const thresholdLines = resolvePositiveInt(cfg.thresholdLines, DEFAULT_FULL_ANALYZE_THRESHOLD_LINES)
  const thresholdRatio = resolvePositiveNumber(cfg.thresholdRatio, DEFAULT_FULL_ANALYZE_THRESHOLD_RATIO)

  if (changed >= thresholdLines) return true
  return (changed / total) >= thresholdRatio
}

const analyzeRange = (lines, runtime, from, to, prevState, cacheLimit) => {
  const { inlineProfileMask } = runtime
  if (!lines.length || !runtime.anyEnabled) {
    return createDisabledAnalyzeLines(lines, inlineProfileMask, from, to)
  }

  const lineCache = getReusableLineCache(prevState, inlineProfileMask)
  const results = new Array(to - from)
  // In oversized windows, wait for a real cache hit before storing
  // a second view of a line that may be evicted during this pass.
  const fits = results.length <= cacheLimit
  const detectParagraphs = runtime.starParagraphEnabled || runtime.percentParagraphEnabled
  let paragraphStart = true
  let paragraphType = null
  let cacheHits = 0
  let oldestKeys = null

  for (let i = from; i < to; i++) {
    const line = toText(lines[i])
    if (detectParagraphs) {
      if (isBlankLine(line)) {
        paragraphStart = true
        paragraphType = null
      } else if (paragraphStart) {
        // Only the first visible block may start outside the window.
        let first = line
        if (i === from) {
          for (let j = from - 1; j >= 0; j--) {
            const previous = toText(lines[j])
            if (isBlankLine(previous)) break
            first = previous
          }
        }
        paragraphType = getParagraphType(first, runtime)
        paragraphStart = false
      }
    }

    const cached = lineCache.get(line)
    let base
    if (cached && cached[CACHED_LINE_SOURCE] === line && cached[CACHED_LINE_PROFILE] === inlineProfileMask) {
      base = cached
      cacheHits++
    } else {
      base = createCachedLineAnalysis(line, runtime)
    }
    // Refresh insertion order on hits and on invalid external entries.
    if (cached !== undefined) lineCache.delete(line)
    lineCache.set(line, base)
    // Map iterators follow insertions and skip removed keys. Reuse one
    // cursor per call instead of restarting at the first slot per eviction.
    while (lineCache.size > cacheLimit) {
      if (!oldestKeys) oldestKeys = lineCache.keys()
      lineCache.delete(oldestKeys.next().value)
    }
    results[i - from] = {
      index: i,
      text: line,
      inlineRanges: paragraphType && base.inlineRanges.length
        ? paragraphRanges(base, paragraphType, line, runtime, fits || base === cached)
        : base.inlineRanges,
      lineModeRange: base.lineModeRange,
      paragraphType,
    }
  }

  return {
    lines: results,
    state: { lineCache, inlineProfileMask },
    stats: {
      cacheHits,
      lineCount: lines.length,
      analyzedCount: to - from,
      analyzedFrom: from,
      analyzedTo: to,
    },
  }
}

const analyzeLines = (lines, runtime, prevState = null) => {
  const src = Array.isArray(lines) ? lines : []
  return analyzeRange(src, runtime || DEFAULT_RUNTIME, 0, src.length, prevState, DEFAULT_CACHE_SIZE_LIMIT)
}

const analyzeLineWindow = (lines, runtime, fromLine, toLine, prevState = null, option) => {
  const src = Array.isArray(lines) ? lines : []
  const window = option && option.expandToParagraphBoundaries === false
    ? normalizeLineWindow(src.length, fromLine, toLine)
    : expandToParagraphBoundaries(src, fromLine, toLine)
  const context = clampInt(option && option.contextLines, 0, src.length, 0)
  const from = Math.max(0, window.fromLine - context)
  const to = Math.min(src.length, window.toLine + context)
  return analyzeRange(src, runtime || DEFAULT_RUNTIME, from, to, prevState, resolveCacheLimit(option))
}

export {
  normalizeOptions,
  createRuntimePlan,
  lineStartsWithStar,
  lineStartsWithPercent,
  isEscapedStar,
  isEscapedPercent,
  normalizeLineWindow,
  expandToParagraphBoundaries,
  shouldFullAnalyze,
  scanInlineRanges,
  analyzeLines,
  analyzeLineWindow,
}

export default {
  normalizeOptions,
  createRuntimePlan,
  lineStartsWithStar,
  lineStartsWithPercent,
  isEscapedStar,
  isEscapedPercent,
  normalizeLineWindow,
  expandToParagraphBoundaries,
  shouldFullAnalyze,
  scanInlineRanges,
  analyzeLines,
  analyzeLineWindow,
}
