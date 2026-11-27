import { practiceDefaults, searchPractice, validPlan, validTarget, type PracticeIndex } from './practice'
import { minimumPracticeSamples, recentPracticePlays, type PracticeReport, type WeaknessReport } from './practice-report'
import { bindQuestions, questionControls } from './question-view'
import type { PracticePlan, QuestionFilter } from './types'
import { el, empty, esc, head, metric, num, options, percent, table, unit } from './view'

export const practiceLabels = { focus: '集中練習', combined: '複合練習', applied: '実践練習' }
export const targetLabel = (target: string) => target.replaceAll(' ', '␣')
export const practiceButton = (target: string) =>
  '<button type="button" data-practice="' + esc(target) + '">この並びで練習</button>'

export function setupPractice(root: HTMLElement, draft: PracticePlan, initial: QuestionFilter, load: (filter: QuestionFilter) => Promise<PracticeIndex>,
  saveDraft: (plan: PracticePlan) => void, start: (plan: PracticePlan, filter: QuestionFilter) => void, weaknesses: Promise<WeaknessReport>) {
  root.innerHTML = head('苦手特化練習', '苦手なキーや並びを選び、前後の異なる問題で練習します。') + `
    <form id="practice-form" class="panel">
      <div class="controls"><label>練習対象（1行に1〜4打鍵、最大8件）
        <textarea id="practice-targets" rows="4" spellcheck="false" placeholder="shi">${esc(draft.targets.join('\n'))}</textarea></label>
        <label>練習方式<select id="practice-style">${options(Object.entries(practiceLabels), draft.style)}</select></label>
        <label>出題数<input id="practice-count" type="number" min="1" max="60" value="${draft.count}" required></label>
        <label>対象を出題する問題の割合（％）<input id="practice-density" type="number" min="10" max="100"
          value="${draft.density}" required></label></div>
      <p class="hint" id="practice-style-help"></p>
      <p class="hint">半角英数字・記号を指定できます。空白キーは ␣ でも指定できます。</p>
      ${questionControls(initial)}
      <p id="practice-shortage" class="danger" role="status" hidden></p>
      <button class="primary" id="practice-start" disabled>練習を開始</button>
    </form>
    <section class="panel"><h2>問題集の網羅率</h2><p id="practice-coverage" class="hint">問題集を集計中…</p><div id="practice-availability"></div></section>
    <div id="practice-suggestions"></div>`
  const form = el<HTMLFormElement>('practice-form')
  const area = el<HTMLTextAreaElement>('practice-targets')
  const style = el<HTMLSelectElement>('practice-style')
  const count = el<HTMLInputElement>('practice-count')
  const density = el<HTMLInputElement>('practice-density')
  const button = el<HTMLButtonElement>('practice-start')
  const coverage = el('practice-coverage')
  const availability = el('practice-availability')
  const suggestions = el('practice-suggestions')
  const help = el('practice-style-help')
  const shortage = el('practice-shortage')
  let filter = initial
  let loading: Promise<PracticeIndex>
  let loaded: PracticeIndex | null = null
  const read = (): PracticePlan => ({
    targets: [...new Set(area.value.split('\n').filter(Boolean).map(t => t.normalize('NFKC').toLowerCase().replaceAll('␣', ' ')))],
    style: style.value as PracticePlan['style'], count: count.valueAsNumber, density: density.valueAsNumber
  })
  const refresh = () => {
    const plan = read()
    saveDraft({ ...plan, count: Number.isFinite(plan.count) ? plan.count : practiceDefaults.count,
      density: Number.isFinite(plan.density) ? plan.density : practiceDefaults.density })
    help.textContent = {
      focus: '対象の出現が多い問題から、前後の並びの異なる問題を選びます。',
      combined: '対象を2件以上入力してください。対象枠では、同じ入力経路に2件以上入る問題を使います。',
      applied: '日常の長めの問題を使います。対象の割合を下げると、対象外の問題が混ざります。'
    }[plan.style]
    let warning = ''
    if (loaded && validPlan(plan)) {
      const matches = plan.targets.map(target => loaded!.postings.get(target) ?? [])
      const combined = new Map<number, number>()
      for (const group of matches) for (const i of group) combined.set(i, (combined.get(i) ?? 0) + 1)
      const candidates = [...combined].filter(([i, targets]) => (plan.style !== 'combined' || targets >= 2) &&
        (plan.style !== 'applied' || loaded!.deck[i].word.reading.length >= 8)).length
      const needed = Math.ceil(plan.count * plan.density / 100)
      if (matches.some(group => !group.length)) warning = '出題条件内に、該当問題が0件の練習対象があります。'
      else if (loaded.deck.length < plan.count) warning = '出題条件に該当する問題が出題数に足りません。'
      else if (candidates < needed) warning = '対象を含む問題が不足しています。候補は最大 ' + candidates + ' 問、必要なのは ' + needed + ' 問です。'
    }
    shortage.textContent = warning
    shortage.hidden = !warning
    button.disabled = !loaded || !validPlan(plan) || Boolean(warning)
    if (loaded) availability.innerHTML = table(['対象', '対応する問題数', '問題網羅率', '優先表記の出現回数'],
      plan.targets.filter(validTarget).map(t => {
        const { eligible, preferred } = searchPractice(loaded!, t)
        return [esc(targetLabel(t)), eligible, percent(loaded!.deck.length ? eligible / loaded!.deck.length : null), preferred]
      }))
  }
  form.oninput = refresh
  form.onsubmit = event => { event.preventDefault(); if (!button.disabled) start(read(), filter) }
  style.onchange = () => {
    density.value = style.value === 'applied' ? '50' : style.value === 'combined' ? '70' : '80'
    refresh()
  }
  bindQuestions(form, next => {
    filter = next
    loaded = null
    availability.innerHTML = ''
    coverage.textContent = '問題集を集計中…'
    refresh()
    const index = loading = load(filter)
    void index.then(data => {
      if (!form.isConnected || index !== loading) return
      loaded = data
      coverage.textContent = data.deck.length + ' 問 · 入力可能な並びの種類 ' +
        data.coverage.map((n, i) => (i + 1) + '打鍵 ' + n).join(' / ')
      refresh()
    }, () => { if (form.isConnected && index === loading) coverage.textContent = '問題集を集計できませんでした。' })
  })
  suggestions.innerHTML = '<section class="panel"><h2>練習候補</h2>' + empty('通常プレーの打鍵ログを集計中…') + '</section>'
  void weaknesses.then(report => {
    if (!form.isConnected) return
    suggestions.innerHTML = weaknessTables(report, '対象に追加')
  }, () => { if (form.isConnected) suggestions.innerHTML = empty('練習候補を集計できませんでした。') })
  suggestions.onclick = event => {
    const add = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-add-target]')
    if (!add) return
    const target = add.dataset.addTarget!
    const plan = read()
    if (plan.targets.includes(target) || plan.targets.length >= 8) return
    area.value = [...plan.targets, target].map(targetLabel).join('\n')
    refresh()
  }
}

