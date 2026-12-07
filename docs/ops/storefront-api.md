# Storefront API v1

For one-time invitations, seller approval and reconnection, see [Storefront pairing](storefront-pairing.md).

The existing Hub and worker remain bound to loopback. The API uses api.khidi.app;
the private Hub uses app.khidi.app. Keep gateway policy on the admin host. The API
is server-to-server with its own bearer keys; browser Origin requests are refused
and no CORS headers are emitted. Never put keys into storefront browser code.

Set KHIDI_API_HOST=api.khidi.app in production (development default:
api.localhost:3100). A route checks the actual Host and ignores X-Forwarded-Host.
The proxy also refuses every admin page/route on the API host; page/session and
public-auth/health guards independently refuse it. Unknown hosts are rejected by
the reverse proxy's default virtual host. The protected environment stays outside Git.

Provision a random KHIDI_PROXY_TOKEN of at least 32 characters in both the Hub
environment and an owner-readable reverse-proxy include. The proxy **overwrites**
X-Khidi-Client-IP and X-Khidi-Proxy-Token. An unverified IP header has no authority;
keys with an IP allowlist fail closed without a verified IP. If a CDN/gateway is
in front, configure real-IP handling for its explicitly trusted source ranges first;
never trust arbitrary X-Forwarded-For or an unrestricted real-IP source range.

Example routing inside the existing HTTPS virtual hosts (TLS/gateway provisioning
remains infrastructure work; this file does not deploy anything):

```nginx
# default_server: return 444; server_name _;
# app.khidi.app:
location ^~ /api/v1/storefront/ { return 404; }
location / {
    proxy_pass http://127.0.0.1:3100;
    proxy_set_header Host $host;
}
# api.khidi.app:
location ^~ /api/v1/storefront/ {
    proxy_pass http://127.0.0.1:3100;
    proxy_set_header Host $host;
    proxy_set_header X-Khidi-Client-IP $remote_addr;
    include /etc/khidi/api-proxy-token.conf;
    # include contains: proxy_set_header X-Khidi-Proxy-Token "<protected token>";
}
location / { return 404; }
```

ADMIN manages keys with a recent strong office session. Raw keys are shown once;
only their SHA-256 is retained, including in idempotency receipts. A repeated issue
request returns metadata without recovering the secret; rotate if the first response
was lost. Rotation creates a replacement and revokes the old key atomically. Expiry,
revocation and exact-IP allowlists are checked on every request. The configurable
per-key limit defaults to 120 requests/minute and is enforced in PostgreSQL across
all Hub processes. A 429 response includes Retry-After. Replays count as requests.

Every POST requires a UUID Idempotency-Key and strict JSON. No customer fields are
accepted. Generate the OpenAPI document with ops/storefront-openapi.ts or read it
through an authenticated GET /api/v1/storefront/{store}/openapi.

COD/PICKUP includes confirmation in RESERVE. CARD/BANK includes it in COMMIT.
The confirmation shape is identical in both modes: deliveryMethod, shipBy and final
prices for the original cart items. Handle REQUESTED and HANDED_OVER/AUTO_ASSUMED
without knowing the Hub's mode. POST fulfillment-requests ensures the complete
request already created by that confirmation; it cannot confirm an unpaid order,
split a shipment or create a second request. Bundle components remain private.
RESERVATION_EXPIRED is HTTP 409: refund or create a new reservation, never retry a
late payment as a fresh commit. Handed-over orders cannot restore stock through this API.

Product/price/stock lists use a UUID cursor, limit (1–100), locale and optional
updated_since UTC timestamp. Follow nextCursor even when a filtered page is empty.
Unpublished deltas are tombstones; GET of a non-public or foreign product is 404.
Public prices and stock come only from the storefront's own projection. No Hub,
accounting, evidence, component or supplier details are included.

