-- The source and identity map are operator-owned. Feedback entries already retain
-- every revision with its author, timestamp, original card and exact response.
CREATE TABLE catalog_v1_source (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL UNIQUE,
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  batch_id uuid NOT NULL REFERENCES catalog_review_batches(id),
  metadata jsonb NOT NULL CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE catalog_v1_items (
  external_id text PRIMARY KEY,
  wordpress_id integer NOT NULL UNIQUE CHECK (wordpress_id > 0),
  sku_id uuid NOT NULL UNIQUE REFERENCES skus(id),
  source_id uuid NOT NULL REFERENCES catalog_v1_source(id),
  baseline jsonb NOT NULL,
  CHECK (external_id = 'at-' || wordpress_id AND baseline->>'id' IS NOT DISTINCT FROM external_id)
);
SELECT enforce_append_only_table('catalog_v1_source');
SELECT enforce_append_only_table('catalog_v1_items');
GRANT SELECT ON catalog_v1_source, catalog_v1_items TO hub_app;

-- This read model also processes submissions made before the import. A round
-- closure freezes drafts but never turns them into approvals. Only an explicit
-- field verdict from a submitted, supported card can contribute a value.
CREATE VIEW catalog_v1_editorial AS
SELECT i.sku_id, i.external_id, i.wordpress_id, i.baseline, p.id AS review_id,
       done.id AS submission_id, done.actor_id, done.created_at AS reviewed_at,
       done.revision, COALESCE(changes.fields, '{}'::jsonb) AS approved_fields,
       CASE WHEN done.id IS NULL AND latest.id IS NULL THEN 'IMPORTED'
            WHEN done.id IS NULL AND EXISTS (SELECT 1 FROM catalog_feedback_round_cards rc
              WHERE rc.wordpress_id=i.wordpress_id AND
              (EXISTS (SELECT 1 FROM catalog_feedback_round_closures cl WHERE cl.round_no=rc.round_no)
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
LEFT JOIN catalog_feedback_entries done ON done.product_id=p.id AND done.submitted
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
GRANT SELECT ON catalog_v1_editorial TO hub_app;

CREATE TABLE catalog_v1_text_transfers (
  entry_id uuid PRIMARY KEY REFERENCES catalog_feedback_entries(id),
  version_id uuid NOT NULL UNIQUE REFERENCES sku_content_versions(id)
);
GRANT SELECT, INSERT ON catalog_v1_text_transfers TO hub_app;
SELECT enforce_append_only_table('catalog_v1_text_transfers');
