import { percentileSorted, ratio } from './metrics'
import type { KeyEvent, Play, QuestionMode } from './types'

export function distribution(values: number[]) {
  const ordered = [...values].sort((a, b) => a - b)
  const count = ordered.length
  const avg = ratio(ordered.reduce((sum, x) => sum + x, 0), count)
  const sd = avg === null ? null : Math.sqrt(ordered.reduce((sum, x) => sum + (x - avg) ** 2, 0) / count)
  const at = (p: number, min = 1) => count >= min ? percentileSorted(ordered, p) : null
  const p25 = at(.25, 4), median = at(.5), p75 = at(.75, 4), p90 = at(.9, 10)
  return { count, avg, sd, cv: avg && sd !== null ? sd / avg : null, min: ordered[0] ?? null, max: ordered.at(-1) ?? null,
    p10: at(.1, 10), p25, median, p75, p90, p95: at(.95, 20), p99: at(.99, 100),
    iqr: p25 === null || p75 === null ? null : p75 - p25, tailRatio: median && p90 !== null ? p90 / median : null }
}

export function stallStats(values: number[], threshold: number | null) {
  if (threshold === null || threshold <= 0) return { count: 0, rate: null, excess: null }
  let count = 0, excess = 0
  for (const ms of values) if (ms > threshold) { count++; excess += ms - threshold }
  return { count, rate: ratio(count, values.length), excess: values.length ? excess : null }
}

export function measuredWords(play: Play, discipline: QuestionMode | 'all' = 'all') {
  const words = new Map(play.words.map(w => [w.id, w]))
  const accepted = new Map<number, { event: KeyEvent; missed: number }[]>()
  const misses = new Map<number, number>()
  for (const e of play.events) {
    if (e.order === null) continue
    if (e.judgment === 'miss') misses.set(e.order, (misses.get(e.order) ?? 0) + 1)
    else if (e.judgment === 'correct' && e.input !== null) {
      const row = { event: e, missed: misses.get(e.order) ?? 0 }
      const list = accepted.get(e.order)
      if (list) list.push(row)
      else accepted.set(e.order, [row])
    }
  }
  return play.results.flatMap(result => {
    const word = words.get(result.wordId)
    return word && (discipline === 'all' || word.questionMode === discipline) ?
      [{ result, word, keys: accepted.get(result.order) ?? [] }] : []
  })
}

export const fixedStall = 500
const relativeRatio = 2.5
type Interval = { ms: number; missed: boolean; word: string; pair: string; order: number; pos: number }
export function createStability(discipline: QuestionMode | 'all' = 'all') {
  const intervals: Interval[] = []
  const starts: number[] = []
  const words = new Map<string, { text: string; intervals: number[]; nrkpm: number[] }>()
  let abnormal = 0, focus = 0
  return {
    add(play: Play) {
      const selected = measuredWords(play, discipline)
      if (!selected.length) return
      focus += play.session.focus.length
      for (const { word, result, keys } of selected) {
        if (result.firstAttemptAt !== null) starts.push(Math.max(0, result.firstAttemptAt - result.displayAt))
        const bucket = words.get(word.id) ?? { text: word.text, intervals: [], nrkpm: [] }
        words.set(word.id, bucket)
        if (result.nrkpm !== null) bucket.nrkpm.push(result.nrkpm)
        for (let i = 1; i < keys.length; i++) {
          const a = keys[i - 1], b = keys[i]
          const ms = b.event.time - a.event.time
          if (ms < 0 || play.session.focus.some(mark => mark.time > a.event.time && mark.time <= b.event.time)) {
            abnormal++
            continue
          }
          bucket.intervals.push(ms)
          intervals.push({ ms, missed: b.missed !== a.missed, word: word.text,
            pair: a.event.input! + b.event.input!, order: result.order, pos: i })
        }
      }
    },
    finish() {
      const values = intervals.map(s => s.ms)
      const summary = distribution(values)
      const relative = summary.count >= 5 && summary.median ? relativeRatio * summary.median : null
      const breakdown = [['ミスなし', intervals.filter(s => !s.missed).map(s => s.ms)],
        ['ミス・修正あり', intervals.filter(s => s.missed).map(s => s.ms)]] as const
      const cap = Math.max(1, Math.ceil(Math.min(summary.max ?? 1, Math.max(100, (summary.p90 ?? summary.median ?? 100) * 1.5)) / 12) * 12)
      const bins = Array<number>(13).fill(0)
      for (const ms of values) bins[ms >= cap ? 12 : Math.min(11, Math.floor(ms / (cap / 12)))]++
      const stride = Math.max(1, Math.ceil(values.length / 240))
      const trend: number[] = []
      for (let i = 0; i < values.length; i += stride) {
        let largest = 0
        for (let j = i; j < Math.min(values.length, i + stride); j++) largest = Math.max(largest, values[j])
        trend.push(Math.min(largest, cap))
      }
      return { summary, relative, fixed: fixedStall, focus, abnormal, starts: distribution(starts), bins, cap, stride, trend,
        stalls: breakdown.map(([label, values]) => ({ label, n: values.length, fixed: stallStats(values, fixedStall), relative: stallStats(values, relative) })),
        words: [...words.values()].map(w => ({ text: w.text, ...distribution(w.intervals),
          speed: ratio(w.nrkpm.reduce((sum, n) => sum + n, 0), w.nrkpm.length) })).sort((a, b) => (b.sd ?? 0) - (a.sd ?? 0)).slice(0, 200),
        slow: intervals.sort((a, b) => b.ms - a.ms).slice(0, 25) }
    }
  }
}
export type StabilityReport = ReturnType<ReturnType<typeof createStability>['finish']>
