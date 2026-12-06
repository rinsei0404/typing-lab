import type { Play, Session, WordResult } from './types'
import { raceClock, raceModeLabels, roundResult, roundSummary, wordRaceClock, wordScore,
  type GhostOpponent, type MatchOutcome, type RaceSettings, type RoundOutcome } from './ghost'
import type { Recorder } from './play'
import { readingOffsets, type RomanInput } from './roman'
import { linePlot } from './line-plot'
import { esc, head, metric, num, percent, table } from './view'
import { modeLabels } from './words'

const outcomes: Record<MatchOutcome,string> = {win:'勝利',loss:'敗北',draw:'引き分け',forfeit:'棄権',unscored:'判定不可'}
const roundLabels: Record<RoundOutcome,string> = {win:'WIN',loss:'LOSE',draw:'DRAW'}
const seconds = (ms: number) => (ms/1000).toFixed(3)
const signedSeconds = (ms: number | null) => ms === null ? '—' : (ms > 0 ? '+' : '') + seconds(ms)
const announce = (el: HTMLElement | null, value: string) => {
  if (el && el.textContent !== value) el.textContent = value
}

export function raceLane(settings: RaceSettings) {
  if (!settings.bars && !settings.rounds && settings.mode === 'word') return ''
  return '<div id="race-lane" class="race-lane" hidden>' +
    (settings.rounds ? '<div class="race-rounds"><strong id="race-round-counts"></strong>' +
      '<span id="race-streak"></span><span id="race-last" aria-live="polite"></span></div>' : '') +
    (settings.bars ? '<label>自分 <progress id="race-own" max="1" value="0"></progress></label>' +
      '<label>相手 <progress id="race-rival" max="1" value="0"></progress></label>' : '') +
    (settings.mode === 'cumulative' ? '<div class="hint race-details" id="race-detail"></div>' : '') + '</div>'
}

export function raceCursor(settings: RaceSettings) {
  if (!settings.underline && !settings.cursor) return ''
  return '<span class="race-roman" id="race-roman" aria-hidden="true" hidden>' +
    (settings.underline ? '<span class="race-underline"></span>' : '') +
    (settings.cursor ? '<span class="race-caret"></span>' : '') + '</span>'
}

function attachRaceCursor(root: HTMLElement) {
  const overlay = root.querySelector<HTMLElement>('#race-roman')
  if (!overlay) return
  const roman = overlay.parentElement!
  const spans = ['typed','current','tail'].map(id=>roman.querySelector<HTMLElement>('#'+id)!)
  const range = document.createRange()
  let previousInput: RomanInput | undefined
  let previousPath = '', display = '', reading = -1, resized = true
  let offsets: number[] = []
  const observer = new ResizeObserver(() => { resized = true })
  observer.observe(roman)
  function measure(index: number) {
    if (index === 0) return 0
    for (const span of spans) {
      const text = span.firstChild
      if (!(text instanceof Text)) continue
      if (index <= text.length) {
        range.setStart(text,index)
        range.collapse(true)
        return range.getBoundingClientRect().left-roman.getBoundingClientRect().left
      }
      index -= text.length
    }
    return roman.offsetWidth
  }
  return {
    paint(input: RomanInput, position: number | null, missed: boolean) {
      if (position === null) { overlay.hidden = true; return }
      const changedInput = input !== previousInput
      const changedPath = changedInput || input.path !== previousPath
      if (changedPath) {
        const next = input.display
        if (changedInput || next !== display) offsets = readingOffsets(input.graph,next)
        display = next
        previousInput = input
        previousPath = input.path
      }
      if (changedPath || resized || reading !== position) {
        overlay.style.setProperty('--race-x',measure(offsets[position] ?? offsets.at(-1) ?? 0)+'px')
        resized = false
        reading = position
      }
      overlay.hidden = false
      overlay.classList.toggle('opponent-miss',missed)
    },
    reset() { overlay.hidden = true },
    dispose() { observer.disconnect() }
  }
}

