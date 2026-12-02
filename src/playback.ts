import { adjustedTime, score } from './metrics'
import { after, buildMotion, speedSeries } from './motion'
import { activePaceTime, paceGaps, wordPace } from './pace'
import type { KeyEvent, Play, WordResult } from './types'

type Entry = { time: number; raw: number } & ({ word: WordResult } | { event: KeyEvent } | { finish: true })
type State = { order: number; path: string; shown: string | null; normalized: number | null;
  held: Map<string, KeyEvent>; event: KeyEvent | null; lastInput: KeyEvent | null; lastCorrect: number | null;
  misses: number; wordMisses: number; finished: boolean; completed: number }
const firstState = (): State => ({ order: -1, path: '', shown: null, normalized: null, held: new Map(),
  event: null, lastInput: null, lastCorrect: null, misses: 0, wordMisses: 0, finished: false, completed: 0 })
const clone = (state: State): State => ({ ...state, held: new Map(state.held) })
const checkpointInterval = 128

function advance(state: State, entry: Entry) {
  if ('word' in entry) {
    state.order = entry.word.order
    state.path = ''
    state.shown = entry.word.initialDisplay ?? entry.word.offeredPath
    state.normalized = entry.word.initialDisplay === undefined ? null : 0
    state.lastInput = null
    state.lastCorrect = null
    state.event = null
    state.wordMisses = 0
    return
  }
  if ('finish' in entry) { state.finished = true; return }
  const e = entry.event
  state.event = e
  if (e.type === 'keyup') {
    if (e.downId !== null) state.held.delete(e.downId)
    return
  }
  if (!e.repeat && e.judgment !== 'repeat') state.held.set(e.id, e)
  if (e.order !== state.order) return
  if (e.judgment === 'miss') { state.misses++; state.wordMisses++; state.lastInput = e }
  if (e.judgment !== 'correct' || e.path === null) return
  state.path = e.path
  state.lastInput = e
  state.lastCorrect = e.seq
  state.normalized = e.normalized ?? null
  if (e.displayTail !== undefined) state.shown = e.path + e.displayTail
  else if (state.shown !== null && !state.shown.startsWith(e.path)) state.shown = null
}

