import type { RolloverReport } from './motion'
import { occurrencePageSize, type Occurrence, type OccurrenceQuery, type Occurrences } from './occurrences'
import type { PlaybackPosition } from './playback-view'
import { practiceButton, targetLabel } from './practice-view'
import { tapeTimeline } from './timeline'
import { empty, esc, labelKey, metric, num, percent, table, unit } from './view'
import { modeLabels } from './words'
import type { PlayMode } from './types'

export const playModeLabels: Record<PlayMode, string> = { competition: '競技', custom: 'カスタム', practice: '練習', ghost:'対戦' }
const rollText = (value: boolean | null) => value === null ? '未計測' : value ? 'あり' : 'なし'
const date = (ms: number) => esc(new Date(ms).toLocaleString('ja-JP'))

export function renderRollover(root: HTMLElement, data: RolloverReport) {
  const summary = data.all
  const largest = Math.max(1, ...data.bins)
  const total = data.totals.reduce((sum, x) => sum + x, 0)
  root.innerHTML = `<div class="metrics">${metric('プレー数', String(data.plays))}${metric('有効なワード内遷移', String(summary.observed))}
    ${metric('ロールオーバー率', percent(summary.rollRate))}${metric('確認できた最大同時押下数', String(data.max))}
    ${metric('平均押下時間', unit(data.hold.avg, ' ms'))}${metric('押下時間中央値', unit(data.hold.median, ' ms'))}
    ${metric('押下時間標準偏差', unit(data.hold.sd, ' ms'))}${metric('押下時間標本数', String(data.hold.count))}
    ${metric('平均重複時間', unit(summary.overlap.avg, ' ms'))}${metric('最大重複時間', unit(summary.overlap.max, ' ms'))}</div>
    <p class="hint">ロールオーバーは Flight Time が負の遷移です。重複時間は両キーを実際に押していた時間（重複なしは 0 ms）。少数標本は参考値です。</p>
    <details open><summary>遷移の分類と指標</summary><p class="hint">ロール有無をそろえたミス率・速度は観測上の比較です。
    解放欠損 ${data.missing} 件、異常な押下 ${data.invalid} 件、時刻逆転・フォーカス喪失をまたぐ遷移 ${data.abnormal} 件、
    リピート ${data.repeats} 件、対応する押下がない解放 ${data.unmatched} 件。</p>
    ${table(['遷移', '件数', '判定可能', 'ロール率', '平均 IKI ms', '平均 Flight ms', '重複標本数', '平均重複 ms', 'ミス率'],
      [['同一問題内', summary], ['ミスなし', data.clean], ['ミスあり', data.missed], ['問題をまたぐ', data.cross],
        ['ロールあり', data.roll], ['ロールなし', data.noRoll]].map(([title, raw]) => {
        const r = raw as typeof summary
        return [title as string, r.count, r.observed, percent(r.rollRate), num(r.iki.avg), num(r.flight.avg), r.overlap.count, num(r.overlap.avg), percent(r.missRate)]
      }))}</details>
    <div class="grid2"><details open><summary>Flight Time の分布</summary>
      ${table(['範囲 ms', '件数', '頻度'], data.bins.map((n, i) => [
        i === 0 ? data.bounds[0] + ' 未満' : i === data.bounds.length ? data.bounds[i - 1] + ' 以上' : data.bounds[i - 1] + ' 〜 ' + data.bounds[i],
        n, '<meter min="0" max="' + largest + '" value="' + n + '"></meter>']))}</details>
    <details open><summary>同時押下数の時間分布</summary><p class="hint">有効な解放を観測できた入力キーに基づく下限です。</p>
      ${table(['確認できたキー数', '合計 ms', '割合'], data.totals.map((ms, i) => [i, num(ms), percent(total ? ms / total : null)]))}</details></div>
    <details><summary>キー別の押下時間</summary>
      ${table(['キー', '標本数', '平均 ms', '中央値 ms', '標準偏差 ms', 'P90 ms'], data.keys.map(row => [esc(labelKey(row.key)),
        row.count, num(row.avg), num(row.median), num(row.sd), num(row.p90)]))}</details>
    <details open><summary>Bigram 別ロールオーバー</summary>
      <div class="controls"><label>文字列検索<input type="search" id="roll-search"></label>
      <label>並び順<select id="roll-sort"><option value="observed">標本数順</option><option value="rollRate">ロール率順</option></select></label></div>
      <div id="roll-pairs"></div><div class="stripe"><button id="roll-prev">前へ</button><output id="roll-count"></output><button id="roll-next">次へ</button></div></details>`
  const query = root.querySelector<HTMLInputElement>('#roll-search')!, sort = root.querySelector<HTMLSelectElement>('#roll-sort')!
  const target = root.querySelector<HTMLElement>('#roll-pairs')!, previous = root.querySelector<HTMLButtonElement>('#roll-prev')!
  const next = root.querySelector<HTMLButtonElement>('#roll-next')!, count = root.querySelector<HTMLElement>('#roll-count')!
  let cursor = 0
  const render = () => {
    const rows = data.pairs.filter(row => row.pair.includes(query.value.normalize('NFKC').toLowerCase())).sort((a, b) =>
      sort.value === 'rollRate' ? (b.rollRate ?? -1) - (a.rollRate ?? -1) || b.observed - a.observed : b.observed - a.observed)
    target.innerHTML = table(['Bigram', '打鍵遷移', '有効標本', 'ロール率', '平均 IKI ms', '平均 Flight ms', '平均重複 ms', 'ミス率', '練習'],
      rows.slice(cursor, cursor + 30).map(r => [esc(targetLabel(r.pair)), r.count, r.observed, percent(r.rollRate),
        num(r.iki.avg), num(r.flight.avg), num(r.overlap.avg), percent(r.missRate), practiceButton(r.pair)]))
    previous.disabled = cursor === 0; next.disabled = cursor + 30 >= rows.length
    count.textContent = rows.length ? (cursor + 1) + '–' + Math.min(rows.length, cursor + 30) + ' / ' + rows.length : '0 件'
  }
  query.oninput = sort.onchange = () => { cursor = 0; render() }
  previous.onclick = () => { cursor -= 30; render() }; next.onclick = () => { cursor += 30; render() }
  render()
}

