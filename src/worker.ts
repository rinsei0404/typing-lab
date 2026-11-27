import { createAnalysis } from './analysis'
import { BACKUP_FORMAT, BACKUP_VERSION, parseBackup } from './backup'
import { collectComparison, type CompareRequest } from './replay'
import { getPlay, restorePlays, sessionsIn, visitPlays } from './db'
import { practiceReport, recentPracticePlays, weaknessReport } from './practice-report'
import type { Play, PlayMode } from './types'

export type Job =
  | { type: 'analysis'; from: number; to: number; filter: 'all' | 'clean' | 'missed'; mode: PlayMode }
  | { type: 'comparison'; request: CompareRequest }
  | { type: 'weaknesses'; stall: number }
  | { type: 'practice-report'; play: Play }
  | { type: 'export' }
  | { type: 'import'; file: File }

const scope = self
scope.onmessage = async (message: MessageEvent<Job>) => {
  const job = message.data
  try {
    if (job.type === 'import') {
      scope.postMessage({ result: await restorePlays(parseBackup(await job.file.text())) })
      return
    }
    if (job.type === 'export') {
      const chunks: string[] = ['{"format":"' + BACKUP_FORMAT + '","version":' + BACKUP_VERSION + ',"plays":[']
      await visitPlays(0, Number.MAX_SAFE_INTEGER, (play, i) => {
        if (i) chunks.push(',')
        chunks.push(JSON.stringify(play))
      })
      chunks.push(']}')
      scope.postMessage({ result: new Blob(chunks, { type: 'application/json;charset=utf-8' }) })
      return
    }
    if (job.type === 'comparison') {
      const collector = collectComparison(job.request)
      if (job.request.date > 0) await visitPlays(0, job.request.date, play => collector.add(play), 'normal')
      scope.postMessage({ result: collector.finish() })
      return
    }
    if (job.type === 'weaknesses' || job.type === 'practice-report') {
      const sessions = (await sessionsIn(0, Number.MAX_SAFE_INTEGER, 'normal')).filter(s => s.status === 'complete')
      if (job.type === 'weaknesses') {
        const plays = await Promise.all(sessions.slice(-recentPracticePlays).map(getPlay))
        scope.postMessage({ result: weaknessReport(plays, job.stall) })
      } else {
        const s = job.play.session
        const end = Math.max(s.date, s.timeOrigin + s.end)
        const before = await Promise.all(sessions.filter(x => x.date < s.date).slice(-recentPracticePlays).map(getPlay))
        const after = await Promise.all(sessions.filter(x => x.date > end).slice(0, recentPracticePlays).map(getPlay))
        scope.postMessage({ result: practiceReport(job.play, before, after) })
      }
      return
    }
    const aggregator = createAnalysis(job.filter)
    await visitPlays(job.from, job.to, play => aggregator.add(play), job.mode)
    scope.postMessage({ result: aggregator.finish() })
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
