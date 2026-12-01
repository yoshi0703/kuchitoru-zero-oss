# Kuchitoru ZERO Community

[日本語](README.md)

## The open-source Local SEO platform built for AI agents

Use Kuchitoru ZERO Community to collect QR survey responses, audit a store’s own information and track local rankings. Store owners and agencies manage access by location. Developers and AI agents use scoped tokens to read eligible records and prepare drafts or proposals for review.

**[Quick Start and key-free demo](docs/quick-start.en.md)** · **[Developer workflows](#developer-workflows)** · **[Production installation](#production-installation)** · **[Hosted edition](https://app.kuchitoru.com/)**

> **What “free” means:** The Community software fee is zero. You are responsible for self-hosting and operations, server costs, and third-party contracts and usage fees for services such as Google, Meta, DataForSEO, and AI providers.

## Quick Start

Open **Try the synthetic demo** from the landing page of a build that includes it, or serve the demo files locally using the [Quick Start](docs/quick-start.en.md). The demo uses a fictional café and preset text to show the survey, review draft, and response history. It requires no login, API keys, or provider connection. Resetting or reloading clears the latest sample response. Its 3×3 ranking grid and dated Local SEO findings are labeled sample data. The guide includes [a survey screenshot](docs/images/synthetic-demo-en.png) and instructions for running the full Community application.

![English demo screenshot showing the sample ranking grid and Local SEO findings](docs/images/synthetic-demo-examples-en.png)

## What you can do

- Collect customer feedback through store-specific QR surveys
- Draft review text from collected responses
- Configure store-owned credentials for supported Instagram and DataForSEO workflows
- Prepare post and review reply drafts or check search rankings after configuring the required integrations
- Manage multiple stores with separate member permissions
- Configure surveys, retain response history, and export CSV or JSON files
- Download QR survey metrics from Store comparison for internal reporting
- Use the app from a phone or desktop browser

Review drafts are based on each visitor's own responses. Do not use them to collect reviews in exchange for incentives or to solicit only positive reviews.

Store management, surveys and manual editing work without an AI connection. Community disables Google Business Profile OAuth, synchronization and API publishing. The linked policy explains how the application handles existing Google-derived data. [Community policy](docs/gbp-policy.md)

### Export store comparison metrics

On a build with this feature, sign in as a store owner or administrator and open **Dashboard → Compare stores**. Choose a store group or **All authorized stores**, then select **Download this page’s metrics as CSV**. Each file covers the selected page (up to ten stores). Use **Next page** for more stores.

The download checks your current store access and counts all QR responses with active Developer API sharing consent. The CSV contains a UTC retrieval time, the selected group ID (blank for all authorized stores), store IDs and names, response counts, counts with a rating, and average ratings out of five. A blank average means there were no eligible ratings. You can open the UTF-8 CSV in a spreadsheet without configuring a paid API or a model provider. Keep the file internal. Later withdrawals or access changes affect future downloads.

## Developer workflows

Developer tools are included in Community v2.0.1. Download the source bundle to install a new instance. If you already run v1.0.0, follow the upgrade procedure for your existing database and configuration. [v2.0.1 release assets][community-release] · [Upgrade guide](docs/operations.en.md#updates)

### Token and evidence settings

On a self-hosted build with the Developer API, an owner or admin opens **Account → Developer API tokens** to issue a scoped token. Requests are limited by the token's scopes and current location grants. Use **Store Settings → Developer API evidence** to record dated observations from the store's own website, a Kuchitoru survey status snapshot, or manual measurements of owned data. The server checks location and source eligibility without fetching the evidence URL. The [OpenAPI contract](docs/developer-api.openapi.yaml) lists the routes and limits.

QR feedback reads require current visitor consent. A visitor review draft also requires separate participation consent and preserves the visitor's wording. Withdrawal excludes the evidence and dependent records from subsequent reads and replays. Drafts, proposals, and reports stay internal. Publishing and proposal approval are outside the Developer API.

### Use the CLI or connect an agent

From the repository root, sign in to your own gateway with the token issued above. The prompt hides the token. The second command returns a JSON page of locations you can access.

```sh
./packages/agent-client/bin/kuchitoru.mjs auth login --origin https://your-gateway.example
./packages/agent-client/bin/kuchitoru.mjs locations --limit 10
```

For a local MCP client, launch `node /absolute/path/to/packages/agent-client/bin/kuchitoru-mcp.mjs` under the same account. The guide covers client-specific settings, errors, pagination and working with drafts. [CLI and MCP guide][agent-guide]

Six Agent Skills cover store audits, improvements, survey feedback, competitor comparisons, monthly reports and multi-location work. Each skill includes a workflow and an example. [Browse the Agent Skills](.agents/skills)

### Receive events and interpret rankings

- An operator can enable signed event delivery to an HTTPS destination. A receiver verifies the signature on the raw request body and uses the event ID to deduplicate retries. Events carry record IDs and approved metadata. The guide lists each supported event and its source and recipient requirements. A visitor’s choice to share with Developer API users is separate from permission to notify an external recipient. Webhook bodies omit response text and raw provider data. [Webhook guide][outbox-guide] · [n8n workflow][outbox-n8n]
- The store dashboard previews the number of geographic ranking tasks and their estimated cost before execution. The grid distinguishes a measured rank from a completed search with no match. A pending, failed or unmeasured point has no confirmed rank. Developer API v1 exposes eligible manual observations. Provider grid results stay in the authorized operator workflow under the provider’s data-use terms. [DataForSEO usage FAQ](https://dataforseo.com/help-center/quick-answers-to-frequently-asked-legal-questions) · [Grid view][grid-source] · [OpenAPI](docs/developer-api.openapi.yaml)
- GBP access and storage have separate restrictions under Google’s policies. Approving a proposed action cannot grant a third party programmatic access through a shared API project. [Community policy][gbp-policy] · [Google Business Profile API policies](https://developers.google.com/my-business/content/policies)

## Technical details

### AI connections

AI uses BYOK (Bring Your Own Key), which means you supply your own API keys. Supported providers are OpenAI, Gemini, DeepSeek, xAI, and Anthropic. For each provider you use, configure the interview, review, and rewrite model IDs together.

AI keys and DataForSEO credentials are encrypted per store. Read APIs never return a secret; they return only `provider`, `model`, `status`, and `keyLast4`.

### External services and approvals

Keep OAuth credentials on the server. Each supported external write requires an authorized member's explicit approval for that action. Provider policy and store permissions apply separately. Analysts have read-only access. The survey and demo work without provider accounts.

### Web app and release artifacts

The app is a Progressive Web App (PWA), so you can add it to a device from the browser. The published container is hosted on GitHub Container Registry (GHCR) at `ghcr.io/yoshi0703/kuchitoru-zero-oss`. Each release includes an image digest, which identifies its exact contents, a Software Bill of Materials (SBOM), and checksums. Images are signed with OpenID Connect (OIDC) to verify that the signing process ran in GitHub Actions.

## Requirements

- Node.js 24
- pnpm 10
- Deno 2
- Supabase CLI 2.109.1
- PostgreSQL 17 compatible database
- Docker Compose v2 for the Docker installation

Exact versions are recorded in [`.node-version`](.node-version), [`package.json`](package.json), and [`supabase/config.toml`](supabase/config.toml).

## Development

For the full application, use the local Supabase CLI stack for development and testing. The [Quick Start](docs/quick-start.en.md) runs the demo independently. Use the Docker or Supabase Cloud installation for production.

```bash
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm supabase:start
pnpm supabase:reset
pnpm dev
```

Copy the Project URL and publishable key reported by `pnpm supabase:start` into `.env.local`. Never place API keys, a service role key, or `AI_CREDENTIALS_MASTER_KEY_V1` in a variable prefixed with `VITE_`.

## Production installation

- Docker Compose: [`docs/self-hosting.en.md`](docs/self-hosting.en.md)
- Supabase Cloud: [`docs/supabase-cloud.en.md`](docs/supabase-cloud.en.md)
- Backup, updates, and incident response: [`docs/operations.en.md`](docs/operations.en.md)
- Architecture and security boundaries: [`docs/architecture.en.md`](docs/architecture.en.md)

## Configuration

Required values and optional provider configuration are documented in [`.env.example`](.env.example). The fictional account/store seed never runs during normal startup or database reset. Run `./scripts/self-host.sh seed` explicitly only in a Docker evaluation environment.

## Verification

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

Automated tests do not call real AI, Google, Meta, or DataForSEO APIs. Use dedicated stores and keys for pre-release manual verification.

## Community and Hosted editions

Community is designed for self-hosting. It does not include billing, credits, trial allowances, the Kuchitoru-operated AI gateway, or Kuchitoru-operated usage and cost records. You are responsible for installation, updates, backups, and monitoring.

The Hosted edition is available at [Kuchitoru ZERO](https://app.kuchitoru.com/). It provides managed infrastructure, billing, and proprietary features that are not included in this repository. The two editions do not use the same codebase or have identical feature sets.

## License and trademarks

The source code is licensed under the [GNU AGPL version 3 or later](LICENSE). Copyright © 2026 Ranchu Japan LLC.

Names and logos are not licensed under the software license. See [`TRADEMARKS.md`](TRADEMARKS.md) before redistribution. Modified versions must not imply that they are official.

Contributions use DCO 1.1 with Signed-off-by lines. See [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Support and security reports

Self-hosted installation, updates, and monitoring receive community support. See [`SUPPORT.md`](SUPPORT.md) for scope and [`SECURITY.md`](SECURITY.md) for vulnerability reporting.

[community-release]: https://github.com/yoshi0703/kuchitoru-zero-oss/releases/tag/v2.0.1
[agent-guide]: docs/agent-client.md
[outbox-guide]: docs/first-party-outbox.md
[outbox-n8n]: docs/examples/n8n-first-party-outbox.json
[grid-source]: src/features/meo/GeoGridPanel.tsx
[gbp-policy]: docs/gbp-policy.md
