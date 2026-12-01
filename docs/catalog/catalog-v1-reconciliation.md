# Legacy catalog reconciliation and Review

The one-time baseline is `data/catalog.json` in `theasylumagency/tevo-store` at commit `19bc6207d5f0f74c7bb3095638c88def2a40b17e`. The exact bytes have SHA-256 `f7f3c6299f0abfa9ba03a18ac1ea620cb13ffd9bb70fa7d986c92b0fabfa4ddd`. A copy of the upstream contract is in [store-catalog-v1.schema.json](store-catalog-v1.schema.json).

The file passes JSON Schema draft 2020-12 validation. It contains 216 distinct external IDs, WordPress IDs and slugs, 215 visible items, 31 types, 8 categories and 19 brands. All 652 typed links resolve. There are 508 photo associations and 446 distinct asset keys. All availability values request store confirmation. The source flags 55 descriptions as missing and 16 items as possible duplicates. WP 7396 is hidden and has no base price. Of the twenty versioned round-one cards in Git, WP 7393, 7383 and 8138 have no row in this snapshot. A particular database can have a different historical round-one selection.

## Reconcile on a database

Apply migration 0068 before deploying the updated application. Fetch the pinned file and keep its exact bytes. The first command below verifies the file without a connection. In the target database, find the pilot batch selected by Review. Pass its UUID to the second command for a read-only reconciliation. The importer checks it against the same ranked archive that supplies the pilot.

```sql
SELECT b.id, b.created_at, count(p.id) AS review_rows
FROM catalog_review_batches b JOIN catalog_legacy_products p ON p.batch_id=b.id
WHERE b.sources->>'baseline'='21d2a98e46685a297447ad31ed486de3971dcf4bb3337d96d8146e69c7d87c79'
GROUP BY b.id HAVING count(p.recommended_order)>0 ORDER BY b.created_at,b.id;
```

```bash
corepack pnpm ops:catalog-v1 "$CATALOG_FILE"
corepack pnpm ops:catalog-v1 "$CATALOG_FILE" --batch "$REVIEW_BATCH"
corepack pnpm ops:catalog-v1 "$CATALOG_FILE" --batch "$REVIEW_BATCH" \
  --mapping "$CATALOG_MAPPING" --apply --admin "$ADMIN_EMAIL" --expect-database "$TARGET_DATABASE"
```

The database commands require the configured migrator connection. Omit `--mapping` when there are no matches to resolve. Preview reports candidate SKU UUIDs, missing review rows, excluded WordPress IDs and which excluded cards already have submissions. Resolve a candidate with an explicit JSON object such as `{"at-7171":"<existing SKU UUID>"}`. Use `"new"` only when the candidate is a different item. Decisions may also supply an existing UUID discovered outside the candidate search. One SKU can be assigned to only one external ID. Compare the referenced items before applying.

An existing SKU keeps its working content. Each newly created SKU starts at INTAKE with LOW identity confidence, the full immutable source row, and the original Georgian text as an imported version. The import sets no sellable prices, reservations, stock, listings or evidence claims. Historical originals stay in the Review media archive. The import records photo references without copying the image files. One transaction pins the archive, creates or links the SKUs and processes existing submissions. A repeat with the same source and batch reports the existing mapping and catches up any text transfers missed during rollout. A conflict or failure rolls back the entire import.

## When a reviewer finishes a card

The permanent association is the external ID, the SKU UUID, and the WordPress ID in the pinned review batch. Review keeps its original history and permissions. Submitted fields with a positive or edited verdict and no uncertainty supply their exact final values. An explicit removal supplies an empty list. Drafts, early round closure, discontinued-only submissions and old records without field-level confirmation supply no approved content. Partially confirmed cards can supply confirmed fields while remaining marked for follow-up. The original submission identifies the actor, time, field verdicts and previous values.

The SKU page shows the original data, its quality issues, the selected text, fact lines, kit, links and ordered photo selections. The reviewer can see the imported baseline on the card. An unmatched card remains available for review and shows why its changes cannot be transferred. A known name or description creates one traceable Georgian canonical text candidate per submission. Canonical approval, evidence validation, READY and per-store publication continue through the existing SKU workflow. An editorial verdict alone cannot establish a technical measurement, publish an illustrative photo, or assert equipment fit.

The four editorial states are IMPORTED, IN_REVIEW, VERIFIED and NEEDS_UPDATE. VERIFIED describes completion of editorial review. SKU lifecycle, public evidence and sellability have independent checks. The current pilot freezes submitted cards and closed rounds. Any future reopening flow should append a revision.

## Full storefront catalog

`GET /api/v1/storefront/{store}/catalog` uses the existing host isolation, service credential and rate limit. It returns a full Georgian catalog with `source.kind=khidi_api` and the v1 vocabularies. Before baseline installation it returns HTTP 409. After import, zero eligible listings is a valid empty catalog. Keep a store on its current publication until the intended assortment, prices and media have been verified.

