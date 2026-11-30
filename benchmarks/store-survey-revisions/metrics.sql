SELECT jsonb_build_object(
    'tables', (
        SELECT jsonb_object_agg(stats.schemaname || '.' || stats.relname,
            jsonb_build_object(
                'seq_scan', stats.seq_scan,
                'idx_scan', coalesce(stats.idx_scan, 0),
                'heap_blks_hit', io.heap_blks_hit,
                'heap_blks_read', io.heap_blks_read,
                'idx_blks_hit', coalesce(io.idx_blks_hit, 0),
                'idx_blks_read', coalesce(io.idx_blks_read, 0),
                'toast_blks_hit', coalesce(io.toast_blks_hit, 0),
                'toast_blks_read', coalesce(io.toast_blks_read, 0),
                'tidx_blks_hit', coalesce(io.tidx_blks_hit, 0),
                'tidx_blks_read', coalesce(io.tidx_blks_read, 0)
            ))
        FROM pg_stat_user_tables AS stats
        JOIN pg_statio_user_tables AS io USING (relid)
        WHERE stats.relid IN ('api.stores'::regclass, 'private.store_survey_revisions'::regclass)
    ),
    'indexes', (
        SELECT jsonb_object_agg(schemaname || '.' || indexrelname,
            jsonb_build_object(
                'idx_scan', idx_scan,
                'idx_tup_read', idx_tup_read,
                'idx_tup_fetch', idx_tup_fetch
            ))
        FROM pg_stat_user_indexes
        WHERE relid IN ('api.stores'::regclass, 'private.store_survey_revisions'::regclass)
    )
);
