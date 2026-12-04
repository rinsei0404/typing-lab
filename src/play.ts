import { RomanInput } from './roman'
import { adjustedTime, internalRate, mean, score, type Adjusted } from './metrics'
import { COMPETITION_RULES_VERSION, GAME_VERSION, ROMAN_VERSION, SCORE_VERSION, TARGET, type FocusMark, type KeyEvent, type KeyInput, type Play, type PracticePlan, type QuestionFilter, type RunRules, type Settings, type WordResult } from './types'
import type { Prompt } from './words'

type Hooks = {
  now: () => number
  show: (prompt: Prompt, result: WordResult, input: RomanInput) => void
}
export class Recorder {
  phase: 'countdown' | 'play' | 'finish' = 'countdown'
  completedN = 0
  completedK = 0
  completedM = 0
  completedWords = 0
  adjusted: Adjusted = { steps: 0, ms: 0, misses: 0 }
  events: KeyEvent[] = []
  results: WordResult[] = []
  focus: FocusMark[] = []
  input: RomanInput | null = null
  reason: Play['session']['reason'] = 'escape'
  endedAt = 0
  private held = new Map<string, KeyEvent>()

  constructor(readonly id: string, readonly date: number, readonly timeOrigin: number,
    readonly settings: Settings, private prompts: Prompt[], private hooks: Hooks, readonly practice: PracticePlan | null = null,
    readonly questions?: QuestionFilter, readonly rules: RunRules = {
      mode: practice ? 'practice' : 'custom', discipline: null, paceTarget: null, sources: [],
      goal: practice ? { unit: 'questions', value: practice.count } : { unit: 'keys', value: TARGET }
    }) {}

