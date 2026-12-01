import { createSupabaseContext } from "@supabase/server";
import { SupabaseRepository } from "../_shared/supabase.ts";
import { createDeveloperHandler, type DeveloperResult } from "./app.ts";
import { developerApiTransport } from "./contract.ts";

export function buildDeveloperHandler(env: Record<string, string | undefined>) {
  return createDeveloperHandler(async (params, request) => {
    // Authenticate the opaque bearer in the RPC. The Supabase client uses a
    // server credential independently of any caller-provided Authorization.
    const { data } = await createSupabaseContext(request, {
      auth: "none",
      env: {
        url: env.SUPABASE_URL,
        secretKeys: legacyKey(
          env.SUPABASE_SECRET_KEYS,
          env.SUPABASE_SECRET_KEY,
          env.SUPABASE_SERVICE_ROLE_KEY,
        ),
        publishableKeys: legacyKey(
          env.SUPABASE_PUBLISHABLE_KEYS,
          env.SUPABASE_PUBLISHABLE_KEY,
          env.SUPABASE_ANON_KEY,
        ),
      },
    });
    if (!data) throw new Error("DEVELOPER_API_CONFIGURATION");
    return await new SupabaseRepository(data.supabaseAdmin)
      .rpc<DeveloperResult>("internal_developer_api_request_v1", params);
  }, developerApiTransport(env));
}

function legacyKey(
  keys: string | undefined,
  current: string | undefined,
  legacy: string | undefined,
) {
  if (keys) return undefined;
  const key = current || legacy;
  return key ? { default: key } : undefined;
}

if (import.meta.main) {
  Deno.serve(buildDeveloperHandler(Deno.env.toObject()));
}
