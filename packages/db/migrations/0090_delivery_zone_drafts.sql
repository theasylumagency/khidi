-- Working copies only. Delivery quotes and order snapshots still use delivery_tariffs.
CREATE TABLE delivery_zone_drafts (
  id uuid PRIMARY KEY,
  revision integer NOT NULL UNIQUE CHECK (revision > 0),
  catalog_version text NOT NULL CHECK (char_length(catalog_version) BETWEEN 1 AND 128),
  near_minor integer NOT NULL CHECK (near_minor >= 0),
  standard_minor integer NOT NULL CHECK (standard_minor >= 0),
  difficult_minor integer NOT NULL CHECK (difficult_minor >= 0),
  overrides jsonb NOT NULL CHECK (
    jsonb_typeof(overrides) = 'object' AND
    NOT jsonb_path_exists(overrides, 'strict $.* ? (@.type() != "string" || (@ != "near" && @ != "standard" && @ != "difficult"))')
  ),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON delivery_zone_drafts TO hub_app;
SELECT enforce_append_only_table('delivery_zone_drafts');
