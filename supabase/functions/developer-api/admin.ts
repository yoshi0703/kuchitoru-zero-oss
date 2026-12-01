import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  appError,
  readJsonObject,
  requestHashes,
  requireMutationKey,
  sha256Hex,
  success,
} from "../_shared/http.ts";
import { SupabaseRepository } from "../_shared/supabase.ts";
import type { AppEnv, JsonObject } from "../_shared/types.ts";
import {
  type DeveloperApiTransport,
  type ErrorCode,
  errors,
  operatorEvidenceInput,
  tokenInput,
  trustedTransport,
  uuid,
} from "./contract.ts";

function humanSession(c: Context<AppEnv>) {
  const { userClaims, jwtClaims, supabaseAdmin } = c.var.supabaseContext;
  const member = uuid.safeParse(userClaims?.id);
  const session = uuid.safeParse(jwtClaims?.session_id);
  if (
    !member.success || !session.success ||
    jwtClaims?.role !== "authenticated" ||
    jwtClaims.is_anonymous === true
  ) {
    throw appError("UNAUTHORIZED", "Valid authentication is required.", 401);
  }
  return {
    memberId: member.data,
    sessionId: session.data,
    repository: new SupabaseRepository(supabaseAdmin),
  };
}

function assertResult(result: { error?: ErrorCode }) {
  if (result.error) {
    const [status, message] = errors[result.error];
    throw appError(result.error, message, status);
  }
}

async function administer(
  c: Context<AppEnv>,
  operation: "list" | "create" | "revoke",
  input: JsonObject = {},
  secret?: string,
) {
  const { memberId, sessionId, repository } = humanSession(c);
  const result = await repository.rpc<{
    error?: ErrorCode;
    issued?: boolean;
    token?: JsonObject;
  }>("internal_developer_api_admin_v1", {
    p_member_id: memberId,
    p_session_id: sessionId,
    p_operation: operation,
    p_input: input,
    p_key_hash: operation === "list"
      ? null
      : await sha256Hex(requireMutationKey(c)),
    p_token_hash: secret ? await sha256Hex(secret) : null,
  });
  assertResult(result);
  if (operation === "list") return success(c, result);
  return success(c, {
    token: result.token,
    ...(operation === "create"
      ? { secret: result.issued ? secret : null }
      : {}),
  }, result.issued ? 201 : 200);
}

function ownedSource(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw appError("INVALID_EVIDENCE", errors.INVALID_EVIDENCE[1], 422);
  }
  const provider =
    /(^|\.)(?:google\.|goo\.gl$|g\.page$|googleusercontent\.com$|googleapis\.com$|googleweblight\.com$|bing\.com$|yelp\.com$|tripadvisor\.|facebook\.com$|instagram\.com$|tiktok\.com$|apple\.com$)/i;
  if (
    url.protocol !== "https:" || url.username || url.password || url.search ||
    url.hash || !/^(?:[a-z\d-]+\.)+[a-z]{2,}$/i.test(url.hostname) ||
    provider.test(url.hostname)
  ) {
    throw appError("INVALID_EVIDENCE", errors.INVALID_EVIDENCE[1], 422);
  }
  return url;
}

function humanStore(c: Context<AppEnv>) {
  const location = uuid.safeParse(c.req.param("locationId"));
  if (!location.success) {
    throw appError("INVALID_INPUT", "Invalid location ID.", 422);
  }
  return { locationId: location.data, ...humanSession(c) };
}

async function operatorEvidence(
  c: Context<AppEnv>,
  operation: "list" | "create" | "retire",
  input: JsonObject = {},
) {
  const { locationId, memberId, sessionId, repository } = humanStore(c);
  const hashes = operation === "list" ? null : await requestHashes(
    requireMutationKey(c),
    c.req.method,
    operation,
    input,
  );
  const result = await repository.rpc<{ error?: ErrorCode; data?: unknown }>(
    "internal_developer_api_operator_evidence_v1",
    {
      p_member_id: memberId,
      p_session_id: sessionId,
      p_location: locationId,
      p_operation: operation,
      p_input: input,
      p_key_hash: hashes?.keyHash ?? null,
      p_request_hash: hashes?.requestHash ?? null,
    },
  );
  assertResult(result);
  return success(c, result.data, operation === "create" ? 201 : 200);
}

const proposalDecision = z.object({
  decision: z.enum(["approved", "rejected"]),
}).strict();

const proposalApprovalRequest = z.strictObject({
  destinationId: uuid,
  confirmed: z.literal(true),
});

async function requestProposalApproval(
  c: Context<AppEnv>,
  input?: z.infer<typeof proposalApprovalRequest>,
) {
  const { locationId, memberId, sessionId, repository } = humanStore(c);
  const proposalId = uuid.safeParse(c.req.param("proposalId"));
  if (!proposalId.success) {
    throw appError("INVALID_INPUT", "Check the proposal ID.", 422);
  }
  const result = await repository.rpc<{ error?: ErrorCode; data?: unknown }>(
    "internal_developer_api_approval_request_v1",
    {
      p_member_id: memberId,
      p_session_id: sessionId,
      p_location: locationId,
      p_proposal_id: proposalId.data,
      p_destination_id: input?.destinationId ?? null,
      p_confirmed: input?.confirmed ?? false,
    },
  );
  assertResult(result);
  return success(c, result.data);
}

