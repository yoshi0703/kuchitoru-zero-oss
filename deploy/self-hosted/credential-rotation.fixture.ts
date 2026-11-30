import { VersionedCredentialCipher } from "../../supabase/functions/_shared/ai-credentials.ts";

const key = Deno.env.get("AI_CREDENTIALS_MASTER_KEY_V1");
if (!key) throw new Error("FIXTURE_KEY_REQUIRED");
const cipher = await VersionedCredentialCipher.fromBase64Keys(
  new Map([[1, key]]),
  1,
);

for (let index = 1; index <= 15; index++) {
  const store = `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`;
  for (const provider of ["anthropic", "deepseek", "gemini", "openai", "xai"]) {
    const { ciphertext, iv } = await cipher.encrypt(
      "synthetic-fixture-only",
      store,
      provider,
    );
    console.log(
      `INSERT INTO private.store_ai_provider_connections
       (store_id, provider, credential_ciphertext, credential_iv, key_version, key_last4, status, is_active, model)
       VALUES ('${store}', '${provider}', '${ciphertext}', '${iv}', 1, 'only', 'invalid', false, 'fixture-model');`,
    );
  }
  for (const provider of ["dataforseo", "google_business", "instagram"]) {
    const { ciphertext, iv } = await cipher.encrypt(
      "synthetic-fixture-only",
      store,
      `integration:${provider}`,
    );
    const expiry = provider === "dataforseo"
      ? "NULL"
      : "'2099-01-01T00:00:00Z'";
    console.log(
      `INSERT INTO private.meo_provider_connections
       (store_id, provider, credential_ciphertext, credential_iv, key_version, status, expires_at, last_error_code)
       VALUES ('${store}', '${provider}', '${ciphertext}', '${iv}', 1, 'error', ${expiry}, 'FIXTURE_RETRY');`,
    );
  }
}
