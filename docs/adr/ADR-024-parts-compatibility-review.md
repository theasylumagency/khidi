# ADR-024 · Parts compatibility review

Accepted by the owner on 2026-12-04. Khidi owns reviewed machine and part facts and individually selected model links. All paired stores consume the same decision through their own assortment.

The initial suggestions come from the 4 December workbook (59 models, 58 parts). The inbox is computed from active SKUs, including newly created eligible items. Unreviewed suggestions and staff notes stay private. The five model types match the storefront finder. Administrators see the full queue. Catalog reviewers see items in their assigned imported source. This workspace is independent of the editorial pilot rounds.

Reviewers can confirm a selection together, edit a single entry, confirm known fields while leaving the entry open, defer, or mark a part outside the finder or as needing no fitment. Named model proposals require an individual decision. Exact links use stable SKU identities and are filtered to the store's final visible assortment. Reviewed size, engine family or axle equality provides a candidate to check. Only a directly confirmed part-to-model link establishes exact fit.

Each write checks the previous version under a transaction lock, records the actor and decision, and signals an ordinary catalog refresh. A stale batch rolls back in full. Withdrawing a decision removes its published facts and links on the next catalog sync. Deployment applies migration 0076 before the Hub release. Existing catalogs without reviewed facts remain readable.
