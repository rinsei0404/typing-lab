import type { Analysis, ContextReport } from './analysis'
import type { StabilityReport } from './stability'
import { renderContext, renderStability } from './stability-view'
import { BACKUP_FORMAT, BACKUP_VERSION, csv, singlePlayBackup } from './backup'
import { currentOwner, useOwner, saveDraft, recoverDrafts, deleteLocal, clearRecords, getPlay, getSession, localCloudPage, openDB, personalBest, pref, savePlay, savePref, sessionsIn, settingsFromDB } from './db'
import { getCloudAuth, takeEmailLink } from './cloud-auth'
import { renderAccount } from './cloud-view'
import { decodeGhostShare, renderGhostLobby, type GhostTTL } from './ghost-view'
import { ghostEligible, ghostPrompts, GHOST_MAX_BYTES, matchOutcome, raceDisplayLabels, raceModeLabels, raceSettingsFrom,
  type GhostData, type GhostOpponent, type RaceMode, type RaceSettings } from './ghost'
import { attachGhostGapChart, attachRaceLane, ghostHistoryTable, ghostResultHTML, raceCursor, raceLane } from './race-view'
import { cloudId, type CloudPrepared } from './cloud-format'
import { createSync } from './sync'
import { renderSyncPanel } from './sync-view'
import { syncMeta, syncOptions, syncSnapshot } from './sync-store'
import type { Owner } from './sync-types'
import { score, stats } from './metrics'
import { comparisonRequest, replay, validTiming, type Comparison } from './replay'
import { bandTitles, renderReplay } from './result-view'
import { Recorder } from './play'
import { createPracticeIndex, practiceDefaults, practiceSet, type PracticeIndex } from './practice'
import { practiceButton, practiceDetails, practiceLabels, setupPractice, targetLabel } from './practice-view'
import { paceReport, validPaceTarget } from './pace'
import { attachTypingTrack, renderPaceResult } from './pace-view'
import { makePlayback } from './playback'
import { renderPlayback, type PlaybackPosition } from './playback-view'
import { playModeLabels, renderRollover, setupOccurrences } from './research-view'
import { renderResultSpeed } from './speed-view'
import type { RolloverReport } from './motion'
import type { CompletionReport } from './completion'
import type { Occurrences, WordScene } from './occurrences'
import { bindQuestions, describeQuestions, questionControls, questionWarning, showQuestionAvailability } from './question-view'
import type { PracticeReport, WeaknessReport } from './practice-report'
import { preferenceOptions } from './roman'
import { competitionCounts, defaults, questionModes, SCORE_VERSION, TARGET, timingBands, timingDefaults, type AnalysisScope, type PlayStatus, type KeyInput, type Play, type PracticePlan,
  type QuestionFilter, type QuestionMode, type RunRules, type Session, type Settings, type TimingScale } from './types'
import { defaultDecks, defaultQuestions, filterDeck, modeLabels, prepareDeck, prepareDecks, randomSet, validQuestions, type Prompt } from './words'
import { chart, download, el, empty, esc, head, keyboard, labelKey, matrix, metric, num, options, percent, series, table, unit,
  type KeyMetric, type PairMetric, type Series } from './view'
import type { Job } from './worker'

declare const __WORKER_SOURCE__: string
const screen = el('screen')
const nav = document.querySelector('nav')!
type Page = 'home' | 'practice' | 'play' | 'result' | 'history' | 'keys' | 'grams' | 'words' | 'stability' | 'rollover' | 'settings' | 'playback' | 'account' | 'completion' | 'ghost' | 'ghost-history'
let page: Page = 'home'
let emailLink = takeEmailLink()
let ghostCodeInput = takeGhostCode()
let ghostRaceChoice: RaceMode | undefined
let ghostLinkPending = Boolean(ghostCodeInput)
let ghostLoginReturn = false
let ghostSource: {record:Play; opponent:GhostOpponent; storedId?:string} | null = null
let ticket: {id:string;code:string} | null = null
let ghostHistoryFilter = ''
let settings: Settings = structuredClone(defaults)
let rawDecks: Record<QuestionMode, unknown> = defaultDecks
let deck: Prompt[] = []
let standardDeck: Prompt[] = []
let launch: { mode: 'competition' | 'custom'; discipline: QuestionMode; keys: number; ghost: boolean; score: number } =
  { mode: 'competition', discipline: 'words', keys: TARGET, ghost: false, score: 450 }
let questions = structuredClone(defaultQuestions)
let practiceIndex: { source: Prompt[]; key: string; promise: Promise<PracticeIndex> } | null = null
let settingsDeckMode: QuestionMode = 'words'
let historyQuestionMode = 'all'
let historyLength = 'all'
let historyMin = 10
let historyMax = 20
let practiceDraft = structuredClone(practiceDefaults)
let analysisMode: AnalysisScope = 'competition'
let analysisDiscipline: QuestionMode | 'all' = 'all'
let historyDiscipline: QuestionMode = 'words'
let ignoreStartSpace = false
let ready = false
let recorder: Recorder | null = null
let play: Play | null = null
let pendingSave = false
let dataBusy = false
let best: Partial<Record<QuestionMode, number | null>> = {}
let noticeTimer: ReturnType<typeof setTimeout>
let countTimer: ReturnType<typeof setTimeout>
let finishTimer: ReturnType<typeof setTimeout> | null = null
let audio: AudioContext | null = null
const background = new Set<() => void>()
let generation = 0
let chartObserver: ResizeObserver | null = null
let disposeReplay: (() => void) | null = null
let dateFrom = ''
let dateTo = ''
let gramFilter: 'all' | 'clean' | 'missed' = 'all'
let cache: { key: string; data: Analysis } | null = null
let resultSaved = false
let recordOwner: Owner = null
let autoAtStart = Promise.resolve(false)
let analysisStatus: PlayStatus = 'all'
let cloudMissing: number | null = null
const startupAuth = getCloudAuth()
const engine = startupAuth ? createSync(startupAuth, {
  prepare: (id,owner,signal) => runJob<CloudPrepared>({type:'cloud-prepare',id,owner},false,signal),
  decode: (id,metadata,file,signal) => runJob<Play>({type:'cloud-decode',id,metadata,file},false,signal),
  changed: (owner,history) => { void refreshAccount(owner,history).catch(e=>notify(message(e))) }
}) : undefined
const storageState = () => ready ? '保存先 利用可能' : '保存先を確認中'
const isLocked = () => !!recorder || pendingSave || dataBusy
const themeMedia = matchMedia('(prefers-color-scheme: dark)')

