import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { performance } from 'node:perf_hooks'
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { localCloudDatabase } from './cloud-postgres.mjs'

const compiled = await build({
  stdin: { contents: ['roman', 'metrics', 'play', 'words', 'analysis', 'backup', 'db', 'types', 'replay', 'practice', 'practice-report', 'pace', 'stability',
    'motion', 'playback', 'occurrences', 'cloud-format', 'completion', 'sync-types', 'ghost']
    .map(m => "export * from './src/" + m + "'").join('\n'), resolveDir: process.cwd() },
  write: false, bundle: true, platform: 'node', format: 'esm'
})
const temp = await mkdtemp(join(tmpdir(), 'typing-lab-test-'))
const bundle = join(temp, 'core.mjs')
await writeFile(bundle, compiled.outputFiles[0].text)
test.after(() => rm(temp, { recursive: true, force: true }))
const {
  compileRoman, RomanInput, score, internalRate, stats, Recorder, randomSet, prepareDeck, defaultDecks, prepareDecks,
  defaultQuestions, filterDeck, validQuestions, createAnalysis,
  parseBackup, csv, defaults, fastestFor, better, replay, collectComparison, comparisonRequest, positionKey,
  measured, timingBand, timingDefaults, validTiming, adjustedTime, createPracticeIndex, routeFor, searchPractice,
  practiceSet, practiceReport, weaknessReport, competitionCounts, activePaceTime, paceGaps, paceReport,
  createStability, distribution, stallStats, createContext, BACKUP_VERSION, wordPace, makePlayback, loopTime, after, jump,
  buildMotion, createRollover, transition, concurrency, speedSeries, createOccurrences, prepareCloudPlay, decodeCloudPlay, cloudId, logLimit,
  createCompletion, eligibleForAuto, retryState, syncDefaults, extractGhost, ghostPrompts, ghostCode, ghostEligible,
  raceClock, validateGhost, validateSharedGhost, compareScore, matchOutcome, singlePlayBackup, isMeasuredMode,
  wordRaceClock, readingOffsets, roundResult, roundSummary, raceSettingsFrom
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
  const deck = prepareDecks(defaultDecks, {})
  assert.equal(deck.length, 400)
  assert.equal(new Set(deck.map(p => p.word.text)).size, 400)
  for (const mode of defaultQuestions.modes) assert.equal(filterDeck(deck, { modes: [mode], length: null }).length, 100)
  assert.equal(Math.max(...defaultDecks.long.words.map(w => Array.from(w.reading.normalize('NFKC')).length)), 140)
  for (const prompt of deck) type(prompt.word.reading, prompt.graph.display[0])
  const set = randomSet(deck, () => .25)
  assert.equal(new Set(set.map(x => x.word.id)).size, set.length)
  assert(set.reduce((a, p) => a + p.word.min, 0) >= 300)
  assert(set.slice(0, -1).reduce((a, p) => a + p.word.min, 0) < 300)
  assert.throws(() => randomSet(deck.slice(0, 1)), /300/)
  const duplicate = prepareDeck({ version: 'x', words: [{ text: 'A', reading: 'あ' }, { text: 'A', reading: 'い' }] }, {})
  assert.equal(duplicate.length, 1)
})

test('複数出題モード、表示長の境界、空の出題条件と保存用の検証', () => {
  const make = (mode, list) => prepareDeck({ version: 'test', words: list.map(([text, reading]) => ({ text, reading })) }, {}, mode)
  const deck = [
    ...make('words', [['単語', 'たんご'], ['共通', 'きょうつう']]),
    ...make('simple', [['窓を開ける。', 'まどをあける。'], ['共通', 'きょうつう'], ['字😀、', 'じ、']]),
    ...make('long', [['前を向く。', 'まえをむく。']])
  ]
  assert.equal(filterDeck(deck, { modes: ['words', 'simple'], length: null }).length, 4)
  assert.deepEqual(filterDeck(deck, { modes: ['simple'], length: { min: 3, max: 6 } }).map(p => p.word.text), ['窓を開ける。', '字😀、'])
  const filter = { modes: ['simple'], length: { min: 6, max: 6 } }
  const pool = filterDeck(deck, filter)
  assert.equal(pool.length, 1)
  assert.throws(() => randomSet(pool), /300/)
  assert.equal(validQuestions({ modes: [], length: null }), false)
  assert.equal(validQuestions({ modes: ['simple'], length: { min: 7, max: 6 } }), false)
  let time = 0
  const plan = { targets: ['ma'], style: 'focus', count: 1, density: 100 }
  const r = new Recorder('question-snapshot', 1, 0, defaults, pool, { now: () => time, show() {} }, plan, filter)
  r.begin()
  for (const key of pool[0].graph.display[0]) {
    const input = { key, code: key, time: time += 100, handledAt: time, shift: false,
      alt: false, ctrl: false, meta: false, composing: false, repeat: false }
    r.capture('keydown', input)
    r.capture('keyup', input)
  }
  const play = r.finish()
  assert.deepEqual(play.session.questions, filter)
  assert.deepEqual(parseBackup(JSON.stringify({ format: 'typing-lab', version: BACKUP_VERSION, plays: [play] })), [play])
  play.session.questions = { modes: ['words'], length: null }
  assert.throws(() => parseBackup(JSON.stringify({ format: 'typing-lab', version: BACKUP_VERSION, plays: [play] })), /参照/)
})
test('指標の式、かさ増し耐性と欠損', () => {
  const adjusted = { steps: 280, ms: 56_000, misses: 10 }
  const a = score(300, 300, 10, 60_000, adjusted)
  const b = score(300, 420, 10, 60_000, adjusted)
  assert.equal(a.anwpm, 300)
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
  assert.equal(score(1, 1, 0, 200, { steps: 0, ms: 0, misses: 0 }).anwpm, null)
  assert.equal(score(2, 2, 0, 200, { steps: 1, ms: 0, misses: 0 }).score, null)
  assert.deepEqual(stats([100, 200, 300, null]), { count: 3, avg: 200, median: 200, p90: 280, sd: Math.sqrt(20_000 / 3), min: 100, max: 300 })
})

test('共有ゴーストの時刻の丸めを復元し、生の打鍵順序と範囲は厳密に検証する', () => {
  const original = extractGhost(ghostFixture('words'))
  const rounded = structuredClone(original)
  const rounding = 4.36557456851006e-11
  rounded.words[0].firstAttemptAt += rounding
  rounded.words[0].lastCorrectAt -= rounding
  rounded.words[1].displayAt -= rounding
  rounded.words.at(-1).lastCorrectAt -= rounding
  rounded.elapsed += rounding

  assert.throws(() => validateGhost(rounded), /形式/)
  assert.deepEqual(validateSharedGhost(rounded), original)

  const corruptions = [
    ghost => { ghost.words[0].displayAt = rounding },
    ghost => { ghost.words[0].firstAttemptAt += 0.001 },
    ghost => { ghost.words[1].displayAt -= 0.001 },
    ghost => { ghost.words[0].progress.reverse() },
    ghost => { ghost.words[0].misses[0] = -rounding },
    ghost => { ghost.elapsed += 0.001 }
  ]
  for (const corrupt of corruptions) {
    const invalid = structuredClone(rounded)
    corrupt(invalid)
    assert.throws(() => validateSharedGhost(invalid), /形式/)
  }
})

function ghostFixture(discipline, opponent = undefined, legacy = undefined) {
  const count = competitionCounts[discipline]
  const prompts = opponent ? ghostPrompts(opponent.data, { 'し': 'shi' }) :
    (legacy?.prepareDeck ?? prepareDeck)((legacy?.defaultDecks ?? defaultDecks)[discipline], {}, discipline).slice(0, count)
  const mode = opponent ? 'ghost' : 'competition'
  const questions = { modes: [discipline], length: null }
  const rules = { mode, discipline, goal: { unit: 'questions', value: count }, paceTarget: null,
    sources: [{ mode: discipline, version: prompts[0].word.version, standard: !opponent }] }
  let time = legacy ? 86012647.11234215 : 2000.25
  const r = new (legacy?.Recorder ?? Recorder)('ghost-test-' + (legacy?.GAME_VERSION ?? '') + mode, 1700000000000, 0,
    legacy?.defaults ?? defaults, prompts,
    { now: () => time, show() {} }, null, questions, rules)
  function tap(key, delay) {
    time += delay + (legacy ? 0.0137281 : 0)
    const input = { key, code: 'Key:' + key, time, handledAt: time,
      composing: false, shift: false, ctrl: false, alt: false, meta: false, repeat: false }
    r.capture('keydown', input)
    r.capture('keyup', input)
  }
  r.begin()
  for (const [index, prompt] of prompts.entries()) {
    tap('@', index === 0 ? 1200.5 : 80)
    for (const [i, key] of [...prompt.graph.display[0]].entries()) tap(key, i === 1 ? 520 : 75.125)
  }
  return r.finish()
}

