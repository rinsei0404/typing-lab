import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { performance } from 'node:perf_hooks'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const compiled = await build({
  stdin: { contents: ['roman', 'metrics', 'play', 'words', 'analysis', 'backup', 'db', 'types', 'replay']
    .map(m => "export * from './src/" + m + "'").join('\n'), resolveDir: process.cwd() },
  write: false, bundle: true, platform: 'node', format: 'esm'
})
const temp = await mkdtemp(join(tmpdir(), 'typing-lab-test-'))
const bundle = join(temp, 'core.mjs')
await writeFile(bundle, compiled.outputFiles[0].text)
test.after(() => rm(temp, { recursive: true, force: true }))
const {
  compileRoman, RomanInput, score, internalRate, stats, Recorder, randomSet, prepareDeck, sampleDeck, createAnalysis,
  parseBackup, csv, defaults, fastestFor, better, replay, collectComparison, comparisonRequest, positionKey,
  measured, timingBand, timingDefaults, validTiming
} = await import(pathToFileURL(bundle))
const graph = word => compileRoman(word)
function type(word, input, preferences) {
  const r = new RomanInput(compileRoman(word, preferences))
  for (const key of input) assert.equal(r.push(key), true, `${word}: ${input}, ${key} after ${r.path}`)
  assert.equal(r.complete, true, word + ': ' + input)
  return r
}
test('複数経路と優先表示、入力中の切替とミス後の位置', () => {
  for (const [w, forms] of Object.entries({ し: ['si', 'shi', 'ci'], ち: ['ti', 'chi'], つ: ['tu', 'tsu'],
    ふ: ['hu', 'fu'], しゃ: ['sya', 'sha', 'silya', 'shixya'], ディ: ['dhi', 'dexi'], 'ｺｰﾋｰ': ['ko-hi-', 'co-hi-'] })) {
    for (const spelling of forms) type(w, spelling)
  }
  const r = new RomanInput(compileRoman('しゃちつ', { しゃ: 'sha', ち: 'chi' }))
  assert.equal(r.display, 'shachitu')
  assert.deepEqual(r.candidates, ['s', 'c'])
  assert.equal(r.push('s'), true)
  assert.equal(r.push('x'), false)
  assert.equal(r.path, 's')
  assert.equal(r.push('y'), true)
  assert.equal(r.display, 'syachitu')
})
test('撥音・促音・境界の入力', () => {
  for (const [w, forms] of Object.entries({
    かんぱい: ['kanpai', 'kannpai', 'kaxnpai'],
    かんい: ['kanni', 'kaxni', "kan'i"],
    かんや: ['kannya', 'kaxnya'],
    かんに: ['kannni', 'kaxnni'],
    んん: ['nnnn', 'nxn', 'xnxn'],
    かん: ['kann', 'kaxn', "kan'"],
    まっちゃ: ['mattya', 'maccha', 'maccya', 'maxtutya', 'maltucha', 'maltutilya'],
    きって: ['kitte', 'kixtute', 'kiltute', 'kixtsute', 'kiltsute'],
    'んっしゃ': ['nssya', 'nnssha', 'xnssya', 'nxtusya'],
    'ん。': ['n.', 'nn.', 'xn.']
  })) for (const spelling of forms) type(w, spelling)
  const r = new RomanInput(graph('んあ'))
  assert.equal(r.push('n'), true)
  assert.equal(r.push('a'), false)
  assert.equal(r.push('n'), true)
  assert.equal(r.push('a'), true)
  assert.equal(r.complete, true)
  const final = new RomanInput(graph('ん'))
  final.push('n')
  assert.equal(final.complete, false)
})
test('最短経路は表示優先設定から独立しランダム出題の重複と問題不足を防止', () => {
  for (const [word, expected] of Object.entries({ し: 2, つ: 2, しゃ: 3, きって: 5, まっちゃ: 6, かんぱい: 6, かんい: 5, 'んっしゃ': 5, かん: 4 })) {
    const g = compileRoman(word, { し: 'shi', しゃ: 'sha', ん: 'xn', っ: 'ltsu' })
    assert.equal(g.min, expected, word)
    const lengths = node => node === g.edges.length - 1 ? [0] : g.edges[node].flatMap(e => lengths(e.next).map(n => n + e.keys.length))
    assert.equal(Math.min(...lengths(0)), expected, word)
  }
  const deck = prepareDeck(sampleDeck, {})
  const set = randomSet(deck, () => .25)
  assert.equal(new Set(set.map(x => x.word.id)).size, set.length)
  assert(set.reduce((a, p) => a + p.word.min, 0) >= 300)
  assert(set.slice(0, -1).reduce((a, p) => a + p.word.min, 0) < 300)
  assert.throws(() => randomSet(deck.slice(0, 1)), /300/)
  const duplicate = prepareDeck({ version: 'x', words: [{ text: 'A', reading: 'あ' }, { text: 'A', reading: 'い' }] }, {})
  assert.equal(duplicate.length, 1)
})
test('指標の式、かさ増し耐性と欠損', () => {
  const a = score(300, 300, 10, 60_000)
  const b = score(300, 420, 10, 60_000)
  assert.equal(a.score, 300 * (300 / 310) ** 3)
  assert.equal(a.score, b.score)
  assert.equal(a.nAccuracy, b.nAccuracy)
  assert.equal(a.nwpm, b.nwpm)
  assert.equal(b.wpm, 420)
  assert.equal(b.accuracy, 420 / 430)
  assert.equal(internalRate(4, 100, 400), 600)
  assert.equal(internalRate(2, 100, 100), null)
  assert.equal(internalRate(1, 100, 200), null)
  assert.equal(score(0, 0, 0, null).score, null)
  assert.deepEqual(stats([100, 200, 300, null]), { count: 3, avg: 200, median: 200, p90: 280, sd: Math.sqrt(20_000 / 3), min: 100, max: 300 })
})
function fixture() {
  let now = 0
  const deck = prepareDeck({ version: 'test', words: [{ text: '一', reading: 'abca' }, { text: '二', reading: 'bcab' }] }, {})
  const r = new Recorder('fixture', 1, 0, defaults, deck, { now: () => now, show() {} })
  r.begin()
  const emit = (time, type, key, extras = {}) => {
    now = time
    return r.capture(type, { time, handledAt: time, key, code: 'Key' + key.toUpperCase(),
      composing: false, shift: false, ctrl: false, alt: false, meta: false, repeat: false, ...extras })
  }
  const tap = (t, key) => { emit(t, 'keydown', key); emit(t + 20, 'keyup', key) }
  tap(10, 'x')
  emit(50, 'keydown', 'a')
  emit(75, 'keydown', 'a', { repeat: true })
  tap(110, 'b')
  emit(150, 'keyup', 'a')
  tap(170, 'v')
  tap(210, 'c')
  const last = emit(410, 'keydown', 'a')
  const cross = emit(430, 'keyup', 'a')
  tap(470, 'b')
  tap(550, 'c')
  r.stop('escape', 850)
  return { play: r.finish(), last, cross }
}
test('イベント列・自動リピート・進行・キー解放の境界と中断', () => {
  const { play, last, cross } = fixture()
  assert.equal(last.order, 0)
  assert.equal(cross.order, 1)
  assert.equal(cross.downId, last.id)
  assert.equal(play.session.status, 'interrupted')
  assert.equal(play.session.elapsed, 550)
  assert.equal(play.session.n, 4)
  assert.equal(play.session.k, 6)
  assert.equal(play.session.m, 2)
  assert.equal(play.results[0].firstAt, 10)
  assert.equal(play.results[0].firstCorrectAt, 50)
  assert.equal(play.results[0].rkpm, 500)
  assert.equal(play.results[1].complete, false)
  assert.equal(play.events.filter(e => e.judgment === 'repeat').length, 1)
  assert.deepEqual(play.events.map(e => e.seq), Array.from({ length: play.events.length }, (_, i) => i))
})
test('N-gram の期待値、ワード境界、ミス分離、押下とロールオーバー', () => {
  const { play } = fixture()
  const all = createAnalysis()
  const clean = createAnalysis('clean')
  const missed = createAnalysis('missed')
  for (const x of [all, clean, missed]) x.add(play)
  const report = all.finish()
  const bc = report.grams.find(g => g.gram === 'bc')
  assert.equal(bc.count, 2)
  assert.equal(bc.avg, 90)
  assert.equal(bc.median, 90)
  assert.equal(bc.sd, 10)
  assert.equal(bc.p90, 98)
  assert.equal(bc.missRate, .5)
  assert.equal(report.grams.find(g => g.gram === 'ab').count, 1)
  const longer = report.grams.find(g => g.gram === 'abca')
  assert.equal(longer.avg, 360)
  assert.equal(longer.interval, 120)
  assert.equal(report.grams.find(g => g.gram === 'ca').loss, 90)
  assert.equal(clean.finish().grams.find(g => g.gram === 'bc').avg, 80)
  assert.equal(missed.finish().grams.find(g => g.gram === 'bc').avg, 100)
  const a = report.keys.find(k => k.key === 'a')
  assert.equal(a.hold, 60)
  assert.equal(a.roll, .5)
  assert.equal(a.misses, 1)
  assert.equal(a.missRate, 1 / 3)
  assert.equal(report.words[0].intervals.length, 3)
})
test('バックアップのラウンドトリップ、型・バージョン・重複の検証', () => {
  const { play } = fixture()
  const backup = { format: 'typing-lab', version: 1, plays: [play] }
  assert.deepEqual(parseBackup(JSON.stringify(backup)), [play])
  assert.throws(() => parseBackup(JSON.stringify({ ...backup, version: 2 })), /v1/)
  assert.throws(() => parseBackup(JSON.stringify({ ...backup, plays: [play, play] })), /重複/)
  const broken = structuredClone(backup)
  broken.plays[0].events[0].order = 3
  assert.throws(() => parseBackup(JSON.stringify(broken)), /参照/)
  assert.equal(csv([{ text: '=1+2', ms: null }]), '\uFEFF"text","ms"\r\n"\'=1+2",""')
})
test('最速完了時間の比較では同一試行のミスを使用', () => {
  const { play } = fixture()
  const fastest = fastestFor(play.results[0], '1')
  assert.equal(fastest.elapsed, 410)
  assert.equal(fastest.m, 2)
  assert.equal(fastestFor(play.results[1], '1'), null)
  assert.equal(better({ ...fastest, m: 1 }, fastest), true)
  assert.equal(better({ ...fastest, elapsed: fastest.elapsed + 1, m: 0 }, fastest), false)
})
test('合成ログ約40万件を統計化し、出現回数が保持される', t => {
  const { play } = fixture()
  const volume = 25_000
  const analysis = createAnalysis()
  const since = performance.now()
  for (let i = 0; i < volume; i++) analysis.add(play)
  const finished = analysis.finish()
  assert.equal(finished.grams.find(g => g.gram === 'bc').count, volume * 2)
  t.diagnostic(`${play.events.length * volume} events in ${(performance.now() - since).toFixed(1)} ms`)
})


