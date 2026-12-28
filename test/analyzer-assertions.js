import assert from 'assert'
import {
  normalizeOptions,
  createRuntimePlan,
  lineStartsWithStar,
  lineStartsWithPercent,
  isEscapedStar,
  isEscapedPercent,
  normalizeLineWindow,
  expandToParagraphBoundaries,
  shouldFullAnalyze,
  scanInlineRanges,
  analyzeLines,
  analyzeLineWindow,
} from '../src/analyzer.js'

export const runAnalyzerAssertions = ({ mdit, mdRendererInlineText }) => {
  // Keep ranges in source order. Figures and ruby inside comments belong
  // to the comment, and a figure inside a reading takes priority over ruby.
  {
    const runtime = createRuntimePlan({
      ruby: true, starComment: true, percentComment: true, figureReference: true,
    })
    const src = '語《ご》 ★（図1） 字《じ》 **図2**★ （図3） %%**図4**%% 漢《**図5**》 末《まつ》'
    const expected = [
      ['ruby', '語《ご》'], ['star', '★（図1） 字《じ》 **図2**★'],
      ['figure-reference', '（図3）'], ['percent', '%%**図4**%%'],
      ['figure-reference', '**図5**'], ['ruby', '末《まつ》'],
    ]
    assert.deepStrictEqual(scanInlineRanges(src, runtime), expected.map(([type, text]) => {
      const start = src.indexOf(text)
      return { type, text, start, end: start + text.length }
    }))
    // An escaped percent pair overlaps the next pair. Asterisk runs,
    // including escaped and triple runs, must be consumed together.
    assert.deepStrictEqual(
      scanInlineRanges('\\%%%注%% \\**図1** ***図2*** *図3*', runtime).map((r) => r.text),
      ['%%注%%', '*図3*'],
    )
    for (const [source, start] of [['\\%%%注%%', 2], ['\\%%%%注%%', 3]]) {
      assert.deepStrictEqual(scanInlineRanges(source, runtime), [
        { type: 'percent', start, end: source.length, text: '%%注%%' },
      ])
    }
    const tail = '文'.repeat(4096) + '\\★除外 （図1） %%有効%%'
    assert.deepStrictEqual(scanInlineRanges(tail, runtime).map((r) => r.text), ['（図1）', '%%有効%%'])
  }

  // A disabled paragraph class normalizes to an empty string. Normalizing
  // that snapshot again must preserve the choice of an inner span.
  {
    const options = normalizeOptions({
      starComment: true, starCommentParagraph: true,
      percentComment: true, percentCommentParagraph: true,
    })
    assert.deepStrictEqual(normalizeOptions(options), options)
    assert.strictEqual(
      mdit().use(mdRendererInlineText, options).render('★注記\n\n%%注記'),
      '<p><span class="star-comment">★注記</span></p>\n'
        + '<p><span class="percent-comment">%%注記</span></p>\n',
    )
  }

  // Case folding U+0130 expands it to two UTF-16 units. Wrapper offsets
  // must refer to the original input in the renderer and the analyzer.
  {
    const runtime = createRuntimePlan({ ruby: true })
    const md = mdit().use(mdRendererInlineText, { ruby: true })
    const wrapper = '<RuBy>食べる《たべる》</RuBy>'
    const src = 'İ' + wrapper + '語《ご》'
    assert.deepStrictEqual(scanInlineRanges(src, runtime), [
      { type: 'ruby', start: 1, end: 1 + wrapper.length, text: wrapper },
      { type: 'ruby', start: 1 + wrapper.length, end: src.length, text: '語《ご》' },
    ])
    assert.strictEqual(
      md.renderInline(src),
      'İ<ruby>食べる<rp>《</rp><rt>たべる</rt><rp>》</rp></ruby>'
        + '<ruby>語<rp>《</rp><rt>ご</rt><rp>》</rp></ruby>',
    )
    const malformed = 'İ<ruby>漢字《かんじ》余分</ruby>'
    assert.strictEqual(md.renderInline(malformed), malformed)
    assert.deepStrictEqual(scanInlineRanges(malformed, runtime), [])
    const long = '漢'.repeat(16384) + '《未完'
    assert.strictEqual(md.renderInline(long), long)
    assert.deepStrictEqual(scanInlineRanges(long, runtime), [])
    const tail = '<ruby>通常</ruby>'.repeat(1024) + '𠀋《よみ》'
    assert.deepStrictEqual(scanInlineRanges(tail, runtime).map((r) => r.text), ['𠀋《よみ》'])
  }

  {
    const normalized = normalizeOptions({
      starComment: true,
      starCommentLine: true,
      starCommentParagraph: true,
      percentComment: true,
      percentCommentLine: false,
      percentCommentParagraph: true,
      percentClass: '  note  ',
      percentCommentParagraphClass: '  ',
      figureReference: true,
      figureReferenceTag: ' B ',
      figureReferenceManualTagFromMarker: true,
      figureReferenceClass: ' figure-number ',
    })
    assert.strictEqual(normalized.starCommentParagraph, false)
    assert.strictEqual(normalized.percentCommentParagraph, true)
    assert.strictEqual(normalized.percentClass, 'note')
    assert.strictEqual(normalized.percentCommentParagraphClass, 'note')
    assert.strictEqual(normalized.figureReference, true)
    assert.strictEqual(normalized.figureReferenceAuto, true)
    assert.strictEqual(normalized.figureReferenceManual, true)
    assert.strictEqual(normalized.figureReferenceTag, 'b')
    assert.strictEqual(normalized.figureReferenceManualTagFromMarker, true)
    assert.strictEqual(normalized.figureReferenceClass, 'figure-number')
    assert.strictEqual(Object.isFrozen(normalized), true)
  }

  {
    const runtime = createRuntimePlan({
      starComment: true,
      starCommentLine: false,
      starCommentParagraph: false,
      percentComment: true,
      percentCommentLine: true,
      ruby: true,
      figureReferenceAuto: true,
      figureReferenceManual: true,
    })
    assert.strictEqual(runtime.starInlineEnabled, true)
    assert.strictEqual(runtime.percentInlineEnabled, true)
    assert.strictEqual(runtime.rubyEnabled, true)
    assert.strictEqual(runtime.figureReferenceAutoEnabled, true)
    assert.strictEqual(runtime.figureReferenceManualEnabled, true)
    assert.strictEqual(runtime.figureReferenceTag, 'span')
    assert.strictEqual(runtime.figureReferenceManualTagFromMarker, false)
    assert.strictEqual(runtime.figureReferenceClass, 'f-ref')
    assert.strictEqual(Object.isFrozen(runtime), true)
  }

  // Delete mode owns the paragraph action, so the effective runtime should
  // not advertise a class policy that the renderer will never apply.
  {
    const runtime = createRuntimePlan({
      starComment: true,
      starCommentParagraph: true,
      starCommentDelete: true,
      starCommentParagraphClass: true,
      percentComment: true,
      percentCommentParagraph: true,
      percentCommentDelete: true,
      percentCommentParagraphClass: true,
    })
    assert.strictEqual(runtime.starParagraphClass, '')
    assert.strictEqual(runtime.starParagraphClassEnabled, false)
    assert.strictEqual(runtime.percentParagraphClass, '')
    assert.strictEqual(runtime.percentParagraphClassEnabled, false)
  }

  {
    const manualOnly = normalizeOptions({
      figureReference: true,
      figureReferenceAuto: false,
    })
    assert.strictEqual(manualOnly.figureReference, true)
    assert.strictEqual(manualOnly.figureReferenceAuto, false)
    assert.strictEqual(manualOnly.figureReferenceManual, true)

    const autoOnly = normalizeOptions({
      figureReference: true,
      figureReferenceManual: false,
    })
    assert.strictEqual(autoOnly.figureReference, true)
    assert.strictEqual(autoOnly.figureReferenceAuto, true)
    assert.strictEqual(autoOnly.figureReferenceManual, false)

    const bothExplicit = normalizeOptions({
      figureReferenceAuto: true,
      figureReferenceManual: true,
    })
    assert.strictEqual(bothExplicit.figureReference, false)
  }

  {
    assert.throws(
      () => normalizeOptions({ figureReferenceTag: 'script' }),
      /figureReferenceTag must be one of: span, b, i/,
    )
  }

  // Public callers cannot bypass option precedence with the internal hint key.
  {
    const runtime = createRuntimePlan({
      __isNormalized: true,
      starComment: true,
      starCommentLine: true,
      starCommentParagraph: true,
    })
    assert.strictEqual(runtime.starLineEnabled, true)
    assert.strictEqual(runtime.starParagraphEnabled, false)
  }

  {
    assert.strictEqual(isEscapedStar('\\★x', 1), true)
    assert.strictEqual(isEscapedStar('\\\\★x', 2), false)
    assert.strictEqual(isEscapedPercent('\\%%x', 1), true)
    assert.strictEqual(isEscapedPercent('\\\\%%x', 2), false)
    assert.strictEqual(lineStartsWithStar('  ★注記'), true)
    assert.strictEqual(lineStartsWithStar('  \\★注記'), false)
    assert.strictEqual(lineStartsWithPercent('  %%note'), true)
    assert.strictEqual(lineStartsWithPercent('  \\%%note'), false)
  }

  {
    const runtime = createRuntimePlan({
      ruby: true,
      starComment: true,
      percentComment: true,
    })
    const ranges = scanInlineRanges('前★A%%B★後 漢字《そと》', runtime)
    assert.deepStrictEqual(
      ranges.map((r) => [r.type, r.text]),
      [
        ['star', '★A%%B★'],
        ['ruby', '漢字《そと》'],
      ],
    )
  }

  {
    const runtime = createRuntimePlan({ figureReference: true })
    const ranges = scanInlineRanges(
      '前（図1）（図１）（図A）（図Ａ）（図1.1）（図A.1）（図1-1）（図A-1）'
        + ' (Figure 1)（Figure A.1）(Figure.1)(Figure.A-1)'
        + '（Figure.A.1）(Fig 1)(Fig.1)(Fig. A-1)（Fig.A.1）'
        + '（図3、4）（図A-1、図B.2）(Figure 3, Figure 4)'
        + '(Figures 5 and 6)(Figs. 7, 8, and 9)後',
      runtime,
    )
    assert.deepStrictEqual(
      ranges.map((r) => [r.type, r.text]),
      [
        ['figure-reference', '（図1）'],
        ['figure-reference', '（図１）'],
        ['figure-reference', '（図A）'],
        ['figure-reference', '（図Ａ）'],
        ['figure-reference', '（図1.1）'],
        ['figure-reference', '（図A.1）'],
        ['figure-reference', '（図1-1）'],
        ['figure-reference', '（図A-1）'],
        ['figure-reference', '(Figure 1)'],
        ['figure-reference', '（Figure A.1）'],
        ['figure-reference', '(Figure.1)'],
        ['figure-reference', '(Figure.A-1)'],
        ['figure-reference', '（Figure.A.1）'],
        ['figure-reference', '(Fig 1)'],
        ['figure-reference', '(Fig.1)'],
        ['figure-reference', '(Fig. A-1)'],
        ['figure-reference', '（Fig.A.1）'],
        ['figure-reference', '（図3、4）'],
        ['figure-reference', '（図A-1、図B.2）'],
        ['figure-reference', '(Figure 3, Figure 4)'],
        ['figure-reference', '(Figures 5 and 6)'],
        ['figure-reference', '(Figs. 7, 8, and 9)'],
      ],
    )
    assert.deepStrictEqual(
      scanInlineRanges(
        '（図１．１）（図Ａ－１）（Figure．1）(Figure.A－1)（図1：1）(fig. 1)(FIG.1)'
          + '（図3、、4）(Figure 3, 4)(Figure 3, Figure, 4)'
          + '（図3，4）(Figure 3， Figure 4)'
          + '(Figures, 3 and 4)(Figures 3)(Figures 3, 4)'
          + '(Figures 3 & 4)(Figure 3, Fig. 4)'
          + '(Figure 3, and Figure 4)(Figures 3, and 4)',
        runtime,
      ),
      [],
    )
  }

  {
    const runtime = createRuntimePlan({ figureReferenceManual: true })
    assert.deepStrictEqual(
      scanInlineRanges(
        '前 **図1** *Figure.A.1* **図3、図4** *Figures 5 and 6*'
          + ' ★**図2**★ %%*Fig. 3*%% **図a** ***図1***',
        createRuntimePlan({
          figureReferenceManual: true,
          starComment: true,
          percentComment: true,
        }),
      ).map((range) => [range.type, range.text]),
      [
        ['figure-reference', '**図1**'],
        ['figure-reference', '*Figure.A.1*'],
        ['figure-reference', '**図3、図4**'],
        ['figure-reference', '*Figures 5 and 6*'],
        ['star', '★**図2**★'],
        ['percent', '%%*Fig. 3*%%'],
      ],
    )
    assert.deepStrictEqual(scanInlineRanges('（図1） **図1**', runtime).map((range) => range.text), ['**図1**'])
  }

  {
    const runtime = createRuntimePlan({
      figureReference: true,
      starComment: true,
      percentComment: true,
      ruby: true,
    })
    const ranges = scanInlineRanges(
      '★（図1）★ （図2） %%（Figure A）%% (Figure 3) 漢字《かんじ》',
      runtime,
    )
    assert.deepStrictEqual(
      ranges.map((r) => [r.type, r.text]),
      [
        ['star', '★（図1）★'],
        ['figure-reference', '（図2）'],
        ['percent', '%%（Figure A）%%'],
        ['figure-reference', '(Figure 3)'],
        ['ruby', '漢字《かんじ》'],
      ],
    )
    assert.deepStrictEqual(
      scanInlineRanges('\\(Figure 1) (Figure 2)', runtime).map((r) => r.text),
      ['(Figure 2)'],
    )
    assert.deepStrictEqual(scanInlineRanges('\\（図1）', runtime), [])
    assert.deepStrictEqual(
      scanInlineRanges('\\\\（図1）', runtime).map((r) => r.text),
      ['（図1）'],
    )
    assert.deepStrictEqual(
      scanInlineRanges('★未完 （図1） %%未完 (Figure A)', runtime).map((r) => r.text),
      ['（図1）', '(Figure A)'],
    )
  }

  // Both short direct scans and longer typed lookups preserve escape parity.
  {
    const runtime = createRuntimePlan({ starComment: true })
    const longPrefix = 'x'.repeat(300)
    const even = scanInlineRanges(`${longPrefix}\\\\★A★`, runtime)
    const odd = scanInlineRanges(`${longPrefix}\\★A★`, runtime)
    assert.deepStrictEqual(even.map((r) => r.text), ['★A★'])
    assert.deepStrictEqual(odd, [])
  }

  {
    const runtime = createRuntimePlan({
      ruby: true,
      starComment: true,
    })
    const ranges = scanInlineRanges('漢字《A★B★》', runtime)
    assert.deepStrictEqual(
      ranges.map((r) => [r.type, r.text]),
      [['star', '★B★']],
    )
  }

  {
    const runtime = createRuntimePlan({
      starComment: true,
      percentComment: true,
      ruby: false,
    })
    const ranges = scanInlineRanges('前\\\\★A★後\\%%B\\%%中%%C%%終', runtime)
    assert.deepStrictEqual(
      ranges.map((r) => [r.type, r.text]),
      [
        ['star', '★A★'],
        ['percent', '%%C%%'],
      ],
    )
  }

  {
    const runtime = createRuntimePlan({
      percentComment: true,
    })
    const ranges = scanInlineRanges('%%a\\%%%b%%', runtime)
    assert.deepStrictEqual(
      ranges.map((r) => [r.type, r.start, r.end, r.text]),
      [['percent', 0, 7, '%%a\\%%%']],
    )
  }

  {
    const runtime = createRuntimePlan({
      ruby: true,
      starComment: false,
      percentComment: true,
    })
    const ranges = scanInlineRanges('前★A★後%%B%%後', runtime)
    assert.deepStrictEqual(
      ranges.map((r) => [r.type, r.text]),
      [['percent', '%%B%%']],
    )
  }

  {
    const runtime = createRuntimePlan({ ruby: true })
    const full = scanInlineRanges('<RUBY>寿司《すし》</RUBY>', runtime)
    assert.deepStrictEqual(
      full.map((r) => [r.type, r.text]),
      [['ruby', '<RUBY>寿司《すし》</RUBY>']],
    )

    const unclosed = scanInlineRanges('<RUBY>寿司《すし》', runtime)
    assert.deepStrictEqual(
      unclosed.map((r) => [r.type, r.text]),
      [['ruby', '寿司《すし》']],
    )

    const mixedKana = scanInlineRanges('<ruby>食べる《たべる》</ruby>', runtime)
    assert.deepStrictEqual(
      mixedKana.map((r) => [r.type, r.text]),
      [['ruby', '<ruby>食べる《たべる》</ruby>']],
    )

    assert.deepStrictEqual(
      scanInlineRanges('<ruby>食べ物《たべもの》 extra</ruby>', runtime),
      [],
    )
    assert.deepStrictEqual(scanInlineRanges('<ruby>A>B《ab》</ruby>', runtime), [])
    assert.deepStrictEqual(scanInlineRanges('<ruby>漢字《x>y》</ruby>', runtime), [])
    assert.deepStrictEqual(
      scanInlineRanges('<ruby>A<ruby>B《b》</ruby>C《c》</ruby>', runtime),
      [],
    )
    assert.deepStrictEqual(
      scanInlineRanges('<ruby><span>A</span>漢字《かんじ》</ruby>', runtime),
      [],
    )
    assert.deepStrictEqual(
      scanInlineRanges('<ruby>寿司《すし》<ruby>A>B《ab》</ruby>', runtime)
        .map((range) => range.text),
      ['寿司《すし》'],
    )
  }

  {
    const runtime = createRuntimePlan({
      starComment: true,
      starCommentParagraph: true,
      percentComment: true,
    })
    const analyzed = analyzeLines(
      ['★段落コメントです。', '続きです。', '', '通常です。'],
      runtime,
    )
    assert.strictEqual(analyzed.lines[0].paragraphType, 'star')
    assert.strictEqual(analyzed.lines[1].paragraphType, 'star')
    assert.strictEqual(analyzed.lines[3].paragraphType, null)

    // Markdown blank lines use ASCII spaces/tabs. A fullwidth space remains
    // inline paragraph content and must not split the analyzer paragraph.
    const fullwidthSpace = analyzeLines(
      ['★段落コメントです。', '　', '続きです。'],
      runtime,
    )
    assert.deepStrictEqual(
      fullwidthSpace.lines.map((line) => line.paragraphType),
      ['star', 'star', 'star'],
    )
  }

  {
    const runtime = createRuntimePlan({
      starComment: true,
      starCommentLine: true,
      percentComment: true,
      percentCommentLine: true,
    })
    const first = analyzeLines(['  ★行コメント', '  %%line'], runtime)
    assert.strictEqual(first.lines[0].lineModeRange.type, 'star')
    assert.strictEqual(first.lines[1].lineModeRange.type, 'percent')
    const second = analyzeLines(['  ★行コメント', '  %%line'], runtime, first.state)
    assert.ok(second.stats.cacheHits >= 2)
  }

  // Cached range payloads are shared intentionally, but immutable so one line
  // or caller cannot corrupt duplicate lines and later incremental results.
  {
    const runtime = createRuntimePlan({ starComment: true })
    const first = analyzeLines(['前★注★後', '前★注★後'], runtime)
    assert.strictEqual(first.lines[0].inlineRanges, first.lines[1].inlineRanges)
    assert.ok(Object.isFrozen(first.lines[0].inlineRanges))
    assert.ok(Object.isFrozen(first.lines[0].inlineRanges[0]))
    assert.throws(() => {
      first.lines[0].inlineRanges[0].start = 99
    }, TypeError)
    assert.throws(() => {
      first.lines[0].inlineRanges.push({ type: 'fake' })
    }, TypeError)

    // A caller can replace or move entries in the exposed Map, but unbranded
    // and wrong-source values are rejected instead of being returned.
    const branded = first.state.lineCache.get('前★注★後')
    const other = analyzeLines(['前★注★後'], createRuntimePlan({ ruby: true }))
    other.state.lineCache.set('前★注★後', branded)
    const differentProfile = analyzeLines(['前★注★後'], createRuntimePlan({ ruby: true }), other.state)
    assert.strictEqual(differentProfile.stats.cacheHits, 0)
    assert.deepStrictEqual(differentProfile.lines[0].inlineRanges, [])
    first.state.lineCache.set('前★注★後', { ...branded, inlineRanges: [] })
    const copied = analyzeLines(['前★注★後'], runtime, first.state)
    assert.strictEqual(copied.stats.cacheHits, 0)
    assert.strictEqual(copied.lines[0].inlineRanges[0].type, 'star')
    first.state.lineCache.set('別の行', branded)
    const moved = analyzeLines(['別の行'], runtime, first.state)
    assert.strictEqual(moved.stats.cacheHits, 0)
    assert.deepStrictEqual(moved.lines[0].inlineRanges, [])

    first.state.lineCache.set('前★注★後', { inlineRanges: [{ type: 'fake' }], lineModeRange: null })
    const second = analyzeLines(['前★注★後'], runtime, first.state)
    assert.strictEqual(second.stats.cacheHits, 0)
    assert.deepStrictEqual(
      second.lines[0].inlineRanges.map((range) => range.type),
      ['star'],
    )
  }

  // A sequence of evictions and hits must retain the latest keys in order,
  // including when a later window shrinks the same cache.
  {
    const runtime = createRuntimePlan({ ruby: true })
    const lines = ['A', 'B', 'C', 'A', 'D', 'A', 'E', 'F', 'E']
    const first = analyzeLineWindow(lines, runtime, 0, lines.length, null, { cacheLimit: 3 })
    assert.strictEqual(first.stats.cacheHits, 3)
    assert.deepStrictEqual([...first.state.lineCache.keys()], ['A', 'F', 'E'])
    const next = analyzeLineWindow(['F', 'G', 'H', 'G'], runtime, 0, 4, first.state, { cacheLimit: 2 })
    assert.strictEqual(next.state.lineCache, first.state.lineCache)
    assert.strictEqual(next.stats.cacheHits, 2)
    assert.deepStrictEqual([...next.state.lineCache.keys()], ['H', 'G'])
  }

  {
    const runtimeA = createRuntimePlan({ starComment: true, percentComment: true })
    const runtimeB = createRuntimePlan({ starComment: true, percentComment: false })
    const base = analyzeLineWindow(['前★注記★後', '通常行'], runtimeA, 0, 2, null, { cacheLimit: 16 })
    const next = analyzeLineWindow(['前★注記★後'], runtimeB, 0, 1, base.state, { cacheLimit: 16 })
    assert.strictEqual(next.state.inlineProfileMask, runtimeB.inlineProfileMask)
    assert.strictEqual(next.state.lineCache.size, 1)
    assert.strictEqual(next.stats.cacheHits, 0)
  }

  // Renderer-only delete and paragraph-class policies do not change analyzer
  // ranges, so incremental line-cache entries remain reusable across them.
  {
    const runtimePlain = createRuntimePlan({
      starComment: true,
      starCommentParagraph: true,
      percentComment: true,
      percentCommentParagraph: true,
    })
    const runtimeStyledDelete = createRuntimePlan({
      starComment: true,
      starCommentParagraph: true,
      starCommentDelete: true,
      starCommentParagraphClass: true,
      percentComment: true,
      percentCommentParagraph: true,
      percentCommentDelete: true,
      percentCommentParagraphClass: true,
    })
    assert.strictEqual(runtimePlain.inlineProfileMask, runtimeStyledDelete.inlineProfileMask)
    const first = analyzeLines(['★star★', '%%percent%%'], runtimePlain)
    const next = analyzeLines(['★star★', '%%percent%%'], runtimeStyledDelete, first.state)
    assert.strictEqual(next.stats.cacheHits, 2)
  }

  {
    const runtimeWithoutFigure = createRuntimePlan({ ruby: true })
    const runtimeWithFigure = createRuntimePlan({ ruby: true, figureReferenceAuto: true })
    const runtimeWithManualFigure = createRuntimePlan({ ruby: true, figureReferenceManual: true })
    assert.notStrictEqual(
      runtimeWithoutFigure.inlineProfileMask,
      runtimeWithFigure.inlineProfileMask,
    )
    assert.notStrictEqual(
      runtimeWithFigure.inlineProfileMask,
      runtimeWithManualFigure.inlineProfileMask,
    )
    const first = analyzeLines(['（図A.1）'], runtimeWithFigure)
    const next = analyzeLines(['（図A.1）'], runtimeWithoutFigure, first.state)
    assert.strictEqual(next.stats.cacheHits, 0)
    assert.deepStrictEqual(next.lines[0].inlineRanges, [])
  }

  {
    const runtime = createRuntimePlan({
      starComment: true,
      starCommentLine: true,
      starCommentParagraph: true,
      percentComment: true,
      percentCommentLine: true,
      percentCommentParagraph: true,
    })
    const ranges = scanInlineRanges('前★星★後%%注%%', runtime)
    assert.deepStrictEqual(ranges.map(r => r.text), ['★星★', '%%注%%'])
    const ratings = '★★ ★★★ ★★★★ %%%% %%%%% 前★A★★B★後%%a%%%%b%%'
    assert.deepStrictEqual(scanInlineRanges(ratings, runtime).map(r => ratings.slice(r.start, r.end)),
      ['★A★', '★B★', '%%a%%', '%%b%%'])
    const source = ['前★注★後%%追%%', '★行★末', '%%行%%末']
    const both = analyzeLines(source, runtime)
    assert.deepStrictEqual(both.lines.map(l => l.inlineRanges.map(r => r.text)), [['★注★', '%%追%%'], [], []])
    assert.deepStrictEqual(both.lines.map(l => l.lineModeRange?.type), [undefined, 'star', 'percent'])
    const isolated = createRuntimePlan({
      starComment: true, starCommentLine: true, starCommentInline: false,
      percentComment: true, percentCommentLine: true,
    })
    const next = analyzeLines(source, isolated, both.state)
    assert.strictEqual(next.stats.cacheHits, 0)
    assert.deepStrictEqual(next.lines[0].inlineRanges.map(r => r.text), ['%%追%%'])
  }

  // Paragraph context is not part of a reusable line-cache entry.
  {
    const active = createRuntimePlan({ starComment: true, starCommentParagraph: true, ruby: true })
    const repeated = '前★漢字《かんじ》★後'
    const lines = ['★注記', repeated, '', repeated]
    const full = analyzeLines(lines, active)
    assert.deepStrictEqual(full.lines.map(l => l.inlineRanges.map(r => r.type)), [[], ['ruby'], [], ['star']])
    const partial = analyzeLineWindow(lines, active, 1, 2, full.state, { expandToParagraphBoundaries: false })
    assert.deepStrictEqual(partial.lines, full.lines.slice(1, 2))
    assert.strictEqual(partial.lines[0].inlineRanges, full.lines[1].inlineRanges)
    assert.ok(Object.isFrozen(partial.lines[0].inlineRanges))
    assert.strictEqual(partial.stats.cacheHits, 1)
  }

  // The same cached line has three independent views. A paragraph edit
  // above the current window can change the view without changing the key.
  {
    const runtime = createRuntimePlan({
      starComment: true, starCommentParagraph: true,
      percentComment: true, percentCommentParagraph: true, ruby: true,
    })
    const text = '前★漢字《かんじ》★中%%注%%後'
    const lines = ['★段落', text, '', '%%段落', text, '', text]
    const first = analyzeLines(lines, runtime)
    const views = [1, 4, 6].map(i => first.lines[i].inlineRanges)
    assert.deepStrictEqual(views.map(ranges => ranges.map(r => r.type)),
      [['ruby', 'percent'], ['star'], ['star', 'percent']])
    const prev = first.state
    for (const [i, heading] of [[1, '%%変更'], [2, '通常'], [0, '★変更']]) {
      const partial = analyzeLineWindow([heading, text], runtime, 1, 2, prev, { expandToParagraphBoundaries: false })
      assert.strictEqual(partial.stats.cacheHits, 1)
      assert.strictEqual(partial.lines[0].inlineRanges, views[i])
      assert.ok(views[i].every(Object.isFrozen))
    }
    const bounded = analyzeLineWindow(lines, runtime, 0, lines.length, null, { cacheLimit: 2 })
    assert.deepStrictEqual(bounded.lines, first.lines)
    assert.strictEqual(bounded.state.lineCache.size, 2)
    const moved = analyzeLineWindow(['%%段落', text], runtime, 1, 2, bounded.state,
      { expandToParagraphBoundaries: false, cacheLimit: 2 })
    assert.deepStrictEqual(moved.lines[0].inlineRanges, views[1])
  }

  {
    const runtime = createRuntimePlan({})
    const analyzed = analyzeLines([], runtime)
    assert.deepStrictEqual(analyzed.lines, [])
    assert.strictEqual(analyzed.stats.lineCount, 0)
    assert.strictEqual(analyzed.stats.analyzedCount, 0)
  }

  {
    const runtime = createRuntimePlan({})
    const analyzed = analyzeLines(['前★注記★後', '  %%line'], runtime)
    assert.deepStrictEqual(
      analyzed.lines.map((line) => ({
        index: line.index,
        text: line.text,
        inlineRanges: line.inlineRanges,
        lineModeRange: line.lineModeRange,
        paragraphType: line.paragraphType,
      })),
      [
        { index: 0, text: '前★注記★後', inlineRanges: [], lineModeRange: null, paragraphType: null },
        { index: 1, text: '  %%line', inlineRanges: [], lineModeRange: null, paragraphType: null },
      ],
    )
    assert.strictEqual(analyzed.stats.analyzedCount, 2)
  }

  {
    assert.deepStrictEqual(normalizeLineWindow(10, 3, 7), { fromLine: 3, toLine: 7 })
    assert.deepStrictEqual(normalizeLineWindow(10, -2, 20), { fromLine: 0, toLine: 10 })
    assert.deepStrictEqual(normalizeLineWindow(0, 1, 2), { fromLine: 0, toLine: 0 })
  }

  {
    const lines = ['一行目', '二行目', '', '三行目', '四行目']
    assert.deepStrictEqual(
      expandToParagraphBoundaries(lines, 1, 2),
      { fromLine: 0, toLine: 2 },
    )
    assert.deepStrictEqual(
      expandToParagraphBoundaries(lines, 3, 4),
      { fromLine: 3, toLine: 5 },
    )
    assert.deepStrictEqual(
      expandToParagraphBoundaries(['一行目', '　', '三行目'], 1, 2),
      { fromLine: 0, toLine: 3 },
    )
  }

  {
    assert.strictEqual(shouldFullAnalyze(0, 1000), false)
    assert.strictEqual(shouldFullAnalyze(50, 1000), true) // 5%
    assert.strictEqual(shouldFullAnalyze(80, 10000), false) // 0.8%
    assert.strictEqual(shouldFullAnalyze(120, 10000), true) // over default line threshold
    assert.strictEqual(shouldFullAnalyze(50, 10000, { thresholdRatio: 0.004 }), true)
  }

  {
    const runtime = createRuntimePlan({
      starComment: true,
      starCommentParagraph: true,
      percentComment: true,
      percentCommentLine: true,
      ruby: true,
    })
    const lines = [
      '',
      '★段落コメントです。',
      '続きです。',
      '',
      '%%line note',
      '通常文です。',
    ]
    const window = analyzeLineWindow(lines, runtime, 2, 3)
    assert.deepStrictEqual(
      [window.stats.analyzedFrom, window.stats.analyzedTo],
      [1, 3],
    )
    assert.strictEqual(window.lines.length, 2)
    assert.strictEqual(window.lines[0].index, 1)
    assert.strictEqual(window.lines[0].paragraphType, 'star')
    assert.strictEqual(window.lines[1].paragraphType, 'star')

    const window2 = analyzeLineWindow(lines, runtime, 2, 3, window.state)
    assert.ok(window2.stats.cacheHits >= 2)
  }

  // Partial windows still inherit the type from the actual paragraph start.
  {
    const runtime = createRuntimePlan({
      starComment: true,
      starCommentParagraph: true,
    })
    const lines = ['★段落コメントです。', '続きです。', '', '通常です。']
    const partial = analyzeLineWindow(lines, runtime, 1, 2, null, {
      expandToParagraphBoundaries: false,
    })
    assert.strictEqual(partial.lines.length, 1)
    assert.strictEqual(partial.lines[0].index, 1)
    assert.strictEqual(partial.lines[0].paragraphType, 'star')

    const withContext = analyzeLineWindow(lines, runtime, 3, 4, null, {
      contextLines: 2,
    })
    assert.strictEqual(withContext.lines[0].index, 1)
    assert.strictEqual(withContext.lines[0].paragraphType, 'star')
  }

  {
    const runtime = createRuntimePlan({})
    const lines = ['前★注記★後', '', '%%line']
    const window = analyzeLineWindow(lines, runtime, 1, 2)
    assert.deepStrictEqual(
      window.lines.map((line) => ({
        index: line.index,
        text: line.text,
        inlineRanges: line.inlineRanges,
        lineModeRange: line.lineModeRange,
        paragraphType: line.paragraphType,
      })),
      [
        { index: 0, text: '前★注記★後', inlineRanges: [], lineModeRange: null, paragraphType: null },
        { index: 1, text: '', inlineRanges: [], lineModeRange: null, paragraphType: null },
        { index: 2, text: '%%line', inlineRanges: [], lineModeRange: null, paragraphType: null },
      ],
    )
    assert.deepStrictEqual(
      [window.stats.analyzedFrom, window.stats.analyzedTo, window.stats.analyzedCount],
      [0, 3, 3],
    )
  }

  // Parity check in guaranteed scope: plain inline marker text (no markdown syntax intersections).
  {
    const runtime = createRuntimePlan({
      starComment: true,
      percentComment: true,
      ruby: true,
      figureReference: true,
    })
    const input = '前★星★後%%注%%後 漢字《かんじ》 （図A.1）'
    const ranges = scanInlineRanges(input, runtime)
    const md = mdit().use(mdRendererInlineText, {
      starComment: true,
      percentComment: true,
      ruby: true,
      figureReference: true,
    })
    const html = md.render(input)
    assert.ok(html.includes('<span class="star-comment">★星★</span>'))
    assert.ok(html.includes('<span class="percent-comment">%%注%%</span>'))
    assert.ok(html.includes('<ruby>漢字<rp>《</rp><rt>かんじ</rt><rp>》</rp></ruby>'))
    assert.ok(html.includes('（<span class="f-ref">図A.1</span>）'))
    assert.deepStrictEqual(
      ranges.map((r) => r.type),
      ['star', 'percent', 'ruby', 'figure-reference'],
    )
  }
}
