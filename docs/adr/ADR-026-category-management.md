# ADR-026 · Catalog categories and store navigation

Accepted 2026-12-19 by the owner for the shared catalog and both storefronts.

Administrators manage the central hierarchy under Products. A category has a permanent key, a display name, a sibling order and an optional parent. Five levels are supported. A category may be archived and restored. The operation refuses active descendants, product references, default types, families and historical link targets. Restore its parent first. Each change checks an editor revision, records a domain audit and emits a single refresh event. The transaction is idempotent. The bulk editor accepts up to 500 SKUs at a time.

Product type still determines the attribute and evidence requirements. Assigning a category is an independent merchandising decision. It preserves the product identity, price, inventory, listings and fulfillment history. Explicit assignments extend the category’s product type list for its own published products. Unreviewed conflicts retain the existing eligibility gate. A later product type correction clears the explicit marker.

For an imported category the historical public label and order are inherited until changed. API v1 may return a parent_id containing a stable category key. A product type keeps its default category path even if all its products move. Each connected store receives the appropriate membership through its own signed refresh process. A file-backed preview continues to use its own snapshot until paired.

Store editors control their own names, parent links, display order, photos and menu visibility. Hiding a menu entry leaves products, search and valid direct links available. Neither store gains write access to the central catalog. No connection is created by this change.

Migration 0092 leaves the numbers allocated to the separate delivery proposal available. Install the compatible storefront readers before enabling the editor. The release script takes verified backups and checks the old and new catalog identities independently. A previous application version can read the additive database schema. Once products have moved across types’ original category boundaries, keep a compatible storefront reader during rollback.
