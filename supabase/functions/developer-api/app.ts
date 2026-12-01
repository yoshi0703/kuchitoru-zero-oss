import {
  AppError,
  readRequestTextWithinLimit,
  requestHashes,
  sha256Hex,
} from "../_shared/http.ts";
import type { JsonObject } from "../_shared/types.ts";
import {
  type DeveloperApiTransport,
  developerKey,
  draftInput,
  type ErrorCode,
  errors,
  proposalInput,
  recordInput,
  reportInput,
  trustedTransport,
  uuid,
} from "./contract.ts";

type Operation =
  | "authenticate"
  | "locations"
  | "location"
  | "store_comparison"
  | "proposal"
  | "create_proposal"
  | "create_report"
  | "feedback"
  | "feedback_analysis"
  | "rankings"
  | "audit"
  | "improvements"
  | "history"
  | "record_draft"
  | "record_proposal"
  | "record_report";

type Location = { id: string };

export type DeveloperResult = {
  data?: unknown;
  nextCursor?: string | null;
  error?: ErrorCode;
  retryAfter?: number;
};

export type DeveloperRpc = (
  params: {
    p_token_hash: string;
    p_operation: Operation;
    p_input: JsonObject;
    p_key_hash: string | null;
  },
  request: Request,
) => Promise<DeveloperResult>;

type ParsedRequest =
  | {
    operation: Operation;
    input: JsonObject;
    key?: string;
    limit?: number;
    scope?: string;
  }
  | { error: ErrorCode };

const reads = new Map<string, { operation: Operation; list?: boolean }>([
  ["feedback", { operation: "feedback", list: true }],
  ["feedback/analysis", { operation: "feedback_analysis" }],
  ["rankings", { operation: "rankings", list: true }],
  ["audit", { operation: "audit" }],
  ["improvements", { operation: "improvements", list: true }],
  ["history", { operation: "history", list: true }],
]);

function errorResponse(code: ErrorCode, retryAfter?: number): Response {
  const [status, message] = errors[code];
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (status === 401) headers.set("WWW-Authenticate", "Bearer");
  if (status === 429) {
    headers.set("Retry-After", String(retryAfter ?? 60));
  }
  return Response.json({ error: { code, message } }, { status, headers });
}

function pageParameters(url: URL, operation: Operation, locationId?: string) {
  const isComparison = operation === "store_comparison";
  const keys = [...url.searchParams.keys()];
  if (
    new Set(keys).size !== keys.length ||
    keys.some((key) =>
      key !== "limit" && key !== "cursor" &&
      !(locationId && key === "locationId") &&
      !(isComparison && key === "groupId")
    )
  ) {
    return { error: "INVALID_INPUT" } as const;
  }
  const rawLimit = url.searchParams.get("limit") ??
    (isComparison ? "10" : "20");
  const limitPattern = isComparison
    ? /^(?:[1-9]|10)$/
    : /^(?:[1-9][0-9]?|100)$/;
  if (!limitPattern.test(rawLimit)) {
    return { error: "INVALID_INPUT" } as const;
  }
  const limit = Number(rawLimit);
  const groupId = isComparison
    ? uuid.safeParse(url.searchParams.get("groupId")).data
    : undefined;
  if (isComparison && url.searchParams.has("groupId") && !groupId) {
    return { error: "INVALID_INPUT" } as const;
  }
  const cursor = url.searchParams.get("cursor");
  const scope = isComparison
    ? `${operation}:${groupId ?? "all"}:`
    : locationId
    ? `${operation}:${locationId}:`
    : "";
  let after: string | undefined;
  if (cursor !== null) {
    let decoded: string;
    try {
      decoded = /^[A-Za-z0-9+/]{1,220}={0,2}$/.test(cursor) ? atob(cursor) : "";
    } catch {
      return { error: "INVALID_CURSOR" } as const;
    }
    if (!decoded.startsWith(scope)) return { error: "INVALID_CURSOR" } as const;
    after = uuid.safeParse(decoded.slice(scope.length)).data;
    if (!after) return { error: "INVALID_CURSOR" } as const;
  }
  return {
    operation,
    input: {
      limit,
      ...(locationId && { locationId }),
      ...(groupId && { groupId }),
      ...(after && { after }),
    },
    limit,
    scope,
  };
}

async function readBody(request: Request): Promise<unknown> {
  const type = request.headers.get("Content-Type")?.split(";", 1)[0].trim()
    .toLowerCase();
  if (type !== "application/json") return undefined;
  try {
    return JSON.parse(await readRequestTextWithinLimit(request, 48_000));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof AppError) {
      return undefined;
    }
    throw error;
  }
}