Only mapped, READY products with enabled own-store listings and publishable Georgian content enter the feed. Display text and verified facts come from the Hub publication. Prices are the store's GEL floor in major units. Stock uses the same own-store availability projection as the existing API; the numeric available_to_sell is returned for sellable items and null for products with unresolved sellability blockers. Media entries identify public derivatives by their store-relative `originals/<published-name>.webp` path and their approved storefront URL. RODO indexes the files under `MEDIA_DIR/originals`. Copy the public derivatives there before switching sources. Source supplier codes, private photo URLs and unconfirmed technical relationships stay in the Hub. Reviewed accessory, part and consumable links require both endpoints to be present in the same response. The richer pilot relation kinds, photo selections and free-form facts remain available on the internal SKU page. The v1 quality score describes the imported baseline.

Before cutover, compare the full response with the store's current publication and confirm which products should be visible. The import is independent of switching RODO from its file source.


## Submitted Review data in the transitional showcase

The mapped, submitted card is the editorial authority for its confirmed fields. The
showcase reads the existing view on each request, so submissions made before this
release and future submissions follow exactly the same path. No second submission,
new import, or READY transition is needed.

A confirmed facts list replaces the historic spec list, with the original label and
value text, marked `source: editorial`. A matching historical label may retain its
display key, but machine-parsed numeric values, derived attributes, features and
subtitle are not copied into this confirmed list. An absent/uncertain field keeps the
existing historical fallback; an explicitly empty approved field removes its values.
Kit text and typed editorial links are separate optional catalog fields; they never
enter compatibility, bundle, inventory or evidence calculations. Only visible mapped
link targets are included. Internal/private text, review sources, UUIDs and evidence
documents are not published as editorial content.

Existing selected photos are matched by product-local imported asset key and ordered
as the submitted gallery. An empty confirmed selection removes the gallery. If a
selected asset has no matching existing original (including an uploaded or edited
photo), retain the current historical gallery and return `photo_selection_pending`.
This is a delivery gap, not an editorial decision. Transfer of reviewed image bytes
from protected storage is a separate step. No storage URL, private key or review
photo ID is exported. The store reports the gap in admin. No new evidence approval,
READY transition, price, stock, or reservation policy is implied.

The policy applies to the designated existing showcase; the ordinary canonical
catalog and its publication gates remain unchanged. No migrations or data replay are
needed. The paired store continues to fetch the current source via webhook and its
periodic check.

### Read-only audit of completed rounds

Run against the installed source database (read-only). The result distinguishes
submitted, mapped, excluded and discontinued cards from field-level confirmation.
Do not treat a closed round's unsent drafts as submitted.

```sql
BEGIN READ ONLY;
WITH cards AS (
  SELECT c.round_no, c.wordpress_id, v.external_id, f.id AS submission_id,
    f.response->>'assortment' AS assortment, v.approved_fields
  FROM catalog_feedback_round_cards c
  CROSS JOIN catalog_v1_source src
  LEFT JOIN catalog_legacy_products p
    ON p.batch_id=src.batch_id AND p.wordpress_id=c.wordpress_id
  LEFT JOIN catalog_feedback_entries f ON f.product_id=p.id AND f.submitted
  LEFT JOIN catalog_v1_editorial v ON v.wordpress_id=c.wordpress_id
)
SELECT round_no, count(*) AS cards,
  count(submission_id) AS submitted,
  count(*) FILTER (WHERE submission_id IS NOT NULL AND external_id IS NOT NULL) AS mapped,
  count(*) FILTER (WHERE submission_id IS NOT NULL AND external_id IS NULL) AS unmapped,
  count(*) FILTER (WHERE assortment='DISCONTINUED') AS discontinued,
  count(*) FILTER (WHERE submission_id IS NOT NULL AND approved_fields ? 'facts') AS facts,
  count(*) FILTER (WHERE submission_id IS NOT NULL AND approved_fields ? 'kit') AS kit,
  count(*) FILTER (WHERE submission_id IS NOT NULL AND approved_fields ? 'links') AS links,
  count(*) FILTER (WHERE submission_id IS NOT NULL AND approved_fields ? 'photos') AS photos
FROM cards GROUP BY round_no ORDER BY round_no;
ROLLBACK;
```


### Selected Review photo delivery (stage 3C)

A submitted, confirmed selection which is entirely matched to existing local
originals continues to use those originals. If any selected asset is new or
edited, the showcase response retains the fallback media and returns an ordered
`reviewed_gallery` plan for the complete selection. Each item is named
`reviewed/<sha256>.webp`; illustrative and AI-edited imagery retains its editorial
provenance. The digest describes the metadata-free Review preview (up to 960 px
on either side), not the private raw original or a canonical media publication.

The paired store retrieves each planned image with the same existing API key:

`GET /api/v1/storefront/{store}/showcase?product=at-123&photo=<sha256>`

