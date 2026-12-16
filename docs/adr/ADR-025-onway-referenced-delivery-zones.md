# ADR-025 · Editable delivery zones by settlement

**Working draft · 2026-12-16**. The owner requested a private editor, independently adjustable amounts and automatic selection by destination. The live assignment of settlements, street data, delivery distances and rollout remain **Proposed**. The editor saves a planning version only.

## Customer price and dispatch

Section 2.3 of the 9 December delivery specification (v1.4) separates the launch rate from future zonal pricing. The owner's follow-up asks us to adapt the zones to the three company locations and road access. Use the carrier's service data as evidence. Keep the customer fee independent of warehouse stock, split shipments, transfers, courier choice and the courier's weight-based invoice.

The shared initial plan starts each fee at GEL 15. The editor uses the existing inclusive free-delivery threshold (initially GEL 300 of merchandise after discounts) and always previews free store pickup. This includes heavy goods. A uniform fee or free delivery can be displayed before a settlement is selected. A deliverable address is still needed to fulfill a delivery. Changes to tariffs never retroactively change orders.

## Starting classification

| Group | Evidence for a suggestion | What remains to check |
| --- | --- | --- |
| Near a warehouse | The three anchor settlements are Tbilisi (147 Tsereteli Ave), Okami in Kaspi (km 40 on the Tbilisi–Leselidze road) and Zestafoni (60 Rustaveli St). | Confirm dispatch entrances and serviced routes before adding surrounding areas. The owner's original 10–20 km range was exploratory. |
| Standard | A named, regular delivery route in the supplied schedule, with no known difficult-access or local-route conflict in the sample. | Verify settlement identity, regular service and operating experience. A blank schedule or an unknown locality never implies this group. |
| Difficult access | OnWay's business offer explicitly lists Keda, Shuakhevi, Khulo, Ambrolauri, Oni, Tsageri, Lentekhi, Mestia and Stepantsminda. | Review the company's own routes, seasonal access and official highland data. A highland designation alone cannot set a live price. |

The private 51-row pilot contains 3 anchor suggestions, 31 standard suggestions, 9 difficult suggestions and 8 unsettled entries. The latter require local route checks, access checks or confirmation of identity. Review is a status, not a fourth fee. A conflict between short distance and hard access must remain visible until resolved. The pilot makes no claims about national coverage or actual driving distances. Do not infer the meaning of stars in the schedule, treat an entire municipality as a single destination, or send any customer information to a carrier for preview.

For expansion, match destination IDs to reliable settlement data. Where measured routes are available, compare driving time and road distance from all three confirmed dispatch points to the same reference point in a settlement. Compare the best practical route to an agreed service range for its warehouse, with road and seasonal restrictions considered separately. Flag conflicting evidence and missing data for review. Keep an explicit assignment when new suggestions are calculated. A new warehouse can change the proposed route without affecting any live order. No threshold for distance or time is active.

## Settlement and postcode

Use a stable settlement ID plus municipality and, where required for disambiguation, administrative unit. Display matching names and locality details to the shopper. A four-digit postal code is a string and can accelerate a search. Preserve the leading zero. Several localities can share a code and some cities have multiple codes. Never convert a postal prefix or the first search match directly into a price.

In the future customer address flow, the buyer selects a settlement and types the street details. Avoid requiring buyers to know a postcode. Populate a postcode only when a current authorized database resolves the address unambiguously. If a carrier requires a code and automatic lookup cannot supply one, ask for the missing detail before handing the shipment to that carrier. If a typed code conflicts with a place, show matching settlement choices for confirmation. Retain street, house number, postcode entered by the buyer and other personal data in the store. Khidi should receive only the minimum public reference data needed to calculate a fee. Avoid customer-linked street data, postal codes or address logs in the Hub.

The sample code matches support private search only. The historical examples of Chokhatauri and Bakhmaro sharing 4900, and the two Okamis, are labeled as archival. Their inclusion is a regression case for ambiguity. They must never populate a live address. The public Georgian Post form is a manual lookup. No automated bulk feed, coverage guarantee or production API has been confirmed.

## Editor and persistence

Apply additive migration 0090 before using the admin page. At /fulfillment/zones an active ADMIN can search by name, municipality or code, filter a group, inspect a reason, move one or several destinations, return to the suggested rule, simulate prices, undo, and review before saving. Overrides reference known settlement IDs. New catalog suggestions preserve overrides for retained IDs. A retired ID stays in historical drafts. An outdated browser cannot overwrite a newer catalog or draft. The private draft saves in a separate append-only table with actor, UTC timestamp, all three integer minor-unit amounts, catalog revision and exceptions. The existing domain transaction writes an audit and internal outbox record, with no storefront consumer. There is no publishing operation on this endpoint. Live delivery_tariffs, order_delivery_terms, published legal copy and store API behavior are unchanged.

## Conditions for publishing a differentiated rate

1. Obtain a complete, current, checked service-area dictionary and evidence of access. OnWay can supplement this via the cities and regions API or a verified export. The exact carrier fields, origin effects and coverage must be confirmed before ingesting them. No dependency on a real-time courier quote is required. Import as a staged catalog with explicit conflict and exception reporting. Scale editing beyond the pilot by submitting bounded changes to stable IDs instead of a complete national snapshot.
2. Verify each serviced settlement has exactly one effective zone, review the change summary, and approve the complete version. New, missing or inconsistent data keeps the previous published tariff in force.
3. Integrate the chooser in both storefronts. A shopper can browse without a location. Recalculate after destination, discount or cart edits and show the confirmed total before payment. Before accepting payment check the selected address against the destination and the current quote. An ambiguous paid zonal quote requires a selection. Keep the legacy uniform API during the transition and reject attempts to bypass differentiated prices with old, altered or missing tariff data.
4. Reconcile server-side display, checkout, reservation, card, wallet and installment paths. Freeze the applicable tariff and mapping revisions, zone and effective fee on the order. An approved change to an existing order uses its saved rules, with no silent surcharge. Test stale versions, duplicate requests, address mismatches, amounts below and at the threshold, pickup, heavy items and prior orders on both storefronts before activation. No publishing or deployment in this change.

## Evidence

- Delivery and notifications v1.4 (2026-12-09), §§2.3–2.4, and the owner's follow-up on 16 December.
- [Company locations](https://agro-trade.ge/contact-us/). Tbilisi is explicitly named as the main warehouse. Confirm exact dispatch access at the other two branches.
- OnWay, 9 December 2026, “2027 წელი ბიზნეს ტარიფი.xlsx” and “მიწოდების გრაფიკი.xlsx”, [tariffs](https://onway.ge/tariffs) and [destination API](https://onway.ge/onway-api-ganakhleba).
- [Georgian Post lookup](https://www.gpost.ge/help/postal-codes), [addressing guide, page 4](https://www.gpost.ge/Content/ContentFiles/c4bde3d1fbca2bbcfdf7c373b5fd5f53.pdf), [UPU addressing format](https://www.upu.int/UPU/media/upu/PostalEntitiesFiles/addressingUnit/geoEn.pdf) and [historical directory](https://www.matsne.gov.ge/ka/document/view/54400).
- Examples of codes for particular addresses from [Mestia](https://www.mestia.gov.ge/en/node/1664), [Kaspi](https://www.kaspi.gov.ge/kaspis-municipaliteti1/kontaqti), [Mtskheta](https://mtskheta.gov.ge/ka/home&page=5) and the [published agency address list](https://old.moh.gov.ge/uploads/publicinformation/2023/06/21/d19814ef6e94cb91982f4d5bd3b41d54.pdf). Check their currency before using any code for shipping.
