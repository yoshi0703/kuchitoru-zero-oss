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

`kuchitoru.mjs --help` lists commands. `kuchitoru.mjs operations` lists the input and output schemas from the MCP registry. Use `<operation> --help` for a single operation.

```sh
./packages/agent-client/bin/kuchitoru.mjs location --location-id demo-location
./packages/agent-client/bin/kuchitoru.mjs feedback --location-id demo-location --limit 10
./packages/agent-client/bin/kuchitoru.mjs feedback --location-id demo-location --limit 10 --cursor 'cursor-from-previous-page'
./packages/agent-client/bin/kuchitoru.mjs proposal --location-id demo-location --proposal-id demo-proposal
```

List operations accept a positive integer `limit` and an opaque `cursor`. Pass the last response’s `nextCursor` unchanged. A null cursor ends pagination. The CLI writes successful JSON to stdout and an error envelope to stderr. Exit code `2` indicates invalid usage or operation arguments. Exit code `1` indicates a runtime failure.

Mutation input comes from `--input path.json` or `--input -` for stdin. The following synthetic example records a proposal for operator review.

```sh
kuchitoru_idempotency_key=$(node -p 'require("node:crypto").randomUUID()')
./packages/agent-client/bin/kuchitoru.mjs create-proposal --input - <<JSON
{
  "locationId": "demo-location",
  "idempotencyKey": "$kuchitoru_idempotency_key",
  "title": "Review entrance signage",
  "summary": "Check whether the hours sign is visible from the sidewalk.",
  "evidence": [{"id": "demo-feedback", "source": "first_party"}]
}
JSON
```

Generate a fresh key, preferably a UUID, for each new mutation. The client sends it as `Idempotency-Key`. On a timeout, rate limit, or invalid success response, the server may already have recorded the operation. Retain the same key and payload if retrying. A `409` calls for inspecting the conflict before sending a new mutation.

## Local MCP

Launch the server as a stdio child process on the same machine and under the same account as the credential file. Example Codex configuration using an absolute checkout path.

```toml
[mcp_servers.kuchitoru]
command = "node"
args = ["/absolute/path/to/kuchitoru-zero-oss/packages/agent-client/bin/kuchitoru-mcp.mjs"]
```

Use the host’s equivalent local stdio settings when it uses another config format. Pass `KUCHITORU_CONFIG` as a path in the host’s process environment only when using a separate credential file. Credential entry happens through the CLI.

The server reads and writes one JSON-RPC message per line. The host sends `initialize` and then the `notifications/initialized` notification before tool discovery or execution. For example, after initialization the host can send:

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_feedback","arguments":{"locationId":"demo-location","limit":10}}}
```

For MCP versions from `2025-06-18`, `tools/list` advertises an `outputSchema` for each tool. Successful calls return a `structuredContent` object validated against that schema and carry the same JSON in a text content block. Older versions receive the text block. Developer API failures use `isError: true` with an error envelope in text. Malformed RPC messages, unknown tools, and invalid tool arguments receive JSON-RPC errors.

## Operations and Stream C integration

Paths are relative to `/functions/v1/developer-api/v1`. Each store operation takes a `locationId` argument and uses it in `/locations/{locationId}`. For writes, the client removes `locationId` and `idempotencyKey` from the JSON payload because the path and header carry them. Proposal lookup takes both `locationId` and `proposalId`.

| CLI | MCP | Method and path | Success |
| --- | --- | --- | --- |
| `locations` | `list_locations` | `GET /locations` | List |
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

The client projects responses to the fields in [the operation registry](../packages/agent-client/src/operations.mjs). Location results require `id`, `status`, and a structured `provenance` object with `firstParty: true`, `source: "location_registry"`, a `timestamp`, and `unknown: false`. The other content projections require `provenance: "first_party"` for feedback, analysis, rankings, audits, improvement items, drafts, proposals, and reports. History exposes normalized metadata. An unrecognized provenance or invalid response shape stops the operation. The configured API is responsible for providing accurate provenance. Drafts and proposals are internal records for operator review. The registry contains only the tabled operations.

Stream D’s synthetic tests exercise the frozen routes, pagination, mutation fields, and response projections above. A provisional check against Stream C `ebb4933b0679b5244a9a8ddce13b82c85861eaec` verified location paging, status, structured provenance, and scoped token behavior. That intermediate C commit uses top-level proposal and report routes with fixed status payloads. It returns `422 ENDPOINT_UNAVAILABLE` for feedback, feedback analysis, rankings, audit, improvements, history, and drafts on its own routes. Stream D’s store-scoped paths for those operations return `404` against the intermediate API.

The local Playwright case in `e2e/agent-platform.integration.ts` uses explicitly confirmed synthetic users. It checks store isolation, token revocation, and the CLI and MCP location contracts. Final C and E commits are required to verify consented QR feedback, evidence, draft availability, and signed event metadata in integration CI.

## Agent Skills

The six skills are under [`.agents/skills`](../.agents/skills). From the checkout they are available to hosts that discover skills there. For another host, install the six directories in its supported Agent Skills directory. The skills use the local MCP tools or their corresponding CLI commands.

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
