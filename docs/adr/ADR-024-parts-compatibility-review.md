# ADR-024 · Parts compatibility review

Accepted by the owner on 2026-12-04. Khidi owns reviewed machine and part facts and individually selected model links. All paired stores consume the same decision through their own assortment.

The initial suggestions come from the 4 December workbook (59 models, 58 parts). The inbox is computed from active SKUs, including newly created eligible items. Unreviewed suggestions and staff notes stay private. The five model types match the storefront finder. Administrators see the full queue. Catalog reviewers see items in their assigned imported source. This workspace is independent of the editorial pilot rounds.

Reviewers can confirm a selection together, edit a single entry, confirm known fields while leaving the entry open, defer, or mark a part outside the finder or as needing no fitment. Named model proposals require an individual decision. Exact links use stable SKU identities and are filtered to the store's final visible assortment. Reviewed size, engine family or axle equality provides a candidate to check. Only a directly confirmed part-to-model link establishes exact fit.

Each write checks the previous version under a transaction lock, records the actor and decision, and signals an ordinary catalog refresh. A stale batch rolls back in full. Withdrawing a decision removes its published facts and links on the next catalog sync. Deployment applies migration 0076 before the Hub release. Existing catalogs without reviewed facts remain readable.

The review card uses the equipment type and its power source to select the applicable parameters. A manual or electric machine with no applicable parameters can be finished by model identity and remains available for direct links from parts. A combustion engine code alone can complete a generator or brushcutter card. The reviewer can revisit saved decisions. The parts finder still requires an individually verified link for an exact match.

A reviewed model can have one tire size or distinct front and rear sizes. A split-size card can be saved for follow-up with one position and completed with both. Where the reviewer has established that axle type does not participate in parts selection, the model profile omits it. Iron wheels are recorded as a wheel type. Follow-up notes are private to the review workspace and audit. The store feed uses positional specifications and size-only candidate links for reviewed matching wheels, including for consumers of the original catalog contract.
