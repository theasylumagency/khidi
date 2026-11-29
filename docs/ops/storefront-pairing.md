# Connecting a store to the Hub

On the private Storefronts page an ADMIN with recent strong authentication chooses a new store or a specific existing store and issues an invitation. Transfer the displayed 30-minute code to the store administrator. Codes are single-use. An invitation response replay only returns metadata. If the initial response was lost, issue a fresh invitation.

## Store protocol v1

Use the existing service host and HTTPS, server-to-server. The pairing path is `/api/v1/storefront/pairing`. The store generates a server-only bearer in the form `sf_<12 lowercase hex>_<48 lowercase hex>` using two independent cryptographically random byte strings (6 and 24 bytes). Persist it privately before the first request. Send it in the Authorization header to both operations. Never put either secret in URLs or logs.

1. POST JSON with a UUID Idempotency-Key, reusing the UUID and the identical body on transport retries. Success returns 202 and `{"state":"PENDING"}`. Uppercase the displayed invitation code and retain its hyphens. The current manifest is strict. Unknown fields and unsupported versions receive 400.
2. Poll GET with the same bearer. The response is `{"state":"PENDING"}`, `{"state":"REJECTED"}`, `{"state":"DISCONNECTED"}` or `{"state":"APPROVED","store":"<immutable store key>"}`. Unknown credentials receive 401. Keep polling modest, e.g. once per 15 seconds while the admin screen is open.
3. On approval the same bearer works on the existing own-store paths, including `GET /api/v1/storefront/{store}/catalog`. Keep the current publication until a preview is reviewed. Rejection and disconnection require a new invitation and a fresh bearer.

Example application (placeholders):

```json
{
  "code": "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF",
  "manifest": {
    "version": 1,
    "name": "Example store",
    "domain": "store.example",
    "mediaBaseUrl": "https://media.example/products",
    "seller": { "name": "Example seller", "taxId": "123456789" }
  }
}
```

The administrator checks the domain, media URL and seller name and tax ID. For a new seller, ADMIN explicitly selects whether prices include VAT. A matched seller's registered data is displayed and retained. Use a targeted reconnect invitation for a previously registered domain. Approval verifies the existing seller and domain and replaces the previously paired credential. Independently managed keys keep their own lifecycle in key management. No callback destination is registered through this manifest.

The Hub exposes only a store's own status. Pairing does not publish content, transfer stock, declare limits, transmit customer data or change a live catalog source. The private application, credential activation and decision are transactional and audited.