export function makePlayback(play: Play) {
  const { session, results, events } = play
  const motion = buildMotion(play)
  const speed = speedSeries(motion)
  const speedBySeq = new Map(speed.map(row => [row.seq, row]))
  const wordDefs = new Map(play.words.map(word => [word.id, word]))
  const byPress = new Map(motion.presses.map(press => [press.down.id, press]))
  const entries: Entry[] = [], times: number[] = [], wordCursors: number[] = [], eventCursors: number[] = [], missCursors: number[] = []
  const checkpoints: State[] = [firstState()]
  const preferred = new Map<number, Map<string, string>>()
  const completeAt = new Set(results.flatMap(row => {
    const press = motion.correctByOrder.get(row.order)?.at(-1)
    return row.complete && press ? [press.down.seq] : []
  }))
  const stalls = new Set(motion.transitions.filter(t => !t.between && (t.iki ?? 0) > 500).map(t => t.b.down.seq))
  const stallCursors: number[] = []
  const origin = Math.min(session.start ?? session.end, events[0]?.time ?? Infinity)
  let word = 0, ended = false, correctedClock = 0
  const push = (item: Omit<Entry, 'time'> & ({ word: WordResult } | { event: KeyEvent } | { finish: true })) => {
    const actual = item.raw - origin
    const time = Math.max(0, actual, times.at(-1) ?? 0)
    if (time !== actual) correctedClock++
    entries.push({ ...item, time })
    times.push(time)
  }
  const show = () => {
    const row = results[word++]
    push({ raw: row.displayAt, word: row })
    wordCursors.push(entries.length)
  }
  const end = () => { push({ raw: session.end, finish: true }); ended = true }
  for (const e of events) {
    while (e.order !== null && word <= e.order && word < results.length) show()
    if (!ended && e.phase === 'finish') { while (word < results.length) show(); end() }
    push({ raw: e.time, event: e })
    eventCursors.push(entries.length)
    if (e.judgment === 'miss') missCursors.push(entries.length)
    if (stalls.has(e.seq)) stallCursors.push(entries.length)
    if (e.order !== null && e.path !== null && e.preferred !== null && results[e.order]?.initialDisplay === undefined) {
      const observed = preferred.get(e.order) ?? new Map<string, string>()
      const before = e.judgment === 'correct' ? e.path.slice(0, -1) : e.path
      if (!observed.has(before)) observed.set(before, e.preferred)
      preferred.set(e.order, observed)
    }
  }
  while (word < results.length) show()
  if (!ended) end()
  const apply = (state: State, entry: Entry) => {
    advance(state, entry)
    if ('event' in entry && completeAt.has(entry.event.seq)) state.completed++
  }
  const state = firstState()
  for (const [i, entry] of entries.entries()) {
    apply(state, entry)
    if ((i + 1) % checkpointInterval === 0) checkpoints.push(clone(state))
  }

  const totals = [{ n: 0, k: 0, m: 0, ms: 0, steps: 0, last: null as number | null }]
  for (const row of results) if (row.complete) {
    const p = totals.at(-1)!
    totals.push({ n: p.n + row.n, k: p.k + row.k, m: p.m + row.m,
      ms: p.ms + (adjustedTime(row) ?? 0), steps: p.steps + row.n - 1, last: row.lastCorrectAt })
  }
  return {
    origin, entries, times, wordCursors, eventCursors, missCursors, stallCursors, motion, speed, correctedClock,
    duration: times.at(-1) ?? 0,
    at(cursor: number) {
      const block = Math.floor(cursor / checkpointInterval)
      const view = clone(checkpoints[block])
      for (let i = block * checkpointInterval; i < cursor; i++) apply(view, entries[i])
      const row = results[view.order]
      const word = row ? wordDefs.get(row.wordId) : undefined
      const rest = view.shown?.slice(view.path.length) ?? null
      const next = rest?.[0] ?? (rest === null ? preferred.get(view.order)?.get(view.path) : null) ?? null
      const latest = view.lastCorrect === null ? null : speedBySeq.get(view.lastCorrect) ?? null
      return { ...view, row, word, rest, next, latest }
    },
    press(event: KeyEvent | null) { return event ? byPress.get(event.downId ?? event.id) : undefined },
    live(view: State, time: number) {
      const row = results[view.order]
      const absolute = origin + time
      const total = totals[view.completed]
      const provisional = session.mode !== 'practice' && total && session.start !== null ? score(total.n, total.k, total.m,
        total.last === null ? null : Math.max(0, total.last - session.start), { steps: total.steps, ms: total.ms, misses: total.m }).score : null
      let ghost = null
      if (row && session.paceTarget !== null && !view.finished) {
        const target = session.paceTarget
        const end = view.completed > row.order ? Math.min(absolute, row.lastCorrectAt ?? absolute) : absolute
        const time = activePaceTime(row, end)
        if (session.gameVersion === '0.4.0') {
          const prior = totals[row.order]
          const ms = (prior?.ms ?? 0) + time, pastSteps = prior?.steps ?? 0
          ghost = { intervals: ms * (target / 60_000) - pastSteps, steps: row.n - 1,
            gap: view.normalized === null ? null : paceGaps(target, pastSteps + view.normalized, ms, 0, 0).physical, legacy: true }
        } else {
          const pace = wordPace(target, row, end, view.normalized ?? 0)
          ghost = { intervals: pace.ghost, steps: pace.steps, gap: view.normalized === null ? null : pace.gap, legacy: false }
        }
      }
      return { provisional, ghost, first: row?.firstAttemptAt != null && row.firstAttemptAt <= absolute ? row.firstAttemptAt - row.displayAt : null,
        elapsed: row ? Math.max(0, Math.min(absolute, view.finished ? session.end : row.complete ? row.lastCorrectAt ?? absolute : absolute) - row.displayAt) : null }
    }
  }
}
export type Playback = ReturnType<typeof makePlayback>

export function loopTime(time: number, start: number, end: number) {
  return end > start && time >= end ? start + (time - start) % (end - start) : time
}

export function jump(cursors: number[], cursor: number, direction: -1 | 1) {
  return direction === 1 ? cursors[after(cursors, cursor)] : cursors[after(cursors, cursor - 1) - 1]
}
