import {
  classifyGbpSourceUrl,
  normalizeGoogleReviewLink,
} from "../_shared/google-review-link.ts";
import { assertEquals } from "./assert.ts";
import paritySql from "../../tests/database/gbp_link_classification.test.sql" with {
  type: "text",
};

const match = paritySql.match(/\$gbp_url_cases\$([\s\S]+?)\$gbp_url_cases\$/);
if (!match) throw new Error("GBP URL parity cases are missing");

const cases = JSON.parse(match[1]) as {
  label: string;
  url: string;
  kind: ReturnType<typeof classifyGbpSourceUrl>;
  normalized?: string;
}[];

for (const { label, url, kind, normalized } of cases) {
  Deno.test(`GBP URL parity: ${label}`, () => {
    assertEquals(classifyGbpSourceUrl(url), kind);
    if (normalized) assertEquals(normalizeGoogleReviewLink(url), normalized);
  });
}