function notify(value: string) {
  el('notice').textContent = value
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { el('notice').textContent = '' }, 6200)
}
const message = (error: unknown) => error instanceof Error || error instanceof DOMException ? error.message : String(error)
function theme() {
  document.documentElement.dataset.theme = settings.theme === 'system' ? (themeMedia.matches ? 'dark' : 'light') : settings.theme
}
themeMedia.addEventListener('change', theme)
function runJob<T>(job: Job, cancellable = false, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  const url = URL.createObjectURL(new Blob([__WORKER_SOURCE__], { type: 'text/javascript' }))
  return new Promise<T>((resolve, reject) => {
    let worker: Worker
    try { worker = new Worker(url) } catch (error) { URL.revokeObjectURL(url); reject(error); return }
    const finish = () => {
      worker.terminate()
      URL.revokeObjectURL(url)
      background.delete(cancel)
      signal?.removeEventListener('abort',cancel)
    }
    const cancel = () => { finish(); reject(new Error('集計を切り替えました。')) }
    if (cancellable) background.add(cancel)
    signal?.addEventListener('abort',cancel,{once:true})
    worker.onmessage = ({ data }) => {
      finish()
      if ('error' in data) reject(new Error(data.error))
      else resolve(data.result)
    }
    worker.onerror = (error) => { finish(); reject(new Error(error.message || '分析処理を起動できませんでした。')) }
    worker.postMessage({ ...job, owner:job.owner === undefined ? currentOwner() : job.owner, status:job.status ?? analysisStatus })
  })
}
function enter(next: Page) {
  if (isLocked() && !(next === 'play' || next === 'result')) return
  generation++
  for (const cancel of background) cancel()
  chartObserver?.disconnect()
  chartObserver = null
  disposeReplay?.()
  disposeReplay = null
  window.scrollTo(0, 0)
  if (page === 'account' && next !== 'account') ghostLoginReturn = false
  page = next
  for (const a of nav.querySelectorAll('a')) {
    if (a.dataset.nav === next) a.setAttribute('aria-current', 'page')
    else a.removeAttribute('aria-current')
  }
  if (next === 'home') home()
  else if (next === 'practice') practiceScreen()
  else if (next === 'history') historyScreen()
  else if (next === 'keys' || next === 'grams' || next === 'words' || next === 'stability' || next === 'rollover') analysisScreen(next)
  else if (next === 'settings') settingsScreen()
  else if (next === 'account') accountScreen()
  else if (next === 'ghost') ghostScreen()
  else if (next === 'ghost-history') ghostHistoryScreen()
  else if (next === 'completion') completionScreen()
  else if (next === 'result') resultScreen()
}
async function openPlayback(record: Play | string, position: PlaybackPosition = {}, cloudOwner?: string) {
  if (isLocked()) return
  const previous = page
  enter('playback')
  const token = generation
  screen.innerHTML = head('リプレイ', 'プレーの記録を読み込み中…')
  try {
    const session = typeof record === 'string' ? await getSession(record) : record.session
    if (!session) throw new Error('このプレーの記録が見つかりません。')
    const found = typeof record === 'string' ? await getPlay(session) : record
    if (token !== generation) return
    const auth = cloudOwner ? getCloudAuth() : undefined
    if (cloudOwner && auth?.identity?.id !== cloudOwner) { enter('account'); return }
    screen.innerHTML = head('リプレイ', fullDate(session.date) + ' · ' + playModeLabels[session.mode] + ' · ' + describeQuestions(session.questions)) + '<div id="playback-body"></div>'
    const dispose = renderPlayback(el('playback-body'), found, position, () => enter(previous))
    const stop = auth?.watch(account => { if (!account || account.id !== cloudOwner || !account.confirmed || account.needsPassword) enter('account') })
    disposeReplay = () => { stop?.(); dispose() }
  } catch (error) {
    if (token !== generation) return
    screen.innerHTML = head('リプレイ', message(error)) + '<button id="back-from-replay">戻る</button>'
    el('back-from-replay').onclick = () => enter(previous)
  }
}
function accountScreen() {
  screen.innerHTML = head('アカウントとクラウド保存', '端末の履歴はゲスト用とログインアカウント別に保存します。') + '<div id="sync-panel"></div><div id="cloud-panel"></div>'
  const closeAccount = renderAccount(el('cloud-panel'), startupAuth, emailLink, {
    home: () => enter('home'), local: offset => localCloudPage(offset,null),
    prepare: id => runJob<CloudPrepared>({ type: 'cloud-prepare', id,owner:null }, true),
    consent: (id,value) => engine?.recordConsent(id,value),
    sync: () => engine?.wake(true),
    decode: (id, metadata, file) => runJob<Play>({ type: 'cloud-decode', id, metadata, file }, true),
    replay: (record, account) => void openPlayback(record, {}, account),
    ghost: (record,id) => void chooseGhost(record,id),
    ghostLocal: async id => {
      const owner = currentOwner(), token = generation
      const s = await getSession(id, null)
      if (!s) return
      const record = await getPlay(s, null)
      if (owner === currentOwner() && token === generation) await chooseGhost(record)
    },
    export: record => download('typing-lab-cloud-backup.json', JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION,
      plays: [record] }), 'application/json')
  })
  const closeSync = startupAuth && engine ? renderSyncPanel(el('sync-panel'), startupAuth, engine) : undefined
  disposeReplay = () => { closeAccount(); closeSync?.() }
  emailLink = undefined
}
document.querySelector('.top')!.addEventListener('click', (event) => {
  const a = (event.target as HTMLElement).closest<HTMLAnchorElement>('[data-nav]')
  if (!a) return
  event.preventDefault()
  enter(a.dataset.nav as Page)
})
window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#ghost=')) {
    ghostCodeInput = takeGhostCode()
    ghostLinkPending = Boolean(ghostCodeInput)
    enter('ghost')
    return
  }
  if (!location.hash.startsWith('#account&')) return
  emailLink = takeEmailLink()
  enter('account')
})
function takeGhostCode() {
  const fragment=location.hash
  if (!fragment.startsWith('#ghost=')) return ''
  history.replaceState(history.state,'',location.pathname+location.search)
  try { return decodeURIComponent(fragment.slice(7)).slice(0,64) } catch { return '' }
}
function ghostAccount(signal?: AbortSignal) {
  const owner=currentOwner()
  if (!owner || !startupAuth) throw new Error('この操作にはログインが必要です。')
  return startupAuth.api(owner,signal)
}
function ghostScreen() {
  const owner=currentOwner()
  const choice=ghostSource
  disposeReplay=renderGhostLobby(screen,{
    cloud:!!startupAuth,signedIn:!!owner,code:ghostCodeInput,
    choice:choice ? {opponent:choice.opponent,issue:(ttl,signal)=>issueGhost(choice,ttl,signal)} : null,
    preview: ready && ghostLinkPending, previewed: () => { ghostLinkPending = false },
    remember: code => { ghostCodeInput = code; ghostLinkPending = false },
    login: () => { ghostLoginReturn = true; enter('account') }, history: () => enter('ghost-history'),
    local:()=>sessionsIn(0,Number.MAX_SAFE_INTEGER,'competition',owner),
    mode: ghostRaceChoice ?? raceSettingsFrom(settings).mode, chooseMode: mode => { ghostRaceChoice = mode },
    choose:id=>void chooseGhost(id),start:startGhost,
    fetch:async (code,download,signal)=>(await ghostAccount(signal)).ghostFetch(code,download),
    list:async signal=>(await ghostAccount(signal)).ghostList(),
    revoke:async (id,signal)=>(await ghostAccount(signal)).ghostRevoke(id)
  })
}
async function chooseGhost(source: Play | string, storedId?: string) {
  const token=generation
  const owner=currentOwner()
  try {
    const session=typeof source==='string' ? await getSession(source,owner) : source.session
    if (!session || !ghostEligible(session)) throw new Error('ゴーストにできるのは現在の競技方式で完走した記録です。')
    const record=typeof source==='string' ? await getPlay(session,owner) : source
    const data=await runJob<GhostData>({type:'ghost-extract',play:record},true)
    if (token!==generation || owner!==currentOwner()) return
    ghostSource={record,storedId,opponent:{id:'local:'+record.session.id,name:'過去の自分',origin:'local',data}}
    enter('ghost')
    el('ghost-source-panel')?.scrollIntoView({block:'nearest'})
  } catch(error) { if (token===generation) notify(message(error)) }
}
async function issueGhost(choice: NonNullable<typeof ghostSource>, ttl: GhostTTL, signal: AbortSignal) {
  const owner=currentOwner()
  const api=await ghostAccount(signal)
  const timings=choice.opponent.data.words.map(({progress,misses})=>({progress,misses}))
  if (new TextEncoder().encode(JSON.stringify(timings)).byteLength>GHOST_MAX_BYTES)
    throw new Error('この記録は共有データの上限を超えています。')
  const id=choice.storedId ?? await cloudId(choice.record.session.id)
  const { packed }=await runJob<{packed:CloudPrepared}>({type:'ghost-pack',play:choice.record},false,signal)
  if (packed.id!==id) throw new Error('元の記録とクラウドIDが一致しません。')
  const remote=await api.metadata(id)
  if (remote && (remote.manifest.raw_sha256!==packed.metadata.manifest.raw_sha256 ||
      remote.manifest.meta_sha256!==packed.metadata.manifest.meta_sha256))
    throw new Error('同じIDのクラウド記録と内容が異なります。')
  if (!remote) {
    if (choice.storedId) throw new Error('元のクラウド記録を利用できません。')
    if (!confirm('発行前に元の競技記録を本人専用のクラウドへ保存しますか？ 生ログは共有相手に送られません。'))
      throw new Error('対戦コードの発行を取り消しました。')
    if (!(await api.list(0)).cloud_enabled) throw new Error('アカウント画面でクラウド保存に同意してから発行してください。')
    const upload = () => api.save(packed,(id,metadata,file)=>runJob<Play>({type:'cloud-decode',id,metadata,file},false,signal))
    if (navigator.locks) await navigator.locks.request('typing-lab:sync:' + owner, {signal}, upload)
    else await upload()
    engine?.wake(true)
  }
  return api.ghostIssue(id,packed.metadata.manifest.raw_sha256,ttl,timings)
}
function startGhost(opponent: GhostOpponent, mode: RaceMode, code?: string) {
  if (!ready || isLocked()) return
  try {
    const prompts=ghostPrompts(opponent.data,settings.preferences)
    if (code) ticket={id:opponent.id,code}
    begin(null,prompts,{modes:[opponent.data.discipline],length:null},undefined,{opponent,mode})
  } catch(error) { notify(message(error)) }
}
async function rematch(opponent: GhostOpponent, mode: RaceMode) {
  if (opponent.origin==='local') { startGhost(opponent,mode); return }
  if (ticket?.id!==opponent.id) { enter('ghost'); notify('再戦する対戦コードを入力してください。'); return }
  const token=generation
  const code=ticket.code
  try {
    const fresh=decodeGhostShare(await (await ghostAccount()).ghostFetch(code,true))
    if (fresh.id!==opponent.id) throw new Error('共有記録が変わりました。')
    if (token===generation) startGhost(fresh,mode,code)
  } catch(error) { if(token===generation) notify(message(error)) }
}
function ghostHistoryScreen() {
  const token=generation, owner=currentOwner()
  screen.innerHTML=head('ゴースト対戦履歴','対戦の成績を同じゴーストごとに確認できます。')+
    '<div class="controls"><button id="ghost-history-back">ゴースト対戦へ</button><label>対戦相手<select id="match-filter"></select></label></div>'+
    '<div class="metrics" id="match-stats"></div><canvas id="match-chart" class="chart" role="img" aria-label="対戦Scoreの推移"></canvas>'+
    '<div class="controls"><button id="match-prev">前へ</button><span id="match-page"></span><button id="match-next">次へ</button></div>'+
    '<div id="match-list"></div>'
  el('ghost-history-back').onclick=()=>enter('ghost')
  void sessionsIn(0,Number.MAX_SAFE_INTEGER,'ghost',owner).then(rows=>{
    if (token!==generation) return
    const select=el<HTMLSelectElement>('match-filter')
    const labels=new Map(rows.flatMap(s=>s.ghost ? [[s.ghost.id,s.ghost.name+' · '+s.ghost.id] as [string,string]] : []))
    select.innerHTML=options([['','すべて'],...labels],ghostHistoryFilter)
    const canvas=el<HTMLCanvasElement>('match-chart')
    let offset=0
    let scored: Session[]=[]
    function paint() {
      const visible=rows.filter(s=>!select.value || s.ghost?.id===select.value)
      scored=visible.filter(s=>s.status==='complete' && s.score!==null && s.ghost?.outcome!=='unscored')
      const won=scored.filter(s=>s.ghost?.outcome==='win').length
      el('match-stats').innerHTML=metric('対戦数',String(visible.length))+metric('勝率',percent(scored.length?won/scored.length:null))+
        metric('判定対象',String(scored.length))
      canvas.hidden=!scored.length
      if (!canvas.hidden) chart(canvas,scored,'score')
      const last=visible.length-offset
      el('match-list').innerHTML=last ? ghostHistoryTable(visible.slice(Math.max(0,last-25),last)) : empty('対戦記録がありません。')
      el('match-page').textContent=last ? (offset+1)+'–'+Math.min(offset+25,visible.length)+' / '+visible.length : '0件'
      el<HTMLButtonElement>('match-prev').disabled=offset===0
      el<HTMLButtonElement>('match-next').disabled=offset+25>=visible.length
    }
    select.onchange=()=>{ghostHistoryFilter=select.value; offset=0; paint()}
    el('match-prev').onclick=()=>{offset-=25;paint()}
    el('match-next').onclick=()=>{offset+=25;paint()}
    el('match-list').onclick=event=>{
      const btn=(event.target as HTMLElement).closest<HTMLButtonElement>('button')
      if (!btn) return
      void (async()=>{
        try {
          if (btn.dataset.matchDelete && confirm('この端末の対戦記録を削除しますか？')) {
            await deleteLocal(btn.dataset.matchDelete,owner)
            if (token===generation) {cache=null; enter('ghost-history')}
          }
          if (btn.dataset.match) {
            const session=rows.find(row=>row.id===btn.dataset.match)
            if (!session) return
            const record=await getPlay(session,owner)
            if (token===generation) {play=record; resultSaved=true; enter('result')}
          }
        } catch(error) { if(token===generation) notify(message(error)) }
      })()
    }
    chartObserver=new ResizeObserver(()=>{if(!canvas.hidden)chart(canvas,scored,'score')})
    chartObserver.observe(canvas)
    paint()
  },error=>{if(token===generation)el('match-list').innerHTML=empty(message(error))})
}

