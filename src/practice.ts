import type { RomanGraph } from './roman'
import type { PracticePlan } from './types'
import type { Prompt } from './words'

export const practiceDefaults: PracticePlan = { targets: [], style: 'focus', count: 12, density: 80 }
export const practiceStyles = ['focus', 'combined', 'applied'] as const
export const validTarget = (target: unknown): target is string => typeof target === 'string' && /^[\x20-\x7e]{1,4}$/.test(target) && target === target.toLowerCase()

export function validPlan(raw: unknown): raw is PracticePlan {
  if (!raw || typeof raw !== 'object') return false
  const { targets, style, count, density } = raw as PracticePlan
  return Array.isArray(targets) && targets.length >= 1 && targets.length <= 8 && targets.every(validTarget) &&
    new Set(targets).size === targets.length && practiceStyles.includes(style) &&
    (style !== 'combined' || targets.length > 1) &&
    Number.isInteger(count) && count >= 1 && count <= 60 &&
    Number.isInteger(density) && density >= 10 && density <= 100
}

export function positions(path: string, target: string) {
  const found: number[] = []
  for (let at = path.indexOf(target); at !== -1; at = path.indexOf(target, at + 1)) found.push(at)
  return found
}

function supported(graph: RomanGraph) {
  const found = new Set<string>()
  const tails = graph.edges.map(() => new Set<string>())
  tails[0].add('')
  for (const [node, edges] of graph.edges.entries()) {
    for (const edge of edges) for (const tail of tails[node]) {
      let recent = tail
      for (const key of edge.keys) {
        recent += key
        for (let size = 1; size <= recent.length; size++) found.add(recent.slice(-size))
        recent = recent.slice(-3)
      }
      tails[edge.next].add(recent)
    }
  }
  return found
}

export async function createPracticeIndex(deck: Prompt[], pause: () => Promise<void> = async () => {}) {
  const postings = new Map<string, number[]>()
  for (const [i, prompt] of deck.entries()) {
    for (const target of supported(prompt.graph)) {
      const list = postings.get(target)
      if (list) list.push(i)
      else postings.set(target, [i])
    }
    if ((i + 1) % 48 === 0) await pause()
  }
  const coverage = [0, 0, 0, 0]
  for (const key of postings.keys()) coverage[key.length - 1]++
  return { deck, postings, coverage }
}
export type PracticeIndex = Awaited<ReturnType<typeof createPracticeIndex>>

export function searchPractice(index: PracticeIndex, target: string) {
  const matches = index.postings.get(target) ?? []
  return {
    eligible: matches.length,
    preferred: matches.reduce((sum, i) => sum + positions(index.deck[i].graph.display[0], target).length, 0)
  }
}

// At every edge only the last three keys and the targets already matched can
// affect a later match. Failed states are shared across alternative spellings.
export function routeFor(graph: RomanGraph, targets: string[]): string | null {
  if (targets.every(target => graph.display[0].includes(target))) return graph.display[0]
  const all = (1 << targets.length) - 1
  const seen = new Set<string>()
  const visit = (node: number, tail: string, mask: number): string | null => {
    if (mask === all) return graph.display[node]
    const state = JSON.stringify([node, tail, mask])
    if (seen.has(state)) return null
    seen.add(state)
    for (const edge of graph.edges[node]) {
      const path = tail + edge.keys
      const next = targets.reduce((bits, target, i) => path.includes(target) ? bits | (1 << i) : bits, mask)
      const suffix = visit(edge.next, path.slice(-3), next)
      if (suffix !== null) return edge.keys + suffix
    }
    return null
  }
  return visit(0, '', 0)
}

type Candidate = { i: number; path: string; targets: string[]; frequency: number; context: string }
export function practiceSet(index: PracticeIndex, plan: PracticePlan, rng = Math.random) {
  if (!validPlan(plan)) throw new Error('1〜4打鍵の対象を1〜8件指定してください。複合練習には対象が2件以上必要です。')
  const { deck, postings } = index
  if (deck.length < plan.count) throw new Error('問題集に指定された数の問題がありません。')
  const eligible = new Map<number, string[]>()
  for (const target of plan.targets) for (const i of postings.get(target) ?? []) {
    const list = eligible.get(i)
    if (list) list.push(target)
    else eligible.set(i, [target])
  }
  const unavailable = plan.targets.filter(target => !postings.has(target))
  if (unavailable.length) throw new Error('現行の問題集にない対象があります。網羅率で件数を確認してください。')

  const candidates: Candidate[] = []
  const shuffled = Array.from({ length: deck.length }, (_, i) => i)
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  for (const i of shuffled) {
    const any = eligible.get(i)
    if (!any || (plan.style === 'applied' && deck[i].word.reading.length < 8)) continue
    const graph = deck[i].graph
    let path: string | null = graph.display[0]
    if (plan.style === 'combined' && any.filter(target => path!.includes(target)).length < 2) {
      path = null
      for (let a = 0; a < any.length && path === null; a++)
        for (let b = a + 1; b < any.length && path === null; b++) path = routeFor(graph, [any[a], any[b]])
    } else if (!any.some(target => path!.includes(target))) {
      path = routeFor(graph, any.slice(0, 1))
    }
    if (path === null) continue
    const targets = any.filter(target => path!.includes(target))
    if (!targets.length) continue
    const first = path.indexOf(targets[0])
    candidates.push({ i, path, targets, frequency: targets.reduce((sum, target) => sum + positions(path!, target).length, 0),
      context: path.slice(Math.max(0, first - 1), first + targets[0].length + 1) })
  }

  const required = Math.ceil(plan.count * plan.density / 100)
  if (candidates.length < required)
    throw new Error('条件に合う異なる問題が ' + candidates.length + ' 件です。問題数・密度・対象を調整してください。')
  const chosen = new Map<number, string>()
  const counts = new Map<string, number>()
  const contexts = new Map<string, number>()
  const rank = (item: Candidate) => {
    const occurrences = item.targets.reduce((sum, target) => sum + (counts.get(target) ?? 0), 0)
    const repeats = contexts.get(item.context) ?? 0
    return (plan.style === 'focus' ? Math.min(item.frequency, 4) : item.targets.length) - 3 * occurrences - 2 * repeats
  }
  for (let j = 0; j < required; j++) {
    let best = 0
    for (let i = 1; i < candidates.length; i++) if (rank(candidates[i]) > rank(candidates[best])) best = i
    const [item] = candidates.splice(best, 1)
    chosen.set(item.i, item.path)
    for (const target of item.targets) counts.set(target, (counts.get(target) ?? 0) + 1)
    contexts.set(item.context, (contexts.get(item.context) ?? 0) + 1)
  }
  const selected = [...chosen.keys()]
  const filler = shuffled.filter(i => !chosen.has(i))
  filler.sort((a, b) => Number(plan.targets.some(t => deck[a].graph.display[0].includes(t))) -
    Number(plan.targets.some(t => deck[b].graph.display[0].includes(t))))
  const prompts: Prompt[] = []
  for (let j = 0, targets = 0; j < plan.count; j++) {
    const needsTarget = targets < Math.floor((j + 1) * required / plan.count)
    const i = needsTarget ? selected[targets++] : filler[j - targets]
    prompts.push({ ...deck[i], preferredPath: chosen.get(i) ?? deck[i].graph.display[0] })
  }
  return prompts
}
