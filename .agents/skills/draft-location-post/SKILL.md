---
name: draft-location-post
description: Prepare an internal location announcement draft in Kuchitoru Zero from verified first-party location facts.
---

# Draft a location post

1. Resolve the location with `locations` or `location`. Identify the announcement’s facts and verify them against the operator’s first-party records for that location. Ask for the missing fact if a claim such as hours or availability cannot be verified.
2. Keep the draft in the business’s voice. Use current verified details, and omit customer quotes, testimonials, external posts, and material with unknown provenance.
3. When asked to save the draft, call `create_draft` with the location ID, `type: "post"`, the first-party evidence IDs, and a new idempotency key.
4. Report the internal draft ID and any returned status or supported text for operator review. If its content relies on absent or unverified facts, report the mismatch.

Use local MCP or `kuchitoru create-draft --input`. If the required endpoint or evidence is unavailable, stop. Retain the same key and payload for a retry of the same request.
