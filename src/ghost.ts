import { adjustedTime, score } from './metrics'
import { RomanInput } from './roman'
import { COMPETITION_RULES_VERSION, competitionCounts, questionModes, ROMAN_VERSION, SCORE_VERSION,
  type Play, type QuestionMode, type Session, type Settings, type WordResult } from './types'
import { prepareDeck, type Prompt } from './words'

export const GHOST_FORMAT = 1
export const GHOST_MAX_BYTES = 262144
export const GHOST_MAX_TIME = 7 * 86400000
export type GhostTiming = { progress: [ms: number, reading: number][]; misses: number[] }
export type GhostWord = GhostTiming & {
  text: string; reading: string; version: string; min: number; units: number
  displayAt: number; firstAttemptAt: number; lastCorrectAt: number; k: number; m: number
}
export type GhostData = {
  version: 1; discipline: QuestionMode; date: number; elapsed: number; score: number
  anwpm: number; nwpm: number; nAccuracy: number; m: number; words: GhostWord[]
}
export type GhostSummary = {
  id: string; name: string; expiresAt: string | null; discipline: QuestionMode; date: number; score: number
  anwpm: number; nAccuracy: number; count: number
}
export type GhostOpponent = { id: string; name: string; origin: 'local' | 'shared'; data: GhostData }
export type MatchOutcome = 'win' | 'loss' | 'draw' | 'forfeit' | 'unscored'
export const raceModeLabels = { word: 'ワード単位レース', cumulative: '累積レース' } as const
export type RaceMode = keyof typeof raceModeLabels
export const raceDisplayLabels = {
  cursor: 'ゴーストカーソル', underline: 'ゴースト下線', miss: '相手のミス演出',
  rounds: 'プレー中のワード別勝敗', bars: '全体進捗バー'
} as const
export type RaceSettings = { mode: RaceMode } & Record<keyof typeof raceDisplayLabels, boolean>
const raceDefaults: RaceSettings = { mode: 'word', cursor: true, underline: true, miss: true, rounds: true, bars: true }
export const isRaceMode = (mode: unknown): mode is RaceMode => mode === 'word' || mode === 'cumulative'
export const validRaceSettings = (value: unknown): value is RaceSettings => object(value) && isRaceMode(value.mode) &&
  Object.keys(raceDisplayLabels).every(key => typeof value[key] === 'boolean')
export function raceSettingsFrom(settings: Settings): RaceSettings {
  if (validRaceSettings(settings.ghostRace)) return settings.ghostRace
  return settings.ghostDetails === false ? { ...raceDefaults, cursor: false, underline: false, miss: false, rounds: false } : raceDefaults
}
export type GhostMatch = { id: string; name: string; origin: GhostOpponent['origin']; rivalScore: number;
  outcome: MatchOutcome; raceMode?: RaceMode }

export function ghostEligible(s: Session) {
  return s.mode === 'competition' && s.status === 'complete' && s.discipline !== null &&
    s.competitionVersion === COMPETITION_RULES_VERSION && s.scoreVersion === SCORE_VERSION &&
    s.romanVersion === ROMAN_VERSION && s.score !== null && s.anwpm !== null && s.nwpm !== null &&
    s.nAccuracy !== null && s.elapsed !== null
}
export function ghostCode(input: string) {
  const code = input.trim().toUpperCase().replaceAll('-','')
  return /^[A-HJ-NP-Z2-9]{12}$/.test(code) ? code : null
}
export function displayGhostCode(code: string) { return code.match(/.{4}/g)?.join('-') ?? code }

export function ghostPrompts(data: GhostData, preferences: Record<string,string> = {}): Prompt[] {
  return data.words.map(word => prepareDeck({version:word.version,words:[{text:word.text,reading:word.reading}]},
    preferences,data.discipline)[0])
}