const keyTimes = (r: Occurrence) => r.bars.filter(bar => !bar.miss).map(bar => esc(labelKey(bar.key)) + ' ' +
  (bar.end === null ? '—' : num(bar.end - bar.start) + ' ms')).join(' · ')
const links = (r: Occurrence, field: 'flight' | 'overlap') => r.steps.map(step => num(step[field])).join(' / ') || '—'
const description = (r: Occurrence) => '第 ' + (r.order + 1) + ' 問・' + (r.position + 1) + '打目 / ' +
  '前 ' + (r.prev ? targetLabel(r.prev) : '文頭') + '・後 ' + (r.next ? targetLabel(r.next) : '文末')
const identity = (r: Occurrence) => r.sessionId + ':' + r.seq

function renderComparison(root: HTMLElement, gram: string, a: Occurrence, b: Occurrence) {
  root.innerHTML = `<h3>${esc(targetLabel(gram))} の比較</h3><p class="hint">最初の対象キーの押下を 0 ms に揃えています。前後の文字と問題は各場面に表示します。</p>
    ${[a, b].map((row, i) => `<div class="compare-timeline"><h4>${i === 0 ? 'A' : 'B'}　${esc(row.text)}</h4>
      <p class="hint">${date(row.date)} · ${esc(description(row))} · ${esc(row.path)} · 所要 ${unit(row.duration, ' ms')} · ミス ${row.missed}</p>
      <canvas class="motion-chart compare-chart" role="img" aria-label="場面 ${i === 0 ? 'A' : 'B'} の押下タイムライン"></canvas>
      <p class="hint">押下時間 ${keyTimes(row) || '—'}</p></div>`).join('')}
    ${table(['遷移', 'A IKI', 'B IKI', '差 B−A', 'A / B 押下', 'A / B Flight', 'A / B 重複', 'A / B ロール', 'A / B ミス'],
      Array.from({ length: Math.max(a.steps.length, b.steps.length) }, (_, i) => {
        const l = a.steps[i], r = b.steps[i]
        return [esc(targetLabel(l?.pair ?? r?.pair ?? gram)), unit(l?.iki, ' ms'), unit(r?.iki, ' ms'),
          unit(l?.iki == null || r?.iki == null ? null : r.iki - l.iki, ' ms'),
          ...(['hold', 'flight', 'overlap'] as const).map(key => num(l?.[key]) + ' / ' + num(r?.[key])),
          rollText(l?.roll ?? null) + ' / ' + rollText(r?.roll ?? null), (l?.miss ?? '—') + ' / ' + (r?.miss ?? '—')]
      }))}<p id="compare-observation" class="hint"></p>${practiceButton(gram)}`
  const compared = a.steps.flatMap((l, i) => {
    const r = b.steps[i]
    return l.iki === null || r?.iki == null ? [] : [{ l, r, delta: r.iki - l.iki }]
  }).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))[0]
  const observation = root.querySelector<HTMLElement>('#compare-observation')!
  if (compared && compared.delta !== 0) {
    const { l, r, delta } = compared
    observation.textContent = '最も差が大きい遷移は ' + targetLabel(l.pair) + '（' + (delta > 0 ? 'B' : 'A') + ' が ' +
      unit(Math.abs(delta), ' ms') + ' 長い）。' + (l.hold !== null && r.hold !== null && l.flight !== null && r.flight !== null ?
        'B−A の内訳は押下 ' + unit(r.hold - l.hold, ' ms') + '、Flight ' + unit(r.flight - l.flight, ' ms') + '。' : '押下または解放の時刻は一部未計測です。') +
      (l.miss !== r.miss ? 'この遷移にはミス数の差もあります。' : '')
  } else observation.textContent = compared ? '計測できた打鍵間隔は同じです。' : '両場面で計測できた打鍵間隔がありません。'
  const bars = [...a.bars, ...b.bars]
  const from = Math.min(-10, ...bars.map(bar => bar.start))
  const to = Math.max(100, ...bars.map(bar => bar.end ?? bar.start)) + 10
  const plots = [...root.querySelectorAll('canvas')].map((canvas, i) => tapeTimeline(canvas, (i === 0 ? a : b).bars))
  const draw = () => plots.forEach(plot => plot.draw({ from, to, now: 0 }))
  const observer = new ResizeObserver(draw)
  root.querySelectorAll('canvas').forEach(canvas => observer.observe(canvas))
  return () => observer.disconnect()
}

