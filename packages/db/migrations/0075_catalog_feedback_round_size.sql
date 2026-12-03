-- ADR-023: a round holds as many cards as the administrator opened, at most fifty.
ALTER TABLE catalog_feedback_round_cards DROP CONSTRAINT catalog_feedback_round_cards_position_check;
ALTER TABLE catalog_feedback_round_cards ADD CONSTRAINT catalog_feedback_round_cards_position_check
  CHECK (position BETWEEN 1 AND 50);

-- An early closure counts the round's own cards; the total is checked by the application,
-- which reads the round under the exclusive round lock.
ALTER TABLE catalog_feedback_round_closures DROP CONSTRAINT catalog_feedback_round_closures_check;
ALTER TABLE catalog_feedback_round_closures DROP CONSTRAINT catalog_feedback_round_closures_submitted_count_check;
ALTER TABLE catalog_feedback_round_closures ADD CONSTRAINT catalog_feedback_round_closures_counts_check
  CHECK (submitted_count >= 0 AND submitted_count + draft_count + untouched_count BETWEEN 1 AND 50
    AND submitted_count < submitted_count + draft_count + untouched_count);