test('v0.2: ワード単体と累積、色分け用の時間、ミスと押下の対応', () => {
  const { play } = fixture()
  const report = replay(play)
  assert.deepEqual(report.words[0].perWord, score(4, 4, 2, 410))
  assert.deepEqual(report.words[0].perWord, report.words[0].cumulative)
  assert.equal(report.words[0].keys[0].interval, null)
  assert.equal(report.words[0].keys[0].misses[0].key, 'x')
  assert.equal(report.words[0].keys[1].rollover, true)
  assert.equal(report.words[0].keys[0].hold, 100)
  assert.equal(report.words[0].keys[3].hold, 20)
  assert.equal(report.words[1].cumulative, null)
  assert.equal(report.summary.median, 90)
  assert.equal(report.summary.p90, 170)
  assert(Math.abs(report.p95 - 185) < 1e-9)
  assert.equal(report.firstTotal, 70)
  assert.equal(report.firstShare, 70 / 550)
  assert.equal(report.missLoss, 10)
  assert.equal(report.stallLoss, 110)
  assert.equal(report.stalls[0].key.previous + report.stalls[0].key.key, 'ca')
  assert.equal(report.noMisses, null)
})

test('v0.2: 累積値はワード境界、反実仮想の T と M を検算', () => {
  const { play } = fixture()
  Object.assign(play.results[1], { complete: true, n: 4 })
  Object.assign(play.session, { status: 'complete', n: 8 })
  const report = replay(play)
  const second = report.words[1]
  assert.deepEqual(second.cumulative, score(8, 6, 2, 550))
  assert.deepEqual(second.perWord, score(4, 2, 0, 140))
  assert.notEqual(second.perWord.score, second.cumulative.score)
  assert.equal(report.noMisses, score(8, 6, 0, 540).score)
  assert.equal(report.noStalls, score(8, 6, 2, 440).score)
})

