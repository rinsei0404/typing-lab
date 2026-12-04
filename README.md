# Typing Lab v0.6.1

日常のタイピングに活かせる速度、正確さ、安定性を測る日本語ローマ字タイピングアプリです。通常プレーでは問題ごとに初回入力まで1秒の猶予があり、難しい並びは練習モードで繰り返し入力できます。ブラウザ内に正打鍵・ミス・押下・解放を保存し、履歴、キー、N-gram、ワードの分析に使います。

## Windows で遊ぶ

1. ZIP を任意のフォルダーに**すべて展開**します。単体の HTML をダウンロードした場合は、直接そのファイルを使えます。
2. `dist/index.html` を通常プロファイルの最新版 Microsoft Edge または Google Chrome で開きます。
3. IME をオフにし、`Space` または「プレーを開始」を押します。開始までの時間は既定の3秒から0〜5秒に変更できます。`Esc` で中断します。
4. 結果画面で「保存済み」を確認してください。終了キーの解放記録を待つため、最大約650 ms後に保存を開始する場合があります。
5. 記録を移すときは、設定から「全生データ JSON」を出力し、移行先で「バックアップから復元」を選びます。現行問題集は設定から別に出力できます。

設定では正打鍵音とミス音を個別にオン・オフし、音量を調整して試聴できます。既定は正打鍵音オフ、ミス音オンです。

ホームで「競技」または「カスタム」を選びます。競技は標準問題集から抽選し、単語30問、単文15問、短文10問、長文2問のうち、選択した1種目を完了すると終了します。

カスタムでは出題モードを複数選択し、終了条件となる最短打鍵数を指定できます。条件に達した問題の最後まで入力します。「文字数を制限」をオンにすると、表示文字数の最小〜最大で候補を絞れます。例えば「単文」だけを選んで最小10・最大20にすると、10〜20文字の単文を出題します。句読点と文中の空白も数えます。条件に合う問題や総打鍵数が不足する場合は、ホームで理由を確認できます。

競技とカスタムでは目標 Score を指定してペースゴーストを表示できます。競技では選択中の種目の自己ベストを目標にもできます。ゴーストの位置とペース差は出題ごとにリセットします。結果画面では問題別と累積の差を確認できます。ローマ字は1行で表示され、長い問題では実際の入力位置を追って横にスクロールします。

### 既存の記録

v0.6.1 は IndexedDB をスキーマ6に更新します。今後の打鍵ログはまとまりにして保存します。これまでの履歴と設定はゲスト側に残ります。ログイン中の新しいプレーはそのアカウントの端末履歴に保存されます。v0.4〜v0.6.1 のプレーバックアップは形式 v3 です。v0.3.1 以前の記録は対応する旧版の HTML で参照できます。旧版の問題集 JSON は引き続き読み込めます。

配布 HTML は CSS、JavaScript、分析ワーカー、初期問題集をすべて内包します。ダウンロード済みの HTML はブラウザだけでオフライン起動できます。IndexedDB はブラウザのプロファイルとストレージ領域に依存するため、同じブラウザ・プロファイルとファイル位置を使用してください。ファイルや環境を変える前は JSON でバックアップしてください。

## 競技・カスタム・苦手特化練習

- **競技とカスタム**は完了ワードの有効入力時間で ANWPM と Score を算出します。各問の最初の有効入力試行が1秒以内なら、初回入力を待った時間は Score に入りません。WPM・NWPM・RKPM・NRKPM も確認できます。カスタムの Score はその出題条件での参考値です。
- **練習**では、1〜4打鍵の対象を1行に1件ずつ入力します。集中練習は対象が多い問題、複合練習は同じ経路に複数の対象が入る問題、実践練習は長めの日常文を使います。出題数と対象を含む問題の割合を調整できます。ホームと同じ出題モード・文字数条件を使い、条件内の候補が不足すると理由を表示します。キー・N-gram・ワードの分析からも対象を指定して開始できます。
- 練習リザルトには、出題・実入力の回数、打鍵間隔、ミス率、速度と正確性の推移を表示します。練習後に競技またはカスタムでプレーし、練習履歴からリザルトを開くと、前後の同条件の打鍵を比較できます。対応する標本が少ない場合は「標本不足」と表示します。
- 履歴では「競技」「カスタム」「練習」を切り替えられます。競技の自己ベスト、平均、中央値、推移、理論スコアの対象は同一種目の記録です。カスタムと練習の履歴は、出題モードと文字数条件で絞り込めます。
- 「完走率」では、終了状態ごとの初打鍵、打鍵間隔、停滞、ミス、ロールオーバーを期間・モード・種目で比較できます。入力試行のある途中終了は打鍵分析の対象になり、履歴の正式なスコア集計は完走を対象にします。
- 「安定性」では打鍵間隔の分布と時間推移、固定・相対基準での停滞を確認できます。「N-gram」の「詳細指標」ではミスを含まない区間や高次の追加遅延を確認できます。「文脈」では対象の前後の打鍵、出題内の位置、出題モード別に集計します。

