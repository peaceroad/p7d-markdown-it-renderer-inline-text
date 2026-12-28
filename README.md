# p7d-markdown-it-renderer-inline-text

Inline text transform plugin for markdown-it.

It adds:

- Ruby conversion (`漢字《かんじ》`)
- Automatic and explicit figure-reference decoration (`（図1）`, `**Figure A**`, `*Fig. 1*`)
- Star comments (`★...★`)
- Percent comments (`%%...%%`)

## Quick Start

```js
import mdit from 'markdown-it'
import mditRendererInlineText from '@peaceroad/markdown-it-renderer-inline-text'

// Ruby/figure/star/percent transforms work with both html:true and html:false.
const md = mdit({ html: true }).use(mditRendererInlineText, {
  ruby: true,
  figureReference: true,
  starComment: true,
  percentComment: true,
})

console.log(md.render('今夜は★カツ★カレーです。'))
// <p>今夜は<span class="star-comment">★カツ★</span>カレーです。</p>

console.log(md.render('今日は甘味処が%%午後%%休みです。'))
// <p>今日は甘味処が<span class="percent-comment">%%午後%%</span>休みです。</p>

console.log(md.render('昼食は親子丼《おやこどん》です。'))
// <p>昼食は<ruby>親子丼<rp>《</rp><rt>おやこどん</rt><rp>》</rp></ruby>です。</p>

console.log(md.render('詳細は（図A.1）を参照してください。'))
// <p>詳細は（<span class="f-ref">図A.1</span>）を参照してください。</p>

console.log(md.render('詳細は **図A.1** を参照してください。'))
// <p>詳細は <span class="f-ref">図A.1</span> を参照してください。</p>
```

