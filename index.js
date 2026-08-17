import {
  STAR_CHAR,
  STAR_CHAR_CODE,
  PERCENT_CHAR,
  PERCENT_CHAR_CODE,
  PERCENT_MARKER,
  DEFAULT_PERCENT_CLASS,
  RUBY_MARK_CHAR,
  hasFigureReferenceCandidate,
  hasFigureReferenceLabelCandidate,
  parseFigureReferenceAt,
  parseFigureReferenceLabelAt,
  normalizeOptions as normalizeSharedOptions,
  countBackslashesBefore,
  createBackslashLookup,
  createRubyRegExp,
  lineStartsWithStar as sharedLineStartsWithStar,
  lineStartsWithPercent as sharedLineStartsWithPercent,
  createRuntimePlan as createSharedRuntimePlan,
} from './src/shared-runtime.js'

const STAR_COMMENT_LINE_META_KEY = 'starCommentLineDelete'
// Internal sentinels keep escape parity and raw-angle masking stable across text_join merges.
// Use noncharacter code points to minimize collisions with user text and toolchain control-char handling.
const ESCAPED_STAR_SENTINEL = '\uFDD0'
const ACTIVE_STAR_SENTINEL = '\uFDD1'
const ESCAPED_PERCENT_SENTINEL = '\uFDD2'
const ACTIVE_PERCENT_SENTINEL = '\uFDD3'
const RAW_HTML_LT_SENTINEL = '\uFDD4'
const RAW_HTML_GT_SENTINEL = '\uFDD5'
const MASKED_RUBY_OPEN_TOKEN = (RAW_HTML_LT_SENTINEL + 'ruby' + RAW_HTML_GT_SENTINEL).toLowerCase()
const MASKED_RUBY_CLOSE_TOKEN = (RAW_HTML_LT_SENTINEL + '/ruby' + RAW_HTML_GT_SENTINEL).toLowerCase()
const MASKED_RUBY_OPEN_TOKEN_LEN = MASKED_RUBY_OPEN_TOKEN.length
const MASKED_RUBY_CLOSE_TOKEN_LEN = MASKED_RUBY_CLOSE_TOKEN.length
const PERCENT_COMMENT_LINE_META_KEY = 'percentCommentLineDelete'
const INLINE_HTML_TAG_REGEXP = /^<\s*(\/)?\s*([A-Za-z][\w:-]*)/i
const INLINE_HTML_SELF_CLOSE_REGEXP = /\/>\s*$/
const INLINE_HTML_VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr',
])
const INLINE_HTML_RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title'])
const INLINE_RUBY_OPEN_TAG_REGEXP = /^<\s*ruby\s*>$/i
const INLINE_RUBY_CLOSE_TAG_REGEXP = /^<\s*\/\s*ruby\s*>$/i
const HTML_AMP_REGEXP = /&/g
const HTML_LT_NONTAG_REGEXP = /<(?!\/?[\w\s="/.':;#-\/\?]+>)/g
const HTML_EMPTY_TAG_REGEXP = /<(\/?)>/g
const HTML_SLASHED_TAG_REGEXP = /<([^>]+?\/[^>]+?)>/g

const HTML_ENTITY_AMP = 1
const HTML_ENTITY_LT = 2
const HTML_ENTITY_GT = 4
const HTML_ENTITY_QUOT = 8
const SPECIAL_HTML_NONE = -1
const SPECIAL_HTML_UNCLOSED = -2

const HTML_GT_NONTAG_REGEXP = (() => {
  try {
    return new RegExp("(?<!<\\/?[\\w\\s=\"/.':;#-\\/\\?]+)>(?![^<]*>)", 'g')
  } catch (err) {
    return null
  }
})()

const RUBY_REGEXP = createRubyRegExp()

const fallbackEscapeHtml = (value) => {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

const escapeTextContent = (value) => {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

const normalizePercentClass = (escapeHtml, value) => {
  const raw = typeof value === 'string' ? value.trim() : ''
  const normalized = raw || DEFAULT_PERCENT_CLASS
  return {
    raw: normalized,
    escaped: escapeHtml(normalized),
  }
}

const maskRawHtmlAngles = (value) => {
  if (!value) return value
  const hasLt = value.indexOf('<') !== -1
  const hasGt = value.indexOf('>') !== -1
  if (!hasLt && !hasGt) return value

  let rebuilt = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i)
    if (ch === 60) { // '<'
      rebuilt += RAW_HTML_LT_SENTINEL
    } else if (ch === 62) { // '>'
      rebuilt += RAW_HTML_GT_SENTINEL
    } else {
      rebuilt += value[i]
    }
  }
  return rebuilt
}

const restoreRawHtmlAngles = (value) => {
  if (!value) return value
  if (value.indexOf(RAW_HTML_LT_SENTINEL) === -1 && value.indexOf(RAW_HTML_GT_SENTINEL) === -1) {
    return value
  }
  let rebuilt = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === RAW_HTML_LT_SENTINEL) {
      rebuilt += '&lt;'
    } else if (ch === RAW_HTML_GT_SENTINEL) {
      rebuilt += '&gt;'
    } else {
      rebuilt += ch
    }
  }
  return rebuilt
}

const restoreMaskedRubyTags = (value) => {
  if (!value) return value
  if (value.indexOf(RAW_HTML_LT_SENTINEL) === -1) return value
  const matchesTokenAt = (pos, token, len) => {
    if (pos < 0 || pos + len > value.length) return false
    return value.slice(pos, pos + len).toLowerCase() === token
  }
  const findToken = (from, token, len) => {
    let pos = value.indexOf(RAW_HTML_LT_SENTINEL, from)
    while (pos !== -1) {
      if (matchesTokenAt(pos, token, len)) return pos
      pos = value.indexOf(RAW_HTML_LT_SENTINEL, pos + 1)
    }
    return -1
  }

  let out = ''
  let i = 0
  while (i < value.length) {
    const openPos = findToken(i, MASKED_RUBY_OPEN_TOKEN, MASKED_RUBY_OPEN_TOKEN_LEN)
    if (openPos === -1) {
      out += value.slice(i)
      break
    }
    out += value.slice(i, openPos)
    const contentStart = openPos + MASKED_RUBY_OPEN_TOKEN_LEN

    // Restore only full <ruby>...</ruby> pairs.
    const closePos = findToken(contentStart, MASKED_RUBY_CLOSE_TOKEN, MASKED_RUBY_CLOSE_TOKEN_LEN)
    if (closePos === -1) {
      out += value.slice(openPos)
      break
    }

    out += '<ruby>' + value.slice(contentStart, closePos) + '</ruby>'
    i = closePos + MASKED_RUBY_CLOSE_TOKEN_LEN
  }
  return out
}

const getHtmlEntityFlags = (value) => {
  if (!value) return 0
  let flags = 0
  if (value.indexOf('&') !== -1) flags |= HTML_ENTITY_AMP
  if (value.indexOf('<') !== -1) flags |= HTML_ENTITY_LT
  if (value.indexOf('>') !== -1) flags |= HTML_ENTITY_GT
  if (value.indexOf('"') !== -1) flags |= HTML_ENTITY_QUOT
  return flags
}

const detectRubyWrapper = (tokens, idx) => {
  if (!tokens[idx - 1] || !tokens[idx + 1]) return false
  return tokens[idx - 1].type === 'html_inline'
    && INLINE_RUBY_OPEN_TAG_REGEXP.test(tokens[idx - 1].content || '')
    && tokens[idx + 1].type === 'html_inline'
    && INLINE_RUBY_CLOSE_TAG_REGEXP.test(tokens[idx + 1].content || '')
}

const findSpecialHtmlEnd = (value, start) => {
  if (start + 1 >= value.length) return SPECIAL_HTML_NONE
  const next = value.charCodeAt(start + 1)
  if (next === 33) { // '!'
    if (start + 3 < value.length
      && value.charCodeAt(start + 2) === 45
      && value.charCodeAt(start + 3) === 45) {
      const end = value.indexOf('-->', start + 4)
      return end === -1 ? SPECIAL_HTML_UNCLOSED : end + 2
    }
    if (value.startsWith('<![CDATA[', start)) {
      const end = value.indexOf(']]>', start + 9)
      return end === -1 ? SPECIAL_HTML_UNCLOSED : end + 2
    }
    return SPECIAL_HTML_NONE
  }
  if (next === 63) { // '?'
    const end = value.indexOf('?>', start + 2)
    return end === -1 ? SPECIAL_HTML_UNCLOSED : end + 1
  }
  return SPECIAL_HTML_NONE
}

const getInlineHtmlTagInfo = (tag) => {
  if (!tag || tag.length < 3 || tag.charCodeAt(0) !== 60 || tag.charCodeAt(tag.length - 1) !== 62) {
    return null
  }
  if (tag.startsWith('<!--') || tag.startsWith('<!') || tag.startsWith('<?')) {
    return null
  }
  const tagMatch = tag.match(INLINE_HTML_TAG_REGEXP)
  if (!tagMatch) return null
  const isClosing = !!tagMatch[1]
  const tagName = tagMatch[2] ? tagMatch[2].toLowerCase() : ''
  if (!tagName) return null
  const isVoid = INLINE_HTML_VOID_TAGS.has(tagName)
  let isSelfClosing = false
  if (!isClosing && !isVoid) {
    isSelfClosing = INLINE_HTML_SELF_CLOSE_REGEXP.test(tag)
  }
  return { isClosing, tagName, isVoid, isSelfClosing }
}

const findHtmlTagEnd = (value, start) => {
  const specialEnd = findSpecialHtmlEnd(value, start)
  if (specialEnd >= start) return specialEnd
  if (specialEnd === SPECIAL_HTML_UNCLOSED) return -1
  let idx = start + 1
  let quote = 0
  while (idx < value.length) {
    const ch = value.charCodeAt(idx)
    if (quote) {
      if (ch === quote) quote = 0
    } else if (ch === 34 || ch === 39) { // " or '
      quote = ch
    } else if (ch === 62) { // '>'
      return idx
    }
    idx++
  }
  return -1
}

