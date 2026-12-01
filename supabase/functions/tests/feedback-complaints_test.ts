import { Hono } from "hono";
import { SecretDeriver } from "../_shared/ai-credentials.ts";
import { configureHttp, sha256Hex } from "../_shared/http.ts";
import { providerModelsFromEnvironment } from "../_shared/providers.ts";
import { DEFAULT_SURVEY_CONFIG_V3 } from "../_shared/survey-config.ts";
import { SupabaseRepository } from "../_shared/supabase.ts";
import type { AppEnv, JsonObject, RpcClient } from "../_shared/types.ts";
import { registerFeedbackComplaints } from "../owner-api/feedback-complaints.ts";
import { createPublicInterviewApp } from "../public-interview/app.ts";
import { assert, assertEquals } from "./assert.ts";

const member = "fc000000-0000-4000-8000-000000000001";
const session = "fc000000-0000-4000-8000-000000000011";
const store = "fc000000-0000-4000-8000-000000000020";
const complaint = "fc000000-0000-4000-8000-000000000050";
const key = "fc000000-0000-4000-8000-000000000090";
const turnUrl = `/public-interview/sessions/${session}/turns`;
const ownerUrl = `/owner-api/v2/stores/${store}/feedback-complaints`;

function fixtureClient(respond: (name: string, params: JsonObject) => unknown) {
  const calls: { name: string; params: JsonObject }[] = [];
  const unused = (): never => {
    throw new Error("Unexpected fixture client operation");
  };
  const client: RpcClient = {
    auth: { admin: { deleteUser: unused, signOut: unused } },
    schema: (schema: string) => ({
      from: unused,
      rpc: (name: string, params: JsonObject = {}) => {
        assertEquals(schema, "api");
        calls.push({ name, params });
        return Promise.resolve({ data: respond(name, params), error: null });
      },
    }),
  };
  return { client, calls };
}

Deno.test("QR consent dispatches independently and returns only receipts for recorded purposes", async () => {
  const mock = fixtureClient((name, params) => {
    switch (name) {
      case "internal_get_interview_survey_snapshot":
        return {
          survey_revision: 1,
          survey_config_json: DEFAULT_SURVEY_CONFIG_V3,
        };
      case "internal_claim_complaint_survey_v1":
        return {
          ai_turn_count: 0,
          complaint_consent_saved: true,
          developer_consent_saved: params.p_withdrawal_hash !== null,
        };
      case "internal_claim_consented_survey_v1":
      case "internal_claim_interview_turn":
        return { ai_turn_count: 0 };
      case "internal_withdraw_complaint_survey_v1":
        return true;
      default:
        throw new Error(`Unexpected fixture RPC ${name}`);
    }
  });
  const secret = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
  const unused = () => {
    throw new Error("No external service is permitted");
  };
  const app = createPublicInterviewApp({
    allowedOrigins: new Set(),
    authMiddleware: async (c, next) => {
      c.set("supabaseContext", {
        userClaims: null,
        jwtClaims: null,
        supabase: mock.client,
        supabaseAdmin: mock.client,
      });
      await next();
    },
    repository: () => new SupabaseRepository(mock.client),
    credentialCipher: { encrypt: unused, decrypt: unused },
    secretDeriver: await SecretDeriver.create(secret, secret),
    turnstile: { verify: unused },
    models: providerModelsFromEnvironment({}),
    providerFactory: unused,
  });
  const questionId = "q_000000000007";
  const choice = { allow: true, version: 1, questionId };
  async function submit(choices: JsonObject, note = "We waited too long.") {
    const response = await app.request(turnUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": key,
        "x-interview-token": "a".repeat(43),
      },
      body: JSON.stringify({
        kind: "survey",
        surveyRevision: 1,
        answers: {
          q_000000000004: { type: "short_text", value: "Fictional tea" },
          q_000000000005: { type: "long_text", value: "A fictional visit." },
          [questionId]: { type: "short_text", value: note },
        },
        ...choices,
      }),
    });
    assertEquals(response.status, 200);
    return (await response.json()).data as JsonObject;
  }

  const internal = await submit({ complaintConsent: choice });
  assertEquals(mock.calls.at(-1)?.name, "internal_claim_complaint_survey_v1");
  assertEquals(mock.calls.at(-1)?.params.p_complaint_question_id, questionId);
  assertEquals(mock.calls.at(-1)?.params.p_withdrawal_hash, null);
  assertEquals(internal.withdrawalReceipt, undefined);
  assert(typeof internal.complaintWithdrawalReceipt === "string");

  const both = await submit({
    complaintConsent: choice,
    developerConsent: choice,
  });
  assert(typeof both.withdrawalReceipt === "string");
  assertEquals(
    both.complaintWithdrawalReceipt,
    internal.complaintWithdrawalReceipt,
  );
  assert(both.withdrawalReceipt !== both.complaintWithdrawalReceipt);
  assertEquals(
    mock.calls.at(-1)?.params.p_complaint_withdrawal_hash,
    await sha256Hex(internal.complaintWithdrawalReceipt),
  );

  await submit({ developerConsent: choice });
  assertEquals(mock.calls.at(-1)?.name, "internal_claim_consented_survey_v1");
  for (
    const [input, note] of [
      [{ complaintConsent: { ...choice, allow: false } }, undefined],
      [{ complaintConsent: { ...choice, version: 2 } }, undefined],
      [{ complaintConsent: { ...choice, questionId: "unknown" } }, undefined],
      [{ complaintConsent: choice }, "Google Maps https://maps.example.test/"],
    ] as const
  ) {
    const result = await submit(input, note);
    assertEquals(mock.calls.at(-1)?.name, "internal_claim_interview_turn");
    assertEquals(result.complaintWithdrawalReceipt, undefined);
  }

  const withdrawn = await app.request(
    "/public-interview/complaint-consent/withdraw",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ receipt: internal.complaintWithdrawalReceipt }),
    },
  );
  assertEquals(withdrawn.status, 200);
  assertEquals(
    mock.calls.at(-1)?.name,
    "internal_withdraw_complaint_survey_v1",
  );
  assertEquals(await withdrawn.json(), {
    success: true,
    data: { withdrawn: true },
  });
});

