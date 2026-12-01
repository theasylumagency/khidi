# ADR-021 · Automatic accounting integration by legal entity

Accepted 2026-12-01 by the owner. Amends C9, the READY and reserve mapping gates, and the handover condition in ADR-020.

A company can use the entire Hub without accounting software indefinitely. Its server-side adapter registration selects connected operation automatically. SKU mappings, the storefront, network availability and staff confirmations do not select the mode. Existing legacy lifecycle records can continue through content review. Existing reservations retain any captured mapping and their original fulfillment policy.

Product identity, canonical content, media, publication, ownership, price, availability and warehouse checks retain their established rules. Seller and owner codes are independently optional at reservation. Bundle ownership comes from the actual allocation pool. A controlled pilot order still requires physical handover confirmation. Khidi records stock movements even if accounting has no code or is temporarily unavailable.

## Connecting an adapter

Leave `KHIDI_ACCOUNTING_CONNECTIONS` unset or set it to `{}` for standalone operation. The Hub and worker use the same protected server configuration. To attach an adapter, configure a legal entity's UUID with an HTTPS endpoint and bearer token in both services, then restart them. This is the registration itself. Endpoint health never changes the registration. An incomplete or malformed profile is an error. Only registering a production adapter that implements this contract connects a real accounting program.

```json
{"<legal-entity-uuid>":{"endpoint":"https://adapter.example/stock-events","token":"<protected-token>"}}
```

A sale (COMMIT) or reversal (COMMIT_RELEASE) goes to the seller's registered adapter. A physical issue (HANDOVER_OUT) goes to the owner's registered adapter. For a single company these are distinct facts about one sale. Only new order movements for the appropriate registered entity create deliveries. Each delivery is inserted atomically with its ledger row, bound to the original endpoint, and processed in order within the reservation line. A token can rotate without changing the operation. Removing a registration retains pending operations until the original destination is available again. Earlier standalone history is available in existing reports.

## Adapter contract

The worker posts JSON with a version, operation ID, movement ID and kind, original sale ID, occurrence time, opaque order reference, order-item ID, quantity, ordered item and component quantities, bundle flag, final unit price in integer minor units (decimal string), currency, VAT flag, and the recipient's item code and name. A bundle's unit price belongs to the parent order item identified by orderItemId. Group components by that ID before booking any money. An issue confirms physical exit. A reversal corrects its original sale. The endpoint receives only the recipient's accounting identity.

The worker freezes the body before the first attempt. An unambiguous reservation/ledger code takes precedence. If missing, the worker waits for a genuine mapping and the product page identifies the affected company. The sender retries on a timeout, transport error, or missing acknowledgment. The receiver must transactionally deduplicate by the Idempotency-Key header and persist the posting before replying 200, 201 or 204 with that same header. A duplicate returns the same acknowledgment. Concurrent workers use leases. The original key and body survive restarts and lost responses.

There is no vendor-specific connector or historical import in this change.
