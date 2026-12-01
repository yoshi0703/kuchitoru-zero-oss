import {
  type CredentialRotationStore,
  type CredentialRow,
  rotateCredentials,
} from "../../../deploy/self-hosted/rotate-credentials.ts";
import { VersionedCredentialCipher } from "../_shared/ai-credentials.ts";
import { assertEquals, assertRejects } from "./assert.ts";

const STORE = "11111111-1111-4111-8111-111111111111";
const DOMAIN_BY_KIND = [
  ["ai", "anthropic", "anthropic"],
  ["ai", "deepseek", "deepseek"],
  ["ai", "gemini", "gemini"],
  ["ai", "openai", "openai"],
  ["ai", "xai", "xai"],
  ["integration", "dataforseo", "integration:dataforseo"],
  ["integration", "google_business", "integration:google_business"],
  ["integration", "instagram", "integration:instagram"],
] as const;

function key(byte: number): string {
  return btoa(String.fromCharCode(...new Uint8Array(32).fill(byte)));
}

async function cipher(activeVersion: number, first = key(1), second = key(2)) {
  return await VersionedCredentialCipher.fromBase64Keys(
    new Map([[1, first], [2, second]]),
    activeVersion,
  );
}

async function oldRows(): Promise<CredentialRow[]> {
  const old = await cipher(1);
  return await Promise.all(
    DOMAIN_BY_KIND.map(async ([kind, provider, domain]) => ({
      kind,
      storeId: STORE,
      provider,
      ...await old.encrypt(`disposable-fixture:${provider}`, STORE, domain),
    })),
  );
}

class FixtureStore implements CredentialRotationStore {
  writes = 0;
  beforeReplace?: () => Promise<void>;
  readonly rows: CredentialRow[];

  constructor(rows: CredentialRow[]) {
    this.rows = rows;
  }

  readPage(after: { kind: string; provider: string } | null) {
    const position = after
      ? this.rows.findIndex((row) =>
        row.kind === after.kind && row.provider === after.provider
      ) + 1
      : 0;
    return Promise.resolve(this.rows.slice(position, position + 2));
  }

  async replacePage(
    replacements: Parameters<CredentialRotationStore["replacePage"]>[0],
  ) {
    this.writes++;
    if (this.beforeReplace) await this.beforeReplace();
    let changed = 0;
    for (const { previous, next } of replacements) {
      const index = this.rows.findIndex((row) =>
        row.kind === previous.kind && row.provider === previous.provider &&
        row.iv === previous.iv && row.ciphertext === previous.ciphertext &&
        row.keyVersion === previous.keyVersion
      );
      if (index < 0) continue;
      this.rows[index] = { ...previous, ...next };
      changed++;
    }
    return changed;
  }
}

Deno.test("key ring accepts arbitrary generations and existing version 1", async () => {
  const legacy = await VersionedCredentialCipher.fromEnvironment({
    AI_CREDENTIALS_MASTER_KEY_V1: key(1),
    AI_CREDENTIALS_ACTIVE_KEY_VERSION: "1",
  });
  const sealed = await legacy.encrypt("disposable-fixture", STORE, "openai");
  const staged = await VersionedCredentialCipher.fromEnvironment({
    AI_CREDENTIALS_MASTER_KEY_V1: key(1),
    AI_CREDENTIALS_MASTER_KEYS: `2=${key(2)},17=${key(17)}`,
    AI_CREDENTIALS_ACTIVE_KEY_VERSION: "17",
  });
  assertEquals(
    await staged.decrypt(sealed, STORE, "openai"),
    "disposable-fixture",
  );
  const newValue = await staged.encrypt("disposable-fixture", STORE, "openai");
  assertEquals(newValue.keyVersion, 17);
});

Deno.test("key ring rejects duplicates, invalid versions, and malformed keys", async () => {
  const parse = (ring: string) =>
    VersionedCredentialCipher.fromEnvironment({
      AI_CREDENTIALS_MASTER_KEY_V1: key(1),
      AI_CREDENTIALS_MASTER_KEYS: ring,
      AI_CREDENTIALS_ACTIVE_KEY_VERSION: "1",
    });
  await assertRejects(() => parse(`1=${key(1)}`), "DUPLICATE_KEY_VERSION");
  await assertRejects(
    () => parse(`2=${key(2)},2=${key(2)}`),
    "DUPLICATE_KEY_VERSION",
  );
  await assertRejects(() => parse(`2=${key(1)}`), "DUPLICATE_MASTER_KEY");
  await assertRejects(() => parse(`32768=${key(2)}`), "INVALID_KEY_VERSION");
  await assertRejects(() => parse("two=bad"), "INVALID_MASTER_KEY_RING");
  await assertRejects(
    () => parse(`2=${btoa("short")}`),
    "INVALID_MASTER_KEY_LENGTH",
  );
});