Deno.test("owner complaints route requires a human session and a scoped update payload", async () => {
  const mock = fixtureClient((name) =>
    name === "internal_feedback_complaints_v1"
      ? { data: { complaints: [], members: [], nextCursor: null } }
      : { error: "INVALID_ASSIGNEE" }
  );
  const app = new Hono<AppEnv>();
  configureHttp(app, new Set());
  app.use("*", async (c, next) => {
    const human = c.req.header("Authorization") === "Bearer fixture-owner";
    c.set("supabaseContext", {
      userClaims: human ? { id: member } : null,
      jwtClaims: human ? { role: "authenticated", session_id: session } : null,
      supabase: mock.client,
      supabaseAdmin: mock.client,
    });
    await next();
  });
  registerFeedbackComplaints(app);

  const denied = await app.request(ownerUrl, {
    headers: { Authorization: "Bearer kz_dev_fixture" },
  });
  assertEquals(denied.status, 401);
  assertEquals(mock.calls.length, 0);

  const headers = {
    Authorization: "Bearer fixture-owner",
    "content-type": "application/json",
    "idempotency-key": key,
  };
  const listed = await app.request(ownerUrl, { headers });
  assertEquals(listed.status, 200);
  assertEquals(listed.headers.get("cache-control"), "no-store");
  assertEquals(mock.calls.at(-1), {
    name: "internal_feedback_complaints_v1",
    params: {
      p_member_id: member,
      p_session_id: session,
      p_location: store,
      p_before_at: null,
      p_before_id: null,
    },
  });
  assertEquals(
    (await app.request(`${ownerUrl}?beforeId=${complaint}`, { headers }))
      .status,
    422,
  );

  const url = `${ownerUrl}/${complaint}/assignment`;
  const invalid = await app.request(url, {
    method: "PUT",
    headers,
    body: JSON.stringify({ assigneeId: member, storeId: store }),
  });
  assertEquals(invalid.status, 422);
  assertEquals(mock.calls.length, 1);

  const response = await app.request(url, {
    method: "PUT",
    headers,
    body: JSON.stringify({ assigneeId: member, expectedAssigneeId: null }),
  });
  assertEquals(response.status, 422);
  assertEquals((await response.json()).error.code, "INVALID_ASSIGNEE");
  assertEquals(mock.calls.at(-1), {
    name: "internal_feedback_complaint_assign_v1",
    params: {
      p_member_id: member,
      p_session_id: session,
      p_location: store,
      p_consent_id: complaint,
      p_assignee_id: member,
      p_expected_assignee_id: null,
    },
  });
});
