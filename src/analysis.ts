import { mean, ratio, stats } from './metrics'
import { distribution, measuredWords, stallStats } from './stability'
import { crossesFocus, observedHold } from './motion'
import type { KeyEvent, Play, QuestionMode, Word } from './types'

type Sample = { ms: number; missed: boolean; test: boolean }
type KeyBucket = { count: number; miss: number; hold: number[]; incoming: number[]; incomingMisses: number; outgoing: number[]; roll: number; observed: number }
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

function timingSignals(values: number[], width: number, misses: number, reference: ReturnType<typeof distribution>, threshold: number | null) {
  const summary = distribution(values)
  const { count, avg, median } = summary
  const interval = (avg ?? 0) / width
  const stalls = stallStats(width === 1 ? values : values.map(x => x / width), threshold)
  const speed = reference.avg === null ? 0 : Math.max(0, interval - reference.avg)
  const priority = count >= 5 ? count / (count + 8) * (count * speed + (stalls.excess ?? 0) + misses * (reference.median ?? 0)) : 0
  const slow = reference.median !== null && median !== null && median / width > reference.median * 1.2
  const signals = count < 5 ? ['標本不足'] : [
    ...(slow ? ['通常も遅い'] : []),
    ...(!slow && stalls.count > 0 ? ['散発停滞'] : []),
    ...(misses / count >= .15 ? ['ミス多め'] : [])
  ]
  return { ...summary, interval, misses, clean: count - misses, missRate: ratio(misses, count),
    stallRate: stalls.rate, excess: stalls.excess, priority, signals }
}

export function createAnalysis(filter: MissFilter = 'all', discipline: QuestionMode | 'all' = 'all') {
  const keys = new Map<string, KeyBucket>()
  const grams = new Map<string, Sample[]>()
  const allGrams = new Map<string, Sample[]>()
  const words = new Map<string, WordBucket>()
  const totals = Array.from({ length: 5 }, () => ({ count: 0, ms: 0 }))
  const adjacent: number[] = []
  const reference = new Map<string, { sum: number; n: number }>()
  let plays = 0
  const keyBucket = (key: string) => collect(keys, key, () => (
    { count: 0, miss: 0, hold: [], incoming: [], incomingMisses: 0, outgoing: [], roll: 0, observed: 0 }
  ))
  const addTimes = (events: KeyEvent[], wordPath: string, bucket: WordBucket, test: boolean) => {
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
      const prior = correct[i - 1]
      if (prior) {
        const previous = prior.event
        const ms = Math.max(0, current.time - previous.time)
        adjacent.push(ms)
        keyBucket(previous.input!).outgoing.push(ms)
        const key = keyBucket(current.input!)
        key.incoming.push(ms)
        key.incomingMisses += Number(item.misses > prior.misses)
        const pair = previous.input! + current.input!
        const group = collect(bucket.intervals, JSON.stringify([i, pair]), () => ({ position: i, pair, times: [] }))
        group.times.push(ms)
      }
      for (let size = 2; size <= Math.min(4, i + 1); size++) {
        const start = correct[i - size + 1]
        const missed = item.misses > start.misses
        const ms = Math.max(0, current.time - start.event.time)
        const gram = correct.slice(i - size + 1, i + 1).map(row => row.event.input).join('')
        const sample = { ms, missed, test }
        if (size === 2 && !missed && !test) {
          const ref = collect(reference, gram, () => ({ sum: 0, n: 0 }))
          ref.sum += ms
          ref.n++
        }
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
      const wordMap = new Map(play.words.filter(w => discipline === 'all' || w.questionMode === discipline).map(word => [word.id, word]))
      if (!wordMap.size) return
      const test = plays++ % 2 === 1
      const byOrder = new Map<number, KeyEvent[]>()
      const keysUp = new Map<string, KeyEvent>()
      const correct: KeyEvent[] = []
      const focus = play.session.focus.map(mark => mark.time).sort((a, b) => a - b)
      for (const e of play.events) {
        if (e.type === 'keyup' && e.downId) keysUp.set(e.downId, e)
        if (e.judgment === 'correct' && e.input !== null) correct.push(e)
        if (e.wordId === null || !wordMap.has(e.wordId)) continue
        if (e.order !== null && (e.judgment === 'correct' || e.judgment === 'miss')) {
          if (!byOrder.has(e.order)) byOrder.set(e.order, [])
          byOrder.get(e.order)!.push(e)
        }
      }
      for (const [index, e] of correct.entries()) {
        if (e.wordId === null || !wordMap.has(e.wordId)) continue
        const released = keysUp.get(e.id)
        const next = correct[index + 1]
        const key = keyBucket(e.input!)
        const hold = observedHold(e.time, released?.time, focus)
        if (hold !== null) key.hold.push(hold)
        if (hold !== null && released && next?.wordId && wordMap.has(next.wordId) && next.time >= e.time && !crossesFocus(focus, e.time, next.time)) {
          key.observed++
          if (next.time < released.time) key.roll++
        }
      }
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
        addTimes(byOrder.get(r.order) ?? [], r.path, w, test)
      }
    },
    finish() {
      const ref = distribution(adjacent)
      const threshold = ref.count >= 5 && ref.median ? ref.median * 2.5 : null
      const gramRows = [...grams].map(([gram, samples]) => {
        const values = samples.map(x => x.ms)
        const width = gram.length - 1
        const baseline = totals[gram.length].ms / totals[gram.length].count
        const misses = samples.reduce((sum, x) => sum + Number(x.missed), 0)
        const timing = timingSignals(values, width, misses, ref, threshold)
        const delta = timing.avg! - baseline
        const pairs = [...gram.slice(1)].map((_, i) => reference.get(gram.slice(i, i + 2)))
        const test = samples.filter(x => x.test && !x.missed)
        const predicted = width > 1 && pairs.every(x => x && x.n >= 5) ?
          pairs.reduce((sum, x) => sum + x!.sum / x!.n, 0) : null
        const residual = predicted !== null && test.length >= 5 ? mean(test.map(x => x.ms))! - predicted : null
        return { gram, length: gram.length, ...timing, baseline, delta,
          loss: Math.max(0, delta) * timing.count, residual, testCount: test.length }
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
        roll: ratio(x.roll, x.observed), observed: x.observed, holdCount: x.hold.length,
        incomingStats: timingSignals(x.incoming, 1, x.incomingMisses, ref, threshold)
      }))
      const pairRows = filter === 'all' ? gramRows.filter(g => g.length === 2) : [...allGrams].map(([gram, samples]) => ({
        gram, ...distribution(samples.map(s => s.ms)), missRate: samples.filter(s => s.missed).length / samples.length
      }))
      return { keys: keyRows, grams: gramRows, pairs: pairRows, words: wordRows, stallThreshold: threshold,
        nrkpmBaseline: mean(wordRows.map(w => w.nrkpm)) }
    }
  }
}
export type Analysis = ReturnType<ReturnType<typeof createAnalysis>['finish']>