test('v0.2: 過去比較は時系列とワード位置を厳密に絞り込み、3計測から表示', () => {
  const { play } = fixture()
  const now = { ...play, session: { ...play.session, date: 10 } }
  const comparisons = collectComparison(comparisonRequest(now, replay(now).words))
  comparisons.add(now)
  comparisons.add({ ...play, session: { ...play.session, date: 11 } })
  assert.equal(comparisons.finish().plays, 0)
  comparisons.add(play)
  assert.equal(measured(comparisons.finish().bigrams.get('bc')), null)
  comparisons.add(play)
  comparisons.add({ ...play, session: { ...play.session, scoreVersion: 'other', date: 2 } })
  const snapshot = comparisons.finish()
  assert.equal(snapshot.plays, 3)
  assert.equal(measured(snapshot.all).median, 90)
  assert.deepEqual(measured(snapshot.bigrams.get('bc')), { count: 6, average: 90, median: 90 })
  assert.deepEqual(measured(snapshot.positions.get(positionKey(play.results[0].wordId, 2, 'bc'))), { count: 3, average: 100, median: 100 })
  assert.equal(snapshot.bestScores.get(play.results[0].wordId), score(4, 4, 2, 410).score)
  assert.equal(snapshot.bestScores.has(play.results[1].wordId), false)
})

test('v0.2: 閾値の境界と設定検証、v0.1 の設定オブジェクトはそのまま復元', () => {
  assert.equal(validTiming(timingDefaults), true)
  assert.equal(validTiming({ ...timingDefaults, slower: 1.25 }), false)
  assert.equal(validTiming({ ...timingDefaults, colors: { ...timingDefaults.colors, fast: 'red' } }), false)
  for (const [ms, band] of [[70, 'fast'], [71, 'normal'], [149, 'normal'], [150, 'slow'], [250, 'slower'], [400, 'stall']]) {
    assert.equal(timingBand(ms, 100, timingDefaults), band)
  }
  assert.equal(timingBand(100, 0, timingDefaults), 'unknown')
  const { play } = fixture()
  const old = { ...play, session: { ...play.session, gameVersion: '0.1.0', settings: { theme: 'light', sound: false, preferences: {} } } }
  const restored = parseBackup(JSON.stringify({ format: 'typing-lab', version: 1, plays: [old] }))
  assert.deepEqual(restored, [old])
})