function home() {
  const competition = launch.mode === 'competition'
  const modeChoices = questionModes.map(mode => [mode, modeLabels[mode] + '（' + competitionCounts[mode] + '問）'] as [string, string])
  screen.innerHTML = `<section class="panel arena">
    <div class="arena-top"><span class="arena-status">ローマ字タイピング</span><span id="db-ready">${storageState()}</span></div>
    <div class="arena-center intro">
      <h1>タイピング計測</h1>
      <p class="muted">速度と正確さを測り、打鍵ログを苦手な並びの練習に活かす。</p>
      <button class="primary" id="begin" disabled>プレーを開始</button>
      <div class="hint"><kbd>Space</kbd> で開始、<kbd>Esc</kbd> で中断</div>
    </div>
    <div class="arena-foot"><span>ランダム出題</span></div>
  </section>
  <section class="panel"><div class="controls"><label>プレー種別<select id="play-kind">${options([['competition', '競技'], ['custom', 'カスタム']], launch.mode)}</select></label>
    <label>競技種目${competition ? '' : '（ペース目標参照用）'}<select id="competition-mode">${options(modeChoices, launch.discipline)}</select></label></div>
    ${competition ? '<p class="hint">競技は種目の標準問題集を使用します。</p><p id="competition-count" class="hint"></p><p id="competition-warning" class="danger" hidden></p>' :
      questionControls(questions) + '<div class="controls"><label>終了する最短打鍵数<input id="custom-goal" type="number" min="1" step="1" list="custom-goals" value="' +
      (Number.isFinite(launch.keys) ? launch.keys : '') + '"><datalist id="custom-goals"><option value="300"><option value="500"><option value="1000"><option value="2000"></datalist></label></div>'}
    <div class="controls"><label><input type="checkbox" id="pace-enabled" ${launch.ghost ? 'checked' : ''}> ペースゴースト</label>
      <label>目標 Score<input id="pace-target" type="number" min="0" step="any" value="${validPaceTarget(launch.score) ? launch.score : ''}" ${launch.ghost ? '' : 'disabled'}></label>
      <button id="pace-best" ${validPaceTarget(best[launch.discipline]) ? '' : 'disabled'}>種目の自己ベストを目標にする</button></div>
    <p id="pace-warning" class="danger" hidden></p></section>
  <div class="metrics">${metric(modeLabels[launch.discipline] + 'の競技自己ベスト', num(best[launch.discipline]))}${metric('開始前カウントダウン', settings.countdown + ' 秒')}
    ${metric('ミス音', settings.missSound.enabled ? 'ON' : 'OFF')}</div>`
  const button = el<HTMLButtonElement>('begin')
  button.onclick = () => begin()
  const refresh = () => {
    const filter = competition ? { modes: [launch.discipline], length: null } : questions
    if (competition) {
      const count = filterDeck(standardDeck, filter).length
      const needed = competitionCounts[launch.discipline]
      el('competition-count').textContent = '標準問題集 ' + count + ' 問 · 終了条件 ' + needed + ' 問'
      const warning = el('competition-warning')
      warning.hidden = !ready || count >= needed
      warning.textContent = 'この種目には異なる問題が ' + needed + ' 問必要です。'
      button.disabled = !ready || count < needed
    } else {
    const pool = filterDeck(deck, filter)
    const keys = pool.reduce((sum, p) => sum + p.word.min, 0)
    const warning = questionWarning(filter) ||
      (!Number.isSafeInteger(launch.keys) || launch.keys < 1 ? '終了する最短打鍵数は正の整数で指定してください。' :
      ready && keys < launch.keys ? pool.length ? '該当問題の最短打鍵数が指定値に届きません。' : '条件に該当する問題がありません。' : '')
    showQuestionAvailability(screen, pool.length, keys, warning)
    button.disabled = !ready || Boolean(warning)
    }
    const warning = el('pace-warning')
    warning.hidden = !launch.ghost || validPaceTarget(launch.score)
    warning.textContent = '目標 Score は正の数を入力してください。'
    button.disabled ||= !warning.hidden
  }
  el<HTMLSelectElement>('play-kind').onchange = e => {
    launch.mode = (e.currentTarget as HTMLSelectElement).value as typeof launch.mode
    rememberLaunch()
    home()
  }
  el<HTMLSelectElement>('competition-mode').onchange = e => {
    launch.discipline = (e.currentTarget as HTMLSelectElement).value as QuestionMode
    historyDiscipline = launch.discipline
    rememberLaunch()
    home()
  }
  const pace = el<HTMLInputElement>('pace-target')
  el<HTMLInputElement>('pace-enabled').onchange = e => {
    launch.ghost = (e.currentTarget as HTMLInputElement).checked
    pace.disabled = !launch.ghost
    rememberLaunch()
    refresh()
  }
  pace.oninput = () => { launch.score = pace.valueAsNumber; rememberLaunch(); refresh() }
  el('pace-best').onclick = () => {
    const target = best[launch.discipline]
    if (validPaceTarget(target)) {
      launch.ghost = true
      launch.score = target
      rememberLaunch()
      home()
    }
  }
  if (!competition) {
    const goal = el<HTMLInputElement>('custom-goal')
    goal.oninput = () => { launch.keys = goal.valueAsNumber; rememberLaunch(); refresh() }
    bindQuestions(screen, filter => { rememberQuestions(filter); refresh() })
  }
  refresh()
}
function rememberLaunch() {
  if (ready && Number.isSafeInteger(launch.keys) && launch.keys > 0 && validPaceTarget(launch.score))
    void savePref('launch', { ...launch }).catch(error => notify(message(error)))
}
function rememberQuestions(filter: QuestionFilter) {
  const previous = JSON.stringify(questions)
  questions = filter
  if (ready && validQuestions(filter) && JSON.stringify(filter) !== previous)
    void savePref('question-filter', filter).catch(error => notify(message(error)))
}
function indexForDeck(filter: QuestionFilter, pool = filterDeck(deck, filter)) {
  const key = JSON.stringify(filter)
  if (practiceIndex?.source !== deck || practiceIndex.key !== key) {
    const pause = () => new Promise<void>(resolve => {
      const resume = () => { if (recorder) setTimeout(resume, 100); else resolve() }
      setTimeout(resume, 0)
    })
    practiceIndex = { source: deck, key, promise: createPracticeIndex(pool, pause) }
  }
  return practiceIndex.promise
}
function practiceScreen() {
  if (!ready) { screen.innerHTML = head('苦手特化練習') + empty('問題集を読み込み中…'); return }
  setupPractice(screen, practiceDraft, questions, filter => {
    rememberQuestions(filter)
    const pool = filterDeck(deck, filter)
    const keys = pool.reduce((sum, p) => sum + p.word.min, 0)
    showQuestionAvailability(screen, pool.length, keys, questionWarning(filter) ||
      (pool.length ? '' : '条件に該当する問題がありません。'))
    return indexForDeck(filter, pool)
  }, draft => { practiceDraft = draft }, startPractice,
    runJob<WeaknessReport>({ type: 'weaknesses', stall: settings.timing?.stall ?? timingDefaults.stall }, true))
}
function startPractice(plan: PracticePlan, filter = questions) {
  if (!ready || isLocked()) return
  const warning = questionWarning(filter)
  if (warning) { notify(warning); return }
  if (settings.correctSound.enabled || settings.missSound.enabled) void enableAudio()
  const token = generation
  void indexForDeck(filter).then(index => {
    if (token !== generation || isLocked()) return
    const selected = practiceSet(index, plan)
    practiceDraft = plan
    begin(plan, selected, filter)
  }).catch(error => { if (token === generation) notify(message(error)) })
}
screen.addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-practice]')
  if (button) startPractice({ ...practiceDefaults, targets: [button.dataset.practice!] })
})
function begin(practice: PracticePlan | null = null, prepared?: Prompt[], filter = questions, previous?: Pick<Session, 'mode' | 'goal' | 'discipline' | 'paceTarget'>, match?: { opponent: GhostOpponent; mode: RaceMode }) {
  if (!ready || isLocked()) return
  const opponent = match?.opponent
  const race = match ? { ...raceSettingsFrom(settings), mode: match.mode } : null
  const mode = opponent ? 'ghost' : practice ? 'practice' : previous?.mode ?? launch.mode
  const discipline = opponent?.data.discipline ?? (mode === 'competition' ? previous?.discipline ?? launch.discipline : null)
  const goal = practice ? { unit: 'questions', value: practice.count } as const :
    previous?.goal ?? (opponent ? {unit: 'questions', value: opponent.data.words.length} : discipline ? { unit: 'questions', value: competitionCounts[discipline] } : { unit: 'keys', value: launch.keys })
  const target = mode === 'practice' || opponent ? null : previous ? previous.paceTarget : launch.ghost ? launch.score : null
  if (target !== null && !validPaceTarget(target)) { notify('目標 Score は正の数を入力してください。'); return }
  if (discipline) filter = { modes: [discipline], length: null }
  const warning = questionWarning(filter)
  if (warning) { notify(warning); return }
  const source = discipline ? standardDeck : deck
  let selected
  try { selected = prepared ?? randomSet(filterDeck(source, filter), Math.random, goal) }
  catch (error) { notify(message(error)); return }
  const rules: RunRules = { mode, discipline, goal, paceTarget: target, sources: filter.modes.map(mode => ({
    mode, version: (selected.find(p => p.word.questionMode === mode) ?? source.find(p => p.word.questionMode === mode))!.word.version,
    standard: !opponent && (Boolean(discipline) || JSON.stringify(rawDecks[mode]) === JSON.stringify(defaultDecks[mode]))
  })) }
  const owner = currentOwner()
  const auto = owner && !opponent ? Promise.all([syncMeta(owner),syncOptions(owner)])
    .then(([meta,options])=>meta.consent && options.autoSave,()=>false) : Promise.resolve(false)
  engine?.setPlaying(true)
  if (settings.correctSound.enabled || settings.missSound.enabled) void enableAudio()
  enter('play')
  nav.inert = true
  const showLive = settings.live !== false
  const showProgress = !race && (showLive || discipline)
  const fields = [...(practice ? [] : [['score', mode === 'custom' ? '暫定 参考 Score' : '暫定 Score'], ['anwpm', 'ANWPM']]),
    ['wpm', 'WPM'], ['nwpm', 'NWPM'], ['accuracy', '正確率'], ['time', '経過'], ['words', '完了ワード']]
  screen.innerHTML = `<section id="play" class="panel arena">
    <div class="arena-top"><span id="play-status" class="arena-status">準備</span><span class="mini-number" id="progress-label" ${showProgress ? '' : 'hidden'}>0 / ${goal.value}</span></div>
    <progress id="progress" ${showProgress ? '' : 'hidden'} max="${goal.value}" value="0" aria-label="${goal.unit === 'questions' ? '完了問題数' : '完了したワードの最短打鍵数'}"></progress>
    ${race ? raceLane(race) : ''}
    <div class="arena-center"><div id="counter" class="countdown"></div>
      <div id="prompt" hidden><div id="japanese" class="jp"></div><div id="roman-frame" class="roman-frame">
        <div id="roman-viewport" class="roman-viewport"><div id="roman" class="roma"><span id="typed" class="done"></span><span id="current" class="current"></span><span id="tail"></span>${race ? raceCursor(race) : ''}</div></div>
        ${target === null ? '' : '<span class="pace-marker" id="pace-marker" aria-hidden="true"></span>'}
      </div><p id="input-progress" class="hint"></p>${target === null ? '' : '<p id="pace-live" class="pace-live"></p>'}</div>
    </div>
    <div class="live-summary" ${showLive ? '' : 'hidden'}>
      <div class="live-stats">
        ${fields.map(([id, label]) =>
          '<div><span>' + label + '</span><b id="live-' + id + '" class="numeric">—</b></div>').join('')}
        <div><span>全ミス</span><b id="live-misses" class="numeric">MISS 0</b></div>
      </div><div class="hint live-note">${practice ? '速度・正確率は完了ワードが対象' : 'スコア・速度・正確率は完了ワードが対象'}</div>
    </div>
    <div class="arena-foot"><span class="hint">${practice ? practiceLabels[practice.style] + ' · ' +
      esc(practice.targets.map(targetLabel).join(' / ')) : opponent && race ? raceModeLabels[race.mode] + ' · ' + modeLabels[opponent.data.discipline] : discipline ? '競技 · ' + modeLabels[discipline] : 'カスタム · 最短 ' + goal.value + ' 打鍵'}</span><button id="end-play" type="button" tabindex="-1"><kbd>Esc</kbd> 中断</button></div>
  </section>`
  const progress = el<HTMLProgressElement>('progress')
  const progressLabel = el('progress-label')
  const status = el('play-status')
  const misses = el('live-misses')
  const japanese = el('japanese')
  const roman = el('roman')
  const typed = el('typed')
  const current = el('current')
  const tail = el('tail')
  const prompt = el('prompt')
  const counter = el('counter')
  let errorTimer: ReturnType<typeof setTimeout>
  let liveTimer: ReturnType<typeof setInterval> | undefined
  let completedRendered = -1
  let finishing = false
  let miss = 0
  const paint = () => {
    const input = currentRecorder.input
    if (!input) return
    const rest = input.display.slice(input.path.length)
    typed.textContent = input.path
    current.textContent = rest[0] ?? ''
    tail.textContent = rest.slice(1)
    track.update()
  }
  const recordedSettings = structuredClone(settings)
  delete recordedSettings.ghostDetails
  delete recordedSettings.ghostRace
  const currentRecorder = new Recorder(crypto.randomUUID(), Date.now(), performance.timeOrigin, recordedSettings, selected, {
    now: () => performance.now(),
    show(word, row) {
      clearTimeout(errorTimer)
      roman.classList.remove('error')
      counter.hidden = true
      prompt.hidden = false
      japanese.textContent = word.word.text
      japanese.classList.toggle('long-prompt', word.word.questionMode === 'long')
      status.textContent = race ? 'ラウンド ' + (row.order + 1) + ' / ' + goal.value :
        '第 ' + (row.order + 1) + ' 問' + (discipline ? ' / ' + goal.value + ' 問' : '')
      progress.value = goal.unit === 'questions' ? row.order : currentRecorder.completedN
      progressLabel.textContent = progress.value + ' / ' + goal.value
      paint()
      row.displayAt = performance.now()
      raceView?.reset()
      requestAnimationFrame(() => {
        if (currentRecorder.word !== row || currentRecorder.phase !== 'play') return
        row.frameBeforePaint = performance.now()
        requestAnimationFrame(() => {
          if (recorder === currentRecorder && currentRecorder.phase !== 'finish') row.followingFrame = performance.now()
        })
      })
    }
  }, practice, structuredClone(filter), rules)
  recorder = currentRecorder
  function record(checkpoint?: number) {
    const value = currentRecorder.finish(checkpoint)
    if (opponent && race) {
      value.opponent = opponent
      value.session.ghost = { id: opponent.id, name: opponent.name, origin: opponent.origin,
        rivalScore: opponent.data.score, outcome: matchOutcome(value.session, opponent.data), raceMode: race.mode }
    }
    return value
  }
  let unlockDraft: () => void = () => {}
  let draftClosed = false, draftCount = 0, draftWriting = false, idle: number | undefined
  if (navigator.locks) void navigator.locks.request('typing-lab:draft:' + currentRecorder.id, () => {
    if (draftClosed) return
    return new Promise<void>(resolve => { unlockDraft = resolve })
  })
  function snapshot() {
    if (draftClosed || draftWriting || currentRecorder.phase !== 'play' || draftCount === currentRecorder.events.length ||
        !currentRecorder.results.some(row => row.firstAttemptAt !== null)) return
    const at = performance.now(), count = currentRecorder.events.length
    draftWriting = true
    void saveDraft(owner,record(at),draftCount).then(() => { draftCount=count },() => {}).finally(() => { draftWriting=false })
  }
  const checkpointTimer = setInterval(() => {
    if (typeof requestIdleCallback === 'function') { if (idle !== undefined) cancelIdleCallback(idle); idle = requestIdleCallback(snapshot) }
    else snapshot()
  },4000)
  const track = attachTypingTrack(currentRecorder, el('roman-viewport'), roman, current, el('input-progress'),
    target === null ? null : el('pace-marker'), target === null ? null : el('pace-live'))
  const raceView = opponent && race ? attachRaceLane(screen, currentRecorder, opponent, race) : undefined
  if (showLive) {
    const values = fields.map(([id]) => el('live-' + id))
    const updateLive = () => {
      if (currentRecorder.phase !== 'play') return
      const start = currentRecorder.results[0].displayAt
      const elapsed = Math.max(0, performance.now() - start)
      const { completedN, completedK, completedM, completedWords } = currentRecorder
      const snapshot = completedWords ? score(completedN, completedK, completedM, elapsed, practice ? undefined : currentRecorder.adjusted) : null
      const text = [...(practice ? [] : [num(snapshot?.score), num(snapshot?.anwpm)]), num(snapshot?.wpm), num(snapshot?.nwpm),
        percent(snapshot?.accuracy), num(elapsed / 1000) + ' s', String(completedWords)]
      for (const [index, node] of values.entries()) {
        if (node.textContent !== text[index]) node.textContent = text[index]
      }
      if (completedWords !== completedRendered) {
        completedRendered = completedWords
        progress.value = goal.unit === 'questions' ? completedWords : completedN
        progressLabel.textContent = progress.value + ' / ' + goal.value
      }
    }
    liveTimer = setInterval(updateLive, 125)
  }
  const abort = () => {
    currentRecorder.stop('escape', performance.now())
    finish()
  }
  el('end-play').onclick = abort
  const countdownEnd = performance.now() + settings.countdown * 1000
  const countdown = () => {
    const remaining = countdownEnd - performance.now()
    if (remaining <= 0) currentRecorder.begin()
    else {
      counter.textContent = String(Math.ceil(remaining / 1000))
      countTimer = setTimeout(countdown, Math.max(1, remaining % 1000 || 1000))
    }
  }
  const close = () => {
    if (recorder !== currentRecorder) return
    if (finishTimer) clearTimeout(finishTimer)
    finishTimer = null
    clearTimeout(errorTimer)
    window.removeEventListener('keydown', onDown, true)
    window.removeEventListener('keyup', onUp, true)
    window.removeEventListener('blur', blur)
    window.removeEventListener('pagehide', hidePage)
    document.removeEventListener('visibilitychange', hidden)
    nav.inert = false
    recorder = null
    draftClosed = true
    clearInterval(checkpointTimer)
    if (idle !== undefined) cancelIdleCallback(idle)
    play = record()
    if (play.session.k + play.session.m === 0 && (!opponent || !currentRecorder.results.length)) {
      unlockDraft(); engine?.setPlaying(false); play = null; enter('home'); notify('有効な入力試行がないため記録しませんでした。'); return
    }
    recordOwner = owner; autoAtStart = auto
    resultSaved = false
    void saveResult().finally(unlockDraft)
  }
  function finish(force = false) {
    if (!finishing) {
      finishing = true
      clearTimeout(countTimer)
      clearInterval(liveTimer)
      track.dispose()
      raceView?.dispose()
      status.textContent = currentRecorder.reason === 'target' ? '完走' : '中断'
      el<HTMLButtonElement>('end-play').disabled = true
    }
    if (force || !currentRecorder.heldCount) close()
    else finishTimer ??= setTimeout(close, 650)
  }
  function onDown(e: KeyboardEvent) {
    if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key !== 'Tab') e.preventDefault()
    const event = currentRecorder.capture('keydown', keyInput(e))
    if (event?.judgment === 'correct' || event?.judgment === 'miss') {
      const wrong = event.judgment === 'miss'
      if (wrong) {
        if (showLive) misses.textContent = 'MISS ' + ++miss
        roman.classList.add('error')
        clearTimeout(errorTimer)
        errorTimer = setTimeout(() => roman.classList.remove('error'), 115)
      } else {
        roman.classList.remove('error')
        paint()
      }
      const sound = wrong ? settings.missSound : settings.correctSound
      if (sound.enabled) tone(wrong, sound.volume)
    }
    if (currentRecorder.phase === 'finish') finish()
  }
  function onUp(e: KeyboardEvent) {
    currentRecorder.capture('keyup', keyInput(e))
    if (currentRecorder.phase === 'finish') finish()
  }
  const focusLost = (type: 'hidden' | 'pagehide' | 'blur') => {
    currentRecorder.markFocus({ type, time: performance.now() })
    finish(type === 'pagehide')
  }
  const blur = () => focusLost('blur')
  const hidden = () => { if (document.hidden) focusLost('hidden') }
  const hidePage = () => focusLost('pagehide')
  window.addEventListener('keydown', onDown, true)
  window.addEventListener('keyup', onUp, true)
  window.addEventListener('blur', blur)
  window.addEventListener('pagehide', hidePage)
  document.addEventListener('visibilitychange', hidden)
  countdown()
}
function keyInput(e: KeyboardEvent): KeyInput {
  const handledAt = performance.now()
  return {
    key: e.key, code: e.code, repeat: e.repeat, handledAt,
    time: e.timeStamp >= 0 && e.timeStamp <= handledAt ? e.timeStamp : handledAt,
    shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey, composing: e.isComposing
  }
}
async function enableAudio() {
  try {
    audio ??= new AudioContext()
    if (audio.state !== 'running') await audio.resume()
  } catch { audio = null }
}
function tone(wrong: boolean, volume: number) {
  if (audio?.state !== 'running' || volume <= 0) return
  const osc = audio.createOscillator()
  const gain = audio.createGain()
  const t = audio.currentTime
  const duration = wrong ? .045 : .035
  osc.frequency.value = wrong ? 260 : 550
  gain.gain.setValueAtTime(0, t)
  gain.gain.linearRampToValueAtTime(.12 * volume, t + .003)
  gain.gain.linearRampToValueAtTime(0, t + duration)
  osc.connect(gain).connect(audio.destination)
  osc.start(t)
  osc.stop(t + duration)
}
window.addEventListener('keydown', e => {
  if (e.code !== 'Space') return
  if (ignoreStartSpace && e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); return }
  if (e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || isLocked() ||
      (e.target instanceof HTMLElement && e.target.closest('input, select, textarea, button, summary, [contenteditable]'))) return
  if (page !== 'home' && page !== 'result') return
  e.preventDefault()
  e.stopImmediatePropagation()
  ignoreStartSpace = true
  if (page === 'result' && play) repeatPlay(play)
  else begin()
}, true)
window.addEventListener('keyup', e => {
  if (e.code === 'Space' && ignoreStartSpace) {
    ignoreStartSpace = false
    e.stopImmediatePropagation()
  }
}, true)
window.addEventListener('blur', () => { ignoreStartSpace = false })