async function reviewProposals(
  c: Context<AppEnv>,
  target: { proposalId: string; decision: "approved" | "rejected" } | null,
) {
  const { locationId, memberId, sessionId, repository } = humanStore(c);
  const query = new URL(c.req.url).searchParams;
  const after = query.get("after");
  const cursor = uuid.safeParse(after);
  if (
    query.size &&
    (target || query.size !== 1 || !cursor.success)
  ) {
    throw appError("INVALID_INPUT", "Invalid proposal cursor.", 422);
  }
  const result = await repository.rpc<{ error?: ErrorCode; data?: unknown }>(
    "internal_developer_api_proposal_review_v1",
    {
      p_member_id: memberId,
      p_session_id: sessionId,
      p_location: locationId,
      p_after: cursor.data ?? null,
      p_proposal_id: target?.proposalId ?? null,
      p_decision: target?.decision ?? null,
    },
  );
  assertResult(result);
  return success(c, result.data);
}

export function registerDeveloperTokenAdmin(
  app: Hono<AppEnv>,
  transport?: DeveloperApiTransport,
) {
  const base = "/owner-api/v2/developer-tokens";
  const requireSecureTransport: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!trustedTransport(c.req.raw, transport)) {
      throw appError(
        "HTTPS_REQUIRED",
        "HTTPS is required outside loopback.",
        403,
      );
    }
    await next();
  };
  app.use(base, requireSecureTransport);
  app.use(`${base}/:tokenId`, requireSecureTransport);
  app.get(base, (c) => administer(c, "list"));
  app.post(base, async (c) => {
    const input = tokenInput.safeParse(await readJsonObject(c, 4096));
    if (!input.success) {
      throw appError(
        "INVALID_INPUT",
        "Check the token label, locations and scopes.",
        422,
      );
    }
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const encoded = btoa(String.fromCharCode(...bytes))
      .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    return await administer(c, "create", input.data, `kz_dev_${encoded}`);
  });
  app.delete(`${base}/:tokenId`, (c) => {
    const id = uuid.safeParse(c.req.param("tokenId"));
    if (!id.success) throw appError("INVALID_INPUT", "Invalid token ID.", 422);
    return administer(c, "revoke", { tokenId: id.data });
  });
  const evidence = "/owner-api/v2/stores/:locationId/developer-evidence";
  app.use(evidence, requireSecureTransport);
  app.use(`${evidence}/:id`, requireSecureTransport);
  app.get(evidence, (c) => operatorEvidence(c, "list"));
  app.get(`${evidence}/diagnosis`, async (c) => {
    const { locationId, memberId, sessionId, repository } = humanStore(c);
    const result = await repository.rpc<{ error?: ErrorCode; data?: unknown }>(
      "internal_developer_api_diagnosis_v1",
      {
        p_member_id: memberId,
        p_session_id: sessionId,
        p_location: locationId,
      },
    );
    assertResult(result);
    return success(c, result.data);
  });
  app.post(evidence, async (c) => {
    const parsed = operatorEvidenceInput.safeParse(
      await readJsonObject(c, 4096),
    );
    if (!parsed.success) {
      throw appError("INVALID_INPUT", "Check the evidence fields.", 422);
    }
    const input = parsed.data;
    if (input.kind === "owned_profile") {
      return await operatorEvidence(c, "create", input);
    }
    const url = ownedSource(input.sourceUrl);
    return await operatorEvidence(c, "create", {
      ...input,
      sourceOrigin: url.origin,
      sourceUrl: url.href,
    });
  });
  app.delete(`${evidence}/:id`, (c) => {
    const id = uuid.safeParse(c.req.param("id"));
    if (!id.success) {
      throw appError("INVALID_INPUT", "Invalid evidence ID.", 422);
    }
    return operatorEvidence(c, "retire", { id: id.data });
  });
  const proposals = "/owner-api/v2/stores/:locationId/developer-proposals";
  const decision = `${proposals}/:proposalId/decision`;
  const approvalRequest = `${proposals}/:proposalId/approval-request`;
  app.use(proposals, requireSecureTransport);
  app.use(decision, requireSecureTransport);
  app.use(approvalRequest, requireSecureTransport);
  app.get(proposals, (c) => reviewProposals(c, null));
  app.get(approvalRequest, (c) => requestProposalApproval(c));
  app.post(approvalRequest, async (c) => {
    const input = proposalApprovalRequest.safeParse(
      await readJsonObject(c, 1024),
    );
    if (!input.success) {
      throw appError(
        "INVALID_INPUT",
        "Confirm the notification destination.",
        422,
      );
    }
    return await requestProposalApproval(c, input.data);
  });
  app.post(decision, async (c) => {
    const id = uuid.safeParse(c.req.param("proposalId"));
    const input = proposalDecision.safeParse(await readJsonObject(c, 1024));
    if (!id.success || !input.success) {
      throw appError("INVALID_INPUT", "Check the proposal and decision.", 422);
    }
    return await reviewProposals(c, {
      proposalId: id.data,
      decision: input.data.decision,
    });
  });
}
