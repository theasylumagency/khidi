-- Owner-approved per-product canonical handover in the paired pilot.
-- Durable, append-only: once promoted, never fall back to legacy.
CREATE TABLE storefront_canonical_activations (
  storefront_id uuid NOT NULL REFERENCES storefronts(id) ON DELETE RESTRICT,
  sku_id uuid NOT NULL REFERENCES skus(id) ON DELETE RESTRICT,
  external_id text NOT NULL CHECK (external_id ~ '^(at-[1-9][0-9]*|p-[a-f0-9]{32})$'),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  activated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (storefront_id, sku_id),
  UNIQUE (storefront_id, external_id),
  UNIQUE (storefront_id, slug)
);
GRANT SELECT, INSERT ON storefront_canonical_activations TO hub_app;
CREATE TRIGGER storefront_canonical_activations_immutable
  BEFORE UPDATE OR DELETE ON storefront_canonical_activations
  FOR EACH ROW EXECUTE FUNCTION enforce_append_only_table();
