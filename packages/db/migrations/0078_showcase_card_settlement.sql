ALTER TABLE reservations
  ADD COLUMN showcase_payment_declared boolean NOT NULL DEFAULT false,
  ADD COLUMN showcase_card_payment_id uuid UNIQUE,
  DROP CONSTRAINT showcase_controlled,
  ADD CONSTRAINT showcase_controlled CHECK (NOT showcase_hold OR
    (fulfillment_mode='CONTROLLED_FULFILLMENT' AND payment_method IN ('CARD','CASH_ON_DELIVERY','PAY_ON_PICKUP'))),
  ADD CONSTRAINT showcase_payment_source CHECK (
    (NOT showcase_payment_declared OR showcase_hold) AND
    (showcase_card_payment_id IS NULL OR (showcase_hold AND payment_method='CARD')));

-- Earlier clients sent only the delivery method. Correct that inferred method only
-- when recording an authenticated card capture on the same outstanding reservation.
CREATE OR REPLACE FUNCTION guard_reservation_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.storefront_id,NEW.storefront_order_ref,NEW.fulfillment_mode,
      NEW.created_by_api_key_id,NEW.idempotency_key,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.storefront_id,OLD.storefront_order_ref,OLD.fulfillment_mode,
      OLD.created_by_api_key_id,OLD.idempotency_key,OLD.created_at) THEN
    RAISE EXCEPTION 'Reservation identity and fulfillment mode are frozen.' USING ERRCODE='23514';
  END IF;
  IF NEW.showcase_payment_declared IS DISTINCT FROM OLD.showcase_payment_declared
     OR (OLD.showcase_card_payment_id IS NOT NULL AND NEW.showcase_card_payment_id IS DISTINCT FROM OLD.showcase_card_payment_id) THEN
    RAISE EXCEPTION 'Card payment provenance is immutable.' USING ERRCODE='23514';
  END IF;
  IF NEW.payment_method IS DISTINCT FROM OLD.payment_method AND NOT (
      OLD.showcase_hold AND NEW.showcase_hold AND NOT OLD.showcase_payment_declared AND OLD.status='RESERVED'
      AND OLD.payment_method IN ('PAY_ON_PICKUP','CASH_ON_DELIVERY') AND NEW.payment_method='CARD'
      AND OLD.showcase_card_payment_id IS NULL AND NEW.showcase_card_payment_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Reservation payment method is frozen.' USING ERRCODE='23514';
  END IF;
  IF OLD.status IN ('RELEASED','EXPIRED','HANDED_OVER') THEN
    RAISE EXCEPTION 'A terminal reservation is immutable.' USING ERRCODE='23514';
  END IF;
  IF OLD.status='COMMITTED' AND NEW.status NOT IN ('COMMITTED','RELEASED','HANDED_OVER') THEN
    RAISE EXCEPTION 'A commitment never expires or returns to reserved.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
