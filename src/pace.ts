import { adjustedTime } from './metrics'
import type { Play, WordResult } from './types'

export function validPaceTarget(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && Number.isFinite(60_000 / value * Number.MAX_SAFE_INTEGER)
}

export function activePaceTime(row: Pick<WordResult, 'displayAt' | 'firstAttemptAt'>, now: number) {
  const grace = Math.min(1000, Math.max(0, (row.firstAttemptAt ?? Infinity) - row.displayAt))
  return Math.max(0, now - row.displayAt - grace)
}

export function paceGaps(target: number, steps: number, ms: number, n: number, misses: number) {
  const clean = steps * (60_000 / target)
  const accuracy = n ? n / (n + misses) : 1
  return { physical: clean - ms, adjusted: clean * accuracy ** 3 - ms }
}

export function wordPace(target: number, row: Pick<WordResult, 'n' | 'displayAt' | 'firstAttemptAt'>, now: number, progress: number) {
  const ms = activePaceTime(row, now)
  const steps = row.n - 1
  const ghost = ms * (target / 60_000)
  return { ms, steps, ghost, finished: ghost >= steps, gap: paceGaps(target, progress, ms, 0, 0).physical }
}

export function paceReport(play: Play) {
  const target = play.session.paceTarget
  if (target === null) return null
  let n = 0, steps = 0, ms = 0, misses = 0, last = 0
  const rows = play.results.flatMap(row => {
    const elapsed = adjustedTime(row)
    if (elapsed === null) return []
    n += row.n
    steps += row.n - 1
    misses += row.m
    ms += elapsed
    const gap = paceGaps(target, steps, ms, n, misses)
    const change = gap.adjusted - last
    last = gap.adjusted
    const word = paceGaps(target, row.n - 1, elapsed, row.n, row.m)
    return [{ order: row.order, ...gap, change, perWord: word.physical, perWordAdjusted: word.adjusted }]
  })
  const ahead = rows.filter(row => row.perWord > 0).length
  const best = rows.filter(row => row.perWord > 0).reduce<(typeof rows)[number] | undefined>((a, b) => !a || b.perWord > a.perWord ? b : a, undefined)
  const worst = rows.filter(row => row.perWord < 0).reduce<(typeof rows)[number] | undefined>((a, b) => !a || b.perWord < a.perWord ? b : a, undefined)
  return { target, rows, ahead, best, worst, last: rows.at(-1), score: play.session.score,
    achieved: play.session.status === 'complete' && play.session.score !== null ? play.session.score >= target : null }
}
