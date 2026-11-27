import { createAnalysis, type Analysis } from './analysis'
import { BACKUP_FORMAT, BACKUP_VERSION, csv } from './backup'
import { clearRecords, getPlay, openDB, personalBest, pref, savePlay, savePref, sessionsIn, settingsFromDB } from './db'
import { score, stats } from './metrics'
import { comparisonRequest, replay, validTiming, type Comparison } from './replay'
import { bandTitles, renderReplay } from './result-view'
import { Recorder } from './play'
import { createPracticeIndex, practiceDefaults, practiceSet, type PracticeIndex } from './practice'
import { practiceButton, practiceDetails, practiceLabels, setupPractice, targetLabel } from './practice-view'
import { bindQuestions, describeQuestions, questionControls, questionWarning, showQuestionAvailability } from './question-view'
import type { PracticeReport, WeaknessReport } from './practice-report'
import { preferenceOptions } from './roman'
import { defaults, questionModes, SCORE_VERSION, TARGET, timingBands, timingDefaults, type KeyInput, type Play, type PlayMode, type PracticePlan,
  type QuestionFilter, type QuestionMode, type Session, type Settings, type TimingScale } from './types'
import { defaultDecks, defaultQuestions, filterDeck, modeLabels, prepareDeck, prepareDecks, randomSet, validQuestions, type Prompt } from './words'
import { chart, download, el, empty, esc, head, keyboard, labelKey, matrix, metric, num, options, percent, series, table, unit,
  type KeyMetric, type PairMetric, type Series } from './view'
import type { Job } from './worker'

