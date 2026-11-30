# Kuchitoru ZERO Community

[日本語](README.md)

## Self-host QR surveys and Local SEO tools

Kuchitoru ZERO Community is open-source software for store operators and agencies. Collect customer feedback through QR surveys, review and export responses, and connect store-owned services for review drafting and local search tasks, often called MEO in Japan.

**[Quick Start and key-free demo](docs/quick-start.en.md)** · **[Developer workflows](#developer-workflows)** · **[Production installation](#production-installation)** · **[Hosted edition](https://app.kuchitoru.com/)**

> **What “free” means:** The Community software fee is zero. You are responsible for self-hosting and operations, server costs, and third-party contracts and usage fees for services such as Google, Meta, DataForSEO, and AI providers.

## Quick Start

Open **Try the synthetic demo** from the landing page of a build that includes it, or serve the demo files locally using the [Quick Start](docs/quick-start.en.md). The demo uses a fictional café and preset text to show the survey, review draft, and response history. It requires no login, API keys, or provider connection. Resetting or reloading clears the latest sample response. Its 3×3 ranking grid and dated Local SEO findings are fabricated examples. The guide includes [a survey screenshot](docs/images/synthetic-demo-en.png) and instructions for running the full Community application.

![English demo screenshot showing the fabricated ranking grid and Local SEO findings](docs/images/synthetic-demo-examples-en.png)

## What you can do

- Collect customer feedback through store-specific QR surveys
- Draft review text from collected responses
- Configure store-owned credentials for supported Instagram and DataForSEO workflows
- Prepare post and review reply drafts or check search rankings after configuring the required integrations
- Manage multiple stores with separate member permissions
- Configure surveys, retain response history, and export CSV or JSON files
- Use the app from a phone or desktop browser

Review drafts are based on each visitor's own responses. Do not use them to collect reviews in exchange for incentives or to solicit only positive reviews.

Store management, QR intake, response management, and manual editing work without an AI connection. Google Business Profile access depends on the installed version and Google's applicable terms. Check the [Community policy change](https://github.com/yoshi0703/kuchitoru-zero-oss/pull/40) before enabling any provider integration.

## Developer workflows

The published [v1.0.0 tag][community-release] covers the Community app. The Developer API and synthetic demo described here are in the review branch. The client, skills, signed outbox, and live geo-grid links point to separate, unreleased candidates.

### Token and evidence settings

On a self-hosted build with the Developer API, an owner or admin opens **Account → Developer API tokens** to issue a scoped token. Requests are limited by the token's scopes and current location grants. Use **Store Settings → Developer API evidence** to record dated observations from the store's own website, a Kuchitoru survey status snapshot, or manual measurements of owned data. The server checks location and source eligibility without fetching the evidence URL. The [OpenAPI contract](docs/developer-api.openapi.yaml) lists the routes and limits.

QR feedback reads require current visitor consent. A visitor review draft also requires separate participation consent and preserves the visitor's wording. Withdrawal excludes the evidence and dependent records from subsequent reads and replays. Drafts, proposals, and reports stay internal. Publishing and proposal approval are outside the Developer API.

### CLI, local MCP, and agent skills

The Node.js 24 client uses the operator's scoped Developer API. From the client checkout, `./packages/agent-client/bin/kuchitoru.mjs --help` lists commands and `./packages/agent-client/bin/kuchitoru.mjs operations` prints operation schemas. The local MCP server runs over stdio under the same account as the CLI credentials. See the [CLI and MCP entry points][agent-bin] and the [client and setup guide][agent-guide].

- [Diagnose store performance][skill-diagnose], [propose store improvements][skill-propose], and [analyze store reviews][skill-reviews]
- [Analyze store competitors][skill-competitors], [report monthly store performance][skill-monthly], and [manage multiple stores][skill-multi]

The skills work within authorized locations, cite eligible first-party evidence, and report gaps. Competitor comparisons require comparable, operator-authorized measurements. The client has no dedicated competitor data operation.

### Signed event delivery and ranking evidence

- The opt-in self-hosted outbox worker sends event metadata and record IDs to destinations configured by the operator. Receivers verify the raw-body signature and deduplicate by event ID. The candidate's [outbox and receiver guide][outbox-guide] and [inactive n8n example JSON][outbox-n8n] describe the setup. Survey answers and raw provider payloads are outside the event contract.
- Developer API v1 reads explicitly sourced manual rankings, where a null rank means **unknown**. The separate [geo-grid candidate][grid-source] distinguishes a measured rank, a completed measurement where the target was not observed within the searched depth, and pending, failed, or uncertain measurement outcomes. Unmeasured points stay unknown. Its local audit also leaves checks unknown when eligible evidence is missing. Geo-grid results are outside the v1 rankings contract.
- The separate [Google Business Profile policy candidate][gbp-policy] pauses GBP OAuth, reads, sync, diagnosis, and API publication even with stored credentials or an approval. Google's rules limit access to authorized listings and require prior, specific consent for automated actions. They also restrict third-party programmatic access through another party's API project and limit data storage and reuse. Check the documented behavior of your installed release. [Google Business Profile API policies](https://developers.google.com/my-business/content/policies)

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