async function saveResult() {
  if (!play || pendingSave) return
  pendingSave = true
  if (recordOwner === currentOwner()) enter('result')
  try {
    play.session = await savePlay(play,recordOwner,await autoAtStart)
    if (recordOwner !== currentOwner()) return
    resultSaved = true
    cache = null
    const { discipline, status, score: value } = play.session
    if (play.session.mode === 'competition' && discipline && status === 'complete' && value !== null) best[discipline] = Math.max(best[discipline] ?? 0, value)
  } catch (error) {
    notify('保存できませんでした。' + message(error))
  } finally {
    pendingSave = false
    engine?.setPlaying(false)
    if (recordOwner !== currentOwner()) { play=null; enter('home') }
    else if (page === 'result') resultScreen()
  }
}
function resultScreen() {
  if (!play) return
  const shown = play
  const s = shown.session
  const reasons = { target: '完走', escape: '途中終了', focus: 'フォーカス喪失で中断', pool: '問題不足で中断' }
  const delta = s.status === 'complete' && s.score !== null && s.priorBest !== null ? s.score - s.priorBest : null
  const cut = s.status === 'interrupted' ? interruptSummary(shown) : ''
  const running = pendingSave ? '保存中…' : resultSaved ? '保存済み' : '未保存'
  if (s.mode === 'ghost') { raceResultScreen(shown, running); return }
  if (s.practice) {
    screen.innerHTML = head('練習結果', practiceLabels[s.practice.style] + ' · ' + reasons[s.reason] + ' · ' + running) +
      '<p class="hint">' + esc(describeQuestions(s.questions)) + '</p>' +
      cut + resultCloudLine() + '<div id="practice-details">' + empty(pendingSave ? '練習記録を保存中…' : '練習記録を分析中…') + '</div>' + resultSpeed() + resultControls()
    bindResultControls(shown)
    if (pendingSave) return
    const token = generation
    void runJob<PracticeReport>({ type: 'practice-report', play: shown }, true).then(report => {
      if (token === generation) el('practice-details').innerHTML = practiceDetails(report)
    }, error => {
      if (token === generation) el('practice-details').innerHTML = empty(message(error))
    })
    return
  }
  const context = `過去最速 ${s.historicalWords} 問 / 今回で補完 ${s.fallbackWords} 問。反映前の記録を使用。`
  screen.innerHTML = head('プレー結果', reasons[s.reason] + ' · ' + running) + `
    <p class="hint">${s.discipline ? '競技 · ' + modeLabels[s.discipline] : 'カスタム'} · ${esc(describeQuestions(s.questions))}
      · 終了条件 ${s.goal.value}${s.goal.unit === 'questions' ? '問' : '打鍵'}</p>
    <div class="metrics">
      ${metric(s.discipline && s.status === 'complete' ? 'Score' : '参考 Score', num(s.score), true)}${metric('ANWPM', num(s.anwpm))}${metric('NWPM', num(s.nwpm))}${metric('WPM', num(s.wpm))}
      ${metric('Accuracy', percent(s.accuracy))}${metric('NAccuracy', percent(s.nAccuracy))}
      ${s.discipline ? metric('種目自己ベストとの差', delta === null ? '—' : (delta > 0 ? '+' : '') + num(delta)) : ''}
    </div>
    <button id="result-replay" ${pendingSave ? 'disabled' : ''}>リプレイを開く</button>
    <div class="metrics">
      ${metric('ミス数', String(s.m))}${metric('最短 / 正打鍵 / 総打鍵', s.n + ' / ' + s.k + ' / ' + (s.k + s.m))}
      ${metric('プレー時間', unit(s.elapsed === null ? null : s.elapsed / 1000, ' s'))}
      ${metric('平均初打鍵', unit(s.initial, ' ms'))}${metric('平均初正打鍵', unit(s.firstCorrect, ' ms'))}
      ${metric('平均 RKPM', num(s.rkpm))}${metric('平均 NRKPM', num(s.nrkpm))}
    </div>
    ${s.discipline ? '<section class="panel"><h2>理論スコア　<span class="numeric">' + num(s.theoretical) +
      '</span></h2><p class="hint">' + (s.status === 'complete' ? context : '完走したプレーで算出します。') + '</p></section>' : ''}
    ${cut}${resultCloudLine()}<div id="pace-result"></div>
    ${resultSpeed()}
    <details class="panel" id="result-stability"><summary>打鍵安定性の詳細</summary><div id="result-stability-data"></div></details>
    <div id="replay-detail"></div>
    <div class="grid2" id="result-grams"></div>` + resultControls()
  if (!pendingSave) {
    const report = replay(shown, settings.timing)
    const view = renderReplay(el('replay-detail'), shown, report, settings, order => void openPlayback(shown, { order }))
    const disposePace = renderPaceResult(el('pace-result'), paceReport(shown))
    let disposeStability: (() => void) | undefined
    disposeReplay = () => { view.dispose(); disposePace(); disposeStability?.() }
    const token = generation
    const detail = el<HTMLDetailsElement>('result-stability')
    const stability = el('result-stability-data')
    detail.ontoggle = () => {
      if (!detail.open || stability.childElementCount) return
      stability.innerHTML = empty('打鍵間隔を集計中…')
      void runJob<StabilityReport>({ type: 'stability-play', play: shown }, true).then(data => {
        if (token === generation && detail.isConnected) disposeStability = renderStability(stability, data)
      }, error => { if (detail.isConnected) stability.innerHTML = empty(message(error)) })
    }
    const query = comparisonRequest(shown, report.words)
    void runJob<Comparison>({ type: 'comparison', request: query }, true).then(data => {
      if (token === generation) view.setHistory(data)
    }, () => {
      if (token === generation) view.setHistory(null)
    })
    void runJob<{ slow: Analysis['grams']; errors: Analysis['grams'] }>({ type: 'result-analysis', play: shown }, true).then(({ slow, errors }) => {
      if (token !== generation || !detail.isConnected) return
      el('result-grams').innerHTML = `<section class="panel"><h2>今回遅かった文字列</h2>
      <p class="hint">2回以上出現・推定損失順</p>${table(['文字列', '回数', '平均 ms/間隔', '平均との差 ms', '推定損失 ms'],
      slow.map(g => [esc(g.gram), g.count, num(g.interval), num(g.delta), num(g.loss)]))}</section>
      <section class="panel"><h2>今回ミスが多かった文字列</h2>
      <p class="hint">打鍵間にミスを含んだ区間</p>${table(['文字列', '出現', 'ミスあり', 'ミス率'],
      errors.map(g => [esc(g.gram), g.count, g.misses, percent(g.missRate)]))}</section>`
    }, () => {})
  }
  bindResultControls(shown)
}
function raceResultScreen(shown: Play, running: string) {
  const opponent = shown.opponent
  if (!opponent || !shown.session.ghost) {
    screen.innerHTML = head('対戦結果') + empty('対戦データを読み込めませんでした。')
    return
  }
  screen.innerHTML = ghostResultHTML(shown, running) + `
    <div class="controls"><button class="primary" id="again" ${pendingSave ? 'disabled' : ''}>再戦</button>
    <button id="see-history" ${pendingSave ? 'disabled' : ''}>対戦履歴</button><button id="result-replay" ${pendingSave ? 'disabled' : ''}>自分のリプレイ</button>
    <button id="go-home" ${pendingSave ? 'disabled' : ''}>トップページへ</button>
    ${!pendingSave && !resultSaved ? '<button id="retry-save">保存を再試行</button><button id="rescue">この対戦を JSON で保存</button>' : ''}</div>`
  const canvas = el<HTMLCanvasElement>('race-gap-chart')
  if (canvas && !pendingSave) disposeReplay = attachGhostGapChart(canvas, shown)
  const raceMode = shown.session.ghost.raceMode ?? 'cumulative'
  el('again').onclick = () => void rematch(opponent, raceMode)
  el('see-history').onclick = () => { ghostHistoryFilter = opponent.id; enter('ghost-history') }
  el('go-home').onclick = () => enter('home')
  el('result-replay').onclick = () => void openPlayback(shown)
  const retry = el('retry-save')
  if (retry) {
    retry.onclick = () => void saveResult()
    el('rescue').onclick = () => download('typing-lab-recovery.json', JSON.stringify(singlePlayBackup(shown)), 'application/json')
  }
  for (const button of screen.querySelectorAll<HTMLButtonElement>('[data-race-practice]')) button.onclick = () => {
    try {
      const prompt = ghostPrompts(opponent.data, settings.preferences)[Number(button.dataset.racePractice)]
      if (!prompt) return
      const target = prompt.graph.display[0].slice(0, 4)
      const plan: PracticePlan = { ...practiceDefaults, targets: [target], count: 1 }
      begin(plan, [prompt], { modes: [opponent.data.discipline], length: null })
    } catch (error) { notify(message(error)) }
  }
}
function resultCloudLine() {
  if (!currentOwner()) return ''
  queueMicrotask(()=>{ if (play) void showResultCloud(play).catch(()=>{}) })
  return '<p id="result-cloud-state" class="hint" aria-live="polite"></p>'
}
async function showResultCloud(record: Play, value?: Awaited<ReturnType<typeof syncSnapshot>>) {
  const owner=currentOwner(), token=generation
  if (!owner || !el('result-cloud-state')) return
  const [info,id]=await Promise.all([value??syncSnapshot(owner),cloudId(record.session.id)])
  if (owner!==currentOwner() || token!==generation || record!==play || !el('result-cloud-state')) return
  const job=info.queue.find(row=>row.id===id), remote=info.catalog.find(row=>row.id===id)
  const labels={queued:'クラウド保存待ち',uploading:'クラウド保存中',saved:'クラウド保存完了',retry:'再試行待ち',failed:'クラウド保存失敗',deleting:'クラウド削除処理中',cancelled:'端末に保存'}
  el('result-cloud-state').textContent = remote?.state==='deleted' ? '端末に保存（クラウドから削除済み）' :
    job?.action==='upload' ? labels[job.state]+(job.error?' · '+job.error:'') : remote?.state==='ready' ? 'クラウド保存完了' : resultSaved ? '端末に保存' : ''
}
function resultSpeed() {
  return '<details class="panel" id="result-speed"><summary>局所速度と停滞</summary><div id="result-speed-data"></div></details>'
}
function resultControls() {
  const disabled = pendingSave ? 'disabled' : ''
  return `<div class="controls"><button class="primary" id="again" ${disabled}>もう一度 <kbd>Space</kbd></button>
    <button id="see-history" ${disabled}>履歴へ</button>
    ${play && resultSaved && ghostEligible(play.session) ? '<button id="result-ghost">ゴーストを作成</button>' : ''}
    ${play?.session.practice ? '<button id="result-replay" ' + disabled + '>リプレイを開く</button>' : ''}
    ${play?.session.practice ? '<button id="practice-change" ' + disabled + '>練習条件を変更</button>' : ''}
    ${!pendingSave && !resultSaved ? '<button id="retry-save">保存を再試行</button><button id="rescue">このプレーを JSON で保存</button>' : ''}
    </div>`
}
function bindResultControls(shown: Play) {
  const plan = shown.session.practice
  el('again').onclick = () => repeatPlay(shown)
  const share = el('result-ghost')
  if (share) share.onclick = () => void chooseGhost(shown)
  el('result-replay').onclick = () => void openPlayback(shown)
  const speed = el<HTMLDetailsElement>('result-speed')
  speed.ontoggle = () => {
    const root = el('result-speed-data')
    if (!speed.open || root.childElementCount || pendingSave) return
    const previous = disposeReplay
    const dispose = renderResultSpeed(root, makePlayback(shown))
    disposeReplay = () => { previous?.(); dispose() }
  }
  el('see-history').onclick = () => {
    analysisMode = shown.session.mode
    if (shown.session.discipline) historyDiscipline = shown.session.discipline
    enter('history')
  }
  const change = el('practice-change')
  if (change && plan) change.onclick = () => {
    practiceDraft = plan
    if (shown.session.questions) rememberQuestions(shown.session.questions)
    enter('practice')
  }
  const retry = el('retry-save')
  if (retry) {
    retry.onclick = () => void saveResult()
    el('rescue').onclick = () => download('typing-lab-recovery.json',
      JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, plays: [shown] }), 'application/json')
  }
}
function repeatPlay(shown: Play) {
  if (shown.session.mode === 'ghost') {
    if (shown.opponent) void rematch(shown.opponent, shown.session.ghost?.raceMode ?? 'cumulative')
    return
  }
  const plan = shown.session.practice
  const filter = shown.session.questions ?? questions
  if (plan) startPractice(plan, filter)
  else begin(null, undefined, filter, shown.session)
}

