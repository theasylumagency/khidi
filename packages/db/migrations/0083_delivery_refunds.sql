CREATE TABLE delivery_refunds (
 id uuid PRIMARY KEY, request_id uuid NOT NULL REFERENCES fulfillment_requests(id),
 amount_minor integer NOT NULL CHECK (amount_minor>0),
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 state text NOT NULL CHECK(state IN ('requested','processing','completed','failed')),
 reference text, revision integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (state <> 'completed' OR length(trim(reference))>0 AND reference IS NOT NULL)
);
CREATE UNIQUE INDEX delivery_refund_reference ON delivery_refunds(reference) WHERE state='completed';
CREATE INDEX delivery_refund_request ON delivery_refunds(request_id);
GRANT SELECT,INSERT,UPDATE ON delivery_refunds TO hub_app;
