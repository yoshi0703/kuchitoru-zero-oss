import { isGbpCitationName, isGbpSourceUrl } from "./google-review-link.ts";
import { appError } from "./http.ts";

export const GBP_POLICY_DISABLED = "GBP_POLICY_DISABLED";

export function denyGbp(): void {
  throw appError(
    GBP_POLICY_DISABLED,
    "このGoogleビジネスプロフィール機能は現在利用できません。",
    403,
  );
}

export function isGbpCitation(name: unknown, url: unknown): boolean {
  return isGbpCitationName(name) || isGbpSourceUrl(url);
}
