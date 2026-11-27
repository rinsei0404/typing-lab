# Typing Lab v0.2

日本語ローマ字タイピングの計測アプリです。入力経路による打鍵数の差を正規化してスコアを出し、ブラウザ内に正打鍵・ミス・押下・解放の記録を保存します。分析は履歴、論理キー、連続入力、ワードの各画面から行えます。リザルトで累積スコアの推移と、入力位置ごとの打鍵間隔・ミスを確認できます。

## Windows で遊ぶ

1. ZIP を任意のフォルダーに**すべて展開**します。単体の HTML をダウンロードした場合は、直接そのファイルを使えます。
2. `dist/index.html` を通常プロファイルの最新版 Microsoft Edge または Google Chrome で開きます。
3. IME をオフにし、`Space` または「プレーを開始」を押します。3秒後に出題を開始します。`Esc` で中断します。
4. 結果画面で「保存済み」を確認してください。終了キーの解放記録を待つため、最大約650 ms後に保存を開始する場合があります。
5. 記録を移すときは、設定から「全生データ JSON」を出力し、移行先で「バックアップから復元」を選びます。現行問題集は設定から別に出力できます。

### v0.1 から更新する

同じブラウザの同じプロファイルで従来と同じファイル位置・同じサイトのオリジンを使う場合は、アプリのHTMLをv0.2に差し替えて再読み込みしてください。DBスキーマ2とバックアップ形式1を維持しているため、保存済みの成績と生打鍵を引き継ぎます。更新前に旧版で JSON を出力しておくと、別フォルダーやWeb版に移るときも復元できます。現在のテーマなどの設定と現行問題集はプレーデータとは別に管理されます。

配布 HTML は CSS、JavaScript、分析ワーカー、仮問題集をすべて内包します。起動時の Node.js、サーバー、ネット接続は不要です。IndexedDB はブラウザのプロファイルとストレージ領域に依存するため、同じブラウザ・プロファイルとファイル位置を使用してください。ファイルや環境を変える前は JSON でバックアップしてください。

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
```

導入済みの Chromium を試す場合は環境変数 `CHROMIUM_PATH` に実行ファイルを指定できます。統合テストは一時ブラウザプロファイルを使い、普段の保存データには触れません。

## Web 公開用ビルド

公開用ビルドは `npm.cmd ci`、`npm.cmd run build:public` の順で実行します。`dist/index.html` に CSS、JavaScript、分析ワーカー、初期問題集が入ります。起動後は HTML 内で処理が完結します。`dist/` は Git の管理対象外です。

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

プレーデータは、閲覧者が使うブラウザのプロファイルとサイトのオリジンごとに IndexedDB に保存されます。同じ端末で同じブラウザプロファイルを使う場合は、同じサイトの履歴を共有します。サーバーに打鍵ログや成績は送信されません。ローカルファイル版の記録を Web 版に移したい場合は、ローカル版の設定から「全生データ JSON」を出力し、Web 版の設定で「バックアップから復元」を選びます。

将来、研究用の収集を追加する場合は、同意画面と送信対象・目的・扱いを既存の保存処理から分離して追加できます。現状でもスコア式・ローマ字判定・ゲームの版を各プレーに保存しており、異なる版のデータを判別できます。

## 問題集

`data/sample.json` は初期動作確認用の仮問題60件です。文言、読み、採用基準は将来差し替えられます。設定の「問題集を交換」または「問題を追加」で次の形式を読み込めます。追加では既存問題の識別子を維持できるよう、現在の問題集の版に新しい問題を加えます。

```json
{
  "version": "my-words-1",
  "words": [
    {"text": "抹茶の香り", "reading": "まっちゃのかおり"},
    {"text": "夜の図書館", "reading": "よるのとしょかん"}
  ]
}
```

1〜5,000件、読み1〜160文字、日本語表記240 UTF-16コード単位以下を受け付けます。半角カナを含むカタカナは、NFKC正規化を経てひらがなに変換します。ASCII英数字や対応する打鍵可能な記号も利用できます。表示文が重複した場合は先頭を採用し、同一プレー内の重複を防ぎます。出題は毎回シャッフルし、最短打鍵数の累計が300に達するワードまでを採用します。上の2問は形式例です。最短打鍵数の合計が300未満の問題集では開始ボタンを無効にします。問題を編集した版は新しい `version` を付けると、過去の集計から識別しやすくなります。

## ディレクトリ

| パス | 内容 |
| --- | --- |
| `dist/index.html` | 配布・オフライン起動用の単体HTML |
| `src/main.ts`, `src/view.ts`, `src/index.html`, `src/style.css` | ゲーム画面、分析画面、表示部品 |
| `src/roman.ts`, `src/words.ts` | 入力経路と最短経路、問題集の検証と抽選 |
| `src/play.ts`, `src/types.ts` | イベントレコーダーと保存モデル |
| `src/db.ts`, `src/backup.ts` | IndexedDB、マイグレーション、JSON・CSV |
| `src/metrics.ts`, `src/analysis.ts`, `src/worker.ts` | 指標計算、統計量、バックグラウンド集計 |
| `src/replay.ts`, `src/result-view.ts` | ワード別推移、文字別解析、過去比較、停滞分析 |
| `data/sample.json` | 仮問題集 |
| `scripts/build.mjs` | TypeScript と分析ワーカーを HTML に組み込むビルド |
| `test/` | 人工打鍵テスト、Chromium統合テスト |
| `docs/` | DB仕様、指標・計測仕様、テスト結果・既知事項 |

TypeScript と IndexedDB を採用し、フレームワークと実行時ライブラリーを省いています。esbuild は配布HTMLを生成する開発時依存、TypeScript は型検査用です。完走・中断まではメモリに追記し、終了後にまとめて書き込みます。履歴は日付とプレーIDのインデックスを活用し、生ログの集計・バックアップ処理はワーカーで実行します。

## 仕様と検証結果

- [データベース仕様](docs/database.md)
- [スコア・計測・分析仕様](docs/metrics.md)
- [テスト結果・既知事項](docs/verification.md)
