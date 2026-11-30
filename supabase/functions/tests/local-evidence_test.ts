// deno-lint-ignore-file require-await -- synthetic ports return promises.
import { Hono } from "hono";
import { VersionedCredentialCipher } from "../_shared/ai-credentials.ts";
import { configureHttp } from "../_shared/http.ts";
import { auditLocalEvidence } from "../_shared/local-evidence/audit.ts";
import {
  gridQuote,
  gridTariff,
  planGrid,
} from "../_shared/local-evidence/geo-grid.ts";
import {
  DataForSeoClient,
  encryptExternalCredential,
} from "../_shared/meo-provider.ts";
import type {
  AppEnv,
  JsonObject,
  SupabaseRequestContext,
} from "../_shared/types.ts";
import { registerLocalEvidenceRoutes } from "../meo-api/local-evidence-routes.ts";
import { createMeoJobsApp } from "../meo-jobs/app.ts";
import { MeoJobsSupabaseRepository } from "../meo-jobs/repository.ts";
import { createGeoGridWorker } from "../meo-jobs/geo-grid-worker.ts";
import { assert, assertEquals, assertRejects } from "./assert.ts";

const storeId = "11111111-1111-4111-8111-111111111111";
const actorId = "22222222-2222-4222-8222-222222222222";
const taskId = "synthetic-task";
const placeId = "SyntheticPlace001";
const base = {
  latitude: 10,
  longitude: -20,
  keyword: "synthetic search",
  spacingM: 500,
  size: 3,
};
const env = {
  MEO_GEO_GRID_TASK_USD: "0.001234",
  MEO_GEO_GRID_TARIFF_REFERENCE: "Synthetic test tariff",
};
const now = Date.parse("2026-08-11T03:00:00.000Z");

Deno.test("grid dimensions, geometry and explicit operator quote", async () => {
  const tariff = gridTariff(env);
  assert(tariff !== null);
  for (const size of [3, 5, 7]) {
    const plan = planGrid({ ...base, size });
    assertEquals(plan.points.length, size * size);
    assertEquals(
      new Set(plan.points.map((p) => [p.latitude, p.longitude].join(","))).size,
      size * size,
    );
    assertEquals(
      plan.points[Math.floor(plan.points.length / 2)]?.longitude,
      base.longitude,
    );
    assert(plan.points[0]!.latitude > base.latitude);
    assert(plan.points[0]!.longitude < base.longitude);
    const quote = await gridQuote(plan, placeId, tariff);
    assertEquals(quote.totalUsdMicros, size * size * 1234);
    assert(
      quote.quoteId !==
        (await gridQuote(plan, "OtherSyntheticPlace", tariff)).quoteId,
    );
  }
  for (const rate of ["", "0", "0.0000009", "-1", "NaN", "1e-3", "11"]) {
    assertEquals(gridTariff({ ...env, MEO_GEO_GRID_TASK_USD: rate }), null);
  }
  assertEquals(
    gridTariff({ ...env, MEO_GEO_GRID_TARIFF_REFERENCE: " " }),
    null,
  );
  for (
    const invalid of [
      { latitude: "0" },
      { latitude: NaN },
      { latitude: 85 },
      { longitude: 180 },
      { size: 4 },
      { spacingM: 99 },
    ]
  ) {
    await assertRejects(() =>
      Promise.resolve(planGrid({ ...base, ...invalid }))
    );
  }
});

