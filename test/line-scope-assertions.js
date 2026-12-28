import assert from 'node:assert/strict'
import { analyzeLines, createRuntimePlan, normalizeOptions } from '../src/analyzer.js'

export const runLineScopeAssertions = ({ mdit, mdRendererInlineText }) => {
  const lines = { starComment: true, starCommentLine: true, percentComment: true, percentCommentLine: true }
  const remove = { ...lines, starCommentDelete: true, percentCommentDelete: true, commentDeleteDiagnostics: 'strict' }
  const all = { ...remove, commentLineIncludeNonBody: true }
  const create = (options, html = false) => mdit({ html }).use(mdRendererInlineText, options)

  assert.equal(normalizeOptions().commentLineIncludeNonBody, false)
  assert.equal(normalizeOptions({ commentLineIncludeNonBody: undefined }).commentLineIncludeNonBody, false)
  for (const invalid of ['false', 1, null]) {
    assert.throws(() => create({ ...lines, commentLineIncludeNonBody: invalid }), /commentLineIncludeNonBody/)
    for (const key of ['starCommentInline', 'percentCommentInline']) {
      assert.throws(() => create({ ...lines, [key]: invalid }), new RegExp(key))
    }
  }

  // The analyzer sees source lines, not the owning Markdown blocks.
  const source = ['★★★', '---', '', '%%注']
  const first = analyzeLines(source, createRuntimePlan(remove))
  const second = analyzeLines(source, createRuntimePlan(all), first.state)
  assert.equal(first.lines[0].lineModeRange.type, 'star')
  assert.equal(second.lines[0].lineModeRange, first.lines[0].lineModeRange)

  for (const html of [false, true]) {
    const plain = mdit({ html })
    const md = create(remove, html)
    const decorate = create(lines, html)
    const extended = create(all, html)
    const env = {}
    const table = '★★ | ★★★\n--- | ---\n★★★ | %%公開'
    for (const src of [
      table, '- ★★\n- ★★★', '- ★重要\n\n- %%公開', '> - ★★★\n> - %%公開', '- > ★★★',
      '### ★お知らせ', '★題\n%%続き\n===', '### &#9733;公開', '- &#37;&#37;公開',
    ]) {
      assert.equal(md.render(src, env), plain.render(src))
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      assert.equal(decorate.render(src), plain.render(src))
    }
    assert.equal(extended.render(table), plain.render(' |  |  |\n| --- | --- |\n|  |  |'))
    assert.equal(md.render('- ★★★\n  ★注\n  %%注\n  本文'), '<ul>\n<li>★★★\n本文</li>\n</ul>\n')
    assert.equal(md.render('1. %%公開\n   ★メモ\n   本文'), '<ol>\n<li>%%公開\n本文</li>\n</ol>\n')
    assert.equal(md.render('-\n  ★注\n  本文'), '<ul>\n<li>本文</li>\n</ul>\n')
    assert.equal(md.render('- 親\n\n  ★注\n  本文'), plain.render('- 親\n\n  本文'))
    assert.equal(md.render('- 親\n  - ★★★\n    %%注\n    本文'), plain.render('- 親\n  - ★★★\n    本文'))
    assert.equal(md.render('- > ★★★\n  > ★注\n  > 本文'), plain.render('- > ★★★\n  > 本文'))
    assert.equal(md.render('- 親\n  > ★注\n  > 本文'), plain.render('- 親\n  > 本文'))
    assert.equal(md.render('★メモ★\n![図](x.jpg)'), plain.render('![図](x.jpg)'))
    assert.equal(md.render('★メモ★同じ行の続き\n本文'), '<p>本文</p>\n')
    assert.equal(md.render('★★★'), '')
    assert.equal(md.render('\\★★★'), '<p>★★★</p>\n')
    assert.equal(md.render('★制作メモ\nこれは★要確認★本文です。\n\n- ★★★\n- ★★'),
      '<p>これは本文です。</p>\n<ul>\n<li>★★★</li>\n<li>★★</li>\n</ul>\n')
    assert.equal(md.render('評価 | 項目\n--- | ---\n★★★ | 前★注★後%%注%%'), plain.render('評価 | 項目\n--- | ---\n★★★ | 前後'))
    assert.equal(md.render('- ★重要\n  ★メモ\n  前★注★後'), '<ul>\n<li>★重要\n前後</li>\n</ul>\n')
    assert.equal(md.render('前★注★後%%注%%と[本★注★文](x)　`★例★`'),
      '<p>前後と<a href="x">本文</a>　<code>★例★</code></p>\n')
    assert.equal(md.render('前★注★後%%注%%'), '<p>前後</p>\n')
    assert.equal(create({ ...remove, starCommentInline: false }, html).render('★行\n前★注★後%%注%%'),
      '<p>前★注★後</p>\n')
    assert.equal(create({ ...remove, percentCommentInline: false }, html).render('%%行\n前★注★後%%注%%'),
      '<p>前後%%注%%</p>\n')
    assert.equal(md.render('a%★注★%公開%%'), '<p>a%%公開%%</p>\n')
    assert.equal(md.renderInline('前\\★★削除★公開\\★末'), '前★公開★末')
    assert.equal(md.renderInline('前\\%%%%削除%%公開\\%%末'), '前%%公開%%末')

    for (const [marker, entity, cls] of [['★', '&#9733;', 'star'], ['%%', '&#37;&#37;', 'percent']]) {
      const key = cls + 'Comment'
      const pair = marker + '注' + marker
      const span = text => '<span class="' + cls + '-comment">' + text + '</span>'
      const paragraph = { [key]: true, [key + 'Paragraph']: true }
      const paragraphDelete = { ...paragraph, [key + 'Delete']: true }
      const paragraphs = create(paragraphDelete, html)
      const lineAndParagraph = create({ ...paragraphDelete, [key + 'Line']: true }, html)
      const body = '前' + pair + '後'
      const marked = pair + '行末\n' + body
      assert.equal(lineAndParagraph.render(marked), '<p>前後</p>\n')
      assert.equal(paragraphs.render(marked + '\n\n' + body), '<p>前後</p>\n')
      assert.equal(paragraphs.render('# ' + pair + '公開'), '<h1>公開</h1>\n')
      assert.equal(paragraphs.renderInline(pair + '公開'), '公開')
      assert.equal(md.render('### ' + pair + '公開'), '<h3>公開</h3>\n')
      assert.equal(md.render('- ' + pair + '公開'), '<ul>\n<li>公開</li>\n</ul>\n')
      assert.equal(md.renderInline(pair + '公開'), '公開')
      assert.equal(md.render('前' + pair + pair + '後'), '<p>前後</p>\n')
      assert.equal(md.render('前' + marker + '未完\n後' + pair), '<p>前' + marker + '未完\n後</p>\n')
      assert.equal(md.render('\\' + marker + '公開 ' + pair + '末'), '<p>' + marker + '公開 末</p>\n')
      assert.equal(md.render('前' + marker + '**確認**' + marker + '後'), '<p>前後</p>\n')
      assert.equal(create({ ...paragraphDelete, [key + 'Inline']: false }, html).render(marked + '\n\n' + body),
        '<p>' + body + '</p>\n')
      assert.equal(create({ [key]: true, [key + 'Inline']: false, [key + 'Delete']: true }, html).render(pair),
        plain.render(pair))
      assert.equal(create({ ...paragraph, [key + 'ParagraphClass']: 'note' }, html).render(marked),
        '<p class="note">' + marked + '</p>\n')
      // Only a literal opener reserves the whole line or paragraph.
      const note = marker + '注' + marker + '**強調**' + marker + '末'
      const decorated = marker + '注' + marker + '<strong>強調</strong>' + marker + '末'
      assert.equal(decorate.render(note + '\n' + body),
        '<p>' + span(decorated) + '\n前' + span(pair) + '後</p>\n')
      assert.equal(create(paragraph, html).render(note + '\n' + body),
        '<p>' + span(decorated + '\n' + body) + '</p>\n')
      assert.equal(md.render(note + '\n' + body), '<p>前後</p>\n')
      assert.equal(paragraphs.render(note + '\n' + body), '')
      const encoded = entity + '注' + marker + '**強調**' + marker + '末'
      const inlineOnly = '<p>' + marker + '注' + span(marker + '**強調**' + marker) + '末</p>\n'
      assert.equal(decorate.render(encoded), inlineOnly)
      assert.equal(create(paragraph, html).render(encoded), inlineOnly)
      assert.equal(create({ ...paragraph, [key + 'ParagraphClass']: 'note' }, html).render(encoded), inlineOnly)
      assert.equal(md.render(encoded + '\n' + body), '<p>' + marker + '注末\n前後</p>\n')
      assert.equal(paragraphs.render(encoded + '\n' + body), '<p>' + marker + '注末\n前後</p>\n')
      const src = '- ' + marker + '公開\n  ' + entity + '注\n  本文'
      assert.equal(md.render(src), plain.render(src))
      assert.equal(decorate.render(src), plain.render(src))
      const fragment = marker + '注\n本文'
      assert.equal(md.renderInline(entity + '注\n`a\nb`', env), marker + '注\n<code>a b</code>')
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      assert.equal(md.renderInline(fragment, env), fragment)
      assert.equal(decorate.renderInline(fragment), fragment)
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      assert.equal(extended.renderInline(fragment), '本文')
      assert.equal(extended.render('> ' + marker + '注\n> 本文'), md.render('> ' + marker + '注\n> 本文'))
    }

    // Empty runs are literal even with only inline deletion enabled.
    const pairs = create({ ...remove, starCommentLine: false, percentCommentLine: false }, html)
    assert.equal(pairs.render('- ★★\n- ★★★\n- %%%%'), '<ul>\n<li>★★</li>\n<li>★★★</li>\n<li>%%%%</li>\n</ul>\n')
    assert.equal(pairs.renderInline('\\★\\★\\★'), '★★★')
    assert.equal(pairs.render(table), plain.render(table))
    for (const run of ['★★', '★★★', '★★★★', '%%%%', '%%%%%', '%%%%%%']) {
      assert.equal(pairs.renderInline(run), run)
      assert.equal(decorate.renderInline(run), run)
      assert.equal(md.render('評価' + run + ' 前★注★中%%注%%後'), '<p>評価' + run + ' 前中後</p>\n')
    }
    assert.equal(pairs.renderInline('★'.repeat(10000) + '次★注★'), '★'.repeat(10000) + '次')
    assert.equal(pairs.renderInline('前&#9733;&#9733;後&#37;&#37;&#37;&#37;'), '前★★後%%%%')
    assert.equal(create({ ...remove, percentCommentLine: false }, html).render('- ★★★ %%削除%%残す'),
      '<ul>\n<li>★★★ 残す</li>\n</ul>\n')
  }

  // Entity-only paragraphs need just the host's normal entity pass.
  for (const html of [false, true]) {
    const md = create({ starComment: true, starCommentParagraph: true, starCommentDelete: true }, html)
    const entity = md.inline.ruler.__rules__.find(rule => rule.name === 'entity').fn
    let calls = 0
    md.inline.ruler.at('entity', (state, silent) => {
      if (!silent && state.src[state.pos] === '&') calls++
      return entity(state, silent)
    })
    assert.equal(md.render('&amp; 本文\n\n&#9733;メモ'), '<p>&amp; 本文</p>\n<p>★メモ</p>\n')
    assert.equal(calls, 2)
    md.disable('entity')
    assert.equal(md.render('&#9733;本文★注★'), '<p>&amp;#9733;本文</p>\n')
    md.enable('entity')
    assert.equal(md.render('&#9733;本文★注★'), '<p>★本文</p>\n')
    assert.equal(calls, 3)
  }

  // Model companion block tokens without adding dependencies. A multi-line
  // cell can contain a full paragraph. A note can open on an earlier line.
  for (const opt of [lines, remove]) {
    const md = create(opt)
    md.core.ruler.before('inline', 'own_paragraphs', state => {
      const tokens = state.tokens
      const wrap = (index, name, tag, start) => {
        const open = new state.Token(name + '_open', tag, 1)
        open.map = [start, tokens[index].map[1]]
        tokens.splice(index + 3, 0, new state.Token(name + '_close', tag, -1))
        tokens.splice(index, 0, open)
      }
      wrap(6, 'footnote', 'aside', 5)
      wrap(3, 'footnote', 'aside', 3)
      wrap(0, 'td', 'td', 0)
      tokens.unshift(new state.Token('table_open', 'table', 1))
      tokens.splice(6, 0, new state.Token('table_close', 'table', -1))
    })
    const blocks = md.parse('★★\n★★★\n\n★公開\n%%注\n\n★注\n本文\n\n%%注\n末尾', {})
      .filter(t => t.type === 'inline')
    const rendered = blocks.map(t => md.renderer.renderInline(t.children, md.options, {}))
    assert.deepEqual(rendered, opt === remove ? ['★★\n★★★', '★公開', '本文', '末尾'] : [
      '★★\n★★★', '★公開\n<span class="percent-comment">%%注</span>',
      '<span class="star-comment">★注</span>\n本文', '<span class="percent-comment">%%注</span>\n末尾',
    ])
  }
}
