# Community OSS launch copy and roadmap — draft

Internal review copy. Do not publish until the selected release includes the demo and its Quick Start, and the maintainer has approved the wording and links. Screenshots contain only synthetic data.

## Release status for reviewers

- **Published baseline.** The [v1.0.0 tag][community-release] contains the self-hosted Community app. Its established workflows include per-store QR surveys, response history, and CSV or JSON export.
- **Included in the review branch for [#70](https://github.com/yoshi0703/kuchitoru-zero-oss/issues/70).** The static demo and the scoped Developer API are available for review. Owners and admins can find tokens under **Account → Developer API tokens** and record dated, store-owned evidence under **Store Settings → Developer API evidence**. The API reads consented QR feedback and eligible location evidence. Drafts, proposals, and reports stay internal. Publishing and approval are outside the API. [OpenAPI contract](../developer-api.openapi.yaml)
- **Unreleased companion candidates.** The CLI and local stdio MCP server, six agent skills, signed outbox and n8n example, and live geo-grid work are on separate candidate commits. A competitor comparison depends on comparable, operator-authorized evidence. The client has no dedicated competitor data operation. Release copy is limited to capabilities verified in the selected release build.
- **Ranking language.** Developer API v1 reads explicitly sourced manual measurements. A null rank means unknown. The geo-grid candidate distinguishes a numeric rank from a completed measurement that did not observe the target within the searched depth. Pending, failed, or uncertain points do not establish a ranking result. The demo's rankings and Local SEO findings are fabricated, and geo-grid results are outside the v1 ranking API.
- **Google policy.** The separate [GBP policy candidate][gbp-policy] pauses Google Business Profile OAuth, reads, sync, diagnosis, and API publication. A credential, token scope, or approval does not override that restriction. Describe provider capabilities only for the selected release and subject to [Google's Business Profile API policies](https://developers.google.com/my-business/content/policies).

### 公開前の確認事項

- 公開済みのアプリは [v1.0.0 タグ][community-release] を参照してください。開発者APIとサンプルデモは今回の検証ブランチ、CLI／ローカル MCP、6つのスキル、署名付きイベント配信と n8n の例、実測用の順位グリッドは別ブランチの候補です。告知では、対象リリースで確認した機能だけを案内します。
- 開発者APIの順位が `null` の場合は「不明」です。順位グリッド候補では、調査範囲内で対象を確認できなかった計測済みの地点と、未計測や計測失敗で結果が分からない地点を区別します。デモの順位とローカル SEO の指摘は架空の例です。
- [Google ビジネス プロフィールの規約対応案][gbp-policy] は、同サービスの OAuth、データ取得、同期、診断、API 投稿を停止する候補です。外部連携を案内する際は、対象リリースの仕様と Google の規約を確認します。

## Launch announcement — English draft

Kuchitoru ZERO Community is AGPL-licensed software for self-hosting QR surveys and reviewing store feedback. Give each store its own survey QR code, review response history, and export responses as CSV or JSON. Stores can collect feedback without connecting AI. AI-generated review drafts use a supported provider key supplied by the store. Community operators run their own infrastructure and pay any third-party service fees.

Start with the synthetic demo linked from the Community landing page. It walks through a fictional café survey, a preset review draft, and a sample response history without an account or API keys. The page keeps the latest sample in memory and never publishes a review. The ranking grid and Local SEO findings are fictional examples, with no live measurements or provider connections. [Quick Start](../quick-start.en.md) · [English demo screenshot](../images/synthetic-demo-examples-en.png)

### Short post — English draft

Self-host QR surveys with Kuchitoru ZERO Community. Review store feedback and export responses as CSV or JSON. Try the synthetic survey and draft flow first. It needs no account or API key. [Quick Start](../quick-start.en.md)

## 公開告知 — 日本語ドラフト

クチトルZERO Community は、QR アンケートを自分の環境で運用し、店舗へのフィードバックを確認できる AGPL ライセンスのオープンソースです。店舗ごとにアンケート用の QR コードを発行し、回答履歴を確認して CSV や JSON で書き出せます。回答収集に AI の接続は不要です。AI で口コミ文案を生成する場合は、店舗ごとに対応するプロバイダーのキーを設定します。サーバー運用と外部サービスの利用料は導入者の負担です。

Community 版のトップページからサンプルデモをお試しください。アカウントや API キーを用意せずに、架空のカフェのアンケート、用意された口コミ文案、回答履歴を体験できます。最新のサンプル回答はページのメモリにだけ保持し、口コミは投稿しません。順位グリッドとローカル SEO の指摘は架空の例で、実際の計測や外部連携は行いません。[クイックスタート](../quick-start.md) · [日本語デモの画面例](../images/synthetic-demo-examples-ja.png)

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

## Release notes for the demo change — draft

- Added an English and Japanese walkthrough of survey intake, draft preview and response history.
- Added a fabricated 3×3 ranking grid with unmeasured cells and a dated Local SEO example based on invented store-owned information.
- Added a static Quick Start and screenshots. The demo keeps only the latest sample response in memory and makes zero provider calls.

## Website draft

Collect feedback from visitors to each location with a survey QR code. Review responses in a store workspace, export the results and choose which services to connect. Try the demo in Japanese or English, then use the self-hosting guide to run Community on your infrastructure.

## Verification links

- Store QR and history/export: [owner pages](../../src/features/owner/OwnerPages.tsx).
- Survey and optional review generation: [public interview](../../src/features/public-interview/PublicInterviewPage.tsx) and [Community architecture](../architecture.en.md).
- Provider configuration and confirmation: [Community architecture](../architecture.en.md) and [MEO implementation](../../supabase/functions/meo-api/app.ts).
- Separate MEO workspace availability: [route gate](../../src/features/meo-workspace/meo-workspace-availability.ts).
- Synthetic behavior and local launch: [demo](../../public/demo/index.html) and [Quick Start](../quick-start.en.md).
- Developer workflow entry points: [English README](../../README.en.md#developer-workflows), [日本語 README](../../README.md#開発者向けワークフロー), and [OpenAPI contract](../developer-api.openapi.yaml).
- Candidate client: [CLI and local MCP entry points][agent-bin] and [setup and operation guide][agent-guide].
- Candidate skills: [diagnose store performance][skill-diagnose], [propose store improvements][skill-propose], [analyze store reviews][skill-reviews], [analyze store competitors][skill-competitors], [report monthly store performance][skill-monthly], and [manage multiple stores][skill-multi].
- Candidate receiver: [signed outbox guide][outbox-guide] and [inactive n8n example JSON][outbox-n8n]. The opt-in worker sends event metadata and IDs. The receiver verifies the raw-body signature and deduplicates by event ID.
- Candidate ranking and audit evidence: [geo-grid display states][grid-source] and [audit provenance and unknown states][audit-source].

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
[audit-source]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/d26c73f84ed5b8785b83b05f92023183467f81c9/supabase/functions/_shared/local-evidence/audit.ts
[gbp-policy]: https://github.com/yoshi0703/kuchitoru-zero-oss/blob/3a3b29abe7101f19c98bd5872b971835cf6e4baa/docs/gbp-policy.md
