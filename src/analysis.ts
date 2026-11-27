import { mean, ratio, stats } from './metrics'
import type { KeyEvent, Play, Word } from './types'

type Sample = { ms: number; missed: boolean }
type KeyBucket = { count: number; miss: number; hold: number[]; incoming: number[]; outgoing: number[]; roll: number; observed: number }
type WordBucket = {
  word: Word; count: number; complete: number; events: number; miss: number
  rkpm: number[]; nrkpm: number[]; initial: number[]; firstCorrect: number[]
  duration: number[]; bestMiss: number | null; best: number | null
  intervals: Map<string, { position: number; pair: string; times: number[] }>
}
const collect = <T>(map: Map<string, T>, key: string, create: () => T) => {
  if (!map.has(key)) map.set(key, create())
  return map.get(key)!
}
type MissFilter = 'all' | 'clean' | 'missed'

export function createAnalysis(filter: MissFilter = 'all') {
  const keys = new Map<string, KeyBucket>()
  const grams = new Map<string, Sample[]>()
  const allGrams = new Map<string, Sample[]>()
  const words = new Map<string, WordBucket>()
  const totals = Array.from({ length: 5 }, () => ({ count: 0, ms: 0 }))
  const keyBucket = (key: string) => collect(keys, key, () => (
    { count: 0, miss: 0, hold: [], incoming: [], outgoing: [], roll: 0, observed: 0 }
  ))
  const addTimes = (events: KeyEvent[], wordPath: string, bucket: WordBucket) => {
    const correct: { event: KeyEvent; misses: number }[] = []
    let misses = 0
    for (const event of events) {
      if (event.judgment === 'miss') {
        misses++
        const key = wordPath[event.position ?? -1] ?? event.preferred ?? event.candidates[0]
        if (key) keyBucket(key).miss++
      }
      if (event.judgment === 'correct' && event.input !== null) {
        correct.push({ event, misses })
        keyBucket(event.input).count++
      }
    }
    for (const [i, item] of correct.entries()) {
      const current = item.event
      const previous = correct[i - 1]?.event
      if (previous) {
        const ms = Math.max(0, current.time - previous.time)
        keyBucket(previous.input!).outgoing.push(ms)
        keyBucket(current.input!).incoming.push(ms)
        const pair = previous.input! + current.input!
        const group = collect(bucket.intervals, JSON.stringify([i, pair]), () => ({ position: i, pair, times: [] }))
        group.times.push(ms)
      }
      for (let size = 2; size <= Math.min(4, i + 1); size++) {
        const start = correct[i - size + 1]
        const missed = item.misses > start.misses
        const ms = Math.max(0, current.time - start.event.time)
        const gram = correct.slice(i - size + 1, i + 1).map(row => row.event.input).join('')
        const sample = { ms, missed }
        if (size === 2 && filter !== 'all') collect(allGrams, gram, () => []).push(sample)
        if ((filter === 'clean' && missed) || (filter === 'missed' && !missed)) continue
        collect(grams, gram, () => []).push(sample)
        totals[size].count++
        totals[size].ms += ms
      }
    }
  }
  return {
    add(play: Play) {
      const byOrder = new Map<number, KeyEvent[]>()
      const keysUp = new Map<string, KeyEvent>()
      const correct: KeyEvent[] = []
      for (const e of play.events) {
        if (e.type === 'keyup' && e.downId) keysUp.set(e.downId, e)
        if (e.order !== null && (e.judgment === 'correct' || e.judgment === 'miss')) {
          if (!byOrder.has(e.order)) byOrder.set(e.order, [])
          byOrder.get(e.order)!.push(e)
        }
        if (e.judgment === 'correct' && e.input !== null) correct.push(e)
      }
      for (const [index, e] of correct.entries()) {
        const released = keysUp.get(e.id)
        const next = correct[index + 1]
        const key = keyBucket(e.input!)
        if (released) key.hold.push(Math.max(0, released.time - e.time))
        if (next && released) {
          key.observed++
          if (next.seq < released.seq) key.roll++
        }
      }
      const wordMap = new Map(play.words.map(word => [word.id, word]))
      for (const r of play.results) {
        const word = wordMap.get(r.wordId)
        if (!word) continue
        const w = collect(words, r.wordId, () => ({
          word, count: 0, complete: 0, events: 0, miss: 0, rkpm: [], nrkpm: [], initial: [],
          firstCorrect: [], duration: [], best: null, bestMiss: null, intervals: new Map()
        } as WordBucket))
        w.count++
        w.complete += Number(r.complete)
        w.events += r.k + r.m
        w.miss += r.m
        if (r.rkpm !== null) w.rkpm.push(r.rkpm)
        if (r.nrkpm !== null) w.nrkpm.push(r.nrkpm)
        if (r.firstAt !== null) w.initial.push(r.firstAt - r.displayAt)
        if (r.firstCorrectAt !== null) w.firstCorrect.push(r.firstCorrectAt - r.displayAt)
        if (r.complete && r.lastCorrectAt !== null) {
          const ms = r.lastCorrectAt - r.displayAt
          if (ms > 0) {
            w.duration.push(ms)
            if (w.best === null || ms < w.best || (ms === w.best && r.m < w.bestMiss!)) {
              w.best = ms
              w.bestMiss = r.m
            }
          }
        }
        addTimes(byOrder.get(r.order) ?? [], r.path, w)
      }
    },
    finish() {
      const gramRows = [...grams].map(([gram, samples]) => {
        const s = stats(samples.map(x => x.ms))
        const baseline = totals[gram.length].ms / totals[gram.length].count
        const delta = s.avg! - baseline
        const count = samples.length
        const misses = samples.reduce((sum, x) => sum + Number(x.missed), 0)
        return { gram, length: gram.length, ...s, interval: s.avg! / (gram.length - 1), baseline,
          delta, loss: Math.max(0, delta) * count, misses, missRate: misses / count }
      })
      const wordRows = [...words.values()].map(w => ({
        wordId: w.word.id, text: w.word.text, reading: w.word.reading, version: w.word.version,
        count: w.count, complete: w.complete, rkpm: mean(w.rkpm), nrkpm: mean(w.nrkpm),
        bestRkpm: stats(w.rkpm).max, bestNrkpm: stats(w.nrkpm).max,
        first: mean(w.initial), firstCorrect: mean(w.firstCorrect), duration: mean(w.duration),
        best: w.best, bestMiss: w.bestMiss, missRate: ratio(w.miss, w.events),
        intervals: [...w.intervals.values()].sort((a, b) => a.position - b.position || a.pair.localeCompare(b.pair))
          .map(x => ({ position: x.position, pair: x.pair, ...stats(x.times) }))
      }))
      const keyRows = [...keys].map(([key, x]) => ({
        key, count: x.count, misses: x.miss, missRate: ratio(x.miss, x.count + x.miss),
        hold: mean(x.hold), incoming: mean(x.incoming), outgoing: mean(x.outgoing),
        roll: ratio(x.roll, x.observed), observed: x.observed, holdCount: x.hold.length
      }))
      const pairRows = filter === 'all' ? gramRows.filter(g => g.length === 2) : [...allGrams].map(([gram, samples]) => ({
        gram, ...stats(samples.map(s => s.ms)), missRate: samples.filter(s => s.missed).length / samples.length
      }))
      return { keys: keyRows, grams: gramRows, pairs: pairRows, words: wordRows, nrkpmBaseline: mean(wordRows.map(w => w.nrkpm)) }
    }
  }
}
export type Analysis = ReturnType<ReturnType<typeof createAnalysis>['finish']>
