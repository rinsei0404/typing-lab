import type { GhostMatch, GhostOpponent, RaceSettings } from './ghost'

export const GAME_VERSION = '0.6.2.1'
export const SCORE_VERSION = '2'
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

export const playModes = ['competition', 'custom', 'practice', 'ghost'] as const
export type PlayMode = typeof playModes[number]
export type AnalysisScope = PlayMode | 'measured' | 'withGhost'
export const isMeasuredMode = (mode: PlayMode) => mode === 'competition' || mode === 'custom'
export const questionModes = ['words', 'simple', 'short', 'long'] as const
export type QuestionMode = typeof questionModes[number]
export const competitionCounts: Record<QuestionMode, number> = { words: 30, simple: 15, short: 10, long: 2 }
export const COMPETITION_RULES_VERSION = '1'
export type QuestionFilter = { modes: QuestionMode[]; length: { min: number; max: number } | null }
export type Goal = { unit: 'keys' | 'questions'; value: number }
export type RunRules = {
  mode: PlayMode; discipline: QuestionMode | null; goal: Goal; paceTarget: number | null
  sources: { mode: QuestionMode; version: string; standard: boolean }[]
}
export type PracticeStyle = 'focus' | 'combined' | 'applied'
export type PracticePlan = { targets: string[]; style: PracticeStyle; count: number; density: number }
export type TapSound = { enabled: boolean; volume: number }
export type Settings = {
  theme: 'light' | 'dark' | 'system'
  correctSound: TapSound
  missSound: TapSound
  countdown: number
  preferences: Record<string, string>
  live?: boolean
  ghostDetails?: boolean
  ghostRace?: RaceSettings
  timing?: TimingScale
}
export const defaults: Settings = {
  theme: 'light', correctSound: { enabled: false, volume: .3 }, missSound: { enabled: true, volume: .3 },
  countdown: 3, live: true, preferences: { し: 'si', ち: 'ti', つ: 'tu' }
}
export type Word = { id: string; text: string; reading: string; min: number; version: string; questionMode?: QuestionMode }
export type Metrics = {
  wpm: number | null; nwpm: number | null; anwpm: number | null; accuracy: number | null
  nAccuracy: number | null; score: number | null
}
export type FocusMark = { time: number; type: 'blur' | 'hidden' | 'pagehide' }
export type PlayStatus = 'all' | 'complete' | 'interrupted'
export type Interruption = { kind: 'explicit' | 'focus' | 'pagehide' | 'recovered' | 'pool'; at: number;
  order: number | null; path: string; display: string; normalized: number | null; candidates: string[] }
export type Session = Metrics & {
  id: string; date: number; status: 'complete' | 'interrupted'; mode: PlayMode; practice: PracticePlan | null
  questions?: QuestionFilter
  discipline: QuestionMode | null
  goal: Goal
  competitionVersion: string | null
  sources: RunRules['sources']
  paceTarget: number | null
  reason: 'target' | 'escape' | 'focus' | 'pool'
  interruption?: Interruption
  ghost?: GhostMatch
  elapsed: number | null; n: number; k: number; m: number
  gameVersion: string; scoreVersion: string | null; romanVersion: string; settings: Settings
  start: number | null; end: number; timeOrigin: number; focus: FocusMark[]
  initial: number | null; firstCorrect: number | null
  rkpm: number | null; nrkpm: number | null
  theoretical: number | null; priorBest: number | null
  historicalWords: number; fallbackWords: number
}
export type WordResult = {
  sessionId: string; wordId: string; order: number; n: number
  switchAt: number; displayAt: number; frameBeforePaint: number | null; followingFrame: number | null
  firstAt: number | null; firstAttemptAt: number | null; firstCorrectAt: number | null; lastCorrectAt: number | null
  offeredPath: string | null; path: string; k: number; m: number; complete: boolean
  initialDisplay?: string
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
  displayTail?: string; normalized?: number
}
export type Play = { session: Session; words: Word[]; results: WordResult[]; events: KeyEvent[]; opponent?: GhostOpponent }
export type Fastest = { wordId: string; elapsed: number; m: number; sessionId: string; scoreVersion: string }
