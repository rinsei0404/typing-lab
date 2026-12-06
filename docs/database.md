# データベース仕様

ゲスト用IndexedDBは `typing-lab-v04`、ログイン中は `typing-lab-v04:account:<認証ユーザーUUID>` を使います。現行スキーマは **7** です。`date` は Unix 時刻のミリ秒、プレー内時刻は `performance.timeOrigin` からの浮動小数点ミリ秒です。欠損は `null`、出題順とイベント順は0始まりです。

| ストア | 主キー | インデックス | 用途 |
| --- | --- | --- | --- |
| `sessions` | `id` | `date`、`modeDate=[mode, date]`、`best=[discipline, competitionVersion, status, scoreVersion, score]` | プレーと集計スナップショット |
| `words` | `id` | | 日本語表記・読み・問題集版 |
| `results` | `[sessionId, order]` | `session=sessionId`、`word=wordId` | 出題順、ワード別成績・計測時刻 |
| `events` | `[sessionId, seq]` | `session=sessionId` | スキーマ5までに保存したキーイベントと判定 |
| `eventBlocks` | `[sessionId, offset]` | | 最大256イベントずつの配列。offset順に連結して読みます。 |
| `fastest` | `[scoreVersion, wordId]` | | 競技での最短有効入力時間と同一試行のミス |
| `prefs` | 設定の識別子 | | ゲストDBには共有のゲーム設定・問題集、アカウントDBには同期設定・取得位置・同意の確認値・一括処理の一時停止状態 |
| `syncQueue` | クラウドのプレーUUID | | 送信・取得・削除の永続キュー |
| `cloudCatalog` | クラウドのプレーUUID | | 取得済み概要、削除状態、端末記録の参照 |
| `drafts` 、 `draftEvents` | `session.id` 、 `[sessionId, seq]` | | 途中終了の復旧用チェックポイントと追加イベント |

## レコード

- **Session**。`id` は UUID。`mode` は `competition`、`custom`、`practice` のいずれか。`practice` は練習の `targets/style/count/density`。`date`、`status`（`complete`／`interrupted`）、`reason`（`target`／`escape`／`focus`／`pool`）、`timeOrigin`、`start`（第一問 DOM 更新完了）、`end`（完走・中断時刻）、`elapsed`（表示から最後の正打鍵まで）、`focus`（種類・時刻）を保存します。成績は `n/k/m`、`wpm/nwpm/anwpm/accuracy/nAccuracy/score`、`initial/firstCorrect/rkpm/nrkpm`、`priorBest/theoretical/historicalWords/fallbackWords` です。`settings` のスナップショットと `gameVersion/romanVersion/scoreVersion` を保存します。練習の `score/anwpm/priorBest/theoretical/scoreVersion` は `null`、カスタムの `priorBest/theoretical` は `null` です。
- **Word**。`id` は `[version, text, reading, min, questionMode]` を JSON 文字列化したもの。`text` と `reading` は表示文と正規化済み読み。`min` は最短打鍵数。
- **WordResult**。 `sessionId/wordId/order/n`、`switchAt/displayAt/frameBeforePaint/followingFrame`、`firstAt/firstAttemptAt/firstCorrectAt/lastCorrectAt`、`path`（実際に受理したローマ字列）、`offeredPath`（練習で最初に表示した経路、通常では `null`）、`k/m/complete/rkpm/nrkpm`。出題・実入力の回数は保存した2つの経路から再集計します。
- **KeyEvent**。 `id = sessionId + ':' + seq`、`sessionId/wordId/order/seq/type/phase`、`time/handledAt`、`key/code/repeat/shift/ctrl/alt/meta/composing`、`judgment`（`correct`、`miss`、`control`、`repeat`、解放時は `null`）、`position/candidates/preferred`（入力前の受理済み打鍵数、有効キー候補、優先表示キー）、`path`（正打鍵時は入力後の受理済み経路、それ以外は入力前）、`input`（判定用に正規化した文字）、`downId`（解放またはリピートの元の押下ID）。出題前と終了後の解放では出題順・ワードIDは `null`。順番をまたいだ解放は、その時点の出題情報と元の `downId` の両方を持ちます。

