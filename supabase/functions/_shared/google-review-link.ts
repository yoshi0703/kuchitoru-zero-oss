const SAFE_ID = /^[A-Za-z0-9_-]{3,512}$/;
const PLACE_ID = /^[A-Za-z0-9_:+-]{3,512}$/;

export function normalizeGoogleReviewLink(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return null;
  }
  url.hash = "";

  if (
    url.hostname === "search.google.com" &&
    url.pathname.replace(/\/$/, "") === "/local/writereview"
  ) {
    const placeId = url.searchParams.get("placeid")?.trim() ?? "";
    if (!PLACE_ID.test(placeId)) {
      return null;
    }
    const normalized = new URL("https://search.google.com/local/writereview");
    normalized.searchParams.set("placeid", placeId);
    return normalized.toString();
  }

  if (
    url.hostname === "g.page" &&
    /^\/r\/[A-Za-z0-9_-]+\/review\/?$/.test(url.pathname) && url.search === ""
  ) {
    const id = url.pathname.split("/")[2] ?? "";
    if (!SAFE_ID.test(id)) {
      return null;
    }
    return `https://g.page/r/${id}/review`;
  }

  if (["google.com", "www.google.com"].includes(url.hostname)) {
    const q = url.searchParams.get("q") ?? "";
    const isPlaceIdQuery = /^place_id:[A-Za-z0-9_:+-]{3,512}$/.test(q);
    const isExplicitReviewPath = url.pathname.startsWith("/maps/place/") &&
      url.pathname.includes("!9m1!1b1");
    const hasRedirectParameter = ["url", "u", "redirect", "continue", "next"]
      .some((key) => url.searchParams.has(key));
    if (
      !hasRedirectParameter &&
      ((url.pathname === "/maps/place/" && isPlaceIdQuery) ||
        isExplicitReviewPath)
    ) {
      url.hostname = "www.google.com";
      return url.toString();
    }
  }

  return null;
}

const GBP_SOURCE_URL =
  /^https?:\/\/(?:(?:business\.google\.com|g\.page|maps\.app\.goo\.gl|maps\.google\.[^/?#]+)(?:[/?#]|$)|(?:www\.)?google\.[^/?#]+\/maps(?:[/?#]|$))/i;

export function isGbpSourceUrl(value: unknown): boolean {
  return typeof value === "string" &&
    (normalizeGoogleReviewLink(value) !== null ||
      GBP_SOURCE_URL.test(value.trim()));
}
