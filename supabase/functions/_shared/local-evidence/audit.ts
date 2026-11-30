import type { JsonObject } from "../types.ts";

const fields = ["name", "address", "phone", "website"] as const;
type Field = typeof fields[number];

function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : {};
}

function text(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function address(value: unknown): string | null {
  const row = object(value);
  const lines = row.addressLines ?? row.address_lines;
  return text(
    value,
    [
      text(row.postalCode, row.postal_code),
      text(row.addressRegion, row.administrativeArea, row.administrative_area),
      text(row.addressLocality, row.locality),
      text(row.streetAddress),
      text(row.addressCountry, row.regionCode, row.region_code),
      ...(Array.isArray(lines) ? lines.map((line) => text(line)) : []),
    ].filter(Boolean).join(" "),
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
  return field === "address"
    ? clean.replace(/\s+/gu, "")
    : clean.replace(/\s+/gu, " ");
}

export function auditLocalEvidence(input: JsonObject, evaluatedAt: string) {
  const store = object(input.store);
  const profile = object(input.profile);
  const snapshot = object(input.jsonLd);
  const owned = object(profile.document);
  const jsonLd = object(snapshot.document);
  const phone = object(owned.phoneNumbers ?? owned.phone_numbers);
  const profileValues = {
    name: text(
      owned.businessName,
      owned.business_name,
      owned.name,
      owned.title,
    ),
    address: address(owned.address ?? owned.storefrontAddress),
    phone: text(phone.primaryPhone, phone.primary_phone, owned.phone),
    website: text(owned.websiteUri, owned.website_uri, owned.website_url),
  };
  const storeValues = {
    name: text(store.name),
    address: text(store.address),
    phone: null,
    website: text(store.website_url),
  };
  const schemaValues = {
    name: text(jsonLd.name),
    address: address(jsonLd.address),
    phone: text(jsonLd.telephone),
    website: text(jsonLd.url),
  };
  const schemaKeys = {
    name: "name",
    address: "address",
    phone: "telephone",
    website: "url",
  };
  const snapshotId = text(snapshot.id);
  const snapshotSource = snapshotId
    ? {
      source: "saved_jsonld",
      recordId: snapshotId,
      recordedAt: text(snapshot.updated_at, snapshot.created_at),
      savedStatus: text(snapshot.status),
      schemaType: text(jsonLd["@type"]),
      validationIssueCount: Array.isArray(snapshot.validation_errors)
        ? snapshot.validation_errors.length
        : null,
    }
    : null;
  return {
    evaluatedAt,
    snapshot: snapshotSource,
    checks: fields.map((field) => {
      const ownedValue = profileValues[field] ?? storeValues[field];
      const ownedComparable = normalized(field, ownedValue);
      const schemaComparable = normalized(field, schemaValues[field]);
      return {
        field,
        owned: ownedValue === null ? null : {
          value: ownedValue,
          source: profileValues[field] ? "workspace_profile" : "store_settings",
          recordedAt: profileValues[field]
            ? text(profile.updated_at)
            : text(store.updated_at),
          inputSource: profileValues[field] ? text(profile.source) : null,
        },
        jsonLdValue: schemaValues[field],
        status: ownedComparable === null || !snapshotSource
          ? "unknown"
          : !Object.hasOwn(jsonLd, schemaKeys[field])
          ? "missing"
          : schemaComparable === null
          ? "invalid"
          : ownedComparable === schemaComparable
          ? "match"
          : "differs",
      };
    }),
    externalChecks: [
      { check: "live_website_jsonld", status: "unknown" },
      { check: "search_indexing", status: "unknown" },
      { check: "external_citations", status: "unknown" },
      { check: "ai_visibility", status: "unknown" },
    ],
  };
}
