type Edge = { keys: string; next: number }
export type RomanGraph = { edges: Edge[][]; min: number; minimum: number[]; display: string[] }
const table: Record<string, string[]> = {}
function row(kana: string, spellings: string) {
  Array.from(kana).forEach((char, i) => table[char] = spellings.split(' ')[i].split('/'))
}
row('あいうえお', 'a i u/wu e o')
table.い = ['i', 'yi']
row('かきくけこ', 'ka ki ku ke ko/co')
row('さしすせそ', 'sa si/shi/ci su se/ce so')
row('たちつてと', 'ta ti/chi tu/tsu te to')
row('なにぬねの', 'na ni nu ne no')
row('はひふへほ', 'ha hi hu/fu he ho')
row('まみむめも', 'ma mi mu me mo')
row('やゆよ', 'ya yu yo')
row('らりるれろ', 'ra ri ru re ro')
row('わゐゑを', 'wa wi we wo')
row('がぎぐげご', 'ga gi gu ge go')
row('ざじずぜぞ', 'za zi/ji zu ze zo')
row('だぢづでど', 'da di du de do')
row('ばびぶべぼ', 'ba bi bu be bo')
row('ぱぴぷぺぽ', 'pa pi pu pe po')
row('ぁぃぅぇぉゃゅょゎゕゖ', 'xa/la xi/li/xyi/lyi xu/lu xe/le/xye/lye xo/lo xya/lya xyu/lyu xyo/lyo xwa/lwa xka/lka xke/lke')
row('ゔー、。！？「」', "vu - , . ! ? [ ]")
table['・'] = ['/']
for (const [base, stems] of Object.entries({
  き: ['ky'], ぎ: ['gy'], し: ['sy', 'sh'], じ: ['zy', 'j', 'jy'],
  ち: ['ty', 'ch', 'cy'], ぢ: ['dy'], に: ['ny'], ひ: ['hy'], び: ['by'],
  ぴ: ['py'], み: ['my'], り: ['ry']
})) {
  Array.from('ゃゅょ').forEach((small, i) => table[base + small] = stems.map(stem => stem + 'auo'[i]))
}
for (const [kana, options] of Object.entries({
  いぇ: 'ye', うぃ: 'wi/whi', うぇ: 'we/whe', うぉ: 'who', きぇ: 'kye', ぎぇ: 'gye',
  くぁ: 'qa/kwa/qwa', くぃ: 'qi/kwi/qwi', くぇ: 'qe/kwe/qwe', くぉ: 'qo/kwo/qwo',
  ぐぁ: 'gwa', ぐぃ: 'gwi', ぐぇ: 'gwe', ぐぉ: 'gwo',
  しぇ: 'sye/she', じぇ: 'zye/je/jye', ちぇ: 'tye/che/cye',
  すぃ: 'swi', ずぃ: 'zwi', てぃ: 'thi', てゅ: 'thu', でぃ: 'dhi', でゅ: 'dhu',
  とぅ: 'twu', どぅ: 'dwu', つぁ: 'tsa', つぃ: 'tsi', つぇ: 'tse', つぉ: 'tso',
  ふぁ: 'fa/fwa', ふぃ: 'fi/fwi', ふぇ: 'fe/fwe', ふぉ: 'fo/fwo', ふゅ: 'fyu',
  ゔぁ: 'va', ゔぃ: 'vi', ゔぇ: 've', ゔぉ: 'vo', ゔゅ: 'vyu'
})) table[kana] = options.split('/')
export const preferenceOptions = Object.fromEntries(Object.entries(table)
  .filter(([, options]) => options.length > 1).concat([['っ', ['xtu', 'ltu', 'xtsu', 'ltsu']], ['ん', ['n', 'nn', 'xn', "n'"]]]))

export function normalizeReading(reading: string) {
  return reading.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
}
function ordered(options: string[], preferred?: string) {
  return options.includes(preferred ?? '') ? [preferred!, ...options.filter(x => x !== preferred)] : options
}

