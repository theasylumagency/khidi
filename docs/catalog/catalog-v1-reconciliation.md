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
