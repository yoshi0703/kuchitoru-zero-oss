import { Hono } from "hono";
import { configureHttp } from "../_shared/http.ts";
import type {
  AppEnv,
  JsonObject,
  SupabaseRequestContext,
} from "../_shared/types.ts";
import { registerLocalEvidenceRoutes } from "../meo-api/local-evidence-routes.ts";
import { assert, assertEquals } from "./assert.ts";

const store = "11111111-1111-4111-8111-111111111111";
const owner = "22222222-2222-4222-8222-222222222222";
const session = "33333333-3333-4333-8333-333333333333";
const revision = "44444444-4444-4444-8444-444444444444";
const date = "2026-11-30T04:05:06.987654+00:00";
const path = `/meo-api/v1/stores/${store}/local-audit/runs`;
const body = {
  revision,
  settingsVersion: date,
  destinationId: null,
  confirmed: false,
};
const source = {
  revision,
  nap: { name: "Synthetic first-party fixture" },
  jsonLd: { name: "Synthetic first-party fixture" },
  provenance: {
    basis: "owner_attestation",
    source: "owner_attested_audit",
    unknown: false,
    timestamp: date,
  },
};

function fixture(
  { canEdit = true, loggedIn = true, record = source, settingsVersion = date } =
    {},
) {
  const calls: Array<{ name: string; params: JsonObject }> = [];
  const app = new Hono<AppEnv>();
  configureHttp(app, new Set());
  app.use("*", async (c, next) => {
    c.set(
      "supabaseContext",
      {
        userClaims: { id: owner },
        jwtClaims: loggedIn
          ? {
            role: "authenticated",
            session_id: session,
          }
          : null,
      } as SupabaseRequestContext,
    );
    await next();
  });
  registerLocalEvidenceRoutes(app, {
    tariff: null,
    jobsEnabled: false,
    repository: () => ({
      rpc<T>(name: string, params: JsonObject): Promise<T> {
        calls.push({ name, params });
        return Promise.resolve(
          ((name === "internal_meo_local_audit_faq_inputs" ||
              name === "internal_meo_local_audit_run_inputs")
            ? {
              canEdit,
              record,
              settingsVersion,
            }
            : { id: revision }) as T,
        );
      },
    }),
  });
  const post = (data: unknown, key: string | null = session) =>
    app.request(path, {
      method: "POST",
      body: JSON.stringify(data),
      headers: {
        "Content-Type": "application/json",
        ...(key ? { "Idempotency-Key": key } : {}),
      },
    });
  return { app, calls, post };
}

Deno.test("local audit reads and saves do not record completion; explicit execution records only server-calculated statuses", async () => {
  const { app, calls, post } = fixture();
  assertEquals((await app.request(path)).status, 200);
  assertEquals(calls.map((call) => call.name), [
    "internal_meo_local_audit_run_state",
  ]);
  assertEquals((await app.request(path.replace("/runs", ""))).status, 200);
  assertEquals(calls.at(-1)?.name, "internal_meo_local_audit_faq_inputs");
  const saved = await app.request(path.replace("/runs", ""), {
    method: "PUT",
    headers: { "Content-Type": "application/json", "Idempotency-Key": session },
    body: JSON.stringify({
      expectedRevision: null,
      nap: {},
      jsonLd: null,
      verifySettings: false,
      attested: true,
    }),
  });
  assertEquals(saved.status, 200);
  assertEquals(calls.at(-1)?.name, "internal_meo_local_audit_save");
  assert(
    !calls.some((call) => call.name === "internal_meo_local_audit_complete"),
  );
  const response = await post(body);
  assertEquals(response.status, 200);
  const result = calls.at(-1)!;
  assertEquals(result.name, "internal_meo_local_audit_complete");
  assertEquals(result.params.p_actor_id, owner);
  assertEquals(result.params.p_store_id, store);
  assertEquals(result.params.p_session_id, session);
  assertEquals(result.params.p_revision, revision);
  assertEquals(result.params.p_settings_version, date);
  assertEquals(result.params.p_destination_id, null);
  assertEquals(result.params.p_confirmed, false);
  assertEquals(result.params.p_statuses, {
    name: "match",
    address: "unknown",
    phone: "unknown",
    website: "unknown",
    faq: "unknown",
    live_website_jsonld: "unknown",
    search_indexing: "unknown",
    external_citations: "unknown",
    ai_visibility: "unknown",
  });
  assert(!JSON.stringify(result.params).includes("Synthetic first-party"));
  assertEquals(
    (await post({ ...body, destinationId: session, confirmed: true })).status,
    200,
  );
  assertEquals(calls.at(-1)?.params.p_destination_id, session);
  assertEquals(calls.at(-1)?.params.p_confirmed, true);
});

Deno.test("completion rejects client findings, stale evidence, unconfirmed recipients and missing sessions before persisting", async () => {
  const { post, calls } = fixture();
  for (
    const invalid of [
      { ...body, statuses: { ai_visibility: "match" } },
      { ...body, confirmed: true },
      { ...body, destinationId: owner },
      { ...body, source: "external_profile" },
    ]
  ) assertEquals((await post(invalid)).status, 400);
  assertEquals((await post(body, null)).status, 400);
  assertEquals(calls.length, 0);
  for (
    const [options, expected] of [
      [{ loggedIn: false }, 401],
      [{ canEdit: false }, 403],
      [{ record: { ...source, revision: session } }, 409],
      [{ settingsVersion: "2026-11-30T04:05:06.987655+00:00" }, 409],
      [{
        record: {
          ...source,
          provenance: {
            ...source.provenance,
            source: "imported_provider_profile",
          },
        },
      }, 409],
    ] as const
  ) {
    const context = fixture(options);
    assertEquals((await context.post(body)).status, expected);
    assert(
      !context.calls.some((call) =>
        call.name === "internal_meo_local_audit_complete"
      ),
    );
  }
});
