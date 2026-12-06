import { COMPETITION_RULES_VERSION, competitionCounts, playModes, questionModes, SCORE_VERSION, type Play, type QuestionMode, type Settings } from './types'
import { validTiming } from './replay'
import { validPlan } from './practice'
import { defaultDecks, prepareDeck, validQuestions } from './words'
import { validPaceTarget } from './pace'
import { ghostPrompts, isRaceMode, matchOutcome, validGhostOpponent, validRaceSettings } from './ghost'
export const BACKUP_FORMAT = 'typing-lab'
export const BACKUP_VERSION = 3
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0
const int = (x: unknown): x is number => finite(x) && Number.isSafeInteger(x)
const nullable = (x: unknown) => x === null || finite(x)
const str = (x: unknown): x is string => typeof x === 'string'
const text = (x: unknown): x is string => str(x) && x.length > 0
const bool = (x: unknown) => typeof x === 'boolean'
const oneOf = (x: unknown, allowed: readonly unknown[]) => allowed.includes(x)
const fields = (x: Record<string, unknown>, names: string, check: (v: unknown) => boolean) =>
  names.split(' ').every(name => check(x[name]))
const unique = <T>(items: T[]) => new Set(items).size === items.length
const sound = (x: unknown) => object(x) && bool(x.enabled) && finite(x.volume) && Number(x.volume) <= 1
const settings = (x: unknown): x is Settings => object(x) && sound(x.correctSound) && sound(x.missSound) &&
  int(x.countdown) && Number(x.countdown) <= 5 &&
  oneOf(x.theme, ['light', 'dark', 'system']) && object(x.preferences) && Object.values(x.preferences).every(str) &&
  (x.live === undefined || bool(x.live)) && (x.ghostDetails === undefined || bool(x.ghostDetails)) &&
  (x.ghostRace === undefined || validRaceSettings(x.ghostRace)) && (x.timing === undefined || validTiming(x.timing))

const standardIds: Partial<Record<QuestionMode, Set<string>>> = {}

