import { bigramKey, measured, minimumHistory, positionKey, timingBand, type CompareMode, type Comparison, type ReplayKey, type ReplayWord, type replay } from './replay'
import { timingBands, timingDefaults, type Play, type Settings } from './types'
import { empty, esc, labelKey, metric, num, options, percent, table, unit } from './view'

type Replay = ReturnType<typeof replay>
const sub = <T extends HTMLElement = HTMLElement>(root: HTMLElement, id: string) => root.querySelector<T>('#' + id)!
const keyText = (key: string | null) => key === null ? '—' : labelKey(key)
const signed = (x: number | null) => x === null ? '—' : (x > 0 ? '+' : '') + num(x)
const seconds = (ms: number | null) => ms === null ? '—' : num(ms / 1000) + ' s'
export const bandTitles = { fast: '速い', normal: '通常', slow: '遅い', slower: 'かなり遅い', stall: '大きな停滞' }

const series = {
  score: ['累積 Score', (w: ReplayWord) => w.cumulative?.score ?? null],
  anwpm: ['累積 ANWPM', (w: ReplayWord) => w.cumulative?.anwpm ?? null],
  wpm: ['累積 WPM', (w: ReplayWord) => w.cumulative?.wpm ?? null],
  nwpm: ['累積 NWPM', (w: ReplayWord) => w.cumulative?.nwpm ?? null],
  accuracy: ['累積正確率 (%)', (w: ReplayWord) => w.cumulative?.accuracy == null ? null : 100 * w.cumulative.accuracy],
  miss: ['累積ミス数', (w: ReplayWord) => w.cumulativeMiss],
  word: ['ワード単体 Score', (w: ReplayWord) => w.perWord.score],
  wordAnwpm: ['ワード単体 ANWPM', (w: ReplayWord) => w.perWord.anwpm],
  rkpm: ['ワード単体 RKPM', (w: ReplayWord) => w.row.rkpm],
  nrkpm: ['ワード単体 NRKPM', (w: ReplayWord) => w.row.nrkpm]
} as const
type Series = keyof typeof series
const axes = {
  order: ['ワード番号', (w: ReplayWord) => w.row.order + 1, (x: number) => num(x).replace(/\.00$/, '')],
  time: ['経過時間 (s)', (w: ReplayWord) => w.cumulativeMs! / 1000, num],
  progress: ['最短打鍵の進捗 (%)', (w: ReplayWord) => 100 * w.progress!, (x: number) => num(x) + '%']
} as const
type Axis = keyof typeof axes