The [full catalog v1 endpoint](../catalog/catalog-v1-reconciliation.md#full-storefront-catalog) supplies the mapped Georgian assortment through the same service credential.

## Signed webhooks

An ADMIN configures each storefront's HTTPS endpoint and receives a random secret once.
It is encrypted at rest; rotating it replaces the signing secret for later attempts.
The worker independently delivers each `storefront:<id>` consumer. Catalog fan-out also
covers changes that originally had no external consumer. Notification, AI and media
delivery state is independent. No response body from a receiver is stored.

The envelope has `id`, `schemaVersion: 1`, `type`, `occurredAt` and a public `data`
projection. A bundle update never exposes its private component rows. Fulfillment events
retain `AUTO_ASSUMED`, `SCAN` or `MANUAL` provenance and the status of that event.
Receivers verify `X-Khidi-Signature: v1=<hex>` using HMAC-SHA256 over
`X-Khidi-Timestamp + "." + exact UTF-8 body`, reject timestamps outside five minutes,
then deduplicate `id`. A delivery's body is immutable across retries. Delivery is at
least once; a crash after acceptance can cause a duplicate.
The designated paired showcase also receives catalog invalidations for mapped legacy SKUs, even before READY or an ordinary listing. Submitted Review cards map to their pilot SKU. Its catalog signals contain only data: { refresh: true }, with the standard signed envelope. Store-specific signals never target another storefront. The receiver fetches its current authenticated showcase, never applies the event as a product snapshot. The existing periodic catalog check is still required.

Delivery order is not guaranteed. Treat catalog/price/stock events as invalidations and
fetch the current resource from the own-store API; do not apply an older snapshot over
a newer one. Fulfillment snapshots identify their original event time and id as well.

Workers claim 30-second leases, send outside transactions with a five-second timeout,
never follow redirects, and pin DNS to an allowed destination. Production endpoints
must use HTTPS with public addresses; development permits loopback HTTP for the test
client. Failures back off exponentially (2 seconds initially, capped at one hour).
After eight failed/abandoned attempts the delivery is DEAD_LETTER. An ADMIN may retry it;
the audit and append-only attempt history remain, with the same event id and bytes.
Disabling an endpoint leaves pending events durable until it is enabled again.

## Local test client

`pnpm api:openapi` prints the v1 contract without connecting to a database.
`pnpm api:test-client` creates synthetic fixtures in a previously migrated/seeded,
dedicated loopback `_test` database and calls an already running local Hub. It never
loads `.env`. Set both database URLs explicitly and keep the same URLs in the Hub
process. Never run this script, seeds or tests on a shared server.

Start a local development Hub on 127.0.0.1:3123 with
`KHIDI_API_HOST=api.localhost:3123`. In a second terminal use `NODE_ENV=test`,
the same API host, and `KHIDI_TEST_API_URL=http://127.0.0.1:3123`, then run the client.
It checks reserve/payment replay, automatic completion, fulfillment get/ensure,
host isolation and a real local receiver verifying signed AUTO_ASSUMED webhooks.
Credentials stay in memory and are never printed. The automated HTTP fixture also
checks cross-storefront denial, revoked keys, mandatory idempotency and HTTP 429.

## Paired pilot checkout (ADR-020)

GET the configured store’s `/showcase` path. With `source.orders=staff_reservation`, a product’s `availability.available_to_sell` is its remaining allocation after reservations and commitments. A null count is undeclared.

The pilot uses the latest price record for the authenticated storefront when present. A withdrawal exports a null base price and prohibits new orders; only a SKU with no own-store price history falls back to its legacy base. New reservations check the same current floor under the price lock, not the store's possibly stale copy. A price increase may therefore reject a checkout during the periodic refresh interval. Existing reservations retain their original snapshot.

POST JSON to that exact path with the same service credential and an opaque UUID in `Idempotency-Key`. To reserve send `action: reserve`, `delivery: pickup|delivery`, a UTC ISO `confirmBy` within 20 minutes, and a unique list of `items` containing external `productId`, positive `quantity` and final GEL `unitPrice` in tetri. Submit only after the shopper confirms. Reuse the same key and payload on transport failure. A 201 response includes the reservation ID, fulfillment request ID and expiry. POST `action: status|cancel` with `fulfillmentRequestId` for follow-up. Do not include customer or address data. Staff pick and hand over in the controlled workflow.

The paired notifier sends `action: expire_due` once a minute. This runs the existing deadline jobs for that store only, up to 25 per request. Status reads also process an overdue job for the requested order. Unpicked units are released once. Staged units require staff action.

### Paired showcase card payments

Deploy the Hub migration and API before enabling the updated store. On the authenticated showcase POST route, `reserve` accepts `payment` (`card` or `cash`) independently of `delivery` and returns `paymentMethod` and `expiresAt`. Send `card_paid` only after the bank confirms capture. Reuse the original checkout idempotency key and fulfillmentRequestId, include the store's immutable paymentId, currency GEL, total amount and deliveryFee in tetri. Success echoes both IDs and the reservationId with paymentStatus paid and reservationStatus COMMITTED. Retry an uncertain result with identical parameters. A CARD_HOLD_CLOSED response requires manual reconciliation.
