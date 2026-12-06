import type { Session } from './types'
import { displayGhostCode, ghostCode, ghostEligible, isRaceMode, raceModeLabels, validateSharedGhost, validateGhostSummary,
  type GhostOpponent, type GhostSummary, type RaceMode } from './ghost'
import { esc, empty, head, metric, num, options, percent, table } from './view'
import { modeLabels } from './words'

export type GhostTTL = '1d' | '7d' | '30d' | 'forever'
type Share = { code: string; summary: GhostSummary }
export type GhostChoice = { opponent: GhostOpponent; issue: (ttl: GhostTTL, signal: AbortSignal)=>Promise<unknown> }
type Lobby = {
  cloud: boolean; signedIn: boolean; choice: GhostChoice | null; code: string
  preview: boolean; previewed: () => void
  remember: (code: string)=>void; login: ()=>void; history: ()=>void; local: ()=>Promise<Session[]>
  mode: RaceMode; chooseMode: (mode: RaceMode)=>void
  choose: (id: string)=>void; start: (ghost: GhostOpponent,mode: RaceMode,code?: string)=>void
  fetch: (code: string,download: boolean,signal: AbortSignal)=>Promise<unknown>
  list: (signal: AbortSignal)=>Promise<unknown>; revoke: (id: string,signal: AbortSignal)=>Promise<void>
}
const day = (n: number) => new Date(n).toLocaleString('ja-JP')
const expiry = (v: string|null) => v ? day(Date.parse(v)) : '無期限'
const durations: [GhostTTL,string][] = [['1d','24時間'],['7d','7日間'],['30d','30日間'],['forever','無期限']]

