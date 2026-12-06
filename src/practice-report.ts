import { ratio, score, stats } from './metrics'
import { positions } from './practice'
import { timingDefaults, type KeyEvent, type Play } from './types'

type Sample = { order: number; at: number; word: string; context: string; ms: number | null; missed: boolean; typed: boolean }
type Samples = Map<string, Sample[]>
export const minimumPracticeSamples = 5
export const recentPracticePlays = 20

function samples(play: Play, wanted?: Set<string>, completedOnly = false): Samples {
  const output: Samples = new Map()
  const events = new Map<number, KeyEvent[]>()
  for (const event of play.events) {
    if (event.order === null || (event.judgment !== 'correct' && event.judgment !== 'miss')) continue
    const list = events.get(event.order)
    if (list) list.push(event)
    else events.set(event.order, [event])
  }
  const add = (target: string, sample: Sample) => {
    if (wanted && !wanted.has(target)) return
    const list = output.get(target)
    if (list) list.push(sample)
    else output.set(target, [sample])
  }
  for (const row of play.results) {
    if (completedOnly && !row.complete) continue
    const correct: { time: number; misses: number }[] = []
    let misses = 0
    let unaccepted: string | null = null
    for (const event of events.get(row.order) ?? []) {
      if (event.judgment === 'miss') {
        misses++
        unaccepted = event.preferred ?? unaccepted
      } else if (event.input !== null) {
        correct.push({ time: event.time, misses })
        misses = 0
        unaccepted = null
      }
    }
    const lastEnd = new Map<string, number>()
    const path = row.path
    const end = correct.length
    for (let at = 0; at < end; at++) {
      let missed = false
      for (let length = 1; length <= 4 && at + length <= end; length++) {
        const target = path.slice(at, at + length)
        const last = at + length - 1
        missed ||= correct[last].misses > 0
        if ((wanted && !wanted.has(target)) || !target || (lastEnd.get(target) ?? -1) >= at) continue
        lastEnd.set(target, last)
        const from = length === 1 ? at - 1 : at
        const ms = from < 0 ? null : Math.max(0, correct[last].time - correct[from].time) / Math.max(1, length - 1)
        add(target, { order: row.order, at, word: row.wordId, context: JSON.stringify([path[at - 1], path[last + 1]]),
          ms, missed, typed: true })
      }
    }
    if (unaccepted) add(unaccepted, { order: row.order, at: end, word: row.wordId,
      context: JSON.stringify([path[end - 1], null]), ms: null, missed: true, typed: false })
  }
  return output
}

function summarize(list: Sample[], threshold: number | null = null) {
  const distribution = stats(list.map(s => s.ms))
  const stalls = threshold !== null && threshold > 0 ? list.filter(s => s.ms !== null && s.ms >= threshold).length : null
  return { ...distribution, opportunities: list.length, frequency: list.filter(s => s.typed).length,
    misses: list.filter(s => s.missed).length, missRate: ratio(list.filter(s => s.missed).length, list.length),
    stallRate: stalls === null ? null : ratio(stalls, distribution.count) }
}

function merge(out: Samples, input: Samples) {
  for (const [target, list] of input) {
    const bucket = out.get(target)
    if (bucket) for (const item of list) bucket.push(item)
    else out.set(target, list)
  }
}

export function weaknessReport(plays: Play[], stallMultiplier = timingDefaults.stall) {
  const groups: Samples = new Map()
  for (const play of plays) if (play.session.mode === 'competition' || play.session.mode === 'custom')
    merge(groups, samples(play))
  // Each within-word interval appears once among incoming intervals of single keys.
  const baseline = stats([...groups].flatMap(([key, list]) => key.length === 1 ? list.map(s => s.ms) : []))
  const rows = [...groups].map(([target, list]) => {
    const summary = summarize(list, baseline.median === null ? null : stallMultiplier * baseline.median)
    return { target, ...summary, speed: summary.count < minimumPracticeSamples || summary.avg === null || baseline.avg === null ?
      0 : summary.count * Math.max(0, summary.avg - baseline.avg) }
  })
  return {
    baseline: baseline.avg, referenceCount: baseline.count,
    speed: rows.filter(r => r.speed > 0).sort((a, b) => b.speed - a.speed).slice(0, 12),
    accuracy: rows.filter(r => r.opportunities >= minimumPracticeSamples && r.misses > 0)
      .sort((a, b) => b.misses - a.misses || (b.missRate ?? 0) - (a.missRate ?? 0)).slice(0, 12)
  }
}
export type WeaknessReport = ReturnType<typeof weaknessReport>

