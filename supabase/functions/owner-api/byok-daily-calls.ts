import type { Context, Hono } from "hono";
import { z } from "zod";
import { requireByokLogin } from "../_shared/byok-daily-calls.ts";
import {
  appError,
  readJsonObject,
  requireMutationKey,
  success,
} from "../_shared/http.ts";
import { SupabaseRepository } from "../_shared/supabase.ts";
import type { AppEnv } from "../_shared/types.ts";

const limit = z.number().int().min(0).max(100000).nullable();
const update = z.strictObject({ limit, expectedLimit: limit });

async function respond(
  c: Context<AppEnv>,
  input?: z.infer<typeof update>,
) {
  const context = c.var.supabaseContext;
  const { ownerId, loginId } = requireByokLogin(context);
  const store = z.uuid().safeParse(c.req.param("storeId"));
  if (!store.success) {
    throw appError("INVALID_INPUT", "店舗を確認してください。", 422);
  }

  const repository = new SupabaseRepository(context.supabaseAdmin);
  const result = await repository.rpc<{ error?: unknown; data?: unknown }>(
    "internal_owner_byok_daily_calls_v1",
    {
      p_store_id: store.data,
      p_owner_id: ownerId,
      p_login_id: loginId,
      p_update: input !== undefined,
      p_limit: input?.limit ?? null,
      p_expected_limit: input?.expectedLimit ?? null,
    },
  );
  switch (result.error) {
    case "UNAUTHORIZED":
      throw appError("UNAUTHORIZED", "ログインしてください。", 401);
    case "FORBIDDEN":
      throw appError("FORBIDDEN", "この店舗のオーナーのみ利用できます。", 403);
    case "CONFLICT":
      throw appError(
        "CONFLICT",
        "上限が変更されました。最新の設定を確認してください。",
        409,
      );
    case "INVALID_INPUT":
      throw appError("INVALID_INPUT", "上限を確認してください。", 422);
  }
  if (result.error || !result.data) throw new Error("INVALID_BYOK_DAILY_CALLS");
  return success(c, result.data);
}

export function registerByokDailyCalls(app: Hono<AppEnv>) {
  const path = "/owner-api/v2/stores/:storeId/ai-daily-calls";
  app.get(path, (c) => respond(c));
  app.put(path, async (c) => {
    requireMutationKey(c);
    const input = update.safeParse(await readJsonObject(c, 1024));
    if (!input.success) {
      throw appError("INVALID_INPUT", "上限を確認してください。", 422);
    }
    return respond(c, input.data);
  });
}
