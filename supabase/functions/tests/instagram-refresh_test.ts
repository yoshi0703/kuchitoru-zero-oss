import type { MiddlewareHandler } from "hono";
import { VersionedCredentialCipher } from "../_shared/ai-credentials.ts";
import {
  encryptExternalCredential,
  InstagramClient,
  type InstagramToken,
} from "../_shared/meo-provider.ts";
import type { MeoRepository } from "../_shared/meo-repository.ts";
import type { AppEnv } from "../_shared/types.ts";
import { createMeoApp } from "../meo-api/app.ts";
import { assert, assertEquals } from "./assert.ts";

const STORE = "11111111-1111-4111-8111-111111111111";
const ACTOR = "22222222-2222-4222-8222-222222222222";
const ORIGIN = "https://fixture.test";

function fixtureKey(value: number): string {
  return btoa(String.fromCharCode(...new Uint8Array(32).fill(value)));
}

const auth: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set("supabaseContext", {
    userClaims: { id: ACTOR },
    jwtClaims: {},
    supabase: {} as never,
    supabaseAdmin: {} as never,
  });
  await next();
};

async function arrange() {
  const keys = new Map([[1, fixtureKey(1)], [2, fixtureKey(2)]]);
  const previousCipher = await VersionedCredentialCipher.fromBase64Keys(
    keys,
    1,
  );
  const activeCipher = await VersionedCredentialCipher.fromBase64Keys(keys, 2);
  const oldToken: InstagramToken = {
    accessToken: "fixture-old-access-token",
    expiresAt: new Date(Date.now() - 10_000).toISOString(),
    instagramUserId: "fixture-old-account",
  };
  const encrypted = (token: InstagramToken, cipher = activeCipher) =>
    encryptExternalCredential(cipher, STORE, "instagram", token);
  const original = {
    provider: "instagram" as const,
    status: "active",
    ...await encrypted(oldToken, previousCipher),
  };
  let current: typeof original | null = original;
  let claim: { id: string; iv: string; version: number } | null = null;
  let refreshCalls = 0;
  const mediaAccounts: string[] = [];
  const refreshEntered = Promise.withResolvers<void>();
  const refreshResult = Promise.withResolvers<Response>();
  const repo = {
    requireFeature: () =>
      Promise.resolve({ state: "available", execution_mode: "native" }),
    reserveProviderCall: () =>
      Promise.resolve({
        reservation_id: crypto.randomUUID(),
        authorized: true,
        replayed: false,
      }),
    settleProviderCall: () => Promise.resolve({ status: "succeeded" }),
    connection: () => Promise.resolve(current),
    claimInstagramRefresh: (
      input: Parameters<MeoRepository["claimInstagramRefresh"]>[0],
    ) => {
      assertEquals(input.actorId, ACTOR);
      assertEquals(input.storeId, STORE);
      if (claim || current?.iv !== input.expected.iv) {
        return Promise.resolve(null);
      }
      const id = crypto.randomUUID();
      claim = { id, iv: input.expected.iv, version: input.expected.keyVersion };
      return Promise.resolve(id);
    },
    finishInstagramRefresh: (
      input: Parameters<MeoRepository["finishInstagramRefresh"]>[0],
    ) => {
      assertEquals(input.actorId, ACTOR);
      assertEquals(input.storeId, STORE);
      if (
        !claim || input.claimId !== claim.id || current?.iv !== claim.iv ||
        current.keyVersion !== claim.version
      ) {
        return Promise.resolve(false);
      }
      current = { ...current, ...input.encrypted };
      claim = null;
      return Promise.resolve(true);
    },
  };
  const client = new InstagramClient({
    appId: "fixture-app",
    appSecret: "fixture-app-secret",
    redirectUri: ORIGIN,
    fetcher: (value) => {
      const url = new URL(String(value));
      if (url.pathname.endsWith("/refresh_access_token")) {
        refreshCalls++;
        refreshEntered.resolve();
        return refreshResult.promise;
      }
      assert(url.pathname.endsWith("/media"));
      mediaAccounts.push(url.pathname.split("/").at(-2)!);
      return Promise.resolve(Response.json({ data: [] }));
    },
  });
  const app = createMeoApp({
    allowedOrigins: new Set([ORIGIN]),
    authMiddleware: auth,
    callbackAuthMiddleware: auth,
    repository: () => repo as never,
    credentialCipher: activeCipher,
    appOrigin: ORIGIN,
    instagram: { appId: "fixture-app", redirectUri: ORIGIN, client },
  });

  return {
    request: () =>
      app.request(`/meo-api/v1/stores/${STORE}/instagram/media`, {
        headers: { Origin: ORIGIN },
      }),
    waitForRefresh: refreshEntered.promise,
    finishRefresh: () =>
      refreshResult.resolve(Response.json({
        access_token: "fixture-refreshed-access-token",
        expires_in: 3_600,
      })),
    get refreshCalls() {
      return refreshCalls;
    },
    get version() {
      return current?.keyVersion;
    },
    mediaAccounts,
    async reconnect() {
      current = {
        ...original,
        ...await encrypted({
          accessToken: "fixture-reconnected-token",
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          instagramUserId: "fixture-new-account",
        }),
      };
    },
    disconnect() {
      current = null;
    },
  };
}

Deno.test("overlapping Instagram sessions make a single refresh and use the new encryption generation", async () => {
  const fixture = await arrange();
  const first = fixture.request();
  await fixture.waitForRefresh;
  try {
    const concurrent = await fixture.request();
    assertEquals(concurrent.status, 409);
    assertEquals(
      (await concurrent.json()).error.code,
      "INSTAGRAM_REFRESH_RETRY",
    );
  } finally {
    fixture.finishRefresh();
  }
  assertEquals((await first).status, 200);
  assertEquals((await fixture.request()).status, 200);
  assertEquals(fixture.refreshCalls, 1);
  assertEquals(fixture.version, 2);
  assertEquals(fixture.mediaAccounts, [
    "fixture-old-account",
    "fixture-old-account",
  ]);
});

Deno.test("reconnect wins over an in-flight Instagram refresh", async () => {
  const fixture = await arrange();
  const first = fixture.request();
  await fixture.waitForRefresh;
  await fixture.reconnect();
  fixture.finishRefresh();
  assertEquals((await first).status, 200);
  assertEquals(fixture.refreshCalls, 1);
  assertEquals(fixture.mediaAccounts, ["fixture-new-account"]);
});

Deno.test("disconnect blocks an in-flight Instagram refresh and media access", async () => {
  const fixture = await arrange();
  const first = fixture.request();
  await fixture.waitForRefresh;
  fixture.disconnect();
  fixture.finishRefresh();
  assertEquals((await first).status, 409);
  assertEquals(fixture.refreshCalls, 1);
  assertEquals(fixture.mediaAccounts, []);
});
