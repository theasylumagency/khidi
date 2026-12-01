-- Only controlled pay-on-receipt orders from the paired showcase may defer mapping.
ALTER TABLE reservations ADD COLUMN showcase_hold boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT showcase_controlled CHECK (NOT showcase_hold OR
    (fulfillment_mode = 'CONTROLLED_FULFILLMENT' AND payment_method IN ('CASH_ON_DELIVERY','PAY_ON_PICKUP'))),
  ADD UNIQUE (id, showcase_hold);
ALTER TABLE reservation_lines ADD COLUMN showcase_hold boolean NOT NULL DEFAULT false,
  ALTER COLUMN seller_mapping_id DROP NOT NULL, ALTER COLUMN seller_accounting_item_id DROP NOT NULL,
  ALTER COLUMN seller_accounting_name DROP NOT NULL, ALTER COLUMN owner_mapping_id DROP NOT NULL,
  ALTER COLUMN owner_accounting_item_id DROP NOT NULL, ALTER COLUMN owner_accounting_name DROP NOT NULL,
  ADD FOREIGN KEY (reservation_id, showcase_hold) REFERENCES reservations(id, showcase_hold),
  ADD CONSTRAINT reservation_mapping_snapshot CHECK (
    num_nonnulls(seller_mapping_id, seller_accounting_item_id, seller_accounting_name,
      owner_mapping_id, owner_accounting_item_id, owner_accounting_name) = 6 OR
    (showcase_hold AND num_nonnulls(seller_mapping_id, seller_accounting_item_id, seller_accounting_name,
      owner_mapping_id, owner_accounting_item_id, owner_accounting_name) = 0));
