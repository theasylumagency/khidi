-- ADR-025: lines the reviewer gave as answers that never reached their field.
-- Each transfer amends one exact submitted entry and applies only while that entry is the
-- product's latest submission; a later review supersedes it. Entries are never rewritten.
CREATE TABLE catalog_feedback_line_transfers (
  id uuid PRIMARY KEY,
  entry_id uuid NOT NULL REFERENCES catalog_feedback_entries(id) ON DELETE RESTRICT,
  seq integer NOT NULL CHECK (seq > 0),
  field text NOT NULL CHECK (field IN ('facts', 'kit', 'name', 'description')),
  match text CHECK (match IS NULL OR length(btrim(match)) BETWEEN 1 AND 4000),
  line text CHECK (line IS NULL OR length(btrim(line)) BETWEEN 1 AND 4000),
  position text NOT NULL DEFAULT 'end' CHECK (position IN ('start', 'end')),
  kind text NOT NULL CHECK (kind IN ('ANSWER', 'CORRECTION')),
  note text NOT NULL CHECK (length(btrim(note)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (line IS NOT NULL OR match IS NOT NULL),
  -- Lines are short; a name or description is replaced whole, and only while it still equals `match`.
  CHECK (field IN ('name', 'description') OR ((match IS NULL OR length(match) <= 120) AND (line IS NULL OR length(line) <= 300))),
  CHECK (field IN ('facts', 'kit') OR (match IS NOT NULL AND line IS NOT NULL)),
  UNIQUE (entry_id, seq)
);
GRANT SELECT ON catalog_feedback_line_transfers TO hub_app;
SELECT enforce_append_only_table('catalog_feedback_line_transfers');

-- Apply an entry's transfers in order. Facts and kit: a line whose label (text before the first
-- colon) equals `match` is replaced, or removed when `line` is NULL; otherwise `line` is added once
-- at its position. Name and description: the whole value is replaced while it still equals `match`;
-- when the submission left the field to the source, the owner-decided value is set.
CREATE FUNCTION catalog_apply_line_transfers(fields jsonb, entry uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE t record; arr jsonb; found integer;
BEGIN
  IF entry IS NULL THEN RETURN fields; END IF;
  FOR t IN SELECT * FROM catalog_feedback_line_transfers WHERE entry_id = entry ORDER BY seq LOOP
    arr := fields -> t.field; found := NULL;
    IF t.field IN ('name', 'description') THEN
      IF arr IS NULL OR (jsonb_typeof(arr) = 'array' AND jsonb_array_length(arr) = 1 AND arr ->> 0 = t.match) THEN
        fields := jsonb_set(fields, ARRAY[t.field], jsonb_build_array(t.line));
      END IF;
      CONTINUE;
    END IF;
    CONTINUE WHEN arr IS NULL OR jsonb_typeof(arr) <> 'array';
    IF t.match IS NOT NULL THEN
      SELECT min(o - 1) INTO found FROM jsonb_array_elements_text(arr) WITH ORDINALITY e(v, o)
      WHERE btrim(split_part(v, ':', 1)) = t.match;
    END IF;
    IF found IS NOT NULL THEN
      arr := CASE WHEN t.line IS NULL THEN arr - found ELSE jsonb_set(arr, ARRAY[found::text], to_jsonb(t.line)) END;
    ELSIF t.line IS NOT NULL AND NOT arr @> jsonb_build_array(t.line) THEN
      arr := CASE WHEN t.position = 'start' THEN jsonb_build_array(t.line) || arr ELSE arr || jsonb_build_array(t.line) END;
    END IF;
    fields := jsonb_set(fields, ARRAY[t.field], arr);
  END LOOP;
  RETURN fields;
END $$;

CREATE OR REPLACE VIEW catalog_v1_editorial AS
SELECT i.sku_id, i.external_id, i.wordpress_id, i.baseline, p.id AS review_id,
       done.id AS submission_id, done.actor_id, done.created_at AS reviewed_at,
       done.revision, catalog_apply_line_transfers(COALESCE(changes.fields, '{}'::jsonb), done.id) AS approved_fields,
       CASE WHEN done.id IS NULL AND latest.id IS NULL THEN 'IMPORTED'
            WHEN done.id IS NULL AND EXISTS (SELECT 1 FROM catalog_feedback_round_cards rc
              WHERE rc.wordpress_id=i.wordpress_id
                AND rc.round_no=(SELECT max(lr.round_no) FROM catalog_feedback_round_cards lr WHERE lr.wordpress_id=i.wordpress_id)
                AND (EXISTS (SELECT 1 FROM catalog_feedback_round_closures cl WHERE cl.round_no=rc.round_no)
                     OR EXISTS (SELECT 1 FROM catalog_feedback_round_decisions d WHERE d.round_no=rc.round_no)))
              THEN 'NEEDS_UPDATE'
            WHEN done.id IS NULL THEN 'IN_REVIEW'
            WHEN changes.complete_fields = 6 AND jsonb_typeof(done.response->'answers') = 'array'
                 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(
                   CASE jsonb_typeof(done.response->'answers') WHEN 'array' THEN done.response->'answers' ELSE '[]' END
                 ) a WHERE a->>'state' IS DISTINCT FROM 'KNOWN') THEN 'VERIFIED'
            ELSE 'NEEDS_UPDATE' END AS editorial_state
FROM catalog_v1_items i
JOIN catalog_v1_source s ON s.id=i.source_id
LEFT JOIN catalog_legacy_products p ON p.batch_id=s.batch_id AND p.wordpress_id=i.wordpress_id
LEFT JOIN LATERAL (SELECT e.id FROM catalog_feedback_entries e WHERE e.product_id=p.id
                   ORDER BY e.revision DESC LIMIT 1) latest ON true
LEFT JOIN LATERAL (SELECT e.* FROM catalog_feedback_entries e WHERE e.product_id=p.id AND e.submitted
                   ORDER BY e.revision DESC LIMIT 1) done ON true
LEFT JOIN LATERAL (
  SELECT jsonb_object_agg(f.key,f.value->'value') AS fields, count(*) AS complete_fields
  FROM jsonb_each(CASE jsonb_typeof(done.response->'fields') WHEN 'object'
                  THEN done.response->'fields' ELSE '{}' END) f
  WHERE (NOT (done.response ? 'assortment') OR done.response->>'assortment' IN ('ACTIVE','ON_ORDER','TEMP_OUT'))
    AND f.key IN ('name','description','facts','kit','links','photos')
    AND f.value->'unknown' = 'false'::jsonb AND jsonb_typeof(f.value->'value')='array'
    AND ((f.value->>'verdict' IN ('OK','EDIT')) OR
         (f.value->>'verdict'='UNNEEDED' AND f.value->'value'='[]'::jsonb))
) changes ON true;

-- Owner decision 2026-12-09: the reviewer's answers from rounds 2-4. A row applies only when the
-- named submission exists; elsewhere this is a no-op.
INSERT INTO catalog_feedback_line_transfers (id, entry_id, seq, field, match, line, position, kind, note)
SELECT (lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0') || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14))::uuid, e.id, v.seq, v.field, v.match, v.line, v.position, v.kind,
       'Owner decision 2026-12-09 (ADR-025): reviewer answers from rounds 2-4'
FROM (VALUES
  (8605, 5, 1, 'facts', 'ზეთი', 'ზეთი: ძრავში 10/40-ზე 1 ლიტრამდე და რედუქტორში 80/90-ზე 2 ლიტრამდე', 'end', 'ANSWER'),
  (8796, 7, 2, 'facts', 'ზეთი', 'ზეთი: ძრავში 10/40-ზე 1 ლიტრამდე და რედუქტორში 80/90-ზე 2 ლიტრამდე', 'end', 'ANSWER'),
  (7772, 3, 3, 'facts', 'ზეთი', 'ზეთი: ძრავში 10/40-ზე 1 ლიტრამდე და რედუქტორში 80/90-ზე 2 ლიტრამდე', 'end', 'ANSWER'),
  (7172, 2, 4, 'facts', 'ზეთი', 'ზეთი: ძრავში 10/40-ზე 1 ლიტრამდე და რედუქტორში 80/90-ზე 2 ლიტრამდე', 'end', 'ANSWER'),
  (7172, 2, 5, 'facts', 'დამუშავების სიგრძე', 'დამუშავების სიგანე: 120 სმ', 'end', 'CORRECTION'),
  (7172, 2, 6, 'facts', 'ველი', NULL, 'end', 'CORRECTION'),
  (7435, 3, 7, 'facts', 'ბრენდი', 'ბრენდი: Karman', 'start', 'ANSWER'),
  (7435, 3, 8, 'facts', 'იყიდება', 'იყიდება: 1 ცალი', 'end', 'ANSWER'),
  (8617, 2, 9, 'facts', 'წონა შეფუთვით', 'წონა შეფუთვით: 16,5 კგ', 'end', 'ANSWER'),
  (8481, 2, 10, 'facts', 'ასაკი', 'ასაკი: 5–12 წელი', 'end', 'ANSWER'),
  (8334, 2, 11, 'facts', 'გარანტია', 'გარანტია: 2 წელი', 'end', 'ANSWER'),
  (7986, 3, 12, 'facts', 'გარანტია', 'გარანტია: 2 წელი', 'end', 'ANSWER'),
  (8298, 2, 13, 'facts', 'გარანტია', 'გარანტია: 1 წელი', 'end', 'ANSWER'),
  (7535, 2, 14, 'facts', 'გარანტია', 'გარანტია: 2 წელი', 'end', 'ANSWER'),
  (7913, 2, 15, 'facts', 'გადაადგილება', 'გადაადგილება: ხელით მართვადი', 'end', 'ANSWER'),
  (7913, 2, 16, 'facts', 'ძრავის მოცულობა', 'ძრავის მოცულობა: 125 სმ³', 'end', 'ANSWER'),
  (7328, 3, 17, 'facts', 'საწვავის ნაზავი', 'საწვავის ნაზავი: 25:1', 'end', 'ANSWER'),
  (7171, 3, 18, 'facts', 'ძრავის ზეთი', 'ზეთი: რედუქტორში 80/90-ზე 2 ლიტრამდე და ძრავში 10/40-ზე 1 ლიტრამდე', 'end', 'CORRECTION'),
  (7179, 4, 19, 'facts', 'ზეთი', 'ზეთი: რედუქტორში 80/90-ზე 2 ლიტრამდე და ძრავში 10/40-ზე 1 ლიტრამდე', 'end', 'ANSWER'),
  (7190, 3, 20, 'facts', 'აღჭურვილობა', 'აღჭურვილობა: მუხრუჭი, გადმოსაყირავებელი ძარა, რესორები', 'end', 'ANSWER'),
  (7336, 3, 21, 'facts', 'საწვავის ნაზავი', 'საწვავის ნაზავი: 25:1', 'end', 'ANSWER'),
  (7336, 3, 22, 'facts', 'ძრავი', 'ძრავი: 52 სმ³, ორტაქტიანი, ბენზინის', 'end', 'ANSWER'),
  (8115, 4, 23, 'facts', 'წონა', 'წონა: 60 კგ', 'end', 'ANSWER'),
  (9519, 1, 24, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (9521, 1, 25, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (9507, 1, 26, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8403, 1, 27, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8416, 1, 28, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (9480, 1, 29, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8601, 1, 30, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8816, 2, 31, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8785, 1, 32, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (7577, 1, 33, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8109, 1, 34, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (7565, 1, 35, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (7732, 2, 36, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (7737, 1, 37, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8792, 1, 38, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8797, 1, 39, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (7753, 1, 40, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (7177, 1, 41, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (7778, 1, 42, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (7185, 1, 43, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8803, 1, 44, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 2 ლ, რედუქტორში 80W-90 — 2 ლ, წინა რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8806, 1, 45, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 2 ლ, რედუქტორში 80W-90 — 2 ლ, წინა რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8810, 1, 46, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 2 ლ, რედუქტორში 80W-90 — 2 ლ, წინა რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (7763, 1, 47, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 2 ლ, რედუქტორში 80W-90 — 2 ლ, წინა რედუქტორში 80W-90 — 2 ლ', 'end', 'ANSWER'),
  (8373, 2, 48, 'facts', 'ზეთი', 'ზეთი: ძრავში 10W-40 — 1 ლ, რედუქტორში 80W-90 — 2 ლ', 'end', 'CORRECTION'),
  (9507, 1, 49, 'facts', 'გარანტია', 'გარანტია: 3 წელი', 'end', 'ANSWER'),
  (9480, 1, 50, 'facts', 'გარანტია', 'გარანტია: 2 წელი', 'end', 'ANSWER'),
  (8755, 1, 51, 'facts', 'ბრენდი', 'ბრენდი: RATO', 'start', 'ANSWER'),
  (8766, 1, 52, 'facts', 'ბრენდი', 'ბრენდი: RATO', 'start', 'ANSWER'),
  (8770, 1, 53, 'facts', 'ბრენდი', 'ბრენდი: RATO', 'start', 'ANSWER'),
  (8773, 1, 54, 'facts', 'ბრენდი', 'ბრენდი: RATO', 'start', 'ANSWER'),
  (8777, 1, 55, 'facts', 'ბრენდი', 'ბრენდი: RATO', 'start', 'ANSWER'),
  (8760, 1, 56, 'facts', 'ბრენდი', 'ბრენდი: RATO', 'start', 'ANSWER'),
  (8763, 1, 57, 'facts', 'ბრენდი', 'ბრენდი: RATO', 'start', 'ANSWER'),
  (8766, 1, 58, 'facts', 'საწვავის ნაზავი', 'საწვავის ნაზავი: 25:1', 'end', 'ANSWER'),
  (8770, 1, 59, 'facts', 'საწვავის ნაზავი', 'საწვავის ნაზავი: 25:1', 'end', 'ANSWER'),
  (8773, 1, 60, 'facts', 'საწვავის ნაზავი', 'საწვავის ნაზავი: 25:1', 'end', 'ANSWER'),
  (8777, 1, 61, 'facts', 'საწვავის ნაზავი', 'საწვავის ნაზავი: 25:1', 'end', 'ANSWER'),
  (8755, 1, 62, 'facts', 'გარანტია', 'გარანტია: 2 წელი', 'end', 'ANSWER'),
  (8766, 1, 63, 'facts', 'გარანტია', 'გარანტია: 1 წელი', 'end', 'ANSWER'),
  (8770, 1, 64, 'facts', 'გარანტია', 'გარანტია: 1 წელი', 'end', 'ANSWER'),
  (8777, 1, 65, 'facts', 'გარანტია', 'გარანტია: 2 წელი', 'end', 'ANSWER'),
  (8760, 1, 66, 'facts', 'გარანტია', 'გარანტია: 2 წელი', 'end', 'ANSWER'),
  (8760, 1, 67, 'facts', 'ზეთი', 'ზეთი: 10W-40 — 0,4 ლ', 'end', 'ANSWER'),
  (8763, 1, 68, 'facts', 'ზეთი', 'ზეთი: 10W-40 — 0,4 ლ', 'end', 'ANSWER'),
  (8628, 1, 69, 'facts', 'სიმძლავრე', 'სიმძლავრე: 9 ცხ.ძ., 3600 ბრ/წთ', 'end', 'ANSWER'),
  (8628, 1, 70, 'facts', 'ძრავის მოცულობა', 'ძრავის მოცულობა: 270 სმ³', 'end', 'CORRECTION'),
  (8025, 1, 71, 'facts', 'მოდელი', 'მოდელი: 177F', 'end', 'ANSWER'),
  (8017, 1, 72, 'facts', 'მოდელი', 'მოდელი: 188F', 'end', 'ANSWER'),
  (7407, 1, 73, 'facts', 'იყიდება', 'იყიდება: 1 ცალი', 'end', 'ANSWER'),
  (7409, 1, 74, 'facts', 'სიგანე', 'სიგანე: 45 სმ', 'end', 'ANSWER'),
  (7409, 1, 75, 'facts', 'წონა', 'წონა: 2,5 კგ', 'end', 'ANSWER')
) AS v(wp, rev, seq, field, match, line, position, kind)
JOIN catalog_legacy_products p ON p.wordpress_id = v.wp
JOIN catalog_feedback_entries e ON e.product_id = p.id AND e.revision = v.rev AND e.submitted;

INSERT INTO audit_logs (id, action, entity_type, entity_id, after_json, reason, correlation_id)
SELECT (lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0') || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14))::uuid, 'CATALOG_FEEDBACK_TRANSFERRED', 'catalog_feedback_entry', entry_id::text,
       jsonb_build_object('lines', count(*)), 'Owner decision 2026-12-09 (ADR-025)', entry_id::text
FROM catalog_feedback_line_transfers GROUP BY entry_id;

-- Tell the paired store that these products changed (same signal as a new submission).
INSERT INTO outbox_events (id, event_type, aggregate_type, aggregate_id, payload_json, correlation_id)
SELECT (lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0') || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14))::uuid, 'CATALOG_FEEDBACK_TRANSFERRED', 'catalog_feedback_entry', entry_id,
       jsonb_build_object('reason', 'ADR-025'), entry_id::text
FROM (SELECT DISTINCT entry_id FROM catalog_feedback_line_transfers) changed;
