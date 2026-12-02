import { after, buildMotion, type Transition } from './motion'
import { fixedStall } from './stability'
import type { Play, PlayMode, QuestionMode } from './types'

export type OccurrenceQuery = { gram: string; sort: 'fast' | 'slow' | 'stall' | 'date'; miss: 'all' | 'yes' | 'no';
  roll: 'all' | 'yes' | 'no' | 'unknown'; prev: string; next: string; offset: number }
export type MotionBar = { start: number; end: number | null; key: string; code: string; miss: boolean;
  issue: 'missing' | 'focus' | 'clock' | null; seq: number }
export type Occurrence = { sessionId: string; date: number; mode: PlayMode; discipline?: QuestionMode; text: string; path: string;
  position: number; order: number; prev: string; next: string; start: number; end: number; seq: number; duration: number | null;
  interval: number | null; stall: number | null; missed: number; rolled: boolean | null;
  steps: { pair: string; iki: number | null; hold: number | null; flight: number | null; overlap: number | null;
    roll: boolean | null; miss: number }[];
  bars: MotionBar[] }
export const occurrencePageSize = 30

const timeOrder = (a: Occurrence, b: Occurrence) => b.date - a.date || b.start - a.start || b.seq - a.seq
const asc = (a: number | null, b: number | null) => (a ?? Infinity) - (b ?? Infinity)
const desc = (a: number | null, b: number | null) => (b ?? -Infinity) - (a ?? -Infinity)

export function createOccurrences(query: OccurrenceQuery, discipline: QuestionMode | 'all') {
  const rows: Occurrence[] = []
  const classify = (rolls: Transition[]) => rolls.some(t => t.roll === true) ? true :
    rolls.length && rolls.every(t => t.roll === false) ? false : null
  return {
    add(play: Play) {
      const { gram, prev: preceding, next: following } = query
      if (!gram.length || gram.length > 4) return
      const words = new Map(play.words.filter(w => discipline === 'all' || w.questionMode === discipline).map(w => [w.id, w]))
      if (words.size === 0 || !play.results.some(row => words.has(row.wordId) && row.path.includes(gram))) return
      const motion = buildMotion(play)
      const byOrder = new Map<number, typeof motion.presses>()
      for (const press of motion.presses) if (press.down.order !== null) {
        const list = byOrder.get(press.down.order) ?? []
        list.push(press)
        byOrder.set(press.down.order, list)
      }
      for (const result of play.results) {
        const word = words.get(result.wordId)
        if (!word || !result.path.includes(gram)) continue
        const keys = motion.correctByOrder.get(result.order) ?? []
        const transitions = motion.motionByOrder.get(result.order) ?? []
        const presses = byOrder.get(result.order) ?? []
        const downSeq = presses.map(p => p.down.seq)
        const path = keys.map(k => k.down.input).join('')
        for (let at = path.indexOf(gram); at >= 0; at = path.indexOf(gram, at + 1)) {
          const last = at + gram.length - 1
          const prev = path[at - 1] ?? '', next = path[last + 1] ?? ''
          if (preceding && (preceding === '^' ? prev !== '' : prev !== preceding) ||
              following && (following === '$' ? next !== '' : next !== following)) continue
          const from = keys[at].down, to = keys[last].down
          const links = gram.length === 1 ? (at > 0 ? [transitions[at - 1]] : []) : transitions.slice(at, last)
          const left = gram.length === 1 ? keys[at - 1]?.down : from
          const firstSeq = left ? left.seq : -1
          const relevant = presses.slice(after(downSeq, firstSeq - 1), after(downSeq, to.seq))
          const missed = relevant.filter(p => p.down.judgment === 'miss').length
          const rolled = classify(links)
          if (query.miss === 'yes' && !missed || query.miss === 'no' && missed ||
              query.roll === 'yes' && rolled !== true || query.roll === 'no' && rolled !== false ||
              query.roll === 'unknown' && rolled !== null) continue
          const valid = links.length > 0 && links.every(t => t.iki !== null)
          const duration = valid ? links.reduce((sum, t) => sum + t.iki!, 0) : null
          // Raw times are kept absolute within the recorded page so release events past the target can be drawn.
          const bars = relevant.filter(p => p.down.judgment === 'correct' || p.down.judgment === 'miss').map(p => ({
            start: p.down.time - from.time, end: p.up === null || p.hold === null ? null : p.up.time - from.time,
            key: p.down.key, code: p.down.code, miss: p.down.judgment === 'miss', issue: p.issue, seq: p.down.seq }))
          rows.push({ sessionId: play.session.id, date: play.session.date, mode: play.session.mode, discipline: word.questionMode,
            text: word.text, path, position: at, order: result.order, prev, next, start: from.time, end: to.time,
            seq: from.seq, duration, interval: duration === null ? null : duration / links.length,
            stall: valid ? links.reduce((sum, t) => sum + Math.max(0, t.iki! - fixedStall), 0) : null,
            missed, rolled, bars, steps: links.map(t => ({ pair: t.a.down.input! + t.b.down.input!,
              iki: t.iki, hold: t.a.hold, flight: t.flight, overlap: t.overlap, roll: t.roll, miss: t.misses })) })
        }
      }
    },
    finish() {
      const compare = (a: Occurrence, b: Occurrence) => (query.sort === 'fast' ? asc(a.duration, b.duration) :
        query.sort === 'slow' ? desc(a.duration, b.duration) : query.sort === 'stall' ? desc(a.stall, b.stall) : 0) || timeOrder(a, b)
      const clean = rows.filter(r => r.duration !== null && !r.missed).sort((a, b) => asc(a.duration, b.duration))
      const candidates: { label: string; row: Occurrence }[] = []
      if (clean.length >= 5) {
        for (const [label, p] of [['高速例（P10付近）', .1], ['典型例（中央値付近）', .5], ['低速例（P90付近）', .9]] as const)
          candidates.push({ label, row: clean[Math.round((clean.length - 1) * p)] })
      }
      const missed = rows.filter(r => r.duration !== null && r.missed).sort((a, b) => asc(a.duration, b.duration))
      if (missed.length) candidates.push({ label: 'ミスあり例（中央値付近）', row: missed[Math.floor(missed.length / 2)] })
      return { count: rows.length, rows: rows.sort(compare).slice(query.offset, query.offset + occurrencePageSize), candidates }
    }
  }
}
export type Occurrences = ReturnType<ReturnType<typeof createOccurrences>['finish']>
export type WordScene = { sessionId: string; date: number; mode: PlayMode; order: number; time: number; path: string }
