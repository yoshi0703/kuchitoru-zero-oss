import * as jose from "jose";

const COMMUNITY_FUNCTIONS = new Set([
  "developer-api",
  "meo-api",
  "meo-jobs",
  "meo-workspace",
  "owner-api",
  "public-interview",
]);

type UserWorker = {
  fetch(request: Request): Promise<Response>;
};

export type EdgeWorkerRuntime = {
  userWorkers: {
    create(input: {
      servicePath: string;
      memoryLimitMb: number;
      workerTimeoutMs: number;
      noModuleCache: boolean;
      importMapPath: string;
      envVars: [string, string][];
    }): Promise<UserWorker>;
  };
};

declare const EdgeRuntime: EdgeWorkerRuntime;

function json(status: number, body: Record<string, string>): Response {
  return Response.json(body, { status });
}

export function parseJwks(
  raw: string | undefined,
): jose.JSONWebKeySet | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { keys?: unknown };
    return Array.isArray(parsed.keys) ? parsed as jose.JSONWebKeySet : null;
  } catch {
    return null;
  }
}

function bearerToken(request: Request): string {
  const authorization = request.headers.get("authorization");
  const match = authorization?.match(/^Bearer ([^\s]+)$/);
  if (!match) throw new Error("MISSING_OR_INVALID_AUTHORIZATION");
  return match[1]!;
}

async function validJwt(
  token: string,
  env: Record<string, string>,
): Promise<boolean> {
  try {
    const { alg } = jose.decodeProtectedHeader(token);
    if (alg === "HS256") {
      const secret = env.JWT_SECRET;
      if (!secret) return false;
      await jose.jwtVerify(token, new TextEncoder().encode(secret));
      return true;
    }
    if (alg !== "ES256" && alg !== "RS256") return false;
    const jwks = parseJwks(env.SUPABASE_JWKS);
    if (!jwks) return false;
    await jose.jwtVerify(token, jose.createLocalJWKSet(jwks));
    return true;
  } catch {
    return false;
  }
}

export function communityFunctionName(pathname: string): string | null {
  const serviceName = pathname.split("/")[1] ?? "";
  return COMMUNITY_FUNCTIONS.has(serviceName) ? serviceName : null;
}

export function createMainHandler(input: {
  runtime: EdgeWorkerRuntime;
  env: Record<string, string>;
  log?: (record: {
    event: "edge_request";
    route: string;
    status: number;
    durationMs: number;
    outcome: "ok" | "client_error" | "server_error" | "worker_exception";
  }) => void;
}): (request: Request) => Promise<Response> {
  return async (request) => {
    const started = performance.now();
    const pathname = new URL(request.url).pathname;
    const serviceName = communityFunctionName(pathname);
    const finish = (response: Response, workerException = false) => {
      const { status } = response;
      const record = {
        event: "edge_request" as const,
        route: serviceName ?? "unmatched",
        status,
        durationMs: Math.round(performance.now() - started),
        outcome: workerException
          ? "worker_exception" as const
          : status >= 500
          ? "server_error" as const
          : status >= 400
          ? "client_error" as const
          : "ok" as const,
      };
      if (input.log) input.log(record);
      else if (status >= 500) console.error(JSON.stringify(record));
      else console.info(JSON.stringify(record));
      return response;
    };
    if (
      request.method !== "OPTIONS" && input.env.VERIFY_JWT === "true" &&
      serviceName !== "developer-api"
    ) {
      let token: string;
      try {
        token = bearerToken(request);
      } catch {
        return finish(json(401, { msg: "Missing or invalid authorization" }));
      }
      if (!await validJwt(token, input.env)) {
        return finish(json(401, { msg: "Invalid JWT" }));
      }
    }

    if (pathname === "/" || pathname === "") {
      return finish(json(400, { msg: "Missing function name" }));
    }
    if (!serviceName) {
      return finish(json(404, { msg: "Function not found" }));
    }

    const env = {
      ...input.env,
      SUPABASE_FUNCTION_SLUG: serviceName,
    };
    try {
      const worker = await input.runtime.userWorkers.create({
        servicePath: `/home/deno/functions/${serviceName}`,
        memoryLimitMb: 150,
        workerTimeoutMs: 60_000,
        noModuleCache: false,
        importMapPath: "/home/deno/functions/deno.json",
        envVars: Object.entries(env),
      });
      return finish(await worker.fetch(request));
    } catch {
      return finish(json(500, { msg: "Function worker failed" }), true);
    }
  };
}

if (import.meta.main) {
  Deno.serve(createMainHandler({
    runtime: EdgeRuntime,
    env: Deno.env.toObject(),
  }));
}
