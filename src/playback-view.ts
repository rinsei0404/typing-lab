import { after } from './motion'
import { jump, loopTime, makePlayback } from './playback'
import { speedChart, speedHint, speedMarks } from './speed-view'
import { tapeTimeline, type TimeMark } from './timeline'
import type { Play } from './types'
import { esc, labelKey, num, options, unit } from './view'

export type PlaybackPosition = { time?: number; end?: number; seq?: number; order?: number }
const rates = [.1, .25, .5, .75, 1, 1.5, 2, 4]
const timeText = (ms: number) => (ms / 1000).toFixed(3) + ' s'
const layout = [
  [['Escape', 'Esc'], ['Backquote', '`'], ...Array.from('1234567890', s => ['Digit' + s, s]), ['Minus', '-'], ['Equal', '='], ['Backspace', '⌫']],
  [['Tab', 'Tab'], ...Array.from('qwertyuiop', s => ['Key' + s.toUpperCase(), s]), ['BracketLeft', '['], ['BracketRight', ']'], ['Backslash', '\\']],
  [['CapsLock', 'Caps'], ...Array.from('asdfghjkl', s => ['Key' + s.toUpperCase(), s]), ['Semicolon', ';'], ['Quote', "'"], ['Enter', 'Enter']],
  [['ShiftLeft', 'Shift'], ...Array.from('zxcvbnm', s => ['Key' + s.toUpperCase(), s]), ['Comma', ','], ['Period', '.'], ['Slash', '/'], ['ShiftRight', 'Shift']],
  [['ControlLeft', 'Ctrl'], ['AltLeft', 'Alt'], ['MetaLeft', 'Meta'], ['Space', 'Space'], ['AltRight', 'Alt'], ['ControlRight', 'Ctrl']]
]

