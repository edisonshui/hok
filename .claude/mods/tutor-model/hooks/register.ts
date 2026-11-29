// Per-turn model choice for the tutor (28 Nov 2026, Edison's plan after the Pi test). Hok loads this with --plugin-dir.
// - Opus for a turn that grades the learner's code (a pasted screenshot, a Code runner send, or a fenced code block),
//   and after two misses in a row, until the next right answer.
// - Haiku for /learn-end and /learn-close, which only finalize and write records.
// - Otherwise the session's own model (Settings > Tutor > Model), so a learner who picked Opus is never downgraded.
// A miss is read from how the tutor's reply opens: tutor.md has it say first whether the answer was right.
import type { Register } from 'claude-code'

const MISS = /^\s*(not quite|not right|that's not|that is not|no[,.]|close[,.]|almost|partly|not yet)/i
const RIGHT = /^\s*(correct|right[,.]|yes[,.]|that's (correct|right)|exactly|good|nice|your [^.]{0,60} is (correct|right))/i
const BOOKKEEPING = new Set(['learn-end', 'learn-close'])

export const register: Register = on => {
  let misses = 0
  let pick: { model: string; why: string } | undefined

  on('prompt.submit', async ($, e, next) => {
    if (!e.isMeta) {
      const text = e.text || ''
      const name = e.command?.name
      const image = (e.attachments || []).some(a => a.type === 'image') || /\[Image #\d+\]/.test(text)
      const code = image || /Code runner/i.test(text) || /```/.test(text)
      if (name && BOOKKEEPING.has(name)) pick = { model: 'haiku', why: 'writing records' }
      else if (code) pick = { model: 'opus', why: 'grading your code' }
      else if (misses >= 2) pick = { model: 'opus', why: 'two misses in a row' }
      else pick = undefined
      $.ui.status(pick ? `Tutor on ${pick.model === 'opus' ? 'Opus' : 'Haiku'}: ${pick.why}` : undefined)
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (pick && !e.agentId) return yield* next({ ...e, model: pick.model })
    return yield* next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId && e.reason === 'answer') {
      if (MISS.test(e.answer)) misses += 1
      else if (RIGHT.test(e.answer)) misses = 0
    }
    return next(e)
  })
}
