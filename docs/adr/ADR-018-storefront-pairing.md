# ADR-018 — Approve the store before linking a seller

Accepted by the project owner, 2026-11-29. Scope is Hub onboarding.

The deployment has one inventory owner. The storefront's legal entity identifies the seller. A seller may operate multiple stores. An authorized operator's per-SKU, per-store available-to-sell declaration is authoritative under ADR-013. Physical counts and accounting integration have no role in pairing.

An ADMIN issues an invitation in the private Hub. The storefront supplies its identity once. Claiming the invitation creates a pending application. Approval atomically links an existing seller by tax ID or creates the seller, links or creates the storefront and enables its service credential. Existing seller details take precedence over the application. Rejection retains the application history. Only a targeted invitation can reconnect an existing storefront. Its ID, seller, allocations and listing history are preserved.

The storefront generates and privately retains its service credential before submitting the application. The Hub stores its digest, which becomes usable for this store's existing service API only after approval. No person copies a service key. The raw invitation is displayed once and expires after 30 minutes. An approved connection and a live catalog switch are separate decisions.

This release covers the Hub and v1 pairing contract. The store admin integration, preview/publication of the catalog, webhook configuration and order integration are subsequent work. See [the protocol](../ops/storefront-pairing.md).
