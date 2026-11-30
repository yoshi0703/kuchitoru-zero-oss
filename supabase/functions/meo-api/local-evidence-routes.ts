import type { Context, Hono } from "hono";
import {
  appError,
  readJsonObject,
  requestHashes,
  requireMutationKey,
  success,
} from "../_shared/http.ts";
import {
  auditLocalEvidence,
  parseAuditInputs,
} from "../_shared/local-evidence/audit.ts";
import {
  GRID_DEPTH,
  GRID_SOURCE,
  GRID_ZOOM,
  gridQuote,
  type GridTariff,
  parseGridBudget,
  planGrid,
} from "../_shared/local-evidence/geo-grid.ts";
import type { AppEnv, JsonObject } from "../_shared/types.ts";

const BASE = "/meo-api/v1/stores/:storeId";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type EvidenceRpc = {
  rpc<T = unknown>(name: string, params: JsonObject): Promise<T>;
};

export type LocalEvidenceDependencies = {
  repository: (c: Context<AppEnv>) => EvidenceRpc;
  tariff: GridTariff | null;
  jobsEnabled: boolean;
  now?: () => number;
};

function ownerSessionId(c: Context<AppEnv>) {
  const claims = c.var.supabaseContext.jwtClaims;
  const sessionId = claims?.session_id;
  return claims?.role === "authenticated" && claims.is_anonymous !== true &&
      typeof sessionId === "string" && UUID.test(sessionId)
    ? sessionId
    : null;
}

type GridBudget = {
  dailyUsdMicros: number | null;
  reservedUsdMicros: number;
  reservedPoints: number;
  dailyPointLimit: number;
  canSet: boolean;
};

type GridAccess = {
  targetPlaceId: string | null;
  canSubmit: boolean;
  ownerProvider: boolean;
  connected: boolean;
};

function specification(spec: Omit<ReturnType<typeof planGrid>, "points">) {
  return {
    ...spec,
    source: GRID_SOURCE,
    depth: GRID_DEPTH,
    zoom: GRID_ZOOM,
    language: "ja",
    device: "desktop",
  };
}

function storeScope(c: Context<AppEnv>) {
  const actor = c.var.supabaseContext.userClaims?.id;
  if (!actor) throw appError("UNAUTHORIZED", "ログインが必要です。", 401);
  const storeId = c.req.param("storeId");
  if (!storeId || !UUID.test(storeId)) {
    throw appError("INVALID_STORE_ID", "店舗を確認してください。", 400);
  }
  return { p_actor_id: actor, p_store_id: storeId };
}

const databaseErrors: Record<string, [number, string]> = {
  FEATURE_HIDDEN: [404, "この機能はまだ公開されていません。"],
  FEATURE_PAUSED: [503, "ただいま一時停止しています。"],
  FEATURE_NOT_RELEASED: [425, "公開日までお待ちください。"],
  FEATURE_EXECUTION_MODE_MISMATCH: [409, "自動計測が無効です。"],
  DATAFORSEO_CONNECTION_REQUIRED: [409, "先にDataForSEOを接続してください。"],
  STORE_ACCESS_DENIED: [403, "店舗へのアクセス権がありません。"],
  GRID_OWNER_REQUIRED: [403, "自動計測は店舗の所有者が開始できます。"],
  GRID_WORKER_DISABLED: [409, "計測ワーカーが無効です。"],
  GRID_EXECUTION_DISABLED: [409, "順位計測は現在利用できません。"],
  GRID_TARGET_REQUIRED: [409, "店舗設定にGoogle Place IDを登録してください。"],
  GRID_TARIFF_UNAVAILABLE: [
    409,
    "運用者が料金を設定するまで計測は開始できません。",
  ],
  GRID_QUOTE_CHANGED: [
    409,
    "料金または店舗情報が変わりました。プレビューを更新してください。",
  ],
  AUDIT_SESSION_REQUIRED: [
    401,
    "有効な所有者セッションで再ログインしてください。",
  ],
  AUDIT_EXECUTOR_REQUIRED: [403, "監査は店舗の所有者が実行できます。"],
  AUDIT_SOURCE_CHANGED: [
    409,
    "監査の証跡が更新されました。再読み込みしてください。",
  ],
  INVALID_AUDIT_COMPLETION: [400, "監査の実行内容を確認してください。"],
  AUDIT_SETTINGS_CHANGED: [409, "店舗設定が変わりました。再確認してください。"],
  AUDIT_OWNER_REQUIRED: [403, "監査の入力は店舗の所有者が保存できます。"],
  AUDIT_REVISION_CONFLICT: [
    409,
    "監査の入力が更新されました。再読み込みしてください。",
  ],
  AUDIT_ATTESTATION_REQUIRED: [400, "入力データの出所を確認してください。"],
  INVALID_AUDIT_INPUTS: [400, "監査の入力を確認してください。"],
  INVALID_GRID_BUDGET: [400, "店舗の日次予算を確認してください。"],
  GRID_BUDGET_REQUIRED: [409, "店舗の日次予算を設定してください。"],
  GRID_BUDGET_LIMIT: [429, "店舗の日次予算の上限に達します。"],
  GRID_BUDGET_BELOW_RESERVED: [
    409,
    "本日の予約済み金額以上を設定してください。",
  ],
  INVALID_GRID_COMPETITOR: [400, "競合店の Place ID を確認してください。"],
  GRID_ALREADY_RUNNING: [409, "この店舗のグリッド計測は処理中です。"],
  GRID_DAILY_LIMIT: [429, "本日のグリッド計測上限に達しました。"],
  GRID_NOT_FOUND: [404, "グリッド計測が見つかりません。"],
  INVALID_GRID_SCHEDULE: [400, "頻度、有効期限、上限回数を確認してください。"],
  GRID_SCHEDULE_CONSENT_REQUIRED: [400, "定期計測の事前承認が必要です。"],
  GRID_SCHEDULE_ALREADY_ENABLED: [
    409,
    "有効な定期計測を停止してから変更してください。",
  ],
  GRID_SCHEDULE_NOT_FOUND: [404, "定期計測が見つかりません。"],
};

