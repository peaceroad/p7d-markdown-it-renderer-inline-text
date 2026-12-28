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
  emptyCommentRunEnd,
  findInlineCommentClose,
  matchExplicitRuby,
  scanRuby,
  createRuntimePlan,
} from './src/shared-runtime.js'
import {
  DELETE_EVIDENCE,
  installDeleteTracker,
  reportSkippedPairs,
  runWithDeleteDiagnostics,
} from './src/comment-delete-diagnostics.js'

export { CommentDeleteError } from './src/comment-delete-diagnostics.js'

// The comment scanner masks literals in a local string only. Doubling
// its prefix makes even an input containing the mask round-trip.
const MASK_PREFIX = '\uFDD0'
const MASK_STAR = MASK_PREFIX + '\uFDD1'
const MASK_PERCENT = MASK_PREFIX + '\uFDD2'
const quoteMaskPrefix = text => text.replaceAll(MASK_PREFIX, MASK_PREFIX + MASK_PREFIX)
const unmaskMarker = match => match === MASK_STAR ? STAR_CHAR : match === MASK_PERCENT ? '%' : MASK_PREFIX
const LITERAL_MARKERS = Symbol('literalMarkers')
const RAW_HTML_LT_SENTINEL = '\uFDD4'
const RAW_HTML_GT_SENTINEL = '\uFDD5'
const RAW_HTML_LT_REGEXP = new RegExp(RAW_HTML_LT_SENTINEL, 'g')
const RAW_HTML_GT_REGEXP = new RegExp(RAW_HTML_GT_SENTINEL, 'g')
const INLINE_COMMENT = 'renderer_inline_comment'
const COMMENT_TEXT = Symbol('commentText')
const JOIN_GUARD_BREAK = 'renderer_inline_break'
const JOIN_GUARD_SPACE = 'renderer_inline_spacing'
const COMMENT_LINE_SOFTBREAKS = Symbol('commentLineSoftbreaks')
const COMMENT_LINE_RECHECK = Symbol('commentLineRecheck')
const COMMENT_LINE_CUTS = Symbol('commentLineCuts')
const COMMENT_BODY_START = Symbol('commentBodyStart')
const COMMENT_OWNER = Symbol('commentOwner')
const COMMENT_ATTR_BLOCKS = Symbol('commentAttrBlocks')
const COMMENT_ATTR_LINES = Symbol('commentAttrLines')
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

const createLiteralSegmentProcessor = (md, escapeHtml) => {
  let cachedRulerState = null
  let cachedRuleContext = null

  // Marker contents keep Markdown delimiters literal, but valid inline HTML
  // and character references follow the active markdown-it preset. Calling
  // only these two stock rules avoids reparsing emphasis, links, or code.
  // A null result means preserved source HTML would cross the generated
  // wrapper boundary, so the owning preparse rule must fail closed.
  return (value, parserState, render, output) => {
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
    let decoded = ''
    let plainStart = 0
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
                // Keep the unescaped description for image alt text.
                // Only a decoded reference changes the original spelling.
                if (rule === activeEntityRule) {
                  decoded += src.slice(plainStart, cursor) + token.content
                  plainStart = state.pos
                }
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
    if (plainStart) output.plain = decoded + src.slice(plainStart)
    if (render && parserState && typeof parserState.linkLevel === 'number') {
      parserState.linkLevel = state.linkLevel
    }
    return out
  }
}

const maskRawHtmlAngles = (value) => value
  .replace(/</g, RAW_HTML_LT_SENTINEL)
  .replace(/>/g, RAW_HTML_GT_SENTINEL)

const restoreRawHtmlAngles = (value) => value
  .replace(RAW_HTML_LT_REGEXP, '&lt;')
  .replace(RAW_HTML_GT_REGEXP, '&gt;')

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

const safeCoreRule = (md, id, handler) => {
  if (!md || !md.core || !md.core.ruler) return
  // The order guard keeps both transforms at the tail on later mutations.
  md.core.ruler.push(id, handler)
}

// Place the two tail rules from right to left. An already ordered pair
// stays in place when a plugin inserts or replaces an earlier rule.
const ensureCoreRuleOrder = (ruler) => {
  const rules = ruler.__rules__
  if (!rules) return
  let end = rules.length - 1
  for (const name of ['paragraph_wrapper_adjust', 'inline_ruler_convert']) {
    let index = end
    while (index >= 0 && rules[index].name !== name) index--
    if (index < 0) continue
    if (index !== end) {
      const [rule] = rules.splice(index, 1)
      rules.splice(end, 0, rule)
      ruler.__cache__ = null
    }
    end--
  }
}

// attrs can remove a final softbreak and its attribute line without
// changing inline.content. Observe that edit only during the delegate's
// pass, including when its filters reject every attribute.
const observeAttributeLines = (ruler) => {
  ruler.before('curly_attributes', 'comment_line_before_attrs', (state) => {
    const blocks = state[COMMENT_ATTR_BLOCKS]
    if (!blocks) return
    const softbreaks = state[COMMENT_LINE_SOFTBREAKS]
    // Usually only a few blocks contain tracked breaks. Fall back to the
    // live stream if an intervening rule moved or replaced those blocks.
    const stable = blocks.every(({ index, block }) => state.tokens[index] === block)
    const candidates = stable ? blocks : state.tokens
    // Reuse the candidate list. The write index never overtakes the read index.
    let count = 0
    for (const candidate of candidates) {
      const block = stable ? candidate.block : candidate
      if (block.type !== 'inline' || !block.children) continue
      const children = block.children
      const end = children.length - 2
      if (end < 1 || children[end]?.type !== 'softbreak' || !softbreaks.has(children[end])
        || children[end + 1]?.type !== 'text') continue
      blocks[count++] = { block, first: children[0], end, boundary: children[end], tail: children[end + 1] }
    }
    blocks.length = count
  })
  ruler.after('curly_attributes', 'comment_line_after_attrs', (state) => {
    const lines = state[COMMENT_ATTR_BLOCKS]
    if (!lines) return
    // Inline attributes on code or images may remove other text tokens
    // in the same pass. Verify the actual terminal pair by identity.
    // Upstream slices the array, while the fork splices it in place.
    for (const { block, first, end, boundary, tail } of lines) {
      const children = block.children
      if (children && children[0] === first && children.length <= end
        && !children.includes(boundary) && !children.includes(tail)) {
        const consumed = state[COMMENT_ATTR_LINES] ??= new WeakSet()
        consumed.add(block)
      }
    }
    state[COMMENT_ATTR_BLOCKS] = undefined
  })
}

