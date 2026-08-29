import {
  STAR_CHAR,
  STAR_CHAR_CODE,
  PERCENT_CHAR,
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
  createBackslashLookup,
  createRubyRegExp,
  isValidExplicitRubyField,
  collectRubyWrapperPairsInLowerText,
  createRuntimePlan,
} from './src/shared-runtime.js'

// Internal sentinels keep escape parity and raw-angle masking stable across text_join merges.
// Use noncharacter code points to minimize collisions with user text and toolchain control-char handling.
const ESCAPED_STAR_SENTINEL = '\uFDD0'
const ESCAPED_PERCENT_SENTINEL = '\uFDD2'
const RAW_HTML_LT_SENTINEL = '\uFDD4'
const RAW_HTML_GT_SENTINEL = '\uFDD5'
const COMMENT_LINE_CORE_READY = Symbol('commentLineCoreReady')
const PARAGRAPH_WRAPPER_ADJUST_NEEDED = Symbol('paragraphWrapperAdjustNeeded')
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

const RUBY_REGEXP = createRubyRegExp()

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

const ensureInlineHtmlContext = (tokens) => {
  if (!tokens || tokens.__inlineHtmlContextReady) return
  tokens.__inlineHtmlContextReady = true
  let rawTag = ''
  let rubyOpenStack = null
  let rubyPairs = null
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) continue
    if (token.type === 'html_inline') {
      const info = getRawInlineHtmlTagInfo(token)
      const insideRawHtml = !!rawTag
      rawTag = updateRawHtmlTag(rawTag, token, info)
      if (
        !insideRawHtml
        && info
        && info.tagName === 'ruby'
        && !info.isClosing
        && !info.isSelfClosing
      ) {
        if (!rubyOpenStack) rubyOpenStack = []
        rubyOpenStack.push(i)
      } else if (
        !insideRawHtml
        && info
        && info.tagName === 'ruby'
        && info.isClosing
        && rubyOpenStack
        && rubyOpenStack.length
      ) {
        const openIdx = rubyOpenStack.pop()
        if (!rubyPairs) rubyPairs = []
        rubyPairs.push(openIdx, i)
      }
    } else if (token.type === 'text' && rawTag) {
      token.meta = token.meta || {}
      token.meta.__insideRawHtmlInline = true
    }
  }
  if (!rubyPairs) return

  const depthDelta = new Int32Array(tokens.length + 1)
  for (let i = 0; i < rubyPairs.length; i += 2) {
    depthDelta[rubyPairs[i] + 1]++
    depthDelta[rubyPairs[i + 1]]--
  }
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

const hideInlineTokensAfter = (tokens, startIdx) => {
  for (let i = startIdx; i < tokens.length; i++) {
    suppressInlineTokenOutput(tokens[i])
  }
}