test('競技4種目のゴーストスナップショット、初打鍵ミス、停滞、レース全体時刻', t => {
  for (const mode of Object.keys(competitionCounts)) {
    const play = ghostFixture(mode)
    assert.equal(play.session.status, 'complete')
    assert.ok(ghostEligible(play.session))
    const ghost = extractGhost(play)
    assert.equal(ghost.discipline, mode)
    assert.equal(ghost.score, play.session.score)
    assert.equal(ghost.words.length, competitionCounts[mode])
    assert.deepEqual(ghostPrompts(ghost).map(p => p.word.id), play.words.map(w => w.id))
    const archived = structuredClone(ghost)
    archived.words[0].version = 'past-deck'
    archived.words[0].text = '保存当時の問題'
    const [oldPrompt] = ghostPrompts(validateGhost(archived))
    assert.equal(oldPrompt.word.version, 'past-deck')
    assert.equal(oldPrompt.word.text, '保存当時の問題')
    assert.equal(oldPrompt.word.reading, ghost.words[0].reading)
    assert.equal(ghost.words[0].firstAttemptAt, 1200.5)
    assert.deepEqual(ghost.words[0].misses, [1200.5])
    assert.equal(ghost.words[0].progress[0][0], 1275.625)
    assert.equal(ghost.words[0].progress[1][0], 1795.625)
    assert.equal(ghost.words.at(-1).lastCorrectAt, play.session.elapsed)
    const packedBytes = Buffer.byteLength(JSON.stringify(ghost))
    const sample = raceClock(ghost)
    const start = performance.now()
    for (let i = 0; i <= 2500; i++) sample(ghost.elapsed * i / 2500)
    t.diagnostic(mode + ': ' + packedBytes + ' B JSON, 2501 clock samples in ' + (performance.now() - start).toFixed(2) + ' ms')
    const clock = raceClock(ghost)
    assert.equal(clock(1200).missed, false)
    assert.equal(clock(1210).missed, true)
    assert.equal(clock(1300).total, clock(1500).total)
    assert.equal(clock(ghost.words[0].lastCorrectAt).order, 1)
    assert.equal(clock(ghost.elapsed).total, 1)
    assert.equal(clock(ghost.elapsed).score, ghost.score)
    const bad = structuredClone(ghost)
    bad.words[0].misses = [{ time: 1200.5, key: '@' }]
    assert.throws(() => validateGhost(bad), /形式/)
    assert.equal(Object.hasOwn(ghost, 'events'), false)
    assert.equal(Object.hasOwn(ghost.words[0], 'path'), false)
    for (const invalidMode of ['ghost', 'custom', 'practice'])
      assert.equal(ghostEligible({ ...play.session, mode: invalidMode }), false)
  }
})


test('ワード単位の時計は出題ごとにリセットし、初打鍵・ミス・停滞・末尾の状態を保つ', () => {
  const { words } = extractGhost(ghostFixture('long'))
  const [first, second] = words
  const clock = wordRaceClock(first)
  assert.deepEqual(clock(0), { reading:0,finished:false,missed:false })
  assert.deepEqual(clock(1200), { reading:0,finished:false,missed:false })
  assert.deepEqual(clock(1200.5), { reading:0,finished:false,missed:true })
  assert.equal(clock(first.progress[0][0]).reading, first.progress[0][1])
  assert.equal(clock(first.progress[1][0]-1).reading, first.progress[0][1])
  assert.equal(clock(first.lastCorrectAt).finished, true)
  assert.deepEqual(clock(first.lastCorrectAt+100000), { reading:first.units,finished:true,missed:false })

  const reset = wordRaceClock(second)
  assert.ok(second.displayAt > 1000)
  assert.deepEqual(reset(0), { reading:0,finished:false,missed:false })
  assert.equal(reset(second.firstAttemptAt-second.displayAt-0.001).missed, false)
  assert.equal(reset(second.firstAttemptAt-second.displayAt).missed, true)
  assert.equal(reset(second.lastCorrectAt-second.displayAt).reading, second.units)
  const cumulative = raceClock(extractGhost(ghostFixture('long')))
  assert.equal(cumulative(200).order,0)
  assert.equal(cumulative(first.lastCorrectAt).order,1)
})

test('別のローマ字入力経路でも、確定した読みの位置だけを表示中の経路へ写す', t => {
  const graph = compileRoman('しちつ')
  assert.deepEqual(readingOffsets(graph,'sititu'),[0,2,4,6])
  assert.deepEqual(readingOffsets(graph,'shichitsu'),[0,3,6,9])
  const combined = compileRoman('しゃ')
  assert.deepEqual(readingOffsets(combined,'sha'),[0,0,3])
  assert.deepEqual(readingOffsets(combined,'silya'),[0,2,5])
  const deck = prepareDeck(defaultDecks.long,{},'long')
  const longest = deck.reduce((longest,prompt)=>prompt.graph.display[0].length > longest.graph.display[0].length ? prompt : longest)
  const spelling = longest.graph.display[0]
  const at = performance.now()
  for (let i=0; i<100; i++) assert.equal(readingOffsets(longest.graph,spelling).at(-1),spelling.length)
  t.diagnostic(spelling.length + ' letters projected 100 times in ' + (performance.now()-at).toFixed(1) + ' ms')
})

test('ラウンドの時間差と丸め、連勝・連敗、総合Scoreの独立性', () => {
  const ghost = extractGhost(ghostFixture('long'))
  const word = { ...ghost.words[0], displayAt:250.125, lastCorrectAt:1250.525 }
  const round = ms => roundResult({ complete:true, displayAt:1.5, lastCorrectAt:1.5+ms },word)
  const win = round(998.51), draw = round(1000.49), loss = round(1000.51)
  assert.deepEqual(win,{ own:999,rival:1000,gap:-1,outcome:'win' })
  assert.deepEqual(draw,{ own:1000,rival:1000,gap:0,outcome:'draw' })
  assert.deepEqual(loss,{ own:1001,rival:1000,gap:1,outcome:'loss' })
  assert.equal(roundResult({ complete:false, displayAt:0,lastCorrectAt:600 },word),null)
  assert.deepEqual(roundSummary([win,win,draw,loss,loss,win,null]),{ win:3,loss:2,draw:1,streak:1,maxWin:2,maxLoss:2 })
  assert.equal(roundSummary([win,win,draw]).streak,0)
  const play = ghostFixture('long')
  assert.equal(matchOutcome({...play.session,score:ghost.score-1},ghost),'loss')
  assert.equal(roundSummary([win,win]).win,2)
  assert.equal(raceSettingsFrom(defaults).mode,'word')
  assert.deepEqual(raceSettingsFrom({...defaults,ghostDetails:false}),
    { mode:'word',cursor:false,underline:false,miss:false,rounds:false,bars:true })
})

