import { appError } from "../http.ts";
import type { JsonObject } from "../types.ts";

const providerHost =
  /(^|\.)(?:google\.|goo\.gl$|g\.page$|googleusercontent\.com$|googleapis\.com$|bing\.com$|yelp\.com$|tripadvisor\.|facebook\.com$|instagram\.com$|tiktok\.com$|apple\.com$|(?:chatgpt|openai|perplexity|claude)\.(?:com|ai)$|copilot\.microsoft\.com$)/i;

function object(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : null;
}

function plainText(value: unknown): string | null {
  if (typeof value !== "string" || /[<>]/u.test(value)) return null;
  return value.normalize("NFC").trim().replace(/\s+/gu, " ") || null;
}

function sourceUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1024) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password &&
        !url.search && !url.hash &&
        /^(?:[a-z\d-]+\.)+[a-z]{2,}$/i.test(url.hostname) &&
        !providerHost.test(url.hostname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function readFaqEvidence(value: unknown) {
  const faq = object(value);
  if (!faq || Object.keys(faq).length !== 3) return null;
  const source = sourceUrl(faq.sourceUrl);
  const question = plainText(faq.question);
  const answer = plainText(faq.answer);
  if (
    !source || source.length > 1024 || !question || question.length > 300 ||
    !answer || answer.length > 2000 ||
    new TextEncoder().encode(JSON.stringify(faq)).length > 8_000
  ) return null;
  return { sourceUrl: source, question, answer };
}

export function parseFaqEvidence(value: unknown) {
  if (value === undefined) return undefined;
  const evidence = readFaqEvidence(value);
  if (!evidence) {
    throw appError(
      "INVALID_AUDIT_INPUTS",
      "FAQ の出所と本文を確認してください。",
      400,
    );
  }
  return evidence;
}

const isSchemaContext = (value: unknown) =>
  value === "https://schema.org" || value === "https://schema.org/";

export function compareFaq(
  document: JsonObject | null | undefined,
  evidence: ReturnType<typeof readFaqEvidence>,
): "match" | "differs" | "unknown" {
  if (!evidence || !document || !isSchemaContext(document["@context"])) {
    return "unknown";
  }

  const graph = Array.isArray(document["@graph"]) ? document["@graph"] : [];
  const candidates = [document, ...graph.map(object)].filter((node) =>
    node?.["@type"] === "FAQPage"
  );
  const page = candidates[0];
  if (
    candidates.length !== 1 || !page ||
    ("@context" in page && !isSchemaContext(page["@context"])) ||
    ("url" in page && sourceUrl(page.url) !== evidence.sourceUrl)
  ) return "unknown";

  const entries = Array.isArray(page.mainEntity)
    ? page.mainEntity
    : [page.mainEntity];
  if (!entries.length) return "unknown";

  const seenQuestions = new Set<string>();
  let matchedAnswer: string | null = null;
  for (const entry of entries) {
    const item = object(entry);
    const accepted = object(item?.acceptedAnswer);
    const question = plainText(item?.name);
    const answer = plainText(accepted?.text);
    if (
      item?.["@type"] !== "Question" || accepted?.["@type"] !== "Answer" ||
      "@context" in item || "@context" in accepted ||
      !question || !answer || seenQuestions.has(question)
    ) return "unknown";
    seenQuestions.add(question);
    if (question === evidence.question) matchedAnswer = answer;
  }
  return matchedAnswer === evidence.answer ? "match" : "differs";
}