export function extractGhost(play: Play): GhostData {
  const s = play.session
  if (!ghostEligible(s) || !s.discipline || play.results.length !== competitionCounts[s.discipline])
    throw new Error('ゴーストにできるのは現在の競技方式で完走した記録です。')
  const words = new Map(play.words.map(word => [word.id,word]))
  const start = play.results[0].displayAt
  const at = (value: number) => Math.max(0,value-start)
  const runners = play.results.map(row => {
    const word = words.get(row.wordId)
    if (!word || !row.complete || row.firstAttemptAt === null || row.lastCorrectAt === null)
      throw new Error('ゴーストに必要な問題と時刻がありません。')
    const [prompt] = prepareDeck({version:word.version,words:[word]}, {}, s.discipline!)
    const input = new RomanInput(prompt.graph)
    const ghost: GhostWord = {
      text: word.text, reading: word.reading, version: word.version, min: word.min,
      units: prompt.graph.edges.length - 1, displayAt: at(row.displayAt), firstAttemptAt: at(row.firstAttemptAt),
      lastCorrectAt: at(row.lastCorrectAt), k:row.k,m:row.m, progress:[], misses:[]
    }
    return { ghost,input }
  })
  for (const event of play.events) {
    if (event.type !== 'keydown' || event.phase !== 'play' || event.order === null) continue
    const run = runners[event.order]
    if (!run) throw new Error('打鍵と問題の対応が不正です。')
    const recorded = Math.max(at(event.time),run.ghost.displayAt,run.ghost.firstAttemptAt)
    if (event.judgment === 'miss') run.ghost.misses.push(Math.max(recorded,run.ghost.misses.at(-1) ?? 0))
    if (event.judgment === 'correct') {
      if (!event.input || !run.input.push(event.input)) throw new Error('打鍵の入力経路を再現できません。')
      run.ghost.progress.push([Math.max(recorded,run.ghost.progress.at(-1)?.[0] ?? 0),run.input.readingProgress])
    }
  }
  return validateGhost({ version:GHOST_FORMAT, discipline:s.discipline,date:s.date,elapsed:s.elapsed,score:s.score,
    anwpm:s.anwpm,nwpm:s.nwpm,nAccuracy:s.nAccuracy,m:s.m,words:runners.map(run=>run.ghost) })
}

function object(value: unknown): value is Record<string,unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
const finite = (v: unknown, max = Number.MAX_VALUE): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max
const integer = (v: unknown, max: number): v is number => finite(v,max) && Number.isSafeInteger(v)
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const keys = (o:Record<string,unknown>, names: string[]) => Object.keys(o).length === names.length &&
  names.every(name=>Object.hasOwn(o,name))
const invalid = () => new Error('このゴーストの形式、問題または打鍵時刻に対応していません。')

export function validateGhost(raw: unknown): GhostData {
  if (!object(raw) || !keys(raw,['version','discipline','date','elapsed','score','anwpm','nwpm','nAccuracy','m','words']) ||
      raw.version !== GHOST_FORMAT || !questionModes.includes(raw.discipline as QuestionMode) ||
      !integer(raw.date,253402300799999) || !finite(raw.elapsed,GHOST_MAX_TIME) || raw.elapsed === 0 ||
      !finite(raw.score) || !finite(raw.anwpm) || !finite(raw.nwpm) || !finite(raw.nAccuracy,1) ||
      !integer(raw.m,50000) || !Array.isArray(raw.words) ||
      raw.words.length !== competitionCounts[raw.discipline as QuestionMode]) throw invalid()
  const seen = new Set<string>()
  let priorEnd = 0, misses = 0, events = 0
  for (const [order, word] of raw.words.entries()) {
    if (!object(word) || !keys(word,['text','reading','version','min','units','displayAt','firstAttemptAt','lastCorrectAt','k','m','progress','misses']) ||
        !text(word.text,240) || !text(word.reading,160) || !text(word.version,80) ||
        !integer(word.min,2000) || word.min <= 0 || !integer(word.units,160) || word.units <= 0 ||
        !integer(word.k,50000) || word.k < word.min || !integer(word.m,50000) ||
        !finite(word.displayAt,raw.elapsed) || word.displayAt < priorEnd || (order === 0 && word.displayAt !== 0) ||
        !finite(word.firstAttemptAt,raw.elapsed) || word.firstAttemptAt < word.displayAt || !finite(word.lastCorrectAt,raw.elapsed) ||
        word.firstAttemptAt < priorEnd || word.lastCorrectAt < Math.max(word.displayAt,word.firstAttemptAt) ||
        !Array.isArray(word.progress) || word.progress.length !== word.k ||
        !Array.isArray(word.misses) || word.misses.length !== word.m) throw invalid()
    if (events + word.k + word.m > 50000) throw invalid()
    events += word.k + word.m
    const [prompt] = prepareDeck({version:word.version,words:[word]}, {}, raw.discipline as QuestionMode)
    if (prompt.word.text !== word.text || prompt.word.reading !== word.reading ||
        prompt.word.min !== word.min || prompt.graph.edges.length - 1 !== word.units || seen.has(prompt.word.id)) throw invalid()
    seen.add(prompt.word.id)
    let time = word.firstAttemptAt, position = 0
    for (const point of word.progress) {
      if (!Array.isArray(point) || point.length !== 2 || !finite(point[0],word.lastCorrectAt) || point[0] < time ||
          !integer(point[1],word.units) || point[1] < position) throw invalid()
      time = point[0]; position = point[1]
    }
    if (position !== word.units || time !== word.lastCorrectAt) throw invalid()
    time = word.firstAttemptAt
    for (const miss of word.misses) {
      if (!finite(miss,word.lastCorrectAt) || miss < time) throw invalid()
      time = miss
    }
    if (Math.min(word.progress[0][0],word.misses[0] ?? Infinity) !== word.firstAttemptAt) throw invalid()
    priorEnd = word.lastCorrectAt
    misses += word.m
  }
  if (priorEnd !== raw.elapsed || misses !== raw.m) throw invalid()
  return raw as unknown as GhostData
}

