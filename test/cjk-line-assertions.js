import assert from 'assert'
import { lateCommentMarkers } from './late-comment-markers.js'

export const runCjkLineAssertions = ({ mdit, cjkBreaks, strongJa, mdRendererInlineText }) => {
  const star = { starComment: true, starCommentLine: true }
  const percent = { percentComment: true, percentCommentLine: true }
  const both = { ...star, ...percent }
  const removeBoth = { ...both, starCommentDelete: true, percentCommentDelete: true }
  const configurations = [
    undefined,
    { either: false, normalizeSoftBreaks: false },
    { either: false, normalizeSoftBreaks: true },
    { either: true, normalizeSoftBreaks: false },
    { either: true, normalizeSoftBreaks: true },
  ]

  // This optional strong-ja order runs CJK before linkify and text_join.
  // The attrs integration suite covers cgm's later CJK pass.
  for (const order of ['crs', 'csr', 'rcs', 'rsc', 'scr', 'src']) {
    const create = (options, spaceAfterPunctuation = 'full') => {
      const md = mdit({ html: true, linkify: true })
      for (const plugin of order) {
        if (plugin === 'c') md.use(cjkBreaks, { either: true, normalizeSoftBreaks: true, spaceAfterPunctuation })
        if (plugin === 'r') md.use(mdRendererInlineText, options)
        if (plugin === 's') md.use(strongJa, { coreRulesBeforePostprocess: ['cjk_breaks'] })
      }
      return md
    }
    const strict = { ...removeBoth, commentDeleteDiagnostics: 'strict' }
    const remove = create(strict).use(lateCommentMarkers)
    const env = {}
    assert.strictEqual(remove.render('★非公開\n本文です。', env), '<p>本文です。</p>\n')
    assert.strictEqual(remove.render('前★注★文！\n★行\n本%%注%%文', env), '<p>前文！　本文</p>\n')
    assert.strictEqual(remove.render('前★未完\n後★注★', env), '<p>前★未完後</p>\n')
    assert.strictEqual(remove.render('**「前」**★注★**「後」**', env),
      '<p><strong>「前」</strong><strong>「後」</strong></p>\n')
    const source = '前文！\n★非公開 a@example.com\n%%追記&amp;\n本文'
    const fragments = create({ ...strict, commentLineIncludeNonBody: true })
    assert.strictEqual(fragments.renderInline(source, env), '前文！　本文')
    assert.deepStrictEqual(env.rendererInlineTextDiagnostics, [])
    // A decoded LF can become a new softbreak during CJK normalization.
    assert.strictEqual(fragments.renderInline('★秘密\nabc&#10;★公開'), 'abc\n★公開')
    assert.strictEqual(remove.render('★秘密`前\n後`\nabc&#10;★公開'), '<p>後`\nabc\n★公開</p>\n')
    assert.strictEqual(remove.render('&#9733;公開`前\n後`abc&#10;&#9733;公開'), '<p>★公開<code>前 後</code>abc\n★公開</p>\n')
    assert.throws(() => remove.render('@★秘密`前\n後`abc&#10;&#9733;公開'), { code: 'ERR_COMMENT_DELETE_SKIPPED' })
    assert.strictEqual(create({ ...both, commentLineIncludeNonBody: true }).renderInline('前文！\n★**注記**\n本文'),
      '前文！　<span class="star-comment">★<strong>注記</strong></span>本文')
    const pairs = create({ starComment: true, percentComment: true })
    assert.strictEqual(pairs.renderInline('前文！\n★注★'), '前文！　<span class="star-comment">★注★</span>')
    pairs.disable('cjk_breaks')
    assert.strictEqual(pairs.renderInline('前文！\n★注★'), '前文！\n<span class="star-comment">★注★</span>')
    pairs.enable('cjk_breaks')
    assert.strictEqual(pairs.renderInline('前文！%%注%%\n次'), '前文！<span class="percent-comment">%%注%%</span>次')

    // Use the actual inline input for CJK spacing and line boundaries.
    // The original document has neither marker.
    const expanded = create(both)
    for (const parser of [pairs, expanded]) {
      parser.core.ruler.before('inline', 'expand_shorthand', state => {
        state.tokens[1].content = '前文！\n' + state.env.note
      })
    }
    for (const [marker, name] of [['★', 'star'], ['%%', 'percent']]) {
      const note = marker + '注' + marker
      const start = '<p>前文！　<span class="' + name + '-comment">'
      assert.strictEqual(pairs.render('前文！\n原稿', { note }), start + note + '</span></p>\n')
      assert.strictEqual(expanded.render('前文！\n原稿', { note: note + '追記' }),
        start + note + '追記</span></p>\n')
    }

    // Never use an inserted non-space separator to authorize deletion.
    const custom = create(strict, '%%')
    assert.strictEqual(custom.renderInline('文中★公開！\n☆本文'), '文中★公開！%%☆本文')
    assert.strictEqual(custom.render(source, env), '<p>前文！%%本文</p>\n')
    assert.deepStrictEqual(env.rendererInlineTextDiagnostics, [])

    // Copies after inline parsing cannot bring back a deleted line.
    // Late markers still require a traceable boundary.
    const copy = (state) => {
      const clone = t => Object.assign(new state.Token(), t)
      state.tokens = state.tokens.map(clone)
      for (const block of state.tokens) {
        if (block.type === 'inline') block.children = block.children.map(clone)
      }
    }
    const preview = create({ ...removeBoth, commentDeleteDiagnostics: true })
    preview.core.ruler.after('text_join', 'copy_blocks', copy)
    remove.core.ruler.after('text_join', 'copy_blocks', copy)
    const cloned = '前文！\n★非公開\n本文'
    assert.strictEqual(preview.render(cloned, env), '<p>前文！　本文</p>\n')
    assert.deepStrictEqual(env.rendererInlineTextDiagnostics, [])
    assert.strictEqual(remove.render(cloned), '<p>前文！　本文</p>\n')
    const decoded = '前文！\n&#9733;公開\n本文'
    assert.strictEqual(remove.render(decoded), create({}).render(decoded))
    assert.throws(() => remove.render('前文！\n@★非公開\n本文'), { code: 'ERR_COMMENT_DELETE_SKIPPED' })
  }

  for (const cjkFirst of [true, false]) {
    const create = (options, cjkOptions, { html = false, withStrong = false, linkify = false } = {}) => {
      const md = mdit({ html, linkify })
      if (cjkFirst) md.use(cjkBreaks, cjkOptions)
      if (withStrong && cjkFirst) md.use(strongJa)
      md.use(mdRendererInlineText, options)
      if (withStrong && !cjkFirst) md.use(strongJa)
      if (!cjkFirst) md.use(cjkBreaks, cjkOptions)
      return md
    }

    for (const cjkOptions of configurations) {
      // Neither marker is wide. Only "either" joins a CJK line to a marker.
      const beforeMarker = cjkOptions && cjkOptions.either ? '' : '\n'
      for (const [options, marker, className, deleteKey] of [
        [star, '★', 'star-comment', 'starCommentDelete'],
        [percent, '%%', 'percent-comment', 'percentCommentDelete'],
      ]) {
        const decorate = create(options, cjkOptions)
        const remove = create({ ...options, [deleteKey]: true }, cjkOptions)
        const note = marker + '備考'
        const span = '<span class="' + className + '">' + note + '</span>'
        assert.strictEqual(remove.render(note + '\n本文です。'), '<p>本文です。</p>\n')
        assert.strictEqual(decorate.render(note + '\n本文です。'), '<p>' + span + '本文です。</p>\n')

        const middleAndLast = '前文\n' + note + '\r\n本文\n' + note
        assert.strictEqual(remove.render(middleAndLast), '<p>前文本文</p>\n')
        assert.strictEqual(
          decorate.render(middleAndLast),
          '<p>前文' + beforeMarker + span + '本文' + beforeMarker + span + '</p>\n',
        )
        assert.strictEqual(remove.render(note + '\n' + note + '  \n本文'), '<p>本文</p>\n')
        assert.strictEqual(
          decorate.render(note + '  \n本文\n続き'),
          '<p>' + span + '<br>\n本文続き</p>\n',
        )
      }

      const mixed = '★備考\n%%追記\n本文'
      const first = '<span class="star-comment">★備考</span>'
      const second = '<span class="percent-comment">%%追記</span>'
      assert.strictEqual(
        create(both, cjkOptions).render(mixed),
        '<p>' + first + beforeMarker + second + '本文</p>\n',
      )
      assert.strictEqual(create(removeBoth, cjkOptions).render(mixed), '<p>本文</p>\n')
      assert.strictEqual(create(removeBoth, cjkOptions).render('%%追記\n★備考'), '')
      assert.strictEqual(
        create({ ...both, starCommentDelete: true }, cjkOptions).render(mixed),
        '<p>' + second + '本文</p>\n',
      )
      assert.strictEqual(
        create({ ...both, percentCommentDelete: true }, cjkOptions).render(mixed),
        '<p>' + first + '本文</p>\n',
      )

      // Normalization changes whether the break after a strong run is rendered.
      const afterStrong = cjkOptions && cjkOptions.normalizeSoftBreaks ? '' : '\n'
      const strongSource = '★これは**「注意」**です\n本文\n%%**追記**\n続き'
      assert.strictEqual(
        create(both, cjkOptions, { withStrong: true }).render(strongSource),
        '<p><span class="star-comment">★これは<strong>「注意」</strong>です</span>本文'
          + beforeMarker + '<span class="percent-comment">%%<strong>追記</strong></span>'
          + afterStrong + '続き</p>\n',
      )
      assert.strictEqual(
        create(removeBoth, cjkOptions, { withStrong: true }).render(strongSource),
        '<p>本文続き</p>\n',
      )
    }

    // CJK inserts a separate space before ★ and replaces the break itself
    // with spacing before 本. Neither space belongs inside a comment.
    for (const [spaceAfterPunctuation, space] of [['half', ' '], ['full', '　']]) {
      const options = { either: true, spaceAfterPunctuation }
      const source = '%%注意！\n★追記！\n本文'
      assert.strictEqual(
        create(both, options).render(source),
        '<p><span class="percent-comment">%%注意！</span>' + space
          + '<span class="star-comment">★追記！</span>' + space + '本文</p>\n',
      )
      assert.strictEqual(create(removeBoth, options).render(source), '<p>本文</p>\n')

      // text_join and linkify can replace the first text token after a
      // break. Punctuation spacing still belongs outside the comment.
      const decorate = create(both, options, { linkify: true })
      const remove = create(removeBoth, options, { linkify: true })
      for (const [note, rendered] of [
        ['★非公開&amp;', '★非公開&amp;'],
        ['★連絡 a@example.com', '★連絡 <a href="mailto:a@example.com">a@example.com</a>'],
      ]) {
        const input = '前文！\n' + note + '\n本文'
        assert.strictEqual(
          decorate.render(input),
          '<p>前文！' + space + '<span class="star-comment">' + rendered + '</span>本文</p>\n',
        )
        assert.strictEqual(remove.render(input), '<p>前文！' + space + '本文</p>\n')
      }
      assert.strictEqual(remove.render('★注記！\n☆本文&amp;'), '<p>☆本文&amp;</p>\n')
    }

    // Custom spacing may itself look like a marker. It cannot authorize
    // deleting the following public line.
    for (const marker of ['★', '%%']) {
      const options = { either: true, spaceAfterPunctuation: marker }
      const input = '文中★公開！\n☆本文\n続き'
      const output = '<p>文中★公開！' + marker + '☆本文続き</p>\n'
      assert.strictEqual(create(both, options).render(input), output)
      assert.strictEqual(create(removeBoth, options).render(input), output)
    }

    // A decorated pair is visible, including when it is the only content
    // in a link or emphasis. A deleted pair contributes no visible token.
    for (const [marker, name] of [['★', 'star'], ['%%', 'percent']]) {
      const key = name + 'Comment'
      const note = marker + '注' + marker
      const span = '<span class="' + name + '-comment">' + note + '</span>'
      for (const html of [false, true]) {
        for (const [spaceAfterPunctuation, space] of [['half', ' '], ['full', '　']]) {
          const options = { either: true, normalizeSoftBreaks: true, spaceAfterPunctuation }
          const decorate = create({ [key]: true }, options, { html, withStrong: true })
          const remove = create({ [key]: true, [key + 'Delete']: true }, options, { html })
          for (const [src, out] of [
            [note, span],
            ['**' + note + '**', '<strong>' + span + '</strong>'],
            ['[' + note + '](url)', '<a href="url">' + span + '</a>'],
          ]) {
            assert.strictEqual(decorate.renderInline('注意！\n' + src), '注意！' + space + out)
            assert.strictEqual(decorate.render('注意！' + src + '\n次'), '<p>注意！' + out + '次</p>\n')
          }
          assert.strictEqual(remove.renderInline('注意！' + note + '\n次'), '注意！' + space + '次')
          assert.strictEqual(decorate.renderInline('注意！\n' + note + '`上\n下`'), '注意！' + space + span + '<code>上 下</code>')
          assert.strictEqual(decorate.renderInline(note + '注意！\n`上\n下`'), span + '注意！' + space + '<code>上 下</code>')
          if (html) {
            assert.strictEqual(decorate.renderInline('注意！\n<span>' + note + '</span>'), '注意！' + space + '<span>' + span + '</span>')
            assert.strictEqual(decorate.renderInline('注意！\n<br>次'), '注意！<br>次')
          }
        }
      }

      const md = create({ [key]: true }, { either: true, spaceAfterPunctuation: 'half' })
      const direct = []
      md.inline.parse(note, md, {}, direct)
      assert.strictEqual(direct[0].type, 'html_inline')
      assert.strictEqual(md.renderer.renderInline(direct, md.options, {}), span)
      const image = md.parseInline('![a![' + note + '](src)b](img)', {})[0].children[0]
      assert.strictEqual(image.children[1].children[0].type, 'html_inline')

      // A later rule can rebuild the children and clear the original source.
      // The public token type and a custom HTML renderer must still work.
      md.core.ruler.after('cjk_breaks', 'clone_children', (state) => {
        const inline = state.tokens.find(token => token.type === 'inline')
        inline.content = ''
        inline.children = inline.children.map(token => Object.assign(new state.Token(), token))
      })
      md.renderer.rules.html_inline = (tokens, i) => '[' + tokens[i].content + ']'
      assert.strictEqual(md.renderInline('注意！\n' + note), '注意！ [' + span + ']')
      md.disable('inline_ruler_convert')
      assert.strictEqual(md.parseInline('注意！\n' + note, {})[0].children.at(-1).type, 'html_inline')
    }

    const cjk = { either: true, normalizeSoftBreaks: true }
    const decorate = create({ ...both, ruby: true, figureReference: true }, cjk, { html: true })
    const remove = create(removeBoth, cjk, { html: true })
    assert.strictEqual(
      decorate.render('★注記です。\n通常です。（図A.1） 漢字《かんじ》 **図2**'),
      '<p><span class="star-comment">★注記です。</span>通常です。（<span class="f-ref">図A.1</span>） '
        + '<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby> <span class="f-ref">図2</span></p>\n',
    )
    assert.strictEqual(remove.renderInline('★備考\n本文\n続き'), '★備考本文続き')
    assert.strictEqual(remove.render('★備考\n本文  \n続き'), '<p>本文<br>\n続き</p>\n')
    assert.strictEqual(remove.render('★備考\n\\★公開\n本文'), '<p>★公開本文</p>\n')
    assert.strictEqual(
      remove.render('★[内部\n本文](https://example.com)'),
      '<p>本文](https://example.com)</p>\n',
    )

    // Decoration needs safe token boundaries. Source deletion runs before
    // code or HTML can consume any part of the following line.
    const code = '★`前\n後`注記\n本文'
    assert.strictEqual(decorate.render(code), '<p>★<code>前 後</code>注記本文</p>\n')
    assert.strictEqual(remove.render(code), '<p>後`注記本文</p>\n')
    const tag = '★<span\nclass="note">注</span>です'
    assert.strictEqual(remove.render(tag + '\n本文\n%%追記'), '<p>class=&quot;note&quot;&gt;注</span>です本文</p>\n')
    assert.strictEqual(
      decorate.render(tag + '\n本文\n%%追記'),
      '<p>' + tag + '本文<span class="percent-comment">%%追記</span></p>\n',
    )
  }

  // Linkification moves the original break. An unrelated empty text token
  // at the same index as a lost break must not pass the boundary check.
  const md = mdit({ linkify: true }).use(mdRendererInlineText, removeBoth).use(cjkBreaks)
  assert.strictEqual(md.render('★https://example.com 備考\n本文'), '<p>本文</p>\n')
  md.core.ruler.after('cjk_breaks', 'replace_break_for_test', (state) => {
    const inline = state.tokens.find((token) => token.type === 'inline')
    inline.children[1] = new state.Token('text', 'br', 0)
  })
  assert.strictEqual(md.render('★備考\n本文'), '<p>本文</p>\n')
  assert.strictEqual(md.render('&#9733;備考\n本文'), '<p>★備考本文</p>\n')
}
