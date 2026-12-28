import assert from 'node:assert/strict'
import { analyzeLines, createRuntimePlan } from '../src/analyzer.js'

export const runCommentEntityAssertions = ({ mdit, mdRendererInlineText }) => {
  const pairs = { starComment: true, percentComment: true, commentDeleteDiagnostics: 'strict' }
  const lines = { ...pairs, starCommentLine: true, percentCommentLine: true }
  const paragraphs = { ...pairs, starCommentParagraph: true, percentCommentParagraph: true }
  const remove = { starCommentDelete: true, percentCommentDelete: true }
  const display = [
    '&#9733;公開&#x2605;', '&starf;公開&bigstar;', '&#37;&#37;公開&#x25;&percnt;',
    '%&#37;公開&percnt;%', '&percnt;%公開%&#x25;', '前★公開&#9733;', '前%%公開%&percnt;',
  ]
  const mixed = [
    ['前&#9733;★削除★公開★末', '★削除★', '前★公開★末'],
    ['前&#37;&#37;%%削除%%公開%%末', '%%削除%%', '前%%公開%%末'],
    ['前&percnt;%%%削除%%公開%%末', '%%%削除%%', '前%公開%%末'],
  ]
  for (const options of [pairs, lines, paragraphs]) {
    const { lines: analyzed } = analyzeLines([...display, ...mixed.map(row => row[0])], createRuntimePlan(options))
    for (const line of analyzed) {
      assert.equal(line.lineModeRange, null)
      assert.equal(line.paragraphType, null)
    }
    assert.deepEqual(analyzed.flatMap(line => line.inlineRanges.map(r => r.text)), mixed.map(row => row[1]))
    for (const html of [false, true]) {
      const plain = mdit({ html })
      const decorate = mdit({ html }).use(mdRendererInlineText, options)
      const md = mdit({ html }).use(mdRendererInlineText, { ...options, ...remove })
      const env = {}
      for (const src of display) {
        const expected = plain.renderInline(src)
        for (const parser of [decorate, md]) {
          const tokens = parser.parseInline(src, env)[0].children
          assert.deepEqual(tokens.map(t => [t.type, t.content]), [['text', expected]])
          assert.equal(parser.renderer.renderInline(tokens, parser.options, env), expected)
          assert.equal(parser.render(src + '\n本文', env), '<p>' + expected + '\n本文</p>\n')
          assert.deepEqual(env.rendererInlineTextDiagnostics, [])
        }
      }
      for (const [source, , expected] of mixed) {
        assert.equal(md.renderInline(source), expected)
        assert.equal(md.render(source, env), '<p>' + expected + '</p>\n')
        assert.deepEqual(env.rendererInlineTextDiagnostics, [])
      }
      const multiline = '&#9733;公開★末\n`a\nb`'
      assert.equal(md.render(multiline, env), plain.render(multiline))
      assert.deepEqual(env.rendererInlineTextDiagnostics, [])

      // A shorthand can supply references and escapes without changing
      // state.src. Their origin must survive the host's text_join.
      for (const parser of [decorate, md]) {
        parser.core.ruler.before('inline', 'expand_shorthand', state => {
          state.tokens[1].content = state.env.expanded
        })
        parser.core.ruler.after('inline', 'restore_shorthand', state => {
          state.tokens[1].content = state.src
        })
        for (const expanded of ['&#9733;公開&#9733;', '%&#37;公開%%', '%\\%公開%%']) {
          const env = { expanded }
          assert.equal(parser.render('原稿', env), plain.render(expanded))
          assert.deepEqual(env.rendererInlineTextDiagnostics, [])
        }
      }
    }
  }

  for (const html of [false, true]) {
    const plain = mdit({ html })
    const md = mdit({ html }).use(mdRendererInlineText, { ...pairs, ...remove, ruby: true })
    const decorate = mdit({ html }).use(mdRendererInlineText, pairs)
    // A host escape of just one percent must not complete a marker.
    for (const source of ['%\\%公開%%', '\\%\\%公開%%', '%%公開%\\%']) {
      assert.equal(md.renderInline(source), '%%公開%%')
      assert.equal(decorate.renderInline(source), '%%公開%%')
    }
    for (const [run, kept] of [['\\%%%', '%'], ['\\%%%%', '%%']]) {
      const label = '前' + run + '**注**%%後'
      assert.equal(md.renderInline(label), '前' + kept + '後')
      assert.equal(md.renderInline('[' + label + '](x)'), '<a href="x">前' + kept + '後</a>')
      assert.equal(decorate.renderInline(label), '前' + kept + '<span class="percent-comment">%%**注**%%</span>後')
    }
    assert.equal(md.renderInline('前\uFDD0\uFDD1\\★後\uFDD0\uFDD2&#9733;末'), '前\uFDD0\uFDD1★後\uFDD0\uFDD2★末')
    // A replacement can move or remove a single escaped marker.
    if (html) {
      const edited = mdit({ html }).use(mdRendererInlineText, { ...pairs, ...remove })
      edited.core.ruler.after('text_join', 'edit_escaped_text', ({ tokens }) => {
        tokens[0].children[0].content = '本文★公開★末'
      })
      assert.equal(edited.renderInline('\\★'), '本文★公開★末')
      assert.equal(edited.renderInline('\\%%'), '本文末')
    }
    // No private markers in direct parser output, image alt or nested images.
    const direct = []
    md.inline.parse('前\\★公開\\%%後', md, {}, direct)
    assert.equal(md.renderer.renderInline(direct, md.options, {}), '前★公開%%後')
    for (const marker of ['★', '%%']) {
      const image = '![前' + marker + 'a &amp; "b"' + marker + '後\\' + marker + '](x)'
      const expected = '<img src="x" alt="前' + marker + 'a &amp; &quot;b&quot;' + marker + '後' + marker + '">'
      const parsed = decorate.parseInline(image, {})[0].children
      const comment = parsed[0].children.find(t => t.type === 'html_inline')
      const original = comment.content
      for (let i = 0; i < 2; i++) {
        assert.equal(decorate.renderer.renderInline(parsed, decorate.options, {}), expected)
        assert.equal(comment.content, original)
      }
      assert.equal(md.renderInline(image), '<img src="x" alt="前後' + marker + '">')
      assert.equal(decorate.renderInline('![内' + image + '](y)'), expected.replace('前', '内前').replace('src="x"', 'src="y"'))
    }
    const nested = '前★A&starf;B★中%%C&percnt;D%%後'
    assert.equal(md.renderInline(nested), '前中後')
    assert.equal(md.renderInline('前\\%★注★%公開%%'), '前%%公開%%')
    assert.equal(decorate.renderInline(nested),
      '前<span class="star-comment">★A★B★</span>中<span class="percent-comment">%%C%D%%</span>後')
    assert.equal(md.renderInline('漢字《&#9733;》&#9733;★削除★公開★末'),
      '<ruby>漢字<rp>《</rp><rt>★</rt><rp>》</rp></ruby>★公開★末')
    assert.equal(md.renderInline('前\\★注\\★と&#9733;注★、\\%%注\\%%と&#37;%注%%'), '前★注★と★注★、%%注%%と%%注%%')
    for (const src of ['[&starf;公開&#9733;](x)', '![&starf;公開&#9733;](x)', '前<script>&starf;公開&#9733;</script>後',
      '&amp;#9733;公開&#9733;', '前&#9733;<b>公開★末</b>']) {
      assert.equal(md.render(src), plain.render(src))
    }
    for (const rule of ['fragments_join', 'text_join']) {
      for (const change of ['disable', 'enable']) {
        md[change](rule)
        plain[change](rule)
        assert.equal(md.render(display[0]), plain.render(display[0]))
        assert.equal(md.renderInline('前\\★公開★後'), '前★公開★後')
        assert.equal(md.renderInline('前\\%%公開%%後'), '前%%公開%%後')
      }
    }
  }
}