export function setupOccurrences(root: HTMLElement, gram: string, initialMiss: OccurrenceQuery['miss'],
  fetch: (query: OccurrenceQuery) => Promise<Occurrences>, open: (id: string, position: PlaybackPosition) => void) {
  root.innerHTML = `<h3>${esc(targetLabel(gram))} の出現場面</h3>
    <form id="scene-form" class="controls"><label>並べ替え<select name="sort"><option value="date">新しい順</option>
      <option value="fast">速い順</option><option value="slow">遅い順</option><option value="stall">停滞の超過時間順</option></select></label>
      <label>ミス<select name="miss"><option value="all">すべて</option><option value="yes">あり</option><option value="no">なし</option></select></label>
      <label>ロールオーバー<select name="roll"><option value="all">すべて</option><option value="yes">あり</option>
      <option value="no">なし</option><option value="unknown">未計測</option></select></label>
      <label>直前のキー<input name="prev" maxlength="1" placeholder="^ は文頭"></label>
      <label>直後のキー<input name="next" maxlength="1" placeholder="$ は文末"></label><button>絞り込む</button></form>
    <div id="scene-candidates"></div><div id="scene-data"></div><div class="stripe"><button id="scene-prev">前へ</button>
    <output id="scene-count"></output><button id="scene-next">次へ</button></div>
    <div class="controls"><output id="scene-selected"></output><button id="scene-clear">選択を解除</button></div>
    <div id="scene-comparison"></div>`
  const el = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector<T>('#scene-' + id)!
  const form = el<HTMLFormElement>('form'), info = el('data'), candidates = el('candidates'), compare = el('comparison')
  const count = el('count'), prev = el<HTMLButtonElement>('prev'), next = el<HTMLButtonElement>('next')
  const filters = new FormData(form)
  ;(form.elements.namedItem('miss') as HTMLSelectElement).value = initialMiss
  const read = (formData: FormData, offset: number): OccurrenceQuery => ({ gram, offset,
    sort: formData.get('sort') as OccurrenceQuery['sort'], miss: formData.get('miss') as OccurrenceQuery['miss'],
    roll: formData.get('roll') as OccurrenceQuery['roll'], prev: String(formData.get('prev')).normalize('NFKC').toLowerCase(),
    next: String(formData.get('next')).normalize('NFKC').toLowerCase() })
  let query = { ...read(filters, 0), miss: initialMiss }, generation = 0
  let rows: Occurrence[] = []
  let selected: Occurrence[] = []
  let disposeComparison: (() => void) | undefined
  const buttons = (i: number) => '<button data-scenes-action="replay" data-scene="' + i + '">リプレイ</button> ' +
    '<button data-scenes-action="compare" data-scene="' + i + '" aria-pressed="false">比較に選択</button>'
  const refreshComparison = () => {
    const active = new Set(selected.map(identity))
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-scenes-action=compare]'))
      button.setAttribute('aria-pressed', String(active.has(identity(rows[Number(button.dataset.scene)]))))
    el('selected').textContent = selected.length + ' / 2 場面を選択' +
      (selected.length === 1 ? ' · A ' + selected[0].text + '（' + (selected[0].position + 1) + '打目）' : '')
    disposeComparison?.(); disposeComparison = undefined
    compare.innerHTML = ''
    if (selected.length === 2) disposeComparison = renderComparison(compare, gram, selected[0], selected[1])
  }
  const load = async () => {
    const token = ++generation
    info.innerHTML = empty('出現場面を検索中…'); candidates.innerHTML = ''; count.textContent = ''
    prev.disabled = next.disabled = true
    try {
      const report = await fetch(query)
      if (token !== generation || !root.isConnected) return
      rows = [...report.rows, ...report.candidates.map(x => x.row)]
      info.innerHTML = report.count ? table(['日時・記録種別', '出題モード・問題・入力経路', '入力位置・前後', '所要 ms', '平均 IKI ms',
        '超過 ms', 'ミス', '押下時間', 'Flight ms', 'ロール', '操作'], report.rows.map((r, i) => [date(r.date) + ' · ' + playModeLabels[r.mode],
        esc((r.discipline ? modeLabels[r.discipline] + ' · ' : '') + r.text) + '<br><span class="numeric">' + esc(r.path) + '</span>', esc(description(r)),
        num(r.duration), num(r.interval), num(r.stall), r.missed, keyTimes(r), links(r, 'flight'), rollText(r.rolled), buttons(i)])) : empty('条件に一致する場面がありません。')
      candidates.innerHTML = report.candidates.length ? '<details><summary>比較候補</summary>' +
        table(['候補', '問題', '所要 ms', '操作'], report.candidates.map((item, i) => [esc(item.label), esc(item.row.text),
          num(item.row.duration), buttons(report.rows.length + i)])) + '</details>' : ''
      count.textContent = report.count ? (query.offset + 1) + '–' + (query.offset + report.rows.length) + ' / ' + report.count : '0 件'
      prev.disabled = query.offset === 0; next.disabled = query.offset + occurrencePageSize >= report.count
      refreshComparison()
    } catch (error) { if (token === generation && root.isConnected) info.innerHTML = empty(error instanceof Error ? error.message : String(error)) }
  }
  form.onsubmit = e => { e.preventDefault(); query = read(new FormData(form), 0); void load() }
  prev.onclick = () => { query = { ...query, offset: query.offset - occurrencePageSize }; void load() }
  next.onclick = () => { query = { ...query, offset: query.offset + occurrencePageSize }; void load() }
  el('clear').onclick = () => { selected = []; refreshComparison() }
  root.onclick = e => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-scenes-action]')
    if (!button) return
    const row = rows[Number(button.dataset.scene)]
    if (!row) return
    if (button.dataset.scenesAction === 'replay') {
      const end = Math.max(row.end + 1, ...row.bars.map(bar => bar.end === null ? row.start : row.start + bar.end))
      open(row.sessionId, { time: row.start, end, seq: row.seq })
    } else {
      const match = selected.findIndex(p => identity(p) === identity(row))
      if (match >= 0) selected.splice(match, 1)
      else selected = [...selected.slice(-1), row]
      refreshComparison()
      if (selected.length === 2) compare.scrollIntoView({ block: 'nearest' })
    }
  }
  refreshComparison(); void load()
  return () => { generation++; disposeComparison?.(); root.onclick = null }
}