test('同じ読みの別経路とScore丸め、棄権・対戦専用バックアップ', () => {
  const short = new RomanInput(compileRoman('しん'))
  const long = new RomanInput(compileRoman('しん', { 'し': 'shi' }))
  assert.equal(short.push('s'), true)
  assert.equal(long.push('s'), true)
  assert.equal(long.push('h'), true)
  assert.equal(short.readingProgress, long.readingProgress)
  assert.equal(short.push('i'), true)
  assert.equal(long.push('i'), true)
  assert.equal(short.readingProgress, 1)
  assert.equal(short.readingProgress, long.readingProgress)
  assert.equal(compareScore(100.002, 100.004), 0)
  assert.equal(compareScore(100.002, 100.006), -1)
  assert.equal(compareScore(null, 100.006), null)
  assert.equal(ghostCode('  k7mx-92rt-w4pn  '), 'K7MX92RTW4PN')
  assert.equal(ghostCode('k7mx-02rt-w4pn'), null)
  const original = ghostFixture('long')
  const opponent = { id: 'local:' + original.session.id, name: 'テスト', origin: 'local', data: extractGhost(original) }
  const race = ghostFixture('long', opponent)
  race.opponent = opponent
  race.session.ghost = { id: opponent.id, name: opponent.name, origin: opponent.origin,
    rivalScore: opponent.data.score, outcome: matchOutcome(race.session, opponent.data) }
  assert.equal(matchOutcome({ ...race.session, status: 'interrupted' }, opponent.data), 'forfeit')
  assert.equal(matchOutcome({ ...race.session, score: null }, opponent.data), 'unscored')
  assert.equal(matchOutcome({ ...race.session, score: opponent.data.score + 1, elapsed: opponent.data.elapsed + 100 }, opponent.data), 'win')
  assert.equal(isMeasuredMode(race.session.mode), false)
  assert.equal(eligibleForAuto(race.session, { ...syncDefaults, autoSave: true }), false)
  const json = singlePlayBackup(race)
  assert.deepEqual(JSON.parse(json).plays, [])
  assert.deepEqual(parseBackup(json), [race])
  for (const raceMode of ['word','cumulative']) {
    race.session.ghost.raceMode = raceMode
    const [restored] = parseBackup(singlePlayBackup(race))
    assert.equal(restored.session.ghost.raceMode,raceMode)
    assert.equal(restored.session.score,race.session.score)
    assert.equal(restored.session.anwpm,race.session.anwpm)
    assert.equal(restored.session.nAccuracy,race.session.nAccuracy)
  }
  const forgedMode = JSON.parse(json)
  forgedMode.ghostPlays[0].session.ghost.raceMode = 'unexpected'
  assert.throws(() => parseBackup(JSON.stringify(forgedMode)), /形式/)
  const tampered = JSON.parse(json)
  tampered.ghostPlays[0].session.ghost.outcome = 'forfeit'
  assert.throws(() => parseBackup(JSON.stringify(tampered)), /形式/)
})


async function legacyGhostSource(revision, modules = ['play','words','types','cloud-format']) {
  const git = promisify(execFile)
  const { outputFiles } = await build({ stdin: { contents: modules.map(m => "export * from './src/" + m + "'").join('\n') },
    write: false, bundle: true, platform: 'node', format: 'esm',
    plugins: [{ name: 'release-commit', setup(builder) {
      builder.onResolve({ filter: /^\./ }, ({ path, importer }) => {
        const location = posix.join(posix.dirname(importer || 'entry.ts'),path)
        return { path: posix.extname(location) ? location : location + '.ts', namespace: 'release' }
      })
      builder.onLoad({ filter: /.*/, namespace: 'release' }, async ({ path }) => ({
        contents: (await git('git',['show',revision + ':' + path], { maxBuffer: 2 * 1024 * 1024 })).stdout,
        loader: path.endsWith('.json') ? 'json' : 'ts'
      }))
    }}]
  })
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
}

test('公開済みv0.6.2が生成した共有形式v1を両方の時計で再生', {
  skip: process.env.TYPING_LAB_TEST_RELEASE_HISTORY !== '1'
}, async () => {
  const previous = await legacyGhostSource('dbe4d0b',['play','words','types','ghost'])
  const old = ghostFixture('long',undefined,previous)
  assert.equal(old.session.gameVersion,'0.6.2')
  const snapshot = previous.extractGhost(old)
  const decoded = validateGhost(JSON.parse(JSON.stringify(snapshot)))
  assert.deepEqual(decoded,snapshot)
  const originalClock = previous.raceClock(snapshot)
  const maintainedClock = raceClock(decoded)
  for (const word of decoded.words) {
    const original = originalClock(word.firstAttemptAt)
    const maintained = maintainedClock(word.firstAttemptAt)
    assert.equal(original.order,maintained.order)
    assert.equal(original.total,maintained.total)
    const restarted = wordRaceClock(word)
    assert.equal(restarted(0).reading,0)
    assert.equal(restarted(word.lastCorrectAt-word.displayAt).reading,word.units)
  }
})

