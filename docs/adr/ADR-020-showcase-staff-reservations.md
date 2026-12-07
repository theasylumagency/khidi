# ADR-020 — Staff-handled reservations for the paired pilot

Accepted 2026-12-01 by the store owner. Amends ADR-019 for the explicitly configured paired store.

Visible simple products with a positive catalog base price and declared availability in that store’s active pool can be ordered before READY. A cash/pickup order is confirmed only after an atomic Hub reservation. The store may charge its published price at or above the base price. Unknown or exhausted stock remains unavailable. Identity conflicts, archived products and discontinued products are ineligible.

Freeze CONTROLLED_FULFILLMENT for these orders. Queue a warehouse task and use the store’s existing reservation timeout. A staff member confirms the physical handover. Sales accounting requires genuine active seller and owner mappings at handover. Ordinary reservations retain the existing accounting snapshot and READY gates. Only opaque references, product IDs, quantities, prices and delivery method cross from the store to the Hub.

## Live pilot base prices (2026-12-01)

For the designated paired pilot, the latest own-store price record now takes precedence over the historical baseline. If no record exists for that SKU and storefront, the existing historical price remains a temporary pilot fallback. A WITHDRAWN record yields no price; do not fall back. This amends the display-price exception in ADR-019. Both the feed and reserve use the same decision; reserve takes the regular price advisory lock and freezes the selected price ID and VAT flag when present. Existing reservations are not repriced. The regular catalog and reservation rules are unchanged.


## Online bank checkout

For the owner's RODO bank checkout pilot, the paired storefront may also reserve using CARD or BANK_INSTALLMENT. The existing policy for that method specifies the deadline. The Hub holds the published cart at checkout and creates the controlled warehouse request and commits stock after the storefront verifies settlement with the bank. A declined or cancelled attempt releases its own hold. The payment attempt UUID scopes reserve, commit and release retries. Staff see the storefront order number. Customer identity and banking details stay outside the Hub.
