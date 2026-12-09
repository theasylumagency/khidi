CREATE TABLE pickup_locations (
 id uuid PRIMARY KEY, storefront_id uuid NOT NULL REFERENCES storefronts(id), name text NOT NULL,
 address text NOT NULL, hours text NOT NULL, active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE(active) ON pickup_locations TO hub_app;
ALTER TABLE order_delivery_terms ADD COLUMN pickup_id uuid REFERENCES pickup_locations(id);
CREATE TABLE driver_contact_grants (
 token_hash char(64) PRIMARY KEY, shipment_id uuid NOT NULL REFERENCES delivery_shipments(id),
 driver_id uuid NOT NULL REFERENCES users(id), expires_at timestamptz NOT NULL
);
CREATE INDEX driver_contact_expiry ON driver_contact_grants(expires_at);
GRANT SELECT,INSERT,DELETE ON driver_contact_grants TO hub_app;
