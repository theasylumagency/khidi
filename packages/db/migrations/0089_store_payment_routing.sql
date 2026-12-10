CREATE TABLE storefront_payment_routing (
  storefront_id uuid NOT NULL REFERENCES storefronts(id),
  revision integer NOT NULL CHECK (revision > 0),
  card text NOT NULL CHECK (card IN ('auto','bog','tbc','off')),
  apple_pay text NOT NULL CHECK (apple_pay IN ('bog','tbc','off')),
  google_pay text NOT NULL CHECK (google_pay IN ('bog','tbc','off')),
  bog_installment boolean NOT NULL,
  tbc_installment boolean NOT NULL,
  PRIMARY KEY (storefront_id, revision)
);
GRANT SELECT, INSERT ON storefront_payment_routing TO hub_app;
SELECT enforce_append_only_table('storefront_payment_routing');