Deno.test("preview is free and exposes the missing tariff; submit uses the server quote and idempotency hashes", async () => {
  const app = new Hono<AppEnv>();
  const calls: Array<{ name: string; params: JsonObject }> = [];
  configureHttp(app, new Set());
  app.use("*", async (c, next) => {
    c.set(
      "supabaseContext",
      { userClaims: { id: actorId } } as SupabaseRequestContext,
    );
    await next();
  });
  let targetPlaceId: string | null = placeId;
  let dailyUsdMicros: number | null = 20_000;
  const deps = {
    tariff: null as ReturnType<typeof gridTariff>,
    jobsEnabled: true,
    repository: () => ({
      rpc: async <T>(name: string, params: JsonObject) => {
        calls.push({ name, params });
        const response = name === "internal_meo_geo_grid_access"
          ? {
            targetPlaceId,
            canSubmit: true,
            ownerProvider: true,
            connected: true,
          }
          : name === "internal_meo_geo_grid_get_budget"
          ? {
            dailyUsdMicros,
            reservedUsdMicros: 0,
            reservedPoints: 0,
            dailyPointLimit: 49,
            canSet: true,
          }
          : { runId: storeId, replayed: false };
        return response as T;
      },
    }),
  };
  registerLocalEvidenceRoutes(app, deps);
  const prefix = `/meo-api/v1/stores/${storeId}/rank/grids`;
  const headers = {
    "content-type": "application/json",
    "Idempotency-Key": actorId,
  };
  const post = (path: string, input: JsonObject) =>
    app.request(path, { method: "POST", headers, body: JSON.stringify(input) });
  const free = await post(`${prefix}/preview`, base);
  assertEquals(free.status, 200);
  assertEquals(
    (await free.json()).data.blockedReason,
    "GRID_TARIFF_UNAVAILABLE",
  );
  assertEquals(calls.map((call) => call.name), [
    "internal_meo_geo_grid_access",
    "internal_meo_geo_grid_get_budget",
  ]);
  assertEquals((await post(prefix, base)).status, 400);

  deps.tariff = gridTariff(env);
  targetPlaceId = null;
  const noTarget = (await (await post(`${prefix}/preview`, base)).json()).data;
  assertEquals(noTarget.tariff.totalUsdMicros, 11_106);
  assertEquals(noTarget.quote, null);
  assertEquals(noTarget.blockedReason, "GRID_TARGET_REQUIRED");
  targetPlaceId = placeId;
  dailyUsdMicros = null;
  assertEquals(
    (await (await post(`${prefix}/preview`, base)).json()).data.blockedReason,
    "GRID_BUDGET_REQUIRED",
  );
  dailyUsdMicros = 11000;
  assertEquals(
    (await (await post(`${prefix}/preview`, base)).json()).data.blockedReason,
    "GRID_BUDGET_LIMIT",
  );
  dailyUsdMicros = 11106;
  const competitorPlaceId = "AnotherSyntheticPlace";
  const comparablePlan = { ...base, competitorPlaceId };
  const preview =
    (await (await post(`${prefix}/preview`, comparablePlan)).json()).data;
  assertEquals(preview.blockedReason, null);
  assertEquals(preview.taskCount, 9);
  assertEquals(preview.tariff.totalUsdMicros, 11106);
  assertEquals(
    (await post(`${prefix}/preview`, { ...base, competitorPlaceId: placeId }))
      .status,
    400,
  );
  const quote = preview.quote;
  assertEquals(
    (await post(prefix, {
      ...comparablePlan,
      quoteId: quote.quoteId,
      usdMicros: 1,
    }))
      .status,
    202,
  );
  const enqueue = calls.at(-1);
  assertEquals(enqueue?.name, "internal_meo_geo_grid_enqueue");
  assertEquals(enqueue?.params.p_task_usd_micros, 1234);
  assertEquals(enqueue?.params.p_quote, enqueue?.params.p_current_quote);
  assertEquals(enqueue?.params.p_actor_id, actorId);
  assertEquals(
    (enqueue?.params.p_spec as JsonObject).competitorPlaceId,
    competitorPlaceId,
  );
  const otherPrice = await gridQuote(planGrid(comparablePlan), placeId, {
    usdMicros: 1235,
    reference: "Synthetic test tariff",
  });
  assert(quote.quoteId !== otherPrice.quoteId);
  const noCompetitor = await gridQuote(planGrid(base), placeId, {
    usdMicros: 1234,
    reference: "Synthetic test tariff",
  });
  assert(quote.quoteId !== noCompetitor.quoteId);
});

