import { appError } from "../http.ts";
import type { JsonObject } from "../types.ts";
import { compareFaq, parseFaqEvidence, readFaqEvidence } from "./faq.ts";

const fields = ["name", "address", "phone", "website"] as const;
type Field = typeof fields[number];

function object(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function schemaAddress(value: unknown): string | null {
  const row = object(value);
  if (!row) return text(value);
  return text(
    [
      row.postalCode,
      row.addressRegion,
      row.addressLocality,
      row.streetAddress,
      row.addressCountry,
    ].map(text).filter(Boolean).join(" "),
  );
}

function normalized(field: Field, value: string | null): string | null {
  if (!value) return null;
  const clean = value.normalize("NFKC").trim().toLowerCase();
  if (field === "phone") {
    const phone = clean.replace(/[\s().-]/gu, "");
    return /^\+?\d{7,15}$/.test(phone) ? phone : null;
  }
  if (field === "website") {
    try {
      const url = new URL(value);
      return ["http:", "https:"].includes(url.protocol) && !url.username &&
          !url.password
        ? url.href
        : null;
    } catch {
      return null;
    }
  }
  return text(
    field === "address"
      ? clean.replace(/\s+/gu, "")
      : clean.replace(/\s+/gu, " "),
  );
}

export function parseAuditInputs(body: JsonObject) {
  const nap = object(body.nap);
  const jsonLd = object(body.jsonLd);
  if (body.attested !== true) {
    throw appError(
      "AUDIT_ATTESTATION_REQUIRED",
      "入力データの出所を確認してください。",
      400,
    );
  }
  if (
    Object.keys(body).some((key) =>
      ![
        "nap",
        "jsonLd",
        "faq",
        "verifySettings",
        "expectedRevision",
        "attested",
        "expectedSettingsVersion",
      ]
        .includes(key)
    ) ||
    !nap ||
    Object.keys(nap).some((key) => !fields.some((field) => field === key)) ||
    (body.jsonLd !== null && !jsonLd) ||
    typeof body.verifySettings !== "boolean" ||
    (body.expectedRevision !== null &&
      (typeof body.expectedRevision !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          body.expectedRevision,
        )))
  ) {
    throw appError(
      "INVALID_AUDIT_INPUTS",
      "監査の入力を確認してください。",
      400,
    );
  }

  const expectedSettingsVersion = body.verifySettings
    ? text(body.expectedSettingsVersion)
    : null;
  if (
    body.verifySettings &&
    (!expectedSettingsVersion ||
      !Number.isFinite(Date.parse(expectedSettingsVersion)))
  ) {
    throw appError(
      "AUDIT_SETTINGS_CHANGED",
      "店舗設定を再確認してください。",
      409,
    );
  }
  const normalizedNap: Partial<Record<Field, string>> = {};
  for (const field of fields) {
    if (!(field in nap)) continue;
    const value = text(nap[field]);
    if (value && value.length <= 2048 && normalized(field, value)) {
      normalizedNap[field] = value;
    } else {
      throw appError(
        "INVALID_AUDIT_INPUTS",
        "店舗名、住所、電話番号または URL を確認してください。",
        400,
      );
    }
  }
  if (new TextEncoder().encode(JSON.stringify(normalizedNap)).length > 7900) {
    throw appError(
      "INVALID_AUDIT_INPUTS",
      "店舗情報のサイズを確認してください。",
      400,
    );
  }
  if (
    jsonLd && new TextEncoder().encode(JSON.stringify(jsonLd)).length > 40_000
  ) {
    throw appError(
      "INVALID_AUDIT_INPUTS",
      "JSON-LD のサイズを確認してください。",
      400,
    );
  }

  const faq = parseFaqEvidence(body.faq);
  return {
    ...(faq ? { faq } : {}),
    nap: normalizedNap,
    jsonLd,
    verifySettings: body.verifySettings,
    expectedSettingsVersion,
    expectedRevision: body.expectedRevision as string | null,
  };
}

