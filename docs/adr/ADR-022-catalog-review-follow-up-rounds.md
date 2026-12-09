# ADR-022 — Re-reviewing products from earlier rounds

- Status: **Accepted** (owner, 2026-12-02)
- Scope: legacy catalog review pilot (`/review`) and its editorial projection (`catalog_v1_editorial`)
- References: ADR-016, ADR-017, ADR-019; catalog-review-pilot.md; catalog-v1-reconciliation.md
  ("any future reopening flow should append a revision")

## Problem

A product can appear in only one pilot round (`catalog_feedback_round_cards.wordpress_id UNIQUE`)
and be submitted only once (`catalog_feedback_one_submission`). Round 1 was closed early with
drafts (ADR-017). Drafts never reach the editorial projection, so the reviewer's 31 concrete
corrections and her assortment statements on round-1 products are lost. Round 2 showed a second
gap: about twenty facts the reviewer gave as answers (oil, warranty, kit) never enter a field.

The owner decided on 2026-12-02 to return to round-1 products, with the reviewer's own
corrections pre-filled, before opening new products.

## Decision

1. **A round may include products reviewed in earlier rounds.** The next round's twenty cards
   may mix unused candidates and products from earlier rounds of the same pilot batch. A
   product appears at most once per round (`UNIQUE (round_no, wordpress_id)`). The round
   size stays twenty.
2. **Entries belong to a round.** `catalog_feedback_entries.round_no` is set for every new
   entry. Existing entries keep `NULL`, which means the first round that contains the product;
   the table stays append-only and no row is rewritten. One submission per product **per
   round** (unique on `product_id, COALESCE(round_no, 0)` where submitted). Revision numbers
   stay unique per product across rounds.
3. **The card works on its own round.** Listing, drafting, submitting and photo work use the
   product's latest round. Earlier rounds keep their entries, closure and decision unchanged and
   frozen (ADR-017). A product is frozen when its latest round is closed or decided.
4. **The latest submission is the editorial authority.** `catalog_v1_editorial` reads the
   product's most recent submitted entry. Earlier submissions remain history. A new text
   transfer is created per submission as today.
5. **Cards may pre-select photos.** An optional `photos` list in the card definition selects
   and orders existing product photos, including the reviewer's earlier uploads, as the
   proposal. Unknown IDs are ignored.
6. **Answers can become facts in one click.** A card question may name its target
   (`facts` with a label, or `kit`). Next to a known answer the reviewer can add it to that
   field with one button; the field then counts as edited. Nothing is copied automatically.

## Consequences

- The reviewer confirms her own earlier corrections instead of re-entering them.
- History is complete: round-1 drafts, the closure and round-2 submissions are never changed.
- `nextCandidates` still lists unused products for the template; previously reviewed products
  of the batch are also accepted in the uploaded file.

## Migration

`0073_catalog_feedback_follow_up.sql`: replace the `wordpress_id` unique constraint with
`(round_no, wordpress_id)`; add nullable `round_no` to entries; replace the one-submission index;
replace `catalog_v1_editorial` so that it reads the latest submitted entry. No backfill, no
rewritten migrations.

## Acceptance checks

- Opening a round with a product from an earlier round succeeds; the same product twice in one
  round, or a product from another batch, is rejected.
- The re-reviewed product can be drafted and submitted again; its earlier round stays frozen and
  its earlier entries unchanged.
- The editorial view and showcase use the latest submission.
- A card's `photos` list pre-selects existing photos; a question target adds the answer to facts
  or kit in one click.

## Amendment — answers enter their field as they are typed (owner, 2026-12-09)

Rounds 3 and 4 showed that the reviewer treats a written answer as information given: in round 4
only 7 of 65 known answers with a target were added with the button, and a reminder before finishing
did not change that. Point 6 changes: when a question names a target, the known answer's line
appears in that field immediately and follows the answer while it is typed; clearing the answer or
switching it to "unknown" removes the line. The reviewer can delete the line when the value should
not be shown; further typing does not bring it back, and the button can add it again. The line is
visible in the field before finishing, so nothing reaches the store unseen.
