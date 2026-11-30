import { appError, sha256Hex } from "../http.ts";

export const GRID_SOURCE = "dataforseo_google_maps_organic";
export const GRID_DEPTH = 100;
export const GRID_ZOOM = 15;
const EARTH_RADIUS_M = 6_371_008.8;
const DEGREES_PER_RADIAN = 180 / Math.PI;

export type GridTariff = { usdMicros: number; reference: string };
export type GridPoint = {
  row: number;
  column: number;
  latitude: number;
  longitude: number;
};

export function gridTariff(
  env: Record<string, string | undefined>,
): GridTariff | null {
  const amount = env.MEO_GEO_GRID_TASK_USD?.trim() ?? "";
  const reference = env.MEO_GEO_GRID_TARIFF_REFERENCE?.trim() ?? "";
  if (
    !/^\d{1,2}(\.\d{1,6})?$/.test(amount) ||
    !reference || reference.length > 160 || /[\p{Cc}]/u.test(reference)
  ) return null;
  const usdMicros = Math.round(Number(amount) * 1_000_000);
  return usdMicros > 0 && usdMicros <= 10_000_000
    ? { usdMicros, reference }
    : null;
}

export function parseGridBudget(value: unknown) {
  const amount = typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,3}(\.\d{1,6})?$/.test(amount)) {
    throw appError(
      "INVALID_GRID_BUDGET",
      "店舗の日次予算を確認してください。",
      400,
    );
  }
  const micros = Math.round(Number(amount) * 1_000_000);
  if (micros < 1 || micros > 490_000_000) {
    throw appError(
      "INVALID_GRID_BUDGET",
      "店舗の日次予算を確認してください。",
      400,
    );
  }
  return micros;
}

const roundCoordinate = (value: number) => Number(value.toFixed(7)) || 0;

export function planGrid(body: Record<string, unknown>) {
  const { size, spacingM, latitude, longitude } = body;
  const competitorPlaceId = typeof body.competitorPlaceId === "string"
    ? body.competitorPlaceId.trim()
    : "";
  if (
    (body.competitorPlaceId !== undefined &&
      typeof body.competitorPlaceId !== "string") ||
    (competitorPlaceId && !/^[A-Za-z0-9_-]{10,255}$/.test(competitorPlaceId))
  ) {
    throw appError(
      "INVALID_GRID_COMPETITOR",
      "競合店の Place ID を確認してください。",
      400,
    );
  }
  const keyword = typeof body.keyword === "string"
    ? body.keyword.trim().replace(/\s+/gu, " ")
    : "";
  if (!keyword || keyword.length > 120 || /[\p{Cc}]/u.test(keyword)) {
    throw appError(
      "INVALID_GRID_KEYWORD",
      "検索キーワードを確認してください。",
      400,
    );
  }
  if (
    (size !== 3 && size !== 5 && size !== 7) ||
    typeof spacingM !== "number" || !Number.isInteger(spacingM) ||
    spacingM < 100 || spacingM > 2_000
  ) {
    throw appError(
      "INVALID_GRID_SIZE",
      "地点数と間隔を確認してください。",
      400,
    );
  }
  if (
    typeof latitude !== "number" || typeof longitude !== "number" ||
    !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
    Math.abs(latitude) > 85 || Math.abs(longitude) > 180
  ) {
    throw appError(
      "INVALID_GRID_COORDINATES",
      "計測地点を確認してください。",
      400,
    );
  }

  const center = {
    latitude: roundCoordinate(latitude),
    longitude: roundCoordinate(longitude),
  };
  const step = spacingM * DEGREES_PER_RADIAN / EARTH_RADIUS_M;
  const half = (size - 1) / 2;
  const points: GridPoint[] = [];
  for (let row = 0; row < size; row++) {
    const pointLat = roundCoordinate(center.latitude + (half - row) * step);
    const longitudeStep = step / Math.cos(pointLat / DEGREES_PER_RADIAN);
    for (let column = 0; column < size; column++) {
      const pointLng = roundCoordinate(
        center.longitude + (column - half) * longitudeStep,
      );
      if (Math.abs(pointLat) > 85 || Math.abs(pointLng) > 180) {
        throw appError(
          "INVALID_GRID_COORDINATES",
          "全地点が計測範囲内に収まるようにしてください。",
          400,
        );
      }
      points.push({ row, column, latitude: pointLat, longitude: pointLng });
    }
  }
  return {
    keyword,
    size,
    spacingM,
    ...center,
    ...(competitorPlaceId ? { competitorPlaceId } : {}),
    points,
  };
}

export async function gridQuote(
  plan: ReturnType<typeof planGrid>,
  targetPlaceId: string,
  tariff: GridTariff,
) {
  return {
    ...tariff,
    currency: "USD",
    source: "operator",
    totalUsdMicros: tariff.usdMicros * plan.points.length,
    quoteId: await sha256Hex(JSON.stringify({
      source: GRID_SOURCE,
      depth: GRID_DEPTH,
      zoom: GRID_ZOOM,
      plan,
      targetPlaceId,
      tariff,
    })),
  };
}
