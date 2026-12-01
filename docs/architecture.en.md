# Architecture

Kuchitoru Zero Community combines a static web application, Supabase Auth/Data API/PostgreSQL, and purpose-specific Edge Functions. It never connects to Hosted billing, trials, credits, an AI gateway, or Kuchitoru-operated usage and cost metering.

```mermaid
flowchart LR
  visitor[Visitor] -->|QR response| web[Community Web / PWA]
  owner[Store operator] -->|Manage and approve| web
  web --> auth[Supabase Auth]
  web --> edge[Data API / Edge Functions]
  edge --> db[(PostgreSQL 17)]
  edge -->|Connect only when needed with store credentials| providers[AI / Instagram / DataForSEO]
  providers -->|Minimal response| edge
```

## Security boundaries

- The browser receives only public configuration such as the Supabase URL, publishable key, and Turnstile site key.
- Only Edge Functions can read `SUPABASE_SECRET_KEY`, versioned `AI_CREDENTIALS_MASTER_KEY_V{n}` values, the Turnstile secret, and OAuth client secrets. `AI_CREDENTIALS_ACTIVE_KEY_VERSION` selects the version used for new writes.
- Store AI keys and DataForSEO credentials are bound to a store and encrypted with AES-256-GCM.
- Credential read APIs return only `provider`, `model`, `status`, and `keyLast4`; they never return a secret value.
- Both RLS and function-level membership checks enforce store isolation.
- AI destinations, timeouts, input size, and response size are bounded.
- Community suspends Google Business Profile OAuth, synchronization and API writes, including for existing credentials. Other supported external writes require the relevant store setting, an authorized role and confirmation for the specific action.
- Rank workers require store authorization and enforce provider limits. Google Business Profile insight sync jobs are disabled.

Community supports multiple stores. It has no plan, active-store cap, monthly AI allowance, remaining credits, or Kuchitoru-operated AI usage/cost records. Short-window rate limits and provider-protection limits are operational safeguards, not billing decisions.

## Edge Functions

- `owner-api`: stores, surveys, responses, and BYOK connections
- `public-interview`: QR responses through short-lived session tokens and drafting through configured BYOK
- `meo-api` handles Instagram and DataForSEO connections, manual work and first-party audits.
- `meo-jobs` runs authorized rank observations and geographic grid measurements.
- `meo-workspace` records work history and approvals.
- `developer-api` serves scoped first-party data, drafts, reports and proposals to REST, CLI and MCP clients.

`owner-api/system-capabilities` returns `edition: community`, `aiMode: byok`, supported providers, and available integrations. A provider is available only when its interview, review, and rewrite model IDs are all configured. Non-AI APIs work when all providers are unset. `owner-api/version` returns the Community version, Git SHA and the schema revision required by that build. Neither endpoint returns secrets or deployment-specific settings.

Without an AI key, only AI generation is unavailable. QR answers remain stored for manual editing or retry after a key is configured.

## Distribution

Docker runs the official Supabase bundle, the Community web app, migrations and six Functions. Its in-container `main` dispatcher routes requests to those six entry points. On Supabase Cloud, deploy the migrations and the six entry points individually. Both installations serve the same browser app and API contract. Load the fictional evaluation seed only when explicitly requested.
