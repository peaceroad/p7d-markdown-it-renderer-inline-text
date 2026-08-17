# Agents Notes for p7d-markdown-it-renderer-inlines

## Purpose / Positioning
- `index.js` combines inline preparse for literal-priority syntax with core-rule transforms that keep token metadata stable even when other plugins (e.g. `text_join`, `cjk_breaks`) are present.
- It prioritizes compatibility and robustness with other markdown-it plugins and HTML blocks while keeping performance competitive.
- Development and the default test suite target `markdown-it` 15.x, while the plugin runtime remains compatible with markdown-it 14.3.0. Do not add a v15-only peer dependency unless v14 support is intentionally dropped.

## Plugin wiring
- `rendererInlineText` normalizes options at install time and binds them into installed rule closures.
- `starCommentLine` overrides `starCommentParagraph`; `percentCommentLine` overrides `percentCommentParagraph`.
- Hooks are patched once per instance:
  - `md.inline.ruler.before('escape', 'star_percent_escape_meta', applyEscapeMetaInlineRule)` captures backslash parity for ★/%% before markdown-it's escape rule runs (emits sentinels that normalize into token meta).
  - `md.inline.ruler.before('text', 'star_percent_comment_preparse', createInlinePreparseRule(runtime, preparseProfile))` runs one earliest-valid-candidate inline preparse for ★/%% pairs and parenthesized figure references. The legacy rule name remains as a compatibility anchor.
  - `safeCoreRule(..., 'inline_ruler_convert', ...)` installs the core rule for ruby/comment conversion and manual figure-reference retagging; automatic-figure-only configuration does not install a core rule.
  - `patchCoreRulerOrderGuard` wraps core-ruler mutators (`push/after/before/at`) and keeps `inline_ruler_convert` and `paragraph_wrapper_adjust` at the tail, so `text_join` / `cjk_breaks` and later-added core rules don't invalidate metadata.
  - `safeCoreRule(... 'star_comment_line_marker' ...)` runs when `starCommentLine` is enabled.
  - `safeCoreRule(... 'star_comment_paragraph_delete' ...)` runs when `starCommentParagraph` + `starCommentDelete` are enabled.
  - `safeCoreRule(... 'percent_comment_paragraph_delete' ...)` runs when `percentCommentParagraph` + `percentCommentDelete` are enabled.
  - `safeCoreRule(... 'percent_comment_line_marker' ...)` runs when `percentCommentLine` is enabled.
  - `safeCoreRule(..., 'paragraph_wrapper_adjust', ...)` hides paragraph wrappers and applies paragraph classes at token level (no renderer rule override).

## Runtime compilation
- `createRuntimePlan` precomputes feature flags, inline-mode flags (`starInlineEnabled` / `percentInlineEnabled`), separate `figureReferenceAutoEnabled` / `figureReferenceManualEnabled` flags, the manual marker-tag policy, and the analyzer-facing `inlineProfileMask` for the current option set. `figureReference` is a shorthand default for both mode flags; explicit mode values override it independently.
- The effective inline-mode flags are authoritative downstream: line or paragraph mode replaces pair conversion for the same marker in both HTML modes. Do not gate pair conversion with the broader `starEnabled` / `percentEnabled` flags.
- Inline conversion is compiled lazily per `htmlEnabled` bit and cached in the installed core-rule closure. The runtime profile is fixed per `markdown-it` instance, so repeating it in the closure-local cache key would be redundant.
- `percentClass` / delete-mode decisions are fixed at install time and propagated into preparse/compiled runners so hot paths avoid repeated option-object reads.
- Analyzer subpath (`./analyzer`) reuses the same option/runtime semantics without running markdown-it.
- Shared option/runtime/line-parity helpers live in `src/shared-runtime.js` and are consumed by both `index.js` and `src/analyzer.js` to reduce drift.
- `parseFigureReferenceLabelAt` owns the shared label grammar; `parseFigureReferenceAt` adds matching ASCII/fullwidth parenthesis checks for auto mode. `Figure` accepts an ASCII-dot or whitespace joint; `Fig` additionally accepts abbreviation-dot plus optional whitespace (`Fig. 1`). Identifiers use ASCII/fullwidth uppercase-letter or digit components joined only by ASCII dot or hyphen. Japanese lists use `、` with optional repeated `図` (`図3、4`, `図3、図4`). English lists either repeat one singular label form (`Figure 3, Figure 4`) or use plural `Figures` / `Figs` with a final `and` (`Figs. 3, 4, and 5`); an Oxford comma requires at least one preceding intermediate item. Malformed/mixed labels and fullwidth separators remain unsupported.
- Analyzer exposes windowed/diff-friendly helpers (`analyzeLineWindow`, `expandToParagraphBoundaries`, `shouldFullAnalyze`) for editor integrations.

