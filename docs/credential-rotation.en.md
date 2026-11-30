# Rotate credential encryption keys

Use the self-hosted Compose command to re-encrypt stored AI BYOK keys, Google Business Profile and Instagram OAuth tokens, and DataForSEO credentials. The process uses the existing AES-256-GCM format, generates a fresh IV per credential, and authenticates the store, provider, and key generation. It preserves connection status, provider settings, token expiry, and store ownership. The database's standard update trigger advances the row timestamp.

The command runs in a one-shot container, talks directly to the bundled database over the Compose network, and has no listening port. It prints aggregate results. The command neither contacts providers nor requires users to reconnect when the original encryption keys are available. OAuth client secrets and HMAC keys in the environment have their own rotation procedures.

Use the ingress mode of the running installation for every command in this guide. For HTTPS installations, use `./scripts/self-host.sh --https` with the same HTTPS environment as startup.

## Stage the next key

1. Upgrade to a version that includes this command while leaving the existing active generation in place. Apply it with `./scripts/self-host.sh up`.
2. Back up the database and securely store each encryption key required to restore that backup. Generate a new 32-byte key with a cryptographic random generator such as `openssl rand -base64 32`. Capture it directly in a protected file or secret manager so the value stays out of terminal output and shell history.
3. In `deploy/self-hosted/supabase/.env`, add the new generation to `AI_CREDENTIALS_MASTER_KEYS`. Use the format below, replacing each placeholder with its own standard Base64 value. Leave the existing keys and active version configured.

   ```dotenv
   AI_CREDENTIALS_ACTIVE_KEY_VERSION=1
   AI_CREDENTIALS_MASTER_KEYS=2=<base64-for-version-2>
   ```

   Keep the bootstrap-generated `AI_CREDENTIALS_MASTER_KEY_V1` in place for version 1. Additional generations use comma-separated `version=key` entries. Version numbers must be unique integers from 1 through 32767. Always use a higher version with fresh key material. Keep the preceding entries in the ring and never replace a key under an existing version number.

4. Run the dry check to confirm the staged configuration can decrypt the current rows.

   ```bash
   ./scripts/self-host.sh credentials check
   ```

## Switch new writes and rotate

1. Set `AI_CREDENTIALS_ACTIVE_KEY_VERSION` to the new version and run `./scripts/self-host.sh up` again. Make sure every process that can write credentials has picked up this configuration before proceeding. For replicas or separate workers, restart each separately and let requests and jobs from the preceding deployment finish. If you cannot verify which generation the writers use, keep the old keys loaded.
2. Run the check and rotation:

   ```bash
   ./scripts/self-host.sh credentials check
   ./scripts/self-host.sh credentials rotate
   ```

   The dry check authenticates every existing ciphertext without writing to the database. An exit code of 0 allows rotation even when `before.pending` is positive. The rotation prechecks the existing rows, commits batches of up to 100, and verifies the result. Each update requires the exact stored ciphertext, IV, and generation it initially read. A concurrent credential change or deletion wins that race. The rotation can report conflicts and still succeed if the final scan finds every remaining credential readable on the active generation.

3. Before retiring any keys, run the check again. Require `ok: true` with `after.pending`, `after.unreadable`, and `after.newer` all zero. Keep previous keys available while any older application instance or in-flight request can still use them.
4. Remove obsolete entries from the live configuration and run `./scripts/self-host.sh up`. This can include removing `AI_CREDENTIALS_MASTER_KEY_V1` once all live rows have moved away from version 1. Run the dry check once more against the remaining ring. Keep separate, restricted copies of keys still required to restore retained backups.

## Resume a blocked or interrupted run

- `unreadable` means a stored generation is missing, a key differs from the original, or an encrypted row could not be authenticated. Restore the exact key for each affected generation. If a key is unavailable, restore from a backup with the matching key set or have the affected integration credentials replaced through the application before retiring the generation.
- `newer` means a row is already written with a generation higher than the configured active version. Restore the newer configuration on all writers. After any rows are written under a new generation, a rollback must keep readers compatible with that generation and retain its key.
- A nonzero `after.pending` means that some rows still use an earlier generation. Check for old writers, then rerun `credentials rotate` with the same active version and complete key ring. Already-rotated rows retain their ciphertext.
- `CREDENTIAL_ROTATION_INCOMPLETE` covers interrupted runs and database failures. Earlier batches may already have committed. Correct the database or container problem and rerun the same command with the full ring. Restore from backups only with the keys that match the restored data.
