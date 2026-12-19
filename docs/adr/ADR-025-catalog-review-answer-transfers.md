# ADR-025 — Transferring the reviewer's answers that never reached a field

- Status: **Accepted** (owner, 2026-12-09)
- Scope: legacy catalog review pilot and `catalog_v1_editorial`
- References: ADR-022 (and its 2026-12-09 amendment), ADR-016, ADR-019

## Problem

Only the fields of a submission reach the store; answers to card questions do not. In rounds 2–4
the reviewer gave about seventy concrete values as answers (oil for motoblocks, warranties, the
RATO brand of the mini cultivators, fuel mixes, weights) that were never added to a field. The
ADR-022 amendment prevents this for future cards. The answers already given must not be lost, and
asking the reviewer to type them again would repeat work she has done.

## Decision

1. **The owner may transfer answers into the editorial projection.** A transfer is an
   append-only row bound to one exact submitted entry: field (`facts` or `kit`), an optional
   label to match (the text before the first colon), the line, and its kind:
   - `ANSWER` — the reviewer's answer in her own words, with punctuation cleaned;
   - `CORRECTION` — an evident slip in her own edit (a value typed into the wrong line, a label
     renamed by mistake, an empty line). Corrections never introduce a value she did not give.
2. **Application.** `catalog_v1_editorial` applies a submission's transfers in order: a line
   with the matching label is replaced (or removed when the transfer has no line); otherwise the
   line is added once, at the end or the start. Transfers apply only while their entry is the
   product's latest submission, so a later review supersedes them. Entries are never rewritten.
3. **Traceability.** Every amended entry gets an audit row and a store refresh event
   (`CATALOG_FEEDBACK_TRANSFERRED`), handled like a submission.
4. **Scope.** Answers that say a value should not be shown (for example „არ უნდა ამათ არ
   აწერენ“), that only confirm what a field already says, or that are not a field value
   (compatibility statements, „დავტოვოთ ასე“) are not transferred. Descriptions are not changed by
   transfers; slips in descriptions go to the next confirmation cards.

## Migration

`0093_catalog_feedback_line_transfers.sql`: the table (append-only), the apply function, the view,
and the owner-approved list of 75 rows for 55 products (70 answers, 5 corrections). The list is
matched by WordPress ID and entry revision; where the named submission does not exist, nothing is
inserted.

## Acceptance checks

- A transfer replaces a line by label, removes one, prepends or appends once, in order.
- Transfers of an earlier submission do not apply once a later submission exists.
- The paired store receives a refresh signal for each amended entry.

## Amendment 2026-12-19 — owner-decided names (cultivators)

The reviewer said that the products sold as „მინი მოტობლოკი“ are cultivators. The owner decided
(2026-12-19) to rename all of them. Transfers therefore also accept `name` and `description`:

- the whole value is replaced, and only while it still equals `match`; a value the reviewer has
  changed since is left alone;
- when the submission left the field to the source (no confirmed value), the owner-decided value is
  set, because the store shows the source value there;
- the rule of the main decision holds: the transfer belongs to one submission and a later review
  supersedes it.

`0094_catalog_cultivator_names.sql` renames WordPress IDs 8425, 8760, 8763, 8766, 8770, 8773, 8777
from „მინი მოტობლოკი …“ to „კულტივატორი …“ (model part unchanged) and, where a confirmed
description says „მინი მოტობლოკი (კულტივატორი)“ or „მინი მოტობლოკი“, replaces it with
„კულტივატორი“. URLs (slugs) and store categories do not change; a separate cultivator category is
the owner's decision. Each amended entry gets an audit row and a store refresh signal.

The release uses 0093–0094 after category management (0092), preserving the two delivery migration numbers. The internal transfer event maps to a refresh-only PRODUCT_UPDATED envelope for existing v1 consumers. No review material is sent in the envelope.