function packet(raw: unknown) {
  if (!raw || typeof raw !== 'object') throw new Error('共有情報を読み込めません。')
  const row=raw as Record<string,unknown>
  if (row.error === 'unavailable') throw new Error('利用できない対戦コードです。入力、有効期限、共有状態を確認してください。')
  if (row.error === 'limited') throw new Error('利用回数の上限に達しました。時間をおいて再試行してください。')
  if (row.error === 'share-limit') throw new Error('共有中のゴーストは16件までです。')
  if (row.error === 'source-unavailable') throw new Error('共有元の競技記録を利用できません。')
  if (row.error === 'invalid-issue') throw new Error('発行条件または元の記録と対戦データの対応を確認できません。')
  if (row.error === 'too-large') throw new Error('共有データが256 KiBの上限を超えています。')
  if (row.error === 'retry') throw new Error('コードを発行できませんでした。もう一度試してください。')
  if (row.error) throw new Error('共有情報を読み込めません。')
  return row
}
function share(raw: unknown): Share {
  const value=packet(raw)
  const code=typeof value.code === 'string' ? ghostCode(value.code) : null
  if (!code) throw new Error('対戦コードを読み込めません。')
  return {code,summary:validateGhostSummary(value.summary)}
}
export function decodeGhostShare(raw: unknown, expected?: GhostSummary): GhostOpponent {
  const value=packet(raw)
  const summary=validateGhostSummary(value.summary)
  const data=validateSharedGhost(value.data)
  if ((expected && expected.id!==summary.id) || summary.discipline!==data.discipline || summary.count!==data.words.length ||
      summary.date!==data.date || summary.score!==data.score || summary.anwpm!==data.anwpm || summary.nAccuracy!==data.nAccuracy)
    throw new Error('対戦データの概要と内容が一致しません。')
  return {id:summary.id,name:summary.name,origin:'shared',data}
}
function summaryView(s: GhostSummary, shared = true) {
  return '<h3>'+esc(s.name)+'</h3><p>'+modeLabels[s.discipline]+' · '+s.count+' 問 · '+esc(day(s.date))+'</p>'+
    '<div class="metrics">'+metric('Score',num(s.score))+metric('ANWPM',num(s.anwpm))+metric('正規化正確率',percent(s.nAccuracy))+'</div>'+
    (shared ? '<p class="hint">有効期限 '+esc(expiry(s.expiresAt))+'</p>' : '')
}
function copyButtons(code: string) {
  return '<button data-copy-code="'+esc(code)+'">コードをコピー</button> <button data-copy-url="'+esc(code)+'">対戦URLをコピー</button>'
}
export function renderGhostLobby(root: HTMLElement, hooks: Lobby) {
  const page=new AbortController()
  let shown: {summary:GhostSummary;code:string} | null=null
  let busy=false
  root.innerHTML=head('ゴースト対戦','保存した競技の問題順で、過去の自分や友達と対戦できます。')+
    '<div class="controls"><label>対戦方式<select id="ghost-race-mode">'+options(Object.entries(raceModeLabels),hooks.mode)+'</select></label></div>'+
    '<section class="panel"><h2>対戦コード</h2><form id="ghost-code-form" class="controls">'+
    '<label>対戦コード<input id="ghost-code" autocomplete="off" autocapitalize="characters" maxlength="64" value="'+esc(hooks.code)+'"></label>'+
    '<button>対戦相手を確認</button></form>'+
    (!hooks.signedIn ? '<p class="hint">'+(hooks.cloud?'コードを使うにはログインしてください。':'対戦コードはクラウド接続版で利用できます。')+'</p>' : '')+
    (!hooks.signedIn && hooks.cloud ? '<button id="ghost-login">アカウントを開く</button>' : '')+
    '<div id="ghost-preview"></div><p id="ghost-status" role="status"></p></section><div id="ghost-source-panel"></div>'+
    '<section class="panel"><h2>自分の競技記録</h2><div id="ghost-local"></div><button id="ghost-history-open">対戦履歴</button></section>'+
    (hooks.signedIn ? '<section class="panel"><h2>共有中のゴースト</h2><p class="hint">共有解除後も取得済みのデータは相手の端末に残る場合があります。</p><button id="ghost-shares-load">共有一覧を更新</button><div id="ghost-shares"></div></section>' : '')
  const el=<T extends HTMLElement=HTMLElement>(id:string)=>root.querySelector<T>('#'+id)!
  function message(text: string) { if (!page.signal.aborted) el('ghost-status').textContent=text }
  async function run(work: () => Promise<void>) {
    if (busy || page.signal.aborted) return
    busy=true
    message('処理中…')
    try { await work(); if (!page.signal.aborted && el('ghost-status').textContent==='処理中…') message('') }
    catch(error) { message(error instanceof Error ? error.message : String(error)) }
    finally { busy=false }
  }
  async function loadShares() {
    const result=await hooks.list(page.signal)
    if (page.signal.aborted) return
    if (!Array.isArray(result)) throw new Error('共有一覧を読み込めません。')
    const shares=result.map(share)
    el('ghost-shares').innerHTML=shares.length ? table(['コード','競技','Score','有効期限','操作'],shares.map(item=>[
      esc(displayGhostCode(item.code)),modeLabels[item.summary.discipline],num(item.summary.score),esc(expiry(item.summary.expiresAt)),
      copyButtons(item.code)+' <button data-revoke="'+esc(item.summary.id)+'">共有解除</button>'
    ])) : empty('有効な共有はありません。')
  }
  const input=el<HTMLInputElement>('ghost-code')
  const selectMode=el<HTMLSelectElement>('ghost-race-mode')
  function chosenMode() { return isRaceMode(selectMode.value) ? selectMode.value : hooks.mode }
  selectMode.onchange=()=>hooks.chooseMode(chosenMode())
  el('ghost-login')?.addEventListener('click',hooks.login)
  el('ghost-history-open').onclick=hooks.history
  el('ghost-shares-load')?.addEventListener('click',()=>void run(loadShares))
  input.oninput=()=>{ shown=null; el('ghost-preview').replaceChildren(); hooks.remember(input.value) }
  const form = el<HTMLFormElement>('ghost-code-form')
  form.onsubmit=event=>{
    event.preventDefault()
    void run(async()=>{
      shown=null; el('ghost-preview').replaceChildren()
      if (!hooks.signedIn) throw new Error('対戦コードを使うにはログインしてください。')
      try {
        const code=ghostCode(input.value)
        if (!code) throw new Error('12文字の対戦コードを入力してください。')
        const value=packet(await hooks.fetch(code,false,page.signal))
        if (page.signal.aborted || ghostCode(input.value)!==code) return
        const summary=validateGhostSummary(value.summary)
        shown={summary,code}
        el('ghost-preview').innerHTML=summaryView(summary)+'<button class="primary" id="ghost-start-shared">このゴーストと対戦</button>'
      } finally { if (!page.signal.aborted) hooks.previewed() }
    })
  }
  if (hooks.choice) {
    const {opponent}=hooks.choice, data=opponent.data
    el('ghost-source-panel').innerHTML='<section class="panel"><h2>選んだ記録</h2>'+
      summaryView({id:opponent.id,name:opponent.name,expiresAt:null,discipline:data.discipline,date:data.date,
        score:data.score,anwpm:data.anwpm,nAccuracy:data.nAccuracy,count:data.words.length},false)+
      '<button class="primary" id="ghost-start-local">自分の記録と対戦</button>'+
      (hooks.signedIn ? '<div class="controls"><label>共有の有効期限<select id="ghost-ttl">'+options(durations,'7d')+
        '</select></label><button id="ghost-issue">対戦コードを発行</button></div>' : '')+
      '<div id="ghost-issued"></div></section>'
  }
  el('ghost-local').innerHTML=empty('読み込み中…')
  void hooks.local().then(rows=>{
    if (page.signal.aborted) return
    const eligible=rows.filter(ghostEligible)
    const best=new Map<string,Session>()
    for (const s of eligible) if (!best.has(s.discipline!) || s.score!>best.get(s.discipline!)!.score!) best.set(s.discipline!,s)
    const list=(records: Session[])=>table(['日時','種目','Score','操作'],records.map(row=>[
      esc(day(row.date)), modeLabels[row.discipline!], num(row.score), '<button data-own-ghost="'+esc(row.id)+'">ゴーストを作成</button>'
    ]))
    el('ghost-local').innerHTML=eligible.length ? '<h3>種目別自己ベスト</h3>'+list([...best.values()])+
      '<h3>最近の完走</h3>'+list(eligible.slice(-25).reverse()) : empty('対象になる競技の完走記録がありません。')
  },error=>message(error instanceof Error ? error.message : String(error)))
  if (hooks.signedIn) void loadShares().catch(error=>message(error instanceof Error ? error.message : String(error)))
  const click=(event: Event)=>{
    const btn=(event.target as HTMLElement).closest<HTMLButtonElement>('button')
    if (!btn || busy) return
    if (btn.dataset.ownGhost) { hooks.choose(btn.dataset.ownGhost); return }
    if (btn.id==='ghost-start-local' && hooks.choice) { hooks.start(hooks.choice.opponent,chosenMode()); return }
    if (btn.id==='ghost-start-shared' && shown) {
      const selection=shown
      const mode=chosenMode()
      void run(async()=>{
        const result=decodeGhostShare(await hooks.fetch(selection.code,true,page.signal),selection.summary)
        if (!page.signal.aborted && shown===selection) hooks.start(result,mode,selection.code)
      })
    }
    if (btn.id==='ghost-issue' && hooks.choice) void run(async()=>{
      if (!confirm('コードを知るログインユーザーに表示名、競技成績、問題、読みの進捗・ミスの時刻を共有しますか？')) return
      const result=share(await hooks.choice!.issue(el<HTMLSelectElement>('ghost-ttl').value as GhostTTL,page.signal))
      if (page.signal.aborted) return
      el('ghost-issued').innerHTML='<p>対戦コード <strong>'+esc(displayGhostCode(result.code))+'</strong> · 有効期限 '+esc(expiry(result.summary.expiresAt))+'</p>'+copyButtons(result.code)
      await loadShares()
      message('対戦コードを発行しました。')
    })
    if (btn.dataset.copyCode || btn.dataset.copyUrl) void run(async()=>{
      const code=displayGhostCode(btn.dataset.copyCode ?? btn.dataset.copyUrl!)
      const url=new URL(location.href)
      url.search=''; url.hash='ghost='+code
      const value=btn.dataset.copyCode ? code : url.href
      try { await navigator.clipboard.writeText(value); message('コピーしました。') }
      catch { message(value) }
    })
    if (btn.dataset.revoke && confirm('このコードの共有を解除しますか？')) void run(async()=>{
      await hooks.revoke(btn.dataset.revoke!,page.signal)
      if (!page.signal.aborted) el('ghost-issued')?.replaceChildren()
      await loadShares()
      message('共有を解除しました。')
    })
  }
  root.addEventListener('click',click)
  if (hooks.signedIn && hooks.preview) form.requestSubmit()
  return ()=>{page.abort();root.removeEventListener('click',click)}
}
