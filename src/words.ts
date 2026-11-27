import sample from '../data/sample.json'
import { compileRoman, normalizeReading, type RomanGraph } from './roman'
import { TARGET, type Word } from './types'

export type Prompt = { word: Word; graph: RomanGraph }
export const sampleDeck = sample
export function prepareDeck(raw: unknown, preferences: Record<string, string>): Prompt[] {
  if (!raw || typeof raw !== 'object') throw new Error('問題集の形式が違います。')
  const deck = raw as { version?: unknown; words?: unknown }
  if (typeof deck.version !== 'string' || !deck.version.trim() || deck.version.length > 80 ||
      !Array.isArray(deck.words) || deck.words.length > 5000 || !deck.words.length) {
    throw new Error('version と、1〜5,000件の words が必要です。')
  }
  const unique = new Map<string, Prompt>()
  for (const item of deck.words) {
    if (!item || typeof item.text !== 'string' || typeof item.reading !== 'string' ||
        !item.text.trim() || item.text.length > 240 || !item.reading.trim()) {
      throw new Error('各問題に text と reading を指定してください。')
    }
    const text = item.text.trim().normalize('NFC')
    const reading = normalizeReading(item.reading.trim())
    if (unique.has(text)) continue
    const graph = compileRoman(reading, preferences)
    const word = { id: JSON.stringify([deck.version, text, reading, graph.min]), text, reading, min: graph.min, version: deck.version }
    unique.set(text, { word, graph })
  }
  return [...unique.values()]
}
export function randomSet(deck: Prompt[], rng = Math.random) {
  const shuffled = [...deck]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  let n = 0
  const set: Prompt[] = []
  for (const prompt of shuffled) {
    if (n >= TARGET) break
    set.push(prompt)
    n += prompt.word.min
  }
  if (n < TARGET) throw new Error('問題集の最短打鍵数が合計300に届きません。問題を追加してください。')
  return set
}
