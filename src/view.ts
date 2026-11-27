import type { Analysis } from './analysis'
import { stats } from './metrics'
import type { Session } from './types'

export const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
)
export const num = (x: number | null | undefined) => x == null ? '—' : x.toFixed(2)
export const percent = (x: number | null | undefined) => x == null ? '—' : num(x * 100) + '%'
export const unit = (x: number | null | undefined, suffix: string) => x == null ? '—' : num(x) + suffix
export const labelKey = (x: string) => x === ' ' ? '␣' : x
export const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
export const metric = (label: string, value: string, highlight = false) =>
  '<div class="metric' + (highlight ? ' highlight' : '') + '"><span class="label">' + esc(label) + '</span><b>' + esc(value) + '</b></div>'
export const head = (title: string, description = '') =>
  '<div class="pagehead"><h1>' + esc(title) + '</h1>' + (description ? '<p class="hint">' + esc(description) + '</p>' : '') + '</div>'
export const empty = (message = '対象のデータがありません。') => '<p class="empty">' + esc(message) + '</p>'
export function table(headers: string[], rows: (string | number)[][]) {
  return rows.length ? '<div class="tablewrap"><table><thead><tr>' + headers.map(x => '<th scope="col">' + esc(x) + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(row => '<tr>' + row.map(x => '<td>' + x + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>' : empty()
}
export function download(name: string, data: string | Blob, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function options(rows: [string, string][], selected: string) {
  return rows.map(([id, label]) => '<option value="' + esc(id) + '"' + (id === selected ? ' selected' : '') + '>' + esc(label) + '</option>').join('')
}
export const series = {
  score: ['Score', 1], anwpm: ['ANWPM', 1], wpm: ['WPM', 1], nwpm: ['NWPM', 1],
  accuracy: ['Accuracy (%)', 100], nAccuracy: ['NAccuracy (%)', 100],
  rkpm: ['RKPM', 1], nrkpm: ['NRKPM', 1],
  initial: ['初打鍵 (ms)', 1], firstCorrect: ['初正打鍵 (ms)', 1],
  m: ['ミス数', 1], theoretical: ['理論スコア', 1]
} as const
export type Series = keyof typeof series
const date = (x: number) => new Date(x).toLocaleDateString('ja-JP')
export function chart(canvas: HTMLCanvasElement, sessions: Session[], key: Series) {
  const width = canvas.clientWidth
  const height = Math.max(canvas.clientHeight, 170)
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = width * dpr
  canvas.height = height * dpr
  const ctx = canvas.getContext('2d')!
  ctx.scale(dpr, dpr)
  const style = getComputedStyle(canvas)
  const color = (key: string) => style.getPropertyValue(key).trim()
  const xy = sessions.flatMap(s => s[key] === null ? [] : [[s.date, s[key]! * series[key][1]]])
  if (!xy.length) return
  const ys = stats(xy.map(([, y]) => y))
  const spread = (ys.max! - ys.min!) || Math.max(1, ys.max! * .1)
  const lo = Math.max(0, ys.min! - spread * .1)
  const hi = ys.max! + spread * .1
  const start = xy[0][0]
  const end = xy.at(-1)![0]
  const left = 63
  const right = width - 25
  const top = 15
  const bottom = height - 25
  const xFor = (x: number) => start === end ? (left + right) / 2 : left + (right - left) * (x - start) / (end - start)
  const yFor = (y: number) => bottom - (bottom - top) * (y - lo) / (hi - lo)
  ctx.font = '11px monospace'
  ctx.fillStyle = color('--muted')
  ctx.textAlign = 'right'
  ctx.strokeStyle = color('--line')
  for (let i = 0; i <= 4; i++) {
    const val = lo + (hi - lo) * i / 4
    const y = yFor(val)
    ctx.fillText(val.toFixed(2), left - 7, y + 3)
    ctx.beginPath()
    ctx.moveTo(left, y)
    ctx.lineTo(right, y)
    ctx.stroke()
  }
  ctx.textAlign = 'left'
  ctx.fillText(date(start), left, height - 5)
  if (end !== start) {
    ctx.textAlign = 'right'
    ctx.fillText(date(end), right, height - 5)
  }
  ctx.strokeStyle = color('--active')
  ctx.fillStyle = color('--active')
  ctx.lineWidth = 2
  ctx.beginPath()
  xy.forEach(([x, y], i) => i ? ctx.lineTo(xFor(x), yFor(y)) : ctx.moveTo(xFor(x), yFor(y)))
  ctx.stroke()
  if (xy.length < 100) {
    ctx.beginPath()
    for (const [x, y] of xy) {
      ctx.moveTo(xFor(x) + 3, yFor(y))
      ctx.arc(xFor(x), yFor(y), 3, 0, Math.PI * 2)
    }
    ctx.fill()
  }
}
export function heatScale(values: (number | null | undefined)[]) {
  let min = Infinity
  let max = -Infinity
  for (const val of values) {
    if (val == null) continue
    min = Math.min(min, val)
    max = Math.max(max, val)
  }
  return (v: number | null | undefined) => v == null ? '' :
    ' class="heat" style="--power:' + (min === max ? 48 : (18 + 62 * (v - min) / (max - min))) + '%"'
}
export type KeyMetric = 'count' | 'missRate' | 'hold' | 'incoming' | 'outgoing' | 'roll'
const layout = ["`1234567890-=", 'qwertyuiop[]\\', "asdfghjkl;'", 'zxcvbnm,./', ' ']
export function keyboard(rows: Analysis['keys'], field: KeyMetric) {
  const indexed = new Map(rows.map(x => [x.key, x]))
  const extra = rows.map(x => x.key).filter(k => !layout.join('').includes(k))
  const heat = heatScale(rows.map(x => x[field]))
  const fmt = field === 'missRate' || field === 'roll' ? percent : field === 'count' ? (x: number | null) => x ?? '—' : num
  return '<div class="heat-wrap"><div class="key-grid">' + [...layout, extra.join('')].map((line, i) =>
    '<div class="key-line" style="padding-left:' + Math.min(i, 3) * 12 + 'px">' + Array.from(line).map(key => {
      const v = indexed.get(key)?.[field] ?? null
      return '<div class="keycell"><div' + heat(v) + '><div>' + esc(labelKey(key)) + '</div><small>' + fmt(v) + '</small></div></div>'
    }).join('') + '</div>').join('') + '</div></div>'
}
export type PairMetric = 'avg' | 'median' | 'p90' | 'count' | 'missRate'
export function matrix(rows: Analysis['pairs'], field: PairMetric) {
  if (!rows.length) return empty()
  const labels = [...new Set(rows.flatMap(r => Array.from(r.gram)))].sort()
  const indexed = new Map(rows.map(x => [x.gram, x]))
  const heat = heatScale(rows.map(x => x[field]))
  const fmt = field === 'missRate' ? percent : field === 'count' ? (x: number) => String(x) : num
  return '<div class="tablewrap"><table class="matrix"><thead><tr><th>↓→</th>' +
    labels.map(k => '<th scope="col">' + esc(labelKey(k)) + '</th>').join('') + '</tr></thead><tbody>' +
    labels.map(from => '<tr><th scope="row">' + esc(labelKey(from)) + '</th>' + labels.map(to => {
      const v = indexed.get(from + to)?.[field]
      return v == null ? '<td title="未計測">—</td>' :
        '<td' + heat(v) + ' title="' + esc(labelKey(from) + ' → ' + labelKey(to) + '  ' + fmt(v)) + '">' + fmt(v) + '</td>'
    }).join('') + '</tr>').join('') + '</tbody></table></div>'
}
