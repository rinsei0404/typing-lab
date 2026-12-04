import { cloudId } from './cloud-format'
import { dataStores, deleteLocalIn, openDB, pref, request, savePref, transactionDone } from './db'
import { emptySync, syncDefaults, type QueueItem, type RemotePlay, type SyncFeed, type SyncMeta, type SyncOptions } from './sync-types'

export const syncOptions = (owner: string) => pref('sync-options', syncDefaults, owner)
export const writeSyncOptions = (owner: string, options: SyncOptions) => savePref('sync-options', options, owner)
export const syncMeta = (owner: string) => pref('sync-meta', emptySync, owner)

export async function writeConsent(owner: string, consent: boolean) {
  const db = await openDB(owner)
  const tx = db.transaction('prefs','readwrite'), done = transactionDone(tx)
  const prefs = tx.objectStore('prefs')
  const previous = await request<SyncMeta | undefined>(prefs.get('sync-meta')) ?? emptySync
  if (previous.consent !== consent) prefs.put({ ...previous, consent },'sync-meta')
  await done
  return previous.consent !== consent
}

export async function syncSnapshot(owner: string) {
  const db = await openDB(owner)
  const tx = db.transaction(['prefs','syncQueue','cloudCatalog','sessions'])
  const [options, meta, queue, catalog, local] = await Promise.all([
    request<SyncOptions | undefined>(tx.objectStore('prefs').get('sync-options')),
    request<SyncMeta | undefined>(tx.objectStore('prefs').get('sync-meta')),
    request<QueueItem[]>(tx.objectStore('syncQueue').getAll()),
    request<RemotePlay[]>(tx.objectStore('cloudCatalog').getAll()),
    request(tx.objectStore('sessions').getAllKeys())
  ])
  return { options: options ?? syncDefaults, meta: meta ?? emptySync, queue, catalog, local: new Set(local) }
}

export async function getQueue(owner: string) {
  const db = await openDB(owner)
  return request<QueueItem[]>(db.transaction('syncQueue').objectStore('syncQueue').getAll())
}

export async function addJobs(owner: string, items: QueueItem[]) {
  const db = await openDB(owner)
  const tx = db.transaction(['syncQueue','cloudCatalog'],'readwrite')
  const done = transactionDone(tx), queue = tx.objectStore('syncQueue'), remote = tx.objectStore('cloudCatalog')
  for (const item of items) {
    const prev = await request<QueueItem | undefined>(queue.get(item.id))
    const cloud = await request<RemotePlay | undefined>(remote.get(item.id))
    if (item.action === 'upload' && cloud && cloud.state !== 'ready') continue
    if (item.action === 'upload' && cloud?.state === 'ready' && prev?.state === 'saved' && prev.action === 'upload') continue
    if (item.action !== 'delete' && prev && ['queued','uploading','retry','deleting'].includes(prev.state)) continue
    queue.put(item)
  }
  await done
}

export async function changeJob(owner: string, id: string, change: (item: QueueItem) => QueueItem | null) {
  const db = await openDB(owner)
  const tx = db.transaction('syncQueue','readwrite'), done = transactionDone(tx), queue = tx.objectStore('syncQueue')
  const found = await request<QueueItem | undefined>(queue.get(id))
  const value = found ? change(found) : null
  if (value) queue.put(value)
  await done
  return value
}

export async function setBatchState(owner: string, group: string, operation: 'pause' | 'resume' | 'cancel' | 'retry') {
  const db = await openDB(owner)
  const tx = db.transaction(['prefs','syncQueue'],'readwrite'), done = transactionDone(tx)
  tx.objectStore('prefs').put(operation === 'pause', 'sync-pause:' + group)
  const queue = tx.objectStore('syncQueue')
  for (const item of await request<QueueItem[]>(queue.getAll())) {
    if (item.group !== group) continue
    if (operation === 'cancel' && item.state !== 'saved') queue.put({ ...item, state: 'cancelled' })
    if (operation === 'retry' && item.state === 'failed') queue.put({ ...item, state: 'queued', tries: 0, next: 0, error: undefined, issue: undefined })
  }
  await done
}

export async function applyFeed(owner: string, feed: SyncFeed, last: boolean) {
  const db = await openDB(owner)
  const legacy = new Map<string,string[]>()
  if (feed.rows.some(row=>row.state === 'deleted' && row.purge_local && !row.source_id)) {
    const keys = await request(db.transaction('sessions').objectStore('sessions').getAllKeys())
    // Old backups can have local IDs that differ from the canonical cloud key.
    for (const key of keys) {
      const source = String(key), id = await cloudId(source)
      if (source !== id) {
        const aliases = legacy.get(id) ?? []
        aliases.push(source)
        legacy.set(id,aliases)
      }
    }
  }
  const tx = db.transaction([...dataStores, 'prefs','syncQueue','cloudCatalog'],'readwrite')
  const done = transactionDone(tx)
  const apply = async () => {
    const prefs = tx.objectStore('prefs'), catalog = tx.objectStore('cloudCatalog'), jobs = tx.objectStore('syncQueue')
    try {
      const old = await request<SyncMeta | undefined>(prefs.get('sync-meta')) ?? emptySync
      let rev = old.cursor
      const toPurge: string[] = []
      for (const row of feed.rows) {
        if (row.revision <= rev) continue
        rev = row.revision
        const canonical = row.source_key ?? row.id
        const prior = await request<RemotePlay | undefined>(catalog.get(row.id))
        const pending = await Promise.all([...new Set([row.id,canonical])].map(id=>request<QueueItem | undefined>(jobs.get(id))))
        const aliases = legacy.get(canonical) ?? []
        const sourceId = row.source_id ?? aliases[0] ?? prior?.source_id ?? pending.find(Boolean)?.sourceId ?? canonical
        catalog.put({ ...row, source_id: sourceId })
        if (row.state === 'ready') continue
        for (const job of pending) if (job && job.action !== 'delete') jobs.put({ ...job, state: 'cancelled',
          error: row.state === 'deleted' ? 'クラウドで削除されました。' : 'クラウドで削除処理中です。' })
        if (row.state === 'deleted' && row.purge_local) toPurge.push(sourceId,canonical,...aliases)
      }
      if (toPurge.length) await deleteLocalIn(tx,toPurge)
      prefs.put({ ...old, cursor: rev, consent: feed.consent, ready: feed.ready, bytes: feed.bytes,
        ...(last ? { syncedAt: Date.now() } : {}) },'sync-meta')
    } catch (error) {
      try { tx.abort() } catch { /* already finished */ }
      throw error
    }
  }
  await Promise.all([apply(),done])
}
