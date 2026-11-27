import { score } from './metrics'
import { defaults, SCORE_VERSION, type Play, type Session, type Settings, type Word, type WordResult, type KeyEvent, type Fastest } from './types'

export const DB_NAME = 'typing-lab'
export const DB_VERSION = 2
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
export function migrate(db: IDBDatabase, tx: IDBTransaction, old: number) {
  if (old < 1) {
    db.createObjectStore('sessions', { keyPath: 'id' }).createIndex('date', 'date')
    db.createObjectStore('words', { keyPath: 'id' })
    db.createObjectStore('results', { keyPath: ['sessionId', 'order'] }).createIndex('session', 'sessionId')
    db.createObjectStore('events', { keyPath: ['sessionId', 'seq'] }).createIndex('session', 'sessionId')
    db.createObjectStore('prefs')
  }
  if (old < 2) {
    tx.objectStore('sessions').createIndex('best', ['status', 'scoreVersion', 'score'])
    const fastest = db.createObjectStore('fastest', { keyPath: ['scoreVersion', 'wordId'] })
    const best = new Map<string, Fastest>()
    const cursor = tx.objectStore('results').openCursor()
    cursor.onsuccess = () => {
      const row = cursor.result
      if (!row) {
        for (const value of best.values()) fastest.put(value)
        return
      }
      const word = row.value as WordResult
      const owner = tx.objectStore('sessions').get(word.sessionId)
      owner.onsuccess = () => {
        const session = owner.result as Session | undefined
        if (session) {
          const candidate = fastestFor(word, session.scoreVersion)
          if (candidate) {
            const key = JSON.stringify([candidate.scoreVersion, candidate.wordId])
            if (better(candidate, best.get(key))) best.set(key, candidate)
          }
        }
        row.continue()
      }
    }
  }
}
export function openDB() {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, DB_VERSION)
    open.onupgradeneeded = event => migrate(open.result, open.transaction!, event.oldVersion)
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
  if (!w.complete || w.lastCorrectAt === null || w.lastCorrectAt <= w.displayAt) return null
  return { wordId: w.wordId, elapsed: w.lastCorrectAt - w.displayAt, m: w.m, sessionId: w.sessionId, scoreVersion }
}
export function better(a: Fastest, b?: Fastest) {
  return !b || a.elapsed < b.elapsed || (a.elapsed === b.elapsed && a.m < b.m)
}
export async function topScore(store: IDBObjectStore, version = SCORE_VERSION) {
  const range = IDBKeyRange.bound(['complete', version, 0], ['complete', version, Number.MAX_VALUE])
  const cursor = await request(store.index('best').openCursor(range, 'prev'))
  return (cursor?.value as Session | undefined)?.score ?? null
}
async function persist(tx: IDBTransaction, play: Play, calculate: boolean) {
  const session = { ...play.session }
  const fastest = tx.objectStore('fastest')
  const prior = await Promise.all(play.results.map(w => request<Fastest | undefined>(fastest.get([session.scoreVersion, w.wordId]))))
  if (calculate) {
    session.priorBest = await topScore(tx.objectStore('sessions'), session.scoreVersion)
    if (session.status === 'complete') {
      let elapsed = 0
      let miss = 0
      let usable = true
      for (const [i, row] of play.results.entries()) {
        const base = prior[i] ?? fastestFor(row, session.scoreVersion)
        if (!base) { usable = false; continue }
        session.historicalWords += Number(Boolean(prior[i]))
        session.fallbackWords += Number(!prior[i])
        elapsed += base.elapsed
        miss += base.m
      }
      if (usable) session.theoretical = score(session.n, 0, miss, elapsed).score
    }
  }
  tx.objectStore('sessions').add(session)
  for (const w of play.words) tx.objectStore('words').put(w)
  for (const row of play.results) tx.objectStore('results').add(row)
  for (const event of play.events) tx.objectStore('events').add(event)
  for (const [i, row] of play.results.entries()) {
    const candidate = fastestFor(row, session.scoreVersion)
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
export async function sessionsIn(from = 0, to = Number.MAX_SAFE_INTEGER) {
  const db = await openDB()
  return request<Session[]>(db.transaction('sessions').objectStore('sessions').index('date').getAll(IDBKeyRange.bound(from, to)))
}
const readStores = ['words', 'results', 'events']

export async function getPlay(session: Session) {
  const db = await openDB()
  return readPlay(db.transaction(readStores), session)
}

async function readPlay(tx: IDBTransaction, session: Session) {
  const [results, events] = await Promise.all([
    request<WordResult[]>(tx.objectStore('results').index('session').getAll(session.id)),
    request<KeyEvent[]>(tx.objectStore('events').index('session').getAll(session.id))
  ])
  const words = await Promise.all(results.map(r => request<Word>(tx.objectStore('words').get(r.wordId))))
  return { session, results, events, words }
}
export async function visitPlays(from: number, to: number, visit: (p: Play, index: number) => void) {
  const db = await openDB()
  const tx = db.transaction(['sessions', ...readStores])
  const sessions = await request<Session[]>(tx.objectStore('sessions').index('date').getAll(IDBKeyRange.bound(from, to)))
  for (const [i, session] of sessions.entries()) visit(await readPlay(tx, session), i)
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
              existing.min !== word.min || existing.version !== word.version)) throw new Error('問題IDが既存データと競合しています。')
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
  return topScore(db.transaction('sessions').objectStore('sessions'))
}
