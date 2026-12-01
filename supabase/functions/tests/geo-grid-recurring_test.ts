// deno-lint-ignore-file require-await -- synthetic ports return promises.
import { Hono } from "hono";
import { VersionedCredentialCipher } from "../_shared/ai-credentials.ts";
import { configureHttp } from "../_shared/http.ts";
import { gridQuote, planGrid } from "../_shared/local-evidence/geo-grid.ts";
import { encryptExternalCredential } from "../_shared/meo-provider.ts";
import type {
  AppEnv,
  JsonObject,
  SupabaseRequestContext,
} from "../_shared/types.ts";
import { registerLocalEvidenceRoutes } from "../meo-api/local-evidence-routes.ts";
import { createGeoGridWorker } from "../meo-jobs/geo-grid-worker.ts";
import { assert, assertEquals, assertRejects } from "./assert.ts";

const actorId = "10000000-0000-4000-8000-000000000001";
const storeId = "10000000-0000-4000-8000-000000000002";
const scheduleId = "10000000-0000-4000-8000-000000000003";
const targetPlaceId = "SyntheticGridPlace01";
const tariff = { usdMicros: 1_000, reference: "Synthetic tariff" };
const plan = {
  keyword: "synthetic query",
  size: 3,
  spacingM: 500,
  latitude: 10,
  longitude: -20,
};

Deno.test("recurring routes require explicit consent and pass only server-side scope and quotes", async () => {
  const app = new Hono<AppEnv>();
  configureHttp(app, new Set());
  app.use("*", async (c, next) => {
    c.set("supabaseContext", {
      userClaims: { id: actorId },
    } as SupabaseRequestContext);
    await next();
  });
  const calls: Array<{ name: string; params: JsonObject }> = [];
  let featureAvailable = true;
  const dependencies = {
    tariff: tariff as typeof tariff | null,
    jobsEnabled: true,
    repository: () => ({
      rpc: async <T>(name: string, params: JsonObject) => {
        calls.push({ name, params });
        if (name.endsWith("_access")) {
          if (!featureAvailable) throw new Error("FEATURE_PAUSED");
          return {
            canSubmit: true,
            ownerProvider: true,
            connected: true,
            targetPlaceId,
          } as T;
        }
        if (name.endsWith("_get")) return null as T;
        if (name.endsWith("_enable")) {
          if (params.p_quote !== params.p_current_quote) {
            throw new Error("GRID_QUOTE_CHANGED");
          }
          return { id: scheduleId, status: "enabled" } as T;
        }
        return { id: scheduleId, status: "stopped" } as T;
      },
    }),
  };
  registerLocalEvidenceRoutes(app, dependencies);
  const path = `/meo-api/v1/stores/${storeId}/rank/grids/schedule`;
  const headers = {
    "content-type": "application/json",
    "Idempotency-Key": actorId,
  };
  const post = (body: JsonObject) =>
    app.request(path, { method: "POST", headers, body: JSON.stringify(body) });

  const state = await app.request(path);
  assertEquals(state.status, 200);
  assertEquals((await state.json()).data, null);
  assertEquals(calls[0]?.name, "internal_meo_geo_grid_schedule_get");

  const quote = await gridQuote(planGrid(plan), targetPlaceId, tariff);
  const terms = {
    ...plan,
    quoteId: quote.quoteId,
    frequency: "weekly",
    expiresAt: "2027-01-10T00:00:00.000Z",
    maxRuns: 4,
  };
  assertEquals((await post(terms)).status, 400);
  assertEquals(
    (await post({ ...terms, authorized: true, maxRuns: 31 })).status,
    400,
  );
  assertEquals(
    (await post({
      ...terms,
      authorized: true,
      expiresAt: "2026-02-30T00:00:00.000Z",
    })).status,
    400,
  );
  assertEquals(calls.length, 1);

  assertEquals(
    (await post({ ...terms, authorized: true, quoteId: "f".repeat(64) }))
      .status,
    409,
  );
  const response = await post({ ...terms, authorized: true, actorId: storeId });
  assertEquals(response.status, 201);
  const created = calls.at(-1)!;
  assertEquals(created.name, "internal_meo_geo_grid_schedule_enable");
  assertEquals(created.params.p_actor_id, actorId);
  assertEquals(created.params.p_store_id, storeId);
  assertEquals(created.params.p_quote, created.params.p_current_quote);
  assertEquals(created.params.p_max_runs, 4);
  assertEquals(created.params.p_authorized, true);
  assertEquals(created.params.p_frequency, "weekly");
  assertEquals((created.params.p_points as unknown[]).length, 9);
  assert(/^[a-f0-9]{64}$/.test(String(created.params.p_request_hash)));

  dependencies.jobsEnabled = false;
  dependencies.tariff = null;
  featureAvailable = false;
  assertEquals((await post({ ...terms, authorized: true })).status, 503);
  const pausedStatus = await app.request(path);
  assertEquals(pausedStatus.status, 200);
  assertEquals(calls.at(-1)?.name, "internal_meo_geo_grid_schedule_get");
  assertEquals(
    (await app.request(`${path}/${scheduleId}`, { method: "DELETE" })).status,
    400,
  );
  const disabled = await app.request(`${path}/${scheduleId}`, {
    method: "DELETE",
    headers,
  });
  assertEquals(disabled.status, 200);
  assertEquals(calls.at(-1), {
    name: "internal_meo_geo_grid_schedule_disable",
    params: {
      p_actor_id: actorId,
      p_store_id: storeId,
      p_schedule_id: scheduleId,
    },
  });
});