## リプレイと押下分析

- 結果または履歴から「リプレイ」を開きます。再生・一時停止、速度変更、時刻のシーク、イベントのコマ送り、問題・ミス・停滞へのジャンプができます。タイムラインをドラッグするか秒数を入力すると、区間を指定して繰り返せます。
- キーボードでは同時押下、正打鍵、ミス、次の入力候補を確認できます。タイムラインの棒は観測された押下から解放までです。v0.4 の一部は当時のローマ字の残り表示を持たないため、記録済みの入力・次キーが表示され、未記録の部分は注記されます。
- 「押下分析」ではロールオーバー率・Flight Time・実際の押下重複・同時押下数を見られます。N-gram の「出現場面」では前後のキー、ミス、ロールオーバーなどで絞り込み、任意の2場面を揃えた時間軸で比較できます。「ワード分析」の「入力場面」からは対応する問題へ移動できます。

## Windows・VSCode で開発する

Node.js 22 または24と npm を用意し、ZIP内の `typing-lab` フォルダーを VSCode で開きます。統合ターミナルで実行します。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
```

初回の依存取得にはネット接続が必要です。再ビルド後は `dist/index.html` を再読み込みします。上記では PowerShell のスクリプト実行ポリシーに影響されにくいように `npm.cmd` を使っています。

ブラウザ統合テストを実行する場合は Python 3 と Playwright を用意します。

```powershell
py -m pip install playwright
py -m playwright install chromium
py test/browser.py
py test/replay_browser.py
py test/playback_browser.py
```

導入済みの Chromium を試す場合は環境変数 `CHROMIUM_PATH` に実行ファイルを指定できます。統合テストは一時ブラウザプロファイルを使い、普段の保存データには触れません。

## 招待制のクラウド保存

接続設定済みの HTTPS 版または localhost 版の「アカウント」から、招待の承認、ログイン、パスワードの再設定、表示名の変更ができます。招待制と研究用途への提供無効の設定を継続します。 [Supabase の設定と権限](docs/security.md#supabase-ダッシュボードで行う作業)

1. クラウドへ送信するには、アカウント画面で「クラウド保存に同意して有効にする」を選びます。手動保存を使う場合はアカウント画面で対象を選び、送信先を確認します。
2. 「新しいプレーを自動保存」をオンにすると、プレーの記録を端末に確定したあと、クラウドへ順に送ります。途中終了と練習を含むかを個別に設定できます。通信が切れた場合は、同じアカウントで再接続するか、アプリを開き直すと待機中の送信が再開します。
3. 「今すぐ同期」でクラウドの概要を取得します。「概要を自動同期」をオンにすると起動、ログイン、再接続の際にも更新します。自動保存と自動同期の初期値はオフです。別の端末で履歴や分析に含めたいプレーは「この端末に取得」を選びます。取得済みのログはオフラインで使えます。同じ端末でのログアウト中はゲスト履歴を表示します。
4. 過去プレーは「端末の記録をまとめて保存」で、元の履歴、期間、モード、終了状態を指定します。「対象を確認」で件数・容量見積・宛先を見て、必要な分だけ送信します。失敗した項目は個別に再試行できます。個人の圧縮ログ容量とDB使用量の目安をアカウント画面に表示します。
5. 削除時は「端末のみ」「クラウドのみ」「両方」を選びます。クラウドのみを削除するとその端末の記録は残ります。同じIDは削除後に再送信できません。端末側の内容は設定の「全生データ JSON」で控えられます。「両方」を選ぶと、同期したほかの端末からも取得済みの記録が消えます。 [同期と削除の詳細](docs/database.md#v061-の同期)

### ローカルから接続する

Supabase 側を設定した後に、PowerShell で次を実行し、ブラウザで `http://127.0.0.1:8000/` を開きます。起動したターミナルで `Ctrl+C` を押すとサーバーが止まります。

