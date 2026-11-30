const SAFE_ID = /^[A-Za-z0-9_-]{3,512}$/;
const PLACE_ID = /^[A-Za-z0-9_:+-]{3,512}$/;
const GOOGLE_MAPS_HOST = /^(?:www\.|maps\.)?google\.(?:com|co\.jp)$/;
const GBP_CITATION_NAME =
  /(?:\bgbp\b|google[-_\s]*(?:business(?:[-_\s]+profile|\b)|my[-_\s]+business\b|ビジネスプロフィール)|グーグルビジネスプロフィール)/i;

interface GoogleLink {
  scheme: string;
  host: string;
  path: string;
  query: URLSearchParams;
  rawQuery: string;
}

function decodeUnreserved(raw: string): string {
  return raw.replace(/%[\da-f]{2}/gi, (encoded) => {
    const char = String.fromCharCode(parseInt(encoded.slice(1), 16));
    return /^[A-Za-z0-9_.~-]$/.test(char) ? char : encoded;
  });
}

function normalizePath(raw: string): string {
  const path = decodeUnreserved(raw);
  const segments: string[] = [];
  for (const segment of path.slice(1).split("/")) {
    if (segment === "..") segments.pop();
    else if (segment !== ".") segments.push(segment);
  }
  if (/\/\.{1,2}$/.test(path)) segments.push("");
  return "/" + segments.join("/");
}

// Keep these rules in step with private.gbp_url_kind and its SQL helpers.
// Decode unreserved path characters once. Encoded separators stay encoded.
function parseGoogleLink(raw: string): GoogleLink | null {
  const match =
    /^(https?):\/\/([a-z0-9.%]+)(?::([0-9]*))?(\/[^?#\\]*)?(?:\?([^#]*))?(?:#[\s\S]*)?$/i
      .exec(
        raw.trim().replace(/[\t\r\n]/g, "").replace(
          /^[^?#]*/,
          (head) => head.replace(/\\/g, "/"),
        ),
      );
  const [, rawScheme, rawHost, rawPort, rawPath, rawQuery = ""] = match ?? [];
  if (!rawScheme || !rawHost) return null;
  const host = decodeUnreserved(rawHost).toLowerCase();
  if (!/^[a-z0-9.]+$/.test(host)) return null;
  const scheme = rawScheme.toLowerCase();
  const port = rawPort?.replace(/^0+/, "");
  if (rawPort && port !== (scheme === "https" ? "443" : "80")) return null;
  return {
    scheme,
    host,
    path: normalizePath(rawPath ?? "/"),
    query: new URLSearchParams("?" + rawQuery),
    rawQuery,
  };
}

function reviewPlaceId(link: GoogleLink): string | null {
  if (
    link.scheme !== "https" || link.host !== "search.google.com" ||
    !/^\/local\/writereview\/?$/.test(link.path)
  ) return null;
  const placeId = link.query.get("placeid")?.trim() ?? "";
  return PLACE_ID.test(placeId) ? placeId : null;
}

function placeIdQuery(query: URLSearchParams): boolean {
  const q = query.get("q") ?? "";
  return q.startsWith("place_id:") &&
    PLACE_ID.test(q.slice("place_id:".length));
}

export function normalizeGoogleReviewLink(raw: string): string | null {
  const link = parseGoogleLink(raw);
  if (!link || link.scheme !== "https") return null;
  const { host, path, query, rawQuery } = link;
  const placeId = reviewPlaceId(link);
  if (placeId) {
    const normalized = new URL("https://search.google.com/local/writereview");
    normalized.searchParams.set("placeid", placeId);
    return normalized.toString();
  }
  if (host === "g.page" && !rawQuery && /^\/r\/[^/]+\/review\/?$/.test(path)) {
    const id = path.split("/")[2] ?? "";
    if (SAFE_ID.test(id)) return `https://g.page/r/${id}/review`;
  }
  if (host === "google.com" || host === "www.google.com") {
    const hasRedirectParameter = ["url", "u", "redirect", "continue", "next"]
      .some((key) => query.has(key));
    if (
      !hasRedirectParameter &&
      ((path === "/maps/place/" && placeIdQuery(query)) ||
        (path.startsWith("/maps/place/") && path.includes("!9m1!1b1")))
    ) {
      return new URL(
        `https://www.google.com${path}${rawQuery ? "?" + rawQuery : ""}`,
      ).toString();
    }
  }
  return null;
}

function isMapsListing(link: GoogleLink): boolean {
  const { host, path, query } = link;
  if (!GOOGLE_MAPS_HOST.test(host)) return false;
  if (/^\/maps\/place\/[^/]+(?:\/|$)/.test(path)) return true;
  if (
    !/^\/maps(?:\/(?:search|place))?\/?$/.test(path) &&
    !(host.startsWith("maps.") && path === "/")
  ) return false;
  return placeIdQuery(query) ||
    PLACE_ID.test(query.get("query_place_id") ?? "") ||
    /^\d{1,20}$/.test(query.get("cid") ?? "");
}

export function classifyGbpSourceUrl(
  value: unknown,
): "listing" | "opaque" | null {
  const link = typeof value === "string" ? parseGoogleLink(value) : null;
  if (!link) return null;
  const { host, path } = link;
  if (
    reviewPlaceId(link) || isMapsListing(link) ||
    (host === "g.page" &&
      (/^\/r\/[A-Za-z0-9_-]{3,}(?:\/review)?\/?$/.test(path) ||
        /^\/[A-Za-z0-9_-]{3,}(?:\/review)?\/?$/.test(path))) ||
    (host === "business.google.com" && /^\/locations\/\d+\/?$/.test(path))
  ) return "listing";
  if (
    (host === "maps.app.goo.gl" && /^\/[A-Za-z0-9_-]+\/?$/.test(path)) ||
    (host === "goo.gl" && /^\/maps\/[A-Za-z0-9_-]+\/?$/.test(path))
  ) {
    return "opaque";
  }
  return null;
}

export function isGbpSourceUrl(value: unknown): boolean {
  return classifyGbpSourceUrl(value) !== null;
}

export function isGbpCitationName(value: unknown): boolean {
  return typeof value === "string" && GBP_CITATION_NAME.test(value);
}
