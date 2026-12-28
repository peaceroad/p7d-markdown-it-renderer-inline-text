import assert from 'assert'
import { runCjkLineAssertions } from './cjk-line-assertions.js'

export const runOptionAssertions = ({ mdit, cjkBreaks, figureWithPCaption, strongJa, mdRendererInlineText }) => {
  // Lock the host contracts used by this plugin. markdown-it 15 reference
  // metadata, when present, must survive late inline-token transforms.
  {
    const md = mdit().use(mdRendererInlineText, { figureReferenceAuto: true })
    assert.strictEqual(typeof md.utils.escapeHtml, 'function')
    assert.ok(Array.isArray(md.core.ruler.__rules__))
    for (const method of ['push', 'after', 'before', 'at']) {
      assert.strictEqual(typeof md.core.ruler[method], 'function')
    }

    const tokens = md.parse('[reference][X] （図1）\n\n[X]: /figure', {})
    const inline = tokens.find((token) => token.type === 'inline')
    const linkOpen = inline.children.find((token) => token.type === 'link_open')
    if (linkOpen.meta) assert.strictEqual(linkOpen.meta.label, 'X')
    assert.ok(inline.children.some((token) => token.type === 'figure_reference_open'))
  }

  // Rules installed before markdown-it's escape rule must preserve hardbreak semantics.
  {
    const src = 'A\\  \nB'
    const expected = mdit().render(src)
    const actual = mdit().use(mdRendererInlineText, {
      starComment: true,
      percentComment: true,
    }).render(src)
    assert.strictEqual(actual, expected)
  }

  // A long run skipped by the marker rule belongs to markdown-it. A
  // following independent run must still honor parity, also in link labels.
  for (const html of [false, true]) {
    const md = mdit({ html }).use(mdRendererInlineText, { starComment: true, percentComment: true })
    const slashes = '\\'.repeat(4096)
    const prefix = mdit({ html }).renderInline(slashes + 'a')
    assert.strictEqual(
      md.renderInline(slashes + 'a\\\\★注★'),
      prefix + '\\<span class="star-comment">★注★</span>',
    )
    assert.strictEqual(
      md.renderInline('[' + slashes + 'a\\%%注%%](x)'),
      '<a href="x">' + prefix + '%%注%%</a>',
    )
  }

  // Core/inline anchors remain available across markdown-it built-in presets.
  {
    for (const preset of ['default', 'commonmark', 'zero']) {
      const md = mdit(preset).use(mdRendererInlineText, {
        ruby: true,
        starComment: true,
        percentComment: true,
        figureReference: true,
      })
      const html = md.render('前★星★後%%注%% 漢字《かんじ》 （図A）')
      assert.ok(html.includes('<span class="star-comment">★星★</span>'), preset)
      assert.ok(html.includes('<span class="percent-comment">%%注%%</span>'), preset)
      assert.ok(html.includes('<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby>'), preset)
      assert.ok(html.includes('（<span class="f-ref">図A</span>）'), preset)
    }
  }

  // Figure references wrap only the label/identifier while preserving paired parentheses.
  {
    const examples = [
      ['（図1）', '（<span class="f-ref">図1</span>）'],
      ['（図１）', '（<span class="f-ref">図１</span>）'],
      ['（図A）', '（<span class="f-ref">図A</span>）'],
      ['（図Ａ）', '（<span class="f-ref">図Ａ</span>）'],
      ['（図1.1）', '（<span class="f-ref">図1.1</span>）'],
      ['（図A.1）', '（<span class="f-ref">図A.1</span>）'],
      ['（図1-1）', '（<span class="f-ref">図1-1</span>）'],
      ['（図A-1）', '（<span class="f-ref">図A-1</span>）'],
      ['(図A-1)', '(<span class="f-ref">図A-1</span>)'],
      ['（Figure 1）', '（<span class="f-ref">Figure 1</span>）'],
      ['（Figure A.1）', '（<span class="f-ref">Figure A.1</span>）'],
      ['(Figure 1-1)', '(<span class="f-ref">Figure 1-1</span>)'],
      ['(Figure Ａ-１)', '(<span class="f-ref">Figure Ａ-１</span>)'],
      ['（Figure.1）', '（<span class="f-ref">Figure.1</span>）'],
      ['(Figure.A-1)', '(<span class="f-ref">Figure.A-1</span>)'],
      ['(Figure.A.1)', '(<span class="f-ref">Figure.A.1</span>)'],
      ['(Fig 1)', '(<span class="f-ref">Fig 1</span>)'],
      ['（Fig A.1）', '（<span class="f-ref">Fig A.1</span>）'],
      ['(Fig.1)', '(<span class="f-ref">Fig.1</span>)'],
      ['(Fig.A-1)', '(<span class="f-ref">Fig.A-1</span>)'],
      ['(Fig.A.1)', '(<span class="f-ref">Fig.A.1</span>)'],
      ['(Fig. 1)', '(<span class="f-ref">Fig. 1</span>)'],
      ['（Fig.　Ａ-１）', '（<span class="f-ref">Fig.　Ａ-１</span>）'],
      ['（図3、4）', '（<span class="f-ref">図3、4</span>）'],
      ['（図3、図4）', '（<span class="f-ref">図3、図4</span>）'],
      ['（図A-1、B-1、図C.1）', '（<span class="f-ref">図A-1、B-1、図C.1</span>）'],
      ['(Figure 3, Figure 4)', '(<span class="f-ref">Figure 3, Figure 4</span>)'],
      ['(Figure 3, Figure 4, and Figure 5)', '(<span class="f-ref">Figure 3, Figure 4, and Figure 5</span>)'],
      ['(Fig. 3 and Fig. 4)', '(<span class="f-ref">Fig. 3 and Fig. 4</span>)'],
      ['(Figures 3 and 4)', '(<span class="f-ref">Figures 3 and 4</span>)'],
      ['(Figures 3, 4, and 5)', '(<span class="f-ref">Figures 3, 4, and 5</span>)'],
      ['(Figs. A-1 and B.2)', '(<span class="f-ref">Figs. A-1 and B.2</span>)'],
      ['(Figs. 3, 4 and 5)', '(<span class="f-ref">Figs. 3, 4 and 5</span>)'],
    ]
    for (const html of [false, true]) {
      const md = mdit({ html }).use(mdRendererInlineText, { figureReference: true })
      for (const [src, expected] of examples) {
        assert.strictEqual(md.renderInline(src), expected, `${html}:${src}`)
      }
    }
  }

  // Automatic and manual figure-reference modes are independent and composable.
  {
    const source = '（図1）（**図1**） **Figure 1** *Fig. A-1* **通常**'
    assert.strictEqual(
      mdit().use(mdRendererInlineText, { figureReferenceAuto: true }).renderInline(source),
      '（<span class="f-ref">図1</span>）（<strong>図1</strong>）'
        + ' <strong>Figure 1</strong> <em>Fig. A-1</em> <strong>通常</strong>',
    )
    assert.strictEqual(
      mdit().use(mdRendererInlineText, { figureReferenceManual: true }).renderInline(source),
      '（図1）（<span class="f-ref">図1</span>）'
        + ' <span class="f-ref">Figure 1</span> <span class="f-ref">Fig. A-1</span> <strong>通常</strong>',
    )
    assert.strictEqual(
      mdit().use(mdRendererInlineText, {
        figureReferenceAuto: true,
        figureReferenceManual: true,
      }).renderInline(source),
      '（<span class="f-ref">図1</span>）（<span class="f-ref">図1</span>）'
        + ' <span class="f-ref">Figure 1</span> <span class="f-ref">Fig. A-1</span> <strong>通常</strong>',
    )
    assert.strictEqual(
      mdit().use(mdRendererInlineText, { figureReference: true }).renderInline(source),
      '（<span class="f-ref">図1</span>）（<span class="f-ref">図1</span>）'
        + ' <span class="f-ref">Figure 1</span> <span class="f-ref">Fig. A-1</span> <strong>通常</strong>',
    )
  }

  // The figureReference shorthand enables both modes; explicit mode options win independently.
  {
    assert.strictEqual(
      mdit().use(mdRendererInlineText, {
        figureReference: true,
        figureReferenceAuto: false,
      }).renderInline('（図1） **図1**'),
      '（図1） <span class="f-ref">図1</span>',
    )
    assert.strictEqual(
      mdit().use(mdRendererInlineText, {
        figureReference: true,
        figureReferenceManual: false,
      }).renderInline('（図1） **図1**'),
      '（<span class="f-ref">図1</span>） <strong>図1</strong>',
    )
  }

  // Manual mode consumes only exact asterisk-marked references and uses the configured tag.
  {
    const md = mdit().use(mdRendererInlineText, { figureReferenceManual: true })
    assert.strictEqual(
      md.renderInline('**図Ａ-１** *Figure.A.1* [**Fig. 1**](#fig-1)'),
      '<span class="f-ref">図Ａ-１</span> <span class="f-ref">Figure.A.1</span>'
        + ' <a href="#fig-1"><span class="f-ref">Fig. 1</span></a>',
    )
    assert.strictEqual(
      md.renderInline('**図3、4** *Figure 3, Figure 4* **Figures 5 and 6** *Figs. A-1, B-1, and C-1*'),
      '<span class="f-ref">図3、4</span> <span class="f-ref">Figure 3, Figure 4</span>'
        + ' <span class="f-ref">Figures 5 and 6</span> <span class="f-ref">Figs. A-1, B-1, and C-1</span>',
    )
    assert.strictEqual(
      md.renderInline('**図a** ** 図1 ** ***図1*** _図1_ `**図1**`'),
      '<strong>図a</strong> ** 図1 ** <em><strong>図1</strong></em>'
        + ' <em>図1</em> <code>**図1**</code>',
    )
    assert.strictEqual(
      md.renderInline('*図1*** **図1*** ***図1** \\**図1*'),
      '<em>図1</em>** <strong>図1</strong>* *<strong>図1</strong> *<em>図1</em>',
    )
    assert.strictEqual(
      md.renderInline(
        '**Figure 3, 4** *Figures 3* **Figure 3, Fig. 4** *図3、、4*'
          + ' **Figure 3, and Figure 4** *Figures 3, and 4*',
      ),
      '<strong>Figure 3, 4</strong> <em>Figures 3</em>'
        + ' <strong>Figure 3, Fig. 4</strong> <em>図3、、4</em>'
        + ' <strong>Figure 3, and Figure 4</strong> <em>Figures 3, and 4</em>',
    )
    const children = md.parseInline('**図1** *Figure A*', {})[0].children
    assert.deepStrictEqual(
      children.filter((token) => token.type.startsWith('figure_reference')).map((token) => ({
        type: token.type,
        tag: token.tag,
        nesting: token.nesting,
        markup: token.markup,
        attrs: token.attrs,
      })),
      [
        {
          type: 'figure_reference_open',
          tag: 'span',
          nesting: 1,
          markup: '**',
          attrs: [['class', 'f-ref']],
        },
        {
          type: 'figure_reference_close',
          tag: 'span',
          nesting: -1,
          markup: '**',
          attrs: null,
        },
        {
          type: 'figure_reference_open',
          tag: 'span',
          nesting: 1,
          markup: '*',
          attrs: [['class', 'f-ref']],
        },
        {
          type: 'figure_reference_close',
          tag: 'span',
          nesting: -1,
          markup: '*',
          attrs: null,
        },
      ],
    )
    assert.strictEqual(
      mdit({ html: true }).use(mdRendererInlineText, { figureReferenceManual: true }).renderInline('**図1**'),
      '<span class="f-ref">図1</span>',
    )
    assert.strictEqual(
      mdit({ html: true }).use(mdRendererInlineText, { figureReferenceManual: true })
        .renderInline('<script>**Figure 1**</script>'),
      '<script><strong>Figure 1</strong></script>',
    )
    assert.strictEqual(
      mdit({ html: false }).use(mdRendererInlineText, { figureReferenceManual: true })
        .renderInline('<script>**Figure 1**</script>'),
      '&lt;script&gt;<span class="f-ref">Figure 1</span>&lt;/script&gt;',
    )
    assert.strictEqual(
      mdit('commonmark').use(mdRendererInlineText, { figureReferenceManual: true }).renderInline('**図1**'),
      '<span class="f-ref">図1</span>',
    )
    assert.strictEqual(
      mdit('zero').use(mdRendererInlineText, { figureReferenceManual: true }).renderInline('**図1**'),
      '**図1**',
    )

    const annotateStrong = (instance) => {
      instance.core.ruler.after('inline', 'annotate_strong_for_figure_reference_test', (state) => {
        const open = state.tokens[0] && state.tokens[0].children
          ? state.tokens[0].children.find((token) => token.type === 'strong_open')
          : null
        if (!open) return
        open.attrSet('class', 'existing')
        open.meta = { thirdParty: true }
      })
    }
    const annotated = mdit()
      .use(mdRendererInlineText, { figureReferenceManual: true })
      .use(annotateStrong)
      .parseInline('**図1**', {})[0].children.find((token) => token.type === 'figure_reference_open')
    assert.strictEqual(annotated.attrGet('class'), 'existing f-ref')
    assert.deepStrictEqual(annotated.meta, { thirdParty: true })

    const markerTags = mdit().use(mdRendererInlineText, {
      figureReferenceManual: true,
      figureReferenceManualTagFromMarker: true,
    })
    assert.strictEqual(
      markerTags.renderInline('**図1** *Figure A*'),
      '<b class="f-ref">図1</b> <i class="f-ref">Figure A</i>',
    )
  }

  // Caption detection owns plain caption labels before manual reference retagging runs.
  {
    const source = '図1　A caption. **図2**\n\n![cat](figure.jpg)\n\n本文で **図1、図2** を参照。'
    const expected = '<figure class="f-img">\n'
      + '<figcaption><span class="f-img-label">図1<span class="f-img-label-joint">　</span></span>'
      + 'A caption. <span class="f-ref">図2</span></figcaption>\n'
      + '<img src="figure.jpg" alt="cat">\n'
      + '</figure>\n'
      + '<p>本文で <span class="f-ref">図1、図2</span> を参照。</p>\n'
    const option = { figureReferenceAuto: true, figureReferenceManual: true }
    const inlineFirst = mdit().use(mdRendererInlineText, option).use(figureWithPCaption)
    const figureFirst = mdit().use(figureWithPCaption).use(mdRendererInlineText, option)
    assert.strictEqual(inlineFirst.render(source), expected)
    assert.strictEqual(figureFirst.render(source), expected)

    const boldCaption = mdit()
      .use(mdRendererInlineText, option)
      .use(figureWithPCaption, { bLabel: true })
      .render('図1　A caption.\n\n![cat](figure.jpg)')
    assert.ok(boldCaption.includes('<b class="f-img-label">図1'))
    assert.ok(!boldCaption.includes('class="f-ref"'))

    const strongCaption = mdit()
      .use(figureWithPCaption, { strongLabel: true })
      .use(mdRendererInlineText, option)
      .render('Figure 1. A caption.\n\n![cat](figure.jpg)')
    assert.ok(strongCaption.includes('<strong class="f-img-label">Figure 1'))
    assert.ok(!strongCaption.includes('class="f-ref"'))
  }

  // Figure references work in list text and preserve surrounding whitespace.
  {
    const md = mdit().use(mdRendererInlineText, { figureReference: true })
    assert.strictEqual(
      md.render('- 本文（図A.1）参照\n- See (Figure 1-1).'),
      '<ul>\n'
        + '<li>本文（<span class="f-ref">図A.1</span>）参照</li>\n'
        + '<li>See (<span class="f-ref">Figure 1-1</span>).</li>\n'
        + '</ul>\n',
    )
    assert.strictEqual(
      md.renderInline(' (Figure A) '),
      ' (<span class="f-ref">Figure A</span>) ',
    )
  }

  // Figure-reference wrappers use balanced inline tokens and the default renderer.
  {
    const md = mdit().use(mdRendererInlineText, { figureReference: true })
    const children = md.parseInline('前（図A.1）後', {})[0].children
    assert.deepStrictEqual(
      children.map((token) => ({
        type: token.type,
        tag: token.tag,
        nesting: token.nesting,
        level: token.level,
        content: token.content,
        attrs: token.attrs,
      })),
      [
        { type: 'text', tag: '', nesting: 0, level: 0, content: '前（', attrs: null },
        {
          type: 'figure_reference_open',
          tag: 'span',
          nesting: 1,
          level: 0,
          content: '',
          attrs: [['class', 'f-ref']],
        },
        { type: 'text', tag: '', nesting: 0, level: 1, content: '図A.1', attrs: null },
        {
          type: 'figure_reference_close',
          tag: 'span',
          nesting: -1,
          level: 0,
          content: '',
          attrs: null,
        },
        { type: 'text', tag: '', nesting: 0, level: 0, content: '）後', attrs: null },
      ],
    )
    assert.strictEqual(md.renderer.rules.figure_reference_open, undefined)
    assert.strictEqual(md.renderer.rules.figure_reference_close, undefined)
  }

  // Figure-reference tag/class options are normalized and safely rendered.
  {
    const mdBold = mdit().use(mdRendererInlineText, {
      figureReference: true,
      figureReferenceTag: ' B ',
      figureReferenceClass: ' figure-number ',
    })
    assert.strictEqual(
      mdBold.renderInline('（図A）'),
      '（<b class="figure-number">図A</b>）',
    )
    assert.strictEqual(
      mdBold.renderInline('**図A** *Fig. 1*'),
      '<b class="figure-number">図A</b> <b class="figure-number">Fig. 1</b>',
    )

    const mdItalic = mdit().use(mdRendererInlineText, {
      figureReference: true,
      figureReferenceTag: 'i',
      figureReferenceClass: 'x" onclick="a&b',
    })
    assert.strictEqual(
      mdItalic.renderInline('(Figure 1)'),
      '(<i class="x&quot; onclick=&quot;a&amp;b">Figure 1</i>)',
    )
    assert.strictEqual(
      mdit().use(mdRendererInlineText, {
        figureReferenceManual: true,
        figureReferenceTag: 'i',
        figureReferenceClass: 'x" onclick="a&b',
      }).renderInline('**図1**'),
      '<i class="x&quot; onclick=&quot;a&amp;b">図1</i>',
    )

    assert.throws(
      () => mdit().use(mdRendererInlineText, {
        figureReference: true,
        figureReferenceTag: 'script',
      }),
      /figureReferenceTag must be one of: span, b, i/,
    )
  }

  // Figure-reference matching is fail-closed and honors Markdown/HTML boundaries.
  {
    const md = mdit({ html: true }).use(mdRendererInlineText, {
      figureReference: true,
      starComment: true,
    })
    assert.strictEqual(
      md.renderInline(
        '（figure 1） （fig. 1） (FIG.1) （図a） （図1_1） (Figure A.1）'
          + ' （図１．１） （図Ａ－１） （Figure．1） (Figure.A－1)'
          + ' （図1：1） (Figure-1) (Figure .1) (Fig-1) (Fig .1)'
          + ' （図3、、4） (Figure 3, 4) (Figure 3, Figure, 4)'
          + ' （図3，4） (Figure 3， Figure 4)'
          + ' (Figures, 3 and 4) (Figures 3) (Figures 3, 4)'
          + ' (Figures 3 & 4) (Figure 3, Fig. 4)'
          + ' (Figure 3, and Figure 4) (Figures 3, and 4)',
      ),
      '（figure 1） （fig. 1） (FIG.1) （図a） （図1_1） (Figure A.1）'
        + ' （図１．１） （図Ａ－１） （Figure．1） (Figure.A－1)'
        + ' （図1：1） (Figure-1) (Figure .1) (Fig-1) (Fig .1)'
        + ' （図3、、4） (Figure 3, 4) (Figure 3, Figure, 4)'
        + ' （図3，4） (Figure 3， Figure 4)'
        + ' (Figures, 3 and 4) (Figures 3) (Figures 3, 4)'
        + ' (Figures 3 &amp; 4) (Figure 3, Fig. 4)'
        + ' (Figure 3, and Figure 4) (Figures 3, and 4)',
    )
    assert.strictEqual(
      md.renderInline('Figures 3 and 4; Figure 3, Figure 4'),
      'Figures 3 and 4; Figure 3, Figure 4',
    )
    assert.strictEqual(
      md.renderInline('`（図1）` [（図A）](https://example.test/(Figure%201)) <i title="(Figure 2)">x</i>'),
      '<code>（図1）</code> <a href="https://example.test/(Figure%201)">（<span class="f-ref">図A</span>）</a> <i title="(Figure 2)">x</i>',
    )
    assert.strictEqual(
      md.renderInline('![（図1）](figure.png)'),
      '<img src="figure.png" alt="（図1）">',
    )
    assert.strictEqual(
      md.renderInline('[x（図1）](https://example.test)'),
      '<a href="https://example.test">x（<span class="f-ref">図1</span>）</a>',
    )
    assert.strictEqual(
      md.renderInline('a[（図1）x'),
      'a[（<span class="f-ref">図1</span>）x',
    )
    assert.strictEqual(
      md.renderInline('<script>（図1）★注★</script><span>（図2）</span>'),
      '<script>（図1）★注★</script><span>（<span class="f-ref">図2</span>）</span>',
    )
    assert.strictEqual(
      md.renderInline('<style>(Figure 1)</style><textarea>（図A）</textarea><title>（図1）</title>'),
      '<style>(Figure 1)</style><textarea>（図A）</textarea><title>（図1）</title>',
    )
    assert.strictEqual(
      md.renderInline('<script><b>（図1）★注★</b></script>（図2）★外★'),
      '<script><b>（図1）★注★</b></script>（<span class="f-ref">図2</span>）<span class="star-comment">★外★</span>',
    )
    assert.strictEqual(
      md.renderInline('\\(Figure 1) (Figure 2)'),
      '(Figure 1) (<span class="f-ref">Figure 2</span>)',
    )
    assert.strictEqual(md.renderInline('\\（図1）'), '\\（図1）')
    assert.strictEqual(
      md.renderInline('\\\\（図1）'),
      '\\（<span class="f-ref">図1</span>）',
    )

    const mdText = mdit({ html: false }).use(mdRendererInlineText, {
      figureReference: true,
    })
    assert.strictEqual(
      mdText.renderInline('<i title="(Figure 2)">x</i>'),
      '&lt;i title=&quot;(<span class="f-ref">Figure 2</span>)&quot;&gt;x&lt;/i&gt;',
    )
  }

  // The shared preparse chooses the earliest figure/comment candidate.
  {
    const md = mdit().use(mdRendererInlineText, {
      figureReference: true,
      starComment: true,
      percentComment: true,
    })
    assert.strictEqual(
      md.renderInline('前（図1）★注★後'),
      '前（<span class="f-ref">図1</span>）<span class="star-comment">★注★</span>後',
    )
    assert.strictEqual(
      md.renderInline('前★注★（図1）後'),
      '前<span class="star-comment">★注★</span>（<span class="f-ref">図1</span>）後',
    )
    assert.strictEqual(
      md.renderInline('前★（図1）★後'),
      '前<span class="star-comment">★（図1）★</span>後',
    )
    assert.strictEqual(
      md.renderInline('前%%（図1）%%後'),
      '前<span class="percent-comment">%%（図1）%%</span>後',
    )
    assert.strictEqual(
      md.renderInline('前（図A）%%注%%後'),
      '前（<span class="f-ref">図A</span>）<span class="percent-comment">%%注%%</span>後',
    )
    assert.strictEqual(
      md.renderInline('前%%注%%（図A）後'),
      '前<span class="percent-comment">%%注%%</span>（<span class="f-ref">図A</span>）後',
    )
    assert.strictEqual(
      md.renderInline('前★未完 （図1）後'),
      '前★未完 （<span class="f-ref">図1</span>）後',
    )
    assert.strictEqual(
      md.renderInline('前%%未完 （図A）後'),
      '前%%未完 （<span class="f-ref">図A</span>）後',
    )
  }

  // Figure-reference tokens remain balanced inside line/paragraph comment wrappers.
  {
    const mdLine = mdit().use(mdRendererInlineText, {
      figureReference: true,
      starComment: true,
      starCommentLine: true,
    })
    assert.strictEqual(
      mdLine.render('★参照（図1）'),
      '<p><span class="star-comment">★参照（<span class="f-ref">図1</span>）</span></p>\n',
    )

    const mdParagraphClass = mdit().use(mdRendererInlineText, {
      figureReference: true,
      percentComment: true,
      percentCommentParagraph: true,
      percentCommentParagraphClass: true,
    })
    assert.strictEqual(
      mdParagraphClass.render('%%See (Figure A.1)'),
      '<p class="percent-comment">%%See (<span class="f-ref">Figure A.1</span>)</p>\n',
    )
  }

  // html:false: inline ★/%% pairs are fixed before markdown inline parsing
  {
    const md = mdit().use(mdRendererInlineText, {
      ruby: true,
      starComment: true,
      percentComment: true,
    })
    assert.strictEqual(
      md.render('**前★A**B★後'),
      '<p>**前<span class="star-comment">★A**B★</span>後</p>\n',
    )
    assert.strictEqual(
      md.render('**前%%A**B%%後'),
      '<p>**前<span class="percent-comment">%%A**B%%</span>後</p>\n',
    )
    assert.strictEqual(
      md.render('前★漢字《ない》★後 漢字《そと》'),
      '<p>前<span class="star-comment">★漢字《ない》★</span>後 <ruby>漢字<rp>《</rp><rt>そと</rt><rp>》</rp></ruby></p>\n',
    )
    assert.strictEqual(
      md.render('前★<b>x</b>★後'),
      '<p>前<span class="star-comment">★&lt;b&gt;x&lt;/b&gt;★</span>後</p>\n',
    )
    assert.strictEqual(
      md.render('案内:<RUBY>寿司《すし》</RUBY>です。'),
      '<p>案内:<ruby>寿司<rp>《</rp><rt>すし</rt><rp>》</rp></ruby>です。</p>\n',
    )
    assert.strictEqual(
      md.render('案内:<RUBY>寿司《すし》です。'),
      '<p>案内:&lt;RUBY&gt;<ruby>寿司<rp>《</rp><rt>すし</rt><rp>》</rp></ruby>です。</p>\n',
    )
    assert.strictEqual(md.render('\\★x★'), '<p>★x★</p>\n')
    assert.strictEqual(md.render('\\%%x%%'), '<p>%%x%%</p>\n')
    assert.strictEqual(
      md.render('\uFDD0prefix ★x★ \uFDD2suffix %%y%%'),
      '<p>\uFDD0prefix <span class="star-comment">★x★</span> \uFDD2suffix <span class="percent-comment">%%y%%</span></p>\n',
    )
  }

  // html:true: inline ★/%% preparse is also enabled (marker-priority path)
  {
    const md = mdit({ html: true }).use(mdRendererInlineText, {
      ruby: true,
      starComment: true,
      percentComment: true,
    })
    const baselineMd = mdit({ html: true })
    assert.strictEqual(
      md.render('文章中の★スターコメント★は処理されます。'),
      '<p>文章中の<span class="star-comment">★スターコメント★</span>は処理されます。</p>\n',
    )
    assert.strictEqual(
      md.render('**前★A**B★後'),
      '<p>**前<span class="star-comment">★A**B★</span>後</p>\n',
    )
    assert.strictEqual(
      md.render('**前%%A**B%%後'),
      '<p>**前<span class="percent-comment">%%A**B%%</span>後</p>\n',
    )
    assert.strictEqual(
      md.render('前<span title="★x★ %%y%% 漢字《かんじ》">漢字《ほんぶん》</span>後'),
      '<p>前<span title="★x★ %%y%% 漢字《かんじ》"><ruby>漢字<rp>《</rp><rt>ほんぶん</rt><rp>》</rp></ruby></span>後</p>\n',
    )
    assert.strictEqual(
      md.render('案内:<RUBY>寿司《すし》</RUBY>です。'),
      '<p>案内:<RUBY>寿司<rp>《</rp><rt>すし</rt><rp>》</rp></RUBY>です。</p>\n',
    )
    assert.strictEqual(
      md.render('案内:<RUBY>寿司《すし》です。'),
      '<p>案内:<RUBY><ruby>寿司<rp>《</rp><rt>すし</rt><rp>》</rp></ruby>です。</p>\n',
    )
    assert.strictEqual(
      md.render('<code>★★</code>'),
      '<p><code>★★</code></p>\n',
    )
    assert.strictEqual(
      md.render('★あああ<span>aaaa</span>あああ★'),
      '<p><span class="star-comment">★あああ<span>aaaa</span>あああ★</span></p>\n',
    )
    assert.strictEqual(
      md.render('★**aaa**★'),
      '<p><span class="star-comment">★**aaa**★</span></p>\n',
    )
    assert.strictEqual(
      md.render('<script>const s="★dev★ %%x%% 漢字《かんじ》";</script>'),
      '<script>const s="★dev★ %%x%% 漢字《かんじ》";</script>',
    )
    for (const src of [
      '<script>const s="\\★x★";</script>',
      '<script>const s="\\%%x%%";</script>',
      '<style>.x::before{content:"\\★"}</style>',
    ]) {
      assert.strictEqual(md.render(src), baselineMd.render(src))
    }
    assert.strictEqual(
      md.renderInline('<script><ruby></script> 漢字《かんじ》 </ruby>'),
      '<script><ruby></script> '
        + '<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby> </ruby>',
    )
    assert.strictEqual(
      md.render('<div><!-- broken > ★x★ <span>★ok★</span></div>'),
      '<div><!-- broken > ★x★ <span>★ok★</span></div>',
    )
    assert.strictEqual(
      md.render('<script>const s="★dev★";'),
      '<script>const s="★dev★";',
    )
    assert.strictEqual(
      md.render('★A%%B★C%%'),
      '<p><span class="star-comment">★A%%B★</span>C%%</p>\n',
    )
    assert.strictEqual(
      md.render('%%A★B%%C★'),
      '<p><span class="percent-comment">%%A★B%%</span>C★</p>\n',
    )
  }

  // Explicit ruby wrappers reject angle characters in both fields so the
  // renderer and analyzer keep the same fail-closed grammar in both HTML modes.
  {
    for (const html of [false, true]) {
      const md = mdit({ html }).use(mdRendererInlineText, { ruby: true })
      assert.strictEqual(
        md.renderInline('<ruby>A>B《ab》</ruby>'),
        '<ruby>A&gt;B《ab》</ruby>',
      )
      assert.strictEqual(
        md.renderInline('<ruby>漢字《x>y》</ruby>'),
        '<ruby>漢字《x&gt;y》</ruby>',
      )
      assert.strictEqual(
        md.renderInline('<ruby>A<ruby>B《b》</ruby>C《c》</ruby>'),
        '<ruby>A<ruby>B《b》</ruby>C《c》</ruby>',
      )
      assert.strictEqual(
        md.renderInline('<ruby><span>A</span>漢字《かんじ》</ruby>'),
        html
          ? '<ruby><span>A</span>漢字《かんじ》</ruby>'
          : '<ruby>&lt;span&gt;A&lt;/span&gt;漢字《かんじ》</ruby>',
      )
      assert.strictEqual(
        md.renderInline('<ruby class="term">漢字《かんじ》</ruby>'),
        html
          ? '<ruby class="term">漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby>'
          : '&lt;ruby class=&quot;term&quot;&gt;'
            + '<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby>&lt;/ruby&gt;',
      )
      assert.strictEqual(
        md.renderInline('<ruby class="term"><span>A</span>漢字《かんじ》</ruby>'),
        html
          ? '<ruby class="term"><span>A</span>漢字《かんじ》</ruby>'
          : '&lt;ruby class=&quot;term&quot;&gt;&lt;span&gt;A&lt;/span&gt;'
            + '<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby>&lt;/ruby&gt;',
      )
      assert.strictEqual(
        (md.renderInline('<ruby>寿司《すし》<ruby>A>B《ab》</ruby>')
          .match(/<rp>《<\/rp>/g) || []).length,
        1,
      )
    }
  }

  // bracket/link scanning edge cases should stay stable (skipToken / silent path)
  {
    const md = mdit({ html: true }).use(mdRendererInlineText, {
      starComment: true,
      percentComment: true,
    })
    assert.strictEqual(
      md.render('a[★b★c'),
      '<p>a[<span class="star-comment">★b★</span>c</p>\n',
    )
    assert.strictEqual(
      md.render('a[%%b%%c'),
      '<p>a[<span class="percent-comment">%%b%%</span>c</p>\n',
    )
    assert.strictEqual(
      md.render('a[\\\\★b★c'),
      '<p>a[\\<span class="star-comment">★b★</span>c</p>\n',
    )
    assert.strictEqual(
      md.render('a[\\\\%%b%%c'),
      '<p>a[\\<span class="percent-comment">%%b%%</span>c</p>\n',
    )
    assert.strictEqual(
      md.render('[x★y★](https://example.com)'),
      '<p><a href="https://example.com">x<span class="star-comment">★y★</span></a></p>\n',
    )
    assert.strictEqual(
      md.render('[x%%y%%](https://example.com)'),
      '<p><a href="https://example.com">x<span class="percent-comment">%%y%%</span></a></p>\n',
    )
    assert.strictEqual(
      md.render('%%a\\%%%b%%'),
      '<p><span class="percent-comment">%%a%%%</span>b%%</p>\n',
    )
  }

  // Escaped markers collapse preceding backslash pairs consistently in both HTML modes.
  {
    for (const html of [false, true]) {
      const md = mdit({ html }).use(mdRendererInlineText, {
        starComment: true,
        percentComment: true,
      })
      for (const run of [1, 3, 5]) {
        const slashes = '\\'.repeat(run)
        const kept = '\\'.repeat(run >> 1)
        assert.strictEqual(md.renderInline(`前${slashes}★x★`), `前${kept}★x★`)
        assert.strictEqual(md.renderInline(`前${slashes}%%x%%`), `前${kept}%%x%%`)
        assert.strictEqual(md.renderInline(`前★x${slashes}★後`), `前★x${kept}★後`)
        assert.strictEqual(md.renderInline(`前%%x${slashes}%%後`), `前%%x${kept}%%後`)
      }
      for (const run of [2, 4, 6]) {
        const slashes = '\\'.repeat(run)
        const kept = '\\'.repeat(run >> 1)
        assert.strictEqual(
          md.renderInline(`前${slashes}★x★`),
          `前${kept}<span class="star-comment">★x★</span>`,
        )
        assert.strictEqual(
          md.renderInline(`前${slashes}%%x%%`),
          `前${kept}<span class="percent-comment">%%x%%</span>`,
        )
        assert.strictEqual(
          md.renderInline(`前★x${slashes}★後`),
          `前<span class="star-comment">★x${kept}★</span>後`,
        )
        assert.strictEqual(
          md.renderInline(`前%%x${slashes}%%後`),
          `前<span class="percent-comment">%%x${kept}%%</span>後`,
        )
      }

      assert.strictEqual(
        mdit({ html }).use(mdRendererInlineText, { percentComment: true }).renderInline('\\★x★'),
        mdit({ html }).renderInline('\\★x★'),
      )
      assert.strictEqual(
        mdit({ html }).use(mdRendererInlineText, { starComment: true }).renderInline('\\%%x%%'),
        mdit({ html }).renderInline('\\%%x%%'),
      )
      assert.strictEqual(
        mdit({ html }).use(mdRendererInlineText, { percentComment: true })
          .renderInline('\uFDD0★ %%x%%'),
        '\uFDD0★ <span class="percent-comment">%%x%%</span>',
      )
      assert.strictEqual(
        mdit({ html }).use(mdRendererInlineText, { starComment: true })
          .renderInline('\uFDD2%% ★x★'),
        '\uFDD2%% <span class="star-comment">★x★</span>',
      )
    }
  }

  // Ruby expansion must keep both escaped markers literal after joining.
  {
    for (const html of [false, true]) {
      const md = mdit({ html }).use(mdRendererInlineText, {
        ruby: true,
        starComment: true,
        percentComment: true,
      })
      assert.strictEqual(
        md.renderInline('漢字《かんじ》 \\★x★ \\%%y%%'),
        '<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby> ★x★ %%y%%',
      )
      assert.strictEqual(
        md.renderInline('<ruby>基\\★底《よみ》</ruby> ★x★'),
        '<ruby>基★底<rp>《</rp><rt>よみ</rt><rp>》</rp></ruby> '
          + '<span class="star-comment">★x★</span>',
      )
    }
  }

  // A later plugin supplies both pairs to the core text converter. The
  // first conversion shifts the escaped opener and a later active pair.
  for (const starCommentDelete of [false, true]) {
    for (const percentCommentDelete of [false, true]) {
      const md = mdit({ html: true }).use(mdRendererInlineText, {
        starComment: true, percentComment: true, starCommentDelete, percentCommentDelete,
        commentDeleteDiagnostics: 'strict',
      })
      const star = starCommentDelete ? '' : '<span class="star-comment">★注★</span>'
      const percent = percentCommentDelete ? '' : '<span class="percent-comment">%%x%%</span>'
      md.core.ruler.after('text_join', 'expand_pairs', (state) => {
        for (const token of state.tokens[0].children) {
          if (token.type === 'text') {
            token.content = token.content.replaceAll('☆', '★').replaceAll('＠', '%').replaceAll('※', '★注★')
          }
        }
      })
      const src = '☆注☆'
      assert.strictEqual(md.renderInline('&#9733;公開&#9733;' + src), '★公開★' + star)
      assert.strictEqual(md.renderInline('&starf;前※後&#9733;'), '★前' + star + '後★')
      assert.strictEqual(md.renderInline('&#37;%公開%&percnt;＠＠x＠＠'), '%%公開%%' + percent)
      assert.strictEqual(md.renderInline(src + '\\%%公開%%'), star + '%%公開%%')
      assert.strictEqual(md.renderInline('\\★' + src + '\\%%公開\\%%'), '★' + star + '%%公開%%')
      assert.strictEqual(md.renderInline(src + '\\%%p＠＠x＠＠'), star + '%%p' + percent)
      assert.strictEqual(md.renderInline('\\%%' + src + '\\%%公開%%'), '%%' + star + '%%公開%%')
      assert.strictEqual(md.renderInline(src + '\\%%%x＠＠'), star + '%' + percent)
      // Neither preparse nor fallback deletion can create a marker.
      for (const note of ['★注★', src]) {
        assert.strictEqual(md.renderInline('a%' + note + '%公開%%'), 'a%' + star + '%公開%%')
        assert.strictEqual(md.renderInline('&#37;' + note + '&#37;公開%%'), '%' + star + '%公開%%')
      }
      assert.strictEqual(md.renderInline('%★注★%%x%%'), '%' + star + percent)
      assert.strictEqual(md.renderInline('%' + src + '＠＠x＠＠'), '%' + star + percent)
      if (starCommentDelete) {
        const tokens = md.parseInline('%★注★&amp;', {})[0].children
        assert.deepStrictEqual(tokens.map(t => [t.type, t.content]), [['text', '%&']])
        md.disable('entity')
        assert.strictEqual(md.parseInline('%★注★&#37;', {})[0].children.length, 1)
      }
    }
  }

  // A sparse escape cluster and a long run use different lookup paths.
  // The first unescaped closer must be the same for both marker widths.
  const deletePairs = mdit({ html: true }).use(mdRendererInlineText, {
    starComment: true, starCommentDelete: true, percentComment: true, percentCommentDelete: true,
  })
  for (const marker of ['★', '%%']) {
    for (const run of [1, 2, 255, 256, 257, 65535, 65536]) {
      const src = marker + '本文'.repeat(300) + '\\'.repeat(run) + marker + '続き' + marker
      assert.strictEqual(deletePairs.renderInline(src), run % 2 ? '' : '続き' + marker)
    }
  }

  // Several interleaved escapes in a joined text token retain their
  // positions after a long prefix and a length-changing ruby conversion.
  for (const html of [false, true]) {
    const md = mdit({ html }).use(mdRendererInlineText, {
      ruby: true, starComment: true, percentComment: true,
    })
    const prefix = '本文'.repeat(2048) + ' '
    assert.strictEqual(
      md.renderInline(prefix + '語《ご》\\★注\\%%記\\★後\\%%末'),
      prefix + '<ruby>語<rp>《</rp><rt>ご</rt><rp>》</rp></ruby>★注%%記★後%%末',
    )
    assert.strictEqual(
      md.renderInline('%%' + prefix + '\\%%記\\\\%%末'),
      '<span class="percent-comment">%%' + prefix + '%%記\\%%</span>末',
    )
  }

  // html:true with markdown-it-strong-ja: marker-priority output should stay stable
  {
    const mdStrongJaFirst = mdit({ html: true })
      .use(strongJa)
      .use(mdRendererInlineText, { starComment: true, percentComment: true, figureReference: true })
    assert.strictEqual(
      mdStrongJaFirst.render('**前★A**B★後'),
      '<p>**前<span class="star-comment">★A**B★</span>後</p>\n',
    )
    assert.strictEqual(
      mdStrongJaFirst.render('★**重大変更**★'),
      '<p><span class="star-comment">★**重大変更**★</span></p>\n',
    )
    assert.strictEqual(
      mdStrongJaFirst.render('**（図A.1）**'),
      '<p><strong>（<span class="f-ref">図A.1</span>）</strong></p>\n',
    )

    const mdStrongJaLast = mdit({ html: true })
      .use(mdRendererInlineText, { starComment: true, percentComment: true, figureReference: true })
      .use(strongJa)
    assert.strictEqual(
      mdStrongJaLast.render('**前★A**B★後'),
      '<p>**前<span class="star-comment">★A**B★</span>後</p>\n',
    )
    assert.strictEqual(
      mdStrongJaLast.render('**（図A.1）**'),
      '<p><strong>（<span class="f-ref">図A.1</span>）</strong></p>\n',
    )

    const manualOption = { figureReferenceManual: true }
    const manualStrongFirst = mdit().use(strongJa).use(mdRendererInlineText, manualOption)
    const manualStrongLast = mdit().use(mdRendererInlineText, manualOption).use(strongJa)
    assert.strictEqual(manualStrongFirst.renderInline('**図1** *Figure A*'), '<span class="f-ref">図1</span> <span class="f-ref">Figure A</span>')
    assert.strictEqual(manualStrongLast.renderInline('**図1** *Figure A*'), '<span class="f-ref">図1</span> <span class="f-ref">Figure A</span>')

    const markerOption = { figureReferenceManual: true, figureReferenceManualTagFromMarker: true }
    const markerStrongFirst = mdit().use(strongJa).use(mdRendererInlineText, markerOption)
    const markerStrongLast = mdit().use(mdRendererInlineText, markerOption).use(strongJa)
    assert.strictEqual(markerStrongFirst.renderInline('**図1** *Figure A*'), '<b class="f-ref">図1</b> <i class="f-ref">Figure A</i>')
    assert.strictEqual(markerStrongLast.renderInline('**図1** *Figure A*'), '<b class="f-ref">図1</b> <i class="f-ref">Figure A</i>')
  }

  runCjkLineAssertions({ mdit, cjkBreaks, strongJa, mdRendererInlineText })

  // delete options should stay independent between star and percent modes
  {
    const mdPercentLineWithStarDelete = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentDelete: true,
      percentComment: true,
      percentCommentLine: true,
    })
    assert.strictEqual(
      mdPercentLineWithStarDelete.render('%%行コメント\n通常'),
      '<p><span class="percent-comment">%%行コメント</span>\n通常</p>\n',
    )

    const mdStarLineWithPercentDelete = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentLine: true,
      percentComment: true,
      percentCommentDelete: true,
    })
    assert.strictEqual(
      mdStarLineWithPercentDelete.render('★行コメント\n通常'),
      '<p><span class="star-comment">★行コメント</span>\n通常</p>\n',
    )
  }

  // Lines and paragraphs own the marked range. Elsewhere, pairs still work.
  {
    const cases = [
      [
        { starComment: true, starCommentLine: true },
        '通常★部分★\n★行★',
        '<p>通常<span class="star-comment">★部分★</span>\n<span class="star-comment">★行★</span></p>\n',
      ],
      [
        { percentComment: true, percentCommentLine: true },
        'normal %%part%%\n%%line%%',
        '<p>normal <span class="percent-comment">%%part%%</span>\n<span class="percent-comment">%%line%%</span></p>\n',
      ],
      [
        { starComment: true, starCommentParagraph: true },
        '通常★部分★\n\n★段落★',
        '<p>通常<span class="star-comment">★部分★</span></p>\n<p><span class="star-comment">★段落★</span></p>\n',
      ],
      [
        { percentComment: true, percentCommentParagraph: true },
        'normal %%part%%\n\n%%paragraph%%',
        '<p>normal <span class="percent-comment">%%part%%</span></p>\n<p><span class="percent-comment">%%paragraph%%</span></p>\n',
      ],
      [
        { starComment: true, starCommentParagraph: true, starCommentParagraphClass: true },
        '★段落★',
        '<p class="star-comment">★段落★</p>\n',
      ],
      [
        { percentComment: true, percentCommentParagraph: true, percentCommentParagraphClass: true },
        '%%paragraph%%',
        '<p class="percent-comment">%%paragraph%%</p>\n',
      ],
    ]
    for (const html of [false, true]) {
      for (const [option, source, expected] of cases) {
        assert.strictEqual(mdit({ html }).use(mdRendererInlineText, option).render(source), expected)
      }
    }
  }

  // Line and paragraph wrappers must surround complete Markdown token ranges.
  // Closing a span inside a link/emphasis token would create overlapping HTML.
  {
    const tail = '[link](https://example.com) and *em* and `code`'
    const cases = [
      [{ starComment: true, starCommentLine: true }, '★comment', 'star-comment'],
      [{ starComment: true, starCommentParagraph: true }, '★comment', 'star-comment'],
      [{ percentComment: true, percentCommentLine: true }, '%%comment', 'percent-comment'],
      [{ percentComment: true, percentCommentParagraph: true }, '%%comment', 'percent-comment'],
    ]
    for (const html of [false, true]) {
      for (const [options, marker, className] of cases) {
        assert.strictEqual(
          mdit({ html }).use(mdRendererInlineText, { ...options, commentLineIncludeNonBody: true })
            .renderInline(marker + ' ' + tail),
          '<span class="' + className + '">' + marker + ' '
            + '<a href="https://example.com">link</a> and <em>em</em> and <code>code</code></span>',
        )
      }
    }

    // When Markdown structure crosses a logical line boundary, one outer span
    // would overlap the link/emphasis/raw-HTML tags. Wrap visible leaf tokens
    // on that line instead. Deletion leaves the surviving Markdown to the parser.
    for (const html of [false, true]) {
      for (const [marker, className, baseOptions] of [
        ['★', 'star-comment', { starComment: true, starCommentLine: true }],
        ['%%', 'percent-comment', { percentComment: true, percentCommentLine: true }],
      ]) {
        const source = marker + '[link\ncontinued](https://example.com)'
        assert.strictEqual(
          mdit({ html }).use(mdRendererInlineText, baseOptions).render(source),
          '<p><span class="' + className + '">' + marker + '</span>'
            + '<a href="https://example.com"><span class="' + className + '">link</span>\n'
            + 'continued</a></p>\n',
        )
        assert.strictEqual(
          mdit({ html }).use(mdRendererInlineText, {
            ...baseOptions,
            [marker === '★' ? 'starCommentDelete' : 'percentCommentDelete']: true,
          }).render(source),
          '<p>continued](https://example.com)</p>\n',
        )
      }
    }
    assert.strictEqual(
      mdit({ html: true }).use(mdRendererInlineText, {
        starComment: true,
        starCommentLine: true,
      }).render('★<b>raw\ncontinued</b>'),
      '<p><span class="star-comment">★</span><b>'
        + '<span class="star-comment">raw</span>\ncontinued</b></p>\n',
    )
    assert.strictEqual(
      mdit({ html: true }).use(mdRendererInlineText, {
        starComment: true,
        starCommentLine: true,
      }).render('★<script>raw\ncontinued</script>'),
      '<p><span class="star-comment">★</span><script>raw\ncontinued</script></p>\n',
    )
    for (const [marker, baseOptions, deleteKey] of [
      ['★', { starComment: true, starCommentLine: true }, 'starCommentDelete'],
      ['%%', { percentComment: true, percentCommentLine: true }, 'percentCommentDelete'],
    ]) {
      const source = 'before<script>raw\n' + marker + 'inside</script>after'
      const baseline = mdit({ html: true }).render(source)
      assert.strictEqual(
        mdit({ html: true }).use(mdRendererInlineText, baseOptions).render(source),
        baseline,
      )
      assert.strictEqual(
        mdit({ html: true }).use(mdRendererInlineText, {
          ...baseOptions,
          [deleteKey]: true,
        }).render(source),
        '<p>before<script>raw</p>\n',
      )

      const multilineTagSource = marker + '<span\nclass="note">raw</span>\ncontinued'
      const multilineTagBaseline = mdit({ html: true }).render(multilineTagSource)
      assert.strictEqual(
        mdit({ html: true }).use(mdRendererInlineText, baseOptions).render(multilineTagSource),
        multilineTagBaseline,
      )
      assert.strictEqual(
        mdit({ html: true }).use(mdRendererInlineText, {
          ...baseOptions,
          [deleteKey]: true,
        }).render(multilineTagSource),
        '<p>class=&quot;note&quot;&gt;raw</span>\ncontinued</p>\n',
      )

      const multilineCodeSource = marker + '`code\ncontinued`\nafter'
      const multilineCodeBaseline = mdit().render(multilineCodeSource)
      assert.strictEqual(
        mdit().use(mdRendererInlineText, baseOptions).render(multilineCodeSource),
        multilineCodeBaseline,
      )
      assert.strictEqual(
        mdit().use(mdRendererInlineText, {
          ...baseOptions,
          [deleteKey]: true,
        }).render(multilineCodeSource),
        '<p>continued`\nafter</p>\n',
      )
    }
    assert.strictEqual(
      mdit({ html: true }).use(mdRendererInlineText, {
        starComment: true,
        starCommentLine: true,
        starCommentDelete: true,
      }).render('★<b>raw\n\ncontinued</b>'),
      '\n<p>continued</b></p>\n',
    )
    assert.strictEqual(
      mdit().use(mdRendererInlineText, {
        starComment: true,
        starCommentLine: true,
      }).render('★a&#10;b'),
      '<p><span class="star-comment">★a\nb</span></p>\n',
    )
    assert.strictEqual(
      mdit().use(mdRendererInlineText, {
        starComment: true,
        starCommentLine: true,
        starCommentDelete: true,
      }).render('★a&#10;b'),
      '',
    )

    // A paragraph-wide wrapper also needs a leaf fallback when malformed raw
    // HTML does not close inside the paragraph. Delete mode fails closed
    // because removing the paragraph would orphan the external close side.
    assert.strictEqual(
      mdit({ html: true }).use(mdRendererInlineText, {
        starComment: true,
        starCommentParagraph: true,
      }).renderInline('★<b>raw'),
      '<span class="star-comment">★</span><b><span class="star-comment">raw</span>',
    )
    assert.strictEqual(
      mdit({ html: true }).use(mdRendererInlineText, {
        starComment: true,
        starCommentParagraph: true,
        starCommentDelete: true,
        starCommentParagraphClass: true,
      }).render('★<b>raw\n\n★safe'),
      '<p>★<b>raw</p>\n',
    )

    assert.strictEqual(
      mdit().use(mdRendererInlineText, {
        starComment: true,
        starCommentParagraph: true,
        percentComment: true,
        percentCommentLine: true,
        commentLineIncludeNonBody: true,
      }).renderInline('★outer\n%%inner [link](https://example.com)'),
      '<span class="star-comment">★outer\n'
        + '<span class="percent-comment">%%inner <a href="https://example.com">link</a></span></span>',
    )

    const identityMd = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentLine: true,
    })
    let capturedChildren = null
    identityMd.core.ruler.after('inline', 'capture_comment_wrapper_children', (state) => {
      const inline = state.tokens.find((token) => token.type === 'inline')
      capturedChildren = inline && inline.children
    })
    const parsed = identityMd.parse('★comment [link](https://example.com)', {})
    const children = parsed.find((token) => token.type === 'inline').children
    assert.strictEqual(children, capturedChildren)
    assert.deepStrictEqual(
      children.map((token) => token.type),
      ['html_inline', 'text', 'link_open', 'text', 'link_close', 'html_inline'],
    )
  }

  // A deleted line leaves the next marker available for deletion or decoration.
  {
    const mdBothDelete = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentLine: true,
      starCommentDelete: true,
      percentComment: true,
      percentCommentLine: true,
      percentCommentDelete: true,
    })
    assert.strictEqual(mdBothDelete.render('★star\n%%percent'), '')
    assert.strictEqual(mdBothDelete.render('%%percent\n★star'), '')
    assert.strictEqual(
      mdBothDelete.render('★[star\n%%percent](https://example.com)'),
      '',
    )
    assert.strictEqual(
      mdBothDelete.render('通常\n★star\n%%percent'),
      '<p>通常</p>\n',
    )

    const mdStarDelete = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentLine: true,
      starCommentDelete: true,
      percentComment: true,
      percentCommentLine: true,
    })
    assert.strictEqual(
      mdStarDelete.render('★star\n%%percent'),
      '<p><span class="percent-comment">%%percent</span></p>\n',
    )

    // A delete mode for one marker must not hide the paragraph wrapper of the
    // other marker's non-delete line mode.
    for (const html of [false, true]) {
      assert.strictEqual(
        mdit({ html }).use(mdRendererInlineText, {
          starComment: true,
          starCommentLine: true,
          starCommentDelete: true,
          percentComment: true,
          percentCommentLine: true,
        }).render('%%keep'),
        '<p><span class="percent-comment">%%keep</span></p>\n',
      )
      assert.strictEqual(
        mdit({ html }).use(mdRendererInlineText, {
          starComment: true,
          starCommentLine: true,
          percentComment: true,
          percentCommentLine: true,
          percentCommentDelete: true,
        }).render('★keep'),
        '<p><span class="star-comment">★keep</span></p>\n',
      )
    }
  }

  // Ignored block lines are indexed as ranges; markers in code stay untouched.
  {
    const fenceBody = Array.from({ length: 200 }, (_, idx) => `code ${idx} ★x★ %%y%%`).join('\n')
    const src = `\`\`\`text\n${fenceBody}\n\`\`\`\n\n★line comment`
    const md = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentLine: true,
      percentComment: true,
      percentCommentLine: true,
    })
    const html = md.render(src)
    assert.ok(html.includes('code 0 ★x★ %%y%%'))
    assert.ok(html.includes('code 199 ★x★ %%y%%'))
    assert.ok(html.endsWith('<p><span class="star-comment">★line comment</span></p>\n'))
  }

  // Paragraph delete after a previous list item must not affect that list.
  {
    const src = [
      '# タイトル',
      '',
      '本文。',
      '',
      '- [source](https://example.com)',
      '',
      '本文。',
      '',
      '---',
      '',
      '★以下ソース★',
      '',
      '- source item',
      '  - https://example.com',
      '',
    ].join('\n')
    const md = mdit({ html: true }).use(mdRendererInlineText, {
      starComment: true,
      starCommentDelete: true,
      starCommentParagraph: true,
      starCommentLine: false,
    })
    let capturedTokenArray = null
    md.core.ruler.after('inline', 'capture_paragraph_delete_token_array', (state) => {
      capturedTokenArray = state.tokens
    })
    const tokens = md.parse(src, {})
    assert.strictEqual(tokens, capturedTokenArray)
    assert.strictEqual(tokens.findIndex((token) => (
      token.type === 'inline' && token.content === '★以下ソース★'
    )), -1)
    assert.strictEqual(
      md.render(src),
      '<h1>タイトル</h1>\n'
        + '<p>本文。</p>\n'
        + '<ul>\n'
        + '<li><a href="https://example.com">source</a></li>\n'
        + '</ul>\n'
        + '<p>本文。</p>\n'
        + '<hr>\n'
        + '<ul>\n'
        + '<li>source item\n'
        + '<ul>\n'
        + '<li>https://example.com</li>\n'
        + '</ul>\n'
        + '</li>\n'
        + '</ul>\n',
    )
  }

  // Percent paragraph delete follows the same preceding-list boundary.
  {
    const src = [
      '- [source](https://example.com)',
      '',
      '---',
      '',
      '%%sources%%',
      '',
      '- source item',
      '',
    ].join('\n')
    const md = mdit({ html: true }).use(mdRendererInlineText, {
      percentComment: true,
      percentCommentDelete: true,
      percentCommentParagraph: true,
      percentCommentLine: false,
    })
    assert.strictEqual(
      md.render(src),
      '<ul>\n'
        + '<li><a href="https://example.com">source</a></li>\n'
        + '</ul>\n'
        + '<hr>\n'
        + '<ul>\n'
        + '<li>source item</li>\n'
        + '</ul>\n',
    )
  }

  // Only a real paragraph can be removed by paragraph_wrapper_adjust. An
  // inline fragment or heading must still run ruby, figure and escape handling.
  for (const html of [false, true]) {
    const md = mdit({ html }).use(mdRendererInlineText, {
      starComment: true, starCommentParagraph: true, starCommentDelete: true,
      percentComment: true, percentCommentParagraph: true, percentCommentDelete: true,
      ruby: true, figureReferenceManual: true,
    })
    for (const marker of ['★', '%%']) {
      const src = marker + '見出し 漢字《かんじ》 **図2** \\' + marker + '末尾'
      const expected = marker + '見出し <ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby>'
        + ' <span class="f-ref">図2</span> ' + marker + '末尾'
      assert.strictEqual(md.renderInline(src), expected)
      assert.strictEqual(md.render('# ' + src + '\n\n' + src + '\n\n本文'), '<h1>' + expected + '</h1>\n<p>本文</p>\n')
    }
  }

  // The guarded late transform treats live inline children as authoritative.
  // Earlier core rules may replace them without updating inline.content or src.
  {
    const mdDelete = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentParagraph: true,
      starCommentDelete: true,
    })
    mdDelete.core.ruler.after('text_join', 'inject_star_paragraph_for_test', (state) => {
      const inline = state.tokens.find((token) => token.type === 'inline')
      const hidden = new state.Token('text', '', 0)
      hidden.content = 'hidden decoy'
      hidden.hidden = true
      const text = new state.Token('text', '', 0)
      text.content = '★injected★'
      inline.children = [hidden, text]
    })
    assert.strictEqual(mdDelete.render('visible source'), '')

    const mdRuby = mdit().use(mdRendererInlineText, {
      ruby: true,
      starComment: true,
    })
    mdRuby.core.ruler.after('text_join', 'inject_ruby_for_test', (state) => {
      const inline = state.tokens.find((token) => token.type === 'inline')
      const text = new state.Token('text', '', 0)
      text.content = '漢字《かんじ》'
      inline.children = [text]
    })
    assert.strictEqual(
      mdRuby.render('★source marker'),
      '<p><ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby></p>\n',
    )

    const mdIgnoredLine = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentLine: true,
    })
    mdIgnoredLine.core.ruler.after('text_join', 'inject_ignored_star_line_for_test', (state) => {
      const inline = state.tokens.find((token) => token.type === 'inline')
      const text = new state.Token('text', '', 0)
      text.content = '★injected★'
      inline.tag = 'math'
      inline.children = [text]
    })
    assert.strictEqual(mdIgnoredLine.render('visible source'), '<p>★injected★</p>\n')

    // Block helpers must declare protected source lines before inline parsing.
    const mdIgnoredMap = mdit().use(mdRendererInlineText, {
      starComment: true, starCommentLine: true, starCommentDelete: true,
    })
    mdIgnoredMap.core.ruler.before('inline', 'add_math_map_for_test', (state) => {
      const math = new state.Token('math_block', 'math', 0)
      math.block = true
      math.map = [1, 2]
      math.hidden = true
      state.tokens.push(math)
    })
    assert.strictEqual(mdIgnoredMap.render('★delete\n★math\n本文'), '<p>★math\n本文</p>\n')
  }

  // Paragraph delete removes only the marked paragraph. Other paragraphs in
  // the same list item keep their wrappers and inline content.
  {
    const expected = '<ul>\n'
      + '<li>\n'
      + '<p>visible first</p>\n'
      + '<p>visible third</p>\n'
      + '</li>\n'
      + '<li>\n'
      + '<p>next</p>\n'
      + '</li>\n'
      + '</ul>\n'
    const starSource = '- visible first\n\n  ★delete★\n\n  visible third\n\n- next'
    const percentSource = '- visible first\n\n  %%delete%%\n\n  visible third\n\n- next'
    assert.strictEqual(
      mdit().use(mdRendererInlineText, {
        starComment: true,
        starCommentParagraph: true,
        starCommentDelete: true,
      }).render(starSource),
      expected,
    )
    assert.strictEqual(
      mdit().use(mdRendererInlineText, {
        percentComment: true,
        percentCommentParagraph: true,
        percentCommentDelete: true,
      }).render(percentSource),
      expected,
    )
  }

  // later core rules may blank inline.content; line-mode fallback must still inspect children
  {
    const md = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentLine: true,
      percentComment: true,
      percentCommentLine: true,
    })
    md.core.ruler.after('inline', 'blank_inline_content_for_test', (state) => {
      const tokens = state.tokens || []
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i]
        if (token && token.type === 'inline' && token.children && token.children.length) {
          token.content = ''
        }
      }
    })
    assert.strictEqual(
      md.render('★line\n%%note'),
      '<p><span class="star-comment">★line</span>\n<span class="percent-comment">%%note</span></p>\n',
    )
  }

  // paragraph mode can optionally attach comment class to the paragraph block itself
  {
    const mdStarParagraphClass = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentParagraph: true,
      starCommentParagraphClass: true,
    })
    assert.strictEqual(
      mdStarParagraphClass.render('★本日は売り切れ次第終了です。'),
      '<p class="star-comment">★本日は売り切れ次第終了です。</p>\n',
    )

    const mdStarParagraphClassCustom = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentParagraph: true,
      starCommentParagraphClass: 'kitchen-note',
    })
    assert.strictEqual(
      mdStarParagraphClassCustom.render('★本日は売り切れ次第終了です。'),
      '<p class="kitchen-note">★本日は売り切れ次第終了です。</p>\n',
    )

    const mdStarParagraphClassTrimFallback = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentParagraph: true,
      starCommentParagraphClass: '   ',
    })
    assert.strictEqual(
      mdStarParagraphClassTrimFallback.render('★本日は売り切れ次第終了です。'),
      '<p class="star-comment">★本日は売り切れ次第終了です。</p>\n',
    )

    const mdPercentParagraphClass = mdit().use(mdRendererInlineText, {
      percentComment: true,
      percentCommentParagraph: true,
      percentCommentParagraphClass: true,
      percentClass: 'kitchen-note',
    })
    assert.strictEqual(
      mdPercentParagraphClass.render('%%Soup stock will be prepared from 7am.'),
      '<p class="kitchen-note">%%Soup stock will be prepared from 7am.</p>\n',
    )

    const mdPercentParagraphClassCustom = mdit().use(mdRendererInlineText, {
      percentComment: true,
      percentCommentParagraph: true,
      percentCommentParagraphClass: 'service-note',
      percentClass: 'kitchen-note',
    })
    assert.strictEqual(
      mdPercentParagraphClassCustom.render('%%Soup stock will be prepared from 7am.'),
      '<p class="service-note">%%Soup stock will be prepared from 7am.</p>\n',
    )
  }

  // The paragraph class belongs to the original leading marker even when
  // ruby conversion changes that text token and line mode wraps another.
  {
    const md = mdit().use(mdRendererInlineText, {
      ruby: true, starComment: true, starCommentParagraph: true, starCommentParagraphClass: 'note',
      percentComment: true, percentCommentLine: true, percentClass: 'review',
    })
    assert.strictEqual(
      md.render('★語《ご》\n%%追記\n本文\n\n\\★公開'),
      '<p class="note">★<ruby>語<rp>《</rp><rt>ご</rt><rp>》</rp></ruby>\n'
        + '<span class="review">%%追記</span>\n本文</p>\n<p>★公開</p>\n',
    )
  }

  // paragraph class must not affect non-paragraph modes
  {
    const mdStarInlineOnly = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentParagraph: false,
      starCommentParagraphClass: 'inline-ignored',
    })
    assert.strictEqual(
      mdStarInlineOnly.render('前★注記★後'),
      '<p>前<span class="star-comment">★注記★</span>後</p>\n',
    )

    const mdPercentLineWins = mdit().use(mdRendererInlineText, {
      percentComment: true,
      percentCommentLine: true,
      percentCommentParagraph: true,
      percentCommentParagraphClass: 'paragraph-ignored',
      percentClass: 'service-note',
    })
    assert.strictEqual(
      mdPercentLineWins.render('%%line\n通常'),
      '<p><span class="service-note">%%line</span>\n通常</p>\n',
    )
  }

  // percentClass must be escaped safely
  {
    const md = mdit().use(mdRendererInlineText, {
      percentComment: true,
      percentClass: 'x" onclick="a&b',
    })
    assert.strictEqual(
      md.render('A&%%X%%B'),
      '<p>A&amp;<span class="x&quot; onclick=&quot;a&amp;b">%%X%%</span>B</p>\n',
    )
  }

  // A late replacement bypasses literal preparse. Escape its source text
  // once and leave generated ruby tags and escaped class attributes intact.
  for (const html of [false, true]) {
    const md = mdit({ html }).use(mdRendererInlineText, {
      ruby: true, percentComment: true, percentClass: 'x" a&<b>',
    })
    md.core.ruler.after('text_join', 'replace_text_for_test', (state) => {
      state.tokens[0].children[0].content = '<b title="x&">漢字《a&"》</b> %%X&"%%'
    })
    assert.strictEqual(
      md.renderInline('source'),
      '&lt;b title=&quot;x&amp;&quot;&gt;<ruby>漢字<rp>《</rp><rt>a&amp;&quot;</rt><rp>》</rp></ruby>&lt;/b&gt; '
        + (html ? '<span class="x&quot; a&amp;&lt;b&gt;">%%X&amp;&quot;%%</span>' : '%%X&amp;&quot;%%'),
    )
  }

  // plugin installation is first-use-wins on the same markdown-it instance
  {
    const mdReuse = mdit().use(mdRendererInlineText, {
      starComment: true,
      percentComment: true,
    })
    assert.strictEqual(mdReuse.render('前★星★後'), '<p>前<span class="star-comment">★星★</span>後</p>\n')

    mdReuse.use(mdRendererInlineText, {
      starComment: true,
      percentComment: true,
      starCommentDelete: true,
    })
    assert.strictEqual(mdReuse.render('前★星★後'), '<p>前<span class="star-comment">★星★</span>後</p>\n')

    mdReuse.use(mdRendererInlineText, {
      starComment: false,
      percentComment: true,
    })
    assert.strictEqual(mdReuse.render('前★星★後'), '<p>前<span class="star-comment">★星★</span>後</p>\n')
    assert.strictEqual(mdReuse.render('前%%P%%後'), '<p>前<span class="percent-comment">%%P%%</span>後</p>\n')
    assert.strictEqual(
      mdReuse.inline.ruler.__rules__.filter((rule) => rule.name === 'star_percent_comment_preparse').length,
      1,
    )
    assert.strictEqual(
      mdReuse.core.ruler.__rules__.filter((rule) => rule.name === 'inline_ruler_convert').length,
      1,
    )

    const disabledFirst = mdit().use(mdRendererInlineText)
    disabledFirst.use(mdRendererInlineText, { starComment: true, figureReference: true })
    assert.strictEqual(disabledFirst.renderInline('★note★ （図1）'), '★note★ （図1）')
    assert.strictEqual(
      disabledFirst.inline.ruler.__rules__.filter((rule) => rule.name === 'star_percent_comment_preparse').length,
      0,
    )

    const retryAfterFailedInstall = mdit()
    const originalInlineBefore = retryAfterFailedInstall.inline.ruler.before
    retryAfterFailedInstall.inline.ruler.before = () => {
      throw new Error('synthetic inline rule registration failure')
    }
    assert.throws(
      () => retryAfterFailedInstall.use(mdRendererInlineText, { starComment: true }),
      /synthetic inline rule registration failure/,
    )
    assert.strictEqual(retryAfterFailedInstall.__rendererInlineTextInstalled, undefined)
    retryAfterFailedInstall.inline.ruler.before = originalInlineBefore
    retryAfterFailedInstall.use(mdRendererInlineText, { starComment: true })
    assert.strictEqual(
      retryAfterFailedInstall.renderInline('前★note★後'),
      '前<span class="star-comment">★note★</span>後',
    )
  }

  // The closure-local compiled runner cache varies only by the current HTML mode.
  {
    const md = mdit({ html: false }).use(mdRendererInlineText, {
      ruby: true,
      starComment: true,
    })
    const src = '前★<b>x</b>★後 漢字《かんじ》'
    const escaped = '前<span class="star-comment">★&lt;b&gt;x&lt;/b&gt;★</span>後 '
      + '<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby>'
    const raw = '前<span class="star-comment">★<b>x</b>★</span>後 '
      + '<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby>'
    assert.strictEqual(md.renderInline(src), escaped)
    md.options.html = true
    assert.strictEqual(md.renderInline(src), raw)
    md.options.html = false
    assert.strictEqual(md.renderInline(src), escaped)
  }

  // Literal-priority comment parsing keeps Markdown delimiters literal while
  // matching markdown-it's entity and inline-HTML handling.
  {
    const baselineBody = '&copy; &bogus; &#60; <x>ok</x> <not closed'
    for (const html of [false, true]) {
      const baseline = mdit({ html }).renderInline(baselineBody)
      const rendered = mdit({ html }).use(mdRendererInlineText, { starComment: true })
        .renderInline('★' + baselineBody + '★')
      assert.strictEqual(
        rendered,
        '<span class="star-comment">★' + baseline + '★</span>',
      )
    }

    const source = '★**literal** &copy; &bogus; &#60; <x>ok</x> <not closed★'
    const escaped = '<span class="star-comment">★**literal** © &amp;bogus; &lt; '
      + '&lt;x&gt;ok&lt;/x&gt; &lt;not closed★</span>'
    const raw = '<span class="star-comment">★**literal** © &amp;bogus; &lt; '
      + '<x>ok</x> &lt;not closed★</span>'
    assert.strictEqual(
      mdit({ html: false }).use(mdRendererInlineText, { starComment: true }).renderInline(source),
      escaped,
    )
    assert.strictEqual(
      mdit({ html: true }).use(mdRendererInlineText, { starComment: true }).renderInline(source),
      raw,
    )
    assert.strictEqual(
      mdit({ html: true }).use(mdRendererInlineText, { percentComment: true })
        .renderInline('%%&copy; <not closed%%'),
      '<span class="percent-comment">%%© &lt;not closed%%</span>',
    )

    // Literal-priority spans may contain balanced inline HTML, but must not
    // open or close a source element across the generated span boundary.
    for (const [marker, baseOptions, deleteKey] of [
      ['★', { starComment: true }, 'starCommentDelete'],
      ['%%', { percentComment: true }, 'percentCommentDelete'],
    ]) {
      for (const source of [
        marker + '<b>raw' + marker + 'tail</b>',
        '<b>' + marker + 'raw</b>' + marker,
        '[' + marker + '<b>raw' + marker + 'tail</b>](https://example.com)',
      ]) {
        const baseline = mdit({ html: true }).renderInline(source)
        assert.strictEqual(
          mdit({ html: true }).use(mdRendererInlineText, baseOptions).renderInline(source),
          baseline,
        )
        assert.strictEqual(
          mdit({ html: true }).use(mdRendererInlineText, {
            ...baseOptions,
            [deleteKey]: true,
          }).renderInline(source),
          baseline,
        )
      }
      assert.strictEqual(
        mdit({ html: true }).use(mdRendererInlineText, baseOptions)
          .renderInline(marker + '<b>raw</b>' + marker),
        '<span class="' + (marker === '★' ? 'star-comment' : 'percent-comment') + '">'
          + marker + '<b>raw</b>' + marker + '</span>',
      )
      const rawTextBody = '<script>const tag="<b>";</script>'
      assert.strictEqual(
        mdit({ html: true }).use(mdRendererInlineText, baseOptions)
          .renderInline(marker + rawTextBody + marker),
        '<span class="' + (marker === '★' ? 'star-comment' : 'percent-comment') + '">'
          + marker + mdit({ html: true }).renderInline(rawTextBody) + marker + '</span>',
      )
    }

    const disabled = mdit({ html: true }).use(mdRendererInlineText, { starComment: true })
    disabled.disable(['html_inline', 'entity'])
    assert.strictEqual(
      disabled.renderInline('★&copy; <x>ok</x>★'),
      '<span class="star-comment">★&amp;copy; &lt;x&gt;ok&lt;/x&gt;★</span>',
    )

    const toggled = mdit().use(mdRendererInlineText, { starComment: true })
    assert.strictEqual(
      toggled.renderInline('★&copy;★'),
      '<span class="star-comment">★©★</span>',
    )
    toggled.disable('entity')
    assert.strictEqual(
      toggled.renderInline('★&copy;★'),
      '<span class="star-comment">★&amp;copy;★</span>',
    )
    toggled.enable('entity')
    assert.strictEqual(
      toggled.renderInline('★&copy;★'),
      '<span class="star-comment">★©★</span>',
    )
  }

  // The shared preparse is installed for inline comments or figure references.
  {
    const mdStarLineOnly = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentInline: false,
      starCommentLine: true,
    })
    assert.strictEqual(
      mdStarLineOnly.inline.ruler.__rules__.filter((rule) => rule.name === 'star_percent_comment_preparse').length,
      0,
    )

    const mdStarParagraphOnly = mdit().use(mdRendererInlineText, {
      starComment: true,
      starCommentInline: false,
      starCommentParagraph: true,
    })
    assert.strictEqual(
      mdStarParagraphOnly.inline.ruler.__rules__.filter((rule) => rule.name === 'star_percent_comment_preparse').length,
      0,
    )

    const mdPercentLineOnly = mdit().use(mdRendererInlineText, {
      percentComment: true,
      percentCommentInline: false,
      percentCommentLine: true,
    })
    assert.strictEqual(
      mdPercentLineOnly.inline.ruler.__rules__.filter((rule) => rule.name === 'star_percent_comment_preparse').length,
      0,
    )

    const mdInlinePair = mdit().use(mdRendererInlineText, {
      starComment: true,
      percentComment: true,
    })
    assert.strictEqual(
      mdInlinePair.inline.ruler.__rules__.filter((rule) => rule.name === 'star_percent_comment_preparse').length,
      1,
    )

    const mdFigureOnly = mdit().use(mdRendererInlineText, {
      figureReferenceAuto: true,
    })
    assert.strictEqual(
      mdFigureOnly.inline.ruler.__rules__.filter((rule) => rule.name === 'star_percent_comment_preparse').length,
      1,
    )
    assert.strictEqual(
      mdFigureOnly.inline.ruler.__rules__.filter((rule) => rule.name === 'star_percent_escape_meta').length,
      0,
    )
    assert.strictEqual(
      mdFigureOnly.core.ruler.__rules__.filter((rule) => rule.name === 'inline_ruler_convert').length,
      0,
    )

    const mdManualFigureOnly = mdit().use(mdRendererInlineText, {
      figureReferenceManual: true,
    })
    assert.strictEqual(
      mdManualFigureOnly.inline.ruler.__rules__.filter((rule) => rule.name === 'star_percent_comment_preparse').length,
      0,
    )
    assert.strictEqual(
      mdManualFigureOnly.core.ruler.__rules__.filter((rule) => rule.name === 'inline_ruler_convert').length,
      1,
    )

    const mdFigureBoth = mdit().use(mdRendererInlineText, {
      figureReference: true,
    })
    assert.strictEqual(
      mdFigureBoth.inline.ruler.__rules__.filter((rule) => rule.name === 'star_percent_comment_preparse').length,
      1,
    )
    assert.strictEqual(
      mdFigureBoth.core.ruler.__rules__.filter((rule) => rule.name === 'inline_ruler_convert').length,
      1,
    )
  }

  // option independence should hold in html:true and html:false
  {
    const mdStarOffHtmlTrue = mdit({ html: true }).use(mdRendererInlineText, {
      starComment: false,
      percentComment: true,
    })
    assert.strictEqual(
      mdStarOffHtmlTrue.render('前★星★後%%P%%'),
      '<p>前★星★後<span class="percent-comment">%%P%%</span></p>\n',
    )

    const mdPercentOffHtmlTrue = mdit({ html: true }).use(mdRendererInlineText, {
      starComment: true,
      percentComment: false,
    })
    assert.strictEqual(
      mdPercentOffHtmlTrue.render('前★星★後%%P%%'),
      '<p>前<span class="star-comment">★星★</span>後%%P%%</p>\n',
    )

    const mdStarOffHtmlFalse = mdit().use(mdRendererInlineText, {
      starComment: false,
      percentComment: true,
    })
    assert.strictEqual(
      mdStarOffHtmlFalse.render('前★星★後%%P%%'),
      '<p>前★星★後<span class="percent-comment">%%P%%</span></p>\n',
    )

    const mdPercentOffHtmlFalse = mdit().use(mdRendererInlineText, {
      starComment: true,
      percentComment: false,
    })
    assert.strictEqual(
      mdPercentOffHtmlFalse.render('前★星★後%%P%%'),
      '<p>前<span class="star-comment">★星★</span>後%%P%%</p>\n',
    )
  }
}
