-- ADR-021: each entity's optional snapshot is independently complete or absent.
ALTER TABLE reservation_lines DROP CONSTRAINT reservation_mapping_snapshot,
  ADD CONSTRAINT seller_mapping_snapshot CHECK (
    num_nonnulls(seller_mapping_id, seller_accounting_item_id, seller_accounting_name) IN (0, 3)),
  ADD CONSTRAINT owner_mapping_snapshot CHECK (
    num_nonnulls(owner_mapping_id, owner_accounting_item_id, owner_accounting_name) IN (0, 3));

CREATE TABLE accounting_deliveries (
  id uuid PRIMARY KEY,
  position bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  ledger_id uuid NOT NULL REFERENCES stock_ledger(id) ON DELETE RESTRICT,
  reservation_line_id uuid NOT NULL REFERENCES reservation_lines(id) ON DELETE RESTRICT,
  entity_id uuid NOT NULL REFERENCES legal_entities(id) ON DELETE RESTRICT,
  destination text NOT NULL CHECK (destination ~ '^[a-f0-9]{64}$'),
  body text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid, leased_until timestamptz, delivered_at timestamptz, last_error text,
  UNIQUE (ledger_id, entity_id),
  CHECK ((lease_token IS NULL) = (leased_until IS NULL)),
  CHECK (delivered_at IS NULL OR (body IS NOT NULL AND lease_token IS NULL))
);
CREATE INDEX accounting_due ON accounting_deliveries(next_attempt_at, position) WHERE delivered_at IS NULL;
CREATE INDEX accounting_line_order ON accounting_deliveries(reservation_line_id, entity_id, destination, position) WHERE delivered_at IS NULL;
GRANT SELECT, INSERT ON accounting_deliveries TO hub_app;
GRANT UPDATE(body, attempts, next_attempt_at, lease_token, leased_until, delivered_at, last_error)
  ON accounting_deliveries TO hub_app;

CREATE FUNCTION protect_accounting_message() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.delivered_at IS NOT NULL OR (OLD.body IS NOT NULL AND NEW.body IS DISTINCT FROM OLD.body) THEN
    RAISE EXCEPTION 'Accounting delivery already frozen';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER accounting_message_immutable BEFORE UPDATE ON accounting_deliveries
  FOR EACH ROW EXECUTE FUNCTION protect_accounting_message();
