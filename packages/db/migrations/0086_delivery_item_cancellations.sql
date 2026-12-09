CREATE TABLE delivery_item_cancellations (
 id uuid PRIMARY KEY, request_id uuid NOT NULL REFERENCES fulfillment_requests(id),
 item_id uuid NOT NULL REFERENCES reservation_items(id), quantity integer NOT NULL CHECK(quantity>0),
 amount_minor bigint NOT NULL CHECK(amount_minor>=0), reason text NOT NULL,
 approved_by uuid NOT NULL REFERENCES users(id), customer_agreed boolean NOT NULL CHECK(customer_agreed),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_item_cancellations_item ON delivery_item_cancellations(item_id);
SELECT enforce_append_only_table('delivery_item_cancellations');
GRANT SELECT,INSERT ON delivery_item_cancellations TO hub_app;
CREATE OR REPLACE VIEW delivery_remaining_items AS
SELECT f.id AS request_id, f.storefront_order_ref, f.storefront_id, i.id AS item_id, i.sku_id,
  i.quantity - coalesce((select sum(c.quantity)::int from delivery_item_cancellations c where c.item_id=i.id),0)
  - coalesce(sum(si.quantity) FILTER (WHERE s.status NOT IN ('cancelled','returned')),0)::int AS remaining,
  (array_agg(s.owner_id ORDER BY s.updated_at DESC) FILTER (WHERE s.owner_id IS NOT NULL))[1] AS owner_id,
  greatest(coalesce(max(s.updated_at),f.created_at),(select max(c.created_at) from delivery_item_cancellations c where c.item_id=i.id)) AS updated_at
FROM fulfillment_requests f JOIN reservation_items i ON i.reservation_id=f.reservation_id
LEFT JOIN delivery_shipment_items si ON si.item_id=i.id LEFT JOIN delivery_shipments s ON s.id=si.shipment_id
WHERE f.status <> 'CANCELLED' GROUP BY f.id,i.id;
