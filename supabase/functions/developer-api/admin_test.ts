import { Hono } from "hono";
import { configureHttp } from "../_shared/http.ts";
import type { AppEnv, JsonObject, RpcClient } from "../_shared/types.ts";
import { assertEquals } from "../tests/assert.ts";
import { registerDeveloperTokenAdmin } from "./admin.ts";

const member = "11111111-1111-4111-8111-111111111111";
const session = "22222222-2222-4222-8222-222222222222";
const location = "33333333-3333-4333-8333-333333333333";
const proposal = "44444444-4444-4444-8444-444444444444";
const base =
  `https://app.example.test/owner-api/v2/stores/${location}/developer-proposals`;

Deno.test("proposal review requires a human session and sends tenant-scoped calls to the review RPC", async () => {
  const calls: { name: string; params?: JsonObject }[] = [];
  let result: JsonObject = { data: { items: [], nextCursor: null } };
  const client: RpcClient = {
    schema: () => ({
      rpc: (name, params) => {
        calls.push({ name, params });
        return Promise.resolve({ data: result, error: null });
      },
      from: () => undefined,
    }),
    auth: {
      admin: {
        deleteUser: () => Promise.reject(new Error("Unexpected delete")),
        signOut: () => Promise.reject(new Error("Unexpected logout")),
      },
    },
  };
  const app = new Hono<AppEnv>();
  configureHttp(app, new Set());
  app.use("/owner-api/*", async (c, next) => {
    const human = c.req.header("Authorization") === "Bearer synthetic-human";
    c.set("supabaseContext", {
      supabase: client,
      supabaseAdmin: client,
      userClaims: human ? { id: member } : null,
      jwtClaims: human ? { role: "authenticated", session_id: session } : null,
    });
    await next();
  });
  registerDeveloperTokenAdmin(app);

  const decisionPath = `${base}/${proposal}/decision`;
  const post = (bearer: string, body: JsonObject) =>
    app.request(decisionPath, {
      method: "POST",
      headers: {
        Authorization: bearer,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

  const human = "Bearer synthetic-human";
  assertEquals(
    (await post("Bearer kz_dev_" + "A".repeat(43), { decision: "approved" }))
      .status,
    401,
  );
  assertEquals((await post(human, { decision: "proposed" })).status, 422);
  assertEquals(calls.length, 0);

  const page = await app.request(base, { headers: { Authorization: human } });
  assertEquals(page.status, 200);
  assertEquals(page.headers.get("Cache-Control"), "no-store");
  assertEquals(await page.json(), { success: true, ...result });
  assertEquals(calls[0], {
    name: "internal_developer_api_proposal_review_v1",
    params: {
      p_member_id: member,
      p_session_id: session,
      p_location: location,
      p_after: null,
      p_proposal_id: null,
      p_decision: null,
    },
  });

  result = { error: "FORBIDDEN" };
  assertEquals((await post(human, { decision: "approved" })).status, 403);
  assertEquals(calls[1]?.params, {
    ...calls[0]?.params,
    p_proposal_id: proposal,
    p_decision: "approved",
  });
  result = { error: "NOT_FOUND" };
  assertEquals((await post(human, { decision: "rejected" })).status, 404);
  result = { error: "PROPOSAL_ALREADY_DECIDED" };
  const replay = await post(human, { decision: "approved" });
  assertEquals(replay.status, 409);
  assertEquals((await replay.json()).error.code, "PROPOSAL_ALREADY_DECIDED");

  const approvalPath = `${base}/${proposal}/approval-request`;
  const destination = "55555555-5555-4555-8555-555555555555";
  const requestApproval = (bearer: string, body: JsonObject) =>
    app.request(approvalPath, {
      method: "POST",
      headers: { Authorization: bearer, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const priorCalls = calls.length;
  assertEquals(
    (await requestApproval(human, { destinationId: destination })).status,
    422,
  );
  assertEquals(
    (await requestApproval("Bearer synthetic-developer", {
      destinationId: destination,
      confirmed: true,
    })).status,
    401,
  );
  assertEquals(calls.length, priorCalls);

  result = { data: { requestedAt: null, destinations: [] } };
  const choices = await app.request(approvalPath, {
    headers: { Authorization: human },
  });
  assertEquals(choices.status, 200);
  assertEquals(choices.headers.get("Cache-Control"), "no-store");
  assertEquals(calls.at(-1), {
    name: "internal_developer_api_approval_request_v1",
    params: {
      p_member_id: member,
      p_session_id: session,
      p_location: location,
      p_proposal_id: proposal,
      p_destination_id: null,
      p_confirmed: false,
    },
  });
  const read = calls.at(-1);
  result = { data: { requestedAt: "2026-12-01T00:00:00Z", destinations: [] } };
  assertEquals(
    (await requestApproval(human, {
      destinationId: destination,
      confirmed: true,
    })).status,
    200,
  );
  assertEquals(calls.at(-1)?.params, {
    ...read?.params,
    p_destination_id: destination,
    p_confirmed: true,
  });
});