const isEscapableHtmlTag = (tag) => {
  if (!tag || tag.length < 3 || tag.charCodeAt(0) !== 60 || tag.charCodeAt(tag.length - 1) !== 62) {
    return false
  }
  if (tag.startsWith('<!--') || tag.startsWith('<!') || tag.startsWith('<?')) {
    return false
  }
  const tagMatch = tag.match(INLINE_HTML_TAG_REGEXP)
  if (!tagMatch) return false

  const isClosing = !!tagMatch[1]
  const tail = tag.slice(tagMatch[0].length, -1).trim()
  if (isClosing) {
    return tail === ''
  }
  if (!tail || tail === '/') return true
  // malformed like <e/ee> is not treated as a tag-like token.
  if (tail.charCodeAt(0) === 47) return false
  return true
}

const getCoreRuleAnchor = (md) => {
  if (!md || !md.core || !md.core.ruler || !md.core.ruler.__rules__) return null
  const rules = md.core.ruler.__rules__
  let anchor = null
  let anchorIdx = -1
  for (let i = 0; i < rules.length; i++) {
    const name = rules[i].name
    if (name === 'text_join' || name === 'cjk_breaks') {
      if (i > anchorIdx) {
        anchorIdx = i
        anchor = name
      }
    }
  }
  return anchor
}

const safeCoreRule = (md, id, handler) => {
  if (!md || !md.core || !md.core.ruler) return
  const anchor = getCoreRuleAnchor(md)
  if (anchor) {
    md.core.ruler.after(anchor, id, handler)
  } else {
    md.core.ruler.after('inline', id, handler)
  }
}

const ensureCoreRuleLastByName = (ruler, ruleName) => {
  if (!ruler || !ruler.__rules__) return
  const rules = ruler.__rules__
  const length = rules.length
  if (!length) return
  if (rules[length - 1] && rules[length - 1].name === ruleName) return
  let idx = -1
  for (let i = 0; i < length - 1; i++) {
    if (rules[i].name === ruleName) {
      idx = i
      break
    }
  }
  if (idx === -1) return
  const [rule] = rules.splice(idx, 1)
  rules.push(rule)
  ruler.__cache__ = null
}

const ensureCoreRuleOrder = (md) => {
  if (!md || !md.core || !md.core.ruler) return
  const ruler = md.core.ruler
  // Keep conversion after text_join/cjk_breaks and later-added core rules.
  ensureCoreRuleLastByName(ruler, 'inline_ruler_convert')
  // Paragraph wrapper adjustments should run after conversion/deletes/line markers.
  ensureCoreRuleLastByName(ruler, 'paragraph_wrapper_adjust')
}

const patchCoreRulerOrderGuard = (md) => {
  if (!md || !md.core || !md.core.ruler) return
  if (md.__coreRulerOrderGuardPatched) return
  md.__coreRulerOrderGuardPatched = true
  const ruler = md.core.ruler

  const wrapMutator = (methodName) => {
    const original = ruler[methodName]
    if (typeof original !== 'function') return
    ruler[methodName] = function guardedCoreRulerMutator (...args) {
      const result = original.apply(this, args)
      ensureCoreRuleOrder(md)
      return result
    }
  }

  wrapMutator('push')
  wrapMutator('after')
  wrapMutator('before')
  wrapMutator('at')
  ensureCoreRuleOrder(md)
}

const updateRawHtmlTag = (rawTag, token) => {
  if (
    !token
    || token.type !== 'html_inline'
    || (token.meta && token.meta.__rendererInlineGenerated)
  ) {
    return rawTag
  }
  const info = getInlineHtmlTagInfo(token.content || '')
  if (!info) return rawTag
  if (rawTag) {
    return info.isClosing && info.tagName === rawTag ? '' : rawTag
  }
  if (
    !info.isClosing
    && !info.isVoid
    && !info.isSelfClosing
    && INLINE_HTML_RAW_TEXT_TAGS.has(info.tagName)
  ) {
    return info.tagName
  }
  return rawTag
}

const ensureInlineHtmlContext = (tokens) => {
  if (!tokens || tokens.__inlineHtmlContextReady) return
  tokens.__inlineHtmlContextReady = true
  let rawTag = ''
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) continue
    if (token.type === 'html_inline') {
      rawTag = updateRawHtmlTag(rawTag, token)
    } else if (token.type === 'text' && rawTag) {
      token.meta = token.meta || {}
      token.meta.__insideRawHtmlInline = true
    }
  }
}

const isInlinePreparseInsideRawHtml = (state) => {
  const tokens = state && state.tokens
  if (!tokens) return false
  let context = state.__inlinePreparseRawHtmlContext
  if (!context) {
    context = { tokenIndex: 0, rawTag: '' }
    state.__inlinePreparseRawHtmlContext = context
  }
  for (let i = context.tokenIndex; i < tokens.length; i++) {
    context.rawTag = updateRawHtmlTag(context.rawTag, tokens[i])
  }
  context.tokenIndex = tokens.length
  return !!context.rawTag
}

const hasInlineHtmlTokens = (tokens) => {
  if (!tokens) return false
  if (tokens.__hasRawInlineHtmlTokens !== undefined) return tokens.__hasRawInlineHtmlTokens
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (
      token
      && token.type === 'html_inline'
      && !(token.meta && token.meta.__rendererInlineGenerated)
    ) {
      tokens.__hasRawInlineHtmlTokens = true
      return true
    }
  }
  tokens.__hasRawInlineHtmlTokens = false
  return false
}

const suppressInlineTokenOutput = (token, metaKey = '') => {
  if (!token) return
  token.hidden = true
  token.content = ''
  token.tag = ''
  token.nesting = 0
  if (token.type !== 'text') {
    token.type = 'text'
  }
  if (metaKey) {
    token.meta = token.meta || {}
    token.meta[metaKey] = true
  }
}

const hideInlineTokensAfter = (tokens, startIdx, metaKey = '__starCommentDelete') => {
  for (let i = startIdx; i < tokens.length; i++) {
    suppressInlineTokenOutput(tokens[i], metaKey)
  }
}

const getBackslashCountBefore = (text, index, meta) => {
  if (meta && meta.__backslashLookup) {
    return meta.__backslashLookup(index)
  }
  return countBackslashesBefore(text, index)
}

const normalizeEscapeSentinels = (text, token) => {
  if (!text) return text
  if (token && token.meta && token.meta.__sentinelNormalized) return text
  const hasSentinel = text.indexOf(ESCAPED_STAR_SENTINEL) !== -1
    || text.indexOf(ACTIVE_STAR_SENTINEL) !== -1
    || text.indexOf(ESCAPED_PERCENT_SENTINEL) !== -1
    || text.indexOf(ACTIVE_PERCENT_SENTINEL) !== -1
  if (!hasSentinel) return text

  if (!token) return text
  const meta = token.meta || (token.meta = {})
  meta.__sentinelNormalized = true
  let activeStars = null
  let escapedStars = null
  let activePercents = null
  let escapedPercents = null

  let rebuilt = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === ESCAPED_STAR_SENTINEL || ch === ACTIVE_STAR_SENTINEL) {
      const next = text[i + 1]
      if (next === STAR_CHAR) {
        const idx = rebuilt.length
        if (ch === ESCAPED_STAR_SENTINEL) {
          if (!escapedStars) {
            escapedStars = meta.__forceEscapedStars || (meta.__forceEscapedStars = [])
          }
          escapedStars.push(idx)
        } else {
          if (!activeStars) {
            activeStars = meta.__forceActiveStars || (meta.__forceActiveStars = [])
          }
          activeStars.push(idx)
        }
        continue
      }
      rebuilt += ch
      continue
    }
    if (ch === ESCAPED_PERCENT_SENTINEL || ch === ACTIVE_PERCENT_SENTINEL) {
      const next = text[i + 1]
      const next2 = text[i + 2]
      if (next === PERCENT_CHAR && next2 === PERCENT_CHAR) {
        const idx = rebuilt.length
        if (ch === ESCAPED_PERCENT_SENTINEL) {
          if (!escapedPercents) {
            escapedPercents = meta.__forceEscapedPercents || (meta.__forceEscapedPercents = [])
          }
          escapedPercents.push(idx)
        } else {
          if (!activePercents) {
            activePercents = meta.__forceActivePercents || (meta.__forceActivePercents = [])
          }
          activePercents.push(idx)
        }
        continue
      }
      rebuilt += ch
      continue
    }
    rebuilt += ch
  }
  return rebuilt
}

const isEscapedStar = (text, index, token) => {
  const meta = token && token.meta
  if (meta) {
    const active = meta.__forceActiveStars
    if (active && active.indexOf(index) !== -1) return false
    const escaped = meta.__forceEscapedStars
    if (escaped && escaped.indexOf(index) !== -1) return true
  }
  return (getBackslashCountBefore(text, index, meta) & 1) === 1
}

const isEscapedPercent = (text, index, token) => {
  const meta = token && token.meta
  if (meta) {
    const active = meta.__forceActivePercents
    if (active && active.indexOf(index) !== -1) return false
    const escaped = meta.__forceEscapedPercents
    if (escaped && escaped.indexOf(index) !== -1) return true
  }
  return isEscapedStar(text, index, token)
}

const collapseMarkerEscapes = (value, marker) => {
  if (!value || !marker) return value
  if (value.indexOf(marker) === -1) return value
  if (value.indexOf('\\') === -1) return value

  const markerLen = marker.length
  if (markerLen === 0 || value.length < markerLen) return value
  const lookup = createBackslashLookup(value)
  if (!lookup) return value

  const markerCode = markerLen === 1 ? marker.charCodeAt(0) : 0
  const limit = value.length - markerLen
  let rebuilt = ''
  let cursor = 0
  let i = 0
  let changed = false

  while (i <= limit) {
    const isMarker = markerLen === 1
      ? value.charCodeAt(i) === markerCode
      : value.startsWith(marker, i)
    if (!isMarker) {
      i++
      continue
    }
    const backslashCount = lookup(i)
    if (!backslashCount) {
      i += markerLen
      continue
    }
    changed = true
    const start = i - backslashCount
    if (start > cursor) {
      rebuilt += value.slice(cursor, start)
    }
    const keepCount = backslashCount >> 1
    if (keepCount > 0) rebuilt += '\\'.repeat(keepCount)
    rebuilt += marker
    i += markerLen
    cursor = i
  }

  if (!changed) return value
  if (cursor < value.length) {
    rebuilt += value.slice(cursor)
  }
  return rebuilt
}

