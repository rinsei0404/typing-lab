import type { ContextReport } from './analysis'
import { linePlot } from './line-plot'
import { practiceButton, targetLabel } from './practice-view'
import type { StabilityReport } from './stability'
import { el, empty, esc, metric, num, percent, table, unit } from './view'
import { modeLabels } from './words'
import type { QuestionMode } from './types'

export function renderStability(root: HTMLElement, report: StabilityReport) {
  const s = report.summary
  const quantiles = [['P10', s.p10], ['P25', s.p25], ['P50', s.median], ['P75', s.p75],
    ['P90', s.p90], ['P95', s.p95], ['P99', s.p99]] as const
  const max = Math.max(1, ...report.bins)
  root.innerHTML = `<div class="metrics">${metric('標本数', String(s.count))}${metric('平均', unit(s.avg, ' ms'))}
    ${metric('中央値', unit(s.median, ' ms'))}${metric('標準偏差', unit(s.sd, ' ms'))}
    <span title="標準偏差 ÷ 平均">${metric('変動係数', num(s.cv))}</span><span title="P75 − P25">${metric('IQR', unit(s.iqr, ' ms'))}</span>
    <span title="P90 ÷ P50">${metric('相対停滞 P90/P50', num(s.tailRatio))}</span></div>
    ${s.count < 20 ? '<p class="hint">標本が少ないため、集計値は参考値です。</p>' : ''}
    <details open><summary>分布と時系列</summary>
      <p class="hint">P25・P75 は4件、P10・P90 は10件、P95 は20件、P99 は100件から表示します。</p>
      ${table(['分位点', '時間 ms'], quantiles.map(([label, value]) => [label, num(value)]))}
      ${s.count ? '<div class="grid2"><div><h3>打鍵間隔ヒストグラム</h3>' + table(['区間 ms', '標本数', '分布'],
        report.bins.map((n, i) => [i === 12 ? report.cap + ' 以上' : i * report.cap / 12 + '〜' + (i + 1) * report.cap / 12,
          n, '<meter min="0" max="' + max + '" value="' + n + '" aria-label="区間の相対頻度"></meter>'])) + '</div>' +
        '<div><h3>打鍵間隔の時系列</h3><p class="hint">入力順。' + report.stride + ' 間隔ごとの最大値を表示し、長い値は ' + report.cap +
        ' ms で上限表示します。</p><canvas id="interval-trend" class="detail-plot" role="img" aria-label="打鍵間隔の時系列"></canvas>' +
        '<h3>分位点の比較</h3><div class="quantiles">' + quantiles.filter(([, ms]) => ms !== null).map(([name, ms]) =>
          '<label>' + name + ' <meter value="' + ms + '" max="' + Math.max(1, s.max!) + '"></meter> ' + num(ms) + ' ms</label>').join('') +
        '</div></div></div>' : empty('打鍵間隔の記録がありません。')}
    </details>
    <details><summary>停滞の種類と遅い区間</summary>
      <p class="hint">固定は ${report.fixed} ms、相対は本人の中央値の2.5倍（${num(report.relative)} ms）。超過時間は閾値との差の合計です。</p>
      <p>初回入力までの中央値 ${unit(report.starts.median, ' ms')}（${report.starts.count}件）。
        フォーカス喪失等 ${report.focus}件。異常として除外した間隔 ${report.abnormal}件。</p>
      ${table(['間隔の種類', '標本数', '固定停滞率', '固定超過 ms', '相対停滞率', '相対超過 ms'], report.stalls.map(x =>
        [x.label, x.n, percent(x.fixed.rate), num(x.fixed.excess), percent(x.relative.rate), num(x.relative.excess)]))}
      ${table(['問題', '位置', 'キー', '区間 ms', '種類', '練習'], report.slow.map(x =>
        [esc(x.word), x.pos + ' → ' + (x.pos + 1), esc(targetLabel(x.pair)), num(x.ms),
          x.missed ? 'ミス・修正あり' : 'ミスなし', practiceButton(x.pair)]))}
    </details>
    <details><summary>ワードごとの速度とばらつき</summary>
      <div class="controls"><label>ワード検索<input id="stability-query" type="search"></label>
        <label>並べ替え<select id="stability-sort"><option value="sd">ばらつき</option><option value="avg">平均間隔</option>
        <option value="speed">速度（遅い順）</option><option value="count">標本数</option></select></label></div>
      <div id="stability-words"></div>
    </details>`
  const query = el<HTMLInputElement>('stability-query')
  const sort = el<HTMLSelectElement>('stability-sort')
  const rows = el('stability-words')
  const update = () => {
    const field = sort.value as 'sd' | 'avg' | 'speed' | 'count'
    rows.innerHTML = table(['ワード', '標本数', '平均 ms', '中央値 ms', '標準偏差 ms', '平均 NRKPM'],
      report.words.filter(w => w.text.includes(query.value)).sort((a, b) =>
        field === 'speed' ? (a.speed ?? Infinity) - (b.speed ?? Infinity) : (b[field] ?? -1) - (a[field] ?? -1))
        .map(w => [esc(w.text), w.count, num(w.avg), num(w.median), num(w.sd), num(w.speed)]))
  }
  query.oninput = sort.onchange = update
  update()
  const canvas = el<HTMLCanvasElement>('interval-trend')
  if (!canvas) return () => {}
  const observer = new ResizeObserver(() => { if (canvas.clientWidth > 0) linePlot(canvas, [report.trend]) })
  observer.observe(canvas)
  return () => observer.disconnect()
}

export function renderContext(target: string, report: ContextReport) {
  return '<h3>' + esc(targetLabel(target)) + ' の文脈</h3><p class="hint">対象区間だけを比較します。単一キーの時間は直前の正打鍵からです。全体中央値 ' +
    unit(report.base.median, ' ms') + '（' + report.base.count + '件）。</p>' +
    report.families.map((family, i) => '<details ' + (i < 2 ? 'open' : '') + '><summary>' + esc(family.label) + '</summary>' +
      table(['条件', '標本数', '中央値 ms', '平均 ms', 'ミス率', '傾向'],
        family.rows.map(r => [esc(family.label === '出題モード' ? modeLabels[r.name as QuestionMode] ?? r.name : targetLabel(r.name)),
          r.count, num(r.median), num(r.avg), percent(r.missRate), r.count < 5 ? '標本不足' : r.slower ? 'この文脈で遅い' : '—'])) +
      '</details>').join('') + practiceButton(target)
}
