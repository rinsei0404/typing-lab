import { adjustedTime, score } from './metrics'
import { COMPETITION_RULES_VERSION, defaults, questionModes, SCORE_VERSION, type AnalysisScope, type Play, type QuestionMode, type Session, type Settings, type Word, type WordResult, type KeyEvent, type Fastest } from './types'

export const DB_NAME = 'typing-lab-v04'
export const DB_VERSION = 4
const playStores = ['sessions', 'words', 'results', 'events', 'fastest']
let opened: Promise<IDBDatabase> | undefined

export function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
export function transactionDone(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('保存処理が中断されました。'))
  })
}
function createSchema(db: IDBDatabase) {
  const sessions = db.createObjectStore('sessions', { keyPath: 'id' })
  sessions.createIndex('date', 'date')
  sessions.createIndex('modeDate', ['mode', 'date'])
  sessions.createIndex('best', ['discipline', 'competitionVersion', 'status', 'scoreVersion', 'score'])
  db.createObjectStore('words', { keyPath: 'id' })
  db.createObjectStore('results', { keyPath: ['sessionId', 'order'] }).createIndex('session', 'sessionId')
  db.createObjectStore('events', { keyPath: ['sessionId', 'seq'] }).createIndex('session', 'sessionId')
  db.createObjectStore('prefs')
  db.createObjectStore('fastest', { keyPath: ['scoreVersion', 'wordId'] })
}
export function openDB() {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, DB_VERSION)
    open.onupgradeneeded = event => { if (!event.oldVersion) createSchema(open.result) }
    open.onsuccess = () => {
      open.result.onversionchange = () => { open.result.close(); opened = undefined }
      resolve(open.result)
    }
    open.onerror = () => { opened = undefined; reject(open.error) }
    open.onblocked = () => { opened = undefined; reject(new Error('別のタブを閉じて再読み込みしてください。')) }
  })
  return opened
}
export async function pref<T>(key: string, fallback: T): Promise<T> {
  const db = await openDB()
  return (await request(db.transaction('prefs').objectStore('prefs').get(key))) ?? fallback
}
export async function savePref(key: string, value: unknown) {
  const db = await openDB()
  const tx = db.transaction('prefs', 'readwrite')
  const done = transactionDone(tx)
  tx.objectStore('prefs').put(value, key)
  await done
}
export const settingsFromDB = () => pref<Settings>('settings', defaults)
export function fastestFor(w: WordResult, scoreVersion: string): Fastest | null {
  const elapsed = adjustedTime(w)
  return elapsed === null ? null : { wordId: w.wordId, elapsed, m: w.m, sessionId: w.sessionId, scoreVersion }
}
export function better(a: Fastest, b?: Fastest) {
  return !b || a.elapsed < b.elapsed || (a.elapsed === b.elapsed && a.m < b.m)
}
export async function topScore(store: IDBObjectStore, discipline: QuestionMode, version = SCORE_VERSION) {
  const prefix = [discipline, COMPETITION_RULES_VERSION, 'complete', version]
  const range = IDBKeyRange.bound([...prefix, 0], [...prefix, Number.MAX_VALUE])
  const cursor = await request(store.index('best').openCursor(range, 'prev'))
  return (cursor?.value as Session | undefined)?.score ?? null
}
async function persist(tx: IDBTransaction, play: Play, calculate: boolean) {
  const session = { ...play.session }
  const fastest = tx.objectStore('fastest')
  const version = session.mode === 'competition' && session.discipline ? session.scoreVersion : null
  const prior = version ? await Promise.all(play.results.map(w => request<Fastest | undefined>(fastest.get([version, w.wordId])))) : []
  if (calculate && version) {
    session.priorBest = await topScore(tx.objectStore('sessions'), session.discipline!, version)
    if (session.status === 'complete') {
      let elapsed = 0
      let miss = 0
      let usable = true
      for (const [i, row] of play.results.entries()) {
        const base = prior[i] ?? fastestFor(row, version)
        if (!base) { usable = false; continue }
        session.historicalWords += Number(Boolean(prior[i]))
        session.fallbackWords += Number(!prior[i])
        elapsed += base.elapsed
        miss += base.m
      }
      if (usable) session.theoretical = score(session.n, 0, miss, null,
        { steps: session.n - play.results.length, ms: elapsed, misses: miss }).score
    }
  }
  tx.objectStore('sessions').add(session)
  for (const w of play.words) tx.objectStore('words').put(w)
  for (const row of play.results) tx.objectStore('results').add(row)
  for (const event of play.events) tx.objectStore('events').add(event)
  if (version) for (const [i, row] of play.results.entries()) {
    const candidate = fastestFor(row, version)
    if (candidate && better(candidate, prior[i])) fastest.put(candidate)
  }
  return session
}
export async function savePlay(play: Play) {
  const db = await openDB()
  const tx = db.transaction(playStores, 'readwrite')
  const done = transactionDone(tx)
  const saved = persist(tx, play, true)
  const [session] = await Promise.all([saved, done])
  return session
}
function selectSessions(store: IDBObjectStore, from: number, to: number, mode?: AnalysisScope) {
  return mode && mode !== 'measured' ? store.index('modeDate').getAll(IDBKeyRange.bound([mode, from], [mode, to])) :
    store.index('date').getAll(IDBKeyRange.bound(from, to))
}
export async function sessionsIn(from = 0, to = Number.MAX_SAFE_INTEGER, mode?: AnalysisScope) {
  const db = await openDB()
  const sessions = await request<Session[]>(selectSessions(db.transaction('sessions').objectStore('sessions'), from, to, mode))
  return mode === 'measured' ? sessions.filter(s => s.mode !== 'practice') : sessions
}
const readStores = ['words', 'results', 'events']

