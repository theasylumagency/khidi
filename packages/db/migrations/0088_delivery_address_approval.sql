ALTER TABLE delivery_change_requests DROP CONSTRAINT delivery_change_requests_state_check;
ALTER TABLE delivery_change_requests ADD CONSTRAINT delivery_change_requests_state_check
  CHECK(state IN ('submitted','reviewing','contact','replacement','declined','approved','applied'));
ALTER TABLE delivery_change_requests ADD COLUMN store_order_number text CHECK(store_order_number ~ '^[A-Z]{1,8}-[0-9]{1,16}$');
DROP INDEX delivery_one_open_change;
CREATE UNIQUE INDEX delivery_one_open_change ON delivery_change_requests(request_id) WHERE state IN ('submitted','reviewing','contact','approved');
