---
name: draft-location-review-reply
description: Prepare an internal business-voice reply to verified first-party visitor feedback for a Kuchitoru Zero location.
---

# Draft a location review reply

1. Resolve the location with `locations` or `location`. Find the relevant visitor feedback with `feedback` and verify first-party provenance. Stop if the cited feedback is unavailable, ambiguous, or external.
2. Base the reply on what the visitor actually described. Keep the response in the business’s voice, avoid unsupported promises, and omit personal or sensitive details. Leave the visitor’s words intact when referring to them.
3. When asked to save the reply draft, call `create_draft` with the location ID, `type: "review_reply"`, the feedback ID as `source: "first_party"` evidence, and a new idempotency key.
4. Return the internal draft ID and status for review. If the service supplied draft text, present only the text grounded in that feedback. Keep sending and publishing outside this workflow.

Use local MCP or `kuchitoru create-draft --input`. If the endpoint is unavailable or evidence is rejected, explain the gap and stop. Retain the same key and payload for a retry of the same request.
