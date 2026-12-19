import assert from 'assert'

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

  for (const cjkFirst of [true, false]) {
    const create = (options, cjkOptions, { html = false, withStrong = false } = {}) => {
      const md = mdit({ html })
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
        '<p>本文' + afterStrong + '続き</p>\n',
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
    }

    const cjk = { either: true, normalizeSoftBreaks: true }
    const decorate = create({ ...both, ruby: true, figureReference: true }, cjk, { html: true })
    const remove = create(removeBoth, cjk, { html: true })
    assert.strictEqual(
      decorate.render('★注記です。\n通常です。（図A.1） 漢字《かんじ》 **図2**'),
      '<p><span class="star-comment">★注記です。</span>通常です。（<span class="f-ref">図A.1</span>） '
        + '<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby> <span class="f-ref">図2</span></p>\n',
    )
    assert.strictEqual(remove.renderInline('★備考\n本文\n続き'), '本文続き')
    assert.strictEqual(remove.render('★備考\n本文  \n続き'), '<p>本文<br>\n続き</p>\n')
    assert.strictEqual(remove.render('★備考\n\\★公開\n本文'), '<p>★公開本文</p>\n')
    assert.strictEqual(
      remove.render('★[内部\n本文](https://example.com)'),
      '<p><a href="https://example.com">本文</a></p>\n',
    )

    // Code hides a newline, while a raw tag carries an opaque but countable one.
    const code = '★`前\n後`注記\n本文'
    for (const md of [decorate, remove]) {
      assert.strictEqual(md.render(code), '<p>★<code>前 後</code>注記本文</p>\n')
    }
    const tag = '★<span\nclass="note">注</span>です'
    assert.strictEqual(remove.render(tag + '\n本文\n%%追記'), '<p>' + tag + '本文</p>\n')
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
  assert.strictEqual(md.render('★備考\n本文'), '<p>★備考本文</p>\n')
}