function weaknessTables(report: WeaknessReport, action: string) {
  const render = (rows: WeaknessReport['speed'], bySpeed: boolean) =>
    table(['対象', '実入力', '間隔の標本数', '平均 ms', '中央値 ms', '標準偏差 ms', '大きな停滞', 'ミス率',
      bySpeed ? '速度優先度' : 'ミスあり回数', '練習'],
    rows.map(r => [esc(targetLabel(r.target)), r.frequency, r.count, num(r.avg), num(r.median), num(r.sd),
      percent(r.stallRate), percent(r.missRate), bySpeed ? num(r.speed) : r.misses,
      '<button type="button" data-add-target="' + esc(r.target) + '">' + esc(action) + '</button>']))
  return '<section class="panel"><h2>速度の練習候補</h2><p class="hint">直近' + recentPracticePlays +
    '回までの通常完走を使用。基準 ' + unit(report.baseline, ' ms') + '、標本 ' + report.referenceCount + ' 件。</p>' +
    render(report.speed, true) + '<h2>ミスの練習候補</h2>' + render(report.accuracy, false) + '</section>'
}

export function practiceDetails(report: PracticeReport) {
  const rows = report.rows
  const difference = (r: typeof rows[number]['previous']) => [
    r.observedBefore + ' → ' + r.observedAfter, r.timingPairs,
    r.beforeMs === null ? '標本不足' : num(r.beforeMs) + ' → ' + num(r.afterMs),
    r.pairs, r.beforeMiss === null ? '標本不足' : percent(r.beforeMiss) + ' → ' + percent(r.afterMiss)
  ]
  const compareHeaders = ['対象', '比較前 → 比較後 観測数', '時間の対応数', '中央値 ms（前 → 後）', 'ミスの対応数', 'ミス率（前 → 後）']
  return `<div class="metrics">${metric('練習時間', unit(report.elapsed === null ? null : report.elapsed / 1000, ' s'))}
    ${metric('完了問題数', String(report.completed))}</div>
    <section class="panel"><h2>対象別の出題と実入力</h2>
    ${table(['対象', '出題した問題数', '出題回数', '実入力回数', '間隔の標本数', '平均 ms', '中央値 ms', '標準偏差 ms', 'ミス率'],
      rows.map(r => [esc(targetLabel(r.target)), r.offeredWords, r.offered, r.typed, r.summary.count,
        num(r.summary.avg), num(r.summary.median), num(r.summary.sd), percent(r.summary.missRate)]))}
      <p class="hint">出題は最初に表示した経路、実入力は受理した経路で数えます。時間は1間隔あたりです。</p></section>
    <section class="panel"><h2>練習中の速度・正確性の推移</h2>
    ${table(['完了問題', '単体 WPM', '単体正確率', '累積 WPM', '累積正確率'], report.trend.map(r =>
      [r.order + 1, num(r.wordWpm), percent(r.wordAccuracy), num(r.wpm), percent(r.accuracy)]))}
    <h3>練習の前半と後半</h3>
    <p class="hint">前後のキーが一致する観測を使います。</p>
    ${table(compareHeaders, rows.map(r => [esc(targetLabel(r.target)), ...difference(r.within)]))}</section>
    <section class="panel"><h2>練習前の通常プレーと今回の練習</h2>
      <p class="hint">練習前の通常完走 ${report.before} 回と比較します。直前・直後のキーが一致する標本を使います。</p>
      ${table(compareHeaders, rows.map(r => [esc(targetLabel(r.target)), ...difference(r.previous)]))}</section>
    <section class="panel"><h2>通常プレーへの転移</h2>
      <p class="hint">練習前 ${report.before} 回と練習後 ${report.after} 回の通常完走を比較します。同じ問題・入力位置・前後のキーが一致する標本を使います。
        対応が${minimumPracticeSamples}件未満の指標は表示しません。数値の差には練習以外の要因も含まれます。</p>
      ${table(compareHeaders, rows.map(r => [esc(targetLabel(r.target)), ...difference(r.transfer)]))}</section>`
}
