import { z } from "zod";

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const uuid = z.string().regex(UUID_PATTERN).toLowerCase();

export const scopes = z.enum([
  "locations:read",
  "proposals:read",
  "proposals:write",
  "reports:write",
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

export const draftInput = z.strictObject({
  locationId: uuid,
  type: z.enum(["review", "review_reply", "post"]),
  evidenceIds: z.array(uuid).min(1).max(10).refine((values) =>
    new Set(values).size === values.length
  ),
});

export const errors = {
  UNAUTHORIZED: [401, "Valid authentication is required."],
  HTTPS_REQUIRED: [403, "HTTPS is required outside loopback."],
  FORBIDDEN: [
    403,
    "The operation is outside the current location or token scope.",
  ],
  NOT_FOUND: [404, "The resource was not found."],
  IDEMPOTENCY_CONFLICT: [
    409,
    "The idempotency key was used for a different operation or payload.",
  ],
  TOKEN_LIMIT_REACHED: [409, "The active token limit has been reached."],
  INVALID_INPUT: [
    422,
    "Check the parameters and JSON payload against the API contract.",
  ],
  INVALID_CURSOR: [422, "Use a cursor from a previous locations response."],
  IDEMPOTENCY_KEY_REQUIRED: [
    422,
    "Supply a UUID in the Idempotency-Key header.",
  ],
  ENDPOINT_UNAVAILABLE: [
    422,
    "This operation has no verified first-party source available in v1.",
  ],
  RATE_LIMITED: [429, "The token request limit has been reached."],
  INTERNAL_ERROR: [500, "The request could not be completed."],
} as const;

export type ErrorCode = keyof typeof errors;

export function trustedTransport(
  request: Request,
  proxyOrigin?: string,
): boolean {
  const url = new URL(request.url);
  if (proxyOrigin) {
    try {
      const proxy = new URL(proxyOrigin);
      if (proxy.protocol !== "https:" || proxy.origin !== proxyOrigin) {
        return false;
      }
      return url.origin === proxy.origin ||
        (request.headers.get("X-Forwarded-Host") === proxy.host &&
          request.headers.get("X-Forwarded-Proto") === "https");
    } catch {
      return false;
    }
  }
  return url.protocol === "https:" ||
    (url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
}
