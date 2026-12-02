import { adjustedTime, percentileSorted, ratio, score, stats, type Adjusted } from './metrics'
import { crossesFocus, observedHold } from './motion'
import { timingBands, timingDefaults, type KeyEvent, type Play, type PlayMode, type QuestionMode, type TimingBand, type TimingScale, type WordResult } from './types'

export type CompareMode = 'session' | 'past' | 'bigram'
export type ReplayKey = {
  position: number
  key: string | null
  previous: string | null
  interval: number | null
  hold: number | null
  rollover: boolean | null
  misses: KeyEvent[]
}
export type ReplayWord = ReturnType<typeof replay>['words'][number]

export function validTiming(raw: unknown): raw is TimingScale {
  if (!raw || typeof raw !== 'object') return false
  const { fast, slow, slower, stall, colors } = raw as TimingScale
  return Number.isFinite(fast) && Number.isFinite(slow) && Number.isFinite(slower) && Number.isFinite(stall) &&
    fast > 0 && fast <= 1 && slow > 1 && slower > slow && stall > slower &&
    Boolean(colors) && timingBands.every(b => typeof colors[b] === 'string' && /^#[\da-f]{6}$/i.test(colors[b]))
}

export function timingBand(interval: number | null, baseline: number | null, scale: TimingScale): TimingBand | 'unknown' {
  if (interval === null || baseline === null || baseline <= 0) return 'unknown'
  const x = interval / baseline
  if (x >= scale.stall) return 'stall'
  if (x >= scale.slower) return 'slower'
  if (x >= scale.slow) return 'slow'
  return x <= scale.fast ? 'fast' : 'normal'
}

function wordElapsed(row: WordResult) {
  return row.complete && row.lastCorrectAt !== null ? row.lastCorrectAt - row.displayAt : null
}

function groupKeys(play: Play) {
  const byWord = new Map<number, KeyEvent[]>()
  const releases = new Map<string, KeyEvent>()
  for (const event of play.events) {
    if (event.type === 'keyup' && event.downId !== null) releases.set(event.downId, event)
    if (event.order === null || (event.judgment !== 'correct' && event.judgment !== 'miss')) continue
    if (!byWord.has(event.order)) byWord.set(event.order, [])
    byWord.get(event.order)!.push(event)
  }
  return { byWord, releases }
}

export function replay(play: Play, scale = timingDefaults) {
  const { byWord, releases } = groupKeys(play)
  const focus = play.session.focus.map(mark => mark.time).sort((a, b) => a - b)
  const timingEnd = play.session.start !== null && play.session.elapsed !== null ? play.session.start + play.session.elapsed : null
  const durations: number[] = []
  const firsts: number[] = []
  let n = 0, k = 0, m = 0
  const adjusted: Adjusted = { steps: 0, ms: 0, misses: 0 }
  const normal = play.session.mode !== 'practice'
  const words = play.results.map((row, index) => {
    const word = play.words[index]
    const elapsed = wordElapsed(row)
    const cumulativeMs = row.complete && row.lastCorrectAt !== null && play.session.start !== null ?
      row.lastCorrectAt - play.session.start : null
    const first = row.firstAt === null ? null : row.firstAt - row.displayAt
    const firstCorrect = row.firstCorrectAt === null ? null : row.firstCorrectAt - row.displayAt
    if (first !== null && timingEnd !== null && row.firstAt! <= timingEnd) firsts.push(first)
    if (row.complete) {
      n += row.n
      k += row.k
      m += row.m
    }
    const effective = adjustedTime(row)
    const individual = normal && effective !== null ? { steps: row.n - 1, ms: effective, misses: row.m } : undefined
    if (individual) {
      adjusted.steps += individual.steps
      adjusted.ms += individual.ms
      adjusted.misses += individual.misses
    }
    const perWord = score(row.complete ? row.n : 0, row.k, row.m, elapsed, individual)
    const cumulative = row.complete ? score(n, k, m, cumulativeMs, normal ? adjusted : undefined) : null
    let previous: KeyEvent | null = null
    let misses: KeyEvent[] = []
    const keys: ReplayKey[] = []
    for (const event of byWord.get(row.order) ?? []) {
      if (event.judgment === 'miss') { misses.push(event); continue }
      if (event.input === null) continue
      const release = releases.get(event.id)
      const previousRelease = previous ? releases.get(previous.id) : undefined
      const interval = previous === null || event.time < previous.time || crossesFocus(focus, previous.time, event.time) ? null : event.time - previous.time
      if (interval !== null) durations.push(interval)
      keys.push({
        position: event.position ?? keys.length, key: event.input, previous: previous?.input ?? null,
        interval, hold: observedHold(event.time, release?.time, focus),
        rollover: previous && previousRelease && interval !== null && observedHold(previous.time, previousRelease.time, focus) !== null ?
          event.time < previousRelease.time : null, misses
      })
      previous = event
      misses = []
    }
    if (misses.length) {
      keys.push({ position: misses[0].position ?? keys.length, key: null, previous: previous?.input ?? null,
        interval: null, hold: null, rollover: null, misses })
    }
    return { word, row, keys, elapsed, effective, first, firstCorrect, perWord, cumulative, cumulativeMs, cumulativeMiss: row.complete ? m : null,
      progress: row.complete ? play.session.goal.unit === 'questions' ? ratio(row.order + 1, play.session.goal.value) :
        ratio(n, play.session.status === 'complete' ? play.session.n : play.session.goal.value) : null }
  })
  const summary = stats(durations)
  const p95 = percentileSorted(durations.sort((a, b) => a - b), .95)
  const firstTotal = firsts.length ? firsts.reduce((sum, x) => sum + x, 0) : null
  const firstShare = firstTotal !== null && play.session.elapsed !== null ? ratio(firstTotal, play.session.elapsed) : null
  const median = summary.median
  const intervals = words.flatMap(w => w.keys.filter(key => key.interval !== null).map(key => ({ w, key })))
  const stalls = median !== null && median > 0 ? intervals.filter(x => x.key.interval! >= scale.slow * median)
    .sort((a, b) => b.key.interval! - a.key.interval!) : []
  const loss = (value: number) => Math.max(0, value - (median ?? value))
  const stallLoss = median !== null && median > 0 ? stalls.reduce((sum, x) => sum + loss(x.key.interval!), 0) : null
  const missLoss = median !== null && median > 0 ? intervals.reduce((sum, x) =>
    sum + (x.key.misses.length ? loss(x.key.interval!) : 0), 0) : null
  const estimate = (saved: number | null, mistakes: number) =>
    normal && play.session.status === 'complete' && saved !== null ?
      score(n, k, mistakes, null, { ...adjusted, ms: Math.max(0, adjusted.ms - saved), misses: mistakes }).score : null
  return { words, summary, p95, firstTotal, firstShare, stalls, stallLoss, missLoss,
    noStalls: estimate(stallLoss, play.session.m), noMisses: estimate(missLoss, 0) }
}

type Distribution = { count: number; average: number | null; median: number | null }
export type Comparison = {
  plays: number
  all: Distribution
  bigrams: Map<string, Distribution>
  positions: Map<string, Distribution>
  bestScores: Map<string, number>
}
export const bigramKey = (previous: string, current: string) => previous + current
export const positionKey = (word: string, position: number, pair: string) => JSON.stringify([word, position, pair])
const distribution = (values: number[]): Distribution => {
  values.sort((a, b) => a - b)
  return { count: values.length, average: ratio(values.reduce((sum, ms) => sum + ms, 0), values.length),
    median: percentileSorted(values, .5) }
}
export type CompareRequest = {
  date: number; mode: PlayMode; discipline: QuestionMode | null; scoreVersion: string | null; wordIds: string[]; bigrams: string[]; positions: string[]
}
export function comparisonRequest(play: Play, words: ReplayWord[]): CompareRequest {
  const bigrams = new Set<string>()
  const positions = new Set<string>()
  for (const word of words) {
    for (const key of word.keys) {
      if (key.key === null || key.previous === null) continue
      const pair = bigramKey(key.previous, key.key)
      bigrams.add(pair)
      positions.add(positionKey(word.row.wordId, key.position, pair))
    }
  }
  return { date: play.session.date, mode: play.session.mode, discipline: play.session.discipline, scoreVersion: play.session.scoreVersion, wordIds: play.results.map(w => w.wordId),
    bigrams: [...bigrams], positions: [...positions] }
}
export function collectComparison(request: CompareRequest) {
  const words = new Set(request.wordIds)
  const all: number[] = []
  const bigrams = new Map<string, number[]>(request.bigrams.map(key => [key, []]))
  const positions = new Map<string, number[]>(request.positions.map(key => [key, []]))
  const bestScores = new Map<string, number>()
  let plays = 0
  return {
    add(play: Play) {
      if (play.session.mode !== request.mode || play.session.discipline !== request.discipline || play.session.date >= request.date) return
      plays++
      const results = new Map(play.results.map(row => [row.order, row]))
      if (play.session.scoreVersion === request.scoreVersion) {
        for (const row of play.results) {
          if (!row.complete || !words.has(row.wordId)) continue
          const ms = adjustedTime(row)
          if (ms === null) continue
          const result = score(row.n, row.k, row.m, wordElapsed(row), { steps: row.n - 1, ms, misses: row.m }).score
          if (result !== null && result > (bestScores.get(row.wordId) ?? -Infinity)) bestScores.set(row.wordId, result)
        }
      }
      let previous: KeyEvent | null = null
      for (const event of play.events) {
        if (event.judgment !== 'correct' || event.input === null || event.order === null) continue
        if (previous && previous.order === event.order) {
          const ms = Math.max(0, event.time - previous.time)
          all.push(ms)
          const pair = bigramKey(previous.input!, event.input)
          bigrams.get(pair)?.push(ms)
          const row = results.get(event.order)
          if (row && words.has(row.wordId)) {
            positions.get(positionKey(row.wordId, event.position ?? -1, pair))?.push(ms)
          }
        }
        previous = event
      }
    },
    finish(): Comparison {
      const summarize = (source: Map<string, number[]>) => new Map([...source].map(([k, v]) => [k, distribution(v)]))
      return { plays, all: distribution(all), bigrams: summarize(bigrams), positions: summarize(positions), bestScores }
    }
  }
}
export const minimumHistory = 3
export const measured = (value: Distribution | undefined) => value && value.count >= minimumHistory ? value : null