Deno.test("audit excludes quarantined sources and reports first-party provenance", () => {
  const evaluatedAt = new Date(now).toISOString();
  const quarantined = {
    store: {
      name: "Unverified store",
      website_url: "https://site.example.test/",
    },
    profile: {
      document: { name: "QUARANTINED_GBP", phone: "03-0000-0100" },
      source: "manual",
    },
    jsonLd: { id: storeId, document: { name: "QUARANTINED_JSONLD" } },
  };
  const unknown = auditLocalEvidence(quarantined, evaluatedAt);
  assert(
    unknown.checks.every(({ status, owned, jsonLdValue }) =>
      status === "unknown" && owned === null && jsonLdValue === null
    ),
  );
  assertEquals(unknown.snapshot, null);

  const report = auditLocalEvidence({
    ...quarantined,
    canEdit: true,
    record: {
      revision: storeId,
      nap: { name: "Synthetic", phone: "03-0000-0100" },
      jsonLd: {
        "@type": "LocalBusiness",
        name: "Ｓｙｎｔｈｅｔｉｃ",
        telephone: "03-0000-0101",
      },
      settingsAttested: true,
      attestedSettings: { website: "https://verified.example.test/" },
      provenance: {
        basis: "owner_attestation",
        source: "owner_attested_audit",
        timestamp: evaluatedAt,
        unknown: false,
      },
    },
  }, evaluatedAt);
  assertEquals(report.checks.map((x) => x.status), [
    "match",
    "unknown",
    "differs",
    "missing",
  ]);
  assertEquals(report.checks[0]?.owned?.provenance, {
    basis: "owner_attestation",
    source: "owner_entered_nap",
    timestamp: evaluatedAt,
    unknown: false,
  });
  assertEquals(
    report.checks[3]?.owned?.provenance.source,
    "owner_attested_store_settings",
  );
  assertEquals(report.snapshot?.provenance.source, "owner_supplied_jsonld");
  assert(
    report.externalChecks.every(({ status, provenance }) =>
      status === "unknown" && provenance.unknown && provenance.basis === null
    ),
  );
  assert(!JSON.stringify(report).includes("QUARANTINED"));
  assert(!JSON.stringify(report).includes("firstParty"));
  const exactSettings = {
    name: "  Synthetic  ",
    address: "Unit  2\nSynthetic Street",
    website: null,
  };
  assertEquals(
    auditLocalEvidence(
      { canEdit: true, settingsToConfirm: exactSettings },
      evaluatedAt,
    ).editor?.settingsToConfirm,
    exactSettings,
  );
  const nonOwner = auditLocalEvidence({
    canEdit: false,
    settingsToConfirm: exactSettings,
  }, evaluatedAt);
  assertEquals(nonOwner.editor, null);
  assert(nonOwner.checks.every(({ owned }) => owned === null));
});

Deno.test("owner audit route requires explicit attestation and rejects caller-supplied provenance", async () => {
  const app = new Hono<AppEnv>();
  configureHttp(app, new Set());
  app.use("*", async (c, next) => {
    c.set(
      "supabaseContext",
      { userClaims: { id: actorId } } as SupabaseRequestContext,
    );
    await next();
  });
  const saved: JsonObject[] = [];
  registerLocalEvidenceRoutes(app, {
    tariff: null,
    jobsEnabled: false,
    repository: () => ({
      rpc: async <T>(name: string, params: JsonObject) => {
        assertEquals(name, "internal_meo_local_audit_save");
        saved.push(params);
        return { canEdit: true } as T;
      },
    }),
  });
  const put = (body: JsonObject) =>
    app.request(`/meo-api/v1/stores/${storeId}/local-audit`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": actorId,
      },
      body: JSON.stringify(body),
    });
  const evidence = {
    nap: { phone: "0300000100" },
    jsonLd: { name: "Synthetic" },
    verifySettings: false,
    expectedRevision: null,
  };
  assertEquals((await put({ ...evidence, attested: false })).status, 400);
  assertEquals(
    (await put({
      ...evidence,
      attested: true,
      provenance: { source: "manual" },
    })).status,
    400,
  );
  assertEquals(saved.length, 0);
  assertEquals((await put({ ...evidence, attested: true })).status, 200);
  assertEquals(saved[0]?.p_actor_id, actorId);
  assertEquals(saved[0]?.p_store_id, storeId);
  assertEquals(saved[0]?.p_attested, true);
  assertEquals(
    (await put({ ...evidence, attested: true, verifySettings: true })).status,
    409,
  );
  const expectedSettingsVersion = new Date(now).toISOString();
  assertEquals(
    (await put({
      ...evidence,
      attested: true,
      verifySettings: true,
      expectedSettingsVersion,
    })).status,
    200,
  );
  assertEquals(saved[1]?.p_expected_settings_version, expectedSettingsVersion);
});