```powershell
$env:TYPING_LAB_SUPABASE_URL = 'https://nzuguailwzdapqnsstfq.supabase.co'
$env:TYPING_LAB_SUPABASE_PUBLISHABLE_KEY = Read-Host 'Supabase Publishable key'
npm.cmd run build
Remove-Item Env:TYPING_LAB_SUPABASE_URL, Env:TYPING_LAB_SUPABASE_PUBLISHABLE_KEY
py -m http.server 8000 --bind 127.0.0.1 --directory dist
```

### 実サービスなしで確認する

`npm.cmd test` はローカルの PostgreSQL（PGlite）でマイグレーション・RLS を検証します。ブラウザのクラウド試験は次の架空の接続先を使い、Playwright がすべての Supabase 応答を置き換えます。テスト終了後に `npm.cmd run build` で通常の端末保存版を再生成できます。

```powershell
$env:PAGES_BASE_PATH = '/typing-lab/'
$env:TYPING_LAB_SUPABASE_URL = 'https://typing-lab-test.supabase.co'
$env:TYPING_LAB_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_browser_fixture_only'
npm.cmd run build:public
py test/cloud_browser.py
py test/sync_browser.py
Remove-Item Env:PAGES_BASE_PATH, Env:TYPING_LAB_SUPABASE_URL, Env:TYPING_LAB_SUPABASE_PUBLISHABLE_KEY
npm.cmd run build
```

## Web 公開用ビルド