Deno.test("dry run, rotation, and retry cover AI and integrations across pages", async () => {
  const repository = new FixtureStore(await oldRows());
  const active = await cipher(2);
  const checked = await rotateCredentials("check", active, repository);
  assertEquals(checked.ok, true);
  assertEquals(checked.before.pending, DOMAIN_BY_KIND.length);
  assertEquals(repository.writes, 0);
  const rotated = await rotateCredentials("rotate", active, repository);
  assertEquals(rotated.ok, true);
  assertEquals(rotated.rotated, DOMAIN_BY_KIND.length);
  assertEquals(rotated.after.pending, 0);

  const activeOnly = await VersionedCredentialCipher.fromBase64Keys(
    new Map([[2, key(2)]]),
    2,
  );
  for (const row of repository.rows) {
    const domain = DOMAIN_BY_KIND.find(([, provider]) =>
      row.provider === provider
    )?.[2]!;
    assertEquals(
      await activeOnly.decrypt(row, row.storeId, domain),
      `disposable-fixture:${row.provider}`,
    );
  }
  const snapshot = structuredClone(repository.rows);
  assertEquals(
    (await rotateCredentials("rotate", activeOnly, repository)).rotated,
    0,
  );
  assertEquals(repository.rows, snapshot);
});

Deno.test("missing, wrong, and newer keys prevent the apply pass", async () => {
  const repository = new FixtureStore(await oldRows());
  const missing = await VersionedCredentialCipher.fromBase64Keys(
    new Map([[2, key(2)]]),
    2,
  );
  for (const active of [missing, await cipher(2, key(3))]) {
    const result = await rotateCredentials("rotate", active, repository);
    assertEquals(result.ok, false);
    assertEquals(result.before.unreadable, DOMAIN_BY_KIND.length);
    assertEquals(repository.writes, 0);
  }

  repository.rows[0] = {
    ...repository.rows[0],
    ...await (await cipher(2)).encrypt("newer-fixture", STORE, "anthropic"),
  };
  const stale = await rotateCredentials("rotate", await cipher(1), repository);
  assertEquals(stale.ok, false);
  assertEquals(stale.before.newer, 1);
  assertEquals(repository.writes, 0);
});

Deno.test("compare-and-swap conflicts leave newer concurrent credentials intact", async () => {
  const repository = new FixtureStore(await oldRows());
  const active = await cipher(2);
  const refreshed = await active.encrypt(
    "concurrent-refresh",
    STORE,
    "anthropic",
  );
  repository.beforeReplace = async () => {
    repository.beforeReplace = undefined;
    repository.rows[0] = { ...repository.rows[0], ...refreshed };
    await Promise.resolve();
  };
  const result = await rotateCredentials("rotate", active, repository);
  assertEquals(result.ok, true);
  assertEquals(result.conflicts, 1);
  assertEquals(repository.rows[0].ciphertext, refreshed.ciphertext);
  assertEquals(
    await active.decrypt(repository.rows[0], STORE, "anthropic"),
    "concurrent-refresh",
  );
});

Deno.test("a concurrent old-generation writer leaves the run incomplete and retryable", async () => {
  const repository = new FixtureStore(await oldRows());
  const old = await cipher(1);
  const active = await cipher(2);
  repository.beforeReplace = async () => {
    repository.beforeReplace = undefined;
    repository.rows[0] = {
      ...repository.rows[0],
      ...await old.encrypt("concurrent-refresh", STORE, "anthropic"),
    };
  };
  const result = await rotateCredentials("rotate", active, repository);
  assertEquals(result.ok, false);
  assertEquals(result.conflicts, 1);
  assertEquals(result.after.pending, 1);
  const retry = await rotateCredentials("rotate", active, repository);
  assertEquals(retry.ok, true);
  assertEquals(retry.rotated, 1);
  assertEquals(
    await active.decrypt(repository.rows[0], STORE, "anthropic"),
    "concurrent-refresh",
  );
});
