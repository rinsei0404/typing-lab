import type { Play, Session } from './types'
import { compareScore, raceClock, wordScore, type GhostOpponent, type MatchOutcome } from './ghost'
import type { Recorder } from './play'
import { esc, head, metric, num, percent, table } from './view'
import { modeLabels } from './words'

const outcomes: Record<MatchOutcome,string> = {win:'勝利',loss:'敗北',draw:'引き分け',forfeit:'棄権',unscored:'判定不可'}
export function raceLane(details: boolean) {
  return '<div id="race-lane" class="race-lane" hidden>'+
    '<label>自分 <progress id="race-own" max="1" value="0"></progress></label>'+
    '<label>相手 <progress id="race-rival" max="1" value="0"></progress></label>'+
    (details ? '<div class="hint" id="race-detail"></div><label id="race-same" hidden>同じ問題での相手の位置 '+
      '<progress id="race-word" max="1" value="0"></progress></label>' : '')+'</div>'
}
export function attachRaceLane(lane: HTMLElement, recorder: Recorder, opponent: GhostOpponent, details: boolean) {
  const clock=raceClock(opponent.data), count=opponent.data.words.length
  const pick=<T extends HTMLElement>(name:string)=>lane.querySelector<T>('#race-'+name)!
  const own=pick<HTMLProgressElement>('own'), rival=pick<HTMLProgressElement>('rival')
  const same=pick('same'), word=pick<HTMLProgressElement>('word'), label=pick('detail')
  let frame=0, last=-Infinity, disposed=false
  const run=(now:number)=>{
    if (disposed) return
    frame=requestAnimationFrame(run)
    if (recorder.phase!=='play' || now-last<40) return
    last=now
    lane.hidden=false
    const progress=clock(Math.max(0,now-recorder.results[0].displayAt))
    const current=recorder.input!
    const ownProgress=(recorder.completedWords+current.readingProgress/(current.graph.edges.length-1))/count
    if (own.value!==ownProgress) own.value=ownProgress
    if (rival.value!==progress.total) rival.value=progress.total
    if (!details) return
    lane.classList.toggle('opponent-miss',progress.missed)
    same.hidden=progress.order!==recorder.word?.order || !progress.active
    if (!same.hidden && word.value!==progress.part) word.value=progress.part
    const gap=(own.value-rival.value)*100
    const value='自分 '+(recorder.completedWords+1)+' 問目 · 相手 '+(progress.order===count?'ゴール':(progress.order+1)+' 問目')+
      ' · 進捗差 '+(gap>0?'+':'')+gap.toFixed(1)+' pt · 相手 '+(progress.order===count?'最終':'暫定')+' Score '+num(progress.score)
    if (label.textContent!==value) label.textContent=value
  }
  frame=requestAnimationFrame(run)
  return ()=>{disposed=true;cancelAnimationFrame(frame)}
}

export function ghostHistoryTable(rows: Session[]) {
  return table(['日時','相手','種目','勝敗','自分','相手','スコア差','ゴーストID','操作'],[...rows].reverse().map(s=>[
    esc(new Date(s.date).toLocaleString('ja-JP')),esc(s.ghost?.name),s.discipline ? modeLabels[s.discipline] : '—',s.ghost ? outcomes[s.ghost.outcome] : '—',
    num(s.status==='complete'?s.score:null),num(s.ghost?.rivalScore),
    num(s.status==='complete' && s.score!==null && s.ghost ? s.score-s.ghost.rivalScore : null),
    esc(s.ghost?.id),'<button data-match="'+esc(s.id)+'">詳細</button> <button data-match-delete="'+esc(s.id)+'">端末から削除</button>'
  ]))
}