For classes, IDs and other attributes in Markdown, see [Optional attributes](#optional-attributes).

## Ruby Syntax

Ruby conversion is based on:

- bare shorthand: `([Han + 0-9A-Za-z._-]+)《reading》`
- explicit wrapper shorthand: `<ruby>base《reading》</ruby>` (open/close pair required, case-insensitive tag match)

Examples:

```
Input: 寿司は職人《しょくにん》の技です。
Output: <p>寿司は<ruby>職人<rp>《</rp><rt>しょくにん</rt><rp>》</rp></ruby>の技です。</p>

Input: 商品名はRAMEN2025《らーめんにーぜろにーごー》です。
Output: <p>商品名は<ruby>RAMEN2025<rp>《</rp><rt>らーめんにーぜろにーごー</rt><rp>》</rp></ruby>です。</p>
```

When the base text has long kanji runs, spaces, or hiragana/katakana, use an
explicit `<ruby>...</ruby>` boundary for predictable wrapping. The explicit
form accepts nonempty plain-text base and reading fields without nested angle
markup, raw angle characters, or extra ruby brackets. Bare shorthand keeps the
stricter Han/ASCII base grammar:

```md
Input: お店の名物<ruby>鯛茶漬《たいちゃづけ》</ruby>を紹介します。
Output: <p>お店の名物<ruby>鯛茶漬<rp>《</rp><rt>たいちゃづけ</rt><rp>》</rp></ruby>を紹介します。</p>
```

Ruby shorthand conversion works in both `html:true` and `html:false`. With `html:false`, HTML-like input is generally escaped, while ruby shorthand and explicit `<ruby>...</ruby>` wrappers are still rendered as ruby HTML.
Each complete explicit wrapper owns its entire range. If that range contains a
nested `<ruby>` wrapper or other inline markup, its shorthand is left
unconverted instead of converting a bare-looking suffix inside the wrapper.
With `html:true`, an existing parsed `<ruby>` wrapper may carry attributes;
direct plain-text shorthand is converted inside that wrapper without creating
a nested `<ruby>` element. Attribute-bearing wrappers remain escaped under
`html:false`, where only the exact attribute-free shorthand wrapper is the
explicit HTML exception.
If the wrapper is unclosed (for example `<RUBY>寿司《すし》`), the wrapper text is treated as normal text and only shorthand part is converted.

`html:false` example:

```md
Input:案内文：<ruby>寿司《すし》</ruby>を掲載します。
Output:<p>案内文：<ruby>寿司<rp>《</rp><rt>すし</rt><rp>》</rp></ruby>を掲載します。</p>
```

## Figure Reference Syntax

`figureReference: true` enables both authoring styles. Use the two mode-specific
options when only one style is wanted or when overriding one side of the
shorthand:

- `figureReferenceAuto`: automatically decorate a recognized label and
  identifier inside paired ASCII or fullwidth parentheses. The parentheses and
  surrounding whitespace are preserved.
- `figureReferenceManual`: treat an exact recognized reference wrapped in
  `**...**` or `*...*` as an explicit reference marker. Both use the configured
  figure-reference tag instead of emitting `<strong>` or `<em>` because the
  wrapper is a presentation hook rather than author emphasis.

```md
Input: 詳細は（図1）と（図A.1）を参照してください。
Output: <p>詳細は（<span class="f-ref">図1</span>）と（<span class="f-ref">図A.1</span>）を参照してください。</p>

Input: See (Figure 1-1) and (Figure A).
Output: <p>See (<span class="f-ref">Figure 1-1</span>) and (<span class="f-ref">Figure A</span>).</p>

Input: See (Fig. 1), (Fig.A-1), and (Figure.A.1).
Output: <p>See (<span class="f-ref">Fig. 1</span>), (<span class="f-ref">Fig.A-1</span>), and (<span class="f-ref">Figure.A.1</span>).</p>

Input: 詳細は（図3、4）と（図A-1、図B-1）を参照してください。
Output: <p>詳細は（<span class="f-ref">図3、4</span>）と（<span class="f-ref">図A-1、図B-1</span>）を参照してください。</p>

Input: See (Figure 3, Figure 4) and (Figs. 5 and 6).
Output: <p>See (<span class="f-ref">Figure 3, Figure 4</span>) and (<span class="f-ref">Figs. 5 and 6</span>).</p>

Input: 詳細は（**図1**）と **図A.1** を参照してください。
Output: <p>詳細は（<span class="f-ref">図1</span>）と <span class="f-ref">図A.1</span> を参照してください。</p>

Input: See *Figure A* and **Figures 3 and 4**.
Output: <p>See <span class="f-ref">Figure A</span> and <span class="f-ref">Figures 3 and 4</span>.</p>
```

Recognized forms:

- Parentheses must be a matching `(...)` or `（...）` pair.
- Japanese references start with `図` and have no intervening space.
- A Japanese reference can list identifiers with `、`; `図` may be omitted or
  repeated after the separator. This covers `図3、4`, `図3、図4`, and mixed
  identifiers such as `図A-1、B-1、図C.1`.
- English references start with case-sensitive `Figure`, `Figures`, `Fig`, or
  `Figs`.
- `Figure` / `Figures` are followed by either an ASCII dot or one or more
  spaces, tabs, or fullwidth spaces.
- `Fig` / `Figs` are followed by one or more such spaces, or by an ASCII dot
  with optional spaces after it. This covers `Fig 1`, `Fig.1`, and `Fig. 1`.
- Singular English labels can be repeated in a comma/`and` list, such as
  `Figure 3, Figure 4` or `Fig. 3 and Fig. 4`. The same label form must be used
  for every item.
- Plural `Figures` / `Figs` require at least two identifiers and a final
  `and`; intermediate identifiers are optional, and lists of three or more
  may use an Oxford comma. This covers `Figures 3 and 4`, `Figures 3, 4 and 5`, and
  `Figs. 3, 4, and 5`.
- Each identifier component is either one ASCII/fullwidth uppercase letter or
  one or more ASCII/fullwidth digits.
- Components can be joined with ASCII `.` or `-`.

Examples include `図1`, `図１`, `図A`, `図Ａ`, `図1.1`, `図A.1`, `図1-1`,
`図A-1`, `Figure 1`, `Figure A.1`, `Figure.1`, `Figure.A-1`, and
`Figure.A.1`, `Fig 1`, `Fig.1`, `Fig. 1`, and `Fig.A-1`. A recognized list is
wrapped as one reference phrase rather than one element per identifier.
Lowercase aliases such as `figure` / `fig` and all-uppercase `FIG` are not
recognized. Fullwidth separators such as `．`, `－`, `：`, and `，` are
intentionally not recognized. English shorthand without a repeated or plural
label, such as `Figure 3, 4`, is also left unchanged.

Both modes default to `<span class="f-ref">`. Use `figureReferenceTag` to select
`span`, `b`, or `i` for both. Set `figureReferenceManualTagFromMarker: true`
when manual `**...**` should use `b` and manual `*...*` should use `i` instead.
Use `figureReferenceClass` to change the class in both modes.
The plugin emits the class hook but does not bundle a stylesheet for it.

```js
md.use(mditRendererInlineText, {
  figureReferenceManual: true,
  figureReferenceManualTagFromMarker: true,
})
// **図1** -> <b class="f-ref">図1</b>
// *図1*   -> <i class="f-ref">図1</i>
```

Manual mode accepts only an exact recognized reference inside one asterisk
delimiter pair. It intentionally leaves `_図1_`, `***図1***`, `** 図1 **`, and
ordinary emphasis such as `**重要**` to markdown-it.
It reuses markdown-it's parsed emphasis tokens; if a preset disables the
`emphasis` inline rule (for example the unmodified `zero` preset), manual mode
has no delimiter tokens to retag and leaves the source unchanged.
Inline/fenced code and link destinations are not rewritten. With `html:true`,
raw HTML and its attributes are also left unchanged. With `html:false`,
HTML-looking source is ordinary text, so a reference inside it can be
decorated while markdown-it escapes the tag-like text. An odd backslash run
before either opening parenthesis prevents conversion. Markdown-it removes the
escaping backslash from `\(Figure 1)`; a backslash before fullwidth `（` remains
literal because it is not standard Markdown ASCII punctuation.

### Compatibility with `@peaceroad/markdown-it-figure-with-p-caption`

Caption detection runs before this plugin's manual core transform, so plain
caption labels such as `図1　Caption` and `Figure 1. Caption` remain owned by the
figure plugin. This is stable in either `.use(...)` order. Caption labels
generated as `<span>`, `<b>`, or `<strong>` by that plugin are not retagged;
explicit references in caption body text can still use the manual syntax.

Do not use `**図1**` as the leading caption label. The figure plugin does not
recognize an emphasis token as a caption label even without this plugin. Use a
plain source label and its `bLabel: true` option when the rendered caption label
should use `<b>`.

The classes intentionally remain role-specific: `f-img-label` identifies a
label in a caption, while `f-ref` identifies a reference in body text. When
they need the same appearance, group the selectors in CSS (for example,
`:where(.f-img-label, .f-ref)`) rather than making the DOM roles share one
class name.

## ★ / %% Comment Syntax

[日本語の仕様と移行例](docs/comments.ja.md)

Enable each marker separately with `starComment` or `percentComment`.
Inline pairs work by default even when line or paragraph mode is enabled.
A marked line or paragraph takes priority over pairs of the same kind inside it.

- Star: `★...★` -> `<span class="star-comment">...</span>`
- Percent: `%%...%%` -> `<span class="percent-comment">...</span>` (or custom class)

- Each marker has its own options. The first complete inline pair treats other markers inside it as literal text.
- Escaped markers (odd backslash parity) stay as plain text.
- In a backslash run before a marker, each pair produces one literal backslash; an unpaired final backslash escapes the marker. This is consistent for `html: false` and `html: true`.
- In default span mode, matched ranges are wrapped and preserved in output.
- In delete mode, only the enabled marker type is removed from output.
- In inline mode, marker ranges are fixed by preparse before markdown inline formatting.
- Empty pairs are literal. At an opening position, a run of two or more
  stars or four or more percent signs is preserved as a whole. Adjacent
  nonempty pairs such as `★one★★two★` still work. A space counts as content.
- With line mode enabled for a marker, inline pairs of that kind must
  close on the same line. See [line comment scope](#line-comment-scope)
  for ratings at the beginning of a line. Otherwise a pair can span a
  newline in the same paragraph. Separate stars in `評価★3.5、★4.5`
  form a pair. Escape both stars or turn off `starCommentInline` to keep them.

### Escape Markers

```md
Input:料理名は\★限定★ではありません。
Output:<p>料理名は★限定★ではありません。</p>

Input:今日の注記は\%%内輪%%ではありません。
Output:<p>今日の注記は%%内輪%%ではありません。</p>
```

Escape both ends when showing an example such as `\★note\★` or `\%%note\%%`.
An escaped percent sign cannot complete the preceding opener. With inline
deletion, `%\%keep%%` displays `%%keep%%`. In `\%%%note%%` and `\%%%%note%%`,
the final two signs before `note` can still open a pair, leaving `%` and
`%%` respectively.

### Character references

A star or percent sign decoded from a character reference is always text.
It cannot open or close an inline comment, start a line or paragraph comment,
or trigger a paragraph class. Both signs in a `%%` marker must be literal.
This applies with either value of `html` in both decoration and deletion modes.

- `前&#9733;★削除★公開★末` becomes `前★公開★末` with star pair deletion.
- `%&#37;公開&percnt;%` displays `%%公開%%`.
- `前★A&starf;B★後` has two literal delimiters. Deletion leaves `前後`.

**Before publishing**, check manuscripts that used references such as `&#x2605;` or
`&#37;&#37;` to hide notes. Those notes may now appear in the output.
Strict mode does not report them. Use literal markers for comments you want removed.

### Span Element (Default)

Basic:

```
Input: 蕎麦は★売り切れ次第終了です。★美味しいです。
Output: <p>蕎麦は<span class="star-comment">★売り切れ次第終了です。★</span>美味しいです。</p>

Input: 喫茶店に%%季節限定の%%パフェがあります。
Output: <p>喫茶店に<span class="percent-comment">%%季節限定の%%</span>パフェがあります。</p>

Input: 今日は★**本日のおすすめ**の★ハンバーグを注文します。
Output: <p>今日は<span class="star-comment">★**本日のおすすめ**の★</span>ハンバーグを注文します。</p>
```

In `html:true`, inline HTML inside a marker range is kept as HTML:

```md
Input: メニューから★<span>だし</span>香る★うどんを選びます。
Output: <p>メニューから<span class="star-comment">★<span>だし</span>香る★</span>うどんを選びます。</p>
```

Marker priority is high in inline mode (`html:true` / `html:false`): markdown syntax inside marker ranges stays literal.

```
Input: **春★御膳**定★食を案内します。
Output: <p>**春<span class="star-comment">★御膳**定★</span>食を案内します。</p>
```

### Links and image descriptions

In `[前★注★後](x)` the decoration stays inside the link. Image descriptions
use plain text. For `![前★注★後\★](x)`, decoration gives `alt="前★注★後★"`
and deletion gives `alt="前後★"`. The image renderer escapes the attribute once.

### Delete option

In inline mode, `starCommentDelete: true` removes `★...★` ranges and
`percentCommentDelete: true` removes `%%...%%` ranges. The two options
are independent.

In paragraph mode, delete removes only the marked paragraph. It does not delete
the containing list item or neighboring paragraphs, and adjacent visible
paragraphs are emitted without a placeholder blank line. If the marked
paragraph is the only content of a list item, the structural empty `<li></li>`
remains. If source inline HTML opens in that paragraph and closes outside it,
paragraph deletion fails closed instead of orphaning the external close tag.
Paragraph deletion and paragraph classes apply only to actual paragraphs.
Headings and `renderInline(...)` still process inline pairs, escapes, ruby
and figure references.

Non-delete line and paragraph modes wrap the complete parsed inline range, so
nested links, emphasis, and code spans remain inside balanced comment markup.
When a link, emphasis run or HTML element crosses a line boundary, line
decoration wraps the visible leaves separately. Paragraph decoration uses
the same fallback for unbalanced HTML. Line decoration skips ranges whose
boundaries are hidden inside a single token, such as a multiline HTML tag
or code span.

```js
const md = MarkdownIt().use(rendererInlineText, {
  starComment: true,
  starCommentDelete: true,
  percentComment: true,
  percentCommentDelete: true,
})

console.log(md.render('カレーのメインは%%海老%%鶏肉です。'))
// <p>カレーのメインは鶏肉です。</p>
console.log(md.render('カレーのメインは★あさり★マトンです。'))
// <p>カレーのメインはマトンです。</p>
```

### Line comment scope

Enable `starComment` with `starCommentLine`, or `percentComment` with
`percentCommentLine`, to mark whole body lines. The same scope applies to decoration
and deletion. A line needs no closing marker. A closing marker does not
protect later text on that line.

| Markdown | Result with both line deletions enabled |
| --- | --- |
| `★メモ★` followed by a newline and `本文` | Keeps `本文` |
| `### ★お知らせ` | Keeps the heading and its text |
| `★★` or `★★★` in a table cell | Keeps every star, including in multiline cells |
| `- ★★★` or `- > ★★★` | Keeps the rating on the item marker line |
| `- ★注★公開` | Keeps the item with `公開` after inline deletion |
| `★メモ` followed by a newline and `前★注★後` | Keeps `前後` |
| `- 親` followed by `  %%メモ` and `  本文` on separate lines | Keeps `親` and `本文` in the item |
| `> ★メモ` followed by a newline and `> 本文` | Keeps the quoted paragraph with `本文` |
| `[^n]: ★重要` with footnote-here | Keeps `★重要` in the note |

The first line of an item or note is protected when it shares a line with
the list marker or note definition. Later body lines, including the first
paragraph after an empty marker, can contain comments. A standalone
paragraph starting with `★★★` still counts as a comment. Use `\★★★` to
display that rating in line mode.

**Migrating from 0.12.x to 0.13.0.** Review output in both directions before publishing.
Inline deletion may now remove pairs that used to be visible. For markers
previously limited to line or paragraph mode, set `starCommentInline: false`
or `percentCommentInline: false` to keep those pairs literal. Empty inline
pairs now remain visible. Earlier line mode also processed headings,
table cells, item and note openers, and `md.renderInline()` fragments.
To extend the scope to those locations, set `commentLineIncludeNonBody: true`.
Otherwise review them for previously hidden notes.
When switching from paragraph deletion to line deletion, mark every
private line. Strict diagnostics cannot flag text outside the selected scope.

### Deleting comment lines

Line deletion runs after block parsing and before inline parsing.
For each enabled marker, a literal `★` or `%%` at the start of an
[eligible line](#line-comment-scope) removes that whole line. Leading ASCII spaces and tabs are
allowed. A marker after other text can still start an inline pair.

```js
const md = MarkdownIt().use(rendererInlineText, {
  starComment: true, starCommentLine: true, starCommentDelete: true,
  percentComment: true, percentCommentLine: true, percentCommentDelete: true,
})

md.render('本文 `abc\n★編集メモ\ndef`') // '<p>本文 <code>abc def</code></p>\n'
md.render('★[非公開\n本文](url)')       // '<p>本文](url)</p>\n'
md.render('前文  \n%%編集メモ\n本文')   // '<p>前文<br>\n本文</p>\n'
```

- Inline code, math, links and HTML are parsed from the remaining text.
  In `本文 $x+\n★編集メモ\ny$` an inline math plugin sees `$x+\ny$`.
  A hard break on the preceding line survives between two retained lines.
  If only comment lines follow, the final newline and its hard break marker
  disappear together. An escaped backslash or a backslash followed by spaces
  stays literal.
  A hard break on a deleted line disappears with that line.
- Deletion can leave unmatched markup. For `★<b>非公開\n本文</b>`,
  markdown-it renders `<p>本文</b></p>` with `html: true` and
  `<p>本文&lt;/b&gt;</p>` with `html: false`. Strict mode considers this
  a successful deletion. It does not validate the resulting HTML.
- Block structure is preserved. Fenced and indented code, HTML blocks and
  math blocks recognized by the block parser keep their contents in either scope.
  Removing a line never triggers a second block parse. For example, put a
  blank line between a comment and a following `$$` block if the math
  plugin requires a paragraph break to recognize display math.
- The filtered text becomes `inline.content`. The original `state.src` and
  block line ranges stay available. A plugin that protects lines by block
  maps must supply those maps before core `inline`.

### Diagnosing skipped deletions

Set `commentDeleteDiagnostics` on the renderer together with a delete option.
Choose `true` to inspect skipped deletions in a preview. Choose `'strict'` to
stop a build before markdown-it renders a document with a known deletion
failure. The default `false` leaves the output and the caller's `env` unchanged.

```js
import MarkdownIt from 'markdown-it'
import rendererInlineText, { CommentDeleteError } from '@peaceroad/markdown-it-renderer-inline-text'

const options = { starComment: true, starCommentDelete: true }
// The opening <b> is inside the comment and its closing tag is outside.
const source = '前★<b>非公開★本文</b>'
const preview = MarkdownIt({ html: true }).use(rendererInlineText, { ...options, commentDeleteDiagnostics: true })
const env = {}
preview.render(source, env) // The comment remains in this preview.
console.log(env.rendererInlineTextDiagnostics)
// [{ type: 'comment-delete-skipped', marker: 'star', mode: 'inline',
//    reason: 'unsafe-inline-html', map: [0, 1] }]

const build = MarkdownIt({ html: true }).use(rendererInlineText, { ...options, commentDeleteDiagnostics: 'strict' })
try {
  build.render(source)
} catch (error) {
  if (error instanceof CommentDeleteError) console.error(error.diagnostics)
  throw error
}
```

Both enabled settings replace `env.rendererInlineTextDiagnostics` with a fresh
array on each `parse`, `parseInline`, `render` or `renderInline` call. A successful
check returns an empty array in that field. Strict mode collects all findings
before throwing `CommentDeleteError` with `code === 'ERR_COMMENT_DELETE_SKIPPED'`.
The error carries the same array in `error.diagnostics` and also works without
a caller-supplied `env`.

Each entry describes one marker (`star` or `percent`) in one inline block.
`map` is a copy of that block's markdown-it line range, with a zero-based start
and an exclusive end, or `null` if unavailable. For `renderInline` and
`parseInline`, markdown-it supplies a synthetic block map of `[0, 1]`.
Multiple failures of the same kind in a block share one entry. Entries
contain no source text, HTML, URLs or tokens. The plugin itself does no logging.

- `inline` / `unsafe-inline-html` means a pair could not be removed safely, for example because an HTML element crosses its boundary.
- `line` / `unreliable-line-boundary` means the renderer could not isolate the marked line. A multiline code span or inline formula, a merged break or text inserted at a line boundary can cause this.
- `line` / `opaque-multiline-token` means a marked line contains a token with embedded newlines that cannot be split safely.
- `paragraph` / `unbalanced-paragraph` means removing the marked paragraph would break the surrounding Markdown or HTML structure.

A plugin can supply a marker after the source line filter has run.
Deleting such a line requires reliable boundaries in the final tokens.
If a plugin merges lines, the original line starts can still identify a
skipped deletion. Literal comment lines have already been removed at this
point. Pairs removed with a whole line or paragraph need no report.

Strict mode checks deletion attempts recognized by the renderer. It cannot
guarantee that a document contains no private text. Unmatched inline markers,
escaped markers, protected blocks and syntax outside the selected mode are outside
this check. Plugins that rewrite markers or replace entire blocks can make
the original ranges impossible to identify. The source analyzer does not
run these checks.

### Line and Paragraph Mode

Line mode example:

Options:`{ starComment: true, starCommentLine: true }`

```
Input:
通常案内
★売り切れ注意
通常案内
Output:<p>通常案内
<span class="star-comment">★売り切れ注意</span>
通常案内</p>
```

Percent comments follow the same line/paragraph behaviors with `percentCommentLine`, `percentCommentParagraph`, and `percentCommentParagraphClass`.

Paragraph mode example:

Options:`{ starComment: true, starCommentParagraph: true }`

```
Input: ★本日は売り切れ次第終了です。
Output: <p><span class="star-comment">★本日は売り切れ次第終了です。</span></p>
```

Paragraph-only class example:

Options:`{ starComment: true, starCommentParagraph: true, starCommentParagraphClass: true }`

```
Input: ★本日は売り切れ次第終了です。
Output: <p class="star-comment">★本日は売り切れ次第終了です。</p>
```

## Options

- `ruby` (default: `false`)
  Enable ruby conversion.

- `figureReference` (default: `false`)
  Enable both automatic and manual figure-reference conversion. It supplies the default for each mode-specific option.

- `figureReferenceAuto` (default: value of `figureReference`)
  Automatically decorate recognized single or listed `図...`, `Figure...` / `Figures...`, and `Fig...` / `Figs...` references inside paired parentheses. An explicit value overrides `figureReference` for this mode.

- `figureReferenceManual` (default: value of `figureReference`)
  Convert exact single or listed `**reference**` / `*reference*` author markers with the configured reference tag and class. An explicit value overrides `figureReference` for this mode.

- `figureReferenceTag` (default: `"span"`)
  Output tag for automatic and manual references. Allowed values are `"span"`, `"b"`, and `"i"`.

- `figureReferenceManualTagFromMarker` (default: `false`)
  In manual mode, derive the tag from the author marker instead of `figureReferenceTag`: `**reference**` uses `<b>` and `*reference*` uses `<i>`.

- `figureReferenceClass` (default: `"f-ref"`)
  CSS class for automatic and manual references.

- `commentLineIncludeNonBody` (default: `false`)
  Set to `true` to extend [line comments](#line-comment-scope) to all inline
  blocks, including headings, table cells and standalone inline fragments.
  This boolean only affects markers in line mode.

- `commentDeleteDiagnostics` (default: `false`)
  Use `true` to [collect skipped deletions](#diagnosing-skipped-deletions) in `env.rendererInlineTextDiagnostics` or `'strict'` to collect them and throw before rendering. An unsupported value raises a `TypeError` at installation.

- `starComment` (default: `false`)
  Enable star comments.

- `starCommentInline` (default: `true`)
  Recognize nonempty `★...★` pairs when `starComment` is enabled. Set to
  `false` for line-only or paragraph-only star comments.

- `starCommentDelete` (default: `false`)
  Delete star-comment spans instead of rendering them.

- `starCommentParagraph` (default: `false`)
  Paragraph mode for stars (paragraph starts with `★`).

- `starCommentLine` (default: `false`)
  Mark eligible body lines starting with `★`. See [deleting comment lines](#deleting-comment-lines).

- `starCommentParagraphClass` (default: `false`)
  In star paragraph mode, add class to `<p>` and skip inner span wrapping. `true` uses `"star-comment"`, and a string uses that class name.

- `percentComment` (default: `false`)
  Enable percent comments.

- `percentCommentInline` (default: `true`)
  Recognize nonempty `%%...%%` pairs when `percentComment` is enabled. Set to
  `false` for line-only or paragraph-only percent comments.

- `percentCommentDelete` (default: `false`)
  Delete percent-comment spans instead of rendering them.

- `percentCommentParagraph` (default: `false`)
  Paragraph mode for percents (paragraph starts with `%%`).

- `percentCommentLine` (default: `false`)
  Mark eligible body lines starting with `%%`. See [deleting comment lines](#deleting-comment-lines).

- `percentCommentParagraphClass` (default: `false`)
  In percent paragraph mode, add class to `<p>` and skip inner span wrapping. `true` uses `percentClass`, and a string uses that class name.

- `percentClass` (default: `"percent-comment"`)
  CSS class for percent-comment spans.

Notes:

- If `starCommentLine` is `true`, `starCommentParagraph` is disabled.
- If `percentCommentLine` is `true`, `percentCommentParagraph` is disabled.
- In paragraph mode, delete takes precedence over `starCommentParagraphClass` / `percentCommentParagraphClass`; a paragraph that cannot be deleted safely is left unchanged rather than falling back to a class.
- Line and paragraph modes take priority over inline pairs of the same kind within their own ranges. Pairs elsewhere follow the corresponding inline option.
- Star and percent line modes can be enabled together; mixed ★/%% lines are classified independently, including delete mode.
- `percentClass` is escaped via `md.utils.escapeHtml`.
- `figureReferenceTag` is validated at setup time; token attribute rendering escapes `figureReferenceClass`.
- `figureReferenceManualTagFromMarker` affects only the manual output tag; range recognition is unchanged.
- `figureReference: true` enables both modes; explicit `figureReferenceAuto` / `figureReferenceManual` values override the shorthand independently.

## Analyzer API (Experimental)

You can also import a parserless analyzer API from:

```js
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
} from '@peaceroad/markdown-it-renderer-inline-text/analyzer'
```

This API is intended for editor-side highlighting (for example VSCode) without running markdown-it.

Recommended editor workflow:

- Use `analyzeLineWindow(...)` for viewport/diff updates.
- Expand a changed range with `expandToParagraphBoundaries(...)` (or use `analyzeLineWindow` default expansion).
- Paragraph types are resolved from the actual paragraph start even when a requested window or its context starts mid-paragraph.
- Use `shouldFullAnalyze(changeCount, totalLines)` to decide when to fallback to full-document `analyzeLines(...)`.
- Keep final HTML output on `markdown-it + plugin` (not analyzer output).
- Results from `normalizeOptions(...)` and `createRuntimePlan(...)` are frozen. You can pass the same normalized options to the renderer and `createRuntimePlan(...)`. Use a fresh option object when behavior changes.
- Treat `inlineRanges` and `lineModeRange` returned by `analyzeLines(...)` and
  `analyzeLineWindow(...)` as read-only. Cached range arrays and range objects
  are frozen so duplicate lines and later incremental analyses cannot be
  corrupted through shared references.

Guaranteed parity scope:

- marker escape parity (`★`, `%%`)
- inline marker pairing in inline mode (`starInlineEnabled` / `percentInlineEnabled`)
- line-start checks on the supplied text (`starCommentLine` / `percentCommentLine`)
- ruby shorthand range detection outside inline marker-wrapped ranges
- automatic/manual figure-reference range detection outside inline marker-wrapped ranges

`scanInlineRanges` scans the supplied text without block context.
`analyzeLines` and `analyzeLineWindow` omit same-kind inline pairs within
marked lines and paragraphs.

With `figureReferenceAuto`, matching ranges use `type: "figure-reference"` and
cover the full parenthesized source range. With `figureReferenceManual`, they
cover the full asterisk-marked range. Rendering wraps only the recognized label
and identifier in either mode.

Out of scope for strict parity:

- `commentLineIncludeNonBody` and block ownership. The analyzer reports
  lexical candidates. Only the renderer knows which lines belong to a
  heading, table cell, list item, note or quoted paragraph.
- full markdown-it token behavior (lists, links, emphasis nesting, fenced blocks)
- HTML block/inline token boundary decisions made by markdown-it and other plugins
- analyzer parity for source entities that markdown-it decodes before a manual
  figure-reference or ruby decision
- renderer-time wrapper suppression / list-item hiding behavior

## Notes

### Rule Details

- Escape parity rule:
  - Odd number of backslashes before marker: marker is escaped.
  - Even number: marker can participate in pairing.
- In inline mode (`html:true` / `html:false`), one preparse pass selects the earliest valid enabled star, percent, or figure-reference candidate.
- Markdown inline syntax inside a marker range is kept literal (for example, `★**bold**★`, ``★`code`★``, `★[link](...)★`).
- Ruby conversion runs on text tokens; when marker preparse has already wrapped a range, ruby conversion does not rewrite inside that wrapped marker content.
- Figure references emit normal paired inline tokens; figure-only configuration does not install the core conversion rule.

### HTML Boundary Behavior

- [Line deletion](#deleting-comment-lines) runs before inline HTML is recognized.
- With `html:true`, subsequent text conversion targets markdown-it inline
  `text` tokens. It skips HTML attributes and raw-text elements such as
  `script`, `style`, `textarea` and `title`.
- Raw `html_block` token bodies are left intact.
- Inside literal-priority ★/%% ranges, enabled markdown-it `html_inline` and
  `entity` rules remain authoritative: valid inline HTML is preserved,
  character references are decoded as usual, and other `<`, `>`, and `&`
  characters are escaped. Other Markdown delimiters in the range remain
  literal. Preserved inline HTML must be structurally self-contained inside the
  marker pair. If an opening or closing source tag would cross the generated
  comment boundary, conversion and deletion both fail closed for that pair.
- With `html:false`, HTML-like input is treated as text and escaped, but marker/ruby transforms still apply. Explicit `<ruby>...</ruby>` wrappers used with ruby shorthand are preserved.

Block/inline example:

```
Input: <div>店内に★売り切れ注意の★張り紙が貼ってあります。</div>
Output: <div>店内に★売り切れ注意の★張り紙が貼ってあります。</div>

Input:
<div>

店内に★売り切れ注意の★張り紙が貼ってあります。

</div>

Output:
<div>
<p>店内に<span class="star-comment">★売り切れ注意の★</span>張り紙が貼ってあります。</p>
</div>
```

### Optional attributes

This plugin works without attrs. For Markdown attributes, install upstream `markdown-it-attrs` or the `@peaceroad/markdown-it-attrs` fork in your application. Register just one, before or after this plugin. If your parser already uses attrs, keep that registration.

```js
import mdit from 'markdown-it'
import attrs from 'markdown-it-attrs'
import rendererInlineText from '@peaceroad/markdown-it-renderer-inline-text'

const md = mdit().use(attrs).use(rendererInlineText, { ruby: true, figureReference: true })
```

To use the fork, change the `attrs` import to `@peaceroad/markdown-it-attrs`. The selected package parses and filters attributes. The analyzer reports ranges in the original Markdown.

- In `漢字《かんじ》  {.note}`, the paragraph gets `note` and one space remains after the ruby.
- In `**図1**{.ref #fig}`, manual figure conversion keeps the ID and adds the figure class alongside `ref`.
- For a final attribute line after a soft break, line mode accounts for the break consumed by attrs. A hard break stays visible. For example, `★注\n本文\n{.note}` in star line deletion mode leaves `<p class="note">本文</p>`.
- With strong-ja and CJK, use `coreRulesBeforePostprocess: []` to let attrs see the original line breaks.

**Differences between upstream `markdown-it-attrs` 5.0.1 and the fork `@peaceroad/markdown-it-attrs` 5.0.1-p7d.2**

- For `*e*{title="a}b"} next`, both packages set the `title` of `<em>` to `a}b`. Upstream also leaves `b"}` before `next`. The fork leaves only the space and `next` after the emphasis.
- Use `md.render('Body\n{.note}')` to apply the class to a paragraph. With `md.renderInline('Body\n{.note}')`, there is no paragraph to receive the class. Both packages keep the two lines as text. Upstream also reports a transform error through `errorHandler` or the console. The fork handles this case without an error.

### markdown-it Compatibility

- Tested with `markdown-it` 14.3.0, 15.0.0, 15.1.1, 15.2.1, and 15.2.2.
- The renderer filters literal comment lines before inline parsing. Inline preparse handles paired comments and automatic figure references. The final core pass handles ruby, line decoration, late markers, paragraph comments, and manual figure references. It may rewrite `text` tokens to `html_inline`.
- If another plugin expects raw `text` only, run that plugin earlier or support `html_inline`.
- With `@peaceroad/markdown-it-cjk-breaks-mod` in either plugin order, `starCommentLine` and `percentCommentLine` follow the original editor lines even when the rendered text joins them. For example, deleting the first line of `★備考\n本文です。` leaves `<p>本文です。</p>`. Decoration wraps only `★備考` and preserves CJK spacing.
- Line comments also support the optional early CJK pass with `coreRulesBeforePostprocess: ['cjk_breaks']`. The plugin protects original breaks while markdown-it turns URLs into links and joins adjacent text.
- With `@peaceroad/markdown-it-footnote-here` 0.9.0 or later, line mode keeps note labels and backlinks outside comment spans and preserves them on deletion. It uses any existing `footnote_space` renderer.
- With CJK breaks 0.2.2, a decorated inline pair counts as one visible element for punctuation spacing. With `either: true` and `spaceAfterPunctuation: 'half'`, `注意！\n★注★` gets a space before the span. In `注意！★注★\n次`, the span separates the punctuation from the break, so no space is added. The same applies to `%%` pairs.
- CJK spacing applies to the surviving lines. For example, `前文！\n★備考\n本文` becomes `前文！ 本文` with `either: true` and `spaceAfterPunctuation: 'half'`. Line decoration and late deletions track soft breaks that become empty text or whitespace. If a plugin merges lines or replaces a break with unrecognized text, these operations can be skipped.
- A character reference such as `&#10;` can produce a newline in the output. It does not start a new comment line in the Markdown source. For example, `前文&#10;★公開` keeps `★公開` in line mode.
- Line mode ignores formatting newlines in `math_inline` output. With `@peaceroad/markdown-it-math-tex-to-mathml` 0.3.4, literal line deletion works with single-line and multiline formulas in formatted MathML, compact MathML and SVG. A formula that hides a source newline can still prevent decoration or deletion of a line marked by another plugin.
- Install this plugin once per `markdown-it` instance. Use a fresh instance for a different option set.

## Install

```bash
npm i @peaceroad/markdown-it-renderer-inline-text
```

This package is ESM (`"type": "module"`).
