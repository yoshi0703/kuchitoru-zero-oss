# Community OSS launch copy and roadmap — draft

Internal review copy. Do not publish until the selected release includes the demo and its Quick Start, and the maintainer has approved the wording and links. Screenshots contain only synthetic data.

## Launch announcement — English draft

Kuchitoru ZERO Community is AGPL-licensed software for self-hosting QR surveys and reviewing store feedback. Give each store its own survey QR code, review response history, and export responses as CSV or JSON. Stores can collect feedback without connecting AI. AI-generated review drafts use a supported provider key supplied by the store. Community operators run their own infrastructure and pay any third-party service fees.

Start with the synthetic demo linked from the Community landing page. It walks through a fictional café survey, a preset review draft, and a sample response history without an account or API keys. The page keeps the latest sample in memory and never publishes a review. See the [Quick Start](../quick-start.en.md) for local demo and installation options.

### Short post — English draft

Self-host QR surveys with Kuchitoru ZERO Community. Review store feedback and export responses as CSV or JSON. Try the synthetic survey and draft flow first. It needs no account or API key. [Quick Start](../quick-start.en.md)

## 公開告知 — 日本語ドラフト

クチトルZERO Community は、QR アンケートを自分の環境で運用し、店舗へのフィードバックを確認できる AGPL ライセンスのオープンソースです。店舗ごとにアンケート用の QR コードを発行し、回答履歴を確認して CSV や JSON で書き出せます。回答収集に AI の接続は不要です。AI で口コミ文案を生成する場合は、店舗ごとに対応するプロバイダーのキーを設定します。サーバー運用と外部サービスの利用料は導入者の負担です。

Community 版のトップページからサンプルデモをお試しください。アカウントや API キーを用意せずに、架空のカフェのアンケート、用意された口コミ文案、回答履歴を体験できます。最新のサンプル回答はページのメモリにだけ保持し、口コミは投稿しません。手元で試す方法や導入手順は [クイックスタート](../quick-start.md) にあります。

### 短文投稿 — 日本語ドラフト

クチトルZERO Community で QR アンケートを自己ホスト。店舗への回答を確認し、CSV や JSON で書き出せます。アカウントも API キーも不要なサンプルデモで、まずは操作をお試しください。[クイックスタート](../quick-start.md)

## Roadmap — draft priorities

| Candidate | Evidence and scope |
| --- | --- |
| Make first-run evaluation easier | Check navigation and language switching in both locales when the static demo ships. Keep screenshots and Quick Start steps aligned with the demo in the selected build. |
| Make the full survey workflow easier to verify | Exercise store QR creation, survey intake, response history, and CSV or JSON export on a local self-hosted instance. Turn any setup gaps into installation guide improvements. |
| Improve clarity around optional connections | Document prerequisites for existing store-owned integrations as they become available in the selected build. Verify that external writes remain disabled by default and require an authorized confirmation. |

These are review priorities with no release dates or feature commitments. Recheck all availability claims against the selected build. The separate MEO workspace UI is development-only at the reviewed base and is omitted from launch copy.

## ロードマップ — 検討案

| 候補 | 確認すること |
| --- | --- |
| 初めて試す手順の改善 | デモを含むビルドで、トップページからの遷移と日英の切り替えを確認し、画面例とクイックスタートを更新する。 |
| アンケート運用の確認手順を整備 | 店舗用 QR の作成、回答受付、履歴、CSV・JSON の書き出しを自己ホストのローカル環境で確認し、つまずいた箇所を導入ガイドに反映する。 |
| 任意の外部連携の前提条件を明確にする | 対象ビルドで使える既存の連携に必要な設定を整理する。外部への書き込みが初期状態で無効で、権限のある担当者の承認が必要なことを確認する。 |

公開日や機能の提供を約束する内容ではありません。公開前に対象ビルドで使える機能を再確認します。確認したベースでは MEO ワークスペースの画面は開発環境専用のため、告知には含めていません。

## GitHub description and topic candidates

Self-hosted Local SEO tools for QR surveys, first-party customer feedback and multi-store operations. AGPL-3.0-or-later.

`local-seo`, `self-hosted`, `customer-feedback`, `qr-code`, `supabase`, `postgresql`, `typescript`, `agpl`

## Product Hunt draft

**Kuchitoru ZERO Community**

Self-host customer feedback for local businesses.

Give a store its own survey QR code, review responses and export them. Teams can try the fictional café in Japanese or English before connecting a service or creating an account. Operators control hosting and any AI provider keys.

## Show HN draft

**Show HN: Kuchitoru ZERO, self-hosted QR surveys and Local SEO tools**

We maintain an AGPL Community edition for stores and agencies. The quickest way to evaluate it is to serve the static demo from a checkout. Its survey, draft preview and response history run entirely in the browser. The full application uses PostgreSQL, Supabase and Docker Compose. We would welcome feedback about the install guide and working with multiple stores. [Repository](https://github.com/yoshi0703/kuchitoru-zero-oss)

## Reddit draft

I work on Kuchitoru ZERO, a self-hosted project for store operators. It collects first-party feedback using survey QR codes. If you need to assess the workflow before running a database, the repository includes a static demo with a fictional café. I would be interested in which parts of the local install take the most time. [Repository](https://github.com/yoshi0703/kuchitoru-zero-oss)

## Release notes for the demo change

- Added an English and Japanese walkthrough of survey intake, draft preview and response history.
- Added a static Quick Start and screenshots. The demo keeps only the latest sample response in memory and makes zero provider calls.

## Website draft

Collect feedback from visitors to each location with a survey QR code. Review responses in a store workspace, export the results and choose which services to connect. Try the demo in Japanese or English, then use the self-hosting guide to run Community on your infrastructure.

## Verification links

- Store QR and history/export: [owner pages](../../src/features/owner/OwnerPages.tsx).
- Survey and optional review generation: [public interview](../../src/features/public-interview/PublicInterviewPage.tsx) and [Community architecture](../architecture.en.md).
- Provider configuration and confirmation: [Community architecture](../architecture.en.md) and [MEO implementation](../../supabase/functions/meo-api/app.ts).
- Separate MEO workspace availability: [route gate](../../src/features/meo-workspace/meo-workspace-availability.ts).
- Synthetic behavior and local launch: [demo](../../public/demo/index.html) and [Quick Start](../quick-start.en.md).
