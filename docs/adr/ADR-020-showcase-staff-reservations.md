# ADR-020 — Staff-handled reservations for the paired pilot

Accepted 2026-12-01 by the store owner. Amends ADR-019 for the explicitly configured paired store.

Visible simple products with a positive catalog base price and declared availability in that store’s active pool can be ordered before READY. A cash/pickup order is confirmed only after an atomic Hub reservation. The store may charge its published price at or above the base price. Unknown or exhausted stock remains unavailable. Identity conflicts, archived products and discontinued products are ineligible.

Freeze CONTROLLED_FULFILLMENT for these orders. Queue a warehouse task and use the store’s existing reservation timeout. A staff member confirms the physical handover. Sales accounting requires genuine active seller and owner mappings at handover. Ordinary reservations retain the existing accounting snapshot and READY gates. Only opaque references, product IDs, quantities, prices and delivery method cross from the store to the Hub.
