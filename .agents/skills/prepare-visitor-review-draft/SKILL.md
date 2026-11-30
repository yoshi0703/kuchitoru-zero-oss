---
name: prepare-visitor-review-draft
description: Save an internal Kuchitoru Zero review draft in the participating visitor’s exact words when the visitor requests it and first-party evidence is available.
---

# Prepare a visitor review draft

1. Resolve the location with `locations` or `location` and locate the visitor’s first-party record with `feedback`. Verify that the visitor is actively participating and explicitly chooses to save their own wording. Stop if participation, the source record, or the exact words are uncertain.
2. Use the text the visitor chose verbatim, including their phrasing, tone, and spacing. Leave authorship and the decision to continue with the visitor. A request from the operator alone is insufficient for this draft.
3. Call `create_draft` with the location ID, `type: "review"`, the relevant evidence reference with `source: "first_party"`, `visitorParticipating: true`, the verbatim `visitorText`, and a new idempotency key.
4. Report the draft ID and any returned status. Keep the draft internal. Requests to invent, expand, rewrite, or publicly submit a visitor testimonial fall outside this workflow.

Use local MCP or `kuchitoru create-draft --input`. If the endpoint is unavailable or returns changed wording, stop. If repeating an uncertain attempt, reuse the same key and payload after any reported `Retry-After`.
