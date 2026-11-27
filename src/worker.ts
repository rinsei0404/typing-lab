import { createAnalysis } from './analysis'
import { BACKUP_FORMAT, BACKUP_VERSION, parseBackup } from './backup'
import { collectComparison, type CompareRequest } from './replay'
import { restorePlays, visitPlays } from './db'

export type Job =
  | { type: 'analysis'; from: number; to: number; filter: 'all' | 'clean' | 'missed' }
  | { type: 'comparison'; request: CompareRequest }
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
      if (job.request.date > 0) await visitPlays(0, job.request.date, play => collector.add(play))
      scope.postMessage({ result: collector.finish() })
      return
    }
    const aggregator = createAnalysis(job.filter)
    await visitPlays(job.from, job.to, play => aggregator.add(play))
    scope.postMessage({ result: aggregator.finish() })
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