export function createContext(gram: string, discipline: QuestionMode | 'all' = 'all', filter: MissFilter = 'all') {
  const families = ['直前', '直後', '位置', '出題モード']
  const groups = families.map(() => new Map<string, { ms: number[]; miss: number }>())
  const all: number[] = []
  return {
    add(play: Play) {
      for (const { word, keys } of measuredWords(play, discipline)) {
        const path = keys.map(k => k.event.input).join('')
        for (let at = path.indexOf(gram); at >= 0; at = path.indexOf(gram, at + 1)) {
          const last = at + gram.length - 1
          const first = gram.length === 1 ? at - 1 : at
          if (first < 0) continue
          const missed = keys[last].missed > keys[first].missed
          if ((filter === 'clean' && missed) || (filter === 'missed' && !missed)) continue
          const ms = keys[last].event.time - keys[first].event.time
          if (ms < 0 || play.session.focus.some(mark => mark.time > keys[first].event.time && mark.time <= keys[last].event.time)) continue
          all.push(ms)
          const relative = at / Math.max(1, path.length - gram.length)
          const context = [path[at - 1] ?? '文頭', path[last + 1] ?? '文末',
            relative < 1 / 3 ? '前' : relative < 2 / 3 ? '中' : '後', word.questionMode ?? '不明']
          for (const [i, name] of context.entries()) {
            const group = collect(groups[i], name, () => ({ ms: [], miss: 0 }))
            group.ms.push(ms)
            group.miss += Number(missed)
          }
        }
      }
    },
    finish() {
      const base = distribution(all)
      return { base, families: groups.map((map, i) => ({ label: families[i], rows: [...map].map(([name, record]) => {
        const d = distribution(record.ms)
        return { name, ...d, missRate: ratio(record.miss, d.count), slower: d.count >= 5 && base.count - d.count >= 5 &&
          base.median !== null && base.median > 0 && d.median! > base.median * 1.25 }
      }).sort((a, b) => b.count - a.count) })) }
    }
  }
}
export type ContextReport = ReturnType<ReturnType<typeof createContext>['finish']>
