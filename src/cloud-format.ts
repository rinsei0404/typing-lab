import { validPlay } from './backup'
import { preferenceOptions } from './roman'
import { timingBands, type KeyEvent, type Play } from './types'

export const logLimit = { raw: 24 * 1024 ** 2, gzip: 2 * 1024 ** 2, events: 50_000, words: 1000 }
export const logVersion = 1
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hash = /^[0-9a-f]{64}$/
const encoder = new TextEncoder()

export type CloudManifest = { format_version: number; raw_bytes: number; event_count: number; raw_sha256: string; meta_sha256: string }
export type CloudMetadata = Omit<Play, 'events'> & { manifest: CloudManifest }
export type CloudPrepared = { id: string; metadata: CloudMetadata; file: Blob }

const pick = <T extends object, K extends keyof T>(value: T, ...keys: K[]): Pick<T, K> =>
  Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]])) as Pick<T, K>

function approvedPlay(play: Play): Play {
  const s = play.session
  if (s.mode === 'ghost') throw new Error('ゴースト対戦の打鍵ログは端末内に保存されます。')
  const session = {
    ...pick(s, 'id', 'date', 'status', 'mode', 'discipline', 'competitionVersion', 'paceTarget', 'reason', 'elapsed', 'n', 'k', 'm',
      'gameVersion', 'scoreVersion', 'romanVersion', 'start', 'end', 'timeOrigin', 'initial', 'firstCorrect', 'rkpm', 'nrkpm',
      'theoretical', 'priorBest', 'historicalWords', 'fallbackWords', 'wpm', 'nwpm', 'anwpm', 'accuracy', 'nAccuracy', 'score'),
    ...(s.interruption ? { interruption: pick(s.interruption,'kind','at','order','path','display','normalized','candidates') } : {}),
    practice: s.practice && pick(s.practice, 'targets', 'style', 'count', 'density'),
    ...(s.questions ? { questions: { modes: s.questions.modes, length: s.questions.length && pick(s.questions.length,'min','max') } } : {}),
    goal: pick(s.goal, 'unit', 'value'), sources: s.sources.map(source => pick(source, 'mode', 'version', 'standard')),
    focus: s.focus.map(mark => pick(mark, 'time', 'type')),
    settings: {
      ...pick(s.settings, 'theme', 'countdown', 'live'),
      ...s.settings.timing && { timing: { ...pick(s.settings.timing, 'fast', 'slow', 'slower', 'stall'), colors: pick(s.settings.timing.colors, ...timingBands) } },
      correctSound: pick(s.settings.correctSound, 'enabled', 'volume'), missSound: pick(s.settings.missSound, 'enabled', 'volume'),
      preferences: Object.fromEntries(Object.entries(s.settings.preferences).filter(([key]) => Object.hasOwn(preferenceOptions, key)))
    }
  }
  const byId = new Map(play.words.map(word => [word.id, word]))
  const words = play.results.map(result => pick(byId.get(result.wordId)!, 'id', 'text', 'reading', 'min', 'version', 'questionMode'))
  const results = play.results.map(row => pick(row, 'sessionId', 'wordId', 'order', 'n', 'switchAt', 'displayAt', 'frameBeforePaint',
    'followingFrame', 'firstAt', 'firstAttemptAt', 'firstCorrectAt', 'lastCorrectAt', 'offeredPath', 'path', 'k', 'm', 'complete',
    'initialDisplay', 'rkpm', 'nrkpm'))
  const events = play.events.map(e => pick(e, 'key', 'code', 'repeat', 'time', 'handledAt', 'shift', 'ctrl', 'alt', 'meta', 'composing',
    'id', 'sessionId', 'wordId', 'order', 'seq', 'type', 'phase', 'judgment', 'position', 'candidates', 'preferred', 'path', 'downId',
    'input', 'displayTail', 'normalized'))
  return { session, words, results, events }
}

function canonical(value: unknown) {
  return JSON.stringify(value, (_, obj: object) => obj && typeof obj === 'object' && !Array.isArray(obj) ?
    Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : obj)
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
const sha = async (bytes: Uint8Array<ArrayBuffer>) => toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))

