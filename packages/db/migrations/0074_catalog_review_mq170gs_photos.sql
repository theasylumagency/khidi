-- Owner decision 2026-12-02: WP 7393 is the MQ170GS the store actually sold; WP 7171 is the record
-- the store page (at-7171) is mapped to, and its data was entered by mistake. 7393 has no catalog row,
-- so the follow-up review of 7171 carries the reviewer's 7393 corrections. Her photos of the machine
-- were uploaded on the 7393 card; this links them to the 7171 card as well, after its existing photos,
-- so she can select them there. Nothing is copied or removed; it is a no-op where either product or
-- the uploads are absent. Photos hidden by an operator test reset stay hidden.
INSERT INTO catalog_review_photo_links (batch_id, product_id, photo_id, position)
SELECT dst.batch_id, dst.id, l.photo_id,
       COALESCE((SELECT max(x.position) FROM catalog_review_photo_links x WHERE x.product_id = dst.id), 0)
         + row_number() OVER (PARTITION BY dst.id ORDER BY l.position)
FROM catalog_legacy_products src
JOIN catalog_review_photo_links l ON l.product_id = src.id
JOIN catalog_review_photos ph ON ph.id = l.photo_id AND ph.batch_id = l.batch_id AND ph.source_url LIKE 'review:%'
JOIN catalog_legacy_products dst ON dst.batch_id = src.batch_id AND dst.wordpress_id = 7171
WHERE src.wordpress_id = 7393
  AND NOT EXISTS (SELECT 1 FROM catalog_review_photo_links y WHERE y.product_id = dst.id AND y.photo_id = l.photo_id)
  AND NOT EXISTS (
    SELECT 1 FROM catalog_review_photo_work w
    JOIN catalog_review_photo_test_resets r ON r.product_id = w.product_id AND r.actor_id = w.actor_id
    WHERE w.product_id = src.id AND w.photo_id = l.photo_id AND w.kind IN ('UPLOAD', 'ACCEPT') AND w.created_at <= r.cutoff_at);
