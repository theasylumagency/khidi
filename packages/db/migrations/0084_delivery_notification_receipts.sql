CREATE TABLE delivery_notification_receipts (
  request_id uuid PRIMARY KEY REFERENCES fulfillment_requests(id),
  observed_at timestamptz NOT NULL,
  queued integer NOT NULL CHECK (queued >= 0),
  sent integer NOT NULL CHECK (sent >= 0),
  failed integer NOT NULL CHECK (failed >= 0),
  skipped integer NOT NULL CHECK (skipped >= 0)
);
GRANT SELECT, INSERT, UPDATE ON delivery_notification_receipts TO hub_app;