test('PostgreSQLのゴースト発行・認証・権限・期限・解除・元記録削除・取得制限', async t => {
  const db = await localCloudDatabase()
  t.after(() => db.close())
  for (const file of ['202612020002_typing_lab_sync.sql','202612020003_typing_lab_ghosts.sql'])
    await db.exec(await readFile(new URL('../supabase/migrations/' + file,import.meta.url),'utf8'))
  const owner = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
  const reader = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
  const unconfirmed = 'cccccccc-cccc-4ccc-cccc-cccccccccccc'
  const value = async (sql,args) => Object.values((await db.query(sql,args)).rows[0] ?? {})[0]
  const actor = async (role, id = '') => {
    await db.exec('reset role; set role ' + role)
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id])
  }
  await db.query('insert into auth.users values ($1,now()),($2,now()),($3,null)',[owner,reader,unconfirmed])
  const source = ghostFixture('long')
  const data = extractGhost(source)
  const { id,metadata,file } = await prepareCloudPlay(source)
  const hash = metadata.manifest.raw_sha256
  const timings = data.words.map(({progress,misses}) => ({progress,misses}))
  const issue = (ttl,digest = hash,payload = timings) =>
    value('select public.typing_lab_ghost_issue($1,$2,$3,$4)',[id,digest,ttl,JSON.stringify(payload)])
  const list = () => value('select public.typing_lab_ghost_list()')
  const fetch = (code, download = false) => value('select public.typing_lab_ghost_fetch($1,$2)',[code,download])
  const revoke = id => db.query('select public.typing_lab_ghost_revoke($1)',[id])

  await actor('anon')
  await assert.rejects(issue('7d'), /permission denied/)
  await assert.rejects(fetch('K7MX92RTW4PN',true), /permission denied/)
  await actor('authenticated', unconfirmed)
  await assert.rejects(issue('7d'), /confirmed account required/)
  await assert.rejects(fetch('K7MX92RTW4PN'), /confirmed account required/)
  await actor('authenticated', owner)
  await db.query('select public.typing_lab_cloud_consent(true)')
  await db.query("select public.typing_lab_set_profile('試験用の表示名')")
  assert.equal(await value('select public.typing_lab_prepare_play($1,$2,$3,$4,$5)',[id,...[
    metadata.session,metadata.words,metadata.results,metadata.manifest].map(x => JSON.stringify(x))]),'pending')
  assert.deepEqual(await issue('7d'),{error:'source-unavailable'})
  const object = owner + '/' + id + '.json.gz'
  await db.query("insert into storage.objects values ('typing-lab-logs',$1,$2,$3)",
    [object,owner,JSON.stringify({size:file.size,mimetype:'application/gzip'})])
  await db.query('select public.typing_lab_finish_play($1,$2)',[id,file.size])
  assert.deepEqual(await issue('invalid'),{error:'invalid-issue'})
  assert.deepEqual(await issue('7d','0'.repeat(64)),{error:'source-unavailable'})
  assert.deepEqual(await issue('7d',hash,[{...timings[0],key:'private'},timings[1]]),{error:'invalid-issue'})
  await db.exec('reset role')
  assert.equal(await value("select hits from public.typing_lab_ghost_rate where user_id=$1 and action='issue'",[owner]),4,
    'All four rejected RPC requests must be counted')
  await actor('authenticated',owner)
  const expired = await issue('1d')
  const revocable = await issue('7d')
  const altered = structuredClone(timings)
  altered[0].progress[1][0] += 1
  const deleted = await issue('30d',hash,altered)
  const artificial = await fetch(deleted.code,true)
  assert.equal(artificial.data.words[0].progress[1][0],altered[0].progress[1][0])
  assert.notEqual(artificial.data.words[0].progress[1][0],data.words[0].progress[1][0])
  const unlimited = await issue('forever')
  const codes = [expired,revocable,deleted,unlimited].map(x=>x.code)
  assert.equal(new Set(codes).size,4)
  assert.ok(codes.every(x=>/^[A-HJ-NP-Z2-9]{12}$/.test(x)))
  assert.equal(unlimited.summary.expiresAt,null)
  assert.ok(Date.parse(expired.summary.expiresAt)<Date.parse(revocable.summary.expiresAt))
  assert.ok(Date.parse(revocable.summary.expiresAt)<Date.parse(deleted.summary.expiresAt))
  assert.equal((await list()).length,4)

  await actor('authenticated',reader)
  assert.deepEqual(await issue('7d'),{error:'source-unavailable'})
  await assert.rejects(db.query('select * from public.typing_lab_ghost_shares'), /permission denied/)
  await assert.rejects(db.query('select * from public.typing_lab_ghost_rate'), /permission denied/)
  await assert.rejects(db.query('update public.typing_lab_ghost_shares set payload=null'), /permission denied/)
  await assert.rejects(db.query('select typing_lab_internal.ghost_code()'), /permission denied/)
  await assert.rejects(db.query('select typing_lab_internal.ghost_issue($1,$2,$3,$4,$5)',[owner,id,hash,'7d',JSON.stringify(timings)]), /permission denied/)
  assert.deepEqual(await list(),[])
  await revoke(revocable.summary.id)
  assert.equal(await value('select public.typing_lab_get_play($1)',[id]),null)
  assert.equal(await value("select count(*)::int from storage.objects where name=$1",[object]),0)
  const decorated = '  ' + revocable.code.toLowerCase().match(/.{4}/g).join('-') + '  '
  assert.deepEqual(await fetch(decorated),{summary:revocable.summary})
  assert.deepEqual(await fetch(decorated,true),{summary:revocable.summary,data})
  assert.deepEqual(await fetch(expired.code),{summary:expired.summary})
  assert.deepEqual(await fetch(deleted.code),{summary:deleted.summary})
  assert.deepEqual(await fetch('000000000000',true),{error:'unavailable'})

  if (process.env.TYPING_LAB_TEST_RELEASE_HISTORY === '1') {
    for (const [release,revision] of [['0.6.0','9725a65'],['0.6.1','92044c6']]) {
      await t.test('公開済みv' + release + 'のRecorderとgzipから再現', async () => {
        const legacy = await legacyGhostSource(revision)
        const oldPlay = ghostFixture('long',undefined,legacy)
        assert.equal(oldPlay.session.gameVersion,release)
        const [fromBackup] = parseBackup(JSON.stringify({format:'typing-lab',version:BACKUP_VERSION,plays:[oldPlay]}))
        const old = await legacy.prepareCloudPlay(oldPlay)
        const decoded = await decodeCloudPlay(old.id,old.metadata,old.file)
        const reencoded = await prepareCloudPlay(decoded)
        assert.deepEqual(reencoded.metadata.manifest,old.metadata.manifest)
        const replay = extractGhost(decoded)
        assert.deepEqual(replay,extractGhost(fromBackup))
        assert.ok(!Number.isInteger(oldPlay.session.start * 1000) && !Number.isInteger(replay.elapsed * 1000))
        const args = [old.id,...[old.metadata.session,old.metadata.words,old.metadata.results,old.metadata.manifest].map(x=>JSON.stringify(x))]
        await actor('authenticated',owner)
        assert.equal(await value('select public.typing_lab_prepare_play($1,$2,$3,$4,$5)',args),'pending')
        const name = owner + '/' + old.id + '.json.gz'
        await db.query("insert into storage.objects values ('typing-lab-logs',$1,$2,$3)",
          [name,owner,JSON.stringify({size:old.file.size,mimetype:'application/gzip'})])
        await db.query('select public.typing_lab_finish_play($1,$2)',[old.id,old.file.size])
        const oldTimings = replay.words.map(({progress,misses})=>({progress,misses}))
        const share = await value('select public.typing_lab_ghost_issue($1,$2,$3,$4)',
          [old.id,old.metadata.manifest.raw_sha256,'7d',JSON.stringify(oldTimings)])
        assert.deepEqual(await fetch(share.code,true),{summary:share.summary,data:replay})
        await revoke(share.summary.id)
        assert.equal(await value('select public.typing_lab_begin_delete($1)',[old.id]),true)
        await db.query("delete from storage.objects where name=$1",[name])
        await db.query('select public.typing_lab_finish_delete($1)',[old.id])
      })
    }
  }

  await db.exec('reset role')
  await db.query("update public.typing_lab_ghost_shares set expires_at=now()-interval '1 second' where id=$1",[expired.summary.id])
  const getExpiry = () => value('select payload is not null from public.typing_lab_ghost_shares where id=$1',[expired.summary.id])
  await actor('authenticated',reader)
  assert.deepEqual(await fetch(expired.code,true),{error:'unavailable'})
  await db.exec('reset role')
  assert.equal(await getExpiry(),true)
  const maintenance = await readFile(new URL('../supabase/maintenance/purge_expired_ghost_payloads.sql',import.meta.url),'utf8')
  assert.equal((await db.exec(maintenance)).at(-2).rows[0].purged_payloads,1)
  assert.equal((await db.exec(maintenance)).at(-2).rows[0].purged_payloads,0)
  assert.equal(await getExpiry(),false)
  assert.equal(await value('select code from public.typing_lab_ghost_shares where id=$1',[expired.summary.id]),expired.code)
  assert.equal(await value('select count(*)::int from public.typing_lab_ghost_shares where payload is not null'),3)
  await actor('authenticated',owner)
  await revoke(revocable.summary.id)
  assert.equal((await list()).length,2)
  await actor('authenticated',reader)
  assert.deepEqual(await fetch(expired.code,true),{error:'unavailable'})
  assert.deepEqual(await fetch(revocable.code,true),{error:'unavailable'})
  await actor('authenticated',owner)
  assert.equal(await value('select public.typing_lab_begin_delete($1)',[id]),true)
  assert.deepEqual(await list(),[])
  await actor('authenticated',reader)
  assert.deepEqual(await fetch(deleted.code,true),{error:'unavailable'})
  for (let i=9; i<60; i++) assert.deepEqual(await fetch('000000000000'),{error:'unavailable'})
  assert.deepEqual(await fetch(deleted.code,true),{error:'limited'})
  await actor('authenticated',owner)
  await db.query("delete from storage.objects where name=$1",[object])
  await db.query('select public.typing_lab_finish_delete($1)',[id])
  await db.exec('reset role')
  assert.equal(await value('select count(*)::int from public.typing_lab_ghost_shares'),0)
  await db.query('delete from auth.users where id=$1',[reader])
  assert.equal(await value('select count(*)::int from public.typing_lab_ghost_rate where user_id=$1',[reader]),0)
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
  assert.equal(play.results[0].firstAttemptAt, 10)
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
  assert.equal(bc.p90, null)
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
  const backup = { format: 'typing-lab', version: BACKUP_VERSION, plays: [play] }
  assert.deepEqual(parseBackup(JSON.stringify(backup)), [play])
  assert.throws(() => parseBackup(JSON.stringify({ ...backup, version: 2 })), /v3/)
  assert.throws(() => parseBackup(JSON.stringify({ ...backup, plays: [play, play] })), /重複/)
  const broken = structuredClone(backup)
  broken.plays[0].events[0].order = 3
  assert.throws(() => parseBackup(JSON.stringify(broken)), /参照/)
  assert.equal(csv([{ text: '=1+2', ms: null }]), '\uFEFF"text","ms"\r\n"\'=1+2",""')
})
test('最速完了時間の比較では同一試行のミスを使用', () => {
  const { play } = fixture()
  const fastest = fastestFor(play.results[0], '2')
  assert.equal(fastest.elapsed, 400)
  assert.equal(fastest.m, 2)
  assert.equal(fastestFor(play.results[1], '2'), null)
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
  assert.deepEqual(report.words[0].perWord, score(4, 4, 2, 410, { steps: 3, ms: 400, misses: 2 }))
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
  assert.deepEqual(second.cumulative, score(8, 6, 2, 550, { steps: 6, ms: 480, misses: 2 }))
  assert.deepEqual(second.perWord, score(4, 2, 0, 140, { steps: 3, ms: 80, misses: 0 }))
  assert.notEqual(second.perWord.score, second.cumulative.score)
  assert.equal(report.noMisses, score(8, 6, 0, null, { steps: 6, ms: 470, misses: 0 }).score)
  assert.equal(report.noStalls, score(8, 6, 2, null, { steps: 6, ms: 370, misses: 2 }).score)
})

