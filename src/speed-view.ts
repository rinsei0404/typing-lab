import { after } from './motion'
import type { Playback } from './playback'
import { canvasContext, type TimeMark } from './timeline'
import { num } from './view'

export function speedMarks(model: Playback) {
  const marks: TimeMark[] = model.entries.flatMap((e): TimeMark[] => 'word' in e ? [{ time: e.time, kind: 'word' }] :
    'event' in e && e.event.judgment === 'miss' ? [{ time: e.time, kind: 'miss' }] : [])
  for (const row of model.speed) if (row.stall) marks.push({ time: row.time - model.origin,
    start: row.time - model.origin - row.iki, kind: 'stall' })
  return marks.sort((a, b) => a.time - b.time)
}

export function speedChart(canvas: HTMLCanvasElement, model: Playback, marks: TimeMark[]) {
  const samples = model.speed.map(row => ({ ...row, time: model.entries[model.eventCursors[row.seq] - 1]?.time ?? row.time - model.origin }))
    .sort((a, b) => a.time - b.time)
  const times = samples.map(row => row.time), markerTimes = marks.map(mark => mark.time)
  const sorted = samples.map(row => row.iki).sort((a, b) => a - b)
  const fast = sorted[Math.floor((sorted.length - 1) * .1)] ?? 0
  const cap = Math.max(100, (sorted[Math.floor((sorted.length - 1) * .95)] ?? 100) * 1.25)
  const rates = samples.flatMap(row => row.rate === null ? [] : [row.rate]).sort((a, b) => a - b)
  const rateCap = Math.max(100, (rates[Math.floor((rates.length - 1) * .95)] ?? 100) * 1.25)
  return (from: number, to: number, now: number | undefined, mode: 'interval' | 'rate') => {
    const c = canvasContext(canvas)
    if (!c) return
    const { ctx, w, h, color } = c
    const limit = mode === 'interval' ? cap : rateCap, left = 49
    const x = (time: number) => left + (time - from) / Math.max(1, to - from) * (w - left - 9)
    const y = (value: number) => 9 + (1 - Math.min(value, limit) / limit) * (h - 33)
    ctx.font = '10px monospace'; ctx.fillStyle = color('muted')
    for (let i = 0; i <= 3; i++) {
      const value = limit * i / 3
      ctx.strokeStyle = color('line')
      ctx.fillText(Math.round(value) + (mode === 'interval' ? 'ms' : ''), 1, y(value) + 4)
      ctx.beginPath(); ctx.moveTo(left, y(value)); ctx.lineTo(w - 9, y(value)); ctx.stroke()
      ctx.fillText(num((from + (to - from) * i / 3) / 1000) + 's', Math.min(w - 48, x(from + (to - from) * i / 3) - 10), h - 4)
    }
    const start = after(times, from - .001), end = after(times, to)
    const bins = new Set<string>()
    for (let i = after(markerTimes, from - .001), last = after(markerTimes, to); i < last; i++) {
      const mark = marks[i], px = Math.round(x(mark.time)), key = mark.kind + px
      if (bins.has(key)) continue
      bins.add(key)
      ctx.strokeStyle = color(mark.kind === 'word' ? 'ghost' : 'danger')
      ctx.globalAlpha = mark.kind === 'stall' ? .36 : .6
      ctx.beginPath(); ctx.moveTo(px, 6); ctx.lineTo(px, h - 21); ctx.stroke()
      ctx.globalAlpha = 1
    }
    const stride = Math.max(1, Math.ceil((end - start) / Math.max(1, w * 2)))
    if (mode === 'interval') {
      ctx.fillStyle = color('ghost')
      for (let i = start; i < end; i += stride) {
        const row = samples[i]
        const good = sorted.length >= 10 && row.iki <= fast
        ctx.fillStyle = color(row.stall ? 'danger' : good ? 'active' : 'ghost')
        ctx.fillRect(x(row.time) - 1, y(row.iki) - 1, good ? 4 : 3, 3)
      }
    }
    ctx.strokeStyle = color('active'); ctx.lineWidth = 1.5; ctx.beginPath()
    let lastOrder = -1
    for (let i = start; i < end; i += stride) {
      const row = samples[i], value = mode === 'interval' ? row.median : row.rate
      if (value === null) continue
      if (row.order !== lastOrder) ctx.moveTo(x(row.time), y(value)); else ctx.lineTo(x(row.time), y(value))
      lastOrder = row.order
    }
    ctx.stroke(); ctx.lineWidth = 1
    if (now !== undefined && now >= from && now <= to) {
      ctx.strokeStyle = color('ink'); ctx.beginPath(); ctx.moveTo(x(now), 4); ctx.lineTo(x(now), h - 20); ctx.stroke()
    }
  }
}

export const speedHint = '青は打鍵間隔または問題の切替、緑は移動中央値・高速区間、赤はミス・停滞。折れ線は同一問題の直近最大5間隔です。極端な値は表示上限に丸めます。'

export function renderResultSpeed(root: HTMLElement, model: Playback) {
  root.innerHTML = `<label>指標 <select><option value="interval">打鍵間隔と移動中央値</option><option value="rate">局所速度（実打鍵/分）</option></select></label>
    <p class="hint">${speedHint}</p><canvas class="motion-chart" role="img" aria-label="打鍵間隔・局所速度の推移"></canvas>`
  const canvas = root.querySelector('canvas')!, select = root.querySelector('select')!
  const plot = speedChart(canvas, model, speedMarks(model))
  const draw = () => plot(0, model.duration, undefined, select.value as 'interval' | 'rate')
  const observer = new ResizeObserver(draw)
  observer.observe(canvas)
  select.onchange = draw
  return () => observer.disconnect()
}
