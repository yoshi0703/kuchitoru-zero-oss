# クチトルZERO Community

[English](README.en.md)

## QRアンケートとMEOツールを自分の環境で運用

クチトルZERO Communityは、店舗運営者や支援会社向けのオープンソースです。QRアンケートで来店者の声を集め、回答を確認・書き出しできます。店舗ごとに外部サービスを接続すると、口コミ文案の作成やGoogleマップを活用した集客施策（MEO）にも使えます。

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
- スマートフォンやPCのブラウザから利用する

口コミ文案は来店者自身の回答から作る下書きです。特典と引き換えに口コミを集めたり、高評価の投稿だけを促したりする用途には使わないでください。

店舗管理、QRアンケートの受付、回答管理、手動編集は、AIを設定せずに使えます。Googleビジネスプロフィールとの連携には、利用中のバージョンとGoogleの規約に応じた制限があります。導入前に[Community版の規約対応](https://github.com/yoshi0703/kuchitoru-zero-oss/pull/40)をご確認ください。

## 開発者向けワークフロー

公開済みの Community アプリのソースは [v1.0.0 タグ][community-release] で確認できます。以下の開発者APIとサンプルデモは検証ブランチに含まれます。CLI、スキル、署名付きイベント配信、実測用の順位グリッドは、それぞれ未公開の候補コミットを参照しています。

### トークンと根拠データの設定

開発者APIを含む自己ホスト環境では、店舗の所有者または管理者が **アカウント → 開発者APIトークン** からトークンを発行できます。リクエストは、トークンのスコープと、その時点で付与されている店舗へのアクセス権の範囲に限られます。**店舗の設定 → 開発者APIの根拠データ** では、店舗自身のウェブサイトで確認した内容、クチトルのアンケートの状態、店舗が保有するデータの手動計測結果を日付付きで登録できます。サーバーは根拠の URL にアクセスせず、登録先の店舗との紐付けや出所などの条件を検証します。ルートと制約は [OpenAPI 仕様](docs/developer-api.openapi.yaml) を参照してください。

QR アンケートの回答を API で取得できるのは、回答者の同意が有効な場合です。口コミ文案には、来店者が文案作成に参加することへの別途の同意が必要です。文案には本人が入力した言葉をそのまま使います。同意が撤回されると、その根拠と関連する記録は以後の取得や同じリクエストの再実行の対象外になります。文案、提案、レポートは内部確認用です。投稿や提案の承認は開発者APIの対象外です。

### CLI、ローカル MCP、エージェントスキル

Node.js 24 用のクライアントは、運用者が発行したスコープ付きトークンで開発者APIを利用します。クライアントのチェックアウトで `./packages/agent-client/bin/kuchitoru.mjs --help` を実行するとコマンド一覧を、`./packages/agent-client/bin/kuchitoru.mjs operations` を実行すると操作のスキーマを確認できます。ローカル MCP サーバーは、CLI と同じユーザーアカウントで標準入出力を使って動作します。[CLI と MCP の実行ファイル][agent-bin] と [クライアントの設定ガイド][agent-guide] を参照してください。

- [店舗の状況を診断する][skill-diagnose]、[店舗の改善策を提案する][skill-propose]、[店舗の口コミを分析する][skill-reviews]
- [競合店との比較を行う][skill-competitors]、[店舗の月次レポートを作る][skill-monthly]、[複数店舗の状況を整理する][skill-multi]

各スキルは権限のある店舗に対象を絞り、条件を満たす一次情報を根拠として示します。根拠が足りない項目も明示します。競合店と比較できるのは、運用者が出所を確認し、利用を許可した、条件のそろった計測結果がある場合です。クライアントに競合データ取得専用の操作はありません。

### 署名付きイベント配信と順位の根拠

- 自己ホスト向けのイベント配信候補（アウトボックス）では、運用者が配信先を登録してワーカーを起動すると、イベントのメタデータと記録 ID が送られます。受信側でリクエスト本文の生データに対する署名を検証し、イベント ID で重複処理を防ぎます。[アウトボックスと受信側の設定ガイド][outbox-guide] と [初期状態では無効の n8n 用サンプル JSON][outbox-n8n] を参照してください。アンケートの回答本文や外部サービスの生データは配信対象外です。
- 開発者API v1 が返す順位は、出所を明示した手動計測の記録です。`null` は **順位不明** を示します。別ブランチの [順位グリッド候補][grid-source] では、確認できた順位、計測が完了したものの調査範囲内で対象を確認できなかった場合、計測待ち・失敗・送信結果不明を区別します。未計測の地点は不明です。店舗情報の確認でも、有効な根拠がなければ判定は不明になります。グリッドの計測結果は v1 の順位 API の対象外です。
- 別ブランチの [Google ビジネス プロフィールの規約対応案][gbp-policy] では、認証情報や操作の承認があっても、同サービスの OAuth、データ取得、同期、診断、API 投稿を停止します。Google の規約では、アクセスできるのは管理権限のある掲載情報に限られ、自動処理には事前に個別の明示的な同意が必要です。第三者が他者の API プロジェクトを使ってプログラムでアクセスすることや、取得データの保存・再利用にも制限があります。導入済みのバージョンの仕様とあわせて確認してください。[Google ビジネス プロフィール API のポリシー](https://developers.google.com/my-business/content/policies?hl=ja)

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

[community-release]: https://github.com/yoshi0703/kuchitoru-zero-oss/tree/v1.0.0
[agent-bin]: https://github.com/yoshi0703/kuchitoru-zero-oss/tree/a11d25941309cffa65258fd6ce9addd36eaf99dd/packages/agent-client/bin
[agent-guide]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/a11d25941309cffa65258fd6ce9addd36eaf99dd/docs/agent-client.md
[skill-diagnose]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/a11d25941309cffa65258fd6ce9addd36eaf99dd/.agents/skills/diagnose-store-performance/SKILL.md
[skill-propose]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/a11d25941309cffa65258fd6ce9addd36eaf99dd/.agents/skills/propose-location-improvements/SKILL.md
[skill-reviews]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/a11d25941309cffa65258fd6ce9addd36eaf99dd/.agents/skills/analyze-store-reviews/SKILL.md
[skill-competitors]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/a11d25941309cffa65258fd6ce9addd36eaf99dd/.agents/skills/analyze-store-competitors/SKILL.md
[skill-monthly]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/a11d25941309cffa65258fd6ce9addd36eaf99dd/.agents/skills/report-monthly-store-performance/SKILL.md
[skill-multi]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/a11d25941309cffa65258fd6ce9addd36eaf99dd/.agents/skills/manage-multiple-stores/SKILL.md
[outbox-guide]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/48e4811dc4c3c596dd47cb3729bfd6a9580dc6b5/docs/first-party-outbox.md
[outbox-n8n]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/48e4811dc4c3c596dd47cb3729bfd6a9580dc6b5/docs/examples/n8n-first-party-outbox.json
[grid-source]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/d26c73f84ed5b8785b83b05f92023183467f81c9/src/features/meo/GeoGridPanel.tsx
[gbp-policy]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/3a3b29abe7101f19c98bd5872b971835cf6e4baa/docs/gbp-policy.md
