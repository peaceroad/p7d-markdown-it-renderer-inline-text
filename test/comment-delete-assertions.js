import assert from 'node:assert/strict'
import { lateCommentMarkers } from './late-comment-markers.js'
import { CommentDeleteError } from '../index.js'
import { DELETE_EVIDENCE } from '../src/comment-delete-diagnostics.js'
import { normalizeOptions, createRuntimePlan } from '../src/analyzer.js'

const issue = (marker, mode, reason, map) => ({
  type: 'comment-delete-skipped', marker, mode, reason, map,
})

// Model a renderer that stores formatted output in math_inline. The
// serialized expression is identical for single- and multiline source.
const mathML = '<math>\n  <mi>x</mi>\n</math>'
const formattedMath = (md) => {
  md.inline.ruler.before('text', 'math_inline', (state, silent) => {
    if (state.src[state.pos] !== '$') return false
    const end = state.src.indexOf('$', state.pos + 1)
    if (end < 0 || end >= state.posMax) return false
    if (!silent) {
      const token = state.push('math_inline', 'math', 0)
      token.markup = '$'
      token.content = mathML
    }
    state.pos = end + 1
    return true
  })
  md.renderer.rules.math_inline = (tokens, idx) => tokens[idx].content
}

export const runCommentDeleteAssertions = ({ mdit, cjkBreaks, mdRendererInlineText }) => {
  const star = { starComment: true, starCommentDelete: true }
  const percent = { percentComment: true, percentCommentDelete: true }
  const lines = { ...star, ...percent, starCommentLine: true, percentCommentLine: true }
  const create = (options, commentDeleteDiagnostics = true, html = true) =>
    mdit({ html }).use(mdRendererInlineText, { ...options, commentDeleteDiagnostics })
  const createLate = (...args) => create(...args).use(lateCommentMarkers)
  const code = '@★`非公開\n情報`注記\n本文'
  const codeHtml = '<p>★<code>非公開 情報</code>注記\n本文</p>\n'
  const codeIssue = issue('star', 'line', 'unreliable-line-boundary', [0, 3])

  // A rejected late line must stay intact even if it contains a pair.
  for (const [marker, name] of [['★', 'star'], ['%%', 'percent']]) {
    const src = '@' + marker + '公開' + marker + '末\n`a\nb`'
    const expected = mdit({ html: true }).render(src.slice(1))
    const env = {}
    assert.equal(createLate(lines, false).render(src, env), expected)
    assert.equal(createLate(lines).render(src, env), expected)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [issue(name, 'line', 'unreliable-line-boundary', [0, 3])])
    assert.throws(() => createLate(lines, 'strict').render(src), CommentDeleteError)
  }

  // A decoded newline never introduces a physical comment line.
  for (const marker of ['★', '%%']) {
    const name = marker === '★' ? 'star' : 'percent'
    const preview = create(lines)
    const strict = create(lines, 'strict')
    const env = {}
    const src = marker + '`非公開\n本文`\n末尾&#10;'
    assert.equal(preview.render(src, env), '<p>本文`\n末尾\n</p>\n')
    assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    assert.equal(strict.render(src), '<p>本文`\n末尾\n</p>\n')
    assert.equal(strict.render(marker + '非公開\n前&#xA;' + marker + '公開'), '<p>前\n' + marker + '公開</p>\n')
    const entity = name === 'star' ? '&#9733;' : '&#37;&#37;'
    assert.equal(strict.render(marker + '非公開\n一\n\n' + entity + '公開\n二'), '<p>一</p>\n<p>' + marker + '公開\n二</p>\n')
  }

  for (const cjk of [false, true]) {
    const createMath = (options, policy) => {
      const md = mdit({ html: true })
      if (cjk) md.use(cjkBreaks, { either: true, spaceAfterPunctuation: 'half' }).use(formattedMath)
      md.use(mdRendererInlineText, { ...options, commentDeleteDiagnostics: policy })
      if (!cjk) md.use(formattedMath)
      return md
    }
    const preview = createMath(lines, true)
    const strict = createMath(lines, 'strict').use(lateCommentMarkers)
    const fragments = createMath({ ...lines, commentLineIncludeNonBody: true }, 'strict')
    const decorate = createMath({
      ...lines, commentLineIncludeNonBody: true, starCommentDelete: false, percentCommentDelete: false,
    }, false)
    for (const [marker, name] of [['★', 'star'], ['%%', 'percent']]) {
      const env = {}
      const note = marker + '非公開'
      assert.equal(strict.render(note + '\n本文 $x$', env), '<p>本文 ' + mathML + '</p>\n')
      assert.equal(fragments.renderInline('本文 $x$\n' + note, env), '本文 ' + mathML)
      assert.equal(fragments.renderInline(note + '$x$\n本文', env), '本文')
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      assert.equal(decorate.renderInline(note + '$x$\n本文'),
        '<span class="' + name + '-comment">' + note + mathML + '</span>' + (cjk ? '' : '\n') + '本文')

      // Neither formatted output nor hidden source newlines affect deletion.
      for (const formula of ['$x+\ny$', '$x+\ny+\nz$']) {
        const src = note + '\n本文 ' + formula
        assert.equal(preview.render(src, env), '<p>本文 ' + mathML + '</p>\n')
        assert.deepEqual(env.rendererInlineTextDiagnostics, [])
        assert.equal(strict.render(src), '<p>本文 ' + mathML + '</p>\n')
        assert.throws(() => strict.render('@' + src), CommentDeleteError)
      }
      assert.equal(strict.render(note + ' $x+\ny$\n本文'), '<p>y$' + (cjk ? '' : '\n') + '本文</p>\n')
      assert.equal(strict.render('本文 $x+\n' + note + '\ny$'), '<p>本文 ' + mathML + '</p>\n')
      assert.equal(strict.render('本文 $' + note + '$'), '<p>本文 ' + mathML + '</p>\n')
    }
  }

  // Disabled diagnostics leave caller-owned data untouched. A typo must
  // never silently downgrade a publishing check.
  assert.equal(normalizeOptions().commentDeleteDiagnostics, false)
  for (const invalid of ['true', 'false', 'strcit', 1, null, {}]) {
    assert.throws(() => create(lines, invalid), { name: 'TypeError', message: /commentDeleteDiagnostics/ })
  }
  const strictOptions = normalizeOptions({ ...lines, commentDeleteDiagnostics: 'strict' })
  assert.equal(createRuntimePlan(strictOptions).inlineProfileMask, createRuntimePlan(lines).inlineProfileMask)
  for (const options of [lines, { ...lines, commentDeleteDiagnostics: false }]) {
    const env = { rendererInlineTextDiagnostics: 'untouched' }
    const md = mdit().use(mdRendererInlineText, options).use(lateCommentMarkers)
    assert.equal(md.render(code, env), codeHtml)
    assert.deepEqual(env, { rendererInlineTextDiagnostics: 'untouched' })
  }

  for (const html of [true, false]) {
    const md = createLate(lines, true, html)
    const env = { unrelated: 123 }
    assert.equal(md.render(code, env), codeHtml)
    assert.deepEqual(env, { unrelated: 123, rendererInlineTextDiagnostics: [codeIssue] })
    const first = env.rendererInlineTextDiagnostics
    assert.equal(md.render('', env), '')
    assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    assert.deepEqual(first, [codeIssue])
    assert.equal(md.render('★削除\n本文  \n%%削除', env), '<p>本文</p>\n')
    assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    const blocks = md.parse('前文\n★削除\n\n' + code + '\n@%%追記', env)
    for (const block of blocks) {
      if (block.type === 'inline') assert.equal(block[DELETE_EVIDENCE], undefined)
    }
    assert.deepEqual(env.rendererInlineTextDiagnostics, [
      issue('star', 'line', 'unreliable-line-boundary', [3, 7]),
      issue('percent', 'line', 'unreliable-line-boundary', [3, 7]),
    ])
    const strict = mdit({ html }).use(mdRendererInlineText, strictOptions)
    for (const src of [
      '文中★公開\n文中%%公開\n`a\nb`',
      '\\★公開\n\\%%公開\n`a\nb`',
      'あ`a\n★削除\n%%削除`',
      'あ`a\nb`\n[★公開](url)\n**%%公開**',
      '~~~\n★code\n%%code\n~~~',
    ]) {
      strict.render(src, env)
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    }
    assert.equal(strict.render('★[非公開\n本文](url)'), '<p>本文](url)</p>\n')
  }

  // Opaque tokens prevent editing only their own logical line.
  const tag = '@%%<span\nclass="note">非公開</span>'
  const env = {}
  assert.equal(createLate(lines).render(tag + '\n本文\n★削除', env),
    '<p>%%<span\nclass="note">非公開</span>\n本文</p>\n')
  assert.deepEqual(env.rendererInlineTextDiagnostics, [
    issue('percent', 'line', 'opaque-multiline-token', [0, 4]),
  ])
  create(lines, 'strict').render('a<script>\n★公開\n%%公開\n</script> `a\nb`', env)
  assert.deepEqual(env.rendererInlineTextDiagnostics, [])

  // Collect every affected block, stop before the renderer and keep no
  // references to the original source, mutable token maps or a reused env.
  {
    const md = createLate({ ...lines, commentLineIncludeNonBody: true }, 'strict')
    const source = code + '\n\n' + tag
    const expected = [codeIssue, issue('percent', 'line', 'opaque-multiline-token', [4, 6])]
    let previous
    md.renderer.render = () => assert.fail('strict mode must stop before rendering')
    assert.throws(() => md.render(source, env), (error) => {
      assert.ok(error instanceof CommentDeleteError)
      assert.equal(error.name, 'CommentDeleteError')
      assert.equal(error.code, 'ERR_COMMENT_DELETE_SKIPPED')
      assert.deepEqual(error.diagnostics, expected)
      assert.equal(error.diagnostics, env.rendererInlineTextDiagnostics)
      assert.doesNotMatch(error.message + JSON.stringify(error), /非公開|class=|本文/)
      previous = error
      return true
    })
    md.parse('★削除\n本文', env)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    assert.deepEqual(previous.diagnostics, expected)
    for (const method of ['parse', 'parseInline', 'renderInline']) {
      assert.throws(() => md[method](code, {}), CommentDeleteError)
    }
    assert.throws(() => md.render(code), CommentDeleteError)
    const tokens = createLate(lines).parse(code, env)
    tokens.find((t) => t.type === 'inline').map[0] = 99
    assert.deepEqual(env.rendererInlineTextDiagnostics, [codeIssue])
    const repeated = createLate(lines)
    repeated.core.ruler.push('remove_map', (state) => {
      for (const token of state.tokens) if (token.type === 'inline') token.map = null
    })
    repeated.render('@★a\n@★b\n`c\nd`\n\n' + code, env)
    const noMap = issue('star', 'line', 'unreliable-line-boundary', null)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [noMap, noMap])
  }

  for (const [marker, name, options, paragraphKey] of [
    ['★', 'star', star, 'starCommentParagraph'],
    ['%%', 'percent', percent, 'percentCommentParagraph'],
  ]) {
    const unsafe = marker + '<b>非公開' + marker + '本文</b>'
    const md = create(options)
    md.set({ linkify: true })
    for (const src of [unsafe, '<b>' + marker + '非公開</b>' + marker, '[' + unsafe + '](url)',
      '![' + unsafe + '](url)', unsafe + ' https://example.org']) {
      assert.equal(md.renderInline(src, env), mdit({ html: true, linkify: true }).renderInline(src))
      assert.deepEqual(env.rendererInlineTextDiagnostics, [issue(name, 'inline', 'unsafe-inline-html', [0, 1])])
    }
    const strict = create(options, 'strict')
    assert.throws(() => strict.renderInline(unsafe), CommentDeleteError)
    // A literal entity cannot absorb a rejected opener. The real unsafe
    // pair must still be reported even when its closer is in raw HTML.
    const entity = name === 'star' ? '&#9733;' : '&percnt;&percnt;'
    const raw = '<script>非公開' + marker + '</script>'
    assert.equal(md.renderInline(entity + '注' + marker + raw, env), marker + '注' + marker + raw)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [issue(name, 'inline', 'unsafe-inline-html', [0, 1])])
    assert.throws(() => strict.renderInline(entity + '注' + marker + raw), CommentDeleteError)
    assert.equal(strict.renderInline(marker + '<b>非公開</b>' + marker), '')
    assert.equal(create(options, 'strict', false).renderInline(unsafe), '本文&lt;/b&gt;')
    for (const src of ['\\' + unsafe, marker + '<b>unmatched', '`' + unsafe + '`', '<script>' + unsafe + '</script>']) {
      strict.renderInline(src, env)
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    }
    const paragraphs = { ...options, [paragraphKey]: true }
    const broken = marker + '<b>非公開'
    const source = '前文\n\n' + broken + '\n\n後文</b>\n\n' + marker + '削除'
    assert.equal(create(paragraphs).render(source, env),
      '<p>前文</p>\n<p>' + broken + '</p>\n<p>後文</b></p>\n')
    assert.deepEqual(env.rendererInlineTextDiagnostics, [
      issue(name, 'paragraph', 'unbalanced-paragraph', [2, 3]),
    ])
    const strictParagraphs = create(paragraphs, 'strict')
    assert.throws(() => strictParagraphs.render(source), CommentDeleteError)
    assert.equal(strictParagraphs.render('# ' + broken), '<h1>' + broken + '</h1>\n')
    assert.equal(strictParagraphs.renderInline(broken), broken)
  }

  // Only an enabled deletion policy can issue a diagnostic.
  for (const options of [{}, { starCommentDelete: true }, { starComment: true, starCommentLine: true },
    { ...percent, starComment: true, starCommentLine: true, percentCommentLine: true }]) {
    env.rendererInlineTextDiagnostics = [codeIssue]
    create(options, 'strict').render(code.slice(1), env)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [])
  }
  for (const mode of ['starCommentParagraph', 'starCommentLine']) {
    const md = create({ ...star, ...percent, [mode]: true }, 'strict')
    assert.equal(md.render('★削除%%<b>非公開%%本文</b>'), '')
    assert.throws(() => md.render('★削除\n\n%%<b>非公開%%本文</b>'), CommentDeleteError)
  }
  {
    const md = createLate({ ...star, ...percent, starCommentLine: true }, 'strict')
    const rejected = '%%<b>非公開%%本文</b>'
    for (const text of [rejected, '![' + rejected + '](url)']) {
      assert.equal(md.render('前文\n★' + text + '\n本文', env), '<p>前文\n本文</p>\n')
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    }
    // A deleted opener or closer never reaches the inline pair scanner.
    assert.equal(md.render('前文\n★%%<b>非公開\n★続き%%本文</b>\n本文'), '<p>前文\n本文</p>\n')
    assert.equal(md.render('★' + rejected + '\n%%<b>削除</b>%%'), '')
    assert.equal(md.render('★' + rejected + '\n本文%%削除%%'), '<p>本文</p>\n')
    assert.equal(md.render('★%%<b>始\n本文\n★終%%</b>'), '<p>本文</p>\n')
    // With late line markers the pair has already been parsed. Only
    // complete coverage of its interior can suppress a rejection.
    assert.equal(md.render('前文\n@★%%<b>非公開\n@★続き%%本文</b>\n本文'), '<p>前文<b></b>\n本文</p>\n')
    assert.throws(() => md.render('@★%%<b>始\n非公開\n@★終%%</b>'), CommentDeleteError)
    assert.equal(md.render('★%%<b>非公開\n続き%%本文</b>'), '<p>続き%%本文</b></p>\n')
    assert.throws(() => md.render('★' + rejected + '\n' + rejected, env), CommentDeleteError)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [
      issue('percent', 'inline', 'unsafe-inline-html', [0, 2]),
    ])
  }
  {
    const md = createLate(lines)
    md.core.ruler.push('ignore_first_line', (state) => {
      const math = new state.Token('math_block', 'math', 0)
      math.block = true
      math.map = [0, 1]
      math.hidden = true
      state.tokens.push(math)
    })
    md.render('@★除外\n@%%非公開\n`a\nb`', env)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [
      issue('percent', 'line', 'unreliable-line-boundary', [0, 4]),
    ])
  }

  // Early evidence is only a fallback. A companion rule can introduce a second
  // marker, and a later plugin can remove one or both original markers.
  {
    const md = createLate(lines)
    for (const [src, marker] of [['★先頭\n@%%次', '%%'], ['@★先頭\n%%次', '★']]) {
      const star = marker === '★'
      const kept = star ? '★先頭' : '%%次'
      assert.equal(md.render(src + '\n`a\nb`', env), '<p>' + kept + '\n<code>a b</code></p>\n')
      assert.deepEqual(env.rendererInlineTextDiagnostics, [
        issue(star ? 'star' : 'percent', 'line', 'unreliable-line-boundary', [0, 4]),
      ])
    }
    md.core.ruler.push('replace_markers', (state) => {
      const children = state.tokens.find((t) => t.type === 'inline').children
      children[0].content = '先頭'
      children[2].content = '%%追加'
    })
    md.render('@★削除済み\n次\n`a\nb`', env)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [
      issue('percent', 'line', 'unreliable-line-boundary', [0, 4]),
    ])
  }

  // Count physical source lines, even after code normalized a newline.
  for (const ignored of [1, 2]) {
    const md = createLate(lines, 'strict')
    md.core.ruler.push('ignore_source_line', (state) => {
      const math = new state.Token('math_block', 'math', 0)
      math.block = math.hidden = true
      math.map = [ignored, ignored + 1]
      state.tokens.push(math)
    })
    for (const br of ['\n', '  \n', '\\\n']) {
      const src = '前`a\nb`' + br + '@★3行目'
      if (ignored === 1) {
        assert.throws(() => md.render(src, env), CommentDeleteError)
        assert.deepEqual(env.rendererInlineTextDiagnostics, [codeIssue])
      } else {
        md.render(src, env)
        assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      }
    }
  }

  // A rule installed after this plugin can immediately rebuild children.
  // Keeping the same visible content must preserve the rejection.
  for (const marker of ['★', '%%']) {
    const name = marker === '★' ? 'star' : 'percent'
    const md = create({ ...star, ...percent }, 'strict')
    md.core.ruler.after('inline', 'copy_children', (state) => {
      const block = state.tokens.find((t) => t.type === 'inline')
      block.children = block.children.slice()
    })
    const src = marker + '<b>非公開' + marker + '本文</b>'
    assert.throws(() => md.render(src, env), CommentDeleteError)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [issue(name, 'inline', 'unsafe-inline-html', [0, 1])])
    md.core.ruler.at('copy_children', (state) => {
      state.tokens = state.tokens.map(t => Object.assign(new state.Token(), t))
    })
    assert.throws(() => md.render(src, env), CommentDeleteError)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [issue(name, 'inline', 'unsafe-inline-html', [0, 1])])
    md.core.ruler.push('remove_rejected_content', (state) => {
      const block = state.tokens.find((t) => t.type === 'inline')
      const text = new state.Token('text', '', 0)
      text.content = '本文'
      block.children = [text]
    })
    assert.equal(md.render(src, env), '<p>本文</p>\n')
    assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    md.core.ruler.at('remove_rejected_content', (state) => {
      const block = state.tokens.find((t) => t.type === 'inline')
      const br = block.children.findIndex((t) => t.type === 'softbreak')
      block.children.length = br
    })
    const publicText = '`' + marker + '` \\' + marker
    assert.equal(md.render(publicText + '\n' + src, env), '<p><code>' + marker + '</code> ' + marker + '</p>\n')
    assert.deepEqual(env.rendererInlineTextDiagnostics, [])

    const merged = createLate(lines, 'strict')
    merged.core.ruler.after('inline', 'merge_lines', (state) => {
      const block = state.tokens.find((t) => t.type === 'inline')
      const text = new state.Token('text', '', 0)
      text.content = block.children.map((t) => t.content).join('')
      block.children = [text]
    })
    assert.equal(merged.render('本文\n' + marker + '非公開', env), '<p>本文</p>\n')
    assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    assert.throws(() => merged.render('本文\n@' + marker + '非公開', env), CommentDeleteError)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [issue(name, 'line', 'unreliable-line-boundary', [0, 2])])
    assert.equal(merged.render('本文\n\\' + marker + '公開'), '<p>本文' + marker + '公開</p>\n')
  }

  for (const first of [false, true]) {
    const withCjk = (spacing, policy) => {
      const md = mdit()
      const config = { either: true, spaceAfterPunctuation: spacing }
      if (first) md.use(cjkBreaks, config)
      md.use(mdRendererInlineText, { ...lines, commentDeleteDiagnostics: policy })
      if (!first) md.use(cjkBreaks, config)
      return md.use(lateCommentMarkers)
    }
    for (const [spacing, space] of [['half', ' '], ['full', '　']]) {
      const md = withCjk(spacing, true)
      const strict = withCjk(spacing, 'strict')
      const src = '本文！\n★非公開\n`前\n後`'
      const kept = '<p>本文！' + space + '<code>前 後</code></p>\n'
      assert.equal(md.render(src, env), kept)
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      assert.equal(strict.render(src), kept)
      assert.equal(strict.render('本文！\n★非公開\n本文'), '<p>本文！' + space + '本文</p>\n')
      const joined = '前文！\n★非公開&amp;\n'
      assert.equal(strict.render(joined + '本文', env), '<p>前文！' + space + '本文</p>\n')
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      assert.equal(strict.render(joined + '`前\n後`', env), '<p>前文！' + space + '<code>前 後</code></p>\n')
      strict.render('本文！\n\\★公開\n`前\n後`', env)
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    }
    for (const spacing of ['|', '★', '%%']) {
      const strict = withCjk(spacing, 'strict')
      assert.equal(strict.render('前文！\n★非公開&amp;\n本文', env), '<p>前文！' + spacing + '本文</p>\n')
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      assert.equal(strict.render('文中★公開！\n☆本文'), '<p>文中★公開！' + spacing + '☆本文</p>\n')
    }
    // Refreshing the successor after text_join must not trust a new break
    // that merely occupies the same position as the parsed one.
    const replaced = withCjk('half', 'strict')
    replaced.core.ruler.before('text_join', 'replace_softbreak', (state) => {
      const block = state.tokens.find((t) => t.type === 'inline')
      block.children[1] = new state.Token('softbreak', 'br', 0)
    })
    assert.throws(() => replaced.render('前文！\n@★非公開&amp;\n本文', env), CommentDeleteError)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [
      issue('star', 'line', 'unreliable-line-boundary', [0, 3]),
    ])
    const preview = withCjk('half', true)
    const strict = withCjk('half', 'strict')
    for (const [marker, name] of [
      ['&#9733;', 'star'], ['&#37;&#37;', 'percent'], ['%&#37;', 'percent'], ['&percnt;%', 'percent'],
    ]) {
      const src = '前文\n' + marker + '公開\n本文'
      const expected = '<p>前文' + (name === 'star' ? '★' : '%%') + '公開本文</p>\n'
      assert.equal(preview.render(src, env), expected)
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      assert.equal(strict.render(src), expected)
    }

    // Keep genuine CJK boundaries and detect complete merges that
    // hide a noninitial marker from the live scan.
    const md = withCjk(undefined, 'strict')
    assert.equal(md.render('★備考\n%%追記\n本文です。', env), '<p>本文です。</p>\n')
    assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    md.core.ruler.after('cjk_breaks', 'lose_boundary', (state) => {
      const block = state.tokens.find((t) => t.type === 'inline')
      const merged = new state.Token('text', '', 0)
      merged.content = block.children.map((t) => t.content).join('')
      block.children = [merged]
    })
    assert.throws(() => md.render('本文\n@%%非公開', env), CommentDeleteError)
    assert.deepEqual(env.rendererInlineTextDiagnostics, [
      issue('percent', 'line', 'unreliable-line-boundary', [0, 2]),
    ])
    assert.equal(md.render('本文\n\\★公開'), '<p>本文★公開</p>\n')
  }
}
