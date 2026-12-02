import words from '../data/words.json'
import simple from '../data/simple.json'
import short from '../data/short.json'
import long from '../data/long.json'
import { compileRoman, normalizeReading, type RomanGraph } from './roman'
import { questionModes, TARGET, type Goal, type QuestionFilter, type QuestionMode, type Word } from './types'

export type Prompt = { word: Word; graph: RomanGraph; preferredPath?: string }
type Deck = { version: string; words: { text: string; reading: string }[] }
export type Decks = Record<QuestionMode, Deck>
export const defaultDecks: Decks = { words, simple, short, long }
export const defaultQuestions: QuestionFilter = { modes: [...questionModes], length: null }
export const modeLabels: Record<QuestionMode, string> = { words: '単語', simple: '単文', short: '短文', long: '長文' }
export const MAX_TEXT_LENGTH = 240
export function validQuestions(value: unknown): value is QuestionFilter {
  if (!value || typeof value !== 'object') return false
  const { modes, length } = value as QuestionFilter
  return Array.isArray(modes) && modes.length > 0 && modes.every(mode => questionModes.includes(mode)) &&
    new Set(modes).size === modes.length && (length === null || (!!length && Number.isInteger(length.min) &&
      Number.isInteger(length.max) && length.min >= 1 && length.min <= length.max && length.max <= MAX_TEXT_LENGTH))
}
export function filterDeck(deck: Prompt[], filter: QuestionFilter) {
  if (!validQuestions(filter)) return []
  const used = new Set<string>()
  return deck.filter(({ word }) => {
    if (!word.questionMode || !filter.modes.includes(word.questionMode) || used.has(word.text)) return false
    if (filter.length) {
      const count = Array.from(word.text).length
      if (count < filter.length.min || count > filter.length.max) return false
    }
    used.add(word.text)
    return true
  })
}
export function prepareDecks(decks: Record<QuestionMode, unknown>, preferences: Record<string, string>) {
  return questionModes.flatMap(mode => prepareDeck(decks[mode], preferences, mode))
}
export function prepareDeck(raw: unknown, preferences: Record<string, string>, questionMode?: QuestionMode): Prompt[] {
  if (!raw || typeof raw !== 'object') throw new Error('問題集の形式が違います。')
  const deck = raw as { version?: unknown; words?: unknown }
  if (typeof deck.version !== 'string' || !deck.version.trim() || deck.version.length > 80 ||
      !Array.isArray(deck.words) || deck.words.length > 5000 || !deck.words.length) {
    throw new Error('version と、1〜5,000件の words が必要です。')
  }
  const unique = new Map<string, Prompt>()
  for (const [index, item] of deck.words.entries()) {
    if (!item || typeof item.text !== 'string' || typeof item.reading !== 'string' ||
        !item.text.trim() || item.text.length > MAX_TEXT_LENGTH || !item.reading.trim()) {
      throw new Error('問題 ' + (index + 1) + ' の text（240コード単位以下）または reading が不正です。')
    }
    const text = item.text.trim().normalize('NFC')
    const reading = normalizeReading(item.reading.trim())
    if (unique.has(text)) continue
    let graph
    try { graph = compileRoman(reading, preferences) } catch (error) {
      throw new Error('問題 ' + (index + 1) + ' · ' + (error instanceof Error ? error.message : String(error)))
    }
    const id = JSON.stringify([deck.version, text, reading, graph.min, ...(questionMode ? [questionMode] : [])])
    const word = { id, text, reading, min: graph.min, version: deck.version, ...(questionMode ? { questionMode } : {}) }
    unique.set(text, { word, graph })
  }
  return [...unique.values()]
}
export function randomSet(deck: Prompt[], rng = Math.random, goal: Goal = { unit: 'keys', value: TARGET }) {
  if (!Number.isSafeInteger(goal.value) || goal.value < 1) throw new Error('終了条件は正の整数で指定してください。')
  const shuffled = [...deck]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  if (goal.unit === 'questions') {
    if (shuffled.length < goal.value) throw new Error('出題には異なる問題が ' + goal.value + ' 問必要です。')
    return shuffled.slice(0, goal.value)
  }
  let n = 0
  const set: Prompt[] = []
  for (const prompt of shuffled) {
    if (n >= goal.value) break
    set.push(prompt)
    n += prompt.word.min
  }
  if (n < goal.value) throw new Error('出題条件内の最短打鍵数が合計 ' + goal.value + ' に届きません。')
  return set
}
