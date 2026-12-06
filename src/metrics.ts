import type { Metrics, WordResult } from './types'

export function ratio(a: number, b: number) { return b > 0 ? a / b : null }
export type Adjusted = { steps: number; ms: number; misses: number }
export function adjustedTime(row: Pick<WordResult,'complete'|'firstAttemptAt'|'lastCorrectAt'|'displayAt'>) {
  if (!row.complete || row.firstAttemptAt === null || row.lastCorrectAt === null) return null
  const start = Math.max(row.displayAt, row.firstAttemptAt)
  return Math.max(0, row.lastCorrectAt - start) + Math.max(0, start - row.displayAt - 1000)
}
export function score(n: number, k: number, m: number, elapsedMs: number | null, adjusted?: Adjusted): Metrics {
  const wpm = elapsedMs !== null ? ratio(60_000 * k, elapsedMs) : null
  const nwpm = elapsedMs !== null && n > 0 ? ratio(60_000 * n, elapsedMs) : null
  const accuracy = ratio(k, k + m)
  const nAccuracy = n > 0 ? ratio(n, n + (adjusted?.misses ?? m)) : null
  const anwpm = adjusted && adjusted.steps > 0 ? ratio(60_000 * adjusted.steps, adjusted.ms) : null
  return { wpm, nwpm, anwpm, accuracy, nAccuracy, score: anwpm !== null && nAccuracy !== null ? anwpm * nAccuracy ** 3 : null }
}
export function internalRate(count: number, start: number | null, end: number | null) {
  return count > 1 && start !== null && end !== null ? ratio(60_000 * (count - 1), end - start) : null
}
export function mean(values: (number | null)[]): number | null {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v))
  return ratio(finite.reduce((sum, v) => sum + v, 0), finite.length)
}
export function stats(values: (number | null)[]) {
  const xs = values.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b)
  const avg = mean(xs)
  return {
    count: xs.length, avg, median: percentileSorted(xs, .5), p90: percentileSorted(xs, .9),
    sd: avg === null ? null : Math.sqrt(xs.reduce((sum, x) => sum + (x - avg) ** 2, 0) / xs.length),
    min: xs[0] ?? null, max: xs.at(-1) ?? null
  }
}


export function percentileSorted(xs: number[], p: number) {
  if (!xs.length) return null
  const index = (xs.length - 1) * p
  const lo = Math.floor(index)
  return xs[lo] + (xs[Math.ceil(index)] - xs[lo]) * (index - lo)
}