export function registerLocalEvidenceRoutes(
  app: Hono<AppEnv>,
  deps: LocalEvidenceDependencies,
) {
  async function run<T>(c: Context<AppEnv>, name: string, params: JsonObject) {
    try {
      return await deps.repository(c).rpc<T>(name, {
        ...storeScope(c),
        ...params,
      });
    } catch (error) {
      if (
        error instanceof Error && Object.hasOwn(databaseErrors, error.message)
      ) {
        const [status, message] = databaseErrors[error.message]!;
        throw appError(error.message, message, status);
      }
      throw error;
    }
  }

  async function preview(
    c: Context<AppEnv>,
    plan: ReturnType<typeof planGrid>,
  ) {
    const access = await run<GridAccess>(c, "internal_meo_geo_grid_access", {});
    if (
      plan.competitorPlaceId && plan.competitorPlaceId === access.targetPlaceId
    ) {
      throw appError(
        "INVALID_GRID_COMPETITOR",
        "店舗と競合店に異なる Place ID を指定してください。",
        400,
      );
    }
    const quote = deps.tariff && access.targetPlaceId
      ? await gridQuote(plan, access.targetPlaceId, deps.tariff)
      : null;
    const blockedReason = !access.canSubmit
      ? "GRID_OWNER_REQUIRED"
      : !access.ownerProvider
      ? "FEATURE_EXECUTION_MODE_MISMATCH"
      : !deps.jobsEnabled
      ? "GRID_WORKER_DISABLED"
      : !access.targetPlaceId
      ? "GRID_TARGET_REQUIRED"
      : !deps.tariff
      ? "GRID_TARIFF_UNAVAILABLE"
      : !access.connected
      ? "DATAFORSEO_CONNECTION_REQUIRED"
      : null;
    return { access, quote, blockedReason };
  }

  app.post(`${BASE}/rank/grids/preview`, async (c) => {
    const plan = planGrid(await readJsonObject(c, 2_048));
    const { access, quote, blockedReason } = await preview(c, plan);
    const budget = await run<GridBudget>(
      c,
      "internal_meo_geo_grid_get_budget",
      {},
    );
    const overLimit = budget.dailyUsdMicros === null
      ? "GRID_BUDGET_REQUIRED"
      : budget.reservedPoints + plan.points.length > budget.dailyPointLimit
      ? "GRID_DAILY_LIMIT"
      : quote &&
          budget.reservedUsdMicros + quote.totalUsdMicros >
            budget.dailyUsdMicros
      ? "GRID_BUDGET_LIMIT"
      : null;
    return success(c, {
      plan,
      source: GRID_SOURCE,
      depth: GRID_DEPTH,
      targetPlaceId: access.targetPlaceId,
      taskCount: plan.points.length,
      tariff: deps.tariff
        ? {
          ...deps.tariff,
          source: "operator",
          currency: "USD",
          totalUsdMicros: deps.tariff.usdMicros * plan.points.length,
        }
        : null,
      quote: quote && { quoteId: quote.quoteId },
      blockedReason: blockedReason ?? overLimit,
    });
  });

  app.post(`${BASE}/rank/grids`, async (c) => {
    const key = requireMutationKey(c);
    const body = await readJsonObject(c, 2_048);
    const plan = planGrid(body);
    if (
      typeof body.quoteId !== "string" || !/^[a-f0-9]{64}$/.test(body.quoteId)
    ) {
      throw appError(
        "GRID_QUOTE_REQUIRED",
        "計測プレビューを確認してください。",
        400,
      );
    }
    const { points, ...spec } = plan;
    const { access, quote } = await preview(c, plan);
    const hashes = await requestHashes(key, c.req.method, c.req.path, {
      ...spec,
      quoteId: body.quoteId,
    });
    return success(
      c,
      await run(c, "internal_meo_geo_grid_enqueue", {
        p_key_hash: hashes.keyHash,
        p_request_hash: hashes.requestHash,
        p_spec: specification(spec),
        p_points: points,
        p_target_place_id: access.targetPlaceId,
        p_quote: body.quoteId,
        p_current_quote: quote?.quoteId ?? null,
        p_task_usd_micros: deps.tariff?.usdMicros ?? null,
        p_tariff_reference: deps.tariff?.reference ?? null,
        p_worker_enabled: deps.jobsEnabled,
      }),
      202,
    );
  });

  app.get(
    `${BASE}/rank/grids`,
    async (c) => success(c, await run(c, "internal_meo_geo_grid_list", {})),
  );
  app.get(
    `${BASE}/rank/grids/budget`,
    async (c) =>
      success(c, await run(c, "internal_meo_geo_grid_get_budget", {})),
  );
  app.put(`${BASE}/rank/grids/budget`, async (c) => {
    requireMutationKey(c);
    const body = await readJsonObject(c, 512);
    return success(
      c,
      await run(c, "internal_meo_geo_grid_set_budget", {
        p_daily_usd_micros: parseGridBudget(body.dailyUsd),
      }),
    );
  });
  app.get(
    `${BASE}/rank/grids/schedule`,
    async (c) =>
      success(c, await run(c, "internal_meo_geo_grid_schedule_get", {})),
  );
  app.post(`${BASE}/rank/grids/schedule`, async (c) => {
    const key = requireMutationKey(c);
    const body = await readJsonObject(c, 4_096);
    if (body.authorized !== true) {
      throw appError(
        "GRID_SCHEDULE_CONSENT_REQUIRED",
        "定期計測の事前承認が必要です。",
        400,
      );
    }
    const { frequency, expiresAt, maxRuns, quoteId } = body;
    if (
      (frequency !== "daily" && frequency !== "weekly") ||
      typeof expiresAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(expiresAt) ||
      !Number.isFinite(Date.parse(expiresAt)) ||
      new Date(expiresAt).toISOString() !== expiresAt ||
      typeof maxRuns !== "number" || !Number.isInteger(maxRuns) ||
      maxRuns < 1 || maxRuns > 30
    ) {
      throw appError(
        "INVALID_GRID_SCHEDULE",
        "定期計測の条件を確認してください。",
        400,
      );
    }
    if (typeof quoteId !== "string" || !/^[a-f0-9]{64}$/.test(quoteId)) {
      throw appError(
        "GRID_QUOTE_REQUIRED",
        "計測プレビューを確認してください。",
        400,
      );
    }

    const plan = planGrid(body);
    const { points, ...spec } = plan;
    const { access, quote } = await preview(c, plan);
    const hashes = await requestHashes(key, c.req.method, c.req.path, {
      ...spec,
      quoteId,
      frequency,
      expiresAt,
      maxRuns,
      authorized: true,
    });
    return success(
      c,
      await run(c, "internal_meo_geo_grid_schedule_enable", {
        p_key_hash: hashes.keyHash,
        p_request_hash: hashes.requestHash,
        p_spec: specification(spec),
        p_points: points,
        p_target_place_id: access.targetPlaceId,
        p_quote: quoteId,
        p_current_quote: quote?.quoteId ?? null,
        p_task_usd_micros: deps.tariff?.usdMicros ?? null,
        p_tariff_reference: deps.tariff?.reference ?? null,
        p_worker_enabled: deps.jobsEnabled,
        p_frequency: frequency,
        p_expires_at: expiresAt,
        p_max_runs: maxRuns,
        p_authorized: true,
      }),
      201,
    );
  });
  app.delete(`${BASE}/rank/grids/schedule/:scheduleId`, async (c) => {
    requireMutationKey(c);
    const scheduleId = c.req.param("scheduleId");
    if (!UUID.test(scheduleId)) {
      throw appError(
        "GRID_SCHEDULE_NOT_FOUND",
        "定期計測が見つかりません。",
        404,
      );
    }
    return success(
      c,
      await run(c, "internal_meo_geo_grid_schedule_disable", {
        p_schedule_id: scheduleId,
      }),
    );
  });
  app.get(`${BASE}/rank/grids/:runId`, async (c) => {
    const runId = c.req.param("runId");
    if (!runId || !UUID.test(runId)) {
      throw appError("INVALID_GRID_RUN", "計測IDを確認してください。", 400);
    }
    return success(
      c,
      await run(c, "internal_meo_geo_grid_detail", { p_run_id: runId }),
    );
  });
  app.get(`${BASE}/local-audit`, async (c) => {
    c.header("Cache-Control", "no-store");
    const input = await run<JsonObject>(
      c,
      "internal_meo_local_audit_faq_inputs",
      {},
    );
    const audit = auditLocalEvidence(
      input,
      new Date((deps.now ?? Date.now)()).toISOString(),
    );
    const sessionId = ownerSessionId(c);
    const completion = audit.editor?.revision && sessionId
      ? await run(c, "internal_meo_local_audit_completion", {
        p_session_id: sessionId,
        p_record: input.record,
      })
      : null;
    return success(c, { ...audit, completion });
  });

  app.post(`${BASE}/local-audit/completion`, async (c) => {
    c.header("Cache-Control", "no-store");
    requireMutationKey(c);
    const sessionId = ownerSessionId(c);
    if (!sessionId) {
      throw appError(
        "AUDIT_SESSION_REQUIRED",
        databaseErrors.AUDIT_SESSION_REQUIRED![1],
        401,
      );
    }
    const body = await readJsonObject(c, 512);
    if (
      body.confirmed !== true || typeof body.sourceVersion !== "string" ||
      !/^[a-f0-9]{64}$/.test(body.sourceVersion) ||
      Object.keys(body).some((key) =>
        key !== "confirmed" && key !== "sourceVersion"
      )
    ) {
      throw appError(
        "INVALID_AUDIT_COMPLETION",
        databaseErrors.INVALID_AUDIT_COMPLETION![1],
        400,
      );
    }

    const input = await run<JsonObject>(
      c,
      "internal_meo_local_audit_faq_inputs",
      {},
    );
    const audit = auditLocalEvidence(
      input,
      new Date((deps.now ?? Date.now)()).toISOString(),
    );
    const unassessable = [
      ...audit.checks.filter(({ status }) => status === "unknown").map((
        { field },
      ) => field),
      ...(audit.faqComparison.status === "unknown" ? ["faq"] : []),
      ...audit.externalChecks.map(({ check }) => check),
    ];
    return success(
      c,
      await run(c, "internal_meo_local_audit_completion", {
        p_session_id: sessionId,
        p_record: input.record ?? null,
        p_confirmed: true,
        p_source_version: body.sourceVersion,
        p_unassessable: unassessable,
      }),
    );
  });

  app.put(`${BASE}/local-audit`, async (c) => {
    const key = requireMutationKey(c);
    const input = parseAuditInputs(await readJsonObject(c, 62_000));
    const hashes = await requestHashes(key, c.req.method, c.req.path, input);
    const operation = input.faq
      ? "internal_meo_local_audit_faq_save"
      : "internal_meo_local_audit_save";
    const saved = await run<JsonObject>(c, operation, {
      ...(input.faq ? { p_faq: input.faq } : {}),
      p_expected_revision: input.expectedRevision,
      p_nap: input.nap,
      p_jsonld: input.jsonLd,
      p_verify_settings: input.verifySettings,
      p_attested: true,
      p_expected_settings_version: input.expectedSettingsVersion,
      p_key_hash: hashes.keyHash,
      p_request_hash: hashes.requestHash,
    });
    return success(
      c,
      auditLocalEvidence(
        saved,
        new Date((deps.now ?? Date.now)()).toISOString(),
      ),
    );
  });
}
