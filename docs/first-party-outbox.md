# First-party webhook delivery

[日本語の更新手順と通知同意の説明](first-party-outbox.ja.md)

The outbox is opt-in for self-hosted Community installations. An eligible operation, its event, and its authorized deliveries commit in one PostgreSQL transaction. Destinations apply to future events.

| Event | Origin | Eligible source |
| --- | --- | --- |
| `audit.completed` | `local_first_party_audit` | An owner of a published store ran the audit on the current owner-attested inputs, selected one recipient with `audit:read`, and confirmed delivery. |
| `feedback.received` | `public_interview` | A newly submitted QR survey with explicit notification consent for the store's published disclosure. |
| `report.generated` | `developer_report` | A newly created location-status report, or a nested report based entirely on active survey-publication state recorded by the server. |
| `proposal.created` | `developer_proposal` | A location-status proposal, or a nested proposal based entirely on the same server-recorded state. |
| `action.approval_requested` | `developer_proposal_review` | A store owner or admin explicitly requested a human review of a pending first-party proposal, selected a destination and authorized its notification. |

Each body contains `version`, `id`, `type`, `origin`, `storeId`, `resourceId`, and `occurredAt` (UTC). For reports and proposals, the resource UUID matches the persistent ID returned by the Developer API. A feedback notification uses an opaque consent-record UUID. The envelope carries identifiers and event metadata only.

### QR notification consent

The QR form displays the store, public recipient name, HTTPS host, disclosure reference, purpose, and version next to a separate, default-off checkbox. The notice says that a survey arrived. The payload excludes answer text, ratings, the survey session identifier, and the withdrawal link. Developer API survey consent covers API access only. Feedback-derived reports and proposals remain ineligible for delivery.

Each new session can receive one immutable disclosure. A disabled disclosure or changed store name invalidates its offer. A replacement only applies to sessions started after it was enabled. Keep the private link from the submission response to withdraw webhook consent for that submission. A notice that already passed its final delivery authorization check may still arrive after withdrawal. Notices already delivered cannot be recalled.

## Upgrade an existing outbox installation

Stop all old outbox workers before applying migrations or starting the new distribution. An old process may hold a claimed envelope in memory. Quarantining its database row cannot stop that process from using the envelope. The distribution's `up` command can apply migrations and leaves separately scheduled workers running. A request already sent can reach the receiver after the process exits. A delivered notice cannot be recalled.

1. Find every scheduler and running worker for this database, including manual jobs and workers on other hosts. Pause all launch paths, including cron, timers, containers, and automatic restarts. Stop active workers and confirm exit in their supervisor or process group. An empty database queue, a disabled scheduler, and an expired lease are insufficient to verify process exit.

   For a systemd worker running in a dedicated service cgroup on Linux cgroup v2, run the helper on each worker host with the actual unit names. It stops the timer first, waits for the service stop, and checks the service state, PIDs, and any remaining cgroup. For other supervisors, keep the schedules disabled and use their equivalent stop and task-exit checks. The helper covers the named local units only.

   ```sh
   sudo sh scripts/outbox/quiesce-systemd.sh kuchitoru-outbox.timer kuchitoru-outbox.service
   ```

2. Once every old worker has exited, use the new checkout to apply the pending migrations in order to the intended Community database. For the bundled Docker installation, run the migration service separately against the running database before `up`. Other installations can use their usual migration runner. Check the migration history for `20261130230005_outbox_source_and_recipient_authorization.sql` and `20261201000005_outbox_feedback_disclosures.sql`. The former cancels old pending or leased deliveries, closes open attempts, disables unbound destinations, and retires the old claiming RPC. Keep the historical records and leave cancelled deliveries cancelled.

   ```sh
   ./scripts/self-host.sh migrate
   ```

   Verify that both versions are recorded in the target database.

   ```sql
   select version from supabase_migrations.schema_migrations
   where version in ('20261130230005', '20261201000005')
   order by version;
   ```

3. Confirm the migrations succeeded, deploy the updated app and worker, and point all scheduler entries at the new checkout. For the bundled distribution, run `./scripts/self-host.sh up` with the worker schedules still paused. Reload changed systemd unit files with `sudo systemctl daemon-reload`, then start the updated timer. Re-register quarantined destinations with an authorized recipient before expecting delivery to them.

   ```sh
   sudo systemctl start kuchitoru-outbox.timer
   ```

Keep worker schedules paused if exit cannot be verified, migration fails, or the updated release is unavailable. If quarantine was already applied while an old process was running, stop and confirm exit of that process before resuming delivery with the updated worker. Use migration history to resume the upgrade.