function bounds() {
  const from = dateFrom ? new Date(dateFrom + 'T00:00:00').getTime() : 0
  const to = dateTo ? new Date(dateTo + 'T23:59:59.999').getTime() : Number.MAX_SAFE_INTEGER
  if (from > to) throw new Error('開始日は終了日以前にしてください。')
  return [from, to] as const
}
function dateControls(history = false) {
  return `<div class="controls"><label>記録の種類<select id="analysis-mode">${options([
    ...(history ? [] : [['measured', '競技とカスタムを横断'], ['ghost', 'ゴースト対戦'], ['withGhost', '競技・カスタム・対戦を横断']] as [string, string][]),
    ['competition', '競技'], ['custom', 'カスタム'], ['practice', '練習']],
    history && ['measured', 'ghost', 'withGhost'].includes(analysisMode) ? 'competition' : analysisMode)}</select></label>
    <label>開始日<input id="date-from" type="date" value="${esc(dateFrom)}"></label>
    <label>終了日<input id="date-to" type="date" value="${esc(dateTo)}"></label><button id="apply-date">適用</button><button id="clear-date">全期間</button></div>`
}
function dates(refresh: () => void) {
  el<HTMLSelectElement>('analysis-mode').onchange = event => {
    analysisMode = (event.currentTarget as HTMLSelectElement).value as AnalysisScope
    refresh()
  }
  el('apply-date').onclick = () => {
    const start = el<HTMLInputElement>('date-from').value
    const end = el<HTMLInputElement>('date-to').value
    if (start && end && start > end) { notify('開始日は終了日以前にしてください。'); return }
    dateFrom = start
    dateTo = end
    refresh()
  }
  el('clear-date').onclick = () => { dateFrom = ''; dateTo = ''; refresh() }
}
const fullDate = (date: number) => new Date(date).toLocaleString('ja-JP')
function historyScreen() {
  const token = generation
  const scope = analysisMode === 'custom' || analysisMode === 'practice' ? analysisMode : 'competition'
  const official = scope === 'competition'
  const scored = scope !== 'practice'
  const scoreLabel = official ? 'Score' : '参考 Score'
  screen.innerHTML = head('プレー履歴', '期間と出題条件を選んで成績を比較できます。条件の違いはスコアに影響します。') +
    coverage() + '<section class="panel">' + dateControls(true) + `<div class="controls">
      <label>出題モード<select id="history-question-mode">${official ? options(Object.entries(modeLabels), historyDiscipline) : options([['all', 'すべて'],
        ...questionModes.map(mode => [mode, modeLabels[mode] + 'のみ'] as [string, string]),
        ['mixed', '複数モード'], ['legacy', '旧記録']], historyQuestionMode)}</select></label>
      ${official ? '' : `<label>文字数条件<select id="history-length">${options([['all', 'すべて'], ['unlimited', '制限なし'],
        ['limited', '制限あり'], ['exact', '最小・最大と完全一致']], historyLength)}</select></label>
      ${historyLength === 'exact' ? '<label>最小文字数<input type="number" min="1" max="240" id="history-min" value="' +
        historyMin + '"></label><label>最大文字数<input type="number" min="1" max="240" id="history-max" value="' +
        historyMax + '"></label><button id="history-apply-length">文字数条件を適用</button>' : ''}`}
    </div>${official ? '<div id="filtered-best"></div>' : ''}<div id="data"></div></section>`
  dates(() => enter('history'))
  el<HTMLSelectElement>('history-question-mode').onchange = event => {
    const mode = (event.currentTarget as HTMLSelectElement).value
    if (official) historyDiscipline = mode as QuestionMode
    else historyQuestionMode = mode
    enter('history')
  }
  const lengthSelect = el<HTMLSelectElement>('history-length')
  if (lengthSelect) lengthSelect.onchange = event => {
    historyLength = (event.currentTarget as HTMLSelectElement).value
    enter('history')
  }
  const lengthButton = el('history-apply-length')
  if (lengthButton) lengthButton.onclick = () => {
    const min = el<HTMLInputElement>('history-min').valueAsNumber
    const max = el<HTMLInputElement>('history-max').valueAsNumber
    const warning = questionWarning({ modes: [...questionModes], length: { min, max } })
    if (warning) { notify(warning); return }
    historyMin = min
    historyMax = max
    enter('history')
  }
  const data = el('data')
  data.innerHTML = empty('履歴を読み込み中…')
  void (async () => {
    try {
      const sessions = (await sessionsIn(...bounds(), scope)).filter(s => {
        if (official) return s.discipline === historyDiscipline
        const rules = s.questions
        if (historyQuestionMode === 'mixed' && (rules?.modes.length ?? 0) < 2) return false
        if (historyQuestionMode === 'legacy' && rules) return false
        if (questionModes.includes(historyQuestionMode as QuestionMode) &&
            (rules?.modes.length !== 1 || rules.modes[0] !== historyQuestionMode)) return false
        if (historyLength === 'unlimited') return rules?.length === null
        if (historyLength === 'limited') return Boolean(rules?.length)
        if (historyLength === 'exact') return rules?.length?.min === historyMin && rules.length.max === historyMax
        return true
      })
      if (token !== generation) return
      if (official) {
        let record: Session | undefined
        for (const s of sessions) if (s.status === 'complete' && s.scoreVersion === SCORE_VERSION && s.score !== null)
          if (!record || s.score > record.score!) record = s
        el('filtered-best').innerHTML = '<div class="metrics">' + metric('期間内の種目自己ベスト', num(record?.score)) +
          metric('種目自己ベスト', num(best[historyDiscipline])) + '</div>' +
          (record && ghostEligible(record) ? '<button id="best-ghost">期間内の自己ベストからゴーストを作成</button>' : '')
        const bestGhost = el('best-ghost')
        if (bestGhost && record) {
          const id = record.id
          bestGhost.onclick = () => void chooseGhost(id)
        }
      }
      if (!sessions.length) { data.innerHTML = empty('まだ対象期間にプレー記録がありません。'); return }
      const byId = new Map(sessions.map(s => [s.id, s]))
      data.innerHTML = `<div class="controls"><label>指標<select id="series">${options(Object.entries(series)
        .filter(([key]) => (scored || !['score', 'anwpm', 'theoretical'].includes(key)) && (official || key !== 'theoretical'))
        .map(([k, v]) => [k, k === 'score' ? scoreLabel : v[0]]), scored ? 'score' : 'wpm')}</select></label>
        <label><input id="include-aborted" type="checkbox"> 中断を含む</label><button id="csv-history">履歴 CSV</button></div>
        <div id="stats" class="metrics"></div><canvas id="chart" class="chart" role="img" aria-label="プレー指標の時系列グラフ"></canvas>
        <div class="stripe"><button id="history-back">前へ</button><span id="history-count" class="hint"></span><button id="history-next">次へ</button></div><div id="history-table"></div>`
      let cursor = 0
      const select = el<HTMLSelectElement>('series')
      const include = el<HTMLInputElement>('include-aborted')
      const get = () => sessions.filter(s => include.checked || s.status === 'complete')
      const canvas = el<HTMLCanvasElement>('chart')
      const statRows = () => get().filter(s => !['score','theoretical'].includes(select.value) || s.status === 'complete')
      const redraw = () => chart(canvas, statRows(), select.value as Series)
      const render = () => {
        const key = select.value as Series
        const factor = series[key][1]
        const filtered = get()
        const stat = stats(statRows().map(s => s[key] === null ? null : s[key]! * factor))
        el('stats').innerHTML = metric('平均', num(stat.avg)) + metric('中央値', num(stat.median)) +
          metric('最大', num(stat.max)) + metric('標準偏差', num(stat.sd)) + metric('計測数', String(stat.count))
        canvas.hidden = !stat.count
        if (stat.count) redraw()
        const reversed = [...filtered].reverse()
        el('history-table').innerHTML = table(['日時', '出題条件', '状態', ...(scored ? [scoreLabel] : ['練習対象']), key === 'score' ? scoreLabel : series[key][0], '詳細'], reversed.slice(cursor, cursor + 25).map(s =>
          [esc(fullDate(s.date)), esc(describeQuestions(s.questions)), s.status === 'complete' ? '完走' : '途中終了', scored ? (s.status === 'complete' ? num(s.score) : '参考 ' + num(s.score)) : esc(s.practice?.targets.map(targetLabel).join(' / ')),
            num(s[key] === null || (key === 'score' || key === 'theoretical') && s.status !== 'complete' ? null : s[key]! * factor),
            '<button data-play="' + esc(s.id) + '">表示</button> <button data-playback="' + esc(s.id) + '">リプレイ</button> <button data-local-delete="' + esc(s.id) + '">端末から削除</button>' +
            (ghostEligible(s) ? ' <button data-history-ghost="' + esc(s.id) + '">ゴーストを作成</button>' : '')]))
        el('history-count').textContent = reversed.length ? (cursor + 1) + '–' + Math.min(cursor + 25, reversed.length) + ' / ' + reversed.length : '0 件'
        el<HTMLButtonElement>('history-back').disabled = cursor === 0
        el<HTMLButtonElement>('history-next').disabled = cursor + 25 >= reversed.length
      }
      select.onchange = render
      include.onchange = () => { cursor = 0; render() }
      el('history-back').onclick = () => { cursor -= 25; render() }
      el('history-next').onclick = () => { cursor += 25; render() }
      el('csv-history').onclick = () => download('sessions.csv', csv(get().map(s => ({
        id: s.id, date: new Date(s.date).toISOString(), mode: s.mode, status: s.status, elapsed_ms: s.elapsed, n: s.n, k: s.k, m: s.m,
        question_modes: s.questions?.modes.join('/'), length_min: s.questions?.length?.min, length_max: s.questions?.length?.max,
        ...(scored ? { score: s.status === 'complete' ? s.score : null, reference_score: s.status === 'interrupted' ? s.score : null,
          anwpm: s.anwpm, theoretical: s.status === 'complete' ? s.theoretical : null, score_version: s.scoreVersion,
          goal_unit: s.goal.unit, goal_value: s.goal.value, competition_mode: s.discipline, pace_target: s.paceTarget } :
          { targets: s.practice?.targets.join(' / '), style: s.practice?.style }),
        nwpm: s.nwpm, wpm: s.wpm, accuracy: s.accuracy, nAccuracy: s.nAccuracy,
        rkpm: s.rkpm, nrkpm: s.nrkpm, initial_ms: s.initial, first_correct_ms: s.firstCorrect
      }))))
      el('history-table').onclick = async e => {
        const ghost = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-history-ghost]')
        if (ghost) { void chooseGhost(ghost.dataset.historyGhost!); return }
        const remove=(e.target as HTMLElement).closest<HTMLButtonElement>('[data-local-delete]')
        if (remove && confirm('この端末の記録を削除します。クラウドの記録は残ります。')) {
          try {
            const owner=currentOwner()
            await deleteLocal(remove.dataset.localDelete!,owner)
            if (owner!==currentOwner()) return
            if (owner) engine?.localChanged(owner)
            best=await personalBest(owner); cache=null; enter('history')
          } catch(error){notify(message(error))}
          return
        }
        const view = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-playback]')
        if (view) { void openPlayback(view.dataset.playback!); return }
        const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-play]')
        if (!button) return
        try {
          const found = await getPlay(byId.get(button.dataset.play!)!)
          if (token !== generation) return
          play = found
          resultSaved = true
          enter('result')
        } catch (error) { notify(message(error)) }
      }
      chartObserver = new ResizeObserver(() => { if (!canvas.hidden) redraw() })
      chartObserver.observe(canvas)
      render()
    } catch (error) { if (token === generation) data.innerHTML = empty(message(error)) }
  })()
}

