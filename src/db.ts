import { adjustedTime, score } from './metrics'
import { eligibleForAuto, emptySync, queueItem, syncDefaults, type Owner, type QueueItem, type SyncMeta, type SyncOptions } from './sync-types'
import { COMPETITION_RULES_VERSION, defaults, isMeasuredMode, questionModes, SCORE_VERSION, type AnalysisScope, type Play, type QuestionMode, type Session, type Settings, type Word, type WordResult, type KeyEvent, type Fastest } from './types'

export const DB_NAME = 'typing-lab-v04'
export const DB_VERSION = 7
export const dataStores = ['sessions','words','results','events','eventBlocks','fastest','ghostOpponents']
const playStores = dataStores
const opened = new Map<Owner, Promise<IDBDatabase>>()
let activeOwner: Owner = null
export const currentOwner = () => activeOwner
export function useOwner(owner: Owner) { activeOwner = owner }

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
export function openDB(owner: Owner = activeOwner) {
  const known = opened.get(owner)
  if (known) return known
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(owner === null ? DB_NAME : DB_NAME + ':account:' + owner, DB_VERSION)
    open.onupgradeneeded = event => {
      const db = open.result, tx = open.transaction!
      if (!event.oldVersion) createSchema(db)
      if (event.oldVersion < 5) {
        tx.objectStore('results').createIndex('word','wordId')
        db.createObjectStore('syncQueue', { keyPath: 'id' })
        db.createObjectStore('cloudCatalog', { keyPath: 'id' })
        db.createObjectStore('drafts', { keyPath: 'session.id' })
        db.createObjectStore('draftEvents', { keyPath: ['sessionId','seq'] })
        if (event.oldVersion) void rebuildFastest(tx).catch(() => { try { tx.abort() } catch { /* Closed. */ } })
      }
      if (event.oldVersion < 6) db.createObjectStore('eventBlocks', { keyPath: ['sessionId','offset'] })
      if (event.oldVersion < 7) db.createObjectStore('ghostOpponents')
    }
    open.onsuccess = () => {
      open.result.onversionchange = () => { open.result.close(); opened.delete(owner) }
      resolve(open.result)
    }
    open.onerror = () => { opened.delete(owner); reject(open.error) }
    open.onblocked = () => { opened.delete(owner); reject(new Error('別のタブを閉じて再読み込みしてください。')) }
  })
  opened.set(owner,pending)
  return pending
}
export async function pref<T>(key: string, fallback: T, owner: Owner = null): Promise<T> {
  const db = await openDB(owner)
  return (await request(db.transaction('prefs').objectStore('prefs').get(key))) ?? fallback
}
export async function savePref(key: string, value: unknown, owner: Owner = null) {
  const db = await openDB(owner)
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
function competitionScoreVersion(session: Session) {
  return session.status === 'complete' && session.mode === 'competition' && session.discipline ? session.scoreVersion : null
}
type EventBlock = { sessionId: string; offset: number; events: KeyEvent[] }
const eventsPerBlock = 256

function writePlay(tx: IDBTransaction, play: Play, session = play.session) {
  tx.objectStore('sessions').add(session)
  if (play.opponent) tx.objectStore('ghostOpponents').add(play.opponent,session.id)
  const results = tx.objectStore('results'), blocks = tx.objectStore('eventBlocks')
  for (const row of play.results) results.add(row)
  for (let offset = 0; offset < play.events.length; offset += eventsPerBlock) {
    const block: EventBlock = { sessionId: session.id, offset, events: play.events.slice(offset, offset + eventsPerBlock) }
    blocks.add(block)
  }
}
async function persist(tx: IDBTransaction, play: Play) {
  const session = { ...play.session }
  const fastest = tx.objectStore('fastest')
  const version = competitionScoreVersion(session)
  const prior = version ? await Promise.all(play.results.map(w => request<Fastest | undefined>(fastest.get([version, w.wordId])))) : []
  if (version) {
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
  const words = tx.objectStore('words')
  for (const word of play.words) words.put(word)
  writePlay(tx, play, session)
  if (version) for (const [i, row] of play.results.entries()) {
    const candidate = fastestFor(row, version)
    if (candidate && better(candidate, prior[i])) fastest.put(candidate)
  }
  return session
}
export async function savePlay(play: Play, owner: Owner = activeOwner, automatic = false) {
  const db = await openDB(owner)
  const tx = db.transaction([...playStores,'prefs','syncQueue','drafts','draftEvents'],'readwrite')
  const done = transactionDone(tx)
  const save = async () => {
    try {
      const session = await persist(tx,play)
      if (owner && automatic) {
        const prefs = tx.objectStore('prefs')
        const options = await request<SyncOptions | undefined>(prefs.get('sync-options')) ?? syncDefaults
        const meta = await request<SyncMeta | undefined>(prefs.get('sync-meta')) ?? emptySync
        if (meta.consent && eligibleForAuto(session, options))
          tx.objectStore('syncQueue').add(queueItem(session.id,session.id,owner,true))
      }
      tx.objectStore('drafts').delete(session.id)
      tx.objectStore('draftEvents').delete(sessionRange(session.id))
      return session
    } catch (error) { try { tx.abort() } catch { /* Closed. */ } throw error }
  }
  const [session] = await Promise.all([save(),done])
  return session
}
function selectSessions(store: IDBObjectStore, from: number, to: number, mode?: AnalysisScope) {
  return mode && mode !== 'measured' && mode !== 'withGhost' ? store.index('modeDate').getAll(IDBKeyRange.bound([mode, from], [mode, to])) :
    store.index('date').getAll(IDBKeyRange.bound(from, to))
}
export async function sessionsIn(from = 0, to = Number.MAX_SAFE_INTEGER, mode?: AnalysisScope, owner: Owner = activeOwner) {
  const db = await openDB(owner)
  const sessions = await request<Session[]>(selectSessions(db.transaction('sessions').objectStore('sessions'), from, to, mode))
  return sessions.filter(s=>inAnalysisScope(s,mode))
}
function inAnalysisScope(session: Session, mode?: AnalysisScope) {
  if (mode === 'measured') return isMeasuredMode(session.mode)
  if (mode === 'withGhost') return session.mode !== 'practice'
  return true
}
const readStores = ['words','results','events','eventBlocks']

export async function getPlay(session: Session, owner: Owner = activeOwner) {
  const db = await openDB(owner)
  return readPlay(db.transaction([...readStores,'ghostOpponents']), session, true)
}

export async function getSession(id: string, owner: Owner = activeOwner) {
  const db = await openDB(owner)
  return request<Session | undefined>(db.transaction('sessions').objectStore('sessions').get(id))
}

export async function localCloudPage(offset: number, owner: Owner = activeOwner) {
  const db = await openDB(owner)
  const store = db.transaction('sessions').objectStore('sessions')
  const result = new Promise<Session[]>((resolve, reject) => {
    const pages: Session[] = []
    const rows = store.index('date').openCursor(null, 'prev')
    let skip = offset
    rows.onerror = () => reject(rows.error)
    rows.onsuccess = () => {
      const row = rows.result
      if (!row || pages.length === 25) { resolve(pages); return }
      if (row.value.mode === 'ghost') { row.continue(); return }
      if (skip) { skip--; row.continue(); return }
      pages.push(row.value)
      row.continue()
    }
  })
  const [rows, total, races] = await Promise.all([result, request(store.count()),
    request(store.index('modeDate').count(IDBKeyRange.bound(['ghost',0],['ghost',Number.MAX_SAFE_INTEGER])))])
  return { rows, total:total-races }
}

async function readPlay(tx: IDBTransaction, session: Session, includeOpponent = false): Promise<Play> {
  const [results, blocks] = await Promise.all([
    request<WordResult[]>(tx.objectStore('results').index('session').getAll(session.id)),
    request<EventBlock[]>(tx.objectStore('eventBlocks').getAll(sessionRange(session.id)))
  ])
  const [words, events, opponent] = await Promise.all([
    Promise.all(results.map(r => request<Word>(tx.objectStore('words').get(r.wordId)))),
    blocks.length ? blocks.flatMap(block => block.events) : request<KeyEvent[]>(tx.objectStore('events').index('session').getAll(session.id)),
    includeOpponent && session.mode === 'ghost' ? request<Play['opponent']>(tx.objectStore('ghostOpponents').get(session.id)) : undefined
  ])
  return { session, results, events, words, ...(opponent ? {opponent} : {}) }
}
export async function visitPlays(from: number, to: number, visit: (p: Play, index: number) => void, mode?: AnalysisScope, status: import('./types').PlayStatus = 'all', includeOpponent = false) {
  const db = await openDB()
  const tx = db.transaction(['sessions', ...readStores, ...(includeOpponent ? ['ghostOpponents'] : [])])
  const sessions = await request<Session[]>(selectSessions(tx.objectStore('sessions'), from, to, mode))
  for (const [i, session] of sessions.entries()) if (inAnalysisScope(session,mode) &&
    (status === 'all' || session.status === status))
    visit(await readPlay(tx, session, includeOpponent), i)
}
export async function clearRecords() {
  const db = await openDB()
  const tx = db.transaction([...playStores,'syncQueue','drafts','draftEvents'],'readwrite')
  const done = transactionDone(tx)
  for (const name of [...playStores,'drafts','draftEvents']) tx.objectStore(name).clear()
  const queue = tx.objectStore('syncQueue')
  for (const item of await request<QueueItem[]>(queue.getAll())) if (item.action === 'upload') queue.delete(item.id)
  await done
}
function matchingWords(left: Word, right: Word) {
  return left.text === right.text && left.reading === right.reading && left.min === right.min &&
    left.version === right.version && left.questionMode === right.questionMode
}
async function lookupBatch<T, R>(items: readonly T[], read: (item: T) => IDBRequest<R>) {
  const found: R[] = []
  const size = 256
  for (let i = 0; i < items.length; i += size)
    found.push(...await Promise.all(items.slice(i, i + size).map(item => request(read(item)))))
  return found
}

export async function restorePlays(plays: Play[], owner: Owner = activeOwner, remoteId?: string) {
  const db = await openDB(owner)
  const tx = db.transaction([...playStores, 'cloudCatalog'], 'readwrite')
  const done = transactionDone(tx)
  const write = async () => {
    const words = tx.objectStore('words'), sessions = tx.objectStore('sessions'), fastest = tx.objectStore('fastest')
    try {
      if (remoteId && plays.length) {
        const marker = await request<{state:string} | undefined>(tx.objectStore('cloudCatalog').get(remoteId))
        if (marker && marker.state !== 'ready') throw new Error('削除されたクラウド記録です。')
      }
      const existingIds = await lookupBatch(plays, play => sessions.getKey(play.session.id))
      const seen = new Set<IDBValidKey>()
      const incoming = plays.filter((play, i) => {
        const id = play.session.id
        if (existingIds[i] !== undefined || seen.has(id)) return false
        seen.add(id)
        return true
      })
      const wordById = new Map<string,Word>()
      for (const play of incoming) for (const word of play.words) {
        const previous = wordById.get(word.id)
        if (previous && !matchingWords(previous, word)) throw new Error('問題IDが既存データと競合しています。')
        wordById.set(word.id, word)
      }
      const definitions = [...wordById.values()]
      const existingWords = await lookupBatch(definitions, word => words.get(word.id) as IDBRequest<Word | undefined>)
      for (const [i, word] of definitions.entries()) {
        const existing = existingWords[i]
        if (existing && !matchingWords(existing, word)) throw new Error('問題IDが既存データと競合しています。')
      }

      const winners = new Map<string,Fastest>()
      for (const play of incoming) {
        const version = competitionScoreVersion(play.session)
        if (!version) continue
        for (const row of play.results) {
          const candidate = fastestFor(row, version)
          if (!candidate) continue
          const key = JSON.stringify([version,row.wordId])
          if (better(candidate, winners.get(key))) winners.set(key, candidate)
        }
      }
      const candidates = [...winners.values()]
      const previous = await lookupBatch(candidates, item => fastest.get([item.scoreVersion,item.wordId]) as IDBRequest<Fastest | undefined>)
      for (const word of definitions) words.put(word)
      for (const [i, item] of candidates.entries()) if (better(item, previous[i])) fastest.put(item)

      let pendingEvents = 0
      for (const play of incoming) {
        writePlay(tx, play)
        pendingEvents += play.events.length
        if (pendingEvents >= 8192) {
          // Wait for queued writes without releasing the transaction.
          await request(sessions.getKey(play.session.id))
          pendingEvents = 0
        }
      }
      return { imported:incoming.length, skipped:plays.length - incoming.length }
    } catch (error) {
      try { tx.abort() } catch { /* transaction already closed */ }
      throw error
    }
  }
  const [result] = await Promise.all([write(), done])
  return result
}

export const sessionRange = (id: string) => IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER])
async function rebuildFastest(tx: IDBTransaction) {
  const cache = tx.objectStore('fastest'), winners = new Map<string,Fastest>()
  await request(cache.clear())
  for (const s of await request<Session[]>(tx.objectStore('sessions').getAll())) {
    if (s.status !== 'complete' || s.mode !== 'competition' || !s.scoreVersion) continue
    for (const row of await request<WordResult[]>(tx.objectStore('results').index('session').getAll(s.id))) {
      const item = fastestFor(row,s.scoreVersion), key = JSON.stringify([s.scoreVersion,row.wordId])
      if (item && better(item,winners.get(key))) winners.set(key,item)
    }
  }
  for (const item of winners.values()) cache.put(item)
}
type Draft = Omit<Play,'events'> & { updated: number; count: number }
export async function saveDraft(owner: Owner, play: Play, offset: number) {
  const { events, ...summary } = play
  const draft = { ...structuredClone(summary), updated:Date.now(), count:events.length }
  const delta = events.slice(offset)
  const db = await openDB(owner)
  const tx = db.transaction(['sessions','drafts','draftEvents'],'readwrite'), done = transactionDone(tx)
  if (await request(tx.objectStore('sessions').getKey(play.session.id)) === undefined) {
    tx.objectStore('drafts').put(draft)
    for (const item of delta) tx.objectStore('draftEvents').put(item)
  }
  await done
}
export async function recoverDrafts(owner: Owner) {
  const db = await openDB(owner)
  const drafts = await request<Draft[]>(db.transaction('drafts').objectStore('drafts').getAll())
  let restored = 0
  for (const draft of drafts) {
    const recover = async () => {
      const {count,updated,...data} = draft
      const events = await request<KeyEvent[]>(db.transaction('draftEvents').objectStore('draftEvents').getAll(sessionRange(data.session.id)))
      if (events.length === count && data.session.k + data.session.m > 0 && !await getSession(data.session.id,owner)) {
        await savePlay({...data,events},owner)
        restored++
      }
    }
    if (navigator.locks) await navigator.locks.request('typing-lab:draft:' + draft.session.id,{ifAvailable:true},lock=>lock ? recover() : undefined)
    else if (Date.now()-draft.updated>20_000) await recover()
  }
  return restored
}
export async function deleteLocalIn(tx: IDBTransaction, ids: readonly string[]) {
  const sessions = tx.objectStore('sessions'), rows = tx.objectStore('results')
  const words = new Set<string>()
  let rebuild = false
  for (const id of ids) {
    const found = await request<Session | undefined>(sessions.get(id))
    if (!found) continue
    rebuild ||= found.mode === 'competition' && found.status === 'complete'
    for (const row of await request<WordResult[]>(rows.index('session').getAll(id))) words.add(row.wordId)
    const range = sessionRange(id)
    sessions.delete(id); rows.delete(range)
    tx.objectStore('events').delete(range)
    tx.objectStore('eventBlocks').delete(range)
    tx.objectStore('ghostOpponents').delete(id)
  }
  for (const id of words) if (!await request(rows.index('word').getKey(id))) tx.objectStore('words').delete(id)
  if (rebuild) await rebuildFastest(tx)
}
export async function deleteLocal(id: string, owner: Owner = activeOwner) {
  const db = await openDB(owner)
  const tx = db.transaction([...playStores,'syncQueue'],'readwrite'), done = transactionDone(tx)
  const queue = tx.objectStore('syncQueue')
  for (const item of await request<QueueItem[]>(queue.getAll())) if (item.sourceId === id && item.action === 'upload' && item.source === owner)
    queue.delete(item.id)
  await deleteLocalIn(tx,[id])
  await done
}

export async function personalBest(owner: Owner = activeOwner) {
  const db = await openDB(owner)
  const store = db.transaction('sessions').objectStore('sessions')
  return Object.fromEntries(await Promise.all(questionModes.map(async mode => [mode, await topScore(store, mode)]))) as
    Record<QuestionMode, number | null>
}
