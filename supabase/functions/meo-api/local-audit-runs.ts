import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  appError,
  readJsonObject,
  requestHashes,
  requireMutationKey,
  success,
} from "../_shared/http.ts";
import { auditLocalEvidence } from "../_shared/local-evidence/audit.ts";
import type { AppEnv, JsonObject } from "../_shared/types.ts";

const path = "/meo-api/v1/stores/:storeId/local-audit/runs";
const input = z.strictObject({
  revision: z.uuid(),
  settingsVersion: z.iso.datetime({ offset: true }),
  destinationId: z.uuid().nullable(),
  confirmed: z.boolean(),
}).refine((body) => body.confirmed === (body.destinationId !== null));

type Run = <T>(
  c: Context<AppEnv>,
  name: string,
  params: JsonObject,
) => Promise<T>;

function sessionId(c: Context<AppEnv>) {
  const { jwtClaims, userClaims } = c.var.supabaseContext;
  const session = z.uuid().safeParse(jwtClaims?.session_id);
  if (
    !userClaims?.id || jwtClaims?.role !== "authenticated" ||
    jwtClaims.is_anonymous === true || !session.success
  ) {
    throw appError(
      "AUDIT_LOGIN_REQUIRED",
      "Sign in to run a store audit.",
      401,
    );
  }
  return session.data;
}

export function registerLocalAuditRunRoutes(
  app: Hono<AppEnv>,
  run: Run,
  now: () => number,
) {
  app.get(path, async (c) => {
    const state = await run(c, "internal_meo_local_audit_run_state", {
      p_session_id: sessionId(c),
    });
    return success(c, state);
  });

  app.post(path, async (c) => {
    const session = sessionId(c);
    const key = requireMutationKey(c);
    const parsed = input.safeParse(await readJsonObject(c, 1024));
    if (!parsed.success) {
      throw appError(
        "INVALID_AUDIT_INPUTS",
        "Check the audit revision and recipient.",
        400,
      );
    }
    const { revision, settingsVersion, destinationId, confirmed } = parsed.data;
    const evidence = await run<JsonObject>(
      c,
      "internal_meo_local_audit_run_inputs",
      { p_session_id: session },
    );
    const audit = auditLocalEvidence(evidence, new Date(now()).toISOString());
    if (!audit.canEdit) {
      throw appError(
        "AUDIT_OWNER_REQUIRED",
        "Only the current store owner can record an audit.",
        403,
      );
    }
    if (!audit.editor?.revision || audit.editor.revision !== revision) {
      throw appError(
        "AUDIT_REVISION_CONFLICT",
        "Reload the current owner-attested evidence.",
        409,
      );
    }
    if (audit.editor.settingsVersion !== settingsVersion) {
      throw appError(
        "AUDIT_SETTINGS_CHANGED",
        "Reload the current store settings.",
        409,
      );
    }
    const statuses = Object.fromEntries([
      ...audit.checks.map((check) => [check.field, check.status]),
      ["faq", audit.faqComparison.status],
      ...audit.externalChecks.map((check) => [check.check, check.status]),
    ]);
    const hashes = await requestHashes(
      key,
      c.req.method,
      c.req.path,
      parsed.data,
    );
    const receipt = await run(c, "internal_meo_local_audit_complete", {
      p_session_id: session,
      p_revision: revision,
      p_settings_version: settingsVersion,
      p_statuses: statuses,
      p_destination_id: destinationId,
      p_confirmed: confirmed,
      p_key_hash: hashes.keyHash,
      p_request_hash: hashes.requestHash,
    });
    return success(c, receipt);
  });
}
