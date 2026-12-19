# ADR-027 · Editable delivery zones by settlement

**Rollout approved on 19 December 2026. Zonal tariff activation is still proposed.** The owner requested automatic selection of three adjustable fees, an editable starting scheme and end-to-end integration. Customer-facing coverage, actual route difficulty, prices and production activation still require confirmation. Migrations alone leave the current tariff in effect.

## What the customer pays

Section 2.3 of the 9 December delivery specification (v1.4) separates launch pricing from future zonal pricing. Delivery depends on the selected destination. Neither the dispatch origin, warehouse stock, carrier, weight invoice nor splitting an order changes the customer fee. The original launch fee is GEL 15 and the draft initially has that same amount for all three zones. An active flat tariff can change independently. Compare it against all three amounts before switching.

Calculate on the merchandise subtotal after discounts in integer tetri. At or above the configured threshold (initially GEL 300), delivery is free, including heavy items. Store pickup is always free and requires an active pickup point belonging to the current store. Before a destination is known the basket can show an unambiguous uniform or free rate. Every zonal courier order still needs an explicit settlement. Never use a partial postcode, unknown locality, approximate spelling or first search match to authorize a price.

Financial and delivery terms of prior orders are immutable. Preserve the selected rate even where free delivery applied. Changes of address may correct details within the original destination. A new destination or a partial cancellation which changes the charge requires separate agreement. No automatic increase or silent repricing. Do not edit the established legal text of an existing shop through the tariff editor.

## Starting evidence and limits

