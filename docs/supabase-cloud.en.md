# Install on Supabase Cloud

Use a new Supabase Cloud project dedicated to the Community production environment. Never apply this procedure to the Hosted project or a project that already contains data.

## 1. Create a project

Create a project in the Supabase Dashboard and record its project ref, Project URL, publishable key, and database password. Select a region and plan appropriate for stored data, user location, and backup requirements.

## 2. Configure the Cloud project

Before applying migrations, configure the following in the Supabase Dashboard. Do not push `supabase/config.toml` directly to Cloud because it contains local-development URLs.

- expose only the `api` schema through the Data API;
- set the extra search path to `api, extensions`;
- set the Auth Site URL to the published web origin;
- add `/auth/callback` and `/auth/update-password` on that origin as redirect URLs;
- configure production SMTP for confirmation and password-reset email;
- require at least eight characters with uppercase, lowercase, digits, and symbols.

## 3. Link the CLI and create the database

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm exec supabase login
pnpm exec supabase link --project-ref YOUR_PROJECT_REF
pnpm exec supabase migration list --linked
pnpm exec supabase db push --linked --dry-run
pnpm exec supabase db push --linked
pnpm exec supabase migration list --linked
```

Immediately before provisioning a new database, verify that the target is an empty, Community-only project. The CLI applies the baseline and all later migrations in this release. For an existing installation, first follow the [upgrade procedure](operations.en.md#updates) and verify its migration history.

Only for an evaluation project, explicitly load the fictional account and store with the database connection details shown in the Dashboard. Never run this on a production project. Enter the password interactively so it stays out of shell history and the repository.

```bash
psql \
  --host=YOUR_DATABASE_HOST \
  --port=5432 \
  --dbname=postgres \
  --username=YOUR_DATABASE_USER \
  --password \
  --set=ON_ERROR_STOP=1 \
  --file supabase/seed.sql
```

## 4. Set Edge Function secrets

Generate three separate 32-byte standard Base64 values:

```bash
openssl rand -base64 32
openssl rand -base64 32
openssl rand -base64 32
```

Create the Git-ignored file `supabase/.env.community.local` with these values:

```dotenv
ALLOWED_ORIGINS=https://community.example.com
MEO_APP_ORIGIN=https://community.example.com
AI_CREDENTIALS_MASTER_KEY_V1=GENERATED_BASE64_KEY_1
AI_CREDENTIALS_ACTIVE_KEY_VERSION=1
SESSION_TOKEN_DERIVATION_KEY=GENERATED_BASE64_KEY_2
RATE_LIMIT_HMAC_KEY=GENERATED_BASE64_KEY_3
TURNSTILE_SECRET_KEY=YOUR_TURNSTILE_SECRET
COMMUNITY_GIT_SHA=FULL_40_CHARACTER_GIT_SHA

OPENAI_INTERVIEW_MODEL=YOUR_MODEL_ID
OPENAI_REVIEW_MODEL=YOUR_MODEL_ID
OPENAI_REWRITE_MODEL=YOUR_MODEL_ID
```

The OpenAI trio above is an example. For every provider you enable, set its `*_INTERVIEW_MODEL`, `*_REVIEW_MODEL`, and `*_REWRITE_MODEL` values together. Valid prefixes are `OPENAI`, `GEMINI`, `DEEPSEEK`, `XAI`, and `ANTHROPIC`. A partial trio is rejected as misconfiguration. All providers may remain unset; non-AI APIs still work. Choose model IDs from each provider's current documentation. Community provides neither fixed models nor Kuchitoru-operated AI credentials.

```bash
pnpm exec supabase secrets set \
  --env-file supabase/.env.community.local \
  --project-ref YOUR_PROJECT_REF
```

Use the project's Function-provided values for `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, and `SUPABASE_JWKS`; confirm that they are available in the Dashboard. Store-scoped AI and DataForSEO credentials are saved through the application, not as project secrets.

Google Business Profile access is suspended in this version of Community. Leave the Google OAuth variables unset. The [Business Profile policy](gbp-policy.md) describes the affected features and the requirements for restoring access.

Set `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, and `INSTAGRAM_REDIRECT_URI` together when enabling Instagram. Set `INSTAGRAM_API_VERSION` if required.

Only when background jobs are used, add `MEO_JOBS_ENABLED=true` and a `MEO_JOBS_TOKEN` of at least 32 characters.

## 5. Deploy the six Functions

Deploy the six entry points below. Keep gateway JWT verification for `owner-api` and `meo-workspace`. The other four handlers validate their own credentials or callback state. The Developer API verifies its own store-scoped access tokens.

```bash
pnpm exec supabase functions deploy owner-api \
  --project-ref YOUR_PROJECT_REF
pnpm exec supabase functions deploy developer-api \
  --no-verify-jwt --project-ref YOUR_PROJECT_REF
pnpm exec supabase functions deploy meo-workspace \
  --project-ref YOUR_PROJECT_REF
pnpm exec supabase functions deploy meo-api \
  --no-verify-jwt --project-ref YOUR_PROJECT_REF
pnpm exec supabase functions deploy meo-jobs \
  --no-verify-jwt --project-ref YOUR_PROJECT_REF
pnpm exec supabase functions deploy public-interview \
  --no-verify-jwt --project-ref YOUR_PROJECT_REF
```

## 6. Build and publish the web app

Pass Vite values in the same command environment. This makes the same public configuration and Git SHA available to both the npm lifecycle `prebuild` and the following Vite build.

```bash
GITHUB_SHA="$(git rev-parse HEAD)" \
DEPLOY_ENV=production \
VITE_APP_ORIGIN=https://community.example.com \
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co \
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_REPLACE_ME \
VITE_TURNSTILE_SITE_KEY=YOUR_TURNSTILE_SITE_KEY \
VITE_GOOGLE_AUTH_ENABLED=false \
pnpm build
```

Publish `dist/` to a static host, configure SPA fallback to `/index.html`, and enable TLS. Never place a service-role-equivalent key, AI master key, or provider credential in the web host environment.

## 7. Verify

In addition to [self-hosting.en.md](self-hosting.en.md), confirm that:

- only the `api` schema is exposed through the Data API;
- anon and authenticated roles cannot read the `private` schema;
- exactly the five listed Functions are deployed with the documented JWT settings;
- Function logs contain no API keys, Authorization headers, or response bodies;
- authenticated `owner-api/system-capabilities` reports Community/BYOK;
- authenticated `owner-api/version` matches the release version, Git SHA, and database schema version;
- external writes are disabled by default, run only with owner/admin enablement plus per-action `confirmed: true` from an owner, admin, or editor, and reject analysts.

See [operations.en.md](operations.en.md) for backup, updates, and incident response.