const applyEscapeMetaInlineRule = (state, silent) => {
  if (!state) return false
  const start = state.pos
  const src = state.src
  const max = state.posMax
  if (start >= max || src.charCodeAt(start) !== 92) return false

  let pos = start
  while (pos < max && src.charCodeAt(pos) === 92) pos++
  const run = pos - start
  const next = pos < max ? src.charCodeAt(pos) : -1
  const isStar = next === STAR_CHAR_CODE
  const isPercentPair = next === PERCENT_CHAR_CODE && pos + 1 < max && src.charCodeAt(pos + 1) === PERCENT_CHAR_CODE
  if (!isStar && !isPercentPair) return false

  const escaped = (run & 1) === 1
  const keep = run >> 1
  const keepStr = keep > 0 ? '\\'.repeat(keep) : ''

  if (!silent) {
    const token = state.push('text', '', 0)
    if (isStar) {
      const sentinel = escaped ? ESCAPED_STAR_SENTINEL : ACTIVE_STAR_SENTINEL
      token.content = keepStr + sentinel + STAR_CHAR
    } else {
      const sentinel = escaped ? ESCAPED_PERCENT_SENTINEL : ACTIVE_PERCENT_SENTINEL
      token.content = keepStr + sentinel + PERCENT_MARKER
    }
  }

  state.pos = isStar ? pos + 1 : pos + 2
  return true
}

const isEscapedSourceMarker = (src, index, getEscapesBefore = null) => {
  if (getEscapesBefore) {
    return (getEscapesBefore(index) & 1) === 1
  }
  let count = 0
  for (let i = index - 1; i >= 0 && src.charCodeAt(i) === 92; i--) {
    count++
  }
  return (count & 1) === 1
}

const findInlineStarCommentClose = (src, from, max, getEscapesBefore = null, hasSourceBackslash = true) => {
  if (!hasSourceBackslash) {
    const idx = src.indexOf(STAR_CHAR, from)
    return idx !== -1 && idx < max ? idx : -1
  }
  let i = src.indexOf(STAR_CHAR, from)
  while (i !== -1 && i < max) {
    if (!isEscapedSourceMarker(src, i, getEscapesBefore)) return i
    i = src.indexOf(STAR_CHAR, i + 1)
  }
  return -1
}

const findInlinePercentCommentClose = (src, from, max, getEscapesBefore = null, hasSourceBackslash = true) => {
  if (!hasSourceBackslash) {
    const idx = src.indexOf(PERCENT_MARKER, from)
    return idx !== -1 && idx + 1 < max ? idx : -1
  }
  let i = src.indexOf(PERCENT_MARKER, from)
  while (i !== -1 && i + 1 < max) {
    if (!isEscapedSourceMarker(src, i, getEscapesBefore)) return i
    i = src.indexOf(PERCENT_MARKER, i + 1)
  }
  return -1
}

const isInlineTextStopCharCode = (code) => {
  // Keep this list aligned with markdown-it `rules_inline/text.mjs` isTerminatorChar.
  switch (code) {
    case 10: // '\n'
    case 33: // !
    case 35: // #
    case 36: // $
    case 37: // %
    case 38: // &
    case 42: // *
    case 43: // +
    case 45: // -
    case 58: // :
    case 60: // <
    case 61: // =
    case 62: // >
    case 64: // @
    case 91: // [
    case 92: // \
    case 93: // ]
    case 94: // ^
    case 95: // _
    case 96: // `
    case 123: // {
    case 125: // }
    case 126: // ~
      return true
    default:
      return false
  }
}

const ensureInlinePreparseSourceFlags = (state, starEnabled, percentEnabled, figureReferenceAutoEnabled) => {
  if (state.__inlinePreparseSourceFlags) return state.__inlinePreparseSourceFlags
  const src = state && typeof state.src === 'string' ? state.src : ''
  const flags = {
    hasStar: !!starEnabled && src.indexOf(STAR_CHAR) !== -1,
    hasPercent: !!percentEnabled && src.indexOf(PERCENT_MARKER) !== -1,
    hasFigureReference: !!figureReferenceAutoEnabled && hasFigureReferenceCandidate(src),
    hasInlineHtml: undefined,
  }
  state.__inlinePreparseSourceFlags = flags
  return flags
}

const ensureSourceBackslashLookup = (state, src) => {
  if (!state) return null
  if (state.__sourceBackslashLookup !== undefined) return state.__sourceBackslashLookup
  const lookup = createBackslashLookup(src)
  state.__sourceBackslashLookup = lookup
  return lookup
}

const createInlinePreparseRule = (runtime, preparseProfile) => {
  const starDeleteMode = !!preparseProfile.starDeleteMode
  const percentDeleteMode = !!preparseProfile.percentDeleteMode
  const percentClass = preparseProfile.percentClass || DEFAULT_PERCENT_CLASS
  const figureReferenceTag = runtime.figureReferenceTag
  const figureReferenceClass = runtime.figureReferenceClass
  const starInlineEnabled = runtime.starInlineEnabled
  const percentInlineEnabled = runtime.percentInlineEnabled
  const figureReferenceAutoEnabled = runtime.figureReferenceAutoEnabled
  return (state, silent) => {
    const sourceFlags = ensureInlinePreparseSourceFlags(
      state,
      starInlineEnabled,
      percentInlineEnabled,
      figureReferenceAutoEnabled,
    )
    const starInlineMode = sourceFlags.hasStar
    const percentInlineMode = sourceFlags.hasPercent
    const figureReferenceMode = sourceFlags.hasFigureReference
    if (!starInlineMode && !percentInlineMode && !figureReferenceMode) return false

    const start = state.pos
    const max = state.posMax
    if (start >= max) return false
    const src = state.src
    if (state.md && state.md.options && state.md.options.html) {
      if (sourceFlags.hasInlineHtml === undefined) {
        sourceFlags.hasInlineHtml = src.indexOf('<') !== -1
      }
      if (sourceFlags.hasInlineHtml && isInlinePreparseInsideRawHtml(state)) return false
    }
    const getEscapesBefore = ensureSourceBackslashLookup(state, src)
    const hasSourceBackslash = !!getEscapesBefore

    let figureReferenceMatch = null
    let commentClosePos = -1
    const detectMarkerType = (idx) => {
      if (
        starInlineMode
        && src.charCodeAt(idx) === STAR_CHAR_CODE
        && (!hasSourceBackslash || !isEscapedSourceMarker(src, idx, getEscapesBefore))
      ) {
        const closePos = findInlineStarCommentClose(
          src,
          idx + 1,
          max,
          getEscapesBefore,
          hasSourceBackslash,
        )
        if (closePos !== -1) {
          commentClosePos = closePos
          return 1
        }
      }
      if (
        percentInlineMode
        && idx + 1 < max
        && src.charCodeAt(idx) === PERCENT_CHAR_CODE
        && src.charCodeAt(idx + 1) === PERCENT_CHAR_CODE
        && (!hasSourceBackslash || !isEscapedSourceMarker(src, idx, getEscapesBefore))
      ) {
        const closePos = findInlinePercentCommentClose(
          src,
          idx + 2,
          max,
          getEscapesBefore,
          hasSourceBackslash,
        )
        if (closePos !== -1) {
          commentClosePos = closePos
          return 2
        }
      }
      if (figureReferenceMode) {
        const code = src.charCodeAt(idx)
        if (
          (code === 40 || code === 0xFF08)
          && (!hasSourceBackslash || !isEscapedSourceMarker(src, idx, getEscapesBefore))
        ) {
          const match = parseFigureReferenceAt(src, idx, max)
          if (match) {
            figureReferenceMatch = match
            return 3
          }
        }
      }
      return 0
    }

    let candidateStart = start
    let markerType = detectMarkerType(start)
    if (!markerType) {
      const startCode = src.charCodeAt(start)
      if (isInlineTextStopCharCode(startCode)) return false
      for (let i = start + 1; i < max; i++) {
        const code = src.charCodeAt(i)
        if (isInlineTextStopCharCode(code)) return false
        figureReferenceMatch = null
        commentClosePos = -1
        markerType = detectMarkerType(i)
        if (!markerType) continue
        if (silent) return false
        const token = state.push('text', '', 0)
        token.content = src.slice(start, i)
        candidateStart = i
        break
      }
      if (!markerType) return false
    }

    if (markerType === 3) {
      const match = figureReferenceMatch
      if (!match) return false
      if (silent) {
        state.pos = match.end
        return true
      }

      const opening = state.push('text', '', 0)
      opening.content = src.slice(match.start, match.contentStart)
      const open = state.push('figure_reference_open', figureReferenceTag, 1)
      open.attrSet('class', figureReferenceClass)
      const content = state.push('text', '', 0)
      content.content = src.slice(match.contentStart, match.contentEnd)
      state.push('figure_reference_close', figureReferenceTag, -1)
      const closing = state.push('text', '', 0)
      closing.content = src.slice(match.contentEnd, match.end)
      state.pos = match.end
      return true
    }

    const closePos = commentClosePos
    if (closePos === -1) return false
    if (silent) {
      state.pos = markerType === 1 ? closePos + 1 : closePos + 2
      return true
    }

    const end = markerType === 1 ? closePos + 1 : closePos + 2
    const rawSegment = src.slice(candidateStart, end)
    const deleteMode = markerType === 1 ? starDeleteMode : percentDeleteMode
    if (!deleteMode) {
      const htmlEnabled = !!(state.md && state.md.options && state.md.options.html)
      const token = state.push('html_inline', '', 0)
      const segment = htmlEnabled ? rawSegment : escapeTextContent(rawSegment)
      token.meta = token.meta || {}
      token.meta.__rendererInlineGenerated = true
      if (markerType === 1) {
        token.content = '<span class="star-comment">' + segment + '</span>'
      } else {
        token.content = '<span class="' + percentClass + '">' + segment + '</span>'
      }
    }

    state.pos = end
    return true
  }
}

