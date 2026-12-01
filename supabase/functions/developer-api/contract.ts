import { z } from "zod";

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const uuid = z.string().regex(UUID_PATTERN).toLowerCase();

export const scopes = z.enum([
  "locations:read",
  "proposals:read",
  "proposals:write",
  "reports:write",
  "feedback:read",
  "rankings:read",
  "audit:read",
  "history:read",
  "drafts:write",
]);

export const tokenInput = z.strictObject({
  label: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cs}]+$/u),
  locationIds: z.array(uuid).min(1).max(25),
  scopes: z.array(scopes).min(1).max(scopes.options.length),
}).refine((value) =>
  new Set(value.locationIds).size === value.locationIds.length &&
  new Set(value.scopes).size === value.scopes.length
).transform((value) => ({
  ...value,
  locationIds: value.locationIds.toSorted(),
  scopes: value.scopes.toSorted(),
}));

export const proposalInput = z.strictObject({
  locationId: uuid,
  kind: z.literal("verify_location_status"),
});

export const reportInput = z.strictObject({
  locationId: uuid,
  kind: z.literal("location_status"),
});

export const developerKey = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const namedText = (max: number) =>
  z.string().min(1).max(max).regex(/\S/u).refine((value) =>
    !value.includes(String.fromCharCode(0)) && !/\p{Cs}/u.test(value)
  );
const evidence = z.array(z.strictObject({
  id: uuid,
  source: z.literal("first_party"),
})).min(1).max(50).refine((refs) =>
  new Set(refs.map(({ id }) => id)).size === refs.length
);

export const draftInput = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("review"),
    evidence,
    visitorParticipating: z.literal(true),
    visitorText: namedText(12000),
  }),
  z.strictObject({ type: z.literal("review_reply"), evidence }),
  z.strictObject({ type: z.literal("post"), evidence }),
]);

export const recordInput = z.strictObject({
  title: namedText(200),
  summary: namedText(12000),
  evidence,
});

export const operatorEvidenceInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("owned_profile") }),
  z.strictObject({
    kind: z.literal("owned_website"),
    sourceUrl: z.string().max(1024),
    observedAt: z.iso.datetime({ offset: true }),
    metric: z.enum(["hours", "contact", "accessibility"]),
    state: z.enum(["present", "missing"]),
    firstParty: z.literal(true),
  }),
  z.strictObject({
    kind: z.literal("manual_first_party"),
    sourceUrl: z.string().max(1024),
    observedAt: z.iso.datetime({ offset: true }),
    keyword: z.string().trim().min(1).max(120).regex(/^[^\p{Cc}\p{Cs}]+$/u),
    rank: z.number().int().min(1).max(1000).nullable(),
    firstParty: z.literal(true),
  }),
]);

export const errors = {
  UNAUTHORIZED: [401, "Valid authentication is required."],
  HTTPS_REQUIRED: [403, "HTTPS is required outside loopback."],
  FORBIDDEN: [
    403,
    "The operation is outside the current location or token scope.",
  ],
  NOT_FOUND: [404, "The resource was not found."],
  PROPOSAL_ALREADY_DECIDED: [409, "The proposal has already been reviewed."],
  IDEMPOTENCY_CONFLICT: [
    409,
    "The idempotency key was used for a different operation or payload.",
  ],
  TOKEN_LIMIT_REACHED: [409, "The active token limit has been reached."],
  INVALID_INPUT: [
    422,
    "Check the parameters and JSON payload against the API contract.",
  ],
  INVALID_CURSOR: [
    422,
    "Use a cursor from a previous response to the same query.",
  ],
  IDEMPOTENCY_KEY_REQUIRED: [
    422,
    "Supply a valid Idempotency-Key header.",
  ],
  INVALID_EVIDENCE: [
    422,
    "The evidence is unavailable or cannot support this operation.",
  ],
  RATE_LIMITED: [429, "The token request limit has been reached."],
  INTERNAL_ERROR: [500, "The request could not be completed."],
} as const;

export type ErrorCode = keyof typeof errors;

export type DeveloperApiTransport = {
  proxyOrigin?: string;
  allowLoopbackHttp?: boolean;
};

export function developerApiTransport(
  env: Record<string, string | undefined>,
): DeveloperApiTransport {
  return {
    proxyOrigin: env.DEVELOPER_API_TRUSTED_PROXY_ORIGIN ?? "",
    allowLoopbackHttp: env.DEVELOPER_API_ALLOW_LOOPBACK_HTTP === "true",
  };
}

export function trustedTransport(
  request: Request,
  { proxyOrigin, allowLoopbackHttp }: DeveloperApiTransport = {},
): boolean {
  if (proxyOrigin) {
    try {
      const proxy = new URL(proxyOrigin);
      if (proxy.protocol !== "https:" || proxy.origin !== proxyOrigin) {
        return false;
      }
      return request.headers.get("X-Forwarded-Host") === proxy.host &&
        request.headers.get("X-Forwarded-Proto") === "https";
    } catch {
      return false;
    }
  }
  const url = new URL(request.url);
  // This flag is set only by entry points that verify their local ingress.
  return url.protocol === "https:" ||
    (allowLoopbackHttp === true && url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
}
