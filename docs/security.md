# クラウド保存のセキュリティと管理者手順

## 認証とプライバシー

- Supabase Auth の**招待制**を使います。招待メールを確認してパスワードを設定し、以後はメールアドレスとパスワードでログインします。Auth のセッションはブラウザに保持します。表示名とメールアドレスは本人のアカウント画面に表示し、アプリの公開プロフィールには含めません。所有者は Auth の UUID です。
- 招待・再設定のメールリンクはフラグメントで一時トークンを渡します。開いたページはフラグメントからトークンを除き、画面で確認したときだけ Supabase の `verifyOtp` を呼びます。ブラウザ用に `sb_publishable_` キーを使い、Database password、Secret key、`service_role`、管理用トークン、SMTP 情報、実テストアカウントの資格情報はクライアントやリポジトリに置きません。 [認証メールの公式仕様](https://supabase.com/docs/guides/auth/auth-email-templates) · [公開キーと秘密キーの区別](https://supabase.com/docs/guides/getting-started/api-keys)
- 端末保存とクラウド操作を分離します。クラウド保存に同意した状態で個々のプレーを選び、保存先メールアドレスを確認します。通信・圧縮・復号はプレー画面から分離し、アカウント画面にログイン情報を入力する間は打鍵レコーダーが動作しません。認証フォームの内容はバックアップの対象外です。送信するプレー項目は許可リストで抽出します。
- クラウド保存への同意を無効にした後も、既存分の取得・出力・削除ができます。研究同意は別の目的・版として保持できる構造で、v0.6 の DB 制約と画面では有効化できません。打鍵生ログから個人が推定される場合があるため、個人データとして扱います。
- クラウドのリプレイはメモリー内で開きます。ログアウトや別アカウントへの切替時はブラウザ側の通信を中止し、一覧とクラウドリプレイを消去します。受理済みのリクエストはその時点のアカウントに結び付きます。明示的に出力した JSON と、同じブラウザプロファイルで共有される端末の履歴は、本人が管理します。ブラウザのオリジンが同じアプリには同じストレージ境界が適用されるため、同一 GitHub Pages オリジンに置くコードも管理してください。

## RLS、API、Storage

| 対象 | 読み取り | 書き込み・削除 |
| --- | --- | --- |
| アプリの6テーブル | `authenticated` に `SELECT` を明示付与し、RLS で当該行の `user_id = auth.uid()` と確認済みメールを検証。`anon` の付与なし。 | テーブルへの直接の `INSERT`・`UPDATE`・`DELETE` は権限なし。認証済みに明示付与した RPC 内でのみ検証して実施。 |
| DB の RPC | 引数に所有者を取らず、確認済み Auth ユーザーから取得。 | 所有者を変更する RPC は設けず、複合キーと FK も同じ所有者に制限。`SECURITY DEFINER` は空の `search_path` で固定。 |
| 非公開 `typing-lab-logs` バケット | JWT の UUID、`storage.objects.owner_id`、完全一致のパスと本人のログ行を照合。 | 本人・同意済み・予約済みの `pending` だけ作成可能。更新・上書きは拒否。本人の `deleting` だけ削除可能。 |

マイグレーションは `postgres` が `public` スキーマに今後作るテーブルの自動付与を外します。既存テーブルの権限は維持します。アプリのテーブルと RPC は `PUBLIC` を含めて個別に権限を取り消し、必要な操作だけ再付与します。内部関数のスキーマ `typing_lab_internal` は Data API の Exposed schemas に追加しません。Storage の制限は、このバケットに既存の許可ポリシーが重なっても残る restrictive policy で実装しています。 [API の既定権限](https://supabase.com/docs/guides/api/securing-your-api) · [Storage のアクセス制御](https://supabase.com/docs/guides/storage/security/access-control) · [Storage の所有者](https://supabase.com/docs/guides/storage/security/ownership)

`application/gzip` のバケット上限は 2 MiB です。ブラウザは展開前後の容量、SHA-256、JSON v3 の構造と参照を検査します。SQL ではオブジェクトの存在、所有者、MIME 型とサイズを照合して保存を確定します。圧縮内容とスコアは送信者が生成するため、ハッシュは破損と同じ ID の内容差を検出する用途に限ります。公式ランキングなどへ利用する場合は別の信頼モデルが必要です。 [データベースの状態遷移](database.md#保存と削除の状態)

## Supabase ダッシュボードで行う作業

1. 対象プロジェクトを開き、**SQL Editor → New query** にマイグレーションの全文を貼り付けて一度実行します。続けて **Storage → Buckets** で `typing-lab-logs` が非公開か確認します。**Data API** の Exposed schemas は `public` を使い、**Automatically expose new tables** の項目があればオフにします。初回の実環境検証まではテストデータだけを使います。 [対象の Supabase プロジェクト](https://supabase.com/dashboard/project/nzuguailwzdapqnsstfq) · [SQL マイグレーション](../supabase/migrations/202612020001_typing_lab_cloud.sql)
2. **Authentication** の設定でメールログインと **Confirm email** をオンにし、**Allow new users to sign up** と匿名ログインをオフにします。**URL Configuration** の Site URL に公開 URL を登録します。ローカル実通信用の必要がある間だけ Redirect URLs に `http://127.0.0.1:8000/` を追加します。ワイルドカードの登録は不要です。 [公開 URL](https://rinsei0404.github.io/typing-lab/) · [Auth 設定](https://supabase.com/docs/guides/auth/general-configuration) · [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)
3. **Authentication → Emails** の **Invite user** と **Reset password** のテンプレートで、リンクを以下の形式にします。招待は Site URL、再設定はアプリから送ったリダイレクト先を使います。招待をローカルで承認する場合は、非公開テストの間だけ招待テンプレートの `{{ .SiteURL }}` を `http://127.0.0.1:8000/` に置き換え、検証後に元へ戻します。 [テンプレート変数](https://supabase.com/docs/guides/auth/auth-email-templates)

   ```html
   <!-- Invite user -->
   <a href="{{ .SiteURL }}#account&amp;token_hash={{ .TokenHash }}&amp;type=invite">Typing Lab の招待を承認</a>
   <!-- Reset password -->
   <a href="{{ .RedirectTo }}#account&amp;token_hash={{ .TokenHash }}&amp;type=recovery">パスワードを再設定</a>
   ```

4. **Authentication → Users → Invite user** で、開発者が管理するテスト用アドレスを招待します。標準 SMTP はチームのアドレス宛てに限られ、公式案内上の上限は現在1時間に2通です。公開登録はオフのままにします。一般向けの送信環境や有料プランを変更する場合は、導入前に費用を確認します。 [標準 SMTP の制約](https://supabase.com/docs/guides/auth/auth-smtp)
5. GitHub Pages に反映する段階で、GitHub リポジトリの **Settings → Secrets and variables → Actions → Variables** に `TYPING_LAB_SUPABASE_URL` と `TYPING_LAB_SUPABASE_PUBLISHABLE_KEY` を登録します。Project URL は `https://nzuguailwzdapqnsstfq.supabase.co` です。キーは Supabase の **Settings → API Keys** で `sb_publishable_` から始まるものをコピーします。公開用ビルドがこの二つを受け取るとアカウント機能が使えます。空のままなら端末保存のみの版を公開できます。

接続済みのテストでは別々のブラウザプロファイルを使い、アカウント A・B を招待から登録します。A で任意のテストプレーを1件保存して ID を控え、B と未ログインでそのプレーが見えないことを確認します。B の認証で A の UUID または Storage パスを指定しても読み取り・書き込み・削除できないことを確認します。A で JSON の再取得・リプレイ・削除まで試し、標準プレーの履歴が残ることも確認します。

## v0.6.1 以降の設計上の注意

- 同期を追加する場合は、アカウント別に端末との結び付けと削除通知を設計します。現行ではクラウドから削除した旧 ID を明示操作で再保存できます。自動同期では削除の再発生を防ぐ仕組みと衝突解決が必要です。
- 研究用途には対象データ、利用目的、保管期間、撤回方法を版付きで記録し、収集を始める前に権限とアクセスログを設計します。計測規則、スコア方式、問題集版が異なる記録の比較にも条件を設けます。標準問題集を更新するときは旧版の検証カタログを保持し、旧バックアップとクラウドのリプレイを再生できることを確認します。
- アカウントそのものの削除は、本人の Storage オブジェクトを先に片付けてから Auth 側で行います。孤立・長期未完了データの自動削除や、利用者別の容量割り当てを導入する場合は、保存期間と削除ルールを明示します。 [Supabase のユーザー削除](https://supabase.com/docs/guides/auth/managing-user-data)