// PostgreSQL can round derived float8 JSON fields to 15 significant digits.
// For the seven-day limit this changes the timestamp by less than one nanosecond.
const storageRoundingMs = 0.000001
function matchesStoredTime(value: unknown, recorded: number) {
  return finite(value,GHOST_MAX_TIME) && Math.abs(value-recorded) <= storageRoundingMs
}

export function validateSharedGhost(raw: unknown): GhostData {
  if (!object(raw) || !finite(raw.elapsed,GHOST_MAX_TIME) || raw.elapsed === 0 ||
      !Array.isArray(raw.words) || raw.words.length > competitionCounts.words) throw invalid()
  let priorEnd = 0
  const words = raw.words.map((word,index)=>{
    if (!object(word) || !Array.isArray(word.progress) || !Array.isArray(word.misses) ||
        !finite(word.displayAt,GHOST_MAX_TIME) || (index === 0 && word.displayAt !== 0)) throw invalid()
    const firstPoint = word.progress[0]
    const lastPoint = word.progress.at(-1)
    const firstMiss = word.misses.length ? word.misses[0] : Infinity
    if (!Array.isArray(firstPoint) || !finite(firstPoint[0],GHOST_MAX_TIME) ||
        !Array.isArray(lastPoint) || !finite(lastPoint[0],GHOST_MAX_TIME) ||
        (word.misses.length > 0 && !finite(firstMiss,GHOST_MAX_TIME))) throw invalid()
    const firstAttemptAt = Math.min(firstPoint[0],firstMiss)
    const lastCorrectAt = lastPoint[0]
    if (firstAttemptAt < priorEnd || !matchesStoredTime(word.firstAttemptAt,firstAttemptAt) ||
        !matchesStoredTime(word.lastCorrectAt,lastCorrectAt)) throw invalid()
    const displayAt = Math.max(priorEnd,Math.min(word.displayAt,firstAttemptAt))
    if (!matchesStoredTime(word.displayAt,displayAt)) throw invalid()
    priorEnd = lastCorrectAt
    return {...word,displayAt,firstAttemptAt,lastCorrectAt}
  })
  if (!matchesStoredTime(raw.elapsed,priorEnd)) throw invalid()
  return validateGhost({...raw,elapsed:priorEnd,words})
}

export function validateGhostSummary(raw: unknown): GhostSummary {
  if (!object(raw) || !text(raw.id,200) || !text(raw.name,80) ||
      (raw.expiresAt !== null && (!text(raw.expiresAt,60) || !Number.isFinite(Date.parse(raw.expiresAt)))) ||
      !questionModes.includes(raw.discipline as QuestionMode) || raw.count !== competitionCounts[raw.discipline as QuestionMode] ||
      !integer(raw.date,253402300799999) || !finite(raw.score) || !finite(raw.anwpm) || !finite(raw.nAccuracy,1)) throw invalid()
  return {id:raw.id,name:raw.name,expiresAt:raw.expiresAt,discipline:raw.discipline,date:raw.date,
    score:raw.score,anwpm:raw.anwpm,nAccuracy:raw.nAccuracy,count:raw.count} as GhostSummary
}
export function validGhostOpponent(raw: unknown): raw is GhostOpponent {
  if (!object(raw) || !keys(raw,['id','name','origin','data']) || !text(raw.id,220) ||
      !text(raw.name,80) || (raw.origin !== 'local' && raw.origin !== 'shared')) return false
  try { validateGhost(raw.data); return true } catch { return false }
}