const isStarCommentParagraph = (inlineTokens) => {
  if (!inlineTokens || !inlineTokens.length) return false
  if (inlineTokens.__starCommentParagraphCached !== undefined) {
    return inlineTokens.__starCommentParagraphCached
  }
  const firstToken = inlineTokens[0]
  let result = false
  if (firstToken && firstToken.type === 'text' && firstToken.content) {
    result = firstToken.content.charCodeAt(0) === STAR_CHAR_CODE
      && !isEscapedStar(firstToken.content, 0, firstToken)
  }
  inlineTokens.__starCommentParagraphCached = result
  return result
}

const isPercentCommentParagraph = (inlineTokens) => {
  if (!inlineTokens || !inlineTokens.length) return false
  if (inlineTokens.__percentCommentParagraphCached !== undefined) {
    return inlineTokens.__percentCommentParagraphCached
  }
  const firstToken = inlineTokens[0]
  let result = false
  if (firstToken && firstToken.type === 'text' && firstToken.content && firstToken.content.length >= 2) {
    result = firstToken.content[0] === PERCENT_CHAR
      && firstToken.content[1] === PERCENT_CHAR
      && !isEscapedPercent(firstToken.content, 0, firstToken)
  }
  inlineTokens.__percentCommentParagraphCached = result
  return result
}

const lineStartsWithStar = sharedLineStartsWithStar
const lineStartsWithPercent = sharedLineStartsWithPercent

const getCoreSourceFlags = (state) => {
  if (!state) {
    return {
      hasStar: false,
      hasPercent: false,
    }
  }
  if (state.__rendererInlineSourceFlags) return state.__rendererInlineSourceFlags
  const src = typeof state.src === 'string' ? state.src : ''
  const flags = {
    hasStar: src.indexOf(STAR_CHAR) !== -1,
    hasPercent: src.indexOf(PERCENT_MARKER) !== -1,
  }
  state.__rendererInlineSourceFlags = flags
  return flags
}

const getCommentLineCache = (state) => {
  if (!state || !state.src) return null
  const cache = state.__commentLineCache
  const src = state.src
  if (cache && cache.src === src) return cache
  // markdown-it core normalize has already canonicalized line endings to LF.
  const lines = src.split('\n')
  const nextCache = {
    src,
    lines,
    starFlags: new Array(lines.length),
    percentFlags: new Array(lines.length),
    trimmedLines: new Array(lines.length),
  }
  state.__commentLineCache = nextCache
  return nextCache
}

const getCachedLineFlag = (flags, lines, idx, detector) => {
  let flag = flags[idx]
  if (flag !== undefined) return flag
  flag = detector(lines[idx] || '')
  flags[idx] = flag
  return flag
}

const getCachedStarLineFlag = (cache, idx) => {
  return getCachedLineFlag(cache.starFlags, cache.lines, idx, lineStartsWithStar)
}

const getCachedPercentLineFlag = (cache, idx) => {
  return getCachedLineFlag(cache.percentFlags, cache.lines, idx, lineStartsWithPercent)
}

const getCachedTrimmedLine = (cache, idx) => {
  let trimmed = cache.trimmedLines[idx]
  if (trimmed !== undefined) return trimmed
  trimmed = (cache.lines[idx] || '').trim()
  cache.trimmedLines[idx] = trimmed
  return trimmed
}

const createIgnoredLineRangeIndex = (ranges) => {
  return {
    has (line) {
      let low = 0
      let high = (ranges.length >> 1) - 1
      while (low <= high) {
        const mid = (low + high) >> 1
        const offset = mid << 1
        const start = ranges[offset]
        const end = ranges[offset + 1]
        if (line < start) {
          high = mid - 1
        } else if (line >= end) {
          low = mid + 1
        } else {
          return true
        }
      }
      return false
    },
  }
}

const collectIgnoredCommentLines = (tokens) => {
  let sourceRanges = null
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!isIgnoredCommentLineToken(token)) continue
    const start = token.map[0]
    const end = token.map[1]
    if (end <= start) continue
    if (!sourceRanges) sourceRanges = []
    sourceRanges.push([start, end])
  }
  if (!sourceRanges) return null

  sourceRanges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const ranges = []
  for (let i = 0; i < sourceRanges.length; i++) {
    const start = sourceRanges[i][0]
    const end = sourceRanges[i][1]
    const lastEndIdx = ranges.length - 1
    if (lastEndIdx >= 0 && start <= ranges[lastEndIdx]) {
      if (end > ranges[lastEndIdx]) ranges[lastEndIdx] = end
    } else {
      ranges.push(start, end)
    }
  }
  return createIgnoredLineRangeIndex(ranges)
}

const getIgnoredCommentLines = (state) => {
  if (!state) return null
  if (state.__commentLineIgnoredLines !== undefined) {
    return state.__commentLineIgnoredLines
  }
  const ignoredLines = collectIgnoredCommentLines(state.tokens || [])
  state.__commentLineIgnoredLines = ignoredLines
  return ignoredLines
}

const hideTokenRange = (tokens, start, end) => {
  if (!tokens || start < 0 || end < start) return
  for (let i = start; i <= end && i < tokens.length; i++) {
    tokens[i].hidden = true
  }
}

const findListItemBounds = (tokens, inlineIdx) => {
  if (!tokens || inlineIdx <= 0) return null

  let openIdx = -1
  let depth = 0
  for (let i = inlineIdx - 1; i >= 0; i--) {
    const token = tokens[i]
    if (!token) continue
    if (token.type === 'list_item_close') {
      depth++
      continue
    }
    if (token.type !== 'list_item_open') continue
    if (depth === 0) {
      openIdx = i
      break
    }
    depth--
  }
  if (openIdx < 0) return null

  depth = 0
  for (let i = inlineIdx + 1; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.type === 'list_item_open') {
      depth++
      continue
    }
    if (token.type === 'list_item_close') {
      if (depth === 0) {
        return [openIdx, i]
      }
      depth--
    }
  }
  return null
}

const isIgnoredCommentLineToken = (token) => {
  if (!token || !token.block || !token.map) return false
  if (token.type === 'code_block' || token.type === 'fence') return true
  if (token.tag && (token.tag === 'code' || token.tag === 'math')) return true
  if (token.type && token.type.indexOf('math') !== -1) return true
  return false
}

const isLineBreakToken = (token) => {
  if (!token) return false
  const type = token.type
  return type === 'softbreak' || type === 'hardbreak'
}

const findLastTextTokenIndex = (tokens, start, end, predicate = null) => {
  for (let i = end - 1; i >= start; i--) {
    const token = tokens[i]
    if (!token || token.type !== 'text' || token.content === '') continue
    if (predicate && !predicate(token, i)) continue
    return i
  }
  return -1
}

const findParagraphWrapBounds = (tokens) => {
  let start = -1
  let end = -1
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token || token.hidden || token.type !== 'text' || token.content === '') continue
    if (token.meta && token.meta.__insideRawHtmlInline) continue
    if (start === -1) start = i
    end = i
  }
  return [start, end]
}

const deleteCommentLine = (tokens, start, end, breakIdx) => {
  tokens.__commentLineDeleteApplied = true
  for (let i = start; i < end; i++) {
    suppressInlineTokenOutput(tokens[i])
  }
  const beforeIdx = start - 1
  if (beforeIdx >= 0 && isLineBreakToken(tokens[beforeIdx])) {
    suppressInlineTokenOutput(tokens[beforeIdx])
  } else if (breakIdx !== -1 && tokens[breakIdx]) {
    suppressInlineTokenOutput(tokens[breakIdx])
  }
}

const annotateStarLine = (tokens, start, end, breakIdx, deleteMode) => {
  if (start >= end) return
  const firstToken = tokens[start]
  if (!firstToken || firstToken.type !== 'text') return
  let cursor = 0
  while (cursor < firstToken.content.length && (firstToken.content[cursor] === ' ' || firstToken.content[cursor] === '\t')) {
    cursor++
  }
  if (cursor >= firstToken.content.length) return
  if (firstToken.content[cursor] !== STAR_CHAR) return
  if (isEscapedStar(firstToken.content, cursor, firstToken)) return

  const endTextIdx = findLastTextTokenIndex(tokens, start, end, (token) => !(token.meta && token.meta.__insideRawHtmlInline))
  if (endTextIdx === -1) return

  firstToken.meta = firstToken.meta || {}
  firstToken.meta.__starLineGlobalStart = true
  for (let i = start; i < end; i++) {
    const token = tokens[i]
    if (!token) continue
    token.meta = token.meta || {}
    token.meta.__starLineGlobal = true
  }
  const endToken = tokens[endTextIdx]
  endToken.meta = endToken.meta || {}
  endToken.meta.__starLineGlobalEnd = true

  if (deleteMode) {
    deleteCommentLine(tokens, start, end, breakIdx)
  }
}

const annotatePercentLine = (tokens, start, end, breakIdx, deleteMode) => {
  if (start >= end) return
  const firstToken = tokens[start]
  if (!firstToken || firstToken.type !== 'text') return
  let firstContent = firstToken.content
  if (typeof firstContent !== 'string') {
    firstContent = firstContent == null ? '' : String(firstContent)
  }
  const normalized = normalizeEscapeSentinels(firstContent, firstToken)
  if (normalized !== firstContent) {
    firstToken.content = normalized
    firstContent = normalized
  }
  let cursor = 0
  while (cursor < firstContent.length && (firstContent[cursor] === ' ' || firstContent[cursor] === '\t')) {
    cursor++
  }
  if (cursor >= firstContent.length - 1) return
  if (firstContent[cursor] !== PERCENT_CHAR || firstContent[cursor + 1] !== PERCENT_CHAR) return
  if (isEscapedPercent(firstContent, cursor, firstToken)) return

  const endTextIdx = findLastTextTokenIndex(tokens, start, end, (token) => !(token.meta && token.meta.__insideRawHtmlInline))
  if (endTextIdx === -1) return

  firstToken.meta = firstToken.meta || {}
  firstToken.meta.__percentLineGlobalStart = true
  for (let i = start; i < end; i++) {
    const token = tokens[i]
    if (!token) continue
    token.meta = token.meta || {}
    token.meta.__percentLineGlobal = true
  }
  const endToken = tokens[endTextIdx]
  endToken.meta = endToken.meta || {}
  endToken.meta.__percentLineGlobalEnd = true

  if (deleteMode) {
    deleteCommentLine(tokens, start, end, breakIdx)
  }
}