export function attachRaceLane(root: HTMLElement, recorder: Recorder, opponent: GhostOpponent, settings: RaceSettings) {
  const lane = root.querySelector<HTMLElement>('#race-lane')
  const cursor = attachRaceCursor(root)
  if (!lane && !cursor) return { reset() {}, dispose() {} }
  const words = opponent.data.words
  const cumulative = settings.mode === 'cumulative' ? raceClock(opponent.data) : null
  const own = lane?.querySelector<HTMLProgressElement>('#race-own')
  const rival = lane?.querySelector<HTMLProgressElement>('#race-rival')
  const detail = root.querySelector<HTMLElement>('#race-detail')
  const counts = root.querySelector<HTMLElement>('#race-round-counts')
  const streak = root.querySelector<HTMLElement>('#race-streak')
  const lastRound = root.querySelector<HTMLElement>('#race-last')
  let frame = 0, lastPaint = -Infinity, counted = -1, order = -1
  let roundClock: ReturnType<typeof wordRaceClock> | undefined

  const draw = (now: number) => {
    frame = requestAnimationFrame(draw)
    const row = recorder.word, input = recorder.input
    if (recorder.phase !== 'play' || !row || !input || now-lastPaint<40) return
    lastPaint = now
    if (lane?.hidden) lane.hidden = false
    const word = words[row.order]
    if (own) {
      const progress = (row.order+input.readingProgress/word.units)/words.length
      if (own.value !== progress) own.value = progress
    }
    if (counts && counted !== recorder.completedWords) {
      counted = recorder.completedWords
      const results = recorder.results.slice(0,counted).map((result,index)=>roundResult(result,words[index]))
      const stats = roundSummary(results)
      const last = results.at(-1)
      announce(counts,'自分 '+stats.win+'勝 · 相手 '+stats.loss+'勝 · 引き分け '+stats.draw)
      announce(streak,'連勝 '+stats.streak)
      announce(lastRound,last ? '前ラウンド '+roundLabels[last.outcome]+'（'+seconds(Math.abs(last.gap))+'秒差）' : '前ラウンド —')
    }
    let reading: number | null, progress: number, missed: boolean
    if (cumulative) {
      const state = cumulative(Math.max(0,now-recorder.results[0].displayAt))
      const finished = state.order === words.length
      reading = (state.active && state.order === row.order) || (finished && row.order === words.length-1) ? state.reading : null
      progress = state.total
      missed = state.missed
      announce(detail,'相手 '+(finished?'ゴール':(state.order+1)+' 問目')+' · 全体 '+(progress*100).toFixed(1)+'% · '+
        (finished?'最終':'暫定')+' Score '+num(state.score))
    } else {
      if (row.order !== order) {
        order = row.order
        roundClock = wordRaceClock(word)
      }
      const state = roundClock!(Math.max(0,now-row.displayAt))
      reading = state.reading
      progress = (row.order+reading/word.units)/words.length
      missed = state.missed
    }
    if (rival && rival.value !== progress) rival.value = progress
    if (settings.miss && rival) lane?.classList.toggle('opponent-miss',missed)
    cursor?.paint(input,reading,settings.miss && missed)
  }
  frame = requestAnimationFrame(draw)
  return {
    reset() { cursor?.reset(); lastPaint = -Infinity },
    dispose() { cancelAnimationFrame(frame); cursor?.dispose() }
  }
}

export function ghostHistoryTable(rows: Session[]) {
  return table(['日時','相手','種目','対戦方式','勝敗','自分','相手','スコア差','ゴーストID','操作'],[...rows].reverse().map(s=>[
    esc(new Date(s.date).toLocaleString('ja-JP')),esc(s.ghost?.name),s.discipline ? modeLabels[s.discipline] : '—',
    raceModeLabels[s.ghost?.raceMode ?? 'cumulative'],s.ghost ? outcomes[s.ghost.outcome] : '—',
    num(s.status==='complete'?s.score:null),num(s.ghost?.rivalScore),
    num(s.status==='complete' && s.score!==null && s.ghost ? s.score-s.ghost.rivalScore : null),
    esc(s.ghost?.id),'<button data-match="'+esc(s.id)+'">詳細</button> <button data-match-delete="'+esc(s.id)+'">端末から削除</button>'
  ]))
}

function cumulativeGap(start: number | null, row: WordResult, rivalEnd: number) {
  return start === null || !row.complete || row.lastCorrectAt === null ? null :
    Math.round(row.lastCorrectAt-start)-Math.round(rivalEnd)
}