async function parseRequest(
  request: Request,
  url: URL,
): Promise<ParsedRequest> {
  const prefix = /^(?:\/functions\/v1)?\/developer-api\/v1(?=\/|$)/;
  if (!prefix.test(url.pathname)) return { error: "NOT_FOUND" };
  const path = url.pathname.replace(prefix, "");
  const scoped = path.match(/^\/locations\/([^/]+)(?:\/(.+))?$/);
  const locationId = scoped ? uuid.safeParse(scoped[1]).data : undefined;
  if (scoped && !locationId) return { error: "INVALID_INPUT" };
  const section = scoped ? scoped[2] ?? "" : path.slice(1);
  const keys = [...url.searchParams.keys()];

  if (request.method === "GET") {
    if (path === "/locations") return pageParameters(url, "locations");
    if (path === "/store-comparison") {
      return pageParameters(url, "store_comparison");
    }
    if (scoped && section === "") {
      return keys.length
        ? { error: "INVALID_INPUT" }
        : { operation: "location", input: { locationId } };
    }
    const proposal = section.match(/^proposals\/([^/]+)$/);
    if (proposal) {
      const proposalId = uuid.safeParse(proposal[1]).data;
      return proposalId && keys.length === 0
        ? {
          operation: "proposal",
          input: { proposalId, ...(locationId && { locationId }) },
        }
        : { error: "INVALID_INPUT" };
    }
    const read = reads.get(section);
    if (read) {
      const readLocation = locationId ??
        uuid.safeParse(url.searchParams.get("locationId")).data;
      if (!readLocation || (scoped && url.searchParams.has("locationId"))) {
        return { error: "INVALID_INPUT" };
      }
      if (read.list) return pageParameters(url, read.operation, readLocation);
      return keys.length === (scoped ? 0 : 1)
        ? { operation: read.operation, input: { locationId: readLocation } }
        : { error: "INVALID_INPUT" };
    }
  }

  if (request.method === "POST") {
    if (!["drafts", "proposals", "reports"].includes(section)) {
      return { error: "NOT_FOUND" };
    }
    if (keys.length) return { error: "INVALID_INPUT" };
    const key = developerKey.safeParse(request.headers.get("Idempotency-Key"));
    if (!key.success) return { error: "IDEMPOTENCY_KEY_REQUIRED" };
    const body = await readBody(request);

    if (!scoped && section !== "drafts") {
      const proposal = section === "proposals";
      const parsed = (proposal ? proposalInput : reportInput).safeParse(body);
      return parsed.success
        ? {
          operation: proposal ? "create_proposal" : "create_report",
          input: parsed.data,
          key: uuid.safeParse(key.data).data ?? key.data,
        }
        : { error: "INVALID_INPUT" };
    }
    const draft = section === "drafts";
    const parsed = (draft ? draftInput : recordInput).safeParse(body);
    if (!parsed.success || !locationId) return { error: "INVALID_INPUT" };
    const operation = draft
      ? "record_draft"
      : section === "proposals"
      ? "record_proposal"
      : "record_report";
    // The comparison hash covers the complete caller input, including text
    // intentionally omitted from the stored artifact and replay ledger.
    const { requestHash } = await requestHashes(
      key.data,
      "POST",
      operation,
      { locationId, ...parsed.data },
    );
    const review = "type" in parsed.data && parsed.data.type === "review"
      ? parsed.data
      : undefined;
    return {
      operation,
      input: {
        locationId,
        evidenceIds: parsed.data.evidence.map(({ id }) => id),
        requestHash,
        ...("type" in parsed.data && { type: parsed.data.type }),
        ...(review &&
          { visitorText: review.visitorText, visitorParticipating: true }),
      },
      key: key.data,
    };
  }
  return { error: "NOT_FOUND" };
}

export function createDeveloperHandler(
  rpc: DeveloperRpc,
  transport?: DeveloperApiTransport,
) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (!trustedTransport(request, transport)) {
      return errorResponse("HTTPS_REQUIRED");
    }

    const token = request.headers.get("Authorization")?.match(
      /^Bearer (kz_dev_[A-Za-z0-9_-]{43})$/i,
    )?.[1];
    if (!token) return errorResponse("UNAUTHORIZED");

    try {
      const p_token_hash = await sha256Hex(token);
      const parsed = await parseRequest(request, url);
      if ("error" in parsed) {
        const auth = await rpc({
          p_token_hash,
          p_operation: "authenticate",
          p_input: {},
          p_key_hash: null,
        }, request);
        return errorResponse(auth.error ?? parsed.error, auth.retryAfter);
      }

      const result = await rpc({
        p_token_hash,
        p_operation: parsed.operation,
        p_input: parsed.input,
        p_key_hash: parsed.key ? await sha256Hex(parsed.key) : null,
      }, request);
      if (result.error) return errorResponse(result.error, result.retryAfter);
      if (!result.data) return errorResponse("INTERNAL_ERROR");

      const headers = { "Cache-Control": "no-store" };
      if (parsed.operation === "store_comparison") {
        const nextCursor = result.nextCursor
          ? btoa((parsed.scope ?? "") + result.nextCursor)
          : null;
        return Response.json({ data: result.data, nextCursor }, { headers });
      }
      if (parsed.limit !== undefined) {
        const rows = result.data as Location[];
        const data = rows.slice(0, parsed.limit);
        const nextCursor = rows.length > parsed.limit
          ? btoa((parsed.scope ?? "") + data[data.length - 1].id)
          : null;
        return Response.json({ data, nextCursor }, { headers });
      }

      const status = parsed.operation === "create_proposal" ||
          parsed.operation.startsWith("record_")
        ? 201
        : 200;
      return Response.json({ data: result.data }, { status, headers });
    } catch {
      return errorResponse("INTERNAL_ERROR");
    }
  };
}
