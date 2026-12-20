import assert from 'node:assert/strict'
import mdit from 'markdown-it'
import cjkBreaks from '@peaceroad/markdown-it-cjk-breaks-mod'
import strongJa from '@peaceroad/markdown-it-strong-ja'
import rendererInlineText from '../../index.js'
import { benchmark, formatBenchmark } from './perf-utils.js'

const iterations = Number(process.env.ITER || 50)
const repeat = Number(process.env.REPEAT || 90)
const expected = '<p>前文！本文次</p>\n'.repeat(repeat)
const email = 'a@example.com'

// Bare addresses are split by core linkify. An entity on the other
// comment line exercises text_join independently of link detection.
const measure = (label, {
  linkify = true, contact = email, entity = '&amp;', diagnostics = 'strict', earlyCjk = false,
} = {}) => {
  const md = mdit({ html: true, linkify })
    .use(cjkBreaks, { either: true, normalizeSoftBreaks: true, spaceAfterPunctuation: 'half' })
    .use(rendererInlineText, {
      starComment: true, starCommentLine: true, starCommentDelete: true,
      percentComment: true, percentCommentLine: true, percentCommentDelete: true,
      commentDeleteDiagnostics: diagnostics,
    })
  if (earlyCjk) md.use(strongJa, { coreRulesBeforePostprocess: ['cjk_breaks'] })
  const source = '前文！\n★注記 ' + contact + '\n本文\n%%追記' + entity + '\n次'
  const payload = Array(repeat).fill(source).join('\n\n')
  assert.equal(md.render(payload), expected)
  console.log(formatBenchmark(label, benchmark(md, payload, iterations)))
}

measure('linkify off, email + entity', { linkify: false })
measure('linkify on, plain', { contact: '連絡先', entity: '' })
measure('entity only', { contact: '連絡先' })
measure('email only', { entity: '' })
measure('email + entity')
measure('email + entity, diagnostics off', { diagnostics: false })
measure('email + entity, early CJK', { earlyCjk: true })