test('v0.2: 過去比較は時系列とワード位置を厳密に絞り込み、3計測から表示', () => {
  const { play } = fixture()
  const now = { ...play, session: { ...play.session, date: 10 } }
  const comparisons = collectComparison(comparisonRequest(now, replay(now).words))
  comparisons.add(now)
  comparisons.add({ ...play, session: { ...play.session, date: 11 } })
  assert.equal(comparisons.finish().plays, 0)
  comparisons.add(play)
  comparisons.add({ ...play, session: { ...play.session, mode: 'practice', scoreVersion: null } })
  assert.equal(measured(comparisons.finish().bigrams.get('bc')), null)
  comparisons.add(play)
  comparisons.add({ ...play, session: { ...play.session, scoreVersion: 'other', date: 2 } })
  const snapshot = comparisons.finish()
  assert.equal(snapshot.plays, 3)
  assert.equal(measured(snapshot.all).median, 90)
  assert.deepEqual(measured(snapshot.bigrams.get('bc')), { count: 6, average: 90, median: 90 })
  assert.deepEqual(measured(snapshot.positions.get(positionKey(play.results[0].wordId, 2, 'bc'))), { count: 3, average: 100, median: 100 })
  assert.equal(snapshot.bestScores.get(play.results[0].wordId), score(4, 4, 2, 410, { steps: 3, ms: 400, misses: 2 }).score)
  assert.equal(snapshot.bestScores.has(play.results[1].wordId), false)
})

test('閾値の境界と設定検証、旧方式のバックアップを区別する', () => {
  assert.equal(validTiming(timingDefaults), true)
  assert.equal(validTiming({ ...timingDefaults, slower: 1.25 }), false)
  assert.equal(validTiming({ ...timingDefaults, colors: { ...timingDefaults.colors, fast: 'red' } }), false)
  for (const [ms, band] of [[70, 'fast'], [71, 'normal'], [149, 'normal'], [150, 'slow'], [250, 'slower'], [400, 'stall']]) {
    assert.equal(timingBand(ms, 100, timingDefaults), band)
  }
  assert.equal(timingBand(100, 0, timingDefaults), 'unknown')
  const { play } = fixture()
  const old = { ...play, session: { ...play.session, gameVersion: '0.1.0', settings: { theme: 'light', sound: false, preferences: {} } } }
  assert.throws(() => parseBackup(JSON.stringify({ format: 'typing-lab', version: 2, plays: [old] })), /v3/)
  assert.throws(() => parseBackup(JSON.stringify({ format: 'typing-lab', version: BACKUP_VERSION, plays: [old] })), /参照/)
})

test('1秒猶予の境界、初手ミス、対象外のキー、異なる正打鍵数', () => {
  function run(spelling, t, invalid = false) {
    let now = 0
    const deck = prepareDeck({ version: 'test', words: [{ text: 'し', reading: 'し' }] }, {})
    const r = new Recorder('score', 0, 0, defaults, deck, { now: () => now, show() {} })
    const tap = (time, key, extras = {}) => {
      now = time
      const input = { key, code: key, time, handledAt: time, shift: false, ctrl: false, alt: false,
        meta: false, composing: false, repeat: false, ...extras }
      r.capture('keydown', input)
      r.capture('keyup', input)
    }
    tap(0, 'x')
    r.begin()
    tap(50, 'Shift')
    tap(70, 's', { ctrl: true })
    tap(80, 's', { composing: true })
    tap(90, 's', { repeat: true })
    if (invalid) tap(t, 'x')
    const keys = [...spelling]
    keys.forEach((key, i) => tap(t + (invalid ? 100 : 0) + i * 150 / (keys.length - 1), key))
    return r.finish()
  }
  const early = run('si', 150)
  const boundary = run('si', 1000)
  const late = run('si', 1001)
  assert.equal(adjustedTime(early.results[0]), 150)
  assert.equal(adjustedTime(boundary.results[0]), 150)
  assert.equal(adjustedTime(late.results[0]), 151)
  assert.equal(early.session.score, boundary.session.score)
  assert.equal(early.session.score, run('shi', 150).session.score)
  assert.equal(early.results[0].firstAt, 50)
  assert.equal(early.results[0].firstAttemptAt, 150)
  const miss = run('si', 950, true)
  assert.equal(miss.results[0].firstAttemptAt, 950)
  assert.equal(adjustedTime(miss.results[0]), 250)
  assert.equal(miss.session.score, 240 * (2 / 3) ** 3)
})

test('別表記の検索と複合出題、出題経路と実入力を別々に保存する', async () => {
  const deck = prepareDeck({ version: 'practice', words: [
    { text: '静かに着く', reading: 'しずかにつく' },
    { text: '小さな地図', reading: 'ちいさなちず' },
    { text: '下に着く', reading: 'したにつく' }
  ] }, { し: 'si', つ: 'tu' })
  const index = await createPracticeIndex(deck)
  assert.deepEqual(searchPractice(index, 'shi'), { eligible: 2, preferred: 0 })
  assert.equal(searchPractice(index, 'zu').eligible, 2)
  assert(routeFor(deck[0].graph, ['shi', 'tsu']).includes('tsu'))
  const plan = { targets: ['shi', 'tsu'], style: 'combined', count: 1, density: 100 }
  const chosen = practiceSet(index, plan, () => .99)
  assert(chosen[0].preferredPath.includes('shi') && chosen[0].preferredPath.includes('tsu'))
  let time = 0
  const recorder = new Recorder('practice', 1, 0, defaults, chosen, { now: () => time, show() {} }, plan)
  recorder.begin()
  for (const key of chosen[0].graph.display[0]) {
    const input = { key, code: key, time: time += 100, handledAt: time, shift: false,
      alt: false, ctrl: false, meta: false, composing: false, repeat: false }
    recorder.capture('keydown', input)
    recorder.capture('keyup', input)
  }
  const play = recorder.finish()
  assert.equal(play.session.mode, 'practice')
  assert.equal(play.session.status, 'complete')
  for (const field of ['score', 'anwpm', 'priorBest', 'theoretical', 'scoreVersion']) assert.equal(play.session[field], null)
  const report = practiceReport(play, [], [play])
  assert.deepEqual(report.rows.map(row => [row.offered, row.typed, row.transfer.beforeMs]), [[1, 0, null], [1, 0, null]])
  assert.deepEqual(parseBackup(JSON.stringify({ format: 'typing-lab', version: BACKUP_VERSION, plays: [play] })), [play])
  play.session.score = 1
  assert.throws(() => parseBackup(JSON.stringify({ format: 'typing-lab', version: BACKUP_VERSION, plays: [play] })), /参照/)
})

test('弱点抽出は練習を除外し、転移は通常完走の問題と位置の一致が必要', () => {
  const { play } = fixture()
  const normal = { ...play, session: { ...play.session, status: 'complete' } }
  const practice = { ...normal, session: { ...normal.session, mode: 'practice',
    practice: { targets: ['ca'], count: 2, density: 100, style: 'focus' } } }
  const baseline = Array(5).fill(normal)
  const weak = weaknessReport([...baseline, practice])
  assert.equal(weak.speed.find(row => row.target === 'ca').count, 5)
  assert.equal(weak.speed.find(row => row.target === 'ca').speed, 450)
  assert.equal(weaknessReport([normal]).speed.length, 0)
  const later = structuredClone(normal)
  later.events.find(event => event.order === 0 && event.judgment === 'correct' && event.position === 3).time -= 50
  const matched = practiceReport(practice, baseline, Array(5).fill(later)).rows[0].transfer
  assert.deepEqual([matched.timingPairs, matched.beforeMs, matched.afterMs], [5, 200, 150])
  later.results[0].wordId = 'different'
  const unmatched = practiceReport(practice, baseline, Array(5).fill(later)).rows[0].transfer
  assert.deepEqual([unmatched.timingPairs, unmatched.beforeMs, unmatched.observedAfter], [0, null, 5])
})