export async function cloudId(sourceId: string) {
  if (uuid.test(sourceId)) return sourceId.toLowerCase()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('typing-lab-play-v1:' + sourceId)))
  digest[6] = (digest[6] & 15) | 128
  digest[8] = (digest[8] & 63) | 128
  const h = toHex(digest.subarray(0,16))
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-')
}

async function bounded(stream: ReadableStream<Uint8Array>, limit: number) {
  const reader = stream.getReader()
  const pieces: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) { await reader.cancel(); throw new Error('ログがクラウド保存の容量上限を超えています。') }
      pieces.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const piece of pieces) { bytes.set(piece, offset); offset += piece.byteLength }
  return bytes
}

export async function prepareCloudPlay(value: unknown): Promise<CloudPrepared> {
  if (!validPlay(value)) throw new Error('このプレーの保存形式を確認できません。')
  if (value.events.length > logLimit.events || value.results.length > logLimit.words) throw new Error('ログがクラウド保存の件数上限を超えています。')
  const { events, ...metadata } = approvedPlay(value)
  const raw = encoder.encode(JSON.stringify({ version: logVersion, events }))
  const meta = encoder.encode(canonical(metadata))
  if (raw.byteLength > logLimit.raw || meta.byteLength > logLimit.gzip) throw new Error('ログがクラウド保存の容量上限を超えています。')
  const [compressed, rawSha, metaSha, id] = await Promise.all([
    bounded(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')), logLimit.gzip), sha(raw), sha(meta), cloudId(metadata.session.id)
  ])
  return { id, metadata: { ...metadata, manifest: { format_version: logVersion, raw_bytes: raw.byteLength, event_count: events.length,
    raw_sha256: rawSha, meta_sha256: metaSha } }, file: new Blob([compressed], { type: 'application/gzip' }) }
}

type DownloadManifest = CloudManifest & { compressed_bytes: number }
export async function decodeCloudPlay(id: string, metadata: CloudMetadata, file: Blob): Promise<Play> {
  if (!metadata || !metadata.session || typeof metadata.session.id !== 'string' || !Array.isArray(metadata.words) || !Array.isArray(metadata.results) ||
    metadata.results.length > logLimit.words || metadata.words.length !== metadata.results.length)
    throw new Error('クラウドのプレー情報が不完全です。')
  const { session, words, results, manifest } = metadata
  const expected = manifest as DownloadManifest
  if (!expected || expected.format_version !== logVersion || !Number.isSafeInteger(expected.raw_bytes) || expected.raw_bytes < 1 ||
    expected.raw_bytes > logLimit.raw || !Number.isSafeInteger(expected.event_count) || expected.event_count < 0 ||
    expected.event_count > logLimit.events || !hash.test(expected.raw_sha256) || !hash.test(expected.meta_sha256) ||
    file.size < 1 || file.size > logLimit.gzip || (expected.compressed_bytes !== undefined && file.size !== expected.compressed_bytes))
    throw new Error('クラウドのログ情報が不正です。')
  if (await cloudId(session.id) !== id || await sha(encoder.encode(canonical({ session, words, results }))) !== expected.meta_sha256)
    throw new Error('クラウドのプレー情報が保存時と一致しません。')
  const raw = await bounded(file.stream().pipeThrough(new DecompressionStream('gzip')), expected.raw_bytes)
    .catch(() => { throw new Error('打鍵ログを展開できません。ログが壊れているか、保存時の容量と異なります。') })
  if (raw.byteLength !== expected.raw_bytes || await sha(raw) !== expected.raw_sha256) throw new Error('打鍵ログが保存時と一致しません。')
  let parsed: { version?: unknown; events?: KeyEvent[] }
  try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) } catch { throw new Error('打鍵ログの JSON が不正です。') }
  const play = { session, words, results, events: parsed?.events }
  if (parsed?.version !== logVersion || !Array.isArray(play.events) || play.events.length !== expected.event_count || !validPlay(play))
    throw new Error('クラウドの打鍵ログと成績を照合できません。')
  return approvedPlay(play)
}