const patchCoreRulerOrderGuard = (md, trackLines) => {
  if (!md || !md.core || !md.core.ruler) return
  if (md.__coreRulerOrderGuardPatched) return
  md.__coreRulerOrderGuardPatched = true
  const ruler = md.core.ruler

  let observingAttrs = false
  const installAttrsObserver = () => {
    observeAttributeLines(ruler)
    observingAttrs = true
  }
  const wrapMutator = (methodName) => {
    const original = ruler[methodName]
    if (typeof original !== 'function') return
    ruler[methodName] = function guardedCoreRulerMutator (...args) {
      // Read the parsed children first. A later after('inline', ...) rule
      // can move cjk_breaks immediately ahead of itself (strong-ja).
      if (methodName === 'after' && args[0] === 'inline' && ruler.__rules__) {
        for (const { name } of ruler.__rules__) {
          if (name === 'comment_delete_diagnostics' || name === 'star_comment_line_marker'
            || name === 'percent_comment_line_marker' || name === 'inline_comment_leaves') args[0] = name
        }
      }
      // Let block helpers finish preparing inline sources and protected maps.
      if (methodName === 'before' && args[0] === 'inline') {
        const filter = ruler.__rules__?.find(rule =>
          rule.name === 'comment_line_delete' || rule.name === 'comment_line_scope'
          || rule.name === 'comment_paragraph_scope')
        if (filter) args[0] = filter.name
      }
      // Keep other integrations outside the observation window.
      if (observingAttrs && args[0] === 'curly_attributes') {
        if (methodName === 'before') args[0] = 'comment_line_before_attrs'
        if (methodName === 'after') args[0] = 'comment_line_after_attrs'
      }
      const result = original.apply(this, args)
      if (trackLines && !observingAttrs && methodName === 'before' && args[1] === 'curly_attributes') {
        installAttrsObserver()
      }
      ensureCoreRuleOrder(ruler)
      return result
    }
  }

  wrapMutator('push')
  wrapMutator('after')
  wrapMutator('before')
  wrapMutator('at')
  if (trackLines && ruler.__rules__?.some(rule => rule.name === 'curly_attributes')) installAttrsObserver()
  ensureCoreRuleOrder(ruler)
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

const createEscapeMetaInlineRule = (runtime) => {
  const { starEnabled, percentEnabled } = runtime
  const checkStarts = runtime.starLineEnabled || runtime.percentLineEnabled
    || runtime.starParagraphEnabled || runtime.percentParagraphEnabled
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
    // In \\%%% the last two signs can still open a comment. With four
    // signs there is room for both the escaped pair and a fresh opener.
    const overlap = isPercentPair && pos + 2 < max && src[pos + 2] === '%'
      && (pos + 3 === max || src[pos + 3] !== '%')
    const end = escaped ? pos + (isStar || overlap ? 1 : 2) : pos
    if (!silent) {
      const token = state.push('text', '', 0)
      const prefix = '\\'.repeat(run >> 1)
      token.content = escaped ? prefix + src.slice(pos, end) : prefix
      if (escaped && (checkStarts || state.md.options.html)) {
        // A companion can also edit a standalone escape without joining it.
        token[LITERAL_MARKERS] = { text: token.content, offsets: [prefix.length] }
        state.tokens[LITERAL_MARKERS] = true
      }
    }
    state.pos = end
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

const sourceCommentMarker = (src, pos) => {
  if (src[pos] === STAR_CHAR) return STAR_CHAR
  return src.startsWith(PERCENT_MARKER, pos) ? PERCENT_MARKER : ''
}

// In line mode a pair cannot take its closer from another line. Cache
// the bounds across candidates, allowing silent link probes to backtrack.
const inlineLineLimit = (state, flags, pos, marker, max) => {
  const src = state.src
  if (flags.lineEnd === undefined || pos >= flags.lineEnd || pos < flags.lineStart) {
    const end = src.indexOf('\n', pos)
    flags.lineEnd = end < 0 ? src.length : end
    flags.lineStart = src.lastIndexOf('\n', pos) + 1
    const body = state.tokens[COMMENT_BODY_START]
    flags.lineMarker = body === undefined || (body === 1 && !flags.lineStart)
      ? '' : sourceCommentMarker(src, trimLineStartIndex(src, flags.lineStart))
  }
  if (flags.lineMarker === marker) return pos
  return Math.min(max, flags.lineEnd)
}

const createInlinePreparseRule = (runtime, { percentClass, processLiteralSegment, rejectDelete }) => {
  const {
    starInlineEnabled, percentInlineEnabled, starDeleteEnabled, percentDeleteEnabled,
    figureReferenceAutoEnabled, figureReferenceTag, figureReferenceClass,
  } = runtime
  const protectStar = runtime.starLineEnabled || runtime.starParagraphEnabled
  const protectPercent = runtime.percentLineEnabled || runtime.percentParagraphEnabled
  // The inline state owns one source and one output array, including
  // during silent probes. Cache a negative result without an allocation.
  const inspectSource = (state) => {
    const { src, tokens } = state
    const owner = tokens[COMMENT_OWNER]
    const hasStar = starInlineEnabled && owner !== STAR_CHAR && src.includes(STAR_CHAR)
    const hasPercent = percentInlineEnabled && owner !== PERCENT_MARKER && src.includes(PERCENT_MARKER)
    const hasFigureReference = figureReferenceAutoEnabled && hasFigureReferenceCandidate(src)
    if (!hasStar && !hasPercent && !hasFigureReference) return null
    return {
      hasStar, hasPercent, hasFigureReference,
      hasInlineHtml: state.md.options.html && src.includes('<'),
      getEscapesBefore: createBackslashLookup(src),
    }
  }
  return (state, silent) => {
    let sourceFlags = state.__inlinePreparseSourceFlags
    if (sourceFlags === undefined) {
      sourceFlags = inspectSource(state)
      state.__inlinePreparseSourceFlags = sourceFlags
    }
    if (!sourceFlags) return false
    const start = state.pos
    const max = state.posMax
    if (start >= max) return false
    const src = state.src
    if (sourceFlags.hasInlineHtml && isInlinePreparseInsideRawHtml(state)) return false
    const { hasStar, hasPercent, hasFigureReference, getEscapesBefore } = sourceFlags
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
      const star = hasStar && code === STAR_CHAR_CODE
      const percent = hasPercent && code === PERCENT_CHAR_CODE
        && candidateStart + 1 < max && src.charCodeAt(candidateStart + 1) === PERCENT_CHAR_CODE
      const figure = hasFigureReference && (code === 40 || code === 0xFF08)
      if ((star || percent || figure) && (!getEscapesBefore || !(getEscapesBefore(candidateStart) & 1))) {
        if (figure) {
          figureReferenceMatch = parseFigureReferenceAt(src, candidateStart, max)
          if (figureReferenceMatch) {
            markerType = 3
            break
          }
        } else {
          const marker = star ? STAR_CHAR : PERCENT_MARKER
          const from = candidateStart + marker.length
          const limit = (star ? runtime.starLineEnabled : runtime.percentLineEnabled)
            ? inlineLineLimit(state, sourceFlags, candidateStart, marker, max) : max
          commentClosePos = findInlineCommentClose(src, marker, from, limit, getEscapesBefore)
          if (commentClosePos === from) {
            const end = emptyCommentRunEnd(src, marker, from + marker.length, limit)
            if (!silent) state.pending += src.slice(start, end)
            state.pos = end
            return true
          }
          if (commentClosePos !== -1) {
            markerType = star ? 1 : 2
            break
          }
        }
      }
      // A silent skip can only accept a match at state.pos.
      if (silent || stop || (!hasStar && !hasFigureReference)) return false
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

    const marker = markerType === 1 ? STAR_CHAR : PERCENT_MARKER
    const end = commentClosePos + marker.length
    const deleteMode = markerType === 1 ? starDeleteEnabled : percentDeleteEnabled
    const renderSegment = !deleteMode && !silent
    // A deletion or a link-label probe only needs to validate raw HTML.
    // Without HTML it can advance without copying the matched substring.
    let segment
    if (renderSegment || sourceFlags.hasInlineHtml) {
      const raw = src.slice(candidateStart, end)
      const value = renderSegment && getEscapesBefore ? collapseMarkerEscapes(raw, marker) : raw
      if (renderSegment) sourceFlags.plain = value
      segment = processLiteralSegment(value, state, renderSegment, sourceFlags)
      if (segment === null) {
        if (deleteMode && !silent && rejectDelete) rejectDelete(state.tokens, marker, candidateStart, end)
        return false
      }
    }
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
      token.markup = marker
      token[COMMENT_TEXT] = sourceFlags.plain
      token.meta = token.meta || {}
      token.meta.__rendererInlineGenerated = true
      if (markerType === 1) {
        token.content = STAR_COMMENT_OPEN_TAG + segment + '</span>'
      } else {
        token.content = '<span class="' + percentClass + '">' + segment + '</span>'
      }
    } else if ((protectStar || protectPercent) && end < max) {
      // Removing a pair must not promote the following text to a line or
      // paragraph comment. A reference can still decode to indentation.
      const pos = trimLineStartIndex(src, end)
      if (pos < max && ((protectStar && src[pos] === STAR_CHAR)
        || (protectPercent && src[pos] === '%') || src[pos] === '&')) {
        const last = state.tokens[state.tokens.length - 1]
        // Spaces or the first half of %% can still join the following text.
        if (!last || isLineBreakToken(last) || (isJoinableText(last) && /^[ \t]*%?$/.test(last.content))) {
          state.push('html_inline', '', 0)
        }
      }
    }
    if (deleteMode && markerType === 1 && percentInlineEnabled && state.md.options.html && end < max
      && src[end] === '%') {
      // Do not let text_join invent a %% opener across a deleted star pair.
      const last = state.tokens[state.tokens.length - 1]
      const left = state.pending || (last && isJoinableText(last) && last.content)
      if (left && left.endsWith('%')) state.push('html_inline', '', 0)
    }

    state.pos = end
    return true
  }
}

// strong-ja can move cjk_breaks ahead of linkify and text_join after
// installation. Ruler mutations and enable/disable invalidate this cache.
const coreOrderCache = new WeakMap()
const getCoreOrder = (ruler) => {
  const key = ruler.__cache__
  const cached = key && coreOrderCache.get(key)
  if (cached) return cached
  let cjk = false
  let beforeJoin = false
  const order = { exposePairs: false, protectJoin: false, trackAttrs: false, joinText: false }
  for (const rule of ruler.__rules__ || []) {
    if (!rule.enabled) continue
    if (rule.name === 'cjk_breaks') cjk = true
    else if (rule.name === 'text_join') order.joinText = true
    else if (rule.name === 'curly_attributes') order.trackAttrs = true
    else if (rule.name === 'comment_line_before_join') beforeJoin = cjk
    else if (rule.name === 'comment_line_successors') order.protectJoin = beforeJoin
    else if (rule.name === 'inline_ruler_convert') order.exposePairs = cjk
  }
  if (key) coreOrderCache.set(key, order)
  return order
}

// The image renderer escapes the completed alt attribute. Give its text
// collector the original pair, leaving the parsed HTML tokens untouched.
const installCommentAltText = (renderer) => {
  const render = renderer?.renderInlineAsText
  if (typeof render !== 'function') return
  renderer.renderInlineAsText = function (tokens, options, env) {
    let plain
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.type !== 'html_inline' || token[COMMENT_TEXT] === undefined) continue
      if (!plain) plain = tokens.slice()
      plain[i] = Object.assign(Object.create(token), { type: 'text', content: token[COMMENT_TEXT] })
    }
    return render.call(this, plain || tokens, options, env)
  }
}