Deno.test("strict grid provider parsing ignores ads and refuses unknown ranks or unrelated results", async () => {
  let task = {
    id: taskId,
    status_code: 20000,
    result: [{
      items: [
        {
          type: "maps_paid_item",
          rank_group: 1,
          rank_absolute: 1,
          place_id: placeId,
        },
        {
          type: "maps_search",
          rank_group: 3,
          rank_absolute: 6,
          place_id: placeId,
        },
      ],
    }],
  };
  const client = new DataForSeoClient({
    login: "synthetic",
    password: "synthetic",
    fetcher: async () => Response.json({ status_code: 20000, tasks: [task] }),
  });
  const result = await client.mapsTask(taskId, { organicOnly: true });
  assertEquals(result.results.map((row) => row.position), [3]);
  task = { ...task, id: "different-task" };
  await assertRejects(
    () => client.mapsTask(taskId, { organicOnly: true }),
    "INVALID_DATAFORSEO_RESULT",
  );

  const limited = new DataForSeoClient({
    login: "synthetic",
    password: "synthetic",
    fetcher: async () =>
      new Response("plain-text throttle", {
        status: 429,
        headers: { "Retry-After": "120" },
      }),
  });
  try {
    await limited.mapsTask(taskId, { organicOnly: true });
    throw new Error("Expected throttle");
  } catch (error) {
    assertEquals((error as { httpStatus?: number }).httpStatus, 429);
    assertEquals((error as { retryAfter?: string }).retryAfter, "120");
  }
});

