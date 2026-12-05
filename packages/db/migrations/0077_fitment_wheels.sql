ALTER TABLE fitment_reviews
  ADD COLUMN front_tire text,
  ADD COLUMN rear_tire text,
  ADD COLUMN wheel_type text CHECK (wheel_type = 'რკინის ბორბლები'),
  ADD COLUMN review_note text CHECK (review_note IS NULL OR (char_length(review_note) <= 500 AND state IN ('partial', 'deferred'))),
  ADD CHECK (front_tire ~ '^[0-9]{1,3}([.][0-9]{1,2})?([x-][0-9]{1,3}([.][0-9]{1,2})?){1,2}$'),
  ADD CHECK (rear_tire ~ '^[0-9]{1,3}([.][0-9]{1,2})?([x-][0-9]{1,3}([.][0-9]{1,2})?){1,2}$'),
  ADD CHECK ((front_tire IS NULL AND rear_tire IS NULL AND wheel_type IS NULL)
    OR (kind = 'model' AND state IN ('confirmed', 'partial', 'deferred') AND tire IS NULL)),
  ADD CHECK (wheel_type IS NULL OR (front_tire IS NULL AND rear_tire IS NULL)),
  ADD CHECK (state <> 'confirmed' OR (front_tire IS NULL) = (rear_tire IS NULL));