test('中断チェックポイント、未完了の入力、完走率の分母、同期設定と再試行の境界', () => {
  const [prompt] = prepareDeck({ version: 'test', words: [{ text:'テスト', reading:'てすと' }] }, {})
  let now = 0
  const make = id => new Recorder(id, 50, 0, defaults, [prompt], { now:()=>now, show() {} })
  const tap = (r, key, up = true) => {
    now += 100
    const input = { key,code:key,time:now,handledAt:now,shift:false,ctrl:false,alt:false,meta:false,composing:false,repeat:false }
    r.capture('keydown',input)
    if (up) r.capture('keyup',input)
  }
  const before = make('before')
  before.stop('escape',0)
  const missed = make('first-miss')
  missed.begin()
  tap(missed,'@')
  const checkpoint = structuredClone(missed.finish(now+3))
  assert.equal(checkpoint.session.status,'interrupted')
  assert.equal(checkpoint.session.interruption.kind,'recovered')
  assert.equal(checkpoint.session.m,1)
  assert.equal(checkpoint.results[0].firstAttemptAt,100)
  assert.equal(checkpoint.results[0].firstCorrectAt,null)
  assert.equal(missed.phase,'play')
  for (const letter of 'tes') tap(missed,letter,letter!=='s')
  missed.stop('escape',now + 800)
  const partial = missed.finish()
  assert.equal(partial.session.interruption.path,'tes')
  assert.equal(partial.results[0].complete,false)
  assert.equal(partial.results[0].rkpm,null)
  const analysis = createAnalysis()
  analysis.add(partial)
  assert.ok(analysis.finish().grams.some(g=>g.gram==='tes'))
  assert.equal(weaknessReport(Array(5).fill(partial)).referenceCount,10)
  const complete = new Recorder('done', 50, 0, defaults, [prompt], { now:()=>now, show() {} },null,
    undefined,{mode:'custom',discipline:null,paceTarget:null,sources:[],goal:{unit:'questions',value:1}})
  complete.begin()
  while (complete.phase === 'play') tap(complete,complete.input.display[complete.input.path.length])
  const aggregate = createCompletion()
  for (const play of [before.finish(),checkpoint,partial,complete.finish()]) aggregate.add(play)
  const report = aggregate.finish()
  assert.equal(report.complete.plays,1)
  assert.equal(report.interrupted.plays,2)
  assert.equal(report.daily[0].rate,1/3)
  assert.equal(report.interrupted.iki.count,2)
  assert.equal(report.interrupted.iki.median,100)
  assert.equal(report.interrupted.stalls.count,0)
  assert.equal(report.examples[0].misses,1)
  assert.equal(eligibleForAuto(partial.session,syncDefaults),false)
  assert.equal(eligibleForAuto(checkpoint.session,{...syncDefaults,autoSave:true}),true)
  assert.equal(eligibleForAuto(checkpoint.session,{...syncDefaults,autoSave:true,interrupted:false}),false)
  assert.equal(eligibleForAuto(before.finish().session,{...syncDefaults,autoSave:true}),false)
  assert.deepEqual(retryState(3,true,100),{state:'retry',next:8100})
  assert.deepEqual(retryState(6,true,100),{state:'failed',next:0})
  assert.deepEqual(retryState(1,false,100),{state:'failed',next:0})
})

function record(prompts, rules, questions, wrong = false, id = 'rules') {
  let time = 0
  const r = new Recorder(id, 1, 0, defaults, prompts, { now: () => time, show() {} }, null, questions, rules)
  const tap = key => {
    const input = { key, code: key, time: time += 40, handledAt: time, shift: false, ctrl: false, alt: false, meta: false, composing: false, repeat: false }
    r.capture('keydown', input)
    r.capture('keyup', input)
  }
  r.begin()
  if (wrong) tap('~')
  while (r.phase === 'play') tap(r.input.display.charAt(r.input.path.length))
  return r.finish()
}

test('4競技種目は固定問数で完走し、カスタムは指定打鍵を超えた問題の末尾まで入力する', () => {
  const deck = prepareDecks(defaultDecks, {})
  for (const [discipline, value] of Object.entries(competitionCounts)) {
    const questions = { modes: [discipline], length: null }
    const pool = filterDeck(deck, questions)
    const goal = { unit: 'questions', value }
    const prompts = randomSet(pool, () => .42, goal)
    assert.equal(new Set(prompts.map(p => p.word.id)).size, value)
    const rules = { mode: 'competition', discipline, sources: [{ mode: discipline, version: pool[0].word.version, standard: true }],
      goal, paceTarget: null }
    const play = record(prompts, rules, questions)
    assert.equal(play.session.status, 'complete')
    assert.equal(play.results.length, value)
    assert.equal(play.session.discipline, discipline)
    assert.deepEqual(parseBackup(JSON.stringify({ format: 'typing-lab', version: BACKUP_VERSION, plays: [play] })), [play])
    const altered = structuredClone(play)
    altered.words[0].text += '改変'
    assert.throws(() => parseBackup(JSON.stringify({ format: 'typing-lab', version: BACKUP_VERSION, plays: [altered] })), /不正/)
    assert.throws(() => randomSet(pool.slice(0, value - 1), Math.random, goal), /必要/)
  }
  const questions = { modes: ['simple'], length: { min: 10, max: 20 } }
  const pool = filterDeck(deck, questions)
  const goal = { unit: 'keys', value: 303 }
  const prompts = randomSet(pool, () => .42, goal)
  const play = record(prompts, { mode: 'custom', discipline: null, goal, paceTarget: null, sources: [] }, questions)
  assert(play.session.n >= 303 && play.session.n - play.results.at(-1).n < 303)
  assert(play.results.every(row => row.complete))
})

test('目標ペースの猶予・累積差・ミス補正と、別経路での進捗の単調性', () => {
  for (const [firstAttemptAt, expected] of [[400, 1100], [1000, 500], [1300, 500], [null, 500]]) {
    assert.equal(activePaceTime({ displayAt: 0, firstAttemptAt }, 1500), expected)
  }
  assert.equal(activePaceTime({ displayAt: 1000, firstAttemptAt: null }, 1999), 0)
  assert.equal(activePaceTime({ displayAt: 1000, firstAttemptAt: 1040 }, 1080), 40)
  assert.deepEqual(paceGaps(600, 5, 400, 8, 2), { physical: 100, adjusted: 500 * .8 ** 3 - 400 })
  const g = compileRoman('ししゃつ')
  for (const path of ['sisyatu', 'shishatsu', 'cisilyatsu']) {
    const input = new RomanInput(g)
    let previous = 0
    for (const key of path) {
      assert.equal(input.push(key), true)
      assert(input.normalized >= previous && input.normalized <= previous + 1)
      previous = input.normalized
    }
    assert.equal(input.complete, true)
    assert.equal(input.normalized, g.min - 1)
  }
  const deck = prepareDeck({ version: 'pace', words: [{ text: '一', reading: 'ab' }, { text: '二', reading: 'ba' }] }, {})
  const rules = { mode: 'custom', discipline: null, goal: { unit: 'keys', value: 4 }, sources: [], paceTarget: 600 }
  const play = record(deck, rules, undefined, true)
  const plain = record(deck, { ...rules, paceTarget: null }, undefined, true)
  assert.equal(play.results[0].firstAttemptAt, 40)
  assert.equal(play.session.score, plain.session.score)
  assert.deepEqual(play.events, plain.events)
  const report = paceReport(play)
  assert.deepEqual(report.rows.map(r => r.physical), [20, 80])
  assert.equal(report.last.adjusted, 200 * .8 ** 3 - 120)
  assert.equal(paceReport(plain), null)
})

test('安定性の分位点、少数標本、異常とミスを挟む間隔、文脈と独立Bigram基準', () => {
  const d = distribution([10, 20, 30, 40, 50, 60, 70, 80, 90, 100])
  assert.deepEqual([d.count, d.avg, d.median, d.iqr, d.p10, d.p90, d.p95, d.p99], [10, 55, 55, 45, 19, 91, null, null])
  assert.equal(distribution([]).avg, null)
  assert.deepEqual(stallStats([100, 200, 1000], 500), { count: 1, rate: 1 / 3, excess: 500 })
  const { play } = fixture()
  const stability = createStability()
  stability.add(play)
  const report = stability.finish()
  assert.equal(report.starts.count, 2)
  assert.deepEqual(report.stalls.map(r => r.n), [3, 1])
  const marked = createStability()
  marked.add({ ...play, session: { ...play.session, focus: [{ type: 'blur', time: 200 }] } })
  assert.equal(marked.finish().abnormal, 1)
  const context = createContext('bc')
  context.add(play)
  const early = context.finish().families[0].rows.find(row => row.name === 'a')
  assert.equal(early.avg, 100)
  assert.equal(early.missRate, 1)
  const a = createAnalysis()
  const keyAnalysis = createAnalysis()
  keyAnalysis.add(play)
  const key = keyAnalysis.finish().keys.find(row => row.key === 'c').incomingStats
  assert.deepEqual([key.count, key.clean, key.misses, key.avg], [2, 1, 1, 90])
  const training = { ...play, events: play.events.filter(e => e.judgment !== 'miss') }
  const heldOut = structuredClone(training)
  heldOut.events.find(e => e.order === 0 && e.judgment === 'correct' && e.position === 2).time += 100
  for (let i = 0; i < 5; i++) { a.add(training); a.add(heldOut) }
  const row = a.finish().grams.find(g => g.gram === 'abc')
  assert.equal(row.testCount, 5)
  assert.equal(row.residual, 110)
  const selected = createAnalysis('all', 'simple')
  const simple = sample => ({ ...sample, words: sample.words.map(word => ({ ...word, questionMode: 'simple' })) })
  for (let i = 0; i < 5; i++) { selected.add(simple(training)); selected.add(training); selected.add(simple(heldOut)) }
  assert.equal(selected.finish().grams.find(g => g.gram === 'abc').residual, 110)
})

