export const GAME_VERSION = '0.2.0'
export const SCORE_VERSION = '1'
export const ROMAN_VERSION = '1'
export const TARGET = 300

export const timingBands = ['fast', 'normal', 'slow', 'slower', 'stall'] as const
export type TimingBand = typeof timingBands[number]
export type TimingScale = {
  fast: number; slow: number; slower: number; stall: number
  colors: Record<TimingBand, string>
}
export const timingDefaults: TimingScale = {
  fast: .7, slow: 1.5, slower: 2.5, stall: 4,
  colors: { fast: '#4ab0b0', normal: '#89958d', slow: '#f0b544', slower: '#ed784d', stall: '#d35085' }
}

export type Settings = {
  theme: 'light' | 'dark' | 'system'
  sound: boolean
  preferences: Record<string, string>
  live?: boolean
  timing?: TimingScale
}
export const defaults: Settings = {
  theme: 'light', sound: false, live: true, preferences: { し: 'si', ち: 'ti', つ: 'tu' }
}
export type Word = { id: string; text: string; reading: string; min: number; version: string }
export type Metrics = {
  wpm: number | null; nwpm: number | null; accuracy: number | null
  nAccuracy: number | null; score: number | null
}
export type FocusMark = { time: number; type: 'blur' | 'hidden' | 'pagehide' }
export type Session = Metrics & {
  id: string; date: number; status: 'complete' | 'interrupted'
  reason: 'target' | 'escape' | 'focus' | 'pool'
  elapsed: number | null; n: number; k: number; m: number
  gameVersion: string; scoreVersion: string; romanVersion: string; settings: Settings
  start: number | null; end: number; timeOrigin: number; focus: FocusMark[]
  initial: number | null; firstCorrect: number | null
  rkpm: number | null; nrkpm: number | null
  theoretical: number | null; priorBest: number | null
  historicalWords: number; fallbackWords: number
}
export type WordResult = {
  sessionId: string; wordId: string; order: number; n: number
  switchAt: number; displayAt: number; frameBeforePaint: number | null; followingFrame: number | null
  firstAt: number | null; firstCorrectAt: number | null; lastCorrectAt: number | null
  path: string; k: number; m: number; complete: boolean
  rkpm: number | null; nrkpm: number | null
}
export type KeyInput = {
  key: string; code: string; repeat: boolean
  time: number; handledAt: number
  shift: boolean; ctrl: boolean; alt: boolean; meta: boolean; composing: boolean
}
export type KeyEvent = KeyInput & {
  id: string; sessionId: string; wordId: string | null; order: number | null
  seq: number; type: 'keydown' | 'keyup'; phase: 'countdown' | 'play' | 'finish'
  judgment: 'correct' | 'miss' | 'control' | 'repeat' | null
  position: number | null; candidates: string[]; preferred: string | null
  path: string | null; downId: string | null; input: string | null
}
export type Play = { session: Session; words: Word[]; results: WordResult[]; events: KeyEvent[] }
export type Fastest = { wordId: string; elapsed: number; m: number; sessionId: string; scoreVersion: string }