// CJK spacing treats ordinary HTML tags as transparent. Expose a complete
// pair as one visible element, with its delimiter for silent source probes.
// Direct inline.parse calls and image descriptions stay html_inline.
const exposeInlineComments = (state) => {
  if (!getCoreOrder(state.md.core.ruler).exposePairs || !state.src || !state.src.includes('\n')
    || (!state.src.includes(STAR_CHAR) && !state.src.includes(PERCENT_MARKER))) return
  for (const block of state.tokens) {
    if (!block || block.type !== 'inline' || !block.children
      || typeof block.content !== 'string' || !block.content.includes('\n')) continue
    for (const token of block.children) {
      if (!token || token.type !== 'html_inline' || !token.meta || !token.meta.__rendererInlineGenerated) continue
      token.type = INLINE_COMMENT
    }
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

const isJoinableText = (token) => token && (token.type === 'text' || token.type === 'text_special')

// Both markdown-it join rules retain the last text token of a run.
// Capture the offsets once before each merge without changing visible
// text. Only text_join also combines the host's text_special tokens.
const rememberLiteralMarkers = (tokens, joinSpecial, star, percent) => {
  let start = 0
  let length = 0
  let offsets
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token || (token.type !== 'text' && !(joinSpecial && token.type === 'text_special'))) continue
    if (!length) start = i
    const literal = token[LITERAL_MARKERS]
    const next = tokens[i + 1]
    const joinsNext = next && (next.type === 'text' || (joinSpecial && next.type === 'text_special'))
    if (!length && !joinsNext && token.type === 'text') continue
    if (literal) {
      if (!offsets) offsets = []
      for (const pos of literalOffsets(token.content, literal)) offsets.push(length + pos)
    } else if (token.type === 'text_special' && (token.info === 'entity' || token.info === 'escape')
      && ((star && token.content === STAR_CHAR) || (percent && token.content === '%'))) {
      if (!offsets) offsets = []
      offsets.push(length)
    }
    length += token.content?.length || 0
    if (joinsNext) continue
    if (offsets) {
      let text = tokens[start].content
      for (let j = start + 1; j <= i; j++) text += tokens[j].content
      token[LITERAL_MARKERS] = { text, offsets }
      offsets = undefined
    }
    length = 0
  }
}

// A companion can consume a prefix or suffix, or change text in place.
const literalOffsets = (text, { text: original, offsets }) => {
  if (text === original) return offsets
  const delta = text.length - original.length
  let shift = 0
  let suffix = original.length
  if (delta) {
    const start = delta < 0 ? original.indexOf(text) : text.indexOf(original)
    if (start >= 0) shift = delta < 0 ? -start : start
    else {
      while (suffix && original[suffix - 1] === text[suffix - 1 + delta]) suffix--
    }
  }
  const kept = []
  for (const offset of offsets) {
    const pos = offset + (offset < suffix ? shift : delta)
    if (text[pos] === original[offset]) kept.push(pos)
  }
  return kept
}

// A masked mark cannot supply either half of %%. It stays literal
// when ruby expands or a previous comment shifts the rest of the text.
const commentScanText = (text, source) => {
  const quote = text.includes(MASK_PREFIX)
  let result = ''
  let cursor = 0
  for (const pos of literalOffsets(text, source)) {
    if (pos < cursor) continue
    const part = text.slice(cursor, pos)
    result += (quote ? quoteMaskPrefix(part) : part) + (text[pos] === STAR_CHAR ? MASK_STAR : MASK_PERCENT)
    cursor = pos + 1
  }
  const tail = text.slice(cursor)
  return result + (quote ? quoteMaskPrefix(tail) : tail)
}

