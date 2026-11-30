# Docker Composeで導入する

この手順は本番向けの自己ホスト構成です。Supabase公式self-hosted bundle `self-hosted/v0.8.0`（commit `241bb11c0627f2981746d37033f57dbfa81d29b0`）を固定して取得し、薄いCompose overrideでCommunityのWeb、Migration、Edge Functionsを追加します。

## 1. 準備

Docker Engine 28以降、Docker Compose 2.24.4以降、Git、OpenSSLを用意します。HTTPSモードでは同梱のnginxがTLSを終端します。外部公開にはDNS名と、その名前に対応する証明書チェーンおよび秘密鍵を用意します。

```bash
git clone https://github.com/yoshi0703/kuchitoru-zero-oss.git
cd kuchitoru-zero-oss
./scripts/self-host.sh bootstrap
```

`bootstrap` は `deploy/self-hosted/supabase/` へ公式bundleを展開し、Supabaseの鍵に加えて次のCommunity用Secretを生成します。生成値は端末へ出力せず、`.env` は所有者だけが読み書きできる `0600` で作成します。このディレクトリはGit管理されません。

- `AI_CREDENTIALS_MASTER_KEY_V1`
- `SESSION_TOKEN_DERIVATION_KEY`
- `RATE_LIMIT_HMAC_KEY`
- `MEO_JOBS_TOKEN`

## 2. 必須設定

`deploy/self-hosted/supabase/.env` を開き、まず公式bundleの次の値を本番用に設定します。

- `ADDITIONAL_REDIRECT_URLS`: 認証callbackの許可URL
- `DASHBOARD_USERNAME` と生成済み `DASHBOARD_PASSWORD`
- `SMTP_*`: 確認メールを送る本番SMTP

続いて、Community用の次の値を設定します。

- `AI_CREDENTIALS_ACTIVE_KEY_VERSION=1`
- `TURNSTILE_SITE_KEY` と `TURNSTILE_SECRET_KEY`: 同じCloudflare Turnstile Widgetの組み合わせ

AIを使う場合は、利用するproviderの `*_INTERVIEW_MODEL`、`*_REVIEW_MODEL`、`*_REWRITE_MODEL` を3つまとめて設定します。対象providerは `OPENAI`、`GEMINI`、`DEEPSEEK`、`XAI`、`ANTHROPIC` です。モデルIDは導入者が各providerの現行仕様を確認して選びます。一部の値だけを設定すると、そのproviderは設定不備として扱われます。全providerを空欄にした構成でもFunctionsは起動し、AI生成以外のAPIを利用できます。

Compose overrideは `SITE_URL` を `ALLOWED_ORIGINS` と `MEO_APP_ORIGIN` に渡し、公式bundleが生成した `SUPABASE_PUBLISHABLE_KEY`、`SUPABASE_SECRET_KEY`、`JWT_JWKS` をFunctionsへ渡します。

## 3. 任意の外部接続

Google Business Profileを使う場合は、次の3値をまとめて設定します。

```dotenv
GOOGLE_BUSINESS_CLIENT_ID=
GOOGLE_BUSINESS_CLIENT_SECRET=
GOOGLE_BUSINESS_REDIRECT_URI=https://community.example.invalid/functions/v1/meo-api/oauth/google/callback
```

Instagramを使う場合も、次の3値をまとめて設定します。

```dotenv
INSTAGRAM_APP_ID=
INSTAGRAM_APP_SECRET=
INSTAGRAM_REDIRECT_URI=https://community.example.invalid/functions/v1/meo-api/oauth/instagram/callback
INSTAGRAM_API_VERSION=v25.0
```

バックグラウンドジョブは既定で `MEO_JOBS_ENABLED=false` です。スケジューラーから `meo-jobs` を呼ぶ場合だけ有効にし、生成済み `MEO_JOBS_TOKEN` をBearer tokenとして使います。

## 4. 起動

### ローカル開発

開発モードでは、Web、APIゲートウェイ、プーラーの公開先をDockerホストのIPv4ループバックに限定します。このローカル構成に限り、開発者トークンのエンドポイントでHTTPを許可します。モードを指定しない従来のコマンドも開発モードを選択します。

```bash
./scripts/self-host.sh --dev config
./scripts/self-host.sh --dev up
./scripts/self-host.sh --dev status
```

新規bundleでは、Webは <http://127.0.0.1:3000>、ゲートウェイは <http://127.0.0.1:8000> を使用します。既存bundleの `localhost` を `127.0.0.1` に切り替える場合は、`SITE_URL`、`SUPABASE_PUBLIC_URL`、`API_EXTERNAL_URL` と設定済みコールバックURLをまとめて変更してください。ブラウザで開くオリジンは `SITE_URL` と完全に一致させます。Dockerの既定のプライベートブリッジを使用し、これらのポートを他のホストへ転送しないでください。以前の設定で平文ポートを公開していた場合は、更新後の構成を起動する前に旧スタックを停止してください。別途Supabase CLIで開発する場合も、`pnpm supabase:start` で起動するとブリッジの公開先がループバックになります。

