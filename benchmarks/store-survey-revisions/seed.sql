BEGIN;
INSERT INTO auth.users (id)
SELECT md5('p2-owner-' || n)::uuid
FROM generate_series(1, :store_count) AS stores(n);

INSERT INTO api.stores (id, owner_id, public_slug, name, created_at, updated_at)
SELECT md5('p2-store-' || n)::uuid, md5('p2-owner-' || n)::uuid,
       'p2-bench-store-' || n, 'Synthetic store ' || n,
       '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z'
FROM generate_series(1, :store_count) AS stores(n);

INSERT INTO private.store_survey_revisions (store_id, revision, config_json, created_at)
SELECT store.id, rev.n,
       store.survey_config_json ||
           jsonb_build_object('revision', rev.n, 'title', store.name),
       '2025-01-01T00:00:00Z'::timestamptz + rev.n * interval '1 day'
FROM api.stores AS store
CROSS JOIN generate_series(1, 5) AS rev(n)
ORDER BY store.public_slug, rev.n;

UPDATE api.stores AS store
SET survey_config_json = revision.config_json
FROM private.store_survey_revisions AS revision
WHERE revision.store_id = store.id AND revision.revision = 5;
COMMIT;

ANALYZE api.stores;
ANALYZE private.store_survey_revisions;
