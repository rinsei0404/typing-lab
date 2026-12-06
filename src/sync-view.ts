import type { AccountClient } from './cloud-auth'
import { cloudId } from './cloud-format'
import { deleteLocal, sessionsIn } from './db'
import type { SyncEngine } from './sync'
import { syncSnapshot } from './sync-store'
import { queueItem, type QueueItem, type SyncOptions } from './sync-types'
import type { Session } from './types'
import { empty, esc, metric, table } from './view'

const day = (value: number) => new Date(value).toLocaleString('ja-JP')
const kib = (bytes: number) => Math.round(bytes / 1024).toLocaleString('ja-JP') + ' KiB'
const states = {
  queued: 'クラウド保存待ち', uploading: '処理中', saved: '完了', retry: '再試行待ち',
  failed: '失敗', deleting: '削除処理中', cancelled: '取消済み'
}
const actions = { upload: '保存', download: '取得', delete: '削除' }
const labels: Record<string,string> = { competition:'競技', custom:'カスタム', practice:'練習',
  words:'単語', simple:'単文', short:'短文', long:'長文' }
const isPending = (item: QueueItem) => !['saved','failed','cancelled'].includes(item.state)
const summary = (row: Session) => labels[row.discipline ?? row.mode] + ' / ' + (row.status === 'complete' ? '完走' : '途中終了')