## Operator commands

Apply all outbox migrations before running the worker. Run the following from the repository root with Node.js 24. Pass `SUPABASE_URL` and a `SUPABASE_SECRET_KEY` exclusively to the trusted operator process. The worker accepts an HTTPS database gateway URL, with HTTP available for an IPv4 or IPv6 loopback development gateway. Set `OUTBOX_SIGNING_KEY` to 32 randomly generated bytes encoded as 64 hexadecimal characters. Keep the master key in the worker environment.

```sh
node scripts/outbox/cli.mjs register <store-uuid> <receiver-https-url> <recipient-token-uuid>
node scripts/outbox/cli.mjs signing-key <destination-uuid>
node scripts/outbox/cli.mjs enable-feedback <destination-uuid> "<public recipient name>"
node scripts/outbox/cli.mjs disable-feedback <disclosure-uuid>
node scripts/outbox/cli.mjs run
node scripts/outbox/cli.mjs disable <destination-uuid>
```

The URL must use a public DNS hostname and standard HTTPS port 443. Use a receiver path without a query string, fragment, or credentials. Registration probes DNS and performs a certificate-verified TLS handshake without sending an HTTP request. Every attempt resolves the hostname again and refuses the entire DNS answer set if any address is private, internal, special-purpose, or otherwise disallowed. The worker connects directly to one validated address and verifies the original hostname with normal TLS trust before transmitting the signed POST. It does not follow redirects. A normal receiver must be able to accept an HTTPS connection on a public address.

Registration binds the destination to the UUID of an active scoped Developer API token belonging to a confirmed owner or admin for the store. Supply the token UUID, the identifier displayed by token management, and share the resulting destination signing key only with that recipient. Registering the same active store, URL and token returns the same destination UUID after revalidation. A new URL or recipient requires disabling the original destination and registering a new one. The new destination gets a new signing key and receives future eligible events. Keep signing-key output out of terminal captures and logs.

Feedback uses a recipient token with `feedback:read` for that store. Enable one disclosure per store and use a public name visitors can recognize. The exact registered destination is referenced by the disclosure ID. The form shows its host and keeps its private path out of the disclosure. Disable the existing disclosure before enabling a replacement. Enabling feedback leaves the other event scopes unchanged.

The database checks the source record and current recipient permissions at claim and again immediately before the HTTP request. For QR notifications it checks active consent for the exact disclosure and destination. For reports and proposals it checks current creator permissions as well. The final check also verifies the leased destination URL. A transmission authorized before a withdrawal or revocation may still reach the receiver afterward.

Schedule `run` with the self-hosted scheduler. Each invocation processes up to 20 claims or lease recoveries, with a 10-second delivery deadline and a 60-second claim lease. A `2xx` response acknowledges delivery. Network errors, expired leases, and HTTP `408`, `425`, `429`, or `5xx` responses retry after 30 seconds, 1 minute, 2 minutes, 4 minutes, 8 minutes, and 15 minutes. Policy denials, redirects, and other responses are terminal. Seven attempts is the limit. The private `outbox_deliveries` and `outbox_attempts` tables retain state, timestamps, safe outcomes, and HTTP status codes. They never store response bodies or signing keys. Store deletion removes the store's outbox records. There is no automatic outbox history pruning in this change.

## Receiver contract

Verify the HMAC over the raw HTTP request body before parsing it or causing side effects. Read the headers case-insensitively.

| Header | Value |
| --- | --- |
| `X-Kuchitoru-Timestamp` | Integer UNIX seconds, refreshed on each attempt |
| `X-Kuchitoru-Delivery` | Stable delivery UUID for the event and destination |
| `X-Kuchitoru-Attempt` | Integer from 1 to 7 |
| `X-Kuchitoru-Signature` | `v1=` followed by the lowercase, hex-encoded HMAC-SHA256 |

The signed bytes are the UTF-8 prefix `v1.<timestamp>.<delivery-uuid>.<attempt>.` followed by the exact body bytes. Decode the destination's hex key into bytes before computing the HMAC, compare in constant time, and reject timestamps more than 300 seconds in either direction. Keep worker and receiver clocks synchronized. Valid requests may be replayed within the signature window and retried with a fresh timestamp after it. Atomically deduplicate by `id` before applying a receiver-side change. A duplicate that already committed should return `2xx` so the worker stops retrying.

### n8n example

