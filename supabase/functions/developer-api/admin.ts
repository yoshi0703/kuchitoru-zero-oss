import type { Context, Hono, MiddlewareHandler } from "hono";
import {
  appError,
  readJsonObject,
  requireMutationKey,
  sha256Hex,
  success,
} from "../_shared/http.ts";
import { SupabaseRepository } from "../_shared/supabase.ts";
import type { AppEnv, JsonObject } from "../_shared/types.ts";
import {
  type ErrorCode,
  errors,
  tokenInput,
  trustedTransport,
  uuid,
} from "./contract.ts";

async function administer(
  c: Context<AppEnv>,
  operation: "list" | "create" | "revoke",
  input: JsonObject = {},
  secret?: string,
) {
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
  const result = await new SupabaseRepository(supabaseAdmin).rpc<{
    error?: ErrorCode;
    issued?: boolean;
    token?: JsonObject;
  }>("internal_developer_api_admin_v1", {
    p_member_id: member.data,
    p_session_id: session.data,
    p_operation: operation,
    p_input: input,
    p_key_hash: operation === "list"
      ? null
      : await sha256Hex(requireMutationKey(c)),
    p_token_hash: secret ? await sha256Hex(secret) : null,
  });
  if (result.error) {
    const [status, message] = errors[result.error];
    throw appError(result.error, message, status);
  }
  if (operation === "list") return success(c, result);
  return success(c, {
    token: result.token,
    ...(operation === "create"
      ? { secret: result.issued ? secret : null }
      : {}),
  }, result.issued ? 201 : 200);
}

export function registerDeveloperTokenAdmin(
  app: Hono<AppEnv>,
  proxyOrigin?: string,
) {
  const base = "/owner-api/v2/developer-tokens";
  const requireSecureTransport: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!trustedTransport(c.req.raw, proxyOrigin)) {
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
}
