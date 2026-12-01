# クチトルZERO Community

[English](README.en.md)

## 店舗の声と検索順位を、AI エージェントと確認する

クチトルZERO Community は、店舗と代理店が自分の環境で使える Local SEO（MEO）のオープンソースです。QR アンケートで来店者の声を集め、店舗情報の診断や地点別の順位計測ができます。開発者や AI エージェントには店舗と操作を限定したトークンを発行し、回答の分析や下書きの作成を任せられます。

**[クイックスタートとキー不要のデモ](docs/quick-start.md)** · **[開発者向けワークフロー](#開発者向けワークフロー)** · **[本番導入](#本番導入)** · **[ホステッド版](https://app.kuchitoru.com/)**

> **無料の範囲:** コミュニティー版のソフトウェア利用料は0円です。自己設置と運用、サーバー、Google、Meta、DataForSEO、AIなどの外部サービスの契約と利用料は導入者が負担します。

## クイックスタート

このデモを含むビルドのトップページで **サンプルデータで試す** を選ぶか、[クイックスタート](docs/quick-start.md) の手順でデモだけを起動できます。架空のカフェと用意された文面を使い、アンケートから口コミ文案の確認、回答履歴までの流れを体験できます。ログイン、API キー、外部サービスとの接続は不要です。最新の回答はリセットまたは再読み込みで消去できます。3×3 の順位グリッドと日付付きのローカル SEO の指摘には、架空のデータを使っています。ガイドには [回答履歴の画面例](docs/images/synthetic-demo-ja.png) とアプリ全体の起動手順を掲載しています。

![架空の順位グリッドとローカル SEO の指摘を表示した日本語デモの画面](docs/images/synthetic-demo-examples-ja.png)

## できること

- 店舗ごとのQRアンケートで来店者の声を集める
- 集めた回答から口コミ文案を作る
- InstagramやDataForSEOの対応機能で、店舗ごとの認証情報を設定する
- 必要な外部連携を設定したうえで、投稿案や口コミ返信案を作成したり、検索順位を確認したりする
- 複数店舗とメンバーの権限を分けて管理する
- アンケート設定や回答履歴を管理し、CSV／JSON形式で書き出す
- 店舗比較のQRアンケート集計を、社内報告用にCSVで書き出す
- スマートフォンやPCのブラウザから利用する

口コミ文案は来店者自身の回答から作る下書きです。特典と引き換えに口コミを集めたり、高評価の投稿だけを促したりする用途には使わないでください。

店舗管理、アンケートの受付、手動編集は、AI の契約がなくても使えます。Community 版では Google ビジネス プロフィールの OAuth 接続、同期、API 投稿を停止しています。過去に取得したデータの扱いは規約対応の文書で確認できます。[Community 版の規約対応](docs/gbp-policy.md)

### 店舗比較の集計をCSVで書き出す

この機能を含むビルドで、店舗の所有者または管理者としてログインし、ダッシュボードの **店舗を比較** を開きます。店舗グループまたは **すべての許可済み店舗** を選び、**このページの集計CSVをダウンロード** を押すと、選択中のページの最大10店舗を取得できます。続きは **次のページ** から取得できます。

ダウンロード時点の店舗権限を確認し、開発者APIへの共有同意が有効なQRアンケート回答をすべて集計します。CSVには取得時刻（UTC）、グループID（すべての許可済み店舗の場合は空欄）、店舗IDと店舗名、回答数、評価件数、5点満点の平均評価が入ります。平均評価が空欄の場合、対象の評価はありません。課金APIやAIの設定なしで、UTF-8のCSVを表計算ソフトで開けます。取得したファイルは社内で扱ってください。同意撤回や権限変更は次回以降のダウンロードに反映されます。

## 開発者向けワークフロー

開発者ツールは Community v2.0.1 から利用できます。初めて導入する方は配布ページからソース一式を取得してください。v1.0.0 を運用中の方は更新手順もご確認ください。[v2.0.1 の配布物][community-release]・[更新手順](docs/operations.md#更新)

### トークンと根拠データの設定

開発者APIを含む自己ホスト環境では、店舗の所有者または管理者が **アカウント → 開発者APIトークン** からトークンを発行できます。リクエストは、トークンのスコープと、その時点で付与されている店舗へのアクセス権の範囲に限られます。**店舗の設定 → 開発者APIの根拠データ** では、店舗自身のウェブサイトで確認した内容、クチトルのアンケートの状態、店舗が保有するデータの手動計測結果を日付付きで登録できます。サーバーは根拠の URL にアクセスせず、登録先の店舗との紐付けや出所などの条件を検証します。ルートと制約は [OpenAPI 仕様](docs/developer-api.openapi.yaml) を参照してください。

QR アンケートの回答を API で取得できるのは、回答者の同意が有効な場合です。口コミ文案には、来店者が文案作成に参加することへの別途の同意が必要です。文案には本人が入力した言葉をそのまま使います。同意が撤回されると、その根拠と関連する記録は以後の取得や同じリクエストの再実行の対象外になります。文案、提案、レポートは内部確認用です。投稿や提案の承認は開発者APIの対象外です。

### CLI と MCP を使う

リポジトリのルートで、ゲートウェイの URL を自分の環境に置き換えて実行します。トークンは画面に表示されないプロンプトで入力します。2行目はアクセス権のある店舗を JSON で最大10件返します。

```sh
./packages/agent-client/bin/kuchitoru.mjs auth login --origin https://your-gateway.example
./packages/agent-client/bin/kuchitoru.mjs locations --limit 10
```

手元の MCP クライアントには、CLI と同じアカウントで `node /絶対パス/packages/agent-client/bin/kuchitoru-mcp.mjs` を起動するよう設定します。クライアント別の設定、エラーの読み方、下書きの作り方はガイドにまとめています。[CLI・MCP 接続ガイド][agent-guide]

店舗診断、改善提案、回答の分析、競合比較、月次レポート、複数店舗の課題抽出には、それぞれ手順と使用例を用意しています。[6つの Agent Skills](.agents/skills)

### イベントを受け取る・順位を読む

- 運用者が HTTPS の配信先を登録すると、署名付きのイベントを受け取れます。受信側では、届いた本文の署名を検証し、イベント ID を使って同じ通知を二重処理しないようにします。通知には記録 ID と許可された項目を含めます。ガイドには、対応するイベントごとに、配信できる情報源と宛先の条件を記載しています。回答者が開発者 API での共有に同意しても、それだけで外部の宛先に通知が届くことはありません。回答本文や外部サービスの生データは送信しません。[Webhook ガイド][outbox-guide]・[n8n の設定例][outbox-n8n]
- 店舗画面では、計測を始める前に地点数と推定費用を確認できます。順位表では、実測順位、調査範囲内に見つからなかった地点、結果不明の地点を区別します。開発者 API v1 で取得できる順位は、出所を確認できる手動の観測記録です。プロバイダーが計測したグリッドの結果は、権限のある店舗画面で確認します。[DataForSEO の利用条件](https://dataforseo.com/help-center/quick-answers-to-frequently-asked-legal-questions)・[順位表の実装][grid-source]・[OpenAPI](docs/developer-api.openapi.yaml)
- Google は、ビジネス プロフィールから取得したデータの保存と再利用を制限しています。操作を承認しても、第三者に共有 API プロジェクト経由のプログラムアクセスを提供できるわけではありません。[Community 版の規約対応][gbp-policy]・[Google の公式ポリシー](https://developers.google.com/my-business/content/policies?hl=ja)

## 技術情報

### AI接続

AIは、利用者自身が契約したAIサービスのキーを使う方式（BYOK）です。OpenAI、Gemini、DeepSeek、xAI、Anthropicに対応しています。利用するAI提供元ごとに、聞き取り、口コミ文案、書き直しに使う3つのモデルID（`interview`、`review`、`rewrite`）をまとめて設定します。

AIキーとDataForSEO認証情報は店舗単位で暗号化保存します。取得APIは秘密値を返さず、`provider`、`model`、`status`、`keyLast4`だけを返します。

### 外部連携と承認

OAuthの認証情報はサーバー側に保存します。外部への書き込みには、提供元の規約で認められていることに加え、権限を持つ担当者による操作ごとの承認が必要です。`analyst`（閲覧担当者）の権限は閲覧に限られます。アンケートとデモは外部サービスのアカウントがなくても利用できます。

### ウェブアプリと配布物

ホーム画面へ追加できるウェブアプリ（PWA）に対応しています。公開コンテナは、GitHubの配布先（GHCR）にある`ghcr.io/yoshi0703/kuchitoru-zero-oss`から取得できます。各リリースには、イメージの識別値、収録ソフトウェア一覧（SBOM）、チェックサムを添付します。イメージには、GitHub Actionsが発行する証明を使った署名（OIDC）を行います。

## 必要環境

- Node.js 24
- pnpm 10
- Deno 2
- Supabase CLI 2.109.1
- PostgreSQL 17互換
- Docker Compose v2（Docker版のみ）

バージョンは [`.node-version`](.node-version)、[`package.json`](package.json)、[`supabase/config.toml`](supabase/config.toml) で固定しています。

## 開発環境

アプリ全体の開発とテストには Supabase CLI のローカル環境を使います。デモだけを試す場合は [クイックスタート](docs/quick-start.md) を参照してください。本番運用には Docker 版または Supabase Cloud 版を使ってください。

```bash
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm supabase:start
pnpm supabase:reset
pnpm dev
```

`pnpm supabase:start` の出力にあるプロジェクトURLと公開用キー（publishable key）を `.env.local` に設定します。APIキー、管理者権限のキー（service role key）、`AI_CREDENTIALS_MASTER_KEY_V1` は `VITE_` から始まる変数へ入れないでください。

## 本番導入

- Docker Compose: [`docs/self-hosting.md`](docs/self-hosting.md)
- Supabase Cloud: [`docs/supabase-cloud.md`](docs/supabase-cloud.md)
- バックアップ、更新、障害対応: [`docs/operations.md`](docs/operations.md)
- 構成とセキュリティ境界: [`docs/architecture.md`](docs/architecture.md)

## 設定

必須値と外部サービスごとの任意設定は [`.env.example`](.env.example) にまとめています。架空アカウントと店舗のテスト用架空データは、通常の起動やデータベース初期化では投入されません。Docker版の評価環境で必要な場合だけ `./scripts/self-host.sh seed` を明示的に実行します。

## 検証

```bash
pnpm check
pnpm test:edge
pnpm supabase:start
pnpm supabase:reset
pnpm test:db
pnpm test:e2e
pnpm test:e2e:integration
pnpm audit --audit-level high
```

テストは外部AI、Google、Meta、DataForSEOの実APIを呼びません。公開前の手動確認には、検証専用の店舗とAPIキーを使ってください。

## コミュニティー版とホステッド版

コミュニティー版は自己設置向けです。課金、クレジット、試用枠、クチトル側のAI中継、クチトル側の利用量・原価記録は含みません。導入者が構築、更新、バックアップ、監視を行います。

ホステッド版は[クチトルZERO](https://app.kuchitoru.com/)から利用できます。運用基盤や課金機能、このリポジトリに含まれない独自機能を提供しています。両版は同じコード、同じ機能ではありません。

## ライセンスと商標

ソースコードは [GNU AGPL v3以降](LICENSE) で提供します。Copyright © 2026 Ranchu Japan合同会社。

名称とロゴはソフトウェアライセンスの対象外です。再配布時の条件は [`TRADEMARKS.md`](TRADEMARKS.md) を確認してください。公式版と誤認させる表示はできません。

コードや改善案の提供には、DCO 1.1のSigned-off-by方式を使います。詳しくは [`CONTRIBUTING.md`](CONTRIBUTING.md) を参照してください。

## サポートと脆弱性報告

自己ホスト環境の構築・更新・監視については、GitHub上のコミュニティーで対応します。問い合わせ範囲は [`SUPPORT.md`](SUPPORT.md)、脆弱性の連絡方法は [`SECURITY.md`](SECURITY.md) を確認してください。

[community-release]: https://github.com/yoshi0703/kuchitoru-zero-oss/releases/tag/v2.0.1
[agent-guide]: docs/agent-client.md
[outbox-guide]: docs/first-party-outbox.md
[outbox-n8n]: docs/examples/n8n-first-party-outbox.json
[grid-source]: src/features/meo/GeoGridPanel.tsx
[gbp-policy]: docs/gbp-policy.md