Deno.test("grid worker stops after a submit 429 and retries a read-only poll 429", async () => {
  const cipher = await VersionedCredentialCipher.fromEnvironment({
    AI_CREDENTIALS_MASTER_KEY_V1: btoa(
      String.fromCharCode(...new Uint8Array(32).fill(9)),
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
  const settlements: JsonObject[] = [];
  let submitResult = "throttled";
  let pollThrottle = true;
  let submitCalls = 0;
  const worker = createGeoGridWorker({
    credentialCipher: cipher,
    tariff: gridTariff(env),
    now: () => now,
    repository: {
      rpc: async <T>(name: string, params: JsonObject) => {
        if (name.endsWith("_prepare")) {
          return {
            connection,
            competitorPlaceId: "AnotherSyntheticPlace",
          } as T;
        }
        settlements.push(params);
        return params.p_state as T;
      },
    },
    client: () => ({
      submitMapsTask: async () => {
        submitCalls++;
        if (submitResult === "throttled") {
          throw Object.assign(new Error("throttled"), {
            httpStatus: 429,
            retryAfter: "120",
          });
        }
        throw new Error("PROVIDER_TIMEOUT");
      },
      mapsTask: async () => {
        if (pollThrottle) {
          throw Object.assign(new Error("poll throttle"), {
            httpStatus: 429,
            retryAfter: "120",
          });
        }
        return {
          ready: true,
          results: [{
            position: 1,
            placeId: "AnotherSyntheticPlace",
            cid: null,
            title: null,
          }],
        };
      },
    }),
  });
  const job = {
    job_id: actorId,
    store_id: storeId,
    claim_token: actorId,
    attempt_count: 1,
    max_attempts: 12,
    stage: "submit" as const,
    provider_task_id: null,
    payload: {
      keyword: base.keyword,
      latitude: base.latitude,
      longitude: base.longitude,
      target_place_id: placeId,
    },
  };
  assertEquals(await worker.process(job), "attentionRequired");
  assertEquals(settlements.at(-1)?.p_state, "attention_required");
  assertEquals(
    settlements.at(-1)?.p_error,
    "GRID_SUBMISSION_THROTTLED_UNKNOWN",
  );
  assertEquals(submitCalls, 1);
  assertEquals(
    settlements.at(-1)?.p_retry_at,
    new Date(now + 120_000).toISOString(),
  );
  submitResult = "timeout";
  assertEquals(await worker.process(job), "attentionRequired");
  assertEquals(settlements.at(-1)?.p_error, "GRID_SUBMISSION_UNKNOWN");
  const poll = { ...job, stage: "poll" as const, provider_task_id: taskId };
  assertEquals(await worker.process(poll), "retried");
  assertEquals(settlements.at(-1)?.p_error, "GRID_PROVIDER_THROTTLED");
  assertEquals(
    settlements.at(-1)?.p_retry_at,
    new Date(now + 120_000).toISOString(),
  );
  pollThrottle = false;
  assertEquals(await worker.process(poll), "completed");
  assertEquals(submitCalls, 2);
  assertEquals(settlements.at(-1)?.p_position, null);
  assertEquals(settlements.at(-1)?.p_competitor_position, 1);
  assertEquals(settlements.at(-1)?.p_organic_results, 1);
});

Deno.test("the scheduler claims both grid and legacy rank jobs without the GBP scheduler or queue", async () => {
  const credentialCipher = await VersionedCredentialCipher.fromBase64Keys(
    new Map([[1, btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))]]),
    1,
  );
  const credential = { login: "synthetic", password: "synthetic" };
  const encrypted = await encryptExternalCredential(
    credentialCipher,
    storeId,
    "dataforseo",
    credential,
  );
  const calls: Array<{ name: string; params: JsonObject }> = [];
  const rankId = "33333333-3333-4333-8333-333333333333";
  const claimToken = "44444444-4444-4444-8444-444444444444";
  const rankTaskId = "synthetic-legacy-rank";
  const repository = {
    rpc: async <T>(name: string, params: JsonObject = {}): Promise<T> => {
      calls.push({ name, params });
      let value: unknown;
      switch (name) {
        case "internal_meo_geo_grid_claim":
          value = [{
            job_id: storeId,
            store_id: storeId,
            claim_token: claimToken,
            stage: "poll",
            attempt_count: 1,
            max_attempts: 12,
            provider_task_id: taskId,
            payload: { target_place_id: placeId },
          }];
          break;
        case "internal_meo_claim_due_rank_jobs":
          value = [{
            job_id: rankId,
            store_id: storeId,
            actor_id: actorId,
            claim_token: claimToken,
            stage: "poll",
            attempt_count: 1,
            provider_task_id: rankTaskId,
            credential_source: "owner_provider",
            payload: { target_place_id: placeId, competitor_place_ids: [] },
          }];
          break;
        case "internal_meo_geo_grid_prepare":
          value = { connection: { provider: "dataforseo", ...encrypted } };
          break;
        case "internal_meo_worker_prepare_job":
          value = {
            runnable: true,
            dataforseo_connection: {
              provider: "dataforseo",
              credential_ciphertext: encrypted.ciphertext,
              credential_iv: encrypted.iv,
              key_version: encrypted.keyVersion,
            },
          };
          break;
        case "internal_meo_geo_grid_complete":
        case "internal_meo_complete_rank_job":
          value = {};
          break;
        default:
          throw new Error(`Unexpected worker RPC ${name}`);
      }
      return value as T;
    },
  };
  const polledIds: string[] = [];
  const mapsTask = async (id: string) => {
    polledIds.push(id);
    return { ready: true, results: [] };
  };
  const schedulerToken = "synthetic-worker-scheduler-token-without-secrets";
  const app = createMeoJobsApp({
    schedulerToken,
    credentialCipher,
    repository: () => new MeoJobsSupabaseRepository(repository),
    dataForSeoFactory: () => ({ mapsTask }),
    geoGrid: createGeoGridWorker({
      repository,
      credentialCipher,
      tariff: gridTariff(env),
      client: () => ({
        mapsTask,
        submitMapsTask: () => Promise.reject(new Error("Unexpected paid task")),
      }),
    }),
  });
  const response = await app.request("/meo-jobs/run", {
    method: "POST",
    headers: { Authorization: `Bearer ${schedulerToken}` },
    body: JSON.stringify({ limit: 6 }),
  });
  assertEquals(response.status, 200);
  assertEquals(polledIds.sort(), [rankTaskId, taskId].sort());
  assertEquals(
    calls.filter(({ name }) => name.includes("_claim")).map((
      { name, params },
    ) => [name, params.p_limit]),
    [
      ["internal_meo_geo_grid_claim", 1],
      ["internal_meo_claim_due_rank_jobs", 2],
    ],
  );
  assertEquals(
    calls.filter(({ name }) => !name.includes("_claim")).map(({ name }) => name)
      .sort(),
    [
      "internal_meo_complete_rank_job",
      "internal_meo_geo_grid_complete",
      "internal_meo_geo_grid_prepare",
      "internal_meo_worker_prepare_job",
    ],
  );
  const body = await response.json();
  assertEquals(body.scheduled, { gbp_insights_sync: 0 });
  assertEquals(body.completed, 2);
});

Deno.test("method-preserving redirects stop a grid paid submission as ambiguous", async () => {
  const credentialCipher = await VersionedCredentialCipher.fromBase64Keys(
    new Map([[1, btoa(String.fromCharCode(...new Uint8Array(32).fill(8)))]]),
    1,
  );
  const credential = { login: "synthetic", password: "synthetic" };
  const encrypted = await encryptExternalCredential(
    credentialCipher,
    storeId,
    "dataforseo",
    credential,
  );
  const taskPost = "https://api.dataforseo.com/v3/serp/google/maps/task_post";
  for (const status of [307, 308]) {
    const sent: string[] = [];
    const settlements: JsonObject[] = [];
    const worker = createGeoGridWorker({
      credentialCipher,
      tariff: gridTariff(env),
      repository: {
        rpc: async <T>(name: string, params: JsonObject): Promise<T> => {
          if (name === "internal_meo_geo_grid_prepare") {
            return {
              connection: { provider: "dataforseo", ...encrypted },
            } as T;
          }
          assertEquals(name, "internal_meo_geo_grid_settle");
          settlements.push(params);
          return params.p_state as T;
        },
      },
      client: () =>
        new DataForSeoClient({
          ...credential,
          fetcher: async (input, init) => {
            const request = new Request(input, init);
            assertEquals(request.method, "POST");
            sent.push(request.url);
            const redirect = Response.redirect(
              "https://redirect.example.test/paid",
              status,
            );
            // Model Fetch's redirect mode without sending network traffic.
            if (request.redirect === "error") {
              throw new TypeError("Redirect rejected");
            }
            if (request.redirect === "follow") {
              sent.push(redirect.headers.get("Location")!);
            }
            return redirect;
          },
        }),
    });
    const result = await worker.process({
      job_id: actorId,
      store_id: storeId,
      claim_token: actorId,
      stage: "submit",
      attempt_count: 1,
      max_attempts: 12,
      provider_task_id: null,
      payload: {
        keyword: base.keyword,
        latitude: base.latitude,
        longitude: base.longitude,
        target_place_id: placeId,
      },
    });
    assertEquals(result, "attentionRequired");
    assertEquals(sent, [taskPost]);
    assertEquals(
      settlements.map(({ p_state, p_error }) => [p_state, p_error]),
      [
        ["attention_required", "GRID_SUBMISSION_UNKNOWN"],
      ],
    );
  }
});

Deno.test("a grid claim that runs out of time after prepare does not dispatch or release", async () => {
  const credentialCipher = await VersionedCredentialCipher.fromBase64Keys(
    new Map([[1, btoa(String.fromCharCode(...new Uint8Array(32).fill(8)))]]),
    1,
  );
  const encrypted = await encryptExternalCredential(
    credentialCipher,
    storeId,
    "dataforseo",
    { login: "synthetic", password: "synthetic" },
  );
  const calls: string[] = [];
  const worker = createGeoGridWorker({
    credentialCipher,
    tariff: gridTariff(env),
    repository: {
      rpc: async <T>(name: string): Promise<T> => {
        calls.push(name);
        return { connection: { provider: "dataforseo", ...encrypted } } as T;
      },
    },
    client: () => ({
      mapsTask: () => Promise.reject(new Error("unexpected poll")),
      submitMapsTask: () => Promise.reject(new Error("unexpected submit")),
    }),
  });
  await assertRejects(() =>
    worker.process({
      job_id: actorId,
      store_id: storeId,
      claim_token: actorId,
      stage: "submit",
      attempt_count: 1,
      max_attempts: 12,
      provider_task_id: null,
      payload: {
        keyword: "synthetic",
        latitude: 10,
        longitude: -20,
        target_place_id: "synthetic-place",
      },
    }, () => false), "WORKER_DEADLINE");
  assertEquals(calls, ["internal_meo_geo_grid_prepare"]);
});

Deno.test("audit completion requires a live-session claim and explicit confirmation and records evaluator unknowns", async () => {
  const app = new Hono<AppEnv>();
  configureHttp(app, new Set());
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const sourceVersion = "a".repeat(64);
  const record = {
    revision: actorId,
    nap: { name: "Synthetic" },
    jsonLd: { name: "Synthetic" },
    provenance: {
      basis: "owner_attestation",
      source: "owner_attested_audit",
      timestamp: new Date(now).toISOString(),
      unknown: false,
    },
  };
  app.use("*", async (c, next) => {
    c.set("supabaseContext", {
      userClaims: { id: actorId },
      jwtClaims: c.req.header("X-Test-Session")
        ? { role: "authenticated", session_id: sessionId }
        : null,
    } as SupabaseRequestContext);
    await next();
  });

  const calls: Array<{ name: string; params: JsonObject }> = [];
  registerLocalEvidenceRoutes(app, {
    tariff: null,
    jobsEnabled: false,
    repository: () => ({
      rpc: <T>(name: string, params: JsonObject) => {
        calls.push({ name, params });
        return Promise.resolve(
          (name === "internal_meo_local_audit_faq_inputs"
            ? { canEdit: true, record }
            : { sourceVersion, receipt: null }) as T,
        );
      },
    }),
  });
  const path = `/meo-api/v1/stores/${storeId}/local-audit`;
  const post = (confirmed: boolean, session: boolean) =>
    app.request(`${path}/completion`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": actorId,
        ...(session ? { "X-Test-Session": "present" } : {}),
      },
      body: JSON.stringify({ confirmed, sourceVersion }),
    });

  assertEquals((await post(true, false)).status, 401);
  assertEquals((await post(false, true)).status, 400);
  assertEquals(calls, []);

  const read = await app.request(path, {
    headers: { "X-Test-Session": "present" },
  });
  assertEquals(read.headers.get("Cache-Control"), "no-store");
  assertEquals((await read.json()).data.completion, {
    sourceVersion,
    receipt: null,
  });
  assertEquals(calls[1], {
    name: "internal_meo_local_audit_completion",
    params: {
      p_actor_id: actorId,
      p_store_id: storeId,
      p_session_id: sessionId,
      p_record: record,
    },
  });

  assertEquals((await post(true, true)).status, 200);
  assertEquals(calls[3], {
    name: "internal_meo_local_audit_completion",
    params: {
      p_actor_id: actorId,
      p_store_id: storeId,
      p_session_id: sessionId,
      p_record: record,
      p_confirmed: true,
      p_source_version: sourceVersion,
      p_unassessable: [
        "address",
        "phone",
        "website",
        "faq",
        "live_website_jsonld",
        "search_indexing",
        "external_citations",
        "ai_visibility",
      ],
    },
  });
});