const normalizeEscapeSentinels = (text, token, starEnabled, percentEnabled) => {
  if (!text) return text
  if (token && token.meta && token.meta.__sentinelNormalized) return text
  const hasSentinel = (starEnabled && text.indexOf(ESCAPED_STAR_SENTINEL) !== -1)
    || (percentEnabled && text.indexOf(ESCAPED_PERCENT_SENTINEL) !== -1)
  if (!hasSentinel) return text

  if (!token) return text
  const meta = token.meta || (token.meta = {})
  meta.__sentinelNormalized = true
  let escapedStars = null
  let escapedPercents = null

  let rebuilt = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (starEnabled && ch === ESCAPED_STAR_SENTINEL) {
      const next = text[i + 1]
      if (next === STAR_CHAR) {
        const idx = rebuilt.length
        if (!escapedStars) {
          escapedStars = meta.__forceEscapedStars || (meta.__forceEscapedStars = [])
        }
        escapedStars.push(idx)
        continue
      }
      rebuilt += ch
      continue
    }
    if (percentEnabled && ch === ESCAPED_PERCENT_SENTINEL) {
      const next = text[i + 1]
      const next2 = text[i + 2]
      if (next === PERCENT_CHAR && next2 === PERCENT_CHAR) {
        const idx = rebuilt.length
        if (!escapedPercents) {
          escapedPercents = meta.__forceEscapedPercents || (meta.__forceEscapedPercents = [])
        }
        escapedPercents.push(idx)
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
    const escaped = meta.__forceEscapedStars
    if (escaped && escaped.indexOf(index) !== -1) return true
  }
  return (countBackslashesBefore(text, index) & 1) === 1
}

const isEscapedPercent = (text, index, token) => {
  const meta = token && token.meta
  if (meta) {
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

const createEscapeMetaInlineRule = (starEnabled, percentEnabled) => {
  return (state, silent) => {
    if (!state) return false
    const start = state.pos
    const src = state.src
    const max = state.posMax
    if (start >= max || src.charCodeAt(start) !== 92) return false

    let pos = start
    while (pos < max && src.charCodeAt(pos) === 92) pos++
    const run = pos - start
    const next = pos < max ? src.charCodeAt(pos) : -1
    const isStar = starEnabled && next === STAR_CHAR_CODE
    const isPercentPair = percentEnabled
      && next === PERCENT_CHAR_CODE
      && pos + 1 < max
      && src.charCodeAt(pos + 1) === PERCENT_CHAR_CODE
    if (!isStar && !isPercentPair) return false
    if (
      state.md
      && state.md.options
      && state.md.options.html
      && isInlinePreparseInsideRawHtml(state)
    ) {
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
      if (isStar) {
        token.content = keepStr + ESCAPED_STAR_SENTINEL + STAR_CHAR
      } else {
        token.content = keepStr + ESCAPED_PERCENT_SENTINEL + PERCENT_MARKER
      }
    }

    state.pos = isStar ? pos + 1 : pos + 2
    return true
  }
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
    if (closePos === -1) return false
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
    const segment = processLiteralSegment
      ? processLiteralSegment(segmentSource, state, renderSegment)
      : (renderSegment ? fallbackEscapeHtml(segmentSource) : '')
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

const isStarCommentParagraph = (inlineTokens) => {
  if (!inlineTokens || !inlineTokens.length) return false
  if (inlineTokens.__starCommentParagraphCached !== undefined) {
    return inlineTokens.__starCommentParagraphCached
  }
  const firstTokenIdx = findFirstVisibleTokenIndex(inlineTokens)
  const firstToken = firstTokenIdx === -1 ? null : inlineTokens[firstTokenIdx]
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
  const firstTokenIdx = findFirstVisibleTokenIndex(inlineTokens)
  const firstToken = firstTokenIdx === -1 ? null : inlineTokens[firstTokenIdx]
  let result = false
  if (firstToken && firstToken.type === 'text' && firstToken.content && firstToken.content.length >= 2) {
    result = firstToken.content[0] === PERCENT_CHAR
      && firstToken.content[1] === PERCENT_CHAR
      && !isEscapedPercent(firstToken.content, 0, firstToken)
  }
  inlineTokens.__percentCommentParagraphCached = result
  return result
}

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

const hasReliableInlineLineBoundaries = (sourceBreakCount, tokens) => {
  if (!sourceBreakCount) return true
  let tokenBreakCount = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (isLineBreakToken(token)) {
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

const findVisibleTokenBounds = (tokens) => {
  let start = -1
  let end = -1
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token || token.hidden) continue
    if (token.type === 'text' && token.content === '') continue
    if (start === -1) start = i
    end = i
  }
  return [start, end]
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

const getBalancedVisibleInlineRange = (tokens) => {
  const bounds = findVisibleTokenBounds(tokens)
  const start = bounds[0]
  const end = bounds[1]
  return {
    start,
    end,
    balanced: start === -1 || isBalancedInlineWrapperRange(tokens, start, end + 1),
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
  if (beforeIdx >= 0 && isLineBreakToken(tokens[beforeIdx])) {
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

const annotateStarLine = (tokens, start, end, breakIdx, deleteMode) => {
  if (start >= end) return
  const firstTokenIdx = findFirstVisibleTokenIndex(tokens, start, end)
  if (firstTokenIdx === -1) return
  const firstToken = tokens[firstTokenIdx]
  if (
    !firstToken
    || firstToken.type !== 'text'
    || (firstToken.meta && firstToken.meta.__insideRawHtmlInline)
  ) return
  let cursor = 0
  while (cursor < firstToken.content.length && (firstToken.content[cursor] === ' ' || firstToken.content[cursor] === '\t')) {
    cursor++
  }
  if (cursor >= firstToken.content.length) return
  if (firstToken.content[cursor] !== STAR_CHAR) return
  if (isEscapedStar(firstToken.content, cursor, firstToken)) return
  applyCommentLineAction(
    tokens,
    start,
    end,
    breakIdx,
    firstTokenIdx,
    deleteMode,
    '__starLineGlobalStart',
    '__starLineGlobalEnd',
    '__starLineGlobalLeaf',
  )
}

const annotatePercentLine = (tokens, start, end, breakIdx, deleteMode) => {
  if (start >= end) return
  const firstTokenIdx = findFirstVisibleTokenIndex(tokens, start, end)
  if (firstTokenIdx === -1) return
  const firstToken = tokens[firstTokenIdx]
  if (
    !firstToken
    || firstToken.type !== 'text'
    || (firstToken.meta && firstToken.meta.__insideRawHtmlInline)
  ) return
  const firstContent = firstToken.content
  let cursor = 0
  while (cursor < firstContent.length && (firstContent[cursor] === ' ' || firstContent[cursor] === '\t')) {
    cursor++
  }
  if (cursor >= firstContent.length - 1) return
  if (firstContent[cursor] !== PERCENT_CHAR || firstContent[cursor + 1] !== PERCENT_CHAR) return
  if (isEscapedPercent(firstContent, cursor, firstToken)) return
  applyCommentLineAction(
    tokens,
    start,
    end,
    breakIdx,
    firstTokenIdx,
    deleteMode,
    '__percentLineGlobalStart',
    '__percentLineGlobalEnd',
    '__percentLineGlobalLeaf',
  )
}

const markCommentLinesGlobal = (
  tokens,
  markStar,
  starDeleteMode,
  markPercent,
  percentDeleteMode,
  hasSourceLineBreaks,
) => {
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
    let opaqueLineBreakCount = 0
    while (lineEnd < tokens.length && !isLineBreakToken(tokens[lineEnd])) {
      const content = tokens[lineEnd] && tokens[lineEnd].content
      if (hasSourceLineBreaks) {
        opaqueLineBreakCount += countStringLineBreaks(content)
      }
      lineEnd++
    }
    // Raw inline tags/comments may carry source newlines inside one token.
    // Their individual editor lines cannot be wrapped or deleted safely.
    const shouldSkip = trackLines && ignoredLines.has(absoluteLine)
    if (!shouldSkip && opaqueLineBreakCount === 0) {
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
      absoluteLine += opaqueLineBreakCount + 1
    }
  }
}

const ensureCommentLineCores = (md, markStar, markPercent) => {
  const prepareCommentLines = (state) => {
    if (state[COMMENT_LINE_CORE_READY]) return
    if (!state.tokens || !state.tokens.length || !state.src) {
      state[COMMENT_LINE_CORE_READY] = true
      return
    }
    const sourceFlags = getCoreSourceFlags(state)
    const scanStar = markStar && sourceFlags.hasStar
    const scanPercent = markPercent && sourceFlags.hasPercent
    if (!scanStar && !scanPercent) {
      state[COMMENT_LINE_CORE_READY] = true
      return
    }

    let ignoredLines = null
    let ignoredLinesReady = false
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i]
      if (token.type !== 'inline' || !token.children || !token.children.length || !token.map) continue

      // Source-level marker flags also see fenced/code/math content. Delay the
      // ignored-range index until a convertible inline block is present.
      const inlineContent = typeof token.content === 'string' ? token.content : ''
      let hasStarMarker = scanStar && inlineContent.indexOf(STAR_CHAR) !== -1
      let hasPercentMarker = scanPercent && inlineContent.indexOf(PERCENT_MARKER) !== -1
      if ((scanStar && !hasStarMarker) || (scanPercent && !hasPercentMarker)) {
        for (let j = 0; j < token.children.length; j++) {
          const child = token.children[j]
          if (!child || child.type !== 'text' || typeof child.content !== 'string') continue
          if (!hasStarMarker && scanStar && child.content.indexOf(STAR_CHAR) !== -1) hasStarMarker = true
          if (!hasPercentMarker && scanPercent && child.content.indexOf(PERCENT_MARKER) !== -1) hasPercentMarker = true
          if ((!scanStar || hasStarMarker) && (!scanPercent || hasPercentMarker)) break
        }
      }
      if (!hasStarMarker && !hasPercentMarker) continue
      if (!ignoredLinesReady) {
        ignoredLines = getIgnoredCommentLines(state)
        ignoredLinesReady = true
      }
      if (hasStarMarker) {
        token.children.__starCommentLineIgnoredLines = ignoredLines
        token.children.__starCommentLineBaseLine = token.map[0]
      }
      if (hasPercentMarker) {
        token.children.__percentCommentLineIgnoredLines = ignoredLines
        token.children.__percentCommentLineBaseLine = token.map[0]
      }
    }
    state[COMMENT_LINE_CORE_READY] = true
  }

  if (markStar) safeCoreRule(md, 'star_comment_line_marker', prepareCommentLines)
  if (markPercent) safeCoreRule(md, 'percent_comment_line_marker', prepareCommentLines)
}

const shouldHideParagraphWrapper = (inlineToken) => {
  if (!inlineToken || inlineToken.type !== 'inline') return false
  const children = inlineToken.children
  if (!children) return false
  if (!children.__commentLineDeleteApplied) return false
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (!child || child.hidden || isInlineStructureToken(child)) continue
    if (child.type === 'text' && child.content === '') continue
    return false
  }
  // If raw HTML opens here and closes outside this paragraph, suppressing its
  // remaining structural token would orphan the external close side. Keep the
  // empty paragraph structure in that malformed/cross-paragraph case.
  return getBalancedVisibleInlineRange(children).balanced
}

const shouldDeleteParagraphTokens = (inlineToken) => {
  if (!inlineToken || inlineToken.type !== 'inline' || !inlineToken.children) return false
  return !!(
    inlineToken.children.__starCommentParagraphDelete
    || inlineToken.children.__percentCommentParagraphDelete
  )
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

const createGeneratedInlineHtmlToken = (state, content, sourceToken) => {
  const token = new state.Token('html_inline', '', 0)
  token.content = content
  token.level = sourceToken && typeof sourceToken.level === 'number' ? sourceToken.level : 0
  token.map = sourceToken && sourceToken.map ? sourceToken.map : null
  token.meta = { __rendererInlineGenerated: true }
  return token
}

const insertCommentWrapperTokens = (
  state,
  tokens,
  wrapStarParagraph,
  wrapPercentParagraph,
  percentClass,
) => {
  let paragraphStart = -1
  let paragraphEnd = -1
  if (wrapStarParagraph || wrapPercentParagraph) {
    const range = getBalancedVisibleInlineRange(tokens)
    paragraphStart = range.start
    paragraphEnd = range.end
    if (!range.balanced && paragraphStart !== -1) {
      if (wrapStarParagraph) {
        markInlineLeafWrappers(tokens, paragraphStart, paragraphEnd + 1, '__starParagraphLeaf')
      }
      if (wrapPercentParagraph) {
        markInlineLeafWrappers(tokens, paragraphStart, paragraphEnd + 1, '__percentParagraphLeaf')
      }
      paragraphStart = -1
      paragraphEnd = -1
      wrapStarParagraph = false
      wrapPercentParagraph = false
    }
  }

  let rebuilt = null
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const meta = token && token.meta
    let opening = ''
    let closing = ''

    if (i === paragraphStart) {
      if (wrapStarParagraph) opening += STAR_COMMENT_OPEN_TAG
      if (wrapPercentParagraph) opening += '<span class="' + percentClass + '">'
    }
    if (meta) {
      if (meta.__starParagraphLeaf) opening += STAR_COMMENT_OPEN_TAG
      if (meta.__percentParagraphLeaf) opening += '<span class="' + percentClass + '">'
      if (meta.__starLineGlobalStart) opening += STAR_COMMENT_OPEN_TAG
      if (meta.__percentLineGlobalStart) opening += '<span class="' + percentClass + '">'
      if (meta.__starLineGlobalLeaf) opening += STAR_COMMENT_OPEN_TAG
      if (meta.__percentLineGlobalLeaf) opening += '<span class="' + percentClass + '">'
      if (meta.__percentLineGlobalLeaf) closing += '</span>'
      if (meta.__starLineGlobalLeaf) closing += '</span>'
      if (meta.__percentLineGlobalEnd) closing += '</span>'
      if (meta.__starLineGlobalEnd) closing += '</span>'
      if (meta.__percentParagraphLeaf) closing += '</span>'
      if (meta.__starParagraphLeaf) closing += '</span>'
    }
    if (i === paragraphEnd) {
      if (wrapPercentParagraph) closing += '</span>'
      if (wrapStarParagraph) closing += '</span>'
    }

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

const ensureParagraphWrapperCore = (md, starParagraphClass, percentParagraphClass) => {
  const needsClass = !!(starParagraphClass || percentParagraphClass)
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
        if (inlineToken && inlineToken.type === 'inline') {
          let closeIdx = -1
          if (shouldDeleteParagraphTokens(inlineToken)) {
            closeIdx = findParagraphCloseIndex(tokens, i)
            if (closeIdx === -1) {
              // A malformed third-party stream cannot be compacted safely.
              // Suppress its inline output but leave block structure intact.
              hideInlineTokensAfter(inlineToken.children, 0)
            }
          }
          if (closeIdx !== -1) {
            // Remove the balanced paragraph range in one stable compaction.
            // This preserves the state.tokens array object and avoids both a
            // renderer-only blank line and repeated splice tail shifts.
            i = closeIdx
            compacting = true
            continue
          }

          if (shouldHideParagraphWrapper(inlineToken)) {
            // Keep block nesting intact for line deletion; markdown-it uses a
            // hidden close when deciding whether the next block needs a newline.
            hideInlineTokensAfter(inlineToken.children, 0)
            token.hidden = true
            if (closeIdx === -1) closeIdx = findParagraphCloseIndex(tokens, i)
            if (closeIdx !== -1) {
              tokens[closeIdx].hidden = true
            }
          } else if (needsClass) {
            applyParagraphCommentClasses(starParagraphClass, percentParagraphClass, token, inlineToken.children)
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

const replaceRubyMatch = (match, wrappedBase, wrappedReading, plainBase, plainReading) => {
  const base = wrappedBase || plainBase
  const reading = wrappedReading || plainReading
  return base && reading ? createRubyMarkup(base, reading, true) : match
}

const replaceRubyMatches = (value) => {
  RUBY_REGEXP.lastIndex = 0
  return value.replace(RUBY_REGEXP, replaceRubyMatch)
}

const convertRubyKnown = (cont, hasRubyWrapper) => {
  if (hasRubyWrapper) {
    const open = cont.indexOf('《')
    if (
      open > 0
      && cont.charCodeAt(cont.length - 1) === 0x300B
      && cont.indexOf('《', open + 1) === -1
      && cont.indexOf('》', open + 1) === cont.length - 1
    ) {
      const base = cont.slice(0, open)
      const reading = cont.slice(open + 1, -1)
      if (isValidExplicitRubyField(base) && isValidExplicitRubyField(reading)) {
        return createRubyMarkup(base, reading, false)
      }
    }
    // A paired explicit wrapper owns its whole contents. If its shorthand is
    // malformed, leave it untouched instead of converting a strict suffix.
    return cont
  }

  if (cont.indexOf('<') === -1) return replaceRubyMatches(cont)
  const lower = cont.toLowerCase()
  const firstOpen = lower.indexOf('<ruby>')
  if (firstOpen === -1) return replaceRubyMatches(cont)
  const { openPositions, matchingCloses } = collectRubyWrapperPairsInLowerText(
    lower,
    firstOpen,
    cont.length,
  )

  // Protect every complete explicit wrapper from bare-suffix conversion. A
  // valid wrapper is converted as a unit; a malformed one passes through.
  let rebuilt = ''
  let cursor = 0
  let mutated = false
  for (let i = 0; i < openPositions.length; i++) {
    const openPos = openPositions[i]
    if (openPos < cursor) continue
    const prefix = cont.slice(cursor, openPos)
    const convertedPrefix = replaceRubyMatches(prefix)
    rebuilt += convertedPrefix
    if (convertedPrefix !== prefix) mutated = true

    const closePos = matchingCloses.get(openPos)
    if (closePos === undefined) {
      // An unclosed opener is ordinary surrounding text. Preserve it in the
      // next prefix so a later complete wrapper can still own its range.
      cursor = openPos
      continue
    }

    const wrapperEnd = closePos + 7
    const wrapper = cont.slice(openPos, wrapperEnd)
    RUBY_REGEXP.lastIndex = 0
    const match = RUBY_REGEXP.exec(wrapper)
    if (
      match
      && match.index === 0
      && match[0].length === wrapper.length
    ) {
      rebuilt += createRubyMarkup(match[1], match[2], true)
      mutated = true
    } else {
      rebuilt += wrapper
    }
    cursor = wrapperEnd
  }
  if (cursor < cont.length) {
    const suffix = cont.slice(cursor)
    const convertedSuffix = replaceRubyMatches(suffix)
    rebuilt += convertedSuffix
    if (convertedSuffix !== suffix) mutated = true
  }

  return mutated ? rebuilt : cont
}

const convertPercentCommentInlineSegment = (segment, deleteMode, percentClass, token) => {
  if (!segment || segment.indexOf(PERCENT_MARKER) === -1) return segment
  const openTag = deleteMode ? '' : '<span class="' + percentClass + '">'
  const closeTag = '</span>'
  const meta = token && token.meta
  const forcedEscaped = meta && meta.__forceEscapedPercents
  const forcedEscapedLen = forcedEscaped ? forcedEscaped.length : 0
  let forcedEscapedIdx = 0
  const hasBackslash = segment.indexOf('\\') !== -1

  if (!forcedEscapedLen && !hasBackslash) {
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
    getEscapesBefore = createBackslashLookup(segment)
  }
  const isForcedEscaped = (idx) => {
    if (!forcedEscapedLen) return false
    while (forcedEscapedIdx < forcedEscapedLen && forcedEscaped[forcedEscapedIdx] < idx) forcedEscapedIdx++
    return forcedEscapedIdx < forcedEscapedLen && forcedEscaped[forcedEscapedIdx] === idx
  }
  const isEscaped = (idx) => {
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
  if (!forcedEscapedLen) {
    return collapseMarkerEscapes(rebuilt, PERCENT_MARKER)
  }
  return rebuilt
}

const convertStarCommentInlineSegment = (segment, deleteMode, token) => {
  if (!segment || segment.indexOf(STAR_CHAR) === -1) return segment
  const openTag = deleteMode ? '' : STAR_COMMENT_OPEN_TAG
  const closeTag = '</span>'
  const meta = token && token.meta
  const forcedEscaped = meta && meta.__forceEscapedStars
  const forcedEscapedLen = forcedEscaped ? forcedEscaped.length : 0
  let forcedEscapedIdx = 0

  const hasBackslash = segment.indexOf('\\') !== -1

  if (!forcedEscapedLen && !hasBackslash) {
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
    getEscapesBefore = createBackslashLookup(segment)
  }

  const isForcedEscaped = (idx) => {
    if (!forcedEscapedLen) return false
    while (forcedEscapedIdx < forcedEscapedLen && forcedEscaped[forcedEscapedIdx] < idx) forcedEscapedIdx++
    return forcedEscapedIdx < forcedEscapedLen && forcedEscaped[forcedEscapedIdx] === idx
  }
  const isEscaped = (idx) => {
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
  if (!forcedEscapedLen) {
    return collapseMarkerEscapes(rebuilt, STAR_CHAR)
  }
  return rebuilt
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
      const needsChildScan = (starEnabled && !blockHasStar)
        || (percentEnabled && !blockHasPercent)
        || (rubyEnabled && !blockHasRuby)
        || (figureReferenceManualEnabled && !blockHasManualFigureReference)
      if (needsChildScan) {
        let childHasManualMarker = false
        let childHasManualLabel = false
        for (let j = 0; j < blockToken.children.length; j++) {
          const token = blockToken.children[j]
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
            if (!blockHasStar && token.content.indexOf(STAR_CHAR) !== -1) blockHasStar = true
            if (!blockHasPercent && token.content.indexOf(PERCENT_MARKER) !== -1) blockHasPercent = true
            if (!blockHasRuby && token.content.indexOf(RUBY_MARK_CHAR) !== -1) blockHasRuby = true
            if (
              figureReferenceManualEnabled
              && !blockHasManualFigureReference
              && childHasManualMarker
              && !childHasManualLabel
              && hasFigureReferenceLabelCandidate(token.content)
            ) {
              childHasManualLabel = true
            }
          }
          if (childHasManualMarker && childHasManualLabel) {
            blockHasManualFigureReference = true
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
      const children = blockToken.children
      if (children.__inlineRulerProcessed) continue
      children.__inlineRulerProcessed = true

      const isStarParagraph = starParagraphEnabled && isStarCommentParagraph(children)
      const isPercentParagraph = percentParagraphEnabled && isPercentCommentParagraph(children)
      const blockHasCommentMarker = blockHasStar || blockHasPercent

      if (isStarParagraph && starDeleteEnabled) {
        if (getBalancedVisibleInlineRange(children).balanced) {
          children.__starCommentParagraphDelete = true
          state[PARAGRAPH_WRAPPER_ADJUST_NEEDED] = true
          continue
        }
      }
      if (isPercentParagraph && percentDeleteEnabled) {
        if (getBalancedVisibleInlineRange(children).balanced) {
          children.__percentCommentParagraphDelete = true
          state[PARAGRAPH_WRAPPER_ADJUST_NEEDED] = true
          continue
        }
      }

      if (htmlEnabled && hasInlineHtmlTokens(children)) {
        ensureInlineHtmlContext(children)
      }
      const ignoredLineBlock = (starLineEnabled || percentLineEnabled)
        && isIgnoredCommentLineToken(blockToken)
      const hasLineCandidate = !ignoredLineBlock && (
        (starLineEnabled && blockHasStar)
        || (percentLineEnabled && blockHasPercent)
      )
      const sourceLineBreakCount = hasLineCandidate ? countStringLineBreaks(blockContent) : 0
      const reliableLineBoundaries = hasLineCandidate
        && hasReliableInlineLineBoundaries(sourceLineBreakCount, children)
      const markStarLine = starLineEnabled
        && blockHasStar
        && !ignoredLineBlock
        && reliableLineBoundaries
      const markPercentLine = percentLineEnabled
        && blockHasPercent
        && !ignoredLineBlock
        && reliableLineBoundaries
      if (markStarLine || markPercentLine) {
        markCommentLinesGlobal(
          children,
          markStarLine,
          starDeleteEnabled,
          markPercentLine,
          percentDeleteEnabled,
          sourceLineBreakCount !== 0,
        )
        if (children.__commentLineDeleteApplied) {
          state[PARAGRAPH_WRAPPER_ADJUST_NEEDED] = true
        }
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

      const wrapStarParagraphInline = isStarParagraph
        && !starDeleteEnabled
        && !starParagraphClassEnabled
      const wrapPercentParagraphInline = isPercentParagraph
        && !percentDeleteEnabled
        && !percentParagraphClassEnabled
      if (
        (isStarParagraph && starParagraphClassEnabled)
        || (isPercentParagraph && percentParagraphClassEnabled)
      ) {
        state[PARAGRAPH_WRAPPER_ADJUST_NEEDED] = true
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
            if (shouldNormalizeEscapes && blockHasCommentMarker) {
              const normalized = normalizeEscapeSentinels(
                content,
                token,
                starEnabled,
                percentEnabled,
              )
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
          if (shouldNormalizeEscapes && blockHasCommentMarker) {
            const normalized = normalizeEscapeSentinels(
              rebuilt,
              token,
              starEnabled,
              percentEnabled,
            )
            if (normalized !== rebuilt) rebuilt = normalized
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
      if (wrapStarParagraphInline || wrapPercentParagraphInline || markStarLine || markPercentLine) {
        insertCommentWrapperTokens(
          state,
          children,
          wrapStarParagraphInline,
          wrapPercentParagraphInline,
          percentClass,
        )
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

function rendererInlineText (md, option = {}) {
  if (md.__rendererInlineTextInstalled) return
  const opt = normalizeSharedOptions(option)
  const runtime = createRuntimePlan(opt)
  if (!runtime.anyEnabled) {
    md.__rendererInlineTextInstalled = true
    return
  }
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
  const markerEnabled = starEnabled || percentEnabled
  const inlinePreparseEnabled = runtime.starInlineEnabled
    || runtime.percentInlineEnabled
    || figureReferenceAutoEnabled
  const inlineCommentPreparseEnabled = runtime.starInlineEnabled || runtime.percentInlineEnabled
  const coreTransformEnabled = rubyEnabled || markerEnabled || figureReferenceManualEnabled
  const escapeHtml = md && md.utils && typeof md.utils.escapeHtml === 'function'
    ? md.utils.escapeHtml
    : fallbackEscapeHtml
  const percentClass = percentEnabled
    ? (escapeHtml(opt.percentClass) || DEFAULT_PERCENT_CLASS)
    : DEFAULT_PERCENT_CLASS
  const needsParagraphSupport = !!(
    (starParagraphEnabled && starDeleteEnabled)
    || (starLineEnabled && starDeleteEnabled)
    || (percentParagraphEnabled && percentDeleteEnabled)
    || (percentLineEnabled && percentDeleteEnabled)
    || starParagraphClassEnabled
    || percentParagraphClassEnabled
  )
  if (coreTransformEnabled) {
    patchCoreRulerOrderGuard(md)
  }

  if (starLineEnabled || percentLineEnabled) {
    ensureCommentLineCores(md, starLineEnabled, percentLineEnabled)
  }
  if (needsParagraphSupport) {
    ensureParagraphWrapperCore(md, starParagraphClass, percentParagraphClass)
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
    const inlineTokenRunnerCache = []
    safeCoreRule(md, 'inline_ruler_convert', convertInlineTokens(runtime, inlineTokenRunnerCache, percentClass))
  }
  md.__rendererInlineTextInstalled = true
}

export default rendererInlineText
