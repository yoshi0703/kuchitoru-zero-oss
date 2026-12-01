# Kuchitoru Zero Community agent client

The Node CLI and local MCP server use the operator’s scoped Developer API. Run them from a checkout with Node.js 24 on Linux or macOS. The package uses Node’s built-in modules and needs no dependency installation.

## Save a scoped token

Run these commands from the checkout root. Replace the example origin with the HTTPS origin supplied by your operator. The CLI prompts for the opaque scoped token without echoing it.

```sh
./packages/agent-client/bin/kuchitoru.mjs auth login --origin https://operator.example
./packages/agent-client/bin/kuchitoru.mjs locations --limit 20
```

The origin is the scheme, host, and optional port. The client appends `/functions/v1/developer-api/v1`. Use HTTP only for a local loopback listener such as `http://127.0.0.1:54321`. Redirects are rejected.

The token and its origin are saved together as plaintext in an owner-only file with mode `0600` inside an owner-only directory. The default path is `$XDG_CONFIG_HOME/kuchitoru/credentials.json` when `XDG_CONFIG_HOME` is absolute, or `~/.config/kuchitoru/credentials.json` otherwise. Keep this directory outside the checkout and shared folders. To separate operators or scopes, set `KUCHITORU_CONFIG` to an absolute file path in a dedicated private directory. Set the same path for the CLI and its MCP process.

For automation, pipe a token directly from your secret manager into `auth login --origin … --token-stdin`. Keep the token out of shell arguments, environment variables, MCP settings, transcripts, and operation JSON. Use the narrowest scopes and locations available. `auth logout` deletes the selected local file. Revoke or rotate the token through your operator if needed.

## CLI

`kuchitoru.mjs --help` lists commands. `kuchitoru.mjs operations` lists the input and output schemas from the MCP registry. Use `<operation> --help` for a single operation. Set the example ID variables to UUIDs from your authorized location, proposal, and evidence records.

```sh
./packages/agent-client/bin/kuchitoru.mjs location --location-id "$kuchitoru_location_id"
./packages/agent-client/bin/kuchitoru.mjs feedback --location-id "$kuchitoru_location_id" --limit 10
./packages/agent-client/bin/kuchitoru.mjs feedback --location-id "$kuchitoru_location_id" --limit 10 --cursor "$kuchitoru_next_cursor"
./packages/agent-client/bin/kuchitoru.mjs proposal --location-id "$kuchitoru_location_id" --proposal-id "$kuchitoru_proposal_id"
```

Most list operations accept a `limit` from 1 to 100 and an opaque `cursor`. Set `kuchitoru_next_cursor` to the last response’s `nextCursor` for the same location and collection. A null cursor ends pagination. The CLI writes successful JSON to stdout and an error envelope to stderr. Exit code `2` indicates invalid usage or operation arguments. Exit code `1` indicates a runtime failure.

Mutation input comes from `--input path.json` or `--input -` for stdin. The following synthetic example records a proposal for operator review.

```sh
kuchitoru_idempotency_key=$(node -p 'require("node:crypto").randomUUID()')
./packages/agent-client/bin/kuchitoru.mjs create-proposal --input - <<JSON
{
  "locationId": "$kuchitoru_location_id",
  "idempotencyKey": "$kuchitoru_idempotency_key",
  "title": "Review entrance signage",
  "summary": "Check whether the hours sign is visible from the sidewalk.",
  "evidence": [{"id": "$kuchitoru_evidence_id", "source": "first_party"}]
}
JSON
```

Generate a fresh key, preferably a UUID, for each new mutation. The client sends it as `Idempotency-Key`. On a timeout, rate limit, or invalid success response, the server may already have recorded the operation. Retain the same key and payload if retrying. A `409` calls for inspecting the conflict before sending a new mutation.

## Read store comparison aggregates

