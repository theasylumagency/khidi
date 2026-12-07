-- Paired online sales use the same controlled warehouse and mapping-at-handover rules.
ALTER TABLE reservations DROP CONSTRAINT showcase_controlled,
  ADD CONSTRAINT showcase_controlled CHECK (NOT showcase_hold OR
    (fulfillment_mode = 'CONTROLLED_FULFILLMENT' AND payment_method IN
     ('CASH_ON_DELIVERY','PAY_ON_PICKUP','CARD','BANK_INSTALLMENT')));
