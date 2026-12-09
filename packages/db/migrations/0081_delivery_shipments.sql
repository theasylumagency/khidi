ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK
(role IN ('ADMIN','OPERATOR','STOCK_MANAGER','WAREHOUSE','ORDER_MANAGER','CATALOG_REVIEWER','DRIVER'));

CREATE TABLE delivery_shipments (
 id uuid PRIMARY KEY,
 request_id uuid NOT NULL REFERENCES fulfillment_requests(id),
 owner_id uuid NOT NULL REFERENCES users(id),
 driver_id uuid REFERENCES users(id),
 status text NOT NULL CHECK (status IN ('preparing','transit','delivered','ready','collected','returning','returned','cancelled')),
 issue text CHECK (issue IN ('address','recipient','transport','weather')),
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_shipments_request ON delivery_shipments(request_id);
CREATE INDEX delivery_shipments_driver ON delivery_shipments(driver_id,updated_at);
CREATE TABLE delivery_shipment_items (
 shipment_id uuid NOT NULL REFERENCES delivery_shipments(id),
 item_id uuid NOT NULL REFERENCES reservation_items(id),
 quantity integer NOT NULL CHECK (quantity > 0),
 PRIMARY KEY (shipment_id,item_id)
);
CREATE TABLE delivery_shipment_events (
 id uuid PRIMARY KEY,
 shipment_id uuid NOT NULL REFERENCES delivery_shipments(id),
 revision integer NOT NULL,
 status text NOT NULL,
 issue text,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(shipment_id,revision)
);
SELECT enforce_append_only_table('delivery_shipment_events');
GRANT SELECT, INSERT ON delivery_shipment_items, delivery_shipment_events TO hub_app;
GRANT SELECT, INSERT, UPDATE ON delivery_shipments TO hub_app;

CREATE VIEW delivery_remaining_items AS
SELECT f.id AS request_id, f.storefront_order_ref, f.storefront_id, i.id AS item_id, i.sku_id,
       i.quantity - coalesce(sum(si.quantity) FILTER (WHERE s.status NOT IN ('cancelled','returned')),0)::int AS remaining,
       (array_agg(s.owner_id ORDER BY s.updated_at DESC) FILTER (WHERE s.owner_id IS NOT NULL))[1] AS owner_id,
       coalesce(max(s.updated_at),f.created_at) AS updated_at
FROM fulfillment_requests f JOIN reservation_items i ON i.reservation_id=f.reservation_id
LEFT JOIN delivery_shipment_items si ON si.item_id=i.id
LEFT JOIN delivery_shipments s ON s.id=si.shipment_id
WHERE f.status <> 'CANCELLED'
GROUP BY f.id,i.id;
GRANT SELECT ON delivery_remaining_items TO hub_app;
