# Offline disaster recovery rehearsal

[日本語](recovery.md)

This rehearsal exercises the Community database on synthetic data. It needs an
unprivileged shell and PostgreSQL 17 server and client
tools, including the `pgcrypto` extension. The rehearsal runs without network
access. GitHub Actions runs it on relevant pull requests and on manual dispatch.
The PostgreSQL container has a read-only checkout and no network access during the rehearsal.

From the repository root, run:

```sh
scripts/test-disaster-recovery-guards.sh
scripts/test-disaster-recovery.sh --disposable
```

If `initdb` is outside your PATH, set `RECOVERY_PG_BIN` to the absolute directory
containing the matching server and client tools. For example, for a standard
Debian PostgreSQL 17 installation:

```sh
RECOVERY_PG_BIN=/usr/lib/postgresql/17/bin scripts/test-disaster-recovery.sh --disposable
```

The script requires `--disposable` and rejects connection variables such as
`DATABASE_URL`, `PGHOST` and `PGSERVICE`. It creates three databases in its own
temporary cluster and verifies the cluster's data directory, database name,
local connection and disabled TCP listener before applying SQL or restoring.
The cluster uses a private Unix socket and temporary files under
`/tmp/kz-dr.*`. The script stops the server and removes its temporary files on
normal exit or when interrupted by HUP, INT or TERM. If the server cannot be
confirmed stopped, the script exits with an error and reports the directory it
kept for inspection.

1. Apply the repository's Community migrations using the self-hosted migration
   runner. Insert fictional owners, stores, interview sessions, messages and a
   private runtime setting. Take a custom-format PostgreSQL dump.
2. Restore the dump in one transaction into an empty database. Compare the
   schema, including grants and policies, and migration history against the
   source. Verify the fixture values and joins. Under the
   `authenticated` role, verify that each owner sees their own rows and that an
   anonymous sign-in sees none.
3. Run a synthetic upgrade on the restored database. An earlier migration
   commits. A subsequent migration changes schema and data and then fails at an
   intentional error. Verify that its schema, data and history changes were
   rolled back, that the earlier commit remains and that the runner stopped
   before the next migration.
4. Restore the same pre-upgrade dump into another empty database and repeat the
   data, schema, RLS and history checks. This verifies recovery even when part
   of an upgrade committed.

All three databases share the temporary cluster's fixture roles. The rehearsal
covers a logical database dump on one PostgreSQL version with a minimal Auth
schema. A full-stack exercise would cover cluster globals, the Supabase Auth
service, other services, cross-version upgrades and recovery time and recovery
point objectives. Follow the repository's incident response guidance for live
incidents. [Operations](operations.en.md#incident-response)
