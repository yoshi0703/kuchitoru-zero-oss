import { appError } from "./http.ts";

export const GBP_POLICY_DISABLED = "GBP_POLICY_DISABLED";

export function denyGbp(): void {
  throw appError(
    GBP_POLICY_DISABLED,
    "このGoogleビジネスプロフィール機能は現在利用できません。",
    403,
  );
}

const GBP_SOURCE_NAME =
  /(?:\bgbp\b|google[-_\s]*(?:business|my[-_\s]+business|maps?|ビジネスプロフィール)|グーグル(?:ビジネスプロフィール|マップ))/i;
const GBP_SOURCE_URL =
  /^https?:\/\/(?:(?:business\.google\.com|g\.page|maps\.app\.goo\.gl|maps\.google\.[^/?#]+)(?:[/?#]|$)|(?:www\.)?google\.[^/?#]+\/maps(?:[/?#]|$))/i;

export function isGbpCitation(name: unknown, url: unknown): boolean {
  return (typeof name === "string" && GBP_SOURCE_NAME.test(name)) ||
    (typeof url === "string" && GBP_SOURCE_URL.test(url));
}