test('問題別ゴーストは猶予をリセットし、先に完了した後も差を測る', () => {
  const first = { n: 2, displayAt: 0, firstAttemptAt: 400 }
  const next = { n: 3, displayAt: 1800, firstAttemptAt: null }
  assert.deepEqual(wordPace(600, first, 399, 0), { ms: 0, steps: 1, ghost: 0, finished: false, gap: 0 })
  assert.equal(wordPace(600, first, 520, 0).finished, true)
  assert.deepEqual(wordPace(600, next, 1800, 0), { ms: 0, steps: 2, ghost: 0, finished: false, gap: 0 })
  assert.equal(wordPace(600, next, 2800, 0).gap, 0)
  assert.equal(wordPace(600, next, 2840, 0).gap, -40)
  assert.equal(wordPace(600, { ...next, firstAttemptAt: 1940 }, 2000, 0).gap, -60)
})

function timedRecord(readings, moves, paceTarget = null) {
  const prompts = prepareDeck({ version: 'research', words: readings.map((reading, i) => ({ text: '問題' + (i + 1), reading })) }, {}, 'simple')
  let now = 0
  const rules = { mode: 'custom', discipline: null, goal: { unit: 'keys', value: prompts.reduce((n, p) => n + p.word.min, 0) },
    sources: [], paceTarget }
  const r = new Recorder('research', 1000, 0, defaults, prompts, { now: () => now, show() {} }, null,
    { modes: ['simple'], length: null }, rules)
  r.begin()
  for (const [time, key, type = 'keydown', extra = {}] of moves) {
    now = time
    r.capture(type, { key, code: 'Key' + key.toUpperCase(), time, handledAt: time,
      repeat: false, shift: false, ctrl: false, alt: false, meta: false, composing: false, ...extra })
  }
  if (r.phase === 'play') r.stop('escape', now + 1)
  return r.finish()
}

test('リプレイの出題・実入力・物理キー・同一時刻・逆方向シーク・旧形式', () => {
  const p = timedRecord(['しか', 'ab'], [[12, 'x'], [12, 'x', 'keyup'], [22, 'c', 'keydown', { code: 'KeyK' }],
    [30, 'i'], [30, 'c', 'keyup', { code: 'KeyK' }], [35, 'i', 'keyup'], [45, 'k'], [70, 'a'], [70, 'a', 'keyup'],
    [210, 'a'], [240, 'b'], [260, 'a', 'keyup'], [280, 'b', 'keyup']], 450)
  const model = makePlayback(p)
  assert.equal(p.results[0].path, 'cika')
  assert.equal(model.at(model.wordCursors[0]).rest, 'sika')
  assert.equal(model.at(model.eventCursors[0]).misses, 1)
  const first = model.at(model.eventCursors[2])
  assert.deepEqual([first.path, first.next, first.rest, first.event.code, first.normalized], ['c', 'i', 'ika', 'KeyK', 0])
  assert.equal(model.at(model.eventCursors[3]).held.size, 2)
  assert.equal(model.at(model.eventCursors[4]).held.size, 1)
  const second = model.at(model.wordCursors[1])
  assert.equal(second.word.text, '問題2')
  assert.equal(model.live(second, model.times[model.wordCursors[1] - 1]).ghost.gap, 0)
  assert.equal(model.at(after(model.times, 70)).order, 1)
  assert.equal(model.at(model.entries.length).finished, true)
  assert.equal(model.at(model.entries.length).held.size, 1)
  assert.equal(model.press(model.at(model.eventCursors[6]).event).hold, null)
  assert.equal(jump(model.eventCursors, model.eventCursors[4], -1), model.eventCursors[3])
  assert.equal(loopTime(140, 50, 100), 90)
  assert.equal(loopTime(100, 50, 100), 50)
  const old = structuredClone(p)
  old.session.gameVersion = '0.4.0'
  for (const row of old.results) delete row.initialDisplay
  for (const event of old.events) { delete event.displayTail; delete event.normalized }
  const restored = parseBackup(JSON.stringify({ format: 'typing-lab', version: BACKUP_VERSION, plays: [old, { ...p,
    session: { ...p.session, id: 'different' }, results: p.results.map(r => ({ ...r, sessionId: 'different' })),
    events: p.events.map(e => ({ ...e, sessionId: 'different' })) }] }))
  const legacy = makePlayback(restored[0])
  assert.deepEqual([legacy.at(legacy.wordCursors[0]).rest, legacy.at(legacy.wordCursors[0]).next], [null, 's'])
  assert.equal(legacy.at(legacy.eventCursors[2]).path, 'c')
  assert.equal(legacy.live(legacy.at(legacy.wordCursors[0]), 0).ghost.legacy, true)
  assert.equal(makePlayback(restored[1]).at(model.eventCursors[2]).rest, 'ika')
})

test('Flight と実重複を分離し、3キー・欠損・リピート・異常時刻を扱う', () => {
  const press = (down, up, order = 0) => ({ down: { time: down, order }, up: up === null ? null : { time: up },
    hold: up === null ? null : up - down, issue: up === null ? 'missing' : null })
  for (const [A, B, expected] of [[press(0, 100), press(150, 230), [100, 150, 50, 0, false]],
    [press(0, 150), press(100, 180), [150, 100, -50, 50, true]],
    [press(0, 200), press(100, 130), [200, 100, -100, 30, true]]]) {
    const t = transition(A, B, 0, [])
    assert.deepEqual([t.a.hold, t.iki, t.flight, t.overlap, t.roll], expected)
    assert.equal(t.iki, t.a.hold + t.flight)
  }
  assert.deepEqual(concurrency([press(0, 200), press(100, 130), press(115, 180), press(0, null)], 0, 200), [0, 120, 65, 15])
  assert.equal(transition(press(0, 100), press(101, 130), 0, [50]).iki, null)
  assert.equal(transition(press(0, null), press(101, 130), 0, []).roll, null)
  const p = timedRecord(['abcde'], [[5, 'a'], [9, 'a', 'keydown', { repeat: true }], [35, 'b'], [48, 'a', 'keyup'],
    [55, 'x'], [65, 'x', 'keyup'], [82, 'c'], [129, 'd'], [169, 'e'], [210, 'c', 'keyup'], [240, 'e', 'keyup']])
  const motion = buildMotion(p)
  assert.equal(motion.repeats, 1)
  assert.equal(motion.transitions[1].roll, null)
  assert.equal(motion.transitions[1].misses, 1)
  assert.equal(speedSeries(motion)[2].rate, 180_000 / 124)
  const group = createRollover()
  group.add(p)
  const metrics = group.finish()
  assert.equal(metrics.repeats, 1)
  assert.equal(metrics.missing, 2)
  assert.equal(metrics.missed.count, 1)
  assert.equal(metrics.all.observed, 2)
  const tied = timedRecord(['ab'], [[5, 'a'], [30, 'b'], [30, 'a', 'keyup'], [60, 'b', 'keyup']])
  assert.equal(buildMotion(tied).transitions[0].roll, false)
  assert.equal(replay(tied).words[0].keys[1].rollover, false)
  const keyAnalysis = createAnalysis(); keyAnalysis.add(tied)
  assert.equal(keyAnalysis.finish().keys.find(key => key.key === 'a').roll, 0)
})

