import {
  deepStrictEqual as assertEquals,
  ok as assert,
} from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

import { verifyLocalAuditRecord } from "./verify-local-audit-record";

type RecordBody = Record<string, unknown>;
type ErrorBody = { error: { code: string } };
type Location = { id: string; status: string; provenance: { source: string } };
type TokenIssue = { data: { token: { id: string }; secret: string | null } };

const comparisonCopy = {
  en: {
    email: "Email address",
    password: "Password",
    signIn: "Sign in",
    compare: "Compare stores",
    title: "Store comparison",
    download: "Download this page’s metrics as CSV",
  },
  ja: {
    email: "メールアドレス",
    password: "パスワード",
    signIn: "ログイン",
    compare: "店舗を比較",
    title: "店舗比較",
    download: "このページの集計CSVをダウンロード",
  },
};

async function signInToComparison(
  page: Page,
  email: string,
  password: string,
  locale: keyof typeof comparisonCopy,
) {
  const token = process.env.KUCHITORU_INTEGRATION_TURNSTILE_TOKEN;
  assert(token, "Use the repository local integration harness.");
  const copy = comparisonCopy[locale];
  await page.addInitScript((language) => {
    localStorage.setItem("kuchitoru.locale", language);
  }, locale);
  await page.route(
    "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    (route) =>
      route.fulfill({
        body:
          `window.turnstile={render:(_container,options)=>{queueMicrotask(()=>options.callback(${
            JSON.stringify(token)
          }));return'integration-turnstile'},remove:()=>{}}`,
        contentType: "application/javascript",
      }),
  );
  await page.goto("/dashboard/compare");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("button", { name: copy.download })).toHaveCount(
    0,
  );
  await page.getByLabel(copy.email).fill(email);
  await page.getByLabel(copy.password, { exact: true }).fill(password);
  await page.getByRole("button", { name: copy.signIn, exact: true }).click();
  await page.getByRole("link", { name: copy.compare, exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard\/compare$/);
  await expect(page.getByRole("heading", { name: copy.title })).toBeVisible();
}

async function downloadComparison(
  page: Page,
  locale: keyof typeof comparisonCopy,
) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: comparisonCopy[locale].download }).click(),
  ]);
  expect(file.suggestedFilename()).toBe("kuchitoru-store-comparison.csv");
  const csv = await readFile(await file.path(), "utf8");
  const [header, ...rows] = csv.trimEnd().split("\r\n");
  expect(header).toBe(
    "\uFEFFretrieved_at_utc,group_id,store_id,store_name,consented_responses,rated_responses,average_rating_out_of_5",
  );
  // Synthetic store names used here contain no CSV separators.
  return new Map(rows.map((row) => {
    const [timestamp, group, id, ...metrics] = row.split(",");
    expect(timestamp).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    expect(group).toBe("");
    return [id, metrics];
  }));
}

