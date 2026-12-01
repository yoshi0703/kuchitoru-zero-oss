---
name: report-monthly-store-performance
description: Build a calendar-month performance report for a Kuchitoru Zero store using stored ranking, first-party feedback, audit, and improvement activity.
---

# Report monthly store performance

1. Verify the store with `get_location` and agree on the calendar month. Use the store timezone when available and state the calendar dates and timezone used.
2. Read `list_rankings`, `get_feedback_analysis` or `list_feedback`, `get_location_audit`, `list_improvements`, and `list_location_history` as relevant. Use returned timestamps and cursors to cover the month. Treat a snapshot or undated analysis as context unless its period is verified.
3. Summarize observations, material changes, and open improvements. Compare to the prior month only for like-for-like data with comparable coverage. Include evidence IDs and identify any unavailable signals.
4. When the operator asks to save the report, call `create_report` with the store ID, title, summary, first-party evidence references, and a new idempotency key. Report the ID and available status. Retain the same key and payload for a retry of the same save.

Use local MCP or equivalent CLI commands. Keep visitor identities and raw provider material out of the report.

## Example

**Request**

> Preview the September 2026 performance report for River Road using Asia/Tokyo. Compare with August where the records support it.

**Sample output**

> September 1–30, 2026, Asia/Tokyo. The store had 12 consented feedback responses, with an average rating of 4.4 across 10 rated responses. The month-over-month change is unknown because August coverage could not be verified. This report preview is read-only.