test('N-gram 出現場面、文脈・ミス・種目フィルターと比較候補', () => {
  const make = (dt, miss) => timedRecord(['zabcq'], [[1, 'z'], [2, 'z', 'keyup'], [10, 'a'], [32, 'a', 'keyup'],
    ...(miss ? [[37, 'x'], [40, 'x', 'keyup']] : []), [55 + dt, 'b'], [80 + dt, 'b', 'keyup'], [100 + dt, 'c'],
    [140 + dt, 'q'], [150 + dt, 'q', 'keyup']])
  const condition = { gram: 'ab', sort: 'fast', miss: 'all', roll: 'all', prev: 'z', next: 'c', offset: 0 }
  const whole = createOccurrences(condition, 'simple')
  const onlyMiss = createOccurrences({ ...condition, miss: 'yes' }, 'simple')
  const wrongMode = createOccurrences(condition, 'long')
  for (const [i, ms] of [55, 95, 3, 14, 35, 80, 200, 620].entries()) {
    const p = make(ms, i === 0)
    for (const query of [whole, onlyMiss, wrongMode]) query.add(p)
  }
  const full = whole.finish(), row = full.rows[0]
  assert.deepEqual([full.count, row.duration, row.interval, row.rolled, row.start, row.position, row.prev, row.next, row.path],
    [8, 48, 48, false, 10, 1, 'z', 'c', 'zabcq'])
  assert.deepEqual([row.bars[0].start, row.bars[0].end, row.steps[0].flight], [0, 22, 26])
  assert.equal(full.rows.at(-1).stall, 165)
  assert.equal(full.candidates.length, 4)
  assert.equal(onlyMiss.finish().count, 1)
  assert.equal(wrongMode.finish().count, 0)
})

test('長い生ログでチェックポイントを越えて時刻をシークできる', t => {
  const { play } = fixture()
  const copies = 1500
  const large = { ...play, session: { ...play.session, end: copies * 1000 }, events: [], results: [] }
  for (let i = 0; i < copies; i++) {
    const prefix = i + ':', offset = i * 1000, order = i * play.results.length
    const shift = time => time === null ? null : time + offset
    for (const e of play.events) large.events.push({ ...e, id: prefix + e.id, seq: large.events.length,
      time: e.time + offset, order: e.order === null ? null : e.order + order, downId: e.downId === null ? null : prefix + e.downId })
    for (const row of play.results) large.results.push({ ...row, order: row.order + order, displayAt: row.displayAt + offset,
      firstAttemptAt: shift(row.firstAttemptAt), lastCorrectAt: shift(row.lastCorrectAt) })
  }
  const started = performance.now()
  const model = makePlayback(large)
  const indexed = performance.now()
  for (let i = copies - 1; i >= 0; i--) {
    const frame = model.at(after(model.times, i * 1000 + 220))
    assert.equal(frame.order, i * play.results.length)
    assert.equal(frame.path, 'abc')
  }
  const sought = performance.now()
  t.diagnostic(`${large.events.length} replay events indexed in ${(indexed - started).toFixed(1)} ms, ${copies} seeks in ${(sought - indexed).toFixed(1)} ms`)
})

test('クラウドのgzipと同一性、旧ID、余分なフィールドの除外、破損検出', async () => {
  const { play } = fixture()
  const one = await prepareCloudPlay(play)
  assert.match(one.id, /^[0-9a-f-]{14}8[0-9a-f-]{21}$/)
  assert.equal(await cloudId(play.session.id), one.id)
  assert.notEqual(await cloudId('other'), one.id)
  assert.deepEqual(await decodeCloudPlay(one.id, one.metadata, one.file), play)
  const surplus = structuredClone(play)
  surplus.session.extra = 'not a tracked field'
  surplus.session.settings.preferences.extra = 'not a real kana setting'
  surplus.events[0].extra = 'not a tracked field'
  const two = await prepareCloudPlay(surplus)
  assert.deepEqual(two.metadata, one.metadata)
  assert.equal(two.file.size, one.file.size)
  await assert.rejects(decodeCloudPlay(one.id, one.metadata, new Blob(['broken'])), /展開/)
  const corrupt = { ...one.metadata, manifest: { ...one.metadata.manifest, raw_sha256: 'f'.repeat(64) } }
  await assert.rejects(decodeCloudPlay(one.id, corrupt, one.file), /ログが保存時/)
  const mismatched = { ...one.metadata, session: { ...one.metadata.session, end: 51 } }
  await assert.rejects(decodeCloudPlay(one.id, mismatched, one.file), /プレー情報が保存時/)
  const tooSmall = { ...one.metadata, manifest: { ...one.metadata.manifest, raw_bytes: 1 } }
  await assert.rejects(decodeCloudPlay(one.id, tooSmall, one.file), /展開/)
  const invalid = { ...one.metadata, manifest: { ...one.metadata.manifest, raw_bytes: logLimit.raw + 1 } }
  await assert.rejects(decodeCloudPlay(one.id, invalid, one.file), /ログ情報/)
})

test('実問題集の合成プレーでモード別のログ容量とDB・インデックスを測定', async t => {
  const db = await localCloudDatabase()
  t.after(() => db.close())
  const user = 'eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee'
  await db.query('insert into auth.users values ($1,now())', [user])
  await db.exec('set role authenticated')
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user])
  await db.exec('select public.typing_lab_cloud_consent(true)')
  let seed = 61202
  const rng = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const deck = prepareDecks(defaultDecks, defaults.preferences)
  const count = 24
  for (const mode of ['words', 'simple', 'short', 'long','custom']) {
    let raw = 0, gzip = 0, prepareMs = 0, decodeMs = 0, keys = 0
    const official = mode !== 'custom'
    const modes = official ? [mode] : ['words','simple','short','long']
    const questions = { modes, length: null }
    const pool = filterDeck(deck, questions)
    const goal = official ? { unit:'questions', value:competitionCounts[mode] } : { unit:'keys', value:500 }
    for (let i = 0; i < count; i++) {
      const prompts = randomSet(pool, rng, goal)
      const rules = { mode:official ? 'competition' : 'custom', discipline:official ? mode : null,
        sources:modes.map(name=>({ mode:name, version:pool.find(p=>p.word.questionMode===name).word.version, standard:true })),
        goal, paceTarget:450 }
      const play = record(prompts, rules, questions, i % 2 === 0, crypto.randomUUID())
      const before = performance.now()
      const packed = await prepareCloudPlay(play)
      prepareMs += performance.now() - before
      raw += packed.metadata.manifest.raw_bytes
      gzip += packed.file.size
      keys += play.events.length
      const { id, metadata: { session, words, results, manifest } } = packed
      const start = performance.now()
      assert.deepEqual(await decodeCloudPlay(id,packed.metadata,packed.file),play)
      decodeMs += performance.now() - start
      await db.query('select public.typing_lab_prepare_play($1,$2,$3,$4,$5)',[id, ...[session,words,results,manifest].map(x=>JSON.stringify(x))])
      await db.query("insert into storage.objects values ('typing-lab-logs',$1,$2,$3)", [`${user}/${id}.json.gz`,user,
        JSON.stringify({ size:packed.file.size,mimetype:'application/gzip' })])
      await db.query('select public.typing_lab_finish_play($1,$2)',[id,packed.file.size])
      if (i === 0) {
        const { rows } = await db.query('select public.typing_lab_get_play($1) as saved', [id])
        assert.deepEqual(await decodeCloudPlay(id,rows[0].saved,packed.file),play)
      }
    }
    t.diagnostic(`${mode}: ${Math.round(keys/count)} events, ${Math.round(raw/count)} B → ${Math.round(gzip/count)} B (${(100*gzip/raw).toFixed(2)}%), prepare ${(prepareMs/count).toFixed(2)} ms decode ${(decodeMs/count).toFixed(2)} ms`)
  }
  await db.exec('reset role')
  const { rows: [sizes] } = await db.query(`select sum(pg_total_relation_size(c.oid))::int as total_bytes,
    sum(pg_indexes_size(c.oid))::int as index_bytes from pg_class c join pg_namespace n on c.relnamespace=n.oid
    where c.relkind='r' and n.nspname='public' and c.relname like 'typing_lab_%'`)
  t.diagnostic(`PostgreSQL ${count*5} plays: ${sizes.total_bytes} B total including ${sizes.index_bytes} B indexes (${Math.round(sizes.total_bytes/(count*5))} B/play)`)
})