// At the beginning of a paragraph or after indentation, there cannot be
// a preceding backslash run. Escapes are still marked by the inline rule.
const leadingCommentMarker = (token, star, percent, trimIndent) => {
  if (!token || token.type !== 'text' || !token.content) return ''
  const { content, meta } = token
  if (meta && meta.__insideRawHtmlInline) return ''
  const pos = trimIndent ? trimLineStartIndex(content) : 0
  const marker = sourceCommentMarker(content, pos)
  if (!marker || (marker === STAR_CHAR ? !star : !percent)) return ''
  const literal = token[LITERAL_MARKERS]
  if (literal) {
    const offsets = literalOffsets(content, literal)
    if (offsets.includes(pos) || (marker === PERCENT_MARKER && offsets.includes(pos + 1))) return ''
  }
  return marker
}

// Look up the last [start, value] pair at or before this line. Protected
// intervals store an exclusive end. Deletion runs store a cumulative offset.
const lineValue = (ranges, line) => {
  let lo = 0
  let hi = ranges.length >>> 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (ranges[mid * 2] <= line) lo = mid + 1
    else hi = mid
  }
  return lo ? ranges[lo * 2 - 1] : 0
}

const isIgnoredLine = (ranges, first, line, cuts) => {
  if (!ranges || first == null) return false
  const original = first + line + (cuts ? lineValue(cuts, line) : 0)
  return original >= ranges[0] && original < lineValue(ranges, original)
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
    sourceRanges.push(token.map)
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
  return ranges
}

const isIgnoredCommentLineToken = (token) => {
  if (!token || !token.block || !token.map) return false
  if (token.type === 'code_block' || token.type === 'fence' || token.type === 'html_block') return true
  if (token.tag && (token.tag === 'code' || token.tag === 'math')) return true
  if (token.type && token.type.indexOf('math') !== -1) return true
  return false
}

// A list or note marker owns text on its own line. An empty opener can
// instead put the first paragraph on a later line. With missing maps,
// protect the first line. Blockquote prefixes belong to every quoted line.
const startsOnItemMarker = (tokens, paragraphIndex) => {
  // In "- > ★★★" the quote shares the marker line with the list item.
  let index = paragraphIndex - 1
  while (tokens[index]?.type === 'blockquote_open') index--
  const owner = tokens[index]
  if (!owner || (owner.type !== 'list_item_open' && owner.type !== 'dd_open'
    && owner.type !== 'footnote_open')) return false
  const map = tokens[paragraphIndex].map
  return !(owner.map && map && map[0] > owner.map[0])
}

// Capture ownership before companion rules can move or retag a paragraph.
// Filter literal deletions here so no inline rule sees the removed source.
const ensureCommentSourceCore = (md, runtime) => {
  const lineMode = runtime.starLineEnabled || runtime.percentLineEnabled
  const starParagraph = runtime.starParagraphEnabled && runtime.starInlineEnabled
  const percentParagraph = runtime.percentParagraphEnabled && runtime.percentInlineEnabled
  const deleteStar = runtime.starLineEnabled && runtime.starDeleteEnabled
  const deletePercent = runtime.percentLineEnabled && runtime.percentDeleteEnabled
  const deleteLines = deleteStar || deletePercent
  const bodyOnly = lineMode && !runtime.commentLineIncludeNonBody
  const starPairs = runtime.starLineEnabled && runtime.starInlineEnabled
  const percentPairs = runtime.percentLineEnabled && runtime.percentInlineEnabled
  const paragraphPairs = starParagraph || percentParagraph
  if (!deleteLines && !bodyOnly && !starPairs && !percentPairs && !paragraphPairs) return
  const checkStar = deleteStar || starPairs || starParagraph
  const checkPercent = deletePercent || percentPairs || percentParagraph
  const starSpan = !runtime.starDeleteEnabled && !runtime.starParagraphClassEnabled
  const percentSpan = !runtime.percentDeleteEnabled && !runtime.percentParagraphClassEnabled
  const name = deleteLines ? 'comment_line_delete' : lineMode ? 'comment_line_scope' : 'comment_paragraph_scope'
  md.core.ruler.before('inline', name, (state) => {
    const checkLines = lineMode && !(bodyOnly && state.inlineMode)
    if (!checkLines && !paragraphPairs) return
    const tokens = state.tokens
    let ignored
    let tableDepth = 0
    for (let i = 0; i < tokens.length; i++) {
      const block = tokens[i]
      // MultiMarkdown cells can contain entire paragraphs and nested lists.
      if (bodyOnly && block.tag === 'table') tableDepth += block.nesting
      if (block.type !== 'inline' || !block.content) continue
      const source = block.content
      const hasStar = checkStar && source.includes(STAR_CHAR)
      const hasPercent = checkPercent && source.includes(PERCENT_MARKER)
      // Reserve paragraph starts on the output array passed to inline.parse
      // before filtering lines. Entity-only input needs no literal preparse.
      if (block.children && ((starParagraph && hasStar) || (percentParagraph && hasPercent))) {
        const paragraph = tokens[i - 1]?.type === 'paragraph_open'
        const marker = sourceCommentMarker(source, 0)
        if ((marker === STAR_CHAR && starParagraph && (paragraph || starSpan))
          || (marker === PERCENT_MARKER && percentParagraph && (paragraph || percentSpan))) {
          block.children[COMMENT_OWNER] = marker
        }
      }
      if (!checkLines || tableDepth) continue
      let line = 0
      let startAt = 0
      if (bodyOnly) {
        if (tokens[i - 1]?.type !== 'paragraph_open') continue
        if (startsOnItemMarker(tokens, i - 1)) {
          startAt = source.indexOf('\n') + 1
          if (!startAt) continue
          line = 1
        }
        block[COMMENT_BODY_START] = line
      }
      if (block.children && ((starPairs && hasStar) || (percentPairs && hasPercent))) {
        block.children[COMMENT_BODY_START] = line
      }
      if (!(deleteStar && hasStar) && !(deletePercent && hasPercent)) continue
      if (isIgnoredCommentLineToken(block)) continue

      const first = block.map && block.map[0]
      let cuts
      let kept = ''
      let from = 0
      for (let start = startAt; start < source.length; line++) {
        const pos = trimLineStartIndex(source, start)
        const end = source.indexOf('\n', pos)
        const next = end === -1 ? source.length : end + 1
        if ((deleteStar && source.charCodeAt(pos) === STAR_CHAR_CODE)
          || (deletePercent && source.startsWith(PERCENT_MARKER, pos))) {
          if (ignored === undefined && first != null) ignored = collectIgnoredCommentLines(tokens)
          if (!isIgnoredLine(ignored, first, line)) {
            // One entry per run, even for a long block of editorial notes.
            if (!cuts) cuts = [line, 1]
            else if (from === start) cuts[cuts.length - 1]++
            else {
              const removed = cuts[cuts.length - 1]
              cuts.push(line - removed, removed + 1)
            }
            if (from < start) kept += source.slice(from, start)
            from = next
          }
        }
        start = next
      }
      if (!cuts) continue
      if (from < source.length) {
        kept += source.slice(from)
      } else if (kept) {
        // Drop the final separator and its hard break. Check before
        // trimming spaces: a backslash followed by a space is literal.
        let end = kept.length - 1
        if ((countBackslashesBefore(kept, end) & 1)
          && md.inline.ruler.__rules__.some(rule => rule.name === 'escape' && rule.enabled)) {
          end--
        } else {
          while (end && (kept[end - 1] === ' ' || kept[end - 1] === '\t')) end--
        }
        kept = kept.slice(0, end)
      }
      block.content = cuts[0] === 0 ? kept.slice(trimLineStartIndex(kept)) : kept
      block[COMMENT_LINE_CUTS] = cuts
    }
  })
}