export function renderSyncPanel(root: HTMLElement, auth: AccountClient, engine: SyncEngine) {
  let owner: string | null = null, revision = 0, busy = false, closed = false
  let remotePage = 0, queuePage = 0, previewPage = 0, limit = 20
  let candidates: { item: QueueItem; session: Session; state: string }[] = []
  let selected = new Set<string>()
  let snapshot: Awaited<ReturnType<typeof syncSnapshot>> | undefined
  const at = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector<T>('#' + id)!
  const button = (action: string, id: string, label: string) =>
    '<button data-action="' + action + '" data-id="' + esc(id) + '">' + label + '</button>'
  const checkbox = (id: keyof SyncOptions, label: string) =>
    '<label><input type="checkbox" data-option="' + id + '" id="sync-' + id + '"> ' + label + '</label>'
  const pager = (name: string, offset: number, size: number) =>
    '<div class="stripe">' + (offset ? button(name + '-prev','', '前へ') : '') +
    '<span>' + (size ? (offset + 1) + '–' + Math.min(size,offset+limit) + ' / ' + size : '0 件') +
    '</span>' + (offset+limit < size ? button(name + '-next','','次へ') : '') + '</div>'
  function showPreview() {
    const target = at('sync-preview')
    if (!candidates.length) {
      target.innerHTML = empty('送信対象にできる端末記録はありません。')
      return
    }
    const pending = candidates.filter(row=>selected.has(row.item.id))
    const saved = candidates.filter(row=>row.state === '保存済み').length
    const estimate = pending.reduce((sum,row)=>sum+([13500,20500,37800,25100][['words','simple','short','long'].indexOf(row.session.discipline ?? '')] ?? 33300),0)
    target.innerHTML = '<p>' + esc(auth.identity?.email ?? '') + ' に送信します。対象 ' + candidates.length +
      ' 件、保存済み ' + saved + ' 件、新規選択 ' + pending.length + ' 件、追加見積 ' + kib(estimate) +
      '（DB 約 ' + kib(pending.length*19500) + '）。</p>' +
      '<p class="hint">保存済みの件数は'+(snapshot?.meta.syncedAt ? day(snapshot.meta.syncedAt)+'の同期結果' : 'この端末にある情報')+
      'に基づきます。最新の概要が必要な場合は「今すぐ同期」を選んでください。</p>' +
      button('select-all','','新規をすべて選択') + ' ' + button('select-none','','選択を解除') +
      (pending.length ? ' ' + button('upload','','選択した記録を送信') : '') + pager('preview',previewPage,candidates.length) +
      table(['選択','日時','種類','状態'],candidates.slice(previewPage,previewPage+limit).map(({item,session,state})=>[
        state === '未送信' ? '<input type="checkbox" aria-label="この記録を送信" data-select="' + esc(item.id) +
          '"' + (selected.has(item.id) ? ' checked' : '') + '>' : '—',esc(day(session.date)),esc(summary(session)),esc(state)
      ]))
  }
  async function preview(id: string) {
    const source = at<HTMLSelectElement>('sync-source').value === 'guest' ? null : id
    const start = at<HTMLInputElement>('sync-from').value, end = at<HTMLInputElement>('sync-to').value
    if (start && end && start > end) throw new Error('開始日は終了日以前にしてください。')
    const mode = at<HTMLSelectElement>('sync-mode').value
    const include = at<HTMLInputElement>('sync-include').checked
    const current = await syncSnapshot(id)
    const remote = new Map(current.catalog.map(row=>[row.id,row.state]))
    const queued = new Set(current.queue.filter(isPending).map(row=>row.id))
    const sessions = await sessionsIn(start ? new Date(start+'T00:00:00').getTime() : 0,
      end ? new Date(end+'T23:59:59.999').getTime() : Number.MAX_SAFE_INTEGER,undefined,source)
    const result = await Promise.all(sessions.filter(row=>row.mode !== 'ghost' && (include || row.status === 'complete') &&
      (mode === 'all' || row.mode === mode || row.discipline === mode)).reverse().map(async row=>{
      const item = queueItem(await cloudId(row.id),row.id,source)
      const server = remote.get(item.id)
      const state = server === 'ready' ? '保存済み' : server ? 'クラウドから削除済み' : queued.has(item.id) ? '処理待ち' : '未送信'
      return { item, session: row, state }
    }))
    if (closed || auth.identity?.id !== id || owner !== id) return
    candidates = result
    selected = new Set(result.filter(row=>row.state === '未送信').map(row=>row.item.id))
    previewPage = 0; showPreview()
  }
  async function refresh() {
    const id = owner
    if (!id || closed) return
    const marker = ++revision
    try {
      const value = await syncSnapshot(id)
      if (marker !== revision || closed || owner !== id) return
      snapshot = value
      const { options, meta, queue, catalog, local } = value
      const ready = catalog.filter(row=>row.state === 'ready').sort((a,b)=>(b.played_ms ?? 0)-(a.played_ms ?? 0))
      const missing = ready.filter(row=>!local.has(row.source_id ?? row.id)).length
      for (const [key,value] of Object.entries(options)) at<HTMLInputElement>('sync-'+key).checked = value
      for (const key of ['interrupted','practice']) at<HTMLInputElement>('sync-'+key).disabled = !options.autoSave
      at<HTMLButtonElement>('sync-build-preview').disabled = !meta.consent
      at('sync-summary').innerHTML = metric('この端末',local.size+' 件') + metric('クラウド',meta.syncedAt ? meta.ready+' 件' : '未同期') +
        metric('生ログ未取得',meta.syncedAt ? missing+' 件' : '—') + metric('未処理',queue.filter(isPending).length+' 件') +
        metric('失敗',queue.filter(row=>row.state==='failed').length+' 件') + metric('個人の圧縮ログ',meta.syncedAt ? kib(meta.bytes) : '—') +
        metric('個人の DB 推定',meta.syncedAt ? kib(meta.ready*19500) : '—')
      at('sync-time').textContent = (meta.syncedAt ? '最終同期 '+day(meta.syncedAt) : '同期履歴なし') +
        (meta.consent ? '' : '。送信するには下のクラウド保存同意が必要です。') + (navigator.onLine ? '' : '。オフライン')
      at('sync-error').textContent = engine.error
      const running = queue.filter(row=>row.state !== 'saved' || row.group)
      remotePage = Math.min(remotePage,Math.max(0,Math.floor((ready.length-1)/limit)*limit))
      queuePage = Math.min(queuePage,Math.max(0,Math.floor((running.length-1)/limit)*limit))
      at('sync-catalog').innerHTML = ready.length ? pager('remote',remotePage,ready.length) +
        table(['日時','種類','この端末','操作'], ready.slice(remotePage,remotePage+limit).map(row=>{
          const present = local.has(row.source_id ?? row.id)
          return [row.played_ms === null ? '—' : esc(day(row.played_ms)),esc(labels[row.discipline ?? row.mode ?? ''] ?? '') +
            ' / ' + (row.status === 'complete' ? '完走' : '途中終了'),present ? '取得済み' : '未取得',
            (present ? button('get',row.id,'内容を照合')+' '+button('local-delete',row.id,'端末のみ削除') : button('get',row.id,'この端末に取得')) + ' ' +
            button('cloud-delete',row.id,'クラウドのみ削除') + ' ' + button('both-delete',row.id,'両方から削除')]
        })) : empty('同期済みのクラウド記録はありません。')
      const groups = new Map<string, QueueItem[]>()
      for (const row of queue) if (row.group) {
        const list = groups.get(row.group) ?? []
        list.push(row); groups.set(row.group,list)
      }
      at('sync-groups').innerHTML = Array.from(groups).reverse().map(([group,rows])=>{
        const done=rows.filter(row=>row.state==='saved').length, failed=rows.filter(row=>row.state==='failed').length
        const canceled=rows.filter(row=>row.state==='cancelled').length, left=rows.length-done-failed-canceled
        return '<p>一括送信 ' + (rows.length-left) + ' / ' + rows.length + ' 件。成功 ' + done +
          '、失敗 ' + failed + '、取消 ' + canceled + '、残り ' + left + '。 ' + (left ?
            button('pause',group,'一時停止') + ' ' + button('resume',group,'再開') + ' ' + button('cancel',group,'残りを取消') : '') +
          (failed ? ' ' + button('retry-group',group,'失敗のみ再試行') : '') + '</p>'
      }).join('')
      at('sync-queue').innerHTML = running.length ? pager('queue',queuePage,running.length) +
        table(['プレーID','処理','状態','詳細'],running.slice(queuePage,queuePage+limit).map(row=>[
          esc(row.sourceId),actions[row.action],row.state === 'uploading' && row.action === 'delete' ? states.deleting :
            row.state === 'uploading' && row.action === 'upload' ? 'アップロード中' : states[row.state],esc(row.error ?? '') +
          (row.state === 'failed' ? ' ' + button('retry-one',row.id,'再試行') : '') +
          (row.action === 'upload' && row.state !== 'cancelled' && row.state !== 'saved' ?
            ' ' + button('remove-queued-cloud',row.id,'クラウドで削除を予約') +
              (row.source === id ? ' ' + button('remove-queued-both',row.id,'送信待ちを両方から削除') : '') : '')
        ])) : empty('処理待ちの記録はありません。')
    } catch(e) {
      if (marker === revision && owner === id && !closed) at('sync-error').textContent = String(e)
    }
  }
  function mount() {
    const identity = auth.identity
    const next = identity?.confirmed && !identity.needsPassword ? identity.id : null
    if (next === owner || closed) return
    owner = next; revision++; snapshot = undefined; candidates = []; selected.clear()
    remotePage = queuePage = previewPage = 0
    if (!next) { root.replaceChildren(); return }
    root.innerHTML = '<section class="panel"><h2>クラウド同期</h2><p>' + esc(identity?.email ?? '') + '</p>' +
      '<div class="controls">' + checkbox('autoSave','新しいプレーを自動保存') + checkbox('interrupted','途中終了も保存') +
      checkbox('practice','練習も保存') + checkbox('autoSync','概要を自動同期') + '</div>' +
      '<p class="hint" id="sync-time"></p><div id="sync-summary" class="metrics"></div><p class="hint">DB使用量は1件あたり19.5 KBの合成データに基づく個人の推定です。プロジェクト全体の使用量は管理者が確認します。</p>' +
      '<p id="sync-error" role="status"></p><p id="sync-message" role="status"></p>' +
      button('sync','','今すぐ同期') + ' ' + button('retry','','失敗・再試行待ちを再試行') +
      '<h3>クラウドの記録</h3><div id="sync-catalog"></div><h3>端末の記録をまとめて保存</h3>' +
      '<div class="controls"><label>元の記録<select id="sync-source"><option value="own">ログイン中アカウント</option><option value="guest">この端末のゲスト</option></select></label>' +
      '<label>開始日<input id="sync-from" type="date"></label><label>終了日<input id="sync-to" type="date"></label>' +
      '<label>種類<select id="sync-mode"><option value="all">すべて</option>' +
      Object.entries(labels).map(([key,label])=>'<option value="'+key+'">'+label+'</option>').join('') +
      '</select></label><label><input type="checkbox" id="sync-include">途中終了を含む</label>' +
      '<button id="sync-build-preview" data-action="preview">対象を確認</button></div><div id="sync-preview"></div>' +
      '<h3>送信・取得・削除の進捗</h3><div id="sync-groups"></div><div id="sync-queue"></div></section>'
    void refresh()
  }
  async function run(id: string, work: () => Promise<void>) {
    if (busy) return
    busy = true
    try { if (owner === id && auth.identity?.id === id) { at('sync-message').textContent = ''; await work() } }
    catch(e) { if (owner === id && !closed) at('sync-message').textContent = e instanceof Error ? e.message : String(e) }
    finally { busy = false }
  }
  root.onchange = event => {
    const target = event.target as HTMLInputElement
    const id = owner
    if (!id) return
    const option = target.dataset.option as keyof SyncOptions | undefined
    if (option && snapshot) {
      const options = { ...snapshot.options, [option]:target.checked }
      void run(id,()=>engine.updateOptions(id,options))
    } else if (target.dataset.select) {
      if (target.checked) selected.add(target.dataset.select); else selected.delete(target.dataset.select)
      showPreview()
    } else {
      candidates = []; selected.clear(); at('sync-preview').replaceChildren()
    }
  }
  async function requestDelete(id: string, item: QueueItem, purge: boolean) {
    const accepted = confirm(purge ? 'クラウドと各端末のアカウント記録から削除しますか？' :
      'クラウドでこの記録を削除し、再送信を停止しますか？ 端末の記録は残ります。')
    if (accepted) await engine.enqueue(id,[{ ...queueItem(item.id,item.sourceId,item.source), action:'delete', state:'deleting', purge }])
  }
  root.onclick = event => {
    const clicked = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]')
    const id = owner
    if (!clicked || !id || clicked.disabled) return
    const action = clicked.dataset.action!, key = clicked.dataset.id ?? ''
    void run(id,async ()=>{
      if (action === 'sync') { engine.wake(true); return }
      if (action === 'retry' || action === 'retry-one') { await engine.retry(id,key||undefined); return }
      if (action === 'preview') { await preview(id); return }
      if (action === 'pause' || action === 'resume' || action === 'cancel' || action === 'retry-group') {
        await engine.batch(id,key,action === 'retry-group' ? 'retry' : action); return
      }
      const direction = action.endsWith('-next') ? limit : -limit
      if (action.startsWith('remote-')) { remotePage += direction; await refresh(); return }
      if (action.startsWith('queue-')) { queuePage += direction; await refresh(); return }
      if (action.startsWith('preview-')) { previewPage += direction; showPreview(); return }
      if (action === 'select-all' || action === 'select-none') {
        selected = new Set(action === 'select-all' ? candidates.filter(row=>row.state==='未送信').map(row=>row.item.id) : [])
        showPreview(); return
      }
      if (action === 'upload') {
        const group = crypto.randomUUID()
        const items = candidates.filter(row=>selected.has(row.item.id) && row.state==='未送信')
          .map(row=>({...row.item,group}))
        if (!snapshot?.meta.consent || !items.length) return
        if (!confirm(auth.identity?.email + ' に ' + items.length + ' 件を送信しますか？')) return
        await engine.enqueue(id,items)
        candidates = []; selected.clear(); at('sync-preview').replaceChildren(); return
      }
      if (action === 'remove-queued-cloud' || action === 'remove-queued-both') {
        const job = snapshot?.queue.find(item=>item.id===key && item.action==='upload')
        if (job) await requestDelete(id,job,action === 'remove-queued-both' && job.source === id)
        return
      }
      const row = snapshot?.catalog.find(item=>item.id===key)
      if (!row || row.state !== 'ready') return
      const item = queueItem(key,row.source_id ?? key,id)
      if (action === 'get') { await engine.enqueue(id,[{...item,action:'download'}]); return }
      if (action === 'local-delete') {
        if (confirm('取得済みの記録をこの端末から削除しますか？')) {
          await deleteLocal(item.sourceId,id); engine.localChanged(id)
        }
        return
      }
      if (action === 'cloud-delete' || action === 'both-delete') await requestDelete(id,item,action === 'both-delete')
    })
  }
  const unwatch = auth.watch(mount), unsync = engine.watch(()=>void refresh())
  addEventListener('online',refresh); addEventListener('offline',refresh)
  mount()
  return () => {
    closed = true; unwatch(); unsync(); removeEventListener('online',refresh); removeEventListener('offline',refresh)
    root.onclick = null; root.onchange = null
  }
}
