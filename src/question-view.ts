import { questionModes, type QuestionFilter } from './types'
import { MAX_TEXT_LENGTH, modeLabels } from './words'

export function describeQuestions(filter: QuestionFilter | undefined) {
  if (!filter) return '旧記録・条件なし'
  const length = filter.length ? filter.length.min + '〜' + filter.length.max + '文字' : '文字数制限なし'
  return filter.modes.map(mode => modeLabels[mode]).join('・') + ' / ' + length
}

export function questionControls(filter: QuestionFilter) {
  return `<fieldset id="question-controls">
    <legend>出題条件</legend><div class="controls">
      ${questionModes.map(mode => '<label><input type="checkbox" data-question-mode="' + mode + '"' +
        (filter.modes.includes(mode) ? ' checked' : '') + '> ' + modeLabels[mode] + '</label>').join('')}
    </div><div class="controls">
      <label><input type="checkbox" id="question-length" ${filter.length ? 'checked' : ''}> 文字数を制限</label>
      <label>最小文字数<input type="number" id="question-min" min="1" max="${MAX_TEXT_LENGTH}" value="${filter.length?.min || 10}" ${filter.length ? '' : 'disabled'}></label>
      <label>最大文字数<input type="number" id="question-max" min="1" max="${MAX_TEXT_LENGTH}" value="${filter.length?.max || 20}" ${filter.length ? '' : 'disabled'}></label>
    </div>
    <p id="question-count" class="hint" aria-live="polite"></p>
    <p id="question-warning" class="danger" role="status" hidden></p></fieldset>`
}

export function bindQuestions(root: HTMLElement, update: (filter: QuestionFilter) => void) {
  const controls = root.querySelector<HTMLFieldSetElement>('#question-controls')!
  const enabled = controls.querySelector<HTMLInputElement>('#question-length')!
  const min = controls.querySelector<HTMLInputElement>('#question-min')!
  const max = controls.querySelector<HTMLInputElement>('#question-max')!
  const read = () => {
    min.disabled = max.disabled = !enabled.checked
    update({
      modes: questionModes.filter(mode => controls.querySelector<HTMLInputElement>('[data-question-mode="' + mode + '"]')!.checked),
      length: enabled.checked ? { min: min.valueAsNumber, max: max.valueAsNumber } : null
    })
  }
  controls.oninput = read
  read()
}

export function questionWarning(filter: QuestionFilter) {
  if (!filter.modes.length) return '出題モードを1つ以上選んでください。'
  if (filter.length && (!Number.isInteger(filter.length.min) || !Number.isInteger(filter.length.max) ||
      filter.length.min < 1 || filter.length.max > MAX_TEXT_LENGTH || filter.length.min > filter.length.max)) {
    return '文字数は1〜240の整数で、最小を最大以下にしてください。'
  }
  return ''
}

export function showQuestionAvailability(root: HTMLElement, count: number, keys: number, warning: string) {
  root.querySelector<HTMLElement>('#question-count')!.textContent = '該当 ' + count + ' 問 · 最短打鍵数の合計 ' + keys
  const notice = root.querySelector<HTMLElement>('#question-warning')!
  notice.textContent = warning
  notice.hidden = !warning
}
