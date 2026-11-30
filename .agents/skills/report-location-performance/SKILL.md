---
name: report-location-performance
description: Assemble a Kuchitoru Zero location performance report from stored ranking observations, first-party feedback, audit, and improvement activity.
---

# Report location performance

1. Resolve the location and report period. Read `rankings`, `feedback_analysis` or `feedback`, `audit`, `improvements`, and `history` as relevant. For list results, pass returned cursors unchanged and summarize only the observed coverage.
2. State the date range, source coverage, key changes, and caveats. Compare rank observations only when the same keyword and comparable periods are available. Keep missing or unranked observations distinct from measured ranks.
3. Cite first-party evidence IDs for material claims. If the user asks to save the report, call `create_report` with the location ID, title, summary, evidence references, and a new idempotency key. Save only an internal report.
4. Return the report ID and available status, or describe the missing data or unavailable endpoint. Retain the same key and payload when retrying the same save.

Use local MCP or the corresponding `kuchitoru` commands. Use stored observations only and keep raw visitor details out of the report.