export function ghostResultHTML(play: Play, status: string) {
  const s = play.session, opponent = play.opponent!, data = opponent.data
  const raceMode = s.ghost!.raceMode ?? 'cumulative'
  const rows = play.results.map((own,i)=>{
    const word = data.words[i]
    return { word,i,own,round:roundResult(own,word), delta:cumulativeGap(s.start,own,word.lastCorrectAt),
      local:own.complete ? wordScore(own) : null, other:wordScore({...word,n:word.min,complete:true}) }
  })
  const stats = roundSummary(rows.map(row=>row.round))
  const order = s.status!=='complete' || s.elapsed===null ? '未完走' :
    Math.round(s.elapsed)===Math.round(data.elapsed) ? '同時' : s.elapsed<data.elapsed ? '自分が先' : '相手が先'
  const best = rows.filter(row=>row.round?.outcome==='win').sort((a,b)=>a.round!.gap-b.round!.gap)[0]
  const worst = rows.filter(row=>row.round?.outcome==='loss').sort((a,b)=>b.round!.gap-a.round!.gap)[0]
  const extreme = (item: typeof best) => item ? item.word.text+'（'+seconds(Math.abs(item.round!.gap))+'秒差）' : '—'
  const tokens = rows.flatMap(row=>{
    if (!row.round) return []
    const outcome = row.round.outcome
    const label = '第 '+(row.i+1)+' 問 '+roundLabels[outcome]+' '+seconds(Math.abs(row.round.gap))+'秒差'
    return ['<li class="'+outcome+'" title="'+esc(label)+'" aria-label="'+esc(label)+'">'+roundLabels[outcome][0]+'</li>']
  })
  return head('対戦結果',outcomes[s.ghost!.outcome]+' · '+(s.status==='complete'?'完走 · ':'')+status)+
    '<p>'+esc(opponent.name)+' · '+modeLabels[data.discipline]+' · '+data.words.length+' 問 · '+raceModeLabels[raceMode]+'</p>'+
    '<div class="metrics">'+metric('ゴール順（記録上の総時間）',order)+'</div>'+
    table(['指標','自分','相手'],[
      [s.status==='complete'?'Score':'Score（棄権時は参考）',num(s.score),num(data.score)],
      ['ANWPM',num(s.anwpm),num(data.anwpm)],['NWPM',num(s.nwpm),num(data.nwpm)],
      ['正規化正確率',percent(s.nAccuracy),percent(data.nAccuracy)],['ミス数',s.m,data.m],
      ['実プレー時間 (秒)',s.elapsed===null?'—':seconds(Math.round(s.elapsed)),seconds(Math.round(data.elapsed))]
    ])+'<p class="hint">小数第2位の表示Scoreで総合勝敗を決めます。'+
    (raceMode==='word'?'ゴール順は両者の記録上の総時間に基づきます。画面上の相手の進行は問題ごとにリセットされます。':'ゴール順は1 ms単位で比較します。')+'</p>'+
    '<section class="panel"><h2>ワード別勝敗</h2><div class="metrics">'+
    metric('勝利 / 敗北 / 引き分け',stats.win+' / '+stats.loss+' / '+stats.draw)+
    metric('最大連勝',String(stats.maxWin))+metric('最大連敗',String(stats.maxLoss))+'</div>'+
    (tokens.length?'<ol class="race-outcomes" aria-label="出題順のワード別勝敗">'+tokens.join('')+'</ol>':'')+
    '<div class="metrics">'+metric('最も大きく勝った問題',extreme(best))+metric('最も大きく負けた問題',extreme(worst))+'</div>'+
    (tokens.length?'<h3>累積時間差</h3><canvas class="detail-plot" id="race-gap-chart" role="img" aria-label="問題別の累積時間差 ミリ秒"></canvas>':'')+
    '<div class="race-result-table">'+table(['問','問題','実時間の勝敗','自分 / 相手 秒','自分 Score','相手 Score','自分 NRKPM','相手 NRKPM',
      '自分 / 相手 ミス','問題の時間差 (秒)','累積時間差 (秒)','練習'],
      rows.map(r=>[r.i+1,esc(r.word.text),r.round ? roundLabels[r.round.outcome] : '—',
        r.round ? seconds(r.round.own)+' / '+seconds(r.round.rival) : '— / '+seconds(Math.round(r.word.lastCorrectAt-r.word.displayAt)),
        num(r.local?.score),num(r.other.score),num(r.own.nrkpm),num(r.word.min>1 && r.word.lastCorrectAt>r.word.progress[0][0] ?
          60000*(r.word.min-1)/(r.word.lastCorrectAt-r.word.progress[0][0]) : null),
        r.own.m+' / '+r.word.m,signedSeconds(r.round?.gap??null),signedSeconds(r.delta),
        '<button data-race-practice="'+r.i+'">練習</button>']))+'</div>'+
    '<p class="hint">表示から最後の正打鍵までを1 ms単位で比べます。時間差が正の場合は自分が遅れています。</p></section>'
}

export function attachGhostGapChart(canvas: HTMLCanvasElement, play: Play) {
  const words = play.opponent!.data.words
  const points = play.results.flatMap((row,index)=>{
    const gap = cumulativeGap(play.session.start,row,words[index].lastCorrectAt)
    return gap === null ? [] : [gap]
  })
  const observer = new ResizeObserver(()=>linePlot(canvas,[points],true))
  observer.observe(canvas)
  return ()=>observer.disconnect()
}
