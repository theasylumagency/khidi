# ADR-019 · Browse-only legacy assortment

Accepted by the owner, 2026-12-01.

One explicitly designated paired pilot store may display the previously visible imported assortment before canonical publication. The trial is public, with unconfirmed availability and purchasing disabled. The Hub operator designates the immutable store key through KHIDI_SHOWCASE_STOREFRONT_KEY. An unset key disables this feed. Service authentication still enforces the exact store scope.

The separate GET /api/v1/storefront/{store}/showcase response identifies itself with source.kind=khidi_api and source.mode=showcase. Stable external IDs and historical slugs preserve store edits and links. Hidden baseline rows, archived SKUs and submitted DISCONTINUED decisions are excluded. Temporarily unavailable products remain visible with unconfirmed availability. Reviewed names and descriptions may replace historical copy. Legacy photos refer to existing storefront-local files. The response omits private URLs, supplier codes, unverified fit relationships and legacy promotions. Display prices use the historical base and the store's ordinary local price rules. The store labels the public trial, keeps a local publication, and blocks checkout and offer conversion.

The feed makes no changes to evidence, SKU lifecycle, listings, stock or pricing. The canonical catalog endpoint retains its existing READY and publication requirements. The pilot store cannot create new Hub reservations. Retiring the trial and enabling purchases is a separate operational decision.

## Amendment — temporarily unavailable (owner, 2026-12-09)

"Temporarily unavailable products remain visible with unconfirmed availability" is replaced: a
product whose latest submitted review says „დროებით არ არის“ (TEMP_OUT) stays visible, is shown as
out of stock and cannot be ordered from the showcase, regardless of its Hub balance. The balances of
the pilot assortment are artificial; the reviewer's latest card is the most current information. The
stock ledger is not changed.