## Rendering flow
- Core rule `convertInlineTokens` dispatches to a precompiled inline runner and mutates tokens in place.
- Escape sentinels are normalized once per text token; forced-active/escaped indexes live in token.meta. The early escape rule collapses each backslash pair once, so late converters must not collapse any token carrying either forced-active or forced-escaped metadata again. Backslash runs are cached (`__backslashLookup`) to keep escape checks O(n). Sentinels use noncharacter Unicode points (`U+FDD0..U+FDD5`) to reduce collision risk with normal text/control chars.
- Backslash lookup uses direct parity scans for short inputs, `Uint16Array` for longer inputs, and auto-switches to `Uint32Array` for very long inputs to avoid run-length overflow.
- Figure-reference preparse preserves the parentheses as text and emits `figure_reference_open` / `figure_reference_close` tokens around only the recognized inner text. Tags are allowlisted (`span` / `b` / `i`), and the default renderer escapes the class attribute.
- Manual figure-reference mode runs at the guarded core tail after markdown-it and caption plugins. It retags only exact `**reference**` / `*reference*` token triplets as balanced `figure_reference_open` / `figure_reference_close` pairs. Both use `figureReferenceTag` by default; `figureReferenceManualTagFromMarker: true` maps `**` to `b` and `*` to `i`. The two effective manual tags are precomputed in the compiled runner. Ordinary, underscored, nested/triple, or whitespace-padded emphasis remains untouched. Manual mode deliberately depends on markdown-it's `emphasis` inline rule and is a no-op when that rule is disabled (for example the stock `zero` preset).
- `html:true`:
  - Conversion runs only on markdown-it inline `text` tokens.
  - Raw `html_block` / `html_inline` token contents are not reparsed or rewritten by this plugin.
  - Inline preparse incrementally tracks source `html_inline` tokens, and core conversion uses `ensureInlineHtmlContext`; both skip content inside raw-text HTML regions, including tag-like tokens nested inside `script` / `style` / `textarea` / `title` text.
- `html:false`:
  - inline ★/%% preparse emits wrapper `html_inline` tokens early when inline mode is active (same as `html:true`, but with HTML escaping inside wrapped segments).
  - preparse rule advances `state.pos` in `silent` mode when it accepts a marker pair, matching markdown-it `skipToken` contract (prevents crashes in link-label scans like `a[★b★c`).
  - text conversion keeps raw `<` / `>` masked and restored as entities so wrapper injection does not re-enable raw HTML.
  - in ruby mode, masked `<ruby>` wrappers are restored so `<ruby>漢字《かんじ》</ruby>` remains ruby HTML output (wrapper pair required; tag match is case-insensitive).
- Text token conversion order:
  - ruby (`convertRubyKnown`)
  - star/percent pair conversion on remaining `text` tokens in `html:true` (`convertStarCommentInlineSegment` / `convertPercentCommentInlineSegment`)
  - line/paragraph wrapper insertion
  - HTML escaping (`escapeInlineHtml`) when needed (`&`, `<`, `>`, `"`)
- In inline mode, comment ranges and figure references are fixed by a shared earliest-valid-candidate preparse before markdown inline formatting, so feature order cannot cause one scanner to consume another feature's earlier marker. An unmatched ★/%% opener is skipped while searching for a later valid figure reference.
- Line and paragraph modes:
  - either mode replaces ordinary inline pair conversion for the same marker; marker pairs outside the selected line/paragraph target remain literal.
  - `markCommentLinesGlobal` scans each inline token array once and annotates enabled ★/%% line spans without losing logical break boundaries when either mode deletes a line.
  - line delete mode suppresses line content and adjacent breaks.
  - paragraph delete mode hides remaining inline tokens and sets `__starCommentParagraphDelete` / `__percentCommentParagraphDelete`.
  - optional paragraph class mode can add class directly on `<p>` (`starCommentParagraphClass` / `percentCommentParagraphClass`) and skip inner span wrapping.
  - `paragraph_wrapper_adjust` is installed only when needed and keeps a source-marker fast skip to avoid scanning unrelated documents.

## Star-comment line metadata (core rule)
- `ensureStarCommentLineCore` / `ensurePercentCommentLineCore` share a per-render line cache on core state (`state.__commentLineCache`) with source lines, marker flags, and trimmed-line snapshots.
- `isIgnoredCommentLineToken` marks fenced/code/math blocks so their editor lines are skipped.
- Inline token arrays store `__starCommentLineIgnoredLines` and `__starCommentLineBaseLine` for later line mapping.
- For each inline block, the first non-empty line decides whether `STAR_COMMENT_LINE_META_KEY` is set; in line mode it requires all non-empty lines in the block to be ★ lines.

