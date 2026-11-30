import { normalizeGoogleReviewLink } from "./google-review-link.ts";
import { appError } from "./http.ts";

export function normalizeGoogleReviewUrl(raw: string): string {
  const normalized = normalizeGoogleReviewLink(raw);
  if (normalized === null) {
    throw appError(
      "INVALID_GOOGLE_REVIEW_URL",
      "Google口コミURLを確認してください。",
      400,
    );
  }
  return normalized;
}
