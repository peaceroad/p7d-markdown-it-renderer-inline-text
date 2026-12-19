import {
  STAR_CHAR,
  STAR_CHAR_CODE,
  PERCENT_CHAR_CODE,
  PERCENT_MARKER,
  DEFAULT_STAR_CLASS,
  DEFAULT_PERCENT_CLASS,
  RUBY_MARK_CHAR,
  hasFigureReferenceCandidate,
  hasFigureReferenceLabelCandidate,
  parseFigureReferenceAt,
  parseFigureReferenceLabelAt,
  normalizeOptions as normalizeSharedOptions,
  countBackslashesBefore,
  trimLineStartIndex,
  createBackslashLookup,
  findInlineCommentClose,
  matchExplicitRuby,
  scanRuby,
  createRuntimePlan,
} from './src/shared-runtime.js'

// Internal sentinels keep escape parity and raw-angle masking stable across text_join merges.
// Use noncharacter code points to minimize collisions with user text and toolchain control-char handling.
const ESCAPED_STAR = '\uFDD0' + STAR_CHAR
const ESCAPED_PERCENT = '\uFDD2' + PERCENT_MARKER
const RAW_HTML_LT_SENTINEL = '\uFDD4'
const RAW_HTML_GT_SENTINEL = '\uFDD5'
const COMMENT_LINE_SOFTBREAKS = Symbol('commentLineSoftbreaks')
const PARAGRAPH_WRAPPER_ADJUST_NEEDED = Symbol('paragraphWrapperAdjustNeeded')
const BREAK_SPACING_REGEXP = /^[^\S\r\n]+$/
const STAR_COMMENT_OPEN_TAG = '<span class="' + DEFAULT_STAR_CLASS + '">'
const MASKED_RUBY_OPEN_TOKEN = (RAW_HTML_LT_SENTINEL + 'ruby' + RAW_HTML_GT_SENTINEL).toLowerCase()
const MASKED_RUBY_CLOSE_TOKEN = (RAW_HTML_LT_SENTINEL + '/ruby' + RAW_HTML_GT_SENTINEL).toLowerCase()
const MASKED_RUBY_OPEN_TOKEN_LEN = MASKED_RUBY_OPEN_TOKEN.length
const MASKED_RUBY_CLOSE_TOKEN_LEN = MASKED_RUBY_CLOSE_TOKEN.length
const INLINE_HTML_TAG_REGEXP = /^<\s*(\/)?\s*([A-Za-z][\w:-]*)/i
const INLINE_HTML_SELF_CLOSE_REGEXP = /\/>\s*$/
const INLINE_HTML_VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr',
])
const INLINE_HTML_RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title'])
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
  } catch {
    return null
  }
})()

const fallbackEscapeHtml = (value) => {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

const getLiteralInlineRuleContext = (md) => {
  const rules = md && md.inline && md.inline.ruler && md.inline.ruler.__rules__
  const context = {
    htmlRule: null,
    entityRule: null,
  }
  if (!rules) return context
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]
    if (!rule || rule.enabled === false || typeof rule.fn !== 'function') continue
    if (rule.name === 'html_inline') {
      context.htmlRule = rule.fn
    } else if (rule.name === 'entity') {
      context.entityRule = rule.fn
    }
    if (context.htmlRule && context.entityRule) break
  }
  return context
}

