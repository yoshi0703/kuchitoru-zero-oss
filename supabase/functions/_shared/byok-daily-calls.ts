import { z } from "zod";
import type { StoredCredential } from "./credential-store.ts";
import { AppError, appError, sha256Hex } from "./http.ts";
import { SupabaseRepository } from "./supabase.ts";
import type { AiProviderResult, SupabaseRequestContext } from "./types.ts";

const explicitProviderRejections = new Set([
  "AI_CREDENTIAL_INVALID",
  "AI_PROVIDER_BILLING_REQUIRED",
  "AI_PROVIDER_RATE_LIMITED",
  "AI_PROVIDER_REQUEST_INVALID",
]);

type Actor =
  | {
    scope: "review" | "rewrite";
    sessionId: string;
    tokenHash: string;
    credential: StoredCredential;
  }
  | { scope: "owner_connection_revalidate"; credential: StoredCredential }
  | { scope: "owner_connection_save" };

export function requireByokLogin(context: SupabaseRequestContext) {
  const owner = z.uuid().safeParse(context.userClaims?.id);
  const login = z.uuid().safeParse(context.jwtClaims?.session_id);
  if (
    !owner.success || !login.success ||
    context.jwtClaims?.role !== "authenticated" ||
    context.jwtClaims.is_anonymous === true
  ) {
    throw appError("UNAUTHORIZED", "ログインしてください。", 401);
  }
  return { ownerId: owner.data, loginId: login.data };
}

function observedTokens(value: number | null): number | null {
  return value !== null && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export async function runByokProviderCall<T extends AiProviderResult>(
  context: SupabaseRequestContext,
  storeId: string,
  operationId: string,
  actor: Actor,
  dispatch: () => Promise<T>,
): Promise<T> {
  const login = "sessionId" in actor ? null : requireByokLogin(context);
  const repository = new SupabaseRepository(context.supabaseAdmin);
  const credential = "credential" in actor ? actor.credential : null;
  const credentialDigest = credential === null ? null : await sha256Hex(
    [
      credential.ciphertext,
      credential.iv,
      credential.keyVersion,
      credential.model,
    ].join(":"),
  );
  const reservation = await repository.rpc("internal_reserve_byok_call_v1", {
    p_store_id: storeId,
    p_operation_id: operationId,
    p_scope: actor.scope,
    p_session_id: "sessionId" in actor ? actor.sessionId : null,
    p_token_hash: "tokenHash" in actor ? actor.tokenHash : null,
    p_owner_id: login?.ownerId ?? null,
    p_login_id: login?.loginId ?? null,
    p_provider: credential?.provider ?? null,
    p_credential_digest: credentialDigest,
  });

  switch (reservation) {
    case "reserved":
      break;
    case "limit":
      throw appError(
        "AI_BYOK_DAILY_LIMIT_REACHED",
        "この店舗のAI利用は1日の呼び出し上限に達しました。",
        429,
      );
    case "unauthorized":
      throw appError("UNAUTHORIZED", "ログインしてください。", 401);
    case "forbidden":
      throw appError("FORBIDDEN", "この操作は許可されていません。", 403);
    case "credential_changed":
      throw appError(
        "AI_BYOK_CREDENTIAL_CHANGED",
        "AI接続が変更されました。",
        409,
        true,
      );
    case "duplicate":
    case "invalid_operation":
      throw appError(
        "AI_BYOK_CALL_ALREADY_RESERVED",
        "この操作は再送できません。",
        409,
      );
    default:
      throw new Error("INVALID_BYOK_CALL_RESERVATION");
  }

  function settle(outcome: string, result?: AiProviderResult) {
    return repository.rpc("internal_settle_byok_call_v1", {
      p_store_id: storeId,
      p_operation_id: operationId,
      p_outcome: outcome,
      p_input_tokens: observedTokens(result?.inputTokens ?? null),
      p_output_tokens: observedTokens(result?.outputTokens ?? null),
      // A failed settlement leaves the original reservation counted and unresolved.
    }).catch(() => undefined);
  }

  let result: T;
  try {
    result = await dispatch();
  } catch (error) {
    await settle(
      error instanceof AppError && explicitProviderRejections.has(error.code)
        ? "failed"
        : "attention_required",
    );
    throw error;
  }
  await settle("succeeded", result);
  return result;
}