export async function getPlay(session: Session) {
  const db = await openDB()
  return readPlay(db.transaction(readStores), session)
}

export async function getSession(id: string) {
  const db = await openDB()
  return request<Session | undefined>(db.transaction('sessions').objectStore('sessions').get(id))
}

export async function localCloudPage(offset: number) {
  const db = await openDB()
  const store = db.transaction('sessions').objectStore('sessions')
  const result = new Promise<Session[]>((resolve, reject) => {
    const pages: Session[] = []
    const rows = store.index('date').openCursor(null, 'prev')
    let skip = offset
    rows.onerror = () => reject(rows.error)
    rows.onsuccess = () => {
      const row = rows.result
      if (!row || pages.length === 25) { resolve(pages); return }
      if (skip) { row.advance(skip); skip = 0; return }
      pages.push(row.value)
      row.continue()
    }
  })
  const [rows, total] = await Promise.all([result, request(store.count())])
  return { rows, total }
}

async function readPlay(tx: IDBTransaction, session: Session) {
  const [results, events] = await Promise.all([
    request<WordResult[]>(tx.objectStore('results').index('session').getAll(session.id)),
    request<KeyEvent[]>(tx.objectStore('events').index('session').getAll(session.id))
  ])
  const words = await Promise.all(results.map(r => request<Word>(tx.objectStore('words').get(r.wordId))))
  return { session, results, events, words }
}
export async function visitPlays(from: number, to: number, visit: (p: Play, index: number) => void, mode?: AnalysisScope) {
  const db = await openDB()
  const tx = db.transaction(['sessions', ...readStores])
  const sessions = await request<Session[]>(selectSessions(tx.objectStore('sessions'), from, to, mode))
  for (const [i, session] of sessions.entries()) if (mode !== 'measured' || session.mode !== 'practice')
    visit(await readPlay(tx, session), i)
}
export async function clearRecords() {
  const db = await openDB()
  const tx = db.transaction(playStores, 'readwrite')
  const done = transactionDone(tx)
  playStores.forEach(name => tx.objectStore(name).clear())
  await done
}
export async function restorePlays(plays: Play[]) {
  const db = await openDB()
  const tx = db.transaction(playStores, 'readwrite')
  const done = transactionDone(tx)
  const write = async () => {
    let imported = 0
    const words = tx.objectStore('words')
    const sessions = tx.objectStore('sessions')
    try {
      for (const play of plays) {
        if (await request(sessions.getKey(play.session.id)) !== undefined) continue
        for (const word of play.words) {
          const existing = await request<Word | undefined>(words.get(word.id))
          if (existing && (existing.text !== word.text || existing.reading !== word.reading ||
              existing.min !== word.min || existing.version !== word.version || existing.questionMode !== word.questionMode))
            throw new Error('問題IDが既存データと競合しています。')
        }
        await persist(tx, play, false)
        imported++
      }
    } catch (error) {
      try { tx.abort() } catch { /* transaction already closed */ }
      throw error
    }
    return { imported, skipped: plays.length - imported }
  }
  const [result] = await Promise.all([write(), done])
  return result
}

export async function personalBest() {
  const db = await openDB()
  const store = db.transaction('sessions').objectStore('sessions')
  return Object.fromEntries(await Promise.all(questionModes.map(async mode => [mode, await topScore(store, mode)]))) as
    Record<QuestionMode, number | null>
}