const markCommentLinesGlobal = (tokens, markStar, starDeleteMode, markPercent, percentDeleteMode) => {
  if (markStar && tokens.__starCommentLineGlobalProcessed) markStar = false
  if (markPercent && tokens.__percentCommentLineGlobalProcessed) markPercent = false
  if (!markStar && !markPercent) return
  if (markStar) tokens.__starCommentLineGlobalProcessed = true
  if (markPercent) tokens.__percentCommentLineGlobalProcessed = true

  const ignoredLines = (markStar && tokens.__starCommentLineIgnoredLines)
    || (markPercent && tokens.__percentCommentLineIgnoredLines)
  const starBaseLine = markStar ? tokens.__starCommentLineBaseLine : null
  const percentBaseLine = markPercent ? tokens.__percentCommentLineBaseLine : null
  const baseLine = typeof starBaseLine === 'number' ? starBaseLine : percentBaseLine
  let absoluteLine = typeof baseLine === 'number' ? baseLine : null
  const trackLines = !!ignoredLines && absoluteLine !== null

  let lineStart = 0
  while (lineStart < tokens.length) {
    let lineEnd = lineStart
    while (lineEnd < tokens.length && !isLineBreakToken(tokens[lineEnd])) {
      lineEnd++
    }
    const shouldSkip = trackLines && ignoredLines.has(absoluteLine)
    if (!shouldSkip) {
      const breakIdx = lineEnd < tokens.length ? lineEnd : -1
      if (markStar) {
        annotateStarLine(tokens, lineStart, lineEnd, breakIdx, starDeleteMode)
      }
      if (markPercent) {
        annotatePercentLine(tokens, lineStart, lineEnd, breakIdx, percentDeleteMode)
      }
    }
    lineStart = lineEnd < tokens.length ? lineEnd + 1 : tokens.length
    if (absoluteLine !== null) {
      absoluteLine++
    }
  }
}

const ensureCommentLineCore = (md, config) => {
  const {
    ruleId,
    marker,
    getLineFlag,
    ignoredLinesKey,
    baseLineKey,
    metaKey,
  } = config

  safeCoreRule(md, ruleId, (state) => {
    if (!state.tokens || !state.tokens.length || !state.src) return
    const sourceFlags = getCoreSourceFlags(state)
    if (marker === STAR_CHAR) {
      if (!sourceFlags.hasStar) return
    } else if (!sourceFlags.hasPercent) {
      return
    }
    let cache = null
    let ignoredLines = null
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i]
      if (token.type !== 'inline' || !token.children || !token.children.length || !token.map) continue

      // Source-level marker flags also see fenced/code/math content. Delay the
      // line split and ignored-range index until a convertible text child is
      // present in an inline block.
      const inlineContent = typeof token.content === 'string' ? token.content : ''
      let hasTextMarker = inlineContent.indexOf(marker) !== -1
      if (!hasTextMarker && !inlineContent) {
        for (let j = 0; j < token.children.length; j++) {
          const child = token.children[j]
          if (child && child.type === 'text' && typeof child.content === 'string' && child.content.indexOf(marker) !== -1) {
            hasTextMarker = true
            break
          }
        }
      }
      if (!hasTextMarker) continue
      if (!cache) {
        cache = getCommentLineCache(state)
        ignoredLines = getIgnoredCommentLines(state)
      }
      token.children[ignoredLinesKey] = ignoredLines
      token.children[baseLineKey] = token.map[0]
      const blockEnd = token.map[1]
      let lineIdx = token.map[0]
      while (lineIdx < blockEnd) {
        if (!ignoredLines || !ignoredLines.has(lineIdx)) {
          if (getLineFlag(cache, lineIdx)) {
            let markLine = true
            let lookahead = lineIdx + 1
            while (lookahead < blockEnd) {
              if (ignoredLines && ignoredLines.has(lookahead)) {
                lookahead++
                continue
              }
              const trimmed = getCachedTrimmedLine(cache, lookahead)
              if (trimmed === '') {
                lookahead++
                continue
              }
              if (!getLineFlag(cache, lookahead)) {
                markLine = false
                break
              }
              lookahead++
            }
            if (markLine) {
              token.meta = token.meta || {}
              token.meta[metaKey] = true
            }
            break
          }
          const trimmedLine = getCachedTrimmedLine(cache, lineIdx)
          if (trimmedLine !== '') {
            break
          }
        }
        lineIdx++
      }
    }
  })
}

const ensureStarCommentLineCore = (md) => {
  ensureCommentLineCore(md, {
    ruleId: 'star_comment_line_marker',
    marker: STAR_CHAR,
    getLineFlag: getCachedStarLineFlag,
    ignoredLinesKey: '__starCommentLineIgnoredLines',
    baseLineKey: '__starCommentLineBaseLine',
    metaKey: STAR_COMMENT_LINE_META_KEY,
  })
}

const ensurePercentCommentLineCore = (md) => {
  ensureCommentLineCore(md, {
    ruleId: 'percent_comment_line_marker',
    marker: PERCENT_MARKER,
    getLineFlag: getCachedPercentLineFlag,
    ignoredLinesKey: '__percentCommentLineIgnoredLines',
    baseLineKey: '__percentCommentLineBaseLine',
    metaKey: PERCENT_COMMENT_LINE_META_KEY,
  })
}

const ensureCommentParagraphDeleteCore = (md, config) => {
  const { ruleId, sourceFlagKey, isCommentParagraph, deleteMetaKey } = config
  safeCoreRule(md, ruleId, (state) => {
    const tokens = state.tokens
    if (!tokens || !tokens.length) return
    const sourceFlags = getCoreSourceFlags(state)
    if (!sourceFlags[sourceFlagKey]) return
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.hidden || token.type !== 'inline' || !token.children || !token.children.length) {
        continue
      }
      if (!isCommentParagraph(token.children)) continue
      token.children[deleteMetaKey] = true
      const bounds = findListItemBounds(tokens, i)
      if (bounds) {
        hideTokenRange(tokens, bounds[0], bounds[1])
        i = bounds[1]
      }
    }
  })
}

const ensureStarCommentParagraphDeleteCore = (md) => {
  ensureCommentParagraphDeleteCore(md, {
    ruleId: 'star_comment_paragraph_delete',
    sourceFlagKey: 'hasStar',
    isCommentParagraph: isStarCommentParagraph,
    deleteMetaKey: '__starCommentParagraphDelete',
  })
}

const ensurePercentCommentParagraphDeleteCore = (md) => {
  ensureCommentParagraphDeleteCore(md, {
    ruleId: 'percent_comment_paragraph_delete',
    sourceFlagKey: 'hasPercent',
    isCommentParagraph: isPercentCommentParagraph,
    deleteMetaKey: '__percentCommentParagraphDelete',
  })
}

const shouldHideParagraphWrapper = (inlineToken) => {
  if (!inlineToken || inlineToken.type !== 'inline') return false
  if (inlineToken.meta && (inlineToken.meta[STAR_COMMENT_LINE_META_KEY] || inlineToken.meta[PERCENT_COMMENT_LINE_META_KEY])) return true
  const children = inlineToken.children
  if (!children) return false
  if (children.__starCommentParagraphDelete || children.__percentCommentParagraphDelete) return true
  if (!children.__commentLineDeleteApplied) return false
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (!child || child.hidden) continue
    if (child.type === 'text' && child.content === '') continue
    return false
  }
  return true
}

const findParagraphCloseIndex = (tokens, openIdx) => {
  const directIdx = openIdx + 2
  if (directIdx < tokens.length && tokens[directIdx] && tokens[directIdx].type === 'paragraph_close') {
    return directIdx
  }
  for (let i = directIdx + 1; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) continue
    if (token.type === 'paragraph_close') return i
    if (token.type === 'paragraph_open') break
  }
  return -1
}

const addTokenClass = (token, className) => {
  if (!token || !className) return
  if (typeof token.attrJoin === 'function') {
    token.attrJoin('class', className)
    return
  }
  const attrs = token.attrs || (token.attrs = [])
  for (let i = 0; i < attrs.length; i++) {
    const pair = attrs[i]
    if (pair[0] === 'class') {
      if (pair[1]) {
        pair[1] += ' ' + className
      } else {
        pair[1] = className
      }
      return
    }
  }
  attrs.push(['class', className])
}

const applyParagraphCommentClasses = (starParagraphClass, percentParagraphClass, paragraphToken, children) => {
  if (starParagraphClass && isStarCommentParagraph(children)) {
    addTokenClass(paragraphToken, starParagraphClass)
  }
  if (percentParagraphClass && isPercentCommentParagraph(children)) {
    addTokenClass(paragraphToken, percentParagraphClass)
  }
}

const ensureParagraphWrapperCore = (md, starParagraphClass, percentParagraphClass) => {
  const needsClass = !!(starParagraphClass || percentParagraphClass)
  safeCoreRule(md, 'paragraph_wrapper_adjust', (state) => {
    const tokens = state.tokens
    if (!tokens || !tokens.length) return
    const sourceFlags = getCoreSourceFlags(state)
    if (!sourceFlags.hasStar && !sourceFlags.hasPercent) {
      return
    }

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (!token || token.type !== 'paragraph_open') continue
      const inlineToken = tokens[i + 1]
      if (!inlineToken || inlineToken.type !== 'inline') continue

      if (shouldHideParagraphWrapper(inlineToken)) {
        // Keep block nesting intact; markdown-it uses a hidden closing token
        // to decide whether the following block needs a separating newline.
        token.hidden = true
        const closeIdx = findParagraphCloseIndex(tokens, i)
        if (closeIdx !== -1) {
          tokens[closeIdx].hidden = true
        }
        continue
      }

      if (needsClass) {
        applyParagraphCommentClasses(starParagraphClass, percentParagraphClass, token, inlineToken.children)
      }
    }
  })
}

