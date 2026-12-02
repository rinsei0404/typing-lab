import { after } from './motion'
import type { MotionBar } from './occurrences'

export type TimeMark = { time: number; kind: 'word' | 'miss' | 'stall' | 'focus'; start?: number }
type Frame = { from: number; to: number; now?: number; selection?: [number, number] }
const padding = 46

export function canvasContext(canvas: HTMLCanvasElement) {
  const w = canvas.clientWidth, h = canvas.clientHeight
  if (!w || !h) return null
  const d = Math.min(devicePixelRatio || 1, 2)
  if (canvas.width !== Math.round(d * w)) canvas.width = Math.round(d * w)
  if (canvas.height !== Math.round(d * h)) canvas.height = Math.round(d * h)
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(d, 0, 0, d, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const theme = getComputedStyle(canvas)
  const color = (name: string) => theme.getPropertyValue('--' + name).trim()
  return { ctx, w, h, color }
}

const niceTime = (value: number) => Math.abs(value) < 1000 ? Math.round(value) + ' ms' : (value / 1000).toFixed(2) + ' s'

export function tapeTimeline(canvas: HTMLCanvasElement, bars: MotionBar[], marks: TimeMark[] = []) {
  const rows = [...bars].sort((a, b) => a.start - b.start || a.seq - b.seq)
  const markers = [...marks].sort((a, b) => a.time - b.time)
  const starts = rows.map(r => r.start)
  const startsOfMarks = markers.map(m => m.time)
  const ends = rows.reduce<number[]>((ends, r) => {
    ends.push(Math.max(ends.at(-1) ?? -Infinity, r.end ?? r.start)); return ends
  }, [])
  const lanes: number[] = [], laneUntil: number[] = []
  for (const r of rows) {
    const free = laneUntil.findIndex(t => t <= r.start)
    const lane = free === -1 ? laneUntil.length : free
    lanes.push(lane)
    laneUntil[lane] = r.end ?? r.start + 1
  }
  let frame: Frame = { from: 0, to: 1 }
  const x = (t: number, w: number) => padding + (t - frame.from) / Math.max(1, frame.to - frame.from) * Math.max(1, w - padding - 8)
  const timeAt = (offset: number) => frame.from + Math.max(0, Math.min(1, (offset - padding) / Math.max(1, canvas.clientWidth - padding - 8))) * (frame.to - frame.from)
  const heightOf = (height: number) => Math.min(21, Math.max(8, (height - 31) / Math.min(16, Math.max(1, laneUntil.length))))
  function draw(next: Frame) {
    frame = next
    const c = canvasContext(canvas)
    if (!c) return
    const { ctx, w, h, color } = c
    ctx.font = '11px monospace'
    const px = (t: number) => x(t, w)
    ctx.fillStyle = color('muted')
    ctx.strokeStyle = color('line')
    for (let i = 0; i <= 5; i++) {
      const t = next.from + (next.to - next.from) * i / 5
      const left = px(t)
      ctx.fillText(niceTime(t), Math.min(w - 48, left - 14), h - 4)
      ctx.beginPath(); ctx.moveTo(left, 4); ctx.lineTo(left, h - 18); ctx.stroke()
    }
    ctx.save()
    ctx.beginPath(); ctx.rect(padding, 0, Math.max(1, w - padding - 8), h - 18); ctx.clip()
    if (next.selection) {
      const [a, b] = next.selection
      ctx.globalAlpha = .18
      ctx.fillStyle = color('active')
      ctx.fillRect(px(a), 0, Math.max(1, px(b) - px(a)), h - 18)
      ctx.globalAlpha = 1
    }
    // Long-range markers are ordered by their end, so find earlier starts separately.
    const right = after(startsOfMarks, next.to)
    const left = after(startsOfMarks, next.from - .001)
    const stop = markers[right]
    if (stop?.start !== undefined && stop.start < next.to) {
      ctx.globalAlpha = .17; ctx.fillStyle = color(stop.kind === 'stall' ? 'danger' : 'ghost')
      ctx.fillRect(px(Math.max(stop.start, next.from)), 0, w, h - 18); ctx.globalAlpha = 1
    }
    const drawn = new Set<string>()
    for (let i = left; i < right; i++) {
      const mark = markers[i], col = Math.round(px(mark.time))
      const id = mark.kind + col
      if (drawn.has(id)) continue
      drawn.add(id)
      ctx.strokeStyle = color(mark.kind === 'miss' || mark.kind === 'focus' || mark.kind === 'stall' ? 'danger' : 'ghost')
      if (mark.start !== undefined) {
        ctx.globalAlpha = .17; ctx.fillStyle = ctx.strokeStyle
        ctx.fillRect(px(Math.max(next.from, mark.start)), 0, Math.max(1, col - px(Math.max(next.from, mark.start))), h - 18)
        ctx.globalAlpha = 1
      }
      ctx.beginPath(); ctx.moveTo(col, 0); ctx.lineTo(col, h - 18); ctx.stroke()
    }
    const first = after(ends, next.from - .001), last = after(starts, next.to)
    const laneH = heightOf(h)
    drawn.clear()
    for (let i = first; i < last; i++) {
      const row = rows[i]
      if ((row.end ?? row.start) < next.from) continue
      const lane = Math.min(15, lanes[i])
      const top = 8 + lane * laneH
      const left = px(Math.max(row.start, next.from)), right = px(Math.min(row.end ?? row.start, next.to))
      const pixels = Math.max(3, Math.round(right - left))
      const identity = lane + ':' + Math.round(left) + ':' + pixels + ':' + Number(row.miss)
      if (drawn.has(identity)) continue
      drawn.add(identity)
      ctx.fillStyle = color(row.miss ? 'danger' : 'active')
      ctx.globalAlpha = row.end === null ? .95 : .78
      ctx.fillRect(left, top, pixels, laneH - 3)
      ctx.globalAlpha = 1
      if (pixels > 20 && laneH >= 13) {
        ctx.fillStyle = color('paper')
        ctx.fillText(row.key === ' ' ? '␣' : row.key.slice(0, 6), left + 3, top + 12)
      }
    }
    if (next.now !== undefined) {
      ctx.strokeStyle = color('ink'); ctx.beginPath(); ctx.moveTo(px(next.now), 0); ctx.lineTo(px(next.now), h - 18); ctx.stroke()
    }
    ctx.restore()
  }
  function hit(offset: number, y: number) {
    const time = timeAt(offset)
    const lane = Math.floor((y - 8) / heightOf(canvas.clientHeight))
    const tolerance = Math.max(1, (frame.to - frame.from) * 5 / Math.max(1, canvas.clientWidth - padding))
    const first = after(ends, time - tolerance), last = after(starts, time + tolerance)
    for (let i = last - 1; i >= first; i--) if (lane === Math.min(15, lanes[i]) && time <= (rows[i].end ?? rows[i].start) + tolerance)
      return rows[i]
    return undefined
  }
  return { draw, hit, timeAt }
}