Exactly those two query parameters are required for an image request. The same
host isolation, credential scope and rate limit apply. Every request rechecks
the mapped visible product, submitted field, selected product-local gallery link,
test-reset exclusion and the exact digest. Hidden/archived/discontinued products,
unselected images, reference uploads and other stores cannot obtain bytes through
this route. Storage verifies the stored version and SHA-256 before returning the
bounded WebP preview with private/no-store headers. No raw image, object key,
internal review UUID or storage URL is exported. No new proxy path is required.

The receiver keeps its old gallery until every selected file is locally validated;
a partial failure must not prevent updates to text, prices or stock. The plan
does not change canonical READY, evidence, image verification, orders or stock.
An explicitly empty selection still removes the gallery. The public gallery
remains editorial material rather than evidence of fit or identity.

Deployment: apply the Hub release first, then deploy the paired receiver and its
separate persistent reviewed-media volume. The existing webhook/periodic refresh
automatically catches up; no migrations, replay, new credentials or review
submissions are required. Inspect pending galleries and verify actual local files
and rendered images before accepting the stage.


### Stage 3D — canonical expansion (preparation)

The existing authenticated catalog endpoint now includes native, unmapped READY
SKUs with an enabled own-store listing and publishable Georgian content, as well
as mapped products. An explicitly discontinued Review product remains excluded.
The immutable legacy mapping keeps its original external ID. A native SKU uses
`p-` followed by its compact UUID (no WordPress ID). Names and slugs do not
determine identity. Do not use the legacy audit score of 0 with the
`legacy_score_not_applicable` issue as a quality judgment for native products.
Approved canonical category/type labels and verified new brands extend the
existing catalog vocabulary where necessary. Conflicting existing type/category
mappings are not silently reassigned.

The optional `canonical_gallery` is an ordered digest-addressed delivery plan
for current, verified, published WebP derivatives. Prefer the largest published
variant up to 1600 px and 8 MiB. The selected main image must come first; do not
offer an incomplete plan. The existing media list remains available for backward
compatibility. Fetch only a digest listed in that product's current plan with the
same own-store credential: `GET /api/v1/storefront/{store}/catalog?product=<external-id>&photo=<sha256>`.
The Hub rechecks the own-store publication and reads the exact immutable derivative,
not a raw image or a private URL. The receiving store validates and prepares the
bytes locally before any later activation. No new public proxy path or credentials.

This preparation deliberately leaves showcase publishing, legacy checkout and
reservation behavior unchanged. The next activation step must preserve the stable
IDs, prices and store overrides, avoid restoring withdrawn legacy content, handle
slug conflicts, and enforce the regular canonical reservation gates. Do not switch
the whole catalog merely because the preview is nonempty.


### 3D — automatic, irreversible per-product publication

The paired pilot uses `GET /api/v1/storefront/{store}/showcase?mode=hybrid`.
One repeatable-read snapshot combines only unpromoted visible historical rows
with currently eligible canonical rows that have completed the handover.
`source.transition=canonical_v1` and `source.canonical_activated_ids` carry the
monotonic history. Ordinary showcase readers continue to see only unpromoted
historical rows, never a legacy fallback after handover.

The receiving store prepares every digest in the ordered canonical gallery and
then acknowledges it using the existing authenticated POST showcase route and
a new idempotency key:
`{"action":"activate_canonical","productId":"at-123","gallery":["canonical/<sha256>.webp"]}`.
The Hub checks the designated store, current publishability, exact complete
gallery, identity and URL under the identity and SKU locks. Migration 0072
adds an append-only per-store/SKU activation registry with unique public ID and
URL, audit and transactional outbox on insertion. No change to READY or media
verification. Legacy IDs and safe legacy URLs remain unchanged; native products
freeze their canonical URL at handover. Conflicting URLs are rejected rather
than overwriting another product. Review's discontinued decision remains
effective. When current eligibility or the canonical gallery is lost, the
activated product disappears until the current canonical projection is valid
again; its legacy data can never be selected by this contract.

The existing paired staff-handled pay-on-receipt reservation command accepts
both external ID formats. All requested SKUs, bundle components and own-pool
allocations are locked in the regular order. Unpromoted mapped rows retain the
existing pilot policy. Activated rows use the regular canonical eligibility,
current GEL price floor, actual component quantities and accounting mapping
snapshots. The entire mixed cart reserves atomically and uses the existing
controlled fulfillment, cancellation and expiry. Existing reservations and
payment policy remain unchanged.

Deployment: migrate 0072 as hub_migrator before deploying the Hub; restart Hub
and its worker, then deploy the receiving store. Do not roll both applications
back to releases that predate the activation registry after the first handover;
preserve the registry in every database backup/restore. Use a forward fix to
avoid resurrecting retired historical data. Test with a genuinely eligible
product, not by bypassing READY or seeding a production fixture.
