import {
  type EncryptedCredential,
  VersionedCredentialCipher,
} from "../../supabase/functions/_shared/ai-credentials.ts";

type Cursor = { storeId: string; kind: "ai" | "integration"; provider: string };
export type CredentialRow = Cursor & EncryptedCredential;
type Replacement = { previous: CredentialRow; next: EncryptedCredential };

export interface CredentialRotationStore {
  readPage(after: Cursor | null): Promise<CredentialRow[]>;
  replacePage(replacements: Replacement[]): Promise<number>;
}

type Summary = {
  scanned: number;
  pending: number;
  unreadable: number;
  newer: number;
};

async function visitPages(
  store: CredentialRotationStore,
  visit: (rows: CredentialRow[]) => Promise<void>,
): Promise<void> {
  let cursor: Cursor | null = null;
  for (;;) {
    const rows = await store.readPage(cursor);
    if (!rows.length) return;
    await visit(rows);
    const { storeId, kind, provider } = rows[rows.length - 1];
    cursor = { storeId, kind, provider };
  }
}

function domain(row: CredentialRow): string {
  return row.kind === "ai" ? row.provider : `integration:${row.provider}`;
}

async function inspect(
  cipher: VersionedCredentialCipher,
  store: CredentialRotationStore,
): Promise<Summary> {
  const result = { scanned: 0, pending: 0, unreadable: 0, newer: 0 };
  await visitPages(store, async (rows) => {
    for (const row of rows) {
      result.scanned++;
      if (row.keyVersion < cipher.activeVersion) result.pending++;
      if (row.keyVersion > cipher.activeVersion) result.newer++;
      try {
        await cipher.decrypt(row, row.storeId, domain(row));
      } catch {
        result.unreadable++;
      }
    }
  });
  return result;
}

export async function rotateCredentials(
  mode: "check" | "rotate",
  cipher: VersionedCredentialCipher,
  store: CredentialRotationStore,
) {
  const before = await inspect(cipher, store);
  const blocked = before.unreadable > 0 || before.newer > 0;
  const result = {
    mode,
    activeVersion: cipher.activeVersion,
    before,
    rotated: 0,
    conflicts: 0,
    after: before,
    ok: !blocked,
  };
  if (mode === "check" || blocked || before.pending === 0) return result;

  await visitPages(store, async (rows) => {
    const replacements: Replacement[] = [];
    for (const row of rows) {
      if (row.keyVersion >= cipher.activeVersion) continue;
      const plaintext = await cipher.decrypt(row, row.storeId, domain(row));
      const next = await cipher.encrypt(plaintext, row.storeId, domain(row));
      replacements.push({ previous: row, next });
    }
    if (replacements.length) {
      const changed = await store.replacePage(replacements);
      result.rotated += changed;
      result.conflicts += replacements.length - changed;
    }
  });

  result.after = await inspect(cipher, store);
  result.ok = result.after.pending === 0 && result.after.unreadable === 0 &&
    result.after.newer === 0;
  return result;
}

// Only the pagination cursor is bound as a SQL parameter. Encrypted batches
// use COPY data so the payload stays out of statement and bind-parameter logs.
const CURSOR_INPUT = "convert_from(decode($1, 'base64'), 'UTF8')::jsonb";
const BATCH_INPUT =
  "convert_from(decode((select payload from pg_temp.rotation_input), 'base64'), 'UTF8')::jsonb";
const PG_VARIABLES = ["PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD"];
const APP_VARIABLES = [
  "AI_CREDENTIALS_MASTER_KEY_V1",
  "AI_CREDENTIALS_MASTER_KEYS",
  "AI_CREDENTIALS_ACTIVE_KEY_VERSION",
];

const READ_PAGE = `
with credentials as (
  select store_id, 'ai' as kind, provider, credential_ciphertext, credential_iv, key_version
  from private.store_ai_provider_connections
  union all
  select store_id, 'integration' as kind, provider, credential_ciphertext, credential_iv, key_version
  from private.meo_provider_connections
), cursor_position as (
  select * from jsonb_to_recordset(${CURSOR_INPUT}) as t("storeId" uuid, kind text, provider text)
), page as (
  select credential.store_id as "storeId", credential.kind, credential.provider,
    credential.credential_ciphertext as ciphertext, credential.credential_iv as iv,
    credential.key_version as "keyVersion"
  from credentials as credential
  left join cursor_position as cursor on true
  where cursor."storeId" is null or
    (credential.store_id, credential.kind, credential.provider)
    > (cursor."storeId", cursor.kind, cursor.provider)
  order by credential.store_id, credential.kind, credential.provider
  limit 100
)
select coalesce(jsonb_agg(page order by "storeId", kind, provider), '[]'::jsonb) from page
`;