  get word() { return this.results.at(-1) }
  get heldCount() { return this.held.size }
  begin() {
    this.phase = 'play'
    this.nextWord()
  }
  private nextWord() {
    const order = this.results.length
    const prompt = this.prompts[order]
    const switchAt = this.hooks.now()
    const row: WordResult = {
      sessionId: this.id, wordId: prompt.word.id, order, n: prompt.word.min,
      switchAt, displayAt: switchAt, frameBeforePaint: null, followingFrame: null,
      firstAt: null, firstAttemptAt: null, firstCorrectAt: null, lastCorrectAt: null, path: '',
      offeredPath: this.practice ? (prompt.preferredPath ?? prompt.graph.display[0]) : null,
      k: 0, m: 0, complete: false, rkpm: null, nrkpm: null
    }
    this.input = new RomanInput(prompt.graph, prompt.preferredPath)
    row.initialDisplay = this.input.display
    this.results.push(row)
    this.hooks.show(prompt, row, this.input)
  }
  stop(reason: Play['session']['reason'], time: number) {
    if (this.phase === 'finish') return
    this.reason = reason
    this.endedAt = time
    this.phase = 'finish'
  }
  markFocus(mark: FocusMark) {
    this.focus.push(mark)
    this.stop('focus', mark.time)
  }
  capture(type: KeyEvent['type'], key: KeyInput) {
    const identity = key.code || key.key
    const down = this.held.get(identity)
    if (this.phase === 'finish' && (type !== 'keyup' || !down)) return null
    const active = this.phase === 'play' ? this.word! : null
    const state = active ? this.input! : null
    const printable = key.key.length === 1 && /^[\x20-\x7E]$/.test(key.key)
      && !key.ctrl && !key.alt && !key.meta && !key.composing
    const normalized = printable ? key.key.toLowerCase() : null
    const seq = this.events.length
    const display = state?.display ?? ''
    const event: KeyEvent = {
      ...key, id: this.id + ':' + seq, sessionId: this.id, seq, type, phase: this.phase,
      wordId: active?.wordId ?? null, order: active?.order ?? null,
      judgment: null, position: state?.path.length ?? null,
      candidates: state?.candidates ?? [], preferred: state ? display.charAt(state.path.length) || null : null,
      path: state?.path ?? null, downId: null, input: normalized
    }
    this.events.push(event)

    if (type === 'keyup') {
      event.downId = down?.id ?? null
      this.held.delete(identity)
      return event
    }

    const repeated = key.repeat || Boolean(down)
    if (!repeated) this.held.set(identity, event)
    if (repeated) {
      event.judgment = 'repeat'
      event.downId = down?.id ?? null
      return event
    }
    if (key.key === 'Escape') {
      event.judgment = 'control'
      this.stop('escape', key.time)
      return event
    }
    if (active) active.firstAt ??= Math.max(key.time, active.displayAt)
    if (!active || !normalized || !state) {
      event.judgment = 'control'
      return event
    }
    active.firstAttemptAt ??= Math.max(key.time, active.displayAt)
    if (!state.push(normalized)) {
      event.judgment = 'miss'
      active.m++
      return event
    }

    event.judgment = 'correct'
    event.path = state.path
    event.normalized = state.normalized
    if (state.display !== display) event.displayTail = state.display.slice(state.path.length)
    const acceptedAt = Math.max(key.time, active.displayAt, active.firstAttemptAt, active.lastCorrectAt ?? 0)
    active.firstCorrectAt ??= acceptedAt
    active.lastCorrectAt = acceptedAt
    active.path = state.path
    active.k++
    if (!state.complete) return event
    active.complete = true
    active.rkpm = internalRate(active.k, active.firstCorrectAt, acceptedAt)
    active.nrkpm = internalRate(active.n, active.firstCorrectAt, acceptedAt)
    this.completedN += active.n
    this.completedK += active.k
    this.completedM += active.m
    this.completedWords++
    this.adjusted.steps += active.n - 1
    this.adjusted.ms += adjustedTime(active) ?? 0
    this.adjusted.misses += active.m
    const { goal } = this.rules
    if ((goal.unit === 'questions' ? this.completedWords : this.completedN) >= goal.value) this.stop('target', acceptedAt)
    else if (this.results.length >= this.prompts.length) this.stop('pool', acceptedAt)
    else this.nextWord()
    return event
  }
  finish(checkpoint?: number): Play {
    const reason = checkpoint === undefined ? this.reason : 'focus'
    const end = checkpoint ?? this.endedAt
    const lastFocus = this.focus.at(-1)?.type
    const kind = checkpoint !== undefined ? 'recovered' : reason === 'escape' ? 'explicit' : reason === 'pool' ? 'pool' : lastFocus === 'pagehide' || lastFocus === 'hidden' ? 'pagehide' : 'focus'
    const start = this.results[0]?.displayAt ?? null
    const lastCorrect = this.results.findLast(w => w.lastCorrectAt !== null)?.lastCorrectAt ?? null
    const elapsed = start !== null && lastCorrect !== null ? Math.max(0, lastCorrect - start) : null
    const k = this.results.reduce((sum, w) => sum + w.k, 0)
    const m = this.results.reduce((sum, w) => sum + w.m, 0)
    return {
      session: {
        ...score(this.completedN, k, m, elapsed, this.practice ? undefined : this.adjusted),
        id: this.id, date: this.date, settings: this.settings, mode: this.rules.mode, practice: this.practice,
        goal: this.rules.goal, discipline: this.rules.discipline, paceTarget: this.rules.paceTarget, sources: this.rules.sources,
        competitionVersion: this.rules.mode === 'competition' ? COMPETITION_RULES_VERSION : null,
        ...(this.questions ? { questions: this.questions } : {}),
        status: reason === 'target' ? 'complete' : 'interrupted', reason,
        ...(reason === 'target' ? {} : { interruption: { kind, at: end, order: this.word?.order ?? null,
          path: this.input?.path ?? '', display: this.input?.display ?? '', normalized: this.input?.normalized ?? null,
          candidates: this.input?.candidates ?? [] } }),
        gameVersion: GAME_VERSION, scoreVersion: this.practice ? null : SCORE_VERSION, romanVersion: ROMAN_VERSION,
        n: this.completedN, k, m, elapsed, start, end, timeOrigin: this.timeOrigin, focus: this.focus,
        initial: mean(this.results.map(w => w.firstAt === null ? null : w.firstAt - w.displayAt)),
        firstCorrect: mean(this.results.map(w => w.firstCorrectAt === null ? null : w.firstCorrectAt - w.displayAt)),
        rkpm: mean(this.results.map(w => w.rkpm)), nrkpm: mean(this.results.map(w => w.nrkpm)),
        theoretical: null, priorBest: null, historicalWords: 0, fallbackWords: 0
      },
      results: this.results, words: this.prompts.slice(0, this.results.length).map(p => p.word), events: this.events
    }
  }
}