function completionScreen() {
  const token = generation
  screen.innerHTML = head('完走・途中終了', '有効な入力試行があったプレーを比較します。途中終了の理由や実力をこの集計から推定することはできません。') +
    '<section class="panel">' + dateControls() + '<label>出題種目<select id="completion-discipline">' +
    options([['all','種目横断'],...Object.entries(modeLabels)],analysisDiscipline) + '</select></label>' +
    coverage() + '<div id="completion-data"></div></section>'
  dates(()=>enter('completion'))
  const select=el<HTMLSelectElement>('completion-discipline')
  select.onchange=()=>{ analysisDiscipline=select.value as typeof analysisDiscipline; enter('completion') }
  const data=el('completion-data')
  data.innerHTML=empty('集計中…')
  const [from,to]=bounds()
  void runJob<CompletionReport>({type:'completion',from,to,mode:analysisMode,discipline:analysisDiscipline},true).then(report=>{
    if (token!==generation) return
    const {complete,interrupted,daily,examples,modes}=report
    const total=complete.plays+interrupted.plays
    if (!total) { data.innerHTML=empty(); return }
    const row=(label:string,cohort:typeof complete)=>[
      label,cohort.plays,cohort.attempts,num(cohort.delays.median),cohort.delays.count,num(cohort.iki.median),
      num(cohort.iki.p90),num(cohort.iki.p95),cohort.iki.count,percent(cohort.missRate),percent(cohort.stalls.rate),
      percent(cohort.roll),cohort.flight
    ]
    data.innerHTML='<div class="metrics">'+metric('完走率',percent(complete.plays/total))+
      metric('途中終了率',percent(interrupted.plays/total))+metric('試行のあるプレー',String(total))+'</div>'+
      '<p class="hint">打鍵間隔は同じ問題内の観測区間。停滞は500 ms超。P90は10区間、P95は20区間から表示します。</p>'+
      table(['区分','プレー','打鍵試行','初打鍵の中央値 (ms)','初打鍵の標本','IKI中央値 (ms)','P90','P95','IKIの標本',
        'ミス率','停滞率','ロールオーバー率','対応区間'],[row('完走',complete),row('途中終了',interrupted)])+
      '<h3>モード別の完走率</h3>'+table(['モード','完走','途中終了','完走率','途中終了率'],modes.map(row=>
        [playModeLabels[row.mode],row.complete,row.interrupted,percent(row.rate),percent(row.interrupted/(row.complete+row.interrupted))]))+
      '<h3>日ごとの完走率</h3>'+table(['日付','完走','途中終了','完走率'],daily.slice(-60).map(day=>
        [esc(day.date),day.complete,day.interrupted,percent(day.rate)]))+
      '<h3>最近の途中終了</h3><p class="hint">直近50件。中断した問題内の直前5つの正打鍵間隔と、直前6回までの入力試行を使います。</p>'+
      table(['日時','問題','入力済み','問題内の正規化進捗','中断時のローマ字表示','目標進捗','完了問題','直前の平均IKI (ms)','区間数','直前のミス率','停滞','理由','再生'],examples.map(example=>
        [esc(fullDate(example.date)),(example.order===null?'':(example.order+1)+'問目 · ')+esc(example.word),esc(example.path),
          unit(example.normalized,' 打鍵'),esc(example.display??'—'),esc(example.goal)+' ('+percent(example.progress)+')',example.completed,
          num(example.iKi),example.intervals,percent(example.missRate)+' ('+example.misses+'/'+example.attempts+')',example.stall?'あり':'—',
          ({explicit:'操作',escape:'操作',focus:'フォーカス喪失',pagehide:'離脱',recovered:'復旧',pool:'問題不足',target:'目標'})[example.kind],
          '<button data-completion-play="'+esc(example.id)+'">再生</button>']))
    data.onclick=event=>{
      const button=(event.target as HTMLElement).closest<HTMLButtonElement>('[data-completion-play]')
      if (button) void openPlayback(button.dataset.completionPlay!)
    }
  },error=>{if(token===generation)data.innerHTML=empty(message(error))})
}

