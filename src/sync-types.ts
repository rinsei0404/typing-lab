import type { PlayMode, QuestionMode, Session } from './types'

export type Owner = string | null
export type SyncOptions = { autoSave: boolean; autoSync: boolean; interrupted: boolean; practice: boolean }
export const syncDefaults: SyncOptions = { autoSave: false, autoSync: false, interrupted: true, practice: true }
export type SyncState = 'queued' | 'uploading' | 'saved' | 'retry' | 'failed' | 'deleting' | 'cancelled'
export type QueueItem = {
  id: string; sourceId: string; source: Owner; action: 'upload' | 'download' | 'delete';
  state: SyncState; automatic: boolean; tries: number; next: number; error?: string; issue?: 'auth' | 'quota'; group?: string; purge?: boolean
}
export type RemotePlay = {
  id: string; source_id: string | null; source_key: string | null; revision: number; state: 'ready' | 'deleting' | 'deleted'; purge_local: boolean;
  played_ms: number | null; mode: PlayMode | null; discipline: QuestionMode | null; status: Session['status'] | null;
  score: number | null; meta_sha256: string | null; raw_sha256: string | null; compressed_bytes: number | null; saved_at: string | null
}
export type SyncFeed = { rows: RemotePlay[]; consent: boolean; ready: number; bytes: number }
export type SyncMeta = { cursor: number; consent: boolean; ready: number; bytes: number; syncedAt?: number }
export const emptySync: SyncMeta = { cursor: 0, consent: false, ready: 0, bytes: 0 }
export function eligibleForAuto(session: Session, options: SyncOptions) {
  return session.mode !== 'ghost' && options.autoSave && (options.practice || session.mode !== 'practice') &&
    (session.status === 'complete' || (options.interrupted && session.k + session.m > 0))
}
export function retryState(tries: number, temporary: boolean, now: number) {
  return temporary && tries < 6 ? { state: 'retry' as const, next: now + Math.min(300_000, 2000 * 2 ** (tries - 1)) } :
    { state: 'failed' as const, next: 0 }
}
export function queueItem(id: string, sourceId: string, source: Owner, automatic = false): QueueItem {
  return { id, sourceId, source, automatic, action: 'upload', state: 'queued', tries: 0, next: 0 }
}
