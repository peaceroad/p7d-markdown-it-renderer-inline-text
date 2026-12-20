import { PERCENT_MARKER, STAR_CHAR } from './shared-runtime.js'

export class CommentDeleteError extends Error {
  constructor (diagnostics) {
    super('Comment deletion skipped because the marked content could not be isolated safely.')
    this.name = 'CommentDeleteError'
    this.code = 'ERR_COMMENT_DELETE_SKIPPED'
    this.diagnostics = diagnostics
  }
}

// Only expose a copy of the containing block's line range. Plugin-supplied
// maps can be absent or carry extra fields. Never retain tokens or source.
const copyMap = (map) => {
  if (!Array.isArray(map)) return null
  const [start, end] = map
  return Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) && end > start
    ? [start, end]
    : null
}

export const runWithDeleteDiagnostics = (state, run, policy) => {
  const diagnostics = []
  // Each marker has one deletion policy per block. Check surviving output
  // at most once per marker, even if many boundaries were lost together.
  let starBlock
  let percentBlock
  run(state, (block, symbol, mode, reason, survives) => {
    const star = symbol === STAR_CHAR
    if (block === (star ? starBlock : percentBlock)) return
    if (star) starBlock = block
    else percentBlock = block
    if (survives && !survives(block.children, symbol, mode)) return
    const marker = star ? 'star' : 'percent'
    diagnostics.push({ type: 'comment-delete-skipped', marker, mode, reason, map: copyMap(block.map) })
  })
  if (state.env) state.env.rendererInlineTextDiagnostics = diagnostics
  if (policy === 'strict' && diagnostics.length) throw new CommentDeleteError(diagnostics)
}

export const DELETE_EVIDENCE = Symbol('commentDeleteEvidence')

// Only observe real parser visits after a break. The input offset remains
// accurate even after code spans have normalized embedded newlines to spaces.
// Do not infer starts from the source alone (code, escapes and raw text).
const installLineObserver = (md, star, percent, insideRawHtml, stage) => {
  md.inline.ruler.before('text', 'comment_delete_line_start', (state, silent) => {
    if (silent || !state.pos || state.pending) return false
    const tokens = state.tokens
    const boundary = tokens[tokens.length - 1]
    if (!boundary || (boundary.type !== 'softbreak' && boundary.type !== 'hardbreak')) return false
    const { src, pos } = state
    const marker = star && src[pos] === STAR_CHAR ? STAR_CHAR
      : percent && src.startsWith(PERCENT_MARKER, pos) ? PERCENT_MARKER : ''
    // A character reference can supply either half of a percent pair.
    if (!marker && src[pos] !== '&' && !(percent && src.startsWith('%&', pos))) return false
    const record = stage(tokens)
    if (!record.lines) {
      record.lines = []
      record.hasHtml = md.options.html && src.includes('<')
    }
    if (!record.hasHtml || !insideRawHtml(state)) {
      record.lines.push({ boundary, marker, pos })
      if (!marker) record.checkEntities = true
    }
    return false
  })
}

// For a complete merge after text_join, remember what the host actually
// decoded. Do not interpret Markdown entities with a separate parser.
const textContent = (token) => token && (token.type === 'text' || token.type === 'text_special')
  ? token.content : ''

const resolveEntityStarts = (entries, children, star, percent) => {
  let index = 0
  for (const entry of entries) {
    if (entry.marker) continue
    index = children.indexOf(entry.boundary, index)
    if (index < 0) break
    const first = textContent(children[index + 1])
    if (star && first[0] === STAR_CHAR) entry.marker = STAR_CHAR
    if (percent && first[0] === '%' && (first[1] === '%' || (first.length === 1 && textContent(children[index + 2])[0] === '%'))) {
      entry.marker = PERCENT_MARKER
    }
  }
}

// An image has a separate inline parse and coordinate space. Keep the
// outer image token so its suppression also covers nested descriptions.
const collectImagePairs = (pending, children, pairs, outer) => {
  for (const token of children) {
    if (!token || token.type !== 'image' || !token.children) continue
    const nested = pending.get(token.children)
    if (nested) pending.delete(token.children)
    if (nested && nested.pairs) {
      if (!pairs) pairs = []
      for (const pair of nested.pairs) {
        pair.image = outer || token
        pairs.push(pair)
      }
    }
    pairs = collectImagePairs(pending, token.children, pairs, outer || token)
  }
  return pairs
}

export const installDeleteTracker = (md, runtime, insideRawHtml) => {
  const star = runtime.starLineEnabled && runtime.starDeleteEnabled
  const percent = runtime.percentLineEnabled && runtime.percentDeleteEnabled
  const inline = (runtime.starInlineEnabled && runtime.starDeleteEnabled)
    || (runtime.percentInlineEnabled && runtime.percentDeleteEnabled)
  if (!star && !percent && !inline) return null
  // Safe inline pairs and unmarked prose do not need a staging table.
  // Only weak array keys span the two parser phases, never a shared env.
  let pending
  const stage = (children) => {
    if (!pending) pending = new WeakMap()
    let record = pending.get(children)
    if (!record) {
      record = { lines: null, pairs: null }
      pending.set(children, record)
    }
    return record
  }
  if (star || percent) installLineObserver(md, star, percent, insideRawHtml, stage)
  md.core.ruler.after('inline', 'comment_delete_diagnostics', (state) => {
    if (!pending) return
    const checkImages = inline && state.md.options.html
    for (const block of state.tokens) {
      if (block.type !== 'inline' || !block.children) continue
      const record = pending.get(block.children)
      if (record) pending.delete(block.children)
      const lines = record && record.lines
      if (lines && record.checkEntities) resolveEntityStarts(lines, block.children, star, percent)
      let pairs = record && record.pairs
      if (checkImages && block.content && block.content.includes('![')) {
        pairs = collectImagePairs(pending, block.children, pairs)
      }
      // Keep the evidence on the block until the tail pass. A shallow copy
      // of the block retains it, without making copied breaks trustworthy.
      if (!pairs && !(lines && lines.length)) continue
      const evidence = record || { lines: null }
      evidence.pairs = pairs
      block[DELETE_EVIDENCE] = evidence
    }
  })
  if (!inline) return null
  return (children, marker, start, end) => {
    const record = stage(children)
    if (!record.pairs) record.pairs = []
    const pairs = record.pairs
    // A rejected opener leaves its closer available to the parser. Do not
    // count a retry at that same closer as a second, overlapping deletion.
    const last = pairs[pairs.length - 1]
    if (last && last.marker === marker && start < last.end) return
    pairs.push({ marker, start, end })
  }
}

// An enclosing line deletion can cover a rejected pair. Only resolve
// source offsets in this mixed case, after line boundaries were verified.
export const reportSkippedPairs = (report, block, { pairs, deletedLines }, survives) => {
  const source = block.content
  let line = 0
  let next = deletedLines ? source.indexOf('\n') : -1
  for (const { marker, start, end, image } of pairs) {
    if (image) {
      if (image.hidden) continue
    } else if (deletedLines) {
      while (next !== -1 && next < start) {
        line++
        next = source.indexOf('\n', next + 1)
      }
      let pos = next
      let covered = deletedLines.has(line)
      for (let i = line + 1; covered && pos !== -1 && pos < end; i++) {
        covered = deletedLines.has(i)
        pos = source.indexOf('\n', pos + 1)
      }
      if (covered) continue
    }
    // A spanning pair can lose both delimiters while its middle survives.
    report(block, marker, 'inline', 'unsafe-inline-html', deletedLines ? null : survives)
  }
}
