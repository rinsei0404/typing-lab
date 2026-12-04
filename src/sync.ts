import { CloudHttpError, CloudNetworkError } from './cloud-api'
import type { AccountClient } from './cloud-auth'
import type { CloudMetadata, CloudPrepared } from './cloud-format'
import { deleteLocal, getSession, pref, restorePlays } from './db'
import { addJobs, applyFeed, changeJob, getQueue, setBatchState, syncMeta, syncOptions, writeConsent, writeSyncOptions } from './sync-store'
import { eligibleForAuto, retryState, type Owner, type QueueItem, type SyncOptions } from './sync-types'
import type { Play } from './types'

type Hooks = {
  prepare: (id: string, owner: Owner, signal: AbortSignal) => Promise<CloudPrepared>;
  decode: (id: string, metadata: CloudMetadata, file: Blob, signal: AbortSignal) => Promise<Play>;
  changed: (owner: string, history: boolean) => void
}
const temporary = (error: unknown) => error instanceof CloudNetworkError ||
  error instanceof CloudHttpError && (error.status === 429 || (error.status >= 500 && error.status !== 507)) && !/quota|storagefull/i.test(error.code)
const description = (error: unknown) => error instanceof Error ? error.message : 'クラウド処理に失敗しました。'

export function createSync(auth: AccountClient, hooks: Hooks) {
  let owner: Owner = null, playing = false, working = false, pull = false, dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined, active: AbortController | undefined
  let error = ''
  let releasePlay: (() => void) | undefined
  const listeners = new Set<() => void>()
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('typing-lab-sync-v1') : undefined

  function changed(id: string, history = false, send = true) {
    if (id !== owner) return
    hooks.changed(id, history)
    for (const listener of listeners) listener()
    if (send) channel?.postMessage({ id, history })
  }

  function wake(refresh = false, wait = 60) {
    pull ||= refresh
    if (working) dirty = true
    clearTimeout(timer)
    if (owner && !playing && !working && navigator.onLine) timer = setTimeout(() => void run(), wait)
  }
  function invalidate() { active?.abort(); clearTimeout(timer) }
  channel?.addEventListener('message', event => {
    if (event.data?.playing === true) { invalidate(); wake(false,1500); return }
    if (event.data?.playing === false) { wake(); return }
    if (event.data?.id === owner && owner) {
      if (event.data.invalidate) invalidate()
      changed(owner, !!event.data.history, false); wake()
    }
  })
  addEventListener('online', () => { void startup('online') })
  addEventListener('offline', invalidate)
  addEventListener('focus', () => { void startup() })

  async function startup(resume?: 'online' | 'login') {
    const id = owner
    if (!id) return
    try {
      const options = await syncOptions(id)
      if (resume) for (const item of await getQueue(id)) if (item.state === 'retry' || resume === 'login' && item.issue === 'auth')
        await changeJob(id,item.id,current=>current.state === 'retry' || current.state === 'failed' && current.issue === 'auth' ?
          { ...current,state:'queued',next:0,issue:undefined } : null)
      if (owner === id) wake(options.autoSync)
    } catch (e) { if (owner === id) { error = description(e); changed(id,false,false) } }
  }

  async function refresh(id: string, signal: AbortSignal) {
    const api = await auth.api(id, signal)
    let cursor = (await syncMeta(id)).cursor
    for (;;) {
      const feed = await api.changes(cursor)
      signal.throwIfAborted()
      const last = feed.rows.length < 100
      await applyFeed(id, feed, last)
      changed(id,feed.rows.some(row => row.state === 'deleted' && row.purge_local))
      if (last) return
      cursor = feed.rows.at(-1)!.revision
    }
  }

  async function transfer(id: string, item: QueueItem, signal: AbortSignal) {
    const api = await auth.api(id, signal)
    if (item.action === 'delete') {
      await api.remove(item.id, !!item.purge)
      if (item.purge) { await deleteLocal(item.sourceId, id); changed(id,true) }
      pull = true
      return
    }
    if (item.action === 'download') {
      const existing = await getSession(item.sourceId, id)
      const { metadata, file } = await api.get(item.id)
      signal.throwIfAborted()
      const play = await hooks.decode(item.id, metadata, file, signal)
      signal.throwIfAborted()
      if (existing) {
        const local = await hooks.prepare(item.sourceId, id, signal)
        if (local.metadata.manifest.raw_sha256 !== metadata.manifest.raw_sha256 || local.metadata.manifest.meta_sha256 !== metadata.manifest.meta_sha256)
          throw new Error('同じIDの端末記録とクラウド記録の内容が異なります。両方をJSONで保管し、残す方を確認してください。')
      } else {
        if ((await restorePlays([play],id,item.id)).skipped) {
          const local = await hooks.prepare(play.session.id,id,signal)
          if (local.metadata.manifest.raw_sha256 !== metadata.manifest.raw_sha256 || local.metadata.manifest.meta_sha256 !== metadata.manifest.meta_sha256)
            throw new Error('同じIDの記録が追加され、クラウドの内容と競合しました。両方をJSONで保管して確認してください。')
        }
        changed(id,true)
      }
      return
    }
    const source = await getSession(item.sourceId,item.source)
    if (!source) throw new Error('元の端末記録がありません。')
    if (item.automatic && (!eligibleForAuto(source,await syncOptions(id)) || item.source !== id))
      throw new Error('自動保存の対象外になっています。')
    const packed = await hooks.prepare(item.sourceId,item.source,signal)
    if (packed.id !== item.id) throw new Error('端末記録のIDが一致しません。')
    signal.throwIfAborted()
    await api.save(packed,(playId,metadata,file)=>hooks.decode(playId,metadata,file,signal))
    pull = true
  }

  async function drain(id: string, signal: AbortSignal) {
    // Recover interrupted work only after obtaining the cross-tab lock.
    for (const item of await getQueue(id)) if (item.state === 'uploading')
      await changeJob(id,item.id,current=>current.state === 'uploading' ? { ...current,state:'queued' } : null)
    while (!signal.aborted && owner === id && navigator.onLine) {
      if (pull) {
        pull = false
        try { await refresh(id, signal); error = '' }
        catch (e) {
          if (signal.aborted) { pull = true; return }
          error = description(e)
          // The queue can still perform independently authorized operations.
        }
        changed(id,false,false)
      }
      const [queue, meta, options] = await Promise.all([getQueue(id), syncMeta(id), syncOptions(id)])
      const quotaBlocked = queue.some(item=>item.issue === 'quota' && item.state === 'failed')
      let candidate: QueueItem | undefined
      for (const item of queue) {
        if (!['queued','retry','deleting'].includes(item.state) || item.next > Date.now()) continue
        if (item.action === 'upload' && (quotaBlocked || !meta.consent || (item.automatic && !options.autoSave))) continue
        if (item.group && await pref('sync-pause:' + item.group,false,id)) continue
        candidate = item
        break
      }
      if (!candidate || signal.aborted) break
      const item = await changeJob(id,candidate.id,current =>
        ['queued','retry','deleting'].includes(current.state) && current.action === candidate.action ?
          { ...current,state:'uploading' } : null)
      if (!item) continue
      changed(id)
      try {
        await transfer(id,item,signal)
        await changeJob(id,item.id,current=>current.state === 'uploading' ? { ...current,state:'saved',error:undefined,issue:undefined } : null)
      } catch(e) {
        const issue = e instanceof CloudHttpError ? e.status === 401 ? 'auth' :
          e.status === 507 || e.status === 413 || /quota|storagefull/i.test(e.code) ? 'quota' : undefined : undefined
        await changeJob(id,item.id,current => current.state !== 'uploading' ? null : signal.aborted ?
          { ...current,state: item.action === 'delete' ? 'deleting' : 'queued' } :
          { ...current,...retryState(current.tries+1,temporary(e),Date.now()),tries:current.tries+1,error:description(e),issue })
      }
      changed(id)
    }
  }

  async function run() {
    const id = owner
    if (!id || playing || working || !navigator.onLine) return
    working = true
    dirty = false
    const controller = new AbortController()
    active = controller
    let next = -1
    try {
      if (!navigator.locks) throw new Error('このブラウザではタブ間の同期制御を利用できません。')
      const locked = await navigator.locks.request('typing-lab:sync:' + id,{ifAvailable:true}, lock => !lock ? false :
        navigator.locks.request('typing-lab:playing',{ifAvailable:true},async idle => {
          if (!idle || controller.signal.aborted) return false
          await drain(id,controller.signal)
          return true
        }))
      if (!locked) next = 1500
      else {
        const [queue,meta,options] = await Promise.all([getQueue(id),syncMeta(id),syncOptions(id)])
        for(const item of queue) if (item.state === 'retry' && (item.action !== 'upload' || (!queue.some(row=>row.issue === 'quota' && row.state === 'failed') && meta.consent && (!item.automatic || options.autoSave))) &&
          !(item.group && await pref('sync-pause:' + item.group,false,id))) {
          const delay = Math.max(100, item.next - Date.now())
          next = next < 0 ? delay : Math.min(next,delay)
        }
      }
    } catch(e) { if (!controller.signal.aborted) { error = description(e); changed(id,false,false) } }
    finally {
      active = undefined
      working = false
      if (owner && !playing && navigator.onLine) {
        if (owner !== id || controller.signal.aborted || pull || dirty) wake()
        else if (next >= 0) wake(false,next)
      }
    }
  }

  return {
    setOwner(id: Owner) {
      if (owner === id) return
      invalidate(); owner = id; pull = false; error = ''
      if (id) void startup('login')
    },
    setPlaying(value: boolean) {
      if (playing === value) return
      playing = value
      if (value) {
        invalidate()
        if (navigator.locks) {
          const untilEnd = new Promise<void>(resolve => { releasePlay=resolve })
          void navigator.locks.request('typing-lab:playing',{mode:'shared'},()=>untilEnd)
        }
      } else {
        releasePlay?.(); releasePlay=undefined; wake()
      }
      channel?.postMessage({ playing:value })
    },
    wake,
    get error() { return error },
    watch(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async updateOptions(id: string, options: SyncOptions) {
      invalidate()
      await writeSyncOptions(id,options)
      changed(id); if (owner === id) wake(options.autoSync)
    },
    async recordConsent(id: string, value: boolean) {
      if (!value) { invalidate(); channel?.postMessage({id,invalidate:true}) }
      if (await writeConsent(id,value)) changed(id)
      if (owner === id && value) wake()
    },
    async enqueue(id: string, items: QueueItem[]) {
      await addJobs(id,items)
      changed(id); if (owner === id) wake()
    },
    localChanged(id: string) { changed(id,true) },
    async retry(id: string, only?: string) {
      for (const item of await getQueue(id)) if ((!only || only === item.id) && ['failed','retry'].includes(item.state))
        await changeJob(id,item.id,current=>['failed','retry'].includes(current.state) ?
          { ...current,state:current.action === 'delete' ? 'deleting' : 'queued',tries:0,next:0,error:undefined,issue:undefined } : null)
      changed(id); if (owner === id) wake()
    },
    async batch(id: string, group: string, operation: 'pause'|'resume'|'cancel'|'retry') {
      if (operation === 'pause' || operation === 'cancel') invalidate()
      await setBatchState(id,group,operation)
      if (operation === 'pause' || operation === 'cancel') channel?.postMessage({id,invalidate:true})
      changed(id); if (owner === id) wake()
    }
  }
}
export type SyncEngine = ReturnType<typeof createSync>