## Known concerns
- Because conversion is token-based (markdown-it output), behavior across HTML boundaries depends on markdown-it block/inline parsing (e.g. blank-line-separated content inside `<div>` can become inline tokens and thus be converted).
- `@peaceroad/markdown-it-figure-with-p-caption` runs before replacements, while manual figure retagging stays at the guarded core tail. Plain caption labels are therefore claimed first in either plugin installation order, and generated caption-label tokens are not mistaken for source asterisk markers. A source label such as `**図1**` is not recognized as a caption by that dependency even without this plugin; captions should use a plain label plus the dependency's `bLabel` option.
- `patchCoreRulerOrderGuard` wraps core-ruler mutators; plugins that mutate `core.ruler.__rules__` directly (without mutators) bypass order-guard reordering.
- Plugin installation is first-use-wins per `markdown-it` instance, including a successful first call with every feature disabled; use a fresh instance to change option sets. The installed sentinel is committed after rule registration succeeds so an early setup failure can be retried.
- Analyzer cache keys are currently line-text based (`lineCache` keyed by the full line string). This is safe for the current line-local cached payloads, but future line-index/context-dependent metadata would require a wider cache key.
- Regex compatibility fallback is built in:
  - ruby conversion first tries Unicode property escapes (`\p{sc=Han}`) and falls back to BMP Han ranges when unavailable; both patterns support bare shorthand and paired `<ruby>...</ruby>` shorthand with case-insensitive tag matching.
  - HTML escaping avoids regex lookbehind so older JS engines can still load the module.

## Performance notes
- Main perf check: `npm run perf` (`test/material/perf.js`).
- Deep inline-token spot check: `node test/material/perf-inline-tokens.js` (env: `ITER`, `REPEAT`, `REPEAT_HEAVY`).
- Analyzer hot paths:
  - `scanInlineRanges` scans figure-reference and ruby matches once per line and filters out ranges that overlap already-detected star/percent marker ranges.
  - `analyzeLines` / `analyzeLineWindow` allocate and precompute blank-line and paragraph-type arrays only when a paragraph mode is active.
  - `analyzeLineWindow` backtracks only the first partial block to its real paragraph start, keeping paragraph types correct when boundary expansion is disabled or context starts mid-paragraph.
  - `analyzeLines` / `analyzeLineWindow` short-circuit to noop line descriptors when the runtime has no enabled features.
  - Analyzer entry points reuse a module-level default runtime (`createRuntimePlan({})`) when callers omit runtime, avoiding repeated fallback runtime allocations.
  - Analyzer line caches are reused across incremental calls when the `inlineProfileMask` matches; returned `state.lineCache` is intended to be fed back into later analyzer calls.
  - Cache refresh paths prefer single-probe `Map` operations (`get` / `delete`) over paired `has + get/delete` checks.
  - `lineStartsWithStar` / `lineStartsWithPercent` check the first non-whitespace marker directly; escape parity is handled separately by `isEscaped*` helpers where needed.
  - In renderer hot paths, raw inline-HTML context scanning is skipped unless the inline token array actually contains `html_inline` tokens.
  - Inline preparse creates raw-HTML context state only for `html:true` sources containing `<`; token processing is incremental across parser calls.
  - Renderer and analyzer share a label-aware figure-candidate fast skip, so unrelated parenthesized text does not enter the figure parser.
  - Core-state line caches split `state.src` on `\n`; markdown-it core normalize has already canonicalized line endings before these core rules run.
  - Ignored fenced/code/math lines are stored as merged source-map intervals rather than one `Set` entry per line, and line caches are built lazily only after an inline marker candidate is found.

## Tests
- Full suite: `npm test`
- Fixture parser in `test/test.js` is strict (label-based expected HTML matching per option profile).
- Option/edge assertions are separated in `test/option-assertions.js` (called from `test/test.js`).
- Analyzer API assertions are in `test/analyzer-assertions.js` (called from `test/test.js`).
- Inline preparse regression coverage includes bracket/link `skipToken` paths (e.g. `a[★b★c`, `[x★y★](...)`, `a[（図1）x`).
- Comment-option regressions cover inline-versus-line/paragraph exclusivity in both HTML modes, odd backslash runs at opener and closer markers, hidden paragraph token structure, disabled-first installation, and retry after an early registration failure.
- Figure-reference coverage includes the logged `example-figure-reference.txt` golden fixture, auto/manual/both modes, the `figureReference` both-mode shorthand and per-mode overrides, shared configured tags, opt-in marker-derived manual tags, ASCII/fullwidth identifiers, ASCII separators, Japanese shorthand/repeated-label lists, English repeated-label and plural lists, malformed/mixed list rejection, spaced/dotted `Figure` / `Fig` forms, mixed ordering with ★/%%, code/link/HTML boundaries, tag/class validation, automatic-figure-only rule installation, and both installation orders with `@peaceroad/markdown-it-figure-with-p-caption`.