const createLiteralSegmentProcessor = (md) => {
  const escapeHtml = md && md.utils && typeof md.utils.escapeHtml === 'function'
    ? md.utils.escapeHtml
    : fallbackEscapeHtml
  let cachedRulerState = null
  let cachedRuleContext = null

  // Marker contents keep Markdown delimiters literal, but valid inline HTML
  // and character references follow the active markdown-it preset. Calling
  // only these two stock rules avoids reparsing emphasis, links, or code.
  // A null result means preserved source HTML would cross the generated
  // wrapper boundary, so the owning preparse rule must fail closed.
  return (value, parserState, render = true) => {
    const src = String(value)
    if (!src) return ''
    const rulerState = md && md.inline && md.inline.ruler
      ? md.inline.ruler.__cache__
      : null
    if (!cachedRuleContext || cachedRulerState !== rulerState) {
      cachedRulerState = rulerState
      cachedRuleContext = getLiteralInlineRuleContext(md)
    }
    const { htmlRule, entityRule } = cachedRuleContext
    const activeHtmlRule = md && md.options && md.options.html ? htmlRule : null
    const activeEntityRule = render ? entityRule : null
    const StateInline = md && md.inline && md.inline.State
    if (typeof StateInline !== 'function') {
      // Rendering can safely escape everything without the private State
      // constructor. Delete mode has no equivalent fallback when source HTML
      // may survive in the host parser, so preserve the marker pair instead.
      if (!render && activeHtmlRule && src.indexOf('<') !== -1) return null
      return render ? escapeHtml(src) : ''
    }
    if (!htmlRule && (!render || !entityRule)) {
      return render ? escapeHtml(src) : ''
    }
    const hasHtmlCandidate = !!activeHtmlRule && src.indexOf('<') !== -1
    const hasEntityCandidate = !!activeEntityRule && src.indexOf('&') !== -1
    if (!hasHtmlCandidate && !hasEntityCandidate) {
      if (!render) return ''
      if (
        src.indexOf('&') === -1
        && src.indexOf('<') === -1
        && src.indexOf('>') === -1
        && src.indexOf('"') === -1
      ) {
        return src
      }
      return escapeHtml(src)
    }
    const tokens = []
    const state = new StateInline(src, md, (parserState && parserState.env) || {}, tokens)
    if (parserState && typeof parserState.linkLevel === 'number') {
      state.linkLevel = parserState.linkLevel
    }
    let htmlTagStack = null
    let rawTextTag = ''
    let out = ''
    let cursor = 0
    while (cursor < src.length) {
      const code = src.charCodeAt(cursor)
      const rule = code === 60 ? activeHtmlRule : (code === 38 ? activeEntityRule : null)
      if (rule) {
        state.pos = cursor
        const tokenStart = tokens.length
        if (rule(state, false) && state.pos > cursor) {
          if (tokens.length === tokenStart) {
            if (render) out += escapeHtml(src.slice(cursor, state.pos))
          } else {
            for (let i = tokenStart; i < tokens.length; i++) {
              const token = tokens[i]
              if (token.type === 'html_inline') {
                const info = getInlineHtmlTagInfo(token.content)
                if (info) {
                  if (!htmlTagStack) htmlTagStack = []
                  rawTextTag = updateInlineHtmlBalance(htmlTagStack, rawTextTag, info)
                  if (rawTextTag === null) return null
                }
                if (render) out += token.content
              } else if (render) {
                out += escapeHtml(token.content)
              }
            }
          }
          cursor = state.pos
          continue
        }
        tokens.length = tokenStart
      }

      let end = cursor + 1
      while (end < src.length) {
        const next = src.charCodeAt(end)
        if ((next === 60 && activeHtmlRule) || (next === 38 && activeEntityRule)) break
        end++
      }
      if (render) out += escapeHtml(src.slice(cursor, end))
      cursor = end
    }
    if (htmlTagStack && htmlTagStack.length) return null
    if (render && parserState && typeof parserState.linkLevel === 'number') {
      parserState.linkLevel = state.linkLevel
    }
    return out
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
  const openStack = []
  let replacements = null
  let pos = value.indexOf(RAW_HTML_LT_SENTINEL)
  while (pos !== -1) {
    if (matchesTokenAt(pos, MASKED_RUBY_OPEN_TOKEN, MASKED_RUBY_OPEN_TOKEN_LEN)) {
      openStack.push(pos)
      pos = value.indexOf(RAW_HTML_LT_SENTINEL, pos + MASKED_RUBY_OPEN_TOKEN_LEN)
      continue
    }
    if (
      openStack.length
      && matchesTokenAt(pos, MASKED_RUBY_CLOSE_TOKEN, MASKED_RUBY_CLOSE_TOKEN_LEN)
    ) {
      const openPos = openStack.pop()
      if (!replacements) replacements = new Map()
      replacements.set(openPos, '<ruby>')
      replacements.set(pos, '</ruby>')
      pos = value.indexOf(RAW_HTML_LT_SENTINEL, pos + MASKED_RUBY_CLOSE_TOKEN_LEN)
      continue
    }
    pos = value.indexOf(RAW_HTML_LT_SENTINEL, pos + 1)
  }
  if (!replacements) return value

  let out = ''
  let cursor = 0
  pos = value.indexOf(RAW_HTML_LT_SENTINEL)
  while (pos !== -1) {
    const replacement = replacements.get(pos)
    if (!replacement) {
      pos = value.indexOf(RAW_HTML_LT_SENTINEL, pos + 1)
      continue
    }
    out += value.slice(cursor, pos) + replacement
    cursor = pos + (replacement === '<ruby>'
      ? MASKED_RUBY_OPEN_TOKEN_LEN
      : MASKED_RUBY_CLOSE_TOKEN_LEN)
    pos = value.indexOf(RAW_HTML_LT_SENTINEL, cursor)
  }
  return out + value.slice(cursor)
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
  const meta = tokens[idx] && tokens[idx].meta
  if (!meta || meta.__pairedRubyHtmlDepth !== 1) return false
  const openInfo = getRawInlineHtmlTagInfo(tokens[idx - 1])
  const closeInfo = getRawInlineHtmlTagInfo(tokens[idx + 1])
  return !!(
    openInfo
    && openInfo.tagName === 'ruby'
    && !openInfo.isClosing
    && !openInfo.isSelfClosing
    && closeInfo
    && closeInfo.tagName === 'ruby'
    && closeInfo.isClosing
  )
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

const updateInlineHtmlBalance = (tagStack, rawTextTag, info) => {
  if (rawTextTag) {
    if (!info.isClosing || info.tagName !== rawTextTag) return rawTextTag
    if (!tagStack.length || tagStack.pop() !== info.tagName) return null
    return ''
  }
  if (info.isVoid || info.isSelfClosing) return ''
  if (info.isClosing) {
    return tagStack.length && tagStack.pop() === info.tagName ? '' : null
  }
  tagStack.push(info.tagName)
  return INLINE_HTML_RAW_TEXT_TAGS.has(info.tagName) ? info.tagName : ''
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

const safeCoreRule = (md, id, handler) => {
  if (!md || !md.core || !md.core.ruler) return
  // The order guard keeps both transforms at the tail on later mutations.
  md.core.ruler.push(id, handler)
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

const getRawInlineHtmlTagInfo = (token) => {
  if (
    !token
    || token.type !== 'html_inline'
    || (token.meta && token.meta.__rendererInlineGenerated)
  ) {
    return null
  }
  return getInlineHtmlTagInfo(token.content || '')
}

const updateRawHtmlTag = (rawTag, token, knownInfo) => {
  const info = knownInfo === undefined ? getRawInlineHtmlTagInfo(token) : knownInfo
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

// Inspect the live children once. Raw-text elements matter even when ruby
// is off. Only a matched ruby pair owns the text between its two tags.
const ensureInlineHtmlContext = (tokens, trackRuby) => {
  let rawTag = ''
  let rubyOpenStack = null
  let depthDelta = null
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) continue
    if (token.type === 'html_inline') {
      const info = getRawInlineHtmlTagInfo(token)
      const insideRawHtml = !!rawTag
      rawTag = updateRawHtmlTag(rawTag, token, info)
      if (!trackRuby || insideRawHtml || !info || info.tagName !== 'ruby') continue
      if (info.isClosing) {
        if (!rubyOpenStack || !rubyOpenStack.length) continue
        if (!depthDelta) depthDelta = new Int32Array(tokens.length)
        depthDelta[rubyOpenStack.pop() + 1]++
        depthDelta[i]--
      } else if (!info.isSelfClosing) {
        if (!rubyOpenStack) rubyOpenStack = []
        rubyOpenStack.push(i)
      }
    } else if (rawTag && token.type === 'text') {
      token.meta = token.meta || {}
      token.meta.__insideRawHtmlInline = true
    }
  }
  if (!depthDelta) return
  let rubyDepth = 0
  for (let i = 0; i < tokens.length; i++) {
    rubyDepth += depthDelta[i]
    const token = tokens[i]
    if (!rubyDepth || !token || token.type !== 'text') continue
    token.meta = token.meta || {}
    token.meta.__pairedRubyHtmlDepth = rubyDepth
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

const suppressInlineTokenOutput = (token) => {
  if (!token) return
  token.hidden = true
  token.content = ''
  token.tag = ''
  token.nesting = 0
  token.type = 'text'
}

const suppressInlineChildren = (tokens) => {
  for (let i = 0; i < tokens.length; i++) suppressInlineTokenOutput(tokens[i])
}

const normalizeEscapeSentinels = (text, token, starEnabled, percentEnabled) => {
  if (!text || (token.meta && token.meta.__sentinelNormalized)) return text
  let star = starEnabled ? text.indexOf(ESCAPED_STAR) : -1
  let percent = percentEnabled ? text.indexOf(ESCAPED_PERCENT) : -1
  if (star === -1 && percent === -1) return text

  const meta = token.meta || (token.meta = {})
  meta.__sentinelNormalized = true
  let rebuilt = ''
  let cursor = 0
  while (star !== -1 || percent !== -1) {
    // Skip only the sentinel so the literal marker stays at its recorded
    // output position. Copy the intervening text in one slice.
    const isStar = percent === -1 || (star !== -1 && star < percent)
    const pos = isStar ? star : percent
    rebuilt += text.slice(cursor, pos)
    cursor = pos + 1
    if (isStar) {
      if (!meta.__forceEscapedStars) meta.__forceEscapedStars = []
      meta.__forceEscapedStars.push(rebuilt.length)
      star = text.indexOf(ESCAPED_STAR, cursor)
    } else {
      if (!meta.__forceEscapedPercents) meta.__forceEscapedPercents = []
      meta.__forceEscapedPercents.push(rebuilt.length)
      percent = text.indexOf(ESCAPED_PERCENT, cursor)
    }
  }
  return rebuilt + text.slice(cursor)
}

const collapseMarkerEscapes = (value, marker) => {
  if (value.indexOf('\\') === -1) return value
  // These runs are disjoint and visited once. No per-character lookup
  // table is needed for this already delimited segment.
  let rebuilt = ''
  let cursor = 0
  for (let pos = value.indexOf(marker); pos !== -1; pos = value.indexOf(marker, pos + marker.length)) {
    const count = countBackslashesBefore(value, pos)
    if (!count) continue
    rebuilt += value.slice(cursor, pos - count) + '\\'.repeat(count >> 1)
    cursor = pos
  }
  return cursor ? rebuilt + value.slice(cursor) : value
}

const createEscapeMetaInlineRule = (starEnabled, percentEnabled) => {
  return (state, silent) => {
    if (!state) return false
    const start = state.pos
    const src = state.src
    const max = state.posMax
    if (start >= max || src.charCodeAt(start) !== 92) return false

    // markdown-it consumes unrelated backslashes in pairs. Remember the
    // rejected run so later calls don't scan its entire suffix each time.
    const skipped = state.__rendererInlineSkippedSlashes
    if (skipped && skipped.max === max && start >= skipped.start && start < skipped.end) return false
    let pos = start
    while (pos < max && src.charCodeAt(pos) === 92) pos++
    const run = pos - start
    const next = pos < max ? src.charCodeAt(pos) : -1
    const isStar = starEnabled && next === STAR_CHAR_CODE
    const isPercentPair = percentEnabled
      && next === PERCENT_CHAR_CODE
      && pos + 1 < max
      && src.charCodeAt(pos + 1) === PERCENT_CHAR_CODE
    if (
      (!isStar && !isPercentPair)
      || (state.md && state.md.options && state.md.options.html && isInlinePreparseInsideRawHtml(state))
    ) {
      if (run > 2) state.__rendererInlineSkippedSlashes = { start, end: pos, max }
      return false
    }

    const escaped = (run & 1) === 1
    const keep = run >> 1
    const keepStr = keep > 0 ? '\\'.repeat(keep) : ''

    if (!escaped) {
      if (!silent) {
        const token = state.push('text', '', 0)
        token.content = keepStr
      }
      state.pos = pos
      return true
    }

    if (!silent) {
      const token = state.push('text', '', 0)
      token.content = keepStr + (isStar ? ESCAPED_STAR : ESCAPED_PERCENT)
    }

    state.pos = isStar ? pos + 1 : pos + 2
    return true
  }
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
  const processLiteralSegment = preparseProfile.processLiteralSegment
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
    let figureReferenceMatch = null
    let commentClosePos = -1
    let markerType = 0
    let candidateStart = start
    for (; candidateStart < max; candidateStart++) {
      const code = src.charCodeAt(candidateStart)
      const stop = isInlineTextStopCharCode(code)
      if (stop && candidateStart !== start) return false

      // Percent is a markdown-it text terminator, so only a candidate
      // at the current parser position can begin a percent pair.
      const star = starInlineMode && code === STAR_CHAR_CODE
      const percent = percentInlineMode && code === PERCENT_CHAR_CODE
        && candidateStart + 1 < max && src.charCodeAt(candidateStart + 1) === PERCENT_CHAR_CODE
      const figure = figureReferenceMode && (code === 40 || code === 0xFF08)
      if ((star || percent || figure) && (!getEscapesBefore || !(getEscapesBefore(candidateStart) & 1))) {
        if (figure) {
          figureReferenceMatch = parseFigureReferenceAt(src, candidateStart, max)
          if (figureReferenceMatch) {
            markerType = 3
            break
          }
        } else {
          const marker = star ? STAR_CHAR : PERCENT_MARKER
          commentClosePos = findInlineCommentClose(
            src, marker, candidateStart + marker.length, max, getEscapesBefore,
          )
          if (commentClosePos !== -1) {
            markerType = star ? 1 : 2
            break
          }
        }
      }
      // A silent skip can only accept a match at state.pos.
      if (silent || stop || (!starInlineMode && !figureReferenceMode)) return false
    }
    if (!markerType) return false

    if (markerType === 3) {
      const match = figureReferenceMatch
      if (silent) {
        state.pos = match.end
        return true
      }

      if (candidateStart > start) {
        const prefix = state.push('text', '', 0)
        prefix.content = src.slice(start, candidateStart)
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
    const end = markerType === 1 ? closePos + 1 : closePos + 2
    const rawSegment = src.slice(candidateStart, end)
    const deleteMode = markerType === 1 ? starDeleteMode : percentDeleteMode
    const renderSegment = !deleteMode && !silent
    const segmentSource = renderSegment
      ? collapseMarkerEscapes(
          rawSegment,
          markerType === 1 ? STAR_CHAR : PERCENT_MARKER,
        )
      : rawSegment
    const segment = processLiteralSegment(segmentSource, state, renderSegment)
    if (segment === null) return false
    if (silent) {
      state.pos = end
      return true
    }

    if (candidateStart > start) {
      const prefix = state.push('text', '', 0)
      prefix.content = src.slice(start, candidateStart)
    }
    if (!deleteMode) {
      const token = state.push('html_inline', '', 0)
      token.meta = token.meta || {}
      token.meta.__rendererInlineGenerated = true
      if (markerType === 1) {
        token.content = STAR_COMMENT_OPEN_TAG + segment + '</span>'
      } else {
        token.content = '<span class="' + percentClass + '">' + segment + '</span>'
      }
    }

    state.pos = end
    return true
  }
}

const findFirstVisibleTokenIndex = (tokens, start = 0, end = tokens.length) => {
  for (let i = start; i < end; i++) {
    const token = tokens[i]
    if (!token || token.hidden) continue
    if (token.type === 'text' && token.content === '') continue
    return i
  }
  return -1
}

// At the beginning of a paragraph or after indentation, there cannot be
// a preceding backslash run. Escapes are still marked by the inline rule.
const leadingCommentMarker = (token, star, percent, trimIndent) => {
  if (!token || token.type !== 'text' || !token.content) return ''
  const { content, meta } = token
  if (meta && meta.__insideRawHtmlInline) return ''
  const pos = trimIndent ? trimLineStartIndex(content) : 0
  if (star && content.charCodeAt(pos) === STAR_CHAR_CODE) {
    if (meta && meta.__forceEscapedStars && meta.__forceEscapedStars.includes(pos)) return ''
    return STAR_CHAR
  }
  if (percent && content.startsWith(PERCENT_MARKER, pos)) {
    if (meta && meta.__forceEscapedPercents && meta.__forceEscapedPercents.includes(pos)) return ''
    return PERCENT_MARKER
  }
  return ''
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

const isIgnoredCommentLineToken = (token) => {
  if (!token || !token.block || !token.map) return false
  if (token.type === 'code_block' || token.type === 'fence') return true
  if (token.tag && (token.tag === 'code' || token.tag === 'math')) return true
  if (token.type && token.type.indexOf('math') !== -1) return true
  return false
}

const isLineBreakToken = (token, softbreaks) => {
  if (!token) return false
  const type = token.type
  if (type === 'softbreak' || type === 'hardbreak') return true
  // Only a parsed softbreak can act as a boundary after conversion to text.
  if (type !== 'text' || !softbreaks || !softbreaks.has(token)) return false
  return token.content === '' || BREAK_SPACING_REGEXP.test(token.content)
}

const countStringLineBreaks = (value) => {
  if (typeof value !== 'string') return 0
  let count = 0
  let pos = value.indexOf('\n')
  while (pos !== -1) {
    count++
    pos = value.indexOf('\n', pos + 1)
  }
  return count
}

const hasReliableInlineLineBoundaries = (sourceBreakCount, tokens, softbreaks) => {
  if (!sourceBreakCount) return true
  let tokenBreakCount = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (isLineBreakToken(token, softbreaks)) {
      tokenBreakCount++
    } else if (token) {
      tokenBreakCount += countStringLineBreaks(token.content)
    }
    if (tokenBreakCount > sourceBreakCount) return false
  }
  return tokenBreakCount === sourceBreakCount
}

const findLastVisibleTokenIndex = (tokens, start, end) => {
  for (let i = end - 1; i >= start; i--) {
    const token = tokens[i]
    if (!token || token.hidden) continue
    if (token.type === 'text' && token.content === '') continue
    return i
  }
  return -1
}

const isInlineStructureToken = (token) => {
  if (!token || token.hidden) return false
  if (token.nesting) return true
  const info = getRawInlineHtmlTagInfo(token)
  return !!(info && !info.isVoid && !info.isSelfClosing)
}

const isBalancedInlineWrapperRange = (tokens, start, end) => {
  let tokenDepth = 0
  let rawTagStack = null
  let rawTextTag = ''
  for (let i = start; i < end; i++) {
    const token = tokens[i]
    if (!token || token.hidden) continue
    if (token.nesting) {
      tokenDepth += token.nesting
      if (tokenDepth < 0) return false
      continue
    }
    const info = getRawInlineHtmlTagInfo(token)
    if (!info) continue
    if (!rawTagStack) rawTagStack = []
    rawTextTag = updateInlineHtmlBalance(rawTagStack, rawTextTag, info)
    if (rawTextTag === null) return false
  }
  return tokenDepth === 0 && (!rawTagStack || rawTagStack.length === 0)
}

const markInlineLeafWrappers = (tokens, start, end, metaKey) => {
  for (let i = start; i < end; i++) {
    const token = tokens[i]
    if (
      !token
      || token.hidden
      || isLineBreakToken(token)
      || isInlineStructureToken(token)
      || (token.meta && token.meta.__insideRawHtmlInline)
      || (token.type === 'text' && token.content === '')
    ) {
      continue
    }
    token.meta = token.meta || {}
    token.meta[metaKey] = true
  }
}

const deleteCommentLine = (tokens, start, end, breakIdx, preserveStructure) => {
  tokens.__commentLineDeleteApplied = true
  for (let i = start; i < end; i++) {
    if (!preserveStructure || !isInlineStructureToken(tokens[i])) {
      suppressInlineTokenOutput(tokens[i])
    }
  }
  const beforeIdx = start - 1
  // A noninitial range always starts after its logical break. A preceding
  // deletion may already have consumed it, in which case use the next break.
  if (beforeIdx >= 0 && !tokens[beforeIdx].hidden) {
    suppressInlineTokenOutput(tokens[beforeIdx])
  } else if (breakIdx !== -1 && tokens[breakIdx]) {
    suppressInlineTokenOutput(tokens[breakIdx])
  }
}

const applyCommentLineAction = (
  tokens,
  start,
  end,
  breakIdx,
  firstTokenIdx,
  deleteMode,
  startMetaKey,
  endMetaKey,
  leafMetaKey,
) => {
  const endTokenIdx = findLastVisibleTokenIndex(tokens, start, end)
  if (endTokenIdx === -1) return
  const wrapperBalanced = isBalancedInlineWrapperRange(tokens, firstTokenIdx, endTokenIdx + 1)

  if (deleteMode) {
    deleteCommentLine(tokens, start, end, breakIdx, !wrapperBalanced)
    return
  }
  if (!wrapperBalanced) {
    markInlineLeafWrappers(tokens, firstTokenIdx, endTokenIdx + 1, leafMetaKey)
    return
  }

  const firstToken = tokens[firstTokenIdx]
  firstToken.meta = firstToken.meta || {}
  firstToken.meta[startMetaKey] = true
  const endToken = tokens[endTokenIdx]
  endToken.meta = endToken.meta || {}
  endToken.meta[endMetaKey] = true
}

const annotateCommentLine = (
  tokens, start, end, markStar, starDeleteMode, markPercent, percentDeleteMode,
) => {
  const first = findFirstVisibleTokenIndex(tokens, start, end)
  const marker = leadingCommentMarker(tokens[first], markStar, markPercent, true)
  const breakIdx = end < tokens.length ? end : -1
  if (marker === STAR_CHAR) {
    applyCommentLineAction(
      tokens, start, end, breakIdx, first, starDeleteMode,
      '__starLineGlobalStart', '__starLineGlobalEnd', '__starLineGlobalLeaf',
    )
    return !starDeleteMode
  }
  if (marker === PERCENT_MARKER) {
    applyCommentLineAction(
      tokens, start, end, breakIdx, first, percentDeleteMode,
      '__percentLineGlobalStart', '__percentLineGlobalEnd', '__percentLineGlobalLeaf',
    )
    return !percentDeleteMode
  }
  return false
}

const markCommentLinesGlobal = (
  block, markStar, starDeleteMode, markPercent, percentDeleteMode,
  hasSourceLineBreaks, softbreaks, ignoredLines,
) => {
  const tokens = block.children
  let absoluteLine = ignoredLines && block.map ? block.map[0] : null
  const trackLines = typeof absoluteLine === 'number'

  let needsWrappers = false
  let lineStart = 0
  while (lineStart < tokens.length) {
    let lineEnd = lineStart
    let opaqueLineBreakCount = 0
    while (lineEnd < tokens.length && !isLineBreakToken(tokens[lineEnd], softbreaks)) {
      const content = tokens[lineEnd] && tokens[lineEnd].content
      if (hasSourceLineBreaks) {
        opaqueLineBreakCount += countStringLineBreaks(content)
      }
      lineEnd++
    }
    // cjk_breaks may insert punctuation spacing separately between the
    // emptied break and its original successor. Keep that space outside
    // both wrappers and consume it together with the break on deletion.
    const boundary = tokens[lineEnd]
    if (
      softbreaks && boundary && boundary.type === 'text' && boundary.content === ''
      && lineEnd + 2 < tokens.length && softbreaks.get(boundary) === tokens[lineEnd + 2]
    ) {
      const space = tokens[lineEnd + 1]
      if (space && space.type === 'text' && BREAK_SPACING_REGEXP.test(space.content)) lineEnd++
    }
    // Raw inline tags/comments may carry source newlines inside one token.
    // Their individual editor lines cannot be wrapped or deleted safely.
    const shouldSkip = trackLines && ignoredLines.has(absoluteLine)
    if (!shouldSkip && opaqueLineBreakCount === 0) {
      const decorated = annotateCommentLine(
        tokens, lineStart, lineEnd, markStar, starDeleteMode, markPercent, percentDeleteMode,
      )
      if (decorated) needsWrappers = true
    }
    lineStart = lineEnd < tokens.length ? lineEnd + 1 : tokens.length
    if (absoluteLine !== null) {
      absoluteLine += opaqueLineBreakCount + 1
    }
  }
  return needsWrappers
}

const ensureCommentLineCores = (md, markStar, markPercent) => {
  if (!md || !md.core || !md.core.ruler) return
  const prepareCommentLines = (state) => {
    // Both rule names share this pass. Null means it ran without finding
    // any softbreaks to track, while undefined means it has yet to run.
    if (state[COMMENT_LINE_SOFTBREAKS] !== undefined) return
    if (!state.tokens || !state.tokens.length || !state.src) {
      state[COMMENT_LINE_SOFTBREAKS] = null
      return
    }
    const scanStar = markStar && state.src.indexOf(STAR_CHAR) !== -1
    const scanPercent = markPercent && state.src.indexOf(PERCENT_MARKER) !== -1
    if ((!scanStar && !scanPercent) || state.src.indexOf('\n') === -1) {
      state[COMMENT_LINE_SOFTBREAKS] = null
      return
    }

    let softbreaks = null
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i]
      if (token.type !== 'inline' || !token.children || !token.children.length) continue
      const content = token.content
      if (typeof content !== 'string' || content.indexOf('\n') === -1) continue
      const children = token.children
      let candidate = (scanStar && content.indexOf(STAR_CHAR) !== -1)
        || (scanPercent && content.indexOf(PERCENT_MARKER) !== -1)
      if (!candidate) {
        for (let j = 0; j < children.length; j++) {
          const child = children[j]
          if (!child || child.type !== 'text' || typeof child.content !== 'string') continue
          if ((scanStar && child.content.indexOf(STAR_CHAR) !== -1)
            || (scanPercent && child.content.indexOf(PERCENT_MARKER) !== -1)) {
            candidate = true
            break
          }
        }
      }
      if (!candidate) continue
      // Token identities survive index shifts from linkification and joins.
      for (let j = 0; j < children.length; j++) {
        const child = children[j]
        if (!child || child.type !== 'softbreak') continue
        if (!softbreaks) softbreaks = new WeakMap()
        softbreaks.set(child, children[j + 1])
      }
    }
    state[COMMENT_LINE_SOFTBREAKS] = softbreaks
  }

  // Capture line boundaries before cjk_breaks in either installation order.
  // The guarded tail still validates and converts the live children.
  const ruler = md.core.ruler
  if (markStar) ruler.after('inline', 'star_comment_line_marker', prepareCommentLines)
  if (markPercent) ruler.after('inline', 'percent_comment_line_marker', prepareCommentLines)
}

const shouldHideParagraphWrapper = (children) => {
  let hasStructure = false
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (!child || child.hidden) continue
    if (child.type === 'text' && child.content === '') continue
    if (!isInlineStructureToken(child)) return false
    hasStructure = true
  }
  // If raw HTML opens here and closes outside this paragraph, suppressing its
  // remaining structural token would orphan the external close side. Keep the
  // empty paragraph structure in that malformed/cross-paragraph case.
  return !hasStructure || isBalancedInlineWrapperRange(children, 0, children.length)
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

const createGeneratedInlineHtmlToken = (state, content, sourceToken) => {
  const token = new state.Token('html_inline', '', 0)
  token.content = content
  token.level = sourceToken && typeof sourceToken.level === 'number' ? sourceToken.level : 0
  token.map = sourceToken && sourceToken.map ? sourceToken.map : null
  token.meta = { __rendererInlineGenerated: true }
  return token
}

const insertCommentWrapperTokens = (state, tokens, paragraphMarker, percentOpenTag) => {
  let paragraphStart = -1
  let paragraphEnd = -1
  if (paragraphMarker) {
    paragraphStart = findFirstVisibleTokenIndex(tokens)
    paragraphEnd = findLastVisibleTokenIndex(tokens, 0, tokens.length)
    if (paragraphStart !== -1 && !isBalancedInlineWrapperRange(tokens, paragraphStart, paragraphEnd + 1)) {
      const leaf = paragraphMarker === STAR_CHAR ? '__starParagraphLeaf' : '__percentParagraphLeaf'
      markInlineLeafWrappers(tokens, paragraphStart, paragraphEnd + 1, leaf)
      paragraphStart = -1
      paragraphEnd = -1
    }
  }

  let rebuilt = null
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const meta = token && token.meta
    let opening = ''
    let closing = ''

    if (i === paragraphStart) opening = paragraphMarker === STAR_CHAR ? STAR_COMMENT_OPEN_TAG : percentOpenTag
    if (meta) {
      if (meta.__starParagraphLeaf) opening += STAR_COMMENT_OPEN_TAG
      if (meta.__percentParagraphLeaf) opening += percentOpenTag
      if (meta.__starLineGlobalStart || meta.__starLineGlobalLeaf) opening += STAR_COMMENT_OPEN_TAG
      if (meta.__percentLineGlobalStart || meta.__percentLineGlobalLeaf) opening += percentOpenTag
      if (meta.__starLineGlobalEnd || meta.__percentLineGlobalEnd
        || meta.__starLineGlobalLeaf || meta.__percentLineGlobalLeaf) closing += '</span>'
      if (meta.__starParagraphLeaf || meta.__percentParagraphLeaf) closing += '</span>'
    }
    if (i === paragraphEnd) closing += '</span>'

    if (opening && !rebuilt) rebuilt = tokens.slice(0, i)
    if (rebuilt) {
      if (opening) rebuilt.push(createGeneratedInlineHtmlToken(state, opening, token))
      rebuilt.push(token)
    }
    if (closing) {
      if (!rebuilt) rebuilt = tokens.slice(0, i + 1)
      rebuilt.push(createGeneratedInlineHtmlToken(state, closing, token))
    }
  }

  if (!rebuilt) return
  for (let i = 0; i < rebuilt.length; i++) tokens[i] = rebuilt[i]
  tokens.length = rebuilt.length
}

const ensureParagraphWrapperCore = (md) => {
  safeCoreRule(md, 'paragraph_wrapper_adjust', (state) => {
    const tokens = state.tokens
    if (!tokens || !tokens.length) return
    if (!state[PARAGRAPH_WRAPPER_ADJUST_NEEDED]) return

    let writeIdx = 0
    let compacting = false
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token && token.type === 'paragraph_open') {
        const inlineToken = tokens[i + 1]
        if (inlineToken && inlineToken.type === 'inline' && inlineToken.children) {
          const children = inlineToken.children
          if (children.__starCommentParagraphDelete || children.__percentCommentParagraphDelete) {
            const closeIdx = findParagraphCloseIndex(tokens, i)
            if (closeIdx !== -1) {
              // Compact in place to preserve state.tokens and avoid repeated splices.
              i = closeIdx
              compacting = true
              continue
            }
            // A malformed third-party stream cannot be compacted safely.
            suppressInlineChildren(children)
          } else if (children.__hideCommentParagraph) {
            // Keep block nesting intact for line deletion. A hidden close also
            // affects markdown-it's newline before the following block.
            suppressInlineChildren(children)
            token.hidden = true
            const closeIdx = findParagraphCloseIndex(tokens, i)
            if (closeIdx !== -1) tokens[closeIdx].hidden = true
          } else if (children.__commentParagraphClass) {
            addTokenClass(token, children.__commentParagraphClass)
          }
        }
      }

      if (compacting) tokens[writeIdx] = token
      writeIdx++
    }
    if (compacting) tokens.length = writeIdx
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

const createRubyMarkup = (base, reading, includeWrapper) => {
  const rubyCont = base + '<rp>《</rp><rt>' + reading + '</rt><rp>》</rp>'
  return includeWrapper ? '<ruby>' + rubyCont + '</ruby>' : rubyCont
}

const convertRubyKnown = (text, hasRubyWrapper) => {
  if (hasRubyWrapper) {
    const fields = matchExplicitRuby(text)
    return fields ? createRubyMarkup(fields[1], fields[2], false) : text
  }
  let out = ''
  let cursor = 0
  scanRuby(text, (start, end, base, reading) => {
    out += text.slice(cursor, start) + createRubyMarkup(base, reading, true)
    cursor = end
  })
  return cursor ? out + text.slice(cursor) : text
}

// Fallback for markers present in live text after the inline preparse.
// The percent marker can overlap an escaped pair, so advance only one
// character when an escaped candidate is skipped.
const convertInlineCommentSegment = (text, marker, openTag, forcedEscaped) => {
  let pos = text.indexOf(marker)
  if (pos === -1) return text
  const width = marker.length
  const lookup = createBackslashLookup(text)
  const forcedCount = forcedEscaped ? forcedEscaped.length : 0
  let forcedIndex = 0
  let open = -1
  let cursor = 0
  let rebuilt = ''
  while (pos !== -1) {
    while (forcedIndex < forcedCount && forcedEscaped[forcedIndex] < pos) forcedIndex++
    if (
      (forcedIndex < forcedCount && forcedEscaped[forcedIndex] === pos)
      || (lookup && (lookup(pos) & 1))
    ) {
      pos = text.indexOf(marker, pos + 1)
      continue
    }
    if (open === -1) {
      open = pos
    } else {
      const escapes = lookup ? lookup(open) : 0
      rebuilt += text.slice(cursor, open - escapes)
      if (escapes) rebuilt += '\\'.repeat(escapes >> 1)
      cursor = pos + width
      if (openTag) rebuilt += openTag + text.slice(open, cursor) + '</span>'
      open = -1
    }
    pos = text.indexOf(marker, pos + width)
  }
  const result = cursor ? rebuilt + text.slice(cursor) : text
  return lookup && !forcedCount ? collapseMarkerEscapes(result, marker) : result
}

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
      || (previous && previous.type === 'text' && typeof previous.content === 'string' && previous.content.endsWith('*'))
      || (next && next.type === 'text' && typeof next.content === 'string' && next.content.startsWith('*'))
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

const prepareCommentParagraph = (state, index, children, runtime) => {
  const first = findFirstVisibleTokenIndex(children)
  const marker = leadingCommentMarker(
    children[first], runtime.starParagraphEnabled, runtime.percentParagraphEnabled, false,
  )
  if (!marker) return ''
  const star = marker === STAR_CHAR
  const remove = star ? runtime.starDeleteEnabled : runtime.percentDeleteEnabled
  const className = star ? runtime.starParagraphClass : runtime.percentParagraphClass
  if (!remove && !className) return marker

  // Only an actual paragraph can be removed or given a class. Headings
  // and renderInline still need escape, ruby and figure processing.
  const open = state.tokens[index - 1]
  if (!open || open.type !== 'paragraph_open') return ''
  if (remove) {
    if (!isBalancedInlineWrapperRange(children, 0, children.length)) return ''
    if (star) children.__starCommentParagraphDelete = true
    else children.__percentCommentParagraphDelete = true
  } else {
    children.__commentParagraphClass = className
  }
  state[PARAGRAPH_WRAPPER_ADJUST_NEEDED] = true
  return ''
}

const compileInlineTokenRunner = (runtime, htmlEnabled, percentClass) => {
  const {
    rubyEnabled,
    starEnabled, starInlineEnabled, starLineEnabled, starParagraphEnabled, starDeleteEnabled,
    percentEnabled, percentInlineEnabled, percentLineEnabled, percentParagraphEnabled, percentDeleteEnabled,
    figureReferenceManualEnabled, figureReferenceTag,
    figureReferenceManualTagFromMarker, figureReferenceClass,
  } = runtime
  const starOpenTag = starDeleteEnabled ? '' : STAR_COMMENT_OPEN_TAG
  const percentOpenTag = percentDeleteEnabled ? '' : '<span class="' + percentClass + '">'
  const figureReferenceManualStrongTag = figureReferenceManualTagFromMarker ? 'b' : figureReferenceTag
  const figureReferenceManualEmphasisTag = figureReferenceManualTagFromMarker ? 'i' : figureReferenceTag
  const paragraphMode = starParagraphEnabled || percentParagraphEnabled

  return (state) => {
    const tokens = state.tokens
    if (!tokens || !tokens.length) return
    const softbreaks = state[COMMENT_LINE_SOFTBREAKS]
    let ignoredLines

    for (let i = 0; i < tokens.length; i++) {
      const blockToken = tokens[i]
      if (!blockToken || blockToken.type !== 'inline' || !blockToken.children || !blockToken.children.length) {
        continue
      }
      const children = blockToken.children
      const blockContent = blockToken.content || ''
      let blockHasStar = starEnabled && blockContent.indexOf(STAR_CHAR) !== -1
      let blockHasPercent = percentEnabled && blockContent.indexOf(PERCENT_MARKER) !== -1
      let blockHasRuby = rubyEnabled && blockContent.indexOf(RUBY_MARK_CHAR) !== -1
      let blockHasManualFigureReference = figureReferenceManualEnabled
        && blockContent.indexOf('*') !== -1
        && hasFigureReferenceLabelCandidate(blockContent)
      const needsChildScan = (starEnabled && !blockHasStar)
        || (percentEnabled && !blockHasPercent)
        || (rubyEnabled && !blockHasRuby)
        || (figureReferenceManualEnabled && !blockHasManualFigureReference)
      // A single unchanged text child cannot add a missing marker. Still
      // inspect replaced text and structured children from earlier rules.
      const onlyChild = children.length === 1 && children[0]
      if (needsChildScan && !(onlyChild && onlyChild.type === 'text' && onlyChild.content === blockContent)) {
        let childHasManualMarker = false
        for (let j = 0; j < children.length; j++) {
          const token = children[j]
          if (!token) continue
          if (
            figureReferenceManualEnabled
            && !blockHasManualFigureReference
            && (token.type === 'strong_open' || token.type === 'em_open')
            && (token.markup === '**' || token.markup === '*')
          ) {
            childHasManualMarker = true
          }
          if (token.type === 'text' && typeof token.content === 'string') {
            if (starEnabled && !blockHasStar && token.content.indexOf(STAR_CHAR) !== -1) blockHasStar = true
            if (percentEnabled && !blockHasPercent && token.content.indexOf(PERCENT_MARKER) !== -1) blockHasPercent = true
            if (rubyEnabled && !blockHasRuby && token.content.indexOf(RUBY_MARK_CHAR) !== -1) blockHasRuby = true
            if (
              figureReferenceManualEnabled
              && !blockHasManualFigureReference
              && childHasManualMarker
              && hasFigureReferenceLabelCandidate(token.content)
            ) {
              blockHasManualFigureReference = true
            }
          }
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
      if (children.__inlineRulerProcessed) continue
      children.__inlineRulerProcessed = true

      const blockHasCommentMarker = blockHasStar || blockHasPercent
      let wrapParagraph = ''
      if (paragraphMode && blockHasCommentMarker) {
        wrapParagraph = prepareCommentParagraph(state, i, children, runtime)
        if (children.__starCommentParagraphDelete || children.__percentCommentParagraphDelete) continue
      }

      if (htmlEnabled && !(onlyChild && onlyChild.type === 'text')) {
        ensureInlineHtmlContext(children, blockHasRuby)
      }
      const markStarLine = starLineEnabled && blockHasStar
      const markPercentLine = percentLineEnabled && blockHasPercent
      const lineCandidate = (markStarLine || markPercentLine) && !isIgnoredCommentLineToken(blockToken)
      const sourceLineBreakCount = lineCandidate ? countStringLineBreaks(blockContent) : 0
      let wrapLines = false
      if (lineCandidate && hasReliableInlineLineBoundaries(sourceLineBreakCount, children, softbreaks)) {
        // Use the live block maps, including any updated by earlier core rules.
        if (ignoredLines === undefined && blockToken.map) ignoredLines = collectIgnoredCommentLines(tokens)
        wrapLines = markCommentLinesGlobal(
          blockToken, markStarLine, starDeleteEnabled, markPercentLine, percentDeleteEnabled,
          sourceLineBreakCount !== 0, softbreaks, ignoredLines,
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
          const hasRubyMarker = rubyEnabled && content.indexOf(RUBY_MARK_CHAR) !== -1
          const hasStarMarker = htmlEnabled && starInlineEnabled && content.indexOf(STAR_CHAR) !== -1
          const hasPercentMarker = htmlEnabled && percentInlineEnabled && content.indexOf(PERCENT_MARKER) !== -1
          if (!hasRubyMarker && !hasStarMarker && !hasPercentMarker) {
            // No length-changing transform can run in this branch, so escaped
            // sentinels can be restored immediately without stale offsets.
            if (blockHasCommentMarker) {
              const normalized = normalizeEscapeSentinels(content, token, starEnabled, percentEnabled)
              if (normalized !== content) token.content = normalized
            }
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
            const insidePairedRuby = !!(token.meta && token.meta.__pairedRubyHtmlDepth)
            if (!insidePairedRuby || hasRubyWrapper) {
              const converted = convertRubyKnown(rebuilt, hasRubyWrapper)
              if (converted !== rebuilt) {
                rebuilt = converted
                mutated = true
              }
            }
          }
          // Ruby expansion can change every later source index in this token.
          // Normalize escape sentinels afterward so forced-escaped marker
          // positions are recorded against the string consumed below.
          if (blockHasCommentMarker) {
            rebuilt = normalizeEscapeSentinels(rebuilt, token, starEnabled, percentEnabled)
          }
          if (hasStarMarker) {
            const converted = convertInlineCommentSegment(
              rebuilt, STAR_CHAR, starOpenTag, token.meta && token.meta.__forceEscapedStars,
            )
            if (converted !== rebuilt) mutated = true
            rebuilt = converted
          }
          if (hasPercentMarker) {
            const converted = convertInlineCommentSegment(
              rebuilt, PERCENT_MARKER, percentOpenTag, token.meta && token.meta.__forceEscapedPercents,
            )
            if (converted !== rebuilt) mutated = true
            rebuilt = converted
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
      if (wrapParagraph || wrapLines) {
        insertCommentWrapperTokens(state, children, wrapParagraph, percentOpenTag)
      }
      // A partial line deletion leaves a visible paragraph. Decide here,
      // after all conversions, so it need not trigger a document-wide pass.
      if (children.__commentLineDeleteApplied && tokens[i - 1]
        && tokens[i - 1].type === 'paragraph_open' && shouldHideParagraphWrapper(children)) {
        children.__hideCommentParagraph = true
        state[PARAGRAPH_WRAPPER_ADJUST_NEEDED] = true
      }
    }
  }
}

const convertInlineTokens = (runtime, percentClass) => {
  // The installation's options are fixed. Only html mode varies per render.
  const runners = []
  return (state) => {
    const htmlEnabled = !!(state.md && state.md.options && state.md.options.html)
    const key = htmlEnabled ? 1 : 0
    if (!runners[key]) runners[key] = compileInlineTokenRunner(runtime, htmlEnabled, percentClass)
    runners[key](state)
  }
}

function rendererInlineText (md, option = {}) {
  if (md.__rendererInlineTextInstalled) return
  const opt = normalizeSharedOptions(option)
  const runtime = createRuntimePlan(opt)
  if (!runtime.anyEnabled) {
    md.__rendererInlineTextInstalled = true
    return
  }
  const {
    rubyEnabled, starEnabled, percentEnabled,
    starDeleteEnabled, starParagraphEnabled, starLineEnabled, starParagraphClassEnabled,
    percentDeleteEnabled, percentParagraphEnabled, percentLineEnabled, percentParagraphClassEnabled,
    figureReferenceAutoEnabled, figureReferenceManualEnabled,
  } = runtime
  const markerEnabled = starEnabled || percentEnabled
  const inlineCommentPreparseEnabled = runtime.starInlineEnabled || runtime.percentInlineEnabled
  const inlinePreparseEnabled = inlineCommentPreparseEnabled || figureReferenceAutoEnabled
  const coreTransformEnabled = rubyEnabled || markerEnabled || figureReferenceManualEnabled
  const escapeHtml = md && md.utils && typeof md.utils.escapeHtml === 'function'
    ? md.utils.escapeHtml
    : fallbackEscapeHtml
  const percentClass = percentEnabled
    ? (escapeHtml(opt.percentClass) || DEFAULT_PERCENT_CLASS)
    : DEFAULT_PERCENT_CLASS
  const needsParagraphSupport = (starDeleteEnabled && (starParagraphEnabled || starLineEnabled))
    || (percentDeleteEnabled && (percentParagraphEnabled || percentLineEnabled))
    || starParagraphClassEnabled || percentParagraphClassEnabled
  if (coreTransformEnabled) {
    patchCoreRulerOrderGuard(md)
  }

  if (starLineEnabled || percentLineEnabled) {
    ensureCommentLineCores(md, starLineEnabled, percentLineEnabled)
  }
  if (needsParagraphSupport) {
    ensureParagraphWrapperCore(md)
  }
  if (markerEnabled) {
    md.inline.ruler.before(
      'escape',
      'star_percent_escape_meta',
      createEscapeMetaInlineRule(starEnabled, percentEnabled),
    )
  }
  if (inlinePreparseEnabled) {
    // Preserve the existing rule name as a compatibility anchor even though
    // the shared preparse now also recognizes figure references.
    md.inline.ruler.before('text', 'star_percent_comment_preparse', createInlinePreparseRule(runtime, {
      starDeleteMode: starDeleteEnabled,
      percentDeleteMode: percentDeleteEnabled,
      percentClass,
      processLiteralSegment: inlineCommentPreparseEnabled ? createLiteralSegmentProcessor(md) : null,
    }))
  }

  if (coreTransformEnabled) {
    safeCoreRule(md, 'inline_ruler_convert', convertInlineTokens(runtime, percentClass))
  }
  md.__rendererInlineTextInstalled = true
}

export default rendererInlineText