type AnalysisPage = 'keys' | 'grams' | 'words' | 'stability' | 'rollover'
const analysisTitles: Record<AnalysisPage, [string, string]> = {
  keys: ['キー分析', '押下時間・流入／流出間隔・ロールオーバーをキーごとに確認します。'],
  grams: ['N-gram 分析', '同じワード内にある2〜4文字の連続した正打鍵を集計します。'],
  words: ['ワード分析', 'ワードごとの速度とミス率を比較し、打鍵位置ごとの間隔を確認します。'],
  stability: ['打鍵安定性', '打鍵間隔の分布と停滞の種類を調べます。'],
  rollover: ['押下とロールオーバー', '押下時間、解放から次の押下まで、同時押下を確認します。']
}
function analysisScreen(kind: AnalysisPage) {
  const token = generation
  screen.innerHTML = head(...analysisTitles[kind]) + '<section class="panel">' + dateControls() +
    `<div class="controls"><label>出題種目<select id="analysis-discipline">${options([['all', '種目横断'],
      ...Object.entries(modeLabels)], analysisDiscipline)}</select></label></div>` +
    (kind === 'grams' ? `<div class="controls"><label>区間のミス<select id="gram-filter">${options([['all', '全区間'], ['clean', 'ミスなし'], ['missed', 'ミスあり']], gramFilter)}</select></label></div>` : '') +
    analysisFilter() + coverage() + '<div id="analysis-data"></div></section>'
  dates(() => enter(kind))
  el<HTMLSelectElement>('analysis-status').onchange = event => { analysisStatus=(event.currentTarget as HTMLSelectElement).value as PlayStatus; enter(kind) }
  el<HTMLSelectElement>('analysis-discipline').onchange = event => {
    analysisDiscipline = (event.currentTarget as HTMLSelectElement).value as typeof analysisDiscipline
    enter(kind)
  }
  const filter = kind === 'grams' ? gramFilter : 'all'
  const filterSelect = el<HTMLSelectElement>('gram-filter')
  if (filterSelect) filterSelect.onchange = () => { gramFilter = filterSelect.value as typeof gramFilter; enter(kind) }
  const container = el('analysis-data')
  container.innerHTML = empty('打鍵ログを集計中…')
  void (async () => {
    try {
      const [from, to] = bounds()
      const mode = analysisMode
      if (kind === 'rollover') {
        const data = await runJob<RolloverReport>({ type: 'rollover', from, to, mode, discipline: analysisDiscipline }, true)
        if (token === generation) renderRollover(container, data)
        return
      }
      if (kind === 'stability') {
        const data = await runJob<StabilityReport>({ type: 'stability', from, to, mode, discipline: analysisDiscipline }, true)
        if (token === generation) disposeReplay = renderStability(container, data)
        return
      }
      const key = [from,to,filter,mode,analysisDiscipline,analysisStatus,currentOwner()].join('/')
      const data = cache?.key === key ? cache.data : await runJob<Analysis>({ type: 'analysis', from, to, filter, mode, discipline: analysisDiscipline }, true)
      if (token !== generation) return
      cache = { key, data }
      if (kind === 'keys') renderKeys(container, data)
      if (kind === 'grams') renderGrams(container, data)
      if (kind === 'words') renderWords(container, data)
    } catch (error) { if (token === generation) container.innerHTML = empty(message(error)) }
  })()
}
function contextButton(value: string) {
  return '<button type="button" data-context="' + esc(value) + '">文脈</button> ' +
    '<button type="button" data-occurrences="' + esc(value) + '">出現場面</button>'
}
function bindContext(container: HTMLElement, filter: typeof gramFilter = 'all') {
  const detail = container.querySelector<HTMLElement>('#gram-context')!
  let selection = 0
  let closeScenes: (() => void) | undefined
  const previous = disposeReplay
  disposeReplay = () => { previous?.(); closeScenes?.() }
  container.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-context], [data-occurrences]')
    if (!button) return
    const gram = button.dataset.context ?? button.dataset.occurrences!
    const id = ++selection
    const [from, to] = bounds()
    closeScenes?.(); closeScenes = undefined
    if (button.dataset.occurrences !== undefined) {
      closeScenes = setupOccurrences(detail, gram, filter === 'all' ? 'all' : filter === 'clean' ? 'no' : 'yes',
        query => runJob<Occurrences>({ type: 'occurrences', from, to, mode: analysisMode, discipline: analysisDiscipline, query }, true),
        (session, position) => void openPlayback(session, position))
      detail.scrollIntoView({ block: 'nearest' })
      return
    }
    detail.innerHTML = empty('文脈を集計中…')
    void runJob<ContextReport>({ type: 'context', from, to, filter, mode: analysisMode, discipline: analysisDiscipline, gram }, true)
      .then(data => { if (id === selection && detail.isConnected) detail.innerHTML = renderContext(gram, data) },
        error => { if (id === selection && detail.isConnected) detail.innerHTML = empty(message(error)) })
  })
}
function renderKeys(container: HTMLElement, data: Analysis) {
  if (!data.keys.length) { container.innerHTML = empty(); return }
  const fields: [KeyMetric, string][] = [
    ['count', '正打鍵数'], ['missRate', 'ミス率'], ['hold', '押下時間 (ms)'],
    ['incoming', '流入間隔 (ms)'], ['outgoing', '流出間隔 (ms)'], ['roll', 'ロールオーバー率']
  ]
  const pairFields: [PairMetric, string][] = [['avg', '平均 (ms)'], ['median', '中央値 (ms)'],
    ['p90', '90パーセンタイル (ms)'], ['count', '出現回数'], ['missRate', 'ミス率']]
  container.innerHTML = `<h2>キーボードヒートマップ</h2>
    <div class="controls"><label>色分け<select id="key-field">${options(fields, 'count')}</select></label><button id="csv-keys">キー CSV</button></div>
    <p class="hint">論理キーの配列を表示。ミスはその位置で打つ予定だったキーに集計します。</p>
    <div id="keyboard"></div>
    ${table(['キー', '正打鍵', 'ミス', 'ミス率', '押下 ms', '流入 ms', '流出 ms', 'ロール率', 'ロール計測数', '文脈・練習'],
      [...data.keys].sort((a, b) => a.key.localeCompare(b.key)).map(r => [esc(labelKey(r.key)),
        r.count, r.misses, percent(r.missRate), num(r.hold), num(r.incoming), num(r.outgoing), percent(r.roll), r.observed,
        contextButton(r.key) + ' ' + practiceButton(r.key)]))}
    <details><summary>単一キーの時間分布と練習優先度</summary>
      <p class="hint">流入間隔は同一問題の直前の正打鍵から計測します。ミス率は途中にミスがあった流入区間の割合です。
        相対停滞閾値は ${unit(data.stallThreshold, ' ms')} です。</p>
      ${table(['キー', '標本数', 'ミスなし', 'ミスあり', 'ミス率', '平均 ms', '中央値 ms', '標準偏差 ms', 'IQR ms',
        'P10 ms', 'P90 ms', 'P95 ms', '停滞率', '超過 ms', '優先度', '傾向', '文脈・練習'],
        [...data.keys].sort((a, b) => b.incomingStats.priority - a.incomingStats.priority || a.key.localeCompare(b.key))
          .map(({ key, incomingStats: d }) => [esc(labelKey(key)), d.count, d.clean, d.misses, percent(d.missRate),
            num(d.avg), num(d.median), num(d.sd), num(d.iqr), num(d.p10), num(d.p90), num(d.p95), percent(d.stallRate),
            num(d.excess), num(d.priority), esc(d.signals.join('・') || '—'), contextButton(key) + ' ' + practiceButton(key)]))}
    </details>
    <div class="stripe"></div><h2>打鍵間隔ヒートマップ</h2>
    <div class="controls"><label>表示指標<select id="pair-field">${options(pairFields, 'avg')}</select></label><button id="csv-pairs">打鍵間隔 CSV</button></div>
    <p class="hint">行は直前、列は次のキーです。— は未計測です。</p><div id="matrix"></div><div id="gram-context"></div>`
  const key = el<HTMLSelectElement>('key-field')
  const pair = el<HTMLSelectElement>('pair-field')
  const redrawKeys = () => { el('keyboard').innerHTML = keyboard(data.keys, key.value as KeyMetric) }
  const redrawPairs = () => { el('matrix').innerHTML = matrix(data.pairs, pair.value as PairMetric) }
  key.onchange = redrawKeys
  pair.onchange = redrawPairs
  el('csv-keys').onclick = () => download('keys.csv', csv(data.keys.map(({ incomingStats, ...row }) => ({ ...row,
    ...Object.fromEntries(Object.entries(incomingStats).map(([field, value]) => ['incoming_' + field, value])) }))))
  el('csv-pairs').onclick = () => download('pairs.csv', csv(data.pairs))
  redrawKeys()
  redrawPairs()
  bindContext(container)
}
function renderGrams(container: HTMLElement, data: Analysis) {
  type Gram = Analysis['grams'][number]
  type Column = Exclude<keyof Gram, 'signals'>
  const columns: [Column, string][] = [
    ['gram', '文字列'], ['length', '長さ'], ['count', '回数'], ['interval', '平均 ms/間隔'],
    ['median', '全区間中央値 ms'], ['missRate', 'ミス率'], ['priority', '練習優先度']
  ]
  const extra: [Column, string][] = [['clean', 'ミスなし'], ['misses', 'ミスあり'], ['avg', '全区間平均 ms'],
    ['sd', '標準偏差 ms'], ['iqr', 'IQR ms'], ['p10', 'P10 ms'], ['p90', 'P90 ms'], ['p95', 'P95 ms'],
    ['stallRate', '停滞率'], ['excess', '正規化超過 ms'], ['residual', 'Bigram基準との差 ms'], ['testCount', '独立比較標本数']]
  const fields = [...columns, ...extra, ['delta', '同じ長さの平均との差 ms'], ['loss', '従来の推定損失 ms']] as [Column, string][]
  container.innerHTML = `<p class="hint">練習優先度は頻度・遅延・停滞・ミスを考慮します。5件未満は順位の根拠にしません。
    相対停滞閾値は ${unit(data.stallThreshold, ' ms/間隔')} です。</p>
    <div class="controls">
      <label>文字列検索<input id="gram-query" type="search" placeholder="例 sya"></label>
      <label>長さ<select id="gram-length">${options([['0', 'すべて'], ['2', '2文字'], ['3', '3文字'], ['4', '4文字']], '0')}</select></label>
      <label>最小出現回数<input id="gram-count" type="number" min="1" step="1" value="5"></label>
      <label>並べ替え<select id="gram-sort">${options(fields, 'priority')}</select></label>
      <label>順序<select id="gram-direction">${options([['desc', '降順'], ['asc', '昇順']], 'desc')}</select></label>
      <label><input id="gram-extra" type="checkbox"> 詳細指標を表示</label>
      <button id="csv-grams">絞り込み結果 CSV</button>
    </div><div id="gram-table"></div>
    <div class="stripe"><button id="gram-back">前へ</button><span id="gram-page" class="hint"></span><button id="gram-next">次へ</button></div>
    <div id="gram-context"></div>`
  const search = el<HTMLInputElement>('gram-query')
  const length = el<HTMLSelectElement>('gram-length')
  const count = el<HTMLInputElement>('gram-count')
  const sort = el<HTMLSelectElement>('gram-sort')
  const direction = el<HTMLSelectElement>('gram-direction')
  const expanded = el<HTMLInputElement>('gram-extra')
  let cursor = 0
  let rows: Gram[] = []
  const update = () => {
    const field = sort.value as Column
    const query = search.value.normalize('NFKC').toLowerCase()
    rows = data.grams.filter(g => g.gram.includes(query) && (!Number(length.value) || g.length === Number(length.value)) &&
      g.count >= Math.max(1, Number(count.value) || 1)).sort((a, b) => {
        const av = a[field], bv = b[field]
        const cmp = typeof av === 'string' || typeof bv === 'string' ? String(av).localeCompare(String(bv)) : (av ?? 0) - (bv ?? 0)
        return (direction.value === 'asc' ? cmp : -cmp) || b.count - a.count || a.gram.localeCompare(b.gram)
      })
    render()
  }
  const render = () => {
    const shown = expanded.checked ? [...columns, ...extra] : columns
    el('gram-table').innerHTML = table([...shown.map(([, label]) => label), '傾向', '文脈・練習'], rows.slice(cursor, cursor + 45).map(g =>
      [...shown.map(([field]) => field === 'gram' ? esc(targetLabel(g.gram)) :
        field === 'missRate' || field === 'stallRate' ? percent(g[field]) :
        (['length', 'count', 'clean', 'misses', 'testCount'].includes(field) ? String(g[field]) : num(g[field] as number | null))),
        esc(g.signals.join('・') || '—'), contextButton(g.gram) + ' ' + practiceButton(g.gram)]))
    el('gram-page').textContent = rows.length ? (cursor + 1) + '–' + Math.min(cursor + 45, rows.length) + ' / ' + rows.length : '0 件'
    el<HTMLButtonElement>('gram-back').disabled = !cursor
    el<HTMLButtonElement>('gram-next').disabled = cursor + 45 >= rows.length
  }
  for (const control of [search, length, count, sort, direction]) control.oninput = () => { cursor = 0; update() }
  el('gram-back').onclick = () => { cursor -= 45; render() }
  el('gram-next').onclick = () => { cursor += 45; render() }
  el('csv-grams').onclick = () => download('ngrams.csv', csv(rows))
  expanded.onchange = render
  bindContext(container, gramFilter)
  update()
}
function renderWords(container: HTMLElement, data: Analysis) {
  if (!data.words.length) { container.innerHTML = empty(); return }
  const fields = [['weak', '苦手順'], ['count', '出題回数'], ['nrkpm', '平均 NRKPM（遅い順）'], ['missRate', 'ミス率（高い順）'], ['duration', '平均完了時間（長い順）']]
  container.innerHTML = `<div class="controls">
    <label>ワード検索<input id="word-query" type="search"></label>
    <label>並べ替え<select id="word-sort">${options(fields as [string, string][], 'weak')}</select></label>
    <button id="csv-words">ワード集計 CSV</button><button id="csv-word-intervals">位置別間隔 CSV</button></div>
    <p class="hint">苦手順は3回以上完了したワードを優先し、平均 NRKPM の低さとミス率を組み合わせます。</p>
    <div id="word-table"></div><div class="stripe"><button id="word-back">前へ</button><span id="word-page" class="hint"></span><button id="word-next">次へ</button></div>
    <div id="word-detail"><p class="hint">ワードの「間隔」で入力経路別の並びを確認できます。</p></div><div id="word-scenes"></div>`
  let rows = data.words
  let cursor = 0
  const miss = (w: Analysis['words'][number]) => w.missRate ?? 0
  const weak = (w: Analysis['words'][number]) => w.complete < 3 || w.nrkpm === null ? -Infinity :
    Math.max(0, 1 - w.nrkpm / (data.nrkpmBaseline || 1)) + miss(w)
  const render = () => {
    el('word-table').innerHTML = table(['ワード', '出題 / 完了', '平均 RKPM', '平均 NRKPM', '最速 RKPM', '最速 NRKPM',
      '初打鍵 ms', '初正打鍵 ms', '平均完了 ms', '自己ベスト ms', 'ベスト時ミス', 'ミス率', '内訳'],
      rows.slice(cursor, cursor + 25).map((w, i) => [esc(w.text), w.count + ' / ' + w.complete,
        num(w.rkpm), num(w.nrkpm), num(w.bestRkpm), num(w.bestNrkpm), num(w.first), num(w.firstCorrect), num(w.duration),
        num(w.best), w.bestMiss ?? '—', percent(w.missRate), '<button data-word="' + (cursor + i) + '">間隔</button> ' +
        '<button data-word-scene="' + (cursor + i) + '">入力場面</button>']))
    el('word-page').textContent = rows.length ? (cursor + 1) + '–' + Math.min(cursor + 25, rows.length) + ' / ' + rows.length : '0 件'
    el<HTMLButtonElement>('word-back').disabled = !cursor
    el<HTMLButtonElement>('word-next').disabled = cursor + 25 >= rows.length
  }
  const update = () => {
    const mode = el<HTMLSelectElement>('word-sort').value
    const query = el<HTMLInputElement>('word-query').value.trim()
    cursor = 0
    rows = data.words.filter(w => w.text.includes(query) || w.reading.includes(query)).sort((a, b) => {
      if (mode === 'weak') return weak(b) - weak(a) || b.complete - a.complete
      if (mode === 'nrkpm') return (a.nrkpm ?? Infinity) - (b.nrkpm ?? Infinity)
      if (mode === 'missRate') return miss(b) - miss(a)
      if (mode === 'duration') return (b.duration ?? -1) - (a.duration ?? -1)
      return b.count - a.count
    })
    render()
  }
  el('word-query').oninput = update
  el('word-sort').onchange = update
  el('word-back').onclick = () => { cursor -= 25; render() }
  el('word-next').onclick = () => { cursor += 25; render() }
  let sceneRequest = 0
  el('word-table').onclick = e => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-word], [data-word-scene]')
    if (!btn) return
    const word = rows[Number(btn.dataset.word ?? btn.dataset.wordScene)]
    if (btn.dataset.wordScene !== undefined) {
      const token = ++sceneRequest
      const [from, to] = bounds()
      const show = el('word-scenes')
      show.innerHTML = empty('録画できる入力場面を検索中…')
      show.scrollIntoView({ block: 'nearest' })
      void runJob<WordScene[]>({ type: 'word-scenes', wordId: word.wordId, from, to, mode: analysisMode,
        discipline: analysisDiscipline }, true).then(scenes => {
        if (!show.isConnected || token !== sceneRequest) return
        show.innerHTML = '<h3>' + esc(word.text) + ' の入力場面（直近30件まで）</h3>' +
          table(['日時', '種類', '入力経路', '再生'], scenes.map((row, i) => [esc(fullDate(row.date)), playModeLabels[row.mode], esc(row.path),
            '<button data-word-playback="' + i + '">リプレイ</button>']))
        show.onclick = event => {
          const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-word-playback]')
          if (!button) return
          const found = scenes[Number(button.dataset.wordPlayback)]
          void openPlayback(found.sessionId, { order: found.order })
        }
      }, error => { if (show.isConnected && token === sceneRequest) show.innerHTML = empty(message(error)) })
      return
    }
    el('word-detail').innerHTML = '<h3>' + esc(word.text) + ' <span class="muted"> ' + esc(word.reading) + '</span></h3>' +
      table(['位置（1始まり）', '並び', '回数', '平均 ms', '中央値 ms', 'P90 ms', '最速 ms', '練習'], word.intervals.map(r => [
        r.position + ' → ' + (r.position + 1), esc(r.pair), r.count, num(r.avg), num(r.median), num(r.p90), num(r.min), practiceButton(r.pair)
      ]))
    el('word-detail').scrollIntoView({ block: 'nearest' })
  }
  el('csv-words').onclick = () => download('words.csv', csv(rows.map(({ intervals, ...word }) => word)))
  el('csv-word-intervals').onclick = () => download('word-intervals.csv', csv(rows.flatMap(w =>
    w.intervals.map(x => ({ wordId: w.wordId, word: w.text, ...x })))))
  update()
}

