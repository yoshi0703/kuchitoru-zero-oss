# Community OSS launch copy and roadmap — draft

Internal review copy. Do not publish until the selected release includes the demo and its Quick Start, and the maintainer has approved the wording and links. Screenshots contain only synthetic data.

## Release status for reviewers

The published v1.0.0 tag includes per-store QR surveys, response history and CSV or JSON export. The source change under review adds developer tokens, REST, local MCP, the CLI, six Agent Skills, signed notifications, geographic rank grids, and the offline demo. Use the release tag when describing a deployed installation. [Published source][community-release] · [Review and test results](https://github.com/yoshi0703/kuchitoru-zero-oss/pull/60)

QR feedback is eligible for the Developer API only with current consent. The API reads manual, first-party rank observations. The geographic grid shows unknown cells whenever a measurement is unavailable, while the demo uses labeled sample data. Community disables Google Business Profile OAuth, synchronization and publishing. [OpenAPI](../developer-api.openapi.yaml) · [Community policy][gbp-policy] · [Google’s policies](https://developers.google.com/my-business/content/policies)

### 公開前の確認事項

v1.0.0 で利用できる店舗別 QR アンケート、回答履歴、CSV・JSON の書き出しと、今回追加する開発者ツールは配布時期が異なります。公開文には、実際に提供するバージョンで検証できた機能だけを記載します。外部 API に提供できるのは、共有に同意した回答と、出所を確認できる許可済みの記録です。デモの順位は架空の例です。[v1.0.0][community-release]・[今回の変更](https://github.com/yoshi0703/kuchitoru-zero-oss/pull/60)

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

## Public roadmap draft

| Status | Work |
| --- | --- |
| Available in v1.0.0 | Store surveys, response history and exports, role-based store access and self-host installation. |
| In review for the next release | Scoped developer API, CLI, local MCP, signed first-party events, measured-rank workflow, evidence-based audits and a bilingual offline demo. |
| Planned validation | Check each approved external provider with a dedicated test account, measure additional production-like workloads and document a store case study with the store’s consent. |

The dates and results of provider verification depend on the operator’s accounts and the applicable terms. AI search visibility requires an actual observation. The software cannot guarantee a recommendation.

### 公開ロードマップ案

v1.0.0 では店舗別アンケート、回答の確認・書き出し、店舗ごとの権限管理を提供しています。開発者 API、CLI、MCP、Webhook、地点別順位、根拠付き診断、日英のデモは次のリリースに向けてレビュー中です。今後の検証項目は、専用アカウントでの外部接続、負荷条件を変えた計測、掲載の同意を得た店舗の事例です。

## GitHub description and topic candidates

A self-hosted Local SEO platform for store operators and AI agents. QR feedback, store-scoped API access, a CLI and local MCP. AGPL-3.0-or-later.

`local-seo`, `self-hosted`, `customer-feedback`, `qr-code`, `mcp-server`, `ai-agents`, `supabase`, `postgresql`, `typescript`, `agpl`

## Product Hunt draft

**Kuchitoru ZERO Community**

Self-host Local SEO for stores and the agents they authorize.

Give a store its own survey QR code, review responses and export them. Teams can try the fictional café in Japanese or English before connecting a service or creating an account. Operators control hosting and any AI provider keys.

## Show HN draft

**Show HN: Kuchitoru ZERO – self-hosted Local SEO with a scoped API and local MCP**

We maintain an AGPL Community edition for stores and agencies. The quickest way to evaluate it is to serve the static demo from a checkout. Its survey, draft preview and response history run entirely in the browser. The full application uses PostgreSQL, Supabase and Docker Compose. We would welcome feedback about the install guide and working with multiple stores. [Repository](https://github.com/yoshi0703/kuchitoru-zero-oss)

## Reddit draft

I work on Kuchitoru ZERO, a self-hosted project for store operators. It collects first-party feedback using survey QR codes. If you need to assess the workflow before running a database, the repository includes a static demo with a fictional café. I would be interested in which parts of the local install take the most time. [Repository](https://github.com/yoshi0703/kuchitoru-zero-oss)

## Next release notes — draft

- Added scoped access to first-party data over REST, a Node CLI, a local MCP server and six Agent Skills.
- Added signed, store-specific webhook notifications and an importable n8n example.
- Added task counts and estimated costs before geographic rank measurements, plus dated Local SEO findings that identify their source.
- Strengthened dependency auditing, Docker installation and recovery checks, credential rotation, and release image verification.
- Added an English and Japanese walkthrough of survey intake, draft preview and response history.
- Added a fabricated 3×3 ranking grid with unmeasured cells and a dated Local SEO example based on invented store-owned information.
- Added a static Quick Start and screenshots. The demo keeps only the latest sample response in memory and makes zero provider calls.

## Website draft

Collect feedback by location with a survey QR code. Give an agent a scoped token to read consented feedback, audit owned data and prepare an internal report. Try the demo in Japanese or English, then use the self-hosting guide to run Community on your infrastructure.

## Proposed release cadence

Review changes for a Community release once a month. An urgent security fix can be released sooner. Publish a version only after its CI, migration rehearsal, image signature and signed-off changelog are ready. The maintainer chooses and announces the release date.

## Verification links

- Store QR and history/export: [owner pages](../../src/features/owner/OwnerPages.tsx).
- Survey and optional review generation: [public interview](../../src/features/public-interview/PublicInterviewPage.tsx) and [Community architecture](../architecture.en.md).
- Provider configuration and confirmation: [Community architecture](../architecture.en.md) and [MEO implementation](../../supabase/functions/meo-api/app.ts).
- Separate MEO workspace availability: [route gate](../../src/features/meo-workspace/meo-workspace-availability.ts).
- Synthetic behavior and local launch: [demo](../../public/demo/index.html) and [Quick Start](../quick-start.en.md).
- Developer workflow entry points: [English README](../../README.en.md#developer-workflows), [日本語 README](../../README.md#開発者向けワークフロー), and [OpenAPI contract](../developer-api.openapi.yaml).
- Review source for client: [CLI and local MCP entry points][agent-bin] and [setup and operation guide][agent-guide].
- Review source for skills: [diagnose store performance][skill-diagnose], [propose store improvements][skill-propose], [analyze store reviews][skill-reviews], [analyze store competitors][skill-competitors], [report monthly store performance][skill-monthly], and [manage multiple stores][skill-multi].
- Review source for receiver: [signed outbox guide][outbox-guide] and [inactive n8n example JSON][outbox-n8n]. The opt-in worker sends event metadata and IDs. The receiver verifies the raw-body signature and deduplicates by event ID.
- Review source for ranking and audit evidence: [geo-grid display states][grid-source] and [audit provenance and unknown states][audit-source].

[community-release]: https://github.com/yoshi0703/kuchitoru-zero-oss/tree/v1.0.0
[agent-bin]: ../../packages/agent-client/bin
[agent-guide]: ../../docs/agent-client.md
[skill-diagnose]: ../../.agents/skills/diagnose-store-performance/SKILL.md
[skill-propose]: ../../.agents/skills/propose-location-improvements/SKILL.md
[skill-reviews]: ../../.agents/skills/analyze-store-reviews/SKILL.md
[skill-competitors]: ../../.agents/skills/analyze-store-competitors/SKILL.md
[skill-monthly]: ../../.agents/skills/report-monthly-store-performance/SKILL.md
[skill-multi]: ../../.agents/skills/manage-multiple-stores/SKILL.md
[outbox-guide]: ../../docs/first-party-outbox.md
[outbox-n8n]: ../../docs/examples/n8n-first-party-outbox.json
[grid-source]: ../../src/features/meo/GeoGridPanel.tsx
[audit-source]: ../../supabase/functions/_shared/local-evidence/audit.ts
[gbp-policy]: ../../docs/gbp-policy.md