export function compileRoman(reading: string, preferences: Record<string, string> = {}): RomanGraph {
  const kana = Array.from(normalizeReading(reading))
  if (!kana.length || kana.length > 160) throw new Error('読み仮名は1〜160文字で指定してください。')
  const edges: Edge[][] = Array.from({ length: kana.length + 1 }, () => [])
  const minimum = Array<number>(kana.length + 1).fill(0)
  const display = Array<string>(kana.length + 1).fill('')
  for (let i = kana.length - 1; i >= 0; i--) {
    const char = kana[i]
    const nextEdges = edges[i + 1]
    const add = (options: string[], next: number) => {
      for (const keys of options) edges[i].push({ keys, next })
    }
    if (char === 'ん') {
      const single = nextEdges.filter(edge => !/^[aeiouyn]/.test(edge.keys))
      const forms = ordered(['n', 'nn', 'xn', "n'"], preferences[char])
      for (const form of forms) {
        if (form === 'n') {
          for (const edge of single) add(['n' + edge.keys], edge.next)
        } else add([form], i + 1)
      }
    } else if (char === 'っ') {
      const explicit = ordered(preferenceOptions.っ, preferences[char])
      if (preferences.っ) add(explicit, i + 1)
      for (const edge of nextEdges) {
        if (/^[b-df-hj-kmnp-tv-z]$/.test(edge.keys[0]) && !'lnx'.includes(edge.keys[0])) {
          add([edge.keys[0] + edge.keys], edge.next)
        }
      }
      if (!preferences.っ) add(explicit, i + 1)
    } else {
      const pair = char + (kana[i + 1] ?? '')
      if (i + 1 < kana.length && table[pair]) add(ordered(table[pair], preferences[pair]), i + 2)
      const simple = table[char] ?? (/^[\x20-\x7e]$/.test(char) ? [char] : [])
      add(ordered(simple, preferences[char]), i + 1)
    }
    if (!edges[i].length) throw new Error('未対応の読み文字「' + char + '」')
    edges[i] = [...new Map(edges[i].map(e => [e.keys + ':' + e.next, e])).values()]
    const first = edges[i][0]
    display[i] = first.keys + display[first.next]
    minimum[i] = Math.min(...edges[i].map(e => e.keys.length + minimum[e.next]))
  }
  return { edges, min: minimum[0], minimum, display }
}

type Cursor = { remaining: string; next: number; start: number }
export class RomanInput {
  private cursors: Cursor[]
  path = ''
  complete = false
  normalized = 0
  constructor(readonly graph: RomanGraph, private preferredPath?: string) {
    this.cursors = graph.edges[0].map(e => ({ remaining: e.keys, next: e.next, start: 0 }))
  }
  get readingProgress() {
    if (this.complete) return this.graph.edges.length - 1
    let start = this.graph.edges.length - 1
    for (const cursor of this.cursors) start = Math.min(start,cursor.start)
    return start
  }
  get candidates() { return [...new Set(this.cursors.map(c => c.remaining[0]))] }
  get display() {
    if (this.preferredPath?.startsWith(this.path)) return this.preferredPath
    const c = this.cursors[0]
    return this.path + (c ? c.remaining + this.graph.display[c.next] : '')
  }
  push(key: string) {
    const matched = this.cursors.filter(c => c.remaining[0] === key)
    if (!matched.length || this.complete) return false
    this.path += key
    const next = new Map<string, Cursor>()
    const keep = (cursor: Cursor) => {
      const id = cursor.remaining + ':' + cursor.next
      const found = next.get(id)
      if (!found || found.start > cursor.start) next.set(id,cursor)
    }
    for (const c of matched) {
      if (c.remaining.length > 1) {
        const remaining = c.remaining.slice(1)
        keep({ remaining, next:c.next, start:c.start })
      } else if (c.next === this.graph.edges.length - 1) {
        this.complete = true
      } else {
        for (const edge of this.graph.edges[c.next]) {
          keep({ remaining:edge.keys, next:edge.next, start:c.next })
        }
      }
    }
    this.cursors = this.complete ? [] : [...next.values()]
    let remaining = this.complete ? 0 : Infinity
    for (const c of this.cursors) remaining = Math.min(remaining, c.remaining.length + this.graph.minimum[c.next])
    this.normalized = Math.max(this.normalized, this.graph.min - 1 - remaining)
    return true
  }
}

// A route may resolve several kana at once. Keep the previous confirmed boundary for every skipped position.
export function readingOffsets(graph: RomanGraph, display: string) {
  const input = new RomanInput(graph)
  const offsets = [0]
  let previous = 0
  for (let i = 0; i < display.length; i++) {
    if (!input.push(display[i])) break
    const confirmed = input.readingProgress
    while (offsets.length < confirmed) offsets.push(previous)
    if (offsets.length === confirmed) {
      previous = i+1
      offsets.push(previous)
    }
  }
  return offsets
}