async function applySettings(next: Settings) {

  const same = Object.keys(next.preferences).length === Object.keys(settings.preferences).length &&
    Object.entries(next.preferences).every(([key, value]) => settings.preferences[key] === value)
  const updated = same ? deck : prepareDecks(rawDecks, next.preferences)
  const updatedStandard = same ? standardDeck : prepareDecks(defaultDecks, next.preferences)
  await savePref('settings', next)
  settings = next
  deck = updated
  standardDeck = updatedStandard
  theme()
}
function settingsScreen() {
  const token = generation
  const timing = settings.timing ?? timingDefaults
  const race = raceSettingsFrom(settings)
  const raceKeys = Object.keys(raceDisplayLabels) as (keyof typeof raceDisplayLabels)[]
  const thresholds = ['fast', 'slow', 'slower', 'stall'] as const
  const priority = ['し', 'ち', 'つ', 'ふ', 'しゃ', 'ちゃ', 'ん', 'っ']
  const soundOptions = (id: 'correct' | 'miss', title: string) => {
    const current = id === 'correct' ? settings.correctSound : settings.missSound
    const value = Math.round(current.volume * 100)
    return `<div class="controls"><label><input type="checkbox" id="${id}-sound" ${current.enabled ? 'checked' : ''}> ${title}</label>
      <label>音量<input type="range" id="${id}-volume" min="0" max="100" value="${value}">
      <output for="${id}-volume" id="${id}-volume-value">${value}%</output></label>
      <button type="button" id="${id}-preview">${title}を試聴</button></div>`
  }
  const romanOptions = (keys: string[]) => keys.map(k => `<label>${esc(k)}<select data-roman="${esc(k)}">
    ${options([['', '自動'], ...preferenceOptions[k].map(v => [v, v] as [string, string])], settings.preferences[k] ?? '')}</select></label>`).join('')
  screen.innerHTML = head('設定') + `
    <div class="grid2">
      <section class="panel"><h2>プレーと表示</h2>
        <div class="controls"><label>テーマ<select id="theme">${options([['light', 'ライト'], ['dark', 'ダーク'], ['system', '端末に合わせる']], settings.theme)}</select></label>
          <label>開始前のカウントダウン<select id="countdown">${options(Array.from({ length: 6 }, (_, i) =>
            [String(i), i === 0 ? '0秒（すぐ開始）' : i + '秒']), String(settings.countdown))}</select></label>
          <label><input type="checkbox" id="live-setting" ${settings.live !== false ? 'checked' : ''}> プレー中の暫定成績を表示</label></div>
        <h3>ゴースト対戦</h3>
        <div class="controls"><label>標準の対戦方式<select id="ghost-mode-setting">${options(Object.entries(raceModeLabels), race.mode)}</select></label>
          ${raceKeys.map(key=>`<label><input type="checkbox" id="ghost-${key}-setting" ${race[key] ? 'checked' : ''}> ${raceDisplayLabels[key]}</label>`).join('')}</div>
        <h3>打鍵音</h3>${soundOptions('correct', '正打鍵音')}${soundOptions('miss', 'ミス音')}
        <h3>優先表示するローマ字</h3><div class="preference-grid">${romanOptions(priority)}</div>
        <details class="settings-row"><summary>その他の表記</summary>
          <div class="preference-grid">${romanOptions(Object.keys(preferenceOptions).filter(k => !priority.includes(k)))}</div></details>
        <p class="hint settings-row">選んだ表記を初期表示に使います。入力中は有効な別表記にも切り替わります。</p>
        <details class="settings-row"><summary>打鍵間隔の色と閾値</summary>
          <div class="scale-grid">${timingBands.map(band => `<div class="scale-row"><span>${bandTitles[band]}</span>
            <input type="color" id="color-${band}" aria-label="${bandTitles[band]}の色" value="${timing.colors[band]}">
            ${band === 'normal' ? '<span class="hint">閾値の間</span>' : `<label>
              <input type="number" min="0.01" step="0.01" id="threshold-${band}" value="${timing[band]}" aria-label="${bandTitles[band]}の閾値"> 倍</label>`}</div>`).join('')}</div>
          <p class="hint">速い ≤ 1、1 ＜ 遅い ＜ かなり遅い ＜ 大きな停滞</p>
          <button id="reset-timing">色と閾値を初期値に戻す</button>
        </details>
        <div class="stripe"><button class="primary" id="settings-save">表示設定を保存</button></div>
      </section>
      <div>
        <section class="panel"><h2>出題データ</h2>
          <label>編集する出題モード<select id="deck-mode">${options(Object.entries(modeLabels), settingsDeckMode)}</select></label>
          <p class="hint">現在の問題集　${questionModes.map(mode =>
            modeLabels[mode] + ' ' + deck.filter(p => p.word.questionMode === mode).length + ' 問').join(' / ')}</p>
          <div class="stripe"><button id="load-deck">問題集を交換</button><button id="append-deck">問題を追加</button><button id="sample">初期問題集に戻す</button>
            <button id="deck-out">現在の問題集 JSON</button></div>
          <input id="deck-file" type="file" accept=".json,application/json" hidden>
          <p class="hint">差し替え用 JSON には version と、各問題の text・reading が必要です。</p>
        </section>
        <section class="panel"><h2>プレーデータ</h2>
          <div class="stripe"><button id="backup">全生データ JSON</button><button id="restore">バックアップから復元</button>
            <button class="danger" id="delete">全プレー記録を削除</button></div>
          <input id="restore-file" type="file" accept=".json,application/json" hidden>
          <p id="restore-progress" class="hint" role="status" hidden>バックアップを復元しています…</p>
          <p class="hint">v0.4 の保存データをそのまま使えます。v0.4 と v0.5 のバックアップ（形式 v3）を復元できます。</p>
        </section>
      </div>
    </div>`
  const busy = async (work: () => Promise<string>) => {
    if (isLocked()) return
    dataBusy = true
    const owner = currentOwner()
    const controls = [...screen.querySelectorAll<HTMLButtonElement>('button')]
    controls.forEach(b => b.disabled = true)
    try { const status = await work(); if (owner===currentOwner()) notify(status) }
    catch (error) { if (owner===currentOwner()) notify(message(error)) }
    finally {
      dataBusy = false
      if (token === generation) enter(owner===currentOwner() ? 'settings' : 'home')
    }
  }
  el('reset-timing').onclick = () => {
    for (const band of timingBands) el<HTMLInputElement>('color-' + band).value = timingDefaults.colors[band]
    for (const band of thresholds) el<HTMLInputElement>('threshold-' + band).value = String(timingDefaults[band])
  }
  const volume = (id: 'correct' | 'miss') => el<HTMLInputElement>(id + '-volume').valueAsNumber / 100
  for (const id of ['correct', 'miss'] as const) {
    const control = el<HTMLInputElement>(id + '-volume')
    control.oninput = () => { el(id + '-volume-value').textContent = control.value + '%' }
    el(id + '-preview').onclick = () => {
      const value = volume(id)
      void enableAudio().then(() => tone(id === 'miss', value))
    }
  }
  el('settings-save').onclick = async () => {
    const selected = [...screen.querySelectorAll<HTMLSelectElement>('[data-roman]')]
    const next: Settings = {
      theme: el<HTMLSelectElement>('theme').value as Settings['theme'],
      correctSound: { enabled: el<HTMLInputElement>('correct-sound').checked, volume: volume('correct') },
      missSound: { enabled: el<HTMLInputElement>('miss-sound').checked, volume: volume('miss') },
      countdown: Number(el<HTMLSelectElement>('countdown').value),
      live: el<HTMLInputElement>('live-setting').checked,
      ghostRace: {
        mode: el<HTMLSelectElement>('ghost-mode-setting').value as RaceMode,
        ...Object.fromEntries(raceKeys.map(key=>[key, el<HTMLInputElement>('ghost-'+key+'-setting').checked]))
      } as RaceSettings,
      timing: {
        ...Object.fromEntries(thresholds.map(band => [band, el<HTMLInputElement>('threshold-' + band).valueAsNumber])),
        colors: Object.fromEntries(timingBands.map(band => [band, el<HTMLInputElement>('color-' + band).value]))
      } as TimingScale,
      preferences: Object.fromEntries(selected.filter(s => s.value).map(s => [s.dataset.roman!, s.value]))
    }
    if (!validTiming(next.timing)) {
      notify('閾値は 0 ＜ 速い ≤ 1 ＜ 遅い ＜ かなり遅い ＜ 大きな停滞 の順に設定してください。')
      return
    }
    void busy(async () => {
      await applySettings(next)
      ghostRaceChoice = undefined
      return '設定を保存しました。'
    })
  }
  let append = false
  el<HTMLSelectElement>('deck-mode').onchange = event => {
    settingsDeckMode = (event.currentTarget as HTMLSelectElement).value as QuestionMode
  }
  const selectDeck = (add: boolean) => {
    append = add
    el<HTMLInputElement>('deck-file').click()
  }
  el('load-deck').onclick = () => selectDeck(false)
  el('append-deck').onclick = () => selectDeck(true)
  const changeDeck = async (mode: QuestionMode, raw: unknown) => {
    const sources = { ...rawDecks, [mode]: raw }
    const updated = prepareDecks(sources, settings.preferences)
    await savePref('question-decks', sources)
    rawDecks = sources
    deck = updated
    return 'カスタム・練習用の問題集を更新しました。'
  }
  el<HTMLInputElement>('deck-file').onchange = e => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0]
    if (file) void busy(async () => {
      const mode = settingsDeckMode
      const incoming: unknown = JSON.parse(await file.text())
      if (!append) return changeDeck(mode, incoming)
      const added = prepareDeck(incoming, settings.preferences, mode)
      const current = deck.filter(p => p.word.questionMode === mode)
      const words = new Map(current.map(p => [p.word.text, { text: p.word.text, reading: p.word.reading }]))
      for (const { word } of added) {
        if (!words.has(word.text)) words.set(word.text, { text: word.text, reading: word.reading })
      }
      const count = words.size - current.length
      await changeDeck(mode, { version: current[0].word.version, words: [...words.values()] })
      return `問題を ${count} 件追加しました。重複は既存の問題を使います。`
    })
  }
  el('sample').onclick = () => { void busy(() => changeDeck(settingsDeckMode, defaultDecks[settingsDeckMode])) }
  el('deck-out').onclick = () => download(settingsDeckMode + '.json', JSON.stringify(rawDecks[settingsDeckMode], null, 2), 'application/json')
  el('backup').onclick = () => { void busy(async () => {
    const owner = currentOwner()
    const backup = await runJob<Blob>({ type: 'export',owner })
    if (currentOwner() === owner) download('typing-lab-backup.json', backup)
    return 'バックアップを出力しました。'
  }) }
  el('restore').onclick = () => el<HTMLInputElement>('restore-file').click()
  el<HTMLInputElement>('restore-file').onchange = e => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0]
    if (file) void busy(async () => {
      const progress = el('restore-progress')
      progress.hidden = false
      try {
        const { imported, skipped } = await runJob<{ imported: number; skipped: number }>({ type: 'import', file })
        cache = null
        best = await personalBest()
        return `復元 ${imported} 件 · 重複スキップ ${skipped} 件`
      } finally { progress.hidden = true }
    })
  }
  el('delete').onclick = () => {
    if (!confirm('保存済みの全プレー記録と生打鍵を削除します。削除しますか？')) return
    void busy(async () => {
      await clearRecords()
      best = {}
      cache = null
      return 'プレー記録を削除しました。'
    })
  }
}

enter(location.hash === '#account' ? 'account' : ghostCodeInput ? 'ghost' : 'home')
void (async () => {
  try {
    await openDB(null)
    await recoverDrafts(null)
    const saved = await Promise.all([settingsFromDB(), pref('question-decks', defaultDecks), personalBest(),
      pref<unknown>('question-filter', defaultQuestions), pref('launch', launch)])
    settings = { ...defaults, ...saved[0], timing: validTiming(saved[0].timing) ? saved[0].timing : timingDefaults }
    standardDeck = prepareDecks(defaultDecks, settings.preferences)
    try {
      rawDecks = { ...defaultDecks, ...saved[1] }
      deck = prepareDecks(rawDecks, settings.preferences)
    } catch (error) {
      rawDecks = defaultDecks
      deck = prepareDecks(defaultDecks, settings.preferences)
      notify('保存した問題集を開けなかったため、初期問題集を読み込みました。' + message(error))
    }
    if (validQuestions(saved[3])) questions = saved[3]
    if (saved[4] && (saved[4].mode === 'competition' || saved[4].mode === 'custom') &&
      questionModes.includes(saved[4].discipline) && Number.isSafeInteger(saved[4].keys) && saved[4].keys > 0 &&
      typeof saved[4].ghost === 'boolean' && validPaceTarget(saved[4].score)) launch = saved[4]
    historyDiscipline = launch.discipline
    best = saved[2]
    theme()
    ready = true
  } catch (error) {
    notify('IndexedDB を使用できません。通常の Edge または Chrome で開いてください。 ' + message(error))
  }
  if (page === 'home' || page === 'settings' || page === 'practice' || page === 'ghost') enter(page)
})()

async function refreshAccount(owner: string, history = false) {
  const snap = await syncSnapshot(owner)
  if (currentOwner() !== owner) return
  cloudMissing = snap.meta.syncedAt ? snap.catalog.filter(row=>row.state==='ready' && !snap.local.has(row.source_id ?? row.id)).length : null
  if (history) { cache=null; const next=await personalBest(owner); if (currentOwner()===owner) best=next }
  if (page==='result' && play) await showResultCloud(play,snap)
  const hint = el('sync-coverage')
  if (hint) hint.textContent = coverageText()
}
function updateOwner() {
  const account = startupAuth?.identity
  const owner = account?.confirmed && !account.needsPassword ? account.id : null
  if (owner === currentOwner()) return
  useOwner(owner); cloudMissing=null; cache=null; best={}; ghostSource=null; ticket=null; ghostHistoryFilter=''
  engine?.setOwner(owner)
  if (owner) void recoverDrafts(owner).then(()=>refreshAccount(owner,true)).catch(e=>notify(message(e)))
  else void personalBest(null).then(v=>{if(currentOwner()===null)best=v})
  if (recorder) el<HTMLButtonElement>('end-play')?.click()
  else if (owner && page === 'account' && ghostLoginReturn) enter('ghost')
  else if (!pendingSave && page !== 'account') { play=null; enter(page==='ghost' ? 'ghost' : 'home') }
}
startupAuth?.watch(updateOwner)
void startupAuth?.ready.then(updateOwner,()=>{})
function coverageText() {
  if (!currentOwner()) return ''
  return '端末のログで集計します。' + (cloudMissing === null ? 'クラウドの概要は未同期です。' :
    'クラウドのみの記録 ' + cloudMissing + ' 件。')
}
function coverage() { return '<p id="sync-coverage" class="hint">' + esc(coverageText()) + '</p>' }
function analysisFilter() { return '<label>終了状態<select id="analysis-status">'+options([['all','すべて'],['complete','完走のみ'],['interrupted','途中終了のみ']],analysisStatus)+'</select></label>' }
function interruptSummary(record: Play) {
  const s=record.session, row=record.results.at(-1)
  const text=record.words.find(w=>w.id===row?.wordId)?.text??'—'
  const end=s.interruption
  const kind=end ? { explicit:'操作で中断',focus:'フォーカス喪失',pagehide:'ページ非表示・離脱',recovered:'チェックポイントから復旧',pool:'問題不足' }[end.kind] : '記録された終了理由 '+s.reason
  return '<section class="panel"><h2>途中終了の記録</h2><p>'+esc(kind)+' · 完了 '+record.results.filter(r=>r.complete).length+' 問 · 中断した問題 '+esc(text)+'</p><p>受理済み '+esc(end?.path??row?.path??'')+' · 正打鍵 '+s.k+' · ミス '+s.m+'</p>'+(end?'<p class="hint">中断時の表示 '+esc(end.display)+'</p>':'')+'</section>'
}