const isLineBreakToken = (token, softbreaks) => {
  if (!token) return false
  const type = token.type
  if (type === 'hardbreak') return true
  if (type === 'softbreak') return !softbreaks || softbreaks.has(token)
  if (type !== 'text' || !softbreaks || softbreaks.get(token) === undefined) return false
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

// Text can contain decoded entities such as &#10;, and math_inline may
// hold formatted MathML or SVG. Neither establishes a source newline.
const countEmbeddedLineBreaks = (token) => isJoinableText(token) || token.type === 'math_inline'
  ? 0
  : countStringLineBreaks(token.content)

// A negative result means some original boundaries cannot be accounted
// for. Zero lets the line scan skip the second pass over token contents.
const countOpaqueLineBreaks = (source, tokens, softbreaks, consumedLine) => {
  const sourceBreakCount = countStringLineBreaks(source)
  if (!sourceBreakCount) return consumedLine ? -1 : 0
  let tokenBreakCount = consumedLine ? 1 : 0
  let opaque = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (isLineBreakToken(token, softbreaks)) {
      tokenBreakCount++
    } else if (token) {
      opaque += countEmbeddedLineBreaks(token)
    }
    if (tokenBreakCount + opaque > sourceBreakCount) return -1
  }
  return tokenBreakCount + opaque === sourceBreakCount ? opaque : -1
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

const deleteCommentLine = (tokens, start, end, preserveStructure) => {
  tokens.__commentLineDeleteApplied = true
  for (let i = start; i < end; i++) {
    if (!preserveStructure || !isInlineStructureToken(tokens[i])) {
      suppressInlineTokenOutput(tokens[i])
    }
  }
  const beforeIdx = start - 1
  // A noninitial range always starts after its logical break. A preceding
  // deletion may already have consumed it, in which case use the next break.
  if (beforeIdx >= 0 && !tokens[beforeIdx].hidden && tokens[beforeIdx].type !== 'footnote_space') {
    suppressInlineTokenOutput(tokens[beforeIdx])
  } else if (tokens[end] && tokens[end].type !== 'footnote_space') {
    suppressInlineTokenOutput(tokens[end])
  }
}

const applyCommentLineAction = (tokens, start, end, firstTokenIdx, star, deleteMode) => {
  // Only decoration needs the position of the last visible token.
  const endTokenIdx = deleteMode ? end - 1 : findLastVisibleTokenIndex(tokens, firstTokenIdx, end)
  const balanced = isBalancedInlineWrapperRange(tokens, firstTokenIdx, endTokenIdx + 1)
  if (deleteMode) {
    deleteCommentLine(tokens, start, end, !balanced)
    return
  }
  if (!balanced) {
    const leaf = star ? '__starLineGlobalLeaf' : '__percentLineGlobalLeaf'
    markInlineLeafWrappers(tokens, firstTokenIdx, endTokenIdx + 1, leaf)
    return
  }

  const firstToken = tokens[firstTokenIdx]
  firstToken.meta = firstToken.meta || {}
  firstToken.meta[star ? '__starLineGlobalStart' : '__percentLineGlobalStart'] = true
  const endToken = tokens[endTokenIdx]
  endToken.meta = endToken.meta || {}
  endToken.meta[star ? '__starLineGlobalEnd' : '__percentLineGlobalEnd'] = true
}

// Recover the physical line from parser offsets only when a companion
// plugin has supplied ignored intervals. Token counts alone drift after
// hidden newlines (for example, those normalized inside a code span).
const indexParsedLines = (entries, source) => {
  const starts = new Map()
  let line = 0
  let next = source ? source.indexOf('\n') : -1
  for (const entry of entries) {
    while (next !== -1 && next < entry.pos) {
      line++
      next = source.indexOf('\n', next + 1)
    }
    entry.line = line
    starts.set(entry.boundary, entry)
  }
  return starts
}

// Inspect the live text before normalizing escapes or converting any
// remaining pairs. Later text conversion can consume just one delimiter.
const hasSurvivingMarker = (tokens, marker, mode) => {
  for (const token of tokens) {
    if (!token || token.hidden || (token.meta && token.meta.__insideRawHtmlInline)) continue
    if (mode === 'inline' && token.type === 'image' && token.children) {
      if (hasSurvivingMarker(token.children, marker, mode)) return true
      continue
    }
    if (token.type !== 'text' || !token.content) continue
    const literal = token[LITERAL_MARKERS]
    const text = literal ? commentScanText(token.content, literal) : token.content
    if (text.includes(marker)) return true
  }
  return false
}

// Decoration and the fallback for plugin-supplied markers
// still need the live token boundaries after inline processing.
const markCommentLinesGlobal = (
  block, runtime, softbreaks, opaqueBreaks, ignoredLines, cuts, report, evidence, fallbackPairs,
) => {
  const tokens = block.children
  const reliable = opaqueBreaks >= 0
  const firstLine = ignoredLines && block.map ? block.map[0] : null
  const countOpaqueBreaks = opaqueBreaks > 0 || (!reliable && firstLine !== null)
  const entries = !reliable && evidence && evidence.lines
  const starts = entries && indexParsedLines(entries, firstLine !== null && block.content)
  const { starLineEnabled, percentLineEnabled, starDeleteEnabled, percentDeleteEnabled } = runtime
  // footnote-here inserts labels and backlinks after attrs. Keep both
  // generated edges out of the source line, including their separators.
  const start = tokens[0]?.type === 'footnote_anchor' && tokens[1]?.type === 'footnote_space' ? 2 : 0
  const end = tokens[tokens.length - 2]?.type === 'footnote_space' && tokens[tokens.length - 1]?.type === 'html_inline'
    ? tokens.length - 2 : tokens.length
  let line = 0
  let lineStart = start
  let needsWrappers = false
  let shifted = false
  while (lineStart < end) {
    let lineEnd = lineStart
    let opaqueLineBreakCount = 0
    while (lineEnd < end) {
      const token = tokens[lineEnd]
      if (isLineBreakToken(token, softbreaks)) break
      const observed = starts && starts.get(token)
      if (observed) {
        // A replaced break can still separate text for reporting only.
        // A merge into the break object itself needs the fallback below.
        if (!token.content?.includes(observed.marker)) break
      }
      if (countOpaqueBreaks && token) opaqueLineBreakCount += countEmbeddedLineBreaks(token)
      lineEnd++
    }
    // CJK punctuation spacing can be inserted just after the original
    // break. Only whitespace may be consumed together with that break.
    const boundary = tokens[lineEnd]
    let nextShifted = false
    if (
      softbreaks && boundary && boundary.type === 'text' && boundary.content === ''
      && lineEnd + 2 < tokens.length && softbreaks.get(boundary) === tokens[lineEnd + 2]
    ) {
      const space = tokens[lineEnd + 1]
      if (space && space.type === 'text' && BREAK_SPACING_REGEXP.test(space.content)) lineEnd++
      else nextShifted = true
    }
    const ignored = (line === 0 && block[COMMENT_BODY_START] === 1)
      || isIgnoredLine(ignoredLines, firstLine, line, cuts)
    if (!ignored) {
      const first = findFirstVisibleTokenIndex(tokens, lineStart, lineEnd)
      // A separate non-whitespace insertion can itself look like a marker.
      // Only the displaced source marker is relevant, and only for reporting.
      const displaced = shifted && first === lineStart
      const marker = leadingCommentMarker(tokens[displaced ? first + 1 : first], starLineEnabled, percentLineEnabled, true)
      if (marker) {
        const star = marker === STAR_CHAR
        const remove = star ? starDeleteEnabled : percentDeleteEnabled
        const unsafe = !reliable || displaced || opaqueLineBreakCount
        // Plugin-supplied pairs must not double-wrap a line
        // or fall back to partial deletion when the whole line was unsafe.
        if (fallbackPairs && (!remove || unsafe) && (star ? runtime.starInlineEnabled : runtime.percentInlineEnabled)) {
          for (let j = first; j < lineEnd; j++) {
            if (tokens[j]?.type === 'text' && tokens[j].content.includes(marker)) tokens[j][COMMENT_OWNER] = marker
          }
        }
        if (unsafe) {
          if (remove && report) {
            report(block, marker, 'line', reliable && !displaced ? 'opaque-multiline-token' : 'unreliable-line-boundary')
          }
        } else {
          applyCommentLineAction(tokens, lineStart, lineEnd, first, star, remove)
          if (!remove) needsWrappers = true
          else if (evidence && evidence.pairs) {
            if (!evidence.deletedLines) evidence.deletedLines = new Set()
            evidence.deletedLines.add(line)
          }
        }
      }
    }
    const parsed = starts && starts.get(boundary)
    if (parsed) starts.delete(boundary)
    line = parsed && firstLine !== null ? parsed.line : line + opaqueLineBreakCount + 1
    lineStart = lineEnd + 1
    shifted = nextShifted
  }
  if (tokens.__commentLineDeleteApplied && (start || end < tokens.length)
    && findFirstVisibleTokenIndex(tokens, start, end) < 0) {
    // With no body left, at most one space separates two generated links.
    suppressInlineTokenOutput(tokens[start ? 1 : end])
  }
  // A lost break is only evidence of a skipped deletion if the original
  // marker still occurs in the surviving text.
  if (starts && starts.size) {
    for (const entry of starts.values()) {
      if (isIgnoredLine(ignoredLines, firstLine, entry.line, cuts)) continue
      report(block, entry.marker, 'line', 'unreliable-line-boundary', hasSurvivingMarker)
    }
  }
  return needsWrappers
}

const ensureCommentLineCores = (md, runtime) => {
  if (!md || !md.core || !md.core.ruler) return
  const { starLineEnabled: markStar, percentLineEnabled: markPercent } = runtime
  const bodyOnly = !runtime.commentLineIncludeNonBody
  // Opt into separate label and backlink spacing in footnote-here.
  // Its normal text separators would merge with the source in text_join.
  if (md.renderer?.rules) md.renderer.rules.footnote_space ??= () => ' '
  const ruler = md.core.ruler
  const prepareCommentLines = (state) => {
    // Both rule names share this pass. Null means it ran without finding
    // any softbreaks to track, while undefined means it has yet to run.
    if (state[COMMENT_LINE_SOFTBREAKS] !== undefined) return
    state[COMMENT_LINE_SOFTBREAKS] = null
    if (!state.tokens || !state.tokens.length || !state.src || !state.src.includes('\n')) return
    const scanStar = markStar && state.src.indexOf(STAR_CHAR) !== -1
    const scanPercent = markPercent && state.src.indexOf(PERCENT_MARKER) !== -1
    if (!scanStar && !scanPercent) return

    const { protectJoin, trackAttrs } = getCoreOrder(ruler)
    const collectAttrs = trackAttrs && !state.inlineMode
    let softbreaks = null
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i]
      if (token.type !== 'inline' || !token.children || !token.children.length) continue
      if (bodyOnly && token[COMMENT_BODY_START] === undefined) continue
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
      if (!softbreaks) softbreaks = new WeakMap()
      // The break survives linkify and text_join, but its successor can
      // be replaced when a link splits text or a character reference joins it.
      let recheck = false
      let hasSoftbreak = false
      for (let j = 0; j < children.length; j++) {
        const child = children[j]
        if (!child || child.type !== 'softbreak') continue
        hasSoftbreak = true
        const next = children[j + 1]
        softbreaks.set(child, next || null)
        if (!recheck) {
          recheck = protectJoin || (isJoinableText(next) && (md.options.linkify || isJoinableText(children[j + 2])))
        }
      }
      if (collectAttrs && hasSoftbreak) {
        const attrBlocks = state[COMMENT_ATTR_BLOCKS] ??= []
        attrBlocks.push({ index: i, block: token })
      }
      if (recheck) {
        if (!state[COMMENT_LINE_RECHECK]) state[COMMENT_LINE_RECHECK] = { blocks: [], protectJoin }
        state[COMMENT_LINE_RECHECK].blocks.push(token)
      }
    }
    state[COMMENT_LINE_SOFTBREAKS] = softbreaks
  }

  // Capture line boundaries before cjk_breaks in either installation order.
  // The guarded tail still validates and converts the live children.
  if (markStar) ruler.after('inline', 'star_comment_line_marker', prepareCommentLines)
  if (markPercent) ruler.after('inline', 'percent_comment_line_marker', prepareCommentLines)
  // Identify separate spacing before linkify can replace the successor.
  // Keep both tokens out of text_join, including custom non-space separators.
  ruler.before('linkify', 'comment_line_before_join', (state) => {
    const recheck = state[COMMENT_LINE_RECHECK]
    if (!recheck || !recheck.protectJoin) return
    const softbreaks = state[COMMENT_LINE_SOFTBREAKS]
    for (const { children } of recheck.blocks) {
      if (!children) continue
      for (let i = 0; i < children.length; i++) {
        const token = children[i]
        if (!token || token.type !== 'text') continue
        const next = softbreaks.get(token)
        if (next === undefined) continue
        token.type = JOIN_GUARD_BREAK
        const space = children[i + 1]
        if (!token.content && space && space.type === 'text' && i + 2 < children.length
          && next === children[i + 2]) space.type = JOIN_GUARD_SPACE
      }
    }
  })
  ruler.after('text_join', 'comment_line_successors', (state) => {
    const recheck = state[COMMENT_LINE_RECHECK]
    if (!recheck) return
    const softbreaks = state[COMMENT_LINE_SOFTBREAKS]
    // A later core rule can rebuild entire blocks as well as their children.
    const blocks = recheck.protectJoin ? state.tokens : recheck.blocks
    for (const { type, children } of blocks) {
      if (type !== 'inline' || !children) continue
      for (let i = 0; i < children.length; i++) {
        const token = children[i]
        if (!token) continue
        if (token.type === JOIN_GUARD_SPACE) {
          token.type = 'text'
          continue
        }
        if (token.type === JOIN_GUARD_BREAK) {
          token.type = 'text'
          const space = children[i + 1]
          if (space && space.type === JOIN_GUARD_SPACE && softbreaks.has(token)) {
            softbreaks.set(token, children[i + 2])
          }
          continue
        }
        if (token.type !== 'softbreak') continue
        // Never promote a replacement break or infer a boundary from text.
        const previous = softbreaks.get(token)
        if (previous && previous !== children[i + 1]) softbreaks.set(token, children[i + 1])
      }
    }
  })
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
          if (children.__deleteCommentParagraph) {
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

// Source angles are masked before conversion. The only tags here are our
// ruby and span tags, whose class attributes have already been escaped.
const escapeInlineHtml = (value) => {
  let out = ''
  let start = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i)
    if (ch === 60) { // '<'
      const end = value.indexOf('>', i + 1)
      if (end !== -1) i = end
    } else if (ch === 38 || ch === 34) { // '&' or '"'
      if (start < i) out += value.slice(start, i)
      out += ch === 38 ? '&amp;' : '&quot;'
      start = i + 1
    }
  }
  return start ? out + value.slice(start) : value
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
const convertInlineCommentSegment = (text, marker, openTag, protectPercentJoin = false) => {
  let pos = text.indexOf(marker)
  if (pos === -1) return text
  const width = marker.length
  const lookup = createBackslashLookup(text)
  let open = -1
  let cursor = 0
  let rebuilt = ''
  while (pos !== -1) {
    if (lookup && (lookup(pos) & 1)) {
      pos = text.indexOf(marker, pos + 1)
      continue
    }
    if (open === -1) {
      open = pos
    } else if (pos === open + width) {
      open = -1
      pos = text.indexOf(marker, emptyCommentRunEnd(text, marker, pos + width, text.length))
      continue
    } else {
      const escapes = lookup ? lookup(open) : 0
      rebuilt += text.slice(cursor, open - escapes)
      if (escapes) rebuilt += '\\'.repeat(escapes >> 1)
      cursor = pos + width
      if (openTag) {
        rebuilt += openTag + text.slice(open, cursor) + '</span>'
      } else if (protectPercentJoin && text[cursor] === '%') {
        // Keep a following % separate until the percent scan finishes.
        // Source angles are masked and no generated tag contains <>.
        rebuilt += '<>'
      }
      open = -1
    }
    pos = text.indexOf(marker, pos + width)
  }
  const result = cursor ? rebuilt + text.slice(cursor) : text
  return lookup ? collapseMarkerEscapes(result, marker) : result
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

const prepareCommentParagraph = (state, index, children, runtime, report) => {
  const first = findFirstVisibleTokenIndex(children)
  const marker = leadingCommentMarker(
    children[first], runtime.starParagraphEnabled, runtime.percentParagraphEnabled, false,
  )
  if (!marker) return ''
  const star = marker === STAR_CHAR
  const remove = star ? runtime.starDeleteEnabled : runtime.percentDeleteEnabled
  const className = star ? runtime.starParagraphClass : runtime.percentParagraphClass
  // Only an actual paragraph can be removed or given a class. Headings
  // and renderInline still need escape, ruby and figure processing.
  const open = state.tokens[index - 1]
  if ((remove || className) && open?.type !== 'paragraph_open') return ''
  children[COMMENT_OWNER] = marker
  if (!remove && !className) return marker
  if (remove) {
    if (!isBalancedInlineWrapperRange(children, 0, children.length)) {
      if (report) report(state.tokens[index], marker, 'paragraph', 'unbalanced-paragraph')
      return ''
    }
    children.__deleteCommentParagraph = true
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
  const maskedPercentTag = quoteMaskPrefix(percentOpenTag)
  const figureReferenceManualStrongTag = figureReferenceManualTagFromMarker ? 'b' : figureReferenceTag
  const figureReferenceManualEmphasisTag = figureReferenceManualTagFromMarker ? 'i' : figureReferenceTag
  const paragraphMode = starParagraphEnabled || percentParagraphEnabled
  const starFallback = htmlEnabled && starInlineEnabled
  const percentFallback = htmlEnabled && percentInlineEnabled

  // With HTML off, inline-only deletion finishes in preparse. There
  // are no generated spans to restore and no HTML failures to report.
  if (!htmlEnabled && !paragraphMode && !starLineEnabled && !percentLineEnabled
    && !rubyEnabled && !figureReferenceManualEnabled
    && (!starInlineEnabled || starDeleteEnabled) && (!percentInlineEnabled || percentDeleteEnabled)) {
    return () => {}
  }

  return (state, report) => {
    const tokens = state.tokens
    if (!tokens || !tokens.length) return
    const softbreaks = state[COMMENT_LINE_SOFTBREAKS]
    let ignoredLines

    for (let i = 0; i < tokens.length; i++) {
      const blockToken = tokens[i]
      if (!blockToken || blockToken.type !== 'inline') continue
      const evidence = report && blockToken[DELETE_EVIDENCE]
      // Release all parser references without changing the block's shape again.
      if (evidence) blockToken[DELETE_EVIDENCE] = undefined
      const children = blockToken.children
      const cuts = blockToken[COMMENT_LINE_CUTS]
      if (cuts) blockToken[COMMENT_LINE_CUTS] = undefined
      if (!children || !children.length
        || (cuts && children.length === 1 && children[0].type === 'text' && children[0].content === '')) {
        if (cuts && children && tokens[i - 1] && tokens[i - 1].type === 'paragraph_open') {
          children.__hideCommentParagraph = true
          state[PARAGRAPH_WRAPPER_ADJUST_NEEDED] = true
        }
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
          if (token.type === INLINE_COMMENT) {
            if (token.markup === STAR_CHAR) blockHasStar = true
            if (token.markup === PERCENT_MARKER) blockHasPercent = true
          } else if (token.type === 'text' && typeof token.content === 'string') {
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
      // Deleting the first line cannot promote a later marker of the
      // other kind into an instruction to delete the entire paragraph.
      if (paragraphMode && blockHasCommentMarker && !(cuts && cuts[0] === 0)) {
        wrapParagraph = prepareCommentParagraph(state, i, children, runtime, report)
        if (children.__deleteCommentParagraph) continue
      }

      if (htmlEnabled && !(onlyChild && onlyChild.type === 'text')) {
        ensureInlineHtmlContext(children, blockHasRuby)
      }
      const markStarLine = starLineEnabled && blockHasStar
      const markPercentLine = percentLineEnabled && blockHasPercent
      const lineCandidate = (markStarLine || markPercentLine)
        && (runtime.commentLineIncludeNonBody || blockToken[COMMENT_BODY_START] !== undefined)
        && !isIgnoredCommentLineToken(blockToken)
      let wrapLines = false
      if (lineCandidate) {
        const consumedLine = state[COMMENT_ATTR_LINES]?.has(blockToken)
        const opaqueBreaks = countOpaqueLineBreaks(blockContent, children, softbreaks, consumedLine)
        // Use the live block maps, including any updated by earlier core rules.
        const reportLines = report && ((markStarLine && starDeleteEnabled) || (markPercentLine && percentDeleteEnabled))
        // Even with diagnostics off, reserve a recognized unsafe line
        // against the html:true text fallback. Never partially delete it.
        const fallbackPairs = (markStarLine && starFallback) || (markPercentLine && percentFallback)
        if (opaqueBreaks >= 0 || reportLines || fallbackPairs) {
          if (ignoredLines === undefined && blockToken.map) ignoredLines = collectIgnoredCommentLines(tokens)
          wrapLines = markCommentLinesGlobal(
            blockToken, runtime, softbreaks, opaqueBreaks, ignoredLines, cuts,
            reportLines ? report : null, evidence, fallbackPairs,
          )
        }
      }
      if (evidence && evidence.pairs) reportSkippedPairs(report, blockToken, evidence, hasSurvivingMarker)
      if (blockHasManualFigureReference) {
        convertManualFigureReferences(
          children,
          figureReferenceClass,
          figureReferenceManualStrongTag,
          figureReferenceManualEmphasisTag,
        )
        if (!blockHasStar && !blockHasPercent && !blockHasRuby) continue
      }

      const scanStar = starFallback && children[COMMENT_OWNER] !== STAR_CHAR
      const scanPercent = percentFallback && children[COMMENT_OWNER] !== PERCENT_MARKER
      for (let j = 0; j < children.length; j++) {
        const token = children[j]
        if (!token) continue
        // Restore live children even when a core rule cloned the tokens.
        if (token.type === INLINE_COMMENT && token.meta && token.meta.__rendererInlineGenerated) {
          token.type = 'html_inline'
          continue
        }
        const literal = token[LITERAL_MARKERS]
        if (literal) token[LITERAL_MARKERS] = undefined
        if (token.hidden) continue
        if (token.type === 'text') {
          let content = token.content
          if (typeof content !== 'string') {
            content = content == null ? '' : String(content)
          }
          if (htmlEnabled && token.meta && token.meta.__insideRawHtmlInline) {
            continue
          }
          const hasRubyMarker = rubyEnabled && content.indexOf(RUBY_MARK_CHAR) !== -1
          const hasStarMarker = scanStar && token[COMMENT_OWNER] !== STAR_CHAR && content.includes(STAR_CHAR)
          const hasPercentMarker = scanPercent && token[COMMENT_OWNER] !== PERCENT_MARKER && content.includes(PERCENT_MARKER)
          if (!hasRubyMarker && !hasStarMarker && !hasPercentMarker) continue
          const masked = literal && (hasStarMarker || hasPercentMarker)
          if (masked) content = commentScanText(content, literal)
          const rawAngles = content.includes('<') || content.includes('>')
          const needsEscape = content.includes('&') || content.includes('"')
          let rebuilt = rawAngles ? maskRawHtmlAngles(content) : content
          let emitHtml = rawAngles || needsEscape

          if (hasRubyMarker) {
            if (!htmlEnabled && rawAngles) rebuilt = restoreMaskedRubyTags(rebuilt)
            const hasRubyWrapper = htmlEnabled && detectRubyWrapper(children, j)
            const insidePairedRuby = !!(token.meta && token.meta.__pairedRubyHtmlDepth)
            if (!insidePairedRuby || hasRubyWrapper) {
              const converted = convertRubyKnown(rebuilt, hasRubyWrapper)
              if (converted !== rebuilt) emitHtml = true
              rebuilt = converted
            }
          }
          if (hasStarMarker) {
            const converted = convertInlineCommentSegment(rebuilt, STAR_CHAR, starOpenTag, hasPercentMarker)
            if (converted !== rebuilt) emitHtml = true
            rebuilt = converted
          }
          if (hasPercentMarker) {
            const converted = convertInlineCommentSegment(rebuilt, PERCENT_MARKER, masked ? maskedPercentTag : percentOpenTag)
            if (converted !== rebuilt) emitHtml = true
            rebuilt = hasStarMarker && starDeleteEnabled ? converted.replace(/<>/g, '') : converted
          }
          if (masked && rebuilt === content) continue
          if (masked) rebuilt = rebuilt.replace(/\uFDD0[\uFDD0-\uFDD2]/g, unmaskMarker)
          if (needsEscape) rebuilt = escapeInlineHtml(rebuilt)
          if (rawAngles) rebuilt = restoreRawHtmlAngles(rebuilt)
          if (emitHtml) {
            token.type = 'html_inline'
            token.tag = ''
            token.nesting = 0
            token.meta = token.meta || {}
            token.meta.__rendererInlineGenerated = true
          }
          if (rebuilt !== token.content) token.content = rebuilt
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
    if (runtime.commentDeleteDiagnostics) {
      runWithDeleteDiagnostics(state, runners[key], runtime.commentDeleteDiagnostics)
    } else runners[key](state)
  }
}

function rendererInlineText (md, option = {}) {
  if (md.__rendererInlineTextInstalled) return
  const opt = normalizeSharedOptions(option)
  const runtime = createRuntimePlan(opt)
  if (!runtime.anyEnabled && !opt.commentDeleteDiagnostics) {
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
    patchCoreRulerOrderGuard(md, starLineEnabled || percentLineEnabled)
  }

  const processLiteralSegment = inlineCommentPreparseEnabled ? createLiteralSegmentProcessor(md, escapeHtml) : null
  if (markerEnabled) ensureCommentSourceCore(md, runtime)
  if (starLineEnabled || percentLineEnabled) {
    ensureCommentLineCores(md, runtime)
  }
  if ((runtime.starInlineEnabled && !starDeleteEnabled) || (runtime.percentInlineEnabled && !percentDeleteEnabled)) {
    installCommentAltText(md.renderer)
    md.core.ruler.after('inline', 'inline_comment_leaves', exposeInlineComments)
  }
  if (needsParagraphSupport) {
    ensureParagraphWrapperCore(md)
  }
  if (markerEnabled) {
    md.inline.ruler2.before('fragments_join', 'comment_escape_positions', (state) => {
      if (!state.tokens[LITERAL_MARKERS] || state.tokens.length < 2) return
      if (state.md.inline.ruler2.__rules__.some(rule => rule.name === 'fragments_join' && rule.enabled)) {
        rememberLiteralMarkers(state.tokens, false)
      }
    })
    md.core.ruler.before('text_join', 'comment_entities', (state) => {
      if ((!state.src?.includes('&') && !state.src?.includes('\\')) || !getCoreOrder(state.md.core.ruler).joinText) return
      const html = state.md.options.html
      const star = starLineEnabled || starParagraphEnabled || (html && runtime.starInlineEnabled)
      const percent = percentLineEnabled || percentParagraphEnabled || (html && runtime.percentInlineEnabled)
      if (!star && !percent) return
      for (const block of state.tokens) {
        if (block.type !== 'inline' || !block.children) continue
        if (block.children.length === 1 && block.children[0]?.type === 'text') continue
        if (block.content?.includes('&') || block.content?.includes('\\')) {
          rememberLiteralMarkers(block.children, true, star, percent)
        }
      }
    })
    md.inline.ruler.before(
      'escape',
      'star_percent_escape_meta',
      createEscapeMetaInlineRule(runtime),
    )
  }
  const rejectDelete = opt.commentDeleteDiagnostics
    ? installDeleteTracker(md, runtime, isInlinePreparseInsideRawHtml)
    : null
  if (inlinePreparseEnabled) {
    // Preserve the existing rule name as a compatibility anchor even though
    // the shared preparse now also recognizes figure references.
    md.inline.ruler.before('text', 'star_percent_comment_preparse', createInlinePreparseRule(runtime, {
      rejectDelete,
      percentClass,
      processLiteralSegment,
    }))
  }

  if (coreTransformEnabled) {
    safeCoreRule(md, 'inline_ruler_convert', convertInlineTokens(runtime, percentClass))
  } else if (opt.commentDeleteDiagnostics) {
    // Even an empty configuration must clear results in a reused env.
    md.core.ruler.after('inline', 'comment_delete_diagnostics', (state) => {
      if (state.env) state.env.rendererInlineTextDiagnostics = []
    })
  }
  md.__rendererInlineTextInstalled = true
}

export default rendererInlineText