Deno.test("before every recurring POST the worker obtains a live one-shot dispatch permit", async () => {
  const now = Date.parse("2026-12-01T01:00:00.000Z");
  const cipher = await VersionedCredentialCipher.fromEnvironment({
    AI_CREDENTIALS_MASTER_KEY_V1: btoa(
      String.fromCharCode(...new Uint8Array(32).fill(6)),
    ),
    AI_CREDENTIALS_ACTIVE_KEY_VERSION: "1",
  });
  const connection = {
    provider: "dataforseo",
    ...await encryptExternalCredential(cipher, storeId, "dataforseo", {
      login: "synthetic",
      password: "synthetic",
    }),
  };
  const sequence: string[] = [];
  let submitCalls = 0;
  let permit: JsonObject | null = {
    allowed: false,
    reason: "GRID_SCHEDULE_REVOKED",
  };
  let failPermit = false;
  let checkedTariff: unknown;
  let currentTariff = tariff;
  const worker = createGeoGridWorker({
    credentialCipher: cipher,
    tariff: () => currentTariff,
    now: () => now,
    repository: {
      rpc: async <T>(name: string, params: JsonObject) => {
        if (name.endsWith("_schedule_due")) {
          sequence.push("schedule");
          assertEquals(params.p_limit, 3);
          return 1 as T;
        }
        if (name.endsWith("_prepare")) {
          sequence.push("prepare");
          return { connection, recurring: true } as T;
        }
        if (name.endsWith("_authorize_dispatch")) {
          sequence.push("authorize");
          checkedTariff = params.p_tariff_reference;
          if (failPermit) throw new Error("synthetic RPC disconnect");
          return permit as T;
        }
        sequence.push(String(params.p_state ?? "observed"));
        return params.p_state as T;
      },
    },
    client: () => {
      sequence.push("decrypted");
      currentTariff = { ...tariff, reference: "Fresh synthetic tariff" };
      return {
        submitMapsTask: async () => {
          sequence.push("paid-post");
          submitCalls++;
          return { taskId: "synthetic-task", cost: null };
        },
        mapsTask: async () => {
          sequence.push("poll");
          return { ready: true, results: [] };
        },
      };
    },
  });
  const job = {
    job_id: actorId,
    store_id: storeId,
    claim_token: scheduleId,
    stage: "submit" as const,
    recurring: true,
    attempt_count: 1,
    max_attempts: 12,
    provider_task_id: null,
    payload: {
      keyword: plan.keyword,
      latitude: 10,
      longitude: -20,
      target_place_id: targetPlaceId,
    },
  };
  assertEquals(await worker.scheduleDue(3), 1);
  assertEquals(await worker.process(job), "failed");
  assertEquals(checkedTariff, "Fresh synthetic tariff");
  assertEquals(sequence, [
    "schedule",
    "prepare",
    "decrypted",
    "authorize",
    "failed",
  ]);
  for (
    const invalid of [
      { allowed: false, reason: "GRID_TARIFF_CHANGED" },
      { allowed: true, validUntil: new Date(now).toISOString() },
      null,
    ]
  ) {
    permit = invalid;
    assertEquals(await worker.process(job), "failed");
  }
  failPermit = true;
  await assertRejects(() => worker.process(job));
  assertEquals(submitCalls, 0);

  failPermit = false;
  permit = { allowed: true, validUntil: new Date(now + 5_000).toISOString() };
  assertEquals(await worker.process(job), "submitted");
  assertEquals(sequence.slice(-5), [
    "prepare",
    "decrypted",
    "authorize",
    "paid-post",
    "provider_submitted",
  ]);
  assertEquals(submitCalls, 1);

  permit = { allowed: false, reason: "GRID_SCHEDULE_REVOKED" };
  assertEquals(
    await worker.process({
      ...job,
      stage: "poll",
      provider_task_id: "synthetic-task",
    }),
    "completed",
  );
  assertEquals(sequence.slice(-4), [
    "prepare",
    "decrypted",
    "poll",
    "observed",
  ]);
  assertEquals(submitCalls, 1);
});