export const compareScore = (left: number|null, right: number|null) =>
  left === null || right === null ? null : Math.sign(Number(left.toFixed(2))-Number(right.toFixed(2)))
export function matchOutcome(s: Session, data: GhostData): MatchOutcome {
  if (s.status !== 'complete') return 'forfeit'
  const cmp = compareScore(s.score,data.score)
  return cmp === null ? 'unscored' : cmp > 0 ? 'win' : cmp < 0 ? 'loss' : 'draw'
}
export function wordScore(word: Pick<WordResult,'complete'|'firstAttemptAt'|'lastCorrectAt'|'displayAt'|'n'|'k'|'m'>) {
  const ms = adjustedTime(word)
  return score(word.n,word.k,word.m,word.lastCorrectAt === null ? null : word.lastCorrectAt-word.displayAt,
    ms === null ? undefined : {steps:word.n-1,ms,misses:word.m})
}

export type RoundOutcome = 'win' | 'loss' | 'draw'
export function roundResult(row: Pick<WordResult,'complete'|'displayAt'|'lastCorrectAt'>, word: GhostWord) {
  if (!row.complete || row.lastCorrectAt === null) return null
  const own = Math.round(row.lastCorrectAt-row.displayAt)
  const rival = Math.round(word.lastCorrectAt-word.displayAt)
  const gap = own-rival
  const outcome: RoundOutcome = gap < 0 ? 'win' : gap > 0 ? 'loss' : 'draw'
  return { own, rival, gap, outcome }
}

export function roundSummary(rounds: readonly (ReturnType<typeof roundResult>)[]) {
  const count = { win: 0, loss: 0, draw: 0 }
  let streak = 0, maxWin = 0, maxLoss = 0
  for (const round of rounds) {
    if (!round) continue
    count[round.outcome]++
    streak = round.outcome === 'win' ? Math.max(0, streak) + 1 :
      round.outcome === 'loss' ? Math.min(0, streak) - 1 : 0
    maxWin = Math.max(maxWin, streak)
    maxLoss = Math.max(maxLoss, -streak)
  }
  return { ...count, streak: Math.max(0, streak), maxWin, maxLoss }
}

const missFlashMs = 220
export function wordRaceClock(word: GhostWord) {
  const { displayAt, lastCorrectAt, progress, misses } = word
  let point = 0, miss = 0
  // The caller starts a fresh clock for every displayed word.
  return (ms: number) => {
    while (point < progress.length && progress[point][0]-displayAt <= ms) point++
    while (miss < misses.length && misses[miss]-displayAt <= ms) miss++
    const reading = point ? progress[point-1][1] : 0
    return { reading, finished: ms >= lastCorrectAt-displayAt,
      missed: miss > 0 && ms-(misses[miss-1]-displayAt) < missFlashMs }
  }
}

export function raceClock(data: GhostData) {
  let order = 0, point = 0, miss = 0, lastMiss = -Infinity, scoreSoFar: number | null = null
  const adjusted = {steps:0,ms:0,misses:0}
  let n = 0, k = 0
  return (ms: number) => {
    // The caller supplies monotonically increasing frames from one race.
    while (order < data.words.length && data.words[order].lastCorrectAt <= ms) {
      const word = data.words[order]
      lastMiss = word.misses.at(-1) ?? -Infinity
      n += word.min; k += word.k
      adjusted.steps += word.min - 1
      adjusted.ms += adjustedTime({...word,complete:true}) ?? 0
      adjusted.misses += word.m
      scoreSoFar = score(n,k,adjusted.misses,word.lastCorrectAt,adjusted).score
      order++; point = 0; miss = 0
    }
    if (order === data.words.length)
      return {order, reading:data.words[order-1].units, part:1, total:1, active:false, score:data.score, missed:ms-lastMiss<missFlashMs}
    const word = data.words[order]
    const active = ms >= word.displayAt
    if (active) {
      while (point < word.progress.length && word.progress[point][0] <= ms) point++
      while (miss < word.misses.length && word.misses[miss] <= ms) lastMiss = word.misses[miss++]
    }
    const reading = point ? word.progress[point-1][1] : 0
    const part = reading/word.units
    return {order,reading,part,total:(order+part)/data.words.length,active,score:scoreSoFar,
      missed:miss>0 && ms-lastMiss<missFlashMs}
  }
}
