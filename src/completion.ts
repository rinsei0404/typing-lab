import { ratio } from './metrics'
import { buildMotion } from './motion'
import { distribution, fixedStall, stallStats } from './stability'
import type { Play, QuestionMode } from './types'

function cohort() {
  const delays: number[] = [], intervals: number[] = []
  let plays = 0, attempts = 0, misses = 0, roll = 0, flight = 0
  return {
    add(play: Play, motion: ReturnType<typeof buildMotion>, orders: Set<number>) {
      plays++
      for (const word of play.results) if (orders.has(word.order)) {
        attempts += word.k + word.m
        misses += word.m
        if (word.firstAttemptAt !== null && word.firstAttemptAt >= word.displayAt) delays.push(word.firstAttemptAt - word.displayAt)
        for (const transition of motion.motionByOrder.get(word.order) ?? []) {
          if (transition.iki !== null) intervals.push(transition.iki)
          if (transition.roll !== null) {
            flight++
            if (transition.roll) roll++
          }
        }
      }
    },
    finish: () => ({ plays, attempts, misses, missRate:ratio(misses,attempts), delays:distribution(delays),
      iki:distribution(intervals), stalls:stallStats(intervals,fixedStall), roll:ratio(roll,flight), flight })
  }
}
const localDate = (date: number) => {
  const time = new Date(date)
  return [time.getFullYear(),String(time.getMonth()+1).padStart(2,'0'),String(time.getDate()).padStart(2,'0')].join('-')
}

export function createCompletion(discipline: QuestionMode | 'all' = 'all') {
  const complete = cohort(), interrupted = cohort()
  const days = new Map<string,{ complete: number; interrupted: number }>()
  const modes = new Map<Play['session']['mode'],{ complete: number; interrupted: number }>()
  const examples: {
    id: string; date: number; order: number | null; word: string; path: string; progress: number | null;
    completed: number; goal: string; display: string | null; normalized: number | null; misses: number; attempts: number;
    missRate: number | null; iKi: number | null; intervals: number; stall: boolean;
    kind: NonNullable<Play['session']['interruption']>['kind'] | Play['session']['reason']
  }[] = []
  return {
    add(play: Play) {
      const { session:s, results, words } = play
      if (s.k + s.m === 0) return
      const ids = new Set(words.filter(w=>w.questionMode===discipline).map(w=>w.id))
      const orders = new Set(results.filter(r=>discipline==='all' || ids.has(r.wordId)).map(r=>r.order))
      if (!orders.size && discipline !== 'all' && s.discipline !== discipline) return
      const motion = buildMotion(play)
      const key = localDate(s.date), day = days.get(key) ?? {complete:0,interrupted:0}
      day[s.status]++
      days.set(key,day)
      const mode = modes.get(s.mode) ?? {complete:0,interrupted:0}
      mode[s.status]++
      modes.set(s.mode,mode)
      const target = s.status === 'complete' ? complete : interrupted
      target.add(play,motion,orders)
      if (s.status === 'complete') return
      const last = results.at(-1), order = s.interruption?.order ?? last?.order ?? null
      const values = order === null ? [] : (motion.motionByOrder.get(order) ?? []).flatMap(t=>t.iki===null ? [] : [t.iki]).slice(-5)
      const lastAttempts = motion.presses.filter(({down})=>down.order===order &&
        (down.judgment==='correct' || down.judgment==='miss')).slice(-6)
      const misses = lastAttempts.filter(({down})=>down.judgment==='miss').length
      const completed = results.filter(row=>row.complete).length
      const progress = s.goal.unit === 'questions' ? completed : s.n
      if (examples.length >= 50) examples.shift()
      examples.push({ id:s.id,date:s.date,order,word:words.find(w=>w.id===last?.wordId)?.text??'—',
        path:s.interruption?.path??last?.path??'',completed,goal:progress+' / '+s.goal.value+(s.goal.unit==='keys'?' 打鍵':' 問'),
        progress:ratio(progress,s.goal.value),display:s.interruption?.display??null,normalized:s.interruption?.normalized??null,
        attempts:lastAttempts.length,misses,missRate:ratio(misses,lastAttempts.length),
        iKi:distribution(values).avg,intervals:values.length,stall:values.some(value=>value>fixedStall),
        kind:s.interruption?.kind??s.reason })
    },
    finish: () => ({ complete: complete.finish(), interrupted: interrupted.finish(), examples:examples.reverse(),
      modes:Array.from(modes,([mode,c])=>({mode,...c,rate:ratio(c.complete,c.complete+c.interrupted)})),
      daily:Array.from(days).sort(([a],[b])=>a.localeCompare(b)).map(([date,c])=>({date,...c,rate:ratio(c.complete,c.complete+c.interrupted)})) })
  }
}
export type CompletionReport = ReturnType<ReturnType<typeof createCompletion>['finish']>
