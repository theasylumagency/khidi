CREATE TABLE delivery_change_requests (
 id uuid PRIMARY KEY,
 request_id uuid NOT NULL REFERENCES fulfillment_requests(id),
 kind text NOT NULL CHECK(kind IN ('items','address','pickup','cancellation')),
 source text NOT NULL CHECK(source IN ('customer','staff')),
 state text NOT NULL DEFAULT 'submitted' CHECK(state IN ('submitted','reviewing','contact','replacement','declined')),
 revision integer NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX delivery_one_open_change ON delivery_change_requests(request_id)
 WHERE state IN ('submitted','reviewing','contact');
GRANT SELECT,INSERT,UPDATE ON delivery_change_requests TO hub_app;