test("real developer REST invocation through the isolated Supabase gateway", async ({ page: ownerPage, browser }) => {
  const url = new URL(process.env.KUCHITORU_INTEGRATION_API_URL ?? "");
  const publishableKey = process.env.KUCHITORU_INTEGRATION_PUBLISHABLE_KEY;
  const localServiceKey = process.env.KUCHITORU_INTEGRATION_SECRET_KEY;
  const turnstile = process.env.KUCHITORU_INTEGRATION_DEVELOPER_TURNSTILE_TOKENS
    ?.split(",");
  assert(
    url.origin === url.href.slice(0, -1) && url.protocol === "http:" &&
      ["127.0.0.1", "localhost"].includes(url.hostname),
    "Use a disposable loopback Supabase origin.",
  );
  assert(
    publishableKey && localServiceKey && turnstile?.length === 3,
    "Use the repository local integration harness.",
  );

  const gatewayKey = publishableKey;
  const responses = turnstile;

  async function request<T>(path: string, expected: number | number[], opts: {
    method?: string;
    bearer?: string;
    payload?: RecordBody;
    key?: string;
    apiKey?: boolean;
    interviewToken?: string;
  } = {}): Promise<T> {
    const response = await fetch(new URL(path, url), {
      method: opts.method ?? "GET",
      headers: {
        ...(path.startsWith("/functions/v1/public-interview/")
          ? { Origin: "http://127.0.0.1:4174" }
          : {}),
        ...(opts.apiKey === false ? {} : { apikey: gatewayKey }),
        ...(opts.interviewToken
          ? { "X-Interview-Token": opts.interviewToken }
          : {}),
        ...(opts.bearer ? { Authorization: `Bearer ${opts.bearer}` } : {}),
        ...(opts.key ? { "Idempotency-Key": opts.key } : {}),
        ...(opts.payload ? { "Content-Type": "application/json" } : {}),
      },
      ...(opts.payload ? { body: JSON.stringify(opts.payload) } : {}),
      redirect: "error",
    });
    const payload = await response.json();
    assert(
      (Array.isArray(expected) ? expected : [expected]).includes(
        response.status,
      ),
      `${opts.method ?? "GET"} ${path} status (${
        payload?.error?.code ?? payload?.code ?? "response"
      })`,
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
  const email = `developer-api-${nonce}@example.test`;
  const password = `Local!${crypto.randomUUID()}aA0`;
  const adminClient = createClient(url.origin, localServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: synthetic, error } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert(
    !error && synthetic.user,
    "Could not create the confirmed synthetic user.",
  );
  try {
    const account = await request<{ access_token: string }>(
      "/auth/v1/token?grant_type=password",
      200,
      {
        method: "POST",
        payload: { email, password },
      },
    );
    const owner = account.access_token;
    assert(owner, "Could not sign in the confirmed synthetic user.");

    const ownerBase = "/functions/v1/owner-api/v2";
    const admin = `${ownerBase}/developer-tokens`;
    const base = "/functions/v1/developer-api/v1";
    const stores: { id: string; public_slug: string }[] = [];
    const ownedWebsite = `https://owned-${nonce}.example`;
    for (let index = 0; index < 3; index += 1) {
      const location = await request<
        { data: { id: string; public_slug: string } }
      >(
        `${ownerBase}/stores`,
        200,
        {
          method: "POST",
          bearer: owner,
          key: crypto.randomUUID(),
          payload: {
            name: `Synthetic location ${index}`,
            websiteUrl: ownedWebsite,
            googleReviewUrl:
              "https://search.google.com/local/writereview?placeid=SyntheticFixture",
          },
        },
      );
      stores.push(location.data);
    }

    const firstTwo = stores.slice(0, 2).map(({ id }) => id).sort();
    const [first, second] = firstTwo;
    const ungranted = stores[2]?.id;
    const firstStore = stores.find(({ id }) => id === first);
    assert(first && second && ungranted && firstStore);
    await verifyLocalAuditRecord(request, owner, ungranted);
    const firstSlug = firstStore.public_slug;
    const createKey = crypto.randomUUID();
    const issue = {
      label: "Synthetic REST token",
      locationIds: firstTwo,
      scopes: [
        "locations:read",
        "proposals:read",
        "proposals:write",
        "feedback:read",
        "rankings:read",
        "audit:read",
        "history:read",
        "drafts:write",
      ],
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

    const listed = await request<{ data: { tokens: RecordBody[] } }>(
      admin,
      200,
      {
        bearer: owner,
      },
    );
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
    assertEquals(page.data.map(({ id }) => id), [first]);
    assertEquals(page.data[0]?.provenance.source, "location_registry");
    assertEquals(Object.keys(page.data[0] ?? {}).sort(), [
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
    assertEquals(next.data.map(({ id }) => id), [second]);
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
      payload: { locationId: first, kind: "location_status" },
    });
    assertEquals(missingScope.error.code, "FORBIDDEN");
    const locationPath = `${base}/locations/${first}`;
    const secondPath = `${base}/locations/${second}`;
    const before = await request<{ data: unknown[]; nextCursor: null }>(
      `${locationPath}/rankings`,
      200,
      { bearer: secret },
    );
    assertEquals(before, { data: [], nextCursor: null });
    const evidencePath = `${ownerBase}/stores/${first}/developer-evidence`;
    const observedAt = new Date(Date.now() - 60_000).toISOString();
    const ownerMutation = { method: "POST", bearer: owner };
    const recordEvidence = (payload: RecordBody, status = 201) =>
      request<{ data: { id: string } }>(evidencePath, status, {
        ...ownerMutation,
        key: crypto.randomUUID(),
        payload,
      });
    const websiteCheck = {
      kind: "owned_website",
      observedAt,
      metric: "hours",
      state: "missing",
      firstParty: true,
    };
    await recordEvidence({
      ...websiteCheck,
      sourceUrl: "https://www.google.com/maps/example",
    }, 422);
    await recordEvidence({
      ...websiteCheck,
      sourceUrl: "https://unrelated.example/check",
    }, 422);
    await recordEvidence({
      ...websiteCheck,
      sourceUrl: `${ownedWebsite}/hours`,
    }, 201);
    const contact = await recordEvidence({
      ...websiteCheck,
      metric: "contact",
      state: "present",
      sourceUrl: `${ownedWebsite}/contact`,
    });
    await recordEvidence({ kind: "owned_profile" });
    const rank = await recordEvidence({
      kind: "manual_first_party",
      observedAt,
      keyword: "coffee",
      rank: 2,
      firstParty: true,
      sourceUrl: `${ownedWebsite}/observations/1`,
    });
    await recordEvidence({
      kind: "manual_first_party",
      observedAt,
      keyword: "tea",
      rank: null,
      firstParty: true,
      sourceUrl: `${ownedWebsite}/observations/2`,
    });
    const ownerRead = await request<{ data: RecordBody[] }>(evidencePath, 200, {
      bearer: owner,
    });
    assert(ownerRead.data.some((entry) => entry.id === rank.data.id));
    const rankings = await request<
      {
        data: { rank: number | null; unknown: boolean; provenance: string }[];
        nextCursor: null;
      }
    >(
      `${locationPath}/rankings`,
      200,
      { bearer: secret },
    );
    assertEquals(rankings.data.map((record) => record.rank).sort(), [2, null]);
    assert(
      rankings.data.every((record) => record.provenance === "first_party"),
    );
    assert(
      rankings.data.some((record) => record.rank === null && record.unknown),
    );
    const audit = await request<
      { data: { checks: { metric: string; state: string }[] } }
    >(`${locationPath}/audit`, 200, { bearer: secret });
    assert(
      audit.data.checks.some(({ metric, state }) =>
        metric === "accessibility" && state === "unknown"
      ),
    );
    const diagnosisPath = `${evidencePath}/diagnosis`;
    await request(diagnosisPath, 401, { bearer: secret });
    const readDiagnosis = () =>
      request<{ data: { audit: RecordBody; feedbackAnalysis: RecordBody } }>(
        diagnosisPath,
        200,
        { bearer: owner },
      );
    function withoutEvaluationTime(data: RecordBody): RecordBody {
      const result = { ...data };
      delete result.timestamp;
      delete result.updatedAt;
      return result;
    }
    assertEquals(
      withoutEvaluationTime((await readDiagnosis()).data.audit),
      withoutEvaluationTime(audit.data),
    );
    const improvements = await request<{ data: { title: string }[] }>(
      `${locationPath}/improvements`,
      200,
      { bearer: secret },
    );
    assert(
      improvements.data.some(({ title }) => title === "Add opening hours"),
    );

    await request(`${ownerBase}/stores/${first}/publish`, 200, {
      ...ownerMutation,
      key: crypto.randomUUID(),
      payload: {},
    });
    type Question = {
      id: string;
      type: string;
      role?: string;
      required: boolean;
      options?: { value: string }[];
    };
    const publicPath = "/functions/v1/public-interview";
    async function survey(
      rating: number,
      words: string,
      share: boolean,
      reviewParticipation = false,
    ) {
      const responseToken = responses.shift();
      assert(responseToken, "Missing single-use synthetic Turnstile token.");
      const session = await request<
        {
          data: {
            sessionId: string;
            sessionToken: string;
            surveyRevision: number;
            surveyConfig: { questions: Question[] };
          };
        }
      >(
        `${publicPath}/sessions`,
        201,
        {
          method: "POST",
          key: crypto.randomUUID(),
          payload: {
            publicSlug: firstSlug,
            locale: "en",
            turnstileToken: responseToken,
          },
        },
      );
      const questions = session.data.surveyConfig.questions;
      const written = questions.find((question) =>
        question.type === "long_text"
      ) ?? questions.find((question) => question.type === "short_text");
      assert(written, "Fixture needs a written response field.");
      const answers = Object.fromEntries(questions.flatMap((question) => {
        if (
          !question.required && question.id !== written.id &&
          question.role !== "rating"
        ) return [];
        const value = question.type === "rating_5"
          ? rating
          : question.type === "short_text" || question.type === "long_text"
          ? question.id === written.id ? words : "Private unselected answer"
          : question.type === "single_choice"
          ? question.options?.[0]?.value
          : [question.options?.[0]?.value];
        return [[question.id, { type: question.type, value }]];
      }));
      return await request<
        {
          data: {
            withdrawalReceipt?: string;
            reviewWithdrawalReceipt?: string;
          };
        }
      >(
        `${publicPath}/sessions/${session.data.sessionId}/turns`,
        200,
        {
          method: "POST",
          interviewToken: session.data.sessionToken,
          key: crypto.randomUUID(),
          payload: {
            kind: "survey",
            surveyRevision: session.data.surveyRevision,
            answers,
            ...(share
              ? {
                developerConsent: {
                  version: 1,
                  allow: true,
                  questionId: written.id,
                  reviewParticipation,
                },
              }
              : {}),
          },
        },
      );
    }
    assertEquals(
      (await survey(1, "Private feedback", false)).data.withdrawalReceipt,
      undefined,
    );
    const words = "The visit felt calm.  I appreciated the clear explanation.";
    const selected = await survey(5, words, true, true);
    const withdrawable = await survey(3, "I waited a few minutes.", true);
    assert(
      selected.data.withdrawalReceipt && withdrawable.data.withdrawalReceipt,
    );
    assert(selected.data.reviewWithdrawalReceipt);
    assert(
      selected.data.reviewWithdrawalReceipt !== selected.data.withdrawalReceipt,
    );
    assertEquals(withdrawable.data.reviewWithdrawalReceipt, undefined);
    const listFeedback = (suffix = "") =>
      request<
        {
          data: {
            id: string;
            text: string;
            rating: number;
            provenance: string;
            reviewParticipation: boolean;
          }[];
          nextCursor: string | null;
        }
      >(
        `${locationPath}/feedback${suffix}`,
        200,
        { bearer: secret },
      );
    const feedback = await listFeedback("?limit=1");
    assert(feedback.nextCursor);
    const feedbackNext = await listFeedback(
      `?limit=1&cursor=${encodeURIComponent(feedback.nextCursor)}`,
    );
    assertEquals(feedbackNext.nextCursor, null);
    await request(
      `${secondPath}/feedback?cursor=${
        encodeURIComponent(feedback.nextCursor)
      }`,
      422,
      { bearer: secret },
    );
    const list = [...feedback.data, ...feedbackNext.data];
    assertEquals(list.map((record) => record.rating).sort(), [3, 5]);
    assert(list.every((record) => record.provenance === "first_party"));
    const consented = list.find((record) => record.text === words);
    assert(consented);
    assertEquals(consented.reviewParticipation, true);
    const analysis = () =>
      request<
        {
          data: {
            feedbackCount: number;
            ratedCount: number;
            averageRating: number;
          };
        }
      >(
        `${locationPath}/feedback/analysis`,
        200,
        { bearer: secret },
      );
    assertEquals((await analysis()).data.averageRating, 4);
    assertEquals((await analysis()).data.feedbackCount, 2);
    const consentedDiagnosis = (await readDiagnosis()).data;
    assertEquals(
      withoutEvaluationTime(consentedDiagnosis.feedbackAnalysis),
      withoutEvaluationTime((await analysis()).data),
    );
    assert(!JSON.stringify(consentedDiagnosis).includes(words));

    const ref = (id: string) => ({ id, source: "first_party" });
    const draft = (
      path: string,
      payload: RecordBody,
      status: number,
      key = crypto.randomUUID() as string,
    ) =>
      request<{ data: { id: string; text: string } }>(
        `${path}/drafts`,
        status,
        { method: "POST", bearer: secret, key, payload },
      );
    const review = {
      type: "review",
      visitorParticipating: true,
      visitorText: words,
      evidence: [ref(consented.id)],
    };
    await draft(secondPath, review, 422);
    await draft(
      locationPath,
      { ...review, visitorText: words + " Invented." },
      422,
    );
    await draft(locationPath, {
      ...review,
      evidence: [{ id: consented.id, source: "gbp" }],
    }, 422);
    const reviewKey = "review:" + crypto.randomUUID();
    const quotation = await draft(locationPath, review, 201, reviewKey);
    assertEquals(quotation.data.text, words);
    assertEquals(
      (await draft(locationPath, review, 201, reviewKey)).data.id,
      quotation.data.id,
    );
    const reply = await draft(locationPath, {
      type: "review_reply",
      evidence: [ref(consented.id)],
    }, 201);
    assert(!reply.data.text.includes(words));
    const post = await draft(locationPath, {
      type: "post",
      evidence: [ref(contact.data.id)],
    }, 201);
    assert(post.data.text.includes("contact"));
    await draft(
      locationPath,
      { type: "post", evidence: [ref(consented.id)] },
      422,
    );
    const proposalPayload = {
      title: "Check contact",
      summary: "A first-party observation",
      evidence: [ref(contact.data.id)],
    };
    type ReviewProposal = { data: { id: string; status: string } };
    const proposalKey = crypto.randomUUID();
    const canonicalProposal = await request<ReviewProposal>(
      `${locationPath}/proposals`,
      201,
      {
        method: "POST",
        bearer: secret,
        key: proposalKey,
        payload: proposalPayload,
      },
    );
    await request(
      `${locationPath}/proposals/${canonicalProposal.data.id}`,
      200,
      { bearer: secret },
    );
    await request(`${secondPath}/proposals/${canonicalProposal.data.id}`, 404, {
      bearer: secret,
    });

    const reviews = `${ownerBase}/stores/${first}/developer-proposals`;
    const decision = `${reviews}/${canonicalProposal.data.id}/decision`;
    const reviewList = (location = first, bearer = owner) =>
      request<
        {
          data: {
            items: (ReviewProposal["data"] & { evidence: { id: string }[] })[];
          };
        }
      >(
        `${ownerBase}/stores/${location}/developer-proposals`,
        200,
        { bearer },
      );
    assertEquals(
      (await reviewList()).data.items[0]?.evidence[0]?.id,
      contact.data.id,
    );
    assertEquals((await reviewList(second)).data.items, []);
    await request(decision, 401, {
      method: "POST",
      bearer: secret,
      payload: { decision: "approved" },
    });
    const outcomes = await Promise.all(
      ["approved", "rejected"].map((choice) =>
        request<ReviewProposal | ErrorBody>(decision, [200, 409], {
          method: "POST",
          bearer: owner,
          payload: { decision: choice },
        })
      ),
    );
    const terminal = outcomes.find((result) => "data" in result);
    assert(terminal && "data" in terminal);
    assertEquals(
      outcomes.flatMap((result) =>
        "error" in result ? [result.error.code] : []
      ),
      ["PROPOSAL_ALREADY_DECIDED"],
    );
    assertEquals(
      (await request<ReviewProposal>(
        `${locationPath}/proposals/${canonicalProposal.data.id}`,
        200,
        { bearer: secret },
      )).data.status,
      terminal.data.status,
    );
    assertEquals(
      (await request<ReviewProposal>(`${locationPath}/proposals`, 201, {
        method: "POST",
        bearer: secret,
        key: proposalKey,
        payload: proposalPayload,
      })).data.status,
      terminal.data.status,
    );
    const consentProposal = await request<ReviewProposal>(
      `${locationPath}/proposals`,
      201,
      {
        method: "POST",
        bearer: secret,
        key: crypto.randomUUID(),
        payload: { ...proposalPayload, evidence: [ref(consented.id)] },
      },
    );
    assert(
      (await reviewList()).data.items.some(({ id }) =>
        id === consentProposal.data.id
      ),
    );
    const history = await request<{ data: RecordBody[] }>(
      `${locationPath}/history?limit=100`,
      200,
      { bearer: secret },
    );
    assert(history.data.some(({ id }) => id === quotation.data.id));
    assert(!JSON.stringify(history).includes(words));

    assertEquals(
      (await request<{ data: { withdrawn: boolean } }>(
        `${publicPath}/review-consent/withdraw`,
        200,
        {
          method: "POST",
          payload: { receipt: selected.data.reviewWithdrawalReceipt },
        },
      )).data.withdrawn,
      true,
    );
    const stillShared = (await listFeedback()).data.find(({ id }) =>
      id === consented.id
    );
    assertEquals(stillShared?.text, words);
    assertEquals(stillShared?.reviewParticipation, false);
    await draft(locationPath, review, 422, reviewKey);

    await test.step("download only consented ratings through the signed-in comparison page", async () => {
      await signInToComparison(ownerPage, email, password, "en");
      const rows = await downloadComparison(ownerPage, "en");
      assertEquals([...rows.keys()].sort(), stores.map(({ id }) => id).sort());
      assertEquals(rows.get(first)?.slice(1), ["2", "2", "4"]);
      assertEquals(rows.get(second)?.slice(1), ["0", "0", ""]);
    });
    await request(`${publicPath}/feedback-consent/withdraw`, 200, {
      method: "POST",
      payload: { receipt: selected.data.withdrawalReceipt },
    });
    await test.step("download again without reloading after a visitor withdraws consent", async () => {
      const rows = await downloadComparison(ownerPage, "en");
      assertEquals(rows.get(first)?.slice(1), ["1", "1", "3"]);
    });
    assertEquals((await listFeedback()).data.map(({ rating }) => rating), [3]);
    assertEquals((await analysis()).data.averageRating, 3);
    assertEquals(
      withoutEvaluationTime((await readDiagnosis()).data.feedbackAnalysis),
      withoutEvaluationTime((await analysis()).data),
    );
    await draft(locationPath, review, 422, reviewKey);
    assert(
      !(await reviewList()).data.items.some(({ id }) =>
        id === consentProposal.data.id
      ),
    );
    await request(`${reviews}/${consentProposal.data.id}/decision`, 404, {
      method: "POST",
      bearer: owner,
      payload: { decision: "rejected" },
    });
    await request(`${locationPath}/proposals/${consentProposal.data.id}`, 404, {
      bearer: secret,
    });

    await test.step("revoked store owner access blocks review in the same session", async () => {
      const reviewerEmail = `proposal-review-${nonce}@example.test`;
      const { data, error } = await adminClient.auth.admin.createUser({
        email: reviewerEmail,
        password,
        email_confirm: true,
      });
      const reviewer = data.user;
      assert(!error && reviewer?.email_confirmed_at);
      let reviewerPage: Page | undefined;
      try {
        const { access_token: reviewerSession } = await request<
          { access_token: string }
        >("/auth/v1/token?grant_type=password", 200, {
          method: "POST",
          payload: { email: reviewerEmail, password },
        });
        assert(reviewerSession);
        const membership =
          `/functions/v1/meo-workspace/v1/stores/${first}/resources/members`;
        await request(`${membership}/create`, 201, {
          method: "POST",
          bearer: owner,
          payload: {
            payload: { userId: reviewer.id, role: "owner", scope: "store" },
          },
        });

        const { data: reviewerStore } = await request<{ data: { id: string } }>(
          `${ownerBase}/stores`,
          200,
          {
            method: "POST",
            bearer: reviewerSession,
            key: crypto.randomUUID(),
            payload: { name: "Synthetic reviewer location" },
          },
        );
        const mobilePage = reviewerPage = await browser.newPage({
          baseURL: new URL(ownerPage.url()).origin,
          viewport: { width: 390, height: 844 },
        });
        await test.step("a mobile operator exports only the owned and granted locations", async () => {
          await signInToComparison(mobilePage, reviewerEmail, password, "ja");
          const rows = await downloadComparison(mobilePage, "ja");
          assertEquals(
            [...rows.keys()].sort(),
            [first, reviewerStore.id].sort(),
          );
        });

        const createCandidate = () =>
          request<ReviewProposal>(`${locationPath}/proposals`, 201, {
            method: "POST",
            bearer: secret,
            key: crypto.randomUUID(),
            payload: proposalPayload,
          });
        const approvalCandidate = await createCandidate();
        const untouchedProposal = await createCandidate();
        const visible = await reviewList(first, reviewerSession);
        for (const proposal of [approvalCandidate, untouchedProposal]) {
          assertEquals(proposal.data.status, "proposed");
          assertEquals(
            visible.data.items.find(({ id }) => id === proposal.data.id)
              ?.status,
            "proposed",
          );
        }
        const decided = await request<ReviewProposal>(
          `${reviews}/${approvalCandidate.data.id}/decision`,
          200,
          {
            method: "POST",
            bearer: reviewerSession,
            payload: { decision: "approved" },
          },
        );
        assertEquals(decided.data, {
          id: approvalCandidate.data.id,
          status: "approved",
        });

        const nextDecision = `${reviews}/${untouchedProposal.data.id}/decision`;
        await request(`${membership}/delete`, 200, {
          method: "POST",
          bearer: owner,
          payload: { recordId: reviewer.id, payload: { scope: "store" } },
        });
        await test.step("the next download excludes the revoked location in the same browser session", async () => {
          const rows = await downloadComparison(mobilePage, "ja");
          assertEquals([...rows.keys()], [reviewerStore.id]);
        });
        const deniedList = await request<ErrorBody>(reviews, 403, {
          bearer: reviewerSession,
        });
        assertEquals(deniedList.error.code, "FORBIDDEN");
        assert(!("data" in deniedList));
        const deniedDecision = await request<ErrorBody>(
          nextDecision,
          403,
          {
            method: "POST",
            bearer: reviewerSession,
            payload: { decision: "rejected" },
          },
        );
        assertEquals(deniedDecision.error.code, "FORBIDDEN");
        assert(!("data" in deniedDecision));
        const stillSignedIn = await request<{ id: string }>(
          "/auth/v1/user",
          200,
          {
            bearer: reviewerSession,
          },
        );
        assertEquals(stillSignedIn.id, reviewer.id);

        const afterRevocation = await reviewList();
        assertEquals(
          afterRevocation.data.items.find(({ id }) =>
            id === untouchedProposal.data.id
          )?.status,
          "proposed",
        );
        assertEquals(
          afterRevocation.data.items.find(({ id }) =>
            id === approvalCandidate.data.id
          )?.status,
          "approved",
        );
        const ownerDecision = await request<ReviewProposal>(nextDecision, 200, {
          method: "POST",
          bearer: owner,
          payload: { decision: "rejected" },
        });
        assertEquals(ownerDecision.data, {
          id: untouchedProposal.data.id,
          status: "rejected",
        });
      } finally {
        await reviewerPage?.close();
        await adminClient.auth.admin.deleteUser(reviewer.id);
      }
    });

    const mutationKey = crypto.randomUUID();
    const proposalInput = {
      locationId: first,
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
        payload: { kind: "verify_location_status", locationId: first },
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
      payload: { ...proposalInput, locationId: second },
    });
    assertEquals(conflict.error.code, "IDEMPOTENCY_CONFLICT");
    const reportIssue = await request<TokenIssue>(admin, 201, {
      method: "POST",
      bearer: owner,
      key: crypto.randomUUID(),
      payload: {
        label: "Synthetic report token",
        locationIds: [first],
        scopes: ["reports:write"],
      },
    });
    const reportToken = reportIssue.data.secret;
    assert(reportToken);
    const canonicalReportRequest = {
      method: "POST",
      bearer: reportToken,
      key: crypto.randomUUID(),
      payload: proposalPayload,
    };
    const canonicalReport = await request<{ data: { id: string } }>(
      `${locationPath}/reports`,
      201,
      canonicalReportRequest,
    );
    assertEquals(
      await request(`${locationPath}/reports`, 201, canonicalReportRequest),
      canonicalReport,
    );
    const additionalReport = await request<{ data: { id: string } }>(
      `${locationPath}/reports`,
      201,
      {
        ...canonicalReportRequest,
        key: crypto.randomUUID(),
      },
    );
    assert(
      canonicalReport.data.id !== additionalReport.data.id,
      "Each recorded report must have its own ID.",
    );
    assert(canonicalReport.data.id !== canonicalProposal.data.id);
    const reportRequest = {
      method: "POST",
      bearer: reportToken,
      key: crypto.randomUUID(),
      payload: { locationId: first, kind: "location_status" },
    };
    const report = await request<
      { data: { location: Location; kind: string } }
    >(
      `${base}/reports`,
      200,
      reportRequest,
    );
    assertEquals(report.data.kind, "location_status");
    assertEquals(report.data.location.id, first);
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
  } finally {
    await adminClient.auth.admin.deleteUser(synthetic.user.id);
  }
});
