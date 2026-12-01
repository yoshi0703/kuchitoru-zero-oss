import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  appError,
  readJsonObject,
  requireMutationKey,
  success,
} from "../_shared/http.ts";
import { SupabaseRepository } from "../_shared/supabase.ts";
import type { AppEnv, JsonObject } from "../_shared/types.ts";

const uuid = z.uuid();
const cursor = z.strictObject({
  beforeAt: z.iso.datetime({ offset: true }),
  beforeId: uuid,
});
const assignment = z.strictObject({
  assigneeId: uuid.nullable(),
  expectedAssigneeId: uuid.nullable(),
});

const errors = {
  UNAUTHORIZED: [401, "Valid authentication is required."],
  FORBIDDEN: [403, "Store manager access is required."],
  NOT_FOUND: [404, "This complaint is no longer available."],
  INVALID_ASSIGNEE: [422, "Choose a current member of this store."],
  INVALID_INPUT: [422, "Check the complaint or pagination parameters."],
  CONFLICT: [409, "The complaint assignment has changed."],
} as const;

function invalidInput() {
  return appError("INVALID_INPUT", errors.INVALID_INPUT[1], 422);
}

async function complaintRpc(
  c: Context<AppEnv>,
  operation: string,
  input: JsonObject,
) {
  const { userClaims, jwtClaims, supabaseAdmin } = c.var.supabaseContext;
  const member = uuid.safeParse(userClaims?.id);
  const session = uuid.safeParse(jwtClaims?.session_id);
  if (
    !member.success || !session.success ||
    jwtClaims?.role !== "authenticated" || jwtClaims.is_anonymous === true
  ) {
    throw appError("UNAUTHORIZED", errors.UNAUTHORIZED[1], 401);
  }
  const location = uuid.safeParse(c.req.param("storeId"));
  if (!location.success) throw invalidInput();

  const repository = new SupabaseRepository(supabaseAdmin);
  const result = await repository.rpc<{ error?: unknown; data?: unknown }>(
    operation,
    {
      p_member_id: member.data,
      p_session_id: session.data,
      p_location: location.data,
      ...input,
    },
  );
  if (typeof result.error === "string" && Object.hasOwn(errors, result.error)) {
    const code = result.error as keyof typeof errors;
    const [status, message] = errors[code];
    throw appError(code, message, status);
  }
  if (!result.data || result.error) {
    throw appError("INTERNAL_ERROR", "Could not process feedback.", 500);
  }
  return success(c, result.data);
}

export function registerFeedbackComplaints(app: Hono<AppEnv>) {
  const base = "/owner-api/v2/stores/:storeId/feedback-complaints";
  app.get(base, (c) => {
    const { beforeAt, beforeId } = c.req.query();
    const parsed = beforeAt === undefined && beforeId === undefined
      ? null
      : cursor.safeParse({ beforeAt, beforeId });
    if (parsed && !parsed.success) throw invalidInput();
    return complaintRpc(c, "internal_feedback_complaints_v1", {
      p_before_at: parsed?.data.beforeAt ?? null,
      p_before_id: parsed?.data.beforeId ?? null,
    });
  });
  app.put(`${base}/:complaintId/assignment`, async (c) => {
    const id = uuid.safeParse(c.req.param("complaintId"));
    requireMutationKey(c);
    const input = assignment.safeParse(await readJsonObject(c, 1024));
    if (!id.success || !input.success) throw invalidInput();
    return complaintRpc(c, "internal_feedback_complaint_assign_v1", {
      p_consent_id: id.data,
      p_assignee_id: input.data.assigneeId,
      p_expected_assignee_id: input.data.expectedAssigneeId,
    });
  });
}
