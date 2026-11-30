FROM denoland/deno:bin-2.9.8 AS deno
FROM supabase/postgres:17.6.1.136

COPY --from=deno /deno /usr/local/bin/deno
WORKDIR /community
COPY supabase/functions/_shared/ai-credentials.ts supabase/functions/_shared/
COPY deploy/self-hosted/rotate-credentials.ts deploy/self-hosted/
USER postgres
ENTRYPOINT ["deno", "run", "--no-config", "--cached-only", "--no-prompt", "--allow-env=AI_CREDENTIALS_MASTER_KEY_V1,AI_CREDENTIALS_MASTER_KEYS,AI_CREDENTIALS_ACTIVE_KEY_VERSION,PGHOST,PGPORT,PGDATABASE,PGUSER,PGPASSWORD", "--allow-run=psql", "/community/deploy/self-hosted/rotate-credentials.ts"]
