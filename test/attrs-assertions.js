import assert from 'node:assert/strict'
import { lateCommentMarkers } from './late-comment-markers.js'
import upstreamAttrs from 'markdown-it-attrs'
import peaceroadAttrs from '@peaceroad/markdown-it-attrs'
import { createRuntimePlan, scanInlineRanges } from '../src/analyzer.js'

export const runAttrsAssertions = ({ mdit, cjkBreaks, strongJa, mdRendererInlineText }) => {
  const pairs = { ruby: true, starComment: true, percentComment: true, figureReference: true }
  const lines = { ...pairs, starCommentLine: true, percentCommentLine: true }
  const remove = { ...lines, starCommentDelete: true, percentCommentDelete: true, commentDeleteDiagnostics: 'strict' }
  const ruby = '<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby>'
  const star = '<span class="star-comment">★注</span>'
  const source = '漢字《かんじ》 ★注★ %%追記%% **図1**{.ref #fig}'
  assert.deepEqual(scanInlineRanges(source, createRuntimePlan(pairs)).map(r => source.slice(r.start, r.end)),
    ['漢字《かんじ》', '★注★', '%%追記%%', '**図1**'])
  const plain = mdit().use(mdRendererInlineText, lines)
  assert.equal(plain.render('★注\n{.n}'), '<p>' + star + '\n{.n}</p>\n')

  for (const attrs of [upstreamAttrs, peaceroadAttrs]) {
    const errors = []
    const options = { fenceAttrsOnPre: false, errorHandler: (_, name) => errors.push(name) }
    const baseline = mdit().use(attrs, options)
    const quoted = '*e*{title="a}b"} 次'
    const tail = attrs === peaceroadAttrs ? ' 次' : 'b&quot;} 次'
    assert.equal(baseline.renderInline(quoted), '<em title="a}b">e</em>' + tail)
    assert.equal(baseline.renderInline('本文\n{.n}'), '本文\n{.n}')
    const expectedErrors = errors.splice(0)
    assert.equal(expectedErrors.length, attrs === peaceroadAttrs ? 0 : 1)

    for (const first of [false, true]) {
      const parser = mdit({ html: true })
      if (first) parser.use(attrs, options)
      parser.use(mdRendererInlineText, remove)
      if (!first) parser.use(attrs, options)
      assert.equal(parser.render('*語*{.n}&#9733;公開&#9733; {.p}'),
        '<p class="p"><em class="n">語</em>★公開★</p>\n')
      assert.equal(parser.render('本文&#37;%公開%&percnt; {.p}'), '<p class="p">本文%%公開%%</p>\n')
      assert.equal(parser.render('本文 {title="\\★"}'), '<p title="★">本文</p>\n')
      assert.equal(parser.renderInline('[文](x){title="\\%%"}'), '<a href="x" title="%%">文</a>')
      assert.equal(parser.renderInline('*語*{.n}\\★公開★'), '<em class="n">語</em>★公開★')
    }

    // cgm installs CJK early but leaves its core transform after attrs.
    const make = (order, renderer, filters = {}) => {
      const md = mdit({ linkify: true })
      for (const plugin of order) {
        if (plugin === 'a') md.use(attrs, { ...options, ...filters })
        if (plugin === 'r') md.use(mdRendererInlineText, renderer)
        if (plugin === 'c') md.use(cjkBreaks, { either: true, normalizeSoftBreaks: true, spaceAfterPunctuation: 'half' })
        if (plugin === 's') md.use(strongJa, { mditAttrs: true, coreRulesBeforePostprocess: [] })
      }
      return md
    }
    for (const order of ['ar', 'ra', 'cars', 'scar', 'rasc', 'rcsa', 'asrc', 'srac']) {
      const cjk = order.includes('c')
      const md = make(order, pairs)
      const env = {}
      assert.equal(md.renderInline(quoted), baseline.renderInline(quoted))
      assert.equal(md.render(source, env), '<p>' + ruby + ' <span class="star-comment">★注★</span> '
        + '<span class="percent-comment">%%追記%%</span> <span class="ref f-ref" id="fig">図1</span></p>\n')
      const mixed = '文！\n**「強」**{.bold} [文](./a){.link}  {.n}'
      assert.equal(md.render(mixed, env), '<p class="n">文！' + (cjk ? ' ' : '\n')
        + '<strong class="bold">「強」</strong> <a href="./a" class="link">文</a> </p>\n')
      const tokens = md.parse(mixed, env)
      assert.equal(tokens[0].attrGet('class'), 'n')
      for (const [type, cls] of [['strong_open', 'bold'], ['link_open', 'link']]) {
        assert.equal(tokens[1].children.find(t => t.type === type).attrGet('class'), cls)
      }
      assert.equal(md.render('漢字《かんじ》&#32;  {.n}'), '<p class="n">' + ruby + '  </p>\n')
      assert.equal(md.render('漢字《かんじ》  \n{.n}'), '<p class="n">' + ruby + '<br>\n</p>\n')
      assert.equal(md.render('文&#10;次\n{.n}'), '<p class="n">文\n次</p>\n')
      const decorated = make(order, lines)
      if (cjk) {
        const names = decorated.core.ruler.__rules__.map(rule => rule.name)
        assert.ok(names.indexOf('curly_attributes') < names.indexOf('cjk_breaks'))
        assert.ok(names.indexOf('cjk_breaks') < names.indexOf('inline_ruler_convert'))
      }
      assert.equal(decorated.render('漢字《かんじ》！\n★注\n{.n}'),
        '<p class="n">' + ruby + '！' + (cjk ? ' ' : '\n') + star + '</p>\n')
      assert.equal(decorated.render('★注\n![図](x.jpg){.pic}\n{.n}'),
        '<p class="n">' + star + (cjk ? '' : '\n') + '<img src="x.jpg" alt="図" class="pic"></p>\n')
      assert.equal(decorated.render('%%注\n{.n}'), '<p class="n"><span class="percent-comment">%%注</span></p>\n')
      assert.equal(decorated.renderInline('★注\n{.n}'), '★注' + (cjk ? '' : '\n') + '{.n}')
      assert.deepEqual(errors.splice(0), cjk ? [] : expectedErrors)
      const fragments = make(order, { ...lines, commentLineIncludeNonBody: true })
      assert.equal(fragments.renderInline('★注\n{.n}'), star + (cjk ? '' : '\n') + '{.n}')
      assert.deepEqual(errors.splice(0), cjk ? [] : expectedErrors)
      const filtered = make(order, lines, { allowedAttributes: ['class'], allowedAttributeValues: ['keep'] })
      assert.equal(filtered.render('★注\n{.drop #keep}'), '<p>' + star + '</p>\n')
      const strict = make(order, remove)
      assert.equal(strict.render('★行\n前★注★[本%%確認%%文](x){.link}\n{.n}'),
        '<p class="n">前<a href="x" class="link">本文</a></p>\n')
      assert.equal(strict.render('★注\n本文\n{.n}', env), '<p class="n">本文</p>\n')
      assert.equal(strict.render('%%注\n{.n}', env), '')
      assert.equal(strict.render('&#9733;注\n{.n}', env), '<p class="n">★注</p>\n')
      assert.equal(strict.render('本文\n&#9733;注\n{.n}', env),
        '<p class="n">本文' + (cjk ? '' : '\n') + '★注</p>\n')
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      assert.equal(strict.render('本文', env), '<p>本文</p>\n')
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])
    }

    const custom = make('ra', lines, { leftDelimiter: '[', rightDelimiter: ']' })
    assert.equal(custom.render('★注\n[.n]'), '<p class="n">' + star + '</p>\n')
    // Reproduce footnote-here's generated edges without a runtime dependency.
    const withNote = (mode, before, after) => {
      const md = make('ra', mode)
      md.renderer.rules.footnote_anchor = () => '[1]'
      assert.equal(typeof md.renderer.rules.footnote_space, 'function')
      md.core.ruler.after('linkify', 'footnote_anchor', state => {
        const children = state.tokens[1].children
        if (before) children.unshift(new state.Token('footnote_anchor', '', 0), new state.Token('footnote_space', '', 0))
        if (after) {
          const link = new state.Token('html_inline', '', 0)
          link.content = '<a href="#ref">↩</a>'
          children.push(new state.Token('footnote_space', '', 0), link)
        }
      })
      return md
    }
    const customSpace = mdit()
    const renderSpace = () => '&nbsp;'
    customSpace.renderer.rules.footnote_space = renderSpace
    customSpace.use(mdRendererInlineText, lines)
    assert.equal(customSpace.renderer.rules.footnote_space, renderSpace)
    const note = withNote(lines, true, true)
    assert.equal(note.render('★注\n{.n}'), '<p class="n">[1] ' + star + ' <a href="#ref">↩</a></p>\n')
    assert.equal(note.render('本文\n★注'), '<p>[1] 本文\n' + star + ' <a href="#ref">↩</a></p>\n')
    const late = withNote(remove, true, true).use(lateCommentMarkers)
    assert.equal(late.render('&#9733;注'), '<p>[1] ★注 <a href="#ref">↩</a></p>\n')
    for (const body of ['@★注\n本文', '本文\n@★注']) {
      assert.equal(late.render(body), '<p>[1] 本文 <a href="#ref">↩</a></p>\n')
    }
    assert.equal(late.render('@★注'), '<p>[1] <a href="#ref">↩</a></p>\n')
    assert.equal(withNote(remove, true, false).use(lateCommentMarkers).render('@★注'), '<p>[1]</p>\n')
    assert.equal(withNote(remove, false, true).use(lateCommentMarkers).render('@★注'), '<p><a href="#ref">↩</a></p>\n')

    const paragraph = make('ar', { starComment: true, starCommentParagraph: true, starCommentParagraphClass: 'note' })
    assert.equal(paragraph.render('★注 {.n}'), '<p class="n note">★注</p>\n')
    const toggled = make('ra', lines)
    const marked = '★注\n{.n}'
    const decorated = '<p class="n">' + star + '</p>\n'
    assert.equal(toggled.render(marked), decorated)
    toggled.disable('curly_attributes')
    assert.equal(toggled.render(marked), plain.render(marked))
    toggled.enable('curly_attributes')
    assert.equal(toggled.render(marked), decorated)

    const replaced = make('ar', lines)
    replaced.core.ruler.before('curly_attributes', 'replace_inline', state => {
      const block = state.tokens[1]
      state.tokens[1] = Object.assign(new state.Token('inline', '', 0), block, { children: block.children.slice() })
    })
    // Mix ordinary text, a hard break and two consumed soft breaks.
    const mixedBreaks = '★注\n本文\n\n★注  \n次\n\n' + marked + '\n\n' + marked
    const expected = '<p>' + star + '\n本文</p>\n<p>' + star + '<br>\n次</p>\n' + decorated.repeat(2)
    assert.equal(toggled.render(mixedBreaks), expected)
    assert.equal(replaced.render(mixedBreaks), expected)
    for (const timing of ['before', 'after']) {
      const lostTail = make('ra', remove).use(lateCommentMarkers)
      lostTail.core.ruler[timing]('curly_attributes', 'drop_unrelated_line', state => {
        state.tokens[1].children.splice(-2)
      })
      assert.throws(() => lostTail.render('@★注\n本文'), { code: 'ERR_COMMENT_DELETE_SKIPPED' })
    }
    const lost = make('ar', remove).use(lateCommentMarkers)
    lost.core.ruler.before('text_join', 'drop_real_break', state => {
      state.tokens[1].children.splice(1, 1)
    })
    assert.throws(() => lost.render('本文\n@★注\n{.n}'), { code: 'ERR_COMMENT_DELETE_SKIPPED' })
    assert.deepEqual(errors, [])
  }
}
