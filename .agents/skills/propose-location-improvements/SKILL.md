---
name: propose-location-improvements
description: Evaluate a Kuchitoru Zero location’s stored audit, feedback, and improvement history, then record an internal proposal when requested.
---

# Propose location improvements

1. Resolve the location through `locations` or `location`. Read `audit`, `improvements`, and `history` for the location. Use `feedback_analysis` or `feedback` for relevant visitor evidence when available.
2. Identify a concrete improvement with an expected outcome and first-party evidence IDs. Use the history to check for duplicates and distinguish recorded findings from suggested changes.
3. When the user asks to record the proposal, call `create_proposal` with a title, summary, location ID, evidence references, and a new idempotency key. This records an internal proposal for operator review.
4. Return the proposal ID and status. Use `proposal` with that ID for a status check. Keep approval, publication, and external execution outside the workflow.

Use local MCP or the corresponding `kuchitoru` commands. Describe missing data instead of guessing. If the create endpoint is unavailable, report that the proposal was not recorded. Retain the same key and payload for a retry of the same request.