const casMatches = `
  credential.store_id = item."storeId" and credential.provider = item.provider
    and credential.key_version = item."oldVersion"
    and credential.credential_ciphertext = item."oldCiphertext"
    and credential.credential_iv = item."oldIv"
    and item."keyVersion" > item."oldVersion"
`;

const REPLACE_PAGE = `
with batch as materialized (
  select * from jsonb_to_recordset(${BATCH_INPUT}) as t(
    "storeId" uuid, kind text, provider text, "oldVersion" smallint, "oldCiphertext" text,
    "oldIv" text, "keyVersion" smallint, ciphertext text, iv text
  )
), ai_changed as (
  update private.store_ai_provider_connections as credential
  set key_version = item."keyVersion", credential_ciphertext = item.ciphertext,
    credential_iv = item.iv
  from batch as item
  where item.kind = 'ai' and ${casMatches}
  returning 1
), integration_changed as (
  update private.meo_provider_connections as credential
  set key_version = item."keyVersion", credential_ciphertext = item.ciphertext,
    credential_iv = item.iv
  from batch as item
  where item.kind = 'integration' and ${casMatches}
  returning 1
)
select (select count(*) from ai_changed) + (select count(*) from integration_changed)
`;

export class PostgresCredentialRotationStore
  implements CredentialRotationStore {
  readonly #env: Record<string, string>;

  constructor(connection: Record<string, string>) {
    this.#env = {
      ...connection,
      PGCONNECT_TIMEOUT: "5",
      PGAPPNAME: "community_credential_rotation",
      PGOPTIONS:
        "-c search_path=pg_catalog -c statement_timeout=15000 -c lock_timeout=4000",
    };
  }

  async #query(script: string): Promise<unknown> {
    const child = new Deno.Command("psql", {
      args: [
        "--no-psqlrc",
        "--no-password",
        "--quiet",
        "--tuples-only",
        "--no-align",
        "--set=ON_ERROR_STOP=1",
      ],
      clearEnv: true,
      env: this.#env,
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const output = child.output();
    const input = new Response(script).body!;
    const [result, written] = await Promise.allSettled([
      output,
      input.pipeTo(child.stdin),
    ]);
    if (
      result.status !== "fulfilled" || !result.value.success ||
      written.status !== "fulfilled"
    ) throw new Error("DATABASE_OPERATION_FAILED");
    return JSON.parse(new TextDecoder().decode(result.value.stdout));
  }

  async readPage(after: Cursor | null): Promise<CredentialRow[]> {
    const cursor = new TextEncoder().encode(
      JSON.stringify(after ? [after] : []),
    )
      .toBase64();
    return await this.#query(
      `${READ_PAGE}\n\\bind ${cursor}\n\\g\n`,
    ) as CredentialRow[];
  }

  async replacePage(replacements: Replacement[]): Promise<number> {
    const batch = replacements.map(({ previous, next }) => ({
      ...next,
      storeId: previous.storeId,
      kind: previous.kind,
      provider: previous.provider,
      oldVersion: previous.keyVersion,
      oldCiphertext: previous.ciphertext,
      oldIv: previous.iv,
    }));
    const payload = new TextEncoder().encode(JSON.stringify(batch)).toBase64();
    return await this.#query(`
begin;
create temporary table rotation_input (payload text not null) on commit drop;
\\copy pg_temp.rotation_input (payload) from stdin
${payload}
\\.
${REPLACE_PAGE};
commit;
`) as number;
  }
}

if (import.meta.main) {
  const [mode] = Deno.args;
  if (Deno.args.length !== 1 || (mode !== "check" && mode !== "rotate")) {
    console.error("Usage: credentials {check|rotate}");
    Deno.exit(2);
  }
  const appEnv = Object.fromEntries(
    APP_VARIABLES.map((name) => [name, Deno.env.get(name)]),
  );
  let cipher: VersionedCredentialCipher;
  try {
    cipher = await VersionedCredentialCipher.fromEnvironment(appEnv);
  } catch {
    console.error(JSON.stringify({ ok: false, error: "INVALID_KEY_RING" }));
    Deno.exit(1);
  }
  try {
    const database = Object.fromEntries(PG_VARIABLES.map((name) => {
      const value = Deno.env.get(name);
      if (value === undefined) throw new Error("MISSING_DATABASE_SETTINGS");
      return [name, value];
    }));
    const result = await rotateCredentials(
      mode,
      cipher,
      new PostgresCredentialRotationStore(database),
    );
    console.log(JSON.stringify(result));
    if (!result.ok) Deno.exit(1);
  } catch {
    // Never pass through PostgreSQL, WebCrypto, or subprocess error details.
    console.error(
      JSON.stringify({ ok: false, error: "CREDENTIAL_ROTATION_INCOMPLETE" }),
    );
    Deno.exit(1);
  }
}
