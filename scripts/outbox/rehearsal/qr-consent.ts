import { SecretDeriver } from "../../../supabase/functions/_shared/ai-credentials.ts";
import { providerModelsFromEnvironment } from "../../../supabase/functions/_shared/providers.ts";
import { SupabaseRepository } from "../../../supabase/functions/_shared/supabase.ts";
import { createPublicInterviewApp } from "../../../supabase/functions/public-interview/app.ts";

const [
  docker,
  n8n,
  tokenPath,
  mode,
  originalId,
  otherId,
  replacementId,
  foreignId,
] = Deno.args;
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

// All diagnostics are fixed rehearsal labels and HTTP status numbers.
let phase = "initialization";
let scenario = 0;
let statusMismatch = "";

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
    statusMismatch = ` http=${response.status} expected=${expected}`;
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

type Disclosure = {
  id: string;
  storeName: string;
  recipientLabel: string;
  recipientHost: string;
  purpose: string;
  version: number;
};

type Session = {
  sessionId: string;
  sessionToken: string;
  surveyRevision: number;
  surveyConfig: { questions: Question[] };
  feedbackWebhookDisclosure?: Disclosure;
};

function start() {
  scenario++;
  phase = "start";
  return request<Session>("/sessions", 201, {
    method: "POST",
    headers: { "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({
      publicSlug: slug,
      locale: "en",
      turnstileToken: "synthetic-qr-challenge",
    }),
  });
}

const receiptFields = {
  feedback: "withdrawalReceipt",
  review: "reviewWithdrawalReceipt",
  complaint: "complaintWithdrawalReceipt",
  webhook: "webhookWithdrawalReceipt",
} as const;
type Purpose = keyof typeof receiptFields;

async function submit(
  session: Session,
  options: {
    developer?: boolean;
    review?: boolean;
    complaint?: boolean;
    webhook?: { allow: boolean; disclosureId: string; version: number };
    expectWebhook?: boolean;
    withdraw?: Purpose[];
    expectRollback?: boolean;
  } = {},
) {
  const questions = session.surveyConfig.questions;
  const written = questions.find((question) => question.type === "long_text") ??
    questions.find((question) => question.type === "short_text");
  if (!written) throw new Error("Missing synthetic survey text field");
  const complaintAnswer =
    questions.find((question) =>
      question.id !== written.id &&
      (question.type === "long_text" || question.type === "short_text")
    ) ?? written;
  const answers = Object.fromEntries(questions.flatMap((question) => {
    if (
      !question.required && question.id !== written.id &&
      question.role !== "rating" &&
      !(options.complaint && question.id === complaintAnswer.id)
    ) return [];
    const option = question.options?.[0]?.value;
    const value = question.type === "rating_5"
      ? 4
      : question.type === "single_choice"
      ? option
      : question.type === "multi_choice"
      ? [option]
      : options.complaint && question.id === complaintAnswer.id
      ? "Synthetic fixture: we waited too long."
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
      ...(options.developer === undefined ? {} : {
        developerConsent: {
          allow: options.developer,
          version: 1,
          questionId: written.id,
          reviewParticipation: options.review === true,
        },
      }),
      ...(options.webhook ? { webhookConsent: options.webhook } : {}),
      ...(options.complaint
        ? {
          complaintConsent: {
            allow: true,
            version: 1,
            questionId: complaintAnswer.id,
          },
        }
        : {}),
    }),
  };
  const turn = () =>
    request<{
      answerSaved: boolean;
      withdrawalReceipt?: string;
      webhookWithdrawalReceipt?: string;
      complaintWithdrawalReceipt?: string;
      reviewWithdrawalReceipt?: string;
    }>(
      `/sessions/${session.sessionId}/turns`,
      options.expectRollback ? 500 : 200,
      mutation,
    );
  phase = "submit";
  const result = await turn();
  phase = "receipts";
  if (options.expectRollback) return;
  if (
    !result.answerSaved ||
    Boolean(result.withdrawalReceipt) !== (options.developer === true) ||
    Boolean(result.reviewWithdrawalReceipt) !== (options.review === true) ||
    Boolean(result.complaintWithdrawalReceipt) !==
      (options.complaint === true) ||
    Boolean(result.webhookWithdrawalReceipt) !==
      (options.expectWebhook === true)
  ) {
    throw new Error("Public QR consent behavior changed");
  }
  const receipts = Object.values(receiptFields).flatMap((name) =>
    result[name] ? [result[name]] : []
  );
  if (new Set(receipts).size !== receipts.length) {
    throw new Error("Public QR reused a receipt across purposes");
  }
  const withdraw = (purpose: Purpose, receipt: string) =>
    request<{ withdrawn: boolean }>(`/${purpose}-consent/withdraw`, 200, {
      method: "POST",
      body: JSON.stringify({ receipt }),
    });
  for (const purpose of options.withdraw ?? []) {
    phase = "withdraw";
    const receipt = result[receiptFields[purpose]];
    if (!receipt) throw new Error("Missing public QR withdrawal receipt");
    for (const other of Object.keys(receiptFields) as Purpose[]) {
      if (other !== purpose && (await withdraw(other, receipt)).withdrawn) {
        throw new Error("Public QR accepted a receipt for a different purpose");
      }
    }
    if (
      !(await withdraw(purpose, receipt)).withdrawn ||
      !(await withdraw(purpose, receipt)).withdrawn
    ) {
      throw new Error("Public QR withdrawal failed");
    }
  }
  phase = "replay";
  const replay = await turn();
  if (
    !replay.answerSaved ||
    (Object.keys(receiptFields) as Purpose[]).some((purpose) =>
      replay[receiptFields[purpose]] !==
        (options.withdraw?.includes(purpose)
          ? undefined
          : result[receiptFields[purpose]])
    )
  ) {
    throw new Error("Public QR replay changed the response");
  }
}