export function validPlay(raw: unknown): raw is Play {
  if (!object(raw) || !object(raw.session) || !Array.isArray(raw.words) ||
      !Array.isArray(raw.results) || !Array.isArray(raw.events)) return false
  const s = raw.session
  if (!fields(s, 'id gameVersion romanVersion', text) || !settings(s.settings) ||
      !oneOf(s.mode, playModes) || !object(s.goal) || !oneOf(s.goal.unit, ['keys', 'questions']) ||
      !int(s.goal.value) || s.goal.value < 1 ||
      !(s.paceTarget === null || validPaceTarget(s.paceTarget)) ||
      !Array.isArray(s.sources) || !s.sources.every(d => object(d) && oneOf(d.mode, questionModes) && text(d.version) && bool(d.standard)) ||
      !unique(s.sources.map(d => d.mode)) ||
      (s.questions !== undefined && !validQuestions(s.questions)) ||
      (s.mode !== 'practice' ? s.scoreVersion !== SCORE_VERSION || s.practice !== null :
        s.scoreVersion !== null || !validPlan(s.practice) ||
        ['score', 'anwpm', 'priorBest', 'theoretical'].some(field => s[field] !== null) ||
        s.historicalWords !== 0 || s.fallbackWords !== 0 || s.paceTarget !== null) ||
      !oneOf(s.status, ['complete', 'interrupted']) ||
      !oneOf(s.reason, ['target', 'escape', 'focus', 'pool']) ||
      (s.interruption !== undefined && (!object(s.interruption) || s.status !== 'interrupted' || s.interruption.at !== s.end ||
        !oneOf(s.interruption.kind, ['explicit','focus','pagehide','recovered','pool']) ||
        (s.interruption.order !== null && !int(s.interruption.order)) ||
        !fields(s.interruption,'path display',str) || !nullable(s.interruption.normalized) ||
        !Array.isArray(s.interruption.candidates) || !s.interruption.candidates.every(str))) ||
      !fields(s, 'date end timeOrigin', finite) || !fields(s, 'n k m historicalWords fallbackWords', int) ||
      !fields(s, 'elapsed start wpm nwpm anwpm accuracy nAccuracy score initial firstCorrect rkpm nrkpm theoretical priorBest', nullable) ||
      !Array.isArray(s.focus) || !s.focus.every(x => object(x) && finite(x.time) && oneOf(x.type, ['blur', 'hidden', 'pagehide']))) return false
  const questions = validQuestions(s.questions) ? s.questions : undefined
  const sources = s.sources
  let officialIds: Set<string> | undefined
  if (s.mode === 'competition') {
    const discipline = s.discipline as QuestionMode
    if (!questionModes.includes(discipline) || s.competitionVersion !== COMPETITION_RULES_VERSION ||
        s.goal.unit !== 'questions' || s.goal.value !== competitionCounts[discipline] ||
        questions?.modes.length !== 1 || questions.modes[0] !== discipline || questions.length !== null ||
        s.sources.length !== 1 || s.sources[0].mode !== discipline || s.sources[0].standard !== true ||
        !text(s.sources[0].version)) return false
    if (s.sources[0].version === defaultDecks[discipline].version) officialIds = standardIds[discipline] ??= new Set(prepareDeck(defaultDecks[discipline], {}, discipline).map(p => p.word.id))
  } else if (s.mode === 'ghost') {
    const opponent = raw.opponent
    if (!validGhostOpponent(opponent) || !object(s.ghost) || s.discipline !== opponent.data.discipline ||
        s.competitionVersion !== null || s.paceTarget !== null || s.priorBest !== null || s.theoretical !== null ||
        s.historicalWords !== 0 || s.fallbackWords !== 0 || s.goal.unit !== 'questions' || s.goal.value !== opponent.data.words.length ||
        (s.ghost.raceMode !== undefined && !isRaceMode(s.ghost.raceMode)) ||
        s.ghost.id !== opponent.id || s.ghost.name !== opponent.name || s.ghost.origin !== opponent.origin ||
        s.ghost.rivalScore !== opponent.data.score || s.ghost.outcome !== matchOutcome(s as unknown as Play['session'],opponent.data)) return false
    const prompts = ghostPrompts(opponent.data)
    if (raw.results.length > prompts.length || raw.results.some((row,i)=>!object(row) || row.wordId !== prompts[i].word.id)) return false
    officialIds = new Set(prompts.map(prompt=>prompt.word.id))
  } else if (s.discipline !== null || s.competitionVersion !== null || s.priorBest !== null || s.theoretical !== null ||
      (s.mode === 'practice' ? s.goal.unit !== 'questions' || s.goal.value !== (s.practice as { count: number }).count :
        s.goal.unit !== 'keys')) return false
  if (s.mode !== 'ghost' && (s.ghost !== undefined || raw.opponent !== undefined)) return false
  if (!raw.words.every(x => {
    if (!object(x) || !fields(x, 'id text reading version', text) || !int(x.min) || x.min <= 0) return false
    const mode = x.questionMode as QuestionMode | undefined
    if (mode !== undefined && !questionModes.includes(mode)) return false
    if (officialIds && (x.id !== JSON.stringify([x.version, x.text, x.reading, x.min, mode]) || !officialIds.has(x.id as string))) return false
    if (s.mode === 'competition' && !officialIds) {
      try {
        if (prepareDeck({version:x.version,words:[x]}, {}, mode)[0].word.id !== x.id) return false
      } catch { return false }
    }
    if (!questions) return true
    if (sources.length && !sources.some(d => d.mode === mode && d.version === x.version)) return false
    const length = Array.from(String(x.text)).length
    return mode !== undefined && questions.modes.includes(mode) &&
      (!questions.length || (length >= questions.length.min && length <= questions.length.max))
  })) return false
  const words = new Map<string, number>(raw.words.map(w => [w.id, w.min]))
  if (words.size !== raw.words.length || raw.results.length !== words.size) return false
  const rows = raw.results
  if (!rows.every((x, i) => object(x) && x.sessionId === s.id && x.order === i && str(x.wordId) &&
      words.has(x.wordId) && x.n === words.get(x.wordId) && fields(x, 'switchAt displayAt', finite) &&
      fields(x, 'firstAt firstAttemptAt firstCorrectAt lastCorrectAt frameBeforePaint followingFrame rkpm nrkpm', nullable) &&
      (s.mode === 'practice' ? text(x.offeredPath) : x.offeredPath === null) &&
      (x.initialDisplay === undefined || text(x.initialDisplay)) &&
      str(x.path) && int(x.k) && x.k === x.path.length && int(x.m) && bool(x.complete))) return false
  if (!unique(rows.map(r => r.wordId))) return false
  if (s.n !== rows.reduce((sum, w) => sum + (w.complete ? w.n : 0), 0) ||
      s.k !== rows.reduce((sum, w) => sum + w.k, 0) || s.m !== rows.reduce((sum, w) => sum + w.m, 0)) return false
  const goal = s.goal.unit === 'questions' ? raw.results.length === s.goal.value : Number(s.n) >= s.goal.value
  if ((s.status === 'complete') !== (s.reason === 'target') ||
      (s.status === 'complete' && !goal) ||
      (s.status === 'complete' && !rows.every(w => w.complete))) return false
  const ids = new Set<string>()
  let k = 0
  let m = 0
  for (const [i, x] of raw.events.entries()) {
    if (!object(x) || x.sessionId !== s.id || !text(x.id) || ids.has(x.id) || x.seq !== i ||
        !oneOf(x.type, ['keydown', 'keyup']) || !oneOf(x.phase, ['countdown', 'play', 'finish']) ||
        !fields(x, 'key code', str) || !fields(x, 'repeat shift ctrl alt meta composing', bool) ||
        !fields(x, 'time handledAt', finite) || !fields(x, 'path input preferred', v => v === null || str(v)) ||
        !Array.isArray(x.candidates) || !x.candidates.every(str) ||
        !(x.position === null || int(x.position)) ||
        !(x.downId === null || (text(x.downId) && ids.has(x.downId))) ||
        !(x.displayTail === undefined || (x.judgment === 'correct' && str(x.displayTail))) ||
        !(x.normalized === undefined || (x.judgment === 'correct' && int(x.normalized) && int(x.order) && x.normalized < (rows[x.order]?.n ?? 0))) ||
        (x.type === 'keyup' ? x.judgment !== null : !oneOf(x.judgment, ['correct', 'miss', 'control', 'repeat']))) return false
    if (x.order === null ? x.wordId !== null : !int(x.order) || rows[x.order]?.wordId !== x.wordId) return false
    if (x.judgment === 'correct') k++
    if (x.judgment === 'miss') m++
    ids.add(x.id)
  }
  return k === s.k && m === s.m
}
export function parseBackup(json: string) {
  const raw: unknown = JSON.parse(json)
  if (!object(raw) || raw.format !== BACKUP_FORMAT || raw.version !== BACKUP_VERSION || !Array.isArray(raw.plays))
    throw new Error('Typing Lab v0.4〜v0.6 のバックアップ（形式 v3）を選んでください。')
  const plays: Play[] = []
  const races = raw.ghostPlays === undefined ? [] : raw.ghostPlays
  if (!Array.isArray(races)) throw new Error('ゴースト対戦バックアップが不正です。')
  const combined = [...raw.plays,...races]
  for (const [index, play] of combined.entries()) {
    if (!validPlay(play) || (index >= raw.plays.length) !== (play.session.mode === 'ghost')) throw new Error('プレー ' + (index + 1) + ' のデータ形式または参照が不正です。')
    plays.push(play)
  }
  if (!unique(plays.map(p => p.session.id))) throw new Error('ファイル内でプレーIDが重複しています。')
  return plays
}
export function singlePlayBackup(play: Play) {
  return JSON.stringify({format:BACKUP_FORMAT,version:BACKUP_VERSION,plays:play.session.mode==='ghost' ? [] : [play],
    ...(play.session.mode==='ghost' ? {ghostPlays:[play]} : {})})
}
export function csv(rows: Record<string, unknown>[]) {
  if (!rows.length) return '\uFEFF'
  const columns = Object.keys(rows[0])
  const escape = (x: unknown) => {
    let value = x == null ? '' : String(x)
    if (typeof x === 'string' && /^[\s]*[=+\-@\t\r\n]/.test(value)) value = "'" + value
    return '"' + value.replace(/"/g, '""') + '"'
  }
  return '\uFEFF' + [columns.map(escape).join(','), ...rows.map(row => columns.map(key => escape(row[key])).join(','))].join('\r\n')
}