export function ghostResultHTML(play: Play, status: string) {
  const s=play.session, opponent=play.opponent!, data=opponent.data
  const start=s.start
  const rows=data.words.map((word,i)=>{
    const own=play.results[i]??null
    const elapsed=own?.complete && own.lastCorrectAt!==null && start!==null ? own.lastCorrectAt-start : null
    const delta=elapsed===null ? null : elapsed-word.lastCorrectAt
    const ownDuration=own?.complete && own.lastCorrectAt!==null ? own.lastCorrectAt-own.displayAt : null
    const wordGap=ownDuration===null ? null : ownDuration-(word.lastCorrectAt-word.displayAt)
    const local=own?.complete ? wordScore(own) : null
    const other=wordScore({...word,n:word.min,complete:true})
    return {word,i,own,delta,wordGap,local,other,wins:compareScore(local?.score??null,other.score)}
  }).filter(r=>r.own)
  const order=s.status!=='complete' || s.elapsed===null ? '未完走' :
    Math.round(s.elapsed)===Math.round(data.elapsed) ? '同時' : s.elapsed<data.elapsed ? '自分が先' : '相手が先'
  const most=rows.filter(r=>r.wordGap!==null).sort((a,b)=>Math.abs(b.wordGap!)-Math.abs(a.wordGap!))[0]
  const scoreDifference=(row: typeof most)=>(row.local?.score??0)-(row.other.score??0)
  const strong=rows.filter(r=>r.wins===1).sort((a,b)=>scoreDifference(b)-scoreDifference(a))[0]
  const weak=rows.filter(r=>r.wins===-1).sort((a,b)=>scoreDifference(a)-scoreDifference(b))[0]
  const name=(row:typeof most)=> row ? row.word.text : '—'
  return head('対戦結果',outcomes[s.ghost!.outcome]+' · '+(s.status==='complete'?'完走 · ':'')+status)+
    '<p>'+esc(opponent.name)+' · '+modeLabels[data.discipline]+' · '+data.words.length+' 問</p>'+
    '<div class="metrics">'+metric('ゴール順',order)+metric('ワード別勝利',String(rows.filter(r=>r.wins===1).length))+
    metric('ワード別敗北',String(rows.filter(r=>r.wins===-1).length))+'</div>'+
    table(['指標','自分','相手'],[
      [s.status==='complete'?'Score':'Score（棄権時は参考）',num(s.score),num(data.score)],
      ['ANWPM',num(s.anwpm),num(data.anwpm)],['NWPM',num(s.nwpm),num(data.nwpm)],
      ['正規化正確率',percent(s.nAccuracy),percent(data.nAccuracy)],['ミス数',s.m,data.m],
      ['実プレー時間 (秒)',s.elapsed===null?'—':(s.elapsed/1000).toFixed(3),(data.elapsed/1000).toFixed(3)]
    ])+'<p class="hint">小数第2位の表示Scoreで勝敗を決め、ゴール順は1 ms単位で比較します。</p>'+
    '<section class="panel"><h2>問題別の成績と累積時間差</h2><div class="metrics">'+metric('最も時間差がついた問題',name(most))+
    metric('自分が得意だった問題',name(strong))+metric('改善候補',name(weak))+'</div>'+
    table(['問','問題','問題別勝敗','自分 Score','相手 Score','自分 NRKPM','相手 NRKPM','自分 / 相手 ミス','この問題の時間差 (秒)','累積時間差 (秒)','練習'],
      rows.map(r=>[r.i+1,esc(r.word.text),r.wins===null?'—':r.wins>0?'勝利':r.wins<0?'敗北':'引き分け',
        num(r.local?.score),num(r.other.score),num(r.own?.nrkpm),num(r.word.min>1 && r.word.lastCorrectAt>r.word.progress[0][0] ?
          60000*(r.word.min-1)/(r.word.lastCorrectAt-r.word.progress[0][0]) : null),
        String(r.own?.m??'—')+' / '+r.word.m,
        num(r.wordGap===null?null:r.wordGap/1000),num(r.delta===null?null:r.delta/1000),
        '<button data-race-practice="'+r.i+'">練習</button>']))+
    '<p class="hint">累積時間差が正の場合は相手より遅れて到達しています。</p></section>'
}
