import { distribution, fixedStall } from './stability'
import type { FocusMark, KeyEvent, Play, QuestionMode } from './types'

/** Index of the first item whose time is strictly later. */
export function after(times: ArrayLike<number>, time: number) {
  let lo = 0, hi = times.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (times[mid] <= time) lo = mid + 1
    else hi = mid
  }
  return lo
}

export type Press = { down: KeyEvent; up: KeyEvent | null; hold: number | null; issue: 'missing' | 'focus' | 'clock' | null }
export type Transition = { a: Press; b: Press; iki: number | null; flight: number | null; overlap: number | null;
  roll: boolean | null; misses: number; between: boolean; abnormal: boolean }

export function crossesFocus(marks: number[], from: number, to: number) {
  return (marks[after(marks, from)] ?? Infinity) <= to
}

export function observedHold(down: number, up: number | undefined, focus: number[]) {
  return up === undefined || up < down || crossesFocus(focus, down, up) ? null : up - down
}

export function transition(a: Press, b: Press, misses: number, focus: number[]): Transition {
  const down = b.down.time
  const abnormal = down < a.down.time || crossesFocus(focus, a.down.time, down)
  const iki = abnormal ? null : down - a.down.time
  const flight = abnormal || a.hold === null || !a.up ? null : down - a.up.time
  const overlap = flight === null || b.hold === null || !b.up || !a.up ? null : Math.max(0, Math.min(a.up.time, b.up.time) - down)
  return { a, b, iki, flight, overlap, roll: flight === null ? null : flight < 0, misses,
    between: a.down.order !== b.down.order, abnormal }
}

export function buildMotion(play: Play) {
  const marks = play.session.focus.map((mark: FocusMark) => mark.time).sort((a, b) => a - b)
  const presses: Press[] = []
  const byId = new Map<string, Press>()
  let repeats = 0, unmatched = 0
  for (const event of play.events) {
    if (event.type === 'keydown') {
      if (event.repeat || event.judgment === 'repeat') { repeats++; continue }
      const press: Press = { down: event, up: null, hold: null, issue: 'missing' }
      presses.push(press)
      byId.set(event.id, press)
    } else {
      const press = event.downId === null ? undefined : byId.get(event.downId)
      if (!press || press.up) { unmatched++; continue }
      press.up = event
      const duration = event.time - press.down.time
      press.issue = duration < 0 ? 'clock' : crossesFocus(marks, press.down.time, event.time) ? 'focus' : null
      press.hold = observedHold(press.down.time, event.time, marks)
    }
  }
  const transitions: Transition[] = []
  const correctByOrder = new Map<number, Press[]>()
  const motionByOrder = new Map<number, Transition[]>()
  let previous: Press | undefined
  let misses = 0
  for (const press of presses) {
    const { down } = press
    if (down.judgment === 'miss') misses++
    if (down.judgment !== 'correct' || down.input === null || down.order === null) continue
    const keys = correctByOrder.get(down.order) ?? []
    keys.push(press)
    correctByOrder.set(down.order, keys)
    if (previous) {
      const row = transition(previous, press, misses, marks)
      transitions.push(row)
      if (!row.between) {
        const rows = motionByOrder.get(down.order) ?? []
        rows.push(row)
        motionByOrder.set(down.order, rows)
      }
    }
    previous = press
    misses = 0
  }
  return { presses, transitions, correctByOrder, motionByOrder, repeats, unmatched }
}
export type Motion = ReturnType<typeof buildMotion>

export function concurrency(presses: Press[], from: number, to: number) {
  const changes: { time: number; delta: number }[] = []
  for (const p of presses) {
    if (p.hold === null || !p.up) continue
    const start = Math.max(p.down.time, from), end = Math.min(p.up.time, to)
    if (start < end) changes.push({ time: start, delta: 1 }, { time: end, delta: -1 })
  }
  changes.sort((a, b) => a.time - b.time)
  const totals = [0]
  let n = 0, t = from
  for (let i = 0; i < changes.length;) {
    const time = changes[i].time
    totals[n] = (totals[n] ?? 0) + time - t
    while (i < changes.length && changes[i].time === time) n += changes[i++].delta
    t = time
  }
  totals[0] += Math.max(0, to - t)
  return totals
}

const add = <T>(map: Map<string, T[]>, key: string, value: T) => {
  const list = map.get(key) ?? []
  list.push(value)
  map.set(key, list)
}
const values = <T>(rows: T[], field: (row: T) => number | null) => rows.flatMap(row => {
  const value = field(row)
  return value === null ? [] : [value]
})

type MotionSample = Pick<Transition, 'iki' | 'flight' | 'overlap' | 'roll' | 'misses' | 'between' | 'abnormal'> & { pair: string }

function metrics(rows: MotionSample[]) {
  const observed = rows.filter(row => row.roll !== null)
  const overlapped = observed.filter(row => row.roll)
  return { count: rows.length, observed: observed.length, rolled: overlapped.length,
    rollRate: observed.length ? overlapped.length / observed.length : null,
    missRate: rows.length ? rows.filter(row => row.misses > 0).length / rows.length : null,
    iki: distribution(values(rows, row => row.iki)), flight: distribution(values(rows, row => row.flight)),
    overlap: distribution(values(rows, row => row.overlap)), unknown: rows.length - observed.length }
}

