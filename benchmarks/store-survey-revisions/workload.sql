\set store_number random(1, :store_count)
SELECT api.internal_get_owner_survey_revisions_v2(
    md5('p2-owner-' || CAST(:store_number AS text))::uuid,
    md5('p2-store-' || CAST(:store_number AS text))::uuid
);
