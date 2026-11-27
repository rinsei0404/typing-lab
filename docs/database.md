# データベース仕様

IndexedDB 名は `typing-lab-v03`、現行スキーマは **3** です。`date` は Unix 時刻のミリ秒、プレー内時刻は `performance.timeOrigin` からの浮動小数点ミリ秒です。欠損は `null`、出題順とイベント順は0始まりです。

| ストア | 主キー | インデックス | 用途 |
| --- | --- | --- | --- |
| `sessions` | `id` | `date`、`modeDate=[mode, date]`、`best=[mode, status, scoreVersion, score]` | プレーと集計スナップショット |
| `words` | `id` | | 日本語表記・読み・問題集版 |
| `results` | `[sessionId, order]` | `session=sessionId` | 出題順、ワード別成績・計測時刻 |
| `events` | `[sessionId, seq]` | `session=sessionId` | 受信したキーイベントと判定 |
| `fastest` | `[scoreVersion, wordId]` | | 通常プレーでの最短有効入力時間と同一試行のミス |
| `prefs` | `settings` または `deck` | | 現在の設定と問題集 |

## レコード

- **Session**。 `id` は UUID。`mode` は `normal` または `practice`、`practice` は練習の `targets/style/count/density`（通常では `null`）。`date`、`status`（`complete`／`interrupted`）、`reason`（`target`／`escape`／`focus`／`pool`）、`timeOrigin`、`start`（第一問DOM更新完了）、`end`（完走・中断時刻）、`elapsed`（表示から最後の正打鍵まで）、`focus`（種類・時刻）。成績は `n/k/m`、`wpm/nwpm/anwpm/accuracy/nAccuracy/score`、`initial/firstCorrect/rkpm/nrkpm`、`priorBest/theoretical/historicalWords/fallbackWords` です。`settings` のスナップショットと `gameVersion/romanVersion/scoreVersion` を保存します。練習では `score/anwpm/priorBest/theoretical/scoreVersion` は `null` です。
- **Word**。 `id` は `[version, text, reading, min]` をJSON文字列化したもの。 `text` と `reading` は表示文と正規化済み読み。 `min` は最短打鍵数。
- **WordResult**。 `sessionId/wordId/order/n`、`switchAt/displayAt/frameBeforePaint/followingFrame`、`firstAt/firstAttemptAt/firstCorrectAt/lastCorrectAt`、`path`（実際に受理したローマ字列）、`offeredPath`（練習で最初に表示した経路、通常では `null`）、`k/m/complete/rkpm/nrkpm`。出題・実入力の回数は保存した2つの経路から再集計します。
- **KeyEvent**。 `id = sessionId + ':' + seq`、`sessionId/wordId/order/seq/type/phase`、`time/handledAt`、`key/code/repeat/shift/ctrl/alt/meta/composing`、`judgment`（`correct`、`miss`、`control`、`repeat`、解放時は `null`）、`position/candidates/preferred`（入力前の受理済み打鍵数、有効キー候補、優先表示キー）、`path`（正打鍵時は入力後の受理済み経路、それ以外は入力前）、`input`（判定用に正規化した文字）、`downId`（解放またはリピートの元の押下ID）。出題前と終了後の解放では出題順・ワードIDは `null`。順番をまたいだ解放は、その時点の出題情報と元の `downId` の両方を持ちます。

完全な型定義は `src/types.ts` にあります。

## 保存・移行・再集計

- プレーデータ、ワード定義、最速キャッシュは単一の書き込みトランザクションで保存します。トランザクション完了後に「保存済み」と表示します。
- 通常と練習は共通のストアを使い、`modeDate` で分けて読み込みます。総合自己ベストは通常完走かつ同じスコア方式から取得します。`fastest` には通常プレーの完了ワードだけを書き込みます。
- 生ログバックアップの外枠は `{"format":"typing-lab","version":2,"plays":[...]}` です。通常と練習の各プレーが `session, words, results, events` を持ち、復元時に通常用キャッシュを再構築します。練習データに競技スコアが入っている場合や旧スコア方式の記録は形式エラーとして扱います。全生データには各プレー当時の設定と実際に出題した問題が入ります。現行の問題集は別に出力できます。
- 復元では形式、バージョン、各フィールド、参照整合性、件数、順序を検証します。ファイル内で同一プレーIDが重複したらファイルを拒否します。ストレージに存在するプレーIDは全体をスキップします。新規プレーが既存の問題IDと矛盾する場合は復元全体をロールバックします。保存済みの理論スコア・当時の自己ベスト差はスナップショットを維持します。
- CSVは表示中の期間・絞り込みで出力します。時間は列名に記載した単位、率は0〜1。内部精度を保持し、UTF-8 BOM付きで出力します。
- 全削除は確認後にプレー、ワード、結果、イベント、最速キャッシュをまとめて消去します。現在の設定と問題集は維持します。

## v0.3 の初回起動とバージョン管理

v0.3 は新規データベースを作成して初期状態で始まります。旧版の `typing-lab` は旧版の HTML で引き続き参照できます。現行はスキーマ3、バックアップ形式2、通常スコア方式2、ローマ字規則1です。設定は `prefs` の `settings` に保存し、`correctSound` と `missSound` はそれぞれ `enabled`・0〜1の `volume`、`countdown` は0〜5秒の整数です。履歴の推移、文字別計測、練習効果の比較は保存済みデータから再計算します。

## v0.3.1 の出題条件

- 通常と練習の `session.questions` に選択した `modes`（`words/simple/short/long` の配列）と `length`（`{min,max}` または制限を無効にした場合の `null`）を保存します。`words` の実際の出題モードは `questionMode` で識別し、新しい問題 ID にも含めます。
- 履歴では単独で選んだモード、複数モード、旧記録と、文字数条件の有無・範囲完全一致で絞り込めます。画面の絞り込み内自己ベストは条件内の通常完走から算出します。総合自己ベストは全出題条件の通常完走を対象にします。
- `prefs.question-filter` は最近の有効な出題条件、`prefs.question-decks` は編集したモード別問題集です。v0.3.0 の問題集設定は v0.3.1 の初期問題集には適用しません。新しいフィールドはバックアップ形式 v2 に含み、条件フィールドを持たない v0.3.0 のセッションは旧記録として扱います。DBのストアとインデックス、バックアップの外枠、スコア方式は従来と同じです。