declare const __WORKER_SOURCE__: string
const screen = el('screen')
const nav = document.querySelector('nav')!
type Page = 'home' | 'practice' | 'play' | 'result' | 'history' | 'keys' | 'grams' | 'words' | 'settings'
let page: Page = 'home'
let settings: Settings = structuredClone(defaults)
let rawDecks: Record<QuestionMode, unknown> = defaultDecks
let deck: Prompt[] = []
let questions = structuredClone(defaultQuestions)
let practiceIndex: { source: Prompt[]; key: string; promise: Promise<PracticeIndex> } | null = null
let settingsDeckMode: QuestionMode = 'words'
let historyQuestionMode = 'all'
let historyLength = 'all'
let historyMin = 10
let historyMax = 20
let practiceDraft = structuredClone(practiceDefaults)
let analysisMode: PlayMode = 'normal'
let ignoreStartSpace = false
let ready = false
let recorder: Recorder | null = null
let play: Play | null = null
let pendingSave = false
let dataBusy = false
let best: number | null = null
let noticeTimer: ReturnType<typeof setTimeout>
let countTimer: ReturnType<typeof setTimeout>
let finishTimer: ReturnType<typeof setTimeout> | null = null
let audio: AudioContext | null = null
let background: Worker | null = null
let cancelBackground: (() => void) | null = null
let generation = 0
let chartObserver: ResizeObserver | null = null
let disposeReplay: (() => void) | null = null
let dateFrom = ''
let dateTo = ''
let gramFilter: 'all' | 'clean' | 'missed' = 'all'
let cache: { key: string; data: Analysis } | null = null
let resultSaved = false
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
function runJob<T>(job: Job, cancellable = false): Promise<T> {
  const url = URL.createObjectURL(new Blob([__WORKER_SOURCE__], { type: 'text/javascript' }))
  return new Promise<T>((resolve, reject) => {
    let worker: Worker
    try { worker = new Worker(url) } catch (error) { URL.revokeObjectURL(url); reject(error); return }
    const finish = () => {
      worker.terminate()
      URL.revokeObjectURL(url)
      if (background === worker) { background = null; cancelBackground = null }
    }
    if (cancellable) {
      background = worker
      cancelBackground = () => { finish(); reject(new Error('集計を切り替えました。')) }
    }
    worker.onmessage = ({ data }) => {
      finish()
      if ('error' in data) reject(new Error(data.error))
      else resolve(data.result)
    }
    worker.onerror = (error) => { finish(); reject(new Error(error.message || '分析処理を起動できませんでした。')) }
    worker.postMessage(job)
  })
}
function enter(next: Page) {
  if (isLocked() && !(next === 'play' || next === 'result')) return
  generation++
  cancelBackground?.()
  chartObserver?.disconnect()
  chartObserver = null
  disposeReplay?.()
  disposeReplay = null
  window.scrollTo(0, 0)
  page = next
  for (const a of nav.querySelectorAll('a')) {
    if (a.dataset.nav === next) a.setAttribute('aria-current', 'page')
    else a.removeAttribute('aria-current')
  }
  if (next === 'home') home()
  else if (next === 'practice') practiceScreen()
  else if (next === 'history') historyScreen()
  else if (next === 'keys' || next === 'grams' || next === 'words') analysisScreen(next)
  else if (next === 'settings') settingsScreen()
  else if (next === 'result') resultScreen()
}
document.querySelector('.top')!.addEventListener('click', (event) => {
  const a = (event.target as HTMLElement).closest<HTMLAnchorElement>('[data-nav]')
  if (!a) return
  event.preventDefault()
  enter(a.dataset.nav as Page)
})
function home() {
  screen.innerHTML = `<section class="panel arena">
    <div class="arena-top"><span class="arena-status">ローマ字タイピング</span><span id="db-ready">${storageState()}</span></div>
    <div class="arena-center intro">
      <h1>タイピング計測</h1>
      <p class="muted">速度と正確さを測り、打鍵ログを苦手な並びの練習に活かす。</p>
      <button class="primary" id="begin" disabled>プレーを開始</button>
      <div class="hint"><kbd>Space</kbd> で開始、<kbd>Esc</kbd> で中断</div>
    </div>
    <div class="arena-foot"><span>ランダム出題 · 最短打鍵数 ${TARGET}</span></div>
  </section>
  <section class="panel">${questionControls(questions)}</section>
  <div class="metrics">${metric('総合自己ベスト', num(best))}${metric('開始前カウントダウン', settings.countdown + ' 秒')}
    ${metric('ミス音', settings.missSound.enabled ? 'ON' : 'OFF')}</div>`
  const button = el<HTMLButtonElement>('begin')
  button.onclick = () => begin()
  bindQuestions(screen, filter => {
    rememberQuestions(filter)
    const pool = filterDeck(deck, filter)
    const keys = pool.reduce((sum, p) => sum + p.word.min, 0)
    const warning = questionWarning(filter) || (ready && keys < TARGET ?
      pool.length ? '該当問題の最短打鍵数が合計300に届きません。' : '条件に該当する問題がありません。' : '')
    showQuestionAvailability(screen, pool.length, keys, warning)
    button.disabled = !ready || Boolean(warning)
  })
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
function begin(practice: PracticePlan | null = null, prepared?: Prompt[], filter = questions) {
  if (!ready || isLocked()) return
  let selected
  const warning = questionWarning(filter)
  if (warning) { notify(warning); return }
  try { selected = prepared ?? randomSet(filterDeck(deck, filter)) } catch (error) { notify(message(error)); return }
  if (settings.correctSound.enabled || settings.missSound.enabled) void enableAudio()
  enter('play')
  nav.inert = true
  const showLive = settings.live !== false
  const goal = practice?.count ?? TARGET
  const fields = [...(practice ? [] : [['score', '暫定 Score'], ['anwpm', 'ANWPM']]),
    ['wpm', 'WPM'], ['nwpm', 'NWPM'], ['accuracy', '正確率'], ['time', '経過'], ['words', '完了ワード']]
  screen.innerHTML = `<section id="play" class="panel arena">
    <div class="arena-top"><span id="play-status" class="arena-status">準備</span><span class="mini-number" id="progress-label" ${showLive ? '' : 'hidden'}>0 / ${goal}</span></div>
    <progress id="progress" ${showLive ? '' : 'hidden'} max="${goal}" value="0" aria-label="${practice ? '完了問題数' : '完了したワードの最短打鍵数'}"></progress>
    <div class="arena-center"><div id="counter" class="countdown"></div>
      <div id="prompt" hidden><div id="japanese" class="jp"></div><div id="roman" class="roma"><span id="typed" class="done"></span><span id="current" class="current"></span><span id="tail"></span></div></div>
    </div>
    <div class="live-summary" ${showLive ? '' : 'hidden'}>
      <div class="live-stats">
        ${fields.map(([id, label]) =>
          '<div><span>' + label + '</span><b id="live-' + id + '" class="numeric">—</b></div>').join('')}
        <div><span>全ミス</span><b id="live-misses" class="numeric">MISS 0</b></div>
      </div><div class="hint live-note">${practice ? '速度・正確率は完了ワードが対象' : 'スコア・速度・正確率は完了ワードが対象'}</div>
    </div>
    <div class="arena-foot"><span class="hint">${practice ? practiceLabels[practice.style] + ' · ' +
      esc(practice.targets.map(targetLabel).join(' / ')) : showLive ? '最短打鍵 ' + TARGET + ' で完走' : ''}</span><button id="end-play" type="button" tabindex="-1"><kbd>Esc</kbd> 中断</button></div>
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
  }
  const currentRecorder = new Recorder(crypto.randomUUID(), Date.now(), performance.timeOrigin, structuredClone(settings), selected, {
    now: () => performance.now(),
    show(word, row) {
      clearTimeout(errorTimer)
      roman.classList.remove('error')
      counter.hidden = true
      prompt.hidden = false
      japanese.textContent = word.word.text
      status.textContent = '第 ' + (row.order + 1) + ' 問'
      paint()
      row.displayAt = performance.now()
      requestAnimationFrame(() => {
        if (currentRecorder.word !== row || currentRecorder.phase !== 'play') return
        row.frameBeforePaint = performance.now()
        requestAnimationFrame(() => {
          if (recorder === currentRecorder && currentRecorder.phase !== 'finish') row.followingFrame = performance.now()
        })
      })
    }
  }, practice, structuredClone(filter))
  recorder = currentRecorder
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
        progress.value = practice ? completedWords : completedN
        progressLabel.textContent = progress.value + ' / ' + goal
      }
    }
    liveTimer = setInterval(updateLive, 125)
  }
  const abort = () => {
    currentRecorder.stop('escape', performance.now())
    finish()
  }
  el('end-play').onclick = abort
  const target = performance.now() + settings.countdown * 1000
  const countdown = () => {
    const remaining = target - performance.now()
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
    play = currentRecorder.finish()
    resultSaved = false
    void saveResult()
  }
  function finish(force = false) {
    if (!finishing) {
      finishing = true
      clearTimeout(countTimer)
      clearInterval(liveTimer)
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
  enter('result')
  try {
    play.session = await savePlay(play)
    resultSaved = true
    cache = null
    if (play.session.status === 'complete' && play.session.mode === 'normal' && play.session.score !== null)
      best = Math.max(best ?? 0, play.session.score)
  } catch (error) {
    notify('保存できませんでした。' + message(error))
  } finally {
    pendingSave = false
    if (page === 'result') resultScreen()
  }
}
function resultScreen() {
  if (!play) return
  const shown = play
  const s = shown.session
  const reasons = { target: '完走', escape: '途中終了', focus: 'フォーカス喪失で中断', pool: '問題不足で中断' }
  const delta = s.status === 'complete' && s.score !== null && s.priorBest !== null ? s.score - s.priorBest : null
  const running = pendingSave ? '保存中…' : resultSaved ? '保存済み' : '未保存'
  if (s.practice) {
    screen.innerHTML = head('練習結果', practiceLabels[s.practice.style] + ' · ' + reasons[s.reason] + ' · ' + running) +
      '<p class="hint">' + esc(describeQuestions(s.questions)) + '</p>' +
      '<div id="practice-details">' + empty(pendingSave ? '練習記録を保存中…' : '練習記録を分析中…') + '</div>' + resultControls()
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
    <p class="hint">${esc(describeQuestions(s.questions))}。問題の長さや出題モードが違うとスコアの比較に影響します。</p>
    <div class="metrics">
      ${metric('Score', num(s.score), true)}${metric('ANWPM', num(s.anwpm))}${metric('NWPM', num(s.nwpm))}${metric('WPM', num(s.wpm))}
      ${metric('Accuracy', percent(s.accuracy))}${metric('NAccuracy', percent(s.nAccuracy))}
      ${metric('総合自己ベストとの差', delta === null ? '—' : (delta > 0 ? '+' : '') + num(delta))}
    </div>
    <div class="metrics">
      ${metric('ミス数', String(s.m))}${metric('最短 / 正打鍵 / 総打鍵', s.n + ' / ' + s.k + ' / ' + (s.k + s.m))}
      ${metric('プレー時間', unit(s.elapsed === null ? null : s.elapsed / 1000, ' s'))}
      ${metric('平均初打鍵', unit(s.initial, ' ms'))}${metric('平均初正打鍵', unit(s.firstCorrect, ' ms'))}
      ${metric('平均 RKPM', num(s.rkpm))}${metric('平均 NRKPM', num(s.nrkpm))}
    </div>
    <section class="panel"><h2>理論スコア　<span class="numeric">${num(s.theoretical)}</span></h2>
      <p class="hint">${s.status === 'complete' ? context : '完走したプレーで算出します。'}</p></section>
    <div id="replay-detail"></div>
    <div class="grid2" id="result-grams"></div>` + resultControls()
  if (!pendingSave) {
    const report = replay(shown, settings.timing)
    const view = renderReplay(el('replay-detail'), shown, report, settings)
    disposeReplay = view.dispose
    const token = generation
    const query = comparisonRequest(shown, report.words)
    void runJob<Comparison>({ type: 'comparison', request: query }, true).then(data => {
      if (token === generation) view.setHistory(data)
    }, () => {
      if (token === generation) view.setHistory(null)
    })
    const summary = createAnalysis()
    summary.add(shown)
    const grams = summary.finish().grams
    const slow = grams.filter(g => g.delta > 0 && g.count >= 2).sort((a, b) => b.loss - a.loss).slice(0, 7)
    const errors = grams.filter(g => g.misses).sort((a, b) => b.misses - a.misses || b.count - a.count).slice(0, 7)
    el('result-grams').innerHTML = `<section class="panel"><h2>今回遅かった文字列</h2>
      <p class="hint">2回以上出現・推定損失順</p>${table(['文字列', '回数', '平均 ms/間隔', '平均との差 ms', '推定損失 ms'],
      slow.map(g => [esc(g.gram), g.count, num(g.interval), num(g.delta), num(g.loss)]))}</section>
      <section class="panel"><h2>今回ミスが多かった文字列</h2>
      <p class="hint">打鍵間にミスを含んだ区間</p>${table(['文字列', '出現', 'ミスあり', 'ミス率'],
      errors.map(g => [esc(g.gram), g.count, g.misses, percent(g.missRate)]))}</section>`
  }
  bindResultControls(shown)
}
function resultControls() {
  const disabled = pendingSave ? 'disabled' : ''
  return `<div class="controls"><button class="primary" id="again" ${disabled}>もう一度 <kbd>Space</kbd></button>
    <button id="see-history" ${disabled}>履歴へ</button>
    ${play?.session.practice ? '<button id="practice-change" ' + disabled + '>練習条件を変更</button>' : ''}
    ${!pendingSave && !resultSaved ? '<button id="retry-save">保存を再試行</button><button id="rescue">このプレーを JSON で保存</button>' : ''}
    </div>`
}
function bindResultControls(shown: Play) {
  const plan = shown.session.practice
  el('again').onclick = () => repeatPlay(shown)
  el('see-history').onclick = () => { analysisMode = shown.session.mode; enter('history') }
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
  const plan = shown.session.practice
  const filter = shown.session.questions ?? questions
  if (plan) startPractice(plan, filter)
  else begin(null, undefined, filter)
}

function bounds() {
  const from = dateFrom ? new Date(dateFrom + 'T00:00:00').getTime() : 0
  const to = dateTo ? new Date(dateTo + 'T23:59:59.999').getTime() : Number.MAX_SAFE_INTEGER
  if (from > to) throw new Error('開始日は終了日以前にしてください。')
  return [from, to] as const
}
function dateControls() {
  return `<div class="controls"><label>記録の種類<select id="analysis-mode">${options([['normal', '通常'], ['practice', '練習']], analysisMode)}</select></label>
    <label>開始日<input id="date-from" type="date" value="${esc(dateFrom)}"></label>
    <label>終了日<input id="date-to" type="date" value="${esc(dateTo)}"></label><button id="apply-date">適用</button><button id="clear-date">全期間</button></div>`
}
function dates(refresh: () => void) {
  el<HTMLSelectElement>('analysis-mode').onchange = event => {
    analysisMode = (event.currentTarget as HTMLSelectElement).value as PlayMode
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
  const normal = analysisMode === 'normal'
  screen.innerHTML = head('プレー履歴', '期間と出題条件を選んで成績を比較できます。条件の違いはスコアに影響します。') +
    '<section class="panel">' + dateControls() + `<div class="controls">
      <label>出題モード<select id="history-question-mode">${options([['all', 'すべて'],
        ...questionModes.map(mode => [mode, modeLabels[mode] + 'のみ'] as [string, string]),
        ['mixed', '複数モード'], ['legacy', '旧記録']], historyQuestionMode)}</select></label>
      <label>文字数条件<select id="history-length">${options([['all', 'すべて'], ['unlimited', '制限なし'],
        ['limited', '制限あり'], ['exact', '最小・最大と完全一致']], historyLength)}</select></label>
      ${historyLength === 'exact' ? '<label>最小文字数<input type="number" min="1" max="240" id="history-min" value="' +
        historyMin + '"></label><label>最大文字数<input type="number" min="1" max="240" id="history-max" value="' +
        historyMax + '"></label><button id="history-apply-length">文字数条件を適用</button>' : ''}
    </div>${normal ? '<div id="filtered-best"></div>' : ''}<div id="data"></div></section>`
  dates(() => enter('history'))
  el<HTMLSelectElement>('history-question-mode').onchange = event => {
    historyQuestionMode = (event.currentTarget as HTMLSelectElement).value
    enter('history')
  }
  el<HTMLSelectElement>('history-length').onchange = event => {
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
      const sessions = (await sessionsIn(...bounds(), analysisMode)).filter(s => {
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
      if (normal) {
        let record: number | null = null
        for (const s of sessions) if (s.status === 'complete' && s.scoreVersion === SCORE_VERSION && s.score !== null)
          record = Math.max(record ?? s.score, s.score)
        el('filtered-best').innerHTML = '<div class="metrics">' + metric('絞り込み内の自己ベスト', num(record)) + '</div>'
      }
      if (!sessions.length) { data.innerHTML = empty('まだ対象期間にプレー記録がありません。'); return }
      const byId = new Map(sessions.map(s => [s.id, s]))
      data.innerHTML = `<div class="controls"><label>指標<select id="series">${options(Object.entries(series)
        .filter(([key]) => normal || !['score', 'anwpm', 'theoretical'].includes(key)).map(([k, v]) => [k, v[0]]), normal ? 'score' : 'wpm')}</select></label>
        <label><input id="include-aborted" type="checkbox"> 中断を含む</label><button id="csv-history">履歴 CSV</button></div>
        <div id="stats" class="metrics"></div><canvas id="chart" class="chart" role="img" aria-label="プレー指標の時系列グラフ"></canvas>
        <div class="stripe"><button id="history-back">前へ</button><span id="history-count" class="hint"></span><button id="history-next">次へ</button></div><div id="history-table"></div>`
      let cursor = 0
      const select = el<HTMLSelectElement>('series')
      const include = el<HTMLInputElement>('include-aborted')
      const get = () => sessions.filter(s => include.checked || s.status === 'complete')
      const canvas = el<HTMLCanvasElement>('chart')
      const redraw = () => chart(canvas, get(), select.value as Series)
      const render = () => {
        const key = select.value as Series
        const factor = series[key][1]
        const filtered = get()
        const stat = stats(filtered.map(s => s[key] === null ? null : s[key]! * factor))
        el('stats').innerHTML = metric('平均', num(stat.avg)) + metric('中央値', num(stat.median)) +
          metric('最大', num(stat.max)) + metric('標準偏差', num(stat.sd)) + metric('計測数', String(stat.count))
        canvas.hidden = !stat.count
        if (stat.count) redraw()
        const reversed = [...filtered].reverse()
        el('history-table').innerHTML = table(['日時', '出題条件', '状態', ...(normal ? ['Score'] : ['練習対象']), series[key][0], '詳細'], reversed.slice(cursor, cursor + 25).map(s =>
          [esc(fullDate(s.date)), esc(describeQuestions(s.questions)), s.status === 'complete' ? '完走' : '中断', normal ? num(s.score) : esc(s.practice?.targets.map(targetLabel).join(' / ')),
            num(s[key] === null ? null : s[key]! * factor),
            '<button data-play="' + esc(s.id) + '">表示</button>']))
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
        ...(normal ? { score: s.score, anwpm: s.anwpm, theoretical: s.theoretical, score_version: s.scoreVersion } :
          { targets: s.practice?.targets.join(' / '), style: s.practice?.style }),
        nwpm: s.nwpm, wpm: s.wpm, accuracy: s.accuracy, nAccuracy: s.nAccuracy,
        rkpm: s.rkpm, nrkpm: s.nrkpm, initial_ms: s.initial, first_correct_ms: s.firstCorrect
      }))))
      el('history-table').onclick = async e => {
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

type AnalysisPage = 'keys' | 'grams' | 'words'
const analysisTitles: Record<AnalysisPage, [string, string]> = {
  keys: ['キー分析', '押下時間・流入／流出間隔・ロールオーバーをキーごとに確認します。'],
  grams: ['N-gram 分析', '同じワード内にある2〜4文字の連続した正打鍵を集計します。'],
  words: ['ワード分析', 'ワードごとの速度とミス率を比較し、打鍵位置ごとの間隔を確認します。']
}
function analysisScreen(kind: AnalysisPage) {
  const token = generation
  screen.innerHTML = head(...analysisTitles[kind]) + '<section class="panel">' + dateControls() +
    (kind === 'grams' ? `<div class="controls"><label>区間のミス<select id="gram-filter">${options([['all', '全区間'], ['clean', 'ミスなし'], ['missed', 'ミスあり']], gramFilter)}</select></label></div>` : '') +
    '<div id="analysis-data"></div></section>'
  dates(() => enter(kind))
  const filter = kind === 'grams' ? gramFilter : 'all'
  const filterSelect = el<HTMLSelectElement>('gram-filter')
  if (filterSelect) filterSelect.onchange = () => { gramFilter = filterSelect.value as typeof gramFilter; enter(kind) }
  const container = el('analysis-data')
  container.innerHTML = empty('打鍵ログを集計中…')
  void (async () => {
    try {
      const [from, to] = bounds()
      const mode = analysisMode
      const key = [from, to, filter, mode].join('/')
      const data = cache?.key === key ? cache.data : await runJob<Analysis>({ type: 'analysis', from, to, filter, mode }, true)
      if (token !== generation) return
      cache = { key, data }
      if (kind === 'keys') renderKeys(container, data)
      if (kind === 'grams') renderGrams(container, data)
      if (kind === 'words') renderWords(container, data)
    } catch (error) { if (token === generation) container.innerHTML = empty(message(error)) }
  })()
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
    ${table(['キー', '正打鍵', 'ミス', 'ミス率', '押下 ms', '流入 ms', '流出 ms', 'ロール率', 'ロール計測数', '練習'],
      [...data.keys].sort((a, b) => a.key.localeCompare(b.key)).map(r => [esc(labelKey(r.key)),
        r.count, r.misses, percent(r.missRate), num(r.hold), num(r.incoming), num(r.outgoing), percent(r.roll), r.observed, practiceButton(r.key)]))}
    <div class="stripe"></div><h2>打鍵間隔ヒートマップ</h2>
    <div class="controls"><label>表示指標<select id="pair-field">${options(pairFields, 'avg')}</select></label><button id="csv-pairs">打鍵間隔 CSV</button></div>
    <p class="hint">行は直前、列は次のキーです。— は未計測です。</p><div id="matrix"></div>`
  const key = el<HTMLSelectElement>('key-field')
  const pair = el<HTMLSelectElement>('pair-field')
  const redrawKeys = () => { el('keyboard').innerHTML = keyboard(data.keys, key.value as KeyMetric) }
  const redrawPairs = () => { el('matrix').innerHTML = matrix(data.pairs, pair.value as PairMetric) }
  key.onchange = redrawKeys
  pair.onchange = redrawPairs
  el('csv-keys').onclick = () => download('keys.csv', csv(data.keys))
  el('csv-pairs').onclick = () => download('pairs.csv', csv(data.pairs))
  redrawKeys()
  redrawPairs()
}
function renderGrams(container: HTMLElement, data: Analysis) {
  type Gram = Analysis['grams'][number]
  const columns: [keyof Gram, string][] = [
    ['gram', '文字列'], ['length', '長さ'], ['count', '回数'], ['avg', '平均 ms'], ['interval', '平均 ms/間隔'],
    ['median', '中央値 ms'], ['sd', '標準偏差 ms'], ['p90', 'P90 ms'], ['missRate', 'ミス率'],
    ['min', '最速 ms'], ['delta', '平均との差 ms'], ['loss', '推定損失 ms']
  ]
  const fields: [keyof Gram, string][] = [...columns, ['baseline', '全体平均'], ['misses', 'ミス区間数'], ['max', '最長']]
  container.innerHTML = `<p class="hint">苦手候補は同じ文字列長の平均より遅い区間です。推定損失は練習優先度の参考値です。</p>
    <div class="controls">
      <label>文字列検索<input id="gram-query" type="search" placeholder="例 sya"></label>
      <label>長さ<select id="gram-length">${options([['0', 'すべて'], ['2', '2文字'], ['3', '3文字'], ['4', '4文字']], '0')}</select></label>
      <label>最小出現回数<input id="gram-count" type="number" min="1" step="1" value="5"></label>
      <label>並べ替え<select id="gram-sort">${options(fields, 'loss')}</select></label>
      <label>順序<select id="gram-direction">${options([['desc', '降順'], ['asc', '昇順']], 'desc')}</select></label>
      <button id="csv-grams">絞り込み結果 CSV</button>
    </div><div id="gram-table"></div>
    <div class="stripe"><button id="gram-back">前へ</button><span id="gram-page" class="hint"></span><button id="gram-next">次へ</button></div>`
  const search = el<HTMLInputElement>('gram-query')
  const length = el<HTMLSelectElement>('gram-length')
  const count = el<HTMLInputElement>('gram-count')
  const sort = el<HTMLSelectElement>('gram-sort')
  const direction = el<HTMLSelectElement>('gram-direction')
  let cursor = 0
  let rows: Gram[] = []
  const update = () => {
    const field = sort.value as keyof Gram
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
    el('gram-table').innerHTML = table([...columns.map(([, label]) => label), '練習'], rows.slice(cursor, cursor + 45).map(g =>
      [...columns.map(([field]) => field === 'gram' ? esc(targetLabel(g.gram)) : field === 'missRate' ? percent(g.missRate) :
        field === 'length' || field === 'count' ? g[field] : num(g[field] as number | null)), practiceButton(g.gram)]))
    el('gram-page').textContent = rows.length ? (cursor + 1) + '–' + Math.min(cursor + 45, rows.length) + ' / ' + rows.length : '0 件'
    el<HTMLButtonElement>('gram-back').disabled = !cursor
    el<HTMLButtonElement>('gram-next').disabled = cursor + 45 >= rows.length
  }
  for (const control of [search, length, count, sort, direction]) control.oninput = () => { cursor = 0; update() }
  el('gram-back').onclick = () => { cursor -= 45; render() }
  el('gram-next').onclick = () => { cursor += 45; render() }
  el('csv-grams').onclick = () => download('ngrams.csv', csv(rows))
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
    <div id="word-detail"><p class="hint">ワードの「間隔」で入力経路別の並びを確認できます。</p></div>`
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
        num(w.best), w.bestMiss ?? '—', percent(w.missRate), '<button data-word="' + (cursor + i) + '">間隔</button>']))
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
  el('word-table').onclick = e => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-word]')
    if (!btn) return
    const word = rows[Number(btn.dataset.word)]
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
  await savePref('settings', next)
  settings = next
  deck = updated
  theme()
}
function settingsScreen() {
  const token = generation
  const timing = settings.timing ?? timingDefaults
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
          <p class="hint">v0.3 は新しい保存領域を使います。旧版の記録は旧版に残り、v0.3 の履歴には表示されません。
            v0.3 のバックアップ（形式 v2）を復元できます。</p>
        </section>
      </div>
    </div>`
  const busy = async (work: () => Promise<string>) => {
    if (isLocked()) return
    dataBusy = true
    const controls = [...screen.querySelectorAll<HTMLButtonElement>('button')]
    controls.forEach(b => b.disabled = true)
    try { notify(await work()) } catch (error) { notify(message(error)) }
    finally {
      dataBusy = false
      if (token === generation) enter('settings')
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
    void busy(async () => { await applySettings(next); return '設定を保存しました。' })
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
    return filterDeck(updated, questions).reduce((sum, x) => sum + x.word.min, 0) < TARGET ?
      '問題集を保存しました。開始には最短打鍵数が合計300以上必要です。' : '問題集を更新しました。'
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
    download('typing-lab-backup.json', await runJob<Blob>({ type: 'export' }))
    return 'バックアップを出力しました。'
  }) }
  el('restore').onclick = () => el<HTMLInputElement>('restore-file').click()
  el<HTMLInputElement>('restore-file').onchange = e => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0]
    if (file) void busy(async () => {
      const { imported, skipped } = await runJob<{ imported: number; skipped: number }>({ type: 'import', file })
      cache = null
      best = await personalBest()
      return `復元 ${imported} 件 · 重複スキップ ${skipped} 件`
    })
  }
  el('delete').onclick = () => {
    if (!confirm('保存済みの全プレー記録と生打鍵を削除します。削除しますか？')) return
    void busy(async () => {
      await clearRecords()
      best = null
      cache = null
      return 'プレー記録を削除しました。'
    })
  }
}

enter('home')
void (async () => {
  try {
    await openDB()
    const saved = await Promise.all([settingsFromDB(), pref('question-decks', defaultDecks), personalBest(),
      pref<unknown>('question-filter', defaultQuestions)])
    settings = { ...defaults, ...saved[0], timing: validTiming(saved[0].timing) ? saved[0].timing : timingDefaults }
    try {
      rawDecks = { ...defaultDecks, ...saved[1] }
      deck = prepareDecks(rawDecks, settings.preferences)
    } catch (error) {
      rawDecks = defaultDecks
      deck = prepareDecks(defaultDecks, settings.preferences)
      notify('保存した問題集を開けなかったため、初期問題集を読み込みました。' + message(error))
    }
    if (validQuestions(saved[3])) questions = saved[3]
    best = saved[2]
    theme()
    ready = true
  } catch (error) {
    notify('IndexedDB を使用できません。通常の Edge または Chrome で開いてください。 ' + message(error))
  }
  if (page === 'home' || page === 'settings' || page === 'practice') enter(page)
})()
