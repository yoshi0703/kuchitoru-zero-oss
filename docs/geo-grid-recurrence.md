# Recurring geo-grid measurements

Recurring measurement starts off for every store. A store owner can preview a grid in Rank tracking, then grant permission for that grid and its quoted DataForSEO tariff. The grant specifies a 24-hour or 168-hour interval, an expiry after the first occurrence and within 90 days, and a ceiling of 1–30 run reservations. The first occurrence is one interval after approval. Run ceilings count reservations, including runs that later fail.

The existing worker invocation drains recurring and one-off geo-grid jobs through the same reservation and settlement paths. Keep the operator tariff amount and reference consistent on the owner API and workers. The tariff is the operator's modeled price for a DataForSEO task. The store's Tokyo-time UTC+09:00 daily budget, daily point limits, and current connection checks still apply. An observed tariff change, including missing tariff configuration, stops consent. Returning to a previous tariff requires a new owner grant.

A tick may reserve the latest due occurrence up to one hour after its scheduled time. Missed windows, an overlapping run, and exhausted daily budgets advance to the next occurrence without backfill. An occurrence is unique per store and scheduled instant. Its reservation and queue entries commit with the schedule advance. After a worker restart, an ambiguous paid submission stays in attention-required state. A persisted provider task ID can be polled through the existing read-only path.

The owner can revoke a grant by ID even with the feature paused. After the revoke commits, a waiting dispatch cannot acquire a permit. A dispatch with a permit already issued may reach the provider during its short validity window. Revocation does not cancel a provider task or release that day's reservation.

## Integration and local tests

- Owner routes are `GET/POST /meo-api/v1/stores/:storeId/rank/grids/schedule` and `DELETE /meo-api/v1/stores/:storeId/rank/grids/schedule/:scheduleId`. The enable route requires explicit consent and the current preview quote. The disable route targets the exact grant ID.
- Apply the recurrence migration before running the updated worker. The authenticated `meo-jobs` tick checks due occurrences before claiming grid jobs. The job worker rechecks each recurring paid point after decrypting its store credential. Legacy workers cannot dispatch recurring points.
- The database suite exercises the current and legacy paths using synthetic rows. The separate `supabase/tests/migrations/recurring_geo_grid_concurrency.sql` test needs a disposable local database with `dblink`, `pgtap`, and a local PostgreSQL socket. It runs concurrent scheduler, permit, and revoke transactions.
