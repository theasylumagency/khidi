-- A revision without a companion row is the original flat tariff. The published
-- directory is immutable, even after the reference list in the application changes.
CREATE TABLE delivery_zone_publications (
  tariff_revision integer PRIMARY KEY REFERENCES delivery_tariffs(revision),
  draft_revision integer NOT NULL REFERENCES delivery_zone_drafts(revision),
  catalog_version text NOT NULL CHECK (char_length(catalog_version) BETWEEN 1 AND 128),
  directory jsonb NOT NULL CHECK (jsonb_typeof(directory) = 'object' AND directory <> '{}'::jsonb)
);
GRANT SELECT, INSERT ON delivery_zone_publications TO hub_app;
SELECT enforce_append_only_table('delivery_zone_publications');

-- The only location reference is an opaque public settlement key.
ALTER TABLE order_delivery_terms
  ADD COLUMN destination_key text,
  ADD COLUMN zone_key text,
  ADD COLUMN zone_fee_minor integer,
  ADD CONSTRAINT valid_order_zone CHECK (
    (destination_key IS NULL AND zone_key IS NULL AND zone_fee_minor IS NULL)
    OR (destination_key IS NOT NULL AND destination_key ~ '^[a-z0-9-]{1,64}$'
        AND zone_key IS NOT NULL AND zone_key IN ('near','standard','difficult')
        AND zone_fee_minor IS NOT NULL AND zone_fee_minor >= 0 AND pickup_id IS NULL
        AND (fee_minor = 0 OR fee_minor = zone_fee_minor))
  );
