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

`kuchitoru.mjs --help` lists commands. `kuchitoru.mjs operations` lists the same argument schemas as MCP `tools/list`. Use `<operation> --help` for a single schema.

```sh
./packages/agent-client/bin/kuchitoru.mjs location --location-id demo-location
./packages/agent-client/bin/kuchitoru.mjs feedback --location-id demo-location --limit 10
./packages/agent-client/bin/kuchitoru.mjs feedback --location-id demo-location --limit 10 --cursor 'cursor-from-previous-page'
./packages/agent-client/bin/kuchitoru.mjs proposal --proposal-id demo-proposal
```

List operations accept a positive integer `limit` and an opaque `cursor`. Pass the last response’s `nextCursor` unchanged. A null cursor ends pagination. The CLI writes successful JSON to stdout and an error envelope to stderr. Exit code `2` indicates invalid usage or operation arguments. Exit code `1` indicates a runtime failure.

Mutation input comes from `--input path.json` or `--input -` for stdin. The following synthetic example records a proposal for operator review.

```sh
./packages/agent-client/bin/kuchitoru.mjs create-proposal --input - <<'JSON'
{
  "locationId": "demo-location",
  "idempotencyKey": "88d10ab7-08e9-4778-8dec-346ea3a28f43",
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
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"feedback","arguments":{"locationId":"demo-location","limit":10}}}
```

Tool results carry JSON in a text content block. MCP versions from `2025-06-18` also receive the same value in `structuredContent`. Developer API failures are tool results with `isError: true`. Malformed RPC messages, unknown tools, and invalid tool arguments receive JSON-RPC errors.

## Operations and Stream C integration

Paths are relative to `/functions/v1/developer-api/v1`. Location subresources use the location ID as a path segment. Creation requests use a top-level collection and carry the location ID in the JSON body. The CLI maps hyphens to underscores for MCP names.

| CLI | Method and path | Success |
| --- | --- | --- |
| `locations` | `GET /locations` | List |
| `location` | `GET /locations/{id}` | Single |
| `feedback` | `GET /locations/{id}/feedback` | List |
| `feedback-analysis` | `GET /locations/{id}/feedback/analysis` | Single |
| `rankings` | `GET /locations/{id}/rankings` | List |
| `audit` | `GET /locations/{id}/audit` | Single |
| `improvements` | `GET /locations/{id}/improvements` | List |
| `history` | `GET /locations/{id}/history` | List |
| `create-draft` | `POST /drafts` | Single |
| `create-proposal` | `POST /proposals` | Single |
| `create-report` | `POST /reports` | Single |
| `proposal` | `GET /proposals/{proposalId}` | Single |

Single responses use `{data: {...}}`. Lists use `{data: [...], nextCursor: string | null}`. The client reads `{error: {code, message}}` failures and returns the status, a safe code, a client-written message, and a valid `retryAfter` when present. On `401` check token validity. On `403` check scope and location access. On `404`, `405`, or `501` treat the operation as unavailable. On `422` correct the arguments or evidence. On `429` wait for `Retry-After` when supplied. Each call makes one HTTP request with a 30-second timeout and stops on failure.

Draft, proposal, and report inputs require a nonempty `evidence` array of `{id, source: "first_party"}` references for the selected location. Use IDs from the operator’s authorized records. Drafts accept `type` values `review`, `review_reply`, or `post`. A `review` additionally requires `visitorParticipating: true` and the participating visitor’s verbatim `visitorText`. The client checks that the returned draft text is identical. The operator’s API must verify evidence ownership, source, and participation. Preserve the visitor’s authorship and choice throughout. For a reply or post, use only the evidence references. Proposals and reports include `title` and `summary`.

The client projects responses to the fields in [the operation registry](../packages/agent-client/src/operations.mjs). It requires `provenance: "first_party"` for feedback, analysis, rankings, audits, improvement items, drafts, proposals, and reports. Location and history results expose only normalized metadata. An unrecognized provenance or invalid response shape stops the operation. The configured API is responsible for providing accurate provenance. Drafts and proposals are internal records for operator review. The registry contains only the tabled operations.

The checkout used for Stream D did not contain the Stream C REST implementation. The route grouping, pagination assignments, mutation fields, and response projections above describe the assumptions exercised by Stream D’s synthetic fixtures. Validate them with the real API during C+D integration, including token scope, evidence ownership, and idempotent replay.

## Agent Skills

The six skills are under [`.agents/skills`](../.agents/skills). From the checkout they are available to hosts that discover skills there. For another host, install the six directories in its supported Agent Skills directory. The skills use the local MCP tools or their corresponding CLI commands.

- **Review location feedback** summarizes first-party feedback and reported themes.
- **Prepare a visitor review draft** preserves a participating visitor’s exact text.
- **Draft a location review reply** prepares a business-voice response grounded in first-party feedback.
- **Draft a location post** prepares an internal business announcement draft using verified facts.
- **Propose location improvements** records an evidence-backed proposal and reads its status.
- **Report location performance** assembles an internal report from stored location signals.

Run the client suites from the checkout root. All requests go to synthetic loopback fixtures.

```sh
npm --prefix packages/agent-client test
```
