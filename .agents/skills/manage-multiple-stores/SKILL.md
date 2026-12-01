---
name: manage-multiple-stores
description: Review and prioritize work across Kuchitoru Zero stores accessible to the operator while keeping requests and evidence scoped to each store.
---

# Manage multiple stores

1. Get the scoped store list with `list_locations`, following its cursor when required. Confirm the requested subset by ID and verify ambiguous stores with `get_location`.
2. Read each store independently using the appropriate scoped tools. Use `get_location_audit`, `list_improvements`, and `list_location_history` for operational status. Use `list_rankings` and `get_feedback_analysis` when needed for comparable performance signals.
3. Present each store’s status, priority, and data gaps. Report scope or unavailable endpoint errors for the affected store. Avoid comparing incomparable periods, and keep evidence tied to the store that produced it.
4. For a requested proposal or report, use a separate `create_proposal` or `create_report` call for each selected store with its own evidence and idempotency key. Return outcomes per store so a partial failure is visible. Reuse a key only for the same payload and store.

Use local MCP or equivalent CLI commands. Work within the operator’s authorized stores and keep approvals and external actions in the operator’s separate workflow.

## Example

**Request**

> Give me a priority for River Road and Park Lane from their latest records.

**Sample output**

> River Road’s first priority is to check the store website’s opening hours, which its audit records as missing. Park Lane’s audit is outside the token’s scope, so its priority is unknown. Compare priorities once both stores have accessible evidence. This review is read-only.
