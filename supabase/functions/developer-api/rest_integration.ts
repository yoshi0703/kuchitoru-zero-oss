// Run explicitly against a disposable local Supabase stack with both functions
// served, email signup enabled without confirmation, and a synthetic owner-api
// credential cipher key and active version. Uses Auth, Data and Edge HTTP APIs.
import { assert, assertEquals } from "../tests/assert.ts";

type RecordBody = Record<string, unknown>;
type ErrorBody = { error: { code: string } };
type Location = { id: string; status: string; provenance: { source: string } };
type TokenIssue = { data: { token: { id: string }; secret: string | null } };

Deno.test("real developer REST invocation through the local Supabase gateway", async () => {
  const url = new URL(
    Deno.env.get("DEVELOPER_API_TEST_URL") ?? "http://127.0.0.1:56321",
  );
  const publishableKey = Deno.env.get("DEVELOPER_API_TEST_PUBLISHABLE_KEY");
  assert(
    url.origin === url.href.slice(0, -1) && url.protocol === "http:" &&
      url.hostname === "127.0.0.1",
    "Use a disposable loopback Supabase origin.",
  );
  assert(publishableKey, "Provide the disposable stack's publishable key.");

  async function request<T>(path: string, expected: number, opts: {
    method?: string;
    bearer?: string;
    payload?: RecordBody;
    key?: string;
    apiKey?: boolean;
  } = {}): Promise<T> {
    const response = await fetch(new URL(path, url), {
      method: opts.method ?? "GET",
      headers: {
        ...(opts.apiKey === false ? {} : { apikey: publishableKey! }),
        ...(opts.bearer ? { Authorization: `Bearer ${opts.bearer}` } : {}),
        ...(opts.key ? { "Idempotency-Key": opts.key } : {}),
        ...(opts.payload ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.payload ? JSON.stringify(opts.payload) : undefined,
      redirect: "error",
    });
    const payload = await response.json();
    assertEquals(
      response.status,
      expected,
      `${opts.method ?? "GET"} ${path} status`,
    );
    if (
      path.startsWith("/functions/v1/developer-api/") ||
      (path.startsWith("/functions/v1/owner-api/") && response.ok)
    ) {
      assert(
        response.headers.get("Cache-Control")?.includes("no-store"),
        "Expected non-cacheable API response.",
      );
    }
    return payload as T;
  }

  const nonce = crypto.randomUUID();
  const account = await request<{ access_token: string }>(
    "/auth/v1/signup",
    200,
    {
      method: "POST",
      payload: {
        email: `developer-api-${nonce}@example.test`,
        password: `Local!${crypto.randomUUID()}aA0`,
      },
    },
  );
  const owner = account.access_token;
  assert(
    typeof owner === "string",
    "Disable email confirmation in the disposable stack.",
  );

  const ownerBase = "/functions/v1/owner-api/v2";
  const admin = `${ownerBase}/developer-tokens`;
  const base = "/functions/v1/developer-api/v1";
  const stores: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const location = await request<{ data: { id: string } }>(
      `${ownerBase}/stores`,
      200,
      {
        method: "POST",
        bearer: owner,
        key: crypto.randomUUID(),
        payload: {
          name: `Synthetic location ${index}`,
          publicSlug: `stream-c-${nonce}-${index}`,
        },
      },
    );
    stores.push(location.data.id);
  }

  const firstTwo = stores.slice(0, 2).sort();
  const ungranted = stores[2];
  const createKey = crypto.randomUUID();
  const issue = {
    label: "Synthetic REST token",
    locationIds: firstTwo,
    scopes: ["locations:read", "proposals:read", "proposals:write"],
  };
  const issued = await request<TokenIssue>(admin, 201, {
    method: "POST",
    bearer: owner,
    key: createKey,
    payload: issue,
  });
  const secret = issued.data.secret;
  assert(secret && /^kz_dev_[A-Za-z0-9_-]{43}$/.test(secret));
  const replayed = await request<TokenIssue>(admin, 200, {
    method: "POST",
    bearer: owner,
    key: createKey,
    payload: { ...issue, locationIds: [...firstTwo].reverse() },
  });
  assertEquals(replayed.data, { token: issued.data.token, secret: null });

  const listed = await request<{ data: { tokens: RecordBody[] } }>(admin, 200, {
    bearer: owner,
  });
  assert(listed.data.tokens.some(({ id }) => id === issued.data.token.id));
  assert(
    !JSON.stringify(listed).includes(secret),
    "Management listing contains the raw token.",
  );

  await request(`${base}/locations`, 401);
  await request(`${base}/locations`, 401, { bearer: owner });
  await request(admin, 401, { bearer: secret });
  const rpc = "/rest/v1/rpc/internal_developer_api_admin_v1";
  const denied = await request<{ code: string }>(rpc, 403, {
    method: "POST",
    bearer: owner,
    payload: {
      p_member_id: crypto.randomUUID(),
      p_session_id: crypto.randomUUID(),
      p_operation: "list",
      p_input: {},
      p_key_hash: null,
      p_token_hash: null,
    },
  });
  assertEquals(denied.code, "42501");

  const page = await request<{ data: Location[]; nextCursor: string | null }>(
    `${base}/locations?limit=1`,
    200,
    {
      bearer: secret,
      apiKey: false,
    },
  );
  assertEquals(page.data.map(({ id }) => id), [firstTwo[0]]);
  assertEquals(page.data[0].provenance.source, "location_registry");
  assertEquals(Object.keys(page.data[0]).sort(), [
    "id",
    "provenance",
    "status",
  ]);
  assert(page.nextCursor);
  const next = await request<typeof page>(
    `${base}/locations?limit=1&cursor=${page.nextCursor}`,
    200,
    { bearer: secret },
  );
  assertEquals(next.data.map(({ id }) => id), [firstTwo[1]]);
  assertEquals(next.nextCursor, null);

  const outside = await request<ErrorBody>(
    `${base}/locations/${ungranted}`,
    403,
    { bearer: secret },
  );
  assertEquals(outside.error.code, "FORBIDDEN");
  const missingScope = await request<ErrorBody>(`${base}/reports`, 403, {
    method: "POST",
    bearer: secret,
    key: crypto.randomUUID(),
    payload: { locationId: firstTwo[0], kind: "location_status" },
  });
  assertEquals(missingScope.error.code, "FORBIDDEN");
  const blockedRanking = await request<ErrorBody>(
    `${base}/rankings?locationId=${firstTwo[0]}`,
    422,
    { bearer: secret },
  );
  assertEquals(blockedRanking.error.code, "ENDPOINT_UNAVAILABLE");

  const mutationKey = crypto.randomUUID();
  const proposalInput = {
    locationId: firstTwo[0],
    kind: "verify_location_status",
  };
  type Proposal = { data: { id: string; status: string } };
  const [created, concurrentRetry] = await Promise.all([
    request<Proposal>(`${base}/proposals`, 201, {
      method: "POST",
      bearer: secret,
      key: mutationKey,
      payload: proposalInput,
    }),
    request<Proposal>(`${base}/proposals`, 201, {
      method: "POST",
      bearer: secret,
      key: mutationKey,
      payload: { kind: "verify_location_status", locationId: firstTwo[0] },
    }),
  ]);
  assertEquals(created, concurrentRetry);
  assertEquals(created.data.status, "proposed");
  const readback = await request<Proposal>(
    `${base}/proposals/${created.data.id}`,
    200,
    { bearer: secret },
  );
  assertEquals(readback, created);
  await request(`${base}/proposals/${created.data.id}/approve`, 404, {
    method: "POST",
    bearer: secret,
    key: crypto.randomUUID(),
    payload: {},
  });

  const conflict = await request<ErrorBody>(`${base}/proposals`, 409, {
    method: "POST",
    bearer: secret,
    key: mutationKey,
    payload: { ...proposalInput, locationId: firstTwo[1] },
  });
  assertEquals(conflict.error.code, "IDEMPOTENCY_CONFLICT");
  const reportIssue = await request<TokenIssue>(admin, 201, {
    method: "POST",
    bearer: owner,
    key: crypto.randomUUID(),
    payload: {
      label: "Synthetic report token",
      locationIds: [firstTwo[0]],
      scopes: ["reports:write"],
    },
  });
  const reportToken = reportIssue.data.secret;
  assert(reportToken);
  const reportRequest = {
    method: "POST",
    bearer: reportToken,
    key: crypto.randomUUID(),
    payload: { locationId: firstTwo[0], kind: "location_status" },
  };
  const report = await request<{ data: { location: Location; kind: string } }>(
    `${base}/reports`,
    200,
    reportRequest,
  );
  assertEquals(report.data.kind, "location_status");
  assertEquals(report.data.location.id, firstTwo[0]);
  assertEquals(await request(`${base}/reports`, 200, reportRequest), report);
  await request(`${admin}/${issued.data.token.id}`, 200, {
    method: "DELETE",
    bearer: owner,
    key: crypto.randomUUID(),
  });
  const revoked = await request<ErrorBody>(`${base}/locations`, 401, {
    bearer: secret,
  });
  assertEquals(revoked.error.code, "UNAUTHORIZED");
});