Use three distinct anchors. The [company contact page](https://agro-trade.ge/contact-us/) lists Tbilisi, 147 Tsereteli Ave, Okami in Kaspi at km 40 of the Tbilisi–Leselidze road, and Zestafoni, 60 Rustaveli St. The first is named as a warehouse. The owner identifies all three as dispatch locations. The earlier 10–20 km radius was exploratory. Do not assert measured distances or treat a municipality as one service area. Add nearby destinations only after checking practical driving time, road access and actual experience.

The 9 December OnWay 2027 business offer and schedule provide a useful starting point. The schedule is incomplete and the stars are ambiguous. Its nine explicit highland examples are Keda, Shuakhevi, Khulo, Ambrolauri, Oni, Tsageri, Lentekhi, Mestia and Stepantsminda. These inform draft suggestions. There is no live courier quote or transfer of personal data to a carrier in this workflow.

The internal 2026-12-16 reference combines the [ComCom address API](https://address.comcom.ge/), the [Rural Development Agency annex](https://rdasiteapi.mepa.gov.ge/api/media/blob/4e53ce39-2c32-41e9-f1c8-08db667d094b), [Decree 671 and amendments](https://matsne.gov.ge/ka/document/view/3143135), [Decree 265](https://matsne.gov.ge/ka/document/view/6253832), [GPost search](https://www.gpost.ge/help/postal-codes) and [service centres](https://www.gpost.ge/help/offices).

Of 3,846 reference rows, 101 outside the eleven configured shop regions and one placeholder are excluded. There are 3,744 in-scope rows in 64 municipalities. Thirteen identical-name pairs have separate community labels. Eleven other pairs lack a reliable distinguishing label and share a single reviewable tariff destination each, retaining both source IDs in the group key. A customer can still specify directions in the shop. Check the actual service area and data use terms before activation. The list does not prove nationwide coverage or route availability.

| Draft group | Count | Starting evidence |
| --- | ---: | --- |
| Near | 3 | Anchor settlements only |
| Standard | 1,925 | 31 schedule suggestions and 1,894 initial planning defaults with no verified road assessment |
| Difficult | 1,764 | 9 carrier examples and 1,755 additional highland matches |
| Review | 41 | 8 pilot route or identity checks, 11 shared labels, 22 source discrepancies |
| Total | 3,733 | Only the first three groups are fees |

The annex comparison finds 1,010 uniquely named matches and 758 distinct entries under eleven municipality-wide designations. One conflicting match is withheld. There are 32 unresolved named annex rows. Conflicting evidence is marked for review where possible. A highland designation cannot prove that a road is difficult. An unmatched entry cannot prove easy access. Review the proposed coverage and use commercial judgment at plan level, never on a shopper's individual transaction.

Postal hints are deliberately partial. They include 77 service-centre examples and 23 additional geographic search matches, 100 associations over 83 destinations. Filter by four-character codes, preserving zeroes. Kaspi's Okami and Kaspi share 2600. Akhalkalaki's Okami is under 0700. Mtskheta, Saguramo and Natakhtari share 3300. Do not fill a street code automatically from a town. Archived postal entries and the pilot's historical codes are excluded. No street-level GPost API or delivery guarantee is assumed.

## Administrative controls

The ADMIN page at /fulfillment/zones shows the live tariff, connected shops and last ten published versions. Select a region or municipality, filter by suggested or overridden group and search by name, community or available code. Selecting all marks the entire filtered set, including rows outside the first page. Apply an exception or restore automatic suggestions. Preview a discounted basket, compare changes and save a draft. Local JSON import only stages edits for comparison. It never supplies an actor, revision, publication approval or a payment amount. The self-contained preview has local storage and no live connection.

Migration 0090 stores append-only drafts. The UI packs overrides into one character per directory entry in stable order, keeping the full request within the existing 16 KiB limit. The server validates the catalog version and length, reconstructs known IDs and records fees and overrides by ID. Bump the catalog version for any change to data, ordering, suggestions or codes. Version conflicts require reloading. Historical versions are preserved. Manually assigned zones take precedence.

Migration 0091 adds an immutable directory snapshot indexed by tariff revision and the original zone, zone price and public destination key on applicable order terms. The seller keeps the street, name, contact information and any buyer-entered postcode. Hub delivery terms contain only the opaque settlement reference and pricing fields. The shop API receives no private evidence, reviewer notes or draft data.

Publishing is a separate authenticated command. Require the latest saved plan, the current live revision, a complete mapping, two distinct active order-enabled storefronts with valid service keys, and explicit confirmation of coverage and checkout testing. Key presence is a configuration check. It does not prove that either shop is reachable or running the new build. The administrator must verify the two builds. Draft saving and publishing share a lock. Publishing and checkout share the tariff lock. Record the result, audit and internal outbox in the same idempotent transaction. An explicit flat-mode confirmation creates a new revision and preserves the previous mapping.

## Shop contract and release order

1. Apply reserved migrations 0090 and 0091 by name before using this Hub build. Older servers may already have 0092 through 0094. Keep those migrations intact. Keep the current flat tariff. Deploy compatible builds of each storefront before flipping the tariff. Verify the separate preview branch, its stock connection and order permissions. Offline catalog previews do not enable checkout.
2. Authenticated GET on the showcase resource with delivery=tariff returns revision, thresholdMinor and store-scoped pickupPoints. Flat mode returns feeMinor. Zonal mode omits that field and returns zonal with catalogVersion and three fees. An old parser must fail closed. GET with delivery=destinations and revision=N returns only the currently published directory and its revision. A stale request conflicts. Cache solely by store, binding, revision and catalog version.
3. Recalculate at checkout and at reservation. Send the exact tariff revision, feeMinor and destinationId for a delivery or pickupId for collection. The Hub rejects missing or stale zonal data, unknown destinations, cross-store pickup and adjusted prices. Freeze the actual amount and base zone rate. Payment retries and order documents retain the accepted amount.
4. Rehearse in an isolated environment. Test both homonyms, a shared code, discounts, heavy items, 299.99 versus 300, pickup, address corrections, changed cart contents, unavailable service, duplicate submissions and bank recovery. Confirm both stores actually run compatible checkouts. Do not publish sample overrides or change prices to test a live payment.
5. Check warehouse service areas, seasonal access, explicit review flags, delivery obligations and current price disclosure. The owner can keep the flat mode indefinitely. When ready, save and publish with confirmation, then verify a new quote in each shop. For rollback, use the explicit return to a flat tariff on the fulfillment page before removing zonal code. Keep the database history.

## Reference refresh

Use a separate working folder. Fetch only the public non-geometry lists from the documented API. The pinned annex uses pdftotext. Never overwrite the running directory with an unreviewed download.

```sh
work=$(mktemp -d)
for endpoint in settlements municipality region
do
  curl -fsSL "https://address.comcom.ge/api/v1/$endpoint" -o "$work/$endpoint.json" || exit 1
done
python3 scripts/zones/prepare.py "$work" "$work/normalized.json" > "$work/zone-directory.json"
curl -fsSL https://rdasiteapi.mepa.gov.ge/api/media/blob/4e53ce39-2c32-41e9-f1c8-08db667d094b -o "$work/rda_doc"
python3 scripts/zones/mountain.py "$work"
```

Inspect the diff, missing names, manual overrides and ambiguous groups. Review amendments since the pinned annex. Recheck partial postal hints separately with GPost. If IDs are reassigned, migrate only confirmed matches and flag the others. Stage the new data, bump catalogVersion, update the regression counts and run the tests. A new directory never changes a published order or tariff until an explicit publication.
