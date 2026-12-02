-- ADR-022: a product reviewed in an earlier pilot round may return in a later round.
-- No existing row is rewritten. Entries written before this migration keep round_no NULL,
-- which means the first round that contains the product.

ALTER TABLE catalog_feedback_round_cards DROP CONSTRAINT catalog_feedback_round_cards_wordpress_id_key;
ALTER TABLE catalog_feedback_round_cards ADD CONSTRAINT catalog_feedback_round_cards_round_wordpress_key
  UNIQUE (round_no, wordpress_id);
CREATE INDEX catalog_feedback_round_cards_wordpress ON catalog_feedback_round_cards(wordpress_id, round_no);

ALTER TABLE catalog_feedback_entries ADD COLUMN round_no integer CHECK (round_no > 0);
DROP INDEX catalog_feedback_one_submission;
CREATE UNIQUE INDEX catalog_feedback_one_submission ON catalog_feedback_entries(product_id, COALESCE(round_no, 0))
  WHERE submitted;

-- The latest submission is the editorial authority; earlier submissions stay as history.
-- A product counts as frozen-but-unfinished only when its latest round is closed or decided.
CREATE OR REPLACE VIEW catalog_v1_editorial AS
SELECT i.sku_id, i.external_id, i.wordpress_id, i.baseline, p.id AS review_id,
       done.id AS submission_id, done.actor_id, done.created_at AS reviewed_at,
       done.revision, COALESCE(changes.fields, '{}'::jsonb) AS approved_fields,
       CASE WHEN done.id IS NULL AND latest.id IS NULL THEN 'IMPORTED'
            WHEN done.id IS NULL AND EXISTS (SELECT 1 FROM catalog_feedback_round_cards rc
              WHERE rc.wordpress_id=i.wordpress_id
                AND rc.round_no=(SELECT max(lr.round_no) FROM catalog_feedback_round_cards lr WHERE lr.wordpress_id=i.wordpress_id)
                AND (EXISTS (SELECT 1 FROM catalog_feedback_round_closures cl WHERE cl.round_no=rc.round_no)
                     OR EXISTS (SELECT 1 FROM catalog_feedback_round_decisions d WHERE d.round_no=rc.round_no)))
              THEN 'NEEDS_UPDATE'
            WHEN done.id IS NULL THEN 'IN_REVIEW'
            WHEN changes.complete_fields = 6 AND jsonb_typeof(done.response->'answers') = 'array'
                 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(
                   CASE jsonb_typeof(done.response->'answers') WHEN 'array' THEN done.response->'answers' ELSE '[]' END
                 ) a WHERE a->>'state' IS DISTINCT FROM 'KNOWN') THEN 'VERIFIED'
            ELSE 'NEEDS_UPDATE' END AS editorial_state
FROM catalog_v1_items i
JOIN catalog_v1_source s ON s.id=i.source_id
LEFT JOIN catalog_legacy_products p ON p.batch_id=s.batch_id AND p.wordpress_id=i.wordpress_id
LEFT JOIN LATERAL (SELECT e.id FROM catalog_feedback_entries e WHERE e.product_id=p.id
                   ORDER BY e.revision DESC LIMIT 1) latest ON true
LEFT JOIN LATERAL (SELECT e.* FROM catalog_feedback_entries e WHERE e.product_id=p.id AND e.submitted
                   ORDER BY e.revision DESC LIMIT 1) done ON true
LEFT JOIN LATERAL (
  SELECT jsonb_object_agg(f.key,f.value->'value') AS fields, count(*) AS complete_fields
  FROM jsonb_each(CASE jsonb_typeof(done.response->'fields') WHEN 'object'
                  THEN done.response->'fields' ELSE '{}' END) f
  WHERE (NOT (done.response ? 'assortment') OR done.response->>'assortment' IN ('ACTIVE','ON_ORDER','TEMP_OUT'))
    AND f.key IN ('name','description','facts','kit','links','photos')
    AND f.value->'unknown' = 'false'::jsonb AND jsonb_typeof(f.value->'value')='array'
    AND ((f.value->>'verdict' IN ('OK','EDIT')) OR
         (f.value->>'verdict'='UNNEEDED' AND f.value->'value'='[]'::jsonb))
) changes ON true;