export function renderReplay(root: HTMLElement, play: Play, report: Replay, settings: Settings, openWord: (order: number) => void) {
  const timing = settings.timing ?? timingDefaults
  const { summary } = report
  for (const band of timingBands) root.style.setProperty('--band-' + band, timing.colors[band])
  root.innerHTML = `<section class="panel replay-panel">
    <div class="replay-heading"><div><h2>スコア推移</h2><p class="hint">ワードの完了時点で計算した成績</p></div>
      <div class="controls"><label>指標<select id="replay-series"><optgroup label="プレー累積">
        ${options(Object.entries(series).slice(0, 6).map(([id, value]) => [id, value[0]]), 'score')}</optgroup>
        <optgroup label="ワード単体">${options(Object.entries(series).slice(6).map(([id, value]) => [id, value[0]]), '')}</optgroup>
      </select></label><label>横軸<select id="replay-axis">${options(Object.entries(axes).map(([k, v]) => [k, v[0]]), 'order')}</select></label></div></div>
    <canvas class="replay-chart" id="replay-chart" tabindex="0" role="img" aria-label="ワード完了時の成績推移。左右キーで点を選択"></canvas>
    <div id="replay-point" class="replay-point hint"></div>
  </section>
  <section class="panel replay-panel" id="replay-heat">
    <div class="replay-heading"><div><h2>文字別の打鍵間隔</h2><p class="hint">文字にポインターを合わせるか、選択して詳細を表示</p></div>
      <label>色の基準<select id="heat-basis">${options([['session', '今回のプレーの中央値'], ['past', '過去全プレーの中央値'], ['bigram', '過去の同一 Bigram の中央値']], 'session')}</select></label></div>
    <div class="heat-legend" aria-label="凡例">
      <span class="chip first">初</span>
      <span class="chip band-fast">速い ≤${timing.fast}×</span><span class="chip band-normal">通常</span>
      <span class="chip band-slow">遅い ≥${timing.slow}×</span><span class="chip band-slower">かなり遅い ≥${timing.slower}×</span>
      <span class="chip band-stall">大きな停滞 ≥${timing.stall}×</span>
      <span class="chip bad">ミスあり</span><span class="chip unknown">基準なし</span>
    </div>
    <p class="hint" id="heat-reference"></p>
    <div id="heat-lines" class="heat-lines"></div>
    <aside class="key-inspector" id="key-inspector" role="tooltip" hidden></aside>
  </section>
  <section class="panel replay-panel">
    <h2>停滞と時間損失</h2>
    <div class="metrics replay-metrics">${metric('打鍵間隔 平均', unit(summary.avg, ' ms'))}${metric('中央値', unit(summary.median, ' ms'))}
      ${metric('P90', unit(summary.p90, ' ms'))}${metric('P95', unit(report.p95, ' ms'))}${metric('最長', unit(summary.max, ' ms'))}
      ${metric('停滞回数', summary.median && summary.median > 0 ? String(report.stalls.length) : '—')}
      ${metric('平均初打鍵時間', unit(play.session.initial, ' ms'))}${metric('初打鍵時間 合計', seconds(report.firstTotal))}
      ${metric('初打鍵時間の割合', percent(report.firstShare))}${metric('ミス区間 推定損失', seconds(report.missLoss))}</div>
    <h3>停滞ランキング</h3><p class="hint">今回の中央値の ${timing.slow} 倍以上・上位15箇所。各行から文字別の詳細を開けます。</p>
    <div id="stall-table">${table(['ワード', 'キー', '間隔 ms', '中央値比', 'ミス', '詳細'], report.stalls.slice(0, 15).map(({ w, key }) =>
        [esc(w.word.text), esc(keyText(key.previous) + ' → ' + keyText(key.key)), num(key.interval), num(key.interval! / summary.median!) + '×',
          key.misses.length, '<button data-stall-order="' + w.row.order + '" data-stall-position="' + key.position + '">表示</button>']))}</div>
    <h3 class="estimate-title">参考値</h3>
    <div class="metrics replay-metrics">${metric('停滞を中央値に置換した推定 Score', num(report.noStalls))}
      ${metric('ミス区間の超過とミス数を除いた推定 Score', num(report.noMisses))}</div>
    <details class="hint"><summary>推定に使った仮定</summary>
      <p>停滞推定は、該当した打鍵間隔を今回の中央値に置き換えます。ミスなし推定は、ミスを挟んだワード内間隔の中央値超過分を引き、ミス数を0にします。初正打鍵より前のミスには時間短縮を割り当てません。どちらも他の間隔が変わらないと仮定した参考値です。</p></details>
  </section>
  <section class="panel replay-panel">
    <div class="replay-heading"><div><h2>ワード別成績</h2><p class="hint" id="word-comparison-status">過去のワード別スコアを確認中</p></div>
      <div class="controls"><label>並べ替え<select id="replay-sort"></select></label><label>順序<select id="replay-direction">${options([['asc', '昇順'], ['desc', '降順']], 'asc')}</select></label></div></div>
    <div id="replay-words"></div></section>`
  let history: Comparison | null = null
  let historyState: 'loading' | 'ready' | 'error' = 'loading'
  const get = <T extends HTMLElement = HTMLElement>(id: string) => sub<T>(root, id)
  const heat = get('heat-lines')
  const mode = get<HTMLSelectElement>('heat-basis')
  const inspector = get('key-inspector')
  let pinned: HTMLButtonElement | null = null
  let hovered: HTMLButtonElement | null = null
  const priorFor = (w: ReplayWord, key: ReplayKey) => {
    if (key.previous === null || key.key === null) return { pairStats: null, samePosition: null }
    const pair = bigramKey(key.previous, key.key)
    return { pairStats: measured(history?.bigrams.get(pair)),
      samePosition: measured(history?.positions.get(positionKey(w.row.wordId, key.position, pair))) }
  }
  const baselineFor = (w: ReplayWord, key: ReplayKey) => {
    if (mode.value === 'past') return measured(history?.all)?.median ?? null
    if (mode.value === 'bigram') return priorFor(w, key).pairStats?.median ?? null
    return summary.median
  }
  function clearInspector() { inspector.hidden = true; pinned = null }
  function renderHeat() {
    const kind = mode.value as CompareMode
    const baseline = kind === 'session' ? summary.median : measured(history?.all)?.median ?? null
    const baselineText = baseline === null || baseline <= 0 ? '未計測' : unit(baseline, ' ms')
    const description = kind === 'session' ? '今回の中央値 ' + baselineText :
      historyState === 'loading' ? '過去の打鍵を集計中…' : historyState === 'error' ? '過去の記録を読み込めませんでした。' :
      kind === 'past' ? '過去 ' + (history?.plays ?? 0) + ' プレーの中央値 ' + baselineText :
      '今回より前の同一 Bigram を使用。' + minimumHistory + ' 件未満は未計測。'
    get('heat-reference').textContent = description
    if (!heat.hasChildNodes()) {
      heat.innerHTML = report.words.some(w => w.keys.length) ? report.words.filter(w => w.keys.length).map(w =>
        `<div class="heat-line"><div><span class="word-order">${String(w.row.order + 1).padStart(2, '0')}</span><b>${esc(w.word.text)}</b></div>
        <div><div class="heat-sequence">${w.keys.map((key, index) =>
          `<button type="button" class="heat-char" data-order="${w.row.order}" data-key-index="${index}" data-position="${key.position}"
          aria-label="${esc(w.word.text + ' ' + (key.position + 1) + '文字目 ' + keyText(key.key))}" aria-describedby="key-inspector">${esc(key.key === null ? '未入力' : keyText(key.key))}</button>`).join('')}</div>
        <div class="hint heat-meta">${unit(w.first, ' ms')} 初打鍵 <span>Score ${num(w.perWord.score)}</span> <span>ミス ${w.row.m}</span></div></div></div>`).join('') : empty('記録された文字がありません。')
    }
    for (const button of heat.querySelectorAll<HTMLButtonElement>('button')) {
      const w = report.words[Number(button.dataset.order)]
      const key = w.keys[Number(button.dataset.keyIndex)]
      const band = key.key === null ? 'unknown' : key.previous === null ? 'first' : 'band-' + timingBand(key.interval, baselineFor(w, key), timing)
      button.className = 'heat-char ' + band + (key.misses.length ? ' bad' : '')
    }
  }
  function inspect(button: HTMLButtonElement) {
    const w = report.words[Number(button.dataset.order)]
    const key = w.keys[Number(button.dataset.keyIndex)]
    const baseline = baselineFor(w, key)
    const { pairStats, samePosition } = priorFor(w, key)
    const previousText = historyState === 'loading' ? '集計中…' : '未計測'
    const describe = (s: typeof pairStats) => s ? `平均 ${num(s.average)} / 中央値 ${num(s.median)} ms · ${s.count} 件` : previousText
    const row = (label: string, value: string) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`
    inspector.innerHTML = `<div class="inspect-head"><b>${esc(w.word.text)}</b><span>${key.position + 1}文字目</span></div><dl>
      ${row('直前 → 対象', keyText(key.previous) + ' → ' + keyText(key.key))}
      ${key.key !== null && key.previous === null ?
        row('初打鍵 / 初正打鍵', unit(w.first, ' ms') + ' / ' + unit(w.firstCorrect, ' ms')) :
        row('打鍵間隔', unit(key.interval, ' ms')) + row('基準値に対する倍率', unit(key.interval !== null && baseline && baseline > 0 ? key.interval / baseline : null, '×'))}
      ${row('対象キーの押下時間', unit(key.hold, ' ms'))}
      ${row('前キーとのロールオーバー', key.rollover === null ? '未計測' : key.rollover ? 'あり' : 'なし')}
      ${row('過去の同一 Bigram', describe(pairStats))}
      ${row('過去の同一ワード・位置', describe(samePosition))}
      ${row('ミス打鍵', key.misses.length ? key.misses.length + ' 件' : 'なし')}
      </dl>${key.misses.length ? '<ul class="mistake-list">' + key.misses.map(event =>
        '<li><b>' + esc(keyText(event.key)) + '</b> → 有効キー ' + esc(event.candidates.map(keyText).join(' / ') || '—') + '</li>').join('') + '</ul>' : ''}`
    inspector.hidden = false
    const rect = button.getBoundingClientRect()
    const margin = 10
    inspector.style.left = Math.max(margin, Math.min(rect.left, window.innerWidth - inspector.offsetWidth - margin)) + 'px'
    inspector.style.top = Math.max(margin, rect.bottom + inspector.offsetHeight + 8 < window.innerHeight ?
      rect.bottom + 8 : rect.top - inspector.offsetHeight - 8) + 'px'
  }
  const target = (e: Event) => (e.target as HTMLElement).closest<HTMLButtonElement>('.heat-char')
  heat.onpointerover = e => {
    hovered = target(e)
    if (hovered && !pinned) inspect(hovered)
  }
  heat.onpointerout = e => {
    const b = target(e)
    if (b === hovered) hovered = null
    if (!pinned && b && document.activeElement !== b) inspector.hidden = true
  }
  heat.addEventListener('focusin', e => { const b = target(e); if (b) { pinned = null; inspect(b) } })
  heat.addEventListener('focusout', () => { if (!pinned) inspector.hidden = true })
  heat.onclick = e => { const b = target(e); if (b) { if (pinned === b) clearInspector(); else { pinned = b; inspect(b) } } }
  heat.onkeydown = e => { if (e.key === 'Escape') clearInspector() }
  const closeOnOutside = (e: PointerEvent) => {
    if (!heat.contains(e.target as Node) && !inspector.contains(e.target as Node)) clearInspector()
  }
  const onScroll = (e: Event) => {
    if (e.target === inspector) return
    if (pinned) {
      const bounds = pinned.getBoundingClientRect()
      if (bounds.bottom > 0 && bounds.top < window.innerHeight) { inspect(pinned); return }
    }
    inspector.hidden = true
  }
  document.addEventListener('pointerdown', closeOnOutside)
  document.addEventListener('scroll', onScroll, { capture: true, passive: true })
  mode.onchange = () => { clearInspector(); renderHeat() }
  get('stall-table').onclick = e => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-stall-order]')
    if (!b) return
    const found = heat.querySelector<HTMLButtonElement>(`[data-order="${Number(b.dataset.stallOrder)}"][data-position="${Number(b.dataset.stallPosition)}"]`)
    found?.scrollIntoView({ block: 'center' })
    found?.focus()
    if (found) { pinned = found; inspect(found) }
  }
  const bestFor = (w: ReplayWord) => {
    const before = history?.bestScores.get(w.row.wordId)
    return before === undefined || w.perWord.score === null ? null : w.perWord.score - before
  }
  const columns: [string, string, (w: ReplayWord) => number | string | null, ((x: number | null) => string)?][] = [
    ['order', '出題順', w => w.row.order + 1], ['word', 'ワード', w => w.word.text], ['path', '実際の入力', w => w.row.path],
    ['score', 'Score', w => w.perWord.score, num], ['anwpm', 'ANWPM', w => w.perWord.anwpm, num],
    ['wpm', 'WPM', w => w.perWord.wpm, num], ['nwpm', 'NWPM', w => w.perWord.nwpm, num],
    ['effective', '有効入力 ms', w => w.effective, num],
    ['rkpm', 'RKPM', w => w.row.rkpm, num], ['nrkpm', 'NRKPM', w => w.row.nrkpm, num],
    ['first', '初打鍵 ms', w => w.first, num], ['firstCorrect', '初正打鍵 ms', w => w.firstCorrect, num],
    ['elapsed', '完了 ms', w => w.elapsed, num], ['miss', 'ミス数', w => w.row.m], ['accuracy', '正確率', w => w.perWord.accuracy, percent],
    ['scoreTotal', '累積 Score', w => w.cumulative?.score ?? null, num], ['anwpmTotal', '累積 ANWPM', w => w.cumulative?.anwpm ?? null, num],
    ['nwpmTotal', '累積 NWPM', w => w.cumulative?.nwpm ?? null, num],
    ['delta', '自己ベスト差', bestFor, signed],
    ['n', '最短', w => w.row.n], ['k', '正打鍵', w => w.row.k], ['status', '状態', w => w.row.complete ? '完了' : '途中']
  ]
  const sort = get<HTMLSelectElement>('replay-sort')
  const direction = get<HTMLSelectElement>('replay-direction')
  sort.innerHTML = options(columns.map(([k, name]) => [k, name]), 'order')
  function renderTable() {
    const read = columns.find(([id]) => id === sort.value)![2]
    const sign = direction.value === 'asc' ? 1 : -1
    const sorted = [...report.words].sort((a, b) => {
      const x = read(a), y = read(b)
      if (x === null || y === null) return Number(x === null) - Number(y === null)
      return sign * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ja')) ||
        a.row.order - b.row.order
    })
    get('replay-words').innerHTML = table([...columns.map(([, label]) => label), '再生'], sorted.map(w => [...columns.map(([id, , value, fmt]) => {
      const v = value(w)
      const content = esc(fmt ? fmt(v as number | null) : v === null || v === '' ? '—' : v)
      return id === 'path' ? '<span class="numeric">' + content + '</span>' : content
    }), '<button data-replay-word="' + w.row.order + '">リプレイ</button>']))
    get('word-comparison-status').textContent = historyState === 'loading' ? '過去のワード別ベストを集計中…' :
      historyState === 'error' ? '過去のワード別ベストを読み込めませんでした。' : '差は同じワードの過去最高 Score が基準です。'
  }
  sort.onchange = () => { direction.value = sort.value === 'order' ? 'asc' : 'desc'; renderTable() }
  get('replay-words').onclick = e => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-replay-word]')
    if (button) openWord(Number(button.dataset.replayWord))
  }
  direction.onchange = renderTable
  renderTable()
  renderHeat()
  const stopChart = replayChart(root, report.words)
  return {
    setHistory(data: Comparison | null) {
      history = data
      historyState = data ? 'ready' : 'error'
      renderHeat()
      renderTable()
      const selected = pinned ?? hovered ?? (document.activeElement instanceof HTMLButtonElement && heat.contains(document.activeElement) ? document.activeElement : null)
      if (selected && !inspector.hidden) inspect(selected)
    },
    dispose() {
      stopChart()
      document.removeEventListener('pointerdown', closeOnOutside)
      document.removeEventListener('scroll', onScroll, true)
    }
  }
}

function replayChart(root: HTMLElement, words: ReplayWord[]) {
  const canvas = sub<HTMLCanvasElement>(root, 'replay-chart')
  const note = sub(root, 'replay-point')
  const indicator = sub<HTMLSelectElement>(root, 'replay-series')
  const axis = sub<HTMLSelectElement>(root, 'replay-axis')
  const points = words.filter(w => w.cumulative !== null)
  let rendered: { x: number; y: number; word: ReplayWord }[] = []
  let active = -1
  const draw = () => {
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    if (width < 160 || height < 80) return
    const dpr = Math.min(window.devicePixelRatio, 2)
    canvas.width = width * dpr
    canvas.height = height * dpr
    const ctx = canvas.getContext('2d')!
    ctx.scale(dpr, dpr)
    const colors = getComputedStyle(canvas)
    const color = (name: string) => colors.getPropertyValue(name).trim()
    const [label, value] = series[indicator.value as Series]
    const [, xValue, formatX] = axes[axis.value as Axis]
    const xy = points.flatMap(word => {
      const y = value(word)
      return y === null ? [] : [{ x: xValue(word), y, word }]
    })
    rendered = []
    if (!xy.length) { note.textContent = 'この指標を計算できる完了ワードがありません。'; return }
    const loX = Math.min(...xy.map(p => p.x)), hiX = Math.max(...xy.map(p => p.x))
    const min = Math.min(...xy.map(p => p.y)), max = Math.max(...xy.map(p => p.y))
    const pad = (max - min || Math.max(1, max * .15)) * .12
    const bottom = height - 29
    const left = 64
    const right = width - 23
    const top = 21
    const loY = Math.max(0, min - pad)
    const hiY = max + pad
    const forY = (y: number) => bottom - (bottom - top) * (y - loY) / (hiY - loY)
    const forX = (x: number) => loX === hiX ? (left + right) / 2 : left + (right - left) * (x - loX) / (hiX - loX)
    ctx.font = '11px monospace'
    ctx.strokeStyle = color('--line')
    ctx.fillStyle = color('--muted')
    ctx.textAlign = 'right'
    for (let i = 0; i <= 4; i++) {
      const y = loY + (hiY - loY) * i / 4
      ctx.beginPath()
      ctx.moveTo(left, forY(y))
      ctx.lineTo(right, forY(y))
      ctx.stroke()
      ctx.fillText(num(y), left - 7, forY(y) + 3)
    }
    ctx.textAlign = 'center'
    const xDivisions = loX === hiX ? 0 : axis.value === 'order' ? Math.min(4, hiX - loX) : 4
    for (let i = 0; i <= xDivisions; i++) {
      let x = xDivisions === 0 ? loX : loX + (hiX - loX) * i / xDivisions
      if (axis.value === 'order') x = Math.round(x)
      ctx.fillText(formatX(x), forX(x), height - 8)
    }
    rendered = xy.map(point => ({ x: forX(point.x), y: forY(point.y), word: point.word }))
    ctx.strokeStyle = color('--active')
    ctx.fillStyle = color('--active')
    ctx.lineWidth = 2
    ctx.beginPath()
    rendered.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))
    ctx.stroke()
    ctx.beginPath()
    for (const p of rendered) { ctx.moveTo(p.x + 3, p.y); ctx.arc(p.x, p.y, 3, 0, Math.PI * 2) }
    ctx.fill()
    const selected = rendered[active]
    if (!selected) { note.textContent = label + ' · 点にポインターを合わせるか、グラフで左右キーを押してください。'; return }
    const w = selected.word
    ctx.beginPath()
    ctx.strokeStyle = color('--muted')
    ctx.lineWidth = 1
    ctx.setLineDash([4, 4])
    ctx.moveTo(selected.x, top)
    ctx.lineTo(selected.x, bottom)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.beginPath()
    ctx.arc(selected.x, selected.y, 6, 0, Math.PI * 2)
    ctx.fill()
    note.innerHTML = `<b>第${w.row.order + 1}問 · ${esc(w.word.text)}</b> <span>${esc(label)} <strong>${num(value(w))}</strong></span>
      <span>経過 ${seconds(w.cumulativeMs)} · 進捗 ${percent(w.progress)}</span>
      <span>累積 Score ${num(w.cumulative?.score)} · ANWPM ${num(w.cumulative?.anwpm)} · WPM ${num(w.cumulative?.wpm)} · NWPM ${num(w.cumulative?.nwpm)}
      · 正確率 ${percent(w.cumulative?.accuracy)} · ミス ${w.cumulativeMiss}</span>
      <span>単体 Score ${num(w.perWord.score)} · ANWPM ${num(w.perWord.anwpm)} · WPM ${num(w.perWord.wpm)} · NWPM ${num(w.perWord.nwpm)}
      · RKPM ${num(w.row.rkpm)} · NRKPM ${num(w.row.nrkpm)} · 正確率 ${percent(w.perWord.accuracy)} · ミス ${w.row.m}</span>`
  }
  const select = (i: number) => { if (active !== i) { active = i; draw() } }
  canvas.onpointermove = e => {
    let nearest = -1, distance = Infinity
    const rect = canvas.getBoundingClientRect()
    for (const [i, p] of rendered.entries()) {
      const d = Math.abs(p.x - (e.clientX - rect.left)) + .25 * Math.abs(p.y - (e.clientY - rect.top))
      if (d < distance) { distance = d; nearest = i }
    }
    select(nearest)
  }
  canvas.onpointerleave = () => select(-1)
  canvas.onkeydown = e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    if (rendered.length) select(Math.min(rendered.length - 1, Math.max(0, active + (e.key === 'ArrowRight' ? 1 : -1))))
  }
  const reset = () => { active = -1; draw() }
  indicator.onchange = reset
  axis.onchange = reset
  const observer = new ResizeObserver(draw)
  observer.observe(canvas)
  draw()
  return () => observer.disconnect()
}
