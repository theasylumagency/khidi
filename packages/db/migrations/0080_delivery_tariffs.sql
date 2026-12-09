CREATE TABLE delivery_tariffs (
  id uuid PRIMARY KEY,
  revision integer NOT NULL UNIQUE CHECK (revision > 0),
  threshold_minor integer NOT NULL CHECK (threshold_minor >= 0),
  fee_minor integer NOT NULL CHECK (fee_minor >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO delivery_tariffs (id, revision, threshold_minor, fee_minor)
VALUES ('019b0000-0000-7000-8000-000000000001', 1, 30000, 1500);
GRANT SELECT, INSERT ON delivery_tariffs TO hub_app;
SELECT enforce_append_only_table('delivery_tariffs');

-- Historical orders retain their original terms. Old integrations may have no snapshot.
CREATE TABLE order_delivery_terms (
 reservation_id uuid PRIMARY KEY REFERENCES reservations(id),
 tariff_revision integer NOT NULL REFERENCES delivery_tariffs(revision),
 subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
 fee_minor integer NOT NULL CHECK (fee_minor >= 0)
);
GRANT SELECT, INSERT ON order_delivery_terms TO hub_app;
SELECT enforce_append_only_table('order_delivery_terms');
ALTER TABLE reservation_items ADD COLUMN store_product_ref text;
