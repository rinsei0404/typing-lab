import { wordPace, type paceReport } from './pace'
import type { Recorder } from './play'
import { linePlot } from './line-plot'
import { el, empty, metric, num, percent, table } from './view'

const gapLabel = (ms: number) => ms === 0 ? '0 ms' : (ms > 0 ? '先行 ' : '遅延 ') + num(Math.abs(ms)) + ' ms'

export function attachTypingTrack(recorder: Recorder, viewport: HTMLElement, roman: HTMLElement, current: HTMLElement,
  progress: HTMLElement, marker: HTMLElement | null, pace: HTMLElement | null) {
  const target = recorder.rules.paceTarget
  let frame = 0
  let order = -1
  let needsScroll = true
  const draw = (now: number) => {
    frame = 0
    const row = recorder.word
    const input = recorder.input
    if (recorder.phase !== 'play' || !row || !input) return
    const width = viewport.clientWidth
    const totalWidth = roman.offsetWidth
    const caret = current.offsetLeft
    if (needsScroll) {
      viewport.scrollLeft = order !== row.order ? 0 :
        Math.max(0, Math.min(totalWidth - width, caret + current.offsetWidth / 2 - width / 2))
      order = row.order
      needsScroll = false
    }
    const normalized = input.normalized
    progress.textContent = '問題内の正規化進捗 ' + normalized + ' / ' + (row.n - 1)
    if (target === null || !marker || !pace) return
    const { ghost: ghostSteps, steps, finished, gap } = wordPace(target, row, now, normalized)
    // Project normalized intervals onto the visible spelling, anchored at the player's cursor.
    const x = ghostSteps <= 0 ? 0 : ghostSteps >= steps ? totalWidth :
      ghostSteps <= normalized ? caret * ghostSteps / normalized :
      caret + (totalWidth - caret) * (ghostSteps - normalized) / (steps - normalized)
    const viewX = x - viewport.scrollLeft
    marker.hidden = steps === 0 || viewX < 0 || viewX > width
    marker.style.left = Math.min(width - 2, Math.max(0, viewX)) + 'px'
    const state = [finished && steps > 0 ? 'ゴーストは完了' : '',
      viewX < 0 ? '左の表示外' : viewX > width ? '右の表示外' : ''].filter(Boolean).join('・')
    pace.textContent = 'この問題の差（ミスなし基準） ' + gapLabel(gap) + (state ? ' · ' + state : '') +
      ' ／ 正確率込みの差は結果に表示'
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(draw) }
  const update = () => { needsScroll = true; schedule() }
  const observer = new ResizeObserver(update)
  observer.observe(viewport)
  const timer = target === null ? undefined : setInterval(schedule, 50)
  return { update, dispose() { observer.disconnect(); clearInterval(timer); cancelAnimationFrame(frame) } }
}

export function renderPaceResult(root: HTMLElement, report: ReturnType<typeof paceReport>) {
  if (!report) return () => {}
  const { last } = report
  const extreme = (row: typeof report.best) => row ? '第 ' + (row.order + 1) + ' 問 · ' + gapLabel(row.perWord) : '—'
  root.innerHTML = `<details class="panel" open><summary>目標ペース</summary>
    <div class="metrics">${metric('目標 Score', num(report.target))}${metric('実績 Score', num(report.score))}
    ${metric('達成状況', report.achieved === null ? '判定なし' : report.achieved ? '達成' : '未達')}
    ${metric('累積 ミスなし基準', last ? gapLabel(last.physical) : '—')}
    ${metric('累積 正確率込み', last ? gapLabel(last.adjusted) : '—')}
    ${metric('基準を上回った問題', report.rows.length ? report.ahead + ' / ' + report.rows.length + ' · ' + percent(report.ahead / report.rows.length) : '—')}
    ${metric('最大の先行', extreme(report.best))}${metric('最大の遅延', extreme(report.worst))}</div>
    ${report.rows.length ? '<p class="hint">問題ごとのペース差。緑は正確率込み、青はミスなし基準です。</p><canvas class="detail-plot" id="pace-chart" role="img" aria-label="ワード別のペース差"></canvas>' : empty('完了問題がありません。')}
    ${table(['問題', 'ミスなし基準', '正確率込み', '累積 ミスなし基準', '累積 正確率込み'],
      report.rows.map(row => [row.order + 1, gapLabel(row.perWord), gapLabel(row.perWordAdjusted), gapLabel(row.physical), gapLabel(row.adjusted)]))}
    </details>`
  const canvas = el<HTMLCanvasElement>('pace-chart')
  if (!canvas) return () => {}
  const draw = () => linePlot(canvas, [report.rows.map(row => row.perWordAdjusted), report.rows.map(row => row.perWord)], true)
  const observer = new ResizeObserver(draw)
  observer.observe(canvas)
  return () => observer.disconnect()
}
