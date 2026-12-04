-- One current decision per SKU. The domain audit retains all superseded decisions.
CREATE TABLE fitment_reviews (
  sku_id uuid PRIMARY KEY REFERENCES skus(id),
  kind text NOT NULL CHECK (kind IN ('model','part')),
  state text NOT NULL CHECK (state IN ('confirmed','partial','deferred','unneeded','outside')),
  engine text CHECK (engine ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,31}$'),
  tire text CHECK (tire ~ '^[0-9]{1,3}([.][0-9]{1,2})?([x-][0-9]{1,3}([.][0-9]{1,2})?){1,2}$' OR tire = 'რკინის ბორბლები'),
  axle text CHECK (axle IN ('წვრილი','მსხვილი')),
  target_ids uuid[] NOT NULL DEFAULT '{}',
  version integer NOT NULL CHECK (version > 0),
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (kind = 'part' OR cardinality(target_ids) = 0),
  CHECK (state IN ('confirmed','partial','deferred') OR
    (engine IS NULL AND tire IS NULL AND axle IS NULL AND cardinality(target_ids) = 0))
);
GRANT SELECT, INSERT, UPDATE ON fitment_reviews TO hub_app;
