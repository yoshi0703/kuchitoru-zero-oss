# Community Quick Start

[日本語](quick-start.md) · [README](../README.en.md)

## Try the synthetic demo without keys

If you already have a Community build that includes this demo, open its landing page and select **Try the synthetic demo**. You can also run just the static page from the repository root. With Python 3 installed, run:

```bash
python3 -m http.server 4174 --bind 127.0.0.1 --directory public/demo
```

Open <http://127.0.0.1:4174/index.html?lang=en>. Select **日本語** at any time or open the same URL with `?lang=ja`. In the Community application, the landing link opens `/demo/index.html` in the landing page’s language.

1. Choose a visit frequency and rating for the fictional café.
2. Preview the preset review draft, optionally switch to the shorter wording, then choose **Finish without posting**.
3. Check the latest sample response in the history. **Reset demo** or a reload clears it.
4. Choose **Ranking grid** to see a nine-point example with fabricated ranks. Two cells are marked **Unmeasured** to show how a missing value is displayed. The demo performs no searches or measurements.
5. Choose **Local SEO example** to compare two sample findings with the café’s invented store page and staff notes. The fixed snapshot date is October 15, 2026. The evidence and suggested edits use only the fictional store’s own information.

The page uses its own HTML, CSS, and JavaScript. It needs no account, API key, or database. It loads only the demo’s static assets and blocks API connections and form submissions through its content security policy. The survey accepts preset choices and keeps the latest sample response in page memory. The ranking grid and Local SEO findings are static illustrations. Live QR intake, AI generation, external integrations, and review publishing are outside the demo.

A browser with a service worker from an older Community build may briefly show the older app shell until its service worker updates. The standalone command above is independent of the app’s service worker when used on a fresh origin.

![English synthetic demo showing the sample survey form](images/synthetic-demo-en.png)

![English synthetic demo showing the fabricated 3×3 ranking grid and dated Local SEO findings](images/synthetic-demo-examples-en.png)

## Run the full Community application locally

Use the [development instructions](../README.en.md#development) for the full application with local Supabase, or follow the [Docker](self-hosting.en.md) or [Supabase Cloud](supabase-cloud.en.md) guides for a self-hosted installation. QR survey intake, response history, and exports can run without an AI provider. Actual AI-generated review text uses the store’s configured provider key. Set up integrations separately according to the installation guide.

## Reuse dependencies in Codex Cloud

From the repository root, select the Node version in [`.node-version`](../.node-version) and use Corepack to run the pnpm version in [`package.json`](../package.json). Set the following in a task-local terminal. Choose a writable cache directory outside the checkout so that a new worktree on the same Cloud machine can reuse it.

```sh
export KUCHITORU_DEPENDENCY_CACHE="/workspace/kuchitoru-dependency-cache"
export COREPACK_HOME="$KUCHITORU_DEPENDENCY_CACHE/corepack"
export npm_config_store_dir="$KUCHITORU_DEPENDENCY_CACHE/pnpm-store"
mkdir -p "$COREPACK_HOME" "$npm_config_store_dir"

# Use the inherited proxy and trusted CA bundle on proxy-managed Cloud Linux.
export NODE_USE_ENV_PROXY=1
export NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-/etc/ssl/certs/ca-certificates.crt}"
corepack pnpm install --frozen-lockfile
```

The first checkout and an empty cache need network access for Git and the package downloads. In a new worktree with the same lockfile, toolchain, and platform, set the same cache paths and restore dependencies from the populated cache:

```sh
COREPACK_ENABLE_NETWORK=0 corepack pnpm install --offline --frozen-lockfile
corepack pnpm typecheck
corepack pnpm exec vitest run --maxWorkers=2 \
  src/app/RequireAuth.test.tsx \
  src/features/agency-comparison/AgencyComparisonPage.test.tsx \
  src/shared/lib/csv.test.ts
```

If offline installation reports a missing package, populate the cache again with the online frozen install. A new Cloud machine may start with an empty cache. Keep project credentials and local service configuration separate from the package cache. The exports are scoped to the terminal that runs them.

The type check and example tests use synthetic fixtures. Playwright browser downloads, Deno Edge dependencies, and Docker image pulls have separate setup and network requirements. Use the [development instructions](../README.en.md#development) for full application tests.