Apply migration `20261201140000` and use matching server and agent-client builds. In **Account → Developer API tokens**, issue a token with `feedback:read` for the stores you want to compare, then [save the token](#save-a-scoped-token). This existing scope also grants access to the authorized per-store feedback routes. The comparison returns store IDs, consented QR response counts, counts with a rating, and averages. A store with no eligible responses has two zero counts and a null average.

```sh
./packages/agent-client/bin/kuchitoru.mjs store-comparison --limit 2
./packages/agent-client/bin/kuchitoru.mjs store-comparison --limit 2 --cursor "$kuchitoru_next_cursor"
```

Use the returned `nextCursor` as `kuchitoru_next_cursor` if it is a string. Each page has at most ten stores, ordered by store UUID. If you have a group UUID from your dashboard configuration, add `--group-id "$kuchitoru_group_id"` to both commands. The server intersects the group with the token’s stores and the issuer’s current owner or admin access on every page.

From a connected stdio client, call `list_store_comparison` with `{"limit":2}`. For the next page, add the returned cursor as `cursor`. Keep the same `groupId` when using a group. The REST equivalent is `GET /functions/v1/developer-api/v1/store-comparison?limit=2` with the scoped bearer. [REST contract](developer-api.openapi.yaml)

### 店舗比較の集計を取得する

マイグレーション `20261201140000` を適用し、対応するサーバーとクライアントを使います。**アカウント → 開発者APIトークン** で、比較対象の店舗を選び、`feedback:read` を付けたトークンを発行します。この既存スコープでは、権限のある店舗ごとのフィードバック取得も許可されます。[トークンの保存手順](#save-a-scoped-token)で接続してから、次を実行してください。

```sh
./packages/agent-client/bin/kuchitoru.mjs store-comparison --limit 2
./packages/agent-client/bin/kuchitoru.mjs store-comparison --limit 2 --cursor "$kuchitoru_next_cursor"
```

2行目は最初の応答の `nextCursor` が文字列の場合に使います。1ページ最大10店舗で、店舗IDの昇順です。グループの UUID が分かる場合は両方のコマンドに同じ `--group-id` を付けます。発行者が現在もオーナーまたは管理者で、かつトークンに含まれる店舗だけが対象です。各行には店舗ID、有効な共有同意があるQR回答数、評価付き回答数、平均評価を返します。評価がなければ平均は `null` です。

stdio MCP クライアントでは `list_store_comparison` に `{"limit":2}` を渡します。次ページでは応答の値を `cursor` に指定し、グループを使う場合は同じ `groupId` を渡します。回答本文や個人情報は集計結果に含まれません。

## Local MCP

Run the server as a local stdio child process on the same machine and under the same account as the credential file. Replace the absolute checkout path in these examples.

### Codex CLI

Register the local process with the Codex CLI. [Codex MCP documentation](https://developers.openai.com/codex/mcp)

```sh
codex mcp add kuchitoru -- node /absolute/path/to/kuchitoru-zero-oss/packages/agent-client/bin/kuchitoru-mcp.mjs
```

The [Codex client rehearsal](../.github/workflows/codex-mcp-client.yml) runs the official Codex 0.171.0 app server against this configuration. It discovers the tools and calls `list_locations` and `list_store_comparison` with one scoped credential and a loopback API fixture. It starts no model turn.

### Claude Code

Select the local stdio transport. [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp)

```sh
claude mcp add --transport stdio kuchitoru -- node /absolute/path/to/kuchitoru-zero-oss/packages/agent-client/bin/kuchitoru-mcp.mjs
```

### Cursor

Add the server to `.cursor/mcp.json` for a project or `~/.cursor/mcp.json` for your account. [Cursor MCP documentation](https://prod.cursor.com/docs/mcp)

```json
{
  "mcpServers": {
    "kuchitoru": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/kuchitoru-zero-oss/packages/agent-client/bin/kuchitoru-mcp.mjs"]
    }
  }
}
```

Pass `KUCHITORU_CONFIG` as a path in the server’s environment only when using a separate credential file. Credential entry happens through the CLI. Project tests cover the CLI and MCP protocol using synthetic fixtures. Interactive host sessions are outside the test coverage.

### ChatGPT

ChatGPT documents public HTTPS Streamable HTTP MCP endpoints and Secure MCP Tunnel for eligible workspaces connecting to private stdio or HTTP MCP servers. Kuchitoru provides only the local stdio process. Remote MCP hosting and tunnel provisioning are outside this project. [ChatGPT connection documentation](https://developers.openai.com/plugins/deploy/connect-chatgpt) [Secure MCP Tunnel documentation](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)

### Protocol

The server reads and writes one JSON-RPC message per line. The host sends `initialize` and then the `notifications/initialized` notification before tool discovery or execution. For example, after initialization the host can send:

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_feedback","arguments":{"locationId":"<authorized location UUID>","limit":10}}}
```

For MCP versions from `2025-06-18`, `tools/list` advertises an `outputSchema` for each tool. Successful calls return a `structuredContent` object validated against that schema and carry the same JSON in a text content block. Older versions receive the text block. Developer API failures use `isError: true` with an error envelope in text. Malformed RPC messages, unknown tools, and invalid tool arguments receive JSON-RPC errors.

## Commands, tools and API routes

Paths are relative to `/functions/v1/developer-api/v1`. Each store operation takes a `locationId` argument and uses it in `/locations/{locationId}`. For writes, the client removes `locationId` and `idempotencyKey` from the JSON payload because the path and header carry them. Proposal lookup takes both `locationId` and `proposalId`.

| CLI | MCP | Method and path | Success |
| --- | --- | --- | --- |
| `locations` | `list_locations` | `GET /locations` | List |
| `store-comparison` | `list_store_comparison` | `GET /store-comparison` | List |
| `location` | `get_location` | `GET /locations/{locationId}` | Single |
| `feedback` | `list_feedback` | `GET /locations/{locationId}/feedback` | List |
| `feedback-analysis` | `get_feedback_analysis` | `GET /locations/{locationId}/feedback/analysis` | Single |
| `rankings` | `list_rankings` | `GET /locations/{locationId}/rankings` | List |
| `audit` | `get_location_audit` | `GET /locations/{locationId}/audit` | Single |
| `improvements` | `list_improvements` | `GET /locations/{locationId}/improvements` | List |
| `history` | `list_location_history` | `GET /locations/{locationId}/history` | List |
| `create-draft` | `create_draft` | `POST /locations/{locationId}/drafts` | Single |
| `create-proposal` | `create_proposal` | `POST /locations/{locationId}/proposals` | Single |
| `create-report` | `create_report` | `POST /locations/{locationId}/reports` | Single |
| `proposal` | `get_proposal` | `GET /locations/{locationId}/proposals/{proposalId}` | Single |

Single responses use `{data: {...}}`. Lists use `{data: [...], nextCursor: string | null}`. The client reads `{error: {code, message}}` failures and returns the status, a safe code, a client-written message, and a valid `retryAfter` when present. On `401` check token validity. On `403` check scope and location access. On `404`, `405`, or `501` treat the operation as unavailable. On `422` correct the arguments or evidence. On `429` wait for `Retry-After` when supplied. Each call makes one HTTP request with a 30-second timeout and stops on failure.

Draft, proposal, and report inputs require a nonempty `evidence` array of `{id, source: "first_party"}` references for the selected location. Use IDs from the operator’s authorized records. Drafts accept `type` values `review`, `review_reply`, or `post`. A `review` additionally requires `visitorParticipating: true` and the participating visitor’s verbatim `visitorText`. The client checks that the returned draft text is identical. The operator’s API must verify evidence ownership, source, and participation. Preserve the visitor’s authorship and choice throughout. For a reply or post, use only the evidence references. Proposals and reports include `title` and `summary`.

The client projects responses to the fields in [the operation registry](../packages/agent-client/src/operations.mjs). Location results require `id`, `status`, and structured `provenance`. Other operations carry `provenance: "first_party"`, a recognized source, an observation timestamp, and an explicit `unknown` flag. Audit checks can report unknown coverage, and a null ranking indicates an observation without a measured rank. Feedback contains only consented QR responses. Review participation is a separate choice, and a withdrawal removes the response from subsequent reads and invalidates dependent replays. The registry contains the 12 canonical operations in the table.

The CLI and MCP tools call the versioned REST API. A request must satisfy the token's permissions and location grants, and its evidence must still be eligible. The client returns the API error when these checks fail.

Run `pnpm test:e2e:integration` against the isolated local Supabase stack. The Playwright case in `e2e/agent-platform.integration.ts` uses synthetic users to verify store isolation, token revocation, QR consent, draft replay and withdrawal, and CLI and MCP responses. The [outbox rehearsal](first-party-outbox.md#local-n8n-rehearsal-and-ci) verifies signed notifications and redelivery against a local n8n instance.

## Agent Skills

The six skills are under [`.agents/skills`](../.agents/skills). From the checkout they are available to hosts that discover skills there. For another host, install the six directories in its supported Agent Skills directory. The skills use the local MCP tools or their corresponding CLI commands. [Agent Skills specification](https://agentskills.io/specification)

- **Diagnose store performance** connects stored audit, feedback, rankings, and history to actionable findings.
- **Propose store improvements** prioritizes evidence-backed work and records internal proposals when requested.
- **Analyze store reviews** summarizes verified visitor feedback and supports internal drafts that preserve visitor authorship.
- **Analyze store competitors** compares comparable, verified measurements when available. The current registry provides store rankings and audits. It has no dedicated competitor data operation.
- **Report monthly store performance** builds a calendar-month report with coverage and comparable trends.
- **Manage multiple stores** compares authorized locations and keeps evidence and writes scoped to each store.

Run the client suites from the checkout root. All requests go to synthetic loopback fixtures.

```sh
npm --prefix packages/agent-client test
```
