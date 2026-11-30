---
name: propose-location-improvements
description: Prioritize concrete improvements for a Kuchitoru Zero store using its audit, feedback, and history, and record an internal proposal when requested.
---

# Propose store improvements

1. Resolve the store through `list_locations` or `get_location`. Read `get_location_audit`, `list_improvements`, and `list_location_history`. Use `get_feedback_analysis` or `list_feedback` when visitor evidence is relevant.
2. Prioritize findings by impact, confidence, and feasibility. Check for duplicate work in the improvement list and history. Propose a concrete next action with its expected outcome and first-party evidence IDs.
3. When the operator asks to record an improvement, call `create_proposal` with the store ID, title, summary, verified evidence references, and a new idempotency key. Return its ID and status. Use `get_proposal` with both the store ID and proposal ID to check its status.
4. When a separate request calls for an internal announcement draft, use `create_draft` with `type: "post"` and verified first-party store facts. Use the business’s voice and omit customer quotes, testimonials, and unverified claims.

Use local MCP or the equivalent CLI commands. Report missing evidence or an unavailable creation endpoint. Retain the same key and payload when retrying the same save. Drafts and proposals stay in the operator’s review workflow. Approval, publishing, and execution are outside this workflow.

## Example

**Request**

> Suggest one improvement for Oak Street and give me a proposal preview in chat.

**Sample output**

> Priority 1 is to add opening hours to the store’s website. The dated audit records the hours check as missing. Showing current hours could help visitors plan a visit. The effect on visits is unknown. This proposal preview is read-only.
