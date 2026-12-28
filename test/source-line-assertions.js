import assert from 'node:assert/strict'

export const runSourceLineAssertions = ({ mdit, mdRendererInlineText }) => {
  const lines = {
    starComment: true, starCommentLine: true, starCommentDelete: true,
    percentComment: true, percentCommentLine: true, percentCommentDelete: true,
    commentDeleteDiagnostics: 'strict',
  }

  for (const html of [false, true]) {
    const md = mdit({ html }).use(mdRendererInlineText, lines)
    const all = mdit({ html }).use(mdRendererInlineText, { ...lines, commentLineIncludeNonBody: true })
    for (const [marker, other, key] of [['★', '%%', 'percent'], ['%%', '★', 'star']]) {
      const note = marker + '編集メモ'
      const inside = '\n' + note + '\n'
      assert.equal(md.render('本文 `abc' + inside + 'def`'), '<p>本文 <code>abc def</code></p>\n')
      assert.equal(md.render('本文 `' + note + '`'), '<p>本文 <code>' + note + '</code></p>\n')
      assert.equal(md.render(marker + '[非公開\n本文](url)'), '<p>本文](url)</p>\n')
      assert.equal(md.render(marker + '<b>非公開\n本文</b>'), html ? '<p>本文</b></p>\n' : '<p>本文&lt;/b&gt;</p>\n')
      assert.equal(md.render('前文' + inside + '本文'), '<p>前文\n本文</p>\n')
      for (const br of ['  ', '\\']) {
        assert.equal(md.render('前文' + br + inside + '本文'), '<p>前文<br>\n本文</p>\n')
        assert.equal(md.render('前文\n' + note + br + '\n本文'), '<p>前文\n本文</p>\n')
        assert.equal(md.render('本文' + br + '\n' + note), '<p>本文</p>\n')
      }
      // Only an unpaired backslash directly before the removed newline
      // marks a hard break. Keep literal pairs for the host to decode.
      for (const count of [2, 3, 4, 5]) {
        const src = '本文' + '\\'.repeat(count) + '\r\n' + note + '\n' + other + '追記'
        const block = md.parse(src, {}).find(token => token.type === 'inline')
        const pairCount = Math.floor(count / 2)
        assert.equal(block.content, '本文' + '\\'.repeat(pairCount * 2))
        assert.deepEqual(block.map, [0, 3])
        assert.equal(md.render(src), '<p>本文' + '\\'.repeat(pairCount) + '</p>\n')
      }
      for (const space of [' ', '  ', '\t']) {
        assert.equal(md.render('本文\\' + space + '\n' + note), '<p>本文\\</p>\n')
      }
      assert.equal(md.render('本文\\  ' + inside + '続き'), '<p>本文\\<br>\n続き</p>\n')
      assert.equal(md.render('- 本文\\\n  ' + note + '\n- 次'), '<ul>\n<li>本文</li>\n<li>次</li>\n</ul>\n')
      assert.equal(md.render(note + '\n   前文' + inside + '本文'), '<p>前文\n本文</p>\n')
      assert.equal(md.render(note + '\n　' + note), '<p>　' + note + '</p>\n')
      assert.equal(md.render('前文\r\n\t' + note + '\r\n本文'), '<p>前文\n本文</p>\n')
      assert.equal(md.render('前文\n　' + note + '\n\\' + note), '<p>前文\n　' + note + '\n' + note + '</p>\n')
      assert.equal(md.render('> ' + note + '\n> 本文'), '<blockquote>\n<p>本文</p>\n</blockquote>\n')
      assert.equal(all.render('- ' + note + '\n- 本文'), '<ul>\n<li></li>\n<li>本文</li>\n</ul>\n')
      assert.equal(all.render('# ' + note), '<h1></h1>\n')
      assert.equal(all.renderInline(note + inside + '本文' + inside + note), '本文')
      assert.equal(all.renderInline(note), '')

      // A marker exposed by another deletion has no new source position.
      const mixed = { ...lines, [key + 'CommentLine']: false }
      const pairs = mdit({ html }).use(mdRendererInlineText, mixed)
      const prefix = other + '削除' + other
      const encoded = marker === '★' ? '&#9733;' : '%&#37;'
      assert.equal(pairs.render(prefix + '&#32;' + marker + '本文'), '<p> ' + marker + '本文</p>\n')
      assert.equal(pairs.render(prefix + '&Tab;' + marker + '本文'), '<p>\t' + marker + '本文</p>\n')
      for (const start of [marker, encoded]) {
        assert.equal(pairs.render(prefix + start + '本文'), '<p>' + marker + '本文</p>\n')
        assert.equal(pairs.render(prefix + ' ' + prefix + start + '本文'), '<p> ' + marker + '本文</p>\n')
        assert.equal(pairs.render('前\n' + prefix + start + '本文\n`a\nb`'), '<p>前\n' + marker + '本文\n<code>a b</code></p>\n')
      }
      if (marker === '%%') {
        assert.equal(pairs.render('%' + prefix + '%本文'), '<p>%%本文</p>\n')
        assert.equal(pairs.render('&#37;' + prefix + '&#37;本文'), '<p>%%本文</p>\n')
      }
      const paragraphs = mdit({ html }).use(mdRendererInlineText, { ...mixed, [key + 'CommentParagraph']: true })
      assert.equal(paragraphs.render(note + '\n' + other + '公開\n本文'), '<p>' + other + '公開\n本文</p>\n')
    }
    const plain = mdit({ html })
    const tails = '本文\\\n★注\n\n次\\\n%%注'
    md.disable('escape')
    assert.equal(md.render(tails), '<p>本文\\</p>\n<p>次\\</p>\n')
    md.enable('escape')
    assert.equal(md.render(tails), '<p>本文</p>\n<p>次</p>\n')
    const blocks = ['~~~\n★公開\n%%公開\n~~~', '    ★公開\n    %%公開']
    if (html) blocks.push('<script>\n★公開\n%%公開\n</script>')
    for (const src of blocks) assert.equal(md.render(src), plain.render(src))
  }

  // No inline plugin should see a deleted line, including one with bad TeX.
  // Keep both state.src and the original block range for downstream users.
  const src = '★先頭\n本文 $x+\n%%非公開 $bad$\n★続き\ny$\n%%末尾'
  const md = mdit().use(mdRendererInlineText, lines)
  const inputs = []
  const parse = md.inline.parse
  md.inline.parse = function (source, ...args) {
    inputs.push(source)
    return parse.call(this, source, ...args)
  }
  md.core.ruler.push('check_source', state => assert.equal(state.src, src))
  const env = {}
  const block = md.parse(src, env).find(token => token.type === 'inline')
  assert.deepEqual(inputs, ['本文 $x+\ny$'])
  assert.equal(block.content, inputs[0])
  assert.deepEqual(block.map, [0, 6])
  assert.deepEqual(env.rendererInlineTextDiagnostics, [])

  // Core mutations must keep conversion and paragraph adjustment together
  // at the tail, even when a late rule supplies a new paragraph marker.
  {
    const md = mdit().use(mdRendererInlineText, {
      starComment: true, starCommentParagraph: true, starCommentDelete: true,
    })
    const ruler = md.core.ruler
    ruler.after('paragraph_wrapper_adjust', 'supply_marker', () => {})
    ruler.at('supply_marker', state => {
      if (!state.inlineMode) state.tokens[1].children[0].content = '★削除'
    })
    assert.equal(md.render('変更前\n\n本文'), '<p>本文</p>\n')
    assert.equal(md.renderInline('変更前'), '変更前')
  }

  // Both pre-inline filtering and late decoration must honor the same
  // physical protected intervals, even after disjoint or consecutive cuts.
  for (const first of [true, false]) {
    const md = mdit()
    const install = () => md.use(mdRendererInlineText, { ...lines, percentCommentDelete: false })
    if (first) install()
    const count = 256
    const afterRun = 2 + count
    md.core.ruler.before('inline', 'protect_math_lines', state => {
      // The helper supplies overlapping ranges in reverse order.
      for (const map of [[afterRun + 1, afterRun + 2], [afterRun, afterRun + 2], [1, 2]]) {
        const math = new state.Token('math_block', 'math', 0)
        math.block = math.hidden = true
        math.map = map
        state.tokens.push(math)
      }
    })
    if (!first) install()
    const source = '★削除\n★保持\n' + '★削除\n'.repeat(count) + '%%保持\n★保持\n%%装飾'
    assert.equal(md.render(source), '<p>★保持\n%%保持\n★保持\n<span class="percent-comment">%%装飾</span></p>\n')
  }
}
