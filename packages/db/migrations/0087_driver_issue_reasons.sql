ALTER TABLE delivery_shipments DROP CONSTRAINT delivery_shipments_issue_check;
ALTER TABLE delivery_shipments ADD CONSTRAINT delivery_shipments_issue_check
  CHECK (issue IN ('address','recipient','transport','weather','refused','road','other'));