export function renderPlayback(root: HTMLElement, play: Play, position: PlaybackPosition, back: () => void) {
  const model = makePlayback(play)
  root.innerHTML = `<div class="controls"><button id="pb-back">戻る</button><button id="pb-play" class="primary" aria-pressed="false">再生</button>
    <button id="pb-reset">最初から</button><label>再生速度<select id="pb-rate">${options(rates.map(rate => [String(rate), rate + '×']), '1')}</select></label>
    <output id="pb-time"></output></div>
  <input id="pb-seek" type="range" min="0" step="any" max="${model.duration}" aria-label="再生位置" class="full-range">
  <div class="controls pb-steps"><button id="pb-word-prev">前の問題</button><button id="pb-word-next">次の問題</button>
    <button id="pb-event-prev">前のイベント</button><button id="pb-event-next">次のイベント</button>
    <button id="pb-miss-prev">前のミス</button><button id="pb-miss-next">次のミス</button>
    <button id="pb-stall-prev">前の停滞</button><button id="pb-stall-next">次の停滞</button></div>
  <section class="panel replay-player"><div id="pb-word-status" class="hint"></div><div id="pb-japanese" class="jp long-prompt"></div>
    <div class="roman-frame"><div id="pb-roman-scroll" class="roman-viewport"><div id="pb-roman" class="roma"><span class="done" id="pb-typed"></span><span class="current" id="pb-current"></span><span id="pb-tail"></span></div></div>
    <span id="pb-marker" class="pace-marker" aria-hidden="true" hidden></span></div>
    <p id="pb-missing-text" class="hint"></p><div id="pb-stats" class="hint"></div><p id="pb-ghost" class="hint"></p></section>
  <details class="panel" open><summary>キーボードとイベント</summary>
    <p class="hint">色の塗りつぶしは押下中（正打鍵は緑、ミスは赤）。青い枠は次の入力候補。物理位置には記録した code を使用します。</p>
    <div class="pb-keyboard" aria-label="キー押下状態">${layout.map(row => '<div>' + row.map(([code, key]) =>
      `<span data-code="${code}" data-key="${esc(key)}"${code === 'Space' ? ' class="pb-space"' : ''}>${esc(key)}</span>`).join('') + '</div>').join('')}</div>
    <p id="pb-held" class="hint"></p><p id="pb-event"></p><p id="pb-release-note" class="hint"></p></details>
  <details class="panel" open><summary>打鍵タイムライン</summary>
    <p class="hint">棒は押下から解放まで、解放を確認できない押下は短い印で表示します。押下が重なると棒が上下に並びます。青は問題切替と初回入力待ち、赤はミス・停滞・フォーカス喪失です。クリックで選択、ドラッグで区間指定。</p>
    <div class="controls"><label>表示幅<select id="pb-zoom"><option value="0">全体</option><option value="500">0.5秒</option>
      <option value="1000">1秒</option><option value="2000">2秒</option><option value="5000">5秒</option><option value="10000">10秒</option><option value="30000">30秒</option></select></label>
      <label><input type="checkbox" id="pb-follow" checked> 再生位置に追従</label>
      <label>区間開始 (秒)<input id="pb-loop-a" type="number" min="0" step="0.001"></label>
      <label>区間終了 (秒)<input id="pb-loop-b" type="number" min="0" step="0.001"></label>
      <label><input type="checkbox" id="pb-loop" disabled> 区間を繰り返す</label><button id="pb-loop-start">区間の先頭へ</button></div>
    <div class="motion-track"><canvas id="pb-tape" class="motion-chart tape" aria-label="キー押下のタイムライン"></canvas><span id="pb-tape-cursor" aria-hidden="true"></span></div>
    <div id="pb-scroll" class="timeline-scroll" tabindex="0" aria-label="タイムラインの横スクロール"><div></div></div>
    <output id="pb-window" class="hint"></output></details>
  <details class="panel" open><summary>速度と停滞</summary><label>指標 <select id="pb-speed-mode"><option value="interval">打鍵間隔と移動中央値</option>
    <option value="rate">局所速度（実打鍵/分）</option></select></label><p class="hint">${speedHint}</p>
    <div class="motion-track"><canvas id="pb-speed" class="motion-chart" role="img" aria-label="打鍵間隔と局所速度"></canvas><span id="pb-speed-cursor" aria-hidden="true"></span></div></details>`
  const el = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector<T>('#pb-' + id)!
  const tapeCanvas = el<HTMLCanvasElement>('tape'), speedCanvas = el<HTMLCanvasElement>('speed')
  const scroller = el('scroll'), rail = scroller.firstElementChild as HTMLElement
  const zoom = el<HTMLSelectElement>('zoom'), follow = el<HTMLInputElement>('follow'), seek = el<HTMLInputElement>('seek')
  const a = el<HTMLInputElement>('loop-a'), b = el<HTMLInputElement>('loop-b'), loop = el<HTMLInputElement>('loop')
  const playButton = el<HTMLButtonElement>('play'), rate = el<HTMLSelectElement>('rate')
  const rowMarkers = speedMarks(model)
  const marks: TimeMark[] = [...rowMarkers, ...play.results.flatMap((r): TimeMark[] => r.firstAttemptAt === null ? [] :
    [{ time: r.firstAttemptAt - model.origin, start: r.displayAt - model.origin, kind: 'word' }]),
  ...play.session.focus.map(mark => ({ time: mark.time - model.origin, kind: 'focus' as const }))]
  const tape = tapeTimeline(tapeCanvas, model.motion.presses.map(p => ({ start: p.down.time - model.origin,
    end: p.up && p.hold !== null ? p.up.time - model.origin : null, key: p.down.key, code: p.down.code,
    miss: p.down.judgment === 'miss', issue: p.issue, seq: p.down.seq })), marks)
  const speed = speedChart(speedCanvas, model, rowMarkers)
  const keyboardKeys = [...root.querySelectorAll<HTMLElement>('[data-code]')]
  const logical = new Map<string, Set<string>>()
  for (const press of model.motion.presses) if (press.down.input !== null && press.down.code && !press.down.shift) {
    const codes = logical.get(press.down.input) ?? new Set<string>()
    codes.add(press.down.code); logical.set(press.down.input, codes)
  }
  const media = matchMedia('(prefers-color-scheme: dark)')
  let now = 0, cursor = 0, anchor = 0, anchorTime = 0, playing = false, animation = 0, lastPlot = -Infinity
  let from = 0, span = Math.max(1, model.duration), lastRendered = -1
  let state = model.at(0), selection: [number, number] | undefined, drag: { time: number; x: number } | undefined
  let followScroll = -1, plotKey = ''
  const note = model.correctedClock + ' 件は記録順を維持するため再生位置を調整。個別時刻には記録値を表示します。'
  const missing = model.motion.presses.filter(p => p.issue === 'missing').length
  const duplicates = model.motion.unmatched
  el('release-note').textContent = (model.correctedClock ? note + ' ' : '') + '解放記録なし ' + missing + ' 件。対応する押下なし ' + duplicates + ' 件。'
  function refreshSelection() {
    const start = Math.min(model.duration, Math.max(0, a.valueAsNumber * 1000))
    const end = Math.min(model.duration, Math.max(0, b.valueAsNumber * 1000))
    selection = Number.isFinite(start) && end > start ? [start, end] : undefined
    loop.disabled = !selection
    if (!selection) loop.checked = false
    el<HTMLButtonElement>('loop-start').disabled = !selection
  }
  function setSelection(start: number, end: number) {
    a.value = (Math.max(0, start) / 1000).toFixed(3)
    b.value = (Math.min(model.duration, end) / 1000).toFixed(3)
    refreshSelection()
  }
  function positionRail() {
    const max = scroller.scrollWidth - scroller.clientWidth
    followScroll = model.duration > span ? Math.round(from / (model.duration - span) * max) : 0
    if (Math.abs(scroller.scrollLeft - followScroll) > 1) scroller.scrollLeft = followScroll
  }
  function setScale() {
    span = Math.max(1, Math.min(model.duration, Number(zoom.value) || model.duration))
    rail.style.width = Math.min(250_000, Math.max(scroller.clientWidth, scroller.clientWidth * model.duration / span)) + 'px'
    if (follow.checked) ensureVisible(true)
    else from = Math.max(0, Math.min(model.duration - span, from))
    positionRail()
  }
  function ensureVisible(force = false) {
    if (!follow.checked || !force && now >= from && now <= from + span * .9) return
    from = Math.max(0, Math.min(model.duration - span, now - span * .3))
    positionRail()
  }
  function renderPlots(force = false) {
    const to = from + span
    const mode = el<HTMLSelectElement>('speed-mode').value as 'interval' | 'rate'
    const key = [from, to, mode, selection?.join('/')].join('|')
    if (force || key !== plotKey) {
      plotKey = key
      tape.draw({ from, to, selection })
      speed(from, to, undefined, mode)
      el('window').textContent = '表示範囲 ' + timeText(from) + ' 〜 ' + timeText(to)
    }
    for (const [name, chart, left, right] of [['tape', tapeCanvas, 46, 8], ['speed', speedCanvas, 49, 9]] as const) {
      const pointer = el(name + '-cursor')
      pointer.hidden = now < from || now > to
      if (!pointer.hidden) pointer.style.left = left + (now - from) / span * (chart.clientWidth - left - right) + 'px'
    }
  }
  function refresh(force = false) {
    if (cursor !== lastRendered || force) {
      const lastWord = state.order
      state = model.at(cursor)
      lastRendered = cursor
      const e = state.event
      const p = model.press(e)
      el('word-status').textContent = state.row ? '第 ' + (state.order + 1) + ' 問 / ' + play.results.length + ' 問' : '出題前'
      el('japanese').textContent = state.word?.text ?? ''
      el('typed').textContent = state.path
      el('current').textContent = state.next ?? ''
      el('tail').textContent = state.rest?.slice(1) ?? ''
      el('missing-text').textContent = state.row && state.rest === null ? 'この記録には元の残り表示がありません。受理済み入力と記録済みの次キーを表示します。' : ''
      const current = el('current'), scroll = el('roman-scroll')
      scroll.scrollLeft = lastWord !== state.order ? 0 : Math.max(0, current.offsetLeft - scroll.clientWidth / 2)
      const held = [...state.held.values()]
      const expected = state.next === null ? undefined : logical.get(state.next)
      for (const key of keyboardKeys) {
        const physical = held.find(hit => hit.code === key.dataset.code)
        const next = Boolean(state.next && (expected ? expected.has(key.dataset.code!) :
          (state.next === ' ' ? 'Space' : state.next) === key.dataset.key))
        key.classList.toggle('pb-held', Boolean(physical))
        key.classList.toggle('pb-correct', physical?.judgment === 'correct')
        key.classList.toggle('pb-miss', physical?.judgment === 'miss')
        key.classList.toggle('pb-next', next)
        key.title = physical ? physical.code + ' / ' + labelKey(physical.key) : key.dataset.code!
      }
      el('held').textContent = '押下中 ' + (held.map(h => labelKey(h.key) + ' [' + (h.code || 'codeなし') + ']').join(' · ') || '—')
      const judgment = { correct: '正打鍵', miss: 'ミス', control: '操作キー', repeat: 'リピート' }
      el('event').textContent = e ? '#' + (e.seq + 1) + ' ' + e.type + ' · ' + labelKey(e.key) + ' [' + (e.code || 'codeなし') + '] · ' +
        timeText(e.time - model.origin) + (e.judgment ? ' · ' + judgment[e.judgment] : '') +
        (e.preferred ? ' · 入力直前の表示キー ' + labelKey(e.preferred) : '') +
        (p ? ' · 押下 ' + timeText(p.down.time - model.origin) + ' · 解放 ' + (p.up ? timeText(p.up.time - model.origin) : '記録なし') +
          ' · 押下時間 ' + (p.hold === null ? (p.issue === 'focus' ? 'フォーカス喪失を含む' : p.issue === 'clock' ? '時刻逆転' : '未計測') : unit(p.hold, ' ms')) : '') : 'イベントを選択してください。'
    }
    const live = model.live(state, now)
    el('roman').classList.toggle('error', state.lastInput?.judgment === 'miss' && now + model.origin - state.lastInput.time < 115)
    seek.value = String(now)
    el('time').textContent = timeText(now) + ' / ' + timeText(model.duration)
    const instant = state.latest?.iki && state.latest.iki > 0 ? 60_000 / state.latest.iki : null
    el('stats').textContent = '入力位置 ' + state.path.length + ' · ミス ' + state.misses + ' · 問題内 ' + unit(live.elapsed, ' ms') +
      ' · 初回入力 ' + unit(live.first, ' ms') + ' · 直前 IKI ' + unit(state.latest?.iki, ' ms') +
      ' · 瞬間速度 ' + unit(instant, ' 打鍵/分') + ' · 局所速度 ' + unit(state.latest?.rate, ' 打鍵/分') +
      (play.session.mode === 'practice' ? '' : ' · 暫定 Score ' + num(live.provisional))
    const ghost = live.ghost
    const marker = el('marker')
    if (ghost && ghost.steps > 0 && state.normalized !== null && state.rest !== null) {
      const scroll = el('roman-scroll'), caret = el('current').offsetLeft, width = el('roman').offsetWidth
      const progress = Math.max(0, Math.min(ghost.steps, ghost.intervals))
      const x = progress === 0 ? 0 : progress === ghost.steps ? width : progress <= state.normalized ?
        caret * progress / state.normalized : caret + (width - caret) * (progress - state.normalized) / (ghost.steps - state.normalized)
      const px = x - scroll.scrollLeft
      marker.hidden = px < 0 || px > scroll.clientWidth
      marker.style.left = Math.max(0, Math.min(px, scroll.clientWidth - 2)) + 'px'
    } else marker.hidden = true
    el('ghost').textContent = ghost ? '記録時のゴースト ' + (ghost.legacy ? '（累積）' : '（問題別）') +
      ' · ' + num(ghost.intervals) + ' / ' + ghost.steps + ' 間隔' +
      (ghost.gap === null ? ' · 入力側の正規化進捗は記録なし' : ' · ミスなし基準 ' +
        (ghost.gap < 0 ? '遅延 ' : '先行 ') + unit(Math.abs(ghost.gap), ' ms')) : ''
  }
  function move(time: number, exact?: number) {
    now = Math.min(model.duration, Math.max(0, time))
    cursor = exact ?? after(model.times, now)
    ensureVisible()
    refresh()
  }
  function pause() {
    playing = false; cancelAnimationFrame(animation)
    playButton.textContent = '再生'; playButton.setAttribute('aria-pressed', 'false')
  }
  function tick(clock: number) {
    if (!playing) return
    let time = anchorTime + (clock - anchor) * Number(rate.value)
    if (loop.checked && selection) time = loopTime(time, ...selection)
    move(time)
    if (clock - lastPlot > 45) { renderPlots(); lastPlot = clock }
    if (!loop.checked && now >= model.duration) { pause(); renderPlots(); return }
    animation = requestAnimationFrame(tick)
  }
  function start() {
    if (!model.duration) return
    if (loop.checked && selection && (now < selection[0] || now >= selection[1])) move(selection[0])
    else if (now >= model.duration) move(0)
    anchor = performance.now(); anchorTime = now
    playing = true; playButton.textContent = '一時停止'; playButton.setAttribute('aria-pressed', 'true')
    animation = requestAnimationFrame(tick)
  }
  const go = (time: number, exact?: number) => { pause(); move(time, exact); renderPlots() }
  const goEntry = (index: number | undefined) => { if (index !== undefined) go(model.times[index - 1] ?? 0, index) }
  const first = model.times[model.wordCursors[0] - 1] === 0 ? model.wordCursors[0] : 0
  function jumpButtons(name: string, list: number[]) {
    for (const [suffix, direction] of [['prev', -1], ['next', 1]] as const) {
      const button = el<HTMLButtonElement>(name + '-' + suffix)
      button.disabled = !list.length
      button.onclick = () => goEntry(jump(list, cursor, direction))
    }
  }
  el('word-prev').onclick = () => goEntry(model.wordCursors[state.order - 1])
  el('word-next').onclick = () => goEntry(model.wordCursors[state.order + 1])
  jumpButtons('event', model.eventCursors)
  jumpButtons('miss', model.missCursors); jumpButtons('stall', model.stallCursors)
  el('back').onclick = back
  playButton.disabled = model.duration === 0
  playButton.onclick = () => playing ? pause() : start()
  el('reset').onclick = () => { loop.checked = false; go(0, first); start() }
  rate.onchange = () => { if (playing) { anchorTime = now; anchor = performance.now() } }
  seek.oninput = () => go(seek.valueAsNumber)
  a.oninput = b.oninput = () => { refreshSelection(); renderPlots() }
  loop.onchange = () => { if (loop.checked && selection) { const resume = playing; go(selection[0]); if (resume) start() } }
  el('loop-start').onclick = () => { if (selection) go(selection[0]) }
  zoom.onchange = () => { setScale(); renderPlots() }
  follow.onchange = () => { ensureVisible(true); renderPlots() }
  el('speed-mode').onchange = () => renderPlots()
  scroller.onscroll = () => {
    const max = scroller.scrollWidth - scroller.clientWidth
    if (Math.abs(scroller.scrollLeft - followScroll) <= 1 || max <= 0) return
    follow.checked = false
    from = scroller.scrollLeft / max * (model.duration - span); renderPlots()
  }
  tapeCanvas.onpointerdown = e => {
    if (e.button !== 0) return
    tapeCanvas.setPointerCapture(e.pointerId)
    drag = { time: tape.timeAt(e.offsetX), x: e.offsetX }
  }
  tapeCanvas.onpointerup = e => {
    if (!drag) return
    const point = tape.timeAt(e.offsetX)
    if (Math.abs(e.offsetX - drag.x) > 5) {
      setSelection(Math.min(drag.time, point), Math.max(drag.time, point)); go(Math.min(drag.time, point))
    } else {
      const hit = tape.hit(e.offsetX, e.offsetY)
      const downCursor = hit ? model.eventCursors[hit.seq] : undefined
      const release = downCursor === undefined ? undefined : model.press(play.events[hit!.seq])?.up
      const upCursor = hit?.end != null && release && Math.abs(point - hit.end) < Math.abs(point - hit.start) ?
        model.eventCursors[release.seq] : undefined
      if (downCursor === undefined) go(point)
      else goEntry(upCursor ?? downCursor)
    }
    drag = undefined
  }
  tapeCanvas.onpointercancel = () => { drag = undefined }
  const sized = () => { setScale(); refresh(true); renderPlots(true) }
  const observer = new ResizeObserver(sized)
  observer.observe(tapeCanvas); observer.observe(el('roman-scroll'))
  const changeTheme = () => renderPlots(true)
  media.addEventListener('change', changeTheme)
  if (position.time !== undefined && position.end !== undefined) setSelection(position.time - model.origin, position.end - model.origin)
  else refreshSelection()
  if (position.seq !== undefined) goEntry(model.eventCursors[position.seq])
  else if (position.order !== undefined) goEntry(model.wordCursors[position.order])
  else if (position.time === undefined) go(0, first)
  else go(position.time - model.origin)
  if (position.time !== undefined || position.order !== undefined) zoom.value = '2000'
  setScale(); refresh(true); renderPlots()
  return () => { pause(); observer.disconnect(); media.removeEventListener('change', changeTheme) }
}