Import the example workflow into a self-hosted n8n instance. The workflow verifies the binary raw body and writes one row per authenticated event into an operator-owned PostgreSQL table. The Postgres entry is the example's only business effect. This example assumes a dedicated, trusted n8n instance with Code-node access to the `crypto` built-in and the `OUTBOX_DESTINATION_KEY` environment value. If the instance uses separate task runners, configure that access where the Code node executes. Connect “Record event once” to a restricted PostgreSQL connection with insert and select access to this table. [Workflow JSON](examples/n8n-first-party-outbox.json)

```sql
create table outbox_example_events (
  event_id uuid primary key,
  event_type text not null,
  received_at timestamptz not null default now()
);
```

Configure the derived key and activate the workflow for the registered receiver. Set a request-size limit at the ingress and keep execution data saving disabled. The example returns `401` for a bad or stale signature and `204` after a new or already-committed event. If adapting the example to update application state, perform that update and the event deduplication in the same receiver transaction.

## Developer API reports and proposals

Flat and nested operations enqueue from new entries in the Developer API idempotency ledger. Dispatch checks the persisted report or proposal and the current eligibility of each referenced nested evidence record. Both the creator and recipient must have the appropriate `reports:write` or `proposals:write` scope for the store. Legacy report ID materialization updates an existing ledger row. Persistence-only backfills and idempotent replays produce no delivery.

### Other event producers

The event table above lists every active producer. Ranking measurements and legacy audits have no destination-specific sharing record. The worker does not forward manual ranks, older diagnoses, GBP-derived data, or records of unknown origin.

In the store's proposal review screen, choose **Request approval**, select the exact destination and confirm the metadata to send. The recipient needs an active store-bound `proposals:read` token. On every attempt, the worker rechecks the requester's store role, the selected recipient, eligibility of the proposal's evidence, and its pending status. Creating, approving or rejecting a proposal alone sends no approval-request notification. Historical decisions are not replayed. There is no producer for terminal action execution results.

## Local n8n rehearsal and CI

Run the rehearsal from the repository root with Node.js 24, Deno 2.9.2, OpenSSL, and a local Docker engine. The script pulls digest-pinned n8n, PostgreSQL, and PostgREST images if needed.

```sh
sh scripts/outbox/rehearsal/run.sh
```

The rehearsal creates an internal Docker network with no published ports. PostgreSQL applies the Developer API and outbox migrations in order. Synthetic legacy and GBP inputs test each outbox boundary, and simulated outstanding work checks upgrade quarantine. The public QR handler runs on loopback and uses the disposable PostgREST gateway. The rehearsal exercises omitted, denied and granted Developer API consent, then tests the separate webhook choice. It verifies rollback on enqueue failure, affirmative consent, omitted and denied choices, wrong-store and wrong-version choices, replay, withdrawal, and replacement of a disclosed destination.

The n8n CLI imports and activates the workflow locally. It records a signed QR notification and authorized report and proposal events at the isolated receiver. The relay returns `503` after recording the first receipt, and redelivery returns `204` without duplicating it. The rehearsal also checks historical materialization and backfills, persistent IDs, and wrong-store registration. The TLS relay verifies that post-claim withdrawal, recipient revocation, and disclosure replacement stop the HTTP request itself.

Auth records, Turnstile verification, and receiver certificates are synthetic fixtures. The script prints only stages and results. The independent reusable GitHub Actions workflow runs the same local script and Node tests.

## Offline verification

```sh
node --test scripts/outbox/outbox.node-test.mjs
node scripts/verify-community-boundaries.mjs
pnpm test:db
```

Run the database suite against a disposable local Supabase database with all migrations applied. It uses synthetic records and never contacts the receiver URLs. The Node suite uses stub DNS and an isolated loopback TLS server with an ephemeral certificate. The test harness supplies that address directly to the pinned transport. The production destination policy rejects loopback.

## Record a Local SEO audit

In **Local SEO and AIO audit**, save your store’s own evidence. Choose **View or record this audit** to see the record for the current inputs. **Run and record audit** evaluates those inputs on the server. The receipt keeps the four NAP and website comparison outcomes, the FAQ outcome and four external checks marked unknown. It stores no raw NAP, FAQ answers or provider output. A store can record up to 50 distinct snapshots per rolling 24 hours. Reopening the same snapshot retrieves its existing receipt.

A notification is optional. The owner of a published store can select one registered recipient, confirm the notice and record the audit. The seven-field envelope contains the record ID. The worker rechecks the owner, evidence revision, store settings and recipient scope before delivery. A private receipt cannot later be attached to a recipient.