export function createRollover(discipline: QuestionMode | 'all' = 'all') {
  const data: MotionSample[] = [], holds = new Map<string, number[]>(), totals: number[] = []
  let repeats = 0, unmatched = 0, missing = 0, invalid = 0, plays = 0
  return {
    add(play: Play) {
      const ids = new Set(play.words.filter(w => discipline === 'all' || w.questionMode === discipline).map(w => w.id))
      if (!ids.size) return
      plays++
      const motion = buildMotion(play)
      const selected = (e: KeyEvent) => e.wordId !== null && ids.has(e.wordId)
      const presses = motion.presses.filter(p => selected(p.down))
      for (const p of presses) {
        if (p.issue === 'missing') missing++
        else if (p.issue) invalid++
        if (p.hold !== null && (p.down.judgment === 'correct' || p.down.judgment === 'miss'))
          add(holds, p.down.input ?? p.down.key, p.hold)
      }
      repeats += play.events.filter(e => selected(e) && e.judgment === 'repeat').length
      unmatched += play.events.filter(e => (discipline === 'all' || selected(e)) && e.type === 'keyup' && e.downId === null).length
      for (const { a, b, ...sample } of motion.transitions) if (selected(a.down) && selected(b.down))
        data.push({ ...sample, pair: a.down.input! + b.down.input! })
      const ranges = play.results.filter(r => ids.has(r.wordId))
      const timed: number[] = []
      const physical = presses.filter(p => p.down.judgment === 'correct' || p.down.judgment === 'miss')
      if (discipline === 'all' && ranges.length) {
        let end = play.session.end
        for (const p of physical) end = Math.max(end, p.up?.time ?? 0)
        concurrency(physical, ranges[0].displayAt, end).forEach((ms, n) => { timed[n] = ms })
      } else {
        const byOrder = new Map<number, Press[]>()
        for (const p of physical) {
          const order = p.down.order!
          const list = byOrder.get(order) ?? []
          list.push(p)
          byOrder.set(order, list)
        }
        for (const r of ranges) concurrency(byOrder.get(r.order) ?? [], r.displayAt,
          play.results[r.order + 1]?.displayAt ?? play.session.end).forEach((ms, n) => { timed[n] = (timed[n] ?? 0) + ms })
      }
      timed.forEach((ms, n) => { totals[n] = (totals[n] ?? 0) + ms })
    },
    finish() {
      const within = data.filter(t => !t.abnormal && !t.between)
      const groups = new Map<string, MotionSample[]>()
      for (const t of within) add(groups, t.pair, t)
      const allHolds = [...holds.values()].flat()
      const flights = values(within, t => t.flight)
      const bounds = [-200, -100, -50, -20, 0, 20, 50, 100, 200]
      const bins = Array<number>(bounds.length + 1).fill(0)
      for (const flight of flights) bins[after(bounds, flight)]++
      return { plays, repeats, unmatched, missing, invalid, abnormal: data.filter(t => t.abnormal).length,
        all: metrics(within), clean: metrics(within.filter(t => !t.misses)), missed: metrics(within.filter(t => t.misses > 0)),
        cross: metrics(data.filter(t => t.between && !t.abnormal)), roll: metrics(within.filter(t => t.roll === true)),
        noRoll: metrics(within.filter(t => t.roll === false)), hold: distribution(allHolds),
        keys: [...holds].map(([key, times]) => ({ key, ...distribution(times) })).sort((a, b) => b.count - a.count),
        pairs: [...groups].map(([pair, rows]) => ({ pair, ...metrics(rows) })).sort((a, b) => b.count - a.count),
        totals: Array.from({ length: totals.length }, (_, n) => totals[n] ?? 0), max: Math.max(0, totals.findLastIndex(ms => ms > 0)), bounds, bins }
    }
  }
}
export type RolloverReport = ReturnType<ReturnType<typeof createRollover>['finish']>

export function speedSeries(motion: Motion) {
  const rows: { time: number; seq: number; order: number; iki: number; median: number; rate: number | null; misses: number; stall: boolean }[] = []
  for (const [, transitions] of motion.motionByOrder) {
    const window: number[] = []
    for (const t of transitions) {
      if (t.iki === null) { window.length = 0; continue }
      window.push(t.iki)
      if (window.length > 5) window.shift()
      const sorted = [...window].sort((a, b) => a - b)
      const mid = sorted.length >> 1
      const median = (sorted[mid] + sorted[(sorted.length - 1) >> 1]) / 2
      const sum = window.reduce((a, b) => a + b, 0)
      rows.push({ time: t.b.down.time, seq: t.b.down.seq, order: t.b.down.order!, iki: t.iki, median,
        rate: window.length >= 3 && sum > 0 ? 60_000 * window.length / sum : null,
        misses: t.misses, stall: t.iki > fixedStall })
    }
  }
  return rows
}
