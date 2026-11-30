import { SecretDeriver } from "../../../supabase/functions/_shared/ai-credentials.ts";
import { providerModelsFromEnvironment } from "../../../supabase/functions/_shared/providers.ts";
import { SupabaseRepository } from "../../../supabase/functions/_shared/supabase.ts";
import { createPublicInterviewApp } from "../../../supabase/functions/public-interview/app.ts";

const [docker, n8n, tokenPath] = Deno.args;
const serviceToken = await Deno.readTextFile(tokenPath);
const repository = new SupabaseRepository({
  schema: (schema) => ({
    async rpc(name, params) {
      // The gateway stays on the Docker network. The fixture sends the RPC
      // to a loopback-only app, then passes it to PostgREST inside Docker.
      const relay = new Deno.Command(docker, {
        args: [
          "exec",
          "-i",
          "-e",
          "NODE_USE_ENV_PROXY=0",
          n8n,
          "node",
          "/tmp/outbox-rehearsal/rehearsal/qr-rpc.mjs",
        ],
        stdin: "piped",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(8_000),
      }).spawn();
      const output = relay.output();
      const writer = relay.stdin.getWriter();
      await writer.write(
        new TextEncoder().encode(
          JSON.stringify({ schema, name, params, token: serviceToken }),
        ),
      );
      await writer.close();
      const result = await output;
      if (!result.success) throw new Error("Local PostgREST relay failed");
      return JSON.parse(new TextDecoder().decode(result.stdout));
    },
  }),
});

const origin = "https://qr.example.test";
const slug = "outbox-rehearsal-fixture";
const key = btoa(
  String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
);
const app = createPublicInterviewApp({
  allowedOrigins: new Set([origin]),
  authMiddleware: async (_context, next) => await next(),
  repository: () => repository,
  credentialCipher: {
    encrypt: () =>
      Promise.reject(new Error("Fixture never encrypts a credential")),
    decrypt: () =>
      Promise.reject(new Error("Fixture never decrypts a credential")),
  },
  secretDeriver: await SecretDeriver.create(key, key),
  turnstile: {
    verify: ({ token }) => Promise.resolve(token === "synthetic-qr-challenge"),
  },
  models: providerModelsFromEnvironment({}),
});
const server = Deno.serve({
  hostname: "127.0.0.1",
  port: 0,
  onListen: () => {},
}, app.fetch);
const base = `http://127.0.0.1:${server.addr.port}/public-interview`;

async function request<T>(
  path: string,
  expected: number,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(base + path, {
    ...init,
    headers: {
      "origin": origin,
      "content-type": "application/json",
      ...init.headers,
    },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status !== expected) {
    const error = await response.json().catch(() => null);
    const safeCode = [
      "STORE_NOT_AVAILABLE",
      "SURVEY_REVISION_NOT_FOUND",
      "SESSION_INVALID",
      "RATE_LIMITED",
      "TURNSTILE_FAILED",
      "INVALID_SURVEY_SNAPSHOT",
    ].find((code) => code === error?.error?.code);
    throw new Error(
      `Unexpected public QR status ${response.status}, expected ${expected}${
        safeCode ? " (" + safeCode + ")" : ""
      }`,
    );
  }
  return (await response.json()).data;
}

type Question = {
  id: string;
  type: string;
  role?: string;
  required: boolean;
  options?: { value: string }[];
};

async function submit(allow?: boolean) {
  const session = await request<{
    sessionId: string;
    sessionToken: string;
    surveyRevision: number;
    surveyConfig: { questions: Question[] };
  }>("/sessions", 201, {
    method: "POST",
    headers: { "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({
      publicSlug: slug,
      locale: "en",
      turnstileToken: "synthetic-qr-challenge",
    }),
  });
  const questions = session.surveyConfig.questions;
  const written = questions.find((question) => question.type === "long_text") ??
    questions.find((question) => question.type === "short_text");
  if (!written) throw new Error("Missing synthetic survey text field");
  const answers = Object.fromEntries(questions.flatMap((question) => {
    if (
      !question.required && question.id !== written.id &&
      question.role !== "rating"
    ) return [];
    const option = question.options?.[0]?.value;
    const value = question.type === "rating_5"
      ? 4
      : question.type === "single_choice"
      ? option
      : question.type === "multi_choice"
      ? [option]
      : "Synthetic rehearsal answer";
    return [[question.id, { type: question.type, value }]];
  }));
  const mutation = {
    method: "POST",
    headers: {
      "idempotency-key": crypto.randomUUID(),
      "x-interview-token": session.sessionToken,
    },
    body: JSON.stringify({
      kind: "survey",
      surveyRevision: session.surveyRevision,
      answers,
      ...(allow === undefined ? {} : {
        developerConsent: {
          allow,
          version: 1,
          questionId: written.id,
          reviewParticipation: false,
        },
      }),
    }),
  };
  const turn = () =>
    request<{ answerSaved: boolean; withdrawalReceipt?: string }>(
      `/sessions/${session.sessionId}/turns`,
      200,
      mutation,
    );
  const result = await turn();
  if (
    !result.answerSaved ||
    Boolean(result.withdrawalReceipt) !== (allow === true)
  ) {
    throw new Error("Public QR consent behavior changed");
  }
  const replay = await turn();
  if (
    !replay.answerSaved || replay.withdrawalReceipt !== result.withdrawalReceipt
  ) {
    throw new Error("Public QR replay changed the response");
  }
}

try {
  await request(`/stores/${slug}`, 200);
  await submit();
  await submit(false);
  await submit(true);
} finally {
  await server.shutdown();
}