function choice(disclosureId: string, allow = true) {
  return { disclosureId, version: 1, allow };
}

async function startWithOffer() {
  const session = await start();
  const offer = session.feedbackWebhookDisclosure;
  if (
    offer?.id !== originalId || offer?.version !== 1 ||
    offer.purpose !== "survey_submission_notice" ||
    offer.storeName !== "Synthetic outbox rehearsal" ||
    offer.recipientLabel !== "Synthetic rehearsal receiver" ||
    offer.recipientHost !== "receiver.example.com"
  ) {
    throw new Error(
      "Public QR disclosure did not match the configured destination",
    );
  }
  return session;
}

try {
  await request(`/stores/${slug}`, 200);
  if (mode === "rollback") {
    await submit(await startWithOffer(), {
      webhook: choice(originalId),
      developer: true,
      review: true,
      complaint: true,
      expectRollback: true,
    });
  } else if (mode === "webhook") {
    await submit(await startWithOffer());
    await submit(await startWithOffer(), {
      webhook: choice(originalId, false),
      complaint: true,
    });
    await submit(await startWithOffer(), { webhook: choice(otherId) });
    await submit(await startWithOffer(), {
      webhook: { ...choice(originalId), version: 2 },
    });
    await submit(await startWithOffer(), {
      webhook: choice(originalId),
      complaint: true,
      expectWebhook: true,
    });
    await submit(await startWithOffer(), {
      webhook: choice(originalId),
      developer: true,
      review: true,
      complaint: true,
      expectWebhook: true,
      withdraw: ["webhook", "review"],
    });
    await submit(await startWithOffer(), {
      webhook: choice(originalId),
      developer: true,
      complaint: true,
      expectWebhook: true,
      withdraw: ["complaint", "feedback"],
    });
    if (!foreignId) throw new Error("Missing foreign tenant disclosure");
    await submit(await startWithOffer(), { webhook: choice(foreignId) });
    await submit(await startWithOffer(), {
      webhook: choice(originalId),
      expectWebhook: true,
    });
  } else if (mode === "replacement") {
    const stale = await startWithOffer();
    await repository.rpc("internal_outbox_disable_feedback_disclosure", {
      p_disclosure_id: originalId,
    });
    const replacement = await repository.rpc<string>(
      "internal_outbox_enable_feedback_disclosure",
      {
        p_destination_id: replacementId,
        p_recipient_label: "Synthetic replacement receiver",
      },
    );
    const resumed = await request<Session>(
      `/sessions/${stale.sessionId}`,
      200,
      {
        headers: { "x-interview-token": stale.sessionToken },
      },
    );
    if (resumed.feedbackWebhookDisclosure) {
      throw new Error("QR offer changed on resume");
    }
    await submit(stale, { webhook: choice(originalId) });
    const fresh = await start();
    if (
      fresh.feedbackWebhookDisclosure?.id !== replacement ||
      fresh.feedbackWebhookDisclosure.recipientHost !==
        "replacement.example.com"
    ) {
      throw new Error(
        "Fresh QR session did not receive the replacement disclosure",
      );
    }
  } else {
    for (const developer of [undefined, false, true]) {
      const session = await start();
      if (session.feedbackWebhookDisclosure) {
        throw new Error("Unconfigured QR webhook offer");
      }
      await submit(session, { developer });
    }
  }
} catch (error) {
  console.error(
    `QR fixture scenario=${scenario} phase=${phase}${statusMismatch}`,
  );
  throw error;
} finally {
  await server.shutdown();
}