function compare(left: Sample[], right: Sample[], sameWord: boolean) {
  const key = (s: Sample) => sameWord ? JSON.stringify([s.word, s.at, s.context]) : s.context
  const group = (list: Sample[]) => {
    const map: Samples = new Map()
    for (const sample of list) {
      const id = key(sample)
      const bucket = map.get(id)
      if (bucket) bucket.push(sample)
      else map.set(id, [sample])
    }
    return map
  }
  const pair = (a: Samples, b: Samples) => {
    const first: Sample[] = [], second: Sample[] = []
    for (const [id, values] of a) {
      const others = b.get(id) ?? []
      const count = Math.min(values.length, others.length)
      first.push(...values.slice(values.length - count))
      second.push(...others.slice(0, count))
    }
    return { before: summarize(first), after: summarize(second), pairs: first.length }
  }
  const all = pair(group(left), group(right))
  const timing = pair(group(left.filter(s => s.ms !== null)), group(right.filter(s => s.ms !== null)))
  return { observedBefore: left.length, observedAfter: right.length, pairs: all.pairs, timingPairs: timing.pairs,
    beforeMs: timing.pairs >= minimumPracticeSamples ? timing.before.median : null,
    afterMs: timing.pairs >= minimumPracticeSamples ? timing.after.median : null,
    beforeMiss: all.pairs >= minimumPracticeSamples ? all.before.missRate : null,
    afterMiss: all.pairs >= minimumPracticeSamples ? all.after.missRate : null }
}

export function practiceReport(play: Play, before: Play[], after: Play[]) {
  const targets = new Set(play.session.practice?.targets ?? [])
  const current = samples(play, targets)
  const get = (plays: Play[]) => {
    const result: Samples = new Map()
    for (const normal of plays) if ((normal.session.mode === 'competition' || normal.session.mode === 'custom') && normal.session.status === 'complete')
      merge(result, samples(normal, targets, true))
    return result
  }
  const earlier = get(before)
  const later = get(after)
  const halfway = Math.ceil(play.results.length / 2)
  const rows = [...targets].map(target => {
    const own = current.get(target) ?? []
    const prior = earlier.get(target) ?? []
    return { target, offered: play.results.reduce((n, r) => n + positions(r.offeredPath ?? '', target).length, 0),
      offeredWords: play.results.filter(r => r.offeredPath?.includes(target)).length,
      typed: play.results.reduce((n, r) => n + positions(r.path, target).length, 0),
      summary: summarize(own),
      within: compare(own.filter(s => s.order < halfway), own.filter(s => s.order >= halfway), false),
      previous: compare(prior, own, false), transfer: compare(prior, later.get(target) ?? [], true) }
  })
  let n = 0, k = 0, m = 0
  const start = play.session.start
  const trend = play.results.filter(row => row.complete).map(row => {
    n += row.n
    k += row.k
    m += row.m
    const elapsed = start === null || row.lastCorrectAt === null ? null : Math.max(0, row.lastCorrectAt - start)
    const word = score(row.n, row.k, row.m, row.lastCorrectAt === null ? null : row.lastCorrectAt - row.displayAt)
    return { order: row.order, ...score(n, k, m, elapsed), wordWpm: word.wpm, wordAccuracy: word.accuracy }
  })
  return { rows, trend, completed: trend.length, before: before.length, after: after.length,
    elapsed: start === null ? null : Math.max(0, play.session.end - start) }
}
export type PracticeReport = ReturnType<typeof practiceReport>
