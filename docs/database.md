# データベース仕様

IndexedDB 名は `typing-lab`、現行スキーマは **2**。日時 `date` は Unix 時刻の ms、プレー内時刻は `performance.timeOrigin` からの浮動小数点 ms。DB上の欠損は `null`。出題順とイベント順は0始まりです。

| ストア | 主キー | インデックス | 用途 |
| --- | --- | --- | --- |
| `sessions` | `id` | `date`、`best=[status, scoreVersion, score]` | プレーと集計スナップショット |
| `words` | `id` | | 日本語表記・読み・問題集版 |
| `results` | `[sessionId, order]` | `session=sessionId` | 出題順、ワード別成績・計測時刻 |
| `events` | `[sessionId, seq]` | `session=sessionId` | 受信したキーイベントと判定 |
| `fastest` | `[scoreVersion, wordId]` | | 同一ワードの最速完了時間と同一試行のミス |
| `prefs` | `settings` または `deck` | | 現在の設定と問題集 |

## レコード

- **Session**。 `id` は UUID。 `date`、`status`（`complete`／`interrupted`）、`reason`（`target`／`escape`／`focus`／`pool`）、`timeOrigin`、`start`（第一問DOM更新完了）、`end`（完走または中断の通知時刻）、`elapsed`（スコアに使う時間）、`focus`（種類と時刻の配列）。 `n/k/m`、`wpm/nwpm/accuracy/nAccuracy/score`、`initial/firstCorrect/rkpm/nrkpm`、`priorBest`、`theoretical`、`historicalWords/fallbackWords`、`settings` のスナップショット、`gameVersion/romanVersion/scoreVersion`。
- **Word**。 `id` は `[version, text, reading, min]` をJSON文字列化したもの。 `text` と `reading` は表示文と正規化済み読み。 `min` は最短打鍵数。
- **WordResult**。 `sessionId/wordId/order/n`、`switchAt/displayAt/frameBeforePaint/followingFrame`、`firstAt/firstCorrectAt/lastCorrectAt`、`path`（実際に受理したローマ字列の全体または途中まで）、`k/m/complete/rkpm/nrkpm`。
- **KeyEvent**。 `id = sessionId + ':' + seq`、`sessionId/wordId/order/seq/type/phase`、`time/handledAt`、`key/code/repeat/shift/ctrl/alt/meta/composing`、`judgment`（`correct`、`miss`、`control`、`repeat`、解放時は `null`）、`position/candidates/preferred`（入力前の受理済み打鍵数、有効キー候補、優先表示キー）、`path`（正打鍵時は入力後の受理済み経路、それ以外は入力前）、`input`（判定用に正規化した文字）、`downId`（解放またはリピートの元の押下ID）。出題前と終了後の解放では出題順・ワードIDは `null`。順番をまたいだ解放は、その時点の出題情報と元の `downId` の両方を持ちます。

完全な型定義は `src/types.ts` にあります。

## 保存・移行・再集計

- プレーデータ、ワード定義、最速キャッシュは単一の書き込みトランザクションで保存します。トランザクション完了後に「保存済み」と表示します。
- DB v1からv2では、総合自己ベストの複合インデックスとワード最速ストアを作成し、既存ワード成績からキャッシュを再構築します。初回起動でも同じマイグレーション経路を通ります。
- 生ログバックアップの外枠は `{"format":"typing-lab","version":1,"plays":[...]}` です。各プレーが `session, words, results, events` を持ちます。派生キャッシュは復元時に再構築されます。現在の表示設定と現行の問題集は含めず、各プレー当時の設定と実際に出題した問題は含めます。
- 復元では形式、バージョン、各フィールド、参照整合性、件数、順序を検証します。ファイル内で同一プレーIDが重複したらファイルを拒否します。ストレージに存在するプレーIDは全体をスキップします。新規プレーが既存の問題IDと矛盾する場合は復元全体をロールバックします。保存済みの理論スコア・当時の自己ベスト差はスナップショットを維持します。
- CSVは表示中の期間・絞り込みで出力します。時間は列名に記載した単位、率は0〜1。内部精度を保持し、UTF-8 BOM付きで出力します。
- 全削除は確認後にプレー、ワード、結果、イベント、最速キャッシュをまとめて消去します。現在の設定と問題集は維持します。

## v0.2 の互換性

IndexedDB スキーマ2、JSONバックアップ形式1、スコア計算式1を共通で使用します。新たな打鍵レコードや派生テーブルは増やしていません。推移、ワード単体Score、文字別詳細は保存済みの `results` と `events` から再計算します。`settings.live` と `settings.timing` は省略可能な表示設定で、旧記録に無い場合も有効です。スコア・暫定値・イベントの時刻を新旧で混ぜず、プレーのバージョンは `gameVersion` で識別できます。
