# ADR-023 — Review rounds of up to fifty cards

- Status: **Accepted** (owner, 2026-12-02)
- Scope: legacy catalog review pilot (`/review`)
- References: ADR-016, ADR-017, ADR-022; catalog-review-pilot.md

## Problem

Every pilot round had exactly twenty cards; the number was fixed in the database
(`position BETWEEN 1 AND 20`, closure counts summing to 20), in round validation and in the
administrator's controls. Round 2 took the reviewer about one hour of active work for twenty
cards (median about two and a quarter minutes per card). About 170 products remain. At twenty per
round the remaining review needs nine more rounds and as many decision cycles.

## Decision

1. **A round holds the cards the administrator opens, from one to fifty.** The uploaded file
   decides the size. Products are distinct within a round; links stay inside the round (ADR-022
   rules unchanged).
2. **Completion and early closure use the round's own size.** A round is finished when all of its
   cards are submitted or an administrator closed it early. A closure records submitted, draft and
   untouched counts that add up to the round's size; at least one card is not submitted.
3. Existing rounds are unchanged. User-facing text says „სეტი“ instead of „ოცეული“.

## Consequences

- The reviewer can work through a fifty-card set in several sittings; saved drafts persist and the
  administrator can still close early (ADR-017).
- Smaller follow-up sets (ADR-022) no longer need padding to twenty.

## Migration

`0075_catalog_feedback_round_size.sql`: card position 1–50; closure counts total 1–50 with fewer
submitted than the total. No data changes.

## Acceptance checks

- A round with two cards opens, shows `n / 2` progress and closes early with counts that add up to two.
- Fifty-one cards are rejected.
- Earlier twenty-card rounds read, close and report as before.