完全な型定義は `src/types.ts` にあります。

### v0.5 で追加したリプレイ用フィールド

| フィールド | 記録内容 |
| --- | --- |
| `WordResult.initialDisplay` | 出題時のローマ字表示。各問題につき1回保存します。 |
| `KeyEvent.displayTail` | 別表記の受理で表示経路が変わった場合の新しい未入力接尾辞。受理済み `path` と連結すればその時点の表示になります。 |
| `KeyEvent.normalized` | 正打鍵を受理した直後の正規化進捗。現在の入力判定を使わずにゴーストと比較するために保存します。 |

3フィールドは任意です。旧プレーは既存の `offeredPath`、`preferred`、`path`、イベント時刻と `seq` から確定できる範囲で再生します。`displayAt` は出題順、完了時刻は `complete` と `lastCorrectAt`、押下と解放の関係は `downId` で再構築します。リプレイの索引、タイムライン、Flight Time・重複時間などは計算し直します。

## 保存・移行・再集計

- プレーデータ、ワード定義、最速キャッシュは単一の書き込みトランザクションで保存します。スキーマ6でのプレー保存と復元は、打鍵ログを順序付きブロックで書き込みます。既存のログは起動時に書き直さず、旧ストアから従来の順序で読み出します。JSON出力、クラウド転送、分析は元のイベント配列を使います。トランザクション完了後に「保存済み」と表示します。
- 各種記録は共通のストアを使い、`modeDate` で分けて読み込みます。正式な自己ベストは同じ種目・競技規則・スコア方式の競技完走記録から取得します。`fastest` は競技を完走したプレー内の完了ワードで更新します。スキーマ5への更新時に既存記録から再構築します。理論スコアはこのキャッシュを同じ問題 ID で参照します。
- 生ログバックアップの外枠は `{"format":"typing-lab","version":3,"plays":[...]}` です。各プレーが `session, words, results, events` を持ち、復元時に競技用キャッシュを再構築します。競技の終了条件と問題集の版を検証し、出題した問題を標準問題集と照合します。カスタム・練習のスコア関連欄も検証します。全生データには各プレー当時の設定と実際に出題した問題が入ります。現行の問題集は別に出力できます。
- 復元では形式、バージョン、各フィールド、参照整合性、件数、順序を検証します。ファイル内で同一プレーIDが重複したらファイルを拒否します。ストレージに存在するプレーIDは全体をスキップします。新規プレーが既存の問題IDと矛盾する場合は復元全体をロールバックします。保存済みの理論スコア・当時の自己ベスト差はスナップショットを維持します。
- CSVは表示中の期間・絞り込みで出力します。時間は列名に記載した単位、率は0〜1。内部精度を保持し、UTF-8 BOM付きで出力します。
- 全削除は確認後にプレー、ワード、結果、イベント、最速キャッシュをまとめて消去します。現在の設定と問題集は維持します。

## 互換性とバージョン管理

v0.5 は v0.4 のデータベースをそのまま開き、両バージョンの JSON v3 を復元できます。旧版の `typing-lab` と `typing-lab-v03` は対応する旧版の HTML で参照できます。現行はスキーマ6、バックアップ形式3、スコア方式2、ローマ字規則1、競技規則1です。`gameVersion` で当時のゴースト方式を選択します。競技の固定問数・標準問題集を今後変更する場合は、競技規則と該当問題集の版を更新します。設定は `prefs` の `settings` に保存し、`correctSound` と `missSound` はそれぞれ `enabled`・0〜1の `volume`、`countdown` は0〜5秒の整数です。

## 出題条件とペース目標

