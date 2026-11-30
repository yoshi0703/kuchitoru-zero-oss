# クチトルZERO Community

[English](README.en.md)

## QRアンケートとMEOツールを自分の環境で運用

クチトルZERO Communityは、店舗運営者や支援会社向けのオープンソースです。QRアンケートで来店者の声を集め、回答を確認・書き出しできます。店舗ごとに外部サービスを接続すると、口コミ文案の作成やGoogleマップを活用した集客施策（MEO）にも使えます。

**[クイックスタートとキー不要のデモ](docs/quick-start.md)** · **[本番導入](#本番導入)** · **[ホステッド版](https://app.kuchitoru.com/)**

> **無料の範囲:** コミュニティー版のソフトウェア利用料は0円です。自己設置と運用、サーバー、Google、Meta、DataForSEO、AIなどの外部サービスの契約と利用料は導入者が負担します。

## クイックスタート

このデモを含むビルドのトップページで **サンプルデータで試す** を選ぶか、[クイックスタート](docs/quick-start.md) の手順でデモだけを起動できます。架空のカフェと用意された文面を使い、アンケートから口コミ文案の確認、回答履歴までの流れを体験できます。ログインも API キーも不要です。最新の回答はリセットまたは再読み込みで消去できます。ガイドには [日本語の画面例](docs/images/synthetic-demo-ja.png) とアプリ全体の起動手順を掲載しています。

## できること

- 店舗ごとのQRアンケートで来店者の声を集める
- 集めた回答から口コミ文案を作る
- Googleビジネスプロフィール、Instagram、DataForSEOを店舗ごとに接続する
- 必要な外部連携を設定したうえで、投稿案や口コミ返信案を作成したり、検索順位を確認したりする
- 複数店舗とメンバーの権限を分けて管理する
- アンケート設定や回答履歴を管理し、CSV／JSON形式で書き出す
- スマートフォンやPCのブラウザから利用する

口コミ文案は来店者自身の回答から作る下書きです。特典と引き換えに口コミを集めたり、高評価の投稿だけを促したりする用途には使わないでください。

AIを設定しなくても、店舗管理、QR受付、回答管理、手動編集は使えます。外部への投稿やプロフィール更新は初期状態で止めています。管理者が店舗設定を有効にし、権限のある担当者が操作ごとに承認した場合だけ実行します。v1.0.0に自動投稿はありません。

## 技術情報

### AI接続

AIは、利用者自身が契約したAIサービスのキーを使う方式（BYOK）です。OpenAI、Gemini、DeepSeek、xAI、Anthropicに対応しています。利用するAI提供元ごとに、聞き取り、口コミ文案、書き直しに使う3つのモデルID（`interview`、`review`、`rewrite`）をまとめて設定します。

AIキーとDataForSEO認証情報は店舗単位で暗号化保存します。取得APIは秘密値を返さず、`provider`、`model`、`status`、`keyLast4`だけを返します。

### 外部連携と承認

GoogleビジネスプロフィールとInstagramのOAuth（外部サービスの認証・認可手続き）に使う認証情報は、自己ホスト環境のサーバー側の秘密情報として設定します。

外部への投稿や更新は、`owner`（所有者）／`admin`（管理者）が店舗設定を有効にし、`owner`（所有者）／`admin`（管理者）／`editor`（編集担当者）のいずれかが操作ごとに`confirmed: true`を送った場合だけ実行します。`analyst`（閲覧担当者）は閲覧専用です。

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
