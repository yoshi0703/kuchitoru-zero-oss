import { isGbpSourceUrl } from "./google-review-link.ts";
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
export function isGbpCitation(name: unknown, url: unknown): boolean {
  return (typeof name === "string" && GBP_SOURCE_NAME.test(name)) ||
    isGbpSourceUrl(url);
}