- `session.questions` に選択した `modes`（`words/simple/short/long`）と `length`（`{min,max}` または制限なしの `null`）を保存します。競技では選択した1種目を `discipline` に、競技規則を `competitionVersion` に記録します。
- `goal` は `{unit,value}` です。競技と練習は `questions`、カスタムは `keys` です。`sources` には選択モードごとの問題集の版と `standard`（標準問題集かどうか）を保存します。`results.order` が実際の出題順です。
- `paceTarget` は競技・カスタムで使った目標 Score、ペース設定が無効の場合と練習は `null` です。`prefs.question-filter` は最近の出題条件、`prefs.question-decks` は編集したモード別問題集、`prefs.launch` はホームの種目・カスタム目標・ペース設定です。

## v0.6 のオンライン保存

ローカルは同じ IndexedDB（スキーマ4）と JSON v3 を使います。アカウント作成後にクラウド保存へ同意し、個別に選んだプレーを Supabase に保存します。ダウンロードした記録はメモリーでリプレイするか、既存形式の JSON として出力できます。端末の履歴に入れるには、既存の「バックアップから復元」を使います。

クラウドのテーブルとバケットは [SQL マイグレーション](../supabase/migrations/202612020001_typing_lab_cloud.sql) で作成します。`AUTH_USERS` は Supabase が管理する `auth.users` です。`LOG_OBJECT` は非公開バケット内のオブジェクトで、その関係はストレージポリシーと完了時の検査で管理します。

```mermaid
erDiagram
    AUTH_USERS ||--o| PROFILES : owns
    AUTH_USERS ||--o{ CONSENTS : gives
    AUTH_USERS ||--o{ SESSIONS : owns
    AUTH_USERS ||--o{ PROBLEMS : owns
    SESSIONS ||--o{ WORD_RESULTS : includes
    PROBLEMS ||--o{ WORD_RESULTS : describes
    SESSIONS ||--|| LOG_FILES : tracks
    LOG_FILES ||..o| LOG_OBJECT : references
    PROFILES {
        uuid user_id PK
    }
    CONSENTS {
        uuid user_id PK
        text purpose PK
        int version PK
    }
    SESSIONS {
        uuid user_id PK
        uuid id PK
        jsonb session_data
    }
    PROBLEMS {
        uuid user_id PK
        text problem_key PK
        jsonb word_data
    }
    WORD_RESULTS {
        uuid user_id PK
        uuid session_id PK
        int result_order PK
        text problem_key FK
    }
    LOG_FILES {
        uuid user_id PK
        uuid session_id PK
        text state
        text raw_sha256
    }
```

| `public` のテーブル | 内容 |
| --- | --- |
| `typing_lab_profiles` | Auth UUID、表示名、作成・更新日時。アカウント作成日時は Auth にあります。 |
| `typing_lab_consents` | ユーザー・目的・版単位に有効状態と日時。研究用途の提供は無効です。 |
| `typing_lab_sessions` | JSON v3 のプレー概要。日時は Unix ミリ秒、プレー内時刻は従来仕様どおり。競技／カスタム／練習、競技種目、規則版・Score 方式を個別に保存します。完了問の有効時間は問題別の記録から `adjustedTime` で再計算します。 |
| `typing_lab_problems` | 問題IDの SHA-256 をキーとするユーザー内の重複排除。問題集版・日本語・読み・最短打鍵数のスナップショットを保存し、標準問題集とカスタムを扱います。 |
| `typing_lab_word_results` | 出題順と問題参照、入力経路、初回・完了時刻、各種速度。既存のペース差はセッションの目標と問題時刻から再計算します。 |
| `typing_lab_log_files` | ログ形式、件数、サイズ、メタデータとログの SHA-256、保存状態・確定日時。ユーザーとプレーの UUID から非公開バケット内のパスを決定します。 |

