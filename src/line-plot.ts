export function linePlot(canvas: HTMLCanvasElement, lines: number[][], zero = false) {
  const width = Math.max(1, canvas.clientWidth), height = Math.max(1, canvas.clientHeight)
  const pixels = Math.min(devicePixelRatio || 1, 2)
  canvas.width = width * pixels
  canvas.height = height * pixels
  const ctx = canvas.getContext('2d')!
  ctx.scale(pixels, pixels)
  let low = zero ? 0 : Infinity, high = zero ? 0 : -Infinity
  for (const line of lines) for (const value of line) {
    low = Math.min(low, value)
    high = Math.max(high, value)
  }
  if (!Number.isFinite(low)) return
  if (low === high) high = low + 1
  const style = getComputedStyle(canvas)
  const x = (at: number, length: number) => 55 + at / Math.max(1, length - 1) * Math.max(1, width - 67)
  const y = (value: number) => 10 + (high - value) / (high - low) * Math.max(1, height - 26)
  ctx.font = '11px monospace'
  ctx.fillStyle = style.getPropertyValue('--muted')
  ctx.strokeStyle = style.getPropertyValue('--line')
  for (let i = 0; i <= 4; i++) {
    const value = low + (high - low) * i / 4
    ctx.fillText(Math.round(value) + ' ms', 1, y(value) + 4)
    ctx.beginPath()
    ctx.moveTo(55, y(value))
    ctx.lineTo(width - 12, y(value))
    ctx.stroke()
  }
  if (zero) {
    ctx.beginPath()
    ctx.setLineDash([4, 4])
    ctx.moveTo(55, y(0))
    ctx.lineTo(width - 12, y(0))
    ctx.stroke()
    ctx.setLineDash([])
  }
  for (const [i, line] of lines.entries()) {
    ctx.strokeStyle = ctx.fillStyle = style.getPropertyValue(i ? '--ghost' : '--active')
    ctx.lineWidth = 2
    ctx.beginPath()
    line.forEach((value, index) => index ? ctx.lineTo(x(index, line.length), y(value)) : ctx.moveTo(x(index, line.length), y(value)))
    ctx.stroke()
    if (line.length === 1) {
      ctx.beginPath()
      ctx.arc(x(0, 1), y(line[0]), 3, 0, Math.PI * 2)
      ctx.fill()
    }
  }
}
