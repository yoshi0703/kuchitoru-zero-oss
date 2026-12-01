# Community クイックスタート

[English](quick-start.en.md) · [README](../README.md)

## API キーなしでサンプルデモを試す

このデモを含む Community 版をお使いの場合は、トップページの **サンプルデータで試す** を選んでください。リポジトリのルートからデモだけを起動することもできます。Python 3 がインストールされている環境で、次のコマンドを実行します。

```bash
python3 -m http.server 4174 --bind 127.0.0.1 --directory public/demo
```

<http://127.0.0.1:4174/index.html?lang=ja> を開きます。**English** を選ぶか、URL の末尾を `?lang=en` にすると英語に切り替わります。Community アプリのトップページからは、表示中の言語で `/demo/index.html` を開きます。

1. 架空のカフェへの来店頻度と評価を選びます。
2. 用意された口コミ文案を確認します。必要に応じて短い文面を選び、**投稿せずに終了** を押します。
3. 履歴に表示された最新のサンプル回答を確認します。**デモをリセット** または再読み込みで回答を消去できます。
4. **順位グリッド** で、架空の9地点を並べた順位の表示例を確認します。うち2マスの **未計測** は、値がない場合の表示例です。デモで検索や順位計測は行いません。
5. **ローカル SEO の例** で、店舗ページとスタッフ向け資料のサンプルを根拠として、2つの指摘と修正案を確認します。基準日は2026年10月15日で、架空のカフェが自ら管理するという設定の情報だけを使っています。

デモ専用の HTML、CSS、JavaScript だけで動作し、アカウント、API キー、データベースは不要です。デモの静的ファイルだけを読み込み、コンテンツセキュリティポリシーで API 通信とフォーム送信を禁止しています。アンケートは用意された選択肢だけを使い、最新のサンプル回答をページのメモリに保持します。順位グリッドとローカル SEO の指摘は固定のサンプルです。QR コードでの実際の受付、AI による生成、外部連携、口コミ投稿はデモの対象外です。

旧版のサービスワーカーが残っているブラウザでは、更新されるまで旧版の画面が表示される場合があります。そのアプリのサービスワーカーが登録されていないオリジンで上記のコマンドを使えば、デモだけを表示できます。

![日本語のサンプルデモで回答完了と履歴を表示した画面](images/synthetic-demo-ja.png)

![日本語のサンプルデモで架空の3×3順位グリッドと基準日付きのローカル SEO の指摘を表示した画面](images/synthetic-demo-examples-ja.png)

## Community アプリ全体をローカルで動かす

ローカルの Supabase を使う場合は [開発環境の手順](../README.md#開発環境) を、本番に導入する場合は [Docker](self-hosting.md) または [Supabase Cloud](supabase-cloud.md) の手順を参照してください。QR アンケートの受付、回答履歴、書き出しは AI を接続せずに利用できます。実際に AI で口コミ文案を生成するには、店舗ごとに対応プロバイダーのキーを設定してください。外部連携の設定は導入ガイドを参照してください。

## Codex Cloud で依存キャッシュを再利用する

リポジトリのルートで [`.node-version`](../.node-version) の Node を選び、Corepack 経由で [`package.json`](../package.json) に指定された pnpm を使います。以下をタスク専用のターミナルで実行してください。同じ Cloud マシン上で新しい作業コピーに切り替えても使えるように、書き込み可能なキャッシュ先をチェックアウトの外に用意します。

```sh
export KUCHITORU_DEPENDENCY_CACHE="/workspace/kuchitoru-dependency-cache"
export COREPACK_HOME="$KUCHITORU_DEPENDENCY_CACHE/corepack"
export npm_config_store_dir="$KUCHITORU_DEPENDENCY_CACHE/pnpm-store"
mkdir -p "$COREPACK_HOME" "$npm_config_store_dir"

# プロキシ管理下の Cloud Linux で、既存のプロキシと信頼済みCAを使う。
export NODE_USE_ENV_PROXY=1
export NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-/etc/ssl/certs/ca-certificates.crt}"
corepack pnpm install --frozen-lockfile
```

初回のチェックアウトと空のキャッシュへのインストールには、Git とパッケージ取得用の通信が必要です。同じ lockfile・ツールチェーン・プラットフォームの新しい作業コピーでは、同じキャッシュ先を設定してから復元します。

```sh
COREPACK_ENABLE_NETWORK=0 corepack pnpm install --offline --frozen-lockfile
corepack pnpm typecheck
corepack pnpm exec vitest run --maxWorkers=2 \
  src/app/RequireAuth.test.tsx \
  src/features/agency-comparison/AgencyComparisonPage.test.tsx \
  src/shared/lib/csv.test.ts
```

オフライン復元で不足パッケージが報告された場合は、上のオンライン手順でキャッシュを補います。新しい Cloud マシンではキャッシュが空の場合があります。プロジェクトの認証情報とローカルサービスの設定は、パッケージキャッシュから分けて保管してください。環境変数の変更は実行したターミナルに限られます。

型検査と上の対象テストには合成データを使います。Playwright のブラウザ取得、Deno の Edge 依存取得、Docker イメージの取得には、それぞれ別のセットアップと通信条件があります。アプリ全体の試験は [開発環境の手順](../README.md#開発環境) を参照してください。