ユーザーIDを複合主キー・外部キーに含め、セッションからワード・ログへの参照も同じ所有者に制約します。履歴用インデックスは所有者・プレー日時・UUID、競技集計用にはモード・種目・競技規則とスコア方式の版を含めます。標準問題の定義はブラウザと既存問題集が管理し、クラウドのプレーはその記録時点の問題を持ちます。スコアはクライアント由来の参考値です。

既存の UUID はそのままクラウド ID として使い、旧形式の文字列 ID は名前空間を加えた SHA-256 から UUID に変換します。元 ID は端末・バックアップに保持します。クラウドで同じ所有者・同じ ID を保存する際は、概要とログの SHA-256 が一致するときだけ再試行として受け付けます。

### 保存と削除の状態

```mermaid
stateDiagram-v2
    [*] --> pending: DBへ概要とログ情報を登録
    pending --> ready: オブジェクトの存在・所有者・サイズを検証
    pending --> deleting: 削除を開始
    ready --> deleting: 削除を開始
    deleting --> [*]: Storageの削除後にDBを削除
```

アップロードは同意状態確認、DB 予約、gzip 保存、完了確定の順です。処理がオブジェクト保存の直後で止まった場合は、再試行時に既存オブジェクトをダウンロードしてハッシュを照合します。ダウンロードは保存済み状態のみをゲームに表示し、ログとメタデータのハッシュ・件数・参照を再検証します。削除途中はダウンロード可能な記録一覧から外れ、削除の再試行を表示します。Storage オブジェクト削除完了後、DB のプレーと、他から参照されていない問題を削除します。

ログは UTF-8 JSON の `{version:1,events:[…]}` を gzip 圧縮したものです。元の JSON v3 の定義済みフィールドを復元できます。クラウドの上限は1件につき圧縮後2 MiB、展開後24 MiB、50,000イベント、1,000問です。展開ストリームを上限付きで読んでから解析します。端末のみの保存は従来の制約に従います。 [セキュリティ仕様](security.md)

## v0.6.2 のゴースト対戦

- `sessions.mode = 'ghost'` の記録に、相手ID・表示名・共有元の種別・相手Score・勝敗の要約を追加します。`ghostOpponents` ストアにはその対戦を再表示するための相手スナップショットをセッションIDで保存します。本人のイベント、成績、相手スナップショットは同じトランザクションで確定します。対戦を端末から削除する際は、そのスナップショットも削除します。同じ相手との再戦も各対戦のスナップショットを保持します。
- JSONバックアップは形式 v3 のまま、通常の `plays` と並ぶ任意の `ghostPlays` に対戦を出力します。復元時にID・出題順・スナップショット・勝敗を照合します。v0.6.1 は従来の `plays` を読み込みます。対戦コードはバックアップに含めません。
- 対戦はIndexedDBとJSONに保存し、既存のクラウド自動保存と端末間同期の対象外とします。通常競技の自己ベスト・理論値の集計や練習候補の抽出からも除外します。分析画面で対戦のみ、または競技・カスタムとの横断集計を選べます。
- 共有用ゴースト形式 v1 は、種目、日時、全体成績、出題順どおりの問題と読み、問題ごとの表示・初打鍵・完了時刻、正打鍵ごとの確定した読みの位置、ミス時刻を保持します。時刻は最初の問題表示からのミリ秒です。本人だけが閲覧可能なクラウド記録と独立した要約で、受取側の履歴には必要な相手データだけを記録します。

### v0.6.2.1 の対戦方式と表示設定

対戦方式は `session.ghost.raceMode` に `word` または `cumulative` として保存します。項目のないv0.6.2の対戦は累積レースとして表示します。IndexedDBはスキーマ7、対戦を含むJSONバックアップは形式v3を引き続き使います。端末の表示設定（標準方式・カーソル・下線・ミス演出・ラウンド表示・進捗バー）はアプリの設定に保存します。共有に使うプレーのメタデータには含めません。旧設定で対戦詳細を非表示にしていた場合は、設定変更まで進捗バーのみ表示する選択を引き継ぎます。

