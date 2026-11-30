import { assertEquals } from "../tests/assert.ts";
import { createDeveloperHandler, type DeveloperRpc } from "./app.ts";

const locationId = "11111111-1111-4111-8111-111111111111";
const secondId = "22222222-2222-4222-8222-222222222222";
const base = "https://gateway.example/functions/v1/developer-api/v1";
const authorization = `Bearer kz_dev_${"A".repeat(43)}`;
const headers = { Authorization: authorization };

Deno.test("developer bearer and HTTPS checks precede database calls", async () => {
  const handler = createDeveloperHandler(() => {
    throw new Error("unexpected database call");
  });
  const anonymous = await handler(new Request(`${base}/locations`));
  assertEquals(anonymous.status, 401);
  assertEquals(anonymous.headers.get("WWW-Authenticate"), "Bearer");
  assertEquals(await anonymous.json(), {
    error: {
      code: "UNAUTHORIZED",
      message: "Valid authentication is required.",
    },
  });

  const insecure = await handler(
    new Request("http://gateway.example/developer-api/v1/locations", {
      headers: { ...headers, "X-Forwarded-Proto": "https" },
    }),
  );
  assertEquals(insecure.status, 403);
  assertEquals((await insecure.json()).error.code, "HTTPS_REQUIRED");
  const loopback = await handler(
    new Request("http://127.0.0.1:56321/developer-api/v1/locations", {
      headers,
    }),
  );
  assertEquals(loopback.status, 403);
});

Deno.test("TLS forwarding requires the configured public origin and complete proxy metadata", async () => {
  const handler = createDeveloperHandler(
    () => Promise.resolve({ data: [] }),
    { proxyOrigin: "https://gateway.example", allowLoopbackHttp: true },
  );
  for (
    const url of [
      `${base}/locations`,
      "http://localhost/developer-api/v1/locations",
    ]
  ) {
    assertEquals((await handler(new Request(url, { headers }))).status, 403);
  }
  const target = "http://gateway.example/developer-api/v1/locations";
  for (
    const forwarded of [
      { "X-Forwarded-Host": "other.example", "X-Forwarded-Proto": "https" },
      { "X-Forwarded-Host": "gateway.example", "X-Forwarded-Proto": "http" },
      {
        "X-Forwarded-Host": "gateway.example",
        "X-Forwarded-Proto": "https,http",
      },
    ]
  ) {
    const denied = await handler(
      new Request(target, { headers: { ...headers, ...forwarded } }),
    );
    assertEquals(denied.status, 403);
  }
  const accepted = await handler(
    new Request(target, {
      headers: {
        ...headers,
        "X-Forwarded-Host": "gateway.example",
        "X-Forwarded-Proto": "https",
      },
    }),
  );
  assertEquals(accepted.status, 200);
});

Deno.test("locations use keyset pagination and validate cursor syntax", async () => {
  const calls: Parameters<DeveloperRpc>[0][] = [];
  const handler = createDeveloperHandler((params) => {
    calls.push(params);
    return Promise.resolve({
      data: params.p_input.after
        ? [{ id: secondId }]
        : [{ id: locationId }, { id: secondId }],
    });
  }, { allowLoopbackHttp: true });
  const local = "http://127.0.0.1:56321/developer-api/v1";
  const first = await handler(
    new Request(`${local}/locations?limit=1`, { headers }),
  );
  assertEquals(first.status, 200);
  const firstPage = await first.json();
  assertEquals(firstPage, {
    data: [{ id: locationId }],
    nextCursor: btoa(locationId),
  });
  assertEquals(calls[0]?.p_token_hash.length, 64);
  assertEquals(calls[0]?.p_input, { limit: 1 });

  const second = await handler(
    new Request(`${local}/locations?limit=1&cursor=${firstPage.nextCursor}`, {
      headers,
    }),
  );
  assertEquals(await second.json(), {
    data: [{ id: secondId }],
    nextCursor: null,
  });
  assertEquals(calls[1]?.p_input, { limit: 1, after: locationId });

  for (
    const query of [
      "limit=0",
      "limit=101",
      "limit=01",
      "limit=1&limit=2",
      "cursor=" + "-".repeat(48),
    ]
  ) {
    const invalid = await handler(
      new Request(`${local}/locations?${query}`, { headers }),
    );
    assertEquals(invalid.status, 422);
    assertEquals(calls.at(-1)?.p_operation, "authenticate");
  }
});

Deno.test("canonical drafts validate provenance, require a key, and verify exact visitor words in the repository", async () => {
  const calls: Parameters<DeveloperRpc>[0][] = [];
  const handler = createDeveloperHandler((params) => {
    calls.push(params);
    return Promise.resolve(
      params.p_operation === "record_draft"
        ? { data: { id: locationId, text: params.p_input.visitorText } }
        : {},
    );
  });
  const words = "This is my original wording.  Keep the exact spacing.";
  const request = (extra: Record<string, unknown>, key?: string) =>
    new Request(`${base}/locations/${locationId}/drafts`, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: JSON.stringify({
        type: "review",
        visitorParticipating: true,
        visitorText: words,
        evidence: [{ id: secondId, source: "first_party" }],
        ...extra,
      }),
    });
  for (
    const extra of [
      { ownerApproved: true },
      { evidence: [{ id: secondId, source: "gbp" }] },
      { visitorParticipating: false },
      { type: "post" },
    ]
  ) {
    const invalid = await handler(request(extra, "draft:123"));
    assertEquals(invalid.status, 422);
    assertEquals(calls.at(-1)?.p_operation, "authenticate");
  }
  const missing = await handler(request({}));
  assertEquals((await missing.json()).error.code, "IDEMPOTENCY_KEY_REQUIRED");
  const accepted = await handler(request({}, "draft:123"));
  assertEquals(accepted.status, 201);
  assertEquals((await accepted.json()).data.text, words);
  assertEquals(calls.at(-1)?.p_input.visitorText, words);
  assertEquals(
    calls.at(-1)?.p_input.requestHash &&
      String(calls.at(-1)?.p_input.requestHash).length,
    64,
  );
});

Deno.test("errors keep their public envelope and Retry-After", async () => {
  const handler = createDeveloperHandler(() =>
    Promise.resolve({ error: "RATE_LIMITED", retryAfter: 14 })
  );
  const response = await handler(new Request(`${base}/locations`, { headers }));
  assertEquals(response.status, 429);
  assertEquals(response.headers.get("Cache-Control"), "no-store");
  assertEquals(response.headers.get("Retry-After"), "14");
  assertEquals(await response.json(), {
    error: {
      code: "RATE_LIMITED",
      message: "The token request limit has been reached.",
    },
  });
});