const escapeInlineHtml = (value, flags) => {
  const hasAmp = (flags & HTML_ENTITY_AMP) !== 0
  const hasLt = (flags & HTML_ENTITY_LT) !== 0
  const hasGt = (flags & HTML_ENTITY_GT) !== 0
  const hasQuot = (flags & HTML_ENTITY_QUOT) !== 0
  if (!hasAmp && !hasLt && !hasGt && !hasQuot) return value

  const hasTagQuote = value.indexOf('"') !== -1 || value.indexOf('\'') !== -1
  if (!hasAmp && !hasQuot && HTML_GT_NONTAG_REGEXP && (!hasGt || !hasTagQuote)) {
    let escaped = value
    if (hasLt) {
      escaped = escaped.replace(HTML_LT_NONTAG_REGEXP, '&lt;')
    }
    if (hasGt) {
      escaped = escaped.replace(HTML_GT_NONTAG_REGEXP, '&gt;')
    }
    if (hasLt) {
      escaped = escaped
        .replace(HTML_EMPTY_TAG_REGEXP, '&lt;$1&gt;')
        .replace(HTML_SLASHED_TAG_REGEXP, '&lt;$1&gt;')
    }
    return escaped
  }

  const parseTags = hasLt || hasGt || (hasAmp && value.indexOf('<') !== -1) || hasQuot
  if (!parseTags) {
    let escaped = value
    if (hasAmp) escaped = escaped.replace(HTML_AMP_REGEXP, '&amp;')
    if (hasQuot) escaped = escaped.replace(/"/g, '&quot;')
    return escaped
  }

  let rebuilt = ''
  let i = 0
  while (i < value.length) {
    const ch = value.charCodeAt(i)
    if (ch === 60) { // '<'
      const end = findHtmlTagEnd(value, i)
      if (end === -1) {
        rebuilt += hasLt ? '&lt;' : '<'
        i++
        continue
      }
      const tag = value.slice(i, end + 1)
      if (isEscapableHtmlTag(tag)) {
        rebuilt += tag
      } else if (hasLt) {
        let inner = tag.slice(1, -1)
        if (hasAmp && inner.indexOf('&') !== -1) {
          inner = inner.replace(HTML_AMP_REGEXP, '&amp;')
        }
        rebuilt += '&lt;' + inner + '&gt;'
      } else {
        rebuilt += tag
      }
      i = end + 1
      continue
    }
    if (ch === 62) { // '>'
      rebuilt += hasGt ? '&gt;' : '>'
      i++
      continue
    }
    if (ch === 38) { // '&'
      rebuilt += hasAmp ? '&amp;' : '&'
      i++
      continue
    }
    if (ch === 34) { // '"'
      rebuilt += hasQuot ? '&quot;' : '"'
      i++
      continue
    }
    rebuilt += value[i]
    i++
  }
  return rebuilt
}

const convertRubyKnown = (cont, hasRubyWrapper) => {
  RUBY_REGEXP.lastIndex = 0
  let replaced = false
  const converted = cont.replace(RUBY_REGEXP, (match, wrappedBase, wrappedReading, plainBase, plainReading) => {
    const base = wrappedBase || plainBase
    const reading = wrappedReading || plainReading
    if (!base || !reading) return match
    replaced = true
    const rubyCont = base + '<rp>《</rp><rt>' + reading + '</rt><rp>》</rp>'
    return hasRubyWrapper ? rubyCont : '<ruby>' + rubyCont + '</ruby>'
  })

  return replaced ? converted : cont
}

const convertPercentCommentInlineSegment = (segment, deleteMode, percentClass, token) => {
  if (!segment || segment.indexOf(PERCENT_MARKER) === -1) return segment
  const openTag = deleteMode ? '' : '<span class="' + percentClass + '">'
  const closeTag = '</span>'
  const meta = token && token.meta
  const forcedActive = meta && meta.__forceActivePercents
  const forcedEscaped = meta && meta.__forceEscapedPercents
  const forcedActiveLen = forcedActive ? forcedActive.length : 0
  const forcedEscapedLen = forcedEscaped ? forcedEscaped.length : 0
  let forcedActiveIdx = 0
  let forcedEscapedIdx = 0
  const hasBackslash = segment.indexOf('\\') !== -1

  if (!forcedActiveLen && !forcedEscapedLen && !hasBackslash) {
    let rebuilt = ''
    let cursor = 0
    let openIdx = -1
    let markerIdx = segment.indexOf(PERCENT_MARKER)
    let mutated = false

    while (markerIdx !== -1) {
      if (openIdx === -1) {
        openIdx = markerIdx
      } else {
        mutated = true
        rebuilt += segment.slice(cursor, openIdx)
        if (!deleteMode) {
          rebuilt += openTag + segment.slice(openIdx, markerIdx + 2) + closeTag
        }
        cursor = markerIdx + 2
        openIdx = -1
      }
      markerIdx = segment.indexOf(PERCENT_MARKER, markerIdx + 2)
    }

    if (!mutated) return segment
    if (openIdx !== -1) {
      rebuilt += segment.slice(cursor, openIdx)
      cursor = openIdx
    }
    if (cursor < segment.length) {
      rebuilt += segment.slice(cursor)
    }
    return rebuilt
  }

  let getEscapesBefore = null
  if (hasBackslash) {
    if (meta && meta.__backslashLookup && token && token.content === segment) {
      getEscapesBefore = meta.__backslashLookup
    } else {
      getEscapesBefore = createBackslashLookup(segment)
    }
  }
  const isForcedActive = (idx) => {
    if (!forcedActiveLen) return false
    while (forcedActiveIdx < forcedActiveLen && forcedActive[forcedActiveIdx] < idx) forcedActiveIdx++
    return forcedActiveIdx < forcedActiveLen && forcedActive[forcedActiveIdx] === idx
  }
  const isForcedEscaped = (idx) => {
    if (!forcedEscapedLen) return false
    while (forcedEscapedIdx < forcedEscapedLen && forcedEscaped[forcedEscapedIdx] < idx) forcedEscapedIdx++
    return forcedEscapedIdx < forcedEscapedLen && forcedEscaped[forcedEscapedIdx] === idx
  }
  const isEscaped = (idx) => {
    if (isForcedActive(idx)) return false
    if (isForcedEscaped(idx)) return true
    if (!getEscapesBefore) return false
    return (getEscapesBefore(idx) & 1) === 1
  }
  let rebuilt = ''
  let cursor = 0
  let openIdx = -1

  for (let i = 0; i < segment.length - 1; i++) {
    if (segment.charCodeAt(i) !== PERCENT_CHAR_CODE || segment.charCodeAt(i + 1) !== PERCENT_CHAR_CODE) continue
    if (isEscaped(i)) continue
    if (openIdx === -1) {
      openIdx = i
      i++
      continue
    }
    const startEscapes = getEscapesBefore ? getEscapesBefore(openIdx) : 0
    const keptStartEscapes = startEscapes ? '\\'.repeat(Math.floor(startEscapes / 2)) : ''
    rebuilt += segment.slice(cursor, openIdx - startEscapes) + keptStartEscapes
    if (!deleteMode) {
      rebuilt += openTag + segment.slice(openIdx, i + 2) + closeTag
    }
    cursor = i + 2
    openIdx = -1
    i++
  }

  if (openIdx !== -1) {
    rebuilt += segment.slice(cursor, openIdx)
    cursor = openIdx
  }
  if (cursor < segment.length) {
    rebuilt += segment.slice(cursor)
  }
  if (!forcedActiveLen && !forcedEscapedLen) {
    return collapseMarkerEscapes(rebuilt, PERCENT_MARKER)
  }
  return rebuilt
}

const convertStarCommentInlineSegment = (segment, deleteMode, token) => {
  if (!segment || segment.indexOf(STAR_CHAR) === -1) return segment
  const openTag = deleteMode ? '' : '<span class="star-comment">'
  const closeTag = '</span>'
  const meta = token && token.meta
  const forcedActive = meta && meta.__forceActiveStars
  const forcedEscaped = meta && meta.__forceEscapedStars
  const forcedActiveLen = forcedActive ? forcedActive.length : 0
  const forcedEscapedLen = forcedEscaped ? forcedEscaped.length : 0
  let forcedActiveIdx = 0
  let forcedEscapedIdx = 0

  const hasBackslash = segment.indexOf('\\') !== -1

  if (!forcedActiveLen && !forcedEscapedLen && !hasBackslash) {
    let rebuilt = ''
    let cursor = 0
    let openIdx = -1
    let markerIdx = segment.indexOf(STAR_CHAR)
    let mutated = false

    while (markerIdx !== -1) {
      if (openIdx === -1) {
        openIdx = markerIdx
      } else {
        mutated = true
        rebuilt += segment.slice(cursor, openIdx)
        if (!deleteMode) {
          rebuilt += openTag + segment.slice(openIdx, markerIdx + 1) + closeTag
        }
        cursor = markerIdx + 1
        openIdx = -1
      }
      markerIdx = segment.indexOf(STAR_CHAR, markerIdx + 1)
    }

    if (!mutated) return segment
    if (openIdx !== -1) {
      rebuilt += segment.slice(cursor, openIdx)
      cursor = openIdx
    }
    if (cursor < segment.length) {
      rebuilt += segment.slice(cursor)
    }
    return rebuilt
  }

  let getEscapesBefore = null
  if (hasBackslash) {
    if (meta && meta.__backslashLookup && token && token.content === segment) {
      getEscapesBefore = meta.__backslashLookup
    } else {
      getEscapesBefore = createBackslashLookup(segment)
    }
  }

  const isForcedActive = (idx) => {
    if (!forcedActiveLen) return false
    while (forcedActiveIdx < forcedActiveLen && forcedActive[forcedActiveIdx] < idx) forcedActiveIdx++
    return forcedActiveIdx < forcedActiveLen && forcedActive[forcedActiveIdx] === idx
  }
  const isForcedEscaped = (idx) => {
    if (!forcedEscapedLen) return false
    while (forcedEscapedIdx < forcedEscapedLen && forcedEscaped[forcedEscapedIdx] < idx) forcedEscapedIdx++
    return forcedEscapedIdx < forcedEscapedLen && forcedEscaped[forcedEscapedIdx] === idx
  }
  const isEscaped = (idx) => {
    if (isForcedActive(idx)) return false
    if (isForcedEscaped(idx)) return true
    if (!getEscapesBefore) return false
    return (getEscapesBefore(idx) & 1) === 1
  }

  let rebuilt = ''
  let cursor = 0
  let openIdx = -1
  for (let i = 0; i < segment.length; i++) {
    if (segment.charCodeAt(i) !== STAR_CHAR_CODE) continue
    if (isEscaped(i)) continue
    if (openIdx === -1) {
      openIdx = i
      continue
    }
    const startEscapes = getEscapesBefore ? getEscapesBefore(openIdx) : 0
    const keptStartEscapes = startEscapes ? '\\'.repeat(Math.floor(startEscapes / 2)) : ''
    rebuilt += segment.slice(cursor, openIdx - startEscapes) + keptStartEscapes
    if (!deleteMode) {
      rebuilt += openTag + segment.slice(openIdx, i + 1) + closeTag
    }
    cursor = i + 1
    openIdx = -1
  }
  if (openIdx !== -1) {
    rebuilt += segment.slice(cursor, openIdx)
    cursor = openIdx
  }
  if (cursor < segment.length) {
    rebuilt += segment.slice(cursor)
  }
  if (!forcedActiveLen && !forcedEscapedLen) {
    return collapseMarkerEscapes(rebuilt, STAR_CHAR)
  }
  return rebuilt
}

const createRuntimePlan = createSharedRuntimePlan

const isExactFigureReferenceLabel = (value) => {
  const match = parseFigureReferenceLabelAt(value, 0)
  return !!(match && match.end === value.length)
}

const findAdjacentNonemptyToken = (children, start, step) => {
  for (let i = start; i >= 0 && i < children.length; i += step) {
    const token = children[i]
    if (!token || token.hidden || (token.type === 'text' && !token.content)) continue
    return token
  }
  return null
}

const convertManualFigureReferences = (children, className, strongTag, emphasisTag) => {
  for (let i = 0; i + 2 < children.length; i++) {
    const open = children[i]
    const content = children[i + 1]
    const close = children[i + 2]
    if (!open || open.hidden || !close || close.hidden) continue

    let outputTag = ''
    if (
      open.type === 'strong_open' && open.nesting === 1 && open.markup === '**'
      && close.type === 'strong_close' && close.nesting === -1 && close.markup === '**'
    ) {
      outputTag = strongTag
    } else if (
      open.type === 'em_open' && open.nesting === 1 && open.markup === '*'
      && close.type === 'em_close' && close.nesting === -1 && close.markup === '*'
    ) {
      outputTag = emphasisTag
    } else {
      continue
    }
    if (
      !content || content.hidden || content.type !== 'text'
      || typeof content.content !== 'string'
      || (content.meta && content.meta.__insideRawHtmlInline)
      || !isExactFigureReferenceLabel(content.content)
    ) {
      continue
    }
    const previous = findAdjacentNonemptyToken(children, i - 1, -1)
    const next = findAdjacentNonemptyToken(children, i + 3, 1)
    if (
      (previous && previous.nesting === 1 && (previous.markup === '*' || previous.markup === '**'))
      || (next && next.nesting === -1 && (next.markup === '*' || next.markup === '**'))
    ) {
      continue
    }

    open.type = 'figure_reference_open'
    open.tag = outputTag
    open.attrJoin('class', className)
    close.type = 'figure_reference_close'
    close.tag = outputTag
    i += 2
  }
}

const compileInlineTokenRunner = (profile) => {
  const htmlEnabled = profile.htmlEnabled
  const rubyEnabled = profile.rubyEnabled
  const starEnabled = profile.starEnabled
  const starInlineEnabled = profile.starInlineEnabled
  const starLineEnabled = profile.starLineEnabled
  const starParagraphEnabled = profile.starParagraphEnabled
  const starParagraphClassEnabled = profile.starParagraphClassEnabled
  const starDeleteEnabled = profile.starDeleteEnabled
  const percentEnabled = profile.percentEnabled
  const percentInlineEnabled = profile.percentInlineEnabled
  const percentLineEnabled = profile.percentLineEnabled
  const percentParagraphEnabled = profile.percentParagraphEnabled
  const percentParagraphClassEnabled = profile.percentParagraphClassEnabled
  const percentDeleteEnabled = profile.percentDeleteEnabled
  const percentClass = profile.percentClass || DEFAULT_PERCENT_CLASS
  const figureReferenceManualEnabled = profile.figureReferenceManualEnabled
  const figureReferenceTag = profile.figureReferenceTag
  const figureReferenceManualTagFromMarker = profile.figureReferenceManualTagFromMarker
  const figureReferenceClass = profile.figureReferenceClass
  const figureReferenceManualStrongTag = figureReferenceManualTagFromMarker ? 'b' : figureReferenceTag
  const figureReferenceManualEmphasisTag = figureReferenceManualTagFromMarker ? 'i' : figureReferenceTag
  const shouldNormalizeEscapes = starEnabled || percentEnabled

  return (state) => {
    const tokens = state.tokens
    if (!tokens || !tokens.length) return

    for (let i = 0; i < tokens.length; i++) {
      const blockToken = tokens[i]
      if (!blockToken || blockToken.type !== 'inline' || !blockToken.children || !blockToken.children.length) {
        continue
      }
      const blockContent = blockToken.content || ''
      let blockHasStar = starEnabled && blockContent.indexOf(STAR_CHAR) !== -1
      let blockHasPercent = percentEnabled && blockContent.indexOf(PERCENT_MARKER) !== -1
      let blockHasRuby = rubyEnabled && blockContent.indexOf(RUBY_MARK_CHAR) !== -1
      let blockHasManualFigureReference = figureReferenceManualEnabled
        && blockContent.indexOf('*') !== -1
        && hasFigureReferenceLabelCandidate(blockContent)
      if (!blockHasStar && !blockHasPercent && !blockHasRuby && !blockHasManualFigureReference && !blockContent) {
        for (let j = 0; j < blockToken.children.length; j++) {
          const token = blockToken.children[j]
          if (!token) continue
          if (
            !blockHasManualFigureReference
            && (token.type === 'strong_open' || token.type === 'em_open')
            && (token.markup === '**' || token.markup === '*')
          ) {
            blockHasManualFigureReference = true
          }
          if (token.type !== 'text' || typeof token.content !== 'string') continue
          if (!blockHasStar && token.content.indexOf(STAR_CHAR) !== -1) blockHasStar = true
          if (!blockHasPercent && token.content.indexOf(PERCENT_MARKER) !== -1) blockHasPercent = true
          if (!blockHasRuby && token.content.indexOf(RUBY_MARK_CHAR) !== -1) blockHasRuby = true
          if (
            (!starEnabled || blockHasStar)
            && (!percentEnabled || blockHasPercent)
            && (!rubyEnabled || blockHasRuby)
            && (!figureReferenceManualEnabled || blockHasManualFigureReference)
          ) {
            break
          }
        }
      }
      if (!blockHasStar && !blockHasPercent && !blockHasRuby && !blockHasManualFigureReference) {
        continue
      }
      const children = blockToken.children
      if (children.__inlineRulerProcessed) continue
      children.__inlineRulerProcessed = true

      const isStarParagraph = starParagraphEnabled && isStarCommentParagraph(children)
      const isPercentParagraph = percentParagraphEnabled && isPercentCommentParagraph(children)
      const blockHasCommentMarker = blockHasStar || blockHasPercent

      if (isStarParagraph && starDeleteEnabled) {
        children.__starCommentParagraphDelete = true
        hideInlineTokensAfter(children, 0, '__starCommentDelete')
        continue
      }
      if (isPercentParagraph && percentDeleteEnabled) {
        children.__percentCommentParagraphDelete = true
        hideInlineTokensAfter(children, 0, '__percentCommentDelete')
        continue
      }

      if (htmlEnabled && hasInlineHtmlTokens(children)) {
        ensureInlineHtmlContext(children)
      }
      const markStarLine = starLineEnabled && blockHasStar
      const markPercentLine = percentLineEnabled && blockHasPercent
      if (markStarLine || markPercentLine) {
        markCommentLinesGlobal(
          children,
          markStarLine,
          starDeleteEnabled,
          markPercentLine,
          percentDeleteEnabled,
        )
      }
      if (blockHasManualFigureReference) {
        convertManualFigureReferences(
          children,
          figureReferenceClass,
          figureReferenceManualStrongTag,
          figureReferenceManualEmphasisTag,
        )
        if (!blockHasStar && !blockHasPercent && !blockHasRuby) continue
      }

      const wrapStarParagraphInline = isStarParagraph && !starParagraphClassEnabled
      const wrapPercentParagraphInline = isPercentParagraph && !percentParagraphClassEnabled
      let paragraphWrapStart = -1
      let paragraphWrapEnd = -1
      if (wrapStarParagraphInline || wrapPercentParagraphInline) {
        const paragraphWrapBounds = findParagraphWrapBounds(children)
        paragraphWrapStart = paragraphWrapBounds[0]
        paragraphWrapEnd = paragraphWrapBounds[1]
      }

      for (let j = 0; j < children.length; j++) {
        const token = children[j]
        if (!token || token.hidden) continue
        if (token.type === 'text') {
          let content = token.content
          if (typeof content !== 'string') {
            content = content == null ? '' : String(content)
          }
          if (htmlEnabled && token.meta && token.meta.__insideRawHtmlInline) {
            continue
          }
          if (shouldNormalizeEscapes && blockHasCommentMarker) {
            const normalized = normalizeEscapeSentinels(content, token)
            if (normalized !== content) {
              token.content = normalized
              content = normalized
            }
          }
          const meta = token.meta
          const inStarLine = !!(starLineEnabled && meta && meta.__starLineGlobal)
          const inPercentLine = !!(percentLineEnabled && meta && meta.__percentLineGlobal)
          const needsWrap = wrapStarParagraphInline || wrapPercentParagraphInline || inStarLine || inPercentLine
          const hasRubyMarker = rubyEnabled && content.indexOf(RUBY_MARK_CHAR) !== -1
          const hasStarMarker = htmlEnabled && starInlineEnabled && content.indexOf(STAR_CHAR) !== -1
          const hasPercentMarker = htmlEnabled && percentInlineEnabled && content.indexOf(PERCENT_MARKER) !== -1
          if (!needsWrap && !hasRubyMarker && !hasStarMarker && !hasPercentMarker) {
            continue
          }

          const htmlFlags = getHtmlEntityFlags(content)
          const rawAnglesNeeded = (htmlFlags & (HTML_ENTITY_LT | HTML_ENTITY_GT)) !== 0
          let rebuilt = content
          let mutated = false
          let forceHtmlInline = false
          let rawAnglesMasked = false

          if (rawAnglesNeeded) {
            const masked = maskRawHtmlAngles(rebuilt)
            if (masked !== rebuilt) {
              rebuilt = masked
              rawAnglesMasked = true
            }
          }

          const htmlFlagsForEscape = rawAnglesNeeded
            ? (htmlFlags & (HTML_ENTITY_AMP | HTML_ENTITY_QUOT))
            : htmlFlags
          const needsEscape = htmlFlagsForEscape !== 0

          if (hasRubyMarker) {
            if (!htmlEnabled && rawAnglesMasked) {
              const restoredRubyTags = restoreMaskedRubyTags(rebuilt)
              if (restoredRubyTags !== rebuilt) {
                rebuilt = restoredRubyTags
                mutated = true
                forceHtmlInline = true
              }
            }
            const hasRubyWrapper = htmlEnabled ? detectRubyWrapper(children, j) : false
            const converted = convertRubyKnown(rebuilt, hasRubyWrapper)
            if (converted !== rebuilt) {
              rebuilt = converted
              mutated = true
            }
          }
          if (hasStarMarker) {
            const converted = convertStarCommentInlineSegment(rebuilt, starDeleteEnabled, token)
            if (converted !== rebuilt) {
              rebuilt = converted
              mutated = true
            }
          }
          if (hasPercentMarker) {
            const converted = convertPercentCommentInlineSegment(rebuilt, percentDeleteEnabled, percentClass, token)
            if (converted !== rebuilt) {
              rebuilt = converted
              mutated = true
            }
          }

          let prefix = ''
          let suffix = ''
          if (wrapStarParagraphInline) {
            if (j === paragraphWrapStart) prefix += '<span class="star-comment">'
            if (j === paragraphWrapEnd) suffix = '</span>' + suffix
          }
          if (wrapPercentParagraphInline) {
            if (j === paragraphWrapStart) prefix += '<span class="' + percentClass + '">'
            if (j === paragraphWrapEnd) suffix = '</span>' + suffix
          }
          if (inStarLine && meta) {
            if (meta.__starLineGlobalStart) prefix += '<span class="star-comment">'
            if (meta.__starLineGlobalEnd) suffix = '</span>' + suffix
          }
          if (inPercentLine && meta) {
            if (meta.__percentLineGlobalStart) prefix += '<span class="' + percentClass + '">'
            if (meta.__percentLineGlobalEnd) suffix = '</span>' + suffix
          }
          if (prefix || suffix) {
            rebuilt = prefix + rebuilt + suffix
            mutated = true
          }
          if (needsEscape) {
            forceHtmlInline = true
            const escaped = escapeInlineHtml(rebuilt, htmlFlagsForEscape)
            if (escaped !== rebuilt) {
              rebuilt = escaped
              mutated = true
            }
          }
          if (rawAnglesMasked) {
            const restored = restoreRawHtmlAngles(rebuilt)
            if (restored !== rebuilt) {
              rebuilt = restored
              mutated = true
              forceHtmlInline = true
            }
          }
          if (mutated || forceHtmlInline) {
            token.type = 'html_inline'
            token.tag = ''
            token.nesting = 0
            token.meta = token.meta || {}
            token.meta.__rendererInlineGenerated = true
            token.content = rebuilt
          } else if (rebuilt !== token.content) {
            token.content = rebuilt
          }
          continue
        }
      }
    }
  }
}

const getCompiledInlineTokenRunner = (runnerCache, runtime, htmlEnabled, percentClass) => {
  // The cache belongs to one installed markdown-it instance, whose runtime
  // profile is fixed. Only html mode can vary between renders.
  const key = htmlEnabled ? 1 : 0
  let runner = runnerCache[key]
  if (runner) return runner
  runner = compileInlineTokenRunner({
    htmlEnabled,
    rubyEnabled: runtime.rubyEnabled,
    starEnabled: runtime.starEnabled,
    starInlineEnabled: runtime.starInlineEnabled,
    starLineEnabled: runtime.starLineEnabled,
    starParagraphEnabled: runtime.starParagraphEnabled,
    starParagraphClassEnabled: runtime.starParagraphClassEnabled,
    starDeleteEnabled: runtime.starDeleteEnabled,
    percentEnabled: runtime.percentEnabled,
    percentInlineEnabled: runtime.percentInlineEnabled,
    percentLineEnabled: runtime.percentLineEnabled,
    percentParagraphEnabled: runtime.percentParagraphEnabled,
    percentParagraphClassEnabled: runtime.percentParagraphClassEnabled,
    percentDeleteEnabled: runtime.percentDeleteEnabled,
    percentClass,
    figureReferenceManualEnabled: runtime.figureReferenceManualEnabled,
    figureReferenceTag: runtime.figureReferenceTag,
    figureReferenceManualTagFromMarker: runtime.figureReferenceManualTagFromMarker,
    figureReferenceClass: runtime.figureReferenceClass,
  })
  runnerCache[key] = runner
  return runner
}

const convertInlineTokens = (runtime, runnerCache, percentClass) => {
  return (state) => {
    const htmlEnabled = !!(state.md && state.md.options && state.md.options.html)
    const runner = getCompiledInlineTokenRunner(runnerCache, runtime, htmlEnabled, percentClass)
    runner(state)
  }
}

const normalizePluginOptions = (md, option = {}) => {
  const escapeHtml = md && md.utils && typeof md.utils.escapeHtml === 'function'
    ? md.utils.escapeHtml
    : fallbackEscapeHtml
  const opt = normalizeSharedOptions(option)
  const percentClass = normalizePercentClass(escapeHtml, opt.percentClass)
  opt.percentClass = percentClass.raw
  opt.percentClassEscaped = percentClass.escaped
  return opt
}

function rendererInlineText (md, option = {}) {
  if (md.__rendererInlineTextInstalled) return
  const opt = normalizePluginOptions(md, option)
  const runtime = createRuntimePlan(opt)
  const rubyEnabled = runtime.rubyEnabled
  const starEnabled = runtime.starEnabled
  const starDeleteEnabled = runtime.starDeleteEnabled
  const starParagraphEnabled = runtime.starParagraphEnabled
  const starLineEnabled = runtime.starLineEnabled
  const starParagraphClass = runtime.starParagraphClass
  const starParagraphClassEnabled = runtime.starParagraphClassEnabled
  const percentEnabled = runtime.percentEnabled
  const percentDeleteEnabled = runtime.percentDeleteEnabled
  const percentParagraphEnabled = runtime.percentParagraphEnabled
  const percentLineEnabled = runtime.percentLineEnabled
  const percentParagraphClass = runtime.percentParagraphClass
  const percentParagraphClassEnabled = runtime.percentParagraphClassEnabled
  const figureReferenceAutoEnabled = runtime.figureReferenceAutoEnabled
  const figureReferenceManualEnabled = runtime.figureReferenceManualEnabled
  const anyEnabled = runtime.anyEnabled
  const markerEnabled = starEnabled || percentEnabled
  const inlinePreparseEnabled = runtime.starInlineEnabled
    || runtime.percentInlineEnabled
    || figureReferenceAutoEnabled
  const coreTransformEnabled = rubyEnabled || markerEnabled || figureReferenceManualEnabled
  const percentClass = opt.percentClassEscaped || DEFAULT_PERCENT_CLASS
  const needsParagraphSupport = !!(
    (starParagraphEnabled && starDeleteEnabled)
    || (starLineEnabled && starDeleteEnabled)
    || (percentParagraphEnabled && percentDeleteEnabled)
    || (percentLineEnabled && percentDeleteEnabled)
    || starParagraphClassEnabled
    || percentParagraphClassEnabled
  )
  if (!anyEnabled) {
    md.__rendererInlineTextInstalled = true
    return
  }

  if (coreTransformEnabled) {
    patchCoreRulerOrderGuard(md)
  }

  if (starLineEnabled) {
    ensureStarCommentLineCore(md)
  }
  if (percentLineEnabled) {
    ensurePercentCommentLineCore(md)
  }
  if (needsParagraphSupport) {
    ensureParagraphWrapperCore(md, starParagraphClass, percentParagraphClass)
  }
  if (starParagraphEnabled && starDeleteEnabled) {
    ensureStarCommentParagraphDeleteCore(md)
  }
  if (percentParagraphEnabled && percentDeleteEnabled) {
    ensurePercentCommentParagraphDeleteCore(md)
  }

  if (markerEnabled) {
    md.inline.ruler.before('escape', 'star_percent_escape_meta', applyEscapeMetaInlineRule)
  }
  if (inlinePreparseEnabled) {
    // Preserve the existing rule name as a compatibility anchor even though
    // the shared preparse now also recognizes figure references.
    md.inline.ruler.before('text', 'star_percent_comment_preparse', createInlinePreparseRule(runtime, {
      starDeleteMode: starDeleteEnabled,
      percentDeleteMode: percentDeleteEnabled,
      percentClass,
    }))
  }

  if (coreTransformEnabled) {
    const inlineTokenRunnerCache = []
    safeCoreRule(md, 'inline_ruler_convert', convertInlineTokens(runtime, inlineTokenRunnerCache, percentClass))
  }
  md.__rendererInlineTextInstalled = true
}

export default rendererInlineText