v0.6.1 のクラウド対応版を反映する際は、現在のSupabaseプロジェクトに追加SQLを先に適用します。 [管理者の作業手順](docs/security.md#v061-の追加マイグレーション)

公開用ビルドは `npm.cmd ci`、`npm.cmd run build:public` の順で実行します。`dist/index.html` に CSS、JavaScript、分析ワーカー、初期問題集が入ります。計測と解析はブラウザ内で処理し、接続設定のある版では認証・クラウドの操作時にSupabaseへ接続します。`dist/` は Git の管理対象外です。

`npm run build:public` のベースパスは既定で `/` です。サブディレクトリに配信する場合は `PAGES_BASE_PATH` に `/typing-lab/` のようなパスを指定します。GitHub Actions では GitHub Pages の設定からこの値を取得します。ローカルファイルとして開く場合は `npm.cmd run build` で配布用 HTML を生成できます。

### Cloudflare Pages

1. Cloudflare のダッシュボードで **Workers & Pages** を開き、**Create application → Get started → Drag and drop your files** を選択します。
2. プロジェクト名を付け、展開した `dist` フォルダーを指定してデプロイします。
3. 発行された `https://<プロジェクト名>.pages.dev/` をブラウザで開き、ゲームの開始と保存を確認します。このURLを共有できます。

[Cloudflare Pages Direct Upload の手順](https://developers.cloudflare.com/pages/get-started/direct-upload/)

### GitHub Pages

#### 初回公開

1. GitHub で公開先のリポジトリを開きます。新しく作る場合は、**New repository** で名前を入力し、公開範囲に **Public** を選びます。公開に使うブランチは `main` です。
2. リポジトリの **Settings → Pages** を開き、**Build and deployment** の **Source** で **GitHub Actions** を選びます。ワークフローはリポジトリの `.github/workflows/pages.yml` に入っています。
3. ソースを `main` にコミットしてプッシュすると、**Actions** タブの **Deploy Typing Lab to GitHub Pages** が実行されます。空のリポジトリで Pages の設定がまだ表示されない場合は、初回のプッシュ後に手順 2 を行い、同じワークフローを開いて **Run workflow → main → Run workflow** を選びます。
4. 成功後、**Settings → Pages → Visit site** で公開ページを開きます。通常の公開 URL は `https://<ユーザー名>.github.io/<リポジトリ名>/` です。ワークフローは実際の公開パスを使ってビルドし、デプロイ後に公開 URL の HTML とベースパスを確認します。

#### 更新と動作確認

ソースを変更したら `npm.cmd test` で確認し、変更を `main` にプッシュします。以後もプッシュのたびに Actions がテスト・ビルド・公開を行います。進捗やエラーは **Actions** タブで該当の実行を開くと確認できます。

公開 URL でプレーし、リザルトに「保存済み」と表示されることを確認します。ページを再読み込みして **履歴** に記録が残っていることを確認し、別のブラウザプロファイルで同じ URL を開くと保存領域が分かれていることを確認できます。

公開前に同じ構成をローカルで試す場合は、Python と Playwright を用意したうえで、次を実行します。テストが一時 HTTP サーバーを立ち上げ、`/typing-lab/` で起動、保存、再読み込み、プレーヤー間の保存領域の分離を確認します。

```powershell
$env:PAGES_BASE_PATH = '/typing-lab/'
npm.cmd run build:public
py test/replay_browser.py
Remove-Item Env:PAGES_BASE_PATH
```

[GitHub Pages の公開元設定](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

### Web 版に既存データを移す

プレーデータは、閲覧者が使うブラウザのプロファイルとサイトのオリジンごとに IndexedDB に保存されます。同じ端末で同じブラウザプロファイルを使う場合は、同じサイトの端末履歴を共有します。打鍵ログや成績のオンライン送信は、クラウド保存に同意して個別に選んだときに行います。ファイル版から Web 版に記録を移すには、設定から「全生データ JSON」を出力し、Web 版の設定で「バックアップから復元」を選びます。

将来、研究用の収集を追加する場合は、同意画面と送信対象・目的・扱いを既存の保存処理から分離して追加できます。現状でもスコア式・ローマ字判定・ゲームの版を各プレーに保存しており、異なる版のデータを判別できます。

## 問題集

初期問題集は、各100問の4ファイルです。

| 出題モード | ファイル | 内容 |
| --- | --- | --- |
| 単語 | `data/words.json` | 単語・熟語 |
| 単文 | `data/simple.json` | 一つの動作や状態を表す文 |
| 短文 | `data/short.json` | 複数の節を含む文章 |
| 長文 | `data/long.json` | 約100文字のまとまった文章 |

設定で「編集する出題モード」を選び、「問題集を交換」または「問題を追加」で、そのモードに UTF-8 の JSON を読み込めます。「初期問題集に戻す」と「現在の問題集 JSON」も選択中のモードに適用します。追加では現在の問題集の版と既存問題の識別子を維持します。編集した問題集はカスタムと練習に適用します。

```json
{
  "version": "my-words-1",
  "words": [
    {"text": "抹茶の香り", "reading": "まっちゃのかおり"},
    {"text": "夜の図書館", "reading": "よるのとしょかん"}
  ]
}
```

| 項目 | 制約 |
| --- | --- |
| `version` | 空白だけを除く1〜80 UTF-16コード単位の文字列。内容を差し替えるときは版を変えると、履歴で区別できます。 |
| `words` | モードごとに1〜5,000件。追加の場合はそのモード内で重複を取り除いた後の合計が5,000件までです。 |
| `text` | 表示する日本語。漢字を含められます。空白だけを除く240 UTF-16コード単位以下。前後の空白と Unicode の正規化後に同じ表示文が重複した場合は先頭を採用します。 |
| `reading` | 前後の空白を除き、NFKC 正規化後に1〜160文字。ひらがな、カタカナ（半角を含む）、印字可能な ASCII の英数字・記号・文中の半角空白が使えます。漢字の読みはかなで書きます。改行、タブ、絵文字、ローマ字表にないかなや記号は読みとして使えません。 |

`reading` はかなで指定すると複数の入力経路を利用できます。例えば「し」は `si`・`shi`・`ci`、「しゃ」は `sya`・`sha` など、「っ」は後続子音の重複や `xtu`・`ltu` などに対応します。「ん」は文脈により `n`、`nn`、`xn`、`n'` が使えます。`ー` は `-`、`、` は `,`、`。` は `.`、`「」` は `[]`、`・` は `/` に対応し、全角の `！？` は `!?` に正規化されます。`reading` に ASCII だけを入れた箇所はその文字を直接入力します。 [ローマ字判定仕様](docs/metrics.md#ローマ字判定)

作成時は、文章を自然に区切り、表示と読みを一対一で照合し、同じ文の重複を除いてください。複数モードで同じ表示文が候補に入ると、単語・単文・短文・長文の順で最初の1問を使います。カスタムでは、出題条件内の最短打鍵数の合計が指定した目標以上必要です。「練習」の「問題集の網羅率」では、条件内で対象を含められる問題の割合と優先表記での出現回数を確認できます。

旧版の日常文2,080問のソースは `data/legacy/daily-deck.ts` に、旧版の60問は `data/sample.json` に保管しています。旧版で読み込んだ問題集を使う場合は、出力済み JSON を v0.6 の対象モードへ読み込んでください。

## ディレクトリ

| パス | 内容 |
| --- | --- |
| `dist/index.html` | 配布・オフライン起動用の単体HTML |
| `src/main.ts`, `src/view.ts`, `src/index.html`, `src/style.css` | ゲーム画面、分析画面、表示部品 |
| `src/roman.ts`, `src/words.ts` | 入力経路と最短経路、問題集の検証と抽選 |
| `src/play.ts`, `src/types.ts` | イベントレコーダーと保存モデル |
| `src/db.ts`, `src/backup.ts` | IndexedDB、モード別の記録、JSON・CSV |
| `src/cloud-*.ts` | 任意の Supabase 認証、クラウド画面、gzip と整合性の検査 |
| `supabase/migrations/` | PostgreSQL、RLS、権限、非公開 Storage の定義 |
| `src/metrics.ts`, `src/analysis.ts`, `src/worker.ts` | 指標計算、統計量、バックグラウンド集計 |
| `src/pace.ts`, `src/pace-view.ts`, `src/line-plot.ts` | ペース計算、1行表示、グラフ |
| `src/stability.ts`, `src/stability-view.ts` | 打鍵間隔の分布・停滞、安定性画面 |
| `src/replay.ts`, `src/result-view.ts` | ワード別推移、文字別解析、過去比較、停滞分析 |
| `src/playback.ts`, `src/playback-view.ts`, `src/timeline.ts`, `src/speed-view.ts` | 生ログのリプレイ、キーボード、タイムライン、局所速度 |
| `src/motion.ts`, `src/occurrences.ts`, `src/research-view.ts` | 押下・重複の指標、N-gram の出現場面検索と比較 |
| `src/practice.ts`, `src/practice-report.ts`, `src/practice-view.ts` | 練習出題・問題集検索、弱点と転移の分析、練習画面 |
| `data/words.json`, `data/simple.json`, `data/short.json`, `data/long.json` | モード別の初期問題集 |
| `data/legacy/daily-deck.ts`, `data/sample.json` | 旧版の問題集 |
| `scripts/build.mjs` | TypeScript と分析ワーカーを HTML に組み込むビルド |
| `test/` | 人工打鍵テスト、Chromium統合テスト |
| `docs/` | DB仕様、指標・計測仕様、テスト結果・既知事項 |

TypeScript と IndexedDB を採用しています。esbuild は配布HTMLを生成する開発時依存、WASM 版 PostgreSQL は SQL テスト専用です。クラウド版は公式 Supabase Auth クライアントを使います。完走・中断まではメモリに追記し、終了後に端末へまとめて書き込みます。生ログの集計、圧縮・展開、バックアップ処理は Web Worker で実行します。

## 仕様と検証結果

- [データベース仕様](docs/database.md)
- [セキュリティ仕様・Supabase 管理者手順](docs/security.md)
- [スコア・計測・分析仕様](docs/metrics.md)
- [テスト結果・既知事項](docs/verification.md)