ローカル評価用の架空アカウントと店舗が必要な場合だけ、明示的にseedを実行できます。本番環境では実行しないでください。

```bash
./scripts/self-host.sh --dev seed
```

このコマンドだけが `community-seed` profileを起動し、`supabase/seed.sql` を適用します。

### 同一オリジンのHTTPS

Webとブラウザ向けSupabase APIは同じHTTPSオリジンを使用します。公開されるのはnginxのTLSポートだけです。nginxはクライアントからの転送ヘッダーを上書きし、ネットワーク名前空間を共有するEnvoyのループバック専用リスナーに接続します。Edge RuntimeはEnvoyだけが参加する別のDockerブリッジに置きます。Envoyのポート8000と8001、Edgeのポート9000は内部に留めてください。同梱のComposeネットワーク設定を使用し、Edge用ブリッジに別のワークロードを参加させないでください。

nginxとEnvoyの両リスナーのアクセスログはHTTPステータスと処理時間だけを記録します。GoTrue、Edge Runtime、その他のコンポーネントのログ設定はそれぞれ独立しています。外部転送や広範な閲覧を有効にする前に、個別に確認してください。

```bash
export KUCHITORU_HTTPS_HOST=community.example.invalid
export KUCHITORU_HTTPS_CERT_FILE=/etc/kuchitoru/tls/fullchain.pem
export KUCHITORU_HTTPS_KEY_FILE=/etc/kuchitoru/tls/privkey.pem
./scripts/self-host.sh --https config
./scripts/self-host.sh --https up
./scripts/self-host.sh --https status
```

例のホスト名とパスは、ご自身のDNS名と管理するPEMファイルに置き換えてください。プロキシは証明書と秘密鍵を読み取り専用でマウントします。443以外を使う場合は `KUCHITORU_HTTPS_PORT` を設定します。ローカル検証でHTTPSの公開先を限定するには `KUCHITORU_HTTPS_BIND=127.0.0.1` を指定します。HTTPSモードはこのオリジンから `SITE_URL`、`SUPABASE_PUBLIC_URL`、`API_EXTERNAL_URL` を設定します。認証コールバックと開発者APIクライアントにも同じオリジンを指定してください。この構成ではStudioとプーラーは内部用です。状態確認、ログ、停止には同じ環境変数とモードを使い、モードを切り替える前に現在のスタックを停止してください。

初回起動時は空DBにMigrationを適用します。初期アカウントと店舗は画面から作成してください。Functionsのdispatcherは次のFunctionへルーティングします。

- `owner-api`
- `developer-api`
- `public-interview`
- `meo-api`
- `meo-jobs`
- `meo-workspace`

Compose overrideはdispatcher共通の `VERIFY_JWT` を `false` に固定します。dispatcherにはFunctionごとの設定がないためです。`owner-api` と `meo-workspace`、`meo-api` の `/v1/*` は、各Function内のSupabase user middlewareで利用者を検証します。`meo-api` のOAuth flowでは、callbackで保存済みstateを確認します。その後、利用者認証が必要な完了routeでbrowser challengeを照合します。`meo-jobs` は専用Bearer token、`public-interview` はpublishable key用middlewareを使います。

## 5. 確認

1. 新規アカウントを作成し、確認メールからログインする。
2. 複数店舗を作成し、担当者の権限が店舗ごとに分離されることを確認する。
3. QRから回答し、回答履歴へ反映されることを確認する。
4. 検証用AIキーを1店舗へ保存し、末尾4文字だけが表示されることを確認する。
5. 文案生成、MEO画面、キー削除を確認する。
6. ブラウザNetwork、サーバーログ、JavaScript bundleに秘密値がないことを確認する。
7. 外部書き込みが初期無効であり、owner／adminが店舗設定を有効にしたうえで、owner／admin／editorが対象操作に `confirmed: true` を付けた場合だけ実行され、analystは拒否されることを確認する。

## 停止とログ

```bash
./scripts/self-host.sh --https logs
./scripts/self-host.sh --https down
```

`down` は永続volumeを削除しません。データを消す `docker compose down -v` は、このスクリプトでは提供していません。

外部公開前に、Supabase公式の[Docker self-hosting guide](https://supabase.com/docs/guides/self-hosting/docker)に沿ってSecret、SMTP、TLS、CORS、ネットワーク制限、バックアップを設定してください。更新と復旧は [operations.md](operations.md) を参照してください。
