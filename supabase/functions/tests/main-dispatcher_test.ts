import { assertEquals } from "./assert.ts";
import {
  communityFunctionName,
  createMainHandler,
  type EdgeWorkerRuntime,
} from "../main/index.ts";

Deno.test("Community dispatcher exposes only the supported functions", () => {
  assertEquals(communityFunctionName("/owner-api/v2/stores"), "owner-api");
  assertEquals(communityFunctionName("/removed-hosted-function"), null);
  assertEquals(communityFunctionName("/../owner-api"), null);
});

Deno.test("Community dispatcher creates the selected worker lazily", async () => {
  const created: Array<Record<string, unknown>> = [];
  const runtime: EdgeWorkerRuntime = {
    userWorkers: {
      create(input) {
        created.push(input);
        return Promise.resolve({
          fetch: () => Promise.resolve(new Response("ok")),
        });
      },
    },
  };
  const response = await createMainHandler({ runtime, env: {} })(
    new Request("http://functions/owner-api/v2/stores"),
  );

  assertEquals(response.status, 200);
  assertEquals(created[0]?.servicePath, "/home/deno/functions/owner-api");
  assertEquals(
    (created[0]?.envVars as [string, string][]).find(([name]) =>
      name === "SUPABASE_FUNCTION_SLUG"
    )?.[1],
    "owner-api",
  );
});

Deno.test("Community dispatcher rejects deleted and unknown functions", async () => {
  const runtime: EdgeWorkerRuntime = {
    userWorkers: {
      create() {
        throw new Error("must not run");
      },
    },
  };
  const handler = createMainHandler({ runtime, env: {} });

  assertEquals(
    (await handler(new Request("http://functions/removed-private-function")))
      .status,
    404,
  );
  assertEquals(
    (await handler(new Request("http://functions/removed-hosted-function")))
      .status,
    404,
  );
});

Deno.test("developer worker is the only new JWT exemption", async () => {
  const workers: string[] = [];
  const handler = createMainHandler({
    env: { VERIFY_JWT: "true" },
    runtime: {
      userWorkers: {
        create({ servicePath }) {
          workers.push(servicePath);
          return Promise.resolve({
            fetch: () => Promise.resolve(new Response()),
          });
        },
      },
    },
  });
  const options = {
    headers: { Authorization: "Bearer synthetic-opaque-token" },
  };
  assertEquals(
    (await handler(
      new Request("http://127.0.0.1/developer-api/v1/locations", options),
    )).status,
    200,
  );
  assertEquals(
    (await handler(
      new Request("http://127.0.0.1/owner-api/v2/developer-tokens", options),
    )).status,
    401,
  );
  assertEquals(workers, ["/home/deno/functions/developer-api"]);
});

Deno.test("dispatcher logs only fixed route, time, status and outcome", async () => {
  const logs: Record<string, unknown>[] = [];
  const handler = createMainHandler({
    env: {},
    log: (record) => logs.push(record),
    runtime: {
      userWorkers: {
        create: () => Promise.reject(new Error("raw-private-prompt-or-token")),
      },
    },
  });
  assertEquals(
    (await handler(
      new Request("http://functions/meo-jobs/private-store?token=private"),
    )).status,
    500,
  );
  assertEquals(
    (await handler(new Request("http://functions/private-function"))).status,
    404,
  );
  assertEquals(
    logs.map(({ durationMs, ...record }) => {
      if (typeof durationMs !== "number" || durationMs < 0) {
        throw new Error("Invalid elapsed time");
      }
      return record;
    }),
    [
      {
        event: "edge_request",
        route: "meo-jobs",
        status: 500,
        outcome: "worker_exception",
      },
      {
        event: "edge_request",
        route: "unmatched",
        status: 404,
        outcome: "client_error",
      },
    ],
  );
});