対戦コードの共有形式はv1です。進捗を現在表示するローマ字に写す処理は端末内で行います。既存のSupabaseテーブル、RPC、コード、共有URLを使います。

## v0.6.1 の同期

追加マイグレーション `202612020002_typing_lab_sync.sql` は既存の確定済み・削除途中の記録から `typing_lab_sync` を作成します。主キーは `(user_id, play_id)`、検索用インデックスは `(user_id, revision)` です。`typing_lab_sync_changes` は認証から所有者を決定し、指定したリビジョンより新しい概要を100件ずつ返します。従来の保存・削除RPCを使うクライアントもトリガーで更新を記録します。移行トランザクションはバックフィル前にsessionsとlog filesを `SHARE ROW EXCLUSIVE` でロックし、旧版の読み取りを許可しながら書き込みを完了まで待たせます。revisionは内部の記録関数が所有者別のトランザクションロックを取った後に割り当てます。別所有者のrevisionやロールバックによる番号の空きは許容します。同じブラウザでスキーマ6を開いた後に旧スキーマを要求するHTMLも使う場合は、別のブラウザプロファイルを使います。gzip の中身とJSON v3の形式はそのままで、途中終了の `interruption` は任意フィールドです。

自動保存を許されたプレーは、端末のプレーと同じトランザクションで `syncQueue` に登録します。明示的な一括送信では、送信先と読み出し元をプレーごとに固定します。キューには操作、状態、再試行回数と日時、エラー、一括処理IDを保存します。Web Locksでタブ間を直列化し、一時的な通信失敗は最大6回の試行まで指数バックオフします。容量のエラーでは同じアカウントへの自動送信を保留します。失敗した記録は端末の履歴に残ります。

概要はアカウント別IndexedDBでページごとにカタログ・送信キュー・必要な端末削除・カーソルを1トランザクションで確定します。中断後は最後に確定したカーソルから再開します。概要の受信で生ログはダウンロードしません。選んだ記録を取得すると、SHA-256と形式を検証して端末の同じ履歴へ入れ、スコアや分析に反映します。同一IDは重複登録せず、照合時にハッシュが異なれば両方を維持します。内容を確認・保全する場合は、端末の設定で全生データ JSON、アカウント画面でクラウド側の JSON を出力します。

削除は端末のみ、クラウドのみ、両方を選べます。クラウド削除は `deleting` の予約、Storage ファイル削除、DB確定の順です。登録前のIDにも削除済みの印を残し、古い送信キューからの再作成を止めます。差分の `deleting` は送信停止に使い、端末の記録は両方の削除が `deleted` として確定してから削除します。削除の途中で失敗した場合は再試行でき、ゲストから送ったプレーの元データはゲスト履歴で管理します。

削除済みとして残す情報はユーザーとプレーのUUID、source IDから算出した `source_key`、リビジョン、状態、端末削除指定です。UUIDのsource IDは正規化して使い、旧IDは既存クライアントと同じハッシュ方式でUUIDに変換します。新規登録のクラウドIDはこの値に一致させます。旧版で既に登録されたIDが算出値と異なる場合でも、既存行とオブジェクトのIDを維持し、その登録IDで削除できます。削除後は同じsource IDを別のクラウドIDで予約しても拒否します。クラウドのみ削除した記録は端末・JSONで保管できます。旧版、バックアップ、明示的な再保存操作を含め、同じ記録のIDをクラウドに再登録することはできません。

中断復旧用のチェックポイントは有効な入力があるプレーで、約4秒間隔のアイドル時に、概要と前回以降のイベントを別トランザクションで記録します。正常終了ではプレー確定と同時に除去します。クラッシュなどでは最後に確定した情報までを「復旧」として端末に残します。
