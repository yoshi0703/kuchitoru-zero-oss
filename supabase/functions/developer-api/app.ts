import {
  AppError,
  readRequestTextWithinLimit,
  sha256Hex,
} from "../_shared/http.ts";
import type { JsonObject } from "../_shared/types.ts";
import {
  draftInput,
  type ErrorCode,
  errors,
  proposalInput,
  reportInput,
  trustedTransport,
  uuid,
} from "./contract.ts";

type Operation =
  | "authenticate"
  | "locations"
  | "location"
  | "proposal"
  | "create_proposal"
  | "create_report"
  | "unavailable";

type Location = { id: string };

export type DeveloperResult = {
  data?: unknown;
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
  | { operation: Operation; input: JsonObject; key?: string; limit?: number }
  | { error: ErrorCode };

const UNAVAILABLE_READS = new Set([
  "/feedback",
  "/feedback/analysis",
  "/rankings",
  "/audit",
  "/improvements",
  "/history",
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

function readCursor(value: string): string | undefined {
  if (!/^[A-Za-z0-9]{48}$/.test(value)) return undefined;
  const id = atob(value);
  return uuid.safeParse(id).data;
}

async function readBody(request: Request): Promise<unknown> {
  const type = request.headers.get("Content-Type")?.split(";", 1)[0].trim()
    .toLowerCase();
  if (type !== "application/json") return undefined;
  try {
    return JSON.parse(await readRequestTextWithinLimit(request, 4096));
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
  const keys = [...url.searchParams.keys()];

  if (request.method === "GET") {
    if (path === "/locations") {
      if (
        new Set(keys).size !== keys.length ||
        keys.some((key) => key !== "limit" && key !== "cursor")
      ) return { error: "INVALID_INPUT" };
      const rawLimit = url.searchParams.get("limit") ?? "20";
      if (!/^(?:[1-9][0-9]?|100)$/.test(rawLimit)) {
        return { error: "INVALID_INPUT" };
      }
      const cursor = url.searchParams.get("cursor");
      const after = cursor === null ? undefined : readCursor(cursor);
      if (cursor !== null && !after) return { error: "INVALID_CURSOR" };
      const limit = Number(rawLimit);
      return {
        operation: "locations",
        input: after ? { limit, after } : { limit },
        limit,
      };
    }
    if (UNAVAILABLE_READS.has(path)) {
      const locationId = uuid.safeParse(url.searchParams.get("locationId"));
      if (keys.length !== 1 || !locationId.success) {
        return { error: "INVALID_INPUT" };
      }
      return {
        operation: "unavailable",
        input: { locationId: locationId.data },
      };
    }

    const record = path.match(/^\/(locations|proposals)\/([^/]+)$/);
    if (record) {
      const id = uuid.safeParse(record[2]);
      if (!id.success || keys.length) return { error: "INVALID_INPUT" };
      return record[1] === "locations"
        ? { operation: "location", input: { locationId: id.data } }
        : { operation: "proposal", input: { proposalId: id.data } };
    }
  }

  if (request.method === "POST") {
    let operation: Operation;
    let schema;
    switch (path) {
      case "/proposals":
        operation = "create_proposal";
        schema = proposalInput;
        break;
      case "/reports":
        operation = "create_report";
        schema = reportInput;
        break;
      case "/drafts":
        operation = "unavailable";
        schema = draftInput;
        break;
      default:
        return { error: "NOT_FOUND" };
    }

    if (keys.length) return { error: "INVALID_INPUT" };
    const key = uuid.safeParse(request.headers.get("Idempotency-Key"));
    if (!key.success) return { error: "IDEMPOTENCY_KEY_REQUIRED" };
    const input = schema.safeParse(await readBody(request));
    if (!input.success) return { error: "INVALID_INPUT" };
    return {
      operation,
      input: operation === "unavailable"
        ? { locationId: input.data.locationId }
        : input.data,
      key: key.data,
    };
  }

  return { error: "NOT_FOUND" };
}

export function createDeveloperHandler(
  rpc: DeveloperRpc,
  proxyOrigin?: string,
) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (!trustedTransport(request, proxyOrigin)) {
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
      if (parsed.operation === "locations" && parsed.limit !== undefined) {
        const rows = result.data as Location[];
        const data = rows.slice(0, parsed.limit);
        const nextCursor = rows.length > parsed.limit
          ? btoa(data[data.length - 1].id)
          : null;
        return Response.json({ data, nextCursor }, { headers });
      }

      const status = parsed.operation === "create_proposal" ? 201 : 200;
      return Response.json({ data: result.data }, { status, headers });
    } catch {
      return errorResponse("INTERNAL_ERROR");
    }
  };
}