function evidenceProvenance(source: string, timestamp: string) {
  return { basis: "owner_attestation", source, timestamp, unknown: false };
}
const unknownProvenance = {
  basis: null,
  source: null,
  timestamp: null,
  unknown: true,
};

export function auditLocalEvidence(input: JsonObject, evaluatedAt: string) {
  const stored = object(input.record);
  const provenance = object(stored?.provenance);
  const revision = text(stored?.revision);
  const timestamp = text(provenance?.timestamp);
  const record =
    revision && timestamp && Number.isFinite(Date.parse(timestamp)) &&
      provenance?.basis === "owner_attestation" &&
      provenance.source === "owner_attested_audit" &&
      provenance.unknown === false
      ? {
        revision,
        timestamp,
        nap: object(stored?.nap) ?? {},
        jsonLd: object(stored?.jsonLd),
        faq: readFaqEvidence(stored?.faq),
        settings: object(stored?.attestedSettings) ?? {},
        settingsAttested: stored?.settingsAttested === true,
      }
      : null;
  const canEdit = input.canEdit === true;
  const jsonLd = record?.jsonLd;
  const faqStatus = compareFaq(jsonLd, record?.faq ?? null);
  const settingsToConfirm = object(input.settingsToConfirm);
  const exactSetting = (key: string) => {
    const value = settingsToConfirm?.[key];
    return typeof value === "string" ? value : null;
  };
  const schemaValues = {
    name: text(jsonLd?.name),
    address: schemaAddress(jsonLd?.address),
    phone: text(jsonLd?.telephone),
    website: text(jsonLd?.url),
  };
  const schemaKeys = {
    name: "name",
    address: "address",
    phone: "telephone",
    website: "url",
  };
  return {
    evaluatedAt,
    canEdit,
    editor: canEdit
      ? {
        revision: record?.revision ?? null,
        settingsVersion: text(input.settingsVersion),
        settingsToConfirm: settingsToConfirm
          ? {
            name: exactSetting("name"),
            address: exactSetting("address"),
            website: exactSetting("website"),
          }
          : null,
        nap: record?.nap ?? {},
        jsonLd: jsonLd ?? null,
        faq: record?.faq ?? null,
        verifySettings: record?.settingsAttested ?? false,
      }
      : null,
    snapshot: record && jsonLd
      ? {
        recordId: record.revision,
        schemaType: text(jsonLd["@type"]),
        provenance: evidenceProvenance(
          "owner_supplied_jsonld",
          record.timestamp,
        ),
      }
      : null,
    checks: fields.map((field) => {
      const manual = text(record?.nap[field]);
      const settings = record?.settingsAttested && field !== "phone"
        ? text(record.settings[field])
        : null;
      const ownedValue = manual ?? settings;
      const ownedComparable = normalized(field, ownedValue);
      const schemaComparable = normalized(field, schemaValues[field]);
      return {
        field,
        owned: record && ownedValue && ownedComparable
          ? {
            value: ownedValue,
            provenance: evidenceProvenance(
              manual ? "owner_entered_nap" : "owner_attested_store_settings",
              record.timestamp,
            ),
          }
          : null,
        jsonLdValue: schemaValues[field],
        status: !ownedComparable || !jsonLd
          ? "unknown"
          : !Object.hasOwn(jsonLd, schemaKeys[field])
          ? "missing"
          : !schemaComparable
          ? "invalid"
          : ownedComparable === schemaComparable
          ? "match"
          : "differs",
      };
    }),
    faqComparison: record?.faq && faqStatus !== "unknown"
      ? {
        status: faqStatus,
        provenance: evidenceProvenance(record.faq.sourceUrl, record.timestamp),
      }
      : { status: "unknown", provenance: unknownProvenance },
    externalChecks: [
      "live_website_jsonld",
      "search_indexing",
      "external_citations",
      "ai_visibility",
    ].map((check) => ({
      check,
      status: "unknown",
      provenance: unknownProvenance,
    })),
  };
}
