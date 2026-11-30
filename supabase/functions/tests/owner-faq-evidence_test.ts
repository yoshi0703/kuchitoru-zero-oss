import { Hono } from "hono";
import { configureHttp } from "../_shared/http.ts";
import { auditLocalEvidence } from "../_shared/local-evidence/audit.ts";
import type {
  AppEnv,
  JsonObject,
  SupabaseRequestContext,
} from "../_shared/types.ts";
import { registerLocalEvidenceRoutes } from "../meo-api/local-evidence-routes.ts";
import { assert, assertEquals } from "./assert.ts";

const storeId = "11111111-1111-4111-8111-111111111111";
const otherStore = "33333333-3333-4333-8333-333333333333";
const actorId = "22222222-2222-4222-8222-222222222222";
const attestedAt = "2026-06-01T01:00:00.000Z";
const sourceUrl = "https://synthetic-shop.example.test/visit";
const faq = {
  sourceUrl,
  question: "Where is the entrance?",
  answer: "The entrance is on Oak Street.",
};
const jsonLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  url: faq.sourceUrl,
  mainEntity: [{
    "@type": "Question",
    name: faq.question,
    acceptedAnswer: { "@type": "Answer", text: faq.answer },
  }],
};

function attestedRecord(document: JsonObject | null, input?: JsonObject) {
  return {
    canEdit: false,
    record: {
      revision: storeId,
      jsonLd: document,
      faq: input,
      provenance: {
        basis: "owner_attestation",
        source: "owner_attested_audit",
        timestamp: attestedAt,
        unknown: false,
      },
    },
  };
}

Deno.test("owner FAQ compares the visible pair against the FAQPage and preserves source and time", () => {
  const report = auditLocalEvidence(
    attestedRecord({
      "@context": "https://schema.org/",
      "@graph": [{ "@type": "LocalBusiness", name: "Synthetic" }, jsonLd],
    }, { ...faq, answer: "The entrance is on\nOak Street." }),
    "2026-06-02T02:00:00.000Z",
  );

  assertEquals(report.faqComparison, {
    status: "match",
    provenance: {
      basis: "owner_attestation",
      source: sourceUrl,
      timestamp: attestedAt,
      unknown: false,
    },
  });
  assertEquals(report.editor, null);
  assert(!JSON.stringify(report).includes(faq.answer));
  assertEquals(
    report.externalChecks.find(({ check }) => check === "ai_visibility")
      ?.status,
    "unknown",
  );
  assertEquals(
    auditLocalEvidence(
      attestedRecord(jsonLd, { ...faq, answer: "Use the south entrance." }),
      attestedAt,
    ).faqComparison.status,
    "differs",
  );
});

Deno.test("missing or ambiguous FAQ evidence stays unknown with no affirmative provenance", () => {
  const notVerified = attestedRecord(jsonLd, faq);
  const sources = [
    attestedRecord(null, faq),
    attestedRecord(jsonLd),
    attestedRecord({
      ...jsonLd,
      url: "https://synthetic-shop.example.test/other",
    }, faq),
    attestedRecord({ ...jsonLd, mainEntity: [] }, faq),
    attestedRecord({
      ...jsonLd,
      mainEntity: [...jsonLd.mainEntity, ...jsonLd.mainEntity],
    }, faq),
    attestedRecord({
      ...jsonLd,
      "@context": "https://unknown.example.test/context",
    }, faq),
    attestedRecord(jsonLd, {
      ...faq,
      sourceUrl: "https://chatgpt.com/example",
    }),
    {
      ...notVerified,
      record: {
        ...notVerified.record,
        provenance: { ...notVerified.record.provenance, unknown: true },
      },
    },
  ];

  for (const input of sources) {
    assertEquals(auditLocalEvidence(input, attestedAt).faqComparison, {
      status: "unknown",
      provenance: { basis: null, source: null, timestamp: null, unknown: true },
    });
  }
});

Deno.test("FAQ uses the existing authorized audit route and rejects external inputs", async () => {
  const app = new Hono<AppEnv>();
  configureHttp(app, new Set());
  app.use("*", async (c, next) => {
    const actor = c.req.header("X-Synthetic-Actor");
    c.set(
      "supabaseContext",
      (actor ? { userClaims: { id: actor } } : {}) as SupabaseRequestContext,
    );
    await next();
  });
  const calls: JsonObject[] = [];
  registerLocalEvidenceRoutes(app, {
    tariff: null,
    jobsEnabled: false,
    repository: () => ({
      rpc: <T>(name: string, params: JsonObject) => {
        calls.push({ name, ...params });
        if (params.p_store_id !== storeId) {
          return Promise.reject(new Error("STORE_ACCESS_DENIED"));
        }
        return Promise.resolve({
          ...attestedRecord(jsonLd, faq),
          canEdit: true,
        } as T);
      },
    }),
  });
  const put = (input: JsonObject, actor?: string, store = storeId) =>
    app.request(`/meo-api/v1/stores/${store}/local-audit`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": actorId,
        ...(actor ? { "X-Synthetic-Actor": actor } : {}),
      },
      body: JSON.stringify(input),
    });
  const input = {
    attested: true,
    expectedRevision: null,
    verifySettings: false,
    nap: {},
    jsonLd,
    faq,
  };
  assertEquals((await put(input)).status, 401);
  assertEquals((await put({ ...input, attested: false }, actorId)).status, 400);
  for (
    const external of [
      "https://maps.google.com/place/foo",
      "https://owner.example.test@chatgpt.com/example",
      "https://perplexity.ai/example",
      `${sourceUrl}?redirect=third-party`,
    ]
  ) {
    assertEquals(
      (await put({ ...input, faq: { ...faq, sourceUrl: external } }, actorId))
        .status,
      400,
    );
  }
  assertEquals(
    (await put({ ...input, faq: { ...faq, timestamp: attestedAt } }, actorId))
      .status,
    400,
  );
  assertEquals(calls, []);
  assertEquals((await put(input, actorId, otherStore)).status, 403);
  assertEquals(calls[0]?.p_store_id, otherStore);
  const result = await put(input, actorId);
  assertEquals(result.status, 200);
  assertEquals((await result.json()).data.faqComparison.status, "match");
  assertEquals(calls[1]?.name, "internal_meo_local_audit_faq_save");
  assertEquals(calls[1]?.p_faq, faq);
  assertEquals(calls[1]?.p_actor_id, actorId);
});
