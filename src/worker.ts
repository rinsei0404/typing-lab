import { createAnalysis, createContext } from './analysis'
import { BACKUP_FORMAT, BACKUP_VERSION, parseBackup } from './backup'
import { collectComparison, type CompareRequest } from './replay'
import { getPlay, getSession, restorePlays, sessionsIn, useOwner, visitPlays } from './db'
import { practiceReport, recentPracticePlays, weaknessReport } from './practice-report'
import type { AnalysisScope, Play, PlayStatus, QuestionMode } from './types'
import type { Owner } from './sync-types'
import { createCompletion } from './completion'
import { extractGhost } from './ghost'
import { createStability } from './stability'
import { createRollover } from './motion'
import { createOccurrences, type OccurrenceQuery, type WordScene } from './occurrences'
import { decodeCloudPlay, prepareCloudPlay, type CloudMetadata } from './cloud-format'

type Selection = { from: number; to: number; mode: AnalysisScope; discipline: QuestionMode | 'all' }
type Filter = 'all' | 'clean' | 'missed'
type Work =
  | ({ type: 'analysis' | 'context'; filter: Filter; gram?: string } & Selection)
  | ({ type: 'stability' } & Selection)
  | ({ type: 'rollover' } & Selection)
  | ({ type: 'completion' } & Selection)
  | ({ type: 'occurrences'; query: OccurrenceQuery } & Selection)
  | ({ type: 'word-scenes'; wordId: string } & Selection)
  | { type: 'stability-play' | 'result-analysis'; play: Play }
  | { type: 'comparison'; request: CompareRequest }
  | { type: 'weaknesses'; stall: number }
  | { type: 'practice-report'; play: Play }
  | { type: 'export' }
  | { type: 'import'; file: File }
  | { type: 'ghost-extract' | 'ghost-pack'; play: Play }
  | { type: 'cloud-prepare'; id: string }
  | { type: 'cloud-decode'; id: string; metadata: CloudMetadata; file: Blob }

export type Job = Work & { owner?: Owner; status?: PlayStatus }

const scope = self
scope.onmessage = async (message: MessageEvent<Job>) => {
  const job = message.data
  useOwner(job.owner ?? null)
  try {
    if (job.type === 'ghost-extract' || job.type === 'ghost-pack') {
      const data = extractGhost(job.play)
      scope.postMessage({ result: job.type === 'ghost-pack' ? {data, packed:await prepareCloudPlay(job.play)} : data })
      return
    }
    if (job.type === 'cloud-prepare') {
      const session = await getSession(job.id)
      if (!session) throw new Error('この端末にプレー記録がありません。')
      scope.postMessage({ result: await prepareCloudPlay(await getPlay(session)) })
      return
    }
    if (job.type === 'cloud-decode') {
      scope.postMessage({ result: await decodeCloudPlay(job.id, job.metadata, job.file) })
      return
    }
    if (job.type === 'import') {
      scope.postMessage({ result: await restorePlays(parseBackup(await job.file.text())) })
      return
    }
    if (job.type === 'export') {
      const chunks: string[] = ['{"format":"' + BACKUP_FORMAT + '","version":' + BACKUP_VERSION + ',"plays":[']
      const races: string[] = []
      await visitPlays(0, Number.MAX_SAFE_INTEGER, play => {
        const target = play.session.mode === 'ghost' ? races : chunks
        if (target.length > (target === chunks ? 1 : 0)) target.push(',')
        target.push(JSON.stringify(play))
      },undefined,'all',true)
      chunks.push(']')
      if (races.length) {
        chunks.push(',"ghostPlays":[')
        for (const part of races) chunks.push(part)
        chunks.push(']')
      }
      chunks.push('}')
      scope.postMessage({ result: new Blob(chunks, { type: 'application/json;charset=utf-8' }) })
      return
    }
    if (job.type === 'comparison') {
      const collector = collectComparison(job.request)
      if (job.request.date > 0) await visitPlays(0, job.request.date, play => collector.add(play), job.request.mode, job.status)
      scope.postMessage({ result: collector.finish() })
      return
    }
    if (job.type === 'weaknesses' || job.type === 'practice-report') {
      const sessions = (await sessionsIn(0, Number.MAX_SAFE_INTEGER, 'measured')).filter(s => job.type === 'practice-report' ? s.status === 'complete' : !job.status || job.status === 'all' || s.status === job.status)
      if (job.type === 'weaknesses') {
        const plays = await Promise.all(sessions.slice(-recentPracticePlays).map(s=>getPlay(s)))
        scope.postMessage({ result: weaknessReport(plays, job.stall) })
      } else {
        const s = job.play.session
        const end = Math.max(s.date, s.timeOrigin + s.end)
        const before = await Promise.all(sessions.filter(x => x.date < s.date).slice(-recentPracticePlays).map(s=>getPlay(s)))
        const after = await Promise.all(sessions.filter(x => x.date > end).slice(0, recentPracticePlays).map(s=>getPlay(s)))
        scope.postMessage({ result: practiceReport(job.play, before, after) })
      }
      return
    }
    if (job.type === 'stability-play') {
      const aggregate = createStability()
      aggregate.add(job.play)
      scope.postMessage({ result: aggregate.finish() })
      return
    }
    if (job.type === 'result-analysis') {
      const aggregate = createAnalysis()
      aggregate.add(job.play)
      const grams = aggregate.finish().grams
      scope.postMessage({ result: {
        slow: grams.filter(g => g.delta > 0 && g.count >= 2).sort((a, b) => b.loss - a.loss).slice(0, 7),
        errors: grams.filter(g => g.misses).sort((a, b) => b.misses - a.misses || b.count - a.count).slice(0, 7)
      } })
      return
    }
    if (job.type === 'word-scenes') {
      const rows: WordScene[] = []
      await visitPlays(job.from, job.to, play => {
        const word = play.words.find(w => w.id === job.wordId && (job.discipline === 'all' || w.questionMode === job.discipline))
        if (!word) return
        for (const row of play.results) if (row.wordId === word.id) {
          if (rows.length >= 30) rows.shift()
          rows.push({ sessionId: play.session.id, date: play.session.date, mode: play.session.mode, order: row.order,
            time: row.displayAt, path: row.path })
        }
      }, job.mode, job.status)
      scope.postMessage({ result: rows.reverse() })
      return
    }
    if ('from' in job) {
      const aggregate = job.type === 'stability' ? createStability(job.discipline) :
        job.type === 'rollover' ? createRollover(job.discipline) :
        job.type === 'completion' ? createCompletion(job.discipline) :
        job.type === 'occurrences' ? createOccurrences(job.query, job.discipline) :
        job.type === 'context' && job.gram ? createContext(job.gram, job.discipline, job.filter) :
          createAnalysis(job.filter, job.discipline)
      await visitPlays(job.from, job.to, play => aggregate.add(play), job.mode, job.type === 'completion' ? 'all' : job.status)
      scope.postMessage({ result: aggregate.finish() })
    }
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
