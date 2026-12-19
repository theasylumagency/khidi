-- Owner decision 2026-12-19, on the reviewer's word: every "მინი მოტობლოკი" is a cultivator.
-- ADR-025 transfers rename the seven products on their latest submission (name, and the phrase in the
-- description) and are superseded by any later review. Computed from the current values; a product
-- whose name no longer starts with "მინი მოტობლოკი" is left alone. A name the reviewer left to
-- the source is taken from the baseline, as the store shows it.
WITH target AS (
  SELECT v.submission_id AS entry_id, COALESCE(v.approved_fields -> 'name' ->> 0, v.baseline ->> 'name') AS name,
         v.approved_fields -> 'description' ->> 0 AS description
  FROM catalog_v1_editorial v
  WHERE v.wordpress_id IN (8425, 8760, 8763, 8766, 8770, 8773, 8777) AND v.submission_id IS NOT NULL
), changes AS (
  SELECT entry_id, 1001 AS seq, 'name' AS field, name AS match,
         regexp_replace(name, '^მინი[ -]?მოტობლოკი', 'კულტივატორი') AS line
  FROM target WHERE name ~ '^მინი[ -]?მოტობლოკი'
  UNION ALL
  SELECT entry_id, 1002, 'description', description,
         replace(replace(description, 'მინი მოტობლოკი (კულტივატორი)', 'კულტივატორი'), 'მინი მოტობლოკი', 'კულტივატორი')
  FROM target WHERE description LIKE '%მინი მოტობლოკი%'
)
INSERT INTO catalog_feedback_line_transfers (id, entry_id, seq, field, match, line, position, kind, note)
SELECT (lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0') || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14))::uuid, entry_id, seq, field, match, line, 'end', 'CORRECTION',
       'Owner decision 2026-12-19 (ADR-025): mini motoblocks are cultivators, as the reviewer said'
FROM changes;

INSERT INTO audit_logs (id, action, entity_type, entity_id, after_json, reason, correlation_id)
SELECT (lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0') || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14))::uuid, 'CATALOG_FEEDBACK_TRANSFERRED', 'catalog_feedback_entry', entry_id::text,
       jsonb_build_object('renamed', true), 'Owner decision 2026-12-19 (ADR-025): cultivator names', entry_id::text
FROM (SELECT DISTINCT entry_id FROM catalog_feedback_line_transfers WHERE seq IN (1001, 1002)) renamed;

INSERT INTO outbox_events (id, event_type, aggregate_type, aggregate_id, payload_json, correlation_id)
SELECT (lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0') || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14))::uuid, 'CATALOG_FEEDBACK_TRANSFERRED', 'catalog_feedback_entry', entry_id,
       jsonb_build_object('reason', 'ADR-025 cultivator names'), entry_id::text
FROM (SELECT DISTINCT entry_id FROM catalog_feedback_line_transfers WHERE seq IN (1001, 1002)) renamed;
