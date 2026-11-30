import type { Context, Hono } from "hono";
import {
  appError,
  readJsonObject,
  requestHashes,
  requireMutationKey,
  success,
} from "../_shared/http.ts";
import { auditLocalEvidence } from "../_shared/local-evidence/audit.ts";
import {
  GRID_DEPTH,
  GRID_SOURCE,
  GRID_ZOOM,
  gridQuote,
  type GridTariff,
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

type GridAccess = {
  targetPlaceId: string | null;
  canSubmit: boolean;
  ownerProvider: boolean;
  connected: boolean;
};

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
  GRID_TARGET_REQUIRED: [409, "店舗設定にGoogle Place IDを登録してください。"],
  GRID_TARIFF_UNAVAILABLE: [
    409,
    "運用者が料金を設定するまで計測は開始できません。",
  ],
  GRID_QUOTE_CHANGED: [
    409,
    "料金または店舗情報が変わりました。プレビューを更新してください。",
  ],
  GRID_ALREADY_RUNNING: [409, "この店舗のグリッド計測は処理中です。"],
  GRID_DAILY_LIMIT: [429, "本日のグリッド計測上限に達しました。"],
  GRID_NOT_FOUND: [404, "グリッド計測が見つかりません。"],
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
      blockedReason,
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
        p_spec: {
          ...spec,
          source: GRID_SOURCE,
          depth: GRID_DEPTH,
          zoom: GRID_ZOOM,
          language: "ja",
          device: "desktop",
        },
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
  app.get(`${BASE}/local-audit`, async (c) =>
    success(
      c,
      auditLocalEvidence(
        await run<JsonObject>(c, "internal_meo_local_audit_inputs", {}),
        new Date((deps.now ?? Date.now)()).toISOString(),
      ),
    ));
}
