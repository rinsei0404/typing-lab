import type { CloudMetadata, CloudPrepared } from './cloud-format'
import type { PlayMode, QuestionMode } from './types'
import type { SyncFeed } from './sync-types'

export type CloudConfig = { url: string; key: string }
export type CloudRow = { id: string; source_id: string; played_ms: number; mode: PlayMode; discipline: QuestionMode | null;
  status: 'complete' | 'interrupted'; score: number | null; state: 'pending' | 'ready' | 'deleting'; saved_at: string | null }
export type CloudList = { rows: CloudRow[]; total: number; saved: number; last_saved: string | null; cloud_enabled: boolean; display_name: string | null }
export const cloudPageSize = 25
const bucket = 'typing-lab-logs'
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export class CloudHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

export class CloudNetworkError extends Error {}
export async function cloudFetch(url: RequestInfo | URL, init: RequestInit = {}) {
  const stop = AbortSignal.timeout(60_000)
  try {
    return await fetch(url, { ...init, signal: init.signal ? AbortSignal.any([stop, init.signal]) : stop,
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' })
  } catch {
    if (init.signal?.aborted) throw new Error('アカウントまたは画面が切り替わりました。')
    throw new CloudNetworkError('クラウドと通信できません。接続を確認して再試行してください。')
  }
}

async function failure(response: Response) {
  const body: { code?: string; error?: string; message?: string; statusCode?: string } = await response.json().catch(() => ({}))
  const code = body.code ?? body.error ?? ''
  const status = Number(body.statusCode) || response.status
  const msg = code === 'PGRST202' || code === 'PGRST205' ? 'Supabase に SQL マイグレーションを適用してください。' :
    status === 401 ? 'ログインし直してください。' :
    body.message === 'cloud consent required' ? 'クラウド保存を有効にしてください。' :
    status === 403 || code === '42501' ? '確認済みのアカウントに操作権限がありません。' :
    code === '23505' ? '同じ ID の別データが既にあります。現在の記録を確認してください。' :
    body.message === 'play permanently deleted' ? 'この記録IDはクラウドで削除済みです。再送信を停止しました。' :
    code === '55000' ? '保存または削除が途中です。一覧を更新して再試行してください。' :
    status === 413 || status === 507 || /quota|storagefull/i.test(code) ? 'クラウド保存の容量上限を超えています。' :
    status === 429 ? '利用制限に達しました。時間をおいて再試行してください。' :
    'クラウド操作に失敗しました（HTTP ' + status + '）。一覧を更新して再試行してください。'
  return new CloudHttpError(status, code, msg)
}

export function cloudApi(config: CloudConfig, user: { id: string; token: string }, signal?: AbortSignal) {
  const route = (id: string) => {
    if (!idPattern.test(user.id) || !idPattern.test(id)) throw new Error('プレーを識別できません。')
    return user.id + '/' + id + '.json.gz'
  }
  const request = async (path: string, method: string, body?: BodyInit, type = 'application/json', extra?: Record<string, string>) => {
    const response = await cloudFetch(config.url + path, { method, body, signal, headers: {
      apikey: config.key, authorization: 'Bearer ' + user.token, ...(body === undefined ? {} : { 'content-type': type }), ...extra
    } })
    if (!response.ok) throw await failure(response)
    return response
  }
  const rpc = async <T>(name: string, args: object): Promise<T> => {
    const response = await request('/rest/v1/rpc/typing_lab_' + name, 'POST', JSON.stringify(args))
    return response.status === 204 ? undefined as T : response.json()
  }
  const file = async (id: string) => (await request('/storage/v1/object/authenticated/' + bucket + '/' + route(id), 'GET')).blob()
  return {
    list: (offset: number) => rpc<CloudList>('list_plays', { p_offset: offset }),
    changes: (after: number) => rpc<SyncFeed>('sync_changes', {p_after: after}),
    metadata: (id: string) => rpc<CloudMetadata | null>('get_play', { p_id: id }),
    ghostIssue: (id: string, hash: string, ttl: string, timings: unknown) =>
      rpc<unknown>('ghost_issue', { p_id: id, p_raw_sha: hash, p_ttl: ttl, p_timings: timings }),
    ghostFetch: (code: string, download: boolean) => rpc<unknown>('ghost_fetch', { p_code: code, p_download: download }),
    ghostList: () => rpc<unknown>('ghost_list', {}),
    ghostRevoke: (id: string) => rpc<void>('ghost_revoke', { p_id: id }),
    profile: (name: string) => rpc<void>('set_profile', { p_name: name }),
    consent: (enabled: boolean) => rpc<void>('cloud_consent', { p_enabled: enabled }),
    async save(prepared: CloudPrepared, verify: (id: string, metadata: CloudMetadata, file: Blob) => Promise<unknown>) {
      const { id, metadata, file: upload } = prepared
      const state = await rpc<'pending' | 'ready'>('prepare_play', { p_id: id, p_session: metadata.session, p_words: metadata.words,
        p_results: metadata.results, p_manifest: metadata.manifest })
      if (state === 'ready') return 'exists'
      if (state !== 'pending') throw new Error('クラウドの保存状態を確認できません。')
      let size = upload.size
      try {
        await request('/storage/v1/object/' + bucket + '/' + route(id), 'POST', upload, 'application/gzip', { 'x-upsert': 'false' })
      } catch (error) {
        if (!(error instanceof CloudHttpError) || (error.status !== 409 && !['Duplicate', 'ResourceAlreadyExists', 'KeyAlreadyExists'].includes(error.code))) throw error
        const existing = await file(id)
        await verify(id, metadata, existing)
        size = existing.size
      }
      await rpc<void>('finish_play', { p_id: id, p_compressed_bytes: size })
      return 'saved'
    },
    async get(id: string) {
      route(id)
      const metadata = await rpc<CloudMetadata | null>('get_play', { p_id: id })
      if (!metadata) throw new Error('再生できるクラウド記録が見つかりません。')
      return { metadata, file: await file(id) }
    },
    async remove(id: string, purge?: boolean) {
      const path = route(id)
      if (!await (purge === undefined ? rpc<boolean>('begin_delete', { p_id:id }) : rpc<boolean>('sync_delete',{p_id:id,p_purge:purge}))) return
      try { await request('/storage/v1/object/' + bucket, 'DELETE', JSON.stringify({ prefixes: [path] })) } catch (error) {
        if (!(error instanceof CloudHttpError) || (error.status !== 404 && error.code !== 'NoSuchKey')) throw error
      }
      await rpc<void>('finish_delete', { p_id: id })
    }
  }
}
